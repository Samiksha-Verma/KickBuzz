const env = require('../config/env');

let cachedClient = null;
let cachedKey = null;

function isConfigured() {
  return Boolean(
    env.GEMINI_API_KEY &&
      !env.GEMINI_API_KEY.startsWith('replace_with_') &&
      env.GEMINI_API_KEY.length > 10
  );
}

function getClient() {
  if (!isConfigured()) return null;
  if (cachedClient && cachedKey === env.GEMINI_API_KEY) {
    return cachedClient;
  }
  try {
    // Official current @google/genai SDK
    const { GoogleGenAI } = require('@google/genai');
    cachedClient = new GoogleGenAI({ apiKey: env.GEMINI_API_KEY });
    cachedKey = env.GEMINI_API_KEY;
    return cachedClient;
  } catch (err) {
    console.warn('[Gemini] SDK initialization failed:', err.message);
    return null;
  }
}

/**
 * Call Gemini with a hard timeout so slow responses never hang requests or loops.
 */
async function generateText(prompt, { timeoutMs = 8000, temperature = 0.2, systemInstruction } = {}) {
  const client = getClient();
  if (!client) {
    throw new Error('GEMINI_NOT_CONFIGURED');
  }

  let timer;
  const timeoutPromise = new Promise((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error('GEMINI_TIMEOUT')), timeoutMs);
  });

  const config = { temperature };
  if (systemInstruction) {
    config.systemInstruction = systemInstruction;
  }

  try {
    const response = await Promise.race([
      client.models.generateContent({
        model: env.GEMINI_MODEL,
        contents: prompt,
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

module.exports = {
  isConfigured,
  generateText,
};
