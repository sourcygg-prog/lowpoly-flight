import * as THREE from 'three';
import type { Terrain } from './Terrain';

/**
 * 3D forests. Forest areas come from two small masks (forest_near.png / forest_far.png,
 * written by blender_scripts/make_forest_mask.py from the OSM ground textures). Around the
 * camera the map is split into square tiles; each tile in range gets one InstancedMesh per
 * tree shape, filled on a jittered grid wherever the mask says forest. Tiles are built a
 * few per frame and dropped when they fall out of range, so the cost stays bounded:
 *
 *  - near tiles: conifers (two stacked cones) and broadleaf crowns, 22 to 28 triangles each
 *  - far tiles:  half the density with larger, simpler trees (one cone / one blob)
 *
 * Every tile is one or two draw calls. Trees do not cast shadows (too expensive on
 * integrated graphics); they get a darker underside instead.
 */

export interface TreeQuality {
  /** radius in metres around the camera that gets trees */
  range: number;
  /** radius of the detailed (near) ring */
  near: number;
  /** grid spacing of trees in near tiles, metres */
  spacing: number;
}

export const TREE_QUALITY: Record<'low' | 'medium' | 'high', TreeQuality> = {
  low: { range: 1400, near: 500, spacing: 16 },
  medium: { range: 2400, near: 800, spacing: 13 },
  high: { range: 3600, near: 1400, spacing: 10 },
};

const TILE = 1000;

interface Mask {
  w: number;
  data: Uint8Array;
  /** blender x / y of the mask's south-west corner and its size in metres */
  ox: number;
  oy: number;
  size: number;
}

