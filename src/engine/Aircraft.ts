import * as THREE from 'three';
import type { GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import type { AircraftConfig } from './AircraftConfig';
import { PART_DEFS, hullPoints, type Anchors, type PartCollider, type PartDef } from './Damage';
import { DEG } from './math';

const AXIS_X = new THREE.Vector3(1, 0, 0);
const _q = new THREE.Quaternion();
const _v = new THREE.Vector3();
const _m = new THREE.Matrix4();

interface Anim {
  obj: THREE.Object3D;
  rest: THREE.Quaternion;
  part: ModelPart;
}

/** One separable structural piece of the model. */
export interface ModelPart {
  def: PartDef;
  group: THREE.Group;
  /** pivot (centroid) in the body frame */
  pivot: THREE.Vector3;
  collider: PartCollider;
  /** bounding radius around the pivot */
  radius: number;
  /** axis-aligned bounds in the body frame (collision box) */
  bounds: THREE.Box3;
  detached: boolean;
  /** representative body colour for fragments */
  color: THREE.Color;
}

const GEAR_NAMES = ['gear_front', 'gear_main_l', 'gear_main_r'] as const;

/** What the model needs to pose itself (the local flight physics, or a remote player). */
export interface PoseSource {
  renderPose(outPos: THREE.Vector3, outQuat: THREE.Quaternion): void;
  readonly deflection: { pitch: number; roll: number; yaw: number };
  readonly flapsDeg: number;
  readonly gearPos: number;
  readonly spool: number;
  readonly abLevel: number;
}

/**
 * Visual aircraft built from the Blender export, split into structural parts.
 *
 * Every animated node carries its hinge as the local X axis (see blender_scripts/common.py),
 * so a deflection is q = q_rest * axisAngle(X, angle). Parts are groups placed at their
 * centroid; separated parts are handed to the wreckage simulation and reattached on reset.
 */
export class AircraftModel {
  readonly root = new THREE.Group();
  readonly cfg: AircraftConfig;
  readonly gearPoints: { name: string; p: THREE.Vector3 }[] = [];
  readonly cockpitEye = new THREE.Vector3();
  readonly parts: ModelPart[] = [];
  private readonly byId = new Map<string, ModelPart>();
  private readonly anims = new Map<string, Anim>();
  private readonly afterburners: { obj: THREE.Object3D; part: ModelPart }[] = [];
  private fanAngle = 0;
  private time = 0;

  constructor(gltf: Pick<GLTF, 'scene'>, cfg: AircraftConfig, envMap: THREE.Texture | null) {
    this.cfg = cfg;
    const scene = gltf.scene;
    scene.updateMatrixWorld(true);
    this.prepareMaterials(scene, envMap);

    const eye = scene.getObjectByName('cam_cockpit');
    if (eye) this.cockpitEye.copy(eye.position);

    // gear contact points (before any re-parenting; scene is the body frame)
    const box = new THREE.Box3();
    const c = new THREE.Vector3();
    for (const n of GEAR_NAMES) {
      const obj = scene.getObjectByName(n);
      if (!obj) throw new Error(`${cfg.model}: missing ${n}`);
      box.setFromObject(obj, true);
      box.getCenter(c);
      this.gearPoints.push({ name: n, p: new THREE.Vector3(c.x, box.min.y, c.z) });
    }
    this.split(scene, PART_DEFS[cfg.id] ?? []);
  }

  private prepareMaterials(scene: THREE.Object3D, envMap: THREE.Texture | null): void {
    scene.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) return;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      mats.forEach((m, i) => {
        const std = m as THREE.MeshStandardMaterial;
        let rep: THREE.Material | null = null;
        if (std.name.startsWith('Afterburner')) {
          rep = new THREE.MeshBasicMaterial({
            color: std.emissive.clone().multiplyScalar(std.name.endsWith('Core') ? 1.0 : 0.85),
            transparent: true,
            opacity: std.name.endsWith('Core') ? 0.9 : 0.55,
            blending: THREE.AdditiveBlending,
            depthWrite: false,
            side: THREE.DoubleSide,
          });
          mesh.castShadow = false;
          mesh.receiveShadow = false;
        } else if (std.name.startsWith('Nav_')) {
          rep = new THREE.MeshBasicMaterial({ color: std.emissive.clone() });
        } else {
          // the Blender export carries smooth normals with hard edges where they belong
          std.flatShading = false;
          if (envMap) {
            std.envMap = envMap;
            std.envMapIntensity = 0.55 + std.metalness * 0.6;
          }
          std.needsUpdate = true;
        }
        if (rep) {
          rep.name = std.name;
          if (Array.isArray(mesh.material)) mesh.material[i] = rep;
          else mesh.material = rep;
        }
      });
    });
  }

  /** Assigns every triangle / named node to a structural part and builds the part groups. */
  private split(scene: THREE.Object3D, defs: PartDef[]): void {
    const core = defs.find((d) => d.role === 'core') ?? { id: 'fuselage', label: 'FUSELAGE', role: 'core' as const, side: 0 as const, strength: 7 };
    const all = defs.includes(core) ? defs : [...defs, core];
    const anchors: Anchors = { nodes: new Map() };
    for (const d of all) {
      for (const n of d.nodes ?? []) {
        const o = scene.getObjectByName(n);
        if (o) anchors.nodes.set(n, o.getWorldPosition(new THREE.Vector3()));
      }
    }
    // node subtree -> part
    const nodePart = new Map<THREE.Object3D, PartDef>();
    for (const d of all) {
      for (const n of d.nodes ?? []) {
        const o = scene.getObjectByName(n);
        if (o) nodePart.set(o, d);
      }
    }
    const ownerOf = (o: THREE.Object3D): PartDef | null => {
      for (let p: THREE.Object3D | null = o; p && p !== scene; p = p.parent) {
        const d = nodePart.get(p);
        if (d) return d;
      }
      return null;
    };

    interface Piece { mesh: THREE.Mesh; idx: number[] }
    const pieces = new Map<string, Piece[]>();
    const verts = new Map<string, THREE.Vector3[]>();
    const colors = new Map<string, THREE.Color>();
    for (const d of all) {
      pieces.set(d.id, []);
      verts.set(d.id, []);
    }
    const meshes: THREE.Mesh[] = [];
    scene.traverse((o) => {
      if ((o as THREE.Mesh).isMesh) meshes.push(o as THREE.Mesh);
    });
    const a = new THREE.Vector3();
    const b = new THREE.Vector3();
    const cc = new THREE.Vector3();
    for (const mesh of meshes) {
      const geo = mesh.geometry;
      const pos = geo.getAttribute('position') as THREE.BufferAttribute;
      const index = geo.getIndex();
      const nTri = (index ? index.count : pos.count) / 3;
      const fixed = ownerOf(mesh);
      const lists = new Map<string, number[]>();
      const mw = mesh.matrixWorld;
      const vi = (k: number) => (index ? index.getX(k) : k);
      for (let t = 0; t < nTri; t += 1) {
        const i0 = vi(t * 3);
        const i1 = vi(t * 3 + 1);
        const i2 = vi(t * 3 + 2);
        a.fromBufferAttribute(pos, i0).applyMatrix4(mw);
        b.fromBufferAttribute(pos, i1).applyMatrix4(mw);
        cc.fromBufferAttribute(pos, i2).applyMatrix4(mw);
        let d = fixed;
        if (!d) {
          const x = (a.x + b.x + cc.x) / 3;
          const y = (a.y + b.y + cc.y) / 3;
          const z = (a.z + b.z + cc.z) / 3;
          d = all.find((p) => p.test && p.test(x, y, z, anchors)) ?? core;
        }
        let l = lists.get(d.id);
        if (!l) {
          l = [];
          lists.set(d.id, l);
        }
        l.push(i0, i1, i2);
        const vs = verts.get(d.id) as THREE.Vector3[];
        if (vs.length < 6000) vs.push(a.clone(), b.clone(), cc.clone());
      }
      for (const [id, idx] of lists) {
        (pieces.get(id) as Piece[]).push({ mesh, idx });
        const mat = (Array.isArray(mesh.material) ? mesh.material[0] : mesh.material) as THREE.MeshStandardMaterial;
        if (!colors.has(id) && mat.color && !(mat as THREE.Material).name.startsWith('Afterburner')) colors.set(id, mat.color.clone());
      }
    }

    for (const d of all) {
      const ps = pieces.get(d.id) as Piece[];
      const vs = verts.get(d.id) as THREE.Vector3[];
      const nodeObjs = (d.nodes ?? []).map((n) => scene.getObjectByName(n)).filter((o): o is THREE.Object3D => !!o);
      if (!ps.length && !nodeObjs.length) continue;
      const pivot = new THREE.Vector3();
      if (vs.length) {
        for (const v of vs) pivot.add(v);
        pivot.divideScalar(vs.length);
      } else {
        for (const o of nodeObjs) pivot.add(o.getWorldPosition(_v));
        pivot.divideScalar(nodeObjs.length);
      }
      const group = new THREE.Group();
      group.name = `part_${d.id}`;
      group.position.copy(pivot);
      this.root.add(group);
      group.updateMatrixWorld(true);
      const inv = new THREE.Matrix4().makeTranslation(-pivot.x, -pivot.y, -pivot.z);
      for (const pc of ps) {
        const src = pc.mesh;
        // node-owned meshes move with their node (re-parented below)
        if (ownerOf(src) && nodeObjs.some((o) => o === src || isAncestor(o, src))) continue;
        const g = new THREE.BufferGeometry();
        for (const [k, attr] of Object.entries(src.geometry.attributes)) g.setAttribute(k, attr);
        g.setIndex(pc.idx);
        g.computeBoundingSphere();
        const m = new THREE.Mesh(g, src.material);
        m.castShadow = src.castShadow;
        m.receiveShadow = src.receiveShadow;
        m.matrixAutoUpdate = false;
        m.matrix.multiplyMatrices(inv, src.matrixWorld);
        group.add(m);
      }
      for (const o of nodeObjs) group.attach(o);
      let radius = 0;
      for (const v of vs) radius = Math.max(radius, v.distanceTo(pivot));
      const hull = d.role === 'gear' ? boxCorners(vs, pivot) : hullPoints(vs.length ? vs : [pivot.clone()], d.role === 'core' ? 24 : 16);
      const box = new THREE.Box3().setFromPoints(vs.length ? vs : [pivot]);
      const size = box.getSize(new THREE.Vector3());
      const part: ModelPart = {
        def: d,
        group,
        pivot,
        radius: Math.max(radius, 0.5),
        bounds: box.clone(),
        detached: false,
        color: colors.get(d.id) ?? new THREE.Color(0x6a6e70),
        collider: {
          id: d.id,
          label: d.label,
          role: d.role,
          side: d.side,
          strength: d.strength,
          lift: d.lift ?? 0,
          thrust: d.thrust ?? 0,
          hull,
          center: pivot.clone(),
          carries: d.carries ?? [],
          mass: Math.max(size.x * size.y * size.z, 0.2),
        },
      };
      this.parts.push(part);
      this.byId.set(d.id, part);
    }
    // normalise mass shares
    const total = this.parts.reduce((s, p) => s + p.collider.mass, 0);
    for (const p of this.parts) p.collider.mass /= total;

    // animated nodes, rest pose captured after re-parenting
    const names = [
      'aileron_l', 'aileron_r', 'elevator_l', 'elevator_r', 'rudder', 'rudder_l', 'rudder_r',
      'flap_l', 'flap_r', ...GEAR_NAMES, 'fan_1', 'fan_2', 'fan_3', 'fan_4',
    ];
    for (const n of names) {
      const obj = this.root.getObjectByName(n);
      const part = obj ? this.partOf(obj) : null;
      if (obj && part) this.anims.set(n, { obj, rest: obj.quaternion.clone(), part });
    }
    for (const n of ['afterburner_l', 'afterburner_r']) {
      const obj = this.root.getObjectByName(n);
      const part = obj ? this.partOf(obj) : null;
      if (obj && part) {
        obj.visible = false;
        this.afterburners.push({ obj, part });
      }
    }
  }

  private partOf(o: THREE.Object3D): ModelPart | null {
    for (let p: THREE.Object3D | null = o; p; p = p.parent) {
      const part = this.parts.find((x) => x.group === p);
      if (part) return part;
    }
    return null;
  }

  colliders(): PartCollider[] {
    return this.parts.map((p) => p.collider);
  }

  part(id: string): ModelPart | undefined {
    return this.byId.get(id);
  }

  /** Detaches a part into world space and returns it (null if already gone). */
  detach(id: string, scene: THREE.Object3D): ModelPart | null {
    const p = this.byId.get(id);
    if (!p || p.detached) return null;
    p.detached = true;
    this.root.updateMatrixWorld(true);
    p.group.visible = true;
    if (p.def.role === 'gear') {
      for (const a of this.anims.values()) if (a.part === p) a.obj.visible = true;
    }
    for (const ab of this.afterburners) if (ab.part === p) ab.obj.visible = false;
    scene.attach(p.group);
    return p;
  }

  /** Puts every separated part back (flight reset). */
  reassemble(): void {
    for (const p of this.parts) {
      p.detached = false;
      this.root.add(p.group);
      p.group.position.copy(p.pivot);
      p.group.quaternion.identity();
      p.group.scale.set(1, 1, 1);
      p.group.visible = true;
    }
    for (const a of this.anims.values()) {
      a.obj.quaternion.copy(a.rest);
      a.obj.visible = true;
    }
  }

  private rot(name: string, angle: number): void {
    const a = this.anims.get(name);
    if (!a || a.part.detached) return;
    a.obj.quaternion.copy(a.rest).multiply(_q.setFromAxisAngle(AXIS_X, angle));
  }

  update(phys: PoseSource, dt: number): void {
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
      const a = this.anims.get(g);
      if (!a || a.part.detached) continue;
      this.rot(g, fold);
      a.obj.visible = phys.gearPos > 0.02;
    }

    if (this.cfg.fanRate > 0) {
      this.fanAngle = (this.fanAngle + phys.spool * this.cfg.fanRate * dt) % (Math.PI * 2);
      for (let i = 1; i <= 4; i += 1) this.rot(`fan_${i}`, this.fanAngle * (i % 2 ? 1 : 1.03));
    }

    const ab = phys.abLevel;
    for (let i = 0; i < this.afterburners.length; i += 1) {
      const { obj: o, part } = this.afterburners[i];
      o.visible = ab > 0.02 && !part.detached;
      if (!o.visible) continue;
      const flick = 0.92 + 0.08 * Math.sin(this.time * 47 + i * 2.1) + 0.05 * Math.sin(this.time * 113 + i);
      o.scale.set(0.8 + 0.2 * ab, 0.8 + 0.2 * ab, (0.35 + 0.75 * ab) * flick);
    }
  }

  /** World position of a body-frame point on the intact aircraft. */
  worldPoint(p: THREE.Vector3, out: THREE.Vector3): THREE.Vector3 {
    this.root.updateMatrixWorld();
    return out.copy(p).applyMatrix4(_m.copy(this.root.matrixWorld));
  }

  dispose(): void {
    this.root.removeFromParent();
  }
}

/** Eight corners of the bounding box, pulled 15 % toward the centre (compact parts like gear legs). */
function boxCorners(vs: THREE.Vector3[], pivot: THREE.Vector3): THREE.Vector3[] {
  if (!vs.length) return [pivot.clone()];
  const box = new THREE.Box3().setFromPoints(vs);
  const c = box.getCenter(new THREE.Vector3());
  const out: THREE.Vector3[] = [];
  for (let i = 0; i < 8; i += 1) {
    const p = new THREE.Vector3(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z);
    out.push(p.lerp(c, 0.15));
  }
  return out;
}

function isAncestor(a: THREE.Object3D, o: THREE.Object3D): boolean {
  for (let p: THREE.Object3D | null = o.parent; p; p = p.parent) if (p === a) return true;
  return false;
}
