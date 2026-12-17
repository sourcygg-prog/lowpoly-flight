import { AIRCRAFT, type AircraftId } from '../engine/AircraftConfig';
import type { Quality } from '../engine/Atmosphere';
import type { SettingsData } from '../engine/Settings';
import type { Airport } from '../engine/World';
import { M_TO_FT } from '../engine/math';
import { el, isolate, onTap, toggleClass } from './dom';

export interface MenuHandlers {
  resume(): void;
  reset(): void;
  aircraft(id: AircraftId): void;
  airport(id: string): void;
  sensitivity(v: number): void;
  invertPitch(v: boolean): void;
  photos(v: boolean): void;
  quality(q: Quality): void;
  volume(v: number): void;
  home(): void;
  multiplayer(): void;
  leaveServer(): void;
}

/** Shown in the pause menu while on a private server. */
export interface MenuServerInfo {
  code: string;
  players: number;
  host: boolean;
}

const KEYS: [string, string][] = [
  ['W S / UP DOWN', 'PITCH'],
  ['A D / LEFT RIGHT', 'ROLL'],
  ['Q E', 'YAW / STEER'],
  ['SHIFT CTRL (+ -)', 'THROTTLE'],
  ['F', 'FLAPS 0/15/30'],
  ['B (HOLD)', 'BRAKES'],
  ['I', 'ENGINE START/STOP'],
  ['G', 'GEAR'],
  ['C', 'CAMERA'],
  ['N', 'NAV TARGET'],
  ['R', 'RESET FLIGHT'],
  ['P / ESC', 'PAUSE'],
];

/** Pause / settings dialog. */
export class Menu {
  readonly root: HTMLElement;
  private readonly body: HTMLElement;
  private readonly h: MenuHandlers;
  private open_ = false;
  private headTitle!: HTMLElement;
  private resetBtn!: HTMLButtonElement;
  private resumeBtn!: HTMLButtonElement;

  constructor(parent: HTMLElement, handlers: MenuHandlers) {
    this.h = handlers;
    this.root = el('div', 'scrim hidden', parent);
    isolate(this.root);
    const dlg = el('div', 'dialog', this.root);
    const head = el('header', '', dlg);
    el('span', 'title', head, 'PAUSED');
    const resume = el('button', 'btn small primary', head, 'RESUME');
    resume.type = 'button';
    onTap(resume, () => this.h.resume());
    this.body = el('div', 'body', dlg);
    const foot = el('footer', '', dlg);
    const home = el('button', 'btn small', foot, 'HOME');
    home.type = 'button';
    onTap(home, () => this.h.home());
    this.headTitle = head.querySelector('.title') as HTMLElement;
    el('span', 'label', foot, 'P / ESC');
    const reset = el('button', 'btn small', foot, 'RESET FLIGHT');
    reset.type = 'button';
    onTap(reset, () => this.h.reset());
    this.resetBtn = reset;
    this.resumeBtn = resume;
  }

  get isOpen(): boolean {
    return this.open_;
  }

  /** @param flying false when opened from the home screen (settings only) */
  open(s: SettingsData, airports: Airport[], city = '', credit = '', server: MenuServerInfo | null = null, flying = true): void {
    this.open_ = true;
    this.headTitle.textContent = flying ? (server ? 'MENU' : 'PAUSED') : 'SETTINGS';
    this.resumeBtn.textContent = flying ? 'RESUME' : 'DONE';
    toggleClass(this.resetBtn, 'hidden', !flying);
    this.render(s, airports, city, credit, server, flying);
    toggleClass(this.root, 'hidden', false);
  }

  close(): void {
    this.open_ = false;
    toggleClass(this.root, 'hidden', true);
  }

