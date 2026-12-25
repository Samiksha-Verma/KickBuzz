import React, { useEffect, useState, useCallback } from 'react';
import { Link } from 'react-router-dom';
import { AdminLayout } from '../layouts/AdminLayout';
import { fetchAdminOverview } from '../services/adminService';
import { formatOvers, formatTime } from '../utils/cricket';

export default function AdminOverview() {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const loadOverview = useCallback(async () => {
    setError('');
    try {
      const res = await fetchAdminOverview();
      setData(res);
    } catch (err) {
      setError(err.message || 'Failed to load admin overview.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadOverview();
    const t = setInterval(loadOverview, 5000);
    return () => clearInterval(t);
  }, [loadOverview]);

  const kpis = data?.kpis || {};
  const matches = data?.matches || [];

  return (
    <AdminLayout title="Admin Dashboard">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-gutter-md">
        <div>
          <h1 className="font-headline text-headline-lg text-on-surface">Admin Overview</h1>
          <p className="font-body text-body-md text-on-surface-variant">
            Real-time platform operations, live match feeds, and database metrics.
          </p>
        </div>
        <div className="flex items-center gap-gutter-sm">
          <Link
            to="/admin/matches"
            className="px-gutter-md py-2 rounded-DEFAULT bg-surface-container border border-outline text-on-surface font-label text-label-md hover:border-primary transition-colors duration-state-change whitespace-nowrap"
          >
            Manage Matches
          </Link>
          <Link
            to="/admin/simulator"
            className="px-gutter-md py-2 rounded-DEFAULT bg-primary text-on-primary font-label text-label-md hover:opacity-90 transition-opacity duration-state-change whitespace-nowrap"
          >
            Open Simulator
          </Link>
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="bg-error-container border border-error/40 text-on-error-container rounded-md px-gutter-md py-3 font-body text-body-sm flex items-center justify-between gap-gutter-sm"
        >
          <span>{error}</span>
          <button
            type="button"
            onClick={loadOverview}
            className="px-2.5 py-1 rounded-DEFAULT border border-current font-label text-label-sm hover:opacity-90 shrink-0"
          >
            Retry
          </button>
        </div>
      )}

      {/* Top KPI Cards */}
      <section aria-label="Platform metrics" className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-gutter-md">
        <div className="bg-surface-container border border-outline-variant rounded-md p-gutter-lg flex flex-col gap-1">
          <span className="font-label text-label-sm text-on-surface-variant">TOTAL USERS</span>
          <p className="font-mono text-mono-lg text-on-surface tabular-nums mt-1">
            {loading ? '—' : kpis.totalUsers ?? 0}
          </p>
          <span className="font-body text-body-sm text-primary">Registered accounts</span>
        </div>

        <div className="bg-surface-container border border-outline-variant rounded-md p-gutter-lg flex flex-col gap-1">
          <span className="font-label text-label-sm text-on-surface-variant">TOTAL MATCHES</span>
          <p className="font-mono text-mono-lg text-on-surface tabular-nums mt-1">
            {loading ? '—' : kpis.totalMatches ?? 0}
          </p>
          <span className="font-body text-body-sm text-on-surface-variant">
            {kpis.upcomingMatches ?? 0} upcoming · {kpis.completedMatches ?? 0} completed
          </span>
        </div>

        <div className="bg-surface-container border border-outline-variant rounded-md p-gutter-lg flex flex-col gap-1">
          <span className="font-label text-label-sm text-on-surface-variant">LIVE MATCHES</span>
          <p className="font-mono text-mono-lg text-primary tabular-nums mt-1">
            {loading ? '—' : kpis.liveMatches ?? 0}
          </p>
          <span className="font-body text-body-sm text-on-surface-variant">
            Active simulators: {data?.activeSimulators?.length || 0}
          </span>
        </div>

        <div className="bg-surface-container border border-outline-variant rounded-md p-gutter-lg flex flex-col gap-1">
          <span className="font-label text-label-sm text-on-surface-variant">
            ACTIVE WS CONNECTIONS
          </span>
          <p className="font-mono text-mono-lg text-secondary tabular-nums mt-1">
            {loading ? '—' : kpis.activeWsConnections ?? 0}
          </p>
          <span className="font-body text-body-sm text-primary">
            Gemini AI: {data?.aiConfigured ? 'Configured' : 'Fallback Active'}
          </span>
        </div>
      </section>

      {/* Match Activity Table */}
      <section aria-labelledby="admin-match-activity-heading" className="bg-surface-container border border-outline-variant rounded-md overflow-hidden">
        <div className="px-gutter-lg py-gutter-md border-b border-outline-variant flex items-center justify-between gap-gutter-sm">
          <div>
            <h2 id="admin-match-activity-heading" className="font-headline text-headline-md text-on-surface">Match Activity</h2>
            <p className="font-body text-body-sm text-on-surface-variant">
              Stored matches and quick administrative actions.
            </p>
          </div>
          <Link to="/admin/matches" className="font-label text-label-md text-primary hover:underline whitespace-nowrap">
            View all matches →
          </Link>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead className="bg-surface-container-high border-b border-outline">
              <tr>
                <th scope="col" className="px-gutter-md py-3 font-label text-label-md text-on-surface-variant">Match</th>
                <th scope="col" className="px-gutter-md py-3 font-label text-label-md text-on-surface-variant">Current Score</th>
                <th scope="col" className="px-gutter-md py-3 font-label text-label-md text-on-surface-variant">Status</th>
                <th scope="col" className="px-gutter-md py-3 font-label text-label-md text-on-surface-variant text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-outline-variant">
              {!loading && matches.length === 0 && (
                <tr>
                  <td colSpan={4} className="px-gutter-md py-6 text-center text-on-surface-variant font-body text-body-sm">
                    No matches stored yet. Create a match from Match Management.
                  </td>
                </tr>
              )}
              {matches.map((m) => (
                <tr key={m.id}>
                  <td className="px-gutter-md py-3">
                    <p className="font-title text-title-md text-on-surface">
                      {m.teamA?.name} vs {m.teamB?.name}
                    </p>
                    <p className="font-body text-body-sm text-on-surface-variant">
                      ID: <span className="font-mono">{m.id}</span> · {m.format} · {m.venue}
                    </p>
                  </td>
                  <td className="px-gutter-md py-3">
                    {m.status === 'upcoming' ? (
                      <span className="font-body text-body-sm text-on-surface-variant">
                        Yet to start
                      </span>
                    ) : (
                      <div className="flex flex-col">
                        <span className="font-mono text-mono-md text-on-surface tabular-nums">
                          {m.score}/{m.wickets} ({formatOvers(m.legalBalls)} ov)
                        </span>
                        <span className="font-body text-body-sm text-on-surface-variant">
                          Innings {m.currentInnings || 1}
                          {m.status === 'live'
                            ? ` · ${m.battingTeam === 'teamB' ? m.teamB?.shortName : m.teamA?.shortName} batting`
                            : m.resultText
                            ? ` · ${m.resultText}`
                            : ''}
                          {m.currentCycle > 1 ? ` · Cycle #${m.currentCycle}` : ''}
                        </span>
                      </div>
                    )}
                  </td>
                  <td className="px-gutter-md py-3">
                    {(() => {
                      const isPaused = m.status === 'live' && m.simulatorStatus === 'paused';
                      const label = isPaused ? 'PAUSED' : m.status.toUpperCase();
                      return (
                        <span
                          className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full font-label text-label-sm whitespace-nowrap ${
                            isPaused
                              ? 'bg-secondary-container text-on-secondary-container'
                              : m.status === 'live'
                              ? 'bg-primary-container text-on-primary-container'
                              : 'bg-surface-container-high border border-outline text-on-surface-variant'
                          }`}
                        >
                          {m.status === 'live' && !isPaused && (
                            <span className="w-1.5 h-1.5 rounded-full bg-primary" />
                          )}
                          <span>{label}</span>
                        </span>
                      );
                    })()}
                  </td>
                  <td className="px-gutter-md py-3 text-right">
                    <div className="inline-flex items-center gap-2">
                      <Link
                        to="/admin/matches"
                        aria-label={`Manage ${m.teamA?.name} vs ${m.teamB?.name}`}
                        className="px-3 py-1.5 rounded-DEFAULT bg-surface-container-high border border-outline text-on-surface font-label text-label-sm hover:border-primary"
                      >
                        Manage
                      </Link>
                      {m.status === 'completed' ? (
                        <Link
                          to={`/summary?matchId=${encodeURIComponent(m.id)}`}
                          aria-label={`Summary for ${m.teamA?.name} vs ${m.teamB?.name}`}
                          className="px-3 py-1.5 rounded-DEFAULT bg-surface-container-high border border-outline text-on-surface-variant font-label text-label-sm hover:text-on-surface"
                        >
                          Summary
                        </Link>
                      ) : (
                        <Link
                          to={`/admin/simulator?matchId=${encodeURIComponent(m.id)}`}
                          aria-label={`Simulate ${m.teamA?.name} vs ${m.teamB?.name}`}
                          className="px-3 py-1.5 rounded-DEFAULT bg-primary-container text-on-primary-container font-label text-label-sm hover:opacity-90"
                        >
                          Simulate
                        </Link>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Engagement Summary & Recent Events */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-gutter-lg">
        <div className="bg-surface-container border border-outline-variant rounded-md p-gutter-lg flex flex-col gap-gutter-md">
          <h2 className="font-title text-title-md text-on-surface">Database Counters</h2>
          <div className="grid grid-cols-1 gap-gutter-sm">
            <div className="bg-surface-container-high rounded-DEFAULT p-gutter-md flex items-center justify-between">
              <span className="font-label text-label-sm text-on-surface-variant">PERSISTED BALLS</span>
              <span className="font-mono text-mono-md text-primary tabular-nums">{kpis.totalBalls ?? 0}</span>
            </div>
            <div className="bg-surface-container-high rounded-DEFAULT p-gutter-md flex items-center justify-between">
              <span className="font-label text-label-sm text-on-surface-variant">PREDICTIONS</span>
              <span className="font-mono text-mono-md text-secondary tabular-nums">{kpis.totalPredictions ?? 0}</span>
            </div>
            <div className="bg-surface-container-high rounded-DEFAULT p-gutter-md flex items-center justify-between">
              <span className="font-label text-label-sm text-on-surface-variant">APPROVED CHATS</span>
              <span className="font-mono text-mono-md text-on-surface tabular-nums">{kpis.totalChats ?? 0}</span>
            </div>
          </div>
        </div>

        <div className="bg-surface-container border border-outline-variant rounded-md p-gutter-lg flex flex-col gap-gutter-md">
          <h2 className="font-title text-title-md text-on-surface">Latest Registered Users</h2>
          <div className="flex flex-col divide-y divide-outline-variant">
            {(data?.recentUsers || []).length === 0 ? (
              <p className="font-body text-body-sm text-on-surface-variant py-3">
                No registered users found.
              </p>
            ) : (
              (data?.recentUsers || []).map((u) => (
                <div key={u.id} className="py-2.5 flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <p className="font-body text-body-md text-on-surface truncate">{u.name}</p>
                    <p className="font-body text-body-sm text-on-surface-variant truncate">{u.email}</p>
                  </div>
                  <span className="px-2 py-0.5 rounded bg-surface-container-high font-mono text-label-sm text-on-surface-variant uppercase shrink-0">
                    {u.role}
                  </span>
                </div>
              ))
            )}
          </div>
        </div>

        <div className="bg-surface-container border border-outline-variant rounded-md p-gutter-lg flex flex-col gap-gutter-md">
          <div className="flex items-center justify-between">
            <h2 className="font-title text-title-md text-on-surface">Recent Ball Events</h2>
            <Link to="/admin/simulator" className="font-label text-label-sm text-primary hover:underline">
              Control →
            </Link>
          </div>
          <div className="flex flex-col divide-y divide-outline-variant">
            {(data?.recentBalls || []).length === 0 ? (
              <p className="font-body text-body-sm text-on-surface-variant py-3">
                No ball events recorded yet.
              </p>
            ) : (
              (data?.recentBalls || []).map((b) => (
                <div key={`${b.matchId}-${b.seq}`} className="py-2.5 flex items-center justify-between gap-2">
                  <p className="font-body text-body-sm text-on-surface truncate">
                    #{b.seq} · {b.overText} · {b.batsman}
                  </p>
                  <span className="font-mono text-mono-sm text-primary shrink-0">
                    {b.displayLabel} · {formatTime(b.createdAt)}
                  </span>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </AdminLayout>
  );
}
