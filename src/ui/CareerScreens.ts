import { AIRCRAFT } from '../engine/AircraftConfig';
import { AIRCRAFT_RANK, type Career, type Job, KIND_LABEL, type MissionResult, RANKS, rankOf } from '../engine/Career';
import { el, isolate, onTap, toggleClass } from './dom';

function button(parent: HTMLElement, cls: string, text: string, fn: () => void): HTMLButtonElement {
  const b = el('button', `btn ${cls}`, parent, text);
  b.type = 'button';
  onTap(b, fn);
  return b;
}

const euro = (v: number) => `€ ${Math.round(v).toLocaleString('en-US')}`;

export interface BoardHandlers {
  accept(job: Job): void;
  back(): void;
}

/** Job board: pilot profile on top, available jobs below. */
export class CareerBoard {
  readonly root: HTMLElement;
  private readonly career: Career;
  private readonly h: BoardHandlers;
  private readonly prof: HTMLElement;
  private readonly list: HTMLElement;
  private readonly detail: HTMLElement;
  private sel: Job | null = null;
  private confirmReset = false;

  constructor(parent: HTMLElement, career: Career, h: BoardHandlers) {
    this.career = career;
    this.h = h;
    this.root = el('div', 'scrim career hidden', parent);
    isolate(this.root);
    const dlg = el('div', 'dialog career-dlg', this.root);
    const head = el('header', '', dlg);
    el('span', 'title', head, 'CAREER · JOB BOARD');
    el('span', 'label', head, 'RUHR AIR SERVICES');
    const body = el('div', 'body', dlg);
    this.prof = el('div', 'career-prof', body);
    const cols = el('div', 'career-cols', body);
    this.list = el('div', 'career-list', cols);
    this.detail = el('div', 'career-detail', cols);
    const foot = el('footer', '', dlg);
    button(foot, 'small', 'BACK', () => h.back());
    const right = el('span', 'acts', foot);
    const rb = button(right, 'small', 'RESET CAREER', () => {
      if (!this.confirmReset) {
        this.confirmReset = true;
        rb.textContent = 'TAP AGAIN TO RESET';
        return;
      }
      this.confirmReset = false;
      rb.textContent = 'RESET CAREER';
      this.career.reset();
      this.render();
    });
    button(right, 'small', 'NEW JOBS  € 250', () => {
      if (this.career.profile.money < 250) return;
      this.career.profile.money -= 250;
      this.career.newBoard();
      this.sel = null;
      this.render();
    });
  }

  show(): void {
    toggleClass(this.root, 'hidden', false);
    this.render();
  }

  hide(): void {
    toggleClass(this.root, 'hidden', true);
  }

  get visible(): boolean {
    return !this.root.classList.contains('hidden');
  }

