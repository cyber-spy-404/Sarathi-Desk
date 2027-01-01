'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const { SERVICE_CATEGORIES, SERVICES, CATALOG_BY_SLUG, HOT_SERVICE_SLUGS, BIKE_VEHICLE_TYPES } = require('../data/primeapiCatalog');
const BIKE_VEHICLE_TYPES_SET = new Set(BIKE_VEHICLE_TYPES);
const SERVICES_BY_CATEGORY = new Map();
for (const cat of SERVICE_CATEGORIES) SERVICES_BY_CATEGORY.set(cat.id, []);
for (const svc of SERVICES) {
  const list = SERVICES_BY_CATEGORY.get(svc.categoryId);
  if (list) list.push(svc);
}
const { getSettings, getServiceOverrides, getUserServicePrices, getCatalogVersion, runInTransaction } = require('../db');
const { PRIMEAPI_STATES_SET } = require('../constants');
const { encryptText, decryptText, generateOrderCode } = require('../crypto');
const { parseStrictMoney, validatePhotoDataUri } = require('../validators');
const { logAudit } = require('./audit');
const { logServiceAudit } = require('./serviceAudit');
const { formatUserFriendlyError } = require('./errorMessages');

/**
 * Extracts a downloadable PDF or image binary from PrimeAPI's varied base64 response keys
 * (base64_pdf, pdf_base64, pdf, residentPhoto, screenshot_base64, etc.).
 * Validates magic bytes (%PDF- / PNG / JPEG) so spoofed content is never served as PDF/image.
 */
function extractBinaryArtifact(data) {
  if (!data || typeof data !== 'object') return null;

  const pdfCandidates = [
    data.base64_pdf,
    data.pdf_base64,
    data.pdf,
    data.aadhaarPdf,
    data.card_pdf,
  ];
  for (const raw of pdfCandidates) {
    if (typeof raw !== 'string' || raw.length < 20) continue;
    const cleaned = raw.replace(/^data:application\/pdf;base64,/i, '').replace(/\s+/g, '');
    const buf = Buffer.from(cleaned, 'base64');
    if (buf.length >= 5 && buf.subarray(0, 5).toString('ascii') === '%PDF-') {
      return { buffer: buf, mimeType: 'application/pdf', ext: '.pdf' };
    }
  }

  const imgCandidates = [
    data.screenshot_base64,
    data.residentPhoto,
    data.photo_base64,
    data.photo,
    data.sig_photo,
    data.image_base64,
  ];
  for (const raw of imgCandidates) {
    if (typeof raw !== 'string' || raw.length < 20) continue;
    const cleaned = raw.replace(/^data:image\/(?:png|jpeg);base64,/i, '').replace(/\s+/g, '');
    const buf = Buffer.from(cleaned, 'base64');
    const isPng = buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
    const isJpeg = buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
    if (isPng) return { buffer: buf, mimeType: 'image/png', ext: '.png' };
    if (isJpeg) return { buffer: buf, mimeType: 'image/jpeg', ext: '.jpg' };
  }

  return null;
}

/**
 * Strips huge base64 binary blobs from stored JSON summaries so SQLite stays tiny and fast.
 */
function stripLargeStrings(value, depth = 0) {
  if (depth > 4 || value === null || value === undefined) return value;
  if (typeof value === 'string') {
    if (value.length > 600) return `[BINARY_DATA:${value.length}_chars]`;
    return value;
  }
  if (Array.isArray(value)) return value.slice(0, 30).map((item) => stripLargeStrings(item, depth + 1));
  if (typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = stripLargeStrings(v, depth + 1);
    }
    return out;
  }
  return value;
}

const PAN_RE = /^[A-Z]{5}[0-9]{4}[A-Z]$/;
const AADHAAR_RE = /^\d{12}$/;
const IFSC_RE = /^[A-Z]{4}0[A-Z0-9]{6}$/;
const GSTIN_RE = /^[0-9A-Z]{15}$/;
const E164_RE = /^\+[1-9]\d{7,14}$/;
const STATE_2_RE = /^[A-Z]{2}$/;
const VEHICLE_NO_RE = /^[A-Z0-9 -]{4,20}$/;
const RC_MAX_BYTES = 4 * 1024 * 1024; // 4 MB limit for RC uploads

const DASH_DOB_SLUGS = new Set([
  'dl-pdf-s7',
  'dl-advance-pdf-with-photo',
  'dl-hd-pdf-instant',
  'dl-advance-verification-with-photo',
  'passport-verification',
]);
const SLASH_DOB_SLUGS = new Set(['aadhaar-manual-ma', 'aadhaar-manual-old-aio', 'pan-manual-ma']);
const TWO_LETTER_STATE_SLUGS = new Set(['ayushman-card-pdf', 'farmer-card-pdf-multilang', 'farmer-pdf-instant']);
const NO_SPACE_UPPER_FIELDS = new Set([
  'rc_number',
  'vehicle_number',
  'vehicle',
  'dl_number',
  'dl_no',
  'ration_no',
  'ration_card_number',
  'epic',
  'epic_no',
  'voter_card_number',
  'state_code',
  'file_no',
]);

function normalizeDobFormat(raw, sep) {
  const s = String(raw || '').trim().replace(/[-.\s]/g, '/');
  let dd;
  let mm;
  let yyyy;
  if (/^\d{8}$/.test(s)) {
    dd = s.slice(0, 2);
    mm = s.slice(2, 4);
    yyyy = s.slice(4, 8);
  } else {
    const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(s);
    if (!m) return null;
    [, dd, mm, yyyy] = m;
  }
  const d = Number.parseInt(dd, 10);
  const mo = Number.parseInt(mm, 10);
  const y = Number.parseInt(yyyy, 10);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (y < 1900 || dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) {
    return null;
  }
  return `${dd}${sep}${mm}${sep}${yyyy}`;
}

/** @param {string} pan */
function maskPan(pan) {
  const s = String(pan || '').trim().toUpperCase();
  if (s.length !== 10) return '••••••••••';
  return `${s.slice(0, 2)}•••••${s.slice(-3)}`;
}

/** @param {string} aadhaar */
function maskAadhaar(aadhaar) {
  const s = String(aadhaar || '').replace(/\D/g, '');
  if (s.length !== 12) return '••••••••••••';
  return `••••••••${s.slice(-4)}`;
}

/** @param {string} mobile */
function maskMobile(mobile) {
  const raw = String(mobile || '').trim();
  if (!raw || /[•*X]/i.test(raw)) return raw;
  const digits = raw.replace(/\D/g, '');
  if (digits.length < 6) return '••••••';
  return `${'•'.repeat(Math.max(4, digits.length - 4))}${digits.slice(-4)}`;
}

/** @param {string} email */
function maskEmail(email) {
  const raw = String(email || '').trim();
  if (!raw || raw.includes('•') || !raw.includes('@')) return raw;
  const at = raw.indexOf('@');
  const local = raw.slice(0, at);
  const domain = raw.slice(at);
  const prefix = local.length > 2 ? local.slice(0, 2) : local.slice(0, 1);
  return `${prefix}••••${domain}`;
}

const CUSTOMER_HIDDEN_RESPONSE_KEYS = new Set([
  'fulfillment_mode',
  'request_type',
  'preview_file_path',
  'file_path',
  'local_path',
  'disk_path',
  'screenshot_path',
  'wholesale_cost_inr',
  'wholesale',
  'upstream_price_inr',
  'upstream_available',
  'upstream_status',
  'upstream',
  'provider',
  'vendor',
  'source_api',
  'primeapi_order_id',
  'primeapi_ref_id',
  'primeapi_served_by',
  'primeapi_last_error',
  'internal_note',
  'debug',
  'raw',
  'raw_response',
  'stack',
  'trace',
  'error_stack',
  'token',
  'secret',
  'password',
  'll_password',
  'api_key',
  'apikey',
  'csrf_token',
  'old_balance',
  'new_balance',
  'fee',
  'digital_print_application_no',
  'digital_print_reference_id',
]);
const CUSTOMER_HIDDEN_KEY_RE = /^(?:upstream|primeapi|internal)_|_path$/i;
const CUSTOMER_MASK_MOBILE_KEYS = new Set(['mobile_number', 'mobile', 'phone', 'phonenumber', 'alt_mobile', 'contact_number']);
const CUSTOMER_MASK_AADHAAR_KEYS = new Set(['aadhaar_number', 'aadhaar_no', 'aadhar_no', 'uid', 'uidno']);
const CUSTOMER_MASK_PAN_KEYS = new Set(['pan_number', 'pan_no', 'pan']);
const CUSTOMER_MASK_EMAIL_KEYS = new Set(['email', 'user_email', 'contact_email']);

/**
 * Strips internal routing/operational/debug keys and masks unmasked PII from
 * customer-facing service_order.response_data payloads. Admins receive full data.
 */
function sanitizeCustomerResponseData(raw, depth = 0) {
  if (raw === null || raw === undefined || depth > 5) return null;
  if (Array.isArray(raw)) {
    return raw.map((item) => (item && typeof item === 'object' ? sanitizeCustomerResponseData(item, depth + 1) : item));
  }
  if (typeof raw !== 'object') return raw;
  const out = {};
  for (const [k, v] of Object.entries(raw)) {
    const lower = String(k).toLowerCase();
    if (CUSTOMER_HIDDEN_RESPONSE_KEYS.has(lower) || CUSTOMER_HIDDEN_KEY_RE.test(lower)) continue;
    if (v === undefined) continue;
    if (typeof v === 'string' && CUSTOMER_MASK_MOBILE_KEYS.has(lower)) {
      out[k] = maskMobile(v);
      continue;
    }
    if (typeof v === 'string' && CUSTOMER_MASK_AADHAAR_KEYS.has(lower)) {
      out[k] = /[•*X]/i.test(v) ? v : maskAadhaar(v);
      continue;
    }
    if (typeof v === 'string' && CUSTOMER_MASK_PAN_KEYS.has(lower)) {
      out[k] = /[•*]/i.test(v) ? v : maskPan(v);
      continue;
    }
    if (typeof v === 'string' && CUSTOMER_MASK_EMAIL_KEYS.has(lower)) {
      out[k] = maskEmail(v);
      continue;
    }
    if (v && typeof v === 'object') {
      out[k] = sanitizeCustomerResponseData(v, depth + 1);
      continue;
    }
    out[k] = v;
  }
  return out;
}

/**
 * Validates an uploaded RC document (PDF, JPEG, or PNG) via magic bytes, capped at 4 MB.
 * @param {string} rawDataUri
 * @returns {{ ok: true, value: { buffer: Buffer, mimeType: string, ext: string, sizeBytes: number, dataUri: string } } | { ok: false, error: string }}
 */
