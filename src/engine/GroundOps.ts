import * as THREE from 'three';
import type { Objective } from './Career';
import type { FlightPhysics } from './FlightPhysics';
import type { Input } from './Input';
import { clamp } from './math';
import type { Terrain } from './Terrain';

/**
 * Departure from the stand, like at a real airport: you first drive the tow tractor to
 * the aircraft's nose gear, the tow bar connects, you tow the aircraft out onto the
 * apron, release the tractor, and then taxi the aircraft yourself.
 *
 *  - tractor: simple car model (W/S or arrows: throttle and brake/reverse, A/D: steer)
 *  - towing: the nose gear follows the tow bar, the main gear follows the nose gear
 *    (a trailer), so the aircraft swings realistically behind the tractor
 *  - a bouncing arrow and the objective list show what to do next; E releases the tow
 *    bar once the aircraft is out of the stand, SKIP does the whole thing automatically
 */

export type GroundPhase = 'drive' | 'tow' | 'done';

const BAR = 4.0; // tow bar length, metres
const TUG_LEN = 5.2;

function tractor(): THREE.Group {
  const g = new THREE.Group();
  const yellow = new THREE.MeshStandardMaterial({ color: 0xf2b705, roughness: 0.6, metalness: 0.1 });
  const dark = new THREE.MeshStandardMaterial({ color: 0x24272b, roughness: 0.8 });
  const glass = new THREE.MeshStandardMaterial({ color: 0x223744, roughness: 0.2, metalness: 0.5 });
  const stripe = new THREE.MeshStandardMaterial({ color: 0x111111, roughness: 0.7 });
  const box = (w: number, h: number, d: number, m: THREE.Material, x: number, y: number, z: number) => {
    const b = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m);
    b.position.set(x, y, z);
    b.castShadow = true;
    g.add(b);
    return b;
  };
  // low chassis, cab at the back, bumpers; forward is -z
  box(2.4, 0.7, TUG_LEN, yellow, 0, 0.75, 0);
  box(2.3, 0.15, TUG_LEN - 0.2, stripe, 0, 1.12, 0);
  box(1.9, 1.1, 1.5, yellow, 0, 1.75, 1.2);
  box(1.8, 0.7, 0.05, glass, 0, 1.9, 0.43);
  box(0.05, 0.7, 1.3, glass, 0.95, 1.9, 1.2);
  box(0.05, 0.7, 1.3, glass, -0.95, 1.9, 1.2);
  box(2.5, 0.35, 0.25, dark, 0, 0.55, -TUG_LEN / 2);
  box(2.5, 0.35, 0.25, dark, 0, 0.55, TUG_LEN / 2);
  // beacon
  const bea = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.12, 0.2, 10), new THREE.MeshBasicMaterial({ color: 0xff8a00 }));
  bea.position.set(0, 2.4, 1.2);
  bea.name = 'beacon';
  g.add(bea);
  for (const [x, z] of [[-1.15, -1.7], [1.15, -1.7], [-1.15, 1.7], [1.15, 1.7]]) {
    const w = new THREE.Mesh(new THREE.CylinderGeometry(0.5, 0.5, 0.45, 16), dark);
    w.rotation.z = Math.PI / 2;
    w.position.set(x, 0.5, z);
    w.castShadow = true;
    g.add(w);
  }
  // tow bar (shown when connected), from the hitch at the back
  const bar = new THREE.Mesh(new THREE.BoxGeometry(0.15, 0.15, BAR), new THREE.MeshStandardMaterial({ color: 0xd9d9d9, roughness: 0.4, metalness: 0.6 }));
  bar.position.set(0, 0.6, TUG_LEN / 2 + BAR / 2);
  bar.name = 'bar';
  bar.visible = false;
  g.add(bar);
  return g;
}

function arrow(): THREE.Group {
  const g = new THREE.Group();
  const m = new THREE.MeshBasicMaterial({ color: 0x4fd1ff, transparent: true, opacity: 0.9, depthTest: false });
  const cone = new THREE.Mesh(new THREE.ConeGeometry(1.2, 2.4, 16), m);
  cone.rotation.x = Math.PI;
  cone.renderOrder = 10;
  g.add(cone);
  const ring = new THREE.Mesh(new THREE.TorusGeometry(2.2, 0.15, 8, 32), m);
  ring.rotation.x = Math.PI / 2;
  ring.name = 'ring';
  ring.renderOrder = 10;
  g.add(ring);
  return g;
}

export class GroundOps {
  readonly root = new THREE.Group();
  readonly tug: THREE.Group;
  phase: GroundPhase = 'drive';
  private readonly marker: THREE.Group;
  private speed = 0;
  private heading: number; // radians, forward = (sin, -cos)
  private steer = 0;
  private readonly terrain: Terrain;
  private readonly nose: THREE.Vector3; // nose gear, aircraft local
  private readonly main: THREE.Vector3; // main gear centre, aircraft local
  private yOff = 0;
  private readonly start = new THREE.Vector3();
  private time = 0;
  private message = '';
  private canRelease = false;

