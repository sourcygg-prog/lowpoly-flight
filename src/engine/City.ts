import * as THREE from 'three';
import type { Terrain } from './Terrain';

/**
 * Buildings from OpenStreetMap (buildings.bin, written by osm_extract.py), turned into
 * meshes at runtime:
 *
 *  - LOD0  per 1 km tile:   real footprints (up to 14 corners), gabled roofs on houses
 *  - LOD1  per 2 km block:  oriented boxes
 *  - LOD2  per 4 km block:  boxes of large or tall buildings only
 *
 * The LOD is picked per block with a 3-level quadtree from the camera distance, and
 * meshes are built incrementally within a per-frame time budget. All building tiles
 * share one material, so a whole tile is a single draw call.
 *
 * Coordinates: the file stores blender x (east) / y (north); three.js z = -y.
 */

export interface BuildingIndex {
  tileSize: number;
  origin: [number, number];
  tiles: Record<string, [number, number, number]>;
}

export interface CityQuality {
  lod0: number;
  lod1: number;
  lod2: number;
  shadows: boolean;
  budgetMs: number;
}

export const CITY_QUALITY: Record<'low' | 'medium' | 'high', CityQuality> = {
  low: { lod0: 1100, lod1: 3200, lod2: 8000, shadows: false, budgetMs: 1.5 },
  medium: { lod0: 1700, lod1: 4800, lod2: 11000, shadows: true, budgetMs: 2 },
  high: { lod0: 2400, lod1: 6500, lod2: 15000, shadows: true, budgetMs: 2.5 },
};

const KIND_TALL = 7;

/** facade window style per building kind: 0 none, 1 punched windows, 2 glass bands, 3 high strip (halls) */
const WINDOW_STYLE = [1, 1, 1, 3, 2, 1, 0, 2, 0];
const KIND_HOUSE = 1;

// muted palettes (sRGB hex): [walls, roofs]
const PALETTE: [number[], number[]][] = [
  /* generic    */ [[0xb8ae9e, 0xa9a496, 0xc4baa8], [0x807d78, 0x8b8883]],
  /* house      */ [[0x8e5b48, 0x9a6a52, 0xcbbfa8, 0xd8d0c0, 0xbdb3a2, 0xa47a5c], [0x5a4540, 0x6b4b3e, 0x4e5054, 0x7a5446]],
  /* apartments */ [[0xc9beaa, 0xb8b1a4, 0xd3cbbb, 0xa99f92, 0x8e6250, 0xc2c4c2], [0x8c8a86, 0x7d7b78]],
  /* industrial */ [[0x8e959a, 0xa3a7a6, 0x7f8783, 0xb0aca0, 0x96877a], [0x77797a, 0x8a8c8c, 0x6e7173]],
  /* commercial */ [[0xb9b6af, 0xa7aeb3, 0xc6c2b8, 0x9fa3a3], [0x7f8183, 0x8a8a88]],
  /* civic      */ [[0xc2b49a, 0xb4a48c, 0x96644f], [0x6a6e70, 0x7c6a60]],
  /* church     */ [[0x9c8f7e, 0x8a7766], [0x4f5a5c, 0x5d5552]],
  /* tall       */ [[0xa8a39a, 0x8c8782, 0xb5b0a6], [0x5e5b58]],
  /* stadium    */ [[0xb9bcbe, 0xa9adb0], [0xd2d5d6]],
];

const _c = new THREE.Color();
function linear(hex: number): [number, number, number] {
  _c.setHex(hex, THREE.SRGBColorSpace);
  return [_c.r, _c.g, _c.b];
}
const LIN = PALETTE.map(([w, r]) => [w.map(linear), r.map(linear)] as const);

type Level = 0 | 1 | 2;

interface Block {
  key: string;
  level: Level;
  ix: number;
  iy: number;
  /** horizontal bounds in three.js world (x, z) */
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  mesh: THREE.Mesh | null;
  queued: boolean;
  lastWanted: number;
}