function validateRcDocumentDataUri(rawDataUri) {
  if (!rawDataUri || typeof rawDataUri !== 'string') {
    return { ok: false, error: 'RC document must be a PDF, JPG, or PNG file.' };
  }
  const trimmed = rawDataUri.trim();
  const pdfMatch = /^data:application\/pdf;base64,([A-Za-z0-9+/=\s]+)$/i.exec(trimmed);
  if (pdfMatch) {
    const buf = Buffer.from(pdfMatch[1].replace(/\s+/g, ''), 'base64');
    if (buf.length < 10) return { ok: false, error: 'PDF file is empty or corrupted.' };
    if (buf.length > RC_MAX_BYTES) return { ok: false, error: 'RC PDF exceeds the 4 MB limit.' };
    if (buf.subarray(0, 5).toString('ascii') !== '%PDF-') {
      return { ok: false, error: 'Uploaded file does not have a valid PDF signature.' };
    }
    return {
      ok: true,
      value: { buffer: buf, mimeType: 'application/pdf', ext: '.pdf', sizeBytes: buf.length, dataUri: trimmed },
    };
  }
  const imgCheck = validatePhotoDataUri(trimmed);
  if (!imgCheck.ok) {
    return { ok: false, error: 'RC document must be a valid PDF, JPG, or PNG file.' };
  }
  if (!imgCheck.value || imgCheck.value.sizeBytes > RC_MAX_BYTES) {
    return { ok: false, error: 'RC image exceeds the 4 MB limit.' };
  }
  return { ok: true, value: imgCheck.value };
}

/**
 * Strictly validates dynamic service parameters against the allowlisted ServiceDef schema.
 * Drops unknown keys (mass-assignment / parameter pollution prevention).
 */
function validateServiceParams(service, rawBody) {
  const input = rawBody && typeof rawBody === 'object' ? rawBody : {};
  const sanitized = {};
  const summaryParts = [];
  const isInsurance = service.slug === 'vehicle-insurance-request';

  for (const param of service.params) {
    const rawVal = input[param.name];

    if (param.type === 'checkbox') {
      const checked = rawVal === true || rawVal === 'true' || rawVal === '1';
      if (param.required && !checked) {
        return {
          ok: false,
          field: param.name,
          error: 'Please read and accept the Terms & Disclaimer to continue.',
        };
      }
      sanitized[param.name] = checked;
      continue;
    }

    if (param.type === 'multi_state') {
      const rawList = Array.isArray(rawVal)
        ? rawVal
        : typeof rawVal === 'string' && rawVal.trim()
          ? rawVal.split(',')
          : [];
      const uniqueStates = [];
      const seen = new Set();
      for (const item of rawList) {
        const cleanItem = String(item || '').trim();
        if (!cleanItem) continue;
        if (!PRIMEAPI_STATES_SET.has(cleanItem)) {
          return {
            ok: false,
            field: param.name,
            error: `Invalid Indian State or Union Territory: ${cleanItem.slice(0, 40)}.`,
          };
        }
        if (!seen.has(cleanItem)) {
          seen.add(cleanItem);
          uniqueStates.push(cleanItem);
        }
      }
      if (param.required && !uniqueStates.length) {
        return {
          ok: false,
          field: param.name,
          error: 'Select at least one valid Indian State or Union Territory.',
        };
      }
      if (uniqueStates.length) {
        sanitized[param.name] = uniqueStates;
        summaryParts.push(`${param.name}=${uniqueStates.join(', ')}`);
      }
      continue;
    }

    const isEmpty = rawVal === undefined || rawVal === null || String(rawVal).trim() === '';

    if (isEmpty) {
      if (param.required) {
        return {
          ok: false,
          field: param.name,
          error: `${param.label} is required.`,
        };
      }
      continue;
    }

    if (param.type === 'file') {
      const fileRes =
        param.name === 'rc_document'
          ? validateRcDocumentDataUri(String(rawVal))
          : validatePhotoDataUri(String(rawVal));
      if (!fileRes.ok) {
        return { ok: false, field: param.name, error: `${param.label}: ${fileRes.error}` };
      }
      sanitized[param.name] = fileRes.value.dataUri;
      summaryParts.push(
        param.name === 'rc_document'
          ? `rc=[${fileRes.value.ext.slice(1).toUpperCase()}:${fileRes.value.sizeBytes}B]`
          : `${param.name}=[file:${fileRes.value.sizeBytes}B]`
      );
      continue;
    }

    if (param.type === 'number') {
      const num = Number(rawVal);
      if (!Number.isFinite(num) || num < 0 || num > 999999) {
        return { ok: false, field: param.name, error: `${param.label} must be a valid number.` };
      }
      sanitized[param.name] = num;
      summaryParts.push(`${param.name}=${num}`);
      continue;
    }

    const strVal = String(rawVal).trim();
    const maxLen = param.maxLength || 200;
    if (strVal.length > maxLen) {
      return { ok: false, field: param.name, error: `${param.label} is too long (max ${maxLen} chars).` };
    }
    if (param.type === 'select' && Array.isArray(param.options) && !param.options.includes(strVal)) {
      return { ok: false, field: param.name, error: `${param.label} must be one of: ${param.options.join(', ')}.` };
    }
    if (service.customFlow === 'manual_callback' && param.name === 'mobile_number') {
      const digits = strVal.replace(/^\+?91/, '').replace(/\D/g, '');
      if (!/^[6-9]\d{9}$/.test(digits)) {
        return { ok: false, field: param.name, error: 'Enter a valid 10-digit Indian mobile number.' };
      }
      sanitized[param.name] = digits;
      summaryParts.push(`${param.name}=${digits}`);
      continue;
    }
    if (isInsurance && param.name === 'vehicle_number') {
      const norm = strVal.toUpperCase().replace(/\s+/g, ' ');
      if (!VEHICLE_NO_RE.test(norm)) {
        return { ok: false, field: param.name, error: 'Enter a valid vehicle registration number.' };
      }
      sanitized[param.name] = norm;
      summaryParts.push(`${param.name}=${norm}`);
      continue;
    }
    if (isInsurance && param.name === 'pan_number') {
      const normPan = strVal.toUpperCase().replace(/\s+/g, '');
      if (!PAN_RE.test(normPan)) {
        return { ok: false, field: param.name, error: 'Enter a valid 10-character PAN (e.g. ABCDE1234F).' };
      }
      sanitized[param.name] = normPan;
      summaryParts.push(`pan=${maskPan(normPan)}`);
      continue;
    }
    if (isInsurance && param.name === 'aadhaar_number') {
      const normAadhaar = strVal.replace(/[\s-]+/g, '');
      if (!AADHAAR_RE.test(normAadhaar)) {
        return { ok: false, field: param.name, error: 'Enter a valid 12-digit Aadhaar number.' };
      }
      sanitized[param.name] = normAadhaar;
      summaryParts.push(`aadhaar=${maskAadhaar(normAadhaar)}`);
      continue;
    }

    if (service.slug === 'll-exam-pass-password-reset' && param.name === 'application_id') {
      const appNo = strVal.replace(/\s+/g, '');
      if (!/^\d{6,12}$/.test(appNo)) {
        return {
          ok: false,
          field: param.name,
          error: 'Application Number must be 6 to 12 digits.',
        };
      }
      sanitized[param.name] = appNo;
      summaryParts.push(`${param.name}=${appNo}`);
      continue;
    }

    // Documented PrimeAPI format normalizations & strict validation for API catalog endpoints.
    if (!service.customFlow) {
      if (['aadhaar_number', 'aadhaar_no', 'aadhar_no', 'uid', 'uidno'].includes(param.name)) {
        const digits = strVal.replace(/[\s-]+/g, '');
        if (!AADHAAR_RE.test(digits)) {
          return { ok: false, field: param.name, error: `${param.label} must be exactly 12 digits.` };
        }
        sanitized[param.name] = digits;
        summaryParts.push(`${param.name}=${maskAadhaar(digits)}`);
        continue;
      }
      if (['pan', 'pan_no', 'pan_number'].includes(param.name)) {
        const normPan = strVal.toUpperCase().replace(/\s+/g, '');
        if (!PAN_RE.test(normPan)) {
          return { ok: false, field: param.name, error: 'Enter a valid 10-character PAN (e.g. ABCDE1234F).' };
        }
        sanitized[param.name] = normPan;
        summaryParts.push(`${param.name}=${maskPan(normPan)}`);
        continue;
      }
      if (param.name === 'mobile' || param.name === 'mobile_number') {
        const digits = strVal.replace(/^\+?91/, '').replace(/\D/g, '');
        if (!/^[6-9]\d{9}$/.test(digits)) {
          return { ok: false, field: param.name, error: 'Enter a valid 10-digit Indian mobile number.' };
        }
        sanitized[param.name] = digits;
        summaryParts.push(`${param.name}=${digits}`);
        continue;
      }
      if (param.name === 'phoneNumber') {
        let e164 = strVal.replace(/[\s-]+/g, '');
        if (/^[6-9]\d{9}$/.test(e164)) e164 = `+91${e164}`;
        if (!E164_RE.test(e164)) {
          return { ok: false, field: param.name, error: 'Enter a valid E.164 phone number (e.g. +919876543210).' };
        }
        sanitized[param.name] = e164;
        summaryParts.push(`phone=${e164}`);
        continue;
      }
      if (param.name === 'expiry') {
        const n = Number.parseInt(strVal, 10);
        if (!/^\d+$/.test(strVal) || !Number.isInteger(n) || n < 1 || n > 30) {
          return { ok: false, field: param.name, error: 'Expiry must be an integer between 1 and 30 minutes.' };
        }
        sanitized[param.name] = n;
        summaryParts.push(`expiry=${n}`);
        continue;
      }
      if (param.name === 'ifsc') {
        const norm = strVal.toUpperCase().replace(/\s+/g, '');
        if (!IFSC_RE.test(norm)) {
          return { ok: false, field: param.name, error: 'Enter a valid 11-character IFSC code (e.g. SBIN0001234).' };
        }
        sanitized[param.name] = norm;
        summaryParts.push(`ifsc=${norm}`);
        continue;
      }
      if (param.name === 'gstin') {
        const norm = strVal.toUpperCase().replace(/\s+/g, '');
        if (!GSTIN_RE.test(norm)) {
          return { ok: false, field: param.name, error: 'Enter a valid 15-character GSTIN.' };
        }
        sanitized[param.name] = norm;
        summaryParts.push(`gstin=${norm}`);
        continue;
      }
      if (param.name === 'state' && TWO_LETTER_STATE_SLUGS.has(service.slug)) {
        const st2 = strVal.toUpperCase().replace(/\s+/g, '');
        if (!STATE_2_RE.test(st2)) {
          return { ok: false, field: param.name, error: 'Use a 2-letter state code (e.g. UP, BR, MH).' };
        }
        sanitized[param.name] = st2;
        summaryParts.push(`state=${st2}`);
        continue;
      }
      if (param.name === 'dob' && (DASH_DOB_SLUGS.has(service.slug) || SLASH_DOB_SLUGS.has(service.slug))) {
        const sep = DASH_DOB_SLUGS.has(service.slug) ? '-' : '/';
        const normDob = normalizeDobFormat(strVal, sep);
        if (!normDob) {
          return { ok: false, field: param.name, error: `Date of birth must be a valid DD${sep}MM${sep}YYYY date.` };
        }
        sanitized[param.name] = normDob;
        summaryParts.push(`dob=${normDob}`);
        continue;
      }
      if (param.name === 'client_ref' && strVal.length > 60) {
        return { ok: false, field: param.name, error: 'Client reference must be 60 characters or fewer.' };
      }
      if (NO_SPACE_UPPER_FIELDS.has(param.name)) {
        const norm = strVal.toUpperCase().replace(/\s+/g, '');
        if (service.slug === 'vehicle-challan-info-s2' && param.name === 'vehicle' && norm.length > 15) {
          return { ok: false, field: param.name, error: 'Vehicle number must be 15 characters or fewer.' };
        }
        sanitized[param.name] = norm;
        summaryParts.push(`${param.name}=${norm.slice(0, 24)}`);
        continue;
      }
    }

    sanitized[param.name] = strVal;
    const masked =
      param.name.includes('aadhaar') || param.name.includes('aadhar')
        ? maskAadhaar(strVal)
        : param.name.includes('pan')
          ? maskPan(strVal)
          : param.sensitive
            ? `${strVal.slice(0, 2)}${'•'.repeat(Math.max(2, Math.min(8, strVal.length - 2)))}`
            : strVal.slice(0, 24);
    summaryParts.push(`${param.name}=${masked}`);
  }

  // Enforce conditional OTP verify fields documented in prime-api-api-docs.html.
  if (service.slug === 'aadhar-advance-details-with-photo' && sanitized.step === 'verify') {
    if (!sanitized.otp) return { ok: false, field: 'otp', error: 'OTP is required for step=verify.' };
    if (!sanitized.token) return { ok: false, field: 'token', error: 'Token from step=send is required for step=verify.' };
  }
  if ((service.slug === 'aadhaar-otp-send' || service.slug === 'aadhaar-otp-verify') && sanitized.step === 'verify') {
    if (!sanitized.otp) return { ok: false, field: 'otp', error: 'OTP is required for step=verify.' };
    if (!sanitized.session_id) return { ok: false, field: 'session_id', error: 'Session ID from step=send is required for step=verify.' };
  }

  // Enforce vehicle-type specific insurance eligibility strictly server-side (anti-tamper).
  if (isInsurance && BIKE_VEHICLE_TYPES_SET.has(sanitized.vehicle_type) && sanitized.insurance_type !== '3rd Party') {
    return {
      ok: false,
      field: 'insurance_type',
      error: `Non Guaranteed insurance is not available for ${sanitized.vehicle_type}. Please select 3rd Party.`,
    };
  }

  const maxSummaryParts = isInsurance ? 7 : 4;
  return {
    ok: true,
    params: sanitized,
    summary: summaryParts.slice(0, maxSummaryParts).join(' • '),
  };
}

