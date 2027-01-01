'use strict';

const zlib = require('node:zlib');
const crypto = require('node:crypto');

const MOCK_LL_COST_INR = 10.0;
const MOCK_RESET_COST_INR = 2.0;

/**
 * Generates a real valid minimal PNG proof screenshot in memory for Sandbox mode.
 * Avoids external image dependencies or fake corrupted buffers.
 */
function generateMockProofPngBuffer() {
  const width = 480;
  const height = 280;
  const raw = Buffer.alloc((width * 3 + 1) * height);

  for (let y = 0; y < height; y++) {
    const rowStart = y * (width * 3 + 1);
    raw[rowStart] = 0; // filter byte None
    for (let x = 0; x < width; x++) {
      const idx = rowStart + 1 + x * 3;
      const inBorder = x < 12 || x >= width - 12 || y < 12 || y >= height - 12;
      const inBanner = y >= 12 && y < 64 && x >= 12 && x < width - 12;
      const inBadge =
        y >= 110 && y < 170 && x >= 110 && x < 370 && (x < 122 || x >= 358 || y < 118 || y >= 162);
      const inStampFill = y >= 118 && y < 162 && x >= 122 && x < 358;

      if (inBorder) {
        raw[idx] = 15;
        raw[idx + 1] = 118;
        raw[idx + 2] = 110;
      } else if (inBanner) {
        raw[idx] = 16;
        raw[idx + 1] = 42;
        raw[idx + 2] = 67;
      } else if (inBadge) {
        raw[idx] = 4;
        raw[idx + 1] = 120;
        raw[idx + 2] = 87;
      } else if (inStampFill) {
        raw[idx] = 230;
        raw[idx + 1] = 244;
        raw[idx + 2] = 241;
      } else {
        raw[idx] = 248;
        raw[idx + 1] = 250;
        raw[idx + 2] = 252;
      }
    }
  }

  function crc32(buf) {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) {
      c ^= buf[i];
      for (let k = 0; k < 8; k++) {
        c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      }
    }
    return (c ^ 0xffffffff) >>> 0;
  }

  function chunk(type, data) {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const typeBuf = Buffer.from(type, 'ascii');
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
    return Buffer.concat([len, typeBuf, data, crcBuf]);
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB color type
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const idat = zlib.deflateSync(raw);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', idat),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/**
 * Generates a real valid minimal PDF 1.4 document in memory for Sandbox PDF services.
 * Avoids corrupted dummy buffers so browser PDF viewers open the file cleanly.
 */
function generateMockPdfBuffer(title, subtitle) {
  const safe = (s) => String(s || '').replace(/[^\x20-\x7E]/g, '').replace(/[()\\]/g, '\\$&').slice(0, 72);
  const stream = [
    'BT',
    '/F1 18 Tf',
    '48 720 Td',
    `(${safe(title)}) Tj`,
    '/F1 12 Tf',
    '0 -28 Td',
    `(${safe(subtitle)}) Tj`,
    '0 -22 Td',
    '(SarathiDesk Sandbox Mode - Generated locally for testing.) Tj',
    'ET',
  ].join('\n');

  const objects = [
    '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n',
    '2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n',
    '3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj\n',
    `4 0 obj << /Length ${Buffer.byteLength(stream, 'utf8')} >> stream\n${stream}\nendstream endobj\n`,
    '5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj\n',
  ];

  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(pdf, 'utf8'));
    pdf += obj;
  }
  const xrefPos = Buffer.byteLength(pdf, 'utf8');
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i < offsets.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer << /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  return Buffer.from(pdf, 'utf8');
}

