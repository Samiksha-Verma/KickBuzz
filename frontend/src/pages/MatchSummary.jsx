import React, { useEffect, useState, useCallback } from 'react';
import { useSearchParams } from 'react-router-dom';
import { FanLayout } from '../layouts/FanLayout';
import { useMatchContext } from '../context/MatchContext';
import {
  fetchMatch,
  fetchInningsSummary,
  regenerateInningsSummary,
} from '../services/matchService';
import { formatOvers, calculateRunRate } from '../utils/cricket';
import { IconSparkles, IconCheck } from '../components/common/Icons';
import { useMatchWebSocket } from '../hooks/useMatchWebSocket';

export default function MatchSummary() {
  const [searchParams, setSearchParams] = useSearchParams();
  const { matches, activeMatchId } = useMatchContext();
  const matchId = searchParams.get('matchId') || activeMatchId || 'demo';

  const [match, setMatch] = useState(null);
  const [selectedInnings, setSelectedInnings] = useState(1);
  const [summary, setSummary] = useState(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const loadSummary = useCallback(async (mId, inn, { force = false } = {}) => {
    setError('');
    try {
      const [m, s] = await Promise.all([
        fetchMatch(mId),
        force ? regenerateInningsSummary(mId, inn) : fetchInningsSummary(mId, inn),
      ]);
      setMatch(m);
      setSummary(s);
      return true;
    } catch (err) {
      setError(err.message || 'Failed to load summary.');
      return false;
    }
  }, []);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setNotice('');
    loadSummary(matchId, selectedInnings, { force: false }).finally(() => {
      if (active) setLoading(false);
    });
    return () => {
      active = false;
    };
  }, [matchId, selectedInnings, loadSummary]);

  const handleInningsChange = (inn) => {
    if (inn === selectedInnings && !loading) {
      handleRefresh();
      return;
    }
    setSummary(null);
    setSelectedInnings(inn);
  };

  const handleMatchChange = (newId) => {
    setSearchParams({ matchId: newId });
    setSelectedInnings(1);
  };

  const handleRefresh = async () => {
    setRefreshing(true);
    setNotice('');
    const ok = await loadSummary(matchId, selectedInnings, { force: true });
    if (ok) {
      setNotice(`Refreshed Innings ${selectedInnings} summary with latest match data.`);
    }
    setRefreshing(false);
  };

  useMatchWebSocket(matchId, {
    onSummaryReady: (event) => {
      if (!event?.summary) return;
      const eventCycle = event.cycle || event.summary.cycle || 1;
      const activeCycle = match?.currentCycle || 1;
      if (event.innings === selectedInnings && eventCycle >= activeCycle) {
        setSummary({ ...event.summary, cycle: eventCycle, persisted: true });
        setNotice(`Innings ${selectedInnings} summary is ready.`);
      }
    },
    onMatchState: (snapshot) => {
      if (!snapshot) return;
      const prevCycle = match?.currentCycle || 1;
      const nextCycle = snapshot.currentCycle || 1;
      setMatch(snapshot);
      if (nextCycle > prevCycle) {
        // New match cycle started — clear stale previous-cycle summary display cleanly
        setSummary(null);
        setNotice('');
      }
    },
    enabled: !loading && !error && Boolean(matchId),
  });

  const battingStats = (match?.battingStats || []).filter((b) => b.innings === selectedInnings);
  const bowlingStats = (match?.bowlingStats || []).filter((b) => b.innings === selectedInnings);
  const fow = (match?.fallOfWickets || []).filter((f) => f.innings === selectedInnings);

  const inningsTeam =
    match &&
    (selectedInnings === match.currentInnings
      ? match.battingTeam === 'teamB'
        ? match.teamB
        : match.teamA
      : match.battingTeam === 'teamB'
      ? match.teamA
      : match.teamB);

  return (
    <FanLayout title="Match Summary">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-gutter-md">
        <div>
          <h1 className="font-headline text-headline-lg text-on-surface">Match Summary</h1>
          <p className="font-body text-body-md text-on-surface-variant">
            Evidence-based innings overview with exactly three key highlights.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-gutter-sm">
          {matches.length > 0 && (
            <select
              aria-label="Select match"
              value={matchId}
              onChange={(e) => handleMatchChange(e.target.value)}
              className="px-3 py-1.5 rounded-DEFAULT bg-surface-container border border-outline text-on-surface font-label text-label-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus:border-primary"
            >
              {matches.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.teamA?.shortName} vs {m.teamB?.shortName} ({m.status.toUpperCase()})
                </option>
              ))}
            </select>
          )}
          {[1, 2].map((inn) => (
            <button
              key={inn}
              type="button"
              aria-pressed={selectedInnings === inn}
              disabled={refreshing}
              onClick={() => handleInningsChange(inn)}
              className={`px-3 py-1.5 rounded-DEFAULT font-label text-label-sm transition-colors duration-state-change ${
                selectedInnings === inn
                  ? 'bg-primary text-on-primary'
                  : 'bg-surface-container border border-outline-variant text-on-surface-variant hover:text-on-surface'
              }`}
            >
              Innings {inn}
            </button>
          ))}
          <button
            type="button"
            disabled={refreshing || loading}
            onClick={handleRefresh}
            className="px-3 py-1.5 rounded-DEFAULT bg-surface-container-high border border-outline text-on-surface font-label text-label-sm hover:border-primary disabled:opacity-50"
          >
            {refreshing ? 'Refreshing...' : 'Refresh'}
          </button>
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
            onClick={() => loadSummary(matchId, selectedInnings, { force: false })}
            className="px-2.5 py-1 rounded-DEFAULT border border-current font-label text-label-sm hover:opacity-90 shrink-0"
          >
            Retry
          </button>
        </div>
      )}
      {notice && (
        <div
          role="status"
          className="bg-primary-container border border-primary/40 text-on-primary-container rounded-md px-gutter-md py-2.5 font-body text-body-sm"
        >
          {notice}
        </div>
      )}

      {loading ? (
        <div className="bg-surface-container border border-outline-variant rounded-md p-gutter-xl text-center text-on-surface-variant">
          Loading Innings {selectedInnings} summary...
        </div>
      ) : !match ? (
        <div className="bg-surface-container border border-outline-variant rounded-md p-gutter-xl text-center flex flex-col items-center gap-gutter-sm">
          <p className="font-body text-body-md text-on-surface-variant">
            {error || 'Unable to load match summary.'}
          </p>
          <button
            type="button"
            onClick={() => {
              setLoading(true);
              loadSummary(matchId, selectedInnings, { force: false }).finally(() =>
                setLoading(false)
              );
            }}
            className="px-4 py-2 rounded-DEFAULT bg-primary text-on-primary font-label text-label-md hover:opacity-90"
          >
            Retry
          </button>
        </div>
      ) : (
        <>
          {/* Match Header Card */}
          <section className="bg-surface-container border border-outline-variant rounded-md p-gutter-lg flex flex-col gap-gutter-md">
            <div className="flex flex-wrap items-center justify-between gap-gutter-sm">
              <div className="flex items-center gap-gutter-sm">
                <h2 className="font-headline text-headline-md text-on-surface">
                  {match.teamA?.name} vs {match.teamB?.name}
                </h2>
                <span className="px-2.5 py-0.5 rounded-full bg-surface-container-high border border-outline font-label text-label-sm text-on-surface-variant">
                  {match.format}
                </span>
              </div>
              <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-primary-container text-on-primary-container font-label text-label-sm">
                <IconCheck className="w-3.5 h-3.5" />
                <span>{match.status.toUpperCase()}</span>
              </span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-gutter-md">
              <div
                className={`bg-surface-container-high rounded-DEFAULT p-gutter-md flex items-center justify-between gap-gutter-md border ${
                  inningsTeam?.shortName === match.teamA?.shortName
                    ? 'border-primary/60'
                    : 'border-outline-variant'
                }`}
              >
                <div className="flex items-center gap-gutter-md">
                  <div className="w-11 h-11 rounded-full bg-info/15 border border-info/40 flex items-center justify-center font-headline text-title-md text-info shrink-0">
                    {match.teamA?.shortName}
                  </div>
                  <div>
                    <p className="font-title text-title-lg text-on-surface">{match.teamA?.name}</p>
                    <p className="font-body text-body-sm text-on-surface-variant">1st Innings</p>
                  </div>
                </div>
                <div className="text-right">
                  <p className="font-mono text-mono-lg text-on-surface tabular-nums">
                    {match.teamA?.score}/{match.teamA?.wickets}
                  </p>
                  <p className="font-mono text-mono-sm text-on-surface-variant tabular-nums">
                    {formatOvers(match.teamA?.legalBalls)} ov · RR{' '}
                    {calculateRunRate(match.teamA?.score, match.teamA?.legalBalls)}
                  </p>
                </div>
              </div>

              <div
                className={`bg-surface-container-high rounded-DEFAULT p-gutter-md flex items-center justify-between gap-gutter-md border ${
                  inningsTeam?.shortName === match.teamB?.shortName
                    ? 'border-primary/60'
                    : 'border-outline-variant'
                }`}
              >
                <div className="flex items-center gap-gutter-md">
                  <div className="w-11 h-11 rounded-full bg-warning/15 border border-warning/40 flex items-center justify-center font-headline text-title-md text-warning shrink-0">
                    {match.teamB?.shortName}
                  </div>
                  <div>
                    <p className="font-title text-title-lg text-on-surface">{match.teamB?.name}</p>
                    <p className="font-body text-body-sm text-on-surface-variant">2nd Innings</p>
                  </div>
                </div>
                <div className="text-right">
                  <p className="font-mono text-mono-lg text-on-surface tabular-nums">
                    {match.teamB?.score}/{match.teamB?.wickets}
                  </p>
                  <p className="font-mono text-mono-sm text-on-surface-variant tabular-nums">
                    {formatOvers(match.teamB?.legalBalls)} ov · RR{' '}
                    {calculateRunRate(match.teamB?.score, match.teamB?.legalBalls)}
                  </p>
                </div>
              </div>
            </div>

            {match.resultText && (
              <div className="pt-gutter-sm border-t border-outline-variant">
                <p className="font-title text-title-md text-primary">{match.resultText}</p>
              </div>
            )}
          </section>

          {/* AI Match Highlights — ALWAYS EXACTLY 3 HIGHLIGHTS */}
          {summary ? (
            <section className="bg-surface-container border border-primary/40 rounded-md p-gutter-lg flex flex-col gap-gutter-md">
              <div className="flex flex-wrap items-center justify-between gap-gutter-sm">
                <div className="flex items-center gap-gutter-sm">
                  <div className="w-8 h-8 rounded-DEFAULT bg-primary-container text-primary flex items-center justify-center shrink-0">
                    <IconSparkles className="w-4 h-4" />
                  </div>
                  <h2 className="font-headline text-headline-md text-on-surface">
                    Innings {selectedInnings} Highlights{' '}
                    {inningsTeam ? `· ${inningsTeam.name}` : ''}
                  </h2>
                </div>
                <div className="flex items-center gap-2">
                  {(summary.cycle || match.currentCycle || 1) > 1 && (
                    <span className="px-2.5 py-0.5 rounded-full bg-surface-container-high border border-outline font-label text-label-sm text-on-surface-variant">
                      Cycle #{summary.cycle || match.currentCycle}
                    </span>
                  )}
                  <span className="px-2.5 py-0.5 rounded-full bg-primary-container text-on-primary-container font-label text-label-sm">
                    {summary.source === 'gemini' ? 'GEMINI AI SUMMARY' : 'DATA SUMMARY'}
                  </span>
                </div>
              </div>

              <p className="font-body text-body-md text-on-surface">{summary.summary}</p>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-gutter-md">
                {(summary.highlights || []).map((h, i) => (
                  <article
                    key={i}
                    className="bg-surface-container-high border border-outline-variant rounded-DEFAULT p-gutter-md flex flex-col gap-1"
                  >
                    <span className="font-label text-label-sm text-primary">{h.label}</span>
                    <p className="font-title text-title-md text-on-surface mt-1">{h.title}</p>
                    <p className="font-body text-body-sm text-on-surface-variant">{h.text}</p>
                    {h.seq && (
                      <span className="font-mono text-mono-sm text-secondary mt-1">
                        Ref seq #{h.seq}
                      </span>
                    )}
                  </article>
                ))}
              </div>
            </section>
          ) : (
            <section className="bg-surface-container border border-outline-variant rounded-md p-gutter-lg text-center">
              <p className="font-body text-body-md text-on-surface-variant">
                No innings summary recorded yet for Innings {selectedInnings}. It will appear automatically once deliveries are completed.
              </p>
            </section>
          )}

          {/* Scorecards */}
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-gutter-lg">
            <section className="xl:col-span-7 bg-surface-container border border-outline-variant rounded-md overflow-hidden">
              <div className="px-gutter-lg py-gutter-md border-b border-outline-variant">
                <h2 className="font-headline text-headline-md text-on-surface">
                  Innings {selectedInnings} Batting Scorecard
                </h2>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead className="bg-surface-container-high border-b border-outline">
                    <tr>
                      <th className="px-gutter-md py-3 font-label text-label-md text-on-surface-variant">Player</th>
                      <th className="px-gutter-md py-3 font-label text-label-md text-on-surface-variant text-right">Runs</th>
                      <th className="px-gutter-md py-3 font-label text-label-md text-on-surface-variant text-right">Balls</th>
                      <th className="px-gutter-md py-3 font-label text-label-md text-on-surface-variant text-right">4s</th>
                      <th className="px-gutter-md py-3 font-label text-label-md text-on-surface-variant text-right">6s</th>
                      <th className="px-gutter-md py-3 font-label text-label-md text-on-surface-variant text-right">SR</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-outline-variant">
                    {battingStats.length === 0 ? (
                      <tr>
                        <td colSpan={6} className="px-gutter-md py-6 text-center text-on-surface-variant font-body text-body-sm">
                          No batting data recorded yet for Innings {selectedInnings}.
                        </td>
                      </tr>
                    ) : (
                      battingStats.map((b) => (
                        <tr key={b.name}>
                          <td className="px-gutter-md py-3">
                            <p className="font-body text-body-md text-on-surface">{b.name}</p>
                            <p className="font-body text-body-sm text-on-surface-variant">{b.dismissalText}</p>
                          </td>
                          <td className="px-gutter-md py-3 font-mono text-mono-md text-on-surface text-right tabular-nums">{b.runs}</td>
                          <td className="px-gutter-md py-3 font-mono text-mono-md text-on-surface-variant text-right tabular-nums">{b.balls}</td>
                          <td className="px-gutter-md py-3 font-mono text-mono-md text-on-surface-variant text-right tabular-nums">{b.fours}</td>
                          <td className="px-gutter-md py-3 font-mono text-mono-md text-on-surface-variant text-right tabular-nums">{b.sixes}</td>
                          <td className="px-gutter-md py-3 font-mono text-mono-md text-primary text-right tabular-nums">
                            {b.balls > 0 ? ((b.runs / b.balls) * 100).toFixed(2) : '0.00'}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </section>

            <section className="xl:col-span-5 bg-surface-container border border-outline-variant rounded-md overflow-hidden">
              <div className="px-gutter-lg py-gutter-md border-b border-outline-variant">
                <h2 className="font-headline text-headline-md text-on-surface">
                  Innings {selectedInnings} Bowling
                </h2>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead className="bg-surface-container-high border-b border-outline">
                    <tr>
                      <th className="px-gutter-md py-3 font-label text-label-md text-on-surface-variant">Bowler</th>
                      <th className="px-gutter-md py-3 font-label text-label-md text-on-surface-variant text-right">Overs</th>
                      <th className="px-gutter-md py-3 font-label text-label-md text-on-surface-variant text-right">Runs</th>
                      <th className="px-gutter-md py-3 font-label text-label-md text-on-surface-variant text-right">Wkts</th>
                      <th className="px-gutter-md py-3 font-label text-label-md text-on-surface-variant text-right">Econ</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-outline-variant">
                    {bowlingStats.length === 0 ? (
                      <tr>
                        <td colSpan={5} className="px-gutter-md py-6 text-center text-on-surface-variant font-body text-body-sm">
                          No bowling data recorded yet for Innings {selectedInnings}.
                        </td>
                      </tr>
                    ) : (
                      bowlingStats.map((bw) => (
                        <tr key={bw.name}>
                          <td className="px-gutter-md py-3 font-body text-body-md text-on-surface">{bw.name}</td>
                          <td className="px-gutter-md py-3 font-mono text-mono-md text-on-surface-variant text-right tabular-nums">{formatOvers(bw.legalBalls)}</td>
                          <td className="px-gutter-md py-3 font-mono text-mono-md text-on-surface-variant text-right tabular-nums">{bw.runsConceded}</td>
                          <td className="px-gutter-md py-3 font-mono text-mono-md text-secondary text-right tabular-nums">{bw.wickets}</td>
                          <td className="px-gutter-md py-3 font-mono text-mono-md text-primary text-right tabular-nums">{calculateRunRate(bw.runsConceded, bw.legalBalls)}</td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </section>
          </div>

          {fow.length > 0 && (
            <section className="bg-surface-container border border-outline-variant rounded-md p-gutter-lg flex flex-col gap-gutter-sm">
              <h3 className="font-title text-title-md text-on-surface">Fall of Wickets</h3>
              <div className="flex flex-wrap gap-2">
                {fow.map((w) => (
                  <span
                    key={`${w.innings}-${w.wicketNumber}`}
                    className="px-2.5 py-1 rounded-DEFAULT bg-surface-container-high border border-outline font-mono text-mono-sm text-on-surface tabular-nums"
                  >
                    {w.wicketNumber}-{w.score} ({w.playerOut}, {w.overs})
                  </span>
                ))}
              </div>
            </section>
          )}
        </>
      )}
    </FanLayout>
  );
}
