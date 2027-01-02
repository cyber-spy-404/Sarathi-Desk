'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createTestServer } = require('./helpers');
const { createConfig } = require('../src/config');
const { openDatabase } = require('../src/db');
const { hashPassword, encryptText } = require('../src/crypto');
const { createWalletService } = require('../src/services/wallet');
const { createPostgresSync } = require('../src/services/postgresSync');

test('wallet DB enforces unique topup/refund idempotency indexes and cleans up orphan unpaid topups on gateway failure', async () => {
  const srv = await createTestServer();
  try {
    const user = srv.client();
    await user.req('/api/auth/register', {
      method: 'POST',
      body: { name: 'Wallet Guard', email: 'wguard@test.local', phone: '9800011122', password: 'Password123!' },
    });
    const userId = (await user.req('/api/auth/me')).data.data.user.id;
    const now = new Date().toISOString();

    // 1. Direct DB insert of duplicate CREDIT_TOPUP for same ref_code must fail UNIQUE constraint
    srv.db
      .prepare(
        `INSERT INTO wallet_transactions (user_id, type, amount_inr, balance_after_inr, ref_type, ref_code, note, created_at)
         VALUES (?, 'CREDIT_TOPUP', 500, 500, 'wallet_topup', 'WLTESTDUP001', 'first', ?)`
      )
      .run(userId, now);
    assert.throws(() => {
      srv.db
        .prepare(
          `INSERT INTO wallet_transactions (user_id, type, amount_inr, balance_after_inr, ref_type, ref_code, note, created_at)
           VALUES (?, 'CREDIT_TOPUP', 500, 1000, 'wallet_topup', 'WLTESTDUP001', 'dup', ?)`
        )
        .run(userId, now);
    }, /UNIQUE/i);

    // 2. creditRefund is strictly idempotent & rejects invalid amounts
    const walletSvc = createWalletService(srv.db, srv.config);
    srv.db.prepare('UPDATE users SET wallet_balance_inr = 500 WHERE id = ?').run(userId);
    assert.throws(() => walletSvc.creditRefund({ userId, amountInr: 0, refType: 'order', refCode: 'LLZERO1' }));
    assert.throws(() => walletSvc.creditRefund({ userId, amountInr: -10, refType: 'order', refCode: 'LLNEG1' }));

    const b1 = walletSvc.creditRefund({ userId, amountInr: 100, refType: 'order', refCode: 'LLREF1', note: 'first refund' });
    const b2 = walletSvc.creditRefund({ userId, amountInr: 100, refType: 'order', refCode: 'LLREF1', note: 'dup refund' });
    assert.equal(b1, 600);
    assert.equal(b2, 600);
    const refCnt = srv.db
      .prepare("SELECT COUNT(*) AS cnt FROM wallet_transactions WHERE ref_type = 'order' AND ref_code = 'LLREF1' AND type = 'CREDIT_REFUND'")
      .get().cnt;
    assert.equal(refCnt, 1);

    // 3. Orphan unpaid top-up row is removed if PayFlow fails to create QR in production mode
    const failingPayflow = {
      enabled: true,
      createOrder: async () => ({ ok: false, error: 'gateway down' }),
    };
    const prodWallet = createWalletService(srv.db, { ...srv.config, isProd: true }, failingPayflow);
    const beforeCnt = srv.db.prepare('SELECT COUNT(*) AS cnt FROM wallet_topups').get().cnt;
    const failed = await prodWallet.createTopup({ userId, amount: 500, customerName: 'Wallet Guard', ip: '127.0.0.1' });
    assert.equal(failed.ok, false);
    assert.equal(failed.code, 502);
    const afterCnt = srv.db.prepare('SELECT COUNT(*) AS cnt FROM wallet_topups').get().cnt;
    assert.equal(afterCnt, beforeCnt);
  } finally {
    await srv.close();
  }
});

