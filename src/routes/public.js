'use strict';

const express = require('express');
const { createRateLimiter } = require('../middleware/rateLimit');

function createPublicRouter({ config, auth, quickChecks }) {
  const router = express.Router();

  const skipInTest = () => config.nodeEnv === 'test' && !config.enableRateLimitInTest;
  const quickCheckLimit = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    max: 8,
    keyFn: (req) => `qc:${auth.getClientIp(req)}`,
    skipFn: skipInTest,
    message: 'Too many quick-check requests from this network. Please wait a few minutes and try again.',
  });

  // Unauthenticated public lead submission for Challan Check & Insurance Check.
  // Protected by same-origin guard, honeypot field, tight IP rate limit, and magic-byte upload checks.
  router.post('/quick-checks', quickCheckLimit, (req, res) => {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const result = quickChecks.submitQuickCheck({
      kind: body.kind,
      vehicleNumber: body.vehicle_number,
      phone: body.phone,
      rcDocument: body.rc_document,
      honeypot: body.website,
      ip: auth.getClientIp(req),
    });
    if (!result.ok) {
      return res.status(result.code || 422).json({
        status: false,
        code: result.code || 422,
        field: result.field || null,
        error: result.error,
      });
    }
    return res.status(201).json({
      status: true,
      data: { request: result.request },
    });
  });

  return router;
}

module.exports = { createPublicRouter };
