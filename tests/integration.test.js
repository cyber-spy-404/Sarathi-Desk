'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createTestServer, makeFakeValidJpegBuffer } = require('./helpers');

test('Full E2E: Auth, CSRF, Rotating QR Login + Hijack Prevention, Wallet-Only ₹100 Order + Password Reset + Proof Screenshot', async () => {
  const srv = await createTestServer();
  try {
    const userA = srv.client();
    const userB = srv.client();
    const desktopQr = srv.client();
    const attacker = srv.client();
    const admin = srv.client();

    // 1. Public config exposes ₹100 price and NEVER leaks API keys.
    const cfg = await userA.req('/api/config');
    assert.equal(cfg.status, 200);
    assert.equal(cfg.data.data.ll_exam_price_inr, 100);
    assert.equal(cfg.data.data.primeapi_mode, 'mock');
    assert.equal(cfg.data.data.states.length, 33);
    assert.equal(JSON.stringify(cfg.data).includes('primeapiApiKey'), false);

    // 2. Register User A & User B.
    const regA = await userA.req('/api/auth/register', {
      method: 'POST',
      body: {
        name: 'Aarav Test',
        email: 'aarav@test.local',
        phone: '9876543210',
        password: 'Password123!',
      },
    });
    assert.equal(regA.status, 201);
    assert.ok(userA.getCsrf());

    const regB = await userB.req('/api/auth/register', {
      method: 'POST',
      body: {
        name: 'Priya Test',
        email: 'priya@test.local',
        phone: '9876543211',
        password: 'Password123!',
      },
    });
    assert.equal(regB.status, 201);

    // 3. CSRF enforcement blocks mutating request without X-CSRF-Token.
    const noCsrf = await userA.req('/api/orders', {
      method: 'POST',
      skipCsrf: true,
      body: { application_id: '5368219526', dob: '15/08/1998', password: 'AB12CD', state: 'Uttar Pradesh' },
    });
    assert.equal(noCsrf.status, 403);

    // 4. Secured rotating QR login flow (desktop creates -> phone inspects -> attacker cannot hijack -> phone approves -> desktop consumes once).
    const chalRes = await desktopQr.req('/api/auth/qr/challenge', { method: 'POST' });
    assert.equal(chalRes.status, 201);
    const { match_code: matchCode, approve_url: approveUrl, qr_data_url: qrDataUrl } = chalRes.data.data;
    assert.match(matchCode, /^\d{4}$/);
    assert.ok(qrDataUrl.startsWith('data:image/svg+xml;base64,'));
    const token = new URL(approveUrl).searchParams.get('token');
    assert.ok(token);

    // Attacker without desktop's HttpOnly poll cookie sees MISSING, never desktop session!
    const hijackAttempt = await attacker.req('/api/auth/qr/status');
    assert.equal(hijackAttempt.data.data.state, 'MISSING');

    // Phone (already authenticated userA) inspects token -> status flips to SCANNED.
    const inspect = await userA.req(`/api/auth/qr/inspect?token=${encodeURIComponent(token)}`);
    assert.equal(inspect.status, 200);
    assert.equal(inspect.data.data.matchCode, matchCode);

    const desktopScanned = await desktopQr.req('/api/auth/qr/status');
    assert.equal(desktopScanned.data.data.state, 'SCANNED');

    // Wrong match code rejected.
    const wrongCode = await userA.req('/api/auth/qr/approve', {
      method: 'POST',
      body: { token, match_code: matchCode === '0000' ? '9999' : '0000' },
    });
    assert.equal(wrongCode.status, 400);

    // Correct match code approves.
    const approved = await userA.req('/api/auth/qr/approve', {
      method: 'POST',
      body: { token, match_code: matchCode },
    });
    assert.equal(approved.status, 200);

    // Desktop polls and atomically consumes challenge -> authenticated with new session!
    const desktopDone = await desktopQr.req('/api/auth/qr/status');
    assert.equal(desktopDone.data.data.state, 'AUTHENTICATED');
    assert.equal(desktopDone.data.data.user.email, 'aarav@test.local');

    // Replay attempt returns MISSING / cannot reuse consumed QR token.
    const replayStatus = await desktopQr.req('/api/auth/qr/status');
    assert.equal(replayStatus.data.data.state, 'MISSING');
    const replayInspect = await userA.req(`/api/auth/qr/inspect?token=${encodeURIComponent(token)}`);
    assert.equal(replayInspect.status, 410);

    // Deny flow works.
    const chal2 = await attacker.req('/api/auth/qr/challenge', { method: 'POST' });
    const tok2 = new URL(chal2.data.data.approve_url).searchParams.get('token');
    const deny = await userA.req('/api/auth/qr/deny', { method: 'POST', body: { token: tok2 } });
    assert.equal(deny.status, 200);
    const attStatus = await attacker.req('/api/auth/qr/status');
    assert.equal(attStatus.data.data.state, 'DENIED');

    // 5. Unfunded User A cannot place an LL Exam order -> 402 Insufficient Wallet Balance (no order created).
    const jpegDataUri = `data:image/jpeg;base64,${makeFakeValidJpegBuffer(2500).toString('base64')}`;
    const unfundedOrd = await userA.req('/api/orders', {
      method: 'POST',
      body: {
        application_id: '5368219526',
        dob: '15/08/1998',
        password: 'ab12cd',
        state: 'Uttar Pradesh',
        photo: jpegDataUri,
        price_charged_inr: 1,
      },
    });
    assert.equal(unfundedOrd.status, 402);
    assert.equal(unfundedOrd.data.data.wallet_balance_inr, 0);
    assert.equal((await userA.req('/api/orders')).data.data.orders.length, 0);

    // Direct per-order UPI QR / UTR endpoints are disabled (409).
    assert.equal((await userA.req('/api/orders/1/payment-qr')).status, 409);
    assert.equal((await userA.req('/api/orders/1/payment-utr', { method: 'POST', body: { utr: '435678901234' } })).status, 409);

    // 6. Fund User A via ₹500 Wallet Top-up QR; UTR replay by User B is blocked (409).
    const topA = await userA.req('/api/wallet/topups', { method: 'POST', body: { amount: 500 } });
    assert.equal(topA.status, 201);
    assert.ok(topA.data.data.payment.upi_uri.includes('am=500.00'));
    assert.ok(topA.data.data.payment.qr_data_url.startsWith('data:image/png;base64,'));
    const utrA = await userA.req(`/api/wallet/topups/${topA.data.data.topup.id}/utr`, {
      method: 'POST',
      body: { utr: '435678901234' },
    });
    assert.equal(utrA.status, 200);

    const topB = await userB.req('/api/wallet/topups', { method: 'POST', body: { amount: 500 } });
    assert.equal(topB.status, 201);
    const replayTopUtr = await userB.req(`/api/wallet/topups/${topB.data.data.topup.id}/utr`, {
      method: 'POST',
      body: { utr: '435678901234' },
    });
    assert.equal(replayTopUtr.status, 409);

    // Admin signs in & approves User A's ₹500 wallet top-up.
    const adminLogin = await admin.req('/api/auth/login', {
      method: 'POST',
      body: { identifier: 'admin@test.local', password: 'StrongAdminPassword!123' },
    });
    assert.equal(adminLogin.status, 200);
    assert.equal(adminLogin.data.data.user.role, 'admin');

    const approveTop = await admin.req(`/api/admin/wallet-topups/${topA.data.data.topup.id}/approve`, {
      method: 'POST',
    });
    assert.equal(approveTop.status, 200);
    assert.equal(approveTop.data.data.new_balance_inr, 500);
    assert.equal(
      (await admin.req(`/api/admin/wallet-topups/${topA.data.data.topup.id}/approve`, { method: 'POST' })).status,
      409
    );

    // 7. User A creates an LL Exam order; tampered price ignored -> ₹100.00 deducted from wallet & dispatched immediately!
    const createOrd = await userA.req('/api/orders', {
      method: 'POST',
      body: {
        application_id: '5368219526',
        dob: '15/08/1998',
        password: 'ab12cd',
        state: 'Uttar Pradesh',
        photo: jpegDataUri,
        price_charged_inr: 1, // attempt to tamper price!
      },
    });
    assert.equal(createOrd.status, 201);
    const order = createOrd.data.data.order;
    assert.equal(createOrd.data.data.payment, null);
    assert.equal(createOrd.data.data.wallet_balance_inr, 400);
    assert.equal(order.price_charged_inr, 100);
    assert.equal(order.payment_method, 'wallet');
    assert.equal(order.payment_status, 'VERIFIED');
    assert.equal(order.order_status, 'PENDING');
    assert.ok(order.primeapi_order_id);
    // SMS password is masked, never returned plaintext in list/create!
    assert.equal(order.password, undefined);
    assert.equal(order.password_masked, 'AB••CD');

    // Admin sees wholesale cost & net profit immediately.
    const adminOrdList = await admin.req('/api/admin/orders');
    const adminOrd = adminOrdList.data.data.orders.find((o) => o.id === order.id);
    assert.equal(adminOrd.wholesale_cost_inr, 10);
    assert.equal(adminOrd.net_profit_inr, 90);

    // 8. IDOR check: User B cannot view User A's order, screenshot, receipt, or admin panel.
    assert.equal((await userB.req(`/api/orders/${order.id}`)).status, 404);
    assert.equal((await userB.req(`/api/orders/${order.id}/payment-qr`)).status, 409);
    assert.equal((await userB.req(`/api/orders/${order.id}/screenshot`)).status, 403);
    assert.equal((await userB.req('/api/admin/overview')).status, 403);

    // Receipt QR is immediately available to User A!
    const receipt = await userA.req(`/api/orders/${order.id}/receipt`);
    assert.equal(receipt.status, 200);
    assert.equal(receipt.data.data.amount_inr, 100);
    assert.ok(receipt.data.data.qr_data_url.startsWith('data:image/png;base64,'));

    // 9. Password reset deducts ₹20 from wallet immediately & sends SMS; repeat same day -> 429!
    const rstCreate = await userA.req(`/api/orders/${order.id}/password-reset`, { method: 'POST' });
    assert.equal(rstCreate.status, 201);
    assert.equal(rstCreate.data.data.payment, null);
    assert.equal(rstCreate.data.data.reset.price_charged_inr, 20);
    assert.equal(rstCreate.data.data.reset.status, 'SENT');
    assert.equal(rstCreate.data.data.wallet_balance_inr, 380);
    const resetId = rstCreate.data.data.reset.id;

    const rstDup = await userA.req(`/api/orders/${order.id}/password-reset`, { method: 'POST' });
    assert.equal(rstDup.status, 429);

    // Direct per-order QR/UTR endpoints for password resets are disabled (409).
    assert.equal((await userA.req(`/api/orders/password-resets/${resetId}/payment-qr`)).status, 409);
    assert.equal(
      (await userA.req(`/api/orders/password-resets/${resetId}/payment-utr`, { method: 'POST', body: { utr: '555666777888' } })).status,
      409
    );

    // 10. Manual status refresh cooldown enforced for User A after first check.
    const r1 = await userA.req(`/api/orders/${order.id}/refresh-status`, { method: 'POST' });
    assert.equal(r1.status, 200);
    const r2 = await userA.req(`/api/orders/${order.id}/refresh-status`, { method: 'POST' });
    assert.equal(r2.status, 429);

    // 11. Admin simulates COMPLETED in Sandbox -> Hindi + English message + real PNG screenshot proof!
    const simDone = await admin.req(`/api/admin/orders/${order.id}/simulate-status`, {
      method: 'POST',
      body: { status: 'COMPLETED' },
    });
    assert.equal(simDone.status, 200);
    assert.equal(simDone.data.data.order.order_status, 'COMPLETED');
    assert.ok(simDone.data.data.order.primeapi_message.includes('आपका एलएल टेस्ट'));

    const proof = await userA.req(`/api/orders/${order.id}/screenshot`);
    assert.equal(proof.status, 200);
    assert.equal(proof.headers.get('content-type'), 'image/png');
    assert.equal(proof.headers.get('x-content-type-options'), 'nosniff');
    // Verify PNG magic signature!
    assert.equal(proof.rawBuffer[0], 0x89);
    assert.equal(proof.rawBuffer[1], 0x50);
    assert.equal(proof.rawBuffer[2], 0x4e);
    assert.equal(proof.rawBuffer[3], 0x47);

    // 12. Admin overview revenue = ₹100 + ₹20 = ₹120, wholesale = ₹10 + ₹2 = ₹12, net profit = ₹108.
    const overview = await admin.req('/api/admin/overview');
    assert.equal(overview.data.data.kpis.gross_revenue_inr, 120);
    assert.equal(overview.data.data.kpis.wholesale_cost_inr, 12);
    assert.equal(overview.data.data.kpis.net_profit_inr, 108);
    assert.equal(overview.data.data.primeapi.balance_inr, 488); // 500 - 10 - 2

    // 13. Admin updates price -> reflected immediately for new config & orders.
    const patchSet = await admin.req('/api/admin/settings', {
      method: 'PATCH',
      body: { ll_exam_price_inr: 150, upi_id: 'sarathi@okicici' },
    });
    assert.equal(patchSet.status, 200);
    const cfg2 = await userA.req('/api/config');
    assert.equal(cfg2.data.data.ll_exam_price_inr, 150);

    // 14. Admin disables User B -> User B's session is revoked immediately!
    const usersRes = await admin.req('/api/admin/users');
    const priya = usersRes.data.data.users.find((u) => u.email === 'priya@test.local');
    assert.ok(priya);
    await admin.req(`/api/admin/users/${priya.id}/active`, {
      method: 'PATCH',
      body: { is_active: false },
    });
    const bAfter = await userB.req('/api/orders');
    assert.equal(bAfter.status, 401);

    // 15. Security audit log records key actions without leaking plaintext SMS password!
    const audit = await admin.req('/api/admin/audit-logs');
    assert.equal(audit.status, 200);
    const auditStr = JSON.stringify(audit.data);
    assert.ok(auditStr.includes('qr_login.approved'));
    assert.ok(auditStr.includes('order.paid_from_wallet'));
    assert.equal(auditStr.includes('AB12CD'), false);
    assert.equal(auditStr.includes('StrongAdminPassword!123'), false);

    // 16. Security hardening checks: Cross-Origin / Sec-Fetch-Site blocked, SQLi neutralized,
    //     3 wrong QR codes auto-deny, security headers & gzip compression present.
    const crossSite = await attacker.req('/api/auth/login', {
      method: 'POST',
      headers: { 'Sec-Fetch-Site': 'cross-site' },
      body: { identifier: 'aarav@test.local', password: 'Password123!' },
    });
    assert.equal(crossSite.status, 403);

    const crossOrigin = await attacker.req('/api/auth/qr/challenge', {
      method: 'POST',
      headers: { Origin: 'https://evil.example.com' },
    });
    assert.equal(crossOrigin.status, 403);

    const sqliPayloads = ["' OR '1'='1", "'; DROP TABLE orders; --", "' UNION SELECT password_hash FROM users --"];
    for (const p of sqliPayloads) {
      const sqliRes = await userA.req(`/api/orders?q=${encodeURIComponent(p)}`);
      assert.equal(sqliRes.status, 200);
      assert.equal(sqliRes.data.data.orders.length, 0);
    }

    const chalLock = await attacker.req('/api/auth/qr/challenge', { method: 'POST' });
    const tokLock = new URL(chalLock.data.data.approve_url).searchParams.get('token');
    const badCode = chalLock.data.data.match_code === '0000' ? '1111' : '0000';
    assert.equal((await userA.req('/api/auth/qr/approve', { method: 'POST', body: { token: tokLock, match_code: badCode } })).status, 400);
    assert.equal((await userA.req('/api/auth/qr/approve', { method: 'POST', body: { token: tokLock, match_code: badCode } })).status, 400);
    assert.equal((await userA.req('/api/auth/qr/approve', { method: 'POST', body: { token: tokLock, match_code: badCode } })).status, 410);
    assert.equal((await attacker.req('/api/auth/qr/status')).data.data.state, 'DENIED');

    assert.equal(cfg.headers.get('cache-control'), 'no-store');
    assert.equal(cfg.headers.get('x-frame-options'), 'DENY');
    assert.ok(cfg.headers.get('permissions-policy'));

    const gzRes = await fetch(`${srv.baseUrl}/js/app.js`, { headers: { 'Accept-Encoding': 'gzip' } });
    assert.equal(gzRes.headers.get('content-encoding'), 'gzip');
    await gzRes.arrayBuffer();
  } finally {
    await srv.close();
  }
});

