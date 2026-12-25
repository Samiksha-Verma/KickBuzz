const crypto = require('crypto');
const { createClient } = require('redis');

/**
 * Cross-instance WebSocket event hub backed by Redis Pub/Sub.
 *
 * - Uses dedicated `pubClient` and `subClient` connections (required by Redis Pub/Sub).
 * - Uses per-match channels (`<prefix>:match:<matchId>`) with a single `pSubscribe`
 *   so match isolation is enforced at both Redis and local hub layers.
 * - Tags every published envelope with `originId` so the originating instance skips
 *   its own echoed message (having already delivered locally with zero delay).
 * - Never throws or crashes the backend when Redis is temporarily unavailable.
 */
class RedisPubSub {
  constructor({
    redisUrl,
    channelPrefix = 'krikbuzz',
    originId = crypto.randomUUID(),
    onMessage = null,
    logger = console,
  } = {}) {
    this.redisUrl = String(redisUrl || '').trim();
    this.channelPrefix = String(channelPrefix || 'krikbuzz').trim() || 'krikbuzz';
    this.channelBase = `${this.channelPrefix}:match:`;
    this.pattern = `${this.channelBase}*`;
    this.originId = originId;
    this.onMessage = onMessage;
    this.logger = logger;

    this.pubClient = null;
    this.subClient = null;
    this.subscribed = false;
    this.closing = false;
    this.lastErrorLogAt = 0;
  }

  _logThrottled(label, err) {
    const now = Date.now();
    if (now - this.lastErrorLogAt >= 5000) {
      this.lastErrorLogAt = now;
      this.logger.warn(`[RedisPubSub] ${label}: ${err?.message || err}`);
    }
  }

  getChannel(matchId) {
    return `${this.channelBase}${matchId}`;
  }

  isReady() {
    return Boolean(this.pubClient?.isReady && this.subClient?.isReady && this.subscribed);
  }

  setMessageHandler(fn) {
    this.onMessage = fn;
  }

  _createClient(role) {
    const client = createClient({
      url: this.redisUrl,
      disableOfflineQueue: role === 'pub',
      socket: {
        reconnectStrategy: (retries) => {
          if (this.closing) return false;
          return Math.min(2000, Math.max(100, retries * 150));
        },
        connectTimeout: 4000,
      },
    });

    client.on('error', (err) => {
      if (!this.closing) {
        this._logThrottled(`${role} error`, err);
      }
    });

    client.on('reconnecting', () => {
      if (!this.closing) {
        this._logThrottled(`${role} reconnecting`, 'attempting reconnect');
      }
    });

    if (role === 'sub') {
      client.on('ready', () => {
        if (!this.closing && !this.subscribed) {
          this._ensureSubscribed().catch((err) =>
            this._logThrottled('resubscribe failed', err)
          );
        }
      });
      client.on('end', () => {
        this.subscribed = false;
      });
    }

    return client;
  }

  async _ensureSubscribed() {
    if (!this.subClient || !this.subClient.isReady || this.subscribed || this.closing) {
      return;
    }
    await this.subClient.pSubscribe(this.pattern, (rawMessage, channel) => {
      if (this.closing) return;
      let envelope;
      try {
        envelope = JSON.parse(rawMessage);
      } catch (_err) {
        this._logThrottled('invalid payload', 'discarded malformed JSON');
        return;
      }

      if (!envelope || typeof envelope !== 'object') return;
      // Ignore our own echoed messages — already delivered locally
      if (envelope.originId === this.originId) return;

      const channelMatchId =
        typeof channel === 'string' && channel.startsWith(this.channelBase)
          ? channel.slice(this.channelBase.length)
          : '';
      const matchId = typeof envelope.matchId === 'string' ? envelope.matchId : '';

      // Enforce strict match isolation between channel and payload
      if (!matchId || !channelMatchId || matchId !== channelMatchId) return;
      if (!envelope.event || typeof envelope.event !== 'object') return;

      try {
        this.onMessage?.(matchId, envelope.event);
      } catch (err) {
        this._logThrottled('dispatch error', err);
      }
    });
    this.subscribed = true;
    this.logger.log(`[RedisPubSub] Subscribed to ${this.pattern} (origin=${this.originId.slice(0, 8)})`);
  }

  /**
   * Connect publisher and subscriber clients safely.
   * Returns true if connected & subscribed, false if Redis is temporarily unavailable.
   * Never throws on temporary Redis outages so backend startup remains resilient.
   */
  async connect() {
    if (!this.redisUrl) {
      return false;
    }
    this.closing = false;

    if (!this.pubClient) {
      this.pubClient = this._createClient('pub');
    }
    if (!this.subClient) {
      this.subClient = this._createClient('sub');
    }

    const connectWithGuard = async (client, label) => {
      if (client.isReady) return true;
      try {
        const connectPromise = client.isOpen ? Promise.resolve() : client.connect();
        connectPromise.catch((err) => {
          if (!this.closing) this._logThrottled(`${label} connect error`, err);
        });
        let timer;
        await Promise.race([
          connectPromise,
          new Promise((_resolve, reject) => {
            timer = setTimeout(() => reject(new Error('CONNECT_TIMEOUT')), 2500);
          }),
        ]).finally(() => clearTimeout(timer));
        return Boolean(client.isReady);
      } catch (err) {
        this._logThrottled(`${label} initial connect failed`, err);
        return false;
      }
    };

    const [pubOk, subOk] = await Promise.all([
      connectWithGuard(this.pubClient, 'pub'),
      connectWithGuard(this.subClient, 'sub'),
    ]);

    if (subOk) {
      try {
        await this._ensureSubscribed();
      } catch (err) {
        this._logThrottled('initial subscribe failed', err);
      }
    }

    return Boolean(pubOk && subOk && this.subscribed);
  }

  /**
   * Publish an event for `matchId` to Redis Pub/Sub.
   * Safe no-op (returns false) if Redis is temporarily disconnected.
   */
  async publish(matchId, event) {
    if (!matchId || !event || this.closing) return false;
    if (!this.pubClient || !this.pubClient.isReady) return false;

    const channel = this.getChannel(matchId);
    const payload = JSON.stringify({
      originId: this.originId,
      matchId,
      event,
    });

    try {
      await this.pubClient.publish(channel, payload);
      return true;
    } catch (err) {
      this._logThrottled('publish failed', err);
      return false;
    }
  }

  async disconnect() {
    this.closing = true;
    this.subscribed = false;

    const closeClient = async (client) => {
      if (!client) return;
      try {
        if (client.isReady) {
          await Promise.race([
            client.quit(),
            new Promise((resolve) => setTimeout(resolve, 1500)),
          ]);
        }
      } catch (_err) {
        // fallback to hard disconnect below
      } finally {
        try {
          if (typeof client.destroy === 'function') {
            client.destroy();
          } else if (client.isOpen) {
            await Promise.race([
              client.disconnect(),
              new Promise((resolve) => setTimeout(resolve, 1000)),
            ]);
          }
        } catch (_err) {
          // ignore during shutdown
        }
      }
    };

    try {
      if (this.subClient?.isReady) {
        await this.subClient.pUnsubscribe(this.pattern).catch(() => {});
      }
    } catch (_err) {
      // ignore during shutdown
    }

    await Promise.all([closeClient(this.subClient), closeClient(this.pubClient)]);
    this.subClient = null;
    this.pubClient = null;
  }
}

module.exports = { RedisPubSub };
