'use strict';
/* Rendering, input, sound and UI. */

const $ = (id) => document.getElementById(id);
const TAU = Math.PI * 2;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

const SKINS = [
  { name: 'Classic', a: '#35d07f', b: '#14995a', glow: '#4dffa0' },
  { name: 'Dragon', a: '#c8322f', b: '#f4b63f', glow: '#ff6a3d' },
  { name: 'Robotic', a: '#9aabc2', b: '#46556e', glow: '#58e6ff' },
  { name: 'Fire', a: '#ff6a00', b: '#ffd53d', glow: '#ff8a1f' },
  { name: 'Electric', a: '#2456ff', b: '#17b8ff', glow: '#3fd6ff' },
  { name: 'Shadow', a: '#2a1c43', b: '#5d3b95', glow: '#a861ff' },
  { name: 'Crystal', a: '#8fe8ee', b: '#d9fdff', glow: '#b5fbff' },
  { name: 'Galaxy', a: '#3b2080', b: '#9b2f9e', glow: '#ff5fd2' },
];
const FOOD_COLORS = ['#ff4d6d', '#ffa23e', '#8dff6a', '#27e8ff', '#7b8bff', '#d56bff', '#ff6fc4', '#ffd700'];

/* per-viewer preferences; storage can be unavailable in private windows */
const store = {
  get(k) { try { return localStorage.getItem('sv_' + k); } catch (_) { return null; } },
  set(k, v) { try { localStorage.setItem('sv_' + k, v); } catch (_) { /* ignore */ } },
};

/* ---------------- sound (synthesised, no audio files) ---------------- */
const Sound = {
  ctx: null,
  muted: store.get('muted') === '1',
  lastEat: 0,
  unlock() {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    if (!this.ctx) this.ctx = new AC();
    if (this.ctx.state === 'suspended') this.ctx.resume();
  },
  tone(from, to, dur, type = 'sine', vol = 0.12, delay = 0) {
    if (this.muted || !this.ctx) return;
    const t = this.ctx.currentTime + delay;
    const osc = this.ctx.createOscillator(), gain = this.ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(from, t);
    osc.frequency.exponentialRampToValueAtTime(to, t + dur);
    gain.gain.setValueAtTime(vol, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + dur);
    osc.connect(gain).connect(this.ctx.destination);
    osc.start(t);
    osc.stop(t + dur);
  },
  eat() {
    const now = performance.now();
    if (now - this.lastEat < 70) return;
    this.lastEat = now;
    this.tone(520 + Math.random() * 120, 900, 0.07, 'sine', 0.07);
  },
  boost() { this.tone(140, 420, 0.25, 'sawtooth', 0.05); },
  kill() { [523, 659, 784].forEach((f, i) => this.tone(f, f, 0.14, 'triangle', 0.12, i * 0.08)); },
  die() { this.tone(330, 40, 0.7, 'sawtooth', 0.18); },
};

/* ---------------- snake drawing (also used for menu previews) ---------------- */
function bodyPath(c, p) {
  c.beginPath();
  c.moveTo(p[0], p[1]);
  const n = p.length;
  for (let i = 2; i < n - 2; i += 2) {
    c.quadraticCurveTo(p[i], p[i + 1], (p[i] + p[i + 2]) / 2, (p[i + 1] + p[i + 3]) / 2);
  }
  c.lineTo(p[n - 2], p[n - 1]);
}

function stroke(c, color, width, dash, offset, alpha) {
  c.strokeStyle = color;
  c.lineWidth = width;
  c.setLineDash(dash || []);
  c.lineDashOffset = offset || 0;
  c.globalAlpha = alpha === undefined ? 1 : alpha;
  c.stroke();
}

