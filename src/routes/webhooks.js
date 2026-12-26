'use strict';

const express = require('express');
const { verifyPayflowWebhookSignature, sanitizePayflowOrderNo } = require('../payflow');
const { sha256Hex } = require('../crypto');
const { runInTransaction } = require('../db');
const { createRateLimiter } = require('../middleware/rateLimit');
const { PAYMENT_STATUS, ORDER_STATUS } = require('../constants');
const { validateUtr } = require('../validators');
const { logAudit } = require('../services/audit');

const ALLOWED_EVENTS = new Set(['order.paid', 'order.review', 'order.expired']);
const MAX_TIMESTAMP_SKEW_MS = 5 * 60 * 1000;

function parseTimestampMs(rawHeader) {
  if (!rawHeader) return null;
  const s = String(rawHeader).trim();
  if (/^\d+$/.test(s)) {
    const n = Number(s);
    if (!Number.isFinite(n)) return NaN;
    return n < 1e12 ? n * 1000 : n;
  }
  const parsed = Date.parse(s);
  return Number.isFinite(parsed) ? parsed : NaN;
}

function recordWebhookEvent(db, eventHash, event, orderNo) {
  const info = db
    .prepare(
      `INSERT OR IGNORE INTO webhook_events (event_hash, provider, event, order_no, created_at)
       VALUES (?, 'payflow', ?, ?, ?)`
    )
    .run(eventHash, event, orderNo, new Date().toISOString());
  return info.changes === 1;
}

function hasWebhookEvent(db, eventHash) {
  return Boolean(db.prepare('SELECT 1 FROM webhook_events WHERE event_hash = ? LIMIT 1').get(eventHash));
}

/**
 * Hardened PayFlow UPI webhook receiver:
 * - Dedicated IP rate limit (stops invalid-signature audit DoS)
 * - Strict application/json Content-Type
 * - Constant-time HMAC-SHA256 verification over raw bytes
 * - Optional X-Webhook-Timestamp replay window (±5 min)
 * - Exact integer-paise amount match + INR currency check + event/status consistency
 * - Optional server-to-server truth pull (GET /api/v1/orders/:orderNo) before crediting
 * - Duplicate UTR collision hold (409 -> manual review)
 * - Persistent SHA-256 webhook_events idempotency deduplication
 */
