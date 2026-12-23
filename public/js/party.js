// One group, several games: the same room code and the same people move
// together when the host switches game. Used by both game clients.

export const GAMES = {
  impostor: { name: 'Impostor', emoji: '🕵️', url: '/', sessionKey: 'impostor.session.v2' },
  paint: { name: 'Color Grab', emoji: '🎨', url: '/paint/', sessionKey: 'colorgrab.session' },
};

const ARRIVED_KEY = 'party.arrived';

/** Follows the group to another game: keeps our seat there and opens that game. */
export function moveTo(game, session) {
  const target = GAMES[game];
  if (!target || !session || !session.roomCode) return false;
  let stored = true;
  try {
    sessionStorage.setItem(target.sessionKey, JSON.stringify(session));
    sessionStorage.setItem(ARRIVED_KEY, game);
  } catch {
    stored = false; // storage is disabled: fall back to the invite link (join by name)
  }
  location.assign(stored ? target.url : `${target.url}?room=${encodeURIComponent(session.roomCode)}`);
  return true;
}

/** True once, right after arriving in `game` from another game. */
export function justArrived(game) {
  try {
    if (sessionStorage.getItem(ARRIVED_KEY) !== game) return false;
    sessionStorage.removeItem(ARRIVED_KEY);
    return true;
  } catch {
    return false;
  }
}

/** Leaving a room leaves the group: drop its seats in the other games too. */
export function forgetRoom(roomCode) {
  if (!roomCode) return;
  for (const { sessionKey } of Object.values(GAMES)) {
    try {
      const saved = JSON.parse(sessionStorage.getItem(sessionKey));
      if (saved && saved.roomCode === roomCode) sessionStorage.removeItem(sessionKey);
    } catch {
      /* nothing stored */
    }
  }
}
