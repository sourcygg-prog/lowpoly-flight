import * as THREE from 'three';
import type { ModelPart } from './Aircraft';
import type { GroundProvider, GroundSample } from './World';

/**
 * Rigid-body simulation for separated aircraft parts.
 *
 * Each piece is one body with a scalar inertia and the part's hull points as contact
 * points. Contacts use one pass of sequential impulses per sub-step (restitution and
 * Coulomb friction) plus a positional correction, which is plenty for tumbling debris.
 * Bodies that come to rest are put to sleep and cost nothing.
 */

export interface WreckBody {
  part: ModelPart;
  group: THREE.Object3D;
  /** contact points relative to the group origin (the part pivot) */
  local: THREE.Vector3[];
  vel: THREE.Vector3;
  omega: THREE.Vector3;
  invI: number;
  radius: number;
  drag: number;
  sleeping: boolean;
  still: number;
  /** seconds spent in water (it floods and sinks) */
  wet: number;
  sunk: boolean;
  /** cooldown between impact callbacks */
  hitCd: number;
  trail: 'smoke' | 'fire' | null;
  inContact: boolean;
}

export interface WreckCallbacks {
  impact(point: THREE.Vector3, vel: THREE.Vector3, speed: number, body: WreckBody, surface: string): void;
  scrape(point: THREE.Vector3, speed: number, surface: string): void;
}

const _r = new THREE.Vector3();
const _p = new THREE.Vector3();
const _n = new THREE.Vector3();
const _vp = new THREE.Vector3();
const _vt = new THREE.Vector3();
const _rn = new THREE.Vector3();
const _tmp = new THREE.Vector3();
const _dq = new THREE.Quaternion();
const _sample: GroundSample = { height: 0, surface: 'ground' };
const MAX_STEP = 1 / 90;

export class Wreckage {
  readonly bodies: WreckBody[] = [];
  private readonly ground: GroundProvider;
  private readonly cb: WreckCallbacks;

  constructor(ground: GroundProvider, cb: WreckCallbacks) {
    this.ground = ground;
    this.cb = cb;
  }

  /** Hands a detached part (already in world space) to the simulation. */
  add(part: ModelPart, vel: THREE.Vector3, omega: THREE.Vector3, trail: WreckBody['trail'] = null): WreckBody {
    const local = part.collider.hull.map((h) => h.clone().sub(part.pivot));
    if (local.length === 0) local.push(new THREE.Vector3());
    let radius = 0.5;
    for (const l of local) radius = Math.max(radius, l.length());
    const rg = Math.max(0.4, radius * 0.45);
    const flat = part.def.role === 'wing' || part.def.role === 'stab' || part.def.role === 'fin';
    const b: WreckBody = {
      part,
      group: part.group,
      local,
      vel: vel.clone(),
      omega: omega.clone(),
      invI: 1 / (rg * rg),
      radius,
      drag: flat ? 0.006 : part.def.role === 'gear' ? 0.0015 : 0.0025,
      sleeping: false,
      still: 0,
      wet: 0,
      sunk: false,
      hitCd: 0,
      trail,
      inContact: false,
    };
    this.bodies.push(b);
    return b;
  }

  update(dt: number): void {
    if (dt <= 0) return;
    const n = Math.ceil(dt / MAX_STEP);
    const h = dt / n;
    for (const b of this.bodies) {
      if (b.sleeping) continue;
      for (let i = 0; i < n && !b.sleeping; i += 1) this.step(b, h);
    }
  }

