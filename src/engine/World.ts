import * as THREE from 'three';
import type { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { Terrain, type AreaMeta, type TerrainMeta } from './Terrain';
import { City, type BuildingIndex } from './City';
import { DEG } from './math';

export interface Runway {
  designator: string;
  /** Runway centre in three.js world coordinates. */
  center: [number, number, number];
  headingDeg: number;
  length: number;
  width: number;
}

export interface Airport {
  id: string;
  name: string;
  /** Primary runway centre in three.js world coordinates (metres). */
  position: [number, number, number];
  headingDeg: number;
  runwayLength: number;
  runwayWidth: number;
  elevation: number;
  designator: string;
  kind: string;
  forward: [number, number, number];
  runways: Runway[];
}

export type Surface = 'runway' | 'ground' | 'water';

export interface GroundSample {
  height: number;
  surface: Surface;
}

export interface GroundProvider {
  ground(x: number, z: number, out: GroundSample, normal?: THREE.Vector3): GroundSample;
  /** Roof height of a building containing (x, z) whose roof is above y, else -Infinity. */
  obstacleTop?(x: number, z: number, y: number): number;
  /** Highest roof around (x, z) (cheap early-out before obstacleTop). */
  obstacleNear?(x: number, z: number): number;
}

/** Runway surface sits 3 cm above the exactly flat terrain (see generate_map.py). */
const RUNWAY_LIFT = 0.03;
/** Contact heights above the terrain mesh, so wheels sit on what is drawn: airport concrete
 * and asphalt strips are draped 0.4 m above the terrain, aerial photo tiles up to ~0.3 m. */
export const PAVED_LIFT = 0.42;
const GROUND_LIFT = 0.25;

interface RunwayRect {
  ap: Airport;
  cx: number;
  cz: number;
  fx: number;
  fz: number;
  halfL: number;
  halfW: number;
}

/** Ground colour shader: OSM textures projected from above, near (city) and far (whole map). */
function terrainMaterial(near: THREE.Texture, far: THREE.Texture, meta: TerrainMeta): THREE.MeshLambertMaterial {
  const m = new THREE.MeshLambertMaterial({ color: 0xffffff, flatShading: true });
  m.name = 'Terrain';
  const n = meta.textures.near;
  const f = meta.textures.far;
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uNear = { value: near };
    sh.uniforms.uFar = { value: far };
    sh.uniforms.uNearO = { value: new THREE.Vector3(n.origin[0], n.origin[1], n.size) };
    sh.uniforms.uFarO = { value: new THREE.Vector3(f.origin[0], f.origin[1], f.size) };
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vGround;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvGround = (modelMatrix * vec4(transformed, 1.0)).xz;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
varying vec2 vGround;
uniform sampler2D uNear;
uniform sampler2D uFar;
uniform vec3 uNearO;
uniform vec3 uFarO;`)
      .replace('#include <map_fragment>', `
{
  vec2 p = vec2(vGround.x, -vGround.y);
  vec2 uvN = (p - uNearO.xy) / uNearO.z;
  vec2 uvF = clamp((p - uFarO.xy) / uFarO.z, 0.0, 1.0);
  vec3 cF = texture2D(uFar, uvF).rgb;
  vec2 e = min(uvN, 1.0 - uvN);
  float wN = smoothstep(0.0, 0.03, min(e.x, e.y));
  vec3 c = cF;
  if (wN > 0.0) c = mix(cF, texture2D(uNear, uvN).rgb, wN);
  diffuseColor.rgb *= c;
}`);
  };
  m.customProgramCacheKey = () => 'terrain-osm-v1';
  return m;
}

async function loadMask(url: string): Promise<{ w: number; data: Uint8Array }> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  const bmp = await createImageBitmap(await res.blob());
  const c = document.createElement('canvas');
  c.width = bmp.width;
  c.height = bmp.height;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('2D canvas not available');
  ctx.drawImage(bmp, 0, 0);
  const px = ctx.getImageData(0, 0, c.width, c.height).data;
  const data = new Uint8Array(c.width * c.height);
  for (let i = 0; i < data.length; i += 1) data[i] = px[i * 4];
  bmp.close();
  return { w: c.width, data };
}

export class World implements GroundProvider {
  readonly root: THREE.Object3D;
  readonly airports: Airport[];
  readonly terrain: Terrain;
  readonly city: City;
  readonly textures: THREE.Texture[];
  private readonly rwy: RunwayRect[];
  /** taxiways and aprons (generated airports): hard surface on the terrain */
  private readonly paved: { cx: number; cz: number; fx: number; fz: number; halfL: number; halfW: number }[] = [];
  /** solid things that are not OSM buildings (terminals, hangars, towers); returns a roof height or -Infinity */
  extraObstacle: ((x: number, z: number, y: number) => number) | null = null;
  extraObstacleNear: ((x: number, z: number) => number) | null = null;

  /** Registers a paved rectangle (centre, forward unit vector in x/z, half sizes). */
  addPaved(cx: number, cz: number, fx: number, fz: number, halfL: number, halfW: number): void {
    this.paved.push({ cx, cz, fx, fz, halfL, halfW });
  }
  private readonly mask: { w: number; data: Uint8Array; meta: AreaMeta };

  private constructor(root: THREE.Object3D, airports: Airport[], terrain: Terrain, city: City,
    textures: THREE.Texture[], mask: { w: number; data: Uint8Array; meta: AreaMeta }) {
    this.root = root;
    this.airports = airports;
    this.terrain = terrain;
    this.city = city;
    this.textures = textures;
    this.mask = mask;
    this.rwy = [];
    for (const ap of airports) {
      for (const r of ap.runways) {
        this.rwy.push({
          ap,
          cx: r.center[0],
          cz: r.center[2],
          fx: Math.sin(r.headingDeg * DEG),
          fz: -Math.cos(r.headingDeg * DEG),
          halfL: r.length / 2 + 30,
          halfW: r.width / 2 + 2,
        });
      }
    }
    this.root.add(city.group);
  }

  static async load(loader: GLTFLoader, base: string, onProgress: (f: number) => void): Promise<World> {
    // weights by download size
    const w = { glb: 1.1, near: 4.7, far: 1.5, bld: 3.4, small: 0.4 };
    const done: Record<string, number> = {};
    const total = Object.values(w).reduce((a, b) => a + b, 0);
    const report = (k: keyof typeof w, f: number) => {
      done[k] = f;
      let s = 0;
      for (const key of Object.keys(w) as (keyof typeof w)[]) s += (done[key] ?? 0) * w[key];
      onProgress(s / total);
    };
    const fetchOk = async (url: string): Promise<Response> => {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
      return res;
    };
    const texLoader = new THREE.TextureLoader();
    const tex = (file: string, k: 'near' | 'far') =>
      texLoader.loadAsync(`${base}${file}`, (e) => e.total && report(k, e.loaded / e.total)).then((t) => {
        report(k, 1);
        return t;
      });

    const meta = (await (await fetchOk(`${base}terrain.json`)).json()) as TerrainMeta;
    const [gltf, airports, heights, near, far, mask, bIndex, bData] = await Promise.all([
      loader.loadAsync(`${base}world_map.glb`, (e) => e.total && report('glb', e.loaded / e.total)),
      fetchOk(`${base}airports.json`).then((r) => r.json() as Promise<Airport[]>),
      fetchOk(`${base}${meta.heightFile}`).then((r) => r.arrayBuffer()),
      tex(meta.textures.near.file, 'near'),
      tex(meta.textures.far.file, 'far'),
      loadMask(`${base}${meta.waterMask.file}`),
      fetchOk(`${base}${meta.buildings.index}`).then((r) => r.json() as Promise<BuildingIndex>),
      fetchOk(`${base}${meta.buildings.data}`).then((r) => r.arrayBuffer()),
    ]);
    report('glb', 1);
    report('bld', 1);
    report('small', 1);
    const terrain = new Terrain(meta, new Float32Array(heights));
    const city = new City(bIndex, bData, terrain);
    for (const t of [near, far]) {
      t.colorSpace = THREE.SRGBColorSpace;
      t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
      t.generateMipmaps = true;
      t.minFilter = THREE.LinearMipmapLinearFilter;
    }
    const world = new World(gltf.scene, airports, terrain, city, [near, far], { ...mask, meta: meta.waterMask });
    world.prepareMaterials(near, far, meta);
    return world;
  }

  setAnisotropy(a: number): void {
    for (const t of this.textures) {
      t.anisotropy = a;
      t.needsUpdate = true;
    }
  }

  private prepareMaterials(near: THREE.Texture, far: THREE.Texture, meta: TerrainMeta): void {
    const terrainMat = terrainMaterial(near, far, meta);
    const skirtMat = new THREE.MeshLambertMaterial({ color: 0x8e966b });
    skirtMat.name = 'Skirt';
    this.root.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh || mesh.name.startsWith('city_')) return;
      const n = mesh.name;
      if (n.startsWith('Terrain')) {
        mesh.material = terrainMat;
        mesh.receiveShadow = true;
        return;
      }
      if (n.startsWith('Skirt')) {
        mesh.material = skirtMat;
        return;
      }
      if (!mesh.geometry.attributes.normal) mesh.geometry.computeVertexNormals();
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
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
          // above the aerial photo layer (Satellite.ts uses -2 / -6)
          std.polygonOffsetFactor = -4;
          std.polygonOffsetUnits = -10;
        } else if (name === 'Marking') {
          std.polygonOffset = true;
          std.polygonOffsetFactor = -6;
          std.polygonOffsetUnits = -14;
        }
        std.needsUpdate = true;
      }
      mesh.receiveShadow = n.startsWith('Pavement') || n.startsWith('Markings');
    });
  }

  private isWater(x: number, z: number): boolean {
    const m = this.mask.meta;
    const u = (x - m.origin[0]) / m.size;
    const v = (-z - m.origin[1]) / m.size;
    if (u < 0 || v < 0 || u >= 1 || v >= 1) return false;
    const w = this.mask.w;
    const px = Math.floor(u * w);
    const py = Math.floor((1 - v) * w); // image row 0 = north
    return this.mask.data[py * w + px] > 127;
  }

  ground(x: number, z: number, out: GroundSample, normal?: THREE.Vector3): GroundSample {
    for (const r of this.rwy) {
      const dx = x - r.cx;
      const dz = z - r.cz;
      const a = dx * r.fx + dz * r.fz;
      const c = dx * -r.fz + dz * r.fx;
      if (Math.abs(a) <= r.halfL && Math.abs(c) <= r.halfW) {
        // on top of whatever is drawn there: the runway, or the aerial photo draped above it
        out.height = Math.max(r.ap.elevation + RUNWAY_LIFT, this.terrain.height(x, z) + PAVED_LIFT);
        out.surface = 'runway';
        normal?.set(0, 1, 0);
        return out;
      }
    }
    const h = this.terrain.height(x, z, normal);
    out.height = h + GROUND_LIFT;
    for (const r of this.paved) {
      const dx = x - r.cx;
      const dz = z - r.cz;
      if (Math.abs(dx * r.fx + dz * r.fz) <= r.halfL && Math.abs(dx * -r.fz + dz * r.fx) <= r.halfW) {
        out.surface = 'runway';
        out.height = h + PAVED_LIFT;
        return out;
      }
    }
    out.surface = this.isWater(x, z) ? 'water' : 'ground';
    return out;
  }

  obstacleTop(x: number, z: number, y: number): number {
    const t = this.city.buildingTop(x, z, y);
    return this.extraObstacle ? Math.max(t, this.extraObstacle(x, z, y)) : t;
  }

  obstacleNear(x: number, z: number): number {
    const t = this.city.maxTopNear(x, z);
    return this.extraObstacleNear ? Math.max(t, this.extraObstacleNear(x, z)) : t;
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
