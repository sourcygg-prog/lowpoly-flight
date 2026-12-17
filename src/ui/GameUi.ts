import * as THREE from 'three';
import type { Objective } from '../engine/Career';
import { DEG, wrap360 } from '../engine/math';
import { Txt, el, hiDpiCanvas, toggleClass } from './dom';

/**
 * Game-style overlay on top of the avionics HUD, modelled on modern flight sims:
 *  - compass rose top left with the bearing to the current target
 *  - objectives panel top right (career jobs, free-flight hints)
 *  - a marker in the 3D world over the current target, pinned to the screen edge when
 *    the target is off screen
 */

export interface UiTarget {
  /** three.js world position */
  x: number;
  y: number;
  z: number;
  label: string;
}

const _v = new THREE.Vector3();
const _cam = new THREE.Vector3();
const _fwd = new THREE.Vector3();

export class FlightUi {
  readonly root: HTMLElement;
  private readonly compass: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly tgtName: Txt;
  private readonly tgtDist: Txt;
  private readonly obj: HTMLElement;
  private readonly objTitle: Txt;
  private readonly objList: HTMLElement;
  private readonly objFoot: Txt;
  private readonly marker: HTMLElement;
  private readonly mLabel: Txt;
  private readonly mDist: Txt;
  private objKey = '';

  constructor(parent: HTMLElement) {
    this.root = el('div', 'gui', parent);
    const c = el('div', 'gui-compass', this.root);
    this.compass = el('canvas', '', c);
    const info = el('div', 'gui-target', c);
    this.tgtName = new Txt(el('div', 'name', info, ''));
    this.tgtDist = new Txt(el('div', 'num dist', info, ''));
    this.ctx = hiDpiCanvas(this.compass);

    this.obj = el('div', 'gui-obj hidden', this.root);
    this.objTitle = new Txt(el('div', 'title', this.obj, ''));
    this.objList = el('div', 'list', this.obj);
    this.objFoot = new Txt(el('div', 'foot num', this.obj, ''));

    this.marker = el('div', 'gui-marker hidden', this.root);
    el('div', 'diamond', this.marker);
    const t = el('div', 'txt', this.marker);
    this.mLabel = new Txt(el('div', 'lbl', t, ''));
    this.mDist = new Txt(el('div', 'num', t, ''));
  }

  setVisible(v: boolean): void {
    toggleClass(this.root, 'hidden', !v);
  }

  setObjectives(title: string | null, items: Objective[], foot = ''): void {
    toggleClass(this.obj, 'hidden', title === null);
    if (title === null) return;
    this.objTitle.set(title);
    this.objFoot.set(foot);
    toggleClass(this.objFoot.node, 'hidden', !foot);
    const key = items.map((o) => `${o.state}:${o.text}`).join('|');
    if (key === this.objKey) return;
    this.objKey = key;
    this.objList.replaceChildren();
    for (const o of items) {
      const r = el('div', `item ${o.state}`, this.objList);
      el('span', 'box', r, o.state === 'done' ? '✓' : o.state === 'failed' ? '✕' : '');
      el('span', 'text', r, o.text);
    }
  }

  update(hdg: number, camera: THREE.PerspectiveCamera, aircraft: THREE.Vector3, target: UiTarget | null, w: number, h: number): void {
    let brg = -1;
    let dist = 0;
    if (target) {
      const dx = target.x - aircraft.x;
      const dz = target.z - aircraft.z;
      brg = wrap360(Math.atan2(dx, -dz) / DEG);
      dist = Math.hypot(dx, dz);
      this.tgtName.set(target.label);
      this.tgtDist.set(dist >= 10000 ? `${(dist / 1000).toFixed(0)} KM` : `${(dist / 1000).toFixed(1)} KM`);
    } else {
      this.tgtName.set('');
      this.tgtDist.set('');
    }
    this.drawCompass(hdg, brg);
    this.placeMarker(camera, target, dist, w, h);
  }

