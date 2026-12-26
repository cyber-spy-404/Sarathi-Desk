'use strict';

const QRCode = require('qrcode');
const { signEnvelope, verifyEnvelope, sha256Hex } = require('./crypto');

// Bounded FIFO cache to avoid redundant PNG/SVG QR encoding for repeated payment QR & receipt views.
const QR_CACHE_MAX = 250;
const qrCache = new Map();

function cacheGet(key) {
  return qrCache.get(key) || null;
}

function cacheSet(key, val) {
  if (qrCache.size >= QR_CACHE_MAX) {
    const firstKey = qrCache.keys().next().value;
    qrCache.delete(firstKey);
  }
  qrCache.set(key, val);
}

/**
 * Generates an inline-safe PNG QR data URL locally (never calls external QR APIs),
 * with bounded in-memory caching.
 */
async function generateQrDataUrl(text, options = {}) {
  const size = options.width || 240;
  const cacheKey = `png:${size}:${sha256Hex(text)}`;
  const hit = cacheGet(cacheKey);
  if (hit) return hit;

  const dataUrl = await QRCode.toDataURL(String(text), {
    type: 'image/png',
    errorCorrectionLevel: 'M',
    margin: 2,
    width: size,
    color: {
      dark: '#0F172A',
      light: '#FFFFFF',
    },
  });
  cacheSet(cacheKey, dataUrl);
  return dataUrl;
}

/**
 * Generates a crisp vector SVG QR data URL (dramatically faster than PNG rasterization
 * for single-use ephemeral QR login challenges).
 */
async function generateQrSvgDataUrl(text, options = {}) {
  const size = options.width || 240;
  const svg = await QRCode.toString(String(text), {
    type: 'svg',
    errorCorrectionLevel: 'M',
    margin: 2,
    width: size,
    color: {
      dark: '#0F172A',
      light: '#FFFFFF',
    },
  });
  return `data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}`;
}

/**
 * Builds a compliant NPCI UPI deep-link URI with fixed amount and unique transaction ref.
 */
function buildUpiPaymentUri({ upiId, payeeName, amountInr, txnRef, note }) {
  const amount = Number(amountInr).toFixed(2);
  const params = new URLSearchParams({
    pa: String(upiId).trim(),
    pn: String(payeeName).trim().slice(0, 50),
    am: amount,
    cu: 'INR',
    tr: String(txnRef).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 35),
    tn: String(note || `Order ${txnRef}`).replace(/[^\w\s-]/g, '').slice(0, 50),
  });
  return `upi://pay?${params.toString().replace(/\+/g, '%20')}`;
}

/**
 * Signs an ephemeral QR login challenge envelope using HMAC-SHA256.
 * Contains NO user credentials or session tokens — only challenge ID, random nonce, and expiry.
 */
function signQrLoginToken({ challengeId, nonce, expUnixSec }, secret) {
  return signEnvelope(
    {
      typ: 'll-qr-login',
      cid: challengeId,
      n: nonce,
      exp: expUnixSec,
    },
    secret
  );
}

function verifyQrLoginToken(token, secret, nowUnixSec = Math.floor(Date.now() / 1000)) {
  const payload = verifyEnvelope(token, secret);
  if (!payload) return { ok: false, error: 'Invalid QR code signature.' };
  if (payload.typ !== 'll-qr-login' || !payload.cid || !payload.n || !payload.exp) {
    return { ok: false, error: 'Malformed QR login payload.' };
  }
  if (Number(payload.exp) <= nowUnixSec) {
    return { ok: false, error: 'This QR code has expired. Refresh the login screen and try again.' };
  }
  return {
    ok: true,
    value: {
      challengeId: String(payload.cid),
      nonce: String(payload.n),
      expUnixSec: Number(payload.exp),
    },
  };
}

/**
 * Signs a tamper-evident payment receipt QR payload (for display/verification only).
 */
function signPaymentReceiptToken({ orderCode, amountInr, utr, verifiedAt }, secret) {
  return signEnvelope(
    {
      typ: 'll-pay-receipt',
      oc: orderCode,
      am: Number(amountInr).toFixed(2),
      utr,
      vt: verifiedAt,
    },
    secret
  );
}

module.exports = {
  generateQrDataUrl,
  generateQrSvgDataUrl,
  buildUpiPaymentUri,
  signQrLoginToken,
  verifyQrLoginToken,
  signPaymentReceiptToken,
};
