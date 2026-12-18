import * as THREE from 'three';
import type { City } from './City';
import { DEG } from './math';
import type { Terrain } from './Terrain';
import type { Airport, World } from './World';

/**
 * Full airports around the OSM runways, laid out the way real ones are:
 *
 *   runway ─ connectors ─ parallel taxiway ─ apron with stands ─ terminal with jet bridges
 *   plus control tower, hangars, fuel farm, floodlight masts, windsock and taxiway signs
 *
 * Sizes scale with the airport class (hub, regional, field). The layout goes on the side of
 * the main runway that is away from any parallel runway, otherwise on the side with fewer
 * OSM buildings; OSM buildings inside the new airport area are hidden so nothing overlaps.
 * Taxiways and aprons count as hard surface for the wheels, and the new buildings are solid.
 * Aircraft start parked at a free stand, engines off and parking brake set, and taxi out.
 */

interface Layout {
  taxiOff: number; // runway centre line to taxiway centre line
  taxiW: number;
  apronDepth: number;
  apronLen: number;
  stands: number;
  standGap: number;
  termDepth: number;
  termH: number;
  tower: number;
  hangars: number;
}

const LAYOUT: Record<string, Layout> = {
  hub: { taxiOff: 200, taxiW: 23, apronDepth: 250, apronLen: 900, stands: 12, standGap: 62, termDepth: 46, termH: 18, tower: 62, hangars: 3 },
  regional: { taxiOff: 150, taxiW: 18, apronDepth: 185, apronLen: 460, stands: 6, standGap: 58, termDepth: 30, termH: 13, tower: 34, hangars: 2 },
  field: { taxiOff: 95, taxiW: 12, apronDepth: 95, apronLen: 220, stands: 4, standGap: 45, termDepth: 16, termH: 7, tower: 16, hangars: 2 },
};

interface Frame {
  cx: number;
  cz: number;
  fx: number; // forward (along runway)
  fz: number;
  rx: number; // toward the airport side
  rz: number;
}

interface Solid {
  cx: number;
  cz: number;
  fx: number;
  fz: number;
  halfL: number;
  halfW: number;
  top: number;
}

export interface Stand {
  position: THREE.Vector3;
  quaternion: THREE.Quaternion;
  occupied: boolean;
}

/** The end of "06/24" that matches a take-off heading (in tens of degrees). */
function rwyName(designator: string, hdg10: number): string {
  const ends = designator.split('/').map((x) => x.trim()).filter(Boolean);
  let best = String(hdg10).padStart(2, '0');
  let bd = 99;
  for (const e of ends) {
    const n = parseInt(e, 10);
    if (!Number.isFinite(n)) continue;
    const d = Math.min(Math.abs(n - hdg10), 36 - Math.abs(n - hdg10));
    if (d < bd) {
      bd = d;
      best = e;
    }
  }
  return best;
}

export interface AirportSite {
  ap: Airport;
  stands: Stand[];
  /** holding point before the departure end of the main runway */
  hold: THREE.Vector3;
  /** taxi route from the apron to the holding point (world x/z, for the guidance line) */
  route: THREE.Vector3[];
  /** line-up point at the start of the runway, facing the take-off direction */
  lineup: THREE.Vector3;
  lineupQ: THREE.Quaternion;
  /** runway name for the take-off direction, e.g. "06" */
  rwy: string;
}

function canvasTex(w: number, h: number, draw: (c: CanvasRenderingContext2D) => void): THREE.CanvasTexture {
  const cv = document.createElement('canvas');
  cv.width = w;
  cv.height = h;
  const c = cv.getContext('2d');
  if (c) draw(c);
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 4;
  return t;
}

const lambert = (color: number, extra: THREE.MeshLambertMaterialParameters = {}) => new THREE.MeshLambertMaterial({ color, ...extra });

export class Airports {
  readonly root = new THREE.Group();
  readonly sites = new Map<string, AirportSite>();
  private readonly solids: Solid[] = [];
  private readonly terrain: Terrain;
  private readonly mats: Record<string, THREE.Material>;
  private readonly routeLine: THREE.Mesh;
  private readonly greens: THREE.InstancedMesh;
  private readonly statics: { site: AirportSite; stand: Stand; kind: 'a320' | 'b747' }[] = [];

