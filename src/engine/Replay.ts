import * as THREE from 'three';
import type { AircraftModel } from './Aircraft';
import type { Effects, FxCall } from './Effects';

/**
 * Crash replay.
 *
 * The recorder keeps the last seconds of every part's world transform (30 Hz ring buffer)
 * and every effect call. Playback moves the parts along the recording, re-issues the
 * effects at their times and drives a cinematic camera: a chase shot until shortly before
 * impact, then a fixed camera next to the impact point. Slow motion around the impact.
 */

const RATE = 30;
const KEEP = 14; // seconds
const FRAME = 8; // floats per part: pos xyz, quat xyzw, visible

const _p = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _q2 = new THREE.Quaternion();
const _v = new THREE.Vector3();
const _m = new THREE.Matrix4();

interface Saved {
  obj: THREE.Object3D;
  parent: THREE.Object3D | null;
  pos: THREE.Vector3;
  quat: THREE.Quaternion;
  visible: boolean;
}

export interface ReplayCamera {
  position: THREE.Vector3;
  target: THREE.Vector3;
}

export class ReplayRecorder {
  readonly model: AircraftModel;
  private readonly n: number;
  private readonly cap = RATE * KEEP;
  private readonly data: Float32Array;
  private readonly times: Float64Array;
  private head = 0;
  private count = 0;
  private acc = 0;
  time = 0;
  /** index of the core part (camera focus) */
  readonly core: number;
  readonly events: { t: number; c: FxCall }[] = [];

  constructor(model: AircraftModel) {
    this.model = model;
    this.n = model.parts.length;
    this.data = new Float32Array(this.cap * this.n * FRAME);
    this.times = new Float64Array(this.cap);
    const c = model.parts.findIndex((p) => p.def.role === 'core');
    this.core = c < 0 ? 0 : c;
  }

  clear(): void {
    this.head = 0;
    this.count = 0;
    this.acc = 0;
    this.time = 0;
    this.events.length = 0;
  }

  get duration(): number {
    return this.count > 1 ? this.times[(this.head - 1 + this.cap) % this.cap] - this.times[this.oldest()] : 0;
  }

  logFx(c: FxCall): void {
    this.events.push({ t: this.time, c });
  }

  /** Call once per simulated frame, after the model and wreckage moved. */
  step(dt: number): void {
    if (dt <= 0) return;
    this.time += dt;
    this.acc += dt;
    if (this.acc < 1 / RATE && this.count > 0) return;
    this.acc = 0;
    const m = this.model;
    m.root.updateMatrixWorld(true);
    const base = this.head * this.n * FRAME;
    for (let i = 0; i < this.n; i += 1) {
      const g = m.parts[i].group;
      g.updateWorldMatrix(true, false);
      g.matrixWorld.decompose(_p, _q, _v);
      const o = base + i * FRAME;
      this.data[o] = _p.x;
      this.data[o + 1] = _p.y;
      this.data[o + 2] = _p.z;
      this.data[o + 3] = _q.x;
      this.data[o + 4] = _q.y;
      this.data[o + 5] = _q.z;
      this.data[o + 6] = _q.w;
      this.data[o + 7] = g.visible && (g.parent === m.root ? m.root.visible : true) ? 1 : 0;
    }
    this.times[this.head] = this.time;
    this.head = (this.head + 1) % this.cap;
    this.count = Math.min(this.count + 1, this.cap);
    // drop effect calls that fell out of the window (fires that still burn are kept)
    const t0 = this.time - KEEP;
    if (this.events.length > 256 && this.events[0].t < t0 - 1) {
      const now = this.time;
      const keep = this.events.filter((e) => e.t >= t0 || (e.c.k === 'fire' && e.t + e.c.seconds > now));
      this.events.length = 0;
      this.events.push(...keep);
    }
  }

  private oldest(): number {
    return (this.head - this.count + this.cap) % this.cap;
  }

  get start(): number {
    return this.count ? this.times[this.oldest()] : 0;
  }

  /** Applies the interpolated pose at time t to all parts (they must be world-space children). */
  apply(t: number): void {
    if (this.count === 0) return;
    // binary search over the ring
    let lo = 0;
    let hi = this.count - 1;
    const at = (k: number) => (this.oldest() + k) % this.cap;
    if (t <= this.times[at(0)]) hi = 0;
    else if (t >= this.times[at(hi)]) lo = hi;
    else {
      while (hi - lo > 1) {
        const mid = (lo + hi) >> 1;
        if (this.times[at(mid)] <= t) lo = mid;
        else hi = mid;
      }
    }
    const a = at(lo);
    const b = at(hi);
    const ta = this.times[a];
    const tb = this.times[b];
    const k = tb > ta ? Math.min(1, Math.max(0, (t - ta) / (tb - ta))) : 0;
    for (let i = 0; i < this.n; i += 1) {
      const g = this.model.parts[i].group;
      const oa = a * this.n * FRAME + i * FRAME;
      const ob = b * this.n * FRAME + i * FRAME;
      const d = this.data;
      g.position.set(d[oa] + (d[ob] - d[oa]) * k, d[oa + 1] + (d[ob + 1] - d[oa + 1]) * k, d[oa + 2] + (d[ob + 2] - d[oa + 2]) * k);
      _q.set(d[oa + 3], d[oa + 4], d[oa + 5], d[oa + 6]);
      _q2.set(d[ob + 3], d[ob + 4], d[ob + 5], d[ob + 6]);
      g.quaternion.copy(_q).slerp(_q2, k);
      g.visible = (k < 0.5 ? d[oa + 7] : d[ob + 7]) > 0.5;
    }
  }

