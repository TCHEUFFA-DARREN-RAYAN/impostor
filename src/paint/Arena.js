'use strict';

/**
 * Color Grab arena: the grid, the avatars and the rules. No networking, no
 * timers: call step(now) once per tick. Deterministic given `rng`.
 *
 * Movement is free-direction: every avatar has a heading (radians, 0 = right,
 * π/2 = down) and turns smoothly towards the heading its player asks for, at
 * most `turnRate` per tick, moving `speed` cells per tick.
 *
 * Land and lines live on a fine grid of cells. An avatar is about three cells
 * wide and, outside its land, paints a line as wide as itself (`trailRadius`).
 * Clients draw the cells as smooth shapes.
 *
 * Rules
 *  - Outside your own land you draw a line. Get back to your land and the
 *    line plus everything it encloses becomes yours, including other
 *    players' land (any shape works).
 *  - Lines can cross. Drive through someone's line and then close your
 *    shape (get back to your land): they are out. If you are standing on
 *    your own land when you cut their line, they are out at once. They are
 *    safe again if they get home before you close.
 *  - Close a shape around someone: they are eaten (out).
 *  - Touch a wall: you are out. Your own line is harmless to cross.
 *  - Two heads meet: whoever stands on their own land survives, otherwise both
 *    are out.
 *  - Lose all your land: you are out.
 *  - Out players lose their land. With `respawnMs` set they come back after
 *    that delay; with `respawnMs: null` (the default) they wait for the next
 *    round.
 *
 * Players are identified by a small number (1..255) used directly in the grid.
 */

const TAU = Math.PI * 2;

/** Normalises an angle to (-π, π]. */
function norm(a) {
  a %= TAU;
  if (a > Math.PI) a -= TAU;
  else if (a <= -Math.PI) a += TAU;
  return a;
}

const round1 = (v) => Math.round(v * 10) / 10;
const round2 = (v) => Math.round(v * 100) / 100;

class Arena {
  constructor(
    width,
    height,
    { rng = Math.random, respawnMs = null, spawnRadius = 6, blocked = null, speed = 0.75, turnRate = 0.28, trailRadius = 1.5, headRadius = 1, wallMargin = 1 } = {}
  ) {
    this.w = width;
    this.h = height;
    this.owner = new Uint8Array(width * height); // land: player number or 0
    this.trail = new Uint8Array(width * height); // line: player number or 0
    this.shared = new Map(); // cells where lines overlap: index → Set of the extra players
    this.blocked = blocked || new Uint8Array(width * height); // 1 = wall
    this.players = new Map();
    this.rng = rng;
    this.respawnMs = respawnMs;
    this.spawnRadius = spawnRadius;
    this.speed = speed;
    this.turnRate = turnRate;
    this.trailRadius = trailRadius;
    this.headRadius = headRadius;
    this.wallMargin = wallMargin;
    this.tick = 0;
    this.changed = new Set();
    this.events = [];
  }

  idx(x, y) {
    return y * this.w + x;
  }

  /** Grid cell is inside the field and not a wall. */
  open(cx, cy) {
    return cx >= 0 && cy >= 0 && cx < this.w && cy < this.h && !this.blocked[cy * this.w + cx];
  }

  /** Cell index under a point, or -1 outside the grid. */
  cellAt(x, y) {
    const cx = Math.floor(x);
    const cy = Math.floor(y);
    return cx >= 0 && cy >= 0 && cx < this.w && cy < this.h ? cy * this.w + cx : -1;
  }

  /** Would an avatar centred on (x, y) touch a wall or the edge? */
  hitsWall(x, y) {
    const m = this.wallMargin;
    const free = (px, py) => this.open(Math.floor(px), Math.floor(py));
    return !free(x, y) || !free(x + m, y) || !free(x - m, y) || !free(x, y + m) || !free(x, y - m);
  }

  get alive() {
    return [...this.players.values()].filter((p) => p.alive);
  }

  newBot() {
    return { waypoints: [], goHome: false, out: 0, maxOut: 40 + Math.floor(this.rng() * 70), home: null, homeAt: -99 };
  }

