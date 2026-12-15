import type { DataConnection, Peer, PeerError, PeerOptions } from 'peerjs';
import {
  MAX_PLAYERS, PEER_PREFIX, PROTO, ROOM_PREFIX, cleanName, parseFriendCode, randomCode, readRoom, readSocial,
  type AcId, type PlayerInfo, type Presence, type RoomEvent, type SocialMsg,
} from './Protocol';

/**
 * Peer-to-peer multiplayer on WebRTC data channels (PeerJS).
 *
 * There is no game server: the PeerJS signalling server only introduces browsers to each
 * other. Every player has a permanent friend code (their peer id). A private server is
 * hosted in the browser of the player who creates it; it registers a second peer id
 * (the server code) and relays the members' state to each other (star topology).
 * Friends, requests and the own code are stored in localStorage on this device.
 */

export type FriendState = 'friend' | 'out' | 'in';

export interface Friend {
  code: string;
  name: string;
  state: FriendState;
}

export interface FriendLive {
  online: boolean;
  status: Presence;
  room: string;
  conn: DataConnection | null;
  connecting: boolean;
  lastTry: number;
}

export interface Invite {
  from: string;
  name: string;
  room: string;
  at: number;
}

export type NetState = 'off' | 'connecting' | 'online' | 'error';

/** A friends/group chat line that arrived over a friend link or the server. */
export interface ChatIn {
  id: string;
  name: string;
  text: string;
  via: 'friend' | 'server';
}

/** Allows at most `max` messages per `windowMs` for each sender. */
export class RateGate {
  private readonly seen = new Map<string, number[]>();
  private readonly max: number;
  private readonly windowMs: number;
  constructor(max: number, windowMs: number) {
    this.max = max;
    this.windowMs = windowMs;
  }
  ok(key: string): boolean {
    const now = performance.now();
    const list = (this.seen.get(key) ?? []).filter((t) => now - t < this.windowMs);
    if (list.length >= this.max) {
      this.seen.set(key, list);
      return false;
    }
    list.push(now);
    this.seen.set(key, list);
    return true;
  }
}

const STORE = 'lpf-net-v1';
const POLL_MS = 15000;
const OPEN_TIMEOUT = 10000;

type PeerCtor = new (id: string, opts?: PeerOptions) => Peer;
let peerCtor: Promise<PeerCtor> | null = null;
function loadPeer(): Promise<PeerCtor> {
  peerCtor ??= import('peerjs').then((m) => m.Peer as unknown as PeerCtor);
  return peerCtor;
}

/** Signalling server: the public PeerJS cloud, or ?signal=host:port in dev builds (local tests). */
function peerOptions(): PeerOptions {
  const o: PeerOptions = { debug: 0 };
  if (import.meta.env.DEV) {
    const sig = new URLSearchParams(location.search).get('signal');
    const m = sig ? /^([a-z0-9.-]+):(\d{2,5})$/i.exec(sig) : null;
    if (m) {
      o.host = m[1];
      o.port = Number(m[2]);
      o.path = '/';
      o.secure = false;
    }
  }
  return o;
}

function codeOf(peerId: string): string | null {
  return peerId.startsWith(PEER_PREFIX) ? parseFriendCode(peerId.slice(PEER_PREFIX.length)) : null;
}

export class Net {
  code: string;
  name: string;
  friends: Friend[] = [];
  readonly live = new Map<string, FriendLive>();
  invites: Invite[] = [];
  state: NetState = 'off';
  error = '';
  presence: Presence = 'menu';
  room = '';
  session: RoomSession | null = null;
  onChange: (() => void) | null = null;
  onInvite: ((inv: Invite) => void) | null = null;
  onChat: ((m: ChatIn) => void) | null = null;
  private readonly chatGate = new RateGate(8, 10000);
  peer: Peer | null = null;
  private poll = 0;
  private retry = 0;
  /** pending room joins by peer id, failed on 'peer-unavailable' */
  readonly pendingRooms = new Map<string, (reason: string) => void>();

