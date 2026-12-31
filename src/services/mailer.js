'use strict';

const crypto = require('node:crypto');
const net = require('node:net');
const tls = require('node:tls');

const CRLF_RE = /[\r\n\0]+/g;
const EMAIL_BASIC_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]{2,}$/;

function sanitizeHeader(val, maxLen = 160) {
  return String(val || '').replace(CRLF_RE, ' ').trim().slice(0, maxLen);
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function extractAddr(raw) {
  const s = sanitizeHeader(raw, 200);
  const m = /<([^<>]+)>/.exec(s);
  const addr = (m ? m[1] : s).trim();
  return EMAIL_BASIC_RE.test(addr) ? addr : null;
}

function extractAddrList(raw, maxCount = 10) {
  const items = Array.isArray(raw) ? raw : String(raw || '').split(/[,;]+/);
  const out = [];
  const seen = new Set();
  for (const item of items) {
    // Reject entries containing CR/LF/NUL to block header injection inside recipient lists.
    if (/[\r\n\0]/.test(String(item || ''))) continue;
    const addr = extractAddr(item);
    if (!addr) continue;
    const key = addr.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(addr);
      if (out.length >= maxCount) break;
    }
  }
  return out;
}

function dotStuff(text) {
  return String(text || '').replace(/\r?\n/g, '\r\n').replace(/^\./gm, '..');
}

function createLineReader(socket) {
  let buf = '';
  let waiter = null;
  let closed = false;
  let lastErr = null;

  function onData(chunk) {
    buf += chunk.toString('utf8');
    pump();
  }
  function onError(err) {
    lastErr = err;
    closed = true;
    pump();
  }
  function onClose() {
    closed = true;
    pump();
  }

  function pump() {
    if (!waiter) return;
    const lines = [];
    while (true) {
      const idx = buf.indexOf('\r\n');
      if (idx === -1) break;
      const line = buf.slice(0, idx);
      buf = buf.slice(idx + 2);
      lines.push(line);
      if (/^\d{3} /.test(line)) {
        const w = waiter;
        waiter = null;
        w.resolve({ code: Number(line.slice(0, 3)), lines });
        return;
      }
    }
    if (closed) {
      const w = waiter;
      waiter = null;
      w.reject(lastErr || new Error('SMTP connection closed unexpectedly.'));
    }
  }

  socket.on('data', onData);
  socket.on('error', onError);
  socket.on('close', onClose);

  return {
    nextResponse() {
      return new Promise((resolve, reject) => {
        waiter = { resolve, reject };
        pump();
      });
    },
    detach() {
      socket.removeListener('data', onData);
      socket.removeListener('error', onError);
      socket.removeListener('close', onClose);
    },
  };
}

/**
 * Minimal zero-dependency SMTP client (supports TLS port 465, STARTTLS port 587,
 * and loopback plaintext for local testing). Never logs passwords or reset URLs.
 */
const ATTACHMENT_EXT_ALLOWLIST = new Set(['.csv']);
const MAX_ATTACHMENT_BYTES = 2 * 1024 * 1024;

function wrapBase64(buffer) {
  const b64 = buffer.toString('base64');
  const lines = [];
  for (let i = 0; i < b64.length; i += 76) {
    lines.push(b64.slice(i, i + 76));
  }
  return lines.join('\r\n');
}

function sanitizeAttachment(att) {
  if (!att || typeof att !== 'object') return null;
  const rawName = sanitizeHeader(att.filename, 120)
    .replace(/[/\\]+/g, '_')
    .replace(/[^A-Za-z0-9._-]+/g, '_')
    .replace(/^\.+/, '');
  if (!rawName || rawName.length > 80) return null;
  const dotIdx = rawName.lastIndexOf('.');
  const ext = dotIdx >= 0 ? rawName.slice(dotIdx).toLowerCase() : '';
  if (!ATTACHMENT_EXT_ALLOWLIST.has(ext)) return null;
  const contentBuf = Buffer.isBuffer(att.content)
    ? att.content
    : typeof att.content === 'string'
      ? Buffer.from(att.content, 'utf8')
      : null;
  if (!contentBuf || contentBuf.length === 0 || contentBuf.length > MAX_ATTACHMENT_BYTES) return null;
  return {
    filename: rawName,
    contentType: 'text/csv; charset=utf-8',
    content: contentBuf,
  };
}

function parseSenderIdentity(rawFrom) {
  const safe = sanitizeHeader(rawFrom, 200);
  const email = extractAddr(safe);
  if (!email) return null;
  const m = /^([^<>]+)</.exec(safe);
  const name = m ? m[1].trim().replace(/^"|"$/g, '') : '';
  return { formatted: safe, email, name: name || 'SarathiDesk' };
}

