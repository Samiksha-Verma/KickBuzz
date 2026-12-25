/**
 * Manages active WebSocket subscriptions per matchId, supporting
 * gap-free replay buffering during reconnection.
 */
class MatchSubscriptions {
  constructor() {
    /** @type {Map<string, Set<object>>} */
    this.channels = new Map();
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
   * Broadcast a JSON event to all clients subscribed to `matchId`.
   * Clients currently in replay mode buffer ball events so ordering
   * stays strictly gap-free without dropping events.
   */
  broadcast(matchId, event) {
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
}

const matchSubscriptions = new MatchSubscriptions();

module.exports = { matchSubscriptions, MatchSubscriptions };
