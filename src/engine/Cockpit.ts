import * as THREE from 'three';
import type { AircraftClass } from './AircraftConfig';
import { DEG, clamp, wrap360 } from './math';

/**
 * First-person cockpit, built in code around the pilot's eye and textured with painted
 * canvases so it reads like a real flight deck:
 *
 *  airliner (A320, 747): curved glareshield with the autopilot panel, windshield frame with
 *    real window openings, main panel with bezels, screws and labels, live PFD / ND /
 *    engine displays and round standby gauges, overhead panel, pedestal with MCDUs and
 *    radios, thrust levers in a detent gate, flap lever, gear lever, engine masters,
 *    parking brake, yoke (747) or side stick (A320), side walls and windows, F/O seat
 *  fighter (F-15E): panel with MFDs, OSB buttons and gauges, HUD frame, side consoles
 *
 * Everything hangs off the aircraft model root and is only visible in the cockpit camera.
 * Static panels are painted once; each display has its own small canvas, redrawn about
 * ten times a second. Levers and switches are separate meshes that can be clicked.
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
  spool: number; // 0..1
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

type Draw = (c: CanvasRenderingContext2D, w: number, h: number, s: CockpitState) => void;

interface Screen {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  tex: THREE.CanvasTexture;
  draw: Draw;
}

const MONO = 'ui-monospace, Menlo, Consolas, monospace';
const SANS = 'system-ui, "Segoe UI", Roboto, sans-serif';

/** Render layer of all cockpit interiors (see Game.render). */
export const COCKPIT_LAYER = 1;

// ------------------------------------------------------------------ painting helpers
function canvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const x = c.getContext('2d');
  if (!x) throw new Error('2D canvas not available');
  return [c, x];
}

function texOf(c: HTMLCanvasElement, repeat = false): THREE.CanvasTexture {
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}

/** Fine speckle and a soft vertical light falloff: painted metal / plastic. */
function grain(c: CanvasRenderingContext2D, w: number, h: number, base: string, amount = 0.05, light = 0.12): void {
  c.fillStyle = base;
  c.fillRect(0, 0, w, h);
  const g = c.createLinearGradient(0, 0, 0, h);
  g.addColorStop(0, `rgba(255,255,255,${light})`);
  g.addColorStop(1, `rgba(0,0,0,${light})`);
  c.fillStyle = g;
  c.fillRect(0, 0, w, h);
  const n = Math.floor((w * h) / 30);
  for (let i = 0; i < n; i += 1) {
    c.fillStyle = Math.random() < 0.5 ? `rgba(0,0,0,${amount})` : `rgba(255,255,255,${amount * 0.8})`;
    c.fillRect(Math.random() * w, Math.random() * h, 1.5, 1.5);
  }
}

function screw(c: CanvasRenderingContext2D, x: number, y: number, r = 4): void {
  const g = c.createRadialGradient(x - r * 0.3, y - r * 0.3, r * 0.1, x, y, r);
  g.addColorStop(0, '#d7dade');
  g.addColorStop(1, '#5c6066');
  c.fillStyle = g;
  c.beginPath();
  c.arc(x, y, r, 0, Math.PI * 2);
  c.fill();
  c.strokeStyle = 'rgba(0,0,0,0.6)';
  c.lineWidth = 1;
  c.beginPath();
  c.moveTo(x - r * 0.7, y);
  c.lineTo(x + r * 0.7, y);
  c.stroke();
}

/** Raised sub-panel: light top/left edge, dark bottom/right edge, screws in the corners. */
function subPanel(c: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, fill: string): void {
  c.fillStyle = 'rgba(0,0,0,0.35)';
  c.fillRect(x + 3, y + 4, w, h);
  c.fillStyle = fill;
  c.fillRect(x, y, w, h);
  c.strokeStyle = 'rgba(255,255,255,0.22)';
  c.lineWidth = 2;
  c.beginPath();
  c.moveTo(x, y + h);
  c.lineTo(x, y);
  c.lineTo(x + w, y);
  c.stroke();
  c.strokeStyle = 'rgba(0,0,0,0.45)';
  c.beginPath();
  c.moveTo(x + w, y);
  c.lineTo(x + w, y + h);
  c.lineTo(x, y + h);
  c.stroke();
  for (const [sx, sy] of [[x + 9, y + 9], [x + w - 9, y + 9], [x + 9, y + h - 9], [x + w - 9, y + h - 9]]) screw(c, sx, sy, 3.5);
}

function label(c: CanvasRenderingContext2D, t: string, x: number, y: number, size = 11, color = '#e9ecef', align: CanvasTextAlign = 'center'): void {
  c.fillStyle = color;
  c.font = `600 ${size}px ${SANS}`;
  c.textAlign = align;
  c.textBaseline = 'middle';
  c.fillText(t, x, y);
}

function roundRect(c: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  c.beginPath();
  c.moveTo(x + r, y);
  c.arcTo(x + w, y, x + w, y + h, r);
  c.arcTo(x + w, y + h, x, y + h, r);
  c.arcTo(x, y + h, x, y, r);
  c.arcTo(x, y, x + w, y, r);
  c.closePath();
}

/** Rounded push button with a label (backlit text). */
function key(c: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, t: string, lit = false): void {
  const g = c.createLinearGradient(0, y, 0, y + h);
  g.addColorStop(0, '#4a4f56');
  g.addColorStop(1, '#2b2f34');
  c.fillStyle = 'rgba(0,0,0,0.5)';
  roundRect(c, x + 1, y + 2, w, h, 3);
  c.fill();
  c.fillStyle = g;
  roundRect(c, x, y, w, h, 3);
  c.fill();
  label(c, t, x + w / 2, y + h / 2, Math.min(10, h * 0.5), lit ? '#7ee787' : '#e9ecef');
}

/** Round instrument with chrome bezel and black face (static parts). */
function gaugeFace(c: CanvasRenderingContext2D, x: number, y: number, r: number): void {
  const b = c.createLinearGradient(x - r, y - r, x + r, y + r);
  b.addColorStop(0, '#9aa0a6');
  b.addColorStop(0.5, '#3a3e43');
  b.addColorStop(1, '#16181b');
  c.fillStyle = 'rgba(0,0,0,0.5)';
  c.beginPath();
  c.arc(x + 2, y + 3, r * 1.18, 0, Math.PI * 2);
  c.fill();
  c.fillStyle = b;
  c.beginPath();
  c.arc(x, y, r * 1.18, 0, Math.PI * 2);
  c.fill();
  c.fillStyle = '#0b0c0e';
  c.beginPath();
  c.arc(x, y, r, 0, Math.PI * 2);
  c.fill();
}

function glassGlare(c: CanvasRenderingContext2D, x: number, y: number, w: number, h: number): void {
  const g = c.createLinearGradient(x, y, x + w * 0.6, y + h);
  g.addColorStop(0, 'rgba(255,255,255,0.10)');
  g.addColorStop(0.45, 'rgba(255,255,255,0.02)');
  g.addColorStop(0.5, 'rgba(255,255,255,0)');
  c.fillStyle = g;
  c.fillRect(x, y, w, h);
}

