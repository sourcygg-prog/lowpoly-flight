import { schnorr } from '@noble/curves/secp256k1';
import { sha256 } from '@noble/hashes/sha2';
import { bytesToHex, hexToBytes, utf8ToBytes } from '@noble/hashes/utils';
import { cleanName } from './Protocol';

/**
 * Accounts and "who is online", without a server of our own, over public Nostr relays.
 *
 *  - Developer accounts (DAVID, ILHAN, KORAY): name + PIN derive a signing key. The saved
 *    game (settings, career, chat layout) is encrypted with a key from the same secret and
 *    published as one replaceable event (NIP-78 app data). Logging in with the same name
 *    and PIN on any device loads it back. Without the PIN nobody can read or overwrite it.
 *  - Guests pick any name; their progress stays on this device.
 *  - Presence: every client sends a small ephemeral event every 25 s (relays forward it
 *    live and do not store it). Clients seen in the last 70 s are "online".
 */

export const DEVELOPERS = ['DAVID', 'ILHAN', 'KORAY'] as const;

/** localStorage keys that make up a saved game */
const SAVE_KEYS = ['lowpoly-flight.settings.v1', 'lowpoly-flight.career.v1', 'lpf-chat-v2'];
const SESSION = 'lpf-account-v1';
const RELAYS = ['wss://relay.damus.io', 'wss://nos.lol', 'wss://relay.primal.net'];
const PROFILE_KIND = 30078;
const PROFILE_D = 'lowpoly-flight-profile';
const PRESENCE_KIND = 20420;
const SECP_N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
const PRESENCE_TAG = 'lowpoly-flight-presence';

interface NostrEvent {
  id: string;
  pubkey: string;
  created_at: number;
  kind: number;
  tags: string[][];
  content: string;
  sig: string;
}

export interface OnlineUser {
  pubkey: string;
  name: string;
  status: string;
  room: string;
  dev: boolean;
  at: number;
}

function eventId(e: Omit<NostrEvent, 'id' | 'sig'>): string {
  return bytesToHex(sha256(utf8ToBytes(JSON.stringify([0, e.pubkey, e.created_at, e.kind, e.tags, e.content]))));
}

function verified(v: unknown): v is NostrEvent {
  if (!v || typeof v !== 'object') return false;
  const e = v as NostrEvent;
  if (typeof e.id !== 'string' || typeof e.pubkey !== 'string' || typeof e.sig !== 'string' || typeof e.content !== 'string') return false;
  if (!/^[0-9a-f]{64}$/.test(e.id) || !/^[0-9a-f]{64}$/.test(e.pubkey) || !/^[0-9a-f]{128}$/.test(e.sig)) return false;
  if (!Array.isArray(e.tags) || e.content.length > 60000) return false;
  try {
    return eventId(e) === e.id && schnorr.verify(hexToBytes(e.sig), hexToBytes(e.id), hexToBytes(e.pubkey));
  } catch {
    return false;
  }
}

function sign(sk: Uint8Array, kind: number, tags: string[][], content: string): NostrEvent {
  const base = { pubkey: bytesToHex(schnorr.getPublicKey(sk)), created_at: Math.floor(Date.now() / 1000), kind, tags, content };
  const id = eventId(base);
  return { ...base, id, sig: bytesToHex(schnorr.sign(hexToBytes(id), sk)) };
}

/** Small relay pool: one websocket per relay, subscriptions by id, reconnects. */
class Pool {
  private readonly sockets: { url: string; ws: WebSocket | null; open: boolean; retry: number }[];
  private readonly subs = new Map<string, { filter: object; on: (e: NostrEvent) => void; eose?: () => void }>();
  private closed = false;
  onOpen: (() => void) | null = null;

  constructor(urls: string[]) {
    this.sockets = urls.map((url) => ({ url, ws: null, open: false, retry: 0 }));
    for (const s of this.sockets) this.connect(s);
  }

  get connected(): number {
    return this.sockets.filter((s) => s.open).length;
  }

  private connect(s: (typeof this.sockets)[number]): void {
    if (this.closed) return;
    let ws: WebSocket;
    try {
      ws = new WebSocket(s.url);
    } catch {
      this.later(s);
      return;
    }
    s.ws = ws;
    ws.onopen = () => {
      s.open = true;
      s.retry = 0;
      for (const [id, sub] of this.subs) ws.send(JSON.stringify(['REQ', id, sub.filter]));
      this.onOpen?.();
    };
    ws.onmessage = (ev) => {
      if (typeof ev.data !== 'string' || ev.data.length > 120000) return;
      let m: unknown;
      try {
        m = JSON.parse(ev.data);
      } catch {
        return;
      }
      if (!Array.isArray(m)) return;
      const sub = this.subs.get(String(m[1]));
      if (!sub) return;
      if (m[0] === 'EVENT' && verified(m[2])) sub.on(m[2]);
      else if (m[0] === 'EOSE') sub.eose?.();
    };
    ws.onclose = () => {
      s.open = false;
      s.ws = null;
      this.later(s);
    };
    ws.onerror = () => ws.close();
  }

