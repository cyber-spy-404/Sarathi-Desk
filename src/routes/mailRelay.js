'use strict';

const express = require('express');
const { timingSafeEqualString } = require('../crypto');
const { createRateLimiter } = require('../middleware/rateLimit');

/**
 * Authenticated server-to-server mail relay endpoints consumed exclusively by
 * the GitHub Actions Gmail SMTP dispatcher (.github/workflows/mail-dispatcher.yml).
 * Fail-closed: returns 503 if MAIL_RELAY_TOKEN is unset or shorter than 24 chars.
 */
function createMailRelayRouter({ config, mailQueue }) {
  const router = express.Router();
  const skipInTest = () => config.nodeEnv === 'test' && !config.enableRateLimitInTest;

  const relayLimit = createRateLimiter({
    windowMs: 60 * 1000,
    max: 60,
    keyFn: (req) => `mail-relay:${req.ip}`,
    skipFn: skipInTest,
    message: 'Too many mail relay requests.',
  });

  function requireRelayToken(req, res, next) {
    const expected = String(config.mailRelayToken || '').trim();
    if (expected.length < 24) {
      return res.status(503).json({ status: false, code: 503, error: 'Mail relay is not configured.' });
    }
    const provided = String(req.get('x-mail-relay-token') || '').trim();
    if (!provided || !timingSafeEqualString(provided, expected)) {
      return res.status(401).json({ status: false, code: 401, error: 'Unauthorized relay request.' });
    }
    return next();
  }

  router.use(relayLimit, requireRelayToken);

  router.get('/health', (_req, res) => {
    return res.json({ status: true, counts: mailQueue.getStats() });
  });

  router.post('/claim', (req, res) => {
    const rawLimit = req.body && typeof req.body === 'object' ? req.body.limit : 10;
    const items = mailQueue.claimBatch({ limit: rawLimit });
    return res.json({ status: true, items, counts: mailQueue.getStats() });
  });

  router.post('/ack', (req, res) => {
    const results = req.body && Array.isArray(req.body.results) ? req.body.results : null;
    if (!results) {
      return res.status(400).json({ status: false, code: 400, error: 'results array is required.' });
    }
    const summary = mailQueue.ackBatch(results);
    return res.json({ status: true, summary, counts: mailQueue.getStats() });
  });

  return router;
}

module.exports = { createMailRelayRouter };
