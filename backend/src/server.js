const http = require('http');
const env = require('./config/env');
const { connectDB, disconnectDB } = require('./config/db');
const { createApp } = require('./app');
const { attachWebSocketServer } = require('./websocket/websocketServer');
const { matchSubscriptions } = require('./websocket/matchSubscriptions');
const { RedisPubSub } = require('./websocket/redisPubSub');
const { seedDatabase } = require('./seed/seed');
const { simulatorService } = require('./services/simulatorService');
const { schedulerService } = require('./services/schedulerService');

async function startServer() {
  await connectDB();
  console.log('[DB] Connected to MongoDB');

  // Idempotent seed ensures Admin account & 'demo' match exist
  await seedDatabase({ silent: false });

  // Mandatory always-live demo match bootstrap (idempotent, recovers from stopped/completed/paused/upcoming)
  await simulatorService.ensureDemoRunning();

  // Start automatic scheduled match launcher (also acts as demo self-healing watchdog)
  schedulerService.start(5000);

  // Resume any other match that was actively running before server restart (never start future-scheduled matches)
  const Match = require('./models/Match');
  const interruptedMatches = await Match.find({
    _id: { $ne: 'demo' },
    status: 'live',
    simulatorStatus: 'running',
    $or: [{ scheduledAt: null }, { scheduledAt: { $lte: new Date() } }],
  })
    .select('_id name')
    .lean();
  for (const m of interruptedMatches) {
    console.log(`[Server] Resuming live simulator for "${m.name}" (${m._id})`);
    simulatorService.start(m._id).catch((err) =>
      console.error(`[Server] Failed to resume simulator for ${m._id}:`, err.message)
    );
  }

  const app = createApp();
  const server = http.createServer(app);

  // Attach optional Redis Pub/Sub hub for cross-instance WebSocket scaling (G1)
  let redisPubSub = null;
  if (env.REDIS_URL) {
    redisPubSub = new RedisPubSub({
      redisUrl: env.REDIS_URL,
      channelPrefix: env.REDIS_CHANNEL_PREFIX,
    });
    matchSubscriptions.attachPubSub(redisPubSub);
    const connected = await redisPubSub.connect();
    if (connected) {
      console.log(`[RedisPubSub] Connected to ${env.REDIS_URL}`);
    } else {
      console.warn('[RedisPubSub] Redis unavailable at startup; continuing with local fan-out and auto-retry');
    }
  }

  // Attach native WebSocket server at exact path /ws
  attachWebSocketServer(server);

  server.listen(env.PORT, () => {
    console.log(`[Server] Krikbuzz Live API listening on http://localhost:${env.PORT}`);
    console.log(`[WS] WebSocket endpoint ready at ws://localhost:${env.PORT}/ws?matchId=demo&since=0`);
  });

  const shutdown = async (signal) => {
    console.log(`\n[Server] Received ${signal}, shutting down cleanly...`);
    schedulerService.stop();
    simulatorService.stopAll();
    if (redisPubSub) {
      matchSubscriptions.detachPubSub();
      await redisPubSub.disconnect();
    }
    server.close(async () => {
      await disconnectDB();
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 5000).unref();
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

startServer().catch((err) => {
  console.error('[Server] Startup failed:', err);
  process.exit(1);
});
