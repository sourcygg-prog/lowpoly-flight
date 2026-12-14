import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { AIRCRAFT, type AircraftId } from './AircraftConfig';
import { AircraftModel } from './Aircraft';
import { Atmosphere, QUALITY, type Quality } from './Atmosphere';
import { AudioEngine } from './Audio';
import { CameraRig } from './CameraRig';
import { Clouds } from './Clouds';
import { CITY_QUALITY } from './City';
import { Effects } from './Effects';
import { Wreckage, type WreckBody } from './Wreckage';
import { FlightPhysics, FLAP_STOPS, type ControlInput } from './FlightPhysics';
import { Input, type GameAction } from './Input';
import { loadSettings, saveSettings, type SettingsData } from './Settings';
import { World, type Airport, type GroundSample } from './World';
import { M_TO_FT, M_TO_NM, MS_TO_FPM, MS_TO_KT, clamp, wrap360 } from './math';
import { Hud, type HudState } from '../ui/Hud';
import { TouchControls } from '../ui/TouchControls';
import { Menu } from '../ui/Menu';
import { CrashDialog, LoadingScreen, StartDialog } from '../ui/Overlays';

const BASE = `${import.meta.env.BASE_URL}models/`;
const RAD = 180 / Math.PI;
/** pseudo airport id for the airborne start over the city */
export const AIR_START = 'AIR';

const _fwd = new THREE.Vector3();
const _right = new THREE.Vector3();
const _up = new THREE.Vector3();
const _v = new THREE.Vector3();
const _w = new THREE.Vector3();
const _sample: GroundSample = { height: 0, surface: 'ground' };

export class Game {
  private readonly canvas: HTMLCanvasElement;
  private readonly ui: HTMLElement;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly atmosphere: Atmosphere;
  private readonly rig: CameraRig;
  private readonly loader = new GLTFLoader();
  private readonly input = new Input();
  private readonly audio = new AudioEngine();
  private readonly settings: SettingsData;
  private readonly models = new Map<AircraftId, AircraftModel>();
  private envMap: THREE.Texture | null = null;

  private world!: World;
  private model!: AircraftModel;
  private physics!: FlightPhysics;
  private hud!: Hud;
  private touch!: TouchControls;
  private menu!: Menu;
  private crashDlg!: CrashDialog;
  private clouds: Clouds | null = null;

  private paused = true;
  private started = false;
  private navIndex = -1;
  private last = 0;
  private crashShown = false;
  /** seconds since the crash (dialog is shown after the wreck has settled a bit) */
  private crashT = -1;
  private wreck!: Wreckage;
  private readonly fx = new Effects();
  private readonly camFocus = new THREE.Vector3();
  private readonly camHeading = new THREE.Quaternion();
  private wreckFocus: WreckBody | null = null;
  private switching = false;
  private readonly controls: ControlInput = { pitch: 0, roll: 0, yaw: 0, throttle: 0, brakes: false };

  constructor(canvas: HTMLCanvasElement, ui: HTMLElement) {
    this.canvas = canvas;
    this.ui = ui;
    this.settings = loadSettings();
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      powerPreference: 'high-performance',
      stencil: false,
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.0;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.atmosphere = new Atmosphere(this.scene);
    this.rig = new CameraRig(1);
    this.resize();
  }