function drawSnake(c, s, time) {
  const p = s.pts, r = s.r, k = SKINS[s.skin] || SKINS[0];
  c.save();
  c.lineCap = 'round';
  c.lineJoin = 'round';

  bodyPath(c, p);
  stroke(c, k.glow, r * 2 + (s.boost ? 22 : 12), null, 0, s.boost ? 0.32 : 0.16);

  if (s.skin === 1) { // dragon: spikes along the sides, drawn under the body
    c.globalAlpha = 1;
    c.fillStyle = k.b;
    c.beginPath();
    for (let i = 4; i < p.length - 2; i += 4) {
      const a = Math.atan2(p[i - 1] - p[i + 1], p[i - 2] - p[i]);
      for (const side of [-1, 1]) {
        const n = a + side * Math.PI / 2;
        c.moveTo(p[i] + Math.cos(a) * r * 0.6 + Math.cos(n) * r * 0.7, p[i + 1] + Math.sin(a) * r * 0.6 + Math.sin(n) * r * 0.7);
        c.lineTo(p[i] - Math.cos(a) * r * 0.5 + Math.cos(n) * r * 1.55, p[i + 1] - Math.sin(a) * r * 0.5 + Math.sin(n) * r * 1.55);
        c.lineTo(p[i] - Math.cos(a) * r * 0.4 + Math.cos(n) * r * 0.7, p[i + 1] - Math.sin(a) * r * 0.4 + Math.sin(n) * r * 0.7);
      }
    }
    c.fill();
    bodyPath(c, p);
  }

  stroke(c, 'rgba(0,0,0,0.55)', r * 2 + 3);
  stroke(c, k.a, r * 2);

  c.lineCap = 'butt';
  switch (s.skin) {
    case 0: stroke(c, k.b, r * 2, [r, r * 1.2]); break;
    case 1: stroke(c, k.b, r * 0.7, [r * 0.5, r * 0.8]); break;
    case 2:
      stroke(c, k.b, r * 1.9, [3, r * 1.3]);
      stroke(c, k.glow, r * 0.25, [r * 0.8, r * 0.5], 0, 0.9);
      break;
    case 3:
      stroke(c, '#ff2e00', r * 1.5, [r * 1.4, r], -time * 40);
      stroke(c, k.b, r * 0.8, [r, r * 0.7], -time * 90);
      break;
    case 4: {
      stroke(c, k.b, r * 2, [r * 1.5, r * 1.5]);
      c.beginPath();
      const frame = Math.floor(time * 14);
      for (let i = 0; i < p.length; i += 2) {
        const j = Math.sin(i * 12.9 + frame * 7.7) * r * 0.55;
        c[i ? 'lineTo' : 'moveTo'](p[i] + j, p[i + 1] - j);
      }
      stroke(c, '#ffffff', 2, null, 0, 0.85);
      bodyPath(c, p);
      break;
    }
    case 5:
      stroke(c, k.b, r * 1.2, [r * 0.4, r * 1.4]);
      stroke(c, k.glow, r * 0.18, null, 0, 0.55 + Math.sin(time * 3) * 0.3);
      break;
    case 6:
      stroke(c, k.b, r * 1.8, [r * 0.15, r * 1.1]);
      stroke(c, '#4fb8d8', r * 0.9, [r * 0.8, r * 0.8], 0, 0.6);
      break;
    default:
      stroke(c, k.b, r * 1.3, [r * 2, r * 2]);
      c.lineCap = 'round';
      stroke(c, '#ffffff', r * 0.22, [0.1, r * 1.7], 0, 0.5 + Math.sin(time * 4) * 0.4);
      stroke(c, '#8fd8ff', r * 0.14, [0.1, r * 1.1], r, 0.8);
  }
  c.lineCap = 'round';
  stroke(c, '#ffffff', r * 0.45, null, 0, 0.14);
  c.setLineDash([]);
  c.globalAlpha = 1;

  // head
  const hx = p[0], hy = p[1];
  c.translate(hx, hy);
  c.rotate(s.angle);
  c.fillStyle = k.a;
  c.strokeStyle = 'rgba(0,0,0,0.5)';
  c.lineWidth = 2;
  c.beginPath();
  c.ellipse(r * 0.15, 0, r * 1.18, r * 1.08, 0, 0, TAU);
  c.fill();
  c.stroke();

  const blink = (time + (s.id || 0) * 0.77) % 4 < 0.12;
  const look = clamp((s.turn || 0) * 6, -1, 1);
  for (const side of [-1, 1]) {
    const ex = r * 0.48, ey = side * r * 0.5;
    c.fillStyle = '#fff';
    c.beginPath();
    c.ellipse(ex, ey, r * 0.38, blink ? r * 0.07 : r * 0.38, 0, 0, TAU);
    c.fill();
    if (!blink) {
      c.fillStyle = '#0a0d1c';
      c.beginPath();
      c.arc(ex + r * 0.13, ey + look * r * 0.12, r * (s.boost ? 0.14 : 0.2), 0, TAU);
      c.fill();
    }
    if (s.boost) { // focused eyebrows while boosting
      c.strokeStyle = '#0a0d1c';
      c.lineWidth = r * 0.16;
      c.beginPath();
      c.moveTo(ex + r * 0.45, ey - side * r * 0.2);
      c.lineTo(ex - r * 0.05, ey + side * r * 0.38);
      c.stroke();
    }
  }
  c.strokeStyle = 'rgba(0,0,0,0.65)';
  c.lineWidth = r * 0.12;
  c.beginPath();
  c.arc(r * 0.78, 0, r * 0.32, -0.9, 0.9);
  c.stroke();
  c.restore();

  if (s.shield) {
    c.save();
    c.strokeStyle = '#8ff6ff';
    c.lineWidth = 3;
    c.setLineDash([12, 9]);
    c.lineDashOffset = -time * 50;
    c.beginPath();
    c.arc(hx, hy, r * 2.1, 0, TAU);
    c.stroke();
    c.restore();
  }
}

