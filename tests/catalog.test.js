'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createTestServer } = require('./helpers');
const { SERVICE_CATEGORIES, SERVICES, CATALOG_BY_SLUG } = require('../src/data/primeapiCatalog');
const { validateServiceParams } = require('../src/services/catalog');

test('Catalog integrity: 23 main categories, 85 unique allowlisted sub-services, zero duplicate slugs', () => {
  assert.equal(SERVICE_CATEGORIES.length, 23);
  assert.equal(SERVICES.length, 85);
  assert.equal(CATALOG_BY_SLUG.size, 85);
  assert.equal(CATALOG_BY_SLUG.get('ll-exam-pass-manual'), undefined);
  assert.equal(CATALOG_BY_SLUG.get('ll-exam-pass').categoryId, 'll-exam');
  assert.equal(CATALOG_BY_SLUG.get('traffic-rto-challan').customFlow, 'manual_callback');
  assert.equal(CATALOG_BY_SLUG.get('ll-exam-pass-status'), undefined);
  const llExam = CATALOG_BY_SLUG.get('ll-exam-pass');
  assert.equal(llExam.defaultRetailPriceInr, 100);
  const llReset = CATALOG_BY_SLUG.get('ll-exam-pass-password-reset');
  assert.equal(llReset.defaultRetailPriceInr, 20);
  assert.equal(CATALOG_BY_SLUG.get('vehicle-insurance-request').customFlow, 'manual_callback');
  assert.equal(CATALOG_BY_SLUG.get('vehicle-puc-request').customFlow, 'manual_callback');
  for (const s of SERVICES) {
    assert.ok(/^[a-z0-9-]+$/.test(s.slug), `Bad slug: ${s.slug}`);
    assert.ok(s.method === 'GET' || s.method === 'POST');
    assert.ok(Array.isArray(s.params) && s.params.length >= 1);
  }
});

