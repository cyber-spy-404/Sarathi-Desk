'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createTestServer } = require('./helpers');

test('Service order response_data strips internal operational keys and masks PII for non-admins while keeping admin diagnostics', async () => {
  const srv = await createTestServer();
  try {
    const client = srv.client();
    const reg = await client.req('/api/auth/register', {
      method: 'POST',
      body: { name: 'Privacy User', email: 'privacy@test.local', phone: '9876543210', password: 'Password123!' },
    });
    assert.equal(reg.status, 201);
    const uid = reg.data.data.user.id;
    srv.db.prepare('UPDATE users SET wallet_balance_inr = 1000 WHERE id = ?').run(uid);

    const otherClient = srv.client();
    const regOther = await otherClient.req('/api/auth/register', {
      method: 'POST',
      body: { name: 'Other User', email: 'other@test.local', phone: '9876543211', password: 'Password123!' },
    });
    assert.equal(regOther.status, 201);

    const admin = srv.client();
    const admLogin = await admin.req('/api/auth/login', {
      method: 'POST',
      body: { email: 'admin@test.local', password: 'StrongAdminPassword!123' },
    });
    assert.equal(admLogin.status, 200);

    const execRes = await client.req('/api/services/vehicle-puc-request/execute', {
      method: 'POST',
      body: {
        params: {
          vehicle_number: 'WB59HDHE',
          mobile_number: '6542754554',
          fuel_type: 'Petrol',
          terms_accepted: true,
        },
      },
    });
    assert.equal(execRes.status, 200);
    const rd = execRes.data.data.order.response_data;
    assert.equal(rd.fulfillment_mode, undefined, 'fulfillment_mode must not leak to customers');
    assert.equal(rd.request_type, undefined, 'request_type must not leak to customers');
    assert.equal(rd.mobile_number, '••••••4554', 'mobile_number must be masked in customer response_data');
    assert.equal(rd.vehicle_number, 'WB59HDHE', 'vehicle_number should remain visible to owning customer');
    assert.equal(rd.option, 'Petrol', 'selected option should remain visible');

    // Inject internal debug/secret/PII keys directly into stored response_json and confirm sanitization on reads.
    const orderId = execRes.data.data.order.id;
    srv.db
      .prepare('UPDATE service_orders SET response_json = ? WHERE id = ?')
      .run(
        JSON.stringify({
          fulfillment_mode: 'manual',
          request_type: 'vehicle-puc-request',
          wholesale_cost_inr: 15,
          upstream_price_inr: 12,
          primeapi_order_id: 'PA-999',
          primeapi_last_error: 'internal boom',
          preview_file_path: '/var/data/secret.png',
          raw_response: { token: 'sk-leak', debug: true },
          token: 'secret-tok',
          secret: 'secret-val',
          password: 'secret-pw',
          mobile_number: '9876543210',
          aadhaar_number: '987654321098',
          pan_number: 'ABCDE1234F',
          email: 'customer@example.com',
          nested: {
            provider: 'primeapi',
            phone: '9123456789',
            aadhaar_masked: '••••••••1098',
            pan_masked: 'AB•••••34F',
          },
          option: 'Petrol',
        }),
        orderId
      );

    const userList = await client.req('/api/services/orders');
    assert.equal(userList.status, 200);
    const sanitized = userList.data.data.orders.find((o) => o.id === orderId).response_data;
    for (const key of [
      'fulfillment_mode',
      'request_type',
      'wholesale_cost_inr',
      'upstream_price_inr',
      'primeapi_order_id',
      'primeapi_last_error',
      'preview_file_path',
      'raw_response',
      'token',
      'secret',
      'password',
    ]) {
      assert.equal(sanitized[key], undefined, `${key} must be stripped from customer response_data`);
    }
    assert.equal(sanitized.mobile_number, '••••••3210');
    assert.equal(sanitized.aadhaar_number, '••••••••1098');
    assert.equal(sanitized.pan_number, 'AB•••••34F');
    assert.equal(sanitized.email, 'cu••••@example.com');
    assert.equal(sanitized.nested.provider, undefined);
    assert.equal(sanitized.nested.phone, '••••••6789');
    assert.equal(sanitized.nested.aadhaar_masked, '••••••••1098');
    assert.equal(sanitized.nested.pan_masked, 'AB•••••34F');
    assert.equal(sanitized.option, 'Petrol');

    // IDOR: another user cannot read this order.
    const idorRes = await otherClient.req(`/api/services/orders/${orderId}`);
    assert.ok(idorRes.status === 403 || idorRes.status === 404, `Expected 403/404, got ${idorRes.status}`);

    // Admin still gets full diagnostic response_data.
    const admRes = await admin.req('/api/admin/service-orders');
    assert.equal(admRes.status, 200);
    const admOrder = admRes.data.data.orders.find((o) => o.id === orderId);
    assert.equal(admOrder.response_data.fulfillment_mode, 'manual');
    assert.equal(admOrder.response_data.mobile_number, '9876543210');
  } finally {
    await srv.close();
  }
});
