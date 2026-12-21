export const ALLOWED_BUCKETS = ['0-5', '6-10', '11+'];

export function formatOvers(legalBalls) {
  const safe = Math.max(0, Math.floor(Number(legalBalls) || 0));
  return `${Math.floor(safe / 6)}.${safe % 6}`;
}

export function calculateRunRate(runs, legalBalls) {
  const safeBalls = Math.max(0, Math.floor(Number(legalBalls) || 0));
  if (safeBalls === 0) return '0.00';
  return ((Number(runs) || 0) / (safeBalls / 6)).toFixed(2);
}

export function getInitials(name = '') {
  const parts = String(name).trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'KB';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

export function formatBucketLabel(bucket) {
  if (bucket === '0-5') return '0–5 Runs';
  if (bucket === '6-10') return '6–10 Runs';
  if (bucket === '11+') return '11+ Runs';
  return bucket || '—';
}

export function formatTime(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
}

export function formatTimeWithSeconds(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toISOString().replace('T', ' ').slice(0, 19) + ' UTC';
}

export function getBallBadgeClass(ball) {
  if (ball.wicket?.isWicket || ball.displayLabel === 'W') {
    return 'bg-error-container border border-error/50 text-on-error-container';
  }
  if (ball.extras?.wide > 0 || ball.extras?.noBall > 0 || ball.extras?.bye > 0 || ball.extras?.legBye > 0) {
    return 'bg-info/15 border border-info/40 text-info';
  }
  if (ball.runsOffBat === 6) {
    return 'bg-secondary-container border border-secondary/50 text-on-secondary-container';
  }
  if (ball.runsOffBat === 4) {
    return 'bg-primary-container border border-primary/50 text-on-primary-container';
  }
  if (ball.runsOffBat === 0) {
    return 'bg-surface-container border border-outline text-on-surface-variant';
  }
  return 'bg-surface-container border border-outline text-on-surface';
}

export function groupBallsByOver(balls = [], inningsFilter = null) {
  const map = new Map();
  for (const b of balls) {
    if (inningsFilter !== null && b.innings !== inningsFilter) continue;
    const key = `${b.innings}-${b.over}`;
    if (!map.has(key)) {
      map.set(key, {
        innings: b.innings,
        over: b.over,
        overNumber: b.over + 1,
        bowler: b.bowler,
        runs: 0,
        wickets: 0,
        legalBalls: 0,
        balls: [],
      });
    }
    const g = map.get(key);
    g.runs += b.totalRuns || 0;
    if (b.wicket?.isWicket) g.wickets += 1;
    if (b.isLegal) g.legalBalls += 1;
    g.bowler = b.bowler || g.bowler;
    g.balls.push(b);
  }
  return Array.from(map.values()).sort((a, b) => b.innings - a.innings || b.over - a.over);
}