const SMTP_BLOCKED_ERR_RE = /timeout|ECONNREFUSED|ENETUNREACH|EHOSTUNREACH|ECONNRESET|socket hang up/i;
const SMTP_BLOCK_CACHE_MS = 120 * 1000;

function createMailer(config, { mailQueue = null } = {}) {
  const cfg = config.smtp || {};
  const sender = parseSenderIdentity(cfg.from);
  const resendApiKey = String(config.resendApiKey || '').trim();
  const brevoApiKey = String(config.brevoApiKey || '').trim();
  const relayMode = config.mailRelayMode === 'queue' || config.mailRelayMode === 'direct' ? config.mailRelayMode : 'auto';
  const relayReady = Boolean(mailQueue && mailQueue.relayConfigured);
  const useRelayPrimary =
    relayReady &&
    (relayMode === 'queue' || (relayMode === 'auto' && (Boolean(config.isRender) || !cfg.host)));
  const useRelayFallback = relayReady && relayMode === 'auto' && !useRelayPrimary && Boolean(cfg.host);
  let smtpBlockedUntil = 0;

  const provider =
    resendApiKey && sender
      ? 'resend'
      : brevoApiKey && sender
        ? 'brevo'
        : useRelayPrimary
          ? 'relay'
          : cfg.host && sender
            ? 'smtp'
            : 'none';
  const enabled = provider !== 'none';

  async function sendViaResend({ toAddrs, safeSubject, text, html, safeAttachments }) {
    const payload = {
      from: sender.formatted,
      to: toAddrs,
      subject: safeSubject,
      text: text || undefined,
      html: html || undefined,
    };
    if (safeAttachments.length > 0) {
      payload.attachments = safeAttachments.map((att) => ({
        filename: att.filename,
        content: att.content.toString('base64'),
      }));
    }
    const resp = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(10000),
      headers: {
        Authorization: `Bearer ${resendApiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });
    if (!resp.ok) {
      return { ok: false, error: `Resend HTTP ${resp.status}` };
    }
    return { ok: true, provider: 'resend' };
  }

  async function sendViaBrevo({ toAddrs, safeSubject, text, html, safeAttachments }) {
    const payload = {
      sender: { name: sender.name, email: sender.email },
      to: toAddrs.map((email) => ({ email })),
      subject: safeSubject,
      textContent: text || undefined,
      htmlContent: html || undefined,
    };
    if (safeAttachments.length > 0) {
      payload.attachment = safeAttachments.map((att) => ({
        name: att.filename,
        content: att.content.toString('base64'),
      }));
    }
    const resp = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(10000),
      headers: {
        'api-key': brevoApiKey,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(payload),
    });
    if (!resp.ok) {
      return { ok: false, error: `Brevo HTTP ${resp.status}` };
    }
    return { ok: true, provider: 'brevo' };
  }

  async function sendMail({ to, subject, text, html, attachments = [] }) {
    if (!enabled) return { ok: false, skipped: true, error: 'Email transport is not configured.' };
    const toAddrs = extractAddrList(to);
    if (!toAddrs.length) return { ok: false, error: 'Invalid email address.' };

    const safeSubject = sanitizeHeader(subject, 160);
    const safeAttachments = Array.isArray(attachments)
      ? attachments.map(sanitizeAttachment).filter(Boolean)
      : [];

    if (provider === 'relay') {
      return mailQueue.enqueueMail({ to: toAddrs, subject: safeSubject, text, html, attachments: safeAttachments });
    }

    const fromAddr = sender ? sender.email : null;
    if (!fromAddr) return { ok: false, error: 'Invalid email address.' };
    const safeFrom = sender.formatted;

    if (provider === 'resend' || provider === 'brevo') {
      try {
        return provider === 'resend'
          ? await sendViaResend({ toAddrs, safeSubject, text, html, safeAttachments })
          : await sendViaBrevo({ toAddrs, safeSubject, text, html, safeAttachments });
      } catch (err) {
        return { ok: false, error: `${provider} request failed: ${sanitizeHeader(err?.message || 'network error', 120)}` };
      }
    }

    // Auto-route straight to relay queue while outbound SMTP is cached as blocked (RGU Notices pattern).
    if (useRelayFallback && Date.now() < smtpBlockedUntil) {
      return mailQueue.enqueueMail({ to: toAddrs, subject: safeSubject, text, html, attachments: safeAttachments });
    }

    const isLoopback = ['127.0.0.1', 'localhost', '::1'].includes(String(cfg.host).toLowerCase());
    const useImplicitTls = Boolean(cfg.secure) || Number(cfg.port) === 465;
    // Never allow plaintext SMTP auth to remote hosts in production even if SMTP_REQUIRE_TLS=0.
    const requireTls = (config.isProd || cfg.requireTls !== false) && !isLoopback;

    let socket = useImplicitTls
      ? tls.connect({ host: cfg.host, port: Number(cfg.port || 465), servername: cfg.host, rejectUnauthorized: true })
      : net.connect({ host: cfg.host, port: Number(cfg.port || 587) });
    socket.setTimeout(10000);
    socket.on('timeout', () => socket.destroy(new Error('SMTP timeout')));

    let reader = createLineReader(socket);
    const cmd = async (line, expectCodes = [250]) => {
      socket.write(`${line}\r\n`);
      const res = await reader.nextResponse();
      if (!expectCodes.includes(res.code)) {
        throw new Error(`SMTP error ${res.code}`);
      }
      return res;
    };

    try {
      const greeting = await reader.nextResponse();
      if (greeting.code !== 220) throw new Error(`SMTP greeting ${greeting.code}`);

      const ehlo = await cmd('EHLO sarathidesk.local', [250]);
      const supportsStartTls = ehlo.lines.some((l) => /STARTTLS/i.test(l));

      if (!useImplicitTls && (supportsStartTls || requireTls)) {
        if (!supportsStartTls) {
          throw new Error('SMTP server does not support STARTTLS.');
        }
        await cmd('STARTTLS', [220]);
        reader.detach();
        socket = await new Promise((resolve, reject) => {
          const tlsSock = tls.connect(
            { socket, servername: cfg.host, rejectUnauthorized: true },
            () => resolve(tlsSock)
          );
          tlsSock.setTimeout(10000);
          tlsSock.on('timeout', () => tlsSock.destroy(new Error('SMTP timeout')));
          tlsSock.once('error', reject);
        });
        reader = createLineReader(socket);
        await cmd('EHLO sarathidesk.local', [250]);
      }

      if (cfg.user && cfg.pass) {
        const plain = Buffer.from(`\0${cfg.user}\0${cfg.pass}`, 'utf8').toString('base64');
        await cmd(`AUTH PLAIN ${plain}`, [235]);
      }

      await cmd(`MAIL FROM:<${fromAddr}>`, [250]);
      for (const addr of toAddrs) {
        await cmd(`RCPT TO:<${addr}>`, [250, 251]);
      }
      await cmd('DATA', [354]);

      const altBoundary = `sd_${crypto.randomBytes(12).toString('hex')}`;
      const altBody = [
        `--${altBoundary}`,
        'Content-Type: text/plain; charset=utf-8',
        'Content-Transfer-Encoding: 8bit',
        '',
        text || '',
        '',
        `--${altBoundary}`,
        'Content-Type: text/html; charset=utf-8',
        'Content-Transfer-Encoding: 8bit',
        '',
        html || '',
        '',
        `--${altBoundary}--`,
      ];

      let msgParts;
      if (safeAttachments.length > 0) {
        const mixedBoundary = `sdm_${crypto.randomBytes(12).toString('hex')}`;
        msgParts = [
          `From: ${safeFrom}`,
          `To: ${toAddrs.map((a) => `<${a}>`).join(', ')}`,
          `Subject: ${safeSubject}`,
          `Date: ${new Date().toUTCString()}`,
          'MIME-Version: 1.0',
          `Content-Type: multipart/mixed; boundary="${mixedBoundary}"`,
          '',
          `--${mixedBoundary}`,
          `Content-Type: multipart/alternative; boundary="${altBoundary}"`,
          '',
          ...altBody,
          '',
        ];
        for (const att of safeAttachments) {
          msgParts.push(
            `--${mixedBoundary}`,
            `Content-Type: ${att.contentType}; name="${att.filename}"`,
            'Content-Transfer-Encoding: base64',
            `Content-Disposition: attachment; filename="${att.filename}"`,
            '',
            wrapBase64(att.content),
            ''
          );
        }
        msgParts.push(`--${mixedBoundary}--`, '');
      } else {
        msgParts = [
          `From: ${safeFrom}`,
          `To: ${toAddrs.map((a) => `<${a}>`).join(', ')}`,
          `Subject: ${safeSubject}`,
          `Date: ${new Date().toUTCString()}`,
          'MIME-Version: 1.0',
          `Content-Type: multipart/alternative; boundary="${altBoundary}"`,
          '',
          ...altBody,
          '',
        ];
      }
      const msg = msgParts.join('\r\n');

      await cmd(`${dotStuff(msg)}\r\n.`, [250]);
      try {
        await cmd('QUIT', [221, 250]);
      } catch {
        // Ignore QUIT errors after message accepted.
      }
      socket.end();
      return { ok: true };
    } catch (err) {
      try {
        socket.destroy();
      } catch {
        // Ignore.
      }
      const errMsg = err?.message || 'SMTP send failed.';
      if (useRelayFallback && SMTP_BLOCKED_ERR_RE.test(errMsg)) {
        smtpBlockedUntil = Date.now() + SMTP_BLOCK_CACHE_MS;
        return mailQueue.enqueueMail({ to: toAddrs, subject: safeSubject, text, html, attachments: safeAttachments });
      }
      return { ok: false, error: errMsg };
    }
  }

  async function sendPasswordResetEmail({ to, name, resetUrl, ttlMinutes = 15 }) {
    let validResetUrl = '';
    try {
      const parsed = new URL(String(resetUrl || ''));
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        validResetUrl = parsed.toString();
      }
    } catch {
      validResetUrl = '';
    }
    if (!validResetUrl) {
      return { ok: false, error: 'Invalid password reset URL.' };
    }
    const safeName = escapeHtml(name || 'there');
    const safeUrl = escapeHtml(validResetUrl);
    const text = [
      `Hello ${name || 'there'},`,
      '',
      'We received a request to reset your SarathiDesk password.',
      `Open this single-use link within ${ttlMinutes} minutes to set a new password:`,
      validResetUrl,
      '',
      'If you did not request this, you can safely ignore this email.',
    ].join('\n');
    const html = `<!doctype html><html><body style="font-family:Ubuntu,Arial,sans-serif;background:#F7FBFF;color:#0A1F44;padding:24px;">
      <div style="max-width:520px;margin:0 auto;background:#FFFFFF;border:1px solid #D6E8FA;border-radius:14px;padding:24px;">
        <h2 style="margin:0 0 12px;font-size:20px;">Reset your SarathiDesk password</h2>
        <p style="margin:0 0 14px;line-height:1.5;">Hello ${safeName},</p>
        <p style="margin:0 0 20px;line-height:1.5;">Click the button below within <strong>${Number(ttlMinutes)} minutes</strong> to choose a new password. This link can be used once.</p>
        <p style="margin:0 0 20px;"><a href="${safeUrl}" style="display:inline-block;background:#2563EB;color:#FFFFFF;text-decoration:none;font-weight:600;padding:12px 20px;border-radius:10px;">Reset Password</a></p>
        <p style="margin:0;font-size:12px;color:#475569;word-break:break-all;">Or copy this link: ${safeUrl}</p>
        <p style="margin:18px 0 0;font-size:12px;color:#64748B;">If you didn't request a password reset, you can safely ignore this email.</p>
      </div></body></html>`;
    return sendMail({
      to,
      subject: 'Reset your SarathiDesk password',
      text,
      html,
    });
  }

  async function sendPaymentApprovalEmail({
    to,
    typeLabel = 'Wallet Top-Up',
    refCode,
    amountInr,
    utr = null,
    userName = null,
    userEmail = null,
    reason = null,
    adminUrl = '',
  }) {
    const safeType = sanitizeHeader(typeLabel, 60);
    const safeRef = sanitizeHeader(refCode, 64);
    const formattedAmount = Number.isFinite(Number(amountInr))
      ? Number(amountInr).toFixed(2)
      : '0.00';
    let safeAdminUrl = '';
    try {
      const parsed = new URL(String(adminUrl || ''));
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        safeAdminUrl = parsed.toString();
      }
    } catch {
      safeAdminUrl = '';
    }

    const lines = [
      'Payment approval needed in SarathiDesk.',
      '',
      `Type: ${safeType}`,
      `Reference: ${safeRef}`,
      `Amount: INR ${formattedAmount}`,
    ];
    if (utr) lines.push(`UTR: ${sanitizeHeader(utr, 40)}`);
    if (userName || userEmail) {
      lines.push(`User: ${[userName, userEmail].filter(Boolean).map((v) => sanitizeHeader(v, 100)).join(' — ')}`);
    }
    if (reason) lines.push(`Note: ${sanitizeHeader(reason, 200)}`);
    if (safeAdminUrl) lines.push('', `Review and approve/reject in Admin Console: ${safeAdminUrl}`);
    lines.push('', 'Sign in to the Admin Console to verify this payment before approving.');

    const rowsHtml = [
      ['Type', safeType],
      ['Reference', safeRef],
      ['Amount', `₹${formattedAmount}`],
      utr ? ['UTR', sanitizeHeader(utr, 40)] : null,
      userName || userEmail
        ? ['User', [userName, userEmail].filter(Boolean).map((v) => sanitizeHeader(v, 100)).join(' — ')]
        : null,
      reason ? ['Note', sanitizeHeader(reason, 200)] : null,
    ]
      .filter(Boolean)
      .map(
        ([label, val]) =>
          `<tr><td style="padding:6px 12px 6px 0;color:#475569;font-size:13px;white-space:nowrap;">${escapeHtml(label)}</td><td style="padding:6px 0;color:#0A1F44;font-size:13px;font-weight:600;word-break:break-word;">${escapeHtml(val)}</td></tr>`
      )
      .join('');

    const ctaHtml = safeAdminUrl
      ? `<p style="margin:20px 0 12px;"><a href="${escapeHtml(safeAdminUrl)}" style="display:inline-block;background:#1372DA;color:#FFFFFF;text-decoration:none;font-weight:600;padding:12px 20px;border-radius:10px;">Open Admin Console</a></p>
         <p style="margin:0;font-size:12px;color:#475569;word-break:break-all;">Direct link: ${escapeHtml(safeAdminUrl)}</p>`
      : '';

    const html = `<!doctype html><html><body style="font-family:Ubuntu,Arial,sans-serif;background:#F7FBFF;color:#0A1F44;padding:24px;">
      <div style="max-width:520px;margin:0 auto;background:#FFFFFF;border:1px solid #D6E8FA;border-radius:14px;padding:24px;">
        <h2 style="margin:0 0 10px;font-size:20px;">Payment approval required</h2>
        <p style="margin:0 0 16px;font-size:14px;color:#2E5686;line-height:1.5;">A payment is waiting for verification in SarathiDesk.</p>
        <table style="width:100%;border-collapse:collapse;">${rowsHtml}</table>
        ${ctaHtml}
        <p style="margin:18px 0 0;font-size:12px;color:#64748B;">Please sign in to the Admin Console to verify the UTR in your bank statement before approving.</p>
      </div></body></html>`;

    return sendMail({
      to,
      subject: `Payment Approval Needed: ${safeType} ${safeRef} (INR ${formattedAmount})`,
      text: lines.join('\n'),
      html,
    });
  }

  async function sendOrderUpdateEmail({
    to,
    userName = '',
    serviceName = 'Service Order',
    orderCode,
    statusLabel = 'Updated',
    message = '',
    amountInr = null,
    state = null,
    refundedInr = null,
    portalUrl = '',
    ctaLabel = 'View Order Status',
  }) {
    if (!to) return { ok: false, skipped: true, error: 'Recipient email missing.' };
    const safeName = sanitizeHeader(userName || 'Customer', 80);
    const safeService = sanitizeHeader(serviceName, 100);
    const safeRef = sanitizeHeader(orderCode, 64);
    const safeStatus = sanitizeHeader(statusLabel, 60);
    const safeState = state ? sanitizeHeader(state, 60) : '';
    const safeMsg = String(message || '').replace(/\r\n/g, '\n').trim().slice(0, 500);
    const safeCta = sanitizeHeader(ctaLabel || 'View Order Status', 40);

    let safePortalUrl = '';
    try {
      const parsed = new URL(String(portalUrl || ''));
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        safePortalUrl = parsed.toString();
      }
    } catch {
      safePortalUrl = '';
    }

    const formattedAmount = amountInr !== null && Number.isFinite(Number(amountInr)) && Number(amountInr) > 0
      ? Number(amountInr).toFixed(2)
      : null;
    const formattedRefund = refundedInr !== null && Number.isFinite(Number(refundedInr)) && Number(refundedInr) > 0
      ? Number(refundedInr).toFixed(2)
      : null;

    const lowerStatus = safeStatus.toLowerCase();
    const badgeColors = lowerStatus.includes('complete') || lowerStatus.includes('approv')
      ? { fg: '#047857', bg: '#ECFDF5', border: '#A7F3D0' }
      : lowerStatus.includes('reject') || lowerStatus.includes('refund')
        ? { fg: '#B91C1C', bg: '#FEF2F2', border: '#FECACA' }
        : lowerStatus.includes('action') || lowerStatus.includes('quote') || lowerStatus.includes('pay')
          ? { fg: '#B45309', bg: '#FFFBEB', border: '#FDE68A' }
          : { fg: '#1D4ED8', bg: '#EFF6FF', border: '#BFDBFE' };

    const lines = [
      `Hello ${safeName},`,
      '',
      `There is an update on your ${safeService} request (${safeRef}).`,
      `Status: ${safeStatus}`,
    ];
    if (formattedAmount) lines.push(`Amount: INR ${formattedAmount}`);
    if (safeState) lines.push(`State: ${safeState}`);
    if (formattedRefund) lines.push(`Refunded to Wallet: INR ${formattedRefund}`);
    if (safeMsg) lines.push('', `Update: ${safeMsg}`);
    if (safePortalUrl) lines.push('', `${safeCta}: ${safePortalUrl}`);
    lines.push('', 'Thank you for using SarathiDesk.');

    const rowsHtml = [
      ['Service', safeService],
      ['Order Code', safeRef],
      ['Status', safeStatus],
      formattedAmount ? ['Amount', `₹${formattedAmount}`] : null,
      safeState ? ['State', safeState] : null,
      formattedRefund ? ['Refunded to Wallet', `₹${formattedRefund}`] : null,
    ]
      .filter(Boolean)
      .map(
        ([label, val]) =>
          `<tr><td style="padding:6px 12px 6px 0;color:#475569;font-size:13px;white-space:nowrap;">${escapeHtml(label)}</td><td style="padding:6px 0;color:#0A1F44;font-size:13px;font-weight:600;word-break:break-word;">${escapeHtml(val)}</td></tr>`
      )
      .join('');

    const msgHtml = safeMsg
      ? `<div style="margin:16px 0 0;padding:12px 14px;background:#EDF7FF;border:1px solid #CBE4FD;border-radius:10px;font-size:13px;color:#0F2C59;line-height:1.55;">${escapeHtml(safeMsg)}</div>`
      : '';
    const ctaHtml = safePortalUrl
      ? `<p style="margin:20px 0 10px;"><a href="${escapeHtml(safePortalUrl)}" style="display:inline-block;background:#1372DA;color:#FFFFFF;text-decoration:none;font-weight:600;padding:12px 20px;border-radius:10px;">${escapeHtml(safeCta)}</a></p>
         <p style="margin:0;font-size:12px;color:#475569;word-break:break-all;">Direct link: ${escapeHtml(safePortalUrl)}</p>`
      : '';

    const html = `<!doctype html><html><body style="font-family:Ubuntu,Arial,sans-serif;background:#F7FBFF;color:#0A1F44;padding:24px;">
      <div style="max-width:520px;margin:0 auto;background:#FFFFFF;border:1px solid #D6E8FA;border-radius:14px;padding:24px;">
        <span style="display:inline-block;padding:4px 10px;border-radius:999px;font-size:12px;font-weight:700;background:${badgeColors.bg};color:${badgeColors.fg};border:1px solid ${badgeColors.border};margin-bottom:12px;">${escapeHtml(safeStatus)}</span>
        <h2 style="margin:0 0 8px;font-size:20px;">Update on your SarathiDesk order</h2>
        <p style="margin:0 0 16px;font-size:14px;color:#2E5686;line-height:1.5;">Hello ${escapeHtml(safeName)}, our team has responded to your request.</p>
        <table style="width:100%;border-collapse:collapse;">${rowsHtml}</table>
        ${msgHtml}
        ${ctaHtml}
        <p style="margin:18px 0 0;font-size:12px;color:#64748B;">Please sign in to your SarathiDesk account to view full details or download files.</p>
      </div></body></html>`;

    return sendMail({
      to,
      subject: sanitizeHeader(`${safeStatus}: ${safeService} (${safeRef})`, 160),
      text: lines.join('\n'),
      html,
    });
  }

  async function sendManualServiceAlertEmail({
    to,
    eventLabel = 'New Manual Service Request',
    serviceName = 'Manual Service',
    orderCode,
    userName = null,
    userEmail = null,
    amountInr = null,
    state = null,
    summarySafe = null,
    adminUrl = '',
    attachments = [],
  }) {
    if (!to) return { ok: false, skipped: true, error: 'Recipient email missing.' };
    const safeEvent = sanitizeHeader(eventLabel, 80);
    const safeService = sanitizeHeader(serviceName, 100);
    const safeRef = sanitizeHeader(orderCode, 64);
    const safeState = state ? sanitizeHeader(state, 100) : '';
    const safeSummary = summarySafe ? sanitizeHeader(summarySafe, 200) : '';
    const formattedAmount = amountInr !== null && Number.isFinite(Number(amountInr)) && Number(amountInr) > 0
      ? `INR ${Number(amountInr).toFixed(2)}`
      : null;

    let safeAdminUrl = '';
    try {
      const parsed = new URL(String(adminUrl || ''));
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        safeAdminUrl = parsed.toString();
      }
    } catch {
      safeAdminUrl = '';
    }

    const userLabel = [userName, userEmail]
      .filter(Boolean)
      .map((v) => sanitizeHeader(v, 100))
      .join(' — ');

    const lines = [
      `${safeEvent} in SarathiDesk.`,
      '',
      `Service: ${safeService}`,
      `Order Code: ${safeRef}`,
    ];
    if (formattedAmount) lines.push(`Amount: ${formattedAmount}`);
    if (safeState) lines.push(`State(s): ${safeState}`);
    if (userLabel) lines.push(`Customer: ${userLabel}`);
    if (safeSummary) lines.push(`Summary: ${safeSummary}`);
    const hasAttachments = Array.isArray(attachments) && attachments.some((a) => sanitizeAttachment(a));
    if (hasAttachments) {
      lines.push('', 'Spreadsheet attached: latest manual LL Exam orders CSV (passwords stay encrypted in /admin).');
    }
    if (safeAdminUrl) lines.push('', `Open Admin Console to process: ${safeAdminUrl}`);
    lines.push('', 'Please sign in to the Admin Console to fulfill this manual request.');

    const rowsHtml = [
      ['Service', safeService],
      ['Order Code', safeRef],
      formattedAmount ? ['Amount', `₹${Number(amountInr).toFixed(2)}`] : ['Amount', 'Pending Quote / Free'],
      safeState ? ['State(s)', safeState] : null,
      userLabel ? ['Customer', userLabel] : null,
      safeSummary ? ['Summary', safeSummary] : null,
    ]
      .filter(Boolean)
      .map(
        ([label, val]) =>
          `<tr><td style="padding:6px 12px 6px 0;color:#475569;font-size:13px;white-space:nowrap;">${escapeHtml(label)}</td><td style="padding:6px 0;color:#0A1F44;font-size:13px;font-weight:600;word-break:break-word;">${escapeHtml(val)}</td></tr>`
      )
      .join('');

    const ctaHtml = safeAdminUrl
      ? `<p style="margin:20px 0 10px;"><a href="${escapeHtml(safeAdminUrl)}" style="display:inline-block;background:#1372DA;color:#FFFFFF;text-decoration:none;font-weight:600;padding:12px 20px;border-radius:10px;">Open Admin Console</a></p>
         <p style="margin:0;font-size:12px;color:#475569;word-break:break-all;">Direct link: ${escapeHtml(safeAdminUrl)}</p>`
      : '';

    const attachHtml = hasAttachments
      ? '<p style="margin:14px 0 0;font-size:13px;color:#0F2C59;background:#EDF7FF;border:1px solid #CBE4FD;border-radius:10px;padding:10px 12px;">The updated manual LL Exam orders spreadsheet (CSV) is attached to this email.</p>'
      : '';
    const html = `<!doctype html><html><body style="font-family:Ubuntu,Arial,sans-serif;background:#F7FBFF;color:#0A1F44;padding:24px;">
      <div style="max-width:520px;margin:0 auto;background:#FFFFFF;border:1px solid #D6E8FA;border-radius:14px;padding:24px;">
        <span style="display:inline-block;padding:4px 10px;border-radius:999px;font-size:12px;font-weight:700;background:#FFFBEB;color:#B45309;border:1px solid #FDE68A;margin-bottom:12px;">Manual Queue Action</span>
        <h2 style="margin:0 0 8px;font-size:20px;">${escapeHtml(safeEvent)}</h2>
        <p style="margin:0 0 16px;font-size:14px;color:#2E5686;line-height:1.5;">A manual service order is waiting in your Admin Console.</p>
        <table style="width:100%;border-collapse:collapse;">${rowsHtml}</table>
        ${attachHtml}
        ${ctaHtml}
        <p style="margin:18px 0 0;font-size:12px;color:#64748B;">Sensitive credentials and KYC details are never sent by email — sign in to the Admin Console to inspect them securely.</p>
      </div></body></html>`;

    return sendMail({
      to,
      subject: sanitizeHeader(`${safeEvent}: ${safeService} (${safeRef})`, 160),
      text: lines.join('\n'),
      html,
      attachments,
    });
  }

  async function sendUpstreamPausedAlertEmail({
    to,
    services = [],
    reason = 'scheduled',
    checkedAt = '',
    adminUrl = '',
  }) {
    if (!to) return { ok: false, skipped: true, error: 'Recipient email missing.' };
    const list = Array.isArray(services) ? services.filter((s) => s && s.slug).slice(0, 50) : [];
    if (!list.length) return { ok: false, skipped: true, error: 'No paused services to report.' };

    const safeReason = sanitizeHeader(reason || 'scheduled', 40);
    const safeWhen = sanitizeHeader(checkedAt || new Date().toISOString(), 60);
    let safeAdminUrl = '';
    try {
      const parsed = new URL(String(adminUrl || ''));
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        safeAdminUrl = parsed.toString();
      }
    } catch {
      safeAdminUrl = '';
    }

    const subject =
      list.length === 1
        ? sanitizeHeader(`[SarathiDesk] Provider paused "${list[0].name}" — switched to Manual Desk`, 160)
        : sanitizeHeader(`[SarathiDesk] ${list.length} services paused by provider — switched to Manual Desk`, 160);

    const textLines = [
      'Hello Admin,',
      '',
      list.length === 1
        ? `The API provider temporarily paused "${list[0].name}". SarathiDesk automatically switched it to Manual Desk mode so customer orders keep working without downtime.`
        : `The API provider temporarily paused ${list.length} services. SarathiDesk automatically switched them to Manual Desk mode so customer orders keep working without downtime.`,
      '',
      `Check trigger: ${safeReason}`,
      `Checked at: ${safeWhen}`,
      '',
      'Switched to Manual Desk:',
      ...list.map((s) => `- ${sanitizeHeader(s.name || s.slug, 100)} (${sanitizeHeader(s.slug, 80)})`),
      '',
      'You can review these services or switch them back to API mode in Admin Console -> Service Catalog once the provider restores them.',
      safeAdminUrl ? `Admin Console: ${safeAdminUrl}` : '',
    ].filter((line) => line !== '');

    const listHtml = list
      .map(
        (s) =>
          `<tr><td style="padding:7px 12px 7px 0;color:#0A1F44;font-size:13px;font-weight:600;border-bottom:1px solid #E2EEFA;">${escapeHtml(sanitizeHeader(s.name || s.slug, 100))}</td><td style="padding:7px 0;color:#475569;font-size:12px;font-family:monospace;border-bottom:1px solid #E2EEFA;">${escapeHtml(sanitizeHeader(s.slug, 80))}</td></tr>`
      )
      .join('');

    const ctaHtml = safeAdminUrl
      ? `<p style="margin:20px 0 8px;"><a href="${escapeHtml(safeAdminUrl)}" style="display:inline-block;background:#1372DA;color:#FFFFFF;text-decoration:none;font-weight:600;padding:12px 20px;border-radius:10px;">Open Service Catalog</a></p>
         <p style="margin:0;font-size:12px;color:#475569;word-break:break-all;">Direct link: ${escapeHtml(safeAdminUrl)}</p>`
      : '';

    const html = `<!doctype html><html><body style="font-family:Ubuntu,Arial,sans-serif;background:#F7FBFF;color:#0A1F44;padding:24px;">
      <div style="max-width:560px;margin:0 auto;background:#FFFFFF;border:1px solid #FDE68A;border-radius:14px;padding:24px;">
        <span style="display:inline-block;padding:4px 10px;border-radius:999px;font-size:12px;font-weight:700;background:#FFFBEB;color:#B45309;border:1px solid #FDE68A;margin-bottom:12px;">Auto-Switched to Manual Desk</span>
        <h2 style="margin:0 0 8px;font-size:20px;">Provider Temporarily Paused ${list.length} Service${list.length === 1 ? '' : 's'}</h2>
        <p style="margin:0 0 14px;font-size:14px;color:#2E5686;line-height:1.5;">To keep orders running without interruption, the following service${list.length === 1 ? ' was' : 's were'} automatically switched from <strong>API</strong> to <strong>Manual Desk</strong> mode.</p>
        <table style="width:100%;border-collapse:collapse;margin-bottom:14px;">${listHtml}</table>
        <p style="margin:0 0 6px;font-size:12px;color:#475569;">Trigger: <strong>${escapeHtml(safeReason)}</strong> &middot; Checked: ${escapeHtml(safeWhen)}</p>
        ${ctaHtml}
        <p style="margin:16px 0 0;font-size:12px;color:#64748B;">Once the provider restores the service, switch it back to API mode anytime from Admin Console &rarr; Service Catalog.</p>
      </div></body></html>`;

    return sendMail({
      to,
      subject,
      text: textLines.join('\n'),
      html,
    });
  }

  return {
    enabled,
    provider,
    relayFallback: useRelayFallback,
    sendMail,
    sendPasswordResetEmail,
    sendPaymentApprovalEmail,
    sendOrderUpdateEmail,
    sendManualServiceAlertEmail,
    sendUpstreamPausedAlertEmail,
  };
}

module.exports = { createMailer };
