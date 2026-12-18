import * as THREE from 'three';
import type { AircraftModel, PoseSource } from './Aircraft';
import type { Body } from './Collision';
import type { AcId, PlayerInfo, RoomEvent } from '../net/Protocol';
import { el, Txt, toggleClass } from '../ui/dom';
import { PersonMesh } from './Walker';

/** Snapshot rate and interpolation delay for other players' aircraft. */
export const SEND_HZ = 15;
const DELAY = 0.2;
const MAX_EXTRAPOLATE = 0.7;

interface Snap {
  t: number;
  p: THREE.Vector3;
  q: THREE.Quaternion;
  v: THREE.Vector3;
  gear: number;
  flaps: number;
  ab: number;
  spool: number;
  dp: number;
  dr: number;
  dy: number;
  flags: number;
  mode: number;
  pp: THREE.Vector3;
  ph: number;
  ride: number;
}

export interface RemoteHooks {
  makeModel(ac: AcId): Promise<AircraftModel>;
  breakApart(model: AircraftModel, vel: THREE.Vector3, omegaW: THREE.Vector3, point: THREE.Vector3): void;
  loosePart(model: AircraftModel, part: string, vel: THREE.Vector3): void;
  /** removes wreckage and effects of the model and puts it back together */
  restore(model: AircraftModel): void;
}

const _v = new THREE.Vector3();

class RemotePlayer implements PoseSource {
  readonly id: number;
  name: string;
  ac: AcId;
  model: AircraftModel | null = null;
  private loading: Promise<void> | null = null;
  readonly snaps: Snap[] = [];
  offset = Infinity;
  readonly pos = new THREE.Vector3();
  readonly quat = new THREE.Quaternion();
  readonly deflection = { pitch: 0, roll: 0, yaw: 0 };
  flapsDeg = 0;
  gearPos = 1;
  spool = 0;
  abLevel = 0;
  /** came apart (parts are in the local wreckage, or hidden when we joined late) */
  broken = false;
  seen = false;
  /** crew state from the latest snapshot */
  mode = 0;
  ride = 255;
  readonly personPos = new THREE.Vector3();
  personHeading = 0;
  person: PersonMesh | null = null;
  private lastPP = new THREE.Vector3();
  readonly label: HTMLElement;
  private readonly labelName: Txt;
  private readonly labelDist: Txt;

  constructor(info: PlayerInfo, labels: HTMLElement) {
    this.id = info.id;
    this.name = info.name;
    this.ac = info.ac;
    this.label = el('div', 'mp-label hidden', labels);
    this.labelName = new Txt(el('span', 'name', this.label, info.name));
    this.labelDist = new Txt(el('span', 'num', this.label, ''));
  }

  renderPose(outPos: THREE.Vector3, outQuat: THREE.Quaternion): void {
    outPos.copy(this.pos);
    outQuat.copy(this.quat);
  }

  labelDistSet(m: number): void {
    if (this.mode === 1) {
      this.labelDist.set('');
      return;
    }
    const nm = m / 1852;
    this.labelDist.set(nm < 10 ? `${nm.toFixed(1)} NM` : `${Math.round(nm)} NM`);
  }

  setName(n: string): void {
    this.name = n;
    this.labelName.set(n);
  }

  ensureModel(scene: THREE.Object3D, hooks: RemoteHooks): void {
    if (this.model || this.loading) return;
    const ac = this.ac;
    this.loading = hooks.makeModel(ac).then((m) => {
      this.loading = null;
      if (this.ac !== ac || this.disposed) return;
      this.model = m;
      m.root.visible = this.seen && !this.broken;
      scene.add(m.root);
    }).catch(() => {
      this.loading = null;
    });
  }

  disposed = false;

  dispose(hooks: RemoteHooks): void {
    this.disposed = true;
    if (this.model) {
      hooks.restore(this.model);
      this.model.root.removeFromParent();
      this.model = null;
    }
    this.person?.dispose();
    this.person = null;
    this.label.remove();
  }

  push(d: number[], now: number): void {
    const s: Snap = {
      t: d[0],
      p: new THREE.Vector3(d[1], d[2], d[3]),
      q: new THREE.Quaternion(d[4], d[5], d[6], d[7]).normalize(),
      v: new THREE.Vector3(d[8], d[9], d[10]),
      gear: d[11], flaps: d[12], ab: d[13], spool: d[14], dp: d[15], dr: d[16], dy: d[17], flags: d[18],
      mode: Math.round(d[19]), pp: new THREE.Vector3(d[20], d[21], d[22]), ph: d[23], ride: Math.round(d[24]),
    };
    if (this.snaps.length && s.t <= this.snaps[this.snaps.length - 1].t) return; // out of order
    this.snaps.push(s);
    if (this.snaps.length > 30) this.snaps.shift();
    // clock offset: smallest observed (arrival - send), allowed to drift slowly upward
    const o = now - s.t;
    this.offset = Math.min(o, this.offset + 0.002);
  }

