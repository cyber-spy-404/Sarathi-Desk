'use strict';

const { randomToken, sha256Hex } = require('../crypto');
const { runInTransaction } = require('../db');

const RESET_TOKEN_TTL_MS = 15 * 60 * 1000;
const RAW_TOKEN_RE = /^[A-Za-z0-9_-]{32,128}$/;

function createResetOrigin(req, config) {
  let origin = config.baseUrl;
  const host = String(req.get('host') || '');
  if (!config.isProd && /^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(host)) {
    origin = `${req.protocol}://${host}`;
  }
  return origin.replace(/\/+$/, '');
}

/**
 * Generates a cryptographically random, single-use password reset token (15-min TTL).
 * Only the SHA-256 hash is stored in SQLite; prior unused tokens for the user are invalidated.
 */
function issuePasswordResetToken(db, { userId, ip, origin }) {
  const rawToken = randomToken(32);
  const tokenHash = sha256Hex(rawToken);
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const expiresAt = new Date(nowMs + RESET_TOKEN_TTL_MS).toISOString();

  runInTransaction(db, () => {
    db.prepare('DELETE FROM password_reset_tokens WHERE user_id = ? AND used_at IS NULL').run(userId);
    db.prepare(
      `INSERT INTO password_reset_tokens (user_id, token_hash, expires_at, requester_ip, created_at)
       VALUES (?, ?, ?, ?, ?)`
    ).run(userId, tokenHash, expiresAt, String(ip || '').slice(0, 64), nowIso);
  });

  const resetUrl = `${origin}/reset-password.html?token=${encodeURIComponent(rawToken)}`;
  return { rawToken, resetUrl, expiresAt, ttlMinutes: 15 };
}

function findValidResetToken(db, rawToken) {
  const token = String(rawToken || '').trim();
  if (!RAW_TOKEN_RE.test(token)) return null;
  const tokenHash = sha256Hex(token);
  const nowIso = new Date().toISOString();
  const row = db
    .prepare(
      `SELECT t.id, t.user_id, t.expires_at, u.role, u.is_active
       FROM password_reset_tokens t
       JOIN users u ON u.id = t.user_id
       WHERE t.token_hash = ? AND t.used_at IS NULL AND t.expires_at > ?
       LIMIT 1`
    )
    .get(tokenHash, nowIso);
  if (!row || !row.is_active || row.role !== 'user') return null;
  return row;
}

function cleanupExpiredResetTokens(db) {
  const nowIso = new Date().toISOString();
  db.prepare('DELETE FROM password_reset_tokens WHERE expires_at <= ? OR used_at IS NOT NULL').run(nowIso);
}

module.exports = {
  RESET_TOKEN_TTL_MS,
  RAW_TOKEN_RE,
  createResetOrigin,
  issuePasswordResetToken,
  findValidResetToken,
  cleanupExpiredResetTokens,
};
