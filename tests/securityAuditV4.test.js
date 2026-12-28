'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createTestServer, makeFakeValidJpegBuffer } = require('./helpers');
const { sanitizeDownloadFilename } = require('../src/middleware/security');
const { createMailer } = require('../src/services/mailer');

test('Security Audit v4: prototype pollution guard fails closed against key padding, deep nesting, and complexity flooding', async () => {
  const srv = await createTestServer();
  try {
    // 1. Key-padding bypass (250 benign keys before __proto__) must be rejected 400.
    const padEntries = [];
    for (let i = 0; i < 250; i += 1) {
      padEntries.push(`"k${i}":1`);
    }
    padEntries.push('"__proto__":{"role":"admin"}');
    const padRes = await fetch(`${srv.baseUrl}/api/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: `{${padEntries.join(',')}}`,
    });
    assert.equal(padRes.status, 400);
    const padData = await padRes.json();
    assert.match(String(padData?.error || ''), /forbidden property/i);

    // 2. Deep nesting bypass (depth 8 with __proto__) must be rejected 400.
    const nestedProto = '{"a":{"b":{"c":{"d":{"e":{"f":{"g":{"h":{"__proto__":{"isAdmin":true}}}}}}}}}}';
    const nestRes = await fetch(`${srv.baseUrl}/api/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: nestedProto,
    });
    assert.equal(nestRes.status, 400);
    const nestData = await nestRes.json();
    assert.match(String(nestData?.error || ''), /forbidden property/i);

    // 3. Excessively deep JSON (>16 levels) fails closed with 400.
    const tooDeep = `${'{"a":'.repeat(20)}1${'}'.repeat(20)}`;
    const deepRes = await fetch(`${srv.baseUrl}/api/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: tooDeep,
    });
    assert.equal(deepRes.status, 400);
    const deepData = await deepRes.json();
    assert.match(String(deepData?.error || ''), /complex|nested/i);

    // 4. Excessively wide JSON (>2000 keys) fails closed with 400.
    const wide = [];
    for (let i = 0; i < 2050; i += 1) wide.push(`"w${i}":0`);
    const wideRes = await fetch(`${srv.baseUrl}/api/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: `{${wide.join(',')}}`,
    });
    assert.equal(wideRes.status, 400);
  } finally {
    await srv.close();
  }
});

test('Security Audit v4: tight JSON body limits on wallet (32kb) and mail-relay (64kb)', async () => {
  const srv = await createTestServer({ MAIL_RELAY_TOKEN: 'r'.repeat(32) });
  try {
    const walletRes = await fetch(`${srv.baseUrl}/api/wallet/topups`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ amount: '500', pad: 'x'.repeat(40 * 1024) }),
    });
    assert.equal(walletRes.status, 413);

    const relayRes = await fetch(`${srv.baseUrl}/api/mail-relay/ack`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Mail-Relay-Token': 'r'.repeat(32),
      },
      body: JSON.stringify({ results: [], pad: 'x'.repeat(80 * 1024) }),
    });
    assert.equal(relayRes.status, 413);
  } finally {
    await srv.close();
  }
});

test('Security Audit v4: session rotation revokes prior DB session row on re-login', async () => {
  const srv = await createTestServer();
  try {
    const c = srv.client();
    const reg = await c.req('/api/auth/register', {
      method: 'POST',
      body: {
        name: 'Rot User',
        email: 'rot@example.com',
        phone: '9876500111',
        password: 'Password123!',
      },
    });
    assert.equal(reg.status, 201);
    const sessionsBefore = await c.req('/api/auth/sessions');
    assert.equal(sessionsBefore.status, 200);
    assert.equal(sessionsBefore.data.data.sessions.length, 1);
    const firstId = sessionsBefore.data.data.sessions[0].id;

    // Re-login in the SAME browser jar must delete the previous session row instead of leaving it active.
    const relogin = await c.req('/api/auth/login', {
      method: 'POST',
      body: { identifier: 'rot@example.com', password: 'Password123!' },
    });
    assert.equal(relogin.status, 200);
    const sessionsAfter = await c.req('/api/auth/sessions');
    assert.equal(sessionsAfter.status, 200);
    assert.equal(sessionsAfter.data.data.sessions.length, 1);
    assert.notEqual(sessionsAfter.data.data.sessions[0].id, firstId);
  } finally {
    await srv.close();
  }
});

