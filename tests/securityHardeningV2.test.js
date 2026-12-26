'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createTestServer } = require('./helpers');
const { validateSettingsInput } = require('../src/validators');
const { sanitizeMetadata } = require('../src/services/audit');
const { createAuthMiddleware } = require('../src/middleware/auth');
const { createConfig } = require('../src/config');

test('V1: Strict money & boolean validation blocks price=false/"" zeroing and string "false" truthy toggles', async () => {
  // Settings validator rejects booleans, empty strings, scientific notation, >2 decimals
  for (const bad of [false, true, '', null, '1e2', '10.123', -1]) {
    const r = validateSettingsInput({ ll_exam_price_inr: bad });
    assert.equal(r.ok, false, `Expected validateSettingsInput to reject ${JSON.stringify(bad)}`);
  }
  assert.equal(validateSettingsInput({ ll_exam_price_inr: 120.5 }).ok, true);
  assert.equal(validateSettingsInput({ ll_exam_price_inr: '99.99' }).ok, true);

  const srv = await createTestServer();
  try {
    const user = srv.client();
    const admin = srv.client();
    await user.req('/api/auth/register', {
      method: 'POST',
      body: { name: 'Sec V1', email: 'secv1@test.local', phone: '9888800001', password: 'Password123!' },
    });
    const uid = (await user.req('/api/auth/me')).data.data.user.id;
    await admin.req('/api/auth/login', {
      method: 'POST',
      body: { identifier: 'admin@test.local', password: 'StrongAdminPassword!123' },
    });

    // Global service price rejects boolean/empty/scientific/>2 decimals
    for (const bad of [false, true, '', null, '1e2', '12.345']) {
      const r = await admin.req('/api/admin/services/rc-details-s7', {
        method: 'PATCH',
        body: { retail_price_inr: bad },
      });
      assert.equal(r.status, 422, `Expected 422 for service price ${JSON.stringify(bad)}`);
    }

    // String "false" MUST be rejected (422) instead of evaluating truthy!
    assert.equal(
      (await admin.req('/api/admin/services/rc-details-s7', { method: 'PATCH', body: { is_enabled: 'false' } })).status,
      422
    );
    assert.equal(
      (await admin.req(`/api/admin/users/${uid}/active`, { method: 'PATCH', body: { is_active: 'false' } })).status,
      422
    );

    // Wallet-adjust & sandbox-topup reject boolean/scientific/>2 decimals
    for (const bad of [true, '1e3', '50.123']) {
      assert.equal(
        (await admin.req(`/api/admin/users/${uid}/wallet-adjust`, { method: 'POST', body: { type: 'credit', amount: bad } })).status,
        422
      );
      assert.equal(
        (await admin.req('/api/admin/primeapi/sandbox-topup', { method: 'POST', body: { amount: bad } })).status,
        422
      );
    }
    assert.equal(
      (await admin.req(`/api/admin/users/${uid}/service-prices/rc-details-s7`, { method: 'PUT', body: { retail_price_inr: '12.345' } })).status,
      422
    );
  } finally {
    await srv.close();
  }
});

test('V2: Production requireSameOrigin blocks HTTP scheme downgrade from same hostname', () => {
  const cfg = createConfig({
    NODE_ENV: 'production',
    APP_BASE_URL: 'https://portal.example.com',
    APP_SECRET: 'a'.repeat(48),
    QR_SIGNING_SECRET: 'b'.repeat(48),
    DATA_ENCRYPTION_KEY: 'c'.repeat(48),
  });
  const auth = createAuthMiddleware({}, cfg);

  const runCheck = (origin, host = 'portal.example.com') => {
    let statusCode = 200;
    let passed = false;
    const req = {
      method: 'POST',
      get: (h) => {
        if (h.toLowerCase() === 'origin') return origin;
        if (h.toLowerCase() === 'host') return host;
        return '';
      },
    };
    const res = {
      status(c) {
        statusCode = c;
        return this;
      },
      json() {
        return this;
      },
    };
    auth.requireSameOrigin(req, res, () => {
      passed = true;
    });
    return { statusCode, passed };
  };

  assert.equal(runCheck('http://portal.example.com').passed, false);
  assert.equal(runCheck('http://portal.example.com').statusCode, 403);
  assert.equal(runCheck('https://portal.example.com').passed, true);
});

test('V3: Audit metadata sanitizer redacts UID, account numbers, XML passwords, DOB, and gateway secrets', () => {
  const out = sanitizeMetadata({
    uid: '234567890123',
    uidno: '234567890123',
    account_number: '12345678901234',
    xmlPassword: 'abcd',
    eKycXML: '<xml>pii</xml>',
    dob: '15/08/1998',
    api_secret: 'sk_live_secret',
    webhook_secret: 'whsec_secret',
    safeField: 'ok',
  });
  for (const k of ['uid', 'uidno', 'account_number', 'xmlPassword', 'eKycXML', 'dob', 'api_secret', 'webhook_secret']) {
    assert.equal(out[k], '[REDACTED]', `Expected ${k} to be redacted`);
  }
  assert.equal(out.safeField, 'ok');
});

test('V4: File download endpoints enforce strict inline MIME allowlist (SVG/HTML forced to octet-stream attachment)', async () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const srv = await createTestServer();
  try {
    const user = srv.client();
    await user.req('/api/auth/register', {
      method: 'POST',
      body: { name: 'Mime User', email: 'mime@test.local', phone: '9888800002', password: 'Password123!' },
    });
    const uid = (await user.req('/api/auth/me')).data.data.user.id;
    const svcFilesDir = path.join(srv.config.dataDir, 'service_files');
    fs.mkdirSync(svcFilesDir, { recursive: true });
    fs.writeFileSync(path.join(svcFilesDir, 'bad.svg'), '<svg onload=alert(1)></svg>');
    const now = new Date().toISOString();
    const info = srv.db
      .prepare(
        `INSERT INTO service_orders
         (order_code, user_id, service_slug, category_id, request_enc, price_charged_inr,
          status, file_path, file_mime, file_ext, created_at, updated_at)
         VALUES ('SVBADSVG', ?, 'rc-hd-pdf', 'vehicle', 'x', 0, 'SUCCESS', 'bad.svg', 'image/svg+xml', '.svg', ?, ?)`
      )
      .run(uid, now, now);

    const dl = await user.req(`/api/services/orders/${info.lastInsertRowid}/file`);
    assert.equal(dl.status, 200);
    assert.equal(dl.headers.get('content-type'), 'application/octet-stream');
    assert.match(dl.headers.get('content-disposition'), /^attachment;/i);
    assert.equal(dl.headers.get('x-content-type-options'), 'nosniff');
  } finally {
    await srv.close();
  }
});