  corePosition(out: THREE.Vector3): THREE.Vector3 {
    return out.copy(this.model.parts[this.core].group.position);
  }
}

export class ReplayPlayer {
  active = false;
  private rec: ReplayRecorder | null = null;
  private fx: Effects | null = null;
  private saved: Saved[] = [];
  private t = 0;
  private t0 = 0;
  private t1 = 0;
  private tCrash = 0;
  private next = 0;
  private savedRec: Effects['rec'] = null;
  private readonly crashPoint = new THREE.Vector3();
  private readonly dir = new THREE.Vector3();
  private readonly side = new THREE.Vector3();
  private readonly fixedCam = new THREE.Vector3();
  private readonly chaseCam = new THREE.Vector3();
  private readonly look = new THREE.Vector3();
  private scale = 30;
  private shot = 0;
  /** 0..1 progress for the UI */
  progress = 0;

  /**
   * @param tCrash recorder time of the crash
   * @param safeHeight returns the lowest allowed camera height at (x, z)
   */
  start(rec: ReplayRecorder, fx: Effects, scene: THREE.Object3D, tCrash: number, crashPoint: THREE.Vector3,
    crashVel: THREE.Vector3, scale: number, safeHeight: (x: number, z: number) => number): boolean {
    if (rec.duration < 1.5) return false;
    this.rec = rec;
    this.fx = fx;
    this.tCrash = tCrash;
    this.t0 = Math.max(rec.start, tCrash - 6);
    this.t1 = rec.time;
    this.t = this.t0;
    this.scale = scale;
    this.crashPoint.copy(crashPoint);
    this.dir.copy(crashVel).setY(0);
    if (this.dir.lengthSq() < 1) this.dir.set(0, 0, -1);
    this.dir.normalize();
    this.side.set(-this.dir.z, 0, this.dir.x);
    // fixed camera: ahead of and beside the impact, a little above the ground and roofs
    this.fixedCam.copy(crashPoint).addScaledVector(this.dir, scale * 2.2).addScaledVector(this.side, scale * 1.6);
    this.fixedCam.y = Math.max(crashPoint.y + scale * 0.45, safeHeight(this.fixedCam.x, this.fixedCam.z) + 4);

    // parts go to world space for the playback
    rec.model.root.updateMatrixWorld(true);
    this.saved = rec.model.parts.map((p) => ({
      obj: p.group,
      parent: p.group.parent,
      pos: p.group.position.clone(),
      quat: p.group.quaternion.clone(),
      visible: p.group.visible,
    }));
    for (const s of this.saved) scene.attach(s.obj);

    // effects restart from the recording
    this.savedRec = fx.rec;
    fx.rec = null;
    fx.clear();
    this.next = 0;
    const ev = rec.events;
    while (this.next < ev.length && ev[this.next].t < this.t0) {
      const e = ev[this.next];
      if (e.c.k === 'fire') {
        const left = e.c.seconds - (this.t0 - e.t);
        if (left > 0.5) fx.play(e.c, left);
      }
      this.next += 1;
    }
    this.shot = -1;
    this.active = true;
    this.progress = 0;
    rec.apply(this.t);
    return true;
  }

  /** Advances the playback; returns false when it has finished. */
  update(dt: number, cam: ReplayCamera, ground: (x: number, z: number) => number): boolean {
    if (!this.active || !this.rec || !this.fx) return false;
    // slow motion through the impact
    const nearImpact = this.t > this.tCrash - 0.5 && this.t < this.tCrash + 1.2;
    const speed = nearImpact ? 0.35 : 1;
    const step = dt * speed;
    this.t = Math.min(this.t1, this.t + step);
    const ev = this.rec.events;
    while (this.next < ev.length && ev[this.next].t <= this.t) {
      this.fx.play(ev[this.next].c);
      this.next += 1;
    }
    this.rec.apply(this.t);
    this.progress = (this.t - this.t0) / Math.max(0.01, this.t1 - this.t0);

    const focus = this.rec.corePosition(_v);
    const shot = this.t < this.tCrash - 1.6 ? 0 : 1;
    if (shot === 0) {
      // trailing shot from behind and to the side
      _p.copy(focus).addScaledVector(this.dir, -this.scale * 1.3).addScaledVector(this.side, this.scale * 0.7);
      _p.y += this.scale * 0.35;
      if (this.shot !== 0) this.chaseCam.copy(_p);
      else this.chaseCam.lerp(_p, 1 - Math.exp(-4 * dt));
      cam.position.copy(this.chaseCam);
    } else {
      cam.position.copy(this.fixedCam);
    }
    if (this.shot !== shot) this.look.copy(focus);
    else this.look.lerp(focus, 1 - Math.exp(-(shot === 1 ? 5 : 8) * dt));
    cam.target.copy(this.look);
    this.shot = shot;
    this.fx.update(step, ground);
    if (this.t >= this.t1) {
      this.stop();
      return false;
    }
    return true;
  }

  /** Ends the playback and puts every part back where the live simulation has it. */
  stop(): void {
    if (!this.active) return;
    this.active = false;
    for (const s of this.saved) {
      if (s.parent) s.parent.add(s.obj);
      s.obj.position.copy(s.pos);
      s.obj.quaternion.copy(s.quat);
      s.obj.visible = s.visible;
    }
    this.saved = [];
    if (this.fx) this.fx.rec = this.savedRec;
    this.rec = null;
  }
}

/** Matrix helper for a look-at camera pose. */
export function lookAtQuat(from: THREE.Vector3, to: THREE.Vector3, out: THREE.Quaternion): THREE.Quaternion {
  _m.lookAt(from, to, THREE.Object3D.DEFAULT_UP);
  return out.setFromRotationMatrix(_m);
}