  addPlayer(num, { bot = false, now = 0, spawn = true } = {}) {
    const p = {
      num,
      x: 0,
      y: 0,
      a: 0, // heading
      ta: null, // heading asked for (null: keep going)
      alive: false,
      active: true, // false while a human is disconnected: no respawn
      trail: [], // line cells
      pts: [], // centre of the line, for clients that join mid-round
      lineId: 0, // changes whenever the line is closed or lost
      cuts: new Map(), // lines this player drove through while drawing: victim num → their lineId
      sliced: false, // someone drove through this line and has not closed yet
      cells: 0,
      best: 0,
      kills: 0,
      deaths: 0,
      diedAt: null, // tick of the last death
      respawnAt: now,
      lastTakenBy: null,
      bot: bot ? this.newBot() : null,
    };
    this.players.set(num, p);
    if (spawn) this.spawn(p);
    return p;
  }

  removePlayer(num) {
    const p = this.players.get(num);
    if (!p) return;
    this.clear(p);
    this.players.delete(num);
  }

  setActive(num, active) {
    const p = this.players.get(num);
    if (p) p.active = active;
  }

  /** Sets the heading a player wants. During the countdown it applies at once. */
  steer(num, angle, { countdown = false } = {}) {
    const p = this.players.get(num);
    if (!p || !p.alive || typeof angle !== 'number' || !Number.isFinite(angle)) return;
    p.ta = norm(angle);
    if (countdown) p.a = p.ta;
  }

  /**
   * Cells entered when moving from (x0, y0) to (x1, y1), in order, excluding
   * the starting cell. 4-connected (corners are crossed via a side cell).
   * A cell outside the grid is returned as -1 and ends the walk.
   */
  traverse(x0, y0, x1, y1) {
    let cx = Math.floor(x0);
    let cy = Math.floor(y0);
    const ex = Math.floor(x1);
    const ey = Math.floor(y1);
    const dx = x1 - x0;
    const dy = y1 - y0;
    const stepX = dx > 0 ? 1 : -1;
    const stepY = dy > 0 ? 1 : -1;
    const tDeltaX = dx !== 0 ? 1 / Math.abs(dx) : Infinity;
    const tDeltaY = dy !== 0 ? 1 / Math.abs(dy) : Infinity;
    let tMaxX = dx !== 0 ? (stepX > 0 ? cx + 1 - x0 : x0 - cx) * tDeltaX : Infinity;
    let tMaxY = dy !== 0 ? (stepY > 0 ? cy + 1 - y0 : y0 - cy) * tDeltaY : Infinity;
    const out = [];
    for (let guard = 0; (cx !== ex || cy !== ey) && guard < 16; guard++) {
      if (tMaxX < tMaxY) {
        cx += stepX;
        tMaxX += tDeltaX;
      } else {
        cy += stepY;
        tMaxY += tDeltaY;
      }
      if (cx < 0 || cy < 0 || cx >= this.w || cy >= this.h) {
        out.push(-1);
        break;
      }
      out.push(cy * this.w + cx);
    }
    return out;
  }

  /** Paints one line cell for p (never over its own land or walls). Lines may overlap. */
  paint(p, i) {
    if (this.blocked[i] || this.owner[i] === p.num) return;
    const t = this.trail[i];
    if (t === p.num) return;
    if (t) {
      let extra = this.shared.get(i);
      if (!extra) this.shared.set(i, (extra = new Set()));
      if (extra.has(p.num)) return;
      extra.add(p.num);
    } else this.trail[i] = p.num;
    p.trail.push(i);
  }

  /** Calls fn(num) for every line lying on cell i. */
  eachLine(i, fn) {
    const t = this.trail[i];
    if (!t) return;
    fn(t);
    const extra = this.shared.get(i);
    if (extra) for (const n of extra) fn(n);
  }

  /** Takes p's line off the grid; cells shared with another line pass to that line. */
  lift(p) {
    for (const i of p.trail) {
      const extra = this.shared.get(i);
      if (this.trail[i] === p.num) {
        if (extra) {
          const next = extra.values().next().value;
          extra.delete(next);
          this.trail[i] = next;
        } else this.trail[i] = 0;
      } else if (extra) extra.delete(p.num);
      if (extra && !extra.size) this.shared.delete(i);
    }
    p.trail = [];
    p.pts = [];
    p.lineId++;
    p.sliced = false;
    p.cuts.clear();
  }

  /** p drove through victim's line while drawing: the cut counts once p closes its shape. */
  slice(p, victim) {
    if (!victim || !victim.alive || p.cuts.get(victim.num) === victim.lineId) return;
    p.cuts.set(victim.num, victim.lineId);
    victim.sliced = true;
    this.events.push({ type: 'slice', num: victim.num, by: p.num });
  }

