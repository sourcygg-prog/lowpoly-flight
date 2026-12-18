import { AIRCRAFT, type AircraftId } from '../engine/AircraftConfig';
import type { Net } from '../net/Net';
import { formatFriendCode, type AcId } from '../net/Protocol';
import { Account, type OnlineUser } from '../net/Account';
import { el, isolate, onTap, toggleClass } from './dom';

function button(parent: HTMLElement, cls: string, text: string, fn: () => void): HTMLButtonElement {
  const b = el('button', `btn ${cls}`, parent, text);
  b.type = 'button';
  onTap(b, fn);
  return b;
}

function input(parent: HTMLElement, placeholder: string, max: number): HTMLInputElement {
  const i = el('input', 'field num', parent);
  i.type = 'text';
  i.placeholder = placeholder;
  i.maxLength = max;
  i.autocomplete = 'off';
  i.spellcheck = false;
  i.setAttribute('autocapitalize', 'characters');
  // keep taps on the field from reaching the canvas, but let the browser focus it
  for (const t of ['pointerdown', 'pointerup', 'pointermove'] as const) i.addEventListener(t, (e) => e.stopPropagation());
  return i;
}

const STATUS: Record<string, string> = {
  menu: 'IN THE MENU',
  flying: 'FLYING',
  career: 'ON A JOB',
  server: 'ON A SERVER',
};

/** List of everybody on the website right now. */
function renderOnline(box: HTMLElement, list: OnlineUser[], me: string, join?: (room: string) => void): void {
  box.replaceChildren();
  const head = el('div', 'label online-h', box);
  el('span', 'dot', head);
  el('span', '', head, `${list.length} ONLINE NOW`);
  if (!list.length) el('div', 'label mp-empty', box, 'CONNECTING ...');
  for (const u of list) {
    const r = el('div', `online-row${u.pubkey === me ? ' me' : ''}`, box);
    el('span', 'av', r, u.name[0] ?? '?');
    const t = el('span', 'who', r);
    el('span', 'nm', t, u.name + (u.pubkey === me ? '  (YOU)' : ''));
    el('span', 'st', t, STATUS[u.status] ?? u.status.toUpperCase());
    if (u.dev) el('span', 'tag on', r, 'DEV');
    if (join && u.status === 'server' && u.room && u.pubkey !== me) {
      const b = el('button', 'btn small primary', r, 'JOIN');
      b.type = 'button';
      onTap(b, () => join(u.room));
    }
  }
}

async function copy(text: string, btn: HTMLButtonElement): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    btn.textContent = 'COPIED';
  } catch {
    btn.textContent = 'COPY FAILED';
  }
  window.setTimeout(() => {
    btn.textContent = 'COPY';
  }, 1500);
}

export interface HomeHandlers {
  career(): void;
  singleplayer(): void;
  multiplayer(): void;
  settings(): void;
  aircraft(id: AircraftId): void;
}

/** First screen: singleplayer or multiplayer. */
export class HomeScreen {
  readonly root: HTMLElement;
  private readonly seg: HTMLElement;
  private readonly credit: HTMLElement;
  private readonly online: HTMLElement;
  private readonly h: HomeHandlers;
  private readonly onKey = (e: KeyboardEvent) => {
    if (this.root.classList.contains('hidden')) return;
    const t = e.target as HTMLElement | null;
    if (t && t.tagName === 'INPUT') return;
    if (e.code === 'Enter' || e.code === 'NumpadEnter') {
      e.preventDefault();
      this.h.singleplayer();
    } else if (e.code === 'KeyM') {
      this.h.multiplayer();
    } else if (e.code === 'KeyC') {
      this.h.career();
    }
  };

