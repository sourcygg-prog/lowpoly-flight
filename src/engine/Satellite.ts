import * as THREE from 'three';
import type { Terrain } from './Terrain';

/**
 * Streams real aerial photographs over the terrain, like the photo scenery of large
 * flight simulators, but sized for integrated graphics.
 *
 * Source: Geobasis NRW digital orthophotos (WMS, 10 cm/px, licence dl-de/zero-2.0,
 * no conditions). The map is split into a quadtree; every few frames the tiles near the
 * camera are refined until a 512 px image covers roughly half the viewing distance, so the
 * photo sharpness on screen stays about constant. A tile whose image is still loading
 * shows the part of its nearest loaded parent tile, and with no image at all the regular
 * terrain texture underneath stays visible.
 *
 * Every tile is a small grid draped on the same height field the physics uses; vertex UVs
 * are computed from each vertex's own latitude and longitude, so the photo lines up with
 * the map projection exactly.
 */

const WMS = 'https://www.wms.nrw.de/geobasis/wms_nw_dop';
const KY = 110574;
const FALLBACK_LEVEL = 5;
const PX = 512;

export interface SatelliteOptions {
  /** deepest quadtree level (root = whole map) */
  maxLevel: number;
  /** most textures kept on the GPU */
  maxTextures: number;
  /** tiles further than this (m) are not drawn */
  range: number;
}

export const SATELLITE_PRESETS: Record<'low' | 'medium' | 'high', SatelliteOptions> = {
  low: { maxLevel: 7, maxTextures: 48, range: 14000 },
  medium: { maxLevel: 8, maxTextures: 72, range: 20000 },
  high: { maxLevel: 9, maxTextures: 110, range: 28000 },
};

interface Tex {
  key: string;
  state: 'loading' | 'ready' | 'failed';
  tex: THREE.Texture | null;
  bbox: [number, number, number, number]; // latMin, lonMin, latMax, lonMax
  used: number;
}

interface Leaf {
  key: string;
  level: number;
  i: number;
  j: number;
  mesh: THREE.Mesh;
  mat: THREE.MeshLambertMaterial;
  /** key of the texture currently shown (own or an ancestor's) */
  shown: string;
  /** the material's map is a clone made for this leaf (ancestor crop) */
  clone: boolean;
}

const _cam = new THREE.Vector3();
const _frustum = new THREE.Frustum();
const _m = new THREE.Matrix4();
const _box = new THREE.Box3();

export class SatelliteLayer {
  readonly root = new THREE.Group();
  enabled = true;
  private opts: SatelliteOptions;
  private readonly terrain: Terrain;
  private readonly lat0: number;
  private readonly lon0: number;
  private readonly half: number;
  private readonly textures = new Map<string, Tex>();
  private readonly leaves = new Map<string, Leaf>();
  private readonly geoCache = new Map<string, THREE.BufferGeometry>();
  private queue: { key: string; level: number; i: number; j: number; pri: number }[] = [];
  private inflight = 0;
  private timer = 0;
  private frame = 0;
  private wanted = new Set<string>();
  private failures = 0;
  private anisotropy = 4;

  constructor(terrain: Terrain, opts: SatelliteOptions) {
    this.terrain = terrain;
    this.opts = opts;
    const geo = (terrain.meta as unknown as { geo?: { lat0: number; lon0: number } }).geo ?? { lat0: 51.47, lon0: 7.19 };
    this.lat0 = geo.lat0;
    this.lon0 = geo.lon0;
    this.half = terrain.meta.half;
    this.root.name = 'satellite';
  }

  setOptions(o: SatelliteOptions): void {
    this.opts = o;
    this.evict(true);
  }

  setAnisotropy(a: number): void {
    this.anisotropy = a;
  }

  /** Whether the photo service answers (false after repeated failures, e.g. offline). */
  get online(): boolean {
    return this.failures < 12;
  }

