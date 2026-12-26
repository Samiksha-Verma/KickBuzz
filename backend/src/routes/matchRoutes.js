const express = require('express');
const Match = require('../models/Match');
const Ball = require('../models/Ball');
const HttpError = require('../utils/httpError');
const { formatBallEvent } = require('../services/scoringService');
const { formatOvers, calculateRunRate, getCurrentOverIndex } = require('../utils/cricket');
const { authenticate } = require('../middleware/authenticate');
const { authorizeAdmin } = require('../middleware/authorizeAdmin');
const { enforceChatRateLimit } = require('../middleware/rateLimiter');
const predictionService = require('../services/predictionService');
const leaderboardService = require('../services/leaderboardService');
const chatService = require('../services/chatService');
const commentaryService = require('../services/commentaryService');
const {
  askMatch,
  getConversationHistory,
  clearConversationHistory,
} = require('../services/askMatchService');
const { getInningsSummary, getOrGenerateInningsSummary } = require('../services/summaryService');
const { simulatorService } = require('../services/simulatorService');

const router = express.Router();

/**
 * Helper to enrich a match document with derived display fields
 * while preserving all original fields.
 */
function enrichMatch(doc) {
  const m = typeof doc.toJSON === 'function' ? doc.toJSON() : { ...doc, id: doc._id };
  const maxLegalBalls = (m.maxOvers || 20) * 6;
  const remainingBalls = Math.max(0, maxLegalBalls - (m.legalBalls || 0));
  const requiredRuns =
    m.currentInnings === 2 && m.target !== null && m.target !== undefined
      ? Math.max(0, m.target - (m.score || 0))
      : null;

  return {
    ...m,
    id: m._id,
    overs: formatOvers(m.legalBalls),
    runRate: calculateRunRate(m.score, m.legalBalls),
    currentOverIndex: getCurrentOverIndex(m.legalBalls),
    requiredRuns,
    remainingBalls,
    requiredRunRate:
      requiredRuns !== null && remainingBalls > 0
        ? ((requiredRuns / remainingBalls) * 6).toFixed(2)
        : null,
    isSimulatorRunning: simulatorService.isRunning(m._id),
    teamA: m.teamA
      ? {
        ...m.teamA,
        overs: formatOvers(m.teamA.legalBalls),
        runRate: calculateRunRate(m.teamA.score, m.teamA.legalBalls),
      }
      : m.teamA,
    teamB: m.teamB
      ? {
        ...m.teamB,
        overs: formatOvers(m.teamB.legalBalls),
        runRate: calculateRunRate(m.teamB.score, m.teamB.legalBalls),
      }
      : m.teamB,
  };
}

// GET /api/matches
router.get('/', async (_req, res, next) => {
  try {
    // Exclude heavy scorecard/history arrays from list polling — full details stay on GET /api/matches/:id
    const matches = await Match.find()
      .select('-roster -battingStats -bowlingStats -fallOfWickets -completedCycles -__v')
      .sort({ status: 1, scheduledAt: -1 })
      .lean();
    // Strictly prioritize LIVE first, then UPCOMING, then COMPLETED
    const order = { live: 0, upcoming: 1, completed: 2 };
    const sorted = matches
      .map(enrichMatch)
      .sort((a, b) => {
        const diff = (order[a.status] ?? 9) - (order[b.status] ?? 9);
        if (diff !== 0) return diff;
        if (a.isSimulatorRunning !== b.isSimulatorRunning) {
          return a.isSimulatorRunning ? -1 : 1;
        }
        if (a._id === 'demo') return -1;
        if (b._id === 'demo') return 1;
        return new Date(b.updatedAt || 0) - new Date(a.updatedAt || 0);
      });
    res.json({ matches: sorted });
  } catch (err) {
    next(err);
  }
});

// GET /api/matches/:id
router.get('/:id', async (req, res, next) => {
  try {
    const match = await Match.findById(req.params.id).select('-__v').lean();
    if (!match) throw new HttpError(404, 'Match not found');
    res.json({ match: enrichMatch(match) });
  } catch (err) {
    next(err);
  }
});

