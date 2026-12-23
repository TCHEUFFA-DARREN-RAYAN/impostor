'use strict';

/**
 * Playing fields. `shape` decides which cells are walls; `fill` is the share
 * of the bounding square that is playable (used to keep the playable area
 * similar across shapes). Colours and visuals live in the client (themes).
 */
const FIELDS = [
  { id: 'classic', name: 'Classic', shape: 'square', fill: 1 },
  { id: 'moon', name: 'Moon', shape: 'circle', fill: 0.785 },
  { id: 'donut', name: 'Donut', shape: 'ring', fill: 0.69 },
  { id: 'diamond', name: 'Diamond', shape: 'diamond', fill: 0.5 },
  { id: 'cross', name: 'Cross', shape: 'plus', fill: 0.64 },
];

const FIELD_IDS = FIELDS.map((f) => f.id);
const getField = (id) => FIELDS.find((f) => f.id === id) || FIELDS[0];

/** Returns a Uint8Array (size*size) where 1 = wall. */
function buildMask(shape, size) {
  const blocked = new Uint8Array(size * size);
  const c = (size - 1) / 2;
  const R = size / 2;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = x - c;
      const dy = y - c;
      const d2 = dx * dx + dy * dy;
      let wall = false;
      if (shape === 'circle') wall = d2 > R * R;
      else if (shape === 'ring') wall = d2 > R * R || d2 < (size * 0.17) ** 2;
      else if (shape === 'diamond') wall = Math.abs(dx) + Math.abs(dy) > R;
      else if (shape === 'plus') wall = Math.abs(dx) > size * 0.2 && Math.abs(dy) > size * 0.2;
      blocked[y * size + x] = wall ? 1 : 0;
    }
  }
  return blocked;
}

module.exports = { FIELDS, FIELD_IDS, getField, buildMask };
