import React, { useEffect, useState, useRef } from 'react';
import { Link } from 'react-router-dom';
import { FanLayout } from '../layouts/FanLayout';
import { useAuth } from '../context/AuthContext';
import { useMatchContext } from '../context/MatchContext';
import {
  fetchMatch,
  askMatchQuestion,
  fetchAskHistory,
  clearAskHistory,
} from '../services/matchService';
import { formatOvers, calculateRunRate, getInitials } from '../utils/cricket';
import { IconSparkles, IconAlert } from '../components/common/Icons';

const SUGGESTIONS = [
  'Which team has the highest score among all stored matches?',
  'Who scored the most runs?',
  'What was the result of the previous completed match?',
  'Abhi score kitna hai?',
  'Last over mein kitne run bane?',
  'Best bowling figures across stored matches?',
];

export default function MatchAssistant() {
  const { user } = useAuth();
  const { activeMatchId, matches } = useMatchContext();
  const matchId = activeMatchId || 'global';
  const hasRealMatch = Boolean(activeMatchId && matches.some((m) => m.id === activeMatchId));

  const welcomeMessage = {
    id: 'welcome',
    role: 'assistant',
    text: `Hi ${user?.name?.split(' ')[0] || 'there'}! I'm Krikbuzz AI. Ask me about live or completed matches, historical records, or chat naturally in English, Hindi, or Hinglish.`,
    createdAt: '',
  };

  const [match, setMatch] = useState(null);
  const [question, setQuestion] = useState('');
  const [thinking, setThinking] = useState(false);
  const [historyLoaded, setHistoryLoaded] = useState(false);
  const [inputError, setInputError] = useState('');
  const [thread, setThread] = useState([welcomeMessage]);

  const threadRef = useRef(null);

  // Load persisted conversation history from MongoDB on mount so refresh preserves chat
  useEffect(() => {
    let active = true;
    fetchAskHistory(matchId, 'global')
      .then((saved) => {
        if (!active) return;
        if (saved.length > 0) {
          setThread([welcomeMessage, ...saved]);
        } else {
          setThread([welcomeMessage]);
        }
      })
      .catch(() => {
        // Keep welcome message cleanly
      })
      .finally(() => {
        if (active) setHistoryLoaded(true);
      });
    return () => {
      active = false;
    };
  }, [user?.id]);

  // Keep active match context fresh without clearing conversation history
  useEffect(() => {
    let active = true;
    if (!hasRealMatch) {
      setMatch(null);
      return undefined;
    }
    const load = () =>
      fetchMatch(activeMatchId)
        .then((m) => {
          if (active) setMatch(m);
        })
        .catch(() => {});
    load();
    const t = setInterval(load, 5000);
    return () => {
      active = false;
      clearInterval(t);
    };
  }, [activeMatchId, hasRealMatch]);

  useEffect(() => {
    if (threadRef.current) {
      threadRef.current.scrollTop = threadRef.current.scrollHeight;
    }
  }, [thread, thinking]);

  const sendQuestion = async (rawQ) => {
    const cleanQ = String(rawQ || '').trim();
    if (!cleanQ) {
      setInputError('Please enter a message before sending.');
      return;
    }
    if (thinking) return;

    setInputError('');
    const nowTime = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const tempUserId = `u-${Date.now()}`;
    setThread((prev) => [...prev, { id: tempUserId, role: 'user', text: cleanQ, time: nowTime }]);
    setQuestion('');
    setThinking(true);

    try {
      const answer = await askMatchQuestion(matchId, cleanQ, 'global');
      setThread((prev) => [
        ...prev,
        {
          id: `a-${Date.now()}`,
          role: 'assistant',
          text: answer,
          time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        },
      ]);
    } catch (err) {
      setThread((prev) => [
        ...prev,
        {
          id: `e-${Date.now()}`,
          role: 'assistant',
          text: err.message || 'Unable to query match assistant right now.',
          time: nowTime,
          isError: true,
        },
      ]);
    } finally {
      setThinking(false);
    }
  };

  const handleSubmit = (e) => {
    e.preventDefault();
    sendQuestion(question);
  };

  const handleClearChat = async () => {
    try {
      await clearAskHistory(matchId, 'global');
      setThread([welcomeMessage]);
      setInputError('');
    } catch (err) {
      setInputError(err.message || 'Could not clear conversation.');
    }
  };

  const battingTeam = match?.battingTeam === 'teamB' ? match?.teamB : match?.teamA;
  const currentBattingStats = (match?.battingStats || []).filter(
    (b) => b.innings === (match?.currentInnings || 1)
  );
  const topBatter =
    currentBattingStats.length > 0
      ? [...currentBattingStats].sort((a, b) => b.runs - a.runs)[0]
      : null;

  const currentBowlingStats = (match?.bowlingStats || []).filter(
    (b) => b.innings === (match?.currentInnings || 1)
  );
  const bestBowler =
    currentBowlingStats.length > 0
      ? [...currentBowlingStats].sort(
          (a, b) => b.wickets - a.wickets || a.runsConceded - b.runsConceded
        )[0]
      : null;

  const formatMsgTime = (msg) => {
    if (msg.time) return msg.time;
    if (!msg.createdAt) return '';
    const d = new Date(msg.createdAt);
    return Number.isNaN(d.getTime())
      ? ''
      : d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  };

  return (
    <FanLayout title="Ask the Match">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-gutter-md">
        <div>
          <h1 className="font-headline text-headline-lg text-on-surface">Ask the Match</h1>
          <p className="font-body text-body-md text-on-surface-variant">
            Conversational AI assistant across all stored matches in English, Hindi, and Hinglish.
          </p>
        </div>
        <div className="flex items-center gap-gutter-sm">
          {match && (
            <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-surface-container border border-outline text-primary font-label text-label-md whitespace-nowrap">
              <span className="w-2 h-2 rounded-full bg-primary" />
              <span>
                {battingTeam?.shortName} {match.score}/{match.wickets} · {formatOvers(match.legalBalls)} ov
              </span>
            </span>
          )}
          {thread.length > 1 && (
            <button
              type="button"
              onClick={handleClearChat}
              className="px-3 py-1.5 rounded-DEFAULT bg-surface-container border border-outline text-on-surface-variant hover:text-on-surface hover:border-outline font-label text-label-sm whitespace-nowrap"
            >
              Clear Chat
            </button>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-gutter-lg items-start">
        {/* Main Conversation */}
        <section className="lg:col-span-2 bg-surface-container border border-outline-variant rounded-md flex flex-col justify-between min-h-[580px] overflow-hidden">
          <div
            ref={threadRef}
            className="flex-1 p-gutter-lg flex flex-col gap-gutter-lg max-h-[520px] overflow-y-auto"
          >
            {!historyLoaded ? (
              <div className="text-on-surface-variant font-body text-body-sm">
                Loading conversation history...
              </div>
            ) : (
              thread.map((msg, idx) =>
                msg.role === 'user' ? (
                  <div key={msg.id || idx} className="flex items-start justify-end gap-gutter-sm">
                    <div className="max-w-xl bg-primary-container/25 border border-primary/40 rounded-md p-gutter-md">
                      <div className="flex items-center justify-between gap-gutter-md mb-1">
                        <span className="font-label text-label-sm text-primary">
                          {user?.name?.split(' ')[0] || 'You'}
                        </span>
                        {formatMsgTime(msg) && (
                          <span className="font-mono text-mono-sm text-on-surface-variant tabular-nums">
                            {formatMsgTime(msg)}
                          </span>
                        )}
                      </div>
                      <p className="font-body text-body-md text-on-surface whitespace-pre-line">
                        {msg.text}
                      </p>
                    </div>
                    <div className="w-8 h-8 rounded-full bg-primary text-on-primary font-label text-label-sm flex items-center justify-center shrink-0">
                      {getInitials(user?.name || 'Fan')}
                    </div>
                  </div>
                ) : (
                  <div key={msg.id || idx} className="flex items-start gap-gutter-sm">
                    <div className="w-8 h-8 rounded-DEFAULT bg-primary-container border border-primary/30 text-primary flex items-center justify-center shrink-0">
                      <IconSparkles className="w-4 h-4" />
                    </div>
                    <div
                      className={`flex-1 max-w-2xl rounded-md p-gutter-md flex flex-col gap-1 border ${
                        msg.isError
                          ? 'bg-error-container border-error/40 text-on-error-container'
                          : 'bg-surface-container-low border-outline-variant text-on-surface'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-gutter-sm">
                        <span
                          className={`font-label text-label-sm ${
                            msg.isError ? 'text-on-error-container' : 'text-primary'
                          }`}
                        >
                          KRIKBUZZ AI
                        </span>
                        {formatMsgTime(msg) && (
                          <span className="font-mono text-mono-sm text-on-surface-variant tabular-nums">
                            {formatMsgTime(msg)}
                          </span>
                        )}
                      </div>
                      <p className="font-body text-body-md whitespace-pre-line">{msg.text}</p>
                    </div>
                  </div>
                )
              )
            )}

            {thinking && (
              <div className="flex items-start gap-gutter-sm">
                <div className="w-8 h-8 rounded-DEFAULT bg-primary-container border border-primary/30 text-primary flex items-center justify-center shrink-0">
                  <IconSparkles className="w-4 h-4 animate-pulse" />
                </div>
                <div className="bg-surface-container-low border border-outline-variant rounded-md px-gutter-md py-gutter-sm">
                  <span className="font-body text-body-sm text-on-surface-variant">
                    Thinking... checking verified match data.
                  </span>
                </div>
              </div>
            )}
          </div>

          <div className="p-gutter-md bg-surface-container-low border-t border-outline-variant flex flex-col gap-gutter-md">
            <div className="flex flex-col gap-1.5">
              <span className="font-label text-label-sm text-on-surface-variant">
                SUGGESTED QUESTIONS
              </span>
              <div className="flex flex-wrap gap-1.5">
                {SUGGESTIONS.map((s) => (
                  <button
                    key={s}
                    type="button"
                    disabled={thinking}
                    onClick={() => sendQuestion(s)}
                    className="px-3 py-1.5 rounded-full bg-surface-container-high border border-outline text-on-surface-variant hover:text-on-surface hover:border-primary font-label text-label-sm transition-colors duration-state-change disabled:opacity-50"
                  >
                    {s}
                  </button>
                ))}
              </div>
            </div>

            {inputError && (
              <p className="font-body text-body-sm text-error">{inputError}</p>
            )}

            <form className="flex items-center gap-gutter-sm" onSubmit={handleSubmit}>
              <input
                type="text"
                value={question}
                onChange={(e) => {
                  setQuestion(e.target.value);
                  if (inputError) setInputError('');
                }}
                placeholder="Ask anything in English, Hindi, or Hinglish..."
                className="flex-1 px-3.5 py-2.5 rounded-DEFAULT bg-surface-container-high border border-outline text-on-surface placeholder-on-surface-variant font-body text-body-md focus:outline-none focus:border-primary focus:ring-1 focus:ring-primary"
              />
              <button
                type="submit"
                disabled={thinking}
                className="px-gutter-md py-2.5 rounded-DEFAULT bg-primary text-on-primary font-label text-label-lg hover:opacity-90 transition-opacity duration-state-change whitespace-nowrap shrink-0 disabled:opacity-50"
              >
                Send
              </button>
            </form>
          </div>
        </section>

        {/* Right Context Panel */}
        <aside className="flex flex-col gap-gutter-md">
          <section className="bg-surface-container border border-outline-variant rounded-md p-gutter-lg flex flex-col gap-gutter-md">
            <div className="flex items-center justify-between gap-gutter-sm">
              <span className="font-label text-label-sm text-on-surface-variant">
                ACTIVE MATCH CONTEXT
              </span>
              <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-primary-container text-on-primary-container font-label text-label-sm">
                <span className="w-1.5 h-1.5 rounded-full bg-primary" />
                <span>{match?.status?.toUpperCase() || `${matches.length} STORED`}</span>
              </span>
            </div>

            {match ? (
              <div className="flex flex-col gap-3 divide-y divide-outline-variant">
                <div className="flex items-center justify-between gap-gutter-sm">
                  <span className="font-body text-body-sm text-on-surface-variant">Match</span>
                  <span className="font-label text-label-md text-on-surface text-right">
                    {match.name}
                  </span>
                </div>
                <div className="pt-3 flex items-center justify-between gap-gutter-sm">
                  <span className="font-body text-body-sm text-on-surface-variant">Score</span>
                  <span className="font-mono text-mono-lg text-on-surface tabular-nums">
                    {`${battingTeam?.shortName} ${match.score}/${match.wickets}`}
                  </span>
                </div>
                <div className="pt-3 flex items-center justify-between gap-gutter-sm">
                  <span className="font-body text-body-sm text-on-surface-variant">Innings</span>
                  <span className="font-label text-label-md text-on-surface">
                    {`Innings ${match.currentInnings} (${formatOvers(match.legalBalls)} ov)`}
                  </span>
                </div>
                <div className="pt-3 flex items-center justify-between gap-gutter-sm">
                  <span className="font-body text-body-sm text-on-surface-variant">Run Rate</span>
                  <span className="font-mono text-mono-sm text-primary tabular-nums">
                    {calculateRunRate(match.score, match.legalBalls)}
                  </span>
                </div>
                <div className="pt-3 flex items-center justify-between gap-gutter-sm">
                  <span className="font-body text-body-sm text-on-surface-variant">Top Scorer</span>
                  <span className="font-mono text-mono-sm text-primary tabular-nums">
                    {topBatter ? `${topBatter.name} ${topBatter.runs} (${topBatter.balls})` : 'N/A'}
                  </span>
                </div>
                <div className="pt-3 flex items-center justify-between gap-gutter-sm">
                  <span className="font-body text-body-sm text-on-surface-variant">Best Bowler</span>
                  <span className="font-mono text-mono-sm text-secondary tabular-nums">
                    {bestBowler
                      ? `${bestBowler.name} ${bestBowler.wickets}/${bestBowler.runsConceded}`
                      : 'N/A'}
                  </span>
                </div>
              </div>
            ) : (
              <p className="font-body text-body-sm text-on-surface-variant">
                You can ask about any of the {matches.length} stored matches in the database.
              </p>
            )}

            {hasRealMatch && (
              <Link
                to={`/matches/${encodeURIComponent(activeMatchId)}`}
                className="w-full text-center px-gutter-md py-2 rounded-DEFAULT bg-surface-container-high border border-outline text-on-surface font-label text-label-md hover:border-primary transition-colors duration-state-change"
              >
                View Full Scorecard
              </Link>
            )}
          </section>

          <div className="bg-surface-container border border-outline-variant rounded-md px-gutter-md py-gutter-sm flex items-start gap-gutter-sm">
            <IconAlert className="w-4 h-4 text-on-surface-variant shrink-0 mt-0.5" />
            <p className="font-body text-body-sm text-on-surface-variant">
              Strict data-grounding is enabled: match stats come exclusively from stored MongoDB
              records while greetings and casual chat respond naturally.
            </p>
          </div>
        </aside>
      </div>
    </FanLayout>
  );
}
