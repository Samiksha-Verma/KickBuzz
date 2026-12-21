import api from './api';

export async function fetchChatHistory(matchId) {
  const { data } = await api.get(`/api/matches/${encodeURIComponent(matchId)}/chat`);
  return data.messages || [];
}

export async function sendChatMessage(matchId, text) {
  const { data } = await api.post(`/api/matches/${encodeURIComponent(matchId)}/chat`, { text });
  return data.message;
}
