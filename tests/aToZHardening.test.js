'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createTestServer } = require('./helpers');

test('A-to-Z Hardening: HPP block, prototype pollution guard, tight auth body limit (413), explicit CSP, dotfile deny, and generic error handling', async () => {
  const srv = await createTestServer();
  try {
    const c = srv.client();

    // 1. Explicit hardened CSP directives (script-src-attr 'none', worker-src 'self', manifest-src 'self', frame-ancestors 'none').
    const health = await fetch(`${srv.baseUrl}/api/health`);
    const csp = health.headers.get('content-security-policy') || '';
    assert.match(csp, /script-src-attr 'none'/);
    assert.match(csp, /worker-src 'self'/);
    assert.match(csp, /manifest-src 'self'/);
    assert.match(csp, /frame-ancestors 'none'/);
    assert.equal(health.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(health.headers.get('x-frame-options'), 'DENY');
    assert.equal(health.headers.get('x-permitted-cross-domain-policies'), 'none');
    assert.equal(health.headers.get('x-powered-by'), null);
    // Zero permissive CORS reflection.
    assert.equal(health.headers.get('access-control-allow-origin'), null);

    // 2. HTTP Parameter Pollution (duplicate query params parsed as array) rejected 400.
    const hpp = await c.req('/api/orders?status=PENDING&status=COMPLETED');
    assert.equal(hpp.status, 400);
    assert.match(String(hpp.data?.error || ''), /duplicate query/i);

    // 3. Prototype pollution keys (__proto__, constructor, prototype) rejected 400.
    const protoRaw = '{"identifier":"a@b.co","password":"Password1!","__proto__":{"role":"admin"}}';
    const protoRes = await fetch(`${srv.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: protoRaw,
    });
    assert.equal(protoRes.status, 400);

    const ctorRes = await c.req('/api/auth/login', {
      method: 'POST',
      body: { identifier: 'a@b.co', password: 'Password1!', constructor: { prototype: { isAdmin: true } } },
    });
    assert.equal(ctorRes.status, 400);

    // 4. Tight 32 KB JSON limit on unauthenticated /api/auth/* blocks oversized DoS payloads (413).
    const bigRes = await fetch(`${srv.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: 'a@b.co', password: 'x'.repeat(40000) }),
    });
    assert.equal(bigRes.status, 413);

    // 5. Malformed JSON returns clean 400 without stack traces.
    const badJson = await fetch(`${srv.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{"bad":',
    });
    assert.equal(badJson.status, 400);
    const badTxt = await badJson.text();
    assert.ok(!/node_modules|at\s+\w+\s+\(/i.test(badTxt));

    // 6. Dotfiles & sensitive paths denied strictly.
    for (const p of ['/.env', '/.git/config', '/data/sarathidesk.db', '/src/server.js', '/private_views/admin.html']) {
      const r = await fetch(`${srv.baseUrl}${p}`);
      assert.ok([403, 404].includes(r.status), `Expected 403/404 for ${p}, got ${r.status}`);
    }

    // 7. SQLi & XSS payloads in auth/search never bypass auth or leak SQL errors.
    const sqli = await c.req('/api/auth/login', {
      method: 'POST',
      body: { identifier: "' OR '1'='1' --", password: "' OR '1'='1" },
    });
    assert.ok([401, 422].includes(sqli.status));
    assert.ok(!/sqlite|syntax error|select /i.test(JSON.stringify(sqli.data || {})));
  } finally {
    await srv.close();
  }
});
