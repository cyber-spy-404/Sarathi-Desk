'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

// Load .env without clobbering explicitly passed env vars (useful in tests).
require('dotenv').config({ override: false });

const ROOT_DIR = path.resolve(__dirname, '..');
const DEFAULT_DATA_DIR = path.join(ROOT_DIR, 'data');

function loadOrCreateDevSecrets(dataDir) {
  const secretsPath = path.join(dataDir, '.secrets.json');
  fs.mkdirSync(dataDir, { recursive: true });
  try {
    if (fs.existsSync(secretsPath)) {
      const parsed = JSON.parse(fs.readFileSync(secretsPath, 'utf8'));
      if (parsed.appSecret && parsed.qrSigningSecret && parsed.dataEncryptionKey) {
        return parsed;
      }
    }
  } catch {
    // Regenerate cleanly if corrupted in dev.
  }
  const generated = {
    appSecret: crypto.randomBytes(32).toString('hex'),
    qrSigningSecret: crypto.randomBytes(32).toString('hex'),
    dataEncryptionKey: crypto.randomBytes(32).toString('hex'),
  };
  fs.writeFileSync(secretsPath, JSON.stringify(generated, null, 2), { mode: 0o600 });
  return generated;
}

function parseIntOrDefault(value, fallback, min = 0) {
  const parsed = Number.parseInt(String(value ?? ''), 10);
  if (!Number.isFinite(parsed) || parsed < min) return fallback;
  return parsed;
}

function parseNumberOrDefault(value, fallback, min = 0) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < min) return fallback;
  return Math.round(parsed * 100) / 100;
}

