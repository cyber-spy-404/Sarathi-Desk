'use strict';

const crypto = require('node:crypto');
const { timingSafeEqualString } = require('./crypto');

const ORDER_NO_RE = /^[A-Za-z0-9_-]{4,80}$/;

function sanitizePayflowOrderNo(rawOrderNo) {
  if (typeof rawOrderNo !== 'string') return null;
  const trimmed = rawOrderNo.trim();
  return ORDER_NO_RE.test(trimmed) ? trimmed : null;
}

function sanitizeUpiIntent(rawIntent) {
  if (typeof rawIntent !== 'string') return null;
  const trimmed = rawIntent.trim();
  if (!trimmed.startsWith('upi://pay?') || trimmed.length > 1024) return null;
  if (/[\r\n\x00-\x1f\x7f]/.test(trimmed)) return null;
  if (!/[?&]pa=[^&\s]+/.test(trimmed) || !/[?&]am=\d+(\.\d{1,2})?/.test(trimmed)) return null;
  return trimmed;
}

/**
 * Verifies PayFlow's X-Webhook-Signature HMAC-SHA256 hex digest against the raw request body.
 * Matches: hmac.new(secret.encode(), raw_body, hashlib.sha256).hexdigest()
 */
function verifyPayflowWebhookSignature(rawBodyBuffer, signatureHeader, secret) {
  if (!secret || !signatureHeader || !Buffer.isBuffer(rawBodyBuffer)) return false;
  const provided = String(signatureHeader).trim().replace(/^sha256=/i, '').toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(provided)) return false;
  const expected = crypto.createHmac('sha256', String(secret)).update(rawBodyBuffer).digest('hex');
  return timingSafeEqualString(provided, expected);
}

/**
 * Validates that a PayFlow pay_url is strictly same-origin with baseUrl (or a safe relative path).
 * Blocks javascript:, data:, protocol-relative //, cross-origin phishing redirects, and http downgrade.
 */
function sanitizePayflowPayUrl(rawUrl, baseUrl) {
  if (!rawUrl || typeof rawUrl !== 'string' || !baseUrl) return null;
  const trimmed = rawUrl.trim();
  if (/[\r\n\x00-\x1f\x7f]/.test(trimmed)) return null;
  let expectedOrigin = null;
  try {
    expectedOrigin = new URL(String(baseUrl)).origin;
  } catch {
    return null;
  }
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) {
    try {
      const resolved = new URL(trimmed, expectedOrigin);
      return resolved.origin === expectedOrigin ? resolved.toString() : null;
    } catch {
      return null;
    }
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (parsed.origin !== expectedOrigin) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

/**
 * Adapter for pawan941394/payflow-upi-payment-gateway Merchant REST API v1.
 * Keeps X-Api-Key, X-Api-Secret, and webhook secrets strictly server-side.
 * Never follows 3xx redirects so API credentials cannot leak off-origin.
 */
function createPayflowClient(config) {
  const enabled = config.paymentGateway === 'payflow';

  async function request(endpoint, { method = 'GET', body = null } = {}) {
    const url = `${config.payflowBaseUrl}/${endpoint.replace(/^\/+/, '')}`;
    const headers = {
      'X-Api-Key': config.payflowApiKey,
      'X-Api-Secret': config.payflowApiSecret,
      Accept: 'application/json',
    };
    const options = {
      method,
      headers,
      redirect: 'manual',
      signal: AbortSignal.timeout(config.payflowTimeoutMs),
    };
    if (method !== 'GET' && body !== null) {
      headers['Content-Type'] = 'application/json';
      options.body = JSON.stringify(body);
    }

    let res;
    try {
      res = await fetch(url, options);
    } catch (err) {
      return {
        ok: false,
        httpStatus: 503,
        error: err?.name === 'TimeoutError' ? 'PayFlow gateway timed out.' : 'Unable to reach PayFlow gateway.',
      };
    }

    if (res.status >= 300 && res.status < 400) {
      return {
        ok: false,
        httpStatus: 502,
        error: 'PayFlow returned an unexpected redirect (blocked for security).',
      };
    }

    let data = null;
    try {
      data = await res.json();
    } catch {
      return { ok: false, httpStatus: res.status, error: 'PayFlow returned non-JSON response.' };
    }

    if (!res.ok) {
      return {
        ok: false,
        httpStatus: res.status,
        error: data?.detail || data?.message || data?.error || `PayFlow error (${res.status})`,
      };
    }
    return { ok: true, httpStatus: res.status, data };
  }

  async function createOrder({ amountInr, note, customerName }) {
    if (!enabled) return { ok: false, httpStatus: 400, error: 'PayFlow gateway is not enabled.' };
    const r = await request('api/v1/orders', {
      method: 'POST',
      body: {
        amount: Number(Number(amountInr).toFixed(2)),
        note: String(note || '').slice(0, 120),
        customer_name: String(customerName || 'Customer').slice(0, 80),
      },
    });
    if (!r.ok) return r;
    const d = r.data || {};
    const safeOrderNo = sanitizePayflowOrderNo(d.order_no);
    if (!safeOrderNo) {
      return { ok: false, httpStatus: 502, error: 'PayFlow returned an invalid order number.' };
    }
    return {
      ok: true,
      data: {
        order_no: safeOrderNo,
        status: String(d.status || 'pending').toLowerCase(),
        upi_intent: sanitizeUpiIntent(d.upi_intent),
        pay_url: sanitizePayflowPayUrl(d.pay_url, config.payflowBaseUrl),
        expires_at: typeof d.expires_at === 'string' ? d.expires_at : null,
      },
    };
  }

  async function getOrder(orderNo) {
    if (!enabled) return { ok: false, httpStatus: 400, error: 'PayFlow gateway is not enabled.' };
    const safeOrderNo = sanitizePayflowOrderNo(orderNo);
    if (!safeOrderNo) return { ok: false, httpStatus: 400, error: 'Invalid PayFlow order number.' };
    return request(`api/v1/orders/${encodeURIComponent(safeOrderNo)}`, { method: 'GET' });
  }

  async function recheckOrder(orderNo) {
    if (!enabled) return { ok: false, httpStatus: 400, error: 'PayFlow gateway is not enabled.' };
    const safeOrderNo = sanitizePayflowOrderNo(orderNo);
    if (!safeOrderNo) return { ok: false, httpStatus: 400, error: 'Invalid PayFlow order number.' };
    return request(`api/v1/orders/${encodeURIComponent(safeOrderNo)}/recheck`, { method: 'POST' });
  }

  return {
    enabled,
    mode: enabled ? 'payflow' : 'builtin',
    createOrder,
    getOrder,
    recheckOrder,
  };
}

module.exports = {
  createPayflowClient,
  verifyPayflowWebhookSignature,
  sanitizePayflowPayUrl,
  sanitizePayflowOrderNo,
  sanitizeUpiIntent,
  ORDER_NO_RE,
};
