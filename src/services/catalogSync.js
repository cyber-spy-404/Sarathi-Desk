'use strict';

const { SERVICES } = require('../data/primeapiCatalog');
const {
  getSettings,
  invalidateServiceOverridesCache,
  invalidateUserServicePricesCache,
  runInTransaction,
} = require('../db');
const { logAudit } = require('./audit');

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_STORED_CHANGES = 100;

/**
 * Computes milliseconds until the next occurrence of targetHourIst:00:00 IST.
 * Always returns at least 60 seconds to prevent tight reschedule loops.
 * @param {number} targetHourIst
 * @param {number} [nowMs]
 * @returns {number}
 */
function msUntilNextIstHour(targetHourIst, nowMs = Date.now()) {
  const hour = Math.max(0, Math.min(23, Number.parseInt(String(targetHourIst), 10) || 6));
  const istNow = new Date(nowMs + IST_OFFSET_MS);
  const nextIst = Date.UTC(
    istNow.getUTCFullYear(),
    istNow.getUTCMonth(),
    istNow.getUTCDate(),
    hour,
    0,
    0,
    0
  );
  let targetUtcMs = nextIst - IST_OFFSET_MS;
  if (targetUtcMs <= nowMs + 60 * 1000) {
    targetUtcMs += DAY_MS;
  }
  return targetUtcMs - nowMs;
}

function parseUpstreamAvailable(item) {
  if (!item || typeof item !== 'object') return false;
  const val = item.available;
  if (val === false || val === 0) return false;
  if (typeof val === 'string' && val.trim().toLowerCase() === 'false') return false;
  return true;
}

function parseUpstreamPrice(item) {
  if (!item || item.price === undefined || item.price === null || item.price === '') return null;
  const n = Number(item.price);
  if (!Number.isFinite(n) || n < 0 || n > 100000) return null;
  return Math.round(n * 100) / 100;
}

function formatSyncLog(row) {
  if (!row) return null;
  let meta = { items: [], totalChanges: 0, upstreamOfflineCount: 0, adminPausedCount: 0 };
  if (row.changes_json) {
    try {
      const parsed = JSON.parse(row.changes_json);
      if (parsed && typeof parsed === 'object') {
        meta = {
          items: Array.isArray(parsed.items) ? parsed.items : [],
          totalChanges: Number(parsed.totalChanges || 0),
          upstreamOfflineCount: Number(parsed.upstreamOfflineCount || 0),
          adminPausedCount: Number(parsed.adminPausedCount || 0),
        };
      }
    } catch {
      // Keep default empty summary.
    }
  }
  return {
    id: row.id,
    mode: row.mode,
    reason: row.reason,
    status: row.status,
    total_checked: Number(row.total_checked || 0),
    active_count: Number(row.active_count || 0),
    inactive_count: Number(row.inactive_count || 0),
    upstream_offline_count: meta.upstreamOfflineCount,
    admin_paused_count: meta.adminPausedCount,
    total_changes: meta.totalChanges,
    changes: meta.items,
    error_message: row.error_message || null,
    created_at: row.created_at,
  };
}

/**
 * Daily PrimeAPI catalog health & availability sync service.
 * - Fails safe on network/HTTP/empty responses (never mass-disables services on outage).
 * - Preserves manual admin pauses (`admin_disabled`) independently from upstream status.
 * - Records every sync check and diff inside `catalog_sync_logs`.
 */