/* ---------------- main game ---------------- */
const canvas = $('game');
const ctx = canvas.getContext('2d');
let W = 0, H = 0, DPR = 1;

let state = 'menu'; // menu | playing | dead
let myId = 0;
let skin = clamp(parseInt(store.get('skin'), 10) || 0, 0, SKINS.length - 1);
let frame = null;
let board = null;
const lastSeen = new Map(); // snake id -> last drawn snake, for death effects
const particles = [];
const absorbing = [];
const cam = { x: 0, y: 0, scale: 1, zoom: 1 };
const input = { angle: 0, boost: false, mouseBoost: false, keyBoost: false, touchBoost: false, joyId: null, jx: 0, jy: 0 };
let deathTimer = 0, toastTimer = 0, lastMass = 0, wasBoosting = false, mapTimer = 0;

const net = new Net({
  status(ok, message) {
    const el = $('menuStatus');
    el.textContent = ok ? 'Server online. Ready to play.' : message;
    el.classList.toggle('error', !ok);
    $('play').disabled = !ok;
    $('banner').classList.toggle('hidden', ok || state !== 'playing');
  },
  online(n) { $('menuOnline').textContent = n; },
  board(data) {
    board = data;
    $('online').textContent = data.online;
    $('rank').textContent = data.rank ? `#${data.rank} / ${data.total}` : '–';
    const list = $('leaders');
    list.textContent = '';
    for (const [id, name, score, bot] of data.top) {
      const li = document.createElement('li');
      if (id === myId) li.className = 'me';
      const label = document.createElement('span');
      label.textContent = name;
      li.append(label);
      if (bot) { const tag = document.createElement('small'); tag.textContent = 'BOT'; li.append(tag); }
      const pts = document.createElement('b');
      pts.textContent = score;
      li.append(pts);
      list.append(li);
    }
  },
  kill(data) {
    toast(`You eliminated ${data.name}${data.bot ? ' (bot)' : ''}!`);
    Sound.kill();
  },
  dead(result) { showDeath(result); },
  resumed(res) {
    myId = res.id;
    $('banner').classList.add('hidden');
    toast('Reconnected');
  },
  expired() { showDeath(null); },
  died(id) {
    const s = lastSeen.get(id);
    if (!s) return;
    const color = SKINS[s.skin].glow;
    for (let i = 0; i < s.pts.length; i += 4) burst(s.pts[i], s.pts[i + 1], color, 3, 150);
    lastSeen.delete(id);
  },
  foodGone(f) {
    if (!frame) return;
    // animate the pellet into whichever head took it
    for (const s of frame.snakes) {
      if (Math.hypot(s.pts[0] - f.x, s.pts[1] - f.y) < s.r + 90) {
        absorbing.push({ x: f.x, y: f.y, c: f.c, v: f.v, id: s.id, t: 0 });
        return;
      }
    }
  },
});

