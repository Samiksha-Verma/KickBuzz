const express = require('express');
const { authenticate } = require('../middleware/authenticate');
const { getVoiceStatus, transcribeAudio } = require('../services/transcriptionService');

const router = express.Router();

// Scoped JSON limit solely for short in-memory voice clips (keeps global 1MB limit unchanged)
const voiceJsonParser = express.json({ limit: '6mb' });

// GET /api/voice/status — reports whether server-side multilingual STT is currently available (no secrets)
router.get('/status', authenticate, (_req, res) => {
  res.json(getVoiceStatus());
});

// POST /api/voice/transcribe — transcribes a short audio clip in memory without storing it
router.post('/transcribe', authenticate, voiceJsonParser, async (req, res, next) => {
  try {
    const { audioBase64, mimeType, lang } = req.body || {};
    const result = await transcribeAudio({ audioBase64, mimeType, lang });
    res.json(result);
  } catch (err) {
    if (err.fallbackRecommended) {
      return res.status(err.status || 503).json({
        error: err.message,
        code: err.code || 'TRANSCRIPTION_UNAVAILABLE',
        fallbackRecommended: true,
      });
    }
    return next(err);
  }
});

module.exports = router;
