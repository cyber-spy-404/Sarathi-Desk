'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const { createConfig } = require('../src/config');
const { sanitizePayflowPayUrl, createPayflowClient } = require('../src/payflow');
const { createTestServer } = require('./helpers');

function signBody(raw, secret, ts = null) {
  const sig = crypto.createHmac('sha256', secret).update(raw).digest('hex');
  const headers = { 'Content-Type': 'application/json', 'X-Webhook-Signature': sig };
  if (ts !== null) headers['X-Webhook-Timestamp'] = String(ts);
  return headers;
}

test('PayFlow fail-closed production config rejects missing/weak secrets and plaintext remote URLs', () => {
  const baseProd = {
    NODE_ENV: 'production',
    APP_SECRET: crypto.randomBytes(32).toString('hex'),
    QR_SIGNING_SECRET: crypto.randomBytes(32).toString('hex'),
    DATA_ENCRYPTION_KEY: crypto.randomBytes(32).toString('hex'),
    APP_BASE_URL: 'https://portal.example.com',
    PAYMENT_GATEWAY: 'payflow',
    PAYFLOW_BASE_URL: 'https://pay.example.com',
    PAYFLOW_API_KEY: 'pk_live_123456',
    PAYFLOW_API_SECRET: 'sk_live_123456',
    PAYFLOW_WEBHOOK_SECRET: 'whsec_strong_random_secret_value_0123456789',
  };

  // Valid hardened prod config passes cleanly
  const okCfg = createConfig(baseProd);
  assert.equal(okCfg.paymentGateway, 'payflow');
  assert.equal(okCfg.payflowVerifyOrderOnWebhook, true);

  // Missing API key/secret/webhook secret fail closed (NO silent fallback to builtin!)
  assert.throws(() => createConfig({ ...baseProd, PAYFLOW_API_KEY: '' }), /PAYFLOW_/i);
  assert.throws(() => createConfig({ ...baseProd, PAYFLOW_API_SECRET: '' }), /PAYFLOW_/i);
  assert.throws(() => createConfig({ ...baseProd, PAYFLOW_WEBHOOK_SECRET: '' }), /PAYFLOW_/i);
  assert.throws(() => createConfig({ ...baseProd, PAYFLOW_WEBHOOK_SECRET: 'too_short' }), /24/);

  // Non-loopback plaintext HTTP rejected in production
  assert.throws(
    () => createConfig({ ...baseProd, PAYFLOW_BASE_URL: 'http://pay.example.com' }),
    /https/i
  );

  // Loopback HTTP allowed (same-host reverse-proxied PayFlow)
  const localCfg = createConfig({ ...baseProd, PAYFLOW_BASE_URL: 'http://127.0.0.1:8001' });
  assert.equal(localCfg.paymentGateway, 'payflow');
});

test('PayFlow URL sanitizer and redirect blocker stop cross-origin phishing & credential leak', async () => {
  const base = 'https://pay.example.com';
  assert.equal(sanitizePayflowPayUrl('/pay/PF100', base), 'https://pay.example.com/pay/PF100');
  assert.equal(sanitizePayflowPayUrl('https://pay.example.com/pay/PF100', base), 'https://pay.example.com/pay/PF100');
  assert.equal(sanitizePayflowPayUrl('https://evil.example.com/pay/PF100', base), null);
  assert.equal(sanitizePayflowPayUrl('//evil.example.com/pay/PF100', base), null);
  assert.equal(sanitizePayflowPayUrl('javascript:alert(1)', base), null);
  assert.equal(sanitizePayflowPayUrl('data:text/html,<script>1</script>', base), null);
  assert.equal(sanitizePayflowPayUrl('http://pay.example.com/pay/PF100', base), null);

  // Mock server attempts a 302 redirect carrying credentials to evil target
  let evilHit = false;
  const evilSrv = http.createServer((_req, res) => {
    evilHit = true;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ order_no: 'EVIL123' }));
  });
  const redirectSrv = http.createServer((_req, res) => {
    res.writeHead(302, { Location: `http://127.0.0.1:${evilSrv.address().port}/steal` });
    res.end();
  });
  await new Promise((r) => evilSrv.listen(0, '127.0.0.1', r));
  await new Promise((r) => redirectSrv.listen(0, '127.0.0.1', r));

  try {
    const client = createPayflowClient({
      paymentGateway: 'payflow',
      payflowBaseUrl: `http://127.0.0.1:${redirectSrv.address().port}`,
      payflowApiKey: 'pk_secret',
      payflowApiSecret: 'sk_secret',
      payflowTimeoutMs: 5000,
    });
    const r = await client.createOrder({ amountInr: 500, note: 'test', customerName: 'User' });
    assert.equal(r.ok, false);
    assert.equal(evilHit, false, 'Credentials must NEVER follow 3xx redirects');
  } finally {
    await new Promise((r) => evilSrv.close(r));
    await new Promise((r) => redirectSrv.close(r));
  }
});

