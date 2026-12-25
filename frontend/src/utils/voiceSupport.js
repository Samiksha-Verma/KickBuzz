export const DEFAULT_VOICE_LANG = 'en-IN';

export const SUPPORTED_VOICE_LANGS = [
  { code: 'en-IN', label: 'EN', fullLabel: 'English (India)' },
  { code: 'hi-IN', label: 'HI', fullLabel: 'Hindi (India)' },
];

const DEVANAGARI_RE = /[\u0900-\u097F]/;

export function getSpeechRecognitionCtor(win = typeof window !== 'undefined' ? window : undefined) {
  if (!win) return null;
  return win.SpeechRecognition || win.webkitSpeechRecognition || null;
}

export function isSpeechRecognitionSupported(win = typeof window !== 'undefined' ? window : undefined) {
  return Boolean(getSpeechRecognitionCtor(win));
}

export function isSpeechSynthesisSupported(win = typeof window !== 'undefined' ? window : undefined) {
  return Boolean(win && win.speechSynthesis && typeof win.SpeechSynthesisUtterance === 'function');
}

export function normalizeRecognitionLang(lang) {
  return lang === 'hi-IN' ? 'hi-IN' : DEFAULT_VOICE_LANG;
}

/**
 * Map Web Speech API error codes to clear, non-technical user messages.
 * Returns empty string for 'aborted' (intentional stop / unmount).
 */
export function mapSpeechErrorMessage(errorCode) {
  switch (errorCode) {
    case 'aborted':
      return '';
    case 'not-allowed':
    case 'service-not-allowed':
      return 'Microphone permission was denied. Allow microphone access in your browser settings or type your question.';
    case 'no-speech':
      return 'No speech was detected. Please try speaking again.';
    case 'audio-capture':
      return 'No microphone was found. Check your audio device or type your question.';
    case 'network':
      return 'Voice recognition requires an active internet connection. You can still type your question.';
    case 'language-not-supported':
      return 'The selected voice language is not supported by this browser. Try switching between EN and HI.';
    default:
      return 'Voice input is unavailable right now. Please type your question.';
  }
}

/**
 * Resolve best TTS locale from text content and user's preferred recognition language.
 * Devanagari text always prefers 'hi-IN' so Hindi answers are read properly.
 */
export function resolveSpeechLang(text, preferredLang = DEFAULT_VOICE_LANG) {
  if (DEVANAGARI_RE.test(String(text || ''))) {
    return 'hi-IN';
  }
  return normalizeRecognitionLang(preferredLang);
}

/**
 * Choose the best matching SpeechSynthesisVoice for a target BCP-47 locale.
 * Prefers exact locale match, then matching language family prefix (e.g. hi / en),
 * returning null to let the browser fall back cleanly if none matches.
 */
export function pickPreferredVoice(voices = [], targetLang = DEFAULT_VOICE_LANG) {
  if (!Array.isArray(voices) || voices.length === 0) return null;
  const normalizedTarget = String(targetLang || DEFAULT_VOICE_LANG).toLowerCase();
  const baseLang = normalizedTarget.split('-')[0];

  const exact = voices.find((v) => v && String(v.lang || '').toLowerCase() === normalizedTarget);
  if (exact) return exact;

  const sameFamily = voices.find((v) => {
    const lang = String(v?.lang || '').toLowerCase();
    return lang === baseLang || lang.startsWith(`${baseLang}-`);
  });
  if (sameFamily) return sameFamily;

  return null;
}

/**
 * Clean light Markdown syntax for natural text-to-speech playback
 * without altering the displayed message text or stripping numbers/scores/Devanagari.
 */
export function cleanTextForSpeech(text) {
  return String(text || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^\s*[-*•]\s+/gm, '')
    .replace(/[*_~]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Safely combine SpeechRecognitionEvent results without duplicating finalized
 * segments on mobile Chrome where interim results can repeat earlier indices.
 */
export function extractRecognitionTranscript(results) {
  let finalText = '';
  let interimText = '';
  if (!results || typeof results.length !== 'number') {
    return { finalText: '', interimText: '' };
  }

  for (let i = 0; i < results.length; i += 1) {
    const result = results[i];
    const transcript = result?.[0]?.transcript || '';
    if (!transcript) continue;
    if (result.isFinal) {
      finalText += `${transcript} `;
    } else {
      interimText += `${transcript} `;
    }
  }

  return {
    finalText: finalText.replace(/\s+/g, ' ').trim(),
    interimText: interimText.replace(/\s+/g, ' ').trim(),
  };
}

export const MAX_RECORDING_SECONDS = 15;
export const MIN_RECORDING_BYTES = 250;

const RECORDER_MIME_CANDIDATES = [
  'audio/webm;codecs=opus',
  'audio/webm',
  'audio/mp4',
  'audio/ogg;codecs=opus',
  'audio/ogg',
  'audio/wav',
];

export function isMediaRecorderSupported(win = typeof window !== 'undefined' ? window : undefined) {
  return Boolean(
    win &&
      typeof win.MediaRecorder === 'function' &&
      win.navigator?.mediaDevices &&
      typeof win.navigator.mediaDevices.getUserMedia === 'function'
  );
}

export function pickRecorderMimeType(win = typeof window !== 'undefined' ? window : undefined) {
  if (!win || typeof win.MediaRecorder !== 'function') return '';
  if (typeof win.MediaRecorder.isTypeSupported !== 'function') return 'audio/webm';
  for (const mime of RECORDER_MIME_CANDIDATES) {
    try {
      if (win.MediaRecorder.isTypeSupported(mime)) return mime;
    } catch {
      // ignore probe failure
    }
  }
  return '';
}

export function stripMimeCodecs(rawMime) {
  return String(rawMime || 'audio/webm')
    .split(';')[0]
    .trim()
    .toLowerCase();
}

export function formatRecordingDuration(totalSeconds) {
  const s = Math.max(0, Math.floor(Number(totalSeconds) || 0));
  const mins = Math.floor(s / 60);
  const secs = String(s % 60).padStart(2, '0');
  return `${mins}:${secs}`;
}

/**
 * Light, non-destructive formatting cleanup for spoken transcripts.
 * Never translates, invents words, or alters cricket names/meaning.
 */
export function normalizeSpokenTranscript(text) {
  return String(text || '')
    .replace(/\s+/g, ' ')
    .replace(/\b(\d{1,3})\s*\/\s*(\d{1,2})\b/g, '$1/$2')
    .replace(/\b(\d{1,2})\s*\.\s*([0-5])\s*(overs?|ov)\b/gi, '$1.$2 $3')
    .trim();
}

/**
 * Convert an in-memory Blob to a raw base64 string (without data: prefix).
 */
export function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    if (!blob) {
      reject(new Error('EMPTY_AUDIO'));
      return;
    }
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = String(reader.result || '');
      const commaIdx = result.indexOf(',');
      resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
    };
    reader.onerror = () => reject(new Error('AUDIO_READ_FAILED'));
    reader.readAsDataURL(blob);
  });
}

/**
 * Map MediaRecorder / getUserMedia errors cleanly.
 */
export function mapMediaErrorMessage(err) {
  const name = err?.name || '';
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
    return 'Microphone permission was denied. Allow microphone access in your browser settings or type your question.';
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return 'No microphone was found. Check your audio device or type your question.';
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return 'Microphone is busy in another app. Close it and try again.';
  }
  return 'Could not access microphone. You can still type your question.';
}
