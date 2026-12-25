const Match = require('../models/Match');
const { simulatorService } = require('./simulatorService');

/**
 * Periodically checks for upcoming matches whose scheduledAt time has arrived
 * and automatically starts their simulator & transitions them to 'live'.
 */
class MatchSchedulerService {
  constructor() {
    this.timer = null;
    this.isChecking = false;
  }

  async checkScheduledMatches() {
    if (this.isChecking) return;
    this.isChecking = true;

    try {
      // Self-heal the mandatory always-live `demo` match if it is neither running nor waiting on its cycle timer.
      // Delegates to simulatorService.ensureDemoRunning() which is serialized via opLock so no duplicate loop can start.
      if (!simulatorService.isRunning('demo') && !simulatorService.pendingResets.has('demo')) {
        try {
          await simulatorService.ensureDemoRunning();
        } catch (err) {
          console.error('[Scheduler] Failed to recover mandatory demo match:', err.message);
        }
      }

      const now = new Date();
      const dueMatches = await Match.find({
        _id: { $ne: 'demo' },
        status: 'upcoming',
        autoStart: { $ne: false },
        scheduledAt: { $lte: now },
      })
        .select('_id name scheduledAt')
        .lean();

      for (const m of dueMatches) {
        if (!m.scheduledAt) continue;
        const scheduledMs = new Date(m.scheduledAt).getTime();
        if (Number.isNaN(scheduledMs) || scheduledMs > Date.now()) continue;
        if (simulatorService.isRunning(m._id)) continue;
        try {
          console.log(
            `[Scheduler] Auto-starting scheduled match "${m.name}" (${m._id}) scheduled for ${new Date(
              scheduledMs
            ).toISOString()}`
          );
          await simulatorService.start(m._id);
        } catch (err) {
          console.error(`[Scheduler] Failed to auto-start match "${m._id}":`, err.message);
        }
      }
    } catch (err) {
      console.error('[Scheduler] Poll error:', err.message);
    } finally {
      this.isChecking = false;
    }
  }

  start(intervalMs = 5000) {
    if (this.timer) return;
    this.timer = setInterval(() => {
      this.checkScheduledMatches();
    }, intervalMs);
    if (this.timer.unref) this.timer.unref();
    // Run an immediate check on startup
    setImmediate(() => this.checkScheduledMatches());
    console.log(`[Scheduler] Auto-start match scheduler active (checking every ${intervalMs / 1000}s)`);
  }

  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }
}

const schedulerService = new MatchSchedulerService();

module.exports = { schedulerService };
