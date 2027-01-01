'use strict';

const crypto = require('node:crypto');

const VOTER_MOBILE_LINK_SLUG = 'voter-mobile-link-instant-2';
// Exact upstream path from CodeNaxus API docs (note verbatim "digtalprint" spelling).
const VOTER_MOBILE_LINK_PATH = '/digtalprint/Voter/mobile_link';
const BALANCE_PATH = '/api/balance';
const MOCK_VOTER_LINK_COST_INR = 10;

function makeRefId(prefix = 'CNX') {
  return `${prefix}${crypto.randomBytes(6).toString('hex').toUpperCase()}`;
}

function redactSecret(text, secret) {
  let out = String(text || '');
  if (secret && secret.length >= 4) {
    out = out.split(secret).join('[REDACTED]');
  }
  return out
    .replace(/([?&](?:apikey|api_key|key|token)=)[^&\s]+/gi, '$1[REDACTED]')
    .slice(0, 260);
}

function normalizeErrorCode(httpStatus, statusCode) {
  const sc = Number(statusCode);
  if (sc === 101) return 401;
  if (sc === 102) return 402;
  if (Number.isInteger(sc) && sc >= 400 && sc <= 599) return sc;
  if (Number.isInteger(httpStatus) && httpStatus >= 400 && httpStatus <= 599) return httpStatus;
  return 502;
}

/**
 * Zero-dependency CodeNaxus API client (server-side only, SSRF-allowlisted paths).
 * Currently powers `voter-mobile-link-instant-2` (Voter Card Mobile Link).
 */
