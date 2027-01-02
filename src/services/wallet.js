'use strict';

const { getSettings, prepareCached, runInTransaction } = require('../db');
const { generateOrderCode } = require('../crypto');
const { buildUpiPaymentUri, generateQrDataUrl, signPaymentReceiptToken } = require('../qr');
const { PAYMENT_STATUS } = require('../constants');
const { validateTopupAmount } = require('../validators');
const { logAudit } = require('./audit');

function createWalletService(db, config, payflow = null, mailer = null, webPush = null, telegram = null) {
  function notifyPaymentApproval({ typeLabel, refCode, amountInr, utr = null, userId = null, reason = null }) {
    let userName = null;
    let userEmail = null;
    let userPhone = null;
    if (userId) {
      const u = db.prepare('SELECT name, email, phone FROM users WHERE id = ? LIMIT 1').get(userId);
      if (u) {
        userName = u.name;
        userEmail = u.email;
        userPhone = u.phone;
      }
    }
    if (webPush && typeof webPush.notifyAdmins === 'function') {
      const amt = Number(amountInr || 0).toFixed(2);
      webPush
        .notifyAdmins({
          title: `New ${typeLabel || 'Payment Request'} — ₹${amt}`,
          body: `${refCode}${utr ? ` · UTR ${utr}` : ''}${reason ? ` · ${reason}` : ''}`,
          url: '/admin?tab=topups',
          tag: `sd-pay-${refCode}`,
          kind: 'payment_request',
          urgent: true,
        })
        .catch(() => {});
    }
    if (telegram && telegram.enabled) {
      telegram
        .sendTelegramNotifications(
          {
            dedupeKey: utr ? `wallet:utr:${refCode}:${utr}` : `wallet:req:${refCode}`,
            requestType: 'wallet_topup',
            emoji: '💳',
            title: utr ? 'NEW WALLET PAYMENT SUBMISSION' : 'NEW WALLET TOP-UP REQUEST',
            requestId: refCode,
            customerName: userName,
            customerMobile: userPhone,
            customerEmail: userEmail,
            service: typeLabel || 'Wallet Top-Up',
            status: utr ? 'UTR Submitted — Pending Review' : 'Awaiting Payment / UTR',
            amountInr,
            utr,
            details: reason,
            source: 'Amar Sarathi Website',
            adminUrl: `${config.baseUrl}/admin?tab=topups`,
          },
          { background: true }
        )
        .catch(() => {});
    }
    if (!mailer || !mailer.enabled || !config.paymentApprovalEmail) return;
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

  function getBalance(userId) {
    const row = prepareCached(db, 'SELECT wallet_balance_inr FROM users WHERE id = ? LIMIT 1').get(userId);
    return row ? Math.round(Number(row.wallet_balance_inr || 0) * 100) / 100 : 0;
  }

  /**
   * Checks global UTR uniqueness across orders, password resets, AND wallet top-ups.
   */
  function isUtrUsedAnywhere(utr, { excludeOrderId = null, excludeResetId = null, excludeTopupId = null } = {}) {
    const inOrders = excludeOrderId
      ? db.prepare('SELECT id FROM orders WHERE utr = ? AND id != ? LIMIT 1').get(utr, excludeOrderId)
      : db.prepare('SELECT id FROM orders WHERE utr = ? LIMIT 1').get(utr);
    if (inOrders) return true;

    const inResets = excludeResetId
      ? db.prepare('SELECT id FROM password_reset_orders WHERE utr = ? AND id != ? LIMIT 1').get(utr, excludeResetId)
      : db.prepare('SELECT id FROM password_reset_orders WHERE utr = ? LIMIT 1').get(utr);
    if (inResets) return true;

    const inTopups = excludeTopupId
      ? db.prepare('SELECT id FROM wallet_topups WHERE utr = ? AND id != ? LIMIT 1').get(utr, excludeTopupId)
      : db.prepare('SELECT id FROM wallet_topups WHERE utr = ? LIMIT 1').get(utr);
    return Boolean(inTopups);
  }

  async function buildTopupQr(topup, { customerName = 'Customer' } = {}) {
    const settings = getSettings(db);

    if (payflow && payflow.enabled) {
      let gatewayOrderNo = topup.gateway_order_no;
      let payUrl = topup.gateway_pay_url;
      let expiresAt = topup.gateway_expires_at;
      let upiUri = null;

      if (!gatewayOrderNo) {
        const pfRes = await payflow.createOrder({
          amountInr: topup.amount_inr,
          note: `Wallet ${topup.topup_code}`,
          customerName,
        });
        if (pfRes.ok && pfRes.data.order_no) {
          gatewayOrderNo = pfRes.data.order_no;
          payUrl = pfRes.data.pay_url;
          expiresAt = pfRes.data.expires_at;
          upiUri = pfRes.data.upi_intent;
          db.prepare(
            `UPDATE wallet_topups
             SET gateway_provider = 'payflow', gateway_order_no = ?, gateway_pay_url = ?, gateway_expires_at = ?, updated_at = ?
             WHERE id = ?`
          ).run(gatewayOrderNo, payUrl, expiresAt, new Date().toISOString(), topup.id);
        } else if (config.isProd) {
          const err = new Error(pfRes.error || 'PayFlow gateway failed to create payment order.');
          err.statusCode = 502;
          throw err;
        }
      }

      if (!upiUri) {
        upiUri = buildUpiPaymentUri({
          upiId: settings.upi_id,
          payeeName: settings.upi_payee_name,
          amountInr: topup.amount_inr,
          txnRef: gatewayOrderNo || topup.topup_code,
          note: `Wallet ${topup.topup_code}`,
        });
      }
      const qrDataUrl = await generateQrDataUrl(upiUri, { width: 260 });
      return {
        provider: gatewayOrderNo ? 'payflow' : 'builtin',
        gateway_order_no: gatewayOrderNo || null,
        pay_url: payUrl || null,
        expires_at: expiresAt || null,
        upi_id: settings.upi_id,
        payee_name: settings.upi_payee_name,
        amount_inr: Number(topup.amount_inr),
        txn_ref: gatewayOrderNo || topup.topup_code,
        upi_uri: upiUri,
        qr_data_url: qrDataUrl,
      };
    }

    const upiUri = buildUpiPaymentUri({
      upiId: settings.upi_id,
      payeeName: settings.upi_payee_name,
      amountInr: topup.amount_inr,
      txnRef: topup.topup_code,
      note: `Wallet ${topup.topup_code}`,
    });
    const qrDataUrl = await generateQrDataUrl(upiUri, { width: 260 });
    return {
      provider: 'builtin',
      gateway_order_no: null,
      pay_url: null,
      expires_at: null,
      upi_id: settings.upi_id,
      payee_name: settings.upi_payee_name,
      amount_inr: Number(topup.amount_inr),
      txn_ref: topup.topup_code,
      upi_uri: upiUri,
      qr_data_url: qrDataUrl,
    };
  }

  function formatTopup(row, { includeAdminFields = false } = {}) {
    if (!row) return null;
    const base = {
      id: row.id,
      topup_code: row.topup_code,
      user_id: row.user_id,
      amount_inr: Number(row.amount_inr),
      payment_status: row.payment_status,
      utr: row.utr,
      payment_submitted_at: row.payment_submitted_at,
      payment_verified_at: row.payment_verified_at,
      payment_reject_reason: row.payment_reject_reason,
      has_receipt: Boolean(row.receipt_token),
      gateway_provider: row.gateway_provider || 'builtin',
      gateway_order_no: row.gateway_order_no || null,
      gateway_pay_url: row.gateway_pay_url || null,
      created_at: row.created_at,
      updated_at: row.updated_at,
    };
    if (includeAdminFields) {
      base.user_name = row.user_name || null;
      base.user_email = row.user_email || null;
      base.user_phone = row.user_phone || null;
    }
    return base;
  }

  async function createTopup({ userId, amount, customerName, ip }) {
    const settings = getSettings(db);
    const minAmount = Number(settings.min_wallet_topup_inr ?? 500);
    const check = validateTopupAmount(amount, minAmount);
    if (!check.ok) {
      return { ok: false, code: 422, field: 'amount', error: check.error };
    }

    const topupCode = generateOrderCode('WL');
    const now = new Date().toISOString();
    const info = db
      .prepare(
        `INSERT INTO wallet_topups (topup_code, user_id, amount_inr, payment_status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(topupCode, userId, check.value, PAYMENT_STATUS.UNPAID, now, now);

    const row = db.prepare('SELECT * FROM wallet_topups WHERE id = ?').get(info.lastInsertRowid);
    logAudit(db, {
      actorUserId: userId,
      action: 'wallet.topup_created',
      entityType: 'wallet_topup',
      entityId: topupCode,
      ip,
      metadata: { amountInr: check.value },
    });

    let payment;
    try {
      payment = await buildTopupQr(row, { customerName });
    } catch (err) {
      // Remove orphaned UNPAID row so failed gateway creation never pollutes wallet_topups.
      db.prepare("DELETE FROM wallet_topups WHERE id = ? AND payment_status = 'UNPAID'").run(row.id);
      return { ok: false, code: err?.statusCode || 502, error: err?.message || 'Payment gateway unavailable.' };
    }
    const latest = db.prepare('SELECT * FROM wallet_topups WHERE id = ?').get(row.id);
    notifyPaymentApproval({
      typeLabel: 'Wallet Top-Up Request',
      refCode: latest.topup_code,
      amountInr: Number(latest.amount_inr),
      utr: latest.utr || null,
      userId,
      reason: 'New add-money request created (awaiting payment / UTR)',
    });
    return { ok: true, topup: formatTopup(latest), payment };
  }

  function submitTopupUtr({ topupId, userId, utr, ip }) {
    const result = runInTransaction(db, () => {
      const row = db
        .prepare('SELECT * FROM wallet_topups WHERE id = ? AND user_id = ? LIMIT 1')
        .get(topupId, userId);
      if (!row) return { ok: false, code: 404, error: 'Wallet top-up request not found.' };
      if (row.payment_status !== PAYMENT_STATUS.UNPAID && row.payment_status !== PAYMENT_STATUS.REJECTED) {
        return { ok: false, code: 409, error: 'Payment UTR cannot be updated for this top-up right now.' };
      }

      if (isUtrUsedAnywhere(utr, { excludeTopupId: row.id })) {
        return {
          ok: false,
          code: 409,
          error: 'This UTR / transaction reference has already been used on another payment.',
        };
      }

      const now = new Date().toISOString();
      db.prepare(
        `UPDATE wallet_topups
         SET utr = ?, payment_status = ?, payment_submitted_at = ?, payment_reject_reason = NULL, updated_at = ?
         WHERE id = ?`
      ).run(utr, PAYMENT_STATUS.SUBMITTED, now, now, row.id);

      logAudit(db, {
        actorUserId: userId,
        action: 'wallet.topup_utr_submitted',
        entityType: 'wallet_topup',
        entityId: row.topup_code,
        ip,
        metadata: { utr, amountInr: Number(row.amount_inr) },
      });

      const updated = db.prepare('SELECT * FROM wallet_topups WHERE id = ?').get(row.id);
      return { ok: true, topup: formatTopup(updated) };
    });

    if (result.ok) {
      notifyPaymentApproval({
        typeLabel: 'Wallet Top-Up',
        refCode: result.topup.topup_code,
        amountInr: result.topup.amount_inr,
        utr: result.topup.utr,
        userId,
        reason: ip === 'payflow-webhook' ? 'Flagged for manual review by PayFlow webhook' : 'UTR submitted for verification',
      });
    }
    return result;
  }

  function approveTopup({ topupId, actorUserId, ip }) {
    const result = runInTransaction(db, () => {
      const row = db.prepare('SELECT * FROM wallet_topups WHERE id = ? LIMIT 1').get(topupId);
      if (!row) return { ok: false, code: 404, error: 'Wallet top-up not found.' };
      if (row.payment_status !== PAYMENT_STATUS.SUBMITTED) {
        return { ok: false, code: 409, error: `Top-up is currently ${row.payment_status} and cannot be approved.` };
      }

      const now = new Date().toISOString();
      const amount = Math.round(Number(row.amount_inr) * 100) / 100;
      if (!Number.isFinite(amount) || amount <= 0) {
        return { ok: false, code: 422, error: 'Invalid top-up amount.' };
      }
      const receiptToken = signPaymentReceiptToken(
        {
          orderCode: row.topup_code,
          amountInr: amount,
          utr: row.utr || 'ADMIN_APPROVED',
          verifiedAt: now,
        },
        config.qrSigningSecret
      );

      const claimed = db
        .prepare(
          `UPDATE wallet_topups
           SET payment_status = ?, payment_verified_at = ?, payment_verified_by = ?, receipt_token = ?, updated_at = ?
           WHERE id = ? AND payment_status = 'SUBMITTED'`
        )
        .run(PAYMENT_STATUS.VERIFIED, now, actorUserId, receiptToken, now, row.id);

      if (claimed.changes !== 1) {
        return { ok: false, code: 409, error: 'Top-up was already processed.' };
      }

      db.prepare(
        'UPDATE users SET wallet_balance_inr = ROUND(wallet_balance_inr + ?, 2), updated_at = ? WHERE id = ?'
      ).run(amount, now, row.user_id);

      const newBalance = getBalance(row.user_id);
      const ledgerInfo = db
        .prepare(
          `INSERT OR IGNORE INTO wallet_transactions (user_id, type, amount_inr, balance_after_inr, ref_type, ref_code, note, created_at)
           VALUES (?, 'CREDIT_TOPUP', ?, ?, 'wallet_topup', ?, ?, ?)`
        )
        .run(row.user_id, amount, newBalance, row.topup_code, `UPI Top-up verified (UTR ${row.utr})`, now);
      if (ledgerInfo.changes !== 1) {
        throw new Error('Duplicate wallet top-up credit blocked.');
      }

      logAudit(db, {
        actorUserId,
        action: 'admin.wallet_topup_approved',
        entityType: 'wallet_topup',
        entityId: row.topup_code,
        ip,
        metadata: { userId: row.user_id, amountInr: amount, newBalance },
      });

      const updated = db
        .prepare(
          `SELECT t.*, u.name AS user_name, u.email AS user_email, u.phone AS user_phone
           FROM wallet_topups t JOIN users u ON u.id = t.user_id WHERE t.id = ?`
        )
        .get(row.id);

      return { ok: true, topup: formatTopup(updated, { includeAdminFields: true }), new_balance_inr: newBalance };
    });

    if (result.ok && webPush && typeof webPush.notifyUser === 'function' && result.topup?.user_id) {
      const amount = Number(result.topup.amount_inr || 0).toFixed(2);
      const balance = Number(result.new_balance_inr || 0).toFixed(2);
      webPush
        .notifyUser(result.topup.user_id, {
          title: `Wallet Credited — ₹${amount}`,
          body: `Top-up ${result.topup.topup_code} approved. Balance: ₹${balance}.`,
          url: '/?tab=wallet',
          tag: `sd-topup-ok-${result.topup.topup_code}`,
          kind: 'order_update',
          urgent: false,
        })
        .catch(() => {});
    }

    if (result.ok && telegram && telegram.enabled && result.topup?.topup_code) {
      const amount = Number(result.topup.amount_inr || 0).toFixed(2);
      const balance = Number(result.new_balance_inr || 0).toFixed(2);
      telegram
        .sendTelegramNotifications(
          {
            dedupeKey: `wallet_ok:${result.topup.topup_code}`,
            requestType: 'wallet_approved',
            emoji: '💰',
            title: 'WALLET TOP-UP APPROVED',
            requestId: result.topup.topup_code,
            customerName: result.topup.user_name || null,
            customerEmail: result.topup.user_email || null,
            service: 'Wallet Top-Up',
            status: 'Approved & Credited',
            amountInr: result.topup.amount_inr,
            utr: result.topup.utr || null,
            details: `Credited ₹${amount}. Updated wallet balance: ₹${balance}.`,
            source: ip === 'payflow-webhook' ? 'PayFlow Auto-Verify' : 'Admin Console',
            adminUrl: `${config.baseUrl}/admin?tab=topups`,
          },
          { background: true }
        )
        .catch(() => {});
    }

    if (result.ok && mailer && mailer.enabled && result.topup.user_email) {
      const amount = Number(result.topup.amount_inr || 0).toFixed(2);
      const balance = Number(result.new_balance_inr || 0).toFixed(2);
      const utrNote = result.topup.utr ? ` (UTR ${result.topup.utr})` : '';
      mailer
        .sendOrderUpdateEmail({
          to: result.topup.user_email,
          userName: result.topup.user_name || '',
          serviceName: 'Wallet Top-Up',
          orderCode: result.topup.topup_code,
          statusLabel: 'Approved & Credited',
          message: `Your payment${utrNote} has been approved and ₹${amount} has been credited to your wallet. Updated wallet balance: ₹${balance}.`,
          amountInr: result.topup.amount_inr,
          portalUrl: `${config.baseUrl}/?tab=wallet`,
          ctaLabel: 'Open Wallet',
        })
        .catch((err) => console.error('[mailer] Top-up approval email error:', err?.message || err));
    }

    return result;
  }

  function rejectTopup({ topupId, actorUserId, reason, ip }) {
    const cleanReason = String(reason || 'Top-up UTR could not be verified.').trim().slice(0, 300);
    let notifyMeta = null;
    const result = runInTransaction(db, () => {
      const row = db
        .prepare(
          `SELECT t.*, u.name AS user_name, u.email AS user_email
           FROM wallet_topups t JOIN users u ON u.id = t.user_id
           WHERE t.id = ? LIMIT 1`
        )
        .get(topupId);
      if (!row) return { ok: false, code: 404, error: 'Wallet top-up not found.' };
      if (row.payment_status !== PAYMENT_STATUS.SUBMITTED) {
        return { ok: false, code: 409, error: 'Only submitted top-ups awaiting review can be rejected.' };
      }
      const now = new Date().toISOString();
      db.prepare(
        `UPDATE wallet_topups
         SET payment_status = ?, payment_reject_reason = ?, updated_at = ?
         WHERE id = ?`
      ).run(PAYMENT_STATUS.REJECTED, cleanReason, now, row.id);

      logAudit(db, {
        actorUserId,
        action: 'admin.wallet_topup_rejected',
        entityType: 'wallet_topup',
        entityId: row.topup_code,
        ip,
        metadata: { reason: cleanReason },
      });
      notifyMeta = {
        userId: row.user_id,
        to: row.user_email,
        userName: row.user_name || '',
        orderCode: row.topup_code,
        amountInr: Number(row.amount_inr),
      };
      return { ok: true };
    });

    if (result.ok && notifyMeta && webPush && typeof webPush.notifyUser === 'function' && notifyMeta.userId) {
      webPush
        .notifyUser(notifyMeta.userId, {
          title: `Wallet Top-Up Rejected — ${notifyMeta.orderCode}`,
          body: cleanReason,
          url: '/?tab=wallet',
          tag: `sd-topup-rej-${notifyMeta.orderCode}`,
          kind: 'order_update',
          urgent: true,
        })
        .catch(() => {});
    }

    if (result.ok && notifyMeta && telegram && telegram.enabled && notifyMeta.orderCode) {
      telegram
        .sendTelegramNotifications(
          {
            dedupeKey: `wallet_rej:${notifyMeta.orderCode}`,
            requestType: 'wallet_rejected',
            emoji: '❌',
            title: 'WALLET TOP-UP REJECTED',
            requestId: notifyMeta.orderCode,
            customerName: notifyMeta.userName || null,
            customerEmail: notifyMeta.to || null,
            service: 'Wallet Top-Up',
            status: 'Rejected',
            amountInr: notifyMeta.amountInr,
            details: cleanReason,
            source: 'Admin Console',
            adminUrl: `${config.baseUrl}/admin?tab=topups`,
          },
          { background: true }
        )
        .catch(() => {});
    }

    if (result.ok && notifyMeta && mailer && mailer.enabled && notifyMeta.to) {
      mailer
        .sendOrderUpdateEmail({
          to: notifyMeta.to,
          userName: notifyMeta.userName,
          serviceName: 'Wallet Top-Up',
          orderCode: notifyMeta.orderCode,
          statusLabel: 'Payment Rejected',
          message: cleanReason,
          amountInr: notifyMeta.amountInr,
          portalUrl: `${config.baseUrl}/?tab=wallet`,
          ctaLabel: 'Open Wallet',
        })
        .catch((err) => console.error('[mailer] Top-up rejection email error:', err?.message || err));
    }

    return result;
  }

  async function recheckTopup({ topupId, userId, ip }) {
    if (!payflow || !payflow.enabled) {
      return { ok: false, code: 400, error: 'Automated PayFlow gateway is not enabled.' };
    }
    const row = db
      .prepare('SELECT * FROM wallet_topups WHERE id = ? AND user_id = ? LIMIT 1')
      .get(topupId, userId);
    if (!row) return { ok: false, code: 404, error: 'Wallet top-up not found.' };
    if (row.payment_status === PAYMENT_STATUS.VERIFIED) {
      return { ok: true, credited: false, duplicate: true, topup: formatTopup(row), balance_inr: getBalance(userId) };
    }
    if (!row.gateway_order_no) {
      return { ok: false, code: 400, error: 'Top-up is not linked to a PayFlow order.' };
    }

    let pfRes = await payflow.recheckOrder(row.gateway_order_no);
    if (!pfRes.ok) pfRes = await payflow.getOrder(row.gateway_order_no);
    if (!pfRes.ok) {
      return { ok: false, code: 502, error: pfRes.error || 'Could not recheck status with PayFlow.' };
    }

    const rawData = pfRes.data || {};
    const d = rawData.order && typeof rawData.order === 'object' ? rawData.order : rawData;
    const liveStatus = String(d.status || '').trim().toLowerCase();
    const liveEnv = d.environment ? String(d.environment).trim().toLowerCase() : null;
    if (config.isProd && liveEnv === 'sandbox') {
      return { ok: false, code: 409, error: 'Sandbox PayFlow order cannot credit a live wallet.' };
    }
    const liveCurrency = d.currency ? String(d.currency).trim().toUpperCase() : 'INR';
    const expectedPaise = Math.round(Number(row.amount_inr) * 100);
    const livePaise = Number.isFinite(Number(d.amount)) ? Math.round(Number(d.amount) * 100) : NaN;

    if (liveStatus !== 'paid') {
      return { ok: true, credited: false, gateway_status: liveStatus || 'pending', topup: formatTopup(row), balance_inr: getBalance(userId) };
    }
    if (liveCurrency !== 'INR' || livePaise !== expectedPaise) {
      logAudit(db, {
        actorUserId: userId,
        action: 'wallet.payflow_recheck_mismatch',
        entityType: 'wallet_topup',
        entityId: row.topup_code,
        ip,
        metadata: { liveCurrency, expectedPaise, livePaise },
      });
      return { ok: false, code: 409, error: 'PayFlow reported a mismatched amount or currency; held for admin review.' };
    }

    const rawUtr = d.utr ? String(d.utr).trim().toUpperCase() : null;
    const { validateUtr } = require('../validators');
    const utrCheck = rawUtr ? validateUtr(rawUtr) : { ok: false, value: null };
    const safeUtr = utrCheck.ok ? utrCheck.value : null;
    if (safeUtr && isUtrUsedAnywhere(safeUtr, { excludeTopupId: row.id })) {
      logAudit(db, {
        actorUserId: userId,
        action: 'wallet.payflow_recheck_duplicate_utr',
        entityType: 'wallet_topup',
        entityId: row.topup_code,
        ip,
        metadata: { utr: safeUtr },
      });
      notifyPaymentApproval({
        typeLabel: 'Wallet Top-Up',
        refCode: row.topup_code,
        amountInr: Number(row.amount_inr),
        utr: safeUtr,
        userId,
        reason: 'Duplicate UTR detected during PayFlow recheck — held for manual review',
      });
      return { ok: false, code: 409, error: 'UTR already claimed on another payment; held for manual review.' };
    }

    runInTransaction(db, () => {
      const now = new Date().toISOString();
      db.prepare(
        `UPDATE wallet_topups
         SET payment_status = 'SUBMITTED', utr = COALESCE(?, utr),
             payment_submitted_at = COALESCE(payment_submitted_at, ?), updated_at = ?
         WHERE id = ? AND payment_status IN ('UNPAID', 'SUBMITTED', 'REJECTED')`
      ).run(safeUtr, now, now, row.id);
    });

    const approved = approveTopup({ topupId: row.id, actorUserId: null, ip: ip || 'payflow-recheck' });
    if (!approved.ok && approved.code === 409) {
      const latest = db.prepare('SELECT * FROM wallet_topups WHERE id = ?').get(row.id);
      return { ok: true, credited: false, duplicate: true, topup: formatTopup(latest), balance_inr: getBalance(userId) };
    }
    if (!approved.ok) return approved;
    return { ok: true, credited: true, topup: approved.topup, balance_inr: approved.new_balance_inr };
  }

  function creditRefund({ userId, amountInr, refType, refCode, note }) {
    const amountPaise = Math.round(Number(amountInr) * 100);
    if (!Number.isFinite(amountPaise) || amountPaise <= 0) {
      throw new Error('Refund amount must be a positive number.');
    }
    const userExists = db.prepare('SELECT id FROM users WHERE id = ? LIMIT 1').get(userId);
    if (!userExists) {
      throw new Error('Cannot refund wallet: user not found.');
    }
    if (refType && refCode) {
      const existing = db
        .prepare(
          "SELECT 1 FROM wallet_transactions WHERE ref_type = ? AND ref_code = ? AND type = 'CREDIT_REFUND' LIMIT 1"
        )
        .get(refType, refCode);
      if (existing) {
        return getBalance(userId);
      }
    }
    const amount = amountPaise / 100;
    const now = new Date().toISOString();
    db.prepare(
      'UPDATE users SET wallet_balance_inr = ROUND(wallet_balance_inr + ?, 2), updated_at = ? WHERE id = ?'
    ).run(amount, now, userId);
    const newBalance = getBalance(userId);
    db.prepare(
      `INSERT INTO wallet_transactions (user_id, type, amount_inr, balance_after_inr, ref_type, ref_code, note, created_at)
       VALUES (?, 'CREDIT_REFUND', ?, ?, ?, ?, ?, ?)`
    ).run(userId, amount, newBalance, refType || null, refCode || null, note || 'Order refund credited', now);
    return newBalance;
  }

  function getUserWalletSummary(userId) {
    const settings = getSettings(db);
    const balance = getBalance(userId);
    const balancePaise = Math.round(balance * 100);
    const topups = prepareCached(
      db,
      'SELECT * FROM wallet_topups WHERE user_id = ? ORDER BY created_at DESC LIMIT 100'
    ).all(userId);
    const transactions = prepareCached(
      db,
      'SELECT * FROM wallet_transactions WHERE user_id = ? ORDER BY created_at DESC, id DESC LIMIT 100'
    ).all(userId);
    // Reconcile across the ENTIRE immutable ledger inside SQLite using integer paise (O(1) JS memory).
    const agg = prepareCached(
      db,
      `WITH tx AS (
         SELECT type, CAST(ROUND(COALESCE(amount_inr, 0) * 100) AS INTEGER) AS paise
         FROM wallet_transactions
         WHERE user_id = ?
       )
       SELECT
         COALESCE(SUM(paise), 0) AS ledger_paise,
         COALESCE(SUM(CASE WHEN type = 'CREDIT_REFUND' AND paise > 0 THEN paise ELSE 0 END), 0) AS refunded_paise,
         COALESCE(SUM(CASE WHEN type != 'CREDIT_REFUND' AND paise > 0 THEN paise ELSE 0 END), 0) AS credited_paise,
         COALESCE(SUM(CASE WHEN type != 'CREDIT_REFUND' AND paise < 0 THEN -paise ELSE 0 END), 0) AS debited_paise
       FROM tx`
    ).get(userId);
    const ledgerPaise = Number(agg?.ledger_paise || 0);
    const creditedPaise = Number(agg?.credited_paise || 0);
    const debitedPaise = Number(agg?.debited_paise || 0);
    const refundedPaise = Number(agg?.refunded_paise || 0);
    return {
      balance_inr: balance,
      ledger_balance_inr: ledgerPaise / 100,
      total_credited_inr: creditedPaise / 100,
      total_debited_inr: debitedPaise / 100,
      total_refunded_inr: refundedPaise / 100,
      reconciled: balancePaise === ledgerPaise,
      min_topup_inr: Number(settings.min_wallet_topup_inr ?? 500),
      upi_id: settings.upi_id,
      upi_payee_name: settings.upi_payee_name,
      topups: topups.map((t) => formatTopup(t)),
      transactions: transactions.map((tx) => ({
        ...tx,
        amount_inr: Number(tx.amount_inr),
        balance_after_inr: Number(tx.balance_after_inr),
      })),
    };
  }

  return {
    getBalance,
    isUtrUsedAnywhere,
    buildTopupQr,
    formatTopup,
    createTopup,
    submitTopupUtr,
    approveTopup,
    rejectTopup,
    recheckTopup,
    creditRefund,
    getUserWalletSummary,
  };
}

module.exports = { createWalletService };
