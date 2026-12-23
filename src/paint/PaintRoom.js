'use strict';

const crypto = require('node:crypto');
const defaultConfig = require('./config');
const { Arena } = require('./Arena');
const { FIELDS, FIELD_IDS, getField, buildMask } = require('./fields');
const { GameError, randomId, sameName } = require('../utils');

const BOT_NAMES = ['Bolt', 'Pixel', 'Nova', 'Zigzag', 'Comet', 'Blob', 'Turbo', 'Echo', 'Mochi', 'Rocket', 'Sprout', 'Fizz'];

/** One Color Grab room: seats, host, phases and the arena of the current round. */
class PaintRoom {
  constructor(code, { config = defaultConfig, rng = Math.random, now = Date.now() } = {}) {
    this.code = code;
    this.config = config;
    this.rng = rng;
    this.players = []; // join order
    this.hostId = null;
    this.phase = 'lobby'; // lobby | countdown | playing | results
    this.roundSeconds = config.DEFAULT_ROUND_SECONDS;
    this.fieldChoice = config.DEFAULT_FIELD; // a field id or 'random'
    this.field = getField(config.DEFAULT_FIELD); // field of the current/last round
    this.arena = null;
    this.round = 0;
    this.startsAt = 0;
    this.endsAt = 0;
    this.endingAt = null;
    this.startedWith = 0;
    this.humansAtStart = 0;
    this.results = null;
    this.hostAwaySince = null;
    this.emptySince = now;
    this.parked = false; // true while the group is away playing another game
  }

  // ── Seats ───────────────────────────────────────────────────────────────

  get humans() {
    return this.players.filter((p) => !p.isBot);
  }

  get connectedHumans() {
    return this.players.filter((p) => !p.isBot && p.socketId);
  }

  get inRound() {
    return this.phase === 'countdown' || this.phase === 'playing';
  }

  getPlayer(id) {
    return this.players.find((p) => p.id === id) || null;
  }

  byNum(num) {
    return this.players.find((p) => p.num === num) || null;
  }

  findByToken(token) {
    if (typeof token !== 'string' || !token) return null;
    return this.players.find((p) => p.token === token) || null;
  }

  findByName(name) {
    return this.humans.find((p) => sameName(p.name, name)) || null;
  }

  isHost(p) {
    return Boolean(p) && p.id === this.hostId;
  }

  assertHost(p) {
    if (!this.isHost(p)) throw new GameError('Only the host can do that.', 'NOT_HOST');
  }

  assertNotInRound() {
    if (this.inRound) throw new GameError('Wait for the round to finish.', 'BAD_PHASE');
  }

  freeNum() {
    for (let n = 1; n <= 255; n++) if (!this.players.some((p) => p.num === n)) return n;
    throw new GameError('This room is full.', 'ROOM_FULL');
  }

  colorFree(color, except = null) {
    return !this.players.some((p) => p !== except && p.color === color);
  }

  pickColor(wanted, except = null) {
    if (Number.isInteger(wanted) && wanted >= 0 && wanted < this.config.COLOR_COUNT && this.colorFree(wanted, except)) return wanted;
    for (let c = 0; c < this.config.COLOR_COUNT; c++) if (this.colorFree(c, except)) return c;
    return 0;
  }

  pickIcon(wanted) {
    const icons = this.config.ICONS;
    return icons.includes(wanted) ? wanted : icons[crypto.randomInt(icons.length)];
  }

  addPlayer(name, { asHost = false, isBot = false, icon = null, color = null } = {}) {
    if (this.players.length >= this.config.MAX_PLAYERS) throw new GameError('This room is full.', 'ROOM_FULL');
    const p = {
      id: randomId(),
      token: isBot ? null : randomId(18),
      name,
      num: this.freeNum(),
      icon: this.pickIcon(icon),
      color: this.pickColor(color),
      isBot,
      socketId: null,
      wins: 0,
    };
    this.players.push(p);
    if (asHost) this.hostId = p.id;
    return p; // players who arrive mid-round play from the next round
  }

  addBot(by) {
    this.assertHost(by);
    const bots = this.players.filter((p) => p.isBot);
    if (bots.length >= this.config.MAX_BOTS) throw new GameError(`At most ${this.config.MAX_BOTS} bots.`, 'TOO_MANY_BOTS');
    const taken = new Set(this.players.map((p) => p.name));
    const free = BOT_NAMES.filter((n) => !taken.has(n));
    const name = free.length ? free[crypto.randomInt(free.length)] : `Bot ${bots.length + 1}`;
    return this.addPlayer(name, { isBot: true });
  }