  // ------------------------------------------------------------------ projection
  private kx(lat: number): number {
    return Math.cos((lat * Math.PI) / 180) * 111320;
  }

  /** blender-style (x east, y north) to lat/lon of the game's map projection */
  private latlon(bx: number, by: number): [number, number] {
    const lat = this.lat0 + by / KY;
    return [lat, this.lon0 + bx / this.kx(lat)];
  }

  private tileRect(level: number, i: number, j: number): [number, number, number] {
    const s = (2 * this.half) / 2 ** level;
    return [-this.half + i * s, -this.half + j * s, s];
  }

  private bboxOf(level: number, i: number, j: number): [number, number, number, number] {
    const [x0, y0, s] = this.tileRect(level, i, j);
    const c = [this.latlon(x0, y0), this.latlon(x0 + s, y0), this.latlon(x0, y0 + s), this.latlon(x0 + s, y0 + s)];
    return [
      Math.min(...c.map((p) => p[0])), Math.min(...c.map((p) => p[1])),
      Math.max(...c.map((p) => p[0])), Math.max(...c.map((p) => p[1])),
    ];
  }

  // ------------------------------------------------------------------ per frame
  update(dt: number, camera: THREE.PerspectiveCamera): void {
    this.root.visible = this.enabled && this.online;
    if (!this.root.visible) return;
    this.frame += 1;
    this.timer -= dt;
    if (this.timer > 0) return;
    this.timer = 0.25;
    camera.getWorldPosition(_cam);
    _m.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    _frustum.setFromProjectionMatrix(_m);
    const ground = this.terrain.height(_cam.x, _cam.z);
    const agl = Math.max(30, _cam.y - ground);
    const cx = _cam.x;
    const cy = -_cam.z;
    const selected: { level: number; i: number; j: number; d: number; vis: boolean }[] = [];
    const visit = (level: number, i: number, j: number) => {
      const [x0, y0, s] = this.tileRect(level, i, j);
      const dx = Math.max(x0 - cx, 0, cx - (x0 + s));
      const dy = Math.max(y0 - cy, 0, cy - (y0 + s));
      const flat = Math.hypot(dx, dy);
      if (flat > this.opts.range) return;
      const d = Math.hypot(flat, agl);
      _box.min.set(x0, ground - 400, -(y0 + s));
      _box.max.set(x0 + s, ground + 1200, -y0);
      const vis = _frustum.intersectsBox(_box);
      if (level < this.opts.maxLevel && s > d * 0.62 && (vis || flat < s)) {
        visit(level + 1, 2 * i, 2 * j);
        visit(level + 1, 2 * i + 1, 2 * j);
        visit(level + 1, 2 * i, 2 * j + 1);
        visit(level + 1, 2 * i + 1, 2 * j + 1);
        return;
      }
      if (level >= 3) selected.push({ level, i, j, d, vis });
    };
    visit(0, 0, 0);

    // leaves: build new, drop old
    const want = new Set<string>();
    for (const t of selected) {
      const key = `${t.level}/${t.i}/${t.j}`;
      want.add(key);
      if (!this.leaves.has(key)) this.addLeaf(t.level, t.i, t.j);
      if (!this.textures.has(key)) {
        this.queue.push({ key, level: t.level, i: t.i, j: t.j, pri: t.d * (t.vis ? 1 : 4) });
      }
      // coarse fallback (about 4 m per pixel) so far tiles show photos quickly
      if (t.level > FALLBACK_LEVEL) {
        const sh = t.level - FALLBACK_LEVEL;
        const fi = t.i >> sh;
        const fj = t.j >> sh;
        const fkey = `${FALLBACK_LEVEL}/${fi}/${fj}`;
        want.add(fkey);
        if (!this.textures.has(fkey)) {
          this.queue.push({ key: fkey, level: FALLBACK_LEVEL, i: fi, j: fj, pri: t.d * 0.05 });
        }
      }
    }
    for (const [key, leaf] of this.leaves) {
      if (!want.has(key)) {
        leaf.mesh.removeFromParent();
        if (leaf.clone) leaf.mat.map?.dispose();
        leaf.mat.dispose();
        this.leaves.delete(key);
      }
    }
    // keep only queued tiles that are still wanted, nearest first
    const seen = new Set<string>();
    this.queue = this.queue
      .filter((q) => want.has(q.key) && !this.textures.has(q.key) && !seen.has(q.key) && seen.add(q.key))
      .sort((a, b) => a.pri - b.pri);
    this.wanted = want;
    this.pump();
    for (const leaf of this.leaves.values()) this.bindTexture(leaf);
    this.evict(false);
  }

