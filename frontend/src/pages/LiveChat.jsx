import React, { useEffect, useState, useRef, useCallback } from 'react';
import { Link } from 'react-router-dom';
import { FanLayout } from '../layouts/FanLayout';
import { useAuth } from '../context/AuthContext';
import { useMatchContext } from '../context/MatchContext';
import { fetchMatch } from '../services/matchService';
import { fetchChatHistory, sendChatMessage } from '../services/chatService';
import { useMatchWebSocket } from '../hooks/useMatchWebSocket';
import { formatOvers, getInitials, formatTime } from '../utils/cricket';
import { IconAlert, IconClock, IconChat } from '../components/common/Icons';

export default function LiveChat() {
  const { user } = useAuth();
  const { activeMatchId } = useMatchContext();
  const matchId = activeMatchId || 'demo';

  const [match, setMatch] = useState(null);
  const [messages, setMessages] = useState([]);
  const [text, setText] = useState('');
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [pendingMsg, setPendingMsg] = useState(null);
  const [moderationError, setModerationError] = useState('');
  const [rateLimitError, setRateLimitError] = useState('');
  const [retryRemainingSec, setRetryRemainingSec] = useState(0);
  const [generalError, setGeneralError] = useState('');

  const feedRef = useRef(null);
  const sendingRef = useRef(false);

  const retryStorageKey = user?.id ? `krikbuzz_chat_retry_until_${user.id}` : '';

  // Restore any active rate-limit countdown across route navigation/remount
  useEffect(() => {
    if (!retryStorageKey) return undefined;
    const syncCountdown = () => {
      try {
        const until = Number(sessionStorage.getItem(retryStorageKey) || 0);
        const leftMs = until - Date.now();
        if (leftMs > 0) {
          const sec = Math.ceil(leftMs / 1000);
          setRetryRemainingSec(sec);
          setRateLimitError(`Rate limit exceeded. Maximum 5 messages per 10 seconds. Try again in ${sec}s.`);
        } else {
          sessionStorage.removeItem(retryStorageKey);
          setRetryRemainingSec(0);
          setRateLimitError('');
        }
      } catch {
        setRetryRemainingSec(0);
      }
    };
    syncCountdown();
    const timer = setInterval(syncCountdown, 250);
    return () => clearInterval(timer);
  }, [retryStorageKey]);

  useEffect(() => {
    let active = true;
    async function load() {
      setLoading(true);
      try {
        const [m, hist] = await Promise.all([
          fetchMatch(matchId),
          fetchChatHistory(matchId),
        ]);
        if (!active) return;
        setMatch(m);
        setMessages(hist);
      } catch (err) {
        if (active) setGeneralError(err.message || 'Failed to load chat.');
      } finally {
        if (active) setLoading(false);
      }
    }
    load();
    return () => {
      active = false;
    };
  }, [matchId]);

  const appendMessage = useCallback((msg) => {
    if (!msg) return;
    setMessages((prev) => {
      const id = msg.id || msg._id;
      if (prev.some((m) => (m.id || m._id) === id)) return prev;
      return [...prev, msg];
    });
  }, []);

  useMatchWebSocket(matchId, {
    onChat: appendMessage,
    onMatchState: (snapshot) => {
      if (snapshot) setMatch(snapshot);
    },
    enabled: !loading,
  });

  useEffect(() => {
    if (feedRef.current) {
      feedRef.current.scrollTop = feedRef.current.scrollHeight;
    }
  }, [messages, pendingMsg]);

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (sendingRef.current || retryRemainingSec > 0) return;
    const clean = text.trim();
    if (!clean) return;

    sendingRef.current = true;
    setModerationError('');
    setRateLimitError('');
    setGeneralError('');
    setSending(true);
    setText('');
    setPendingMsg({
      id: `pending-${Date.now()}`,
      userName: user?.name || 'You',
      text: clean,
      createdAt: new Date().toISOString(),
    });

    try {
      const saved = await sendChatMessage(matchId, clean);
      setPendingMsg(null);
      appendMessage(saved);
    } catch (err) {
      setPendingMsg(null);
      // Restore draft so user can edit and retry without retyping (unless they already typed new text)
      setText((current) => (current ? current : clean));
      if (err.status === 422) {
        setModerationError(
          err.message || 'Your message was rejected by automated moderation for abusive language.'
        );
      } else if (err.status === 429) {
        const retryMs = Number(err.data?.retryAfterMs) || 10_000;
        const sec = Math.max(1, Math.ceil(retryMs / 1000));
        setRetryRemainingSec(sec);
        if (retryStorageKey) {
          try {
            sessionStorage.setItem(retryStorageKey, String(Date.now() + retryMs));
          } catch {
            // ignore storage errors
          }
        }
        setRateLimitError(
          err.message || `Rate limit reached. Maximum 5 messages per 10 seconds. Try again in ${sec}s.`
        );
      } else {
        setGeneralError(err.message || 'Could not send message.');
      }
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  };

  const battingTeam = match?.battingTeam === 'teamB' ? match?.teamB : match?.teamA;
  const bowlingTeam = match?.battingTeam === 'teamB' ? match?.teamA : match?.teamB;

  return (
    <FanLayout title="Live Match Chat">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-gutter-md">
        <div>
          <h1 className="font-headline text-headline-lg text-on-surface">Live Match Chat</h1>
          <p className="font-body text-body-md text-on-surface-variant">
            Discuss every ball in real time with AI moderation and spam protection.
          </p>
        </div>
        <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-surface-container border border-outline text-primary font-label text-label-sm whitespace-nowrap self-start md:self-auto">
          <span className="w-2 h-2 rounded-full bg-primary" />
          <span>Moderation Active</span>
        </span>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-gutter-lg items-start">
        {/* Main Chat Panel */}
        <section className="lg:col-span-2 bg-surface-container border border-outline-variant rounded-md flex flex-col overflow-hidden">
          <div className="px-gutter-lg py-gutter-md bg-surface-container-high border-b border-outline flex flex-wrap items-center justify-between gap-gutter-sm">
            <div className="flex items-center gap-gutter-sm">
              <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-primary-container text-on-primary-container font-label text-label-sm whitespace-nowrap shrink-0">
                <span className="w-1.5 h-1.5 rounded-full bg-primary" />
                <span>LIVE</span>
              </span>
              <h2 className="font-title text-title-lg text-on-surface">
                {match ? `${match.teamA?.name} vs ${match.teamB?.name}` : 'Match Chat Room'}
              </h2>
            </div>
            <span className="font-body text-body-sm text-on-surface-variant">
              {match?.venue || `Room: ${matchId}`}
            </span>
          </div>

          {/* Moderation Rejection Banner (HTTP 422) */}
          {moderationError && (
            <div
              role="alert"
              className="mx-gutter-lg mt-gutter-md px-gutter-md py-gutter-sm rounded-DEFAULT bg-error-container border border-error/40 text-on-error-container flex items-start gap-gutter-sm"
            >
              <IconAlert className="w-4 h-4 shrink-0 mt-0.5" />
              <div className="flex-1">
                <p className="font-label text-label-md">Message not sent (HTTP 422)</p>
                <p className="font-body text-body-sm opacity-90">{moderationError}</p>
              </div>
            </div>
          )}

          {/* Rate Limit Warning Banner (HTTP 429) */}
          {rateLimitError && (
            <div
              role="status"
              className="mx-gutter-lg mt-gutter-md px-gutter-md py-gutter-sm rounded-DEFAULT bg-secondary-container border border-secondary/40 text-on-secondary-container flex items-start gap-gutter-sm"
            >
              <IconClock className="w-4 h-4 shrink-0 mt-0.5" />
              <div className="flex-1">
                <p className="font-label text-label-md">Slow down (HTTP 429)</p>
                <p className="font-body text-body-sm opacity-90">{rateLimitError}</p>
              </div>
            </div>
          )}

          {generalError && (
            <div
              role="alert"
              className="mx-gutter-lg mt-gutter-md px-gutter-md py-gutter-sm rounded-DEFAULT bg-error-container border border-error/40 text-on-error-container font-body text-body-sm"
            >
              {generalError}
            </div>
          )}

          {/* Feed */}
          {loading ? (
            <div className="p-gutter-lg flex flex-col gap-gutter-md">
              <div className="flex items-start gap-gutter-sm animate-pulse">
                <div className="w-8 h-8 rounded-full bg-surface-container-high shrink-0" />
                <div className="flex-1 max-w-md h-16 rounded-md bg-surface-container-high" />
              </div>
              <p className="font-body text-body-sm text-on-surface-variant text-center">
                Loading live match messages...
              </p>
            </div>
          ) : messages.length === 0 && !pendingMsg ? (
            <div className="p-gutter-xl flex flex-col items-center justify-center text-center gap-gutter-sm min-h-[300px]">
              <div className="w-11 h-11 rounded-full bg-surface-container-high border border-outline-variant flex items-center justify-center text-on-surface-variant">
                <IconChat className="w-5 h-5" />
              </div>
              <h3 className="font-title text-title-md text-on-surface">No messages yet</h3>
              <p className="font-body text-body-sm text-on-surface-variant max-w-sm">
                Be the first fan to share your take on the match.
              </p>
            </div>
          ) : (
            <div
              ref={feedRef}
              role="log"
              aria-live="polite"
              aria-label="Live match chat messages"
              className="p-gutter-lg flex flex-col gap-gutter-md max-h-[460px] overflow-y-auto"
            >
              {messages.map((m) => {
                const isOwn = user && m.userId === user.id;
                return isOwn ? (
                  <div key={m.id || m._id} className="flex items-start justify-end gap-gutter-sm">
                    <div className="flex-1 max-w-xl bg-primary-container/25 border border-primary/40 rounded-md px-gutter-md py-gutter-sm">
                      <div className="flex items-center justify-between gap-gutter-sm">
                        <span className="font-label text-label-md text-primary">
                          {m.userName} (You)
                        </span>
                        <span className="font-mono text-mono-sm text-on-surface-variant tabular-nums">
                          {formatTime(m.createdAt)}
                        </span>
                      </div>
                      <p className="font-body text-body-md text-on-surface mt-1 break-words">
                        {m.text}
                      </p>
                    </div>
                    <div className="w-8 h-8 rounded-full bg-primary text-on-primary font-label text-label-sm flex items-center justify-center shrink-0">
                      {getInitials(m.userName)}
                    </div>
                  </div>
                ) : (
                  <div key={m.id || m._id} className="flex items-start gap-gutter-sm">
                    <div className="w-8 h-8 rounded-full bg-surface-container-high border border-outline text-on-surface font-label text-label-sm flex items-center justify-center shrink-0">
                      {getInitials(m.userName)}
                    </div>
                    <div className="flex-1 max-w-xl bg-surface-container-high border border-outline-variant rounded-md px-gutter-md py-gutter-sm">
                      <div className="flex items-center justify-between gap-gutter-sm">
                        <span className="font-label text-label-md text-on-surface">
                          {m.userName}
                        </span>
                        <span className="font-mono text-mono-sm text-on-surface-variant tabular-nums">
                          {formatTime(m.createdAt)}
                        </span>
                      </div>
                      <p className="font-body text-body-md text-on-surface-variant mt-1 break-words">
                        {m.text}
                      </p>
                    </div>
                  </div>
                );
              })}
              {pendingMsg && (
                <div
                  key={pendingMsg.id}
                  aria-live="polite"
                  className="flex items-start justify-end gap-gutter-sm opacity-75"
                >
                  <div className="flex-1 max-w-xl bg-primary-container/15 border border-primary/30 border-dashed rounded-md px-gutter-md py-gutter-sm">
                    <div className="flex items-center justify-between gap-gutter-sm">
                      <span className="font-label text-label-md text-primary">
                        {pendingMsg.userName} (Sending...)
                      </span>
                      <span className="font-mono text-mono-sm text-secondary tabular-nums">
                        Checking...
                      </span>
                    </div>
                    <p className="font-body text-body-md text-on-surface mt-1 break-words">
                      {pendingMsg.text}
                    </p>
                  </div>
                  <div className="w-8 h-8 rounded-full bg-primary/70 text-on-primary font-label text-label-sm flex items-center justify-center shrink-0">
                    {getInitials(pendingMsg.userName)}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Input */}
          <div className="p-gutter-md bg-surface-container-low border-t border-outline-variant flex flex-col gap-gutter-sm">
            <form className="flex items-center gap-gutter-sm" onSubmit={handleSubmit}>
              <input
                type="text"
                aria-label="Write a chat message"
                maxLength={200}
                value={text}
                onChange={(e) => setText(e.target.value)}
                placeholder="Write a message about the match..."
                className="flex-1 min-w-0 px-3.5 py-2.5 rounded-DEFAULT bg-surface-container-high border border-outline text-on-surface placeholder-on-surface-variant font-body text-body-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus:border-primary"
              />
              <button
                type="submit"
                disabled={sending || retryRemainingSec > 0 || !text.trim()}
                className="px-gutter-md py-2.5 rounded-DEFAULT bg-primary text-on-primary font-label text-label-lg hover:opacity-90 transition-opacity duration-state-change whitespace-nowrap shrink-0 disabled:opacity-50"
              >
                {sending
                  ? 'Checking...'
                  : retryRemainingSec > 0
                  ? `Wait ${retryRemainingSec}s`
                  : 'Send'}
              </button>
            </form>
            <div className="flex flex-wrap items-center justify-between gap-gutter-sm">
              <span className="font-body text-body-sm text-on-surface-variant">
                Messages are AI-moderated before appearing in the room.
              </span>
              <span
                className={`font-mono text-mono-sm tabular-nums ${
                  text.length >= 180 ? 'text-secondary' : 'text-on-surface-variant'
                }`}
              >
                {text.length} / 200
              </span>
            </div>
          </div>
        </section>

        {/* Right Sidebar */}
        <aside className="flex flex-col gap-gutter-md">
          {match && (
            <section className="bg-surface-container border border-outline-variant rounded-md p-gutter-md flex flex-col gap-gutter-md">
              <div className="flex items-center justify-between gap-gutter-sm">
                <span className="font-label text-label-sm text-on-surface-variant">
                  CURRENT MATCH
                </span>
                <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-primary-container text-on-primary-container font-label text-label-sm">
                  <span className="w-1.5 h-1.5 rounded-full bg-primary" />
                  <span>{match.status.toUpperCase()}</span>
                </span>
              </div>
              <div className="flex items-center justify-between">
                <div>
                  <p className="font-title text-title-md text-on-surface">{battingTeam?.name}</p>
                  <p className="font-body text-body-sm text-on-surface-variant">
                    vs {bowlingTeam?.name}
                  </p>
                </div>
                <div className="text-right">
                  <p className="font-mono text-mono-lg text-on-surface tabular-nums">
                    {match.score}/{match.wickets}
                  </p>
                  <p className="font-mono text-mono-sm text-primary tabular-nums">
                    {formatOvers(match.legalBalls)} ov
                  </p>
                </div>
              </div>
              <Link
                to={`/matches/${matchId}`}
                className="w-full text-center px-gutter-md py-2 rounded-DEFAULT bg-surface-container-high border border-outline text-on-surface font-label text-label-md hover:border-primary transition-colors duration-state-change"
              >
                Open Live Match Centre
              </Link>
            </section>
          )}

          <section className="bg-surface-container border border-outline-variant rounded-md p-gutter-md flex flex-col gap-gutter-sm">
            <h2 className="font-title text-title-md text-on-surface">Chat Guidelines</h2>
            <ul className="flex flex-col gap-2 font-body text-body-sm text-on-surface-variant">
              <li className="flex items-start gap-2">
                <span className="w-1.5 h-1.5 rounded-full bg-primary mt-1.5 shrink-0" />
                <span>Be respectful to fellow fans and players.</span>
              </li>
              <li className="flex items-start gap-2">
                <span className="w-1.5 h-1.5 rounded-full bg-primary mt-1.5 shrink-0" />
                <span>Abusive messages are blocked (HTTP 422) and never stored.</span>
              </li>
              <li className="flex items-start gap-2">
                <span className="w-1.5 h-1.5 rounded-full bg-primary mt-1.5 shrink-0" />
                <span>Keep discussion focused on the live match.</span>
              </li>
            </ul>
          </section>

          <section className="bg-surface-container border border-outline-variant rounded-md p-gutter-md flex flex-col gap-1">
            <div className="flex items-center gap-gutter-sm">
              <IconClock className="w-4 h-4 text-secondary shrink-0" />
              <h2 className="font-title text-title-md text-on-surface">Rate Limit</h2>
            </div>
            <p className="font-body text-body-sm text-on-surface-variant mt-1">
              Maximum 5 messages per user in 10 seconds · Max 200 characters per message.
            </p>
          </section>
        </aside>
      </div>
    </FanLayout>
  );
}
