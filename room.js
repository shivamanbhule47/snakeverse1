/* SNAKEVERSE game rules. Runs inside the server only - browsers cannot change it. */

let CFG; // set by the Room constructor; every room on a server shares one configuration

const SEG = 8;            // spacing of stored body points
const NET_STEP = 24;      // spacing of body points sent to clients
const START_MASS = 20;
const MAX_MASS = 20000;
const SKIN_COUNT = 8;
const FOOD_COLORS = 7;
const GOLD = 7;           // colour index reserved for golden food

const TAU = Math.PI * 2;
const rand = (a, b) => a + Math.random() * (b - a);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const angleDiff = (a, b) => Math.atan2(Math.sin(b - a), Math.cos(b - a));
const radiusOf = (mass) => Math.min(34, 11 + Math.sqrt(mass) * 0.55);
const lengthOf = (mass) => Math.min(4800, 100 + mass * 2.4);

/* ---------------- spatial hash ---------------- */
class Grid {
  constructor(size) { this.size = size; this.cells = new Map(); }
  key(cx, cy) { return (cx + 512) * 4096 + (cy + 512); }
  add(item) {
    const k = this.key(Math.floor(item.x / this.size), Math.floor(item.y / this.size));
    let c = this.cells.get(k);
    if (!c) this.cells.set(k, (c = new Set()));
    c.add(item);
    item.cell = k;
  }
  remove(item) {
    const c = this.cells.get(item.cell);
    if (!c) return;
    c.delete(item);
    if (!c.size) this.cells.delete(item.cell);
  }
  query(x, y, r, fn) {
    const s = this.size;
    const x1 = Math.floor((x + r) / s), y1 = Math.floor((y + r) / s);
    for (let cx = Math.floor((x - r) / s); cx <= x1; cx++) {
      for (let cy = Math.floor((y - r) / s); cy <= y1; cy++) {
        const c = this.cells.get(this.key(cx, cy));
        if (c) for (const item of c) fn(item);
      }
    }
  }
  clear() { this.cells.clear(); }
}

/* ---------------- names ---------------- */
const BANNED = ['fuck', 'shit', 'bitch', 'cunt', 'nigger', 'nigga', 'faggot', 'rape',
  'porn', 'chutiya', 'madarchod', 'bhosdi', 'behenchod', 'randi', 'gandu', 'lund'];

function cleanName(raw) {
  let name = String(raw == null ? '' : raw).slice(0, 64).normalize('NFKC')
    .replace(/[^\p{L}\p{M}\p{N} _.\-]/gu, '')
    .replace(/(\p{M}{3})\p{M}+/gu, '$1')
    .replace(/\s+/g, ' ').trim();
  name = Array.from(name).slice(0, 16).join('').trim();
  const flat = name.toLowerCase().replace(/[^a-z0-9]/g, '')
    .replace(/0/g, 'o').replace(/1/g, 'i').replace(/3/g, 'e').replace(/4/g, 'a').replace(/5/g, 's');
  const words = name.toLowerCase().split(/[ _.\-]+/);
  // short words only match as whole words so names like "Grape" stay valid
  const bad = BANNED.some((w) => (w.length <= 4 ? words.includes(w) || flat === w : flat.includes(w)));
  if (Array.from(name).length < 2 || bad) name = 'Player' + Math.floor(rand(100, 999));
  return name;
}

/* ---------------- entities ---------------- */
let nextSnakeId = 1;
let nextFoodId = 1;

class Snake {
  constructor(name, skin, x, y, angle, mass, bot) {
    this.id = nextSnakeId++;
    this.name = name;
    this.skin = skin;
    this.bot = bot;
    this.x = x; this.y = y;
    this.angle = angle; this.target = angle;
    this.mass = mass;
    this.wantBoost = false; this.boosting = false; this.exhausted = false;
    this.energy = 100;
    this.shield = CFG.SPAWN_SHIELD;
    this.age = 0;
    this.kills = 0;
    this.eaten = 0;
    this.alive = true;
    this.think = 0;
    const n = Math.ceil(lengthOf(mass) / SEG);
    this.pts = [];
    for (let i = 0; i <= n; i++) {
      this.pts.push({ x: x - Math.cos(angle) * SEG * i, y: y - Math.sin(angle) * SEG * i });
    }
  }
  get r() { return radiusOf(this.mass); }