  constructor() {
    let saved: { code?: unknown; name?: unknown; friends?: unknown } = {};
    try {
      saved = JSON.parse(localStorage.getItem(STORE) ?? '{}') as typeof saved;
    } catch {
      saved = {};
    }
    this.code = (typeof saved.code === 'string' && parseFriendCode(saved.code)) || randomCode(10);
    this.name = typeof saved.name === 'string' ? cleanName(saved.name) : `PILOT ${this.code.slice(0, 3)}`;
    if (Array.isArray(saved.friends)) {
      for (const f of saved.friends.slice(0, 100)) {
        const o = (f ?? {}) as Record<string, unknown>;
        const code = parseFriendCode(String(o.code ?? ''));
        const state = o.state === 'friend' || o.state === 'out' || o.state === 'in' ? o.state : null;
        if (code && state && code !== this.code && !this.friends.some((x) => x.code === code)) {
          this.friends.push({ code, name: cleanName(o.name), state });
        }
      }
    }
    this.save();
  }

  private save(): void {
    try {
      localStorage.setItem(STORE, JSON.stringify({ code: this.code, name: this.name, friends: this.friends }));
    } catch {
      /* private mode: nothing persists */
    }
  }

  private changed(): void {
    this.onChange?.();
  }

  // ------------------------------------------------------------------ connection
  async start(): Promise<void> {
    if (this.peer && !this.peer.destroyed) return;
    this.state = 'connecting';
    this.error = '';
    this.changed();
    let Ctor: PeerCtor;
    try {
      Ctor = await loadPeer();
    } catch {
      this.fail('MULTIPLAYER MODULE FAILED TO LOAD');
      return;
    }
    const peer = new Ctor(PEER_PREFIX + this.code, peerOptions());
    this.peer = peer;
    peer.on('open', () => {
      this.state = 'online';
      this.retry = 0;
      this.changed();
      this.pollFriends(true);
    });
    peer.on('connection', (conn) => this.incoming(conn));
    peer.on('disconnected', () => {
      if (peer.destroyed) return;
      this.state = 'connecting';
      this.changed();
      window.setTimeout(() => {
        if (!peer.destroyed && peer.disconnected) peer.reconnect();
      }, 2000);
    });
    peer.on('error', (e: PeerError<string>) => this.peerError(e));
    window.clearInterval(this.poll);
    this.poll = window.setInterval(() => this.pollFriends(false), 3000);
  }

  private peerError(e: PeerError<string>): void {
    const type = e.type;
    if (type === 'peer-unavailable') {
      const id = /\b(lpf1-[pr]-[A-Z0-9]+)/.exec(e.message)?.[1] ?? '';
      const room = this.pendingRooms.get(id);
      if (room) {
        this.pendingRooms.delete(id);
        room('SERVER NOT FOUND');
        return;
      }
      const code = codeOf(id);
      const l = code ? this.live.get(code) : undefined;
      if (l) {
        l.connecting = false;
        l.online = false;
        l.conn?.close();
        l.conn = null;
        this.changed();
      }
      return;
    }
    if (type === 'unavailable-id') {
      this.fail('ALREADY ONLINE IN ANOTHER TAB');
      this.peer?.destroy();
      return;
    }
    if (type === 'browser-incompatible') {
      this.fail('WEBRTC NOT SUPPORTED IN THIS BROWSER');
      return;
    }
    if (type === 'network' || type === 'server-error' || type === 'socket-error' || type === 'socket-closed') {
      this.fail('SIGNALLING SERVER UNREACHABLE, RETRYING');
      this.peer?.destroy();
      this.peer = null;
      this.retry = Math.min(this.retry + 1, 6);
      window.setTimeout(() => void this.start(), 3000 * this.retry);
    }
  }

  private fail(msg: string): void {
    this.state = 'error';
    this.error = msg;
    this.changed();
  }

  stop(): void {
    this.session?.leave();
    window.clearInterval(this.poll);
    for (const l of this.live.values()) l.conn?.close();
    this.live.clear();
    this.peer?.destroy();
    this.peer = null;
    this.state = 'off';
    this.changed();
  }

  // ------------------------------------------------------------------ social
  private liveOf(code: string): FriendLive {
    let l = this.live.get(code);
    if (!l) {
      l = { online: false, status: 'menu', room: '', conn: null, connecting: false, lastTry: -1e9 };
      this.live.set(code, l);
    }
    return l;
  }

