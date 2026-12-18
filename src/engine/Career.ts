import type { AircraftId } from './AircraftConfig';
import type { FlightPhysics } from './FlightPhysics';
import type { Airport } from './World';

/**
 * Career mode: a pilot profile (money, XP, rank) stored on this device, a job board that
 * is regenerated after every finished job, and the runtime of the job being flown.
 *
 * Jobs are built from the airports on the map and a few Ruhr landmarks:
 *  - CARGO / PASSENGER  airport to airport, graded on the landing (and comfort for passengers)
 *  - FERRY              reposition an aircraft, quick and cheap
 *  - HEAVY CARGO        747 only, long runways only
 *  - RECON              fighter: overfly landmarks low, then land
 *  - LOW PASS           fighter: race through low gates against the clock
 */

export type JobKind = 'cargo' | 'passenger' | 'ferry' | 'heavy' | 'recon' | 'lowpass';

export interface Waypoint {
  name: string;
  x: number;
  z: number;
  /** metres; how close the aircraft has to pass */
  radius: number;
  /** feet above ground; passing higher does not count */
  maxAglFt: number;
}

export interface Job {
  id: string;
  kind: JobKind;
  title: string;
  brief: string;
  from: string;
  to: string;
  aircraft: AircraftId;
  /** extra mass in kg (cargo, passengers) */
  payload: number;
  waypoints: Waypoint[];
  reward: number;
  xp: number;
  /** seconds, 0 = none */
  timeLimit: number;
  rank: number;
  distanceKm: number;
}

export interface Profile {
  money: number;
  xp: number;
  jobs: number;
  failed: number;
  bestTouchdownFpm: number;
  seed: number;
  board: Job[];
}

export const RANKS = [
  { name: 'CADET', xp: 0 },
  { name: 'FIRST OFFICER', xp: 500 },
  { name: 'CAPTAIN', xp: 1500 },
  { name: 'SENIOR CAPTAIN', xp: 3200 },
  { name: 'CHIEF PILOT', xp: 6000 },
  { name: 'LEGEND', xp: 10000 },
];

/** Rank needed to fly each aircraft in the career. */
export const AIRCRAFT_RANK: Record<AircraftId, number> = { a320: 0, f15e: 1, b747: 2 };

const MIN_RUNWAY: Record<AircraftId, number> = { a320: 1400, b747: 2200, f15e: 900 };

export const KIND_LABEL: Record<JobKind, string> = {
  cargo: 'CARGO',
  passenger: 'PASSENGERS',
  ferry: 'FERRY',
  heavy: 'HEAVY CARGO',
  recon: 'RECON',
  lowpass: 'LOW PASS',
};

const CARGO = ['auto parts', 'medical supplies', 'mail', 'machine parts', 'electronics', 'fresh flowers', 'spare engines', 'textiles'];
const HEAVY = ['a wind turbine hub', 'steel coils', 'a power transformer', 'an excavator', 'relief supplies'];

/** Ruhr landmarks (lat, lon) used for recon and low-pass jobs. */
const LANDMARKS: [string, number, number][] = [
  ['VELTINS-ARENA', 51.5548, 7.0673],
  ['GASOMETER OBERHAUSEN', 51.4941, 6.8705],
  ['TETRAEDER BOTTROP', 51.5275, 6.9599],
  ['NORDSTERN TOWER', 51.5282, 7.0319],
  ['ZOLLVEREIN', 51.4883, 7.0306],
  ['GELSENKIRCHEN CENTRE', 51.5075, 7.0995],
];

function landmarkXZ(lat: number, lon: number): [number, number] {
  return [(lon - 7.19) * Math.cos((lat * Math.PI) / 180) * 111320, -(lat - 51.47) * 110574];
}

const KEY = 'lowpoly-flight.career.v1';

export function rankOf(xp: number): number {
  let r = 0;
  for (let i = 0; i < RANKS.length; i += 1) if (xp >= RANKS[i].xp) r = i;
  return r;
}

