const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');

const {
  SILENCE_MARKER,
  normalizeMimeType,
  buildTranscriptionPrompt,
  normalizeTranscriptOutput,
  getVoiceStatus,
  transcribeAudio,
} = require('../src/services/transcriptionService');
const voiceRoutes = require('../src/routes/voiceRoutes');
const { errorHandler } = require('../src/middleware/errorHandler');

function makeBase64Audio(bytes = 600) {
  return Buffer.alloc(bytes, 42).toString('base64');
}

test('Transcription prompt preserves English, Hindi, Hinglish, and cricket terms without translating', () => {
  const enPrompt = buildTranscriptionPrompt('en-IN');
  assert.match(enPrompt, /Roman Hinglish/i);
  assert.match(enPrompt, /Do NOT translate/i);
  assert.match(enPrompt, /Do NOT answer/i);
  assert.match(enPrompt, /148\/5/);
  assert.match(enPrompt, /16\.2 overs/);
  assert.ok(enPrompt.includes(SILENCE_MARKER));

  const hiPrompt = buildTranscriptionPrompt('hi-IN');
  assert.match(hiPrompt, /Devanagari Hindi/i);
  assert.match(hiPrompt, /Roman Hinglish/i);
});

test('MIME normalization strips codecs and maps aliases safely', () => {
  assert.equal(normalizeMimeType('audio/webm;codecs=opus'), 'audio/webm');
  assert.equal(normalizeMimeType('audio/ogg; codecs=opus'), 'audio/ogg');
  assert.equal(normalizeMimeType('audio/mp3'), 'audio/mpeg');
  assert.equal(normalizeMimeType('audio/x-wav'), 'audio/wav');
});

test('English, Hindi, and mixed Hinglish transcription preserve cricket phrases verbatim', async () => {
  const cases = [
    {
      lang: 'en-IN',
      mockText: 'What is the current score of IND vs AUS after 16.2 overs?',
      expected: 'What is the current score of IND vs AUS after 16.2 overs?',
    },
    {
      lang: 'hi-IN',
      mockText: 'भारत का वर्तमान स्कोर 148/5 और रन रेट 9.10 है।',
      expected: 'भारत का वर्तमान स्कोर 148/5 और रन रेट 9.10 है।',
    },
    {
      lang: 'en-IN',
      mockText: 'Abhi Virat Kohli ka score kitna hai aur last 2 overs mein kitne runs bane?',
      expected: 'Abhi Virat Kohli ka score kitna hai aur last 2 overs mein kitne runs bane?',
    },
    {
      lang: 'hi-IN',
      mockText: 'CSK vs MI match mein 148/5 par wicket kab gira?',
      expected: 'CSK vs MI match mein 148/5 par wicket kab gira?',
    },
  ];

  for (const tc of cases) {
    let seenMime = '';
    const res = await transcribeAudio(
      { audioBase64: makeBase64Audio(800), mimeType: 'audio/webm;codecs=opus', lang: tc.lang },
      {
        gemini: {
          isConfigured: () => true,
          isTemporarilyRateLimited: () => false,
          generateFromAudio: async ({ mimeType }) => {
            seenMime = mimeType;
            return tc.mockText;
          },
        },
      }
    );
    assert.equal(seenMime, 'audio/webm');
    assert.equal(res.silent, false);
    assert.equal(res.transcript, tc.expected);
    assert.equal(res.provider, 'gemini-audio');
  }
});

