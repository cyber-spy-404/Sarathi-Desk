'use strict';

const express = require('express');
const { validateLlOrderInput, validateUtr } = require('../validators');
const { generateQrDataUrl } = require('../qr');
const { createRateLimiter } = require('../middleware/rateLimit');
const { parsePositiveIntId, sanitizeDownloadFilename } = require('../middleware/security');
const { prepareCached } = require('../db');

function createOrdersRouter({ db, config, auth, orderService }) {
  const router = express.Router();

  const skipInTest = () => config?.nodeEnv === 'test' && !config?.enableRateLimitInTest;

  const orderWriteLimit = createRateLimiter({
    windowMs: 60 * 1000,
    max: config?.rateLimits?.writeMax ?? 20,
    keyFn: (req) => `u:${req.user?.id || req.ip}`,
    skipFn: skipInTest,
    message: 'Too many order submissions. Please wait a minute.',
  });

  const downloadLimit = createRateLimiter({
    windowMs: 60 * 1000,
    max: config?.rateLimits?.downloadMax ?? 30,
    keyFn: (req) => `dl:${req.user?.id || req.ip}`,
    skipFn: skipInTest,
    message: 'Too many download requests. Please wait a minute.',
  });

  router.use(auth.requireAuth);

  function buildUserStatusSummary(userId) {
    const llAgg = prepareCached(
      db,
      `SELECT
         SUM(CASE WHEN order_status IN ('AWAITING_PAYMENT', 'PAYMENT_SUBMITTED', 'SUBMITTING', 'PENDING') THEN 1 ELSE 0 END) AS pending,
         SUM(CASE WHEN order_status = 'PROCESSING' THEN 1 ELSE 0 END) AS processing,
         SUM(CASE WHEN order_status = 'COMPLETED' THEN 1 ELSE 0 END) AS approved,
         SUM(CASE WHEN order_status IN ('REJECTED', 'PAYMENT_REJECTED', 'CANCELLED', 'SUBMISSION_FAILED') THEN 1 ELSE 0 END) AS rejected,
         MAX(last_status_check_at) AS last_provider_sync_at
       FROM orders WHERE user_id = ?`
    ).get(userId);
    const svcAgg = prepareCached(
      db,
      `SELECT
         SUM(CASE WHEN status IN ('SUBMITTING', 'PENDING') THEN 1 ELSE 0 END) AS pending,
         SUM(CASE WHEN status = 'PROCESSING' THEN 1 ELSE 0 END) AS processing,
         SUM(CASE WHEN status = 'SUCCESS' THEN 1 ELSE 0 END) AS approved,
         SUM(CASE WHEN status IN ('FAILED', 'REFUNDED') THEN 1 ELSE 0 END) AS rejected
       FROM service_orders WHERE user_id = ?`
    ).get(userId);

    const ll = {
      pending: Number(llAgg?.pending || 0),
      processing: Number(llAgg?.processing || 0),
      approved: Number(llAgg?.approved || 0),
      rejected: Number(llAgg?.rejected || 0),
    };
    const svc = {
      pending: Number(svcAgg?.pending || 0),
      processing: Number(svcAgg?.processing || 0),
      approved: Number(svcAgg?.approved || 0),
      rejected: Number(svcAgg?.rejected || 0),
    };
    return {
      pending: ll.pending + svc.pending,
      processing: ll.processing + svc.processing,
      approved: ll.approved + svc.approved,
      rejected: ll.rejected + svc.rejected,
      total: ll.pending + ll.processing + ll.approved + ll.rejected + svc.pending + svc.processing + svc.approved + svc.rejected,
      last_provider_sync_at: llAgg?.last_provider_sync_at || null,
      breakdown: { ll_orders: ll, service_orders: svc },
    };
  }

  // Homepage live application status counts (Pending / Processing / Approved / Rejected).
  router.get('/summary', (req, res) => {
    res.json({ status: true, data: buildUserStatusSummary(req.user.id) });
  });

  // Refresh active application statuses directly from the API provider (respects 2-min cooldown).
  router.post('/sync-status', auth.requireCsrf, orderWriteLimit, async (req, res) => {
    const active = prepareCached(
      db,
      `SELECT id, order_status FROM orders
       WHERE user_id = ? AND order_status IN ('PENDING', 'PROCESSING') AND primeapi_order_id IS NOT NULL
       ORDER BY updated_at ASC LIMIT 10`
    ).all(req.user.id);

    const results = await Promise.allSettled(
      active.map((row) => orderService.refreshOrderStatus(row.id, { force: false }))
    );
    let updatedCount = 0;
    results.forEach((r, idx) => {
      if (r.status === 'fulfilled' && r.value?.ok && !r.value?.skipped) {
        if (r.value.order?.order_status !== active[idx].order_status) updatedCount += 1;
      }
    });

    return res.json({
      status: true,
      data: {
        checked_count: active.length,
        updated_count: updatedCount,
        summary: buildUserStatusSummary(req.user.id),
      },
    });
  });

  const EXACT_ORDER_STATUS_ALLOWLIST = new Set([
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

  function escapeLikePattern(str) {
    return String(str || '').replace(/[\\%_]/g, '\\$&');
  }

  // List authenticated user's orders + their password reset requests.
  router.get('/', (req, res) => {
    const q = String(req.query.q || '').trim().slice(0, 80);
    const st = String(req.query.status || '').trim().toUpperCase();

    const rows = !st && !q
      ? prepareCached(
          db,
          'SELECT * FROM orders WHERE user_id = ? ORDER BY created_at DESC LIMIT 200'
        ).all(req.user.id)
      : (() => {
          let sql = 'SELECT * FROM orders WHERE user_id = ?';
          const params = [req.user.id];
          if (st) {
            if (st === 'GROUP_PENDING') {
              sql += " AND order_status IN ('AWAITING_PAYMENT', 'PAYMENT_SUBMITTED', 'SUBMITTING', 'PENDING')";
            } else if (st === 'GROUP_PROCESSING') {
              sql += " AND order_status = 'PROCESSING'";
            } else if (st === 'GROUP_APPROVED') {
              sql += " AND order_status = 'COMPLETED'";
            } else if (st === 'GROUP_REJECTED') {
              sql += " AND order_status IN ('REJECTED', 'PAYMENT_REJECTED', 'CANCELLED', 'SUBMISSION_FAILED')";
            } else if (EXACT_ORDER_STATUS_ALLOWLIST.has(st)) {
              sql += ' AND order_status = ?';
              params.push(st);
            } else {
              return [];
            }
          }
          if (q) {
            const like = `%${escapeLikePattern(q)}%`;
            sql += " AND (order_code LIKE ? ESCAPE '\\' OR application_id LIKE ? ESCAPE '\\' OR dob LIKE ? ESCAPE '\\' OR utr LIKE ? ESCAPE '\\' OR primeapi_order_id LIKE ? ESCAPE '\\')";
            params.push(like, like, like, like, like);
          }
          sql += ' ORDER BY created_at DESC LIMIT 200';
          return db.prepare(sql).all(...params);
        })();
    const resets = prepareCached(
      db,
      `SELECT r.*, o.order_code
       FROM password_reset_orders r JOIN orders o ON o.id = r.order_id
       WHERE r.user_id = ? ORDER BY r.created_at DESC LIMIT 100`
    ).all(req.user.id);

    res.json({
      status: true,
      data: {
        orders: rows.map((r) => orderService.formatOrderForClient(r, { revealPassword: true })),
        password_resets: resets.map((r) => orderService.formatResetForClient(r)),
      },
    });
  });

  // Create a new LL Exam Pass order — always deducts price strictly from user's wallet balance.
  router.post('/', auth.requireCsrf, orderWriteLimit, async (req, res) => {
    const parsed = validateLlOrderInput(req.body);
    if (!parsed.ok) {
      return res.status(422).json({ status: false, code: 422, field: parsed.field, error: parsed.error });
    }
    const result = await orderService.createOrder({
      userId: req.user.id,
      ...parsed.value,
      ip: auth.getClientIp(req),
    });
    if (!result.ok) {
      const errData = {};
      if (result.wallet_balance_inr !== undefined) errData.wallet_balance_inr = result.wallet_balance_inr;
      if (result.order) errData.order = result.order;
      if (result.reset) errData.reset = result.reset;
      return res.status(result.code || 400).json({
        status: false,
        code: result.code || 400,
        error: result.error,
        data: Object.keys(errData).length ? errData : null,
      });
    }
    return res.status(201).json({
      status: true,
      code: 201,
      data: {
        order: result.order,
        payment: null,
        wallet_balance_inr: result.wallet_balance_inr,
        dispatch_error: result.dispatch_error || null,
      },
    });
  });

  // Get single order detail (strict ownership check).
  router.get('/:id', (req, res) => {
    const orderId = parsePositiveIntId(req.params.id);
    if (!orderId) {
      return res.status(400).json({ status: false, code: 400, error: 'Invalid order ID.' });
    }
    const row = prepareCached(
      db,
      'SELECT * FROM orders WHERE id = ? AND user_id = ? LIMIT 1'
    ).get(orderId, req.user.id);
    if (!row) return res.status(404).json({ status: false, code: 404, error: 'Order not found.' });
    return res.json({ status: true, data: { order: orderService.formatOrderForClient(row, { revealPassword: true }) } });
  });

  // Direct per-order UPI QR payments are disabled; all orders deduct from wallet balance.
  router.get('/:id/payment-qr', orderWriteLimit, (_req, res) => {
    return res.status(409).json({
      status: false,
      code: 409,
      error: 'Direct per-order UPI QR is disabled. Add money in Wallet (min ₹500) — every order is deducted from your wallet balance.',
    });
  });

  router.post('/:id/payment-utr', auth.requireCsrf, orderWriteLimit, (_req, res) => {
    return res.status(409).json({
      status: false,
      code: 409,
      error: 'Direct per-order UTR submission is disabled. Add money in Wallet (min ₹500) — every order is deducted from your wallet balance.',
    });
  });

  // Signed payment receipt QR for verified payments.
  router.get('/:id/receipt', downloadLimit, async (req, res) => {
    const orderId = parsePositiveIntId(req.params.id);
    if (!orderId) return res.status(400).json({ status: false, code: 400, error: 'Invalid order ID.' });
    const row = db
      .prepare('SELECT * FROM orders WHERE id = ? AND (user_id = ? OR ? = \'admin\') LIMIT 1')
      .get(orderId, req.user.id, req.user.role);
    if (!row) return res.status(404).json({ status: false, code: 404, error: 'Order not found.' });
    const receipt = orderService.getReceiptDetails(row);
    if (!receipt) {
      return res.status(404).json({ status: false, code: 404, error: 'Receipt not issued yet.' });
    }
    const qrDataUrl = await generateQrDataUrl(receipt.receipt_token, { width: 220 });
    return res.json({ status: true, data: { ...receipt, qr_data_url: qrDataUrl } });
  });

  // Manual status refresh (enforces 2-minute PrimeAPI cooldown + write rate limit).
  // Orders already in PROCESSING are polled automatically in the background; block manual user clicks.
  router.post('/:id/refresh-status', auth.requireCsrf, orderWriteLimit, async (req, res) => {
    const orderId = parsePositiveIntId(req.params.id);
    if (!orderId) return res.status(400).json({ status: false, code: 400, error: 'Invalid order ID.' });
    const row = db
      .prepare('SELECT id, order_status FROM orders WHERE id = ? AND user_id = ? LIMIT 1')
      .get(orderId, req.user.id);
    if (!row) return res.status(404).json({ status: false, code: 404, error: 'Order not found.' });
    if (row.order_status === 'PROCESSING') {
      return res.status(409).json({
        status: false,
        code: 409,
        error: 'This order is processing automatically in the background. Live progress updates automatically.',
      });
    }
    const result = await orderService.refreshOrderStatus(orderId, { force: false });
    if (!result.ok) {
      return res.status(result.code || 400).json({ status: false, code: result.code || 400, error: result.error });
    }
    return res.json({ status: true, data: { order: result.order, skipped: Boolean(result.skipped) } });
  });

  // Pay an unpaid order directly from the user's verified wallet balance & dispatch immediately.
  router.post('/:id/pay-wallet', auth.requireCsrf, orderWriteLimit, async (req, res) => {
    const orderId = parsePositiveIntId(req.params.id);
    if (!orderId) return res.status(400).json({ status: false, code: 400, error: 'Invalid order ID.' });
    const result = await orderService.payOrderFromWallet({
      orderId,
      userId: req.user.id,
      ip: auth.getClientIp(req),
    });
    if (!result.ok) {
      return res.status(result.code || 400).json({
        status: false,
        code: result.code || 400,
        error: result.error,
        data: result.order ? { order: result.order, wallet_balance_inr: result.wallet_balance_inr } : null,
      });
    }
    return res.json({
      status: true,
      data: { order: result.order, wallet_balance_inr: result.wallet_balance_inr },
    });
  });

  // Download or preview completion screenshot (strict ownership/admin check).
  router.get('/:id/screenshot', downloadLimit, async (req, res) => {
    const orderId = parsePositiveIntId(req.params.id);
    if (!orderId) return res.status(400).json({ status: false, code: 400, error: 'Invalid order ID.' });
    const row = db
      .prepare('SELECT id, user_id FROM orders WHERE id = ? LIMIT 1')
      .get(orderId);
    if (!row) return res.status(404).json({ status: false, code: 404, error: 'Order not found.' });
    if (row.user_id !== req.user.id && req.user.role !== 'admin') {
      return res.status(403).json({ status: false, code: 403, error: 'Access denied.' });
    }

    const result = await orderService.getOrFetchScreenshot(orderId);
    if (!result.ok) {
      return res.status(result.code || 400).json({ status: false, code: result.code || 400, error: result.error });
    }

    const SAFE_INLINE_MIMES = new Set(['application/pdf', 'image/jpeg', 'image/png']);
    const isSafeMime = SAFE_INLINE_MIMES.has(result.mimeType);
    const safeFilename = sanitizeDownloadFilename(result.filename, 'order-proof.bin');
    const disposition = !isSafeMime || req.query.download === '1' ? 'attachment' : 'inline';
    res.setHeader('Content-Type', isSafeMime ? result.mimeType : 'application/octet-stream');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Vary', 'Cookie');
    res.setHeader(
      'Content-Security-Policy',
      disposition === 'attachment'
        ? "default-src 'none'; sandbox"
        : result.mimeType === 'application/pdf'
          ? "default-src 'none'; object-src 'self'; frame-ancestors 'none'"
          : "default-src 'none'; img-src 'self'"
    );
    res.setHeader('Content-Disposition', `${disposition}; filename="${safeFilename}"`);
    return res.send(result.buffer);
  });

  // Request a Password Reset (SMS resend) — always deducts price strictly from user's wallet balance.
  router.post('/:id/password-reset', auth.requireCsrf, orderWriteLimit, async (req, res) => {
    const orderId = parsePositiveIntId(req.params.id);
    if (!orderId) return res.status(400).json({ status: false, code: 400, error: 'Invalid order ID.' });
    const result = await orderService.createPasswordResetRequest({
      orderId,
      userId: req.user.id,
      ip: auth.getClientIp(req),
    });
    if (!result.ok) {
      const errData = {};
      if (result.wallet_balance_inr !== undefined) errData.wallet_balance_inr = result.wallet_balance_inr;
      if (result.order) errData.order = result.order;
      if (result.reset) errData.reset = result.reset;
      return res.status(result.code || 400).json({
        status: false,
        code: result.code || 400,
        error: result.error,
        data: Object.keys(errData).length ? errData : null,
      });
    }
    return res.status(201).json({
      status: true,
      code: 201,
      data: {
        reset: result.reset,
        payment: null,
        wallet_balance_inr: result.wallet_balance_inr,
        dispatch_error: result.dispatch_error || null,
      },
    });
  });

  // Direct per-order UPI QR payments are disabled for password resets; wallet deduction is mandatory.
  router.get('/password-resets/:resetId/payment-qr', orderWriteLimit, (_req, res) => {
    return res.status(409).json({
      status: false,
      code: 409,
      error: 'Direct per-order UPI QR is disabled. Add money in Wallet — password resets deduct from your wallet balance.',
    });
  });

  router.post('/password-resets/:resetId/payment-utr', auth.requireCsrf, orderWriteLimit, (_req, res) => {
    return res.status(409).json({
      status: false,
      code: 409,
      error: 'Direct per-order UTR submission is disabled. Add money in Wallet — password resets deduct from your wallet balance.',
    });
  });

  return router;
}

module.exports = { createOrdersRouter };
