'use strict';

const MAX_TELEGRAM_HTML_LEN = 3900;

function escapeTelegramHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function cleanField(value, maxLen = 140) {
  return String(value ?? '')
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function formatIstTimestamp(input) {
  const d = input ? new Date(input) : new Date();
  const safeDate = Number.isNaN(d.getTime()) ? new Date() : d;
  try {
    return safeDate.toLocaleString('en-IN', {
      timeZone: 'Asia/Kolkata',
      day: '2-digit',
      month: 'long',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    });
  } catch {
    return safeDate.toISOString();
  }
}

function safeAdminLink(rawUrl) {
  if (!rawUrl) return null;
  try {
    const parsed = new URL(String(rawUrl));
    if (parsed.protocol === 'https:' || (parsed.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(parsed.hostname))) {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

function formatAmount(amountInr) {
  if (amountInr === null || amountInr === undefined || amountInr === '') return null;
  const n = Number(amountInr);
  if (!Number.isFinite(n) || n < 0) return null;
  return `₹${n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/**
 * Formats a safe, readable Telegram HTML notification for dual-admin delivery.
 * Never embeds raw passwords, Aadhaar, PAN, tokens, or unescaped user text.
 */
function formatTelegramMessage(requestData = {}) {
  const title = cleanField(requestData.title || 'NEW WEBSITE REQUEST', 90);
  const emoji = cleanField(requestData.emoji || '🔔', 8);
  const requestId = cleanField(requestData.requestId || requestData.requestRef || '—', 64);
  const customerName = cleanField(requestData.customerName || '—', 80) || '—';
  const customerMobile = cleanField(requestData.customerMobile || '', 24);
  const customerEmail = cleanField(requestData.customerEmail || '', 100);
  const service = cleanField(requestData.service || 'General Service', 100) || 'General Service';
  const status = cleanField(requestData.status || 'Pending', 60) || 'Pending';
  const amount = formatAmount(requestData.amountInr);
  const state = cleanField(requestData.state || '', 60);
  const utr = cleanField(requestData.utr || '', 40);
  const details = cleanField(requestData.details || '', 240);
  const source = cleanField(requestData.source || 'Amar Sarathi Website', 60);
  const timestamp = formatIstTimestamp(requestData.submittedAt);
  const adminUrl = safeAdminLink(requestData.adminUrl);

  const lines = [
    `<b>${escapeTelegramHtml(emoji)} ${escapeTelegramHtml(title)}</b>`,
    '━━━━━━━━━━━━━━━━━━',
    `🆔 <b>Request ID:</b> <code>${escapeTelegramHtml(requestId)}</code>`,
    '',
    '👤 <b>Customer Information</b>',
    `Name: ${escapeTelegramHtml(customerName)}`,
  ];

  if (customerMobile) lines.push(`Mobile: <code>${escapeTelegramHtml(customerMobile)}</code>`);
  if (customerEmail) lines.push(`Email: ${escapeTelegramHtml(customerEmail)}`);

  lines.push('');
  lines.push('📋 <b>Request Information</b>');
  lines.push(`Service: <b>${escapeTelegramHtml(service)}</b>`);
  lines.push(`Status: ${escapeTelegramHtml(status)}`);
  if (amount) lines.push(`Amount: <b>${escapeTelegramHtml(amount)}</b>`);
  if (state) lines.push(`State: ${escapeTelegramHtml(state)}`);
  if (utr) lines.push(`UTR / Ref: <code>${escapeTelegramHtml(utr)}</code>`);
  if (details) lines.push(`Details: ${escapeTelegramHtml(details)}`);

  lines.push('━━━━━━━━━━━━━━━━━━');
  lines.push(`⏰ <b>Submission Time:</b>\n${escapeTelegramHtml(timestamp)} IST`);
  lines.push(`🌐 <b>Source:</b> ${escapeTelegramHtml(source)}`);

  if (adminUrl) {
    lines.push(`\n<a href="${escapeTelegramHtml(adminUrl)}">Open Admin Console</a>`);
  } else {
    lines.push('\nPlease check the admin dashboard for further details.');
  }

  const html = lines.join('\n');
  if (html.length <= MAX_TELEGRAM_HTML_LEN) return html;
  return `${html.slice(0, MAX_TELEGRAM_HTML_LEN - 20)}\n…`;
}

module.exports = {
  escapeTelegramHtml,
  formatIstTimestamp,
  formatTelegramMessage,
};
