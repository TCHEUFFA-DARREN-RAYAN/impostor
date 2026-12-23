'use strict';

/** Settings for Color Grab (the territory game served at /paint). */
module.exports = Object.freeze({
  TICK_MS: 50, // 20 updates per second
  SPEED: 1, // cells per tick (20 cells per second)
  TURN_RATE: 0.36, // max heading change per tick, radians (tightest circle ≈ 5.5 cells across)
  TRAIL_RADIUS: 1.5, // the line is 3 cells wide, like the avatar
  COUNTDOWN_MS: 3000,
  RESPAWN_MS: null, // null: knocked-out players watch until the round ends
  END_DELAY_MS: 1500, // pause after the last knock-out before results
  ROUND_SECONDS_OPTIONS: [60, 90, 120, 180, 0], // 0: no time limit, last one standing wins
  NO_LIMIT_CAP_SECONDS: 900, // safety stop for a no-limit round nobody finishes
  DEFAULT_ROUND_SECONDS: 120,
  DEFAULT_FIELD: 'classic',

  // Looks. The client draws the icons and owns the actual colour values.
  ICONS: ['blob', 'star', 'heart', 'gem', 'hex', 'drop', 'flower', 'ghost', 'cat', 'bolt', 'crown', 'leaf'],
  COLOR_COUNT: 16,

  MAX_PLAYERS: 16, // humans + bots
  MAX_BOTS: 8,
  NAME_MAX_LENGTH: 20, // same as Impostor, so names survive a switch of game
  SPAWN_RADIUS: 6, // starting base is a disc of this radius (cells)

  // Arena side length grows with the number of players, and with fields that
  // have walls so the playable area stays similar.
  ARENA_MIN: 90,
  ARENA_MAX: 170,
  ARENA_PER_PLAYER: 10,
  ARENA_ABSOLUTE_MAX: 200,

  HOST_HANDOVER_MS: 15000, // a disconnected host is replaced after this
  EMPTY_ROOM_TTL_MS: 5 * 60 * 1000, // no human connected
  ROOM_CODE_LENGTH: 4,
  MAX_ROOMS: 2000,

  RATE_LIMIT_BURST: 20,
  RATE_LIMIT_PER_SEC: 8,
  STEER_LIMIT_BURST: 40,
  STEER_LIMIT_PER_SEC: 70,
});
