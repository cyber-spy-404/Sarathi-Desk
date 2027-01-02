'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { encryptText, decryptText, generateOrderCode } = require('../crypto');
const { prepareCached } = require('../db');
const { validateRcDocumentDataUri } = require('./catalog');
const { logAudit } = require('./audit');

const ALLOWED_KINDS = new Set(['challan', 'insurance']);
const ALLOWED_STATUSES = new Set(['PENDING', 'CONTACTED', 'CLOSED']);

function normalizeVehicleNumber(raw) {
  return String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ');
}

function normalizeIndianMobile(raw) {
  let digits = String(raw || '').replace(/\D/g, '');
  if (digits.length === 12 && digits.startsWith('91')) digits = digits.slice(2);
  else if (digits.length === 11 && digits.startsWith('0')) digits = digits.slice(1);
  return digits;
}

function maskMobile(digits) {
  const s = String(digits || '').replace(/\D/g, '');
  if (s.length < 6) return '••••••';
  return `${'•'.repeat(Math.max(4, s.length - 4))}${s.slice(-4)}`;
}

function createQuickChecksService(db, config, mailer = null, webPush = null, telegram = null) {
  const filesDir = path.join(config.dataDir, 'quick_check_files');
  fs.mkdirSync(filesDir, { recursive: true });

  function saveRcFile(artifact) {
    const filename = `${crypto.randomUUID()}${artifact.ext}`;
    const fullPath = path.join(filesDir, filename);
    fs.writeFileSync(fullPath, artifact.buffer);
    return filename;
  }

  function resolveRcFile(id) {
    const row = db
      .prepare('SELECT id, request_code, rc_path, rc_mime, rc_ext FROM quick_check_requests WHERE id = ? LIMIT 1')
      .get(id);
    if (!row || !row.rc_path) {
      return { ok: false, code: 404, error: 'RC document not found.' };
    }
    const base = path.basename(row.rc_path);
    const full = path.resolve(filesDir, base);
    if (!full.startsWith(path.resolve(filesDir) + path.sep) || !fs.existsSync(full)) {
      return { ok: false, code: 404, error: 'RC document missing or expired.' };
    }
    return {
      ok: true,
      safePath: full,
      requestCode: row.request_code,
      mimeType: row.rc_mime || 'application/octet-stream',
      ext: row.rc_ext || '.bin',
    };
  }

  function formatPublicRow(row) {
    return {
      request_code: row.request_code,
      kind: row.kind,
      vehicle_number: row.vehicle_number,
      phone_masked: row.phone_masked,
      has_rc: Boolean(row.rc_path),
      status: row.status,
      message: "We'll contact you shortly on WhatsApp.",
      created_at: row.created_at,
    };
  }

  function formatAdminRow(row) {
    let phone = '';
    try {
      phone = decryptText(row.phone_enc, config.dataEncryptionKey);
    } catch {
      phone = '';
    }
    const cleanPhone = normalizeIndianMobile(phone);
    return {
      id: row.id,
      request_code: row.request_code,
      kind: row.kind,
      vehicle_number: row.vehicle_number,
      phone: cleanPhone || row.phone_masked,
      phone_masked: row.phone_masked,
      whatsapp_url: /^[6-9]\d{9}$/.test(cleanPhone) ? `https://wa.me/91${cleanPhone}` : null,
      has_rc: Boolean(row.rc_path),
      rc_mime: row.rc_mime || null,
      status: row.status,
      admin_note: row.admin_note || null,
      created_at: row.created_at,
      updated_at: row.updated_at,
    };
  }

  function submitQuickCheck({ kind, vehicleNumber, phone, rcDocument, honeypot, ip = null }) {
    if (String(honeypot || '').trim() !== '') {
      return { ok: false, code: 422, field: null, error: 'Unable to submit request. Please try again.' };
    }

    const cleanKind = String(kind || '').trim().toLowerCase();
    if (!ALLOWED_KINDS.has(cleanKind)) {
      return { ok: false, code: 422, field: 'kind', error: 'Select Challan Check or Insurance Check.' };
    }

    const cleanVehicle = normalizeVehicleNumber(vehicleNumber);
    if (!/^[A-Z0-9 -]{6,16}$/.test(cleanVehicle) || !/[A-Z]/.test(cleanVehicle) || !/\d/.test(cleanVehicle)) {
      return {
        ok: false,
        code: 422,
        field: 'vehicle_number',
        error: 'Enter a valid vehicle number plate (e.g. WB59D37383).',
      };
    }

    const cleanPhone = normalizeIndianMobile(phone);
    if (!/^[6-9]\d{9}$/.test(cleanPhone)) {
      return {
        ok: false,
        code: 422,
        field: 'phone',
        error:
          cleanKind === 'challan'
            ? 'Enter a valid 10-digit WhatsApp number.'
            : 'Enter a valid 10-digit mobile number.',
      };
    }

    let rcPath = null;
    let rcMime = null;
    let rcExt = null;
    if (cleanKind === 'insurance') {
      if (!rcDocument || typeof rcDocument !== 'string') {
        return {
          ok: false,
          code: 422,
          field: 'rc_document',
          error: 'Please upload a clear photo or PDF of the Vehicle RC.',
        };
      }
      const checked = validateRcDocumentDataUri(rcDocument);
      if (!checked.ok) {
        return { ok: false, code: 422, field: 'rc_document', error: checked.error };
      }
      rcPath = saveRcFile(checked.value);
      rcMime = checked.value.mimeType;
      rcExt = checked.value.ext;
    }

    const now = new Date().toISOString();
    const requestCode = generateOrderCode('QC');
    const phoneEnc = encryptText(cleanPhone, config.dataEncryptionKey);
    const phoneMasked = maskMobile(cleanPhone);

    let info;
    try {
      info = db
        .prepare(
          `INSERT INTO quick_check_requests
           (request_code, kind, vehicle_number, phone_enc, phone_masked, rc_path, rc_mime, rc_ext, status, requester_ip, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', ?, ?, ?)`
        )
        .run(requestCode, cleanKind, cleanVehicle, phoneEnc, phoneMasked, rcPath, rcMime, rcExt, ip || null, now, now);
    } catch (err) {
      if (rcPath) {
        try {
          fs.unlinkSync(path.join(filesDir, path.basename(rcPath)));
        } catch {
          // Best-effort cleanup.
        }
      }
      throw err;
    }

    const saved = db.prepare('SELECT * FROM quick_check_requests WHERE id = ?').get(info.lastInsertRowid);
    const serviceLabel = cleanKind === 'challan' ? 'Quick Challan Check (Pre-Login)' : 'Quick Insurance Check (Pre-Login)';

    logAudit(db, {
      actorUserId: null,
      action: 'quick_check.submitted',
      entityType: 'quick_check',
      entityId: requestCode,
      ip,
      metadata: { kind: cleanKind, vehicle_number: cleanVehicle, has_rc: Boolean(rcPath) },
    });

    // Trigger independent non-blocking admin notifications AFTER persistence succeeds.
    if (telegram && telegram.enabled) {
      telegram
        .sendTelegramNotifications(
          {
            dedupeKey: `quick_check:${requestCode}`,
            requestType: 'quick_check',
            emoji: cleanKind === 'challan' ? '🚦' : '🛡️',
            title: cleanKind === 'challan' ? 'NEW CHALLAN CHECK LEAD' : 'NEW INSURANCE CHECK LEAD',
            requestId: requestCode,
            customerName: 'Guest Visitor (Pre-Login)',
            customerMobile: cleanPhone,
            service: serviceLabel,
            status: 'Pending WhatsApp Reply',
            details: `Vehicle: ${cleanVehicle}${rcPath ? ' · RC Uploaded' : ''}`,
            source: 'Landing Page (No Login)',
            adminUrl: `${config.baseUrl}/admin`,
          },
          { background: true }
        )
        .catch(() => {});
    }

    if (webPush && typeof webPush.notifyAdmins === 'function') {
      webPush
        .notifyAdmins({
          title: cleanKind === 'challan' ? 'New Challan Check' : 'New Insurance Check',
          body: `${cleanVehicle} (${requestCode}) — reply on WhatsApp.`,
          url: '/admin',
          tag: `qc-${requestCode}`,
          kind: 'manual_order',
          urgent: true,
        })
        .catch(() => {});
    }

    if (mailer && mailer.enabled && config.paymentApprovalEmail) {
      mailer
        .sendManualServiceAlertEmail({
          to: config.paymentApprovalEmail,
          eventLabel: cleanKind === 'challan' ? 'New Pre-Login Challan Check' : 'New Pre-Login Insurance Check',
          serviceName: serviceLabel,
          orderCode: requestCode,
          userName: 'Guest Visitor (No Login)',
          summarySafe: `Vehicle: ${cleanVehicle} · WhatsApp: ${cleanPhone}${rcPath ? ' · RC Uploaded' : ''}`,
          adminUrl: `${config.baseUrl}/admin`,
        })
        .catch(() => {});
    }

    return { ok: true, request: formatPublicRow(saved) };
  }

  function listForAdmin({ status = '', limit = 100 } = {}) {
    const safeLimit = Math.min(200, Math.max(1, Number.parseInt(String(limit), 10) || 100));
    const st = String(status || '').trim().toUpperCase();
    const rows = ALLOWED_STATUSES.has(st)
      ? db
          .prepare('SELECT * FROM quick_check_requests WHERE status = ? ORDER BY created_at DESC, id DESC LIMIT ?')
          .all(st, safeLimit)
      : db
          .prepare('SELECT * FROM quick_check_requests ORDER BY CASE status WHEN \'PENDING\' THEN 0 WHEN \'CONTACTED\' THEN 1 ELSE 2 END, created_at DESC, id DESC LIMIT ?')
          .all(safeLimit);
    return rows.map(formatAdminRow);
  }

  function countPending() {
    const row = prepareCached(db, "SELECT COUNT(*) AS cnt FROM quick_check_requests WHERE status = 'PENDING'").get();
    return Number(row?.cnt || 0);
  }

  function updateStatus({ id, status, adminNote = '', actorUserId = null, ip = null }) {
    const nextStatus = String(status || '').trim().toUpperCase();
    if (!ALLOWED_STATUSES.has(nextStatus)) {
      return { ok: false, code: 422, error: 'Status must be PENDING, CONTACTED, or CLOSED.' };
    }
    const existing = db.prepare('SELECT * FROM quick_check_requests WHERE id = ? LIMIT 1').get(id);
    if (!existing) return { ok: false, code: 404, error: 'Quick check request not found.' };

    const safeNote = String(adminNote || '').trim().slice(0, 300) || existing.admin_note || null;
    const now = new Date().toISOString();
    db.prepare('UPDATE quick_check_requests SET status = ?, admin_note = ?, updated_at = ? WHERE id = ?').run(
      nextStatus,
      safeNote,
      now,
      id
    );
    logAudit(db, {
      actorUserId,
      action: 'quick_check.updated',
      entityType: 'quick_check',
      entityId: existing.request_code,
      ip,
      metadata: { status: nextStatus },
    });
    const latest = db.prepare('SELECT * FROM quick_check_requests WHERE id = ?').get(id);
    return { ok: true, request: formatAdminRow(latest) };
  }

  return {
    submitQuickCheck,
    listForAdmin,
    countPending,
    updateStatus,
    resolveRcFile,
  };
}

module.exports = { createQuickChecksService };
