'use strict';

const { resolveTelegramConfig, maskChatId, redactTelegramSecrets } = require('./telegram.config');
const { formatTelegramMessage } = require('./telegram.formatter');

const BACKOFF_MS = [10 * 1000, 30 * 1000, 2 * 60 * 1000, 5 * 60 * 1000];
const MAX_RETRY_AFTER_SEC = 300;
const RETENTION_DAYS = 30;

// Only deliver wallet, top-up wallet, manual orders (+ pre-login manual checks),
// new registrations, and admin self-test alerts to Telegram. All other events stay on
// Email / Web Push / in-app Admin Console alerts only.
const ALLOWED_TELEGRAM_REQUEST_TYPES = new Set([
  'user_registered',
  'wallet_topup',
  'wallet_approved',
  'wallet_rejected',
  'wallet_adjust',
  'manual_order',
  'quick_check',
  'test',
]);

function isPermanentTelegramStatus(status, description = '') {
  if (status === 401 || status === 403 || status === 404) return true;
  if (status === 400) {
    return /chat not found|user is deactivated|bot was blocked|chat_id is empty|can't parse entities/i.test(description);
  }
  return false;
}

/**
 * Dual/multi-admin Telegram Bot API notification service with:
 * - Independent concurrent delivery per admin Chat ID
 * - Persistent delivery log & deduplication in SQLite (synced to Neon Postgres)
 * - Automatic retries with exponential backoff & HTTP 429 retry_after handling
 * - Strict credential redaction & timeouts (never crashes or blocks customer requests)
 */