  sample(now: number): boolean {
    const n = this.snaps.length;
    if (n === 0) return false;
    const rt = now - this.offset - DELAY;
    let a = this.snaps[0];
    let b = a;
    if (rt >= this.snaps[n - 1].t) {
      a = b = this.snaps[n - 1];
    } else {
      for (let i = n - 1; i > 0; i -= 1) {
        if (this.snaps[i - 1].t <= rt) {
          a = this.snaps[i - 1];
          b = this.snaps[i];
          break;
        }
      }
    }
    // person: interpolate between the same snapshots
    const sb = a === b ? a : b;
    this.mode = sb.mode;
    this.ride = sb.ride;
    if (a === b || a.mode !== b.mode) {
      this.personPos.copy(sb.pp);
      this.personHeading = sb.ph;
    } else {
      const k = Math.min(1, Math.max(0, (rt - a.t) / Math.max(1e-3, b.t - a.t)));
      this.personPos.lerpVectors(a.pp, b.pp, k);
      let dh = b.ph - a.ph;
      while (dh > Math.PI) dh -= 2 * Math.PI;
      while (dh < -Math.PI) dh += 2 * Math.PI;
      this.personHeading = a.ph + dh * k;
    }
    if (a === b) {
      const ex = Math.min(Math.max(0, rt - a.t), MAX_EXTRAPOLATE);
      this.pos.copy(a.p).addScaledVector(a.v, a.flags & 1 ? 0 : ex);
      this.quat.copy(a.q);
    } else {
      const k = Math.min(1, Math.max(0, (rt - a.t) / Math.max(1e-3, b.t - a.t)));
      this.pos.lerpVectors(a.p, b.p, k);
      this.quat.slerpQuaternions(a.q, b.q, k);
    }
    const s = a === b ? a : b;
    this.gearPos = s.gear;
    this.flapsDeg = s.flaps;
    this.abLevel = s.ab;
    this.spool = s.spool;
    this.deflection.pitch = s.dp;
    this.deflection.roll = s.dr;
    this.deflection.yaw = s.dy;
    return true;
  }

  /** Present-time pose (latest snapshot extrapolated, no interpolation delay) for collisions. */
  readonly body: Body = {
    model: null as unknown as AircraftModel,
    pos: new THREE.Vector3(),
    quat: new THREE.Quaternion(),
    vel: new THREE.Vector3(),
    gearDown: false,
    lost: () => false,
  };

  nowBody(now: number): Body | null {
    const n = this.snaps.length;
    if (!n || !this.model || this.broken || !this.seen) return null;
    const s = this.snaps[n - 1];
    if (s.flags & 5) return null; // crashed or on the ground
    const age = now - this.offset - s.t;
    if (age > 1.5) return null; // stale: lost contact
    const ex = Math.min(Math.max(0, age), 0.5);
    const b = this.body;
    b.model = this.model;
    b.pos.copy(s.p).addScaledVector(s.v, ex);
    b.quat.copy(s.q);
    b.vel.copy(s.v);
    b.gearDown = s.gear > 0.5;
    return b;
  }

  updatePerson(dt: number): void {
    const pm = this.person;
    if (!pm) return;
    const sp = dt > 0 ? this.personPos.distanceTo(this.lastPP) / dt : 0;
    this.lastPP.copy(this.personPos);
    pm.root.position.copy(this.personPos);
    pm.root.rotation.set(0, -this.personHeading, 0);
    pm.animate(dt, sp > 0.3 && sp < 20 ? sp : 0);
  }

  latestFlags(): number {
    return this.snaps.length ? this.snaps[this.snaps.length - 1].flags : 0;
  }
}

/** Other players' aircraft: models, smoothing, crash events and name tags. */
export class RemotePlayers {
  private readonly players = new Map<number, RemotePlayer>();
  private readonly scene: THREE.Object3D;
  private readonly labels: HTMLElement;
  private readonly hooks: RemoteHooks;

  constructor(scene: THREE.Object3D, ui: HTMLElement, hooks: RemoteHooks) {
    this.scene = scene;
    this.hooks = hooks;
    this.labels = el('div', 'mp-labels', ui);
  }

  get count(): number {
    return this.players.size;
  }

  /** Brings the set of remote players in line with the server roster. */
  sync(list: PlayerInfo[], me: number): void {
    const keep = new Set<number>();
    for (const info of list) {
      if (info.id === me) continue;
      keep.add(info.id);
      let p = this.players.get(info.id);
      if (!p) {
        p = new RemotePlayer(info, this.labels);
        this.players.set(info.id, p);
      }
      p.setName(info.name);
      if (p.ac !== info.ac) this.changeAircraft(p, info.ac);
    }
    for (const [id, p] of this.players) {
      if (!keep.has(id)) {
        p.dispose(this.hooks);
        this.players.delete(id);
      }
    }
  }

  private changeAircraft(p: RemotePlayer, ac: AcId): void {
    if (p.model) {
      this.hooks.restore(p.model);
      p.model.root.removeFromParent();
      p.model = null;
    }
    p.ac = ac;
    p.broken = false;
    p.snaps.length = 0;
  }

