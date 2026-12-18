import * as THREE from 'three';
import type { Input } from './Input';
import type { GroundSample, World } from './World';

/**
 * A person on foot (multiplayer): walk around the apron, go to an aircraft and get in.
 * W/S walk, A/D turn, Shift runs. The same mesh is used for other players on foot.
 */

const WALK = 1.7;
const RUN = 5.5;
const TURN = 2.4;

function hashColor(name: string): number {
  let h = 2166136261;
  for (let i = 0; i < name.length; i += 1) h = Math.imul(h ^ name.charCodeAt(i), 16777619);
  const hues = [0x2f6fd6, 0xd6492f, 0x2fa35b, 0xd69a2f, 0x8a4fd6, 0x2fb7c4, 0xc42f86, 0x6b7a8f];
  return hues[(h >>> 0) % hues.length];
}

export class PersonMesh {
  readonly root = new THREE.Group();
  private readonly body = new THREE.Group();
  private readonly thighL: THREE.Object3D;
  private readonly thighR: THREE.Object3D;
  private readonly shinL: THREE.Object3D;
  private readonly shinR: THREE.Object3D;
  private readonly armL: THREE.Object3D;
  private readonly armR: THREE.Object3D;
  private readonly foreL: THREE.Object3D;
  private readonly foreR: THREE.Object3D;
  private phase = 0;

  constructor(name: string) {
    const std = (c: number, r = 0.8) => new THREE.MeshStandardMaterial({ color: c, roughness: r });
    const shirt = std(hashColor(name));
    const vest = new THREE.MeshStandardMaterial({ color: 0xd4ef2a, roughness: 0.55, emissive: 0x1d2400 });
    const refl = new THREE.MeshStandardMaterial({ color: 0xe8ecef, roughness: 0.25, metalness: 0.5, emissive: 0x303030 });
    const pants = std(0x232a36, 0.9);
    const skin = std(0xc99474, 0.7);
    const hair = std(0x2a1d14, 0.95);
    const shoe = std(0x151515, 0.6);
    const eye = new THREE.MeshBasicMaterial({ color: 0x1a1a1a });
    this.root.add(this.body);
    const add = (geo: THREE.BufferGeometry, m: THREE.Material, parent: THREE.Object3D, x: number, y: number, z: number) => {
      const o = new THREE.Mesh(geo, m);
      o.position.set(x, y, z);
      o.castShadow = true;
      parent.add(o);
      return o;
    };
    const pivot = (parent: THREE.Object3D, x: number, y: number, z = 0) => {
      const g = new THREE.Group();
      g.position.set(x, y, z);
      parent.add(g);
      return g;
    };
    // legs: thigh and shin with a knee, rounded shoe
    const leg = (x: number): [THREE.Object3D, THREE.Object3D] => {
      const th = pivot(this.body, x, 0.93);
      add(new THREE.CapsuleGeometry(0.075, 0.3, 4, 10), pants, th, 0, -0.21, 0);
      const sh = pivot(th, 0, -0.44);
      add(new THREE.CapsuleGeometry(0.062, 0.3, 4, 10), pants, sh, 0, -0.2, 0);
      const f = add(new THREE.CapsuleGeometry(0.055, 0.16, 4, 8), shoe, sh, 0, -0.43, -0.05);
      f.rotation.x = Math.PI / 2;
      f.scale.set(1.1, 1, 0.75);
      return [th, sh];
    };
    [this.thighL, this.shinL] = leg(-0.1);
    [this.thighR, this.shinR] = leg(0.1);
    // pelvis and torso (lathe: waist to shoulders), hi-vis vest with reflective bands
    const pel = add(new THREE.CapsuleGeometry(0.13, 0.08, 4, 12), pants, this.body, 0, 0.97, 0);
    pel.rotation.z = Math.PI / 2;
    pel.scale.set(1, 1, 0.75);
    const torsoProf = [
      new THREE.Vector2(0.0, 0),
      new THREE.Vector2(0.15, 0.0),
      new THREE.Vector2(0.15, 0.12),
      new THREE.Vector2(0.17, 0.28),
      new THREE.Vector2(0.19, 0.4),
      new THREE.Vector2(0.17, 0.47),
      new THREE.Vector2(0.06, 0.52),
      new THREE.Vector2(0.0, 0.52),
    ];
    const torso = add(new THREE.LatheGeometry(torsoProf, 14), shirt, this.body, 0, 1.0, 0);
    torso.scale.set(1.1, 1, 0.68);
    const vestProf = torsoProf.slice(1, 6).map((v) => new THREE.Vector2(v.x + 0.012, v.y));
    const vestM = add(new THREE.LatheGeometry(vestProf, 14), vest, this.body, 0, 1.0, 0);
    vestM.scale.set(1.1, 1, 0.68);
    for (const y of [1.14, 1.3]) {
      const band = add(new THREE.CylinderGeometry(0.178, 0.17, 0.035, 14, 1, true), refl, this.body, 0, y, 0);
      band.scale.set(1.12, 1, 0.7);
    }
    // neck, head with hair, eyes and nose
    add(new THREE.CylinderGeometry(0.045, 0.05, 0.08, 10), skin, this.body, 0, 1.55, 0);
    const head = pivot(this.body, 0, 1.67);
    add(new THREE.SphereGeometry(0.1, 16, 12), skin, head, 0, 0, 0).scale.set(0.9, 1.12, 1.0);
    add(new THREE.SphereGeometry(0.104, 16, 10, 0, Math.PI * 2, 0, Math.PI * 0.55), hair, head, 0, 0.02, 0.012).scale.set(0.92, 1.12, 1.02);
    for (const ex of [-0.035, 0.035]) add(new THREE.SphereGeometry(0.012, 6, 4), eye, head, ex, 0.015, -0.088);
    add(new THREE.ConeGeometry(0.016, 0.04, 6), skin, head, 0, -0.01, -0.1).rotation.x = -Math.PI / 2;
    // arms: upper arm, forearm with elbow, hand
    const arm = (x: number): [THREE.Object3D, THREE.Object3D] => {
      const up = pivot(this.body, x, 1.44);
      add(new THREE.CapsuleGeometry(0.052, 0.2, 4, 8), shirt, up, 0, -0.14, 0);
      const fo = pivot(up, 0, -0.29);
      add(new THREE.CapsuleGeometry(0.044, 0.18, 4, 8), shirt, fo, 0, -0.12, 0);
      add(new THREE.SphereGeometry(0.048, 8, 6), skin, fo, 0, -0.27, 0).scale.set(0.8, 1.15, 0.6);
      return [up, fo];
    };
    [this.armL, this.foreL] = arm(-0.235);
    [this.armR, this.foreR] = arm(0.235);
    this.armL.rotation.z = -0.06;
    this.armR.rotation.z = 0.06;
  }

