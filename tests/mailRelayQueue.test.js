'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { createConfig } = require('../src/config');
const { openDatabase } = require('../src/db');
const { createApp } = require('../src/app');
const { createMailQueueService } = require('../src/services/mailQueue');
const { createMailer } = require('../src/services/mailer');
const { runDispatcher, validateBaseUrl } = require('../scripts/dispatch-mail-queue');

function makeTempEnv(overrides = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sd-mail-relay-'));
  const config = createConfig({
    NODE_ENV: 'test',
    DATA_DIR: dir,
    DISABLE_BACKGROUND_POLL: '1',
    APP_SECRET: 'a'.repeat(64),
    QR_SIGNING_SECRET: 'b'.repeat(64),
    DATA_ENCRYPTION_KEY: 'c'.repeat(64),
    ...overrides,
  });
  const { db } = openDatabase(config);
  return { dir, config, db, cleanup: () => { try { db.close(); } catch {} fs.rmSync(dir, { recursive: true, force: true }); } };
}

async function listen(app) {
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    server,
    url: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

test('mail relay routes fail closed (503 unconfigured, 401 bad token) and enforce atomic claim/ack without storing plaintext', async () => {
  // 1. Unconfigured -> 503
  const uncfg = makeTempEnv({ MAIL_RELAY_TOKEN: 'too-short' });
  const uncfgApp = createApp(uncfg.config, uncfg.db);
  const uncfgSrv = await listen(uncfgApp.app);
  try {
    const r = await fetch(`${uncfgSrv.url}/api/mail-relay/health`);
    assert.equal(r.status, 503);
  } finally {
    await uncfgSrv.close();
    uncfg.cleanup();
  }

  // 2. Configured on Render -> relay primary, encrypted at rest, atomic claim/ack, zero plaintext leak
  const relayToken = 'r'.repeat(48);
  const env = makeTempEnv({
    RENDER: 'true',
    MAIL_RELAY_TOKEN: relayToken,
    MAIL_RELAY_MODE: 'auto',
    SMTP_HOST: '',
    SMTP_USER: '',
    SMTP_PASS: '',
    SMTP_FROM: '',
  });
  const { app, mailer, mailQueue } = createApp(env.config, env.db);
  assert.equal(mailer.enabled, true);
  assert.equal(mailer.provider, 'relay');

  const srv = await listen(app);
  try {
    // Missing & wrong token -> 401
    assert.equal((await fetch(`${srv.url}/api/mail-relay/health`)).status, 401);
    assert.equal(
      (await fetch(`${srv.url}/api/mail-relay/health`, { headers: { 'X-Mail-Relay-Token': 'x'.repeat(48) } })).status,
      401
    );
    assert.equal(
      (await fetch(`${srv.url}/api/mail-relay/claim`, { method: 'POST', headers: { 'X-Mail-Relay-Token': 'x'.repeat(48) } })).status,
      401
    );

    // Enqueue password reset with secret URL & CSV attachment (non-csv must be stripped)
    const secretResetUrl = 'https://sarathi-desk.onrender.com/reset-password?token=SUPER_SECRET_TOKEN_123';
    const enq = await mailer.sendMail({
      to: 'victim@example.com, bad\r\ncc@evil.test',
      subject: 'Reset\r\nBcc:evil@test',
      text: `Link: ${secretResetUrl}`,
      html: `<a href="${secretResetUrl}">Reset</a>`,
      attachments: [
        { filename: '../orders.csv', content: Buffer.from('a,b\n1,2\n', 'utf8') },
        { filename: 'shell.sh', content: Buffer.from('id', 'utf8') },
      ],
    });
    assert.equal(enq.ok, true);
    assert.equal(enq.queued, true);
    assert.equal(enq.provider, 'relay');

    // Verify encrypted at rest — no plaintext email, subject, or reset token in SQLite!
    const rawRow = env.db.prepare('SELECT status, payload_enc FROM mail_queue WHERE id = ?').get(enq.id);
    assert.equal(rawRow.status, 'pending');
    assert.ok(rawRow.payload_enc.startsWith('v1:'));
    assert.equal(rawRow.payload_enc.includes('victim@example.com'), false);
    assert.equal(rawRow.payload_enc.includes('SUPER_SECRET_TOKEN_123'), false);

    // Atomic claim prevents duplicate delivery across overlapping runners
    const c1 = await (await fetch(`${srv.url}/api/mail-relay/claim`, {
      method: 'POST',
      headers: { 'X-Mail-Relay-Token': relayToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({ limit: 10 }),
    })).json();
    const c2 = await (await fetch(`${srv.url}/api/mail-relay/claim`, {
      method: 'POST',
      headers: { 'X-Mail-Relay-Token': relayToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({ limit: 10 }),
    })).json();
    assert.equal(c1.items.length, 1);
    assert.equal(c2.items.length, 0);
    assert.deepEqual(c1.items[0].payload.to, ['victim@example.com']);
    assert.equal(/[\r\n]/.test(c1.items[0].payload.subject), false);
    assert.equal(c1.items[0].payload.attachments.length, 1);
    assert.equal(c1.items[0].payload.attachments[0].filename, '_orders.csv');

    // Wrong claim_id ACK is ignored
    const badAck = mailQueue.ackBatch([{ id: c1.items[0].id, claim_id: '0'.repeat(32), ok: true }]);
    assert.equal(badAck.updated, 0);

    // Valid ok=false retries with backoff; ok=true marks sent and wipes payload_enc
    const retryAck = mailQueue.ackBatch([{ id: c1.items[0].id, claim_id: c1.items[0].claim_id, ok: false, error: 'SMTP timeout' }]);
    assert.equal(retryAck.retried, 1);
    const afterRetry = env.db.prepare('SELECT status, attempts, payload_enc FROM mail_queue WHERE id = ?').get(enq.id);
    assert.equal(afterRetry.status, 'pending');
    assert.equal(afterRetry.attempts, 1);
    assert.ok(afterRetry.payload_enc);

    // Simulate due retry + stale claim recovery -> max_attempts fails & wipes payload_enc
    env.db.prepare("UPDATE mail_queue SET next_attempt_at = '2020-01-01T00:00:00.000Z' WHERE id = ?").run(enq.id);
    const reclaimed = mailQueue.claimBatch({ limit: 5 });
    assert.equal(reclaimed.length, 1);
    const sentAck = await (await fetch(`${srv.url}/api/mail-relay/ack`, {
      method: 'POST',
      headers: { 'X-Mail-Relay-Token': relayToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        results: [{ id: reclaimed[0].id, claim_id: reclaimed[0].claim_id, ok: true }],
      }),
    })).json();
    assert.equal(sentAck.summary.sent, 1);
    const afterSent = env.db.prepare('SELECT status, payload_enc, claim_id FROM mail_queue WHERE id = ?').get(enq.id);
    assert.equal(afterSent.status, 'sent');
    assert.equal(afterSent.payload_enc, null);
    assert.equal(afterSent.claim_id, null);

    // Stale claim lease recovery requeues below max_attempts and fails at max_attempts
    const enq2 = mailQueue.enqueueMail({ to: 'a@example.com', subject: 'Test2', text: 'hi' });
    env.db.prepare(
      "UPDATE mail_queue SET status = 'claimed', claim_id = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', attempts = 5, claimed_at = '2020-01-01T00:00:00.000Z' WHERE id = ?"
    ).run(enq2.id);
    assert.equal(mailQueue.claimBatch({ limit: 5 }).length, 0);
    const expired = env.db.prepare('SELECT status, payload_enc FROM mail_queue WHERE id = ?').get(enq2.id);
    assert.equal(expired.status, 'failed');
    assert.equal(expired.payload_enc, null);
  } finally {
    await srv.close();
    env.cleanup();
  }
});

test('mailer auto-fails-over blocked SMTP to encrypted relay queue and dispatches via GitHub event (debounced)', async () => {
  const dispatchCalls = [];
  const env = makeTempEnv({
    MAIL_RELAY_TOKEN: 't'.repeat(48),
    MAIL_RELAY_MODE: 'auto',
    GITHUB_DISPATCH_TOKEN: 'ghp_test_token_123',
    GITHUB_REPO: 'cyber-spy-404/Sarathi-Desk',
    SMTP_HOST: '127.0.0.1',
    SMTP_PORT: '1', // guaranteed ECONNREFUSED on loopback
    SMTP_FROM: 'SarathiDesk <sender@gmail.com>',
  });
  const mailQueue = createMailQueueService(env.db, env.config, {
    fetchImpl: async (url, init) => {
      dispatchCalls.push({ url, init });
      return new Response('', { status: 204 });
    },
  });
  const mailer = createMailer(env.config, { mailQueue });
  assert.equal(mailer.provider, 'smtp');
  assert.equal(mailer.relayFallback, true);

  try {
    const r1 = await mailer.sendMail({ to: 'u1@example.com', subject: 'First', text: 'hello' });
    const r2 = await mailer.sendMail({ to: 'u2@example.com', subject: 'Second', text: 'world' });
    assert.equal(r1.ok, true);
    assert.equal(r1.queued, true);
    assert.equal(r2.ok, true);
    assert.equal(r2.queued, true);
    assert.equal(mailQueue.getStats().pending, 2);
    // Debounce coalesces burst into 1 repository_dispatch call
    assert.equal(dispatchCalls.length, 1);
    assert.equal(dispatchCalls[0].url, 'https://api.github.com/repos/cyber-spy-404/Sarathi-Desk/dispatches');
    assert.equal(dispatchCalls[0].init.redirect, 'error');
    assert.deepEqual(JSON.parse(dispatchCalls[0].init.body), { event_type: 'mail_dispatch' });
  } finally {
    env.cleanup();
  }
});

test('dispatch-mail-queue script enforces HTTPS, falls back 587->465 on timeout, ACKs per message, and logs zero PII', async () => {
  assert.throws(() => validateBaseUrl('http://evil.example.com'), /HTTPS/);
  assert.equal(validateBaseUrl('http://127.0.0.1:3000/'), 'http://127.0.0.1:3000');

  const relayToken = 'k'.repeat(48);
  const env = makeTempEnv({ RENDER: 'true', MAIL_RELAY_TOKEN: relayToken });
  const { app, mailQueue } = createApp(env.config, env.db);
  mailQueue.enqueueMail({
    to: 'private-user@example.com',
    subject: 'Password Reset SECRET_SUBJECT',
    text: 'https://example.com/reset?token=NEVER_LOG_ME',
    html: '<p>reset</p>',
    attachments: [{ filename: 'manual.csv', content: 'id\n1\n' }],
  });

  const srv = await listen(app);
  const attemptedPorts = [];
  const logs = [];
  const origLog = console.log;
  console.log = (...args) => logs.push(args.join(' '));

  try {
    const res = await runDispatcher(
      {
        WEBAPP_URL: srv.url,
        MAIL_RELAY_TOKEN: relayToken,
        SMTP_HOST: 'smtp.gmail.com',
        SMTP_PORT: '587',
        SMTP_USER: 'owner@gmail.com',
        SMTP_PASS: 'abcd efgh ijkl mnop',
      },
      {
        paceMs: 0,
        createMailerFn: (cfg) => ({
          sendMail: async (msg) => {
            attemptedPorts.push({ port: cfg.smtp.port, secure: cfg.smtp.secure, pass: cfg.smtp.pass, attLen: msg.attachments.length });
            if (cfg.smtp.port === 587) return { ok: false, error: 'SMTP timeout' };
            return { ok: true };
          },
        }),
      }
    );

    assert.equal(res.skipped, false);
    assert.equal(res.claimed, 1);
    assert.equal(res.sent, 1);
    assert.equal(res.failed, 0);
    assert.equal(attemptedPorts.length, 2);
    assert.equal(attemptedPorts[0].port, 587);
    assert.equal(attemptedPorts[0].pass, 'abcdefghijklmnop');
    assert.equal(attemptedPorts[1].port, 465);
    assert.equal(attemptedPorts[1].secure, true);
    assert.equal(attemptedPorts[1].attLen, 1);
    assert.equal(mailQueue.getStats().sent, 1);

    const joinedLogs = logs.join('\n');
    assert.equal(joinedLogs.includes('private-user@example.com'), false);
    assert.equal(joinedLogs.includes('SECRET_SUBJECT'), false);
    assert.equal(joinedLogs.includes('NEVER_LOG_ME'), false);
    assert.equal(joinedLogs.includes('abcdefghijklmnop'), false);
    assert.equal(joinedLogs.includes(relayToken), false);
  } finally {
    console.log = origLog;
    await srv.close();
    env.cleanup();
  }
});