  constructor(parent: HTMLElement, h: HomeHandlers) {
    this.h = h;
    // full-screen menu over the live 3D scene (the aircraft waiting at its stand)
    this.root = el('div', 'home2 hidden', parent);
    isolate(this.root);
    const top = el('header', 'h2-top', this.root);
    const brand = el('div', 'h2-brand', top);
    el('span', 'h2-logo', brand, 'LOW-POLY');
    el('span', 'h2-logo2', brand, 'FLIGHT');
    el('span', 'h2-tag', brand, 'RUHR · NRW · 1:1');
    const who = el('div', 'h2-acct', top);
    const acc = Account.restore();
    el('span', 'h2-av', who, acc ? acc.name[0] : '?');
    const wt = el('span', 'h2-who', who);
    el('span', 'nm', wt, acc ? acc.name : 'PILOT');
    el('span', 'st', wt, acc ? (acc.dev ? 'DEVELOPER · SAVED ONLINE' : 'GUEST') : '');
    const out = el('button', 'btn small ghost', who, 'SIGN OUT');
    out.type = 'button';
    onTap(out, () => {
      Account.forget();
      location.reload();
    });

    const left = el('nav', 'h2-menu', this.root);
    const item = (cls: string, title: string, sub: string, key: string, fn: () => void) => {
      const b = button(left, `h2-item ${cls}`, '', fn);
      el('span', 'bar', b);
      const t = el('span', 'tx', b);
      el('span', 'ct', t, title);
      el('span', 'cs', t, sub);
      el('span', 'key', b, key);
    };
    item('i-free', 'FREE FLIGHT', 'Any aircraft, any airport, the Ruhr from above', 'ENTER', () => h.singleplayer());
    item('i-career', 'CAREER', 'Cargo, passenger and special jobs · rank up', 'C', () => h.career());
    item('i-multi', 'MULTIPLAYER', 'Walk to your plane, fly with a co-pilot', 'M', () => h.multiplayer());
    item('i-set', 'SETTINGS', 'Graphics, controls, sound', '', () => h.settings());

    const right = el('aside', 'h2-side', this.root);
    el('div', 'h2-h', right, 'AIRCRAFT');
    this.seg = el('div', 'h2-planes', right);
    this.online = el('div', 'online-box h2-online', right);

    const foot = el('footer', 'h2-foot', this.root);
    this.credit = el('p', 'credit', foot, '');
    el('span', 'label', foot, 'KEYBOARD · MOUSE · TOUCH');
    window.addEventListener('keydown', this.onKey);
  }

  setOnline(list: OnlineUser[], me: string): void {
    renderOnline(this.online, list, me);
  }

  show(aircraft: AircraftId, credit: string): void {
    this.seg.replaceChildren();
    const btns: HTMLButtonElement[] = [];
    for (const id of Object.keys(AIRCRAFT) as AircraftId[]) {
      const c = AIRCRAFT[id];
      const b = el('button', `h2-plane${id === aircraft ? ' sel' : ''}`, this.seg);
      b.type = 'button';
      el('span', 'pn', b, c.short);
      el('span', 'pf', b, c.name);
      el('span', 'ps', b, `${c.kind === 'fighter' ? 'JET FIGHTER' : c.kind === 'narrow' ? 'NARROW-BODY' : 'WIDE-BODY'} · ${Math.round(c.wingSpan)} M SPAN · ${Math.round(c.mass / 1000)} T`);
      btns.push(b);
      onTap(b, () => {
        btns.forEach((x) => toggleClass(x, 'sel', x === b));
        this.h.aircraft(id);
      });
    }
    this.credit.textContent = credit;
    toggleClass(this.root, 'hidden', false);
  }

  hide(): void {
    toggleClass(this.root, 'hidden', true);
  }

  get visible(): boolean {
    return !this.root.classList.contains('hidden');
  }
}

export interface MpHandlers {
  back(): void;
  create(): void;
  join(code: string): void;
  fly(): void;
  leave(): void;
  spawn(id: string): void;
  aircraft(id: AircraftId): void;
}

/** Callsign, friend code, private server and friends list. */
export class MultiplayerScreen {
  readonly root: HTMLElement;
  private readonly net: Net;
  private readonly h: MpHandlers;
  private readonly status: HTMLElement;
  private readonly nameIn: HTMLInputElement;
  private readonly codeTxt: HTMLElement;
  private readonly invites: HTMLElement;
  private readonly server: HTMLElement;
  private readonly friends: HTMLElement;
  private readonly addIn: HTMLInputElement;
  private readonly addMsg: HTMLElement;
  private readonly joinIn: HTMLInputElement;
  private readonly flyBtn: HTMLButtonElement;
  private readonly onlineBox: HTMLElement;
  private serverMsg = '';
  private busy = false;
  private spawns: [string, string][] = [];
  private ac: AcId = 'f15e';
  flying = false;