  /** Paints the round brush of the line around p's head. */
  paintBrush(p) {
    const r = this.trailRadius;
    const r2 = r * r;
    const x0 = Math.max(0, Math.floor(p.x - r));
    const x1 = Math.min(this.w - 1, Math.floor(p.x + r));
    const y0 = Math.max(0, Math.floor(p.y - r));
    const y1 = Math.min(this.h - 1, Math.floor(p.y + r));
    for (let cy = y0; cy <= y1; cy++) {
      for (let cx = x0; cx <= x1; cx++) {
        if ((cx + 0.5 - p.x) ** 2 + (cy + 0.5 - p.y) ** 2 <= r2) this.paint(p, cy * this.w + cx);
      }
    }
  }

  /** Advances the game by one tick and returns what changed. */
  step(now) {
    this.tick++;

    if (this.respawnMs != null) {
      for (const p of this.players.values()) {
        if (!p.alive && p.active && now >= p.respawnAt) this.spawn(p);
      }
    }

    const movers = this.alive;
    for (const p of movers) if (p.bot) this.think(p);

    const dead = new Map();
    const mark = (num, info) => {
      if (!dead.has(num)) dead.set(num, info);
    };

    for (const p of movers) {
      if (p.ta != null) {
        const d = norm(p.ta - p.a);
        p.a = norm(p.a + Math.max(-this.turnRate, Math.min(this.turnRate, d)));
      }
      p.nx = p.x + Math.cos(p.a) * this.speed;
      p.ny = p.y + Math.sin(p.a) * this.speed;
      p.path = this.traverse(p.x, p.y, p.nx, p.ny);
      if (this.hitsWall(p.nx, p.ny) || p.path.some((i) => i < 0 || this.blocked[i])) mark(p.num, { cause: 'wall' });
    }
    const valid = movers.filter((p) => !dead.has(p.num));

    // Lines are checked as they were before this tick. Driving through
    // someone's line cuts it: they are out at once if you are standing on
    // your own land, otherwise when you close your shape. Your own line is
    // harmless.
    for (const p of valid) {
      for (const i of p.path) {
        if (!this.trail[i]) continue;
        const home = this.owner[i] === p.num;
        this.eachLine(i, (t) => {
          if (t === p.num) return;
          if (home) mark(t, { cause: 'cut', by: p.num });
          else this.slice(p, this.players.get(t));
        });
      }
    }

    // Head-on: whoever is on their own land survives. (Someone already cut
    // this tick is out and can't take anyone with them.)
    for (let i = 0; i < valid.length; i++) {
      for (let j = i + 1; j < valid.length; j++) {
        const A = valid[i];
        const B = valid[j];
        if (dead.has(A.num) || dead.has(B.num)) continue;
        if (Math.hypot(A.nx - B.nx, A.ny - B.ny) >= this.headRadius * 2) continue;
        const homeA = this.owner[this.cellAt(A.nx, A.ny)] === A.num;
        const homeB = this.owner[this.cellAt(B.nx, B.ny)] === B.num;
        if (homeA && !homeB) mark(B.num, { cause: 'crash', by: A.num });
        else if (homeB && !homeA) mark(A.num, { cause: 'crash', by: B.num });
        else if (!homeA && !homeB) {
          mark(A.num, { cause: 'crash', by: null });
          mark(B.num, { cause: 'crash', by: null });
        }
      }
    }

    for (const [num, info] of dead) this.kill(this.players.get(num), info, now);

    const captures = [];
    for (const p of valid) {
      if (!p.alive) continue;
      p.x = p.nx;
      p.y = p.ny;
      // The cells under the centre of the head are always painted, so the
      // line never has a gap; the brush around them gives it its width.
      for (const i of p.path) {
        if (this.owner[i] === p.num) {
          if (p.trail.length) {
            const cuts = [...p.cuts];
            captures.push({ num: p.num, cuts, enclosed: this.capture(p) });
          }
        } else this.paint(p, i);
      }
      if (this.owner[this.cellAt(p.x, p.y)] !== p.num) {
        this.paintBrush(p);
        if (this.tick % 2 === 0 || !p.pts.length) p.pts.push([round1(p.x), round1(p.y)]);
      }
    }

    // Closing a shape finishes the cuts made while drawing it (unless the
    // victim got home first), and eats anyone whose head is inside it.
    for (const { num, cuts, enclosed } of captures) {
      for (const [victim, lineId] of cuts) {
        const q = this.players.get(victim);
        if (q && q.alive && q.lineId === lineId) this.kill(q, { cause: 'cut', by: num }, now);
      }
      for (const q of this.players.values()) {
        if (q.alive && q.num !== num && enclosed[this.cellAt(q.x, q.y)]) this.kill(q, { cause: 'eaten', by: num }, now);
      }
    }

    for (const p of this.players.values()) {
      if (p.alive && p.cells === 0) this.kill(p, { cause: 'swallowed', by: p.lastTakenBy }, now);
      if (p.cells > p.best) p.best = p.cells;
    }

    return this.tickPayload();
  }

