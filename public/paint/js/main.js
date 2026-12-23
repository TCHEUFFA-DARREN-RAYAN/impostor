// Color Grab app controller: connection, screens, lobby, HUD and game loop.
/* global io */
import { ArenaView } from './arena.js';
import { setupInput, isTouchDevice } from './input.js';
import { COLORS, ICON_IDS, THEMES, paletteOf, paintIconCanvas, iconCanvas, iconName, themeOf, drawFieldPreview } from './look.js';
import { sounds } from '/js/sounds.js';
import { moveTo, justArrived, forgetRoom } from '/js/party.js';

const $ = (id) => document.getElementById(id);
const REQUEST_TIMEOUT_MS = 8000;

// ── Storage ────────────────────────────────────────────────────────────────

const store = {
  read(storage, key) {
    try {
      return JSON.parse(storage.getItem(key));
    } catch {
      return null;
    }
  },
  write(storage, key, value) {
    try {
      if (value == null) storage.removeItem(key);
      else storage.setItem(key, JSON.stringify(value));
    } catch {
      /* private mode / full */
    }
  },
};
const SESSION_KEY = 'colorgrab.session';
const PREFS_KEY = 'colorgrab.prefs';
const prefs = Object.assign({ name: store.read(localStorage, 'impostor.name') || '', icon: null, color: null }, store.read(localStorage, PREFS_KEY));
if (!ICON_IDS.includes(prefs.icon)) prefs.icon = ICON_IDS[Math.floor(Math.random() * ICON_IDS.length)];
const savePrefs = () => store.write(localStorage, PREFS_KEY, prefs);

// ── State ──────────────────────────────────────────────────────────────────

// WebSocket first: the default (HTTP polling, then an upgrade) adds delay to the first seconds.
const socket = io('/paint', { transports: ['websocket', 'polling'], reconnectionDelay: 500, reconnectionDelayMax: 4000 });
// Testing aid: /paint/?lag=150 pretends the connection has 150 ms of delay.
const LAG = Math.max(0, Math.min(1000, Number(new URLSearchParams(location.search).get('lag')) || 0));
const state = {
  session: store.read(sessionStorage, SESSION_KEY),
  meta: null,
  clockOffset: 0,
  screen: 'home',
  everConnected: false,
  lastCount: null,
  resultsShownFor: null,
  myDeath: null,
};

const view = new ArenaView($('arena'), $('minimap'), {
  onDesync: () => request('arena:resync'),
});

function request(event, payload = {}) {
  return new Promise((resolve) => {
    if (!socket.connected) {
      resolve({ ok: false, error: 'You are offline — reconnecting…' });
      return;
    }
    socket.timeout(REQUEST_TIMEOUT_MS).emit(event, payload, (err, res) => {
      if (err) resolve({ ok: false, error: 'The server did not respond. Check your connection.' });
      else resolve(res || { ok: false, error: 'Unexpected server response.' });
    });
  });
}

async function act(button, event, payload) {
  if (button) button.classList.add('is-busy');
  const res = await request(event, payload);
  if (button) button.classList.remove('is-busy');
  if (!res.ok) toast(res.error);
  return res;
}

const myId = () => (state.session ? state.session.playerId : null);
const isHost = () => Boolean(state.meta && state.meta.hostId === myId());
const serverNow = () => Date.now() + state.clockOffset;
const lookOf = (num) => (state.meta ? state.meta.players.find((p) => p.num === num) : null);
const nameOf = (num) => (lookOf(num) ? lookOf(num).name : 'Someone');

function setSession(s) {
  state.session = s;
  store.write(sessionStorage, SESSION_KEY, s);
  // The room state can arrive before the reply that tells us who we are.
  if (s && state.meta) {
    view.setLooks(state.meta.players, myId(), state.meta.field, state.meta.tickMs);
    render();
  }
}