  constructor(terrain: Terrain, gear: { name: string; p: THREE.Vector3 }[], p: FlightPhysics) {
    this.terrain = terrain;
    this.root.name = 'GroundOps';
    const front = gear.find((g) => g.name === 'gear_front');
    const mains = gear.filter((g) => g.name.startsWith('gear_main'));
    this.nose = front ? front.p.clone() : new THREE.Vector3(0, 0, -10);
    this.main = mains.length ? mains.reduce((a, g) => a.add(g.p), new THREE.Vector3()).multiplyScalar(1 / mains.length) : new THREE.Vector3();
    this.nose.y = 0;
    this.main.y = 0;
    this.yOff = p.pos.y - terrain.height(p.pos.x, p.pos.z);
    this.start.copy(p.pos);
    this.tug = tractor();
    this.root.add(this.tug);
    this.marker = arrow();
    this.root.add(this.marker);
    // the tractor waits beside the stand, ahead and to the right of the nose
    const f = this.fwd(p);
    const r = new THREE.Vector3(-f.z, 0, f.x);
    const n = this.world(p, this.nose);
    const tp = n.clone().addScaledVector(f, 22).addScaledVector(r, 14);
    this.tug.position.set(tp.x, terrain.height(tp.x, tp.z), tp.z);
    this.heading = Math.atan2(-r.x, r.z); // facing left, across the aircraft's path
    this.tug.rotation.y = -this.heading;
  }

  private fwd(p: FlightPhysics): THREE.Vector3 {
    return new THREE.Vector3(0, 0, -1).applyQuaternion(p.quat).setY(0).normalize();
  }

  private world(p: FlightPhysics, local: THREE.Vector3): THREE.Vector3 {
    return local.clone().applyQuaternion(p.quat).add(p.pos).setY(0);
  }

  /** Where the tow bar hooks up: in front of the nose gear. */
  private dockPoint(p: FlightPhysics): THREE.Vector3 {
    return this.world(p, this.nose).addScaledVector(this.fwd(p), BAR + TUG_LEN / 2);
  }

  takeMessage(): string {
    const m = this.message;
    this.message = '';
    return m;
  }

  objectives(): Objective[] {
    const st = (k: number): Objective['state'] => {
      const i = this.phase === 'drive' ? 0 : this.phase === 'tow' ? (this.canRelease ? 2 : 1) : 3;
      return k < i ? 'done' : k === i ? 'active' : 'todo';
    };
    return [
      { text: 'Drive the tractor to the nose gear (W A S D)', state: st(0) },
      { text: 'Tow the aircraft out of the stand', state: st(1) },
      { text: 'Release the tow bar (E)', state: st(2) },
    ];
  }

  /** Target for the marker and compass. */
  target(p: FlightPhysics): THREE.Vector3 {
    return this.phase === 'drive' ? this.dockPoint(p) : this.towGoalV.clone();
  }

  private readonly towGoalV = new THREE.Vector3();

  /** Release (E) or skip. Returns true when control goes to the aircraft. */
  release(force = false): boolean {
    if (this.phase === 'done') return true;
    if (!force && !(this.phase === 'tow' && this.canRelease)) return false;
    this.phase = 'done';
    this.marker.visible = false;
    (this.tug.getObjectByName('bar') as THREE.Object3D).visible = false;
    this.message = 'TOW BAR RELEASED · START ENGINES (I) AND TAXI';
    return true;
  }

  /** Tows the aircraft straight out automatically (the SKIP button). */
  skip(p: FlightPhysics): void {
    const f = this.fwd(p);
    for (let i = 0; i < 70; i += 1) this.towTo(p, this.world(p, this.nose).addScaledVector(f, 1 + BAR));
    this.placeTugAtBar(p);
    this.release(true);
  }

