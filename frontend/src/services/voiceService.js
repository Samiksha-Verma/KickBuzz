import api from './api';

export async function fetchVoiceStatus() {
  const { data } = await api.get('/api/voice/status');
  return data;
}

export async function transcribeVoiceAudio({ audioBase64, mimeType, lang = 'en-IN', signal }) {
  const { data } = await api.post(
    '/api/voice/transcribe',
    { audioBase64, mimeType, lang },
    { timeout: 20000, signal }
  );
  return data;
}
