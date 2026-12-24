import React, { useEffect, useState, useCallback } from 'react';
import { Link } from 'react-router-dom';
import { FanLayout } from '../layouts/FanLayout';
import { useAuth } from '../context/AuthContext';
import { useMatchContext } from '../context/MatchContext';
import { fetchLeaderboard } from '../services/predictionService';
import { getInitials } from '../utils/cricket';
import { IconTrophy } from '../components/common/Icons';

export default function Leaderboard() {
  const { user } = useAuth();
  const { matches, activeMatchId: liveMatchId } = useMatchContext();
  const [selectedFilter, setSelectedFilter] = useState('');
  const activeMatchId = selectedFilter || liveMatchId || 'all';
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const loadLeaderboard = useCallback(async (mId) => {
    if (!mId) return;
    setLoading(true);
    setError('');
    try {
      const data = await fetchLeaderboard(mId);
      setRows(data);
    } catch (err) {
      setError(err.message || 'Failed to load leaderboard.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadLeaderboard(activeMatchId);
  }, [activeMatchId, loadLeaderboard]);

  const setActiveMatchId = (id) => setSelectedFilter(id);

  const myRow = rows.find((r) => r.userId === user?.id);
  const first = rows[0];
  const second = rows[1];
  const third = rows[2];

  return (
    <FanLayout title="Leaderboard">
      {/* Page Header + Filter */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-gutter-md">
        <div>
          <h1 className="font-headline text-headline-lg text-on-surface">Leaderboard</h1>
          <p className="font-body text-body-md text-on-surface-variant">
            Rankings calculated directly from persisted prediction points in MongoDB.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-gutter-sm" role="group" aria-label="Filter by match">
          <button
            type="button"
            aria-pressed={activeMatchId === 'all'}
            onClick={() => setActiveMatchId('all')}
            className={`px-3 py-1.5 rounded-full font-label text-label-md whitespace-nowrap transition-colors duration-state-change ${
              activeMatchId === 'all'
                ? 'bg-primary text-on-primary'
                : 'bg-surface-container border border-outline-variant text-on-surface-variant hover:text-on-surface'
            }`}
          >
            All Matches
          </button>
          {matches.slice(0, 3).map((m) => (
            <button
              key={m.id}
              type="button"
              aria-pressed={activeMatchId === m.id}
              onClick={() => setActiveMatchId(m.id)}
              className={`px-3 py-1.5 rounded-full font-label text-label-md whitespace-nowrap transition-colors duration-state-change ${
                activeMatchId === m.id
                  ? 'bg-primary text-on-primary'
                  : 'bg-surface-container border border-outline-variant text-on-surface-variant hover:text-on-surface'
              }`}
            >
              {m.teamA?.shortName} vs {m.teamB?.shortName}
            </button>
          ))}
        </div>
      </div>

      {/* Your Rank Summary Card */}
      <section className="bg-surface-container border border-primary/40 rounded-md p-gutter-md lg:px-gutter-lg flex flex-col sm:flex-row sm:items-center justify-between gap-gutter-md">
        <div className="flex items-center gap-gutter-md">
          <div className="w-11 h-11 rounded-full bg-primary-container text-on-primary-container font-headline text-title-md flex items-center justify-center shrink-0">
            {getInitials(user?.name || 'Fan')}
          </div>
          <div>
            <span className="font-label text-label-sm text-primary">YOUR RANK</span>
            <p className="font-title text-title-lg text-on-surface">
              {user?.name || 'Fan'} ·{' '}
              <span className="font-mono text-primary tabular-nums">
                {myRow ? `#${myRow.rank}` : 'Unranked'}
              </span>
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-gutter-lg">
          <div>
            <span className="font-label text-label-sm text-on-surface-variant block">TOTAL POINTS</span>
            <span className="font-mono text-mono-lg text-secondary tabular-nums">
              {myRow?.totalPoints || 0}
            </span>
          </div>
          <span className="h-8 w-px bg-outline-variant hidden sm:inline-block" />
          <div>
            <span className="font-label text-label-sm text-on-surface-variant block">EXACT / TOTAL</span>
            <span className="font-mono text-mono-lg text-primary tabular-nums">
              {myRow?.correctPredictions || 0} / {myRow?.totalPredictions || 0}
            </span>
          </div>
          <Link
            to="/predictions"
            className="px-gutter-md py-2 rounded-DEFAULT bg-primary text-on-primary font-label text-label-md hover:opacity-90 transition-opacity duration-state-change whitespace-nowrap"
          >
            Make a Prediction
          </Link>
        </div>
      </section>

      {error && (
        <div
          role="alert"
          className="bg-error-container border border-error/40 text-on-error-container rounded-md px-gutter-md py-3 font-body text-body-sm flex items-center justify-between gap-gutter-sm"
        >
          <span>{error}</span>
          <button
            type="button"
            onClick={() => loadLeaderboard(activeMatchId)}
            className="px-2.5 py-1 rounded-DEFAULT border border-current font-label text-label-sm hover:opacity-90 shrink-0"
          >
            Retry
          </button>
        </div>
      )}

      {/* Top Three Podium */}
      {!loading && rows.length > 0 && (
        <section className="grid grid-cols-1 md:grid-cols-3 gap-gutter-md items-end">
          {/* #2 */}
          <article className="order-2 md:order-1 bg-surface-container border border-outline rounded-md p-gutter-lg flex flex-col justify-between gap-gutter-md">
            <span className="inline-flex self-start items-center px-2.5 py-1 rounded-full bg-surface-container-high border border-outline text-on-surface font-mono text-mono-sm tabular-nums">
              #2 · SILVER
            </span>
            {second ? (
              <>
                <div className="flex items-center gap-gutter-md">
                  <div className="w-12 h-12 rounded-full bg-surface-container-high border-2 border-on-surface-variant text-on-surface font-headline text-title-md flex items-center justify-center shrink-0">
                    {getInitials(second.name)}
                  </div>
                  <div className="min-w-0">
                    <h2 className="font-title text-title-lg text-on-surface truncate">{second.name}</h2>
                    <p className="font-body text-body-sm text-on-surface-variant">
                      {second.correctPredictions}/{second.totalPredictions} exact
                    </p>
                  </div>
                </div>
                <div className="pt-gutter-sm border-t border-outline-variant flex items-center justify-between">
                  <span className="font-label text-label-sm text-on-surface-variant">TOTAL POINTS</span>
                  <span className="font-mono text-mono-lg text-on-surface tabular-nums">
                    {second.totalPoints} pts
                  </span>
                </div>
              </>
            ) : (
              <p className="font-body text-body-sm text-on-surface-variant py-4">Open podium spot</p>
            )}
          </article>

          {/* #1 */}
          <article className="order-1 md:order-2 bg-surface-container border-2 border-warning/70 rounded-md p-gutter-lg flex flex-col justify-between gap-gutter-md md:pb-8">
            <span className="inline-flex self-start items-center gap-1.5 px-2.5 py-1 rounded-full bg-warning/15 border border-warning/40 text-warning font-mono text-mono-sm tabular-nums">
              <IconTrophy className="w-3.5 h-3.5" />
              <span>#1 · GOLD</span>
            </span>
            {first && (
              <>
                <div className="flex items-center gap-gutter-md">
                  <div className="w-14 h-14 rounded-full bg-warning/20 border-2 border-warning text-warning font-headline text-title-lg flex items-center justify-center shrink-0">
                    {getInitials(first.name)}
                  </div>
                  <div className="min-w-0">
                    <h2 className="font-title text-title-lg text-on-surface truncate">{first.name}</h2>
                    <p className="font-body text-body-sm text-on-surface-variant">
                      {first.correctPredictions}/{first.totalPredictions} exact
                    </p>
                  </div>
                </div>
                <div className="pt-gutter-sm border-t border-outline-variant flex items-center justify-between">
                  <span className="font-label text-label-sm text-on-surface-variant">TOTAL POINTS</span>
                  <span className="font-mono text-mono-lg text-warning tabular-nums">
                    {first.totalPoints} pts
                  </span>
                </div>
              </>
            )}
          </article>

          {/* #3 */}
          <article className="order-3 bg-surface-container border border-secondary/50 rounded-md p-gutter-lg flex flex-col justify-between gap-gutter-md">
            <span className="inline-flex self-start items-center px-2.5 py-1 rounded-full bg-secondary-container text-on-secondary-container font-mono text-mono-sm tabular-nums">
              #3 · BRONZE
            </span>
            {third ? (
              <>
                <div className="flex items-center gap-gutter-md">
                  <div className="w-12 h-12 rounded-full bg-secondary-container border-2 border-secondary text-on-secondary-container font-headline text-title-md flex items-center justify-center shrink-0">
                    {getInitials(third.name)}
                  </div>
                  <div className="min-w-0">
                    <h2 className="font-title text-title-lg text-on-surface truncate">{third.name}</h2>
                    <p className="font-body text-body-sm text-on-surface-variant">
                      {third.correctPredictions}/{third.totalPredictions} exact
                    </p>
                  </div>
                </div>
                <div className="pt-gutter-sm border-t border-outline-variant flex items-center justify-between">
                  <span className="font-label text-label-sm text-on-surface-variant">TOTAL POINTS</span>
                  <span className="font-mono text-mono-lg text-secondary tabular-nums">
                    {third.totalPoints} pts
                  </span>
                </div>
              </>
            ) : (
              <p className="font-body text-body-sm text-on-surface-variant py-4">Open podium spot</p>
            )}
          </article>
        </section>
      )}

      {/* Standings Table */}
      <section className="bg-surface-container border border-outline-variant rounded-md overflow-hidden">
        <div className="px-gutter-lg py-gutter-md border-b border-outline-variant flex flex-wrap items-center justify-between gap-gutter-sm">
          <h2 className="font-headline text-headline-md text-on-surface">Standings</h2>
          <span className="font-label text-label-sm text-on-surface-variant">
            MATCH: {activeMatchId.toUpperCase()}
          </span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead className="bg-surface-container-high border-b border-outline">
              <tr>
                <th className="px-gutter-md py-3 font-label text-label-md text-on-surface-variant">Rank</th>
                <th className="px-gutter-md py-3 font-label text-label-md text-on-surface-variant">Fan</th>
                <th className="px-gutter-md py-3 font-label text-label-md text-on-surface-variant text-right">Total Points</th>
                <th className="px-gutter-md py-3 font-label text-label-md text-on-surface-variant text-right">Exact (+10)</th>
                <th className="px-gutter-md py-3 font-label text-label-md text-on-surface-variant text-right">Adjacent (+3)</th>
                <th className="px-gutter-md py-3 font-label text-label-md text-on-surface-variant text-right">Total</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-outline-variant">
              {loading ? (
                <tr>
                  <td colSpan={6} className="px-gutter-md py-8 text-center text-on-surface-variant">
                    Loading standings...
                  </td>
                </tr>
              ) : rows.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-gutter-md py-8 text-center text-on-surface-variant font-body text-body-sm">
                    No settled predictions yet for this match. Rankings update automatically once overs finish.
                  </td>
                </tr>
              ) : (
                rows.map((r) => {
                  const isMe = r.userId === user?.id;
                  return (
                    <tr key={r.userId} className={isMe ? 'bg-primary-container/25' : ''}>
                      <td className={`px-gutter-md py-3 font-mono text-mono-md tabular-nums ${isMe ? 'text-primary' : 'text-on-surface'}`}>
                        #{r.rank}
                      </td>
                      <td className="px-gutter-md py-3">
                        <div className="flex items-center gap-gutter-sm">
                          <div className={`w-8 h-8 rounded-full font-label text-label-sm flex items-center justify-center shrink-0 ${isMe ? 'bg-primary text-on-primary' : 'bg-surface-container-high text-on-surface'}`}>
                            {getInitials(r.name)}
                          </div>
                          <p className={`font-body text-body-md ${isMe ? 'text-on-surface font-semibold' : 'text-on-surface'}`}>
                            {r.name}
                            {isMe && (
                              <span className="ml-2 px-2 py-0.5 rounded-full bg-primary-container text-on-primary-container font-label text-label-sm">
                                You
                              </span>
                            )}
                          </p>
                        </div>
                      </td>
                      <td className="px-gutter-md py-3 font-mono text-mono-md text-secondary text-right tabular-nums font-semibold">
                        {r.totalPoints}
                      </td>
                      <td className="px-gutter-md py-3 font-mono text-mono-md text-primary text-right tabular-nums">
                        {r.correctPredictions}
                      </td>
                      <td className="px-gutter-md py-3 font-mono text-mono-md text-on-surface-variant text-right tabular-nums">
                        {r.adjacentPredictions || 0}
                      </td>
                      <td className="px-gutter-md py-3 font-mono text-mono-md text-on-surface-variant text-right tabular-nums">
                        {r.totalPredictions}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>
    </FanLayout>
  );
}
