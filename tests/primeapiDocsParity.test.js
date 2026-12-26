'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { createPrimeApiClient } = require('../src/primeapi');
const { createTestServer, makeFakeValidJpegBuffer } = require('./helpers');

test('PrimeAPI liveRequest parses failover/telemetry fields, 422 errors summary, and treats code=202 as non-success', async () => {
  const srv = http.createServer((req, res) => {
    if (req.url === '/failover-ok') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          status: true,
          code: 200,
          service: 'rc-details-s7',
          ordered_service: 'rc-details-s7',
          served_by: 'rc-details-s2',
          latency_ms: 412,
          attempts: 2,
          charged: 4,
          balance: 100,
          ref_id: 'REFFO1',
          message: 'Success',
          data: { ok: true },
        })
      );
      return;
    }
    if (req.url === '/val-err') {
      res.writeHead(422, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          status: false,
          code: 422,
          message: 'Invalid data',
          errors: { state: 'must match exact state list', password: 'must be 6 alphanumeric chars' },
        })
      );
      return;
    }
    if (req.url === '/pending-202') {
      res.writeHead(202, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: true, code: 202, message: 'Still preparing PDF' }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port;

  try {
    const client = createPrimeApiClient(
      {
        primeapiMode: 'live',
        primeapiBaseUrl: `http://127.0.0.1:${port}`,
        primeapiApiKey: 'test_key_redacted',
        primeapiTimeoutMs: 5000,
      },
      null
    );

    const fo = await client.executeCatalogService({ slug: 'failover-ok', method: 'POST', params: [] }, {});
    assert.equal(fo.ok, true);
    assert.equal(fo.ordered_service, 'rc-details-s7');
    assert.equal(fo.served_by, 'rc-details-s2');
    assert.equal(fo.latency_ms, 412);
    assert.equal(fo.attempts, 2);

    const ve = await client.executeCatalogService({ slug: 'val-err', method: 'POST', params: [] }, {});
    assert.equal(ve.ok, false);
    assert.equal(ve.code, 422);
    assert.match(ve.message, /Invalid data/);
    assert.match(ve.message, /state:/);

    const p202 = await client.executeCatalogService({ slug: 'pending-202', method: 'POST', params: [] }, {});
    assert.equal(p202.ok, false);
    assert.equal(p202.code, 202);
  } finally {
    await new Promise((r) => srv.close(r));
  }
});

test('LL Exam & Password Reset auto-refund immediately on non-retryable upstream 4xx (0 charged), keep SUBMISSION_FAILED on 503', async () => {
  const srv = await createTestServer();
  try {
    const user = srv.client();
    const admin = srv.client();
    await user.req('/api/auth/register', {
      method: 'POST',
      body: { name: 'Parity User', email: 'parity@test.local', phone: '9866600001', password: 'Password123!' },
    });
    const uid = (await user.req('/api/auth/me')).data.data.user.id;
    await admin.req('/api/auth/login', {
      method: 'POST',
      body: { identifier: 'admin@test.local', password: 'StrongAdminPassword!123' },
    });
    await admin.req(`/api/admin/users/${uid}/wallet-adjust`, {
      method: 'POST',
      body: { type: 'credit', amount: 500, note: 'Parity fund' },
    });

    // 1. Upstream 422 on LL submit -> auto-refunds ₹100 immediately, order CANCELLED + REFUNDED, user can fix & resubmit!
    const origSubmit = srv.primeApi.submitLlExamPass;
    srv.primeApi.submitLlExamPass = async () => ({
      ok: false,
      httpStatus: 422,
      code: 422,
      message: 'Invalid data: state mismatch',
    });
    const rej422 = await user.req('/api/orders', {
      method: 'POST',
      body: { application_id: '8877665544', dob: '15/08/1998', password: 'AB12CD', state: 'Uttar Pradesh' },
    });
    assert.equal(rej422.status, 422);
    assert.equal(rej422.data.data.wallet_balance_inr, 500);
    assert.equal(rej422.data.data.order.order_status, 'CANCELLED');
    assert.equal(rej422.data.data.order.payment_status, 'REFUNDED');
    assert.equal(rej422.data.data.order.user_refunded, true);
    assert.match(rej422.data.error, /refunded/i);

    // 2. Upstream 503 on LL submit -> stays SUBMISSION_FAILED for admin retry (wallet remains ₹400)
    srv.primeApi.submitLlExamPass = async () => ({
      ok: false,
      httpStatus: 503,
      code: 503,
      message: 'Server busy',
    });
    const busy503 = await user.req('/api/orders', {
      method: 'POST',
      body: { application_id: '8877665544', dob: '15/08/1998', password: 'AB12CD', state: 'Uttar Pradesh' },
    });
    assert.equal(busy503.status, 201);
    assert.equal(busy503.data.data.wallet_balance_inr, 400);
    assert.equal(busy503.data.data.order.order_status, 'SUBMISSION_FAILED');
    srv.primeApi.submitLlExamPass = origSubmit;

    // 3. Valid LL submit -> PENDING (wallet ₹300), then upstream 422 on password reset -> auto-refunds ₹20 (wallet ₹300)
    const okOrd = await user.req('/api/orders', {
      method: 'POST',
      body: { application_id: '8877665545', dob: '15/08/1998', password: 'AB12CD', state: 'Uttar Pradesh' },
    });
    assert.equal(okOrd.status, 201);
    assert.equal(okOrd.data.data.wallet_balance_inr, 300);

    const origReset = srv.primeApi.resetLlExamPassPassword;
    srv.primeApi.resetLlExamPassPassword = async () => ({
      ok: false,
      httpStatus: 422,
      code: 422,
      message: 'Wrong application number',
    });
    const rstFail = await user.req(`/api/orders/${okOrd.data.data.order.id}/password-reset`, { method: 'POST' });
    assert.equal(rstFail.status, 422);
    assert.equal(rstFail.data.data.wallet_balance_inr, 300);
    assert.equal(rstFail.data.data.reset.status, 'REJECTED');
    assert.equal(rstFail.data.data.reset.payment_status, 'REFUNDED');
    assert.match(rstFail.data.error, /refunded/i);
    srv.primeApi.resetLlExamPassPassword = origReset;

    // 4. Screenshot strips optional data-URI prefix + whitespace while still verifying magic bytes
    await admin.req(`/api/admin/orders/${okOrd.data.data.order.id}/simulate-status`, {
      method: 'POST',
      body: { status: 'COMPLETED' },
    });
    srv.db.prepare('UPDATE orders SET screenshot_path = NULL WHERE id = ?').run(okOrd.data.data.order.id);
    const jpegBuf = makeFakeValidJpegBuffer(2400);
    srv.primeApi.getLlExamPassScreenshot = async () => ({
      ok: true,
      httpStatus: 200,
      data: {
        mime_type: 'image/jpeg',
        screenshot_base64: `data:image/jpeg;base64,${jpegBuf.toString('base64').replace(/(.{40})/g, '$1\n')}`,
      },
    });
    const shot = await user.req(`/api/orders/${okOrd.data.data.order.id}/screenshot`);
    assert.equal(shot.status, 200);
    assert.equal(shot.headers.get('content-type'), 'image/jpeg');
  } finally {
    await srv.close();
  }
});