test('Wallet add-money QR (min ₹500, mdaswifrezasarkar@oksbi), global UTR uniqueness, instant wallet pay & refund', async () => {
  const srv = await createTestServer();
  try {
    const user = srv.client();
    const admin = srv.client();

    const cfg = await user.req('/api/config');
    assert.equal(cfg.data.data.min_wallet_topup_inr, 500);
    assert.equal(cfg.data.data.upi_id, 'mdaswifrezasarkar@oksbi');

    await user.req('/api/auth/register', {
      method: 'POST',
      body: { name: 'Wallet User', email: 'wallet@test.local', phone: '9876543299', password: 'Password123!' },
    });
    await admin.req('/api/auth/login', {
      method: 'POST',
      body: { identifier: 'admin@test.local', password: 'StrongAdminPassword!123' },
    });

    // Reject below minimum ₹500 strictly server-side.
    const tooSmall = await user.req('/api/wallet/topups', { method: 'POST', body: { amount: 499 } });
    assert.equal(tooSmall.status, 422);

    // Create ₹500 top-up QR targeting mdaswifrezasarkar@oksbi.
    const topRes = await user.req('/api/wallet/topups', { method: 'POST', body: { amount: 500 } });
    assert.equal(topRes.status, 201);
    const topup = topRes.data.data.topup;
    const pay = topRes.data.data.payment;
    assert.equal(topup.amount_inr, 500);
    assert.ok(pay.upi_uri.includes('pa=mdaswifrezasarkar%40oksbi'));
    assert.ok(pay.upi_uri.includes('am=500.00'));
    assert.ok(pay.qr_data_url.startsWith('data:image/png;base64,'));

    // Submit UTR for wallet top-up.
    const utrRes = await user.req(`/api/wallet/topups/${topup.id}/utr`, {
      method: 'POST',
      body: { utr: '991122334455' },
    });
    assert.equal(utrRes.status, 200);

    // Before admin verifies top-up, wallet balance is 0 -> creating LL Exam order returns 402!
    const earlyOrd = await user.req('/api/orders', {
      method: 'POST',
      body: { application_id: '7788990011', dob: '15/08/1998', password: 'AB12CD', state: 'Uttar Pradesh' },
    });
    assert.equal(earlyOrd.status, 402);
    assert.equal(earlyOrd.data.data.wallet_balance_inr, 0);

    // Direct per-order UTR endpoint is disabled (409).
    const disabledUtr = await user.req('/api/orders/1/payment-utr', {
      method: 'POST',
      body: { utr: '991122334455' },
    });
    assert.equal(disabledUtr.status, 409);

    // Admin approves top-up -> wallet credited ₹500; double-approve blocked (409).
    const appr = await admin.req(`/api/admin/wallet-topups/${topup.id}/approve`, { method: 'POST' });
    assert.equal(appr.status, 200);
    assert.equal(appr.data.data.new_balance_inr, 500);
    const dupAppr = await admin.req(`/api/admin/wallet-topups/${topup.id}/approve`, { method: 'POST' });
    assert.equal(dupAppr.status, 409);

    // Creating LL Exam order now deducts ₹100 instantly from wallet & dispatches straight to PrimeAPI -> balance ₹400!
    const ordRes = await user.req('/api/orders', {
      method: 'POST',
      body: { application_id: '7788990011', dob: '15/08/1998', password: 'AB12CD', state: 'Uttar Pradesh' },
    });
    assert.equal(ordRes.status, 201);
    const orderId = ordRes.data.data.order.id;
    assert.equal(ordRes.data.data.payment, null);
    assert.equal(ordRes.data.data.wallet_balance_inr, 400);
    assert.equal(ordRes.data.data.order.order_status, 'PENDING');
    assert.equal(ordRes.data.data.order.payment_method, 'wallet');

    // Admin simulates REJECTED -> ₹100 MUST be auto-refunded immediately to wallet (balance ₹500), and manual double-refund blocked (409)!
    const simRej = await admin.req(`/api/admin/orders/${orderId}/simulate-status`, {
      method: 'POST',
      body: { status: 'REJECTED' },
    });
    assert.equal(simRej.status, 200);
    assert.equal(simRej.data.data.order.order_status, 'REJECTED');
    assert.equal(simRej.data.data.order.payment_status, 'REFUNDED');
    assert.equal(simRej.data.data.order.user_refunded, true);
    const dupRefund = await admin.req(`/api/admin/orders/${orderId}/mark-refunded`, { method: 'POST' });
    assert.equal(dupRefund.status, 409);

    const wSummary = await user.req('/api/wallet');
    assert.equal(wSummary.data.data.balance_inr, 500);
    assert.equal(wSummary.data.data.transactions.length, 3); // CREDIT_TOPUP, DEBIT_ORDER, CREDIT_REFUND
  } finally {
    await srv.close();
  }
});

