'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createConfig } = require('../src/config');
const { openDatabase } = require('../src/db');
const { hashPassword, verifyPassword } = require('../src/crypto');
const { createPostgresSync, parsePgConnectionConfig } = require('../src/services/postgresSync');

function createFakePgPool() {
  const store = {
    users: new Map(),
    wallet_topups: new Map(),
    wallet_transactions: new Map(),
    settings: new Map(),
    service_settings: new Map(),
    user_service_prices: new Map(),
    orders: new Map(),
    service_orders: new Map(),
    password_reset_orders: new Map(),
    push_subscriptions: new Map(),
    telegram_notifications: new Map(),
  };
  let queryCount = 0;
  let failNextCommit = false;

  function makeClient() {
    let txSnapshot = null;
    return {
      async query(sql, params = []) {
        queryCount += 1;
        const q = String(sql).trim();
        if (q === 'BEGIN') {
          txSnapshot = {
            users: new Map(store.users),
            wallet_topups: new Map(store.wallet_topups),
            wallet_transactions: new Map(store.wallet_transactions),
            settings: new Map(store.settings),
            service_settings: new Map(store.service_settings),
            user_service_prices: new Map(store.user_service_prices),
            orders: new Map(store.orders),
            service_orders: new Map(store.service_orders),
            password_reset_orders: new Map(store.password_reset_orders),
            push_subscriptions: new Map(store.push_subscriptions),
            telegram_notifications: new Map(store.telegram_notifications),
          };
          return { rows: [] };
        }
        if (q === 'ROLLBACK') {
          if (txSnapshot) Object.assign(store, txSnapshot);
          txSnapshot = null;
          return { rows: [] };
        }
        if (q === 'COMMIT') {
          if (failNextCommit) {
            failNextCommit = false;
            throw new Error('simulated commit failure');
          }
          txSnapshot = null;
          return { rows: [] };
        }
        if (q.startsWith('CREATE TABLE IF NOT EXISTS') || q.startsWith('CREATE INDEX') || q.startsWith('CREATE UNIQUE INDEX')) return { rows: [] };
        if (q === 'SELECT * FROM users ORDER BY id ASC') {
          return { rows: [...store.users.values()].sort((a, b) => a.id - b.id) };
        }
        if (q === 'SELECT * FROM wallet_topups ORDER BY id ASC') {
          return { rows: [...store.wallet_topups.values()].sort((a, b) => a.id - b.id) };
        }
        if (q === 'SELECT * FROM wallet_transactions ORDER BY id ASC') {
          return { rows: [...store.wallet_transactions.values()].sort((a, b) => a.id - b.id) };
        }
        if (q === 'SELECT * FROM orders ORDER BY id ASC') return { rows: [...store.orders.values()] };
        if (q === 'SELECT * FROM service_orders ORDER BY id ASC') return { rows: [...store.service_orders.values()] };
        if (q === 'SELECT * FROM password_reset_orders ORDER BY id ASC') return { rows: [...store.password_reset_orders.values()] };
        if (q === 'SELECT * FROM push_subscriptions ORDER BY id ASC') return { rows: [...store.push_subscriptions.values()] };
        if (q === 'SELECT * FROM telegram_notifications ORDER BY id ASC') return { rows: [...store.telegram_notifications.values()] };
        if (q === 'SELECT * FROM settings') return { rows: [...store.settings.values()] };
        if (q === 'SELECT * FROM service_settings') return { rows: [...store.service_settings.values()] };
        if (q === 'SELECT * FROM user_service_prices') return { rows: [...store.user_service_prices.values()] };
        if (q === 'DELETE FROM orders') { store.orders.clear(); return { rows: [] }; }
        if (q === 'DELETE FROM service_orders') { store.service_orders.clear(); return { rows: [] }; }
        if (q === 'DELETE FROM telegram_notifications') { store.telegram_notifications.clear(); return { rows: [] }; }
        if (q === 'DELETE FROM push_subscriptions') { store.push_subscriptions.clear(); return { rows: [] }; }
        if (q === 'DELETE FROM password_reset_orders') { store.password_reset_orders.clear(); return { rows: [] }; }
        if (q.startsWith('INSERT INTO users')) {
          const [id, name, email, phone, password_hash, state, city, role, wallet_balance_inr, is_active, created_at, updated_at] = params;
          store.users.set(Number(id), { id: Number(id), name, email, phone, password_hash, state, city, role, wallet_balance_inr, is_active, created_at, updated_at });
          return { rows: [] };
        }
        if (q.startsWith('INSERT INTO wallet_topups')) {
          const [id, topup_code, user_id, amount_inr, payment_status, utr, payment_submitted_at, payment_verified_at, payment_verified_by, payment_reject_reason, receipt_token, gateway_provider, gateway_order_no, gateway_pay_url, gateway_expires_at, created_at, updated_at] = params;
          store.wallet_topups.set(Number(id), { id: Number(id), topup_code, user_id: Number(user_id), amount_inr, payment_status, utr, payment_submitted_at, payment_verified_at, payment_verified_by, payment_reject_reason, receipt_token, gateway_provider, gateway_order_no, gateway_pay_url, gateway_expires_at, created_at, updated_at });
          return { rows: [] };
        }
        if (q.startsWith('INSERT INTO wallet_transactions')) {
          const [id, user_id, type, amount_inr, balance_after_inr, ref_type, ref_code, note, created_at] = params;
          store.wallet_transactions.set(Number(id), { id: Number(id), user_id: Number(user_id), type, amount_inr, balance_after_inr, ref_type, ref_code, note, created_at });
          return { rows: [] };
        }
        if (q.startsWith('INSERT INTO settings')) {
          const [key, value, updated_at] = params;
          store.settings.set(key, { key, value, updated_at });
          return { rows: [] };
        }
        if (q.startsWith('INSERT INTO service_settings')) {
          const [slug, retail_price_inr, is_enabled, upstream_available, upstream_price_inr, admin_disabled, fulfillment_mode, last_synced_at, updated_at] = params;
          store.service_settings.set(slug, { slug, retail_price_inr, is_enabled, upstream_available, upstream_price_inr, admin_disabled, fulfillment_mode, last_synced_at, updated_at });
          return { rows: [] };
        }
        if (q === 'DELETE FROM user_service_prices') {
          store.user_service_prices.clear();
          return { rows: [] };
        }
        if (q.startsWith('INSERT INTO telegram_notifications')) {
          const [id, dedupe_key, request_type, request_ref, chat_id, message_html, status, attempt_count, max_attempts, next_attempt_at, last_attempt_at, sent_at, telegram_message_id, last_error, created_at, updated_at] = params;
          store.telegram_notifications.set(Number(id), { id: Number(id), dedupe_key, request_type, request_ref, chat_id, message_html, status, attempt_count, max_attempts, next_attempt_at, last_attempt_at, sent_at, telegram_message_id, last_error, created_at, updated_at });
          return { rows: [] };
        }
        if (q.startsWith('INSERT INTO push_subscriptions')) {
          const [id, user_id, role, endpoint, p256dh, auth, user_agent, created_at, updated_at] = params;
          store.push_subscriptions.set(Number(id), { id: Number(id), user_id: Number(user_id), role, endpoint, p256dh, auth, user_agent, created_at, updated_at });
          return { rows: [] };
        }
        if (q.startsWith('INSERT INTO user_service_prices')) {
          const [user_id, service_slug, retail_price_inr, updated_by, updated_at] = params;
          store.user_service_prices.set(`${user_id}:${service_slug}`, { user_id: Number(user_id), service_slug, retail_price_inr, updated_by, updated_at });
          return { rows: [] };
        }
        throw new Error(`Unexpected fake query: ${q}`);
      },
      release() {},
    };
  }

  return {
    store,
    getQueryCount: () => queryCount,
    setFailNextCommit: (v) => { failNextCommit = v; },
    factory: () => ({
      query: (sql, params) => makeClient().query(sql, params),
      connect: async () => makeClient(),
      end: async () => {},
    }),
  };
}

