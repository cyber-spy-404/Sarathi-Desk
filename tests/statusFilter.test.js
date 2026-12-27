'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createTestServer } = require('./helpers');

test('Live status bucket filters (GROUP_PENDING, GROUP_PROCESSING, GROUP_APPROVED, GROUP_REJECTED) match summary counts 1:1 and enforce user isolation', async () => {
  const srv = await createTestServer();
  try {
    const userA = srv.client();
    const userB = srv.client();
    const admin = srv.client();

    await userA.req('/api/auth/register', {
      method: 'POST',
      body: { name: 'Filter User A', email: 'filtera@test.local', phone: '9876541111', password: 'Password123!' },
    });
    await userB.req('/api/auth/register', {
      method: 'POST',
      body: { name: 'Filter User B', email: 'filterb@test.local', phone: '9876542222', password: 'Password123!' },
    });
    await admin.req('/api/admin-auth/login', {
      method: 'POST',
      body: { identifier: srv.config.adminEmail, password: srv.config.adminPassword },
    });

    const uidA = srv.db.prepare("SELECT id FROM users WHERE email = 'filtera@test.local'").get().id;
    const uidB = srv.db.prepare("SELECT id FROM users WHERE email = 'filterb@test.local'").get().id;
    await admin.req(`/api/admin/users/${uidA}/wallet-adjust`, {
      method: 'POST',
      body: { type: 'credit', amount: 2000, note: 'Seed A' },
    });
    await admin.req(`/api/admin/users/${uidB}/wallet-adjust`, {
      method: 'POST',
      body: { type: 'credit', amount: 2000, note: 'Seed B' },
    });

    // Switch LL Exam to manual so orders stay deterministic.
    await admin.req('/api/admin/services/ll-exam-pass', {
      method: 'PATCH',
      body: { is_enabled: true, fulfillment_mode: 'manual', retail_price_inr: 100 },
    });

    // User A LL orders: 1 PENDING, 1 PROCESSING, 1 COMPLETED, 1 REJECTED, 1 PAYMENT_SUBMITTED (grouped into PENDING)
    const o1 = (await userA.req('/api/orders', { method: 'POST', body: { application_id: '8100000001', dob: '15/09/1999', password: 'AA11BB', state: 'Delhi' } })).data.data.order;
    const o2 = (await userA.req('/api/orders', { method: 'POST', body: { application_id: '8100000002', dob: '15/09/1999', password: 'AA22BB', state: 'Delhi' } })).data.data.order;
    const o3 = (await userA.req('/api/orders', { method: 'POST', body: { application_id: '8100000003', dob: '15/09/1999', password: 'AA33BB', state: 'Delhi' } })).data.data.order;
    const o4 = (await userA.req('/api/orders', { method: 'POST', body: { application_id: '8100000004', dob: '15/09/1999', password: 'AA44BB', state: 'Delhi' } })).data.data.order;
    const o5 = (await userA.req('/api/orders', { method: 'POST', body: { application_id: '8100000005', dob: '15/09/1999', password: 'AA55BB', state: 'Delhi' } })).data.data.order;

    srv.db.prepare("UPDATE orders SET order_status = 'PROCESSING' WHERE id = ?").run(o2.id);
    await admin.req(`/api/admin/orders/${o3.id}/manual-complete`, { method: 'POST', body: { message: 'Done' } });
    await admin.req(`/api/admin/orders/${o4.id}/manual-reject`, { method: 'POST', body: { reason: 'Mismatch' } });
    srv.db.prepare("UPDATE orders SET order_status = 'PAYMENT_SUBMITTED' WHERE id = ?").run(o5.id);

    // User B order must never leak into User A's filters or summary.
    await userB.req('/api/orders', { method: 'POST', body: { application_id: '8100000099', dob: '15/09/1999', password: 'BB99CC', state: 'Bihar' } });

    // Service orders on traffic-rto-challan: 1 PENDING, 1 SUCCESS, 1 FAILED
    const c1 = (await userA.req('/api/services/traffic-rto-challan/execute', {
      method: 'POST',
      body: { params: { vehicle_number: 'DL01FL0001', mobile_number: '9876541111', states: ['Delhi'] } },
    })).data.data.order;
    const c2 = (await userA.req('/api/services/traffic-rto-challan/execute', {
      method: 'POST',
      body: { params: { vehicle_number: 'DL01FL0002', mobile_number: '9876541111', states: ['Delhi'] } },
    })).data.data.order;
    const c3 = (await userA.req('/api/services/traffic-rto-challan/execute', {
      method: 'POST',
      body: { params: { vehicle_number: 'DL01FL0003', mobile_number: '9876541111', states: ['Delhi'] } },
    })).data.data.order;
    srv.db.prepare("UPDATE service_orders SET status = 'SUCCESS' WHERE id = ?").run(c2.id);
    srv.db.prepare("UPDATE service_orders SET status = 'FAILED' WHERE id = ?").run(c3.id);

    // Verify User A /api/orders/summary matches GROUP_* filters 1:1.
    const sum = (await userA.req('/api/orders/summary')).data.data;
    assert.equal(sum.breakdown.ll_orders.pending, 2);
    assert.equal(sum.breakdown.ll_orders.processing, 1);
    assert.equal(sum.breakdown.ll_orders.approved, 1);
    assert.equal(sum.breakdown.ll_orders.rejected, 1);

    const gPend = (await userA.req('/api/orders?status=GROUP_PENDING')).data.data.orders;
    const gProc = (await userA.req('/api/orders?status=GROUP_PROCESSING')).data.data.orders;
    const gAppr = (await userA.req('/api/orders?status=GROUP_APPROVED')).data.data.orders;
    const gRej = (await userA.req('/api/orders?status=GROUP_REJECTED')).data.data.orders;
    assert.equal(gPend.length, 2);
    assert.equal(gProc.length, 1);
    assert.equal(gAppr.length, 1);
    assert.equal(gRej.length, 1);
    assert.deepEqual(gPend.map((r) => r.id).sort(), [o1.id, o5.id].sort());
    assert.equal(gProc[0].id, o2.id);
    assert.equal(gAppr[0].id, o3.id);
    assert.equal(gRej[0].id, o4.id);

    // Legacy exact status filter still works unchanged.
    assert.equal((await userA.req('/api/orders?status=PENDING')).data.data.orders.length, 1);

    // Verify /api/services/:slug/status matches /api/services/orders?slug=...&status=GROUP_* 1:1.
    const sStat = (await userA.req('/api/services/traffic-rto-challan/status')).data.data;
    assert.equal(sStat.pending, 1);
    assert.equal(sStat.processing, 0);
    assert.equal(sStat.approved, 1);
    assert.equal(sStat.rejected, 1);

    const sgPend = (await userA.req('/api/services/orders?slug=traffic-rto-challan&status=GROUP_PENDING')).data.data.orders;
    const sgProc = (await userA.req('/api/services/orders?slug=traffic-rto-challan&status=GROUP_PROCESSING')).data.data.orders;
    const sgAppr = (await userA.req('/api/services/orders?slug=traffic-rto-challan&status=GROUP_APPROVED')).data.data.orders;
    const sgRej = (await userA.req('/api/services/orders?slug=traffic-rto-challan&status=GROUP_REJECTED')).data.data.orders;
    assert.equal(sgPend.length, 1);
    assert.equal(sgPend[0].id, c1.id);
    assert.equal(sgProc.length, 0);
    assert.equal(sgAppr.length, 1);
    assert.equal(sgAppr[0].id, c2.id);
    assert.equal(sgRej.length, 1);
    assert.equal(sgRej[0].id, c3.id);

    // Live transition check: mark c1 SUCCESS -> immediately moves from PENDING to APPROVED on next fetch.
    srv.db.prepare("UPDATE service_orders SET status = 'SUCCESS' WHERE id = ?").run(c1.id);
    const sStatLive = (await userA.req('/api/services/traffic-rto-challan/status')).data.data;
    assert.equal(sStatLive.pending, 0);
    assert.equal(sStatLive.approved, 2);
    assert.equal((await userA.req('/api/services/orders?slug=traffic-rto-challan&status=GROUP_PENDING')).data.data.orders.length, 0);
    assert.equal((await userA.req('/api/services/orders?slug=traffic-rto-challan&status=GROUP_APPROVED')).data.data.orders.length, 2);

    // Security: SQLi / unknown status allowlist returns [] without leaking rows; LIKE wildcards escaped.
    assert.equal((await userA.req('/api/orders?status=INVALID_BUCKET')).data.data.orders.length, 0);
    assert.equal((await userA.req(`/api/orders?status=${encodeURIComponent("' OR '1'='1")}`)).data.data.orders.length, 0);
    assert.equal((await userA.req(`/api/orders?q=${encodeURIComponent('%')}`)).data.data.orders.length, 0);
    assert.equal((await userA.req(`/api/orders?q=${encodeURIComponent('_')}`)).data.data.orders.length, 0);
    assert.equal((await userA.req(`/api/orders?q=${encodeURIComponent("' OR 1=1 --")}`)).data.data.orders.length, 0);

    // Summary total matches sum of all buckets including service_orders processing.
    assert.equal(sum.total, sum.pending + sum.processing + sum.approved + sum.rejected);

    // Confirm User B sees 0 of User A's service orders and only 1 LL order.
    assert.equal((await userB.req('/api/orders?status=GROUP_PENDING')).data.data.orders.length, 1);
    assert.equal((await userB.req('/api/services/orders?slug=traffic-rto-challan&status=GROUP_APPROVED')).data.data.orders.length, 0);
  } finally {
    await srv.close();
  }
});
