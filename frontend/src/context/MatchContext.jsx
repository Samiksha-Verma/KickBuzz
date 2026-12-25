import React, { createContext, useContext, useState, useEffect, useCallback, useMemo } from 'react';
import { fetchMatches } from '../services/matchService';
import { isConnectivityError } from '../utils/offlineStatus';

const MatchContext = createContext(null);

export function MatchProvider({ children }) {
  const [matches, setMatches] = useState([]);
  const [selectedMatchId, setSelectedMatchId] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [serverUnavailable, setServerUnavailable] = useState(false);

  const refreshMatches = useCallback(async () => {
    try {
      const list = await fetchMatches();
      setMatches(list);
      setError('');
      setServerUnavailable(false);
      return list;
    } catch (err) {
      setError(err.message || 'Failed to load matches.');
      if (isConnectivityError(err)) {
        setServerUnavailable(true);
      }
      return [];
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refreshMatches();
    const timer = setInterval(refreshMatches, 4000);
    return () => clearInterval(timer);
  }, [refreshMatches]);

  const liveMatches = useMemo(() => matches.filter((m) => m.status === 'live'), [matches]);
  const upcomingMatches = useMemo(() => matches.filter((m) => m.status === 'upcoming'), [matches]);
  const completedMatches = useMemo(() => matches.filter((m) => m.status === 'completed'), [matches]);

  // Active match automatically follows the LIVE match unless user explicitly chose another valid match
  const activeMatch = useMemo(() => {
    if (selectedMatchId) {
      const found = matches.find((m) => m.id === selectedMatchId);
      if (found) return found;
    }
    return liveMatches[0] || upcomingMatches[0] || completedMatches[0] || matches[0] || null;
  }, [matches, liveMatches, upcomingMatches, completedMatches, selectedMatchId]);

  const activeMatchId = activeMatch?.id || '';

  const value = {
    matches,
    liveMatches,
    upcomingMatches,
    completedMatches,
    activeMatch,
    activeMatchId,
    setSelectedMatchId,
    refreshMatches,
    loading,
    error,
    serverUnavailable,
  };

  return <MatchContext.Provider value={value}>{children}</MatchContext.Provider>;
}

export function useMatchContext() {
  const ctx = useContext(MatchContext);
  if (!ctx) throw new Error('useMatchContext must be used inside MatchProvider');
  return ctx;
}
