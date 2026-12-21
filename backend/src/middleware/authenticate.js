const jwt = require('jsonwebtoken');
const env = require('../config/env');
const User = require('../models/User');
const HttpError = require('../utils/httpError');

async function authenticate(req, _res, next) {
  try {
    const authHeader = req.headers.authorization || '';
    if (!authHeader.startsWith('Bearer ')) {
      throw new HttpError(401, 'Authentication token required');
    }
    const token = authHeader.slice(7).trim();
    if (!token) {
      throw new HttpError(401, 'Authentication token required');
    }

    let payload;
    try {
      payload = jwt.verify(token, env.JWT_SECRET);
    } catch (_err) {
      throw new HttpError(401, 'Invalid or expired authentication token');
    }

    const user = await User.findById(payload.sub).select('-passwordHash');
    if (!user) {
      throw new HttpError(401, 'User account not found');
    }

    req.user = {
      id: String(user._id),
      _id: user._id,
      name: user.name,
      email: user.email,
      role: user.role,
    };
    next();
  } catch (err) {
    next(err);
  }
}

async function optionalAuthenticate(req, _res, next) {
  const authHeader = req.headers.authorization || '';
  if (!authHeader.startsWith('Bearer ')) {
    return next();
  }
  return authenticate(req, _res, (err) => {
    if (err) return next();
    return next();
  });
}

module.exports = { authenticate, optionalAuthenticate };
