import { el, isolate, onTap, toggleClass } from './dom';

export type ChatTab = 'global' | 'group';

export interface ChatLine {
  id: string;
  name: string;
  text: string;
  mine?: boolean;
  /** system notice instead of a player message */
  sys?: boolean;
  /** small source hint, e.g. 'SRV' or 'FRD' */
  via?: string;
  /** ms timestamp; lines are kept in time order (default: now) */
  at?: number;
}

const STORE = 'lpf-chat-v2';
const MAX_LINES = 120;

/**
 * Always-on chat panel with two tabs, docked bottom left. It can be minimised to a
 * small button that shows the number of unread messages. T focuses the input.
 */
export class ChatPanel {
  readonly root: HTMLElement;
  private readonly panel: HTMLElement;
  private readonly pill: HTMLButtonElement;
  private readonly pillCount: HTMLElement;
  private readonly list: HTMLElement;
  private readonly input: HTMLInputElement;
  private readonly status: HTMLElement;
  private readonly error: HTMLElement;
  private readonly tabs: Record<ChatTab, { btn: HTMLButtonElement; count: HTMLElement; lines: ChatLine[]; unread: number; status: string }>;
  private readonly ids = new Set<string>();
  private tab: ChatTab = 'global';
  private minimized = false;
  onSend: ((tab: ChatTab, text: string) => string) | null = null;
  onFocusChange: ((focused: boolean) => void) | null = null;

  constructor(parent: HTMLElement) {
    try {
      const s = JSON.parse(localStorage.getItem(STORE) ?? '{}') as { min?: unknown; tab?: unknown };
      this.minimized = s.min !== false;
      if (s.tab === 'group') this.tab = 'group';
    } catch {
      /* defaults */
    }
    this.root = el('div', 'chat', parent);
    isolate(this.root);

    this.pill = el('button', 'btn small chat-pill', this.root);
    this.pill.type = 'button';
    el('span', '', this.pill, 'CHAT');
    this.pillCount = el('span', 'v', this.pill, '');
    onTap(this.pill, () => this.setMinimized(false));

    this.panel = el('div', 'panel chat-panel', this.root);
    const head = el('div', 'chat-head', this.panel);
    const mk = (tab: ChatTab, label: string) => {
      const btn = el('button', 'chat-tab', head);
      btn.type = 'button';
      el('span', '', btn, label);
      const count = el('span', 'num chat-count', btn, '');
      onTap(btn, () => this.select(tab));
      return { btn, count, lines: [] as ChatLine[], unread: 0, status: '' };
    };
    this.tabs = { global: mk('global', 'GLOBAL'), group: mk('group', 'FRIENDS/GROUP') };
    const min = el('button', 'chat-min', head, 'HIDE');
    min.type = 'button';
    onTap(min, () => this.setMinimized(true));

    this.status = el('div', 'label chat-status', this.panel, '');
    this.list = el('div', 'chat-list', this.panel);
    this.error = el('div', 'label chat-error hidden', this.panel, '');
    const row = el('div', 'chat-input', this.panel);
    this.input = el('input', 'field num', row);
    this.input.type = 'text';
    this.input.maxLength = 200;
    this.input.placeholder = 'MESSAGE  (T)';
    this.input.autocomplete = 'off';
    this.input.spellcheck = false;
    this.input.setAttribute('enterkeyhint', 'send');
    for (const t of ['pointerdown', 'pointerup', 'pointermove'] as const) this.input.addEventListener(t, (e) => e.stopPropagation());
    this.input.addEventListener('keydown', (e) => {
      if (e.code === 'Enter' || e.code === 'NumpadEnter') {
        e.preventDefault();
        this.send();
      } else if (e.code === 'Escape') {
        e.preventDefault();
        this.input.blur();
      }
      e.stopPropagation();
    });
    this.input.addEventListener('focus', () => this.onFocusChange?.(true));
    this.input.addEventListener('blur', () => this.onFocusChange?.(false));
    const send = el('button', 'btn small', row, 'SEND');
    send.type = 'button';
    onTap(send, () => this.send());

    window.addEventListener('keydown', (e) => {
      if (e.code !== 'KeyT' || e.metaKey || e.ctrlKey || e.altKey) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA')) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      this.setMinimized(false);
      this.input.focus();
    }, { capture: true });

    this.apply();
  }

