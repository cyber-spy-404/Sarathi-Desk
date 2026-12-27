'use strict';

const crypto = require('node:crypto');
const { encryptText, decryptText } = require('../crypto');
const { runInTransaction } = require('../db');

const CRLF_RE = /[\r\n\0]+/g;
const EMAIL_BASIC_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]{2,}$/;
const ATTACHMENT_EXT_ALLOWLIST = new Set(['.csv']);
const MAX_ATTACHMENT_BYTES = 2 * 1024 * 1024;
const MAX_PENDING_QUEUE = 500;
const MAX_CLAIM_LIMIT = 25;
const MAX_ACK_BATCH = 50;
const DEFAULT_LEASE_MS = 5 * 60 * 1000;
const DEFAULT_MAX_ATTEMPTS = 5;
const DISPATCH_DEBOUNCE_MS = 10 * 1000;
const RETRY_BACKOFF_MS = [30 * 1000, 2 * 60 * 1000, 10 * 60 * 1000, 30 * 60 * 1000];

function sanitizeHeader(val, maxLen = 160) {
  return String(val || '').replace(CRLF_RE, ' ').trim().slice(0, maxLen);
}

function normalizeRecipients(raw, maxCount = 10) {
  const items = Array.isArray(raw) ? raw : String(raw || '').split(/[,;]+/);
  const out = [];
  const seen = new Set();
  for (const item of items) {
    if (/[\r\n\0]/.test(String(item || ''))) continue;
    const s = sanitizeHeader(item, 200);
    const m = /<([^<>]+)>/.exec(s);
    const addr = (m ? m[1] : s).trim();
    if (!EMAIL_BASIC_RE.test(addr)) continue;
    const key = addr.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(addr);
      if (out.length >= maxCount) break;
    }
  }
  return out;
}

function normalizeAttachments(attachments) {
  if (!Array.isArray(attachments)) return [];
  const out = [];
  for (const att of attachments) {
    if (!att || typeof att !== 'object') continue;
    const rawName = sanitizeHeader(att.filename, 120)
      .replace(/[/\\]+/g, '_')
      .replace(/[^A-Za-z0-9._-]+/g, '_')
      .replace(/^\.+/, '');
    if (!rawName || rawName.length > 80) continue;
    const dotIdx = rawName.lastIndexOf('.');
    const ext = dotIdx >= 0 ? rawName.slice(dotIdx).toLowerCase() : '';
    if (!ATTACHMENT_EXT_ALLOWLIST.has(ext)) continue;
    const buf = Buffer.isBuffer(att.content)
      ? att.content
      : typeof att.content === 'string'
        ? Buffer.from(att.content, 'utf8')
        : null;
    if (!buf || buf.length === 0 || buf.length > MAX_ATTACHMENT_BYTES) continue;
    out.push({ filename: rawName, contentBase64: buf.toString('base64') });
    if (out.length >= 2) break;
  }
  return out;
}

function sanitizeErrorSummary(errText) {
  return sanitizeHeader(errText || 'send failed', 160);
}

/**
 * Persistent AES-256-GCM encrypted outbound email queue (RGU Notices pattern).
 * Lets Render Free (which blocks SMTP 25/465/587) enqueue emails safely while a
 * GitHub Actions runner claims, sends via the owner's own Gmail SMTP, and ACKs them.
 */
