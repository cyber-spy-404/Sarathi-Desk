'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createTestServer } = require('./helpers');

test('Per-user service charge overrides: RBAC/CSRF, validation, catalog isolation, LL/Reset/Quick execution, refund, mass-assignment defense & reset', async () => {
  const srv = await createTestServer();
  try {
    const anon = srv.client();
    const userA = srv.client();
    const userB = srv.client();
    const admin = srv.client();

    await userA.req('/api/auth/register', {
      method: 'POST',
      body: { name: 'VIP User A', email: 'vipa@test.local', phone: '9855500001', password: 'Password123!' },
    });
    await userB.req('/api/auth/register', {
      method: 'POST',
      body: { name: 'Regular User B', email: 'regb@test.local', phone: '9855500002', password: 'Password123!' },
    });
    const userAId = (await userA.req('/api/auth/me')).data.data.user.id;
    await admin.req('/api/auth/login', {
      method: 'POST',
      body: { identifier: 'admin@test.local', password: 'StrongAdminPassword!123' },
    });

    // 1. RBAC & CSRF guards
    assert.equal((await anon.req(`/api/admin/users/${userAId}/service-prices`)).status, 401);
    assert.equal((await userA.req(`/api/admin/users/${userAId}/service-prices`)).status, 403);
    assert.equal(
      (await userA.req(`/api/admin/users/${userAId}/service-prices/rc-details-s7`, { method: 'PUT', body: { retail_price_inr: 5 } })).status,
      403
    );
    assert.equal(
      (await admin.req(`/api/admin/users/${userAId}/service-prices/rc-details-s7`, { method: 'PUT', skipCsrf: true, body: { retail_price_inr: 15 } })).status,
      403
    );
    assert.equal(
      (await admin.req(`/api/admin/users/${userAId}/service-prices/rc-details-s7`, { method: 'DELETE', skipCsrf: true })).status,
      403
    );

    // 2. Strict validation (bad user ID, unknown slug, out-of-range prices)
    assert.equal((await admin.req('/api/admin/users/abc/service-prices')).status, 400);
    assert.equal((await admin.req('/api/admin/users/99999/service-prices')).status, 404);
    assert.equal(
      (await admin.req(`/api/admin/users/${userAId}/service-prices/not-a-real-service`, { method: 'PUT', body: { retail_price_inr: 15 } })).status,
      404
    );
    for (const badPrice of [-1, -0.01, 50001, 'free', NaN]) {
      assert.equal(
        (await admin.req(`/api/admin/users/${userAId}/service-prices/rc-details-s7`, { method: 'PUT', body: { retail_price_inr: badPrice } })).status,
        422,
        `Expected 422 for price ${String(badPrice)}`
      );
    }

    // 3. Admin sets custom per-service prices ONLY for User A:
    //    rc-details-s7 = ₹12 (global ₹10), pan-to-name-dob-s7 = ₹18 (global ₹10),
    //    ll-exam-pass = ₹75 (global ₹100), ll-exam-pass-password-reset = ₹10 (global ₹20)
    const setRc = await admin.req(`/api/admin/users/${userAId}/service-prices/rc-details-s7`, {
      method: 'PUT',
      body: { retail_price_inr: 12 },
    });
    assert.equal(setRc.status, 200);
    assert.equal(setRc.data.data.custom_price_inr, 12);

    assert.equal(
      (await admin.req(`/api/admin/users/${userAId}/service-prices/pan-to-name-dob-s7`, { method: 'PUT', body: { retail_price_inr: 18 } })).status,
      200
    );
    assert.equal(
      (await admin.req(`/api/admin/users/${userAId}/service-prices/ll-exam-pass`, { method: 'PUT', body: { retail_price_inr: 75 } })).status,
      200
    );
    assert.equal(
      (await admin.req(`/api/admin/users/${userAId}/service-prices/ll-exam-pass-password-reset`, { method: 'PUT', body: { retail_price_inr: 10 } })).status,
      200
    );

    // Admin Users list surfaces custom_price_count = 4 for User A and 0 for User B
    const usersList = (await admin.req('/api/admin/users')).data.data.users;
    assert.equal(usersList.find((u) => u.id === userAId).custom_price_count, 4);

    // Admin GET user service prices shows wholesale, global, custom, effective & margin
    const admPrices = (await admin.req(`/api/admin/users/${userAId}/service-prices`)).data.data.services;
    const rcRow = admPrices.find((s) => s.slug === 'rc-details-s7');
    assert.equal(rcRow.global_price_inr, 10);
    assert.equal(rcRow.custom_price_inr, 12);
    assert.equal(rcRow.effective_price_inr, 12);
    assert.equal(rcRow.margin_inr, 8); // 12 - 4 wholesale

    // 4. Catalog & /api/config isolation: User A sees custom prices (zero wholesale leak), User B & anon see global!
    const findSvc = (catRes, slug) => {
      for (const c of catRes.data.data.categories) {
        const hit = c.services.find((s) => s.slug === slug);
        if (hit) return hit;
      }
      return null;
    };
    const catA = await userA.req('/api/services/catalog');
    const catB = await userB.req('/api/services/catalog');
    const catAnon = await anon.req('/api/services/catalog');
    assert.equal(findSvc(catA, 'rc-details-s7').retailPriceInr, 12);
    assert.equal(findSvc(catA, 'rc-details-s7').isCustomUserPrice, true);
    assert.equal(findSvc(catA, 'rc-details-s7').wholesalePriceInr, undefined);
    assert.equal(findSvc(catB, 'rc-details-s7').retailPriceInr, 10);
    assert.equal(findSvc(catAnon, 'rc-details-s7').retailPriceInr, 10);

    assert.equal((await userA.req('/api/config')).data.data.ll_exam_price_inr, 75);
    assert.equal((await userA.req('/api/config')).data.data.password_reset_price_inr, 10);
    assert.equal((await userB.req('/api/config')).data.data.ll_exam_price_inr, 100);
    assert.equal((await userB.req('/api/config')).data.data.password_reset_price_inr, 20);
    assert.equal((await anon.req('/api/config')).data.data.ll_exam_price_inr, 100);

    // 5. Fund User A & User B wallets with ₹500 each
    for (const cli of [userA, userB]) {
      const top = await cli.req('/api/wallet/topups', { method: 'POST', body: { amount: 500 } });
      const tid = top.data.data.topup.id;
      await cli.req(`/api/wallet/topups/${tid}/utr`, {
        method: 'POST',
        body: { utr: cli === userA ? '811111111111' : '822222222222' },
      });
      await admin.req(`/api/admin/wallet-topups/${tid}/approve`, { method: 'POST' });
    }

    // 6. Quick service execution uses User A's custom ₹12 (ignores client-tampered price!) & User B pays global ₹10
    const execA = await userA.req('/api/services/rc-details-s7/execute', {
      method: 'POST',
      body: { params: { vehicle_number: 'DL01AB1234' }, price_charged_inr: 1, retail_price_inr: 1 },
    });
    assert.equal(execA.status, 200);
    assert.equal(execA.data.data.order.price_charged_inr, 12);
    assert.equal(execA.data.data.wallet_balance_inr, 488);

    const execB = await userB.req('/api/services/rc-details-s7/execute', {
      method: 'POST',
      body: { params: { vehicle_number: 'DL01AB1235' } },
    });
    assert.equal(execB.status, 200);
    assert.equal(execB.data.data.order.price_charged_inr, 10);
    assert.equal(execB.data.data.wallet_balance_inr, 490);

    // 7. Failed quick service auto-refunds exact custom ₹18 to User A!
    srv.db.prepare('UPDATE mock_primeapi_wallet SET balance_inr = 0 WHERE id = 1').run();
    const failA = await userA.req('/api/services/pan-to-name-dob-s7/execute', {
      method: 'POST',
      body: { params: { pan: 'ABCDE1234F' } },
    });
    assert.equal(failA.status, 402);
    assert.equal(failA.data.data.order.price_charged_inr, 18);
    assert.equal(failA.data.data.wallet_balance_inr, 488);
    srv.db.prepare('UPDATE mock_primeapi_wallet SET balance_inr = 500 WHERE id = 1').run();

    // 8. LL Exam Pass & Password Reset enforce per-user ₹75/₹10 for User A vs ₹100/₹20 for User B (deducted immediately from wallet!)
    const ordA = await userA.req('/api/orders', {
      method: 'POST',
      body: { application_id: '6111111111', dob: '12/05/1998', password: 'AB12CD', state: 'Delhi', price_charged_inr: 1 },
    });
    assert.equal(ordA.status, 201);
    assert.equal(ordA.data.data.payment, null);
    assert.equal(ordA.data.data.order.price_charged_inr, 75);
    assert.equal(ordA.data.data.wallet_balance_inr, 413);
    assert.equal((await userA.req('/api/wallet')).data.data.balance_inr, 413);

    const rstA = await userA.req(`/api/orders/${ordA.data.data.order.id}/password-reset`, { method: 'POST' });
    assert.equal(rstA.status, 201);
    assert.equal(rstA.data.data.payment, null);
    assert.equal(rstA.data.data.reset.price_charged_inr, 10);
    assert.equal(rstA.data.data.reset.status, 'SENT');
    assert.equal(rstA.data.data.wallet_balance_inr, 403);

    const ordB = await userB.req('/api/orders', {
      method: 'POST',
      body: { application_id: '6222222222', dob: '12/05/1998', password: 'CD34EF', state: 'Delhi' },
    });
    assert.equal(ordB.status, 201);
    assert.equal(ordB.data.data.payment, null);
    assert.equal(ordB.data.data.order.price_charged_inr, 100);
    assert.equal(ordB.data.data.wallet_balance_inr, 390);

    // 9. Reset single override (rc-details-s7) & Reset All -> User A immediately reverts to global pricing!
    assert.equal((await admin.req(`/api/admin/users/${userAId}/service-prices/rc-details-s7`, { method: 'DELETE' })).status, 200);
    assert.equal(findSvc(await userA.req('/api/services/catalog'), 'rc-details-s7').retailPriceInr, 10);

    assert.equal((await admin.req(`/api/admin/users/${userAId}/service-prices`, { method: 'DELETE' })).status, 200);
    assert.equal((await userA.req('/api/config')).data.data.ll_exam_price_inr, 100);
    assert.equal((await userA.req('/api/config')).data.data.password_reset_price_inr, 20);
    assert.equal((await admin.req('/api/admin/users')).data.data.users.find((u) => u.id === userAId).custom_price_count, 0);

    // Audit log recorded changes
    const auditActions = (await admin.req('/api/admin/audit-logs')).data.data.logs.map((l) => l.action);
    assert.ok(auditActions.includes('admin.user_service_price_updated'));
    assert.ok(auditActions.includes('admin.user_service_price_reset'));
    assert.ok(auditActions.includes('admin.user_service_prices_cleared'));
  } finally {
    await srv.close();
  }
});
