'use strict';

const path = require('node:path');
const express = require('express');
const helmet = require('helmet');
const { createPrimeApiClient } = require('./primeapi');
const { createCodeNaxusClient } = require('./codenaxus');
const { createPayflowClient } = require('./payflow');
const { createAuthMiddleware } = require('./middleware/auth');
const { createAntiTamperMiddleware, rejectPrototypePollution } = require('./middleware/security');
const { createRateLimiter } = require('./middleware/rateLimit');
const { compressResponse } = require('./middleware/compress');
const { createQrLoginService } = require('./services/qrLogin');
const { createMailQueueService } = require('./services/mailQueue');
const { createMailer } = require('./services/mailer');
const { createWalletService } = require('./services/wallet');
const { createOrderService } = require('./services/orders');
const { createCatalogService } = require('./services/catalog');
const { createCatalogSyncService } = require('./services/catalogSync');
const { createWebPushService } = require('./services/webPush');
const { createTelegramService } = require('./services/telegram/telegram.service');
const { createQuickChecksService } = require('./services/quickChecks');
const { CATALOG_BY_SLUG } = require('./data/primeapiCatalog');
const { createPublicRouter } = require('./routes/public');
const { createAuthRouter } = require('./routes/auth');
const { createOrdersRouter } = require('./routes/orders');
const { createServicesRouter } = require('./routes/services');
const { createWalletRouter } = require('./routes/wallet');
const { createPayflowWebhookRouter } = require('./routes/webhooks');
const { createMailRelayRouter } = require('./routes/mailRelay');
const { createPushRouter } = require('./routes/push');
const { createAdminRouter } = require('./routes/admin');