/** Small deterministic RNG (mulberry32). */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class Career {
  profile: Profile;
  private readonly airports: Airport[];

  constructor(airports: Airport[]) {
    this.airports = airports;
    this.profile = Career.load();
    if (!this.profile.board.length || this.profile.board.some((j) => !this.airport(j.from) || !this.airport(j.to))) this.newBoard();
  }

  static load(): Profile {
    const fresh: Profile = { money: 2500, xp: 0, jobs: 0, failed: 0, bestTouchdownFpm: 0, seed: (Date.now() & 0xffff) + 1, board: [] };
    try {
      const raw = localStorage.getItem(KEY);
      if (!raw) return fresh;
      return { ...fresh, ...(JSON.parse(raw) as Partial<Profile>) };
    } catch {
      return fresh;
    }
  }

  save(): void {
    try {
      localStorage.setItem(KEY, JSON.stringify(this.profile));
    } catch {
      // private mode: progress lasts for this visit only
    }
  }

  reset(): void {
    try {
      localStorage.removeItem(KEY);
    } catch {
      // ignore
    }
    this.profile = Career.load();
    this.newBoard();
  }

  get rank(): number {
    return rankOf(this.profile.xp);
  }

  airport(id: string): Airport | undefined {
    return this.airports.find((a) => a.id === id);
  }

  /** Six jobs for the current rank; at least two are always flyable. */
  newBoard(): void {
    const p = this.profile;
    p.seed = (p.seed * 1103515245 + 12345) >>> 0;
    const r = rng(p.seed);
    const rank = this.rank;
    const board: Job[] = [];
    const kinds: JobKind[] = ['cargo', 'passenger', 'ferry', 'cargo', 'passenger', 'recon', 'lowpass', 'heavy', 'heavy', 'recon'];
    let guard = 0;
    while (board.length < 6 && guard < 60) {
      guard += 1;
      const kind = kinds[Math.floor(r() * kinds.length)];
      const job = this.makeJob(kind, r, board.length);
      if (!job) continue;
      // keep the board mostly within reach, with one or two teasers above the rank
      const locked = job.rank > rank;
      if (locked && board.filter((j) => j.rank > rank).length >= 2) continue;
      if (board.some((j) => j.kind === job.kind && j.from === job.from && j.to === job.to)) continue;
      board.push(job);
    }
    board.sort((a, b) => a.rank - b.rank || a.reward - b.reward);
    p.board = board;
    this.save();
  }

  /** Three jobs that start where a multiplayer crew is right now, for their aircraft. */
  crewJobs(fromId: string, ac: AircraftId): Job[] {
    const from = this.airport(fromId);
    if (!from) return [];
    const r = rng((Date.now() >>> 0) ^ 0x5bd1e995);
    const kinds: JobKind[] = ac === 'f15e' ? ['recon', 'lowpass', 'recon'] : ac === 'b747' ? ['heavy', 'passenger', 'cargo'] : ['passenger', 'cargo', 'ferry'];
    const out: Job[] = [];
    for (let i = 0; i < 12 && out.length < 3; i += 1) {
      const j = this.makeJob(kinds[out.length], r, 100 + i, { from, ac });
      if (j && !out.some((o) => o.to === j.to && o.kind === j.kind)) out.push({ ...j, id: `crew-${Date.now().toString(36)}-${i}`, rank: 0 });
    }
    return out;
  }

  private makeJob(kind: JobKind, r: () => number, n: number, force?: { from: Airport; ac: AircraftId }): Job | null {
    const ac: AircraftId = force ? force.ac : kind === 'heavy' ? 'b747' : kind === 'recon' || kind === 'lowpass' ? 'f15e' : r() < 0.75 ? 'a320' : 'b747';
    if (kind === 'ferry' && ac === 'b747' && r() < 0.5) return null;
    const ok = this.airports.filter((a) => a.runwayLength >= MIN_RUNWAY[ac]);
    if (ok.length === 0) return null;
    const from = force ? force.from : ok[Math.floor(r() * ok.length)];
    const id = `${this.profile.seed.toString(36)}-${n}`;
    const rank = Math.max(AIRCRAFT_RANK[ac], kind === 'lowpass' ? 2 : 0);

    if (kind === 'recon' || kind === 'lowpass') {
      const marks = [...LANDMARKS].sort(() => r() - 0.5).slice(0, kind === 'recon' ? 3 : 4);
      const waypoints = marks.map(([name, lat, lon]): Waypoint => {
        const [x, z] = landmarkXZ(lat, lon);
        return kind === 'recon'
          ? { name, x, z, radius: 600, maxAglFt: 2500 }
          : { name, x, z, radius: 350, maxAglFt: 1000 };
      });
      const to = ok[Math.floor(r() * ok.length)];
      let d = 0;
      let px = from.position[0];
      let pz = from.position[2];
      for (const w of [...waypoints, { x: to.position[0], z: to.position[2] }]) {
        d += Math.hypot(w.x - px, w.z - pz);
        px = w.x;
        pz = w.z;
      }
      const km = d / 1000;
      const reward = Math.round((kind === 'recon' ? 1800 + km * 70 : 2600 + km * 90) / 50) * 50;
      return {
        id,
        kind,
        title: kind === 'recon' ? `Recon: ${marks.map((m) => m[0]).slice(0, 2).join(', ')}` : 'Low-level gate run',
        brief: kind === 'recon'
          ? `Overfly ${waypoints.map((w) => w.name).join(', ')} below ${waypoints[0].maxAglFt} ft AGL, then land at ${to.id}.`
          : `Pass ${waypoints.length} gates below ${waypoints[0].maxAglFt} ft AGL within the time limit, then land at ${to.id}.`,
        from: from.id,
        to: to.id,
        aircraft: ac,
        payload: 0,
        waypoints,
        reward,
        xp: Math.round(reward / 8),
        timeLimit: kind === 'lowpass' ? Math.round((d / 230 + 120) / 10) * 10 : 0,
        rank,
        distanceKm: Math.round(km),
      };
    }

    const dests = ok.filter((a) => a.id !== from.id);
    if (dests.length === 0) return null;
    const to = dests[Math.floor(r() * dests.length)];
    const km = Math.hypot(to.position[0] - from.position[0], to.position[2] - from.position[2]) / 1000;
    const big = ac === 'b747';
    let payload = 0;
    let base = 0;
    let what = '';
    if (kind === 'cargo' || kind === 'heavy') {
      payload = Math.round((big ? 40000 + r() * 70000 : 6000 + r() * 12000) / 500) * 500;
      what = kind === 'heavy' ? HEAVY[Math.floor(r() * HEAVY.length)] : CARGO[Math.floor(r() * CARGO.length)];
      base = big ? 2200 : 900;
    } else if (kind === 'passenger') {
      const pax = big ? 280 + Math.floor(r() * 120) : 110 + Math.floor(r() * 60);
      payload = pax * 95;
      what = `${pax} passengers`;
      base = big ? 2600 : 1100;
    } else {
      what = 'an empty aircraft';
      base = big ? 900 : 500;
    }
    const reward = Math.round((base + km * (big ? 160 : 90) + payload * 0.012) / 50) * 50;
    const title = kind === 'ferry' ? `Ferry ${from.id} to ${to.id}` : `${what[0].toUpperCase()}${what.slice(1)} to ${to.id}`;
    return {
      id,
      kind,
      title,
      brief: kind === 'passenger'
        ? `Fly ${what} from ${from.name} to ${to.name}. Keep it smooth: bank under 35 degrees and load under 1.6 G.`
        : kind === 'ferry'
          ? `Reposition ${what} from ${from.name} to ${to.name}.`
          : `Deliver ${what} (${(payload / 1000).toFixed(1)} t) from ${from.name} to ${to.name}.`,
      from: from.id,
      to: to.id,
      aircraft: ac,
      payload,
      waypoints: [],
      reward,
      xp: Math.round(reward / 8),
      timeLimit: 0,
      rank,
      distanceKm: Math.round(km),
    };
  }
}

