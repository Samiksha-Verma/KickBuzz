const dotenv = require('dotenv');
const path = require('path');

dotenv.config({ path: path.resolve(__dirname, '../../.env') });

const env = {
  PORT: parseInt(process.env.PORT || '5000', 10),
  MONGODB_URI: process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/krikbuzz_live',
  JWT_SECRET: process.env.JWT_SECRET || 'dev_only_krikbuzz_change_in_production_secret_key',
  GEMINI_API_KEY: (process.env.GEMINI_API_KEY || '').trim(),
  GEMINI_MODEL: process.env.GEMINI_MODEL || 'gemini-2.5-flash',
  CLIENT_URL: process.env.CLIENT_URL || 'http://localhost:5173',
  NODE_ENV: process.env.NODE_ENV || 'development',
  SIMULATOR_INTERVAL_MS: Math.min(3000, Math.max(500, parseInt(process.env.SIMULATOR_INTERVAL_MS || '3000', 10))),
  ADMIN_NAME: process.env.ADMIN_NAME || 'Vikram Rao',
  ADMIN_EMAIL: (process.env.ADMIN_EMAIL || 'admin@krikbuzz.live').toLowerCase().trim(),
  ADMIN_PASSWORD: process.env.ADMIN_PASSWORD || 'Admin@12345',
  REDIS_URL: (process.env.REDIS_URL || '').trim(),
  REDIS_CHANNEL_PREFIX: (process.env.REDIS_CHANNEL_PREFIX || 'krikbuzz').trim(),
  VAPID_PUBLIC_KEY: (process.env.VAPID_PUBLIC_KEY || '').trim(),
  VAPID_PRIVATE_KEY: (process.env.VAPID_PRIVATE_KEY || '').trim(),
  VAPID_SUBJECT: (process.env.VAPID_SUBJECT || '').trim(),
};

module.exports = env;