  async init(): Promise<void> {
    const loading = new LoadingScreen(this.ui);
    try {
      this.envMap = this.atmosphere.buildEnvironment(this.renderer);
      this.world = await World.load(this.loader, BASE, (f) => loading.progress(f * 0.85));
      this.scene.add(this.world.root);
      this.scene.add(this.fx.group);
      this.wreck = new Wreckage(this.world, {
        impact: (p, vel, speed, body, surface) => this.onWreckImpact(p, vel, speed, body, surface),
        scrape: (p, speed, surface) => this.fx.scrape(p, speed, 1 / 90, surface),
      });
      await this.selectAircraft(this.settings.aircraft);
      loading.progress(1);
    } catch (err) {
      console.error(err);
      loading.error(`Assets could not be loaded (${(err as Error).message}). Run "npm run assets" and reload.`);
      return;
    }

    if (this.settings.airportId !== AIR_START && !this.world.airports.some((a) => a.id === this.settings.airportId)) {
      this.settings.airportId = 'EDLE';
    }
    this.buildUi();
    this.applySettings();
    this.spawn(this.settings.airportId);
    this.input.attach();
    this.input.onAction((a) => this.onAction(a));
    this.input.onFirstGesture = () => this.audio.unlock();
    this.rig.attach(this.canvas);
    this.rig.onGesture = () => this.audio.unlock();

    window.addEventListener('resize', () => this.resize());
    window.addEventListener('orientationchange', () => setTimeout(() => this.resize(), 250));
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        if (this.started && !this.paused) this.openMenu();
        this.audio.suspend();
      } else {
        this.audio.resume();
      }
    });
    // block Safari page pinch-zoom gestures
    document.addEventListener('gesturestart', (e) => e.preventDefault());
    document.addEventListener('dblclick', (e) => e.preventDefault());

    loading.hide();
    const start = new StartDialog(this.ui, () => {
      start.hide();
      this.audio.unlock();
      this.started = true;
      this.paused = false;
      this.hud.setVisible(true);
      this.touch.setVisible(true);
    });
    start.set(this.physics.cfg.name, this.spawnLabel(this.settings.airportId), this.world.terrain.meta.attribution,
      this.settings.airportId === AIR_START ? 'ENGINE RUNNING, 1500 FT AGL' : 'ENGINE OFF, BRAKES FREE');
    this.hud.setVisible(false);
    this.touch.setVisible(false);

    this.last = performance.now();
    this.renderer.setAnimationLoop((t) => this.frame(t));
  }

  // ------------------------------------------------------------------ setup
  private buildUi(): void {
    this.hud = new Hud(this.ui);
    this.hud.onNavTap = () => this.onAction('nav');
    this.touch = new TouchControls(this.ui);
    this.touch.onThrottle = (v) => {
      this.audio.unlock();
      this.input.throttle = v;
    };
    this.touch.onBrake = (down) => {
      this.audio.unlock();
      this.input.brakeTouch = down;
    };
    this.touch.onAction = (a) => {
      this.audio.unlock();
      if (a === 'settings') this.openMenu();
      else this.onAction(a);
    };
    this.crashDlg = new CrashDialog(this.ui, () => this.spawn(this.settings.airportId));
    this.menu = new Menu(this.ui, {
      resume: () => this.closeMenu(),
      reset: () => {
        this.spawn(this.settings.airportId);
        this.closeMenu();
      },
      aircraft: (id) => {
        if (id === this.settings.aircraft || this.switching) return;
        this.settings.aircraft = id;
        saveSettings(this.settings);
        void this.selectAircraft(id).then(() => {
          this.applyQuality();
          this.spawn(this.settings.airportId);
        });
      },
      airport: (id) => {
        this.settings.airportId = id;
        saveSettings(this.settings);
        this.spawn(id);
        this.closeMenu();
      },
      sensitivity: (v) => {
        this.settings.sensitivity = v;
        this.input.sensitivity = v;
        saveSettings(this.settings);
      },
      invertPitch: (v) => {
        this.settings.invertPitch = v;
        this.input.invertPitch = v;
        saveSettings(this.settings);
      },
      quality: (q: Quality) => {
        this.settings.quality = q;
        saveSettings(this.settings);
        this.applyQuality();
      },
      volume: (v) => {
        this.settings.volume = v;
        this.audio.setVolume(v);
        saveSettings(this.settings);
      },
    });
  }

  private applySettings(): void {
    this.input.sensitivity = this.settings.sensitivity;
    this.input.invertPitch = this.settings.invertPitch;
    this.audio.setVolume(this.settings.volume);
    this.applyQuality();
  }

  private applyQuality(): void {
    const q = QUALITY[this.settings.quality] ?? QUALITY.medium;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2, q.pixelRatio));
    this.atmosphere.setQuality(q, this.physics.cfg.shadowRadius);
    this.rig.setFar(q.far);
    this.world.city.setQuality(CITY_QUALITY[this.settings.quality] ?? CITY_QUALITY.medium);
    this.fx.density = this.settings.quality === 'low' ? 0.5 : 1;
    this.world.setAnisotropy(Math.min(this.renderer.capabilities.getMaxAnisotropy(), this.settings.quality === 'low' ? 4 : 16));
    if (!this.clouds || this.clouds.mesh.userData.count !== q.clouds) {
      this.clouds?.dispose();
      this.clouds = new Clouds(q.clouds, this.world.terrain.meta.size * 0.55, this.atmosphere.sunDir);
      this.clouds.mesh.userData.count = q.clouds;
      this.scene.add(this.clouds.mesh);
    }
    this.resize();
  }

  private async selectAircraft(id: AircraftId): Promise<void> {
    this.switching = true;
    try {
      const cfg = AIRCRAFT[id];
      let model = this.models.get(id);
      if (!model) {
        const gltf = await this.loader.loadAsync(`${BASE}${cfg.model}`);
        model = new AircraftModel(gltf, cfg, this.envMap);
        this.models.set(id, model);
      }
      if (this.model) {
        this.clearWreck();
        this.model.root.removeFromParent();
      }
      this.model = model;
      this.scene.add(model.root);
      this.physics = new FlightPhysics(cfg, model.gearPoints, model.colliders());
      this.hud?.setAfterburnerCell(cfg.afterburnerThrust > 0);
    } finally {
      this.switching = false;
    }
  }

  private airport(id: string): Airport {
    return this.world.airports.find((a) => a.id === id) ?? this.world.airports[0];
  }

  private airportLabel(ap: Airport): string {
    return `${ap.id} RWY ${ap.designator.split('/')[0]}`;
  }

  private spawnLabel(id: string): string {
    return id === AIR_START ? `${this.world.terrain.meta.city.name.toUpperCase()} AIR START` : this.airportLabel(this.airport(id));
  }

  /** Airborne start south-west of the city, heading for its centre at 1500 ft above ground. */
  private spawnAir(): void {
    const [cx, cz] = this.world.terrain.meta.city.centroid;
    const cfg = this.physics.cfg;
    const dir = new THREE.Vector3(0.62, 0, -0.78).normalize(); // toward NNE
    const pos = new THREE.Vector3(cx, 0, cz).addScaledVector(dir, -7000);
    pos.y = this.world.terrain.height(pos.x, pos.z) + 460;
    const heading = Math.atan2(dir.x, -dir.z);
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), -heading);
    const fast = cfg.id === 'f15e';
    this.physics.resetAir(pos, q, fast ? 160 : 125, fast ? 0.55 : 0.62);
    this.input.throttle = fast ? 0.55 : 0.62;
  }

  private clearWreck(): void {
    this.wreck?.clear();
    this.fx.clear();
    this.model?.reassemble();
    this.wreckFocus = null;
    this.crashT = -1;
  }

  private spawn(id: string): void {
    this.clearWreck();
    this.input.clearAxes();
    this.rig.snap();
    this.crashDlg.hide();
    this.crashShown = false;
    this.hud.setAfterburnerCell(this.physics.cfg.afterburnerThrust > 0);
    if (id === AIR_START) {
      this.spawnAir();
      this.hud.flash(`${this.spawnLabel(id)}  GEAR UP`, 'info', 5);
      return;
    }
    const ap = this.airport(id);
    const { position, quaternion } = this.world.runwayStart(ap, this.physics.cfg.id === 'b747' ? 130 : 80);
    this.physics.reset(position, quaternion);
    this.input.throttle = 0;
    this.hud.flash(`${this.airportLabel(ap)}  ENGINE OFF`, 'info', 5);
  }

  // ------------------------------------------------------------------ actions
  private onAction(a: GameAction): void {
    if (!this.started) return;
    if (a === 'pause') {
      if (this.menu.isOpen) this.closeMenu();
      else this.openMenu();
      return;
    }
    if (a === 'reset') {
      this.spawn(this.settings.airportId);
      if (this.menu.isOpen) this.closeMenu();
      return;
    }
    if (this.paused) return;
    const p = this.physics;
    switch (a) {
      case 'flaps':
        p.cycleFlaps();
        break;
      case 'engine':
        p.toggleEngine();
        break;
      case 'gear':
        if (!p.toggleGear()) this.hud.flash('GEAR LOCKED  WEIGHT ON WHEELS', 'caution', 2.5);
        break;
      case 'camera':
        this.rig.cycle();
        break;
      case 'nav': {
        this.navIndex = this.navIndex + 1 >= this.world.airports.length ? -1 : this.navIndex + 1;
        break;
      }
      default:
        break;
    }
  }

  private openMenu(): void {
    this.paused = true;
    this.input.clearAxes();
    this.menu.open(this.settings, this.world.airports, this.world.terrain.meta.city.name, this.world.terrain.meta.attribution);
  }

  private closeMenu(): void {
    this.menu.close();
    this.paused = !this.started;
    this.last = performance.now();
  }

  private resize(): void {
    const w = this.canvas.clientWidth || window.innerWidth;
    const h = this.canvas.clientHeight || window.innerHeight;
    this.renderer.setSize(w, h, false);
    this.rig.setAspect(w / h);
  }

  // ------------------------------------------------------------------ frame
  private frame(now: number): void {
    const dt = clamp((now - this.last) / 1000, 0, 0.1);
    this.last = now;
    const p = this.physics;
    const input = this.input;
    input.update(dt);
    const c = this.controls;
    c.pitch = input.pitch;
    c.roll = input.roll;
    c.yaw = input.yaw;
    c.throttle = input.throttle;
    c.brakes = input.brakes;

    if (!this.paused && !this.switching) p.update(dt, c, this.world);

    for (const ev of p.events) {
      if (ev.type === 'touchdown') {
        const fpm = ev.rate * MS_TO_FPM;
        const level = ev.rate < 2 ? 'info' : ev.rate < 4 ? 'caution' : 'warn';
        const word = ev.rate < 2 ? 'TOUCHDOWN' : ev.rate < 4 ? 'FIRM' : 'HARD';
        this.hud.flash(`${word}  -${Math.round(fpm)} FPM`, level, 4);
        this.audio.touchdown(clamp(ev.rate / 5, 0.1, 1));
      } else if (ev.type === 'tailstrike') {
        this.hud.flash('TAIL STRIKE', 'caution', 3);
        this.audio.touchdown(0.25);
      } else if (ev.type === 'partLost') {
        this.onPartLost(ev.id, ev.label, ev.point, ev.vel, ev.cause);
      } else if (ev.type === 'splash') {
        this.fx.splash(ev.point, p.vel, p.cfg.id === 'b747' ? 30 : 16);
      } else if (ev.type === 'crash') {
        this.onCrash(ev.breakup, ev.point);
      }
    }
    p.events.length = 0;
    const simDt = this.paused ? 0 : dt;
    if (p.crashed) {
      this.crashT += simDt;
      const wait = p.breakup ? 4 : 2.5;
      if (!this.crashShown && this.crashT > wait) {
        this.crashShown = true;
        this.crashDlg.show(p.lost.size > 0 ? `${p.crashReason} · ${p.lost.size} PARTS LOST` : p.crashReason);
      }
    }

    const m = this.model;
    m.update(p, simDt);
    this.wreck.update(simDt);
    for (let i = 0; i < p.scrapeCount && simDt > 0; i += 1) {
      const sc = p.scrapes[i];
      this.world.ground(sc.p.x, sc.p.z, _sample);
      this.fx.scrape(sc.p, sc.speed, simDt, _sample.surface);
    }
    for (const b of this.wreck.bodies) {
      if (b.trail && !b.sleeping && !b.sunk && b.vel.lengthSq() > 25) this.fx.trail(b.group.position, b.vel, simDt, b.trail === 'fire');
    }
    this.fx.update(simDt, (x, z) => this.world.terrain.height(x, z));

    const cfg = p.cfg;
    let focus = m.root.position;
    let focusQ = m.root.quaternion;
    let chaseDist = cfg.chaseDistance;
    if (this.wreckFocus) {
      // follow the main wreck piece without its tumbling
      this.camFocus.lerp(this.wreckFocus.group.position, this.crashT < 0.05 ? 1 : 1 - Math.exp(-6 * dt));
      focus = this.camFocus;
      focusQ = this.camHeading;
      chaseDist = cfg.chaseDistance * 1.8;
    }
    this.rig.update(dt, {
      position: focus,
      quaternion: focusQ,
      cockpitEye: m.cockpitEye,
      chaseDistance: chaseDist,
      chaseHeight: cfg.chaseHeight * (this.wreckFocus ? 2 : 1),
      shake: this.paused ? 0 : Math.max(p.buffet, this.crashT >= 0 && this.crashT < 1.2 && p.breakup ? 1.2 - this.crashT : 0),
    });
    const cam = this.rig.camera;
    this.atmosphere.update(cam.position, focus);
    this.world.city.update(cam.position.x, cam.position.z);

    if (this.started) {
      this.hud.update(this.hudState(), dt);
      this.touch.update({
        throttle: input.throttle,
        hasAfterburner: cfg.afterburnerThrust > 0,
        flapsTarget: FLAP_STOPS[p.flapsIndex],
        gear: p.gearPos > 0.99 ? 'DN' : p.gearPos < 0.01 ? 'UP' : 'TRANS',
        engine: p.engine,
        brakes: input.brakes,
        camera: this.rig.mode,
      });
    }

    const thrustFrac = p.thrust / (cfg.maxThrust + cfg.afterburnerThrust);
    this.audio.update({
      spool: p.spool,
      thrustFrac: clamp(thrustFrac, 0, 1),
      afterburner: p.abLevel,
      airspeed: p.tas,
      stallWarning: p.stallWarning,
      engineRunning: p.engine === 'running',
      jet: cfg.id === 'f15e' ? 'fighter' : 'airliner',
      cockpit: this.rig.mode === 'cockpit',
      paused: this.paused || p.crashed,
    });

    this.renderer.render(this.scene, cam);
  }

  // ------------------------------------------------------------------ damage
  private onPartLost(id: string, label: string, point: THREE.Vector3, vel: THREE.Vector3, cause: string): void {
    const p = this.physics;
    const part = this.model.detach(id, this.scene);
    const role = part?.def.role ?? 'gear';
    if (part) {
      const spin = role === 'gear' ? 1.5 : role === 'engine' ? 2.5 : 4;
      _w.set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).multiplyScalar(spin * 2);
      // parts torn off in flight fall back and away from the aircraft
      _v.copy(vel);
      if (!p.onGround && cause !== 'GEAR COLLAPSE') _v.multiplyScalar(0.92).add(_w.clone().multiplyScalar(1.5));
      const body = this.wreck.add(part, _v, _w, role === 'engine' || role === 'wing' ? 'fire' : null);
      if (role === 'wing' || role === 'engine') {
        // burning fuel at the break on the aircraft and on the separated piece
        this.fx.attachFire(this.model.root, part.pivot.clone().multiplyScalar(role === 'wing' ? 0.35 : 1), p.cfg.id === 'b747' ? 2.6 : 1.6, 40, 0.8, 1);
        this.fx.attachFire(body.group, new THREE.Vector3(), p.cfg.id === 'b747' ? 2.2 : 1.4, 30, 0.6, 1);
      }
    }
    if (cause === 'GEAR COLLAPSE') {
      if (id === 'gear_front') this.hud.flash('GEAR COLLAPSE', 'warn', 5);
    } else {
      this.hud.flash(`${label} LOST`, 'warn', 5);
    }
    this.fx.sparkBurst(point, vel, role === 'gear' ? 10 : 24, 10);
    if (cause !== 'OVERSPEED') this.fx.explosion(point, vel, role === 'wing' || role === 'engine' ? 4 : 2, part?.color ?? new THREE.Color('#9AA0A6'));
    this.audio.touchdown(role === 'gear' ? 0.5 : 0.8);
  }

  private onCrash(breakup: boolean, point: THREE.Vector3): void {
    const p = this.physics;
    const m = this.model;
    this.crashT = 0;
    this.audio.impact();
    const heading = Math.atan2(p.crashVel.x, -p.crashVel.z);
    this.camHeading.setFromAxisAngle(_up.set(0, 1, 0), -(Number.isFinite(heading) && p.crashVel.lengthSq() > 1 ? heading : 0));
    this.camFocus.copy(m.root.position);
    if (!breakup) return;

    // the airframe comes apart: every remaining piece becomes debris
    const big = p.cfg.id === 'b747';
    const speed = p.crashVel.length();
    this.world.ground(point.x, point.z, _sample);
    const water = _sample.surface === 'water';
    const omegaW = p.crashOmega.clone().applyQuaternion(m.root.quaternion);
    m.root.updateMatrixWorld(true);
    for (const part of m.parts) {
      if (part.detached) continue;
      const r = part.pivot.clone().applyQuaternion(m.root.quaternion);
      const piece = m.detach(part.def.id, this.scene);
      if (!piece) continue;
      // energy goes into the ground; the rest scatters the pieces
      _v.crossVectors(omegaW, r).add(p.crashVel).multiplyScalar(part.def.role === 'core' ? 0.55 : 0.7);
      const scatter = Math.min(speed * 0.22, 30) * (part.def.role === 'core' ? 0.3 : 1);
      _v.x += (Math.random() - 0.5) * scatter + r.x * 0.15 * scatter / Math.max(1, r.length());
      _v.z += (Math.random() - 0.5) * scatter + r.z * 0.15 * scatter / Math.max(1, r.length());
      _v.y = Math.abs(_v.y) * 0.25 + Math.random() * scatter * 0.5;
      const spinMax = part.def.role === 'core' ? 1.2 : 6;
      _w.set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).multiplyScalar(spinMax * Math.min(1, speed / 40) * 2).add(omegaW);
      const body = this.wreck.add(piece, _v, _w, null);
      if (!water && (part.def.role === 'core' || part.def.role === 'wing' || part.def.role === 'engine')) {
        const s = (big ? 1.7 : 1) * (part.def.role === 'core' ? 3.2 : 1.8);
        this.fx.attachFire(body.group, new THREE.Vector3(), s, 35 + Math.random() * 25, 1, 1);
      }
    }
    this.wreckFocus = this.wreck.main();
    if (this.rig.mode === 'cockpit') this.rig.mode = 'chase';
    const size = (big ? 24 : 13) * Math.min(1.4, 0.5 + speed / 80);
    if (water) this.fx.splash(point, p.crashVel, size * 1.4);
    else this.fx.explosion(point, p.crashVel, size, m.parts[m.parts.length - 1]?.color ?? new THREE.Color('#9AA0A6'));
  }

  private onWreckImpact(pt: THREE.Vector3, vel: THREE.Vector3, speed: number, body: WreckBody, surface: string): void {
    if (surface === 'water') {
      this.fx.splash(pt, vel, Math.min(14, 3 + speed * 0.3));
      return;
    }
    this.fx.sparkBurst(pt, vel, Math.min(30, Math.round(speed)), 8);
    if (speed > 22) this.fx.explosion(pt, vel, Math.min(5, body.radius * 0.3 + speed * 0.04), body.part.color);
    if (speed > 14 && this.crashT < 0) this.audio.touchdown(Math.min(1, speed / 40));
  }

  private hudState(): HudState {
    const p = this.physics;
    const q = this.model.root.quaternion;
    _fwd.set(0, 0, -1).applyQuaternion(q);
    _right.set(1, 0, 0).applyQuaternion(q);
    _up.set(0, 1, 0).applyQuaternion(q);
    const pos = this.model.root.position;
    const target = this.navIndex < 0 ? this.world.nearestAirport(pos.x, pos.z) : this.world.airports[this.navIndex];
    const dx = target.position[0] - pos.x;
    const dz = target.position[2] - pos.z;
    const wheelsAlt = pos.y - p.gearHeight;
    const airborne = !p.onGround;
    const vy = p.vel.y;
    const aglM = Math.max(0, p.agl);
    const gearState = p.gearPos > 0.99 ? 'DN' : p.gearPos < 0.01 ? 'UP' : 'TRANS';
    return {
      ias: p.ias * MS_TO_KT,
      gs: Math.hypot(p.vel.x, p.vel.z) * MS_TO_KT,
      mach: p.mach,
      alt: wheelsAlt * M_TO_FT,
      agl: aglM * M_TO_FT,
      groundAlt: (wheelsAlt - p.agl) * M_TO_FT,
      vsi: vy * MS_TO_FPM,
      hdg: wrap360(Math.atan2(_fwd.x, -_fwd.z) * RAD),
      pitch: Math.asin(clamp(_fwd.y, -1, 1)) * RAD,
      roll: Math.atan2(-_right.y, _up.y) * RAD,
      alpha: p.alpha * RAD,
      beta: p.beta * RAD,
      g: p.gLoad,
      throttle: this.input.throttle,
      afterburner: p.abLevel,
      hasAfterburner: p.cfg.afterburnerThrust > 0,
      flaps: p.flapsDeg,
      flapsTarget: FLAP_STOPS[p.flapsIndex],
      gear: gearState,
      brakes: this.input.brakes,
      engine: p.engine,
      stallKt: p.stallSpeed * MS_TO_KT,
      vneKt: p.cfg.vne,
      stallWarning: p.stallWarning,
      pullUp: airborne && aglM < 600 && vy < -6 && aglM / -vy < 8,
      gearWarning: airborne && gearState !== 'DN' && aglM < 300 && vy < -1 && p.ias * MS_TO_KT < (p.cfg.id === 'b747' ? 200 : 220),
      overspeed: p.overspeed,
      engineHint: p.engine === 'off' && this.input.throttle > 0.05 && !p.crashed,
      nav: {
        id: target.id,
        name: target.name,
        designator: target.designator,
        elevFt: target.elevation * M_TO_FT,
        brg: wrap360(Math.atan2(dx, -dz) * RAD),
        dstNm: Math.hypot(dx, dz) * M_TO_NM,
        auto: this.navIndex < 0,
      },
    };
  }
}