test('Tiered rate limiting emits X-RateLimit-* headers and blocks bursts with HTTP 429 + Retry-After', async () => {
  const srv = await createTestServer({
    ENABLE_RATE_LIMIT_IN_TEST: '1',
    RATE_LIMIT_GLOBAL_MAX: '5',
    RATE_LIMIT_AUTH_MAX: '3',
    RATE_LIMIT_AUTH_IDENTIFIER_MAX: '3',
  });
  try {
    const c = srv.client();
    let hit429 = null;
    for (let i = 0; i < 6; i++) {
      const r = await c.req('/api/config');
      assert.ok(r.headers.get('x-ratelimit-limit'));
      if (r.status === 429) hit429 = r;
    }
    assert.ok(hit429, 'Expected global rate limit 429 on 6th request');
    assert.ok(Number(hit429.headers.get('retry-after')) >= 1);
    assert.equal(hit429.data.code, 429);
  } finally {
    await srv.close();
  }
});

test('Registration endpoint enforces dedicated 15-min IP rate limit (429 + Retry-After) and length limits', async () => {
  const srv = await createTestServer({
    ENABLE_RATE_LIMIT_IN_TEST: '1',
    RATE_LIMIT_GLOBAL_MAX: '50',
    RATE_LIMIT_AUTH_MAX: '50',
    RATE_LIMIT_REGISTER_MAX: '2',
  });
  try {
    const c = srv.client();
    const overLen = await c.req('/api/auth/register', {
      method: 'POST',
      body: { name: 'X'.repeat(90), email: 'a@test.local', phone: '9876500010', password: 'Password123!' },
    });
    assert.equal(overLen.status, 422);

    const r1 = await c.req('/api/auth/register', {
      method: 'POST',
      body: { name: 'Reg One', email: 'reg1@test.local', phone: '9876500011', state: 'Delhi', city: 'New Delhi', password: 'Password123!', confirm_password: 'Password123!' },
    });
    assert.equal(r1.status, 201);

    const r2 = await c.req('/api/auth/register', {
      method: 'POST',
      body: { name: 'Reg Two', email: 'reg2@test.local', phone: '9876500012', state: 'Bihar', city: 'Patna', password: 'Password123!', confirm_password: 'Password123!' },
    });
    assert.equal(r2.status, 429);
    assert.ok(Number(r2.headers.get('retry-after')) >= 1);
  } finally {
    await srv.close();
  }
});