  move(dt) {
    const turn = Math.max(2.6, 5.2 - this.r * 0.075) * dt;
    this.angle += clamp(angleDiff(this.angle, this.target), -turn, turn);
    this.angle = Math.atan2(Math.sin(this.angle), Math.cos(this.angle));

    if (this.energy <= 0) this.exhausted = true;
    if (this.energy >= 15) this.exhausted = false;
    this.boosting = this.wantBoost && !this.exhausted;
    this.energy = clamp(this.energy + (this.boosting ? -32 : 11) * dt, 0, 100);

    const speed = this.boosting ? 340 : 185;
    this.x += Math.cos(this.angle) * speed * dt;
    this.y += Math.sin(this.angle) * speed * dt;

    const head = this.pts[0];
    head.x = this.x; head.y = this.y;
    // lay down evenly spaced points behind the head
    let prev = this.pts[1];
    let d = Math.hypot(this.x - prev.x, this.y - prev.y);
    while (d >= SEG) {
      const p = { x: prev.x + (this.x - prev.x) * SEG / d, y: prev.y + (this.y - prev.y) * SEG / d };
      this.pts.splice(1, 0, p);
      prev = p;
      d -= SEG;
    }
    const max = Math.ceil(lengthOf(this.mass) / SEG) + 2;
    if (this.pts.length > max) this.pts.length = max;
    this.age += dt;
    if (this.shield > 0) this.shield -= dt;
  }

  /* body resampled at fixed distances from the head, so clients can interpolate */
  encode() {
    const pts = this.pts;
    const gap = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
    const total = Math.min(lengthOf(this.mass), gap + SEG * (pts.length - 2));
    const count = Math.max(2, Math.floor(total / NET_STEP) + 1);
    const out = new Int16Array(count * 2);
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (let i = 0; i < count; i++) {
      const s = i * NET_STEP;
      let a, b, f;
      if (s <= gap) { a = pts[0]; b = pts[1]; f = gap ? s / gap : 0; }
      else {
        const t = (s - gap) / SEG;
        const j = Math.min(pts.length - 2, 1 + Math.floor(t));
        a = pts[j]; b = pts[j + 1]; f = clamp(t - (j - 1), 0, 1);
      }
      const x = a.x + (b.x - a.x) * f, y = a.y + (b.y - a.y) * f;
      out[i * 2] = Math.round(clamp(x * 4, -32767, 32767));
      out[i * 2 + 1] = Math.round(clamp(y * 4, -32767, 32767));
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
    }
    return {
      box: [minX, minY, maxX, maxY],
      packet: [
        this.id,
        (this.boosting ? 1 : 0) | (this.shield > 0 ? 2 : 0),
        Math.round(this.r * 10),
        Math.round(this.angle * 1000),
        count,
      ],
      body: out,
    };
  }
}

/* ---------------- room ---------------- */
const BOT_NAMES = ['Nova', 'Viper', 'Kaa', 'Blaze', 'Comet', 'Zigzag', 'Mamba', 'Pixel',
  'Orbit', 'Noodle', 'Titan', 'Echo', 'Fang', 'Nimbus', 'Quasar', 'Ripple', 'Sable', 'Volt'];

function uniqueName(room, name, self) {
  const taken = new Set();
  for (const s of room.snakes.values()) if (s !== self) taken.add(s.name.toLowerCase());
  if (!taken.has(name.toLowerCase())) return name;
  const base = Array.from(name).slice(0, 13).join('');
  let i = 2;
  while (taken.has(`${base} ${i}`.toLowerCase())) i++;
  return `${base} ${i}`;
}

