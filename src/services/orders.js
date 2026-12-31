'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { getSettings, getServiceOverrides, getUserServicePrices, runInTransaction } = require('../db');
const {
  encryptText,
  decryptText,
  generateOrderCode,
  maskSecret,
} = require('../crypto');
const { buildUpiPaymentUri, generateQrDataUrl, signPaymentReceiptToken } = require('../qr');
const {
  ORDER_STATUS,
  PAYMENT_STATUS,
  RESET_STATUS,
  ACTIVE_PRIMEAPI_STATUSES,
  ALLOWED_SCREENSHOT_MIME_TYPES,
} = require('../constants');
const { getIstDateString, validatePhotoDataUri } = require('../validators');
const { logAudit } = require('./audit');
const { formatUserFriendlyError } = require('./errorMessages');

const MANUAL_LL_CSV_FILENAME = 'manual-ll-exam-orders.csv';
const MANUAL_LL_CSV_MAX_ROWS = 500;
const MANUAL_LL_CSV_HEADER =
  'Timestamp (IST),Order Code,Customer Name,Customer Email,Customer Phone,Application Number,DOB,State,Amount (INR),Status,Has Photo,Password';
const CSV_FORMULA_PREFIX_RE = /^[=+\-@\t\r]/;

function csvCell(value) {
  let str = String(value ?? '').replace(/[\r\n]+/g, ' ').trim();
  // Neutralize spreadsheet formula injection (Excel / Google Sheets / LibreOffice).
  if (CSV_FORMULA_PREFIX_RE.test(str)) {
    str = `'${str}`;
  }
  if (/[",]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function formatIstTimestamp(iso) {
  try {
    return new Intl.DateTimeFormat('en-IN', {
      timeZone: 'Asia/Kolkata',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }).format(new Date(iso));
  } catch {
    return String(iso || '');
  }
}

function createOrderService(db, config, primeApi, walletService = null, payflow = null, mailer = null, webPush = null, telegram = null) {
  function getManualLlCsvPath() {
    return path.join(config.dataDir, 'exports', MANUAL_LL_CSV_FILENAME);
  }

  function recordManualLlSpreadsheetRow({
    createdAt,
    orderCode,
    userName,
    userEmail,
    userPhone,
    applicationId,
    dob,
    state,
    priceInr,
    status,
    hasPhoto,
  }) {
    const csvPath = getManualLlCsvPath();
    const exportsDir = path.dirname(csvPath);
    fs.mkdirSync(exportsDir, { recursive: true });

    let existingRows = [];
    if (fs.existsSync(csvPath)) {
      const raw = fs.readFileSync(csvPath, 'utf8').replace(/^\uFEFF/, '');
      const lines = raw.split(/\r?\n/).filter((l) => l.length > 0);
      if (lines.length > 1) {
        existingRows = lines.slice(1);
      }
    }

    const rowLine = [
      formatIstTimestamp(createdAt),
      orderCode,
      userName || '',
      userEmail || '',
      userPhone || '',
      applicationId,
      dob,
      state,
      Number(priceInr || 0).toFixed(2),
      status || ORDER_STATUS.PENDING,
      hasPhoto ? 'Yes' : 'No',
      '[Encrypted — view in /admin]',
    ]
      .map(csvCell)
      .join(',');

    existingRows.push(rowLine);
    const boundedRows =
      existingRows.length > MANUAL_LL_CSV_MAX_ROWS
        ? existingRows.slice(-MANUAL_LL_CSV_MAX_ROWS)
        : existingRows;
    const csvText = `\uFEFF${MANUAL_LL_CSV_HEADER}\r\n${boundedRows.join('\r\n')}\r\n`;
    const csvBuffer = Buffer.from(csvText, 'utf8');
    const tmpPath = `${csvPath}.${crypto.randomBytes(6).toString('hex')}.tmp`;
    fs.writeFileSync(tmpPath, csvBuffer, { mode: 0o600 });
    fs.renameSync(tmpPath, csvPath);
    return csvBuffer;
  }

  function readManualLlCsv() {
    const csvPath = getManualLlCsvPath();
    if (fs.existsSync(csvPath)) {
      return fs.readFileSync(csvPath);
    }
    return Buffer.from(`\uFEFF${MANUAL_LL_CSV_HEADER}\r\n`, 'utf8');
  }

  function parseIstCsvTimestampMs(rowLine) {
    // Matches en-IN format: "DD/MM/YYYY, HH:MM:SS" or DD/MM/YYYY ...
    const m = /^"?(\d{2})\/(\d{2})\/(\d{4}),?\s+(\d{2}):(\d{2}):(\d{2})"?/.exec(String(rowLine || '').trim());
    if (!m) return null;
    const dd = Number.parseInt(m[1], 10);
    const mm = Number.parseInt(m[2], 10);
    const yyyy = Number.parseInt(m[3], 10);
    const hh = Number.parseInt(m[4], 10);
    const mi = Number.parseInt(m[5], 10);
    const ss = Number.parseInt(m[6], 10);
    return Date.UTC(yyyy, mm - 1, dd, hh, mi, ss) - 5.5 * 60 * 60 * 1000;
  }

  function pruneManualLlCsv({ cutoffMs, deletedOrderCodes }) {
    const csvPath = getManualLlCsvPath();
    if (!fs.existsSync(csvPath)) return 0;
    const raw = fs.readFileSync(csvPath, 'utf8').replace(/^\uFEFF/, '');
    const lines = raw.split(/\r?\n/).filter((l) => l.length > 0);
    if (lines.length <= 1) return 0;

    const kept = [];
    let removed = 0;
    for (const line of lines.slice(1)) {
      const tsMs = parseIstCsvTimestampMs(line);
      const isExpiredTs = tsMs !== null && tsMs < cutoffMs;
      let isDeletedCode = false;
      if (deletedOrderCodes && deletedOrderCodes.size > 0) {
        const parts = line.split(',');
        const rawCode = parts[0]?.startsWith('"') ? parts[2] : parts[1];
        const code = String(rawCode || '').replace(/^"|"$/g, '').trim();
        if (code && deletedOrderCodes.has(code)) isDeletedCode = true;
      }
      if (isExpiredTs || isDeletedCode) {
        removed += 1;
      } else {
        kept.push(line);
      }
    }
    if (removed > 0) {
      const csvText = kept.length
        ? `\uFEFF${MANUAL_LL_CSV_HEADER}\r\n${kept.join('\r\n')}\r\n`
        : `\uFEFF${MANUAL_LL_CSV_HEADER}\r\n`;
      const tmpPath = `${csvPath}.${crypto.randomBytes(6).toString('hex')}.tmp`;
      fs.writeFileSync(tmpPath, Buffer.from(csvText, 'utf8'), { mode: 0o600 });
      fs.renameSync(tmpPath, csvPath);
    }
    return removed;
  }

  /**
   * Permanently deletes settled order records, PII, uploaded/result files, audit logs,
   * mock orders, and CSV rows older than maxAgeDays (default 7).
   * Preserves users, wallet_balance_inr, and wallet_transactions so accounting stays exact.
   * Leaves active unfulfilled orders (PENDING / PROCESSING / PAYMENT_SUBMITTED / SUBMISSION_FAILED) intact.
   */
  function purgeExpiredOrderData(maxAgeDays = config.orderRetentionDays ?? 7) {
    const days = Number(maxAgeDays);
    if (!Number.isFinite(days) || days <= 0) {
      return { disabled: true, deletedOrders: 0, deletedServiceOrders: 0, deletedResets: 0, deletedServiceAudit: 0, deletedMockOrders: 0, deletedCsvRows: 0, deletedFiles: 0, skippedActiveOrders: 0, skippedActiveServiceOrders: 0 };
    }
    const cutoffMs = Date.now() - days * 24 * 60 * 60 * 1000;
    const cutoffIso = new Date(cutoffMs).toISOString();
    const serviceFilesDir = path.join(config.dataDir, 'service_files');

    const filesToUnlink = [];
    const deletedOrderCodes = new Set();
    let deletedOrders = 0;
    let deletedServiceOrders = 0;
    let deletedResets = 0;
    let deletedServiceAudit = 0;
    let deletedMockOrders = 0;
    let skippedActiveOrders = 0;
    let skippedActiveServiceOrders = 0;

    runInTransaction(db, () => {
      const oldLlRows = db
        .prepare(
          `SELECT id, order_code, photo_path, screenshot_path FROM orders
           WHERE order_status IN ('AWAITING_PAYMENT', 'PAYMENT_REJECTED', 'COMPLETED', 'REJECTED', 'CANCELLED')
             AND updated_at < ?`
        )
        .all(cutoffIso);

      for (const r of oldLlRows) {
        if (r.order_code) deletedOrderCodes.add(r.order_code);
        if (r.photo_path) filesToUnlink.push({ dir: config.uploadsDir, name: r.photo_path });
        if (r.screenshot_path) filesToUnlink.push({ dir: config.screenshotsDir, name: r.screenshot_path });
      }
      if (oldLlRows.length > 0) {
        const delLl = db.prepare(
          `DELETE FROM orders
           WHERE order_status IN ('AWAITING_PAYMENT', 'PAYMENT_REJECTED', 'COMPLETED', 'REJECTED', 'CANCELLED')
             AND updated_at < ?`
        ).run(cutoffIso);
        deletedOrders = Number(delLl.changes || 0);
      }

      const delResets = db
        .prepare(
          `DELETE FROM password_reset_orders
           WHERE status IN ('AWAITING_PAYMENT', 'PAYMENT_REJECTED', 'SENT', 'REJECTED')
             AND updated_at < ?`
        )
        .run(cutoffIso);
      deletedResets = Number(delResets.changes || 0);

      const oldSvcRows = db
        .prepare(
          `SELECT id, order_code, file_path, response_json FROM service_orders
           WHERE status IN ('SUCCESS', 'FAILED', 'REFUNDED')
             AND updated_at < ?`
        )
        .all(cutoffIso);

      for (const r of oldSvcRows) {
        if (r.order_code) deletedOrderCodes.add(r.order_code);
        if (r.file_path) filesToUnlink.push({ dir: serviceFilesDir, name: r.file_path });
        if (r.response_json) {
          try {
            const parsed = JSON.parse(r.response_json);
            if (parsed && typeof parsed.preview_file_path === 'string' && parsed.preview_file_path) {
              filesToUnlink.push({ dir: serviceFilesDir, name: parsed.preview_file_path });
            }
          } catch {
            // Ignore unparseable JSON summary.
          }
        }
      }
      if (oldSvcRows.length > 0) {
        const delSvc = db.prepare(
          `DELETE FROM service_orders
           WHERE status IN ('SUCCESS', 'FAILED', 'REFUNDED')
             AND updated_at < ?`
        ).run(cutoffIso);
        deletedServiceOrders = Number(delSvc.changes || 0);
      }

      deletedServiceAudit = Number(
        db.prepare('DELETE FROM service_audit_logs WHERE created_at < ?').run(cutoffIso).changes || 0
      );
      deletedMockOrders = Number(
        db.prepare('DELETE FROM mock_primeapi_orders WHERE created_at < ?').run(cutoffIso).changes || 0
      );

      skippedActiveOrders = Number(
        db
          .prepare(
            `SELECT COUNT(*) AS cnt FROM orders
             WHERE order_status NOT IN ('AWAITING_PAYMENT', 'PAYMENT_REJECTED', 'COMPLETED', 'REJECTED', 'CANCELLED')
               AND updated_at < ?`
          )
          .get(cutoffIso)?.cnt || 0
      );
      skippedActiveServiceOrders = Number(
        db
          .prepare(
            `SELECT COUNT(*) AS cnt FROM service_orders
             WHERE status NOT IN ('SUCCESS', 'FAILED', 'REFUNDED')
               AND updated_at < ?`
          )
          .get(cutoffIso)?.cnt || 0
      );
    });

    // Unlink disk artifacts ONLY after DB transaction commits (strict path-traversal guard).
    let deletedFiles = 0;
    for (const f of filesToUnlink) {
      const safePath = resolveSafeFilePath(f.dir, f.name);
      if (!safePath) continue;
      try {
        fs.unlinkSync(safePath);
        deletedFiles += 1;
      } catch {
        // Ignore already removed file.
      }
    }

    let deletedCsvRows = 0;
    try {
      deletedCsvRows = pruneManualLlCsv({ cutoffMs, deletedOrderCodes });
    } catch (err) {
      console.error('[retention] Failed to prune manual LL CSV:', err?.message || err);
    }

    const totalRemoved =
      deletedOrders + deletedServiceOrders + deletedResets + deletedServiceAudit + deletedMockOrders + deletedCsvRows;
    if (totalRemoved > 0) {
      logAudit(db, {
        actorUserId: null,
        action: 'system.orders_retention_purged',
        entityType: 'retention',
        entityId: `${days}d`,
        ip: 'system',
        metadata: {
          days,
          deletedOrders,
          deletedServiceOrders,
          deletedResets,
          deletedServiceAudit,
          deletedMockOrders,
          deletedCsvRows,
          deletedFiles,
          skippedActiveOrders,
          skippedActiveServiceOrders,
        },
      });
    }

    return {
      disabled: false,
      days,
      deletedOrders,
      deletedServiceOrders,
      deletedResets,
      deletedServiceAudit,
      deletedMockOrders,
      deletedCsvRows,
      deletedFiles,
      skippedActiveOrders,
      skippedActiveServiceOrders,
    };
  }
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
    const isReset = /reset/i.test(String(typeLabel || ''));
    if (webPush && typeof webPush.notifyAdmins === 'function') {
      const amt = Number(amountInr || 0).toFixed(2);
      webPush
        .notifyAdmins({
          title: `New ${typeLabel || 'Payment Request'} — ₹${amt}`,
          body: `${refCode}${utr ? ` · UTR ${utr}` : ''}${reason ? ` · ${reason}` : ''}`,
          url: isReset ? '/admin?tab=resets' : '/admin?tab=queue',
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
            dedupeKey: utr ? `pay:${refCode}:${utr}` : `pay:${refCode}:init`,
            requestType: 'payment_request',
            emoji: '💳',
            title: 'NEW PAYMENT REQUEST',
            requestId: refCode,
            customerName: userName,
            customerMobile: userPhone,
            customerEmail: userEmail,
            service: typeLabel || (isReset ? 'Password Reset Payment' : 'LL Exam Payment'),
            status: 'Pending Verification',
            amountInr,
            utr,
            details: reason,
            source: 'Amar Sarathi Website',
            adminUrl: `${config.baseUrl}/admin?tab=${isReset ? 'resets' : 'queue'}`,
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

  function savePrivateFile(dir, buffer, ext) {
    fs.mkdirSync(dir, { recursive: true });
    const filename = `${crypto.randomUUID()}${ext}`;
    const fullPath = path.join(dir, filename);
    fs.writeFileSync(fullPath, buffer);
    return filename;
  }

  function resolveSafeFilePath(dir, filename) {
    if (!filename || typeof filename !== 'string') return null;
    const base = path.basename(filename);
    const fullPath = path.resolve(dir, base);
    if (!fullPath.startsWith(path.resolve(dir) + path.sep)) return null;
    return fs.existsSync(fullPath) ? fullPath : null;
  }

  function formatOrderForClient(row, { includeAdminFields = false, revealPassword = false } = {}) {
    if (!row) return null;
    const rawPassword = decryptText(row.ll_password_enc, config.dataEncryptionKey) || '';
    const base = {
      id: row.id,
      order_code: row.order_code,
      user_id: row.user_id,
      application_id: row.application_id,
      dob: row.dob,
      password_masked: maskSecret(rawPassword),
      state: row.state,
      has_photo: Boolean(row.photo_path),
      price_charged_inr: Number(row.price_charged_inr),
      payment_status: row.payment_status,
      payment_method: row.payment_method || 'upi_qr',
      utr: row.utr,
      payment_submitted_at: row.payment_submitted_at,
      payment_verified_at: row.payment_verified_at,
      payment_reject_reason: row.payment_reject_reason,
      has_receipt: Boolean(row.receipt_token),
      order_status: row.order_status,
      primeapi_order_id: row.primeapi_order_id,
      primeapi_remark: row.primeapi_remark,
      primeapi_message: row.primeapi_message,
      screenshot_available: Boolean(row.screenshot_available),
      primeapi_refunded: Boolean(row.primeapi_refunded),
      user_refunded: Boolean(row.user_refunded),
      last_status_check_at: row.last_status_check_at,
      processed_at: row.processed_at,
      created_at: row.created_at,
      updated_at: row.updated_at,
    };

    if (revealPassword) {
      base.password = rawPassword;
    }

    if (includeAdminFields) {
      base.user_name = row.user_name || null;
      base.user_email = row.user_email || null;
      base.user_phone = row.user_phone || null;
      base.wholesale_cost_inr =
        row.wholesale_cost_inr !== null && row.wholesale_cost_inr !== undefined
          ? Number(row.wholesale_cost_inr)
          : null;
      base.primeapi_ref_id = row.primeapi_ref_id;
      base.primeapi_served_by = row.primeapi_served_by;
      base.primeapi_last_error = row.primeapi_last_error;
      base.net_profit_inr =
        base.wholesale_cost_inr !== null
          ? Math.round((base.price_charged_inr - base.wholesale_cost_inr) * 100) / 100
          : null;
    }

    return base;
  }

  function formatResetForClient(row, { includeAdminFields = false } = {}) {
    if (!row) return null;
    const base = {
      id: row.id,
      reset_code: row.reset_code,
      order_id: row.order_id,
      order_code: row.order_code || null,
      user_id: row.user_id,
      application_id: row.application_id,
      price_charged_inr: Number(row.price_charged_inr),
      payment_status: row.payment_status,
      utr: row.utr,
      payment_submitted_at: row.payment_submitted_at,
      payment_verified_at: row.payment_verified_at,
      payment_reject_reason: row.payment_reject_reason,
      status: row.status,
      primeapi_message: row.primeapi_message,
      last_error: row.last_error,
      created_at: row.created_at,
      updated_at: row.updated_at,
    };
    if (includeAdminFields) {
      base.user_name = row.user_name || null;
      base.user_email = row.user_email || null;
      base.wholesale_cost_inr =
        row.wholesale_cost_inr !== null && row.wholesale_cost_inr !== undefined
          ? Number(row.wholesale_cost_inr)
          : null;
    }
    return base;
  }

  async function buildPaymentQrPayload({ refCode, amountInr, note, orderRow = null, customerName = 'Customer' }) {
    const settings = getSettings(db);

    if (payflow && payflow.enabled && orderRow && !String(refCode).startsWith('PR')) {
      let gatewayOrderNo = orderRow.gateway_order_no;
      let payUrl = orderRow.gateway_pay_url;
      let expiresAt = orderRow.gateway_expires_at;
      let upiUri = null;

      if (!gatewayOrderNo) {
        const pfRes = await payflow.createOrder({
          amountInr,
          note,
          customerName,
        });
        if (pfRes.ok && pfRes.data.order_no) {
          gatewayOrderNo = pfRes.data.order_no;
          payUrl = pfRes.data.pay_url;
          expiresAt = pfRes.data.expires_at;
          upiUri = pfRes.data.upi_intent;
          db.prepare(
            `UPDATE orders
             SET gateway_provider = 'payflow', gateway_order_no = ?, gateway_pay_url = ?, gateway_expires_at = ?, updated_at = ?
             WHERE id = ?`
          ).run(gatewayOrderNo, payUrl, expiresAt, new Date().toISOString(), orderRow.id);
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
          amountInr,
          txnRef: gatewayOrderNo || refCode,
          note,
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
        amount_inr: Number(amountInr),
        txn_ref: gatewayOrderNo || refCode,
        upi_uri: upiUri,
        qr_data_url: qrDataUrl,
      };
    }

    const upiUri = buildUpiPaymentUri({
      upiId: settings.upi_id,
      payeeName: settings.upi_payee_name,
      amountInr,
      txnRef: refCode,
      note,
    });
    const qrDataUrl = await generateQrDataUrl(upiUri, { width: 260 });
    return {
      provider: 'builtin',
      gateway_order_no: null,
      pay_url: null,
      expires_at: null,
      upi_id: settings.upi_id,
      payee_name: settings.upi_payee_name,
      amount_inr: Number(amountInr),
      txn_ref: refCode,
      upi_uri: upiUri,
      qr_data_url: qrDataUrl,
    };
  }

  function getLlExamMode() {
    const ov = getServiceOverrides(db).get('ll-exam-pass');
    const adminDisabled = ov ? Boolean(ov.admin_disabled) : false;
    const upstreamAvailable = ov ? Boolean(ov.upstream_available) : true;
    const fulfillmentMode = ov && ov.fulfillment_mode === 'manual' ? 'manual' : 'api';
    return {
      slug: 'll-exam-pass',
      adminDisabled,
      upstreamAvailable,
      fulfillmentMode,
      isEnabled: (fulfillmentMode === 'manual' || upstreamAvailable) && !adminDisabled,
    };
  }

  async function createOrder({ userId, applicationId, dob, llPassword, state, photo, ip }) {
    const llMode = getLlExamMode();
    if (!llMode.isEnabled) {
      return {
        ok: false,
        code: 403,
        error: llMode.adminDisabled
          ? 'LL Exam Pass service is temporarily paused by the administrator. Please check back soon.'
          : 'This service is temporarily unavailable right now. Please try again in a few minutes.',
      };
    }

    const isManualMode = llMode.fulfillmentMode === 'manual';
    const settings = getSettings(db);
    const userPrices = getUserServicePrices(db, userId);
    const priceInr = userPrices.has('ll-exam-pass')
      ? userPrices.get('ll-exam-pass')
      : settings.ll_exam_price_inr; // Server-enforced price (per-user override or global ₹100)
    const orderCode = generateOrderCode('LL');
    const now = new Date().toISOString();
    const encPass = encryptText(llPassword, config.dataEncryptionKey);

    let photoFilename = null;
    let photoMime = null;
    if (photo) {
      photoFilename = savePrivateFile(config.uploadsDir, photo.buffer, photo.ext);
      photoMime = photo.mimeType;
    }

    // Atomic duplicate check + wallet deduction + order creation (every order deducts from wallet balance).
    const created = runInTransaction(db, () => {
      const activeDup = db
        .prepare(
          `SELECT user_id, order_code, order_status FROM orders
           WHERE application_id = ?
             AND order_status IN ('PAYMENT_SUBMITTED', 'SUBMITTING', 'SUBMISSION_FAILED', 'PENDING', 'PROCESSING', 'COMPLETED')
           LIMIT 1`
        )
        .get(applicationId);
      if (activeDup) {
        return {
          ok: false,
          code: 409,
          error:
            activeDup.user_id === userId
              ? `An order (${activeDup.order_code}) for application ${applicationId} is already ${activeDup.order_status.replace(/_/g, ' ')}.`
              : 'An active or completed order for this application already exists.',
        };
      }

      // Only block on an unpaid legacy AWAITING_PAYMENT order if it belongs to the SAME user.
      const ownUnpaid = db
        .prepare(
          `SELECT order_code FROM orders
           WHERE application_id = ? AND user_id = ? AND order_status = 'AWAITING_PAYMENT'
           LIMIT 1`
        )
        .get(applicationId, userId);
      if (ownUnpaid) {
        return {
          ok: false,
          code: 409,
          error: `An unpaid order (${ownUnpaid.order_code}) for application ${applicationId} is already in My Orders. Open My Orders to pay it from your Wallet.`,
        };
      }

      let newBalance = null;
      if (priceInr > 0) {
        const deduct = db
          .prepare(
            `UPDATE users
             SET wallet_balance_inr = ROUND(wallet_balance_inr - ?, 2), updated_at = ?
             WHERE id = ? AND wallet_balance_inr >= ?`
          )
          .run(priceInr, now, userId, priceInr);
        if (deduct.changes !== 1) {
          const curRow = db.prepare('SELECT wallet_balance_inr FROM users WHERE id = ?').get(userId);
          const curBal = curRow ? Math.round(Number(curRow.wallet_balance_inr || 0) * 100) / 100 : 0;
          return {
            ok: false,
            code: 402,
            wallet_balance_inr: curBal,
            error: `Insufficient wallet balance (₹${curBal.toFixed(2)}). This order costs ₹${priceInr.toFixed(2)}. Add money (min ₹${settings.min_wallet_topup_inr.toFixed(2)}) in Wallet.`,
          };
        }
        const balRow = db.prepare('SELECT wallet_balance_inr FROM users WHERE id = ?').get(userId);
        newBalance = Math.round(Number(balRow.wallet_balance_inr) * 100) / 100;
      } else {
        const balRow = db.prepare('SELECT wallet_balance_inr FROM users WHERE id = ?').get(userId);
        newBalance = balRow ? Math.round(Number(balRow.wallet_balance_inr || 0) * 100) / 100 : 0;
      }

      const receiptToken = signPaymentReceiptToken(
        {
          orderCode,
          amountInr: priceInr,
          utr: `WALLET-${orderCode}`,
          verifiedAt: now,
        },
        config.qrSigningSecret
      );

      const manualMsg = isManualMode
        ? 'Order received! Your LL Exam application is queued and will be updated shortly.'
        : null;
      const info = db
        .prepare(
          `INSERT INTO orders
           (order_code, user_id, application_id, dob, ll_password_enc, state, photo_path, photo_mime,
            price_charged_inr, wholesale_cost_inr, payment_method, payment_status, payment_verified_at, payment_verified_by,
            receipt_token, order_status, primeapi_served_by, primeapi_message, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'wallet', ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          orderCode,
          userId,
          applicationId,
          dob,
          encPass,
          state,
          photoFilename,
          photoMime,
          priceInr,
          isManualMode ? 0 : null,
          PAYMENT_STATUS.VERIFIED,
          now,
          userId,
          receiptToken,
          isManualMode ? ORDER_STATUS.PENDING : ORDER_STATUS.PAYMENT_SUBMITTED,
          isManualMode ? 'MANUAL' : null,
          manualMsg,
          now,
          now
        );

      if (priceInr > 0) {
        db.prepare(
          `INSERT INTO wallet_transactions (user_id, type, amount_inr, balance_after_inr, ref_type, ref_code, note, created_at)
           VALUES (?, 'DEBIT_ORDER', ?, ?, 'order', ?, ?, ?)`
        ).run(userId, -priceInr, newBalance, orderCode, `Paid LL Exam order ${orderCode}`, now);
      }

      return { ok: true, id: info.lastInsertRowid, newBalance };
    });

    if (!created.ok) {
      if (photoFilename) {
        const orphan = resolveSafeFilePath(config.uploadsDir, photoFilename);
        if (orphan) {
          try {
            fs.unlinkSync(orphan);
          } catch {
            // Ignore cleanup failure.
          }
        }
      }
      return created;
    }

    logAudit(db, {
      actorUserId: userId,
      action: 'order.created',
      entityType: 'order',
      entityId: orderCode,
      ip,
      metadata: { state, priceInr, paymentMethod: 'wallet', hasPhoto: Boolean(photoFilename) },
    });
    if (priceInr > 0) {
      logAudit(db, {
        actorUserId: userId,
        action: 'order.paid_from_wallet',
        entityType: 'order',
        entityId: orderCode,
        ip,
        metadata: { amountInr: priceInr, newBalance: created.newBalance },
      });
    }

    if (isManualMode) {
      logAudit(db, {
        actorUserId: userId,
        action: 'order.manual_queued',
        entityType: 'order',
        entityId: orderCode,
        ip,
        metadata: { state, priceInr },
      });
      const latest = db.prepare('SELECT * FROM orders WHERE id = ?').get(created.id);
      const u = db.prepare('SELECT name, email, phone FROM users WHERE id = ? LIMIT 1').get(userId);
      let csvAttachment = null;
      try {
        const csvBuffer = recordManualLlSpreadsheetRow({
          createdAt: latest.created_at,
          orderCode,
          userName: u?.name || null,
          userEmail: u?.email || null,
          userPhone: u?.phone || null,
          applicationId,
          dob,
          state,
          priceInr,
          status: latest.order_status,
          hasPhoto: Boolean(photoFilename),
        });
        csvAttachment = {
          filename: MANUAL_LL_CSV_FILENAME,
          contentType: 'text/csv; charset=utf-8',
          content: csvBuffer,
        };
      } catch (err) {
        console.error('[exports] Failed to write manual LL CSV row:', err?.message || err);
      }

      if (webPush && typeof webPush.notifyAdmins === 'function') {
        webPush
          .notifyAdmins({
            title: `New Manual LL Exam Order — ₹${Number(priceInr || 0).toFixed(2)}`,
            body: `${orderCode} · ${state} · App ID ${applicationId}`,
            url: '/admin?tab=manual',
            tag: `sd-manual-${orderCode}`,
            kind: 'manual_order',
            urgent: true,
          })
          .catch(() => {});
      }

      if (telegram && telegram.enabled) {
        telegram
          .sendTelegramNotifications(
            {
              dedupeKey: `manual_ll:${orderCode}`,
              requestType: 'manual_order',
              emoji: '🔔',
              title: 'NEW MANUAL LL EXAM ORDER',
              requestId: orderCode,
              customerName: u?.name || null,
              customerMobile: u?.phone || null,
              customerEmail: u?.email || null,
              service: 'LL Exam Pass (Manual Desk)',
              status: 'Pending',
              amountInr: priceInr,
              state,
              details: `Application ID ${applicationId}`,
              source: 'Amar Sarathi Website',
              adminUrl: `${config.baseUrl}/admin?tab=manual`,
            },
            { background: true }
          )
          .catch(() => {});
      }

      if (mailer && mailer.enabled) {
        if (config.paymentApprovalEmail) {
          mailer
            .sendManualServiceAlertEmail({
              to: config.paymentApprovalEmail,
              eventLabel: 'New Manual LL Exam Order',
              serviceName: 'LL Exam Pass',
              orderCode,
              userName: u?.name || null,
              userEmail: u?.email || null,
              amountInr: priceInr,
              state,
              summarySafe: `App ID ${applicationId}`,
              adminUrl: `${config.baseUrl}/admin`,
              attachments: csvAttachment ? [csvAttachment] : [],
            })
            .catch((err) => console.error('[mailer] Manual LL alert error:', err?.message || err));
        }
        if (u?.email) {
          mailer
            .sendOrderUpdateEmail({
              to: u.email,
              userName: u.name || '',
              serviceName: 'LL Exam Pass',
              orderCode,
              statusLabel: 'Request Received — Pending',
              message: latest.primeapi_message || 'Order received! Your LL Exam application is queued and will be updated shortly.',
              amountInr: priceInr,
              state,
              portalUrl: `${config.baseUrl}/?tab=orders`,
              ctaLabel: 'Track Order Status',
            })
            .catch((err) => console.error('[mailer] Manual LL confirm error:', err?.message || err));
        }
      }
      return {
        ok: true,
        order: formatOrderForClient(latest),
        payment: null,
        wallet_balance_inr: created.newBalance,
        dispatch_error: null,
      };
    }

    // Immediately dispatch wallet-paid order to PrimeAPI.
    // Per PrimeAPI docs, 400/409/422 reject immediately with ₹0 charged upstream -> auto-refund wallet
    // so funds are never trapped and the user can fix details and resubmit.
    // Transient/admin-action errors (401/402/403/429/500/502/503) stay SUBMISSION_FAILED for admin retry.
    const dispatched = await dispatchOrderToPrimeApi(created.id, {
      actorUserId: userId,
      ip,
      allowRetry: false,
    });

    if (!dispatched.ok && [400, 409, 422].includes(dispatched.code)) {
      const refundedBalance = runInTransaction(db, () => {
        const refAt = new Date().toISOString();
        const upd = db
          .prepare(
            `UPDATE orders
             SET order_status = ?, payment_status = ?, user_refunded = 1, updated_at = ?
             WHERE id = ? AND order_status = ? AND payment_method = 'wallet' AND user_refunded = 0`
          )
          .run(ORDER_STATUS.CANCELLED, PAYMENT_STATUS.REFUNDED, refAt, created.id, ORDER_STATUS.SUBMISSION_FAILED);
        if (upd.changes !== 1) return created.newBalance;
        let balAfter = created.newBalance;
        if (priceInr > 0) {
          db.prepare(
            'UPDATE users SET wallet_balance_inr = ROUND(wallet_balance_inr + ?, 2), updated_at = ? WHERE id = ?'
          ).run(priceInr, refAt, userId);
          const balRow = db.prepare('SELECT wallet_balance_inr FROM users WHERE id = ?').get(userId);
          balAfter = Math.round(Number(balRow.wallet_balance_inr) * 100) / 100;
          db.prepare(
            `INSERT INTO wallet_transactions (user_id, type, amount_inr, balance_after_inr, ref_type, ref_code, note, created_at)
             VALUES (?, 'CREDIT_REFUND', ?, ?, 'order', ?, ?, ?)`
          ).run(userId, priceInr, balAfter, orderCode, `Auto-refund (${dispatched.code}) for ${orderCode}`, refAt);
        }
        return balAfter;
      });
      logAudit(db, {
        actorUserId: userId,
        action: 'order.submit_rejected_refunded',
        entityType: 'order',
        entityId: orderCode,
        ip,
        metadata: { code: dispatched.code, refundedInr: priceInr },
      });
      const latest = db.prepare('SELECT * FROM orders WHERE id = ?').get(created.id);
      return {
        ok: false,
        code: dispatched.code,
        error: formatUserFriendlyError({
          code: dispatched.code,
          rawMessage: dispatched.rawError || dispatched.error,
          refundInr: priceInr,
          kind: 'll_exam',
        }),
        order: formatOrderForClient(latest),
        wallet_balance_inr: refundedBalance,
      };
    }

    const latest = db.prepare('SELECT * FROM orders WHERE id = ?').get(created.id);
    if (telegram && telegram.enabled) {
      const u = db.prepare('SELECT name, email, phone FROM users WHERE id = ? LIMIT 1').get(userId);
      const isFailed = !dispatched.ok;
      telegram
        .sendTelegramNotifications(
          {
            dedupeKey: isFailed ? `ll_fail:${orderCode}` : `ll_order:${orderCode}`,
            requestType: isFailed ? 'submission_failed' : 'service_order',
            emoji: isFailed ? '🚨' : '🔔',
            title: isFailed ? 'LL EXAM DISPATCH FAILED' : 'NEW LL EXAM ORDER',
            requestId: orderCode,
            customerName: u?.name || null,
            customerMobile: u?.phone || null,
            customerEmail: u?.email || null,
            service: 'LL Exam Pass',
            status: isFailed ? 'SUBMISSION_FAILED (Needs Retry)' : (latest?.order_status || 'Pending'),
            amountInr: priceInr,
            state,
            details: isFailed ? (dispatched.error || 'Upstream dispatch failed') : `Application ID ${applicationId}`,
            source: 'Amar Sarathi Website',
            adminUrl: `${config.baseUrl}/admin?tab=queue`,
          },
          { background: true }
        )
        .catch(() => {});
    }
    return {
      ok: true,
      order: formatOrderForClient(latest),
      payment: null,
      wallet_balance_inr: created.newBalance,
      dispatch_error: dispatched.ok ? null : dispatched.error,
    };
  }

  function submitOrderUtr({ orderId, userId, utr, ip }) {
    const result = runInTransaction(db, () => {
      const order = db.prepare('SELECT * FROM orders WHERE id = ? AND user_id = ? LIMIT 1').get(orderId, userId);
      if (!order) {
        return { ok: false, code: 404, error: 'Order not found.' };
      }
      if (
        order.order_status !== ORDER_STATUS.AWAITING_PAYMENT &&
        order.order_status !== ORDER_STATUS.PAYMENT_REJECTED
      ) {
        return { ok: false, code: 409, error: 'Payment UTR cannot be changed for this order right now.' };
      }

      // Check global uniqueness across orders, password resets, and wallet top-ups to prevent UTR replay.
      const usedElsewhere = walletService
        ? walletService.isUtrUsedAnywhere(utr, { excludeOrderId: order.id })
        : Boolean(
            db.prepare('SELECT id FROM orders WHERE utr = ? AND id != ? LIMIT 1').get(utr, order.id) ||
              db.prepare('SELECT id FROM password_reset_orders WHERE utr = ? LIMIT 1').get(utr)
          );
      if (usedElsewhere) {
        return {
          ok: false,
          code: 409,
          error: 'This UTR / transaction reference has already been submitted on another order.',
        };
      }

      const now = new Date().toISOString();
      db.prepare(
        `UPDATE orders
         SET utr = ?, payment_status = ?, order_status = ?, payment_submitted_at = ?,
             payment_reject_reason = NULL, updated_at = ?
         WHERE id = ?`
      ).run(utr, PAYMENT_STATUS.SUBMITTED, ORDER_STATUS.PAYMENT_SUBMITTED, now, now, order.id);

      logAudit(db, {
        actorUserId: userId,
        action: 'order.utr_submitted',
        entityType: 'order',
        entityId: order.order_code,
        ip,
        metadata: { utr },
      });

      const updated = db.prepare('SELECT * FROM orders WHERE id = ?').get(order.id);
      return { ok: true, order: formatOrderForClient(updated) };
    });

    if (result.ok) {
      notifyPaymentApproval({
        typeLabel: 'LL Exam Order',
        refCode: result.order.order_code,
        amountInr: result.order.price_charged_inr,
        utr: result.order.utr,
        userId,
        reason: ip === 'payflow-webhook' ? 'Flagged for manual review by PayFlow webhook' : 'UTR submitted for verification',
      });
    }
    return result;
  }

  /**
   * Dispatches an already-verified order to PrimeAPI.
   * Uses atomic DB status transition -> SUBMITTING so double-clicks can never double-bill PrimeAPI.
   */
  async function dispatchOrderToPrimeApi(orderId, { actorUserId, ip, allowRetry = false }) {
    const allowedFrom = allowRetry
      ? [ORDER_STATUS.SUBMISSION_FAILED]
      : [ORDER_STATUS.PAYMENT_SUBMITTED];

    const claimed = runInTransaction(db, () => {
      const order = db.prepare('SELECT * FROM orders WHERE id = ? LIMIT 1').get(orderId);
      if (!order) return { error: 'Order not found.', code: 404 };
      if (!allowedFrom.includes(order.order_status)) {
        return {
          error: `Order is currently ${order.order_status} and cannot be submitted.`,
          code: 409,
        };
      }

      const now = new Date().toISOString();
      const receiptToken =
        order.receipt_token ||
        signPaymentReceiptToken(
          {
            orderCode: order.order_code,
            amountInr: order.price_charged_inr,
            utr: order.utr || 'ADMIN_APPROVED',
            verifiedAt: order.payment_verified_at || now,
          },
          config.qrSigningSecret
        );

      const res = db
        .prepare(
          `UPDATE orders
           SET payment_status = ?, order_status = ?,
               payment_verified_at = COALESCE(payment_verified_at, ?),
               payment_verified_by = COALESCE(payment_verified_by, ?),
               receipt_token = ?, primeapi_last_error = NULL, updated_at = ?
           WHERE id = ? AND order_status = ?`
        )
        .run(
          PAYMENT_STATUS.VERIFIED,
          ORDER_STATUS.SUBMITTING,
          now,
          actorUserId,
          receiptToken,
          now,
          order.id,
          order.order_status
        );
      if (res.changes !== 1) {
        return { error: 'Order was already claimed by another request.', code: 409 };
      }
      return { order: db.prepare('SELECT * FROM orders WHERE id = ?').get(order.id) };
    });

    if (claimed.error) {
      return { ok: false, code: claimed.code, error: claimed.error };
    }

    const order = claimed.order;
    const llPassword = decryptText(order.ll_password_enc, config.dataEncryptionKey);
    let photoDataUri = null;
    if (order.photo_path) {
      const safePath = resolveSafeFilePath(config.uploadsDir, order.photo_path);
      if (safePath) {
        const buf = fs.readFileSync(safePath);
        photoDataUri = `data:${order.photo_mime || 'image/jpeg'};base64,${buf.toString('base64')}`;
      }
    }

    const apiRes = await primeApi.submitLlExamPass({
      application_id: order.application_id,
      dob: order.dob,
      password: llPassword,
      state: order.state,
      photo: photoDataUri,
    });

    const now = new Date().toISOString();
    if (apiRes.ok) {
      const data = apiRes.data || {};
      const nextStatus =
        data.order_status === 'PROCESSING'
          ? ORDER_STATUS.PROCESSING
          : data.order_status === 'COMPLETED'
            ? ORDER_STATUS.COMPLETED
            : ORDER_STATUS.PENDING;

      db.prepare(
        `UPDATE orders
         SET order_status = ?, primeapi_order_id = ?, primeapi_ref_id = ?,
             primeapi_served_by = ?, wholesale_cost_inr = ?, primeapi_message = ?,
             primeapi_last_error = NULL, updated_at = ?
         WHERE id = ?`
      ).run(
        nextStatus,
        data.order_id || null,
        apiRes.ref_id || null,
        apiRes.served_by || null,
        apiRes.charged !== undefined ? Number(apiRes.charged) : null,
        apiRes.message || 'Submitted to PrimeAPI.',
        now,
        order.id
      );

      logAudit(db, {
        actorUserId,
        action: allowRetry ? 'admin.order_retry_submitted' : 'admin.payment_approved_submitted',
        entityType: 'order',
        entityId: order.order_code,
        ip,
        metadata: {
          primeapiOrderId: data.order_id || null,
          charged: apiRes.charged ?? null,
          orderedService: apiRes.ordered_service || null,
          servedBy: apiRes.served_by || null,
          mode: primeApi.mode,
        },
      });

      const updated = db
        .prepare(
          `SELECT o.*, u.name AS user_name, u.email AS user_email, u.phone AS user_phone
           FROM orders o JOIN users u ON u.id = o.user_id WHERE o.id = ?`
        )
        .get(order.id);
      return { ok: true, order: formatOrderForClient(updated, { includeAdminFields: true }) };
    }

    // Payment IS verified, but upstream submission failed (e.g., 402 low PrimeAPI balance, 503 busy, 409 dup, 422 format).
    // Keep order in SUBMISSION_FAILED so admin can top up / investigate and Retry without losing verified payment.
    db.prepare(
      `UPDATE orders
       SET order_status = ?, primeapi_last_error = ?, updated_at = ?
       WHERE id = ?`
    ).run(
      ORDER_STATUS.SUBMISSION_FAILED,
      `[${apiRes.code}] ${apiRes.message || 'PrimeAPI submission failed'}`,
      now,
      order.id
    );

    logAudit(db, {
      actorUserId,
      action: 'admin.primeapi_submit_failed',
      entityType: 'order',
      entityId: order.order_code,
      ip,
      metadata: { code: apiRes.code, message: apiRes.message },
    });

    const updated = db
      .prepare(
        `SELECT o.*, u.name AS user_name, u.email AS user_email, u.phone AS user_phone
         FROM orders o JOIN users u ON u.id = o.user_id WHERE o.id = ?`
      )
      .get(order.id);
    return {
      ok: false,
      code: apiRes.httpStatus || 502,
      rawError: apiRes.message || '',
      error: formatUserFriendlyError({
        code: apiRes.code,
        rawMessage: apiRes.message,
        heldForRetry: true,
        kind: 'll_exam',
      }),
      order: formatOrderForClient(updated, { includeAdminFields: true }),
    };
  }

  function rejectOrderPayment({ orderId, actorUserId, reason, ip }) {
    const cleanReason = String(reason || 'Payment UTR could not be verified.').trim().slice(0, 300);
    return runInTransaction(db, () => {
      const order = db.prepare('SELECT * FROM orders WHERE id = ? LIMIT 1').get(orderId);
      if (!order) return { ok: false, code: 404, error: 'Order not found.' };
      if (order.order_status !== ORDER_STATUS.PAYMENT_SUBMITTED) {
        return { ok: false, code: 409, error: 'Only orders awaiting payment review can be rejected.' };
      }
      const now = new Date().toISOString();
      db.prepare(
        `UPDATE orders
         SET payment_status = ?, order_status = ?, payment_reject_reason = ?, updated_at = ?
         WHERE id = ?`
      ).run(PAYMENT_STATUS.REJECTED, ORDER_STATUS.PAYMENT_REJECTED, cleanReason, now, order.id);

      logAudit(db, {
        actorUserId,
        action: 'admin.payment_rejected',
        entityType: 'order',
        entityId: order.order_code,
        ip,
        metadata: { reason: cleanReason },
      });

      const updated = db
        .prepare(
          `SELECT o.*, u.name AS user_name, u.email AS user_email, u.phone AS user_phone
           FROM orders o JOIN users u ON u.id = o.user_id WHERE o.id = ?`
        )
        .get(order.id);
      return { ok: true, order: formatOrderForClient(updated, { includeAdminFields: true }) };
    });
  }

  async function refreshOrderStatus(orderId, { force = false } = {}) {
    const order = db.prepare('SELECT * FROM orders WHERE id = ? LIMIT 1').get(orderId);
    if (!order) return { ok: false, code: 404, error: 'Order not found.' };
    if (!order.primeapi_order_id && order.primeapi_served_by === 'MANUAL') {
      return { ok: true, skipped: true, order: formatOrderForClient(order) };
    }
    if (!order.primeapi_order_id) {
      return { ok: false, code: 400, error: 'This order is still being queued. Please check back in a moment.' };
    }
    if (!ACTIVE_PRIMEAPI_STATUSES.includes(order.order_status)) {
      return { ok: true, skipped: true, order: formatOrderForClient(order) };
    }

    if (!force && order.last_status_check_at) {
      const elapsedMs = Date.now() - Date.parse(order.last_status_check_at);
      if (elapsedMs < config.manualStatusCooldownMs) {
        const waitSec = Math.ceil((config.manualStatusCooldownMs - elapsedMs) / 1000);
        return {
          ok: false,
          code: 429,
          error: `Status was checked recently. Please wait ${waitSec}s before checking again.`,
        };
      }
    }

    const apiRes = await primeApi.getLlExamPassStatus({ order_id: order.primeapi_order_id });
    const now = new Date().toISOString();
    db.prepare('UPDATE orders SET last_status_check_at = ?, updated_at = ? WHERE id = ?').run(
      now,
      now,
      order.id
    );

    if (!apiRes.ok) {
      const msg =
        apiRes.code === 410
          ? 'Live status history has expired (available for 7 days after completion).'
          : formatUserFriendlyError({ code: apiRes.code, rawMessage: apiRes.message, kind: 'll_exam' });
      return {
        ok: false,
        code: apiRes.httpStatus || 502,
        error: msg,
      };
    }

    const data = apiRes.data || {};
    const validStatuses = new Set(['PENDING', 'PROCESSING', 'COMPLETED', 'REJECTED']);
    const nextStatus = validStatuses.has(data.order_status) ? data.order_status : order.order_status;

    // Rejected order money MUST be refunded atomically to the user's wallet (idempotent, zero double-refund).
    let autoRefundedInr = 0;
    runInTransaction(db, () => {
      db.prepare(
        `UPDATE orders
         SET order_status = ?, primeapi_remark = ?, primeapi_message = ?,
             screenshot_available = ?, primeapi_refunded = ?,
             processed_at = COALESCE(?, processed_at),
             last_status_check_at = ?, updated_at = ?
         WHERE id = ?`
      ).run(
        nextStatus,
        typeof data.remark === 'string' ? data.remark : order.primeapi_remark,
        typeof data.message === 'string' ? data.message : order.primeapi_message,
        data.screenshot_available ? 1 : 0,
        data.refunded ? 1 : 0,
        data.processed_at || null,
        now,
        now,
        order.id
      );

      if (nextStatus === ORDER_STATUS.REJECTED) {
        const cur = db
          .prepare('SELECT user_id, order_code, price_charged_inr, payment_status, user_refunded FROM orders WHERE id = ?')
          .get(order.id);
        const amount = cur ? Math.round(Number(cur.price_charged_inr || 0) * 100) / 100 : 0;
        if (cur && !cur.user_refunded && cur.payment_status === PAYMENT_STATUS.VERIFIED && amount > 0) {
          const mark = db
            .prepare(
              `UPDATE orders SET user_refunded = 1, payment_status = ?, updated_at = ?
               WHERE id = ? AND user_refunded = 0 AND payment_status = ?`
            )
            .run(PAYMENT_STATUS.REFUNDED, now, order.id, PAYMENT_STATUS.VERIFIED);
          if (mark.changes === 1) {
            db.prepare(
              'UPDATE users SET wallet_balance_inr = ROUND(wallet_balance_inr + ?, 2), updated_at = ? WHERE id = ?'
            ).run(amount, now, cur.user_id);
            const balRow = db.prepare('SELECT wallet_balance_inr FROM users WHERE id = ?').get(cur.user_id);
            const newBal = Math.round(Number(balRow.wallet_balance_inr) * 100) / 100;
            db.prepare(
              `INSERT INTO wallet_transactions (user_id, type, amount_inr, balance_after_inr, ref_type, ref_code, note, created_at)
               VALUES (?, 'CREDIT_REFUND', ?, ?, 'order', ?, ?, ?)`
            ).run(cur.user_id, amount, newBal, cur.order_code, `Auto-refund for rejected order ${cur.order_code}`, now);
            autoRefundedInr = amount;
          }
        }
      }
    });

    if (autoRefundedInr > 0) {
      logAudit(db, {
        actorUserId: order.user_id,
        action: 'order.rejected_auto_refunded',
        entityType: 'order',
        entityId: order.order_code,
        metadata: { refundedInr: autoRefundedInr },
      });
    }

    if (nextStatus !== order.order_status) {
      logAudit(db, {
        actorUserId: order.user_id,
        action: 'order.status_updated',
        entityType: 'order',
        entityId: order.order_code,
        metadata: { from: order.order_status, to: nextStatus },
      });
    }

    // Eagerly persist proof screenshot locally upon COMPLETED so it remains downloadable even after upstream 7-day expiry.
    if (nextStatus === ORDER_STATUS.COMPLETED && !order.screenshot_path && data.screenshot_available !== false) {
      try {
        await getOrFetchScreenshot(order.id);
      } catch {
        // Non-fatal: retry in background poll if upstream returned transient 202.
      }
    }

    const updated = db
      .prepare(
        `SELECT o.*, u.name AS user_name, u.email AS user_email, u.phone AS user_phone
         FROM orders o JOIN users u ON u.id = o.user_id WHERE o.id = ?`
      )
      .get(order.id);
    if (
      telegram &&
      telegram.enabled &&
      order.order_status !== nextStatus &&
      (nextStatus === ORDER_STATUS.COMPLETED || nextStatus === ORDER_STATUS.REJECTED)
    ) {
      const isDone = nextStatus === ORDER_STATUS.COMPLETED;
      telegram
        .sendTelegramNotifications(
          {
            dedupeKey: `ll_status:${updated.order_code}:${nextStatus}`,
            requestType: 'order_outcome',
            emoji: isDone ? '✅' : '❌',
            title: isDone ? 'LL EXAM COMPLETED' : 'LL EXAM REJECTED',
            requestId: updated.order_code,
            customerName: updated.user_name || null,
            customerMobile: updated.user_phone || null,
            customerEmail: updated.user_email || null,
            service: 'LL Exam Pass',
            status: nextStatus,
            amountInr: updated.price_charged_inr,
            state: updated.state || null,
            details: updated.primeapi_message || (isDone ? 'Order completed successfully.' : 'Order rejected / refunded.'),
            source: 'Status Sync',
            adminUrl: `${config.baseUrl}/admin?tab=orders`,
          },
          { background: true }
        )
        .catch(() => {});
    }
    if (
      webPush &&
      typeof webPush.notifyUser === 'function' &&
      order.order_status !== nextStatus &&
      (nextStatus === ORDER_STATUS.COMPLETED || nextStatus === ORDER_STATUS.REJECTED)
    ) {
      webPush
        .notifyUser(updated.user_id, {
          title: nextStatus === ORDER_STATUS.COMPLETED ? `LL Exam Completed — ${updated.order_code}` : `LL Exam Rejected — ${updated.order_code}`,
          body: nextStatus === ORDER_STATUS.COMPLETED
            ? 'Your LL Exam order is complete. Open to view your proof screenshot.'
            : (updated.primeapi_message || 'Order rejected and refunded to your wallet.'),
          url: '/?tab=orders',
          tag: `sd-order-${updated.order_code}-${nextStatus}`,
          kind: 'order_update',
          urgent: true,
        })
        .catch(() => {});
    }
    return { ok: true, order: formatOrderForClient(updated) };
  }

  async function pollAllActiveOrders() {
    // Cap per sweep + gentle spacing to stay comfortably below upstream 120 req/min limit.
    const active = db
      .prepare(
        `SELECT id, last_status_check_at FROM orders
         WHERE order_status IN ('PENDING', 'PROCESSING') AND primeapi_order_id IS NOT NULL
         ORDER BY CASE WHEN order_status = 'PROCESSING' THEN 0 ELSE 1 END,
                  COALESCE(last_status_check_at, '1970-01-01') ASC
         LIMIT 25`
      )
      .all();

    let checked = 0;
    for (const row of active) {
      if (row.last_status_check_at) {
        const elapsed = Date.now() - Date.parse(row.last_status_check_at);
        if (elapsed < config.manualStatusCooldownMs) continue;
      }
      await refreshOrderStatus(row.id, { force: false }).catch(() => {});
      checked += 1;
      await new Promise((r) => setTimeout(r, 120));
    }

    // Also backfill proof screenshots for COMPLETED orders that are not yet persisted locally.
    const missingProofs = db
      .prepare(
        `SELECT id FROM orders
         WHERE order_status = 'COMPLETED' AND screenshot_available = 1
           AND screenshot_path IS NULL AND primeapi_order_id IS NOT NULL
         ORDER BY updated_at DESC LIMIT 5`
      )
      .all();
    for (const row of missingProofs) {
      await getOrFetchScreenshot(row.id).catch(() => {});
      await new Promise((r) => setTimeout(r, 120));
    }
    return { checked };
  }

  function cleanupExpiredPhotos(maxAgeDays = 7) {
    const cutoff = new Date(Date.now() - maxAgeDays * 24 * 60 * 60 * 1000).toISOString();
    const rows = db
      .prepare(
        `SELECT id, photo_path FROM orders
         WHERE photo_path IS NOT NULL
           AND order_status IN ('COMPLETED', 'REJECTED', 'CANCELLED')
           AND updated_at < ?`
      )
      .all(cutoff);
    let removed = 0;
    for (const row of rows) {
      const safePath = resolveSafeFilePath(config.uploadsDir, row.photo_path);
      if (safePath) {
        try {
          fs.unlinkSync(safePath);
        } catch {
          // Ignore already removed file.
        }
      }
      db.prepare('UPDATE orders SET photo_path = NULL, photo_mime = NULL WHERE id = ?').run(row.id);
      removed += 1;
    }
    return { removed };
  }

  async function getOrFetchScreenshot(orderId) {
    const order = db.prepare('SELECT * FROM orders WHERE id = ? LIMIT 1').get(orderId);
    if (!order) return { ok: false, code: 404, error: 'Order not found.' };

    if (order.screenshot_path) {
      const cached = resolveSafeFilePath(config.screenshotsDir, order.screenshot_path);
      if (cached) {
        try {
          const buffer = await fs.promises.readFile(cached);
          return {
            ok: true,
            mimeType: order.screenshot_mime || 'image/png',
            buffer,
            filename: `${order.order_code}-proof${extForMime(order.screenshot_mime)}`,
          };
        } catch {
          // Fall through to re-fetch if file disappeared on disk.
        }
      }
    }

    if (!order.primeapi_order_id) {
      return { ok: false, code: 400, error: 'This order is still being queued. Please check back in a moment.' };
    }
    if (order.order_status !== ORDER_STATUS.COMPLETED) {
      return {
        ok: false,
        code: order.order_status === ORDER_STATUS.REJECTED ? 400 : 202,
        error:
          order.order_status === ORDER_STATUS.REJECTED
            ? 'No screenshot is available for rejected orders.'
            : 'Screenshot is not ready yet. Please check back once completed.',
      };
    }

    const apiRes = await primeApi.getLlExamPassScreenshot({ order_id: order.primeapi_order_id });
    if (!apiRes.ok) {
      const msg =
        apiRes.code === 410
          ? 'Proof screenshot has expired (available for 7 days after completion).'
          : formatUserFriendlyError({ code: apiRes.code, rawMessage: apiRes.message, kind: 'll_exam' });
      return {
        ok: false,
        code: apiRes.httpStatus || 502,
        error: msg,
      };
    }

    const mimeType = apiRes.data?.mime_type;
    const b64 = apiRes.data?.screenshot_base64;
    if (!ALLOWED_SCREENSHOT_MIME_TYPES.includes(mimeType) || !b64) {
      return { ok: false, code: 502, error: 'Invalid screenshot format received from upstream.' };
    }

    const cleanedB64 = String(b64)
      .replace(/^data:(?:image\/(?:jpeg|png)|application\/pdf);base64,/i, '')
      .replace(/\s+/g, '');
    const buffer = Buffer.from(cleanedB64, 'base64');
    const isPng = buffer.length >= 8 && buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47 && buffer[4] === 0x0d && buffer[5] === 0x0a && buffer[6] === 0x1a && buffer[7] === 0x0a;
    const isJpeg = buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
    const isPdf = buffer.length >= 5 && buffer.subarray(0, 5).toString('ascii') === '%PDF-';
    const magicMatches =
      (mimeType === 'image/png' && isPng) ||
      (mimeType === 'image/jpeg' && isJpeg) ||
      (mimeType === 'application/pdf' && isPdf);
    if (!magicMatches) {
      return { ok: false, code: 502, error: 'Upstream screenshot content does not match declared file signature.' };
    }

    const filename = savePrivateFile(config.screenshotsDir, buffer, extForMime(mimeType));
    db.prepare(
      'UPDATE orders SET screenshot_path = ?, screenshot_mime = ?, screenshot_available = 1, updated_at = ? WHERE id = ?'
    ).run(filename, mimeType, new Date().toISOString(), order.id);

    return {
      ok: true,
      mimeType,
      buffer,
      filename: `${order.order_code}-proof${extForMime(mimeType)}`,
    };
  }

  async function createPasswordResetRequest({ orderId, userId, ip }) {
    const order = db
      .prepare('SELECT * FROM orders WHERE id = ? AND user_id = ? LIMIT 1')
      .get(orderId, userId);
    if (!order) return { ok: false, code: 404, error: 'Order not found.' };
    if (!ACTIVE_PRIMEAPI_STATUSES.includes(order.order_status) || !order.primeapi_order_id) {
      return {
        ok: false,
        code: 400,
        error: 'Password reset is only available while an order is PENDING or PROCESSING.',
      };
    }

    const istDay = getIstDateString();
    const settings = getSettings(db);
    const userPrices = getUserServicePrices(db, userId);
    const priceInr = userPrices.has('ll-exam-pass-password-reset')
      ? userPrices.get('ll-exam-pass-password-reset')
      : settings.password_reset_price_inr;
    const resetCode = generateOrderCode('PR');
    const now = new Date().toISOString();

    // Atomic 1x/day IST duplicate check + wallet deduction + insert (every order deducts from wallet balance).
    const createdReset = runInTransaction(db, () => {
      const existingToday = db
        .prepare(
          `SELECT reset_code, status FROM password_reset_orders
           WHERE application_id = ? AND ist_day = ?
             AND status IN ('AWAITING_PAYMENT', 'PAYMENT_SUBMITTED', 'SUBMITTING', 'SENT')
           LIMIT 1`
        )
        .get(order.application_id, istDay);
      if (existingToday) {
        return {
          ok: false,
          code: 429,
          error: `A password reset (${existingToday.reset_code}) already exists today (IST) for this application.`,
        };
      }

      let newBalance = null;
      if (priceInr > 0) {
        const deduct = db
          .prepare(
            `UPDATE users
             SET wallet_balance_inr = ROUND(wallet_balance_inr - ?, 2), updated_at = ?
             WHERE id = ? AND wallet_balance_inr >= ?`
          )
          .run(priceInr, now, userId, priceInr);
        if (deduct.changes !== 1) {
          const curRow = db.prepare('SELECT wallet_balance_inr FROM users WHERE id = ?').get(userId);
          const curBal = curRow ? Math.round(Number(curRow.wallet_balance_inr || 0) * 100) / 100 : 0;
          return {
            ok: false,
            code: 402,
            wallet_balance_inr: curBal,
            error: `Insufficient wallet balance (₹${curBal.toFixed(2)}). SMS Password Reset costs ₹${priceInr.toFixed(2)}. Add money (min ₹${settings.min_wallet_topup_inr.toFixed(2)}) in Wallet.`,
          };
        }
        const balRow = db.prepare('SELECT wallet_balance_inr FROM users WHERE id = ?').get(userId);
        newBalance = Math.round(Number(balRow.wallet_balance_inr) * 100) / 100;
      } else {
        const balRow = db.prepare('SELECT wallet_balance_inr FROM users WHERE id = ?').get(userId);
        newBalance = balRow ? Math.round(Number(balRow.wallet_balance_inr || 0) * 100) / 100 : 0;
      }

      const info = db
        .prepare(
          `INSERT INTO password_reset_orders
           (reset_code, order_id, user_id, application_id, ist_day, price_charged_inr, payment_status,
            payment_verified_at, payment_verified_by, status, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          resetCode,
          order.id,
          userId,
          order.application_id,
          istDay,
          priceInr,
          PAYMENT_STATUS.VERIFIED,
          now,
          userId,
          RESET_STATUS.PAYMENT_SUBMITTED,
          now,
          now
        );

      if (priceInr > 0) {
        db.prepare(
          `INSERT INTO wallet_transactions (user_id, type, amount_inr, balance_after_inr, ref_type, ref_code, note, created_at)
           VALUES (?, 'DEBIT_RESET', ?, ?, 'password_reset', ?, ?, ?)`
        ).run(userId, -priceInr, newBalance, resetCode, `Password reset SMS for ${order.order_code}`, now);
      }

      return { ok: true, id: info.lastInsertRowid, newBalance };
    });

    if (!createdReset.ok) return createdReset;

    logAudit(db, {
      actorUserId: userId,
      action: 'password_reset.requested',
      entityType: 'password_reset',
      entityId: resetCode,
      ip,
      metadata: { orderCode: order.order_code, priceInr, paymentMethod: 'wallet' },
    });

    // Immediately dispatch wallet-paid password reset SMS via PrimeAPI.
    // Per PrimeAPI docs, 400/422/429/503 do NOT charge upstream -> auto-refund wallet immediately.
    const sent = await approveAndSendPasswordReset(createdReset.id, {
      actorUserId: userId,
      ip,
      allowRetry: false,
    });

    if (!sent.ok && [400, 422, 429, 503].includes(sent.code)) {
      const refundedBalance = runInTransaction(db, () => {
        const refAt = new Date().toISOString();
        const upd = db
          .prepare(
            `UPDATE password_reset_orders
             SET status = ?, payment_status = ?, updated_at = ?
             WHERE id = ? AND status = ?`
          )
          .run(RESET_STATUS.REJECTED, PAYMENT_STATUS.REFUNDED, refAt, createdReset.id, RESET_STATUS.SUBMISSION_FAILED);
        if (upd.changes !== 1) return createdReset.newBalance;
        let balAfter = createdReset.newBalance;
        if (priceInr > 0) {
          db.prepare(
            'UPDATE users SET wallet_balance_inr = ROUND(wallet_balance_inr + ?, 2), updated_at = ? WHERE id = ?'
          ).run(priceInr, refAt, userId);
          const balRow = db.prepare('SELECT wallet_balance_inr FROM users WHERE id = ?').get(userId);
          balAfter = Math.round(Number(balRow.wallet_balance_inr) * 100) / 100;
          db.prepare(
            `INSERT INTO wallet_transactions (user_id, type, amount_inr, balance_after_inr, ref_type, ref_code, note, created_at)
             VALUES (?, 'CREDIT_REFUND', ?, ?, 'password_reset', ?, ?, ?)`
          ).run(userId, priceInr, balAfter, resetCode, `Auto-refund (${sent.code}) for ${resetCode}`, refAt);
        }
        return balAfter;
      });
      logAudit(db, {
        actorUserId: userId,
        action: 'password_reset.failed_refunded',
        entityType: 'password_reset',
        entityId: resetCode,
        ip,
        metadata: { code: sent.code, refundedInr: priceInr },
      });
      const latest = db
        .prepare('SELECT r.*, o.order_code FROM password_reset_orders r JOIN orders o ON o.id = r.order_id WHERE r.id = ?')
        .get(createdReset.id);
      return {
        ok: false,
        code: sent.code,
        error: formatUserFriendlyError({
          code: sent.code,
          rawMessage: sent.rawError || sent.error,
          refundInr: priceInr,
          kind: 'll_reset',
        }),
        reset: formatResetForClient(latest),
        wallet_balance_inr: refundedBalance,
      };
    }

    const latest = db
      .prepare('SELECT r.*, o.order_code FROM password_reset_orders r JOIN orders o ON o.id = r.order_id WHERE r.id = ?')
      .get(createdReset.id);

    return {
      ok: true,
      reset: formatResetForClient(latest),
      payment: null,
      wallet_balance_inr: createdReset.newBalance,
      dispatch_error: sent.ok ? null : sent.error,
    };
  }

  function submitPasswordResetUtr({ resetId, userId, utr, ip }) {
    const result = runInTransaction(db, () => {
      const reset = db
        .prepare('SELECT * FROM password_reset_orders WHERE id = ? AND user_id = ? LIMIT 1')
        .get(resetId, userId);
      if (!reset) return { ok: false, code: 404, error: 'Password reset request not found.' };
      if (
        reset.status !== RESET_STATUS.AWAITING_PAYMENT &&
        reset.status !== RESET_STATUS.PAYMENT_REJECTED
      ) {
        return { ok: false, code: 409, error: 'UTR cannot be changed for this request.' };
      }

      const usedElsewhere = walletService
        ? walletService.isUtrUsedAnywhere(utr, { excludeResetId: reset.id })
        : Boolean(
            db.prepare('SELECT id FROM orders WHERE utr = ? LIMIT 1').get(utr) ||
              db.prepare('SELECT id FROM password_reset_orders WHERE utr = ? AND id != ? LIMIT 1').get(utr, reset.id)
          );
      if (usedElsewhere) {
        return { ok: false, code: 409, error: 'This UTR has already been used on another payment.' };
      }

      const now = new Date().toISOString();
      db.prepare(
        `UPDATE password_reset_orders
         SET utr = ?, payment_status = ?, status = ?, payment_submitted_at = ?, payment_reject_reason = NULL, updated_at = ?
         WHERE id = ?`
      ).run(utr, PAYMENT_STATUS.SUBMITTED, RESET_STATUS.PAYMENT_SUBMITTED, now, now, reset.id);

      logAudit(db, {
        actorUserId: userId,
        action: 'password_reset.utr_submitted',
        entityType: 'password_reset',
        entityId: reset.reset_code,
        ip,
        metadata: { utr },
      });

      const updated = db
        .prepare('SELECT r.*, o.order_code FROM password_reset_orders r JOIN orders o ON o.id = r.order_id WHERE r.id = ?')
        .get(reset.id);
      return { ok: true, reset: formatResetForClient(updated) };
    });

    if (result.ok) {
      notifyPaymentApproval({
        typeLabel: 'Password Reset',
        refCode: result.reset.reset_code,
        amountInr: result.reset.price_charged_inr,
        utr: result.reset.utr,
        userId,
        reason: 'UTR submitted for verification',
      });
    }
    return result;
  }

  async function approveAndSendPasswordReset(resetId, { actorUserId, ip, allowRetry = false }) {
    const allowedFrom = allowRetry
      ? [RESET_STATUS.SUBMISSION_FAILED]
      : [RESET_STATUS.PAYMENT_SUBMITTED];

    const claimed = runInTransaction(db, () => {
      const reset = db
        .prepare(
          `SELECT r.*, o.primeapi_order_id, o.order_code
           FROM password_reset_orders r JOIN orders o ON o.id = r.order_id
           WHERE r.id = ? LIMIT 1`
        )
        .get(resetId);
      if (!reset) return { error: 'Password reset request not found.', code: 404 };
      if (!allowedFrom.includes(reset.status)) {
        return { error: `Request is currently ${reset.status} and cannot be sent.`, code: 409 };
      }
      const now = new Date().toISOString();
      const res = db
        .prepare(
          `UPDATE password_reset_orders
           SET payment_status = ?, status = ?,
               payment_verified_at = COALESCE(payment_verified_at, ?),
               payment_verified_by = COALESCE(payment_verified_by, ?),
               last_error = NULL, updated_at = ?
           WHERE id = ? AND status = ?`
        )
        .run(
          PAYMENT_STATUS.VERIFIED,
          RESET_STATUS.SUBMITTING,
          now,
          actorUserId,
          now,
          reset.id,
          reset.status
        );
      if (res.changes !== 1) return { error: 'Request already claimed.', code: 409 };
      return { reset };
    });

    if (claimed.error) return { ok: false, code: claimed.code, error: claimed.error };

    const reset = claimed.reset;
    const apiRes = await primeApi.resetLlExamPassPassword({
      order_id: reset.primeapi_order_id || reset.application_id,
    });
    const now = new Date().toISOString();

    if (apiRes.ok) {
      db.prepare(
        `UPDATE password_reset_orders
         SET status = ?, primeapi_ref_id = ?, wholesale_cost_inr = ?, primeapi_message = ?, last_error = NULL, updated_at = ?
         WHERE id = ?`
      ).run(
        RESET_STATUS.SENT,
        apiRes.ref_id || null,
        apiRes.charged !== undefined ? Number(apiRes.charged) : null,
        apiRes.message || 'Password reset SMS sent.',
        now,
        reset.id
      );

      logAudit(db, {
        actorUserId,
        action: 'admin.password_reset_sent',
        entityType: 'password_reset',
        entityId: reset.reset_code,
        ip,
      });

      if (telegram && telegram.enabled) {
        telegram
          .sendTelegramNotifications(
            {
              dedupeKey: `reset_sent:${reset.reset_code}`,
              requestType: 'order_outcome',
              emoji: '✅',
              title: 'PASSWORD RESET SENT',
              requestId: reset.reset_code,
              customerName: updated?.user_name || null,
              customerEmail: updated?.user_email || null,
              service: 'LL Exam Password Reset',
              status: 'SENT',
              details: `Application ID ${reset.application_id}`,
              source: 'Admin Console',
              adminUrl: `${config.baseUrl}/admin?tab=resets`,
            },
            { background: true }
          )
          .catch(() => {});
      }
      if (webPush && typeof webPush.notifyUser === 'function' && reset.user_id) {
        webPush
          .notifyUser(reset.user_id, {
            title: `Password Reset Sent — ${reset.reset_code}`,
            body: `A new LL password was sent for App ID ${reset.application_id}.`,
            url: '/?tab=resets',
            tag: `sd-reset-sent-${reset.reset_code}`,
            kind: 'order_update',
            urgent: false,
          })
          .catch(() => {});
      }

      const updated = db
        .prepare(
          `SELECT r.*, o.order_code, u.name AS user_name, u.email AS user_email
           FROM password_reset_orders r JOIN orders o ON o.id = r.order_id JOIN users u ON u.id = r.user_id
           WHERE r.id = ?`
        )
        .get(reset.id);
      return { ok: true, reset: formatResetForClient(updated, { includeAdminFields: true }) };
    }

    db.prepare(
      `UPDATE password_reset_orders SET status = ?, last_error = ?, updated_at = ? WHERE id = ?`
    ).run(
      RESET_STATUS.SUBMISSION_FAILED,
      `[${apiRes.code}] ${apiRes.message || 'Password reset failed.'}`,
      now,
      reset.id
    );
    return {
      ok: false,
      code: apiRes.httpStatus || 502,
      rawError: apiRes.message || '',
      error: formatUserFriendlyError({
        code: apiRes.code,
        rawMessage: apiRes.message,
        heldForRetry: true,
        kind: 'll_reset',
      }),
    };
  }

  function rejectPasswordResetPayment({ resetId, actorUserId, reason, ip }) {
    const cleanReason = String(reason || 'Payment UTR could not be verified.').trim().slice(0, 300);
    return runInTransaction(db, () => {
      const reset = db.prepare('SELECT * FROM password_reset_orders WHERE id = ? LIMIT 1').get(resetId);
      if (!reset) return { ok: false, code: 404, error: 'Request not found.' };
      if (reset.status !== RESET_STATUS.PAYMENT_SUBMITTED) {
        return { ok: false, code: 409, error: 'Only requests awaiting payment review can be rejected.' };
      }
      const now = new Date().toISOString();
      db.prepare(
        `UPDATE password_reset_orders
         SET payment_status = ?, status = ?, payment_reject_reason = ?, updated_at = ?
         WHERE id = ?`
      ).run(PAYMENT_STATUS.REJECTED, RESET_STATUS.PAYMENT_REJECTED, cleanReason, now, reset.id);

      logAudit(db, {
        actorUserId,
        action: 'admin.password_reset_rejected',
        entityType: 'password_reset',
        entityId: reset.reset_code,
        ip,
        metadata: { reason: cleanReason },
      });
      return { ok: true };
    });
  }

  function getReceiptDetails(order) {
    if (!order.receipt_token) return null;
    return {
      order_code: order.order_code,
      amount_inr: Number(order.price_charged_inr),
      utr: order.utr,
      verified_at: order.payment_verified_at,
      receipt_token: order.receipt_token,
    };
  }

  /**
   * Pays an unpaid LL Exam order atomically from the user's verified wallet balance
   * and immediately dispatches it to PrimeAPI.
   */
  async function payOrderFromWallet({ orderId, userId, ip }) {
    const claimed = runInTransaction(db, () => {
      const order = db
        .prepare('SELECT * FROM orders WHERE id = ? AND user_id = ? LIMIT 1')
        .get(orderId, userId);
      if (!order) return { ok: false, code: 404, error: 'Order not found.' };
      if (
        order.order_status !== ORDER_STATUS.AWAITING_PAYMENT &&
        order.order_status !== ORDER_STATUS.PAYMENT_REJECTED
      ) {
        return { ok: false, code: 409, error: 'This order cannot be paid from wallet right now.' };
      }

      // Prevent double-billing PrimeAPI if another paid/active/completed order already exists for this application.
      const dupActive = db
        .prepare(
          `SELECT user_id, order_code FROM orders
           WHERE application_id = ? AND id != ?
             AND order_status IN ('PAYMENT_SUBMITTED', 'SUBMITTING', 'SUBMISSION_FAILED', 'PENDING', 'PROCESSING', 'COMPLETED')
           LIMIT 1`
        )
        .get(order.application_id, order.id);
      if (dupActive) {
        return {
          ok: false,
          code: 409,
          error:
            dupActive.user_id === userId
              ? `An active order (${dupActive.order_code}) for application ${order.application_id} already exists.`
              : 'An active or completed order for this application already exists.',
        };
      }

      const amount = Math.round(Number(order.price_charged_inr) * 100) / 100;
      const now = new Date().toISOString();
      const deduct = db
        .prepare(
          `UPDATE users
           SET wallet_balance_inr = ROUND(wallet_balance_inr - ?, 2), updated_at = ?
           WHERE id = ? AND wallet_balance_inr >= ?`
        )
        .run(amount, now, userId, amount);

      if (deduct.changes !== 1) {
        return {
          ok: false,
          code: 402,
          error: `Insufficient wallet balance. Add money (min ₹${getSettings(db).min_wallet_topup_inr.toFixed(2)}) in Wallet — every order deducts from your wallet balance.`,
        };
      }

      const balRow = db.prepare('SELECT wallet_balance_inr FROM users WHERE id = ?').get(userId);
      const newBalance = Math.round(Number(balRow.wallet_balance_inr) * 100) / 100;

      const receiptToken = signPaymentReceiptToken(
        {
          orderCode: order.order_code,
          amountInr: amount,
          utr: `WALLET-${order.order_code}`,
          verifiedAt: now,
        },
        config.qrSigningSecret
      );

      const orderUpd = db.prepare(
        `UPDATE orders
         SET payment_method = 'wallet', payment_status = ?, order_status = ?,
             payment_verified_at = ?, receipt_token = ?, payment_reject_reason = NULL, updated_at = ?
         WHERE id = ? AND order_status IN ('AWAITING_PAYMENT', 'PAYMENT_REJECTED')`
      ).run(PAYMENT_STATUS.VERIFIED, ORDER_STATUS.PAYMENT_SUBMITTED, now, receiptToken, now, order.id);
      if (orderUpd.changes !== 1) {
        throw new Error('ORDER_STATE_CONFLICT');
      }

      db.prepare(
        `INSERT INTO wallet_transactions (user_id, type, amount_inr, balance_after_inr, ref_type, ref_code, note, created_at)
         VALUES (?, 'DEBIT_ORDER', ?, ?, 'order', ?, ?, ?)`
      ).run(userId, -amount, newBalance, order.order_code, `Paid LL Exam order ${order.order_code}`, now);

      logAudit(db, {
        actorUserId: userId,
        action: 'order.paid_from_wallet',
        entityType: 'order',
        entityId: order.order_code,
        ip,
        metadata: { amountInr: amount, newBalance },
      });

      return { ok: true, orderId: order.id, newBalance };
    });

    if (!claimed.ok) return claimed;

    const dispatched = await dispatchOrderToPrimeApi(claimed.orderId, {
      actorUserId: userId,
      ip,
      allowRetry: false,
    });

    const latest = db.prepare('SELECT * FROM orders WHERE id = ?').get(claimed.orderId);
    return {
      ok: dispatched.ok,
      code: dispatched.code,
      error: dispatched.error,
      order: formatOrderForClient(latest),
      wallet_balance_inr: claimed.newBalance,
    };
  }

  function completeOrderManually({ orderId, actorUserId, message, screenshotDataUri, ip }) {
    const cleanMsg = String(message || 'Completed manually by admin.').trim().slice(0, 500);
    let uploaded = null;
    if (screenshotDataUri) {
      const checked = validatePhotoDataUri(screenshotDataUri);
      if (!checked.ok) return { ok: false, code: 422, error: checked.error };
      uploaded = checked.value;
    }

    let notifyMeta = null;
    const res = runInTransaction(db, () => {
      const order = db.prepare('SELECT * FROM orders WHERE id = ? LIMIT 1').get(orderId);
      if (!order) return { ok: false, code: 404, error: 'Order not found.' };
      const completable = new Set([
        ORDER_STATUS.PAYMENT_SUBMITTED,
        ORDER_STATUS.SUBMISSION_FAILED,
        ORDER_STATUS.PENDING,
        ORDER_STATUS.PROCESSING,
      ]);
      if (!completable.has(order.order_status)) {
        return {
          ok: false,
          code: 409,
          error: `Order is currently ${order.order_status} and cannot be manually completed.`,
        };
      }

      const now = new Date().toISOString();
      let screenshotPath = order.screenshot_path;
      let screenshotMime = order.screenshot_mime;
      let screenshotAvail = order.screenshot_available ? 1 : 0;
      if (uploaded) {
        screenshotPath = savePrivateFile(config.screenshotsDir, uploaded.buffer, uploaded.ext);
        screenshotMime = uploaded.mimeType;
        screenshotAvail = 1;
      }

      const upd = db
        .prepare(
          `UPDATE orders
           SET order_status = ?, screenshot_available = ?, screenshot_path = ?, screenshot_mime = ?,
               primeapi_served_by = 'MANUAL', primeapi_message = ?, wholesale_cost_inr = COALESCE(wholesale_cost_inr, 0),
               processed_at = ?, updated_at = ?
           WHERE id = ? AND order_status IN ('PAYMENT_SUBMITTED', 'SUBMISSION_FAILED', 'PENDING', 'PROCESSING')`
        )
        .run(ORDER_STATUS.COMPLETED, screenshotAvail, screenshotPath, screenshotMime, cleanMsg, now, now, order.id);
      if (upd.changes !== 1) {
        return { ok: false, code: 409, error: 'Order status already changed.' };
      }

      logAudit(db, {
        actorUserId,
        action: 'admin.order_manual_completed',
        entityType: 'order',
        entityId: order.order_code,
        ip,
        metadata: { hasScreenshot: Boolean(uploaded), hadUpstreamId: Boolean(order.primeapi_order_id) },
      });

      const updated = db
        .prepare(
          `SELECT o.*, u.name AS user_name, u.email AS user_email, u.phone AS user_phone
           FROM orders o JOIN users u ON u.id = o.user_id WHERE o.id = ?`
        )
        .get(order.id);
      notifyMeta = {
        userId: updated.user_id,
        userEmail: updated.user_email,
        userName: updated.user_name,
        serviceSlug: 'll-exam-pass',
        serviceName: 'LL Exam Pass',
        orderCode: updated.order_code,
        statusLabel: 'Completed',
        message: cleanMsg,
        amountInr: Number(updated.price_charged_inr || 0) > 0 ? Number(updated.price_charged_inr) : null,
        ctaLabel: screenshotAvail ? 'View & Download Screenshot' : 'View Order Status',
      };
      return { ok: true, order: formatOrderForClient(updated, { includeAdminFields: true }) };
    });
    if (res.ok && notifyMeta && telegram && telegram.enabled) {
      telegram
        .sendTelegramNotifications(
          {
            dedupeKey: `ll_man_done:${notifyMeta.orderCode}`,
            requestType: 'order_outcome',
            emoji: '✅',
            title: 'LL EXAM COMPLETED (MANUAL)',
            requestId: notifyMeta.orderCode,
            customerName: notifyMeta.userName || null,
            customerEmail: notifyMeta.userEmail || null,
            service: 'LL Exam Pass',
            status: 'Completed',
            amountInr: notifyMeta.amountInr,
            details: notifyMeta.message,
            source: 'Admin Console',
            adminUrl: `${config.baseUrl}/admin?tab=orders`,
          },
          { background: true }
        )
        .catch(() => {});
    }
    if (res.ok && notifyMeta && webPush && typeof webPush.notifyUser === 'function' && notifyMeta.userId) {
      webPush
        .notifyUser(notifyMeta.userId, {
          title: `LL Exam Completed — ${notifyMeta.orderCode}`,
          body: notifyMeta.message,
          url: '/?tab=orders',
          tag: `sd-order-done-${notifyMeta.orderCode}`,
          kind: 'order_update',
          urgent: true,
        })
        .catch(() => {});
    }
    if (res.ok && notifyMeta && mailer && mailer.enabled && notifyMeta.userEmail) {
      mailer
        .sendOrderUpdateEmail({
          to: notifyMeta.userEmail,
          userName: notifyMeta.userName,
          serviceName: notifyMeta.serviceName,
          orderCode: notifyMeta.orderCode,
          statusLabel: notifyMeta.statusLabel,
          message: notifyMeta.message,
          amountInr: notifyMeta.amountInr,
          portalUrl: `${config.baseUrl}/?tab=orders`,
          ctaLabel: notifyMeta.ctaLabel,
        })
        .catch((err) => console.error('[mailer] Order update email error:', err?.message || err));
    }
    return res;
  }

  function rejectOrderManually({ orderId, actorUserId, reason, screenshotDataUri = null, ip }) {
    const cleanReason = String(reason || 'Rejected manually by admin.').trim().slice(0, 300);
    let uploaded = null;
    if (screenshotDataUri) {
      const checked = validatePhotoDataUri(screenshotDataUri);
      if (!checked.ok) return { ok: false, code: 422, error: checked.error };
      uploaded = checked.value;
    }
    let notifyMeta = null;
    const res = runInTransaction(db, () => {
      const order = db.prepare('SELECT * FROM orders WHERE id = ? LIMIT 1').get(orderId);
      if (!order) return { ok: false, code: 404, error: 'Order not found.' };
      const rejectable = new Set([
        ORDER_STATUS.PENDING,
        ORDER_STATUS.PROCESSING,
        ORDER_STATUS.SUBMISSION_FAILED,
        ORDER_STATUS.PAYMENT_SUBMITTED,
      ]);
      if (!rejectable.has(order.order_status)) {
        return {
          ok: false,
          code: 409,
          error: `Order is currently ${order.order_status} and cannot be manually rejected.`,
        };
      }

      let screenshotFilename = order.screenshot_path;
      let screenshotMime = order.screenshot_mime;
      let screenshotAvail = order.screenshot_available ? 1 : 0;
      if (uploaded) {
        screenshotFilename = savePrivateFile(config.screenshotsDir, uploaded.buffer, uploaded.ext);
        screenshotMime = uploaded.mimeType;
        screenshotAvail = 1;
      }

      const now = new Date().toISOString();
      const price = Math.round(Number(order.price_charged_inr || 0) * 100) / 100;
      const shouldRefund =
        order.payment_method === 'wallet' &&
        order.payment_status === PAYMENT_STATUS.VERIFIED &&
        !order.user_refunded &&
        price > 0;

      const upd = db
        .prepare(
          `UPDATE orders
           SET order_status = ?, payment_status = ?, user_refunded = ?, primeapi_served_by = 'MANUAL',
               primeapi_remark = ?, primeapi_message = ?,
               screenshot_path = ?, screenshot_mime = ?, screenshot_available = ?,
               processed_at = ?, updated_at = ?
           WHERE id = ? AND order_status IN ('PENDING', 'PROCESSING', 'SUBMISSION_FAILED', 'PAYMENT_SUBMITTED')`
        )
        .run(
          ORDER_STATUS.REJECTED,
          shouldRefund ? PAYMENT_STATUS.REFUNDED : order.payment_status,
          shouldRefund ? 1 : order.user_refunded,
          cleanReason,
          shouldRefund ? `${cleanReason} — ₹${price.toFixed(2)} refunded to your wallet.` : cleanReason,
          screenshotFilename,
          screenshotMime,
          screenshotAvail,
          now,
          now,
          order.id
        );
      if (upd.changes !== 1) {
        return { ok: false, code: 409, error: 'Order status already changed.' };
      }

      let newBalance = null;
      if (shouldRefund && walletService) {
        newBalance = walletService.creditRefund({
          userId: order.user_id,
          amountInr: price,
          refType: 'order',
          refCode: order.order_code,
          note: `Manual reject refund: ${cleanReason}`,
        });
      }

      logAudit(db, {
        actorUserId,
        action: 'admin.order_manual_rejected',
        entityType: 'order',
        entityId: order.order_code,
        ip,
        metadata: { refundedInr: shouldRefund ? price : 0, reason: cleanReason },
      });

      const updated = db
        .prepare(
          `SELECT o.*, u.name AS user_name, u.email AS user_email, u.phone AS user_phone
           FROM orders o JOIN users u ON u.id = o.user_id WHERE o.id = ?`
        )
        .get(order.id);
      notifyMeta = {
        userId: updated.user_id,
        userEmail: updated.user_email,
        userName: updated.user_name,
        serviceSlug: 'll-exam-pass',
        serviceName: 'LL Exam Pass',
        orderCode: updated.order_code,
        statusLabel: shouldRefund ? 'Rejected & Refunded' : 'Rejected',
        message: cleanReason,
        refundedInr: shouldRefund ? price : null,
        ctaLabel: 'View Order History',
      };
      return {
        ok: true,
        order: formatOrderForClient(updated, { includeAdminFields: true }),
        refunded_inr: shouldRefund ? price : 0,
        wallet_balance_inr: newBalance,
      };
    });
    if (res.ok && notifyMeta && telegram && telegram.enabled) {
      telegram
        .sendTelegramNotifications(
          {
            dedupeKey: `ll_man_rej:${notifyMeta.orderCode}`,
            requestType: 'order_outcome',
            emoji: '❌',
            title: `LL EXAM ${String(notifyMeta.statusLabel || 'REJECTED').toUpperCase()}`,
            requestId: notifyMeta.orderCode,
            customerName: notifyMeta.userName || null,
            customerEmail: notifyMeta.userEmail || null,
            service: 'LL Exam Pass',
            status: notifyMeta.statusLabel,
            amountInr: notifyMeta.refundedInr,
            details: notifyMeta.message,
            source: 'Admin Console',
            adminUrl: `${config.baseUrl}/admin?tab=orders`,
          },
          { background: true }
        )
        .catch(() => {});
    }
    if (res.ok && notifyMeta && webPush && typeof webPush.notifyUser === 'function' && notifyMeta.userId) {
      webPush
        .notifyUser(notifyMeta.userId, {
          title: `LL Exam ${notifyMeta.statusLabel} — ${notifyMeta.orderCode}`,
          body: notifyMeta.message,
          url: '/?tab=orders',
          tag: `sd-order-rej-${notifyMeta.orderCode}`,
          kind: 'order_update',
          urgent: true,
        })
        .catch(() => {});
    }
    if (res.ok && notifyMeta && mailer && mailer.enabled && notifyMeta.userEmail) {
      mailer
        .sendOrderUpdateEmail({
          to: notifyMeta.userEmail,
          userName: notifyMeta.userName,
          serviceName: notifyMeta.serviceName,
          orderCode: notifyMeta.orderCode,
          statusLabel: notifyMeta.statusLabel,
          message: notifyMeta.message,
          refundedInr: notifyMeta.refundedInr,
          portalUrl: `${config.baseUrl}/?tab=orders`,
          ctaLabel: notifyMeta.ctaLabel,
        })
        .catch((err) => console.error('[mailer] Order update email error:', err?.message || err));
    }
    return res;
  }

  return {
    getLlExamMode,
    formatOrderForClient,
    formatResetForClient,
    buildPaymentQrPayload,
    createOrder,
    submitOrderUtr,
    payOrderFromWallet,
    dispatchOrderToPrimeApi,
    rejectOrderPayment,
    completeOrderManually,
    rejectOrderManually,
    refreshOrderStatus,
    pollAllActiveOrders,
    cleanupExpiredPhotos,
    purgeExpiredOrderData,
    getOrFetchScreenshot,
    createPasswordResetRequest,
    submitPasswordResetUtr,
    approveAndSendPasswordReset,
    rejectPasswordResetPayment,
    getReceiptDetails,
    resolveSafeFilePath,
    getManualLlCsvPath,
    readManualLlCsv,
  };
}

function extForMime(mime) {
  if (mime === 'image/png') return '.png';
  if (mime === 'application/pdf') return '.pdf';
  return '.jpg';
}

module.exports = { createOrderService };