function exitRoom(message) {
  forgetRoom(state.session && state.session.roomCode);
  setSession(null);
  state.meta = null;
  state.myDeath = null;
  view.ready = false;
  if (message) toast(message);
  render();
}

// ── UI helpers ─────────────────────────────────────────────────────────────

function toast(message, type = 'error', ms = 3200) {
  const el = document.createElement('div');
  el.className = `toast${type === 'info' ? ' is-info' : ''}`;
  el.textContent = message;
  $('toasts').append(el);
  setTimeout(() => el.remove(), ms);
}

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') node.className = v;
    else if (k === 'style') node.style.cssText = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else if (v !== false && v != null) node.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children) if (c != null) node.append(c);
  return node;
}

async function copy(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    window.prompt('Copy this:', text);
    return false;
  }
}

function vibrate(pattern) {
  if (navigator.userActivation && !navigator.userActivation.hasBeenActive) return; // browsers block it before a tap
  try {
    navigator.vibrate?.(pattern);
  } catch {
    /* unsupported */
  }
}

// ── Screens ────────────────────────────────────────────────────────────────

function pickScreen() {
  const m = state.meta;
  if (!m) return 'home';
  return m.phase === 'lobby' ? 'lobby' : 'game';
}

function render() {
  const next = pickScreen();
  if (next !== state.screen) {
    $(`screen-${state.screen}`).classList.remove('active');
    $(`screen-${next}`).classList.add('active');
    state.screen = next;
    document.body.dataset.screen = next;
  }
  if (next !== 'game') $('touch-ring').hidden = true;
  if (next === 'home') renderHome();
  if (next === 'lobby') renderLobby();
  if (next === 'game') renderGame();
}

// ── Home ───────────────────────────────────────────────────────────────────

const params = new URLSearchParams(location.search);
$('input-name').value = prefs.name;
if (params.get('room')) $('input-code').value = params.get('room');

function renderHome() {}

function readName() {
  const name = $('input-name').value.trim();
  prefs.name = name;
  savePrefs();
  return name;
}

$('btn-create').addEventListener('click', async (e) => {
  sounds.unlock();
  const res = await act(e.currentTarget, 'room:create', { name: readName(), icon: prefs.icon, color: prefs.color });
  if (res.ok) setSession(res.session);
});

async function join(button) {
  sounds.unlock();
  const name = readName();
  if (!name) {
    toast('Enter your name first.');
    $('input-name').focus();
    return;
  }
  const res = await act(button, 'room:join', { roomCode: $('input-code').value, name, icon: prefs.icon, color: prefs.color });
  if (res.ok && res.moved) {
    moveTo(res.moved.game, res.moved.session); // the group with this code is playing another game right now
    return;
  }
  if (res.ok) {
    setSession(res.session);
    if (params.get('room')) history.replaceState(null, '', location.pathname);
  }
}
$('btn-join').addEventListener('click', (e) => join(e.currentTarget));
$('input-code').addEventListener('keydown', (e) => e.key === 'Enter' && join($('btn-join')));
$('input-name').addEventListener('keydown', (e) => {
  if (e.key !== 'Enter') return;
  if ($('input-code').value.trim()) join($('btn-join'));
  else $('btn-create').click();
});

// ── Lobby ──────────────────────────────────────────────────────────────────

let lobbyKey = '';

