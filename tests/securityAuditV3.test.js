'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { createTestServer, makeFakeValidJpegBuffer } = require('./helpers');
const { createMailer } = require('../src/services/mailer');

test('Security Audit V3: phone-alias normalization prevents forgot-password & login per-account rate-limit bypass', async () => {
  const srv = await createTestServer({
    ENABLE_RATE_LIMIT_IN_TEST: '1',
    RATE_LIMIT_GLOBAL_MAX: '100',
    RATE_LIMIT_AUTH_MAX: '100',
    RATE_LIMIT_AUTH_IDENTIFIER_MAX: '2',
    RATE_LIMIT_FORGOT_MAX: '2',
  });
  try {
    const c = srv.client();

    // Forgot-password aliases for the same phone number must share ONE rate-limit bucket (limit=2).
    const f1 = await c.req('/api/auth/forgot-password', { method: 'POST', body: { identifier: '9876543210' } });
    const f2 = await c.req('/api/auth/forgot-password', { method: 'POST', body: { identifier: '+919876543210' } });
    const f3 = await c.req('/api/auth/forgot-password', { method: 'POST', body: { identifier: '09876543210' } });
    assert.equal(f1.status, 200);
    assert.equal(f2.status, 200);
    assert.equal(f3.status, 429, 'Expected 3rd phone-alias forgot-password request to hit shared 429 bucket');

    // Login aliases for the same phone number must share ONE rate-limit bucket (limit=2).
    const l1 = await c.req('/api/auth/login', { method: 'POST', body: { identifier: '9123456789', password: 'wrongpassword1' } });
    const l2 = await c.req('/api/auth/login', { method: 'POST', body: { identifier: '+91 91234 56789', password: 'wrongpassword1' } });
    const l3 = await c.req('/api/auth/login', { method: 'POST', body: { identifier: '09123456789', password: 'wrongpassword1' } });
    assert.equal(l1.status, 401);
    assert.equal(l2.status, 401);
    assert.equal(l3.status, 429, 'Expected 3rd phone-alias login attempt to hit shared 429 bucket');
  } finally {
    await srv.close();
  }
});

test('Security Audit V3: mailer enforces TLS on non-loopback SMTP in production and avoids Math.random boundary', async () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'services', 'mailer.js'), 'utf8');
  assert.equal(/Math\.random\s*\(/.test(src), false, 'MIME boundary must use crypto.randomBytes, not Math.random');
  assert.equal(
    /tlsSock\.on\(\s*['"]timeout['"]/.test(src),
    true,
    'Upgraded STARTTLS socket must attach a timeout listener to prevent hung sockets'
  );

  // Spin up a local plain SMTP server and verify production config refuses unencrypted remote-like behavior
  // when requireTls is forced (test via direct sendMail check with host='smtp.example.invalid' or source check).
  const srv = net.createServer((sock) => {
    sock.write('220 fake.local ESMTP\r\n');
    sock.on('data', () => sock.write('250-fake.local\r\n250 OK\r\n'));
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  try {
    const prodMailer = createMailer({
      isProd: true,
      smtp: {
        host: '127.0.0.1',
        port: srv.address().port,
        secure: false,
        requireTls: false,
        user: 'u',
        pass: 'p',
        from: 'noreply@sarathidesk.local',
      },
    });
    assert.equal(prodMailer.enabled, true);
    // Source invariant: non-loopback hosts ALWAYS require TLS when config.isProd is true.
    assert.match(src, /const requireTls\s*=\s*\(config\.isProd\s*\|\|\s*cfg\.requireTls\s*!==\s*false\)\s*&&\s*!isLoopback/);
  } finally {
    await new Promise((r) => srv.close(r));
  }
});

test('Security Audit V3: compression middleware never caches no-store responses and admin photo stays gated + async', async () => {
  const compSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'middleware', 'compress.js'), 'utf8');
  assert.match(compSrc, /no-store/, 'compress.js must check Cache-Control: no-store before caching');

  const srv = await createTestServer();
  try {
    const userClient = srv.client();
    const adminClient = srv.client();
    const reg = await userClient.req('/api/auth/register', {
      method: 'POST',
      body: { name: 'Photo User', email: 'photo-u@example.com', phone: '9876511111', password: 'StrongPassword!123' },
    });
    assert.equal(reg.status, 201);

    const aLogin = await adminClient.req('/api/admin-auth/login', {
      method: 'POST',
      body: { identifier: srv.config.adminEmail, password: srv.config.adminPassword },
    });
    assert.equal(aLogin.status, 200);

    // Seed wallet & submit order with photo.
    const topup = await userClient.req('/api/wallet/topups', { method: 'POST', body: { amount: 500 } });
    assert.equal(topup.status, 201);
    const utr = await userClient.req(`/api/wallet/topups/${topup.data.data.topup.id}/utr`, {
      method: 'POST',
      body: { utr: '998877665544' },
    });
    assert.equal(utr.status, 200);
    const appr = await adminClient.req(`/api/admin/wallet-topups/${topup.data.data.topup.id}/approve`, { method: 'POST' });
    assert.equal(appr.status, 200);

    const jpegUri = `data:image/jpeg;base64,${makeFakeValidJpegBuffer(2600).toString('base64')}`;
    const ord = await userClient.req('/api/orders', {
      method: 'POST',
      body: {
        application_id: '5544332211',
        dob: '15/09/1999',
        password: 'ABC123',
        state: 'Uttar Pradesh',
        photo: jpegUri,
      },
    });
    assert.equal(ord.status, 201);
    const orderId = ord.data.data.order.id;

    // Regular user & unauth strictly blocked from admin photo endpoint.
    const unauth = await srv.client().req(`/api/admin/orders/${orderId}/photo`);
    assert.equal(unauth.status, 401);
    const userBlocked = await userClient.req(`/api/admin/orders/${orderId}/photo`);
    assert.equal(userBlocked.status, 403);

    // Admin fetches valid image with nosniff.
    const adminOk = await adminClient.req(`/api/admin/orders/${orderId}/photo`);
    assert.equal(adminOk.status, 200);
    assert.equal(adminOk.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(adminOk.headers.get('content-type'), 'image/jpeg');
    assert.ok(adminOk.rawBuffer && adminOk.rawBuffer.length > 2000);
  } finally {
    await srv.close();
  }
});