  constructor(world: World, city: City) {
    this.terrain = world.terrain;
    this.root.name = 'Airports';
    const noise = (c: CanvasRenderingContext2D, base: string, n: number) => {
      c.fillStyle = base;
      c.fillRect(0, 0, 256, 256);
      for (let i = 0; i < n; i += 1) {
        const v = Math.random();
        c.fillStyle = v < 0.5 ? 'rgba(0,0,0,0.06)' : 'rgba(255,255,255,0.05)';
        c.fillRect(Math.random() * 256, Math.random() * 256, 1 + Math.random() * 3, 1 + Math.random() * 3);
      }
    };
    const asphalt = canvasTex(256, 256, (c) => noise(c, '#4d5054', 2500));
    const concrete = canvasTex(256, 256, (c) => {
      noise(c, '#9a9b97', 1800);
      c.strokeStyle = 'rgba(60,60,60,0.35)';
      c.lineWidth = 2;
      for (let i = 0; i <= 256; i += 64) {
        c.beginPath();
        c.moveTo(i, 0);
        c.lineTo(i, 256);
        c.moveTo(0, i);
        c.lineTo(256, i);
        c.stroke();
      }
    });
    const glass = canvasTex(256, 128, (c) => {
      const g = c.createLinearGradient(0, 0, 0, 128);
      g.addColorStop(0, '#5f7f99');
      g.addColorStop(1, '#2d4458');
      c.fillStyle = g;
      c.fillRect(0, 0, 256, 128);
      c.fillStyle = '#c9cfd4';
      for (let x = 0; x < 256; x += 32) c.fillRect(x, 0, 3, 128);
      c.fillRect(0, 0, 256, 6);
      c.fillRect(0, 62, 256, 4);
      c.fillRect(0, 122, 256, 6);
    });
    const paved = { polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -8 };
    const marks = { polygonOffset: true, polygonOffsetFactor: -5, polygonOffsetUnits: -12 };
    this.mats = {
      asphalt: lambert(0xffffff, { map: asphalt, ...paved }),
      concrete: lambert(0xffffff, { map: concrete, ...paved }),
      yellow: lambert(0xe0b020, marks),
      white: lambert(0xf2f2f2, marks),
      red: lambert(0xb3261e, marks),
      term: lambert(0xc9c6bf),
      roof: lambert(0x7d8084),
      glass: new THREE.MeshLambertMaterial({ map: glass, emissive: 0x0c1820 }),
      bridge: lambert(0xb8bcc0),
      tower: lambert(0xd8d6d0),
      towerGlass: new THREE.MeshLambertMaterial({ color: 0x2b4a5e, emissive: 0x0a1a24 }),
      hangar: lambert(0xa9adb1),
      hangarRoof: lambert(0x6f7a84),
      tank: lambert(0xe9e9e6),
      pole: lambert(0x8a8d90),
      sign: lambert(0xf2c21b),
      signDark: lambert(0x1b1b1b),
      sock: lambert(0xf26b1d),
    };
    const route = new THREE.MeshBasicMaterial({ color: 0x4fd1ff, transparent: true, opacity: 0.8, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -6, polygonOffsetUnits: -16 });
    this.routeLine = new THREE.Mesh(new THREE.BufferGeometry(), route);
    this.routeLine.visible = false;
    this.root.add(this.routeLine);
    // green taxiway centre-line lights along the route ("follow the greens")
    const lg = new THREE.SphereGeometry(0.32, 8, 5, 0, Math.PI * 2, 0, Math.PI / 2);
    this.greens = new THREE.InstancedMesh(lg, new THREE.MeshBasicMaterial({ color: 0x39ff6a, fog: false }), 600);
    this.greens.count = 0;
    this.greens.frustumCulled = false;
    this.greens.visible = false;
    this.root.add(this.greens);

    const all = world.airports;
    for (const ap of all) this.extendRunway(ap, world, city);
    for (const ap of all) this.build(ap, all, world, city);
    world.extraObstacle = (x, z, y) => this.top(x, z, y);
    world.extraObstacleNear = (x, z) => this.topNear(x, z);
  }

