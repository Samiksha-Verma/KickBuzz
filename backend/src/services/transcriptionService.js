const env = require('../config/env');
const gemini = require('./geminiService');
const HttpError = require('../utils/httpError');

const MAX_AUDIO_BYTES = 4 * 1024 * 1024; // 4 MB decoded binary cap
const MIN_AUDIO_BYTES = 250; // Ignore near-empty / blank recordings
const MAX_TRANSCRIPT_CHARS = 500; // Matches Ask Match max question length
const SILENCE_MARKER = '[[SILENCE]]';

const ALLOWED_AUDIO_MIME_TYPES = new Set([
  'audio/webm',
  'audio/ogg',
  'audio/mp4',
  'audio/m4a',
  'audio/mpeg',
  'audio/mp3',
  'audio/wav',
  'audio/x-wav',
  'audio/aac',
  'audio/flac',
]);

function normalizeMimeType(rawMime) {
  const base = String(rawMime || '')
    .split(';')[0]
    .trim()
    .toLowerCase();
  if (base === 'audio/mp3') return 'audio/mpeg';
  if (base === 'audio/x-wav') return 'audio/wav';
  return base;
}

function normalizeLangHint(lang) {
  return lang === 'hi-IN' ? 'hi-IN' : 'en-IN';
}

function estimateBase64Bytes(b64) {
  const clean = String(b64 || '').replace(/\s+/g, '');
  if (!clean) return 0;
  const padding = clean.endsWith('==') ? 2 : clean.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor((clean.length * 3) / 4) - padding);
}

/**
 * Build a strict verbatim multilingual cricket transcription prompt.
 * Never asks the model to answer or translate — transcription only.
 */
function buildTranscriptionPrompt(langHint = 'en-IN') {
  const hint = normalizeLangHint(langHint);
  const scriptRule =
    hint === 'hi-IN'
      ? 'If the speaker speaks pure Hindi, use clear Devanagari Hindi. If the speaker mixes Hindi and English (Hinglish) in the same sentence, write natural Roman Hinglish while keeping English words and cricket terms in English.'
      : 'If the speaker speaks English (including Indian accent), write English. If the speaker mixes Hindi and English (Hinglish) in the same sentence, write natural Roman Hinglish (Latin script) while keeping English words and cricket terms in English. If the speaker speaks pure Hindi, write Devanagari Hindi.';

  return [
    'You are a verbatim speech-to-text transcriber for a live cricket application called Krikbuzz Live.',
    'Transcribe the exact words spoken in the audio. Do NOT answer the question. Do NOT translate the meaning. Do NOT add explanations or commentary.',
    scriptRule,
    'Preserve cricket terminology, team names, player names, abbreviations (IND, AUS, CSK, MI, RCB, CRR, RRR), numbers, scores (e.g., 148/5), wickets, and overs (e.g., 16.2 overs) accurately.',
    `If the audio is silent, blank, contains only background noise, or has no intelligible speech, respond with the exact token: ${SILENCE_MARKER}`,
    'Return ONLY the transcription text (single plain line, no quotes, no markdown).',
  ].join('\n');
}

