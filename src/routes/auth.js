'use strict';

const express = require('express');
const { hashPassword, verifyPassword, dummyVerifyPassword } = require('../crypto');
const { validateRegisterInput, validateLoginInput, normalizeIdentifier } = require('../validators');
const { getSettings, getServiceOverrides, getUserServicePrices, runInTransaction } = require('../db');
const { PRIMEAPI_STATES } = require('../constants');
const { logAudit } = require('../services/audit');
const { createRateLimiter } = require('../middleware/rateLimit');
const {
  createResetOrigin,
  issuePasswordResetToken,
  findValidResetToken,
} = require('../services/passwordReset');

function createAuthRouter({ db, config, primeApi, payflow = null, auth, qrLogin, mailer = null, telegram = null }) {
  const router = express.Router();

  const skipInTest = () => config.nodeEnv === 'test' && !config.enableRateLimitInTest;

  const authWriteLimit = createRateLimiter({
    windowMs: 60 * 1000,
    max: config.rateLimits.authMax,
    skipFn: skipInTest,
    message: 'Too many authentication attempts. Please wait a minute.',
  });

  function normalizedIdentifierKey(req) {
    const raw = String(req.body?.identifier || req.body?.email || req.body?.phone || '').trim();
    if (!raw) return '';
    const norm = normalizeIdentifier(raw);
    return `${norm.type}:${norm.value}`.slice(0, 120);
  }

  // Per-account brute-force protection across distributed IPs (normalizes phone aliases like +91/0/spaces).
  const authIdentifierLimit = createRateLimiter({
    windowMs: 5 * 60 * 1000,
    max: config.rateLimits.authIdentifierMax,
    keyFn: (req) => `id:${normalizedIdentifierKey(req)}`,
    skipFn: (req) => skipInTest() || !normalizedIdentifierKey(req),
    message: 'Too many sign-in attempts for this account. Please wait 5 minutes.',
  });

  const qrActionLimit = createRateLimiter({
    windowMs: 60 * 1000,
    max: config.rateLimits.qrActionMax,
    skipFn: skipInTest,
    message: 'Too many QR verification attempts. Please wait a minute.',
  });

  const qrChallengeLimit = createRateLimiter({
    windowMs: 60 * 1000,
    max: config.rateLimits.qrChallengeMax,
    skipFn: skipInTest,
    message: 'Too many QR challenges generated. Please wait a moment.',
  });

  const qrStatusLimit = createRateLimiter({
    windowMs: 60 * 1000,
    max: config.rateLimits.qrStatusMax,
    skipFn: skipInTest,
    message: 'Too many QR status checks. Please slow down.',
  });

  // Dedicated registration limit (15-min window per IP) to stop bulk fake-account creation.
  const registerIpLimit = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    max: config.rateLimits.registerMax ?? 5,
    keyFn: (req) => `reg-ip:${req.ip}`,
    skipFn: skipInTest,
    message: 'Too many account registrations from this IP. Please wait 15 minutes and try again.',
  });

  // Strict forgot/reset limits (15-min window) to prevent email bombing & token probing.
  const forgotIpLimit = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    max: config.rateLimits.forgotMax ?? 5,
    keyFn: (req) => `forgot-ip:${req.ip}`,
    skipFn: skipInTest,
    message: 'Too many password reset requests. Please wait 15 minutes and try again.',
  });
  const forgotIdLimit = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    max: config.rateLimits.forgotMax ?? 5,
    keyFn: (req) => `forgot-id:${normalizedIdentifierKey(req)}`,
    skipFn: (req) => skipInTest() || !normalizedIdentifierKey(req),
    message: 'Too many password reset requests for this account. Please wait 15 minutes.',
  });
  const resetPasswordLimit = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    max: config.rateLimits.resetMax ?? 10,
    keyFn: (req) => `reset-ip:${req.ip}`,
    skipFn: skipInTest,
    message: 'Too many password reset attempts. Please wait 15 minutes.',
  });

  // Public non-secret configuration for UI bootstrap (applies signed-in user's custom LL/Reset pricing).
  router.get('/config', (req, res) => {
    const settings = getSettings(db);
    const overrides = getServiceOverrides(db);
    const llOv = overrides.get('ll-exam-pass');
    let llPrice = settings.ll_exam_price_inr;
    let resetPrice = settings.password_reset_price_inr;
    if (req.user) {
      const userPrices = getUserServicePrices(db, req.user.id);
      if (userPrices.has('ll-exam-pass')) llPrice = userPrices.get('ll-exam-pass');
      if (userPrices.has('ll-exam-pass-password-reset')) resetPrice = userPrices.get('ll-exam-pass-password-reset');
    }
    const llAdminDisabled = llOv ? Boolean(llOv.admin_disabled) : false;
    const llUpstreamAvailable = llOv ? Boolean(llOv.upstream_available) : true;
    const llFulfillmentMode = llOv && llOv.fulfillment_mode === 'manual' ? 'manual' : 'api';
    const llEnabled = (llFulfillmentMode === 'manual' || llUpstreamAvailable) && !llAdminDisabled;
    const isAdmin = Boolean(req.user && req.user.role === 'admin');
    const payload = {
      ll_exam_price_inr: llPrice,
      ll_exam_enabled: llEnabled,
      ll_exam_admin_disabled: llAdminDisabled,
      ll_exam_upstream_available: llUpstreamAvailable,
      password_reset_price_inr: resetPrice,
      min_wallet_topup_inr: settings.min_wallet_topup_inr,
      upi_id: settings.upi_id,
      upi_payee_name: settings.upi_payee_name,
      primeapi_mode: primeApi.mode,
      payment_gateway: payflow ? payflow.mode : 'builtin',
      qr_challenge_ttl_sec: config.qrChallengeTtlSec,
      manual_status_cooldown_ms: config.manualStatusCooldownMs,
      states: PRIMEAPI_STATES,
    };
    // Keep LL Exam manual vs API routing strictly hidden from non-admin users.
    if (isAdmin) {
      payload.ll_exam_fulfillment_mode = llFulfillmentMode;
    }
    res.json({
      status: true,
      data: payload,
    });
  });

  router.get('/auth/me', (req, res) => {
    if (!req.user || !req.session) {
      return res.json({ status: true, data: { authenticated: false, user: null, csrf_token: null } });
    }
    return res.json({
      status: true,
      data: {
        authenticated: true,
        user: req.user,
        csrf_token: req.session.csrfToken,
        login_method: req.session.loginMethod,
        session_id: req.session.id,
      },
    });
  });

  router.post('/auth/register', authWriteLimit, registerIpLimit, (req, res) => {
    const parsed = validateRegisterInput(req.body);
    if (!parsed.ok) {
      return res.status(422).json({ status: false, code: 422, field: parsed.field, error: parsed.error });
    }
    const { name, email, phone, password, state, city } = parsed.value;

    const dup = db
      .prepare('SELECT email, phone FROM users WHERE email = ? OR phone = ? LIMIT 1')
      .get(email, phone);
    if (dup) {
      const msg =
        dup.email === email
          ? 'An account with this email address already exists.'
          : 'An account with this mobile number already exists.';
      return res.status(409).json({ status: false, code: 409, error: msg });
    }

    const now = new Date().toISOString();
    const passwordHash = hashPassword(password);
    const info = db
      .prepare(
        `INSERT INTO users (name, email, phone, state, city, password_hash, role, is_active, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 'user', 1, ?, ?)`
      )
      .run(name, email, phone, state, city, passwordHash, now, now);

    const userId = Number(info.lastInsertRowid);
    const { csrfToken } = auth.createSession(res, req, userId, 'password');

    logAudit(db, {
      actorUserId: userId,
      action: 'auth.registered',
      entityType: 'user',
      entityId: userId,
      ip: auth.getClientIp(req),
    });

    const user = db
      .prepare('SELECT id, name, email, phone, state, city, role, wallet_balance_inr, created_at FROM users WHERE id = ?')
      .get(userId);
    if (telegram && telegram.enabled) {
      telegram
        .sendTelegramNotifications(
          {
            dedupeKey: `user_reg:${userId}`,
            requestType: 'user_registered',
            emoji: '👤',
            title: 'NEW USER REGISTERED',
            requestId: `USR-${userId}`,
            customerName: name,
            customerMobile: phone,
            customerEmail: email,
            service: 'Account Registration',
            status: 'Active',
            state: [city, state].filter(Boolean).join(', ') || null,
            source: 'Amar Sarathi Website',
            adminUrl: `${config.baseUrl}/admin?tab=users`,
          },
          { background: true }
        )
        .catch(() => {});
    }
    if (typeof req.app?.locals?.flushDurableState === 'function') {
      req.app.locals.flushDurableState();
    }
    return res.status(201).json({
      status: true,
      code: 201,
      data: { user, csrf_token: csrfToken },
    });
  });

  router.post('/auth/login', authWriteLimit, authIdentifierLimit, (req, res) => {
    const parsed = validateLoginInput(req.body);
    if (!parsed.ok) {
      return res.status(422).json({ status: false, code: 422, field: parsed.field, error: parsed.error });
    }
    const { identifier, password } = parsed.value;
    // Explicit static SQL branches (zero interpolated SQL).
    const user =
      identifier.type === 'email'
        ? db.prepare('SELECT * FROM users WHERE email = ? LIMIT 1').get(identifier.value)
        : db.prepare('SELECT * FROM users WHERE phone = ? LIMIT 1').get(identifier.value);

    // Run constant-time dummy scrypt hash when user is missing to resist timing enumeration.
    const validPassword = user ? verifyPassword(password, user.password_hash) : (dummyVerifyPassword(password), false);
    if (!user || !validPassword) {
      logAudit(db, {
        action: 'auth.login_failed',
        ip: auth.getClientIp(req),
        metadata: { type: identifier.type },
      });
      return res.status(401).json({
        status: false,
        code: 401,
        error: 'Invalid credentials. Please check your email/mobile and password.',
      });
    }
    if (!user.is_active) {
      return res.status(403).json({
        status: false,
        code: 403,
        error: 'This account has been disabled. Please contact the administrator.',
      });
    }

    const { csrfToken } = auth.createSession(res, req, user.id, 'password');
    logAudit(db, {
      actorUserId: user.id,
      action: 'auth.login',
      entityType: 'user',
      entityId: user.id,
      ip: auth.getClientIp(req),
      metadata: { method: 'password' },
    });

    return res.json({
      status: true,
      data: {
        user: {
          id: user.id,
          name: user.name,
          email: user.email,
          phone: user.phone,
          state: user.state || null,
          city: user.city || null,
          role: user.role,
          wallet_balance_inr: Math.round(Number(user.wallet_balance_inr || 0) * 100) / 100,
          created_at: user.created_at,
        },
        csrf_token: csrfToken,
      },
    });
  });

  // Public Forgot Password request: strictly non-enumerating & never issues links for admin accounts.
  // Sends email asynchronously via SMTP when configured (constant timing; zero token leakage over HTTP).
  router.post('/auth/forgot-password', forgotIpLimit, forgotIdLimit, (req, res) => {
    const rawId = String(req.body?.identifier || req.body?.email || req.body?.phone || '').trim();
    if (!rawId) {
      return res.status(422).json({
        status: false,
        code: 422,
        field: 'identifier',
        error: 'Enter your registered email address or mobile number.',
      });
    }

    const genericMsg =
      'If a user account matches that email or mobile number, a single-use password reset link (valid for 15 minutes) has been sent to the registered email address.';

    const id = normalizeIdentifier(rawId);
    const user =
      id.type === 'email'
        ? db.prepare('SELECT id, name, email, role, is_active FROM users WHERE email = ? LIMIT 1').get(id.value)
        : db.prepare('SELECT id, name, email, role, is_active FROM users WHERE phone = ? LIMIT 1').get(id.value);

    if (user && user.is_active && user.role === 'user') {
      const origin = createResetOrigin(req, config);
      const issued = issuePasswordResetToken(db, {
        userId: user.id,
        ip: auth.getClientIp(req),
        origin,
      });
      if (mailer && mailer.enabled && user.email) {
        mailer
          .sendPasswordResetEmail({
            to: user.email,
            name: user.name,
            resetUrl: issued.resetUrl,
            ttlMinutes: issued.ttlMinutes,
          })
          .then((mailRes) => {
            if (!mailRes.ok) {
              console.error('[mailer] Password reset email failed:', mailRes.error);
            }
          })
          .catch((err) => {
            console.error('[mailer] Password reset email error:', err?.message || err);
          });
      } else if (!config.isProd && config.nodeEnv !== 'test') {
        console.log(`\n[Password Reset Link Generated — expires in ${issued.ttlMinutes} min]\n  User ID: ${user.id}\n  Link:    ${issued.resetUrl}\n`);
      }
      logAudit(db, {
        actorUserId: user.id,
        action: 'auth.password_reset_requested',
        entityType: 'user',
        entityId: user.id,
        ip: auth.getClientIp(req),
        metadata: { emailed: Boolean(mailer && mailer.enabled) },
      });
    } else {
      logAudit(db, {
        action: 'auth.password_reset_requested_noop',
        ip: auth.getClientIp(req),
        metadata: { type: id.type },
      });
    }

    return res.json({ status: true, data: { message: genericMsg } });
  });

  // Verify whether a password reset token is currently valid (zero PII exposed).
  router.get('/auth/reset-password/check', resetPasswordLimit, (req, res) => {
    const token = String(req.query.token || '');
    const row = findValidResetToken(db, token);
    if (!row) {
      return res.status(400).json({
        status: false,
        code: 400,
        error: 'This password reset link is invalid or has expired.',
      });
    }
    return res.json({ status: true, data: { valid: true, expires_at: row.expires_at } });
  });

  // Consume single-use token, update password with fresh scrypt hash, and revoke ALL active sessions.
  router.post('/auth/reset-password', resetPasswordLimit, (req, res) => {
    const token = String(req.body?.token || '').trim();
    const password = String(req.body?.password || '');
    const confirmPassword =
      req.body?.confirm_password !== undefined ? String(req.body.confirm_password) : password;

    if (password.length < 8 || password.length > 128) {
      return res.status(422).json({
        status: false,
        code: 422,
        field: 'password',
        error: 'New password must be between 8 and 128 characters long.',
      });
    }
    if (confirmPassword !== password) {
      return res.status(422).json({
        status: false,
        code: 422,
        field: 'confirm_password',
        error: 'Passwords do not match.',
      });
    }

    const nowIso = new Date().toISOString();
    const nextHash = hashPassword(password);
    const result = runInTransaction(db, () => {
      const row = findValidResetToken(db, token);
      if (!row) {
        return { ok: false };
      }
      db.prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?').run(
        nextHash,
        nowIso,
        row.user_id
      );
      db.prepare('UPDATE password_reset_tokens SET used_at = ? WHERE id = ?').run(nowIso, row.id);
      db.prepare('DELETE FROM password_reset_tokens WHERE user_id = ? AND id != ?').run(
        row.user_id,
        row.id
      );
      db.prepare('DELETE FROM sessions WHERE user_id = ?').run(row.user_id);
      return { ok: true, userId: row.user_id };
    });

    if (!result.ok) {
      return res.status(400).json({
        status: false,
        code: 400,
        error: 'This password reset link is invalid or has expired.',
      });
    }

    auth.clearSession(res, req);
    logAudit(db, {
      actorUserId: result.userId,
      action: 'auth.password_reset_completed',
      entityType: 'user',
      entityId: result.userId,
      ip: auth.getClientIp(req),
    });

    if (telegram && telegram.enabled) {
      telegram
        .sendTelegramNotifications(
          {
            dedupeKey: `pw_reset:${result.userId}:${Date.now()}`,
            requestType: 'admin_security',
            emoji: '🔐',
            title: 'USER PASSWORD RESET COMPLETED',
            requestId: `USR-${result.userId}`,
            customerName: `User #${result.userId}`,
            service: 'Account Security',
            status: 'Password Changed',
            source: 'Amar Sarathi Website',
            adminUrl: `${config.baseUrl}/admin?tab=users`,
          },
          { background: true }
        )
        .catch(() => {});
    }
    if (typeof req.app?.locals?.flushDurableState === 'function') {
      req.app.locals.flushDurableState();
    }
    return res.json({
      status: true,
      data: { reset: true, message: 'Password updated! Please sign in with your new password.' },
    });
  });

  // Dedicated Admin Sign-In endpoint: strictly refuses non-admin accounts and sets NO cookie for them.
  router.post('/admin-auth/login', authWriteLimit, authIdentifierLimit, (req, res) => {
    const parsed = validateLoginInput(req.body);
    if (!parsed.ok) {
      return res.status(422).json({ status: false, code: 422, field: parsed.field, error: parsed.error });
    }
    const { identifier, password } = parsed.value;
    const user =
      identifier.type === 'email'
        ? db.prepare('SELECT * FROM users WHERE email = ? LIMIT 1').get(identifier.value)
        : db.prepare('SELECT * FROM users WHERE phone = ? LIMIT 1').get(identifier.value);

    const validPassword = user ? verifyPassword(password, user.password_hash) : (dummyVerifyPassword(password), false);
    if (!user || !validPassword) {
      logAudit(db, {
        action: 'admin.login_failed',
        ip: auth.getClientIp(req),
        metadata: { type: identifier.type },
      });
      return res.status(401).json({
        status: false,
        code: 401,
        error: 'Invalid credentials.',
      });
    }
    if (!user.is_active) {
      return res.status(403).json({
        status: false,
        code: 403,
        error: 'This account is disabled.',
      });
    }
    if (user.role !== 'admin') {
      logAudit(db, {
        actorUserId: user.id,
        action: 'admin.login_denied_non_admin',
        entityType: 'user',
        entityId: user.id,
        ip: auth.getClientIp(req),
      });
      return res.status(403).json({
        status: false,
        code: 403,
        error: 'Access denied. Administrator privileges required.',
      });
    }

    const { csrfToken } = auth.createSession(res, req, user.id, 'password');
    logAudit(db, {
      actorUserId: user.id,
      action: 'admin.login',
      entityType: 'user',
      entityId: user.id,
      ip: auth.getClientIp(req),
    });

    return res.json({
      status: true,
      data: {
        user: {
          id: user.id,
          name: user.name,
          email: user.email,
          phone: user.phone,
          state: user.state || null,
          city: user.city || null,
          role: user.role,
          wallet_balance_inr: Math.round(Number(user.wallet_balance_inr || 0) * 100) / 100,
          created_at: user.created_at,
        },
        csrf_token: csrfToken,
      },
    });
  });

  router.post('/auth/logout', auth.requireCsrf, (req, res) => {
    if (req.user) {
      logAudit(db, {
        actorUserId: req.user.id,
        action: 'auth.logout',
        entityType: 'user',
        entityId: req.user.id,
        ip: auth.getClientIp(req),
      });
    }
    auth.clearSession(res, req);
    res.json({ status: true, data: { logged_out: true } });
  });

  router.get('/auth/sessions', auth.requireAuth, (req, res) => {
    const rows = db
      .prepare(
        `SELECT id, login_method, user_agent, ip_address, created_at, last_seen_at, expires_at
         FROM sessions WHERE user_id = ? ORDER BY last_seen_at DESC`
      )
      .all(req.user.id);
    res.json({
      status: true,
      data: {
        sessions: rows.map((r) => ({ ...r, is_current: r.id === req.session.id })),
      },
    });
  });

  router.post('/auth/sessions/revoke-others', auth.requireAuth, auth.requireCsrf, (req, res) => {
    const info = db
      .prepare('DELETE FROM sessions WHERE user_id = ? AND id != ?')
      .run(req.user.id, req.session.id);
    logAudit(db, {
      actorUserId: req.user.id,
      action: 'auth.revoked_other_sessions',
      entityType: 'user',
      entityId: req.user.id,
      ip: auth.getClientIp(req),
      metadata: { count: info.changes },
    });
    res.json({ status: true, data: { revoked_count: info.changes } });
  });

  // ---- Rotating One-Time QR Code Login Flow ----

  router.post('/auth/qr/challenge', qrChallengeLimit, async (req, res) => {
    // Prefer configured APP_BASE_URL to prevent Host-header poisoning in QR links.
    // Allow loopback host override in local development/tests when listening on ephemeral ports.
    let origin = config.baseUrl;
    const host = String(req.get('host') || '');
    if (!config.isProd && /^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(host)) {
      origin = `${req.protocol}://${host}`;
    }
    const challenge = await qrLogin.createChallenge({
      ip: auth.getClientIp(req),
      userAgent: req.get('user-agent') || '',
      origin,
    });

    // Bind polling exclusively to this requesting browser via HttpOnly cookie.
    auth.setQrPollCookie(res, challenge.challengeId, challenge.pollSecret, challenge.ttlSec + 10);

    return res.status(201).json({
      status: true,
      code: 201,
      data: {
        challenge_id: challenge.challengeId,
        match_code: challenge.matchCode,
        expires_at: challenge.expiresAt,
        ttl_sec: challenge.ttlSec,
        qr_data_url: challenge.qrDataUrl,
        approve_url: challenge.approveUrl,
      },
    });
  });

  router.get('/auth/qr/status', qrStatusLimit, (req, res) => {
    const binding = auth.readQrPollCookie(req);
    if (!binding) {
      return res.json({ status: true, data: { state: 'MISSING' } });
    }
    const result = qrLogin.pollAndConsume(binding);
    if (!result.ok) {
      auth.clearQrPollCookie(res);
      return res.status(400).json({ status: false, code: 400, error: result.error });
    }
    if (result.status === 'CONSUMED') {
      const user = db
        .prepare('SELECT id, name, email, phone, role, wallet_balance_inr, is_active, created_at FROM users WHERE id = ? LIMIT 1')
        .get(result.approvedUserId);
      auth.clearQrPollCookie(res);
      if (!user || !user.is_active) {
        return res.status(403).json({ status: false, code: 403, error: 'Account is inactive.' });
      }
      const { csrfToken } = auth.createSession(res, req, user.id, 'qr');
      logAudit(db, {
        actorUserId: user.id,
        action: 'auth.login',
        entityType: 'user',
        entityId: user.id,
        ip: auth.getClientIp(req),
        metadata: { method: 'qr', challengeId: result.challengeId },
      });
      return res.json({
        status: true,
        data: {
          state: 'AUTHENTICATED',
          user: {
            id: user.id,
            name: user.name,
            email: user.email,
            phone: user.phone,
            role: user.role,
            wallet_balance_inr: Math.round(Number(user.wallet_balance_inr || 0) * 100) / 100,
            created_at: user.created_at,
          },
          csrf_token: csrfToken,
        },
      });
    }
    if (result.status === 'EXPIRED' || result.status === 'DENIED') {
      auth.clearQrPollCookie(res);
    }
    return res.json({ status: true, data: { state: result.status, expires_at: result.expiresAt || null } });
  });

  // Approving phone/secondary device reads challenge metadata (requires auth so scanners can't probe silently).
  router.get('/auth/qr/inspect', auth.requireAuth, qrActionLimit, (req, res) => {
    const token = String(req.query.token || '');
    const result = qrLogin.inspectToken(token);
    if (!result.ok) {
      return res.status(result.code || 400).json({ status: false, code: result.code || 400, error: result.error });
    }
    return res.json({ status: true, data: result.value });
  });

  router.post('/auth/qr/approve', auth.requireAuth, auth.requireCsrf, qrActionLimit, (req, res) => {
    const token = String(req.body?.token || '');
    const matchCode = String(req.body?.match_code || '');
    const result = qrLogin.approveToken({
      token,
      matchCode,
      userId: req.user.id,
      ip: auth.getClientIp(req),
      userAgent: req.get('user-agent') || '',
    });
    if (!result.ok) {
      return res.status(result.code || 400).json({ status: false, code: result.code || 400, error: result.error });
    }
    return res.json({ status: true, data: { approved: true, challenge_id: result.challengeId } });
  });

  router.post('/auth/qr/deny', auth.requireAuth, auth.requireCsrf, qrActionLimit, (req, res) => {
    const token = String(req.body?.token || '');
    const result = qrLogin.denyToken({
      token,
      userId: req.user.id,
      ip: auth.getClientIp(req),
      userAgent: req.get('user-agent') || '',
    });
    if (!result.ok) {
      return res.status(result.code || 400).json({ status: false, code: result.code || 400, error: result.error });
    }
    return res.json({ status: true, data: { denied: true } });
  });

  return router;
}

module.exports = { createAuthRouter };
