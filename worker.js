/*
 * SNAKEVERSE on Cloudflare.
 * The Worker routes players; each arena is one Durable Object that runs the game.
 */
import { Room, cleanName, uniqueName, START_MASS, SKIN_COUNT } from './room.js';

const TICK_RATE = 30;
const STEP_MS = 1000 / TICK_RATE;

function config(env) {
  const num = (key, fallback, min, max) => {
    const n = Number(env[key]);
    return env[key] !== undefined && Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fallback;
  };
  return {
    TICK_RATE,
    SNAPSHOT_EVERY: 2,
    WORLD_RADIUS: num('WORLD_RADIUS', 6000, 1500, 8000),
    VIEW: 1700,
    MAX_PLAYERS_PER_ROOM: num('MAX_PLAYERS_PER_ROOM', 30, 2, 80),
    MAX_ROOMS: num('MAX_ROOMS', 2, 1, 20),
    BOTS: num('BOTS', 10, 0, 40),
    FOOD: num('FOOD', 3500, 200, 6000),
    SPAWN_SHIELD: 3,
    RECONNECT_GRACE: 10,
  };
}

const arenaStub = (env, n) => env.ARENA.get(env.ARENA.idFromName(`arena-${n}`), {
  locationHint: env.LOCATION_HINT || 'apac', // used when an arena is first created
});

/* ---------------- router ---------------- */
let statsCache = { time: 0, online: 0 };

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const cfg = config(env);

    if (url.pathname === '/stats' || url.pathname === '/health') {
      if (Date.now() - statsCache.time > 10000) {
        const counts = await Promise.all(Array.from({ length: cfg.MAX_ROOMS }, async (_, i) => {
          const res = await arenaStub(env, i + 1).fetch('https://arena/stats');
          return (await res.json()).online;
        }));
        statsCache = { time: Date.now(), online: counts.reduce((a, b) => a + b, 0) };
      }
      return Response.json({ ok: true, online: statsCache.online }, { headers: { 'Cache-Control': 'no-store' } });
    }

    if (url.pathname !== '/ws') return new Response('Not found', { status: 404 });
    if (request.headers.get('Upgrade') !== 'websocket') return new Response('Expected WebSocket', { status: 426 });

    // other websites may not connect unless listed in ALLOWED_ORIGINS
    const origin = request.headers.get('Origin');
    if (origin) {
      let same = false;
      try { same = new URL(origin).host === url.host; } catch (_) { /* malformed */ }
      const allowed = String(env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim());
      if (!same && !allowed.includes(origin)) return new Response('Forbidden', { status: 403 });
    }

    const forward = (n, auto) => arenaStub(env, n)
      .fetch(new Request(`https://arena/ws?room=${n}${auto ? '&auto=1' : ''}`, request));

    const wanted = Number(url.searchParams.get('room'));
    if (Number.isInteger(wanted) && wanted >= 1 && wanted <= cfg.MAX_ROOMS) return forward(wanted, false);

    // matchmaking: first arena with a free place
    for (let n = 1; n <= cfg.MAX_ROOMS; n++) {
      const res = await forward(n, true);
      if (res.status === 101) return res;
    }
    const [client, server] = Object.values(new WebSocketPair());
    server.accept();
    server.close(4001, 'full');
    return new Response(null, { status: 101, webSocket: client });
  },
};

/* ---------------- one connected browser ---------------- */
const encoder = new TextEncoder();

class Conn {
  constructor(ws) {
    this.ws = ws;
    this.player = null;
    this.opened = this.lastSeen = Date.now();
    this.tokens = 60;
    this.lastJoin = 0;
  }
  raw(data) {
    try { this.ws.send(data); } catch (_) { /* socket already closing */ }
  }
  send(e, d, i) { this.raw(JSON.stringify({ e, d, i })); }

  /* one binary frame: [json length][json][padding][snake bodies] */
  snapshot(header, bodies) {
    const json = encoder.encode(JSON.stringify(header));
    let at = 4 + json.length + (json.length % 2);
    const out = new Uint8Array(at + bodies.reduce((n, b) => n + b.byteLength, 0));
    new DataView(out.buffer).setUint32(0, json.length, true);
    out.set(json, 4);
    for (const b of bodies) {
      out.set(new Uint8Array(b.buffer, b.byteOffset, b.byteLength), at);
      at += b.byteLength;
    }
    this.raw(out);
  }
  close(code, reason) {
    try { this.ws.close(code, reason); } catch (_) { /* already closed */ }
  }
}

const newToken = () => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(18))));

/* ---------------- arena ---------------- */
export class Arena {
  constructor(state, env) {
    this.cfg = config(env);
    this.number = 1;
    this.room = null;
    this.conns = new Set();
    this.sessions = new Map(); // token -> player
    this.timer = null;
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === '/stats') {
      let online = 0;
      for (const p of this.sessions.values()) if (p.socket) online++;
      return Response.json({ online });
    }
    const max = this.cfg.MAX_PLAYERS_PER_ROOM;
    if ((url.searchParams.has('auto') && this.sessions.size >= max) || this.conns.size >= max + 10) {
      return new Response('Arena full', { status: 503 });
    }
    this.number = Number(url.searchParams.get('room')) || 1;

