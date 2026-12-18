import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
/** Anything that gives the contact height of the ground (World.ground). */
export interface HeightFn {
  height(x: number, z: number): number;
}

/**
 * Airport ground vehicles: the yellow tow tractor (which also works as the FOLLOW ME car
 * to the runway) built from rounded parts, real tyres, glass cab and lights.
 * Forward is -z, the tow hitch sits at the back (+z).
 */

export const TUG_LEN = 5.2;

function signTexture(): THREE.CanvasTexture {
  const cv = document.createElement('canvas');
  cv.width = 256;
  cv.height = 64;
  const c = cv.getContext('2d');
  if (c) {
    // yellow/black checker border, FOLLOW ME in the middle
    c.fillStyle = '#111';
    c.fillRect(0, 0, 256, 64);
    for (let i = 0; i < 32; i += 1) {
      c.fillStyle = i % 2 ? '#f2b705' : '#111';
      c.fillRect(i * 8, 0, 8, 8);
      c.fillStyle = i % 2 ? '#111' : '#f2b705';
      c.fillRect(i * 8, 56, 8, 8);
    }
    c.fillStyle = '#f2b705';
    c.font = 'bold 36px sans-serif';
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.fillText('FOLLOW ME', 128, 33);
  }
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

export interface Vehicle {
  root: THREE.Group;
  /** green roof lamps (FOLLOW ME), amber beacon */
  greens: THREE.MeshBasicMaterial;
  beacon: THREE.MeshBasicMaterial;
  bar: THREE.Object3D;
  sign: THREE.Object3D;
  wheels: THREE.Object3D[];
}

export function makeTug(): Vehicle {
  const g = new THREE.Group();
  const yellow = new THREE.MeshStandardMaterial({ color: 0xf0b400, roughness: 0.45, metalness: 0.15 });
  const dark = new THREE.MeshStandardMaterial({ color: 0x1d2024, roughness: 0.7, metalness: 0.2 });
  const rubber = new THREE.MeshStandardMaterial({ color: 0x141414, roughness: 0.95 });
  const rim = new THREE.MeshStandardMaterial({ color: 0xb8bcc0, roughness: 0.35, metalness: 0.8 });
  const glass = new THREE.MeshStandardMaterial({ color: 0x1e2c36, roughness: 0.08, metalness: 0.6, transparent: true, opacity: 0.75 });
  const stripe = new THREE.MeshStandardMaterial({ color: 0x111111, roughness: 0.6 });
  const lamp = new THREE.MeshBasicMaterial({ color: 0xfff6d8 });
  const tail = new THREE.MeshBasicMaterial({ color: 0xb01010 });
  const add = (geo: THREE.BufferGeometry, m: THREE.Material, x: number, y: number, z: number, parent: THREE.Object3D = g) => {
    const o = new THREE.Mesh(geo, m);
    o.position.set(x, y, z);
    o.castShadow = true;
    parent.add(o);
    return o;
  };
  const rbox = (w: number, h: number, d: number, r: number) => new RoundedBoxGeometry(w, h, d, 3, r);

  // body: low chassis with sloped nose, engine deck, cab at the back
  add(rbox(2.5, 0.75, TUG_LEN, 0.18), yellow, 0, 0.85, 0);
  const nose = add(rbox(2.4, 0.4, 1.3, 0.15), yellow, 0, 1.25, -1.85);
  nose.rotation.x = -0.12;
  add(rbox(2.3, 0.45, 2.0, 0.12), yellow, 0, 1.35, -0.2);
  // black/yellow hazard stripes on both bumpers
  for (const z of [-TUG_LEN / 2 - 0.02, TUG_LEN / 2 + 0.02]) {
    add(new THREE.BoxGeometry(2.55, 0.32, 0.08), stripe, 0, 0.55, z);
    for (let i = 0; i < 6; i += 1) {
      const s = add(new THREE.BoxGeometry(0.2, 0.34, 0.09), yellow, -1.05 + i * 0.42, 0.55, z);
      s.rotation.z = 0.6;
    }
  }
  // cab: pillars, roof, glass
  const cabZ = 1.35;
  for (const [x, z] of [[-0.95, cabZ - 0.7], [0.95, cabZ - 0.7], [-0.95, cabZ + 0.7], [0.95, cabZ + 0.7]]) {
    add(new THREE.BoxGeometry(0.08, 1.15, 0.08), dark, x, 1.8, z);
  }
  add(rbox(2.1, 0.12, 1.6, 0.05), yellow, 0, 2.42, cabZ);
  add(new THREE.BoxGeometry(1.85, 1.0, 0.03), glass, 0, 1.8, cabZ - 0.7);
  add(new THREE.BoxGeometry(1.85, 1.0, 0.03), glass, 0, 1.8, cabZ + 0.7);
  for (const x of [-0.96, 0.96]) add(new THREE.BoxGeometry(0.03, 1.0, 1.35), glass, x, 1.8, cabZ);
  // seat and steering wheel inside the cab
  add(new THREE.BoxGeometry(0.6, 0.12, 0.6), dark, 0, 1.4, cabZ + 0.2);
  add(new THREE.BoxGeometry(0.6, 0.7, 0.1), dark, 0, 1.75, cabZ + 0.5);
  const sw = add(new THREE.TorusGeometry(0.2, 0.025, 6, 16), dark, 0, 1.75, cabZ - 0.35);
  sw.rotation.x = -1.0;
  // lights
  for (const x of [-0.9, 0.9]) {
    add(new THREE.CylinderGeometry(0.12, 0.12, 0.05, 12), lamp, x, 1.0, -TUG_LEN / 2 - 0.02).rotation.x = Math.PI / 2;
    add(new THREE.BoxGeometry(0.22, 0.1, 0.04), tail, x, 1.0, TUG_LEN / 2 + 0.02);
  }
  const beaconMat = new THREE.MeshBasicMaterial({ color: 0xff8a00 });
  add(new THREE.CylinderGeometry(0.1, 0.12, 0.18, 12), beaconMat, 0, 2.57, cabZ);
  // green FOLLOW ME lamps on a roof bar, and the sign (hidden while towing)
  const greens = new THREE.MeshBasicMaterial({ color: 0x1a5a28 });
  add(new THREE.BoxGeometry(1.6, 0.08, 0.12), dark, 0, 2.52, cabZ - 0.55);
  for (const x of [-0.65, 0.65]) add(new THREE.SphereGeometry(0.1, 10, 8), greens, x, 2.62, cabZ - 0.55);
  const sign = new THREE.Mesh(new THREE.PlaneGeometry(1.8, 0.45), new THREE.MeshBasicMaterial({ map: signTexture(), side: THREE.DoubleSide }));
  sign.position.set(0, 2.85, cabZ + 0.4);
  sign.visible = false;
  g.add(sign);
  // wheels: tyre with sidewall and rim
  const wheels: THREE.Object3D[] = [];
  for (const [x, z] of [[-1.15, -1.75], [1.15, -1.75], [-1.15, 1.75], [1.15, 1.75]]) {
    const w = new THREE.Group();
    w.position.set(x, 0.52, z);
    g.add(w);
    const tyre = add(new THREE.TorusGeometry(0.36, 0.17, 10, 22), rubber, 0, 0, 0, w);
    tyre.rotation.y = Math.PI / 2;
    tyre.scale.set(1, 1, 1.5);
    const hub = add(new THREE.CylinderGeometry(0.27, 0.27, 0.38, 16), rim, 0, 0, 0, w);
    hub.rotation.z = Math.PI / 2;
    wheels.push(w);
  }
  // tow hitch and the tow bar (shown when connected)
  add(new THREE.BoxGeometry(0.3, 0.2, 0.4), dark, 0, 0.6, TUG_LEN / 2 + 0.2);
  const bar = new THREE.Group();
  bar.position.set(0, 0.6, TUG_LEN / 2 + 0.3);
  const barMesh = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.07, 3.7, 10), new THREE.MeshStandardMaterial({ color: 0xd8d8d8, roughness: 0.35, metalness: 0.7 }));
  barMesh.rotation.x = Math.PI / 2;
  barMesh.position.z = 1.85;
  bar.add(barMesh);
  bar.visible = false;
  g.add(bar);
  return { root: g, greens, beacon: beaconMat, bar, sign, wheels };
}