test('PayFlow hardened webhook: truth pull, exact amount, replay timestamp, duplicate UTR hold, rate limit, and user recheck IDOR', async () => {
  const secret = 'whsec_ultra_hardened_secret_value_999999';
  const orderState = new Map();
  let seq = 0;

  const mockPf = http.createServer((req, res) => {
    if (req.method === 'POST' && req.url === '/api/v1/orders') {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        seq += 1;
        const j = JSON.parse(body);
        const orderNo = `PFSEC${seq}`;
        orderState.set(orderNo, {
          order_no: orderNo,
          status: 'pending',
          amount: Number(j.amount).toFixed(2),
          currency: 'INR',
          utr: null,
        });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            order_no: orderNo,
            status: 'pending',
            pay_url: `/pay/${orderNo}`,
            upi_intent: `upi://pay?pa=mdaswifrezasarkar@oksbi&am=${Number(j.amount).toFixed(2)}&tn=${orderNo}&cu=INR`,
            expires_at: new Date(Date.now() + 900000).toISOString(),
          })
        );
      });
      return;
    }

    const getMatch = req.url.match(/^\/api\/v1\/orders\/([A-Za-z0-9_-]+)$/);
    if (req.method === 'GET' && getMatch && orderState.has(getMatch[1])) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(orderState.get(getMatch[1])));
      return;
    }

    const recheckMatch = req.url.match(/^\/api\/v1\/orders\/([A-Za-z0-9_-]+)\/recheck$/);
    if (req.method === 'POST' && recheckMatch && orderState.has(recheckMatch[1])) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(orderState.get(recheckMatch[1])));
      return;
    }

    res.writeHead(404);
    res.end();
  });
  await new Promise((r) => mockPf.listen(0, '127.0.0.1', r));

  const srv = await createTestServer({
    ENABLE_RATE_LIMIT_IN_TEST: '1',
    RATE_LIMIT_GLOBAL_MAX: '500',
    RATE_LIMIT_AUTH_MAX: '100',
    RATE_LIMIT_AUTH_IDENTIFIER_MAX: '100',
    RATE_LIMIT_WRITE_MAX: '100',
    RATE_LIMIT_WEBHOOK_MAX: '25',
    PAYMENT_GATEWAY: 'payflow',
    PAYFLOW_BASE_URL: `http://127.0.0.1:${mockPf.address().port}`,
    PAYFLOW_API_KEY: 'pk_sec_test',
    PAYFLOW_API_SECRET: 'sk_sec_test',
    PAYFLOW_WEBHOOK_SECRET: secret,
    PAYFLOW_VERIFY_ORDER_ON_WEBHOOK: '1',
  });

  try {
    const userA = srv.client();
    const userB = srv.client();
    await userA.req('/api/auth/register', {
      method: 'POST',
      body: { name: 'Sec User A', email: 'seca@test.local', phone: '9888811111', password: 'Password123!' },
    });
    await userB.req('/api/auth/register', {
      method: 'POST',
      body: { name: 'Sec User B', email: 'secb@test.local', phone: '9888822222', password: 'Password123!' },
    });

    // Create Top-up #1 (PFSEC1, ₹500)
    const t1 = await userA.req('/api/wallet/topups', { method: 'POST', body: { amount: 500 } });
    assert.equal(t1.status, 201);
    const t1Id = t1.data.data.topup.id;

    // Create Top-up #2 (PFSEC2, ₹500) for duplicate-UTR & recheck tests
    const t2 = await userA.req('/api/wallet/topups', { method: 'POST', body: { amount: 500 } });
    assert.equal(t2.status, 201);
    const t2Id = t2.data.data.topup.id;

    // 1. Non-JSON Content-Type rejected
    const badCt = await fetch(`${srv.baseUrl}/api/webhooks/payflow`, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain', 'X-Webhook-Signature': '0'.repeat(64) },
      body: 'not-json',
    });
    assert.ok(badCt.status === 400 || badCt.status === 415);

    // 2. Stale replay timestamp (> 5 min old) rejected (401)
    const staleRaw = JSON.stringify({ event: 'order.paid', order: { order_no: 'PFSEC1', amount: '500.00', currency: 'INR', status: 'paid' } });
    const staleRes = await fetch(`${srv.baseUrl}/api/webhooks/payflow`, {
      method: 'POST',
      headers: signBody(staleRaw, secret, Math.floor(Date.now() / 1000) - 600),
      body: staleRaw,
    });
    assert.equal(staleRes.status, 401);

    // 3. Overpayment (500.01 != 500.00) rejected (400)
    const overRaw = JSON.stringify({ event: 'order.paid', order: { order_no: 'PFSEC1', amount: '500.01', currency: 'INR', status: 'paid' } });
    const overRes = await fetch(`${srv.baseUrl}/api/webhooks/payflow`, {
      method: 'POST',
      headers: signBody(overRaw, secret),
      body: overRaw,
    });
    assert.equal(overRes.status, 400);

    // 4. Forged order.paid WITH valid HMAC signature BLOCKED (409) because truth pull sees status='pending'!
    const forgedRaw = JSON.stringify({ event: 'order.paid', order: { order_no: 'PFSEC1', amount: '500.00', currency: 'INR', status: 'paid', utr: '499988887777' } });
    const forgedRes = await fetch(`${srv.baseUrl}/api/webhooks/payflow`, {
      method: 'POST',
      headers: signBody(forgedRaw, secret),
      body: forgedRaw,
    });
    assert.equal(forgedRes.status, 409);
    assert.equal((await userA.req('/api/wallet')).data.data.balance_inr, 0);

    // 5. Real paid confirmation on PayFlow allows webhook credit!
    orderState.get('PFSEC1').status = 'paid';
    orderState.get('PFSEC1').utr = '499988887777';
    const realRaw = JSON.stringify({ event: 'order.paid', order: { order_no: 'PFSEC1', amount: '500.00', currency: 'INR', status: 'paid', utr: '499988887777' } });
    const realRes = await fetch(`${srv.baseUrl}/api/webhooks/payflow`, {
      method: 'POST',
      headers: signBody(realRaw, secret),
      body: realRaw,
    });
    assert.equal(realRes.status, 200);
    assert.equal((await userA.req('/api/wallet')).data.data.balance_inr, 500);

    // 6. Exact replay of already-handled event hits webhook_events dedup (duplicate: true)
    const replayRes = await fetch(`${srv.baseUrl}/api/webhooks/payflow`, {
      method: 'POST',
      headers: signBody(realRaw, secret),
      body: realRaw,
    });
    assert.equal(replayRes.status, 200);
    assert.equal((await replayRes.json()).duplicate, true);
    assert.equal((await userA.req('/api/wallet')).data.data.balance_inr, 500);

    // 7. Duplicate UTR collision on Top-up #2 HELD (409) instead of auto-credited!
    orderState.get('PFSEC2').status = 'paid';
    orderState.get('PFSEC2').utr = '499988887777'; // same UTR as PFSEC1!
    const dupUtrRaw = JSON.stringify({ event: 'order.paid', order: { order_no: 'PFSEC2', amount: '500.00', currency: 'INR', status: 'paid', utr: '499988887777' } });
    const dupUtrRes = await fetch(`${srv.baseUrl}/api/webhooks/payflow`, {
      method: 'POST',
      headers: signBody(dupUtrRaw, secret),
      body: dupUtrRaw,
    });
    assert.equal(dupUtrRes.status, 409);
    assert.equal((await userA.req('/api/wallet')).data.data.balance_inr, 500);

    // 8. Authenticated user recheck (IDOR: User B gets 404; missing CSRF gets 403; User A gets ₹1000 when UTR is unique!)
    assert.equal((await userB.req(`/api/wallet/topups/${t2Id}/recheck`, { method: 'POST' })).status, 404);
    assert.equal((await userA.req(`/api/wallet/topups/${t2Id}/recheck`, { method: 'POST', skipCsrf: true })).status, 403);
    orderState.get('PFSEC2').utr = '499988887778';
    const recheckOk = await userA.req(`/api/wallet/topups/${t2Id}/recheck`, { method: 'POST' });
    assert.equal(recheckOk.status, 200);
    assert.equal(recheckOk.data.data.credited, true);
    assert.equal((await userA.req('/api/wallet')).data.data.balance_inr, 1000);
    assert.equal(t1Id !== t2Id, true);

    // 9. Webhook rate limit blocks invalid-signature flood with 429 + Retry-After
    let got429 = false;
    for (let i = 0; i < 30; i++) {
      const flood = await fetch(`${srv.baseUrl}/api/webhooks/payflow`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Webhook-Signature': 'deadbeef'.repeat(8) },
        body: '{}',
      });
      if (flood.status === 429) {
        assert.ok(Number(flood.headers.get('retry-after')) >= 1);
        got429 = true;
        break;
      }
    }
    assert.equal(got429, true, 'Expected webhook flood to hit HTTP 429');
  } finally {
    await srv.close();
    await new Promise((r) => mockPf.close(r));
  }
});
