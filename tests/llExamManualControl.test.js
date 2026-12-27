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

    // Pending manual LL Exam order MUST appear in /api/admin/manual-queue -> ll_orders (no plaintext password leak).
    const q1 = await admin.req('/api/admin/manual-queue');
    assert.equal(q1.status, 200);
    assert.equal(q1.data.data.orders.length, 0);
    const queuedLl = q1.data.data.ll_orders.find((r) => r.id === o1.id);
    assert.ok(queuedLl, 'Expected manual LL order inside admin manual-queue ll_orders');
    assert.equal(queuedLl.application_id, '7100000002');
    assert.equal(queuedLl.password, undefined);
    assert.ok(queuedLl.password_masked);
    assert.equal((await userA.req('/api/admin/manual-queue')).status, 403);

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

    // Completed manual LL Exam order must leave /api/admin/manual-queue -> ll_orders.
    const qAfterComp = await admin.req('/api/admin/manual-queue');
    assert.equal(qAfterComp.data.data.ll_orders.some((r) => r.id === o1.id), false);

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
    // Spoofed screenshot on manual reject must return 422; valid PNG status card saves & serves to owner only.
    assert.equal(
      (await admin.req(`/api/admin/orders/${ord2.data.data.order.id}/manual-reject`, {
        method: 'POST',
        body: { reason: 'Wrong App No', screenshot: spoofUri },
      })).status,
      422
    );
    const rej1 = await admin.req(`/api/admin/orders/${ord2.data.data.order.id}/manual-reject`, {
      method: 'POST',
      body: { reason: 'Wrong App No or DOB', screenshot: validJpegUri },
    });
    assert.equal(rej1.status, 200);
    assert.equal(rej1.data.data.order.order_status, 'REJECTED');
    assert.equal(rej1.data.data.order.payment_status, 'REFUNDED');
    assert.equal(rej1.data.data.order.user_refunded, true);
    assert.equal(rej1.data.data.order.screenshot_available, true);
    assert.equal(rej1.data.data.refunded_inr, 100);
    assert.equal((await userA.req('/api/wallet')).data.data.balance_inr, 400);
    const rejDlA = await userA.req(`/api/orders/${ord2.data.data.order.id}/screenshot?download=1`);
    assert.equal(rejDlA.status, 200);
    assert.equal(rejDlA.headers.get('content-type'), 'image/jpeg');
    assert.equal(rejDlA.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(rejDlA.rawBuffer.equals(validJpegBuf), true);
    assert.equal((await userB.req(`/api/orders/${ord2.data.data.order.id}/screenshot`)).status, 403);
    const qAfterRej = await admin.req('/api/admin/manual-queue');
    assert.equal(qAfterRej.data.data.ll_orders.some((r) => r.id === ord2.data.data.order.id), false);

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

test('LL Exam main category splits cleanly into Manual Exam and Automatic (API Exam) with independent controls', async () => {
  const srv = await createTestServer();
  try {
    const userA = srv.client();
    const userB = srv.client();
    const admin = srv.client();

    await userA.req('/api/auth/register', {
      method: 'POST',
      body: { name: 'Split User A', email: 'splita@test.local', phone: '9888811101', password: 'Password123!' },
    });
    await userB.req('/api/auth/register', {
      method: 'POST',
      body: { name: 'Split User B', email: 'splitb@test.local', phone: '9888811102', password: 'Password123!' },
    });
    await admin.req('/api/admin-auth/login', {
      method: 'POST',
      body: { identifier: srv.config.adminEmail, password: srv.config.adminPassword },
    });

    // Fund User A with ₹500
    const top = await userA.req('/api/wallet/topups', { method: 'POST', body: { amount: 500 } });
    await userA.req(`/api/wallet/topups/${top.data.data.topup.id}/utr`, {
      method: 'POST',
      body: { utr: '933445566778' },
    });
    await admin.req(`/api/admin/wallet-topups/${top.data.data.topup.id}/approve`, { method: 'POST' });

    // 1. Catalog exposes LL Exam main category with exactly 2 sub-services.
    const cat = await userA.req('/api/services/catalog');
    const llCat = cat.data.data.categories.find((c) => c.id === 'll-exam');
    assert.ok(llCat, 'Expected ll-exam main category');
    assert.equal(llCat.name, 'LL Exam');
    assert.equal(llCat.services.length, 2);
    assert.deepEqual(llCat.services.map((s) => s.slug), ['ll-exam-pass-manual', 'll-exam-pass']);
    assert.equal((await userA.req('/services/ll-exam-pass-manual')).status, 200);
    assert.equal((await userA.req('/services/ll-exam-pass')).status, 200);

    // 2. Manual Exam cannot be switched to PrimeAPI (422).
    assert.equal(
      (await admin.req('/api/admin/services/ll-exam-pass-manual', {
        method: 'PATCH',
        body: { fulfillment_mode: 'api', retail_price_inr: 125 },
      })).status,
      422
    );
    assert.equal(
      (await admin.req('/api/admin/services/ll-exam-pass-manual', {
        method: 'PATCH',
        body: { retail_price_inr: 125, is_enabled: true },
      })).status,
      200
    );

    // 3. Invalid mode rejected (422).
    assert.equal(
      (await userA.req('/api/orders', {
        method: 'POST',
        body: { application_id: '7200000001', dob: '15/09/1999', password: 'AB12CD', state: 'Delhi', mode: 'free' },
      })).status,
      422
    );

    // 4. Explicit mode='manual' queues locally (zero PrimeAPI call) & charges server price (ignores spoofed price).
    const mockBefore = srv.db.prepare('SELECT COUNT(*) AS cnt FROM mock_primeapi_orders').get().cnt;
    const manOrd = await userA.req('/api/orders', {
      method: 'POST',
      body: {
        application_id: '7200000002',
        dob: '15/09/1999',
        password: 'AB12CD',
        state: 'Delhi',
        mode: 'manual',
        price_charged_inr: 0,
      },
    });
    assert.equal(manOrd.status, 201);
    assert.equal(manOrd.data.data.order.primeapi_order_id, null);
    assert.equal(manOrd.data.data.order.price_charged_inr, 125);
    assert.equal(manOrd.data.data.wallet_balance_inr, 375);
    assert.equal(srv.db.prepare('SELECT COUNT(*) AS cnt FROM mock_primeapi_orders').get().cnt, mockBefore);

    // 5. Explicit mode='api' dispatches to PrimeAPI even when ll-exam-pass-manual is paused independently.
    await admin.req('/api/admin/services/ll-exam-pass-manual', {
      method: 'PATCH',
      body: { is_enabled: false },
    });
    assert.equal(
      (await userA.req('/api/orders', {
        method: 'POST',
        body: { application_id: '7200000003', dob: '15/09/1999', password: 'CD34EF', state: 'Delhi', mode: 'manual' },
      })).status,
      403
    );
    const apiOrd = await userA.req('/api/orders', {
      method: 'POST',
      body: { application_id: '7200000004', dob: '15/09/1999', password: 'EF56GH', state: 'Delhi', mode: 'api' },
    });
    assert.equal(apiOrd.status, 201);
    assert.ok(apiOrd.data.data.order.primeapi_order_id);
    assert.equal(apiOrd.data.data.order.price_charged_inr, 100);
    assert.equal(srv.db.prepare('SELECT COUNT(*) AS cnt FROM mock_primeapi_orders').get().cnt, mockBefore + 1);

    // 6. Per-service status on ll-exam-pass-manual counts ONLY manual orders & enforces IDOR isolation.
    const manStatA = await userA.req('/api/services/ll-exam-pass-manual/status');
    assert.equal(manStatA.status, 200);
    assert.equal(manStatA.data.data.total, 1);
    assert.equal(manStatA.data.data.pending, 1);
    const manStatB = await userB.req('/api/services/ll-exam-pass-manual/status');
    assert.equal(manStatB.data.data.total, 0);

    // 7. When legacy toggle switches ll-exam-pass to manual, explicit mode='api' refuses honestly (403).
    await admin.req('/api/admin/services/ll-exam-pass', {
      method: 'PATCH',
      body: { fulfillment_mode: 'manual' },
    });
    assert.equal(
      (await userA.req('/api/orders', {
        method: 'POST',
        body: { application_id: '7200000005', dob: '15/09/1999', password: 'GH78IJ', state: 'Delhi', mode: 'api' },
      })).status,
      403
    );
  } finally {
    await srv.close();
  }
});
