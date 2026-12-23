'use strict';

const crypto = require('node:crypto');
const defaultConfig = require('./config');
const { PaintRoom } = require('./PaintRoom');
const { GameError, cleanName, cleanRoomCode, createRateLimiter, sameName, log } = require('../utils');

const GAME = 'paint';

/**
 * Socket.io protocol for Color Grab, on the "/paint" namespace.
 *
 * Requests (acknowledged with { ok: true, ... } or { ok: false, error, code }):
 *   room:create { name, icon, color }        room:join { roomCode, name, icon, color }
 *   room:resume { roomCode, token }          room:leave
 *   look { icon?, color? }                   settings { roundSeconds?, field? }
 *   bot:add                                  player:kick { playerId }
 *   round:start                     room:lobby    arena:resync
 *   room:switch { game }                     host: take the group to another game
 * Fire-and-forget:
 *   steer <radians>                          heading wanted: 0 right, π/2 down
 *   rtt (ack)                                answered at once: clients measure their delay
 *
 * Server → client:
 *   room     PaintRoom#meta          after every room change
 *   arena    Arena#full              round start, (re)join, resync
 *   t        Arena#tickPayload       every tick while a round runs
 *   room:closed / room:kicked / session:replaced
 *   party:move { game, session }             the host switched game: follow the group
 *
 * room:join and room:resume can also answer { ok: true, moved: { game, session } }
 * when the group with that room code is playing another game right now.
 */
