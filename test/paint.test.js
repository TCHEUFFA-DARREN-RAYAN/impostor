'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { io: connect } = require('socket.io-client');
const { Arena } = require('../src/paint/Arena');
const { PaintRoom } = require('../src/paint/PaintRoom');
const { FIELDS } = require('../src/paint/fields');
const paintConfig = require('../src/paint/config');
const { createApp } = require('../server');

const RIGHT = 0;
const DOWN = Math.PI / 2;
const LEFT = Math.PI;
const UP = -Math.PI / 2;

/** Puts a player's head in the middle of cell (cx, cy) with a (2r+1)² base, without random spawning. */
function place(arena, num, cx, cy, heading, r = 1) {
  const p = arena.addPlayer(num, { spawn: false });
  p.x = cx + 0.5;
  p.y = cy + 0.5;
  p.a = heading;
  p.ta = heading;
  p.alive = true;
  for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) arena.setOwner(arena.idx(cx + dx, cy + dy), num);
  return p;
}

/** Steps the arena `ticks` times; `each(t)` can steer before every step. */
function run(arena, ticks, each = () => {}) {
  const events = [];
  for (let t = 1; t <= ticks; t++) {
    each(t);
    events.push(...arena.step(t * 50).e);
  }
  return events;
}

/** Like run(), but stops after the tick in which `num` closes a shape. */
function runUntilCapture(arena, num, ticks, each = () => {}) {
  for (let t = 1; t <= ticks; t++) {
    each(t);
    if (arena.step(t * 50).e.some((e) => e.type === 'capture' && e.num === num)) return t;
  }
  return null;
}

/** Steers a player through waypoints (cell coordinates) like a person would. */
function follow(arena, p, waypoints) {
  return () => {
    while (waypoints.length && Math.hypot(waypoints[0][0] - p.x, waypoints[0][1] - p.y) < 1.2) waypoints.shift();
    if (waypoints.length) arena.steer(p.num, Math.atan2(waypoints[0][1] - p.y, waypoints[0][0] - p.x));
  };
}

/** Checks grid and per-player bookkeeping agree. */
function assertConsistent(arena) {
  const counts = new Map();
  for (let i = 0; i < arena.owner.length; i++) {
    if (arena.blocked[i]) {
      assert.equal(arena.owner[i], 0, `wall cell ${i} has an owner`);
      assert.equal(arena.trail[i], 0, `wall cell ${i} has a trail`);
    }
    if (arena.owner[i]) counts.set(arena.owner[i], (counts.get(arena.owner[i]) || 0) + 1);
  }
  for (const p of arena.players.values()) {
    assert.equal(p.cells, counts.get(p.num) || 0, `cell count of player ${p.num}`);
    for (const i of p.trail) {
      assert.ok(arena.trail[i] === p.num || arena.shared.get(i)?.has(p.num), `trail cell of player ${p.num}`);
    }
    if (!p.alive) assert.equal(p.trail.length, 0);
  }
  let trailCells = 0;
  for (let i = 0; i < arena.trail.length; i++) if (arena.trail[i]) trailCells += 1 + (arena.shared.get(i)?.size || 0);
  for (const [i, extra] of arena.shared) {
    assert.ok(arena.trail[i] && extra.size > 0 && !extra.has(arena.trail[i]), `shared line cell ${i}`);
  }
  assert.equal(trailCells, [...arena.players.values()].reduce((n, p) => n + p.trail.length, 0));
}

// ── Arena rules ─────────────────────────────────────────────────────────────

test('the line is about three cells wide and has no gaps, even diagonally', () => {
  const a = new Arena(60, 60);
  const p = place(a, 1, 10, 10, Math.PI / 4);
  run(a, 40);
  assert.equal(p.alive, true);
  // Every cell under the middle of the line is painted, and so are the cells
  // one step to each side of it.
  for (let d = 6; d < 24; d += 0.5) {
    const x = 10.5 + d * Math.SQRT1_2;
    const y = 10.5 + d * Math.SQRT1_2;
    for (const off of [-1, 0, 1]) {
      const i = a.cellAt(x - off * Math.SQRT1_2, y + off * Math.SQRT1_2);
      assert.equal(a.trail[i], 1, `line cell at distance ${d}, offset ${off}`);
    }
    assert.equal(a.trail[a.cellAt(x - 3 * Math.SQRT1_2, y + 3 * Math.SQRT1_2)], 0, 'not wider than that');
  }
  assertConsistent(a);
});

test("your own fresh line never knocks you out, however hard you turn", () => {
  const a = new Arena(80, 80);
  const p = place(a, 1, 40, 40, 0, 2);
  // Zigzag hard for a while (no full loop), then check we are still alive.
  const events = run(a, 60, (t) => a.steer(1, Math.floor(t / 6) % 2 ? 1.2 : -1.2));
  assert.equal(p.alive, true, JSON.stringify(events.filter((e) => e.type === 'death')));
});