function createMailQueueService(db, config, { fetchImpl = null } = {}) {
  const secretMaterial = config.dataEncryptionKey;
  const relayToken = String(config.mailRelayToken || '').trim();
  const relayConfigured = relayToken.length >= 24;
  const githubToken = String(config.githubDispatchToken || '').trim();
  const githubRepo = String(config.githubRepo || '').trim();
  const canDispatch = Boolean(githubToken && /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(githubRepo));
  let lastDispatchAt = 0;
  let dispatchInFlight = null;

  function triggerGitHubDispatch() {
    if (!canDispatch) return;
    const now = Date.now();
    if (dispatchInFlight || now - lastDispatchAt < DISPATCH_DEBOUNCE_MS) return;
    const doFetch = fetchImpl || global.fetch;
    if (typeof doFetch !== 'function') return;
    lastDispatchAt = now;
    const url = `https://api.github.com/repos/${githubRepo}/dispatches`;
    dispatchInFlight = doFetch(url, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
      headers: {
        Authorization: `Bearer ${githubToken}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'SarathiDesk-MailRelay/1.0',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ event_type: 'mail_dispatch' }),
    })
      .then((resp) => {
        if (!resp.ok && config.nodeEnv !== 'test') {
          console.error(`[mail-relay] GitHub dispatch HTTP ${resp.status}`);
        }
      })
      .catch((err) => {
        if (config.nodeEnv !== 'test') {
          console.error('[mail-relay] GitHub dispatch error:', sanitizeErrorSummary(err?.message));
        }
      })
      .finally(() => {
        dispatchInFlight = null;
      });
  }

  function enqueueMail({ to, subject, text = '', html = '', attachments = [] }) {
    const toAddrs = normalizeRecipients(to);
    if (!toAddrs.length) return { ok: false, error: 'Invalid email address.' };
    const safeSubject = sanitizeHeader(subject, 160);
    if (!safeSubject) return { ok: false, error: 'Missing email subject.' };

    const pendingRow = db
      .prepare("SELECT COUNT(*) AS cnt FROM mail_queue WHERE status IN ('pending', 'claimed')")
      .get();
    if (Number(pendingRow?.cnt || 0) >= MAX_PENDING_QUEUE) {
      return { ok: false, error: 'Mail queue is full. Please try again later.' };
    }

    const payload = {
      to: toAddrs,
      subject: safeSubject,
      text: String(text || '').slice(0, 64 * 1024),
      html: String(html || '').slice(0, 128 * 1024),
      attachments: normalizeAttachments(attachments),
    };
    const serialized = JSON.stringify(payload);
    if (Buffer.byteLength(serialized, 'utf8') > 3.5 * 1024 * 1024) {
      return { ok: false, error: 'Email payload exceeds maximum allowed size.' };
    }

    const payloadEnc = encryptText(serialized, secretMaterial);
    const now = new Date().toISOString();
    const info = db
      .prepare(
        `INSERT INTO mail_queue (status, payload_enc, attempts, max_attempts, next_attempt_at, created_at, updated_at)
         VALUES ('pending', ?, 0, ?, ?, ?, ?)`
      )
      .run(payloadEnc, DEFAULT_MAX_ATTEMPTS, now, now, now);

    triggerGitHubDispatch();
    return {
      ok: true,
      queued: true,
      provider: 'relay',
      id: Number(info.lastInsertRowid),
    };
  }

  function claimBatch({ limit = 10, leaseMs = DEFAULT_LEASE_MS } = {}) {
    const safeLimit = Math.max(1, Math.min(MAX_CLAIM_LIMIT, Number.parseInt(String(limit), 10) || 10));
    const safeLeaseMs = Math.max(30 * 1000, Math.min(30 * 60 * 1000, Number(leaseMs) || DEFAULT_LEASE_MS));
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const staleBeforeIso = new Date(nowMs - safeLeaseMs).toISOString();

    return runInTransaction(db, () => {
      // Recover expired claims (e.g. crashed runner) without risking silent loss.
      db.prepare(
        `UPDATE mail_queue
         SET status = 'failed', payload_enc = NULL, claim_id = NULL,
             last_error = 'claim expired after max attempts', updated_at = ?
         WHERE status = 'claimed' AND claimed_at < ? AND attempts >= max_attempts`
      ).run(nowIso, staleBeforeIso);
      db.prepare(
        `UPDATE mail_queue
         SET status = 'pending', claim_id = NULL, next_attempt_at = ?,
             last_error = 'claim expired; requeued', updated_at = ?
         WHERE status = 'claimed' AND claimed_at < ? AND attempts < max_attempts`
      ).run(nowIso, nowIso, staleBeforeIso);

      const rows = db
        .prepare(
          `SELECT id, payload_enc, attempts, max_attempts
           FROM mail_queue
           WHERE status = 'pending' AND next_attempt_at <= ?
           ORDER BY id ASC
           LIMIT ?`
        )
        .all(nowIso, safeLimit);

      const claimStmt = db.prepare(
        `UPDATE mail_queue
         SET status = 'claimed', claim_id = ?, attempts = attempts + 1, claimed_at = ?, updated_at = ?
         WHERE id = ? AND status = 'pending'`
      );
      const failDecryptStmt = db.prepare(
        `UPDATE mail_queue
         SET status = 'failed', payload_enc = NULL, claim_id = NULL, last_error = 'payload decrypt failed', updated_at = ?
         WHERE id = ?`
      );

      const claimed = [];
      for (const row of rows) {
        const plain = decryptText(row.payload_enc, secretMaterial);
        if (!plain) {
          failDecryptStmt.run(nowIso, row.id);
          continue;
        }
        let parsed;
        try {
          parsed = JSON.parse(plain);
        } catch {
          failDecryptStmt.run(nowIso, row.id);
          continue;
        }
        const claimId = crypto.randomBytes(16).toString('hex');
        const upd = claimStmt.run(claimId, nowIso, nowIso, row.id);
        if (upd.changes !== 1) continue;
        claimed.push({
          id: Number(row.id),
          claim_id: claimId,
          attempts: Number(row.attempts) + 1,
          payload: {
            to: normalizeRecipients(parsed.to),
            subject: sanitizeHeader(parsed.subject, 160),
            text: String(parsed.text || ''),
            html: String(parsed.html || ''),
            attachments: Array.isArray(parsed.attachments)
              ? parsed.attachments
                  .filter((a) => a && typeof a.filename === 'string' && typeof a.contentBase64 === 'string')
                  .slice(0, 2)
              : [],
          },
        });
      }
      return claimed;
    });
  }

  function ackBatch(results) {
    if (!Array.isArray(results) || results.length === 0) {
      return { updated: 0, sent: 0, retried: 0, failed: 0 };
    }
    const bounded = results.slice(0, MAX_ACK_BATCH);
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();

    return runInTransaction(db, () => {
      const selStmt = db.prepare(
        "SELECT id, attempts, max_attempts FROM mail_queue WHERE id = ? AND status = 'claimed' AND claim_id = ? LIMIT 1"
      );
      const sentStmt = db.prepare(
        `UPDATE mail_queue
         SET status = 'sent', payload_enc = NULL, claim_id = NULL, sent_at = ?, last_error = NULL, updated_at = ?
         WHERE id = ? AND status = 'claimed' AND claim_id = ?`
      );
      const retryStmt = db.prepare(
        `UPDATE mail_queue
         SET status = 'pending', claim_id = NULL, next_attempt_at = ?, last_error = ?, updated_at = ?
         WHERE id = ? AND status = 'claimed' AND claim_id = ?`
      );
      const failStmt = db.prepare(
        `UPDATE mail_queue
         SET status = 'failed', payload_enc = NULL, claim_id = NULL, last_error = ?, updated_at = ?
         WHERE id = ? AND status = 'claimed' AND claim_id = ?`
      );

      let updated = 0;
      let sent = 0;
      let retried = 0;
      let failed = 0;

      for (const item of bounded) {
        if (!item || typeof item !== 'object') continue;
        const id = Number.parseInt(String(item.id), 10);
        const claimId = typeof item.claim_id === 'string' ? item.claim_id.trim() : '';
        if (!Number.isInteger(id) || id <= 0 || !/^[a-f0-9]{32}$/.test(claimId)) continue;
        const row = selStmt.get(id, claimId);
        if (!row) continue;

        if (item.ok === true) {
          const info = sentStmt.run(nowIso, nowIso, id, claimId);
          if (info.changes === 1) {
            updated += 1;
            sent += 1;
          }
          continue;
        }

        const errMsg = sanitizeErrorSummary(item.error);
        const attempts = Number(row.attempts);
        const maxAttempts = Number(row.max_attempts);
        if (attempts >= maxAttempts) {
          const info = failStmt.run(errMsg, nowIso, id, claimId);
          if (info.changes === 1) {
            updated += 1;
            failed += 1;
          }
        } else {
          const delayMs = RETRY_BACKOFF_MS[Math.min(attempts - 1, RETRY_BACKOFF_MS.length - 1)] || RETRY_BACKOFF_MS[0];
          const nextIso = new Date(nowMs + delayMs).toISOString();
          const info = retryStmt.run(nextIso, errMsg, nowIso, id, claimId);
          if (info.changes === 1) {
            updated += 1;
            retried += 1;
          }
        }
      }
      return { updated, sent, retried, failed };
    });
  }

  function getStats() {
    const rows = db.prepare('SELECT status, COUNT(*) AS cnt FROM mail_queue GROUP BY status').all();
    const counts = { pending: 0, claimed: 0, sent: 0, failed: 0 };
    for (const r of rows) {
      if (Object.prototype.hasOwnProperty.call(counts, r.status)) {
        counts[r.status] = Number(r.cnt);
      }
    }
    return counts;
  }

  function pruneOldRows() {
    const sentCutoff = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const failedCutoff = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
    const delSent = db.prepare("DELETE FROM mail_queue WHERE status = 'sent' AND updated_at < ?").run(sentCutoff).changes;
    const delFailed = db.prepare("DELETE FROM mail_queue WHERE status = 'failed' AND updated_at < ?").run(failedCutoff).changes;
    return { deletedSent: delSent, deletedFailed: delFailed };
  }

  return {
    relayConfigured,
    canDispatch,
    enqueueMail,
    claimBatch,
    ackBatch,
    getStats,
    pruneOldRows,
    triggerGitHubDispatch,
  };
}

module.exports = { createMailQueueService };