function createCatalogSyncService(db, config, primeApi, mailer = null, webPush = null, telegram = null) {
  let inFlightPromise = null;

  function getLastSync() {
    const row = db
      .prepare('SELECT * FROM catalog_sync_logs ORDER BY id DESC LIMIT 1')
      .get();
    return formatSyncLog(row);
  }

  function getLastSuccessSync() {
    const row = db
      .prepare("SELECT * FROM catalog_sync_logs WHERE status = 'SUCCESS' ORDER BY id DESC LIMIT 1")
      .get();
    return formatSyncLog(row);
  }

  function getSyncLogs(limit = 20) {
    const safeLimit = Math.max(1, Math.min(100, Number.parseInt(String(limit), 10) || 20));
    const rows = db
      .prepare('SELECT * FROM catalog_sync_logs ORDER BY id DESC LIMIT ?')
      .all(safeLimit);
    return rows.map(formatSyncLog);
  }

  function shouldRunStartupSync() {
    const last = getLastSuccessSync();
    if (!last || !last.created_at) return true;
    const lastMs = Date.parse(last.created_at);
    if (!Number.isFinite(lastMs)) return true;
    return Date.now() - lastMs >= config.catalogSyncIntervalMs;
  }

  async function executeSync({ actorUserId = null, reason = 'scheduled', ip = null } = {}) {
    const now = new Date().toISOString();
    const safeReason = ['scheduled', 'startup', 'manual'].includes(reason) ? reason : 'manual';

    let fetchRes;
    try {
      fetchRes = await primeApi.fetchServicesCatalog();
    } catch (err) {
      fetchRes = { ok: false, message: err?.message || 'Unexpected catalog fetch failure.' };
    }

    if (!fetchRes || !fetchRes.ok || !Array.isArray(fetchRes.services) || fetchRes.services.length === 0) {
      const errorMsg = String(
        fetchRes?.message || 'Upstream returned an empty or invalid services list. Existing portal statuses were preserved.'
      ).slice(0, 300);

      const info = db
        .prepare(
          `INSERT INTO catalog_sync_logs
           (mode, reason, status, total_checked, active_count, inactive_count, changes_json, error_message, created_at)
           VALUES (?, ?, 'FAILED', 0, 0, 0, NULL, ?, ?)`
        )
        .run(primeApi.mode, safeReason, errorMsg, now);

      logAudit(db, {
        actorUserId,
        action: 'catalog.sync_failed',
        entityType: 'catalog',
        entityId: String(info.lastInsertRowid),
        ip,
        metadata: { reason: safeReason, mode: primeApi.mode, error: errorMsg },
      });

      if (telegram && telegram.enabled) {
        const hourBucket = now.slice(0, 13);
        telegram
          .sendTelegramNotifications(
            {
              dedupeKey: `sync_fail:${hourBucket}`,
              requestType: 'system_alert',
              emoji: '🚨',
              title: 'CATALOG SYNC FAILED',
              requestId: `SYNC-${info.lastInsertRowid}`,
              customerName: 'System Sync',
              service: 'PrimeAPI Catalog Sync',
              status: 'FAILED',
              details: errorMsg,
              source: safeReason,
              adminUrl: `${config.baseUrl}/admin?tab=catalog`,
            },
            { background: true }
          )
          .catch(() => {});
      }

      const saved = db.prepare('SELECT * FROM catalog_sync_logs WHERE id = ?').get(info.lastInsertRowid);
      return { ok: false, error: errorMsg, log: formatSyncLog(saved) };
    }

    const upstreamMap = new Map();
    for (const item of fetchRes.services) {
      if (item && typeof item.slug === 'string' && item.slug.trim()) {
        upstreamMap.set(item.slug.trim().toLowerCase(), item);
      }
    }

    const settings = getSettings(db);
    const result = runInTransaction(db, () => {
      const existingRows = db.prepare('SELECT * FROM service_settings').all();
      const existingMap = new Map(existingRows.map((r) => [r.slug, r]));
      const upsert = db.prepare(
        `INSERT INTO service_settings
         (slug, retail_price_inr, is_enabled, upstream_available, upstream_price_inr, admin_disabled, fulfillment_mode, last_synced_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(slug) DO UPDATE SET
           is_enabled = excluded.is_enabled,
           upstream_available = excluded.upstream_available,
           upstream_price_inr = excluded.upstream_price_inr,
           fulfillment_mode = excluded.fulfillment_mode,
           last_synced_at = excluded.last_synced_at,
           updated_at = excluded.updated_at`
      );

      const changes = [];
      const switchedToManual = [];
      let activeCount = 0;
      let inactiveCount = 0;
      let upstreamOfflineCount = 0;
      let adminPausedCount = 0;
      let userPricesModified = false;

      const selectUserPricesStmt = db.prepare(
        'SELECT user_id, retail_price_inr FROM user_service_prices WHERE service_slug = ?'
      );
      const updateUserPriceStmt = db.prepare(
        'UPDATE user_service_prices SET retail_price_inr = ?, updated_at = ? WHERE user_id = ? AND service_slug = ?'
      );

      for (const def of SERVICES) {
        const existing = existingMap.get(def.slug) || null;
        const isLocalCallback = def.customFlow === 'manual_callback';
        const isExternalProvider = Boolean(def.provider && def.provider !== 'primeapi');
        const skipPrimeSync = isLocalCallback || isExternalProvider;
        const item = skipPrimeSync ? null : upstreamMap.get(def.slug.toLowerCase()) || null;
        const upstreamAvailable = skipPrimeSync ? true : parseUpstreamAvailable(item);
        const parsedPrice = skipPrimeSync ? null : parseUpstreamPrice(item);

        const prevUpstreamAvailable = existing ? Boolean(existing.upstream_available) : true;
        const prevUpstreamPrice =
          existing && existing.upstream_price_inr !== null && existing.upstream_price_inr !== undefined
            ? Number(existing.upstream_price_inr)
            : null;
        const adminDisabled = existing ? Boolean(existing.admin_disabled) : def.enabledByDefault === false;
        const prevFulfillmentMode = isLocalCallback || (existing && existing.fulfillment_mode === 'manual') ? 'manual' : 'api';
        let fulfillmentMode = prevFulfillmentMode;

        // When the API provider temporarily pauses a service, auto-switch it to Manual Desk
        // so customer orders keep flowing without downtime and notify the admin.
        if (!skipPrimeSync && prevUpstreamAvailable && !upstreamAvailable && prevFulfillmentMode === 'api') {
          fulfillmentMode = 'manual';
          changes.push({
            slug: def.slug,
            name: def.name,
            type: 'switched_to_manual',
            prev_mode: 'api',
            next_mode: 'manual',
            admin_paused: adminDisabled,
          });
          if (!adminDisabled) {
            switchedToManual.push({ slug: def.slug, name: def.name });
          }
        }

        let retailPrice = existing ? Number(existing.retail_price_inr) : def.defaultRetailPriceInr;
        if (!existing && def.slug === 'll-exam-pass') retailPrice = settings.ll_exam_price_inr;
        if (!existing && def.slug === 'll-exam-pass-password-reset') retailPrice = settings.password_reset_price_inr;

        const nextUpstreamPrice = parsedPrice !== null ? parsedPrice : prevUpstreamPrice ?? def.wholesalePriceInr;
        const nextEnabled = (fulfillmentMode === 'manual' || upstreamAvailable) && !adminDisabled ? 1 : 0;

        if (nextEnabled) activeCount += 1;
        else inactiveCount += 1;
        if (!upstreamAvailable) upstreamOfflineCount += 1;
        if (adminDisabled) adminPausedCount += 1;

        if (prevUpstreamAvailable !== upstreamAvailable) {
          changes.push({
            slug: def.slug,
            name: def.name,
            type: upstreamAvailable ? 'activated' : 'deactivated',
            admin_paused: adminDisabled,
          });
        }
        if (prevUpstreamPrice !== null && Math.abs(prevUpstreamPrice - nextUpstreamPrice) >= 0.01) {
          changes.push({
            slug: def.slug,
            name: def.name,
            type: 'price_changed',
            from: prevUpstreamPrice,
            to: nextUpstreamPrice,
          });
          // Reduce-only proportional sync for per-user custom prices when PrimeAPI wholesale drops.
          if (prevUpstreamPrice > 0 && nextUpstreamPrice < prevUpstreamPrice) {
            const dropRatio = nextUpstreamPrice / prevUpstreamPrice;
            const dropPct = Math.round((1 - dropRatio) * 10000) / 100;
            const userRows = selectUserPricesStmt.all(def.slug);
            for (const ur of userRows) {
              const oldUserPrice = Math.round(Number(ur.retail_price_inr) * 100) / 100;
              const scaled = Math.round(oldUserPrice * dropRatio * 100) / 100;
              const nextUserPrice = Math.max(nextUpstreamPrice, scaled);
              // Never drop below new wholesale cost and never raise a deliberate lower price on a drop.
              if (nextUserPrice < oldUserPrice) {
                updateUserPriceStmt.run(nextUserPrice, now, ur.user_id, def.slug);
                userPricesModified = true;
                changes.push({
                  slug: def.slug,
                  name: def.name,
                  type: 'user_price_reduced',
                  user_id: Number(ur.user_id),
                  from: oldUserPrice,
                  to: nextUserPrice,
                  wholesale_drop_pct: dropPct,
                });
              }
            }
          }
        }

        upsert.run(
          def.slug,
          Math.round(Number(retailPrice) * 100) / 100,
          nextEnabled,
          upstreamAvailable ? 1 : 0,
          nextUpstreamPrice,
          adminDisabled ? 1 : 0,
          fulfillmentMode,
          now,
          now
        );
      }

      const changesPayload = JSON.stringify({
        items: changes.slice(0, MAX_STORED_CHANGES),
        totalChanges: changes.length,
        upstreamOfflineCount,
        adminPausedCount,
        switchedToManualCount: switchedToManual.length,
      });

      const info = db
        .prepare(
          `INSERT INTO catalog_sync_logs
           (mode, reason, status, total_checked, active_count, inactive_count, changes_json, error_message, created_at)
           VALUES (?, ?, 'SUCCESS', ?, ?, ?, ?, NULL, ?)`
        )
        .run(primeApi.mode, safeReason, SERVICES.length, activeCount, inactiveCount, changesPayload, now);

      const saved = db.prepare('SELECT * FROM catalog_sync_logs WHERE id = ?').get(info.lastInsertRowid);
      return {
        log: formatSyncLog(saved),
        totalChanges: changes.length,
        activeCount,
        inactiveCount,
        upstreamOfflineCount,
        adminPausedCount,
        switchedToManual,
        userPricesModified,
      };
    });

    invalidateServiceOverridesCache(db);
    if (result.userPricesModified) {
      invalidateUserServicePricesCache(db);
    }

    if (result.switchedToManual.length > 0 && telegram && telegram.enabled) {
      const names = result.switchedToManual.slice(0, 3).map((s) => s.name || s.slug).join(', ');
      const extra = result.switchedToManual.length > 3 ? ` +${result.switchedToManual.length - 3} more` : '';
      telegram
        .sendTelegramNotifications(
          {
            dedupeKey: `pause:${result.log.id}`,
            requestType: 'provider_paused',
            emoji: '⚠️',
            title: 'PROVIDER PAUSED SERVICE',
            requestId: `SYNC-${result.log.id}`,
            customerName: 'System Sync',
            service: `${names}${extra}`,
            status: 'Auto-Switched to Manual Desk',
            details: `${result.switchedToManual.length} service(s) paused by provider. Orders now route to Manual Desk Queue.`,
            source: 'Catalog Sync Scheduler',
            adminUrl: `${config.baseUrl}/admin?tab=catalog`,
          },
          { background: true }
        )
        .catch(() => {});
    }

    if (result.switchedToManual.length > 0 && webPush && typeof webPush.notifyAdmins === 'function') {
      const names = result.switchedToManual.slice(0, 3).map((s) => s.name || s.slug).join(', ');
      const extra = result.switchedToManual.length > 3 ? ` +${result.switchedToManual.length - 3} more` : '';
      webPush
        .notifyAdmins({
          title: `${result.switchedToManual.length} Service${result.switchedToManual.length === 1 ? '' : 's'} Switched to Manual`,
          body: `Provider paused: ${names}${extra}. Routing to Manual Desk Queue.`,
          url: '/admin?tab=catalog',
          tag: `sd-pause-${result.log.id}`,
          kind: 'provider_paused',
          urgent: true,
        })
        .catch(() => {});
    }

    if (
      result.switchedToManual.length > 0 &&
      mailer &&
      mailer.enabled &&
      typeof mailer.sendUpstreamPausedAlertEmail === 'function' &&
      config.paymentApprovalEmail
    ) {
      mailer
        .sendUpstreamPausedAlertEmail({
          to: config.paymentApprovalEmail,
          services: result.switchedToManual,
          reason: safeReason,
          checkedAt: now,
          adminUrl: `${config.baseUrl}/admin`,
        })
        .catch((err) => {
          if (config.nodeEnv !== 'test') {
            console.error('[mailer] Upstream pause alert email failed:', String(err?.message || err).slice(0, 140));
          }
        });
    }

    logAudit(db, {
      actorUserId,
      action: 'catalog.synced',
      entityType: 'catalog',
      entityId: String(result.log.id),
      ip,
      metadata: {
        reason: safeReason,
        mode: primeApi.mode,
        checked: SERVICES.length,
        active: result.activeCount,
        inactive: result.inactiveCount,
        upstreamOffline: result.upstreamOfflineCount,
        changes: result.totalChanges,
      },
    });

    return { ok: true, ...result };
  }

  function syncCatalog(options = {}) {
    if (inFlightPromise) return inFlightPromise;
    inFlightPromise = executeSync(options).finally(() => {
      inFlightPromise = null;
    });
    return inFlightPromise;
  }

  /**
   * Starts the daily IST scheduler (default 06:00 IST) plus a non-blocking startup
   * catch-up if the last successful sync is missing or older than catalogSyncIntervalMs.
   */
  function startScheduler() {
    let dailyTimer = null;
    let startupTimer = null;
    let stopped = false;

    function scheduleNextDaily() {
      if (stopped) return;
      const delayMs = msUntilNextIstHour(config.catalogSyncHourIst);
      dailyTimer = setTimeout(() => {
        if (stopped) return;
        syncCatalog({ reason: 'scheduled' })
          .then((res) => {
            if (res.ok) {
              console.log(
                `[Catalog Sync] Daily check complete: ${res.activeCount} active, ${res.inactiveCount} inactive (${res.totalChanges} changes).`
              );
            } else {
              console.warn(`[Catalog Sync] Daily check failed (preserved existing statuses): ${res.error}`);
            }
          })
          .catch(() => {})
          .finally(() => {
            scheduleNextDaily();
          });
      }, delayMs);
      if (typeof dailyTimer.unref === 'function') dailyTimer.unref();
    }

    scheduleNextDaily();

    if (shouldRunStartupSync()) {
      startupTimer = setTimeout(() => {
        if (stopped) return;
        syncCatalog({ reason: 'startup' })
          .then((res) => {
            if (res.ok) {
              console.log(
                `[Catalog Sync] Startup catch-up complete: ${res.activeCount} active, ${res.inactiveCount} inactive.`
              );
            }
          })
          .catch(() => {});
      }, 4000);
      if (typeof startupTimer.unref === 'function') startupTimer.unref();
    }

    return function stop() {
      stopped = true;
      if (dailyTimer) clearTimeout(dailyTimer);
      if (startupTimer) clearTimeout(startupTimer);
    };
  }

  return {
    syncCatalog,
    getLastSync,
    getLastSuccessSync,
    getSyncLogs,
    shouldRunStartupSync,
    startScheduler,
  };
}

module.exports = { createCatalogSyncService, msUntilNextIstHour };
