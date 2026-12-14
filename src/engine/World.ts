import * as THREE from 'three';
import type { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { Terrain, type TerrainMeta } from './Terrain';
import { DEG } from './math';

export interface Airport {
  id: string;
  name: string;
  /** Runway centre in three.js world coordinates (metres). */
  position: [number, number, number];
  headingDeg: number;
  runwayLength: number;
  runwayWidth: number;
  elevation: number;
  designator: string;
  kind: string;
  forward: [number, number, number];
}

export type Surface = 'runway' | 'ground' | 'water';

export interface GroundSample {
  height: number;
  surface: Surface;
}

export interface GroundProvider {
  ground(x: number, z: number, out: GroundSample, normal?: THREE.Vector3): GroundSample;
}

/** Runway surface sits 3 cm above the exactly flat plateau (see generate_map.py). */
const RUNWAY_LIFT = 0.03;

export class World implements GroundProvider {
  readonly root: THREE.Object3D;
  readonly airports: Airport[];
  readonly terrain: Terrain;
  private readonly rwy: { ap: Airport; fx: number; fz: number; halfL: number; halfW: number }[];
  private readonly riverBounds: { minX: number; maxX: number; minZ: number; maxZ: number }[];

  private constructor(root: THREE.Object3D, airports: Airport[], terrain: Terrain) {
    this.root = root;
    this.airports = airports;
    this.terrain = terrain;
    this.rwy = airports.map((ap) => ({
      ap,
      fx: Math.sin(ap.headingDeg * DEG),
      fz: -Math.cos(ap.headingDeg * DEG),
      halfL: ap.runwayLength / 2 + 60,
      halfW: ap.runwayWidth / 2 + 2,
    }));
    this.riverBounds = terrain.meta.rivers.map((rv) => {
      const xs = rv.points.map((p) => p[0]);
      const zs = rv.points.map((p) => p[2]);
      const m = rv.halfWidth;
      return { minX: Math.min(...xs) - m, maxX: Math.max(...xs) + m, minZ: Math.min(...zs) - m, maxZ: Math.max(...zs) + m };
    });
  }

  static async load(loader: GLTFLoader, base: string, onProgress: (f: number) => void): Promise<World> {
    const parts = [0, 0, 0];
    const report = () => onProgress((parts[0] * 0.8 + parts[1] * 0.1 + parts[2] * 0.1));
    const fetchJson = async <T>(url: string, slot: number): Promise<T> => {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
      const data = (await res.json()) as T;
      parts[slot] = 1;
      report();
      return data;
    };
    const [gltf, airports, meta] = await Promise.all([
      loader.loadAsync(`${base}world_map.glb`, (e) => {
        if (e.total) {
          parts[0] = e.loaded / e.total;
          report();
        }
      }),
      fetchJson<Airport[]>(`${base}airports.json`, 1),
      fetchJson<TerrainMeta>(`${base}terrain.json`, 2),
    ]);
    const hres = await fetch(`${base}${meta.heightFile}`);
    if (!hres.ok) throw new Error(`${meta.heightFile}: HTTP ${hres.status}`);
    const heights = new Float32Array(await hres.arrayBuffer());
    const world = new World(gltf.scene, airports, new Terrain(meta, heights));
    world.prepareMaterials();
    return world;
  }

  private prepareMaterials(): void {
    this.root.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) return;
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      if (!mesh.geometry.attributes.normal) mesh.geometry.computeVertexNormals();
      for (const m of mats) {
        const name = m.name;
        if (name.startsWith('Light_')) {
          const src = m as THREE.MeshStandardMaterial;
          const basic = new THREE.MeshBasicMaterial({ color: src.emissive.clone(), fog: true });
          basic.name = name;
          mesh.material = basic;
          continue;
        }
        const std = m as THREE.MeshStandardMaterial;
        std.flatShading = true;
        if (name === 'Pavement') {
          std.polygonOffset = true;
          std.polygonOffsetFactor = -2;
          std.polygonOffsetUnits = -2;
        } else if (name === 'Marking') {
          std.polygonOffset = true;
          std.polygonOffsetFactor = -4;
          std.polygonOffsetUnits = -4;
        } else if (name === 'Water') {
          std.transparent = true;
          std.opacity = 0.84;
          std.roughness = 0.2;
          std.metalness = 0.0;
          std.polygonOffset = true;
          std.polygonOffsetFactor = -1;
          std.polygonOffsetUnits = -2;
          std.depthWrite = true;
        }
        std.needsUpdate = true;
      }
      const n = mesh.name;
      mesh.receiveShadow = n.startsWith('Terrain') || n.startsWith('Pavement') || n.startsWith('Markings');
      mesh.castShadow = n.startsWith('Buildings') || n.startsWith('Trees');
      if (n.startsWith('Water')) mesh.renderOrder = 1;
    });
  }

  ground(x: number, z: number, out: GroundSample, normal?: THREE.Vector3): GroundSample {
    for (const r of this.rwy) {
      const dx = x - r.ap.position[0];
      const dz = z - r.ap.position[2];
      const a = dx * r.fx + dz * r.fz;
      const c = dx * -r.fz + dz * r.fx;
      if (Math.abs(a) <= r.halfL && Math.abs(c) <= r.halfW) {
        out.height = r.ap.elevation + RUNWAY_LIFT;
        out.surface = 'runway';
        normal?.set(0, 1, 0);
        return out;
      }
    }
    const t = this.terrain;
    let h = t.height(x, z, normal);
    let surface: Surface = 'ground';
    if (h < t.meta.seaLevel - 0.25) {
      h = t.meta.seaLevel;
      surface = 'water';
    } else {
      for (const lk of t.meta.lakes) {
        const dx = x - lk.x;
        const dz = z - lk.z;
        if (dx * dx + dz * dz < lk.radius * lk.radius && h < lk.level) {
          h = lk.level;
          surface = 'water';
          break;
        }
      }
      if (surface === 'ground') {
        const w = this.riverLevel(x, z);
        if (w !== null && h < w) {
          h = w;
          surface = 'water';
        }
      }
    }
    if (surface === 'water') normal?.set(0, 1, 0);
    out.height = h;
    out.surface = surface;
    return out;
  }

  private riverLevel(x: number, z: number): number | null {
    const rivers = this.terrain.meta.rivers;
    for (let r = 0; r < rivers.length; r += 1) {
      const b = this.riverBounds[r];
      if (x < b.minX || x > b.maxX || z < b.minZ || z > b.maxZ) continue;
      const rv = rivers[r];
      const hw2 = rv.halfWidth * rv.halfWidth;
      const pts = rv.points;
      for (let i = 0; i < pts.length; i += 1) {
        const p = pts[i];
        const dx = x - p[0];
        const dz = z - p[2];
        if (dx * dx + dz * dz < hw2) return p[1];
      }
    }
    return null;
  }

  /** Threshold position (wheels on the runway are handled by the caller) and heading quaternion. */
  runwayStart(ap: Airport, fromThreshold = 90): { position: THREE.Vector3; quaternion: THREE.Quaternion } {
    const h = ap.headingDeg * DEG;
    const f = new THREE.Vector3(Math.sin(h), 0, -Math.cos(h));
    const position = new THREE.Vector3(...ap.position).addScaledVector(f, -(ap.runwayLength / 2 - fromThreshold));
    position.y = ap.elevation + RUNWAY_LIFT;
    const quaternion = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), -h);
    return { position, quaternion };
  }

  nearestAirport(x: number, z: number): Airport {
    let best = this.airports[0];
    let bd = Infinity;
    for (const ap of this.airports) {
      const d = (ap.position[0] - x) ** 2 + (ap.position[2] - z) ** 2;
      if (d < bd) {
        bd = d;
        best = ap;
      }
    }
    return best;
  }
}
