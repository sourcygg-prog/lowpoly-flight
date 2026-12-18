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
  private readonly legL: THREE.Object3D;
  private readonly legR: THREE.Object3D;
  private readonly armL: THREE.Object3D;
  private readonly armR: THREE.Object3D;
  private phase = 0;

  constructor(name: string) {
    const shirt = new THREE.MeshStandardMaterial({ color: hashColor(name), roughness: 0.8 });
    const vest = new THREE.MeshStandardMaterial({ color: 0xd8f238, roughness: 0.6, emissive: 0x222a00 });
    const pants = new THREE.MeshStandardMaterial({ color: 0x1e2430, roughness: 0.9 });
    const skin = new THREE.MeshStandardMaterial({ color: 0xd9a77f, roughness: 0.8 });
    const shoe = new THREE.MeshStandardMaterial({ color: 0x111111, roughness: 0.9 });
    const add = (geo: THREE.BufferGeometry, m: THREE.Material, parent: THREE.Object3D, x: number, y: number, z: number) => {
      const o = new THREE.Mesh(geo, m);
      o.position.set(x, y, z);
      o.castShadow = true;
      parent.add(o);
      return o;
    };
    const limb = (x: number, y: number) => {
      const g = new THREE.Group();
      g.position.set(x, y, 0);
      this.root.add(g);
      return g;
    };
    this.legL = limb(-0.12, 0.92);
    this.legR = limb(0.12, 0.92);
    for (const l of [this.legL, this.legR]) {
      add(new THREE.BoxGeometry(0.17, 0.86, 0.2), pants, l, 0, -0.43, 0);
      add(new THREE.BoxGeometry(0.18, 0.1, 0.3), shoe, l, 0, -0.88, -0.05);
    }
    add(new THREE.BoxGeometry(0.44, 0.6, 0.26), shirt, this.root, 0, 1.22, 0);
    add(new THREE.BoxGeometry(0.46, 0.34, 0.28), vest, this.root, 0, 1.3, 0);
    add(new THREE.SphereGeometry(0.13, 12, 10), skin, this.root, 0, 1.7, 0);
    // cap
    const cap = add(new THREE.CylinderGeometry(0.14, 0.14, 0.07, 12), pants, this.root, 0, 1.8, 0);
    cap.scale.set(1, 1, 1.15);
    this.armL = limb(-0.29, 1.48);
    this.armR = limb(0.29, 1.48);
    for (const a of [this.armL, this.armR]) {
      add(new THREE.BoxGeometry(0.12, 0.6, 0.14), shirt, a, 0, -0.3, 0);
      add(new THREE.SphereGeometry(0.06, 8, 6), skin, a, 0, -0.62, 0);
    }
  }

  /** Swings arms and legs for the given ground speed. */
  animate(dt: number, speed: number): void {
    const s = Math.min(1, Math.abs(speed) / RUN);
    this.phase += dt * (3 + Math.abs(speed) * 2.2) * Math.sign(speed || 1);
    const amp = speed === 0 ? 0 : 0.35 + s * 0.45;
    const a = Math.sin(this.phase) * amp;
    this.legL.rotation.x = a;
    this.legR.rotation.x = -a;
    this.armL.rotation.x = -a * 0.8;
    this.armR.rotation.x = a * 0.8;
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