  /** Turns the line and the area it encloses into land. Returns the enclosed cells (not the line). */
  capture(p) {
    const { w, h, owner, blocked } = this;
    const num = p.num;
    const before = p.cells;
    const line = p.trail;
    this.lift(p);
    for (const i of line) this.setOwner(i, num);

    // Everything that can't reach the border or a wall without crossing this
    // player's land is enclosed.
    const outside = new Uint8Array(w * h);
    const stack = [];
    const visit = (i) => {
      if (!outside[i] && owner[i] !== num) {
        outside[i] = 1;
        stack.push(i);
      }
    };
    for (let x = 0; x < w; x++) {
      visit(x);
      visit((h - 1) * w + x);
    }
    for (let y = 0; y < h; y++) {
      visit(y * w);
      visit(y * w + w - 1);
    }
    for (let i = 0; i < blocked.length; i++) if (blocked[i]) visit(i);
    while (stack.length) {
      const i = stack.pop();
      const x = i % w;
      if (x > 0) visit(i - 1);
      if (x < w - 1) visit(i + 1);
      if (i >= w) visit(i - w);
      if (i < w * (h - 1)) visit(i + w);
    }
    const enclosed = new Uint8Array(w * h);
    for (let i = 0; i < owner.length; i++) {
      if (!outside[i] && owner[i] !== num) {
        enclosed[i] = 1;
        this.setOwner(i, num);
      }
    }
    this.events.push({ type: 'capture', num, gained: p.cells - before });
    return enclosed;
  }

  kill(p, { cause, by = null }, now) {
    if (!p || !p.alive) return;
    this.clear(p);
    p.alive = false;
    p.deaths++;
    p.diedAt = this.tick;
    p.ta = null;
    p.respawnAt = now + (this.respawnMs || 0);
    const killer = by != null && by !== p.num ? this.players.get(by) : null;
    if (killer) killer.kills++;
    this.events.push({ type: 'death', num: p.num, cause, by: killer ? killer.num : null, x: round2(p.x), y: round2(p.y) });
  }

  /** Removes a player's line and land. */
  clear(p) {
    this.lift(p);
    if (p.cells > 0) {
      for (let i = 0; i < this.owner.length; i++) if (this.owner[i] === p.num) this.setOwner(i, 0);
    }
  }

  setOwner(i, num) {
    const old = this.owner[i];
    if (old === num) return;
    if (old) {
      const o = this.players.get(old);
      if (o) {
        o.cells--;
        if (num) o.lastTakenBy = num;
      }
    }
    this.owner[i] = num;
    if (num) this.players.get(num).cells++;
    this.changed.add(i);
  }

  /** Is the square of radius r around cell (cx, cy) all playable? */
  fits(cx, cy, r) {
    for (let y = cy - r; y <= cy + r; y++) {
      for (let x = cx - r; x <= cx + r; x++) if (!this.open(x, y)) return false;
    }
    return true;
  }

  /** Free cells in a straight line from (x, y) along `angle`. */
  room(x, y, angle, max = 80) {
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    let n = 0;
    for (let d = 1; d <= max; d++) {
      if (!this.open(Math.floor(x + c * d), Math.floor(y + s * d))) break;
      n++;
    }
    return n;
  }

