'use strict';

const { GameError } = require('./utils');

/**
 * Lets one group move between games under a single room code.
 *
 * Each game registers an adapter:
 *   has(code)                 a room with this code exists (live or parked)
 *   live(code)                ...and the group is in it right now
 *   open(code, roster)        creates or wakes the room, seats the roster
 *                             ([{ name, isHost }]) and returns their sessions
 *                             in the same order
 *   seat(code, name, opts)    seats one late arrival and returns their session
 *   drop(code)                deletes the room if it is parked
 *
 * While the group plays one game, its rooms in the other games are "parked":
 * seats and scores are kept, nobody is connected. Parked rooms go away when
 * the room the group is playing in closes.
 */
function createParty() {
  const games = new Map();

  const adapter = (id) => {
    const a = games.get(id);
    if (!a) throw new GameError('That game is not available.', 'BAD_INPUT');
    return a;
  };

  return {
    register(id, a) {
      games.set(id, a);
    },

    has: (id) => games.has(id),

    /** Is this room code used by any game? */
    taken(code) {
      for (const a of games.values()) if (a.has(code)) return true;
      return false;
    },

    /** The game, other than `from`, that the group with this code is playing right now (or null). */
    liveElsewhere(from, code) {
      for (const [id, a] of games) if (id !== from && a.live(code)) return id;
      return null;
    },

    open: (to, code, roster) => adapter(to).open(code, roster),
    seat: (to, code, name, opts) => adapter(to).seat(code, name, opts),

    /** A room closed for good: forget the group's parked rooms in the other games. */
    closed(from, code) {
      for (const [id, a] of games) if (id !== from) a.drop(code);
    },
  };
}

module.exports = { createParty };
