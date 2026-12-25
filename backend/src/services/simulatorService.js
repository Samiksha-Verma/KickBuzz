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
const { sendWicketNotificationAsync } = require('./pushNotificationService');
const { matchSubscriptions } = require('../websocket/matchSubscriptions');

const DEMO_MATCH_ID = 'demo';
const DEMO_INTERVAL_MS = 3000;
const DEFAULT_CYCLE_DELAY_MS = 10_000;
const MAX_STORED_CYCLES = 20;

/**
 * Tracks active simulator loops keyed by matchId.
 * Guarantees at most ONE active simulator loop per match.
 */
class SimulatorService {
  constructor() {
    /** @type {Map<string, { timer: NodeJS.Timeout, intervalMs: number, inFlight: boolean, tickPromise: Promise|null, startedAt: Date }>} */
    this.loops = new Map();
    /** @type {Map<string, { timer: NodeJS.Timeout, token: symbol }>} */
    this.pendingResets = new Map();
    /** @type {Map<string, Promise>} */
    this.opLocks = new Map();
    this.cycleDelayMs = DEFAULT_CYCLE_DELAY_MS;
  }

  /**
   * Per-match asynchronous operation mutex.
   * Serializes start(), pause(), stop(), reset(), and auto-reset execution for a match
   * while allowing different matches to run completely independently.
   * Always releases and prunes completed entries to prevent deadlocks and memory growth.
   */
  withOpLock(matchId, fn) {
    const prev = this.opLocks.get(matchId) || Promise.resolve();
    const next = prev.then(fn, fn);
    const tail = next.catch(() => {});
    this.opLocks.set(matchId, tail);
    tail.finally(() => {
      if (this.opLocks.get(matchId) === tail) {
        this.opLocks.delete(matchId);
      }
    });
    return next;
  }

  isRunning(matchId) {
    return this.loops.has(matchId);
  }

  getActiveMatchIds() {
    return Array.from(this.loops.keys());
  }

  clearPendingReset(matchId) {
    const entry = this.pendingResets.get(matchId);
    if (entry) {
      clearTimeout(entry.timer);
      this.pendingResets.delete(matchId);
    }
  }

