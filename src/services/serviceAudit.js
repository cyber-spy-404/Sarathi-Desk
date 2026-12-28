'use strict';

/**
 * Append-only, secret-redacted Service Audit Logger & Query Engine.
 * Strictly uses parameterized queries and explicit allowlists (OWASP A03 / A09).
 *
 * @typedef {'OK'|'PENDING'|'FAILED'|'BLOCKED'|'REFUNDED'} ServiceAuditStatus
 * @typedef {'EXECUTED'|'CALLBACK_REQUESTED'|'FAILED_REFUNDED'|'BLOCKED_OFFLINE'|'BLOCKED_DISABLED'|'FILE_DOWNLOADED'|'ADMIN_UPDATED'|'MANUAL_QUEUED'|'MANUAL_COMPLETED'|'MANUAL_REJECTED'|'KYC_REVEALED'} ServiceAuditEvent
 * @typedef {{
 *   serviceSlug: string,
 *   categoryId: string,
 *   userId?: number|null,
 *   orderCode?: string|null,
 *   event: ServiceAuditEvent,
 *   status: ServiceAuditStatus,
 *   priceInr?: number,
 *   providerRef?: string|null,
 *   durationMs?: number|null,
 *   summarySafe?: string|null,
 *   ip?: string|null
 * }} ServiceAuditInput
 */

const ALLOWED_STATUSES = new Set(['OK', 'PENDING', 'FAILED', 'BLOCKED', 'REFUNDED']);
const ALLOWED_EVENTS = new Set([
  'EXECUTED',
  'CALLBACK_REQUESTED',
  'FAILED_REFUNDED',
  'BLOCKED_OFFLINE',
  'BLOCKED_DISABLED',
  'FILE_DOWNLOADED',
  'ADMIN_UPDATED',
  'MANUAL_QUEUED',
  'MANUAL_COMPLETED',
  'MANUAL_REJECTED',
  'KYC_REVEALED',
]);

/**
 * Writes an immutable service audit event. Never throws so business flows remain resilient.
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {ServiceAuditInput} entry
 */
