const express = require('express');
const authService = require('../services/authService');
const { authenticate } = require('../middleware/authenticate');
const {
  enforceLoginRateLimit,
  recordFailedLogin,
  clearLoginFailures,
  enforceSignupRateLimit,
} = require('../middleware/authRateLimiter');

const router = express.Router();

router.post('/signup', enforceSignupRateLimit, async (req, res, next) => {
  try {
    const result = await authService.signup(req.body || {});
    res.status(201).json(result);
  } catch (err) {
    next(err);
  }
});

router.post('/login', enforceLoginRateLimit, async (req, res, next) => {
  try {
    const result = await authService.login(req.body || {});
    clearLoginFailures(req);
    res.status(200).json(result);
  } catch (err) {
    if (err && err.status === 401) {
      recordFailedLogin(req);
    }
    next(err);
  }
});

router.get('/me', authenticate, (req, res) => {
  res.json({ user: req.user });
});

module.exports = router;