  private render(): void {
    const p = this.career.profile;
    const rank = rankOf(p.xp);
    const next = RANKS[rank + 1];
    this.prof.replaceChildren();
    const r1 = el('div', 'row', this.prof);
    const rk = el('div', 'rank', r1);
    el('div', 'label', rk, 'RANK');
    el('div', 'big', rk, RANKS[rank].name);
    const mo = el('div', 'money', r1);
    el('div', 'label', mo, 'BALANCE');
    el('div', 'big num', mo, euro(p.money));
    const st = el('div', 'stats', r1);
    el('div', 'label', st, 'JOBS');
    el('div', 'big num', st, `${p.jobs}`);
    const bar = el('div', 'xpbar', this.prof);
    const fill = el('div', 'fill', bar);
    const lo = RANKS[rank].xp;
    const hi = next ? next.xp : lo + 1;
    fill.style.width = `${next ? Math.min(100, ((p.xp - lo) / (hi - lo)) * 100) : 100}%`;
    el('div', 'label', this.prof, next ? `${p.xp} / ${next.xp} XP TO ${next.name}` : `${p.xp} XP · MAX RANK`);

    this.list.replaceChildren();
    if (!this.sel || !p.board.includes(this.sel)) this.sel = p.board.find((j) => j.rank <= rank) ?? p.board[0] ?? null;
    for (const j of p.board) {
      const locked = j.rank > rank;
      const it = el('button', `job${j === this.sel ? ' sel' : ''}${locked ? ' locked' : ''}`, this.list);
      it.type = 'button';
      const top = el('div', 'top', it);
      el('span', `kind k-${j.kind}`, top, KIND_LABEL[j.kind]);
      el('span', 'num pay', top, euro(j.reward));
      el('div', 'jt', it, j.title);
      el('div', 'label', it, `${j.from} → ${j.to} · ${j.distanceKm} KM · ${AIRCRAFT[j.aircraft].short}${locked ? ` · NEEDS ${RANKS[j.rank].name}` : ''}`);
      onTap(it, () => {
        this.sel = j;
        this.render();
      });
    }

    this.detail.replaceChildren();
    const j = this.sel;
    if (!j) return;
    const locked = j.rank > rank;
    el('div', `kind k-${j.kind}`, this.detail, KIND_LABEL[j.kind]);
    el('div', 'dt', this.detail, j.title);
    el('p', 'brief', this.detail, j.brief);
    const grid = el('div', 'kv', this.detail);
    const kv = (k: string, v: string) => {
      el('span', 'label', grid, k);
      el('span', 'num', grid, v);
    };
    kv('ROUTE', `${j.from} → ${j.to}`);
    kv('AIRCRAFT', AIRCRAFT[j.aircraft].name);
    if (j.payload > 0) kv('PAYLOAD', `${(j.payload / 1000).toFixed(1)} T`);
    kv('DISTANCE', `${j.distanceKm} KM`);
    if (j.timeLimit > 0) kv('TIME LIMIT', `${Math.floor(j.timeLimit / 60)}:${String(j.timeLimit % 60).padStart(2, '0')}`);
    kv('PAY', `${euro(j.reward)} · ${j.xp} XP`);
    el('p', 'label hint', this.detail, 'BONUS FOR A SOFT LANDING. A CRASH COSTS 10 % OF THE PAY.');
    const acc = button(this.detail, 'primary', locked ? `LOCKED · ${RANKS[j.rank].name}` : 'ACCEPT JOB', () => {
      if (!locked) this.h.accept(j);
    });
    acc.disabled = locked;
    if (AIRCRAFT_RANK[j.aircraft] > rank) el('p', 'label hint', this.detail, `THE ${AIRCRAFT[j.aircraft].short} UNLOCKS AT ${RANKS[AIRCRAFT_RANK[j.aircraft]].name}.`);
  }
}

/** Shown when a job ends. */
export class ResultDialog {
  readonly root: HTMLElement;
  private readonly title: HTMLElement;
  private readonly reason: HTMLElement;
  private readonly lines: HTMLElement;
  private readonly total: HTMLElement;
  private readonly promo: HTMLElement;
  onNext: (() => void) | null = null;
  onRetry: (() => void) | null = null;
  private readonly retry: HTMLButtonElement;

  constructor(parent: HTMLElement) {
    this.root = el('div', 'scrim hidden', parent);
    isolate(this.root);
    const dlg = el('div', 'dialog result-dlg', this.root);
    const head = el('header', '', dlg);
    this.title = el('span', 'title', head, '');
    this.reason = el('span', 'tag', head, '');
    const body = el('div', 'body', dlg);
    this.lines = el('div', 'kv', body);
    this.total = el('div', 'result-total num', body);
    this.promo = el('div', 'result-promo hidden', body);
    const foot = el('footer', '', dlg);
    this.retry = button(foot, 'small', 'RETRY', () => this.onRetry?.());
    button(foot, 'small primary', 'JOB BOARD', () => this.onNext?.());
  }

  show(r: MissionResult, promotedTo: string | null): void {
    this.title.textContent = r.title;
    this.reason.textContent = r.reason;
    this.reason.className = `tag ${r.success ? 'on' : 'warn'}`;
    this.lines.replaceChildren();
    for (const [k, v] of r.lines) {
      el('span', 'label', this.lines, k);
      el('span', 'num', this.lines, v);
    }
    this.total.textContent = `${r.money >= 0 ? '+' : '-'}${euro(Math.abs(r.money))}   +${r.xp} XP`;
    toggleClass(this.total, 'neg', r.money < 0);
    toggleClass(this.promo, 'hidden', !promotedTo);
    this.promo.textContent = promotedTo ? `PROMOTED TO ${promotedTo}` : '';
    toggleClass(this.retry, 'hidden', r.success);
    toggleClass(this.root, 'hidden', false);
  }

  hide(): void {
    toggleClass(this.root, 'hidden', true);
  }

  get visible(): boolean {
    return !this.root.classList.contains('hidden');
  }
}
