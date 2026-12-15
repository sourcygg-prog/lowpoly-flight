import * as THREE from 'three';

/**
 * Crash effects: fire, smoke, sparks, debris shards and water spray.
 *
 * Everything is drawn with four pooled InstancedMeshes (one draw call each) of opaque,
 * flat-shaded low-poly shapes. Particles live in flat typed arrays; dead ones are
 * swap-removed so the instance count always equals the live count.
 */

export type GroundHeight = (x: number, z: number) => number;

/** One recorded effect call (vectors and colours are copies). */
export type FxCall =
  | { k: 'fire'; obj: THREE.Object3D | null; local: THREE.Vector3; size: number; seconds: number; fire: number; smoke: number }
  | { k: 'explosion'; at: THREE.Vector3; vel: THREE.Vector3; size: number; color: THREE.Color }
  | { k: 'sparks'; at: THREE.Vector3; vel: THREE.Vector3; n: number; spread: number }
  | { k: 'scrape'; at: THREE.Vector3; speed: number; dt: number; surface: string }
  | { k: 'splash'; at: THREE.Vector3; vel: THREE.Vector3; size: number }
  | { k: 'trail'; at: THREE.Vector3; vel: THREE.Vector3; dt: number; dark: boolean };

interface PoolOpts {
  count: number;
  geometry: THREE.BufferGeometry;
  material: THREE.Material;
  /** bounce off the ground (sparks, shards) instead of passing through it */
  collide: boolean;
}

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _s = new THREE.Vector3();
const _p = new THREE.Vector3();
const _e = new THREE.Euler();
const _c = new THREE.Color();
const _c2 = new THREE.Color();

class Pool {
  readonly mesh: THREE.InstancedMesh;
  readonly max: number;
  n = 0;
  private readonly pos: Float32Array;
  private readonly vel: Float32Array;
  private readonly rot: Float32Array;
  /** age, life, size0, size1, gravity factor, drag */
  private readonly prm: Float32Array;
  private readonly c0: Float32Array;
  private readonly c1: Float32Array;
  private readonly collide: boolean;
  /** stretch along velocity (sparks) */
  stretch = 0;