  private pollFriends(force: boolean): void {
    const peer = this.peer;
    if (!peer || peer.disconnected || peer.destroyed || this.state !== 'online') return;
    const now = performance.now();
    for (const f of this.friends) {
      if (f.state === 'in') continue; // they contact us
      const l = this.liveOf(f.code);
      if (l.online || l.connecting) continue;
      if (!force && now - l.lastTry < POLL_MS) continue;
      l.lastTry = now;
      l.connecting = true;
      const conn = peer.connect(PEER_PREFIX + f.code, { metadata: { k: 'social' }, serialization: 'json', reliable: true });
      this.wire(conn, f.code);
      window.setTimeout(() => {
        if (l.connecting && l.conn === conn && !conn.open) {
          l.connecting = false;
          conn.close();
          l.conn = null;
          this.changed();
        }
      }, OPEN_TIMEOUT);
      l.conn = conn;
    }
  }

  private incoming(conn: DataConnection): void {
    const meta = (conn.metadata ?? {}) as { k?: unknown };
    const code = codeOf(conn.peer);
    if (meta.k !== 'social' || !code || code === this.code) {
      conn.close();
      return;
    }
    const l = this.liveOf(code);
    l.conn = conn;
    this.wire(conn, code);
  }

  private wire(conn: DataConnection, code: string): void {
    const l = this.liveOf(code);
    let count = 0;
    conn.on('open', () => {
      l.connecting = false;
      if (l.conn !== conn && l.conn?.open) {
        /* keep the existing one as primary, still listen on this one */
      } else {
        l.conn = conn;
      }
      this.sendTo(conn, this.hello());
      const f = this.friend(code);
      if (f?.state === 'out') this.sendTo(conn, { t: 'freq', name: this.name });
      this.changed();
    });
    conn.on('data', (raw) => {
      if (++count > 400) return; // flood guard per connection
      const m = readSocial(raw);
      if (m) this.social(code, m, conn);
    });
    conn.on('close', () => {
      if (l.conn === conn) {
        l.conn = null;
        l.online = false;
        l.connecting = false;
        this.changed();
      }
    });
    conn.on('error', () => {
      l.connecting = false;
    });
  }

  private hello(): SocialMsg {
    return { t: 'hello', v: PROTO, name: this.name, status: this.presence, room: this.presence === 'server' ? this.room : '' };
  }

  private sendTo(conn: DataConnection | null, m: SocialMsg): void {
    if (conn?.open) {
      try {
        void conn.send(m);
      } catch {
        /* closed in between */
      }
    }
  }

  friend(code: string): Friend | undefined {
    return this.friends.find((f) => f.code === code);
  }

  private social(code: string, m: SocialMsg, conn: DataConnection): void {
    const f = this.friend(code);
    const l = this.liveOf(code);
    switch (m.t) {
      case 'hello':
        if (f) {
          l.online = true;
          l.status = m.status;
          l.room = m.room;
          if (f.state !== 'out' && f.name !== m.name) {
            f.name = m.name;
            this.save();
          }
        }
        break;
      case 'freq':
        if (!f) {
          if (this.friends.filter((x) => x.state === 'in').length >= 20) return;
          this.friends.push({ code, name: m.name, state: 'in' });
          l.online = true;
        } else if (f.state === 'out' || f.state === 'friend') {
          // both asked, or they lost their list: confirm
          f.state = 'friend';
          f.name = m.name;
          this.sendTo(conn, { t: 'facc', name: this.name });
          this.sendTo(conn, this.hello());
          l.online = true;
        }
        this.save();
        break;
      case 'facc':
        if (f && f.state !== 'friend') {
          f.state = 'friend';
          f.name = m.name;
          l.online = true;
          this.sendTo(conn, this.hello());
          this.save();
        }
        break;
      case 'fdec':
        if (f) {
          this.friends = this.friends.filter((x) => x.code !== code);
          this.save();
        }
        break;
      case 'chat':
        if (f?.state === 'friend' && this.chatGate.ok(`f:${code}`)) this.onChat?.({ id: m.id, name: f.name, text: m.text, via: 'friend' });
        return;
      case 'invite':
        if (f?.state === 'friend') {
          this.invites = this.invites.filter((i) => i.from !== code);
          const inv = { from: code, name: f.name, room: m.room, at: Date.now() };
          this.invites.unshift(inv);
          this.invites.length = Math.min(this.invites.length, 6);
          this.onInvite?.(inv);
        }
        break;
      default:
        break;
    }
    this.changed();
  }

  setName(n: string): void {
    this.name = cleanName(n);
    this.save();
    this.broadcastHello();
    this.changed();
  }

  setPresence(p: Presence, room = ''): void {
    if (this.presence === p && this.room === room) return;
    this.presence = p;
    this.room = room;
    this.broadcastHello();
  }

