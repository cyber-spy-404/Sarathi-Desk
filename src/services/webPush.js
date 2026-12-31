'use strict';

const crypto = require('node:crypto');
const net = require('node:net');
const { encryptText, decryptText } = require('../crypto');

const ALLOWED_PUSH_HOST_SUFFIXES = Object.freeze([
  'fcm.googleapis.com',
  'updates.push.services.mozilla.com',
  'push.services.mozilla.com',
  'web.push.apple.com',
  'notify.windows.com',
]);

const MAX_SUBS_PER_USER = 10;
const MAX_PAYLOAD_BYTES = 3000;
const PUSH_TIMEOUT_MS = 8000;
const VAPID_SETTING_PUB = 'vapid_public_key';
const VAPID_SETTING_PRIV_ENC = 'vapid_private_key_enc';

function hmacSha256(key, data) {
  return crypto.createHmac('sha256', key).update(data).digest();
}

function isAllowedPushHost(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/\.+$/, '');
  if (!host || host === 'localhost' || net.isIP(host) !== 0) return false;
  return ALLOWED_PUSH_HOST_SUFFIXES.some((allowed) => host === allowed || host.endsWith(`.${allowed}`));
}

function sanitizeRelativeUrl(raw) {
  const s = String(raw || '/').trim();
  if (!s.startsWith('/') || s.startsWith('//') || s.includes('\\') || /[\x00-\x1f\x7f]/.test(s)) {
    return '/';
  }
  return s.slice(0, 240);
}