test('getUserWalletSummary computes exact integer-paise reconciliation across >100 ledger entries and flags balance drift', async () => {
  const srv = await createTestServer();
  try {
    const user = srv.client();
    await user.req('/api/auth/register', {
      method: 'POST',
      body: { name: 'Reconcile User', email: 'rec@test.local', phone: '9800011133', password: 'Password123!' },
    });
    const userId = (await user.req('/api/auth/me')).data.data.user.id;
    const now = new Date().toISOString();

    const ins = srv.db.prepare(
      `INSERT INTO wallet_transactions (user_id, type, amount_inr, balance_after_inr, ref_type, ref_code, note, created_at)
       VALUES (?, ?, ?, ?, 'test', ?, 'tx', ?)`
    );
    // 1 top-up (+1000.00), then 105 small debits (-0.33 each = -34.65) -> exact balance 965.35 (tests >100 LIMIT + paise precision)
    let balPaise = 100000;
    ins.run(userId, 'CREDIT_TOPUP', 1000, 1000, 'WL_REC_1', now);
    for (let i = 1; i <= 105; i++) {
      balPaise -= 33;
      ins.run(userId, 'DEBIT_ORDER', -0.33, balPaise / 100, `LL_REC_${i}`, now);
    }
    srv.db.prepare('UPDATE users SET wallet_balance_inr = ? WHERE id = ?').run(balPaise / 100, userId);

    const summary = (await user.req('/api/wallet')).data.data;
    assert.equal(summary.transactions.length, 100);
    assert.equal(summary.balance_inr, 965.35);
    assert.equal(summary.ledger_balance_inr, 965.35);
    assert.equal(summary.total_credited_inr, 1000);
    assert.equal(summary.total_debited_inr, 34.65);
    assert.equal(summary.total_refunded_inr, 0);
    assert.equal(summary.reconciled, true);

    // Tamper balance directly -> reconciled flips false
    srv.db.prepare('UPDATE users SET wallet_balance_inr = 966.35 WHERE id = ?').run(userId);
    const drifted = (await user.req('/api/wallet')).data.data;
    assert.equal(drifted.reconciled, false);
    assert.equal(drifted.ledger_balance_inr, 965.35);
  } finally {
    await srv.close();
  }
});

