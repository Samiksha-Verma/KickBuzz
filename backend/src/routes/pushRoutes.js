const express = require('express');
const { authenticate } = require('../middleware/authenticate');
const pushService = require('../services/pushNotificationService');

const router = express.Router();

// GET /api/push/vapid-public-key — public VAPID key ONLY (never returns private key)
router.get('/vapid-public-key', (_req, res) => {
  res.json({
    configured: pushService.isConfigured(),
    publicKey: pushService.getPublicKey(),
  });
});

// GET /api/push/status — authenticated user's push status
router.get('/status', authenticate, async (req, res, next) => {
  try {
    const status = await pushService.getUserPushStatus(req.user._id);
    res.json(status);
  } catch (err) {
    next(err);
  }
});

// POST /api/push/subscribe — persist push subscription for authenticated user
router.post('/subscribe', authenticate, async (req, res, next) => {
  try {
    const sub = req.body?.subscription || req.body;
    const saved = await pushService.saveSubscription({
      userId: req.user._id,
      subscription: sub,
    });
    res.status(saved.updated ? 200 : 201).json({
      subscribed: true,
      subscription: saved,
    });
  } catch (err) {
    next(err);
  }
});

// DELETE /api/push/subscribe — remove only the requesting user's matching subscription
router.delete('/subscribe', authenticate, async (req, res, next) => {
  try {
    const endpoint = req.body?.endpoint || req.query?.endpoint;
    const result = await pushService.removeSubscription({
      userId: req.user._id,
      endpoint,
    });
    res.json(result);
  } catch (err) {
    next(err);
  }
});

module.exports = router;