function renderLobby() {
  const m = state.meta;
  const key = JSON.stringify([m.code, m.players, m.hostId, m.fieldChoice, m.roundSeconds, myId()]);
  if (key === lobbyKey) return;
  lobbyKey = key;

  const me = m.players.find((p) => p.id === myId());
  const host = isHost();
  $('lobby-code').textContent = m.code;
  $('lobby-count').textContent = `${m.players.length}/${m.maxPlayers}`;

  // Look picker.
  $('look-preview').closest('.section').hidden = !me;
  if (me) {
    paintIconCanvas($('look-preview'), me.icon, me.color, 84);
    const icons = $('icon-grid');
    icons.replaceChildren(
      ...ICON_IDS.map((id) =>
        el(
          'button',
          {
            type: 'button',
            role: 'radio',
            'aria-checked': String(me.icon === id),
            'aria-label': iconName(id),
            title: iconName(id),
            onclick: () => changeLook({ icon: id }),
          },
          iconCanvas(id, me.color, 30)
        )
      )
    );
    const taken = new Set(m.players.filter((p) => p.id !== me.id).map((p) => p.color));
    $('color-grid').replaceChildren(
      ...COLORS.map((c, i) =>
        el('button', {
          type: 'button',
          role: 'radio',
          style: `--c:${c.hex}`,
          'aria-checked': String(me.color === i),
          'aria-label': c.name,
          title: taken.has(i) ? `${c.name} (taken)` : c.name,
          disabled: taken.has(i),
          onclick: () => changeLook({ color: i }),
        })
      )
    );
  }

  // Players.
  $('lobby-players').replaceChildren(
    ...m.players.map((p) => {
      const tags = [];
      if (p.id === myId()) tags.push(el('span', { class: 'tag' }, 'YOU'));
      if (p.id === m.hostId) tags.push(el('span', { class: 'tag tag-host' }, 'HOST'));
      if (p.isBot) tags.push(el('span', { class: 'tag' }, 'BOT'));
      if (!p.connected) tags.push(el('span', { class: 'tag' }, 'AWAY'));
      const kick =
        host && p.id !== myId()
          ? el('button', { class: 'kick', type: 'button', 'aria-label': `Remove ${p.name}`, onclick: (e) => act(e.currentTarget, 'player:kick', { playerId: p.id }) }, '✕')
          : null;
      return el(
        'li',
        { class: `player${p.id === myId() ? ' is-me' : ''}${p.connected ? '' : ' is-offline'}` },
        iconCanvas(p.icon, p.color, 30),
        el('span', { class: 'player-name' }, p.name),
        ...tags,
        p.wins ? el('span', { class: 'wins' }, `🏆${p.wins}`) : null,
        kick
      );
    })
  );

  // Host settings.
  $('lobby-host').hidden = !host;
  $('lobby-wait').hidden = host;
  const fieldName = m.fieldChoice === 'random' ? 'Random' : themeOf(m.fieldChoice).name;
  $('lobby-settings').textContent = `Field: ${fieldName} · ${m.roundSeconds ? formatSeconds(m.roundSeconds) : 'No time limit, last one standing wins'}`;
  if (host) {
    $('field-options').replaceChildren(
      ...m.fields.map((f) => {
        const canvas = document.createElement('canvas');
        drawFieldPreview(canvas, f.id, 46);
        return el(
          'button',
          { type: 'button', role: 'radio', 'aria-checked': String(m.fieldChoice === f.id), style: `--glow:${themeOf(f.id).glow}`, onclick: () => act(null, 'settings', { field: f.id }) },
          canvas,
          f.name
        );
      }),
      el(
        'button',
        { type: 'button', role: 'radio', 'aria-checked': String(m.fieldChoice === 'random'), onclick: () => act(null, 'settings', { field: 'random' }) },
        el('span', { class: 'random-face' }, '🎲'),
        'Random'
      )
    );
    $('round-options').replaceChildren(
      ...m.roundOptions.map((s) =>
        el('button', { type: 'button', role: 'radio', 'aria-checked': String(m.roundSeconds === s), onclick: () => act(null, 'settings', { roundSeconds: s }) }, s ? formatSeconds(s) : 'No limit')
      )
    );
    $('round-hint').hidden = m.roundSeconds !== 0;
    $('btn-bot').disabled = m.players.filter((p) => p.isBot).length >= m.maxBots || m.players.length >= m.maxPlayers;
  }
}

async function changeLook(change) {
  sounds.play('click');
  const res = await act(null, 'look', change);
  if (res.ok) {
    prefs.icon = res.icon;
    prefs.color = res.color;
    savePrefs();
  }
}

