'use strict';

const { randomToken, sha256Hex, timingSafeEqualString } = require('../crypto');
const { prepareCached } = require('../db');

const SESSION_COOKIE = 'll_session';
const QR_POLL_COOKIE = 'll_qr_poll';

function parseCookies(cookieHeader) {
  const out = Object.create(null);
  if (!cookieHeader || typeof cookieHeader !== 'string') return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const rawVal = part.slice(idx + 1).trim();
    try {
      out[key] = decodeURIComponent(rawVal);
    } catch {
      out[key] = rawVal;
    }
  }
  return out;
}

function buildCookieHeader(name, value, options = {}) {
  const parts = [`${name}=${encodeURIComponent(value)}`];
  parts.push(`Path=${options.path || '/'}`);
  if (options.httpOnly !== false) parts.push('HttpOnly');
  parts.push(`SameSite=${options.sameSite || 'Lax'}`);
  if (options.secure) parts.push('Secure');
  if (options.maxAgeSec !== undefined) parts.push(`Max-Age=${Math.max(0, Math.floor(options.maxAgeSec))}`);
  return parts.join('; ');
}

function appendSetCookie(res, cookieStr) {
  const prev = res.getHeader('Set-Cookie');
  if (!prev) {
    res.setHeader('Set-Cookie', [cookieStr]);
  } else if (Array.isArray(prev)) {
    res.setHeader('Set-Cookie', [...prev, cookieStr]);
  } else {
    res.setHeader('Set-Cookie', [String(prev), cookieStr]);
  }
}

