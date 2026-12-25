const webPush = require('web-push');
const env = require('../config/env');
const PushSubscription = require('../models/PushSubscription');
const WicketNotificationLog = require('../models/WicketNotificationLog');
const HttpError = require('../utils/httpError');

let configuredSignature = null;
let sendFnOverride = null;

function isConfigured() {
  return Boolean(
    env.VAPID_PUBLIC_KEY &&
      env.VAPID_PRIVATE_KEY &&
      env.VAPID_SUBJECT &&
      !env.VAPID_PUBLIC_KEY.startsWith('replace_with_') &&
      !env.VAPID_PRIVATE_KEY.startsWith('replace_with_')
  );
}

function getPublicKey() {
  return isConfigured() ? env.VAPID_PUBLIC_KEY : null;
}

function ensureWebPushConfigured() {
  if (!isConfigured()) return false;
  const sig = `${env.VAPID_SUBJECT}|${env.VAPID_PUBLIC_KEY}|${env.VAPID_PRIVATE_KEY}`;
  if (configuredSignature !== sig) {
    webPush.setVapidDetails(env.VAPID_SUBJECT, env.VAPID_PUBLIC_KEY, env.VAPID_PRIVATE_KEY);
    configuredSignature = sig;
  }
  return true;
}

/**
 * Test hook to replace the external push provider boundary cleanly without
 * weakening production logic. Pass null to restore default `webPush.sendNotification`.
 */
function setSendImplementation(fn) {
  sendFnOverride = typeof fn === 'function' ? fn : null;
}

function validateSubscriptionPayload(subscription) {
  if (!subscription || typeof subscription !== 'object') {
    throw new HttpError(400, 'Valid push subscription object is required');
  }
  const endpoint = typeof subscription.endpoint === 'string' ? subscription.endpoint.trim() : '';
  const p256dh =
    typeof subscription.keys?.p256dh === 'string' ? subscription.keys.p256dh.trim() : '';
  const auth = typeof subscription.keys?.auth === 'string' ? subscription.keys.auth.trim() : '';

  let parsedUrl;
  try {
    parsedUrl = new URL(endpoint);
  } catch {
    throw new HttpError(400, 'Subscription endpoint must be a valid URL');
  }
  if (parsedUrl.protocol !== 'https:' && parsedUrl.protocol !== 'http:') {
    throw new HttpError(400, 'Subscription endpoint must use http or https protocol');
  }
  if (!p256dh || !auth) {
    throw new HttpError(400, 'Subscription keys (p256dh and auth) are required');
  }
  if (endpoint.length > 2048 || p256dh.length > 512 || auth.length > 256) {
    throw new HttpError(400, 'Subscription fields exceed maximum allowed length');
  }

  return { endpoint, keys: { p256dh, auth } };
}

/**
 * Save or update a push subscription owned by `userId`.
 * Prevents one user from overwriting or claiming another user's existing endpoint.
 */
async function saveSubscription({ userId, subscription }) {
  if (!userId) {
    throw new HttpError(401, 'Authentication required');
  }
  const { endpoint, keys } = validateSubscriptionPayload(subscription);

  const existing = await PushSubscription.findOne({ endpoint });
  if (existing) {
    if (String(existing.userId) !== String(userId)) {
      throw new HttpError(403, 'You do not have permission to modify this push subscription');
    }
    existing.keys = keys;
    await existing.save();
    return {
      id: String(existing._id),
      endpoint: existing.endpoint,
      updated: true,
    };
  }

  try {
    const created = await PushSubscription.create({ userId, endpoint, keys });
    return {
      id: String(created._id),
      endpoint: created.endpoint,
      updated: false,
    };
  } catch (err) {
    if (err && err.code === 11000) {
      const concurrent = await PushSubscription.findOne({ endpoint });
      if (concurrent && String(concurrent.userId) !== String(userId)) {
        throw new HttpError(403, 'You do not have permission to modify this push subscription');
      }
      if (concurrent) {
        concurrent.keys = keys;
        await concurrent.save();
        return {
          id: String(concurrent._id),
          endpoint: concurrent.endpoint,
          updated: true,
        };
      }
    }
    throw err;
  }
}

/**
 * Remove a push subscription belonging to `userId`.
 * Blocks attempts to delete another user's endpoint with HTTP 403.
 */
async function removeSubscription({ userId, endpoint }) {
  if (!userId) {
    throw new HttpError(401, 'Authentication required');
  }

  const cleanEndpoint = typeof endpoint === 'string' ? endpoint.trim() : '';
  if (!cleanEndpoint) {
    const res = await PushSubscription.deleteMany({ userId });
    return { deleted: true, removedCount: res.deletedCount };
  }

  const existing = await PushSubscription.findOne({ endpoint: cleanEndpoint }).select('_id userId').lean();
  if (!existing) {
    return { deleted: true, removedCount: 0 };
  }
  if (String(existing.userId) !== String(userId)) {
    throw new HttpError(403, 'You do not have permission to remove this push subscription');
  }

  const res = await PushSubscription.deleteOne({ _id: existing._id, userId });
  return { deleted: true, removedCount: res.deletedCount };
}

async function getUserPushStatus(userId) {
  const count = userId ? await PushSubscription.countDocuments({ userId }) : 0;
  return {
    configured: isConfigured(),
    subscribed: count > 0,
    subscriptionCount: count,
  };
}

