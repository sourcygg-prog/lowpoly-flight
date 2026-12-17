import type { EngineState } from '../engine/FlightPhysics';
import { DEG, clamp, wrap360 } from '../engine/math';
import { Txt, el, hiDpiCanvas, isolate, onTap, stateClass, toggleClass } from './dom';

export interface HudState {
  ias: number; // kt
  gs: number; // kt
  mach: number;
  alt: number; // ft MSL
  agl: number; // ft
  groundAlt: number; // ft MSL of the ground below
  vsi: number; // fpm
  hdg: number; // deg
  pitch: number; // deg
  roll: number; // deg, right wing down positive
  alpha: number; // deg
  beta: number; // deg
  g: number;
  throttle: number; // 0..1
  afterburner: number; // 0..1
  hasAfterburner: boolean;
  flaps: number; // deg
  flapsTarget: number;
  gear: 'DN' | 'UP' | 'TRANS';
  brakes: boolean;
  engine: EngineState;
  stallKt: number;
  vneKt: number;
  stallWarning: boolean;
  pullUp: boolean;
  gearWarning: boolean;
  overspeed: boolean;
  engineHint: boolean;
  nav: { id: string; name: string; designator: string; elevFt: number; brg: number; dstNm: number; auto: boolean };
}

const GREEN = '#22C55E';
const AMBER = '#F59E0B';
const RED = '#EF4444';
const TEXT = '#E8ECEF';
const LABEL = '#8B949E';
const MONO = 'ui-monospace, "SF Mono", SFMono-Regular, Menlo, Consolas, monospace';

const wrap180 = (d: number) => ((((d + 180) % 360) + 360) % 360) - 180;

/** Avionics HUD. DOM for numeric readouts (tabular mono), 2D canvas for tapes and attitude. */
export class Hud {
  readonly root: HTMLElement;
  onNavTap: (() => void) | null = null;

  private readonly hdgCtx: CanvasRenderingContext2D;
  private readonly spdCtx: CanvasRenderingContext2D;
  private readonly altCtx: CanvasRenderingContext2D;
  private readonly attCtx: CanvasRenderingContext2D;
  private readonly hdgCanvas: HTMLCanvasElement;
  private readonly spdCanvas: HTMLCanvasElement;
  private readonly altCanvas: HTMLCanvasElement;
  private readonly attCanvas: HTMLCanvasElement;

  private readonly t = {} as Record<string, Txt>;
  private readonly cells = {} as Record<string, HTMLElement>;
  private readonly warn = {} as Record<string, HTMLElement>;
  private readonly msg: HTMLElement;
  private readonly msgTxt: Txt;
  private readonly navAuto: HTMLElement;
  private readonly aglFoot: HTMLElement;
  private readonly machFoot: HTMLElement;
  private msgUntil = 0;
  private time = 0;