/* ---------------- sprites and background ---------------- */
function glowSprite(color) {
  const s = document.createElement('canvas');
  s.width = s.height = 64;
  const g = s.getContext('2d');
  const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grad.addColorStop(0, '#ffffff');
  grad.addColorStop(0.2, color);
  grad.addColorStop(0.42, color + 'aa');
  grad.addColorStop(1, color + '00');
  g.fillStyle = grad;
  g.fillRect(0, 0, 64, 64);
  return s;
}
const sprites = FOOD_COLORS.map(glowSprite);
const nebulaSprites = ['#3b2a8f', '#0f5f8a', '#7a1e6c'].map((color) => {
  const s = document.createElement('canvas');
  s.width = s.height = 256;
  const g = s.getContext('2d');
  const grad = g.createRadialGradient(128, 128, 0, 128, 128, 128);
  grad.addColorStop(0, color + '66');
  grad.addColorStop(1, color + '00');
  g.fillStyle = grad;
  g.fillRect(0, 0, 256, 256);
  return s;
});

const hexTile = (() => {
  const t = document.createElement('canvas');
  t.width = 104; t.height = 180;
  const g = t.getContext('2d');
  g.strokeStyle = 'rgba(100,135,255,0.11)';
  g.lineWidth = 2;
  for (const [x, y] of [[0, 0], [104, 0], [52, 90], [0, 180], [104, 180]]) {
    g.beginPath();
    [[0, -60], [52, -30], [52, 30], [0, 60], [-52, 30], [-52, -30]]
      .forEach(([dx, dy], i) => g[i ? 'lineTo' : 'moveTo'](x + dx, y + dy));
    g.closePath();
    g.stroke();
  }
  return t;
})();
const hexPattern = ctx.createPattern(hexTile, 'repeat');
const stars = Array.from({ length: 140 }, () => ({
  x: Math.random() * 2000, y: Math.random() * 2000, d: 0.08 + Math.random() * 0.3, s: Math.random() * 1.8 + 0.4,
}));

function drawStars(cx, cy, time) {
  ctx.fillStyle = '#cdd9ff';
  for (const s of stars) {
    const x = (((s.x - cx * s.d) % 2000) + 2000) % 2000;
    const y = (((s.y - cy * s.d) % 2000) + 2000) % 2000;
    if (x > W || y > H) continue;
    ctx.globalAlpha = 0.35 + Math.sin(time * 2 + s.x) * 0.25;
    ctx.fillRect(x, y, s.s, s.s);
  }
  ctx.globalAlpha = 1;
}

/* ---------------- particles ---------------- */
function burst(x, y, color, count, speed) {
  for (let i = 0; i < count && particles.length < 700; i++) {
    const a = Math.random() * TAU, v = Math.random() * speed;
    particles.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, life: 0.4 + Math.random() * 0.6, color });
  }
}
function drawParticles(dt) {
  ctx.globalCompositeOperation = 'lighter';
  for (let i = particles.length - 1; i >= 0; i--) {
    const p = particles[i];
    p.life -= dt;
    if (p.life <= 0) { particles[i] = particles[particles.length - 1]; particles.pop(); continue; }
    p.x += p.vx * dt; p.y += p.vy * dt;
    ctx.globalAlpha = Math.min(1, p.life);
    ctx.fillStyle = p.color;
    ctx.fillRect(p.x - 3, p.y - 3, 6, 6);
  }
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';
}

