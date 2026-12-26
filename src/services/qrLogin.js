'use strict';

const {
  randomHex,
  randomToken,
  sha256Hex,
  timingSafeEqualString,
  generateMatchCode,
} = require('../crypto');
const { generateQrSvgDataUrl, signQrLoginToken, verifyQrLoginToken } = require('../qr');
const { runInTransaction } = require('../db');
const { logAudit } = require('./audit');

function createQrLoginService(db, config) {
  let lastCleanupMs = 0;

  function cleanupExpired(force = false) {
    const nowMs = Date.now();
    if (!force && nowMs - lastCleanupMs < 30000) return;
    lastCleanupMs = nowMs;
    const nowIso = new Date(nowMs).toISOString();
    db.prepare(
      "UPDATE qr_login_challenges SET status = 'EXPIRED' WHERE status IN ('PENDING', 'SCANNED', 'APPROVED') AND expires_at <= ?"
    ).run(nowIso);
    const cutoff = new Date(nowMs - 24 * 60 * 60 * 1000).toISOString();
    db.prepare('DELETE FROM qr_login_challenges WHERE expires_at < ?').run(cutoff);
  }

  async function createChallenge({ ip, userAgent, origin }) {
    cleanupExpired();
    const challengeId = randomHex(12);
    const nonce = randomToken(24);
    const pollSecret = randomToken(32);
    const matchCode = generateMatchCode();
    const ttlSec = config.qrChallengeTtlSec;
    const nowMs = Date.now();
    const expiresAtMs = nowMs + ttlSec * 1000;
    const expUnixSec = Math.floor(expiresAtMs / 1000);

    db.prepare(
      `INSERT INTO qr_login_challenges
       (id, nonce_hash, poll_secret_hash, match_code, status, requester_ip, requester_ua, created_at, expires_at)
       VALUES (?, ?, ?, ?, 'PENDING', ?, ?, ?, ?)`
    ).run(
      challengeId,
      sha256Hex(nonce),
      sha256Hex(pollSecret),
      matchCode,
      String(ip || '').slice(0, 64),
      String(userAgent || '').slice(0, 240),
      new Date(nowMs).toISOString(),
      new Date(expiresAtMs).toISOString()
    );

    const token = signQrLoginToken({ challengeId, nonce, expUnixSec }, config.qrSigningSecret);
    const approveBase = origin || config.baseUrl;
    const approveUrl = `${approveBase.replace(/\/+$/, '')}/qr-approve.html?token=${encodeURIComponent(token)}`;
    const qrDataUrl = await generateQrSvgDataUrl(approveUrl, { width: 260 });

    return {
      challengeId,
      pollSecret,
      matchCode,
      expiresAt: new Date(expiresAtMs).toISOString(),
      ttlSec,
      qrDataUrl,
      approveUrl,
    };
  }

  function validatePollBinding(challengeId, pollSecret) {
    if (!challengeId || !pollSecret) return null;
    const row = db
      .prepare('SELECT * FROM qr_login_challenges WHERE id = ? LIMIT 1')
      .get(String(challengeId));
    if (!row) return null;
    if (!timingSafeEqualString(sha256Hex(pollSecret), row.poll_secret_hash)) {
      return null;
    }
    return row;
  }

  /**
   * Checks challenge status strictly for the browser holding the bound HttpOnly pollSecret cookie.
   * Atomically consumes an APPROVED challenge exactly once and returns approvedUserId so the caller
   * can mint a fresh rotated session cookie.
   */
  function pollAndConsume({ challengeId, pollSecret }) {
    const row = validatePollBinding(challengeId, pollSecret);
    if (!row) {
      return { ok: false, status: 'INVALID', error: 'QR session mismatch or expired.' };
    }
    const nowIso = new Date().toISOString();
    if (row.expires_at <= nowIso && row.status !== 'CONSUMED') {
      db.prepare("UPDATE qr_login_challenges SET status = 'EXPIRED' WHERE id = ?").run(row.id);
      return { ok: true, status: 'EXPIRED' };
    }
    if (row.status === 'APPROVED') {
      const consumed = runInTransaction(db, () => {
        const res = db
          .prepare(
            `UPDATE qr_login_challenges
             SET status = 'CONSUMED', consumed_at = ?
             WHERE id = ? AND status = 'APPROVED' AND consumed_at IS NULL AND expires_at > ?`
          )
          .run(nowIso, row.id, nowIso);
        if (res.changes !== 1) return null;
        const fresh = db
          .prepare('SELECT approved_user_id FROM qr_login_challenges WHERE id = ? LIMIT 1')
          .get(row.id);
        return fresh ? fresh.approved_user_id : null;
      });
      if (!consumed) {
        return { ok: true, status: 'EXPIRED' };
      }
      return { ok: true, status: 'CONSUMED', approvedUserId: consumed, challengeId: row.id };
    }
    return {
      ok: true,
      status: row.status,
      expiresAt: row.expires_at,
    };
  }

  function inspectToken(token) {
    const verified = verifyQrLoginToken(token, config.qrSigningSecret);
    if (!verified.ok) return { ok: false, error: verified.error, code: 400 };
    const { challengeId, nonce } = verified.value;
    const row = db.prepare('SELECT * FROM qr_login_challenges WHERE id = ? LIMIT 1').get(challengeId);
    if (!row) {
      return { ok: false, error: 'QR login request not found or expired.', code: 404 };
    }
    if (!timingSafeEqualString(sha256Hex(nonce), row.nonce_hash)) {
      return { ok: false, error: 'QR code nonce mismatch.', code: 400 };
    }
    const nowIso = new Date().toISOString();
    if (row.expires_at <= nowIso) {
      db.prepare("UPDATE qr_login_challenges SET status = 'EXPIRED' WHERE id = ? AND status IN ('PENDING', 'SCANNED')").run(row.id);
      return { ok: false, error: 'This QR code has expired. Refresh the login screen.', code: 410 };
    }
    if (row.status === 'CONSUMED' || row.status === 'DENIED' || row.status === 'EXPIRED') {
      return { ok: false, error: 'This QR code has already been used or cancelled.', code: 410 };
    }
    if (row.status === 'PENDING') {
      db.prepare("UPDATE qr_login_challenges SET status = 'SCANNED' WHERE id = ? AND status = 'PENDING'").run(row.id);
    }

    return {
      ok: true,
      value: {
        challengeId: row.id,
        matchCode: row.match_code,
        status: row.status === 'PENDING' ? 'SCANNED' : row.status,
        requesterIp: maskIp(row.requester_ip),
        requesterBrowser: summarizeUserAgent(row.requester_ua),
        expiresAt: row.expires_at,
      },
    };
  }

  function approveToken({ token, matchCode, userId, ip, userAgent }) {
    const verified = verifyQrLoginToken(token, config.qrSigningSecret);
    if (!verified.ok) return { ok: false, error: verified.error, code: 400 };
    const { challengeId, nonce } = verified.value;
    const nowIso = new Date().toISOString();

    return runInTransaction(db, () => {
      const row = db.prepare('SELECT * FROM qr_login_challenges WHERE id = ? LIMIT 1').get(challengeId);
      if (!row || !timingSafeEqualString(sha256Hex(nonce), row.nonce_hash)) {
        return { ok: false, error: 'Invalid or unknown QR challenge.', code: 400 };
      }
      if (row.expires_at <= nowIso) {
        db.prepare("UPDATE qr_login_challenges SET status = 'EXPIRED' WHERE id = ?").run(row.id);
        return { ok: false, error: 'QR code expired. Generate a fresh code on desktop.', code: 410 };
      }
      if (row.status !== 'PENDING' && row.status !== 'SCANNED') {
        return { ok: false, error: 'This QR login request is no longer active.', code: 409 };
      }
      const sentMatchCode = String(matchCode || '').trim();
      const matchOk = /^\d{4}$/.test(sentMatchCode) && timingSafeEqualString(sentMatchCode, row.match_code);
      if (!matchOk) {
        const nextAttempts = Number(row.failed_attempts || 0) + 1;
        if (nextAttempts >= 3) {
          db.prepare(
            "UPDATE qr_login_challenges SET failed_attempts = ?, status = 'DENIED' WHERE id = ?"
          ).run(nextAttempts, row.id);
          logAudit(db, {
            actorUserId: userId,
            action: 'qr_login.auto_denied_max_attempts',
            entityType: 'qr_challenge',
            entityId: row.id,
            ip,
          });
          return {
            ok: false,
            error: 'Too many wrong verification codes. This QR login request was cancelled.',
            code: 410,
          };
        }
        db.prepare('UPDATE qr_login_challenges SET failed_attempts = ? WHERE id = ?').run(
          nextAttempts,
          row.id
        );
        return {
          ok: false,
          error: `Verification code does not match the desktop screen (${3 - nextAttempts} attempt(s) left).`,
          code: 400,
        };
      }

      const res = db
        .prepare(
          `UPDATE qr_login_challenges
           SET status = 'APPROVED', approved_user_id = ?, approver_ip = ?, approver_ua = ?, approved_at = ?
           WHERE id = ? AND status IN ('PENDING', 'SCANNED') AND expires_at > ?`
        )
        .run(
          userId,
          String(ip || '').slice(0, 64),
          String(userAgent || '').slice(0, 240),
          nowIso,
          row.id,
          nowIso
        );
      if (res.changes !== 1) {
        return { ok: false, error: 'Could not approve QR challenge (expired or already handled).', code: 409 };
      }

      logAudit(db, {
        actorUserId: userId,
        action: 'qr_login.approved',
        entityType: 'qr_challenge',
        entityId: row.id,
        ip,
        metadata: { requesterIp: maskIp(row.requester_ip) },
      });

      return { ok: true, challengeId: row.id };
    });
  }

  function denyToken({ token, userId, ip, userAgent }) {
    const verified = verifyQrLoginToken(token, config.qrSigningSecret);
    if (!verified.ok) return { ok: false, error: verified.error, code: 400 };
    const { challengeId, nonce } = verified.value;
    const row = db.prepare('SELECT * FROM qr_login_challenges WHERE id = ? LIMIT 1').get(challengeId);
    if (!row || !timingSafeEqualString(sha256Hex(nonce), row.nonce_hash)) {
      return { ok: false, error: 'Invalid or unknown QR challenge.', code: 400 };
    }
    if (row.status === 'PENDING' || row.status === 'SCANNED') {
      db.prepare(
        "UPDATE qr_login_challenges SET status = 'DENIED', approver_ip = ?, approver_ua = ? WHERE id = ? AND status IN ('PENDING', 'SCANNED')"
      ).run(String(ip || '').slice(0, 64), String(userAgent || '').slice(0, 240), row.id);
      logAudit(db, {
        actorUserId: userId,
        action: 'qr_login.denied',
        entityType: 'qr_challenge',
        entityId: row.id,
        ip,
      });
    }
    return { ok: true };
  }

  return {
    createChallenge,
    pollAndConsume,
    inspectToken,
    approveToken,
    denyToken,
    cleanupExpired,
  };
}

