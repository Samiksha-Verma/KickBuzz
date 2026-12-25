import { useState, useRef, useEffect, useCallback } from 'react';
import {
  DEFAULT_VOICE_LANG,
  MAX_RECORDING_SECONDS,
  MIN_RECORDING_BYTES,
  getSpeechRecognitionCtor,
  isSpeechRecognitionSupported,
  isSpeechSynthesisSupported,
  isMediaRecorderSupported,
  pickRecorderMimeType,
  stripMimeCodecs,
  formatRecordingDuration,
  normalizeRecognitionLang,
  normalizeSpokenTranscript,
  mapSpeechErrorMessage,
  mapMediaErrorMessage,
  resolveSpeechLang,
  pickPreferredVoice,
  cleanTextForSpeech,
  extractRecognitionTranscript,
  blobToBase64,
} from '../utils/voiceSupport';
import { fetchVoiceStatus, transcribeVoiceAudio } from '../services/voiceService';

/**
 * Dual-engine Voice Assistant hook for Ask Match:
 *  - Primary: Server-side Gemini Multilingual Audio STT (in-memory MediaRecorder -> POST /api/voice/transcribe)
 *    for English (India), Hindi, and naturally mixed Roman Hinglish.
 *  - Fallback: Browser Web Speech API (SpeechRecognition / webkitSpeechRecognition) when Gemini STT
 *    is unavailable, rate-limited, offline, or MediaRecorder is unsupported.
 *  - TTS: Browser SpeechSynthesis with overlap cancellation and per-message Stop toggle.
 *  - Zero microphone access until explicit user action; zero stored audio; full cleanup on unmount.
 */