function createConfig(overrides = {}) {
  const env = { ...process.env, ...overrides };
  const nodeEnv = env.NODE_ENV || 'development';
  const isProd = nodeEnv === 'production';
  const dataDir = overrides.DATA_DIR || env.DATA_DIR || DEFAULT_DATA_DIR;
  const dbPath = overrides.DB_PATH || env.DB_PATH || path.join(dataDir, 'sarathidesk.db');
  const uploadsDir = path.join(dataDir, 'uploads');
  const screenshotsDir = path.join(dataDir, 'screenshots');

  let appSecret = (env.APP_SECRET || '').trim();
  let qrSigningSecret = (env.QR_SIGNING_SECRET || '').trim();
  let dataEncryptionKey = (env.DATA_ENCRYPTION_KEY || '').trim();

  if (!appSecret || !qrSigningSecret || !dataEncryptionKey) {
    if (isProd) {
      throw new Error(
        'APP_SECRET, QR_SIGNING_SECRET, and DATA_ENCRYPTION_KEY must be set in production.'
      );
    }
    const devSecrets = loadOrCreateDevSecrets(dataDir);
    appSecret = appSecret || devSecrets.appSecret;
    qrSigningSecret = qrSigningSecret || devSecrets.qrSigningSecret;
    dataEncryptionKey = dataEncryptionKey || devSecrets.dataEncryptionKey;
  }

  const rawApiKey = (env.PRIMEAPI_API_KEY || '').trim();
  const requestedMode = (env.PRIMEAPI_MODE || 'mock').trim().toLowerCase();
  const primeapiMode = requestedMode === 'live' && rawApiKey ? 'live' : 'mock';
  const primeapiLiveMisconfigured = requestedMode === 'live' && !rawApiKey;
  const primeapiBaseUrl = (env.PRIMEAPI_BASE_URL || 'https://primeapi.site/public/api/v1').replace(/\/+$/, '');
  if (primeapiMode === 'live' && isProd) {
    let parsedPrimeUrl;
    try {
      parsedPrimeUrl = new URL(primeapiBaseUrl);
    } catch {
      throw new Error('PRIMEAPI_BASE_URL must be a valid URL.');
    }
    const isLoopback = ['127.0.0.1', 'localhost', '::1'].includes(parsedPrimeUrl.hostname);
    if (parsedPrimeUrl.protocol !== 'https:' && !isLoopback) {
      throw new Error('PRIMEAPI_BASE_URL must use HTTPS in production.');
    }
  }

  const codenaxusApiKey = (env.CODENAXUS_API_KEY || '').trim();
  const codenaxusRequestedMode = (env.CODENAXUS_MODE || (codenaxusApiKey ? 'live' : 'mock')).trim().toLowerCase();
  const codenaxusMode = codenaxusRequestedMode === 'live' && codenaxusApiKey ? 'live' : 'mock';
  const codenaxusLiveMisconfigured = codenaxusRequestedMode === 'live' && !codenaxusApiKey;
  const codenaxusBaseUrl = (env.CODENAXUS_BASE_URL || 'https://codenaxus.xyz').replace(/\/+$/, '');
  if (codenaxusMode === 'live' && isProd) {
    let parsedCnxUrl;
    try {
      parsedCnxUrl = new URL(codenaxusBaseUrl);
    } catch {
      throw new Error('CODENAXUS_BASE_URL must be a valid URL.');
    }
    const isLoopback = ['127.0.0.1', 'localhost', '::1'].includes(parsedCnxUrl.hostname);
    if (parsedCnxUrl.protocol !== 'https:' && !isLoopback) {
      throw new Error('CODENAXUS_BASE_URL must use HTTPS in production.');
    }
  }

  const port = parseIntOrDefault(env.PORT, 3000, 1);
  const baseUrl = (env.APP_BASE_URL || `http://localhost:${port}`).replace(/\/+$/, '');

  const paymentGatewayRequested = (env.PAYMENT_GATEWAY || 'builtin').trim().toLowerCase();
  const payflowBaseUrl = (env.PAYFLOW_BASE_URL || 'http://127.0.0.1:8001').replace(/\/+$/, '');
  const payflowApiKey = (env.PAYFLOW_API_KEY || '').trim();
  const payflowApiSecret = (env.PAYFLOW_API_SECRET || '').trim();
  const payflowWebhookSecret = (env.PAYFLOW_WEBHOOK_SECRET || '').trim();

  if (paymentGatewayRequested === 'payflow' && isProd) {
    if (!payflowApiKey || !payflowApiSecret || !payflowWebhookSecret) {
      throw new Error(
        'PAYFLOW_API_KEY, PAYFLOW_API_SECRET, and PAYFLOW_WEBHOOK_SECRET must all be set when PAYMENT_GATEWAY=payflow in production.'
      );
    }
    if (payflowWebhookSecret.length < 24) {
      throw new Error('PAYFLOW_WEBHOOK_SECRET must be at least 24 characters in production.');
    }
    let parsedPfUrl;
    try {
      parsedPfUrl = new URL(payflowBaseUrl);
    } catch {
      throw new Error('PAYFLOW_BASE_URL must be a valid URL.');
    }
    const isLoopback = ['127.0.0.1', 'localhost', '::1'].includes(parsedPfUrl.hostname);
    if (parsedPfUrl.protocol !== 'https:' && !isLoopback) {
      throw new Error('PAYFLOW_BASE_URL must use HTTPS in production (except loopback 127.0.0.1/localhost).');
    }
  }

  const paymentGateway =
    paymentGatewayRequested === 'payflow' && payflowApiKey && payflowApiSecret
      ? 'payflow'
      : 'builtin';
  const payflowMisconfigured =
    paymentGatewayRequested === 'payflow' && (!payflowApiKey || !payflowApiSecret || !payflowWebhookSecret);
  const payflowVerifyOrderOnWebhook =
    paymentGateway === 'payflow' &&
    (isProd ? env.PAYFLOW_VERIFY_ORDER_ON_WEBHOOK !== '0' : env.PAYFLOW_VERIFY_ORDER_ON_WEBHOOK === '1');

  return Object.freeze({
    nodeEnv,
    isProd,
    port,
    baseUrl,
    trustProxy: env.TRUST_PROXY === '1' || env.TRUST_PROXY === 'true',
    rootDir: ROOT_DIR,
    dataDir,
    dbPath,
    uploadsDir,
    screenshotsDir,
    appSecret,
    qrSigningSecret,
    dataEncryptionKey,
    primeapiMode,
    primeapiLiveMisconfigured,
    primeapiBaseUrl,
    primeapiApiKey: rawApiKey,
    primeapiTimeoutMs: parseIntOrDefault(env.PRIMEAPI_TIMEOUT_MS, 20000, 1000),
    primeapiLowBalanceWarnInr: parseNumberOrDefault(env.PRIMEAPI_LOW_BALANCE_WARN_INR, 50, 0),
    statusPollIntervalMs: parseIntOrDefault(env.STATUS_POLL_INTERVAL_MS, 180000, 10000),
    manualStatusCooldownMs: parseIntOrDefault(env.MANUAL_STATUS_COOLDOWN_MS, 120000, 0),
    enableCatalogSync: env.ENABLE_CATALOG_SYNC !== '0',
    catalogSyncIntervalMs: parseIntOrDefault(env.CATALOG_SYNC_INTERVAL_MS, 24 * 60 * 60 * 1000, 60 * 1000),
    catalogSyncHourIst: Math.min(23, parseIntOrDefault(env.CATALOG_SYNC_HOUR_IST, 6, 0)),
    qrChallengeTtlSec: parseIntOrDefault(env.QR_CHALLENGE_TTL_SEC, 60, 15),
    sessionTtlHours: parseIntOrDefault(env.SESSION_TTL_HOURS, 168, 1),
    defaultLlExamPriceInr: parseNumberOrDefault(env.DEFAULT_LL_EXAM_PRICE_INR, 100, 0),
    defaultPasswordResetPriceInr: parseNumberOrDefault(env.DEFAULT_PASSWORD_RESET_PRICE_INR, 20, 0),
    defaultMinWalletTopupInr: parseNumberOrDefault(env.DEFAULT_MIN_WALLET_TOPUP_INR, 500, 1),
    defaultUpiId: (env.DEFAULT_UPI_ID || 'mdaswifrezasarkar@oksbi').trim(),
    defaultUpiPayeeName: (env.DEFAULT_UPI_PAYEE_NAME || 'SarathiDesk Services').trim(),
    paymentGateway,
    paymentGatewayRequested,
    payflowMisconfigured,
    payflowVerifyOrderOnWebhook,
    payflowBaseUrl,
    payflowApiKey,
    payflowApiSecret,
    payflowWebhookSecret,
    payflowTimeoutMs: parseIntOrDefault(env.PAYFLOW_TIMEOUT_MS, 15000, 1000),
    enableRateLimitInTest: env.ENABLE_RATE_LIMIT_IN_TEST === '1',
    rateLimits: Object.freeze({
      globalMax: parseIntOrDefault(env.RATE_LIMIT_GLOBAL_MAX, 120, 1),
      webhookMax: parseIntOrDefault(env.RATE_LIMIT_WEBHOOK_MAX, 60, 1),
      authMax: parseIntOrDefault(env.RATE_LIMIT_AUTH_MAX, 15, 1),
      authIdentifierMax: parseIntOrDefault(env.RATE_LIMIT_AUTH_IDENTIFIER_MAX, 8, 1),
      registerMax: parseIntOrDefault(env.RATE_LIMIT_REGISTER_MAX, 5, 1),
      forgotMax: parseIntOrDefault(env.RATE_LIMIT_FORGOT_MAX, 5, 1),
      resetMax: parseIntOrDefault(env.RATE_LIMIT_RESET_MAX, 10, 1),
      qrChallengeMax: parseIntOrDefault(env.RATE_LIMIT_QR_CHALLENGE_MAX, 20, 1),
      qrActionMax: parseIntOrDefault(env.RATE_LIMIT_QR_ACTION_MAX, 25, 1),
      qrStatusMax: parseIntOrDefault(env.RATE_LIMIT_QR_STATUS_MAX, 60, 1),
      writeMax: parseIntOrDefault(env.RATE_LIMIT_WRITE_MAX, 20, 1),
      downloadMax: parseIntOrDefault(env.RATE_LIMIT_DOWNLOAD_MAX, 30, 1),
      adminMax: parseIntOrDefault(env.RATE_LIMIT_ADMIN_MAX, 90, 1),
    }),
    smtp: (() => {
      const host = (env.SMTP_HOST || '').trim();
      const isGmail = /^smtp\.g(?:oogle)?mail\.com$/i.test(host);
      const user = (env.SMTP_USER || '').trim();
      // Google displays 16-char App Passwords with spaces ("abcd efgh ijkl mnop"); strip spaces for Gmail SMTP.
      const pass = isGmail ? String(env.SMTP_PASS || '').replace(/\s+/g, '') : (env.SMTP_PASS || '');
      const rawFrom = (env.SMTP_FROM || env.MAIL_FROM || '').trim();
      const from = rawFrom || (isGmail && user ? `SarathiDesk <${user}>` : '');
      return Object.freeze({
        host,
        port: parseIntOrDefault(env.SMTP_PORT, 587, 1),
        secure: env.SMTP_SECURE === '1' || env.SMTP_SECURE === 'true',
        requireTls: env.SMTP_REQUIRE_TLS !== '0',
        user,
        pass,
        from,
      });
    })(),
    resendApiKey: String(env.RESEND_API_KEY || '').trim(),
    brevoApiKey: String(env.BREVO_API_KEY || '').trim(),
    isRender: String(env.RENDER || '').trim().toLowerCase() === 'true',
    mailRelayToken: String(env.MAIL_RELAY_TOKEN || '').trim(),
    databaseUrl: String(env.DATABASE_URL || '').trim(),
    mailRelayMode: (() => {
      const m = String(env.MAIL_RELAY_MODE || 'auto').trim().toLowerCase();
      return m === 'queue' || m === 'direct' ? m : 'auto';
    })(),
    githubDispatchToken: String(env.GITHUB_DISPATCH_TOKEN || '').trim(),
    githubRepo: (() => {
      const r = String(env.GITHUB_REPO || '').trim();
      return /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(r) ? r : '';
    })(),
    paymentApprovalEmails: (() => {
      const raw = String(env.PAYMENT_APPROVAL_EMAIL || 'mdaswifrezasarkar@gmail.com');
      const out = [];
      const seen = new Set();
      for (const part of raw.split(/[,;]+/)) {
        const clean = part.trim().toLowerCase();
        if (!clean || /[\r\n\0]/.test(clean) || !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]{2,}$/.test(clean)) continue;
        if (!seen.has(clean)) {
          seen.add(clean);
          out.push(clean);
          if (out.length >= 10) break;
        }
      }
      return Object.freeze(out);
    })(),
    paymentApprovalEmail: (() => {
      const raw = String(env.PAYMENT_APPROVAL_EMAIL || 'mdaswifrezasarkar@gmail.com');
      const out = [];
      const seen = new Set();
      for (const part of raw.split(/[,;]+/)) {
        const clean = part.trim().toLowerCase();
        if (!clean || /[\r\n\0]/.test(clean) || !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]{2,}$/.test(clean)) continue;
        if (!seen.has(clean)) {
          seen.add(clean);
          out.push(clean);
          if (out.length >= 10) break;
        }
      }
      return out.join(', ');
    })(),
    supportWhatsappNumber: (() => {
      const digits = String(env.SUPPORT_WHATSAPP_NUMBER || '918101683164').replace(/\D/g, '');
      return /^[1-9]\d{9,14}$/.test(digits) ? digits : '';
    })(),
    vapidPublicKey: (env.VAPID_PUBLIC_KEY || '').trim(),
    vapidPrivateKey: (env.VAPID_PRIVATE_KEY || '').trim(),
    vapidSubject: (env.VAPID_SUBJECT || '').trim(),
    telegram: Object.freeze({
      botToken: (env.TELEGRAM_BOT_TOKEN || '').trim(),
      adminChatIdsRaw: (env.TELEGRAM_ADMIN_CHAT_IDS || '').trim(),
      timeoutMs: parseIntOrDefault(env.TELEGRAM_TIMEOUT_MS, 8000, 1500),
      maxRetries: parseIntOrDefault(env.TELEGRAM_MAX_RETRIES, 4, 1),
    }),
    codenaxus: Object.freeze({
      mode: codenaxusMode,
      liveMisconfigured: codenaxusLiveMisconfigured,
      baseUrl: codenaxusBaseUrl,
      apiKey: codenaxusApiKey,
      timeoutMs: parseIntOrDefault(env.CODENAXUS_TIMEOUT_MS, 25000, 500),
    }),
    adminName: (env.ADMIN_NAME || 'Site Admin').trim(),
    adminEmail: (env.ADMIN_EMAIL || 'admin@example.local').trim().toLowerCase(),
    adminPhone: (env.ADMIN_PHONE || '9000000000').trim(),
    adminPassword: env.ADMIN_PASSWORD || '',
    disableBackgroundPoll: env.DISABLE_BACKGROUND_POLL === '1',
    orderRetentionDays: Math.min(365, parseIntOrDefault(env.ORDER_RETENTION_DAYS, 7, 0)),
    cookieSecure: isProd || baseUrl.startsWith('https://'),
  });
}

module.exports = { createConfig };