  constructor(parent: HTMLElement) {
    this.root = el('div', 'hud', parent);

    // heading tape
    const hdg = el('div', 'hud-heading panel', this.root);
    this.hdgCanvas = el('canvas', '', hdg);
    const hr = el('div', 'readout', hdg);
    el('span', 'label', hr, 'HDG');
    this.t.hdg = new Txt(el('span', 'num', hr, '000'));

    // speed tape
    const spd = el('div', 'tape tape-speed panel', this.root);
    this.spdCanvas = el('canvas', '', spd);
    el('div', 'head label', spd, 'IAS');
    const sr = el('div', 'readout', spd);
    this.t.ias = new Txt(el('span', 'num', sr, '0'));
    this.machFoot = el('div', 'foot', spd);
    el('span', 'label', this.machFoot, 'M');
    this.t.mach = new Txt(el('span', 'num', this.machFoot, '.00'));

    // altitude tape
    const alt = el('div', 'tape tape-alt panel', this.root);
    this.altCanvas = el('canvas', '', alt);
    el('div', 'head label', alt, 'ALT');
    const ar = el('div', 'readout', alt);
    this.t.alt = new Txt(el('span', 'num', ar, '0'));
    this.aglFoot = el('div', 'foot', alt);
    el('span', 'label', this.aglFoot, 'AGL');
    this.t.agl = new Txt(el('span', 'num', this.aglFoot, '0'));

    const vsi = el('div', 'hud-vsi panel', this.root);
    el('span', 'label', vsi, 'VSI');
    this.t.vsi = new Txt(el('span', 'num', vsi, '0'));
    const gs = el('div', 'hud-gs panel', this.root);
    el('span', 'label', gs, 'GS');
    this.t.gs = new Txt(el('span', 'num', gs, '0'));

    // attitude
    this.attCanvas = el('canvas', 'hud-attitude', this.root);

    // nav
    const nav = el('div', 'hud-nav panel', this.root);
    const r1 = el('div', 'row', nav);
    const idp = el('div', 'pair', r1);
    el('span', 'label', idp, 'NAV');
    this.t.navId = new Txt(el('span', 'num id', idp, '----'));
    this.navAuto = el('span', 'tag', r1, 'NEAREST');
    this.t.navName = new Txt(el('div', 'name', nav, ''));
    const r2 = el('div', 'row', nav);
    const brg = el('div', 'pair', r2);
    el('span', 'label', brg, 'BRG');
    this.t.brg = new Txt(el('span', 'num', brg, '000'));
    const dst = el('div', 'pair', r2);
    el('span', 'label', dst, 'DST');
    this.t.dst = new Txt(el('span', 'num', dst, '0.0'));
    el('span', 'label', dst, 'NM');
    const r3 = el('div', 'row', nav);
    const rw = el('div', 'pair', r3);
    el('span', 'label', rw, 'RWY');
    this.t.rwy = new Txt(el('span', 'num', rw, '--/--'));
    const ev = el('div', 'pair', r3);
    el('span', 'label', ev, 'ELEV');
    this.t.elev = new Txt(el('span', 'num', ev, '0'));
    onTap(nav, () => this.onNavTap?.());

    // status strip
    const status = el('div', 'hud-status panel', this.root);
    isolate(status);
    const cell = (key: string, label: string, cls = '') => {
      const c = el('div', `cell ${cls}`, status);
      el('span', 'label', c, label);
      this.t[key] = new Txt(el('span', 'num', c, '--'));
      this.cells[key] = c;
    };
    cell('spd', 'SPD', 'c-compact c-tape');
    cell('altc', 'ALT', 'c-compact c-tape');
    cell('vs', 'V/S', 'c-compact c-tape');
    cell('hdgc', 'HDG', 'c-compact');
    cell('thr', 'THR');
    cell('ab', 'AB');
    cell('flaps', 'FLAPS');
    cell('gear', 'GEAR');
    cell('brk', 'BRK');
    cell('eng', 'ENG');
    cell('aoa', 'AOA', 'c-full');
    cell('g', 'G', 'c-full');

    // warnings
    const w = el('div', 'hud-warn', this.root);
    this.warn.stall = el('div', 'warn-box hidden', w, 'STALL');
    this.warn.pullUp = el('div', 'warn-box hidden', w, 'PULL UP');
    this.warn.overspeed = el('div', 'warn-box caution hidden', w, 'OVERSPEED');
    this.warn.gear = el('div', 'warn-box caution hidden', w, 'GEAR');
    this.warn.eng = el('div', 'warn-box advisory hidden', w, 'ENG OFF  [I]');

    this.msg = el('div', 'hud-msg panel hidden', this.root);
    this.msgTxt = new Txt(this.msg);

    this.hdgCtx = hiDpiCanvas(this.hdgCanvas);
    this.spdCtx = hiDpiCanvas(this.spdCanvas);
    this.altCtx = hiDpiCanvas(this.altCanvas);
    this.attCtx = hiDpiCanvas(this.attCanvas);
  }

