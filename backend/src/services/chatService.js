const Chat = require('../models/Chat');
const Match = require('../models/Match');
const HttpError = require('../utils/httpError');
const { moderateMessage } = require('./moderationService');
const { matchSubscriptions } = require('../websocket/matchSubscriptions');

/**
 * Submit a chat message for a match.
 * Enforces moderation BEFORE persistence and broadcast.
 * Abusive messages return HTTP 422 and are NEVER stored or broadcast.
 */
async function postChatMessage({ matchId, user, text }) {
  const cleanText = typeof text === 'string' ? text.trim() : '';

  if (!cleanText) {
    throw new HttpError(400, 'Chat message text is required');
  }
  if (cleanText.length > 200) {
    throw new HttpError(400, 'Chat message must be 200 characters or fewer');
  }

  const match = await Match.findById(matchId).select('_id').lean();
  if (!match) {
    throw new HttpError(404, 'Match not found');
  }

  // Run moderation BEFORE persistence or broadcast
  const moderation = await moderateMessage(cleanText);
  if (moderation.isAbusive) {
    throw new HttpError(
      422,
      moderation.reason || 'Message rejected by moderation for abusive content',
      { moderated: true, source: moderation.source }
    );
  }

  // Persist accepted message ONLY
  const chatDoc = await Chat.create({
    matchId,
    userId: user._id,
    userName: user.name,
    text: cleanText,
    moderationStatus: 'approved',
  });

  const payload = {
    id: String(chatDoc._id),
    _id: String(chatDoc._id),
    matchId: chatDoc.matchId,
    userId: String(chatDoc.userId),
    userName: chatDoc.userName,
    text: chatDoc.text,
    moderationStatus: chatDoc.moderationStatus,
    createdAt: chatDoc.createdAt,
  };

  // Broadcast accepted message to match WS subscribers
  matchSubscriptions.broadcast(matchId, {
    type: 'chat',
    matchId,
    message: payload,
  });

  return payload;
}

async function getChatHistory(matchId, limit = 100) {
  const rows = await Chat.find({ matchId, moderationStatus: 'approved' })
    .sort({ createdAt: -1 })
    .limit(limit)
    .lean();
  return rows.reverse().map((r) => ({
    id: String(r._id),
    _id: String(r._id),
    matchId: r.matchId,
    userId: String(r.userId),
    userName: r.userName,
    text: r.text,
    moderationStatus: r.moderationStatus,
    createdAt: r.createdAt,
  }));
}

module.exports = {
  postChatMessage,
  getChatHistory,
};
