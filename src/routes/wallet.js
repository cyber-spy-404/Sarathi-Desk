'use strict';

const express = require('express');
const { validateUtr } = require('../validators');
const { createRateLimiter } = require('../middleware/rateLimit');
const { parsePositiveIntId } = require('../middleware/security');

function createWalletRouter({ db, config, auth, walletService }) {
  const router = express.Router();

  const skipInTest = () => config.nodeEnv === 'test' && !config.enableRateLimitInTest;
  const walletWriteLimit = createRateLimiter({
    windowMs: 60 * 1000,
    max: config.rateLimits.writeMax,
    keyFn: (req) => `w:${req.user?.id || req.ip}`,
    skipFn: skipInTest,
    message: 'Too many wallet requests. Please wait a minute.',
  });

  router.use(auth.requireAuth);

  // User wallet balance, minimum top-up (₹500), top-up history, and immutable ledger.
  router.get('/', (req, res) => {
    res.json({ status: true, data: walletService.getUserWalletSummary(req.user.id) });
  });

  // Create a new UPI QR wallet top-up (minimum enforced server-side, default ₹500).
  router.post('/topups', auth.requireCsrf, walletWriteLimit, async (req, res) => {
    const result = await walletService.createTopup({
      userId: req.user.id,
      amount: req.body?.amount,
      customerName: req.user.name,
      ip: auth.getClientIp(req),
    });
    if (!result.ok) {
      return res
        .status(result.code || 400)
        .json({ status: false, code: result.code || 400, field: result.field || null, error: result.error });
    }
    return res.status(201).json({
      status: true,
      code: 201,
      data: { topup: result.topup, payment: result.payment },
    });
  });

  // Re-open UPI QR for an unpaid or rejected top-up.
  router.get('/topups/:id/payment-qr', walletWriteLimit, async (req, res) => {
    const topupId = parsePositiveIntId(req.params.id);
    if (!topupId) return res.status(400).json({ status: false, code: 400, error: 'Invalid top-up ID.' });
    const row = db
      .prepare('SELECT * FROM wallet_topups WHERE id = ? AND user_id = ? LIMIT 1')
      .get(topupId, req.user.id);
    if (!row) return res.status(404).json({ status: false, code: 404, error: 'Wallet top-up not found.' });
    if (row.payment_status !== 'UNPAID' && row.payment_status !== 'REJECTED') {
      return res.status(409).json({
        status: false,
        code: 409,
        error: 'Payment QR is only available for unpaid top-ups.',
      });
    }
    let payment;
    try {
      payment = await walletService.buildTopupQr(row);
    } catch (err) {
      return res.status(err?.statusCode || 502).json({ status: false, code: err?.statusCode || 502, error: err?.message || 'Payment gateway unavailable.' });
    }
    return res.json({ status: true, data: { topup: walletService.formatTopup(row), payment } });
  });

  // Submit UTR for wallet top-up verification (global uniqueness checked across all tables).
  router.post('/topups/:id/utr', auth.requireCsrf, walletWriteLimit, (req, res) => {
    const topupId = parsePositiveIntId(req.params.id);
    if (!topupId) return res.status(400).json({ status: false, code: 400, error: 'Invalid top-up ID.' });
    const utrCheck = validateUtr(req.body?.utr);
    if (!utrCheck.ok) {
      return res.status(422).json({ status: false, code: 422, field: 'utr', error: utrCheck.error });
    }
    const result = walletService.submitTopupUtr({
      topupId,
      userId: req.user.id,
      utr: utrCheck.value,
      ip: auth.getClientIp(req),
    });
    if (!result.ok) {
      return res.status(result.code || 400).json({ status: false, code: result.code || 400, error: result.error });
    }
    return res.json({ status: true, data: { topup: result.topup } });
  });

  // Server-side reconciliation against PayFlow gateway (strict ownership + CSRF + rate limit).
  router.post('/topups/:id/recheck', auth.requireCsrf, walletWriteLimit, async (req, res) => {
    const topupId = parsePositiveIntId(req.params.id);
    if (!topupId) return res.status(400).json({ status: false, code: 400, error: 'Invalid top-up ID.' });
    const result = await walletService.recheckTopup({
      topupId,
      userId: req.user.id,
      ip: auth.getClientIp(req),
    });
    if (!result.ok) {
      return res.status(result.code || 400).json({ status: false, code: result.code || 400, error: result.error });
    }
    return res.json({ status: true, data: result });
  });

  return router;
}

module.exports = { createWalletRouter };
