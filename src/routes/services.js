'use strict';

const fs = require('node:fs');
const express = require('express');
const { createRateLimiter } = require('../middleware/rateLimit');
const { parsePositiveIntId } = require('../middleware/security');
const { negotiateEncoding } = require('../middleware/compress');
const { prepareCached } = require('../db');
const { logServiceAudit, queryServiceAudit, getServiceAuditSummary } = require('../services/serviceAudit');

function createServicesRouter({ db, config, auth, catalogService }) {
  const router = express.Router();

  const skipInTest = () => config?.nodeEnv === 'test' && !config?.enableRateLimitInTest;

  const execLimit = createRateLimiter({
    windowMs: 60 * 1000,
    max: config?.rateLimits?.writeMax ?? 20,
    keyFn: (req) => `svc:${req.user?.id || req.ip}`,
    skipFn: skipInTest,
    message: 'Too many service requests. Please wait a minute.',
  });

  const downloadLimit = createRateLimiter({
    windowMs: 60 * 1000,
    max: config?.rateLimits?.downloadMax ?? 30,
    keyFn: (req) => `svcdl:${req.user?.id || req.ip}`,
    skipFn: skipInTest,
    message: 'Too many file downloads. Please wait a minute.',
  });

  // Public catalog of all 23 main categories and 86 sub-services (retail prices only, zero secrets).
  // Serves pre-serialized + pre-compressed (br/gzip) buffers invalidated automatically on price/override changes.
  router.get('/catalog', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const userId = req.user ? req.user.id : null;
    const enc = negotiateEncoding(req.headers['accept-encoding']);
    const payload = catalogService.getPublicCatalogResponse(userId, enc);
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    if (payload.contentEncoding) {
      res.setHeader('Content-Encoding', payload.contentEncoding);
      res.setHeader('Vary', 'Accept-Encoding');
    }
    res.setHeader('Content-Length', String(payload.buffer.length));
    return res.end(payload.buffer);
  });

  // Authenticated user endpoints below.
  router.use(auth.requireAuth);

  router.get('/orders', (req, res) => {
    const slug = String(req.query.slug || '').trim().toLowerCase();
    const st = String(req.query.status || '').trim().toUpperCase();
    const hasSlug = Boolean(slug && /^[a-z0-9-]+$/.test(slug));
    const EXACT_STATUS_ALLOWLIST = new Set(['SUBMITTING', 'PENDING', 'PROCESSING', 'SUCCESS', 'FAILED', 'REFUNDED']);
    if (!hasSlug && !st) {
      const rows = prepareCached(
        db,
        'SELECT * FROM service_orders WHERE user_id = ? ORDER BY created_at DESC LIMIT 100'
      ).all(req.user.id);
      return res.json({
        status: true,
        data: { orders: rows.map((r) => catalogService.formatServiceOrder(r)) },
      });
    }
    let sql = 'SELECT * FROM service_orders WHERE user_id = ?';
    const params = [req.user.id];
    if (hasSlug) {
      sql += ' AND service_slug = ?';
      params.push(slug);
    }
    if (st === 'GROUP_PENDING' || st === 'PENDING') {
      sql += st === 'GROUP_PENDING' ? " AND status IN ('SUBMITTING', 'PENDING')" : " AND status = 'PENDING'";
    } else if (st === 'GROUP_PROCESSING' || st === 'PROCESSING') {
      sql += " AND status = 'PROCESSING'";
    } else if (st === 'GROUP_APPROVED') {
      sql += " AND status = 'SUCCESS'";
    } else if (st === 'GROUP_REJECTED') {
      sql += " AND status IN ('FAILED', 'REFUNDED')";
    } else if (EXACT_STATUS_ALLOWLIST.has(st)) {
      sql += ' AND status = ?';
      params.push(st);
    }
    sql += ' ORDER BY created_at DESC LIMIT 100';
    const rows = db.prepare(sql).all(...params);
    return res.json({
      status: true,
      data: { orders: rows.map((r) => catalogService.formatServiceOrder(r)) },
    });
  });

  router.get('/orders/:id', (req, res) => {
    const id = parsePositiveIntId(req.params.id);
    if (!id) return res.status(400).json({ status: false, code: 400, error: 'Invalid service order ID.' });
    const row = prepareCached(
      db,
      "SELECT * FROM service_orders WHERE id = ? AND (user_id = ? OR ? = 'admin') LIMIT 1"
    ).get(id, req.user.id, req.user.role);
    if (!row) return res.status(404).json({ status: false, code: 404, error: 'Service order not found.' });
    return res.json({ status: true, data: { order: catalogService.formatServiceOrder(row) } });
  });

  router.post('/orders/:id/pay-challan', auth.requireCsrf, execLimit, (req, res) => {
    const id = parsePositiveIntId(req.params.id);
    if (!id) return res.status(400).json({ status: false, code: 400, error: 'Invalid service order ID.' });
    const result = catalogService.payChallanFromWallet({
      orderId: id,
      userId: req.user.id,
      ip: auth.getClientIp(req),
    });
    if (!result.ok) {
      return res.status(result.code || 400).json({
        status: false,
        code: result.code || 400,
        error: result.error,
        data: result.wallet_balance_inr !== undefined ? { wallet_balance_inr: result.wallet_balance_inr } : null,
      });
    }
    return res.json({
      status: true,
      data: { order: result.order, wallet_balance_inr: result.wallet_balance_inr },
    });
  });

  // Inline challan quote screenshot preview (strictly JPG/PNG only; owner or admin).
  // Never serves PDFs or paid-only receipts — GET /orders/:id/file stays 402-locked until paid.
  router.get('/orders/:id/challan-preview', downloadLimit, async (req, res) => {
    const id = parsePositiveIntId(req.params.id);
    if (!id) return res.status(400).json({ status: false, code: 400, error: 'Invalid service order ID.' });
    const preview = catalogService.resolveChallanPreview({
      orderId: id,
      userId: req.user.id,
      role: req.user.role,
    });
    if (!preview.ok) {
      return res.status(preview.code || 404).json({ status: false, code: preview.code || 404, error: preview.error });
    }
    let imgBuf;
    try {
      imgBuf = await fs.promises.readFile(preview.safePath);
    } catch {
      return res.status(404).json({ status: false, code: 404, error: 'Preview screenshot missing or expired.' });
    }
    const safeExt = preview.mimeType === 'image/png' ? 'png' : 'jpg';
    res.setHeader('Content-Type', preview.mimeType);
    res.setHeader('Content-Disposition', `inline; filename="proof.${safeExt}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self'");
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Vary', 'Cookie');
    return res.send(imgBuf);
  });

  router.get('/orders/:id/file', downloadLimit, async (req, res) => {
    const id = parsePositiveIntId(req.params.id);
    if (!id) return res.status(400).json({ status: false, code: 400, error: 'Invalid service order ID.' });
    const row = prepareCached(
      db,
      'SELECT user_id, order_code, service_slug, category_id, price_charged_inr, response_json, file_path, file_mime, file_ext FROM service_orders WHERE id = ? LIMIT 1'
    ).get(id);
    if (!row) return res.status(404).json({ status: false, code: 404, error: 'Service order not found.' });
    if (row.user_id !== req.user.id && req.user.role !== 'admin') {
      return res.status(403).json({ status: false, code: 403, error: 'Access denied.' });
    }
    // Strict paywall for Traffic / RTO Challan: block non-admin downloads until paid from wallet.
    if (row.service_slug === 'traffic-rto-challan' && req.user.role !== 'admin') {
      let respObj = {};
      try {
        respObj = row.response_json ? JSON.parse(row.response_json) || {} : {};
      } catch {
        respObj = {};
      }
      if (respObj.paid !== true) {
        return res.status(402).json({
          status: false,
          code: 402,
          error: 'Please pay the challan amount from your wallet first to download your challan.',
        });
      }
    }
    if (!row.file_path) {
      return res.status(404).json({ status: false, code: 404, error: 'No downloadable file for this order.' });
    }
    const safePath = catalogService.resolveSafeArtifactPath(row.file_path);
    if (!safePath) {
      return res.status(404).json({ status: false, code: 404, error: 'File expired or missing.' });
    }
    let fileBuf;
    try {
      fileBuf = await fs.promises.readFile(safePath);
    } catch {
      return res.status(404).json({ status: false, code: 404, error: 'File expired or missing.' });
    }
    logServiceAudit(db, {
      serviceSlug: row.service_slug,
      categoryId: row.category_id,
      userId: req.user.id,
      orderCode: row.order_code,
      event: 'FILE_DOWNLOADED',
      status: 'OK',
      priceInr: 0,
      summarySafe: `Downloaded ${row.order_code}${row.file_ext || '.bin'}`,
      ip: auth.getClientIp(req),
    });
    const SAFE_INLINE_MIMES = new Set(['application/pdf', 'image/jpeg', 'image/png']);
    const isSafeMime = SAFE_INLINE_MIMES.has(row.file_mime);
    res.setHeader('Content-Type', isSafeMime ? row.file_mime : 'application/octet-stream');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, max-age=300');
    const disp = !isSafeMime || req.query.download === '1' ? 'attachment' : 'inline';
    res.setHeader('Content-Disposition', `${disp}; filename="${row.order_code}${row.file_ext || '.bin'}"`);
    return res.send(fileBuf);
  });

  // Per-service application status counts strictly scoped to req.user.id.
  router.get('/:slug/status', (req, res) => {
    const slug = String(req.params.slug || '').trim().toLowerCase();
    if (!/^[a-z0-9-]{2,80}$/.test(slug)) {
      return res.status(400).json({ status: false, code: 400, error: 'Invalid service slug.' });
    }
    if (slug === 'll-exam-pass' || slug === 'll-exam-pass-manual') {
      const isManualSlug = slug === 'll-exam-pass-manual';
      const sql = isManualSlug
        ? `SELECT
             SUM(CASE WHEN order_status IN ('AWAITING_PAYMENT', 'PAYMENT_SUBMITTED', 'SUBMITTING', 'PENDING') THEN 1 ELSE 0 END) AS pending,
             SUM(CASE WHEN order_status = 'PROCESSING' THEN 1 ELSE 0 END) AS processing,
             SUM(CASE WHEN order_status = 'COMPLETED' THEN 1 ELSE 0 END) AS approved,
             SUM(CASE WHEN order_status IN ('REJECTED', 'PAYMENT_REJECTED', 'CANCELLED', 'SUBMISSION_FAILED') THEN 1 ELSE 0 END) AS rejected,
             MAX(last_status_check_at) AS last_synced_at
           FROM orders WHERE user_id = ? AND primeapi_served_by = 'MANUAL'`
        : `SELECT
             SUM(CASE WHEN order_status IN ('AWAITING_PAYMENT', 'PAYMENT_SUBMITTED', 'SUBMITTING', 'PENDING') THEN 1 ELSE 0 END) AS pending,
             SUM(CASE WHEN order_status = 'PROCESSING' THEN 1 ELSE 0 END) AS processing,
             SUM(CASE WHEN order_status = 'COMPLETED' THEN 1 ELSE 0 END) AS approved,
             SUM(CASE WHEN order_status IN ('REJECTED', 'PAYMENT_REJECTED', 'CANCELLED', 'SUBMISSION_FAILED') THEN 1 ELSE 0 END) AS rejected,
             MAX(last_status_check_at) AS last_synced_at
           FROM orders WHERE user_id = ?`;
      const row = prepareCached(db, sql).get(req.user.id);
      const pending = Number(row?.pending || 0);
      const processing = Number(row?.processing || 0);
      const approved = Number(row?.approved || 0);
      const rejected = Number(row?.rejected || 0);
      return res.json({
        status: true,
        data: {
          slug,
          pending,
          processing,
          approved,
          rejected,
          total: pending + processing + approved + rejected,
          last_synced_at: row?.last_synced_at || null,
        },
      });
    }

    const row = db
      .prepare(
        `SELECT
           SUM(CASE WHEN status IN ('SUBMITTING', 'PENDING') THEN 1 ELSE 0 END) AS pending,
           SUM(CASE WHEN status = 'PROCESSING' THEN 1 ELSE 0 END) AS processing,
           SUM(CASE WHEN status = 'SUCCESS' THEN 1 ELSE 0 END) AS approved,
           SUM(CASE WHEN status IN ('FAILED', 'REFUNDED') THEN 1 ELSE 0 END) AS rejected,
           MAX(updated_at) AS last_synced_at
         FROM service_orders WHERE user_id = ? AND service_slug = ?`
      )
      .get(req.user.id, slug);
    const pending = Number(row?.pending || 0);
    const processing = Number(row?.processing || 0);
    const approved = Number(row?.approved || 0);
    const rejected = Number(row?.rejected || 0);
    return res.json({
      status: true,
      data: {
        slug,
        pending,
        processing,
        approved,
        rejected,
        total: pending + processing + approved + rejected,
        last_synced_at: row?.last_synced_at || null,
      },
    });
  });

  // User-scoped audit history for a single service (zero cross-user leakage / IDOR-safe).
  router.get('/:slug/audit', (req, res) => {
    const slug = String(req.params.slug || '').trim().toLowerCase();
    if (!/^[a-z0-9-]{2,80}$/.test(slug)) {
      return res.status(400).json({ status: false, code: 400, error: 'Invalid service slug.' });
    }
    const logs = queryServiceAudit(db, {
      slug,
      userId: req.user.id,
      limit: 25,
      includeUser: false,
    });
    const summary = getServiceAuditSummary(db, { slug, userId: req.user.id });
    return res.json({ status: true, data: { logs, summary } });
  });

  router.post('/:slug/execute', auth.requireCsrf, execLimit, async (req, res) => {
    const slug = String(req.params.slug || '').trim().toLowerCase();
    if (!/^[a-z0-9-]{2,80}$/.test(slug)) {
      return res.status(400).json({ status: false, code: 400, error: 'Invalid service slug.' });
    }
    const result = await catalogService.executeService({
      slug,
      userId: req.user.id,
      rawParams: req.body?.params || req.body,
      ip: auth.getClientIp(req),
    });
    if (!result.ok) {
      return res.status(result.code || 400).json({
        status: false,
        code: result.code || 400,
        field: result.field || null,
        error: result.error,
        data: result.order
          ? { order: result.order, wallet_balance_inr: result.wallet_balance_inr }
          : null,
      });
    }
    return res.status(200).json({
      status: true,
      data: { order: result.order, wallet_balance_inr: result.wallet_balance_inr },
    });
  });

  return router;
}

module.exports = { createServicesRouter };
