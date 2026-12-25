import React, { useEffect, useState, useCallback } from 'react';
import { Link } from 'react-router-dom';
import { FanLayout } from '../layouts/FanLayout';
import { useAuth } from '../context/AuthContext';
import { useMatchContext } from '../context/MatchContext';
import { fetchMatch } from '../services/matchService';
import {
  submitPrediction,
  fetchPredictionsWithWindow,
  fetchLeaderboard,
} from '../services/predictionService';
import { useMatchWebSocket } from '../hooks/useMatchWebSocket';
import { formatOvers, formatBucketLabel } from '../utils/cricket';
import {
  IconCheck,
  IconLock,
  IconTrophy,
  IconClock,
  IconArrowRight,
} from '../components/common/Icons';

const BUCKET_CARDS = [
  {
    value: '0-5',
    tag: 'TIGHT OVER',
    title: '0–5 Runs',
    desc: 'Dot balls or single-digit boundaryless over',
  },
  {
    value: '6-10',
    tag: 'BALANCED',
    title: '6–10 Runs',
    desc: 'Steady rotation with one boundary',
  },
  {
    value: '11+',
    tag: 'BIG OVER',
    title: '11+ Runs',
    desc: 'Multiple boundaries or sixes',
  },
];

export default function Predictions() {
  const { user } = useAuth();
  const { activeMatchId } = useMatchContext();
  const matchId = activeMatchId || 'demo';

  const [match, setMatch] = useState(null);
  const [predictions, setPredictions] = useState([]);
  const [predictionWindow, setPredictionWindow] = useState(null);
  const [leaderboard, setLeaderboard] = useState([]);
  const [selectedBucket, setSelectedBucket] = useState('6-10');
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState(null); // { type: 'success'|'error', text }

  const refreshData = useCallback(async () => {
    try {
      const [m, predRes, board] = await Promise.all([
        fetchMatch(matchId),
        fetchPredictionsWithWindow(matchId),
        fetchLeaderboard(matchId),
      ]);
      setMatch(m);
      setPredictions(predRes.predictions);
      setPredictionWindow(predRes.predictionWindow);
      setLeaderboard(board);
    } catch (err) {
      setFeedback({ type: 'error', text: err.message || 'Failed to load predictions.' });
    } finally {
      setLoading(false);
    }
  }, [matchId]);

  useEffect(() => {
    refreshData();
  }, [refreshData]);

  useMatchWebSocket(matchId, {
    onMatchState: (snapshot) => {
      if (snapshot) {
        setMatch(snapshot);
        // Refresh server-authoritative predictionWindow (handles opening Wide/No-Ball locks too)
        fetchPredictionsWithWindow(matchId)
          .then((res) => {
            setPredictions(res.predictions);
            setPredictionWindow(res.predictionWindow);
          })
          .catch(() => {});
      }
    },
    onLeaderboardUpdated: () => {
      refreshData();
    },
    enabled: !loading,
  });

  const currentInnings = predictionWindow?.currentInnings ?? match?.currentInnings ?? 1;
  const maxOvers = predictionWindow?.maxOvers ?? match?.maxOvers ?? 20;
  const currentOverIndex =
    predictionWindow?.currentOver ?? Math.floor((match?.legalBalls || 0) / 6);
  const currentOverStarted =
    predictionWindow?.currentOverStarted ??
    (match ? (match.legalBalls || 0) > currentOverIndex * 6 : false);
  const nextEligibleOver =
    predictionWindow && 'nextEligibleOver' in predictionWindow
      ? predictionWindow.nextEligibleOver
      : match && match.status !== 'completed'
      ? (() => {
          const candidate = currentOverStarted ? currentOverIndex + 1 : currentOverIndex;
          return candidate < maxOvers ? candidate : null;
        })()
      : null;

  const activeCycle = match?.currentCycle || 1;
  const currentCyclePredictions = predictions.filter(
    (p) => (p.cycle || 1) === activeCycle
  );

  const targetOver = nextEligibleOver !== null ? nextEligibleOver : Math.min(currentOverIndex, maxOvers - 1);
  const existingForTarget =
    nextEligibleOver !== null
      ? currentCyclePredictions.find(
          (p) => p.innings === currentInnings && p.over === nextEligibleOver
        )
      : null;
  const isOverLocked =
    !match || match.status === 'completed' || nextEligibleOver === null;

  const overWindowStrip = Array.from({ length: 4 }, (_, i) => {
    const ov = currentOverIndex + i;
    if (ov >= maxOvers) return null;
    let state = 'UPCOMING';
    if (match?.status === 'completed') state = 'LOCKED';
    else if (ov === currentOverIndex && currentOverStarted) state = 'LOCKED';
    else if (nextEligibleOver !== null && ov === nextEligibleOver) state = 'OPEN';
    return { ov, state };
  }).filter(Boolean);

  const handleSubmit = async () => {
    if (!match || nextEligibleOver === null) return;
    setFeedback(null);
    setSubmitting(true);
    try {
      await submitPrediction(matchId, {
        innings: currentInnings,
        over: nextEligibleOver,
        bucket: selectedBucket,
      });
      setFeedback({
        type: 'success',
        text: `Prediction locked for Innings ${currentInnings}, Over ${nextEligibleOver + 1} (${formatBucketLabel(selectedBucket)}).`,
      });
      await refreshData();
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err.message || 'Could not submit prediction.',
      });
      await refreshData();
    } finally {
      setSubmitting(false);
    }
  };

  const myBoardEntry = leaderboard.find((r) => r.userId === user?.id);
  const totalPoints = myBoardEntry?.totalPoints || 0;
  const exactCount = currentCyclePredictions.filter(
    (p) => p.status === 'settled' && p.points === 10
  ).length;
  const totalCount = currentCyclePredictions.length;
  const currentRank = myBoardEntry ? `#${myBoardEntry.rank}` : '—';

  const battingTeam = match?.battingTeam === 'teamB' ? match?.teamB : match?.teamA;

  return (
    <FanLayout title="Over Predictions">
      {/* Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-gutter-md">
        <div>
          <h1 className="font-headline text-headline-lg text-on-surface">Over Predictions</h1>
          <p className="font-body text-body-md text-on-surface-variant">
            Predict the next over. Exact bucket: 10 pts · Adjacent bucket: 3 pts · Miss: 0 pts.
          </p>
        </div>
        <span className="px-3 py-1.5 rounded-full bg-secondary-container text-on-secondary-container font-label text-label-md tabular-nums whitespace-nowrap shrink-0">
          Scoring: 10 / 3 / 0 pts
        </span>
      </div>

      {/* Top Summary Cards */}
      <section className="grid grid-cols-2 lg:grid-cols-4 gap-gutter-md">
        <div className="bg-surface-container border border-outline-variant rounded-md p-gutter-md flex flex-col gap-1">
          <span className="font-label text-label-sm text-on-surface-variant">TOTAL POINTS</span>
          <p className="font-mono text-mono-lg text-secondary tabular-nums mt-1">{totalPoints}</p>
        </div>
        <div className="bg-surface-container border border-outline-variant rounded-md p-gutter-md flex flex-col gap-1">
          <span className="font-label text-label-sm text-on-surface-variant">EXACT PREDICTIONS</span>
          <p className="font-mono text-mono-lg text-primary tabular-nums mt-1">{exactCount}</p>
        </div>
        <div className="bg-surface-container border border-outline-variant rounded-md p-gutter-md flex flex-col gap-1">
          <span className="font-label text-label-sm text-on-surface-variant">TOTAL PREDICTIONS</span>
          <p className="font-mono text-mono-lg text-on-surface tabular-nums mt-1">{totalCount}</p>
        </div>
        <div className="bg-surface-container border border-outline-variant rounded-md p-gutter-md flex flex-col gap-1">
          <div className="flex items-center justify-between">
            <span className="font-label text-label-sm text-on-surface-variant">CURRENT RANK</span>
            <IconTrophy className="w-4 h-4 text-primary" />
          </div>
          <p className="font-mono text-mono-lg text-on-surface tabular-nums mt-1">{currentRank}</p>
        </div>
      </section>

      {match && (
        <section className="bg-surface-container border border-outline-variant rounded-md p-gutter-md lg:p-gutter-lg flex flex-col md:flex-row md:items-center justify-between gap-gutter-md">
          <div className="flex flex-wrap items-center gap-gutter-md">
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-primary-container text-on-primary-container font-label text-label-sm whitespace-nowrap shrink-0">
              <span className="w-1.5 h-1.5 rounded-full bg-primary" />
              <span>{match.status.toUpperCase()}</span>
            </span>
            <div className="flex items-center gap-gutter-sm">
              <div className="w-9 h-9 rounded-full bg-info/15 border border-info/40 flex items-center justify-center font-headline text-label-lg text-info shrink-0">
                {match.teamA?.shortName}
              </div>
              <span className="font-title text-title-lg text-on-surface">
                {match.teamA?.name} vs {match.teamB?.name}
              </span>
              <div className="w-9 h-9 rounded-full bg-warning/15 border border-warning/40 flex items-center justify-center font-headline text-label-lg text-warning shrink-0">
                {match.teamB?.shortName}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-gutter-lg">
            <div>
              <span className="font-label text-label-sm text-on-surface-variant block">SCORE</span>
              <span className="font-mono text-mono-lg text-on-surface tabular-nums">
                {match.score}/{match.wickets}
              </span>
            </div>
            <span className="h-8 w-px bg-outline-variant" />
            <div>
              <span className="font-label text-label-sm text-on-surface-variant block">OVERS</span>
              <span className="font-mono text-mono-lg text-primary tabular-nums">
                {formatOvers(match.legalBalls)}
              </span>
            </div>
            <Link
              to={`/matches/${matchId}`}
              className="inline-flex items-center gap-gutter-sm px-gutter-md py-2 rounded-DEFAULT bg-surface-container-high border border-outline text-on-surface font-label text-label-md hover:border-primary transition-colors duration-state-change whitespace-nowrap shrink-0"
            >
              <span>Live Scorecard</span>
              <IconArrowRight className="w-4 h-4" />
            </Link>
          </div>
        </section>
      )}

      {feedback && (
        <div
          role={feedback.type === 'error' ? 'alert' : 'status'}
          className={`px-gutter-md py-3 rounded-md border font-body text-body-sm ${
            feedback.type === 'error'
              ? 'bg-error-container border-error/40 text-on-error-container'
              : 'bg-primary-container border-primary/40 text-on-primary-container'
          }`}
        >
          {feedback.text}
        </div>
      )}

      {/* Active Prediction Window */}
      <section className="bg-surface-container border border-primary/50 rounded-md p-gutter-lg flex flex-col gap-gutter-lg">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-gutter-md">
          <div className="flex flex-col gap-1">
            <div className="flex flex-wrap items-center gap-gutter-sm">
              <span
                className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full font-label text-label-sm whitespace-nowrap shrink-0 ${
                  existingForTarget || isOverLocked
                    ? 'bg-secondary-container text-on-secondary-container'
                    : 'bg-primary-container text-on-primary-container'
                }`}
              >
                {existingForTarget
                  ? `SUBMITTED · OVER ${targetOver + 1}`
                  : isOverLocked
                  ? `LOCKED · OVER ${targetOver + 1}`
                  : `OPEN WINDOW · OVER ${targetOver + 1}`}
              </span>
              <span className="font-label text-label-md text-on-surface-variant">
                Innings {currentInnings} · Batting:{' '}
                <strong className="text-on-surface font-semibold">
                  {battingTeam?.name || '—'}
                </strong>
              </span>
            </div>
            <h2 className="font-headline text-headline-md text-on-surface mt-1">
              Predict Runs in Over {targetOver + 1} (over index {targetOver})
            </h2>
            <p className="font-body text-body-sm text-on-surface-variant">
              One prediction per user per match, innings, and over. Locked server-side once the over begins.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-gutter-sm shrink-0">
            {overWindowStrip.map((item) => (
              <div
                key={item.ov}
                className={`px-3 py-1.5 rounded-DEFAULT border flex flex-col items-center min-w-[76px] ${
                  item.state === 'OPEN'
                    ? 'bg-primary-container/30 border-primary text-primary'
                    : item.state === 'LOCKED'
                    ? 'bg-secondary-container/40 border-secondary/50 text-secondary'
                    : 'bg-surface-container-high border-outline-variant text-on-surface-variant'
                }`}
              >
                <span className="font-mono text-mono-sm tabular-nums">Over {item.ov + 1}</span>
                <span className="font-label text-[10px] tracking-wide">{item.state}</span>
              </div>
            ))}
          </div>
        </div>

        {/* Three Large Selectable Prediction Cards */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-gutter-md" role="radiogroup">
          {BUCKET_CARDS.map((card) => {
            const isSelected = selectedBucket === card.value;
            const disabled = Boolean(existingForTarget || isOverLocked || submitting);
            return (
              <button
                key={card.value}
                type="button"
                disabled={disabled}
                aria-checked={isSelected}
                onClick={() => setSelectedBucket(card.value)}
                className={`text-left p-gutter-lg rounded-md border-2 transition-colors duration-state-change flex flex-col justify-between gap-gutter-md ${
                  isSelected
                    ? 'bg-primary-container/25 border-primary'
                    : 'bg-surface-container-high border-outline-variant hover:border-outline'
                } ${disabled ? 'opacity-70 cursor-not-allowed' : ''}`}
              >
                <div className="flex items-center justify-between gap-gutter-sm">
                  <span className={`font-label text-label-sm ${isSelected ? 'text-primary' : 'text-on-surface-variant'}`}>
                    {isSelected ? 'SELECTED' : card.tag}
                  </span>
                  <span
                    className={`w-5 h-5 rounded-full border flex items-center justify-center ${
                      isSelected
                        ? 'bg-primary border-primary text-on-primary'
                        : 'border-outline text-transparent'
                    }`}
                  >
                    <IconCheck className="w-3 h-3" />
                  </span>
                </div>
                <div>
                  <p className="font-headline text-headline-md text-on-surface">{card.title}</p>
                  <p className="font-body text-body-sm text-on-surface-variant mt-1">{card.desc}</p>
                </div>
                <div className="pt-gutter-sm border-t border-outline-variant flex items-center justify-between">
                  <span className="font-mono text-mono-md text-secondary tabular-nums">+10 exact</span>
                  <span className="font-label text-label-sm text-on-surface-variant">+3 adjacent</span>
                </div>
              </button>
            );
          })}
        </div>

        {/* Footer Action */}
        <div className="pt-gutter-md border-t border-outline-variant flex flex-col sm:flex-row sm:items-center justify-between gap-gutter-md">
          <span className="font-body text-body-sm text-on-surface-variant">
            {existingForTarget ? (
              <>
                Your pick for Over {targetOver + 1}:{' '}
                <strong className="text-primary font-semibold">
                  {formatBucketLabel(existingForTarget.bucket)}
                </strong>{' '}
                ({existingForTarget.status.toUpperCase()})
              </>
            ) : (
              <>
                Selected:{' '}
                <strong className="text-on-surface font-semibold">
                  {formatBucketLabel(selectedBucket)}
                </strong>{' '}
                · Bucket value: <code className="font-mono text-primary">{selectedBucket}</code>
              </>
            )}
          </span>

          {existingForTarget || isOverLocked ? (
            <span className="inline-flex items-center gap-1.5 px-gutter-md py-2 rounded-DEFAULT bg-surface-container-high border border-outline text-on-surface-variant font-label text-label-lg whitespace-nowrap">
              <IconLock className="w-4 h-4 text-secondary" />
              <span>{existingForTarget ? 'Prediction Submitted' : 'Prediction Locked'}</span>
            </span>
          ) : (
            <button
              type="button"
              disabled={submitting}
              onClick={handleSubmit}
              className="px-gutter-lg py-2.5 rounded-DEFAULT bg-primary text-on-primary font-label text-label-lg hover:opacity-90 transition-opacity duration-state-change whitespace-nowrap disabled:opacity-60"
            >
              {submitting ? 'Submitting...' : 'Submit Prediction'}
            </button>
          )}
        </div>
      </section>

      {/* Prediction History Table */}
      <section className="bg-surface-container border border-outline-variant rounded-md overflow-hidden">
        <div className="px-gutter-lg py-gutter-md border-b border-outline-variant flex items-center justify-between">
          <div>
            <h2 className="font-headline text-headline-md text-on-surface">Prediction History</h2>
            <p className="font-body text-body-sm text-on-surface-variant">
              Persisted predictions for Match ID: <span className="font-mono">{matchId}</span>
            </p>
          </div>
          <span className="font-label text-label-sm text-on-surface-variant">
            {currentCyclePredictions.length} TOTAL
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead className="bg-surface-container-high border-b border-outline">
              <tr>
                <th className="px-gutter-md py-3 font-label text-label-md text-on-surface-variant">Innings / Over</th>
                <th className="px-gutter-md py-3 font-label text-label-md text-on-surface-variant">Prediction</th>
                <th className="px-gutter-md py-3 font-label text-label-md text-on-surface-variant">Actual Runs</th>
                <th className="px-gutter-md py-3 font-label text-label-md text-on-surface-variant">Points Earned</th>
                <th className="px-gutter-md py-3 font-label text-label-md text-on-surface-variant text-right">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-outline-variant">
              {currentCyclePredictions.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-gutter-md py-8 text-center text-on-surface-variant font-body text-body-sm">
                    No predictions submitted yet. Select a bucket above for an upcoming over!
                  </td>
                </tr>
              ) : (
                currentCyclePredictions.map((p) => (
                  <tr key={p.id}>
                    <td className="px-gutter-md py-3 font-mono text-mono-md text-on-surface tabular-nums">
                      Inn {p.innings} · Over {p.over + 1}
                    </td>
                    <td className="px-gutter-md py-3 font-body text-body-md text-on-surface">
                      {formatBucketLabel(p.bucket)}
                    </td>
                    <td className="px-gutter-md py-3 font-mono text-mono-md text-on-surface tabular-nums">
                      {p.status === 'settled' ? `${p.actualRuns} (${p.actualBucket})` : 'Pending'}
                    </td>
                    <td className="px-gutter-md py-3 font-mono text-mono-md text-secondary tabular-nums">
                      {p.status === 'settled' ? `+${p.points} pts` : '—'}
                    </td>
                    <td className="px-gutter-md py-3 text-right">
                      <span
                        className={`inline-flex items-center px-2.5 py-0.5 rounded-full font-label text-label-sm whitespace-nowrap ${
                          p.status === 'settled'
                            ? p.points === 10
                              ? 'bg-primary-container text-on-primary-container'
                              : p.points === 3
                              ? 'bg-secondary-container text-on-secondary-container'
                              : 'bg-error-container text-on-error-container'
                            : 'bg-surface-container-high border border-outline text-on-surface-variant'
                        }`}
                      >
                        {p.status === 'settled'
                          ? p.points === 10
                            ? 'Exact (+10)'
                            : p.points === 3
                            ? 'Adjacent (+3)'
                            : 'Missed (0)'
                          : p.status.toUpperCase()}
                      </span>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>
    </FanLayout>
  );
}
