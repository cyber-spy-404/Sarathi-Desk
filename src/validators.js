'use strict';

const { PRIMEAPI_STATES_SET, PHOTO_MIN_BYTES, PHOTO_MAX_BYTES } = require('./constants');

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const PHONE_RE = /^[6-9]\d{9}$/;
const APP_ID_RE = /^\d{8,16}$/;
const LL_PASSWORD_RE = /^[A-Z0-9]{6}$/;
const UTR_RE = /^[A-Z0-9]{10,22}$/;
const UPI_ID_RE = /^[a-zA-Z0-9._-]{2,64}@[a-zA-Z][a-zA-Z0-9]{1,32}$/;

function normalizeEmail(raw) {
  return String(raw || '').trim().toLowerCase();
}

function normalizePhone(raw) {
  const digits = String(raw || '').replace(/\D/g, '');
  if (digits.length === 12 && digits.startsWith('91')) return digits.slice(2);
  if (digits.length === 11 && digits.startsWith('0')) return digits.slice(1);
  return digits;
}

function normalizeIdentifier(raw) {
  const trimmed = String(raw || '').trim();
  if (trimmed.includes('@')) {
    return { type: 'email', value: normalizeEmail(trimmed) };
  }
  return { type: 'phone', value: normalizePhone(trimmed) };
}