/* ---------------- menu backdrop (decoration only) ---------------- */
const demos = Array.from({ length: 6 }, (_, i) => ({
  x: Math.random(), y: Math.random(), a: Math.random() * TAU, skin: (i * 3) % 8, r: 9 + Math.random() * 8, phase: i * 2, pts: null,
}));
function drawMenu(time, dt) {
  drawStars(time * 60, time * 25, time);
  for (const d of demos) {
    if (!d.pts) {
      d.pts = new Float32Array(48);
      for (let i = 0; i < 48; i += 2) { d.pts[i] = d.x * W - Math.cos(d.a) * i * 5; d.pts[i + 1] = d.y * H - Math.sin(d.a) * i * 5; }
    }
    d.a += Math.sin(time * 0.8 + d.phase) * dt * 0.9;
    let hx = d.pts[0] + Math.cos(d.a) * 90 * dt, hy = d.pts[1] + Math.sin(d.a) * 90 * dt;
    if (hx < -80 || hx > W + 80 || hy < -80 || hy > H + 80) d.a = Math.atan2(H / 2 - hy, W / 2 - hx);
    d.pts[0] = hx; d.pts[1] = hy;
    for (let i = 2; i < d.pts.length; i += 2) {
      const dx = d.pts[i] - d.pts[i - 2], dy = d.pts[i + 1] - d.pts[i - 1], len = Math.hypot(dx, dy);
      if (len > 10) { d.pts[i] = d.pts[i - 2] + dx / len * 10; d.pts[i + 1] = d.pts[i - 1] + dy / len * 10; }
    }
    drawSnake(ctx, { pts: d.pts, r: d.r, angle: d.a, skin: d.skin }, time);
  }
}

/* ---------------- world rendering ---------------- */
function drawWorld(time, dt) {
  frame = net.sample();
  const me = frame && frame.snakes.find((s) => s.id === myId);
  if (me) { cam.x = me.pts[0]; cam.y = me.pts[1]; }

  // zoom, never wider than the area the server sends us
  const base = Math.max(Math.min(W, H) / 900, 0.5);
  const sizeFactor = 1 / (1 + (me ? me.r - 13.5 : 0) * 0.014);
  const minScale = Math.hypot(W, H) / 2 / (net.view - 120);
  const target = clamp(base * sizeFactor * cam.zoom, minScale, Math.max(minScale, base * 2));
  cam.scale += (target - cam.scale) * Math.min(1, dt * 5);

  drawStars(cam.x, cam.y, time);

  const sc = cam.scale, halfW = W / 2 / sc, halfH = H / 2 / sc;
  const left = cam.x - halfW, top = cam.y - halfH, right = cam.x + halfW, bottom = cam.y + halfH;
  ctx.save();
  ctx.translate(W / 2, H / 2);
  ctx.scale(sc, sc);
  ctx.translate(-cam.x, -cam.y);

  for (let i = 0; i < 24; i++) {
    const a = i * 2.4, d = Math.sqrt(i / 24) * net.world;
    const x = Math.cos(a) * d, y = Math.sin(a) * d;
    if (x + 900 < left || x - 900 > right || y + 900 < top || y - 900 > bottom) continue;
    ctx.drawImage(nebulaSprites[i % 3], x - 900, y - 900, 1800, 1800);
  }
  ctx.fillStyle = hexPattern;
  ctx.fillRect(left, top, right - left, bottom - top);

  // danger boundary
  ctx.beginPath();
  ctx.rect(left - 10, top - 10, right - left + 20, bottom - top + 20);
  ctx.arc(0, 0, net.world, 0, TAU, true);
  ctx.fillStyle = 'rgba(150,10,50,0.38)';
  ctx.fill('evenodd');
  ctx.beginPath();
  ctx.arc(0, 0, net.world, 0, TAU);
  ctx.strokeStyle = 'rgba(255,50,110,0.3)';
  ctx.lineWidth = 30;
  ctx.stroke();
  ctx.strokeStyle = '#ff3f7f';
  ctx.lineWidth = 6;
  ctx.stroke();

  // food
  ctx.globalCompositeOperation = 'lighter';
  for (const [id, f] of net.food) {
    if (f.x < left - 40 || f.x > right + 40 || f.y < top - 40 || f.y > bottom + 40) continue;
    const size = Math.min(52, 20 + Math.sqrt(f.v) * 8) * (1 + Math.sin(time * 4 + id) * 0.14);
    ctx.drawImage(sprites[f.c], f.x - size / 2, f.y - size / 2, size, size);
  }
  if (frame) {
    for (let i = absorbing.length - 1; i >= 0; i--) {
      const a = absorbing[i];
      const s = frame.snakes.find((o) => o.id === a.id);
      a.t += dt * 7;
      if (!s || a.t >= 1) { absorbing.splice(i, 1); continue; }
      const x = a.x + (s.pts[0] - a.x) * a.t, y = a.y + (s.pts[1] - a.y) * a.t;
      const size = (20 + Math.sqrt(a.v) * 8) * (1 - a.t * 0.6);
      ctx.drawImage(sprites[a.c], x - size / 2, y - size / 2, size, size);
    }
  }
  ctx.globalCompositeOperation = 'source-over';

  if (frame) {
    // my snake is drawn last so it stays on top
    const order = frame.snakes.slice().sort((a, b) => (a.id === myId) - (b.id === myId));
    lastSeen.clear();
    for (const s of order) {
      lastSeen.set(s.id, s);
      drawSnake(ctx, s, time);
      if (s.boost && Math.random() < dt * 30) {
        burst(s.pts[s.pts.length - 2], s.pts[s.pts.length - 1], SKINS[s.skin].glow, 1, 60);
      }
    }
    drawParticles(dt);
    ctx.textAlign = 'center';
    ctx.font = `700 ${13 / sc}px system-ui, sans-serif`;
    ctx.lineWidth = 3 / sc;
    ctx.lineJoin = 'round';
    ctx.strokeStyle = 'rgba(0,0,0,0.75)';
    for (const s of order) {
      const label = s.bot ? `${s.name} · BOT` : s.name;
      const y = s.pts[1] - s.r - 14 / sc;
      ctx.fillStyle = s.id === myId ? '#8dff6a' : (s.bot ? '#a9b4d6' : '#ffffff');
      ctx.strokeText(label, s.pts[0], y);
      ctx.fillText(label, s.pts[0], y);
    }
  }
  ctx.restore();

  if (state === 'playing' && frame && frame.me) updateHud(me);
  mapTimer -= dt;
  if (mapTimer <= 0) { drawMinimap(me); mapTimer = 0.2; }
}

