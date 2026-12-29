'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createTestServer } = require('./helpers');

test('LL Exam PROCESSING: blocks manual user Check Status (409), keeps admin refresh working, and backend pollAllActiveOrders auto-completes', async () => {
  const srv = await createTestServer();
  try {
    const admin = srv.client();
    const user = srv.client();

    assert.equal(
      (await admin.req('/api/admin-auth/login', {
        method: 'POST',
        body: { identifier: 'admin@test.local', password: 'StrongAdminPassword!123' },
      })).status,
      200
    );

    const reg = await user.req('/api/auth/register', {
      method: 'POST',
      body: {
        name: 'Proc User',
        email: 'proc@example.com',
        phone: '9876540011',
        password: 'Password123!',
      },
    });
    assert.equal(reg.status, 201);
    const userId = reg.data.data.user.id;

    assert.equal(
      (await admin.req(`/api/admin/users/${userId}/wallet-adjust`, {
        method: 'POST',
        body: { type: 'credit', amount: 500, note: 'Test funding' },
      })).status,
      200
    );

    const ord = await user.req('/api/orders', {
      method: 'POST',
      body: {
        application_id: '5544332211',
        dob: '10/05/1996',
        password: 'AB12XY',
        state: 'West Bengal',
      },
    });
    assert.equal(ord.status, 201);
    const orderId = ord.data.data.order.id;

    // Move order into PROCESSING in mock upstream + sync once via admin.
    const simProc = await admin.req(`/api/admin/orders/${orderId}/simulate-status`, {
      method: 'POST',
      body: { status: 'PROCESSING' },
    });
    assert.equal(simProc.status, 200);
    assert.equal(simProc.data.data.order.order_status, 'PROCESSING');

    // User manual Check Status click/call is blocked with 409 while PROCESSING.
    const userRefresh = await user.req(`/api/orders/${orderId}/refresh-status`, { method: 'POST' });
    assert.equal(userRefresh.status, 409);
    assert.match(String(userRefresh.data?.error || ''), /processing automatically/i);

    // Admin force refresh still works cleanly.
    const adminRefresh = await admin.req(`/api/admin/orders/${orderId}/refresh-status`, { method: 'POST' });
    assert.equal(adminRefresh.status, 200);
    assert.equal(adminRefresh.data.data.order.order_status, 'PROCESSING');

    // Simulate upstream completion & make cooldown elapsed so pollAllActiveOrders runs automatically.
    const primeId = simProc.data.data.order.primeapi_order_id;
    const simDone = srv.primeApi.simulateMockOrderStatus(primeId, 'COMPLETED');
    assert.equal(simDone.ok, true);
    srv.db
      .prepare("UPDATE orders SET last_status_check_at = '2020-01-01T00:00:00.000Z' WHERE id = ?")
      .run(orderId);

    const swept = await srv.orderService.pollAllActiveOrders();
    assert.equal(swept.checked, 1);

    const after = await user.req(`/api/orders/${orderId}`);
    assert.equal(after.status, 200);
    assert.equal(after.data.data.order.order_status, 'COMPLETED');
    assert.equal(after.data.data.order.screenshot_available, true);
  } finally {
    await srv.close();
  }
});
