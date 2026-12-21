const Match = require('../models/Match');
const Ball = require('../models/Ball');
const Prediction = require('../models/Prediction');
const Commentary = require('../models/Commentary');
const InningsSummary = require('../models/InningsSummary');
const HttpError = require('../utils/httpError');
const env = require('../config/env');
const { recordDelivery } = require('./scoringService');
const { lockPredictionsForOver, settleOver } = require('./predictionService');
const { generateCommentaryAsync } = require('./commentaryService');
const { getOrGenerateInningsSummary } = require('./summaryService');
const { matchSubscriptions } = require('../websocket/matchSubscriptions');

/**
 * Tracks active simulator loops keyed by matchId.
 * Guarantees at most ONE active simulator loop per match.
 */
class SimulatorService {
  constructor() {
    /** @type {Map<string, { timer: NodeJS.Timeout, intervalMs: number, inFlight: boolean, startedAt: Date }>} */
    this.loops = new Map();
    /** @type {Map<string, NodeJS.Timeout>} */
    this.pendingResets = new Map();
  }

  isRunning(matchId) {
    return this.loops.has(matchId);
  }

  getActiveMatchIds() {
    return Array.from(this.loops.keys());
  }

  clearPendingReset(matchId) {
    const t = this.pendingResets.get(matchId);
    if (t) {
      clearTimeout(t);
      this.pendingResets.delete(matchId);
    }
  }

  async tick(matchId) {
    const state = this.loops.get(matchId);
    if (!state || state.inFlight) return;
    state.inFlight = true;

    try {
      const result = await recordDelivery(matchId);
      if (result.skipped) {
        await this.stop(matchId);
        return;
      }

      const {
        ballEvent,
        matchSnapshot,
        completedOver,
        completedOverInnings,
        inningsCompleted,
        matchCompleted,
      } = result;

      // Broadcast persisted ball event immediately (BEFORE AI commentary!)
      matchSubscriptions.broadcast(matchId, ballEvent);
      matchSubscriptions.broadcast(matchId, {
        type: 'match_state',
        matchId,
        match: matchSnapshot,
      });

      // Lock open predictions for the over that just began
      lockPredictionsForOver(matchId, ballEvent.innings, ballEvent.over).catch((err) =>
        console.warn('[Simulator] Lock prediction error:', err.message)
      );

      // Trigger idempotent settlement if an over just completed
      if (completedOver !== null) {
        settleOver(matchId, completedOverInnings, completedOver)
          .then((res) => {
            if (res.settledCount > 0) {
              matchSubscriptions.broadcast(matchId, {
                type: 'leaderboard_updated',
                matchId,
                innings: completedOverInnings,
                over: completedOver,
                actualRuns: res.actualRuns,
                actualBucket: res.actualBucket,
              });
            }
          })
          .catch((err) => console.warn('[Simulator] Over settlement error:', err.message));
      }

      // Generate innings summary asynchronously on innings completion
      if (inningsCompleted !== null) {
        getOrGenerateInningsSummary(matchId, inningsCompleted, { force: true }).catch((err) =>
          console.warn('[Simulator] Summary generation error:', err.message)
        );
      }

      // Trigger asynchronous, non-blocking Gemini commentary
      generateCommentaryAsync(ballEvent, matchSnapshot);

      if (matchCompleted) {
        const shouldAutoReset = Boolean(matchSnapshot.autoResetOnComplete);
        const intervalMs = state.intervalMs;
        await this.stop(matchId);

        if (shouldAutoReset) {
          console.log(
            `[Simulator] Match "${matchId}" completed. Auto-resetting and restarting in 10s...`
          );
          const resetTimer = setTimeout(async () => {
            this.pendingResets.delete(matchId);
            try {
              await this.reset(matchId);
              await this.start(matchId, { intervalMs, autoResetOnComplete: true });
            } catch (err) {
              console.error(`[Simulator] Auto-reset failed for "${matchId}":`, err.message);
            }
          }, 10_000);
          if (resetTimer.unref) resetTimer.unref();
          this.pendingResets.set(matchId, resetTimer);
        }
      }
    } catch (err) {
      console.error(`[Simulator] Tick error on match "${matchId}":`, err.message);
    } finally {
      if (state) state.inFlight = false;
    }
  }

  async start(matchId, { intervalMs, autoResetOnComplete } = {}) {
    this.clearPendingReset(matchId);

    let match = await Match.findById(matchId);
    if (!match) {
      throw new HttpError(404, 'Match not found');
    }

    // Completed matches must not be restarted by the simulator
    if (match.status === 'completed') {
      throw new HttpError(400, 'Cannot start simulator for a completed match.');
    }

    if (this.loops.has(matchId)) {
      if (typeof autoResetOnComplete === 'boolean') {
        match.autoResetOnComplete = autoResetOnComplete;
        await match.save();
      }
      return {
        alreadyRunning: true,
        simulatorStatus: 'running',
        matchId,
        intervalMs: this.loops.get(matchId).intervalMs,
        autoResetOnComplete: match.autoResetOnComplete,
        message: `Simulator is already running for match ${matchId}`,
      };
    }

    // Spec requires at least one new ball every 3 seconds
    const safeInterval = Math.min(
      3000,
      Math.max(500, Number(intervalMs) || match.simulatorIntervalMs || env.SIMULATOR_INTERVAL_MS || 3000)
    );

    match.status = 'live';
    match.simulatorStatus = 'running';
    match.simulatorIntervalMs = safeInterval;
    if (typeof autoResetOnComplete === 'boolean') {
      match.autoResetOnComplete = autoResetOnComplete;
    }
    await match.save();

    const timer = setInterval(() => {
      this.tick(matchId);
    }, safeInterval);

    this.loops.set(matchId, {
      timer,
      intervalMs: safeInterval,
      inFlight: false,
      startedAt: new Date(),
    });

    // Generate the first ball immediately so UI & clients get instant live feedback
    setImmediate(() => this.tick(matchId));

    matchSubscriptions.broadcast(matchId, {
      type: 'match_state',
      matchId,
      match: match.toJSON(),
    });

    return {
      alreadyRunning: false,
      simulatorStatus: 'running',
      matchId,
      intervalMs: safeInterval,
      autoResetOnComplete: match.autoResetOnComplete,
      message: `Simulator started for match ${matchId} (${safeInterval}ms interval)`,
    };
  }