  /**
   * full: all avionics; compact: one instrument strip at the bottom (default, like the
   * flight sims); cockpit: nothing but warnings, the 3D panel has the instruments;
   * hud: fighter cockpit, warnings plus the green attitude HUD.
   */
  setLayout(layout: 'full' | 'compact' | 'cockpit' | 'hud'): void {
    for (const l of ['full', 'compact', 'cockpit', 'hud']) toggleClass(this.root, `lay-${l}`, l === layout);
  }

  setVisible(v: boolean): void {
    toggleClass(this.root, 'hidden', !v);
  }

  setAfterburnerCell(visible: boolean): void {
    toggleClass(this.cells.ab, 'hidden', !visible);
  }

  flash(text: string, level: 'info' | 'caution' | 'warn', seconds = 4): void {
    this.msgTxt.set(text);
    this.msg.style.color = level === 'warn' ? RED : level === 'caution' ? AMBER : GREEN;
    this.msg.style.borderColor = level === 'warn' ? RED : level === 'caution' ? AMBER : 'rgba(255,255,255,0.14)';
    toggleClass(this.msg, 'hidden', false);
    this.msgUntil = this.time + seconds;
  }

  update(s: HudState, dt: number): void {
    this.time += dt;
    if (this.time > this.msgUntil) toggleClass(this.msg, 'hidden', true);

    const hdg = Math.round(wrap360(s.hdg)) % 360;
    this.t.hdg.set(String(hdg === 0 ? 360 : hdg).padStart(3, '0'));
    this.t.ias.set(String(Math.max(0, Math.round(s.ias))));
    this.t.mach.set(s.mach.toFixed(2).replace(/^0/, ''));
    toggleClass(this.machFoot, 'hidden', s.mach < 0.3);
    this.t.alt.set(String(Math.round(s.alt / 10) * 10));
    this.t.agl.set(String(Math.max(0, Math.round(s.agl))));
    toggleClass(this.aglFoot, 'hidden', s.agl > 2500);
    const vsi = Math.round(s.vsi / 10) * 10;
    this.t.vsi.set(`${vsi > 0 ? '+' : vsi < 0 ? '-' : ' '}${Math.abs(vsi)}`);
    this.t.gs.set(String(Math.round(s.gs)));

    // nav
    this.t.navId.set(s.nav.id);
    this.t.navName.set(s.nav.name);
    this.t.brg.set(String(Math.round(wrap360(s.nav.brg)) % 360).padStart(3, '0'));
    this.t.dst.set(s.nav.dstNm < 100 ? s.nav.dstNm.toFixed(1) : String(Math.round(s.nav.dstNm)));
    this.t.rwy.set(s.nav.designator);
    this.t.elev.set(String(Math.round(s.nav.elevFt)));
    toggleClass(this.navAuto, 'hidden', !s.nav.auto);

    // status strip
    this.t.thr.set(`${String(Math.round(s.throttle * 100)).padStart(3, ' ')}%`);
    stateClass(this.cells.thr, ['caution'], s.hasAfterburner && s.throttle > 0.85 ? 'caution' : null);
    this.t.ab.set(s.afterburner > 0.05 ? 'ON' : 'OFF');
    stateClass(this.cells.ab, ['caution', 'off'], s.afterburner > 0.05 ? 'caution' : 'off');
    const fl = Math.round(s.flaps);
    this.t.flaps.set(fl === s.flapsTarget ? String(fl) : `${fl}>${s.flapsTarget}`);
    stateClass(this.cells.flaps, ['caution', 'off'], s.flaps > 0.5 || s.flapsTarget > 0 ? 'caution' : 'off');
    this.t.gear.set(s.gear);
    stateClass(this.cells.gear, ['on', 'caution', 'off'], s.gear === 'DN' ? 'on' : s.gear === 'TRANS' ? 'caution' : 'off');
    this.t.brk.set(s.brakes ? 'ON' : 'OFF');
    stateClass(this.cells.brk, ['warn', 'off'], s.brakes ? 'warn' : 'off');
    const eng = s.engine === 'running' ? 'RUN' : s.engine === 'starting' ? 'START' : s.engine === 'stopping' ? 'STOP' : 'OFF';
    this.t.eng.set(eng);
    stateClass(this.cells.eng, ['on', 'caution', 'off'], eng === 'RUN' ? 'on' : eng === 'OFF' ? 'off' : 'caution');
    this.t.aoa.set(s.alpha.toFixed(1));
    stateClass(this.cells.aoa, ['warn'], s.stallWarning ? 'warn' : null);
    this.t.g.set(s.g.toFixed(1));
    this.t.spd.set(String(Math.max(0, Math.round(s.ias))));
    this.t.altc.set(String(Math.round(s.alt / 10) * 10));
    this.t.vs.set(`${vsi > 0 ? '+' : ''}${vsi}`);
    this.t.hdgc.set(String(hdg === 0 ? 360 : hdg).padStart(3, '0'));

    toggleClass(this.warn.stall, 'hidden', !s.stallWarning);
    toggleClass(this.warn.pullUp, 'hidden', !s.pullUp);
    toggleClass(this.warn.overspeed, 'hidden', !s.overspeed);
    toggleClass(this.warn.gear, 'hidden', !s.gearWarning);
    toggleClass(this.warn.eng, 'hidden', !s.engineHint);

    this.drawHeading(s);
    this.drawSpeed(s);
    this.drawAltitude(s);
    this.drawAttitude(s);
  }