// ------------------------------------------------------------------ displays
const drawPFD: Draw = (c, w, h, s) => {
  c.fillStyle = '#000';
  c.fillRect(0, 0, w, h);
  const ax = w * 0.46;
  const ay = h * 0.5;
  const ppd = h / 60;
  c.save();
  c.beginPath();
  c.rect(w * 0.18, h * 0.14, w * 0.56, h * 0.7);
  c.clip();
  c.translate(ax, ay);
  c.rotate(-s.roll * DEG);
  const off = s.pitch * ppd;
  const sky = c.createLinearGradient(0, -h + off, 0, off);
  sky.addColorStop(0, '#1d5fbf');
  sky.addColorStop(1, '#3d8ae0');
  c.fillStyle = sky;
  c.fillRect(-w, -h * 2 + off, w * 2, h * 2);
  const gnd = c.createLinearGradient(0, off, 0, off + h);
  gnd.addColorStop(0, '#8a5522');
  gnd.addColorStop(1, '#5a3512');
  c.fillStyle = gnd;
  c.fillRect(-w, off, w * 2, h * 2);
  c.strokeStyle = '#fff';
  c.fillStyle = '#fff';
  c.lineWidth = 2;
  c.beginPath();
  c.moveTo(-w, off);
  c.lineTo(w, off);
  c.stroke();
  c.lineWidth = 1.5;
  c.font = `600 ${Math.round(h * 0.04)}px ${MONO}`;
  c.textBaseline = 'middle';
  for (let p = -30; p <= 30; p += 2.5) {
    if (p === 0) continue;
    const yy = off - p * ppd;
    const wl = p % 10 === 0 ? w * 0.12 : p % 5 === 0 ? w * 0.06 : w * 0.03;
    c.beginPath();
    c.moveTo(-wl, yy);
    c.lineTo(wl, yy);
    c.stroke();
    if (p % 10 === 0) {
      c.textAlign = 'right';
      c.fillText(String(Math.abs(p)), -wl - 4, yy);
      c.textAlign = 'left';
      c.fillText(String(Math.abs(p)), wl + 4, yy);
    }
  }
  c.restore();
  c.strokeStyle = '#fff';
  c.lineWidth = 1.5;
  c.beginPath();
  c.arc(ax, ay, h * 0.3, (-90 - 45) * DEG, (-90 + 45) * DEG);
  c.stroke();
  c.fillStyle = '#facc15';
  c.save();
  c.translate(ax, ay);
  c.rotate(-s.roll * DEG);
  c.beginPath();
  c.moveTo(0, -h * 0.3 + 2);
  c.lineTo(-6, -h * 0.3 + 12);
  c.lineTo(6, -h * 0.3 + 12);
  c.closePath();
  c.fill();
  c.restore();
  c.strokeStyle = '#facc15';
  c.lineWidth = 3;
  for (const sgn of [-1, 1]) {
    c.beginPath();
    c.moveTo(ax + sgn * w * 0.2, ay);
    c.lineTo(ax + sgn * w * 0.08, ay);
    c.lineTo(ax + sgn * w * 0.08, ay + 8);
    c.stroke();
  }
  c.fillStyle = '#facc15';
  c.fillRect(ax - 4, ay - 4, 8, 8);
  const tape = (x0: number, value: number, step: number, px: number, fmt: (v: number) => string, right: boolean) => {
    const tw = w * 0.15;
    c.fillStyle = '#5a5f66';
    c.fillRect(x0, h * 0.12, tw, h * 0.74);
    c.save();
    c.beginPath();
    c.rect(x0, h * 0.12, tw, h * 0.74);
    c.clip();
    c.strokeStyle = '#fff';
    c.fillStyle = '#fff';
    c.font = `600 ${Math.round(h * 0.045)}px ${MONO}`;
    c.textBaseline = 'middle';
    c.textAlign = right ? 'left' : 'right';
    const base = Math.floor(value / step) * step;
    for (let k = -6; k <= 6; k += 1) {
      const v = base + k * step;
      if (v < 0) continue;
      const yy = ay - (v - value) * px;
      c.beginPath();
      c.moveTo(right ? x0 : x0 + tw - 8, yy);
      c.lineTo(right ? x0 + 8 : x0 + tw, yy);
      c.stroke();
      if (k % 2 === 0) c.fillText(fmt(v), right ? x0 + 12 : x0 + tw - 12, yy);
    }
    c.restore();
    c.fillStyle = '#000';
    c.strokeStyle = '#facc15';
    c.lineWidth = 2;
    c.fillRect(x0 - 2, ay - h * 0.04, tw + 4, h * 0.08);
    c.strokeRect(x0 - 2, ay - h * 0.04, tw + 4, h * 0.08);
    c.fillStyle = '#7ee787';
    c.textAlign = 'center';
    c.font = `700 ${Math.round(h * 0.05)}px ${MONO}`;
    c.fillText(fmt(value), x0 + tw / 2, ay + 1);
  };
  tape(w * 0.01, Math.max(0, s.ias), 10, h / 140, (v) => String(Math.round(v)), false);
  tape(w * 0.77, s.alt, 100, h / 1400, (v) => String(Math.round(v / 10) * 10), true);
  c.fillStyle = s.vsi >= 0 ? '#7ee787' : '#fbbf24';
  c.font = `600 ${Math.round(h * 0.04)}px ${MONO}`;
  c.textAlign = 'right';
  c.fillText(`${s.vsi >= 0 ? '+' : ''}${Math.round(s.vsi / 100) * 100}`, w - 4, h * 0.92);
  c.fillStyle = '#5a5f66';
  c.fillRect(w * 0.2, h * 0.86, w * 0.52, h * 0.1);
  c.fillStyle = '#fff';
  c.textAlign = 'center';
  c.font = `600 ${Math.round(h * 0.045)}px ${MONO}`;
  for (let k = -3; k <= 3; k += 1) {
    const d = Math.round(s.hdg / 10) * 10 + k * 10;
    const xx = ax + (d - s.hdg) * (w * 0.02);
    if (xx < w * 0.21 || xx > w * 0.71) continue;
    c.fillText(String(Math.round(wrap360(d) / 10) % 36), xx, h * 0.91);
  }
  c.strokeStyle = '#facc15';
  c.beginPath();
  c.moveTo(ax, h * 0.86);
  c.lineTo(ax, h * 0.9);
  c.stroke();
  c.strokeStyle = '#666';
  c.lineWidth = 1;
  c.strokeRect(1, 1, w - 2, h * 0.1);
  c.fillStyle = '#7ee787';
  c.font = `600 ${Math.round(h * 0.045)}px ${MONO}`;
  c.textAlign = 'center';
  c.fillText(s.throttle > 0.9 ? 'TOGA' : 'SPEED', w * 0.16, h * 0.055);
  c.fillText(s.vsi > 300 ? 'CLB' : s.vsi < -300 ? 'DES' : 'ALT', w * 0.42, h * 0.055);
  c.fillText('HDG', w * 0.66, h * 0.055);
  c.fillStyle = '#fff';
  c.fillText(s.engine === 'running' ? 'A/THR' : '', w * 0.88, h * 0.055);
  if (s.stall) {
    c.fillStyle = '#ef4444';
    c.font = `800 ${Math.round(h * 0.08)}px ${SANS}`;
    c.fillText('STALL', ax, h * 0.3);
  }
};

