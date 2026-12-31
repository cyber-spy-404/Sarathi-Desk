'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { createTestServer } = require('./helpers');
const {
  createWebPushService,
  validatePushSubscription,
  encryptWebPushPayload,
  sanitizeRelativeUrl,
} = require('../src/services/webPush');

function makeBrowserSubscriber(endpoint = 'https://fcm.googleapis.com/fcm/send/test-device-1') {
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  const auth = crypto.randomBytes(16);
  return {
    ecdh,
    auth,
    subscription: {
      endpoint,
      keys: {
        p256dh: ecdh.getPublicKey(null, 'uncompressed').toString('base64url'),
        auth: auth.toString('base64url'),
      },
    },
  };
}

function decryptAes128Gcm(bodyBuf, uaEcdh, authSecret) {
  const salt = bodyBuf.subarray(0, 16);
  const rs = bodyBuf.readUInt32BE(16);
  assert.equal(rs, 4096);
  const idlen = bodyBuf.readUInt8(20);
  assert.equal(idlen, 65);
  const asPub = bodyBuf.subarray(21, 21 + idlen);
  const uaPub = uaEcdh.getPublicKey(null, 'uncompressed');
  const ctAndTag = bodyBuf.subarray(21 + idlen);
  const ct = ctAndTag.subarray(0, ctAndTag.length - 16);
  const tag = ctAndTag.subarray(ctAndTag.length - 16);

  const ecdhSecret = uaEcdh.computeSecret(asPub);
  const prkKey = crypto.createHmac('sha256', authSecret).update(ecdhSecret).digest();
  const ikm = crypto
    .createHmac('sha256', prkKey)
    .update(Buffer.concat([Buffer.from('WebPush: info\0', 'ascii'), uaPub, asPub, Buffer.from([1])]))
    .digest();
  const prk = crypto.createHmac('sha256', salt).update(ikm).digest();
  const cek = crypto
    .createHmac('sha256', prk)
    .update(Buffer.concat([Buffer.from('Content-Encoding: aes128gcm\0', 'ascii'), Buffer.from([1])]))
    .digest()
    .subarray(0, 16);
  const nonce = crypto
    .createHmac('sha256', prk)
    .update(Buffer.concat([Buffer.from('Content-Encoding: nonce\0', 'ascii'), Buffer.from([1])]))
    .digest()
    .subarray(0, 12);

  const decipher = crypto.createDecipheriv('aes-128-gcm', cek, nonce);
  decipher.setAuthTag(tag);
  const padded = Buffer.concat([decipher.update(ct), decipher.final()]);
  assert.equal(padded[padded.length - 1], 0x02);
  return padded.subarray(0, padded.length - 1).toString('utf8');
}

function verifyVapidHeader(authHeader, expectedOrigin) {
  const m = /^vapid t=([^,]+), k=([A-Za-z0-9_-]+)$/.exec(authHeader);
  assert.ok(m, `Expected RFC 8292 Authorization header, got: ${authHeader}`);
  const [, jwt, pubB64] = m;
  const parts = jwt.split('.');
  assert.equal(parts.length, 3);
  const header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
  const claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
  assert.equal(header.alg, 'ES256');
  assert.equal(claims.aud, expectedOrigin);
  assert.ok(claims.exp > Math.floor(Date.now() / 1000));
  assert.match(claims.sub, /^(mailto:|https:\/\/)/);

  const pubBuf = Buffer.from(pubB64, 'base64url');
  const pubKeyObj = crypto.createPublicKey({
    key: {
      kty: 'EC',
      crv: 'P-256',
      x: pubBuf.subarray(1, 33).toString('base64url'),
      y: pubBuf.subarray(33, 65).toString('base64url'),
    },
    format: 'jwk',
  });
  const ok = crypto.verify(
    'sha256',
    Buffer.from(`${parts[0]}.${parts[1]}`, 'ascii'),
    { key: pubKeyObj, dsaEncoding: 'ieee-p1363' },
    Buffer.from(parts[2], 'base64url')
  );
  assert.equal(ok, true, 'VAPID ES256 signature must verify cleanly');
}