/** Spins the wheels for a distance travelled (metres). */
export function rollWheels(v: Vehicle, dist: number): void {
  for (const w of v.wheels) w.rotation.x -= dist / 0.52;
}

// ------------------------------------------------------------------ follow me
interface Poly {
  pts: THREE.Vector3[];
  cum: number[];
  total: number;
}

function poly(pts: THREE.Vector3[]): Poly {
  const cum = [0];
  for (let i = 1; i < pts.length; i += 1) cum.push(cum[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z));
  return { pts, cum, total: cum[cum.length - 1] };
}

function at(p: Poly, s: number, out: THREE.Vector3, dir: THREE.Vector3): void {
  s = Math.max(0, Math.min(p.total, s));
  let i = 1;
  while (i < p.pts.length - 1 && p.cum[i] < s) i += 1;
  const a = p.pts[i - 1];
  const b = p.pts[i];
  const L = Math.max(1e-6, p.cum[i] - p.cum[i - 1]);
  const k = (s - p.cum[i - 1]) / L;
  out.set(a.x + (b.x - a.x) * k, 0, a.z + (b.z - a.z) * k);
  dir.set(b.x - a.x, 0, b.z - a.z).normalize();
}

/** Closest arc length on the polyline to (x, z), searching near `hint`. */
function project(p: Poly, x: number, z: number, hint: number): number {
  let best = hint;
  let bd = Infinity;
  for (let i = 1; i < p.pts.length; i += 1) {
    if (p.cum[i] < hint - 80 || p.cum[i - 1] > hint + 250) continue;
    const a = p.pts[i - 1];
    const b = p.pts[i];
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const L2 = dx * dx + dz * dz || 1;
    const k = Math.max(0, Math.min(1, ((x - a.x) * dx + (z - a.z) * dz) / L2));
    const px = a.x + dx * k;
    const pz = a.z + dz * k;
    const d = (px - x) ** 2 + (pz - z) ** 2;
    if (d < bd) {
      bd = d;
      best = p.cum[i - 1] + Math.sqrt(L2) * k;
    }
  }
  return best;
}