const formatSeconds = (s) => (s % 60 ? `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}` : `${s / 60} min`);

$('btn-invite').addEventListener('click', async () => {
  const url = `${location.origin}/paint/?room=${state.meta.code}`;
  if (await copy(url)) toast('Invite link copied', 'info');
});
$('btn-bot').addEventListener('click', (e) => act(e.currentTarget, 'bot:add'));
$('btn-start').addEventListener('click', (e) => {
  sounds.unlock();
  act(e.currentTarget, 'round:start');
});
$('btn-leave').addEventListener('click', leave);
$('btn-switch').addEventListener('click', (e) => {
  if (!window.confirm('Switch to Impostor? Everyone in this room moves with you. Wins here are kept for when you come back.')) return;
  act(e.currentTarget, 'room:switch', { game: 'impostor' });
});

async function leave() {
  if (!window.confirm(isHost() ? 'Leave the room? Someone else becomes host.' : 'Leave the room?')) return;
  request('room:leave');
  exitRoom();
}

// ── Game ───────────────────────────────────────────────────────────────────

function renderGame() {
  const m = state.meta;
  $('screen-game').style.background = themeOf(m.field).page;
  const me = m.players.find((p) => p.id === myId());
  if (me) $('hud-me').style.setProperty('--me', paletteOf(me.color).fill);

  // Results: show the whole field behind the scores.
  view.overview = m.phase === 'results';
  const showResults = m.phase === 'results' && m.results;
  $('overlay-results').hidden = !showResults;
  if (showResults) renderResults(m.results);
  updateHud(true);
}

function renderResults(results) {
  const rows = results.rows;
  const top = rows[0];
  const iWon = top && top.id === myId();
  let title = 'Round over';
  if (top) title = iWon ? 'You win! 🎉' : `${top.name} wins!`;
  if (results.reason === 'time') title = `⏱ Time's up — ${iWon ? 'you win! 🎉' : `${top ? top.name : 'nobody'} wins`}`;
  $('results-title').textContent = title;

  $('results-list').replaceChildren(
    ...rows.map((r, i) =>
      el(
        'li',
        { class: r.id === myId() ? 'is-me' : '' },
        el('span', { class: 'rank' }, i === 0 ? '👑' : String(i + 1)),
        iconCanvas(r.icon, r.color, 22),
        el('span', { class: 'player-name' }, r.name + (r.id === myId() ? ' (you)' : ''), r.wins ? el('span', { class: 'wins' }, ` 🏆${r.wins}`) : null),
        el(
          'span',
          { class: 'stat' },
          el('b', {}, r.alive ? `${r.percent}%` : 'out'),
          el('small', {}, `${r.alive ? '' : `best ${r.best}% · `}${r.kills} KO${r.kills === 1 ? '' : 's'}`)
        )
      )
    )
  );
  $('results-host').hidden = !isHost();
  $('results-wait').hidden = isHost();

  if (state.resultsShownFor !== results.round) {
    state.resultsShownFor = results.round;
    if (iWon) sounds.play('fanfare');
    else if (rows.some((r) => r.id === myId())) sounds.play('defeat');
  }
}

$('btn-again').addEventListener('click', (e) => act(e.currentTarget, 'round:start'));
$('btn-lobby').addEventListener('click', (e) => act(e.currentTarget, 'room:lobby'));
$('btn-quit').addEventListener('click', leave);
$('btn-mute').addEventListener('click', () => {
  const muted = sounds.toggle();
  $('btn-mute').textContent = muted ? '🔇' : '🔊';
});
$('btn-mute').textContent = sounds.isMuted() ? '🔇' : '🔊';