function maskIp(ip) {
  const s = String(ip || '').replace(/^::ffff:/, '');
  if (!s) return 'Unknown';
  if (s === '::1' || s === '127.0.0.1') return 'Localhost';
  if (s.includes('.')) {
    const parts = s.split('.');
    return parts.length === 4 ? `${parts[0]}.${parts[1]}.•.${parts[3]}` : s;
  }
  return s.slice(0, 12) + '…';
}

function summarizeUserAgent(ua) {
  const s = String(ua || '');
  if (!s) return 'Unknown browser';
  let browser = 'Browser';
  if (/Edg\//i.test(s)) browser = 'Edge';
  else if (/Chrome\//i.test(s)) browser = 'Chrome';
  else if (/Firefox\//i.test(s)) browser = 'Firefox';
  else if (/Safari\//i.test(s)) browser = 'Safari';
  let os = 'Unknown OS';
  if (/Windows/i.test(s)) os = 'Windows';
  else if (/Android/i.test(s)) os = 'Android';
  else if (/iPhone|iPad/i.test(s)) os = 'iOS';
  else if (/Mac OS X/i.test(s)) os = 'macOS';
  else if (/Linux/i.test(s)) os = 'Linux';
  return `${browser} on ${os}`;
}

module.exports = { createQrLoginService };