    const [client, server] = Object.values(new WebSocketPair());
    server.accept();
    const conn = new Conn(server);
    this.conns.add(conn);
    server.addEventListener('message', (event) => {
      try { this.message(conn, event.data); } catch (err) { console.error('Message error', err); }
    });
    server.addEventListener('close', () => { conn.close(1000); this.drop(conn); });
    server.addEventListener('error', () => this.drop(conn));
    this.start();
    return new Response(null, { status: 101, webSocket: client });
  }

  message(conn, data) {
    // token bucket: 30 messages per second with a burst of 60
    const now = Date.now();
    conn.tokens = Math.min(60, conn.tokens + (now - conn.lastSeen) * 0.03);
    conn.lastSeen = now;
    if (--conn.tokens < -100) { conn.close(1008, 'flooding'); this.drop(conn); return; }
    if (conn.tokens < 0 || typeof data !== 'string' || data.length > 512) return;

    let msg;
    try { msg = JSON.parse(data); } catch (_) { return; }
    if (!msg || typeof msg !== 'object') return;
    const { e, d, i } = msg;

    if (e === 'input') {
      const p = conn.player;
      if (!p || !p.snake || !Array.isArray(d)) return;
      const [angle, boost] = d;
      if (typeof angle === 'number' && Number.isFinite(angle)) p.snake.target = Math.atan2(Math.sin(angle), Math.cos(angle));
      p.snake.wantBoost = boost === 1;
    } else if (e === 'ping') {
      conn.send('ack', null, i);
    } else if (e === 'join' && d && typeof d === 'object') {
      this.join(conn, d, (res) => conn.send('ack', res, i));
    } else if (e === 'leave' && conn.player) {
      this.removePlayer(conn.player);
    }
  }

  join(conn, data, ack) {
    let player = typeof data.token === 'string' ? this.sessions.get(data.token) : null;

    const attach = () => {
      if (conn.player && conn.player !== player) this.removePlayer(conn.player);
      if (player.socket && player.socket !== conn) {
        const old = player.socket;
        old.player = null;
        old.close(4000, 'replaced');
        this.conns.delete(old);
      }
      player.socket = conn;
      player.knownFood = new Map();
      player.knownSnakes = new Set();
      conn.player = player;
    };
    const reply = (resumed) => ack({
      ok: true, resumed, token: player.token, id: player.snake.id,
      name: player.snake.name, room: this.number,
      world: this.cfg.WORLD_RADIUS, view: this.cfg.VIEW,
    });

    if (data.resume) {
      if (!player) return ack({ ok: false, expired: true, error: 'Your session expired.' });
      attach();
      if (!player.snake) return ack({ ok: false, dead: player.lastResult || null });
      return reply(true);
    }

    const now = Date.now();
    if (now - conn.lastJoin < 800) return ack({ ok: false, error: 'Please wait a second and try again.' });
    conn.lastJoin = now;

    player = player || conn.player;
    if (!player) {
      if (this.sessions.size >= this.cfg.MAX_PLAYERS_PER_ROOM) {
        return ack({ ok: false, full: true, error: 'This arena is full.' });
      }
      if (!this.room) this.room = new Room(this.cfg, this.number, (p) => this.removePlayer(p));
      player = { token: newToken(), room: this.room, snake: null, cx: 0, cy: 0, lostAt: 0, deadSince: 0 };
      this.room.players.add(player);
      this.sessions.set(player.token, player);
    }
    attach();
    if (!player.snake) {
      const skin = Number.isInteger(data.skin) && data.skin >= 0 && data.skin < SKIN_COUNT ? data.skin : 0;
      const name = uniqueName(this.room, cleanName(data.name), null);
      player.snake = this.room.spawnSnake(name, skin, START_MASS, false);
    }
    reply(false);
  }

  removePlayer(p) {
    const snake = p.snake;
    p.snake = null; // detach first so a leaving player gets no death screen
    if (snake) this.room.kill(snake, null);
    this.room.players.delete(p);
    this.sessions.delete(p.token);
    if (p.socket) p.socket.player = null;
  }

  drop(conn) {
    if (!this.conns.delete(conn)) return;
    const p = conn.player;
    if (p && p.socket === conn) {
      p.socket = null;
      p.lostAt = Date.now();
      if (p.snake) p.snake.wantBoost = false;
    }
  }

  /* fixed-step game loop; it only runs while someone is connected */
  start() {
    if (this.timer) return;
    let previous = Date.now(), backlog = 0, lastCheck = previous;
    this.timer = setInterval(() => {
      const now = Date.now();
      backlog = Math.min(backlog + now - previous, STEP_MS * 5);
      previous = now;
      while (backlog >= STEP_MS) {
        backlog -= STEP_MS;
        if (this.sessions.size) {
          try { this.room.step(1 / TICK_RATE); } catch (err) { console.error('Room error', err); }
        }
      }
      if (now - lastCheck >= 1000) { lastCheck = now; this.housekeeping(now); }
    }, 16);
  }

  housekeeping(now) {
    for (const c of this.conns) {
      const p = c.player;
      const silent = now - c.lastSeen > 70000;                    // dead connection
      const neverJoined = !p && now - c.opened > 20000;
      const idle = p && !p.snake && now - p.deadSince > 180000;   // left on the death screen
      if (silent || neverJoined || idle) {
        if (idle) this.removePlayer(p);
        c.close(4002, 'idle');
        this.drop(c);
      }
    }
    // frozen sessions still expire, and an empty arena stops using resources
    for (const p of this.sessions.values()) {
      if (!p.socket && now - p.lostAt > this.cfg.RECONNECT_GRACE * 1000) this.removePlayer(p);
    }
    if (!this.conns.size && !this.sessions.size) {
      clearInterval(this.timer);
      this.timer = null;
      this.room = null;
    }
  }
}
