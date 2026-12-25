const express = require('express');
const User = require('../models/User');
const Match = require('../models/Match');
const Ball = require('../models/Ball');
const Prediction = require('../models/Prediction');
const Chat = require('../models/Chat');
const Commentary = require('../models/Commentary');
const InningsSummary = require('../models/InningsSummary');
const HttpError = require('../utils/httpError');
const { authenticate } = require('../middleware/authenticate');
const { authorizeAdmin } = require('../middleware/authorizeAdmin');
const { matchSubscriptions } = require('../websocket/matchSubscriptions');
const { simulatorService } = require('../services/simulatorService');
const gemini = require('../services/geminiService');
const { enrichMatch } = require('./matchRoutes');

const router = express.Router();

// All admin routes require authentication AND admin role
router.use(authenticate, authorizeAdmin);

// GET /api/admin/overview
router.get('/overview', async (_req, res, next) => {
  try {
    const [
      totalUsers,
      totalMatches,
      liveMatches,
      upcomingMatches,
      completedMatches,
      totalBalls,
      totalPredictions,
      totalChats,
      recentUsers,
      recentBalls,
      matches,
    ] = await Promise.all([
      User.countDocuments(),
      Match.countDocuments(),
      Match.countDocuments({ status: 'live' }),
      Match.countDocuments({ status: 'upcoming' }),
      Match.countDocuments({ status: 'completed' }),
      Ball.countDocuments(),
      Prediction.countDocuments(),
      Chat.countDocuments({ moderationStatus: 'approved' }),
      User.find().sort({ createdAt: -1 }).limit(5).select('name email role createdAt').lean(),
      Ball.find().sort({ createdAt: -1 }).limit(6).lean(),
      Match.find().sort({ status: 1, updatedAt: -1 }).lean(),
    ]);

    const order = { live: 0, upcoming: 1, completed: 2 };
    const enrichedMatches = matches.map(enrichMatch).sort((a, b) => {
      const diff = (order[a.status] ?? 9) - (order[b.status] ?? 9);
      if (diff !== 0) return diff;
      if (a.isSimulatorRunning !== b.isSimulatorRunning) {
        return a.isSimulatorRunning ? -1 : 1;
      }
      if (a._id === 'demo') return -1;
      if (b._id === 'demo') return 1;
      return new Date(b.updatedAt || 0) - new Date(a.updatedAt || 0);
    });

    res.json({
      kpis: {
        totalUsers,
        totalMatches,
        liveMatches,
        upcomingMatches,
        completedMatches,
        activeWsConnections: matchSubscriptions.getClientCount(),
        totalBalls,
        totalPredictions,
        totalChats,
      },
      aiConfigured: gemini.isConfigured(),
      activeSimulators: simulatorService.getActiveMatchIds(),
      recentUsers: recentUsers.map((u) => ({
        id: String(u._id),
        name: u.name,
        email: u.email,
        role: u.role,
        createdAt: u.createdAt,
      })),
      recentBalls,
      matches: enrichedMatches,
    });
  } catch (err) {
    next(err);
  }
});

// POST /api/admin/matches
router.post('/matches', async (req, res, next) => {
  try {
    const {
      id,
      teamAName,
      teamAShort,
      teamBName,
      teamBShort,
      format = 'T20I',
      venue = 'Stadium',
      status = 'upcoming',
      scheduledAt,
      autoStart = true,
      autoResetOnComplete = false,
      maxOvers,
    } = req.body || {};

    if (!teamAName || !teamBName) {
      throw new HttpError(400, 'teamAName and teamBName are required');
    }

    const shortA = (teamAShort || teamAName.slice(0, 3)).toUpperCase().slice(0, 5);
    const shortB = (teamBShort || teamBName.slice(0, 3)).toUpperCase().slice(0, 5);
    const cleanId =
      (id && String(id).trim().toLowerCase().replace(/[^a-z0-9-_]/g, '-')) ||
      `${shortA.toLowerCase()}-${shortB.toLowerCase()}-${Date.now().toString(36)}`;

    const exists = await Match.findById(cleanId);
    if (exists) {
      throw new HttpError(409, `A match with ID "${cleanId}" already exists`);
    }

    const defaultOvers = format === 'ODI' ? 50 : format === 'Test' ? 50 : 20;
    const rosterA = Array.from({ length: 11 }, (_, i) => `${shortA} Batter ${i + 1}`);
    const rosterB = Array.from({ length: 11 }, (_, i) => `${shortB} Batter ${i + 1}`);
    const bowlersA = Array.from({ length: 4 }, (_, i) => `${shortA} Bowler ${i + 1}`);
    const bowlersB = Array.from({ length: 4 }, (_, i) => `${shortB} Bowler ${i + 1}`);

    const parsedSchedule = scheduledAt ? new Date(scheduledAt) : new Date();
    const safeSchedule = Number.isNaN(parsedSchedule.getTime()) ? new Date() : parsedSchedule;

    // Never allow manual creation of a 'live' match — matches become LIVE only when
    // the scheduler or simulator actually starts them at or after scheduledAt.
    const initialStatus = status === 'completed' ? 'completed' : 'upcoming';

    const match = await Match.create({
      _id: cleanId,
      name: `${teamAName.trim()} vs ${teamBName.trim()}`,
      format: ['T20I', 'ODI', 'Test', 'T20'].includes(format) ? format : 'T20I',
      venue: String(venue || 'Stadium').trim(),
      scheduledAt: safeSchedule,
      autoStart: Boolean(autoStart),
      autoResetOnComplete: Boolean(autoResetOnComplete),
      maxOvers: Number(maxOvers) || defaultOvers,
      status: initialStatus,
      teamA: { name: teamAName.trim(), shortName: shortA, score: 0, wickets: 0, legalBalls: 0 },
      teamB: { name: teamBName.trim(), shortName: shortB, score: 0, wickets: 0, legalBalls: 0 },
      currentInnings: 1,
      battingTeam: 'teamA',
      score: 0,
      wickets: 0,
      legalBalls: 0,
      lastSeq: 0,
      simulatorStatus: 'stopped',
      simulatorIntervalMs: 3000,
      roster: { teamA: rosterA, teamB: rosterB, bowlersA, bowlersB },
      currentPlayers: {
        striker: rosterA[0],
        nonStriker: rosterA[1],
        bowler: bowlersB[0],
        nextBatterIndex: 2,
      },
      battingStats: [],
      bowlingStats: [],
      fallOfWickets: [],
    });

    res.status(201).json({ match: enrichMatch(match) });
  } catch (err) {
    next(err);
  }
});

