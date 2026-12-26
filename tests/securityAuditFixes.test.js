'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { createConfig } = require('../src/config');
const { createPrimeApiClient } = require('../src/primeapi');
const { logServiceAudit, queryServiceAudit } = require('../src/services/serviceAudit');
const { sanitizeMetadata } = require('../src/services/audit');
const { createTestServer, makeFakeValidJpegBuffer } = require('./helpers');

test('F1: PrimeAPI live client blocks 3xx redirects so ApiKey cannot leak off-origin', async () => {
  let leakedApiKey = null;
  const target = http.createServer((req, res) => {
    leakedApiKey = req.headers.apikey || null;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ status: true, balance: 999 }));
  });
  await new Promise((r) => target.listen(0, '127.0.0.1', r));
  const targetPort = target.address().port;

  const redirector = http.createServer((_req, res) => {
    res.writeHead(302, { Location: `http://127.0.0.1:${targetPort}/balance` });
    res.end();
  });
  await new Promise((r) => redirector.listen(0, '127.0.0.1', r));
  const redirPort = redirector.address().port;

  try {
    const client = createPrimeApiClient(
      {
        primeapiMode: 'live',
        primeapiBaseUrl: `http://127.0.0.1:${redirPort}`,
        primeapiApiKey: 'SUPER_SECRET_KEY_123',
        primeapiTimeoutMs: 5000,
      },
      null
    );
    const res = await client.getBalance();
    assert.equal(res.ok, false);
    assert.equal(res.httpStatus, 502);
    assert.equal(leakedApiKey, null, 'ApiKey MUST NOT be forwarded across redirects');
  } finally {
    await new Promise((r) => redirector.close(r));
    await new Promise((r) => target.close(r));
  }
});

test('F1: Production config rejects plaintext non-loopback PRIMEAPI_BASE_URL', () => {
  assert.throws(
    () =>
      createConfig({
        NODE_ENV: 'production',
        APP_SECRET: 'a'.repeat(48),
        QR_SIGNING_SECRET: 'b'.repeat(48),
        DATA_ENCRYPTION_KEY: 'c'.repeat(48),
        PRIMEAPI_MODE: 'live',
        PRIMEAPI_API_KEY: 'live_key_123456',
        PRIMEAPI_BASE_URL: 'http://primeapi.site/public/api/v1',
      }),
    /HTTPS/i
  );
});

test('F2 & F6: Service audit preserves MANUAL/KYC events and audit metadata redacts PAN/Aadhaar', async () => {
  const srv = await createTestServer();
  try {
    for (const ev of ['MANUAL_QUEUED', 'MANUAL_COMPLETED', 'MANUAL_REJECTED', 'KYC_REVEALED']) {
      logServiceAudit(srv.db, {
        serviceSlug: 'vehicle-insurance-request',
        categoryId: 'insurance',
        event: ev,
        status: ev === 'MANUAL_REJECTED' ? 'REFUNDED' : ev === 'MANUAL_QUEUED' ? 'PENDING' : 'OK',
        summarySafe: `Test ${ev}`,
      });
    }
    const rows = queryServiceAudit(srv.db, { slug: 'vehicle-insurance-request', limit: 10 });
    const events = new Set(rows.map((r) => r.event));
    assert.ok(events.has('MANUAL_QUEUED'));
    assert.ok(events.has('MANUAL_COMPLETED'));
    assert.ok(events.has('MANUAL_REJECTED'));
    assert.ok(events.has('KYC_REVEALED'));

    const cleaned = sanitizeMetadata({
      pan: 'ABCDE1234F',
      pan_number: 'ABCDE1234F',
      pan_no: 'ABCDE1234F',
      aadhaar_number: '987654321098',
      aadhar_no: '987654321098',
      note: 'safe',
    });
    assert.equal(cleaned.pan, '[REDACTED]');
    assert.equal(cleaned.pan_number, '[REDACTED]');
    assert.equal(cleaned.pan_no, '[REDACTED]');
    assert.equal(cleaned.aadhaar_number, '[REDACTED]');
    assert.equal(cleaned.aadhar_no, '[REDACTED]');
    assert.equal(cleaned.note, 'safe');
  } finally {
    await srv.close();
  }
});