let hudAt = 0;
function updateHud(force = false) {
  const m = state.meta;
  if (!m || state.screen !== 'game') return;
  const now = performance.now();
  if (!force && now - hudAt < 150) return;
  hudAt = now;

  // Timer and countdown.
  const t = serverNow();
  const countdown = m.phase === 'countdown' ? Math.max(1, Math.ceil((m.startsAt - t) / 1000)) : null;
  $('overlay-countdown').hidden = countdown == null;
  if (countdown != null) {
    if ($('countdown-num').textContent !== String(countdown)) {
      $('countdown-num').textContent = String(countdown);
      sounds.play('click');
    }
  }
  const left = m.phase === 'playing' ? Math.max(0, m.endsAt - t) : m.phase === 'countdown' ? m.endsAt - m.startsAt : 0;
  const secs = Math.ceil(left / 1000);
  // My score and rank.
  const standings = view.standings();
  const noLimit = m.roundSeconds === 0 && m.phase !== 'results';
  const aliveCount = standings.filter((s) => s.alive).length;
  $('hud-timer').textContent = noLimit ? (view.ready ? `${aliveCount} left` : '∞') : `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`;
  $('hud-timer').classList.toggle('is-low', !noLimit && m.phase === 'playing' && secs <= 10);
  const meNum = view.meNum;
  const myAvatar = view.me();
  const myIndex = standings.findIndex((s) => s.num === meNum);
  if (myIndex >= 0) {
    $('hud-percent').textContent = `${standings[myIndex].percent.toFixed(1)}%`;
    $('hud-rank').textContent = `#${myIndex + 1}/${standings.length}`;
  } else {
    $('hud-percent').textContent = '—';
    $('hud-rank').textContent = 'watching';
  }

  // Overlays: knocked out / spectating.
  const inRound = m.phase === 'playing' || m.phase === 'countdown';
  $('overlay-dead').hidden = !(inRound && view.ready && myAvatar && !myAvatar.alive);
  $('overlay-waiting').hidden = !(inRound && view.ready && !myAvatar);
  if (!$('overlay-dead').hidden) {
    const d = state.myDeath;
    $('dead-title').textContent = d ? deathTitle(d) : "You're out!";
    $('dead-sub').textContent = 'Watching until the round ends…';
  }

  renderLeaderboard(standings, meNum);
  checkSteer();
}

let leaderboardKey = '';
function renderLeaderboard(standings, meNum) {
  const lb = $('leaderboard');
  const shown = standings.slice(0, 5);
  const mine = standings.find((s) => s.num === meNum);
  if (mine && !shown.includes(mine)) shown.push(mine);
  lb.hidden = !standings.length || state.meta.phase === 'results';
  // Only touch the page when something in the list changed.
  const key = JSON.stringify(shown.map((s) => [s.num, standings.indexOf(s), s.alive, s.percent.toFixed(1), lookOf(s.num)?.name, lookOf(s.num)?.color, s.num === meNum]));
  if (key === leaderboardKey) return;
  leaderboardKey = key;
  lb.replaceChildren(
    ...shown.map((s) => {
      const look = lookOf(s.num);
      return el(
        'li',
        { class: `${s.num === meNum ? 'is-me' : ''}${s.alive ? '' : ' is-out'}` },
        el('span', { class: 'swatch', style: `--c:${paletteOf(look ? look.color : -1).fill}` }),
        el('span', { class: 'lb-name' }, `${standings.indexOf(s) + 1}. ${look ? look.name : '?'}`),
        el('span', { class: 'lb-pct' }, s.alive ? `${s.percent.toFixed(1)}%` : 'out')
      );
    })
  );
  lb.hidden = !standings.length || state.meta.phase === 'results';

}

function deathTitle(d) {
  const by = d.by != null ? nameOf(d.by) : null;
  switch (d.cause) {
    case 'cut':
      return `${by} cut your trail!`;
    case 'eaten':
      return `${by} ate you!`;
    case 'swallowed':
      return by ? `${by} took all your land!` : 'You lost all your land!';
    case 'wall':
      return 'You hit the wall!';
    case 'crash':
      return by ? `${by} crashed into you!` : 'Head-on crash!';
    default:
      return "You're out!";
  }
}

