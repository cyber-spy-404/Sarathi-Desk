'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createTestServer } = require('./helpers');

test('Manual Desk fulfillment: per-service API/Manual toggle, sync preservation, zero upstream relay, PDF/spoof upload check, reject+auto-refund, double-action 409', async () => {
  const srv = await createTestServer();
  try {
    const userA = srv.client();
    const userB = srv.client();
    const admin = srv.client();

    await userA.req('/api/auth/register', {
      method: 'POST',
      body: { name: 'Manual User A', email: 'mana@test.local', phone: '9833300001', password: 'Password123!' },
    });
    await userB.req('/api/auth/register', {
      method: 'POST',
      body: { name: 'Manual User B', email: 'manb@test.local', phone: '9833300002', password: 'Password123!' },
    });
    const uidA = (await userA.req('/api/auth/me')).data.data.user.id;
    await admin.req('/api/auth/login', {
      method: 'POST',
      body: { identifier: 'admin@test.local', password: 'StrongAdminPassword!123' },
    });

    // Fund User A with ₹500
    await admin.req(`/api/admin/users/${uidA}/wallet-adjust`, {
      method: 'POST',
      body: { type: 'credit', amount: 500, note: 'Test funding' },
    });

    // 1. RBAC, CSRF & validation guards
    assert.equal((await userA.req('/api/admin/manual-queue')).status, 403);
    assert.equal(
      (await admin.req('/api/admin/services/voter-mobile-link-instant-2', { method: 'PATCH', body: { fulfillment_mode: 'invalid' } })).status,
      422
    );
    // Locked callback services cannot be switched to API
    assert.equal(
      (await admin.req('/api/admin/services/vehicle-puc-request', { method: 'PATCH', body: { fulfillment_mode: 'api' } })).status,
      422
    );

    // 2. Switch Voter Card Mobile Link to Manual Desk (and set offline upstream — manual MUST stay enabled!)
    let apiCalled = false;
    const origExec = srv.primeApi.executeCatalogService;
    srv.primeApi.executeCatalogService = async (...args) => {
      apiCalled = true;
      return origExec(...args);
    };

    const sw = await admin.req('/api/admin/services/voter-mobile-link-instant-2', {
      method: 'PATCH',
      body: { fulfillment_mode: 'manual', is_enabled: true },
    });
    assert.equal(sw.status, 200);
    assert.equal(sw.data.data.fulfillment_mode, 'manual');

    // Sync marking voter-mobile-link-instant-2 offline upstream preserves manual mode AND keeps it enabled!
    const { SERVICES } = require('../src/data/primeapiCatalog');
    srv.primeApi.fetchServicesCatalog = async () => ({
      ok: true,
      httpStatus: 200,
      code: 200,
      services: SERVICES.filter((s) => s.customFlow !== 'manual_callback').map((s) => ({
        slug: s.slug,
        name: s.name,
        price: s.wholesalePriceInr,
        available: s.slug !== 'voter-mobile-link-instant-2',
      })),
    });
    assert.equal((await admin.req('/api/admin/services/sync', { method: 'POST' })).status, 200);

    const catA = (await userA.req('/api/services/catalog')).data.data.categories.flatMap((c) => c.services);
    const voterSvc = catA.find((s) => s.slug === 'voter-mobile-link-instant-2');
    assert.equal(voterSvc.fulfillmentMode, 'manual');
    assert.equal(voterSvc.isEnabled, true);

    // 3. Submit order #1 -> NEVER calls PrimeAPI, deducts ₹25, stays PENDING, enters Manual Queue
    const run1 = await userA.req('/api/services/voter-mobile-link-instant-2/execute', {
      method: 'POST',
      body: { params: { epic: 'ABC1234567', mobile: '9876543210' } },
    });
    assert.equal(run1.status, 200);
    assert.equal(apiCalled, false, 'Manual service must NEVER relay to PrimeAPI!');
    assert.equal(run1.data.data.order.status, 'PENDING');
    assert.equal(run1.data.data.order.price_charged_inr, 25);
    assert.equal(run1.data.data.wallet_balance_inr, 475);
    const ord1Id = run1.data.data.order.id;

    // Submit order #2 (will be rejected + auto-refunded)
    const run2 = await userA.req('/api/services/voter-mobile-link-instant-2/execute', {
      method: 'POST',
      body: { params: { epic: 'XYZ7654321', mobile: '9876543211' } },
    });
    assert.equal(run2.status, 200);
    assert.equal(run2.data.data.wallet_balance_inr, 450);
    const ord2Id = run2.data.data.order.id;

    const queue = (await admin.req('/api/admin/manual-queue')).data.data.orders;
    assert.equal(queue.length, 2);

    // 4. CSRF & spoofed-file defense on Admin Complete
    assert.equal(
      (await admin.req(`/api/admin/service-orders/${ord1Id}/complete`, { method: 'POST', skipCsrf: true, body: { message: 'done' } })).status,
      403
    );
    const fakePdf = `data:application/pdf;base64,${Buffer.from('<html><script>alert(1)</script></html>').toString('base64')}`;
    assert.equal(
      (await admin.req(`/api/admin/service-orders/${ord1Id}/complete`, { method: 'POST', body: { message: 'bad', file: fakePdf } })).status,
      422
    );

    // Valid %PDF- upload completes order #1 -> owner & admin download 200, User B 403
    const validPdf = `data:application/pdf;base64,${Buffer.from('%PDF-1.4\n1 0 obj <<>> endobj\ntrailer <<>>\n%%EOF').toString('base64')}`;
    const comp1 = await admin.req(`/api/admin/service-orders/${ord1Id}/complete`, {
      method: 'POST',
      body: { message: 'Mobile linked manually — confirmed.', file: validPdf },
    });
    assert.equal(comp1.status, 200);
    assert.equal(comp1.data.data.order.status, 'SUCCESS');
    assert.equal(comp1.data.data.order.has_file, true);
    assert.equal((await userA.req(`/api/services/orders/${ord1Id}/file`)).status, 200);
    assert.equal((await admin.req(`/api/services/orders/${ord1Id}/file`)).status, 200);
    assert.equal((await userB.req(`/api/services/orders/${ord1Id}/file`)).status, 403);

    // Double complete blocked (409)
    assert.equal(
      (await admin.req(`/api/admin/service-orders/${ord1Id}/complete`, { method: 'POST', body: { message: 'again' } })).status,
      409
    );

    // 5. Reject order #2 -> auto-refunds exact ₹25 back to User A wallet (450 -> 475), double reject blocked (409)
    const rej2 = await admin.req(`/api/admin/service-orders/${ord2Id}/reject`, {
      method: 'POST',
      body: { reason: 'EPIC number invalid.' },
    });
    assert.equal(rej2.status, 200);
    assert.equal(rej2.data.data.order.status, 'REFUNDED');
    assert.equal(rej2.data.data.order.refunded, true);
    assert.equal((await userA.req('/api/wallet')).data.data.balance_inr, 475);
    assert.equal(
      (await admin.req(`/api/admin/service-orders/${ord2Id}/reject`, { method: 'POST', body: { reason: 'double' } })).status,
      409
    );

    // Manual queue is now empty!
    assert.equal((await admin.req('/api/admin/manual-queue')).data.data.orders.length, 0);

    // Switch back to API works cleanly
    const swBack = await admin.req('/api/admin/services/voter-mobile-link-instant-2', {
      method: 'PATCH',
      body: { fulfillment_mode: 'api' },
    });
    assert.equal(swBack.status, 200);
    assert.equal(swBack.data.data.fulfillment_mode, 'api');
  } finally {
    await srv.close();
  }
});