function createPayflowWebhookRouter({ db, config, payflow, walletService, orderService, mailer = null }) {
  function notifyPaymentApproval({ typeLabel, refCode, amountInr, utr = null, userId = null, reason = null }) {
    if (!mailer || !mailer.enabled || !config.paymentApprovalEmail) return;
    let userName = null;
    let userEmail = null;
    if (userId) {
      const u = db.prepare('SELECT name, email FROM users WHERE id = ? LIMIT 1').get(userId);
      if (u) {
        userName = u.name;
        userEmail = u.email;
      }
    }
    mailer
      .sendPaymentApprovalEmail({
        to: config.paymentApprovalEmail,
        typeLabel,
        refCode,
        amountInr,
        utr,
        userName,
        userEmail,
        reason,
        adminUrl: `${config.baseUrl}/admin`,
      })
      .then((res) => {
        if (!res.ok && !res.skipped) {
          console.error('[mailer] Payment approval email failed:', res.error);
        }
      })
      .catch((err) => {
        console.error('[mailer] Payment approval email error:', err?.message || err);
      });
  }

  const router = express.Router();
  const skipInTest = () => config.nodeEnv === 'test' && !config.enableRateLimitInTest;

  const webhookLimit = createRateLimiter({
    windowMs: 60 * 1000,
    max: config.rateLimits?.webhookMax ?? 60,
    keyFn: (req) => `wh:payflow:${req.ip}`,
    skipFn: skipInTest,
    message: 'Too many webhook requests.',
  });

  router.post(
    '/payflow',
    webhookLimit,
    (req, res, next) => {
      if (!req.is('application/json')) {
        return res.status(415).json({ status: false, code: 415, error: 'Content-Type must be application/json.' });
      }
      return next();
    },
    express.raw({ type: 'application/json', limit: '256kb' }),
    async (req, res) => {
      if (!config.payflowWebhookSecret) {
        return res.status(503).json({ status: false, code: 503, error: 'PayFlow webhook secret not configured.' });
      }
      const rawBody = req.body;
      if (!Buffer.isBuffer(rawBody) || rawBody.length === 0) {
        return res.status(400).json({ status: false, code: 400, error: 'Missing raw JSON body.' });
      }
      const sig = req.get('x-webhook-signature') || '';
      const clientIp = String(req.ip || '').slice(0, 64);
      if (!verifyPayflowWebhookSignature(rawBody, sig, config.payflowWebhookSecret)) {
        logAudit(db, {
          action: 'webhook.payflow_invalid_signature',
          ip: clientIp,
        });
        return res.status(401).json({ status: false, code: 401, error: 'Invalid webhook signature.' });
      }

      const rawTs = req.get('x-webhook-timestamp');
      if (rawTs !== undefined) {
        const tsMs = parseTimestampMs(rawTs);
        if (!Number.isFinite(tsMs) || Math.abs(Date.now() - tsMs) > MAX_TIMESTAMP_SKEW_MS) {
          logAudit(db, {
            action: 'webhook.payflow_stale_timestamp',
            ip: clientIp,
          });
          return res.status(401).json({ status: false, code: 401, error: 'Webhook timestamp outside allowed window.' });
        }
      }

      let payload;
      try {
        payload = JSON.parse(rawBody.toString('utf8'));
      } catch {
        return res.status(400).json({ status: false, code: 400, error: 'Invalid JSON payload.' });
      }

      const event = String(payload?.event || '').trim().toLowerCase();
      if (!ALLOWED_EVENTS.has(event)) {
        return res.json({ status: true, ignored: true });
      }

      const orderObj = payload?.order && typeof payload.order === 'object' ? payload.order : {};
      const orderNo = sanitizePayflowOrderNo(String(orderObj.order_no || ''));
      if (!orderNo) {
        return res.status(400).json({ status: false, code: 400, error: 'Invalid or missing order_no.' });
      }

      const eventHash = sha256Hex(rawBody);
      if (hasWebhookEvent(db, eventHash)) {
        return res.json({ status: true, duplicate: true });
      }

      const paidAmount = Number(orderObj.amount);
      const paidPaise = Number.isFinite(paidAmount) ? Math.round(paidAmount * 100) : NaN;
      const orderCurrency = orderObj.currency ? String(orderObj.currency).trim().toUpperCase() : 'INR';
      const orderEnv = orderObj.environment ? String(orderObj.environment).trim().toLowerCase() : null;
      const nestedStatus = orderObj.status ? String(orderObj.status).trim().toLowerCase() : null;
      const rawUtr = orderObj.utr ? String(orderObj.utr).trim().toUpperCase() : null;
      const utrCheck = rawUtr ? validateUtr(rawUtr) : { ok: false, value: null };

      if (config.isProd && orderEnv === 'sandbox') {
        logAudit(db, {
          action: 'webhook.payflow_sandbox_blocked',
          entityId: orderNo,
          ip: clientIp,
        });
        return res.status(400).json({ status: false, code: 400, error: 'Sandbox PayFlow events are rejected in production.' });
      }
      if (orderCurrency !== 'INR') {
        return res.status(400).json({ status: false, code: 400, error: 'Unsupported currency.' });
      }
      if (event === 'order.paid' && nestedStatus && nestedStatus !== 'paid') {
        return res.status(400).json({ status: false, code: 400, error: 'Event/status mismatch.' });
      }

      async function verifyLiveOrderPaid(expectedPaise, entityType, entityCode) {
        if (!config.payflowVerifyOrderOnWebhook || !payflow || !payflow.enabled) {
          return { ok: true, utr: utrCheck.ok ? utrCheck.value : null };
        }
        const live = await payflow.getOrder(orderNo);
        if (!live.ok) {
          logAudit(db, {
            action: 'webhook.payflow_truth_pull_failed',
            entityType,
            entityId: entityCode,
            ip: clientIp,
            metadata: { orderNo, httpStatus: live.httpStatus },
          });
          return { ok: false, code: 503, error: 'Unable to verify order status with PayFlow right now.' };
        }
        const d = live.data || {};
        const liveStatus = String(d.status || '').trim().toLowerCase();
        const liveCurrency = d.currency ? String(d.currency).trim().toUpperCase() : 'INR';
        const liveAmt = Number(d.amount);
        const livePaise = Number.isFinite(liveAmt) ? Math.round(liveAmt * 100) : NaN;

        if (liveStatus !== 'paid' || liveCurrency !== 'INR' || livePaise !== expectedPaise) {
          logAudit(db, {
            action: 'webhook.payflow_truth_mismatch',
            entityType,
            entityId: entityCode,
            ip: clientIp,
            metadata: { orderNo, liveStatus, liveCurrency, expectedPaise, livePaise },
          });
          return { ok: false, code: 409, error: 'PayFlow server-side order verification failed.' };
        }
        const liveUtrRaw = d.utr ? String(d.utr).trim().toUpperCase() : null;
        const liveUtrCheck = liveUtrRaw ? validateUtr(liveUtrRaw) : { ok: false, value: null };
        return { ok: true, utr: liveUtrCheck.ok ? liveUtrCheck.value : utrCheck.ok ? utrCheck.value : null };
      }

      // 1. Match Wallet Top-up first
      const topup = db
        .prepare('SELECT * FROM wallet_topups WHERE gateway_order_no = ? LIMIT 1')
        .get(orderNo);

      if (topup) {
        if (event === 'order.paid') {
          const expectedPaise = Math.round(Number(topup.amount_inr) * 100);
          if (!Number.isFinite(paidPaise) || paidPaise !== expectedPaise) {
            logAudit(db, {
              action: 'webhook.payflow_amount_mismatch',
              entityType: 'wallet_topup',
              entityId: topup.topup_code,
              ip: clientIp,
              metadata: { expected: topup.amount_inr, received: paidAmount },
            });
            return res.status(400).json({ status: false, code: 400, error: 'Paid amount does not match expected order amount.' });
          }
          if (topup.payment_status === PAYMENT_STATUS.VERIFIED) {
            recordWebhookEvent(db, eventHash, event, orderNo);
            return res.json({ status: true, duplicate: true });
          }

          const verifiedLive = await verifyLiveOrderPaid(expectedPaise, 'wallet_topup', topup.topup_code);
          if (!verifiedLive.ok) {
            return res.status(verifiedLive.code).json({ status: false, code: verifiedLive.code, error: verifiedLive.error });
          }

          const effectiveUtr = verifiedLive.utr || (utrCheck.ok ? utrCheck.value : null);
          if (effectiveUtr && walletService.isUtrUsedAnywhere(effectiveUtr, { excludeTopupId: topup.id })) {
            logAudit(db, {
              action: 'webhook.payflow_duplicate_utr',
              entityType: 'wallet_topup',
              entityId: topup.topup_code,
              ip: clientIp,
              metadata: { orderNo, utr: effectiveUtr },
            });
            notifyPaymentApproval({
              typeLabel: 'Wallet Top-Up',
              refCode: topup.topup_code,
              amountInr: Number(topup.amount_inr),
              utr: effectiveUtr,
              userId: topup.user_id,
              reason: 'Duplicate UTR detected on PayFlow webhook — held for manual review',
            });
            return res.status(409).json({ status: false, code: 409, error: 'UTR already claimed on another payment; held for manual review.' });
          }

          runInTransaction(db, () => {
            const now = new Date().toISOString();
            db.prepare(
              `UPDATE wallet_topups
               SET payment_status = 'SUBMITTED', utr = COALESCE(?, utr),
                   payment_submitted_at = COALESCE(payment_submitted_at, ?), updated_at = ?
               WHERE id = ? AND payment_status IN ('UNPAID', 'SUBMITTED', 'REJECTED')`
            ).run(effectiveUtr, now, now, topup.id);
          });
          const approved = walletService.approveTopup({
            topupId: topup.id,
            actorUserId: null,
            ip: 'payflow-webhook',
          });
          if (!approved.ok && approved.code === 409) {
            recordWebhookEvent(db, eventHash, event, orderNo);
            return res.json({ status: true, duplicate: true });
          }
          if (!approved.ok) {
            return res.status(approved.code || 500).json({ status: false, code: approved.code || 500, error: approved.error });
          }
          recordWebhookEvent(db, eventHash, event, orderNo);
          return res.json({ status: true, handled: 'wallet_topup.paid', topup_code: topup.topup_code });
        }

        if (event === 'order.review' && topup.payment_status !== PAYMENT_STATUS.VERIFIED && utrCheck.ok) {
          const submitted = walletService.submitTopupUtr({
            topupId: topup.id,
            userId: topup.user_id,
            utr: utrCheck.value,
            ip: 'payflow-webhook',
          });
          if (submitted.ok || submitted.code === 409) {
            recordWebhookEvent(db, eventHash, event, orderNo);
          }
          if (!submitted.ok && submitted.code !== 409) {
            return res.status(submitted.code || 500).json({ status: false, code: submitted.code || 500, error: submitted.error });
          }
          return res.json({ status: true, handled: 'wallet_topup.review' });
        }

        if (event === 'order.expired' && topup.payment_status === PAYMENT_STATUS.UNPAID) {
          db.prepare(
            "UPDATE wallet_topups SET payment_status = 'REJECTED', payment_reject_reason = ?, updated_at = ? WHERE id = ? AND payment_status = 'UNPAID'"
          ).run('Payment link expired on PayFlow.', new Date().toISOString(), topup.id);
          recordWebhookEvent(db, eventHash, event, orderNo);
          return res.json({ status: true, handled: 'wallet_topup.expired' });
        }

        return res.json({ status: true, ignored: true });
      }

      // 2. Match LL Exam Order
      const order = db
        .prepare('SELECT * FROM orders WHERE gateway_order_no = ? LIMIT 1')
        .get(orderNo);

      if (order) {
        if (event === 'order.paid') {
          const expectedOrderPaise = Math.round(Number(order.price_charged_inr) * 100);
          if (!Number.isFinite(paidPaise) || paidPaise !== expectedOrderPaise) {
            logAudit(db, {
              action: 'webhook.payflow_amount_mismatch',
              entityType: 'order',
              entityId: order.order_code,
              ip: clientIp,
              metadata: { expected: order.price_charged_inr, received: paidAmount },
            });
            return res.status(400).json({ status: false, code: 400, error: 'Paid amount does not match expected order amount.' });
          }
          if (order.payment_status === PAYMENT_STATUS.VERIFIED) {
            recordWebhookEvent(db, eventHash, event, orderNo);
            return res.json({ status: true, duplicate: true });
          }

          const verifiedLive = await verifyLiveOrderPaid(expectedOrderPaise, 'order', order.order_code);
          if (!verifiedLive.ok) {
            return res.status(verifiedLive.code).json({ status: false, code: verifiedLive.code, error: verifiedLive.error });
          }

          const effectiveUtr = verifiedLive.utr || (utrCheck.ok ? utrCheck.value : null);
          if (effectiveUtr && walletService.isUtrUsedAnywhere(effectiveUtr, { excludeOrderId: order.id })) {
            logAudit(db, {
              action: 'webhook.payflow_duplicate_utr',
              entityType: 'order',
              entityId: order.order_code,
              ip: clientIp,
              metadata: { orderNo, utr: effectiveUtr },
            });
            notifyPaymentApproval({
              typeLabel: 'LL Exam Order',
              refCode: order.order_code,
              amountInr: Number(order.price_charged_inr),
              utr: effectiveUtr,
              userId: order.user_id,
              reason: 'Duplicate UTR detected on PayFlow webhook — held for manual review',
            });
            return res.status(409).json({ status: false, code: 409, error: 'UTR already claimed on another payment; held for manual review.' });
          }

          runInTransaction(db, () => {
            const now = new Date().toISOString();
            db.prepare(
              `UPDATE orders
               SET payment_status = 'SUBMITTED', order_status = 'PAYMENT_SUBMITTED',
                   utr = COALESCE(?, utr), payment_submitted_at = COALESCE(payment_submitted_at, ?), updated_at = ?
               WHERE id = ? AND order_status IN ('AWAITING_PAYMENT', 'PAYMENT_SUBMITTED', 'PAYMENT_REJECTED')`
            ).run(effectiveUtr, now, now, order.id);
          });
          const dispatched = await orderService.dispatchOrderToPrimeApi(order.id, {
            actorUserId: null,
            ip: 'payflow-webhook',
            allowRetry: false,
          });
          if (!dispatched.ok && dispatched.code === 409) {
            recordWebhookEvent(db, eventHash, event, orderNo);
            return res.json({ status: true, duplicate: true });
          }
          recordWebhookEvent(db, eventHash, event, orderNo);
          return res.json({ status: true, handled: 'order.paid', order_code: order.order_code });
        }

        if (event === 'order.review' && order.payment_status !== PAYMENT_STATUS.VERIFIED && utrCheck.ok) {
          const submitted = orderService.submitOrderUtr({
            orderId: order.id,
            userId: order.user_id,
            utr: utrCheck.value,
            ip: 'payflow-webhook',
          });
          if (submitted.ok || submitted.code === 409) {
            recordWebhookEvent(db, eventHash, event, orderNo);
          }
          if (!submitted.ok && submitted.code !== 409) {
            return res.status(submitted.code || 500).json({ status: false, code: submitted.code || 500, error: submitted.error });
          }
          return res.json({ status: true, handled: 'order.review' });
        }

        if (event === 'order.expired' && order.order_status === ORDER_STATUS.AWAITING_PAYMENT) {
          db.prepare(
            "UPDATE orders SET payment_status = 'REJECTED', order_status = 'PAYMENT_REJECTED', payment_reject_reason = ?, updated_at = ? WHERE id = ? AND order_status = 'AWAITING_PAYMENT'"
          ).run('Payment link expired on PayFlow.', new Date().toISOString(), order.id);
          recordWebhookEvent(db, eventHash, event, orderNo);
          return res.json({ status: true, handled: 'order.expired' });
        }

        return res.json({ status: true, ignored: true });
      }

      return res.json({ status: true, matched: false });
    }
  );

  return router;
}

module.exports = { createPayflowWebhookRouter };
