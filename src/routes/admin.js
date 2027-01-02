'use strict';

const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const {
  getSettings,
  updateSettings,
  prepareCached,
  updateServiceOverride,
  getUserServicePrices,
  setUserServicePrice,
  deleteUserServicePrice,
  clearUserServicePrices,
  countUserServicePrices,
  invalidateUserServicePricesCache,
  runInTransaction,
} = require('../db');
const { CATALOG_BY_SLUG } = require('../data/primeapiCatalog');
const { parseStrictMoney, validateSettingsInput, getIstDateString } = require('../validators');
const { logAudit } = require('../services/audit');
const { createRateLimiter } = require('../middleware/rateLimit');
const { parsePositiveIntId, sanitizeDownloadFilename } = require('../middleware/security');
const { createResetOrigin, issuePasswordResetToken } = require('../services/passwordReset');
const { logServiceAudit, queryServiceAudit, getServiceAuditSummary } = require('../services/serviceAudit');

function createAdminRouter({ db, config, primeApi, payflow = null, auth, orderService, walletService, catalogService = null, catalogSync = null, telegram = null, quickChecks = null }) {
  const router = express.Router();

  const skipInTest = () => config.nodeEnv === 'test' && !config.enableRateLimitInTest;
  const adminRateLimit = createRateLimiter({
    windowMs: 60 * 1000,
    max: config.rateLimits.adminMax,
    keyFn: (req) => `adm:${req.user?.id || req.ip}`,
    skipFn: skipInTest,
    message: 'Admin rate limit reached. Please pause briefly.',
  });
  const syncRateLimit = createRateLimiter({
    windowMs: 60 * 1000,
    max: 10,
    keyFn: (req) => `admsync:${req.user?.id || req.ip}`,
    skipFn: skipInTest,
    message: 'Catalog sync limit reached. Please wait a minute before syncing again.',
  });

  router.use(auth.requireAdmin);
  router.use(adminRateLimit);

  // Lightweight local-DB-only endpoint for Admin Console alert polling (zero external API calls).
  router.get('/alerts', (_req, res) => {
    const offlineRows = prepareCached(
      db,
      `SELECT slug, last_synced_at, updated_at
       FROM service_settings
       WHERE upstream_available = 0 AND fulfillment_mode = 'manual' AND admin_disabled = 0
       ORDER BY updated_at DESC`
    ).all();
    const offlineManualServices = offlineRows.map((r) => ({
      slug: r.slug,
      name: CATALOG_BY_SLUG.get(r.slug)?.name || r.slug,
      last_synced_at: r.last_synced_at || r.updated_at || null,
    }));

    let latestSwitchedEventId = null;
    let latestSwitchedItems = [];
    let latestSwitchedAt = null;
    const recentLogs = prepareCached(
      db,
      "SELECT id, changes_json, created_at FROM catalog_sync_logs WHERE status = 'SUCCESS' ORDER BY id DESC LIMIT 20"
    ).all();
    for (const row of recentLogs) {
      if (!row.changes_json) continue;
      try {
        const parsed = JSON.parse(row.changes_json);
        const items = Array.isArray(parsed?.items) ? parsed.items : [];
        const switched = items.filter((it) => it && it.type === 'switched_to_manual' && !it.admin_paused);
        if (switched.length > 0) {
          latestSwitchedEventId = Number(row.id);
          latestSwitchedItems = switched.map((it) => ({
            slug: it.slug,
            name: it.name || CATALOG_BY_SLUG.get(it.slug)?.name || it.slug,
          }));
          latestSwitchedAt = row.created_at;
          break;
        }
      } catch {
        // Ignore malformed log entry.
      }
    }

    const pendingTopups = prepareCached(
      db,
      `SELECT id, topup_code AS code, amount_inr, COALESCE(payment_submitted_at, updated_at, created_at) AS submitted_at
       FROM wallet_topups
       WHERE payment_status = 'SUBMITTED'
       ORDER BY COALESCE(payment_submitted_at, updated_at, created_at) DESC, id DESC`
    ).all();
    const pendingOrders = prepareCached(
      db,
      `SELECT id, order_code AS code, price_charged_inr AS amount_inr, COALESCE(payment_submitted_at, updated_at, created_at) AS submitted_at
       FROM orders
       WHERE order_status = 'PAYMENT_SUBMITTED'
       ORDER BY COALESCE(payment_submitted_at, updated_at, created_at) DESC, id DESC`
    ).all();
    const pendingResets = prepareCached(
      db,
      `SELECT id, reset_code AS code, price_charged_inr AS amount_inr, COALESCE(payment_submitted_at, updated_at, created_at) AS submitted_at
       FROM password_reset_orders
       WHERE status = 'PAYMENT_SUBMITTED'
       ORDER BY COALESCE(payment_submitted_at, updated_at, created_at) DESC, id DESC`
    ).all();

    const combinedPayments = [
      ...pendingTopups.map((r) => ({
        key: `topup:${r.id}`,
        kind: 'wallet_topup',
        code: r.code,
        amount_inr: Math.round(Number(r.amount_inr || 0) * 100) / 100,
        submitted_at: r.submitted_at || null,
      })),
      ...pendingOrders.map((r) => ({
        key: `order:${r.id}`,
        kind: 'll_order',
        code: r.code,
        amount_inr: Math.round(Number(r.amount_inr || 0) * 100) / 100,
        submitted_at: r.submitted_at || null,
      })),
      ...pendingResets.map((r) => ({
        key: `reset:${r.id}`,
        kind: 'password_reset',
        code: r.code,
        amount_inr: Math.round(Number(r.amount_inr || 0) * 100) / 100,
        submitted_at: r.submitted_at || null,
      })),
    ].sort((a, b) => {
      const ta = a.submitted_at ? Date.parse(a.submitted_at) || 0 : 0;
      const tb = b.submitted_at ? Date.parse(b.submitted_at) || 0 : 0;
      if (tb !== ta) return tb - ta;
      return b.key.localeCompare(a.key);
    });

    return res.json({
      status: true,
      data: {
        offline_manual_services: offlineManualServices,
        latest_switched_event_id: latestSwitchedEventId,
        latest_switched_items: latestSwitchedItems,
        latest_switched_at: latestSwitchedAt,
        pending_quick_checks_count: quickChecks ? quickChecks.countPending() : 0,
        pending_payments: {
          total_count: combinedPayments.length,
          wallet_topups_count: pendingTopups.length,
          orders_count: pendingOrders.length,
          resets_count: pendingResets.length,
          latest_key: combinedPayments[0]?.key || null,
          keys: combinedPayments.slice(0, 200).map((it) => it.key),
          items: combinedPayments.slice(0, 20),
        },
      },
    });
  });

  // Dashboard KPI overview + PrimeAPI balance (never leaks API key).
  router.get('/overview', async (_req, res) => {
    const todayIst = getIstDateString();
    const stats = prepareCached(
      db,
      `SELECT
         SUM(CASE WHEN order_status = 'PAYMENT_SUBMITTED' THEN 1 ELSE 0 END) AS pending_payments,
         SUM(CASE WHEN order_status IN ('PENDING', 'PROCESSING') THEN 1 ELSE 0 END) AS active_orders,
         SUM(CASE WHEN order_status = 'SUBMISSION_FAILED' THEN 1 ELSE 0 END) AS failed_submissions,
         SUM(CASE WHEN order_status = 'COMPLETED' THEN 1 ELSE 0 END) AS completed_orders,
         SUM(CASE WHEN order_status = 'REJECTED' THEN 1 ELSE 0 END) AS rejected_orders,
         SUM(CASE WHEN payment_status = 'VERIFIED' AND user_refunded = 0 THEN price_charged_inr ELSE 0 END) AS gross_revenue_inr,
         SUM(CASE WHEN wholesale_cost_inr IS NOT NULL AND primeapi_refunded = 0 THEN wholesale_cost_inr ELSE 0 END) AS wholesale_cost_inr
       FROM orders`
    ).get();

    const resetStats = prepareCached(
      db,
      `SELECT
         SUM(CASE WHEN status = 'PAYMENT_SUBMITTED' THEN 1 ELSE 0 END) AS pending_reset_payments,
         SUM(CASE WHEN payment_status = 'VERIFIED' THEN price_charged_inr ELSE 0 END) AS reset_revenue_inr,
         SUM(CASE WHEN wholesale_cost_inr IS NOT NULL THEN wholesale_cost_inr ELSE 0 END) AS reset_cost_inr
       FROM password_reset_orders`
    ).get();

    const topupAgg = prepareCached(
      db,
      `SELECT
         SUM(CASE WHEN payment_status = 'SUBMITTED' THEN 1 ELSE 0 END) AS pending_cnt,
         COALESCE(SUM(CASE WHEN payment_status = 'VERIFIED' THEN amount_inr ELSE 0 END), 0) AS verified_total
       FROM wallet_topups`
    ).get();
    const pendingWalletTopups = Number(topupAgg?.pending_cnt || 0);
    const totalTopupsVerified = Number(topupAgg?.verified_total || 0);
    const userAgg = prepareCached(
      db,
      "SELECT COUNT(*) AS cnt, COALESCE(SUM(wallet_balance_inr), 0) AS total FROM users WHERE role = 'user'"
    ).get();
    const totalUsers = Number(userAgg?.cnt || 0);
    const totalPortalWallet = Number(userAgg?.total || 0);
    const txAgg = prepareCached(
      db,
      `SELECT
         COALESCE(SUM(CASE WHEN type = 'CREDIT_REFUND' THEN amount_inr ELSE 0 END), 0) AS total_refunded,
         COALESCE(SUM(CASE WHEN amount_inr < 0 AND type IN ('DEBIT_ORDER', 'DEBIT_RESET') THEN ABS(amount_inr) ELSE 0 END), 0) AS total_debited
       FROM wallet_transactions`
    ).get();
    const totalRefunded = Number(txAgg?.total_refunded || 0);
    const totalDebited = Number(txAgg?.total_debited || 0);
    const balanceRes = await primeApi.getBalance();
    const balanceInr = balanceRes.ok ? Number(balanceRes.balance) : null;
    const settings = getSettings(db);

    const gross = Number(stats.gross_revenue_inr || 0) + Number(resetStats.reset_revenue_inr || 0);
    const wholesale = Number(stats.wholesale_cost_inr || 0) + Number(resetStats.reset_cost_inr || 0);
    const isLowBalance = balanceInr !== null && balanceInr < config.primeapiLowBalanceWarnInr;
    if (isLowBalance && telegram && telegram.enabled) {
      const bucket = Math.floor(balanceInr / 10) * 10;
      telegram
        .sendTelegramNotifications(
          {
            dedupeKey: `low_bal:${todayIst}:${bucket}`,
            requestType: 'low_balance',
            emoji: '🚨',
            title: 'LOW PRIMEAPI BALANCE',
            requestId: `BAL-${todayIst}`,
            customerName: 'System Monitor',
            service: 'PrimeAPI Upstream Wallet',
            status: `Below ₹${Number(config.primeapiLowBalanceWarnInr || 0).toFixed(2)}`,
            amountInr: balanceInr,
            details: 'Please top up your PrimeAPI wallet to prevent order failures.',
            source: 'Admin Overview Monitor',
            adminUrl: `${config.baseUrl}/admin`,
          },
          { background: true }
        )
        .catch(() => {});
    }

    res.json({
      status: true,
      data: {
        kpis: {
          pending_payments: Number(stats.pending_payments || 0),
          pending_reset_payments: Number(resetStats.pending_reset_payments || 0),
          pending_wallet_topups: Number(pendingWalletTopups || 0),
          active_orders: Number(stats.active_orders || 0),
          failed_submissions: Number(stats.failed_submissions || 0),
          completed_orders: Number(stats.completed_orders || 0),
          rejected_orders: Number(stats.rejected_orders || 0),
          total_users: Number(totalUsers || 0),
          total_portal_wallet_inr: Math.round(totalPortalWallet * 100) / 100,
          total_topups_verified_inr: Math.round(totalTopupsVerified * 100) / 100,
          total_debited_inr: Math.round(totalDebited * 100) / 100,
          total_refunded_inr: Math.round(totalRefunded * 100) / 100,
          gross_revenue_inr: Math.round(gross * 100) / 100,
          wholesale_cost_inr: Math.round(wholesale * 100) / 100,
          net_profit_inr: Math.round((gross - wholesale) * 100) / 100,
        },
        primeapi: {
          mode: primeApi.mode,
          key_configured: Boolean(config.primeapiApiKey),
          live_misconfigured: config.primeapiLiveMisconfigured,
          balance_inr: balanceInr,
          balance_error: balanceRes.ok ? null : balanceRes.message || 'Unable to fetch balance.',
          low_balance_warn_inr: config.primeapiLowBalanceWarnInr,
          is_low_balance: balanceInr !== null && balanceInr < config.primeapiLowBalanceWarnInr,
          topup_url: 'https://primeapi.site/public/client/add_money',
        },
        gateway: {
          mode: payflow ? payflow.mode : 'builtin',
          requested: config.paymentGatewayRequested,
          payflow_base_url: config.payflowBaseUrl,
          payflow_webhook_configured: Boolean(config.payflowWebhookSecret),
        },
        settings,
        today_ist: todayIst,
      },
    });
  });

  const ADMIN_ORDER_STATUS_ALLOWLIST = new Set([
    'AWAITING_PAYMENT',
    'PAYMENT_SUBMITTED',
    'PAYMENT_REJECTED',
    'SUBMITTING',
    'SUBMISSION_FAILED',
    'PENDING',
    'PROCESSING',
    'COMPLETED',
    'REJECTED',
    'CANCELLED',
  ]);

  // All orders (search/filter/queue).
  router.get('/orders', (req, res) => {
    const q = String(req.query.q || '').trim().slice(0, 80);
    const st = String(req.query.status || '').trim().toUpperCase();

    if (st && st !== 'REFUNDED' && !ADMIN_ORDER_STATUS_ALLOWLIST.has(st)) {
      return res.json({ status: true, data: { orders: [] } });
    }

    let sql = `SELECT o.*, u.name AS user_name, u.email AS user_email, u.phone AS user_phone
               FROM orders o JOIN users u ON u.id = o.user_id WHERE 1=1`;
    const params = [];

    if (st === 'REFUNDED') {
      sql += ' AND o.user_refunded = 1';
    } else if (st) {
      sql += ' AND o.order_status = ?';
      params.push(st);
    }
    if (q) {
      const escaped = q.replace(/[\\%_]/g, '\\$&');
      const like = `%${escaped}%`;
      sql +=
        " AND (o.order_code LIKE ? ESCAPE '\\' OR o.application_id LIKE ? ESCAPE '\\' OR o.utr LIKE ? ESCAPE '\\' OR o.primeapi_order_id LIKE ? ESCAPE '\\' OR u.name LIKE ? ESCAPE '\\' OR u.email LIKE ? ESCAPE '\\' OR u.phone LIKE ? ESCAPE '\\')";
      params.push(like, like, like, like, like, like, like);
    }
    sql += ' ORDER BY o.created_at DESC LIMIT 300';

    const rows = !st && !q
      ? prepareCached(
          db,
          `SELECT o.*, u.name AS user_name, u.email AS user_email, u.phone AS user_phone
           FROM orders o JOIN users u ON u.id = o.user_id
           ORDER BY o.created_at DESC LIMIT 300`
        ).all()
      : db.prepare(sql).all(...params);
    res.json({
      status: true,
      data: {
        orders: rows.map((r) => orderService.formatOrderForClient(r, { includeAdminFields: true })),
      },
    });
  });

  // Reveal single order's decrypted SMS password on explicit admin action (audited).
  router.get('/orders/:id/reveal-password', (req, res) => {
    const orderId = parsePositiveIntId(req.params.id);
    if (!orderId) return res.status(400).json({ status: false, code: 400, error: 'Invalid order ID.' });
    const row = db
      .prepare('SELECT * FROM orders WHERE id = ? LIMIT 1')
      .get(orderId);
    if (!row) return res.status(404).json({ status: false, code: 404, error: 'Order not found.' });
    logAudit(db, {
      actorUserId: req.user.id,
      action: 'admin.password_revealed',
      entityType: 'order',
      entityId: row.order_code,
      ip: auth.getClientIp(req),
    });
    const formatted = orderService.formatOrderForClient(row, { revealPassword: true });
    return res.json({ status: true, data: { password: formatted.password } });
  });

  // View user-uploaded live photo for an order (strictly admin).
  router.get('/orders/:id/photo', async (req, res) => {
    const orderId = parsePositiveIntId(req.params.id);
    if (!orderId) return res.status(400).json({ status: false, code: 400, error: 'Invalid order ID.' });
    const row = db.prepare('SELECT photo_path, photo_mime, order_code FROM orders WHERE id = ? LIMIT 1').get(orderId);
    if (!row || !row.photo_path) {
      return res.status(404).json({ status: false, code: 404, error: 'No photo uploaded for this order.' });
    }
    const safePath = orderService.resolveSafeFilePath(config.uploadsDir, row.photo_path);
    if (!safePath) {
      return res.status(404).json({ status: false, code: 404, error: 'Photo file not found.' });
    }
    let photoBuf;
    try {
      photoBuf = await fs.promises.readFile(safePath);
    } catch {
      return res.status(404).json({ status: false, code: 404, error: 'Photo file not found.' });
    }
    const allowedImgMimes = new Set(['image/jpeg', 'image/png']);
    const isSafeMime = allowedImgMimes.has(row.photo_mime);
    const safeFilename = sanitizeDownloadFilename(`${row.order_code}-photo`, 'order-photo.bin');
    const disp = isSafeMime ? 'inline' : 'attachment';
    res.setHeader('Content-Type', isSafeMime ? row.photo_mime : 'application/octet-stream');
    res.setHeader('Content-Disposition', `${disp}; filename="${safeFilename}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Vary', 'Cookie');
    res.setHeader(
      'Content-Security-Policy',
      isSafeMime ? "default-src 'none'; img-src 'self'" : "default-src 'none'; sandbox"
    );
    return res.send(photoBuf);
  });

  // Approve user's ₹100 UPI payment and atomically dispatch order to PrimeAPI.
  router.post('/orders/:id/approve-payment', auth.requireCsrf, async (req, res) => {
    const orderId = parsePositiveIntId(req.params.id);
    if (!orderId) return res.status(400).json({ status: false, code: 400, error: 'Invalid order ID.' });
    const result = await orderService.dispatchOrderToPrimeApi(orderId, {
      actorUserId: req.user.id,
      ip: auth.getClientIp(req),
      allowRetry: false,
    });
    if (!result.ok) {
      return res
        .status(result.code || 400)
        .json({ status: false, code: result.code || 400, error: result.error, data: { order: result.order || null } });
    }
    return res.json({ status: true, data: { order: result.order } });
  });

  // Retry PrimeAPI submission if payment was already verified but upstream returned 402/503/timeout.
  router.post('/orders/:id/retry-submit', auth.requireCsrf, async (req, res) => {
    const orderId = parsePositiveIntId(req.params.id);
    if (!orderId) return res.status(400).json({ status: false, code: 400, error: 'Invalid order ID.' });
    const result = await orderService.dispatchOrderToPrimeApi(orderId, {
      actorUserId: req.user.id,
      ip: auth.getClientIp(req),
      allowRetry: true,
    });
    if (!result.ok) {
      return res
        .status(result.code || 400)
        .json({ status: false, code: result.code || 400, error: result.error, data: { order: result.order || null } });
    }
    return res.json({ status: true, data: { order: result.order } });
  });

  // Reject unverified/fake UTR payment.
  router.post('/orders/:id/reject-payment', auth.requireCsrf, (req, res) => {
    const orderId = parsePositiveIntId(req.params.id);
    if (!orderId) return res.status(400).json({ status: false, code: 400, error: 'Invalid order ID.' });
    const result = orderService.rejectOrderPayment({
      orderId,
      actorUserId: req.user.id,
      reason: req.body?.reason,
      ip: auth.getClientIp(req),
    });
    if (!result.ok) {
      return res.status(result.code || 400).json({ status: false, code: result.code || 400, error: result.error });
    }
    return res.json({ status: true, data: { order: result.order } });
  });

  // Force refresh status from PrimeAPI.
  router.post('/orders/:id/refresh-status', auth.requireCsrf, async (req, res) => {
    const orderId = parsePositiveIntId(req.params.id);
    if (!orderId) return res.status(400).json({ status: false, code: 400, error: 'Invalid order ID.' });
    const result = await orderService.refreshOrderStatus(orderId, { force: true });
    if (!result.ok) {
      return res.status(result.code || 400).json({ status: false, code: result.code || 400, error: result.error });
    }
    return res.json({ status: true, data: { order: result.order } });
  });

  // Manually complete an LL Exam order & optionally upload a completion screenshot (JPG/PNG magic-byte verified).
  router.post('/orders/:id/manual-complete', auth.requireCsrf, (req, res) => {
    const orderId = parsePositiveIntId(req.params.id);
    if (!orderId) return res.status(400).json({ status: false, code: 400, error: 'Invalid order ID.' });
    const result = orderService.completeOrderManually({
      orderId,
      actorUserId: req.user.id,
      message: req.body?.message,
      screenshotDataUri: req.body?.screenshot || req.body?.file || null,
      ip: auth.getClientIp(req),
    });
    if (!result.ok) {
      return res.status(result.code || 400).json({ status: false, code: result.code || 400, error: result.error });
    }
    return res.json({ status: true, data: { order: result.order } });
  });

  // Manually reject an LL Exam order and atomically auto-refund the user's wallet if verified & unrefunded.
  router.post('/orders/:id/manual-reject', auth.requireCsrf, (req, res) => {
    const orderId = parsePositiveIntId(req.params.id);
    if (!orderId) return res.status(400).json({ status: false, code: 400, error: 'Invalid order ID.' });
    const result = orderService.rejectOrderManually({
      orderId,
      actorUserId: req.user.id,
      reason: req.body?.reason,
      screenshotDataUri: req.body?.screenshot || req.body?.file || null,
      ip: auth.getClientIp(req),
    });
    if (!result.ok) {
      return res.status(result.code || 400).json({ status: false, code: result.code || 400, error: result.error });
    }
    return res.json({ status: true, data: result });
  });

  // Mark customer refund completed for a rejected or failed-submit VERIFIED order.
  router.post('/orders/:id/mark-refunded', auth.requireCsrf, (req, res) => {
    const orderId = parsePositiveIntId(req.params.id);
    if (!orderId) return res.status(400).json({ status: false, code: 400, error: 'Invalid order ID.' });
    const result = runInTransaction(db, () => {
      const order = db.prepare('SELECT * FROM orders WHERE id = ? LIMIT 1').get(orderId);
      if (!order) return { ok: false, code: 404, error: 'Order not found.' };
      if (order.user_refunded) return { ok: false, code: 409, error: 'Order is already marked refunded.' };
      if (order.payment_status !== 'VERIFIED') {
        return { ok: false, code: 409, error: 'Only verified paid orders can be refunded.' };
      }
      if (order.order_status !== 'REJECTED' && order.order_status !== 'SUBMISSION_FAILED') {
        return {
          ok: false,
          code: 409,
          error: 'Only REJECTED or SUBMISSION_FAILED orders can be refunded.',
        };
      }
      const now = new Date().toISOString();
      const updated = db.prepare(
        `UPDATE orders SET user_refunded = 1, payment_status = 'REFUNDED', updated_at = ?
         WHERE id = ? AND user_refunded = 0 AND payment_status = 'VERIFIED'`
      ).run(now, order.id);
      if (updated.changes !== 1) {
        return { ok: false, code: 409, error: 'Order refund state already changed.' };
      }

      let creditedWalletBalance = null;
      const shouldCreditWallet = order.payment_method === 'wallet' || req.body?.credit_wallet === true;
      if (shouldCreditWallet && walletService) {
        creditedWalletBalance = walletService.creditRefund({
          userId: order.user_id,
          amountInr: order.price_charged_inr,
          refType: 'order',
          refCode: order.order_code,
          note: `Refund for rejected order ${order.order_code}`,
        });
      }

      logAudit(db, {
        actorUserId: req.user.id,
        action: 'admin.order_marked_refunded',
        entityType: 'order',
        entityId: order.order_code,
        ip: auth.getClientIp(req),
        metadata: { creditedWallet: shouldCreditWallet },
      });
      return { ok: true, creditedWalletBalance, refundedInr: shouldCreditWallet ? Number(order.price_charged_inr || 0) : 0 };
    });
    if (!result.ok) {
      return res.status(result.code || 400).json({ status: false, code: result.code || 400, error: result.error });
    }
    return res.json({
      status: true,
      data: {
        refunded: true,
        refunded_inr: Math.round(Number(result.refundedInr || 0) * 100) / 100,
        wallet_balance_inr: result.creditedWalletBalance,
      },
    });
  });

  // ---- Wallet Top-up Verification Queue ----
  router.get('/wallet-topups', (_req, res) => {
    const rows = db
      .prepare(
        `SELECT t.*, u.name AS user_name, u.email AS user_email, u.phone AS user_phone
         FROM wallet_topups t JOIN users u ON u.id = t.user_id
         ORDER BY CASE WHEN t.payment_status = 'SUBMITTED' THEN 0 ELSE 1 END, t.created_at DESC
         LIMIT 200`
      )
      .all();
    res.json({
      status: true,
      data: {
        topups: rows.map((r) => walletService.formatTopup(r, { includeAdminFields: true })),
      },
    });
  });

  router.post('/wallet-topups/:id/approve', auth.requireCsrf, (req, res) => {
    const topupId = parsePositiveIntId(req.params.id);
    if (!topupId) return res.status(400).json({ status: false, code: 400, error: 'Invalid top-up ID.' });
    const result = walletService.approveTopup({
      topupId,
      actorUserId: req.user.id,
      ip: auth.getClientIp(req),
    });
    if (!result.ok) {
      return res.status(result.code || 400).json({ status: false, code: result.code || 400, error: result.error });
    }
    return res.json({ status: true, data: { topup: result.topup, new_balance_inr: result.new_balance_inr } });
  });

  router.post('/wallet-topups/:id/reject', auth.requireCsrf, (req, res) => {
    const topupId = parsePositiveIntId(req.params.id);
    if (!topupId) return res.status(400).json({ status: false, code: 400, error: 'Invalid top-up ID.' });
    const result = walletService.rejectTopup({
      topupId,
      actorUserId: req.user.id,
      reason: req.body?.reason,
      ip: auth.getClientIp(req),
    });
    if (!result.ok) {
      return res.status(result.code || 400).json({ status: false, code: result.code || 400, error: result.error });
    }
    return res.json({ status: true, data: { rejected: true } });
  });

  // Sandbox-only helper to simulate upstream order progress.
  router.post('/orders/:id/simulate-status', auth.requireCsrf, async (req, res) => {
    if (!primeApi.isMock) {
      return res.status(400).json({ status: false, code: 400, error: 'Simulation is disabled in Live API mode.' });
    }
    const orderId = parsePositiveIntId(req.params.id);
    if (!orderId) return res.status(400).json({ status: false, code: 400, error: 'Invalid order ID.' });
    const order = db.prepare('SELECT * FROM orders WHERE id = ? LIMIT 1').get(orderId);
    if (!order || !order.primeapi_order_id) {
      return res.status(404).json({ status: false, code: 404, error: 'Submitted sandbox order not found.' });
    }
    const targetStatus = String(req.body?.status || '').toUpperCase();
    const sim = primeApi.simulateMockOrderStatus(order.primeapi_order_id, targetStatus, req.body?.remark);
    if (!sim.ok) {
      return res.status(400).json({ status: false, code: 400, error: sim.error });
    }
    const refreshed = await orderService.refreshOrderStatus(order.id, { force: true });
    logAudit(db, {
      actorUserId: req.user.id,
      action: 'admin.sandbox_simulated_status',
      entityType: 'order',
      entityId: order.order_code,
      ip: auth.getClientIp(req),
      metadata: { targetStatus },
    });
    return res.json({ status: true, data: { order: refreshed.order } });
  });

  // ---- Password Reset Requests Queue ----
  router.get('/password-resets', (_req, res) => {
    const rows = db
      .prepare(
        `SELECT r.*, o.order_code, u.name AS user_name, u.email AS user_email
         FROM password_reset_orders r
         JOIN orders o ON o.id = r.order_id
         JOIN users u ON u.id = r.user_id
         ORDER BY r.created_at DESC LIMIT 200`
      )
      .all();
    res.json({
      status: true,
      data: {
        password_resets: rows.map((r) => orderService.formatResetForClient(r, { includeAdminFields: true })),
      },
    });
  });

  router.post('/password-resets/:id/approve', auth.requireCsrf, async (req, res) => {
    const resetId = parsePositiveIntId(req.params.id);
    if (!resetId) return res.status(400).json({ status: false, code: 400, error: 'Invalid reset ID.' });
    const result = await orderService.approveAndSendPasswordReset(resetId, {
      actorUserId: req.user.id,
      ip: auth.getClientIp(req),
      allowRetry: req.body?.retry === true,
    });
    if (!result.ok) {
      return res.status(result.code || 400).json({ status: false, code: result.code || 400, error: result.error });
    }
    return res.json({ status: true, data: { reset: result.reset } });
  });

  router.post('/password-resets/:id/reject', auth.requireCsrf, (req, res) => {
    const resetId = parsePositiveIntId(req.params.id);
    if (!resetId) return res.status(400).json({ status: false, code: 400, error: 'Invalid reset ID.' });
    const result = orderService.rejectPasswordResetPayment({
      resetId,
      actorUserId: req.user.id,
      reason: req.body?.reason,
      ip: auth.getClientIp(req),
    });
    if (!result.ok) {
      return res.status(result.code || 400).json({ status: false, code: result.code || 400, error: result.error });
    }
    return res.json({ status: true, data: { rejected: true } });
  });

  // ---- Pricing & UPI Payment Settings ----
  router.get('/settings', (_req, res) => {
    res.json({
      status: true,
      data: {
        settings: getSettings(db),
        primeapi_mode: primeApi.mode,
        primeapi_key_configured: Boolean(config.primeapiApiKey),
      },
    });
  });

  router.patch('/settings', auth.requireCsrf, (req, res) => {
    const parsed = validateSettingsInput(req.body || {});
    if (!parsed.ok) {
      return res.status(422).json({ status: false, code: 422, field: parsed.field, error: parsed.error });
    }
    if (Object.keys(parsed.value).length === 0) {
      return res.status(400).json({ status: false, code: 400, error: 'No valid settings supplied.' });
    }
    const updated = updateSettings(db, parsed.value);
    // Keep LL Exam Pass / Password Reset catalog overrides synced with global settings
    // without disturbing upstream_available or manual admin_disabled state.
    if (parsed.value.ll_exam_price_inr !== undefined && catalogService) {
      const cur = catalogService.resolveServicePricing('ll-exam-pass');
      updateServiceOverride(db, 'll-exam-pass', {
        retail_price_inr: parsed.value.ll_exam_price_inr,
        admin_disabled: cur ? cur.adminDisabled : false,
      });
    }
    if (parsed.value.password_reset_price_inr !== undefined && catalogService) {
      const cur = catalogService.resolveServicePricing('ll-exam-pass-password-reset');
      updateServiceOverride(db, 'll-exam-pass-password-reset', {
        retail_price_inr: parsed.value.password_reset_price_inr,
        admin_disabled: cur ? cur.adminDisabled : false,
      });
    }
    logAudit(db, {
      actorUserId: req.user.id,
      action: 'admin.settings_updated',
      entityType: 'settings',
      ip: auth.getClientIp(req),
      metadata: parsed.value,
    });
    return res.json({ status: true, data: { settings: updated } });
  });

  // ---- Users Management ----
  function safeUnlinkWithin(dir, filename) {
    if (!dir || !filename || typeof filename !== 'string') return false;
    if (path.basename(filename) !== filename || filename.includes('..') || filename.includes('\0')) return false;
    const baseDir = path.resolve(dir);
    const fullPath = path.resolve(baseDir, filename);
    if (!fullPath.startsWith(baseDir + path.sep)) return false;
    try {
      const st = fs.lstatSync(fullPath);
      if (st.isSymbolicLink() || !st.isFile()) return false;
      fs.unlinkSync(fullPath);
      return true;
    } catch {
      return false;
    }
  }

  router.get('/users', (_req, res) => {
    const rows = db
      .prepare(
        `SELECT u.id, u.name, u.email, u.phone, u.role, u.wallet_balance_inr, u.is_active, u.created_at,
                (SELECT COUNT(*) FROM orders o WHERE o.user_id = u.id) AS order_count,
                (SELECT COUNT(*) FROM service_orders so WHERE so.user_id = u.id) AS service_order_count,
                (SELECT COUNT(*) FROM wallet_topups wt WHERE wt.user_id = u.id) AS topup_count,
                (SELECT COUNT(*) FROM wallet_transactions wx WHERE wx.user_id = u.id) AS wallet_tx_count
         FROM users u ORDER BY u.created_at DESC LIMIT 200`
      )
      .all();
    const counts = countUserServicePrices(db);
    res.json({
      status: true,
      data: {
        users: rows.map((u) => ({ ...u, custom_price_count: counts.get(Number(u.id)) || 0 })),
      },
    });
  });

  router.delete('/users/:id', auth.requireCsrf, async (req, res) => {
    const targetId = parsePositiveIntId(req.params.id);
    if (!targetId) return res.status(400).json({ status: false, code: 400, error: 'Invalid user ID.' });
    if (targetId === req.user.id) {
      return res.status(400).json({ status: false, code: 400, error: 'You cannot delete your own admin account.' });
    }

    const target = db
      .prepare('SELECT id, name, email, role, wallet_balance_inr FROM users WHERE id = ? LIMIT 1')
      .get(targetId);
    if (!target) {
      return res.status(404).json({ status: false, code: 404, error: 'User not found.' });
    }
    if (target.role === 'admin') {
      return res.status(403).json({ status: false, code: 403, error: 'Admin accounts cannot be deleted from this panel.' });
    }

    const confirmEmail = String(req.body?.confirm_email || '').trim().toLowerCase();
    if (!confirmEmail || confirmEmail !== String(target.email || '').trim().toLowerCase()) {
      return res.status(422).json({
        status: false,
        code: 422,
        error: 'Confirmation email does not match this user account.',
      });
    }

    // Propagate deletion to durable Postgres store FIRST so a transient DB error fails closed
    // instead of letting the user resurrect on the next server restart.
    const deleteDurableUser =
      typeof req.app?.locals?.deleteDurableUser === 'function' ? req.app.locals.deleteDurableUser : null;
    if (deleteDurableUser) {
      try {
        await deleteDurableUser(targetId);
      } catch (err) {
        if (config.nodeEnv !== 'test') {
          console.error('[admin] Durable user delete failed:', String(err?.message || err).slice(0, 140));
        }
        return res.status(503).json({
          status: false,
          code: 503,
          error: 'Could not delete user from persistent database. Please try again.',
        });
      }
    }

    const serviceFilesDir = path.join(config.dataDir, 'service_files');
    const filesToUnlink = [];
    let deletedCounts = null;

    const txResult = runInTransaction(db, () => {
      const fresh = db
        .prepare('SELECT id, email, role, wallet_balance_inr FROM users WHERE id = ? LIMIT 1')
        .get(targetId);
      if (!fresh) return { ok: false, code: 404, error: 'User not found.' };
      if (fresh.role === 'admin') {
        return { ok: false, code: 403, error: 'Admin accounts cannot be deleted from this panel.' };
      }

      const llRows = db.prepare('SELECT photo_path, screenshot_path FROM orders WHERE user_id = ?').all(targetId);
      for (const r of llRows) {
        if (r.photo_path) filesToUnlink.push({ dir: config.uploadsDir, name: r.photo_path });
        if (r.screenshot_path) filesToUnlink.push({ dir: config.screenshotsDir, name: r.screenshot_path });
      }
      const svcRows = db.prepare('SELECT file_path, response_json FROM service_orders WHERE user_id = ?').all(targetId);
      for (const r of svcRows) {
        if (r.file_path) filesToUnlink.push({ dir: serviceFilesDir, name: r.file_path });
        if (r.response_json) {
          try {
            const parsed = JSON.parse(r.response_json);
            if (parsed && typeof parsed.preview_file_path === 'string' && parsed.preview_file_path) {
              filesToUnlink.push({ dir: serviceFilesDir, name: parsed.preview_file_path });
            }
          } catch {
            // Ignore malformed response_json summary.
          }
        }
      }

      const sessionsDeleted = Number(db.prepare('DELETE FROM sessions WHERE user_id = ?').run(targetId).changes || 0);
      db.prepare('DELETE FROM qr_login_challenges WHERE approved_user_id = ?').run(targetId);
      db.prepare('DELETE FROM password_reset_tokens WHERE user_id = ?').run(targetId);
      const customPricesDeleted = Number(
        db.prepare('DELETE FROM user_service_prices WHERE user_id = ?').run(targetId).changes || 0
      );
      const resetsDeleted = Number(
        db.prepare('DELETE FROM password_reset_orders WHERE user_id = ?').run(targetId).changes || 0
      );
      const svcOrdersDeleted = Number(
        db.prepare('DELETE FROM service_orders WHERE user_id = ?').run(targetId).changes || 0
      );
      const ordersDeleted = Number(db.prepare('DELETE FROM orders WHERE user_id = ?').run(targetId).changes || 0);
      const walletTxDeleted = Number(
        db.prepare('DELETE FROM wallet_transactions WHERE user_id = ?').run(targetId).changes || 0
      );
      const topupsDeleted = Number(db.prepare('DELETE FROM wallet_topups WHERE user_id = ?').run(targetId).changes || 0);
      const usersDeleted = Number(
        db.prepare("DELETE FROM users WHERE id = ? AND role != 'admin'").run(targetId).changes || 0
      );
      if (usersDeleted !== 1) {
        return { ok: false, code: 404, error: 'User not found.' };
      }

      deletedCounts = {
        sessions: sessionsDeleted,
        custom_prices: customPricesDeleted,
        password_reset_orders: resetsDeleted,
        service_orders: svcOrdersDeleted,
        orders: ordersDeleted,
        wallet_transactions: walletTxDeleted,
        wallet_topups: topupsDeleted,
        wallet_balance_inr: Math.round(Number(fresh.wallet_balance_inr || 0) * 100) / 100,
      };
      return { ok: true };
    });

    if (!txResult.ok) {
      return res.status(txResult.code || 400).json({ status: false, code: txResult.code || 400, error: txResult.error });
    }

    invalidateUserServicePricesCache(db);

    let filesRemoved = 0;
    for (const f of filesToUnlink) {
      if (safeUnlinkWithin(f.dir, f.name)) filesRemoved += 1;
    }

    logAudit(db, {
      actorUserId: req.user.id,
      action: 'admin.user_deleted',
      entityType: 'user',
      entityId: targetId,
      ip: auth.getClientIp(req),
      metadata: {
        role: target.role,
        ...deletedCounts,
        files_removed: filesRemoved,
      },
    });

    if (telegram && telegram.enabled) {
      telegram
        .sendTelegramNotifications(
          {
            dedupeKey: `user_del:${targetId}`,
            requestType: 'admin_security',
            emoji: '🗑️',
            title: 'USER ACCOUNT DELETED',
            requestId: `USR-${targetId}`,
            customerName: `User #${targetId} (${target.role})`,
            service: 'Admin User Deletion',
            status: 'Permanently Deleted',
            details: `Orders: ${deletedCounts.orders || 0}, Services: ${deletedCounts.service_orders || 0}, Top-ups: ${deletedCounts.wallet_topups || 0}, Files: ${filesRemoved}`,
            source: 'Admin Console',
            adminUrl: `${config.baseUrl}/admin?tab=users`,
          },
          { background: true }
        )
        .catch(() => {});
    }

    return res.json({
      status: true,
      data: {
        deleted_user_id: targetId,
        deleted_counts: { ...deletedCounts, files_removed: filesRemoved },
      },
    });
  });

  router.patch('/users/:id/active', auth.requireCsrf, (req, res) => {
    const targetId = parsePositiveIntId(req.params.id);
    if (!targetId) return res.status(400).json({ status: false, code: 400, error: 'Invalid user ID.' });
    if (targetId === req.user.id) {
      return res.status(400).json({ status: false, code: 400, error: 'You cannot disable your own admin account.' });
    }
    if (typeof req.body?.is_active !== 'boolean') {
      return res.status(422).json({ status: false, code: 422, error: 'is_active must be a boolean.' });
    }
    const isActive = req.body.is_active ? 1 : 0;
    const info = db
      .prepare('UPDATE users SET is_active = ?, updated_at = ? WHERE id = ?')
      .run(isActive, new Date().toISOString(), targetId);
    if (info.changes === 0) {
      return res.status(404).json({ status: false, code: 404, error: 'User not found.' });
    }
    if (!isActive) {
      db.prepare('DELETE FROM sessions WHERE user_id = ?').run(targetId);
    }
    logAudit(db, {
      actorUserId: req.user.id,
      action: isActive ? 'admin.user_enabled' : 'admin.user_disabled',
      entityType: 'user',
      entityId: targetId,
      ip: auth.getClientIp(req),
    });
    return res.json({ status: true, data: { id: targetId, is_active: Boolean(isActive) } });
  });

  // ---- Per-User Custom Service Charge Overrides ----
  router.get('/users/:id/service-prices', (req, res) => {
    const targetId = parsePositiveIntId(req.params.id);
    if (!targetId) return res.status(400).json({ status: false, code: 400, error: 'Invalid user ID.' });
    const target = db
      .prepare('SELECT id, name, email, phone, role FROM users WHERE id = ? LIMIT 1')
      .get(targetId);
    if (!target) return res.status(404).json({ status: false, code: 404, error: 'User not found.' });
    if (!catalogService) return res.json({ status: true, data: { user: target, services: [] } });

    const userPrices = getUserServicePrices(db, targetId);
    const services = catalogService.getAdminCatalog().map((s) => {
      const hasCustom = userPrices.has(s.slug);
      const customPrice = hasCustom ? userPrices.get(s.slug) : null;
      const effectivePrice = hasCustom ? customPrice : s.retailPriceInr;
      return {
        slug: s.slug,
        name: s.name,
        categoryId: s.categoryId,
        categoryName: s.categoryName,
        responseType: s.responseType,
        wholesale_price_inr: s.wholesalePriceInr,
        global_price_inr: s.retailPriceInr,
        custom_price_inr: customPrice,
        effective_price_inr: effectivePrice,
        margin_inr: Math.round((effectivePrice - s.wholesalePriceInr) * 100) / 100,
        is_enabled: s.isEnabled,
      };
    });

    return res.json({ status: true, data: { user: target, services } });
  });

  router.put('/users/:id/service-prices/:slug', auth.requireCsrf, (req, res) => {
    const targetId = parsePositiveIntId(req.params.id);
    if (!targetId) return res.status(400).json({ status: false, code: 400, error: 'Invalid user ID.' });
    const slug = String(req.params.slug || '').trim().toLowerCase();
    const def = CATALOG_BY_SLUG.get(slug);
    if (!def) return res.status(404).json({ status: false, code: 404, error: 'Service not found in catalog.' });

    const target = db.prepare('SELECT id, email FROM users WHERE id = ? LIMIT 1').get(targetId);
    if (!target) return res.status(404).json({ status: false, code: 404, error: 'User not found.' });

    const savedAmt = parseStrictMoney(req.body?.retail_price_inr, { min: 0, max: 50000 });
    if (savedAmt === null) {
      return res.status(422).json({ status: false, code: 422, error: 'Custom price must be a valid amount between ₹0 and ₹50,000.' });
    }
    const saved = setUserServicePrice(db, targetId, slug, savedAmt, req.user.id);
    logAudit(db, {
      actorUserId: req.user.id,
      action: 'admin.user_service_price_updated',
      entityType: 'user_service_price',
      entityId: `${targetId}:${slug}`,
      ip: auth.getClientIp(req),
      metadata: { user_id: targetId, slug, retail_price_inr: saved },
    });
    logServiceAudit(db, {
      serviceSlug: slug,
      categoryId: def.categoryId,
      userId: targetId,
      event: 'ADMIN_UPDATED',
      status: 'OK',
      priceInr: saved,
      summarySafe: `Custom price ₹${saved.toFixed(2)} set for user #${targetId}`,
      ip: auth.getClientIp(req),
    });
    return res.json({
      status: true,
      data: { user_id: targetId, slug, custom_price_inr: saved, effective_price_inr: saved },
    });
  });

  router.delete('/users/:id/service-prices/:slug', auth.requireCsrf, (req, res) => {
    const targetId = parsePositiveIntId(req.params.id);
    if (!targetId) return res.status(400).json({ status: false, code: 400, error: 'Invalid user ID.' });
    const slug = String(req.params.slug || '').trim().toLowerCase();
    const def = CATALOG_BY_SLUG.get(slug);
    if (!def) return res.status(404).json({ status: false, code: 404, error: 'Service not found in catalog.' });

    const target = db.prepare('SELECT id FROM users WHERE id = ? LIMIT 1').get(targetId);
    if (!target) return res.status(404).json({ status: false, code: 404, error: 'User not found.' });

    deleteUserServicePrice(db, targetId, slug);
    logAudit(db, {
      actorUserId: req.user.id,
      action: 'admin.user_service_price_reset',
      entityType: 'user_service_price',
      entityId: `${targetId}:${slug}`,
      ip: auth.getClientIp(req),
    });
    const globalCur = catalogService ? catalogService.resolveServicePricing(slug) : null;
    return res.json({
      status: true,
      data: { user_id: targetId, slug, custom_price_inr: null, effective_price_inr: globalCur ? globalCur.retailPriceInr : def.defaultRetailPriceInr },
    });
  });

  router.delete('/users/:id/service-prices', auth.requireCsrf, (req, res) => {
    const targetId = parsePositiveIntId(req.params.id);
    if (!targetId) return res.status(400).json({ status: false, code: 400, error: 'Invalid user ID.' });
    const target = db.prepare('SELECT id FROM users WHERE id = ? LIMIT 1').get(targetId);
    if (!target) return res.status(404).json({ status: false, code: 404, error: 'User not found.' });

    const cleared = clearUserServicePrices(db, targetId);
    logAudit(db, {
      actorUserId: req.user.id,
      action: 'admin.user_service_prices_cleared',
      entityType: 'user_service_price',
      entityId: String(targetId),
      ip: auth.getClientIp(req),
      metadata: { cleared_count: cleared },
    });
    return res.json({ status: true, data: { user_id: targetId, cleared_count: cleared } });
  });

  // Admin-assisted single-use password reset link for regular users who contact support.
  router.post('/users/:id/reset-link', auth.requireCsrf, (req, res) => {
    const targetId = parsePositiveIntId(req.params.id);
    if (!targetId) return res.status(400).json({ status: false, code: 400, error: 'Invalid user ID.' });
    const target = db
      .prepare('SELECT id, name, email, role, is_active FROM users WHERE id = ? LIMIT 1')
      .get(targetId);
    if (!target) return res.status(404).json({ status: false, code: 404, error: 'User not found.' });
    if (target.role !== 'user') {
      return res.status(403).json({
        status: false,
        code: 403,
        error: 'Admin passwords cannot be reset through user reset links.',
      });
    }
    const issued = issuePasswordResetToken(db, {
      userId: target.id,
      ip: auth.getClientIp(req),
      origin: createResetOrigin(req, config),
    });
    logAudit(db, {
      actorUserId: req.user.id,
      action: 'admin.user_reset_link_created',
      entityType: 'user',
      entityId: target.id,
      ip: auth.getClientIp(req),
    });
    return res.json({
      status: true,
      data: {
        user_email: target.email,
        reset_url: issued.resetUrl,
        expires_at: issued.expiresAt,
        ttl_minutes: issued.ttlMinutes,
      },
    });
  });

  // Direct admin wallet credit/debit for a user account (atomic, immutable ADMIN_ADJUST ledger entry).
  router.post('/users/:id/wallet-adjust', auth.requireCsrf, (req, res) => {
    const targetId = parsePositiveIntId(req.params.id);
    if (!targetId) return res.status(400).json({ status: false, code: 400, error: 'Invalid user ID.' });
    const type = String(req.body?.type || '').trim().toLowerCase();
    const amount = parseStrictMoney(req.body?.amount, { min: 1, max: 100000 });
    const note = String(req.body?.note || '').trim().slice(0, 200);

    if (type !== 'credit' && type !== 'debit') {
      return res.status(422).json({ status: false, code: 422, error: 'Type must be credit or debit.' });
    }
    if (amount === null) {
      return res.status(422).json({ status: false, code: 422, error: 'Amount must be a valid number between ₹1 and ₹1,00,000 (max 2 decimals).' });
    }

    const result = runInTransaction(db, () => {
      const target = db
        .prepare('SELECT id, name, email, role, wallet_balance_inr FROM users WHERE id = ? LIMIT 1')
        .get(targetId);
      if (!target) return { ok: false, code: 404, error: 'User not found.' };

      const now = new Date().toISOString();
      const signed = type === 'credit' ? amount : -amount;
      if (type === 'debit') {
        const upd = db
          .prepare(
            'UPDATE users SET wallet_balance_inr = ROUND(wallet_balance_inr - ?, 2), updated_at = ? WHERE id = ? AND wallet_balance_inr >= ?'
          )
          .run(amount, now, targetId, amount);
        if (upd.changes !== 1) {
          return { ok: false, code: 409, error: `Insufficient balance (current ₹${Number(target.wallet_balance_inr || 0).toFixed(2)}).` };
        }
      } else {
        db.prepare(
          'UPDATE users SET wallet_balance_inr = ROUND(wallet_balance_inr + ?, 2), updated_at = ? WHERE id = ?'
        ).run(amount, now, targetId);
      }

      const newBal = Math.round(
        Number(db.prepare('SELECT wallet_balance_inr FROM users WHERE id = ?').get(targetId).wallet_balance_inr || 0) * 100
      ) / 100;
      const reasonText = note || (type === 'credit' ? 'Admin wallet top-up' : 'Admin wallet deduction');
      db.prepare(
        `INSERT INTO wallet_transactions (user_id, type, amount_inr, balance_after_inr, ref_type, ref_code, note, created_at)
         VALUES (?, 'ADMIN_ADJUST', ?, ?, 'admin_adjust', ?, ?, ?)`
      ).run(targetId, signed, newBal, `ADM${req.user.id}`, reasonText, now);

      logAudit(db, {
        actorUserId: req.user.id,
        action: 'admin.user_wallet_adjusted',
        entityType: 'user',
        entityId: targetId,
        ip: auth.getClientIp(req),
        metadata: { type, amount_inr: amount, balance_after_inr: newBal, note: reasonText },
      });

      return { ok: true, id: targetId, balance_inr: newBal, type, amount_inr: amount };
    });

    if (!result.ok) {
      return res.status(result.code || 400).json({ status: false, code: result.code || 400, error: result.error });
    }
    if (telegram && telegram.enabled) {
      telegram
        .sendTelegramNotifications(
          {
            dedupeKey: `wallet_adj:${targetId}:${Date.now()}`,
            requestType: 'wallet_adjust',
            emoji: '💼',
            title: result.type === 'credit' ? 'ADMIN WALLET CREDIT' : 'ADMIN WALLET DEBIT',
            requestId: `ADJ-${targetId}`,
            customerName: `User #${targetId}`,
            service: 'Manual Wallet Adjustment',
            status: result.type === 'credit' ? 'Credited' : 'Debited',
            amountInr: result.amount_inr,
            details: `New balance: ₹${Number(result.balance_inr || 0).toFixed(2)}`,
            source: 'Admin Console',
            adminUrl: `${config.baseUrl}/admin?tab=users`,
          },
          { background: true }
        )
        .catch(() => {});
    }
    return res.json({ status: true, data: result });
  });

  // Sandbox-only mock PrimeAPI upstream wallet top-up (strictly blocked in live mode).
  router.post('/primeapi/sandbox-topup', auth.requireCsrf, (req, res) => {
    if (primeApi.mode !== 'mock') {
      return res.status(403).json({
        status: false,
        code: 403,
        error: 'Live PrimeAPI balance must be topped up on primeapi.site/public/client/add_money.',
      });
    }
    const amount = parseStrictMoney(req.body?.amount, { min: 1, max: 100000 });
    if (amount === null) {
      return res.status(422).json({ status: false, code: 422, error: 'Amount must be a valid number between ₹1 and ₹1,00,000 (max 2 decimals).' });
    }
    const now = new Date().toISOString();
    db.prepare(
      'UPDATE mock_primeapi_wallet SET balance_inr = ROUND(balance_inr + ?, 2), updated_at = ? WHERE id = 1'
    ).run(amount, now);
    const row = db.prepare('SELECT balance_inr FROM mock_primeapi_wallet WHERE id = 1').get();
    const newBal = row ? Math.round(Number(row.balance_inr) * 100) / 100 : amount;
    logAudit(db, {
      actorUserId: req.user.id,
      action: 'admin.primeapi_sandbox_topup',
      entityType: 'primeapi_wallet',
      ip: auth.getClientIp(req),
      metadata: { amount_inr: amount, balance_after_inr: newBal },
    });
    return res.json({ status: true, data: { balance_inr: newBal, added_inr: amount } });
  });

  // ---- Full Service Catalog Management (85 Services) & Daily Sync ----
  router.get('/services', (_req, res) => {
    if (!catalogService) return res.json({ status: true, data: { services: [], last_sync: null } });
    res.json({
      status: true,
      data: {
        services: catalogService.getAdminCatalog(),
        last_sync: catalogSync ? catalogSync.getLastSync() : null,
        sync_schedule: {
          enabled: Boolean(config.enableCatalogSync),
          hour_ist: config.catalogSyncHourIst,
          interval_ms: config.catalogSyncIntervalMs,
        },
      },
    });
  });

  router.post('/services/sync', auth.requireCsrf, syncRateLimit, async (req, res) => {
    if (!catalogSync) {
      return res.status(503).json({ status: false, code: 503, error: 'Catalog sync service unavailable.' });
    }
    const result = await catalogSync.syncCatalog({
      actorUserId: req.user.id,
      reason: 'manual',
      ip: auth.getClientIp(req),
    });
    if (!result.ok) {
      return res.status(502).json({
        status: false,
        code: 502,
        error: result.error,
        data: { last_sync: result.log || catalogSync.getLastSync() },
      });
    }
    return res.json({
      status: true,
      data: {
        sync: result.log,
        changes_count: result.totalChanges,
        last_sync: catalogSync.getLastSync(),
        services: catalogService ? catalogService.getAdminCatalog() : [],
      },
    });
  });

  router.get('/services/sync-logs', (req, res) => {
    if (!catalogSync) return res.json({ status: true, data: { logs: [], last_sync: null } });
    const limit = Number.parseInt(String(req.query.limit || '30'), 10);
    return res.json({
      status: true,
      data: {
        logs: catalogSync.getSyncLogs(limit),
        last_sync: catalogSync.getLastSync(),
      },
    });
  });

  router.patch('/services/:slug', auth.requireCsrf, (req, res) => {
    const slug = String(req.params.slug || '').trim().toLowerCase();
    const def = CATALOG_BY_SLUG.get(slug);
    if (!def) {
      return res.status(404).json({ status: false, code: 404, error: 'Service not found in catalog.' });
    }
    const cur = catalogService.resolveServicePricing(slug);
    let nextPrice = cur.retailPriceInr;
    if (req.body?.retail_price_inr !== undefined) {
      const parsedPrice = parseStrictMoney(req.body.retail_price_inr, { min: 0, max: 50000 });
      if (parsedPrice === null) {
        return res.status(422).json({ status: false, code: 422, error: 'Retail price must be a valid amount between ₹0 and ₹50,000.' });
      }
      nextPrice = parsedPrice;
    }
    let nextAdminDisabled = cur.adminDisabled;
    if (req.body?.is_enabled !== undefined) {
      if (typeof req.body.is_enabled !== 'boolean') {
        return res.status(422).json({ status: false, code: 422, error: 'is_enabled must be a boolean.' });
      }
      nextAdminDisabled = !req.body.is_enabled;
    }
    let nextFulfillmentMode = cur.fulfillmentMode;
    if (req.body?.fulfillment_mode !== undefined) {
      const requestedMode = String(req.body.fulfillment_mode).trim().toLowerCase();
      if (requestedMode !== 'api' && requestedMode !== 'manual') {
        return res.status(422).json({ status: false, code: 422, error: 'fulfillment_mode must be "api" or "manual".' });
      }
      if (def.customFlow === 'manual_callback' && requestedMode === 'api') {
        return res.status(422).json({ status: false, code: 422, error: 'This local desk service cannot be switched to PrimeAPI.' });
      }
      nextFulfillmentMode = requestedMode;
    }
    const saved = updateServiceOverride(db, slug, {
      retail_price_inr: nextPrice,
      admin_disabled: nextAdminDisabled,
      fulfillment_mode: nextFulfillmentMode,
    });
    if (slug === 'll-exam-pass' && req.body?.retail_price_inr !== undefined) {
      updateSettings(db, { ll_exam_price_inr: nextPrice });
    }
    if (slug === 'll-exam-pass-password-reset' && req.body?.retail_price_inr !== undefined) {
      updateSettings(db, { password_reset_price_inr: nextPrice });
    }
    logAudit(db, {
      actorUserId: req.user.id,
      action: 'admin.service_updated',
      entityType: 'service',
      entityId: slug,
      ip: auth.getClientIp(req),
      metadata: {
        retail_price_inr: nextPrice,
        admin_disabled: nextAdminDisabled,
        fulfillment_mode: saved.fulfillment_mode,
        effective_enabled: saved.is_enabled,
      },
    });
    logServiceAudit(db, {
      serviceSlug: slug,
      categoryId: def.categoryId,
      userId: req.user.id,
      event: 'ADMIN_UPDATED',
      status: 'OK',
      priceInr: nextPrice,
      summarySafe: `Admin set price ₹${nextPrice.toFixed(2)}, ${saved.fulfillment_mode.toUpperCase()}, ${nextAdminDisabled ? 'paused' : 'enabled'}`,
      ip: auth.getClientIp(req),
    });
    const warning = saved.fulfillment_mode === 'api' && !nextAdminDisabled && !saved.upstream_available
      ? 'Unpaused by admin, but PrimeAPI currently reports this service offline. Switch to Manual Desk or wait for upstream recovery.'
      : null;
    return res.json({ status: true, data: { slug, ...saved, warning } });
  });

  router.get('/manual-queue', (_req, res) => {
    const svcRows = catalogService
      ? db
          .prepare(
            `SELECT so.*, u.name AS user_name, u.email AS user_email, u.phone AS user_phone
             FROM service_orders so JOIN users u ON u.id = so.user_id
             WHERE so.status = 'PENDING'
             ORDER BY so.created_at ASC LIMIT 200`
          )
          .all()
      : [];
    const llRows = db
      .prepare(
        `SELECT o.*, u.name AS user_name, u.email AS user_email, u.phone AS user_phone
         FROM orders o JOIN users u ON u.id = o.user_id
         WHERE o.primeapi_served_by = 'MANUAL'
           AND o.order_status IN ('PENDING', 'PROCESSING')
         ORDER BY o.created_at ASC LIMIT 200`
      )
      .all();
    res.json({
      status: true,
      data: {
        orders: svcRows.map((r) => catalogService.formatServiceOrder(r, { includeAdmin: true })),
        ll_orders: llRows.map((r) => orderService.formatOrderForClient(r, { includeAdminFields: true })),
      },
    });
  });

  router.get('/service-orders/:id/kyc', (req, res) => {
    if (!catalogService) return res.status(503).json({ status: false, code: 503, error: 'Catalog unavailable.' });
    const id = parsePositiveIntId(req.params.id);
    if (!id) return res.status(400).json({ status: false, code: 400, error: 'Invalid service order ID.' });
    const result = catalogService.getAdminOrderKyc({
      orderId: id,
      actorUserId: req.user.id,
      ip: auth.getClientIp(req),
    });
    if (!result.ok) {
      return res.status(result.code || 400).json({ status: false, code: result.code || 400, error: result.error });
    }
    return res.json({ status: true, data: { kyc: result.kyc } });
  });

  router.post('/service-orders/:id/challan-quote', auth.requireCsrf, (req, res) => {
    if (!catalogService) return res.status(503).json({ status: false, code: 503, error: 'Catalog unavailable.' });
    const id = parsePositiveIntId(req.params.id);
    if (!id) return res.status(400).json({ status: false, code: 400, error: 'Invalid service order ID.' });
    const result = catalogService.quoteChallanOrder({
      orderId: id,
      actorUserId: req.user.id,
      amount: req.body?.amount,
      serviceCharge: req.body?.service_charge,
      state: req.body?.state,
      states: req.body?.states,
      message: req.body?.message,
      screenshotDataUri: req.body?.screenshot || null,
      resultFileDataUri: req.body?.file || null,
      ip: auth.getClientIp(req),
    });
    if (!result.ok) {
      return res.status(result.code || 400).json({
        status: false,
        code: result.code || 400,
        field: result.field || null,
        error: result.error,
      });
    }
    if (telegram && telegram.enabled) {
      const ord = result.order || {};
      telegram
        .sendTelegramNotifications(
          {
            dedupeKey: `challan_quote:${ord.order_code || id}:${ord.challan_total_inr ?? ord.challan_amount_inr ?? ''}`,
            requestType: 'order_outcome',
            emoji: '💰',
            title: 'CHALLAN QUOTE SENT',
            requestId: ord.order_code || `SVC-${id}`,
            customerName: ord.user_name || null,
            customerEmail: ord.user_email || null,
            service: 'Traffic / RTO Challan',
            status: 'Quote Sent (Awaiting Payment)',
            amountInr: ord.challan_total_inr ?? ord.challan_amount_inr ?? null,
            state: ord.challan_state || null,
            source: 'Admin Console',
            adminUrl: `${config.baseUrl}/admin?tab=orders`,
          },
          { background: true }
        )
        .catch(() => {});
    }
    return res.json({ status: true, data: { order: result.order } });
  });

  router.post('/service-orders/:id/complete', auth.requireCsrf, (req, res) => {
    if (!catalogService) return res.status(503).json({ status: false, code: 503, error: 'Catalog unavailable.' });
    const id = parsePositiveIntId(req.params.id);
    if (!id) return res.status(400).json({ status: false, code: 400, error: 'Invalid service order ID.' });
    const result = catalogService.completeManualServiceOrder({
      orderId: id,
      actorUserId: req.user.id,
      message: req.body?.message,
      resultFileDataUri: req.body?.file || null,
      ip: auth.getClientIp(req),
    });
    if (!result.ok) {
      return res.status(result.code || 400).json({ status: false, code: result.code || 400, error: result.error });
    }
    if (telegram && telegram.enabled) {
      const ord = result.order || {};
      telegram
        .sendTelegramNotifications(
          {
            dedupeKey: `svc_man_done:${ord.order_code || id}`,
            requestType: 'order_outcome',
            emoji: '✅',
            title: 'MANUAL SERVICE COMPLETED',
            requestId: ord.order_code || `SVC-${id}`,
            customerName: ord.user_name || null,
            customerEmail: ord.user_email || null,
            service: ord.service_name || ord.service_slug || 'Manual Service',
            status: 'Completed',
            amountInr: ord.price_charged_inr || null,
            details: String(req.body?.message || '').trim().slice(0, 180) || null,
            source: 'Admin Console',
            adminUrl: `${config.baseUrl}/admin?tab=orders`,
          },
          { background: true }
        )
        .catch(() => {});
    }
    return res.json({ status: true, data: { order: result.order } });
  });

  router.post('/service-orders/:id/reject', auth.requireCsrf, (req, res) => {
    if (!catalogService) return res.status(503).json({ status: false, code: 503, error: 'Catalog unavailable.' });
    const id = parsePositiveIntId(req.params.id);
    if (!id) return res.status(400).json({ status: false, code: 400, error: 'Invalid service order ID.' });
    const result = catalogService.rejectManualServiceOrder({
      orderId: id,
      actorUserId: req.user.id,
      reason: req.body?.reason,
      ip: auth.getClientIp(req),
    });
    if (!result.ok) {
      return res.status(result.code || 400).json({ status: false, code: result.code || 400, error: result.error });
    }
    if (telegram && telegram.enabled) {
      const ord = result.order || {};
      telegram
        .sendTelegramNotifications(
          {
            dedupeKey: `svc_man_rej:${ord.order_code || id}`,
            requestType: 'order_outcome',
            emoji: '❌',
            title: 'MANUAL SERVICE REJECTED',
            requestId: ord.order_code || `SVC-${id}`,
            customerName: ord.user_name || null,
            customerEmail: ord.user_email || null,
            service: ord.service_name || ord.service_slug || 'Manual Service',
            status: ord.refunded ? 'Rejected & Refunded' : 'Rejected',
            amountInr: result.refunded_inr || null,
            details: String(req.body?.reason || '').trim().slice(0, 180) || null,
            source: 'Admin Console',
            adminUrl: `${config.baseUrl}/admin?tab=orders`,
          },
          { background: true }
        )
        .catch(() => {});
    }
    return res.json({ status: true, data: result });
  });

  const ADMIN_SERVICE_ORDER_STATUS_MAP = Object.freeze({
    PENDING: ['PENDING'],
    PROCESSING: ['SUBMITTING'],
    SUBMITTING: ['SUBMITTING'],
    COMPLETED: ['SUCCESS'],
    SUCCESS: ['SUCCESS'],
    REJECTED: ['FAILED', 'REFUNDED'],
    FAILED: ['FAILED'],
    REFUNDED: ['REFUNDED'],
  });

  router.get('/service-orders', (req, res) => {
    if (!catalogService) return res.json({ status: true, data: { orders: [] } });
    const q = String(req.query.q || '').trim().slice(0, 80);
    const st = String(req.query.status || '').trim().toUpperCase();

    let sql = `SELECT so.*, u.name AS user_name, u.email AS user_email, u.phone AS user_phone
               FROM service_orders so JOIN users u ON u.id = so.user_id
               WHERE 1=1`;
    const params = [];

    if (st) {
      const mapped = Object.prototype.hasOwnProperty.call(ADMIN_SERVICE_ORDER_STATUS_MAP, st)
        ? ADMIN_SERVICE_ORDER_STATUS_MAP[st]
        : null;
      if (!mapped) {
        return res.json({ status: true, data: { orders: [] } });
      }
      sql += ` AND so.status IN (${mapped.map(() => '?').join(', ')})`;
      params.push(...mapped);
    }
    if (q) {
      const escaped = q.replace(/[\\%_]/g, '\\$&');
      const like = `%${escaped}%`;
      sql +=
        " AND (so.order_code LIKE ? ESCAPE '\\' OR so.service_slug LIKE ? ESCAPE '\\' OR so.request_summary LIKE ? ESCAPE '\\' OR so.primeapi_ref_id LIKE ? ESCAPE '\\' OR u.name LIKE ? ESCAPE '\\' OR u.email LIKE ? ESCAPE '\\' OR u.phone LIKE ? ESCAPE '\\')";
      params.push(like, like, like, like, like, like, like);
    }
    sql += ' ORDER BY so.created_at DESC LIMIT 300';

    const rows = !st && !q
      ? prepareCached(
          db,
          `SELECT so.*, u.name AS user_name, u.email AS user_email, u.phone AS user_phone
           FROM service_orders so JOIN users u ON u.id = so.user_id
           ORDER BY so.created_at DESC LIMIT 300`
        ).all()
      : db.prepare(sql).all(...params);
    res.json({
      status: true,
      data: { orders: rows.map((r) => catalogService.formatServiceOrder(r, { includeAdmin: true })) },
    });
  });

  router.get('/service-audit', (req, res) => {
    const slug = String(req.query.slug || '').trim().toLowerCase();
    const event = String(req.query.event || '').trim().toUpperCase();
    const status = String(req.query.status || '').trim().toUpperCase();
    const q = String(req.query.q || '').trim();
    const limit = Number.parseInt(String(req.query.limit || '150'), 10);
    const logs = queryServiceAudit(db, { slug, event, status, q, limit, includeUser: true });
    const summary = getServiceAuditSummary(db, { slug });
    return res.json({ status: true, data: { logs, summary } });
  });

  // Download manual LL Exam orders spreadsheet (CSV, admin-only, formula-injection sanitized, no plaintext passwords).
  router.get('/exports/manual-ll-orders.csv', (req, res) => {
    const csvBuffer = orderService.readManualLlCsv();
    logAudit(db, {
      actorUserId: req.user.id,
      action: 'admin.export_manual_ll_csv',
      entityType: 'export',
      entityId: 'manual-ll-exam-orders.csv',
      ip: auth.getClientIp(req),
      metadata: { bytes: csvBuffer.length },
    });
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="manual-ll-exam-orders.csv"');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    return res.send(csvBuffer);
  });

  const tgTestRateLimit = createRateLimiter({
    windowMs: 60 * 1000,
    max: 5,
    keyFn: (req) => `admtgtest:${req.user?.id || req.ip}`,
    skipFn: skipInTest,
    message: 'Telegram test limit reached. Please wait a minute.',
  });

  // ---- Telegram Dual-Admin Notification Status & Manual Retry ----
  router.get('/telegram/status', (req, res) => {
    if (!telegram) {
      return res.json({
        status: true,
        data: {
          enabled: false,
          configured: false,
          config_issue: null,
          admin_count: 0,
          admins_masked: [],
          counts: { sent: 0, failed: 0, retrying: 0, pending: 0 },
          last_attempt_at: null,
          logs: [],
        },
      });
    }
    const statusFilter = String(req.query.status || '').trim().toUpperCase();
    const limit = Number.parseInt(String(req.query.limit || '50'), 10);
    return res.json({
      status: true,
      data: telegram.getAdminStatus({ limit, status: statusFilter }),
    });
  });

  router.post('/telegram/retry/:id', auth.requireCsrf, async (req, res) => {
    const id = parsePositiveIntId(req.params.id);
    if (!id) return res.status(400).json({ status: false, code: 400, error: 'Invalid notification ID.' });
    if (!telegram) return res.status(503).json({ status: false, code: 503, error: 'Telegram service unavailable.' });
    const out = await telegram.retryNotification(id);
    if (!out.ok) {
      return res.status(out.code || 500).json({ status: false, code: out.code || 500, error: out.error });
    }
    logAudit(db, {
      actorUserId: req.user.id,
      action: 'admin.telegram_retry',
      entityType: 'telegram_notification',
      entityId: String(id),
      ip: auth.getClientIp(req),
      metadata: { status: out.result?.status || null },
    });
    return res.json({ status: true, data: out.result });
  });

  router.post('/telegram/test', auth.requireCsrf, tgTestRateLimit, async (req, res) => {
    if (!telegram) return res.status(503).json({ status: false, code: 503, error: 'Telegram service unavailable.' });
    const out = await telegram.sendTestNotifications();
    if (!out.ok) {
      return res.status(out.code || 503).json({ status: false, code: out.code || 503, error: out.error });
    }
    logAudit(db, {
      actorUserId: req.user.id,
      action: 'admin.telegram_test',
      entityType: 'telegram',
      entityId: 'dual-admin-test',
      ip: auth.getClientIp(req),
      metadata: { sent: out.sent, failed: out.failed },
    });
    return res.json({ status: true, data: out });
  });

  // ---- Security Audit Logs ----
  router.get('/audit-logs', (_req, res) => {
    const rows = db
      .prepare(
        `SELECT a.id, a.action, a.entity_type, a.entity_id, a.ip_address, a.metadata_json, a.created_at,
                u.email AS actor_email
         FROM audit_logs a LEFT JOIN users u ON u.id = a.actor_user_id
         ORDER BY a.id DESC LIMIT 150`
      )
      .all();
    res.json({ status: true, data: { logs: rows } });
  });

  // Pre-login Quick Checks (Challan & Insurance leads submitted without login).
  router.get('/quick-checks', (req, res) => {
    if (!quickChecks) return res.json({ status: true, data: { requests: [], pending_count: 0 } });
    const status = String(req.query.status || '').trim().toUpperCase();
    const requests = quickChecks.listForAdmin({ status, limit: req.query.limit || 100 });
    return res.json({
      status: true,
      data: { requests, pending_count: quickChecks.countPending() },
    });
  });

  router.get('/quick-checks/:id/rc', async (req, res) => {
    if (!quickChecks) return res.status(404).json({ status: false, code: 404, error: 'Not available.' });
    const id = parsePositiveIntId(req.params.id);
    if (!id) return res.status(400).json({ status: false, code: 400, error: 'Invalid quick check ID.' });
    const fileInfo = quickChecks.resolveRcFile(id);
    if (!fileInfo.ok) {
      return res.status(fileInfo.code || 404).json({ status: false, code: fileInfo.code || 404, error: fileInfo.error });
    }
    let buf;
    try {
      buf = await fs.promises.readFile(fileInfo.safePath);
    } catch {
      return res.status(404).json({ status: false, code: 404, error: 'RC file missing or expired.' });
    }
    const SAFE_INLINE = new Set(['application/pdf', 'image/jpeg', 'image/png']);
    const isSafe = SAFE_INLINE.has(fileInfo.mimeType);
    const safeName = sanitizeDownloadFilename(`${fileInfo.requestCode}-rc${fileInfo.ext}`, 'rc-document.bin');
    const disp = !isSafe || req.query.download === '1' ? 'attachment' : 'inline';
    res.setHeader('Content-Type', isSafe ? fileInfo.mimeType : 'application/octet-stream');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Vary', 'Cookie');
    res.setHeader(
      'Content-Security-Policy',
      disp === 'attachment'
        ? "default-src 'none'; sandbox"
        : fileInfo.mimeType === 'application/pdf'
          ? "default-src 'none'; object-src 'self'; frame-ancestors 'none'"
          : "default-src 'none'; img-src 'self'"
    );
    res.setHeader('Content-Disposition', `${disp}; filename="${safeName}"`);
    return res.send(buf);
  });

  router.patch('/quick-checks/:id', auth.requireCsrf, (req, res) => {
    if (!quickChecks) return res.status(503).json({ status: false, code: 503, error: 'Quick checks unavailable.' });
    const id = parsePositiveIntId(req.params.id);
    if (!id) return res.status(400).json({ status: false, code: 400, error: 'Invalid quick check ID.' });
    const updated = quickChecks.updateStatus({
      id,
      status: req.body?.status,
      adminNote: req.body?.admin_note,
      actorUserId: req.user.id,
      ip: auth.getClientIp(req),
    });
    if (!updated.ok) {
      return res.status(updated.code || 422).json({ status: false, code: updated.code || 422, error: updated.error });
    }
    return res.json({ status: true, data: { request: updated.request } });
  });

  return router;
}

module.exports = { createAdminRouter };
