import api from './api';

export async function fetchMatches() {
  const { data } = await api.get('/api/matches');
  return data.matches || [];
}

export async function fetchMatch(matchId) {
  const { data } = await api.get(`/api/matches/${encodeURIComponent(matchId)}`);
  return data.match;
}

export async function fetchBalls(matchId, since = 0) {
  const { data } = await api.get(
    `/api/matches/${encodeURIComponent(matchId)}/balls?since=${encodeURIComponent(since)}`
  );
  return data.balls || [];
}

export async function fetchCommentaries(matchId) {
  const { data } = await api.get(`/api/matches/${encodeURIComponent(matchId)}/commentaries`);
  return data.commentaries || [];
}

export async function fetchInningsSummary(matchId, innings = 1) {
  const { data } = await api.get(
    `/api/matches/${encodeURIComponent(matchId)}/summary?innings=${encodeURIComponent(innings)}`
  );
  return data.summary;
}

export async function regenerateInningsSummary(matchId, innings = 1) {
  const { data } = await api.post(`/api/matches/${encodeURIComponent(matchId)}/summary`, {
    innings,
  });
  return data.summary;
}

export async function askMatchQuestion(matchId, question, conversationKey = 'global') {
  const safeId = matchId || 'global';
  const { data } = await api.post(`/api/matches/${encodeURIComponent(safeId)}/ask`, {
    question,
    conversationKey,
  });
  return data.answer;
}

export async function fetchAskHistory(matchId = 'global', scope = 'global') {
  const safeId = matchId || 'global';
  const { data } = await api.get(
    `/api/matches/${encodeURIComponent(safeId)}/ask/history?scope=${encodeURIComponent(scope)}`
  );
  return data.messages || [];
}

export async function clearAskHistory(matchId = 'global', scope = 'global') {
  const safeId = matchId || 'global';
  const { data } = await api.delete(
    `/api/matches/${encodeURIComponent(safeId)}/ask/history?scope=${encodeURIComponent(scope)}`
  );
  return data;
}