  // ------------------------------------------------------------------ layout
  private pick(ap: Airport, all: Airport[], city: City, L: Layout): Frame {
    const h = ap.headingDeg * DEG;
    const fx = Math.sin(h);
    const fz = -Math.cos(h);
    const rx = Math.cos(h);
    const rz = Math.sin(h);
    const [cx, , cz] = ap.position;
    let side = 1;
    const others = ap.runways.slice(1);
    if (others.length) {
      // away from the parallel runway(s)
      const d = others.reduce((s, r) => s + (r.center[0] - cx) * rx + (r.center[2] - cz) * rz, 0);
      side = d > 0 ? -1 : 1;
    } else {
      // the side with fewer OSM buildings in the future airport area
      const count = (sgn: number) => {
        let n = 0;
        for (let u = -L.apronLen / 2; u <= L.apronLen / 2; u += 40) {
          for (let v = L.taxiOff; v <= L.taxiOff + L.apronDepth + 60; v += 40) {
            const x = cx + fx * u + rx * v * sgn;
            const z = cz + fz * u + rz * v * sgn;
            if (city.buildingTop(x, z, -1e9) > -Infinity) n += 1;
          }
        }
        return n;
      };
      side = count(1) <= count(-1) ? 1 : -1;
    }
    void all;
    return { cx, cz, fx, fz, rx: rx * side, rz: rz * side };
  }

  private build(ap: Airport, all: Airport[], world: World, city: City): void {
    const L = LAYOUT[ap.kind] ?? LAYOUT.regional;
    const F = this.pick(ap, all, city, L);
    const len = ap.runwayLength;
    const P = (u: number, v: number) => new THREE.Vector3(F.cx + F.fx * u + F.rx * v, 0, F.cz + F.fz * u + F.rz * v);
    const g = new THREE.Group();
    g.name = ap.id;
    this.root.add(g);

    const apronV0 = L.taxiOff + L.taxiW / 2 + 25;
    const apronV1 = apronV0 + L.apronDepth;
    const termV = apronV1 + L.termDepth / 2;
    const apronU = Math.min(L.apronLen, len * 0.8) / 2;

    // hide OSM buildings in the new airport area (taxiway to the back of the terminal + hangars)
    const backV = termV + L.termDepth / 2 + 80;
    city.exclude((x, z) => {
      const dx = x - F.cx;
      const dz = z - F.cz;
      const u = dx * F.fx + dz * F.fz;
      const v = dx * F.rx + dz * F.rz;
      return Math.abs(u) < len / 2 + 120 && v > ap.runways[0].width / 2 + 10 && v < backV;
    });

    // ---- paved surfaces
    const tw = L.taxiW;
    this.strip(g, world, P(0, L.taxiOff), F, len + tw, tw, 'asphalt');
    const connectors = ap.kind === 'hub' ? [-0.5, -0.22, 0.22, 0.5] : ap.kind === 'regional' ? [-0.5, 0, 0.5] : [-0.5, 0.5];
    for (const k of connectors) {
      const u = k * (len - tw);
      const v0 = ap.runways[0].width / 2;
      this.strip(g, world, P(u, (v0 + L.taxiOff) / 2), F, tw, L.taxiOff - v0, 'asphalt');
      // holding position marking: two solid and two dashed yellow lines across the connector
      const hv = v0 + 45;
      for (let i = 0; i < 4; i += 1) this.strip(g, null, P(u, hv + i * 0.9), F, tw, 0.3, 'yellow', 'mark');
      this.sign(g, P(u - tw / 2 - 8, hv), F);
    }
    // taxiway centre line
    this.strip(g, null, P(0, L.taxiOff), F, len, 0.3, 'yellow', 'mark');
    for (const k of connectors) this.strip(g, null, P(k * (len - tw), (ap.runways[0].width / 2 + L.taxiOff) / 2), F, 0.3, L.taxiOff - ap.runways[0].width / 2, 'yellow', 'mark');
    // apron (concrete) and the link from the taxiway
    this.strip(g, world, P(0, (apronV0 + apronV1) / 2), F, apronU * 2, apronV1 - apronV0, 'concrete');
    this.strip(g, world, P(0, (L.taxiOff + apronV0) / 2), F, apronU * 2, apronV0 - L.taxiOff, 'asphalt');
    // apron taxi lane
    this.strip(g, null, P(0, apronV0 + 20), F, apronU * 2 - 20, 0.3, 'yellow', 'mark');

    // ---- stands with lead-in lines; aircraft park nose out (toward the taxiway)
    // departure end: where World.runwayStart puts a runway start (take-off along ap.headingDeg)
    const rs = world.runwayStart(ap, 70);
    const dirU = (rs.position.x - F.cx) * F.fx + (rs.position.z - F.cz) * F.fz < 0 ? -1 : 1;
    const uEnd = dirU * (len / 2 - tw / 2);
    const hdg = Math.round(((ap.headingDeg % 360) + 360) % 360 / 10) || 36;
    const site: AirportSite = {
      ap, stands: [], hold: P(uEnd, ap.runways[0].width / 2 + 52), route: [],
      lineup: rs.position.clone(), lineupQ: rs.quaternion.clone(), rwy: rwyName(ap.designator, hdg),
    };
    const n = Math.min(L.stands, Math.floor((apronU * 2 - 40) / L.standGap));
    const standOff = ap.kind === 'hub' ? 125 : ap.kind === 'regional' ? 112 : 55;
    const yaw = Math.atan2(-F.rx, -F.rz); // facing -side (toward the runway)
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw + Math.PI);
    for (let i = 0; i < n; i += 1) {
      const u = (i - (n - 1) / 2) * L.standGap;
      // far enough from the terminal that the chase camera stays outside the building
      const p = P(u, apronV1 - standOff);
      p.y = this.terrain.height(p.x, p.z);
      this.strip(g, null, P(u, (apronV0 + 20 + apronV1) / 2), F, 0.3, apronV1 - apronV0 - 26, 'yellow', 'mark');
      this.strip(g, null, P(u, apronV1 - 8), F, 6, 0.4, 'red', 'mark');
      site.stands.push({ position: p, quaternion: q.clone(), occupied: false });
    }
    // parked airliners on about half the stands of hubs and regionals
    if (ap.kind !== 'field') {
      site.stands.forEach((s, i) => {
        if (i % 2 === 1 || i === 0) return;
        s.occupied = true;
        this.statics.push({ site, stand: s, kind: ap.kind === 'hub' && i % 4 === 0 ? 'b747' : 'a320' });
      });
    }
    // taxi route: stand row → apron lane → taxiway → departure end → holding point
    // ... → onto the runway centre line → line-up point, then a stretch down the runway
    const r0 = P(0, apronV0 + 20);
    const r1 = P(dirU * (apronU - 10), apronV0 + 20);
    const r2 = P(dirU * (apronU - 10), L.taxiOff);
    const r3 = P(uEnd, L.taxiOff);
    const entry = P(uEnd, 0);
    const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(rs.quaternion);
    const roll = rs.position.clone().addScaledVector(fwd, 120);
    roll.y = 0;
    const lu = rs.position.clone();
    lu.y = 0;
    site.route = [r0, r1, r2, r3, site.hold, entry, lu, roll];
    this.sites.set(ap.id, site);