  private later(s: (typeof this.sockets)[number]): void {
    if (this.closed) return;
    s.retry = Math.min(s.retry + 1, 6);
    window.setTimeout(() => this.connect(s), 1500 * 2 ** (s.retry - 1));
  }

  sub(id: string, filter: object, on: (e: NostrEvent) => void, eose?: () => void): void {
    this.subs.set(id, { filter, on, eose });
    for (const s of this.sockets) if (s.open && s.ws) s.ws.send(JSON.stringify(['REQ', id, filter]));
  }

  unsub(id: string): void {
    this.subs.delete(id);
    for (const s of this.sockets) if (s.open && s.ws) s.ws.send(JSON.stringify(['CLOSE', id]));
  }

  publish(e: NostrEvent): number {
    let n = 0;
    for (const s of this.sockets) {
      if (s.open && s.ws) {
        s.ws.send(JSON.stringify(['EVENT', e]));
        n += 1;
      }
    }
    return n;
  }

  /** Resolves once at least one relay is open (or after `ms`). */
  ready(ms: number): Promise<void> {
    if (this.connected > 0) return Promise.resolve();
    return new Promise((res) => {
      const t = window.setTimeout(res, ms);
      const prev = this.onOpen;
      this.onOpen = () => {
        window.clearTimeout(t);
        this.onOpen = prev;
        prev?.();
        res();
      };
    });
  }

  close(): void {
    this.closed = true;
    for (const s of this.sockets) s.ws?.close();
  }
}

async function aesKey(secret: Uint8Array): Promise<CryptoKey> {
  const raw = sha256(new Uint8Array([...secret, ...utf8ToBytes('lowpoly-flight/profile-aes')]));
  return crypto.subtle.importKey('raw', new Uint8Array(raw), 'AES-GCM', false, ['encrypt', 'decrypt']);
}

async function encrypt(secret: Uint8Array, text: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await aesKey(secret), new Uint8Array(utf8ToBytes(text))));
  return `${bytesToHex(iv)}:${btoa(String.fromCharCode(...ct))}`;
}

async function decrypt(secret: Uint8Array, data: string): Promise<string | null> {
  try {
    const [ivh, b64] = data.split(':');
    const ct = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: new Uint8Array(hexToBytes(ivh)) }, await aesKey(secret), ct);
    return new TextDecoder().decode(pt);
  } catch {
    return null;
  }
}

export class Account {
  readonly name: string;
  readonly dev: boolean;
  private readonly sk: Uint8Array;
  readonly pubkey: string;
  private readonly pool: Pool;
  private lastSnapshot = '';
  private saveTimer = 0;
  readonly online = new Map<string, OnlineUser>();
  status = 'menu';
  room = '';
  onOnline: (() => void) | null = null;
  private lastPresence = 0;
  saveState: 'idle' | 'saving' | 'saved' | 'offline' = 'idle';

  private constructor(name: string, dev: boolean, sk: Uint8Array) {
    this.name = name;
    this.dev = dev;
    this.sk = sk;
    this.pubkey = bytesToHex(schnorr.getPublicKey(sk));
    this.pool = new Pool(RELAYS);
  }

  /** Signing key of a developer account: from name and PIN only, the same on every device. */
  static devKey(name: string, pin: string): Uint8Array {
    for (let i = 0; i < 8; i += 1) {
      const k = sha256(utf8ToBytes(`lowpoly-flight/account/v1/${name.toUpperCase()}/${pin}/${i}`));
      const v = BigInt(`0x${bytesToHex(k)}`);
      if (v > 0n && v < SECP_N) return k;
    }
    return sha256(utf8ToBytes(`lowpoly-flight/account/v1/${name}/${pin}/x`));
  }

  /** Developers sign in without a code: their key comes from the name alone (pin '' ). */
  static readonly OPEN = 'open';

  static create(name: string, pin: string | null): Account {
    const n = cleanName(name) || 'PILOT';
    const dev = pin !== null && (DEVELOPERS as readonly string[]).includes(n);
    const sk = dev ? Account.devKey(n, pin) : schnorr.utils.randomPrivateKey();
    return new Account(n, dev, sk);
  }

  /** The remembered session of this device, if any. */
  static restore(): Account | null {
    try {
      const raw = localStorage.getItem(SESSION);
      if (!raw) return null;
      const s = JSON.parse(raw) as { name?: string; sk?: string; dev?: boolean };
      if (!s.name || !s.sk || !/^[0-9a-f]{64}$/.test(s.sk)) return null;
      return new Account(cleanName(s.name), s.dev === true, hexToBytes(s.sk));
    } catch {
      return null;
    }
  }

  remember(): void {
    try {
      localStorage.setItem(SESSION, JSON.stringify({ name: this.name, sk: bytesToHex(this.sk), dev: this.dev }));
    } catch {
      /* session for this visit only */
    }
  }

  static forget(): void {
    try {
      localStorage.removeItem(SESSION);
    } catch {
      /* nothing stored */
    }
  }

