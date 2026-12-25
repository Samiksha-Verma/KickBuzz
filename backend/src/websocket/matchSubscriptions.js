/**
 * Manages active WebSocket subscriptions per matchId, supporting
 * gap-free replay buffering during reconnection.
 */
class MatchSubscriptions {
  constructor() {
    /** @type {Map<string, Set<object>>} */
    this.channels = new Map();
    /** @type {import('./redisPubSub').RedisPubSub | null} */
    this.pubSub = null;
  }

  /**
   * Attach a RedisPubSub instance to fan out events across multiple backend instances.
   */
  attachPubSub(pubSub) {
    this.pubSub = pubSub || null;
    if (this.pubSub) {
      this.pubSub.setMessageHandler((matchId, event) => {
        this.broadcastLocal(matchId, event);
      });
    }
  }

  detachPubSub() {
    if (this.pubSub) {
      this.pubSub.setMessageHandler(null);
      this.pubSub = null;
    }
  }

  subscribe(matchId, clientState) {
    if (!this.channels.has(matchId)) {
      this.channels.set(matchId, new Set());
    }
    this.channels.get(matchId).add(clientState);
  }

  unsubscribe(matchId, clientState) {
    const set = this.channels.get(matchId);
    if (!set) return;
    set.delete(clientState);
    if (set.size === 0) {
      this.channels.delete(matchId);
    }
  }

  getClientCount(matchId) {
    if (matchId) {
      const set = this.channels.get(matchId);
      return set ? set.size : 0;
    }
    let total = 0;
    for (const set of this.channels.values()) total += set.size;
    return total;
  }

  /**
   * Deliver a JSON event strictly to clients connected to THIS backend instance.
   * Clients currently in replay mode buffer ball events so ordering stays
   * strictly gap-free without dropping or duplicating events.
   */
  broadcastLocal(matchId, event) {
    const set = this.channels.get(matchId);
    if (!set || set.size === 0) return 0;

    const payload = JSON.stringify(event);
    let sent = 0;

    for (const client of set) {
      const { ws } = client;
      if (!ws || ws.readyState !== 1) continue; // WebSocket.OPEN === 1

      if (event.type === 'match_state' && event.match && event.match.lastSeq === 0) {
        // Explicit manual reset of an ordinary match (lastSeq back to 0)
        client.buffer = [];
        client.lastSentSeq = 0;
      }

      if (event.type === 'ball' && client.isReplaying) {
        client.buffer.push(event);
        continue;
      }

      if (event.type === 'ball' && typeof event.seq === 'number') {
        if (event.seq <= client.lastSentSeq) continue;
        client.lastSentSeq = event.seq;
      }

      try {
        ws.send(payload);
        sent += 1;
      } catch (_err) {
        // Socket may have dropped mid-send; cleanup handled on close
      }
    }

    return sent;
  }

  /**
   * Broadcast a JSON event to local clients immediately AND publish asynchronously
   * to Redis Pub/Sub (when attached) so clients on other backend instances receive it.
   */
  broadcast(matchId, event, { publishRemote = true } = {}) {
    const sent = this.broadcastLocal(matchId, event);
    if (publishRemote && this.pubSub) {
      this.pubSub.publish(matchId, event).catch(() => {});
    }
    return sent;
  }
}

const matchSubscriptions = new MatchSubscriptions();

module.exports = { matchSubscriptions, MatchSubscriptions };
