'use strict';

/**
 * GitHub Actions outbound Gmail SMTP dispatcher (zero external dependencies).
 * Mirrors the RGU Notices pattern:
 *   1. Wakes Render Free via GET /api/health (handles cold starts).
 *   2. Atomically claims pending AES-GCM-decrypted emails from POST /api/mail-relay/claim.
 *   3. Sends each email sequentially through the owner's own Gmail SMTP (587 STARTTLS -> 465 SSL fallback).
 *   4. ACKs each email immediately so an interrupted runner never double-sends.
 *
 * Security: NEVER logs recipient emails, subjects, HTML, reset URLs, SMTP passwords, or relay tokens.
 */

const { createMailer } = require('../src/services/mailer');

const MAX_BATCHES = 5;
const CLAIM_LIMIT = 10;
const SEND_PACE_MS = 1500;
const NETWORK_ERR_RE = /timeout|ECONNREFUSED|ENETUNREACH|EHOSTUNREACH|ECONNRESET|socket|closed unexpectedly/i;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function sanitizeLogError(msg) {
  return String(msg || 'unknown error').replace(/[\r\n\0]+/g, ' ').trim().slice(0, 120);
}

function validateBaseUrl(raw) {
  const cleaned = String(raw || '').trim().replace(/\/+$/, '');
  if (!cleaned) return null;
  let parsed;
  try {
    parsed = new URL(cleaned);
  } catch {
    return null;
  }
  const isLoopback = ['127.0.0.1', 'localhost', '::1'].includes(parsed.hostname);
  if (parsed.protocol !== 'https:' && !isLoopback) {
    throw new Error('WEBAPP_URL must use HTTPS (except localhost/127.0.0.1 for testing).');
  }
  return cleaned;
}

function buildSmtpConfig(env) {
  const host = String(env.SMTP_HOST || 'smtp.gmail.com').trim();
  const isGmail = /^smtp\.g(?:oogle)?mail\.com$/i.test(host);
  const user = String(env.SMTP_USER || '').trim();
  const pass = isGmail ? String(env.SMTP_PASS || '').replace(/\s+/g, '') : String(env.SMTP_PASS || '');
  const rawFrom = String(env.SMTP_FROM || env.MAIL_FROM || '').trim();
  const from = rawFrom || (user ? `SarathiDesk <${user}>` : '');
  const port = Number.parseInt(String(env.SMTP_PORT || '587'), 10) || 587;
  const secure = env.SMTP_SECURE === '1' || env.SMTP_SECURE === 'true' || port === 465;
  const requireTls = env.SMTP_REQUIRE_TLS !== '0';
  return { host, port, secure, requireTls, user, pass, from, isGmail };
}

async function sendWithGmailFallback(payload, smtpCfg, { createMailerFn = createMailer } = {}) {
  const primary = createMailerFn({
    isProd: true,
    smtp: {
      host: smtpCfg.host,
      port: smtpCfg.port,
      secure: smtpCfg.secure,
      requireTls: smtpCfg.requireTls,
      user: smtpCfg.user,
      pass: smtpCfg.pass,
      from: smtpCfg.from,
    },
  });

  const attachments = Array.isArray(payload.attachments)
    ? payload.attachments
        .filter((a) => a && typeof a.filename === 'string' && typeof a.contentBase64 === 'string')
        .map((a) => ({
          filename: a.filename,
          content: Buffer.from(a.contentBase64, 'base64'),
        }))
    : [];

  const msg = {
    to: payload.to,
    subject: payload.subject,
    text: payload.text || '',
    html: payload.html || '',
    attachments,
  };

  let res = await primary.sendMail(msg);
  if (!res.ok && smtpCfg.isGmail && smtpCfg.port !== 465 && NETWORK_ERR_RE.test(String(res.error || ''))) {
    const sslFallback = createMailerFn({
      isProd: true,
      smtp: {
        host: smtpCfg.host,
        port: 465,
        secure: true,
        requireTls: true,
        user: smtpCfg.user,
        pass: smtpCfg.pass,
        from: smtpCfg.from,
      },
    });
    res = await sslFallback.sendMail(msg);
  }
  return res;
}