function makeRefId(prefix = 'REF') {
  const now = new Date();
  const stamp = [
    String(now.getUTCFullYear()).slice(-2),
    String(now.getUTCMonth() + 1).padStart(2, '0'),
    String(now.getUTCDate()).padStart(2, '0'),
    String(now.getUTCHours()).padStart(2, '0'),
    String(now.getUTCMinutes()).padStart(2, '0'),
    String(now.getUTCSeconds()).padStart(2, '0'),
  ].join('');
  return `${prefix}${stamp}${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
}

function formatPrimeTimestamp(date = new Date()) {
  const ist = new Date(date.getTime() + 5.5 * 60 * 60 * 1000);
  return ist.toISOString().replace('T', ' ').slice(0, 19);
}

function isPrimeApiSuccess(httpOk, data) {
  if (!httpOk || !data || typeof data !== 'object') return false;
  // Per PrimeAPI docs-download, HTTP/code 202 means "accepted / still preparing" and NOT charged.
  if (Number(data.code) === 202) return false;
  const st = data.status;
  // Per PrimeAPI docs-download (#doc-response), services like LL Exam Pass may return
  // boolean true OR text status values such as "success", "200", or "PENDING".
  if (st === true || st === 200) return true;
  if (typeof st === 'string') {
    const upper = st.trim().toUpperCase();
    return upper === 'SUCCESS' || upper === '200' || upper === 'PENDING' || upper === 'PROCESSING' || upper === 'COMPLETED';
  }
  return false;
}

function summarizeValidationErrors(errors) {
  if (!errors || typeof errors !== 'object') return '';
  const parts = [];
  const clean = (s) => String(s || '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, 80);
  if (Array.isArray(errors)) {
    for (const item of errors.slice(0, 4)) {
      const txt = clean(item);
      if (txt) parts.push(txt);
    }
  } else {
    for (const [k, v] of Object.entries(errors).slice(0, 4)) {
      const key = clean(k).slice(0, 32);
      const val = Array.isArray(v) ? clean(v[0]) : clean(v);
      if (key && val) parts.push(`${key}: ${val}`);
    }
  }
  return parts.join('; ').slice(0, 240);
}

function createPrimeApiClient(config, db) {
  const isMock = config.primeapiMode !== 'live';

  async function liveRequest(endpoint, { method = 'POST', body = null } = {}) {
    const url = `${config.primeapiBaseUrl}/${endpoint.replace(/^\/+/, '')}`;
    const headers = {
      ApiKey: config.primeapiApiKey,
      Accept: 'application/json',
    };
    const options = {
      method,
      headers,
      redirect: 'manual',
      signal: AbortSignal.timeout(config.primeapiTimeoutMs),
    };
    if (method !== 'GET' && body !== null) {
      headers['Content-Type'] = 'application/json';
      options.body = JSON.stringify(body);
    }

    let response;
    try {
      response = await fetch(url, options);
    } catch (err) {
      const msg = err?.name === 'TimeoutError'
        ? 'PrimeAPI request timed out.'
        : 'Unable to reach PrimeAPI upstream server.';
      return { ok: false, httpStatus: 503, code: 503, message: msg, raw: null };
    }

    if (response.status >= 300 && response.status < 400) {
      return {
        ok: false,
        httpStatus: 502,
        code: 502,
        message: 'PrimeAPI returned an unexpected redirect (blocked for security).',
        raw: null,
      };
    }

    let data = null;
    try {
      data = await response.json();
    } catch {
      return {
        ok: false,
        httpStatus: response.status,
        code: response.status,
        message: 'PrimeAPI returned a non-JSON response.',
        raw: null,
      };
    }

    const code = Number(data.code || response.status);
    const ok = response.status !== 202 && code !== 202 && isPrimeApiSuccess(response.ok, data);
    const parsedCharged = data.charged !== undefined ? Number(data.charged) : undefined;
    const parsedBalance = data.balance !== undefined ? Number(data.balance) : undefined;
    const parsedLatency = data.latency_ms !== undefined ? Number(data.latency_ms) : undefined;
    const parsedAttempts = data.attempts !== undefined ? Number(data.attempts) : undefined;
    let message = typeof data.message === 'string' && data.message.trim()
      ? data.message.trim()
      : ok
        ? 'Success'
        : 'PrimeAPI error';
    if (!ok && data.errors) {
      const errSummary = summarizeValidationErrors(data.errors);
      if (errSummary) message = `${message} (${errSummary})`;
    }
    return {
      ok,
      httpStatus: response.status,
      code,
      message,
      charged: Number.isFinite(parsedCharged) ? parsedCharged : undefined,
      balance: Number.isFinite(parsedBalance) ? parsedBalance : undefined,
      latency_ms: Number.isFinite(parsedLatency) ? parsedLatency : undefined,
      attempts: Number.isFinite(parsedAttempts) ? parsedAttempts : undefined,
      ref_id: data.ref_id || null,
      ordered_service: typeof data.ordered_service === 'string' ? data.ordered_service : null,
      served_by: typeof data.served_by === 'string' ? data.served_by : null,
      data: data.data || null,
      raw: data,
    };
  }

  function getMockWalletBalance() {
    const row = db.prepare('SELECT balance_inr FROM mock_primeapi_wallet WHERE id = 1').get();
    return row ? Number(row.balance_inr) : 0;
  }

  function adjustMockWallet(deltaInr) {
    const now = new Date().toISOString();
    db.prepare(
      'UPDATE mock_primeapi_wallet SET balance_inr = ROUND(balance_inr + ?, 2), updated_at = ? WHERE id = 1'
    ).run(deltaInr, now);
    return getMockWalletBalance();
  }

  async function submitLlExamPass({ application_id, dob, password, state, photo }) {
    if (!isMock) {
      const payload = { application_id, dob, password, state };
      if (photo) payload.photo = photo;
      return liveRequest('ll-exam-pass', { method: 'POST', body: payload });
    }

    // Duplicate check matching PrimeAPI 409 contract.
    const dup = db
      .prepare(
        "SELECT order_id FROM mock_primeapi_orders WHERE application_id = ? AND order_status IN ('PENDING', 'PROCESSING', 'COMPLETED') LIMIT 1"
      )
      .get(application_id);
    if (dup) {
      return {
        ok: false,
        httpStatus: 409,
        code: 409,
        message: 'Duplicate application_id: an active or completed order already exists (Sandbox).',
      };
    }

    const bal = getMockWalletBalance();
    if (bal < MOCK_LL_COST_INR) {
      return {
        ok: false,
        httpStatus: 402,
        code: 402,
        message: 'Low wallet balance in Sandbox PrimeAPI account.',
      };
    }

    const orderId = `ORD${crypto.randomBytes(5).toString('hex').toUpperCase()}`;
    const refId = makeRefId('REF');
    const createdAt = formatPrimeTimestamp();
    const newBalance = adjustMockWallet(-MOCK_LL_COST_INR);

    db.prepare(
      `INSERT INTO mock_primeapi_orders
       (order_id, ref_id, application_id, state, dob, order_status, charged_inr, created_at)
       VALUES (?, ?, ?, ?, ?, 'PENDING', ?, ?)`
    ).run(orderId, refId, application_id, state, dob, MOCK_LL_COST_INR, createdAt);

    return {
      ok: true,
      httpStatus: 200,
      code: 200,
      service: 'll-exam-pass',
      ref_id: refId,
      charged: MOCK_LL_COST_INR,
      balance: newBalance,
      message: 'Request received. It is PENDING - check it with the status API. (Sandbox)',
      data: {
        order_id: orderId,
        application_id,
        state,
        order_status: 'PENDING',
      },
    };
  }

  async function getLlExamPassStatus({ order_id }) {
    if (!isMock) {
      return liveRequest('ll-exam-pass-status', { method: 'POST', body: { order_id } });
    }

    const row = db
      .prepare('SELECT * FROM mock_primeapi_orders WHERE order_id = ? OR ref_id = ? LIMIT 1')
      .get(order_id, order_id);
    if (!row) {
      return { ok: false, httpStatus: 404, code: 404, message: 'Sandbox order not found.' };
    }

    return {
      ok: true,
      httpStatus: 200,
      code: 200,
      service: 'll-exam-pass-status',
      ref_id: makeRefId('REF'),
      charged: 0,
      balance: getMockWalletBalance(),
      message: 'Success',
      data: {
        order_id: row.order_id,
        application_id: row.application_id,
        state: row.state,
        order_status: row.order_status,
        remark: row.remark || '',
        message: row.message || '',
        screenshot_available: Boolean(row.screenshot_available),
        refunded: Boolean(row.refunded),
        created_at: row.created_at,
        processed_at: row.processed_at,
      },
    };
  }

  async function getLlExamPassScreenshot({ order_id }) {
    if (!isMock) {
      return liveRequest('ll-exam-pass-screenshot', { method: 'POST', body: { order_id } });
    }

    const row = db
      .prepare('SELECT * FROM mock_primeapi_orders WHERE order_id = ? OR ref_id = ? LIMIT 1')
      .get(order_id, order_id);
    if (!row) {
      return { ok: false, httpStatus: 404, code: 404, message: 'Sandbox order not found.' };
    }
    if (row.order_status === 'PENDING' || row.order_status === 'PROCESSING') {
      return {
        ok: false,
        httpStatus: 202,
        code: 202,
        message: 'Screenshot is not ready yet. Order is still processing.',
      };
    }
    if (row.order_status === 'REJECTED') {
      return {
        ok: false,
        httpStatus: 400,
        code: 400,
        message: 'No screenshot is available for a rejected order.',
      };
    }

    const png = generateMockProofPngBuffer();
    return {
      ok: true,
      httpStatus: 200,
      code: 200,
      service: 'll-exam-pass-screenshot',
      ref_id: makeRefId('REF'),
      charged: 0,
      balance: getMockWalletBalance(),
      message: 'Success',
      data: {
        order_id: row.order_id,
        mime_type: 'image/png',
        screenshot_base64: png.toString('base64'),
      },
    };
  }

  async function resetLlExamPassPassword({ order_id }) {
    if (!isMock) {
      return liveRequest('ll-exam-pass-password-reset', { method: 'POST', body: { order_id } });
    }

    const row = db
      .prepare(
        'SELECT * FROM mock_primeapi_orders WHERE order_id = ? OR ref_id = ? OR application_id = ? LIMIT 1'
      )
      .get(order_id, order_id, order_id);
    if (!row) {
      return { ok: false, httpStatus: 400, code: 400, message: 'Order not found in Sandbox.' };
    }
    if (row.order_status !== 'PENDING' && row.order_status !== 'PROCESSING') {
      return {
        ok: false,
        httpStatus: 400,
        code: 400,
        message: 'Password reset works only while order is PENDING or PROCESSING.',
      };
    }

    const bal = getMockWalletBalance();
    if (bal < MOCK_RESET_COST_INR) {
      return {
        ok: false,
        httpStatus: 402,
        code: 402,
        message: 'Low wallet balance in Sandbox PrimeAPI account.',
      };
    }
    const newBalance = adjustMockWallet(-MOCK_RESET_COST_INR);
    return {
      ok: true,
      httpStatus: 200,
      code: 200,
      service: 'll-exam-pass-password-reset',
      ref_id: makeRefId('REF'),
      charged: MOCK_RESET_COST_INR,
      balance: newBalance,
      message:
        "The LL test password has been sent again to the applicant's registered mobile number. (Sandbox)",
      data: {
        order_id: row.order_id,
        application_id: row.application_id,
        sent: true,
      },
    };
  }

  async function getBalance() {
    if (!isMock) {
      return liveRequest('balance', { method: 'GET' });
    }
    return {
      ok: true,
      httpStatus: 200,
      code: 200,
      balance: getMockWalletBalance(),
      currency: 'INR',
      mock: true,
    };
  }

  /**
   * Calls PrimeAPI's free GET /services endpoint to inspect live active/inactive
   * status and current wholesale pricing for every service.
   */
  async function fetchServicesCatalog() {
    if (!isMock) {
      const res = await liveRequest('services', { method: 'GET' });
      const list = Array.isArray(res.raw?.services) ? res.raw.services : null;
      if (!res.ok || !list) {
        return {
          ok: false,
          httpStatus: res.httpStatus || 502,
          code: res.code || 502,
          message: res.message || 'PrimeAPI returned an invalid services catalog.',
          services: null,
        };
      }
      return {
        ok: true,
        httpStatus: res.httpStatus,
        code: res.code,
        mock: false,
        services: list,
      };
    }

    const { SERVICES } = require('./data/primeapiCatalog');
    return {
      ok: true,
      httpStatus: 200,
      code: 200,
      mock: true,
      services: SERVICES.map((s) => ({
        slug: s.slug,
        name: s.name,
        price: s.wholesalePriceInr,
        available: s.enabledByDefault !== false,
      })),
    };
  }

  /**
   * Sandbox-only helper used by Admin Console to simulate upstream status transitions.
   */
  function simulateMockOrderStatus(orderId, targetStatus, customRemark) {
    if (!isMock) {
      return { ok: false, error: 'Simulation is only available in Sandbox mode.' };
    }
    const row = db
      .prepare('SELECT * FROM mock_primeapi_orders WHERE order_id = ? LIMIT 1')
      .get(orderId);
    if (!row) {
      return { ok: false, error: 'Sandbox order not found.' };
    }
    const now = formatPrimeTimestamp();
    if (targetStatus === 'PROCESSING') {
      db.prepare(
        `UPDATE mock_primeapi_orders
         SET order_status = 'PROCESSING', remark = ?, message = ?
         WHERE order_id = ?`
      ).run(
        customRemark || 'Exam is currently in progress.',
        'Your LL exam is being processed. Please check back shortly.',
        orderId
      );
    } else if (targetStatus === 'COMPLETED') {
      db.prepare(
        `UPDATE mock_primeapi_orders
         SET order_status = 'COMPLETED', remark = ?, message = ?, screenshot_available = 1, processed_at = ?
         WHERE order_id = ?`
      ).run(
        customRemark || 'Your LL test has been passed successfully.',
        'Your LL test has been passed successfully. Please download your LL from the Sarathi Parivahan website.\n\nआपका एलएल टेस्ट सफलतापूर्वक पास हो गया है।',
        now,
        orderId
      );
    } else if (targetStatus === 'REJECTED') {
      const wasRefunded = Boolean(row.refunded);
      if (!wasRefunded) {
        adjustMockWallet(row.charged_inr);
      }
      db.prepare(
        `UPDATE mock_primeapi_orders
         SET order_status = 'REJECTED', remark = ?, message = ?, screenshot_available = 0, refunded = 1, processed_at = ?
         WHERE order_id = ?`
      ).run(
        customRemark || 'Invalid SMS password provided.',
        'Order rejected: Please verify your SMS password and DOB and submit again. Amount auto-refunded to wallet.',
        now,
        orderId
      );
    } else {
      return { ok: false, error: 'Invalid target status.' };
    }
    return { ok: true };
  }

  /**
   * Executes any allowlisted catalog service from src/data/primeapiCatalog.js.
   * Strictly expects a validated ServiceDef from the server-side catalog map (zero SSRF).
   */
  async function executeCatalogService(service, params) {
    if (!service || !service.slug) {
      return { ok: false, httpStatus: 400, code: 400, message: 'Invalid service definition.' };
    }
    if (service.provider === 'codenaxus' || service.slug === 'voter-mobile-link-instant-2') {
      return {
        ok: false,
        httpStatus: 400,
        code: 400,
        message: 'This service is no longer routed through PrimeAPI.',
      };
    }

    if (!isMock) {
      let endpoint = service.slug;
      let body = null;
      if (service.method === 'GET') {
        const qs = new URLSearchParams();
        for (const [k, v] of Object.entries(params || {})) {
          if (v !== null && v !== undefined && v !== '') qs.set(k, String(v));
        }
        const query = qs.toString();
        if (query) endpoint = `${service.slug}?${query}`;
      } else {
        body = { ...(params || {}) };
      }
      return liveRequest(endpoint, { method: service.method, body });
    }

    const isFreeStep =
      (service.slug === 'aadhar-advance-details-with-photo' && params?.step === 'send') ||
      (service.slug === 'aadhaar-otp-send' && params?.step === 'verify');
    const cost = isFreeStep ? 0 : Number(service.wholesalePriceInr || 0);
    const bal = getMockWalletBalance();
    if (cost > 0 && bal < cost) {
      return {
        ok: false,
        httpStatus: 402,
        code: 402,
        message: `Low wallet balance in Sandbox PrimeAPI account (need ₹${cost.toFixed(2)}).`,
      };
    }

    const refId = makeRefId('REF');
    const newBalance = cost > 0 ? adjustMockWallet(-cost) : bal;
    const summaryVal =
      Object.values(params || {}).find((v) => typeof v === 'string' && v.length < 40 && !v.startsWith('data:')) ||
      'SAMPLE';

    let data;
    let message = 'Success (Sandbox)';
    if (service.responseType === 'pdf') {
      const pdfBuf = generateMockPdfBuffer(service.name, `Ref: ${refId} | Input: ${summaryVal}`);
      data = {
        ref_id: refId,
        service: service.slug,
        mime_type: 'application/pdf',
        base64_pdf: pdfBuf.toString('base64'),
      };
      message = `${service.name} generated successfully (Sandbox PDF).`;
    } else if (service.responseType === 'image') {
      const pngBuf = generateMockProofPngBuffer();
      data = {
        ref_id: refId,
        service: service.slug,
        mime_type: 'image/png',
        residentPhoto: pngBuf.toString('base64'),
      };
      message = `${service.name} image fetched successfully (Sandbox).`;
    } else if (service.responseType === 'otp') {
      data = {
        ref_id: refId,
        session_id: `SES${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
        verified: service.slug.includes('verify'),
        message: service.slug.includes('verify')
          ? 'OTP verified successfully (Sandbox).'
          : 'OTP sent to registered mobile (Sandbox).',
      };
      message = data.message;
    } else if (service.responseType === 'async') {
      data = {
        order_id: `ORD${crypto.randomBytes(5).toString('hex').toUpperCase()}`,
        ref_id: refId,
        order_status: service.slug.includes('status') ? 'COMPLETED' : 'PENDING',
        remark: service.slug.includes('status')
          ? 'Order processed successfully (Sandbox).'
          : 'Request accepted and queued (Sandbox).',
      };
      message = data.remark;
    } else {
      data = {
        service: service.slug,
        category: service.categoryName,
        reference: refId,
        query_preview: String(summaryVal).slice(0, 32),
        status: 'VERIFIED',
        verified_at: formatPrimeTimestamp(),
        note: 'Sandbox preview response — switch PRIMEAPI_MODE=live with your API key for live records.',
      };
    }

    return {
      ok: true,
      httpStatus: 200,
      code: 200,
      service: service.slug,
      ref_id: refId,
      charged: cost,
      balance: newBalance,
      message,
      data,
    };
  }

  return {
    isMock,
    mode: isMock ? 'mock' : 'live',
    submitLlExamPass,
    getLlExamPassStatus,
    getLlExamPassScreenshot,
    resetLlExamPassPassword,
    getBalance,
    fetchServicesCatalog,
    executeCatalogService,
    simulateMockOrderStatus,
  };
}

module.exports = { createPrimeApiClient, isPrimeApiSuccess };
