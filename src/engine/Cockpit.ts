import * as THREE from 'three';
import type { AircraftClass } from './AircraftConfig';
import { DEG, clamp, wrap360 } from './math';

/**
 * First-person cockpit: a stylized interior built in code around the pilot's eye, with live
 * screens and levers you can use with the mouse or a finger, like in modern flight sims.
 *
 *  airliner (A320, 747): glareshield, panel with PFD / ND / engine screens for both pilots,
 *    gear lever on the centre panel, pedestal with throttle levers, flap lever, engine
 *    master switches and parking brake, window pillars, roof and side walls
 *  fighter (F-15E): compact panel with round gauges and two MFDs, HUD combiner, canopy
 *    bows, throttle and switches on the left console, gear handle left of the panel
 *
 * Everything is attached to the aircraft model root, so it moves with the aircraft; it is
 * only visible in the cockpit camera. The whole panel face is one canvas texture, redrawn
 * about 15 times a second.
 */

export type CockpitAction = 'gear' | 'flapsUp' | 'flapsDown' | 'engine' | 'parkBrake' | 'throttle';

export interface CockpitState {
  ias: number; // kt
  alt: number; // ft
  vsi: number; // fpm
  hdg: number;
  pitch: number;
  roll: number;
  throttle: number; // 0..1
  spool: number; // 0..1 engine speed
  flaps: number; // deg
  flapsTarget: number;
  gearDown: boolean;
  gearPos: number; // 0..1
  engine: string;
  parkBrake: boolean;
  brakes: boolean;
  navId: string;
  navBrg: number;
  navDst: number; // nm
  g: number;
  stall: boolean;
}

interface Control {
  mesh: THREE.Object3D;
  action: CockpitAction;
  label: string;
}

const PANEL = new THREE.MeshLambertMaterial({ color: 0x3a3f45 });
const DARK = new THREE.MeshLambertMaterial({ color: 0x24272b });
const FRAME = new THREE.MeshLambertMaterial({ color: 0x55595e });
const BEIGE = new THREE.MeshLambertMaterial({ color: 0x8b8a84 });
const BLACK = new THREE.MeshLambertMaterial({ color: 0x15171a });
const KNOB = new THREE.MeshLambertMaterial({ color: 0xd9dcdf });
const RED = new THREE.MeshLambertMaterial({ color: 0xb8322a });
for (const m of [PANEL, DARK, FRAME, BEIGE, BLACK, KNOB, RED]) {
  m.fog = false;
  // the cabin is lit from all sides: keep it readable when the sun is behind it
  m.emissive = m.color.clone().multiplyScalar(0.55);
}

/** group the helpers add to while a cockpit is being built */
let CUR: THREE.Object3D = new THREE.Group();

function box(w: number, h: number, d: number, mat: THREE.Material, x: number, y: number, z: number, parent: THREE.Object3D = CUR): THREE.Mesh {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
  m.position.set(x, y, z);
  parent.add(m);
  return m;
}

/** Thin box from point a to point b (window pillars, frame bars). */
function bar(a: THREE.Vector3, b: THREE.Vector3, w: number, d: number, mat: THREE.Material, parent: THREE.Object3D): THREE.Mesh {
  const len = a.distanceTo(b);
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, len, d), mat);
  m.position.copy(a).add(b).multiplyScalar(0.5);
  m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.clone().sub(a).normalize());
  parent.add(m);
  return m;
}

export class Cockpit {
  readonly root = new THREE.Group();
  readonly kind: AircraftClass;
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly tex: THREE.CanvasTexture;
  private readonly controls: Control[] = [];
  private readonly throttles: THREE.Object3D[] = [];
  private gearLever: THREE.Object3D | null = null;
  private flapLever: THREE.Object3D | null = null;
  private engineSwitches: THREE.Object3D[] = [];
  private brakeKnob: THREE.Object3D | null = null;
  private readonly engines: number;
  private timer = 0;
  private hover: THREE.Object3D | null = null;
  /** panel extent in local x (for drawing the canvas in panel units) */
  private readonly px0: number;
  private readonly px1: number;
  private readonly eyeX: number;

