'use strict';
/*
 * Networking: connection, joining, reconnection, snapshot buffering
 * and interpolation. No game rules live here - the server decides everything.
 * The server is the same website, so there is no address to configure.
 */

const INTERP_DELAY = 120; // ms rendered behind the server, to hide network jitter
const RECONNECT_FOR = 20000;
const decoder = new TextDecoder();

class Net {
  constructor(handlers) {
    this.on = handlers;
    this.ws = null;
    this.token = null;
    this.room = 0;
    this.playing = false;
    this.epoch = 0;          // changes on leave, to cancel pending reconnects
    this.pending = new Map(); // request id -> resolver
    this.nextId = 1;
    this.lastMessage = 0;
    this.world = 6000;
    this.view = 1700;
    this.ping = 0;
    this.reset();
    setInterval(() => this.measurePing(), 5000);
    setInterval(() => this.watchdog(), 2000);
  }

  /* checks the server and the online count while the menu is on screen */
  start(inMenu) {
    let first = true;
    const poll = async () => {
      let delay = 15000;
      if (first || (!document.hidden && inMenu())) {
        try {
          const res = await fetch('/stats', { cache: 'no-store' });
          const data = await res.json();
          if (!data.ok) throw new Error('unhealthy');
          first = false;
          this.on.online(data.online);
          if (inMenu()) this.on.status(true);
        } catch (_) {
          delay = 4000;
          if (inMenu()) this.on.status(false, 'Cannot reach the server. Retrying…');
        }
      }
      setTimeout(poll, delay);
    };
    poll();
  }

  reset() {
    this.queue = [];
    this.food = new Map();
    this.meta = new Map();
    this.offset = null;
    this.lastInput = { time: 0, angle: 99, boost: false };
  }

  /* ---------- connection ---------- */
  open(room) {
    this.close();
    return new Promise((resolve, reject) => {
      const scheme = location.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = new WebSocket(`${scheme}//${location.host}/ws${room ? `?room=${room}` : ''}`);
      ws.binaryType = 'arraybuffer';
      this.ws = ws;
      const timer = setTimeout(() => fail(), 8000);
      const fail = () => {
        clearTimeout(timer);
        if (this.ws === ws) this.close();
        reject(new Error('connect failed'));
      };
      ws.onopen = () => { clearTimeout(timer); this.lastMessage = Date.now(); resolve(); };
      ws.onerror = () => { if (ws.readyState !== WebSocket.OPEN) fail(); };
      ws.onclose = (e) => {
        clearTimeout(timer);
        reject(new Error('closed')); // no effect if already open
        if (this.ws !== ws) return;
        this.ws = null;
        this.flush(e.code === 4001 ? 'All arenas are full. Try again in a minute.' : 'Connection lost. Try again.');
        if (this.playing) this.reconnect();
      };
      ws.onmessage = (e) => { if (this.ws === ws) this.message(e.data); };
    });
  }

  close() {
    const ws = this.ws;
    if (!ws) return;
    this.ws = null;
    ws.close(1000);
    this.flush('Connection closed.');
  }

  flush(error) {
    for (const done of this.pending.values()) done({ ok: false, lost: true, error });
    this.pending.clear();
  }