/** Building store + incremental LOD mesh builder + collision queries. */
export class City {
  readonly group = new THREE.Group();
  readonly count: number;
  private readonly material: THREE.MeshLambertMaterial;
  private readonly ts: number;
  private readonly ox: number;
  private readonly oy: number;
  private readonly nTiles: number;
  // per building (structure of arrays)
  private readonly vStart: Uint32Array;
  private readonly vCount: Uint8Array;
  private readonly flags: Uint8Array;
  private readonly height: Float32Array;
  private readonly base: Float32Array;
  private readonly area: Float32Array;
  /** buildings replaced by something else (generated airports): neither drawn nor solid */
  private excluded: Uint8Array | null = null;
  private readonly minX: Float32Array;
  private readonly maxX: Float32Array;
  private readonly minZ: Float32Array;
  private readonly maxZ: Float32Array;
  private readonly px: Float32Array; // footprint x (three)
  private readonly pz: Float32Array; // footprint z (three)
  // per 1 km tile: building range and highest roof
  private readonly tileStart: Int32Array;
  private readonly tileCount: Int32Array;
  private readonly tileTop: Float32Array;
  // collision grid: 100 m cells, CSR lists of building indices overlapping each cell
  private readonly cellSize = 100;
  private readonly nCells: number;
  private readonly cellStart: Uint32Array;
  private readonly cellItems: Uint32Array;
  private readonly blocks = new Map<string, Block>();
  private readonly queue: Block[] = [];
  /** block being built across several frames */
  private pending: { bl: Block; it: Generator<number>; out: GeoWriter } | null = null;
  private readonly fx: number[] = [];
  private readonly fz: number[] = [];
  private frame = 0;
  quality: CityQuality = CITY_QUALITY.medium;

  constructor(index: BuildingIndex, data: ArrayBuffer, terrain: Terrain) {
    this.ts = index.tileSize;
    this.ox = index.origin[0];
    this.oy = index.origin[1];
    this.nTiles = Math.round((-2 * this.ox) / this.ts);
    const dv = new DataView(data);
    const entries = Object.entries(index.tiles)
      .map(([k, v]) => {
        const [ix, iy] = k.split(',').map(Number);
        return { ix, iy, off: v[0], n: v[1] };
      })
      .sort((a, b) => a.off - b.off);
    let nb = 0;
    let nv = 0;
    for (const e of entries) {
      nb += e.n;
      let o = e.off;
      for (let k = 0; k < e.n; k += 1) {
        const n = dv.getUint8(o);
        nv += n;
        o += 4 + n * 4;
      }
    }
    this.count = nb;
    this.vStart = new Uint32Array(nb);
    this.vCount = new Uint8Array(nb);
    this.flags = new Uint8Array(nb);
    this.height = new Float32Array(nb);
    this.base = new Float32Array(nb);
    this.area = new Float32Array(nb);
    this.minX = new Float32Array(nb);
    this.maxX = new Float32Array(nb);
    this.minZ = new Float32Array(nb);
    this.maxZ = new Float32Array(nb);
    this.px = new Float32Array(nv);
    this.pz = new Float32Array(nv);
    const T = this.nTiles;
    this.tileStart = new Int32Array(T * T).fill(-1);
    this.tileCount = new Int32Array(T * T);
    this.tileTop = new Float32Array(T * T).fill(-1e9);

    let b = 0;
    let v = 0;
    for (const e of entries) {
      const tox = this.ox + e.ix * this.ts;
      const toy = this.oy + e.iy * this.ts;
      const t = e.iy * T + e.ix;
      this.tileStart[t] = b;
      this.tileCount[t] = e.n;
      let o = e.off;
      for (let k = 0; k < e.n; k += 1, b += 1) {
        const n = dv.getUint8(o);
        this.vCount[b] = n;
        this.flags[b] = dv.getUint8(o + 1);
        this.height[b] = dv.getUint16(o + 2, true) / 10;
        this.vStart[b] = v;
        o += 4;
        let x0 = Infinity;
        let x1 = -Infinity;
        let z0 = Infinity;
        let z1 = -Infinity;
        let g = Infinity;
        let a2 = 0;
        for (let i = 0; i < n; i += 1, o += 4) {
          const x = tox + dv.getInt16(o, true) / 10;
          const z = -(toy + dv.getInt16(o + 2, true) / 10);
          this.px[v + i] = x;
          this.pz[v + i] = z;
          x0 = Math.min(x0, x);
          x1 = Math.max(x1, x);
          z0 = Math.min(z0, z);
          z1 = Math.max(z1, z);
          g = Math.min(g, terrain.height(x, z));
        }
        for (let i = 0; i < n; i += 1) {
          const j = (i + 1) % n;
          a2 += this.px[v + i] * this.pz[v + j] - this.px[v + j] * this.pz[v + i];
        }
        this.area[b] = Math.abs(a2) / 2;
        this.minX[b] = x0;
        this.maxX[b] = x1;
        this.minZ[b] = z0;
        this.maxZ[b] = z1;
        this.base[b] = g - 0.6;
        this.tileTop[t] = Math.max(this.tileTop[t], g + this.height[b]);
        v += n;
      }
    }

    // collision grid
    const cs = this.cellSize;
    const NC = Math.round((-2 * this.ox) / cs);
    this.nCells = NC;
    const cellOf = (x: number) => Math.min(Math.max(Math.floor((x - this.ox) / cs), 0), NC - 1);
    const rowOf = (z: number) => Math.min(Math.max(Math.floor((-z - this.oy) / cs), 0), NC - 1);
    const counts = new Uint32Array(NC * NC + 1);
    for (let i = 0; i < nb; i += 1) {
      for (let r = rowOf(this.maxZ[i]); r <= rowOf(this.minZ[i]); r += 1) {
        for (let c = cellOf(this.minX[i]); c <= cellOf(this.maxX[i]); c += 1) counts[r * NC + c + 1] += 1;
      }
    }
    for (let i = 1; i < counts.length; i += 1) counts[i] += counts[i - 1];
    this.cellStart = counts;
    this.cellItems = new Uint32Array(counts[NC * NC]);
    const fill = counts.slice(0, NC * NC);
    for (let i = 0; i < nb; i += 1) {
      for (let r = rowOf(this.maxZ[i]); r <= rowOf(this.minZ[i]); r += 1) {
        for (let c = cellOf(this.minX[i]); c <= cellOf(this.maxX[i]); c += 1) this.cellItems[fill[r * NC + c]++] = i;
      }
    }

    this.material = facadeMaterial();
    this.material.name = 'City';
    this.group.name = 'City';
  }

