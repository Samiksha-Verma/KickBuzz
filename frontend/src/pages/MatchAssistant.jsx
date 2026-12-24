import React, { useEffect, useState, useRef } from 'react';
import { Link } from 'react-router-dom';
import { FanLayout } from '../layouts/FanLayout';
import { useAuth } from '../context/AuthContext';
import { useMatchContext } from '../context/MatchContext';
import {
  askMatchQuestion,
  fetchAskHistory,
  clearAskHistory,
} from '../services/matchService';
import { formatOvers, getInitials } from '../utils/cricket';
import { IconSparkles, IconAlert } from '../components/common/Icons';

const SUGGESTIONS = [
  'Abhi kaun-kaun se matches live hain?',
  'Which team has the highest score among all stored matches?',
  'All stored matches mein top scorer kaun hai?',
  'Previous completed match ka result kya tha?',
  'Upcoming matches kab start honge?',
  'Dusre live match ka score batao',
];

export default function MatchAssistant() {
  const { user } = useAuth();
  // Ask Match AI is completely independent of the scoreboard match selector;
  // it always queries across ALL matches stored in MongoDB using 'global' scope.
  const { matches, liveMatches, upcomingMatches, completedMatches } = useMatchContext();

  const welcomeMessage = {
    id: 'welcome',
    role: 'assistant',
    text: `Hi ${user?.name?.split(' ')[0] || 'there'}! I'm Krikbuzz AI. Ask me about any live, upcoming, or completed match — or historical records — in English, Hindi, or Hinglish.`,
    createdAt: '',
  };

  const [question, setQuestion] = useState('');
  const [thinking, setThinking] = useState(false);
  const [historyLoaded, setHistoryLoaded] = useState(false);
  const [inputError, setInputError] = useState('');
  const [thread, setThread] = useState([welcomeMessage]);

  const threadRef = useRef(null);

  // Load persisted global conversation history from MongoDB on mount
  useEffect(() => {
    let active = true;
    fetchAskHistory('global', 'global')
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
      const answer = await askMatchQuestion('global', cleanQ, 'global');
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
      await clearAskHistory('global', 'global');
      setThread([welcomeMessage]);
      setInputError('');
    } catch (err) {
      setInputError(err.message || 'Could not clear conversation.');
    }
  };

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
          <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-surface-container border border-outline text-primary font-label text-label-md whitespace-nowrap">
            <span className="w-2 h-2 rounded-full bg-primary" />
            <span>
              All Matches · {liveMatches.length} Live · {matches.length} Stored
            </span>
          </span>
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
            role="log"
            aria-live="polite"
            aria-label="Ask the Match conversation"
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
              <p role="alert" className="font-body text-body-sm text-error">
                {inputError}
              </p>
            )}

            <form className="flex items-center gap-gutter-sm" onSubmit={handleSubmit}>
              <input
                type="text"
                aria-label="Ask a cricket question"
                value={question}
                onChange={(e) => {
                  setQuestion(e.target.value);
                  if (inputError) setInputError('');
                }}
                placeholder="Ask anything in English, Hindi, or Hinglish..."
                className="flex-1 min-w-0 px-3.5 py-2.5 rounded-DEFAULT bg-surface-container-high border border-outline text-on-surface placeholder-on-surface-variant font-body text-body-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus:border-primary"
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

        {/* Right Context Panel: Cross-Match Database Overview */}
        <aside className="flex flex-col gap-gutter-md">
          <section className="bg-surface-container border border-outline-variant rounded-md p-gutter-lg flex flex-col gap-gutter-md">
            <div className="flex items-center justify-between gap-gutter-sm">
              <span className="font-label text-label-sm text-on-surface-variant">
                ALL STORED MATCHES
              </span>
              <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-primary-container text-on-primary-container font-label text-label-sm">
                <span className="w-1.5 h-1.5 rounded-full bg-primary" />
                <span>{matches.length} TOTAL</span>
              </span>
            </div>

            <div className="grid grid-cols-3 gap-2">
              <div className="bg-surface-container-high rounded-DEFAULT p-2.5 text-center">
                <p className="font-mono text-mono-md text-primary tabular-nums">{liveMatches.length}</p>
                <p className="font-label text-[10px] text-on-surface-variant">LIVE</p>
              </div>
              <div className="bg-surface-container-high rounded-DEFAULT p-2.5 text-center">
                <p className="font-mono text-mono-md text-secondary tabular-nums">{upcomingMatches.length}</p>
                <p className="font-label text-[10px] text-on-surface-variant">UPCOMING</p>
              </div>
              <div className="bg-surface-container-high rounded-DEFAULT p-2.5 text-center">
                <p className="font-mono text-mono-md text-on-surface tabular-nums">{completedMatches.length}</p>
                <p className="font-label text-[10px] text-on-surface-variant">DONE</p>
              </div>
            </div>

            {matches.length > 0 ? (
              <div className="flex flex-col divide-y divide-outline-variant max-h-[260px] overflow-y-auto">
                {matches.map((m) => (
                  <Link
                    key={m.id}
                    to={`/matches/${encodeURIComponent(m.id)}`}
                    className="py-2.5 flex items-center justify-between gap-2 hover:text-primary transition-colors"
                  >
                    <div className="min-w-0">
                      <p className="font-label text-label-md text-on-surface truncate">
                        {m.teamA?.shortName} vs {m.teamB?.shortName}
                      </p>
                      <p className="font-body text-body-sm text-on-surface-variant">
                        {m.status.toUpperCase()}
                      </p>
                    </div>
                    <span className="font-mono text-mono-sm text-primary tabular-nums shrink-0">
                      {m.status === 'upcoming'
                        ? 'TBD'
                        : `${m.score}/${m.wickets} (${formatOvers(m.legalBalls)})`}
                    </span>
                  </Link>
                ))}
              </div>
            ) : (
              <p className="font-body text-body-sm text-on-surface-variant">
                No matches stored in MongoDB yet.
              </p>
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
