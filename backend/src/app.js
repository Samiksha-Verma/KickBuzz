const express = require('express');
const cors = require('cors');
const fs = require('fs');
const path = require('path');
const env = require('./config/env');
const authRoutes = require('./routes/authRoutes');
const matchRoutes = require('./routes/matchRoutes');
const adminRoutes = require('./routes/adminRoutes');
const pushRoutes = require('./routes/pushRoutes');
const voiceRoutes = require('./routes/voiceRoutes');
const { errorHandler } = require('./middleware/errorHandler');
const HttpError = require('./utils/httpError');

function createApp() {
  const app = express();

  // Trust the single reverse proxy hop (Railway / Vercel) in production so req.ip
  // resolves the proxy-appended client IP without letting direct dev/test clients spoof x-forwarded-for.
  app.set('trust proxy', env.NODE_ENV === 'production' ? 1 : false);

  // Baseline security headers (zero extra dependencies, Helmet-equivalent defaults)
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('X-DNS-Prefetch-Control', 'off');
    res.setHeader('Permissions-Policy', 'camera=(), geolocation=()');
    res.setHeader('Content-Security-Policy', "frame-ancestors 'none';");
    next();
  });

  const allowedOrigins = env.CLIENT_URL.split(',').map((o) => o.trim()).filter(Boolean);
  app.use(
    cors({
      origin(origin, cb) {
        // Allow requests with no origin (curl, Postman, same-origin, server-to-server)
        if (!origin) return cb(null, true);
        if (allowedOrigins.includes(origin) || env.NODE_ENV !== 'production') {
          return cb(null, true);
        }
        return cb(new HttpError(403, 'CORS origin blocked'));
      },
      credentials: true,
    })
  );

  app.use(express.json({ limit: '1mb' }));

  // Mandatory health endpoint
  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok' });
  });

  app.use('/api/auth', authRoutes);
  app.use('/api/matches', matchRoutes);
  app.use('/api/admin', adminRoutes);
  app.use('/api/push', pushRoutes);
  app.use('/api/voice', voiceRoutes);

  // 404 handler for unknown API routes
  app.use('/api/*', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found' });
  });

  // Serve built React frontend if available so http://localhost:5000 renders the app directly
  const frontendDist = path.resolve(__dirname, '../../frontend/dist');
  const indexHtml = path.join(frontendDist, 'index.html');
  if (fs.existsSync(indexHtml)) {
    app.use(express.static(frontendDist));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api') || req.path.startsWith('/ws')) {
        return next();
      }
      return res.sendFile(indexHtml);
    });
  } else {
    app.get('/', (_req, res) => {
      res.json({
        service: 'Krikbuzz Live API',
        status: 'ok',
        health: '/api/health',
        frontend: env.CLIENT_URL,
      });
    });
  }

  app.use(errorHandler);

  return app;
}

module.exports = { createApp };