// GET /api/matches/:id/balls?since=<seq>&limit=<n>
router.get('/:id/balls', async (req, res, next) => {
  try {
    const matchId = req.params.id;
    const match = await Match.findById(matchId).select('_id completedCycles').lean();
    if (!match) throw new HttpError(404, 'Match not found');

    const rawSince = req.query.since;
    let since;
    if (rawSince === undefined || rawSince === '') {
      // Default to active cycle start sequence so fresh loads never download thousands of old demo balls
      const cycles = Array.isArray(match.completedCycles) ? match.completedCycles : [];
      since = cycles.length > 0 ? Number(cycles[cycles.length - 1]?.endSeq) || 0 : 0;
    } else {
      const sinceStr = String(rawSince).trim();
      if (!/^\d+$/.test(sinceStr)) {
        throw new HttpError(400, 'since query parameter must be a non-negative integer');
      }
      since = Number.parseInt(sinceStr, 10);
    }

    const rawLimit = req.query.limit;
    let limit = null;
    if (rawLimit !== undefined && rawLimit !== '') {
      const limitStr = String(rawLimit).trim();
      if (!/^\d+$/.test(limitStr) || Number.parseInt(limitStr, 10) < 1) {
        throw new HttpError(400, 'limit query parameter must be a positive integer');
      }
      limit = Math.min(1000, Number.parseInt(limitStr, 10));
    }

    let query = Ball.find({
      matchId,
      seq: { $gt: since },
    }).sort({ seq: 1 });
    if (limit !== null) {
      query = query.limit(limit);
    }

    const ballDocs = await query.lean();
    const balls = ballDocs.map(formatBallEvent);
    res.json({ balls });
  } catch (err) {
    next(err);
  }
});

// GET /api/matches/:id/commentaries?since=<seq>&limit=<n>
router.get('/:id/commentaries', async (req, res, next) => {
  try {
    const matchId = req.params.id;
    const rawSince = req.query.since;
    let since = 0;
    if (rawSince === undefined || rawSince === '') {
      // Default to active cycle start sequence so fresh loads never pull thousands of old demo commentaries
      const match = await Match.findById(matchId).select('_id completedCycles').lean();
      if (!match) throw new HttpError(404, 'Match not found');
      const cycles = Array.isArray(match.completedCycles) ? match.completedCycles : [];
      since = cycles.length > 0 ? Number(cycles[cycles.length - 1]?.endSeq) || 0 : 0;
    } else {
      const sinceStr = String(rawSince).trim();
      if (!/^\d+$/.test(sinceStr)) {
        throw new HttpError(400, 'since query parameter must be a non-negative integer');
      }
      since = Number.parseInt(sinceStr, 10);
    }

    const rawLimit = req.query.limit;
    let limit = null;
    if (rawLimit !== undefined && rawLimit !== '') {
      const limitStr = String(rawLimit).trim();
      if (!/^\d+$/.test(limitStr) || Number.parseInt(limitStr, 10) < 1) {
        throw new HttpError(400, 'limit query parameter must be a positive integer');
      }
      limit = Math.min(1000, Number.parseInt(limitStr, 10));
    }

    const commentaries = await commentaryService.getCommentaries(matchId, { since, limit });
    res.json({ commentaries });
  } catch (err) {
    next(err);
  }
});

// GET /api/matches/:id/predictions
router.get('/:id/predictions', authenticate, async (req, res, next) => {
  try {
    const [predictions, predictionWindow] = await Promise.all([
      predictionService.getUserPredictions(req.params.id, req.user._id),
      predictionService.getPredictionWindow(req.params.id),
    ]);
    res.json({ predictions, predictionWindow });
  } catch (err) {
    next(err);
  }
});

// POST /api/matches/:id/predictions
router.post('/:id/predictions', authenticate, async (req, res, next) => {
  try {
    const { innings, over, bucket } = req.body || {};
    const prediction = await predictionService.submitPrediction({
      matchId: req.params.id,
      userId: req.user._id,
      innings,
      over,
      bucket,
    });
    res.status(201).json({ prediction });
  } catch (err) {
    next(err);
  }
});

// GET /api/matches/:id/leaderboard
router.get('/:id/leaderboard', async (req, res, next) => {
  try {
    const matchId = req.params.id;
    if (matchId !== 'all') {
      const match = await Match.findById(matchId).select('_id').lean();
      if (!match) throw new HttpError(404, 'Match not found');
    }
    const leaderboard = await leaderboardService.getLeaderboard(matchId);
    res.json({ leaderboard });
  } catch (err) {
    next(err);
  }
});