  /** Walk cycle for the given ground speed (m/s). */
  animate(dt: number, speed: number): void {
    const v = Math.abs(speed);
    const s = Math.min(1, v / RUN);
    this.phase += dt * (2.2 + v * 2.0) * (speed < 0 ? -1 : 1);
    const amp = v < 0.05 ? 0 : 0.32 + s * 0.38;
    const a = Math.sin(this.phase);
    this.thighL.rotation.x = a * amp;
    this.thighR.rotation.x = -a * amp;
    // knees bend on the swing (leg moving forward)
    this.shinL.rotation.x = -Math.max(0, Math.cos(this.phase)) * amp * 1.3;
    this.shinR.rotation.x = -Math.max(0, -Math.cos(this.phase)) * amp * 1.3;
    this.armL.rotation.x = -a * amp * 0.8;
    this.armR.rotation.x = a * amp * 0.8;
    const elbow = -0.15 - s * 0.9;
    this.foreL.rotation.x = v < 0.05 ? -0.1 : elbow;
    this.foreR.rotation.x = v < 0.05 ? -0.1 : elbow;
    this.body.position.y = amp ? Math.abs(Math.cos(this.phase)) * 0.03 * (0.5 + s) : 0;
    this.body.rotation.x = s * 0.12;
  }

  dispose(): void {
    this.root.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) {
        m.geometry.dispose();
        (m.material as THREE.Material).dispose();
      }
    });
    this.root.removeFromParent();
  }
}

const _g: GroundSample = { height: 0, surface: 'ground' };

export class Walker {
  readonly mesh: PersonMesh;
  readonly pos = new THREE.Vector3();
  heading = 0; // forward = (sin, -cos)
  speed = 0;
  readonly quat = new THREE.Quaternion();
  /** first-person eye relative to the person, in its frame */
  static readonly EYE = new THREE.Vector3(0, 1.65, -0.15);
  private readonly world: World;

  constructor(world: World, name: string, at: THREE.Vector3, heading: number) {
    this.world = world;
    this.mesh = new PersonMesh(name);
    this.place(at, heading);
  }

  place(at: THREE.Vector3, heading: number): void {
    this.pos.copy(at);
    this.pos.y = this.world.ground(at.x, at.z, _g).height;
    this.heading = heading;
    this.speed = 0;
    this.sync(0);
  }

  update(dt: number, input: Input, blocked?: (x: number, z: number) => boolean): void {
    const fwdK = (input.isDown('KeyW') || input.isDown('ArrowUp') ? 1 : 0) - (input.isDown('KeyS') || input.isDown('ArrowDown') ? 1 : 0);
    const turnK = (input.isDown('KeyA') || input.isDown('ArrowLeft') ? 1 : 0) - (input.isDown('KeyD') || input.isDown('ArrowRight') ? 1 : 0);
    const fwdT = clampU(fwdK + input.walk.fwd);
    const turnT = clampU(turnK + input.walk.turn);
    const run = input.isDown('ShiftLeft') || input.isDown('ShiftRight') || input.walk.fwd > 0.9;
    const target = fwdT * (fwdT > 0 && run ? RUN : WALK);
    this.speed += (target - this.speed) * Math.min(1, dt * 8);
    if (Math.abs(this.speed) < 0.02) this.speed = 0;
    this.heading -= turnT * TURN * dt;
    const nx = this.pos.x + Math.sin(this.heading) * this.speed * dt;
    const nz = this.pos.z - Math.cos(this.heading) * this.speed * dt;
    const h = this.world.ground(nx, nz, _g).height;
    const wall = this.world.obstacleTop(nx, nz, this.pos.y + 0.6) > this.pos.y + 0.6;
    if (!wall && !(blocked && blocked(nx, nz)) && _g.surface !== 'water') {
      this.pos.set(nx, h, nz);
    } else {
      this.speed = 0;
    }
    this.sync(dt);
  }

  private sync(dt: number): void {
    this.quat.setFromAxisAngle(_up, -this.heading);
    this.mesh.root.position.copy(this.pos);
    this.mesh.root.quaternion.copy(this.quat);
    this.mesh.animate(dt, this.speed);
  }
}

const _up = new THREE.Vector3(0, 1, 0);
const clampU = (v: number) => Math.max(-1, Math.min(1, v));