// PATCH /api/admin/matches/:id
router.patch('/matches/:id', async (req, res, next) => {
  try {
    const match = await Match.findById(req.params.id);
    if (!match) throw new HttpError(404, 'Match not found');

    const { teamAName, teamBName, format, venue, status, scheduledAt, autoStart, autoResetOnComplete, maxOvers } = req.body || {};

    if (teamAName) {
      match.teamA.name = String(teamAName).trim();
      match.markModified('teamA');
    }
    if (teamBName) {
      match.teamB.name = String(teamBName).trim();
      match.markModified('teamB');
    }
    if (teamAName || teamBName) {
      match.name = `${match.teamA.name} vs ${match.teamB.name}`;
    }
    if (format && ['T20I', 'ODI', 'Test', 'T20'].includes(format)) {
      match.format = format;
    }
    if (maxOvers !== undefined && Number(maxOvers) >= 1 && Number(maxOvers) <= 50) {
      match.maxOvers = Number(maxOvers);
    }
    if (venue !== undefined) {
      match.venue = String(venue).trim();
    }
    if (scheduledAt) {
      const parsed = new Date(scheduledAt);
      if (!Number.isNaN(parsed.getTime())) {
        match.scheduledAt = parsed;
      }
    }
    if (typeof autoStart === 'boolean') {
      match.autoStart = autoStart;
    }
    if (typeof autoResetOnComplete === 'boolean') {
      if (req.params.id === 'demo' && !autoResetOnComplete) {
        throw new HttpError(
          403,
          'The mandatory always-live demo match must keep automatic looping enabled.'
        );
      }
      match.autoResetOnComplete = autoResetOnComplete;
    }
    if (status && ['upcoming', 'live', 'completed'].includes(status)) {
      if (req.params.id === 'demo' && status !== 'live') {
        throw new HttpError(
          403,
          'The mandatory always-live demo match must remain live.'
        );
      }
      if (status === 'live' && match.status !== 'live') {
        throw new HttpError(
          400,
          'Manual Set Live is disabled. Matches become LIVE automatically when their scheduled time arrives or the simulator starts them.'
        );
      }
      if (status !== 'live') {
        // Always serialize stop behind any pending start/reset before saving final status
        await simulatorService.stop(match._id);
        match.simulatorStatus = 'stopped';
      }
      match.status = status;
    }

    await match.save();
    res.json({ match: enrichMatch(match) });
  } catch (err) {
    next(err);
  }
});

// DELETE /api/admin/matches/:id
router.delete('/matches/:id', async (req, res, next) => {
  try {
    const matchId = req.params.id;
    if (matchId === 'demo') {
      throw new HttpError(
        403,
        'The mandatory always-live demo match cannot be deleted.'
      );
    }
    const match = await Match.findById(matchId);
    if (!match) throw new HttpError(404, 'Match not found');

    // Always serialize stop behind any pending start/reset/auto-reset before deleting match data
    await simulatorService.stop(matchId);

    await Promise.all([
      Ball.deleteMany({ matchId }),
      Prediction.deleteMany({ matchId }),
      Chat.deleteMany({ matchId }),
      Commentary.deleteMany({ matchId }),
      InningsSummary.deleteMany({ matchId }),
      Match.deleteOne({ _id: matchId }),
    ]);

    res.json({ deleted: true, matchId, message: `Match "${match.name}" deleted successfully` });
  } catch (err) {
    next(err);
  }
});

// GET /api/admin/matches/:id/simulator
router.get('/matches/:id/simulator', async (req, res, next) => {
  try {
    const matchId = req.params.id;
    const match = await Match.findById(matchId);
    if (!match) throw new HttpError(404, 'Match not found');

    const [recentBalls, commentaryCount] = await Promise.all([
      Ball.find({ matchId }).sort({ seq: -1 }).limit(12).lean(),
      Commentary.countDocuments({ matchId, status: 'completed' }),
    ]);

    res.json({
      match: enrichMatch(match),
      isRunning: simulatorService.isRunning(matchId),
      wsClientCount: matchSubscriptions.getClientCount(matchId),
      commentaryCount,
      aiConfigured: gemini.isConfigured(),
      recentEvents: recentBalls,
    });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
