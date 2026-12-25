import React, { useEffect, useState, useCallback, useRef } from 'react';
import { useSearchParams, Link } from 'react-router-dom';
import { AdminLayout } from '../layouts/AdminLayout';
import { fetchMatches } from '../services/matchService';
import { fetchSimulatorStatus, controlSimulator } from '../services/adminService';
import { formatOvers, formatTimeWithSeconds, getBallBadgeClass } from '../utils/cricket';
import {
  IconLock,
  IconWarning,
  IconPlay,
  IconStop,
  IconPause,
} from '../components/common/Icons';
import { useAccessibleModal } from '../hooks/useAccessibleModal';

export default function SimulatorControl() {
  const [searchParams, setSearchParams] = useSearchParams();
  const paramMatchId = searchParams.get('matchId');

  const [matches, setMatches] = useState([]);
  const [status, setStatus] = useState(null);
  const [autoReset, setAutoReset] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const actionInFlightRef = useRef(false);
  const activeReqIdRef = useRef(0);
  const [error, setError] = useState('');
  const [feedback, setFeedback] = useState('');
  const [confirmStopOpen, setConfirmStopOpen] = useState(false);
  const stopModalRef = useAccessibleModal(
    confirmStopOpen,
    useCallback(() => setConfirmStopOpen(false), []),
    { disableEscape: busy }
  );

  // Only allow simulator control for non-completed matches (live & upcoming)
  const simulatableMatches = matches.filter((m) => m.status !== 'completed');
  const matchId =
    paramMatchId ||
    simulatableMatches.find((m) => m.status === 'live')?.id ||
    simulatableMatches[0]?.id ||
    '';

  const loadMatches = useCallback(async () => {
    try {
      const list = await fetchMatches();
      setMatches(list);
    } catch {
      // ignore quietly
    }
  }, []);

  const loadStatus = useCallback(async () => {
    const reqId = ++activeReqIdRef.current;
    if (!matchId) {
      setStatus(null);
      setLoading(false);
      return;
    }
    try {
      const data = await fetchSimulatorStatus(matchId);
      // Ignore stale responses from a previously selected match
      if (reqId !== activeReqIdRef.current) return;
      if (data?.match && data.match.id !== matchId) return;
      setStatus(data);
      if (data?.match) {
        setAutoReset(Boolean(data.match.autoResetOnComplete));
      }
      setError('');
    } catch (err) {
      if (reqId !== activeReqIdRef.current) return;
      setError(err.message || 'Failed to load simulator status.');
    } finally {
      if (reqId === activeReqIdRef.current) {
        setLoading(false);
      }
    }
  }, [matchId]);

  useEffect(() => {
    // Clear stale previous-match controls immediately when switching matches
    setStatus((prev) => (prev?.match?.id === matchId ? prev : null));
    setLoading(true);
    loadMatches();
    loadStatus();
    const t = setInterval(() => {
      loadMatches();
      loadStatus();
    }, 2500);
    return () => {
      activeReqIdRef.current += 1;
      clearInterval(t);
    };
  }, [matchId, loadMatches, loadStatus]);

  const handleMatchSelect = (newId) => {
    if (newId === matchId) return;
    setFeedback('');
    setError('');
    setStatus(null);
    setLoading(true);
    setSearchParams({ matchId: newId });
  };

  const runAction = async (action, overrides = {}) => {
    if (actionInFlightRef.current || !matchId) return;
    actionInFlightRef.current = true;
    setError('');
    setFeedback('');
    setBusy(true);
    try {
      const res = await controlSimulator(matchId, action, {
        autoResetOnComplete: autoReset,
        ...overrides,
      });
      setFeedback(res.message || `Simulator ${action} completed.`);
      await Promise.all([loadMatches(), loadStatus()]);
    } catch (err) {
      setError(err.message || `Failed to ${action} simulator.`);
    } finally {
      actionInFlightRef.current = false;
      setBusy(false);
    }
  };

  const match = status?.match?.id === matchId ? status.match : null;
  const isDemo = match?.id === 'demo';
  const isRunning = match ? Boolean(status?.isRunning) : false;
  const recentEvents = match ? status?.recentEvents || [] : [];

  return (
    <AdminLayout title="Simulator Control">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-gutter-md">
        <div>
          <h1 className="font-headline text-headline-lg text-on-surface">Simulator Control</h1>
          <p className="font-body text-body-md text-on-surface-variant">
            Control any match simulator independently (live, upcoming, or completed).
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-gutter-sm">
          <select
            aria-label="Select match to simulate"
            value={matchId}
            onChange={(e) => handleMatchSelect(e.target.value)}
            className="px-3 py-2 rounded-DEFAULT bg-surface-container border border-outline text-on-surface font-label text-label-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus:border-primary"
          >
            {simulatableMatches.length === 0 ? (
              <option value="">No active/upcoming matches</option>
            ) : (
              simulatableMatches.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.teamA?.shortName} vs {m.teamB?.shortName} ({m.id}) ·{' '}
                  {m.isSimulatorRunning ? 'RUNNING' : m.status.toUpperCase()}
                </option>
              ))
            )}
          </select>
          <div className="inline-flex items-center gap-2 px-3 py-2 rounded-DEFAULT bg-surface-container border border-outline-variant">
            <IconLock className="w-4 h-4 text-secondary shrink-0" />
            <span className="font-label text-label-sm text-on-surface-variant">
              SINGLE-LOOP LOCK
            </span>
          </div>
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="bg-error-container border border-error/40 text-on-error-container rounded-md px-gutter-md py-3 font-body text-body-sm"
        >
          {error}
        </div>
      )}
      {feedback && (
        <div
          role="status"
          className="bg-primary-container border border-primary/40 text-on-primary-container rounded-md px-gutter-md py-3 font-body text-body-sm"
        >
          {feedback}
        </div>
      )}

      {isRunning && (
        <div
          role="alert"
          className="bg-secondary-container/40 border border-secondary/50 rounded-md px-gutter-md py-3 flex items-start sm:items-center justify-between gap-gutter-md"
        >
          <div className="flex items-start sm:items-center gap-gutter-sm">
            <IconWarning className="w-5 h-5 text-secondary shrink-0 mt-0.5 sm:mt-0" />
            <p className="font-body text-body-md text-on-surface">
              <span className="font-label text-secondary">Simulator Running:</span> Automated loop
              is active on Match ID <span className="font-mono text-mono-sm">{matchId}</span>.
            </p>
          </div>
          <span className="px-2.5 py-1 rounded-full bg-primary-container text-on-primary-container font-label text-label-sm whitespace-nowrap shrink-0">
            ACTIVE LOCK
          </span>
        </div>
      )}

      {/* Status Card + Control Panel */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-gutter-lg">
        <section
          className={`lg:col-span-2 bg-surface-container rounded-md p-gutter-lg flex flex-col gap-gutter-lg border ${isRunning ? 'border-primary/40' : 'border-outline-variant'
            }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-gutter-md pb-gutter-md border-b border-outline-variant">
            <div className="flex items-center gap-gutter-md">
              <div
                className={`w-10 h-10 rounded-DEFAULT flex items-center justify-center border ${isRunning
                  ? 'bg-primary-container border-primary/40 text-primary'
                  : 'bg-surface-container-high border-outline text-on-surface-variant'
                  }`}
              >
                <IconPlay className="w-5 h-5" />
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <span className="font-label text-label-sm text-on-surface-variant">MATCH ID</span>
                  <span className="px-2 py-0.5 rounded-DEFAULT bg-surface-container-high border border-outline font-mono text-mono-sm text-on-surface">
                    {matchId}
                  </span>
                </div>
                <h2 className="font-title text-title-lg text-on-surface mt-0.5">
                  {match ? `${match.teamA?.name} vs ${match.teamB?.name}` : 'Loading...'}
                </h2>
              </div>
            </div>

            <div className="flex items-center gap-gutter-sm">
              <Link
                to={`/matches/${encodeURIComponent(matchId)}`}
                className="px-3 py-1.5 rounded-DEFAULT bg-surface-container-high border border-outline text-on-surface font-label text-label-sm hover:border-primary"
              >
                Open Match →
              </Link>
              <div
                className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-full font-label text-label-md whitespace-nowrap ${isRunning
                  ? 'bg-primary-container text-on-primary-container'
                  : match?.status === 'completed'
                    ? 'bg-secondary-container text-on-secondary-container'
                    : 'bg-error-container text-on-error-container'
                  }`}
              >
                <span
                  className={`w-2 h-2 rounded-full ${isRunning ? 'bg-primary' : match?.status === 'completed' ? 'bg-secondary' : 'bg-error'
                    }`}
                />
                <span>
                  {isRunning
                    ? 'Running'
                    : match?.status === 'completed'
                      ? 'Completed'
                      : match?.simulatorStatus === 'paused'
                        ? 'Paused'
                        : 'Stopped'}
                </span>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 gap-gutter-md">
            <div className="bg-surface-container-low border border-outline-variant rounded-DEFAULT p-gutter-md flex flex-col gap-1">
              <span className="font-label text-label-sm text-on-surface-variant">CURRENT INNINGS</span>
              <span className="font-title text-title-md text-on-surface">
                {match ? `Innings ${match.currentInnings}` : '—'}
              </span>
              <span className="font-body text-body-sm text-primary">
                {match
                  ? `${match.battingTeam === 'teamB' ? match.teamB?.name : match.teamA?.name} batting`
                  : '—'}
              </span>
            </div>

            <div className="bg-surface-container-low border border-outline-variant rounded-DEFAULT p-gutter-md flex flex-col gap-1">
              <span className="font-label text-label-sm text-on-surface-variant">CURRENT OVER</span>
              <span className="font-mono text-mono-lg text-on-surface tabular-nums">
                {match ? formatOvers(match.legalBalls) : '0.0'}
              </span>
              <span className="font-body text-body-sm text-on-surface-variant">
                {match ? `${match.score}/${match.wickets}` : '0/0'}
              </span>
            </div>

            <div className="bg-surface-container-low border border-outline-variant rounded-DEFAULT p-gutter-md flex flex-col gap-1">
              <span className="font-label text-label-sm text-on-surface-variant">LATEST SEQUENCE</span>
              <span className="font-mono text-mono-lg text-secondary tabular-nums">
                #{match?.lastSeq ?? 0}
              </span>
              <span className="font-body text-body-sm text-on-surface-variant">
                Monotonic ball seq
              </span>
            </div>

            <div className="bg-surface-container-low border border-outline-variant rounded-DEFAULT p-gutter-md flex flex-col gap-1 col-span-2">
              <span className="font-label text-label-sm text-on-surface-variant">
                {match?.status === 'upcoming' ? 'SCHEDULED AUTO-START' : 'LAST BALL GENERATED'}
              </span>
              <span className="font-mono text-mono-md text-on-surface tabular-nums">
                {match?.status === 'upcoming' && match?.scheduledAt
                  ? new Date(match.scheduledAt).toLocaleString()
                  : match?.lastBallAt
                    ? formatTimeWithSeconds(match.lastBallAt)
                    : 'Not started'}
              </span>
              {match?.resultText && (
                <span className="font-body text-body-sm text-on-surface-variant">
                  {match.resultText}
                </span>
              )}
            </div>

            <div className="bg-surface-container-low border border-outline-variant rounded-DEFAULT p-gutter-md flex flex-col gap-1 col-span-2 sm:col-span-1">
              <span className="font-label text-label-sm text-on-surface-variant">WS CLIENTS</span>
              <span className="font-mono text-mono-lg text-primary tabular-nums">
                {status?.wsClientCount ?? 0}
              </span>
              <span className="font-body text-body-sm text-on-surface-variant">Subscribed</span>
            </div>
          </div>
        </section>

        {/* Control Panel */}
        <section className="bg-surface-container border border-outline-variant rounded-md p-gutter-lg flex flex-col justify-between gap-gutter-md">
          <div className="flex flex-col gap-gutter-xs">
            <h2 className="font-title text-title-lg text-on-surface">Control Panel</h2>
          </div>

          {loading && !match && matchId ? (
            <div className="bg-surface-container-low border border-outline rounded-DEFAULT p-gutter-md flex items-center justify-center py-8">
              <span className="font-body text-body-sm text-on-surface-variant">
                Loading match controls...
              </span>
            </div>
          ) : !match || match.status === 'completed' ? (
            <div className="bg-surface-container-low border border-outline rounded-DEFAULT p-gutter-md flex flex-col gap-gutter-sm">
              <p className="font-title text-title-md text-secondary">
                {match?.status === 'completed'
                  ? 'Match Completed'
                  : 'No Active Match Selected'}
              </p>
              <p className="font-body text-body-sm text-on-surface-variant">
                {match?.status === 'completed'
                  ? 'Completed matches cannot be restarted in the simulator.'
                  : 'Create a new upcoming or live match in Match Management to simulate it.'}
              </p>
              {match?.status === 'completed' ? (
                <Link
                  to={`/summary?matchId=${encodeURIComponent(match.id)}`}
                  className="w-full text-center px-gutter-md py-2 rounded-DEFAULT bg-primary-container text-on-primary-container font-label text-label-md hover:opacity-90"
                >
                  View Match Summary
                </Link>
              ) : (
                <Link
                  to="/admin/matches"
                  className="w-full text-center px-gutter-md py-2 rounded-DEFAULT bg-primary text-on-primary font-label text-label-md hover:opacity-90"
                >
                  Go to Match Management
                </Link>
              )}
            </div>
          ) : isDemo ? (
            <div className="bg-surface-container-low border border-primary/40 rounded-DEFAULT p-gutter-md flex flex-col gap-gutter-sm">
              <div className="flex items-center justify-between gap-2">
                <p className="font-title text-title-md text-primary">Always-Live Demo</p>
                <span className="px-2 py-0.5 rounded-full bg-primary-container text-on-primary-container font-label text-label-sm">
                  CYCLE #{match.currentCycle || 1}
                </span>
              </div>
              <p className="font-body text-body-sm text-on-surface-variant">
                The mandatory demo match runs continuously and automatically starts a new cycle after completion. Pause, Stop, and Delete are disabled for this match.
              </p>
              <Link
                to="/matches/demo"
                className="w-full text-center px-gutter-md py-2 rounded-DEFAULT bg-primary-container text-on-primary-container font-label text-label-md hover:opacity-90"
              >
                Watch Live Demo →
              </Link>
            </div>
          ) : (
            <>
              <div className="flex flex-col gap-gutter-xs">
                <label className="inline-flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={autoReset}
                    onChange={(e) => setAutoReset(e.target.checked)}
                    className="rounded-sm bg-surface-container-high border-outline text-primary focus:ring-primary"
                  />
                  <span className="font-body text-body-sm text-on-surface">
                    Auto-reset &amp; restart live match after completion
                  </span>
                </label>
              </div>

              <div className="flex flex-col gap-gutter-sm">
                <button
                  type="button"
                  disabled={isRunning || busy}
                  onClick={() => runAction('start')}
                  className="w-full inline-flex items-center justify-center gap-gutter-sm px-gutter-lg py-3 rounded-DEFAULT bg-primary text-on-primary font-label text-label-lg hover:opacity-90 disabled:opacity-45 disabled:cursor-not-allowed"
                >
                  <IconPlay className="w-4 h-4" />
                  <span>Start Simulation</span>
                </button>

                <button
                  type="button"
                  disabled={!isRunning || busy}
                  onClick={() => runAction('pause')}
                  className="w-full inline-flex items-center justify-center gap-gutter-sm px-gutter-lg py-2.5 rounded-DEFAULT bg-secondary text-on-secondary font-label text-label-lg hover:opacity-90 disabled:opacity-45 disabled:cursor-not-allowed"
                >
                  <IconPause className="w-4 h-4" />
                  <span>Pause Simulation</span>
                </button>

                <button
                  type="button"
                  disabled={!isRunning || busy}
                  onClick={() => setConfirmStopOpen(true)}
                  className="w-full inline-flex items-center justify-center gap-gutter-sm px-gutter-lg py-2.5 rounded-DEFAULT bg-error text-on-error font-label text-label-lg hover:opacity-90 disabled:opacity-45 disabled:cursor-not-allowed"
                >
                  <IconStop className="w-4 h-4" />
                  <span>Stop Simulation</span>
                </button>

                <button
                  type="button"
                  disabled={busy}
                  onClick={() => runAction('reset')}
                  className="w-full inline-flex items-center justify-center gap-gutter-sm px-gutter-lg py-2 rounded-DEFAULT bg-surface-container-high border border-outline text-on-surface-variant hover:text-on-surface font-label text-label-md"
                >
                  <span>Reset Match to 0/0</span>
                </button>
              </div>
            </>
          )}
        </section>
      </div>

      {/* Monitoring Strip */}
      <section className="grid grid-cols-2 md:grid-cols-4 gap-gutter-md">
        <div className="bg-surface-container border border-outline-variant rounded-md p-gutter-md">
          <span className="font-label text-label-sm text-on-surface-variant">EVENTS GENERATED</span>
          <p className="font-mono text-mono-lg text-on-surface tabular-nums mt-1">
            {match?.lastSeq ?? 0}
          </p>
        </div>
        <div className="bg-surface-container border border-outline-variant rounded-md p-gutter-md">
          <span className="font-label text-label-sm text-on-surface-variant">COMMENTARIES</span>
          <p className="font-mono text-mono-lg text-primary tabular-nums mt-1">
            {status?.commentaryCount ?? 0}
          </p>
        </div>
        <div className="bg-surface-container border border-outline-variant rounded-md p-gutter-md">
          <span className="font-label text-label-sm text-on-surface-variant">AI SERVICE</span>
          <p className="font-title text-title-md text-primary mt-1">
            {status?.aiConfigured ? 'Gemini Ready' : 'Factual Fallback'}
          </p>
        </div>
        <div className="bg-surface-container border border-outline-variant rounded-md p-gutter-md">
          <span className="font-label text-label-sm text-on-surface-variant">SIMULATOR HEALTH</span>
          <p className="font-title text-title-md text-primary mt-1">Healthy</p>
        </div>
      </section>

      {/* Live Event Monitor */}
      <section className="bg-surface-container border border-outline-variant rounded-md overflow-hidden">
        <div className="px-gutter-lg py-gutter-md border-b border-outline-variant flex items-center justify-between">
          <div>
            <h2 className="font-title text-title-lg text-on-surface">Live Event Monitor</h2>
            <p className="font-body text-body-sm text-on-surface-variant">
              Latest persisted ball events for Match ID <span className="font-mono">{matchId}</span>.
            </p>
          </div>
          <span className="px-2.5 py-1 rounded-full bg-surface-container-high border border-outline font-mono text-mono-sm text-on-surface-variant tabular-nums">
            Latest {recentEvents.length}
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-outline-variant bg-surface-container-low">
                <th className="px-gutter-lg py-3 font-label text-label-sm text-on-surface-variant">Seq #</th>
                <th className="px-gutter-md py-3 font-label text-label-sm text-on-surface-variant">Over / Delivery</th>
                <th className="px-gutter-md py-3 font-label text-label-sm text-on-surface-variant">Outcome</th>
                <th className="px-gutter-md py-3 font-label text-label-sm text-on-surface-variant">Score After</th>
                <th className="px-gutter-lg py-3 font-label text-label-sm text-on-surface-variant text-right">Timestamp</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-outline-variant">
              {loading || recentEvents.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-gutter-lg py-6 text-center text-on-surface-variant font-body text-body-sm">
                    No ball events yet. Click Start Simulation to begin generating live deliveries.
                  </td>
                </tr>
              ) : (
                recentEvents.map((ev) => (
                  <tr key={ev.seq}>
                    <td className="px-gutter-lg py-3.5 font-mono text-mono-sm text-secondary tabular-nums">
                      #{ev.seq}
                    </td>
                    <td className="px-gutter-md py-3.5 font-body text-body-md text-on-surface">
                      {ev.overText} · {ev.bowler} to {ev.batsman}
                    </td>
                    <td className="px-gutter-md py-3.5">
                      <span
                        className={`inline-flex items-center justify-center min-w-[32px] px-2 py-0.5 rounded-DEFAULT font-mono text-mono-sm tabular-nums ${getBallBadgeClass(ev)}`}
                      >
                        {ev.displayLabel}
                      </span>
                    </td>
                    <td className="px-gutter-md py-3.5 font-mono text-mono-sm text-on-surface tabular-nums">
                      {ev.scoreAfter}/{ev.wicketsAfter}
                    </td>
                    <td className="px-gutter-lg py-3.5 font-mono text-mono-sm text-on-surface-variant tabular-nums text-right">
                      {formatTimeWithSeconds(ev.createdAt)}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Stop Confirmation Modal */}
      {confirmStopOpen && (
        <div
          role="alertdialog"
          aria-modal="true"
          aria-labelledby="stop-sim-modal-title"
          className="fixed inset-0 z-50 bg-surface/80 flex items-center justify-center p-gutter-md"
        >
          <div
            ref={stopModalRef}
            tabIndex={-1}
            className="w-full max-w-md bg-surface-container border border-outline rounded-md p-gutter-lg flex flex-col gap-gutter-md shadow-xl"
          >
            <div className="flex items-start gap-gutter-sm">
              <div className="w-9 h-9 rounded-DEFAULT bg-error-container text-on-error-container flex items-center justify-center shrink-0">
                <IconWarning className="w-5 h-5" />
              </div>
              <div>
                <h2 id="stop-sim-modal-title" className="font-title text-title-lg text-on-surface">
                  Stop Automated Simulator?
                </h2>
                <p className="font-body text-body-sm text-on-surface-variant mt-1">
                  Stopping the <span className="font-mono">{matchId}</span> loop halts live ball
                  generation for {status?.wsClientCount ?? 0} connected WebSocket client(s).
                </p>
              </div>
            </div>
            <div className="pt-gutter-sm border-t border-outline-variant flex items-center justify-end gap-gutter-sm">
              <button
                type="button"
                onClick={() => setConfirmStopOpen(false)}
                className="px-gutter-md py-2 rounded-DEFAULT bg-surface-container-high border border-outline text-on-surface font-label text-label-md"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={async () => {
                  if (actionInFlightRef.current) return;
                  setConfirmStopOpen(false);
                  await runAction('stop');
                }}
                className="px-gutter-md py-2 rounded-DEFAULT bg-error text-on-error font-label text-label-md hover:opacity-90 disabled:opacity-45 disabled:cursor-not-allowed"
              >
                Confirm Stop
              </button>
            </div>
          </div>
        </div>
      )}
    </AdminLayout>
  );
}