  constructor(parent: HTMLElement, net: Net, h: MpHandlers) {
    this.net = net;
    this.h = h;
    this.root = el('div', 'scrim hidden', parent);
    isolate(this.root);
    const dlg = el('div', 'dialog mp', this.root);
    const head = el('header', '', dlg);
    el('span', 'title', head, 'MULTIPLAYER');
    this.status = el('span', 'tag', head, 'OFFLINE');
    const body = el('div', 'body', dlg);

    // identity
    const you = el('div', 'section', body);
    el('div', 'label', you, 'CALLSIGN AND FRIEND CODE');
    const row = el('div', 'mp-row', you);
    this.nameIn = input(row, 'CALLSIGN', 16);
    this.nameIn.value = net.name;
    this.nameIn.addEventListener('change', () => {
      net.setName(this.nameIn.value);
      this.nameIn.value = net.name;
    });
    this.codeTxt = el('span', 'num mp-code', row, formatFriendCode(net.code));
    const cp = button(row, 'small', 'COPY', () => void copy(formatFriendCode(net.code), cp));

    this.invites = el('div', 'section', body);

    // everybody on the website right now
    this.onlineBox = el('div', 'section online-box', body);

    // private server
    const srv = el('div', 'section', body);
    el('div', 'label', srv, 'PRIVATE SERVER');
    this.server = el('div', 'mp-server', srv);
    const joinRow = el('div', 'mp-row mp-join', srv);
    this.joinIn = input(joinRow, 'SERVER CODE', 7);
    button(joinRow, 'small', 'JOIN', () => {
      const v = this.joinIn.value;
      if (v.trim()) h.join(v);
    });
    button(joinRow, 'small primary', 'CREATE SERVER', () => h.create());

    // friends
    const fr = el('div', 'section', body);
    const fl = el('div', 'label', fr);
    el('span', '', fl, 'FRIENDS');
    el('span', '', fl, 'STORED ON THIS DEVICE');
    const addRow = el('div', 'mp-row', fr);
    this.addIn = input(addRow, 'FRIEND CODE  XXXXX-XXXXX', 13);
    button(addRow, 'small', 'ADD FRIEND', () => {
      const err = net.addFriend(this.addIn.value);
      this.addMsg.textContent = err || 'REQUEST SENT. YOUR FRIEND HAS TO ACCEPT IT.';
      toggleClass(this.addMsg, 'warn-text', !!err);
      if (!err) this.addIn.value = '';
    });
    this.addMsg = el('div', 'label mp-msg', fr, '');
    this.friends = el('div', 'mp-list', fr);

    const foot = el('footer', '', dlg);
    button(foot, 'small', 'BACK', () => h.back());
    this.flyBtn = button(foot, 'small primary', 'FLY', () => h.fly());
  }

  setOnline(list: OnlineUser[], me: string): void {
    renderOnline(this.onlineBox, list, me, (room) => this.h.join(room));
  }

  setSpawns(list: [string, string][]): void {
    this.spawns = list;
  }

  setAircraft(ac: AcId): void {
    this.ac = ac;
  }

  setServerMessage(msg: string, busy = false): void {
    this.serverMsg = msg;
    this.busy = busy;
    this.render();
  }

  show(): void {
    this.nameIn.value = this.net.name;
    toggleClass(this.root, 'hidden', false);
    this.render();
  }

  hide(): void {
    toggleClass(this.root, 'hidden', true);
  }

  get visible(): boolean {
    return !this.root.classList.contains('hidden');
  }