  async pause(matchId) {
    this.clearPendingReset(matchId);
    const match = await Match.findById(matchId);
    if (!match) {
      throw new HttpError(404, 'Match not found');
    }

    const loop = this.loops.get(matchId);
    if (loop) {
      clearInterval(loop.timer);
      this.loops.delete(matchId);
    }

    match.simulatorStatus = 'paused';
    await match.save();

    matchSubscriptions.broadcast(matchId, {
      type: 'match_state',
      matchId,
      match: match.toJSON(),
    });

    return {
      simulatorStatus: 'paused',
      matchId,
      message: `Simulator paused for match ${matchId}`,
    };
  }

  async stop(matchId) {
    this.clearPendingReset(matchId);
    const loop = this.loops.get(matchId);
    if (loop) {
      clearInterval(loop.timer);
      this.loops.delete(matchId);
    }

    const match = await Match.findById(matchId);
    if (match) {
      match.simulatorStatus = 'stopped';
      await match.save();
      matchSubscriptions.broadcast(matchId, {
        type: 'match_state',
        matchId,
        match: match.toJSON(),
      });
    }

    return {
      simulatorStatus: 'stopped',
      matchId,
      message: `Simulator stopped for match ${matchId}`,
    };
  }

  async reset(matchId) {
    this.clearPendingReset(matchId);
    const loop = this.loops.get(matchId);
    if (loop) {
      clearInterval(loop.timer);
      this.loops.delete(matchId);
    }

    const match = await Match.findById(matchId);
    if (!match) {
      throw new HttpError(404, 'Match not found');
    }

    await Promise.all([
      Ball.deleteMany({ matchId }),
      Commentary.deleteMany({ matchId }),
      Prediction.deleteMany({ matchId }),
      InningsSummary.deleteMany({ matchId }),
    ]);

    const shortA = match.teamA?.shortName || 'TMA';
    const shortB = match.teamB?.shortName || 'TMB';
    const rosterA =
      match.roster?.teamA?.length >= 2
        ? match.roster.teamA
        : Array.from({ length: 11 }, (_, i) => `${shortA} Batter ${i + 1}`);
    const bowlersB =
      match.roster?.bowlersB?.length >= 1
        ? match.roster.bowlersB
        : Array.from({ length: 4 }, (_, i) => `${shortB} Bowler ${i + 1}`);

    match.status = 'live';
    match.currentInnings = 1;
    match.battingTeam = 'teamA';
    match.score = 0;
    match.wickets = 0;
    match.legalBalls = 0;
    match.target = null;
    match.resultText = null;
    match.lastSeq = 0;
    match.lastBallAt = null;
    match.simulatorStatus = 'stopped';
    match.teamA.score = 0;
    match.teamA.wickets = 0;
    match.teamA.legalBalls = 0;
    match.teamB.score = 0;
    match.teamB.wickets = 0;
    match.teamB.legalBalls = 0;
    match.currentPlayers = {
      striker: rosterA[0],
      nonStriker: rosterA[1],
      bowler: bowlersB[0],
      nextBatterIndex: 2,
    };
    match.battingStats = [
      { name: rosterA[0], runs: 0, balls: 0, fours: 0, sixes: 0, isOut: false, dismissalText: 'not out', innings: 1 },
      { name: rosterA[1], runs: 0, balls: 0, fours: 0, sixes: 0, isOut: false, dismissalText: 'not out', innings: 1 },
    ];
    match.bowlingStats = [
      { name: bowlersB[0], legalBalls: 0, maidens: 0, runsConceded: 0, wickets: 0, innings: 1 },
    ];
    match.fallOfWickets = [];
    match.markModified('teamA');
    match.markModified('teamB');
    match.markModified('currentPlayers');
    match.markModified('battingStats');
    match.markModified('bowlingStats');
    match.markModified('fallOfWickets');
    await match.save();

    matchSubscriptions.broadcast(matchId, {
      type: 'match_state',
      matchId,
      match: match.toJSON(),
    });

    return {
      simulatorStatus: 'stopped',
      matchId,
      match: match.toJSON(),
      message: `Match ${matchId} reset successfully and ready for live simulation`,
    };
  }

  stopAll() {
    for (const [matchId, t] of this.pendingResets.entries()) {
      clearTimeout(t);
      this.pendingResets.delete(matchId);
    }
    for (const [matchId, loop] of this.loops.entries()) {
      clearInterval(loop.timer);
      this.loops.delete(matchId);
    }
  }
}

const simulatorService = new SimulatorService();

module.exports = { simulatorService };