test('leaving your land draws a trail; coming back claims the loop and what it encloses', () => {
  const a = new Arena(40, 40);
  const p = place(a, 1, 10, 10, RIGHT, 2);
  run(a, 6);
  assert.ok(p.trail.length > 0, 'a trail outside the land');
  assert.ok(runUntilCapture(a, 1, 200, follow(a, p, [[22, 10.5], [22, 22], [10.5, 22], [10.5, 11]])));
  assert.equal(p.alive, true);
  assert.equal(p.trail.length, 0, 'trail turned into land');
  assert.ok(p.cells > 150, `the box and its inside are claimed (${p.cells} cells)`);
  assert.equal(a.owner[a.idx(16, 16)], 1, 'a cell in the middle of the box');
  assertConsistent(a);
});

test('round shapes work: circling back home claims a disc', () => {
  const a = new Arena(40, 40);
  const p = place(a, 1, 20, 12, RIGHT, 2);
  assert.ok(runUntilCapture(a, 1, 80, () => a.steer(p.num, p.a + 0.2))); // keep turning right
  assert.equal(p.alive, true);
  assert.equal(p.trail.length, 0);
  assert.ok(p.cells > 40, `a round area was claimed (${p.cells} cells)`);
  assert.equal(a.owner[a.idx(20, 15)], 1, 'the middle of the circle');
  assertConsistent(a);
});

/** Gives `num` a block of land (inclusive cell range). */
function land(arena, num, x0, y0, x1, y1) {
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) arena.setOwner(arena.idx(x, y), num);
}

test("driving through someone's line knocks them out once you close your shape", () => {
  const a = new Arena(120, 60);
  const victim = place(a, 1, 5, 30, RIGHT);
  const hunter = place(a, 2, 20, 52, UP); // crosses the line well behind the victim's head
  land(a, 2, 18, 10, 22, 12); // more hunter land straight ahead, past the line
  const crossing = run(a, 40);
  assert.equal(victim.alive, true, 'crossing the line is not enough');
  assert.ok(crossing.some((e) => e.type === 'slice' && e.num === 1 && e.by === 2));
  assertConsistent(a);
  const closing = run(a, 20);
  assert.equal(victim.alive, false);
  assert.equal(victim.cells, 0, 'knocked-out players lose their land');
  assert.equal(hunter.alive, true);
  assert.equal(hunter.kills, 1);
  assert.ok(closing.some((e) => e.type === 'death' && e.num === 1 && e.cause === 'cut' && e.by === 2));
  assertConsistent(a);
});

test('a cut line is safe again if its owner gets home before the cutter closes', () => {
  const a = new Arena(120, 60);
  const victim = place(a, 1, 5, 30, RIGHT);
  const hunter = place(a, 2, 20, 52, UP);
  land(a, 2, 18, 10, 22, 12);
  land(a, 1, 40, 29, 42, 31); // the victim reaches this before the hunter closes
  const events = run(a, 60);
  assert.ok(events.some((e) => e.type === 'slice' && e.num === 1 && e.by === 2));
  assert.ok(events.some((e) => e.type === 'capture' && e.num === 2), 'the hunter did close its shape');
  assert.equal(victim.alive, true);
  assert.equal(hunter.kills, 0);
  assertConsistent(a);
});

test('cutting a line while standing on your own land knocks them out at once', () => {
  const a = new Arena(120, 60);
  const victim = place(a, 1, 5, 30, RIGHT);
  const hunter = place(a, 2, 20, 56, UP);
  land(a, 2, 16, 26, 24, 55); // the hunter stays on its own land; the victim's line runs over it
  const events = run(a, 36);
  assert.equal(hunter.trail.length, 0);
  assert.equal(victim.alive, false);
  assert.equal(hunter.kills, 1);
  assert.ok(events.some((e) => e.type === 'death' && e.num === 1 && e.cause === 'cut' && e.by === 2));
  assert.ok(!events.some((e) => e.type === 'slice'));
  assertConsistent(a);
});

test('crossing your own trail is harmless; the walls knock you out', () => {
  const a = new Arena(40, 40);
  const looper = place(a, 1, 3, 3, RIGHT);
  looper.x = 20.5; // far from its land
  looper.y = 20.5;
  const events = run(a, 40, () => a.steer(1, looper.a + 1)); // tightest possible circle
  assert.equal(looper.alive, true, 'circled over its own line several times');
  assert.equal(events.filter((e) => e.type === 'death').length, 0);

  const b = new Arena(20, 20);
  const runner = place(b, 1, 1, 10, LEFT);
  const events2 = run(b, 4);
  assert.equal(runner.alive, false);
  assert.ok(events2.some((e) => e.num === 1 && e.cause === 'wall'));
});

