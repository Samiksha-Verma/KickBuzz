import React, { useEffect, useState, useCallback } from 'react';
import { Link } from 'react-router-dom';
import { AdminLayout } from '../layouts/AdminLayout';
import { fetchMatches } from '../services/matchService';
import { createMatch, updateMatch, deleteMatch } from '../services/adminService';
import { formatOvers } from '../utils/cricket';
import { IconPlus, IconClose, IconSearch, IconWarning } from '../components/common/Icons';
import { useAccessibleModal } from '../hooks/useAccessibleModal';

function toLocalDatetimeInput(dateValue) {
  const d = dateValue ? new Date(dateValue) : new Date(Date.now() + 5 * 60_000);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(
    d.getHours()
  )}:${pad(d.getMinutes())}`;
}

export default function MatchManagement() {
  const [matches, setMatches] = useState([]);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [feedback, setFeedback] = useState('');

  // Modal state
  const [modalOpen, setModalOpen] = useState(false);
  const [editingId, setEditingId] = useState(null);
  const [form, setForm] = useState({
    teamAName: '',
    teamBName: '',
    format: 'T20I',
    venue: '',
    status: 'upcoming',
    scheduledAt: toLocalDatetimeInput(),
    autoStart: true,
    autoResetOnComplete: false,
  });
  const [saving, setSaving] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [deleting, setDeleting] = useState(false);

  const matchModalRef = useAccessibleModal(
    modalOpen,
    useCallback(() => setModalOpen(false), []),
    { disableEscape: saving }
  );
  const deleteModalRef = useAccessibleModal(
    Boolean(deleteTarget),
    useCallback(() => setDeleteTarget(null), []),
    { disableEscape: deleting }
  );

  const loadMatches = useCallback(async () => {
    try {
      const list = await fetchMatches();
      setMatches(list);
    } catch (err) {
      setError(err.message || 'Failed to load matches.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadMatches();
    const t = setInterval(loadMatches, 5000);
    return () => clearInterval(t);
  }, [loadMatches]);

  const filtered = matches.filter((m) => {
    const matchStatus = statusFilter === 'ALL' || m.status.toUpperCase() === statusFilter;
    const q = search.trim().toLowerCase();
    const matchQuery =
      !q ||
      m.id.toLowerCase().includes(q) ||
      (m.teamA?.name || '').toLowerCase().includes(q) ||
      (m.teamB?.name || '').toLowerCase().includes(q) ||
      (m.format || '').toLowerCase().includes(q);
    return matchStatus && matchQuery;
  });

  const openCreate = () => {
    setEditingId(null);
    setForm({
      teamAName: '',
      teamBName: '',
      format: 'T20I',
      venue: '',
      status: 'upcoming',
      scheduledAt: toLocalDatetimeInput(new Date(Date.now() + 2 * 60_000)),
      autoStart: true,
      autoResetOnComplete: false,
    });
    setModalOpen(true);
  };

  const openEdit = (m) => {
    setEditingId(m.id);
    setForm({
      teamAName: m.teamA?.name || '',
      teamBName: m.teamB?.name || '',
      format: m.format || 'T20I',
      venue: m.venue || '',
      status: m.status || 'upcoming',
      scheduledAt: toLocalDatetimeInput(m.scheduledAt),
      autoStart: m.autoStart !== false,
      autoResetOnComplete: Boolean(m.autoResetOnComplete),
    });
    setModalOpen(true);
  };

  const handleSave = async (e) => {
    e.preventDefault();
    setError('');
    setFeedback('');
    setSaving(true);
    try {
      const payload = {
        ...form,
        scheduledAt: form.scheduledAt ? new Date(form.scheduledAt).toISOString() : undefined,
      };
      if (editingId) {
        await updateMatch(editingId, payload);
        setFeedback(`Updated match ${editingId}.`);
      } else {
        const created = await createMatch(payload);
        setFeedback(
          created.status === 'upcoming' && created.autoStart
            ? `Created match "${created.name}" (${created.id}). Simulator will auto-start at ${new Date(
                created.scheduledAt
              ).toLocaleString()}.`
            : `Created new match "${created.name}" (${created.id}).`
        );
      }
      setModalOpen(false);
      await loadMatches();
    } catch (err) {
      setError(err.message || 'Could not save match.');
    } finally {
      setSaving(false);
    }
  };

  const markCompleted = async (m) => {
    try {
      await updateMatch(m.id, { status: 'completed' });
      setFeedback(`Updated ${m.id} status to COMPLETED.`);
      await loadMatches();
    } catch (err) {
      setError(err.message || 'Could not update status.');
    }
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    setError('');
    setFeedback('');
    setDeleting(true);
    try {
      await deleteMatch(deleteTarget.id);
      setFeedback(`Deleted match "${deleteTarget.name}" (${deleteTarget.id}).`);
      setDeleteTarget(null);
      await loadMatches();
    } catch (err) {
      setError(err.message || 'Could not delete match.');
    } finally {
      setDeleting(false);
    }
  };

  const liveCount = matches.filter((m) => m.status === 'live').length;
  const upcomingCount = matches.filter((m) => m.status === 'upcoming').length;
  const completedCount = matches.filter((m) => m.status === 'completed').length;

  return (
    <AdminLayout title="Match Management">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-gutter-md">
        <div>
          <h1 className="font-headline text-headline-lg text-on-surface">Match Management</h1>
          <p className="font-body text-body-md text-on-surface-variant">
            Create, schedule, and manage cricket matches. Scheduled upcoming matches auto-start on time.
          </p>
        </div>
        <button
          type="button"
          onClick={openCreate}
          className="inline-flex items-center justify-center gap-gutter-sm px-gutter-lg py-2.5 rounded-DEFAULT bg-primary text-on-primary font-label text-label-lg hover:opacity-90 transition-opacity duration-state-change whitespace-nowrap shrink-0"
        >
          <IconPlus className="w-4 h-4" />
          <span>Create New Match</span>
        </button>
      </div>

      {error && (
        <div
          role="alert"
          className="bg-error-container border border-error/40 text-on-error-container rounded-md px-gutter-md py-3 font-body text-body-sm flex items-center justify-between gap-gutter-sm"
        >
          <span>{error}</span>
          <button
            type="button"
            onClick={loadMatches}
            className="px-2.5 py-1 rounded-DEFAULT border border-current font-label text-label-sm hover:opacity-90 shrink-0"
          >
            Retry
          </button>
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

      {/* Counts */}
      <section className="grid grid-cols-2 lg:grid-cols-4 gap-gutter-md">
        <div className="bg-surface-container border border-outline-variant rounded-md p-gutter-md">
          <span className="font-label text-label-sm text-on-surface-variant">TOTAL MATCHES</span>
          <p className="font-mono text-mono-lg text-on-surface tabular-nums mt-1">{matches.length}</p>
        </div>
        <div className="bg-surface-container border border-outline-variant rounded-md p-gutter-md">
          <span className="font-label text-label-sm text-on-surface-variant">LIVE</span>
          <p className="font-mono text-mono-lg text-primary tabular-nums mt-1">{liveCount}</p>
        </div>
        <div className="bg-surface-container border border-outline-variant rounded-md p-gutter-md">
          <span className="font-label text-label-sm text-on-surface-variant">UPCOMING</span>
          <p className="font-mono text-mono-lg text-secondary tabular-nums mt-1">{upcomingCount}</p>
        </div>
        <div className="bg-surface-container border border-outline-variant rounded-md p-gutter-md">
          <span className="font-label text-label-sm text-on-surface-variant">COMPLETED</span>
          <p className="font-mono text-mono-lg text-on-surface tabular-nums mt-1">{completedCount}</p>
        </div>
      </section>

      {/* Search & Filters */}
      <div className="bg-surface-container border border-outline-variant rounded-md p-gutter-md flex flex-col md:flex-row items-stretch md:items-center justify-between gap-gutter-md">
        <div className="relative flex-1">
          <IconSearch className="w-4 h-4 text-on-surface-variant absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="search"
            aria-label="Search matches"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by Match ID, Team A, Team B, or format..."
            className="w-full pl-10 pr-3.5 py-2 rounded-DEFAULT bg-surface-container-high border border-outline text-on-surface placeholder-on-surface-variant font-body text-body-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus:border-primary"
          />
        </div>
        <div className="flex flex-wrap items-center gap-gutter-sm" role="group" aria-label="Filter matches by status">
          {['ALL', 'LIVE', 'UPCOMING', 'COMPLETED'].map((st) => (
            <button
              key={st}
              type="button"
              aria-pressed={statusFilter === st}
              onClick={() => setStatusFilter(st)}
              className={`px-3 py-2 rounded-DEFAULT font-label text-label-md whitespace-nowrap ${
                statusFilter === st
                  ? 'bg-primary-container text-on-primary-container'
                  : 'bg-surface-container-high text-on-surface-variant hover:text-on-surface'
              }`}
            >
              {st[0] + st.slice(1).toLowerCase()}
            </button>
          ))}
        </div>
      </div>

      {/* Matches Table */}
      <section className="bg-surface-container border border-outline-variant rounded-md overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead className="bg-surface-container-high border-b border-outline">
              <tr>
                <th className="px-gutter-md py-3 font-label text-label-md text-on-surface-variant">Match ID</th>
                <th className="px-gutter-md py-3 font-label text-label-md text-on-surface-variant">Teams</th>
                <th className="px-gutter-md py-3 font-label text-label-md text-on-surface-variant">Format</th>
                <th className="px-gutter-md py-3 font-label text-label-md text-on-surface-variant">Start Time</th>
                <th className="px-gutter-md py-3 font-label text-label-md text-on-surface-variant">Status</th>
                <th className="px-gutter-md py-3 font-label text-label-md text-on-surface-variant">Score</th>
                <th className="px-gutter-md py-3 font-label text-label-md text-on-surface-variant text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-outline-variant">
              {loading ? (
                <tr>
                  <td colSpan={7} className="px-gutter-md py-8 text-center text-on-surface-variant">
                    Loading matches...
                  </td>
                </tr>
              ) : filtered.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-gutter-md py-8 text-center text-on-surface-variant">
                    No matching fixtures found.
                  </td>
                </tr>
              ) : (
                filtered.map((m) => (
                  <tr key={m.id}>
                    <td className="px-gutter-md py-3.5 font-mono text-mono-sm text-on-surface-variant">
                      {m.id}
                    </td>
                    <td className="px-gutter-md py-3.5 font-body text-body-md text-on-surface font-medium">
                      {m.teamA?.name} vs {m.teamB?.name}
                    </td>
                    <td className="px-gutter-md py-3.5 font-label text-label-sm text-on-surface-variant">
                      {m.format}
                    </td>
                    <td className="px-gutter-md py-3.5 font-mono text-mono-sm text-on-surface-variant tabular-nums">
                      <div>{m.scheduledAt ? new Date(m.scheduledAt).toLocaleString() : '—'}</div>
                      {m.status === 'upcoming' && m.autoStart !== false && (
                        <span className="text-primary font-label text-label-sm">Auto-start ON</span>
                      )}
                    </td>
                    <td className="px-gutter-md py-3.5">
                      {(() => {
                        const isPaused = m.status === 'live' && m.simulatorStatus === 'paused';
                        const badgeLabel = isPaused ? 'PAUSED' : m.status.toUpperCase();
                        return (
                          <span
                            className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full font-label text-label-sm whitespace-nowrap ${
                              isPaused
                                ? 'bg-secondary-container text-on-secondary-container'
                                : m.status === 'live'
                                ? 'bg-primary-container text-on-primary-container'
                                : m.status === 'upcoming'
                                ? 'bg-secondary-container text-on-secondary-container'
                                : 'bg-surface-container-high border border-outline text-on-surface-variant'
                            }`}
                          >
                            {m.status === 'live' && !isPaused && (
                              <span className="w-1.5 h-1.5 rounded-full bg-primary" />
                            )}
                            <span>{badgeLabel}</span>
                          </span>
                        );
                      })()}
                    </td>
                    <td className="px-gutter-md py-3.5 font-mono text-mono-sm text-primary tabular-nums">
                      {m.score}/{m.wickets} ({formatOvers(m.legalBalls)})
                    </td>
                    <td className="px-gutter-md py-3.5 text-right">
                      <div className="inline-flex flex-wrap justify-end items-center gap-1.5">
                        <Link
                          to={`/matches/${m.id}`}
                          className="px-2.5 py-1 rounded-DEFAULT bg-surface-container-high border border-outline text-on-surface font-label text-label-sm hover:border-primary"
                        >
                          View
                        </Link>
                        {m.status === 'completed' ? (
                          <Link
                            to={`/summary?matchId=${encodeURIComponent(m.id)}`}
                            className="px-2.5 py-1 rounded-DEFAULT bg-surface-container-high border border-outline text-on-surface-variant font-label text-label-sm hover:text-on-surface"
                          >
                            Summary
                          </Link>
                        ) : (
                          <Link
                            to={`/admin/simulator?matchId=${encodeURIComponent(m.id)}`}
                            className="px-2.5 py-1 rounded-DEFAULT bg-primary-container text-on-primary-container font-label text-label-sm hover:opacity-90"
                          >
                            Simulate
                          </Link>
                        )}
                        <button
                          type="button"
                          onClick={() => openEdit(m)}
                          className="px-2.5 py-1 rounded-DEFAULT bg-surface-container-high border border-outline text-on-surface font-label text-label-sm hover:border-primary"
                        >
                          Edit
                        </button>
                        {m.status === 'live' && (
                          <button
                            type="button"
                            onClick={() => markCompleted(m)}
                            className="px-2.5 py-1 rounded-DEFAULT bg-surface-container-high border border-outline text-secondary font-label text-label-sm hover:border-secondary"
                          >
                            Complete
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => setDeleteTarget(m)}
                          className="px-2.5 py-1 rounded-DEFAULT bg-error-container border border-error/40 text-on-error-container font-label text-label-sm hover:opacity-90"
                        >
                          Delete
                        </button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Create / Edit Modal */}
      {modalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="match-modal-title"
          className="fixed inset-0 z-50 bg-surface/80 flex items-center justify-center p-gutter-md"
        >
          <div
            ref={matchModalRef}
            tabIndex={-1}
            className="w-full max-w-lg max-h-[90vh] overflow-y-auto bg-surface-container border border-outline rounded-md p-gutter-lg flex flex-col gap-gutter-md shadow-xl"
          >
            <div className="flex items-center justify-between pb-gutter-sm border-b border-outline-variant">
              <h2 id="match-modal-title" className="font-headline text-headline-md text-on-surface">
                {editingId ? `Edit Match (${editingId})` : 'Create New Match'}
              </h2>
              <button
                type="button"
                aria-label="Close match dialog"
                onClick={() => setModalOpen(false)}
                className="w-8 h-8 rounded-DEFAULT bg-surface-container-high text-on-surface-variant hover:text-on-surface flex items-center justify-center"
              >
                <IconClose className="w-4 h-4" />
              </button>
            </div>

            <form className="flex flex-col gap-gutter-md" onSubmit={handleSave}>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-gutter-md">
                <label className="flex flex-col gap-1.5">
                  <span className="font-label text-label-md text-on-surface">Team A</span>
                  <input
                    required
                    value={form.teamAName}
                    onChange={(e) => setForm({ ...form, teamAName: e.target.value })}
                    placeholder="e.g. India"
                    className="px-3 py-2 rounded-DEFAULT bg-surface-container-high border border-outline text-on-surface font-body text-body-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus:border-primary"
                  />
                </label>
                <label className="flex flex-col gap-1.5">
                  <span className="font-label text-label-md text-on-surface">Team B</span>
                  <input
                    required
                    value={form.teamBName}
                    onChange={(e) => setForm({ ...form, teamBName: e.target.value })}
                    placeholder="e.g. Australia"
                    className="px-3 py-2 rounded-DEFAULT bg-surface-container-high border border-outline text-on-surface font-body text-body-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus:border-primary"
                  />
                </label>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-gutter-md">
                <label className="flex flex-col gap-1.5">
                  <span className="font-label text-label-md text-on-surface">Format</span>
                  <select
                    value={form.format}
                    onChange={(e) => setForm({ ...form, format: e.target.value })}
                    className="px-3 py-2 rounded-DEFAULT bg-surface-container-high border border-outline text-on-surface font-body text-body-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus:border-primary"
                  >
                    <option value="T20I">T20I</option>
                    <option value="ODI">ODI</option>
                    <option value="T20">T20</option>
                    <option value="Test">Test</option>
                  </select>
                </label>
                <label className="flex flex-col gap-1.5">
                  <span className="font-label text-label-md text-on-surface">Status</span>
                  <select
                    value={form.status}
                    disabled={editingId && form.status === 'live'}
                    onChange={(e) => setForm({ ...form, status: e.target.value })}
                    className="px-3 py-2 rounded-DEFAULT bg-surface-container-high border border-outline text-on-surface font-body text-body-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus:border-primary disabled:opacity-70"
                  >
                    {editingId && form.status === 'live' ? (
                      <option value="live">Live (managed by simulator)</option>
                    ) : (
                      <>
                        <option value="upcoming">Upcoming (auto-starts at scheduled time)</option>
                        <option value="completed">Completed</option>
                      </>
                    )}
                  </select>
                </label>
              </div>

              <label className="flex flex-col gap-1.5">
                <span className="font-label text-label-md text-on-surface">
                  Scheduled Start Date &amp; Time
                </span>
                <input
                  type="datetime-local"
                  value={form.scheduledAt}
                  onChange={(e) => setForm({ ...form, scheduledAt: e.target.value })}
                  className="px-3 py-2 rounded-DEFAULT bg-surface-container-high border border-outline text-on-surface font-body text-body-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus:border-primary"
                />
                <span className="font-body text-body-sm text-on-surface-variant">
                  If status is Upcoming and auto-start is enabled, the simulator starts automatically at this time.
                </span>
              </label>

              <label className="flex flex-col gap-1.5">
                <span className="font-label text-label-md text-on-surface">Venue</span>
                <input
                  value={form.venue}
                  onChange={(e) => setForm({ ...form, venue: e.target.value })}
                  placeholder="e.g. Melbourne Cricket Ground"
                  className="px-3 py-2 rounded-DEFAULT bg-surface-container-high border border-outline text-on-surface font-body text-body-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus:border-primary"
                />
              </label>

              <div className="flex flex-col gap-2 pt-1">
                <label className="inline-flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={form.autoStart}
                    onChange={(e) => setForm({ ...form, autoStart: e.target.checked })}
                    className="rounded-sm bg-surface-container-high border-outline text-primary focus:ring-primary"
                  />
                  <span className="font-body text-body-sm text-on-surface">
                    Auto-start simulator and go live at scheduled time
                  </span>
                </label>

                <label className="inline-flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={form.autoResetOnComplete}
                    onChange={(e) => setForm({ ...form, autoResetOnComplete: e.target.checked })}
                    className="rounded-sm bg-surface-container-high border-outline text-primary focus:ring-primary"
                  />
                  <span className="font-body text-body-sm text-on-surface">
                    Auto-reset and start a new live match after completion
                  </span>
                </label>
              </div>

              <div className="pt-gutter-sm border-t border-outline-variant flex items-center justify-end gap-gutter-sm">
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="px-gutter-md py-2 rounded-DEFAULT bg-surface-container-high border border-outline text-on-surface font-label text-label-md"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-gutter-lg py-2 rounded-DEFAULT bg-primary text-on-primary font-label text-label-md hover:opacity-90 disabled:opacity-60"
                >
                  {saving ? 'Saving...' : 'Save Match'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Delete Confirmation Modal */}
      {deleteTarget && (
        <div
          role="alertdialog"
          aria-modal="true"
          aria-labelledby="delete-match-modal-title"
          className="fixed inset-0 z-50 bg-surface/80 flex items-center justify-center p-gutter-md"
        >
          <div
            ref={deleteModalRef}
            tabIndex={-1}
            className="w-full max-w-md bg-surface-container border border-error/50 rounded-md p-gutter-lg flex flex-col gap-gutter-md shadow-xl"
          >
            <div className="flex items-start gap-gutter-sm">
              <div className="w-9 h-9 rounded-DEFAULT bg-error-container text-on-error-container flex items-center justify-center shrink-0">
                <IconWarning className="w-5 h-5" />
              </div>
              <div>
                <h2 id="delete-match-modal-title" className="font-title text-title-lg text-on-surface">
                  Delete Match?
                </h2>
                <p className="font-body text-body-sm text-on-surface-variant mt-1">
                  Permanently delete <strong className="text-on-surface">{deleteTarget.name}</strong>{' '}
                  (<span className="font-mono">{deleteTarget.id}</span>) along with all its balls,
                  predictions, chat messages, and commentary?
                </p>
              </div>
            </div>
            <div className="pt-gutter-sm border-t border-outline-variant flex items-center justify-end gap-gutter-sm">
              <button
                type="button"
                disabled={deleting}
                onClick={() => setDeleteTarget(null)}
                className="px-gutter-md py-2 rounded-DEFAULT bg-surface-container-high border border-outline text-on-surface font-label text-label-md"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={confirmDelete}
                className="px-gutter-md py-2 rounded-DEFAULT bg-error text-on-error font-label text-label-md hover:opacity-90 disabled:opacity-60"
              >
                {deleting ? 'Deleting...' : 'Confirm Delete'}
              </button>
            </div>
          </div>
        </div>
      )}
    </AdminLayout>
  );
}
