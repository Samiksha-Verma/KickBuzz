const env = require('../config/env');

const RPM_COOLDOWN_MS = 60_000; // 60s on per-minute 429
const DAILY_QUOTA_COOLDOWN_MS = 30 * 60_000; // 30m on daily quota exhaustion (no repeated 429 spam)
const INVALID_KEY_COOLDOWN_MS = 60 * 60_000; // 1h or until key changes
const TRANSIENT_THRESHOLD = 3; // consecutive transient errors before short circuit break
const TRANSIENT_COOLDOWN_MS = 45_000;

let cachedClient = null;
let cachedKey = null;
let cachedModel = null;

const circuit = {
  state: 'closed', // closed | open
  reason: null, // DAILY_QUOTA | RATE_LIMIT | INVALID_KEY | TRANSIENT_FAILURES
  openedAt: 0,
  cooldownUntil: 0,
  consecutiveFailures: 0,
};

function syncConfigReset() {
  if (cachedKey !== env.GEMINI_API_KEY || cachedModel !== env.GEMINI_MODEL) {
    cachedClient = null;
    cachedKey = env.GEMINI_API_KEY;
    cachedModel = env.GEMINI_MODEL;
    resetCircuitBreaker();
  }
}

function resetCircuitBreaker() {
  circuit.state = 'closed';
  circuit.reason = null;
  circuit.openedAt = 0;
  circuit.cooldownUntil = 0;
  circuit.consecutiveFailures = 0;
}

function isConfigured() {
  return Boolean(
    env.GEMINI_API_KEY &&
      !env.GEMINI_API_KEY.startsWith('replace_with_') &&
      env.GEMINI_API_KEY.length > 10
  );
}

function classifyGeminiError(err) {
  const status = err?.status;
  const msg = String(err?.message || '');
  const lower = msg.toLowerCase();

  if (
    status === 401 ||
    status === 403 ||
    lower.includes('api_key_invalid') ||
    lower.includes('api key not valid')
  ) {
    return 'INVALID_KEY';
  }
  if (status === 429 || msg.includes('RESOURCE_EXHAUSTED') || msg.includes('"code":429')) {
    if (
      msg.includes('PerDay') ||
      msg.includes('GenerateRequestsPerDay') ||
      lower.includes('requests per day') ||
      lower.includes('daily')
    ) {
      return 'DAILY_QUOTA';
    }
    return 'RATE_LIMIT';
  }
  if (msg.includes('GEMINI_TIMEOUT')) {
    return 'TIMEOUT';
  }
  if (
    lower.includes('econnrefused') ||
    lower.includes('enotfound') ||
    lower.includes('fetch failed') ||
    lower.includes('network')
  ) {
    return 'NETWORK';
  }
  if (status === 500 || status === 502 || status === 503 || status === 504) {
    return 'TRANSIENT_HTTP';
  }
  return 'OTHER';
}

function openCircuit(reason, cooldownMs) {
  circuit.state = 'open';
  circuit.reason = reason;
  circuit.openedAt = Date.now();
  circuit.cooldownUntil = Date.now() + cooldownMs;
}

function recordSuccess() {
  circuit.state = 'closed';
  circuit.reason = null;
  circuit.openedAt = 0;
  circuit.cooldownUntil = 0;
  circuit.consecutiveFailures = 0;
}

function recordFailure(err) {
  const kind = classifyGeminiError(err);
  if (kind === 'DAILY_QUOTA') {
    openCircuit('DAILY_QUOTA', DAILY_QUOTA_COOLDOWN_MS);
    return kind;
  }
  if (kind === 'RATE_LIMIT') {
    openCircuit('RATE_LIMIT', RPM_COOLDOWN_MS);
    return kind;
  }
  if (kind === 'INVALID_KEY') {
    openCircuit('INVALID_KEY', INVALID_KEY_COOLDOWN_MS);
    return kind;
  }
  circuit.consecutiveFailures += 1;
  if (circuit.consecutiveFailures >= TRANSIENT_THRESHOLD) {
    openCircuit('TRANSIENT_FAILURES', TRANSIENT_COOLDOWN_MS);
  }
  return kind;
}

function isTemporarilyRateLimited() {
  syncConfigReset();
  if (circuit.state !== 'open') return false;
  if (Date.now() >= circuit.cooldownUntil) {
    // Cooldown elapsed — allow a single controlled recovery attempt (half-open -> closed on success)
    circuit.state = 'closed';
    circuit.reason = null;
    circuit.cooldownUntil = 0;
    return false;
  }
  return true;
}

