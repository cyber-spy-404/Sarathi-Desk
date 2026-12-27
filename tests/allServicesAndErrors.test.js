'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { SERVICES, CATALOG_BY_SLUG } = require('../src/data/primeapiCatalog');
const { createTestServer, makeFakeValidJpegBuffer } = require('./helpers');

const FORBIDDEN_USER_JARGON_RE = /primeapi|api\s*key|low wallet balance|not whitelisted|upstream|\[[245]\d\d\]|payment verified, but/i;

function makeParamsForService(svc, validJpegUri) {
  const params = {};
  for (const p of svc.params) {
    if (!p.required) continue;
    if (p.type === 'checkbox') {
      params[p.name] = true;
    } else if (p.type === 'multi_state') {
      params[p.name] = ['Delhi'];
    } else if (p.type === 'file') {
      params[p.name] = validJpegUri;
    } else if (p.type === 'select' && Array.isArray(p.options) && p.options.length) {
      params[p.name] = p.options[0];
    } else if (['aadhaar_number', 'aadhaar_no', 'aadhar_no', 'uid', 'uidno'].includes(p.name)) {
      params[p.name] = '234567890123';
    } else if (['pan', 'pan_no', 'pan_number'].includes(p.name)) {
      params[p.name] = 'ABCDE1234F';
    } else if (p.name === 'phoneNumber') {
      params[p.name] = '+919876543210';
    } else if (p.name === 'mobile' || p.name === 'mobile_number') {
      params[p.name] = '9876543210';
    } else if (p.name === 'ifsc') {
      params[p.name] = 'SBIN0001234';
    } else if (p.name === 'gstin') {
      params[p.name] = '27AEHFS0618D1Z9';
    } else if (p.name === 'upi_id') {
      params[p.name] = 'merchant@oksbi';
    } else if (p.name === 'state') {
      params[p.name] = ['ayushman-card-pdf', 'farmer-card-pdf-multilang', 'farmer-pdf-instant'].includes(svc.slug)
        ? 'UP'
        : 'Uttar Pradesh';
    } else if (p.name === 'state_code') {
      params[p.name] = 'S24';
    } else if (p.name === 'dob') {
      params[p.name] = '15/08/1998';
    } else if (p.name === 'vehicle_number' || p.name === 'rc_number' || p.name === 'vehicle') {
      params[p.name] = 'DL01AB1234';
    } else if (p.name === 'dl_number' || p.name === 'dl_no') {
      params[p.name] = 'DL0120201234567';
    } else if (p.name === 'epic' || p.name === 'epic_no' || p.name === 'voter_card_number') {
      params[p.name] = 'ABC1234567';
    } else if (p.name === 'ration_no' || p.name === 'ration_card_number' || p.name === 'ration_number') {
      params[p.name] = '213740322711';
    } else if (p.name === 'uan_number') {
      params[p.name] = '100900800700';
    } else if (p.name === 'account_number') {
      params[p.name] = '123456789012';
    } else if (p.name === 'order_id') {
      params[p.name] = 'ORD1234567890';
    } else if (p.name === 'ref_id') {
      params[p.name] = 'REF261226120000';
    } else if (p.name === 'file_no') {
      params[p.name] = 'DL1234567890123';
    } else if (p.name === 'application_no' || p.name === 'application_id') {
      params[p.name] = '5368219526';
    } else if (p.name === 'ca_number') {
      params[p.name] = '1020304050';
    } else if (p.name === 'app_ref_num') {
      params[p.name] = 'BRCCO/2026/12345';
    } else {
      params[p.name] = 'Rajesh Kumar';
    }
  }
  return params;
}

