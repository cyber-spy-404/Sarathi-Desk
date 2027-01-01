'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createTestServer, makeFakeValidJpegBuffer } = require('./helpers');

test('Pre-login Quick Checks (Challan & Insurance): validation, magic-byte RC defense, AES-256-GCM encryption, RBAC, CSRF, admin WhatsApp & measured latency', async () => {
  const srv = await createTestServer({ ENABLE_RATE_LIMIT_IN_TEST: '1' });
  try {
    const anon = srv.client();
    const user = srv.client();
    const admin = srv.client();

    // 1. Validation & anti-spam guards
    assert.equal(
      (await anon.req('/api/public/quick-checks', { method: 'POST', body: { kind: 'bad', vehicle_number: 'WB59D37383', phone: '9808582323' } })).status,
      422
    );
    assert.equal(
      (await anon.req('/api/public/quick-checks', { method: 'POST', body: { kind: 'challan', vehicle_number: '123', phone: '9808582323' } })).status,
      422
    );
    assert.equal(
      (await anon.req('/api/public/quick-checks', { method: 'POST', body: { kind: 'challan', vehicle_number: 'WB59D37383', phone: '12345' } })).status,
      422
    );
    assert.equal(
      (await anon.req('/api/public/quick-checks', { method: 'POST', body: { kind: 'challan', vehicle_number: 'WB59D37383', phone: '9808582323', website: 'http://spam.bot' } })).status,
      422
    );
    // Missing RC for insurance blocked
    assert.equal(
      (await anon.req('/api/public/quick-checks', { method: 'POST', body: { kind: 'insurance', vehicle_number: 'WB59HDHE', phone: '9876543210' } })).status,
      422
    );
    // Spoofed HTML-as-PDF blocked by magic-byte check
    const fakePdf = `data:application/pdf;base64,${Buffer.from('<html><script>alert(1)</script></html>').toString('base64')}`;
    assert.equal(
      (await anon.req('/api/public/quick-checks', { method: 'POST', body: { kind: 'insurance', vehicle_number: 'WB59HDHE', phone: '9876543210', rc_document: fakePdf } })).status,
      422
    );

    // 2. Valid pre-login Challan Check (with +91 prefix normalized!)
    const t0 = performance.now();
    const challanRes = await anon.req('/api/public/quick-checks', {
      method: 'POST',
      body: { kind: 'challan', vehicle_number: 'wb59d37383', phone: '+91 9808582323' },
    });
    const challanMs = performance.now() - t0;
    assert.equal(challanRes.status, 201);
    const challanReq = challanRes.data.data.request;
    assert.match(challanReq.request_code, /^QC/);
    assert.equal(challanReq.vehicle_number, 'WB59D37383');
    assert.equal(challanReq.phone_masked, '••••••2323');
    assert.equal(challanReq.has_rc, false);
    assert.equal(challanReq.rc_path, undefined);
    assert.match(challanReq.message, /WhatsApp/i);

    // Phone must be encrypted at rest in SQLite (never plaintext).
    const rawRow = srv.db.prepare('SELECT phone_enc, phone_masked FROM quick_check_requests WHERE request_code = ?').get(challanReq.request_code);
    assert.ok(rawRow.phone_enc && !rawRow.phone_enc.includes('9808582323'));
    assert.equal(rawRow.phone_masked, '••••••2323');

    // 3. Valid pre-login Insurance Check with real JPEG RC photo
    const validJpegUri = `data:image/jpeg;base64,${makeFakeValidJpegBuffer(2400).toString('base64')}`;
    const t1 = performance.now();
    const insRes = await anon.req('/api/public/quick-checks', {
      method: 'POST',
      body: { kind: 'insurance', vehicle_number: 'WB59HDHE', phone: '9876543210', rc_document: validJpegUri },
    });
    const insMs = performance.now() - t1;
    assert.equal(insRes.status, 201);
    const insReq = insRes.data.data.request;
    assert.equal(insReq.has_rc, true);
    assert.equal(insReq.phone_masked, '••••••3210');

    // 4. RBAC: unauthenticated & regular user strictly blocked from admin quick-checks & RC downloads
    assert.equal((await anon.req('/api/admin/quick-checks')).status, 401);
    await user.req('/api/auth/register', {
      method: 'POST',
      body: { name: 'Normal User', email: 'qcuser@test.local', phone: '9899911122', password: 'Password123!' },
    });
    assert.equal((await user.req('/api/admin/quick-checks')).status, 403);
    assert.equal((await user.req('/api/admin/quick-checks/2/rc')).status, 403);
    assert.equal((await user.req('/api/admin/quick-checks/2', { method: 'PATCH', body: { status: 'CONTACTED' } })).status, 403);

    // 5. Admin reads decrypted WhatsApp link, RC file with strict security headers, and updates status (CSRF-checked)
    await admin.req('/api/auth/login', {
      method: 'POST',
      body: { email: 'admin@test.local', password: 'StrongAdminPassword!123' },
    });
    const t2 = performance.now();
    const admList = await admin.req('/api/admin/quick-checks');
    const listMs = performance.now() - t2;
    assert.equal(admList.status, 200);
    assert.equal(admList.data.data.pending_count, 2);
    const admChallan = admList.data.data.requests.find((r) => r.request_code === challanReq.request_code);
    const admIns = admList.data.data.requests.find((r) => r.request_code === insReq.request_code);
    assert.equal(admChallan.phone, '9808582323');
    assert.equal(admChallan.whatsapp_url, 'https://wa.me/919808582323');
    assert.equal(admIns.has_rc, true);

    const rcFileRes = await admin.req(`/api/admin/quick-checks/${admIns.id}/rc`);
    assert.equal(rcFileRes.status, 200);
    assert.equal(rcFileRes.headers.get('x-content-type-options'), 'nosniff');
    assert.match(rcFileRes.headers.get('cache-control') || '', /no-store/i);
    assert.equal(rcFileRes.headers.get('content-type'), 'image/jpeg');

    assert.equal(
      (await admin.req(`/api/admin/quick-checks/${admChallan.id}`, { method: 'PATCH', skipCsrf: true, body: { status: 'CONTACTED' } })).status,
      403
    );
    const patchRes = await admin.req(`/api/admin/quick-checks/${admChallan.id}`, {
      method: 'PATCH',
      body: { status: 'CONTACTED', admin_note: 'Messaged on WhatsApp' },
    });
    assert.equal(patchRes.status, 200);
    assert.equal(patchRes.data.data.request.status, 'CONTACTED');

    // Alerts endpoint reports remaining pending quick check count
    const alerts = await admin.req('/api/admin/alerts');
    assert.equal(alerts.data.data.pending_quick_checks_count, 1);

    // 6. Rate limiter triggers HTTP 429 on burst (> 8 per 15 min)
    let got429 = false;
    for (let i = 0; i < 6; i += 1) {
      const r = await anon.req('/api/public/quick-checks', {
        method: 'POST',
        body: { kind: 'challan', vehicle_number: 'DL01AB1234', phone: '9808582323' },
      });
      if (r.status === 429) {
        got429 = true;
        break;
      }
    }
    assert.equal(got429, true, 'Expected public quick-check rate limiter to return HTTP 429 on burst');

    console.log(`[perf:quick-checks] challan=${challanMs.toFixed(1)}ms insurance=${insMs.toFixed(1)}ms adminList=${listMs.toFixed(1)}ms`);
  } finally {
    await srv.close();
  }
});