// ── Kill feed & effects ────────────────────────────────────────────────────

function feed(parts) {
  const item = el('div', { class: 'feed-item' });
  for (const part of parts) {
    if (typeof part === 'number') {
      const look = lookOf(part);
      item.append(el('b', { style: `--c:${paletteOf(look ? look.color : -1).fill}` }, look ? look.name : '?'));
    } else item.append(part);
  }
  const box = $('feed');
  box.prepend(item);
  while (box.children.length > 3) box.lastChild.remove();
  setTimeout(() => {
    item.style.opacity = '0';
    setTimeout(() => item.remove(), 400);
  }, 3500);
}

let lastCaptureSound = 0;
function handleEvents(events) {
  const meNum = view.meNum;
  for (const e of events) {
    if (e.type === 'death') {
      const v = e.num;
      const by = e.by;
      if (e.cause === 'cut') feed([by, ' cut ', v]);
      else if (e.cause === 'eaten') feed([by, ' ate ', v]);
      else if (e.cause === 'swallowed') feed(by != null ? [by, ' swallowed ', v] : [v, ' lost all land']);
      else if (e.cause === 'wall') feed([v, ' hit the wall']);
      else if (e.cause === 'crash') feed(by != null ? [by, ' crashed ', v] : [v, ' crashed']);
      if (v === meNum) {
        state.myDeath = e;
        sounds.play('defeat');
        vibrate([120, 60, 200]);
      } else if (by === meNum) {
        sounds.play('chime');
        vibrate(40);
      }
    } else if (e.type === 'slice' && e.num === meNum) {
      toast(`⚠️ ${nameOf(e.by)} cut your line — get home fast!`, 'error', 2400);
      sounds.play('alert');
      vibrate([60, 40, 60]);
    } else if (e.type === 'slice' && e.by === meNum) {
      toast(`You cut ${nameOf(e.num)}'s line — close your shape to knock them out!`, 'info', 2400);
      vibrate(30);
    } else if (e.type === 'capture' && e.num === meNum && e.gained > 0) {
      const now = performance.now();
      if (now - lastCaptureSound > 250) {
        lastCaptureSound = now;
        sounds.play(e.gained > 40 ? 'reveal' : 'ping');
      }
    }
  }
}

// ── Input ──────────────────────────────────────────────────────────────────

setupInput($('screen-game'), {
  enabled: () => state.screen === 'game' && state.meta && (state.meta.phase === 'playing' || state.meta.phase === 'countdown'),
  onSteer: steer,
  onTouch: showTouch,
});

// Sends the wanted heading right away, then at most every STEER_MS (always
// ending with the latest).
const STEER_MS = 25;
const steering = { sent: null, at: 0, pending: null, timer: null };
function steer(angle) {
  steering.pending = angle;
  if (steering.timer) return;
  const wait = STEER_MS - (performance.now() - steering.at);
  if (wait <= 0) flushSteer();
  else steering.timer = setTimeout(flushSteer, wait);
}
function flushSteer() {
  steering.timer = null;
  const angle = steering.pending;
  if (angle == null) return;
  steering.pending = null;
  if (steering.sent != null && Math.abs(angle - steering.sent) < 0.02) return;
  sendSteer(angle);
}
function sendSteer(angle) {
  steering.sent = angle;
  steering.at = performance.now();
  view.steered(angle, steering.at); // my avatar starts turning on screen at once
  const value = Math.round(angle * 1000) / 1000;
  if (LAG) setTimeout(() => socket.emit('steer', value), LAG / 2);
  else socket.emit('steer', value);
}
// If the server never got the last heading (dropped on a bad connection), send it again.
function checkSteer() {
  const me = view.me();
  if (!me || !me.alive || !view.stepping || steering.sent == null) return;
  if (performance.now() - steering.at < 400 + LAG) return;
  const gap = me.ta - steering.sent;
  if (Math.abs(Math.atan2(Math.sin(gap), Math.cos(gap))) > 0.05) sendSteer(steering.sent);
}