function createAuthMiddleware(db, config) {
  function getClientIp(req) {
    return String(req.ip || req.socket?.remoteAddress || '').slice(0, 64);
  }

  function createSession(res, req, userId, loginMethod = 'password') {
    // Rotate cleanly: revoke any prior session row held by this browser cookie so stale sessions cannot linger.
    const priorCookies = req && req.headers ? parseCookies(req.headers.cookie) : null;
    const priorToken = priorCookies ? priorCookies[SESSION_COOKIE] : null;
    if (priorToken) {
      db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha256Hex(priorToken));
    }

    const token = randomToken(32);
    const csrfToken = randomToken(24);
    const tokenHash = sha256Hex(token);
    const nowMs = Date.now();
    const maxAgeSec = config.sessionTtlHours * 3600;
    const expiresAt = new Date(nowMs + maxAgeSec * 1000).toISOString();
    const nowIso = new Date(nowMs).toISOString();

    db.prepare(
      `INSERT INTO sessions (user_id, token_hash, csrf_token, login_method, user_agent, ip_address, created_at, last_seen_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      userId,
      tokenHash,
      csrfToken,
      loginMethod,
      String(req.get('user-agent') || '').slice(0, 240),
      getClientIp(req),
      nowIso,
      nowIso,
      expiresAt
    );

    appendSetCookie(
      res,
      buildCookieHeader(SESSION_COOKIE, token, {
        httpOnly: true,
        sameSite: 'Lax',
        secure: config.cookieSecure,
        maxAgeSec,
        path: '/',
      })
    );

    return { csrfToken, expiresAt };
  }

  function clearSession(res, req) {
    const cookies = parseCookies(req.headers.cookie);
    const token = cookies[SESSION_COOKIE];
    if (token) {
      db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha256Hex(token));
    }
    appendSetCookie(
      res,
      buildCookieHeader(SESSION_COOKIE, '', {
        httpOnly: true,
        sameSite: 'Lax',
        secure: config.cookieSecure,
        maxAgeSec: 0,
        path: '/',
      })
    );
  }

  function loadSession(req, _res, next) {
    req.cookies = parseCookies(req.headers.cookie);
    req.user = null;
    req.session = null;
    const token = req.cookies[SESSION_COOKIE];
    if (!token) return next();

    const row = prepareCached(
      db,
      `SELECT s.id AS session_id, s.csrf_token, s.login_method, s.last_seen_at, s.expires_at,
              u.id, u.name, u.email, u.phone, u.state, u.city, u.role, u.wallet_balance_inr, u.is_active, u.created_at
       FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ? LIMIT 1`
    ).get(sha256Hex(token));

    if (!row) return next();
    const nowIso = new Date().toISOString();
    if (row.expires_at <= nowIso || !row.is_active) {
      prepareCached(db, 'DELETE FROM sessions WHERE id = ?').run(row.session_id);
      return next();
    }

    req.session = {
      id: row.session_id,
      csrfToken: row.csrf_token,
      loginMethod: row.login_method,
      expiresAt: row.expires_at,
    };
    req.user = {
      id: row.id,
      name: row.name,
      email: row.email,
      phone: row.phone,
      state: row.state || null,
      city: row.city || null,
      role: row.role,
      wallet_balance_inr: Math.round(Number(row.wallet_balance_inr || 0) * 100) / 100,
      created_at: row.created_at,
    };

    // Throttle last_seen_at SQLite writes to at most once per 60s per session to avoid write amplification.
    const lastSeenMs = Date.parse(row.last_seen_at || 0);
    if (!Number.isFinite(lastSeenMs) || Date.now() - lastSeenMs > 60000) {
      prepareCached(db, 'UPDATE sessions SET last_seen_at = ? WHERE id = ?').run(nowIso, row.session_id);
    }
    return next();
  }

  /**
   * Defense-in-depth same-origin check on mutating requests to block unauthenticated Login CSRF
   * and cross-site QR poll-cookie fixation even before session CSRF tokens apply.
   */
  function requireSameOrigin(req, res, next) {
    const method = req.method.toUpperCase();
    if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return next();
    const secFetchSite = String(req.get('sec-fetch-site') || '').toLowerCase();
    if (secFetchSite === 'cross-site') {
      return res.status(403).json({
        status: false,
        code: 403,
        error: 'Cross-site request blocked.',
      });
    }
    const originHeader = req.get('origin');
    if (originHeader) {
      let originUrl;
      try {
        originUrl = new URL(originHeader);
      } catch {
        return res.status(403).json({ status: false, code: 403, error: 'Invalid Origin header.' });
      }
      const allowedHost = String(req.get('host') || '').toLowerCase();
      let configHost = '';
      try {
        configHost = new URL(config.baseUrl).host.toLowerCase();
      } catch {
        configHost = '';
      }
      const sentHost = originUrl.host.toLowerCase();
      const expectsHttps = config.isProd && String(config.baseUrl || '').startsWith('https://');
      if (expectsHttps && originUrl.protocol !== 'https:') {
        return res.status(403).json({
          status: false,
          code: 403,
          error: 'Insecure origin scheme blocked.',
        });
      }
      if (sentHost !== allowedHost && (!configHost || sentHost !== configHost)) {
        return res.status(403).json({
          status: false,
          code: 403,
          error: 'Cross-origin request blocked.',
        });
      }
    }
    return next();
  }

  function requireAuth(req, res, next) {
    if (!req.user || !req.session) {
      return res.status(401).json({ status: false, code: 401, error: 'Please sign in to continue.' });
    }
    return next();
  }

  function requireAdmin(req, res, next) {
    if (!req.user || !req.session) {
      return res.status(401).json({ status: false, code: 401, error: 'Please sign in to continue.' });
    }
    if (req.user.role !== 'admin') {
      return res.status(403).json({ status: false, code: 403, error: 'Admin access required.' });
    }
    return next();
  }

  function requireCsrf(req, res, next) {
    const method = req.method.toUpperCase();
    if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return next();
    if (!req.session) return next();
    const sent = req.get('x-csrf-token') || '';
    if (!sent || !timingSafeEqualString(sent, req.session.csrfToken)) {
      return res.status(403).json({
        status: false,
        code: 403,
        error: 'Security token mismatch. Please refresh the page and try again.',
      });
    }
    return next();
  }

  function setQrPollCookie(res, challengeId, pollSecret, maxAgeSec) {
    appendSetCookie(
      res,
      buildCookieHeader(QR_POLL_COOKIE, `${challengeId}.${pollSecret}`, {
        httpOnly: true,
        sameSite: 'Lax',
        secure: config.cookieSecure,
        maxAgeSec,
        path: '/api/auth/qr',
      })
    );
  }

  function clearQrPollCookie(res) {
    appendSetCookie(
      res,
      buildCookieHeader(QR_POLL_COOKIE, '', {
        httpOnly: true,
        sameSite: 'Lax',
        secure: config.cookieSecure,
        maxAgeSec: 0,
        path: '/api/auth/qr',
      })
    );
  }

  function readQrPollCookie(req) {
    const raw = req.cookies?.[QR_POLL_COOKIE];
    if (!raw) return null;
    const dot = raw.indexOf('.');
    if (dot <= 0 || dot === raw.length - 1) return null;
    return {
      challengeId: raw.slice(0, dot),
      pollSecret: raw.slice(dot + 1),
    };
  }

  function cleanupExpiredSessions() {
    db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(new Date().toISOString());
  }

  return {
    getClientIp,
    createSession,
    clearSession,
    loadSession,
    requireSameOrigin,
    requireAuth,
    requireAdmin,
    requireCsrf,
    setQrPollCookie,
    clearQrPollCookie,
    readQrPollCookie,
    cleanupExpiredSessions,
  };
}

module.exports = { createAuthMiddleware, SESSION_COOKIE, QR_POLL_COOKIE };
