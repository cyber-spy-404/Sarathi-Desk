'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { createTestServer, makeFakeValidJpegBuffer } = require('./helpers');
const { createConfig } = require('../src/config');
const { openDatabase, setUserServicePrice, getUserServicePrices } = require('../src/db');
const { createApp } = require('../src/app');
const { hashPassword, encryptText } = require('../src/crypto');
const { createPostgresSync } = require('../src/services/postgresSync');

test('DELETE /api/admin/users/:id enforces auth, CSRF, admin protection, confirmation email, and cascades all rows & files safely', async () => {
  const srv = await createTestServer();
  const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sarathidesk-outside-'));
  const outsideFile = path.join(outsideDir, 'do-not-delete.jpg');
  fs.writeFileSync(outsideFile, 'sentinel');

  try {
    const anon = srv.client();
    assert.equal((await anon.req('/api/admin/users/2', { method: 'DELETE', body: { confirm_email: 'x@y.z' } })).status, 401);

    const admin = srv.client();
    await admin.req('/api/auth/login', {
      method: 'POST',
      body: { identifier: 'admin@test.local', password: 'StrongAdminPassword!123' },
    });
    const adminId = (await admin.req('/api/auth/me')).data.data.user.id;

    // Register victim (to be deleted) and bystander (must remain untouched)
    const victim = srv.client();
    await victim.req('/api/auth/register', {
      method: 'POST',
      body: { name: 'Delete Me', email: 'deleteme@test.local', phone: '9800099001', password: 'Password123!' },
    });
    const victimId = (await victim.req('/api/auth/me')).data.data.user.id;

    const keeper = srv.client();
    await keeper.req('/api/auth/register', {
      method: 'POST',
      body: { name: 'Keep Me', email: 'keepme@test.local', phone: '9800099002', password: 'Password123!' },
    });
    const keeperId = (await keeper.req('/api/auth/me')).data.data.user.id;

    // Create a second admin account directly to test admin deletion refusal
    const now = new Date().toISOString();
    const otherAdminId = Number(
      srv.db
        .prepare(
          `INSERT INTO users (name, email, phone, password_hash, role, wallet_balance_inr, is_active, created_at, updated_at)
           VALUES ('Admin Two', 'admin2@test.local', '9800099099', ?, 'admin', 0, 1, ?, ?)`
        )
        .run(hashPassword('OtherAdminPass!123'), now, now).lastInsertRowid
    );

    // Non-admin rejected
    assert.equal(
      (await victim.req(`/api/admin/users/${keeperId}`, { method: 'DELETE', body: { confirm_email: 'keepme@test.local' } })).status,
      403
    );

    // Missing CSRF rejected
    assert.equal(
      (
        await admin.req(`/api/admin/users/${victimId}`, {
          method: 'DELETE',
          body: { confirm_email: 'deleteme@test.local' },
          skipCsrf: true,
        })
      ).status,
      403
    );

    // Self-delete & other-admin delete rejected
    assert.equal(
      (await admin.req(`/api/admin/users/${adminId}`, { method: 'DELETE', body: { confirm_email: 'admin@test.local' } })).status,
      400
    );
    assert.equal(
      (await admin.req(`/api/admin/users/${otherAdminId}`, { method: 'DELETE', body: { confirm_email: 'admin2@test.local' } })).status,
      403
    );

    // Wrong / missing confirmation email rejected
    assert.equal((await admin.req(`/api/admin/users/${victimId}`, { method: 'DELETE', body: {} })).status, 422);
    assert.equal(
      (await admin.req(`/api/admin/users/${victimId}`, { method: 'DELETE', body: { confirm_email: 'wrong@test.local' } })).status,
      422
    );
    assert.equal((await admin.req('/api/admin/users/99999', { method: 'DELETE', body: { confirm_email: 'x@y.z' } })).status, 404);

    // Seed rich linked rows + saved disk files for victim AND keeper
    const svcFilesDir = path.join(srv.config.dataDir, 'service_files');
    fs.mkdirSync(svcFilesDir, { recursive: true });
    const photoName = 'victim-photo.jpg';
    const shotName = 'victim-shot.jpg';
    const svcFileName = 'victim-svc.pdf';
    const previewFileName = 'victim-preview.jpg';
    fs.writeFileSync(path.join(srv.config.uploadsDir, photoName), makeFakeValidJpegBuffer());
    fs.writeFileSync(path.join(srv.config.screenshotsDir, shotName), makeFakeValidJpegBuffer());
    fs.writeFileSync(path.join(svcFilesDir, svcFileName), '%PDF-1.4 fake');
    fs.writeFileSync(path.join(svcFilesDir, previewFileName), makeFakeValidJpegBuffer());

    srv.db.prepare('UPDATE users SET wallet_balance_inr = 250 WHERE id = ?').run(victimId);
    srv.db.prepare('UPDATE users SET wallet_balance_inr = 500 WHERE id = ?').run(keeperId);

    const encPass = encryptText('AB12CD', srv.config.dataEncryptionKey);
    const encReq = encryptText('{}', srv.config.dataEncryptionKey);

    const victimOrderId = Number(
      srv.db
        .prepare(
          `INSERT INTO orders (order_code, user_id, application_id, dob, ll_password_enc, state, photo_path, photo_mime, screenshot_path, screenshot_mime, price_charged_inr, payment_status, order_status, created_at, updated_at)
           VALUES ('LLDEL00001', ?, '5511223344', '01/01/2000', ?, 'Maharashtra', ?, 'image/jpeg', ?, 'image/jpeg', 100, 'VERIFIED', 'COMPLETED', ?, ?)`
        )
        .run(victimId, encPass, photoName, shotName, now, now).lastInsertRowid
    );
    // Second order carrying a forged traversal path — must NOT touch outsideFile
    srv.db
      .prepare(
        `INSERT INTO orders (order_code, user_id, application_id, dob, ll_password_enc, state, photo_path, photo_mime, price_charged_inr, payment_status, order_status, created_at, updated_at)
         VALUES ('LLDEL00002', ?, '5511223345', '01/01/2000', ?, 'Maharashtra', ?, 'image/jpeg', 100, 'VERIFIED', 'PENDING', ?, ?)`
      )
      .run(victimId, encPass, path.relative(srv.config.uploadsDir, outsideFile), now, now);

    srv.db
      .prepare(
        `INSERT INTO password_reset_orders (reset_code, order_id, user_id, application_id, ist_day, price_charged_inr, payment_status, status, created_at, updated_at)
         VALUES ('PRDEL00001', ?, ?, '5511223344', '2026-12-30', 20, 'VERIFIED', 'SENT', ?, ?)`
      )
      .run(victimOrderId, victimId, now, now);

    srv.db
      .prepare(
        `INSERT INTO service_orders (order_code, user_id, service_slug, category_id, request_enc, response_json, file_path, file_mime, file_ext, price_charged_inr, status, created_at, updated_at)
         VALUES ('SVDEL00001', ?, 'traffic-rto-challan', 'challan', ?, ?, ?, 'application/pdf', 'pdf', 0, 'SUCCESS', ?, ?)`
      )
      .run(victimId, encReq, JSON.stringify({ preview_file_path: previewFileName }), svcFileName, now, now);

    srv.db
      .prepare(
        `INSERT INTO wallet_topups (topup_code, user_id, amount_inr, payment_status, created_at, updated_at)
         VALUES ('WLDEL00001', ?, 500, 'VERIFIED', ?, ?)`
      )
      .run(victimId, now, now);
    srv.db
      .prepare(
        `INSERT INTO wallet_transactions (user_id, type, amount_inr, balance_after_inr, ref_type, ref_code, note, created_at)
         VALUES (?, 'CREDIT_TOPUP', 500, 500, 'wallet_topup', 'WLDEL00001', 'seed', ?)`
      )
      .run(victimId, now);
    srv.db
      .prepare(
        `INSERT INTO password_reset_tokens (user_id, token_hash, expires_at, created_at)
         VALUES (?, ?, ?, ?)`
      )
      .run(victimId, 'h'.repeat(64), '2099-01-01T00:00:00.000Z', now);
    srv.db
      .prepare(
        `INSERT INTO qr_login_challenges (id, nonce_hash, poll_secret_hash, match_code, status, approved_user_id, created_at, expires_at)
         VALUES ('qrdel1', ?, ?, '1234', 'APPROVED', ?, ?, '2099-01-01T00:00:00.000Z')`
      )
      .run('n'.repeat(64), 'p'.repeat(64), victimId, now);
    setUserServicePrice(srv.db, victimId, 'll-exam-pass', 77, adminId);

    // Keeper order + wallet row must survive untouched
    srv.db
      .prepare(
        `INSERT INTO orders (order_code, user_id, application_id, dob, ll_password_enc, state, price_charged_inr, payment_status, order_status, created_at, updated_at)
         VALUES ('LLKEEP0001', ?, '6611223344', '02/02/2000', ?, 'Gujarat', 100, 'VERIFIED', 'PENDING', ?, ?)`
      )
      .run(keeperId, encPass, now, now);

    // GET /api/admin/users exposes cascade summary counts
    const usersList = (await admin.req('/api/admin/users')).data.data.users;
    const victimEntry = usersList.find((u) => u.id === victimId);
    assert.equal(victimEntry.order_count, 2);
    assert.equal(victimEntry.service_order_count, 1);
    assert.equal(victimEntry.topup_count, 1);
    assert.equal(victimEntry.wallet_tx_count, 1);

    // Execute delete (case-insensitive email match)
    const delRes = await admin.req(`/api/admin/users/${victimId}`, {
      method: 'DELETE',
      body: { confirm_email: 'DELETEME@TEST.LOCAL' },
    });
    assert.equal(delRes.status, 200);
    assert.equal(delRes.data.data.deleted_user_id, victimId);
    assert.equal(delRes.data.data.deleted_counts.orders, 2);
    assert.equal(delRes.data.data.deleted_counts.service_orders, 1);
    assert.equal(delRes.data.data.deleted_counts.password_reset_orders, 1);
    assert.equal(delRes.data.data.deleted_counts.wallet_topups, 1);
    assert.equal(delRes.data.data.deleted_counts.wallet_transactions, 1);
    assert.equal(delRes.data.data.deleted_counts.custom_prices, 1);
    assert.equal(delRes.data.data.deleted_counts.files_removed, 4);

    // Verify all victim records & disk files are gone, outside sentinel intact
    assert.equal(srv.db.prepare('SELECT COUNT(*) AS c FROM users WHERE id = ?').get(victimId).c, 0);
    assert.equal(srv.db.prepare('SELECT COUNT(*) AS c FROM orders WHERE user_id = ?').get(victimId).c, 0);
    assert.equal(srv.db.prepare('SELECT COUNT(*) AS c FROM service_orders WHERE user_id = ?').get(victimId).c, 0);
    assert.equal(srv.db.prepare('SELECT COUNT(*) AS c FROM password_reset_orders WHERE user_id = ?').get(victimId).c, 0);
    assert.equal(srv.db.prepare('SELECT COUNT(*) AS c FROM wallet_topups WHERE user_id = ?').get(victimId).c, 0);
    assert.equal(srv.db.prepare('SELECT COUNT(*) AS c FROM wallet_transactions WHERE user_id = ?').get(victimId).c, 0);
    assert.equal(srv.db.prepare('SELECT COUNT(*) AS c FROM sessions WHERE user_id = ?').get(victimId).c, 0);
    assert.equal(srv.db.prepare('SELECT COUNT(*) AS c FROM password_reset_tokens WHERE user_id = ?').get(victimId).c, 0);
    assert.equal(srv.db.prepare('SELECT COUNT(*) AS c FROM qr_login_challenges WHERE approved_user_id = ?').get(victimId).c, 0);
    assert.equal(getUserServicePrices(srv.db, victimId).size, 0);

    assert.equal(fs.existsSync(path.join(srv.config.uploadsDir, photoName)), false);
    assert.equal(fs.existsSync(path.join(srv.config.screenshotsDir, shotName)), false);
    assert.equal(fs.existsSync(path.join(svcFilesDir, svcFileName)), false);
    assert.equal(fs.existsSync(path.join(svcFilesDir, previewFileName)), false);
    assert.equal(fs.existsSync(outsideFile), true);

    // Deleted user's session immediately invalidated (auth/me reports unauthenticated, protected route returns 401)
    const meAfter = await victim.req('/api/auth/me');
    assert.equal(meAfter.data.data.authenticated, false);
    assert.equal((await victim.req('/api/orders')).status, 401);

    // Keeper completely untouched
    assert.equal(srv.db.prepare('SELECT wallet_balance_inr FROM users WHERE id = ?').get(keeperId).wallet_balance_inr, 500);
    assert.equal(srv.db.prepare('SELECT COUNT(*) AS c FROM orders WHERE user_id = ?').get(keeperId).c, 1);

    // Audit log recorded without email PII in metadata
    const audit = srv.db
      .prepare("SELECT action, entity_id, metadata_json FROM audit_logs WHERE action = 'admin.user_deleted' LIMIT 1")
      .get();
    assert.ok(audit);
    assert.equal(audit.entity_id, String(victimId));
    assert.equal(String(audit.metadata_json || '').includes('deleteme@test.local'), false);
  } finally {
    await srv.close();
    fs.rmSync(outsideDir, { recursive: true, force: true });
  }
});

