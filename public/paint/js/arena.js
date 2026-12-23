// Client copy of the arena (kept in sync from server snapshots + ticks) and
// its canvas renderer: a camera that follows your avatar, land drawn as smooth
// shapes, lines as wide as the avatars, and a minimap of the whole field.
import { paletteOf, themeOf, drawIcon, hexToRgb } from './look.js';
import { buildShape } from './shapes.js';

const VIEW_CELLS = 46; // cells visible across the shorter side of the screen while playing
const GRID_STEP = 6; // floor guide lines, so movement is easy to read
const MAX_LEAD_STEPS = 6; // how far past the server's latest state an avatar may be shown
const FIX_MS = 80; // corrections from the server are blended in over about this long

/** Shortest signed difference from angle a to angle b. */
function angleDiff(a, b) {
  let d = (b - a) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return d;
}

export class ArenaView {
  constructor(canvas, minimap, { onDesync } = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.minimap = minimap;
    this.mctx = minimap.getContext('2d');
    this.miniLayer = document.createElement('canvas'); // one pixel per cell
    this.onDesync = onDesync || (() => {});
    this.ready = false;
    this.players = new Map(); // num -> avatar state
    this.looks = new Map(); // num -> { name, color, icon }
    this.meNum = null;
    this.theme = themeOf('classic');
    this.tickMs = 50;
    this.lineWidth = 3;
    this.lands = new Map(); // num -> smooth shape of that player's land
    this.landDirty = new Set();
    this.floor = null;
    this.grid = null;
    this.flashes = [];
    this.particles = [];
    this.overview = false; // true: show the whole field instead of following
    this.cam = { x: 0, y: 0, z: 10, snap: true, locked: false, at: 0 };
    this.miniDirty = true;
    this.miniAt = 0;
    this.layout = { dpr: 1, W: 0, H: 0 };

    // Timing and movement, so avatars can be shown where they are right now
    // instead of where the last message from the server left them.
    this.sim = { speed: 1, turnRate: 0.36 }; // how avatars move each tick (from the server)
    this.period = 50; // measured time between ticks
    this.clock = 0; // smoothed arrival time of the latest tick
    this.arrivals = []; // recent ticks: [number, arrival time]
    this.lastTickAt = 0;
    this.stepping = false; // the server is moving the avatars (not during the countdown)
    this.rtt = 40; // round trip to the server, ms
    this.inputs = []; // my steering as sent: [time, heading]
    this.frameAt = 0;
  }

  // ── Sync ──────────────────────────────────────────────────────────────

  load(full) {
    this.w = full.w;
    this.h = full.h;
    this.open = full.open;
    this.lineWidth = full.lineWidth || 3;
    this.sim = { speed: full.speed || 1, turnRate: full.turnRate || 0.36 };
    this.owner = new Uint8Array(full.owner);
    this.blocked = new Uint8Array(full.blocked);
    this.tick = full.n;
    this.players.clear();
    for (const row of full.p) {
      const p = this.avatar(row[0]);
      this.applyRow(p, row, true);
      p.points = (row[8] || []).map(([x, y]) => [x, y]); // centre of the line drawn so far
      if (p.points.length) p.points.push([p.x, p.y]);
    }
    this.scratch = new Uint8Array(this.w * this.h);
    for (let i = 0; i < this.blocked.length; i++) this.scratch[i] = this.blocked[i] ? 0 : 1;
    this.floor = buildShape(this.w, this.h, this.scratch);
    this.grid = this.buildGrid();
    this.lands.clear();
    this.landDirty.clear();
    for (const o of this.owner) if (o) this.landDirty.add(o);
    this.miniLayer.width = this.w;
    this.miniLayer.height = this.h;
    this.miniDirty = true;
    this.flashes = [];
    this.particles = [];
    this.cam.snap = true;
    this.ready = true;
    const now = performance.now();
    this.period = this.tickMs;
    this.clock = now;
    this.lastTickAt = now;
    this.arrivals = [];
    this.stepping = false;
    this.inputs = [];
    this.resize(true);
  }

