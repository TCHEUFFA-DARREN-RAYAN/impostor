// Steering. Headings are radians: 0 = right, π/2 = down.
//
// Touch (main control): put a finger anywhere and draw. Your avatar turns
// towards the direction your finger is moving, so drawing a circle, a curve
// or a zigzag with your finger makes your avatar draw the same kind of shape.
// A mouse drag works the same way. Arrow keys / WASD (two at once for
// diagonals) also work on a computer.

const KEYS = {
  ArrowUp: [0, -1], KeyW: [0, -1],
  ArrowRight: [1, 0], KeyD: [1, 0],
  ArrowDown: [0, 1], KeyS: [0, 1],
  ArrowLeft: [-1, 0], KeyA: [-1, 0],
};

const DRAG_PX = 8; // finger travel needed to read a direction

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

  // Each time the finger has travelled DRAG_PX, steer along that last bit of
  // movement and start measuring again from there.
  let active = null;
  surface.addEventListener('pointerdown', (e) => {
    if (!enabled() || active || e.button > 0) return;
    if (e.target.closest('button, a, input')) return;
    active = { id: e.pointerId, x: e.clientX, y: e.clientY };
    try {
      surface.setPointerCapture(e.pointerId);
    } catch {
      /* not supported */
    }
    onTouch({ type: 'down', x: e.clientX, y: e.clientY });
  });

  surface.addEventListener('pointermove', (e) => {
    if (!active || e.pointerId !== active.id) return;
    if (!enabled()) {
      release(e);
      return;
    }
    e.preventDefault();
    const dx = e.clientX - active.x;
    const dy = e.clientY - active.y;
    let angle = null;
    if (Math.hypot(dx, dy) >= DRAG_PX) {
      angle = Math.atan2(dy, dx);
      onSteer(angle);
      active.x = e.clientX;
      active.y = e.clientY;
    }
    onTouch({ type: 'move', x: e.clientX, y: e.clientY, angle });
  });

  const release = (e) => {
    if (!active || e.pointerId !== active.id) return;
    active = null;
    onTouch({ type: 'up' });
  };
  surface.addEventListener('pointerup', release);
  surface.addEventListener('pointercancel', release);
  surface.addEventListener('lostpointercapture', release);

  // No long-press menus or text selection while playing.
  surface.addEventListener('contextmenu', (e) => e.preventDefault());
}

export const isTouchDevice = () => window.matchMedia('(pointer: coarse)').matches;
