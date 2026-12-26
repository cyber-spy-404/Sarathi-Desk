'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const { createTestServer } = require('./helpers');

test('Whitebox/Blackbox Payment Security: Mass Assignment, Fake Payment, Rounding Bypass, Unpaid Refund Block, Race Conditions', async () => {
  const srv = await createTestServer();
  try {
    const userA = srv.client();
    const userB = srv.client();
    const admin = srv.client();

    // 1. Mass assignment attempt on register (role=admin, wallet=99999)
    const regA = await userA.req('/api/auth/register', {
      method: 'POST',
      body: {
        name: 'Attacker A',
        email: 'attacker@test.local',
        phone: '9123456789',
        password: 'Password123!',
        role: 'admin',
        wallet_balance_inr: 99999,
        is_active: 1,
      },
    });
    assert.equal(regA.status, 201);
    assert.equal(regA.data.data.user.role, 'user');
    assert.equal(regA.data.data.user.wallet_balance_inr, 0);

    await userB.req('/api/auth/register', {
      method: 'POST',
      body: {
        name: 'Victim B',
        email: 'victim@test.local',
        phone: '9123456780',
        password: 'Password123!',
      },
    });
    await admin.req('/api/auth/login', {
      method: 'POST',
      body: { identifier: 'admin@test.local', password: 'StrongAdminPassword!123' },
    });

    // 2. Unfunded order creation blocked with 402 (wallet balance 0) & direct per-order QR/UTR disabled (409)
    const unfundedOrd = await userA.req('/api/orders', {
      method: 'POST',
      body: {
        application_id: '4455667788',
        dob: '15/08/1998',
        password: 'AB12CD',
        state: 'Delhi',
        price_charged_inr: 0,
        payment_status: 'VERIFIED',
        order_status: 'COMPLETED',
        utr: '888877776666',
        user_id: 2,
      },
    });
    assert.equal(unfundedOrd.status, 402);
    assert.equal((await userA.req('/api/orders')).data.data.orders.length, 0);
    assert.equal((await userA.req('/api/orders/1/payment-qr')).status, 409);
    assert.equal((await userA.req('/api/orders/1/payment-utr', { method: 'POST', body: { utr: '612345678901' } })).status, 409);

    // 3. Top-up rounding bypass & invalid types strictly rejected (422)
    for (const badAmt of [499.999, 499.996, 499.99, '1e3', -500, 0, true, null, '500abc']) {
      const r = await userA.req('/api/wallet/topups', { method: 'POST', body: { amount: badAmt } });
      assert.equal(r.status, 422, `Expected 422 for tampered amount ${JSON.stringify(badAmt)}`);
    }

    // 4. Create ₹500 top-up: repeated-char fake UTRs rejected (422) & fake status injection ignored
    const topupRes = await userA.req('/api/wallet/topups', { method: 'POST', body: { amount: 500 } });
    const topupId = topupRes.data.data.topup.id;
    for (const badUtr of ['000000000000', '111111111111', 'AAAAAAAAAAAA']) {
      const r = await userA.req(`/api/wallet/topups/${topupId}/utr`, {
        method: 'POST',
        body: { utr: badUtr },
      });
      assert.equal(r.status, 422, `Expected 422 for fake UTR ${badUtr}`);
    }
    const utrOk = await userA.req(`/api/wallet/topups/${topupId}/utr`, {
      method: 'POST',
      body: {
        utr: '723456789012',
        payment_status: 'VERIFIED',
        status: 'VERIFIED',
      },
    });
    assert.equal(utrOk.status, 200);
    assert.equal(utrOk.data.data.topup.payment_status, 'SUBMITTED');
    assert.equal((await userA.req('/api/wallet')).data.data.balance_inr, 0);

    // 5. Concurrent double-approve race on a single ₹500 top-up credits EXACTLY once!
    const [a1, a2] = await Promise.all([
      admin.req(`/api/admin/wallet-topups/${topupId}/approve`, { method: 'POST' }),
      admin.req(`/api/admin/wallet-topups/${topupId}/approve`, { method: 'POST' }),
    ]);
    const approveStatuses = [a1.status, a2.status].sort();
    assert.deepEqual(approveStatuses, [200, 409]);
    assert.equal((await userA.req('/api/wallet')).data.data.balance_inr, 500);

    // 6. Mass assignment on funded order creation (price=0, payment_status, order_status, utr, user_id ignored -> ₹100 deducted)
    const fakeOrd = await userA.req('/api/orders', {
      method: 'POST',
      body: {
        application_id: '4455667788',
        dob: '15/08/1998',
        password: 'AB12CD',
        state: 'Delhi',
        price_charged_inr: 0,
        payment_status: 'UNPAID',
        order_status: 'COMPLETED',
        utr: '888877776666',
        user_id: 2,
      },
    });
    assert.equal(fakeOrd.status, 201);
    const ord = fakeOrd.data.data.order;
    assert.equal(ord.price_charged_inr, 100);
    assert.equal(ord.payment_method, 'wallet');
    assert.equal(ord.payment_status, 'VERIFIED');
    assert.equal(ord.order_status, 'PENDING');
    assert.equal(ord.utr, null);
    assert.equal(ord.user_id, regA.data.data.user.id);
    assert.equal((await userA.req('/api/wallet')).data.data.balance_inr, 400);

    // 7. CRITICAL regression test: cannot refund/credit wallet on non-rejected active order!
    const refundPending = await admin.req(`/api/admin/orders/${ord.id}/mark-refunded`, {
      method: 'POST',
      body: { credit_wallet: true },
    });
    assert.equal(refundPending.status, 409);
    assert.equal((await userA.req('/api/wallet')).data.data.balance_inr, 400);
    assert.equal((await userB.req('/api/wallet')).data.data.balance_inr, 0);

    // 8. Concurrent double-order race on SAME application_id deducts EXACTLY ₹100 once!
    const [p1, p2] = await Promise.all([
      userA.req('/api/orders', {
        method: 'POST',
        body: { application_id: '6677889911', dob: '11/11/1997', password: 'KL34MN', state: 'Delhi' },
      }),
      userA.req('/api/orders', {
        method: 'POST',
        body: { application_id: '6677889911', dob: '11/11/1997', password: 'KL34MN', state: 'Delhi' },
      }),
    ]);
    const payStatuses = [p1.status, p2.status].sort();
    assert.deepEqual(payStatuses, [201, 409]);
    const ord2Id = (p1.status === 201 ? p1 : p2).data.data.order.id;
    assert.equal((await userA.req('/api/wallet')).data.data.balance_inr, 300);

    // 9. Cross-user IDOR, RBAC privilege escalation & strict Admin Panel asset gating blocked
    assert.equal((await userB.req(`/api/orders/${ord2Id}/pay-wallet`, { method: 'POST' })).status, 404);
    assert.equal((await userB.req(`/api/wallet/topups/${topupId}/payment-qr`)).status, 404);
    assert.equal((await userA.req(`/api/admin/wallet-topups/${topupId}/approve`, { method: 'POST' })).status, 403);
    assert.equal((await userA.req(`/api/admin/orders/${ord.id}/approve-payment`, { method: 'POST' })).status, 403);
    assert.equal((await userA.req('/api/admin/settings', { method: 'PATCH', body: { ll_exam_price_inr: 0 } })).status, 403);
    assert.equal((await userA.req('/api/admin/audit-logs')).status, 403);

    // Regular user CANNOT access /admin (any casing/subpath/encoding), /js/admin*.js, /private_views/*, or /api/admin*
    const anon = srv.client();
    const publicHome = await anon.req('/');
    assert.equal(publicHome.status, 200);
    assert.equal(publicHome.rawBuffer.toString('utf8').includes('Admin Console'), false);
    assert.equal(publicHome.rawBuffer.toString('utf8').includes('adminNavLink'), false);

    const anonAdminPage = await anon.req('/admin');
    assert.equal(anonAdminPage.status, 200);
    assert.equal(anonAdminPage.rawBuffer.toString('utf8').includes('Payment Queue'), false);
    assert.equal(anonAdminPage.rawBuffer.toString('utf8').includes('/js/admin.js'), false);
    assert.equal((await anon.req('/js/admin.js')).status, 403);
    assert.equal((await anon.req('/js/ADMIN.JS')).status, 403);

    const blockedUserPaths = [
      '/admin',
      '/admin/',
      '/admin.html',
      '/ADMIN',
      '/ADMIN.HTML',
      '/%61dmin',
      '/admin%2ehtml',
      '/admin/users',
      '/admin/settings',
      '/js/admin.js',
      '/js/ADMIN.JS',
      '/js/admin-login.js',
      '/private_views/admin.html',
      '/private_views/admin.js',
    ];
    for (const p of blockedUserPaths) {
      const r = await userA.req(p);
      assert.ok(r.status === 403 || r.status === 404, `Expected 403/404 for user on ${p}, got ${r.status}`);
      if ((p.startsWith('/admin') && !p.includes('%')) || p.startsWith('/ADMIN') || p.startsWith('/js/admin')) {
        assert.equal(r.status, 403, `Expected strict 403 for user on ${p}, got ${r.status}`);
      }
      const text = r.rawBuffer ? r.rawBuffer.toString('utf8') : JSON.stringify(r.data);
      assert.equal(text.includes('Payment Queue'), false);
      assert.equal(text.includes('PRIMEAPI_API_KEY'), false);
    }

    const blockedAdminApis = [
      ['GET', '/api/admin/overview'],
      ['GET', '/api/admin/orders'],
      ['GET', '/api/admin/wallet-topups'],
      ['GET', '/api/admin/password-resets'],
      ['GET', '/api/admin/settings'],
      ['GET', '/api/admin/users'],
      ['GET', '/api/admin/services'],
      ['POST', '/api/admin/services/sync'],
      ['GET', '/api/admin/services/sync-logs'],
      ['GET', '/api/admin/service-orders'],
      ['GET', '/api/admin/audit-logs'],
    ];
    for (const [method, urlPath] of blockedAdminApis) {
      assert.equal((await userA.req(urlPath, { method })).status, 403, `Expected 403 for user on ${method} ${urlPath}`);
      assert.equal((await anon.req(urlPath, { method })).status, 401, `Expected 401 for anon on ${method} ${urlPath}`);
    }

    const nonAdminLogin = await anon.req('/api/admin-auth/login', {
      method: 'POST',
      body: { identifier: 'attacker@test.local', password: 'Password123!' },
    });
    assert.equal(nonAdminLogin.status, 403);
    assert.equal(nonAdminLogin.headers.get('set-cookie'), null);

    // Admin CAN access /admin and /js/admin.js after signing in
    assert.equal((await admin.req('/admin')).status, 200);
    assert.equal((await admin.req('/js/admin.js')).status, 200);

    // 10. Strict positive-int ID checks reject Burp tampering ("1abc", "1 OR 1=1", "-1", "0")
    for (const badId of ['1abc', '1 OR 1=1', '-1', '0']) {
      assert.equal((await userA.req(`/api/orders/${encodeURIComponent(badId)}`)).status, 400);
      assert.equal((await userA.req(`/api/wallet/topups/${encodeURIComponent(badId)}/payment-qr`)).status, 400);
    }
  } finally {
    await srv.close();
  }
});

