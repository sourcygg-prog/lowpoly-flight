import * as THREE from 'three';
import type { GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import type { AircraftConfig } from './AircraftConfig';
import type { FlightPhysics } from './FlightPhysics';
import { DEG } from './math';

const AXIS_X = new THREE.Vector3(1, 0, 0);
const _q = new THREE.Quaternion();

interface Part {
  obj: THREE.Object3D;
  rest: THREE.Quaternion;
}

const GEAR_NAMES = ['gear_front', 'gear_main_l', 'gear_main_r'] as const;

/**
 * Visual aircraft built from the Blender export. Every animated node carries its hinge
 * as the local X axis (see blender_scripts/common.py), so a deflection is always
 * q = q_rest * axisAngle(X, angle).
 */
export class AircraftModel {
  readonly root = new THREE.Group();
  readonly cfg: AircraftConfig;
  readonly gearPoints: { name: string; p: THREE.Vector3 }[] = [];
  readonly cockpitEye = new THREE.Vector3();
  private readonly parts = new Map<string, Part>();
  private readonly afterburners: THREE.Object3D[] = [];
  private fanAngle = 0;
  private time = 0;

  constructor(gltf: GLTF, cfg: AircraftConfig, envMap: THREE.Texture | null) {
    this.cfg = cfg;
    const scene = gltf.scene;
    this.root.add(scene);
    scene.updateMatrixWorld(true);

    scene.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) return;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      mats.forEach((m, i) => {
        const std = m as THREE.MeshStandardMaterial;
        if (std.name.startsWith('Afterburner')) {
          const flame = new THREE.MeshBasicMaterial({
            color: std.emissive.clone().multiplyScalar(std.name.endsWith('Core') ? 1.0 : 0.85),
            transparent: true,
            opacity: std.name.endsWith('Core') ? 0.9 : 0.55,
            blending: THREE.AdditiveBlending,
            depthWrite: false,
            side: THREE.DoubleSide,
          });
          mesh.castShadow = false;
          mesh.receiveShadow = false;
          if (Array.isArray(mesh.material)) mesh.material[i] = flame;
          else mesh.material = flame;
          return;
        }
        if (std.name.startsWith('Nav_')) {
          const lamp = new THREE.MeshBasicMaterial({ color: std.emissive.clone() });
          if (Array.isArray(mesh.material)) mesh.material[i] = lamp;
          else mesh.material = lamp;
          return;
        }
        std.flatShading = true;
        if (envMap) {
          std.envMap = envMap;
          std.envMapIntensity = 0.55 + std.metalness * 0.6;
        }
        std.needsUpdate = true;
      });
    });

    const names = [
      'aileron_l', 'aileron_r', 'elevator_l', 'elevator_r', 'rudder', 'rudder_l', 'rudder_r',
      'flap_l', 'flap_r', ...GEAR_NAMES, 'fan_1', 'fan_2', 'fan_3', 'fan_4',
    ];
    for (const n of names) {
      const obj = scene.getObjectByName(n);
      if (obj) this.parts.set(n, { obj, rest: obj.quaternion.clone() });
    }
    for (const n of ['afterburner_l', 'afterburner_r']) {
      const obj = scene.getObjectByName(n);
      if (obj) {
        obj.visible = false;
        this.afterburners.push(obj);
      }
    }

    const box = new THREE.Box3();
    const c = new THREE.Vector3();
    for (const n of GEAR_NAMES) {
      const part = this.parts.get(n);
      if (!part) throw new Error(`${cfg.model}: missing ${n}`);
      box.setFromObject(part.obj, true);
      box.getCenter(c);
      this.gearPoints.push({ name: n, p: new THREE.Vector3(c.x, box.min.y, c.z) });
    }
    const eye = scene.getObjectByName('cam_cockpit');
    if (eye) this.cockpitEye.copy(eye.position);
  }

  private rot(name: string, angle: number): void {
    const p = this.parts.get(name);
    if (!p) return;
    p.obj.quaternion.copy(p.rest).multiply(_q.setFromAxisAngle(AXIS_X, angle));
  }

  update(phys: FlightPhysics, dt: number): void {
    phys.renderPose(this.root.position, this.root.quaternion);
    this.time += dt;
    const d = this.cfg.deflection;
    const def = phys.deflection;
    this.rot('elevator_l', (-def.pitch * d.elevator + def.roll * d.stabRoll) * DEG);
    this.rot('elevator_r', (-def.pitch * d.elevator - def.roll * d.stabRoll) * DEG);
    this.rot('aileron_l', def.roll * d.aileron * DEG);
    this.rot('aileron_r', -def.roll * d.aileron * DEG);
    for (const r of ['rudder', 'rudder_l', 'rudder_r']) this.rot(r, def.yaw * d.rudder * DEG);
    this.rot('flap_l', phys.flapsDeg * DEG);
    this.rot('flap_r', phys.flapsDeg * DEG);

    const fold = (1 - phys.gearPos) * 90 * DEG;
    for (const g of GEAR_NAMES) {
      this.rot(g, fold);
      const part = this.parts.get(g);
      if (part) part.obj.visible = phys.gearPos > 0.02;
    }

    if (this.cfg.fanRate > 0) {
      this.fanAngle = (this.fanAngle + phys.spool * this.cfg.fanRate * dt) % (Math.PI * 2);
      for (let i = 1; i <= 4; i += 1) this.rot(`fan_${i}`, this.fanAngle * (i % 2 ? 1 : 1.03));
    }

    const ab = phys.abLevel;
    for (let i = 0; i < this.afterburners.length; i += 1) {
      const o = this.afterburners[i];
      o.visible = ab > 0.02;
      if (!o.visible) continue;
      const flick = 0.92 + 0.08 * Math.sin(this.time * 47 + i * 2.1) + 0.05 * Math.sin(this.time * 113 + i);
      o.scale.set(0.8 + 0.2 * ab, 0.8 + 0.2 * ab, (0.35 + 0.75 * ab) * flick);
    }
  }

  dispose(): void {
    this.root.removeFromParent();
  }
}
