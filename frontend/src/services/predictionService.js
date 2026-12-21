import api from './api';

export async function submitPrediction(matchId, { innings, over, bucket }) {
  const { data } = await api.post(`/api/matches/${encodeURIComponent(matchId)}/predictions`, {
    innings,
    over,
    bucket,
  });
  return data.prediction;
}

export async function fetchMyPredictions(matchId) {
  const { data } = await api.get(`/api/matches/${encodeURIComponent(matchId)}/predictions`);
  return data.predictions || [];
}

export async function fetchLeaderboard(matchId = 'demo') {
  const { data } = await api.get(`/api/matches/${encodeURIComponent(matchId)}/leaderboard`);
  return data.leaderboard || [];
}