  // ------------------------------------------------------------------ saved game
  /** Loads the saved game from the relays. Resolves to whether one was found. */
  async load(timeoutMs = 6000): Promise<boolean> {
    if (!this.dev) return false;
    await this.pool.ready(4000);
    return new Promise((res) => {
      let best: NostrEvent | null = null;
      let eose = 0;
      const finish = async () => {
        window.clearTimeout(timer);
        this.pool.unsub('prof');
        if (!best) {
          res(false);
          return;
        }
        const text = await decrypt(this.sk, best.content);
        if (!text) {
          res(false);
          return;
        }
        try {
          const data = JSON.parse(text) as Record<string, string>;
          for (const k of SAVE_KEYS) {
            if (typeof data[k] === 'string') localStorage.setItem(k, data[k]);
          }
          this.lastSnapshot = this.snapshot();
        } catch {
          /* ignore broken saves */
        }
        res(true);
      };
      const timer = window.setTimeout(() => void finish(), timeoutMs);
      this.pool.sub('prof', { kinds: [PROFILE_KIND], authors: [this.pubkey], '#d': [PROFILE_D], limit: 1 }, (e) => {
        if (e.pubkey !== this.pubkey) return;
        if (!best || e.created_at > best.created_at) best = e;
      }, () => {
        eose += 1;
        if (eose >= Math.max(1, this.pool.connected)) void finish();
      });
    });
  }

  private snapshot(): string {
    const d: Record<string, string> = {};
    for (const k of SAVE_KEYS) {
      const v = localStorage.getItem(k);
      if (v !== null) d[k] = v;
    }
    return JSON.stringify(d);
  }

  /** Publishes the saved game if it changed (debounced). Developer accounts only. */
  save(now = false): void {
    if (!this.dev) return;
    window.clearTimeout(this.saveTimer);
    this.saveTimer = window.setTimeout(() => void this.push(), now ? 0 : 1500);
  }

  private async push(): Promise<void> {
    const snap = this.snapshot();
    if (snap === this.lastSnapshot) return;
    this.saveState = 'saving';
    const content = await encrypt(this.sk, snap);
    const ev = sign(this.sk, PROFILE_KIND, [['d', PROFILE_D], ['client', 'lowpoly-flight']], content);
    const n = this.pool.publish(ev);
    if (n > 0) {
      this.lastSnapshot = snap;
      this.saveState = 'saved';
    } else {
      this.saveState = 'offline';
    }
  }

  // ------------------------------------------------------------------ presence
  startPresence(): void {
    this.pool.sub('pres', { kinds: [PRESENCE_KIND], '#t': [PRESENCE_TAG], since: Math.floor(Date.now() / 1000) - 90 }, (e) => this.onPresence(e));
    this.pool.onOpen = () => this.sendPresence(true);
    this.sendPresence(true);
    window.setInterval(() => {
      this.sendPresence(true);
      const cut = Date.now() - 70000;
      let changed = false;
      for (const [k, u] of this.online) {
        if (u.at < cut) {
          this.online.delete(k);
          changed = true;
        }
      }
      if (changed) this.onOnline?.();
    }, 25000);
    window.addEventListener('pagehide', () => this.sendPresence(true, 'offline'));
  }

  setStatus(status: string, room = ''): void {
    if (status === this.status && room === this.room) return;
    this.status = status;
    this.room = room;
    this.sendPresence(true);
  }

  private sendPresence(force: boolean, status = this.status): void {
    const now = Date.now();
    if (!force && now - this.lastPresence < 3000) return;
    this.lastPresence = now;
    const content = JSON.stringify({ n: this.name, s: status, r: this.room, d: this.dev ? 1 : 0 });
    this.pool.publish(sign(this.sk, PRESENCE_KIND, [['t', PRESENCE_TAG]], content));
  }

  private onPresence(e: NostrEvent): void {
    if (e.created_at < Date.now() / 1000 - 90 || e.created_at > Date.now() / 1000 + 120) return;
    let c: { n?: unknown; s?: unknown; r?: unknown; d?: unknown };
    try {
      c = JSON.parse(e.content) as typeof c;
    } catch {
      return;
    }
    const isNew = !this.online.has(e.pubkey);
    if (c.s === 'offline') {
      this.online.delete(e.pubkey);
      this.onOnline?.();
      return;
    }
    const name = cleanName(String(c.n ?? '')) || 'PILOT';
    // a developer name only counts as a developer when it is signed with that account's key
    this.online.set(e.pubkey, {
      pubkey: e.pubkey,
      name,
      status: String(c.s ?? 'menu').slice(0, 12),
      room: String(c.r ?? '').slice(0, 12),
      dev: c.d === 1,
      at: Date.now(),
    });
    // greet newcomers so they see us without waiting for the next heartbeat
    if (isNew && e.pubkey !== this.pubkey) this.sendPresence(false);
    this.onOnline?.();
  }

  /** Online users, this device first. */
  list(): OnlineUser[] {
    return [...this.online.values()].sort((a, b) => (a.pubkey === this.pubkey ? -1 : b.pubkey === this.pubkey ? 1 : a.name.localeCompare(b.name)));
  }

  close(): void {
    this.sendPresence(true, 'offline');
    this.pool.close();
  }
}
