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
const MAX_BODY_DEPTH = 16;
const MAX_BODY_KEYS = 2000;

function inspectRequestBody(root) {
  if (!root || typeof root !== 'object') return null;
  const seen = new WeakSet();
  const stack = [{ obj: root, depth: 0 }];
  let keyCount = 0;

  while (stack.length > 0) {
    const { obj, depth } = stack.pop();
    if (seen.has(obj)) continue;
    seen.add(obj);
    if (depth > MAX_BODY_DEPTH) return 'limit';

    if (Array.isArray(obj)) {
      for (let i = 0; i < obj.length; i += 1) {
        keyCount += 1;
        if (keyCount > MAX_BODY_KEYS) return 'limit';
        const v = obj[i];
        if (v && typeof v === 'object') {
          stack.push({ obj: v, depth: depth + 1 });
        }
      }
      continue;
    }

    const keys = Object.keys(obj);
    for (let i = 0; i < keys.length; i += 1) {
      const k = keys[i];
      keyCount += 1;
      if (keyCount > MAX_BODY_KEYS) return 'limit';
      if (DANGEROUS_PROTO_KEYS.has(k)) return 'proto';
      const v = obj[k];
      if (v && typeof v === 'object') {
        stack.push({ obj: v, depth: depth + 1 });
      }
    }
  }
  return null;
}

/**
 * Rejects JSON bodies carrying __proto__, constructor, or prototype own-keys (fail-closed prototype pollution guard).
 */
function rejectPrototypePollution(req, res, next) {
  if (req.body && typeof req.body === 'object') {
    const violation = inspectRequestBody(req.body);
    if (violation === 'proto') {
      return res.status(400).json({
        status: false,
        code: 400,
        error: 'Forbidden property key in request body.',
      });
    }
    if (violation === 'limit') {
      return res.status(400).json({
        status: false,
        code: 400,
        error: 'Request body is too complex or deeply nested.',
      });
    }
  }
  return next();
}

/**
 * Strips CR/LF, quotes, path separators, and unsafe characters from Content-Disposition filenames.
 */
function sanitizeDownloadFilename(raw, fallback = 'download.bin') {
  const cleaned = String(raw || '')
    .replace(/[\r\n\0"/\\]+/g, '_')
    .replace(/\.{2,}/g, '_')
    .replace(/[^A-Za-z0-9._-]+/g, '_')
    .replace(/^[._]+/, '')
    .slice(0, 120);
  return cleaned || fallback;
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

module.exports = {
  createAntiTamperMiddleware,
  rejectPrototypePollution,
  parsePositiveIntId,
  sanitizeDownloadFilename,
};
