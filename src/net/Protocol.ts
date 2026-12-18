/**
 * Wire format for multiplayer. Everything that arrives from the network goes through the
 * `read*` functions below: unknown fields are dropped, strings are restricted to a safe
 * alphabet and length, numbers must be finite and are clamped.
 */

export const PROTO = 3;
export const MAX_PLAYERS = 8;
export type AcId = 'f15e' | 'a320' | 'b747';
const AC: readonly string[] = ['f15e', 'a320', 'b747'];

/** Peer-id prefixes on the signalling server */
export const PEER_PREFIX = 'lpf1-p-';
export const ROOM_PREFIX = 'lpf1-r-';

const CODE_ALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function randomCode(len: number): string {
  const b = new Uint8Array(len);
  crypto.getRandomValues(b);
  let s = '';
  for (let i = 0; i < len; i += 1) s += CODE_ALPHA[b[i] % CODE_ALPHA.length];
  return s;
}

/** Friend code: 10 characters, shown as XXXXX-XXXXX. */
export function formatFriendCode(c: string): string {
  return `${c.slice(0, 5)}-${c.slice(5)}`;
}

export function parseFriendCode(s: string): string | null {
  const c = s.toUpperCase().replace(/[^A-Z0-9]/g, '');
  return c.length === 10 && [...c].every((ch) => CODE_ALPHA.includes(ch)) ? c : null;
}

export function parseRoomCode(s: string): string | null {
  const c = s.toUpperCase().replace(/[^A-Z0-9]/g, '');
  return c.length === 6 && [...c].every((ch) => CODE_ALPHA.includes(ch)) ? c : null;
}

/** Chat text: printable, single line, at most 200 characters. */
export function cleanText(v: unknown): string {
  if (typeof v !== 'string') return '';
  // eslint-disable-next-line no-control-regex
  return v.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200);
}

export function msgId(v: unknown): string {
  return typeof v === 'string' && /^[A-Za-z0-9]{8,24}$/.test(v) ? v : '';
}

export function cleanName(v: unknown): string {
  if (typeof v !== 'string') return 'PILOT';
  const s = v.toUpperCase().replace(/[^A-Z0-9 _-]/g, '').replace(/\s+/g, ' ').trim().slice(0, 16);
  return s || 'PILOT';
}

function num(v: unknown, lo: number, hi: number, def = 0): number {
  return typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : def;
}

function str(v: unknown, max: number): string {
  return typeof v === 'string' ? v.slice(0, max) : '';
}

function ac(v: unknown): AcId {
  return typeof v === 'string' && AC.includes(v) ? (v as AcId) : 'f15e';
}

function vec(v: unknown, lim: number): [number, number, number] {
  if (!Array.isArray(v) || v.length !== 3) return [0, 0, 0];
  return [num(v[0], -lim, lim), num(v[1], -lim, lim), num(v[2], -lim, lim)];
}

// ------------------------------------------------------------------ social
export type Presence = 'menu' | 'solo' | 'server';

export type SocialMsg =
  | { t: 'hello'; v: number; name: string; status: Presence; room: string }
  | { t: 'freq'; name: string }
  | { t: 'facc'; name: string }
  | { t: 'fdec' }
  | { t: 'invite'; room: string; host: string }
  | { t: 'chat'; id: string; text: string };

export function readSocial(m: unknown): SocialMsg | null {
  if (!m || typeof m !== 'object') return null;
  const o = m as Record<string, unknown>;
  switch (o.t) {
    case 'hello': {
      const status = o.status === 'solo' || o.status === 'server' ? o.status : 'menu';
      return { t: 'hello', v: num(o.v, 0, 99), name: cleanName(o.name), status, room: parseRoomCode(str(o.room, 12)) ?? '' };
    }
    case 'freq':
      return { t: 'freq', name: cleanName(o.name) };
    case 'facc':
      return { t: 'facc', name: cleanName(o.name) };
    case 'fdec':
      return { t: 'fdec' };
    case 'invite': {
      const room = parseRoomCode(str(o.room, 12));
      return room ? { t: 'invite', room, host: cleanName(o.host) } : null;
    }
    case 'chat': {
      const id = msgId(o.id);
      const text = cleanText(o.text);
      return id && text ? { t: 'chat', id, text } : null;
    }
    default:
      return null;
  }
}

// ------------------------------------------------------------------ room
export interface PlayerInfo {
  id: number;
  name: string;
  ac: AcId;
  host: boolean;
}

/** Spawn the host picked for the server: an airport id or 'AIR'. */
export type RoomEvent =
  | { k: 'part'; part: string; vel: [number, number, number] }
  | { k: 'crash'; breakup: boolean; vel: [number, number, number]; omega: [number, number, number]; point: [number, number, number]; reason: string }
  | { k: 'reset' }
  | { k: 'ac'; ac: AcId }
  /** mid-air collision: `target` lost (or broke at) `part` */
  | { k: 'hit'; target: number; part: string; speed: number }
  /** co-pilot operates something in `target`'s aircraft */
  | { k: 'crew'; target: number; a: CrewAction }
  /** the pilot's current job, shown to the co-pilots */
  | { k: 'job'; title: string; items: [string, string][]; foot: string };

export type CrewAction = 'gear' | 'flaps' | 'flapsUp' | 'engine' | 'parkBrake';
const CREW: readonly string[] = ['gear', 'flaps', 'flapsUp', 'engine', 'parkBrake'];