test('closing a loop around someone eats them', () => {
  const a = new Arena(20, 20);
  const eater = place(a, 1, 5, 5, UP); // land: x 4..6, y 4..6
  const cells = [];
  for (let x = 7; x <= 14; x++) cells.push([x, 5]);
  for (let y = 6; y <= 14; y++) cells.push([14, y]);
  for (let x = 13; x >= 5; x--) cells.push([x, 14]);
  for (let y = 13; y >= 7; y--) cells.push([5, y]);
  for (const [x, y] of cells) {
    const i = a.idx(x, y);
    a.trail[i] = 1;
    eater.trail.push(i);
  }
  eater.y = 7.5; // on the last trail cell, about to re-enter its land
  const prey = place(a, 2, 10, 10, RIGHT, 0);
  const events = run(a, 1);
  assert.equal(prey.alive, false);
  assert.equal(eater.kills, 1);
  assert.ok(events.some((e) => e.num === 2 && e.cause === 'eaten' && e.by === 1));
  assertConsistent(a);
});

test('heads meeting: the one standing on its own land survives', () => {
  const a = new Arena(30, 30);
  const home = place(a, 1, 10, 10, RIGHT, 2); // land x 8..12
  home.x = 11.6;
  const visitor = place(a, 2, 20, 10, LEFT, 0);
  visitor.x = 13.0;
  const events = run(a, 1); // home -> 12.35 (own land), visitor -> 12.25
  assert.equal(home.alive, true);
  assert.equal(visitor.alive, false);
  assert.ok(events.some((e) => e.num === 2 && e.cause === 'crash' && e.by === 1));
});

test('wall cells of shaped fields are never entered or claimed', () => {
  const blocked = new Uint8Array(400);
  blocked[10 * 20 + 12] = 1; // (12, 10)
  const a = new Arena(20, 20, { blocked });
  const p = place(a, 1, 10, 10, RIGHT);
  const events = run(a, 3);
  assert.equal(p.alive, false);
  assert.ok(events.some((e) => e.cause === 'wall'));
  assertConsistent(a);
});

test('random bot games keep the grid consistent on every field', () => {
  let seed = 7;
  const rng = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  for (const field of FIELDS) {
    const room = new PaintRoom('0000', { rng });
    const host = room.addPlayer('Host', { asHost: true });
    room.attach(host, 'sock');
    for (let i = 0; i < 7; i++) room.addBot(host);
    room.setField(host, field.id);
    room.start(host, 0);
    room.humansAtStart = 0; // let the round run even though the host never steers
    room.arena.players.get(host.num).bot = room.arena.newBot();
    for (let now = 50; room.phase !== 'results' && now < 400000; now += 50) {
      room.update(now);
      if (now % 1000 === 0) assertConsistent(room.arena);
    }
    assert.equal(room.phase, 'results', `${field.id} round ended`);
    assertConsistent(room.arena);
  }
});

// ── Room ────────────────────────────────────────────────────────────────────

test('a round ends when only one avatar is left; survivors rank first', () => {
  const room = new PaintRoom('0000');
  const host = room.addPlayer('Host', { asHost: true });
  room.attach(host, 'sock');
  const bot = room.addBot(host);
  room.start(host, 0);
  room.update(paintConfig.COUNTDOWN_MS); // countdown over
  assert.equal(room.phase, 'playing');
  room.arena.kill(room.arena.players.get(bot.num), { cause: 'wall' }, 0);
  room.update(paintConfig.COUNTDOWN_MS + 100);
  assert.equal(room.phase, 'playing', 'short pause before results');
  room.update(paintConfig.COUNTDOWN_MS + 100 + paintConfig.END_DELAY_MS);
  assert.equal(room.phase, 'results');
  assert.equal(room.results.rows[0].id, host.id);
  assert.equal(room.results.rows[0].alive, true);
  assert.equal(room.results.rows[1].alive, false);
  assert.equal(host.wins, 1);
});

test('no-limit rounds ignore the clock and end when one avatar is left', () => {
  const room = new PaintRoom('0000');
  const host = room.addPlayer('Host', { asHost: true });
  room.attach(host, 'sock');
  const bot = room.addBot(host);
  room.setRoundSeconds(host, 0);
  room.start(host, 0);
  const arena = room.arena;
  arena.step = () => arena.tickPayload(); // freeze the avatars: only the clock moves
  const late = paintConfig.COUNTDOWN_MS + 5 * 60 * 1000;
  room.update(paintConfig.COUNTDOWN_MS);
  room.update(late);
  assert.equal(room.phase, 'playing', 'still going long after the longest timed round');
  arena.kill(arena.players.get(bot.num), { cause: 'wall' }, late);
  room.update(late + 50);
  room.update(late + 50 + paintConfig.END_DELAY_MS);
  assert.equal(room.phase, 'results');
  assert.equal(room.results.reason, 'last');
  assert.equal(room.results.rows[0].id, host.id);
  assert.equal(room.results.rows[0].wins, 1);
  assert.equal(room.players.length, 2, 'everyone keeps their seat for the next round');
});

