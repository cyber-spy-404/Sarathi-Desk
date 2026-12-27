'use strict';

const { runInTransaction, invalidateServiceOverridesCache, invalidateUserServicePricesCache } = require('../db');

const POSTGRES_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS users (
  id BIGINT PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  phone TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  state TEXT,
  city TEXT,
  role TEXT NOT NULL DEFAULT 'user',
  wallet_balance_inr DOUBLE PRECISION NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS wallet_topups (
  id BIGINT PRIMARY KEY,
  topup_code TEXT NOT NULL UNIQUE,
  user_id BIGINT NOT NULL,
  amount_inr DOUBLE PRECISION NOT NULL,
  payment_status TEXT NOT NULL,
  utr TEXT UNIQUE,
  payment_submitted_at TEXT,
  payment_verified_at TEXT,
  payment_verified_by BIGINT,
  payment_reject_reason TEXT,
  receipt_token TEXT,
  gateway_provider TEXT NOT NULL DEFAULT 'builtin',
  gateway_order_no TEXT UNIQUE,
  gateway_pay_url TEXT,
  gateway_expires_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS wallet_transactions (
  id BIGINT PRIMARY KEY,
  user_id BIGINT NOT NULL,
  type TEXT NOT NULL,
  amount_inr DOUBLE PRECISION NOT NULL,
  balance_after_inr DOUBLE PRECISION NOT NULL,
  ref_type TEXT,
  ref_code TEXT,
  note TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS service_settings (
  slug TEXT PRIMARY KEY,
  retail_price_inr DOUBLE PRECISION NOT NULL,
  is_enabled INTEGER NOT NULL DEFAULT 1,
  upstream_available INTEGER NOT NULL DEFAULT 1,
  upstream_price_inr DOUBLE PRECISION,
  admin_disabled INTEGER NOT NULL DEFAULT 0,
  fulfillment_mode TEXT NOT NULL DEFAULT 'api',
  last_synced_at TEXT,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS user_service_prices (
  user_id BIGINT NOT NULL,
  service_slug TEXT NOT NULL,
  retail_price_inr DOUBLE PRECISION NOT NULL,
  updated_by BIGINT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, service_slug)
);
`;

function parsePgConnectionConfig(rawUrl) {
  const cleaned = String(rawUrl || '').trim();
  if (!cleaned) return null;
  const parsed = new URL(cleaned);
  if (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') {
    throw new Error('DATABASE_URL must use postgres:// or postgresql://');
  }
  const isLoopback = ['127.0.0.1', 'localhost', '::1'].includes(parsed.hostname);
  // Strip sslmode query parameter so our explicit strict TLS option always wins cleanly without warnings.
  parsed.searchParams.delete('sslmode');
  return {
    host: parsed.hostname,
    poolConfig: {
      connectionString: parsed.toString(),
      ssl: isLoopback ? false : { rejectUnauthorized: true },
      max: 3,
      idleTimeoutMillis: 10000,
      connectionTimeoutMillis: 10000,
    },
  };
}

function getLocalRev(db) {
  const row = db.prepare("SELECT value FROM sync_meta WHERE key = 'rev' LIMIT 1").get();
  return Number(row?.value || 0);
}

function resetSqliteSequence(db, tableName) {
  // tableName is strictly hardcoded by callers (never user input).
  const maxRow = db.prepare(`SELECT COALESCE(MAX(id), 0) AS max_id FROM ${tableName}`).get();
  const maxId = Number(maxRow?.max_id || 0);
  const exists = db.prepare('SELECT 1 FROM sqlite_sequence WHERE name = ? LIMIT 1').get(tableName);
  if (exists) {
    db.prepare('UPDATE sqlite_sequence SET seq = ? WHERE name = ?').run(maxId, tableName);
  } else if (maxId > 0) {
    db.prepare('INSERT INTO sqlite_sequence (name, seq) VALUES (?, ?)').run(tableName, maxId);
  }
}

/**
 * Durable Neon Postgres sync store for user accounts, scrypt password hashes,
 * wallet ledger, business settings, service settings, and per-user pricing.
 *
 * Keeps fast synchronous node:sqlite at runtime while guaranteeing zero data loss
 * across ephemeral restarts (e.g. Render Free). Zero egress when idle: skips
 * Postgres completely until local SQLite triggers bump sync_meta.rev.
 */
function createPostgresSync(db, config, { poolFactory = null, pollIntervalMs = 2000 } = {}) {
  const rawUrl = String(config.databaseUrl || '').trim();
  if (!rawUrl) {
    return {
      enabled: false,
      host: null,
      bootstrap: async () => ({ enabled: false, hydratedUsers: 0, seededUsers: 0 }),
      flushNow: async () => ({ synced: false, skipped: true }),
      start: () => {},
      stop: async () => {},
    };
  }

  const conn = parsePgConnectionConfig(rawUrl);
  const createPool =
    poolFactory ||
    ((cfg) => {
      const { Pool } = require('pg');
      return new Pool(cfg);
    });
  const pool = createPool(conn.poolConfig);

  let lastSyncedRev = getLocalRev(db);
  let activePush = null;
  let timer = null;
  let stopped = false;

  async function hydrateFromPostgres() {
    const client = await pool.connect();
    try {
      const users = (await client.query('SELECT * FROM users ORDER BY id ASC')).rows;
      if (users.length === 0) {
        return { hydratedUsers: 0 };
      }
      const topups = (await client.query('SELECT * FROM wallet_topups ORDER BY id ASC')).rows;
      const wtx = (await client.query('SELECT * FROM wallet_transactions ORDER BY id ASC')).rows;
      const settings = (await client.query('SELECT * FROM settings')).rows;
      const svcSettings = (await client.query('SELECT * FROM service_settings')).rows;
      const userPrices = (await client.query('SELECT * FROM user_service_prices')).rows;

      // Replace ephemeral local seed rows with durable Postgres state inside one SQLite transaction.
      db.exec('PRAGMA foreign_keys = OFF');
      try {
        runInTransaction(db, () => {
          db.exec('DELETE FROM user_service_prices');
          db.exec('DELETE FROM wallet_transactions');
          db.exec('DELETE FROM wallet_topups');
          db.exec('DELETE FROM users');
          if (settings.length > 0) db.exec('DELETE FROM settings');
          if (svcSettings.length > 0) db.exec('DELETE FROM service_settings');

          const insUser = db.prepare(
            `INSERT INTO users (id, name, email, phone, password_hash, state, city, role, wallet_balance_inr, is_active, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          );
          for (const u of users) {
            insUser.run(
              Number(u.id),
              u.name,
              u.email,
              u.phone,
              u.password_hash,
              u.state ?? null,
              u.city ?? null,
              u.role || 'user',
              Number(u.wallet_balance_inr || 0),
              u.is_active === 0 || u.is_active === false ? 0 : 1,
              u.created_at,
              u.updated_at
            );
          }

          const insTopup = db.prepare(
            `INSERT INTO wallet_topups (id, topup_code, user_id, amount_inr, payment_status, utr, payment_submitted_at, payment_verified_at, payment_verified_by, payment_reject_reason, receipt_token, gateway_provider, gateway_order_no, gateway_pay_url, gateway_expires_at, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          );
          for (const t of topups) {
            insTopup.run(
              Number(t.id),
              t.topup_code,
              Number(t.user_id),
              Number(t.amount_inr || 0),
              t.payment_status,
              t.utr ?? null,
              t.payment_submitted_at ?? null,
              t.payment_verified_at ?? null,
              t.payment_verified_by === null || t.payment_verified_by === undefined ? null : Number(t.payment_verified_by),
              t.payment_reject_reason ?? null,
              t.receipt_token ?? null,
              t.gateway_provider || 'builtin',
              t.gateway_order_no ?? null,
              t.gateway_pay_url ?? null,
              t.gateway_expires_at ?? null,
              t.created_at,
              t.updated_at
            );
          }

          const insWtx = db.prepare(
            `INSERT INTO wallet_transactions (id, user_id, type, amount_inr, balance_after_inr, ref_type, ref_code, note, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
          );
          for (const w of wtx) {
            insWtx.run(
              Number(w.id),
              Number(w.user_id),
              w.type,
              Number(w.amount_inr || 0),
              Number(w.balance_after_inr || 0),
              w.ref_type ?? null,
              w.ref_code ?? null,
              w.note ?? null,
              w.created_at
            );
          }

          const insSetting = db.prepare('INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)');
          for (const s of settings) {
            insSetting.run(s.key, s.value, s.updated_at);
          }

          const insSvc = db.prepare(
            `INSERT INTO service_settings (slug, retail_price_inr, is_enabled, upstream_available, upstream_price_inr, admin_disabled, fulfillment_mode, last_synced_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
          );
          for (const sv of svcSettings) {
            insSvc.run(
              sv.slug,
              Number(sv.retail_price_inr || 0),
              sv.is_enabled === 0 || sv.is_enabled === false ? 0 : 1,
              sv.upstream_available === 0 || sv.upstream_available === false ? 0 : 1,
              sv.upstream_price_inr === null || sv.upstream_price_inr === undefined ? null : Number(sv.upstream_price_inr),
              sv.admin_disabled === 1 || sv.admin_disabled === true ? 1 : 0,
              sv.fulfillment_mode === 'manual' ? 'manual' : 'api',
              sv.last_synced_at ?? null,
              sv.updated_at
            );
          }

          const insUsp = db.prepare(
            `INSERT INTO user_service_prices (user_id, service_slug, retail_price_inr, updated_by, updated_at)
             VALUES (?, ?, ?, ?, ?)`
          );
          for (const p of userPrices) {
            insUsp.run(
              Number(p.user_id),
              p.service_slug,
              Number(p.retail_price_inr || 0),
              p.updated_by === null || p.updated_by === undefined ? null : Number(p.updated_by),
              p.updated_at
            );
          }

          resetSqliteSequence(db, 'users');
          resetSqliteSequence(db, 'wallet_topups');
          resetSqliteSequence(db, 'wallet_transactions');
        });
      } finally {
        db.exec('PRAGMA foreign_keys = ON');
      }

      invalidateServiceOverridesCache(db);
      invalidateUserServicePricesCache(db);
      lastSyncedRev = getLocalRev(db);
      return { hydratedUsers: users.length };
    } finally {
      client.release();
    }
  }

  async function pushSnapshot(targetRev) {
    const users = db.prepare('SELECT * FROM users ORDER BY id ASC').all();
    const topups = db.prepare('SELECT * FROM wallet_topups ORDER BY id ASC').all();
    const wtx = db.prepare('SELECT * FROM wallet_transactions ORDER BY id ASC').all();
    const settings = db.prepare('SELECT * FROM settings').all();
    const svcSettings = db.prepare('SELECT * FROM service_settings').all();
    const userPrices = db.prepare('SELECT * FROM user_service_prices').all();

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      for (const u of users) {
        await client.query(
          `INSERT INTO users (id, name, email, phone, password_hash, state, city, role, wallet_balance_inr, is_active, created_at, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
           ON CONFLICT (id) DO UPDATE SET
             name = EXCLUDED.name,
             email = EXCLUDED.email,
             phone = EXCLUDED.phone,
             password_hash = EXCLUDED.password_hash,
             state = EXCLUDED.state,
             city = EXCLUDED.city,
             role = EXCLUDED.role,
             wallet_balance_inr = EXCLUDED.wallet_balance_inr,
             is_active = EXCLUDED.is_active,
             updated_at = EXCLUDED.updated_at`,
          [
            u.id,
            u.name,
            u.email,
            u.phone,
            u.password_hash,
            u.state ?? null,
            u.city ?? null,
            u.role,
            Number(u.wallet_balance_inr || 0),
            u.is_active ? 1 : 0,
            u.created_at,
            u.updated_at,
          ]
        );
      }
      for (const t of topups) {
        await client.query(
          `INSERT INTO wallet_topups (id, topup_code, user_id, amount_inr, payment_status, utr, payment_submitted_at, payment_verified_at, payment_verified_by, payment_reject_reason, receipt_token, gateway_provider, gateway_order_no, gateway_pay_url, gateway_expires_at, created_at, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)
           ON CONFLICT (id) DO UPDATE SET
             payment_status = EXCLUDED.payment_status,
             utr = EXCLUDED.utr,
             payment_submitted_at = EXCLUDED.payment_submitted_at,
             payment_verified_at = EXCLUDED.payment_verified_at,
             payment_verified_by = EXCLUDED.payment_verified_by,
             payment_reject_reason = EXCLUDED.payment_reject_reason,
             receipt_token = EXCLUDED.receipt_token,
             gateway_provider = EXCLUDED.gateway_provider,
             gateway_order_no = EXCLUDED.gateway_order_no,
             gateway_pay_url = EXCLUDED.gateway_pay_url,
             gateway_expires_at = EXCLUDED.gateway_expires_at,
             updated_at = EXCLUDED.updated_at`,
          [
            t.id,
            t.topup_code,
            t.user_id,
            Number(t.amount_inr || 0),
            t.payment_status,
            t.utr ?? null,
            t.payment_submitted_at ?? null,
            t.payment_verified_at ?? null,
            t.payment_verified_by ?? null,
            t.payment_reject_reason ?? null,
            t.receipt_token ?? null,
            t.gateway_provider || 'builtin',
            t.gateway_order_no ?? null,
            t.gateway_pay_url ?? null,
            t.gateway_expires_at ?? null,
            t.created_at,
            t.updated_at,
          ]
        );
      }
      for (const w of wtx) {
        await client.query(
          `INSERT INTO wallet_transactions (id, user_id, type, amount_inr, balance_after_inr, ref_type, ref_code, note, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
           ON CONFLICT (id) DO NOTHING`,
          [
            w.id,
            w.user_id,
            w.type,
            Number(w.amount_inr || 0),
            Number(w.balance_after_inr || 0),
            w.ref_type ?? null,
            w.ref_code ?? null,
            w.note ?? null,
            w.created_at,
          ]
        );
      }
      for (const s of settings) {
        await client.query(
          `INSERT INTO settings (key, value, updated_at)
           VALUES ($1,$2,$3)
           ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = EXCLUDED.updated_at`,
          [s.key, s.value, s.updated_at]
        );
      }
      for (const sv of svcSettings) {
        await client.query(
          `INSERT INTO service_settings (slug, retail_price_inr, is_enabled, upstream_available, upstream_price_inr, admin_disabled, fulfillment_mode, last_synced_at, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
           ON CONFLICT (slug) DO UPDATE SET
             retail_price_inr = EXCLUDED.retail_price_inr,
             is_enabled = EXCLUDED.is_enabled,
             upstream_available = EXCLUDED.upstream_available,
             upstream_price_inr = EXCLUDED.upstream_price_inr,
             admin_disabled = EXCLUDED.admin_disabled,
             fulfillment_mode = EXCLUDED.fulfillment_mode,
             last_synced_at = EXCLUDED.last_synced_at,
             updated_at = EXCLUDED.updated_at`,
          [
            sv.slug,
            Number(sv.retail_price_inr || 0),
            sv.is_enabled ? 1 : 0,
            sv.upstream_available ? 1 : 0,
            sv.upstream_price_inr === null || sv.upstream_price_inr === undefined ? null : Number(sv.upstream_price_inr),
            sv.admin_disabled ? 1 : 0,
            sv.fulfillment_mode === 'manual' ? 'manual' : 'api',
            sv.last_synced_at ?? null,
            sv.updated_at,
          ]
        );
      }
      await client.query('DELETE FROM user_service_prices');
      for (const p of userPrices) {
        await client.query(
          `INSERT INTO user_service_prices (user_id, service_slug, retail_price_inr, updated_by, updated_at)
           VALUES ($1,$2,$3,$4,$5)`,
          [p.user_id, p.service_slug, Number(p.retail_price_inr || 0), p.updated_by ?? null, p.updated_at]
        );
      }
      await client.query('COMMIT');
      lastSyncedRev = targetRev;
      return { synced: true, users: users.length };
    } catch (err) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // Ignore rollback failure.
      }
      throw err;
    } finally {
      client.release();
    }
  }

  async function flushNow() {
    if (activePush) {
      await activePush;
    }
    const targetRev = getLocalRev(db);
    if (targetRev === lastSyncedRev) {
      return { synced: false, skipped: true };
    }
    activePush = pushSnapshot(targetRev).finally(() => {
      activePush = null;
    });
    return activePush;
  }

  async function bootstrap() {
    await pool.query(POSTGRES_SCHEMA_SQL);
    const { hydratedUsers } = await hydrateFromPostgres();
    if (hydratedUsers > 0) {
      return { enabled: true, hydratedUsers, seededUsers: 0 };
    }
    const localRev = getLocalRev(db);
    const pushed = await pushSnapshot(localRev);
    return { enabled: true, hydratedUsers: 0, seededUsers: pushed.users };
  }

  function start() {
    if (timer || stopped) return;
    timer = setInterval(() => {
      if (stopped || activePush) return;
      if (getLocalRev(db) === lastSyncedRev) return;
      flushNow().catch((err) => {
        if (config.nodeEnv !== 'test') {
          console.error('[postgres-sync] Sync failed (will retry):', String(err?.message || err).slice(0, 140));
        }
      });
    }, pollIntervalMs);
    if (typeof timer.unref === 'function') timer.unref();
  }

  async function stop() {
    stopped = true;
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
    try {
      await flushNow();
    } catch (err) {
      if (config.nodeEnv !== 'test') {
        console.error('[postgres-sync] Final flush failed:', String(err?.message || err).slice(0, 140));
      }
    }
    try {
      await pool.end();
    } catch {
      // Ignore pool shutdown error.
    }
  }

  return {
    enabled: true,
    host: conn.host,
    bootstrap,
    flushNow,
    start,
    stop,
  };
}

module.exports = { createPostgresSync, POSTGRES_SCHEMA_SQL, parsePgConnectionConfig };
