import type { Vector3 } from 'three';

export interface GridMeta {
  /** Blender (x east, y north) of the grid's south-west corner. */
  origin: [number, number];
  cells: number;
  cellSize: number;
}

export interface AreaMeta {
  file: string;
  origin: [number, number];
  size: number;
}

export interface TerrainMeta {
  version: number;
  size: number;
  half: number;
  coarse: GridMeta;
  fine: GridMeta & { size: number };
  heightFile: string;
  edgeLevel: number;
  textures: { near: AreaMeta; far: AreaMeta };
  waterMask: AreaMeta;
  buildings: { index: string; data: string };
  city: { name: string; centroid: [number, number] };
  attribution: string;
}

/** One regular height grid; cells split along the (i,j)-(i+1,j+1) diagonal. */
class HeightGrid {
  readonly ox: number;
  readonly oy: number;
  readonly n: number;
  readonly cell: number;
  readonly size: number;
  private readonly res: number;
  private readonly h: Float32Array;

  constructor(m: GridMeta, h: Float32Array) {
    this.ox = m.origin[0];
    this.oy = m.origin[1];
    this.n = m.cells;
    this.cell = m.cellSize;
    this.size = m.cells * m.cellSize;
    this.res = m.cells + 1;
    this.h = h;
  }

  contains(bx: number, by: number): boolean {
    return bx >= this.ox && by >= this.oy && bx < this.ox + this.size && by < this.oy + this.size;
  }

  height(bx: number, by: number, normal?: Vector3): number {
    const fx = (bx - this.ox) / this.cell;
    const fy = (by - this.oy) / this.cell;
    const i = Math.min(Math.max(Math.floor(fx), 0), this.n - 1);
    const j = Math.min(Math.max(Math.floor(fy), 0), this.n - 1);
    const tx = fx - i;
    const ty = fy - j;
    const r = this.res;
    const h = this.h;
    const h00 = h[j * r + i];
    const h10 = h[j * r + i + 1];
    const h01 = h[(j + 1) * r + i];
    const h11 = h[(j + 1) * r + i + 1];
    let height: number;
    let dx: number;
    let dy: number;
    if (tx >= ty) {
      height = h00 + tx * (h10 - h00) + ty * (h11 - h10);
      dx = (h10 - h00) / this.cell;
      dy = (h11 - h10) / this.cell;
    } else {
      height = h00 + ty * (h01 - h00) + tx * (h11 - h01);
      dx = (h11 - h01) / this.cell;
      dy = (h01 - h00) / this.cell;
    }
    // Blender normal (-dh/dx, -dh/dy, 1) -> three (x, z, -y)
    normal?.set(-dx, 1, dy).normalize();
    return height;
  }
}

/**
 * Height field exported by generate_map.py: a coarse grid over the whole map and a
 * fine grid around the city. Sampling uses the same triangles as the rendered meshes,
 * so the physics ground equals the visual ground.
 *
 * Blender (x, y) maps to three.js (x, -z).
 */
export class Terrain {
  readonly meta: TerrainMeta;
  private readonly coarse: HeightGrid;
  private readonly fine: HeightGrid;

  constructor(meta: TerrainMeta, heights: Float32Array) {
    const nc = (meta.coarse.cells + 1) ** 2;
    const nf = (meta.fine.cells + 1) ** 2;
    if (heights.length !== nc + nf) {
      throw new Error(`terrain: expected ${nc + nf} samples, got ${heights.length}`);
    }
    this.meta = meta;
    this.coarse = new HeightGrid(meta.coarse, heights.subarray(0, nc));
    this.fine = new HeightGrid(meta.fine, heights.subarray(nc));
  }

  /** Terrain height at three.js world (x, z). Optionally writes the surface normal. */
  height(x: number, z: number, normal?: Vector3): number {
    const bx = x;
    const by = -z;
    if (this.fine.contains(bx, by)) return this.fine.height(bx, by, normal);
    if (this.coarse.contains(bx, by)) return this.coarse.height(bx, by, normal);
    normal?.set(0, 1, 0);
    return this.meta.edgeLevel - 0.3;
  }

  inside(x: number, z: number): boolean {
    return this.coarse.contains(x, -z);
  }
}