test('postgresSync persists wallet-paid orders, service_orders, and password_reset_orders across wiped restarts and mirrors retention deletes', async () => {
  const tables = ['users', 'wallet_topups', 'wallet_transactions', 'settings', 'service_settings', 'user_service_prices', 'orders', 'service_orders', 'password_reset_orders', 'push_subscriptions', 'telegram_notifications'];
  const store = Object.fromEntries(tables.map((t) => [t, new Map()]));
  const fakePool = {
    factory: () => ({
      query: async (sql, params = []) => makeClient().query(sql, params),
      connect: async () => makeClient(),
      end: async () => {},
    }),
  };
  function makeClient() {
    let snap = null;
    return {
      async query(sql, params = []) {
        const q = String(sql).trim();
        if (q === 'BEGIN') {
          snap = Object.fromEntries(tables.map((t) => [t, new Map(store[t])]));
          return { rows: [] };
        }
        if (q === 'ROLLBACK') {
          if (snap) for (const t of tables) store[t] = snap[t];
          snap = null;
          return { rows: [] };
        }
        if (q === 'COMMIT') {
          snap = null;
          return { rows: [] };
        }
        if (/^(CREATE|ALTER)/i.test(q)) return { rows: [] };
        if (q.startsWith('SELECT * FROM ')) {
          const m = /^SELECT \* FROM ([a-z_]+)/.exec(q);
          return { rows: [...store[m[1]].values()] };
        }
        if (q.startsWith('DELETE FROM ')) {
          const m = /^DELETE FROM ([a-z_]+)/.exec(q);
          store[m[1]].clear();
          return { rows: [] };
        }
        if (q.startsWith('INSERT INTO ')) {
          const m = /^INSERT INTO ([a-z_]+)\s*\(([^)]+)\)/.exec(q);
          const tbl = m[1];
          const cols = m[2].split(',').map((c) => c.trim());
          for (let offset = 0; offset < params.length; offset += cols.length) {
            const obj = {};
            cols.forEach((c, i) => { obj[c] = params[offset + i]; });
            const pk = tbl === 'settings' ? obj.key : tbl === 'service_settings' ? obj.slug : tbl === 'user_service_prices' ? `${obj.user_id}:${obj.service_slug}` : Number(obj.id);
            if (tbl === 'wallet_transactions' && store[tbl].has(pk)) continue;
            store[tbl].set(pk, obj);
          }
          return { rows: [] };
        }
        throw new Error(`Unexpected SQL: ${q}`);
      },
      release() {},
    };
  }

  function makeDb() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sd-wallet-pg-'));
    const config = createConfig({
      NODE_ENV: 'test',
      DATA_DIR: dir,
      DATABASE_URL: 'postgresql://u:p@ep-test.ap-southeast-1.aws.neon.tech/neondb?sslmode=require',
      DISABLE_BACKGROUND_POLL: '1',
      APP_SECRET: 'a'.repeat(64),
      QR_SIGNING_SECRET: 'b'.repeat(64),
      DATA_ENCRYPTION_KEY: 'c'.repeat(64),
      ADMIN_EMAIL: 'admin@test.local',
      ADMIN_PHONE: '9000000001',
      ADMIN_PASSWORD: 'AdminPassword!123',
    });
    const { db } = openDatabase(config);
    return { config, db, cleanup: () => { try { db.close(); } catch {} fs.rmSync(dir, { recursive: true, force: true }); } };
  }

  const d1 = makeDb();
  const s1 = createPostgresSync(d1.db, d1.config, { poolFactory: fakePool.factory });
  try {
    await s1.bootstrap();
    const now = new Date().toISOString();
    const uid = Number(
      d1.db.prepare("INSERT INTO users (name, email, phone, password_hash, role, wallet_balance_inr, is_active, created_at, updated_at) VALUES ('Buyer', 'buyer@test.local', '9111122222', ?, 'user', 0, 1, ?, ?)").run(hashPassword('BuyerPass!123'), now, now).lastInsertRowid
    );
    d1.db.prepare("INSERT INTO wallet_transactions (user_id, type, amount_inr, balance_after_inr, ref_type, ref_code, note, created_at) VALUES (?, 'CREDIT_TOPUP', 100, 100, 'wallet_topup', 'WL1', 'topup', ?)").run(uid, now);
    d1.db.prepare("INSERT INTO wallet_transactions (user_id, type, amount_inr, balance_after_inr, ref_type, ref_code, note, created_at) VALUES (?, 'DEBIT_ORDER', -100, 0, 'order', 'LL_PERSIST_1', 'debit', ?)").run(uid, now);
    const encPass = encryptText('SECRET_LL_PASS', d1.config.dataEncryptionKey);
    const oid = Number(
      d1.db.prepare("INSERT INTO orders (order_code, user_id, application_id, dob, ll_password_enc, state, price_charged_inr, payment_status, payment_method, order_status, created_at, updated_at) VALUES ('LL_PERSIST_1', ?, '1234567890', '01/01/2000', ?, 'West Bengal', 100, 'VERIFIED', 'wallet', 'PENDING', ?, ?)").run(uid, encPass, now, now).lastInsertRowid
    );
    d1.db.prepare("INSERT INTO service_orders (order_code, user_id, service_slug, category_id, request_enc, request_summary, price_charged_inr, status, created_at, updated_at) VALUES ('SV_PERSIST_1', ?, 'rc-hd-pdf', 'vehicle', ?, 'rcno=WB01', 20, 'SUCCESS', ?, ?)").run(uid, encryptText('{"rcno":"WB01"}', d1.config.dataEncryptionKey), now, now);
    d1.db.prepare("INSERT INTO password_reset_orders (reset_code, order_id, user_id, application_id, ist_day, price_charged_inr, payment_status, status, created_at, updated_at) VALUES ('PR_PERSIST_1', ?, ?, '1234567890', '2026-12-27', 20, 'VERIFIED', 'SENT', ?, ?)").run(oid, uid, now, now);

    const flushed = await s1.flushNow();
    assert.equal(flushed.synced, true);
    assert.equal(store.orders.size, 1);
    assert.equal(store.service_orders.size, 1);
    assert.equal(store.password_reset_orders.size, 1);
    assert.equal(store.orders.get(oid).ll_password_enc.includes('SECRET_LL_PASS'), false);

    // Retention delete of service_order mirrors cleanly to Postgres while keeping wallet_transactions
    d1.db.prepare("DELETE FROM service_orders WHERE order_code = 'SV_PERSIST_1'").run();
    await s1.flushNow();
    assert.equal(store.service_orders.size, 0);
    assert.equal(store.wallet_transactions.size, 2);
  } finally {
    await s1.stop();
    d1.cleanup();
  }

  // Wiped restart #2 hydrates exact orders + wallet transactions + user balance
  const d2 = makeDb();
  const s2 = createPostgresSync(d2.db, d2.config, { poolFactory: fakePool.factory });
  try {
    const b2 = await s2.bootstrap();
    assert.equal(b2.hydratedUsers, 2);
    const o = d2.db.prepare("SELECT * FROM orders WHERE order_code = 'LL_PERSIST_1'").get();
    assert.ok(o);
    assert.equal(o.order_status, 'PENDING');
    const pr = d2.db.prepare("SELECT * FROM password_reset_orders WHERE reset_code = 'PR_PERSIST_1'").get();
    assert.ok(pr);
    assert.equal(pr.order_id, o.id);
    assert.equal(d2.db.prepare('SELECT COUNT(*) AS cnt FROM wallet_transactions').get().cnt, 2);
  } finally {
    await s2.stop();
    d2.cleanup();
  }
});