export type RoomMsg =
  | { t: 'join'; v: number; name: string; ac: AcId; code: string }
  | { t: 'welcome'; you: number; spawn: string; players: PlayerInfo[] }
  | { t: 'deny'; reason: string }
  | { t: 'roster'; players: PlayerInfo[]; spawn: string }
  | { t: 's'; id: number; d: number[] }
  | { t: 'ev'; id: number; e: RoomEvent }
  | { t: 'chat'; id: string; from: number; name: string; text: string };

/** State vector: t, pos xyz, quat xyzw, vel xyz, gear, flaps, ab, spool, pitch, roll, yaw,
 * flags (1 crashed, 2 broke apart, 4 on the ground) */
export const STATE_LEN = 25;
/** extra state: [19] crew mode (0 in own aircraft, 1 on foot, 2 co-pilot), [20..22] person
 * position, [23] person heading, [24] id of the aircraft ridden as co-pilot (255 none) */
export const ST_MODE = 19;
const STATE_LIM: [number, number][] = [
  [0, 1e9], [-2e5, 2e5], [-1e3, 3e4], [-2e5, 2e5], [-1, 1], [-1, 1], [-1, 1], [-1, 1],
  [-1500, 1500], [-1500, 1500], [-1500, 1500], [0, 1], [0, 45], [0, 1], [0, 1.2], [-1, 1], [-1, 1], [-1, 1], [0, 15],
  [0, 2], [-2e5, 2e5], [-1e3, 3e4], [-2e5, 2e5], [-100, 100], [0, 255],
];

function readPlayers(v: unknown): PlayerInfo[] {
  if (!Array.isArray(v)) return [];
  return v.slice(0, MAX_PLAYERS).map((p) => {
    const o = (p && typeof p === 'object' ? p : {}) as Record<string, unknown>;
    return { id: Math.round(num(o.id, 0, 255)), name: cleanName(o.name), ac: ac(o.ac), host: o.host === true };
  });
}

function readSpawn(v: unknown): string {
  const s = str(v, 8).toUpperCase();
  return /^[A-Z0-9]{3,4}$/.test(s) ? s : 'AIR';
}

export function readEvent(v: unknown): RoomEvent | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  switch (o.k) {
    case 'part': {
      const part = str(o.part, 24);
      return /^[a-z0-9_]+$/.test(part) ? { k: 'part', part, vel: vec(o.vel, 1500) } : null;
    }
    case 'crash':
      return {
        k: 'crash', breakup: o.breakup === true, vel: vec(o.vel, 1500), omega: vec(o.omega, 50),
        point: vec(o.point, 2e5), reason: cleanName(str(o.reason, 32)),
      };
    case 'reset':
      return { k: 'reset' };
    case 'ac':
      return { k: 'ac', ac: ac(o.ac) };
    case 'hit': {
      const part = str(o.part, 24);
      return /^[a-z0-9_]+$/.test(part) ? { k: 'hit', target: Math.round(num(o.target, 0, 255)), part, speed: num(o.speed, 0, 3000) } : null;
    }
    case 'job': {
      const items = Array.isArray(o.items) ? o.items.slice(0, 8).map((it): [string, string] => {
        const a = Array.isArray(it) ? it : [];
        const st = ['done', 'active', 'todo', 'failed'].includes(a[1] as string) ? (a[1] as string) : 'todo';
        return [cleanText(a[0]).slice(0, 70), st];
      }) : [];
      return { k: 'job', title: cleanText(o.title).slice(0, 48), items, foot: cleanText(o.foot).slice(0, 48) };
    }
    case 'crew':
      return typeof o.a === 'string' && CREW.includes(o.a) ? { k: 'crew', target: Math.round(num(o.target, 0, 255)), a: o.a as CrewAction } : null;
    default:
      return null;
  }
}

export function readRoom(m: unknown): RoomMsg | null {
  if (!m || typeof m !== 'object') return null;
  const o = m as Record<string, unknown>;
  switch (o.t) {
    case 'join':
      return { t: 'join', v: num(o.v, 0, 99), name: cleanName(o.name), ac: ac(o.ac), code: parseFriendCode(str(o.code, 16)) ?? '' };
    case 'welcome':
      return { t: 'welcome', you: Math.round(num(o.you, 0, 255)), spawn: readSpawn(o.spawn), players: readPlayers(o.players) };
    case 'deny':
      return { t: 'deny', reason: cleanName(str(o.reason, 32)) };
    case 'roster':
      return { t: 'roster', players: readPlayers(o.players), spawn: readSpawn(o.spawn) };
    case 's': {
      if (!Array.isArray(o.d) || o.d.length !== STATE_LEN) return null;
      const d = o.d.map((x, i) => num(x, STATE_LIM[i][0], STATE_LIM[i][1]));
      return { t: 's', id: Math.round(num(o.id, 0, 255)), d };
    }
    case 'ev': {
      const e = readEvent(o.e);
      return e ? { t: 'ev', id: Math.round(num(o.id, 0, 255)), e } : null;
    }
    case 'chat': {
      const id = msgId(o.id);
      const text = cleanText(o.text);
      return id && text ? { t: 'chat', id, from: Math.round(num(o.from, 0, 255)), name: cleanName(o.name), text } : null;
    }
    default:
      return null;
  }
}