test('F4 & F9: Spoofed upstream screenshot bytes blocked (502) and /qr-approve enforces no-referrer & no-store', async () => {
  const srv = await createTestServer();
  try {
    // F9 headers check
    for (const p of ['/qr-approve', '/qr-approve.html']) {
      const r = await srv.client().req(p);
      assert.equal(r.status, 200);
      assert.equal(r.headers.get('cache-control'), 'no-store');
      assert.equal(r.headers.get('referrer-policy'), 'no-referrer');
      assert.equal(r.headers.get('x-robots-tag'), 'noindex, nofollow');
    }

    // F4 spoofed upstream screenshot check
    const user = srv.client();
    const admin = srv.client();
    await user.req('/api/auth/register', {
      method: 'POST',
      body: { name: 'Shot User', email: 'shot@test.local', phone: '9811199991', password: 'Password123!' },
    });
    await admin.req('/api/auth/login', {
      method: 'POST',
      body: { identifier: 'admin@test.local', password: 'StrongAdminPassword!123' },
    });
    const uid = (await user.req('/api/auth/me')).data.data.user.id;
    await admin.req(`/api/admin/users/${uid}/wallet-adjust`, {
      method: 'POST',
      body: { type: 'credit', amount: 500, note: 'F4 test balance' },
    });
    const photo = `data:image/jpeg;base64,${makeFakeValidJpegBuffer(2400).toString('base64')}`;
    const created = await user.req('/api/orders', {
      method: 'POST',
      body: { application_id: '5544332211', dob: '10/05/1996', password: 'AB12CD', state: 'Uttar Pradesh', photo },
    });
    assert.equal(created.status, 201);
    const orderId = created.data.data.order.id;
    await admin.req(`/api/admin/orders/${orderId}/simulate-status`, { method: 'POST', body: { status: 'COMPLETED' } });

    // Remove cached file so getOrFetchScreenshot pulls from primeApi again
    srv.db.prepare('UPDATE orders SET screenshot_path = NULL WHERE id = ?').run(orderId);
    srv.primeApi.getLlExamPassScreenshot = async () => ({
      ok: true,
      httpStatus: 200,
      data: {
        mime_type: 'image/png',
        screenshot_base64: Buffer.from('<svg onload=alert(1)></svg>').toString('base64'),
      },
    });
    const spoofedRes = await user.req(`/api/orders/${orderId}/screenshot`);
    assert.equal(spoofedRes.status, 502);
  } finally {
    await srv.close();
  }
});

test('F3 & F6: Atomic duplicate order/reset guards & QR login returns wallet_balance_inr', async () => {
  const srv = await createTestServer();
  try {
    const user = srv.client();
    const admin = srv.client();
    await user.req('/api/auth/register', {
      method: 'POST',
      body: { name: 'Race User', email: 'race@test.local', phone: '9811199992', password: 'Password123!' },
    });
    const uid = (await user.req('/api/auth/me')).data.data.user.id;
    await admin.req('/api/auth/login', {
      method: 'POST',
      body: { identifier: 'admin@test.local', password: 'StrongAdminPassword!123' },
    });
    await admin.req(`/api/admin/users/${uid}/wallet-adjust`, {
      method: 'POST',
      body: { type: 'credit', amount: 500, note: 'Test bal' },
    });

    // QR login status includes wallet_balance_inr
    const desk = srv.client();
    const ch = await desk.req('/api/auth/qr/challenge', { method: 'POST' });
    const token = new URL(ch.data.data.approve_url).searchParams.get('token');
    await user.req('/api/auth/qr/approve', {
      method: 'POST',
      body: { token, match_code: ch.data.data.match_code },
    });
    const qrStatus = await desk.req('/api/auth/qr/status');
    assert.equal(qrStatus.data.data.state, 'AUTHENTICATED');
    assert.equal(qrStatus.data.data.user.wallet_balance_inr, 500);

    // Duplicate concurrent createOrder yields exactly one 201 and one 409
    const payload = { application_id: '7766554433', dob: '10/05/1996', password: 'XY12ZT', state: 'Uttar Pradesh' };
    const [r1, r2] = await Promise.all([
      user.req('/api/orders', { method: 'POST', body: payload }),
      user.req('/api/orders', { method: 'POST', body: payload }),
    ]);
    assert.deepEqual([r1.status, r2.status].sort(), [201, 409]);
  } finally {
    await srv.close();
  }
});

test('F5: GET payment-qr endpoints enforce rate limiting to block PayFlow flooding', async () => {
  const srv = await createTestServer({ ENABLE_RATE_LIMIT_IN_TEST: '1', RATE_LIMIT_WRITE_MAX: '2' });
  try {
    const user = srv.client();
    await user.req('/api/auth/register', {
      method: 'POST',
      body: { name: 'Limit User', email: 'limqr@test.local', phone: '9811199993', password: 'Password123!' },
    });
    const top = await user.req('/api/wallet/topups', { method: 'POST', body: { amount: 500 } });
    assert.equal(top.status, 201);
    const tid = top.data.data.topup.id;
    // 2nd call consumes bucket (writeMax=2), 3rd returns HTTP 429
    assert.equal((await user.req(`/api/wallet/topups/${tid}/payment-qr`)).status, 200);
    assert.equal((await user.req(`/api/wallet/topups/${tid}/payment-qr`)).status, 429);
  } finally {
    await srv.close();
  }
});
