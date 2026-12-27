'use strict';

const BLOCKED_OVERRIDE_HEADERS = Object.freeze([
  'x-http-method-override',
  'x-method-override',
  'x-original-url',
  'x-rewrite-url',
  'x-override-url',
]);

const UNTRUSTED_HOST_HEADERS = Object.freeze([
  'x-forwarded-host',
  'x-original-host',
  'x-host',
]);

/**
 * Blocks classic HTTP proxy/interceptor smuggling & override headers (Burp-style tampering)
 * and TRACE/TRACK methods. Never trusts client-supplied role/payment headers.
 */
function createAntiTamperMiddleware(config) {
  return function antiTamper(req, res, next) {
    const method = String(req.method || '').toUpperCase();
    if (method === 'TRACE' || method === 'TRACK') {
      return res.status(405).json({ status: false, code: 405, error: 'HTTP method not allowed.' });
    }

    for (const hdr of BLOCKED_OVERRIDE_HEADERS) {
      if (req.headers[hdr] !== undefined) {
        return res.status(400).json({
          status: false,
          code: 400,
          error: 'Blocked override header.',
        });
      }
    }

    if (!config.trustProxy) {
      for (const hdr of UNTRUSTED_HOST_HEADERS) {
        if (req.headers[hdr] !== undefined) {
          return res.status(400).json({
            status: false,
            code: 400,
            error: 'Untrusted forwarded host header.',
          });
        }
      }
    }

    // Strip any spoofed internal privilege headers defensively so downstream handlers can never see them.
    delete req.headers['x-admin'];
    delete req.headers['x-role'];
    delete req.headers['x-user-id'];
    delete req.headers['x-payment-verified'];
    delete req.headers['x-wallet-credit'];

    // Block HTTP Parameter Pollution (duplicate query keys parsed as arrays).
    if (req.query && typeof req.query === 'object') {
      for (const val of Object.values(req.query)) {
        if (Array.isArray(val)) {
          return res.status(400).json({
            status: false,
            code: 400,
            error: 'Ambiguous duplicate query parameter.',
          });
        }
      }
    }

    return next();
  };
}

const DANGEROUS_PROTO_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function containsDangerousKey(obj, depth = 0, counter = { n: 0 }) {
  if (!obj || typeof obj !== 'object' || depth > 6) return false;
  const keys = Object.keys(obj);
  for (const k of keys) {
    counter.n += 1;
    if (counter.n > 200) return false;
    if (DANGEROUS_PROTO_KEYS.has(k)) return true;
    const v = obj[k];
    if (v && typeof v === 'object' && containsDangerousKey(v, depth + 1, counter)) {
      return true;
    }
  }
  return false;
}

/**
 * Rejects JSON bodies carrying __proto__, constructor, or prototype own-keys (prototype pollution guard).
 */
function rejectPrototypePollution(req, res, next) {
  if (req.body && typeof req.body === 'object' && containsDangerousKey(req.body)) {
    return res.status(400).json({
      status: false,
      code: 400,
      error: 'Forbidden property key in request body.',
    });
  }
  return next();
}

/**
 * Strictly parses positive integer route IDs (rejects "1abc", "1 OR 1=1", "0", "-5", overflow).
 */
function parsePositiveIntId(raw) {
  const s = String(raw ?? '').trim();
  if (!/^\d{1,12}$/.test(s)) return null;
  const n = Number(s);
  if (!Number.isSafeInteger(n) || n <= 0) return null;
  return n;
}

module.exports = { createAntiTamperMiddleware, rejectPrototypePollution, parsePositiveIntId };
