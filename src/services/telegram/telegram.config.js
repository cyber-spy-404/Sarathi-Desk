'use strict';

const BOT_TOKEN_RE = /^\d{5,20}:[A-Za-z0-9_-]{20,100}$/;
const CHAT_ID_RE = /^-?\d{5,20}$/;
const MAX_ADMIN_CHATS = 10;

function parseAdminChatIds(raw) {
  const tokens = String(raw || '')
    .split(/[\s,;]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const valid = [];
  const invalid = [];
  const seen = new Set();
  for (const tok of tokens) {
    if (!CHAT_ID_RE.test(tok)) {
      invalid.push(tok.slice(0, 32));
      continue;
    }
    if (!seen.has(tok)) {
      seen.add(tok);
      valid.push(tok);
      if (valid.length >= MAX_ADMIN_CHATS) break;
    }
  }
  return { valid, invalid };
}

function maskChatId(chatId) {
  const s = String(chatId || '').trim();
  if (s.length <= 5) return '••••';
  return `${s.slice(0, 3)}•••${s.slice(-2)}`;
}

/**
 * Validates Telegram Bot API configuration safely without ever returning or logging the raw token.
 */
function resolveTelegramConfig(config = {}) {
  const rawToken = String(config.telegram?.botToken ?? config.telegramBotToken ?? '').trim();
  const rawChatIds = config.telegram?.adminChatIdsRaw ?? config.telegramAdminChatIds ?? '';
  const timeoutMsRaw = Number(config.telegram?.timeoutMs ?? 8000);
  const maxRetriesRaw = Number(config.telegram?.maxRetries ?? 4);

  const timeoutMs = Number.isFinite(timeoutMsRaw) ? Math.min(20000, Math.max(1500, Math.round(timeoutMsRaw))) : 8000;
  const maxRetries = Number.isFinite(maxRetriesRaw) ? Math.min(8, Math.max(1, Math.round(maxRetriesRaw))) : 4;

  const { valid: adminChatIds, invalid: invalidChatIds } = Array.isArray(config.telegram?.adminChatIds)
    ? {
        valid: config.telegram.adminChatIds.map(String).filter((id) => CHAT_ID_RE.test(id)).slice(0, MAX_ADMIN_CHATS),
        invalid: Array.isArray(config.telegram?.invalidChatIds) ? config.telegram.invalidChatIds : [],
      }
    : parseAdminChatIds(rawChatIds);

  const hasToken = rawToken.length > 0;
  const tokenValid = hasToken && BOT_TOKEN_RE.test(rawToken);

  let configIssue = null;
  if (hasToken && !tokenValid) {
    configIssue = 'TELEGRAM_BOT_TOKEN format is invalid.';
  } else if (hasToken && adminChatIds.length === 0) {
    configIssue =
      invalidChatIds.length > 0
        ? 'TELEGRAM_ADMIN_CHAT_IDS contains only invalid chat IDs.'
        : 'TELEGRAM_ADMIN_CHAT_IDS is empty.';
  } else if (!hasToken && adminChatIds.length > 0) {
    configIssue = 'TELEGRAM_BOT_TOKEN is missing.';
  } else if (invalidChatIds.length > 0) {
    configIssue = `${invalidChatIds.length} invalid admin chat ID(s) ignored.`;
  }

  const enabled = Boolean(tokenValid && adminChatIds.length > 0);

  return Object.freeze({
    enabled,
    configured: Boolean(hasToken || adminChatIds.length > 0),
    token: tokenValid ? rawToken : '',
    adminChatIds: Object.freeze(adminChatIds),
    adminsMasked: Object.freeze(adminChatIds.map(maskChatId)),
    invalidCount: invalidChatIds.length,
    configIssue,
    timeoutMs,
    maxRetries,
    apiBaseUrl: 'https://api.telegram.org',
  });
}

function redactTelegramSecrets(text, token = '') {
  let out = String(text || 'Unknown Telegram error');
  if (token) {
    out = out.split(token).join('[REDACTED_TOKEN]');
  }
  out = out.replace(/\b\d{5,20}:[A-Za-z0-9_-]{20,100}\b/g, '[REDACTED_TOKEN]');
  return out.replace(/[\r\n\0]+/g, ' ').trim().slice(0, 220);
}

module.exports = {
  resolveTelegramConfig,
  parseAdminChatIds,
  maskChatId,
  redactTelegramSecrets,
};