  setLook(p, { icon, color }) {
    if (icon !== undefined) {
      if (!this.config.ICONS.includes(icon)) throw new GameError('Unknown icon.', 'BAD_INPUT');
      p.icon = icon;
    }
    if (color !== undefined) {
      if (!Number.isInteger(color) || color < 0 || color >= this.config.COLOR_COUNT) throw new GameError('Unknown colour.', 'BAD_INPUT');
      if (!this.colorFree(color, p)) throw new GameError('Someone already has that colour.', 'COLOR_TAKEN');
      p.color = color;
    }
    return { icon: p.icon, color: p.color };
  }

  removePlayer(id, now = Date.now()) {
    const index = this.players.findIndex((p) => p.id === id);
    if (index === -1) return null;
    const [p] = this.players.splice(index, 1);
    if (this.arena) this.arena.removePlayer(p.num);
    if (this.isHost(p)) this.handOverHost(now);
    if (!this.connectedHumans.length && !this.emptySince) this.emptySince = now;
    return p;
  }

  kick(by, id) {
    this.assertHost(by);
    const target = this.getPlayer(id);
    if (!target) throw new GameError('That player already left.', 'NOT_FOUND');
    if (this.isHost(target)) throw new GameError("You can't remove the host.", 'BAD_TARGET');
    return this.removePlayer(id);
  }

  handOverHost(now = Date.now()) {
    const others = this.humans.filter((p) => p.id !== this.hostId);
    const next = others.find((p) => p.socketId) || others[0] || null;
    this.hostId = next ? next.id : null;
    this.hostAwaySince = next && !next.socketId ? now : null;
    return next;
  }

  rotateToken(p) {
    p.token = randomId(18);
  }

  attach(p, socketId) {
    p.socketId = socketId;
    this.emptySince = null;
    if (this.isHost(p)) this.hostAwaySince = null;
    if (this.arena) this.arena.setActive(p.num, true);
  }

  detach(p, now = Date.now()) {
    p.socketId = null;
    if (this.isHost(p)) this.hostAwaySince = now;
    if (!this.connectedHumans.length) this.emptySince = now;
    if (this.arena) this.arena.setActive(p.num, false);
  }

  // ── Settings ────────────────────────────────────────────────────────────

  setRoundSeconds(by, seconds) {
    this.assertHost(by);
    this.assertNotInRound();
    if (!this.config.ROUND_SECONDS_OPTIONS.includes(seconds)) throw new GameError('Pick a listed round length.', 'BAD_INPUT');
    this.roundSeconds = seconds;
    return seconds;
  }

  setField(by, id) {
    this.assertHost(by);
    this.assertNotInRound();
    if (id !== 'random' && !FIELD_IDS.includes(id)) throw new GameError('Unknown field.', 'BAD_INPUT');
    this.fieldChoice = id;
    return id;
  }

  arenaSize(field) {
    const c = this.config;
    const base = Math.max(c.ARENA_MIN, Math.min(c.ARENA_MAX, c.ARENA_MIN + c.ARENA_PER_PLAYER * this.players.length));
    return Math.min(c.ARENA_ABSOLUTE_MAX, Math.round(base / Math.sqrt(field.fill)));
  }

  // ── Rounds ──────────────────────────────────────────────────────────────

  start(by, now = Date.now()) {
    this.assertHost(by);
    this.assertNotInRound();
    const playing = this.players.filter((p) => p.isBot || p.socketId);
    if (!playing.length) throw new GameError('Nobody is here to play.', 'NO_PLAYERS');

    this.field = this.fieldChoice === 'random' ? FIELDS[Math.floor(this.rng() * FIELDS.length)] : getField(this.fieldChoice);
    const size = this.arenaSize(this.field);
    this.arena = new Arena(size, size, {
      rng: this.rng,
      respawnMs: this.config.RESPAWN_MS,
      spawnRadius: this.config.SPAWN_RADIUS,
      speed: this.config.SPEED,
      turnRate: this.config.TURN_RATE,
      trailRadius: this.config.TRAIL_RADIUS,
      blocked: buildMask(this.field.shape, size),
    });
    for (const p of playing) this.arena.addPlayer(p.num, { bot: p.isBot, now });
    this.arena.flush(); // everyone gets the full arena right after this

    this.startedWith = playing.length;
    this.humansAtStart = playing.filter((p) => !p.isBot).length;
    this.round++;
    this.phase = 'countdown';
    this.results = null;
    this.endingAt = null;
    this.startsAt = now + this.config.COUNTDOWN_MS;
    this.endsAt = this.startsAt + (this.roundSeconds || this.config.NO_LIMIT_CAP_SECONDS) * 1000;
  }