test('Security Audit v4: receipt & refresh-status enforce rate limit headers, and admin/serviceAudit LIKE wildcards are escaped', async () => {
  const srv = await createTestServer({
    ENABLE_RATE_LIMIT_IN_TEST: '1',
    RATE_LIMIT_GLOBAL_MAX: '500',
    RATE_LIMIT_ADMIN_MAX: '500',
    RATE_LIMIT_DOWNLOAD_MAX: '2',
    RATE_LIMIT_WRITE_MAX: '2',
  });
  try {
    const user = srv.client();
    const reg = await user.req('/api/auth/register', {
      method: 'POST',
      body: {
        name: 'Rate Test',
        email: 'ratetest@example.com',
        phone: '9876500222',
        password: 'Password123!',
      },
    });
    assert.equal(reg.status, 201);

    // Create a funded LL Exam order with photo first (before exhausting orderWriteLimit).
    const admin = srv.client();
    const aLogin = await admin.req('/api/admin-auth/login', {
      method: 'POST',
      body: { identifier: 'admin@test.local', password: 'StrongAdminPassword!123' },
    });
    assert.equal(aLogin.status, 200);
    const userId = reg.data.data.user.id;
    const credit = await admin.req(`/api/admin/users/${userId}/wallet-adjust`, {
      method: 'POST',
      body: { type: 'credit', amount: 500, note: 'Test funding' },
    });
    assert.equal(credit.status, 200);

    const jpgUri = `data:image/jpeg;base64,${makeFakeValidJpegBuffer().toString('base64')}`;
    const ord = await user.req('/api/orders', {
      method: 'POST',
      body: {
        application_id: '1234567890',
        dob: '01/01/1998',
        password: 'AB12CD',
        state: 'West Bengal',
        photo: jpgUri,
      },
    });
    assert.equal(ord.status, 201);
    const orderId = ord.data.data.order.id;

    // Receipt route emits X-RateLimit-* and blocks 3rd call with 429.
    const r1 = await user.req('/api/orders/999/receipt');
    const r2 = await user.req('/api/orders/999/receipt');
    const r3 = await user.req('/api/orders/999/receipt');
    assert.equal(r1.headers.get('x-ratelimit-limit'), '2');
    assert.equal(r2.status, 404);
    assert.equal(r3.status, 429);

    // Refresh-status route shares orderWriteLimit (1 already used by POST /api/orders), emits header, and blocks 3rd call with 429.
    const s1 = await user.req('/api/orders/999/refresh-status', { method: 'POST' });
    const s2 = await user.req('/api/orders/999/refresh-status', { method: 'POST' });
    assert.equal(s1.headers.get('x-ratelimit-limit'), '2');
    assert.equal(s1.status, 404);
    assert.equal(s2.status, 429);

    // Admin photo download sets no-store, Vary: Cookie, and strict CSP.
    const photoRes = await admin.req(`/api/admin/orders/${orderId}/photo`);
    assert.equal(photoRes.status, 200);
    assert.equal(photoRes.headers.get('cache-control'), 'private, no-store');
    assert.equal(photoRes.headers.get('vary'), 'Cookie');
    assert.equal(photoRes.headers.get('content-security-policy'), "default-src 'none'; img-src 'self'");
    assert.equal(photoRes.headers.get('x-content-type-options'), 'nosniff');

    // SQL LIKE wildcard '%' in admin orders search must NOT match all rows.
    const wildOrders = await admin.req('/api/admin/orders?q=%25');
    assert.equal(wildOrders.status, 200);
    assert.equal(wildOrders.data.data.orders.length, 0);

    // Invalid status filter in admin orders returns empty list.
    const badStatus = await admin.req('/api/admin/orders?status=NOT_A_REAL_STATUS');
    assert.equal(badStatus.status, 200);
    assert.equal(badStatus.data.data.orders.length, 0);

    // SQL LIKE wildcard '%' in admin service-audit returns 0 matches.
    const wildAudit = await admin.req('/api/admin/service-audit?q=%25');
    assert.equal(wildAudit.status, 200);
    assert.equal(wildAudit.data.data.logs.length, 0);
  } finally {
    await srv.close();
  }
});

test('Security Audit v4: sanitizeDownloadFilename and mailer resetUrl scheme guard', async () => {
  assert.equal(sanitizeDownloadFilename('../../evil\r\n"x.pdf'), 'evil_x.pdf');
  assert.ok(!sanitizeDownloadFilename('a\r\nb"c/d\\e.png').match(/[\r\n"/\\]/));
  assert.equal(sanitizeDownloadFilename(''), 'download.bin');

  const mailer = createMailer({
    isProd: true,
    smtp: { host: 'smtp.example.com', port: 587, from: 'SarathiDesk <noreply@example.com>' },
  });
  const jsRes = await mailer.sendPasswordResetEmail({
    to: 'user@example.com',
    name: 'Alice',
    resetUrl: 'javascript:alert(1)',
  });
  assert.equal(jsRes.ok, false);
  assert.match(String(jsRes.error || ''), /invalid password reset url/i);
});