  private render(s: SettingsData, airports: Airport[], city: string, credit: string, server: MenuServerInfo | null, flying: boolean): void {
    const b = this.body;
    b.replaceChildren();

    if (server) {
      const sec = el('div', 'section', b);
      const l = el('div', 'label', sec);
      el('span', '', l, 'PRIVATE SERVER');
      el('span', '', l, 'THE FLIGHT CONTINUES WHILE THIS MENU IS OPEN');
      const row = el('div', 'mp-row', sec);
      el('span', 'num mp-code', row, server.code);
      el('span', 'label', row, `${server.players} / 8 PLAYERS${server.host ? ' · YOU ARE HOST' : ''}`);
      const mp = el('button', 'btn small', row, 'FRIENDS + INVITES');
      mp.type = 'button';
      onTap(mp, () => this.h.multiplayer());
      const lv = el('button', 'btn small', row, server.host ? 'CLOSE SERVER' : 'LEAVE');
      lv.type = 'button';
      onTap(lv, () => this.h.leaveServer());
    }

    // aircraft
    const secA = el('div', 'section', b);
    el('div', 'label', secA, 'AIRCRAFT');
    this.segmented(secA, (Object.keys(AIRCRAFT) as AircraftId[]).map((id) => [id, AIRCRAFT[id].short]), s.aircraft,
      (id) => this.h.aircraft(id as AircraftId));

    // spawn airport
    const secB = el('div', `section${flying ? '' : ' hidden'}`, b);
    const lb = el('div', 'label', secB);
    el('span', '', lb, 'SPAWN AIRPORT');
    el('span', '', lb, 'RWY  LENGTH  ELEV');
    const list = el('div', 'airport-list', secB);
    for (const ap of airports) {
      const row = el('div', `airport-row${ap.id === s.airportId ? ' sel' : ''}`, list);
      el('span', 'num id', row, ap.id);
      el('span', 'name', row, ap.name);
      el('span', 'num meta', row, ap.designator);
      el('span', 'num meta', row, `${Math.round(ap.runwayLength)} M`);
      el('span', 'num meta', row, `${Math.round(ap.elevation * M_TO_FT)} FT`);
      onTap(row, () => this.h.airport(ap.id));
    }
    if (city) {
      const row = el('div', `airport-row${s.airportId === 'AIR' ? ' sel' : ''}`, list);
      el('span', 'num id', row, 'AIR');
      el('span', 'name', row, `${city} air start`);
      el('span', 'num meta', row, '');
      el('span', 'num meta', row, '');
      el('span', 'num meta', row, '1500 AGL');
      onTap(row, () => this.h.airport('AIR'));
    }

    // handling
    const secC = el('div', 'section', b);
    const lc = el('div', 'label', secC);
    el('span', '', lc, 'CONTROL SENSITIVITY');
    const sv = el('span', 'num', lc, `${Math.round(s.sensitivity * 100)}%`);
    this.slider(secC, (s.sensitivity - 0.5) / 1.0, (f) => {
      const v = Math.round((0.5 + f) * 20) / 20;
      sv.textContent = `${Math.round(v * 100)}%`;
      this.h.sensitivity(v);
    });

    const secP = el('div', 'section', b);
    el('div', 'label', secP, 'PITCH KEYS');
    this.segmented(secP, [['normal', 'W = NOSE DOWN'], ['invert', 'W = NOSE UP']], s.invertPitch ? 'invert' : 'normal',
      (v) => this.h.invertPitch(v === 'invert'));

    // graphics
    const secD = el('div', 'section', b);
    el('div', 'label', secD, 'GRAPHICS');
    this.segmented(secD, [['low', 'LOW'], ['medium', 'MEDIUM'], ['high', 'HIGH']], s.quality,
      (q) => this.h.quality(q as Quality));
    el('div', 'label', secD, 'AERIAL PHOTOS');
    this.segmented(secD, [['on', 'ON'], ['off', 'OFF']], s.photos ? 'on' : 'off', (v) => this.h.photos(v === 'on'));

    // volume
    const secE = el('div', 'section', b);
    const le = el('div', 'label', secE);
    el('span', '', le, 'VOLUME');
    const vv = el('span', 'num', le, `${Math.round(s.volume * 100)}%`);
    this.slider(secE, s.volume, (f) => {
      const v = Math.round(f * 20) / 20;
      vv.textContent = `${Math.round(v * 100)}%`;
      this.h.volume(v);
    });

    // keys
    const secF = el('div', 'section', b);
    el('div', 'label', secF, 'KEYBOARD');
    const grid = el('div', 'keys', secF);
    for (const [k, a] of KEYS) {
      const row = el('div', 'k', grid);
      el('span', 'num', row, k);
      el('span', '', row, a);
    }
    if (credit) el('p', 'credit', b, credit);
  }

  private segmented(parent: HTMLElement, opts: [string, string][], sel: string, fn: (v: string) => void): void {
    const seg = el('div', 'seg', parent);
    const buttons: HTMLButtonElement[] = [];
    for (const [v, label] of opts) {
      const btn = el('button', v === sel ? 'sel' : '', seg, label);
      btn.type = 'button';
      buttons.push(btn);
      onTap(btn, () => {
        buttons.forEach((x) => toggleClass(x, 'sel', x === btn));
        fn(v);
      });
    }
  }

  private slider(parent: HTMLElement, value: number, fn: (v: number) => void): void {
    const s = el('div', 'slider', parent);
    el('div', 'rail', s);
    const fill = el('div', 'fillbar', s);
    const knob = el('div', 'knob', s);
    const set = (f: number) => {
      const c = Math.min(1, Math.max(0, f));
      fill.style.width = `${c * 100}%`;
      knob.style.left = `${c * 100}%`;
      return c;
    };
    set(value);
    let id = -1;
    const fromEvent = (ev: PointerEvent) => {
      const r = s.getBoundingClientRect();
      fn(set((ev.clientX - r.left) / r.width));
    };
    s.addEventListener('pointerdown', (ev) => {
      ev.stopPropagation();
      ev.preventDefault();
      id = ev.pointerId;
      s.setPointerCapture?.(ev.pointerId);
      fromEvent(ev);
    });
    s.addEventListener('pointermove', (ev) => {
      ev.stopPropagation();
      if (ev.pointerId === id) fromEvent(ev);
    });
    const end = (ev: PointerEvent) => {
      ev.stopPropagation();
      if (ev.pointerId === id) id = -1;
    };
    s.addEventListener('pointerup', end);
    s.addEventListener('pointercancel', end);
  }
}