function sanitizeText(raw, maxLen) {
  return String(raw || '')
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function sanitizeTag(raw) {
  const clean = String(raw || 'sd-alert')
    .replace(/[^a-zA-Z0-9:_-]/g, '-')
    .slice(0, 64);
  return clean || 'sd-alert';
}

function generateVapidKeyPair() {
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  return {
    publicKey: ecdh.getPublicKey(null, 'uncompressed').toString('base64url'),
    privateKey: ecdh.getPrivateKey().toString('base64url'),
  };
}

function buildPrivateKeyObject(publicKeyB64Url, privateKeyB64Url) {
  const pub = Buffer.from(String(publicKeyB64Url), 'base64url');
  const priv = Buffer.from(String(privateKeyB64Url), 'base64url');
  if (pub.length !== 65 || pub[0] !== 0x04 || priv.length !== 32) {
    throw new Error('Invalid VAPID P-256 key material.');
  }
  return crypto.createPrivateKey({
    key: {
      kty: 'EC',
      crv: 'P-256',
      x: pub.subarray(1, 33).toString('base64url'),
      y: pub.subarray(33, 65).toString('base64url'),
      d: priv.toString('base64url'),
    },
    format: 'jwk',
  });
}

function validatePushSubscription(input) {
  if (!input || typeof input !== 'object') {
    return { ok: false, error: 'Push subscription payload is required.' };
  }
  const rawEndpoint = String(input.endpoint || '').trim();
  if (!rawEndpoint || rawEndpoint.length > 2048) {
    return { ok: false, error: 'Invalid push endpoint.' };
  }
  let parsed;
  try {
    parsed = new URL(rawEndpoint);
  } catch {
    return { ok: false, error: 'Invalid push endpoint URL.' };
  }
  if (
    parsed.protocol !== 'https:' ||
    parsed.username ||
    parsed.password ||
    (parsed.port && parsed.port !== '443') ||
    !isAllowedPushHost(parsed.hostname)
  ) {
    return { ok: false, error: 'Unsupported push service endpoint.' };
  }

  const p256dh = String(input.keys?.p256dh || '').trim();
  const auth = String(input.keys?.auth || '').trim();
  let p256dhBuf;
  let authBuf;
  try {
    p256dhBuf = Buffer.from(p256dh, 'base64url');
    authBuf = Buffer.from(auth, 'base64url');
  } catch {
    return { ok: false, error: 'Invalid push encryption keys.' };
  }
  if (p256dhBuf.length !== 65 || p256dhBuf[0] !== 0x04) {
    return { ok: false, error: 'Invalid push public key (p256dh).' };
  }
  if (authBuf.length !== 16) {
    return { ok: false, error: 'Invalid push auth secret.' };
  }
  // Verify the client public key sits on the P-256 curve.
  try {
    const check = crypto.createECDH('prime256v1');
    check.generateKeys();
    check.computeSecret(p256dhBuf);
  } catch {
    return { ok: false, error: 'Invalid P-256 client key.' };
  }

  return {
    ok: true,
    endpoint: parsed.toString(),
    p256dh: p256dhBuf.toString('base64url'),
    auth: authBuf.toString('base64url'),
  };
}

/**
 * RFC 8291 Web Push encryption using Content-Encoding: aes128gcm (zero external dependencies).
 */
function encryptWebPushPayload({ payloadJson, p256dhB64, authB64 }) {
  const uaPub = Buffer.from(String(p256dhB64), 'base64url');
  const authSecret = Buffer.from(String(authB64), 'base64url');
  if (uaPub.length !== 65 || uaPub[0] !== 0x04 || authSecret.length !== 16) {
    throw new Error('Invalid push subscription key buffers.');
  }

  const plaintext = Buffer.from(String(payloadJson), 'utf8');
  if (plaintext.length > MAX_PAYLOAD_BYTES) {
    throw new Error('Push payload exceeds safe size limit.');
  }

  const asEcdh = crypto.createECDH('prime256v1');
  asEcdh.generateKeys();
  const asPub = asEcdh.getPublicKey(null, 'uncompressed');
  const ecdhSecret = asEcdh.computeSecret(uaPub);
  const salt = crypto.randomBytes(16);

  // RFC 8291 Section 3.3 IKM derivation
  const prkKey = hmacSha256(authSecret, ecdhSecret);
  const keyInfo = Buffer.concat([
    Buffer.from('WebPush: info\0', 'ascii'),
    uaPub,
    asPub,
    Buffer.from([0x01]),
  ]);
  const ikm = hmacSha256(prkKey, keyInfo);

  // RFC 8188 aes128gcm CEK and nonce derivation
  const prk = hmacSha256(salt, ikm);
  const cek = hmacSha256(
    prk,
    Buffer.concat([Buffer.from('Content-Encoding: aes128gcm\0', 'ascii'), Buffer.from([0x01])])
  ).subarray(0, 16);
  const nonce = hmacSha256(
    prk,
    Buffer.concat([Buffer.from('Content-Encoding: nonce\0', 'ascii'), Buffer.from([0x01])])
  ).subarray(0, 12);

  // Single final record delimiter (0x02).
  const padded = Buffer.concat([plaintext, Buffer.from([0x02])]);
  const cipher = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const encrypted = Buffer.concat([cipher.update(padded), cipher.final()]);
  const tag = cipher.getAuthTag();

  // RFC 8188 header: salt(16) || rs(4, BE=4096) || idlen(1=65) || keyid(asPub, 65)
  const header = Buffer.alloc(21 + asPub.length);
  salt.copy(header, 0);
  header.writeUInt32BE(4096, 16);
  header.writeUInt8(asPub.length, 20);
  asPub.copy(header, 21);

  return Buffer.concat([header, encrypted, tag]);
}

function signVapidAuthorization(endpointUrl, publicKeyB64Url, privateKeyObj, subject) {
  const origin = new URL(endpointUrl).origin;
  const header = Buffer.from(JSON.stringify({ typ: 'JWT', alg: 'ES256' }), 'utf8').toString('base64url');
  const claims = Buffer.from(
    JSON.stringify({
      aud: origin,
      exp: Math.floor(Date.now() / 1000) + 12 * 3600,
      sub: subject,
    }),
    'utf8'
  ).toString('base64url');
  const signingInput = `${header}.${claims}`;
  const sig = crypto
    .sign('sha256', Buffer.from(signingInput, 'ascii'), {
      key: privateKeyObj,
      dsaEncoding: 'ieee-p1363',
    })
    .toString('base64url');
  return `vapid t=${signingInput}.${sig}, k=${publicKeyB64Url}`;
}

function resolveVapidSubject(config) {
  const configured = String(config.vapidSubject || '').trim();
  if (/^mailto:[^\s@]+@[^\s@]+\.[^\s@]+$/i.test(configured) || /^https:\/\/[^\s]+$/i.test(configured)) {
    return configured;
  }
  const firstEmail = String(config.paymentApprovalEmail || '').split(/[,;]+/)[0]?.trim();
  if (firstEmail && /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]{2,}$/.test(firstEmail)) {
    return `mailto:${firstEmail}`;
  }
  if (String(config.baseUrl || '').startsWith('https://')) {
    return config.baseUrl;
  }
  return 'mailto:admin@amarsarathi.store';
}

/**
 * Zero-dependency Web Push (VAPID + RFC 8291 aes128gcm) service.
 * Persists encrypted VAPID private key & subscriptions in SQLite (synced to Neon Postgres).
 */
