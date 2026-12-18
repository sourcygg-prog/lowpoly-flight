import { Account, DEVELOPERS } from '../net/Account';
import { el, isolate, onTap, toggleClass } from './dom';

/**
 * First screen: who is playing. The three developers sign in with a PIN, which also
 * unlocks their saved game on every device; anybody else plays as a guest under a name
 * of their choice. A device remembers the last sign-in, so this only shows once.
 */
export class LoginScreen {
  private readonly root: HTMLElement;
  private readonly body: HTMLElement;
  private resolve: ((a: Account) => void) | null = null;

  private constructor(parent: HTMLElement) {
    this.root = el('div', 'scrim login', parent);
    isolate(this.root);
    const card = el('div', 'login-card', this.root);
    const brand = el('div', 'login-brand', card);
    el('div', 'logo', brand, '✈');
    const t = el('div', '', brand);
    el('div', 'name', t, 'LOW-POLY FLIGHT');
    el('div', 'sub', t, 'GELSENKIRCHEN · RUHR');
    this.body = el('div', 'login-body', card);
  }

  /** Shows the screen (unless this device is signed in) and resolves with the account. */
  static async run(parent: HTMLElement): Promise<Account> {
    const saved = Account.restore();
    if (saved) {
      if (!saved.dev) return saved;
      await saved.load(3500);
      const open = Account.create(saved.name, Account.OPEN);
      if (open.pubkey !== saved.pubkey) {
        // signed in earlier with a PIN: carry that save over to the code-free profile
        open.remember();
        open.save(true);
        return open;
      }
      return saved;
    }
    const s = new LoginScreen(parent);
    return new Promise((res) => {
      s.resolve = (a) => {
        s.root.remove();
        res(a);
      };
      s.pick();
    });
  }

  private pick(): void {
    const b = this.body;
    b.replaceChildren();
    el('div', 'login-h', b, 'WHO IS FLYING?');
    const devs = el('div', 'login-devs', b);
    for (const n of DEVELOPERS) {
      const btn = el('button', 'login-dev', devs);
      btn.type = 'button';
      el('span', 'av', btn, n[0]);
      el('span', 'nm', btn, n);
      el('span', 'tag', btn, 'DEVELOPER');
      onTap(btn, () => void this.enter(n, btn));
    }
    el('div', 'login-or', b, 'OR PLAY AS GUEST');
    const row = el('div', 'login-row', b);
    const inp = el('input', 'field', row);
    inp.placeholder = 'YOUR NAME';
    inp.maxLength = 16;
    inp.autocomplete = 'off';
    for (const t of ['pointerdown', 'pointerup', 'pointermove'] as const) inp.addEventListener(t, (e) => e.stopPropagation());
    const go = el('button', 'btn small primary', row, 'PLAY');
    go.type = 'button';
    const msg = el('div', 'login-msg', b, 'Guests keep their progress on this device only.');
    const start = () => {
      const v = inp.value.trim();
      if (v.length < 2) {
        msg.textContent = 'Type a name with at least two letters.';
        return;
      }
      if ((DEVELOPERS as readonly string[]).includes(v.toUpperCase())) {
        void this.enter(v.toUpperCase(), go);
        return;
      }
      const a = Account.create(v, null);
      a.remember();
      this.resolve?.(a);
    };
    onTap(go, start);
    inp.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') start();
      e.stopPropagation();
    });
  }

  /** Developers: tap and you are in, with the saved game from any device. */
  private async enter(name: string, btn: HTMLElement): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    toggleClass(btn, 'loading', true);
    const a = Account.create(name, Account.OPEN);
    await a.load(4000);
    a.remember();
    this.resolve?.(a);
  }

  private busy = false;

  private pin(name: string): void {
    const b = this.body;
    b.replaceChildren();
    el('div', 'login-h', b, `SIGN IN · ${name}`);
    el('p', 'login-p', b, 'Enter your PIN (4 to 8 digits). The first time, the PIN you choose here becomes yours: write it down. It unlocks your saved game on every device.');
    const row = el('div', 'login-row', b);
    const inp = el('input', 'field pin', row);
    inp.type = 'password';
    inp.inputMode = 'numeric';
    inp.maxLength = 8;
    inp.autocomplete = 'off';
    for (const t of ['pointerdown', 'pointerup', 'pointermove'] as const) inp.addEventListener(t, (e) => e.stopPropagation());
    const go = el('button', 'btn small primary', row, 'SIGN IN');
    go.type = 'button';
    const msg = el('div', 'login-msg', b, '');
    const back = el('button', 'btn small', b, 'BACK');
    back.type = 'button';
    onTap(back, () => this.pick());
    let busy = false;
    const submit = async () => {
      const p = inp.value.trim();
      if (!/^\d{4,8}$/.test(p) || busy) {
        msg.textContent = 'The PIN has 4 to 8 digits.';
        return;
      }
      busy = true;
      msg.textContent = 'Looking for your saved game ...';
      const a = Account.create(name, p);
      const found = await a.load(6000);
      busy = false;
      if (found) {
        a.remember();
        this.resolve?.(a);
        return;
      }
      this.confirmNew(a, name);
    };
    onTap(go, () => void submit());
    inp.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') void submit();
      e.stopPropagation();
    });
    window.setTimeout(() => inp.focus(), 50);
  }

  private confirmNew(a: Account, name: string): void {
    const b = this.body;
    b.replaceChildren();
    el('div', 'login-h', b, `NEW PROFILE · ${name}`);
    el('p', 'login-p', b, 'No saved game was found for this name and PIN. If you have played before, the PIN is probably different: go back and try again. Otherwise start a new profile with this PIN.');
    const row = el('div', 'login-row', b);
    const create = el('button', 'btn small primary', row, 'START NEW PROFILE');
    create.type = 'button';
    const back = el('button', 'btn small', row, 'TRY ANOTHER PIN');
    back.type = 'button';
    onTap(create, () => {
      a.remember();
      a.save(true);
      this.resolve?.(a);
    });
    onTap(back, () => this.pin(name));
    toggleClass(b, 'warn', true);
  }
}
