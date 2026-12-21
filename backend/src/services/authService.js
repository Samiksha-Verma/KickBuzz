const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const User = require('../models/User');
const env = require('../config/env');
const HttpError = require('../utils/httpError');

const SALT_ROUNDS = 12;

function signToken(user) {
  return jwt.sign(
    {
      sub: String(user._id),
      role: user.role,
      email: user.email,
    },
    env.JWT_SECRET,
    { expiresIn: '7d' }
  );
}

function sanitizeUser(user) {
  return {
    id: String(user._id),
    _id: String(user._id),
    name: user.name,
    email: user.email,
    role: user.role,
    createdAt: user.createdAt,
  };
}

async function signup({ name, email, password }) {
  const cleanName = typeof name === 'string' ? name.trim() : '';
  const cleanEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
  const rawPassword = typeof password === 'string' ? password : '';

  if (!cleanName) {
    throw new HttpError(400, 'Name is required');
  }
  if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
    throw new HttpError(400, 'A valid email address is required');
  }
  if (rawPassword.length < 6) {
    throw new HttpError(400, 'Password must be at least 6 characters');
  }

  const existing = await User.findOne({ email: cleanEmail });
  if (existing) {
    throw new HttpError(409, 'An account with this email already exists');
  }

  const passwordHash = await bcrypt.hash(rawPassword, SALT_ROUNDS);

  // Public signup ALWAYS assigns the 'fan' role server-side.
  const user = await User.create({
    name: cleanName,
    email: cleanEmail,
    passwordHash,
    role: 'fan',
  });

  const token = signToken(user);
  return { token, user: sanitizeUser(user) };
}

async function login({ email, password }) {
  const cleanEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
  const rawPassword = typeof password === 'string' ? password : '';

  if (!cleanEmail || !rawPassword) {
    throw new HttpError(400, 'Email and password are required');
  }

  const user = await User.findOne({ email: cleanEmail });
  if (!user) {
    throw new HttpError(401, 'Invalid email or password');
  }

  const ok = await bcrypt.compare(rawPassword, user.passwordHash);
  if (!ok) {
    throw new HttpError(401, 'Invalid email or password');
  }

  const token = signToken(user);
  return { token, user: sanitizeUser(user) };
}

module.exports = {
  signup,
  login,
  sanitizeUser,
  signToken,
};