function attachPaint(io, { config = defaultConfig, party = null } = {}) {
  const nsp = io.of('/paint');
  const rooms = new Map();

  const socketOf = (p) => (p && p.socketId ? nsp.sockets.get(p.socketId) : null);
  const sessionOf = (room, p) => ({ roomCode: room.code, playerId: p.id, token: p.token, name: p.name });
  const sendMeta = (room) => nsp.to(room.code).emit('room', room.meta());

  /** Creates a room. `fixedCode` is only given when a group arrives from another game. */
  function createRoom(fixedCode = null) {
    if (rooms.size >= config.MAX_ROOMS) throw new GameError('The server is full right now. Try again later.', 'SERVER_FULL');
    if (fixedCode) {
      const room = new PaintRoom(fixedCode, { config });
      rooms.set(fixedCode, room);
      return room;
    }
    let length = config.ROOM_CODE_LENGTH;
    for (let attempt = 1; attempt <= 200; attempt++) {
      const code = String(crypto.randomInt(10 ** length)).padStart(length, '0');
      if (!rooms.has(code) && !party?.taken(code)) {
        const room = new PaintRoom(code, { config });
        rooms.set(code, room);
        return room;
      }
      if (attempt % 40 === 0) length++;
    }
    throw new GameError('Could not create a room right now. Please try again.', 'NO_CODE');
  }

  function deleteRoom(room, reason) {
    for (const p of room.players) {
      const s = socketOf(p);
      if (!s) continue;
      if (reason) s.emit('room:closed', { reason });
      s.leave(room.code);
      s.data.member = null;
    }
    rooms.delete(room.code);
    party?.closed(GAME, room.code);
  }

  function release(socket, code) {
    socket.leave(code);
    socket.data.member = null;
  }

  function bind(socket, room, p) {
    unbind(socket);
    const previous = socketOf(p);
    if (previous && previous !== socket) {
      previous.emit('session:replaced');
      release(previous, room.code);
    }
    room.attach(p, socket.id);
    socket.data.member = { roomCode: room.code, playerId: p.id };
    socket.join(room.code);
    if (room.arena) socket.emit('arena', room.arena.full());
  }

  function unbind(socket) {
    const m = socket.data.member;
    if (!m) return;
    release(socket, m.roomCode);
    const room = rooms.get(m.roomCode);
    const p = room && room.getPlayer(m.playerId);
    if (!room || !p || p.socketId !== socket.id) return;
    room.detach(p);
    sendMeta(room);
  }

  /** Finds or creates the seat for `name`. A seat in use can only be taken with `reclaim`. */
  function claimSeat(room, name, { socket = null, reclaim = false, icon, color } = {}) {
    let p = room.findByName(name);
    if (p) {
      // Same name: only allowed to take back a seat whose owner is gone.
      if (p.socketId && !reclaim && !(socket && p.socketId === socket.id)) {
        throw new GameError('That name is already taken in this room.', 'NAME_TAKEN');
      }
      room.rotateToken(p);
    } else {
      if (room.players.some((q) => q.isBot && q.name === name)) throw new GameError('A bot already uses that name.', 'NAME_TAKEN');
      p = room.addPlayer(name, { icon, color });
    }
    return p;
  }

  /** If the group with this code is playing another game right now, seats `name` there. */
  function follow(code, name, opts) {
    const game = party && party.liveElsewhere(GAME, code);
    return game ? { game, session: party.seat(game, code, name, opts) } : null;
  }

  // Other games use this to bring a group here, or to send a late arrival after it.
  if (party) {
    party.register(GAME, {
      has: (code) => rooms.has(code),
      live: (code) => rooms.has(code) && !rooms.get(code).parked,
      open(code, roster) {
        if (roster.length > config.MAX_PLAYERS) {
          throw new GameError(`Color Grab takes at most ${config.MAX_PLAYERS} players.`, 'ROOM_FULL');
        }
        const now = Date.now();
        const room = rooms.get(code) || createRoom(code);
        room.toLobby();
        // Seats of people who left the group while it was away are dropped.
        for (const p of [...room.humans]) {
          if (!roster.some((r) => sameName(r.name, p.name))) room.removePlayer(p.id, now);
        }
        // Bots give way to people: same name, or no seat left.
        const fresh = roster.filter((r) => !room.findByName(r.name)).length;
        for (const bot of room.players.filter((p) => p.isBot)) {
          const clash = roster.some((r) => sameName(r.name, bot.name));
          if (clash || room.players.length + fresh > config.MAX_PLAYERS) room.removePlayer(bot.id, now);
        }
        const sessions = roster.map((r) => {
          const p = room.findByName(r.name) || room.addPlayer(r.name);
          room.rotateToken(p);
          if (r.isHost) room.hostId = p.id;
          return sessionOf(room, p);
        });
        room.parked = false;
        room.emptySince = now; // expires like any empty room if nobody arrives
        room.hostAwaySince = now;
        return sessions;
      },
      seat(code, name, opts) {
        const room = rooms.get(code);
        if (!room || room.parked) throw new GameError('Room not found. Check the code and try again.', 'ROOM_NOT_FOUND');
        const p = claimSeat(room, cleanName(name, config.NAME_MAX_LENGTH), opts);
        sendMeta(room);
        return sessionOf(room, p);
      },
      drop(code) {
        const room = rooms.get(code);
        if (room && room.parked) deleteRoom(room);
      },
    });
  }

  nsp.on('connection', (socket) => {
    socket.data.member = null;
    const allow = createRateLimiter(config.RATE_LIMIT_BURST, config.RATE_LIMIT_PER_SEC);
    const allowSteer = createRateLimiter(config.STEER_LIMIT_BURST, config.STEER_LIMIT_PER_SEC);

    const on = (event, handler) => {
      socket.on(event, (payload, ack) => {
        if (typeof payload === 'function') [payload, ack] = [{}, payload];
        const reply = typeof ack === 'function' ? ack : () => {};
        if (!allow()) {
          reply({ ok: false, error: 'Too many actions — slow down a little.', code: 'RATE_LIMITED' });
          return;
        }
        try {
          reply({ ok: true, ...handler(payload && typeof payload === 'object' ? payload : {}) });
        } catch (err) {
          if (err instanceof GameError) reply({ ok: false, error: err.message, code: err.code });
          else {
            log.error(`paint "${event}" failed:`, err);
            reply({ ok: false, error: 'Something went wrong. Please try again.', code: 'INTERNAL' });
          }
        }
      });
    };

    const member = () => {
      const m = socket.data.member;
      const room = m && rooms.get(m.roomCode);
      const p = room && room.getPlayer(m.playerId);
      if (!room || !p || p.socketId !== socket.id) {
        socket.data.member = null;
        throw new GameError('You are not in a room.', 'NOT_IN_ROOM');
      }
      return { room, p };
    };

    on('room:create', ({ name, icon, color }) => {
      const cleaned = cleanName(name, config.NAME_MAX_LENGTH) || 'Host';
      const room = createRoom();
      const p = room.addPlayer(cleaned, { asHost: true, icon, color });
      bind(socket, room, p);
      sendMeta(room);
      log.info(`Paint room ${room.code} created (${rooms.size} rooms)`);
      return { session: sessionOf(room, p) };
    });

    on('room:join', ({ roomCode, name, icon, color }) => {
      const code = cleanRoomCode(roomCode);
      const cleaned = cleanName(name, config.NAME_MAX_LENGTH);
      if (!code) throw new GameError('Enter a room code.', 'BAD_INPUT');
      if (!cleaned) throw new GameError('Enter your name.', 'BAD_INPUT');
      const room = rooms.get(code);
      if (!room || room.parked) {
        const moved = follow(code, cleaned); // the group is playing another game
        if (moved) return { moved };
        if (!room) throw new GameError('Room not found. Check the code and try again.', 'ROOM_NOT_FOUND');
        room.parked = false;
      }

      const p = claimSeat(room, cleaned, { socket, icon, color });
      bind(socket, room, p);
      sendMeta(room);
      return { session: sessionOf(room, p) };
    });

    on('room:resume', ({ roomCode, token }) => {
      const room = rooms.get(cleanRoomCode(roomCode));
      const p = room && room.findByToken(token);
      if (!room || !p) throw new GameError('That game is no longer available.', 'SESSION_INVALID');
      if (room.parked) {
        const moved = follow(room.code, p.name, { reclaim: true });
        if (moved) return { moved };
        room.parked = false;
      }
      bind(socket, room, p);
      sendMeta(room);
      return { session: sessionOf(room, p) };
    });

    // The host takes the whole group to another game. This room is parked
    // (seats, looks and wins kept) until the group comes back.
    on('room:switch', ({ game }) => {
      const { room, p } = member();
      room.assertHost(p);
      room.assertNotInRound();
      if (!party || game === GAME || !party.has(game)) throw new GameError('That game is not available.', 'BAD_INPUT');

      const people = room.humans;
      const sessions = party.open(game, room.code, people.map((q) => ({ name: q.name, isHost: room.isHost(q) })));
      room.toLobby();
      room.parked = true;
      people.forEach((q, i) => {
        const s = socketOf(q);
        if (s) s.emit('party:move', { game, session: sessions[i] });
      });
      log.info(`Paint room ${room.code}: group moved to ${game}`);
      return {};
    });

    on('room:leave', () => {
      if (!socket.data.member) return {};
      const { room, p } = member();
      release(socket, room.code);
      room.removePlayer(p.id);
      if (!room.humans.length) deleteRoom(room);
      else sendMeta(room);
      return {};
    });

    on('look', ({ icon, color }) => {
      const { room, p } = member();
      const look = room.setLook(p, { icon, color });
      sendMeta(room);
      return look;
    });

    on('settings', ({ roundSeconds, field }) => {
      const { room, p } = member();
      if (roundSeconds !== undefined) room.setRoundSeconds(p, Number(roundSeconds));
      if (field !== undefined) room.setField(p, String(field));
      sendMeta(room);
      return {};
    });

    on('bot:add', () => {
      const { room, p } = member();
      room.addBot(p);
      sendMeta(room);
      return {};
    });

    on('player:kick', ({ playerId }) => {
      const { room, p } = member();
      const target = room.kick(p, playerId);
      const s = socketOf(target);
      if (s) {
        release(s, room.code);
        s.emit('room:kicked', { reason: 'You were removed from the room by the host.' });
      }
      sendMeta(room);
      return {};
    });

    on('round:start', () => {
      const { room, p } = member();
      room.start(p);
      nsp.to(room.code).emit('arena', room.arena.full());
      sendMeta(room);
      return {};
    });

    on('room:lobby', () => {
      const { room, p } = member();
      room.backToLobby(p);
      sendMeta(room);
      return {};
    });

    on('arena:resync', () => {
      const { room } = member();
      if (room.arena) socket.emit('arena', room.arena.full());
      return {};
    });

    socket.on('steer', (angle) => {
      if (typeof angle !== 'number' || !allowSteer()) return;
      const m = socket.data.member;
      const room = m && rooms.get(m.roomCode);
      const p = room && room.getPlayer(m.playerId);
      if (p && p.socketId === socket.id) room.steer(p, angle);
    });

    socket.on('rtt', (ack) => {
      if (typeof ack === 'function' && allowSteer()) ack();
    });

    socket.on('disconnect', () => unbind(socket));
  });

  // ── Game loop ─────────────────────────────────────────────────────────────

  // Ticks must be evenly spaced, or movement stutters on every screen and the
  // game runs slow. Plain timers are too coarse for that on some systems
  // (Windows stretches a 50 ms interval to about 62 ms), so while a round is
  // running the loop sleeps until shortly before the next tick and then polls.
  const COARSE_MS = process.platform === 'win32' ? 17 : 3;
  let stopped = false;
  let roundRunning = false;
  let loopTimer = null;
  let loopImmediate = null;
  let nextTickAt = performance.now() + config.TICK_MS;

  /** Advances every room that is in a round. Returns whether there was one. */
  function tickRooms() {
    const now = Date.now();
    let any = false;
    for (const room of rooms.values()) {
      if (!room.inRound) continue;
      any = true;
      try {
        const out = room.update(now);
        if (out.tick) nsp.to(room.code).emit('t', out.tick);
        if (out.started || out.ended) sendMeta(room);
      } catch (err) {
        log.error(`Paint room ${room.code} tick failed:`, err);
      }
    }
    return any;
  }

  function loop() {
    if (stopped) return;
    const now = performance.now();
    if (now >= nextTickAt) {
      roundRunning = tickRooms();
      nextTickAt += config.TICK_MS;
      if (now >= nextTickAt) nextTickAt = now + config.TICK_MS; // fell behind: don't race to catch up
    }
    const wait = nextTickAt - performance.now();
    if (!roundRunning || wait > COARSE_MS) {
      loopTimer = setTimeout(loop, roundRunning ? wait - COARSE_MS : wait);
      loopTimer.unref?.();
    } else {
      // Not unref()ed: Node only keeps polling without sleeping for immediates that count.
      loopImmediate = setImmediate(loop);
    }
  }
  loop();

  // ── Housekeeping: host handover and abandoned rooms ───────────────────────

  const housekeeping = setInterval(() => {
    const now = Date.now();
    for (const room of [...rooms.values()]) {
      if (room.parked) {
        // The group is playing another game: keep the room while that one lives.
        if (!party?.liveElsewhere(GAME, room.code)) deleteRoom(room);
        continue;
      }
      if (room.emptySince && now - room.emptySince > config.EMPTY_ROOM_TTL_MS) {
        log.info(`Paint room ${room.code} expired`);
        deleteRoom(room, 'This room closed after being empty.');
        continue;
      }
      if (room.hostAwaySince && now - room.hostAwaySince > config.HOST_HANDOVER_MS && room.connectedHumans.length) {
        room.handOverHost(now);
        sendMeta(room);
      }
    }
  }, 1000);
  housekeeping.unref?.();

  return {
    rooms,
    stats: () => ({ rooms: rooms.size }),
    close() {
      stopped = true;
      clearTimeout(loopTimer);
      clearImmediate(loopImmediate);
      clearInterval(housekeeping);
    },
  };
}

module.exports = { attachPaint };
