'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { io: connect } = require('socket.io-client');
const { createApp } = require('../server');
const baseConfig = require('../src/config');
const basePaintConfig = require('../src/paint/config');

// One group moving between Impostor ("/") and Color Grab ("/paint") under a
// single room code.

const fast = { RATE_LIMIT_BURST: 1000, RATE_LIMIT_PER_SEC: 1000 };

async function setup(t) {
  const instance = createApp({ config: { ...baseConfig, ...fast }, paintConfig: { ...basePaintConfig, ...fast, COUNTDOWN_MS: 100 } });
  await new Promise((resolve) => instance.server.listen(0, resolve));
  const url = `http://localhost:${instance.server.address().port}`;
  const sockets = [];

  /** A browser tab on one of the games: game is 'impostor' or 'paint'. */
  const open = async (game) => {
    const socket = connect(game === 'paint' ? `${url}/paint` : url, { transports: ['websocket'], forceNew: true, reconnection: false });
    sockets.push(socket);
    const c = { socket, game, state: null, moves: [] };
    socket.on(game === 'paint' ? 'room' : 'state', (s) => (c.state = s));
    socket.on('party:move', (d) => c.moves.push(d));
    c.req = (event, payload = {}) =>
      new Promise((resolve) => socket.timeout(2000).emit(event, payload, (err, res) => resolve(err ? { ok: false, error: 'timeout' } : res)));
    await new Promise((resolve) => socket.on('connect', resolve));
    return c;
  };

  /** What the browser does on party:move: leave this page, open the other game with the given seat. */
  const followTo = async (c, move) => {
    c.socket.close();
    const next = await open(move.game);
    const res = await next.req('room:resume', { roomCode: move.session.roomCode, token: move.session.token });
    assert.ok(res.ok, res.error);
    assert.ok(!res.moved);
    next.session = res.session;
    return next;
  };

  t.after(async () => {
    for (const s of sockets) s.close();
    await instance.close();
  });
  return { instance, open, followTo };
}