  /** Heading in radians (0 = right, π/2 = down). */
  steer(p, angle) {
    if (!this.arena || !this.inRound) return;
    this.arena.steer(p.num, angle, { countdown: this.phase === 'countdown' });
  }

  /** Is the round decided (too few avatars left)? */
  decided() {
    const alive = this.arena.alive;
    if (this.startedWith >= 2 && alive.length <= 1) return 'last';
    if (alive.length === 0) return 'last';
    if (this.humansAtStart > 0 && !alive.some((a) => !this.byNum(a.num)?.isBot)) return 'humans';
    return null;
  }

  /** Advances timers. Returns { tick, started, ended } for the network layer. */
  update(now = Date.now()) {
    const out = { tick: null, started: false, ended: false };
    if (this.phase === 'countdown') {
      if (now < this.startsAt) {
        out.tick = this.arena.tickPayload(); // shows direction changes during the countdown
        return out;
      }
      this.phase = 'playing';
      out.started = true;
    }
    if (this.phase === 'playing') {
      out.tick = this.arena.step(now);
      if (!this.endingAt && this.decided()) this.endingAt = now + this.config.END_DELAY_MS;
      if (now >= this.endsAt || (this.endingAt && now >= this.endingAt)) {
        this.finish(now >= this.endsAt ? 'time' : this.decided() || 'last');
        out.ended = true;
      }
    }
    return out;
  }

  finish(reason = 'time') {
    const arena = this.arena;
    const total = arena.openCells;
    const pct = (cells) => Math.round((cells / total) * 1000) / 10;
    const rows = [];
    for (const p of this.players) {
      const a = arena.players.get(p.num);
      if (!a) continue;
      rows.push({
        id: p.id,
        num: p.num,
        name: p.name,
        icon: p.icon,
        color: p.color,
        isBot: p.isBot,
        alive: a.alive,
        percent: pct(a.cells),
        best: pct(a.best),
        kills: a.kills,
        diedAt: a.diedAt,
        cells: a.cells,
      });
    }
    // Survivors by land, then the knocked-out by how long they lasted.
    rows.sort((a, b) => {
      if (a.alive !== b.alive) return a.alive ? -1 : 1;
      if (a.alive) return b.cells - a.cells || b.kills - a.kills;
      return b.diedAt - a.diedAt || b.best - a.best;
    });
    for (const r of rows) {
      delete r.cells;
      delete r.diedAt;
    }
    if (rows.length) {
      const winner = this.getPlayer(rows[0].id);
      if (winner) winner.wins++;
    }
    for (const r of rows) r.wins = this.getPlayer(r.id)?.wins ?? 0;
    this.phase = 'results';
    this.results = { round: this.round, reason, rows };
  }

  backToLobby(by) {
    this.assertHost(by);
    this.assertNotInRound();
    this.toLobby();
  }

  toLobby() {
    this.phase = 'lobby';
    this.arena = null;
    this.results = null;
  }

  /** Room state shared by everyone (no secrets: tokens are never included). */
  meta(now = Date.now()) {
    return {
      code: this.code,
      phase: this.phase,
      round: this.round,
      hostId: this.hostId,
      roundSeconds: this.roundSeconds,
      roundOptions: this.config.ROUND_SECONDS_OPTIONS,
      fieldChoice: this.fieldChoice,
      field: this.field.id,
      fields: FIELDS.map((f) => ({ id: f.id, name: f.name })),
      icons: this.config.ICONS,
      colorCount: this.config.COLOR_COUNT,
      maxPlayers: this.config.MAX_PLAYERS,
      maxBots: this.config.MAX_BOTS,
      tickMs: this.config.TICK_MS,
      startsAt: this.startsAt,
      endsAt: this.endsAt,
      serverNow: now,
      players: this.players.map((p) => ({
        id: p.id,
        num: p.num,
        name: p.name,
        icon: p.icon,
        color: p.color,
        isBot: p.isBot,
        connected: p.isBot || Boolean(p.socketId),
        wins: p.wins,
      })),
      results: this.results,
    };
  }
}

module.exports = { PaintRoom };
