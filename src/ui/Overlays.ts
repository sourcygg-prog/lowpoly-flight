import { Txt, el, isolate, onTap, toggleClass } from './dom';

export class LoadingScreen {
  readonly root: HTMLElement;
  private readonly bar: HTMLElement;
  private readonly pct: Txt;
  private readonly err: HTMLElement;

  constructor(parent: HTMLElement) {
    this.root = el('div', 'loading', parent);
    el('div', 'label', this.root, 'LOADING WORLD');
    const bar = el('div', 'bar', this.root);
    this.bar = el('div', '', bar);
    this.pct = new Txt(el('div', 'num', this.root, '0%'));
    this.err = el('div', 'error-text hidden', this.root);
  }

  progress(f: number): void {
    const p = Math.round(Math.min(1, Math.max(0, f)) * 100);
    this.bar.style.width = `${p}%`;
    this.pct.set(`${p}%`);
  }

  error(msg: string): void {
    this.err.textContent = msg;
    toggleClass(this.err, 'hidden', false);
  }

  hide(): void {
    this.root.remove();
  }
}

export class StartDialog {
  readonly root: HTMLElement;
  private readonly aircraft: Txt;
  private readonly airport: Txt;
  private readonly status: Txt;
  private readonly credit: HTMLElement;

  constructor(parent: HTMLElement, onStart: () => void) {
    this.root = el('div', 'scrim', parent);
    isolate(this.root);
    const dlg = el('div', 'dialog', this.root);
    dlg.style.width = 'min(440px, 100%)';
    const head = el('header', '', dlg);
    el('span', 'title', head, 'PREFLIGHT');
    const body = el('div', 'body', dlg);
    const meta = el('div', 'start-meta', body);
    el('span', 'label', meta, 'AIRCRAFT');
    this.aircraft = new Txt(el('span', 'num', meta, ''));
    el('span', 'label', meta, 'DEPARTURE');
    this.airport = new Txt(el('span', 'num', meta, ''));
    el('span', 'label', meta, 'STATUS');
    this.status = new Txt(el('span', 'num', meta, ''));
    const steps = el('div', 'start-meta', body);
    for (const [k, v] of [
      ['I', 'START ENGINE'],
      ['.', 'PARKING BRAKE OFF'],
      ['Q / E', 'STEER, FOLLOW THE BLUE LINE'],
      ['SHIFT', 'THROTTLE UP'],
      ['S / DOWN', 'ROTATE'],
      ['G', 'GEAR UP'],
    ]) {
      el('span', 'num', steps, k);
      el('span', 'label', steps, v);
    }
    this.credit = el('p', 'credit', body, '');
    const foot = el('footer', '', dlg);
    el('span', 'label', foot, 'TAP OR PRESS ENTER');
    const go = el('button', 'btn small primary', foot, 'START');
    go.type = 'button';
    onTap(go, onStart);
    const key = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && t.tagName === 'INPUT') return;
      if (e.code === 'Enter' || e.code === 'NumpadEnter' || e.code === 'Space') {
        e.preventDefault();
        window.removeEventListener('keydown', key);
        onStart();
      }
    };
    window.addEventListener('keydown', key);
  }

  set(aircraft: string, airport: string, credit = '', status = 'ENGINE OFF, BRAKES FREE'): void {
    this.aircraft.set(aircraft);
    this.airport.set(airport);
    this.status.set(status);
    this.credit.textContent = credit;
  }

  hide(): void {
    this.root.remove();
  }
}

export class CrashDialog {
  readonly root: HTMLElement;
  private readonly reason: Txt;

  constructor(parent: HTMLElement, onReset: () => void) {
    this.root = el('div', 'scrim hidden', parent);
    this.root.style.background = 'rgba(17, 19, 21, 0.35)';
    isolate(this.root);
    const dlg = el('div', 'dialog', this.root);
    dlg.style.width = 'min(400px, 100%)';
    dlg.style.borderColor = '#EF4444';
    const head = el('header', '', dlg);
    const t = el('span', 'title', head, 'CRASH');
    t.style.color = '#EF4444';
    const body = el('div', 'body', dlg);
    this.reason = new Txt(el('div', 'num', body, ''));
    const foot = el('footer', '', dlg);
    el('span', 'label', foot, 'R');
    const reset = el('button', 'btn small primary', foot, 'RESET');
    reset.type = 'button';
    onTap(reset, onReset);
  }

  show(reason: string): void {
    this.reason.set(reason);
    toggleClass(this.root, 'hidden', false);
  }

  hide(): void {
    toggleClass(this.root, 'hidden', true);
  }
}

/** Shown during the crash replay: progress tag and a skip button (bottom right). */
export class ReplayOverlay {
  readonly root: HTMLElement;
  private readonly fill: HTMLElement;
  private onSkip: (() => void) | null = null;
  private readonly onKey = (e: KeyboardEvent) => {
    if (!this.onSkip) return;
    const t = e.target as HTMLElement | null;
    if (t && t.tagName === 'INPUT') return;
    if (e.code === 'Enter' || e.code === 'NumpadEnter' || e.code === 'Space' || e.code === 'Escape' || e.code === 'KeyR') {
      e.preventDefault();
      e.stopImmediatePropagation();
      this.skip();
    }
  };

  constructor(parent: HTMLElement) {
    this.root = el('div', 'hidden', parent);
    const tag = el('div', 'panel replay-tag', this.root);
    el('span', 'label', tag, 'CRASH REPLAY');
    const bar = el('div', 'bar', tag);
    this.fill = el('div', '', bar);
    const skip = el('button', 'btn replay-skip', this.root, 'SKIP');
    skip.type = 'button';
    el('span', 'v', skip, 'ENTER');
    onTap(skip, () => this.skip());
    window.addEventListener('keydown', this.onKey, { capture: true });
  }

  show(onSkip: () => void): void {
    this.onSkip = onSkip;
    this.fill.style.width = '0%';
    toggleClass(this.root, 'hidden', false);
  }

  progress(f: number): void {
    this.fill.style.width = `${Math.round(Math.min(1, Math.max(0, f)) * 100)}%`;
  }

  private skip(): void {
    const fn = this.onSkip;
    this.onSkip = null;
    fn?.();
  }

  hide(): void {
    this.onSkip = null;
    toggleClass(this.root, 'hidden', true);
  }
}