test('Burp Suite Interceptor / Proxy Smuggling Headers & PayFlow Webhook Tampering Defenses', async () => {
  const secret = 'whsec_burp_test_777';
  const mockPf = http.createServer((req, res) => {
    if (req.method === 'POST' && req.url === '/api/v1/orders') {
      let b = '';
      req.on('data', (c) => (b += c));
      req.on('end', () => {
        const j = JSON.parse(b);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            order_no: 'PFBURP1',
            status: 'pending',
            pay_url: '/pay/PFBURP1',
            upi_intent: `upi://pay?pa=mdaswifrezasarkar@oksbi&am=${Number(j.amount).toFixed(2)}&tn=PFBURP1&cu=INR`,
          })
        );
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((r) => mockPf.listen(0, '127.0.0.1', r));
  const srv = await createTestServer({
    PAYMENT_GATEWAY: 'payflow',
    PAYFLOW_BASE_URL: `http://127.0.0.1:${mockPf.address().port}`,
    PAYFLOW_API_KEY: 'pk_test',
    PAYFLOW_API_SECRET: 'sk_test',
    PAYFLOW_WEBHOOK_SECRET: secret,
  });

  try {
    const user = srv.client();
    await user.req('/api/auth/register', {
      method: 'POST',
      body: { name: 'Proxy Tester', email: 'proxy@test.local', phone: '9001122334', password: 'Password123!' },
    });

    // Blocked override / smuggling headers
    const overrideHeaders = [
      { 'X-HTTP-Method-Override': 'DELETE' },
      { 'X-Method-Override': 'PUT' },
      { 'X-Original-URL': '/api/admin/overview' },
      { 'X-Rewrite-URL': '/api/admin/overview' },
      { 'X-Forwarded-Host': 'evil.example.com' },
      { 'X-Original-Host': 'evil.example.com' },
    ];
    for (const hdr of overrideHeaders) {
      const r = await user.req('/api/config', { headers: hdr });
      assert.equal(r.status, 400, `Expected 400 for header ${JSON.stringify(hdr)}`);
    }

    // TRACE method blocked (405)
    const traceStatus = await new Promise((resolve, reject) => {
      const u = new URL(srv.baseUrl + '/api/config');
      const req = http.request({ hostname: u.hostname, port: u.port, path: u.pathname, method: 'TRACE' }, (res) => {
        res.resume();
        resolve(res.statusCode);
      });
      req.on('error', reject);
      req.end();
    });
    assert.equal(traceStatus, 405);

    // Spoofed privilege headers strictly stripped/ignored
    const spoofed = await user.req('/api/admin/overview', {
      headers: {
        'X-Admin': 'true',
        'X-Role': 'admin',
        'X-Payment-Verified': 'true',
        'X-User-Id': '1',
      },
    });
    assert.equal(spoofed.status, 403);

    // PayFlow webhook attacks (missing sig, body swap, wrong currency, status mismatch, 1 paisa short)
    await user.req('/api/wallet/topups', { method: 'POST', body: { amount: 500 } });

    async function sendWh(obj, sigOverride = null, rawOverride = null) {
      const raw = rawOverride || JSON.stringify(obj);
      const sig =
        sigOverride !== null
          ? sigOverride
          : crypto.createHmac('sha256', secret).update(raw).digest('hex');
      return fetch(`${srv.baseUrl}/api/webhooks/payflow`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Webhook-Signature': sig },
        body: raw,
      });
    }

    // Missing sig
    assert.equal((await sendWh({ event: 'order.paid', order: { order_no: 'PFBURP1', amount: '500.00' } }, '')).status, 401);
    // Body mutated after signing
    const origRaw = JSON.stringify({ event: 'order.paid', order: { order_no: 'PFBURP1', amount: '10.00' } });
    const origSig = crypto.createHmac('sha256', secret).update(origRaw).digest('hex');
    const mutatedRaw = origRaw.replace('10.00', '500.00');
    assert.equal((await sendWh(null, origSig, mutatedRaw)).status, 401);
    // Wrong currency
    assert.equal((await sendWh({ event: 'order.paid', order: { order_no: 'PFBURP1', amount: '500.00', currency: 'USD', status: 'paid' } })).status, 400);
    // Event/status mismatch
    assert.equal((await sendWh({ event: 'order.paid', order: { order_no: 'PFBURP1', amount: '500.00', currency: 'INR', status: 'pending' } })).status, 400);
    // 1 paisa short
    assert.equal((await sendWh({ event: 'order.paid', order: { order_no: 'PFBURP1', amount: '499.99', currency: 'INR', status: 'paid' } })).status, 400);

    // Confirm wallet is STILL strictly ₹0.00 after every single attack!
    assert.equal((await user.req('/api/wallet')).data.data.balance_inr, 0);
  } finally {
    await srv.close();
    await new Promise((r) => mockPf.close(r));
  }
});

test('OWASP A01/A04: Legacy unpaid AWAITING_PAYMENT order cannot block or leak order_code to another user (nor double-bill on pay-wallet)', async () => {
  const srv = await createTestServer();
  try {
    const userA = srv.client();
    const userB = srv.client();
    const admin = srv.client();

    await userA.req('/api/auth/register', {
      method: 'POST',
      body: { name: 'User A', email: 'dupa@test.local', phone: '9844400001', password: 'Password123!' },
    });
    await userB.req('/api/auth/register', {
      method: 'POST',
      body: { name: 'User B', email: 'dupb@test.local', phone: '9844400002', password: 'Password123!' },
    });
    const uidA = (await userA.req('/api/auth/me')).data.data.user.id;
    const uidB = (await userB.req('/api/auth/me')).data.data.user.id;
    await admin.req('/api/auth/login', {
      method: 'POST',
      body: { identifier: 'admin@test.local', password: 'StrongAdminPassword!123' },
    });
    await admin.req(`/api/admin/users/${uidA}/wallet-adjust`, { method: 'POST', body: { type: 'credit', amount: 500, note: 'Fund A' } });
    await admin.req(`/api/admin/users/${uidB}/wallet-adjust`, { method: 'POST', body: { type: 'credit', amount: 500, note: 'Fund B' } });

    // Seed legacy unpaid AWAITING_PAYMENT order for User B on app 5771733726
    const now = new Date().toISOString();
    const { encryptText } = require('../src/crypto');
    const leg = srv.db
      .prepare(
        `INSERT INTO orders
         (order_code, user_id, application_id, dob, ll_password_enc, state, price_charged_inr,
          payment_method, payment_status, order_status, created_at, updated_at)
         VALUES ('LLLEGACYSECRET', ?, '5771733726', '15/09/1999', ?, 'Uttar Pradesh', 100, 'upi_qr', 'UNPAID', 'AWAITING_PAYMENT', ?, ?)`
      )
      .run(uidB, encryptText('7A7J6N', srv.config.dataEncryptionKey), now, now);

    // User A submits same application -> MUST succeed (201) and deduct ₹100 from User A wallet!
    const ordA = await userA.req('/api/orders', {
      method: 'POST',
      body: { application_id: '5771733726', dob: '15/09/1999', password: '7A7J6N', state: 'Uttar Pradesh' },
    });
    assert.equal(ordA.status, 201);
    assert.equal(ordA.data.data.wallet_balance_inr, 400);
    const codeA = ordA.data.data.order.order_code;

    // User B tries to submit another order on 5771733726 -> 409 WITHOUT leaking User A's order_code!
    const dupB = await userB.req('/api/orders', {
      method: 'POST',
      body: { application_id: '5771733726', dob: '15/09/1999', password: '7A7J6N', state: 'Uttar Pradesh' },
    });
    assert.equal(dupB.status, 409);
    assert.equal(dupB.data.error.includes(codeA), false);

    // User B tries to pay legacy AWAITING_PAYMENT order on 5771733726 -> 409 (no double-bill, wallet stays ₹500, no code leak)!
    const payLegB = await userB.req(`/api/orders/${leg.lastInsertRowid}/pay-wallet`, { method: 'POST' });
    assert.equal(payLegB.status, 409);
    assert.equal(payLegB.data.error.includes(codeA), false);
    assert.equal((await userB.req('/api/wallet')).data.data.balance_inr, 500);

    // User A retrying own active application -> 409 and DOES include own order_code
    const dupA = await userA.req('/api/orders', {
      method: 'POST',
      body: { application_id: '5771733726', dob: '15/09/1999', password: '7A7J6N', state: 'Uttar Pradesh' },
    });
    assert.equal(dupA.status, 409);
    assert.equal(dupA.data.error.includes(codeA), true);
  } finally {
    await srv.close();
  }
});
