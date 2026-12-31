'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createTestServer } = require('./helpers');

test('GET /api/admin/alerts reports all pending payment request types without leaking PII', async () => {
  const srv = await createTestServer();
  try {
    const admin = srv.client();
    const user = srv.client();

    assert.equal((await admin.req('/api/auth/login', { method: 'POST', body: { email: srv.config.adminEmail, password: srv.config.adminPassword } })).status, 200);
    assert.equal(
      (await user.req('/api/auth/register', { method: 'POST', body: { name: 'Payer User', email: 'payer@test.local', phone: '9876543210', password: 'Password123!' } })).status,
      201
    );
    const userId = (await user.req('/api/auth/me')).data.data.user.id;

    // RBAC: regular user forbidden.
    assert.equal((await user.req('/api/admin/alerts')).status, 403);

    // Baseline empty.
    const empty = await admin.req('/api/admin/alerts');
    assert.equal(empty.status, 200);
    assert.equal(empty.data.data.pending_payments.total_count, 0);
    assert.equal(empty.data.data.pending_payments.latest_key, null);

    const now = new Date().toISOString();
    // Seed 1 Wallet Top-up (SUBMITTED), 1 LL Exam Order (PAYMENT_SUBMITTED), 1 Password Reset (PAYMENT_SUBMITTED).
    const topupId = Number(
      srv.db
        .prepare(
          `INSERT INTO wallet_topups (topup_code, user_id, amount_inr, payment_status, utr, payment_submitted_at, created_at, updated_at)
           VALUES ('WLTEST001', ?, 500, 'SUBMITTED', '123456789012', ?, ?, ?)`
        )
        .run(userId, '2026-12-31T05:00:01.000Z', now, now).lastInsertRowid
    );
    const orderId = Number(
      srv.db
        .prepare(
          `INSERT INTO orders (order_code, user_id, application_id, dob, ll_password_enc, state, price_charged_inr, payment_status, payment_method, utr, order_status, payment_submitted_at, created_at, updated_at)
           VALUES ('LLTEST001', ?, '1234567890', '01/01/1998', 'enc-secret', 'West Bengal', 100, 'SUBMITTED', 'upi_qr', '223456789012', 'PAYMENT_SUBMITTED', ?, ?, ?)`
        )
        .run(userId, '2026-12-31T05:00:02.000Z', now, now).lastInsertRowid
    );
    const resetId = Number(
      srv.db
        .prepare(
          `INSERT INTO password_reset_orders (reset_code, order_id, user_id, application_id, ist_day, price_charged_inr, payment_status, utr, status, payment_submitted_at, created_at, updated_at)
           VALUES ('RSTEST001', ?, ?, '1234567890', '2026-12-31', 20, 'SUBMITTED', '323456789012', 'PAYMENT_SUBMITTED', ?, ?, ?)`
        )
        .run(orderId, userId, '2026-12-31T05:00:03.000Z', now, now).lastInsertRowid
    );

    const alerts = await admin.req('/api/admin/alerts');
    assert.equal(alerts.status, 200);
    const pp = alerts.data.data.pending_payments;
    assert.equal(pp.total_count, 3);
    assert.equal(pp.wallet_topups_count, 1);
    assert.equal(pp.orders_count, 1);
    assert.equal(pp.resets_count, 1);
    assert.equal(pp.latest_key, `reset:${resetId}`);
    assert.deepEqual(pp.keys, [`reset:${resetId}`, `order:${orderId}`, `topup:${topupId}`]);
    assert.equal(pp.items[0].code, 'RSTEST001');
    assert.equal(pp.items[0].amount_inr, 20);
    assert.equal(pp.items[1].code, 'LLTEST001');
    assert.equal(pp.items[2].code, 'WLTEST001');

    // Never leak PII or secrets (email, phone, UTR, encrypted password).
    const serialized = JSON.stringify(alerts.data);
    assert.equal(serialized.includes('payer@test.local'), false);
    assert.equal(serialized.includes('9876543210'), false);
    assert.equal(serialized.includes('123456789012'), false);
    assert.equal(serialized.includes('enc-secret'), false);

    // Clearing statuses drops them from pending_payments immediately.
    srv.db.prepare("UPDATE wallet_topups SET payment_status = 'VERIFIED' WHERE id = ?").run(topupId);
    const afterVerify = await admin.req('/api/admin/alerts');
    assert.equal(afterVerify.data.data.pending_payments.total_count, 2);
    assert.equal(afterVerify.data.data.pending_payments.wallet_topups_count, 0);
  } finally {
    await srv.close();
  }
});