const until = async (pred, ms = 2000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (pred()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error('timed out');
};

test('the host takes the group to another game and back; seats and scores are kept', async (t) => {
  const { instance, open, followTo } = await setup(t);

  // Impostor room with a host and a guest.
  let ana = await open('impostor');
  let ben = await open('impostor');
  const created = await ana.req('room:create', { name: 'Ana' });
  const code = created.session.roomCode;
  const benSeat = (await ben.req('room:join', { roomCode: code, name: 'Ben' })).session;
  instance.manager.get(code).findByName('Ana').score = 3;

  assert.equal((await ben.req('room:switch', { game: 'paint' })).code, 'NOT_HOST');
  assert.equal((await ana.req('room:switch', { game: 'chess' })).code, 'BAD_INPUT');
  assert.equal((await ana.req('room:switch', { game: 'impostor' })).code, 'BAD_INPUT');

  // Switch to Color Grab: everyone is told where to go, with a seat waiting.
  assert.equal((await ana.req('room:switch', { game: 'paint' })).ok, true);
  await until(() => ana.moves.length === 1 && ben.moves.length === 1);
  assert.equal(ana.moves[0].game, 'paint');
  assert.equal(ana.moves[0].session.roomCode, code, 'same room code in the other game');
  ana = await followTo(ana, ana.moves[0]);
  ben = await followTo(ben, ben.moves[0]);
  await until(() => ben.state && ben.state.players.filter((p) => p.connected).length === 2);
  assert.equal(ben.state.code, code);
  assert.equal(ben.state.phase, 'lobby');
  assert.equal(ben.state.hostId, ana.session.playerId, 'the host is still the host');
  assert.equal(instance.manager.get(code).parked, true, 'the Impostor room waits for the group');

  // Someone joins with the code on the Impostor page: sent to where the group is.
  const cy = await open('impostor');
  const joined = await cy.req('room:join', { roomCode: code, name: 'Cy' });
  assert.equal(joined.ok, true);
  assert.equal(joined.moved.game, 'paint');
  const cyPaint = await followTo(cy, joined.moved);
  await until(() => ben.state.players.length === 3);
  assert.equal((await (await open('impostor')).req('room:join', { roomCode: code, name: 'Ben' })).code, 'NAME_TAKEN');

  // A tab still on the old game (phone was asleep) is sent after the group too.
  const stale = await open('impostor');
  const resumed = await stale.req('room:resume', { roomCode: code, token: benSeat.token });
  assert.equal(resumed.moved.game, 'paint');
  ben = await followTo(stale, resumed.moved);

  // Back to Impostor: the newcomer comes along, the score is still there.
  instance.paint.rooms.get(code).findByName('Ana').wins = 2;
  assert.equal((await ana.req('room:switch', { game: 'impostor' })).ok, true);
  await until(() => ana.moves.length === 1 && ben.moves.length === 1 && cyPaint.moves.length === 1);
  ana = await followTo(ana, ana.moves[0]);
  ben = await followTo(ben, ben.moves[0]);
  const cyBack = await followTo(cyPaint, cyPaint.moves[0]);
  await until(() => cyBack.state && cyBack.state.players.filter((p) => p.isConnected).length === 3);
  assert.equal(cyBack.state.roomCode, code);
  assert.equal(cyBack.state.phase, 'lobby');
  assert.deepEqual(cyBack.state.players.map((p) => p.name).sort(), ['Ana', 'Ben', 'Cy']);
  assert.equal(cyBack.state.players.find((p) => p.name === 'Ana').score, 3);
  assert.equal(cyBack.state.players.find((p) => p.name === 'Ana').isHost, true);
  const parked = instance.paint.rooms.get(code);
  assert.equal(parked.parked, true);
  assert.equal(parked.findByName('Ana').wins, 2, 'Color Grab wins wait for the next visit');

  // The game the group is in closes: the parked room goes with it.
  assert.equal(instance.party.taken(code), true);
  await ana.req('room:leave'); // the Impostor host leaving ends that game
  await until(() => !instance.manager.get(code));
  assert.equal(instance.paint.rooms.has(code), false);
  assert.equal(instance.party.taken(code), false);
});

test('switching is refused mid-round, and people who left are not carried along', async (t) => {
  const { instance, open, followTo } = await setup(t);

  let ana = await open('paint');
  let ben = await open('paint');
  const code = (await ana.req('room:create', { name: 'Ana' })).session.roomCode;
  await ben.req('room:join', { roomCode: code, name: 'Ben' });
  await ana.req('bot:add');

  await ana.req('round:start');
  assert.equal((await ana.req('room:switch', { game: 'impostor' })).code, 'BAD_PHASE');
  instance.paint.rooms.get(code).endsAt = Date.now();
  await until(() => ana.state && ana.state.phase === 'results');

  // From the results screen: to Impostor. Bots stay behind.
  assert.equal((await ana.req('room:switch', { game: 'impostor' })).ok, true);
  await until(() => ana.moves.length === 1 && ben.moves.length === 1);
  ana = await followTo(ana, ana.moves[0]);
  ben = await followTo(ben, ben.moves[0]);
  await until(() => ana.state && ana.state.players.length === 2);
  assert.equal(ana.state.you.isHost, true);

  // Ben leaves the group while it plays Impostor; the group returns without him.
  await ben.req('room:leave');
  await until(() => ana.state.players.length === 1);
  assert.equal((await ana.req('room:switch', { game: 'paint' })).ok, true);
  await until(() => ana.moves.length === 1);
  ana = await followTo(ana, ana.moves[0]);
  await until(() => ana.state && ana.state.phase === 'lobby');
  assert.deepEqual(ana.state.players.map((p) => [p.name, p.isBot]).sort(), [['Ana', false], [ana.state.players.find((p) => p.isBot).name, true]].sort());
  assert.equal(ana.state.hostId, ana.session.playerId);
});