  constructor(o: PoolOpts) {
    this.max = o.count;
    this.mesh = new THREE.InstancedMesh(o.geometry, o.material, o.count);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(o.count * 3), 3);
    this.mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
    this.mesh.count = 0;
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = false;
    this.mesh.receiveShadow = false;
    this.pos = new Float32Array(o.count * 3);
    this.vel = new Float32Array(o.count * 3);
    this.rot = new Float32Array(o.count * 3);
    this.prm = new Float32Array(o.count * 6);
    this.c0 = new Float32Array(o.count * 3);
    this.c1 = new Float32Array(o.count * 3);
    this.collide = o.collide;
  }

  spawn(
    x: number, y: number, z: number,
    vx: number, vy: number, vz: number,
    life: number, size0: number, size1: number, gravity: number, drag: number,
    col0: THREE.Color, col1: THREE.Color,
  ): void {
    // when full, recycle the oldest-looking slot (cheap: overwrite a random one)
    const i = this.n < this.max ? this.n++ : (Math.random() * this.max) | 0;
    const i3 = i * 3;
    this.pos[i3] = x; this.pos[i3 + 1] = y; this.pos[i3 + 2] = z;
    this.vel[i3] = vx; this.vel[i3 + 1] = vy; this.vel[i3 + 2] = vz;
    this.rot[i3] = Math.random() * 6.28; this.rot[i3 + 1] = Math.random() * 6.28; this.rot[i3 + 2] = (Math.random() - 0.5) * 8;
    const i6 = i * 6;
    this.prm[i6] = 0; this.prm[i6 + 1] = life; this.prm[i6 + 2] = size0; this.prm[i6 + 3] = size1;
    this.prm[i6 + 4] = gravity; this.prm[i6 + 5] = drag;
    this.c0[i3] = col0.r; this.c0[i3 + 1] = col0.g; this.c0[i3 + 2] = col0.b;
    this.c1[i3] = col1.r; this.c1[i3 + 1] = col1.g; this.c1[i3 + 2] = col1.b;
  }

  private kill(i: number): void {
    const last = --this.n;
    if (i === last) return;
    const i3 = i * 3;
    const l3 = last * 3;
    for (let k = 0; k < 3; k += 1) {
      this.pos[i3 + k] = this.pos[l3 + k];
      this.vel[i3 + k] = this.vel[l3 + k];
      this.rot[i3 + k] = this.rot[l3 + k];
      this.c0[i3 + k] = this.c0[l3 + k];
      this.c1[i3 + k] = this.c1[l3 + k];
    }
    for (let k = 0; k < 6; k += 1) this.prm[i * 6 + k] = this.prm[last * 6 + k];
  }

  update(dt: number, ground: GroundHeight): void {
    const { pos, vel, rot, prm } = this;
    const colors = this.mesh.instanceColor as THREE.InstancedBufferAttribute;
    const carr = colors.array as Float32Array;
    let i = 0;
    while (i < this.n) {
      const i3 = i * 3;
      const i6 = i * 6;
      const age = (prm[i6] += dt);
      const life = prm[i6 + 1];
      if (age >= life) {
        this.kill(i);
        continue;
      }
      const drag = Math.exp(-prm[i6 + 5] * dt);
      vel[i3] *= drag;
      vel[i3 + 1] = vel[i3 + 1] * drag - 9.81 * prm[i6 + 4] * dt;
      vel[i3 + 2] *= drag;
      pos[i3] += vel[i3] * dt;
      pos[i3 + 1] += vel[i3 + 1] * dt;
      pos[i3 + 2] += vel[i3 + 2] * dt;
      rot[i3 + 1] += rot[i3 + 2] * dt;
      if (this.collide) {
        const h = ground(pos[i3], pos[i3 + 2]);
        if (pos[i3 + 1] < h) {
          pos[i3 + 1] = h;
          if (vel[i3 + 1] < 0) vel[i3 + 1] *= -0.3;
          vel[i3] *= 0.6;
          vel[i3 + 2] *= 0.6;
          rot[i3 + 2] *= 0.5;
        }
      }
      const k = age / life;
      const size = prm[i6 + 2] + (prm[i6 + 3] - prm[i6 + 2]) * k;
      _p.set(pos[i3], pos[i3 + 1], pos[i3 + 2]);
      if (this.stretch > 0) {
        const sp = Math.hypot(vel[i3], vel[i3 + 1], vel[i3 + 2]);
        _s.set(size, size, size * (1 + sp * this.stretch));
        _m.lookAt(_p, _s.set(_p.x - vel[i3], _p.y - vel[i3 + 1], _p.z - vel[i3 + 2]), THREE.Object3D.DEFAULT_UP);
        _q.setFromRotationMatrix(_m);
        _s.set(size, size, size * (1 + sp * this.stretch));
      } else {
        _q.setFromEuler(_e.set(rot[i3], rot[i3 + 1], 0));
        _s.set(size, size, size);
      }
      _m.compose(_p, _q, _s);
      this.mesh.setMatrixAt(i, _m);
      _c.setRGB(this.c0[i3], this.c0[i3 + 1], this.c0[i3 + 2]).lerp(_c2.setRGB(this.c1[i3], this.c1[i3 + 1], this.c1[i3 + 2]), k);
      carr[i3] = _c.r; carr[i3 + 1] = _c.g; carr[i3 + 2] = _c.b;
      i += 1;
    }
    this.mesh.count = this.n;
    if (this.n > 0) {
      this.mesh.instanceMatrix.clearUpdateRanges();
      this.mesh.instanceMatrix.addUpdateRange(0, this.n * 16);
      this.mesh.instanceMatrix.needsUpdate = true;
      colors.clearUpdateRanges();
      colors.addUpdateRange(0, this.n * 3);
      colors.needsUpdate = true;
    }
  }

  clear(): void {
    this.n = 0;
    this.mesh.count = 0;
  }
}

/** A continuous source attached to a wreck piece (or a fixed point). */
interface Emitter {
  obj: THREE.Object3D | null;
  local: THREE.Vector3;
  pos: THREE.Vector3;
  fire: number;
  smoke: number;
  size: number;
  until: number;
  acc: number;
}

