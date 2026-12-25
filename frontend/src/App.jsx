import React from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { AuthProvider } from './context/AuthContext';
import { MatchProvider } from './context/MatchContext';
import { ProtectedRoute } from './components/common/ProtectedRoute';

import Login from './pages/Login';
import Signup from './pages/Signup';
import Dashboard from './pages/Dashboard';
import LiveMatch from './pages/LiveMatch';
import Predictions from './pages/Predictions';
import Leaderboard from './pages/Leaderboard';
import LiveChat from './pages/LiveChat';
import MatchAssistant from './pages/MatchAssistant';
import MatchSummary from './pages/MatchSummary';
import AdminOverview from './pages/AdminOverview';
import MatchManagement from './pages/MatchManagement';
import SimulatorControl from './pages/SimulatorControl';

export default function App() {
  return (
    <AuthProvider>
      <MatchProvider>
        <BrowserRouter>
        <Routes>
          {/* Public Auth Routes */}
          <Route path="/login" element={<Login />} />
          <Route path="/signup" element={<Signup />} />

          {/* Authenticated Fan Routes */}
          <Route
            path="/"
            element={
              <ProtectedRoute>
                <Dashboard />
              </ProtectedRoute>
            }
          />
          <Route
            path="/matches/:id"
            element={
              <ProtectedRoute allowOfflineCachedMatch>
                <LiveMatch />
              </ProtectedRoute>
            }
          />
          <Route
            path="/predictions"
            element={
              <ProtectedRoute>
                <Predictions />
              </ProtectedRoute>
            }
          />
          <Route
            path="/leaderboard"
            element={
              <ProtectedRoute>
                <Leaderboard />
              </ProtectedRoute>
            }
          />
          <Route
            path="/chat"
            element={
              <ProtectedRoute>
                <LiveChat />
              </ProtectedRoute>
            }
          />
          <Route
            path="/assistant"
            element={
              <ProtectedRoute>
                <MatchAssistant />
              </ProtectedRoute>
            }
          />
          <Route
            path="/summary"
            element={
              <ProtectedRoute>
                <MatchSummary />
              </ProtectedRoute>
            }
          />

          {/* Admin-only Routes */}
          <Route
            path="/admin"
            element={
              <ProtectedRoute requireAdmin>
                <AdminOverview />
              </ProtectedRoute>
            }
          />
          <Route
            path="/admin/matches"
            element={
              <ProtectedRoute requireAdmin>
                <MatchManagement />
              </ProtectedRoute>
            }
          />
          <Route
            path="/admin/simulator"
            element={
              <ProtectedRoute requireAdmin>
                <SimulatorControl />
              </ProtectedRoute>
            }
          />

          {/* Fallback */}
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
        </BrowserRouter>
      </MatchProvider>
    </AuthProvider>
  );
}
