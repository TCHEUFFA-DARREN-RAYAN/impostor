// Steering. Headings are radians: 0 = right, π/2 = down.
//
// Touch (main control): a joystick that appears wherever the thumb lands.
// Push it a little in the direction you want to go and hold; slide around to
// turn. If the thumb travels further than the stick's reach, the stick's base
// follows it, so a change of direction never needs more than a small move.
// A mouse drag works the same way. Arrow keys / WASD (two at once for
// diagonals) also work on a computer.

const KEYS = {
  ArrowUp: [0, -1], KeyW: [0, -1],
  ArrowRight: [1, 0], KeyD: [1, 0],
  ArrowDown: [0, 1], KeyS: [0, 1],
  ArrowLeft: [-1, 0], KeyA: [-1, 0],
};

export const STICK_REACH = 42; // px the thumb can be from the base before the base follows
const DEAD_ZONE = 6; // px of travel before a direction is read

export function setupInput(surface, { enabled, onSteer, onTouch = () => {} }) {
  const held = new Set();
  const steerFromKeys = () => {
    let x = 0;
    let y = 0;
    for (const code of held) {
      x += KEYS[code][0];
      y += KEYS[code][1];
    }
    if (x || y) onSteer(Math.atan2(y, x));
  };
  window.addEventListener('keydown', (e) => {
    if (!enabled() || !KEYS[e.code]) return;
    const tag = e.target && e.target.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA') return;
    e.preventDefault();
    if (e.repeat) return;
    held.add(e.code);
    steerFromKeys();
  });
  window.addEventListener('keyup', (e) => {
    if (!held.delete(e.code)) return;
    if (enabled()) steerFromKeys();
  });
  window.addEventListener('blur', () => held.clear());

  let stick = null; // { id, bx, by }: pointer and where the base sits
  surface.addEventListener('pointerdown', (e) => {
    if (!enabled() || stick || e.button > 0) return;
    if (e.target.closest('button, a, input')) return;
    stick = { id: e.pointerId, bx: e.clientX, by: e.clientY };
    try {
      surface.setPointerCapture(e.pointerId);
    } catch {
      /* not supported */
    }
    onTouch({ type: 'down', bx: stick.bx, by: stick.by, x: e.clientX, y: e.clientY });
  });

  surface.addEventListener('pointermove', (e) => {
    if (!stick || e.pointerId !== stick.id) return;
    if (!enabled()) {
      release(e);
      return;
    }
    e.preventDefault();
    let dx = e.clientX - stick.bx;
    let dy = e.clientY - stick.by;
    const dist = Math.hypot(dx, dy);
    if (dist > STICK_REACH) {
      // The base trails behind the thumb.
      stick.bx = e.clientX - (dx / dist) * STICK_REACH;
      stick.by = e.clientY - (dy / dist) * STICK_REACH;
      dx = e.clientX - stick.bx;
      dy = e.clientY - stick.by;
    }
    if (dist >= DEAD_ZONE) onSteer(Math.atan2(dy, dx));
    onTouch({ type: 'move', bx: stick.bx, by: stick.by, x: e.clientX, y: e.clientY });
  });

  const release = (e) => {
    if (!stick || e.pointerId !== stick.id) return;
    stick = null;
    onTouch({ type: 'up' });
  };
  surface.addEventListener('pointerup', release);
  surface.addEventListener('pointercancel', release);
  surface.addEventListener('lostpointercapture', release);

  // No long-press menus or text selection while playing.
  surface.addEventListener('contextmenu', (e) => e.preventDefault());
}

export const isTouchDevice = () => window.matchMedia('(pointer: coarse)').matches;