  setQuality(q: CityQuality): void {
    this.quality = q;
    for (const bl of this.blocks.values()) {
      if (bl.mesh && bl.level === 0) bl.mesh.castShadow = q.shadows;
    }
  }

  // ------------------------------------------------------------------ LOD selection
  private block(level: Level, ix: number, iy: number): Block {
    const key = `${level}:${ix},${iy}`;
    let bl = this.blocks.get(key);
    if (!bl) {
      const span = this.ts * (1 << level);
      const x0 = this.ox + ix * span;
      const y0 = this.oy + iy * span;
      bl = { key, level, ix, iy, minX: x0, maxX: x0 + span, minZ: -(y0 + span), maxZ: -y0, mesh: null, queued: false, lastWanted: 0 };
      this.blocks.set(key, bl);
    }
    return bl;
  }

  private static dist(bl: Block, x: number, z: number): number {
    const dx = Math.max(bl.minX - x, 0, x - bl.maxX);
    const dz = Math.max(bl.minZ - z, 0, z - bl.maxZ);
    return Math.hypot(dx, dz);
  }

  /** Pick LODs around the camera, build missing meshes within the time budget. */
  update(camX: number, camZ: number): void {
    this.frame += 1;
    const q = this.quality;
    const f = this.frame;
    const wanted: Block[] = [];
    const n4 = Math.ceil(this.nTiles / 4);
    for (let sy = 0; sy < n4; sy += 1) {
      for (let sx = 0; sx < n4; sx += 1) {
        const s = this.block(2, sx, sy);
        const ds = City.dist(s, camX, camZ);
        if (ds > q.lod2) continue;
        if (ds > q.lod1) {
          wanted.push(s);
          continue;
        }
        for (let by = sy * 2; by < sy * 2 + 2; by += 1) {
          for (let bx = sx * 2; bx < sx * 2 + 2; bx += 1) {
            const bl = this.block(1, bx, by);
            const db = City.dist(bl, camX, camZ);
            if (db > q.lod1) {
              // outside LOD1 but its super block is close: still show the large buildings
              wanted.push(bl);
              continue;
            }
            if (db > q.lod0) {
              wanted.push(bl);
              continue;
            }
            for (let ty = by * 2; ty < by * 2 + 2; ty += 1) {
              for (let tx = bx * 2; tx < bx * 2 + 2; tx += 1) {
                if (tx >= this.nTiles || ty >= this.nTiles) continue;
                wanted.push(this.block(0, tx, ty));
              }
            }
          }
        }
      }
    }
    for (const bl of wanted) {
      bl.lastWanted = f;
      if (!bl.mesh && !bl.queued) {
        bl.queued = true;
        this.queue.push(bl);
      }
    }

    // build nearest first; a block may be spread over several frames
    if (this.queue.length || this.pending) {
      this.queue.sort((a, b) => City.dist(a, camX, camZ) - City.dist(b, camX, camZ));
      const t0 = performance.now();
      const deadline = t0 + q.budgetMs;
      while (performance.now() < deadline) {
        if (!this.pending) {
          const bl = this.queue.shift();
          if (!bl) break;
          if (bl.lastWanted !== f || bl.mesh) {
            bl.queued = false;
            continue;
          }
          // stays `queued` while pending so it is not queued twice
          this.pending = { bl, it: this.buildingsOf(bl), out: new GeoWriter() };
        }
        if (this.buildStep(this.pending.bl, this.pending.it, this.pending.out, deadline)) {
          this.finishBlock(this.pending.bl, this.pending.out);
          this.pending.bl.queued = false;
          this.pending = null;
        }
      }
    }

    // visibility: wanted meshes; keep a stale mesh while something it covers is still missing
    for (const bl of this.blocks.values()) {
      if (!bl.mesh) continue;
      let show = bl.lastWanted === f;
      if (!show) {
        for (const w of wanted) {
          if (!w.mesh && w.minX < bl.maxX && w.maxX > bl.minX && w.minZ < bl.maxZ && w.maxZ > bl.minZ) {
            show = true;
            break;
          }
        }
      }
      bl.mesh.visible = show;
      // free meshes that have not been wanted for a while (about 10 s at 60 fps)
      if (!show && f - bl.lastWanted > 600) {
        bl.mesh.geometry.dispose();
        this.group.remove(bl.mesh);
        bl.mesh = null;
      }
    }
  }