class Room {
  constructor(config, id, onExpire) {
    CFG = config;
    this.id = id;
    this.onExpire = onExpire; // called when a disconnected player runs out of time
    this.players = new Set();
    this.snakes = new Map();
    this.foodGrid = new Grid(200);
    this.bodyGrid = new Grid(100);
    this.foods = new Set();
    this.looseFood = 0;      // food dropped by dead snakes
    this.dead = [];          // ids that died since the last snapshot
    this.botTimer = 0;
    this.tickNo = 0;
    for (let i = 0; i < CFG.FOOD; i++) this.spawnFood();
    for (let i = 0; i < CFG.BOTS; i++) this.spawnBot();
  }

  addFood(x, y, v, c, ttl) {
    const f = { id: nextFoodId++, x: Math.round(x), y: Math.round(y), v, c, ttl: ttl || 0 };
    this.foods.add(f);
    this.foodGrid.add(f);
    if (f.ttl) this.looseFood++;
  }
  removeFood(f) {
    if (!this.foods.delete(f)) return;
    this.foodGrid.remove(f);
    if (f.ttl) this.looseFood--;
  }
  spawnFood() {
    const a = rand(0, TAU), d = Math.sqrt(Math.random()) * (CFG.WORLD_RADIUS - 60);
    const gold = Math.random() < 0.006;
    this.addFood(Math.cos(a) * d, Math.sin(a) * d,
      gold ? 12 : (Math.random() < 0.12 ? 3 : 1),
      gold ? GOLD : Math.floor(rand(0, FOOD_COLORS)));
  }

  spawnPoint() {
    let best = null, bestScore = -1;
    for (let i = 0; i < 20; i++) {
      const a = rand(0, TAU), d = Math.sqrt(Math.random()) * CFG.WORLD_RADIUS * 0.75;
      const x = Math.cos(a) * d, y = Math.sin(a) * d;
      let near = 700;
      for (const s of this.snakes.values()) {
        for (let j = 0; j < s.pts.length; j += 5) {
          near = Math.min(near, Math.hypot(s.pts[j].x - x, s.pts[j].y - y));
        }
      }
      if (near > bestScore) { bestScore = near; best = { x, y }; }
      if (near >= 600) break;
    }
    // face the centre so nobody spawns heading into the wall
    best.angle = Math.atan2(-best.y, -best.x) + rand(-0.6, 0.6);
    return best;
  }

  spawnSnake(name, skin, mass, bot) {
    const p = this.spawnPoint();
    const s = new Snake(name, skin, p.x, p.y, p.angle, mass, bot);
    this.snakes.set(s.id, s);
    return s;
  }
  spawnBot() {
    const name = BOT_NAMES[Math.floor(rand(0, BOT_NAMES.length))];
    const mass = START_MASS + Math.pow(Math.random(), 3) * 220;
    this.spawnSnake(uniqueName(this, name, null), Math.floor(rand(0, SKIN_COUNT)), mass, true);
  }

  botThink(s) {
    const R = CFG.WORLD_RADIUS;
    const danger = (angle) => {
      let hit = 0;
      for (const dist of [60, 130, 220]) {
        const x = s.x + Math.cos(angle) * dist, y = s.y + Math.sin(angle) * dist;
        if (Math.hypot(x, y) > R - 80) return 10;
        this.bodyGrid.query(x, y, 60, (b) => {
          if (b.s !== s && Math.hypot(b.x - x, b.y - y) < b.s.r + s.r + 14) hit = Math.max(hit, 300 / dist);
        });
      }
      return hit;
    };
    let goal = null, goalScore = 0;
    this.foodGrid.query(s.x, s.y, 350, (f) => {
      const d = Math.hypot(f.x - s.x, f.y - s.y);
      const turn = Math.abs(angleDiff(s.angle, Math.atan2(f.y - s.y, f.x - s.x)));
      const score = f.v / (60 + d + turn * 120);
      if (score > goalScore) { goalScore = score; goal = f; }
    });
    let want = goal ? Math.atan2(goal.y - s.y, goal.x - s.x) : s.target + rand(-0.4, 0.4);
    if (Math.hypot(s.x, s.y) > R - 500) want = Math.atan2(-s.y, -s.x);
    if (danger(want) > 0) {
      let best = want, bestCost = Infinity;
      for (const off of [0, 0.6, -0.6, 1.2, -1.2, 2, -2, 2.8]) {
        const a = s.angle + off, cost = danger(a) + Math.abs(off) * 0.05;
        if (cost < bestCost) { bestCost = cost; best = a; }
      }
      want = best;
    }
    s.target = want;
    s.wantBoost = s.energy > 70 && Math.random() < 0.04;
  }