test('All 84 services work properly end-to-end in Sandbox mode with measured latency', async () => {
  const srv = await createTestServer();
  try {
    const user = srv.client();
    const admin = srv.client();
    await user.req('/api/auth/register', {
      method: 'POST',
      body: { name: 'All 84 Tester', email: 'all84@test.local', phone: '9899900001', password: 'Password123!' },
    });
    const uid = (await user.req('/api/auth/me')).data.data.user.id;
    await admin.req('/api/auth/login', {
      method: 'POST',
      body: { identifier: 'admin@test.local', password: 'StrongAdminPassword!123' },
    });
    await admin.req(`/api/admin/users/${uid}/wallet-adjust`, {
      method: 'POST',
      body: { type: 'credit', amount: 50000, note: 'All 84 fund' },
    });
    // Top up Sandbox PrimeAPI balance so all 84 succeed
    await admin.req('/api/admin/primeapi/sandbox-topup', { method: 'POST', body: { amount: 50000 } });

    const validJpegUri = `data:image/jpeg;base64,${makeFakeValidJpegBuffer(2400).toString('base64')}`;
    const latencies = [];
    let tested = 0;

    // 1. All 80 API services + 2 manual callback services = 82 via /api/services/:slug/execute
    for (const svc of SERVICES) {
      if (svc.customFlow === 'll_exam' || svc.customFlow === 'll_reset') continue;
      const t0 = performance.now();
      const res = await user.req(`/api/services/${svc.slug}/execute`, {
        method: 'POST',
        body: { params: makeParamsForService(svc, validJpegUri) },
      });
      latencies.push(performance.now() - t0);
      assert.equal(res.status, 200, `${svc.slug} failed (${res.status}): ${res.data?.error}`);
      assert.equal(res.data.status, true);
      if (svc.responseType === 'pdf' && !['msme-pdf', 'aadhaar-manual-old-aio'].includes(svc.slug)) {
        assert.equal(res.data.data.order.has_file, true, `${svc.slug} expected PDF`);
        assert.equal(res.data.data.order.file_mime, 'application/pdf');
      }
      if (svc.customFlow === 'manual_callback') {
        assert.equal(res.data.data.order.status, 'PENDING');
      }
      tested += 1;
    }

    // 2. Dedicated LL Exam Pass service (#84 — Automatic API Exam)
    const llT0 = performance.now();
    const llRes = await user.req('/api/orders', {
      method: 'POST',
      body: { application_id: '5368219526', dob: '15/08/1998', password: 'AB12CD', state: 'Uttar Pradesh', photo: validJpegUri, mode: 'api' },
    });
    latencies.push(performance.now() - llT0);
    assert.equal(llRes.status, 201);
    assert.equal(llRes.data.data.order.order_status, 'PENDING');
    tested += 1;

    // 2b. Dedicated LL Exam Manual service (#85 — Manual Exam)
    const llManT0 = performance.now();
    const llManRes = await user.req('/api/orders', {
      method: 'POST',
      body: { application_id: '5368219527', dob: '15/08/1998', password: 'EF34GH', state: 'Uttar Pradesh', photo: validJpegUri, mode: 'manual' },
    });
    latencies.push(performance.now() - llManT0);
    assert.equal(llManRes.status, 201);
    assert.equal(llManRes.data.data.order.order_status, 'PENDING');
    tested += 1;

    // 3. Dedicated LL Exam Password Reset service (#86)
    const rstT0 = performance.now();
    const rstRes = await user.req(`/api/orders/${llRes.data.data.order.id}/password-reset`, { method: 'POST' });
    latencies.push(performance.now() - rstT0);
    assert.equal(rstRes.status, 201);
    assert.equal(rstRes.data.data.reset.status, 'SENT');
    tested += 1;

    assert.equal(tested, 86);
    assert.equal(SERVICES.length, 86);

    latencies.sort((a, b) => a - b);
    const totalMs = latencies.reduce((a, b) => a + b, 0);
    const p50 = latencies[Math.floor(latencies.length * 0.5)].toFixed(2);
    const p95 = latencies[Math.floor(latencies.length * 0.95)].toFixed(2);
    const p99 = latencies[Math.floor(latencies.length * 0.99)].toFixed(2);
    console.log(`[perf:all-84] count=${tested} total=${totalMs.toFixed(0)}ms p50=${p50}ms p95=${p95}ms p99=${p99}ms`);
  } finally {
    await srv.close();
  }
});