  constructor(kind: AircraftClass, eye: THREE.Vector3) {
    this.kind = kind;
    this.root.name = 'Cockpit';
    this.engines = kind === 'wide' ? 4 : 2;
    this.eyeX = eye.x;
    const fighter = kind === 'fighter';
    this.canvas = document.createElement('canvas');
    this.canvas.width = fighter ? 640 : 1280;
    this.canvas.height = fighter ? 256 : 288;
    const ctx = this.canvas.getContext('2d');
    if (!ctx) throw new Error('2D canvas not available');
    this.ctx = ctx;
    this.tex = new THREE.CanvasTexture(this.canvas);
    this.tex.colorSpace = THREE.SRGBColorSpace;
    this.tex.anisotropy = 4;
    CUR = this.root;
    if (fighter) {
      this.px0 = -0.36;
      this.px1 = 0.36;
      this.buildFighter(eye);
    } else {
      this.px0 = -0.98;
      this.px1 = 0.98;
      this.buildAirliner(eye);
    }
    this.root.traverse((o) => {
      if ((o as THREE.Mesh).isMesh) {
        o.castShadow = false;
        o.receiveShadow = false;
        o.renderOrder = 2;
      }
    });
    this.root.visible = false;
  }

  /** Meshes that react to the pointer. */
  get interactive(): Control[] {
    return this.controls;
  }

  private add(mesh: THREE.Object3D, action: CockpitAction, label: string): void {
    mesh.userData.cockpit = action;
    mesh.traverse((o) => {
      o.userData.cockpit = action;
    });
    this.controls.push({ mesh, action, label });
  }