// ---------------------------------------------------------------------- mission runtime

export interface Objective {
  text: string;
  state: 'done' | 'active' | 'todo' | 'failed';
}

export interface MissionResult {
  success: boolean;
  title: string;
  reason: string;
  lines: [string, string][];
  money: number;
  xp: number;
}

type Step = { type: 'takeoff' } | { type: 'wp'; wp: Waypoint } | { type: 'land' };

export class Mission {
  readonly job: Job;
  private readonly dest: Airport;
  private readonly steps: Step[];
  private index = 0;
  time = 0;
  done = false;
  result: MissionResult | null = null;
  private touchdownRate = -1;
  private maxBank = 0;
  private maxG = 1;
  private wasOnGround = true;
  private message = '';

  constructor(job: Job, dest: Airport) {
    this.job = job;
    this.dest = dest;
    this.steps = [{ type: 'takeoff' }, ...job.waypoints.map((wp): Step => ({ type: 'wp', wp })), { type: 'land' }];
  }

  /** Text for a one-off HUD message (consumed when read). */
  takeMessage(): string {
    const m = this.message;
    this.message = '';
    return m;
  }

  /** World position (x, z) and label of the current target, for the marker and compass. */
  target(): { x: number; z: number; label: string } | null {
    if (this.done) return null;
    const s = this.steps[Math.min(this.index, this.steps.length - 1)];
    if (s.type === 'wp') return { x: s.wp.x, z: s.wp.z, label: s.wp.name };
    // takeoff: already point at the first waypoint or the destination
    const next = this.steps[this.index + 1];
    if (s.type === 'takeoff' && next?.type === 'wp') return { x: next.wp.x, z: next.wp.z, label: next.wp.name };
    return { x: this.dest.position[0], z: this.dest.position[2], label: `${this.dest.id} RWY ${this.dest.designator}` };
  }

  objectives(): Objective[] {
    const out: Objective[] = [];
    this.steps.forEach((s, i) => {
      const state: Objective['state'] = this.result && !this.result.success && i === this.index ? 'failed' : i < this.index ? 'done' : i === this.index ? 'active' : 'todo';
      if (s.type === 'takeoff') out.push({ text: `Take off from ${this.job.from}`, state });
      else if (s.type === 'wp') out.push({ text: `Pass ${s.wp.name} below ${s.wp.maxAglFt} ft`, state });
      else out.push({ text: `Land at ${this.dest.id} and stop`, state });
    });
    return out;
  }