export function useVoiceAssistant({ onFinalTranscript, initialLang = DEFAULT_VOICE_LANG } = {}) {
  const sttFallbackSupported = isSpeechRecognitionSupported();
  const recorderSupported = isMediaRecorderSupported();
  const ttsSupported = isSpeechSynthesisSupported();

  const [voiceLang, setVoiceLangState] = useState(() => normalizeRecognitionLang(initialLang));
  const [serverSttAvailable, setServerSttAvailable] = useState(false);
  const [serverModeChecked, setServerModeChecked] = useState(false);
  const [modeNotice, setModeNotice] = useState('');
  const [isListening, setIsListening] = useState(false);
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const [interimTranscript, setInterimTranscript] = useState('');
  const [voiceError, setVoiceError] = useState('');
  const [speakingId, setSpeakingId] = useState(null);
  const [ttsError, setTtsError] = useState('');

  const recognitionRef = useRef(null);
  const mediaRecorderRef = useRef(null);
  const mediaStreamRef = useRef(null);
  const audioChunksRef = useRef([]);
  const recordTimerRef = useRef(null);
  const transcribeAbortRef = useRef(null);
  const discardRecordingRef = useRef(false);
  const finalEmittedRef = useRef(false);
  const speechTokenRef = useRef(0);
  const mountedRef = useRef(true);
  const onFinalRef = useRef(onFinalTranscript);

  useEffect(() => {
    onFinalRef.current = onFinalTranscript;
  }, [onFinalTranscript]);

  // Silently check whether server-side Gemini multilingual STT is available
  useEffect(() => {
    let active = true;
    if (!recorderSupported) {
      setServerSttAvailable(false);
      setServerModeChecked(true);
      return undefined;
    }
    fetchVoiceStatus()
      .then((status) => {
        if (!active) return;
        const available = Boolean(status?.available);
        setServerSttAvailable(available);
        if (!available && status?.rateLimited) {
          setModeNotice(
            'Gemini multilingual STT quota is temporarily exhausted — using browser fallback (Hinglish may be less accurate).'
          );
        } else if (!available && status?.configured === false) {
          setModeNotice(
            'Server multilingual STT is not configured — using browser fallback (Hinglish may be less accurate).'
          );
        } else {
          setModeNotice('');
        }
      })
      .catch(() => {
        if (!active) return;
        setServerSttAvailable(false);
      })
      .finally(() => {
        if (active) setServerModeChecked(true);
      });
    return () => {
      active = false;
    };
  }, [recorderSupported]);

  const recognitionMode =
    recorderSupported && serverSttAvailable
      ? 'gemini-audio'
      : sttFallbackSupported
      ? 'browser-fallback'
      : 'unsupported';

  const sttSupported = recognitionMode !== 'unsupported';

  const setVoiceLang = useCallback((nextLang) => {
    setVoiceLangState(normalizeRecognitionLang(nextLang));
    setVoiceError('');
  }, []);

  const clearVoiceError = useCallback(() => {
    setVoiceError('');
    setTtsError('');
  }, []);

  const releaseMediaTracks = useCallback(() => {
    if (recordTimerRef.current) {
      clearInterval(recordTimerRef.current);
      recordTimerRef.current = null;
    }
    if (mediaStreamRef.current) {
      mediaStreamRef.current.getTracks().forEach((track) => {
        try {
          track.stop();
        } catch {
          // ignore track stop error
        }
      });
      mediaStreamRef.current = null;
    }
    if (mountedRef.current) {
      setRecordingSeconds(0);
    }
  }, []);

  const stopSpeaking = useCallback(() => {
    speechTokenRef.current += 1;
    if (isSpeechSynthesisSupported()) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // ignore synthesis cancel errors
      }
    }
    if (mountedRef.current) {
      setSpeakingId(null);
    }
  }, []);

  const stopListening = useCallback(
    ({ discard = false } = {}) => {
      if (transcribeAbortRef.current && discard) {
        try {
          transcribeAbortRef.current.abort();
        } catch {
          // ignore abort error
        }
        transcribeAbortRef.current = null;
      }

      // Handle MediaRecorder stop (keep or discard clip)
      const recorder = mediaRecorderRef.current;
      if (recorder) {
        discardRecordingRef.current = discard;
        try {
          if (recorder.state !== 'inactive') {
            recorder.stop();
          } else {
            mediaRecorderRef.current = null;
            releaseMediaTracks();
          }
        } catch {
          mediaRecorderRef.current = null;
          releaseMediaTracks();
        }
        if (discard && mountedRef.current) {
          setIsListening(false);
          setIsTranscribing(false);
        }
        return;
      }

      // Handle Web Speech fallback stop/abort
      const rec = recognitionRef.current;
      recognitionRef.current = null;
      if (rec) {
        try {
          rec.onresult = null;
          rec.onerror = null;
          rec.onend = null;
          rec.abort();
        } catch {
          // ignore abort errors
        }
      }
      if (mountedRef.current) {
        setIsListening(false);
      }
    },
    [releaseMediaTracks]
  );

  const stopAllVoice = useCallback(() => {
    stopListening({ discard: true });
    stopSpeaking();
    if (mountedRef.current) {
      setInterimTranscript('');
      setIsTranscribing(false);
    }
  }, [stopListening, stopSpeaking]);

  const emitFinalOnce = useCallback((text) => {
    const clean = normalizeSpokenTranscript(text);
    if (!clean) return;
    if (finalEmittedRef.current) return;
    finalEmittedRef.current = true;
    onFinalRef.current?.(clean);
  }, []);

  const startBrowserFallback = useCallback(() => {
    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) {
      setVoiceError('Voice input is not supported in this browser. Please type your question.');
      return;
    }

    stopSpeaking();
    finalEmittedRef.current = false;
    setInterimTranscript('');

    let recognition;
    try {
      recognition = new Ctor();
    } catch {
      setVoiceError('Voice input is unavailable right now. Please type your question.');
      return;
    }

    recognition.continuous = false;
    recognition.interimResults = true;
    recognition.maxAlternatives = 1;
    recognition.lang = normalizeRecognitionLang(voiceLang);
    recognitionRef.current = recognition;

    recognition.onresult = (event) => {
      if (!mountedRef.current) return;
      const { finalText, interimText } = extractRecognitionTranscript(event.results);
      if (interimText) {
        setInterimTranscript(interimText);
      } else if (finalText) {
        setInterimTranscript('');
      }
      if (finalText) {
        emitFinalOnce(finalText);
      }
    };

    recognition.onerror = (event) => {
      if (!mountedRef.current) return;
      const msg = mapSpeechErrorMessage(event?.error);
      if (msg) setVoiceError(msg);
      setIsListening(false);
    };

    recognition.onend = () => {
      if (recognitionRef.current === recognition) {
        recognitionRef.current = null;
      }
      if (mountedRef.current) {
        setIsListening(false);
        setInterimTranscript('');
      }
    };

    try {
      setIsListening(true);
      recognition.start();
    } catch {
      recognitionRef.current = null;
      setIsListening(false);
      setVoiceError('Could not start microphone listening. Please try again.');
    }
  }, [voiceLang, stopSpeaking, emitFinalOnce]);

  const startGeminiRecorder = useCallback(async () => {
    stopSpeaking();
    finalEmittedRef.current = false;
    discardRecordingRef.current = false;
    audioChunksRef.current = [];
    setInterimTranscript('');
    setVoiceError('');

    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (err) {
      if (!mountedRef.current) return;
      setVoiceError(mapMediaErrorMessage(err));
      return;
    }

    if (!mountedRef.current) {
      stream.getTracks().forEach((t) => t.stop());
      return;
    }

    mediaStreamRef.current = stream;
    const chosenMime = pickRecorderMimeType();
    let recorder;
    try {
      recorder = chosenMime
        ? new window.MediaRecorder(stream, { mimeType: chosenMime })
        : new window.MediaRecorder(stream);
    } catch {
      releaseMediaTracks();
      setServerSttAvailable(false);
      if (sttFallbackSupported) {
        setModeNotice('Switched to browser fallback because audio recording could not start.');
        startBrowserFallback();
      } else {
        setVoiceError('Audio recording is unavailable in this browser. Please type your question.');
      }
      return;
    }

    mediaRecorderRef.current = recorder;

    recorder.ondataavailable = (event) => {
      if (event.data && event.data.size > 0) {
        audioChunksRef.current.push(event.data);
      }
    };

    recorder.onerror = () => {
      mediaRecorderRef.current = null;
      releaseMediaTracks();
      if (mountedRef.current) {
        setIsListening(false);
        setVoiceError('Audio recording failed. Please try again or type your question.');
      }
    };

    recorder.onstop = async () => {
      const chunks = audioChunksRef.current;
      audioChunksRef.current = [];
      const shouldDiscard = discardRecordingRef.current;
      const mimeType = stripMimeCodecs(recorder.mimeType || chosenMime || 'audio/webm');
      mediaRecorderRef.current = null;
      releaseMediaTracks();

      if (mountedRef.current) {
        setIsListening(false);
      }
      if (shouldDiscard || !mountedRef.current) {
        return;
      }

      const blob = new Blob(chunks, { type: mimeType });
      if (blob.size < MIN_RECORDING_BYTES) {
        setVoiceError('No speech was detected. Please hold and speak clearly, then try again.');
        return;
      }

      const controller = new AbortController();
      transcribeAbortRef.current = controller;
      setIsTranscribing(true);

      try {
        const audioBase64 = await blobToBase64(blob);
        if (!mountedRef.current || controller.signal.aborted) return;

        const res = await transcribeVoiceAudio({
          audioBase64,
          mimeType,
          lang: normalizeRecognitionLang(voiceLang),
          signal: controller.signal,
        });

        if (!mountedRef.current || controller.signal.aborted) return;
        if (res?.silent || !String(res?.transcript || '').trim()) {
          setVoiceError('No clear speech was detected. Please try speaking again.');
          return;
        }
        emitFinalOnce(res.transcript);
      } catch (err) {
        if (!mountedRef.current || controller.signal.aborted) return;
        const fallbackRecommended =
          Boolean(err?.data?.fallbackRecommended) || err?.status === 503 || err?.status === 429;
        if (fallbackRecommended) {
          setServerSttAvailable(false);
          setModeNotice(
            'Gemini multilingual STT is temporarily unavailable. Switched to browser fallback — mixed Hinglish may be less accurate, please edit before sending.'
          );
          setVoiceError(
            sttFallbackSupported
              ? 'Multilingual transcription is temporarily unavailable. Click the mic again to use browser fallback, or type your question.'
              : 'Multilingual transcription is temporarily unavailable. Please type your question.'
          );
        } else {
          setVoiceError(err?.message || 'Could not transcribe audio. Please try again or type your question.');
        }
      } finally {
        if (transcribeAbortRef.current === controller) {
          transcribeAbortRef.current = null;
        }
        if (mountedRef.current) {
          setIsTranscribing(false);
        }
      }
    };

    try {
      recorder.start();
      setIsListening(true);
      setRecordingSeconds(0);
      let elapsed = 0;
      recordTimerRef.current = setInterval(() => {
        elapsed += 1;
        if (!mountedRef.current) return;
        setRecordingSeconds(elapsed);
        if (elapsed >= MAX_RECORDING_SECONDS) {
          try {
            if (recorder.state !== 'inactive') recorder.stop();
          } catch {
            // ignore stop error
          }
        }
      }, 1000);
    } catch {
      mediaRecorderRef.current = null;
      releaseMediaTracks();
      setIsListening(false);
      setVoiceError('Could not start microphone recording. Please try again.');
    }
  }, [
    voiceLang,
    stopSpeaking,
    releaseMediaTracks,
    sttFallbackSupported,
    startBrowserFallback,
    emitFinalOnce,
  ]);

  const startListening = useCallback(() => {
    setVoiceError('');
    if (isTranscribing) return;
    if (mediaRecorderRef.current || recognitionRef.current) {
      stopListening({ discard: false });
      return;
    }
    if (recognitionMode === 'gemini-audio') {
      startGeminiRecorder();
    } else if (recognitionMode === 'browser-fallback') {
      startBrowserFallback();
    } else {
      setVoiceError('Voice input is not supported in this browser. Please type your question.');
    }
  }, [isTranscribing, recognitionMode, stopListening, startGeminiRecorder, startBrowserFallback]);

  const speakMessage = useCallback(
    (messageId, rawText) => {
      setTtsError('');
      if (!isSpeechSynthesisSupported()) {
        setTtsError('Voice playback is not supported in this browser.');
        return;
      }

      if (speakingId === messageId) {
        stopSpeaking();
        return;
      }

      const cleanText = cleanTextForSpeech(rawText);
      if (!cleanText) return;

      stopSpeaking();
      const token = speechTokenRef.current;

      const utterance = new window.SpeechSynthesisUtterance(cleanText);
      const targetLang = resolveSpeechLang(cleanText, voiceLang);
      utterance.lang = targetLang;
      utterance.rate = 1;
      utterance.pitch = 1;

      try {
        const voices = window.speechSynthesis.getVoices?.() || [];
        const preferred = pickPreferredVoice(voices, targetLang);
        if (preferred) {
          utterance.voice = preferred;
          utterance.lang = preferred.lang || targetLang;
        }
      } catch {
        // use browser default voice cleanly
      }

      utterance.onstart = () => {
        if (!mountedRef.current || speechTokenRef.current !== token) return;
        setSpeakingId(messageId);
      };

      utterance.onend = () => {
        if (!mountedRef.current || speechTokenRef.current !== token) return;
        setSpeakingId(null);
      };

      utterance.onerror = (event) => {
        if (!mountedRef.current || speechTokenRef.current !== token) return;
        setSpeakingId(null);
        if (event?.error && event.error !== 'canceled' && event.error !== 'interrupted') {
          setTtsError('Could not play audio for this answer.');
        }
      };

      try {
        setSpeakingId(messageId);
        window.speechSynthesis.speak(utterance);
      } catch {
        setSpeakingId(null);
        setTtsError('Could not play audio for this answer.');
      }
    },
    [speakingId, stopSpeaking, voiceLang]
  );

  // Full cleanup on unmount
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      stopListening({ discard: true });
      releaseMediaTracks();
      if (isSpeechSynthesisSupported()) {
        try {
          window.speechSynthesis.cancel();
        } catch {
          // ignore cleanup errors
        }
      }
    };
  }, [stopListening, releaseMediaTracks]);

  return {
    sttSupported,
    ttsSupported,
    recognitionMode,
    serverModeChecked,
    modeNotice,
    voiceLang,
    setVoiceLang,
    isListening,
    isTranscribing,
    recordingSeconds,
    recordingTimeLabel: formatRecordingDuration(recordingSeconds),
    interimTranscript,
    voiceError,
    ttsError,
    clearVoiceError,
    speakingId,
    startListening,
    stopListening,
    speakMessage,
    stopSpeaking,
    stopAllVoice,
  };
}