function isAvailable() {
  return Boolean(module.exports.isConfigured()) && !isTemporarilyRateLimited();
}

function getProviderStatus() {
  syncConfigReset();
  const configured = isConfigured();
  const rateLimited = configured && isTemporarilyRateLimited();
  return {
    provider: 'gemini',
    configured,
    model: configured ? env.GEMINI_MODEL : null,
    available: configured && !rateLimited,
    circuitState: circuit.state,
    reason: circuit.reason,
    cooldownUntil: circuit.cooldownUntil || null,
    consecutiveFailures: circuit.consecutiveFailures,
  };
}

function getClient() {
  syncConfigReset();
  if (!isConfigured()) return null;
  if (cachedClient && cachedKey === env.GEMINI_API_KEY) {
    return cachedClient;
  }
  try {
    const { GoogleGenAI } = require('@google/genai');
    cachedClient = new GoogleGenAI({ apiKey: env.GEMINI_API_KEY });
    cachedKey = env.GEMINI_API_KEY;
    cachedModel = env.GEMINI_MODEL;
    return cachedClient;
  } catch (err) {
    console.warn('[Gemini] SDK initialization failed:', err.message);
    return null;
  }
}

async function runWithTimeout(client, contents, config, timeoutMs) {
  let timer;
  const timeoutPromise = new Promise((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error('GEMINI_TIMEOUT')), timeoutMs);
  });

  try {
    const response = await Promise.race([
      client.models.generateContent({
        model: env.GEMINI_MODEL,
        contents,
        config,
      }),
      timeoutPromise,
    ]);
    const text =
      typeof response?.text === 'string'
        ? response.text.trim()
        : response?.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || '';
    if (!text) {
      throw new Error('GEMINI_EMPTY_RESPONSE');
    }
    return text;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Call Gemini with quota circuit breaker, hard timeout, and max 1 transient retry.
 * NEVER retries 429 quota/rate-limit or 401/403 invalid-key errors.
 */
async function generateText(
  prompt,
  { timeoutMs = 8000, temperature = 0.2, systemInstruction, maxRetries = 1 } = {}
) {
  const client = getClient();
  if (!client) {
    throw new Error('GEMINI_NOT_CONFIGURED');
  }
  if (isTemporarilyRateLimited()) {
    throw new Error('GEMINI_QUOTA_COOLDOWN');
  }

  const config = { temperature };
  if (systemInstruction) {
    config.systemInstruction = systemInstruction;
  }

  let attempt = 0;
  let lastErr;
  while (attempt <= maxRetries) {
    try {
      const text = await runWithTimeout(client, prompt, config, timeoutMs);
      recordSuccess();
      return text;
    } catch (err) {
      lastErr = err;
      const kind = recordFailure(err);
      const isRetryable = kind === 'TIMEOUT' || kind === 'TRANSIENT_HTTP' || kind === 'NETWORK';
      if (!isRetryable || attempt >= maxRetries || isTemporarilyRateLimited()) {
        throw err;
      }
      const backoffMs = 400 * Math.pow(2, attempt);
      await new Promise((r) => setTimeout(r, backoffMs));
      attempt += 1;
    }
  }
  throw lastErr;
}

/**
 * Multimodal audio transcription call (in-memory inlineData).
 * Shares the exact same circuit breaker & quota protection as generateText.
 */
async function generateFromAudio({
  audioBase64,
  mimeType,
  prompt,
  timeoutMs = 15000,
  temperature = 0,
} = {}) {
  const client = getClient();
  if (!client) {
    throw new Error('GEMINI_NOT_CONFIGURED');
  }
  if (isTemporarilyRateLimited()) {
    throw new Error('GEMINI_QUOTA_COOLDOWN');
  }

  const contents = [
    {
      role: 'user',
      parts: [
        { inlineData: { mimeType, data: audioBase64 } },
        { text: prompt },
      ],
    },
  ];

  try {
    const text = await runWithTimeout(client, contents, { temperature }, timeoutMs);
    recordSuccess();
    return text;
  } catch (err) {
    recordFailure(err);
    throw err;
  }
}

module.exports = {
  isConfigured,
  isTemporarilyRateLimited,
  isAvailable,
  getProviderStatus,
  classifyGeminiError,
  resetCircuitBreaker,
  recordFailure,
  generateText,
  generateFromAudio,
};
