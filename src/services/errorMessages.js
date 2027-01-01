'use strict';

const TECHNICAL_JARGON_RE = /primeapi|codenaxus|digital[ _]?print|api\s*key|low wallet balance|not whitelisted|upstream|billing error|redirect|sandbox/i;

function sanitizeDetail(rawMessage) {
  if (!rawMessage || typeof rawMessage !== 'string') return '';
  const cleaned = rawMessage
    .replace(/^\s*\[[1-5]\d\d\]\s*:?\s*/g, '')
    .replace(/^payment verified,\s*but\s*/i, '')
    .replace(/^invalid data\s*:\s*/i, '')
    .replace(/nothing was charged\.?/i, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 140);
  if (!cleaned || TECHNICAL_JARGON_RE.test(cleaned)) return '';
  return cleaned.endsWith('.') ? cleaned.slice(0, -1) : cleaned;
}

/**
 * Formats upstream/provider errors into clear, calm, user-friendly copy.
 * Never exposes vendor names ("PrimeAPI"), API keys, admin wallet balances,
 * or raw HTTP bracket codes like "[409]" or "[503]".
 *
 * @param {{
 *   code?: number,
 *   rawMessage?: string,
 *   refundInr?: number,
 *   heldForRetry?: boolean,
 *   kind?: 'catalog'|'ll_exam'|'ll_reset'
 * }} opts
 * @returns {string}
 */
function formatUserFriendlyError({
  code = 502,
  rawMessage = '',
  refundInr = 0,
  heldForRetry = false,
  kind = 'catalog',
} = {}) {
  const numCode = Number(code) || 502;
  const refundAmt = Number(refundInr || 0);
  const safeDetail = sanitizeDetail(rawMessage);
  let msg;

  if (numCode === 202) {
    msg = 'This request is still being prepared. Please try again in a few minutes.';
  } else if (numCode === 400) {
    msg = safeDetail
      ? `We couldn't complete this request: ${safeDetail}. Please check your details and try again.`
      : "We couldn't complete this request with the details entered. Please check your details and try again.";
  } else if (numCode === 404) {
    msg = 'No matching record was found for the details entered. Please verify and try again.';
  } else if (numCode === 409) {
    msg =
      kind === 'll_exam'
        ? 'An order for this application is already in progress or completed. Please check your existing orders instead of submitting again.'
        : 'This request already exists or has already been processed.';
  } else if (numCode === 410) {
    msg = 'This request or session has expired. Please start again with a fresh request.';
  } else if (numCode === 422) {
    msg = safeDetail
      ? `Please check your details and try again (${safeDetail}).`
      : 'Some details are missing or not in the expected format. Please check your entries and try again.';
  } else if (numCode === 429) {
    msg =
      kind === 'll_reset'
        ? "You've already requested a password reset SMS for this application today. Please try again tomorrow."
        : 'The service is busy right now. Please wait a minute and try again.';
  } else if (heldForRetry) {
    msg = "We couldn't submit your order right now due to a temporary service issue. Your payment is safe and our team will retry shortly.";
  } else {
    msg = 'This service is temporarily unavailable right now. Please try again in a few minutes.';
  }

  if (refundAmt > 0) {
    msg += ` ₹${refundAmt.toFixed(2)} has been refunded to your wallet.`;
  }
  return msg;
}

module.exports = { formatUserFriendlyError };
