import React, { useState, useEffect } from 'react';
import { Link, useNavigate, useLocation } from 'react-router-dom';
import stadiumBg from '../assets/stadium-bg.png';
import { useAuth } from '../context/AuthContext';
import { fetchMatches } from '../services/matchService';
import { formatOvers } from '../utils/cricket';
import { IconBall, IconMail, IconLock, IconEye } from '../components/common/Icons';

export default function Login() {
  const { login } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [liveTicker, setLiveTicker] = useState('LIVE MATCH CENTRE · DEMO FEED READY');

  useEffect(() => {
    let active = true;
    fetchMatches()
      .then((matches) => {
        if (!active || !matches.length) return;
        const m = matches.find((x) => x.status === 'live') || matches[0];
        const batting = m.battingTeam === 'teamB' ? m.teamB : m.teamA;
        const bowling = m.battingTeam === 'teamB' ? m.teamA : m.teamB;
        setLiveTicker(
          `${m.status.toUpperCase()} · ${batting.shortName} ${m.score}/${m.wickets} (${formatOvers(
            m.legalBalls
          )} ov) vs ${bowling.shortName}`
        );
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    if (!email.trim() || !password) {
      setError('Please enter both your email and password.');
      return;
    }
    setSubmitting(true);
    try {
      const user = await login({ email: email.trim(), password });
      const redirectTo =
        location.state?.from?.pathname || (user.role === 'admin' ? '/admin' : '/');
      navigate(redirectTo, { replace: true });
    } catch (err) {
      setError(err.message || 'Login failed. Please check your credentials.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="bg-surface text-on-surface font-body min-h-screen flex flex-col justify-between">
      <main className="flex-1 flex items-center justify-center p-gutter-md lg:p-gutter-xl">
        <div className="w-full max-w-4xl bg-surface-container border border-outline-variant rounded-lg overflow-hidden shadow-2xl grid grid-cols-1 lg:grid-cols-2">
          {/* Left Section: Branding, Stadium Visual & Tagline */}
          <section className="bg-surface-container-low border-b lg:border-b-0 lg:border-r border-outline-variant p-gutter-lg lg:p-gutter-xl flex flex-col justify-between gap-gutter-lg">
            <div className="flex items-center justify-between gap-gutter-sm">
              <div className="flex items-center gap-gutter-sm">
                <div className="w-9 h-9 shrink-0 rounded-DEFAULT bg-primary-container border border-primary/30 flex items-center justify-center text-primary">
                  <IconBall className="w-5 h-5" />
                </div>
                <span className="font-headline text-headline-md text-on-surface">Krikbuzz</span>
                <span className="px-2 py-0.5 rounded-full bg-primary-container text-on-primary-container font-label text-label-sm whitespace-nowrap shrink-0">
                  LIVE
                </span>
              </div>
              <span className="px-2.5 py-1 rounded-full bg-secondary-container text-on-secondary-container font-label text-label-sm whitespace-nowrap shrink-0">
                MATCH CENTRE
              </span>
            </div>

            <div className="rounded-md overflow-hidden border border-outline bg-surface">
              <img
                src={stadiumBg}
                alt="Abstract night cricket stadium pitch and floodlights"
                className="w-full h-52 lg:h-64 object-cover"
              />
            </div>

            <div className="flex flex-col gap-gutter-sm">
              <p className="font-headline text-headline-md text-on-surface text-balance">
                Every Ball. Every Moment. Live.
              </p>
              <p className="font-body text-body-sm text-on-surface-variant text-pretty">
                Real-time ball-by-ball commentary, over predictions, fan chat, and AI match
                intelligence.
              </p>
              <div className="pt-gutter-xs flex items-center gap-gutter-sm">
                <span className="w-2 h-2 rounded-full bg-secondary shrink-0" />
                <span className="font-mono text-mono-sm text-on-surface-variant tabular-nums">
                  {liveTicker}
                </span>
              </div>
            </div>
          </section>

          {/* Right Section: Login Form */}
          <section className="p-gutter-lg lg:p-gutter-xl flex flex-col justify-center gap-gutter-lg">
            <header className="flex flex-col gap-gutter-xs">
              <h1 className="font-headline text-headline-lg text-on-surface">Welcome Back</h1>
              <p className="font-body text-body-md text-on-surface-variant">
                Sign in to follow every moment of the game.
              </p>
            </header>

            {error && (
              <div
                role="alert"
                className="px-gutter-md py-2.5 rounded-DEFAULT bg-error-container border border-error/40 text-on-error-container font-body text-body-sm"
              >
                {error}
              </div>
            )}

            <form className="flex flex-col gap-gutter-md" onSubmit={handleSubmit}>
              <label className="flex flex-col gap-1.5">
                <span className="font-label text-label-md text-on-surface">Email Address</span>
                <div className="relative flex items-center">
                  <span className="absolute left-3.5 text-on-surface-variant pointer-events-none">
                    <IconMail className="w-4 h-4" />
                  </span>
                  <input
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="fan@example.com"
                    inputMode="email"
                    autoComplete="email"
                    className="w-full pl-10 pr-3.5 py-2.5 rounded-DEFAULT bg-surface-container-high border border-outline text-on-surface placeholder-on-surface-variant font-body text-body-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus:border-primary"
                  />
                </div>
              </label>

              <label className="flex flex-col gap-1.5">
                <span className="font-label text-label-md text-on-surface">Password</span>
                <div className="relative flex items-center">
                  <span className="absolute left-3.5 text-on-surface-variant pointer-events-none">
                    <IconLock className="w-4 h-4" />
                  </span>
                  <input
                    type={showPassword ? 'text' : 'password'}
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Enter your password"
                    autoComplete="current-password"
                    className="w-full pl-10 pr-12 py-2.5 rounded-DEFAULT bg-surface-container-high border border-outline text-on-surface placeholder-on-surface-variant font-body text-body-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus:border-primary"
                  />
                  <button
                    type="button"
                    aria-label="Toggle password visibility"
                    onClick={() => setShowPassword((v) => !v)}
                    className="absolute right-0.5 w-11 h-11 min-w-[44px] min-h-[44px] flex items-center justify-center rounded-DEFAULT text-on-surface-variant hover:text-on-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                  >
                    <IconEye className="w-4 h-4" />
                  </button>
                </div>
              </label>

              <div className="flex items-center justify-between gap-gutter-sm">
                <label className="inline-flex items-center gap-gutter-sm cursor-pointer">
                  <input
                    type="checkbox"
                    defaultChecked
                    className="rounded-sm bg-surface-container-high border-outline text-primary focus:ring-primary"
                  />
                  <span className="font-body text-body-sm text-on-surface-variant">
                    Remember me
                  </span>
                </label>
                <span className="font-body text-body-sm text-on-surface-variant">
                  JWT Secured
                </span>
              </div>

              <button
                type="submit"
                disabled={submitting}
                className="w-full inline-flex items-center justify-center gap-gutter-sm px-gutter-md py-2.5 rounded-DEFAULT bg-primary text-on-primary font-label text-label-lg hover:opacity-90 transition-opacity duration-state-change focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-60"
              >
                <span>{submitting ? 'Signing In...' : 'Sign In'}</span>
              </button>
            </form>

            <footer className="text-center pt-gutter-md border-t border-outline-variant">
              <p className="font-body text-body-sm text-on-surface-variant">
                New to Krikbuzz Live?{' '}
                <Link to="/signup" className="font-label text-label-md text-primary hover:underline">
                  Create an account
                </Link>
              </p>
            </footer>
          </section>
        </div>
      </main>

      <footer className="py-gutter-md px-gutter-lg text-center">
        <p className="font-body text-body-sm text-on-surface-variant">
          Krikbuzz Live · Real-Time Cricket Analytics &amp; Fan Arena
        </p>
      </footer>
    </div>
  );
}
