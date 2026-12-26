'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createTestServer, makeFakeValidJpegBuffer } = require('./helpers');

test('LL Exam: Pause/Turn Off, Manual vs Auto API mode, Manual Completion + Screenshot Upload, and Manual Reject + Auto-Refund', async () => {
  const srv = await createTestServer();
  try {
    const userA = srv.client();
    const userB = srv.client();
    const admin = srv.client();

    await userA.req('/api/auth/register', {
      method: 'POST',
      body: { name: 'LL Manual A', email: 'llma@test.local', phone: '9888800001', password: 'Password123!' },
    });
    await userB.req('/api/auth/register', {
      method: 'POST',
      body: { name: 'LL Manual B', email: 'llmb@test.local', phone: '9888800002', password: 'Password123!' },
    });
    await admin.req('/api/admin-auth/login', {
      method: 'POST',
      body: { identifier: srv.config.adminEmail, password: srv.config.adminPassword },
    });

    // Fund User A with ₹500
    const top = await userA.req('/api/wallet/topups', { method: 'POST', body: { amount: 500 } });
    await userA.req(`/api/wallet/topups/${top.data.data.topup.id}/utr`, {
      method: 'POST',
      body: { utr: '922334455667' },
    });
    await admin.req(`/api/admin/wallet-topups/${top.data.data.topup.id}/approve`, { method: 'POST' });

    // 1. Pause / Turn off ll-exam-pass -> /api/config reflects disabled, POST /api/orders returns 403 & balance untouched.
    const pauseRes = await admin.req('/api/admin/services/ll-exam-pass', {
      method: 'PATCH',
      body: { is_enabled: false },
    });
    assert.equal(pauseRes.status, 200);
    const cfgPaused = await userA.req('/api/config');
    assert.equal(cfgPaused.data.data.ll_exam_enabled, false);
    assert.equal(cfgPaused.data.data.ll_exam_admin_disabled, true);

    const blocked = await userA.req('/api/orders', {
      method: 'POST',
      body: { application_id: '7100000001', dob: '15/09/1999', password: 'AB12CD', state: 'Uttar Pradesh' },
    });
    assert.equal(blocked.status, 403);
    assert.equal((await userA.req('/api/wallet')).data.data.balance_inr, 500);

    // 2. Switch ll-exam-pass to Manual Mode & re-enable -> deducts wallet, queues locally WITHOUT calling PrimeAPI.
    const manMode = await admin.req('/api/admin/services/ll-exam-pass', {
      method: 'PATCH',
      body: { is_enabled: true, fulfillment_mode: 'manual' },
    });
    assert.equal(manMode.status, 200);
    const cfgManual = await userA.req('/api/config');
    assert.equal(cfgManual.data.data.ll_exam_enabled, true);
    assert.equal(cfgManual.data.data.ll_exam_fulfillment_mode, 'manual');

    const mockCountBefore = srv.db.prepare('SELECT COUNT(*) AS cnt FROM mock_primeapi_orders').get().cnt;
    const ord1 = await userA.req('/api/orders', {
      method: 'POST',
      body: { application_id: '7100000002', dob: '15/09/1999', password: 'AB12CD', state: 'Uttar Pradesh' },
    });
    assert.equal(ord1.status, 201);
    const o1 = ord1.data.data.order;
    assert.equal(o1.order_status, 'PENDING');
    assert.equal(o1.primeapi_order_id, null);
    assert.equal(ord1.data.data.wallet_balance_inr, 400);
    assert.equal(srv.db.prepare('SELECT COUNT(*) AS cnt FROM mock_primeapi_orders').get().cnt, mockCountBefore);

    // Refresh status on manual order succeeds cleanly (skipped, no error).
    const refMan = await userA.req(`/api/orders/${o1.id}/refresh-status`, { method: 'POST' });
    assert.equal(refMan.status, 200);
    assert.equal(refMan.data.data.skipped, true);

    // 3. Manual completion + screenshot upload (RBAC, magic-byte validation, IDOR, double-complete 409).
    const validJpegBuf = makeFakeValidJpegBuffer(2600);
    const validJpegUri = `data:image/jpeg;base64,${validJpegBuf.toString('base64')}`;
    const spoofUri = `data:image/jpeg;base64,${Buffer.from('not-an-image-<script>alert(1)</script>').toString('base64')}`;

    assert.equal(
      (await userA.req(`/api/admin/orders/${o1.id}/manual-complete`, {
        method: 'POST',
        body: { message: 'Done', screenshot: validJpegUri },
      })).status,
      403
    );
    assert.equal(
      (await admin.req(`/api/admin/orders/${o1.id}/manual-complete`, {
        method: 'POST',
        body: { message: 'Done', screenshot: spoofUri },
      })).status,
      422
    );

    const compOk = await admin.req(`/api/admin/orders/${o1.id}/manual-complete`, {
      method: 'POST',
      body: { message: 'Completed manually — exam passed!', screenshot: validJpegUri },
    });
    assert.equal(compOk.status, 200);
    assert.equal(compOk.data.data.order.order_status, 'COMPLETED');
    assert.equal(compOk.data.data.order.screenshot_available, true);
    assert.equal(compOk.data.data.order.primeapi_served_by, 'MANUAL');

    // Double complete blocked.
    assert.equal(
      (await admin.req(`/api/admin/orders/${o1.id}/manual-complete`, {
        method: 'POST',
        body: { message: 'Again' },
      })).status,
      409
    );

    // Owner downloads exact uploaded screenshot bytes; User B blocked 403.
    const dlA = await userA.req(`/api/orders/${o1.id}/screenshot?download=1`);
    assert.equal(dlA.status, 200);
    assert.equal(dlA.headers.get('content-type'), 'image/jpeg');
    assert.equal(dlA.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(dlA.rawBuffer.equals(validJpegBuf), true);
    assert.equal((await userB.req(`/api/orders/${o1.id}/screenshot`)).status, 403);

    // 4. Manual reject auto-refunds wallet exactly once (double-reject 409).
    const ord2 = await userA.req('/api/orders', {
      method: 'POST',
      body: { application_id: '7100000003', dob: '15/09/1999', password: 'EF34GH', state: 'Delhi' },
    });
    assert.equal(ord2.status, 201);
    assert.equal(ord2.data.data.wallet_balance_inr, 300);
    const rej1 = await admin.req(`/api/admin/orders/${ord2.data.data.order.id}/manual-reject`, {
      method: 'POST',
      body: { reason: 'Face mismatch during manual exam' },
    });
    assert.equal(rej1.status, 200);
    assert.equal(rej1.data.data.order.order_status, 'REJECTED');
    assert.equal(rej1.data.data.order.payment_status, 'REFUNDED');
    assert.equal(rej1.data.data.order.user_refunded, true);
    assert.equal(rej1.data.data.refunded_inr, 100);
    assert.equal((await userA.req('/api/wallet')).data.data.balance_inr, 400);

    assert.equal(
      (await admin.req(`/api/admin/orders/${ord2.data.data.order.id}/manual-reject`, {
        method: 'POST',
        body: { reason: 'Retry reject' },
      })).status,
      409
    );
    assert.equal((await userA.req('/api/wallet')).data.data.balance_inr, 400);

    // 5. Switch back to Auto API mode -> dispatches straight to PrimeAPI.
    await admin.req('/api/admin/services/ll-exam-pass', {
      method: 'PATCH',
      body: { fulfillment_mode: 'api' },
    });
    const ord3 = await userA.req('/api/orders', {
      method: 'POST',
      body: { application_id: '7100000004', dob: '15/09/1999', password: 'IJ56KL', state: 'Bihar' },
    });
    assert.equal(ord3.status, 201);
    assert.ok(ord3.data.data.order.primeapi_order_id, 'Expected Auto API mode to dispatch to PrimeAPI');
    assert.equal(srv.db.prepare('SELECT COUNT(*) AS cnt FROM mock_primeapi_orders').get().cnt, mockCountBefore + 1);
  } finally {
    await srv.close();
  }
});
