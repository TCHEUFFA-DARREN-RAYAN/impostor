// Colours, field themes and the player icons (drawn on canvas, no image files).

export const COLORS = [
  { name: 'Rose', hex: '#ff4d6d' },
  { name: 'Sky', hex: '#4dabff' },
  { name: 'Sun', hex: '#ffd43b' },
  { name: 'Grass', hex: '#51cf66' },
  { name: 'Orchid', hex: '#cc5de8' },
  { name: 'Tangerine', hex: '#ff922b' },
  { name: 'Aqua', hex: '#22d3ee' },
  { name: 'Bubblegum', hex: '#f783ac' },
  { name: 'Lime', hex: '#a9e34b' },
  { name: 'Grape', hex: '#7950f2' },
  { name: 'Snow', hex: '#f1f3f5' },
  { name: 'Jade', hex: '#12b886' },
  { name: 'Cherry', hex: '#e03131' },
  { name: 'Cobalt', hex: '#4263eb' },
  { name: 'Cocoa', hex: '#b5651d' },
  { name: 'Stone', hex: '#868e96' },
];

function shade(hex, amount) {
  const n = parseInt(hex.slice(1), 16);
  const f = (c) => Math.max(0, Math.min(255, Math.round(amount < 0 ? c * (1 + amount) : c + (255 - c) * amount)));
  const r = f(n >> 16);
  const g = f((n >> 8) & 255);
  const b = f(n & 255);
  return `rgb(${r},${g},${b})`;
}

/** Fill, edge, highlight and trail colours for a colour index. */
export const palette = COLORS.map(({ hex }) => ({
  fill: hex,
  edge: shade(hex, -0.38),
  light: shade(hex, 0.45),
  trail: hex,
}));

export const paletteOf = (index) => palette[index] || { fill: '#555', edge: '#333', light: '#888', trail: '#555' };

export const THEMES = {
  classic: { name: 'Classic', bg: '#10143a', bg2: '#0d1132', glow: '#5c6bff', page: '#080a1f', icon: '⬛' },
  moon: { name: 'Moon', bg: '#1d1440', bg2: '#191137', glow: '#b197fc', page: '#0c0818', icon: '🌕' },
  donut: { name: 'Donut', bg: '#3a1230', bg2: '#33102a', glow: '#ff8cc6', page: '#14060f', icon: '🍩' },
  diamond: { name: 'Diamond', bg: '#0a2e2a', bg2: '#082824', glow: '#38fedb', page: '#03100e', icon: '💎' },
  cross: { name: 'Cross', bg: '#12301a', bg2: '#0f2a16', glow: '#a9e34b', page: '#051008', icon: '➕' },
};
export const themeOf = (id) => THEMES[id] || THEMES.classic;

// ── Icons ────────────────────────────────────────────────────────────────
// Each icon is a path in a unit box (radius ≈ 1) plus where its eyes sit.

const TAU = Math.PI * 2;

function polygon(ctx, points) {
  ctx.moveTo(points[0][0], points[0][1]);
  for (let i = 1; i < points.length; i++) ctx.lineTo(points[i][0], points[i][1]);
  ctx.closePath();
}

