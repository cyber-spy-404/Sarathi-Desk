'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createTestServer } = require('./helpers');

test('GET /api/admin/service-orders supports search, unified status mapping, and escapes LIKE wildcards', async () => {
  const srv = await createTestServer();
  try {
    const admin = srv.client();
    const user = srv.client();

    assert.equal(
      (await admin.req('/api/auth/login', { method: 'POST', body: { email: srv.config.adminEmail, password: srv.config.adminPassword } })).status,
      200
    );
    assert.equal(
      (await user.req('/api/auth/register', { method: 'POST', body: { name: 'AllOrders Tester', email: 'allorders@test.local', phone: '9876543222', password: 'Password123!' } })).status,
      201
    );
    const uid = (await user.req('/api/auth/me')).data.data.user.id;
    const now = '2026-12-31T10:00:00.000Z';
    const earlier = '2026-12-31T09:00:00.000Z';

    srv.db
      .prepare(
        `INSERT INTO orders (order_code, user_id, application_id, dob, ll_password_enc, state, price_charged_inr, payment_status, payment_method, order_status, user_refunded, created_at, updated_at)
         VALUES ('LLALL001', ?, '1234567890', '01/01/1998', 'enc', 'West Bengal', 100, 'REFUNDED', 'wallet', 'REJECTED', 1, ?, ?)`
      )
      .run(uid, earlier, earlier);

    srv.db
      .prepare(
        `INSERT INTO service_orders (order_code, user_id, service_slug, category_id, request_enc, request_summary, price_charged_inr, wholesale_cost_inr, refunded, status, created_at, updated_at)
         VALUES ('SVCALL001', ?, 'dl-pdf-s7', 'driving-licence', 'enc', 'DL: DL0120201234567', 30, 10, 0, 'SUCCESS', ?, ?)`
      )
      .run(uid, now, now);

    srv.db
      .prepare(
        `INSERT INTO service_orders (order_code, user_id, service_slug, category_id, request_enc, request_summary, price_charged_inr, wholesale_cost_inr, refunded, status, created_at, updated_at)
         VALUES ('SVCALL002', ?, 'vehicle-puc-request', 'puc', 'enc', 'Vehicle: WB01AB1234', 150, null, 1, 'REFUNDED', ?, ?)`
      )
      .run(uid, earlier, earlier);

    // Non-admin strictly forbidden.
    assert.equal((await user.req('/api/admin/service-orders')).status, 403);

    // Unfiltered returns both service orders newest-first.
    const allSvc = await admin.req('/api/admin/service-orders');
    assert.equal(allSvc.status, 200);
    assert.deepEqual(allSvc.data.data.orders.map((o) => o.order_code), ['SVCALL001', 'SVCALL002']);

    // Unified status=COMPLETED maps to SUCCESS on service_orders.
    const doneSvc = await admin.req('/api/admin/service-orders?status=COMPLETED');
    assert.deepEqual(doneSvc.data.data.orders.map((o) => o.order_code), ['SVCALL001']);

    // Unified status=REFUNDED returns refunded rows on BOTH /orders and /service-orders.
    assert.deepEqual((await admin.req('/api/admin/orders?status=REFUNDED')).data.data.orders.map((o) => o.order_code), ['LLALL001']);
    assert.deepEqual((await admin.req('/api/admin/service-orders?status=REFUNDED')).data.data.orders.map((o) => o.order_code), ['SVCALL002']);

    // LL-only status returns [] on service-orders cleanly.
    assert.deepEqual((await admin.req('/api/admin/service-orders?status=PAYMENT_SUBMITTED')).data.data.orders, []);

    // Search works across slug/summary/code AND escapes LIKE wildcards safely.
    assert.deepEqual((await admin.req('/api/admin/service-orders?q=WB01AB1234')).data.data.orders.map((o) => o.order_code), ['SVCALL002']);
    assert.deepEqual((await admin.req('/api/admin/service-orders?q=%25')).data.data.orders, []);
  } finally {
    await srv.close();
  }
});