  /** Hides and un-solids every building whose centre passes the test. Call before the first update. */
  exclude(test: (x: number, z: number) => boolean): number {
    const ex = this.excluded ?? new Uint8Array(this.count);
    let n = 0;
    for (let b = 0; b < this.count; b += 1) {
      if (ex[b]) continue;
      if (test((this.minX[b] + this.maxX[b]) / 2, (this.minZ[b] + this.maxZ[b]) / 2)) {
        ex[b] = 1;
        n += 1;
      }
    }
    this.excluded = ex;
    return n;
  }

  /** Building indices inside a block at its level. */
  private *buildingsOf(bl: Block): Generator<number> {
    const span = 1 << bl.level;
    const T = this.nTiles;
    for (let ty = bl.iy * span; ty < (bl.iy + 1) * span && ty < T; ty += 1) {
      for (let tx = bl.ix * span; tx < (bl.ix + 1) * span && tx < T; tx += 1) {
        const t = ty * T + tx;
        const s = this.tileStart[t];
        if (s < 0) continue;
        for (let b = s; b < s + this.tileCount[t]; b += 1) if (!this.excluded?.[b]) yield b;
      }
    }
  }

  // ------------------------------------------------------------------ mesh building
  /** Adds buildings until the deadline; returns true when the block is complete. */
  private buildStep(bl: Block, it: Generator<number>, out: GeoWriter, deadline: number): boolean {
    const fx = this.fx;
    const fz = this.fz;
    let k = 0;
    for (;;) {
      if ((k++ & 15) === 15 && performance.now() > deadline) return false;
      const r = it.next();
      if (r.done) return true;
      const b = r.value;
      const h = this.height[b];
      const fl = this.flags[b];
      const kind = fl & 31;
      if (bl.level === 2 && this.area[b] < 600 && h < 25) continue;
      if (bl.level === 1 && this.area[b] < 45 && h < 12) continue;
      fx.length = 0;
      fz.length = 0;
      const s = this.vStart[b];
      const n = this.vCount[b];
      if (bl.level === 0 || n <= 4 || kind === KIND_TALL) {
        for (let i = 0; i < n; i += 1) {
          fx.push(this.px[s + i]);
          fz.push(this.pz[s + i]);
        }
      } else {
        this.obb(s, n, fx, fz);
      }
      const pal = LIN[Math.min(kind, LIN.length - 1)];
      const hash = (b * 2654435761) >>> 0;
      const wall = pal[0][hash % pal[0].length];
      const roof = pal[1][(hash >>> 8) % pal[1].length];
      const gable = (fl & 32) !== 0 && fx.length === 4 && bl.level < 2;
      out.win = WINDOW_STYLE[Math.min(kind, WINDOW_STYLE.length - 1)];
      const y0 = this.base[b];
      const y1 = this.base[b] + 0.6 + h;
      // landmark shapes: the Tetraeder in Bottrop (3-corner footprint, tall) and gas holders /
      // big round tanks such as the Gasometer Oberhausen (round footprint, very tall)
      if (n === 3 && h > 30 && bl.level < 2) {
        out.win = 0;
        out.tetrahedron(fx, fz, y0, y1);
        continue;
      }
      // (the Gasometer comes from an OSM node with a default 17.5 m footprint: widen it to
      // the real proportions, diameter about 0.58 x height)
      if (n === 8 && kind === 0 && h > 100) {
        out.win = 0;
        out.gasHolder(fx, fz, y0, y1, h * 0.29);
        continue;
      }
      out.building(fx, fz, this.base[b], this.base[b] + 0.6 + h, wall, roof, gable, kind === KIND_HOUSE);
    }
  }