test('Dynamic param validator enforces required fields, enums, and strips unknown mass-assignment keys', () => {
  const dlSvc = CATALOG_BY_SLUG.get('dl-pdf-s7');
  assert.equal(validateServiceParams(dlSvc, {}).ok, false);
  assert.equal(
    validateServiceParams(dlSvc, { dl_number: 'DL01', dob: '01-01-1998', card_type: '99' }).ok,
    false
  );
  const ok = validateServiceParams(dlSvc, {
    dl_number: 'DL0120201234567',
    dob: '01-01-1998',
    card_type: '1',
    price_charged_inr: 0,
    role: 'admin',
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.params.price_charged_inr, undefined);
  assert.equal(ok.params.role, undefined);
  assert.equal(ok.params.card_type, '1');
});

test('Full Catalog API E2E: public catalog hides wholesale, wallet deduction, PDF %PDF- download, IDOR block, auto-refund, admin toggle/price', async () => {
  const srv = await createTestServer();
  try {
    const userA = srv.client();
    const userB = srv.client();
    const admin = srv.client();

    // 1. Public catalog exposes 23 categories + 85 services, NEVER wholesale costs or API keys
    const catRes = await userA.req('/api/services/catalog');
    assert.equal(catRes.status, 200);
    assert.equal(catRes.data.data.totalCategories, 23);
    assert.equal(catRes.data.data.totalServices, 85);
    assert.equal(JSON.stringify(catRes.data).includes('wholesalePriceInr'), false);
    assert.equal(JSON.stringify(catRes.data).includes('primeapiApiKey'), false);

    // 2. Register users & sign in admin
    await userA.req('/api/auth/register', {
      method: 'POST',
      body: { name: 'Cat User A', email: 'cata@test.local', phone: '9811100001', password: 'Password123!' },
    });
    await userB.req('/api/auth/register', {
      method: 'POST',
      body: { name: 'Cat User B', email: 'catb@test.local', phone: '9811100002', password: 'Password123!' },
    });
    await admin.req('/api/auth/login', {
      method: 'POST',
      body: { identifier: 'admin@test.local', password: 'StrongAdminPassword!123' },
    });

    // 3. SSRF / unknown slug blocked
    assert.equal((await userA.req('/api/services/not-a-real-slug/execute', { method: 'POST', body: {} })).status, 404);
    assert.equal((await userA.req('/api/services/..%2Fadmin/execute', { method: 'POST', body: {} })).status, 400);

    // 4. Dedicated ll-exam-pass refuses generic execution (preserves checkout flow)
    assert.equal((await userA.req('/api/services/ll-exam-pass/execute', { method: 'POST', body: {} })).status, 400);

    // 4b. Manual callback services (Insurance & PUC OTP-assisted) work with ₹0 wallet balance
    const badMob = await userA.req('/api/services/vehicle-puc-request/execute', {
      method: 'POST',
      body: { params: { vehicle_number: 'DL01AB1234', mobile_number: '12345', fuel_type: 'Petrol' } },
    });
    assert.equal(badMob.status, 422);

    assert.equal((await userA.req('/api/services/vehicle-insurance-request/execute', {
      method: 'POST',
      body: { params: { vehicle_number: 'DL01AB1234', mobile_number: '9876543210', pan_number: 'ABCDE1234F', aadhaar_number: '987654321098', vehicle_type: 'Motorcycle (2W)', insurance_type: 'Comprehensive (1st Party)', terms_accepted: true } },
    })).status, 422);
    assert.equal((await userA.req('/api/services/vehicle-insurance-request/execute', {
      method: 'POST',
      body: { params: { vehicle_number: 'DL01AB1234', mobile_number: '9876543210', pan_number: 'ABCDE1234F', aadhaar_number: '987654321098', vehicle_type: 'Hovercraft', insurance_type: '3rd Party', terms_accepted: true } },
    })).status, 422);
    // 2W (Motorcycle & Scooter) MUST exclude Non Guaranteed (422 server-side)
    assert.equal((await userA.req('/api/services/vehicle-insurance-request/execute', {
      method: 'POST',
      body: { params: { vehicle_number: 'DL01AB1234', mobile_number: '9876543210', pan_number: 'ABCDE1234F', aadhaar_number: '987654321098', vehicle_type: 'Motorcycle (2W)', insurance_type: 'Non Guaranteed', terms_accepted: true } },
    })).status, 422);
    assert.equal((await userA.req('/api/services/vehicle-insurance-request/execute', {
      method: 'POST',
      body: { params: { vehicle_number: 'DL01AB1234', mobile_number: '9876543210', pan_number: 'ABCDE1234F', aadhaar_number: '987654321098', vehicle_type: 'Scooter (2W)', insurance_type: 'Non Guaranteed', terms_accepted: true } },
    })).status, 422);
    // Missing Terms & Disclaimer consent -> 422
    assert.equal((await userA.req('/api/services/vehicle-insurance-request/execute', {
      method: 'POST',
      body: { params: { vehicle_number: 'DL01AB1234', mobile_number: '9876543210', pan_number: 'ABCDE1234F', aadhaar_number: '987654321098', vehicle_type: 'Motorcycle (2W)', insurance_type: '3rd Party', terms_accepted: false } },
    })).status, 422);
    // Invalid PAN / Aadhaar -> 422
    assert.equal((await userA.req('/api/services/vehicle-insurance-request/execute', {
      method: 'POST',
      body: { params: { vehicle_number: 'DL01AB1234', mobile_number: '9876543210', pan_number: 'BADPAN', aadhaar_number: '987654321098', vehicle_type: 'Motorcycle (2W)', insurance_type: '3rd Party', terms_accepted: true } },
    })).status, 422);
    assert.equal((await userA.req('/api/services/vehicle-insurance-request/execute', {
      method: 'POST',
      body: { params: { vehicle_number: 'DL01AB1234', mobile_number: '9876543210', pan_number: 'ABCDE1234F', aadhaar_number: '12345', vehicle_type: 'Motorcycle (2W)', insurance_type: '3rd Party', terms_accepted: true } },
    })).status, 422);
    // Spoofed RC PDF magic bytes -> 422
    const fakeRcPdf = `data:application/pdf;base64,${Buffer.from('<script>alert(1)</script>').toString('base64')}`;
    assert.equal((await userA.req('/api/services/vehicle-insurance-request/execute', {
      method: 'POST',
      body: { params: { vehicle_number: 'DL01AB1234', mobile_number: '9876543210', pan_number: 'ABCDE1234F', aadhaar_number: '987654321098', vehicle_type: 'Motorcycle (2W)', insurance_type: '3rd Party', rc_document: fakeRcPdf, terms_accepted: true } },
    })).status, 422);

    const validRcPdf = `data:application/pdf;base64,${Buffer.from('%PDF-1.4\n1 0 obj <<>> endobj\ntrailer <<>>\n%%EOF').toString('base64')}`;
    const insReq = await userA.req('/api/services/vehicle-insurance-request/execute', {
      method: 'POST',
      body: { params: { vehicle_number: 'DL01AB1234', mobile_number: '9876543210', pan_number: 'abcde1234f', aadhaar_number: '9876 5432 1098', vehicle_type: 'Motorcycle (2W)', insurance_type: '3rd Party', rc_document: validRcPdf, terms_accepted: true } },
    });
    assert.equal(insReq.status, 200);
    assert.equal(insReq.data.data.order.status, 'PENDING');
    assert.equal(insReq.data.data.order.price_charged_inr, 0);
    assert.equal(insReq.data.data.order.has_file, true);
    assert.equal(insReq.data.data.order.file_mime, 'application/pdf');
    assert.equal(insReq.data.data.order.response_data.vehicle_type, 'Motorcycle (2W)');
    assert.equal(insReq.data.data.order.response_data.option, '3rd Party');
    assert.equal(insReq.data.data.order.response_data.pan_masked, 'AB•••••34F');
    assert.equal(insReq.data.data.order.response_data.aadhaar_masked, '••••••••1098');
    assert.equal(insReq.data.data.order.response_data.has_rc, true);
    assert.equal(insReq.data.data.order.response_data.terms_accepted, true);
    // Plaintext PAN & Aadhaar MUST NEVER leak in order response or summaries!
    assert.equal(JSON.stringify(insReq.data).includes('ABCDE1234F'), false);
    assert.equal(JSON.stringify(insReq.data).includes('987654321098'), false);
    assert.match(insReq.data.data.order.primeapi_message, /within an hour/i);

    // RC file RBAC: owner & admin 200, User B 403
    assert.equal((await userA.req(`/api/services/orders/${insReq.data.data.order.id}/file`)).status, 200);
    assert.equal((await admin.req(`/api/services/orders/${insReq.data.data.order.id}/file`)).status, 200);
    assert.equal((await userB.req(`/api/services/orders/${insReq.data.data.order.id}/file`)).status, 403);

    // Admin KYC reveal RBAC + audit check (User A blocked 403, Admin gets decrypted KYC, zero PII in audit log metadata)
    assert.equal((await userA.req(`/api/admin/service-orders/${insReq.data.data.order.id}/kyc`)).status, 403);
    const kycRes = await admin.req(`/api/admin/service-orders/${insReq.data.data.order.id}/kyc`);
    assert.equal(kycRes.status, 200);
    assert.equal(kycRes.data.data.kyc.pan_number, 'ABCDE1234F');
    assert.equal(kycRes.data.data.kyc.aadhaar_number, '987654321098');
    const admAudit = await admin.req('/api/admin/audit-logs');
    assert.equal(JSON.stringify(admAudit.data).includes('ABCDE1234F'), false);
    assert.equal(JSON.stringify(admAudit.data).includes('987654321098'), false);
    const manQueue = await admin.req('/api/admin/manual-queue');
    assert.equal(JSON.stringify(manQueue.data).includes('ABCDE1234F'), false);
    assert.equal(JSON.stringify(manQueue.data).includes('987654321098'), false);

    // Car & commercial types (e.g. Truck) allow Non Guaranteed and 3rd Party
    const insCar = await userA.req('/api/services/vehicle-insurance-request/execute', {
      method: 'POST',
      body: { params: { vehicle_number: 'DL01AB5678', mobile_number: '9876543210', pan_number: 'ABCDE1234F', aadhaar_number: '987654321098', vehicle_type: 'Car / Four Wheeler (4W)', insurance_type: 'Non Guaranteed', terms_accepted: true } },
    });
    assert.equal(insCar.status, 200);
    assert.equal(insCar.data.data.order.response_data.vehicle_type, 'Car / Four Wheeler (4W)');
    assert.equal(insCar.data.data.order.response_data.option, 'Non Guaranteed');

    const insTruck = await userA.req('/api/services/vehicle-insurance-request/execute', {
      method: 'POST',
      body: { params: { vehicle_number: 'DL01TR9999', mobile_number: '9876543210', pan_number: 'ABCDE1234F', aadhaar_number: '987654321098', vehicle_type: 'Truck', insurance_type: 'Non Guaranteed', terms_accepted: true } },
    });
    assert.equal(insTruck.status, 200);
    assert.equal(insTruck.data.data.order.response_data.vehicle_type, 'Truck');

    const insScooter = await userA.req('/api/services/vehicle-insurance-request/execute', {
      method: 'POST',
      body: { params: { vehicle_number: 'DL01SC1111', mobile_number: '9876543210', pan_number: 'ABCDE1234F', aadhaar_number: '987654321098', vehicle_type: 'Scooter (2W)', insurance_type: '3rd Party', terms_accepted: true } },
    });
    assert.equal(insScooter.status, 200);
    assert.equal(insScooter.data.data.order.response_data.vehicle_type, 'Scooter (2W)');

    assert.equal((await userA.req('/api/services/vehicle-puc-request/execute', {
      method: 'POST',
      body: { params: { vehicle_number: 'DL01AB1234', mobile_number: '9876543210', fuel_type: 'CNG', terms_accepted: true } },
    })).status, 422);
    assert.equal((await userA.req('/api/services/vehicle-puc-request/execute', {
      method: 'POST',
      body: { params: { vehicle_number: 'DL01AB1234', mobile_number: '9876543210', fuel_type: 'LPG', terms_accepted: true } },
    })).status, 422);
    // Require Terms & Disclaimer acceptance (422 if missing/false)
    assert.equal((await userA.req('/api/services/vehicle-puc-request/execute', {
      method: 'POST',
      body: { params: { vehicle_number: 'DL01AB1234', mobile_number: '9876543210', fuel_type: 'Diesel' } },
    })).status, 422);

    // Reject spoofed non-image bytes for PUC vehicle_photo (magic-byte check)
    const fakePhoto = `data:image/jpeg;base64,${Buffer.from('not-a-real-jpeg-at-all').toString('base64')}`;
    assert.equal((await userA.req('/api/services/vehicle-puc-request/execute', {
      method: 'POST',
      body: { params: { vehicle_number: 'DL01AB1234', mobile_number: '9876543210', fuel_type: 'Diesel', vehicle_photo: fakePhoto, terms_accepted: true } },
    })).status, 422);

    // Fund User A wallet for ₹120 PUC request
    await admin.req(`/api/admin/users/${srv.db.prepare("SELECT id FROM users WHERE email = 'cata@test.local'").get().id}/wallet-adjust`, {
      method: 'POST',
      body: { type: 'credit', amount: 120, note: 'Fund PUC test' },
    });

    // Valid JPEG vehicle_photo saved securely outside public/ and retrievable by owner & admin (blocked for User B)
    const { makeFakeValidJpegBuffer } = require('./helpers');
    const validPhoto = `data:image/jpeg;base64,${makeFakeValidJpegBuffer(2500).toString('base64')}`;
    const pucReq = await userA.req('/api/services/vehicle-puc-request/execute', {
      method: 'POST',
      body: { params: { vehicle_number: 'DL01AB1234', mobile_number: '9876543210', fuel_type: 'Diesel', vehicle_photo: validPhoto, terms_accepted: true } },
    });
    assert.equal(pucReq.status, 200);
    assert.equal(pucReq.data.data.order.status, 'PENDING');
    assert.equal(pucReq.data.data.order.price_charged_inr, 120);
    assert.equal(pucReq.data.data.wallet_balance_inr, 0);
    assert.equal(pucReq.data.data.order.has_file, true);
    assert.equal(pucReq.data.data.order.file_mime, 'image/jpeg');
    assert.match(pucReq.data.data.order.primeapi_message, /within an hour.*OTP/i);
    assert.equal((await userA.req(`/api/services/orders/${pucReq.data.data.order.id}/file`)).status, 200);
    assert.equal((await admin.req(`/api/services/orders/${pucReq.data.data.order.id}/file`)).status, 200);
    assert.equal((await userB.req(`/api/services/orders/${pucReq.data.data.order.id}/file`)).status, 403);

    // 5. Insufficient balance -> 402
    const noBal = await userA.req('/api/services/rc-details-s7/execute', {
      method: 'POST',
      body: { params: { vehicle_number: 'DL01AB1234' } },
    });
    assert.equal(noBal.status, 402);

    // 6. Fund User A wallet via ₹500 top-up + admin approve
    const top = await userA.req('/api/wallet/topups', { method: 'POST', body: { amount: 500 } });
    await userA.req(`/api/wallet/topups/${top.data.data.topup.id}/utr`, {
      method: 'POST',
      body: { utr: '912345678901' },
    });
    await admin.req(`/api/admin/wallet-topups/${top.data.data.topup.id}/approve`, { method: 'POST' });

    // 7. Execute RC Details (retail ₹10 default, wholesale ₹4)
    const rcExec = await userA.req('/api/services/rc-details-s7/execute', {
      method: 'POST',
      body: { params: { vehicle_number: 'DL01AB1234' }, retail_price_inr: 0 },
    });
    assert.equal(rcExec.status, 200);
    assert.equal(rcExec.data.data.order.price_charged_inr, 10);
    assert.equal(rcExec.data.data.wallet_balance_inr, 490);

    // 8. Execute PDF service (dl-pdf-s7: wholesale ₹5 -> retail ₹10) & verify real %PDF- download + IDOR 403
    const pdfExec = await userA.req('/api/services/dl-pdf-s7/execute', {
      method: 'POST',
      body: { params: { dl_number: 'DL0120201234567', dob: '01-01-1998', card_type: '1' } },
    });
    assert.equal(pdfExec.status, 200);
    assert.equal(pdfExec.data.data.order.has_file, true);
    assert.equal(pdfExec.data.data.wallet_balance_inr, 480);

    const pdfOrderId = pdfExec.data.data.order.id;
    const dl = await userA.req(`/api/services/orders/${pdfOrderId}/file?download=1`);
    assert.equal(dl.status, 200);
    assert.equal(dl.headers.get('content-type'), 'application/pdf');
    assert.equal(dl.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(dl.rawBuffer.subarray(0, 5).toString('ascii'), '%PDF-');

    // User B cannot view or download User A's PDF or order!
    assert.equal((await userB.req(`/api/services/orders/${pdfOrderId}`)).status, 404);
    assert.equal((await userB.req(`/api/services/orders/${pdfOrderId}/file`)).status, 403);

    // 9. Admin RBAC, live price override & pause toggle
    assert.equal((await userA.req('/api/admin/services')).status, 403);
    const admList = await admin.req('/api/admin/services');
    assert.equal(admList.status, 200);
    assert.equal(admList.data.data.services.length, 85);

    await admin.req('/api/admin/services/rc-details-s7', {
      method: 'PATCH',
      body: { retail_price_inr: 25, is_enabled: false },
    });
    const paused = await userA.req('/api/services/rc-details-s7/execute', {
      method: 'POST',
      body: { params: { vehicle_number: 'DL01AB1234' } },
    });
    assert.equal(paused.status, 403);
    assert.equal((await userA.req('/api/wallet')).data.data.balance_inr, 480);

    // Re-enable and confirm new ₹25 price is charged server-side
    await admin.req('/api/admin/services/rc-details-s7', {
      method: 'PATCH',
      body: { is_enabled: true },
    });
    const repriced = await userA.req('/api/services/rc-details-s7/execute', {
      method: 'POST',
      body: { params: { vehicle_number: 'DL01AB1234' } },
    });
    assert.equal(repriced.status, 200);
    assert.equal(repriced.data.data.order.price_charged_inr, 25);
    assert.equal(repriced.data.data.wallet_balance_inr, 455);

    // 10. Auto-refund on upstream failure (drain mock PrimeAPI wallet below wholesale cost)
    srv.db.prepare('UPDATE mock_primeapi_wallet SET balance_inr = 0 WHERE id = 1').run();
    const failExec = await userA.req('/api/services/pan-to-name-dob-s7/execute', {
      method: 'POST',
      body: { params: { pan: 'ABCDE1234F' } },
    });
    assert.equal(failExec.status, 402);
    assert.equal(failExec.data.data.order.status, 'REFUNDED');
    assert.equal(failExec.data.data.order.refunded, true);
    assert.equal((await userA.req('/api/wallet')).data.data.balance_inr, 455); // fully refunded!

    // 11. Admin service-logs redacts sensitive inputs (PAN masked)
    const logs = await admin.req('/api/admin/service-orders');
    assert.equal(logs.status, 200);
    assert.equal(JSON.stringify(logs.data).includes('ABCDE1234F'), false);
  } finally {
    await srv.close();
  }
});

test('Wallet-only consistency: HTTP 202 on paid service marks REFUNDED (never unpaid PENDING), legacy pay-wallet msg omits direct QR', async () => {
  const srv = await createTestServer();
  try {
    const user = srv.client();
    const admin = srv.client();
    await user.req('/api/auth/register', {
      method: 'POST',
      body: { name: 'Refund 202', email: 'r202@test.local', phone: '9822200001', password: 'Password123!' },
    });
    const uid = (await user.req('/api/auth/me')).data.data.user.id;
    await admin.req('/api/auth/login', {
      method: 'POST',
      body: { identifier: 'admin@test.local', password: 'StrongAdminPassword!123' },
    });
    await admin.req(`/api/admin/users/${uid}/wallet-adjust`, {
      method: 'POST',
      body: { type: 'credit', amount: 150, note: '202 test' },
    });

    // Simulate upstream returning HTTP 202 (not charged upstream)
    const origExec = srv.primeApi.executeCatalogService;
    srv.primeApi.executeCatalogService = async () => ({
      ok: false,
      httpStatus: 202,
      code: 202,
      message: 'Upstream busy, please retry later',
      ref_id: 'REF202TEST',
    });

    const res202 = await user.req('/api/services/rc-details-s7/execute', {
      method: 'POST',
      body: { params: { vehicle_number: 'DL01AB1234' } },
    });
    assert.equal(res202.status, 202);
    assert.equal(res202.data.data.order.status, 'REFUNDED');
    assert.equal(res202.data.data.order.refunded, true);
    assert.equal(res202.data.data.wallet_balance_inr, 150);

    // Status KPI counts it under rejected/refunded, NEVER unpaid pending!
    const status = await user.req('/api/services/rc-details-s7/status');
    assert.equal(status.data.data.pending, 0);
    assert.equal(status.data.data.rejected, 1);

    srv.primeApi.executeCatalogService = origExec;

    // Legacy unpaid order pay-wallet insufficient balance error directs to Wallet, never disabled direct UPI QR
    const now = new Date().toISOString();
    const { encryptText } = require('../src/crypto');
    const info = srv.db
      .prepare(
        `INSERT INTO orders
         (order_code, user_id, application_id, dob, ll_password_enc, state, price_charged_inr,
          payment_method, payment_status, order_status, created_at, updated_at)
         VALUES ('LLLEGACY01', ?, '4445556667', '15/08/1998', ?, 'Delhi', 200, 'upi_qr', 'UNPAID', 'AWAITING_PAYMENT', ?, ?)`
      )
      .run(uid, encryptText('AB12CD', srv.config.dataEncryptionKey), now, now);
    const lowPay = await user.req(`/api/orders/${info.lastInsertRowid}/pay-wallet`, { method: 'POST' });
    assert.equal(lowPay.status, 402);
    assert.equal(/UPI QR/i.test(lowPay.data.error), false);
    assert.match(lowPay.data.error, /Wallet/i);
  } finally {
    await srv.close();
  }
});

test('LL Exam Pass Password Reset accepts any valid Application Number across API mode (with auto-refund on failure) and Manual Desk mode', async () => {
  const llReset = CATALOG_BY_SLUG.get('ll-exam-pass-password-reset');
  assert.deepEqual(llReset.params.map((p) => p.name), ['application_id']);

  const srv = await createTestServer();
  try {
    const userA = srv.client();
    const userB = srv.client();
    const admin = srv.client();
    await userA.req('/api/auth/register', {
      method: 'POST',
      body: { name: 'Reset Owner', email: 'resetown@test.local', phone: '9876541010', password: 'Password123!' },
    });
    await userB.req('/api/auth/register', {
      method: 'POST',
      body: { name: 'Reset Other', email: 'resetoth@test.local', phone: '9876542020', password: 'Password123!' },
    });
    const uidA = (await userA.req('/api/auth/me')).data.data.user.id;
    const uidB = (await userB.req('/api/auth/me')).data.data.user.id;
    await admin.req('/api/admin-auth/login', {
      method: 'POST',
      body: { identifier: srv.config.adminEmail, password: srv.config.adminPassword },
    });
    await admin.req(`/api/admin/users/${uidA}/wallet-adjust`, { method: 'POST', body: { type: 'credit', amount: 500, note: 'Seed A' } });
    await admin.req(`/api/admin/users/${uidB}/wallet-adjust`, { method: 'POST', body: { type: 'credit', amount: 500, note: 'Seed B' } });

    // Place an active LL Exam order for User A
    const created = await userA.req('/api/orders', {
      method: 'POST',
      body: { application_id: '5368219526', dob: '15/08/1998', password: 'AB12CD', state: 'Uttar Pradesh' },
    });
    assert.equal(created.status, 201);
    const activePrimeId = created.data.data.order.primeapi_order_id;
    assert.ok(activePrimeId);

    // Invalid non-digit Application Number -> 422, ₹0 charged
    const badFmt = await userA.req('/api/services/ll-exam-pass-password-reset/execute', {
      method: 'POST',
      body: { params: { application_id: 'ORD12345' } },
    });
    assert.equal(badFmt.status, 422);

    // API mode: external / unowned Application Number forwards { order_id: appId } without leaking User A's order_id
    let sentUpstreamParams = null;
    const origExec = srv.primeApi.executeCatalogService;
    srv.primeApi.executeCatalogService = async (svc, p) => {
      sentUpstreamParams = { slug: svc.slug, params: p };
      return { ok: true, charged: 2, ref_id: 'RSTEXT1', message: 'Password SMS resent.', data: { order_status: 'PENDING' } };
    };
    const extRes = await userB.req('/api/services/ll-exam-pass-password-reset/execute', {
      method: 'POST',
      body: { params: { application_id: '5847638226', order_id: 'SPOOFED_ORDER' } },
    });
    assert.equal(extRes.status, 200);
    assert.deepEqual(sentUpstreamParams, {
      slug: 'll-exam-pass-password-reset',
      params: { order_id: '5847638226' },
    });
    assert.equal((await userB.req('/api/wallet')).data.data.balance_inr, 480);

    // User B submitting User A's application_id forwards ONLY the typed application_id (never User A's primeapi_order_id)
    const crossRes = await userB.req('/api/services/ll-exam-pass-password-reset/execute', {
      method: 'POST',
      body: { params: { application_id: '5368219526' } },
    });
    assert.equal(crossRes.status, 200);
    assert.deepEqual(sentUpstreamParams, {
      slug: 'll-exam-pass-password-reset',
      params: { order_id: '5368219526' },
    });
    assert.equal((await userB.req('/api/wallet')).data.data.balance_inr, 460);

    // API mode failure (e.g. upstream 422) auto-refunds wallet cleanly
    srv.primeApi.executeCatalogService = async () => ({
      ok: false,
      code: 422,
      message: 'No active order found upstream.',
    });
    const failRes = await userB.req('/api/services/ll-exam-pass-password-reset/execute', {
      method: 'POST',
      body: { params: { application_id: '5999999999' } },
    });
    assert.equal(failRes.data.data.order.status, 'REFUNDED');
    assert.equal((await userB.req('/api/wallet')).data.data.balance_inr, 460);

    // Owner submits ONLY application_id -> server resolves owner's active primeapi_order_id
    srv.primeApi.executeCatalogService = async (svc, p) => {
      sentUpstreamParams = { slug: svc.slug, params: p };
      return { ok: true, charged: 2, ref_id: 'RSTREF1', message: 'Password SMS resent.', data: { order_status: 'PENDING' } };
    };
    const okRes = await userA.req('/api/services/ll-exam-pass-password-reset/execute', {
      method: 'POST',
      body: { params: { application_id: '5368219526', order_id: 'SPOOFED_ORDER' } },
    });
    assert.equal(okRes.status, 200);
    assert.deepEqual(sentUpstreamParams, {
      slug: 'll-exam-pass-password-reset',
      params: { order_id: activePrimeId },
    });
    assert.equal(okRes.data.data.wallet_balance_inr, 380);

    // Manual Desk mode (admin toggle): queues any valid Application Number without calling PrimeAPI
    let upstreamCalledInManual = false;
    srv.primeApi.executeCatalogService = async () => {
      upstreamCalledInManual = true;
      return { ok: true, charged: 2, ref_id: 'SHOULD_NOT_RUN', data: {} };
    };
    const modeRes = await admin.req('/api/admin/services/ll-exam-pass-password-reset', {
      method: 'PATCH',
      body: { fulfillment_mode: 'manual' },
    });
    assert.equal(modeRes.status, 200);
    const manualRes = await userB.req('/api/services/ll-exam-pass-password-reset/execute', {
      method: 'POST',
      body: { params: { application_id: '5847638226' } },
    });
    srv.primeApi.executeCatalogService = origExec;

    assert.equal(upstreamCalledInManual, false);
    assert.equal(manualRes.status, 200);
    assert.equal(manualRes.data.data.order.status, 'PENDING');
    assert.equal((await userB.req('/api/wallet')).data.data.balance_inr, 440);
  } finally {
    await srv.close();
  }
});
