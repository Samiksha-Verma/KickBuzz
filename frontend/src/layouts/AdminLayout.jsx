import React, { useState, useEffect } from 'react';
import { NavLink, Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { getInitials } from '../utils/cricket';
import {
  IconBallSimple,
  IconLayoutGrid,
  IconCalendar,
  IconPlay,
  IconArrowRight,
  IconMenu,
} from '../components/common/Icons';

const adminNav = [
  { to: '/admin', label: 'Overview', icon: IconLayoutGrid, end: true },
  { to: '/admin/matches', label: 'Match Management', icon: IconCalendar },
  { to: '/admin/simulator', label: 'Simulator Control', icon: IconPlay },
];

export function AdminLayout({ title = 'Admin Dashboard', children }) {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);

  useEffect(() => {
    if (!sidebarOpen && !menuOpen) return undefined;
    const onKey = (e) => {
      if (e.key === 'Escape') {
        setSidebarOpen(false);
        setMenuOpen(false);
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [sidebarOpen, menuOpen]);

  const handleLogout = () => {
    logout();
    navigate('/login');
  };

  return (
    <div className="bg-surface text-on-surface font-body min-h-screen flex flex-col">
      {/* Top Navigation Bar (Admin Shell) */}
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
          <Link to="/admin" className="flex items-center gap-gutter-sm">
            <div className="w-8 h-8 rounded-DEFAULT bg-primary-container border border-primary/30 flex items-center justify-center text-primary">
              <IconBallSimple className="w-4 h-4" />
            </div>
            <span className="font-headline text-title-lg text-on-surface">Krikbuzz</span>
            <span className="px-2 py-0.5 rounded-full bg-secondary-container text-on-secondary-container font-label text-label-sm whitespace-nowrap shrink-0">
              ADMIN
            </span>
          </Link>
          <span className="hidden md:inline-block h-5 w-px bg-outline-variant" />
          <span className="hidden md:inline-block font-title text-title-md text-on-surface-variant">
            {title}
          </span>
        </div>

        <div className="flex items-center gap-gutter-sm">
          <div className="relative pl-gutter-sm border-l border-outline-variant">
            <button
              type="button"
              onClick={() => setMenuOpen((v) => !v)}
              aria-haspopup="true"
              aria-expanded={menuOpen}
              className="flex items-center gap-gutter-sm rounded-DEFAULT px-2 py-1 hover:bg-surface-container-high transition-colors duration-state-change"
            >
              <div className="w-8 h-8 rounded-full bg-secondary-container text-on-secondary-container font-label text-label-md flex items-center justify-center">
                {getInitials(user?.name || 'Admin')}
              </div>
              <div className="hidden sm:flex flex-col text-left">
                <span className="font-label text-label-md text-on-surface leading-tight">
                  {user?.name || 'Admin'}
                </span>
                <span className="font-body text-body-sm text-on-surface-variant leading-tight">
                  Admin
                </span>
              </div>
              <svg
                className="w-4 h-4 text-on-surface-variant hidden sm:block"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="m6 9 6 6 6-6" />
              </svg>
            </button>

            {menuOpen && (
              <div className="absolute right-0 mt-2 w-48 bg-surface-container-high border border-outline rounded-md shadow-lg py-1 z-40">
                <Link
                  to="/admin/matches"
                  onClick={() => setMenuOpen(false)}
                  className="block px-3.5 py-2 font-body text-body-sm text-on-surface hover:bg-surface-container"
                >
                  Match Management
                </Link>
                <Link
                  to="/admin/simulator"
                  onClick={() => setMenuOpen(false)}
                  className="block px-3.5 py-2 font-body text-body-sm text-on-surface hover:bg-surface-container"
                >
                  Simulator Control
                </Link>
                <div className="my-1 border-t border-outline-variant" />
                <Link
                  to="/"
                  onClick={() => setMenuOpen(false)}
                  className="block px-3.5 py-2 font-body text-body-sm text-primary hover:bg-surface-container"
                >
                  Back to Fan View
                </Link>
                <button
                  type="button"
                  onClick={handleLogout}
                  className="w-full text-left px-3.5 py-2 font-body text-body-sm text-error hover:bg-surface-container"
                >
                  Sign Out
                </button>
              </div>
            )}
          </div>
        </div>
      </header>

      <div className="flex flex-1 min-h-0">
        {/* Fixed Left Sidebar (Admin) */}
        <aside
          className={`${
            sidebarOpen ? 'flex fixed inset-y-16 left-0 z-40 shadow-2xl' : 'hidden'
          } lg:flex lg:static w-60 bg-surface-container border-r border-outline-variant flex-col justify-between p-gutter-md shrink-0`}
        >
          <nav aria-label="Admin Navigation" className="flex flex-col gap-1">
            <span className="px-3 py-2 font-label text-label-sm text-on-surface-variant">
              ADMINISTRATION
            </span>
            {adminNav.map((item) => {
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
                  <span>{item.label}</span>
                </NavLink>
              );
            })}
          </nav>

          <div className="pt-gutter-md border-t border-outline-variant flex flex-col gap-gutter-sm">
            <Link
              to="/"
              onClick={() => setSidebarOpen(false)}
              className="flex items-center justify-between px-3 py-2 rounded-DEFAULT bg-surface-container-high border border-outline text-on-surface-variant hover:text-on-surface font-label text-label-md transition-colors duration-state-change"
            >
              <span>Back to Fan View</span>
              <IconArrowRight className="w-4 h-4" />
            </Link>
          </div>
        </aside>

        {sidebarOpen && (
          <div
            className="fixed inset-0 top-16 bg-surface/60 z-30 lg:hidden"
            onClick={() => setSidebarOpen(false)}
          />
        )}

        <main className="flex-1 min-w-0 max-w-7xl mx-auto w-full p-gutter-md lg:p-gutter-lg flex flex-col gap-gutter-lg">
          {children}
        </main>
      </div>
    </div>
  );
}