// How long a message takes to reach the server and come back.
function measureDelay() {
  if (state.screen !== 'game' || !socket.connected) return;
  const t0 = performance.now();
  socket.timeout(3000).emit('rtt', (err) => {
    if (!err) view.setRtt(performance.now() - t0 + LAG);
  });
}
setInterval(measureDelay, 2000);

// The joystick under the thumb: a base ring and a knob.
function showTouch({ type, bx, by, x, y }) {
  const ring = $('touch-ring');
  if (type === 'up') {
    ring.hidden = true;
    return;
  }
  ring.hidden = false;
  ring.style.transform = `translate(${bx}px, ${by}px)`;
  $('touch-knob').style.transform = `translate(${x - bx}px, ${y - by}px)`;
}

$('countdown-hint').textContent = isTouchDevice()
  ? '👆 Hold your thumb down and push it the way you want to go'
  : 'Arrow keys / WASD, or drag with the mouse';

// ── Socket ─────────────────────────────────────────────────────────────────

socket.on('connect', async () => {
  state.everConnected = true;
  $('banner').hidden = true;
  if (!state.session) return;
  const res = await request('room:resume', { roomCode: state.session.roomCode, token: state.session.token });
  if (res.ok && res.moved) {
    moveTo(res.moved.game, res.moved.session); // the group is playing another game right now
    return;
  }
  if (!res.ok) {
    exitRoom(res.error);
    return;
  }
  setSession(res.session);
  if (justArrived('paint')) {
    toast("You're now playing Color Grab — same room, same team.", 'info', 4000);
    // Bring the look this player last used here.
    if (prefs.icon) request('look', { icon: prefs.icon });
    if (prefs.color != null) request('look', { color: prefs.color });
  }
});

socket.on('disconnect', () => {
  $('banner-text').textContent = 'Reconnecting…';
  $('banner').hidden = false;
});
socket.on('connect_error', () => {
  if (!state.everConnected) {
    $('banner-text').textContent = 'Connecting to the server…';
    $('banner').hidden = false;
  }
});

socket.on('room', (m) => {
  const previous = state.meta;
  state.meta = m;
  state.clockOffset = m.serverNow - Date.now();
  if (m.phase === 'countdown' && (!previous || previous.phase !== 'countdown')) state.myDeath = null;
  if (m.phase === 'playing' && previous && previous.phase === 'countdown') sounds.play('whoosh');
  view.setLooks(m.players, myId(), m.field, m.tickMs);
  render();
});

socket.on('arena', (full) => {
  if (state.meta) view.setLooks(state.meta.players, myId(), state.meta.field, state.meta.tickMs);
  view.load(full);
  steering.sent = null; // a new round starts from the spawn heading
  measureDelay();
});

function onTick(t) {
  const events = view.applyTick(t);
  if (events.length) handleEvents(events);
}
socket.on('t', (t) => (LAG ? setTimeout(onTick, LAG / 2, t) : onTick(t)));

socket.on('room:closed', ({ reason } = {}) => exitRoom(reason || 'The room was closed.'));
socket.on('room:kicked', ({ reason } = {}) => exitRoom(reason || 'You were removed from the room.'));
socket.on('party:move', (d) => d && moveTo(d.game, d.session)); // the host switched game
socket.on('session:replaced', () => {
  state.session = null; // keep the stored session for the other tab
  state.meta = null;
  render();
  toast('This game was opened in another tab.');
});

// ── Frame loop ─────────────────────────────────────────────────────────────

function frame(now) {
  if (state.screen === 'game') {
    view.resize();
    view.draw(now);
    updateHud();
  }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

// Unlock audio on the first touch anywhere (mobile browsers need a gesture).
window.addEventListener('pointerdown', () => sounds.unlock(), { once: true });

// Expose a little state for debugging in the console.
window.colorGrab = { state, view, THEMES };