function setText(id, value) {
  const el = $(id), text = String(value);
  if (el.textContent !== text) el.textContent = text;
}

function updateHud(me) {
  const [id, mass, energy, length, kills] = frame.me;
  if (id !== myId) return;
  setText('score', mass);
  setText('length', length);
  setText('kills', kills);
  setText('ping', `${net.ping} ms`);
  $('energyFill').style.width = `${energy}%`;
  if (mass > lastMass) Sound.eat();
  lastMass = mass;
  const boosting = !!(me && me.boost);
  if (boosting && !wasBoosting) Sound.boost();
  wasBoosting = boosting;
}

const map = $('minimap').getContext('2d');
function drawMinimap(me) {
  const size = 300, c = size / 2, k = (c - 6) / net.world;
  map.clearRect(0, 0, size, size);
  map.fillStyle = 'rgba(10,16,44,0.82)';
  map.strokeStyle = '#ff3f7f';
  map.lineWidth = 4;
  map.beginPath();
  map.arc(c, c, c - 4, 0, TAU);
  map.fill();
  map.stroke();
  if (!board) return;
  map.fillStyle = '#7f93d6';
  for (const [id, x, y] of board.dots) {
    if (id === myId) continue;
    map.beginPath();
    map.arc(c + x * k, c + y * k, 5, 0, TAU);
    map.fill();
  }
  if (me) {
    map.fillStyle = '#8dff6a';
    map.strokeStyle = '#ffffff';
    map.beginPath();
    map.arc(c + me.pts[0] * k, c + me.pts[1] * k, 10, 0, TAU);
    map.fill();
    map.stroke();
  }
}

/* ---------------- screens ---------------- */
const show = (id, visible) => $(id).classList.toggle('hidden', !visible);

function toast(text) {
  $('toast').textContent = text;
  show('toast', true);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => show('toast', false), 2200);
}

function clearInput() {
  input.mouseBoost = input.keyBoost = input.touchBoost = false;
  input.joyId = null;
  show('joy', false);
}

function goMenu(message) {
  clearTimeout(deathTimer);
  net.leave();
  state = 'menu';
  frame = null;
  clearInput();
  ['hud', 'pause', 'death', 'banner'].forEach((id) => show(id, false));
  show('menu', true);
  if (message) $('menuStatus').textContent = message;
}