  render(): void {
    if (!this.visible) return;
    const net = this.net;
    const st = net.state;
    this.status.textContent = st === 'online' ? 'ONLINE' : st === 'connecting' ? 'CONNECTING' : st === 'error' ? 'ERROR' : 'OFFLINE';
    this.status.className = `tag ${st === 'online' ? 'on' : st === 'error' ? 'warn' : 'caution'}`;
    this.codeTxt.textContent = formatFriendCode(net.code);
    const s = net.session;

    // invites
    this.invites.replaceChildren();
    toggleClass(this.invites, 'hidden', !net.invites.length);
    if (net.invites.length) {
      el('div', 'label', this.invites, 'INVITES');
      const list = el('div', 'mp-list', this.invites);
      for (const inv of net.invites) {
        const r = el('div', 'mp-item', list);
        el('span', 'name', r, inv.name);
        el('span', 'num meta', r, `SERVER ${inv.room}`);
        const act = el('span', 'acts', r);
        button(act, 'small primary', 'JOIN', () => this.h.join(inv.room));
        button(act, 'small', 'DISMISS', () => net.dismissInvite(inv.room));
      }
    }

    // server
    const srv = this.server;
    srv.replaceChildren();
    const joinRow = srv.parentElement?.querySelector('.mp-join') as HTMLElement | null;
    if (joinRow) toggleClass(joinRow, 'hidden', !!s || st !== 'online');
    if (st === 'error') el('div', 'label warn-text', srv, net.error);
    else if (st !== 'online' && !s) el('div', 'label', srv, 'CONNECTING TO THE SIGNALLING SERVER ...');
    if (this.serverMsg) el('div', `label mp-msg${this.busy ? '' : ' warn-text'}`, srv, this.serverMsg);
    if (s) {
      const top = el('div', 'mp-row', srv);
      el('span', 'label', top, s.isHost ? 'YOUR SERVER' : 'SERVER');
      el('span', 'num mp-code', top, s.code);
      const cp = button(top, 'small', 'COPY', () => void copy(s.code, cp));
      button(top, 'small', 'LEAVE', () => this.h.leave());

      const list = el('div', 'mp-list', srv);
      for (const p of s.players) {
        const r = el('div', 'mp-item', list);
        el('span', 'name', r, p.name + (p.id === s.me ? '  (YOU)' : ''));
        el('span', 'num meta', r, AIRCRAFT[p.ac].short);
        el('span', `tag${p.host ? ' on' : ''}`, r, p.host ? 'HOST' : `#${p.id}`);
      }
      el('div', 'label', srv, `${s.players.length} / 8 PLAYERS · FRIENDS CAN JOIN, OTHERS NEED THE CODE`);

      // aircraft
      const ac = el('div', 'seg', srv);
      const acBtns: HTMLButtonElement[] = [];
      for (const id of Object.keys(AIRCRAFT) as AircraftId[]) {
        const b = el('button', id === this.ac ? 'sel' : '', ac, AIRCRAFT[id].short);
        b.type = 'button';
        acBtns.push(b);
        onTap(b, () => {
          acBtns.forEach((x) => toggleClass(x, 'sel', x === b));
          this.ac = id;
          this.h.aircraft(id);
        });
      }

      // spawn: host picks, members see it
      const sp = el('div', 'mp-row mp-spawns', srv);
      el('span', 'label', sp, 'SPAWN');
      for (const [id, label] of this.spawns) {
        const b = el('button', `btn small${id === s.spawn ? ' on' : ''}`, sp, label);
        b.type = 'button';
        if (s.isHost) onTap(b, () => this.h.spawn(id));
        else b.disabled = true;
      }
    }
    this.flyBtn.textContent = this.flying ? 'BACK TO FLIGHT' : 'FLY';
    toggleClass(this.flyBtn, 'hidden', !s);

    // friends
    const fl = this.friends;
    fl.replaceChildren();
    if (!net.friends.length) el('div', 'label mp-empty', fl, 'NO FRIENDS YET. SHARE YOUR FRIEND CODE.');
    for (const f of net.friends) {
      const l = net.live.get(f.code);
      const r = el('div', 'mp-item', fl);
      el('span', 'name', r, f.name);
      let status = 'OFFLINE';
      let cls = 'meta';
      if (f.state === 'out') {
        status = 'REQUEST SENT';
        cls = 'meta caution-text';
      } else if (f.state === 'in') {
        status = 'WANTS TO BE FRIENDS';
        cls = 'meta caution-text';
      } else if (l?.online) {
        status = l.status === 'server' && l.room ? `IN SERVER ${l.room}` : l.status === 'solo' ? 'FLYING SOLO' : 'ONLINE';
        cls = 'meta on-text';
      }
      el('span', `num ${cls}`, r, status);
      const act = el('span', 'acts', r);
      if (f.state === 'in') {
        button(act, 'small primary', 'ACCEPT', () => net.accept(f.code));
        button(act, 'small', 'DECLINE', () => net.remove(f.code));
        continue;
      }
      if (f.state === 'friend' && l?.online) {
        if (l.status === 'server' && l.room && l.room !== s?.code) button(act, 'small primary', 'JOIN', () => this.h.join(l.room));
        if (s && l.room !== s.code) {
          const ib = button(act, 'small', 'INVITE', () => {
            net.invite(f.code);
            ib.textContent = 'SENT';
          });
        }
      }
      button(act, 'small', 'REMOVE', () => net.remove(f.code));
    }
  }
}