test('User-friendly error messages across all HTTP codes never leak vendor/API jargon while keeping admin logs intact', async () => {
  const srv = await createTestServer();
  try {
    const user = srv.client();
    const admin = srv.client();
    await user.req('/api/auth/register', {
      method: 'POST',
      body: { name: 'Error UX User', email: 'errux@test.local', phone: '9899900002', password: 'Password123!' },
    });
    const uid = (await user.req('/api/auth/me')).data.data.user.id;
    await admin.req('/api/auth/login', {
      method: 'POST',
      body: { identifier: 'admin@test.local', password: 'StrongAdminPassword!123' },
    });
    await admin.req(`/api/admin/users/${uid}/wallet-adjust`, {
      method: 'POST',
      body: { type: 'credit', amount: 1000, note: 'Error UX fund' },
    });

    // 1. Catalog service errors (202, 400, 401, 402, 403, 404, 409, 410, 422, 429, 500, 502, 503)
    const origExec = srv.primeApi.executeCatalogService;
    const cases = [
      [202, 'PDF still preparing upstream'],
      [400, 'Invalid record upstream'],
      [401, 'Invalid API key on PrimeAPI'],
      [402, 'Low wallet balance in PrimeAPI account.'],
      [403, 'IP not whitelisted on PrimeAPI'],
      [404, 'Not found'],
      [409, 'Duplicate request'],
      [410, 'Session expired'],
      [422, 'Invalid data: vehicle_number is not in the correct format'],
      [429, 'Rate limit exceeded'],
      [500, 'Internal billing error'],
      [502, 'PrimeAPI returned an unexpected redirect'],
      [503, 'PrimeAPI server busy'],
    ];

    for (const [code, rawMsg] of cases) {
      srv.primeApi.executeCatalogService = async () => ({
        ok: false,
        httpStatus: code,
        code,
        message: rawMsg,
      });
      const r = await user.req('/api/services/rc-details-s7/execute', {
        method: 'POST',
        body: { params: { vehicle_number: 'DL01AB1234' } },
      });
      assert.equal(r.status, code);
      assert.equal(
        FORBIDDEN_USER_JARGON_RE.test(r.data.error),
        false,
        `Catalog error leaked jargon for ${code}: ${r.data.error}`
      );
      assert.match(r.data.error, /₹10\.00.*refunded/i, `Missing clear refund confirmation for ${code}: ${r.data.error}`);
      assert.equal(
        FORBIDDEN_USER_JARGON_RE.test(r.data.data.order.primeapi_message || ''),
        false,
        `Order primeapi_message leaked jargon for ${code}: ${r.data.data.order.primeapi_message}`
      );
    }
    srv.primeApi.executeCatalogService = origExec;

    // 2. LL Exam Pass 409 (auto-refunded) & 402/503 (held safely for retry)
    const origSubmit = srv.primeApi.submitLlExamPass;
    srv.primeApi.submitLlExamPass = async () => ({
      ok: false,
      httpStatus: 409,
      code: 409,
      message: 'An order for this application already exists. Nothing was charged.',
    });
    const ll409 = await user.req('/api/orders', {
      method: 'POST',
      body: { application_id: '5771733726', dob: '15/09/1999', password: 'AB12CD', state: 'Uttar Pradesh' },
    });
    assert.equal(ll409.status, 409);
    assert.equal(FORBIDDEN_USER_JARGON_RE.test(ll409.data.error), false, `LL 409 leaked jargon: ${ll409.data.error}`);
    assert.match(ll409.data.error, /already.*(active|progress|completed)|already exists/i);
    assert.match(ll409.data.error, /₹100\.00.*refunded/i);

    srv.primeApi.submitLlExamPass = async () => ({
      ok: false,
      httpStatus: 402,
      code: 402,
      message: 'Low wallet balance in PrimeAPI account.',
    });
    const ll402 = await user.req('/api/orders', {
      method: 'POST',
      body: { application_id: '5771733727', dob: '15/09/1999', password: 'AB12CD', state: 'Uttar Pradesh' },
    });
    assert.equal(ll402.status, 201);
    assert.equal(FORBIDDEN_USER_JARGON_RE.test(ll402.data.dispatch_error || ''), false, `LL 402 leaked jargon: ${ll402.data.dispatch_error}`);
    // Admin still retains raw diagnostic message!
    const admOrders = await admin.req('/api/admin/orders');
    const admRow = admOrders.data.data.orders.find((o) => o.application_id === '5771733727');
    assert.match(admRow.primeapi_last_error, /\[402\]/);
    srv.primeApi.submitLlExamPass = origSubmit;

    // 3. Offline catalog service message hides vendor name
    const origResolve = CATALOG_BY_SLUG.get('rc-details-s7');
    assert.ok(origResolve);
    await admin.req('/api/admin/services/rc-details-s7', { method: 'PATCH', body: { is_enabled: false } });
    srv.db.prepare('UPDATE service_settings SET upstream_available = 0, admin_disabled = 0 WHERE slug = ?').run('rc-details-s7');
    const { invalidateServiceOverridesCache } = require('../src/db');
    invalidateServiceOverridesCache(srv.db);
    const off = await user.req('/api/services/rc-details-s7/execute', {
      method: 'POST',
      body: { params: { vehicle_number: 'DL01AB1234' } },
    });
    assert.equal(off.status, 403);
    assert.equal(FORBIDDEN_USER_JARGON_RE.test(off.data.error), false, `Offline msg leaked jargon: ${off.data.error}`);
  } finally {
    await srv.close();
  }
});
