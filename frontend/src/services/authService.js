import api from './api';

export async function loginRequest({ email, password }) {
  const { data } = await api.post('/api/auth/login', { email, password });
  return data;
}

export async function signupRequest({ name, email, password }) {
  const { data } = await api.post('/api/auth/signup', { name, email, password });
  return data;
}

export async function getCurrentUser() {
  const { data } = await api.get('/api/auth/me');
  return data.user;
}