function createTelegramService(db, config, { fetchImpl = null } = {}) {
  const tgConfig = resolveTelegramConfig(config);
  const doFetch = fetchImpl || globalThis.fetch;
  let retrySweepRunning = false;

  function logStartupStatus() {
    if (tgConfig.enabled) {
      const note = tgConfig.configIssue ? ` (${tgConfig.configIssue})` : '';
      return `ENABLED (${tgConfig.adminChatIds.length} admin chat(s): ${tgConfig.adminsMasked.join(', ')})${note}`;
    }
    if (tgConfig.configured && tgConfig.configIssue) {
      return `MISCONFIGURED (${tgConfig.configIssue})`;
    }
    return 'DISABLED (set TELEGRAM_BOT_TOKEN and TELEGRAM_ADMIN_CHAT_IDS)';
  }

  async function postToTelegramApi({ chatId, messageHtml }) {
    if (!tgConfig.enabled || !tgConfig.token) {
      return { ok: false, permanent: true, status: 0, error: tgConfig.configIssue || 'Telegram not configured.' };
    }
    if (config.nodeEnv === 'test' && !fetchImpl) {
      return { ok: false, permanent: true, status: 0, error: 'Skipped external Telegram send in test mode.' };
    }
    if (typeof doFetch !== 'function') {
      return { ok: false, permanent: true, status: 0, error: 'fetch API unavailable.' };
    }

    const endpoint = `${tgConfig.apiBaseUrl}/bot${tgConfig.token}/sendMessage`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), tgConfig.timeoutMs);

    try {
      const res = await doFetch(endpoint, {
        method: 'POST',
        redirect: 'manual',
        signal: controller.signal,
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          chat_id: chatId,
          text: messageHtml,
          parse_mode: 'HTML',
          disable_web_page_preview: true,
        }),
      });

      let json = null;
      try {
        json = await res.json();
      } catch {
        json = null;
      }

      if (res.ok && json && json.ok === true) {
        return {
          ok: true,
          status: res.status,
          messageId: json.result?.message_id !== undefined ? String(json.result.message_id) : null,
        };
      }

      const rawDesc = json?.description || `HTTP ${res.status || 'ERR'}`;
      const safeErr = redactTelegramSecrets(rawDesc, tgConfig.token);

      if (res.status === 429) {
        const retryAfterRaw = Number(json?.parameters?.retry_after || 15);
        const retryAfterSec = Number.isFinite(retryAfterRaw)
          ? Math.min(MAX_RETRY_AFTER_SEC, Math.max(5, Math.round(retryAfterRaw)))
          : 15;
        return {
          ok: false,
          permanent: false,
          status: 429,
          retryAfterMs: retryAfterSec * 1000,
          error: safeErr,
        };
      }

      return {
        ok: false,
        permanent: isPermanentTelegramStatus(res.status, rawDesc),
        status: res.status,
        error: safeErr,
      };
    } catch (err) {
      const msg =
        err?.name === 'AbortError'
          ? `Telegram request timed out after ${tgConfig.timeoutMs}ms`
          : redactTelegramSecrets(err?.message || 'Network failure', tgConfig.token);
      return { ok: false, permanent: false, status: 0, error: msg };
    } finally {
      clearTimeout(timer);
    }
  }

  async function deliverRow(rowId, { force = false } = {}) {
    const row = db.prepare('SELECT * FROM telegram_notifications WHERE id = ? LIMIT 1').get(rowId);
    if (!row) return { ok: false, id: rowId, status: 'MISSING' };
    if (row.status === 'SENT' && !force) {
      return { ok: true, id: row.id, chat_id: row.chat_id, status: 'SENT', duplicateSkipped: true };
    }

    const attempt = Number(row.attempt_count || 0) + 1;
    const maxAttempts = Number(row.max_attempts || tgConfig.maxRetries);
    const nowIso = new Date().toISOString();

    const apiRes = await postToTelegramApi({ chatId: row.chat_id, messageHtml: row.message_html });

    if (apiRes.ok) {
      db.prepare(
        `UPDATE telegram_notifications
         SET status = 'SENT',
             attempt_count = ?,
             last_attempt_at = ?,
             sent_at = ?,
             next_attempt_at = NULL,
             telegram_message_id = ?,
             last_error = NULL,
             updated_at = ?
         WHERE id = ?`
      ).run(attempt, nowIso, nowIso, apiRes.messageId || null, nowIso, row.id);
      return { ok: true, id: row.id, chat_id: row.chat_id, status: 'SENT', messageId: apiRes.messageId || null };
    }

    const canRetry = !apiRes.permanent && attempt < maxAttempts;
    const nextStatus = canRetry ? 'RETRYING' : 'FAILED';
    const backoff = apiRes.retryAfterMs || BACKOFF_MS[Math.min(attempt - 1, BACKOFF_MS.length - 1)];
    const nextAttemptIso = canRetry ? new Date(Date.now() + backoff).toISOString() : null;
    const safeErr = redactTelegramSecrets(apiRes.error || 'Delivery failed', tgConfig.token);

    db.prepare(
      `UPDATE telegram_notifications
       SET status = ?,
           attempt_count = ?,
           last_attempt_at = ?,
           next_attempt_at = ?,
           last_error = ?,
           updated_at = ?
       WHERE id = ?`
    ).run(nextStatus, attempt, nowIso, nextAttemptIso, safeErr, nowIso, row.id);

    if (config.nodeEnv !== 'test') {
      console.error(
        `[telegram] ${nextStatus} ref=${row.request_ref} chat=${maskChatId(row.chat_id)} attempt=${attempt}/${maxAttempts}: ${safeErr}`
      );
    }

    return { ok: false, id: row.id, chat_id: row.chat_id, status: nextStatus, error: safeErr };
  }

  /**
   * Formats and delivers a notification independently and concurrently to every configured admin.
   * Never throws; returns per-admin delivery results.
   */
  async function sendTelegramNotifications(requestData = {}, { background = false } = {}) {
    if (!tgConfig.enabled) {
      return {
        skipped: true,
        reason: tgConfig.configIssue || 'Telegram not configured.',
        results: [],
      };
    }

    const requestType = String(requestData.requestType || '').trim().toLowerCase().slice(0, 40);
    if (!ALLOWED_TELEGRAM_REQUEST_TYPES.has(requestType)) {
      return {
        skipped: true,
        filtered: true,
        reason: 'Notification type muted for Telegram.',
        results: [],
      };
    }
    const requestRef = String(requestData.requestId || requestData.requestRef || 'REQ').slice(0, 64);
    const dedupeKey = String(requestData.dedupeKey || `${requestType}:${requestRef}`).slice(0, 140);
    const messageHtml = formatTelegramMessage(requestData);
    const nowIso = new Date().toISOString();

    const insertStmt = db.prepare(
      `INSERT OR IGNORE INTO telegram_notifications
       (dedupe_key, request_type, request_ref, chat_id, message_html, status, attempt_count, max_attempts, next_attempt_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'PENDING', 0, ?, ?, ?, ?)`
    );
    const getStmt = db.prepare(
      'SELECT id, chat_id, status FROM telegram_notifications WHERE dedupe_key = ? AND chat_id = ? LIMIT 1'
    );

    const targets = [];
    for (const chatId of tgConfig.adminChatIds) {
      const info = insertStmt.run(dedupeKey, requestType, requestRef, chatId, messageHtml, tgConfig.maxRetries, nowIso, nowIso, nowIso);
      const inserted = Number(info.changes || 0) > 0;
      const existing = getStmt.get(dedupeKey, chatId);
      if (existing && (inserted || existing.status !== 'SENT')) {
        // Avoid duplicating concurrent deliveries for already-existing active records.
        if (inserted) {
          targets.push(existing.id);
        } else if (existing.status === 'PENDING' || existing.status === 'RETRYING') {
          // Leave in queue for retry sweep unless caller is specifically running a retry.
        }
      }
    }

    if (!targets.length) {
      return { skipped: true, duplicate: true, reason: 'Already queued or sent.', results: [] };
    }

    const runDelivery = () =>
      Promise.allSettled(targets.map((id) => deliverRow(id))).then((settled) =>
        settled.map((s) =>
          s.status === 'fulfilled'
            ? s.value
            : { ok: false, status: 'FAILED', error: redactTelegramSecrets(s.reason?.message || 'Dispatch error', tgConfig.token) }
        )
      );

    if (background) {
      runDelivery().catch(() => {});
      return { queued: true, count: targets.length, results: [] };
    }

    const results = await runDelivery();
    return {
      skipped: false,
      sent: results.filter((r) => r.ok).length,
      failed: results.filter((r) => !r.ok).length,
      results,
    };
  }

  async function processDueRetries({ limit = 20 } = {}) {
    if (!tgConfig.enabled || retrySweepRunning) return { processed: 0 };
    retrySweepRunning = true;
    try {
      const nowIso = new Date().toISOString();
      const due = db
        .prepare(
          `SELECT id FROM telegram_notifications
           WHERE status IN ('PENDING', 'RETRYING')
             AND (next_attempt_at IS NULL OR next_attempt_at <= ?)
             AND attempt_count < max_attempts
           ORDER BY COALESCE(next_attempt_at, created_at) ASC, id ASC
           LIMIT ?`
        )
        .all(nowIso, Math.min(50, Math.max(1, Number(limit) || 20)));
      if (!due.length) return { processed: 0, sent: 0, failed: 0 };
      const settled = await Promise.allSettled(due.map((r) => deliverRow(r.id)));
      let sent = 0;
      let failed = 0;
      for (const s of settled) {
        if (s.status === 'fulfilled' && s.value.ok) sent += 1;
        else failed += 1;
      }
      return { processed: due.length, sent, failed };
    } finally {
      retrySweepRunning = false;
    }
  }

  async function retryNotification(logId) {
    const id = Number(logId);
    if (!Number.isInteger(id) || id <= 0) return { ok: false, code: 400, error: 'Invalid notification ID.' };
    if (!tgConfig.enabled) return { ok: false, code: 503, error: tgConfig.configIssue || 'Telegram is not configured.' };
    const row = db.prepare('SELECT * FROM telegram_notifications WHERE id = ? LIMIT 1').get(id);
    if (!row) return { ok: false, code: 404, error: 'Notification record not found.' };
    if (row.status === 'SENT') return { ok: false, code: 409, error: 'This notification was already delivered.' };

    // Bump max_attempts by 1 if previously exhausted so manual retry can execute.
    if (Number(row.attempt_count || 0) >= Number(row.max_attempts || 1)) {
      db.prepare('UPDATE telegram_notifications SET max_attempts = ?, status = ? WHERE id = ?').run(
        Number(row.attempt_count || 0) + 1,
        'RETRYING',
        id
      );
    }
    const res = await deliverRow(id);
    return { ok: true, result: { ...res, chat_id: maskChatId(res.chat_id || row.chat_id) } };
  }

  async function sendTestNotifications() {
    if (!tgConfig.enabled) {
      return { ok: false, code: 503, error: tgConfig.configIssue || 'Telegram is not configured.' };
    }
    const stamp = Date.now();
    const res = await sendTelegramNotifications(
      {
        dedupeKey: `test:${stamp}`,
        requestType: 'test',
        emoji: '🧪',
        title: 'TELEGRAM TEST ALERT',
        requestId: `TEST-${String(stamp).slice(-6)}`,
        customerName: 'Admin Self-Test',
        service: 'Telegram Dual-Admin Alert Check',
        status: 'Test Delivered',
        details: 'Both configured administrators should receive this independent private alert.',
        source: 'Admin Console',
        adminUrl: `${config.baseUrl}/admin`,
      },
      { background: false }
    );
    return {
      ok: true,
      sent: res.sent || 0,
      failed: res.failed || 0,
      results: (res.results || []).map((r) => ({
        status: r.status,
        chat: maskChatId(r.chat_id),
        error: r.error || null,
      })),
    };
  }

  function getAdminStatus({ limit = 50, status = '' } = {}) {
    const countsRow = db
      .prepare(
        `SELECT
           SUM(CASE WHEN status = 'SENT' THEN 1 ELSE 0 END) AS sent_count,
           SUM(CASE WHEN status = 'FAILED' THEN 1 ELSE 0 END) AS failed_count,
           SUM(CASE WHEN status = 'RETRYING' THEN 1 ELSE 0 END) AS retrying_count,
           SUM(CASE WHEN status = 'PENDING' THEN 1 ELSE 0 END) AS pending_count,
           MAX(last_attempt_at) AS last_attempt_at
         FROM telegram_notifications`
      )
      .get();

    const safeStatus = ['PENDING', 'RETRYING', 'SENT', 'FAILED'].includes(String(status || '').toUpperCase())
      ? String(status).toUpperCase()
      : '';
    const safeLimit = Math.min(200, Math.max(1, Number(limit) || 50));
    const rows = safeStatus
      ? db
          .prepare(
            `SELECT id, request_type, request_ref, chat_id, status, attempt_count, max_attempts, last_attempt_at, sent_at, next_attempt_at, last_error, created_at
             FROM telegram_notifications WHERE status = ? ORDER BY id DESC LIMIT ?`
          )
          .all(safeStatus, safeLimit)
      : db
          .prepare(
            `SELECT id, request_type, request_ref, chat_id, status, attempt_count, max_attempts, last_attempt_at, sent_at, next_attempt_at, last_error, created_at
             FROM telegram_notifications ORDER BY id DESC LIMIT ?`
          )
          .all(safeLimit);

    return {
      enabled: tgConfig.enabled,
      configured: tgConfig.configured,
      config_issue: tgConfig.configIssue,
      admin_count: tgConfig.adminChatIds.length,
      admins_masked: [...tgConfig.adminsMasked],
      counts: {
        sent: Number(countsRow?.sent_count || 0),
        failed: Number(countsRow?.failed_count || 0),
        retrying: Number(countsRow?.retrying_count || 0),
        pending: Number(countsRow?.pending_count || 0),
      },
      last_attempt_at: countsRow?.last_attempt_at || null,
      logs: rows.map((r) => ({
        id: r.id,
        request_type: r.request_type,
        request_ref: r.request_ref,
        chat_masked: maskChatId(r.chat_id),
        status: r.status,
        attempt_count: Number(r.attempt_count || 0),
        max_attempts: Number(r.max_attempts || 0),
        last_attempt_at: r.last_attempt_at,
        sent_at: r.sent_at,
        next_attempt_at: r.next_attempt_at,
        last_error: r.last_error,
        created_at: r.created_at,
      })),
    };
  }

  function pruneOldLogs(days = RETENTION_DAYS) {
    const cutoff = new Date(Date.now() - Math.max(1, Number(days) || RETENTION_DAYS) * 24 * 60 * 60 * 1000).toISOString();
    const res = db
      .prepare("DELETE FROM telegram_notifications WHERE status IN ('SENT', 'FAILED') AND created_at < ?")
      .run(cutoff);
    return Number(res.changes || 0);
  }

  return {
    enabled: tgConfig.enabled,
    config: {
      enabled: tgConfig.enabled,
      configured: tgConfig.configured,
      adminCount: tgConfig.adminChatIds.length,
      adminsMasked: tgConfig.adminsMasked,
      configIssue: tgConfig.configIssue,
    },
    logStartupStatus,
    sendTelegramNotifications,
    processDueRetries,
    retryNotification,
    sendTestNotifications,
    getAdminStatus,
    pruneOldLogs,
  };
}

module.exports = { createTelegramService };
