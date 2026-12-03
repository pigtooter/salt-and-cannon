// Peer-to-peer session using PeerJS (WebRTC data channels).
// PeerJS's free public broker handles signaling only; game traffic goes
// directly between browsers. Players behind strict NATs may need a TURN
// server later (see docs/MULTIPLAYER.md).

import Peer from 'peerjs';
import { MSG, PROTOCOL_VERSION, MAX_CAPTAINS, makeRoomCode, peerIdForRoom } from './protocol.js';

const SILENT_MS = 8000;

class Emitter {
  constructor() { this._h = {}; }
  on(type, fn) { (this._h[type] ||= []).push(fn); return () => this.off(type, fn); }
  off(type, fn) { this._h[type] = (this._h[type] || []).filter(f => f !== fn); }
  emit(type, ...args) { for (const fn of this._h[type] || []) fn(...args); }
}

export class NetSession extends Emitter {
  constructor({ peerOptions } = {}) {
    super();
    this.peerOptions = peerOptions || {};
    this.peer = null;
    this.isHost = false;
    this.roomCode = null;
    this.myId = null;
    this.conns = new Map();   // host: captainId -> DataConnection; client: 'host' -> conn
    this.roster = [];         // [{id, name, colors}]
    this.rtt = 0;
    this._nextId = 1;
    this._pingTimer = null;
    this._heard = new Map(); // id -> last time any message arrived
  }

  get online() { return !!this.peer && !this.peer.destroyed; }

  /** Host a new sea. Resolves with the room code to share. */
  host({ name, colors } = {}) {
    return new Promise((resolve, reject) => {
      const tryOpen = (attempt) => {
        const code = makeRoomCode();
        const peer = new Peer(peerIdForRoom(code), this.peerOptions);
        peer.on('open', () => {
          this.peer = peer; this.isHost = true; this.roomCode = code; this.myId = 0;
          this.roster = [{ id: 0, name: name || 'Captain', colors: colors || null }];
          peer.on('connection', c => this._acceptClient(c));
          this._startPings();
          resolve(code);
        });
        peer.on('error', err => {
          if (err.type === 'unavailable-id' && attempt < 5) { peer.destroy(); tryOpen(attempt + 1); }
          else if (!this.peer) reject(err);
          else this.emit('error', err);
        });
      };
      tryOpen(0);
    });
  }

  /** Join a friend's sea by room code. Resolves with the WELCOME payload. */
  join(code, { name, colors } = {}) {
    return new Promise((resolve, reject) => {
      const peer = new Peer(undefined, this.peerOptions);
      peer.on('error', err => { if (!this.isConnected) reject(err); else this.emit('error', err); });
      peer.on('open', () => {
        this.peer = peer; this.isHost = false; this.roomCode = code.toUpperCase();
        const conn = peer.connect(peerIdForRoom(this.roomCode), { reliable: true, serialization: 'json' });
        conn.on('open', () => conn.send({ type: MSG.HELLO, v: PROTOCOL_VERSION, name, colors }));
        conn.on('data', msg => {
          if (msg.type === MSG.WELCOME) {
            this.isConnected = true; this.myId = msg.id; this.roster = msg.roster;
            this.conns.set('host', conn); this._startPings();
            resolve(msg);
          } else if (msg.type === MSG.REJECT) {
            reject(new Error(msg.reason)); this.leave(); return;
          }
          this._handle('host', msg);
        });
        conn.on('close', () => { this.emit('disconnected', 'host'); this.leave(); });
      });
    });
  }

  leave() {
    clearInterval(this._pingTimer);
    for (const c of this.conns.values()) try { c.close(); } catch (e) {}
    this.conns.clear(); this._heard.clear();
    if (this.peer) try { this.peer.destroy(); } catch (e) {}
    this.peer = null; this.isHost = false; this.isConnected = false; this.roster = [];
  }

  /** Host: send to every client (optionally except one). Client: send to host. */
  send(msg, exceptId) {
    for (const [id, c] of this.conns) if (id !== exceptId && c.open) c.send(msg);
  }
  sendTo(id, msg) { const c = this.conns.get(id); if (c && c.open) c.send(msg); }

  // ---- internals ----
  _acceptClient(conn) {
    conn.on('data', msg => {
      if (msg.type === MSG.HELLO) {
        if (msg.v !== PROTOCOL_VERSION) return conn.send({ type: MSG.REJECT, reason: 'Different game version. Reload the page.' });
        if (this.roster.length >= MAX_CAPTAINS) return conn.send({ type: MSG.REJECT, reason: 'This sea is full.' });
        const id = this._nextId++;
        conn._captainId = id;
        this.conns.set(id, conn);
        this.roster.push({ id, name: (msg.name || 'Captain').slice(0, 24), colors: msg.colors || null });
        this.emit('join', id, msg);       // game fills in world state via welcome()
        this.send({ type: MSG.ROSTER, captains: this.roster });
        return;
      }
      if (conn._captainId != null) this._handle(conn._captainId, msg);
    });
    conn.on('close', () => this._dropClient(conn._captainId));
  }

  _dropClient(id) {
    const conn = this.conns.get(id);
    if (!conn) return;
    this.conns.delete(id); this._heard.delete(id);
    try { conn.close(); } catch (e) {}
    this.roster = this.roster.filter(r => r.id !== id);
    this.emit('leave', id);
    this.send({ type: MSG.ROSTER, captains: this.roster });
  }

  /** Host: complete a join with the current world state. */
  welcome(id, world) {
    this.sendTo(id, { type: MSG.WELCOME, v: PROTOCOL_VERSION, id, roster: this.roster, hostTime: performance.now(), ...world });
  }

  _handle(from, msg) {
    this._heard.set(from, performance.now());
    if (msg.type === MSG.PING) return this.sendTo(from, { type: MSG.PONG, t: msg.t });
    if (msg.type === MSG.PONG) { const r = performance.now() - msg.t; this.rtt = this.rtt ? this.rtt * 0.8 + r * 0.2 : r; return; }
    if (msg.type === MSG.ROSTER) { this.roster = msg.captains; this.emit('roster', this.roster); return; }
    this.emit('message', from, msg);
    this.emit(msg.type, from, msg);
  }

  _startPings() {
    clearInterval(this._pingTimer);
    this._pingTimer = setInterval(() => {
      this.send({ type: MSG.PING, t: performance.now() });
      // A phone that locks its screen or loses signal often never sends a clean close.
      const now = performance.now();
      for (const id of [...this.conns.keys()]) {
        const heard = this._heard.get(id) ?? now;
        if (!this._heard.has(id)) this._heard.set(id, now);
        if (now - heard > SILENT_MS) {
          if (this.isHost) this._dropClient(id);
          else { this.emit('disconnected', 'host'); this.leave(); return; }
        }
      }
    }, 2000);
  }
}
