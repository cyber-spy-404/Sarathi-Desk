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
  role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'admin')),
  wallet_balance_inr NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (wallet_balance_inr >= 0),
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS wallet_topups (
  id BIGINT PRIMARY KEY,
  topup_code TEXT NOT NULL UNIQUE,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  amount_inr NUMERIC(12,2) NOT NULL CHECK (amount_inr > 0),
  payment_status TEXT NOT NULL CHECK (payment_status IN ('UNPAID', 'SUBMITTED', 'VERIFIED', 'REJECTED')),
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
CREATE INDEX IF NOT EXISTS idx_topups_user_created ON wallet_topups(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_topups_status ON wallet_topups(payment_status);

CREATE TABLE IF NOT EXISTS wallet_transactions (
  id BIGINT PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  type TEXT NOT NULL CHECK (type IN ('CREDIT_TOPUP', 'DEBIT_ORDER', 'CREDIT_REFUND', 'DEBIT_RESET', 'ADMIN_ADJUST')),
  amount_inr NUMERIC(12,2) NOT NULL,
  balance_after_inr NUMERIC(12,2) NOT NULL CHECK (balance_after_inr >= 0),
  ref_type TEXT,
  ref_code TEXT,
  note TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_wallet_tx_user_created ON wallet_transactions(user_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_wtx_unique_topup_credit ON wallet_transactions(ref_type, ref_code, type) WHERE type = 'CREDIT_TOPUP' AND ref_code IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_wtx_unique_refund_credit ON wallet_transactions(ref_type, ref_code, type) WHERE type = 'CREDIT_REFUND' AND ref_code IS NOT NULL;

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS service_settings (
  slug TEXT PRIMARY KEY,
  retail_price_inr NUMERIC(12,2) NOT NULL CHECK (retail_price_inr >= 0),
  is_enabled INTEGER NOT NULL DEFAULT 1,
  upstream_available INTEGER NOT NULL DEFAULT 1,
  upstream_price_inr NUMERIC(12,2),
  admin_disabled INTEGER NOT NULL DEFAULT 0,
  fulfillment_mode TEXT NOT NULL DEFAULT 'api' CHECK (fulfillment_mode IN ('api', 'manual')),
  last_synced_at TEXT,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS user_service_prices (
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  service_slug TEXT NOT NULL,
  retail_price_inr NUMERIC(12,2) NOT NULL CHECK (retail_price_inr >= 0),
  updated_by BIGINT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, service_slug)
);

CREATE TABLE IF NOT EXISTS orders (
  id BIGINT PRIMARY KEY,
  order_code TEXT NOT NULL UNIQUE,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  application_id TEXT NOT NULL,
  dob TEXT NOT NULL,
  ll_password_enc TEXT NOT NULL,
  state TEXT NOT NULL,
  photo_path TEXT,
  photo_mime TEXT,
  price_charged_inr NUMERIC(12,2) NOT NULL,
  wholesale_cost_inr NUMERIC(12,2),
  payment_status TEXT NOT NULL,
  payment_method TEXT NOT NULL DEFAULT 'upi_qr',
  utr TEXT UNIQUE,
  payment_submitted_at TEXT,
  payment_verified_at TEXT,
  payment_verified_by BIGINT,
  payment_reject_reason TEXT,
  receipt_token TEXT,
  gateway_provider TEXT NOT NULL DEFAULT 'builtin',
  gateway_order_no TEXT,
  gateway_pay_url TEXT,
  gateway_expires_at TEXT,
  order_status TEXT NOT NULL,
  primeapi_order_id TEXT UNIQUE,
  primeapi_ref_id TEXT,
  primeapi_served_by TEXT,
  primeapi_remark TEXT,
  primeapi_message TEXT,
  primeapi_last_error TEXT,
  screenshot_available INTEGER NOT NULL DEFAULT 0,
  screenshot_path TEXT,
  screenshot_mime TEXT,
  primeapi_refunded INTEGER NOT NULL DEFAULT 0,
  user_refunded INTEGER NOT NULL DEFAULT 0,
  last_status_check_at TEXT,
  processed_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_orders_user ON orders(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS password_reset_orders (
  id BIGINT PRIMARY KEY,
  reset_code TEXT NOT NULL UNIQUE,
  order_id BIGINT NOT NULL,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  application_id TEXT NOT NULL,
  ist_day TEXT NOT NULL,
  price_charged_inr NUMERIC(12,2) NOT NULL,
  wholesale_cost_inr NUMERIC(12,2),
  payment_status TEXT NOT NULL,
  utr TEXT UNIQUE,
  payment_submitted_at TEXT,
  payment_verified_at TEXT,
  payment_verified_by BIGINT,
  payment_reject_reason TEXT,
  status TEXT NOT NULL,
  primeapi_ref_id TEXT,
  primeapi_message TEXT,
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS service_orders (
  id BIGINT PRIMARY KEY,
  order_code TEXT NOT NULL UNIQUE,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  service_slug TEXT NOT NULL,
  category_id TEXT NOT NULL,
  request_enc TEXT NOT NULL,
  request_summary TEXT,
  response_json TEXT,
  file_path TEXT,
  file_mime TEXT,
  file_ext TEXT,
  price_charged_inr NUMERIC(12,2) NOT NULL DEFAULT 0,
  wholesale_cost_inr NUMERIC(12,2),
  refunded INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL,
  primeapi_ref_id TEXT,
  primeapi_message TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_svc_orders_user_created ON service_orders(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS push_subscriptions (
  id BIGINT PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'user',
  endpoint TEXT NOT NULL UNIQUE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  user_agent TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_push_subs_user ON push_subscriptions(user_id);
CREATE INDEX IF NOT EXISTS idx_push_subs_role ON push_subscriptions(role);

CREATE TABLE IF NOT EXISTS telegram_notifications (
  id BIGINT PRIMARY KEY,
  dedupe_key TEXT NOT NULL,
  request_type TEXT NOT NULL,
  request_ref TEXT NOT NULL,
  chat_id TEXT NOT NULL,
  message_html TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'PENDING',
  attempt_count INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 4,
  next_attempt_at TEXT,
  last_attempt_at TEXT,
  sent_at TEXT,
  telegram_message_id TEXT,
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(dedupe_key, chat_id)
);
CREATE INDEX IF NOT EXISTS idx_tg_notif_status_next ON telegram_notifications(status, next_attempt_at);
`;

const ORDER_COLS = [
  'id', 'order_code', 'user_id', 'application_id', 'dob', 'll_password_enc', 'state',
  'photo_path', 'photo_mime', 'price_charged_inr', 'wholesale_cost_inr',
  'payment_status', 'payment_method', 'utr', 'payment_submitted_at', 'payment_verified_at',
  'payment_verified_by', 'payment_reject_reason', 'receipt_token', 'gateway_provider',
  'gateway_order_no', 'gateway_pay_url', 'gateway_expires_at', 'order_status',
  'primeapi_order_id', 'primeapi_ref_id', 'primeapi_served_by', 'primeapi_remark',
  'primeapi_message', 'primeapi_last_error', 'screenshot_available', 'screenshot_path',
  'screenshot_mime', 'primeapi_refunded', 'user_refunded', 'last_status_check_at',
  'processed_at', 'created_at', 'updated_at',
];

const RESET_COLS = [
  'id', 'reset_code', 'order_id', 'user_id', 'application_id', 'ist_day',
  'price_charged_inr', 'wholesale_cost_inr', 'payment_status', 'utr',
  'payment_submitted_at', 'payment_verified_at', 'payment_verified_by',
  'payment_reject_reason', 'status', 'primeapi_ref_id', 'primeapi_message',
  'last_error', 'created_at', 'updated_at',
];

const SVC_ORDER_COLS = [
  'id', 'order_code', 'user_id', 'service_slug', 'category_id', 'request_enc',
  'request_summary', 'response_json', 'file_path', 'file_mime', 'file_ext',
  'price_charged_inr', 'wholesale_cost_inr', 'refunded', 'status',
  'primeapi_ref_id', 'primeapi_message', 'created_at', 'updated_at',
];

const MONEY_COLS = new Set([
  'wallet_balance_inr', 'amount_inr', 'balance_after_inr', 'retail_price_inr',
  'upstream_price_inr', 'price_charged_inr', 'wholesale_cost_inr',
]);
const INT_COLS = new Set([
  'id', 'user_id', 'order_id', 'payment_verified_by', 'updated_by',
  'is_active', 'is_enabled', 'upstream_available', 'admin_disabled',
  'screenshot_available', 'primeapi_refunded', 'user_refunded', 'refunded',
]);

function normalizeVal(col, val) {
  if (val === undefined || val === null) return null;
  if (INT_COLS.has(col)) return typeof val === 'boolean' ? (val ? 1 : 0) : Number(val);
  if (MONEY_COLS.has(col)) return Math.round(Number(val) * 100) / 100;
  return val;
}

function buildInsertSql(table, cols, placeholderFn) {
  return `INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map((_, i) => placeholderFn(i)).join(', ')})`;
}

/**
 * Executes parameterized multi-row Postgres INSERTs in bounded chunks so syncing
 * N rows takes O(N / chunkSize) network round-trips instead of O(N).
 * Always stays well below Postgres's 65,535 bind parameter limit.
 */
async function execBatchedInsert(client, { table, cols, rows, mapRow, conflictSql = '' }) {
  if (!rows || !rows.length) return;
  const colCount = cols.length;
  const maxRowsPerBatch = Math.max(1, Math.min(200, Math.floor(60000 / colCount)));
  const colList = cols.join(', ');
  const tail = conflictSql ? ` ${conflictSql}` : '';

  for (let start = 0; start < rows.length; start += maxRowsPerBatch) {
    const slice = rows.slice(start, start + maxRowsPerBatch);
    const params = [];
    const tuples = [];
    let p = 1;
    for (const row of slice) {
      const vals = mapRow(row);
      const placeholders = [];
      for (let i = 0; i < colCount; i += 1) {
        placeholders.push(`$${p++}`);
        params.push(vals[i]);
      }
      tuples.push(`(${placeholders.join(',')})`);
    }
    await client.query(`INSERT INTO ${table} (${colList}) VALUES ${tuples.join(',')}${tail}`, params);
  }
}

function parsePgConnectionConfig(rawUrl) {
  const cleaned = String(rawUrl || '').trim();
  if (!cleaned) return null;
  const parsed = new URL(cleaned);
  if (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') {
    throw new Error('DATABASE_URL must use postgres:// or postgresql://');
  }
  const isLoopback = ['127.0.0.1', 'localhost', '::1'].includes(parsed.hostname);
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

const SEQUENCE_MAX_SQL = Object.freeze({
  users: 'SELECT COALESCE(MAX(id), 0) AS max_id FROM users',
  wallet_topups: 'SELECT COALESCE(MAX(id), 0) AS max_id FROM wallet_topups',
  wallet_transactions: 'SELECT COALESCE(MAX(id), 0) AS max_id FROM wallet_transactions',
  orders: 'SELECT COALESCE(MAX(id), 0) AS max_id FROM orders',
  password_reset_orders: 'SELECT COALESCE(MAX(id), 0) AS max_id FROM password_reset_orders',
  service_orders: 'SELECT COALESCE(MAX(id), 0) AS max_id FROM service_orders',
  push_subscriptions: 'SELECT COALESCE(MAX(id), 0) AS max_id FROM push_subscriptions',
  telegram_notifications: 'SELECT COALESCE(MAX(id), 0) AS max_id FROM telegram_notifications',
});

function resetSqliteSequence(db, tableName) {
  const maxSql = Object.prototype.hasOwnProperty.call(SEQUENCE_MAX_SQL, tableName)
    ? SEQUENCE_MAX_SQL[tableName]
    : null;
  if (!maxSql) throw new Error(`Unsupported sequence table: ${String(tableName)}`);
  const maxRow = db.prepare(maxSql).get();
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
 * immutable wallet ledger, business/service settings, per-user pricing, and
 * active/settled encrypted orders (matching wallet debits 1:1 across restarts).
 *
 * Keeps fast synchronous node:sqlite at runtime with zero idle egress.
 */
function createPostgresSync(db, config, { poolFactory = null, pollIntervalMs = 2000 } = {}) {
  const rawUrl = String(config.databaseUrl || '').trim();
  if (!rawUrl) {
    return {
      enabled: false,
      host: null,
      bootstrap: async () => ({ enabled: false, hydratedUsers: 0, seededUsers: 0 }),
      flushNow: async () => ({ synced: false, skipped: true }),
      deleteUser: async () => ({ deleted: false, skipped: true }),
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
      const orders = (await client.query('SELECT * FROM orders ORDER BY id ASC')).rows;
      const resets = (await client.query('SELECT * FROM password_reset_orders ORDER BY id ASC')).rows;
      const svcOrders = (await client.query('SELECT * FROM service_orders ORDER BY id ASC')).rows;
      const pushSubs = (await client.query('SELECT * FROM push_subscriptions ORDER BY id ASC')).rows;
      const tgNotifs = (await client.query('SELECT * FROM telegram_notifications ORDER BY id ASC')).rows;

      db.exec('PRAGMA foreign_keys = OFF');
      try {
        runInTransaction(db, () => {
          db.exec('DELETE FROM telegram_notifications');
          db.exec('DELETE FROM push_subscriptions');
          db.exec('DELETE FROM password_reset_orders');
          db.exec('DELETE FROM service_orders');
          db.exec('DELETE FROM orders');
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
              Number(u.id), u.name, u.email, u.phone, u.password_hash,
              u.state ?? null, u.city ?? null, u.role || 'user',
              Math.round(Number(u.wallet_balance_inr || 0) * 100) / 100,
              u.is_active === 0 || u.is_active === false ? 0 : 1,
              u.created_at, u.updated_at
            );
          }

          const insTopup = db.prepare(
            `INSERT INTO wallet_topups (id, topup_code, user_id, amount_inr, payment_status, utr, payment_submitted_at, payment_verified_at, payment_verified_by, payment_reject_reason, receipt_token, gateway_provider, gateway_order_no, gateway_pay_url, gateway_expires_at, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          );
          for (const t of topups) {
            insTopup.run(
              Number(t.id), t.topup_code, Number(t.user_id),
              Math.round(Number(t.amount_inr || 0) * 100) / 100,
              t.payment_status, t.utr ?? null, t.payment_submitted_at ?? null,
              t.payment_verified_at ?? null,
              t.payment_verified_by == null ? null : Number(t.payment_verified_by),
              t.payment_reject_reason ?? null, t.receipt_token ?? null,
              t.gateway_provider || 'builtin', t.gateway_order_no ?? null,
              t.gateway_pay_url ?? null, t.gateway_expires_at ?? null,
              t.created_at, t.updated_at
            );
          }

          const insWtx = db.prepare(
            `INSERT INTO wallet_transactions (id, user_id, type, amount_inr, balance_after_inr, ref_type, ref_code, note, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
          );
          for (const w of wtx) {
            insWtx.run(
              Number(w.id), Number(w.user_id), w.type,
              Math.round(Number(w.amount_inr || 0) * 100) / 100,
              Math.round(Number(w.balance_after_inr || 0) * 100) / 100,
              w.ref_type ?? null, w.ref_code ?? null, w.note ?? null, w.created_at
            );
          }

          const insSetting = db.prepare('INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)');
          for (const s of settings) insSetting.run(s.key, s.value, s.updated_at);

          const insSvc = db.prepare(
            `INSERT INTO service_settings (slug, retail_price_inr, is_enabled, upstream_available, upstream_price_inr, admin_disabled, fulfillment_mode, last_synced_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
          );
          for (const sv of svcSettings) {
            insSvc.run(
              sv.slug, Math.round(Number(sv.retail_price_inr || 0) * 100) / 100,
              sv.is_enabled === 0 || sv.is_enabled === false ? 0 : 1,
              sv.upstream_available === 0 || sv.upstream_available === false ? 0 : 1,
              sv.upstream_price_inr == null ? null : Math.round(Number(sv.upstream_price_inr) * 100) / 100,
              sv.admin_disabled === 1 || sv.admin_disabled === true ? 1 : 0,
              sv.fulfillment_mode === 'manual' ? 'manual' : 'api',
              sv.last_synced_at ?? null, sv.updated_at
            );
          }

          const insUsp = db.prepare(
            `INSERT INTO user_service_prices (user_id, service_slug, retail_price_inr, updated_by, updated_at)
             VALUES (?, ?, ?, ?, ?)`
          );
          for (const p of userPrices) {
            insUsp.run(
              Number(p.user_id), p.service_slug,
              Math.round(Number(p.retail_price_inr || 0) * 100) / 100,
              p.updated_by == null ? null : Number(p.updated_by),
              p.updated_at
            );
          }

          const insOrder = db.prepare(buildInsertSql('orders', ORDER_COLS, () => '?'));
          for (const o of orders) insOrder.run(...ORDER_COLS.map((c) => normalizeVal(c, o[c])));

          const insReset = db.prepare(buildInsertSql('password_reset_orders', RESET_COLS, () => '?'));
          for (const r of resets) insReset.run(...RESET_COLS.map((c) => normalizeVal(c, r[c])));

          const insSvcOrder = db.prepare(buildInsertSql('service_orders', SVC_ORDER_COLS, () => '?'));
          for (const so of svcOrders) insSvcOrder.run(...SVC_ORDER_COLS.map((c) => normalizeVal(c, so[c])));

          const insPushSub = db.prepare(
            `INSERT INTO push_subscriptions (id, user_id, role, endpoint, p256dh, auth, user_agent, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
          );
          for (const ps of pushSubs) {
            insPushSub.run(
              Number(ps.id), Number(ps.user_id), ps.role === 'admin' ? 'admin' : 'user',
              ps.endpoint, ps.p256dh, ps.auth, ps.user_agent ?? null, ps.created_at, ps.updated_at
            );
          }

          const insTgNotif = db.prepare(
            `INSERT INTO telegram_notifications
             (id, dedupe_key, request_type, request_ref, chat_id, message_html, status, attempt_count, max_attempts, next_attempt_at, last_attempt_at, sent_at, telegram_message_id, last_error, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          );
          for (const tn of tgNotifs) {
            insTgNotif.run(
              Number(tn.id), tn.dedupe_key, tn.request_type, tn.request_ref, String(tn.chat_id),
              tn.message_html, tn.status, Number(tn.attempt_count || 0), Number(tn.max_attempts || 4),
              tn.next_attempt_at ?? null, tn.last_attempt_at ?? null, tn.sent_at ?? null,
              tn.telegram_message_id ?? null, tn.last_error ?? null, tn.created_at, tn.updated_at
            );
          }

          resetSqliteSequence(db, 'users');
          resetSqliteSequence(db, 'wallet_topups');
          resetSqliteSequence(db, 'wallet_transactions');
          resetSqliteSequence(db, 'orders');
          resetSqliteSequence(db, 'password_reset_orders');
          resetSqliteSequence(db, 'service_orders');
          resetSqliteSequence(db, 'push_subscriptions');
          resetSqliteSequence(db, 'telegram_notifications');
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
    const orders = db.prepare('SELECT * FROM orders ORDER BY id ASC').all();
    const resets = db.prepare('SELECT * FROM password_reset_orders ORDER BY id ASC').all();
    const svcOrders = db.prepare('SELECT * FROM service_orders ORDER BY id ASC').all();
    const pushSubs = db.prepare('SELECT * FROM push_subscriptions ORDER BY id ASC').all();
    const tgNotifs = db.prepare('SELECT * FROM telegram_notifications ORDER BY id DESC LIMIT 300').all();

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await execBatchedInsert(client, {
        table: 'users',
        cols: ['id', 'name', 'email', 'phone', 'password_hash', 'state', 'city', 'role', 'wallet_balance_inr', 'is_active', 'created_at', 'updated_at'],
        rows: users,
        mapRow: (u) => [
          u.id, u.name, u.email, u.phone, u.password_hash,
          u.state ?? null, u.city ?? null, u.role,
          Math.round(Number(u.wallet_balance_inr || 0) * 100) / 100,
          u.is_active ? 1 : 0, u.created_at, u.updated_at,
        ],
        conflictSql: `ON CONFLICT (id) DO UPDATE SET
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
      });
      await execBatchedInsert(client, {
        table: 'wallet_topups',
        cols: ['id', 'topup_code', 'user_id', 'amount_inr', 'payment_status', 'utr', 'payment_submitted_at', 'payment_verified_at', 'payment_verified_by', 'payment_reject_reason', 'receipt_token', 'gateway_provider', 'gateway_order_no', 'gateway_pay_url', 'gateway_expires_at', 'created_at', 'updated_at'],
        rows: topups,
        mapRow: (t) => [
          t.id, t.topup_code, t.user_id,
          Math.round(Number(t.amount_inr || 0) * 100) / 100,
          t.payment_status, t.utr ?? null, t.payment_submitted_at ?? null,
          t.payment_verified_at ?? null, t.payment_verified_by ?? null,
          t.payment_reject_reason ?? null, t.receipt_token ?? null,
          t.gateway_provider || 'builtin', t.gateway_order_no ?? null,
          t.gateway_pay_url ?? null, t.gateway_expires_at ?? null,
          t.created_at, t.updated_at,
        ],
        conflictSql: `ON CONFLICT (id) DO UPDATE SET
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
      });
      await execBatchedInsert(client, {
        table: 'wallet_transactions',
        cols: ['id', 'user_id', 'type', 'amount_inr', 'balance_after_inr', 'ref_type', 'ref_code', 'note', 'created_at'],
        rows: wtx,
        mapRow: (w) => [
          w.id, w.user_id, w.type,
          Math.round(Number(w.amount_inr || 0) * 100) / 100,
          Math.round(Number(w.balance_after_inr || 0) * 100) / 100,
          w.ref_type ?? null, w.ref_code ?? null, w.note ?? null, w.created_at,
        ],
        conflictSql: 'ON CONFLICT (id) DO NOTHING',
      });
      await execBatchedInsert(client, {
        table: 'settings',
        cols: ['key', 'value', 'updated_at'],
        rows: settings,
        mapRow: (s) => [s.key, s.value, s.updated_at],
        conflictSql: 'ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = EXCLUDED.updated_at',
      });
      await execBatchedInsert(client, {
        table: 'service_settings',
        cols: ['slug', 'retail_price_inr', 'is_enabled', 'upstream_available', 'upstream_price_inr', 'admin_disabled', 'fulfillment_mode', 'last_synced_at', 'updated_at'],
        rows: svcSettings,
        mapRow: (sv) => [
          sv.slug, Math.round(Number(sv.retail_price_inr || 0) * 100) / 100,
          sv.is_enabled ? 1 : 0, sv.upstream_available ? 1 : 0,
          sv.upstream_price_inr == null ? null : Math.round(Number(sv.upstream_price_inr) * 100) / 100,
          sv.admin_disabled ? 1 : 0, sv.fulfillment_mode === 'manual' ? 'manual' : 'api',
          sv.last_synced_at ?? null, sv.updated_at,
        ],
        conflictSql: `ON CONFLICT (slug) DO UPDATE SET
          retail_price_inr = EXCLUDED.retail_price_inr,
          is_enabled = EXCLUDED.is_enabled,
          upstream_available = EXCLUDED.upstream_available,
          upstream_price_inr = EXCLUDED.upstream_price_inr,
          admin_disabled = EXCLUDED.admin_disabled,
          fulfillment_mode = EXCLUDED.fulfillment_mode,
          last_synced_at = EXCLUDED.last_synced_at,
          updated_at = EXCLUDED.updated_at`,
      });

      // Mutable/retention-pruned tables replace atomically inside the transaction
      // (users, wallet_topups, and wallet_transactions are NEVER deleted).
      await client.query('DELETE FROM user_service_prices');
      await execBatchedInsert(client, {
        table: 'user_service_prices',
        cols: ['user_id', 'service_slug', 'retail_price_inr', 'updated_by', 'updated_at'],
        rows: userPrices,
        mapRow: (p) => [p.user_id, p.service_slug, Math.round(Number(p.retail_price_inr || 0) * 100) / 100, p.updated_by ?? null, p.updated_at],
      });

      await client.query('DELETE FROM telegram_notifications');
      await client.query('DELETE FROM push_subscriptions');
      await client.query('DELETE FROM password_reset_orders');
      await client.query('DELETE FROM service_orders');
      await client.query('DELETE FROM orders');

      await execBatchedInsert(client, {
        table: 'orders',
        cols: ORDER_COLS,
        rows: orders,
        mapRow: (o) => ORDER_COLS.map((c) => normalizeVal(c, o[c])),
      });
      await execBatchedInsert(client, {
        table: 'password_reset_orders',
        cols: RESET_COLS,
        rows: resets,
        mapRow: (r) => RESET_COLS.map((c) => normalizeVal(c, r[c])),
      });
      await execBatchedInsert(client, {
        table: 'service_orders',
        cols: SVC_ORDER_COLS,
        rows: svcOrders,
        mapRow: (so) => SVC_ORDER_COLS.map((c) => normalizeVal(c, so[c])),
      });
      await execBatchedInsert(client, {
        table: 'push_subscriptions',
        cols: ['id', 'user_id', 'role', 'endpoint', 'p256dh', 'auth', 'user_agent', 'created_at', 'updated_at'],
        rows: pushSubs,
        mapRow: (ps) => [ps.id, ps.user_id, ps.role === 'admin' ? 'admin' : 'user', ps.endpoint, ps.p256dh, ps.auth, ps.user_agent ?? null, ps.created_at, ps.updated_at],
      });
      await execBatchedInsert(client, {
        table: 'telegram_notifications',
        cols: ['id', 'dedupe_key', 'request_type', 'request_ref', 'chat_id', 'message_html', 'status', 'attempt_count', 'max_attempts', 'next_attempt_at', 'last_attempt_at', 'sent_at', 'telegram_message_id', 'last_error', 'created_at', 'updated_at'],
        rows: tgNotifs,
        mapRow: (tn) => [
          tn.id, tn.dedupe_key, tn.request_type, tn.request_ref, String(tn.chat_id),
          tn.message_html, tn.status, Number(tn.attempt_count || 0), Number(tn.max_attempts || 4),
          tn.next_attempt_at ?? null, tn.last_attempt_at ?? null, tn.sent_at ?? null,
          tn.telegram_message_id ?? null, tn.last_error ?? null, tn.created_at, tn.updated_at,
        ],
      });

      await client.query('COMMIT');
      lastSyncedRev = targetRev;
      return { synced: true, users: users.length, orders: orders.length, serviceOrders: svcOrders.length };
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

  async function deleteUser(userId) {
    const uid = Number(userId);
    if (!Number.isInteger(uid) || uid <= 0) {
      throw new Error('Invalid userId for Postgres deletion');
    }
    while (activePush) {
      await activePush;
    }
    const runDelete = async () => {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query('DELETE FROM push_subscriptions WHERE user_id = $1', [uid]);
        await client.query('DELETE FROM password_reset_orders WHERE user_id = $1', [uid]);
        await client.query('DELETE FROM service_orders WHERE user_id = $1', [uid]);
        await client.query('DELETE FROM orders WHERE user_id = $1', [uid]);
        await client.query('DELETE FROM user_service_prices WHERE user_id = $1', [uid]);
        await client.query('DELETE FROM wallet_transactions WHERE user_id = $1', [uid]);
        await client.query('DELETE FROM wallet_topups WHERE user_id = $1', [uid]);
        const delUser = await client.query("DELETE FROM users WHERE id = $1 AND role != 'admin'", [uid]);
        await client.query('COMMIT');
        return { deleted: Number(delUser.rowCount || 0) > 0 };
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
    };
    activePush = runDelete().finally(() => {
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
    deleteUser,
    start,
    stop,
  };
}

module.exports = { createPostgresSync, POSTGRES_SCHEMA_SQL, parsePgConnectionConfig };