test('PayFlow UPI Gateway adapter creates orders and signed HMAC-SHA256 webhooks credit wallet idempotently', async () => {
  const http = require('node:http');
  const crypto = require('node:crypto');

  // Spin up a minimal mock PayFlow Merchant API server matching pawan941394/payflow-upi-payment-gateway contract.
  let createdCount = 0;
  let capturedAuthHeaders = null;
  const mockPayflow = http.createServer((req, res) => {
    if (req.method === 'POST' && req.url === '/api/v1/orders') {
      capturedAuthHeaders = {
        key: req.headers['x-api-key'],
        secret: req.headers['x-api-secret'],
      };
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        createdCount += 1;
        const parsed = JSON.parse(body);
        const orderNo = `PFMOCK${createdCount}`;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            order_no: orderNo,
            status: 'pending',
            pay_url: `/pay/${orderNo}`,
            upi_intent: `upi://pay?pa=mdaswifrezasarkar@oksbi&am=${Number(parsed.amount).toFixed(2)}&tn=${orderNo}&cu=INR`,
            expires_at: new Date(Date.now() + 900000).toISOString(),
          })
        );
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((r) => mockPayflow.listen(0, '127.0.0.1', r));
  const pfPort = mockPayflow.address().port;

  const webhookSecret = 'whsec_integration_test_999';
  const srv = await createTestServer({
    PAYMENT_GATEWAY: 'payflow',
    PAYFLOW_BASE_URL: `http://127.0.0.1:${pfPort}`,
    PAYFLOW_API_KEY: 'pk_test_demo',
    PAYFLOW_API_SECRET: 'sk_test_demo',
    PAYFLOW_WEBHOOK_SECRET: webhookSecret,
  });

  try {
    const user = srv.client();
    const cfg = await user.req('/api/config');
    assert.equal(cfg.data.data.payment_gateway, 'payflow');

    await user.req('/api/auth/register', {
      method: 'POST',
      body: { name: 'PF User', email: 'pf@test.local', phone: '9876543288', password: 'Password123!' },
    });

    const topRes = await user.req('/api/wallet/topups', { method: 'POST', body: { amount: 600 } });
    assert.equal(topRes.status, 201);
    assert.equal(capturedAuthHeaders.key, 'pk_test_demo');
    assert.equal(capturedAuthHeaders.secret, 'sk_test_demo');
    assert.equal(topRes.data.data.payment.provider, 'payflow');
    assert.equal(topRes.data.data.payment.gateway_order_no, 'PFMOCK1');
    assert.equal(topRes.data.data.payment.pay_url, `http://127.0.0.1:${pfPort}/pay/PFMOCK1`);

    function postWebhook(payloadObj, secret) {
      const raw = JSON.stringify(payloadObj);
      const sig = crypto.createHmac('sha256', secret).update(raw).digest('hex');
      return fetch(`${srv.baseUrl}/api/webhooks/payflow`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Webhook-Signature': sig },
        body: raw,
      });
    }

    // Invalid signature -> 401
    const badSig = await postWebhook({ event: 'order.paid', order: { order_no: 'PFMOCK1', amount: '600.00', utr: '411122223333' } }, 'wrong');
    assert.equal(badSig.status, 401);

    // Underpayment -> 400
    const under = await postWebhook({ event: 'order.paid', order: { order_no: 'PFMOCK1', amount: '100.00', utr: '411122223333' } }, webhookSecret);
    assert.equal(under.status, 400);

    // Valid paid webhook credits wallet ₹600!
    const paid = await postWebhook({ event: 'order.paid', order: { order_no: 'PFMOCK1', amount: '600.00', utr: '411122223333' } }, webhookSecret);
    assert.equal(paid.status, 200);
    assert.equal((await user.req('/api/wallet')).data.data.balance_inr, 600);

    // Duplicate delivery is idempotent -> balance stays ₹600 (never double-credited)!
    const dup = await postWebhook({ event: 'order.paid', order: { order_no: 'PFMOCK1', amount: '600.00', utr: '411122223333' } }, webhookSecret);
    assert.equal(dup.status, 200);
    assert.equal((await dup.json()).duplicate, true);
    assert.equal((await user.req('/api/wallet')).data.data.balance_inr, 600);
  } finally {
    await srv.close();
    await new Promise((r) => mockPayflow.close(r));
  }
});