  private finishBlock(bl: Block, out: GeoWriter): void {
    if (bl.mesh) {
      bl.mesh.geometry.dispose();
      this.group.remove(bl.mesh);
    }
    if (out.vertexCount === 0) {
      bl.mesh = new THREE.Mesh(new THREE.BufferGeometry(), this.material);
      bl.mesh.visible = false;
      return;
    }
    const mesh = new THREE.Mesh(out.geometry(), this.material);
    mesh.name = `city_${bl.key}`;
    mesh.matrixAutoUpdate = false;
    mesh.castShadow = bl.level === 0 && this.quality.shadows;
    mesh.receiveShadow = bl.level === 0;
    bl.mesh = mesh;
    this.group.add(mesh);
  }

  /** Minimum-area oriented rectangle (CCW seen from above) of a footprint. */
  private obb(s: number, n: number, fx: number[], fz: number[]): void {
    let best = Infinity;
    let bc = 1;
    let bs = 0;
    let bmin = [0, 0, 0, 0];
    for (let i = 0; i < n; i += 1) {
      const j = (i + 1) % n;
      const ex = this.px[s + j] - this.px[s + i];
      const ez = this.pz[s + j] - this.pz[s + i];
      const L = Math.hypot(ex, ez);
      if (L < 1e-3) continue;
      const c = ex / L;
      const sn = ez / L;
      let u0 = Infinity;
      let u1 = -Infinity;
      let w0 = Infinity;
      let w1 = -Infinity;
      for (let k = 0; k < n; k += 1) {
        const x = this.px[s + k];
        const z = this.pz[s + k];
        const u = x * c + z * sn;
        const w = -x * sn + z * c;
        u0 = Math.min(u0, u);
        u1 = Math.max(u1, u);
        w0 = Math.min(w0, w);
        w1 = Math.max(w1, w);
      }
      const a = (u1 - u0) * (w1 - w0);
      if (a < best) {
        best = a;
        bc = c;
        bs = sn;
        bmin = [u0, u1, w0, w1];
      }
    }
    const [u0, u1, w0, w1] = bmin;
    const corners: [number, number][] = [[u0, w0], [u1, w0], [u1, w1], [u0, w1]];
    for (const [u, w] of corners) {
      fx.push(u * bc - w * bs);
      fz.push(u * bs + w * bc);
    }
    // keep counter-clockwise seen from above (x east, z south => clockwise in x/z)
    let a2 = 0;
    for (let i = 0; i < 4; i += 1) {
      const j = (i + 1) % 4;
      a2 += fx[i] * fz[j] - fx[j] * fz[i];
    }
    if (a2 > 0) {
      fx.reverse();
      fz.reverse();
    }
  }

  // ------------------------------------------------------------------ collisions
  /**
   * Roof height of the building whose footprint contains (x, z), or -Infinity.
   * `y` lets the caller skip work when the point is above every roof nearby.
   */
  buildingTop(x: number, z: number, y: number): number {
    const NC = this.nCells;
    const c = Math.floor((x - this.ox) / this.cellSize);
    const r = Math.floor((-z - this.oy) / this.cellSize);
    if (c < 0 || r < 0 || c >= NC || r >= NC) return -Infinity;
    const cell = r * NC + c;
    let top = -Infinity;
    for (let k = this.cellStart[cell]; k < this.cellStart[cell + 1]; k += 1) {
      const b = this.cellItems[k];
      if (this.excluded?.[b]) continue;
      if (x < this.minX[b] || x > this.maxX[b] || z < this.minZ[b] || z > this.maxZ[b]) continue;
      const roof = this.base[b] + 0.6 + this.height[b];
      if (roof < y || roof <= top) continue;
      if (this.contains(b, x, z)) top = roof;
    }
    return top;
  }

  /** Highest roof within roughly a kilometre of (x, z); cheap early-out for collision checks. */
  maxTopNear(x: number, z: number): number {
    const T = this.nTiles;
    const tx = Math.floor((x - this.ox) / this.ts);
    const ty = Math.floor((-z - this.oy) / this.ts);
    let top = -Infinity;
    for (let j = Math.max(ty - 1, 0); j <= Math.min(ty + 1, T - 1); j += 1) {
      for (let i = Math.max(tx - 1, 0); i <= Math.min(tx + 1, T - 1); i += 1) top = Math.max(top, this.tileTop[j * T + i]);
    }
    return top;
  }

