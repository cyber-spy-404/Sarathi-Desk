'use strict';

const express = require('express');
const { createRateLimiter } = require('../middleware/rateLimit');

function createPushRouter({ config, auth, webPush }) {
  const router = express.Router();
  const skipInTest = () => config.nodeEnv === 'test' && !config.enableRateLimitInTest;

  const pushWriteLimit = createRateLimiter({
    windowMs: 60 * 1000,
    max: 15,
    keyFn: (req) => `pushw:${req.user?.id || req.ip}`,
    skipFn: skipInTest,
    message: 'Too many notification setting updates. Please wait a minute.',
  });

  const pushTestLimit = createRateLimiter({
    windowMs: 60 * 1000,
    max: 5,
    keyFn: (req) => `pusht:${req.user?.id || req.ip}`,
    skipFn: skipInTest,
    message: 'Test notification limit reached. Please wait a minute.',
  });

  router.use(auth.requireAuth);

  router.get('/config', (req, res) => {
    return res.json({
      status: true,
      data: {
        public_key: webPush.getPublicKey(),
        subscribed_count: webPush.countForUser(req.user.id),
      },
    });
  });

  router.post('/subscribe', auth.requireCsrf, pushWriteLimit, (req, res) => {
    const result = webPush.subscribe({
      userId: req.user.id,
      role: req.user.role,
      subscription: req.body?.subscription || req.body,
      userAgent: req.get('user-agent') || '',
    });
    if (!result.ok) {
      return res.status(result.code || 422).json({
        status: false,
        code: result.code || 422,
        error: result.error,
      });
    }
    return res.json({
      status: true,
      data: { subscribed_count: result.subscribed_count },
    });
  });

  router.post('/unsubscribe', auth.requireCsrf, pushWriteLimit, (req, res) => {
    const result = webPush.unsubscribe({
      userId: req.user.id,
      endpoint: req.body?.endpoint || '',
    });
    return res.json({
      status: true,
      data: { subscribed_count: result.subscribed_count },
    });
  });

  router.post('/test', auth.requireCsrf, pushTestLimit, async (req, res) => {
    const count = webPush.countForUser(req.user.id);
    if (count === 0) {
      return res.status(400).json({
        status: false,
        code: 400,
        error: 'No device is subscribed yet. Click Enable Push first.',
      });
    }
    const isAdmin = req.user.role === 'admin';
    const result = await webPush.notifyUser(req.user.id, {
      title: isAdmin ? 'SarathiDesk Admin Alerts Active' : 'Amar Sarathi Alerts Active',
      body: isAdmin
        ? 'You will receive instant push alerts for payment requests, manual orders, and provider pauses.'
        : 'You will receive instant push updates when your orders complete or wallet updates.',
      url: isAdmin ? '/admin' : '/',
      tag: `sd-test-${req.user.id}`,
      kind: isAdmin ? 'payment_request' : 'order_update',
      urgent: true,
    });
    return res.json({
      status: true,
      data: result,
    });
  });

  return router;
}

module.exports = { createPushRouter };
