'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { createConfig } = require('../src/config');
const { CATALOG_BY_SLUG } = require('../src/data/primeapiCatalog');
const { createTestServer } = require('./helpers');

test('Voter Card Mobile Link routes exclusively through CodeNaxus (removed from PrimeAPI) with exact path, params, privacy stripping & auto-refund', async () => {
  const secretKey = 'CNX_TEST_SECRET_KEY_12345';
  const calls = [];
  let mode = 'success';

  const mockCnx = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    calls.push({
      method: req.method,
      pathname: u.pathname,
      query: Object.fromEntries(u.searchParams.entries()),
    });
    if (u.pathname === '/api/balance') {
      assert.equal(u.searchParams.get('api_key'), secretKey);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          data: { result: { balance: 490.0, currency: 'INR' }, status: 'success', statusCode: 200 },
          meta: { error: false, status: 'SUCCESS' },
        })
      );
      return;
    }
    assert.equal(req.method, 'GET');
    assert.equal(u.pathname, '/digtalprint/Voter/mobile_link');
    assert.equal(u.searchParams.get('apikey'), secretKey);

    if (mode === 'success') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          Status: 'Success',
          StatusCode: 100,
          message: 'Voter mobile number has been successfully linked with the EPIC record.',
          data: {
            epic_number: u.searchParams.get('epic'),
            mobile: u.searchParams.get('mobile'),
            digital_print_application_no: 'DIGITAL_PRINT_VML_APP001',
            digital_print_reference_id: 'DIGITAL_PRINT_VML_REF001',
          },
          old_balance: 500.0,
          fee: 10,
          new_balance: 490.0,
        })
      );
      return;
    }
    if (mode === 'bad_epic') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          Status: 'Failed',
          StatusCode: 400,
          message: 'Please Enter Valid EPIC Number',
          data: { status: 'error', message: 'Please Enter Valid EPIC Number' },
        })
      );
      return;
    }
    if (mode === 'leak_key') {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          Status: 'Failed',
          StatusCode: 101,
          message: `Invalid API key ${secretKey} from CodeNaxus`,
        })
      );
      return;
    }
    if (mode === 'timeout') {
      setTimeout(() => {
        if (!res.writableEnded) {
          res.writeHead(504);
          res.end('{}');
        }
      }, 1500);
    }
  });
  await new Promise((r) => mockCnx.listen(0, '127.0.0.1', r));
  const cnxPort = mockCnx.address().port;

  const srv = await createTestServer({
    CODENAXUS_MODE: 'live',
    CODENAXUS_BASE_URL: `http://127.0.0.1:${cnxPort}`,
    CODENAXUS_API_KEY: secretKey,
    CODENAXUS_TIMEOUT_MS: '600',
  });

  try {
    // 1. PrimeAPI strictly refuses to execute voter-mobile-link-instant-2.
    const svcDef = CATALOG_BY_SLUG.get('voter-mobile-link-instant-2');
    assert.equal(svcDef.provider, 'codenaxus');
    assert.equal(svcDef.wholesalePriceInr, 10);
    const blocked = await srv.primeApi.executeCatalogService(svcDef, { epic: 'ABC1234567', mobile: '9876543210' });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.code, 400);

    let primeApiCalled = false;
    const origPrimeExec = srv.primeApi.executeCatalogService;
    srv.primeApi.executeCatalogService = async (...args) => {
      primeApiCalled = true;
      return origPrimeExec(...args);
    };

    const user = srv.client();
    const admin = srv.client();
    const reg = await user.req('/api/auth/register', {
      method: 'POST',
      body: { name: 'CNX Tester', email: 'cnx@test.local', phone: '9876501111', password: 'Password123!' },
    });
    assert.equal(reg.status, 201);
    srv.db.prepare('UPDATE users SET wallet_balance_inr = 100 WHERE id = ?').run(reg.data.data.user.id);

    await admin.req('/api/auth/login', {
      method: 'POST',
      body: { email: 'admin@test.local', password: 'StrongAdminPassword!123' },
    });

    // 2. Success flow charges ₹25 retail (₹10 wholesale), calls CodeNaxus, NEVER PrimeAPI, strips billing/vendor keys & masks mobile.
    const okRes = await user.req('/api/services/voter-mobile-link-instant-2/execute', {
      method: 'POST',
      body: { params: { epic: 'ABC1234567', mobile: '9876543210' } },
    });
    assert.equal(okRes.status, 200);
    assert.equal(primeApiCalled, false, 'PrimeAPI must never be called for Voter Card Mobile Link');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].pathname, '/digtalprint/Voter/mobile_link');
    assert.equal(calls[0].query.apikey, secretKey);
    assert.equal(calls[0].query.epic, 'ABC1234567');
    assert.equal(calls[0].query.mobile, '9876543210');

    const order = okRes.data.data.order;
    assert.equal(order.status, 'SUCCESS');
    assert.equal(order.price_charged_inr, 25);
    assert.equal(okRes.data.data.wallet_balance_inr, 75);
    assert.equal(order.response_data.old_balance, undefined);
    assert.equal(order.response_data.new_balance, undefined);
    assert.equal(order.response_data.fee, undefined);
    assert.equal(order.response_data.digital_print_application_no, undefined);
    assert.equal(order.response_data.digital_print_reference_id, undefined);
    assert.equal(order.response_data.mobile, '••••••3210');
    assert.equal(order.response_data.epic_number, 'ABC1234567');
    assert.equal(order.response_data.application_no, 'DIGITAL_PRINT_VML_APP001');

    // Admin sees full wholesale cost & upstream billing audit fields.
    const admList = await admin.req('/api/admin/service-orders');
    const admOrd = admList.data.data.orders.find((o) => o.id === order.id);
    assert.equal(admOrd.wholesale_cost_inr, 10);
    assert.equal(admOrd.response_data.old_balance, 500);
    assert.equal(admOrd.response_data.fee, 10);
    assert.equal(admOrd.response_data.new_balance, 490);
    assert.equal(admOrd.response_data.mobile, '9876543210');

    // 3. Upstream 400 error refunds wallet atomically.
    mode = 'bad_epic';
    const failRes = await user.req('/api/services/voter-mobile-link-instant-2/execute', {
      method: 'POST',
      body: { params: { epic: 'INVALID99', mobile: '9876543210' } },
    });
    assert.equal(failRes.status, 400);
    assert.equal(failRes.data.data.order.status, 'REFUNDED');
    assert.equal(failRes.data.data.wallet_balance_inr, 75);
    assert.match(failRes.data.data.order.primeapi_message, /Valid EPIC/i);

    // 4. Upstream 401 never leaks API key or vendor name.
    mode = 'leak_key';
    const leakRes = await user.req('/api/services/voter-mobile-link-instant-2/execute', {
      method: 'POST',
      body: { params: { epic: 'ABC1234567', mobile: '9876543210' } },
    });
    assert.equal(leakRes.status, 401);
    assert.equal(leakRes.data.data.order.status, 'REFUNDED');
    assert.ok(!JSON.stringify(leakRes.data).includes(secretKey), 'Secret API key must never leak');
    assert.ok(!/codenaxus/i.test(leakRes.data.data.order.primeapi_message), 'Provider name must not leak to customers');

    // 5. Upstream timeout refunds wallet cleanly.
    mode = 'timeout';
    const timeoutRes = await user.req('/api/services/voter-mobile-link-instant-2/execute', {
      method: 'POST',
      body: { params: { epic: 'ABC1234567', mobile: '9876543210' } },
    });
    assert.equal(timeoutRes.status, 504);
    assert.equal(timeoutRes.data.data.order.status, 'REFUNDED');
    assert.equal(timeoutRes.data.data.wallet_balance_inr, 75);

    // 6. PrimeAPI catalog sync marking voter-mobile-link-instant-2 unavailable leaves it enabled & in API mode!
    const { SERVICES } = require('../src/data/primeapiCatalog');
    srv.primeApi.fetchServicesCatalog = async () => ({
      ok: true,
      httpStatus: 200,
      code: 200,
      services: SERVICES.filter((s) => !s.customFlow && s.provider !== 'codenaxus').map((s) => ({
        slug: s.slug,
        name: s.name,
        price: s.wholesalePriceInr,
        available: true,
      })),
    });
    assert.equal((await admin.req('/api/admin/services/sync', { method: 'POST' })).status, 200);
    const catAfterSync = (await user.req('/api/services/catalog')).data.data.categories.flatMap((c) => c.services);
    const voterAfterSync = catAfterSync.find((s) => s.slug === 'voter-mobile-link-instant-2');
    assert.equal(voterAfterSync.isEnabled, true);
    assert.equal(voterAfterSync.fulfillmentMode, 'api');
  } finally {
    await srv.close();
    await new Promise((r) => mockCnx.close(r));
  }
});

test('Production config rejects non-HTTPS CODENAXUS_BASE_URL (fail-closed)', () => {
  assert.throws(
    () =>
      createConfig({
        NODE_ENV: 'production',
        APP_SECRET: 'a'.repeat(64),
        QR_SIGNING_SECRET: 'b'.repeat(64),
        DATA_ENCRYPTION_KEY: 'c'.repeat(64),
        CODENAXUS_MODE: 'live',
        CODENAXUS_API_KEY: 'some-key',
        CODENAXUS_BASE_URL: 'http://codenaxus.xyz',
      }),
    /HTTPS/i
  );
});