function createCatalogService(db, config, primeApi, mailer = null, webPush = null, telegram = null, codeNaxus = null) {
  const filesDir = path.join(config.dataDir, 'service_files');
  fs.mkdirSync(filesDir, { recursive: true });

  function notifyOrderUpdate({
    userId = null,
    userEmail,
    userName,
    serviceSlug,
    serviceName,
    orderCode,
    statusLabel,
    message,
    amountInr = null,
    state = null,
    refundedInr = null,
    ctaLabel = 'View Order Status',
  }) {
    if (webPush && typeof webPush.notifyUser === 'function') {
      let targetUid = Number(userId || 0);
      if (!targetUid && userEmail) {
        const u = db.prepare('SELECT id FROM users WHERE email = ? LIMIT 1').get(String(userEmail).toLowerCase());
        targetUid = Number(u?.id || 0);
      }
      if (targetUid > 0) {
        webPush
          .notifyUser(targetUid, {
            title: `${serviceName || 'Order'}: ${statusLabel || 'Updated'}`,
            body: `${orderCode ? `${orderCode} · ` : ''}${message || ''}`.trim(),
            url: serviceSlug ? `/services/${encodeURIComponent(serviceSlug)}` : '/',
            tag: `sd-svc-${orderCode || serviceSlug || 'update'}`,
            kind: 'order_update',
            urgent: /reject|refund|quote/i.test(String(statusLabel || '')),
          })
          .catch(() => {});
      }
    }
    if (!mailer || !mailer.enabled || !userEmail) return;
    mailer
      .sendOrderUpdateEmail({
        to: userEmail,
        userName: userName || '',
        serviceName: serviceName || 'Service Order',
        orderCode,
        statusLabel,
        message,
        amountInr,
        state,
        refundedInr,
        portalUrl: `${config.baseUrl}/services/${encodeURIComponent(serviceSlug || '')}`,
        ctaLabel,
      })
      .then((r) => {
        if (!r.ok && !r.skipped) {
          console.error('[mailer] Order update email failed:', r.error);
        }
      })
      .catch((err) => {
        console.error('[mailer] Order update email error:', err?.message || err);
      });
  }

  function notifyAdminManualAlert({
    eventLabel,
    serviceName,
    orderCode,
    userId,
    amountInr = null,
    state = null,
    summarySafe = null,
  }) {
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
      const amtTxt = amountInr !== null && Number(amountInr) > 0 ? ` — ₹${Number(amountInr).toFixed(2)}` : '';
      webPush
        .notifyAdmins({
          title: `${eventLabel || 'New Manual Order'}${amtTxt}`,
          body: `${serviceName || 'Service'} · ${orderCode || ''}${state ? ` · ${state}` : ''}`.trim(),
          url: '/admin?tab=manual',
          tag: `sd-manual-${orderCode || 'new'}`,
          kind: 'manual_order',
          urgent: true,
        })
        .catch(() => {});
    }
    if (telegram && telegram.enabled) {
      telegram
        .sendTelegramNotifications(
          {
            dedupeKey: `svc:${orderCode || 'new'}:${eventLabel || 'manual'}`,
            requestType: 'manual_order',
            emoji: '🔔',
            title: 'NEW WEBSITE REQUEST',
            requestId: orderCode || '—',
            customerName: userName,
            customerMobile: userPhone,
            customerEmail: userEmail,
            service: serviceName || 'Manual Service',
            status: eventLabel || 'Pending',
            amountInr: amountInr !== null && Number(amountInr) > 0 ? amountInr : null,
            state,
            details: summarySafe,
            source: 'Amar Sarathi Website',
            adminUrl: `${config.baseUrl}/admin?tab=manual`,
          },
          { background: true }
        )
        .catch(() => {});
    }
    if (!mailer || !mailer.enabled || !config.paymentApprovalEmail) return;
    mailer
      .sendManualServiceAlertEmail({
        to: config.paymentApprovalEmail,
        eventLabel,
        serviceName,
        orderCode,
        userName,
        userEmail,
        amountInr,
        state,
        summarySafe,
        adminUrl: `${config.baseUrl}/admin`,
      })
      .then((r) => {
        if (!r.ok && !r.skipped) {
          console.error('[mailer] Manual service alert email failed:', r.error);
        }
      })
      .catch((err) => {
        console.error('[mailer] Manual service alert email error:', err?.message || err);
      });
  }

  // Bounded LRU cache for pre-serialized and pre-compressed (br/gzip) catalog payloads.
  // Cleared automatically whenever getCatalogVersion(db) increments (settings/override/user-price change).
  const CATALOG_CACHE_MAX = 64;
  let lastCatalogCacheVersion = 0;
  const catalogResponseCache = new Map();

  function getCachedCatalogEntry(userId = null) {
    const version = getCatalogVersion(db);
    if (version !== lastCatalogCacheVersion) {
      catalogResponseCache.clear();
      lastCatalogCacheVersion = version;
    }
    const key = userId ? `u:${userId}` : 'public';
    const hit = catalogResponseCache.get(key);
    if (hit) {
      // Refresh LRU position.
      catalogResponseCache.delete(key);
      catalogResponseCache.set(key, hit);
      return hit;
    }
    const data = buildPublicCatalog(userId);
    const rawBuf = Buffer.from(JSON.stringify({ status: true, data }), 'utf8');
    const entry = { data, rawBuf, gzipBuf: null, brBuf: null };
    if (catalogResponseCache.size >= CATALOG_CACHE_MAX) {
      catalogResponseCache.delete(catalogResponseCache.keys().next().value);
    }
    catalogResponseCache.set(key, entry);
    return entry;
  }

  function resolveServicePricing(slug, userId = null) {
    const def = CATALOG_BY_SLUG.get(slug);
    if (!def) return null;
    const overrides = getServiceOverrides(db);
    const ov = overrides.get(slug);
    const settings = getSettings(db);

    let globalPrice = ov ? ov.retail_price_inr : def.defaultRetailPriceInr;
    if (!ov && slug === 'll-exam-pass') globalPrice = settings.ll_exam_price_inr;
    if (!ov && slug === 'll-exam-pass-password-reset') globalPrice = settings.password_reset_price_inr;
    globalPrice = Math.round(Number(globalPrice) * 100) / 100;

    let retailPrice = globalPrice;
    let isCustomUserPrice = false;
    if (userId) {
      const userPrices = getUserServicePrices(db, userId);
      if (userPrices.has(slug)) {
        retailPrice = Math.round(Number(userPrices.get(slug)) * 100) / 100;
        isCustomUserPrice = true;
      }
    }

    const isLockedManual = def.customFlow === 'manual_callback';
    const fulfillmentMode = isLockedManual
      ? 'manual'
      : ov && ov.fulfillment_mode === 'manual'
        ? 'manual'
        : 'api';
    const upstreamAvailable = ov ? ov.upstream_available : true;
    const adminDisabled = ov ? ov.admin_disabled : !def.enabledByDefault;

    return {
      retailPriceInr: retailPrice,
      globalRetailPriceInr: globalPrice,
      isCustomUserPrice,
      fulfillmentMode,
      isLockedManual,
      isEnabled: (fulfillmentMode === 'manual' || upstreamAvailable) && !adminDisabled,
      upstreamAvailable,
      adminDisabled,
      upstreamPriceInr: ov && ov.upstream_price_inr !== null ? ov.upstream_price_inr : null,
      lastSyncedAt: ov ? ov.last_synced_at : null,
    };
  }

  function buildPublicCatalog(userId = null) {
    const overrides = getServiceOverrides(db);
    const settings = getSettings(db);
    const userPrices = userId ? getUserServicePrices(db, userId) : null;
    let lastCatalogSyncAt = null;
    const serviceBySlug = new Map();

    const categories = SERVICE_CATEGORIES.map((cat) => {
      const catDefs = SERVICES_BY_CATEGORY.get(cat.id) || [];
      let enabledCount = 0;
      const services = new Array(catDefs.length);
      for (let i = 0; i < catDefs.length; i += 1) {
        const s = catDefs[i];
        const ov = overrides.get(s.slug);
        let globalPrice = ov ? ov.retail_price_inr : s.defaultRetailPriceInr;
        if (!ov && s.slug === 'll-exam-pass') globalPrice = settings.ll_exam_price_inr;
        if (!ov && s.slug === 'll-exam-pass-password-reset') globalPrice = settings.password_reset_price_inr;
        let retailPrice = Math.round(Number(globalPrice) * 100) / 100;
        let isCustomUserPrice = false;
        if (userPrices && userPrices.has(s.slug)) {
          retailPrice = Math.round(Number(userPrices.get(s.slug)) * 100) / 100;
          isCustomUserPrice = true;
        }
        const isLockedManual = s.customFlow === 'manual_callback';
        const fulfillmentMode = isLockedManual
          ? 'manual'
          : ov && ov.fulfillment_mode === 'manual'
            ? 'manual'
            : 'api';
        const upstreamAvailable = ov ? ov.upstream_available : true;
        const adminDisabled = ov ? ov.admin_disabled : !s.enabledByDefault;
        const isEnabled = (fulfillmentMode === 'manual' || upstreamAvailable) && !adminDisabled;
        const lastSyncedAt = ov ? ov.last_synced_at : null;
        if (lastSyncedAt && (!lastCatalogSyncAt || lastSyncedAt > lastCatalogSyncAt)) {
          lastCatalogSyncAt = lastSyncedAt;
        }
        if (isEnabled) enabledCount += 1;
        const entry = {
          slug: s.slug,
          categoryId: s.categoryId,
          categoryName: s.categoryName,
          name: s.name,
          shortDesc: s.shortDesc,
          method: s.method,
          responseType: s.responseType,
          retailPriceInr: retailPrice,
          isCustomUserPrice,
          // Never expose internal admin API/Manual routing for LL Exam Pass to public catalog callers.
          fulfillmentMode: s.slug === 'll-exam-pass' ? undefined : fulfillmentMode,
          isEnabled,
          upstreamAvailable,
          featured: Boolean(s.featured),
          customFlow: s.customFlow || null,
          notes: s.notes || null,
          params: s.params,
        };
        services[i] = entry;
        serviceBySlug.set(s.slug, entry);
      }
      return {
        ...cat,
        totalCount: services.length,
        enabledCount,
        services,
      };
    });

    const featured = [];
    for (const slug of HOT_SERVICE_SLUGS) {
      const s = serviceBySlug.get(slug);
      if (s && s.isEnabled) featured.push(s);
    }

    return {
      categories,
      featured,
      totalServices: SERVICES.length,
      totalCategories: SERVICE_CATEGORIES.length,
      lastCatalogSyncAt,
      primeapiMode: primeApi.mode,
    };
  }

  function getPublicCatalog(userId = null) {
    return getCachedCatalogEntry(userId).data;
  }

  function getPublicCatalogResponse(userId = null, preferredEncoding = null) {
    const entry = getCachedCatalogEntry(userId);
    if (preferredEncoding === 'br') {
      if (!entry.brBuf) {
        entry.brBuf = zlib.brotliCompressSync(entry.rawBuf, {
          params: {
            [zlib.constants.BROTLI_PARAM_QUALITY]: 4,
            [zlib.constants.BROTLI_PARAM_SIZE_HINT]: entry.rawBuf.length,
          },
        });
      }
      return { contentEncoding: 'br', buffer: entry.brBuf };
    }
    if (preferredEncoding === 'gzip') {
      if (!entry.gzipBuf) {
        entry.gzipBuf = zlib.gzipSync(entry.rawBuf, { level: zlib.constants.Z_BEST_SPEED });
      }
      return { contentEncoding: 'gzip', buffer: entry.gzipBuf };
    }
    return { contentEncoding: null, buffer: entry.rawBuf };
  }

  function getAdminCatalog() {
    const counts = new Map();
    const statRows = db
      .prepare('SELECT service_slug, COUNT(*) AS cnt FROM service_orders GROUP BY service_slug')
      .all();
    for (const r of statRows) counts.set(r.service_slug, Number(r.cnt));

    return SERVICES.map((s) => {
      const pricing = resolveServicePricing(s.slug);
      const effectiveWholesale = pricing.upstreamPriceInr ?? s.wholesalePriceInr;
      return {
        slug: s.slug,
        categoryId: s.categoryId,
        categoryName: s.categoryName,
        name: s.name,
        method: s.method,
        responseType: s.responseType,
        wholesalePriceInr: effectiveWholesale,
        baseWholesalePriceInr: s.wholesalePriceInr,
        upstreamPriceInr: pricing.upstreamPriceInr,
        retailPriceInr: pricing.retailPriceInr,
        marginInr: Math.round((pricing.retailPriceInr - effectiveWholesale) * 100) / 100,
        isEnabled: pricing.isEnabled,
        fulfillmentMode: pricing.fulfillmentMode,
        isLockedManual: pricing.isLockedManual,
        upstreamAvailable: pricing.upstreamAvailable,
        adminDisabled: pricing.adminDisabled,
        lastSyncedAt: pricing.lastSyncedAt,
        orderCount: counts.get(s.slug) || 0,
      };
    });
  }

  function saveArtifactFile(artifact) {
    const filename = `${crypto.randomUUID()}${artifact.ext}`;
    const fullPath = path.join(filesDir, filename);
    fs.writeFileSync(fullPath, artifact.buffer);
    return filename;
  }

  function resolveSafeArtifactPath(filename) {
    if (!filename || typeof filename !== 'string') return null;
    const base = path.basename(filename);
    const full = path.resolve(filesDir, base);
    if (!full.startsWith(path.resolve(filesDir) + path.sep)) return null;
    return fs.existsSync(full) ? full : null;
  }

  function formatServiceOrder(row, { includeAdmin = false } = {}) {
    let parsedResp = null;
    if (row.response_json) {
      try {
        parsedResp = JSON.parse(row.response_json);
      } catch {
        parsedResp = null;
      }
    }
    const def = CATALOG_BY_SLUG.get(row.service_slug);
    const base = {
      id: row.id,
      order_code: row.order_code,
      user_id: row.user_id,
      service_slug: row.service_slug,
      service_name: def ? def.name : row.service_slug,
      category_id: row.category_id,
      request_summary: row.request_summary,
      response_data: includeAdmin ? parsedResp : sanitizeCustomerResponseData(parsedResp),
      has_file: Boolean(row.file_path),
      file_mime: row.file_mime,
      price_charged_inr: Number(row.price_charged_inr),
      refunded: Boolean(row.refunded),
      status: row.status,
      primeapi_ref_id: row.primeapi_ref_id,
      primeapi_message: row.primeapi_message,
      created_at: row.created_at,
      updated_at: row.updated_at,
    };
    if (includeAdmin) {
      base.user_name = row.user_name || null;
      base.user_email = row.user_email || null;
      base.user_phone = row.user_phone || null;
      base.has_kyc = row.service_slug === 'vehicle-insurance-request';
      base.wholesale_cost_inr =
        row.wholesale_cost_inr !== null && row.wholesale_cost_inr !== undefined
          ? Number(row.wholesale_cost_inr)
          : null;
    }
    if (row.service_slug === 'traffic-rto-challan') {
      const baseAmt =
        parsedResp?.challan_amount_inr !== null && parsedResp?.challan_amount_inr !== undefined
          ? Number(parsedResp.challan_amount_inr)
          : null;
      const svcCharge =
        parsedResp?.service_charge_inr !== null && parsedResp?.service_charge_inr !== undefined
          ? Number(parsedResp.service_charge_inr)
          : 0;
      const totalAmt =
        parsedResp?.total_amount_inr !== null && parsedResp?.total_amount_inr !== undefined
          ? Number(parsedResp.total_amount_inr)
          : Number(row.price_charged_inr || 0);
      const isAwaitingPayImg =
        (parsedResp?.challan_stage || 'AWAITING_QUOTE') === 'AWAITING_PAYMENT' &&
        parsedResp?.paid !== true &&
        Boolean(row.file_path) &&
        (row.file_mime === 'image/jpeg' || row.file_mime === 'image/png');
      base.challan_stage = parsedResp?.challan_stage || 'AWAITING_QUOTE';
      base.challan_amount_inr = baseAmt;
      base.service_charge_inr = svcCharge;
      base.total_amount_inr = totalAmt;
      const savedStates = Array.isArray(parsedResp?.challan_states)
        ? parsedResp.challan_states.filter((st) => typeof st === 'string' && st.trim())
        : parsedResp?.challan_state
          ? String(parsedResp.challan_state).split(',').map((s) => s.trim()).filter(Boolean)
          : [];
      base.challan_states = savedStates;
      base.challan_state = parsedResp?.challan_state || (savedStates.length ? savedStates.join(', ') : null);
      base.paid = Boolean(parsedResp?.paid);
      base.has_preview = Boolean(parsedResp?.preview_file_path) || isAwaitingPayImg;
      base.has_final_pdf = Boolean(row.file_path && row.file_mime === 'application/pdf');
      if (base.response_data && typeof base.response_data === 'object') {
        const sanitizedResp = { ...base.response_data };
        delete sanitizedResp.preview_file_path;
        delete sanitizedResp.preview_file_mime;
        base.response_data = sanitizedResp;
      }
    }
    return base;
  }

  /**
   * Executes a catalog service securely with atomic wallet deduction and automatic
   * refund if PrimeAPI refuses (4xx/5xx) or returns 202 (not charged upstream).
   */
  async function executeService({ slug, userId, rawParams, ip }) {
    const service = CATALOG_BY_SLUG.get(slug);
    if (!service) {
      return { ok: false, code: 404, error: 'Service not found.' };
    }
    if (service.customFlow === 'll_exam') {
      return {
        ok: false,
        code: 400,
        error: 'Use the dedicated LL Exam Pass order form for this service.',
      };
    }

    const pricing = resolveServicePricing(slug, userId);
    if (!pricing.isEnabled) {
      const offline = pricing.upstreamAvailable === false;
      logServiceAudit(db, {
        serviceSlug: service.slug,
        categoryId: service.categoryId,
        userId,
        event: offline ? 'BLOCKED_OFFLINE' : 'BLOCKED_DISABLED',
        status: 'BLOCKED',
        priceInr: pricing.retailPriceInr,
        summarySafe: offline ? 'Blocked: upstream offline' : 'Blocked: admin paused',
        ip,
      });
      return {
        ok: false,
        code: 403,
        error: offline
          ? 'This service is temporarily unavailable right now. It will be re-enabled automatically once restored.'
          : 'This service is temporarily paused by the administrator.',
      };
    }

    const execStartMs = performance.now();
    const validated = validateServiceParams(service, rawParams);
    if (!validated.ok) {
      return { ok: false, code: 422, field: validated.field, error: validated.error };
    }

    // For LL Exam Pass Password Reset, accept ANY valid 6-12 digit Application Number.
    // In API mode, prefer the caller's own active order_id (no cross-user DB leak);
    // otherwise forward { order_id: appId } directly to PrimeAPI (refused/failed calls auto-refund).
    // In Manual Desk mode (admin toggle), queue any Application Number directly without PrimeAPI.
    let upstreamParams = validated.params;
    if (service.slug === 'll-exam-pass-password-reset' && pricing.fulfillmentMode !== 'manual') {
      const appId = validated.params.application_id;
      const activeOrder = db
        .prepare(
          `SELECT id, order_code, primeapi_order_id, order_status
           FROM orders
           WHERE user_id = ? AND application_id = ?
             AND order_status IN ('PENDING', 'PROCESSING')
             AND primeapi_order_id IS NOT NULL
           ORDER BY created_at DESC LIMIT 1`
        )
        .get(userId, appId);
      upstreamParams = { order_id: activeOrder ? activeOrder.primeapi_order_id : appId };
    }

    const price = pricing.retailPriceInr;
    const orderCode = generateOrderCode('SV');
    const now = new Date().toISOString();
    // Keep uploaded binary blobs out of encrypted SQLite JSON; artifacts live under data/service_files/.
    const paramsForStorage = { ...validated.params };
    if (paramsForStorage.rc_document) paramsForStorage.rc_document = '[stored_file]';
    if (paramsForStorage.vehicle_photo) paramsForStorage.vehicle_photo = '[stored_file]';
    const requestEnc = encryptText(JSON.stringify(paramsForStorage), config.dataEncryptionKey);

    // 1. Atomic wallet deduction + order creation (BEGIN IMMEDIATE prevents double-spend races).
    const reserved = runInTransaction(db, () => {
      let newBalance = null;
      if (price > 0) {
        const deduct = db
          .prepare(
            `UPDATE users
             SET wallet_balance_inr = ROUND(wallet_balance_inr - ?, 2), updated_at = ?
             WHERE id = ? AND wallet_balance_inr >= ?`
          )
          .run(price, now, userId, price);
        if (deduct.changes !== 1) {
          return {
            ok: false,
            code: 402,
            error: `Insufficient wallet balance. This service costs ₹${price.toFixed(2)}. Add money (min ₹${getSettings(db).min_wallet_topup_inr.toFixed(2)}) in Wallet.`,
          };
        }
        const balRow = db.prepare('SELECT wallet_balance_inr FROM users WHERE id = ?').get(userId);
        newBalance = Math.round(Number(balRow.wallet_balance_inr) * 100) / 100;
        db.prepare(
          `INSERT INTO wallet_transactions (user_id, type, amount_inr, balance_after_inr, ref_type, ref_code, note, created_at)
           VALUES (?, 'DEBIT_ORDER', ?, ?, 'service_order', ?, ?, ?)`
        ).run(userId, -price, newBalance, orderCode, `${service.name} (${orderCode})`, now);
      } else {
        const balRow = db.prepare('SELECT wallet_balance_inr FROM users WHERE id = ?').get(userId);
        newBalance = balRow ? Math.round(Number(balRow.wallet_balance_inr) * 100) / 100 : 0;
      }

      const info = db
        .prepare(
          `INSERT INTO service_orders
           (order_code, user_id, service_slug, category_id, request_enc, request_summary,
            price_charged_inr, status, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'SUBMITTING', ?, ?)`
        )
        .run(orderCode, userId, service.slug, service.categoryId, requestEnc, validated.summary, price, now, now);

      return { ok: true, id: Number(info.lastInsertRowid), newBalance };
    });

    if (!reserved.ok) return reserved;

    // Handle local manual-callback services (Insurance & PUC) AND any service switched
    // to Manual Desk mode by Admin — NEVER relays to PrimeAPI upstream.
    if (service.customFlow === 'manual_callback' || pricing.fulfillmentMode === 'manual') {
      const isCallbackFlow = service.customFlow === 'manual_callback';
      const isPuc = service.slug === 'vehicle-puc-request';
      let filePath = null;
      let fileMime = null;
      let fileExt = null;
      const rawRcDoc = validated.params.rc_document || null;
      const rawUploadedPhoto =
        validated.params.vehicle_photo || validated.params.photo || validated.params.signature || null;
      if (rawRcDoc) {
        const rcCheck = validateRcDocumentDataUri(rawRcDoc);
        if (rcCheck.ok) {
          filePath = saveArtifactFile(rcCheck.value);
          fileMime = rcCheck.value.mimeType;
          fileExt = rcCheck.value.ext;
        }
      } else if (rawUploadedPhoto) {
        const photoCheck = validatePhotoDataUri(rawUploadedPhoto);
        if (photoCheck.ok) {
          filePath = saveArtifactFile(photoCheck.value);
          fileMime = photoCheck.value.mimeType;
          fileExt = photoCheck.value.ext;
        }
      }
      const isInsurance = service.slug === 'vehicle-insurance-request';
      const isChallan = service.slug === 'traffic-rto-challan';
      const callbackMsg = isChallan
        ? "Request pending! We'll manually upload your challan amount and state shortly. Once updated, you can pay from your wallet and download your challan."
        : isPuc
          ? "Request received! We'll contact you within an hour for OTP verification to issue your PUC certificate."
          : isCallbackFlow
            ? "Request received! We'll contact you within an hour with your vehicle insurance quote."
            : 'Request received! Our team is processing your order manually and will update your status shortly.';
      const responsePayload = {
        request_type: service.slug,
        fulfillment_mode: 'manual',
        contact_eta: isChallan ? 'Manual quote update' : isCallbackFlow ? 'Within 1 hour' : 'Manual processing',
        requires_otp: isPuc,
        vehicle_number: validated.params.vehicle_number || null,
        mobile_number: validated.params.mobile_number || validated.params.mobile || null,
        vehicle_type: validated.params.vehicle_type || null,
        option: validated.params.fuel_type || validated.params.insurance_type || null,
        ...(isChallan
          ? {
              challan_stage: 'AWAITING_QUOTE',
              challan_amount_inr: null,
              challan_states: Array.isArray(validated.params.states) ? validated.params.states : [],
              challan_state: Array.isArray(validated.params.states) && validated.params.states.length
                ? validated.params.states.join(', ')
                : null,
              paid: false,
            }
          : {}),
        ...(isInsurance
          ? {
              pan_masked: maskPan(validated.params.pan_number),
              aadhaar_masked: maskAadhaar(validated.params.aadhaar_number),
              has_rc: Boolean(filePath && rawRcDoc),
              terms_accepted: Boolean(validated.params.terms_accepted),
            }
          : {}),
        has_photo: Boolean(filePath && !rawRcDoc),
        message: callbackMsg,
        submitted_at: new Date().toISOString(),
      };
      db.prepare(
        `UPDATE service_orders
         SET status = 'PENDING', response_json = ?, file_path = ?, file_mime = ?, file_ext = ?,
             wholesale_cost_inr = 0, primeapi_ref_id = ?, primeapi_message = ?, updated_at = ?
         WHERE id = ?`
      ).run(
        JSON.stringify(responsePayload),
        filePath,
        fileMime,
        fileExt,
        orderCode,
        callbackMsg,
        responsePayload.submitted_at,
        reserved.id
      );

      logAudit(db, {
        actorUserId: userId,
        action: isCallbackFlow ? 'service.callback_requested' : 'service.manual_queued',
        entityType: 'service_order',
        entityId: orderCode,
        ip,
        metadata: { slug: service.slug, priceInr: price, requiresOtp: isPuc, fulfillmentMode: 'manual' },
      });

      logServiceAudit(db, {
        serviceSlug: service.slug,
        categoryId: service.categoryId,
        userId,
        orderCode,
        event: isCallbackFlow ? 'CALLBACK_REQUESTED' : 'MANUAL_QUEUED',
        status: 'PENDING',
        priceInr: price,
        providerRef: orderCode,
        durationMs: performance.now() - execStartMs,
        summarySafe: validated.summary,
        ip,
      });

      const latest = db.prepare('SELECT * FROM service_orders WHERE id = ?').get(reserved.id);
      const userRow = db.prepare('SELECT name, email FROM users WHERE id = ? LIMIT 1').get(userId);
      const challanStateLabel = isChallan && Array.isArray(validated.params.states)
        ? validated.params.states.join(', ')
        : null;
      notifyAdminManualAlert({
        eventLabel: isChallan
          ? 'New Challan Request — Price Proof Needed'
          : isCallbackFlow
            ? 'New Manual Request'
            : 'New Manual Desk Order',
        serviceName: service.name,
        orderCode,
        userId,
        amountInr: price > 0 ? price : null,
        state: challanStateLabel,
        summarySafe: validated.summary,
      });
      if (userRow?.email) {
        notifyOrderUpdate({
          userEmail: userRow.email,
          userName: userRow.name,
          serviceSlug: service.slug,
          serviceName: service.name,
          orderCode,
          statusLabel: 'Request Received — Pending',
          message: callbackMsg,
          amountInr: price > 0 ? price : null,
          state: challanStateLabel,
          ctaLabel: 'Track Request Status',
        });
      }
      return {
        ok: true,
        order: formatServiceOrder(latest),
        wallet_balance_inr: reserved.newBalance,
      };
    }

    // 2. Execute strictly allowlisted upstream provider request server-side.
    const isCodeNaxus = service.provider === 'codenaxus';
    const apiRes = isCodeNaxus
      ? codeNaxus
        ? await codeNaxus.executeCatalogService(service, upstreamParams)
        : { ok: false, httpStatus: 503, code: 503, message: 'Service provider is not configured.' }
      : await primeApi.executeCatalogService(service, upstreamParams);
    const activeProviderMode = isCodeNaxus ? (codeNaxus ? codeNaxus.mode : 'mock') : primeApi.mode;
    const doneAt = new Date().toISOString();

    if (apiRes.ok) {
      const artifact = extractBinaryArtifact(apiRes.data);
      let filePath = null;
      let fileMime = null;
      let fileExt = null;
      if (artifact) {
        filePath = saveArtifactFile(artifact);
        fileMime = artifact.mimeType;
        fileExt = artifact.ext;
      }
      const cleanData = stripLargeStrings(apiRes.data);
      const nextStatus =
        apiRes.data?.order_status === 'PENDING' && service.responseType === 'async' ? 'PENDING' : 'SUCCESS';
      // Per PrimeAPI docs, some 2-step calls (e.g. step=send or step=verify) return charged=0 -> refund reserved fee.
      const upstreamChargedZero = apiRes.charged === 0 && price > 0;
      const effectivePrice = upstreamChargedZero ? 0 : price;
      let finalBalance = reserved.newBalance;

      if (upstreamChargedZero) {
        finalBalance = runInTransaction(db, () => {
          db.prepare(
            'UPDATE users SET wallet_balance_inr = ROUND(wallet_balance_inr + ?, 2), updated_at = ? WHERE id = ?'
          ).run(price, doneAt, userId);
          const balRow = db.prepare('SELECT wallet_balance_inr FROM users WHERE id = ?').get(userId);
          const balAfter = Math.round(Number(balRow.wallet_balance_inr) * 100) / 100;
          db.prepare(
            `INSERT INTO wallet_transactions (user_id, type, amount_inr, balance_after_inr, ref_type, ref_code, note, created_at)
             VALUES (?, 'CREDIT_REFUND', ?, ?, 'service_order', ?, ?, ?)`
          ).run(userId, price, balAfter, orderCode, `Free step refund (charged ₹0 upstream): ${service.name}`, doneAt);
          return balAfter;
        });
      }

      db.prepare(
        `UPDATE service_orders
         SET status = ?, response_json = ?, file_path = ?, file_mime = ?, file_ext = ?,
             price_charged_inr = ?, refunded = ?,
             wholesale_cost_inr = ?, primeapi_ref_id = ?, primeapi_message = ?, updated_at = ?
         WHERE id = ?`
      ).run(
        nextStatus,
        cleanData ? JSON.stringify(cleanData) : null,
        filePath,
        fileMime,
        fileExt,
        effectivePrice,
        upstreamChargedZero ? 1 : 0,
        apiRes.charged !== undefined ? Number(apiRes.charged) : null,
        apiRes.ref_id || null,
        apiRes.message || 'Success',
        doneAt,
        reserved.id
      );

      logAudit(db, {
        actorUserId: userId,
        action: 'service.executed',
        entityType: 'service_order',
        entityId: orderCode,
        ip,
        metadata: { slug: service.slug, priceInr: effectivePrice, status: nextStatus, mode: activeProviderMode, provider: service.provider || 'primeapi' },
      });

      logServiceAudit(db, {
        serviceSlug: service.slug,
        categoryId: service.categoryId,
        userId,
        orderCode,
        event: 'EXECUTED',
        status: nextStatus === 'PENDING' ? 'PENDING' : 'OK',
        priceInr: effectivePrice,
        providerRef: apiRes.ref_id || null,
        durationMs: performance.now() - execStartMs,
        summarySafe: validated.summary,
        ip,
      });

      const latest = db.prepare('SELECT * FROM service_orders WHERE id = ?').get(reserved.id);
      if (telegram && telegram.enabled) {
        const u = db.prepare('SELECT name, email, phone FROM users WHERE id = ? LIMIT 1').get(userId);
        telegram
          .sendTelegramNotifications(
            {
              dedupeKey: `svc_api_ok:${orderCode}`,
              requestType: 'service_order',
              emoji: nextStatus === 'PENDING' ? '🔔' : '📦',
              title: nextStatus === 'PENDING' ? 'NEW SERVICE ORDER (PENDING)' : 'NEW SERVICE ORDER COMPLETED',
              requestId: orderCode,
              customerName: u?.name || null,
              customerMobile: u?.phone || null,
              customerEmail: u?.email || null,
              service: service.name,
              status: nextStatus,
              amountInr: effectivePrice,
              details: validated.summary,
              source: 'Amar Sarathi Website',
              adminUrl: `${config.baseUrl}/admin?tab=orders`,
            },
            { background: true }
          )
          .catch(() => {});
      }
      return {
        ok: true,
        order: formatServiceOrder(latest),
        wallet_balance_inr: finalBalance,
      };
    }

    // 3. Upstream failed (4xx/5xx) or returned 202 (not charged upstream): refund wallet atomically!
    // Never leave a refunded paid order in PENDING (prevents unpaid "pending" status drift).
    const isPending202 = apiRes.code === 202;
    const refundedOrderStatus = isPending202 && price <= 0 ? 'PENDING' : 'REFUNDED';
    const failAuditStatus = isPending202 && price <= 0 ? 'PENDING' : price > 0 ? 'REFUNDED' : 'FAILED';
    const rawDiagMsg = `[${apiRes.code}] ${apiRes.message || 'Provider error'}`;
    const userMsg = formatUserFriendlyError({
      code: apiRes.code,
      rawMessage: apiRes.message,
      refundInr: price,
      kind: 'catalog',
    });
    const refundedBalance = runInTransaction(db, () => {
      let balAfter = reserved.newBalance;
      if (price > 0) {
        db.prepare(
          'UPDATE users SET wallet_balance_inr = ROUND(wallet_balance_inr + ?, 2), updated_at = ? WHERE id = ?'
        ).run(price, doneAt, userId);
        const balRow = db.prepare('SELECT wallet_balance_inr FROM users WHERE id = ?').get(userId);
        balAfter = Math.round(Number(balRow.wallet_balance_inr) * 100) / 100;
        db.prepare(
          `INSERT INTO wallet_transactions (user_id, type, amount_inr, balance_after_inr, ref_type, ref_code, note, created_at)
           VALUES (?, 'CREDIT_REFUND', ?, ?, 'service_order', ?, ?, ?)`
        ).run(
          userId,
          price,
          balAfter,
          orderCode,
          `Auto-refund: ${service.name}`,
          doneAt
        );
      }
      db.prepare(
        `UPDATE service_orders
         SET status = ?, refunded = ?, primeapi_message = ?, updated_at = ?
         WHERE id = ?`
      ).run(refundedOrderStatus, price > 0 ? 1 : 0, userMsg, doneAt, reserved.id);
      return balAfter;
    });

    logAudit(db, {
      actorUserId: userId,
      action: 'service.failed_refunded',
      entityType: 'service_order',
      entityId: orderCode,
      ip,
      metadata: { slug: service.slug, code: apiRes.code, refunded: price > 0 },
    });

    logServiceAudit(db, {
      serviceSlug: service.slug,
      categoryId: service.categoryId,
      userId,
      orderCode,
      event: 'FAILED_REFUNDED',
      status: failAuditStatus,
      priceInr: price,
      providerRef: apiRes.ref_id || null,
      durationMs: performance.now() - execStartMs,
      summarySafe: rawDiagMsg,
      ip,
    });

    const latest = db.prepare('SELECT * FROM service_orders WHERE id = ?').get(reserved.id);
    if (telegram && telegram.enabled) {
      const u = db.prepare('SELECT name, email, phone FROM users WHERE id = ? LIMIT 1').get(userId);
      telegram
        .sendTelegramNotifications(
          {
            dedupeKey: `svc_api_fail:${orderCode}`,
            requestType: 'order_outcome',
            emoji: '↩️',
            title: refundedOrderStatus === 'REFUNDED' ? 'SERVICE FAILED & AUTO-REFUNDED' : 'SERVICE ORDER FAILED',
            requestId: orderCode,
            customerName: u?.name || null,
            customerMobile: u?.phone || null,
            customerEmail: u?.email || null,
            service: service.name,
            status: refundedOrderStatus,
            amountInr: price,
            details: rawDiagMsg,
            source: 'Amar Sarathi Website',
            adminUrl: `${config.baseUrl}/admin?tab=orders`,
          },
          { background: true }
        )
        .catch(() => {});
    }
    return {
      ok: false,
      code: isPending202 ? 202 : apiRes.httpStatus || 502,
      error: userMsg,
      order: formatServiceOrder(latest),
      wallet_balance_inr: refundedBalance,
    };
  }

  function validateResultUploadDataUri(raw) {
    if (!raw || typeof raw !== 'string') return { ok: false, error: 'Invalid file data.' };
    const trimmed = raw.trim();
    const pdfMatch = trimmed.match(/^data:application\/pdf;base64,([A-Za-z0-9+/=\s]+)$/i);
    if (pdfMatch) {
      const buf = Buffer.from(pdfMatch[1].replace(/\s+/g, ''), 'base64');
      if (buf.length < 10) return { ok: false, error: 'PDF file is empty or corrupted.' };
      if (buf.length > 10 * 1024 * 1024) return { ok: false, error: 'PDF exceeds 10 MB limit.' };
      if (buf.subarray(0, 5).toString('ascii') !== '%PDF-') {
        return { ok: false, error: 'Uploaded file does not have a valid PDF signature.' };
      }
      return { ok: true, value: { buffer: buf, mimeType: 'application/pdf', ext: '.pdf' } };
    }
    return validatePhotoDataUri(trimmed);
  }

  function completeManualServiceOrder({ orderId, actorUserId, message, resultFileDataUri, ip }) {
    const cleanMsg = String(message || 'Completed manually by admin.').trim().slice(0, 500);
    let uploadedArtifact = null;
    if (resultFileDataUri) {
      const checked = validateResultUploadDataUri(resultFileDataUri);
      if (!checked.ok) return { ok: false, code: 422, error: checked.error };
      uploadedArtifact = checked.value;
    }

    let notifyMeta = null;
    const res = runInTransaction(db, () => {
      const row = db.prepare('SELECT * FROM service_orders WHERE id = ? LIMIT 1').get(orderId);
      if (!row) return { ok: false, code: 404, error: 'Service order not found.' };
      if (row.status !== 'PENDING') {
        return { ok: false, code: 409, error: `Order is currently ${row.status} and cannot be completed.` };
      }
      const now = new Date().toISOString();
      let filePath = row.file_path;
      let fileMime = row.file_mime;
      let fileExt = row.file_ext;
      if (uploadedArtifact) {
        filePath = saveArtifactFile(uploadedArtifact);
        fileMime = uploadedArtifact.mimeType;
        fileExt = uploadedArtifact.ext;
      }

      let respObj = {};
      if (row.response_json) {
        try {
          respObj = JSON.parse(row.response_json) || {};
        } catch {
          respObj = {};
        }
      }
      if (row.service_slug === 'traffic-rto-challan' && respObj.paid !== true) {
        return {
          ok: false,
          code: 409,
          error: 'Customer has not paid the challan quote yet. Upload the Price Proof & Quote first.',
        };
      }
      if (row.service_slug === 'traffic-rto-challan' && uploadedArtifact && uploadedArtifact.mimeType !== 'application/pdf') {
        return {
          ok: false,
          code: 422,
          error: 'Final challan document must be a valid PDF file (%PDF- signature required).',
        };
      }
      respObj.manual_status = 'COMPLETED';
      if (row.service_slug === 'traffic-rto-challan') {
        respObj.challan_stage = 'COMPLETED';
      }
      respObj.completed_at = now;
      respObj.message = cleanMsg;
      if (uploadedArtifact) respObj.has_result_file = true;

      const upd = db
        .prepare(
          `UPDATE service_orders
           SET status = 'SUCCESS', response_json = ?, file_path = ?, file_mime = ?, file_ext = ?,
               primeapi_message = ?, updated_at = ?
           WHERE id = ? AND status = 'PENDING'`
        )
        .run(JSON.stringify(respObj), filePath, fileMime, fileExt, cleanMsg, now, row.id);
      if (upd.changes !== 1) return { ok: false, code: 409, error: 'Order was already updated.' };

      logAudit(db, {
        actorUserId,
        action: 'admin.service_order_completed',
        entityType: 'service_order',
        entityId: row.order_code,
        ip,
        metadata: { slug: row.service_slug, uploadedFile: Boolean(uploadedArtifact) },
      });
      logServiceAudit(db, {
        serviceSlug: row.service_slug,
        categoryId: row.category_id,
        userId: row.user_id,
        orderCode: row.order_code,
        event: 'MANUAL_COMPLETED',
        status: 'OK',
        priceInr: Number(row.price_charged_inr || 0),
        summarySafe: cleanMsg.slice(0, 120),
        ip,
      });

      const latest = db
        .prepare(
          `SELECT so.*, u.name AS user_name, u.email AS user_email, u.phone AS user_phone
           FROM service_orders so JOIN users u ON u.id = so.user_id WHERE so.id = ?`
        )
        .get(row.id);
      notifyMeta = {
        userEmail: latest.user_email,
        userName: latest.user_name,
        serviceSlug: latest.service_slug,
        serviceName: latest.service_name,
        orderCode: latest.order_code,
        statusLabel: latest.service_slug === 'traffic-rto-challan' ? 'Completed — Final Challan PDF Ready' : 'Completed',
        message: cleanMsg,
        amountInr: Number(latest.price_charged_inr || 0) > 0 ? Number(latest.price_charged_inr) : null,
        state: respObj.challan_state || null,
        ctaLabel: latest.service_slug === 'traffic-rto-challan' && filePath
          ? 'Download Challan PDF'
          : filePath
            ? 'View & Download'
            : 'View Order Status',
      };
      return { ok: true, order: formatServiceOrder(latest, { includeAdmin: true }) };
    });
    if (res.ok && notifyMeta) notifyOrderUpdate(notifyMeta);
    return res;
  }

  function rejectManualServiceOrder({ orderId, actorUserId, reason, ip }) {
    const cleanReason = String(reason || 'Rejected manually by admin.').trim().slice(0, 300);
    let notifyMeta = null;
    const res = runInTransaction(db, () => {
      const row = db.prepare('SELECT * FROM service_orders WHERE id = ? LIMIT 1').get(orderId);
      if (!row) return { ok: false, code: 404, error: 'Service order not found.' };
      if (row.status !== 'PENDING') {
        return { ok: false, code: 409, error: `Order is currently ${row.status} and cannot be rejected.` };
      }
      const now = new Date().toISOString();
      let existingResp = {};
      if (row.response_json) {
        try {
          existingResp = JSON.parse(row.response_json) || {};
        } catch {
          existingResp = {};
        }
      }
      // Anti-fraud guard: NEVER refund an unpaid quoted traffic-rto-challan request.
      const isUnpaidChallan = row.service_slug === 'traffic-rto-challan' && existingResp.paid !== true;
      const price = Math.round(Number(row.price_charged_inr || 0) * 100) / 100;
      const shouldRefund = !isUnpaidChallan && price > 0 && !row.refunded;
      const nextStatus = shouldRefund ? 'REFUNDED' : 'FAILED';

      const upd = db
        .prepare(
          `UPDATE service_orders
           SET status = ?, refunded = ?, primeapi_message = ?, updated_at = ?
           WHERE id = ? AND status = 'PENDING'`
        )
        .run(nextStatus, shouldRefund ? 1 : row.refunded, cleanReason, now, row.id);
      if (upd.changes !== 1) return { ok: false, code: 409, error: 'Order was already updated.' };

      let newBalance = null;
      if (shouldRefund) {
        db.prepare(
          'UPDATE users SET wallet_balance_inr = ROUND(wallet_balance_inr + ?, 2), updated_at = ? WHERE id = ?'
        ).run(price, now, row.user_id);
        const balRow = db.prepare('SELECT wallet_balance_inr FROM users WHERE id = ?').get(row.user_id);
        newBalance = Math.round(Number(balRow.wallet_balance_inr) * 100) / 100;
        db.prepare(
          `INSERT INTO wallet_transactions (user_id, type, amount_inr, balance_after_inr, ref_type, ref_code, note, created_at)
           VALUES (?, 'CREDIT_REFUND', ?, ?, 'service_order', ?, ?, ?)`
        ).run(row.user_id, price, newBalance, row.order_code, `Manual reject refund: ${cleanReason}`, now);
      }

      logAudit(db, {
        actorUserId,
        action: 'admin.service_order_rejected',
        entityType: 'service_order',
        entityId: row.order_code,
        ip,
        metadata: { slug: row.service_slug, refundedInr: shouldRefund ? price : 0, reason: cleanReason },
      });
      logServiceAudit(db, {
        serviceSlug: row.service_slug,
        categoryId: row.category_id,
        userId: row.user_id,
        orderCode: row.order_code,
        event: 'MANUAL_REJECTED',
        status: shouldRefund ? 'REFUNDED' : 'FAILED',
        priceInr: price,
        summarySafe: cleanReason.slice(0, 120),
        ip,
      });

      const latest = db
        .prepare(
          `SELECT so.*, u.name AS user_name, u.email AS user_email, u.phone AS user_phone
           FROM service_orders so JOIN users u ON u.id = so.user_id WHERE so.id = ?`
        )
        .get(row.id);
      notifyMeta = {
        userEmail: latest.user_email,
        userName: latest.user_name,
        serviceSlug: latest.service_slug,
        serviceName: latest.service_name,
        orderCode: latest.order_code,
        statusLabel: shouldRefund ? 'Rejected & Refunded' : 'Rejected',
        message: cleanReason,
        refundedInr: shouldRefund ? price : null,
        ctaLabel: 'View Order History',
      };
      return { ok: true, order: formatServiceOrder(latest, { includeAdmin: true }), refunded_inr: shouldRefund ? price : 0, wallet_balance_inr: newBalance };
    });
    if (res.ok && notifyMeta) notifyOrderUpdate(notifyMeta);
    return res;
  }

  function getAdminOrderKyc({ orderId, actorUserId, ip }) {
    const row = db
      .prepare('SELECT id, order_code, service_slug, category_id, user_id, request_enc, file_path, file_mime FROM service_orders WHERE id = ? LIMIT 1')
      .get(orderId);
    if (!row) return { ok: false, code: 404, error: 'Service order not found.' };
    let parsed = {};
    try {
      const dec = decryptText(row.request_enc, config.dataEncryptionKey);
      parsed = JSON.parse(dec) || {};
    } catch {
      return { ok: false, code: 500, error: 'Unable to decrypt order details.' };
    }
    logAudit(db, {
      actorUserId,
      action: 'admin.service_order_kyc_revealed',
      entityType: 'service_order',
      entityId: row.order_code,
      ip,
      metadata: { slug: row.service_slug },
    });
    logServiceAudit(db, {
      serviceSlug: row.service_slug,
      categoryId: row.category_id,
      userId: actorUserId,
      orderCode: row.order_code,
      event: 'KYC_REVEALED',
      status: 'OK',
      priceInr: 0,
      summarySafe: `Admin revealed encrypted KYC for ${row.order_code}`,
      ip,
    });
    return {
      ok: true,
      kyc: {
        order_code: row.order_code,
        service_slug: row.service_slug,
        vehicle_number: parsed.vehicle_number || null,
        mobile_number: parsed.mobile_number || parsed.mobile || null,
        pan_number: parsed.pan_number || null,
        aadhaar_number: parsed.aadhaar_number || null,
        vehicle_type: parsed.vehicle_type || null,
        insurance_type: parsed.insurance_type || null,
        owner_name: parsed.owner_name || null,
        notes: parsed.notes || null,
        terms_accepted: Boolean(parsed.terms_accepted),
        has_file: Boolean(row.file_path),
        file_mime: row.file_mime || null,
      },
    };
  }

  function quoteChallanOrder({
    orderId,
    actorUserId,
    amount,
    serviceCharge = 0,
    state,
    states,
    message,
    screenshotDataUri,
    resultFileDataUri,
    ip,
  }) {
    const parsedAmount = parseStrictMoney(amount, { min: 1, max: 100000 });
    if (parsedAmount === null) {
      return {
        ok: false,
        code: 422,
        field: 'amount',
        error: 'Challan amount must be a valid number between ₹1 and ₹1,00,000 (max 2 decimals).',
      };
    }
    let parsedServiceCharge = 0;
    if (serviceCharge !== undefined && serviceCharge !== null && serviceCharge !== '') {
      const checkedCharge = parseStrictMoney(serviceCharge, { min: 0, max: 50000 });
      if (checkedCharge === null) {
        return {
          ok: false,
          code: 422,
          field: 'service_charge',
          error: 'Service charge must be a valid number between ₹0 and ₹50,000 (max 2 decimals).',
        };
      }
      parsedServiceCharge = checkedCharge;
    }
    const totalAmount = Math.round((parsedAmount + parsedServiceCharge) * 100) / 100;

    // Accept multi-state array (`states`) or legacy single/comma-separated string (`state`).
    // If omitted during admin quote, keep the state(s) the customer already selected on submission.
    const rawStateList = Array.isArray(states)
      ? states
      : typeof state === 'string' && state.trim()
        ? state.split(',')
        : [];
    const hasExplicitStates = states !== undefined || (typeof state === 'string' && state.trim() !== '');
    const explicitUniqueStates = [];
    const seenStates = new Set();
    for (const item of rawStateList) {
      const cleanItem = String(item || '').trim();
      if (!cleanItem) continue;
      if (!PRIMEAPI_STATES_SET.has(cleanItem)) {
        return {
          ok: false,
          code: 422,
          field: 'state',
          error: `Invalid Indian State or Union Territory: ${cleanItem.slice(0, 40)}.`,
        };
      }
      if (!seenStates.has(cleanItem)) {
        seenStates.add(cleanItem);
        explicitUniqueStates.push(cleanItem);
      }
    }
    if (Array.isArray(states) && !explicitUniqueStates.length) {
      return {
        ok: false,
        code: 422,
        field: 'state',
        error: 'Select at least one valid Indian State or Union Territory.',
      };
    }
    const cleanNote = String(message || '').trim().slice(0, 300);
    let uploadedScreenshot = null;
    if (screenshotDataUri) {
      const checkedShot = validatePhotoDataUri(screenshotDataUri);
      if (!checkedShot.ok) {
        return { ok: false, code: 422, field: 'screenshot', error: `Screenshot: ${checkedShot.error}` };
      }
      uploadedScreenshot = checkedShot.value;
    }
    let uploadedArtifact = null;
    if (resultFileDataUri) {
      const checked = validateResultUploadDataUri(resultFileDataUri);
      if (!checked.ok) return { ok: false, code: 422, error: checked.error };
      uploadedArtifact = checked.value;
    }

    let notifyMeta = null;
    const res = runInTransaction(db, () => {
      const row = db.prepare('SELECT * FROM service_orders WHERE id = ? LIMIT 1').get(orderId);
      if (!row) return { ok: false, code: 404, error: 'Service order not found.' };
      if (row.service_slug !== 'traffic-rto-challan') {
        return { ok: false, code: 400, error: 'Quote upload is only supported for Traffic / RTO Challan requests.' };
      }
      if (row.status !== 'PENDING') {
        return { ok: false, code: 409, error: `Order is currently ${row.status} and cannot be quoted.` };
      }
      let respObj = {};
      if (row.response_json) {
        try {
          respObj = JSON.parse(row.response_json) || {};
        } catch {
          respObj = {};
        }
      }
      if (respObj.paid === true) {
        return { ok: false, code: 409, error: 'This challan has already been paid. Use Complete & Upload instead.' };
      }

      const fallbackStates = Array.isArray(respObj.challan_states) && respObj.challan_states.length
        ? respObj.challan_states
        : respObj.challan_state
          ? String(respObj.challan_state).split(',').map((s) => s.trim()).filter(Boolean)
          : [];
      const uniqueStates = hasExplicitStates && explicitUniqueStates.length ? explicitUniqueStates : fallbackStates;
      if (!uniqueStates.length) {
        return {
          ok: false,
          code: 422,
          field: 'state',
          error: 'Select at least one valid Indian State or Union Territory.',
        };
      }
      const cleanState = uniqueStates.join(', ');

      const now = new Date().toISOString();
      let filePath = row.file_path;
      let fileMime = row.file_mime;
      let fileExt = row.file_ext;
      if (uploadedArtifact) {
        filePath = saveArtifactFile(uploadedArtifact);
        fileMime = uploadedArtifact.mimeType;
        fileExt = uploadedArtifact.ext;
      }
      let previewPath = respObj.preview_file_path || null;
      let previewMime = respObj.preview_file_mime || null;
      if (uploadedScreenshot) {
        previewPath = saveArtifactFile(uploadedScreenshot);
        previewMime = uploadedScreenshot.mimeType;
      }

      const breakdownText = parsedServiceCharge > 0
        ? `₹${parsedAmount.toFixed(2)} + Service Charge ₹${parsedServiceCharge.toFixed(2)} = Total ₹${totalAmount.toFixed(2)}`
        : `₹${totalAmount.toFixed(2)}`;
      const statusMsg = cleanNote
        ? `Challan updated: ${breakdownText} (${cleanState}) — ${cleanNote}. Pay from your wallet to download your challan.`
        : `Challan updated: ${breakdownText} (${cleanState}). Pay from your wallet to download your challan.`;

      const hasPreview =
        Boolean(previewPath) ||
        (Boolean(filePath) && (fileMime === 'image/jpeg' || fileMime === 'image/png'));

      const nextResp = {
        ...respObj,
        challan_stage: 'AWAITING_PAYMENT',
        challan_amount_inr: parsedAmount,
        service_charge_inr: parsedServiceCharge,
        total_amount_inr: totalAmount,
        challan_state: cleanState,
        challan_states: uniqueStates,
        paid: false,
        has_result_file: Boolean(filePath),
        has_preview: hasPreview,
        preview_file_path: previewPath,
        preview_file_mime: previewMime,
        quoted_at: now,
        admin_note: cleanNote || null,
        message: statusMsg,
      };

      const upd = db
        .prepare(
          `UPDATE service_orders
           SET price_charged_inr = ?, response_json = ?, file_path = ?, file_mime = ?, file_ext = ?,
               primeapi_message = ?, updated_at = ?
           WHERE id = ? AND status = 'PENDING'`
        )
        .run(totalAmount, JSON.stringify(nextResp), filePath, fileMime, fileExt, statusMsg, now, row.id);
      if (upd.changes !== 1) return { ok: false, code: 409, error: 'Order was already updated.' };

      logAudit(db, {
        actorUserId,
        action: 'admin.challan_quoted',
        entityType: 'service_order',
        entityId: row.order_code,
        ip,
        metadata: {
          challanAmountInr: parsedAmount,
          serviceChargeInr: parsedServiceCharge,
          totalAmountInr: totalAmount,
          state: cleanState,
          hasScreenshot: Boolean(previewPath),
          hasFile: Boolean(filePath),
        },
      });
      logServiceAudit(db, {
        serviceSlug: row.service_slug,
        categoryId: row.category_id,
        userId: row.user_id,
        orderCode: row.order_code,
        event: 'ADMIN_UPDATED',
        status: 'PENDING',
        priceInr: totalAmount,
        summarySafe: `Quoted ${breakdownText} (${cleanState})`,
        ip,
      });

      const latest = db
        .prepare(
          `SELECT so.*, u.name AS user_name, u.email AS user_email, u.phone AS user_phone
           FROM service_orders so JOIN users u ON u.id = so.user_id WHERE so.id = ?`
        )
        .get(row.id);
      notifyMeta = {
        userEmail: latest.user_email,
        userName: latest.user_name,
        serviceSlug: latest.service_slug,
        serviceName: latest.service_name,
        orderCode: latest.order_code,
        statusLabel: 'Action Required — Quote Ready',
        message: statusMsg,
        amountInr: totalAmount,
        state: cleanState,
        ctaLabel: 'View Screenshot & Pay Challan',
      };
      return { ok: true, order: formatServiceOrder(latest, { includeAdmin: true }) };
    });
    if (res.ok && notifyMeta) notifyOrderUpdate(notifyMeta);
    return res;
  }

  /**
   * Resolves an inline preview screenshot (strictly JPG/PNG only) for a Traffic / RTO Challan quote.
   * Never serves PDFs or arbitrary files before payment — the /file endpoint remains 402-locked.
   */
  function resolveChallanPreview({ orderId, userId, role }) {
    const row = db
      .prepare(
        'SELECT user_id, service_slug, response_json, file_path, file_mime FROM service_orders WHERE id = ? LIMIT 1'
      )
      .get(orderId);
    if (!row || row.service_slug !== 'traffic-rto-challan') {
      return { ok: false, code: 404, error: 'Preview not found.' };
    }
    if (row.user_id !== userId && role !== 'admin') {
      return { ok: false, code: 404, error: 'Preview not found.' };
    }
    let respObj = {};
    try {
      respObj = row.response_json ? JSON.parse(row.response_json) || {} : {};
    } catch {
      respObj = {};
    }
    const ALLOWED_PREVIEW_MIMES = new Set(['image/jpeg', 'image/png']);
    let targetRel = null;
    let targetMime = null;
    if (respObj.preview_file_path && ALLOWED_PREVIEW_MIMES.has(respObj.preview_file_mime)) {
      targetRel = respObj.preview_file_path;
      targetMime = respObj.preview_file_mime;
    } else if (
      respObj.challan_stage === 'AWAITING_PAYMENT' &&
      respObj.paid !== true &&
      row.file_path &&
      ALLOWED_PREVIEW_MIMES.has(row.file_mime)
    ) {
      targetRel = row.file_path;
      targetMime = row.file_mime;
    }
    if (!targetRel || !targetMime) {
      return { ok: false, code: 404, error: 'No preview screenshot attached yet.' };
    }
    const safePath = resolveSafeArtifactPath(targetRel);
    if (!safePath) {
      return { ok: false, code: 404, error: 'Preview screenshot missing or expired.' };
    }
    return { ok: true, safePath, mimeType: targetMime };
  }

  function payChallanFromWallet({ orderId, userId, ip }) {
    let notifyUserMeta = null;
    let notifyAdminMeta = null;
    const txRes = runInTransaction(db, () => {
      const row = db
        .prepare('SELECT * FROM service_orders WHERE id = ? AND user_id = ? LIMIT 1')
        .get(orderId, userId);
      if (!row) return { ok: false, code: 404, error: 'Challan order not found.' };
      if (row.service_slug !== 'traffic-rto-challan') {
        return { ok: false, code: 400, error: 'Not a Traffic / RTO Challan order.' };
      }
      let respObj = {};
      if (row.response_json) {
        try {
          respObj = JSON.parse(row.response_json) || {};
        } catch {
          respObj = {};
        }
      }
      if (respObj.paid === true) {
        return { ok: false, code: 409, error: 'This challan has already been paid.' };
      }
      if (row.status !== 'PENDING' || respObj.challan_stage !== 'AWAITING_PAYMENT') {
        return { ok: false, code: 409, error: 'Challan quote is not ready for payment yet.' };
      }

      const amount = Math.round(Number(row.price_charged_inr || 0) * 100) / 100;
      if (!Number.isFinite(amount) || amount < 1) {
        return { ok: false, code: 409, error: 'Invalid challan quote amount. Please wait for team update.' };
      }

      const now = new Date().toISOString();
      const debited = db
        .prepare(
          'UPDATE users SET wallet_balance_inr = ROUND(wallet_balance_inr - ?, 2), updated_at = ? WHERE id = ? AND wallet_balance_inr >= ?'
        )
        .run(amount, now, userId, amount);
      if (debited.changes !== 1) {
        const cur = db.prepare('SELECT wallet_balance_inr FROM users WHERE id = ?').get(userId);
        const bal = Math.round(Number(cur?.wallet_balance_inr || 0) * 100) / 100;
        return {
          ok: false,
          code: 402,
          error: `Insufficient wallet balance (₹${bal.toFixed(2)}). Please add money (min ₹500) to pay ₹${amount.toFixed(2)}.`,
          wallet_balance_inr: bal,
        };
      }

      const newBal = Math.round(
        Number(db.prepare('SELECT wallet_balance_inr FROM users WHERE id = ?').get(userId).wallet_balance_inr || 0) * 100
      ) / 100;

      db.prepare(
        `INSERT INTO wallet_transactions (user_id, type, amount_inr, balance_after_inr, ref_type, ref_code, note, created_at)
         VALUES (?, 'DEBIT_ORDER', ?, ?, 'service_order', ?, ?, ?)`
      ).run(userId, -amount, newBal, row.order_code, `Traffic / RTO Challan (${respObj.challan_state || ''})`, now);

      const hasActualPdf = Boolean(row.file_path && row.file_mime === 'application/pdf');
      const nextStatus = hasActualPdf ? 'SUCCESS' : 'PENDING';
      const nextStage = hasActualPdf ? 'COMPLETED' : 'PAID';
      const nextMsg = hasActualPdf
        ? `Payment successful! ₹${amount.toFixed(2)} deducted from wallet. Your final challan PDF is ready to download.`
        : `Payment received! ₹${amount.toFixed(2)} deducted from wallet. Our team will upload your final challan PDF shortly.`;

      const nextResp = {
        ...respObj,
        paid: true,
        paid_at: now,
        challan_stage: nextStage,
        message: nextMsg,
      };
      db.prepare(
        `UPDATE service_orders
         SET status = ?, response_json = ?, primeapi_message = ?, updated_at = ?
         WHERE id = ? AND status = 'PENDING'`
      ).run(nextStatus, JSON.stringify(nextResp), nextMsg, now, row.id);

      logAudit(db, {
        actorUserId: userId,
        action: 'service.challan_paid',
        entityType: 'service_order',
        entityId: row.order_code,
        ip,
        metadata: { amountInr: amount, state: respObj.challan_state || null, hasActualPdf },
      });
      logServiceAudit(db, {
        serviceSlug: row.service_slug,
        categoryId: row.category_id,
        userId,
        orderCode: row.order_code,
        event: 'EXECUTED',
        status: hasActualPdf ? 'OK' : 'PENDING',
        priceInr: amount,
        providerRef: row.order_code,
        summarySafe: `Paid ₹${amount.toFixed(2)} (${respObj.challan_state || ''})`,
        ip,
      });

      const latest = db
        .prepare(
          `SELECT so.*, u.name AS user_name, u.email AS user_email
           FROM service_orders so JOIN users u ON u.id = so.user_id WHERE so.id = ?`
        )
        .get(row.id);
      notifyAdminMeta = {
        eventLabel: hasActualPdf ? 'Challan Paid (Completed)' : 'Challan Paid — Upload Final PDF',
        serviceName: 'Traffic / RTO Challan',
        orderCode: row.order_code,
        userId,
        amountInr: amount,
        state: respObj.challan_state || null,
        summarySafe: `Paid ₹${amount.toFixed(2)}${respObj.challan_state ? ` · ${respObj.challan_state}` : ''}`,
      };
      notifyUserMeta = {
        userEmail: latest.user_email,
        userName: latest.user_name,
        serviceSlug: row.service_slug,
        serviceName: 'Traffic / RTO Challan',
        orderCode: row.order_code,
        statusLabel: hasActualPdf ? 'Completed — Final Challan PDF Ready' : 'Paid — Final PDF Pending',
        message: nextMsg,
        amountInr: amount,
        state: respObj.challan_state || null,
        ctaLabel: hasActualPdf ? 'Download Challan PDF' : 'Track Order Status',
      };
      return { ok: true, order: formatServiceOrder(latest), wallet_balance_inr: newBal };
    });
    if (txRes.ok) {
      if (notifyAdminMeta) notifyAdminManualAlert(notifyAdminMeta);
      if (notifyUserMeta) notifyOrderUpdate(notifyUserMeta);
    }
    return txRes;
  }

  return {
    getPublicCatalog,
    getPublicCatalogResponse,
    getAdminCatalog,
    resolveServicePricing,
    validateServiceParams,
    executeService,
    quoteChallanOrder,
    resolveChallanPreview,
    payChallanFromWallet,
    completeManualServiceOrder,
    rejectManualServiceOrder,
    getAdminOrderKyc,
    formatServiceOrder,
    resolveSafeArtifactPath,
  };
}

module.exports = { createCatalogService, validateServiceParams, extractBinaryArtifact, validateRcDocumentDataUri };
