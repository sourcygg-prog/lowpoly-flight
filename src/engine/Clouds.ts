import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { prng } from './math';

/**
 * Low-poly cumulus clusters merged into a single draw call. Shading is baked per
 * face (soft key from the sun, cool undersides) into vertex colours and drawn
 * unlit, so the facets stay readable without turning into dark grey rocks.
 */
export class Clouds {
  readonly mesh: THREE.Mesh;

  constructor(count: number, extent: number, sunDir: THREE.Vector3) {
    const rnd = prng(7331);
    const sun = sunDir.clone().normalize();
    const lit = new THREE.Color('#FFFDF8');
    const shade = new THREE.Color('#C4CDD6');
    const geos: THREE.BufferGeometry[] = [];
    const a = new THREE.Vector3();
    const b = new THREE.Vector3();
    const c = new THREE.Vector3();
    const n = new THREE.Vector3();
    const col = new THREE.Color();
    for (let k = 0; k < count; k += 1) {
      const cx = (rnd() * 2 - 1) * extent;
      const cz = (rnd() * 2 - 1) * extent;
      const cy = 1500 + rnd() * 1300;
      const blobs = 4 + Math.floor(rnd() * 5);
      const size = 0.7 + rnd() * 0.8;
      for (let j = 0; j < blobs; j += 1) {
        const r = (140 + rnd() * 200) * size;
        const g = new THREE.IcosahedronGeometry(r, 1);
        g.scale(1, 0.5 + rnd() * 0.15, 1);
        g.rotateY(rnd() * Math.PI);
        const ang = rnd() * Math.PI * 2;
        const d = rnd() * 360 * size;
        const by = cy + (rnd() - 0.3) * r * 0.3;
        g.translate(cx + Math.cos(ang) * d, by, cz + Math.sin(ang) * d);
        const geo = g.index ? g.toNonIndexed() : g;
        if (geo !== g) g.dispose();
        geo.deleteAttribute('normal');
        geo.deleteAttribute('uv');
        const pos = geo.getAttribute('position');
        const colors = new Float32Array(pos.count * 3);
        for (let i = 0; i < pos.count; i += 3) {
          a.fromBufferAttribute(pos, i);
          b.fromBufferAttribute(pos, i + 1);
          c.fromBufferAttribute(pos, i + 2);
          n.subVectors(c, b).cross(a.sub(b)).normalize();
          // wrap lighting: never darker than the cool sky-lit underside
          const key = THREE.MathUtils.clamp(0.55 + 0.45 * n.dot(sun), 0, 1);
          const up = THREE.MathUtils.clamp(0.5 + 0.5 * n.y, 0, 1);
          col.copy(shade).lerp(lit, Math.min(1, key * 0.75 + up * 0.35));
          for (let v = 0; v < 3; v += 1) {
            colors[(i + v) * 3] = col.r * 1.18;
            colors[(i + v) * 3 + 1] = col.g * 1.18;
            colors[(i + v) * 3 + 2] = col.b * 1.18;
          }
        }
        geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
        geos.push(geo);
      }
    }
    const merged = mergeGeometries(geos, false) ?? new THREE.BufferGeometry();
    geos.forEach((g) => g.dispose());
    const mat = new THREE.MeshBasicMaterial({ vertexColors: true, fog: true });
    this.mesh = new THREE.Mesh(merged, mat);
    this.mesh.frustumCulled = false;
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
    this.mesh.removeFromParent();
  }
}