function createApp(config, db) {
  const app = express();
  app.disable('x-powered-by');
  if (config.trustProxy) {
    app.set('trust proxy', 1);
  }

  // Strict security headers including CSP (zero inline scripts or handlers).
  app.use(
    helmet({
      contentSecurityPolicy: {
        useDefaults: false,
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          scriptSrcAttr: ["'none'"],
          styleSrc: ["'self'", 'https://fonts.googleapis.com'],
          styleSrcAttr: ["'unsafe-inline'"],
          fontSrc: ["'self'", 'https://fonts.gstatic.com'],
          imgSrc: ["'self'", 'data:', 'blob:'],
          connectSrc: ["'self'"],
          workerSrc: ["'self'"],
          manifestSrc: ["'self'"],
          objectSrc: ["'none'"],
          frameAncestors: ["'none'"],
          baseUri: ["'self'"],
          formAction: ["'self'"],
        },
      },
      crossOriginEmbedderPolicy: false,
      frameguard: { action: 'deny' },
      hsts: config.isProd ? { maxAge: 31536000, includeSubDomains: true, preload: true } : false,
      referrerPolicy: { policy: 'same-origin' },
    })
  );

  app.use((_req, res, next) => {
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
    res.setHeader('X-Permitted-Cross-Domain-Policies', 'none');
    next();
  });

  app.use(createAntiTamperMiddleware(config));
  app.use(compressResponse());

  const primeApi = createPrimeApiClient(config, db);
  const codeNaxus = createCodeNaxusClient(config);
  const payflow = createPayflowClient(config);
  const auth = createAuthMiddleware(db, config);
  const qrLogin = createQrLoginService(db, config);
  const mailQueue = createMailQueueService(db, config);
  const mailer = createMailer(config, { mailQueue });
  app.locals.flushDurableState = () => {};
  const webPush = createWebPushService(db, config);
  const telegram = createTelegramService(db, config);
  const walletService = createWalletService(db, config, payflow, mailer, webPush, telegram);
  const orderService = createOrderService(db, config, primeApi, walletService, payflow, mailer, webPush, telegram);
  const catalogService = createCatalogService(db, config, primeApi, mailer, webPush, telegram, codeNaxus);
  const catalogSync = createCatalogSyncService(db, config, primeApi, mailer, webPush, telegram);
  const quickChecks = createQuickChecksService(db, config, mailer, webPush, telegram);

  // Mount signed PayFlow webhook endpoint BEFORE express.json() so HMAC-SHA256 verifies raw bytes.
  app.use(
    '/api/webhooks',
    createPayflowWebhookRouter({ db, config, payflow, walletService, orderService, mailer })
  );

  // Tight JSON body limits on endpoints that never accept file uploads (memory/DoS defense).
  app.use(['/api/auth', '/api/admin-auth', '/api/wallet'], express.json({ limit: '32kb' }));
  app.use('/api/push', express.json({ limit: '8kb' }));
  app.use('/api/public', express.json({ limit: '6mb' }));
  app.use('/api/mail-relay', express.json({ limit: '64kb' }));
  // Compressed base64 photo upload up to 5 MB raw (~6.7 MB base64).
  app.use(express.json({ limit: '8mb' }));
  app.use(express.urlencoded({ extended: false, limit: '256kb' }));
  app.use(rejectPrototypePollution);

  const globalApiLimit = createRateLimiter({
    windowMs: 60 * 1000,
    max: config.rateLimits.globalMax,
    skipFn: (req) =>
      req.path === '/health' ||
      req.path.startsWith('/webhooks/') ||
      req.path.startsWith('/mail-relay/') ||
      (config.nodeEnv === 'test' && !config.enableRateLimitInTest),
    message: 'Rate limit exceeded (120 requests/minute). Please slow down and retry shortly.',
  });

  // Scope rate limiting, session loading, same-origin checks, and no-store cache headers strictly to /api
  // so static assets never incur SQLite lookups.
  app.use('/api', (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  app.use('/api', globalApiLimit);
  app.use('/api', auth.loadSession);
  app.use('/api', auth.requireSameOrigin);

  // Health endpoint (non-sensitive).
  app.get('/api/health', (_req, res) => {
    res.json({
      status: true,
      service: 'sarathidesk-ll-exam-portal',
      mode: primeApi.mode,
      payment_gateway: payflow.mode,
    });
  });

  // Flush durable state (users, wallet ledger, orders) to Neon Postgres immediately after
  // successful mutations so zero paid debits or orders are lost on Render Free restarts.
  app.use(['/api/wallet', '/api/orders', '/api/services', '/api/push', '/api/admin', '/api/webhooks'], (req, res, next) => {
    const m = req.method;
    if (m === 'POST' || m === 'PUT' || m === 'PATCH' || m === 'DELETE') {
      res.on('finish', () => {
        if (res.statusCode < 400 && typeof app.locals.flushDurableState === 'function') {
          app.locals.flushDurableState();
        }
      });
    }
    return next();
  });

  app.use('/api/mail-relay', createMailRelayRouter({ config, mailQueue }));
  app.use('/api/public', createPublicRouter({ config, auth, quickChecks }));
  app.use('/api', createAuthRouter({ db, config, primeApi, payflow, auth, qrLogin, mailer, telegram }));
  app.use('/api/orders', createOrdersRouter({ db, config, auth, orderService }));
  app.use('/api/services', createServicesRouter({ db, config, auth, catalogService }));
  app.use('/api/wallet', createWalletRouter({ db, config, auth, walletService }));
  app.use('/api/push', createPushRouter({ config, auth, webPush }));
  app.use('/api/admin', createAdminRouter({ db, config, primeApi, payflow, auth, orderService, walletService, catalogService, catalogSync, telegram, quickChecks }));

  // Unknown API routes return clean JSON 404.
  app.use('/api', (_req, res) => {
    res.status(404).json({ status: false, code: 404, error: 'API endpoint not found.' });
  });

  // Static public frontend assets (uploads/screenshots/db/private_views are strictly outside public/).
  const publicDir = path.join(config.rootDir, 'public');
  const privateViewsDir = path.join(config.rootDir, 'private_views');

  // Strict server-side gating for Admin Panel HTML & JS bundles BEFORE express.static.
  // All admin templates and scripts live strictly inside private_views/ (zero admin files in public/).
  // Regular users receive HTTP 403 across all admin paths, casings, subpaths, and scripts.
  app.all(/^\/js\/admin\.js(?:\/.*)?$/i, auth.loadSession, (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    if (!req.user || req.user.role !== 'admin') {
      return res.status(403).json({ status: false, code: 403, error: 'Admin access required.' });
    }
    res.locals.cacheCompressedStatic = true;
    res.locals.compressCacheKey = 'private:admin.js';
    return res.sendFile(path.join(privateViewsDir, 'admin.js'));
  });

  app.all(/^\/js\/admin-login\.js(?:\/.*)?$/i, auth.loadSession, (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    if (req.user && req.user.role !== 'admin') {
      return res.status(403).json({ status: false, code: 403, error: 'Admin access required.' });
    }
    res.locals.cacheCompressedStatic = true;
    res.locals.compressCacheKey = 'private:admin-login.js';
    return res.sendFile(path.join(privateViewsDir, 'admin-login.js'));
  });

  app.all(/^\/admin(?:\/.*|\.html.*)?$/i, auth.loadSession, (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    const isAdminEntry =
      req.method === 'GET' && /^\/admin(?:\/|\.html)?$/i.test(req.path);
    if (req.user && req.user.role !== 'admin') {
      const wantsJson = String(req.get('accept') || '').includes('application/json') && !String(req.get('accept') || '').includes('text/html');
      if (req.method !== 'GET' || wantsJson) {
        return res.status(403).json({ status: false, code: 403, error: 'Admin access required.' });
      }
      return res.status(403).sendFile(path.join(privateViewsDir, 'admin-denied.html'));
    }
    if (!isAdminEntry) {
      return res.status(404).json({ status: false, code: 404, error: 'Not found.' });
    }
    res.locals.cacheCompressedStatic = true;
    if (!req.user) {
      res.locals.compressCacheKey = 'private:admin-login.html';
      return res.sendFile(path.join(privateViewsDir, 'admin-login.html'));
    }
    res.locals.compressCacheKey = 'private:admin.html';
    return res.sendFile(path.join(privateViewsDir, 'admin.html'));
  });

  // Server-side WhatsApp support redirect so the phone number is never exposed in HTML/JS/CSS.
  app.get('/support/whatsapp', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    const digits = String(config.supportWhatsappNumber || '').replace(/\D/g, '');
    if (!/^[1-9]\d{9,14}$/.test(digits)) {
      return res.status(503).json({ status: false, code: 503, error: 'WhatsApp support is currently unavailable.' });
    }
    return res.redirect(302, `https://wa.me/${digits}`);
  });

  // Full directory page listing all 21 main services & all 84 sub-services.
  app.get(['/services', '/services/'], (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.locals.cacheCompressedStatic = true;
    res.locals.compressCacheKey = 'public:services.html';
    return res.sendFile(path.join(publicDir, 'services.html'));
  });

  // Individual dedicated page for every allowlisted service (/services/:slug).
  app.get('/services/:slug', (req, res) => {
    const slug = String(req.params.slug || '').trim().toLowerCase();
    if (!/^[a-z0-9-]{2,80}$/.test(slug) || !CATALOG_BY_SLUG.has(slug)) {
      return res.status(404).sendFile(path.join(publicDir, 'index.html'));
    }
    res.setHeader('Cache-Control', 'no-store');
    res.locals.cacheCompressedStatic = true;
    res.locals.compressCacheKey = 'public:service.html';
    return res.sendFile(path.join(publicDir, 'service.html'));
  });

  // Serve reset-password & qr-approve BEFORE express.static so no-referrer & no-store headers always apply.
  app.get(['/reset-password', '/reset-password.html'], (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.locals.cacheCompressedStatic = true;
    res.locals.compressCacheKey = 'public:reset-password.html';
    return res.sendFile(path.join(publicDir, 'reset-password.html'));
  });

  app.get(['/qr-approve', '/qr-approve.html'], (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.locals.cacheCompressedStatic = true;
    res.locals.compressCacheKey = 'public:qr-approve.html';
    return res.sendFile(path.join(publicDir, 'qr-approve.html'));
  });

  app.use(
    express.static(publicDir, {
      dotfiles: 'deny',
      extensions: ['html'],
      maxAge: 0,
      setHeaders: (res, filePath) => {
        if (/\.(?:html|js|css)$/i.test(filePath)) {
          // Force ETag revalidation so Cloudflare/proxies never mix new HTML with 4h-stale JS/CSS.
          res.setHeader('Cache-Control', 'no-cache, must-revalidate');
        } else if (config.isProd) {
          res.setHeader('Cache-Control', 'public, max-age=86400');
        }
      },
    })
  );

  // Error handler (never leak internals/stacks).
  app.use((err, _req, res, _next) => {
    if (err?.type === 'entity.too.large') {
      return res.status(413).json({
        status: false,
        code: 413,
        error: 'Request payload too large. Please compress the photo and try again.',
      });
    }
    if (err instanceof SyntaxError && err.status === 400) {
      return res.status(400).json({ status: false, code: 400, error: 'Malformed JSON body.' });
    }
    console.error('[server error]', err?.message || err);
    return res.status(500).json({ status: false, code: 500, error: 'Internal server error.' });
  });

  return { app, primeApi, codeNaxus, auth, qrLogin, walletService, orderService, catalogService, catalogSync, mailer, mailQueue, webPush, telegram };
}

module.exports = { createApp };
