import { DurableObject } from 'cloudflare:workers';
import { advance, idle, newRound } from './combat.mjs';
import { answer, protocol } from './route.mjs';

const IDLE_TTL = 20 * 60_000;
const RECONNECT_TTL = 45_000;
const randomToken = () => crypto.randomUUID();

export class GameRoom extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec('CREATE TABLE IF NOT EXISTS room (key INTEGER PRIMARY KEY, state TEXT NOT NULL)');
    const row = this.sql.exec('SELECT state FROM room WHERE key = 1').toArray()[0];
    this.state = row ? JSON.parse(row.state) : null;
    this.inputs = [idle(), idle()];
    this.inputAt = [0, 0];
    this.loop = null;
    this.frame = 0;
    this.lastPacket = new WeakMap();
  }

  save() {
    this.sql.exec('INSERT OR REPLACE INTO room VALUES (1, ?)', JSON.stringify(this.state));
  }

  async create() {
    if (this.state) return null;
    const token = randomToken();
    this.state = { tokens: [token, null], pick: null, game: null, ready: [false, false],
      expires: Date.now() + IDLE_TTL, disconnected: null };
    this.save();
    await this.ctx.storage.setAlarm(this.state.expires);
    return token;
  }

  join() {
    if (!this.state || Date.now() >= this.state.expires) return { status: 404, error: 'La sala no existe o caducó.' };
    if (this.state.tokens[1]) return { status: 409, error: 'La sala ya tiene dos jugadores.' };
    const token = randomToken();
    this.state.tokens[1] = token;
    this.save();
    return { status: 200, token };
  }

  connected() {
    return [0, 1].map(seat => this.ctx.getWebSockets(String(seat)).some(ws => ws.readyState === 1));
  }

  async fetch(request) {
    const offered = request.headers.get('Sec-WebSocket-Protocol')?.split(',').map(x => x.trim()) ?? [];
    if (!this.state || Date.now() >= this.state.expires) return answer({ error: 'Sala caducada.' }, 404);
    const seat = this.state.tokens.indexOf(offered[1]);
    if (offered[0] !== protocol || seat < 0) return answer({ error: 'Sesión inválida.' }, 403);
    if (this.state.disconnected && Date.now() >= this.state.disconnected.deadline) this.resolveDisconnect();
    this.inputs[seat] = idle();
    for (const old of this.ctx.getWebSockets(String(seat))) old.close(4001, 'Sesión restaurada en otra pestaña');
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server, [String(seat)]);
    server.serializeAttachment({ seat });
    server.send(JSON.stringify({ type: 'welcome', seat }));
    this.reconcile();
    return new Response(null, { status: 101, webSocket: client, headers: { 'Sec-WebSocket-Protocol': protocol } });
  }

  publish() {
    const { pick, game, ready, disconnected } = this.state;
    const packet = JSON.stringify({ type: 'state', pick, game, ready, connected: this.connected(), disconnected });
    for (const ws of this.ctx.getWebSockets()) if (ws.readyState === 1) ws.send(packet);
  }

  reconcile() {
    const state = this.state;
    const connected = this.connected();
    if (connected.every(Boolean)) {
      state.disconnected = null;
      if (state.pick && (!state.game || (state.game.phase === 'result' && state.ready.every(Boolean)))) {
        state.game = newRound(1, [0, 0], (state.game?.serial ?? 0) + 1, state.pick);
        state.ready = [false, false];
      }
    } else if (state.game && state.game.phase !== 'result' && !state.disconnected) {
      state.disconnected = { deadline: Date.now() + RECONNECT_TTL };
      this.inputs = [idle(), idle()];
    }
    this.save();
    this.ctx.waitUntil(this.ctx.storage.setAlarm(state.disconnected?.deadline ?? state.expires));
    this.publish();
    this.ensureLoop();
  }

  ensureLoop() {
    const game = this.state.game;
    if (!game || game.phase === 'result' || this.state.disconnected) {
      if (this.loop !== null) clearInterval(this.loop);
      this.loop = null;
      return;
    }
    if (this.loop !== null) return;
    this.loop = setInterval(() => {
      if (Date.now() >= this.state.expires) {
        this.expire();
        return;
      }
      const previous = this.state.game.phase;
      const now = Date.now();
      const active = this.inputs.map((input, i) => now - this.inputAt[i] < 800 ? input : idle());
      this.state.game = advance(this.state.game, active, this.state.pick);
      const changed = previous !== this.state.game.phase;
      this.frame++;
      if (changed || this.frame % 30 === 0) this.save();
      if (changed || this.frame % 2 === 0) this.publish();
      if (this.state.game.phase === 'result') this.ensureLoop();
    }, 1000 / 30);
  }

  webSocketMessage(ws, raw) {
    if (!this.state || ws.readyState !== 1 || typeof raw !== 'string' || raw.length > 256) return;
    const seat = ws.deserializeAttachment().seat;
    const now = Date.now();
    const last = this.lastPacket.get(ws) ?? 0;
    let message;
    try { message = JSON.parse(raw); } catch { return; }
    if (message?.type === 'input') {
      if (now - last < 8 || this.state.game?.phase !== 'fight' || this.state.disconnected) return;
      if (![message.x, message.y].every(v => v === -1 || v === 0 || v === 1)) return;
      this.lastPacket.set(ws, now);
      this.inputAt[seat] = now;
      this.inputs[seat] = { x: message.x, y: message.y, fire: message.fire === true, power: message.power === true };
      this.ensureLoop();
    } else if (message?.type === 'pick' && seat === 0 && !this.state.game && !this.state.pick &&
      ['cat', 'monkey'].includes(message.character)) {
      this.state.pick = message.character;
      this.reconcile();
    } else if (message?.type === 'rematch' && this.state.game?.phase === 'result' && !this.state.ready[seat]) {
      this.state.ready[seat] = true;
      this.inputs = [idle(), idle()];
      this.reconcile();
    }
  }

  webSocketClose(ws, code) {
    if (ws.readyState !== 3) ws.close(code === 1006 || code === 1005 ? 1000 : code);
    if (!this.state) return;
    const seat = ws.deserializeAttachment().seat;
    if (!this.connected()[seat]) {
      this.inputs[seat] = idle();
      this.reconcile();
    }
  }

  webSocketError(ws) {
    ws.close(1011, 'Conexión interrumpida');
    this.webSocketClose(ws, 1011);
  }

  resolveDisconnect() {
    const connected = this.connected();
    const game = this.state.game;
    if (game && game.phase !== 'result') {
      game.phase = 'result';
      game.winner = connected[0] === connected[1] ? null : Number(connected[1]);
      game.forfeit = true;
    }
    this.state.disconnected = null;
    this.reconcile();
  }

  expire() {
    for (const ws of this.ctx.getWebSockets()) ws.close(4004, 'Sala caducada');
    if (this.loop !== null) clearInterval(this.loop);
    this.loop = null;
    this.state = null;
    this.sql.exec('DELETE FROM room');
  }

  async alarm() {
    if (!this.state) return;
    if (Date.now() >= this.state.expires) this.expire();
    else if (this.state.disconnected && Date.now() >= this.state.disconnected.deadline) this.resolveDisconnect();
    else await this.ctx.storage.setAlarm(this.state.disconnected?.deadline ?? this.state.expires);
  }
}

// Production clients reach the room through the binding in Pages.
export default { fetch: () => new Response(null, { status: 404 }) };