const drawND: Draw = (c, w, h, s) => {
  c.fillStyle = '#000';
  c.fillRect(0, 0, w, h);
  const cx = w / 2;
  const cy = h * 0.8;
  const R = h * 0.66;
  c.lineWidth = 1.5;
  c.strokeStyle = 'rgba(255,255,255,0.5)';
  c.setLineDash([4, 6]);
  c.beginPath();
  c.arc(cx, cy, R * 0.5, Math.PI * 1.15, Math.PI * 1.85);
  c.stroke();
  c.setLineDash([]);
  c.strokeStyle = '#fff';
  c.beginPath();
  c.arc(cx, cy, R, Math.PI * 1.15, Math.PI * 1.85);
  c.stroke();
  c.fillStyle = '#fff';
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  c.font = `600 ${Math.round(h * 0.05)}px ${MONO}`;
  for (let d = 0; d < 360; d += 5) {
    const rel = ((((d - s.hdg) % 360) + 540) % 360) - 180;
    if (Math.abs(rel) > 52) continue;
    const a = rel * DEG;
    const l = d % 10 === 0 ? 12 : 6;
    c.beginPath();
    c.moveTo(cx + Math.sin(a) * R, cy - Math.cos(a) * R);
    c.lineTo(cx + Math.sin(a) * (R - l), cy - Math.cos(a) * (R - l));
    c.stroke();
    if (d % 30 === 0) c.fillText(String(d / 10), cx + Math.sin(a) * (R - 26), cy - Math.cos(a) * (R - 26));
  }
  const a = (s.navBrg - s.hdg) * DEG;
  const r = clamp(s.navDst / 20, 0.05, 1.05) * R;
  const tx = cx + Math.sin(a) * r;
  const ty = cy - Math.cos(a) * r;
  c.strokeStyle = '#e879f9';
  c.lineWidth = 2.5;
  c.beginPath();
  c.moveTo(cx, cy);
  c.lineTo(tx, ty);
  c.stroke();
  c.fillStyle = '#e879f9';
  c.save();
  c.translate(tx, ty);
  c.rotate(Math.PI / 4);
  c.fillRect(-5, -5, 10, 10);
  c.restore();
  c.strokeStyle = '#facc15';
  c.lineWidth = 3;
  c.beginPath();
  c.moveTo(cx, cy - 16);
  c.lineTo(cx, cy + 12);
  c.moveTo(cx - 12, cy - 4);
  c.lineTo(cx + 12, cy - 4);
  c.moveTo(cx - 6, cy + 10);
  c.lineTo(cx + 6, cy + 10);
  c.stroke();
  c.fillStyle = '#000';
  c.strokeStyle = '#fff';
  c.lineWidth = 1.5;
  c.fillRect(cx - 26, 4, 52, h * 0.09);
  c.strokeRect(cx - 26, 4, 52, h * 0.09);
  c.fillStyle = '#fff';
  c.font = `700 ${Math.round(h * 0.055)}px ${MONO}`;
  c.fillText(String(Math.round(wrap360(s.hdg)) % 360).padStart(3, '0'), cx, 4 + h * 0.045);
  c.textAlign = 'left';
  c.font = `600 ${Math.round(h * 0.045)}px ${MONO}`;
  c.fillStyle = '#e879f9';
  c.fillText(s.navId, 6, h * 0.08);
  c.fillStyle = '#fff';
  c.fillText(`${s.navDst.toFixed(1)}NM`, 6, h * 0.15);
  c.fillStyle = '#7ee787';
  c.fillText(`GS ${Math.round(s.ias)}`, 6, h * 0.95);
  c.textAlign = 'right';
  c.fillStyle = '#22d3ee';
  c.fillText('20', w - 6, h * 0.08);
};

function engineDraw(engines: number): Draw {
  return (c, w, h, s) => {
    c.fillStyle = '#000';
    c.fillRect(0, 0, w, h);
    const v = clamp(s.spool, 0, 1);
    const col = s.engine === 'running' ? '#7ee787' : s.engine === 'off' ? '#6b7280' : '#fbbf24';
    const n = engines;
    const rr = Math.min(w / n / 2 - 8, h * 0.13);
    for (let i = 0; i < n; i += 1) {
      const cx = (w / n) * (i + 0.5);
      const rows: [number, number, string, string][] = [
        [h * 0.2, v, 'N1', (v * 100).toFixed(1)],
        [h * 0.5, s.engine === 'off' ? 0.05 : 0.25 + v * 0.55, 'EGT', String(Math.round(s.engine === 'off' ? 20 : 400 + v * 420))],
      ];
      for (const [cy, frac, lab, val] of rows) {
        c.strokeStyle = '#fff';
        c.lineWidth = 2;
        c.beginPath();
        c.arc(cx, cy, rr, Math.PI * 0.85, Math.PI * 2.15);
        c.stroke();
        c.strokeStyle = '#ef4444';
        c.beginPath();
        c.arc(cx, cy, rr, Math.PI * 1.95, Math.PI * 2.15);
        c.stroke();
        const ang = Math.PI * (0.85 + 1.3 * clamp(frac, 0, 1));
        c.strokeStyle = col;
        c.lineWidth = 3;
        c.beginPath();
        c.moveTo(cx, cy);
        c.lineTo(cx + Math.cos(ang) * rr, cy + Math.sin(ang) * rr);
        c.stroke();
        c.fillStyle = col;
        c.font = `700 ${Math.round(h * 0.05)}px ${MONO}`;
        c.textAlign = 'center';
        c.textBaseline = 'middle';
        c.fillText(val, cx + rr * 0.1, cy + rr * 0.6);
        c.fillStyle = '#22d3ee';
        c.font = `600 ${Math.round(h * 0.035)}px ${MONO}`;
        c.fillText(lab, cx, cy - rr * 0.35);
      }
    }
    c.fillStyle = '#fff';
    c.font = `600 ${Math.round(h * 0.045)}px ${MONO}`;
    c.textAlign = 'left';
    c.fillText('FLAP', w * 0.06, h * 0.75);
    c.fillStyle = '#7ee787';
    c.fillText(s.flaps < 1 ? 'UP' : String(Math.round(s.flaps)), w * 0.3, h * 0.75);
    c.fillStyle = '#fff';
    c.fillText('GEAR', w * 0.55, h * 0.75);
    c.fillStyle = s.gearPos > 0.99 ? '#7ee787' : s.gearPos < 0.01 ? '#9ca3af' : '#ef4444';
    c.fillText(s.gearPos > 0.99 ? 'DN' : s.gearPos < 0.01 ? 'UP' : 'TRAN', w * 0.78, h * 0.75);
    c.fillStyle = '#fff';
    c.fillText('THR', w * 0.06, h * 0.87);
    c.fillStyle = '#22d3ee';
    c.fillText(`${Math.round(s.throttle * 100)}%`, w * 0.3, h * 0.87);
    if (s.parkBrake) {
      c.fillStyle = '#fbbf24';
      c.fillText('PARK BRK', w * 0.55, h * 0.87);
    } else if (s.engine !== 'running') {
      c.fillStyle = s.engine === 'off' ? '#ef4444' : '#fbbf24';
      c.fillText(s.engine === 'off' ? 'ENG OFF' : 'ENG START', w * 0.55, h * 0.87);
    }
  };
}

/** Round standby instruments (airspeed, attitude, altimeter) in one canvas. */
const drawStandby: Draw = (c, w, h, s) => {
  c.fillStyle = '#2c3036';
  c.fillRect(0, 0, w, h);
  const r = h * 0.36;
  const xs = [w / 6, w / 2, (5 * w) / 6];
  for (const x of xs) gaugeFace(c, x, h / 2, r);
  c.save();
  c.translate(xs[0], h / 2);
  c.strokeStyle = '#fff';
  c.fillStyle = '#fff';
  c.font = `600 ${Math.round(r * 0.22)}px ${SANS}`;
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  for (let v = 0; v <= 400; v += 20) {
    const a = (-130 + (v / 400) * 260) * DEG;
    c.lineWidth = v % 100 === 0 ? 2 : 1;
    c.beginPath();
    c.moveTo(Math.sin(a) * r * 0.9, -Math.cos(a) * r * 0.9);
    c.lineTo(Math.sin(a) * r * 0.75, -Math.cos(a) * r * 0.75);
    c.stroke();
    if (v % 100 === 0) c.fillText(String(v / 10), Math.sin(a) * r * 0.55, -Math.cos(a) * r * 0.55);
  }
  const av = (-130 + (clamp(s.ias, 0, 400) / 400) * 260) * DEG;
  c.lineWidth = 3;
  c.beginPath();
  c.moveTo(0, 0);
  c.lineTo(Math.sin(av) * r * 0.85, -Math.cos(av) * r * 0.85);
  c.stroke();
  c.restore();
  c.save();
  c.beginPath();
  c.arc(xs[1], h / 2, r * 0.96, 0, Math.PI * 2);
  c.clip();
  c.translate(xs[1], h / 2);
  c.rotate(-s.roll * DEG);
  const off = s.pitch * r * 0.03;
  c.fillStyle = '#2f73c9';
  c.fillRect(-r, -r * 2 + off, r * 2, r * 2);
  c.fillStyle = '#7a4a1f';
  c.fillRect(-r, off, r * 2, r * 2);
  c.strokeStyle = '#fff';
  c.lineWidth = 1.5;
  c.beginPath();
  c.moveTo(-r, off);
  c.lineTo(r, off);
  c.stroke();
  c.restore();
  c.strokeStyle = '#facc15';
  c.lineWidth = 3;
  c.beginPath();
  c.moveTo(xs[1] - r * 0.5, h / 2);
  c.lineTo(xs[1] - r * 0.15, h / 2);
  c.moveTo(xs[1] + r * 0.15, h / 2);
  c.lineTo(xs[1] + r * 0.5, h / 2);
  c.stroke();
  c.save();
  c.translate(xs[2], h / 2);
  c.strokeStyle = '#fff';
  c.fillStyle = '#fff';
  c.font = `600 ${Math.round(r * 0.24)}px ${SANS}`;
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  for (let k = 0; k < 10; k += 1) {
    const a = (k / 10) * Math.PI * 2;
    c.lineWidth = 2;
    c.beginPath();
    c.moveTo(Math.sin(a) * r * 0.9, -Math.cos(a) * r * 0.9);
    c.lineTo(Math.sin(a) * r * 0.75, -Math.cos(a) * r * 0.75);
    c.stroke();
    c.fillText(String(k), Math.sin(a) * r * 0.57, -Math.cos(a) * r * 0.57);
  }
  const hundreds = ((s.alt % 1000) / 1000) * Math.PI * 2;
  const thousands = ((s.alt % 10000) / 10000) * Math.PI * 2;
  c.lineWidth = 4;
  c.beginPath();
  c.moveTo(0, 0);
  c.lineTo(Math.sin(thousands) * r * 0.45, -Math.cos(thousands) * r * 0.45);
  c.stroke();
  c.lineWidth = 2;
  c.beginPath();
  c.moveTo(0, 0);
  c.lineTo(Math.sin(hundreds) * r * 0.85, -Math.cos(hundreds) * r * 0.85);
  c.stroke();
  c.restore();
  for (const x of xs) glassGlare(c, x - r, h / 2 - r, r * 2, r * 2);
};