// GET /api/matches/:id/chat
router.get('/:id/chat', async (req, res, next) => {
  try {
    const match = await Match.findById(req.params.id).select('_id').lean();
    if (!match) throw new HttpError(404, 'Match not found');
    const messages = await chatService.getChatHistory(req.params.id);
    res.json({ messages });
  } catch (err) {
    next(err);
  }
});

// POST /api/matches/:id/chat
// Order: Authenticate -> Rate Limit (5 / 10s) -> Validate -> AI Moderation (422 if abusive) -> Persist -> Broadcast
router.post('/:id/chat', authenticate, enforceChatRateLimit, async (req, res, next) => {
  try {
    const { text } = req.body || {};
    const message = await chatService.postChatMessage({
      matchId: req.params.id,
      user: req.user,
      text,
    });
    res.status(201).json({ message });
  } catch (err) {
    next(err);
  }
});

// GET /api/matches/:id/ask/history — retrieve persisted conversation history for current user
router.get('/:id/ask/history', authenticate, async (req, res, next) => {
  try {
    const key = req.query.scope === 'global' ? 'global' : req.params.id;
    const messages = await getConversationHistory(req.user._id, key);
    res.json({ messages });
  } catch (err) {
    next(err);
  }
});

// DELETE /api/matches/:id/ask/history — clear conversation history for current user
router.delete('/:id/ask/history', authenticate, async (req, res, next) => {
  try {
    const key = req.query.scope === 'global' ? 'global' : req.params.id;
    await clearConversationHistory(req.user._id, key);
    res.json({ cleared: true });
  } catch (err) {
    next(err);
  }
});

// POST /api/matches/:id/ask
router.post('/:id/ask', authenticate, async (req, res, next) => {
  try {
    const { question, conversationKey } = req.body || {};
    const result = await askMatch(req.params.id, question, {
      userId: req.user._id,
      conversationKey: conversationKey || req.params.id,
    });
    res.json({
      answer: result.answer,
      intent: result.intent,
      resolvedMatchIds: result.resolvedMatchIds,
      language: result.language,
    });
  } catch (err) {
    next(err);
  }
});

// GET /api/matches/:id/summary?innings=<n>&cycle=<c> (read-only; never writes or calls Gemini)
router.get('/:id/summary', async (req, res, next) => {
  try {
    const innings = req.query.innings ? Number(req.query.innings) : 1;
    const cycle = req.query.cycle ? Number(req.query.cycle) : null;
    const summary = await getInningsSummary(req.params.id, innings, { cycle });
    res.json({ summary });
  } catch (err) {
    next(err);
  }
});

// POST /api/matches/:id/summary (regenerate on demand)
router.post('/:id/summary', authenticate, async (req, res, next) => {
  try {
    const innings = req.body?.innings ? Number(req.body.innings) : 1;
    const cycle = req.body?.cycle ? Number(req.body.cycle) : null;
    const summary = await getOrGenerateInningsSummary(req.params.id, innings, {
      cycle,
      force: true,
    });
    res.json({ summary });
  } catch (err) {
    next(err);
  }
});

// POST /api/matches/:id/simulate — Admin-only simulator control
router.post('/:id/simulate', authenticate, authorizeAdmin, async (req, res, next) => {
  try {
    const action = String(req.body?.action || 'start').toLowerCase();
    const intervalMs = req.body?.intervalMs;
    const autoResetOnComplete = req.body?.autoResetOnComplete;
    const matchId = req.params.id;

    let result;
    if (action === 'start' || action === 'resume') {
      result =
        matchId === 'demo'
          ? await simulatorService.ensureDemoRunning({ intervalMs })
          : await simulatorService.start(matchId, { intervalMs, autoResetOnComplete });
    } else if (action === 'pause' || action === 'stop') {
      if (matchId === 'demo') {
        throw new HttpError(
          403,
          'The mandatory always-live demo match simulator cannot be paused or stopped.'
        );
      }
      result =
        action === 'pause'
          ? await simulatorService.pause(matchId)
          : await simulatorService.stop(matchId);
    } else if (action === 'reset') {
      if (matchId === 'demo') {
        result = await simulatorService.reset(matchId, { preserveHistory: true });
        await simulatorService.ensureDemoRunning({ intervalMs });
      } else {
        result = await simulatorService.reset(matchId);
      }
    } else {
      throw new HttpError(400, 'Invalid simulator action. Allowed: start, pause, resume, stop, reset');
    }

    res.json(result);
  } catch (err) {
    next(err);
  }
});

module.exports = router;
module.exports.enrichMatch = enrichMatch;
