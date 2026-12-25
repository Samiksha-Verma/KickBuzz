import React from 'react';
import { Navigate, useLocation, useParams } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { loadScorecardSnapshot } from '../../utils/scorecardCache';

export function ProtectedRoute({
  children,
  requireAdmin = false,
  allowOfflineCachedMatch = false,
}) {
  const { isAuthenticated, isAdmin, authOffline, hasOfflineSession, loading } = useAuth();
  const location = useLocation();
  const params = useParams();

  if (loading) {
    return (
      <div className="min-h-screen bg-surface flex items-center justify-center">
        <div className="flex items-center gap-3 text-on-surface-variant font-label text-label-md">
          <span className="w-2.5 h-2.5 rounded-full bg-primary animate-pulse" />
          <span>Loading Krikbuzz Live...</span>
        </div>
      </div>
    );
  }

  if (!isAuthenticated) {
    // Allow viewing a previously cached public match scorecard offline
    // for a session whose JWT could not be verified solely due to connectivity.
    if (
      allowOfflineCachedMatch &&
      !requireAdmin &&
      authOffline &&
      hasOfflineSession &&
      params.id &&
      Boolean(loadScorecardSnapshot(params.id))
    ) {
      return children;
    }
    return <Navigate to="/login" state={{ from: location }} replace />;
  }

  if (requireAdmin && !isAdmin) {
    return <Navigate to="/" replace />;
  }

  return children;
}
