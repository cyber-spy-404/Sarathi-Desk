'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createTestServer } = require('./helpers');

test('Forgot Password flow: non-enumerating, hashed single-use token, blocks admin reset, revokes sessions, rejects replay', async () => {
  const srv = await createTestServer();
  try {
    const user = srv.client();
    const anon = srv.client();
    const admin = srv.client();

    const reg = await user.req('/api/auth/register', {
      method: 'POST',
      body: {
        name: 'Reset Tester',
        email: 'reset@test.local',
        phone: '9833300001',
        password: 'OldPassword!123',
      },
    });
    assert.equal(reg.status, 201);
    const userId = reg.data.data.user.id;

    await admin.req('/api/auth/login', {
      method: 'POST',
      body: { identifier: 'admin@test.local', password: 'StrongAdminPassword!123' },
    });

    // Reset page sets no-referrer & no-store headers to protect URL tokens
    const pageRes = await anon.req('/reset-password');
    assert.equal(pageRes.status, 200);
    assert.equal(pageRes.headers.get('referrer-policy'), 'no-referrer');
    assert.equal(pageRes.headers.get('cache-control'), 'no-store');

    // Non-enumerating responses: existing user, missing email, and admin email all return identical 200 shape (no token leaked!)
    const fUser = await anon.req('/api/auth/forgot-password', {
      method: 'POST',
      body: { identifier: 'reset@test.local' },
    });
    const fMissing = await anon.req('/api/auth/forgot-password', {
      method: 'POST',
      body: { identifier: 'nobody@test.local' },
    });
    const fAdmin = await anon.req('/api/auth/forgot-password', {
      method: 'POST',
      body: { identifier: 'admin@test.local' },
    });
    assert.equal(fUser.status, 200);
    assert.equal(fMissing.status, 200);
    assert.equal(fAdmin.status, 200);
    assert.deepEqual(fUser.data, fMissing.data);
    assert.deepEqual(fUser.data, fAdmin.data);

    // Only the regular user got a hashed token row (zero token for admin!)
    const rows = srv.db.prepare('SELECT user_id, token_hash FROM password_reset_tokens').all();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].user_id, userId);

    // RBAC: regular user cannot call admin reset-link endpoint; admin cannot issue link for admin account
    assert.equal((await user.req(`/api/admin/users/${userId}/reset-link`, { method: 'POST' })).status, 403);
    assert.equal((await admin.req('/api/admin/users/1/reset-link', { method: 'POST' })).status, 403);

    // Admin generates single-use reset link for regular user (invalidates prior unused token)
    const linkRes = await admin.req(`/api/admin/users/${userId}/reset-link`, { method: 'POST' });
    assert.equal(linkRes.status, 200);
    const urlObj = new URL(linkRes.data.data.reset_url);
    const rawToken = urlObj.searchParams.get('token');
    assert.ok(rawToken && rawToken.length >= 32);

    // Raw token is NOT stored in SQLite (only SHA-256 hash)
    const stored = srv.db.prepare('SELECT token_hash FROM password_reset_tokens').all();
    assert.equal(stored.length, 1);
    assert.notEqual(stored[0].token_hash, rawToken);

    // Check endpoint validates token cleanly without leaking email/phone
    const chkOk = await anon.req(`/api/auth/reset-password/check?token=${encodeURIComponent(rawToken)}`);
    assert.equal(chkOk.status, 200);
    assert.equal(chkOk.data.data.valid, true);
    assert.equal(JSON.stringify(chkOk.data).includes('reset@test.local'), false);
    assert.equal((await anon.req('/api/auth/reset-password/check?token=bogus_token')).status, 400);

    // Reject weak or mismatched passwords
    assert.equal(
      (await anon.req('/api/auth/reset-password', { method: 'POST', body: { token: rawToken, password: 'short', confirm_password: 'short' } })).status,
      422
    );
    assert.equal(
      (await anon.req('/api/auth/reset-password', { method: 'POST', body: { token: rawToken, password: 'NewPassword!456', confirm_password: 'Different!456' } })).status,
      422
    );

    // Complete password reset
    const done = await anon.req('/api/auth/reset-password', {
      method: 'POST',
      body: { token: rawToken, password: 'NewPassword!456', confirm_password: 'NewPassword!456' },
    });
    assert.equal(done.status, 200);

    // Replaying same token fails (single-use)
    assert.equal(
      (await anon.req('/api/auth/reset-password', { method: 'POST', body: { token: rawToken, password: 'AnotherPassword!789', confirm_password: 'AnotherPassword!789' } })).status,
      400
    );

    // Prior session cookie was revoked automatically!
    const meAfter = await user.req('/api/auth/me');
    assert.equal(meAfter.data.data.authenticated, false);

    // Old password rejected, new password succeeds
    assert.equal(
      (await anon.req('/api/auth/login', { method: 'POST', body: { identifier: 'reset@test.local', password: 'OldPassword!123' } })).status,
      401
    );
    assert.equal(
      (await anon.req('/api/auth/login', { method: 'POST', body: { identifier: 'reset@test.local', password: 'NewPassword!456' } })).status,
      200
    );
  } finally {
    await srv.close();
  }
});