  state(id: number, d: number[]): void {
    const p = this.players.get(id);
    if (!p) return;
    const flags = d[18];
    if (!(flags & 2) && p.broken) this.reset(p); // missed reset event
    if (!p.seen && flags & 2) p.broken = true; // joined after their crash: nothing to show
    p.seen = true;
    p.push(d, performance.now() / 1000);
    p.ensureModel(this.scene, this.hooks);
  }

  event(id: number, e: RoomEvent): void {
    const p = this.players.get(id);
    if (!p) return;
    switch (e.k) {
      case 'part':
        if (p.model && !p.broken) this.hooks.loosePart(p.model, e.part, _v.fromArray(e.vel).clone());
        break;
      case 'crash':
        if (e.breakup && p.model && !p.broken) {
          // pose the model at the crash before it falls apart
          p.model.update(p, 0);
          p.broken = true;
          this.hooks.breakApart(p.model, new THREE.Vector3().fromArray(e.vel), new THREE.Vector3().fromArray(e.omega), new THREE.Vector3().fromArray(e.point));
        } else if (e.breakup) {
          p.broken = true;
        }
        break;
      case 'reset':
        this.reset(p);
        break;
      case 'ac':
        if (p.ac !== e.ac) this.changeAircraft(p, e.ac);
        break;
      default:
        break;
    }
  }

  private reset(p: RemotePlayer): void {
    if (p.model) this.hooks.restore(p.model);
    p.broken = false;
    p.snaps.length = 0;
  }

  update(dt: number, camera: THREE.PerspectiveCamera, width: number, height: number): void {
    const now = performance.now() / 1000;
    for (const p of this.players.values()) {
      const has = p.sample(now);
      const m = p.model;
      if (m) {
        m.root.visible = has && !p.broken;
        if (has && !p.broken) m.update(p, dt);
      }
      // the player on foot
      const onFoot = has && p.mode === 1;
      if (onFoot && !p.person) {
        p.person = new PersonMesh(p.name);
        this.scene.add(p.person.root);
      }
      if (p.person) {
        p.person.root.visible = onFoot;
        if (onFoot) p.updatePerson(dt);
      }
      // name tag (over the person when on foot, hidden while riding as co-pilot)
      let show = has && !p.broken && p.mode !== 2;
      if (show) {
        _v.copy(onFoot ? p.personPos : p.pos);
        const dist = _v.distanceTo(camera.position);
        _v.y += onFoot ? 2.3 : m ? m.cfg.chaseHeight * 0.8 : 6;
        _v.project(camera);
        show = _v.z < 1 && Math.abs(_v.x) < 1.1 && Math.abs(_v.y) < 1.1 && dist < 60000;
        if (show) {
          const x = (_v.x * 0.5 + 0.5) * width;
          const y = (-_v.y * 0.5 + 0.5) * height;
          p.label.style.transform = `translate(${x.toFixed(0)}px, ${(y - 8).toFixed(0)}px) translate(-50%, -100%)`;
          p.labelDistSet(dist);
        }
      }
      toggleClass(p.label, 'hidden', !show);
    }
  }

  clear(): void {
    for (const p of this.players.values()) p.dispose(this.hooks);
    this.players.clear();
  }

  setVisible(v: boolean): void {
    toggleClass(this.labels, 'hidden', !v);
  }

  /** Airborne remote aircraft at their present position. */
  collisionBodies(): { id: number; name: string; body: Body }[] {
    const now = performance.now() / 1000;
    const out: { id: number; name: string; body: Body }[] = [];
    for (const p of this.players.values()) {
      const b = p.nowBody(now);
      if (b) out.push({ id: p.id, name: p.name, body: b });
    }
    return out;
  }

  name(id: number): string {
    return this.players.get(id)?.name ?? `#${id}`;
  }

  /** Aircraft of another player (for boarding as co-pilot and following it). */
  aircraft(id: number): { id: number; name: string; model: AircraftModel; pos: THREE.Vector3; quat: THREE.Quaternion; vel: THREE.Vector3; flags: number; spool: number; gear: number; flaps: number } | null {
    const p = this.players.get(id);
    if (!p || !p.model || p.broken || !p.seen || !p.snaps.length) return null;
    const s = p.snaps[p.snaps.length - 1];
    return { id, name: p.name, model: p.model, pos: p.pos, quat: p.quat, vel: s.v, flags: s.flags, spool: p.spool, gear: p.gearPos, flaps: p.flapsDeg };
  }

  /** All other players' aircraft that are shown. */
  aircraftIds(): number[] {
    return [...this.players.keys()].filter((id) => this.aircraft(id));
  }

  /** Names of the players riding in `id`'s aircraft as co-pilot. */
  crewOf(id: number): string[] {
    return [...this.players.values()].filter((p) => p.mode === 2 && p.ride === id).map((p) => p.name);
  }

  /** Positions for the HUD navigation or debugging. */
  list(): { id: number; name: string; pos: THREE.Vector3; flying: boolean }[] {
    return [...this.players.values()].map((p) => ({ id: p.id, name: p.name, pos: p.pos, flying: p.seen && !p.broken }));
  }
}
