import { schnorr } from '@noble/curves/secp256k1';
import { sha256 } from '@noble/hashes/sha2';
import { bytesToHex, hexToBytes, utf8ToBytes } from '@noble/hashes/utils';
import { cleanName, cleanText } from './Protocol';

/**
 * Global chat on public Nostr relays (NIP-01 events, NIP-28 public channel messages).
 *
 * Every device signs its messages with its own random key (stored in localStorage).
 * Messages are kind-42 events tagged with the game's fixed channel id; the callsign
 * travels in an `n` tag. Several relays are used at once and events are de-duplicated
 * by id, so one relay being down does not matter. Incoming signatures are verified.
 */

const STORE = 'lpf-nostr-v1';
const KIND = 42;
const RELAYS = ['wss://relay.damus.io', 'wss://nos.lol', 'wss://relay.primal.net'];
const HISTORY = 40;

/** sha256("lowpoly-flight/global-chat/v1"): the channel all game clients use */
export const CHANNEL = bytesToHex(sha256(utf8ToBytes('lowpoly-flight/global-chat/v1')));

export interface GlobalMsg {
  id: string;
  name: string;
  text: string;
  at: number;
  mine: boolean;
}

interface NostrEvent {
  id: string;
  pubkey: string;
  created_at: number;
  kind: number;
  tags: string[][];
  content: string;
  sig: string;
}

function relayList(): string[] {
  if (import.meta.env.DEV) {
    const r = new URLSearchParams(location.search).get('relay');
    if (r && /^ws:\/\/(127\.0\.0\.1|localhost):\d{2,5}$/.test(r)) return [r];
  }
  return RELAYS;
}

function eventId(e: Omit<NostrEvent, 'id' | 'sig'>): string {
  return bytesToHex(sha256(utf8ToBytes(JSON.stringify([0, e.pubkey, e.created_at, e.kind, e.tags, e.content]))));
}

function isEvent(v: unknown): v is NostrEvent {
  if (!v || typeof v !== 'object') return false;
  const e = v as Record<string, unknown>;
  return typeof e.id === 'string' && /^[0-9a-f]{64}$/.test(e.id)
    && typeof e.pubkey === 'string' && /^[0-9a-f]{64}$/.test(e.pubkey)
    && typeof e.sig === 'string' && /^[0-9a-f]{128}$/.test(e.sig)
    && typeof e.created_at === 'number' && typeof e.kind === 'number'
    && typeof e.content === 'string' && e.content.length <= 2000
    && Array.isArray(e.tags) && e.tags.length <= 20 && e.tags.every((t) => Array.isArray(t) && t.every((x) => typeof x === 'string'));
}

class Relay {
  readonly url: string;
  ws: WebSocket | null = null;
  open = false;
  private retry = 0;
  private closed = false;
  private readonly chat: GlobalChat;

  constructor(url: string, chat: GlobalChat) {
    this.url = url;
    this.chat = chat;
    this.connect();
  }

  private connect(): void {
    if (this.closed) return;
    let ws: WebSocket;
    try {
      ws = new WebSocket(this.url);
    } catch {
      this.later();
      return;
    }
    this.ws = ws;
    ws.onopen = () => {
      this.open = true;
      this.retry = 0;
      const since = this.chat.newest ? { since: this.chat.newest - 5 } : { limit: HISTORY };
      ws.send(JSON.stringify(['REQ', 'lpf', { kinds: [KIND], '#e': [CHANNEL], ...since }]));
      this.chat.relayChanged();
    };
    ws.onmessage = (ev) => {
      if (typeof ev.data !== 'string' || ev.data.length > 70000) return;
      let m: unknown;
      try {
        m = JSON.parse(ev.data);
      } catch {
        return;
      }
      if (!Array.isArray(m)) return;
      if (m[0] === 'EVENT' && m[1] === 'lpf') this.chat.receive(m[2]);
      else if (m[0] === 'EOSE') this.chat.historyDone();
      else if (m[0] === 'OK' && m[2] === false) this.chat.rejected(this.url, String(m[3] ?? ''));
    };
    ws.onclose = () => {
      this.open = false;
      this.ws = null;
      this.chat.relayChanged();
      this.later();
    };
    ws.onerror = () => ws.close();
  }

  private later(): void {
    if (this.closed) return;
    this.retry = Math.min(this.retry + 1, 6);
    window.setTimeout(() => this.connect(), 2000 * 2 ** (this.retry - 1));
  }