  private step(b: WreckBody, dt: number): void {
    const g = b.group;
    const pos = g.position;
    b.hitCd -= dt;

    // gravity and air drag (flat panels flutter down slower)
    b.vel.y -= 9.81 * dt;
    const sp = b.vel.length();
    b.vel.multiplyScalar(Math.exp(-b.drag * sp * dt));
    b.omega.multiplyScalar(Math.exp(-0.25 * dt));

    // water: the piece floats briefly, floods, then sinks out of sight
    this.ground.ground(pos.x, pos.z, _sample, _n);
    const surfaceH = _sample.height;
    if (_sample.surface === 'water' && pos.y < surfaceH + b.radius * 0.3) {
      b.wet += dt;
      const depth = Math.min(1, (surfaceH + b.radius * 0.3 - pos.y) / Math.max(0.5, b.radius));
      const lift = b.wet < 6 + b.radius ? 1.6 : 0.75;
      b.vel.y += 9.81 * lift * depth * dt;
      b.vel.multiplyScalar(Math.exp(-2.2 * dt));
      b.omega.multiplyScalar(Math.exp(-2 * dt));
      if (pos.y < surfaceH - b.radius - 2) {
        b.sunk = true;
        b.sleeping = true;
        g.visible = false;
        return;
      }
      this.integrate(b, dt);
      return;
    }

    this.integrate(b, dt);

    // early-out: nothing can touch while the bounding sphere is clear of ground and roofs
    const roof = this.ground.obstacleNear ? this.ground.obstacleNear(pos.x, pos.z) : -Infinity;
    if (pos.y - b.radius > Math.max(surfaceH, roof) + 0.5) {
      b.inContact = false;
      b.still = 0;
      return;
    }

    let maxPen = 0;
    let contacts = 0;
    b.inContact = false;
    for (const l of b.local) {
      _r.copy(l).applyQuaternion(g.quaternion);
      _p.copy(pos).add(_r);
      let top = -Infinity;
      if (roof > _p.y - 1 && this.ground.obstacleTop) top = this.ground.obstacleTop(_p.x, _p.z, _p.y);
      let pen: number;
      let surface: string;
      if (top > _p.y && top - _p.y > 2.5) {
        // ran into a wall: bounce back once; the ground below still holds the piece
        const hs = Math.hypot(b.vel.x, b.vel.z);
        if (hs > 2) {
          if (b.hitCd <= 0) this.hit(b, _p, hs, 'building');
          pos.x -= b.vel.x * dt * 1.5;
          pos.z -= b.vel.z * dt * 1.5;
          b.vel.x *= -0.15;
          b.vel.z *= -0.15;
        }
      }
      if (top > _p.y && top - _p.y <= 2.5) {
        pen = top - _p.y;
        _n.set(0, 1, 0);
        surface = 'building';
      } else {
        this.ground.ground(_p.x, _p.z, _sample, _n);
        pen = _sample.height - _p.y;
        surface = _sample.surface;
        if (pen <= 0 || surface === 'water') continue;
      }
      contacts += 1;
      b.inContact = true;
      maxPen = Math.max(maxPen, pen);
      _vp.crossVectors(b.omega, _r).add(b.vel);
      const vn = _vp.dot(_n);
      if (vn >= 0) continue;
      if (-vn > 9 && b.hitCd <= 0) this.hit(b, _p, -vn, surface);
      _rn.crossVectors(_r, _n);
      const k = 1 + b.invI * _rn.lengthSq();
      const e = -vn > 3 ? 0.22 : 0;
      const j = (-(1 + e) * vn) / k;
      b.vel.addScaledVector(_n, j);
      b.omega.addScaledVector(_rn, j * b.invI);
      // Coulomb friction along the sliding direction
      _vp.crossVectors(b.omega, _r).add(b.vel);
      _vt.copy(_vp).addScaledVector(_n, -_vp.dot(_n));
      const vt = _vt.length();
      if (vt > 1e-4) {
        _vt.multiplyScalar(1 / vt);
        _tmp.crossVectors(_r, _vt);
        const kt = 1 + b.invI * _tmp.lengthSq();
        const mu = surface === 'runway' ? 0.45 : 0.6;
        const jt = Math.min(mu * j, vt / kt);
        b.vel.addScaledVector(_vt, -jt);
        b.omega.addScaledVector(_tmp, -jt * b.invI);
        if (vt > 6) this.cb.scrape(_p, vt, surface);
      }
    }
    if (contacts > 0) {
      pos.y += maxPen * 0.6;
      b.omega.multiplyScalar(Math.exp(-1.5 * dt));
      if (b.vel.lengthSq() < 0.09 && b.omega.lengthSq() < 0.09) {
        b.still += dt;
        if (b.still > 1) {
          b.sleeping = true;
          b.vel.set(0, 0, 0);
          b.omega.set(0, 0, 0);
        }
      } else {
        b.still = 0;
      }
    }
  }

  private integrate(b: WreckBody, dt: number): void {
    const g = b.group;
    g.position.addScaledVector(b.vel, dt);
    const w = b.omega.length();
    if (w > 1e-6) {
      _dq.setFromAxisAngle(_tmp.copy(b.omega).multiplyScalar(1 / w), w * dt);
      g.quaternion.premultiply(_dq).normalize();
    }
  }

  private hit(b: WreckBody, p: THREE.Vector3, speed: number, surface: string): void {
    b.hitCd = 0.35;
    this.cb.impact(p, b.vel, speed, b, surface);
  }

  /** The largest piece still around (camera focus after a break-up). */
  main(): WreckBody | null {
    let best: WreckBody | null = null;
    for (const b of this.bodies) {
      if (b.sunk) continue;
      if (!best || b.part.collider.mass > best.part.collider.mass) best = b;
    }
    return best;
  }

  get awake(): number {
    let n = 0;
    for (const b of this.bodies) if (!b.sleeping) n += 1;
    return n;
  }

  /** Drops the bodies of these parts; returns their groups. */
  remove(parts: readonly ModelPart[]): Set<THREE.Object3D> {
    const set = new Set(parts);
    const groups = new Set<THREE.Object3D>();
    for (let i = this.bodies.length - 1; i >= 0; i -= 1) {
      const b = this.bodies[i];
      if (set.has(b.part)) {
        b.group.visible = true;
        groups.add(b.group);
        this.bodies.splice(i, 1);
      }
    }
    return groups;
  }

  /** Drops all bodies (the model reattaches the parts on reset). */
  clear(): void {
    for (const b of this.bodies) b.group.visible = true;
    this.bodies.length = 0;
  }
}
