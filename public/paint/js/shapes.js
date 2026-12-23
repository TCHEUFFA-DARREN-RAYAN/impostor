// Turns a set of grid cells into a smooth outline.
//
// The cells are blurred a little (each grid corner takes a weighted average of
// the 4×4 cells around it) and the outline is drawn where that average crosses
// one half ("marching squares"). Staircase edges come out as smooth slopes and
// corners are rounded by about one cell. Because lines are three cells wide,
// nothing a player draws is thin enough to disappear; single stray cells that
// would vanish are drawn as plain squares instead.

const WEIGHTS = [1, 3, 3, 1];
const HALF = 32; // weights sum to 8 × 8 = 64

/**
 * @param {number} w grid width
 * @param {number} h grid height
 * @param {Uint8Array} inside 1 for cells that belong to the shape
 * @returns {{ fill: Path2D, edge: Path2D } | null} paths in cell units, or null when empty
 */
export function buildShape(w, h, inside) {
  let minX = w;
  let minY = h;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      if (!inside[row + x]) continue;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  if (maxX < 0) return null;

  // Work on a box two cells larger than the shape (it may poke outside the
  // grid: cells out there simply count as empty), so every outline closes.
  const x0 = minX - 2;
  const y0 = minY - 2;
  const bw = maxX - minX + 5; // cells across
  const bh = maxY - minY + 5;
  const get = (cx, cy) => (cx >= 0 && cy >= 0 && cx < w && cy < h ? inside[cy * w + cx] : 0);

  // Corner (vx, vy) of the box sits at grid point (x0 + vx, y0 + vy) and
  // averages cells x0+vx-2 .. x0+vx+1 by y0+vy-2 .. y0+vy+1.
  const vw = bw + 1;
  const vh = bh + 1;
  const rows = bh + 4;
  const horizontal = new Uint8Array(rows * vw);
  for (let r = 0; r < rows; r++) {
    const cy = y0 - 2 + r;
    if (cy < 0 || cy >= h) continue;
    for (let vx = 0; vx < vw; vx++) {
      let sum = 0;
      for (let k = 0; k < 4; k++) sum += WEIGHTS[k] * get(x0 + vx - 2 + k, cy);
      horizontal[r * vw + vx] = sum;
    }
  }
  const field = new Uint8Array(vh * vw);
  for (let vy = 0; vy < vh; vy++) {
    for (let vx = 0; vx < vw; vx++) {
      let sum = 0;
      for (let k = 0; k < 4; k++) sum += WEIGHTS[k] * horizontal[(vy + k) * vw + vx];
      field[vy * vw + vx] = sum;
    }
  }

  const fill = new Path2D();
  const edge = new Path2D();
  const px = [0, 0, 0, 0];
  const py = [0, 0, 0, 0];
  const val = [0, 0, 0, 0];
  const poly = [];
  const cross = [];

  for (let sy = 0; sy < bh; sy++) {
    const Y = y0 + sy;
    let runStart = -1;
    const endRun = (sx) => {
      if (runStart >= 0) fill.rect(x0 + runStart, Y, sx - runStart, 1);
      runStart = -1;
    };
    for (let sx = 0; sx < bw; sx++) {
      const X = x0 + sx;
      const a = field[sy * vw + sx]; // top-left
      const b = field[sy * vw + sx + 1]; // top-right
      const c = field[(sy + 1) * vw + sx + 1]; // bottom-right
      const d = field[(sy + 1) * vw + sx]; // bottom-left
      const ia = a >= HALF;
      const ib = b >= HALF;
      const ic = c >= HALF;
      const id = d >= HALF;
      const count = ia + ib + ic + id;

      if (count === 4 || (count === 0 && get(X, Y))) {
        if (runStart < 0) runStart = sx;
        continue;
      }
      endRun(sx);
      if (count === 0) continue;

      // Walk the square clockwise, keeping inside corners and adding the
      // points where the outline crosses its sides.
      px[0] = X; py[0] = Y; val[0] = a;
      px[1] = X + 1; py[1] = Y; val[1] = b;
      px[2] = X + 1; py[2] = Y + 1; val[2] = c;
      px[3] = X; py[3] = Y + 1; val[3] = d;
      poly.length = 0;
      cross.length = 0;
      for (let k = 0; k < 4; k++) {
        const n = (k + 1) & 3;
        const inK = val[k] >= HALF;
        const inN = val[n] >= HALF;
        if (inK) poly.push(px[k], py[k]);
        if (inK !== inN) {
          const t = inK ? (val[k] - HALF) / (val[k] - val[n]) : 1 - (val[n] - HALF) / (val[n] - val[k]);
          const cx = px[k] + (px[n] - px[k]) * t;
          const cy = py[k] + (py[n] - py[k]) * t;
          poly.push(cx, cy);
          cross.push(cx, cy);
        }
      }
      fill.moveTo(poly[0], poly[1]);
      for (let k = 2; k < poly.length; k += 2) fill.lineTo(poly[k], poly[k + 1]);
      fill.closePath();

      if (cross.length === 4) {
        edge.moveTo(cross[0], cross[1]);
        edge.lineTo(cross[2], cross[3]);
      } else if (cross.length === 8) {
        // Two opposite corners inside: two separate bits of outline.
        const first = ia ? 0 : 2;
        for (const s of [first, (first + 4) % 8]) {
          edge.moveTo(cross[s], cross[s + 1]);
          edge.lineTo(cross[(s + 2) % 8], cross[(s + 3) % 8]);
        }
      }
    }
    endRun(bw);
  }
  return { fill, edge };
}