  update(dt: number, p: FlightPhysics, aglFt: number): void {
    if (this.done) return;
    this.time += dt;
    if (p.crashed) {
      this.fail(p.crashReason || 'AIRCRAFT DESTROYED');
      return;
    }
    if (this.job.timeLimit > 0 && this.time > this.job.timeLimit && this.steps[this.index].type !== 'land') {
      this.fail('TIME LIMIT EXCEEDED');
      return;
    }
    if (!p.onGround) {
      // bank from the right axis, load from the physics
      const e = 2 * (p.quat.x * p.quat.y + p.quat.w * p.quat.z);
      const upY = 1 - 2 * (p.quat.x * p.quat.x + p.quat.z * p.quat.z);
      const bank = Math.abs(Math.atan2(e, upY)) * (180 / Math.PI);
      this.maxBank = Math.max(this.maxBank, Math.min(bank, 180));
      this.maxG = Math.max(this.maxG, p.gLoad);
    }
    const step = this.steps[this.index];
    if (step.type === 'takeoff') {
      if (!p.onGround && p.agl > 15) this.advance('AIRBORNE');
    } else if (step.type === 'wp') {
      const d = Math.hypot(p.pos.x - step.wp.x, p.pos.z - step.wp.z);
      if (d < step.wp.radius) {
        if (aglFt <= step.wp.maxAglFt) this.advance(`${step.wp.name} PASSED`);
        else this.message = `TOO HIGH OVER ${step.wp.name}: BELOW ${step.wp.maxAglFt} FT`;
      }
    } else {
      const d = Math.hypot(p.pos.x - this.dest.position[0], p.pos.z - this.dest.position[2]);
      const near = d < this.dest.runwayLength * 0.75 + 600;
      if (p.onGround && !this.wasOnGround && near && this.touchdownRate < 0) this.touchdownRate = p.lastTouchdownRate;
      if (p.onGround && near && p.surface === 'runway' && Math.hypot(p.vel.x, p.vel.z) < 6) this.finish();
    }
    this.wasOnGround = p.onGround;
  }

  private advance(msg: string): void {
    this.index += 1;
    this.message = msg;
  }

  private fail(reason: string): void {
    this.done = true;
    this.result = {
      success: false,
      title: 'JOB FAILED',
      reason,
      lines: [['TIME', fmtTime(this.time)]],
      money: -Math.round(this.job.reward * 0.1),
      xp: 0,
    };
  }

  private finish(): void {
    this.done = true;
    this.index = this.steps.length;
    const j = this.job;
    const lines: [string, string][] = [['BASE PAY', `€ ${j.reward.toLocaleString('en-US')}`]];
    let mult = 1;
    const rate = Math.max(0, this.touchdownRate);
    const fpm = Math.round(rate * 196.85);
    let grade = 'GOOD';
    if (rate < 1.2) {
      grade = 'BUTTER';
      mult += 0.25;
    } else if (rate < 2.2) {
      grade = 'SMOOTH';
      mult += 0.1;
    } else if (rate > 4) {
      grade = 'HARD';
      mult -= 0.3;
    } else if (rate > 3) {
      grade = 'FIRM';
      mult -= 0.1;
    }
    lines.push(['TOUCHDOWN', `-${fpm} FPM · ${grade}`]);
    if (j.kind === 'passenger') {
      const comfy = this.maxBank < 35 && this.maxG < 1.6;
      lines.push(['COMFORT', comfy ? 'PASSENGERS HAPPY' : `MAX BANK ${Math.round(this.maxBank)}° · ${this.maxG.toFixed(1)} G`]);
      mult += comfy ? 0.15 : -0.25;
    }
    if (j.timeLimit > 0) {
      const left = j.timeLimit - this.time;
      lines.push(['TIME LEFT', fmtTime(Math.max(0, left))]);
      if (left > 0) mult += Math.min(0.3, left / j.timeLimit);
    }
    lines.push(['FLIGHT TIME', fmtTime(this.time)]);
    const money = Math.round((j.reward * Math.max(0.3, mult)) / 10) * 10;
    this.result = {
      success: true,
      title: 'JOB COMPLETE',
      reason: grade === 'BUTTER' ? 'BUTTER LANDING' : `${j.kind === 'ferry' ? 'AIRCRAFT DELIVERED' : 'DELIVERED'}`,
      lines,
      money,
      xp: Math.round(j.xp * Math.max(0.5, mult)),
    };
  }

  get touchdownFpm(): number {
    return Math.round(Math.max(0, this.touchdownRate) * 196.85);
  }
}

export function fmtTime(s: number): string {
  const m = Math.floor(s / 60);
  const r = Math.floor(s % 60);
  return `${m}:${String(r).padStart(2, '0')}`;
}