test('DELETE /api/admin/users/:id fails closed on durable Postgres error and postgresSync.deleteUser prevents resurrection', async () => {
  const tables = ['users', 'wallet_topups', 'wallet_transactions', 'settings', 'service_settings', 'user_service_prices', 'orders', 'service_orders', 'password_reset_orders', 'push_subscriptions', 'telegram_notifications'];
  const store = Object.fromEntries(tables.map((t) => [t, new Map()]));
  let failDelete = false;

  const fakePool = {
    async query() { return { rows: [] }; },
    async end() {},
    async connect() {
      let snap = null;
      return {
        async query(sql, params = []) {
          const q = String(sql).trim();
          if (q === 'BEGIN') {
            snap = Object.fromEntries(tables.map((t) => [t, new Map(store[t])]));
            return { rows: [] };
          }
          if (q === 'COMMIT') { snap = null; return { rows: [] }; }
          if (q === 'ROLLBACK') {
            if (snap) for (const t of tables) store[t] = snap[t];
            snap = null;
            return { rows: [] };
          }
          if (q.startsWith('SELECT * FROM ')) {
            const tbl = q.split(' ')[3];
            return { rows: [...store[tbl].values()] };
          }
          if (q === 'DELETE FROM telegram_notifications') { store.telegram_notifications.clear(); return { rows: [] }; }
          if (q === 'DELETE FROM push_subscriptions') { store.push_subscriptions.clear(); return { rows: [] }; }
          if (q === 'DELETE FROM user_service_prices') { store.user_service_prices.clear(); return { rows: [] }; }
          if (q === 'DELETE FROM password_reset_orders') { store.password_reset_orders.clear(); return { rows: [] }; }
          if (q === 'DELETE FROM service_orders') { store.service_orders.clear(); return { rows: [] }; }
          if (q === 'DELETE FROM orders') { store.orders.clear(); return { rows: [] }; }
          if (q.startsWith('DELETE FROM ') && q.includes('WHERE user_id = $1')) {
            if (failDelete) throw new Error('simulated neon outage');
            const tbl = q.split(' ')[2];
            const uid = Number(params[0]);
            let count = 0;
            for (const [k, v] of store[tbl].entries()) {
              if (Number(v.user_id) === uid) { store[tbl].delete(k); count += 1; }
            }
            return { rowCount: count, rows: [] };
          }
          if (q === "DELETE FROM users WHERE id = $1 AND role != 'admin'") {
            const uid = Number(params[0]);
            const u = store.users.get(uid);
            if (u && u.role !== 'admin') {
              store.users.delete(uid);
              return { rowCount: 1, rows: [] };
            }
            return { rowCount: 0, rows: [] };
          }
          if (q.startsWith('INSERT INTO users')) {
            const [id, name, email, phone, password_hash, state, city, role, wallet_balance_inr, is_active, created_at, updated_at] = params;
            store.users.set(Number(id), { id: Number(id), name, email, phone, password_hash, state, city, role, wallet_balance_inr, is_active, created_at, updated_at });
            return { rows: [] };
          }
          if (q.startsWith('INSERT INTO wallet_topups')) {
            const [id, topup_code, user_id, amount_inr, payment_status] = params;
            store.wallet_topups.set(Number(id), { id: Number(id), topup_code, user_id: Number(user_id), amount_inr, payment_status });
            return { rows: [] };
          }
          if (q.startsWith('INSERT INTO wallet_transactions')) {
            const [id, user_id, type, amount_inr, balance_after_inr] = params;
            store.wallet_transactions.set(Number(id), { id: Number(id), user_id: Number(user_id), type, amount_inr, balance_after_inr });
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
    },
  };

  const dir1 = fs.mkdtempSync(path.join(os.tmpdir(), 'sarathidesk-pgdel1-'));
  const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'sarathidesk-pgdel2-'));
  const cfgBase = {
    NODE_ENV: 'test',
    PRIMEAPI_MODE: 'mock',
    ADMIN_EMAIL: 'admin@test.local',
    ADMIN_PHONE: '9876500000',
    ADMIN_PASSWORD: 'StrongAdminPassword!123',
    APP_SECRET: 'a'.repeat(64),
    QR_SIGNING_SECRET: 'b'.repeat(64),
    DATA_ENCRYPTION_KEY: 'c'.repeat(64),
    DATABASE_URL: 'postgres://user:pass@localhost:5432/sarathidesk',
    DISABLE_BACKGROUND_POLL: '1',
  };
  const cfg1 = createConfig({ ...cfgBase, DATA_DIR: dir1, DB_PATH: path.join(dir1, 'd1.db') });
  const { db: db1 } = openDatabase(cfg1);
  const pg1 = createPostgresSync(db1, cfg1, { poolFactory: () => fakePool });
  await pg1.bootstrap();

  const { app } = createApp(cfg1, db1);
  app.locals.deleteDurableUser = (uid) => pg1.deleteUser(uid);
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  const reqJson = async (p, { method = 'GET', body, cookie = '', csrf = '' } = {}) => {
    const res = await fetch(`${baseUrl}${p}`, {
      method,
      headers: {
        ...(body ? { 'Content-Type': 'application/json' } : {}),
        ...(cookie ? { Cookie: cookie } : {}),
        ...(csrf ? { 'X-CSRF-Token': csrf } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const setCookies = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
    const data = await res.json();
    return { status: res.status, data, cookie: setCookies.map((c) => c.split(';')[0]).join('; ') || cookie };
  };

  try {
    const login = await reqJson('/api/auth/login', {
      method: 'POST',
      body: { identifier: 'admin@test.local', password: 'StrongAdminPassword!123' },
    });
    const admCookie = login.cookie;
    const admCsrf = login.data.data.csrf_token;

    const now = new Date().toISOString();
    const uid = Number(
      db1.prepare(
        `INSERT INTO users (name, email, phone, password_hash, role, wallet_balance_inr, is_active, created_at, updated_at)
         VALUES ('PG Victim', 'pgvictim@test.local', '9800088001', ?, 'user', 100, 1, ?, ?)`
      ).run(hashPassword('Password123!'), now, now).lastInsertRowid
    );
    db1.prepare(
      `INSERT INTO wallet_topups (topup_code, user_id, amount_inr, payment_status, created_at, updated_at)
       VALUES ('WLPGDEL1', ?, 100, 'VERIFIED', ?, ?)`
    ).run(uid, now, now);
    await pg1.flushNow();
    assert.equal(store.users.has(uid), true);

    // 1. Simulated Neon outage fails closed (503) and keeps SQLite row intact
    failDelete = true;
    const failRes = await reqJson(`/api/admin/users/${uid}`, {
      method: 'DELETE',
      body: { confirm_email: 'pgvictim@test.local' },
      cookie: admCookie,
      csrf: admCsrf,
    });
    assert.equal(failRes.status, 503);
    assert.equal(db1.prepare('SELECT COUNT(*) AS c FROM users WHERE id = ?').get(uid).c, 1);

    // 2. When Neon succeeds, both SQLite and Postgres remove the user & restart does NOT resurrect
    failDelete = false;
    const okRes = await reqJson(`/api/admin/users/${uid}`, {
      method: 'DELETE',
      body: { confirm_email: 'pgvictim@test.local' },
      cookie: admCookie,
      csrf: admCsrf,
    });
    assert.equal(okRes.status, 200);
    assert.equal(store.users.has(uid), false);
    assert.equal(store.wallet_topups.size, 0);

    const cfg2 = createConfig({ ...cfgBase, DATA_DIR: dir2, DB_PATH: path.join(dir2, 'd2.db') });
    const { db: db2 } = openDatabase(cfg2);
    const pg2 = createPostgresSync(db2, cfg2, { poolFactory: () => fakePool });
    const boot2 = await pg2.bootstrap();
    assert.equal(boot2.hydratedUsers, 1);
    assert.equal(db2.prepare('SELECT COUNT(*) AS c FROM users WHERE email = ?').get('pgvictim@test.local').c, 0);
    assert.equal(db2.prepare('SELECT COUNT(*) AS c FROM users WHERE email = ?').get('admin@test.local').c, 1);
    db2.close();
  } finally {
    await new Promise((r) => server.close(r));
    db1.close();
    fs.rmSync(dir1, { recursive: true, force: true });
    fs.rmSync(dir2, { recursive: true, force: true });
  }
});