  // ------------------------------------------------------------------ airliner
  private buildAirliner(e: THREE.Vector3): void {
    const g = this.root;
    const wide = this.kind === 'wide';
    const zPanel = e.z - 0.86;
    const yTop = e.y - 0.12;
    const halfW = 1.0;
    // panel face (canvas), tilted back a little
    const face = new THREE.Mesh(new THREE.PlaneGeometry(this.px1 - this.px0, 0.46), new THREE.MeshBasicMaterial({ map: this.tex, fog: false, toneMapped: false }));
    face.position.set(0, yTop - 0.27, zPanel);
    face.rotation.x = -12 * DEG;
    g.add(face);
    box(halfW * 2 + 0.05, 0.5, 0.05, PANEL, 0, yTop - 0.27, zPanel - 0.06).rotation.x = -12 * DEG;
    // glareshield with the autopilot panel strip
    const gs = box(halfW * 2 + 0.1, 0.07, 0.42, DARK, 0, yTop, zPanel + 0.1);
    gs.rotation.x = 4 * DEG;
    box(0.7, 0.05, 0.06, PANEL, 0, yTop - 0.03, zPanel + 0.32);
    // lower panel / knee area and floor
    box(halfW * 2 + 0.05, 0.5, 0.3, PANEL, 0, yTop - 0.78, zPanel + 0.02);
    box(2.4, 0.04, 2.0, BLACK, 0, e.y - 1.15, e.z - 0.2);
    // pedestal between the seats
    const pedTop = e.y - 0.6;
    box(0.36, 0.5, 0.86, PANEL, 0, pedTop - 0.25, e.z - 0.38);
    box(0.36, 0.02, 0.86, DARK, 0, pedTop + 0.005, e.z - 0.38);
    // side walls with window sills
    for (const s of [-1, 1]) {
      box(0.06, 0.7, 2.2, BEIGE, s * 1.12, e.y - 0.55, e.z - 0.1);
      box(0.18, 0.05, 2.1, PANEL, s * 1.04, e.y - 0.18, e.z - 0.05);
    }
    // roof and overhead panel
    box(2.3, 0.04, 1.4, BEIGE, 0, e.y + 0.42, e.z + 0.1);
    const ovh = box(1.0, 0.04, 0.9, PANEL, 0, e.y + 0.38, e.z - 0.05);
    ovh.rotation.x = -8 * DEG;
    // window frames: centre post, side posts, top bar and the side window frames
    const top = e.y + 0.4;
    const P = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
    bar(P(0, yTop + 0.03, zPanel + 0.05), P(0, top, e.z - 0.55), 0.05, 0.05, FRAME, g);
    for (const s of [-1, 1]) {
      bar(P(s * 1.0, yTop + 0.03, zPanel + 0.12), P(s * 0.94, top, e.z - 0.5), 0.05, 0.05, FRAME, g);
      bar(P(s * 1.1, e.y - 0.15, e.z - 0.15), P(s * 1.02, top, e.z - 0.2), 0.05, 0.05, FRAME, g);
      bar(P(s * 1.1, e.y - 0.15, e.z + 0.55), P(s * 1.04, top, e.z + 0.45), 0.06, 0.06, FRAME, g);
    }
    bar(P(-1.0, top, e.z - 0.52), P(1.0, top, e.z - 0.52), 0.06, 0.08, FRAME, g);

    // yoke (747) or side stick (A320)
    if (wide) {
      const col = box(0.06, 0.5, 0.06, BLACK, e.x, e.y - 0.82, e.z - 0.52);
      col.rotation.x = 10 * DEG;
      const yoke = box(0.36, 0.05, 0.05, BLACK, e.x, e.y - 0.56, e.z - 0.48);
      for (const s of [-1, 1]) box(0.05, 0.14, 0.05, BLACK, e.x + s * 0.17, e.y - 0.5, e.z - 0.48);
      yoke.rotation.x = 10 * DEG;
    } else {
      box(0.14, 0.04, 0.2, PANEL, e.x - 0.48, e.y - 0.48, e.z - 0.25);
      const st = box(0.035, 0.16, 0.035, BLACK, e.x - 0.48, e.y - 0.38, e.z - 0.27);
      st.rotation.x = -12 * DEG;
    }

    // throttle levers on the pedestal
    const n = this.engines;
    for (let i = 0; i < n; i += 1) {
      const piv = new THREE.Group();
      const x = (i - (n - 1) / 2) * (wide ? 0.05 : 0.08) - 0.04;
      piv.position.set(x, pedTop, e.z - 0.72);
      const arm = new THREE.Mesh(new THREE.BoxGeometry(0.02, 0.13, 0.025), DARK);
      arm.position.y = 0.065;
      piv.add(arm);
      const grip = new THREE.Mesh(new THREE.BoxGeometry(wide ? 0.045 : 0.07, 0.03, 0.045), KNOB);
      grip.position.y = 0.14;
      piv.add(grip);
      g.add(piv);
      this.throttles.push(piv);
      this.add(piv, 'throttle', 'THRUST LEVERS · DRAG');
    }
    // flap lever right of the throttles
    {
      const piv = new THREE.Group();
      piv.position.set(0.13, pedTop, e.z - 0.72);
      const arm = new THREE.Mesh(new THREE.BoxGeometry(0.018, 0.14, 0.02), DARK);
      arm.position.y = 0.07;
      piv.add(arm);
      const knob = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.03, 0.035), KNOB);
      knob.position.y = 0.15;
      piv.add(knob);
      g.add(piv);
      this.flapLever = piv;
      const up = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.012, 0.12), DARK);
      up.position.set(0.13, pedTop + 0.006, e.z - 0.79);
      g.add(up);
      const dn = up.clone();
      dn.position.z = e.z - 0.65;
      g.add(dn);
      this.add(up, 'flapsUp', 'FLAPS · RETRACT');
      this.add(dn, 'flapsDown', 'FLAPS · EXTEND');
      this.add(piv, 'flapsDown', 'FLAPS · EXTEND');
    }
    // engine master switches and parking brake, aft on the pedestal
    for (let i = 0; i < Math.min(n, 4); i += 1) {
      const sw = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.025, 0.045), BLACK);
      // on the lower centre panel, where they are in view
      sw.position.set((i - (n - 1) / 2) * 0.05 - 0.05, yTop - 0.46, zPanel + 0.05);
      g.add(sw);
      this.engineSwitches.push(sw);
      this.add(sw, 'engine', 'ENGINE MASTER');
    }
    {
      const k = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 0.03, 16), RED);
      k.rotation.x = 90 * DEG;
      k.position.set(0.16, yTop - 0.46, zPanel + 0.05);
      g.add(k);
      this.brakeKnob = k;
      this.add(k, 'parkBrake', 'PARKING BRAKE');
    }
    // gear lever on the centre panel, right of the engine screen
    {
      const piv = new THREE.Group();
      piv.position.set(0.24, yTop - 0.3, zPanel + 0.04);
      piv.rotation.x = -12 * DEG;
      const stem = new THREE.Mesh(new THREE.BoxGeometry(0.015, 0.11, 0.015), KNOB);
      stem.position.set(0, 0, 0.06);
      stem.rotation.x = 90 * DEG;
      piv.add(stem);
      const wheel = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 0.03, 16), KNOB);
      wheel.rotation.z = 90 * DEG;
      wheel.position.set(0, 0, 0.115);
      piv.add(wheel);
      g.add(piv);
      this.gearLever = piv;
      this.add(piv, 'gear', 'LANDING GEAR');
    }
  }

  // ------------------------------------------------------------------ fighter
  private buildFighter(e: THREE.Vector3): void {
    const g = this.root;
    const zPanel = e.z - 0.62;
    const yTop = e.y - 0.2;
    const face = new THREE.Mesh(new THREE.PlaneGeometry(this.px1 - this.px0, 0.29), new THREE.MeshBasicMaterial({ map: this.tex, fog: false, toneMapped: false }));
    face.position.set(0, yTop - 0.17, zPanel);
    face.rotation.x = -15 * DEG;
    g.add(face);
    box(0.78, 0.34, 0.04, PANEL, 0, yTop - 0.17, zPanel - 0.05).rotation.x = -15 * DEG;
    // glareshield and HUD combiner
    box(0.5, 0.06, 0.22, DARK, 0, yTop + 0.02, zPanel + 0.06);
    const glass = new THREE.Mesh(new THREE.PlaneGeometry(0.2, 0.16), new THREE.MeshBasicMaterial({ color: 0x9fe8b0, transparent: true, opacity: 0.12, depthWrite: false, fog: false }));
    glass.position.set(0, yTop + 0.13, zPanel + 0.07);
    glass.rotation.x = -20 * DEG;
    g.add(glass);
    for (const s of [-1, 1]) bar(new THREE.Vector3(s * 0.1, yTop + 0.05, zPanel + 0.08), new THREE.Vector3(s * 0.1, yTop + 0.21, zPanel + 0.03), 0.012, 0.012, DARK, g);
    // side consoles and tub
    for (const s of [-1, 1]) {
      box(0.2, 0.04, 0.9, PANEL, s * 0.34, e.y - 0.42, e.z - 0.05);
      box(0.05, 0.5, 1.2, DARK, s * 0.46, e.y - 0.62, e.z - 0.05);
    }
    box(0.8, 0.45, 0.1, PANEL, 0, e.y - 0.75, zPanel + 0.05);
    // centre stick
    const st = box(0.03, 0.4, 0.03, BLACK, 0, e.y - 0.62, e.z - 0.3);
    st.rotation.x = -8 * DEG;
    // throttle on the left console (two grips)
    for (let i = 0; i < 2; i += 1) {
      const piv = new THREE.Group();
      piv.position.set(-0.34 + i * 0.045, e.y - 0.4, e.z - 0.12);
      const arm = new THREE.Mesh(new THREE.BoxGeometry(0.02, 0.12, 0.03), DARK);
      arm.position.y = 0.06;
      piv.add(arm);
      const grip = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.05, 0.07), BLACK);
      grip.position.y = 0.13;
      piv.add(grip);
      g.add(piv);
      this.throttles.push(piv);
      this.add(piv, 'throttle', 'THROTTLES · DRAG');
    }
    // gear handle left of the panel
    {
      const piv = new THREE.Group();
      piv.position.set(-0.33, yTop - 0.14, zPanel + 0.02);
      const stem = new THREE.Mesh(new THREE.BoxGeometry(0.012, 0.012, 0.08), KNOB);
      stem.position.z = 0.04;
      piv.add(stem);
      const wheel = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 0.02, 12), KNOB);
      wheel.rotation.x = 90 * DEG;
      wheel.position.z = 0.085;
      piv.add(wheel);
      g.add(piv);
      this.gearLever = piv;
      this.add(piv, 'gear', 'LANDING GEAR');
    }
    // flap switch, engine switches and brake on the left console
    {
      const up = new THREE.Mesh(new THREE.BoxGeometry(0.035, 0.02, 0.03), DARK);
      up.position.set(-0.27, e.y - 0.39, e.z - 0.32);
      g.add(up);
      const dn = up.clone();
      dn.position.z = e.z - 0.26;
      g.add(dn);
      const lever = new THREE.Mesh(new THREE.BoxGeometry(0.015, 0.05, 0.015), KNOB);
      lever.position.set(-0.27, e.y - 0.36, e.z - 0.29);
      g.add(lever);
      this.flapLever = lever;
      this.add(up, 'flapsUp', 'FLAPS · RETRACT');
      this.add(dn, 'flapsDown', 'FLAPS · EXTEND');
    }
    for (let i = 0; i < 2; i += 1) {
      const sw = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.02, 0.04), BLACK);
      sw.position.set(0.28 + i * 0.05, e.y - 0.39, e.z - 0.22);
      g.add(sw);
      this.engineSwitches.push(sw);
      this.add(sw, 'engine', 'ENGINE START');
    }
    const k = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, 0.025, 12), RED);
    k.position.set(0.3, e.y - 0.39, e.z - 0.1);
    g.add(k);
    this.brakeKnob = k;
    this.add(k, 'parkBrake', 'PARKING BRAKE');
  }

  // ------------------------------------------------------------------ per frame
  setHover(obj: THREE.Object3D | null): void {
    if (obj === this.hover) return;
    const tint = (o: THREE.Object3D | null, on: boolean) => {
      o?.traverse((m) => {
        const mesh = m as THREE.Mesh;
        if (!mesh.isMesh) return;
        if (on) {
          mesh.userData.baseMat = mesh.userData.baseMat ?? mesh.material;
          const base = mesh.userData.baseMat as THREE.MeshLambertMaterial;
          const hl = base.clone();
          hl.emissive = new THREE.Color(0x2a6f8a);
          mesh.material = hl;
        } else if (mesh.userData.baseMat) {
          (mesh.material as THREE.Material).dispose();
          mesh.material = mesh.userData.baseMat as THREE.Material;
        }
      });
    };
    tint(this.hover, false);
    this.hover = obj;
    tint(obj, true);
  }

  update(dt: number, s: CockpitState, visible: boolean): void {
    this.root.visible = visible;
    if (!visible) return;
    // levers follow the systems
    const fighter = this.kind === 'fighter';
    for (const t of this.throttles) t.rotation.x = -(fighter ? 10 : 20) * DEG + -s.throttle * (fighter ? 40 : 45) * DEG;
    if (this.gearLever) {
      this.gearLever.rotation.x = (fighter ? 0 : -12 * DEG) + (s.gearDown ? -25 : 25) * DEG;
    }
    if (this.flapLever) {
      if (fighter) this.flapLever.rotation.x = s.flapsTarget > 0 ? 30 * DEG : -30 * DEG;
      else this.flapLever.rotation.x = (s.flapsTarget / 30) * 40 * DEG - 20 * DEG;
    }
    for (const sw of this.engineSwitches) sw.rotation.x = s.engine === 'off' || s.engine === 'stopping' ? 25 * DEG : -25 * DEG;
    if (this.brakeKnob) this.brakeKnob.rotation.y = s.parkBrake ? 90 * DEG : 0;

    this.timer -= dt;
    if (this.timer > 0) return;
    this.timer = 1 / 15;
    if (fighter) this.drawFighter(s);
    else this.drawAirliner(s);
    this.tex.needsUpdate = true;
  }

  // ------------------------------------------------------------------ screens
  /** canvas x of a panel-local x */
  private cx(x: number): number {
    return ((x - this.px0) / (this.px1 - this.px0)) * this.canvas.width;
  }

  private drawAirliner(s: CockpitState): void {
    const c = this.ctx;
    const W = this.canvas.width;
    const H = this.canvas.height;
    c.fillStyle = '#3a3f45';
    c.fillRect(0, 0, W, H);
    const scr = 150;
    const y0 = 40;
    const screen = (x: number) => {
      const X = this.cx(x) - scr / 2;
      c.fillStyle = '#16181b';
      c.fillRect(X - 6, y0 - 6, scr + 12, scr + 12);
      c.fillStyle = '#05070a';
      c.fillRect(X, y0, scr, scr);
      return X;
    };
    const cap = this.eyeX;
    const fo = -this.eyeX;
    this.pfd(screen(cap - 0.26), y0, scr, s);
    this.nd(screen(cap), y0, scr, s);
    this.engineScreen(screen(0), y0, scr, s);
    this.nd(screen(fo), y0, scr, s);
    this.pfd(screen(fo + 0.26), y0, scr, s);
    // gear indication (three lights) under the gear lever
    const gx = this.cx(0.24);
    c.fillStyle = '#16181b';
    c.fillRect(gx - 40, y0 + 8, 80, 34);
    const gearCol = s.gearPos > 0.99 ? '#22c55e' : s.gearPos < 0.01 ? '#2a2d31' : '#ef4444';
    for (const [dx, dy] of [[0, 0], [-18, 14], [18, 14]]) {
      c.fillStyle = gearCol;
      c.fillRect(gx + dx - 8, y0 + 12 + dy, 16, 9);
    }
    c.fillStyle = '#c9ccd0';
    c.font = '600 12px system-ui, sans-serif';
    c.textAlign = 'center';
    c.fillText('LDG GEAR', gx, y0 + 60);
    c.fillText(s.gearDown ? 'DOWN' : 'UP', gx, y0 + 140);
    // autopilot strip text on top
    c.fillStyle = '#16181b';
    c.fillRect(this.cx(-0.35), 6, this.cx(0.35) - this.cx(-0.35), 24);
    c.fillStyle = '#f59e0b';
    c.font = '600 15px ui-monospace, Menlo, Consolas, monospace';
    c.textAlign = 'center';
    c.fillText(`SPD ${Math.round(s.ias)}   HDG ${String(Math.round(wrap360(s.hdg)) % 360).padStart(3, '0')}   ALT ${Math.round(s.alt / 100) * 100}   V/S ${Math.round(s.vsi / 100) * 100}`, W / 2, 23);
    // lower: clock, brake pressure, labels
    c.fillStyle = '#c9ccd0';
    c.font = '600 12px system-ui, sans-serif';
    c.fillText(`FLAPS ${Math.round(s.flaps)}`, this.cx(0.24), y0 + scr + 30);
    c.fillText('ENG MASTER', this.cx(-0.05), H - 8);
    c.fillStyle = s.parkBrake ? '#ef4444' : '#c9ccd0';
    c.fillText(s.parkBrake ? 'PARK BRK ON' : 'PARK BRK', this.cx(0.16), H - 8);
    if (s.stall) {
      c.fillStyle = '#ef4444';
      c.font = '700 16px system-ui, sans-serif';
      c.fillText('STALL', this.cx(cap - 0.26), y0 + scr + 30);
    }
  }

  private pfd(x: number, y: number, n: number, s: CockpitState): void {
    const c = this.ctx;
    c.save();
    c.beginPath();
    c.rect(x, y, n, n);
    c.clip();
    // attitude
    const ax = x + n * 0.5;
    const ay = y + n * 0.45;
    c.save();
    c.translate(ax, ay);
    c.rotate(-s.roll * DEG);
    const off = s.pitch * 2.2;
    c.fillStyle = '#2f73c9';
    c.fillRect(-n, -n * 2 + off, n * 2, n * 2);
    c.fillStyle = '#8a5a2b';
    c.fillRect(-n, off, n * 2, n * 2);
    c.strokeStyle = '#fff';
    c.lineWidth = 1.5;
    c.beginPath();
    c.moveTo(-n, off);
    c.lineTo(n, off);
    for (let p = -20; p <= 20; p += 10) {
      if (p === 0) continue;
      c.moveTo(-12, off - p * 2.2);
      c.lineTo(12, off - p * 2.2);
    }
    c.stroke();
    c.restore();
    // aircraft symbol
    c.strokeStyle = '#facc15';
    c.lineWidth = 3;
    c.beginPath();
    c.moveTo(ax - 26, ay);
    c.lineTo(ax - 10, ay);
    c.moveTo(ax + 10, ay);
    c.lineTo(ax + 26, ay);
    c.stroke();
    c.fillStyle = '#facc15';
    c.fillRect(ax - 2, ay - 2, 4, 4);
    // speed and altitude boxes
    c.fillStyle = 'rgba(40,44,50,0.85)';
    c.fillRect(x, y + 10, 34, n - 34);
    c.fillRect(x + n - 40, y + 10, 40, n - 34);
    c.fillStyle = '#fff';
    c.font = '600 13px ui-monospace, Menlo, Consolas, monospace';
    c.textAlign = 'center';
    c.fillText(String(Math.round(s.ias)), x + 17, ay + 5);
    c.font = '600 11px ui-monospace, Menlo, Consolas, monospace';
    c.fillText(String(Math.round(s.alt / 10) * 10), x + n - 20, ay + 5);
    c.fillStyle = s.vsi >= 0 ? '#22c55e' : '#f59e0b';
    c.fillText(`${s.vsi >= 0 ? '+' : ''}${Math.round(s.vsi / 100) * 100}`, x + n - 20, ay + 22);
    // heading strip
    c.fillStyle = '#1a1d21';
    c.fillRect(x, y + n - 22, n, 22);
    c.fillStyle = '#fff';
    c.font = '600 12px ui-monospace, Menlo, Consolas, monospace';
    c.fillText(String(Math.round(wrap360(s.hdg)) % 360).padStart(3, '0'), x + n / 2, y + n - 7);
    c.restore();
  }

  private nd(x: number, y: number, n: number, s: CockpitState): void {
    const c = this.ctx;
    const cx = x + n / 2;
    const cy = y + n * 0.62;
    const R = n * 0.45;
    c.save();
    c.beginPath();
    c.rect(x, y, n, n);
    c.clip();
    c.strokeStyle = '#fff';
    c.lineWidth = 1.2;
    c.beginPath();
    c.arc(cx, cy, R, Math.PI * 1.1, Math.PI * 1.9);
    c.stroke();
    c.font = '600 10px ui-monospace, Menlo, Consolas, monospace';
    c.textAlign = 'center';
    c.fillStyle = '#fff';
    for (let d = 0; d < 360; d += 10) {
      const a = (d - s.hdg) * DEG;
      if (Math.abs(((((d - s.hdg) % 360) + 540) % 360) - 180) > 60) continue;
      const sx = cx + Math.sin(a) * R;
      const sy = cy - Math.cos(a) * R;
      c.beginPath();
      c.moveTo(sx, sy);
      c.lineTo(cx + Math.sin(a) * (R - (d % 30 === 0 ? 8 : 4)), cy - Math.cos(a) * (R - (d % 30 === 0 ? 8 : 4)));
      c.stroke();
      if (d % 30 === 0) c.fillText(String(d / 10), cx + Math.sin(a) * (R + 9), cy - Math.cos(a) * (R + 9) + 3);
    }
    // nav target
    const a = (s.navBrg - s.hdg) * DEG;
    const r = clamp(s.navDst / 20, 0.08, 1) * R;
    c.fillStyle = '#d946ef';
    c.beginPath();
    c.arc(cx + Math.sin(a) * r, cy - Math.cos(a) * r, 4, 0, Math.PI * 2);
    c.fill();
    c.strokeStyle = '#d946ef';
    c.beginPath();
    c.moveTo(cx, cy);
    c.lineTo(cx + Math.sin(a) * r, cy - Math.cos(a) * r);
    c.stroke();
    // own aircraft
    c.strokeStyle = '#facc15';
    c.lineWidth = 2;
    c.beginPath();
    c.moveTo(cx, cy - 8);
    c.lineTo(cx, cy + 8);
    c.moveTo(cx - 7, cy);
    c.lineTo(cx + 7, cy);
    c.stroke();
    c.fillStyle = '#22c55e';
    c.textAlign = 'left';
    c.font = '600 11px ui-monospace, Menlo, Consolas, monospace';
    c.fillText(s.navId, x + 6, y + 14);
    c.fillStyle = '#fff';
    c.fillText(`${s.navDst.toFixed(1)} NM`, x + 6, y + 28);
    c.restore();
  }

  private engineScreen(x: number, y: number, n: number, s: CockpitState): void {
    const c = this.ctx;
    const k = this.engines;
    const w = n / k;
    for (let i = 0; i < k; i += 1) {
      const cx = x + w * (i + 0.5);
      const cy = y + 44;
      const r = Math.min(w * 0.4, 26);
      const v = clamp(s.spool, 0, 1);
      c.strokeStyle = '#6b7280';
      c.lineWidth = 4;
      c.beginPath();
      c.arc(cx, cy, r, Math.PI * 0.8, Math.PI * 2.2);
      c.stroke();
      c.strokeStyle = s.engine === 'running' ? '#22c55e' : s.engine === 'off' ? '#6b7280' : '#f59e0b';
      c.beginPath();
      c.arc(cx, cy, r, Math.PI * 0.8, Math.PI * (0.8 + 1.4 * v));
      c.stroke();
      c.fillStyle = '#fff';
      c.font = '600 11px ui-monospace, Menlo, Consolas, monospace';
      c.textAlign = 'center';
      c.fillText((v * 100).toFixed(0), cx, cy + 5);
    }
    c.fillStyle = '#9ca3af';
    c.font = '600 10px system-ui, sans-serif';
    c.textAlign = 'center';
    c.fillText('N1 %', x + n / 2, y + 86);
    c.fillStyle = s.engine === 'running' ? '#22c55e' : s.engine === 'off' ? '#ef4444' : '#f59e0b';
    c.font = '600 12px system-ui, sans-serif';
    c.fillText(s.engine === 'running' ? 'ENG RUN' : s.engine === 'starting' ? 'ENG START' : s.engine === 'stopping' ? 'ENG STOP' : 'ENG OFF', x + n / 2, y + 108);
    c.fillStyle = '#fff';
    c.fillText(`THR ${Math.round(s.throttle * 100)}%  FLP ${Math.round(s.flaps)}`, x + n / 2, y + 130);
  }

  private drawFighter(s: CockpitState): void {
    const c = this.ctx;
    const W = this.canvas.width;
    const H = this.canvas.height;
    c.fillStyle = '#2e3236';
    c.fillRect(0, 0, W, H);
    // two MFDs
    const m = 150;
    for (const [i, X] of [[0, 20], [1, W - m - 20]] as const) {
      c.fillStyle = '#121417';
      c.fillRect(X - 8, 40 - 8, m + 16, m + 16);
      c.fillStyle = '#05080a';
      c.fillRect(X, 40, m, m);
      if (i === 0) this.pfd(X, 40, m, s);
      else this.nd(X, 40, m, s);
    }
    // round gauges in the middle: speed, altitude, engine
    const gauge = (gx: number, gy: number, r: number, frac: number, label: string, val: string) => {
      c.fillStyle = '#0b0d10';
      c.beginPath();
      c.arc(gx, gy, r, 0, Math.PI * 2);
      c.fill();
      c.strokeStyle = '#9ca3af';
      c.lineWidth = 2;
      c.stroke();
      const a = Math.PI * 0.75 + clamp(frac, 0, 1) * Math.PI * 1.5;
      c.strokeStyle = '#fff';
      c.lineWidth = 3;
      c.beginPath();
      c.moveTo(gx, gy);
      c.lineTo(gx + Math.cos(a) * r * 0.8, gy + Math.sin(a) * r * 0.8);
      c.stroke();
      c.fillStyle = '#9ca3af';
      c.font = '600 10px system-ui, sans-serif';
      c.textAlign = 'center';
      c.fillText(label, gx, gy + r * 0.45);
      c.fillStyle = '#fff';
      c.font = '600 11px ui-monospace, Menlo, Consolas, monospace';
      c.fillText(val, gx, gy - r * 0.35);
    };
    gauge(W / 2 - 52, 80, 40, s.ias / 800, 'KT', String(Math.round(s.ias)));
    gauge(W / 2 + 52, 80, 40, (s.alt % 10000) / 10000, 'ALT', String(Math.round(s.alt / 10) * 10));
    gauge(W / 2 - 52, 180, 34, s.spool, 'RPM %', String(Math.round(s.spool * 100)));
    gauge(W / 2 + 52, 180, 34, (s.g + 3) / 12, 'G', s.g.toFixed(1));
    // gear lights
    const col = s.gearPos > 0.99 ? '#22c55e' : s.gearPos < 0.01 ? '#2a2d31' : '#ef4444';
    for (let i = 0; i < 3; i += 1) {
      c.fillStyle = col;
      c.fillRect(W / 2 - 24 + i * 18, 228, 12, 10);
    }
    c.fillStyle = '#c9ccd0';
    c.font = '600 10px system-ui, sans-serif';
    c.textAlign = 'center';
    c.fillText(`FLAPS ${Math.round(s.flaps)} · ${s.parkBrake ? 'PARK BRK' : s.engine.toUpperCase()}`, W / 2, 252);
  }

  dispose(): void {
    this.root.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) m.geometry.dispose();
    });
    this.tex.dispose();
    this.root.removeFromParent();
  }
}