  private contains(b: number, x: number, z: number): boolean {
    const s = this.vStart[b];
    const n = this.vCount[b];
    let inside = false;
    for (let i = 0, j = n - 1; i < n; j = i, i += 1) {
      const xi = this.px[s + i];
      const zi = this.pz[s + i];
      const xj = this.px[s + j];
      const zj = this.pz[s + j];
      if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
    }
    return inside;
  }

  stats(): { meshes: number; visible: number; queued: number } {
    let meshes = 0;
    let visible = 0;
    for (const bl of this.blocks.values()) {
      if (!bl.mesh) continue;
      meshes += 1;
      if (bl.mesh.visible) visible += 1;
    }
    return { meshes, visible, queued: this.queue.length };
  }

  dispose(): void {
    for (const bl of this.blocks.values()) bl.mesh?.geometry.dispose();
    this.material.dispose();
    this.group.removeFromParent();
  }
}

/**
 * Building material: vertex colours plus procedural windows drawn in the fragment shader
 * (no textures, no extra geometry). Windows follow the wall direction (from screen-space
 * derivatives) and floors are counted from the building's base height (attribute aWin.y).
 * They fade out with distance and wherever they would alias.
 */
function facadeMaterial(): THREE.MeshLambertMaterial {
  const m = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true });
  m.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec4 aWin;\nvarying vec2 vWin;\nvarying vec3 vRel;\nvarying vec2 vLoc;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvWin = aWin.xy;\nvec3 wp = (modelMatrix * vec4(transformed, 1.0)).xyz;\nvRel = wp - cameraPosition;\nvLoc = wp.xz - aWin.zw;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
