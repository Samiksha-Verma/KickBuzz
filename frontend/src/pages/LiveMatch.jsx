import React, { useEffect, useState, useCallback, useMemo, useRef } from 'react';
import { useParams, Link } from 'react-router-dom';
import { FanLayout } from '../layouts/FanLayout';
import { useMatchContext } from '../context/MatchContext';
import { useAuth } from '../context/AuthContext';
import { fetchMatch, fetchBalls, fetchCommentaries } from '../services/matchService';
import { isConnectivityError } from '../utils/offlineStatus';
import { useMatchWebSocket } from '../hooks/useMatchWebSocket';
import {
  formatOvers,
  calculateRunRate,
  getBallBadgeClass,
  groupBallsByOver,
} from '../utils/cricket';
import {
  saveScorecardSnapshot,
  loadScorecardSnapshot,
  hasScorecardFields,
  formatCacheTimestamp,
  mergeBallsMonotonic,
} from '../utils/scorecardCache';
import { IconCalendar, IconClock } from '../components/common/Icons';
import {
  isPushSupported,
  fetchPushStatus,
  subscribeToWicketAlerts,
  unsubscribeFromWicketAlerts,
} from '../services/pushService';

function formatScheduledDateTime(iso) {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;

  const dateText = date.toLocaleDateString(undefined, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
  const timeText = date.toLocaleTimeString(undefined, {
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  });
  const tzName = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
  let tzAbbr = '';
  if (tzName === 'Asia/Kolkata' || tzName === 'Asia/Calcutta') {
    tzAbbr = 'IST';
  } else {
    const parts = new Intl.DateTimeFormat(undefined, { timeZoneName: 'short' }).formatToParts(date);
    tzAbbr = parts.find((p) => p.type === 'timeZoneName')?.value || '';
  }

  return {
    dateText,
    timeText: tzAbbr ? `${timeText} ${tzAbbr}` : timeText,
  };
}

export default function LiveMatch() {
  const { id: paramId } = useParams();
  const {
    matches,
    activeMatchId,
    setSelectedMatchId,
    serverUnavailable: matchServerUnavailable,
    refreshMatches,
  } = useMatchContext();
  const { authOffline, reverifyAuth } = useAuth();
  const matchId = paramId || activeMatchId || 'demo';

  useEffect(() => {
    if (paramId) setSelectedMatchId(paramId);
  }, [paramId, setSelectedMatchId]);

  const [match, setMatch] = useState(null);
  const [fullMatchLoaded, setFullMatchLoaded] = useState(false);
  const [balls, setBalls] = useState([]);
  const [commentaries, setCommentaries] = useState({});
  const [activeTab, setActiveTab] = useState('overview');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [isOffline, setIsOffline] = useState(
    () => (typeof navigator !== 'undefined' ? !navigator.onLine : false)
  );
  const [serverUnavailable, setServerUnavailable] = useState(false);
  const [lastUpdatedAt, setLastUpdatedAt] = useState(null);
  const [cachedInfo, setCachedInfo] = useState({ usingCache: false, savedAt: null });
  const latestStateRef = useRef({ match: null, balls: [], commentaries: {} });
  const hadLiveConnectionRef = useRef(false);
  const recoveryStateRef = useRef({ offline: false, usingCache: false, authOffline: false });
  const loadSeqRef = useRef(0);
  const matchesRef = useRef(matches);
  useEffect(() => {
    matchesRef.current = matches;
  }, [matches]);
  const [pushState, setPushState] = useState({
    supported: isPushSupported(),
    configured: false,
    subscribed: false,
    busy: false,
    message: '',
  });

  useEffect(() => {
    let active = true;
    if (!isPushSupported()) return undefined;
    fetchPushStatus()
      .then((res) => {
        if (!active) return;
        setPushState((prev) => ({
          ...prev,
          configured: Boolean(res?.configured),
          subscribed: Boolean(res?.subscribed),
        }));
      })
      .catch(() => {
        // User may not have push configured or token may be pending; keep control safe
      });
    return () => {
      active = false;
    };
  }, []);

  const handleToggleWicketAlerts = async () => {
    if (pushState.busy) return;
    if (!pushState.supported) {
      setPushState((prev) => ({
        ...prev,
        message: 'Browser does not support push notifications.',
      }));
      return;
    }
    setPushState((prev) => ({ ...prev, busy: true, message: '' }));
    try {
      if (pushState.subscribed) {
        await unsubscribeFromWicketAlerts();
        setPushState((prev) => ({
          ...prev,
          subscribed: false,
          message: 'Wicket alerts turned off.',
        }));
      } else {
        await subscribeToWicketAlerts();
        setPushState((prev) => ({
          ...prev,
          configured: true,
          subscribed: true,
          message: 'Wicket alerts enabled.',
        }));
      }
    } catch (err) {
      setPushState((prev) => ({
        ...prev,
        message: err.message || 'Could not update wicket alert settings.',
      }));
    } finally {
      setPushState((prev) => ({ ...prev, busy: false }));
    }
  };

  useEffect(() => {
    latestStateRef.current = { match, balls, commentaries };
  }, [match, balls, commentaries]);

  const loadMatchData = useCallback(
    async ({ silent = false } = {}) => {
      const reqId = ++loadSeqRef.current;
      const isStale = () => loadSeqRef.current !== reqId;
      if (!silent) {
        setLoading(true);
      }
      setError('');

      // Fire match, active-cycle balls, and active-cycle commentaries IN PARALLEL (1 round-trip instead of 2)
      // Backend defaults omitted `since` to completedCycles.at(-1)?.endSeq ?? 0.
      const matchPromise = fetchMatch(matchId);
      const ballsPromise = fetchBalls(matchId, undefined, 300).catch(() => null);
      const commsPromise = fetchCommentaries(matchId, { limit: 300 }).catch(() => null);

      try {
        const m = await matchPromise;
        if (isStale()) return;

        // Immediately render match scoreboard & enable WebSocket without waiting for ball/commentary lists
        const now = Date.now();
        setMatch((prev) => {
          if (!prev || prev.id !== m.id) return m;
          if ((m.lastSeq || 0) < (prev.lastSeq || 0) && m.lastSeq !== 0) return prev;
          return m;
        });
        setFullMatchLoaded(true);
        setIsOffline(typeof navigator !== 'undefined' ? !navigator.onLine : false);
        setServerUnavailable(false);
        setLastUpdatedAt(now);
        setCachedInfo({ usingCache: false, savedAt: null });
        hadLiveConnectionRef.current = true;
        if (!silent) {
          setLoading(false);
        }
        if (recoveryStateRef.current.authOffline) {
          reverifyAuth();
        }

        const INITIAL_PAGE_LIMIT = 300;
        const NEXT_PAGE_LIMIT = 500;
        const MAX_EXTRA_PAGES = 2; // Up to 1,300 balls/commentaries per active cycle (covers full 50-over ODIs)

        const [bRes, cRes] = await Promise.all([ballsPromise, commsPromise]);
        if (isStale()) return;

        let bList = Array.isArray(bRes) ? [...bRes] : null;
        let cList = Array.isArray(cRes) ? [...cRes] : null;

        // Apply first page right away so T20s render completely and ODI Innings 1 shows immediately
        const buildCommMap = (rows) => {
          const map = {};
          rows.forEach((c) => {
            map[c.seq] = { text: c.text, source: c.source };
          });
          return map;
        };

        if (bList) {
          setBalls((prev) => {
            if (m.lastSeq === 0) return bList;
            return mergeBallsMonotonic(prev, bList);
          });
        }
        if (cList) {
          const firstMap = buildCommMap(cList);
          setCommentaries((prev) => (m.lastSeq === 0 ? firstMap : { ...prev, ...firstMap }));
        }

        // Bounded pagination for long matches (e.g., 50-over ODIs exceeding 300 deliveries)
        let extraBalls = bList;
        let ballPages = 0;
        while (
          extraBalls &&
          extraBalls.length === (ballPages === 0 ? INITIAL_PAGE_LIMIT : NEXT_PAGE_LIMIT) &&
          ballPages < MAX_EXTRA_PAGES &&
          !isStale()
        ) {
          const cursor = extraBalls[extraBalls.length - 1]?.seq;
          if (typeof cursor !== 'number') break;
          ballPages += 1;
          const page = await fetchBalls(matchId, cursor, NEXT_PAGE_LIMIT).catch(() => null);
          if (isStale() || !Array.isArray(page) || page.length === 0) break;
          bList = mergeBallsMonotonic(bList, page);
          setBalls((prev) => mergeBallsMonotonic(prev, page));
          if (page.length < NEXT_PAGE_LIMIT) break;
          extraBalls = page;
        }

        let extraComms = cList;
        let commPages = 0;
        while (
          extraComms &&
          extraComms.length === (commPages === 0 ? INITIAL_PAGE_LIMIT : NEXT_PAGE_LIMIT) &&
          commPages < MAX_EXTRA_PAGES &&
          !isStale()
        ) {
          const cursor = extraComms[extraComms.length - 1]?.seq;
          if (typeof cursor !== 'number') break;
          commPages += 1;
          const page = await fetchCommentaries(matchId, {
            since: cursor,
            limit: NEXT_PAGE_LIMIT,
          }).catch(() => null);
          if (isStale() || !Array.isArray(page) || page.length === 0) break;
          cList = [...cList, ...page];
          const pageMap = buildCommMap(page);
          setCommentaries((prev) => ({ ...prev, ...pageMap }));
          if (page.length < NEXT_PAGE_LIMIT) break;
          extraComms = page;
        }

        if (isStale()) return;
        const cmap = cList ? buildCommMap(cList) : null;
        if ((bList || cmap) && hasScorecardFields(m)) {
          saveScorecardSnapshot(matchId, {
            match: m,
            balls: bList ?? latestStateRef.current.balls,
            commentaries: cmap ?? latestStateRef.current.commentaries,
          });
        }
      } catch (err) {
        if (isStale()) return;
        const connectivityFailure = isConnectivityError(err);
        if (connectivityFailure) {
          setServerUnavailable(true);
        }
        const cached = loadScorecardSnapshot(matchId);
        if (cached) {
          setMatch((prev) => {
            if (prev && prev.id === matchId && (prev.lastSeq || 0) > (cached.lastSeq || 0)) {
              return prev;
            }
            return cached.match;
          });
          setBalls((prev) =>
            prev.length > 0 && latestStateRef.current.match?.id === matchId
              ? mergeBallsMonotonic(cached.balls, prev)
              : cached.balls
          );
          setCommentaries((prev) => ({ ...(cached.commentaries || {}), ...prev }));
          setFullMatchLoaded(Array.isArray(cached.match?.completedCycles));
          setCachedInfo({ usingCache: true, savedAt: cached.savedAt });
          setLastUpdatedAt((prev) => (prev && prev > cached.savedAt ? prev : cached.savedAt));
          if (typeof navigator !== 'undefined' && !navigator.onLine) {
            setIsOffline(true);
          }
          setError('');
        } else {
          setMatch(null);
          setError(err.message || 'Failed to load match.');
        }
      } finally {
        if (!silent && !isStale()) {
          setLoading(false);
        }
      }
    },
    [matchId, reverifyAuth]
  );

  // Track latest connectivity flags for event/WS callbacks without re-subscribing
  useEffect(() => {
    recoveryStateRef.current = {
      offline: isOffline || serverUnavailable,
      usingCache: cachedInfo.usingCache,
      authOffline,
    };
  }, [isOffline, serverUnavailable, cachedInfo.usingCache, authOffline]);

  // Pre-seed scoreboard instantly from local cache or MatchContext while fresh data loads in parallel
  useEffect(() => {
    const cached = loadScorecardSnapshot(matchId);
    const contextMatch = matchesRef.current.find((m) => m.id === matchId) || null;
    if (cached && cached.match) {
      setMatch(cached.match);
      setFullMatchLoaded(Array.isArray(cached.match.completedCycles));
      setBalls(cached.balls || []);
      setCommentaries(cached.commentaries || {});
      setCachedInfo({ usingCache: false, savedAt: cached.savedAt });
      setLastUpdatedAt(cached.savedAt);
      setLoading(false);
    } else if (contextMatch) {
      setMatch(contextMatch);
      setFullMatchLoaded(false);
      setBalls([]);
      setCommentaries({});
      setCachedInfo({ usingCache: false, savedAt: null });
      setLastUpdatedAt(null);
      setLoading(false);
    } else {
      setMatch(null);
      setFullMatchLoaded(false);
      setBalls([]);
      setCommentaries({});
      setCachedInfo({ usingCache: false, savedAt: null });
      setLastUpdatedAt(null);
    }
    setServerUnavailable(false);
    hadLiveConnectionRef.current = false;
    loadMatchData({ silent: Boolean(cached?.match || contextMatch) });
  }, [matchId, loadMatchData]);

  // React to MatchContext polling connectivity status (works on localhost when backend stops)
  useEffect(() => {
    if (matchServerUnavailable) {
      setServerUnavailable(true);
    } else if (
      recoveryStateRef.current.offline ||
      recoveryStateRef.current.usingCache ||
      recoveryStateRef.current.authOffline
    ) {
      loadMatchData({ silent: true });
    }
  }, [matchServerUnavailable, loadMatchData]);

  // Listen to browser online/offline transitions; only clear offline banner after API confirms
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const handleOffline = () => setIsOffline(true);
    const handleOnline = () => {
      loadMatchData({ silent: true });
      refreshMatches();
    };
    window.addEventListener('offline', handleOffline);
    window.addEventListener('online', handleOnline);
    return () => {
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('online', handleOnline);
    };
  }, [loadMatchData, refreshMatches]);

  // Persist bounded local snapshot periodically whenever live updates advance
  // Only save when full scorecard fields are present so stripped contextMatch never overwrites cache.
  const commentaryCount = Object.keys(commentaries).length;
  useEffect(() => {
    if (
      !match ||
      match.id !== matchId ||
      !hasScorecardFields(match) ||
      cachedInfo.usingCache ||
      serverUnavailable ||
      isOffline
    ) {
      return;
    }
    const timer = setTimeout(() => {
      saveScorecardSnapshot(matchId, latestStateRef.current);
    }, 1000);
    return () => clearTimeout(timer);
  }, [
    matchId,
    match?.lastSeq,
    match?.score,
    match?.wickets,
    commentaryCount,
    cachedInfo.usingCache,
    serverUnavailable,
    isOffline,
  ]);

  const handleBall = useCallback((ballEvent) => {
    setBalls((prev) => {
      if (prev.some((b) => b.seq === ballEvent.seq)) return prev;
      const next = [...prev, ballEvent].sort((a, b) => a.seq - b.seq);
      return next;
    });
    setLastUpdatedAt(Date.now());
  }, []);

  const handleCommentary = useCallback((c) => {
    if (!c || typeof c.seq !== 'number') return;
    setCommentaries((prev) => ({
      ...prev,
      [c.seq]: { text: c.text, source: c.source },
    }));
  }, []);

  const handleMatchState = useCallback((snapshot) => {
    if (!snapshot) return;
    setMatch(snapshot);
    setLastUpdatedAt(Date.now());
    if (snapshot.lastSeq === 0) {
      setBalls([]);
      setCommentaries({});
    }
  }, []);

  // Derive active-cycle start sequence strictly from full match metadata (`completedCycles`).
  // On a fresh visit with no cache, WS waits for `fullMatchLoaded` so it never connects with `since=0`.
  const activeCycleStartSeq = useMemo(() => {
    const cycles = Array.isArray(match?.completedCycles) ? match.completedCycles : [];
    return cycles.length > 0 ? Number(cycles[cycles.length - 1]?.endSeq) || 0 : 0;
  }, [match?.completedCycles]);

  const { wsStatus, lastSeq, registerSeqs } = useMatchWebSocket(matchId, {
    onBall: handleBall,
    onCommentary: handleCommentary,
    onMatchState: handleMatchState,
    initialSince: activeCycleStartSeq,
    enabled: Boolean(match) && fullMatchLoaded && !error,
  });

  // Detect live backend disconnect/reconnect immediately via WebSocket lifecycle
  useEffect(() => {
    if (wsStatus === 'connected') {
      const wasUnavailable =
        recoveryStateRef.current.offline ||
        recoveryStateRef.current.usingCache ||
        recoveryStateRef.current.authOffline;
      hadLiveConnectionRef.current = true;
      if (wasUnavailable) {
        loadMatchData({ silent: true });
      }
    } else if (wsStatus === 'reconnecting' && hadLiveConnectionRef.current) {
      setServerUnavailable(true);
    }
  }, [wsStatus, loadMatchData]);

  // Sync REST-loaded balls into WS deduplication cursor in ONE batch update
  useEffect(() => {
    if (balls.length > 0) {
      registerSeqs(balls.map((b) => b.seq));
    }
  }, [balls, registerSeqs]);

  const currentInnings = match?.currentInnings || 1;
  const currentCycle = match?.currentCycle || 1;
  const cycleBalls = useMemo(
    () => balls.filter((b) => (b.cycle || 1) === currentCycle),
    [balls, currentCycle]
  );
  const recentOvers = useMemo(() => groupBallsByOver(cycleBalls).slice(0, 6), [cycleBalls]);
  const reversedBalls = useMemo(() => [...cycleBalls].reverse().slice(0, 30), [cycleBalls]);

  const battingStats = useMemo(
    () => (match?.battingStats || []).filter((b) => b.innings === currentInnings),
    [match, currentInnings]
  );
  const bowlingStats = useMemo(
    () => (match?.bowlingStats || []).filter((b) => b.innings === currentInnings),
    [match, currentInnings]
  );

  const currentInningsBalls = useMemo(
    () => cycleBalls.filter((b) => b.innings === currentInnings),
    [cycleBalls, currentInnings]
  );
  const extrasTotal = useMemo(
    () =>
      currentInningsBalls.reduce(
        (acc, b) => {
          acc.wide += b.extras?.wide || 0;
          acc.noBall += b.extras?.noBall || 0;
          acc.legBye += b.extras?.legBye || 0;
          acc.bye += b.extras?.bye || 0;
          acc.total += b.extras?.total || 0;
          return acc;
        },
        { wide: 0, noBall: 0, legBye: 0, bye: 0, total: 0 }
      ),
    [currentInningsBalls]
  );
  const foursCount = useMemo(
    () => currentInningsBalls.filter((b) => b.runsOffBat === 4).length,
    [currentInningsBalls]
  );
  const sixesCount = useMemo(
    () => currentInningsBalls.filter((b) => b.runsOffBat === 6).length,
    [currentInningsBalls]
  );

  const currentOverProgress = (match?.legalBalls || 0) % 6;
  const currentOverIndex = Math.floor((match?.legalBalls || 0) / 6);
  const currentOverBalls = currentInningsBalls.filter((b) => b.over === currentOverIndex);
  const currentOverRuns = currentOverBalls.reduce((s, b) => s + (b.totalRuns || 0), 0);

  const battingTeam = match?.battingTeam === 'teamB' ? match?.teamB : match?.teamA;
  const bowlingTeam = match?.battingTeam === 'teamB' ? match?.teamA : match?.teamB;

  const isUpcoming = match?.status === 'upcoming';
  const scheduleInfo = isUpcoming ? formatScheduledDateTime(match?.scheduledAt) : null;

  const showOfflineBanner = isOffline || serverUnavailable || cachedInfo.usingCache;
  const displayLastUpdated = cachedInfo.savedAt || lastUpdatedAt;

  const wsBadgeColor = showOfflineBanner
    ? 'text-secondary'
    : wsStatus === 'connected'
      ? 'text-primary'
      : wsStatus === 'reconnecting'
        ? 'text-secondary'
        : 'text-on-surface-variant';
  const wsDotColor = showOfflineBanner
    ? 'bg-secondary animate-pulse'
    : wsStatus === 'connected'
      ? 'bg-primary'
      : wsStatus === 'reconnecting'
        ? 'bg-secondary animate-pulse'
        : 'bg-on-surface-variant';

  return (
    <FanLayout title="Live Match Centre">
      {showOfflineBanner && (
        <div
          role="status"
          className="bg-secondary-container/35 border border-secondary/50 text-on-surface rounded-md px-gutter-md py-2.5 font-body text-body-sm flex flex-wrap items-center justify-between gap-gutter-sm"
        >
          <span>
            <strong className="font-label text-secondary">OFFLINE / SERVER UNAVAILABLE</strong> ·{' '}
            {cachedInfo.usingCache
              ? `Showing cached scorecard${displayLastUpdated
                ? ` (last updated ${formatCacheTimestamp(displayLastUpdated)})`
                : ''
              } — data may be stale.`
              : `Backend connection lost${displayLastUpdated
                ? ` (last updated ${formatCacheTimestamp(displayLastUpdated)})`
                : ''
              } — showing last loaded scorecard (data may be stale). Updates resume automatically when back online.`}
          </span>
          <button
            type="button"
            onClick={() => {
              loadMatchData({ silent: true });
              refreshMatches();
            }}
            className="px-2.5 py-1 rounded-DEFAULT border border-secondary text-secondary font-label text-label-sm hover:opacity-90 shrink-0"
          >
            Retry
          </button>
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="bg-error-container border border-error/40 text-on-error-container rounded-md px-gutter-md py-3 font-body text-body-sm"
        >
          {error}
        </div>
      )}

      {loading && !match && !error ? (
        <div className="bg-surface-container border border-outline-variant rounded-md p-gutter-xl text-center text-on-surface-variant">
          Loading live match centre...
        </div>
      ) : !match ? (
        <div className="bg-surface-container border border-outline-variant rounded-md p-gutter-xl text-center text-on-surface-variant flex flex-col items-center gap-gutter-sm">
          <p className="font-body text-body-md">
            {error ? 'Unable to display this match right now.' : 'Match details are unavailable.'}
          </p>
          <div className="flex items-center gap-gutter-md">
            <button
              type="button"
              onClick={() => loadMatchData({ silent: false })}
              className="px-gutter-md py-1.5 rounded-DEFAULT border border-primary text-primary font-label text-label-md hover:opacity-90"
            >
              Retry
            </button>
            <Link to="/" className="font-label text-label-md text-on-surface-variant hover:text-primary hover:underline">
              Back to Dashboard
            </Link>
          </div>
        </div>
      ) : (
        <>
          {/* Top Scoreboard */}
          <section className="bg-surface-container border border-outline-variant rounded-md p-gutter-lg flex flex-col gap-gutter-lg">
            <div className="flex flex-wrap items-center justify-between gap-gutter-sm">
              <div className="flex flex-wrap items-center gap-gutter-sm">
                <span
                  role="status"
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full font-label text-label-sm whitespace-nowrap shrink-0 ${isUpcoming
                    ? 'bg-secondary-container text-on-secondary-container'
                    : match.status === 'completed'
                      ? 'bg-surface-container-high border border-outline text-on-surface-variant'
                      : 'bg-primary-container text-on-primary-container'
                    }`}
                >
                  <span
                    className={`w-1.5 h-1.5 rounded-full ${isUpcoming
                      ? 'bg-secondary'
                      : match.status === 'completed'
                        ? 'bg-on-surface-variant'
                        : 'bg-primary'
                      }`}
                  />
                  <span>{match.status.toUpperCase()}</span>
                </span>
                <h1 className="font-headline text-headline-md text-on-surface">
                  {match.teamA?.name} vs {match.teamB?.name}
                </h1>
                <span className="font-body text-body-sm text-on-surface-variant">
                  {match.format} · {match.venue}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-gutter-sm">
                {!isUpcoming && (
                  <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-surface-container-high border border-outline font-mono text-mono-sm text-on-surface-variant tabular-nums">
                    {match.target ? (
                      <>
                        Target {match.target} · RRR{' '}
                        <strong className="text-secondary">{match.requiredRunRate || '—'}</strong>
                      </>
                    ) : (
                      <>Seq #{Math.max(match.lastSeq || 0, lastSeq)}</>
                    )}
                  </span>
                )}
                <button
                  type="button"
                  disabled={pushState.busy}
                  aria-pressed={pushState.subscribed}
                  onClick={handleToggleWicketAlerts}
                  className={`px-3 py-1 rounded-full font-label text-label-sm border transition-opacity whitespace-nowrap disabled:opacity-50 ${pushState.subscribed
                    ? 'bg-primary-container border-primary/50 text-on-primary-container'
                    : 'bg-surface-container-high border-outline text-on-surface-variant hover:text-on-surface'
                    }`}
                >
                  {pushState.busy
                    ? 'Updating...'
                    : pushState.subscribed
                      ? 'Wicket Alerts: ON'
                      : 'Wicket Alerts: OFF'}
                </button>
                <Link
                  to="/predictions"
                  className="px-3 py-1 rounded-full bg-secondary-container text-on-secondary-container font-label text-label-sm hover:opacity-90"
                >
                  Predict Over
                </Link>
              </div>
            </div>

            {pushState.message && (
              <p role="status" className="font-body text-body-sm text-on-surface-variant">
                {pushState.message}
              </p>
            )}

            {isUpcoming && scheduleInfo && (
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-gutter-sm bg-secondary-container/25 border border-secondary/40 rounded-DEFAULT px-gutter-md py-gutter-sm">
                <div className="flex flex-wrap items-center gap-gutter-md">
                  <span className="inline-flex items-center gap-2 font-label text-label-md text-on-surface">
                    <IconCalendar className="w-4 h-4 text-secondary shrink-0" />
                    <span>{scheduleInfo.dateText}</span>
                  </span>
                  <span className="hidden sm:inline-block h-4 w-px bg-outline-variant" />
                  <span className="inline-flex items-center gap-2 font-mono text-mono-sm text-secondary tabular-nums">
                    <IconClock className="w-4 h-4 text-secondary shrink-0" />
                    <span>{scheduleInfo.timeText}</span>
                  </span>
                </div>
                <span className="font-body text-body-sm text-on-surface-variant">
                  Scheduled Start Time
                </span>
              </div>
            )}

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-gutter-lg items-center">
              {/* Batting Team */}
              <div className="lg:col-span-5 bg-surface-container-high border border-primary/40 rounded-DEFAULT p-gutter-md flex items-center justify-between gap-gutter-sm">
                <div className="flex items-center gap-gutter-sm min-w-0">
                  <div className="w-12 h-12 sm:w-14 sm:h-14 shrink-0 rounded-full bg-info/15 border border-info/40 flex items-center justify-center font-headline text-title-md sm:text-headline-md text-info">
                    {battingTeam?.shortName}
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-gutter-xs flex-wrap">
                      <p className="font-title text-title-lg text-on-surface truncate">
                        <span className="sm:hidden">{battingTeam?.shortName}</span>
                        <span className="hidden sm:inline">{battingTeam?.name}</span>
                      </p>
                      <span className="px-2 py-0.5 rounded-full bg-primary-container text-on-primary-container font-label text-label-sm">
                        BATTING
                      </span>
                    </div>
                    <p className="font-body text-body-sm text-on-surface-variant mt-0.5">
                      Innings {match.currentInnings}
                      {match.target ? ` · Chasing ${match.target}` : ''}
                    </p>
                  </div>
                </div>
                <div className="text-right shrink-0">
                  <p className="font-display text-display-lg-mobile sm:text-display-lg text-on-surface tabular-nums">
                    {match.score}/{match.wickets}
                  </p>
                  <p className="font-mono text-mono-sm text-primary tabular-nums whitespace-nowrap">
                    {formatOvers(match.legalBalls)} ov · CRR{' '}
                    {calculateRunRate(match.score, match.legalBalls)}
                  </p>
                </div>
              </div>

              {/* Center Match Status */}
              <div className="lg:col-span-2 flex flex-col items-center text-center gap-1.5 px-gutter-sm">
                <span className="font-label text-label-md text-secondary text-balance">
                  {match.resultText
                    ? match.resultText
                    : match.target
                      ? `${battingTeam?.name} need ${Math.max(0, match.target - match.score)} runs`
                      : `${match.maxOvers || 20}-over match`}
                </span>
                <div className="w-full h-2 rounded-full bg-surface-container-high overflow-hidden">
                  <div
                    className="bg-primary h-full transition-all"
                    style={{
                      width: `${Math.min(
                        100,
                        Math.round(((match.legalBalls || 0) / ((match.maxOvers || 20) * 6)) * 100)
                      )}%`,
                    }}
                  />
                </div>
                <div className="w-full flex items-center justify-between font-mono text-mono-sm text-on-surface-variant tabular-nums">
                  <span>{formatOvers(match.legalBalls)} ov</span>
                  <span>{match.maxOvers || 20}.0 ov</span>
                </div>
              </div>

              {/* Bowling Team */}
              <div className="lg:col-span-5 bg-surface-container-high border border-outline rounded-DEFAULT p-gutter-md flex items-center justify-between gap-gutter-sm">
                <div className="flex items-center gap-gutter-sm min-w-0">
                  <div className="w-12 h-12 sm:w-14 sm:h-14 shrink-0 rounded-full bg-warning/15 border border-warning/40 flex items-center justify-center font-headline text-title-md sm:text-headline-md text-warning">
                    {bowlingTeam?.shortName}
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-gutter-xs flex-wrap">
                      <p className="font-title text-title-lg text-on-surface truncate">
                        <span className="sm:hidden">{bowlingTeam?.shortName}</span>
                        <span className="hidden sm:inline">{bowlingTeam?.name}</span>
                      </p>
                      <span className="px-2 py-0.5 rounded-full bg-surface-container border border-outline text-on-surface-variant font-label text-label-sm">
                        BOWLING
                      </span>
                    </div>
                    <p className="font-body text-body-sm text-on-surface-variant mt-0.5">
                      {match.currentInnings === 2
                        ? `1st Innings · ${formatOvers(bowlingTeam?.legalBalls)} ov`
                        : 'Yet to bat'}
                    </p>
                  </div>
                </div>
                <div className="text-right shrink-0">
                  <p className="font-display text-display-lg-mobile sm:text-display-lg text-on-surface-variant tabular-nums">
                    {bowlingTeam?.score}/{bowlingTeam?.wickets}
                  </p>
                  <p className="font-mono text-mono-sm text-on-surface-variant tabular-nums whitespace-nowrap">
                    {formatOvers(bowlingTeam?.legalBalls)} ov
                  </p>
                </div>
              </div>
            </div>
          </section>

          {/* Match Navigation Tabs */}
          {(() => {
            const tabs = [
              { id: 'overview', label: 'Overview' },
              { id: 'scorecard', label: 'Scorecard' },
              { id: 'commentary', label: 'Commentary' },
            ];
            const handleTabKeyDown = (e, idx) => {
              let nextIdx = null;
              if (e.key === 'ArrowRight') nextIdx = (idx + 1) % tabs.length;
              else if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + tabs.length) % tabs.length;
              else if (e.key === 'Home') nextIdx = 0;
              else if (e.key === 'End') nextIdx = tabs.length - 1;
              if (nextIdx !== null) {
                e.preventDefault();
                const nextTab = tabs[nextIdx];
                setActiveTab(nextTab.id);
                const btn = document.getElementById(`match-tab-${nextTab.id}`);
                if (btn) btn.focus();
              }
            };
            return (
              <div
                role="tablist"
                aria-label="Match Sections"
                className="flex items-center gap-gutter-sm border-b border-outline-variant pb-gutter-sm overflow-x-auto"
              >
                {tabs.map((t, idx) => {
                  const selected = activeTab === t.id;
                  return (
                    <button
                      key={t.id}
                      id={`match-tab-${t.id}`}
                      type="button"
                      role="tab"
                      aria-selected={selected}
                      aria-controls={`match-panel-${t.id}`}
                      tabIndex={selected ? 0 : -1}
                      onClick={() => setActiveTab(t.id)}
                      onKeyDown={(e) => handleTabKeyDown(e, idx)}
                      className={`px-4 py-2 rounded-DEFAULT font-label text-label-lg whitespace-nowrap transition-colors duration-state-change focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${selected
                        ? 'bg-primary-container text-on-primary-container'
                        : 'text-on-surface-variant hover:bg-surface-container-high hover:text-on-surface'
                        }`}
                    >
                      {t.label}
                    </button>
                  );
                })}
              </div>
            );
          })()}

          {/* Two-Column Content Layout */}
          <div
            id={`match-panel-${activeTab}`}
            role="tabpanel"
            aria-labelledby={`match-tab-${activeTab}`}
            tabIndex={0}
            className="grid grid-cols-1 lg:grid-cols-12 gap-gutter-lg items-start"
          >
            {/* Left Column: Scorecard & Recent Overs */}
            <div
              className={`${activeTab === 'commentary' ? 'hidden' : activeTab === 'scorecard' ? 'lg:col-span-12' : 'lg:col-span-7'
                } flex flex-col gap-gutter-lg`}
            >
              {/* Batting Table */}
              <section className="bg-surface-container border border-outline-variant rounded-md overflow-hidden">
                <header className="px-gutter-lg py-gutter-md border-b border-outline-variant flex items-center justify-between">
                  <h2 className="font-headline text-headline-md text-on-surface">
                    {battingTeam?.name} Batting
                  </h2>
                  <span className="font-mono text-mono-sm text-primary tabular-nums">
                    {match.score}/{match.wickets} ({formatOvers(match.legalBalls)} ov)
                  </span>
                </header>
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead className="bg-surface-container-high border-b border-outline">
                      <tr>
                        <th className="px-gutter-md py-2.5 font-label text-label-md text-on-surface-variant">Player</th>
                        <th className="px-gutter-md py-2.5 font-label text-label-md text-on-surface-variant text-right">Runs</th>
                        <th className="px-gutter-md py-2.5 font-label text-label-md text-on-surface-variant text-right">Balls</th>
                        <th className="px-gutter-md py-2.5 font-label text-label-md text-on-surface-variant text-right">4s</th>
                        <th className="px-gutter-md py-2.5 font-label text-label-md text-on-surface-variant text-right">6s</th>
                        <th className="px-gutter-md py-2.5 font-label text-label-md text-on-surface-variant text-right">SR</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-outline-variant">
                      {battingStats.length === 0 ? (
                        <tr>
                          <td colSpan={6} className="px-gutter-md py-6 text-center text-on-surface-variant font-body text-body-sm">
                            No batting stats yet. Start the simulator from Admin Control to generate live deliveries.
                          </td>
                        </tr>
                      ) : (
                        battingStats.map((b) => {
                          const isStriker = match.currentPlayers?.striker === b.name && !b.isOut;
                          const sr = b.balls > 0 ? ((b.runs / b.balls) * 100).toFixed(2) : '0.00';
                          return (
                            <tr key={b.name}>
                              <td className="px-gutter-md py-3">
                                <p className={`font-body text-body-md font-medium ${isStriker ? 'text-primary' : b.isOut ? 'text-on-surface-variant' : 'text-on-surface'}`}>
                                  {b.name} {isStriker ? '*' : ''}
                                </p>
                                <p className="font-body text-body-sm text-on-surface-variant">
                                  {b.dismissalText}
                                </p>
                              </td>
                              <td className="px-gutter-md py-3 font-mono text-mono-md text-on-surface text-right tabular-nums">{b.runs}</td>
                              <td className="px-gutter-md py-3 font-mono text-mono-md text-on-surface-variant text-right tabular-nums">{b.balls}</td>
                              <td className="px-gutter-md py-3 font-mono text-mono-md text-on-surface-variant text-right tabular-nums">{b.fours}</td>
                              <td className="px-gutter-md py-3 font-mono text-mono-md text-on-surface-variant text-right tabular-nums">{b.sixes}</td>
                              <td className={`px-gutter-md py-3 font-mono text-mono-md text-right tabular-nums ${isStriker ? 'text-primary' : 'text-on-surface-variant'}`}>{sr}</td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>
              </section>

              {/* Bowling Table */}
              <section className="bg-surface-container border border-outline-variant rounded-md overflow-hidden">
                <header className="px-gutter-lg py-gutter-md border-b border-outline-variant flex items-center justify-between">
                  <h2 className="font-headline text-headline-md text-on-surface">
                    {bowlingTeam?.name} Bowling
                  </h2>
                  <span className="font-mono text-mono-sm text-secondary tabular-nums">
                    {match.currentPlayers?.bowler || '—'}
                  </span>
                </header>
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead className="bg-surface-container-high border-b border-outline">
                      <tr>
                        <th className="px-gutter-md py-2.5 font-label text-label-md text-on-surface-variant">Bowler</th>
                        <th className="px-gutter-md py-2.5 font-label text-label-md text-on-surface-variant text-right">Overs</th>
                        <th className="px-gutter-md py-2.5 font-label text-label-md text-on-surface-variant text-right">Runs</th>
                        <th className="px-gutter-md py-2.5 font-label text-label-md text-on-surface-variant text-right">Wickets</th>
                        <th className="px-gutter-md py-2.5 font-label text-label-md text-on-surface-variant text-right">Econ</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-outline-variant">
                      {bowlingStats.length === 0 ? (
                        <tr>
                          <td colSpan={5} className="px-gutter-md py-6 text-center text-on-surface-variant font-body text-body-sm">
                            No bowling figures yet.
                          </td>
                        </tr>
                      ) : (
                        bowlingStats.map((bw) => {
                          const isCurrent = match.currentPlayers?.bowler === bw.name;
                          return (
                            <tr key={bw.name}>
                              <td className={`px-gutter-md py-3 font-body text-body-md font-medium ${isCurrent ? 'text-primary' : 'text-on-surface'}`}>
                                {bw.name} {isCurrent ? '*' : ''}
                              </td>
                              <td className="px-gutter-md py-3 font-mono text-mono-md text-on-surface text-right tabular-nums">{formatOvers(bw.legalBalls)}</td>
                              <td className="px-gutter-md py-3 font-mono text-mono-md text-on-surface-variant text-right tabular-nums">{bw.runsConceded}</td>
                              <td className="px-gutter-md py-3 font-mono text-mono-md text-primary text-right tabular-nums">{bw.wickets}</td>
                              <td className="px-gutter-md py-3 font-mono text-mono-md text-on-surface text-right tabular-nums">{calculateRunRate(bw.runsConceded, bw.legalBalls)}</td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>
              </section>

              {/* Recent Overs */}
              <section className="bg-surface-container border border-outline-variant rounded-md p-gutter-lg flex flex-col gap-gutter-md">
                <div className="flex flex-wrap items-center justify-between gap-gutter-sm">
                  <h2 className="font-headline text-headline-md text-on-surface">Recent Overs</h2>
                  <div className="flex flex-wrap items-center gap-gutter-sm font-label text-label-sm text-on-surface-variant">
                    <span className="inline-flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-full bg-primary" />4s</span>
                    <span className="inline-flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-full bg-secondary" />6s</span>
                    <span className="inline-flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-full bg-error" />Wicket</span>
                    <span className="inline-flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-full bg-info" />Extra</span>
                  </div>
                </div>

                {recentOvers.length === 0 ? (
                  <p className="font-body text-body-sm text-on-surface-variant">
                    No deliveries recorded yet. Waiting for live ball events...
                  </p>
                ) : (
                  <div className="flex flex-col gap-gutter-sm">
                    {recentOvers.map((ov) => (
                      <div
                        key={`${ov.innings}-${ov.over}`}
                        className="bg-surface-container-high rounded-DEFAULT p-gutter-md flex flex-wrap items-center justify-between gap-gutter-md"
                      >
                        <div className="flex items-center gap-gutter-sm">
                          <span className="font-mono text-mono-md text-primary tabular-nums">
                            INN {ov.innings} · OV {ov.overNumber}
                          </span>
                          <span className="font-body text-body-sm text-on-surface-variant">
                            {ov.bowler} · {ov.runs} run{ov.runs !== 1 ? 's' : ''}
                            {ov.wickets > 0 ? `, ${ov.wickets} W` : ''}
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          {ov.balls.map((b) => (
                            <span
                              key={b.seq}
                              title={`Seq #${b.seq}: ${b.description}`}
                              className={`min-w-[32px] h-8 px-1.5 rounded-full font-mono text-mono-sm flex items-center justify-center tabular-nums ${getBallBadgeClass(b)}`}
                            >
                              {b.displayLabel}
                            </span>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            </div>

            {/* Right Column: Over Progress, Live Commentary & Stats */}
            <aside
              className={`${activeTab === 'scorecard' ? 'hidden' : activeTab === 'commentary' ? 'lg:col-span-12' : 'lg:col-span-5'
                } flex flex-col gap-gutter-lg`}
            >
              {/* Over Progress + WS Live Feed Status */}
              <section className="bg-surface-container border border-outline-variant rounded-md p-gutter-lg flex flex-col gap-gutter-sm">
                <div className="flex items-center justify-between gap-gutter-sm">
                  <span className="font-label text-label-md text-on-surface">
                    Over {currentOverIndex + 1} Progress
                  </span>
                  <span className={`inline-flex items-center gap-1.5 font-label text-label-sm ${wsBadgeColor}`}>
                    <span className={`w-2 h-2 rounded-full ${wsDotColor}`} />
                    <span>
                      {showOfflineBanner
                        ? 'Server Unavailable'
                        : wsStatus === 'connected'
                          ? 'Live Feed Connected'
                          : wsStatus === 'reconnecting'
                            ? 'Reconnecting...'
                            : wsStatus === 'connecting'
                              ? 'Connecting...'
                              : 'Disconnected'}
                    </span>
                  </span>
                </div>
                <div className="w-full h-2 rounded-full bg-surface-container-high overflow-hidden">
                  <div
                    className="bg-primary h-full rounded-full transition-all"
                    style={{ width: `${Math.round((currentOverProgress / 6) * 100)}%` }}
                  />
                </div>
                <div className="flex items-center justify-between font-mono text-mono-sm text-on-surface-variant tabular-nums">
                  <span>{currentOverProgress} of 6 legal balls</span>
                  <span>{currentOverRuns} runs this over</span>
                </div>
              </section>

              {/* Live Commentary Panel */}
              <section className="bg-surface-container border border-outline-variant rounded-md p-gutter-lg flex flex-col gap-gutter-md">
                <div className="flex items-center justify-between gap-gutter-sm">
                  <h2 className="font-headline text-headline-md text-on-surface">Live Commentary</h2>
                  <span className="px-2.5 py-0.5 rounded-full bg-secondary-container text-on-secondary-container font-label text-label-sm whitespace-nowrap shrink-0">
                    AI Commentary
                  </span>
                </div>

                {reversedBalls.length === 0 ? (
                  <p className="font-body text-body-sm text-on-surface-variant py-gutter-md">
                    Ball-by-ball commentary will stream here automatically as deliveries arrive.
                  </p>
                ) : (
                  <div className="flex flex-col divide-y divide-outline-variant max-h-[540px] overflow-y-auto pr-1">
                    {reversedBalls.map((ball) => {
                      const aiLine = commentaries[ball.seq];
                      return (
                        <article key={ball.seq} className="py-3 flex items-start gap-gutter-md">
                          <span className="font-mono text-mono-sm text-on-surface-variant tabular-nums pt-1 shrink-0">
                            {ball.overText}
                          </span>
                          <span
                            className={`min-w-[28px] h-7 px-1 shrink-0 rounded-full font-mono text-mono-sm flex items-center justify-center tabular-nums ${getBallBadgeClass(ball)}`}
                          >
                            {ball.displayLabel}
                          </span>
                          <div className="flex flex-col gap-1 min-w-0">
                            <div className="flex items-center gap-gutter-xs flex-wrap">
                              <span className="font-mono text-label-sm text-on-surface-variant tabular-nums">
                                #{ball.seq}
                              </span>
                              {aiLine && (
                                <span className="px-2 py-0.5 rounded-full bg-secondary-container text-on-secondary-container font-label text-label-sm">
                                  {aiLine.source === 'gemini' ? 'Gemini AI' : 'Match Feed'}
                                </span>
                              )}
                            </div>
                            <p className="font-body text-body-md text-on-surface">
                              {aiLine ? aiLine.text : ball.description}
                            </p>
                          </div>
                        </article>
                      );
                    })}
                  </div>
                )}
              </section>

              {/* Match Statistics Card */}
              <section className="bg-surface-container border border-outline-variant rounded-md p-gutter-lg flex flex-col gap-gutter-md">
                <h2 className="font-headline text-headline-md text-on-surface">Match Statistics</h2>
                <div className="grid grid-cols-2 gap-gutter-sm">
                  <div className="bg-surface-container-high rounded-DEFAULT p-gutter-md">
                    <span className="font-label text-label-sm text-on-surface-variant">LEGAL BALLS</span>
                    <p className="font-mono text-mono-md text-on-surface tabular-nums mt-1">
                      {match.legalBalls}
                    </p>
                  </div>
                  <div className="bg-surface-container-high rounded-DEFAULT p-gutter-md">
                    <span className="font-label text-label-sm text-on-surface-variant">BOUNDARIES</span>
                    <p className="font-mono text-mono-md text-primary tabular-nums mt-1">
                      {foursCount} × 4s · {sixesCount} × 6s
                    </p>
                  </div>
                  <div className="bg-surface-container-high rounded-DEFAULT p-gutter-md">
                    <span className="font-label text-label-sm text-on-surface-variant">EXTRAS</span>
                    <p className="font-mono text-mono-md text-on-surface tabular-nums mt-1">
                      {extrasTotal.total} ({extrasTotal.wide} wd, {extrasTotal.noBall} nb, {extrasTotal.legBye} lb, {extrasTotal.bye} b)
                    </p>
                  </div>
                  <div className="bg-surface-container-high rounded-DEFAULT p-gutter-md">
                    <span className="font-label text-label-sm text-on-surface-variant">LAST WICKET</span>
                    <p className="font-mono text-mono-md text-secondary tabular-nums mt-1">
                      {match.fallOfWickets && match.fallOfWickets.length > 0
                        ? `${match.fallOfWickets[match.fallOfWickets.length - 1].score}/${match.fallOfWickets[match.fallOfWickets.length - 1].wicketNumber} (${match.fallOfWickets[match.fallOfWickets.length - 1].overs})`
                        : 'None'}
                    </p>
                  </div>
                </div>
              </section>
            </aside>
          </div>
        </>
      )}
    </FanLayout>
  );
}