test('Silence marker, empty output, and tiny audio clips never fabricate transcripts', async () => {
  assert.deepEqual(normalizeTranscriptOutput('[[SILENCE]]'), { transcript: '', silent: true });
  assert.deepEqual(normalizeTranscriptOutput('```[[SILENCE]]```'), { transcript: '', silent: true });
  assert.deepEqual(normalizeTranscriptOutput('   ""   '), { transcript: '', silent: true });

  // Tiny clip (< 250 bytes) short-circuits without calling Gemini
  let called = false;
  const tiny = await transcribeAudio(
    { audioBase64: makeBase64Audio(60), mimeType: 'audio/webm', lang: 'en-IN' },
    {
      gemini: {
        isConfigured: () => true,
        isTemporarilyRateLimited: () => false,
        generateFromAudio: async () => {
          called = true;
          return 'should not happen';
        },
      },
    }
  );
  assert.equal(called, false);
  assert.equal(tiny.silent, true);
  assert.equal(tiny.transcript, '');

  // Background noise / silence returned by model
  const silentRes = await transcribeAudio(
    { audioBase64: makeBase64Audio(800), mimeType: 'audio/webm', lang: 'en-IN' },
    {
      gemini: {
        isConfigured: () => true,
        isTemporarilyRateLimited: () => false,
        generateFromAudio: async () => SILENCE_MARKER,
      },
    }
  );
  assert.equal(silentRes.silent, true);
  assert.equal(silentRes.transcript, '');
});

test('Validation rejects unsupported MIME types, invalid base64, and oversized clips', async () => {
  await assert.rejects(
    () => transcribeAudio({ audioBase64: makeBase64Audio(500), mimeType: 'video/avi' }),
    (err) => err.status === 400
  );
  await assert.rejects(
    () => transcribeAudio({ audioBase64: 'not!valid!base64***', mimeType: 'audio/webm' }),
    (err) => err.status === 400
  );
  await assert.rejects(
    () =>
      transcribeAudio(
        { audioBase64: makeBase64Audio(4 * 1024 * 1024 + 100), mimeType: 'audio/webm' },
        { gemini: { isConfigured: () => true, isTemporarilyRateLimited: () => false } }
      ),
    (err) => err.status === 413
  );
});

test('Provider unconfigured, 429 quota cooldown, and timeout trigger safe 503 fallback signal', async () => {
  const statusOffline = getVoiceStatus({
    gemini: { isConfigured: () => false, isTemporarilyRateLimited: () => false },
  });
  assert.equal(statusOffline.available, false);
  assert.equal(statusOffline.provider, 'browser-fallback');

  const statusLimited = getVoiceStatus({
    gemini: { isConfigured: () => true, isTemporarilyRateLimited: () => true },
  });
  assert.equal(statusLimited.available, false);
  assert.equal(statusLimited.rateLimited, true);
  assert.equal(statusLimited.provider, 'browser-fallback');
  assert.equal('apiKey' in statusLimited, false);

  await assert.rejects(
    () =>
      transcribeAudio(
        { audioBase64: makeBase64Audio(800), mimeType: 'audio/webm' },
        { gemini: { isConfigured: () => false } }
      ),
    (err) => err.status === 503 && err.fallbackRecommended === true
  );

  await assert.rejects(
    () =>
      transcribeAudio(
        { audioBase64: makeBase64Audio(800), mimeType: 'audio/webm' },
        {
          gemini: {
            isConfigured: () => true,
            isTemporarilyRateLimited: () => false,
            generateFromAudio: async () => {
              const e = new Error('RESOURCE_EXHAUSTED');
              e.status = 429;
              throw e;
            },
          },
        }
      ),
    (err) =>
      err.status === 503 &&
      err.code === 'TRANSCRIPTION_RATE_LIMITED' &&
      err.fallbackRecommended === true
  );

  await assert.rejects(
    () =>
      transcribeAudio(
        { audioBase64: makeBase64Audio(800), mimeType: 'audio/webm' },
        {
          gemini: {
            isConfigured: () => true,
            isTemporarilyRateLimited: () => false,
            generateFromAudio: async () => {
              throw new Error('GEMINI_TIMEOUT');
            },
          },
        }
      ),
    (err) => err.status === 503 && err.fallbackRecommended === true
  );
});

test('Voice HTTP routes require authentication', async () => {
  const app = express();
  app.use('/api/voice', voiceRoutes);
  app.use(errorHandler);
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, resolve));
  const { port } = server.address();

  try {
    const statusRes = await fetch(`http://127.0.0.1:${port}/api/voice/status`);
    assert.equal(statusRes.status, 401);

    const transcribeRes = await fetch(`http://127.0.0.1:${port}/api/voice/transcribe`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ audioBase64: makeBase64Audio(500), mimeType: 'audio/webm' }),
    });
    assert.equal(transcribeRes.status, 401);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
