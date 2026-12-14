import type { GameAction } from '../engine/Input';
import { Txt, el, onHold, onTap, stateClass, toggleClass } from './dom';

export interface TouchState {
  throttle: number;
  hasAfterburner: boolean;
  flapsTarget: number;
  gear: 'DN' | 'UP' | 'TRANS';
  engine: 'off' | 'starting' | 'running' | 'stopping';
  brakes: boolean;
  camera: string;
}

/**
 * On-screen controls for touch (no mouse needed): vertical throttle, FLAPS / GEAR / ENG /
 * CAM toggles, BRK hold button, PAUSE and SETTINGS. Every control stops propagation so
 * the canvas camera never moves while a control is in use.
 */
export class TouchControls {
  readonly root: HTMLElement;
  onThrottle: ((v: number) => void) | null = null;
  onAction: ((a: GameAction | 'settings') => void) | null = null;
  onBrake: ((down: boolean) => void) | null = null;

  private readonly track: HTMLElement;
  private readonly fill: HTMLElement;
  private readonly thumb: HTMLElement;
  private readonly abZone: HTMLElement;
  private readonly thrTxt: Txt;
  private readonly btn: Record<string, { b: HTMLElement; v: Txt }> = {};
  private dragging = -1;

  constructor(parent: HTMLElement) {
    this.root = el('div', 'touch', parent);

    // throttle
    const thr = el('div', 'tc-throttle panel', this.root);
    el('span', 'label', thr, 'THR');
    this.thrTxt = new Txt(el('span', 'num val', thr, '0'));
    this.track = el('div', 'track', thr);
    this.abZone = el('div', 'ab-zone', this.track);
    this.fill = el('div', 'fill', this.track);
    this.thumb = el('div', 'thumb', this.track);
    const setFromEvent = (ev: PointerEvent) => {
      const r = this.track.getBoundingClientRect();
      const v = 1 - (ev.clientY - r.top) / r.height;
      this.onThrottle?.(Math.min(1, Math.max(0, v)));
    };
    thr.addEventListener('pointerdown', (ev) => {
      ev.stopPropagation();
      ev.preventDefault();
      this.dragging = ev.pointerId;
      thr.setPointerCapture?.(ev.pointerId);
      setFromEvent(ev);
    });
    thr.addEventListener('pointermove', (ev) => {
      ev.stopPropagation();
      if (ev.pointerId === this.dragging) setFromEvent(ev);
    });
    const end = (ev: PointerEvent) => {
      ev.stopPropagation();
      if (ev.pointerId === this.dragging) this.dragging = -1;
    };
    thr.addEventListener('pointerup', end);
    thr.addEventListener('pointercancel', end);

    // right-hand cluster
    const grid = el('div', 'tc-buttons', this.root);
    const mk = (key: string, label: string, action?: GameAction): HTMLElement => {
      const b = el('button', 'btn', grid);
      b.type = 'button';
      el('span', '', b, label);
      const v = new Txt(el('span', 'v', b, ''));
      this.btn[key] = { b, v };
      if (action) onTap(b, () => this.onAction?.(action));
      return b;
    };
    mk('flaps', 'FLAPS', 'flaps');
    mk('gear', 'GEAR', 'gear');
    mk('eng', 'ENG', 'engine');
    mk('cam', 'CAM', 'camera');
    const brk = mk('brk', 'BRK');
    brk.classList.add('brk');
    onHold(brk, () => this.onBrake?.(true), () => this.onBrake?.(false));

    // top-right
    const top = el('div', 'tc-top', this.root);
    const pause = el('button', 'btn small', top, 'PAUSE');
    pause.type = 'button';
    onTap(pause, () => this.onAction?.('pause'));
    const set = el('button', 'btn small', top, 'SETTINGS');
    set.type = 'button';
    onTap(set, () => this.onAction?.('settings'));
  }

  setVisible(v: boolean): void {
    toggleClass(this.root, 'hidden', !v);
  }

  update(s: TouchState): void {
    const pct = Math.round(s.throttle * 100);
    this.thrTxt.set(String(pct));
    this.fill.style.height = `${pct}%`;
    this.thumb.style.bottom = `${pct}%`;
    toggleClass(this.abZone, 'hidden', !s.hasAfterburner);
    toggleClass(this.thumb, 'ab', s.hasAfterburner && s.throttle > 0.85);

    const f = this.btn.flaps;
    f.v.set(`${s.flapsTarget}`);
    stateClass(f.b, ['caution'], s.flapsTarget > 0 ? 'caution' : null);
    const g = this.btn.gear;
    g.v.set(s.gear);
    stateClass(g.b, ['on', 'caution'], s.gear === 'DN' ? 'on' : s.gear === 'TRANS' ? 'caution' : null);
    const e = this.btn.eng;
    e.v.set(s.engine === 'running' ? 'RUN' : s.engine === 'starting' ? 'START' : s.engine === 'stopping' ? 'STOP' : 'OFF');
    stateClass(e.b, ['on', 'caution'], s.engine === 'running' ? 'on' : s.engine === 'off' ? null : 'caution');
    const b = this.btn.brk;
    b.v.set(s.brakes ? 'ON' : 'HOLD');
    stateClass(b.b, ['warn'], s.brakes ? 'warn' : null);
    this.btn.cam.v.set(s.camera.toUpperCase());
  }
}
