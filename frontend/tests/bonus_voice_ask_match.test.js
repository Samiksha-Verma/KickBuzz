import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  DEFAULT_VOICE_LANG,
  SUPPORTED_VOICE_LANGS,
  getSpeechRecognitionCtor,
  isSpeechRecognitionSupported,
  isSpeechSynthesisSupported,
  normalizeRecognitionLang,
  mapSpeechErrorMessage,
  resolveSpeechLang,
  pickPreferredVoice,
  cleanTextForSpeech,
  extractRecognitionTranscript,
  isMediaRecorderSupported,
  pickRecorderMimeType,
  stripMimeCodecs,
  formatRecordingDuration,
  normalizeSpokenTranscript,
  mapMediaErrorMessage,
} from '../src/utils/voiceSupport.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FRONTEND_DIR = path.resolve(__dirname, '..');

test('Speech API feature detection supports standard, webkit, and unsupported browsers', () => {
  class FakeSR {}
  class FakeWebkitSR {}
  class FakeUtterance {}

  assert.equal(getSpeechRecognitionCtor({ SpeechRecognition: FakeSR }), FakeSR);
  assert.equal(getSpeechRecognitionCtor({ webkitSpeechRecognition: FakeWebkitSR }), FakeWebkitSR);
  assert.equal(getSpeechRecognitionCtor({}), null);
  assert.equal(getSpeechRecognitionCtor(undefined), null);

  assert.equal(isSpeechRecognitionSupported({ SpeechRecognition: FakeSR }), true);
  assert.equal(isSpeechRecognitionSupported({ webkitSpeechRecognition: FakeWebkitSR }), true);
  assert.equal(isSpeechRecognitionSupported({}), false);

  assert.equal(
    isSpeechSynthesisSupported({ speechSynthesis: {}, SpeechSynthesisUtterance: FakeUtterance }),
    true
  );
  assert.equal(isSpeechSynthesisSupported({ speechSynthesis: {} }), false);
  assert.equal(isSpeechSynthesisSupported({}), false);
});

test('English (en-IN) and Hindi (hi-IN) language selection and TTS voice picking', () => {
  assert.equal(DEFAULT_VOICE_LANG, 'en-IN');
  assert.deepEqual(
    SUPPORTED_VOICE_LANGS.map((l) => l.code),
    ['en-IN', 'hi-IN']
  );

  assert.equal(normalizeRecognitionLang('hi-IN'), 'hi-IN');
  assert.equal(normalizeRecognitionLang('en-IN'), 'en-IN');
  assert.equal(normalizeRecognitionLang('fr-FR'), 'en-IN');

  // Devanagari text always resolves to hi-IN even when user toggle is en-IN
  assert.equal(resolveSpeechLang('भारत का स्कोर 148/5 है।', 'en-IN'), 'hi-IN');
  assert.equal(resolveSpeechLang('India score is 148/5.', 'en-IN'), 'en-IN');
  assert.equal(resolveSpeechLang('Abhi kaun-kaun se matches live hain?', 'hi-IN'), 'hi-IN');

  const voices = [
    { name: 'Google US English', lang: 'en-US' },
    { name: 'Microsoft Heera', lang: 'en-IN' },
    { name: 'Google हिन्दी', lang: 'hi-IN' },
  ];
  assert.equal(pickPreferredVoice(voices, 'en-IN').name, 'Microsoft Heera');
  assert.equal(pickPreferredVoice(voices, 'hi-IN').name, 'Google हिन्दी');
  // Fallback to same language family when exact locale missing
  assert.equal(pickPreferredVoice([{ name: 'EN-GB', lang: 'en-GB' }], 'en-IN').name, 'EN-GB');
  assert.equal(pickPreferredVoice([{ name: 'EN-US', lang: 'en-US' }], 'hi-IN'), null);
  assert.equal(pickPreferredVoice([], 'en-IN'), null);
});

test('Permission denial and Web Speech API errors map cleanly without crashing', () => {
  assert.match(mapSpeechErrorMessage('not-allowed'), /denied/i);
  assert.match(mapSpeechErrorMessage('service-not-allowed'), /denied/i);
  assert.match(mapSpeechErrorMessage('no-speech'), /no speech/i);
  assert.match(mapSpeechErrorMessage('audio-capture'), /microphone/i);
  assert.match(mapSpeechErrorMessage('network'), /internet/i);
  assert.match(mapSpeechErrorMessage('language-not-supported'), /language/i);
  assert.equal(mapSpeechErrorMessage('aborted'), '');
  assert.match(mapSpeechErrorMessage('unknown-code'), /unavailable/i);
});