  private pump(): void {
    while (this.inflight < 4 && this.queue.length > 0) {
      const q = this.queue.shift();
      if (q) this.load(q.key, q.level, q.i, q.j);
    }
  }

  private load(key: string, level: number, i: number, j: number): void {
    const bbox = this.bboxOf(level, i, j);
    const entry: Tex = { key, state: 'loading', tex: null, bbox, used: this.frame };
    this.textures.set(key, entry);
    this.inflight += 1;
    const url = `${WMS}?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetMap&LAYERS=nw_dop_rgb&STYLES=&CRS=EPSG:4326`
      + `&BBOX=${bbox[0].toFixed(7)},${bbox[1].toFixed(7)},${bbox[2].toFixed(7)},${bbox[3].toFixed(7)}`
      + `&WIDTH=${PX}&HEIGHT=${PX}&FORMAT=image/jpeg`;
    fetch(url)
      .then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.blob();
      })
      .then((b) => createImageBitmap(b, { imageOrientation: 'flipY' }))
      .then((bmp) => {
        const tex = new THREE.Texture(bmp);
        tex.flipY = false;
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
        tex.generateMipmaps = true;
        tex.minFilter = THREE.LinearMipmapLinearFilter;
        tex.anisotropy = this.anisotropy;
        tex.needsUpdate = true;
        entry.tex = tex;
        entry.state = 'ready';
        this.failures = Math.max(0, this.failures - 1);
      })
      .catch(() => {
        entry.state = 'failed';
        this.failures += 1;
        // retry later
        setTimeout(() => {
          if (this.textures.get(key) === entry) this.textures.delete(key);
        }, 15000);
      })
      .finally(() => {
        this.inflight -= 1;
        this.pump();
      });
  }

  /** Shows the tile's own photo, or the matching part of the nearest loaded ancestor. */
  private bindTexture(leaf: Leaf): void {
    let level = leaf.level;
    let i = leaf.i;
    let j = leaf.j;
    let src: Tex | undefined;
    while (level >= 0) {
      const t = this.textures.get(`${level}/${i}/${j}`);
      if (t && t.state === 'ready') {
        src = t;
        break;
      }
      level -= 1;
      i >>= 1;
      j >>= 1;
    }
    if (!src || !src.tex) {
      leaf.mesh.visible = false;
      return;
    }
    src.used = this.frame;
    leaf.mesh.visible = true;
    if (leaf.shown === src.key) return;
    leaf.shown = src.key;
    // UVs of the leaf are relative to its own bbox; map them into the source bbox
    const own = this.bboxOf(leaf.level, leaf.i, leaf.j);
    const sb = src.bbox;
    const crop = src.key !== leaf.key;
    const tex = crop ? src.tex.clone() : src.tex;
    if (crop) {
      tex.repeat.set((own[3] - own[1]) / (sb[3] - sb[1]), (own[2] - own[0]) / (sb[2] - sb[0]));
      tex.offset.set((own[1] - sb[1]) / (sb[3] - sb[1]), (own[0] - sb[0]) / (sb[2] - sb[0]));
    }
    if (leaf.clone) leaf.mat.map?.dispose();
    leaf.clone = crop;
    leaf.mat.map = tex;
    leaf.mat.needsUpdate = true;
  }

  private addLeaf(level: number, i: number, j: number): void {
    const key = `${level}/${i}/${j}`;
    let geo = this.geoCache.get(key);
    const [x0, y0, s] = this.tileRect(level, i, j);
    if (!geo) {
      geo = this.buildGeometry(level, i, j);
      this.geoCache.set(key, geo);
      if (this.geoCache.size > 400) {
        const first = this.geoCache.keys().next().value as string;
        if (!this.leaves.has(first)) {
          this.geoCache.get(first)?.dispose();
          this.geoCache.delete(first);
        }
      }
    }
    const mat = new THREE.MeshLambertMaterial({
      color: 0xf2f2f2,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -6,
    });
    mat.name = 'Satellite';
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(x0 + s / 2, 0, -(y0 + s / 2));
    mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    mesh.visible = false;
    this.root.add(mesh);
    this.leaves.set(key, { key, level, i, j, mesh, mat, shown: '', clone: false });
  }

  private buildGeometry(level: number, i: number, j: number): THREE.BufferGeometry {
    const [x0, y0, s] = this.tileRect(level, i, j);
    const n = level < 5 ? 32 : level < 7 ? 20 : 12;
    const bbox = this.bboxOf(level, i, j);
    const lift = s * 0.0006;
    const pos = new Float32Array((n + 1) * (n + 1) * 3);
    const uv = new Float32Array((n + 1) * (n + 1) * 2);
    const nrm = new Float32Array((n + 1) * (n + 1) * 3);
    const v = new THREE.Vector3();
    let k = 0;
    for (let b = 0; b <= n; b += 1) {
      for (let a = 0; a <= n; a += 1) {
        const bx = x0 + (s * a) / n;
        const by = y0 + (s * b) / n;
        const h = this.terrain.height(bx, -by, v);
        pos[k * 3] = bx - (x0 + s / 2);
        pos[k * 3 + 1] = h + lift;
        pos[k * 3 + 2] = -by + (y0 + s / 2);
        nrm[k * 3] = v.x;
        nrm[k * 3 + 1] = v.y;
        nrm[k * 3 + 2] = v.z;
        const [lat, lon] = this.latlon(bx, by);
        uv[k * 2] = (lon - bbox[1]) / (bbox[3] - bbox[1]);
        uv[k * 2 + 1] = (lat - bbox[0]) / (bbox[2] - bbox[0]);
        k += 1;
      }
    }
    const idx: number[] = [];
    for (let b = 0; b < n; b += 1) {
      for (let a = 0; a < n; a += 1) {
        const p = b * (n + 1) + a;
        idx.push(p, p + 1, p + n + 2, p, p + n + 2, p + n + 1);
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
    g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    g.setIndex(idx);
    g.computeBoundingSphere();
    return g;
  }

  /** Drops the least recently used textures beyond the budget. */
  private evict(all: boolean): void {
    const ready = [...this.textures.values()].filter((t) => t.state === 'ready');
    const over = all ? ready.length : ready.length - this.opts.maxTextures;
    if (over <= 0) return;
    const shown = new Set([...this.leaves.values()].map((l) => l.shown));
    ready.sort((a, b) => a.used - b.used);
    let n = 0;
    for (const t of ready) {
      if (n >= over) break;
      if (!all && (shown.has(t.key) || (t.key.startsWith(`${FALLBACK_LEVEL}/`) && this.wanted.has(t.key)))) continue;
      t.tex?.dispose();
      (t.tex?.image as ImageBitmap | undefined)?.close?.();
      this.textures.delete(t.key);
      n += 1;
    }
    if (all) {
      for (const leaf of this.leaves.values()) {
        leaf.shown = '';
        leaf.mesh.visible = false;
      }
    }
  }
}
