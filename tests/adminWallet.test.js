'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createTestServer } = require('./helpers');

test('Admin portal exposes actual portal wallet balance + PrimeAPI balance, supports atomic user wallet top-up/adjust & sandbox PrimeAPI top-up (RBAC/CSRF/bounds)', async () => {
  const srv = await createTestServer();
  try {
    const anon = srv.client();
    const user = srv.client();
    const admin = srv.client();

    await user.req('/api/auth/register', {
      method: 'POST',
      body: { name: 'Balance User', email: 'bal@test.local', phone: '9877700011', password: 'Password123!' },
    });
    const userId = (await user.req('/api/auth/me')).data.data.user.id;
    await admin.req('/api/auth/login', {
      method: 'POST',
      body: { identifier: 'admin@test.local', password: 'StrongAdminPassword!123' },
    });

    // 1. RBAC & CSRF guards
    assert.equal((await anon.req(`/api/admin/users/${userId}/wallet-adjust`, { method: 'POST', body: { type: 'credit', amount: 100, note: 'x' } })).status, 401);
    assert.equal((await user.req(`/api/admin/users/${userId}/wallet-adjust`, { method: 'POST', body: { type: 'credit', amount: 100, note: 'x' } })).status, 403);
    assert.equal((await admin.req(`/api/admin/users/${userId}/wallet-adjust`, { method: 'POST', skipCsrf: true, body: { type: 'credit', amount: 100, note: 'x' } })).status, 403);
    assert.equal((await user.req('/api/admin/primeapi/sandbox-topup', { method: 'POST', body: { amount: 500 } })).status, 403);

    // 2. Invalid inputs rejected cleanly
    for (const bad of [{ type: 'credit', amount: 0 }, { type: 'credit', amount: -50 }, { type: 'credit', amount: 200000 }, { type: 'weird', amount: 100 }]) {
      assert.equal((await admin.req(`/api/admin/users/${userId}/wallet-adjust`, { method: 'POST', body: bad })).status, 422);
    }

    // 3. Cannot debit below ₹0
    assert.equal((await admin.req(`/api/admin/users/${userId}/wallet-adjust`, { method: 'POST', body: { type: 'debit', amount: 10, note: 'overdraft test' } })).status, 409);

    // 4. Credit ₹750 directly to user's portal wallet -> reflected in overview.kpis.total_portal_wallet_inr & wallet ledger!
    const cr = await admin.req(`/api/admin/users/${userId}/wallet-adjust`, {
      method: 'POST',
      body: { type: 'credit', amount: 750, note: 'Cash deposit verified' },
    });
    assert.equal(cr.status, 200);
    assert.equal(cr.data.data.balance_inr, 750);

    const db250 = await admin.req(`/api/admin/users/${userId}/wallet-adjust`, {
      method: 'POST',
      body: { type: 'debit', amount: 250, note: 'Manual adjustment' },
    });
    assert.equal(db250.status, 200);
    assert.equal(db250.data.data.balance_inr, 500);

    const ov1 = await admin.req('/api/admin/overview');
    assert.equal(ov1.status, 200);
    assert.equal(ov1.data.data.kpis.total_portal_wallet_inr, 500);
    assert.equal(ov1.data.data.primeapi.balance_inr, 500);
    assert.equal(ov1.data.data.primeapi.topup_url, 'https://primeapi.site/public/client/add_money');

    const ledger = (await user.req('/api/wallet')).data.data.transactions;
    assert.ok(ledger.some((t) => t.type === 'ADMIN_ADJUST' && t.amount_inr === 750));
    assert.ok(ledger.some((t) => t.type === 'ADMIN_ADJUST' && t.amount_inr === -250));

    // 5. Sandbox PrimeAPI wallet top-up works in mock mode
    const sTop = await admin.req('/api/admin/primeapi/sandbox-topup', {
      method: 'POST',
      body: { amount: 250 },
    });
    assert.equal(sTop.status, 200);
    assert.equal(sTop.data.data.balance_inr, 750);
    const ov2 = await admin.req('/api/admin/overview');
    assert.equal(ov2.data.data.primeapi.balance_inr, 750);
  } finally {
    await srv.close();
  }
});

test('Sandbox PrimeAPI top-up endpoint strictly blocked (403) when PRIMEAPI_MODE=live', async () => {
  const srv = await createTestServer({
    PRIMEAPI_MODE: 'live',
    PRIMEAPI_API_KEY: 'dummy_live_key_for_guard_test',
  });
  try {
    const admin = srv.client();
    await admin.req('/api/auth/login', {
      method: 'POST',
      body: { identifier: 'admin@test.local', password: 'StrongAdminPassword!123' },
    });
    const r = await admin.req('/api/admin/primeapi/sandbox-topup', {
      method: 'POST',
      body: { amount: 100 },
    });
    assert.equal(r.status, 403);
  } finally {
    await srv.close();
  }
});