test('looks: colours are unique per room, icons are validated', () => {
  const room = new PaintRoom('0000');
  const a = room.addPlayer('A', { asHost: true, color: 3, icon: 'star' });
  const b = room.addPlayer('B', { color: 3, icon: 'nope' });
  assert.equal(a.color, 3);
  assert.notEqual(b.color, 3, 'taken colour falls back to a free one');
  assert.ok(paintConfig.ICONS.includes(b.icon));
  assert.throws(() => room.setLook(b, { color: 3 }), /already has that colour/);
  assert.throws(() => room.setLook(b, { icon: 'nope' }), /Unknown icon/);
  assert.deepEqual(room.setLook(b, { icon: 'ghost', color: 9 }), { icon: 'ghost', color: 9 });
});

test('players who join mid-round watch until the next round', () => {
  const room = new PaintRoom('0000');
  const host = room.addPlayer('Host', { asHost: true });
  room.attach(host, 'sock');
  room.start(host, 0);
  const late = room.addPlayer('Late');
  assert.equal(room.arena.players.has(late.num), false);
});

// ── Socket protocol ─────────────────────────────────────────────────────────

test('socket flow: create, join, look, settings, bots, round, ticks, results', async () => {
  const config = { ...paintConfig, COUNTDOWN_MS: 200, RATE_LIMIT_BURST: 1000, RATE_LIMIT_PER_SEC: 1000 };
  const instance = createApp({ paintConfig: config });
  await new Promise((resolve) => instance.server.listen(0, resolve));
  const url = `http://localhost:${instance.server.address().port}/paint`;

  const client = () => {
    const socket = connect(url, { transports: ['websocket'], forceNew: true, reconnection: false });
    const c = { socket, meta: null, arena: null, ticks: 0 };
    socket.on('room', (m) => (c.meta = m));
    socket.on('arena', (a) => (c.arena = a));
    socket.on('t', () => c.ticks++);
    c.req = (event, payload = {}) => new Promise((resolve) => socket.timeout(2000).emit(event, payload, (err, res) => resolve(err ? { ok: false } : res)));
    c.ready = new Promise((resolve) => socket.on('connect', resolve));
    return c;
  };
  const until = async (pred, ms = 3000) => {
    const end = Date.now() + ms;
    while (!pred()) {
      if (Date.now() > end) throw new Error('timed out');
      await new Promise((r) => setTimeout(r, 20));
    }
  };

  const host = client();
  const guest = client();
  try {
    await Promise.all([host.ready, guest.ready]);
    const created = await host.req('room:create', { name: 'Host', icon: 'crown', color: 2 });
    assert.equal(created.ok, true);
    const code = created.session.roomCode;

    const joined = await guest.req('room:join', { roomCode: code, name: 'Guest', color: 2 });
    assert.equal(joined.ok, true);
    await until(() => guest.meta && guest.meta.players.length === 2);
    assert.notEqual(guest.meta.players[1].color, 2);
    assert.equal(guest.meta.players[0].icon, 'crown');
    assert.ok(!JSON.stringify(guest.meta).includes(created.session.token), 'tokens are never broadcast');

    assert.equal((await guest.req('look', { color: 2 })).ok, false);
    assert.equal((await guest.req('settings', { field: 'moon' })).code, 'NOT_HOST');
    assert.equal((await host.req('settings', { field: 'moon', roundSeconds: 60 })).ok, true);
    assert.equal((await host.req('bot:add')).ok, true);
    await until(() => guest.meta.players.length === 3 && guest.meta.fieldChoice === 'moon');

    assert.equal((await host.req('round:start')).ok, true);
    await until(() => guest.arena && guest.meta.phase === 'countdown');
    assert.equal(guest.arena.p.length, 3);
    assert.equal(guest.meta.field, 'moon');
    await until(() => guest.meta.phase === 'playing');
    guest.socket.emit('steer', 1.2);
    await until(() => guest.ticks > 5);

    // Finish the round right away.
    const room = instance.paint.rooms.get(code);
    room.endsAt = Date.now();
    await until(() => guest.meta.phase === 'results');
    assert.equal(guest.meta.results.rows.length, 3);

    // Host leaves: the guest takes over.
    await host.req('room:leave');
    await until(() => guest.meta.hostId === joined.session.playerId);
  } finally {
    host.socket.close();
    guest.socket.close();
    await instance.close();
  }
});