  // ---------------------------------------------------------------- drawing
  private drawHeading(s: HudState): void {
    const ctx = this.hdgCtx;
    const w = this.hdgCanvas.clientWidth;
    const h = this.hdgCanvas.clientHeight;
    ctx.clearRect(0, 0, w, h);
    const cx = w / 2;
    const ppd = 4;
    ctx.strokeStyle = TEXT;
    ctx.fillStyle = TEXT;
    ctx.lineWidth = 1;
    ctx.font = `500 11px ${MONO}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    const start = Math.floor((s.hdg - 50) / 5) * 5;
    ctx.beginPath();
    for (let d = start; d <= s.hdg + 50; d += 5) {
      const x = Math.round(cx + (d - s.hdg) * ppd) + 0.5;
      const major = ((d % 10) + 10) % 10 === 0;
      ctx.moveTo(x, 0);
      ctx.lineTo(x, major ? 9 : 5);
      if (major) {
        const v = wrap360(d);
        const lbl = v === 0 ? 'N' : v === 90 ? 'E' : v === 180 ? 'S' : v === 270 ? 'W' : String(v / 10).padStart(2, '0');
        ctx.fillStyle = lbl.length === 1 ? TEXT : LABEL;
        ctx.fillText(lbl, x, 12);
      }
    }
    ctx.globalAlpha = 0.75;
    ctx.stroke();
    ctx.globalAlpha = 1;
    // lubber line
    ctx.strokeStyle = TEXT;
    ctx.beginPath();
    ctx.moveTo(cx + 0.5, 0);
    ctx.lineTo(cx + 0.5, 14);
    ctx.stroke();
    // bearing bug to the nav target
    const off = clamp(wrap180(s.nav.brg - s.hdg) * ppd, -cx + 6, cx - 6);
    ctx.fillStyle = GREEN;
    ctx.beginPath();
    ctx.moveTo(cx + off - 5, 0);
    ctx.lineTo(cx + off + 5, 0);
    ctx.lineTo(cx + off, 7);
    ctx.closePath();
    ctx.fill();
  }

  private drawSpeed(s: HudState): void {
    const ctx = this.spdCtx;
    const w = this.spdCanvas.clientWidth;
    const h = this.spdCanvas.clientHeight;
    ctx.clearRect(0, 0, w, h);
    const cy = h / 2;
    const ppk = 3;
    const y = (v: number) => cy - (v - s.ias) * ppk;
    // stall / overspeed bands
    ctx.fillStyle = RED;
    const ys = y(s.stallKt);
    if (ys > 0) ctx.fillRect(w - 5, Math.max(0, ys), 4, h);
    ctx.fillStyle = AMBER;
    const ya = y(s.stallKt * 1.15);
    if (ya < h && ys > 0) ctx.fillRect(w - 5, Math.max(0, ya), 4, Math.max(0, Math.min(ys, h) - Math.max(0, ya)));
    ctx.fillStyle = RED;
    const yv = y(s.vneKt);
    if (yv > 0) ctx.fillRect(w - 5, 0, 4, Math.min(h, yv));

    ctx.strokeStyle = TEXT;
    ctx.fillStyle = TEXT;
    ctx.lineWidth = 1;
    ctx.font = `500 12px ${MONO}`;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    ctx.beginPath();
    const lo = Math.max(0, Math.floor((s.ias - h / 2 / ppk) / 10) * 10);
    for (let v = lo; v <= s.ias + h / 2 / ppk; v += 10) {
      const yy = Math.round(y(v)) + 0.5;
      const major = v % 20 === 0;
      ctx.moveTo(w - 8 - (major ? 8 : 4), yy);
      ctx.lineTo(w - 8, yy);
      if (major && Math.abs(yy - cy) > 20 && yy > 26 && yy < h - 26) ctx.fillText(String(v), w - 20, yy);
    }
    ctx.globalAlpha = 0.75;
    ctx.stroke();
    ctx.globalAlpha = 1;
  }

  private drawAltitude(s: HudState): void {
    const ctx = this.altCtx;
    const w = this.altCanvas.clientWidth;
    const h = this.altCanvas.clientHeight;
    ctx.clearRect(0, 0, w, h);
    const cy = h / 2;
    const ppf = 0.3;
    const y = (v: number) => cy - (v - s.alt) * ppf;
    // ground
    const yg = y(s.groundAlt);
    if (yg < h) {
      ctx.fillStyle = 'rgba(245, 158, 11, 0.14)';
      ctx.fillRect(0, Math.max(0, yg), w, h);
      ctx.strokeStyle = AMBER;
      ctx.beginPath();
      ctx.moveTo(0, Math.round(yg) + 0.5);
      ctx.lineTo(w, Math.round(yg) + 0.5);
      ctx.stroke();
    }
    ctx.strokeStyle = TEXT;
    ctx.fillStyle = TEXT;
    ctx.lineWidth = 1;
    ctx.font = `500 12px ${MONO}`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.beginPath();
    const span = h / 2 / ppf;
    const lo = Math.floor((s.alt - span) / 20) * 20;
    for (let v = lo; v <= s.alt + span; v += 20) {
      const yy = Math.round(y(v)) + 0.5;
      const major = v % 100 === 0;
      ctx.moveTo(6, yy);
      ctx.lineTo(6 + (major ? 8 : 4), yy);
      if (major && Math.abs(yy - cy) > 20 && yy > 26 && yy < h - 26) ctx.fillText(String(v), 18, yy);
    }
    ctx.globalAlpha = 0.75;
    ctx.stroke();
    ctx.globalAlpha = 1;
    // vertical speed trend (6 s) on the left edge
    const trend = clamp((s.vsi / 60) * 6 * ppf, -cy + 4, cy - 4);
    if (Math.abs(trend) > 2) {
      ctx.strokeStyle = GREEN;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(2, cy);
      ctx.lineTo(2, cy - trend);
      ctx.stroke();
    }
  }

  private drawAttitude(s: HudState): void {
    const ctx = this.attCtx;
    const w = this.attCanvas.clientWidth;
    const h = this.attCanvas.clientHeight;
    ctx.clearRect(0, 0, w, h);
    const cx = w / 2;
    const cy = h / 2;
    const ppd = 7;
    const half = Math.min(w, h) * 0.36;

    ctx.save();
    ctx.beginPath();
    ctx.rect(cx - half, cy - half, half * 2, half * 2);
    ctx.clip();
    ctx.translate(cx, cy);
    ctx.rotate(-s.roll * DEG);
    const off = s.pitch * ppd;
    ctx.strokeStyle = GREEN;
    ctx.fillStyle = GREEN;
    ctx.lineWidth = 1.5;
    // horizon
    ctx.beginPath();
    ctx.moveTo(-half * 1.6, off);
    ctx.lineTo(-34, off);
    ctx.moveTo(34, off);
    ctx.lineTo(half * 1.6, off);
    ctx.stroke();
    // pitch ladder
    ctx.font = `500 11px ${MONO}`;
    ctx.textBaseline = 'middle';
    const pMin = Math.ceil((s.pitch - 30) / 5) * 5;
    for (let p = pMin; p <= s.pitch + 30; p += 5) {
      if (p === 0 || p < -90 || p > 90) continue;
      const yy = off - p * ppd;
      const major = p % 10 === 0;
      const hw = major ? 58 : 30;
      const tick = p > 0 ? 6 : -6;
      ctx.setLineDash(p < 0 ? [6, 5] : []);
      ctx.beginPath();
      ctx.moveTo(-hw, yy + tick);
      ctx.lineTo(-hw, yy);
      ctx.lineTo(-22, yy);
      ctx.moveTo(22, yy);
      ctx.lineTo(hw, yy);
      ctx.lineTo(hw, yy + tick);
      ctx.stroke();
      if (major) {
        ctx.textAlign = 'right';
        ctx.fillText(String(Math.abs(p)), -hw - 6, yy);
        ctx.textAlign = 'left';
        ctx.fillText(String(Math.abs(p)), hw + 6, yy);
      }
    }
    ctx.setLineDash([]);
    ctx.restore();

    // roll scale (fixed) with moving pointer
    ctx.strokeStyle = GREEN;
    ctx.fillStyle = GREEN;
    ctx.lineWidth = 1.5;
    const R = half + 8;
    ctx.beginPath();
    ctx.arc(cx, cy, R, (-90 - 60) * DEG, (-90 + 60) * DEG);
    ctx.stroke();
    for (const a of [-60, -45, -30, -20, -10, 0, 10, 20, 30, 45, 60]) {
      const len = a % 30 === 0 ? 10 : 6;
      const rad = (-90 + a) * DEG;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(rad) * R, cy + Math.sin(rad) * R);
      ctx.lineTo(cx + Math.cos(rad) * (R + len), cy + Math.sin(rad) * (R + len));
      ctx.stroke();
    }
    const pr = (-90 - clamp(s.roll, -70, 70)) * DEG;
    const px = cx + Math.cos(pr) * (R - 2);
    const py = cy + Math.sin(pr) * (R - 2);
    ctx.save();
    ctx.translate(px, py);
    ctx.rotate(pr + Math.PI / 2);
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(-6, 10);
    ctx.lineTo(6, 10);
    ctx.closePath();
    ctx.fill();
    ctx.restore();

    // fixed aircraft reference (waterline symbol)
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(cx - 34, cy);
    ctx.lineTo(cx - 16, cy);
    ctx.lineTo(cx - 8, cy + 8);
    ctx.lineTo(cx, cy);
    ctx.lineTo(cx + 8, cy + 8);
    ctx.lineTo(cx + 16, cy);
    ctx.lineTo(cx + 34, cy);
    ctx.stroke();

    // flight path marker
    if (s.ias > 20) {
      const fx = cx + clamp(s.beta, -14, 14) * ppd;
      const fy = cy + clamp(s.alpha, -14, 20) * ppd;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(fx, fy, 6, 0, Math.PI * 2);
      ctx.moveTo(fx - 6, fy);
      ctx.lineTo(fx - 16, fy);
      ctx.moveTo(fx + 6, fy);
      ctx.lineTo(fx + 16, fy);
      ctx.moveTo(fx, fy - 6);
      ctx.lineTo(fx, fy - 13);
      ctx.stroke();
    }
  }
}
