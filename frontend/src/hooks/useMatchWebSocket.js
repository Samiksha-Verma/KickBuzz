import { useEffect, useRef, useState, useCallback } from 'react';
import { getWebSocketUrl } from '../services/api';

/**
 * Reliable WebSocket hook for `/ws?matchId=<id>&since=<seq>`.
 *  - Tracks highest applied sequence number (`lastSeqRef`).
 *  - Deduplicates strictly by `seq`.
 *  - Automatically reconnects on drop with backoff, requesting replay from `since=lastSeq`.
 *  - Cleans up sockets and timers on unmount.
 */
export function useMatchWebSocket(matchId, { onBall, onCommentary, onChat, onMatchState, onLeaderboardUpdated, onSummaryReady, initialSince = 0, enabled = true } = {}) {
  const [status, setStatus] = useState('connecting'); // connecting | connected | reconnecting | disconnected
  const [lastSeq, setLastSeq] = useState(0);

  const lastSeqRef = useRef(0);
  const seenSeqsRef = useRef(new Set());
  const wsRef = useRef(null);
  const retryTimerRef = useRef(null);
  const retryCountRef = useRef(0);
  const mountedRef = useRef(true);

  const callbacksRef = useRef({ onBall, onCommentary, onChat, onMatchState, onLeaderboardUpdated, onSummaryReady });
  useEffect(() => {
    callbacksRef.current = { onBall, onCommentary, onChat, onMatchState, onLeaderboardUpdated, onSummaryReady };
  }, [onBall, onCommentary, onChat, onMatchState, onLeaderboardUpdated, onSummaryReady]);

  // Reset cursor when matchId changes
  useEffect(() => {
    lastSeqRef.current = 0;
    seenSeqsRef.current = new Set();
    setLastSeq(0);
  }, [matchId]);

  const registerSeq = useCallback((seq) => {
    if (typeof seq === 'number' && seq > lastSeqRef.current) {
      lastSeqRef.current = seq;
      setLastSeq(seq);
    }
    if (typeof seq === 'number') {
      seenSeqsRef.current.add(seq);
    }
  }, []);

  const registerSeqs = useCallback((seqs) => {
    if (!Array.isArray(seqs) || seqs.length === 0) return;
    let maxSeq = lastSeqRef.current;
    for (const seq of seqs) {
      if (typeof seq === 'number') {
        seenSeqsRef.current.add(seq);
        if (seq > maxSeq) maxSeq = seq;
      }
    }
    if (maxSeq > lastSeqRef.current) {
      lastSeqRef.current = maxSeq;
      setLastSeq(maxSeq);
    }
  }, []);

  useEffect(() => {
    if (!enabled || !matchId) return undefined;
    mountedRef.current = true;

    function connect(isRetry = false) {
      if (!mountedRef.current) return;
      if (wsRef.current && wsRef.current.readyState <= 1) {
        wsRef.current.close();
      }

      // Ensure fresh connects respect the active-cycle boundary (`initialSince`)
      // instead of requesting `since=0` and replaying thousands of historical cycle balls.
      if (!isRetry && typeof initialSince === 'number' && initialSince > lastSeqRef.current) {
        lastSeqRef.current = initialSince;
        setLastSeq(initialSince);
      }

      setStatus(isRetry ? 'reconnecting' : 'connecting');
      const url = getWebSocketUrl(matchId, lastSeqRef.current);
      const ws = new WebSocket(url);
      wsRef.current = ws;

      ws.onopen = () => {
        if (!mountedRef.current) return;
        retryCountRef.current = 0;
        setStatus('connected');
      };

      ws.onmessage = (event) => {
        if (!mountedRef.current) return;
        let payload;
        try {
          payload = JSON.parse(event.data);
        } catch {
          return;
        }

        if (payload.type === 'connected' && payload.cursorReset) {
          // Server reported stale cursor (e.g., manual reset of an ordinary match)
          lastSeqRef.current = typeof payload.highWaterSeq === 'number' ? payload.highWaterSeq : 0;
          seenSeqsRef.current = new Set();
          setLastSeq(lastSeqRef.current);
          return;
        }

        if (payload.type === 'ball') {
          if (typeof payload.seq === 'number') {
            if (seenSeqsRef.current.has(payload.seq)) {
              return; // strict deduplication
            }
            seenSeqsRef.current.add(payload.seq);
            if (payload.seq > lastSeqRef.current) {
              lastSeqRef.current = payload.seq;
              setLastSeq(payload.seq);
            }
          }
          callbacksRef.current.onBall?.(payload);
        } else if (payload.type === 'commentary') {
          callbacksRef.current.onCommentary?.(payload);
        } else if (payload.type === 'chat') {
          callbacksRef.current.onChat?.(payload.message);
        } else if (payload.type === 'match_state') {
          if (payload.match?.lastSeq === 0 && lastSeqRef.current > 0) {
            // Handle match reset cleanly
            lastSeqRef.current = 0;
            seenSeqsRef.current = new Set();
            setLastSeq(0);
          }
          callbacksRef.current.onMatchState?.(payload.match);
        } else if (payload.type === 'leaderboard_updated') {
          callbacksRef.current.onLeaderboardUpdated?.(payload);
        } else if (payload.type === 'summary_ready') {
          callbacksRef.current.onSummaryReady?.(payload);
        }
      };

      ws.onclose = () => {
        if (!mountedRef.current) return;
        setStatus('reconnecting');
        const delay = Math.min(8000, 1000 * Math.pow(1.5, retryCountRef.current));
        retryCountRef.current += 1;
        retryTimerRef.current = setTimeout(() => connect(true), delay);
      };

      ws.onerror = () => {
        // onclose will handle reconnect
      };
    }

    connect(false);

    return () => {
      mountedRef.current = false;
      if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
      if (wsRef.current) {
        wsRef.current.onclose = null;
        wsRef.current.close();
      }
      setStatus('disconnected');
    };
  }, [matchId, enabled, initialSince]);

  return { wsStatus: status, lastSeq, registerSeq, registerSeqs };
}