function logServiceAudit(db, entry) {
  try {
    const safeStatus = ALLOWED_STATUSES.has(entry.status) ? entry.status : 'FAILED';
    const safeEvent = ALLOWED_EVENTS.has(entry.event) ? entry.event : 'EXECUTED';
    const safeSlug = String(entry.serviceSlug || '').slice(0, 80);
    const safeCat = String(entry.categoryId || '').slice(0, 60);
    const safePrice = Number.isFinite(Number(entry.priceInr))
      ? Math.round(Number(entry.priceInr) * 100) / 100
      : 0;
    const safeDuration =
      entry.durationMs !== null && entry.durationMs !== undefined && Number.isFinite(Number(entry.durationMs))
        ? Math.max(0, Math.round(Number(entry.durationMs)))
        : null;
    const safeSummary = entry.summarySafe ? String(entry.summarySafe).slice(0, 220) : null;

    db.prepare(
      `INSERT INTO service_audit_logs
       (service_slug, category_id, user_id, order_code, event, status, price_inr, provider_ref, duration_ms, summary_safe, ip_address, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      safeSlug,
      safeCat,
      entry.userId ?? null,
      entry.orderCode ? String(entry.orderCode).slice(0, 40) : null,
      safeEvent,
      safeStatus,
      safePrice,
      entry.providerRef ? String(entry.providerRef).slice(0, 80) : null,
      safeDuration,
      safeSummary,
      entry.ip ? String(entry.ip).slice(0, 64) : null,
      new Date().toISOString()
    );
  } catch (err) {
    console.error('[service-audit] failed to write log:', err?.message || err);
  }
}

/**
 * Queries service audit rows using parameterized filters.
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{ slug?: string, userId?: number, event?: string, status?: string, q?: string, limit?: number, includeUser?: boolean }} [opts]
 */
function queryServiceAudit(db, opts = {}) {
  const limit = Math.max(1, Math.min(200, Number.parseInt(String(opts.limit || '100'), 10) || 100));
  const conds = [];
  const params = [];

  if (opts.slug && /^[a-z0-9-]{2,80}$/i.test(opts.slug)) {
    conds.push('sa.service_slug = ?');
    params.push(opts.slug.toLowerCase());
  }
  if (opts.userId !== undefined && Number.isInteger(opts.userId)) {
    conds.push('sa.user_id = ?');
    params.push(opts.userId);
  }
  if (opts.event && ALLOWED_EVENTS.has(opts.event.toUpperCase())) {
    conds.push('sa.event = ?');
    params.push(opts.event.toUpperCase());
  }
  if (opts.status && ALLOWED_STATUSES.has(opts.status.toUpperCase())) {
    conds.push('sa.status = ?');
    params.push(opts.status.toUpperCase());
  }
  if (opts.q && String(opts.q).trim()) {
    const escaped = String(opts.q).trim().slice(0, 80).replace(/[\\%_]/g, '\\$&');
    const like = `%${escaped}%`;
    conds.push("(sa.service_slug LIKE ? ESCAPE '\\' OR sa.order_code LIKE ? ESCAPE '\\' OR sa.summary_safe LIKE ? ESCAPE '\\')");
    params.push(like, like, like);
  }

  const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
  const sql = opts.includeUser
    ? `SELECT sa.*, u.email AS user_email, u.name AS user_name
       FROM service_audit_logs sa LEFT JOIN users u ON u.id = sa.user_id
       ${where}
       ORDER BY sa.id DESC LIMIT ?`
    : `SELECT sa.id, sa.service_slug, sa.category_id, sa.order_code, sa.event, sa.status,
              sa.price_inr, sa.provider_ref, sa.duration_ms, sa.summary_safe, sa.created_at
       FROM service_audit_logs sa
       ${where}
       ORDER BY sa.id DESC LIMIT ?`;

  params.push(limit);
  return db.prepare(sql).all(...params);
}

/**
 * Single-pass aggregate KPI summary for the Service Audit console.
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{ slug?: string, userId?: number }} [opts]
 */
function getServiceAuditSummary(db, opts = {}) {
  const conds = [];
  const params = [];
  if (opts.slug && /^[a-z0-9-]{2,80}$/i.test(opts.slug)) {
    conds.push('service_slug = ?');
    params.push(opts.slug.toLowerCase());
  }
  if (opts.userId !== undefined && Number.isInteger(opts.userId)) {
    conds.push('user_id = ?');
    params.push(opts.userId);
  }
  const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
  const row = db
    .prepare(
      `SELECT
         COUNT(*) AS total_events,
         SUM(CASE WHEN status = 'OK' THEN 1 ELSE 0 END) AS ok_count,
         SUM(CASE WHEN status = 'PENDING' THEN 1 ELSE 0 END) AS pending_count,
         SUM(CASE WHEN status = 'FAILED' THEN 1 ELSE 0 END) AS failed_count,
         SUM(CASE WHEN status = 'BLOCKED' THEN 1 ELSE 0 END) AS blocked_count,
         SUM(CASE WHEN status = 'REFUNDED' THEN 1 ELSE 0 END) AS refunded_count,
         AVG(CASE WHEN duration_ms IS NOT NULL THEN duration_ms END) AS avg_duration_ms
       FROM service_audit_logs ${where}`
    )
    .get(...params);

  const total = Number(row?.total_events || 0);
  const ok = Number(row?.ok_count || 0);
  const pending = Number(row?.pending_count || 0);
  const failed = Number(row?.failed_count || 0);
  const blocked = Number(row?.blocked_count || 0);
  const refunded = Number(row?.refunded_count || 0);
  const execDenom = ok + failed + refunded;

  return {
    total_events: total,
    ok_count: ok,
    pending_count: pending,
    failed_count: failed,
    blocked_count: blocked,
    refunded_count: refunded,
    avg_duration_ms:
      row?.avg_duration_ms !== null && row?.avg_duration_ms !== undefined
        ? Math.round(Number(row.avg_duration_ms))
        : null,
    success_rate_pct: execDenom > 0 ? Math.round((ok / execDenom) * 1000) / 10 : null,
  };
}

module.exports = {
  logServiceAudit,
  queryServiceAudit,
  getServiceAuditSummary,
};
