import api from './api';

export async function fetchAdminOverview() {
  const { data } = await api.get('/api/admin/overview');
  return data;
}

export async function createMatch(payload) {
  const { data } = await api.post('/api/admin/matches', payload);
  return data.match;
}

export async function updateMatch(matchId, payload) {
  const { data } = await api.patch(`/api/admin/matches/${encodeURIComponent(matchId)}`, payload);
  return data.match;
}

export async function deleteMatch(matchId) {
  const { data } = await api.delete(`/api/admin/matches/${encodeURIComponent(matchId)}`);
  return data;
}

export async function fetchSimulatorStatus(matchId = 'demo') {
  const { data } = await api.get(`/api/admin/matches/${encodeURIComponent(matchId)}/simulator`);
  return data;
}

export async function controlSimulator(matchId = 'demo', action = 'start', options = {}) {
  const body = { action };
  if (typeof options === 'number') {
    body.intervalMs = options;
  } else if (options && typeof options === 'object') {
    if (options.intervalMs) body.intervalMs = options.intervalMs;
    if (typeof options.autoResetOnComplete === 'boolean') {
      body.autoResetOnComplete = options.autoResetOnComplete;
    }
  }
  const { data } = await api.post(`/api/matches/${encodeURIComponent(matchId)}/simulate`, body);
  return data;
}