varying vec2 vWin;
varying vec3 vRel;
varying vec2 vLoc;
float band(float x, float a, float b) {
  float w = fwidth(x) * 0.8 + 1e-4;
  return smoothstep(a - w, a + w, x) - smoothstep(b - w, b + w, x);
}`)
      .replace('#include <color_fragment>', `#include <color_fragment>
{
  vec3 fn = normalize(cross(dFdx(vRel), dFdy(vRel)));
  float style = floor(vWin.x + 0.5);
  if (style > 0.5 && abs(fn.y) < 0.35) {
    float h = vRel.y + cameraPosition.y - vWin.y;
    vec2 t = normalize(vec2(-fn.z, fn.x) + 1e-5);
    // position relative to the building's first corner keeps the numbers small and precise
    float u = dot(vLoc, t);
    float floorH = style > 1.5 ? 3.7 : 3.0;
    float bayW = style > 2.5 ? 7.0 : (style > 1.5 ? 1.8 : 3.1);
    float fy = h / floorH;
    float fu = u / bayW;
    float px = max(fwidth(fy), fwidth(fu));
    float fade = (1.0 - smoothstep(0.18, 0.45, px)) * (1.0 - smoothstep(900.0, 1600.0, length(vRel)));
    float wy = fract(fy);
    float wu = fract(fu);
    float win;
    if (style > 2.5) {
      // industrial hall: one strip of skylight windows high on the wall
      win = band(h, 4.2, 5.4) * band(wu, 0.08, 0.92);
    } else if (style > 1.5) {
      // office: continuous glass bands with thin mullions
      win = band(wy, 0.22, 0.88) * band(wu, 0.05, 0.95) * step(1.0, fy);
      win = max(win, band(h, 0.6, 3.2) * band(wu, 0.04, 0.96) * 0.85);
    } else {
      // punched windows, ground floor slightly lower
      win = band(wy, 0.3, 0.78) * band(wu, 0.25, 0.75) * step(0.25, fy);
    }
    float cell = floor(fy) * 17.0 + floor(fu) * 3.0;
    float lit = fract(sin(cell + vWin.y * 0.37) * 43758.5);
    vec3 glass = mix(vec3(0.045, 0.055, 0.07), vec3(0.16, 0.19, 0.22), lit * 0.6 + 0.2 * step(1.5, style));
    // darker sill/ledge line between floors gives the wall some structure
    float ledge = band(wy, 0.0, 0.05) * step(1.0, fy) * step(style, 2.5) * 0.25;
    diffuseColor.rgb = mix(diffuseColor.rgb, glass, clamp(win, 0.0, 1.0) * fade);
    diffuseColor.rgb *= 1.0 - ledge * fade;
  }
}`);
  };
  m.customProgramCacheKey = () => 'city-facade-v1';
  return m;
}

/** Accumulates indexed, vertex-coloured building geometry. */
class GeoWriter {
  private pos: number[] = [];
  private col: number[] = [];
  private wattr: number[] = [];
  private idx: number[] = [];
  /** window style for walls of the next building() call */
  win = 0;
  private base = 0;
  private ox = 0;
  private oz = 0;

  get vertexCount(): number {
    return this.pos.length / 3;
  }

  private vert(x: number, y: number, z: number, c: readonly number[], k: number, w = 0): number {
    this.pos.push(x, y, z);
    this.wattr.push(w, this.base, this.ox, this.oz);
    this.col.push(Math.round(c[0] * k * 255), Math.round(c[1] * k * 255), Math.round(c[2] * k * 255), 255);
    return this.pos.length / 3 - 1;
  }

  /**
   * Footprint (fx, fz) is counter-clockwise seen from above in blender terms, i.e.
   * clockwise in three.js x/z. Walls face outward; roofs face up.
   */
  building(fx: number[], fz: number[], y0: number, y1: number, wall: readonly number[], roof: readonly number[],
    gable: boolean, house: boolean): void {
    const n = fx.length;
    this.base = y0;
    this.ox = fx[0];
    this.oz = fz[0];
    const bot = this.pos.length / 3;
    for (let i = 0; i < n; i += 1) this.vert(fx[i], y0, fz[i], wall, 0.7, this.win);
    const top = this.pos.length / 3;
    for (let i = 0; i < n; i += 1) this.vert(fx[i], y1, fz[i], wall, 1, this.win);
    for (let i = 0; i < n; i += 1) {
      const j = (i + 1) % n;
      this.idx.push(bot + i, bot + j, top + j, bot + i, top + j, top + i);
    }
    if (gable) {
      this.gableRoof(fx, fz, y1, wall, roof, house);
      return;
    }
    const r0 = this.pos.length / 3;
    for (let i = 0; i < n; i += 1) this.vert(fx[i], y1, fz[i], roof, 1);
    if (n === 4) {
      this.idx.push(r0, r0 + 1, r0 + 2, r0, r0 + 2, r0 + 3);
      return;
    }
    const contour = [];
    for (let i = 0; i < n; i += 1) contour.push(new THREE.Vector2(fx[i], -fz[i]));
    const tris = THREE.ShapeUtils.triangulateShape(contour, []);
    for (const t of tris) {
      const [a, b, c] = t;
      // up-facing in three.js: counter-clockwise when looking down -y => (b - a) x (c - a) has +y
      const cross = (fx[b] - fx[a]) * (fz[c] - fz[a]) - (fz[b] - fz[a]) * (fx[c] - fx[a]);
      if (cross < 0) this.idx.push(r0 + a, r0 + b, r0 + c);
      else this.idx.push(r0 + a, r0 + c, r0 + b);
    }
  }

  /** Steel-grey tetrahedron frame look: three faces up to an apex over the centroid. */
  tetrahedron(fx: number[], fz: number[], y0: number, y1: number): void {
    const cx = (fx[0] + fx[1] + fx[2]) / 3;
    const cz = (fz[0] + fz[1] + fz[2]) / 3;
    const steel = linear(0x8f969b);
    const shade = [0.95, 0.8, 0.65];
    this.base = y0;
    for (let i = 0; i < 3; i += 1) {
      const j = (i + 1) % 3;
      const a = this.vert(fx[i], y0, fz[i], steel, shade[i]);
      const b2 = this.vert(fx[j], y0, fz[j], steel, shade[i]);
      const c = this.vert(cx, y1, cz, steel, shade[i] * 1.05);
      this.idx.push(a, b2, c);
    }
  }

  /** Round gas holder: 32-sided ribbed cylinder with dark gallery bands and a flat cap. */
  gasHolder(fx: number[], fz: number[], y0: number, y1: number, minRadius = 0): void {
    let cx = 0;
    let cz = 0;
    for (let i = 0; i < fx.length; i += 1) {
      cx += fx[i];
      cz += fz[i];
    }
    cx /= fx.length;
    cz /= fx.length;
    let r = 0;
    for (let i = 0; i < fx.length; i += 1) r += Math.hypot(fx[i] - cx, fz[i] - cz);
    r = Math.max((r / fx.length) * 1.02, minRadius);
    const N = 32;
    const wall = linear(0x6f7478);
    const band = linear(0x3e4245);
    const roof = linear(0x55595c);
    this.base = y0;
    const levels: number[] = [y0];
    for (let y = y0 + 18; y < y1 - 6; y += 18) levels.push(y, y + 1.6);
    levels.push(y1);
    for (let l = 0; l + 1 < levels.length; l += 1) {
      const ya = levels[l];
      const yb = levels[l + 1];
      const isBand = l % 2 === 1;
      const ring = this.pos.length / 3;
      for (let k = 0; k <= N; k += 1) {
        const a = (k / N) * Math.PI * 2;
        // clockwise in three.js x/z so the walls face outward like the other buildings
        const x = cx + Math.cos(a) * r;
        const z = cz - Math.sin(a) * r;
        const rib = k % 2 === 0 ? 1 : 0.9;
        this.vert(x, ya, z, isBand ? band : wall, rib * (isBand ? 1 : 0.92));
        this.vert(x, yb, z, isBand ? band : wall, rib);
      }
      for (let k = 0; k < N; k += 1) {
        const p0 = ring + k * 2;
        this.idx.push(p0, p0 + 2, p0 + 3, p0, p0 + 3, p0 + 1);
      }
    }
    const c = this.vert(cx, y1 + r * 0.12, cz, roof, 1);
    const ring = this.pos.length / 3;
    for (let k = 0; k <= N; k += 1) {
      const a = (k / N) * Math.PI * 2;
      this.vert(cx + Math.cos(a) * r, y1, cz - Math.sin(a) * r, roof, 0.9);
    }
    for (let k = 0; k < N; k += 1) this.idx.push(c, ring + k, ring + k + 1);
  }

  private gableRoof(fx: number[], fz: number[], y1: number, wall: readonly number[], roof: readonly number[], house: boolean): void {
    const l0 = Math.hypot(fx[1] - fx[0], fz[1] - fz[0]);
    const l1 = Math.hypot(fx[2] - fx[1], fz[2] - fz[1]);
    // ridge runs along the long side; corners rotated so edge 0-1 is long
    const o = l0 >= l1 ? 0 : 1;
    const c = [0, 1, 2, 3].map((k) => (k + o) % 4);
    const short = Math.min(l0, l1);
    const rh = Math.min(short * (house ? 0.42 : 0.25), 5.5);
    const m12x = (fx[c[1]] + fx[c[2]]) / 2;
    const m12z = (fz[c[1]] + fz[c[2]]) / 2;
    const m30x = (fx[c[3]] + fx[c[0]]) / 2;
    const m30z = (fz[c[3]] + fz[c[0]]) / 2;
    const yr = y1 + rh;
    // gable ends (wall colour)
    const g1 = this.pos.length / 3;
    this.vert(fx[c[1]], y1, fz[c[1]], wall, 1, this.win);
    this.vert(fx[c[2]], y1, fz[c[2]], wall, 1, this.win);
    this.vert(m12x, yr, m12z, wall, 1, this.win);
    this.vert(fx[c[3]], y1, fz[c[3]], wall, 1, this.win);
    this.vert(fx[c[0]], y1, fz[c[0]], wall, 1, this.win);
    this.vert(m30x, yr, m30z, wall, 1, this.win);
    this.idx.push(g1, g1 + 1, g1 + 2, g1 + 3, g1 + 4, g1 + 5);
    // roof slopes
    const r = this.pos.length / 3;
    this.vert(fx[c[0]], y1, fz[c[0]], roof, 1);
    this.vert(fx[c[1]], y1, fz[c[1]], roof, 1);
    this.vert(m12x, yr, m12z, roof, 1);
    this.vert(m30x, yr, m30z, roof, 1);
    this.vert(fx[c[2]], y1, fz[c[2]], roof, 0.86);
    this.vert(fx[c[3]], y1, fz[c[3]], roof, 0.86);
    this.vert(m30x, yr, m30z, roof, 0.86);
    this.vert(m12x, yr, m12z, roof, 0.86);
    this.idx.push(r, r + 1, r + 2, r, r + 2, r + 3, r + 4, r + 5, r + 6, r + 4, r + 6, r + 7);
  }

  geometry(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('color', new THREE.Uint8BufferAttribute(this.col, 4, true));
    g.setAttribute('aWin', new THREE.Float32BufferAttribute(this.wattr, 4));
    const nv = this.pos.length / 3;
    g.setIndex(nv > 65535 ? new THREE.Uint32BufferAttribute(this.idx, 1) : new THREE.Uint16BufferAttribute(this.idx, 1));
    g.computeBoundingSphere();
    g.computeBoundingBox();
    return g;
  }
}