test('RFC 8291 aes128gcm round-trip decrypts cleanly & SSRF guards reject bad endpoints', () => {
  const sub = makeBrowserSubscriber();
  const payload = JSON.stringify({ title: 'Payment ₹500', body: 'WL001', url: '/admin?tab=topups' });
  const encrypted = encryptWebPushPayload({
    payloadJson: payload,
    p256dhB64: sub.subscription.keys.p256dh,
    authB64: sub.subscription.keys.auth,
  });
  assert.equal(decryptAes128Gcm(encrypted, sub.ecdh, sub.auth), payload);

  // SSRF & scheme guards
  assert.equal(validatePushSubscription({ ...sub.subscription, endpoint: 'http://fcm.googleapis.com/fcm/send/a' }).ok, false);
  assert.equal(validatePushSubscription({ ...sub.subscription, endpoint: 'https://127.0.0.1/push' }).ok, false);
  assert.equal(validatePushSubscription({ ...sub.subscription, endpoint: 'https://localhost/push' }).ok, false);
  assert.equal(validatePushSubscription({ ...sub.subscription, endpoint: 'https://evil.example.com/push' }).ok, false);
  assert.equal(validatePushSubscription({ ...sub.subscription, endpoint: 'https://fcm.googleapis.com:8443/push' }).ok, false);
  assert.equal(validatePushSubscription({ ...sub.subscription, endpoint: 'https://user:pass@fcm.googleapis.com/push' }).ok, false);
  assert.equal(validatePushSubscription({ endpoint: sub.subscription.endpoint, keys: { p256dh: 'bad', auth: sub.subscription.keys.auth } }).ok, false);
  assert.equal(validatePushSubscription({ endpoint: sub.subscription.endpoint, keys: { p256dh: sub.subscription.keys.p256dh, auth: 'short' } }).ok, false);

  // Valid allowlisted hosts pass
  assert.equal(validatePushSubscription(makeBrowserSubscriber('https://fcm.googleapis.com/fcm/send/abc').subscription).ok, true);
  assert.equal(validatePushSubscription(makeBrowserSubscriber('https://updates.push.services.mozilla.com/wpush/v2/abc').subscription).ok, true);
  assert.equal(validatePushSubscription(makeBrowserSubscriber('https://web.push.apple.com/abc').subscription).ok, true);
  assert.equal(validatePushSubscription(makeBrowserSubscriber('https://wns2-bl2p.notify.windows.com/w/abc').subscription).ok, true);

  // Open-redirect URL sanitizer
  assert.equal(sanitizeRelativeUrl('/admin?tab=topups'), '/admin?tab=topups');
  assert.equal(sanitizeRelativeUrl('//evil.com'), '/');
  assert.equal(sanitizeRelativeUrl('https://evil.com'), '/');
  assert.equal(sanitizeRelativeUrl('/\\evil.com'), '/');
});