  kill(s, killer) {
    if (!s.alive) return;
    s.alive = false;
    this.snakes.delete(s.id);
    this.dead.push(s.id);
    // turn the body into food
    const drops = Math.min(Math.floor(s.pts.length / 3) + 1, 120, Math.ceil(s.mass / 2));
    const value = Math.max(1, Math.round((s.mass * 0.7) / drops));
    for (let i = 0; i < drops; i++) {
      const p = s.pts[Math.floor((i / drops) * s.pts.length)];
      if (this.looseFood > 2500) break;
      this.addFood(p.x + rand(-14, 14), p.y + rand(-14, 14), value, s.skin % FOOD_COLORS, rand(40, 60));
    }
    if (killer && killer.alive) {
      killer.kills++;
      const kp = [...this.players].find((p) => p.snake === killer);
      if (kp && kp.socket) kp.socket.send('kill', { name: s.name, bot: s.bot });
    }
    const player = [...this.players].find((p) => p.snake === s);
    if (player) {
      player.snake = null;
      player.lastResult = {
        score: Math.floor(s.mass),
        length: Math.round(lengthOf(s.mass) / 10),
        kills: s.kills,
        food: s.eaten,
        time: Math.round(s.age),
        killer: killer ? killer.name : null,
      };
      if (player.socket) player.socket.send('dead', player.lastResult);
      player.deadSince = Date.now();
    }
  }

  step(dt) {
    this.tickNo++;
    for (const s of this.snakes.values()) {
      if (s.bot && --s.think <= 0) { this.botThink(s); s.think = 4; }
      s.move(dt);
    }

    this.bodyGrid.clear();
    for (const s of this.snakes.values()) {
      for (let i = 0; i < s.pts.length; i++) this.bodyGrid.add({ s, i, x: s.pts[i].x, y: s.pts[i].y });
    }

    // decide every death first, then apply, so update order gives no advantage
    const deaths = new Map();
    for (const s of this.snakes.values()) {
      if (Math.hypot(s.x, s.y) > CFG.WORLD_RADIUS - s.r * 0.5) { deaths.set(s, null); continue; }
      if (s.shield > 0) continue;
      let killer = null;
      this.bodyGrid.query(s.x, s.y, s.r + 36, (b) => {
        const o = b.s;
        if (killer || o === s || o.shield > 0) return;
        if (Math.hypot(b.x - s.x, b.y - s.y) < s.r * 0.7 + o.r * 0.8) {
          // head-to-head: the smaller snake loses
          if (b.i < 3 && s.mass > o.mass) return;
          killer = o;
        }
      });
      if (killer) deaths.set(s, killer);
    }
    for (const [s, killer] of deaths) this.kill(s, killer);

    for (const s of this.snakes.values()) {
      const reach = s.r + 20;
      const eaten = [];
      this.foodGrid.query(s.x, s.y, reach, (f) => {
        if (Math.hypot(f.x - s.x, f.y - s.y) < reach) eaten.push(f);
      });
      for (const f of eaten) {
        this.removeFood(f);
        s.mass = Math.min(MAX_MASS, s.mass + f.v);
        s.energy = Math.min(100, s.energy + f.v * 1.5);
        s.eaten++;
      }
    }

    if (this.tickNo % CFG.TICK_RATE === 0) {
      for (const f of this.foods) {
        if (f.ttl && (f.ttl -= 1) <= 0) this.removeFood(f);
      }
    }
    for (let i = 0; i < 12 && this.foods.size - this.looseFood < CFG.FOOD; i++) this.spawnFood();

    // keep the arena populated: bots make way for humans
    let bots = 0;
    for (const s of this.snakes.values()) if (s.bot) bots++;
    const wanted = Math.max(0, CFG.BOTS - this.players.size);
    this.botTimer -= dt;
    if (bots < wanted && this.botTimer <= 0) { this.spawnBot(); this.botTimer = 1.5; }
    if (bots > wanted && this.botTimer <= 0) {
      const extra = [...this.snakes.values()].filter((s) => s.bot).sort((a, b) => a.mass - b.mass)[0];
      if (extra) this.kill(extra, null);
      this.botTimer = 1.5;
    }

    // drop players whose reconnect window has expired
    const now = Date.now();
    for (const p of this.players) {
      if (!p.socket && now - p.lostAt > CFG.RECONNECT_GRACE * 1000) this.onExpire(p);
    }

    if (this.tickNo % CFG.SNAPSHOT_EVERY === 0) this.broadcastSnapshot();
    if (this.tickNo % CFG.TICK_RATE === 0) this.broadcastBoard();
  }