  avatar(num) {
    let p = this.players.get(num);
    if (!p) {
      // x, y, a: latest state from the server. px, py: the one before.
      // ta: heading the server is turning it towards. fx, fy, fa: correction being blended in.
      p = { num, x: 0, y: 0, px: 0, py: 0, a: 0, ta: 0, alive: false, cells: 0, points: [], fx: 0, fy: 0, fa: 0 };
      this.players.set(num, p);
    }
    return p;
  }

  /** Row: [num, x·100, y·100, heading·1000, alive, cells, line cells, wanted heading·1000]. */
  applyRow(p, row, snap) {
    const x = row[1] / 100;
    const y = row[2] / 100;
    const wasAlive = p.alive;
    p.px = snap ? x : p.x;
    p.py = snap ? y : p.y;
    p.x = x;
    p.y = y;
    p.a = row[3] / 1000;
    p.ta = row[7] == null ? p.a : row[7] / 1000;
    p.alive = Boolean(row[4]);
    p.cells = row[5];
    if (!wasAlive || Math.hypot(p.x - p.px, p.y - p.py) > 2) {
      p.px = x;
      p.py = y;
      p.fx = p.fy = p.fa = 0;
    }
  }

  /** Applies one server tick. Returns the tick's events. */
  applyTick(t) {
    if (!this.ready || t.n < this.tick) return [];
    if (t.n > this.tick + 1) {
      this.ready = false;
      this.onDesync();
      return [];
    }
    const advanced = t.n === this.tick + 1;
    const now = performance.now();

    // Remember where every avatar is being shown, so the new state can be
    // blended in instead of making it jump.
    const before = new Map();
    if (advanced) {
      for (const p of this.players.values()) if (p.alive) before.set(p.num, this.project(p, now));
    }

    // Land changes come as runs: [start, length, owner, ...].
    const r = t.r;
    for (let k = 0; k < r.length; k += 3) {
      const o = r[k + 2];
      for (let i = r[k], end = r[k] + r[k + 1]; i < end; i++) {
        const old = this.owner[i];
        if (old === o) continue;
        if (old) this.landDirty.add(old);
        if (o) this.landDirty.add(o);
        this.owner[i] = o;
      }
    }
    if (r.length) this.miniDirty = true;

    for (const e of t.e) {
      if (e.type === 'capture' && e.gained > 0) this.flashes.push({ num: e.num, t: now });
      else if (e.type === 'death') this.burst(e.x, e.y, this.looks.get(e.num)?.color);
    }

    const seen = new Set();
    for (const row of t.p) {
      const num = row[0];
      seen.add(num);
      const p = this.avatar(num);
      this.applyRow(p, row, !advanced);
      if (!p.alive || row[6] === 0) p.points = [];
      else if (advanced) {
        if (!p.points.length) p.points.push([p.px, p.py]); // where the line leaves the land
        p.points.push([p.x, p.y]);
      }
    }
    for (const num of [...this.players.keys()]) if (!seen.has(num)) this.players.delete(num);

    this.tick = t.n;
    if (advanced) this.tickArrived(t.n, now);
    this.stepping = advanced;

    for (const [num, was] of before) {
      const p = this.players.get(num);
      if (!p || !p.alive) continue;
      const is = this.project(p, now);
      p.fx += was.x - is.x;
      p.fy += was.y - is.y;
      p.fa += angleDiff(is.a, was.a);
      if (Math.hypot(p.fx, p.fy) > 6) p.fx = p.fy = p.fa = 0; // far too far off: just show the truth
    }
    return t.e;
  }