function createCodeNaxusClient(config) {
  const cnx = config.codenaxus || {};
  const apiKey = String(cnx.apiKey || '').trim();
  const baseUrl = String(cnx.baseUrl || 'https://codenaxus.xyz').replace(/\/+$/, '');
  const timeoutMs = Number(cnx.timeoutMs) > 0 ? Number(cnx.timeoutMs) : 25000;
  const isMock = cnx.mode !== 'live' || !apiKey;

  async function linkVoterMobile({ epic, mobile }) {
    const cleanEpic = String(epic || '').trim().toUpperCase();
    const cleanMobile = String(mobile || '').replace(/\D/g, '');
    if (!/^[A-Z0-9/-]{6,20}$/.test(cleanEpic)) {
      return {
        ok: false,
        httpStatus: 400,
        code: 400,
        message: 'Please Enter Valid EPIC Number',
      };
    }
    if (!/^[6-9]\d{9}$/.test(cleanMobile)) {
      return {
        ok: false,
        httpStatus: 400,
        code: 400,
        message: 'Please enter a valid 10-digit mobile number.',
      };
    }

    if (isMock) {
      const refId = makeRefId('CNX');
      const appNo = makeRefId('CNXAPP');
      return {
        ok: true,
        httpStatus: 200,
        code: 100,
        service: VOTER_MOBILE_LINK_SLUG,
        ref_id: refId,
        charged: MOCK_VOTER_LINK_COST_INR,
        message: 'Voter mobile number has been successfully linked with the EPIC record (Sandbox).',
        data: {
          epic_number: cleanEpic,
          mobile: cleanMobile,
          application_no: appNo,
          reference_id: refId,
          status: 'LINKED',
          message: 'Voter mobile number has been successfully linked with the EPIC record (Sandbox).',
        },
      };
    }

    // Strict allowlisted endpoint URL — never accepts user-controlled paths or hosts.
    const url = new URL(`${baseUrl}${VOTER_MOBILE_LINK_PATH}`);
    url.searchParams.set('apikey', apiKey);
    url.searchParams.set('epic', cleanEpic);
    url.searchParams.set('mobile', cleanMobile);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let httpRes;
    let rawText = '';
    try {
      httpRes = await fetch(url.toString(), {
        method: 'GET',
        headers: { Accept: 'application/json' },
        redirect: 'error',
        signal: controller.signal,
      });
      rawText = await httpRes.text();
    } catch (err) {
      const isTimeout = err?.name === 'AbortError';
      return {
        ok: false,
        httpStatus: isTimeout ? 504 : 502,
        code: isTimeout ? 504 : 502,
        message: isTimeout
          ? 'Provider timed out while linking mobile number.'
          : redactSecret(err?.message || 'Unable to reach provider.', apiKey),
      };
    } finally {
      clearTimeout(timer);
    }

    let json = null;
    try {
      json = rawText ? JSON.parse(rawText) : null;
    } catch {
      return {
        ok: false,
        httpStatus: httpRes.status || 502,
        code: httpRes.status >= 400 ? httpRes.status : 502,
        message: 'Provider returned an invalid response.',
      };
    }

    const statusStr = String(json?.Status ?? json?.status ?? '').trim().toLowerCase();
    const statusCode = Number(json?.StatusCode ?? json?.statusCode ?? json?.code);
    const succeeded = httpRes.ok && (statusStr === 'success' || statusCode === 100 || statusCode === 200);

    if (!succeeded) {
      const errCode = normalizeErrorCode(httpRes.status, statusCode);
      const rawErrMsg =
        json?.message ||
        json?.data?.message ||
        json?.error ||
        `Request failed (${errCode})`;
      return {
        ok: false,
        httpStatus: httpRes.status >= 400 ? httpRes.status : errCode,
        code: errCode,
        message: redactSecret(rawErrMsg, apiKey),
      };
    }

    const payload = json?.data && typeof json.data === 'object' ? json.data : {};
    const appNo = payload.digital_print_application_no || payload.application_no || null;
    const refId = payload.digital_print_reference_id || payload.reference_id || appNo || makeRefId('CNX');
    const feeNum = Number(json?.fee);
    const charged = Number.isFinite(feeNum) && feeNum >= 0 ? feeNum : MOCK_VOTER_LINK_COST_INR;
    const newBalNum = Number(json?.new_balance);
    const cleanMsg = redactSecret(
      json?.message || 'Voter mobile number has been successfully linked with the EPIC record.',
      apiKey
    );

    return {
      ok: true,
      httpStatus: httpRes.status,
      code: Number.isFinite(statusCode) ? statusCode : 100,
      service: VOTER_MOBILE_LINK_SLUG,
      ref_id: String(refId),
      charged,
      balance: Number.isFinite(newBalNum) ? newBalNum : undefined,
      message: cleanMsg,
      data: {
        epic_number: payload.epic_number || cleanEpic,
        mobile: payload.mobile || cleanMobile,
        application_no: appNo,
        reference_id: refId,
        status: 'LINKED',
        message: cleanMsg,
        // Stored for server/admin audit only; stripped from non-admin customer API responses.
        ...(json?.old_balance !== undefined ? { old_balance: Number(json.old_balance) } : {}),
        ...(json?.fee !== undefined ? { fee: charged } : {}),
        ...(json?.new_balance !== undefined ? { new_balance: Number(json.new_balance) } : {}),
      },
    };
  }

  async function getBalance() {
    if (isMock) {
      return { ok: true, httpStatus: 200, code: 200, balance: 500, currency: 'INR', mode: 'mock' };
    }
    // Note: Wallet Balance endpoint uses query param `api_key` (with underscore) per docs.
    const url = new URL(`${baseUrl}${BALANCE_PATH}`);
    url.searchParams.set('api_key', apiKey);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.min(timeoutMs, 15000));
    try {
      const res = await fetch(url.toString(), {
        method: 'GET',
        headers: { Accept: 'application/json' },
        redirect: 'error',
        signal: controller.signal,
      });
      const json = await res.json().catch(() => null);
      const bal = Number(json?.data?.result?.balance);
      if (!res.ok || !Number.isFinite(bal)) {
        return {
          ok: false,
          httpStatus: res.status || 502,
          code: res.status >= 400 ? res.status : 502,
          message: redactSecret(json?.meta?.message || json?.message || 'Unable to fetch balance.', apiKey),
        };
      }
      return {
        ok: true,
        httpStatus: res.status,
        code: 200,
        balance: bal,
        currency: String(json?.data?.result?.currency || 'INR'),
        mode: 'live',
      };
    } catch (err) {
      return {
        ok: false,
        httpStatus: err?.name === 'AbortError' ? 504 : 502,
        code: err?.name === 'AbortError' ? 504 : 502,
        message: redactSecret(err?.message || 'Unable to reach provider.', apiKey),
      };
    } finally {
      clearTimeout(timer);
    }
  }

  async function executeCatalogService(service, params) {
    if (!service || service.slug !== VOTER_MOBILE_LINK_SLUG) {
      return { ok: false, httpStatus: 400, code: 400, message: 'Service not supported on this provider.' };
    }
    return linkVoterMobile({ epic: params?.epic, mobile: params?.mobile });
  }

  return {
    isMock,
    mode: isMock ? 'mock' : 'live',
    linkVoterMobile,
    getBalance,
    executeCatalogService,
  };
}

module.exports = { createCodeNaxusClient, VOTER_MOBILE_LINK_SLUG, VOTER_MOBILE_LINK_PATH };