function normalizeTranscriptOutput(rawText) {
  let cleaned = String(rawText || '').trim();
  // Strip optional markdown code fences or surrounding quotes
  cleaned = cleaned
    .replace(/^```[\w-]*\s*/i, '')
    .replace(/\s*```$/i, '')
    .replace(/^["'`]+|["'`]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned || cleaned.includes(SILENCE_MARKER)) {
    return { transcript: '', silent: true };
  }
  return {
    transcript: cleaned.slice(0, MAX_TRANSCRIPT_CHARS).trim(),
    silent: false,
  };
}

function getVoiceStatus(deps = {}) {
  const ai = deps.gemini || gemini;
  const configured = ai.isConfigured();
  const rateLimited = configured && typeof ai.isTemporarilyRateLimited === 'function'
    ? ai.isTemporarilyRateLimited()
    : false;
  const available = configured && !rateLimited;
  return {
    configured,
    available,
    rateLimited,
    provider: available ? 'gemini-audio' : 'browser-fallback',
    model: configured ? env.GEMINI_MODEL : null,
  };
}

function isProviderUnavailableError(err) {
  const msg = String(err?.message || '');
  return (
    err?.status === 429 ||
    err?.status === 503 ||
    msg.includes('GEMINI_NOT_CONFIGURED') ||
    msg.includes('GEMINI_QUOTA_COOLDOWN') ||
    msg.includes('GEMINI_TIMEOUT') ||
    msg.includes('RESOURCE_EXHAUSTED') ||
    msg.includes('"code":429')
  );
}

/**
 * Transcribe an in-memory base64 audio clip using Gemini multimodal audio.
 * Never persists audio or transcripts to disk or MongoDB.
 */
async function transcribeAudio({ audioBase64, mimeType, lang = 'en-IN' } = {}, deps = {}) {
  const ai = deps.gemini || gemini;

  const cleanMime = normalizeMimeType(mimeType);
  if (!ALLOWED_AUDIO_MIME_TYPES.has(cleanMime)) {
    throw new HttpError(400, `Unsupported audio format: ${cleanMime || 'missing'}`);
  }

  const rawData = String(audioBase64 || '')
    .replace(/^data:[^;]+;base64,/i, '')
    .replace(/\s+/g, '');
  if (!rawData || !/^[A-Za-z0-9+/=]+$/.test(rawData)) {
    throw new HttpError(400, 'Invalid audio payload');
  }

  const byteLen = estimateBase64Bytes(rawData);
  if (byteLen > MAX_AUDIO_BYTES) {
    throw new HttpError(413, 'Audio recording is too large. Please keep voice questions under 15 seconds.');
  }
  if (byteLen < MIN_AUDIO_BYTES) {
    return {
      transcript: '',
      silent: true,
      language: normalizeLangHint(lang),
      provider: 'gemini-audio',
    };
  }

  if (!ai.isConfigured()) {
    const err = new HttpError(503, 'Multilingual audio transcription is not configured.');
    err.code = 'TRANSCRIPTION_UNAVAILABLE';
    err.fallbackRecommended = true;
    throw err;
  }
  if (typeof ai.isTemporarilyRateLimited === 'function' && ai.isTemporarilyRateLimited()) {
    const err = new HttpError(503, 'Multilingual transcription quota is temporarily exhausted.');
    err.code = 'TRANSCRIPTION_RATE_LIMITED';
    err.fallbackRecommended = true;
    throw err;
  }

  const normalizedLang = normalizeLangHint(lang);
  const prompt = buildTranscriptionPrompt(normalizedLang);

  try {
    const rawText = await ai.generateFromAudio({
      audioBase64: rawData,
      mimeType: cleanMime,
      prompt,
      timeoutMs: 15000,
      temperature: 0,
    });
    const { transcript, silent } = normalizeTranscriptOutput(rawText);
    return {
      transcript,
      silent,
      language: normalizedLang,
      provider: 'gemini-audio',
    };
  } catch (err) {
    if (isProviderUnavailableError(err)) {
      const msg = String(err?.message || '');
      const isQuota =
        err?.status === 429 ||
        msg.includes('RESOURCE_EXHAUSTED') ||
        msg.includes('GEMINI_QUOTA_COOLDOWN') ||
        msg.includes('"code":429');
      const wrapped = new HttpError(
        503,
        isQuota
          ? 'Multilingual transcription quota is temporarily exhausted. Using browser fallback.'
          : 'Multilingual transcription is temporarily unavailable. Using browser fallback.'
      );
      wrapped.code = isQuota ? 'TRANSCRIPTION_RATE_LIMITED' : 'TRANSCRIPTION_UNAVAILABLE';
      wrapped.fallbackRecommended = true;
      throw wrapped;
    }
    throw new HttpError(502, 'Could not transcribe audio right now. Please try again or type your question.');
  }
}

module.exports = {
  MAX_AUDIO_BYTES,
  MIN_AUDIO_BYTES,
  SILENCE_MARKER,
  ALLOWED_AUDIO_MIME_TYPES,
  normalizeMimeType,
  normalizeLangHint,
  estimateBase64Bytes,
  buildTranscriptionPrompt,
  normalizeTranscriptOutput,
  getVoiceStatus,
  transcribeAudio,
};