function showDeath(result) {
  if (state !== 'playing') return;
  state = 'dead';
  clearInput();
  show('pause', false);
  show('banner', false);
  Sound.die();
  deathTimer = setTimeout(() => {
    show('hud', false);
    show('death', true);
    show('deathStats', !!result);
    setText('deathTitle', result ? 'YOU DIED' : 'DISCONNECTED');
    setText('deathBy', !result ? 'You were away too long and your session ended.'
      : result.killer ? `Eliminated by ${result.killer}` : 'You hit the arena boundary.');
    if (result) {
      setText('dScore', result.score);
      setText('dLength', result.length);
      setText('dKills', result.kills);
      setText('dFood', result.food);
      setText('dTime', `${Math.floor(result.time / 60)}m ${result.time % 60}s`);
    }
  }, 900);
}

let joining = false;
async function play() {
  if (joining) return;
  const name = $('nick').value.trim();
  if (Array.from(name).length < 2) {
    goMenu('Enter a nickname with at least 2 characters.');
    $('menuStatus').classList.add('error');
    $('nick').focus();
    return;
  }
  Sound.unlock();
  store.set('nick', name);
  joining = true;
  $('play').disabled = $('again').disabled = true;
  const res = await net.join(name, skin);
  joining = false;
  $('play').disabled = $('again').disabled = false;
  if (!res.ok) {
    goMenu(res.error || 'Could not join. Try again.');
    $('menuStatus').classList.add('error');
    return;
  }
  myId = res.id;
  state = 'playing';
  lastMass = 0;
  particles.length = absorbing.length = 0;
  lastSeen.clear();
  input.angle = null;
  document.activeElement.blur();
  ['menu', 'death', 'pause'].forEach((id) => show(id, false));
  show('hud', true);
  if (res.name !== name) toast(`You are playing as ${res.name}`);
}

$('joinForm').addEventListener('submit', (e) => { e.preventDefault(); play(); });
$('again').addEventListener('click', play);
$('home').addEventListener('click', () => goMenu('Ready to play.'));
$('leave').addEventListener('click', () => goMenu('You left the arena.'));
$('resume').addEventListener('click', () => show('pause', false));
$('menuBtn').addEventListener('click', () => { clearInput(); show('pause', true); });

const paintMute = () => { $('mute').textContent = Sound.muted ? '🔇' : '🔊'; };
function toggleMute() {
  Sound.muted = !Sound.muted;
  store.set('muted', Sound.muted ? '1' : '0');
  paintMute();
}
$('mute').addEventListener('click', toggleMute);
paintMute();

const zoomBy = (f) => { cam.zoom = clamp(cam.zoom * f, 0.5, 1.8); };
$('zoomIn').addEventListener('click', () => zoomBy(1.15));
$('zoomOut').addEventListener('click', () => zoomBy(1 / 1.15));
// keep Space from "clicking" a HUD button that still has focus
document.querySelectorAll('.tools button').forEach((b) => b.addEventListener('pointerup', () => b.blur()));

/* ---------------- controls ---------------- */
canvas.addEventListener('pointerdown', (e) => {
  if (state !== 'playing') return;
  if (e.pointerType === 'mouse') {
    if (e.button === 0) input.mouseBoost = true;
  } else if (input.joyId === null) {
    input.joyId = e.pointerId;
    input.jx = e.clientX; input.jy = e.clientY;
    $('joy').style.left = `${e.clientX}px`;
    $('joy').style.top = `${e.clientY}px`;
    $('knob').style.transform = '';
    show('joy', true);
  }
});
window.addEventListener('pointermove', (e) => {
  if (state !== 'playing' || !$('pause').classList.contains('hidden')) return;
  if (e.pointerType === 'mouse') {
    input.angle = Math.atan2(e.clientY - H / 2, e.clientX - W / 2);
  } else if (e.pointerId === input.joyId) {
    let dx = e.clientX - input.jx, dy = e.clientY - input.jy;
    const len = Math.hypot(dx, dy);
    if (len < 6) return;
    input.angle = Math.atan2(dy, dx);
    if (len > 55) { // the stick follows the finger, so swiping also steers
      input.jx += dx * (1 - 55 / len); input.jy += dy * (1 - 55 / len);
      dx *= 55 / len; dy *= 55 / len;
      $('joy').style.left = `${input.jx}px`;
      $('joy').style.top = `${input.jy}px`;
    }
    $('knob').style.transform = `translate(${dx * 0.7}px, ${dy * 0.7}px)`;
  }
});
function release(e) {
  if (e.pointerType === 'mouse') input.mouseBoost = false;
  if (e.pointerId === input.joyId) { input.joyId = null; show('joy', false); }
}
window.addEventListener('pointerup', release);
window.addEventListener('pointercancel', release);

