'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createTestServer } = require('./helpers');

test('Individual service pages, provider status summary (Pending/Processing/Approved/Rejected), and Service Audit (RBAC/IDOR/redaction/latency)', async () => {
  const srv = await createTestServer();
  try {
    const userA = srv.client();
    const userB = srv.client();
    const admin = srv.client();

    await userA.req('/api/auth/register', {
      method: 'POST',
      body: { name: 'Audit User A', email: 'audita@test.local', phone: '9844400001', password: 'Password123!' },
    });
    await userB.req('/api/auth/register', {
      method: 'POST',
      body: { name: 'Audit User B', email: 'auditb@test.local', phone: '9844400002', password: 'Password123!' },
    });
    await admin.req('/api/auth/login', {
      method: 'POST',
      body: { identifier: 'admin@test.local', password: 'StrongAdminPassword!123' },
    });

    // 1. Directory & dedicated HTML pages exist strictly for allowlisted slugs (SSRF/traversal safe).
    const dirPage = await userA.req('/services');
    assert.equal(dirPage.status, 200);
    assert.ok(dirPage.rawBuffer.toString('utf8').includes('All Services &amp; Sub-Services'));

    const catRes = await userA.req('/api/services/catalog');
    assert.equal(catRes.status, 200);
    assert.deepEqual(
      catRes.data.data.featured.map((s) => s.slug),
      ['ll-exam-pass', 'll-exam-pass-manual', 'voter-mobile-link-instant-2', 'rc-hd-pdf', 'dl-pdf-s7', 'vehicle-puc-request', 'traffic-rto-challan']
    );

    for (const slug of ['rc-details-s7', 'vehicle-insurance-request', 'vehicle-puc-request', 'll-exam-pass']) {
      const p = await userA.req(`/services/${slug}`);
      assert.equal(p.status, 200, `Expected 200 for /services/${slug}`);
      assert.ok(p.rawBuffer.toString('utf8').includes('svcHeroTitle'));
    }
    assert.equal((await userA.req('/services/does-not-exist-xyz')).status, 404);
    assert.equal((await userA.req('/services/..%2fadmin')).status, 404);

    // 2. Fund User A wallet with ₹500
    const top = await userA.req('/api/wallet/topups', { method: 'POST', body: { amount: 500 } });
    await userA.req(`/api/wallet/topups/${top.data.data.topup.id}/utr`, {
      method: 'POST',
      body: { utr: '955556666777' },
    });
    await admin.req(`/api/admin/wallet-topups/${top.data.data.topup.id}/approve`, { method: 'POST' });

    // 3. Create LL order (Pending), pay from wallet -> submit to PrimeAPI, then simulate Processing & Approved
    const ord1 = await userA.req('/api/orders', {
      method: 'POST',
      body: { application_id: '7123456789', dob: '12/05/1998', password: 'AB12CD', state: 'Delhi' },
    });
    const ord1Id = ord1.data.data.order.id;
    let sum = await userA.req('/api/orders/summary');
    assert.equal(sum.status, 200);
    assert.equal(sum.data.data.pending, 1);
    assert.equal(sum.data.data.processing, 0);
    assert.equal(sum.data.data.approved, 0);
    assert.equal(sum.data.data.rejected, 0);

    await userA.req(`/api/orders/${ord1Id}/pay-wallet`, { method: 'POST' });
    await admin.req(`/api/admin/orders/${ord1Id}/simulate-status`, {
      method: 'POST',
      body: { status: 'PROCESSING' },
    });
    sum = await userA.req('/api/orders/summary');
    assert.equal(sum.data.data.processing, 1);

    await admin.req(`/api/admin/orders/${ord1Id}/simulate-status`, {
      method: 'POST',
      body: { status: 'COMPLETED' },
    });
    const syncRes = await userA.req('/api/orders/sync-status', { method: 'POST' });
    assert.equal(syncRes.status, 200);
    assert.equal(syncRes.data.data.summary.approved, 1);

    // 4. Execute RC Details (EXECUTED/OK), Insurance callback (CALLBACK_REQUESTED/PENDING),
    //    pause service (ADMIN_UPDATED), try executing paused (BLOCKED_DISABLED),
    //    and drain wallet for PAN failure (FAILED_REFUNDED with masked PAN!)
    await userA.req('/api/services/rc-details-s7/execute', {
      method: 'POST',
      body: { params: { vehicle_number: 'DL01AB1234' } },
    });
    await userA.req('/api/services/vehicle-puc-request/execute', {
      method: 'POST',
      body: { params: { vehicle_number: 'DL01AB1234', mobile_number: '9876543210', fuel_type: 'Petrol', terms_accepted: true } },
    });
    await admin.req('/api/admin/services/rc-details-s7', {
      method: 'PATCH',
      body: { is_enabled: false },
    });
    assert.equal(
      (await userA.req('/api/services/rc-details-s7/execute', { method: 'POST', body: { params: { vehicle_number: 'DL01AB1234' } } })).status,
      403
    );
    srv.db.prepare('UPDATE mock_primeapi_wallet SET balance_inr = 0 WHERE id = 1').run();
    assert.equal(
      (await userA.req('/api/services/pan-to-name-dob-s7/execute', { method: 'POST', body: { params: { pan: 'ABCDE1234F' } } })).status,
      402
    );

    // 5. Status summary accurately aggregates LL + Quick Services (1 pending PUC, 2 approved [LL + RC], 1 rejected [PAN refunded])
    sum = await userA.req('/api/orders/summary');
    assert.equal(sum.data.data.pending, 1);
    assert.equal(sum.data.data.approved, 2);
    assert.equal(sum.data.data.rejected, 1);

    // 6. Per-service status counts (IDOR-safe, handles ll-exam-pass vs service_orders + callback).
    const llStatA = await userA.req('/api/services/ll-exam-pass/status');
    assert.equal(llStatA.status, 200);
    assert.equal(llStatA.data.data.approved, 1);
    assert.equal(llStatA.data.data.pending, 0);
    const llStatB = await userB.req('/api/services/ll-exam-pass/status');
    assert.equal(llStatB.data.data.total, 0);

    const rcStatA = await userA.req('/api/services/rc-details-s7/status');
    assert.equal(rcStatA.data.data.approved, 1);
    const rcStatB = await userB.req('/api/services/rc-details-s7/status');
    assert.equal(rcStatB.data.data.approved, 0);

    const pucStatA = await userA.req('/api/services/vehicle-puc-request/status');
    assert.equal(pucStatA.data.data.pending, 1);
    assert.equal((await userA.req('/api/services/..%2fadmin/status')).status, 400);

    // 7. User-scoped audit: User A sees own RC events; User B sees ZERO (strict IDOR isolation!)
    const auditA = await userA.req('/api/services/rc-details-s7/audit');
    assert.equal(auditA.status, 200);
    assert.ok(auditA.data.data.logs.some((l) => l.event === 'EXECUTED' && l.status === 'OK'));
    assert.ok(auditA.data.data.logs.some((l) => l.event === 'BLOCKED_DISABLED' && l.status === 'BLOCKED'));
    assert.ok(auditA.data.data.summary.avg_duration_ms !== null);

    const auditB = await userB.req('/api/services/rc-details-s7/audit');
    assert.equal(auditB.status, 200);
    assert.equal(auditB.data.data.logs.length, 0);

    // 7. Admin Service Audit RBAC + redaction + summary stats
    assert.equal((await userA.req('/api/admin/service-audit')).status, 403);
    const admAudit = await admin.req('/api/admin/service-audit?limit=50');
    assert.equal(admAudit.status, 200);
    assert.equal(JSON.stringify(admAudit.data).includes('ABCDE1234F'), false);
    const events = admAudit.data.data.logs.map((l) => l.event);
    assert.ok(events.includes('EXECUTED'));
    assert.ok(events.includes('CALLBACK_REQUESTED'));
    assert.ok(events.includes('BLOCKED_DISABLED'));
    assert.ok(events.includes('FAILED_REFUNDED'));
    assert.ok(events.includes('ADMIN_UPDATED'));
    assert.ok(admAudit.data.data.summary.total_events >= 5);

    // 8. Micro-benchmark (20 calls each) for /api/orders/summary & /api/admin/service-audit
    const t0 = performance.now();
    for (let i = 0; i < 20; i++) await userA.req('/api/orders/summary');
    const sumAvgMs = ((performance.now() - t0) / 20).toFixed(2);
    const t1 = performance.now();
    for (let i = 0; i < 20; i++) await admin.req('/api/admin/service-audit?limit=50');
    const auditAvgMs = ((performance.now() - t1) / 20).toFixed(2);
    console.log(`[perf] summary=${sumAvgMs}ms/req service-audit=${auditAvgMs}ms/req`);
  } finally {
    await srv.close();
  }
});