// palette: fire from pale yellow to deep red, smoke from near-black to ash grey
const FIRE_HOT = new THREE.Color('#FFD27A');
const FIRE_MID = new THREE.Color('#F28A1E');
const FIRE_END = new THREE.Color('#8A2A12');
const SMOKE_DARK = new THREE.Color('#47494C');
const SMOKE_END = new THREE.Color('#A3A5A8');
const SMOKE_LIGHT = new THREE.Color('#9A9B9D');
const SPARK_A = new THREE.Color('#FFE9A8');
const SPARK_B = new THREE.Color('#F59E0B');
const SPRAY_A = new THREE.Color('#E8EEF2');
const SPRAY_B = new THREE.Color('#B9C6CF');
const DUST_A = new THREE.Color('#8C7F68');
const DUST_B = new THREE.Color('#A79B86');

export class Effects {
  readonly group = new THREE.Group();
  private readonly puff: Pool;
  private readonly fire: Pool;
  private readonly spark: Pool;
  private readonly shard: Pool;
  private readonly emitters: Emitter[] = [];
  private time = 0;
  /** 0.5 on low quality, 1 otherwise */
  density = 1;
  /** receives every effect call (crash replay recording) */
  rec: ((call: FxCall) => void) | null = null;

  constructor() {
    this.group.name = 'Effects';
    const puffGeo = new THREE.IcosahedronGeometry(1, 0);
    const fireGeo = new THREE.OctahedronGeometry(1, 0);
    const sparkGeo = new THREE.BoxGeometry(0.12, 0.12, 0.5);
    const shardGeo = new THREE.TetrahedronGeometry(1, 0);
    shardGeo.scale(1, 0.25, 0.7);
    this.puff = new Pool({ count: 520, geometry: puffGeo, material: new THREE.MeshLambertMaterial({ flatShading: true }), collide: false });
    this.fire = new Pool({ count: 260, geometry: fireGeo, material: new THREE.MeshBasicMaterial(), collide: false });
    this.spark = new Pool({ count: 260, geometry: sparkGeo, material: new THREE.MeshBasicMaterial(), collide: true });
    this.spark.stretch = 0.05;
    this.shard = new Pool({ count: 220, geometry: shardGeo, material: new THREE.MeshLambertMaterial({ flatShading: true }), collide: true });
    this.group.add(this.puff.mesh, this.fire.mesh, this.spark.mesh, this.shard.mesh);
  }

  /** Long-burning fire (and smoke) attached to an object, e.g. a wreck piece. */
  attachFire(obj: THREE.Object3D | null, local: THREE.Vector3, size: number, seconds: number, fire = 1, smoke = 1): void {
    this.rec?.({ k: 'fire', obj, local: local.clone(), size, seconds, fire, smoke });
    if (this.emitters.length > 24) this.emitters.shift();
    this.emitters.push({ obj, local: local.clone(), pos: new THREE.Vector3(), fire, smoke, size, until: this.time + seconds, acc: 0 });
  }