  /**
   * Keeps a steady clock for the ticks. They leave the server evenly but
   * arrive unevenly (Wi-Fi, busy phones), so their arrival times are smoothed
   * and the real time between ticks is measured instead of assumed.
   */
  tickArrived(n, now) {
    const a = this.arrivals;
    if (now - this.lastTickAt > this.period * 6) a.length = 0; // after a stall, measure afresh
    a.push([n, now]);
    while (a.length > 2 && now - a[0][1] > 2000) a.shift();
    const first = a[0];
    if (now - first[1] >= 400 && n > first[0]) {
      const measured = (now - first[1]) / (n - first[0]);
      this.period = Math.max(this.tickMs * 0.8, Math.min(this.tickMs * 1.6, measured));
    }
    this.clock += this.period;
    const late = now - this.clock;
    if (Math.abs(late) > this.period * 2.5) this.clock = now;
    else this.clock += late * 0.12;
    this.lastTickAt = now;
  }

  /** Round trip to the server in ms (measured by the app). */
  setRtt(ms) {
    const clean = Math.max(0, Math.min(400, ms));
    this.rtt = this.rttMeasured ? this.rtt + (clean - this.rtt) * 0.3 : clean;
    this.rttMeasured = true;
  }

  /** Called whenever a new heading is sent to the server. */
  steered(angle, now = performance.now()) {
    const me = this.me();
    const was = me && me.alive && this.stepping ? this.project(me, now) : null;
    this.inputs.push([now, angle]);
    while (this.inputs.length > 1 && now - this.inputs[0][0] > 2000) this.inputs.shift();
    if (was) {
      // Ease into the new course instead of jumping (it matters on slow connections).
      const is = this.project(me, now);
      me.fx += was.x - is.x;
      me.fy += was.y - is.y;
      me.fa += angleDiff(is.a, was.a);
    }
  }

  /** The heading the server will be turning my avatar towards at `time`. */
  steeringAt(time, fallback) {
    let target = fallback;
    for (const [sentAt, angle] of this.inputs) if (sentAt + this.rtt < time) target = angle;
    return target;
  }

  /**
   * Where avatar p is right now. The server moves every avatar the same way
   * each tick (turn towards the wanted heading, then one step forward), so
   * its latest state can be played forward: for everyone up to the present,
   * and for my own avatar a little further, to where it will be when what I
   * am steering now reaches the server. That is why my avatar answers at once.
   */
  project(p, now) {
    const out = { x: p.x, y: p.y, a: p.a, lead: null };
    if (!this.stepping) return out;
    const mine = p.num === this.meNum;
    const steps = Math.min(MAX_LEAD_STEPS, (now + (mine ? this.rtt : 0) - this.clock) / this.period);
    if (!(steps > 0)) return out;
    const { speed, turnRate } = this.sim;
    const whole = Math.ceil(steps);
    let { x, y, a } = p;
    let px = x;
    let py = y;
    let pa = a;
    for (let j = 1; j <= whole; j++) {
      px = x;
      py = y;
      pa = a;
      const target = mine ? this.steeringAt(this.clock + j * this.period, p.ta) : p.ta;
      a += Math.max(-turnRate, Math.min(turnRate, angleDiff(a, target)));
      x += Math.cos(a) * speed;
      y += Math.sin(a) * speed;
      if (j < whole) (out.lead || (out.lead = [])).push([x, y]);
    }
    const frac = steps - (whole - 1);
    out.x = px + (x - px) * frac;
    out.y = py + (y - py) * frac;
    out.a = pa + angleDiff(pa, a) * frac;
    return out;
  }

  /** Player looks and the field theme, from the room state. */
  setLooks(players, meId, fieldId, tickMs) {
    this.looks = new Map(players.map((p) => [p.num, p]));
    const me = players.find((p) => p.id === meId);
    this.meNum = me ? me.num : null;
    this.tickMs = tickMs || 50;
    this.theme = themeOf(fieldId);
    this.miniDirty = true;
  }

  me() {
    return this.meNum != null ? this.players.get(this.meNum) || null : null;
  }

  /** Players sorted by land, with percentages. */
  standings() {
    const out = [];
    for (const p of this.players.values()) {
      out.push({ num: p.num, alive: p.alive, percent: this.open ? (p.cells / this.open) * 100 : 0, cells: p.cells });
    }
    out.sort((a, b) => b.alive - a.alive || b.cells - a.cells);
    return out;
  }