  broadcastSnapshot() {
    const encoded = new Map();
    for (const s of this.snakes.values()) encoded.set(s, s.encode());
    const t = Math.round(performance.now());
    const V = CFG.VIEW;

    for (const p of this.players) {
      const socket = p.socket;
      if (!socket) continue;
      if (p.snake) { p.cx = p.snake.x; p.cy = p.snake.y; }

      const snakes = [], bodies = [], meta = [];
      for (const [s, e] of encoded) {
        const b = e.box;
        if (b[2] < p.cx - V || b[0] > p.cx + V || b[3] < p.cy - V || b[1] > p.cy + V) continue;
        snakes.push(e.packet);
        bodies.push(e.body);
        if (!p.knownSnakes.has(s.id)) {
          p.knownSnakes.add(s.id);
          meta.push([s.id, s.name, s.skin, s.bot ? 1 : 0]);
        }
      }

      const visible = new Map(), add = [], remove = [];
      this.foodGrid.query(p.cx, p.cy, V, (f) => {
        visible.set(f.id, f);
        if (!p.knownFood.has(f.id)) add.push([f.id, f.x, f.y, f.v, f.c]);
      });
      for (const id of p.knownFood.keys()) if (!visible.has(id)) remove.push(id);
      p.knownFood = visible;

      const s = p.snake;
      socket.snapshot({
        t,
        s: snakes,
        n: meta,
        a: add,
        r: remove,
        d: this.dead,
        me: s ? [s.id, Math.floor(s.mass), Math.round(s.energy), Math.round(lengthOf(s.mass) / 10), s.kills] : null,
      }, bodies);
    }
    this.dead = [];
  }

  broadcastBoard() {
    const ranked = [...this.snakes.values()].sort((a, b) => b.mass - a.mass);
    const top = ranked.slice(0, 10).map((s) => [s.id, s.name, Math.floor(s.mass), s.bot ? 1 : 0]);
    const dots = ranked.map((s) => [s.id, Math.round(s.x), Math.round(s.y)]);
    let online = 0;
    for (const p of this.players) if (p.socket) online++;
    for (const p of this.players) {
      if (!p.socket) continue;
      p.socket.send('lb', {
        top,
        dots,
        online,
        rank: p.snake ? ranked.indexOf(p.snake) + 1 : 0,
        total: ranked.length,
        room: this.id,
      });
    }
  }
}

export { Room, cleanName, uniqueName, START_MASS, SKIN_COUNT };