  async _runTick(matchId, state) {
    try {
      const result = await recordDelivery(matchId);
      // If loop was stopped/reset while recordDelivery was awaiting, skip broadcasts/side-effects
      if (this.loops.get(matchId) !== state) {
        return;
      }
      if (result.skipped) {
        await this.withOpLock(matchId, () => this._stop(matchId, { fromTick: true }));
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

      // Lock open predictions for the over that just began (scoped to current cycle)
      const activeCycle = ballEvent.cycle || matchSnapshot.currentCycle || 1;
      lockPredictionsForOver(matchId, ballEvent.innings, ballEvent.over, activeCycle).catch((err) =>
        console.warn('[Simulator] Lock prediction error:', err.message)
      );

      // Trigger idempotent settlement if an over just completed (scoped to current cycle)
      if (completedOver !== null) {
        settleOver(matchId, completedOverInnings, completedOver, activeCycle)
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

      // Generate innings summary asynchronously on innings completion (idempotent per matchId+cycle+innings)
      if (inningsCompleted !== null) {
        getOrGenerateInningsSummary(matchId, inningsCompleted, {
          cycle: activeCycle,
          ifNotExists: true,
        }).catch((err) => console.warn('[Simulator] Summary generation error:', err.message));
      }

      // Trigger asynchronous, non-blocking Gemini commentary
      generateCommentaryAsync(ballEvent, matchSnapshot);

      // Trigger asynchronous, non-blocking browser push notifications on genuine wickets
      sendWicketNotificationAsync(ballEvent, matchSnapshot);

      if (matchCompleted) {
        const isDemo = matchId === DEMO_MATCH_ID;
        const shouldAutoReset = isDemo || Boolean(matchSnapshot.autoResetOnComplete);
        const intervalMs = state.intervalMs;
        await this.withOpLock(matchId, async () => {
          // Only stop/schedule if this tick's loop is still the active loop (not already stopped/reset)
          if (this.loops.get(matchId) === state) {
            await this._stop(matchId, { fromTick: true });
          }

          if (shouldAutoReset) {
            const fresh = await Match.findById(matchId)
              .select('status autoResetOnComplete')
              .lean();
            if (!fresh || (!isDemo && (!fresh.autoResetOnComplete || fresh.status !== 'completed'))) {
              return;
            }
            const delayMs = this.cycleDelayMs;
            console.log(
              `[Simulator] Match "${matchId}" completed. Starting next cycle in ${Math.round(delayMs / 1000)}s (preserving history & monotonic seq)...`
            );
            const token = Symbol('autoReset');
            const resetTimer = setTimeout(() => {
              this.withOpLock(matchId, async () => {
                const pending = this.pendingResets.get(matchId);
                // Abort if admin explicitly called stop/pause/reset/start (token cleared or replaced)
                if (!pending || pending.token !== token) return;
                this.pendingResets.delete(matchId);

                try {
                  const latest = await Match.findById(matchId)
                    .select('status autoResetOnComplete')
                    .lean();
                  if (!latest || (!isDemo && (latest.status !== 'completed' || !latest.autoResetOnComplete))) {
                    return;
                  }
                  await this._reset(matchId, { preserveHistory: true });
                  await this._start(matchId, { intervalMs, autoResetOnComplete: true });
                } catch (err) {
                  console.error(`[Simulator] Auto-cycle restart failed for "${matchId}":`, err.message);
                }
              }).catch((err) =>
                console.error(`[Simulator] Auto-cycle lock error for "${matchId}":`, err.message)
              );
            }, delayMs);
            if (resetTimer.unref) resetTimer.unref();
            this.pendingResets.set(matchId, { timer: resetTimer, token });
          }
        });
      }
    } catch (err) {
      console.error(`[Simulator] Tick error on match "${matchId}":`, err.message);
    }
  }

  tick(matchId) {
    const state = this.loops.get(matchId);
    if (!state || state.inFlight) return;
    state.inFlight = true;
    const promise = this._runTick(matchId, state).finally(() => {
      state.inFlight = false;
      if (state.tickPromise === promise) {
        state.tickPromise = null;
      }
    });
    state.tickPromise = promise;
    return promise;
  }

  async _start(matchId, { intervalMs, autoResetOnComplete } = {}) {
    this.clearPendingReset(matchId);

    const match = await Match.findById(matchId);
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
    if (matchId === DEMO_MATCH_ID) {
      match.autoStart = true;
      match.autoResetOnComplete = true;
    } else if (typeof autoResetOnComplete === 'boolean') {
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
      tickPromise: null,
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

  start(matchId, options = {}) {
    return this.withOpLock(matchId, () => this._start(matchId, options));
  }

  async _pause(matchId) {
    this.clearPendingReset(matchId);
    // Detach loop synchronously BEFORE any await so an in-flight _runTick()
    // sees (this.loops.get(matchId) !== state) and never blocks on opLock (prevents AB-BA deadlock).
    const loop = this.loops.get(matchId);
    if (loop) {
      clearInterval(loop.timer);
      this.loops.delete(matchId);
      if (loop.tickPromise) {
        await loop.tickPromise.catch(() => {});
      }
    }

    const match = await Match.findById(matchId);
    if (!match) {
      throw new HttpError(404, 'Match not found');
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

  pause(matchId) {
    return this.withOpLock(matchId, () => this._pause(matchId));
  }

  async _stop(matchId, { fromTick = false } = {}) {
    this.clearPendingReset(matchId);
    const loop = this.loops.get(matchId);
    if (loop) {
      clearInterval(loop.timer);
      this.loops.delete(matchId);
      if (!fromTick && loop.tickPromise) {
        await loop.tickPromise.catch(() => {});
      }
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

  stop(matchId) {
    return this.withOpLock(matchId, () => this._stop(matchId));
  }

  async _reset(matchId, { preserveHistory = false } = {}) {
    this.clearPendingReset(matchId);
    const loop = this.loops.get(matchId);
    if (loop) {
      clearInterval(loop.timer);
      this.loops.delete(matchId);
      // Wait for any in-flight tick to finish BEFORE modifying match records
      if (loop.tickPromise) {
        await loop.tickPromise.catch(() => {});
      }
    }

    const match = await Match.findById(matchId);
    if (!match) {
      throw new HttpError(404, 'Match not found');
    }

    const keepHistory = preserveHistory || matchId === DEMO_MATCH_ID;
    let preservedLastSeq = 0;

    if (keepHistory) {
      // Preserve ALL historical Ball, Commentary, Prediction, and InningsSummary records.
      // Never reuse or rewind sequence numbers across match cycles.
      const latestBall = await Ball.findOne({ matchId }).sort({ seq: -1 }).select('seq').lean();
      preservedLastSeq = Math.max(match.lastSeq || 0, latestBall ? latestBall.seq : 0);

      const currentCycle = match.currentCycle || 1;
      const hadActivity =
        match.status === 'completed' ||
        (match.legalBalls || 0) > 0 ||
        (match.score || 0) > 0 ||
        (match.teamA?.score || 0) > 0 ||
        (match.teamB?.score || 0) > 0;

      if (hadActivity) {
        const cycles = Array.isArray(match.completedCycles) ? [...match.completedCycles] : [];
        cycles.push({
          cycle: currentCycle,
          teamA: {
            name: match.teamA?.name || '',
            shortName: match.teamA?.shortName || '',
            score: match.teamA?.score || 0,
            wickets: match.teamA?.wickets || 0,
            legalBalls: match.teamA?.legalBalls || 0,
          },
          teamB: {
            name: match.teamB?.name || '',
            shortName: match.teamB?.shortName || '',
            score: match.teamB?.score || 0,
            wickets: match.teamB?.wickets || 0,
            legalBalls: match.teamB?.legalBalls || 0,
          },
          resultText: match.resultText || 'Completed',
          endSeq: preservedLastSeq,
          completedAt: new Date(),
        });
        match.completedCycles = cycles.slice(-MAX_STORED_CYCLES);
        match.currentCycle = currentCycle + 1;
        match.markModified('completedCycles');
      } else {
        match.currentCycle = currentCycle;
      }
    } else {
      await Promise.all([
        Ball.deleteMany({ matchId }),
        Commentary.deleteMany({ matchId }),
        Prediction.deleteMany({ matchId }),
        InningsSummary.deleteMany({ matchId }),
      ]);
      match.currentCycle = 1;
      match.completedCycles = [];
    }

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
    match.lastSeq = preservedLastSeq;
    match.lastBallAt = keepHistory ? match.lastBallAt : null;
    match.simulatorStatus = 'stopped';
    if (matchId === DEMO_MATCH_ID) {
      match.autoStart = true;
      match.autoResetOnComplete = true;
    }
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
      message: keepHistory
        ? `Match ${matchId} advanced to cycle ${match.currentCycle} (history preserved, lastSeq=${match.lastSeq})`
        : `Match ${matchId} reset successfully and ready for live simulation`,
    };
  }

  reset(matchId, options = {}) {
    return this.withOpLock(matchId, () => this._reset(matchId, options));
  }

  /**
   * Idempotent startup / self-healing bootstrap for the mandatory always-live `demo` match.
   * Ensures exactly one `demo` document exists, enforces 3000ms auto-looping config,
   * advances to a new cycle if `completed` (preserving all history & monotonic seq),
   * and starts the simulator if not already running.
   */
  ensureDemoRunning({ intervalMs = DEMO_INTERVAL_MS } = {}) {
    return this.withOpLock(DEMO_MATCH_ID, async () => {
      let demo = await Match.findById(DEMO_MATCH_ID);
      if (!demo) {
        try {
          const { buildDemoMatchDoc } = require('../seed/seed');
          demo = await Match.create(buildDemoMatchDoc());
        } catch (err) {
          if (err && err.code === 11000) {
            demo = await Match.findById(DEMO_MATCH_ID);
          } else {
            throw err;
          }
        }
      }

      if (!demo) {
        throw new Error('Failed to initialize mandatory demo match');
      }

      const safeInterval = Math.min(3000, Math.max(500, Number(intervalMs) || DEMO_INTERVAL_MS));

      if (!demo.autoStart || !demo.autoResetOnComplete || demo.simulatorIntervalMs !== safeInterval) {
        demo.autoStart = true;
        demo.autoResetOnComplete = true;
        demo.simulatorIntervalMs = safeInterval;
        await demo.save();
      }

      if (this.loops.has(DEMO_MATCH_ID)) {
        return {
          alreadyRunning: true,
          simulatorStatus: 'running',
          matchId: DEMO_MATCH_ID,
          currentCycle: demo.currentCycle || 1,
          intervalMs: this.loops.get(DEMO_MATCH_ID).intervalMs,
        };
      }

      if (demo.status === 'completed') {
        await this._reset(DEMO_MATCH_ID, { preserveHistory: true });
      }

      return this._start(DEMO_MATCH_ID, {
        intervalMs: safeInterval,
        autoResetOnComplete: true,
      });
    });
  }

  stopAll() {
    for (const [matchId, entry] of this.pendingResets.entries()) {
      clearTimeout(entry.timer);
      this.pendingResets.delete(matchId);
    }
    for (const [matchId, loop] of this.loops.entries()) {
      clearInterval(loop.timer);
      this.loops.delete(matchId);
    }
  }
}

const simulatorService = new SimulatorService();

module.exports = { simulatorService, DEMO_MATCH_ID, DEMO_INTERVAL_MS };