/** Autopilot panel on the glareshield: LCD windows with live values. */
const drawFCU: Draw = (c, w, h, s) => {
  grain(c, w, h, '#4f555c', 0.04, 0.08);
  const win = (x: number, wd: number, t: string, v: string) => {
    c.fillStyle = '#0a0b0c';
    roundRect(c, x, h * 0.28, wd, h * 0.42, 3);
    c.fill();
    c.fillStyle = '#ffb347';
    c.font = `700 ${Math.round(h * 0.3)}px ${MONO}`;
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.fillText(v, x + wd / 2, h * 0.5);
    label(c, t, x + wd / 2, h * 0.14, Math.round(h * 0.13));
  };
  win(w * 0.08, w * 0.12, 'SPD', String(Math.round(s.ias)).padStart(3, '0'));
  win(w * 0.28, w * 0.12, 'HDG', String(Math.round(wrap360(s.hdg)) % 360).padStart(3, '0'));
  win(w * 0.5, w * 0.17, 'ALT', String(Math.round(s.alt / 100) * 100).padStart(5, '0'));
  win(w * 0.75, w * 0.15, 'V/S', `${s.vsi >= 0 ? '+' : '-'}${String(Math.abs(Math.round(s.vsi / 100) * 100)).padStart(4, '0')}`);
  const btn = ['AP1', 'LOC', 'EXPED', 'APPR', 'A/THR'];
  [0.02, 0.215, 0.43, 0.68, 0.92].forEach((x, i) => key(c, w * x, h * 0.76, w * 0.06, h * 0.2, btn[i], i === 4 && s.engine === 'running'));
};

// ------------------------------------------------------------------ materials
function mat(color: number, rough = 0.75, metal = 0.1, map: THREE.Texture | null = null): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ color, roughness: rough, metalness: metal, map });
  m.fog = false;
  // the flight deck is lit from all sides: never let it drop to black in the shade
  m.emissive = new THREE.Color(color).multiplyScalar(0.18);
  if (map) m.emissiveMap = map;
  return m;
}

function paintedMat(c: HTMLCanvasElement): THREE.MeshStandardMaterial {
  const t = texOf(c);
  const m = new THREE.MeshStandardMaterial({ map: t, roughness: 0.8, metalness: 0.05, emissive: 0xffffff, emissiveIntensity: 0.16, emissiveMap: t });
  m.fog = false;
  return m;
}

// ------------------------------------------------------------------ the cockpit
export class Cockpit {
  readonly root = new THREE.Group();
  readonly kind: AircraftClass;
  private readonly controls: Control[] = [];
  private readonly throttles: THREE.Object3D[] = [];
  private readonly screens: Screen[] = [];
  private gearLever: THREE.Object3D | null = null;
  private flapLever: THREE.Object3D | null = null;
  private readonly engineSwitches: THREE.Object3D[] = [];
  private brakeKnob: THREE.Object3D | null = null;
  private yoke: THREE.Object3D | null = null;
  private readonly engines: number;
  private timer = 0;
  private hover: THREE.Object3D | null = null;
  private readonly M: Record<string, THREE.MeshStandardMaterial>;

  constructor(kind: AircraftClass, eye: THREE.Vector3, envMap: THREE.Texture | null = null) {
    this.kind = kind;
    this.root.name = 'Cockpit';
    this.engines = kind === 'wide' ? 4 : 2;
    const boeing = kind === 'wide';
    const panelCol = kind === 'fighter' ? '#3b4046' : boeing ? '#5d5a55' : '#56606b';
    const [ct, cx] = canvas(256, 256);
    grain(cx, 256, 256, panelCol, 0.05, 0.1);
    const [cg, gx] = canvas(256, 256);
    grain(gx, 256, 256, '#1f2124', 0.06, 0.05);
    const [cw, wx] = canvas(256, 256);
    grain(wx, 256, 256, boeing ? '#8f8a80' : '#7d8791', 0.04, 0.06);
    this.M = {
      panel: mat(0xffffff, 0.8, 0.05, texOf(ct, true)),
      glare: mat(0xffffff, 0.95, 0.0, texOf(cg, true)),
      wall: mat(0xffffff, 0.85, 0.0, texOf(cw, true)),
      frame: mat(boeing ? 0x7a756d : 0x6c747c, 0.6, 0.2),
      dark: mat(0x23262a, 0.6, 0.2),
      black: mat(0x111214, 0.5, 0.2),
      chrome: mat(0xc8ccd0, 0.25, 0.9),
      knob: mat(0x2a2c2f, 0.45, 0.3),
      grip: mat(0xdfe2e5, 0.5, 0.1),
      red: mat(0xb3261e, 0.5, 0.1),
      seat: mat(boeing ? 0x5a4636 : 0x2e3a48, 0.9, 0.0),
      floor: mat(0x2a2b2d, 0.95, 0.0),
    };
    this.M.frame.side = THREE.DoubleSide;
    for (const m of Object.values(this.M)) {
      if (envMap) {
        m.envMap = envMap;
        m.envMapIntensity = 0.5;
      }
    }
    if (kind === 'fighter') this.buildFighter(eye);
    else this.buildAirliner(eye);
    this.root.traverse((o) => {
      if ((o as THREE.Mesh).isMesh) {
        o.castShadow = false;
        o.receiveShadow = false;
        o.renderOrder = 2;
      }
      // drawn in its own pass (layer 1) with a tiny near plane: no clipping, no z-fighting
      o.layers.set(COCKPIT_LAYER);
    });
    this.root.visible = false;
  }

  get interactive(): Control[] {
    return this.controls;
  }

  private add(mesh: THREE.Object3D, action: CockpitAction, lbl: string): void {
    mesh.traverse((o) => {
      o.userData.cockpit = action;
    });
    this.controls.push({ mesh, action, label: lbl });
  }

  private mesh(geo: THREE.BufferGeometry, m: THREE.Material, x: number, y: number, z: number, parent: THREE.Object3D = this.root): THREE.Mesh {
    const o = new THREE.Mesh(geo, m);
    o.position.set(x, y, z);
    parent.add(o);
    return o;
  }

