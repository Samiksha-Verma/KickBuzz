import React, { createContext, useContext, useState, useEffect, useCallback, useRef } from 'react';
import { getStoredToken, setStoredToken } from '../services/api';
import { getCurrentUser, loginRequest, signupRequest } from '../services/authService';
import {
  isConnectivityError,
  isAuthRejectionError,
  getCachedAuthUser,
  setCachedAuthUser,
} from '../utils/offlineStatus';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [offlineUser, setOfflineUser] = useState(() => getCachedAuthUser());
  const [token, setToken] = useState(() => getStoredToken());
  const [authStatus, setAuthStatus] = useState(() =>
    getStoredToken() ? 'checking' : 'unauthenticated'
  ); // checking | verified | offline | unauthenticated
  const [loading, setLoading] = useState(() => Boolean(getStoredToken()));
  const verifyingRef = useRef(false);

  const verifySession = useCallback(async ({ showLoading = false } = {}) => {
    const savedToken = getStoredToken();
    if (!savedToken) {
      setCachedAuthUser(null);
      setOfflineUser(null);
      setUser(null);
      setToken('');
      setAuthStatus('unauthenticated');
      if (showLoading) setLoading(false);
      return 'unauthenticated';
    }
    if (verifyingRef.current) return null;
    verifyingRef.current = true;
    if (showLoading) setLoading(true);
    try {
      const current = await getCurrentUser();
      setCachedAuthUser(current);
      setOfflineUser(current);
      setUser(current);
      setToken(savedToken);
      setAuthStatus('verified');
      return 'verified';
    } catch (err) {
      if (isAuthRejectionError(err)) {
        // Explicit 401/403 from running server: clear stored credentials
        setStoredToken('');
        setCachedAuthUser(null);
        setOfflineUser(null);
        setUser(null);
        setToken('');
        setAuthStatus('unauthenticated');
        return 'unauthenticated';
      }
      if (isConnectivityError(err)) {
        // Backend unreachable / offline: preserve JWT without marking it valid or invalid
        setUser(null);
        setToken(savedToken);
        setOfflineUser(getCachedAuthUser());
        setAuthStatus('offline');
        return 'offline';
      }
      // Unexpected non-connectivity error: keep token unverified and do not grant access
      setUser(null);
      setAuthStatus('offline');
      return 'offline';
    } finally {
      verifyingRef.current = false;
      if (showLoading) setLoading(false);
    }
  }, []);

  useEffect(() => {
    verifySession({ showLoading: true });
  }, [verifySession]);

  const login = useCallback(async ({ email, password }) => {
    const res = await loginRequest({ email, password });
    setStoredToken(res.token);
    setCachedAuthUser(res.user);
    setOfflineUser(res.user);
    setToken(res.token);
    setUser(res.user);
    setAuthStatus('verified');
    return res.user;
  }, []);

  const signup = useCallback(async ({ name, email, password }) => {
    const res = await signupRequest({ name, email, password });
    setStoredToken(res.token);
    setCachedAuthUser(res.user);
    setOfflineUser(res.user);
    setToken(res.token);
    setUser(res.user);
    setAuthStatus('verified');
    return res.user;
  }, []);

  const logout = useCallback(() => {
    setStoredToken('');
    setCachedAuthUser(null);
    setOfflineUser(null);
    setToken('');
    setUser(null);
    setAuthStatus('unauthenticated');
  }, []);

  const value = {
    user,
    offlineUser,
    token,
    loading,
    authStatus,
    authOffline: authStatus === 'offline',
    hasOfflineSession: Boolean(token && authStatus === 'offline'),
    isAuthenticated: Boolean(authStatus === 'verified' && user && token),
    isAdmin: Boolean(authStatus === 'verified' && user && user.role === 'admin'),
    reverifyAuth: () => verifySession({ showLoading: false }),
    login,
    signup,
    logout,
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
