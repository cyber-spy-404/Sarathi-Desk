'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createTestServer } = require('./helpers');
const { resolveTelegramConfig, redactTelegramSecrets } = require('../src/services/telegram/telegram.config');
const { formatTelegramMessage, escapeTelegramHtml } = require('../src/services/telegram/telegram.formatter');
const { createTelegramService } = require('../src/services/telegram/telegram.service');
const { createWalletService } = require('../src/services/wallet');

const FAKE_TOKEN = '1234567890:AAFakeTestTokenForUnitTests_1234567890';
const ADMIN_1 = '111111111';
const ADMIN_2 = '222222222';

function makeTgConfig(baseConfig, overrides = {}) {
  return {
    ...baseConfig,
    telegram: {
      botToken: FAKE_TOKEN,
      adminChatIdsRaw: `${ADMIN_1},${ADMIN_2}`,
      timeoutMs: 2000,
      maxRetries: 3,
      ...overrides,
    },
  };
}

test('Telegram config validation, secret redaction, and HTML escaping work safely', () => {
  const valid = resolveTelegramConfig({
    telegram: { botToken: FAKE_TOKEN, adminChatIdsRaw: `${ADMIN_1}, ${ADMIN_2}, ${ADMIN_1}, bad_id` },
  });
  assert.equal(valid.enabled, true);
  assert.deepEqual(valid.adminChatIds, [ADMIN_1, ADMIN_2]);
  assert.equal(valid.invalidCount, 1);
  assert.match(valid.configIssue, /invalid admin chat ID/i);

  const badToken = resolveTelegramConfig({ telegram: { botToken: 'not-a-valid-token', adminChatIdsRaw: ADMIN_1 } });
  assert.equal(badToken.enabled, false);
  assert.equal(badToken.token, '');
  assert.match(badToken.configIssue, /invalid/i);

  const badChats = resolveTelegramConfig({ telegram: { botToken: FAKE_TOKEN, adminChatIdsRaw: 'abc,xyz' } });
  assert.equal(badChats.enabled, false);
  assert.match(badChats.configIssue, /only invalid/i);

  // Token redaction
  const leaked = `POST https://api.telegram.org/bot${FAKE_TOKEN}/sendMessage failed`;
  const clean = redactTelegramSecrets(leaked, FAKE_TOKEN);
  assert.equal(clean.includes(FAKE_TOKEN), false);
  assert.ok(clean.includes('[REDACTED_TOKEN]'));

  // HTML escaping prevents Telegram markup injection / XSS
  assert.equal(escapeTelegramHtml('<script>alert("x")</script> & <b>'), '&lt;script&gt;alert("x")&lt;/script&gt; &amp; &lt;b&gt;');
  const msg = formatTelegramMessage({
    title: 'NEW WEBSITE REQUEST',
    requestId: '#1025',
    customerName: '<b>Rahim</b>',
    customerMobile: '9876543210',
    service: 'New Application & <Test>',
    status: 'Pending',
    amountInr: 500,
    adminUrl: 'https://amarsarathi.store/admin',
  });
  assert.ok(msg.includes('&lt;b&gt;Rahim&lt;/b&gt;'));
  assert.ok(msg.includes('New Application &amp; &lt;Test&gt;'));
  assert.ok(msg.includes('₹500.00'));
  assert.ok(msg.includes('Open Admin Console'));
  // Reject non-HTTPS non-localhost admin link
  const unsafeLinkMsg = formatTelegramMessage({ requestId: '#1', adminUrl: 'javascript:alert(1)' });
  assert.equal(unsafeLinkMsg.includes('javascript:'), false);
});