  send(data: string): boolean {
    if (!this.open || !this.ws) return false;
    this.ws.send(data);
    return true;
  }

  close(): void {
    this.closed = true;
    this.ws?.close();
  }
}

export class GlobalChat {
  readonly messages: GlobalMsg[] = [];
  private readonly seen = new Set<string>();
  private readonly sk: Uint8Array;
  readonly pubkey: string;
  private readonly relays: Relay[] = [];
  newest = 0;
  name = 'PILOT';
  onMessage: ((m: GlobalMsg, history: boolean) => void) | null = null;
  onStatus: (() => void) | null = null;
  lastError = '';
  private historyPending = true;
  private lastSend = 0;

  constructor() {
    let sk: Uint8Array | null = null;
    try {
      const hex = localStorage.getItem(STORE);
      if (hex && /^[0-9a-f]{64}$/.test(hex)) sk = hexToBytes(hex);
    } catch {
      sk = null;
    }
    if (!sk) {
      sk = schnorr.utils.randomPrivateKey();
      try {
        localStorage.setItem(STORE, bytesToHex(sk));
      } catch {
        /* key lasts for this visit only */
      }
    }
    this.sk = sk;
    this.pubkey = bytesToHex(schnorr.getPublicKey(sk));
    for (const url of relayList()) this.relays.push(new Relay(url, this));
  }

  get connected(): number {
    return this.relays.filter((r) => r.open).length;
  }

  get total(): number {
    return this.relays.length;
  }

  relayChanged(): void {
    this.onStatus?.();
  }

  historyDone(): void {
    this.historyPending = false;
  }

  rejected(url: string, reason: string): void {
    this.lastError = `${url.replace('wss://', '')}: ${reason.slice(0, 80)}`;
    this.onStatus?.();
  }

  receive(v: unknown): void {
    if (!isEvent(v) || v.kind !== KIND || this.seen.has(v.id)) return;
    if (!v.tags.some((t) => t[0] === 'e' && t[1] === CHANNEL)) return;
    const now = Date.now() / 1000;
    if (v.created_at > now + 120) return; // from the future
    // the id must match the content and the signature the id
    if (eventId(v) !== v.id) return;
    try {
      if (!schnorr.verify(hexToBytes(v.sig), hexToBytes(v.id), hexToBytes(v.pubkey))) return;
    } catch {
      return;
    }
    const text = cleanText(v.content);
    if (!text) return;
    this.seen.add(v.id);
    const tag = v.tags.find((t) => t[0] === 'n');
    const name = tag ? cleanName(tag[1]) : `NOSTR ${v.pubkey.slice(0, 4).toUpperCase()}`;
    this.add({ id: v.id, name, text, at: v.created_at * 1000, mine: v.pubkey === this.pubkey }, this.historyPending);
  }

  private add(m: GlobalMsg, history: boolean): void {
    // keep chronological order (history arrives newest first from some relays)
    let i = this.messages.length;
    while (i > 0 && this.messages[i - 1].at > m.at) i -= 1;
    this.messages.splice(i, 0, m);
    if (this.messages.length > 120) this.messages.splice(0, this.messages.length - 120);
    this.newest = Math.max(this.newest, Math.floor(m.at / 1000));
    this.onMessage?.(m, history);
  }

  /** Signs and publishes a message; returns an error text or ''. */
  send(raw: string): string {
    const text = cleanText(raw);
    if (!text) return '';
    const now = performance.now();
    if (now - this.lastSend < 1500) return 'SLOW DOWN';
    if (this.connected === 0) return 'GLOBAL CHAT OFFLINE';
    this.lastSend = now;
    const base = {
      pubkey: this.pubkey,
      created_at: Math.floor(Date.now() / 1000),
      kind: KIND,
      tags: [['e', CHANNEL, '', 'root'], ['n', cleanName(this.name)], ['client', 'lowpoly-flight']],
      content: text,
    };
    const id = eventId(base);
    const sig = bytesToHex(schnorr.sign(hexToBytes(id), this.sk));
    const ev: NostrEvent = { ...base, id, sig };
    const data = JSON.stringify(['EVENT', ev]);
    let sent = 0;
    for (const r of this.relays) if (r.send(data)) sent += 1;
    this.seen.add(id);
    this.add({ id, name: cleanName(this.name), text, at: Date.now(), mine: true }, false);
    return sent ? '' : 'GLOBAL CHAT OFFLINE';
  }

  close(): void {
    for (const r of this.relays) r.close();
  }
}