const CITY_RE = /^[A-Za-z][A-Za-z .'-]{1,79}$/;

function validateRegisterInput(body) {
  const rawName = String(body?.name || '').trim();
  const name = rawName.replace(/\s+/g, ' ');
  const rawEmail = String(body?.email || '').trim();
  const email = normalizeEmail(rawEmail);
  const rawPhone = String(body?.phone || '').trim();
  const phone = normalizePhone(rawPhone);
  const password = String(body?.password || '');
  const hasConfirm =
    body !== null &&
    typeof body === 'object' &&
    (Object.prototype.hasOwnProperty.call(body, 'confirm_password') ||
      Object.prototype.hasOwnProperty.call(body, 'confirmPassword'));
  const confirmPassword = hasConfirm
    ? String(body.confirm_password ?? body.confirmPassword ?? '')
    : null;
  const rawState = String(body?.state || '').trim();
  const rawCityInput = String(body?.city || '').trim();
  const rawCity = rawCityInput.replace(/\s+/g, ' ');

  if (rawName.length > 80 || name.length < 2 || name.length > 80) {
    return { ok: false, field: 'name', error: 'Full name must be between 2 and 80 characters.' };
  }
  if (rawEmail.length > 160 || !EMAIL_RE.test(email) || email.length > 160) {
    return { ok: false, field: 'email', error: 'Enter a valid email address (max 160 characters).' };
  }
  if (rawPhone.length > 16 || !PHONE_RE.test(phone)) {
    return { ok: false, field: 'phone', error: 'Enter a valid 10-digit Indian mobile number.' };
  }
  if (rawState.length > 60 || (rawState && !PRIMEAPI_STATES_SET.has(rawState))) {
    return { ok: false, field: 'state', error: 'Select a valid State or Union Territory from the list.' };
  }
  if (rawCityInput.length > 80 || (rawCity && !CITY_RE.test(rawCity))) {
    return { ok: false, field: 'city', error: 'Enter a valid city name (2–80 letters).' };
  }
  if (password.length < 8 || password.length > 128) {
    return { ok: false, field: 'password', error: 'Password must be between 8 and 128 characters.' };
  }
  if (hasConfirm && confirmPassword !== password) {
    return { ok: false, field: 'confirm_password', error: 'Passwords do not match.' };
  }

  return {
    ok: true,
    value: {
      name,
      email,
      phone,
      password,
      state: rawState || null,
      city: rawCity || null,
    },
  };
}

function validateLoginInput(body) {
  const rawIdentifier = String(body?.identifier || body?.email || body?.phone || '').trim();
  const password = String(body?.password || '');
  if (!rawIdentifier) {
    return { ok: false, field: 'identifier', error: 'Enter your email address or mobile number.' };
  }
  if (rawIdentifier.length > 160) {
    return { ok: false, field: 'identifier', error: 'Email or mobile number is too long (max 160 characters).' };
  }
  if (!password) {
    return { ok: false, field: 'password', error: 'Enter your password.' };
  }
  if (password.length > 128) {
    return { ok: false, field: 'password', error: 'Password exceeds maximum allowed length (128 characters).' };
  }
  const id = normalizeIdentifier(rawIdentifier);
  if (id.type === 'email' && !EMAIL_RE.test(id.value)) {
    return { ok: false, field: 'identifier', error: 'Enter a valid email address.' };
  }
  if (id.type === 'phone' && !PHONE_RE.test(id.value)) {
    return { ok: false, field: 'identifier', error: 'Enter a valid 10-digit mobile number or email.' };
  }
  return { ok: true, value: { identifier: id, password } };
}

function parseAndValidateDob(rawDob, now = new Date()) {
  const cleaned = String(rawDob || '').trim().replace(/[-.\s]/g, '/');
  let dd;
  let mm;
  let yyyy;

  if (/^\d{8}$/.test(cleaned)) {
    dd = Number.parseInt(cleaned.slice(0, 2), 10);
    mm = Number.parseInt(cleaned.slice(2, 4), 10);
    yyyy = Number.parseInt(cleaned.slice(4, 8), 10);
  } else {
    const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(cleaned);
    if (!m) {
      return { ok: false, error: 'Date of birth must be in DD/MM/YYYY format.' };
    }
    dd = Number.parseInt(m[1], 10);
    mm = Number.parseInt(m[2], 10);
    yyyy = Number.parseInt(m[3], 10);
  }

  if (yyyy < 1900 || yyyy > now.getUTCFullYear()) {
    return { ok: false, error: 'Enter a valid birth year.' };
  }
  const check = new Date(Date.UTC(yyyy, mm - 1, dd));
  if (
    check.getUTCFullYear() !== yyyy ||
    check.getUTCMonth() !== mm - 1 ||
    check.getUTCDate() !== dd
  ) {
    return { ok: false, error: 'Date of birth is not a valid calendar date.' };
  }

  // Age check using IST calendar date (UTC+5:30).
  const istNow = new Date(now.getTime() + 5.5 * 60 * 60 * 1000);
  let age = istNow.getUTCFullYear() - yyyy;
  const monthDiff = istNow.getUTCMonth() + 1 - mm;
  if (monthDiff < 0 || (monthDiff === 0 && istNow.getUTCDate() < dd)) {
    age -= 1;
  }
  if (age < 16) {
    return { ok: false, error: 'Applicant must be at least 16 years old for a Learner Licence.' };
  }
  if (age > 120) {
    return { ok: false, error: 'Please verify the applicant date of birth.' };
  }

  const formatted = `${String(dd).padStart(2, '0')}/${String(mm).padStart(2, '0')}/${String(yyyy)}`;
  return { ok: true, value: formatted };
}

function validatePhotoDataUri(rawDataUri) {
  if (!rawDataUri) return { ok: true, value: null };
  if (typeof rawDataUri !== 'string') {
    return { ok: false, error: 'Photo must be a JPG or PNG image.' };
  }
  const match = /^data:(image\/(?:jpeg|png));base64,([A-Za-z0-9+/=\s]+)$/.exec(rawDataUri.trim());
  if (!match) {
    return { ok: false, error: 'Photo must be a valid JPG or PNG image data URI.' };
  }
  const declaredMime = match[1];
  const base64Body = match[2].replace(/\s+/g, '');
  const buffer = Buffer.from(base64Body, 'base64');

  if (buffer.length < PHOTO_MIN_BYTES) {
    return { ok: false, error: 'Photo file is too small (minimum 2 KB).' };
  }
  if (buffer.length > PHOTO_MAX_BYTES) {
    return { ok: false, error: 'Photo exceeds the 5 MB API limit. Please upload a smaller image.' };
  }

  // Verify magic bytes rather than trusting MIME declaration.
  const isJpeg =
    buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  const isPng =
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a;

  if ((declaredMime === 'image/jpeg' && !isJpeg) || (declaredMime === 'image/png' && !isPng)) {
    return { ok: false, error: 'Photo file content does not match JPG/PNG signature.' };
  }

  const ext = isPng ? '.png' : '.jpg';
  const normalizedDataUri = `data:${declaredMime};base64,${buffer.toString('base64')}`;
  return {
    ok: true,
    value: {
      mimeType: declaredMime,
      ext,
      buffer,
      sizeBytes: buffer.length,
      dataUri: normalizedDataUri,
    },
  };
}

function validateLlOrderInput(body) {
  const applicationId = String(body?.application_id || '').replace(/\s+/g, '');
  const llPassword = String(body?.password || '').replace(/\s+/g, '').toUpperCase();
  const stateInput = String(body?.state || '').trim() || 'Uttar Pradesh';

  if (!APP_ID_RE.test(applicationId)) {
    return {
      ok: false,
      field: 'application_id',
      error: 'Application number must be 8 to 16 digits.',
    };
  }

  const dobResult = parseAndValidateDob(body?.dob);
  if (!dobResult.ok) {
    return { ok: false, field: 'dob', error: dobResult.error };
  }

  if (!LL_PASSWORD_RE.test(llPassword)) {
    return {
      ok: false,
      field: 'password',
      error: 'LL test password must be exactly 6 letters or digits from the SMS.',
    };
  }

  if (!PRIMEAPI_STATES_SET.has(stateInput)) {
    return {
      ok: false,
      field: 'state',
      error: 'Select a valid State or Union Territory from the list.',
    };
  }

  const photoResult = validatePhotoDataUri(body?.photo || null);
  if (!photoResult.ok) {
    return { ok: false, field: 'photo', error: photoResult.error };
  }

  let mode = null;
  if (body?.mode !== undefined && body?.mode !== null && String(body.mode).trim() !== '') {
    const rawMode = String(body.mode).trim().toLowerCase();
    if (rawMode !== 'manual' && rawMode !== 'api') {
      return {
        ok: false,
        field: 'mode',
        error: 'Invalid exam mode. Choose Manual Exam or Automatic (API Exam).',
      };
    }
    mode = rawMode;
  }

  return {
    ok: true,
    value: {
      applicationId,
      dob: dobResult.value,
      llPassword,
      state: stateInput,
      photo: photoResult.value,
      mode,
    },
  };
}

function validateUtr(rawUtr) {
  const cleaned = String(rawUtr || '').trim().replace(/\s+/g, '').toUpperCase();
  if (!UTR_RE.test(cleaned)) {
    return {
      ok: false,
      error: 'Enter a valid UTR / transaction reference (10 to 22 letters or digits).',
    };
  }
  if (/^(.)\1+$/.test(cleaned)) {
    return {
      ok: false,
      error: 'Enter a genuine UTR / transaction reference from your UPI app.',
    };
  }
  return { ok: true, value: cleaned };
}

function parseStrictMoney(rawValue, { min = 0, max = 50000 } = {}) {
  if (rawValue === null || rawValue === undefined || typeof rawValue === 'boolean' || typeof rawValue === 'object') {
    return null;
  }
  const str = String(rawValue).trim();
  if (!/^\d+(\.\d{1,2})?$/.test(str)) return null;
  const n = Number(str);
  if (!Number.isFinite(n) || n < min || n > max) return null;
  return Math.round(n * 100) / 100;
}

function validateSettingsInput(body) {
  const out = {};

  if (body.ll_exam_price_inr !== undefined) {
    const n = parseStrictMoney(body.ll_exam_price_inr, { min: 0, max: 50000 });
    if (n === null) {
      return { ok: false, field: 'll_exam_price_inr', error: 'LL exam price must be a valid amount between ₹0 and ₹50,000.' };
    }
    out.ll_exam_price_inr = n;
  }

  if (body.password_reset_price_inr !== undefined) {
    const n = parseStrictMoney(body.password_reset_price_inr, { min: 0, max: 10000 });
    if (n === null) {
      return {
        ok: false,
        field: 'password_reset_price_inr',
        error: 'Password reset price must be a valid amount between ₹0 and ₹10,000.',
      };
    }
    out.password_reset_price_inr = n;
  }

  if (body.min_wallet_topup_inr !== undefined) {
    const n = parseStrictMoney(body.min_wallet_topup_inr, { min: 1, max: 50000 });
    if (n === null) {
      return {
        ok: false,
        field: 'min_wallet_topup_inr',
        error: 'Minimum wallet top-up must be a valid amount between ₹1 and ₹50,000.',
      };
    }
    out.min_wallet_topup_inr = n;
  }

  if (body.upi_id !== undefined) {
    const upi = String(body.upi_id || '').trim();
    if (!UPI_ID_RE.test(upi)) {
      return { ok: false, field: 'upi_id', error: 'Enter a valid UPI ID (e.g. merchant@okaxis).' };
    }
    out.upi_id = upi;
  }

  if (body.upi_payee_name !== undefined) {
    const name = String(body.upi_payee_name || '').trim().replace(/\s+/g, ' ');
    if (name.length < 2 || name.length > 60) {
      return { ok: false, field: 'upi_payee_name', error: 'Payee name must be 2 to 60 characters.' };
    }
    out.upi_payee_name = name;
  }

  return { ok: true, value: out };
}

function getIstDateString(date = new Date()) {
  const ist = new Date(date.getTime() + 5.5 * 60 * 60 * 1000);
  const y = ist.getUTCFullYear();
  const m = String(ist.getUTCMonth() + 1).padStart(2, '0');
  const d = String(ist.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function validateTopupAmount(rawAmount, minAmountInr = 500) {
  if (rawAmount === null || rawAmount === undefined || typeof rawAmount === 'boolean') {
    return { ok: false, error: 'Enter a valid amount in rupees.' };
  }
  const str = String(rawAmount).trim();
  if (!/^\d+(\.\d{1,2})?$/.test(str)) {
    return { ok: false, error: 'Enter a valid positive amount with up to 2 decimal places.' };
  }
  const n = Number(str);
  if (!Number.isFinite(n)) {
    return { ok: false, error: 'Enter a valid amount in rupees.' };
  }
  if (n < minAmountInr) {
    return { ok: false, error: `Minimum amount to add to wallet is ₹${Number(minAmountInr).toFixed(2)}.` };
  }
  if (n > 100000) {
    return { ok: false, error: 'Maximum single wallet top-up is ₹1,00,000.00.' };
  }
  return { ok: true, value: Math.round(n * 100) / 100 };
}

module.exports = {
  normalizeEmail,
  normalizePhone,
  normalizeIdentifier,
  validateRegisterInput,
  validateLoginInput,
  parseAndValidateDob,
  validatePhotoDataUri,
  validateLlOrderInput,
  validateUtr,
  validateTopupAmount,
  parseStrictMoney,
  validateSettingsInput,
  getIstDateString,
};