const ICONS = {
  blob: {
    name: 'Blob',
    eyes: -0.05,
    path(ctx) {
      ctx.arc(0, 0, 1, 0, TAU);
    },
  },
  star: {
    name: 'Star',
    eyes: 0.1,
    path(ctx) {
      const pts = [];
      for (let k = 0; k < 10; k++) {
        const r = k % 2 ? 0.55 : 1.15;
        const a = -Math.PI / 2 + (k * Math.PI) / 5;
        pts.push([Math.cos(a) * r, Math.sin(a) * r + 0.08]);
      }
      polygon(ctx, pts);
    },
  },
  heart: {
    name: 'Heart',
    eyes: -0.12,
    path(ctx) {
      ctx.moveTo(0, 1);
      ctx.bezierCurveTo(-1.35, 0.05, -0.95, -1.1, 0, -0.5);
      ctx.bezierCurveTo(0.95, -1.1, 1.35, 0.05, 0, 1);
      ctx.closePath();
    },
  },
  gem: {
    name: 'Gem',
    eyes: -0.18,
    path(ctx) {
      polygon(ctx, [[-0.6, -0.85], [0.6, -0.85], [1.05, -0.25], [0, 1.05], [-1.05, -0.25]]);
    },
  },
  hex: {
    name: 'Hex',
    eyes: -0.05,
    path(ctx) {
      const pts = [];
      for (let k = 0; k < 6; k++) pts.push([Math.cos((k * TAU) / 6) * 1.08, Math.sin((k * TAU) / 6) * 1.08]);
      polygon(ctx, pts);
    },
  },
  drop: {
    name: 'Drop',
    eyes: 0.28,
    path(ctx) {
      ctx.moveTo(0, -1.2);
      ctx.bezierCurveTo(0.45, -0.6, 0.92, -0.15, 0.92, 0.3);
      ctx.arc(0, 0.3, 0.92, 0, Math.PI);
      ctx.bezierCurveTo(-0.92, -0.15, -0.45, -0.6, 0, -1.2);
      ctx.closePath();
    },
  },
  flower: {
    name: 'Flower',
    eyes: 0,
    path(ctx) {
      for (let k = 0; k < 5; k++) {
        const a = -Math.PI / 2 + (k * TAU) / 5;
        ctx.moveTo(Math.cos(a) * 0.55 + 0.5, Math.sin(a) * 0.55);
        ctx.arc(Math.cos(a) * 0.55, Math.sin(a) * 0.55, 0.5, 0, TAU);
      }
      ctx.moveTo(0.6, 0);
      ctx.arc(0, 0, 0.6, 0, TAU);
    },
  },
  ghost: {
    name: 'Ghost',
    eyes: -0.2,
    path(ctx) {
      ctx.moveTo(-0.92, 0);
      ctx.arc(0, -0.08, 0.92, Math.PI, 0);
      polygonTail(ctx);
    },
  },
  cat: {
    name: 'Cat',
    eyes: 0.15,
    path(ctx) {
      ctx.moveTo(0.9, 0.15);
      ctx.arc(0, 0.15, 0.9, 0, TAU);
      polygon(ctx, [[-0.88, -0.1], [-0.75, -1.1], [-0.18, -0.68]]);
      polygon(ctx, [[0.88, -0.1], [0.75, -1.1], [0.18, -0.68]]);
    },
  },
  bolt: {
    name: 'Bolt',
    eyes: -0.15,
    eyeScale: 0.75,
    path(ctx) {
      polygon(ctx, [[0.2, -1.15], [-0.75, 0.12], [-0.08, 0.12], [-0.3, 1.15], [0.75, -0.22], [0.08, -0.22]]);
    },
  },
  crown: {
    name: 'Crown',
    eyes: 0.3,
    path(ctx) {
      polygon(ctx, [[-1, 0.8], [-1.05, -0.6], [-0.5, -0.05], [0, -0.95], [0.5, -0.05], [1.05, -0.6], [1, 0.8]]);
    },
  },
  leaf: {
    name: 'Leaf',
    eyes: 0,
    path(ctx) {
      ctx.moveTo(0, -1.15);
      ctx.quadraticCurveTo(1.2, -0.15, 0, 1.15);
      ctx.quadraticCurveTo(-1.2, -0.15, 0, -1.15);
      ctx.closePath();
    },
  },
};

function polygonTail(ctx) {
  ctx.lineTo(0.92, 0.95);
  ctx.lineTo(0.61, 0.7);
  ctx.lineTo(0.31, 0.95);
  ctx.lineTo(0, 0.7);
  ctx.lineTo(-0.31, 0.95);
  ctx.lineTo(-0.61, 0.7);
  ctx.lineTo(-0.92, 0.95);
  ctx.closePath();
}

export const ICON_IDS = Object.keys(ICONS);
export const iconName = (id) => (ICONS[id] || ICONS.blob).name;

/**
 * Draws an icon centred on (x, y) with radius r.
 * `heading` (radians, 0 = right) makes the eyes look that way; null looks at the viewer.
 */