test('Markdown cleanup preserves scores, numbers, and Devanagari text for TTS', () => {
  const input = '### **IND vs AUS**\n- Score: `148/5` in *16.2 overs*\n- [Live Match](/matches/demo)\n- भारत का रन रेट 9.10 है।';
  const cleaned = cleanTextForSpeech(input);
  assert.doesNotMatch(cleaned, /[#*`\[\]]/);
  assert.match(cleaned, /IND vs AUS/);
  assert.match(cleaned, /148\/5/);
  assert.match(cleaned, /16\.2 overs/);
  assert.match(cleaned, /Live Match/);
  assert.match(cleaned, /भारत का रन रेट 9\.10 है।/);
});

test('Speech preview transcript extraction separates interim and final segments without duplicates', () => {
  const makeResult = (transcript, isFinal) => {
    const entry = [{ transcript }];
    entry.isFinal = isFinal;
    return entry;
  };
  const results = [
    makeResult('India vs', true),
    makeResult('Australia score', true),
    makeResult('kya hai', false),
  ];
  const { finalText, interimText } = extractRecognitionTranscript(results);
  assert.equal(finalText, 'India vs Australia score');
  assert.equal(interimText, 'kya hai');

  assert.deepEqual(extractRecognitionTranscript(null), { finalText: '', interimText: '' });
});

test('useVoiceAssistant.js enforces dual-engine STT, duplicate prevention, overlap cancel, and unmount cleanup', () => {
  const src = fs.readFileSync(path.join(FRONTEND_DIR, 'src/hooks/useVoiceAssistant.js'), 'utf8');
  assert.match(src, /recognition\.continuous = false/);
  assert.match(src, /recognition\.interimResults = true/);
  assert.match(src, /finalEmittedRef\.current/);
  assert.match(src, /stopSpeaking\(\)/);
  assert.match(src, /window\.speechSynthesis\.cancel\(\)/);
  assert.match(src, /speechTokenRef\.current/);
  assert.match(src, /rec\.abort\(\)/);
  // Uses MediaRecorder ONLY inside explicit startGeminiRecorder() user handler, never auto-runs or saves audio
  assert.match(src, /startGeminiRecorder/);
  assert.match(src, /track\.stop\(\)/);
  assert.match(src, /fetchVoiceStatus/);
  assert.match(src, /transcribeVoiceAudio/);
  assert.match(src, /fallbackRecommended/);
  assert.doesNotMatch(src, /localStorage|indexedDB|askMatchQuestion/);
});

test('MediaRecorder helpers and cricket transcript formatting preserve meaning and handle mic errors', () => {
  assert.equal(
    isMediaRecorderSupported({
      MediaRecorder: class FakeMR {},
      navigator: { mediaDevices: { getUserMedia: async () => ({}) } },
    }),
    true
  );
  assert.equal(isMediaRecorderSupported({}), false);

  const chosen = pickRecorderMimeType({
    MediaRecorder: Object.assign(class {}, {
      isTypeSupported: (m) => m === 'audio/mp4',
    }),
  });
  assert.equal(chosen, 'audio/mp4');
  assert.equal(stripMimeCodecs('audio/webm;codecs=opus'), 'audio/webm');
  assert.equal(formatRecordingDuration(12), '0:12');
  assert.equal(formatRecordingDuration(75), '1:15');

  assert.equal(
    normalizeSpokenTranscript('India score   148 / 5 in 16 . 2 overs'),
    'India score 148/5 in 16.2 overs'
  );
  assert.equal(
    normalizeSpokenTranscript('Abhi CSK vs MI ka score kya hai?'),
    'Abhi CSK vs MI ka score kya hai?'
  );

  assert.match(mapMediaErrorMessage({ name: 'NotAllowedError' }), /denied/i);
  assert.match(mapMediaErrorMessage({ name: 'NotFoundError' }), /microphone/i);
  assert.match(mapMediaErrorMessage({ name: 'NotReadableError' }), /busy/i);
});

test('MatchAssistant.jsx wires voice controls safely while preserving existing text Ask Match contract', () => {
  const src = fs.readFileSync(path.join(FRONTEND_DIR, 'src/pages/MatchAssistant.jsx'), 'utf8');
  const iconsSrc = fs.readFileSync(path.join(FRONTEND_DIR, 'src/components/common/Icons.jsx'), 'utf8');

  // Minimal inline icons exist
  assert.match(iconsSrc, /export const IconMic/);
  assert.match(iconsSrc, /export const IconVolume/);
  assert.match(iconsSrc, /export const IconStop/);

  // Language toggle, mic button, preview strip, Speak/Stop controls
  assert.match(src, /SUPPORTED_VOICE_LANGS/);
  assert.match(src, /Voice recognition language/);
  assert.match(src, /Start voice input/);
  assert.match(src, /Stop voice input/);
  assert.match(src, /interimTranscript/);
  assert.match(src, /!msg\.isError && msg\.text && ttsSupported/);
  assert.match(src, /speakMessage\(msgKey, msg\.text\)/);
  assert.match(src, /Listen to answer/);
  assert.match(src, /Stop speaking answer/);

  // Unsupported browser fallback & honest recognition mode indicator
  assert.match(src, /Voice input is not supported in this browser/);
  assert.match(src, /Gemini Multilingual STT/);
  assert.match(src, /Browser Fallback/);
  assert.match(src, /isTranscribing/);
  assert.match(src, /recordingTimeLabel/);

  // Cleanup on Clear Chat & submit via existing sendQuestion() only
  assert.match(src, /handleClearChat[\s\S]*?stopAllVoice\(\)/);
  assert.match(src, /const handleFinalTranscript = useCallback\(\(spokenText\) => \{\s*setQuestion\(spokenText\);/);
  assert.match(src, /askMatchQuestion\('global', cleanQ, 'global'\)/);
  assert.match(src, /fetchAskHistory\('global', 'global'\)/);
  assert.match(src, /clearAskHistory\('global', 'global'\)/);

  // Accessibility attributes
  assert.match(src, /aria-pressed=\{isListening\}/);
  assert.match(src, /aria-pressed=\{isSpeakingThis\}/);
});