  colorOfNum(num) {
    const look = this.looks.get(num);
    return paletteOf(look ? look.color : -1);
  }

  // ── Layout ────────────────────────────────────────────────────────────

  resize(force = false) {
    const rect = this.canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const W = Math.max(1, Math.round(rect.width * dpr));
    const H = Math.max(1, Math.round(rect.height * dpr));
    if (!force && W === this.layout.W && H === this.layout.H) return;
    this.canvas.width = W;
    this.canvas.height = H;
    this.layout = { dpr, W, H };
    const size = Math.round(104 * dpr);
    this.minimap.width = size;
    this.minimap.height = size;
    this.miniDirty = true;
  }

  /** Smooth outlines are rebuilt only for players whose land changed. */
  rebuildLands() {
    if (!this.landDirty.size) return;
    const { owner, scratch } = this;
    for (const num of this.landDirty) {
      for (let i = 0; i < owner.length; i++) scratch[i] = owner[i] === num ? 1 : 0;
      this.lands.set(num, buildShape(this.w, this.h, scratch));
    }
    this.landDirty.clear();
  }

  /** Floor guide lines, cut to the playable cells once per field. */
  buildGrid() {
    const { w, h, blocked } = this;
    const open = (x, y) => x >= 0 && y >= 0 && x < w && y < h && !blocked[y * w + x];
    const path = new Path2D();
    for (let x = GRID_STEP; x < w; x += GRID_STEP) {
      let start = -1;
      for (let y = 0; y <= h; y++) {
        const ok = y < h && open(x - 1, y) && open(x, y);
        if (ok && start < 0) start = y;
        else if (!ok && start >= 0) {
          path.moveTo(x, start);
          path.lineTo(x, y);
          start = -1;
        }
      }
    }
    for (let y = GRID_STEP; y < h; y += GRID_STEP) {
      let start = -1;
      for (let x = 0; x <= w; x++) {
        const ok = x < w && open(x, y - 1) && open(x, y);
        if (ok && start < 0) start = x;
        else if (!ok && start >= 0) {
          path.moveTo(start, y);
          path.lineTo(x, y);
          start = -1;
        }
      }
    }
    return path;
  }

  // ── Effects ───────────────────────────────────────────────────────────