interface Tile {
  key: string;
  far: boolean;
  group: THREE.Group;
  used: number;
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

/** Deterministic 0..1 hash of two integers. */
function hash(a: number, b: number, s: number): number {
  let h = Math.imul(a, 374761393) ^ Math.imul(b, 668265263) ^ Math.imul(s, 2147483647);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

function coloured(g: THREE.BufferGeometry, top: THREE.Color, bottom: THREE.Color, y0: number, y1: number): THREE.BufferGeometry {
  const ng = g.index ? g.toNonIndexed() : g;
  const pos = ng.attributes.position;
  const col = new Float32Array(pos.count * 3);
  const c = new THREE.Color();
  for (let i = 0; i < pos.count; i += 1) {
    const t = THREE.MathUtils.clamp((pos.getY(i) - y0) / (y1 - y0), 0, 1);
    c.copy(bottom).lerp(top, t);
    col[i * 3] = c.r;
    col[i * 3 + 1] = c.g;
    col[i * 3 + 2] = c.b;
  }
  ng.setAttribute('color', new THREE.BufferAttribute(col, 3));
  ng.deleteAttribute('uv');
  ng.computeVertexNormals();
  return ng;
}

function merge(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  let n = 0;
  for (const p of parts) n += p.attributes.position.count;
  const pos = new Float32Array(n * 3);
  const nrm = new Float32Array(n * 3);
  const col = new Float32Array(n * 3);
  let o = 0;
  for (const p of parts) {
    pos.set(p.attributes.position.array as Float32Array, o * 3);
    nrm.set(p.attributes.normal.array as Float32Array, o * 3);
    col.set(p.attributes.color.array as Float32Array, o * 3);
    o += p.attributes.position.count;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.computeBoundingSphere();
  return g;
}

/** Unit-height tree shapes (1 = typical tree, scaled per instance). */
function shapes(): { conifer: THREE.BufferGeometry; broad: THREE.BufferGeometry; coniferFar: THREE.BufferGeometry; broadFar: THREE.BufferGeometry } {
  const dark = new THREE.Color(0x1d2a1a);
  const trunkC = new THREE.Color(0x3b3127);
  const needle = new THREE.Color(0x2f4a2c);
  const leaf = new THREE.Color(0x4b6634);

  const trunk = coloured(new THREE.CylinderGeometry(0.035, 0.05, 0.3, 4, 1, true).translate(0, 0.15, 0), trunkC, trunkC, 0, 1);
  const c1 = coloured(new THREE.ConeGeometry(0.26, 0.55, 7, 1, true).translate(0, 0.45, 0), needle, dark, 0.2, 0.75);
  const c2 = coloured(new THREE.ConeGeometry(0.19, 0.45, 7, 1, true).translate(0, 0.78, 0), needle, dark, 0.55, 1.0);
  const conifer = merge([trunk, c1, c2]);

  const crownG = new THREE.IcosahedronGeometry(0.33, 0).scale(1, 0.95, 1).translate(0, 0.62, 0);
  const crown = coloured(crownG, leaf, dark, 0.3, 0.95);
  const broad = merge([trunk, crown]);

  const coniferFar = merge([coloured(new THREE.ConeGeometry(0.27, 0.95, 5, 1, true).translate(0, 0.5, 0), needle, dark, 0.05, 1.0)]);
  const broadFar = merge([coloured(new THREE.OctahedronGeometry(0.36, 0).scale(1, 0.9, 1).translate(0, 0.55, 0), leaf, dark, 0.25, 0.9)]);
  return { conifer, broad, coniferFar, broadFar };
}

export class Trees {
  readonly root = new THREE.Group();
  enabled = true;
  private near: Mask | null = null;
  private far: Mask | null = null;
  private readonly tiles = new Map<string, Tile>();
  private readonly geo = shapes();
  private readonly mat: THREE.MeshLambertMaterial;
  private frame = 0;
  private timer = 0;
  private queue: { key: string; ix: number; iy: number; far: boolean; d: number }[] = [];
  private readonly half: number;
  private readonly terrain: Terrain;
  private q: TreeQuality;

  constructor(terrain: Terrain, q: TreeQuality) {
    this.terrain = terrain;
    this.q = q;
    this.root.name = 'Trees';
    this.half = terrain.meta.half;
    this.mat = new THREE.MeshLambertMaterial({ vertexColors: true });
    this.mat.name = 'Trees';
  }

  async load(base: string): Promise<void> {
    const t = this.terrain.meta.textures;
    const [n, f] = await Promise.all([loadMask(`${base}forest_near.png`), loadMask(`${base}forest_far.png`)]);
    this.near = { ...n, ox: t.near.origin[0], oy: t.near.origin[1], size: t.near.size };
    this.far = { ...f, ox: t.far.origin[0], oy: t.far.origin[1], size: t.far.size };
  }

  setQuality(q: TreeQuality): void {
    if (q.spacing !== this.q.spacing || q.near !== this.q.near) this.clear();
    this.q = q;
  }

  /** 0..1 forest density at blender (x, y). */
  private forest(bx: number, by: number): number {
    const m = this.near && bx > this.near.ox && by > this.near.oy && bx < this.near.ox + this.near.size && by < this.near.oy + this.near.size
      ? this.near
      : this.far;
    if (!m) return 0;
    const u = (bx - m.ox) / m.size;
    const v = 1 - (by - m.oy) / m.size;
    const c = Math.floor(u * m.w);
    const r = Math.floor(v * m.w);
    if (c < 0 || r < 0 || c >= m.w || r >= m.w) return 0;
    return m.data[r * m.w + c] / 255;
  }

  update(dt: number, cam: THREE.Vector3): void {
    this.root.visible = this.enabled;
    if (!this.enabled || !this.far) return;
    this.frame += 1;
    this.timer -= dt;
    if (this.timer <= 0) {
      this.timer = 0.5;
      this.plan(cam);
    }
    // build a few tiles per frame, nearest first
    const t0 = performance.now();
    while (this.queue.length > 0 && performance.now() - t0 < 2.0) {
      const job = this.queue.shift();
      if (job && !this.tiles.has(job.key)) this.build(job.key, job.ix, job.iy, job.far);
    }
  }

  private plan(cam: THREE.Vector3): void {
    const cx = cam.x;
    const cy = -cam.z;
    // above a few km nobody sees single trees; keep the ones we have, but add none
    const agl = cam.y - this.terrain.height(cam.x, cam.z);
    const range = agl > 3500 ? 0 : this.q.range;
    const r = Math.ceil(range / TILE);
    const ix0 = Math.floor(cx / TILE);
    const iy0 = Math.floor(cy / TILE);
    const want = new Set<string>();
    const jobs: typeof this.queue = [];
    for (let iy = iy0 - r; iy <= iy0 + r; iy += 1) {
      for (let ix = ix0 - r; ix <= ix0 + r; ix += 1) {
        const x0 = ix * TILE;
        const y0 = iy * TILE;
        if (x0 + TILE < -this.half || y0 + TILE < -this.half || x0 > this.half || y0 > this.half) continue;
        const dx = Math.max(x0 - cx, 0, cx - (x0 + TILE));
        const dy = Math.max(y0 - cy, 0, cy - (y0 + TILE));
        const d = Math.hypot(dx, dy);
        if (d > range) continue;
        const far = d > this.q.near;
        const key = `${ix}/${iy}/${far ? 1 : 0}`;
        want.add(key);
        const tile = this.tiles.get(key);
        if (tile) tile.used = this.frame;
        else jobs.push({ key, ix, iy, far, d });
      }
    }
    for (const [key, tile] of this.tiles) {
      if (want.has(key)) continue;
      // keep the old LOD until its replacement exists, so tiles never pop out
      const [ix, iy, f] = key.split('/');
      const other = `${ix}/${iy}/${f === '1' ? 0 : 1}`;
      if (want.has(other) && !this.tiles.has(other)) continue;
      this.drop(tile);
    }
    jobs.sort((a, b) => a.d - b.d);
    this.queue = jobs;
  }

  private build(key: string, ix: number, iy: number, far: boolean): void {
    const spacing = far ? this.q.spacing * 1.9 : this.q.spacing;
    const n = Math.floor(TILE / spacing);
    const x0 = ix * TILE;
    const y0 = iy * TILE;
    const conifer: THREE.Matrix4[] = [];
    const broad: THREE.Matrix4[] = [];
    const cols: [THREE.Color[], THREE.Color[]] = [[], []];
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const s = new THREE.Vector3();
    const p = new THREE.Vector3();
    const up = new THREE.Vector3(0, 1, 0);
    for (let j = 0; j < n; j += 1) {
      for (let i = 0; i < n; i += 1) {
        const gi = ix * n + i;
        const gj = iy * n + j;
        const bx = x0 + (i + 0.5 + (hash(gi, gj, 1) - 0.5) * 0.9) * spacing;
        const by = y0 + (j + 0.5 + (hash(gi, gj, 2) - 0.5) * 0.9) * spacing;
        const f = this.forest(bx, by);
        if (f <= 0 || hash(gi, gj, 3) > f * (far ? 0.95 : 0.85)) continue;
        const h = (far ? 19 : 15) + hash(gi, gj, 4) * 12;
        const y = this.terrain.height(bx, -by);
        if (y < this.terrain.meta.edgeLevel - 50) continue;
        p.set(bx, y - 0.4, -by);
        q.setFromAxisAngle(up, hash(gi, gj, 5) * Math.PI * 2);
        const wide = 0.85 + hash(gi, gj, 6) * 0.5;
        s.set(h * wide, h, h * wide);
        m.compose(p, q, s);
        // roughly one in three conifers, in patches
        const isConifer = hash(gi >> 3, gj >> 3, 7) * 0.6 + hash(gi, gj, 8) * 0.4 > 0.62;
        const tint = 0.82 + hash(gi, gj, 9) * 0.36;
        const c = new THREE.Color(tint, tint * (0.96 + hash(gi, gj, 10) * 0.08), tint * 0.92);
        if (isConifer) {
          conifer.push(m.clone());
          cols[0].push(c);
        } else {
          broad.push(m.clone());
          cols[1].push(c);
        }
      }
    }
    const group = new THREE.Group();
    const parts: [THREE.Matrix4[], THREE.Color[], THREE.BufferGeometry][] = [
      [conifer, cols[0], far ? this.geo.coniferFar : this.geo.conifer],
      [broad, cols[1], far ? this.geo.broadFar : this.geo.broad],
    ];
    for (const [mats, cs, g] of parts) {
      if (mats.length === 0) continue;
      const im = new THREE.InstancedMesh(g, this.mat, mats.length);
      for (let k = 0; k < mats.length; k += 1) {
        im.setMatrixAt(k, mats[k]);
        im.setColorAt(k, cs[k]);
      }
      im.instanceMatrix.needsUpdate = true;
      if (im.instanceColor) im.instanceColor.needsUpdate = true;
      im.computeBoundingSphere();
      im.castShadow = false;
      im.receiveShadow = !far;
      group.add(im);
    }
    this.root.add(group);
    this.tiles.set(key, { key, far, group, used: this.frame });
  }

  private drop(tile: Tile): void {
    for (const c of tile.group.children) (c as THREE.InstancedMesh).dispose();
    tile.group.removeFromParent();
    this.tiles.delete(tile.key);
  }

  clear(): void {
    for (const t of [...this.tiles.values()]) this.drop(t);
    this.queue = [];
  }

  stats(): { tiles: number; instances: number } {
    let instances = 0;
    for (const t of this.tiles.values()) for (const c of t.group.children) instances += (c as THREE.InstancedMesh).count;
    return { tiles: this.tiles.size, instances };
  }
}