  send(e, d, i) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ e, d, i }));
  }

  request(e, d) {
    return new Promise((resolve) => {
      const i = this.nextId++;
      const timer = setTimeout(() => done({ ok: false, lost: true, error: 'The server did not respond. Try again.' }), 8000);
      const done = (res) => { clearTimeout(timer); this.pending.delete(i); resolve(res); };
      this.pending.set(i, done);
      this.send(e, d, i);
    });
  }

  message(data) {
    this.lastMessage = Date.now();
    if (typeof data !== 'string') {
      // binary snapshot: [json length][json][padding][snake bodies]
      const length = new DataView(data).getUint32(0, true);
      const snap = JSON.parse(decoder.decode(new Uint8Array(data, 4, length)));
      snap.b = data.slice(4 + length + (length % 2));
      this.receive(snap);
      return;
    }
    const { e, d, i } = JSON.parse(data);
    if (e === 'ack') {
      const done = this.pending.get(i);
      if (!done) return;
      // apply a successful join immediately, before the first snapshot arrives
      if (d && d.ok) this.accept(d);
      done(d || { ok: true });
    } else if (e === 'lb') this.on.board(d);
    else if (e === 'kill') this.on.kill(d);
    else if (e === 'dead') { this.playing = false; this.on.dead(d); }
  }

  /* ---------- actions ---------- */
  async join(name, skin) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        if (!this.ws || this.ws.readyState !== WebSocket.OPEN) await this.open(this.token ? this.room : 0);
      } catch (_) {
        if (this.token && attempt === 0) { this.token = null; continue; }
        return { ok: false, error: 'Cannot reach the server. Try again.' };
      }
      const res = await this.request('join', { name, skin, token: this.token });
      if (res.ok) { this.measurePing(); return res; }
      if ((res.full || res.lost) && attempt === 0) { this.token = null; this.close(); continue; }
      return res;
    }
    return { ok: false, error: 'Could not join. Try again.' };
  }

  accept(res) {
    this.reset();
    this.token = res.token;
    this.room = res.room;
    this.world = res.world;
    this.view = res.view;
    this.playing = true;
  }

  async reconnect() {
    if (this.reconnecting) return;
    this.reconnecting = true;
    const epoch = this.epoch, started = Date.now();
    this.on.status(false, 'Disconnected. Reconnecting…');
    while (this.playing && epoch === this.epoch) {
      try {
        await this.open(this.room);
        const res = await this.request('join', { resume: true, token: this.token });
        if (epoch !== this.epoch) break;
        if (res.lost) throw new Error('lost');
        this.on.status(true);
        if (res.ok) this.on.resumed(res);
        else {
          this.playing = false;
          if (res.dead) this.on.dead(res.dead);
          else { this.token = null; this.on.expired(); }
        }
        break;
      } catch (_) {
        if (epoch !== this.epoch) break;
        if (Date.now() - started > RECONNECT_FOR) {
          this.playing = false;
          this.token = null;
          this.on.status(true);
          this.on.expired();
          break;
        }
        await new Promise((r) => setTimeout(r, 1500));
      }
    }
    this.reconnecting = false;
  }

  /* mobile networks can die silently: reconnect if snapshots stop */
  watchdog() {
    if (this.playing && !this.reconnecting && (!this.ws || Date.now() - this.lastMessage > 6000)) {
      this.close();
      this.reconnect();
    }
  }

  leave() {
    this.epoch++;
    this.send('leave');
    this.playing = false;
    this.token = null;
    this.close();
    this.reset();
  }

  sendInput(angle, boost) {
    if (!this.playing) return;
    const now = performance.now();
    const last = this.lastInput;
    // at most 10 steering messages a second keeps Cloudflare usage low
    if (boost === last.boost && (now - last.time < 100 || Math.abs(angle - last.angle) < 0.02)) return;
    this.lastInput = { time: now, angle, boost };
    this.send('input', [Math.round(angle * 1000) / 1000, boost ? 1 : 0]);
  }

  async measurePing() {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    const start = performance.now();
    const res = await this.request('ping');
    if (!res.lost) this.ping = Math.round(performance.now() - start);
  }

  /* ---------- world state ---------- */
  receive(raw) {
    for (const [id, name, skin, bot] of raw.n) this.meta.set(id, { name, skin, bot: !!bot });

    const snakes = new Map();
    const ints = new Int16Array(raw.b);
    let at = 0;
    for (const [id, flags, r, angle, count] of raw.s) {
      const pts = new Float32Array(count * 2);
      for (let i = 0; i < pts.length; i++) pts[i] = ints[at++] / 4;
      snakes.set(id, { id, boost: !!(flags & 1), shield: !!(flags & 2), r: r / 10, angle: angle / 1000, pts });
    }

    // estimate the difference between the server clock and ours
    const sample = performance.now() - raw.t;
    if (this.offset === null || sample < this.offset) this.offset = sample;
    else this.offset += (sample - this.offset) * 0.02;

    this.queue.push({ t: raw.t, snakes, add: raw.a, remove: raw.r, died: raw.d, me: raw.me, applied: false });
    // a hidden tab stops rendering: keep the food state current anyway
    while (this.queue.length > 40) { this.queue.shift(); this.apply(this.queue[0]); }
  }

  apply(snap) {
    if (snap.applied) return;
    snap.applied = true;
    for (const [id, x, y, v, c] of snap.add) this.food.set(id, { x, y, v, c });
    for (const id of snap.remove) {
      const f = this.food.get(id);
      if (f) { this.food.delete(id); this.on.foodGone(f); }
    }
    for (const id of snap.died) this.on.died(id);
  }

  /* interpolated world state for this frame */
  sample() {
    const q = this.queue;
    if (!q.length) return null;
    const time = performance.now() - this.offset - INTERP_DELAY;
    this.apply(q[0]);
    while (q.length >= 2 && q[1].t <= time) { q.shift(); this.apply(q[0]); }
    const a = q[0], b = q[1] || q[0];
    const f = b.t > a.t ? Math.max(0, Math.min(1, (time - a.t) / (b.t - a.t))) : 0;

    const snakes = [];
    for (const to of b.snakes.values()) {
      const from = a.snakes.get(to.id) || to;
      const pts = new Float32Array(to.pts.length);
      for (let i = 0; i < pts.length; i++) {
        const start = i < from.pts.length ? from.pts[i] : to.pts[i];
        pts[i] = start + (to.pts[i] - start) * f;
      }
      const turn = Math.atan2(Math.sin(to.angle - from.angle), Math.cos(to.angle - from.angle));
      const info = this.meta.get(to.id) || { name: '', skin: 0, bot: false };
      snakes.push({
        id: to.id, pts, r: from.r + (to.r - from.r) * f, angle: from.angle + turn * f, turn,
        boost: to.boost, shield: to.shield, name: info.name, skin: info.skin, bot: info.bot,
      });
    }
    return { snakes, me: a.me };
  }
}