const _p = new THREE.Vector3();
const _d = new THREE.Vector3();

/**
 * The yellow car drives ahead of the aircraft along the taxi route to the runway with its
 * green lamps flashing, waits when the aircraft falls behind, and pulls off the runway at
 * the line-up point.
 */
export class FollowMe {
  readonly v: Vehicle;
  private readonly path: Poly;
  private readonly terrain: HeightFn;
  private s = 0; // car arc length
  private acS = 0; // aircraft arc length
  private speed = 0;
  private heading: number;
  private time = 0;
  private leaving = 0;
  done = false;
  private message = '';
  /** arc length of the line-up point (the second to last route point) */
  private readonly lineupS: number;

  constructor(v: Vehicle, terrain: HeightFn, route: THREE.Vector3[]) {
    this.v = v;
    this.terrain = terrain;
    this.path = poly(route.map((p) => new THREE.Vector3(p.x, 0, p.z)));
    this.lineupS = this.path.cum[Math.max(0, this.path.cum.length - 2)];
    v.sign.visible = true;
    v.bar.visible = false;
    // the car starts where the tractor was released
    this.s = project(this.path, v.root.position.x, v.root.position.z, 0);
    this.heading = -v.root.rotation.y;
    this.message = 'FOLLOW THE YELLOW CAR AND THE GREEN LIGHTS TO THE RUNWAY';
  }

  takeMessage(): string {
    const m = this.message;
    this.message = '';
    return m;
  }

  /** Remaining distance for the aircraft to the line-up point. */
  get remaining(): number {
    return Math.max(0, this.lineupS - this.acS);
  }

  update(dt: number, acPos: THREE.Vector3): void {
    if (this.done) return;
    this.time += dt;
    const flash = Math.sin(this.time * 7) > 0;
    this.v.greens.color.setHex(flash ? 0x3cff6a : 0x0d3315);
    this.v.beacon.color.setHex(Math.sin(this.time * 9) > 0 ? 0xff8a00 : 0x5a2a00);
    this.acS = project(this.path, acPos.x, acPos.z, this.acS);
    const r = this.v.root;
    if (this.leaving > 0 || this.acS > this.lineupS - 60) {
      // pull off to the side of the runway and drive away
      if (this.leaving === 0) this.message = 'RUNWAY AHEAD · LINE UP ON THE CENTRE LINE · FULL THRUST AND TAKE OFF';
      this.leaving += dt;
      const side = new THREE.Vector3(Math.cos(this.heading), 0, Math.sin(this.heading));
      const step = 10 * dt;
      r.position.addScaledVector(side, step * 0.7);
      r.position.x += Math.sin(this.heading) * step;
      r.position.z -= Math.cos(this.heading) * step;
      r.position.y = this.terrain.height(r.position.x, r.position.z);
      this.heading += 0.25 * dt;
      r.rotation.y = -this.heading;
      rollWheels(this.v, step);
      if (this.leaving > 12) this.done = true;
      return;
    }
    // stay about 60 m ahead of the aircraft; wait if it falls back
    const target = Math.min(this.lineupS + 40, this.acS + 60);
    const gap = target - this.s;
    const want = gap > 0 ? Math.min(12, gap * 0.5) : 0;
    this.speed += (want - this.speed) * Math.min(1, dt * 1.5);
    this.s += this.speed * dt;
    at(this.path, this.s, _p, _d);
    const h = Math.atan2(_d.x, -_d.z);
    let dh = h - this.heading;
    while (dh > Math.PI) dh -= 2 * Math.PI;
    while (dh < -Math.PI) dh += 2 * Math.PI;
    this.heading += dh * Math.min(1, dt * 3);
    const y = this.terrain.height(_p.x, _p.z);
    if (this.time < 3) r.position.lerp(_p.setY(y), Math.min(1, dt * 2.5));
    else r.position.set(_p.x, y, _p.z);
    r.rotation.set(0, -this.heading, 0);
    rollWheels(this.v, this.speed * dt);
  }
}