  private broadcastHello(): void {
    for (const [code, l] of this.live) {
      if (this.friend(code)?.state === 'friend') this.sendTo(l.conn, this.hello());
    }
  }

  /** Returns an error text, or '' when the request was stored. */
  addFriend(input: string): string {
    const code = parseFriendCode(input);
    if (!code) return 'INVALID CODE';
    if (code === this.code) return 'THIS IS YOUR OWN CODE';
    const f = this.friend(code);
    if (f?.state === 'friend') return 'ALREADY A FRIEND';
    if (f?.state === 'in') {
      this.accept(code);
      return '';
    }
    if (!f) this.friends.push({ code, name: `CODE ${code.slice(0, 5)}`, state: 'out' });
    this.save();
    const l = this.liveOf(code);
    if (l.conn?.open) this.sendTo(l.conn, { t: 'freq', name: this.name });
    else {
      l.lastTry = -1e9;
      this.pollFriends(true);
    }
    this.changed();
    return '';
  }

  accept(code: string): void {
    const f = this.friend(code);
    if (!f) return;
    f.state = 'friend';
    this.save();
    const l = this.liveOf(code);
    this.sendTo(l.conn, { t: 'facc', name: this.name });
    this.sendTo(l.conn, this.hello());
    this.changed();
  }

  remove(code: string): void {
    const l = this.live.get(code);
    this.sendTo(l?.conn ?? null, { t: 'fdec' });
    this.friends = this.friends.filter((f) => f.code !== code);
    this.invites = this.invites.filter((i) => i.from !== code);
    this.save();
    this.changed();
  }

  invite(code: string): void {
    if (!this.session) return;
    const l = this.live.get(code);
    this.sendTo(l?.conn ?? null, { t: 'invite', room: this.session.code, host: this.name });
  }

  /** Sends a line to all online friends and to the own server; returns its id. */
  sendGroupChat(text: string): string {
    const id = randomCode(12);
    for (const [code, l] of this.live) {
      if (this.friend(code)?.state === 'friend' && l.online) this.sendTo(l.conn, { t: 'chat', id, text });
    }
    this.session?.sendChat(id, text);
    return id;
  }

  /** Number of places a group message currently reaches. */
  groupReach(): { friends: number; server: number } {
    let friends = 0;
    for (const [code, l] of this.live) if (l.online && this.friend(code)?.state === 'friend') friends += 1;
    return { friends, server: this.session ? Math.max(0, this.session.players.length - 1) : 0 };
  }

  dismissInvite(room: string): void {
    this.invites = this.invites.filter((i) => i.room !== room);
    this.changed();
  }

  // ------------------------------------------------------------------ rooms
  async createRoom(spawn: string, ac: AcId): Promise<RoomSession> {
    this.session?.leave();
    const Ctor = await loadPeer();
    let lastErr = '';
    for (let i = 0; i < 3; i += 1) {
      const code = randomCode(6);
      try {
        const s = await RoomSession.host(Ctor, code, this.name, ac, spawn);
        this.attach(s);
        return s;
      } catch (e) {
        lastErr = (e as Error).message;
        if (lastErr !== 'ID TAKEN') break;
      }
    }
    throw new Error(lastErr || 'COULD NOT CREATE SERVER');
  }

  async joinRoom(code: string, ac: AcId): Promise<RoomSession> {
    if (!this.peer || this.state !== 'online') throw new Error('NOT CONNECTED');
    this.session?.leave();
    const s = await RoomSession.join(this, code, ac);
    this.attach(s);
    return s;
  }

  private attach(s: RoomSession): void {
    this.session = s;
    s.onChat = (m) => {
      if (this.chatGate.ok(`s:${s.code}:${m.from}`)) this.onChat?.({ id: m.id, name: m.name, text: m.text, via: 'server' });
    };
    this.setPresence('server', s.code);
    s.closedHooks.push(() => {
      if (this.session === s) {
        this.session = null;
        this.setPresence('menu');
        this.changed();
      }
    });
    this.changed();
  }
}

interface Member {
  conn: DataConnection;
  id: number;
  name: string;
  ac: AcId;
  lastState: number;
}

