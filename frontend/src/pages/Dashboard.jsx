import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { FanLayout } from '../layouts/FanLayout';
import { useAuth } from '../context/AuthContext';
import { useMatchContext } from '../context/MatchContext';
import { fetchLeaderboard, fetchMyPredictions } from '../services/predictionService';
import { formatOvers, calculateRunRate, formatBucketLabel } from '../utils/cricket';
import { IconArrowRight } from '../components/common/Icons';

export default function Dashboard() {
  const { user } = useAuth();
  const { matches, liveMatches, upcomingMatches, activeMatch, activeMatchId, loading } =
    useMatchContext();
  const [leaderboard, setLeaderboard] = useState([]);
  const [predictions, setPredictions] = useState([]);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    async function load() {
      if (!activeMatchId) return;
      try {
        const [board, preds] = await Promise.all([
          fetchLeaderboard(activeMatchId).catch(() => []),
          fetchMyPredictions(activeMatchId).catch(() => []),
        ]);
        if (!active) return;
        setLeaderboard(board);
        setPredictions(preds);
      } catch (err) {
        if (active) setError(err.message || 'Failed to load activity.');
      }
    }
    load();
    const timer = setInterval(load, 5000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [activeMatchId]);

  // Featured match prefers live matches, then the always-live 'demo' match during brief cycle resets,
  // and never mislabels an upcoming match as LIVE.
  const demoMatch = matches.find((m) => m.id === 'demo');
  const featured =
    liveMatches[0] ||
    (demoMatch && demoMatch.status !== 'upcoming' ? demoMatch : null) ||
    (activeMatch && activeMatch.status !== 'upcoming' ? activeMatch : null) ||
    demoMatch ||
    activeMatch ||
    matches[0];

  const myEntry = leaderboard.find((r) => r.userId === user?.id);
  const myPoints = myEntry?.totalPoints || 0;
  const myRank = myEntry ? `#${myEntry.rank}` : '—';
  const correctCount = myEntry?.correctPredictions ?? 0;
  const totalPredCount = myEntry?.totalPredictions ?? 0;
  const accuracy =
    totalPredCount > 0 ? Math.round((correctCount / totalPredCount) * 100) : 0;

  return (
    <FanLayout title="Match Dashboard">
      {/* Welcome Section + User Points Summary */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-gutter-md">
        <div>
          <h1 className="font-headline text-headline-lg text-on-surface">
            Good evening, {user?.name?.split(' ')[0] || 'Fan'}
          </h1>
          <p className="font-body text-body-md text-on-surface-variant">
            Stay connected with every ball.
          </p>
        </div>
        <div className="flex items-center gap-gutter-md bg-surface-container border border-outline-variant rounded-md px-gutter-md py-gutter-sm shrink-0">
          <div className="flex flex-col">
            <span className="font-label text-label-sm text-on-surface-variant">MATCH POINTS</span>
            <span className="font-mono text-mono-md text-primary tabular-nums">{myPoints} pts</span>
          </div>
          <span className="h-7 w-px bg-outline-variant" />
          <div className="flex flex-col">
            <span className="font-label text-label-sm text-on-surface-variant">RANK</span>
            <span className="font-mono text-mono-md text-on-surface tabular-nums">{myRank}</span>
          </div>
          <span className="h-7 w-px bg-outline-variant" />
          <div className="flex flex-col">
            <span className="font-label text-label-sm text-on-surface-variant">ACCURACY</span>
            <span className="font-mono text-mono-md text-secondary tabular-nums">{accuracy}%</span>
          </div>
        </div>
      </div>

      {error && (
        <div className="bg-error-container border border-error/40 text-on-error-container rounded-md px-gutter-md py-3 font-body text-body-sm">
          {error}
        </div>
      )}

      {loading ? (
        <div className="bg-surface-container border border-outline-variant rounded-md p-gutter-xl text-center text-on-surface-variant font-body text-body-md">
          Loading live match dashboard...
        </div>
      ) : (
        <>
          {/* Featured Live Match Card */}
          {featured && (
            <section className="bg-surface-container border border-outline-variant rounded-md p-gutter-lg flex flex-col gap-gutter-lg">
              <div className="flex flex-wrap items-center justify-between gap-gutter-sm">
                <div className="flex flex-wrap items-center gap-gutter-sm">
                  <span
                    role="status"
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full font-label text-label-sm whitespace-nowrap shrink-0 ${
                      featured.status === 'live'
                        ? 'bg-primary-container text-on-primary-container'
                        : featured.status === 'completed'
                        ? 'bg-surface-container-high text-on-surface-variant'
                        : 'bg-secondary-container text-on-secondary-container'
                    }`}
                  >
                    <span
                      className={`w-1.5 h-1.5 rounded-full ${
                        featured.status === 'live' ? 'bg-primary' : 'bg-secondary'
                      }`}
                    />
                    <span>{featured.status.toUpperCase()}</span>
                  </span>
                  <span className="font-body text-body-sm text-on-surface-variant">
                    Featured Match · {featured.format} · {featured.venue}
                  </span>
                </div>
                <Link
                  to={`/matches/${featured.id}`}
                  className="inline-flex items-center gap-gutter-sm px-gutter-md py-2 rounded-DEFAULT bg-primary text-on-primary font-label text-label-lg hover:opacity-90 transition-opacity duration-state-change"
                >
                  <span>{featured.status === 'live' ? 'View Live Match' : 'View Match'}</span>
                  <IconArrowRight className="w-4 h-4" />
                </Link>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-3 gap-gutter-lg items-center">
                {/* Team A */}
                <div className="bg-surface-container-high border border-outline rounded-DEFAULT p-gutter-md flex items-center justify-between gap-gutter-sm">
                  <div className="flex items-center gap-gutter-md min-w-0">
                    <div className="w-11 h-11 shrink-0 rounded-full bg-info/15 border border-info/40 flex items-center justify-center font-headline text-title-md text-info">
                      {featured.teamA?.shortName}
                    </div>
                    <div className="min-w-0">
                      <p className="font-title text-title-lg text-on-surface truncate">
                        {featured.teamA?.name}
                      </p>
                      <p className="font-body text-body-sm text-on-surface-variant">
                        {featured.battingTeam === 'teamA' ? 'Batting' : 'Bowling'}
                      </p>
                    </div>
                  </div>
                  <div className="text-right shrink-0">
                    <p className="font-mono text-mono-lg text-on-surface tabular-nums">
                      {featured.teamA?.score}/{featured.teamA?.wickets}
                    </p>
                    <p className="font-mono text-mono-sm text-primary tabular-nums">
                      {formatOvers(featured.teamA?.legalBalls)} ov · CRR{' '}
                      {calculateRunRate(featured.teamA?.score, featured.teamA?.legalBalls)}
                    </p>
                  </div>
                </div>

                {/* Center Match Status */}
                <div className="flex flex-col items-center text-center gap-gutter-sm px-gutter-md">
                  <span className="font-label text-label-md text-secondary">
                    {featured.resultText
                      ? featured.resultText
                      : featured.target
                      ? `${
                          featured.battingTeam === 'teamB'
                            ? featured.teamB?.name
                            : featured.teamA?.name
                        } need ${featured.requiredRuns} runs in ${featured.remainingBalls} balls`
                      : `Innings ${featured.currentInnings} · Seq #${featured.lastSeq}`}
                  </span>
                  <div className="w-full h-2 rounded-full bg-surface-container-high overflow-hidden">
                    <div
                      className="bg-primary h-full transition-all"
                      style={{
                        width: `${Math.min(
                          100,
                          Math.round(
                            ((featured.legalBalls || 0) / ((featured.maxOvers || 20) * 6)) * 100
                          )
                        )}%`,
                      }}
                    />
                  </div>
                  <div className="w-full flex items-center justify-between font-mono text-mono-sm text-on-surface-variant tabular-nums">
                    <span>
                      Sim: {featured.isSimulatorRunning ? 'RUNNING' : featured.simulatorStatus?.toUpperCase()}
                    </span>
                    <span>
                      {formatOvers(featured.legalBalls)} / {featured.maxOvers || 20}.0 ov
                    </span>
                  </div>
                </div>

                {/* Team B */}
                <div className="bg-surface-container-high border border-outline rounded-DEFAULT p-gutter-md flex items-center justify-between gap-gutter-sm">
                  <div className="flex items-center gap-gutter-md min-w-0">
                    <div className="w-11 h-11 shrink-0 rounded-full bg-warning/15 border border-warning/40 flex items-center justify-center font-headline text-title-md text-warning">
                      {featured.teamB?.shortName}
                    </div>
                    <div className="min-w-0">
                      <p className="font-title text-title-lg text-on-surface truncate">
                        {featured.teamB?.name}
                      </p>
                      <p className="font-body text-body-sm text-on-surface-variant">
                        {featured.battingTeam === 'teamB'
                          ? 'Batting'
                          : featured.teamB?.legalBalls > 0
                          ? 'Innings Complete'
                          : 'Yet to bat'}
                      </p>
                    </div>
                  </div>
                  <div className="text-right shrink-0">
                    <p className="font-mono text-mono-lg text-on-surface-variant tabular-nums">
                      {featured.teamB?.score}/{featured.teamB?.wickets}
                    </p>
                    <p className="font-mono text-mono-sm text-on-surface-variant tabular-nums">
                      {formatOvers(featured.teamB?.legalBalls)} ov
                    </p>
                  </div>
                </div>
              </div>
            </section>
          )}

          {/* Live Matches Section */}
          <section className="flex flex-col gap-gutter-md">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-gutter-sm">
                <h2 className="font-headline text-headline-md text-on-surface">Live Matches</h2>
                <span className="px-2 py-0.5 rounded-full bg-primary-container text-on-primary-container font-mono text-label-sm tabular-nums">
                  {liveMatches.length}
                </span>
              </div>
              <Link
                to={activeMatchId ? `/matches/${encodeURIComponent(activeMatchId)}` : '/'}
                className="font-label text-label-md text-primary hover:underline"
              >
                Open Match Centre
              </Link>
            </div>
            {liveMatches.length === 0 ? (
              <div className="bg-surface-container border border-outline-variant rounded-md p-gutter-lg text-on-surface-variant font-body text-body-sm">
                No matches are currently live.
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-3 gap-gutter-md items-stretch">
                {liveMatches.map((m) => (
                  <article
                    key={m.id}
                    className="h-full bg-surface-container border border-outline-variant rounded-md p-gutter-lg flex flex-col justify-between gap-gutter-md"
                  >
                    <header className="flex items-center justify-between gap-gutter-sm">
                      <span className="font-label text-label-md text-on-surface-variant truncate">
                        {m.format} · {m.venue}
                      </span>
                      <span className="px-2 py-0.5 rounded-full bg-primary-container text-on-primary-container font-label text-label-sm whitespace-nowrap shrink-0">
                        LIVE
                      </span>
                    </header>
                    <div className="flex flex-col gap-gutter-xs">
                      <div className="flex items-center justify-between">
                        <span className="font-title text-title-md text-on-surface">
                          {m.teamA?.name}
                        </span>
                        <span className="font-mono text-mono-md text-on-surface tabular-nums">
                          {m.teamA?.score}/{m.teamA?.wickets} ({formatOvers(m.teamA?.legalBalls)})
                        </span>
                      </div>
                      <div className="flex items-center justify-between">
                        <span className="font-title text-title-md text-on-surface-variant">
                          {m.teamB?.name}
                        </span>
                        <span className="font-mono text-mono-md text-on-surface-variant tabular-nums">
                          {m.teamB?.legalBalls > 0 || m.currentInnings === 2
                            ? `${m.teamB?.score}/${m.teamB?.wickets} (${formatOvers(m.teamB?.legalBalls)})`
                            : 'Yet to bat'}
                        </span>
                      </div>
                    </div>
                    <div className="pt-gutter-sm border-t border-outline-variant flex items-center justify-between gap-gutter-sm">
                      <span className="font-body text-body-sm text-secondary truncate">
                        {m.currentPlayers?.striker || `Match ID: ${m.id}`}
                      </span>
                      <Link
                        to={`/matches/${m.id}`}
                        className="font-label text-label-md text-primary hover:underline shrink-0"
                      >
                        View Match →
                      </Link>
                    </div>
                  </article>
                ))}
              </div>
            )}
          </section>

          {/* Upcoming Matches */}
          <section className="flex flex-col gap-gutter-md">
            <div className="flex items-center justify-between">
              <h2 className="font-headline text-headline-md text-on-surface">Upcoming Matches</h2>
              <Link to="/summary" className="font-label text-label-md text-primary hover:underline">
                Match Summary
              </Link>
            </div>
            {upcomingMatches.length === 0 ? (
              <div className="bg-surface-container border border-outline-variant rounded-md p-gutter-lg text-on-surface-variant font-body text-body-sm">
                No upcoming fixtures scheduled right now.
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-3 gap-gutter-md items-stretch">
                {upcomingMatches.map((m) => (
                  <article
                    key={m.id}
                    className="h-full bg-surface-container border border-outline-variant rounded-md p-gutter-lg flex flex-col justify-between gap-gutter-sm"
                  >
                    <div className="flex items-center justify-between gap-gutter-sm">
                      <span className="font-label text-label-md text-on-surface-variant truncate">
                        {m.format} · {m.venue}
                      </span>
                      <span className="px-2 py-0.5 rounded-full bg-secondary-container text-on-secondary-container font-mono text-label-sm tabular-nums whitespace-nowrap shrink-0">
                        UPCOMING
                      </span>
                    </div>
                    <p className="font-title text-title-md text-on-surface">
                      {m.teamA?.name} vs {m.teamB?.name}
                    </p>
                    <p className="font-body text-body-sm text-on-surface-variant">
                      {new Date(m.scheduledAt).toLocaleString()}
                    </p>
                  </article>
                ))}
              </div>
            )}
          </section>

          {/* Recent Activity + Leaderboard Preview */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-gutter-lg">
            <section className="lg:col-span-2 bg-surface-container border border-outline-variant rounded-md p-gutter-lg flex flex-col gap-gutter-md">
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="font-headline text-headline-md text-on-surface">Recent Predictions</h2>
                  <p className="font-body text-body-sm text-on-surface-variant">
                    Your latest over predictions and earned points (10 exact / 3 adjacent / 0 miss)
                  </p>
                </div>
                <Link to="/predictions" className="font-label text-label-md text-primary hover:underline">
                  Make Prediction →
                </Link>
              </div>
              {predictions.length === 0 ? (
                <div className="py-gutter-md text-on-surface-variant font-body text-body-sm">
                  You haven&apos;t submitted any predictions for this match yet.
                </div>
              ) : (
                <div className="flex flex-col divide-y divide-outline-variant">
                  {predictions.slice(0, 5).map((p) => (
                    <div
                      key={p.id}
                      className="py-gutter-sm flex items-center justify-between gap-gutter-md"
                    >
                      <div className="flex items-center gap-gutter-sm min-w-0">
                        <span
                          className={`w-2 h-2 rounded-full shrink-0 ${
                            p.status === 'settled'
                              ? p.points === 10
                                ? 'bg-primary'
                                : p.points === 3
                                ? 'bg-secondary'
                                : 'bg-error'
                              : 'bg-info'
                          }`}
                        />
                        <div className="min-w-0">
                          <p className="font-title text-title-md text-on-surface truncate">
                            Innings {p.innings} · Over {p.over + 1}
                          </p>
                          <p className="font-body text-body-sm text-on-surface-variant">
                            Pick: {formatBucketLabel(p.bucket)}
                            {p.status === 'settled' ? ` · Actual: ${p.actualRuns} runs (${p.actualBucket})` : ''}
                          </p>
                        </div>
                      </div>
                      <div className="text-right shrink-0">
                        <span
                          className={`font-mono text-mono-md tabular-nums ${
                            p.points > 0 ? 'text-primary' : 'text-on-surface-variant'
                          }`}
                        >
                          {p.status === 'settled' ? `+${p.points} pts` : p.status.toUpperCase()}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>

            <section className="bg-surface-container border border-outline-variant rounded-md p-gutter-lg flex flex-col justify-between gap-gutter-md">
              <div className="flex items-center justify-between">
                <h2 className="font-headline text-headline-md text-on-surface">Leaderboard</h2>
                <span className="px-2 py-0.5 rounded-full bg-secondary-container text-on-secondary-container font-mono text-label-sm tabular-nums">
                  {accuracy}% Acc
                </span>
              </div>
              {leaderboard.length === 0 ? (
                <p className="font-body text-body-sm text-on-surface-variant">
                  No settled predictions yet. Scores appear automatically after overs complete.
                </p>
              ) : (
                <div className="flex flex-col gap-gutter-xs">
                  {leaderboard.slice(0, 4).map((row) => (
                    <div
                      key={row.userId}
                      className={`flex items-center justify-between px-3 py-2 rounded-DEFAULT ${
                        row.userId === user?.id
                          ? 'bg-primary-container/40 border border-primary/40'
                          : 'bg-surface-container-high'
                      }`}
                    >
                      <span className="font-label text-label-md text-on-surface truncate">
                        <span className="font-mono text-secondary mr-2">#{row.rank}</span>
                        {row.name}
                        {row.userId === user?.id ? ' (You)' : ''}
                      </span>
                      <span className="font-mono text-mono-sm text-primary tabular-nums shrink-0">
                        {row.totalPoints} pts
                      </span>
                    </div>
                  ))}
                </div>
              )}
              <Link to="/leaderboard" className="font-label text-label-md text-primary hover:underline">
                View full leaderboard →
              </Link>
            </section>
          </div>
        </>
      )}
    </FanLayout>
  );
}