export function drawIcon(ctx, id, x, y, r, colorIndex, heading = null, { glow = false } = {}) {
  const icon = ICONS[id] || ICONS.blob;
  const pal = paletteOf(colorIndex);
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(r, r);
  ctx.lineJoin = 'round';

  if (glow) {
    ctx.shadowColor = pal.fill;
    ctx.shadowBlur = 14;
  }
  // Outline first (thick stroke), then the fill on top: clean outer edge even
  // for shapes made of overlapping parts.
  ctx.beginPath();
  icon.path(ctx);
  ctx.lineWidth = 0.34;
  ctx.strokeStyle = '#ffffff';
  ctx.stroke();
  ctx.shadowBlur = 0;
  ctx.fillStyle = pal.fill;
  ctx.fill();

  // Soft highlight.
  ctx.save();
  ctx.clip();
  ctx.fillStyle = 'rgba(255,255,255,0.22)';
  ctx.beginPath();
  ctx.ellipse(-0.35, -0.55, 0.7, 0.45, -0.5, 0, TAU);
  ctx.fill();
  ctx.restore();

  // Eyes.
  const s = icon.eyeScale || 1;
  const [vx, vy] = heading == null ? [0, 0.4] : [Math.cos(heading), Math.sin(heading)];
  for (const ex of [-0.34, 0.34]) {
    const cx = ex * s;
    const cy = icon.eyes;
    ctx.beginPath();
    ctx.fillStyle = '#ffffff';
    ctx.arc(cx, cy, 0.25 * s, 0, TAU);
    ctx.fill();
    ctx.beginPath();
    ctx.fillStyle = '#14162e';
    ctx.arc(cx + vx * 0.1 * s, cy + vy * 0.1 * s, 0.13 * s, 0, TAU);
    ctx.fill();
  }
  ctx.restore();
}

/** A small canvas showing an icon, for pickers and lists. */
export function iconCanvas(id, colorIndex, size = 40) {
  const canvas = document.createElement('canvas');
  paintIconCanvas(canvas, id, colorIndex, size);
  return canvas;
}

export function paintIconCanvas(canvas, id, colorIndex, size = 40) {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = size * dpr;
  canvas.height = size * dpr;
  canvas.style.width = `${size}px`;
  canvas.style.height = `${size}px`;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  drawIcon(ctx, id, canvas.width / 2, canvas.height / 2, canvas.width * 0.36, colorIndex, null);
}

// ── Field previews ───────────────────────────────────────────────────────

const FIELD_SHAPES = { classic: 'square', moon: 'circle', donut: 'ring', diamond: 'diamond', cross: 'plus' };

function isWall(shape, x, y, n) {
  const c = (n - 1) / 2;
  const R = n / 2;
  const dx = x - c;
  const dy = y - c;
  const d2 = dx * dx + dy * dy;
  if (shape === 'circle') return d2 > R * R;
  if (shape === 'ring') return d2 > R * R || d2 < (n * 0.17) ** 2;
  if (shape === 'diamond') return Math.abs(dx) + Math.abs(dy) > R;
  if (shape === 'plus') return Math.abs(dx) > n * 0.2 && Math.abs(dy) > n * 0.2;
  return false;
}

/** Draws a small picture of a field's shape in its theme colours. */
export function drawFieldPreview(canvas, fieldId, size = 46) {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = size * dpr;
  canvas.height = size * dpr;
  canvas.style.width = `${size}px`;
  canvas.style.height = `${size}px`;
  const ctx = canvas.getContext('2d');
  const theme = themeOf(fieldId);
  const shape = FIELD_SHAPES[fieldId] || 'square';
  const n = 16;
  const s = canvas.width / n;
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      if (isWall(shape, x, y, n)) continue;
      ctx.fillStyle = (x + y) & 1 ? theme.bg2 : theme.bg;
      ctx.fillRect(x * s, y * s, s + 0.5, s + 0.5);
      ctx.fillStyle = theme.glow;
      const t = Math.max(1, s * 0.25);
      if (y === 0 || isWall(shape, x, y - 1, n)) ctx.fillRect(x * s, y * s, s, t);
      if (y === n - 1 || isWall(shape, x, y + 1, n)) ctx.fillRect(x * s, (y + 1) * s - t, s, t);
      if (x === 0 || isWall(shape, x - 1, y, n)) ctx.fillRect(x * s, y * s, t, s);
      if (x === n - 1 || isWall(shape, x + 1, y, n)) ctx.fillRect((x + 1) * s - t, y * s, t, s);
    }
  }
}

/** "#rrggbb" → [r, g, b]. */
export function hexToRgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [n >> 16, (n >> 8) & 255, n & 255];
}