/** A private server, seen from the host or from a member. */
export class RoomSession {
  readonly code: string;
  readonly isHost: boolean;
  me = 0;
  spawn = 'AIR';
  players: PlayerInfo[] = [];
  closed = false;
  onState: ((id: number, d: number[]) => void) | null = null;
  onEvent: ((id: number, e: RoomEvent) => void) | null = null;
  onRoster: (() => void) | null = null;
  onClosed: ((reason: string) => void) | null = null;
  onChat: ((m: { id: string; from: number; name: string; text: string }) => void) | null = null;
  readonly closedHooks: (() => void)[] = [];
  private hostPeer: Peer | null = null;
  private members: Member[] = [];
  private conn: DataConnection | null = null;
  private myName = '';
  private myAc: AcId = 'f15e';

  private constructor(code: string, isHost: boolean) {
    this.code = code;
    this.isHost = isHost;
  }

  static host(Ctor: PeerCtor, code: string, name: string, ac: AcId, spawn: string): Promise<RoomSession> {
    const s = new RoomSession(code, true);
    s.myName = name;
    s.myAc = ac;
    s.spawn = spawn;
    s.rebuildRoster();
    return new Promise((resolve, reject) => {
      const peer = new Ctor(ROOM_PREFIX + code, peerOptions());
      s.hostPeer = peer;
      let opened = false;
      const timer = window.setTimeout(() => {
        if (!opened) {
          peer.destroy();
          reject(new Error('SIGNALLING SERVER UNREACHABLE'));
        }
      }, 15000);
      peer.on('open', () => {
        opened = true;
        window.clearTimeout(timer);
        resolve(s);
      });
      peer.on('error', (e: PeerError<string>) => {
        if (!opened) {
          window.clearTimeout(timer);
          peer.destroy();
          reject(new Error(e.type === 'unavailable-id' ? 'ID TAKEN' : 'SIGNALLING SERVER UNREACHABLE'));
        }
      });
      peer.on('disconnected', () => {
        if (!peer.destroyed) window.setTimeout(() => !peer.destroyed && peer.reconnect(), 2000);
      });
      peer.on('connection', (conn) => s.hostIncoming(conn));
    });
  }

  static join(net: Net, code: string, ac: AcId): Promise<RoomSession> {
    const s = new RoomSession(code, false);
    s.myName = net.name;
    s.myAc = ac;
    const peer = net.peer as Peer;
    const pid = ROOM_PREFIX + code;
    return new Promise((resolve, reject) => {
      let done = false;
      const finish = (err: string | null) => {
        if (done) return;
        done = true;
        net.pendingRooms.delete(pid);
        window.clearTimeout(timer);
        if (err) {
          conn.close();
          reject(new Error(err));
        } else resolve(s);
      };
      const timer = window.setTimeout(() => finish('SERVER DID NOT ANSWER'), 15000);
      net.pendingRooms.set(pid, (reason) => finish(reason));
      const conn = peer.connect(pid, { metadata: { k: 'room' }, serialization: 'json', reliable: true });
      s.conn = conn;
      conn.on('open', () => {
        void conn.send({ t: 'join', v: PROTO, name: net.name, ac, code: net.code });
      });
      conn.on('data', (raw) => {
        const m = readRoom(raw);
        if (!m) return;
        if (m.t === 'welcome') {
          s.me = m.you;
          s.spawn = m.spawn;
          s.players = m.players;
          finish(null);
        } else if (m.t === 'deny') {
          finish(m.reason);
        } else if (m.t === 'roster') {
          s.players = m.players;
          s.spawn = m.spawn;
          s.onRoster?.();
        } else if (m.t === 's') {
          if (m.id !== s.me) s.onState?.(m.id, m.d);
        } else if (m.t === 'ev') {
          if (m.id !== s.me) s.onEvent?.(m.id, m.e);
        } else if (m.t === 'chat') {
          if (m.from !== s.me) s.onChat?.(m);
        }
      });
      conn.on('close', () => {
        if (!done) finish('CONNECTION FAILED');
        else s.close('SERVER CLOSED');
      });
      conn.on('error', () => {
        if (!done) finish('CONNECTION FAILED');
      });
    });
  }

