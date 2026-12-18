import { approach, clamp } from './math';
import type { ControlInput } from './FlightPhysics';

export type GameAction = 'flaps' | 'engine' | 'gear' | 'camera' | 'pause' | 'reset' | 'nav' | 'parkBrake' | 'hud' | 'tug' | 'jobs';

const PITCH_DOWN = ['KeyW', 'ArrowUp'];
const PITCH_UP = ['KeyS', 'ArrowDown'];
const ROLL_LEFT = ['KeyA', 'ArrowLeft'];
const ROLL_RIGHT = ['KeyD', 'ArrowRight'];
const YAW_LEFT = ['KeyQ'];
const YAW_RIGHT = ['KeyE'];
const THR_UP = ['ShiftLeft', 'ShiftRight', 'Equal', 'NumpadAdd', 'PageUp'];
const THR_DOWN = ['ControlLeft', 'ControlRight', 'Minus', 'NumpadSubtract', 'PageDown'];
const BRAKE = ['KeyB'];

const ACTIONS: Record<string, GameAction> = {
  KeyF: 'flaps',
  Period: 'parkBrake',
  KeyH: 'hud',
  KeyE: 'tug',
  KeyI: 'engine',
  KeyG: 'gear',
  KeyC: 'camera',
  KeyP: 'pause',
  Escape: 'pause',
  KeyR: 'reset',
  KeyN: 'nav',
  KeyJ: 'jobs',
};

const HANDLED = new Set([
  ...PITCH_DOWN, ...PITCH_UP, ...ROLL_LEFT, ...ROLL_RIGHT, ...YAW_LEFT, ...YAW_RIGHT,
  ...THR_UP, ...THR_DOWN, ...BRAKE, ...Object.keys(ACTIONS), 'Space', 'Tab',
]);

/**
 * Keyboard state plus values written by the touch UI. Keyboard axes are ramped so digital
 * keys feel like a progressive stick; `sensitivity` scales the stick range.
 */
export class Input implements ControlInput {
  pitch = 0;
  roll = 0;
  yaw = 0;
  throttle = 0;
  brakeKey = false;
  brakeTouch = false;
  /** parking brake (cockpit knob or the . key) */
  parkingBrake = false;
  /** on-foot touch pad: forward -1..1, turn left +1 / right -1 */
  readonly walk = { fwd: 0, turn: 0 };
  sensitivity = 1;
  invertPitch = false;
  /** set by any user gesture; used to unlock audio */
  onFirstGesture: (() => void) | null = null;

  private readonly keys = new Set<string>();
  private readonly listeners = new Set<(a: GameAction) => void>();

  get brakes(): boolean {
    return this.brakeKey || this.brakeTouch || this.parkingBrake;
  }

  attach(): void {
    window.addEventListener('keydown', this.onKeyDown, { capture: true });
    window.addEventListener('keyup', this.onKeyUp, { capture: true });
    window.addEventListener('blur', () => this.keys.clear());
    document.addEventListener('visibilitychange', () => this.keys.clear());
  }

  /** Whether a key (KeyboardEvent.code) is held right now. */
  isDown(code: string): boolean {
    return this.keys.has(code);
  }

  onAction(fn: (a: GameAction) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  emit(a: GameAction): void {
    this.listeners.forEach((fn) => fn(a));
  }

  private readonly onKeyDown = (e: KeyboardEvent): void => {
    this.gesture();
    if (e.metaKey) return; // keep Cmd shortcuts (reload, quit) working
    const t = e.target as HTMLElement | null;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA')) return;
    if (HANDLED.has(e.code)) e.preventDefault();
    this.keys.add(e.code);
    if (!e.repeat) {
      const a = ACTIONS[e.code];
      if (a) this.emit(a);
    }
  };

  private readonly onKeyUp = (e: KeyboardEvent): void => {
    if (HANDLED.has(e.code)) e.preventDefault();
    this.keys.delete(e.code);
    // Safari does not always send keyup for keys released while Meta was held
    if (e.code === 'MetaLeft' || e.code === 'MetaRight') this.keys.clear();
  };

  gesture(): void {
    if (this.onFirstGesture) {
      const fn = this.onFirstGesture;
      this.onFirstGesture = null;
      fn();
    }
  }

  private axis(neg: string[], pos: string[]): number {
    let v = 0;
    for (const k of pos) if (this.keys.has(k)) { v += 1; break; }
    for (const k of neg) if (this.keys.has(k)) { v -= 1; break; }
    return v;
  }

  update(dt: number): void {
    const s = this.sensitivity;
    let tp = this.axis(PITCH_DOWN, PITCH_UP);
    if (this.invertPitch) tp = -tp;
    const tr = this.axis(ROLL_LEFT, ROLL_RIGHT);
    const ty = this.axis(YAW_LEFT, YAW_RIGHT);
    // ramp toward the target (faster when centring)
    this.pitch = approach(this.pitch, tp * s, tp === 0 ? 3.5 : 1.6 * s, dt);
    this.roll = approach(this.roll, tr * s, tr === 0 ? 5 : 2.6 * s, dt);
    this.yaw = approach(this.yaw, ty * s, ty === 0 ? 4 : 2.2, dt);
    this.pitch = clamp(this.pitch, -1, 1);
    this.roll = clamp(this.roll, -1, 1);
    this.yaw = clamp(this.yaw, -1, 1);

    const thr = this.axis(THR_DOWN, THR_UP);
    if (thr !== 0) this.throttle = clamp(this.throttle + thr * 0.45 * dt, 0, 1);
    this.brakeKey = BRAKE.some((k) => this.keys.has(k));
  }

  clearAxes(): void {
    this.pitch = this.roll = this.yaw = 0;
  }
}
