const { WebSocketServer } = require('ws');
const url = require('url');
const Match = require('../models/Match');
const Ball = require('../models/Ball');
const { formatBallEvent } = require('../services/scoringService');
const { matchSubscriptions } = require('./matchSubscriptions');

/**
 * Attach native WebSocket server to the HTTP server at the exact path `/ws`.
 * Required client URL: `/ws?matchId=<id>&since=<seq>`
 *
 * Implements the gap-free replay algorithm:
 *  1. Register client subscriber and enable replay buffering.
 *  2. Capture high-water sequence H from MongoDB.
 *  3. Replay persisted ball events where since < seq <= H ascending.
 *  4. Flush buffered live events where seq > H ascending.
 *  5. Deduplicate strictly by seq.
 *  6. Continue streaming live events and clean up on disconnect.
 */
function attachWebSocketServer(httpServer, { subscriptions = matchSubscriptions } = {}) {
  const wss = new WebSocketServer({
    server: httpServer,
    path: '/ws',
  });

  wss.on('connection', async (ws, req) => {
    let matchId = '';
    let clientState = null;

    try {
      const parsed = url.parse(req.url || '', true);
      matchId = String(parsed.query.matchId || '').trim();
      const rawSince = parsed.query.since;
      const sinceOmitted = rawSince === undefined || rawSince === '';
      let since = 0;

      if (!matchId) {
        ws.close(1008, 'Missing required matchId query parameter');
        return;
      }
      if (!sinceOmitted) {
        const sinceStr = String(rawSince).trim();
        if (!/^\d+$/.test(sinceStr)) {
          ws.close(1008, 'Invalid since query parameter');
          return;
        }
        since = Number.parseInt(sinceStr, 10);
      }

      const match = await Match.findById(matchId).select('_id lastSeq currentCycle score wickets legalBalls status currentInnings simulatorStatus target resultText teamA teamB battingTeam').lean();
      if (!match) {
        ws.close(1008, 'Match not found');
        return;
      }

      // STEP 1: Register subscriber and start buffering BEFORE querying replay range
      clientState = {
        ws,
        matchId,
        isReplaying: true,
        buffer: [],
        lastSentSeq: since,
      };
      subscriptions.subscribe(matchId, clientState);

      ws.on('close', () => {
        if (clientState) {
          clientState.buffer = [];
          subscriptions.unsubscribe(matchId, clientState);
        }
      });

      ws.on('error', () => {
        if (clientState) {
          clientState.buffer = [];
          subscriptions.unsubscribe(matchId, clientState);
        }
      });

      // STEP 2: Capture high-water sequence H after subscription is active
      const latestBall = await Ball.findOne({ matchId }).sort({ seq: -1 }).select('seq').lean();
      const highWaterSeq = latestBall ? latestBall.seq : 0;

      // When `since` is omitted on a fresh connect, start at the latest seq instead of dumping full history.
      // Explicit `since=0` preserves full replay contract.
      if (sinceOmitted) {
        since = highWaterSeq;
        clientState.lastSentSeq = highWaterSeq;
      }

      // Send current match metadata snapshot (informational)
      if (ws.readyState === 1) {
        const connectedPayload = {
          type: 'connected',
          matchId,
          since,
          highWaterSeq,
          currentCycle: match.currentCycle || 1,
        };
        if (since > highWaterSeq) {
          // Stale client cursor (e.g., manual reset of an ordinary match); realign safely
          connectedPayload.cursorReset = true;
          clientState.lastSentSeq = highWaterSeq;
        }
        ws.send(JSON.stringify(connectedPayload));
      }

      // STEP 3: Replay persisted events where since < seq <= H
      if (highWaterSeq > since) {
        const missedBalls = await Ball.find({
          matchId,
          seq: { $gt: since, $lte: highWaterSeq },
        })
          .sort({ seq: 1 })
          .lean();

        for (const ball of missedBalls) {
          if (ws.readyState !== 1) break;
          if (ball.seq <= clientState.lastSentSeq) continue;
          const event = formatBallEvent(ball);
          ws.send(JSON.stringify(event));
          clientState.lastSentSeq = ball.seq;
        }
      }

      // STEP 4: Flush buffered live events where seq > H in strict ascending seq order
      const buffered = clientState.buffer
        .filter((ev) => ev && typeof ev.seq === 'number' && ev.seq > highWaterSeq)
        .sort((a, b) => a.seq - b.seq);

      clientState.buffer = [];
      clientState.isReplaying = false;

      for (const ev of buffered) {
        if (ws.readyState !== 1) break;
        if (ev.seq <= clientState.lastSentSeq) continue;
        ws.send(JSON.stringify(ev));
        clientState.lastSentSeq = ev.seq;
      }
    } catch (err) {
      console.error('[WS] Connection error:', err.message);
      if (clientState && matchId) {
        clientState.buffer = [];
        subscriptions.unsubscribe(matchId, clientState);
      }
      if (ws.readyState === 1) {
        ws.close(1011, 'WebSocket initialization failed');
      }
    }
  });

  // Periodic heartbeat ping to clean up stale sockets
  const pingInterval = setInterval(() => {
    for (const ws of wss.clients) {
      if (ws.readyState === 1) {
        try {
          ws.ping();
        } catch (_err) {
          // ignore
        }
      }
    }
  }, 30_000);
  if (pingInterval.unref) pingInterval.unref();

  wss.on('close', () => {
    clearInterval(pingInterval);
  });

  return wss;
}

module.exports = { attachWebSocketServer };