function createWebPushService(db, config, { fetchImpl = null } = {}) {
  const doFetch = fetchImpl || globalThis.fetch;
  let cachedKeys = null;

  function ensureVapidKeys() {
    if (cachedKeys) return cachedKeys;

    const envPub = String(config.vapidPublicKey || '').trim();
    const envPriv = String(config.vapidPrivateKey || '').trim();
    if (envPub && envPriv) {
      try {
        const keyObj = buildPrivateKeyObject(envPub, envPriv);
        cachedKeys = { publicKey: envPub, privateKeyObj: keyObj };
        return cachedKeys;
      } catch {
        // Fall through to DB-persisted keys if env values are malformed.
      }
    }

    const pubRow = db.prepare('SELECT value FROM settings WHERE key = ? LIMIT 1').get(VAPID_SETTING_PUB);
    const privRow = db.prepare('SELECT value FROM settings WHERE key = ? LIMIT 1').get(VAPID_SETTING_PRIV_ENC);
    if (pubRow?.value && privRow?.value) {
      const decryptedPriv = decryptText(privRow.value, config.dataEncryptionKey);
      if (decryptedPriv) {
        try {
          const keyObj = buildPrivateKeyObject(pubRow.value, decryptedPriv);
          cachedKeys = { publicKey: pubRow.value, privateKeyObj: keyObj };
          return cachedKeys;
        } catch {
          // Regenerate if stored pair is corrupted.
        }
      }
    }

    const generated = generateVapidKeyPair();
    const encPriv = encryptText(generated.privateKey, config.dataEncryptionKey);
    const now = new Date().toISOString();
    const upsert = db.prepare(
      `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
    );
    upsert.run(VAPID_SETTING_PUB, generated.publicKey, now);
    upsert.run(VAPID_SETTING_PRIV_ENC, encPriv, now);

    cachedKeys = {
      publicKey: generated.publicKey,
      privateKeyObj: buildPrivateKeyObject(generated.publicKey, generated.privateKey),
    };
    return cachedKeys;
  }

  function getPublicKey() {
    return ensureVapidKeys().publicKey;
  }

  function countForUser(userId) {
    const uid = Number(userId);
    if (!Number.isInteger(uid) || uid <= 0) return 0;
    const row = db.prepare('SELECT COUNT(*) AS cnt FROM push_subscriptions WHERE user_id = ?').get(uid);
    return Number(row?.cnt || 0);
  }

  function subscribe({ userId, role = 'user', subscription, userAgent = '' }) {
    const uid = Number(userId);
    if (!Number.isInteger(uid) || uid <= 0) return { ok: false, code: 401, error: 'Authentication required.' };
    const validated = validatePushSubscription(subscription);
    if (!validated.ok) return { ok: false, code: 422, error: validated.error };

    const safeRole = role === 'admin' ? 'admin' : 'user';
    const safeUa = sanitizeText(userAgent, 180) || null;
    const now = new Date().toISOString();

    db.prepare(
      `INSERT INTO push_subscriptions (user_id, role, endpoint, p256dh, auth, user_agent, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(endpoint) DO UPDATE SET
         user_id = excluded.user_id,
         role = excluded.role,
         p256dh = excluded.p256dh,
         auth = excluded.auth,
         user_agent = excluded.user_agent,
         updated_at = excluded.updated_at`
    ).run(uid, safeRole, validated.endpoint, validated.p256dh, validated.auth, safeUa, now, now);

    // Enforce max devices per user (prune oldest).
    const rows = db
      .prepare('SELECT id FROM push_subscriptions WHERE user_id = ? ORDER BY updated_at DESC, id DESC')
      .all(uid);
    if (rows.length > MAX_SUBS_PER_USER) {
      const del = db.prepare('DELETE FROM push_subscriptions WHERE id = ?');
      for (const old of rows.slice(MAX_SUBS_PER_USER)) {
        del.run(old.id);
      }
    }

    return { ok: true, subscribed_count: Math.min(rows.length, MAX_SUBS_PER_USER) };
  }

  function unsubscribe({ userId, endpoint }) {
    const uid = Number(userId);
    if (!Number.isInteger(uid) || uid <= 0) return { ok: false, code: 401, error: 'Authentication required.' };
    const rawEndpoint = String(endpoint || '').trim();
    if (rawEndpoint) {
      db.prepare('DELETE FROM push_subscriptions WHERE user_id = ? AND endpoint = ?').run(uid, rawEndpoint);
    } else {
      db.prepare('DELETE FROM push_subscriptions WHERE user_id = ?').run(uid);
    }
    return { ok: true, subscribed_count: countForUser(uid) };
  }

  async function sendToSubscription(sub, payload) {
    if (!sub || !sub.endpoint || typeof doFetch !== 'function') {
      return { ok: false, status: 0, pruned: false };
    }
    // Re-validate endpoint host before outbound fetch (defense-in-depth against DB tampering).
    const checked = validatePushSubscription({
      endpoint: sub.endpoint,
      keys: { p256dh: sub.p256dh, auth: sub.auth },
    });
    if (!checked.ok) {
      if (sub.id) db.prepare('DELETE FROM push_subscriptions WHERE id = ?').run(sub.id);
      return { ok: false, status: 0, pruned: true };
    }

    const keys = ensureVapidKeys();
    const subject = resolveVapidSubject(config);
    const bodyObj = {
      title: sanitizeText(payload?.title || 'Amar Sarathi', 90),
      body: sanitizeText(payload?.body || 'You have a new notification.', 220),
      url: sanitizeRelativeUrl(payload?.url || '/'),
      tag: sanitizeTag(payload?.tag || 'sd-alert'),
      kind: sanitizeText(payload?.kind || 'alert', 32),
      urgent: Boolean(payload?.urgent),
      ts: Date.now(),
    };
    const body = encryptWebPushPayload({
      payloadJson: JSON.stringify(bodyObj),
      p256dhB64: checked.p256dh,
      authB64: checked.auth,
    });
    const authHeader = signVapidAuthorization(checked.endpoint, keys.publicKey, keys.privateKeyObj, subject);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), PUSH_TIMEOUT_MS);
    try {
      const res = await doFetch(checked.endpoint, {
        method: 'POST',
        redirect: 'manual',
        signal: controller.signal,
        headers: {
          Authorization: authHeader,
          'Content-Encoding': 'aes128gcm',
          'Content-Type': 'application/octet-stream',
          'Content-Length': String(body.length),
          TTL: '86400',
          Urgency: bodyObj.urgent ? 'high' : 'normal',
        },
        body,
      });
      if (res.status >= 200 && res.status < 300) {
        return { ok: true, status: res.status, pruned: false };
      }
      if (res.status === 404 || res.status === 410) {
        if (sub.id) db.prepare('DELETE FROM push_subscriptions WHERE id = ?').run(sub.id);
        return { ok: false, status: res.status, pruned: true };
      }
      return { ok: false, status: res.status, pruned: false };
    } catch {
      return { ok: false, status: 0, pruned: false };
    } finally {
      clearTimeout(timer);
    }
  }

  async function dispatchRows(rows, payload) {
    let sent = 0;
    let failed = 0;
    let pruned = 0;
    await Promise.allSettled(
      rows.map(async (sub) => {
        const res = await sendToSubscription(sub, payload);
        if (res.ok) sent += 1;
        else failed += 1;
        if (res.pruned) pruned += 1;
      })
    );
    return { sent, failed, pruned };
  }

  function notifyAdmins(payload) {
    if (config.nodeEnv === 'test' && !fetchImpl) return Promise.resolve({ sent: 0, failed: 0, pruned: 0 });
    const rows = db
      .prepare(
        `SELECT ps.id, ps.endpoint, ps.p256dh, ps.auth
         FROM push_subscriptions ps
         JOIN users u ON u.id = ps.user_id
         WHERE ps.role = 'admin' AND u.role = 'admin' AND u.is_active = 1`
      )
      .all();
    if (!rows.length) return Promise.resolve({ sent: 0, failed: 0, pruned: 0 });
    return dispatchRows(rows, payload).catch((err) => {
      if (config.nodeEnv !== 'test') {
        console.error('[web-push] Admin dispatch failed:', String(err?.message || err).slice(0, 120));
      }
      return { sent: 0, failed: rows.length, pruned: 0 };
    });
  }

  function notifyUser(userId, payload) {
    if (config.nodeEnv === 'test' && !fetchImpl) return Promise.resolve({ sent: 0, failed: 0, pruned: 0 });
    const uid = Number(userId);
    if (!Number.isInteger(uid) || uid <= 0) return Promise.resolve({ sent: 0, failed: 0, pruned: 0 });
    const rows = db
      .prepare(
        `SELECT ps.id, ps.endpoint, ps.p256dh, ps.auth
         FROM push_subscriptions ps
         JOIN users u ON u.id = ps.user_id
         WHERE ps.user_id = ? AND u.is_active = 1`
      )
      .all(uid);
    if (!rows.length) return Promise.resolve({ sent: 0, failed: 0, pruned: 0 });
    return dispatchRows(rows, payload).catch((err) => {
      if (config.nodeEnv !== 'test') {
        console.error('[web-push] User dispatch failed:', String(err?.message || err).slice(0, 120));
      }
      return { sent: 0, failed: rows.length, pruned: 0 };
    });
  }

  return {
    getPublicKey,
    countForUser,
    subscribe,
    unsubscribe,
    notifyAdmins,
    notifyUser,
    sendToSubscription,
  };
}

module.exports = {
  createWebPushService,
  validatePushSubscription,
  encryptWebPushPayload,
  sanitizeRelativeUrl,
};
