import React, { useState, useEffect } from 'react';
import { NavLink, Link, useNavigate, useLocation } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { useMatchContext } from '../context/MatchContext';
import { fetchLeaderboard } from '../services/predictionService';
import { getInitials } from '../utils/cricket';
import {
  IconBallSimple,
  IconHome,
  IconRadio,
  IconTarget,
  IconTrophy,
  IconChat,
  IconSparkles,
  IconFileText,
  IconArrowRight,
  IconMenu,
  IconLogout,
} from '../components/common/Icons';

export function FanLayout({ title = 'Match Dashboard', children }) {
  const { user, offlineUser, isAdmin, logout } = useAuth();
  const displayUser = user || offlineUser;
  const { matches, activeMatchId, liveMatches, setSelectedMatchId } = useMatchContext();
  const navigate = useNavigate();
  const location = useLocation();
  const hideMatchSelector =
    location.pathname === '/assistant' || location.pathname.startsWith('/assistant/');
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [userPoints, setUserPoints] = useState(0);

  const fanNav = [
    { to: '/', label: 'Home', icon: IconHome, end: true },
    {
      to: activeMatchId ? `/matches/${encodeURIComponent(activeMatchId)}` : '/',
      label: 'Live Matches',
      icon: IconRadio,
      badge: liveMatches.length > 0 ? liveMatches.length : null,
    },
    { to: '/predictions', label: 'Predictions', icon: IconTarget },
    { to: '/leaderboard', label: 'Leaderboard', icon: IconTrophy },
    { to: '/chat', label: 'Live Chat', icon: IconChat },
    { to: '/assistant', label: 'AI Match Assistant', icon: IconSparkles },
    { to: '/summary', label: 'Match Summary', icon: IconFileText },
  ];

  useEffect(() => {
    let active = true;
    async function loadPts() {
      if (!user || !activeMatchId) return;
      try {
        const board = await fetchLeaderboard(activeMatchId);
        const me = board.find((r) => r.userId === user.id);
        if (active) setUserPoints(me ? me.totalPoints : 0);
      } catch {
        // ignore quietly
      }
    }
    loadPts();
    const t = setInterval(loadPts, 10000);
    return () => {
      active = false;
      clearInterval(t);
    };
  }, [user, activeMatchId]);

  useEffect(() => {
    if (!sidebarOpen) return undefined;
    const onKey = (e) => {
      if (e.key === 'Escape') setSidebarOpen(false);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [sidebarOpen]);

  const handleLogout = () => {
    logout();
    navigate('/login');
  };

  return (
    <div className="bg-surface text-on-surface font-body min-h-screen flex flex-col">
      {/* Top Navigation Bar */}
      <header className="h-16 bg-surface-container border-b border-outline-variant sticky top-0 z-30 px-gutter-md lg:px-gutter-lg flex items-center justify-between gap-gutter-md">
        <div className="flex items-center gap-gutter-md">
          <button
            type="button"
            aria-label="Toggle navigation"
            aria-expanded={sidebarOpen}
            onClick={() => setSidebarOpen((v) => !v)}
            className="lg:hidden inline-flex items-center justify-center w-9 h-9 rounded-DEFAULT bg-surface-container-high border border-outline-variant text-on-surface"
          >
            <IconMenu className="w-5 h-5" />
          </button>
          <Link to="/" className="flex items-center gap-gutter-sm">
            <div className="w-8 h-8 rounded-DEFAULT bg-primary-container border border-primary/30 flex items-center justify-center text-primary">
              <IconBallSimple className="w-4 h-4" />
            </div>
            <span className="font-headline text-title-lg text-on-surface">Krikbuzz</span>
            <span className="px-2 py-0.5 rounded-full bg-primary-container text-on-primary-container font-label text-label-sm whitespace-nowrap shrink-0">
              LIVE
            </span>
          </Link>
          <span className="hidden md:inline-block h-5 w-px bg-outline-variant" />
          <span className="hidden md:inline-block font-title text-title-md text-on-surface-variant">
            {title}
          </span>
        </div>

        <div className="flex items-center gap-gutter-sm">
          {!hideMatchSelector && matches.length > 0 && (
            <select
              aria-label="Active match selector"
              value={activeMatchId}
              onChange={(e) => {
                setSelectedMatchId(e.target.value);
                if (window.location.pathname.startsWith('/matches/')) {
                  navigate(`/matches/${encodeURIComponent(e.target.value)}`);
                }
              }}
              className="hidden lg:block px-2.5 py-1.5 rounded-DEFAULT bg-surface-container-high border border-outline text-on-surface font-label text-label-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus:border-primary max-w-[220px]"
            >
              {matches.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.teamA?.shortName} vs {m.teamB?.shortName} · {m.status.toUpperCase()}
                </option>
              ))}
            </select>
          )}
          <button
            type="button"
            onClick={handleLogout}
            title="Sign out"
            className="inline-flex items-center gap-1.5 px-3 h-9 rounded-DEFAULT bg-surface-container-high text-on-surface-variant border border-outline-variant hover:border-outline hover:text-on-surface font-label text-label-sm transition-colors duration-state-change"
          >
            <IconLogout className="w-4 h-4" />
            <span className="hidden sm:inline">Sign Out</span>
          </button>
          <div className="flex items-center gap-gutter-sm pl-gutter-sm border-l border-outline-variant">
            <div className="w-8 h-8 rounded-full bg-primary-container text-on-primary-container font-label text-label-md flex items-center justify-center shrink-0">
              {getInitials(displayUser?.name || 'Fan')}
            </div>
            <div className="hidden sm:flex flex-col">
              <span className="font-label text-label-md text-on-surface leading-tight">
                {displayUser?.name || 'Fan'}
              </span>
              <span className="font-mono text-mono-sm text-primary tabular-nums leading-tight">
                {userPoints} pts
              </span>
            </div>
          </div>
        </div>
      </header>

      <div className="flex flex-1 min-h-0">
        {/* Fixed Left Sidebar (Fan) */}
        <aside
          className={`${
            sidebarOpen ? 'flex fixed inset-y-16 left-0 z-40 shadow-2xl' : 'hidden'
          } lg:flex lg:static w-60 bg-surface-container border-r border-outline-variant flex-col justify-between p-gutter-md shrink-0`}
        >
          <nav aria-label="Fan Navigation" className="flex flex-col gap-1">
            <span className="px-3 py-2 font-label text-label-sm text-on-surface-variant">
              MATCH CENTRE
            </span>
            {fanNav.map((item) => {
              const Icon = item.icon;
              return (
                <NavLink
                  key={item.to}
                  to={item.to}
                  end={item.end}
                  onClick={() => setSidebarOpen(false)}
                  className={({ isActive }) =>
                    isActive
                      ? 'flex items-center gap-gutter-sm px-3 py-2.5 rounded-DEFAULT bg-primary-container text-on-primary-container font-label text-label-lg'
                      : 'flex items-center gap-gutter-sm px-3 py-2.5 rounded-DEFAULT text-on-surface-variant hover:bg-surface-container-high hover:text-on-surface font-label text-label-lg transition-colors duration-state-change'
                  }
                >
                  <Icon className="w-4 h-4 shrink-0" />
                  <span className="flex-1">{item.label}</span>
                  {item.badge && (
                    <span className="px-1.5 py-0.5 rounded-full bg-primary text-on-primary font-mono text-[10px] leading-none tabular-nums">
                      {item.badge}
                    </span>
                  )}
                </NavLink>
              );
            })}
          </nav>

          {isAdmin && (
            <div className="pt-gutter-md border-t border-outline-variant flex flex-col gap-gutter-sm">
              <Link
                to="/admin"
                onClick={() => setSidebarOpen(false)}
                className="flex items-center justify-between px-3 py-2 rounded-DEFAULT bg-surface-container-high border border-outline text-on-surface-variant hover:text-on-surface font-label text-label-md transition-colors duration-state-change"
              >
                <span>Admin Console</span>
                <IconArrowRight className="w-4 h-4" />
              </Link>
            </div>
          )}
        </aside>

        {/* Mobile backdrop */}
        {sidebarOpen && (
          <div
            className="fixed inset-0 top-16 bg-surface/60 z-30 lg:hidden"
            onClick={() => setSidebarOpen(false)}
          />
        )}

        {/* Main Content */}
        <main className="flex-1 min-w-0 max-w-7xl mx-auto w-full p-gutter-md lg:p-gutter-lg flex flex-col gap-gutter-lg">
          {children}
        </main>
      </div>
    </div>
  );
}