  update(dt: number, input: Input, p: FlightPhysics, paused: boolean): void {
    this.time += dt;
    const bob = Math.sin(this.time * 4) * 0.5;
    const beacon = this.tug.getObjectByName('beacon') as THREE.Mesh;
    (beacon.material as THREE.MeshBasicMaterial).color.setHex(Math.sin(this.time * 9) > 0 ? 0xff8a00 : 0x5a2a00);
    if (this.phase === 'done' || paused) {
      this.marker.visible = this.phase !== 'done';
      return;
    }
    // ---- tractor driving
    const up = input.isDown('KeyW') || input.isDown('ArrowUp');
    const dn = input.isDown('KeyS') || input.isDown('ArrowDown');
    const lt = input.isDown('KeyA') || input.isDown('ArrowLeft');
    const rt = input.isDown('KeyD') || input.isDown('ArrowRight');
    const towing = this.phase === 'tow';
    const vmax = towing ? 3.5 : 9;
    const acc = towing ? 1.0 : 3.0;
    if (up) this.speed = Math.min(vmax, this.speed + acc * dt);
    else if (dn) this.speed = Math.max(-3, this.speed - acc * 1.6 * dt);
    else this.speed *= Math.exp(-1.6 * dt);
    if (Math.abs(this.speed) < 0.02 && !up && !dn) this.speed = 0;
    const steerT = (lt ? 1 : 0) - (rt ? 1 : 0);
    this.steer += (steerT * 0.6 - this.steer) * clamp(dt * 4, 0, 1);
    // bicycle model, wheelbase 3.4 m
    this.heading -= (this.speed / 3.4) * Math.tan(this.steer) * dt;
    const fx = Math.sin(this.heading);
    const fz = -Math.cos(this.heading);
    this.tug.position.x += fx * this.speed * dt;
    this.tug.position.z += fz * this.speed * dt;
    this.tug.position.y = this.terrain.height(this.tug.position.x, this.tug.position.z);
    this.tug.rotation.y = -this.heading;

    const hitch = this.tug.position.clone().setY(0).addScaledVector(new THREE.Vector3(fx, 0, fz), -TUG_LEN / 2);
    if (this.phase === 'drive') {
      const d = this.dockPoint(p);
      this.marker.position.set(d.x, this.terrain.height(d.x, d.z) + 6 + bob, d.z);
      this.marker.visible = true;
      // close enough with either end: connect and line up behind the nose gear
      const front = this.tug.position.clone().setY(0).addScaledVector(new THREE.Vector3(fx, 0, fz), TUG_LEN / 2);
      const nose = this.world(p, this.nose).addScaledVector(this.fwd(p), BAR);
      if (Math.min(hitch.distanceTo(nose), front.distanceTo(nose), this.tug.position.clone().setY(0).distanceTo(d)) < 4.5) {
        this.phase = 'tow';
        this.speed = 0;
        this.placeTugAtBar(p);
        (this.tug.getObjectByName('bar') as THREE.Object3D).visible = true;
        this.message = 'TOW BAR CONNECTED · DRIVE FORWARD TO TOW (W)';
        const f = this.fwd(p);
        this.towGoalV.copy(this.start).setY(0).addScaledVector(f, 65);
      }
      return;
    }
    // ---- towing: the nose gear follows the tow bar
    this.towTo(p, hitch);
    const g = this.towGoalV;
    this.marker.position.set(g.x, this.terrain.height(g.x, g.z) + 6 + bob, g.z);
    this.marker.visible = !this.canRelease;
    const moved = this.world(p, this.nose).distanceTo(this.start.clone().setY(0));
    if (!this.canRelease && (moved > 45 || this.world(p, this.nose).distanceTo(g) < 15)) {
      this.canRelease = true;
      this.message = 'OUT OF THE STAND · STOP AND PRESS E TO RELEASE';
    }
  }

  /** Moves the aircraft as a trailer: nose gear to `hitch` (tow bar length away), mains follow. */
  private towTo(p: FlightPhysics, hitch: THREE.Vector3): void {
    const n0 = this.world(p, this.nose);
    const m0 = this.world(p, this.main);
    const toN = n0.clone().sub(hitch);
    const len = toN.length();
    const n1 = len > 1e-3 ? hitch.clone().addScaledVector(toN, BAR / len) : n0;
    const L = this.nose.distanceTo(this.main);
    const dir = n1.clone().sub(m0).normalize();
    const m1 = n1.clone().addScaledVector(dir, -L);
    // new heading: forward along dir; origin from the main gear point
    const yaw = Math.atan2(-dir.x, -dir.z);
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
    const mainW = this.main.clone().applyQuaternion(q);
    const o = m1.clone().sub(mainW.setY(0));
    o.y = this.terrain.height(o.x, o.z) + this.yOff;
    p.prevPos.copy(p.pos);
    p.prevQuat.copy(p.quat);
    p.pos.copy(o);
    p.quat.copy(q);
    p.vel.set(0, 0, 0);
    p.omega.set(0, 0, 0);
  }

  private placeTugAtBar(p: FlightPhysics): void {
    const f = this.fwd(p);
    const c = this.world(p, this.nose).addScaledVector(f, BAR + TUG_LEN / 2);
    this.tug.position.set(c.x, this.terrain.height(c.x, c.z), c.z);
    this.heading = Math.atan2(f.x, -f.z);
    this.tug.rotation.y = -this.heading;
  }

  dispose(): void {
    this.root.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) m.geometry.dispose();
    });
    this.root.removeFromParent();
  }
}