  /** Fire ball, smoke column, sparks and debris shards for an impact. */
  explosion(at: THREE.Vector3, vel: THREE.Vector3, size: number, debrisColor: THREE.Color): void {
    this.rec?.({ k: 'explosion', at: at.clone(), vel: vel.clone(), size, color: debrisColor.clone() });
    const d = this.density * Math.min(1.5, Math.max(0.2, size / 10));
    const nFire = Math.round(40 * d);
    for (let i = 0; i < nFire; i += 1) {
      const r = rnd3(size * 0.9);
      this.fire.spawn(at.x + r.x * 0.3, at.y + Math.abs(r.y) * 0.2, at.z + r.z * 0.3,
        vel.x * 0.15 + r.x, vel.y * 0.05 + Math.abs(r.y) * 0.8 + 2, vel.z * 0.15 + r.z,
        0.8 + Math.random() * 1.1, size * (0.18 + Math.random() * 0.12), size * 0.05, -0.15, 1.6,
        Math.random() < 0.5 ? FIRE_HOT : FIRE_MID, FIRE_END);
    }
    const nSmoke = Math.round(22 * d);
    for (let i = 0; i < nSmoke; i += 1) {
      const r = rnd3(size * 0.35);
      this.puff.spawn(at.x + r.x, at.y + Math.abs(r.y), at.z + r.z,
        vel.x * 0.08 + r.x * 0.5, 3 + Math.random() * 5, vel.z * 0.08 + r.z * 0.5,
        5 + Math.random() * 5, size * 0.12, size * (0.45 + Math.random() * 0.25), -0.05, 0.5,
        SMOKE_DARK, SMOKE_END);
    }
    this.sparks(at, vel, Math.round(30 * d), 22);
    const nShard = Math.round(36 * d);
    _c.copy(debrisColor);
    for (let i = 0; i < nShard; i += 1) {
      const r = rnd3(18);
      const sz = 0.25 + Math.random() * Math.min(1.4, size * 0.08);
      this.shard.spawn(at.x, at.y + 0.5, at.z,
        vel.x * 0.55 + r.x, Math.abs(r.y) + 4, vel.z * 0.55 + r.z,
        6 + Math.random() * 6, sz, sz, 1, 0.25,
        i % 4 === 0 ? SMOKE_DARK : _c, i % 4 === 0 ? SMOKE_DARK : _c);
    }
  }

  sparkBurst(at: THREE.Vector3, vel: THREE.Vector3, n: number, spread: number): void {
    this.rec?.({ k: 'sparks', at: at.clone(), vel: vel.clone(), n, spread });
    this.sparks(at, vel, n, spread);
  }

  private sparks(at: THREE.Vector3, vel: THREE.Vector3, n: number, spread: number): void {
    for (let i = 0; i < n; i += 1) {
      const r = rnd3(spread);
      this.spark.spawn(at.x, at.y + 0.2, at.z,
        vel.x * 0.6 + r.x, Math.abs(r.y) * 0.6 + 2, vel.z * 0.6 + r.z,
        0.35 + Math.random() * 0.5, 0.9, 0.5, 1, 0.8, SPARK_A, SPARK_B);
    }
  }

  /** Sparks and dust from metal sliding on the ground (dt < 0: always emit, used by replays). */
  scrape(at: THREE.Vector3, speed: number, dt: number, surface: string): void {
    if (dt >= 0 && Math.random() > dt * 45 * this.density) return;
    this.rec?.({ k: 'scrape', at: at.clone(), speed, dt: -1, surface });
    const paved = surface === 'runway';
    const vx = (Math.random() - 0.5) * 6;
    const vz = (Math.random() - 0.5) * 6;
    if (paved || Math.random() < 0.3) {
      this.spark.spawn(at.x, at.y + 0.1, at.z, vx, 1 + Math.random() * 3, vz, 0.25 + Math.random() * 0.3, 0.8, 0.4, 1, 0.5, SPARK_A, SPARK_B);
    }
    if (!paved || Math.random() < 0.4) {
      this.puff.spawn(at.x, at.y + 0.3, at.z, vx * 0.3, 1 + Math.random(), vz * 0.3, 1.5 + Math.random() * 1.5,
        0.6, 2.5 + Math.min(speed, 60) * 0.04, 0.05, 1.2, paved ? SMOKE_END : DUST_A, paved ? SMOKE_LIGHT : DUST_B);
    }
  }

  /** Water spray from an impact or a ditching. */
  splash(at: THREE.Vector3, vel: THREE.Vector3, size: number): void {
    this.rec?.({ k: 'splash', at: at.clone(), vel: vel.clone(), size });
    const n = Math.round(60 * this.density);
    for (let i = 0; i < n; i += 1) {
      const r = rnd3(size * 0.6);
      this.puff.spawn(at.x + r.x * 0.3, at.y, at.z + r.z * 0.3,
        vel.x * 0.25 + r.x, 6 + Math.random() * size * 0.9, vel.z * 0.25 + r.z,
        1.4 + Math.random() * 1.4, size * 0.1, size * 0.22, 0.9, 0.6, SPRAY_A, SPRAY_B);
    }
  }