  get focused(): boolean {
    return document.activeElement === this.input;
  }

  private save(): void {
    try {
      localStorage.setItem(STORE, JSON.stringify({ min: this.minimized, tab: this.tab }));
    } catch {
      /* not persisted */
    }
  }

  setMinimized(v: boolean): void {
    this.minimized = v;
    if (!v) this.tabs[this.tab].unread = 0;
    if (v) this.input.blur();
    this.save();
    this.apply();
  }

  private select(tab: ChatTab): void {
    this.tab = tab;
    this.tabs[tab].unread = 0;
    this.error.textContent = '';
    toggleClass(this.error, 'hidden', true);
    this.save();
    this.apply();
  }

  setStatus(tab: ChatTab, text: string): void {
    this.tabs[tab].status = text;
    if (tab === this.tab) this.status.textContent = text;
  }

  /** Adds a line; duplicates (same id) are ignored. `quiet` lines do not count as unread. */
  add(tab: ChatTab, line: ChatLine, quiet = false): void {
    if (this.ids.has(line.id)) return;
    this.ids.add(line.id);
    const t = this.tabs[tab];
    line.at ??= Date.now();
    let i = t.lines.length;
    while (i > 0 && (t.lines[i - 1].at ?? 0) > line.at) i -= 1;
    t.lines.splice(i, 0, line);
    if (t.lines.length > MAX_LINES) t.lines.splice(0, t.lines.length - MAX_LINES);
    if (!quiet && !line.mine && (this.minimized || tab !== this.tab)) t.unread += 1;
    if (tab === this.tab) {
      if (i === t.lines.length - 1) this.appendLine(line, true);
      else this.apply(); // older line (history): redraw in order
    }
    this.counts();
  }

  system(tab: ChatTab, text: string): void {
    this.add(tab, { id: `sys${performance.now()}${Math.random()}`, name: '', text, sys: true }, true);
  }

  private send(): void {
    const text = this.input.value.trim();
    if (!text) return;
    const err = this.onSend?.(this.tab, text) ?? 'CHAT NOT READY';
    if (err) {
      this.error.textContent = err;
      toggleClass(this.error, 'hidden', false);
      return;
    }
    toggleClass(this.error, 'hidden', true);
    this.input.value = '';
  }

  private appendLine(line: ChatLine, scroll: boolean): void {
    const atBottom = this.list.scrollHeight - this.list.scrollTop - this.list.clientHeight < 24;
    const row = el('div', `chat-line${line.sys ? ' sys' : ''}${line.mine ? ' mine' : ''}`, this.list);
    if (!line.sys) {
      el('span', 'who', row, line.via ? `${line.name} · ${line.via}` : line.name);
    }
    el('span', 'msg', row, line.text);
    while (this.list.childElementCount > MAX_LINES) this.list.firstElementChild?.remove();
    if (scroll && (atBottom || line.mine)) this.list.scrollTop = this.list.scrollHeight;
  }

  private counts(): void {
    let total = 0;
    for (const k of ['global', 'group'] as ChatTab[]) {
      const t = this.tabs[k];
      t.count.textContent = t.unread ? String(Math.min(t.unread, 99)) : '';
      total += t.unread;
    }
    this.pillCount.textContent = total ? `${Math.min(total, 99)} NEW` : '';
    toggleClass(this.pill, 'caution', total > 0);
  }

  private apply(): void {
    toggleClass(this.panel, 'hidden', this.minimized);
    toggleClass(this.pill, 'hidden', !this.minimized);
    for (const k of ['global', 'group'] as ChatTab[]) toggleClass(this.tabs[k].btn, 'sel', k === this.tab);
    this.status.textContent = this.tabs[this.tab].status;
    this.list.replaceChildren();
    for (const l of this.tabs[this.tab].lines) this.appendLine(l, false);
    this.list.scrollTop = this.list.scrollHeight;
    this.counts();
  }
}