  /** Places a player on the emptiest spot found, away from other avatars, with a round base. */
  spawn(p) {
    const { w, h } = this;
    const r = this.spawnRadius;
    const pad = r + 2; // keep the base clear of walls
    let best = null;
    for (let attempt = 0; attempt < 200 && w > 2 * pad + 1 && h > 2 * pad + 1; attempt++) {
      const cx = pad + Math.floor(this.rng() * (w - 2 * pad));
      const cy = pad + Math.floor(this.rng() * (h - 2 * pad));
      if (!this.fits(cx, cy, pad)) continue;
      let score = 0;
      for (let y = cy - r - 1; y <= cy + r + 1; y++) {
        for (let x = cx - r - 1; x <= cx + r + 1; x++) {
          const i = this.idx(x, y);
          if (this.owner[i]) score += 1;
          if (this.trail[i]) score += 10;
        }
      }
      for (const q of this.players.values()) {
        if (q === p || !q.alive) continue;
        const d = Math.hypot(q.x - cx, q.y - cy);
        if (d < 34) score += (34 - d) * 3;
      }
      if (!best || score < best.score) best = { cx, cy, score };
      if (score === 0) break;
    }
    if (!best) {
      // Tiny or oddly shaped field: take the first spot that fits.
      for (let i = 0; i < w * h && !best; i++) {
        const cx = i % w;
        const cy = (i - cx) / w;
        if (this.fits(cx, cy, r)) best = { cx, cy };
      }
    }
    if (!best) return; // nowhere to stand

    p.x = best.cx + 0.5;
    p.y = best.cy + 0.5;
    p.alive = true;
    p.trail = [];
    p.pts = [];
    p.lastTakenBy = null;
    if (p.bot) Object.assign(p.bot, { waypoints: [], goHome: false, out: 0, home: null });
    const r2 = (r + 0.3) ** 2;
    for (let y = best.cy - r; y <= best.cy + r; y++) {
      for (let x = best.cx - r; x <= best.cx + r; x++) {
        if ((x - best.cx) ** 2 + (y - best.cy) ** 2 <= r2) this.setOwner(this.idx(x, y), p.num);
      }
    }
    // Face the direction with the most room.
    let bestRoom = -1;
    for (let k = 0; k < 8; k++) {
      const angle = norm((k * TAU) / 8);
      const room = this.room(p.x, p.y, angle);
      if (room > bestRoom) {
        bestRoom = room;
        p.a = angle;
      }
    }
    p.ta = p.a;
    if (p.cells > p.best) p.best = p.cells;
    this.events.push({ type: 'spawn', num: p.num });
  }

  // ── Bots ────────────────────────────────────────────────────────────────

  /** Would heading along `angle` stay clear of walls for a few cells? */
  safeAhead(p, angle, reach = 8) {
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    for (let d = 1; d <= reach; d += 0.7) {
      const x = p.x + c * d;
      const y = p.y + s * d;
      if (this.hitsWall(x, y)) return false;
    }
    return true;
  }

  think(p) {
    const b = p.bot;
    const outside = p.trail.length > 0;
    b.out = outside ? b.out + 1 : 0;
    if (!outside) b.goHome = false;
    else if (b.out > b.maxOut || p.sliced || this.threatened(p)) b.goHome = true;

    let target = null;
    if (outside && (b.goHome || !b.waypoints.length)) {
      b.waypoints = [];
      if (this.tick - b.homeAt >= 4) {
        b.homeAt = this.tick;
        const path = this.pathHome(p);
        const i = path ? path[Math.min(4, path.length - 1)] : null;
        b.home = i == null ? null : { x: (i % this.w) + 0.5, y: Math.floor(i / this.w) + 0.5 };
      }
      target = b.home;
    } else {
      if (!outside && !b.waypoints.length) b.waypoints = this.planTrip(p);
      while (b.waypoints.length && Math.hypot(b.waypoints[0].x - p.x, b.waypoints[0].y - p.y) < 2.5) b.waypoints.shift();
      target = b.waypoints[0] || null;
    }

    let want = target ? Math.atan2(target.y - p.y, target.x - p.x) : p.a;
    if (!this.safeAhead(p, want)) {
      const options = [0.6, -0.6, 1.2, -1.2, 1.8, -1.8, 2.5, -2.5, Math.PI];
      const pick = options.find((off) => this.safeAhead(p, p.a + off));
      want = pick != null ? p.a + pick : p.a + this.turnRate * 3;
      b.waypoints = [];
    }
    p.ta = norm(want);
  }