  /** Thin smoke trail from a damaged or separated engine. */
  trail(at: THREE.Vector3, vel: THREE.Vector3, dt: number, dark = true): void {
    if (dt >= 0 && Math.random() > dt * 30 * this.density) return;
    this.rec?.({ k: 'trail', at: at.clone(), vel: vel.clone(), dt: -1, dark });
    this.puff.spawn(at.x, at.y, at.z, vel.x * 0.05, vel.y * 0.05 + 0.5, vel.z * 0.05, 3 + Math.random() * 2,
      0.8, 4 + Math.random() * 2, -0.02, 0.4, dark ? SMOKE_DARK : SMOKE_LIGHT, SMOKE_END);
  }

  /** Re-issues a recorded call (replay). */
  play(c: FxCall, timeLeft = -1): void {
    switch (c.k) {
      case 'fire': if (timeLeft !== 0) this.attachFire(c.obj, c.local, c.size, timeLeft > 0 ? timeLeft : c.seconds, c.fire, c.smoke); break;
      case 'explosion': this.explosion(c.at, c.vel, c.size, c.color); break;
      case 'sparks': this.sparkBurst(c.at, c.vel, c.n, c.spread); break;
      case 'scrape': this.scrape(c.at, c.speed, c.dt, c.surface); break;
      case 'splash': this.splash(c.at, c.vel, c.size); break;
      case 'trail': this.trail(c.at, c.vel, c.dt, c.dark); break;
    }
  }

  /** Stops emitters attached to any of these objects. */
  detachFrom(objs: Set<THREE.Object3D>): void {
    for (let i = this.emitters.length - 1; i >= 0; i -= 1) if (this.emitters[i].obj && objs.has(this.emitters[i].obj as THREE.Object3D)) this.emitters.splice(i, 1);
  }

  update(dt: number, ground: GroundHeight): void {
    this.time += dt;
    for (let i = this.emitters.length - 1; i >= 0; i -= 1) {
      const em = this.emitters[i];
      const left = em.until - this.time;
      if (left <= 0) {
        this.emitters.splice(i, 1);
        continue;
      }
      if (em.obj) em.pos.copy(em.local).applyMatrix4(em.obj.matrixWorld);
      else em.pos.copy(em.local);
      // fires die down over their last third
      const k = Math.min(1, left / 12) * this.density;
      em.acc += dt * k;
      const step = 1 / 26;
      while (em.acc > step) {
        em.acc -= step;
        const s = em.size;
        if (Math.random() < em.fire) {
          const r = rnd3(s * 0.5);
          this.fire.spawn(em.pos.x + r.x * 0.5, em.pos.y, em.pos.z + r.z * 0.5,
            r.x * 0.2, 2 + Math.random() * s * 0.6, r.z * 0.2,
            0.7 + Math.random() * 0.7, s * (0.38 + Math.random() * 0.25), s * 0.1, -0.2, 1.2,
            Math.random() < 0.4 ? FIRE_HOT : FIRE_MID, FIRE_END);
        }
        if (Math.random() < em.smoke * 0.55) {
          const r = rnd3(s * 0.3);
          this.puff.spawn(em.pos.x + r.x, em.pos.y + s * 0.4, em.pos.z + r.z,
            1.5 + r.x * 0.2, 4 + Math.random() * 3, -0.8 + r.z * 0.2,
            7 + Math.random() * 6, s * 0.25, s * (1.1 + Math.random() * 0.6), -0.03, 0.25,
            SMOKE_DARK, SMOKE_END);
        }
      }
    }
    this.puff.update(dt, ground);
    this.fire.update(dt, ground);
    this.spark.update(dt, ground);
    this.shard.update(dt, ground);
  }

  /** Live particle count (debug). */
  get count(): number {
    return this.puff.n + this.fire.n + this.spark.n + this.shard.n;
  }

  clear(): void {
    this.emitters.length = 0;
    this.puff.clear();
    this.fire.clear();
    this.spark.clear();
    this.shard.clear();
  }
}

const _r = new THREE.Vector3();
function rnd3(scale: number): THREE.Vector3 {
  do {
    _r.set(Math.random() * 2 - 1, Math.random() * 2 - 1, Math.random() * 2 - 1);
  } while (_r.lengthSq() > 1);
  return _r.multiplyScalar(scale);
}