  private placeMarker(camera: THREE.PerspectiveCamera, target: UiTarget | null, dist: number, w: number, h: number): void {
    if (!target || dist < 250) {
      toggleClass(this.marker, 'hidden', true);
      return;
    }
    camera.getWorldPosition(_cam);
    camera.getWorldDirection(_fwd);
    _v.set(target.x, target.y, target.z);
    const behind = _v.clone().sub(_cam).dot(_fwd) < 0;
    _v.project(camera);
    let x = _v.x;
    let y = _v.y;
    if (behind) {
      x = -x;
      y = -y;
    }
    const m = 0.9;
    const off = behind || Math.abs(x) > m || Math.abs(y) > m;
    if (off) {
      const k = m / Math.max(Math.abs(x), Math.abs(y), 1e-3);
      x *= k;
      y *= k;
    }
    const px = (x * 0.5 + 0.5) * w;
    const py = (-y * 0.5 + 0.5) * h;
    this.marker.style.transform = `translate(${px.toFixed(1)}px, ${py.toFixed(1)}px)`;
    toggleClass(this.marker, 'edge', off);
    this.mLabel.set(target.label);
    this.mDist.set(dist >= 10000 ? `${(dist / 1000).toFixed(0)} km` : `${(dist / 1000).toFixed(1)} km`);
    toggleClass(this.marker, 'hidden', false);
  }

  private drawCompass(hdg: number, brg: number): void {
    const ctx = this.ctx;
    const w = this.compass.clientWidth;
    const h = this.compass.clientHeight;
    const cx = w / 2;
    const cy = h / 2;
    const R = Math.min(w, h) / 2 - 3;
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = 'rgba(12, 16, 22, 0.72)';
    ctx.beginPath();
    ctx.arc(cx, cy, R, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.22)';
    ctx.lineWidth = 1;
    ctx.stroke();

    // rose turns so the current heading is at the top
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(-hdg * DEG);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (let d = 0; d < 360; d += 10) {
      const a = d * DEG;
      const major = d % 30 === 0;
      const r0 = R - (major ? 10 : 6);
      ctx.strokeStyle = major ? 'rgba(255,255,255,0.85)' : 'rgba(255,255,255,0.4)';
      ctx.lineWidth = major ? 1.5 : 1;
      ctx.beginPath();
      ctx.moveTo(Math.sin(a) * r0, -Math.cos(a) * r0);
      ctx.lineTo(Math.sin(a) * (R - 2), -Math.cos(a) * (R - 2));
      ctx.stroke();
      if (major) {
        const lbl = d === 0 ? 'N' : d === 90 ? 'E' : d === 180 ? 'S' : d === 270 ? 'W' : String(d / 10);
        ctx.save();
        ctx.translate(Math.sin(a) * (R - 22), -Math.cos(a) * (R - 22));
        ctx.rotate(a);
        ctx.fillStyle = d === 0 ? '#ff6b5a' : lbl.length === 1 ? '#ffffff' : 'rgba(255,255,255,0.6)';
        ctx.font = `${lbl.length === 1 ? 700 : 500} ${lbl.length === 1 ? 13 : 10}px system-ui, sans-serif`;
        ctx.fillText(lbl, 0, 0);
        ctx.restore();
      }
    }
    // target bearing: diamond on the ring
    if (brg >= 0) {
      const a = brg * DEG;
      ctx.save();
      ctx.translate(Math.sin(a) * (R - 4), -Math.cos(a) * (R - 4));
      ctx.rotate(a);
      ctx.fillStyle = '#4fd1ff';
      ctx.beginPath();
      ctx.moveTo(0, -7);
      ctx.lineTo(6, 0);
      ctx.lineTo(0, 7);
      ctx.lineTo(-6, 0);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
      // line from the centre toward the target
      ctx.strokeStyle = 'rgba(79, 209, 255, 0.55)';
      ctx.setLineDash([3, 4]);
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(Math.sin(a) * (R - 14), -Math.cos(a) * (R - 14));
      ctx.stroke();
      ctx.setLineDash([]);
    }
    ctx.restore();

    // fixed lubber line and aircraft symbol
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.moveTo(cx, cy - R - 1);
    ctx.lineTo(cx - 6, cy - R - 9 + 14);
    ctx.lineTo(cx + 6, cy - R - 9 + 14);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(cx, cy - 10);
    ctx.lineTo(cx, cy + 10);
    ctx.moveTo(cx - 10, cy + 1);
    ctx.lineTo(cx + 10, cy + 1);
    ctx.moveTo(cx - 4, cy + 9);
    ctx.lineTo(cx + 4, cy + 9);
    ctx.stroke();
    ctx.fillStyle = '#ffffff';
    ctx.font = '600 12px ui-monospace, Menlo, Consolas, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const hh = Math.round(wrap360(hdg)) % 360;
    ctx.fillText(String(hh === 0 ? 360 : hh).padStart(3, '0'), cx, cy + 26);
  }
}