  burst(x, y, colorIndex) {
    if (x == null) return;
    const pal = paletteOf(colorIndex);
    const now = performance.now();
    for (let k = 0; k < 22; k++) {
      const a = (k / 22) * Math.PI * 2 + Math.random() * 0.3;
      const v = 5 + Math.random() * 12;
      this.particles.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, t: now, color: k % 3 ? pal.fill : '#ffffff' });
    }
  }

  // ── Frame ─────────────────────────────────────────────────────────────

  draw(now = performance.now()) {
    const { ctx } = this;
    const { W, H, dpr } = this.layout;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = this.theme.page;
    ctx.fillRect(0, 0, W, H);
    if (!this.ready) return;
    this.rebuildLands();

    // Where every avatar is shown this frame.
    const fade = Math.exp(-Math.min(100, now - this.frameAt) / FIX_MS);
    this.frameAt = now;
    const shown = new Map();
    for (const p of this.players.values()) {
      if (!p.alive) continue;
      p.fx *= fade;
      p.fy *= fade;
      p.fa *= fade;
      const s = this.project(p, now);
      s.x += p.fx;
      s.y += p.fy;
      s.a += p.fa;
      shown.set(p.num, s);
    }
    this.shown = shown; // (kept for tests and debugging)

    // Camera: follow my avatar while I play, show the whole field otherwise.
    const me = this.me();
    const mine = me && me.alive && !this.overview ? shown.get(me.num) : null;
    const follow = Boolean(mine);
    const cam = this.cam;
    const playZoom = Math.max(8 * dpr, Math.min(18 * dpr, Math.min(W, H) / VIEW_CELLS));
    const fitZoom = Math.min((W - 24 * dpr) / this.w, (H - 24 * dpr) / this.h);
    const tx = follow ? mine.x : this.w / 2;
    const ty = follow ? mine.y : this.h / 2;
    const tz = follow ? playZoom : fitZoom;
    const k = cam.snap ? 1 : 1 - Math.exp(-(now - cam.at) / 160);
    cam.at = now;
    cam.z += (tz - cam.z) * k;
    if (follow && cam.locked) {
      cam.x = tx;
      cam.y = ty;
    } else {
      cam.x += (tx - cam.x) * k;
      cam.y += (ty - cam.y) * k;
      cam.locked = follow && Math.hypot(tx - cam.x, ty - cam.y) < 0.5;
    }
    cam.snap = false;
    const z = cam.z;
    ctx.setTransform(z, 0, 0, z, W / 2 - cam.x * z, H / 2 - cam.y * z);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    // Floor, guide lines and the field's rim.
    if (this.floor) {
      ctx.fillStyle = this.theme.bg;
      ctx.fill(this.floor.fill);
      ctx.strokeStyle = this.theme.bg2;
      ctx.lineWidth = Math.max(0.14, (1.5 * dpr) / z);
      ctx.stroke(this.grid);
      ctx.strokeStyle = this.theme.glow;
      ctx.lineWidth = Math.max(0.6, (2 * dpr) / z);
      ctx.stroke(this.floor.edge);
    }

    // Land.
    const rim = Math.max(0.4, (1.5 * dpr) / z);
    for (const [num, shape] of this.lands) {
      if (!shape) continue;
      const pal = this.colorOfNum(num);
      ctx.fillStyle = pal.fill;
      ctx.fill(shape.fill);
      ctx.strokeStyle = pal.edge;
      ctx.lineWidth = rim;
      ctx.stroke(shape.edge);
    }

    // A freshly closed shape flashes.
    this.flashes = this.flashes.filter((fl) => now - fl.t < 380);
    for (const fl of this.flashes) {
      const shape = this.lands.get(fl.num);
      if (!shape) continue;
      ctx.fillStyle = `rgba(255,255,255,${0.45 * (1 - (now - fl.t) / 380)})`;
      ctx.fill(shape.fill);
    }

    // Lines: as wide as the avatar, see-through so the land below shows.
    for (const p of this.players.values()) {
      const s = shown.get(p.num);
      if (!s || !p.points.length) continue;
      const pal = this.colorOfNum(p.num);
      ctx.beginPath();
      ctx.moveTo(p.points[0][0], p.points[0][1]);
      for (let i = 1; i < p.points.length; i++) ctx.lineTo(p.points[i][0], p.points[i][1]);
      if (s.lead) for (const q of s.lead) ctx.lineTo(q[0] + p.fx, q[1] + p.fy);
      ctx.lineTo(s.x, s.y);
      ctx.globalAlpha = 0.6;
      ctx.strokeStyle = pal.fill;
      ctx.lineWidth = this.lineWidth;
      ctx.stroke();
      ctx.globalAlpha = 0.5;
      ctx.strokeStyle = pal.light;
      ctx.lineWidth = this.lineWidth * 0.22;
      ctx.stroke();
      ctx.globalAlpha = 1;
    }

    // Avatars (mine on top) and names.
    const r = Math.max(this.lineWidth * 0.6, (8 * dpr) / z);
    const font = Math.max(1.5, (12 * dpr) / z);
    const alive = [...this.players.values()].filter((p) => p.alive).sort((a, b) => (a.num === this.meNum) - (b.num === this.meNum));
    ctx.font = `800 ${font}px Nunito, system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    for (const p of alive) {
      const s = shown.get(p.num);
      const hx = s.x;
      const hy = s.y;
      const look = this.looks.get(p.num) || { icon: 'blob', color: -1, name: '?' };
      const isMe = p.num === this.meNum;
      if (isMe && !follow) {
        // In the overview, ring my avatar so I can find it.
        ctx.beginPath();
        ctx.arc(hx, hy, r * (1.5 + 0.15 * Math.sin(now / 160)), 0, Math.PI * 2);
        ctx.strokeStyle = 'rgba(255,255,255,0.6)';
        ctx.lineWidth = (2 * dpr) / z;
        ctx.stroke();
      }
      drawIcon(ctx, look.icon, hx, hy, r, look.color, s.a);
      if (!isMe || !follow) {
        ctx.lineWidth = font * 0.22;
        ctx.strokeStyle = 'rgba(8,10,31,0.85)';
        ctx.strokeText(look.name, hx, hy - r * 1.3);
        ctx.fillStyle = '#ffffff';
        ctx.fillText(look.name, hx, hy - r * 1.3);
      }
    }

    // Knock-out particles.
    this.particles = this.particles.filter((q) => now - q.t < 700);
    for (const q of this.particles) {
      const age = (now - q.t) / 1000;
      const left = 1 - age / 0.7;
      ctx.globalAlpha = Math.max(0, left);
      ctx.fillStyle = q.color;
      const size = Math.max(0.3, this.lineWidth * 0.4 * left);
      ctx.fillRect(q.x + q.vx * age - size / 2, q.y + q.vy * age - size / 2, size, size);
    }
    ctx.globalAlpha = 1;

    if (now - this.miniAt > 200) this.drawMinimap(now, follow, z);
  }

  /** The whole field in a corner: land colours, a dot per avatar, my view. */
  drawMinimap(now, follow, z) {
    this.miniAt = now;
    const { w, h, owner, blocked } = this;
    if (this.miniDirty) {
      this.miniDirty = false;
      const lctx = this.miniLayer.getContext('2d');
      const img = lctx.createImageData(w, h);
      const floor = hexToRgb(this.theme.bg);
      const colors = new Map();
      for (let i = 0; i < owner.length; i++) {
        if (blocked[i]) continue;
        let rgb = floor;
        const o = owner[i];
        if (o) {
          rgb = colors.get(o);
          if (!rgb) {
            const fill = this.colorOfNum(o).fill;
            rgb = fill.startsWith('#') && fill.length === 7 ? hexToRgb(fill) : [90, 90, 90];
            colors.set(o, rgb);
          }
        }
        const k = i * 4;
        img.data[k] = rgb[0];
        img.data[k + 1] = rgb[1];
        img.data[k + 2] = rgb[2];
        img.data[k + 3] = 255;
      }
      lctx.putImageData(img, 0, 0);
    }

    const g = this.mctx;
    const S = this.minimap.width;
    const pad = S * 0.06;
    const scale = (S - pad * 2) / Math.max(w, h);
    const ox = (S - w * scale) / 2;
    const oy = (S - h * scale) / 2;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, S, S);
    g.imageSmoothingEnabled = true;
    g.drawImage(this.miniLayer, ox, oy, w * scale, h * scale);

    if (follow) {
      const { W, H } = this.layout;
      g.strokeStyle = 'rgba(255,255,255,0.7)';
      g.lineWidth = Math.max(1, S / 100);
      g.strokeRect(ox + (this.cam.x - W / 2 / z) * scale, oy + (this.cam.y - H / 2 / z) * scale, (W / z) * scale, (H / z) * scale);
    }
    for (const p of this.players.values()) {
      if (!p.alive) continue;
      const mine = p.num === this.meNum;
      g.beginPath();
      g.arc(ox + p.x * scale, oy + p.y * scale, S * (mine ? 0.045 : 0.032), 0, Math.PI * 2);
      g.fillStyle = this.colorOfNum(p.num).fill;
      g.fill();
      g.lineWidth = Math.max(1, S / (mine ? 50 : 90));
      g.strokeStyle = mine ? '#ffffff' : 'rgba(8,10,31,0.9)';
      g.stroke();
    }
  }
}
