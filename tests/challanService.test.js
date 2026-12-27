'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createTestServer } = require('./helpers');

const VALID_PDF_DATA_URI =
  'data:application/pdf;base64,' + Buffer.from('%PDF-1.4\n1 0 obj << >> endobj\n%%EOF\n', 'ascii').toString('base64');
const VALID_PNG_DATA_URI =
  'data:image/png;base64,' +
  Buffer.concat([
    Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'),
    Buffer.alloc(3000, 0),
  ]).toString('base64');

test('Traffic / RTO Challan: hot service, 23 cats / 85 svcs, 2-step quote -> wallet pay -> download + anti-fraud guards', async () => {
  const srv = await createTestServer();
  try {
    const userA = srv.client();
    const userB = srv.client();
    const admin = srv.client();

    await userA.req('/api/auth/register', {
      method: 'POST',
      body: { name: 'Challan User A', email: 'challana@test.local', phone: '9876540001', password: 'Password123!' },
    });
    await userB.req('/api/auth/register', {
      method: 'POST',
      body: { name: 'Challan User B', email: 'challanb@test.local', phone: '9876540002', password: 'Password123!' },
    });
    await admin.req('/api/admin-auth/login', {
      method: 'POST',
      body: { identifier: srv.config.adminEmail, password: srv.config.adminPassword },
    });

    // 1. Catalog exposes 23 categories, 85 services, and traffic-rto-challan in Hot Services + dedicated page.
    const cat = await userA.req('/api/services/catalog');
    assert.equal(cat.status, 200);
    assert.equal(cat.data.data.totalCategories, 23);
    assert.equal(cat.data.data.totalServices, 85);
    assert.ok(cat.data.data.featured.some((s) => s.slug === 'traffic-rto-challan'));
    assert.equal((await userA.req('/services/traffic-rto-challan')).status, 200);

    // 2. Validation requires vehicle_number and valid 10-digit mobile_number; user state selection is removed (admin-only).
    const insDef = cat.data.data.categories.flatMap((c) => c.services).find((s) => s.slug === 'vehicle-insurance-request');
    const chDef = cat.data.data.categories.flatMap((c) => c.services).find((s) => s.slug === 'traffic-rto-challan');
    assert.ok(insDef && !insDef.params.some((p) => p.type === 'multi_state' || p.name === 'state' || p.name === 'states'));
    assert.ok(chDef && !chDef.params.some((p) => p.type === 'multi_state' || p.name === 'state' || p.name === 'states'));

    const bad1 = await userA.req('/api/services/traffic-rto-challan/execute', {
      method: 'POST',
      body: { params: { mobile_number: '9876540001' } },
    });
    assert.equal(bad1.status, 422);
    const bad2 = await userA.req('/api/services/traffic-rto-challan/execute', {
      method: 'POST',
      body: { params: { vehicle_number: 'DL01AB1234', mobile_number: '12345' } },
    });
    assert.equal(bad2.status, 422);

    // 3. Submit request: charges ₹0, status PENDING, stage AWAITING_QUOTE; any client-sent states are ignored for users.
    const sub1 = await userA.req('/api/services/traffic-rto-challan/execute', {
      method: 'POST',
      body: { params: { vehicle_number: 'dl 01 ab 1234', mobile_number: '9876540001', states: ['Delhi', 'Uttar Pradesh'] } },
    });
    assert.equal(sub1.status, 200);
    const o1 = sub1.data.data.order;
    assert.equal(o1.status, 'PENDING');
    assert.equal(o1.price_charged_inr, 0);
    assert.equal(o1.challan_stage, 'AWAITING_QUOTE');
    assert.equal(o1.paid, false);
    assert.deepEqual(o1.challan_states, []);
    assert.equal(o1.challan_state, null);
    assert.match(o1.primeapi_message, /pending.*amount.*state.*pay.*download/i);

    // 4. RBAC & input validation on admin quote endpoint.
    assert.equal(
      (await userA.req(`/api/admin/service-orders/${o1.id}/challan-quote`, {
        method: 'POST',
        body: { amount: 500, state: 'Delhi' },
      })).status,
      403
    );
    assert.equal(
      (await admin.req(`/api/admin/service-orders/${o1.id}/challan-quote`, {
        method: 'POST',
        body: { amount: false, state: 'Delhi' },
      })).status,
      422
    );
    assert.equal(
      (await admin.req(`/api/admin/service-orders/${o1.id}/challan-quote`, {
        method: 'POST',
        body: { amount: 500, state: 'FakeState' },
      })).status,
      422
    );
    assert.equal(
      (await admin.req(`/api/admin/service-orders/${o1.id}/challan-quote`, {
        method: 'POST',
        body: { amount: 500 },
      })).status,
      422
    );

    // 5. Admin sets quote ₹500 + Delhi + attaches challan PDF.
    const q1 = await admin.req(`/api/admin/service-orders/${o1.id}/challan-quote`, {
      method: 'POST',
      body: { amount: 500, state: 'Delhi', message: 'Pending overspeed challan', file: VALID_PDF_DATA_URI },
    });
    assert.equal(q1.status, 200);
    assert.equal(q1.data.data.order.challan_stage, 'AWAITING_PAYMENT');
    assert.equal(q1.data.data.order.challan_amount_inr, 500);
    assert.equal(q1.data.data.order.challan_state, 'Delhi');
    assert.equal(q1.data.data.order.paid, false);
    assert.equal(q1.data.data.order.has_file, true);

    // 6. Paywall: unpaid user CANNOT download uploaded challan PDF (402), admin CAN (200).
    assert.equal((await userA.req(`/api/services/orders/${o1.id}/file`)).status, 402);
    assert.equal((await admin.req(`/api/services/orders/${o1.id}/file`)).status, 200);

    // 7. IDOR: User B cannot pay User A's challan.
    assert.equal((await userB.req(`/api/services/orders/${o1.id}/pay-challan`, { method: 'POST' })).status, 404);

    // 8. Insufficient wallet balance blocks payment (402) and keeps file locked.
    assert.equal((await userA.req(`/api/services/orders/${o1.id}/pay-challan`, { method: 'POST' })).status, 402);
    assert.equal((await userA.req(`/api/services/orders/${o1.id}/file`)).status, 402);

    // 9. Fund User A with ₹500 & pay challan -> wallet debited to ₹0, status SUCCESS, download unlocked!
    const topup = await userA.req('/api/wallet/topups', { method: 'POST', body: { amount: 500 } });
    await userA.req(`/api/wallet/topups/${topup.data.data.topup.id}/utr`, {
      method: 'POST',
      body: { utr: '911223344556' },
    });
    await admin.req(`/api/admin/wallet-topups/${topup.data.data.topup.id}/approve`, { method: 'POST' });

    const payOk = await userA.req(`/api/services/orders/${o1.id}/pay-challan`, { method: 'POST' });
    assert.equal(payOk.status, 200);
    assert.equal(payOk.data.data.order.status, 'SUCCESS');
    assert.equal(payOk.data.data.order.paid, true);
    assert.equal(payOk.data.data.order.challan_stage, 'COMPLETED');
    assert.equal(payOk.data.data.wallet_balance_inr, 0);

    // Double-pay blocked (409).
    assert.equal((await userA.req(`/api/services/orders/${o1.id}/pay-challan`, { method: 'POST' })).status, 409);

    // Download now allowed (200 PDF).
    const dl = await userA.req(`/api/services/orders/${o1.id}/file?download=1`);
    assert.equal(dl.status, 200);
    assert.equal(dl.headers.get('content-type'), 'application/pdf');
    assert.ok(dl.rawBuffer.subarray(0, 5).toString('ascii') === '%PDF-');

    // 10. Anti-fraud: rejecting an UNPAID quoted challan must NOT credit free money into User A's wallet!
    const sub2 = await userA.req('/api/services/traffic-rto-challan/execute', {
      method: 'POST',
      body: { params: { vehicle_number: 'MH12CD5678', mobile_number: '9876540001', states: ['Maharashtra'] } },
    });
    const o2 = sub2.data.data.order;
    await admin.req(`/api/admin/service-orders/${o2.id}/challan-quote`, {
      method: 'POST',
      body: { amount: 1500, state: 'Maharashtra' },
    });
    const rejUnpaid = await admin.req(`/api/admin/service-orders/${o2.id}/reject`, {
      method: 'POST',
      body: { reason: 'Duplicate vehicle request' },
    });
    assert.equal(rejUnpaid.status, 200);
    assert.equal(rejUnpaid.data.data.refunded_inr, 0);
    const walletAfterUnpaidRej = await userA.req('/api/wallet');
    assert.equal(walletAfterUnpaidRej.data.data.balance_inr, 0, 'Unpaid challan rejection must NEVER mint free wallet balance');

    // 11. Paid challan without file yet stays PENDING/PAID, then refund works cleanly if admin rejects it.
    await admin.req(`/api/admin/users/${userA.data ? 0 : (srv.db.prepare("SELECT id FROM users WHERE email = 'challana@test.local'").get().id)}/wallet-adjust`, {
      method: 'POST',
      body: { type: 'credit', amount: 300, note: 'Test balance' },
    });
    const sub3 = await userA.req('/api/services/traffic-rto-challan/execute', {
      method: 'POST',
      body: { params: { vehicle_number: 'UP16EF9999', mobile_number: '9876540001', states: ['Uttar Pradesh'] } },
    });
    const o3 = sub3.data.data.order;
    await admin.req(`/api/admin/service-orders/${o3.id}/challan-quote`, {
      method: 'POST',
      body: { amount: 300, state: 'Uttar Pradesh' },
    });
    const pay3 = await userA.req(`/api/services/orders/${o3.id}/pay-challan`, { method: 'POST' });
    assert.equal(pay3.status, 200);
    assert.equal(pay3.data.data.order.status, 'PENDING');
    assert.equal(pay3.data.data.order.challan_stage, 'PAID');
    assert.equal(pay3.data.data.order.paid, true);
    assert.equal(pay3.data.data.wallet_balance_inr, 0);

    const rejPaid = await admin.req(`/api/admin/service-orders/${o3.id}/reject`, {
      method: 'POST',
      body: { reason: 'Unable to settle challan' },
    });
    assert.equal(rejPaid.status, 200);
    assert.equal(rejPaid.data.data.refunded_inr, 300);
    const walletAfterPaidRej = await userA.req('/api/wallet');
    assert.equal(walletAfterPaidRej.data.data.balance_inr, 300);

    // 12. Two amounts (Challan + Service Charge = Total) + Screenshot Preview (visible unpaid, PDF still 402, IDOR 404).
    const sub4 = await userA.req('/api/services/traffic-rto-challan/execute', {
      method: 'POST',
      body: { params: { vehicle_number: 'WB02AB7777', mobile_number: '9876540001', states: ['West Bengal'] } },
    });
    const o4 = sub4.data.data.order;
    assert.equal(
      (await admin.req(`/api/admin/service-orders/${o4.id}/challan-quote`, {
        method: 'POST',
        body: { amount: 5000, service_charge: -10, state: 'West Bengal' },
      })).status,
      422
    );
    assert.equal(
      (await admin.req(`/api/admin/service-orders/${o4.id}/challan-quote`, {
        method: 'POST',
        body: { amount: 5000, service_charge: false, state: 'West Bengal' },
      })).status,
      422
    );
    assert.equal(
      (await admin.req(`/api/admin/service-orders/${o4.id}/challan-quote`, {
        method: 'POST',
        body: { amount: 5000, service_charge: 150, state: 'West Bengal', screenshot: VALID_PDF_DATA_URI },
      })).status,
      422
    );
    const q4 = await admin.req(`/api/admin/service-orders/${o4.id}/challan-quote`, {
      method: 'POST',
      body: {
        amount: 5000,
        service_charge: 150,
        state: 'West Bengal',
        screenshot: VALID_PNG_DATA_URI,
        file: VALID_PDF_DATA_URI,
      },
    });
    assert.equal(q4.status, 200);
    const o4q = q4.data.data.order;
    assert.equal(o4q.challan_amount_inr, 5000);
    assert.equal(o4q.service_charge_inr, 150);
    assert.equal(o4q.total_amount_inr, 5150);
    assert.equal(o4q.price_charged_inr, 5150);
    assert.equal(o4q.has_preview, true);
    assert.equal(o4q.response_data.preview_file_path, undefined, 'Internal preview_file_path must never leak');

    // Preview image is visible to owner while unpaid with strict headers; IDOR blocked (404); PDF file stays 402!
    const prevOk = await userA.req(`/api/services/orders/${o4.id}/challan-preview`);
    assert.equal(prevOk.status, 200);
    assert.equal(prevOk.headers.get('content-type'), 'image/png');
    assert.equal(prevOk.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(prevOk.headers.get('content-security-policy'), "default-src 'none'; img-src 'self'");
    assert.equal((await userB.req(`/api/services/orders/${o4.id}/challan-preview`)).status, 404);
    assert.equal((await userA.req(`/api/services/orders/${o4.id}/file`)).status, 402);

    // Balance 5000 is NOT enough for total 5150 -> 402.
    await admin.req(`/api/admin/users/${srv.db.prepare("SELECT id FROM users WHERE email = 'challana@test.local'").get().id}/wallet-adjust`, {
      method: 'POST',
      body: { type: 'credit', amount: 4700, note: 'Reach 5000 total' },
    });
    assert.equal((await userA.req(`/api/services/orders/${o4.id}/pay-challan`, { method: 'POST' })).status, 402);

    // Top up 150 more (balance = 5150) -> pays exact total 5150 and unlocks PDF!
    await admin.req(`/api/admin/users/${srv.db.prepare("SELECT id FROM users WHERE email = 'challana@test.local'").get().id}/wallet-adjust`, {
      method: 'POST',
      body: { type: 'credit', amount: 150, note: 'Cover service charge' },
    });
    const pay4 = await userA.req(`/api/services/orders/${o4.id}/pay-challan`, { method: 'POST' });
    assert.equal(pay4.status, 200);
    assert.equal(pay4.data.data.wallet_balance_inr, 0);
    assert.equal(pay4.data.data.order.status, 'SUCCESS');
    assert.equal((await userA.req(`/api/services/orders/${o4.id}/file?download=1`)).status, 200);

    // 13. Strict 2-Phase Security Flow: Price Proof ONLY (JPG/PNG) -> Customer Pays -> Stays PAID (NOT completed) -> Reject non-PDF final upload (422) -> Upload Final PDF -> COMPLETED + PDF download + price proof preserved + no-store header!
    const sub5 = await userA.req('/api/services/traffic-rto-challan/execute', {
      method: 'POST',
      body: { params: { vehicle_number: 'GJ01ZZ1234', mobile_number: '9876540001', states: ['Gujarat'] } },
    });
    const o5 = sub5.data.data.order;
    const q5 = await admin.req(`/api/admin/service-orders/${o5.id}/challan-quote`, {
      method: 'POST',
      body: { amount: 400, service_charge: 50, state: 'Gujarat', screenshot: VALID_PNG_DATA_URI },
    });
    assert.equal(q5.status, 200);
    assert.equal(q5.data.data.order.has_preview, true);
    assert.equal(q5.data.data.order.has_final_pdf, false);
    assert.equal(q5.data.data.order.has_file, false);
    const prev5 = await userA.req(`/api/services/orders/${o5.id}/challan-preview`);
    assert.equal(prev5.status, 200);
    assert.equal(prev5.headers.get('cache-control'), 'private, no-store');
    assert.equal((await userA.req(`/api/services/orders/${o5.id}/file`)).status, 402);

    // Fund ₹450 & pay -> stays PENDING / PAID because actual PDF has not been uploaded yet!
    await admin.req(`/api/admin/users/${srv.db.prepare("SELECT id FROM users WHERE email = 'challana@test.local'").get().id}/wallet-adjust`, {
      method: 'POST',
      body: { type: 'credit', amount: 450, note: 'Pay quote 5' },
    });
    const pay5 = await userA.req(`/api/services/orders/${o5.id}/pay-challan`, { method: 'POST' });
    assert.equal(pay5.status, 200);
    assert.equal(pay5.data.data.order.status, 'PENDING');
    assert.equal(pay5.data.data.order.challan_stage, 'PAID');
    assert.equal(pay5.data.data.order.has_final_pdf, false);
    assert.equal((await userA.req(`/api/services/orders/${o5.id}/file`)).status, 404);

    // Admin CANNOT upload an image instead of the actual PDF in Phase 2 (422).
    const badFinal = await admin.req(`/api/admin/service-orders/${o5.id}/complete`, {
      method: 'POST',
      body: { message: 'Trying image instead of PDF', file: VALID_PNG_DATA_URI },
    });
    assert.equal(badFinal.status, 422);

    // Admin uploads valid actual PDF -> COMPLETED, PDF downloadable, original price proof still preserved!
    const okFinal = await admin.req(`/api/admin/service-orders/${o5.id}/complete`, {
      method: 'POST',
      body: { message: 'Official challan PDF attached.', file: VALID_PDF_DATA_URI },
    });
    assert.equal(okFinal.status, 200);
    assert.equal(okFinal.data.data.order.status, 'SUCCESS');
    assert.equal(okFinal.data.data.order.challan_stage, 'COMPLETED');
    assert.equal(okFinal.data.data.order.has_final_pdf, true);
    assert.equal(okFinal.data.data.order.has_preview, true);
    assert.equal((await userA.req(`/api/services/orders/${o5.id}/file?download=1`)).status, 200);
    assert.equal((await userB.req(`/api/services/orders/${o5.id}/file?download=1`)).status, 403);
    assert.equal((await userA.req(`/api/services/orders/${o5.id}/challan-preview`)).status, 200);

    // 14. Multi-state selection: deduplicates valid allowlisted states, rejects empty or invalid mixed states.
    const sub6 = await userA.req('/api/services/traffic-rto-challan/execute', {
      method: 'POST',
      body: { params: { vehicle_number: 'KA01MM9988', mobile_number: '9876540001', states: ['Karnataka'] } },
    });
    const o6 = sub6.data.data.order;
    assert.equal(
      (await admin.req(`/api/admin/service-orders/${o6.id}/challan-quote`, {
        method: 'POST',
        body: { amount: 600, service_charge: 80, states: [] },
      })).status,
      422
    );
    assert.equal(
      (await admin.req(`/api/admin/service-orders/${o6.id}/challan-quote`, {
        method: 'POST',
        body: { amount: 600, service_charge: 80, states: ['Delhi', 'FakeState'] },
      })).status,
      422
    );
    const q6 = await admin.req(`/api/admin/service-orders/${o6.id}/challan-quote`, {
      method: 'POST',
      body: { amount: 600, service_charge: 80, states: ['West Bengal', 'Delhi', 'West Bengal'] },
    });
    assert.equal(q6.status, 200);
    assert.deepEqual(q6.data.data.order.challan_states, ['West Bengal', 'Delhi']);
    assert.equal(q6.data.data.order.challan_state, 'West Bengal, Delhi');
    assert.equal(q6.data.data.order.service_charge_inr, 80);
    assert.equal(q6.data.data.order.total_amount_inr, 680);
  } finally {
    await srv.close();
  }
});