async function runDispatcher(env = process.env, { fetchImpl = global.fetch, createMailerFn = createMailer, paceMs = SEND_PACE_MS } = {}) {
  const baseUrl = validateBaseUrl(env.WEBAPP_URL);
  const relayToken = String(env.MAIL_RELAY_TOKEN || '').trim();
  const smtpCfg = buildSmtpConfig(env);

  if (!baseUrl || relayToken.length < 24 || !smtpCfg.user || !smtpCfg.pass || !smtpCfg.from) {
    console.log('[mail-dispatcher] Skipping: required secrets (WEBAPP_URL, MAIL_RELAY_TOKEN, SMTP_USER, SMTP_PASS) not fully configured.');
    return { skipped: true, claimed: 0, sent: 0, failed: 0 };
  }

  const headers = {
    'X-Mail-Relay-Token': relayToken,
    'Content-Type': 'application/json',
    Accept: 'application/json',
    'User-Agent': 'SarathiDesk-MailDispatcher/1.0',
  };

  // Phase 0: Wake Render Free container (cold starts can take ~50s).
  try {
    const wake = await fetchImpl(`${baseUrl}/api/health`, {
      method: 'GET',
      redirect: 'error',
      signal: AbortSignal.timeout(75000),
      headers: { 'User-Agent': 'SarathiDesk-MailDispatcher/1.0' },
    });
    console.log(`[mail-dispatcher] Health check HTTP ${wake.status}`);
  } catch (err) {
    console.log(`[mail-dispatcher] Health wake note: ${sanitizeLogError(err?.message)}`);
  }

  let totalClaimed = 0;
  let totalSent = 0;
  let totalFailed = 0;

  for (let batch = 0; batch < MAX_BATCHES; batch++) {
    const claimResp = await fetchImpl(`${baseUrl}/api/mail-relay/claim`, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(30000),
      headers,
      body: JSON.stringify({ limit: CLAIM_LIMIT }),
    });
    if (!claimResp.ok) {
      throw new Error(`Claim failed with HTTP ${claimResp.status}`);
    }
    const claimData = await claimResp.json();
    const items = Array.isArray(claimData?.items) ? claimData.items : [];
    if (items.length === 0) {
      if (batch === 0) console.log('[mail-dispatcher] Queue empty (0 pending).');
      break;
    }

    totalClaimed += items.length;
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      let sendRes;
      try {
        sendRes = await sendWithGmailFallback(item.payload || {}, smtpCfg, { createMailerFn });
      } catch (err) {
        sendRes = { ok: false, error: sanitizeLogError(err?.message) };
      }

      if (sendRes.ok) totalSent += 1;
      else {
        totalFailed += 1;
        console.log(`[mail-dispatcher] Item #${item.id} attempt ${item.attempts} failed: ${sanitizeLogError(sendRes.error)}`);
      }

      // Per-message ACK immediately prevents duplicate sends if the runner stops mid-batch.
      try {
        const ackResp = await fetchImpl(`${baseUrl}/api/mail-relay/ack`, {
          method: 'POST',
          redirect: 'error',
          signal: AbortSignal.timeout(20000),
          headers,
          body: JSON.stringify({
            results: [
              {
                id: item.id,
                claim_id: item.claim_id,
                ok: Boolean(sendRes.ok),
                error: sendRes.ok ? '' : sanitizeLogError(sendRes.error),
              },
            ],
          }),
        });
        if (!ackResp.ok) {
          console.log(`[mail-dispatcher] ACK HTTP ${ackResp.status} for item #${item.id}`);
        }
      } catch (ackErr) {
        console.log(`[mail-dispatcher] ACK error for item #${item.id}: ${sanitizeLogError(ackErr?.message)}`);
      }

      if (paceMs > 0 && i < items.length - 1) {
        await sleep(paceMs);
      }
    }

    if (items.length < CLAIM_LIMIT) break;
  }

  console.log(`[mail-dispatcher] Done: claimed=${totalClaimed} sent=${totalSent} failed=${totalFailed}`);
  return { skipped: false, claimed: totalClaimed, sent: totalSent, failed: totalFailed };
}

if (require.main === module) {
  runDispatcher()
    .then((res) => {
      if (!res.skipped && res.failed > 0 && res.sent === 0) {
        process.exit(1);
      }
    })
    .catch((err) => {
      console.error(`[mail-dispatcher] Fatal: ${sanitizeLogError(err?.message)}`);
      process.exit(1);
    });
}

module.exports = { runDispatcher, buildSmtpConfig, sendWithGmailFallback, validateBaseUrl };