function makeTempDb(overrides = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sd-pg-sync-'));
  const config = createConfig({
    NODE_ENV: 'test',
    DATA_DIR: dir,
    DISABLE_BACKGROUND_POLL: '1',
    APP_SECRET: 'a'.repeat(64),
    QR_SIGNING_SECRET: 'b'.repeat(64),
    DATA_ENCRYPTION_KEY: 'c'.repeat(64),
    ADMIN_EMAIL: 'admin@test.local',
    ADMIN_PHONE: '9999999999',
    ADMIN_PASSWORD: 'AdminPassword!123',
    ...overrides,
  });
  const { db } = openDatabase(config);
  return {
    dir,
    config,
    db,
    cleanup: () => {
      try { db.close(); } catch {}
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

test('postgresSync enforces TLS/scheme validation and stays disabled cleanly when DATABASE_URL is unset', async () => {
  assert.throws(() => parsePgConnectionConfig('http://evil.local/db'), /postgres/);
  const remote = parsePgConnectionConfig('postgresql://u:p@ep-cool.ap-southeast-1.aws.neon.tech/neondb?sslmode=require');
  assert.equal(remote.host, 'ep-cool.ap-southeast-1.aws.neon.tech');
  assert.deepEqual(remote.poolConfig.ssl, { rejectUnauthorized: true });
  assert.equal(remote.poolConfig.connectionString.includes('sslmode='), false);

  const local = parsePgConnectionConfig('postgres://u:p@127.0.0.1:5432/test');
  assert.equal(local.poolConfig.ssl, false);

  const env = makeTempDb({ DATABASE_URL: '' });
  try {
    const sync = createPostgresSync(env.db, env.config);
    assert.equal(sync.enabled, false);
    const res = await sync.bootstrap();
    assert.equal(res.enabled, false);
  } finally {
    env.cleanup();
  }
});

test('postgresSync persists user IDs, scrypt password hashes, wallets & prices across wiped Render Free restarts with zero idle egress', async () => {
  const fakePg = createFakePgPool();
  const dbUrl = 'postgresql://user:pass@ep-sarathi.ap-southeast-1.aws.neon.tech/neondb?sslmode=require';

  // Container #1: seed admin + register user + update password + credit wallet + custom price
  const env1 = makeTempDb({ DATABASE_URL: dbUrl });
  const sync1 = createPostgresSync(env1.db, env1.config, { poolFactory: fakePg.factory });
  try {
    const b1 = await sync1.bootstrap();
    assert.equal(b1.enabled, true);
    assert.equal(b1.seededUsers, 1);

    // Zero egress when idle: flushNow skips Postgres when rev hasn't changed
    const qBeforeIdle = fakePg.getQueryCount();
    const idleRes = await sync1.flushNow();
    assert.equal(idleRes.skipped, true);
    assert.equal(fakePg.getQueryCount(), qBeforeIdle);

    const now = new Date().toISOString();
    const userHash = hashPassword('UserStrong!2026');
    const info = env1.db
      .prepare(
        `INSERT INTO users (name, email, phone, state, city, password_hash, role, wallet_balance_inr, is_active, created_at, updated_at)
         VALUES ('Rahul Test', 'rahul@example.com', '9876543210', 'West Bengal', 'Raiganj', ?, 'user', 500, 1, ?, ?)`
      )
      .run(userHash, now, now);
    const userId = Number(info.lastInsertRowid);
    assert.equal(userId, 2);

    env1.db
      .prepare(
        `INSERT INTO user_service_prices (user_id, service_slug, retail_price_inr, updated_by, updated_at)
         VALUES (?, 'll-exam-pass', 85, 1, ?)`
      )
      .run(userId, now);

    // Simulate failed commit -> rolls back cleanly and keeps rev dirty for retry
    fakePg.setFailNextCommit(true);
    await assert.rejects(() => sync1.flushNow(), /simulated commit failure/);

    const flushRes = await sync1.flushNow();
    assert.equal(flushRes.synced, true);
    assert.equal(flushRes.users, 2);
    assert.equal(fakePg.store.users.get(2).email, 'rahul@example.com');
    assert.equal(fakePg.store.users.get(2).password_hash, userHash);
    assert.equal(fakePg.store.users.get(2).password_hash.includes('UserStrong!2026'), false);
  } finally {
    await sync1.stop();
    env1.cleanup();
  }

  // Container #2: brand-new empty ephemeral SQLite (simulating Render Free restart/deploy!)
  const env2 = makeTempDb({ DATABASE_URL: dbUrl, ADMIN_EMAIL: 'different-seed@test.local', ADMIN_PHONE: '8888888888' });
  const sync2 = createPostgresSync(env2.db, env2.config, { poolFactory: fakePg.factory });
  try {
    const b2 = await sync2.bootstrap();
    assert.equal(b2.enabled, true);
    assert.equal(b2.hydratedUsers, 2);

    // Exact user ID, hashed password, wallet balance, and custom service price restored!
    const restoredAdmin = env2.db.prepare("SELECT * FROM users WHERE role = 'admin'").get();
    assert.equal(restoredAdmin.email, 'admin@test.local');
    const restoredUser = env2.db.prepare('SELECT * FROM users WHERE id = 2').get();
    assert.equal(restoredUser.email, 'rahul@example.com');
    assert.equal(restoredUser.wallet_balance_inr, 500);
    assert.equal(verifyPassword('UserStrong!2026', restoredUser.password_hash), true);

    const priceRow = env2.db.prepare("SELECT retail_price_inr FROM user_service_prices WHERE user_id = 2 AND service_slug = 'll-exam-pass'").get();
    assert.equal(priceRow.retail_price_inr, 85);

    // Sequence reset prevents ID collision on next signup (must get id = 3)
    const now = new Date().toISOString();
    const nextInfo = env2.db
      .prepare(
        `INSERT INTO users (name, email, phone, password_hash, role, is_active, created_at, updated_at)
         VALUES ('Priya Test', 'priya@example.com', '9123456789', ?, 'user', 1, ?, ?)`
      )
      .run(hashPassword('PriyaStrong!2026'), now, now);
    assert.equal(Number(nextInfo.lastInsertRowid), 3);
  } finally {
    await sync2.stop();
    env2.cleanup();
  }
});
