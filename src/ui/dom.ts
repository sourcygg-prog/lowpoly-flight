export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  cls?: string,
  parent?: HTMLElement,
  text?: string,
): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  if (parent) parent.appendChild(e);
  return e;
}

/** Text node wrapper that only touches the DOM when the value changes. */
export class Txt {
  private last = '';
  readonly node: HTMLElement;

  constructor(node: HTMLElement) {
    this.node = node;
  }

  set(v: string): void {
    if (v !== this.last) {
      this.node.textContent = v;
      this.last = v;
    }
  }
}

export function toggleClass(e: HTMLElement, cls: string, on: boolean): void {
  if (e.classList.contains(cls) !== on) e.classList.toggle(cls, on);
}

/** Set exactly one of the given state classes (or none). */
export function stateClass(e: HTMLElement, states: readonly string[], active: string | null): void {
  for (const s of states) toggleClass(e, s, s === active);
}

/**
 * Pointer handling for UI controls. Every event is stopped so touches on controls never
 * reach the 3D canvas (camera orbit), and the browser never scrolls or zooms.
 */
export function onTap(e: HTMLElement, fn: (ev: PointerEvent) => void): void {
  let active = -1;
  e.addEventListener('pointerdown', (ev) => {
    ev.stopPropagation();
    ev.preventDefault();
    active = ev.pointerId;
    e.setPointerCapture?.(ev.pointerId);
    e.classList.add('pressed');
  });
  e.addEventListener('pointerup', (ev) => {
    ev.stopPropagation();
    ev.preventDefault();
    e.classList.remove('pressed');
    if (ev.pointerId !== active) return;
    active = -1;
    const r = e.getBoundingClientRect();
    if (ev.clientX >= r.left && ev.clientX <= r.right && ev.clientY >= r.top && ev.clientY <= r.bottom) fn(ev);
  });
  e.addEventListener('pointercancel', (ev) => {
    ev.stopPropagation();
    active = -1;
    e.classList.remove('pressed');
  });
  e.addEventListener('pointermove', (ev) => ev.stopPropagation());
  // keyboard activation (Enter / Space on a focused control)
  e.addEventListener('click', (ev) => {
    ev.stopPropagation();
    if ((ev as MouseEvent).detail === 0) fn(new PointerEvent('pointerup'));
  });
}

/** Press-and-hold control. */
export function onHold(e: HTMLElement, down: () => void, up: () => void): void {
  const ids = new Set<number>();
  const release = (ev: PointerEvent) => {
    ev.stopPropagation();
    ids.delete(ev.pointerId);
    if (ids.size === 0) {
      e.classList.remove('pressed');
      up();
    }
  };
  e.addEventListener('pointerdown', (ev) => {
    ev.stopPropagation();
    ev.preventDefault();
    ids.add(ev.pointerId);
    e.setPointerCapture?.(ev.pointerId);
    e.classList.add('pressed');
    down();
  });
  e.addEventListener('pointerup', release);
  e.addEventListener('pointercancel', release);
  e.addEventListener('lostpointercapture', release);
  e.addEventListener('pointermove', (ev) => ev.stopPropagation());
}

/** Stop all pointer/touch events on a container (panels that are not controls themselves). */
export function isolate(e: HTMLElement): void {
  for (const t of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'wheel'] as const) {
    e.addEventListener(t, (ev) => ev.stopPropagation());
  }
}

/** Canvas sized in CSS pixels with a crisp backing store. */
export function hiDpiCanvas(c: HTMLCanvasElement): CanvasRenderingContext2D {
  const ctx = c.getContext('2d');
  if (!ctx) throw new Error('2D canvas not available');
  const fit = () => {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = c.clientWidth;
    const h = c.clientHeight;
    if (w === 0 || h === 0) return;
    const tw = Math.round(w * dpr);
    const th = Math.round(h * dpr);
    if (c.width !== tw || c.height !== th) {
      c.width = tw;
      c.height = th;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  };
  fit();
  new ResizeObserver(fit).observe(c);
  return ctx;
}