test('Telegram dual-admin delivery: both succeed, partial failure isolation, both fail, timeout, 429 retry, dedupe, and DB persistence', async () => {
  const srv = await createTestServer();
  try {
    // 1. Both admins succeed independently and concurrently.
    const calls = [];
    const tgBoth = createTelegramService(srv.db, makeTgConfig(srv.config), {
      fetchImpl: async (url, opts) => {
        const body = JSON.parse(opts.body);
        calls.push({ url, chatId: body.chat_id, text: body.text });
        return { ok: true, status: 200, json: async () => ({ ok: true, result: { message_id: calls.length + 100 } }) };
      },
    });
    const res1 = await tgBoth.sendTelegramNotifications({
      dedupeKey: 'req:both-1',
      requestType: 'manual_order',
      requestId: 'SV1001',
      customerName: 'Rahim',
      customerMobile: '9876543210',
      service: 'New Application',
      status: 'Pending',
    });
    assert.equal(res1.sent, 2);
    assert.equal(res1.failed, 0);
    assert.deepEqual(calls.map((c) => c.chatId).sort(), [ADMIN_1, ADMIN_2]);

    // Disallowed/noisy notification types are strictly muted from Telegram (0 API calls, 0 DB rows).
    for (const mutedType of [
      'service_order',
      'order_outcome',
      'low_balance',
      'provider_paused',
      'system_alert',
      'admin_security',
      'submission_failed',
      'payment_request',
      '',
    ]) {
      const mutedRes = await tgBoth.sendTelegramNotifications({
        dedupeKey: `muted:${mutedType || 'empty'}`,
        requestType: mutedType,
        requestId: 'MUTED-1',
      });
      assert.equal(mutedRes.skipped, true, `${mutedType || 'empty'} must be skipped`);
      assert.equal(mutedRes.filtered, true, `${mutedType || 'empty'} must be filtered`);
    }
    assert.equal(calls.length, 2, 'Muted types must never call Telegram API');
    assert.equal(
      srv.db.prepare("SELECT COUNT(*) AS c FROM telegram_notifications WHERE request_ref = 'MUTED-1'").get().c,
      0,
      'Muted types must never create telegram_notifications rows'
    );

    // Duplicate submission with identical dedupeKey does NOT resend.
    const dupRes = await tgBoth.sendTelegramNotifications({
      dedupeKey: 'req:both-1',
      requestType: 'manual_order',
      requestId: 'SV1001',
    });
    assert.equal(dupRes.duplicate, true);
    assert.equal(calls.length, 2);

    // 2. Admin 1 fails (403 blocked), Admin 2 STILL receives message!
    const tgFail1 = createTelegramService(srv.db, makeTgConfig(srv.config), {
      fetchImpl: async (_url, opts) => {
        const { chat_id } = JSON.parse(opts.body);
        if (chat_id === ADMIN_1) {
          return { ok: false, status: 403, json: async () => ({ ok: false, description: 'Forbidden: bot was blocked by the user' }) };
        }
        return { ok: true, status: 200, json: async () => ({ ok: true, result: { message_id: 202 } }) };
      },
    });
    const resFail1 = await tgFail1.sendTelegramNotifications({ dedupeKey: 'req:fail-1', requestType: 'manual_order', requestId: 'SV1002' });
    assert.equal(resFail1.sent, 1);
    assert.equal(resFail1.failed, 1);
    const fail1Row = srv.db.prepare("SELECT status, last_error FROM telegram_notifications WHERE dedupe_key = 'req:fail-1' AND chat_id = ?").get(ADMIN_1);
    assert.equal(fail1Row.status, 'FAILED');
    assert.match(fail1Row.last_error, /blocked/i);

    // 3. Admin 2 fails (400 chat not found), Admin 1 STILL receives message!
    const tgFail2 = createTelegramService(srv.db, makeTgConfig(srv.config), {
      fetchImpl: async (_url, opts) => {
        const { chat_id } = JSON.parse(opts.body);
        if (chat_id === ADMIN_2) {
          return { ok: false, status: 400, json: async () => ({ ok: false, description: 'Bad Request: chat not found' }) };
        }
        return { ok: true, status: 200, json: async () => ({ ok: true, result: { message_id: 301 } }) };
      },
    });
    const resFail2 = await tgFail2.sendTelegramNotifications({ dedupeKey: 'req:fail-2', requestType: 'manual_order', requestId: 'SV1003' });
    assert.equal(resFail2.sent, 1);
    assert.equal(resFail2.failed, 1);

    // 4. Both fail with timeout (AbortError) -> persisted as RETRYING, then retried cleanly on sweep!
    let mode = 'timeout';
    const tgRetry = createTelegramService(srv.db, makeTgConfig(srv.config), {
      fetchImpl: async () => {
        if (mode === 'timeout') {
          const err = new Error('aborted');
          err.name = 'AbortError';
          throw err;
        }
        if (mode === '429') {
          return { ok: false, status: 429, json: async () => ({ ok: false, description: 'Too Many Requests', parameters: { retry_after: 5 } }) };
        }
        return { ok: true, status: 200, json: async () => ({ ok: true, result: { message_id: 555 } }) };
      },
    });
    const resTimeout = await tgRetry.sendTelegramNotifications({ dedupeKey: 'req:retry-1', requestType: 'manual_order', requestId: 'SV1004' });
    assert.equal(resTimeout.sent, 0);
    assert.equal(resTimeout.failed, 2);
    const retryingRows = srv.db.prepare("SELECT * FROM telegram_notifications WHERE dedupe_key = 'req:retry-1'").all();
    assert.equal(retryingRows.every((r) => r.status === 'RETRYING' && /timed out/i.test(r.last_error)), true);

    // Force next_attempt_at to past and hit 429 first -> stays RETRYING with attempt_count = 2.
    const pastIso = new Date(Date.now() - 5000).toISOString();
    srv.db.prepare("UPDATE telegram_notifications SET next_attempt_at = ? WHERE dedupe_key = 'req:retry-1'").run(pastIso);
    mode = '429';
    const sweep429 = await tgRetry.processDueRetries();
    assert.equal(sweep429.processed, 2);
    assert.equal(sweep429.failed, 2);
    assert.equal(srv.db.prepare("SELECT attempt_count FROM telegram_notifications WHERE dedupe_key = 'req:retry-1' LIMIT 1").get().attempt_count, 2);

    // Recover upstream -> retry sweep delivers both cleanly!
    srv.db.prepare("UPDATE telegram_notifications SET next_attempt_at = ? WHERE dedupe_key = 'req:retry-1'").run(pastIso);
    mode = 'ok';
    const sweepOk = await tgRetry.processDueRetries();
    assert.equal(sweepOk.processed, 2);
    assert.equal(sweepOk.sent, 2);

    // 5. Token leak protection when API echoes token in error string.
    const tgLeak = createTelegramService(srv.db, makeTgConfig(srv.config), {
      fetchImpl: async () => ({
        ok: false,
        status: 401,
        json: async () => ({ ok: false, description: `Unauthorized for bot ${FAKE_TOKEN}` }),
      }),
    });
    await tgLeak.sendTelegramNotifications({ dedupeKey: 'req:leak-1', requestType: 'manual_order', requestId: 'SV1005' });
    const leakRow = srv.db.prepare("SELECT last_error FROM telegram_notifications WHERE dedupe_key = 'req:leak-1' LIMIT 1").get();
    assert.equal(leakRow.last_error.includes(FAKE_TOKEN), false);
    assert.ok(leakRow.last_error.includes('[REDACTED_TOKEN]'));

    // 6. Database persistence succeeds even when Telegram is completely down during Wallet Top-Up creation!
    const userClient = srv.client();
    await userClient.req('/api/auth/register', {
      method: 'POST',
      body: { name: 'Offline Tg User', email: 'offtg@test.local', phone: '9876543999', password: 'Password123!' },
    });
    const uid = (await userClient.req('/api/auth/me')).data.data.user.id;
    const tgDown = createTelegramService(srv.db, makeTgConfig(srv.config), {
      fetchImpl: async () => { throw new Error('ECONNREFUSED'); },
    });
    const walletSvc = createWalletService(srv.db, srv.config, null, null, null, tgDown);
    const created = await walletSvc.createTopup({ userId: uid, amount: 500, customerName: 'Offline Tg User', ip: '127.0.0.1' });
    assert.equal(created.ok, true);
    assert.ok(srv.db.prepare('SELECT id FROM wallet_topups WHERE topup_code = ?').get(created.topup.topup_code));
    // Allow background microtask to persist Telegram failure record safely.
    await new Promise((r) => setTimeout(r, 80));
    const tgRowsForWallet = srv.db
      .prepare('SELECT status FROM telegram_notifications WHERE request_ref = ?')
      .all(created.topup.topup_code);
    assert.equal(tgRowsForWallet.length, 2);
    assert.equal(tgRowsForWallet.every((r) => r.status === 'RETRYING'), true);

    // 7. Admin endpoints enforce RBAC, mask chat IDs, never expose token.
    const admin = srv.client();
    await admin.req('/api/auth/login', { method: 'POST', body: { email: srv.config.adminEmail, password: srv.config.adminPassword } });
    assert.equal((await userClient.req('/api/admin/telegram/status')).status, 403);
    assert.equal((await userClient.req('/api/admin/telegram/test', { method: 'POST' })).status, 403);
    const st = await admin.req('/api/admin/telegram/status');
    assert.equal(st.status, 200);
    assert.equal(JSON.stringify(st.data).includes(FAKE_TOKEN), false);
    assert.ok(st.data.data.counts.sent >= 6);
    assert.ok(st.data.data.counts.failed >= 2);
    assert.ok(st.data.data.counts.retrying >= 2);
  } finally {
    await srv.close();
  }
});
