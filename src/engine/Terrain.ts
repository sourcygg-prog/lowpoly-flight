import type { Vector3 } from 'three';

export interface Lake {
  x: number;
  z: number;
  radius: number;
  level: number;
}

export interface River {
  halfWidth: number;
  /** [x, waterLevel, z] in three.js world coordinates */
  points: [number, number, number][];
}

export interface TerrainMeta {
  size: number;
  cells: number;
  resolution: number;
  cellSize: number;
  originBlender: [number, number];
  heightFile: string;
  seaLevel: number;
  seabed: number;
  lakes: Lake[];
  rivers: River[];
}

/**
 * Height field exported by generate_map.py. Sampling uses exactly the same
 * triangle split as the rendered mesh, so the physics ground equals the visual ground.
 *
 * Blender (x, y) maps to three.js (x, -z).
 */
export class Terrain {
  readonly meta: TerrainMeta;
  private readonly h: Float32Array;
  private readonly res: number;
  private readonly cell: number;
  private readonly ox: number;
  private readonly oy: number;

  constructor(meta: TerrainMeta, heights: Float32Array) {
    if (heights.length !== meta.resolution * meta.resolution) {
      throw new Error(`terrain: expected ${meta.resolution ** 2} samples, got ${heights.length}`);
    }
    this.meta = meta;
    this.h = heights;
    this.res = meta.resolution;
    this.cell = meta.cellSize;
    this.ox = meta.originBlender[0];
    this.oy = meta.originBlender[1];
  }

  /** Terrain height at three.js world (x, z). Optionally writes the surface normal. */
  height(x: number, z: number, normal?: Vector3): number {
    const fx = (x - this.ox) / this.cell;
    const fy = (-z - this.oy) / this.cell;
    const n = this.meta.cells;
    if (!(fx >= 0 && fy >= 0 && fx < n && fy < n)) {
      normal?.set(0, 1, 0);
      return this.meta.seabed;
    }
    const i = Math.floor(fx);
    const j = Math.floor(fy);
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