test('Push API routes enforce auth/CSRF/IDOR, never leak VAPID private key, and auto-prune 410 endpoints', async () => {
  const srv = await createTestServer();
  try {
    const anon = srv.client();
    const admin = srv.client();
    const user = srv.client();

    assert.equal((await anon.req('/api/push/config')).status, 401);
    assert.equal(
      (await admin.req('/api/auth/login', { method: 'POST', body: { email: srv.config.adminEmail, password: srv.config.adminPassword } })).status,
      200
    );
    assert.equal(
      (await user.req('/api/auth/register', { method: 'POST', body: { name: 'Push User', email: 'pushuser@test.local', phone: '9876543211', password: 'Password123!' } })).status,
      201
    );

    const cfg = await admin.req('/api/push/config');
    assert.equal(cfg.status, 200);
    assert.ok(cfg.data.data.public_key.length > 60);

    // Private key never leaks in /api/config, /api/push/config, or /api/admin/settings.
    const rawSettings = await admin.req('/api/admin/settings');
    assert.equal(JSON.stringify(rawSettings.data).includes('vapid_private'), false);
    assert.equal(JSON.stringify(cfg.data).includes('private'), false);
    const pubCfg = await anon.req('/api/config');
    assert.equal(JSON.stringify(pubCfg.data).includes('vapid'), false);

    // SSRF endpoint rejected via API.
    const evilSub = makeBrowserSubscriber('https://evil.example.com/hook');
    assert.equal((await user.req('/api/push/subscribe', { method: 'POST', body: { subscription: evilSub.subscription } })).status, 422);

    // Valid subscription + IDOR protection on unsubscribe.
    const userSub = makeBrowserSubscriber('https://fcm.googleapis.com/fcm/send/user-dev-1');
    const adminSub = makeBrowserSubscriber('https://fcm.googleapis.com/fcm/send/admin-dev-1');
    assert.equal((await user.req('/api/push/subscribe', { method: 'POST', body: { subscription: userSub.subscription } })).status, 200);
    assert.equal((await admin.req('/api/push/subscribe', { method: 'POST', body: { subscription: adminSub.subscription } })).status, 200);

    // User cannot unsubscribe admin's endpoint.
    await user.req('/api/push/unsubscribe', { method: 'POST', body: { endpoint: adminSub.subscription.endpoint } });
    const adminAfterIdor = await admin.req('/api/push/config');
    assert.equal(adminAfterIdor.data.data.subscribed_count, 1);

    // Dispatch with fake fetch verifies VAPID JWT + RFC 8291 decryption + 410 auto-prune.
    const captured = [];
    const customPush = createWebPushService(srv.db, srv.config, {
      fetchImpl: async (url, opts) => {
        captured.push({ url, opts });
        if (String(url).includes('admin-dev-1')) return { status: 201 };
        return { status: 410 };
      },
    });
    const adminRow = srv.db.prepare("SELECT id FROM users WHERE role = 'admin' LIMIT 1").get();
    const userRow = srv.db.prepare("SELECT id FROM users WHERE email = 'pushuser@test.local' LIMIT 1").get();

    const adminRes = await customPush.notifyAdmins({
      title: 'New Wallet Top-Up — ₹500.00',
      body: 'WL123 · UTR 111122223333',
      url: '/admin?tab=topups',
      tag: 'sd-pay-WL123',
      kind: 'payment_request',
      urgent: true,
    });
    assert.equal(adminRes.sent, 1);
    assert.equal(adminRes.pruned, 0);
    assert.equal(captured[0].url, adminSub.subscription.endpoint);
    assert.equal(captured[0].opts.redirect, 'manual');
    assert.equal(captured[0].opts.headers['Content-Encoding'], 'aes128gcm');
    assert.equal(captured[0].opts.headers.Urgency, 'high');
    verifyVapidHeader(captured[0].opts.headers.Authorization, 'https://fcm.googleapis.com');
    const decoded = JSON.parse(decryptAes128Gcm(captured[0].opts.body, adminSub.ecdh, adminSub.auth));
    assert.equal(decoded.title, 'New Wallet Top-Up — ₹500.00');
    assert.equal(decoded.url, '/admin?tab=topups');
    assert.equal(decoded.urgent, true);

    // HTTP 410 automatically prunes dead subscription.
    const userRes = await customPush.notifyUser(userRow.id, {
      title: 'Order Completed',
      body: 'LL123 completed',
      url: '/?tab=orders',
    });
    assert.equal(userRes.sent, 0);
    assert.equal(userRes.pruned, 1);
    assert.equal(customPush.countForUser(userRow.id), 0);
    assert.equal(customPush.countForUser(adminRow.id), 1);

    // Max 10 devices per user cap.
    for (let i = 0; i < 12; i += 1) {
      const s = makeBrowserSubscriber(`https://fcm.googleapis.com/fcm/send/cap-${i}`);
      const r = customPush.subscribe({ userId: userRow.id, role: 'user', subscription: s.subscription });
      assert.equal(r.ok, true);
    }
    assert.equal(customPush.countForUser(userRow.id), 10);
  } finally {
    await srv.close();
  }
});