const boostBtn = $('boostBtn');
boostBtn.addEventListener('pointerdown', (e) => {
  e.preventDefault();
  boostBtn.setPointerCapture(e.pointerId);
  input.touchBoost = true;
});
for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
  boostBtn.addEventListener(type, () => { input.touchBoost = false; });
}

window.addEventListener('keydown', (e) => {
  if (state !== 'playing') return;
  if (e.code === 'Space') { e.preventDefault(); input.keyBoost = true; }
  else if (e.code === 'Escape') { clearInput(); $('pause').classList.toggle('hidden'); }
  else if (e.key === '+' || e.key === '=') zoomBy(1.15);
  else if (e.key === '-') zoomBy(1 / 1.15);
  else if (e.code === 'KeyM') toggleMute();
});
window.addEventListener('keyup', (e) => { if (e.code === 'Space') input.keyBoost = false; });
window.addEventListener('wheel', (e) => { if (state === 'playing') zoomBy(e.deltaY < 0 ? 1.1 : 1 / 1.1); }, { passive: true });
window.addEventListener('blur', clearInput);
// block the long-press menu while playing, but keep paste working in the nickname box
window.addEventListener('contextmenu', (e) => { if (e.target.tagName !== 'INPUT') e.preventDefault(); });

/* ---------------- menu setup ---------------- */
$('nick').value = store.get('nick') || '';

SKINS.forEach((k, i) => {
  const button = document.createElement('button');
  button.type = 'button';
  button.title = k.name;
  button.setAttribute('aria-label', `${k.name} snake`);
  button.setAttribute('aria-pressed', String(i === skin));
  const preview = document.createElement('canvas');
  preview.width = 180; preview.height = 84;
  const pts = [];
  for (let j = 0; j < 14; j++) pts.push(142 - j * 8.5, 42 + Math.sin(j * 0.62) * 13);
  drawSnake(preview.getContext('2d'), { pts, r: 14, angle: -0.5, skin: i, id: 1 }, 1);
  button.append(preview);
  button.addEventListener('click', () => {
    skin = i;
    store.set('skin', i);
    setText('skinName', k.name);
    [...$('skins').children].forEach((b, j) => b.setAttribute('aria-pressed', String(j === i)));
  });
  $('skins').append(button);
});
setText('skinName', SKINS[skin].name);

$('play').disabled = true;
net.start(() => state === 'menu');

/* ---------------- loop ---------------- */
function resize() {
  DPR = Math.min(window.devicePixelRatio || 1, 2);
  W = window.innerWidth; H = window.innerHeight;
  canvas.width = Math.round(W * DPR);
  canvas.height = Math.round(H * DPR);
}
window.addEventListener('resize', resize);
resize();

let previous = performance.now();
function loop(now) {
  const dt = Math.min(0.05, Math.max(0, (now - previous) / 1000));
  previous = now;
  const time = now / 1000;
  ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  ctx.fillStyle = '#070a1a';
  ctx.fillRect(0, 0, W, H);

  if (state === 'menu') {
    drawMenu(time, dt);
  } else {
    drawWorld(time, dt);
    if (state === 'playing') {
      const paused = !$('pause').classList.contains('hidden');
      const me = frame && frame.snakes.find((s) => s.id === myId);
      if (input.angle === null && me) input.angle = me.angle;
      if (input.angle !== null) {
        net.sendInput(input.angle, !paused && (input.mouseBoost || input.keyBoost || input.touchBoost));
      }
    }
  }
  requestAnimationFrame(loop);
}
requestAnimationFrame(loop);