    // ---- terminal with glass front and jet bridges
    const termLen = Math.min(apronU * 2 * 0.9, n * L.standGap + 60);
    this.boxAt(g, P(0, termV), F, termLen, L.termDepth, L.termH, 'term', 'roof');
    const front = P(0, apronV1 - 0.2);
    this.facade(g, front, F, termLen - 4, L.termH * 0.8);
    if (ap.kind !== 'field') {
      site.stands.forEach((s, i) => {
        const u = (i - (n - 1) / 2) * L.standGap + L.standGap * 0.28;
        const bl = Math.min(38, standOff - 22);
        const c = P(u, apronV1 - bl / 2);
        this.boxAt(g, c, F, 3.6, bl, 3.4, 'bridge', 'bridge', 3.6);
        // supports
        const leg = P(u, apronV1 - bl + 2);
        this.boxAt(g, leg, F, 0.8, 0.8, 3.6, 'pole', 'pole');
        void s;
      });
    }

    // ---- control tower at the apron end
    const tp = P(apronU + 40, apronV1 + 10);
    this.tower(g, tp, L.tower);
    // ---- hangars past the other end of the apron
    for (let i = 0; i < L.hangars; i += 1) {
      const hw = ap.kind === 'hub' ? 80 : ap.kind === 'regional' ? 55 : 30;
      const hc = P(-apronU - 30 - hw / 2 - i * (hw + 20), apronV0 + hw * 0.55);
      this.hangar(g, hc, F, hw, hw * 0.8, ap.kind === 'field' ? 8 : 16);
    }
    // ---- fuel farm
    for (let i = 0; i < (ap.kind === 'field' ? 1 : 3); i += 1) {
      const c = P(apronU + 90 + i * 24, apronV1 + 40);
      this.cyl(g, c, 9, 11, 'tank');
    }
    // ---- floodlight masts along the back of the apron
    for (let u = -apronU + 30; u <= apronU - 30; u += 120) this.mast(g, P(u, apronV1 - 4));
    // ---- windsock beside the runway
    this.windsock(g, P(-len / 2 + 300, ap.runways[0].width / 2 + 60));
  }

  /**
   * Short runways are lengthened to 3 km so a heavy 747 can get airborne: the extension goes
   * on the end with flatter, drier ground, and the airport's main runway data (centre and
   * length) is moved onto the long runway, so spawns, taxi routes and holding points follow.
   */
  private extendRunway(ap: Airport, world: World, city: City): void {
    const NEED = 3000;
    const r0 = ap.runways[0];
    if (!r0 || ap.runwayLength >= NEED - 1) return;
    const ext = NEED - ap.runwayLength;
    const h = ap.headingDeg * DEG;
    const fx = Math.sin(h);
    const fz = -Math.cos(h);
    const [cx, , cz] = r0.center;
    const sample: { height: number; surface: 'runway' | 'ground' | 'water' } = { height: 0, surface: 'ground' };
    const score = (dir: number) => {
      let lo = Infinity;
      let hi = -Infinity;
      let wet = 0;
      for (let u = ap.runwayLength / 2; u <= ap.runwayLength / 2 + ext; u += 50) {
        const x = cx + fx * u * dir;
        const z = cz + fz * u * dir;
        world.ground(x, z, sample);
        lo = Math.min(lo, sample.height);
        hi = Math.max(hi, sample.height);
        if (sample.surface === 'water') wet += 1;
      }
      return hi - lo + wet * 100;
    };
    const dir = score(1) <= score(-1) ? 1 : -1;
    const mid = ap.runwayLength / 2 + ext / 2;
    const ecx = cx + fx * mid * dir;
    const ecz = cz + fz * mid * dir;
    const F: Frame = { cx: ecx, cz: ecz, fx, fz, rx: -fz, rz: fx };
    const g = new THREE.Group();
    g.name = `${ap.id}-extension`;
    this.root.add(g);
    const w = r0.width;
    this.strip(g, world, new THREE.Vector3(ecx, 0, ecz), F, ext + 4, w, 'asphalt');
    // centre line dashes and edge lines
    for (let u = -ext / 2 + 15; u < ext / 2 - 15; u += 60) this.strip(g, null, new THREE.Vector3(ecx + fx * u, 0, ecz + fz * u), F, 30, 0.9, 'white', 'mark');
    for (const sgn of [-1, 1]) this.strip(g, null, new THREE.Vector3(ecx - fz * sgn * (w / 2 - 1.5), 0, ecz + fx * sgn * (w / 2 - 1.5)), F, ext, 0.9, 'white', 'mark');
    // nothing may stand on the new runway
    city.exclude((x, z) => {
      const dx = x - ecx;
      const dz = z - ecz;
      return Math.abs(dx * fx + dz * fz) < ext / 2 + 150 && Math.abs(dx * -fz + dz * fx) < w / 2 + 60;
    });
    // the airport now has a 3 km main runway
    const nc = (ap.runwayLength / 2 - (ap.runwayLength + ext) / 2) * -dir;
    ap.position = [cx + fx * nc, ap.position[1], cz + fz * nc];
    ap.runwayLength = NEED;
    r0.length = NEED;
    r0.center = [ap.position[0], r0.center[1], ap.position[2]];
  }

  // ------------------------------------------------------------------ geometry helpers
  /** Ground strip draped on the terrain, centred on c, `along` x `across` metres. */
  private strip(g: THREE.Object3D, world: World | null, c: THREE.Vector3, F: Frame, along: number, across: number, mat: string, kind: 'pave' | 'mark' = 'pave'): void {
    const nu = Math.max(1, Math.ceil(along / 30));
    const nv = Math.max(1, Math.ceil(across / 30));
    const pos: number[] = [];
    const uv: number[] = [];
    const idx: number[] = [];
    // above the aerial photo layer, which sits up to ~0.3 m over the terrain
    const lift = kind === 'mark' ? 0.5 : 0.4;
    for (let j = 0; j <= nv; j += 1) {
      for (let i = 0; i <= nu; i += 1) {
        const u = (i / nu - 0.5) * along;
        const v = (j / nv - 0.5) * across;
        const x = c.x + F.fx * u + F.rx * v;
        const z = c.z + F.fz * u + F.rz * v;
        pos.push(x, this.terrain.height(x, z) + lift, z);
        uv.push(x / 40, z / 40);
      }
    }
    for (let j = 0; j < nv; j += 1) {
      for (let i = 0; i < nu; i += 1) {
        const a = j * (nu + 1) + i;
        const b = a + 1;
        const d = a + nu + 1;
        const e = d + 1;
        // keep the faces up whichever way the frame is mirrored
        const cross = (F.fx * F.rz - F.fz * F.rx) > 0;
        if (cross) idx.push(a, d, b, b, d, e);
        else idx.push(a, b, d, b, e, d);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    const m = new THREE.Mesh(geo, this.mats[mat]);
    m.receiveShadow = kind === 'pave';
    g.add(m);
    if (world) world.addPaved(c.x, c.z, F.fx, F.fz, along / 2, across / 2);
  }

  /** Box resting on the ground (or `lift` metres above it), aligned with the runway frame. */
  private boxAt(g: THREE.Object3D, c: THREE.Vector3, F: Frame, along: number, across: number, h: number, wall: string, roof: string, lift = 0): void {
    const y = this.groundMin(c, F, along, across) + lift;
    const m = new THREE.Mesh(new THREE.BoxGeometry(along, h, across), [this.mats[wall], this.mats[wall], this.mats[roof], this.mats[wall], this.mats[wall], this.mats[wall]]);
    m.position.set(c.x, y + h / 2, c.z);
    m.rotation.y = Math.atan2(F.fx, F.fz) - Math.PI / 2;
    m.castShadow = true;
    m.receiveShadow = true;
    g.add(m);
    if (lift < 1) this.solids.push({ cx: c.x, cz: c.z, fx: F.fx, fz: F.fz, halfL: along / 2, halfW: across / 2, top: y + h });
  }

  private groundMin(c: THREE.Vector3, F: Frame, along: number, across: number): number {
    let y = Infinity;
    for (const [a, b] of [[-1, -1], [1, -1], [-1, 1], [1, 1], [0, 0]]) {
      const x = c.x + F.fx * a * along / 2 + F.rx * b * across / 2;
      const z = c.z + F.fz * a * along / 2 + F.rz * b * across / 2;
      y = Math.min(y, this.terrain.height(x, z));
    }
    return y - 0.3;
  }

  private facade(g: THREE.Object3D, c: THREE.Vector3, F: Frame, w: number, h: number): void {
    const tex = (this.mats.glass as THREE.MeshLambertMaterial).map;
    const geo = new THREE.PlaneGeometry(w, h);
    const uv = geo.attributes.uv;
    for (let i = 0; i < uv.count; i += 1) uv.setXY(i, uv.getX(i) * (w / 16), uv.getY(i) * (h / 8));
    void tex;
    const m = new THREE.Mesh(geo, this.mats.glass);
    m.position.set(c.x, this.terrain.height(c.x, c.z) + h / 2 + 0.5, c.z);
    m.rotation.y = Math.atan2(-F.rx, -F.rz);
    g.add(m);
  }

  private cyl(g: THREE.Object3D, c: THREE.Vector3, r: number, h: number, mat: string): void {
    const y = this.terrain.height(c.x, c.z);
    const m = new THREE.Mesh(new THREE.CylinderGeometry(r, r, h, 20), this.mats[mat]);
    m.position.set(c.x, y + h / 2, c.z);
    m.castShadow = true;
    g.add(m);
    this.solids.push({ cx: c.x, cz: c.z, fx: 1, fz: 0, halfL: r, halfW: r, top: y + h });
  }

  private tower(g: THREE.Object3D, c: THREE.Vector3, h: number): void {
    const y = this.terrain.height(c.x, c.z);
    const shaft = new THREE.Mesh(new THREE.CylinderGeometry(h * 0.06, h * 0.08, h, 12), this.mats.tower);
    shaft.position.set(c.x, y + h / 2, c.z);
    shaft.castShadow = true;
    g.add(shaft);
    const cr = h * 0.14;
    const cab = new THREE.Mesh(new THREE.CylinderGeometry(cr * 1.1, cr * 0.85, h * 0.09, 8), this.mats.towerGlass);
    cab.position.set(c.x, y + h + h * 0.045, c.z);
    g.add(cab);
    const roof = new THREE.Mesh(new THREE.CylinderGeometry(cr * 0.6, cr * 1.2, h * 0.04, 8), this.mats.roof);
    roof.position.set(c.x, y + h * 1.11, c.z);
    g.add(roof);
    const base = new THREE.Mesh(new THREE.CylinderGeometry(cr * 1.0, cr * 1.0, h * 0.06, 8), this.mats.tower);
    base.position.set(c.x, y + h - h * 0.02, c.z);
    g.add(base);
    this.solids.push({ cx: c.x, cz: c.z, fx: 1, fz: 0, halfL: cr, halfW: cr, top: y + h * 1.13 });
  }

  private hangar(g: THREE.Object3D, c: THREE.Vector3, F: Frame, w: number, d: number, h: number): void {
    this.boxAt(g, c, F, w, d, h * 0.7, 'hangar', 'hangar');
    const y = this.groundMin(c, F, w, d);
    // arched roof: a half-ellipse profile across the hangar, extruded along its length
    const prof = new THREE.Shape();
    const rx = d / 2;
    const ry = h * 0.6;
    prof.moveTo(-rx, 0);
    for (let k = 1; k <= 16; k += 1) {
      const a = Math.PI - (k / 16) * Math.PI;
      prof.lineTo(Math.cos(a) * rx, Math.sin(a) * ry);
    }
    prof.lineTo(-rx, 0);
    const geo = new THREE.ExtrudeGeometry(prof, { depth: w, bevelEnabled: false, steps: 1 });
    geo.translate(0, 0, -w / 2);
    const roof = new THREE.Mesh(geo, this.mats.hangarRoof);
    roof.position.set(c.x, y + h * 0.7, c.z);
    roof.rotation.y = Math.atan2(F.fx, F.fz);
    roof.castShadow = true;
    g.add(roof);
    this.solids[this.solids.length - 1].top += h * 0.6;
  }

  private mast(g: THREE.Object3D, c: THREE.Vector3): void {
    const y = this.terrain.height(c.x, c.z);
    const p = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.45, 24, 6), this.mats.pole);
    p.position.set(c.x, y + 12, c.z);
    g.add(p);
    const head = new THREE.Mesh(new THREE.BoxGeometry(3, 1.2, 1.2), this.mats.pole);
    head.position.set(c.x, y + 24.4, c.z);
    g.add(head);
  }

  private sign(g: THREE.Object3D, c: THREE.Vector3, F: Frame): void {
    const y = this.terrain.height(c.x, c.z);
    const s = new THREE.Mesh(new THREE.BoxGeometry(3.2, 1.1, 0.3), [this.mats.sign, this.mats.sign, this.mats.signDark, this.mats.signDark, this.mats.sign, this.mats.sign]);
    s.position.set(c.x, y + 0.9, c.z);
    s.rotation.y = Math.atan2(F.fx, F.fz);
    g.add(s);
  }

  private windsock(g: THREE.Object3D, c: THREE.Vector3): void {
    const y = this.terrain.height(c.x, c.z);
    const p = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.1, 6, 6), this.mats.pole);
    p.position.set(c.x, y + 3, c.z);
    g.add(p);
    const s = new THREE.Mesh(new THREE.ConeGeometry(0.5, 3, 10, 1, true), this.mats.sock);
    s.rotation.z = Math.PI / 2;
    s.position.set(c.x + 1.5, y + 5.7, c.z);
    g.add(s);
  }

  // ------------------------------------------------------------------ parked aircraft
  /** Adds the static airliners once the models are loaded. */
  placeStatics(models: { a320?: THREE.Object3D; b747?: THREE.Object3D }): void {
    for (const s of this.statics) {
      const src = models[s.kind];
      if (!src) continue;
      const m = src.clone(true);
      m.position.copy(s.stand.position);
      m.position.y += (s.kind === 'b747' ? 5.6 : 3.95) + 0.42;
      m.quaternion.copy(s.stand.quaternion);
      m.traverse((o) => {
        if ((o as THREE.Mesh).isMesh) {
          o.castShadow = true;
          o.matrixAutoUpdate = true;
        }
      });
      this.root.add(m);
      const span = s.kind === 'b747' ? 32 : 18;
      this.solids.push({ cx: m.position.x, cz: m.position.z, fx: 1, fz: 0, halfL: span * 0.6, halfW: span * 0.6, top: m.position.y + 6 });
    }
  }

  // ------------------------------------------------------------------ queries
  private top(x: number, z: number, y: number): number {
    let t = -Infinity;
    for (const s of this.solids) {
      if (s.top < y || s.top <= t) continue;
      const dx = x - s.cx;
      const dz = z - s.cz;
      if (Math.abs(dx * s.fx + dz * s.fz) <= s.halfL && Math.abs(dx * -s.fz + dz * s.fx) <= s.halfW) t = s.top;
    }
    return t;
  }

  private topNear(x: number, z: number): number {
    let t = -Infinity;
    for (const s of this.solids) if (Math.abs(x - s.cx) < 1200 && Math.abs(z - s.cz) < 1200) t = Math.max(t, s.top);
    return t;
  }

  /** A free stand at an airport (slot picks among the free ones). */
  stand(id: string, slot = 0): Stand | null {
    const site = this.sites.get(id);
    if (!site) return null;
    const free = site.stands.filter((s) => !s.occupied);
    if (!free.length) return null;
    return free[slot % free.length];
  }

  /** Shows the cyan taxi guidance line for an airport, or hides it. */
  showRoute(id: string | null, from?: THREE.Vector3): void {
    const site = id ? this.sites.get(id) : null;
    if (!site) {
      this.routeLine.visible = false;
      this.greens.visible = false;
      return;
    }
    const pts = from ? [from.clone(), ...site.route] : site.route;
    const pos: number[] = [];
    const idx: number[] = [];
    const w = 0.6;
    let k = 0;
    for (let i = 0; i + 1 < pts.length; i += 1) {
      const a = pts[i];
      const b = pts[i + 1];
      const len = Math.hypot(b.x - a.x, b.z - a.z);
      if (len < 1) continue;
      const nx = -(b.z - a.z) / len;
      const nz = (b.x - a.x) / len;
      const steps = Math.max(1, Math.ceil(len / 25));
      for (let s = 0; s <= steps; s += 1) {
        const t = s / steps;
        const x = a.x + (b.x - a.x) * t;
        const z = a.z + (b.z - a.z) * t;
        const y = this.terrain.height(x, z) + 0.6;
        pos.push(x + nx * w, y, z + nz * w, x - nx * w, y, z - nz * w);
        if (s > 0) {
          const o = k - 2;
          idx.push(o, o + 1, k, o + 1, k + 1, k);
          idx.push(o, k, o + 1, o + 1, k, k + 1);
        }
        k += 2;
      }
      // chevron arrows pointing along the route
      const dx = (b.x - a.x) / len;
      const dz = (b.z - a.z) / len;
      for (let d = 15; d < len - 5; d += 30) {
        const cx = a.x + dx * d;
        const cz = a.z + dz * d;
        const y = this.terrain.height(cx, cz) + 0.62;
        // two arms of a ">" made of quads, 4 m long, 1.2 m wide
        for (const sgn of [1, -1]) {
          const tipX = cx + dx * 2;
          const tipZ = cz + dz * 2;
          const bx = cx - dx * 1.2 + nx * 2.6 * sgn;
          const bz = cz - dz * 1.2 + nz * 2.6 * sgn;
          const ox = dx * 1.3;
          const oz = dz * 1.3;
          pos.push(tipX, y, tipZ, bx, y, bz, bx - ox, y, bz - oz, tipX - ox, y, tipZ - oz);
          idx.push(k, k + 1, k + 2, k, k + 2, k + 3, k, k + 2, k + 1, k, k + 3, k + 2);
          k += 4;
        }
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setIndex(idx);
    this.routeLine.geometry.dispose();
    this.routeLine.geometry = geo;
    this.routeLine.visible = true;
    // lights every 12 m along the whole route
    const m = new THREE.Matrix4();
    let n = 0;
    let carry = 6;
    for (let i = 0; i + 1 < pts.length && n < 600; i += 1) {
      const a = pts[i];
      const b = pts[i + 1];
      const len = Math.hypot(b.x - a.x, b.z - a.z);
      let d = carry;
      for (; d < len && n < 600; d += 12) {
        const x = a.x + ((b.x - a.x) * d) / len;
        const z = a.z + ((b.z - a.z) * d) / len;
        m.makeTranslation(x, this.terrain.height(x, z) + 0.5, z);
        this.greens.setMatrixAt(n, m);
        n += 1;
      }
      carry = d - len;
    }
    this.greens.count = n;
    this.greens.instanceMatrix.needsUpdate = true;
    this.greens.visible = true;
  }
}