  // ------------------------------------------------------------------ host side
  private hostIncoming(conn: DataConnection): void {
    const meta = (conn.metadata ?? {}) as { k?: unknown };
    if (meta.k !== 'room' || this.closed) {
      conn.close();
      return;
    }
    let member: Member | null = null;
    const kick = window.setTimeout(() => {
      if (!member) conn.close();
    }, 10000);
    conn.on('data', (raw) => {
      const m = readRoom(raw);
      if (!m) return;
      if (!member) {
        if (m.t !== 'join') return;
        window.clearTimeout(kick);
        if (m.v !== PROTO) {
          void conn.send({ t: 'deny', reason: 'VERSION MISMATCH, RELOAD THE PAGE' });
          window.setTimeout(() => conn.close(), 300);
          return;
        }
        if (this.members.length + 1 >= MAX_PLAYERS) {
          void conn.send({ t: 'deny', reason: 'SERVER FULL' });
          window.setTimeout(() => conn.close(), 300);
          return;
        }
        let id = 1;
        while (this.members.some((x) => x.id === id)) id += 1;
        member = { conn, id, name: m.name, ac: m.ac, lastState: 0 };
        this.members.push(member);
        this.rebuildRoster();
        void conn.send({ t: 'welcome', you: id, spawn: this.spawn, players: this.players });
        this.broadcast({ t: 'roster', players: this.players, spawn: this.spawn }, member);
        this.onRoster?.();
        return;
      }
      if (m.t === 's') {
        const now = performance.now();
        if (now - member.lastState < 25) return;
        member.lastState = now;
        this.broadcast({ t: 's', id: member.id, d: m.d }, member);
        this.onState?.(member.id, m.d);
      } else if (m.t === 'ev') {
        if (m.e.k === 'ac') {
          member.ac = m.e.ac;
          this.rebuildRoster();
          this.broadcast({ t: 'roster', players: this.players, spawn: this.spawn });
          this.onRoster?.();
        }
        this.broadcast({ t: 'ev', id: member.id, e: m.e }, member);
        this.onEvent?.(member.id, m.e);
      } else if (m.t === 'chat') {
        const out = { t: 'chat', id: m.id, from: member.id, name: member.name, text: m.text } as const;
        this.broadcast(out, member);
        this.onChat?.(out);
      }
    });
    conn.on('close', () => {
      window.clearTimeout(kick);
      if (!member) return;
      this.members = this.members.filter((x) => x !== member);
      this.rebuildRoster();
      this.broadcast({ t: 'roster', players: this.players, spawn: this.spawn });
      this.onRoster?.();
    });
  }

  private rebuildRoster(): void {
    if (!this.isHost) return;
    this.players = [
      { id: 0, name: this.myName, ac: this.myAc, host: true },
      ...this.members.map((m) => ({ id: m.id, name: m.name, ac: m.ac, host: false })),
    ];
  }

  private broadcast(m: object, except?: Member): void {
    for (const x of this.members) {
      if (x === except || !x.conn.open) continue;
      try {
        void x.conn.send(m);
      } catch {
        /* closing */
      }
    }
  }

  // ------------------------------------------------------------------ both
  sendState(d: number[]): void {
    if (this.closed) return;
    if (this.isHost) this.broadcast({ t: 's', id: 0, d });
    else if (this.conn?.open) void this.conn.send({ t: 's', id: this.me, d });
  }

  sendEvent(e: RoomEvent): void {
    if (this.closed) return;
    if (e.k === 'ac') {
      this.myAc = e.ac;
      if (this.isHost) {
        this.rebuildRoster();
        this.broadcast({ t: 'roster', players: this.players, spawn: this.spawn });
        this.onRoster?.();
      }
    }
    if (this.isHost) this.broadcast({ t: 'ev', id: 0, e });
    else if (this.conn?.open) void this.conn.send({ t: 'ev', id: this.me, e });
  }

  sendChat(id: string, text: string): void {
    if (this.closed) return;
    const m = { t: 'chat', id, from: this.me, name: this.myName, text };
    if (this.isHost) this.broadcast(m);
    else if (this.conn?.open) void this.conn.send(m);
  }

  setSpawn(spawn: string): void {
    if (!this.isHost) return;
    this.spawn = spawn;
    this.broadcast({ t: 'roster', players: this.players, spawn });
    this.onRoster?.();
  }

  /** Slot among the players (0 = host), used to stagger spawn positions. */
  get slot(): number {
    const i = this.players.findIndex((p) => p.id === this.me);
    return i < 0 ? 0 : i;
  }

  leave(): void {
    this.close('');
  }

  private close(reason: string): void {
    if (this.closed) return;
    this.closed = true;
    for (const m of this.members) m.conn.close();
    this.members = [];
    this.conn?.close();
    this.hostPeer?.destroy();
    this.hostPeer = null;
    this.onClosed?.(reason);
    for (const h of this.closedHooks) h();
  }
}