function buildWicketNotificationPayload(ballEvent, matchSnapshot) {
  const matchId = ballEvent.matchId;
  const matchName = matchSnapshot?.name || matchId;
  const playerOut = ballEvent.wicket?.playerOut || ballEvent.batsman || 'Batter';
  const kind = ballEvent.wicket?.kind || 'out';
  const bowler = ballEvent.bowler || 'Bowler';
  const overText = ballEvent.overText || '';
  const score = `${ballEvent.scoreAfter}/${ballEvent.wicketsAfter}`;

  return {
    title: `WICKET! ${matchName}`,
    body: `${playerOut} (${kind}) b ${bowler} at ${overText} ov. Score: ${score}.`,
    matchId,
    cycle: ballEvent.cycle || matchSnapshot?.currentCycle || 1,
    seq: ballEvent.seq,
    overText,
    score,
    url: `/matches/${encodeURIComponent(matchId)}`,
    tag: `wicket-${matchId}-${ballEvent.seq}`,
  };
}

/**
 * Core durable wicket notification dispatcher.
 * - Triggers ONLY when `ballEvent.wicket?.isWicket === true`.
 * - Uses MongoDB unique `(matchId, seq)` log so duplicate notifications can NEVER
 *   be sent across restarts, multiple instances, or demo cycle rollovers.
 * - Removes expired subscriptions when push provider responds with HTTP 404 or 410.
 * - Never exposes keys or secrets in logs and never throws into the simulator.
 */
async function sendWicketNotification(ballEvent, matchSnapshot) {
  if (!ballEvent || !ballEvent.wicket || ballEvent.wicket.isWicket !== true) {
    return { skipped: true, reason: 'not_a_wicket' };
  }
  if (!sendFnOverride && !ensureWebPushConfigured()) {
    return { skipped: true, reason: 'not_configured' };
  }

  const matchId = ballEvent.matchId;
  const seq = ballEvent.seq;
  const cycle = ballEvent.cycle || matchSnapshot?.currentCycle || 1;
  if (!matchId || !Number.isInteger(seq) || seq < 1) {
    return { skipped: true, reason: 'invalid_event' };
  }

  // Atomically claim durable (matchId, seq) slot BEFORE dispatching push requests
  let logDoc;
  try {
    logDoc = await WicketNotificationLog.create({
      matchId,
      cycle,
      seq,
      status: 'sending',
      sentCount: 0,
      failedCount: 0,
      expiredRemoved: 0,
    });
  } catch (err) {
    if (err && err.code === 11000) {
      return { skipped: true, duplicate: true };
    }
    throw err;
  }

  const subscriptions = await PushSubscription.find()
    .select('_id endpoint keys')
    .lean();

  if (subscriptions.length === 0) {
    await WicketNotificationLog.updateOne(
      { _id: logDoc._id },
      { $set: { status: 'completed', sentCount: 0, failedCount: 0, expiredRemoved: 0, completedAt: new Date() } }
    );
    return { skipped: false, sentCount: 0, failedCount: 0, expiredRemoved: 0 };
  }

  const payloadObj = buildWicketNotificationPayload(ballEvent, matchSnapshot);
  const payloadStr = JSON.stringify(payloadObj);
  const send = sendFnOverride || ((sub, body) => webPush.sendNotification(sub, body, { TTL: 60 }));

  let sentCount = 0;
  let failedCount = 0;
  let expiredRemoved = 0;

  const results = await Promise.allSettled(
    subscriptions.map(async (sub) => {
      try {
        await send(
          { endpoint: sub.endpoint, keys: sub.keys },
          payloadStr
        );
        return { ok: true };
      } catch (err) {
        const statusCode = err?.statusCode;
        if (statusCode === 404 || statusCode === 410) {
          await PushSubscription.deleteOne({ _id: sub._id }).catch(() => {});
          return { ok: false, expired: true };
        }
        return { ok: false, expired: false, code: statusCode || 'ERROR' };
      }
    })
  );

  for (const r of results) {
    if (r.status === 'fulfilled' && r.value.ok) {
      sentCount += 1;
    } else if (r.status === 'fulfilled' && r.value.expired) {
      expiredRemoved += 1;
      failedCount += 1;
    } else {
      failedCount += 1;
    }
  }

  await WicketNotificationLog.updateOne(
    { _id: logDoc._id },
    {
      $set: {
        status: failedCount > 0 && sentCount === 0 && expiredRemoved === 0 ? 'failed' : 'completed',
        sentCount,
        failedCount,
        expiredRemoved,
        completedAt: new Date(),
      },
    }
  );

  return {
    skipped: false,
    sentCount,
    failedCount,
    expiredRemoved,
    payload: payloadObj,
  };
}

/**
 * Non-blocking fire-and-forget wrapper invoked from simulatorService after ball persistence.
 * Never throws or blocks scoring, persistence, commentary, or WebSocket broadcast.
 */
function sendWicketNotificationAsync(ballEvent, matchSnapshot) {
  if (!ballEvent || !ballEvent.wicket || ballEvent.wicket.isWicket !== true) {
    return;
  }
  setImmediate(() => {
    sendWicketNotification(ballEvent, matchSnapshot).catch((err) => {
      console.warn(
        `[Push] Wicket notification failed for ${ballEvent.matchId}#${ballEvent.seq}:`,
        err?.message || 'Unknown error'
      );
    });
  });
}

module.exports = {
  isConfigured,
  getPublicKey,
  saveSubscription,
  removeSubscription,
  getUserPushStatus,
  buildWicketNotificationPayload,
  sendWicketNotification,
  sendWicketNotificationAsync,
  setSendImplementation,
};