  /** A trip out of the bot's land in a random direction: out, sideways, back. */
  planTrip(p) {
    for (let attempt = 0; attempt < 6; attempt++) {
      const theta = this.rng() * TAU;
      const u = [Math.cos(theta), Math.sin(theta)];
      const side = this.rng() < 0.5 ? 1 : -1;
      const v = [-u[1] * side, u[0] * side];
      let edge = 0;
      while (edge < 120) {
        const i = this.cellAt(p.x + u[0] * edge, p.y + u[1] * edge);
        if (i < 0 || this.owner[i] !== p.num) break;
        edge += 0.5;
      }
      const out = 8 + this.rng() * 18;
      const across = 8 + this.rng() * 22;
      const a = { x: p.x + u[0] * (edge + out), y: p.y + u[1] * (edge + out) };
      const b = { x: a.x + v[0] * across, y: a.y + v[1] * across };
      const c = { x: b.x - u[0] * out * 0.9, y: b.y - u[1] * out * 0.9 };
      if ([a, b, c].every((q) => !this.hitsWall(q.x, q.y))) return [a, b, c];
    }
    return [];
  }

  threatened(p) {
    for (const q of this.players.values()) {
      if (q === p || !q.alive) continue;
      if (Math.hypot(q.x - p.x, q.y - p.y) < 14) return true;
    }
    return false;
  }

  /** Shortest safe path of cells from the bot's head back to its land (or null). */
  pathHome(p) {
    const { w, h } = this;
    const start = this.cellAt(p.x, p.y);
    if (start < 0) return null;
    const prev = new Int32Array(w * h).fill(-1);
    const seen = new Uint8Array(w * h);
    seen[start] = 1;
    const queue = [start];
    for (let head = 0; head < queue.length; head++) {
      const i = queue[head];
      const x = i % w;
      const y = (i - x) / w;
      for (const [nx, ny] of [[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]]) {
        if (!this.open(nx, ny)) continue;
        const ni = this.idx(nx, ny);
        if (seen[ni] || this.hitsWall(nx + 0.5, ny + 0.5)) continue;
        seen[ni] = 1;
        prev[ni] = i;
        if (this.owner[ni] === p.num) {
          const path = [];
          for (let c = ni; c !== start; c = prev[c]) path.push(c);
          return path.reverse();
        }
        queue.push(ni);
      }
    }
    return null;
  }

  // ── Snapshots ───────────────────────────────────────────────────────────

  /**
   * [num, x·100, y·100, heading·1000, alive, cells, line cells, wanted heading·1000].
   * The wanted heading lets clients play the movement forward between ticks.
   */
  static row(p) {
    const wanted = p.ta == null ? p.a : p.ta;
    return [p.num, Math.round(p.x * 100), Math.round(p.y * 100), Math.round(p.a * 1000), p.alive ? 1 : 0, p.cells, p.trail.length, Math.round(wanted * 1000)];
  }

  /**
   * What changed since the previous payload (including joins and leaves
   * between ticks). Land changes are runs: [start, length, owner, ...].
   */
  tickPayload() {
    const r = [];
    const cells = [...this.changed].sort((a, b) => a - b);
    for (let k = 0; k < cells.length; ) {
      const start = cells[k];
      const o = this.owner[start];
      let len = 1;
      while (k + len < cells.length && cells[k + len] === start + len && this.owner[start + len] === o) len++;
      r.push(start, len, o);
      k += len;
    }
    const payload = { n: this.tick, p: [...this.players.values()].map(Arena.row), r, e: this.events };
    this.flush();
    return payload;
  }

  /** Forgets pending changes (after a full snapshot was sent to everyone). */
  flush() {
    this.changed.clear();
    this.events = [];
  }

  /** Everything a client needs to draw the arena from scratch. */
  full() {
    return {
      w: this.w,
      h: this.h,
      n: this.tick,
      open: this.openCells,
      lineWidth: this.trailRadius * 2,
      speed: this.speed,
      turnRate: this.turnRate,
      owner: Buffer.from(this.owner),
      blocked: Buffer.from(this.blocked),
      p: [...this.players.values()].map((p) => [...Arena.row(p), p.pts]),
    };
  }

  /** Number of playable cells. */
  get openCells() {
    if (this._open == null) {
      let n = 0;
      for (let i = 0; i < this.blocked.length; i++) if (!this.blocked[i]) n++;
      this._open = n;
    }
    return this._open;
  }
}

module.exports = { Arena, norm };