  private box(w: number, h: number, d: number, m: THREE.Material, x: number, y: number, z: number, parent: THREE.Object3D = this.root): THREE.Mesh {
    const g = new THREE.BoxGeometry(w, h, d);
    // metric UVs so the grain has the same scale everywhere
    const uv = g.attributes.uv;
    const n = g.attributes.normal;
    for (let i = 0; i < uv.count; i += 1) {
      const sx = Math.abs(n.getX(i)) > 0.5 ? d : w;
      const sy = Math.abs(n.getY(i)) > 0.5 ? d : h;
      uv.setXY(i, uv.getX(i) * sx * 3, uv.getY(i) * sy * 3);
    }
    return this.mesh(g, m, x, y, z, parent);
  }

  /** A live display (own canvas texture), w x h metres, with a bezel. */
  private screen(w: number, h: number, px: number, draw: Draw, parent: THREE.Object3D, x: number, y: number, z: number): THREE.Mesh {
    const [c, ctx] = canvas(px, Math.round((px * h) / w));
    const tex = texOf(c);
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ map: tex, toneMapped: false, fog: false }));
    m.position.set(x, y, z);
    parent.add(m);
    this.screens.push({ canvas: c, ctx, tex, draw });
    const b = 0.016;
    const rows: [number, number, number, number][] = [[0, h / 2 + b / 2, w + 2 * b, b], [0, -h / 2 - b / 2, w + 2 * b, b], [-w / 2 - b / 2, 0, b, h], [w / 2 + b / 2, 0, b, h]];
    for (const [bx, by, bw, bh] of rows) this.box(bw, bh, 0.014, this.M.black, x + bx, y + by, z + 0.004, parent);
    return m;
  }

  // ------------------------------------------------------------------ airliner
  private buildAirliner(e: THREE.Vector3): void {
    const R = this.root;
    const M = this.M;
    const wide = this.kind === 'wide';
    const zP = e.z - 0.88;
    const yTop = e.y - 0.14;
    const panelH = 0.5;
    const tilt = -14 * DEG;
    const panelFill = wide ? '#625e58' : '#5b6672';

    // ---- main panel (tilted): painted face, displays, standby gauges, gear lever
    const panel = new THREE.Group();
    panel.position.set(0, yTop - 0.06 - panelH / 2, zP);
    panel.rotation.x = tilt;
    R.add(panel);
    const PW = 2.0;
    const [pc, px] = canvas(2048, 512);
    grain(px, 2048, 512, wide ? '#5d5a55' : '#56606b', 0.045, 0.14);
    const toX = (x: number) => ((x + PW / 2) / PW) * 2048;
    const toY = (y: number) => ((panelH / 2 - y) / panelH) * 512;
    const cap = e.x;
    const fo = -e.x;
    const dW = 0.215;
    const dH = 0.215;
    const dy = 0.06;
    const groups: [number, number][] = [[cap - 0.255, 0.56], [0, 0.28], [fo + 0.255, 0.56]];
    for (const [gxm, gw] of groups) subPanel(px, toX(gxm - gw / 2), toY(dy + dH / 2 + 0.05), (gw / PW) * 2048, ((dH + 0.1) / panelH) * 512, panelFill);
    const btn = ['BRT', 'PFD', 'ND', 'TERR', 'WXR', 'CSTR'];
    for (const [gxm, gw] of [groups[0], groups[2]]) {
      const x0 = toX(gxm - gw / 2) + 20;
      const x1 = toX(gxm + gw / 2) - 20;
      for (let k = 0; k < 6; k += 1) key(px, x0 + ((x1 - x0) / 6) * k, toY(-0.135) - 12, (x1 - x0) / 6 - 8, 24, btn[k]);
    }
    label(px, 'CAPT', toX(cap), toY(-0.2), 14, '#cfd3d8');
    label(px, 'F/O', toX(fo), toY(-0.2), 14, '#cfd3d8');
    label(px, 'LDG GEAR', toX(0.17), toY(-0.2), 12, '#cfd3d8');
    label(px, 'AUTO BRK', toX(-0.24), toY(-0.17), 11, '#cfd3d8');
    const ab: [string, number][] = [['LO', -0.3], ['MED', -0.24], ['MAX', -0.18]];
    for (const [k, xx] of ab) key(px, toX(xx) - 22, toY(-0.2), 44, 24, k);
    for (let i = 0; i < 40; i += 1) screw(px, 24 + i * 51, 14, 3);
    panel.add(new THREE.Mesh(new THREE.PlaneGeometry(PW, panelH), paintedMat(pc)));
    this.box(PW + 0.04, panelH + 0.04, 0.04, M.panel, 0, 0, -0.025, panel);
    this.screen(dW, dH, 320, drawPFD, panel, cap - 0.385, dy, 0.012);
    this.screen(dW, dH, 320, drawND, panel, cap - 0.13, dy, 0.012);
    this.screen(dW * 1.05, dH, 320, engineDraw(this.engines), panel, 0, dy, 0.012);
    this.screen(dW, dH, 320, drawND, panel, fo + 0.13, dy, 0.012);
    this.screen(dW, dH, 320, drawPFD, panel, fo + 0.385, dy, 0.012);
    this.screen(0.27, 0.09, 330, drawStandby, panel, -0.02, -0.12, 0.012);
    {
      const piv = new THREE.Group();
      piv.position.set(0.17, -0.13, 0.03);
      panel.add(piv);
      this.mesh(new THREE.CylinderGeometry(0.008, 0.008, 0.12, 10), M.chrome, 0, 0, 0.06, piv).rotation.x = Math.PI / 2;
      this.mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.035, 20), M.grip, 0, 0, 0.12, piv).rotation.z = Math.PI / 2;
      this.gearLever = piv;
      this.add(piv, 'gear', 'LANDING GEAR LEVER');
    }

    // ---- glareshield: curved lip extruded across the deck, autopilot panel in front
    const prof = new THREE.Shape();
    prof.moveTo(0, 0);
    prof.lineTo(0.2, 0);
    prof.quadraticCurveTo(0.25, 0, 0.25, -0.04);
    prof.lineTo(0.25, -0.09);
    prof.quadraticCurveTo(0.24, -0.12, 0.2, -0.12);
    prof.lineTo(0, -0.1);
    prof.lineTo(0, 0);
    const gsGeo = new THREE.ExtrudeGeometry(prof, { depth: 2.15, bevelEnabled: false, curveSegments: 8 });
    gsGeo.translate(0, 0, -2.15 / 2);
    const gs = new THREE.Mesh(gsGeo, M.glare);
    gs.rotation.y = -Math.PI / 2;
    gs.position.set(0, yTop, zP - 0.05);
    R.add(gs);
    const fcu = this.screen(0.78, 0.075, 700, drawFCU, R, 0, yTop - 0.06, zP + 0.205);
    fcu.rotation.x = -5 * DEG;
    for (const xx of [-0.27, -0.12, 0.08, 0.28]) this.mesh(new THREE.CylinderGeometry(0.016, 0.018, 0.022, 16), M.knob, xx, yTop - 0.105, zP + 0.22).rotation.x = Math.PI / 2;
    for (const sx of [cap, fo]) {
      this.box(0.3, 0.075, 0.01, M.panel, sx, yTop - 0.06, zP + 0.205);
      for (const kx of [-0.08, 0.08]) this.mesh(new THREE.CylinderGeometry(0.018, 0.02, 0.02, 16), M.knob, sx + kx, yTop - 0.06, zP + 0.22).rotation.x = Math.PI / 2;
    }

    // ---- windshield frame: one painted shape with real window openings
    const top = e.y + 0.42;
    const wsBottom = yTop + 0.01;
    const lean = 32 * DEG;
    const wsH = (top - wsBottom) / Math.cos(lean);
    const outer = new THREE.Shape();
    outer.moveTo(-1.18, 0);
    outer.lineTo(1.18, 0);
    outer.lineTo(1.1, wsH);
    outer.lineTo(-1.1, wsH);
    outer.lineTo(-1.18, 0);
    const pane = (x0: number, x1: number, y0: number, y1: number, inset: number) => {
      const p = new THREE.Path();
      const r = 0.06;
      p.moveTo(x0 + r, y0);
      p.lineTo(x1 - r, y0);
      p.quadraticCurveTo(x1, y0, x1 - inset * 0.3, y0 + r);
      p.lineTo(x1 - inset, y1 - r);
      p.quadraticCurveTo(x1 - inset, y1, x1 - inset - r, y1);
      p.lineTo(x0 + inset + r, y1);
      p.quadraticCurveTo(x0 + inset, y1, x0 + inset, y1 - r);
      p.lineTo(x0 + inset * 0.3, y0 + r);
      p.quadraticCurveTo(x0, y0, x0 + r, y0);
      return p;
    };
    outer.holes.push(pane(-1.04, -0.045, 0.035, wsH - 0.08, 0.04));
    outer.holes.push(pane(0.045, 1.04, 0.035, wsH - 0.08, 0.04));
    const ws = new THREE.Mesh(new THREE.ShapeGeometry(outer, 8), M.frame);
    ws.position.set(0, wsBottom, zP + 0.02);
    ws.rotation.x = -lean;
    R.add(ws);
    const glass = new THREE.MeshBasicMaterial({ color: 0xa8c8e0, transparent: true, opacity: 0.05, depthWrite: false, fog: false });
    const gp = new THREE.Mesh(new THREE.PlaneGeometry(2.1, wsH), glass);
    gp.position.set(0, wsBottom + (wsH / 2) * Math.cos(lean), zP + 0.01 - (wsH / 2) * Math.sin(lean));
    gp.rotation.x = -lean;
    R.add(gp);
    // side windows: frames with two openings each, on the side walls
    for (const sx of [-1, 1]) {
      const s = new THREE.Shape();
      s.moveTo(0, 0);
      s.lineTo(1.25, 0);
      s.lineTo(1.25, 0.62);
      s.lineTo(0, 0.62);
      s.lineTo(0, 0);
      const h1 = new THREE.Path();
      h1.moveTo(0.1, 0.06);
      h1.lineTo(0.6, 0.06);
      h1.lineTo(0.6, 0.52);
      h1.lineTo(0.18, 0.52);
      h1.quadraticCurveTo(0.1, 0.52, 0.1, 0.44);
      h1.lineTo(0.1, 0.06);
      s.holes.push(h1);
      const h2 = new THREE.Path();
      h2.moveTo(0.7, 0.06);
      h2.lineTo(1.15, 0.06);
      h2.lineTo(1.15, 0.45);
      h2.quadraticCurveTo(1.15, 0.52, 1.07, 0.52);
      h2.lineTo(0.7, 0.52);
      h2.lineTo(0.7, 0.06);
      s.holes.push(h2);
      const sw = new THREE.Mesh(new THREE.ShapeGeometry(s, 6), M.frame);
      // runs from the windshield corner (front) toward the back of the deck
      sw.position.set(sx * 1.17, e.y - 0.2, zP + 0.3);
      sw.rotation.y = Math.PI / 2;
      R.add(sw);
    }
    // roof and overhead panel with rows of switches
    this.box(2.4, 0.04, 1.3, M.wall, 0, top + 0.02, e.z + 0.05);
    {
      const [oc, ox] = canvas(1024, 512);
      grain(ox, 1024, 512, wide ? '#5d5a55' : '#56606b', 0.04, 0.1);
      const sys = ['FUEL', 'HYD', 'ELEC', 'BLEED', 'ANTI ICE', 'LIGHTS', 'APU'];
      const st = ['ON', 'AUTO', 'OFF', 'FAULT', 'ALTN', 'OPEN'];
      for (let r = 0; r < 5; r += 1) {
        subPanel(ox, 20, 20 + r * 98, 984, 86, panelFill);
        for (let k = 0; k < 14; k += 1) {
          key(ox, 50 + k * 68, 38 + r * 98, 50, 34, st[(k + r) % 6], (k * 7 + r * 3) % 11 === 0);
          label(ox, sys[(k + r * 3) % 7], 75 + k * 68, 86 + r * 98, 9, '#d8dce0');
        }
      }
      const ov = new THREE.Mesh(new THREE.PlaneGeometry(1.0, 0.55), paintedMat(oc));
      ov.position.set(0, top - 0.02, e.z - 0.05);
      ov.rotation.x = Math.PI / 2 + 12 * DEG;
      R.add(ov);
    }
    this.M.wall.side = THREE.DoubleSide;
    for (const sx of [-1, 1]) {
      this.box(0.05, 0.75, 2.3, M.wall, sx * 1.2, e.y - 0.56, e.z - 0.05);
      this.box(0.22, 0.05, 2.2, M.panel, sx * 1.1, e.y - 0.19, e.z);
      this.box(0.3, 0.1, 0.7, M.panel, sx * 0.98, e.y - 0.5, e.z - 0.1);
    }
    this.box(2.4, 0.04, 2.6, M.floor, 0, e.y - 1.15, e.z);
    // closed cabin behind the side windows: upper side walls, roof, rear bulkhead with door
    {
      const zw = zP + 1.55;
      const zb = e.z + 1.2;
      for (const sx of [-1, 1]) this.box(0.05, top - (e.y - 0.2), zb - zw, M.wall, sx * 1.19, (top + e.y - 0.2) / 2, (zw + zb) / 2);
      this.box(2.4, 0.04, zb - (e.z - 0.6), M.wall, 0, top + 0.03, (zb + e.z - 0.6) / 2);
      this.box(2.4, top - (e.y - 1.15), 0.05, M.wall, 0, (top + e.y - 1.15) / 2, zb);
      this.box(0.7, 1.45, 0.02, M.panel, 0.2, e.y - 1.15 + 0.73, zb - 0.03);
      this.mesh(new THREE.CylinderGeometry(0.015, 0.015, 0.12, 8), M.chrome, -0.08, e.y - 0.3, zb - 0.06).rotation.z = Math.PI / 2;
      // captain seat (the F/O seat is below); seen when looking back
      const s = new THREE.Group();
      s.position.set(cap, e.y - 0.85, e.z + 0.45);
      R.add(s);
      this.box(0.5, 0.1, 0.5, M.seat, 0, 0, 0, s);
      this.box(0.5, 0.75, 0.1, M.seat, 0, 0.4, 0.25, s).rotation.x = 10 * DEG;
      this.box(0.3, 0.2, 0.1, M.seat, 0, 0.85, 0.3, s);
    }
    this.box(2.1, 0.45, 0.32, M.panel, 0, e.y - 0.88, zP + 0.06);
    for (const px2 of [cap - 0.12, cap + 0.12, fo - 0.12, fo + 0.12]) this.box(0.09, 0.2, 0.03, M.dark, px2, e.y - 1.0, zP + 0.25).rotation.x = -25 * DEG;
    {
      const s = new THREE.Group();
      s.position.set(fo, e.y - 0.85, e.z + 0.1);
      R.add(s);
      this.box(0.5, 0.1, 0.5, M.seat, 0, 0, 0, s);
      this.box(0.5, 0.75, 0.1, M.seat, 0, 0.4, 0.25, s).rotation.x = 10 * DEG;
      this.box(0.3, 0.2, 0.1, M.seat, 0, 0.85, 0.3, s);
      for (const ax of [-0.28, 0.28]) this.box(0.06, 0.05, 0.4, M.dark, ax, 0.22, 0.05, s);
    }

    // ---- yoke (747) or side stick (A320)
    if (wide) {
      this.box(0.07, 0.55, 0.07, M.dark, cap, e.y - 0.88, e.z - 0.55).rotation.x = 12 * DEG;
      const yoke = new THREE.Group();
      yoke.position.set(cap, e.y - 0.6, e.z - 0.52);
      yoke.rotation.x = 12 * DEG;
      R.add(yoke);
      const path = new THREE.CatmullRomCurve3([
        new THREE.Vector3(-0.19, 0.1, 0), new THREE.Vector3(-0.19, -0.02, 0), new THREE.Vector3(-0.12, -0.06, 0),
        new THREE.Vector3(0, -0.06, 0), new THREE.Vector3(0.12, -0.06, 0), new THREE.Vector3(0.19, -0.02, 0), new THREE.Vector3(0.19, 0.1, 0),
      ]);
      this.mesh(new THREE.TubeGeometry(path, 32, 0.018, 10, false), M.black, 0, 0, 0, yoke);
      this.box(0.12, 0.05, 0.03, M.chrome, 0, -0.05, 0.015, yoke);
      this.yoke = yoke;
    } else {
      this.box(0.18, 0.05, 0.3, M.panel, cap - 0.52, e.y - 0.47, e.z - 0.25);
      const st = new THREE.Group();
      st.position.set(cap - 0.52, e.y - 0.44, e.z - 0.27);
      R.add(st);
      const pts = [new THREE.Vector2(0.0, 0), new THREE.Vector2(0.03, 0), new THREE.Vector2(0.022, 0.05), new THREE.Vector2(0.026, 0.12), new THREE.Vector2(0.022, 0.16), new THREE.Vector2(0, 0.17)];
      this.mesh(new THREE.LatheGeometry(pts, 14), M.black, 0, 0, 0, st).rotation.x = -14 * DEG;
      this.mesh(new THREE.CylinderGeometry(0.045, 0.05, 0.02, 16), M.dark, 0, 0, 0, st);
      this.yoke = st;
    }

    // ---- pedestal: thrust gate, MCDUs and radios painted on top, real levers
    const pedTop = e.y - 0.6;
    this.box(0.42, 0.55, 0.95, M.panel, 0, pedTop - 0.275, e.z - 0.4);
    {
      const [qc, qx] = canvas(512, 1024);
      grain(qx, 512, 1024, '#3e4247', 0.05, 0.06);
      subPanel(qx, 30, 30, 452, 330, '#4a4f55');
      for (let i = 0; i < this.engines; i += 1) {
        const x = 150 + i * (this.engines === 4 ? 45 : 90);
        qx.fillStyle = '#101113';
        roundRect(qx, x - 8, 70, 16, 260, 8);
        qx.fill();
      }
      const det: [string, number][] = [['TOGA', 80], ['FLX/MCT', 130], ['CL', 190], ['IDLE', 300]];
      for (const [t, yy] of det) label(qx, t, 70, yy, 16);
      label(qx, 'FLAPS', 420, 60, 15);
      const fl: [string, number][] = [['0', 90], ['1', 140], ['2', 190], ['3', 240], ['FULL', 300]];
      for (const [t, yy] of fl) label(qx, t, 460, yy, 14);
      const abc = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123';
      for (const mx of [40, 270]) {
        subPanel(qx, mx, 390, 200, 300, '#3a3e43');
        qx.fillStyle = '#050607';
        qx.fillRect(mx + 18, 405, 164, 110);
        qx.font = `600 14px ${MONO}`;
        qx.textAlign = 'left';
        qx.fillStyle = '#7ee787';
        qx.fillText('INIT', mx + 70, 420);
        qx.fillStyle = '#e9ecef';
        qx.fillText('FROM/TO', mx + 26, 445);
        qx.fillStyle = '#22d3ee';
        qx.fillText('EDDL/EDLW', mx + 26, 465);
        for (let r = 0; r < 5; r += 1) for (let k = 0; k < 6; k += 1) key(qx, mx + 14 + k * 30, 530 + r * 30, 26, 22, abc[(r * 6 + k) % 30]);
      }
      for (let r = 0; r < 2; r += 1) {
        subPanel(qx, 40, 720 + r * 140, 432, 120, '#4a4f55');
        qx.fillStyle = '#0a0b0c';
        qx.fillRect(70, 750 + r * 140, 120, 40);
        qx.fillRect(300, 750 + r * 140, 120, 40);
        qx.fillStyle = '#ffb347';
        qx.font = `700 24px ${MONO}`;
        qx.textAlign = 'center';
        qx.fillText(['121.800', '118.300'][r], 130, 778 + r * 140);
        qx.fillText(['124.350', '122.800'][r], 360, 778 + r * 140);
      }
      const pt = new THREE.Mesh(new THREE.PlaneGeometry(0.42, 0.95), paintedMat(qc));
      pt.rotation.x = -Math.PI / 2;
      pt.position.set(0, pedTop + 0.002, e.z - 0.4);
      R.add(pt);
    }
    const n = this.engines;
    for (let i = 0; i < n; i += 1) {
      const piv = new THREE.Group();
      const x = -0.12 + (n === 4 ? i * 0.037 + 0.02 : i * 0.07 + 0.03);
      piv.position.set(x, pedTop, e.z - 0.72);
      R.add(piv);
      this.mesh(new THREE.BoxGeometry(0.018, 0.13, 0.022), M.chrome, 0, 0.065, 0, piv);
      this.mesh(new THREE.CapsuleGeometry(0.013, n === 4 ? 0.02 : 0.045, 4, 10), M.grip, 0, 0.14, 0, piv).rotation.z = Math.PI / 2;
      this.throttles.push(piv);
      this.add(piv, 'throttle', 'THRUST LEVERS · DRAG UP / DOWN');
    }
    {
      const piv = new THREE.Group();
      piv.position.set(0.15, pedTop, e.z - 0.72);
      R.add(piv);
      this.mesh(new THREE.BoxGeometry(0.012, 0.11, 0.014), M.chrome, 0, 0.055, 0, piv);
      this.mesh(new THREE.BoxGeometry(0.05, 0.022, 0.03), M.grip, 0, 0.115, 0, piv);
      this.flapLever = piv;
      const hit = new THREE.MeshBasicMaterial({ visible: false });
      this.add(this.mesh(new THREE.BoxGeometry(0.08, 0.06, 0.09), hit, 0.15, pedTop + 0.07, e.z - 0.79), 'flapsUp', 'FLAPS · RETRACT');
      this.add(this.mesh(new THREE.BoxGeometry(0.08, 0.06, 0.09), hit, 0.15, pedTop + 0.07, e.z - 0.65), 'flapsDown', 'FLAPS · EXTEND');
    }
    for (let i = 0; i < Math.min(n, 4); i += 1) {
      const sw = new THREE.Group();
      sw.position.set(-0.09 + i * (n === 4 ? 0.045 : 0.08), yTop - 0.555, zP + 0.08);
      R.add(sw);
      this.mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.012, 12), M.chrome, 0, 0, 0, sw).rotation.x = Math.PI / 2;
      this.mesh(new THREE.CylinderGeometry(0.006, 0.008, 0.05, 8), M.chrome, 0, 0, 0.025, sw).rotation.x = Math.PI / 2;
      this.mesh(new THREE.SphereGeometry(0.01, 10, 8), M.grip, 0, 0, 0.05, sw);
      this.engineSwitches.push(sw);
      this.add(sw, 'engine', 'ENGINE MASTER');
    }
    {
      const k = new THREE.Group();
      k.position.set(0.17, yTop - 0.555, zP + 0.08);
      R.add(k);
      this.mesh(new THREE.CylinderGeometry(0.03, 0.032, 0.025, 20), M.red, 0, 0, 0.012, k).rotation.x = Math.PI / 2;
      this.box(0.045, 0.012, 0.03, M.red, 0, 0, 0.03, k);
      this.brakeKnob = k;
      this.add(k, 'parkBrake', 'PARKING BRAKE');
    }
    {
      const [lc, lx] = canvas(512, 96);
      grain(lx, 512, 96, panelFill, 0.04, 0.1);
      label(lx, 'ENG MASTER', 160, 82, 18);
      for (let i = 0; i < Math.min(n, 4); i += 1) label(lx, String(i + 1), 104 + i * (n === 4 ? 46 : 82), 16, 16);
      label(lx, 'PARK BRK', 420, 82, 18, '#fca5a5');
      const lp = new THREE.Mesh(new THREE.PlaneGeometry(0.5, 0.094), paintedMat(lc));
      lp.position.set(0.02, yTop - 0.555, zP + 0.075);
      R.add(lp);
    }
  }

  // ------------------------------------------------------------------ fighter
  private buildFighter(e: THREE.Vector3): void {
    const R = this.root;
    const M = this.M;
    const zP = e.z - 0.62;
    const yTop = e.y - 0.2;
    const panel = new THREE.Group();
    panel.position.set(0, yTop - 0.17, zP);
    panel.rotation.x = -15 * DEG;
    R.add(panel);
    const [pc, px] = canvas(1024, 400);
    grain(px, 1024, 400, '#3b4046', 0.05, 0.12);
    subPanel(px, 330, 20, 364, 360, '#40464d');
    for (let i = 0; i < 20; i += 1) screw(px, 20 + i * 52, 12, 3);
    label(px, 'MASTER ARM', 512, 370, 13, '#facc15');
    panel.add(new THREE.Mesh(new THREE.PlaneGeometry(0.78, 0.3), paintedMat(pc)));
    this.box(0.82, 0.34, 0.04, M.panel, 0, 0, -0.025, panel);
    this.screen(0.17, 0.17, 280, drawPFD, panel, -0.26, 0.0, 0.012);
    this.screen(0.17, 0.17, 280, drawND, panel, 0.26, 0.0, 0.012);
    this.screen(0.22, 0.075, 300, drawStandby, panel, 0, 0.075, 0.012);
    this.screen(0.2, 0.09, 280, engineDraw(2), panel, 0, -0.055, 0.012);
    for (const mx of [-0.26, 0.26]) {
      for (let k = 0; k < 5; k += 1) {
        for (const bx of [mx - 0.11, mx + 0.11]) this.box(0.014, 0.014, 0.01, M.knob, bx, -0.07 + k * 0.035, 0.012, panel);
      }
    }
    this.box(0.56, 0.06, 0.24, M.glare, 0, yTop + 0.02, zP + 0.06);
    const glass = new THREE.Mesh(new THREE.PlaneGeometry(0.2, 0.16), new THREE.MeshBasicMaterial({ color: 0x9fe8b0, transparent: true, opacity: 0.1, depthWrite: false, fog: false }));
    glass.position.set(0, yTop + 0.13, zP + 0.07);
    glass.rotation.x = -20 * DEG;
    R.add(glass);
    for (const sx of [-1, 1]) this.box(0.014, 0.17, 0.014, M.dark, sx * 0.105, yTop + 0.13, zP + 0.07).rotation.x = -20 * DEG;
    this.box(0.24, 0.014, 0.03, M.dark, 0, yTop + 0.215, zP + 0.04);
    for (const sx of [-1, 1]) {
      this.box(0.2, 0.04, 0.9, M.panel, sx * 0.34, e.y - 0.42, e.z - 0.05);
      this.box(0.05, 0.5, 1.2, M.wall, sx * 0.46, e.y - 0.62, e.z - 0.05);
    }
    this.box(0.8, 0.45, 0.1, M.panel, 0, e.y - 0.75, zP + 0.05);
    const stick = new THREE.Group();
    stick.position.set(0, e.y - 0.8, e.z - 0.3);
    R.add(stick);
    this.mesh(new THREE.CylinderGeometry(0.014, 0.018, 0.36, 10), M.black, 0, 0.18, 0, stick);
    this.mesh(new THREE.CapsuleGeometry(0.022, 0.06, 4, 10), M.black, 0, 0.39, 0, stick);
    this.yoke = stick;
    for (let i = 0; i < 2; i += 1) {
      const piv = new THREE.Group();
      piv.position.set(-0.34 + i * 0.045, e.y - 0.4, e.z - 0.12);
      R.add(piv);
      this.mesh(new THREE.BoxGeometry(0.02, 0.12, 0.03), M.dark, 0, 0.06, 0, piv);
      this.mesh(new THREE.CapsuleGeometry(0.02, 0.04, 4, 10), M.black, 0, 0.13, 0, piv).rotation.x = Math.PI / 2;
      this.throttles.push(piv);
      this.add(piv, 'throttle', 'THROTTLES · DRAG UP / DOWN');
    }
    {
      const piv = new THREE.Group();
      piv.position.set(-0.33, yTop - 0.14, zP + 0.02);
      R.add(piv);
      this.mesh(new THREE.BoxGeometry(0.012, 0.012, 0.08), M.chrome, 0, 0, 0.04, piv);
      this.mesh(new THREE.CylinderGeometry(0.025, 0.025, 0.02, 14), M.grip, 0, 0, 0.085, piv).rotation.x = Math.PI / 2;
      this.gearLever = piv;
      this.add(piv, 'gear', 'LANDING GEAR HANDLE');
    }
    {
      const hit = new THREE.MeshBasicMaterial({ visible: false });
      this.flapLever = this.mesh(new THREE.BoxGeometry(0.012, 0.05, 0.012), M.chrome, -0.27, e.y - 0.36, e.z - 0.29);
      this.add(this.mesh(new THREE.BoxGeometry(0.05, 0.05, 0.04), hit, -0.27, e.y - 0.37, e.z - 0.33), 'flapsUp', 'FLAPS · RETRACT');
      this.add(this.mesh(new THREE.BoxGeometry(0.05, 0.05, 0.04), hit, -0.27, e.y - 0.37, e.z - 0.25), 'flapsDown', 'FLAPS · EXTEND');
    }
    for (let i = 0; i < 2; i += 1) {
      const sw = new THREE.Group();
      sw.position.set(0.28 + i * 0.05, e.y - 0.39, e.z - 0.22);
      R.add(sw);
      this.mesh(new THREE.CylinderGeometry(0.005, 0.007, 0.04, 8), M.chrome, 0, 0.02, 0, sw);
      this.engineSwitches.push(sw);
      this.add(sw, 'engine', 'ENGINE START');
    }
    const k = new THREE.Group();
    k.position.set(0.3, e.y - 0.39, e.z - 0.1);
    R.add(k);
    this.mesh(new THREE.CylinderGeometry(0.022, 0.022, 0.025, 14), M.red, 0, 0, 0, k);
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
        const mm = mesh.material as THREE.MeshStandardMaterial;
        if (!mm.visible) return;
        if (on) {
          mesh.userData.baseMat = mesh.userData.baseMat ?? mm;
          const hl = (mesh.userData.baseMat as THREE.MeshStandardMaterial).clone();
          hl.emissive = new THREE.Color(0x2a7fa8);
          hl.emissiveMap = null;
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
    const fighter = this.kind === 'fighter';
    for (const t of this.throttles) t.rotation.x = -(fighter ? 10 : 25) * DEG - s.throttle * (fighter ? 40 : 50) * DEG;
    if (this.gearLever) this.gearLever.rotation.x = (s.gearDown ? -28 : 28) * DEG;
    if (this.flapLever) this.flapLever.rotation.x = fighter ? (s.flapsTarget > 0 ? 30 : -30) * DEG : (s.flapsTarget / 30) * 45 * DEG - 22 * DEG;
    for (const sw of this.engineSwitches) sw.rotation.x = s.engine === 'off' || s.engine === 'stopping' ? 30 * DEG : -30 * DEG;
    if (this.brakeKnob) this.brakeKnob.rotation.z = s.parkBrake ? 90 * DEG : 0;
    if (this.yoke) this.yoke.rotation.z = clamp(-s.roll, -60, 60) * DEG * 0.08;

    this.timer -= dt;
    if (this.timer > 0) return;
    this.timer = 1 / 10;
    for (const sc of this.screens) {
      sc.draw(sc.ctx, sc.canvas.width, sc.canvas.height, s);
      glassGlare(sc.ctx, 0, 0, sc.canvas.width, sc.canvas.height);
      sc.tex.needsUpdate = true;
    }
  }

  dispose(): void {
    this.root.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) m.geometry.dispose();
    });
    for (const s of this.screens) s.tex.dispose();
    this.root.removeFromParent();
  }
}
