import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { AIRCRAFT, type AircraftId } from './AircraftConfig';
import { AircraftModel } from './Aircraft';
import { Atmosphere, QUALITY, type Quality } from './Atmosphere';
import { AudioEngine } from './Audio';
import { CameraRig } from './CameraRig';
import { Clouds } from './Clouds';
import { SATELLITE_PRESETS, SatelliteLayer } from './Satellite';
import { TREE_QUALITY, Trees } from './Trees';
import { COCKPIT_LAYER, Cockpit, type CockpitAction } from './Cockpit';
import { Airports } from './Airports';
import { GroundOps } from './GroundOps';
import { Walker } from './Walker';
import { FollowMe } from './Vehicles';
import type { Account } from '../net/Account';
import { CITY_QUALITY } from './City';
import { Effects } from './Effects';
import { Wreckage, type WreckBody } from './Wreckage';
import { ReplayPlayer, ReplayRecorder } from './Replay';
import { RemotePlayers, SEND_HZ } from './Remote';
import { Net, type RoomSession } from '../net/Net';
import { STATE_LEN, type AcId, type CrewAction, type RoomEvent } from '../net/Protocol';
import { HomeScreen, MultiplayerScreen } from '../ui/Home';
import { ChatPanel, type ChatTab } from '../ui/Chat';
import { collide, reach, type Body } from './Collision';
import { cleanText } from '../net/Protocol';
import type { GlobalChat } from '../net/GlobalChat';
import { FlightPhysics, FLAP_STOPS, type ControlInput } from './FlightPhysics';
import { Input, type GameAction } from './Input';
import { loadSettings, saveSettings, type SettingsData } from './Settings';
import { World, type Airport, type GroundSample } from './World';
import { M_TO_FT, M_TO_NM, MS_TO_FPM, MS_TO_KT, clamp, wrap360 } from './math';
import { Hud, type HudState } from '../ui/Hud';
import { TouchControls } from '../ui/TouchControls';
import { Menu } from '../ui/Menu';
import { CrashDialog, LoadingScreen, ReplayOverlay, StartDialog } from '../ui/Overlays';
import { FlightUi, type UiTarget } from '../ui/GameUi';
import { CareerBoard, ResultDialog } from '../ui/CareerScreens';
import { Career, Mission, RANKS, fmtTime, type Job } from './Career';

const BASE = `${import.meta.env.BASE_URL}models/`;
const _ndc = new THREE.Vector2();
const _tugEye = new THREE.Vector3(0, 2.3, 1.0);
const _crewEye = new THREE.Vector3();
const _far = new THREE.Vector3(1e9, 0, 0);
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
  private flightUi!: FlightUi;
  private career: Career | null = null;
  private board: CareerBoard | null = null;
  private resultDlg: ResultDialog | null = null;
  private mission: Mission | null = null;
  private missionEndT = 0;
  private touch!: TouchControls;
  private menu!: Menu;
  private crashDlg!: CrashDialog;
  private clouds: Clouds | null = null;
  private sat: SatelliteLayer | null = null;
  private trees: Trees | null = null;

  private paused = true;
  private started = false;
  private navIndex = -1;
  private readonly cockpits = new Map<AircraftId, Cockpit>();
  private readonly raycaster = new THREE.Raycaster();
  private cpTip: HTMLElement | null = null;
  private cpDrag: { id: number; y: number; thr: number; moved: boolean } | null = null;
  private hudFull = false;
  private airfields: Airports | null = null;
  /** tow tractor phase at the stand (null when flying or after release) */
  private ground: GroundOps | null = null;
  /** multiplayer: on foot (walker set), co-pilot in another player's aircraft (crewOf >= 0) */
  private walker: Walker | null = null;
  private crewOf = -1;
  private crewCockpits = new Map<AcId, Cockpit>();
  private crewKnown = '';
  /** the pilot's job as last broadcast (when we are co-pilot) */
  private crewJob: { title: string; items: [string, string][]; foot: string; t: number } | null = null;
  private jobSendT = 0;
  private jobsUi: HTMLElement | null = null;
  private crewPrev = { gear: 1, onGround: true, alt: 0 };
  private crewTasks = { flaps: false, gearUp: false, gearDown: false, landed: false };
  private tugUi: HTMLElement | null = null;
  /** yellow car leading the aircraft from the apron to the runway */
  private follow: FollowMe | null = null;
  /** contact height of the drawn ground, for vehicles */
  private readonly contact = { height: (x: number, z: number) => this.world.ground(x, z, _sample).height };
  /** airport whose taxi route is shown while on the ground */
  private routeAp: string | null = null;
  private last = 0;
  private crashShown = false;
  /** seconds since the crash (dialog is shown after the wreck has settled a bit) */
  private crashT = -1;
  private wreck!: Wreckage;
  private readonly fx = new Effects();
  private readonly camFocus = new THREE.Vector3();
  private readonly camHeading = new THREE.Quaternion();
  private wreckFocus: WreckBody | null = null;
  // crash replay
  private readonly recorders = new Map<AircraftId, ReplayRecorder>();
  private recorder: ReplayRecorder | null = null;
  private readonly replay = new ReplayPlayer();
  private replayUi!: ReplayOverlay;
  private replayDone = false;
  private crashRecT = 0;
  private readonly crashPoint = new THREE.Vector3();
  private readonly replayCam = { position: new THREE.Vector3(), target: new THREE.Vector3() };
  // home + multiplayer
  private home!: HomeScreen;
  private mpScreen: MultiplayerScreen | null = null;
  private net: Net | null = null;
  private remote!: RemotePlayers;
  private readonly pristine = new Map<AircraftId, THREE.Group>();
  private sendAcc = 0;
  private readonly stateBuf: number[] = new Array(STATE_LEN).fill(0);
  // chat + collisions
  private chat!: ChatPanel;
  private globalChat: GlobalChat | null = null;
  private readonly hitCooldown = new Map<number, number>();
  private readonly reachOf = new Map<AircraftModel, number>();
  private rosterNames = new Map<number, string>();
  private ownBody: Body | null = null;
  private switching = false;
  private readonly controls: ControlInput = { pitch: 0, roll: 0, yaw: 0, throttle: 0, brakes: false };

  private readonly account: Account;
  private statusT = 0;

  constructor(canvas: HTMLCanvasElement, ui: HTMLElement, account: Account) {
    this.canvas = canvas;
    this.ui = ui;
    this.account = account;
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
      this.sat = new SatelliteLayer(this.world.terrain, SATELLITE_PRESETS[this.settings.quality] ?? SATELLITE_PRESETS.medium);
      this.sat.enabled = this.settings.photos;
      this.scene.add(this.sat.root);
      this.airfields = new Airports(this.world, this.world.city);
      this.scene.add(this.airfields.root);
      void Promise.all([this.loadPristine('a320'), this.loadPristine('b747')])
        .then(([a320, b747]) => this.airfields?.placeStatics({ a320, b747 }))
        .catch((e) => console.warn('parked aircraft:', e));
      const trees = new Trees(this.world.terrain, TREE_QUALITY[this.settings.quality] ?? TREE_QUALITY.medium);
      try {
        await trees.load(BASE);
        this.trees = trees;
        this.scene.add(trees.root);
      } catch (e) {
        console.warn('trees disabled:', e);
      }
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
    // who is online, and the saved game of developer accounts
    this.account.onOnline = () => {
      const list = this.account.list();
      this.home.setOnline(list, this.account.pubkey);
      this.mpScreen?.setOnline(list, this.account.pubkey);
    };
    this.account.startPresence();
    this.account.onOnline();
    window.setInterval(() => this.account.save(), 15000);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') this.account.save(true);
    });
    this.attachCockpitPointer();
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
    this.showHome();

    this.last = performance.now();
    this.renderer.setAnimationLoop((t) => this.frame(t));
    // chat and friends are online from the start
    this.ensureNet();
    void this.startGlobalChat();
  }

  // ------------------------------------------------------------------ setup
  private buildUi(): void {
    this.hud = new Hud(this.ui);
    this.flightUi = new FlightUi(this.ui);
    this.flightUi.setVisible(false);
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
    this.crashDlg = new CrashDialog(this.ui, () => this.respawn());
    this.replayUi = new ReplayOverlay(this.ui);
    this.remote = new RemotePlayers(this.scene, this.ui, {
      makeModel: (ac) => this.makeRemoteModel(ac),
      breakApart: (model, vel, omegaW, point) => this.breakApart(model, vel, omegaW, point),
      loosePart: (model, part, vel) => {
        model.root.updateMatrixWorld(true);
        const pt = model.part(part)?.pivot.clone().applyMatrix4(model.root.matrixWorld) ?? model.root.position.clone();
        this.loosePart(model, part, pt, vel, 'REMOTE', false);
      },
      restore: (model) => this.restoreModel(model),
    });
    this.home = new HomeScreen(this.ui, {
      career: () => this.openCareer(),
      singleplayer: () => this.startSingleplayer(),
      multiplayer: () => this.openMultiplayer(),
      settings: () => {
        this.home.hide();
        this.openMenu(false);
      },
      aircraft: (id) => this.chooseAircraft(id),
    });
    this.chat = new ChatPanel(this.ui);
    this.chat.onSend = (tab, text) => this.sendChat(tab, text);
    this.chat.onFocusChange = (f) => {
      if (f) this.input.clearAxes();
    };
    this.chat.setStatus('global', 'CONNECTING ...');
    this.chat.setStatus('group', 'FRIENDS ONLINE AND YOUR SERVER');
    this.menu = new Menu(this.ui, {
      resume: () => this.closeMenu(),
      reset: () => {
        this.respawn();
        this.closeMenu();
      },
      aircraft: (id) => this.chooseAircraft(id),
      home: () => {
        this.closeMenu();
        this.leaveServer();
        this.showHome();
      },
      multiplayer: () => {
        this.menu.close();
        this.openMultiplayer();
      },
      leaveServer: () => {
        this.leaveServer();
        this.closeMenu();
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
      photos: (v) => {
        this.settings.photos = v;
        if (this.sat) this.sat.enabled = v;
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
    this.sat?.setOptions(SATELLITE_PRESETS[this.settings.quality] ?? SATELLITE_PRESETS.medium);
    this.trees?.setQuality(TREE_QUALITY[this.settings.quality] ?? TREE_QUALITY.medium);
    this.sat?.setAnisotropy(Math.min(this.renderer.capabilities.getMaxAnisotropy(), this.settings.quality === 'low' ? 2 : 8));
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
        const scene = await this.loadPristine(id);
        model = new AircraftModel({ scene: scene.clone(true) }, cfg, this.envMap);
        this.models.set(id, model);
        // airliners: sit in the captain's (left) seat, so the centre post is not in the way
        if (cfg.kind !== 'fighter' && Math.abs(model.cockpitEye.x) < 0.2) model.cockpitEye.x = -0.5;
        const cp = new Cockpit(cfg.kind, model.cockpitEye, this.envMap);
        model.root.add(cp.root);
        this.cockpits.set(id, cp);
        this.recorders.set(id, new ReplayRecorder(model));
      }
      if (this.model) {
        this.clearWreck();
        this.model.root.removeFromParent();
      }
      this.model = model;
      this.scene.add(model.root);
      this.physics = new FlightPhysics(cfg, model.gearPoints, model.colliders());
      this.hud?.setAfterburnerCell(cfg.afterburnerThrust > 0);
      this.recorder = this.recorders.get(id) ?? null;
      this.recorder?.clear();
      const rec = this.recorder;
      this.fx.rec = rec ? (c) => rec.logFx(c) : null;
      this.session?.sendEvent({ k: 'ac', ac: id });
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
  private spawnAir(slot = 0): void {
    const [cx, cz] = this.world.terrain.meta.city.centroid;
    const cfg = this.physics.cfg;
    const dir = new THREE.Vector3(0.62, 0, -0.78).normalize(); // toward NNE
    // other players of a server fly in a loose echelon to the right
    const pos = new THREE.Vector3(cx, 0, cz).addScaledVector(dir, -7000 - slot * 90)
      .addScaledVector(new THREE.Vector3(-dir.z, 0, dir.x), slot * 140);
    pos.y = this.world.terrain.height(pos.x, pos.z) + 460 + slot * 25;
    const heading = Math.atan2(dir.x, -dir.z);
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), -heading);
    const fast = cfg.kind === 'fighter';
    this.physics.resetAir(pos, q, fast ? 160 : 125, fast ? 0.55 : 0.62);
    this.input.throttle = fast ? 0.55 : 0.62;
  }

  private clearWreck(): void {
    this.replay.stop();
    this.replayUi?.hide();
    if (this.model && this.session) {
      this.restoreModel(this.model);
    } else {
      this.wreck?.clear();
      this.fx.clear();
      this.model?.reassemble();
    }
    this.wreckFocus = null;
    this.crashT = -1;
    this.replayDone = false;
    this.recorder?.clear();
  }

  /** Takes a model's pieces out of the wreckage and effects and reassembles it. */
  private restoreModel(model: AircraftModel): void {
    const groups = this.wreck.remove(model.parts);
    groups.add(model.root);
    this.fx.detachFrom(groups);
    model.reassemble();
  }

  private spawn(id: string): void {
    this.endGroundOps(true);
    this.endFollow();
    this.endFoot();
    this.crewOf = -1;
    this.routeAp = null;
    this.airfields?.showRoute(null);
    this.input.parkingBrake = false;
    this.clearWreck();
    this.input.clearAxes();
    this.rig.snap();
    this.crashDlg.hide();
    this.crashShown = false;
    this.hud.setAfterburnerCell(this.physics.cfg.afterburnerThrust > 0);
    this.hud.setVisible(this.started);
    this.flightUi?.setVisible(this.started);
    this.touch.setVisible(this.started);
    this.session?.sendEvent({ k: 'reset' });
    const slot = this.session ? this.session.slot : 0;
    if (id === AIR_START) {
      this.spawnAir(slot);
      this.hud.flash(`${this.spawnLabel(id)}  GEAR UP`, 'info', 5);
      return;
    }
    const ap = this.airport(id);
    this.input.throttle = 0;
    const stand = this.airfields?.stand(ap.id, slot);
    if (stand) {
      // parked at the apron: engines off, parking brake set, taxi out along the blue line
      this.physics.reset(stand.position, stand.quaternion);
      this.input.parkingBrake = true;
      this.routeAp = ap.id;
      if (this.session) {
        // multiplayer: start on foot next to the own aircraft
        this.startFoot();
        this.hud.flash(`${ap.id} · WALK TO YOUR AIRCRAFT OR A FRIEND'S · E AT THE DOOR`, 'info', 7);
        return;
      }
      this.startGroundOps();
      this.hud.flash(`${ap.id} STAND · DRIVE THE TOW TRACTOR TO THE NOSE GEAR`, 'info', 6);
      return;
    }
    const { position, quaternion } = this.world.runwayStart(ap, ({ fighter: 80, narrow: 105, wide: 130 }[this.physics.cfg.kind]) + (slot % 4) * 140);
    this.physics.reset(position, quaternion);
    this.hud.flash(`${this.airportLabel(ap)}  ENGINE OFF`, 'info', 5);
  }

  // ------------------------------------------------------------------ actions
  private onAction(a: GameAction): void {
    if (!this.started || this.replay.active) return;
    if (a === 'pause') {
      if (this.menu.isOpen) this.closeMenu();
      else this.openMenu();
      return;
    }
    if (a === 'reset') {
      this.respawn();
      if (this.menu.isOpen) this.closeMenu();
      return;
    }
    if (this.paused) return;
    const p = this.physics;
    if (a === 'tug' && !this.ground) {
      this.useDoor();
      return;
    }
    if (this.walker && a !== 'camera') return;
    if (this.crewOf >= 0 && a !== 'camera') {
      const map: Partial<Record<GameAction, CrewAction>> = { gear: 'gear', flaps: 'flaps', engine: 'engine', parkBrake: 'parkBrake' };
      const ca = map[a];
      if (ca) {
        this.session?.sendEvent({ k: 'crew', target: this.crewOf, a: ca });
        this.hud.flash(`CO-PILOT: ${{ gear: 'GEAR', flaps: 'FLAPS', flapsUp: 'FLAPS UP', engine: 'ENGINES', parkBrake: 'PARKING BRAKE' }[ca]}`, 'info', 1.5);
      }
      return;
    }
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
      case 'parkBrake':
        this.input.parkingBrake = !this.input.parkingBrake;
        this.hud.flash(this.input.parkingBrake ? 'PARKING BRAKE SET' : 'PARKING BRAKE RELEASED', 'info', 2);
        break;
      case 'hud':
        this.hudFull = !this.hudFull;
        break;
      case 'tug':
        if (this.ground && !this.ground.release()) this.hud.flash('TOW THE AIRCRAFT OUT OF THE STAND FIRST', 'caution', 2.5);
        break;
      case 'jobs':
        this.openCrewJobs();
        break;
      case 'nav': {
        this.navIndex = this.navIndex + 1 >= this.world.airports.length ? -1 : this.navIndex + 1;
        break;
      }
      default:
        break;
    }
  }

  // ------------------------------------------------------------------ cockpit controls
  /** Pointer on the canvas in cockpit view: hover, click and drag the 3D controls. */
  private attachCockpitPointer(): void {
    const c = this.canvas;
    c.addEventListener('pointerdown', (e) => {
      const hit = this.cockpitHit(e.clientX, e.clientY);
      if (!hit) return;
      // the control takes the gesture: the camera does not turn
      e.stopImmediatePropagation();
      e.preventDefault();
      c.setPointerCapture?.(e.pointerId);
      if (hit === 'throttle') {
        this.cpDrag = { id: e.pointerId, y: e.clientY, thr: this.input.throttle, moved: false };
        return;
      }
      this.cockpitAction(hit);
    }, { capture: true });
    c.addEventListener('pointermove', (e) => {
      const d = this.cpDrag;
      if (d && d.id === e.pointerId) {
        e.stopImmediatePropagation();
        // drag up (away from you) = more thrust
        this.input.throttle = clamp(d.thr + (d.y - e.clientY) / 220, 0, 1);
        d.moved = true;
        return;
      }
      if (e.buttons === 0 && e.pointerType === 'mouse') this.cockpitHit(e.clientX, e.clientY, true);
    }, { capture: true });
    const end = (e: PointerEvent) => {
      if (this.cpDrag && this.cpDrag.id === e.pointerId) {
        e.stopImmediatePropagation();
        this.cpDrag = null;
      }
    };
    c.addEventListener('pointerup', end, { capture: true });
    c.addEventListener('pointercancel', end, { capture: true });
  }

  private cockpitHit(x: number, y: number, hoverOnly = false): CockpitAction | null {
    if (!this.started || this.paused || this.rig.mode !== 'cockpit' || this.physics.crashed) return null;
    const cp = this.cockpits.get(this.physics.cfg.id);
    if (!cp || !cp.root.visible) return null;
    const r = this.canvas.getBoundingClientRect();
    _ndc.set(((x - r.left) / r.width) * 2 - 1, -((y - r.top) / r.height) * 2 + 1);
    this.raycaster.setFromCamera(_ndc, this.rig.camera);
    this.raycaster.far = 3;
    this.raycaster.layers.enableAll();
    const hits = this.raycaster.intersectObjects(cp.interactive.map((k) => k.mesh), true);
    const h = hits[0];
    const action = (h?.object.userData.cockpit as CockpitAction | undefined) ?? null;
    let top: THREE.Object3D | null = h ? h.object : null;
    while (top && !cp.interactive.some((k) => k.mesh === top)) top = top.parent;
    const label = top ? cp.interactive.find((k) => k.mesh === top)?.label ?? '' : '';
    this.setCockpitHover(top, x - r.left, y - r.top, label);
    return hoverOnly ? null : action;
  }

  private setCockpitHover(obj: THREE.Object3D | null, x: number, y: number, label = ''): void {
    this.cockpits.get(this.physics.cfg.id)?.setHover(obj);
    if (!this.cpTip) {
      this.cpTip = document.createElement('div');
      this.cpTip.className = 'cockpit-tip hidden';
      this.ui.appendChild(this.cpTip);
    }
    const tip = this.cpTip;
    tip.classList.toggle('hidden', !obj);
    this.canvas.style.cursor = obj ? 'pointer' : '';
    if (obj) {
      tip.textContent = label;
      tip.style.left = `${x}px`;
      tip.style.top = `${y}px`;
    }
  }

  private cockpitAction(a: CockpitAction): void {
    const p = this.physics;
    if (this.paused) return;
    if (a === 'gear') this.onAction('gear');
    else if (a === 'engine') this.onAction('engine');
    else if (a === 'parkBrake') this.onAction('parkBrake');
    else if (a === 'flapsUp') p.flapsIndex = Math.max(0, p.flapsIndex - 1);
    else if (a === 'flapsDown') p.flapsIndex = Math.min(FLAP_STOPS.length - 1, p.flapsIndex + 1);
    this.audio.unlock();
  }

  private openMenu(flying = true): void {
    // on a server the world keeps running for everybody else, so the own flight does too
    if (!this.session || !flying) this.paused = true;
    this.input.clearAxes();
    const s = this.session;
    this.menu.open(this.settings, this.world.airports, this.world.terrain.meta.city.name, this.world.terrain.meta.attribution,
      s && flying ? { code: s.code, players: s.players.length, host: s.isHost } : null, flying);
  }

  private closeMenu(): void {
    this.menu.close();
    this.paused = !this.started;
    this.last = performance.now();
    if (!this.started && !this.mpScreen?.visible) this.home.show(this.settings.aircraft, this.world.terrain.meta.attribution);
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
    if (this.menu.isOpen || this.mpScreen?.visible) {
      c.pitch = 0;
      c.roll = 0;
      c.yaw = 0;
    }
    const showPlay = this.started && !this.menu.isOpen && !this.mpScreen?.visible;
    const notPilot = !!this.walker || this.crewOf >= 0;
    if (notPilot) {
      // own aircraft stays parked while we walk around or ride along
      c.pitch = 0;
      c.roll = 0;
      c.yaw = 0;
      c.throttle = 0;
      c.brakes = true;
      if (this.walker && !this.paused && this.started && !this.menu.isOpen) this.walker.update(dt, input);
    }
    document.body.classList.toggle('on-foot', !!this.walker && showPlay);
    if ((this.walker || this.crewOf >= 0) && !this.footUi) this.buildFootUi();
    if (this.session && !this.jobsBtn) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'btn small primary jobs-btn';
      b.textContent = 'CREW JOBS (J)';
      b.addEventListener('pointerdown', (e) => e.stopPropagation());
      b.addEventListener('click', () => this.openCrewJobs());
      this.ui.appendChild(b);
      this.jobsBtn = b;
    }
    document.body.classList.toggle('crew-seat', this.crewOf >= 0 && showPlay);

    if (this.replay.active) {
      this.replayFrame(dt);
      return;
    }

    const towing = this.ground && this.ground.phase !== 'done';
    document.body.classList.toggle('tug-phase', !!towing && showPlay);
    document.body.classList.toggle('follow-phase', !!this.follow && showPlay && !towing);
    document.body.classList.toggle('mp-pilot', !!this.session && showPlay && !notPilot && !this.mission && !towing);
    if (this.ground) {
      this.ground.update(dt, input, p, this.paused || !this.started);
      const msg = this.ground.takeMessage();
      if (msg) this.hud.flash(msg, 'info', 4);
      if (this.ground.phase === 'done') this.endGroundOps(false);
    }
    if (this.follow && !this.paused) {
      this.follow.update(dt, p.pos);
      const fm = this.follow.takeMessage();
      if (fm) this.hud.flash(fm, 'info', 6);
      if (this.follow.done || (!p.onGround && p.agl > 5)) this.endFollow();
    }
    if (!this.paused && !this.switching && !towing) {
      p.update(dt, c, this.world);
      this.checkCollisions(dt);
    }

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
        this.fx.splash(ev.point, p.vel, { fighter: 16, narrow: 22, wide: 30 }[p.cfg.kind]);
      } else if (ev.type === 'crash') {
        this.onCrash(ev.breakup, ev.point);
      }
    }
    p.events.length = 0;
    const simDt = this.paused ? 0 : dt;
    if (p.crashed) {
      this.crashT += simDt;
      const wait = p.breakup ? 3 : 1.5;
      if (!this.crashShown && this.crashT > wait) {
        if (!this.replayDone && this.startReplay()) return;
        this.showCrashDialog();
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
    if (this.started && !this.replayDone) this.recorder?.step(simDt);
    this.netFrame(dt);

    const cfg = p.cfg;
    let focus = m.root.position;
    let focusQ = m.root.quaternion;
    let chaseDist = cfg.chaseDistance;
    let eye = m.cockpitEye;
    let chaseH = cfg.chaseHeight;
    let crewAc: ReturnType<RemotePlayers['aircraft']> = null;
    if (this.walker) {
      focus = this.walker.pos;
      focusQ = this.walker.quat;
      chaseDist = 5.5;
      chaseH = 1.9;
      eye = Walker.EYE;
    } else if (this.crewOf >= 0) {
      crewAc = this.remote.aircraft(this.crewOf);
      if (!crewAc) {
        this.leaveCrew('PILOT LEFT · YOU ARE BACK ON FOOT');
      } else {
        focus = crewAc.model.root.position;
        focusQ = crewAc.model.root.quaternion;
        chaseDist = crewAc.model.cfg.chaseDistance;
        chaseH = crewAc.model.cfg.chaseHeight;
        eye = this.crewEye(crewAc.model);
      }
    }
    if (towing && this.ground && this.started) {
      if (this.ground.phase === 'drive') {
        // follow the tractor
        focus = this.ground.tug.position;
        focusQ = this.ground.tug.quaternion;
        chaseDist = 14;
        chaseH = 4.5;
        eye = _tugEye;
      } else {
        // towing: stay behind the aircraft a bit further back so the tractor shows ahead
        chaseDist = cfg.chaseDistance * 1.35;
        chaseH = cfg.chaseHeight * 1.5;
      }
    }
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
      cockpitEye: eye,
      chaseDistance: chaseDist,
      chaseHeight: chaseH * (this.wreckFocus ? 2 : 1),
      shake: this.paused ? 0 : Math.max(p.buffet, this.crashT >= 0 && this.crashT < 1.2 && p.breakup ? 1.2 - this.crashT : 0),
    });
    const cam = this.rig.camera;
    this.atmosphere.update(cam.position, focus);
    this.world.city.update(cam.position.x, cam.position.z);
    this.remote.update(dt, cam, this.canvas.clientWidth, this.canvas.clientHeight);

    this.statusT -= dt;
    if (this.statusT <= 0) {
      this.statusT = 2;
      const s = this.session;
      this.account.setStatus(s ? 'server' : this.mission ? 'career' : this.started ? 'flying' : 'menu', s ? s.code : '');
    }
    if (this.started) {
      const hs = this.hudState();
      this.hud.update(hs, dt);
      const cp = this.cockpits.get(cfg.id);
      const inCockpit = this.rig.mode === 'cockpit' && !this.wreckFocus && !p.crashed && !notPilot;
      this.crewFrame(dt, crewAc);
      this.hud.setLayout(inCockpit ? (cfg.kind === 'fighter' ? 'hud' : 'cockpit') : this.hudFull ? 'full' : 'compact');
      document.body.classList.toggle('in-cockpit', inCockpit);
      cp?.update(dt, {
        ias: hs.ias, alt: hs.alt, vsi: hs.vsi, hdg: hs.hdg, pitch: hs.pitch, roll: hs.roll,
        throttle: input.throttle, spool: p.spool, flaps: p.flapsDeg, flapsTarget: FLAP_STOPS[p.flapsIndex],
        gearDown: p.gearDown, gearPos: p.gearPos, engine: p.engine, parkBrake: this.input.parkingBrake,
        brakes: input.brakes, navId: hs.nav.id, navBrg: hs.nav.brg, navDst: hs.nav.dstNm, g: p.gLoad, stall: p.stallWarning,
      }, inCockpit);
      if (!inCockpit) this.setCockpitHover(null, 0, 0);
      this.missionFrame(this.paused ? 0 : dt, hs.agl);
      this.flightUi.update(hs.hdg, cam, m.root.position, this.uiTarget(), this.canvas.clientWidth, this.canvas.clientHeight);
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
      jet: cfg.kind === 'fighter' ? 'fighter' : 'airliner',
      cockpit: this.rig.mode === 'cockpit',
      paused: this.paused || p.crashed,
    });

    this.sat?.update(dt, cam);
    this.trees?.update(dt, cam.position);
    this.renderFrame(cam, this.rig.mode === 'cockpit' && !this.walker && !this.wreckFocus && !p.crashed);
  }

  /**
   * Cockpit view is drawn in two passes: the world with a normal near plane (so distant
   * ground layers do not flicker), then, after clearing depth, only the cockpit (layer 1)
   * with a near plane of a few centimetres, so nothing close is cut off.
   */
  private renderFrame(cam: THREE.PerspectiveCamera, cockpit: boolean): void {
    if (!this.lightsLayered) {
      let n = 0;
      this.scene.traverse((o) => {
        if ((o as THREE.Light).isLight) {
          o.layers.enable(COCKPIT_LAYER);
          n += 1;
        }
      });
      this.lightsLayered = n > 0;
    }
    cam.layers.set(0);
    if (!cockpit) {
      this.renderer.render(this.scene, cam);
      return;
    }
    const near = cam.near;
    const far = cam.far;
    cam.near = 1.2;
    cam.updateProjectionMatrix();
    this.renderer.render(this.scene, cam);
    const bg = this.scene.background;
    const fog = this.scene.fog;
    this.scene.background = null;
    this.scene.fog = null;
    this.renderer.autoClear = false;
    this.renderer.clearDepth();
    cam.layers.set(COCKPIT_LAYER);
    cam.near = 0.03;
    cam.far = 20;
    cam.updateProjectionMatrix();
    const sm = this.renderer.shadowMap.autoUpdate;
    this.renderer.shadowMap.autoUpdate = false;
    this.renderer.render(this.scene, cam);
    this.renderer.shadowMap.autoUpdate = sm;
    this.renderer.autoClear = true;
    this.scene.background = bg;
    this.scene.fog = fog;
    cam.layers.set(0);
    cam.near = near;
    cam.far = far;
    cam.updateProjectionMatrix();
  }

  private lightsLayered = false;

  // ------------------------------------------------------------------ damage
  private onPartLost(id: string, label: string, point: THREE.Vector3, vel: THREE.Vector3, cause: string): void {
    this.loosePart(this.model, id, point, vel, cause, true);
    if (cause === 'GEAR COLLAPSE') {
      if (id === 'gear_front') this.hud.flash('GEAR COLLAPSE', 'warn', 5);
    } else {
      this.hud.flash(`${label} LOST`, 'warn', 5);
    }
    this.session?.sendEvent({ k: 'part', part: id, vel: [vel.x, vel.y, vel.z] });
  }

  /** Separates one part of a model (own aircraft or another player's) into the wreckage. */
  private loosePart(model: AircraftModel, id: string, point: THREE.Vector3, vel: THREE.Vector3, cause: string, local: boolean): void {
    const part = model.detach(id, this.scene);
    const role = part?.def.role ?? 'gear';
    const big = model.cfg.kind !== 'fighter';
    if (part) {
      const spin = role === 'gear' ? 1.5 : role === 'engine' ? 2.5 : 4;
      _w.set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).multiplyScalar(spin * 2);
      // parts torn off in flight fall back and away from the aircraft
      _v.copy(vel);
      const inFlight = local ? !this.physics.onGround : vel.lengthSq() > 900;
      if (inFlight && cause !== 'GEAR COLLAPSE') _v.multiplyScalar(0.92).add(_w.clone().multiplyScalar(1.5));
      const body = this.wreck.add(part, _v, _w, role === 'engine' || role === 'wing' ? 'fire' : null);
      if (role === 'wing' || role === 'engine') {
        // burning fuel at the break on the aircraft and on the separated piece
        this.fx.attachFire(model.root, part.pivot.clone().multiplyScalar(role === 'wing' ? 0.35 : 1), big ? 2.6 : 1.6, 40, 0.8, 1);
        this.fx.attachFire(body.group, new THREE.Vector3(), big ? 2.2 : 1.4, 30, 0.6, 1);
      }
    }
    this.fx.sparkBurst(point, vel, role === 'gear' ? 10 : 24, 10);
    if (cause !== 'OVERSPEED') this.fx.explosion(point, vel, role === 'wing' || role === 'engine' ? 4 : 2, part?.color ?? new THREE.Color('#9AA0A6'));
    if (local || point.distanceTo(this.rig.camera.position) < 3000) this.audio.touchdown(role === 'gear' ? 0.5 : 0.8);
  }

  private onCrash(breakup: boolean, point: THREE.Vector3): void {
    const p = this.physics;
    const m = this.model;
    this.crashT = 0;
    this.crashRecT = this.recorder?.time ?? 0;
    this.crashPoint.copy(point);
    this.audio.impact();
    const heading = Math.atan2(p.crashVel.x, -p.crashVel.z);
    this.camHeading.setFromAxisAngle(_up.set(0, 1, 0), -(Number.isFinite(heading) && p.crashVel.lengthSq() > 1 ? heading : 0));
    this.camFocus.copy(m.root.position);
    const omegaW = p.crashOmega.clone().applyQuaternion(m.root.quaternion);
    this.session?.sendEvent({
      k: 'crash', breakup, reason: p.crashReason,
      vel: [p.crashVel.x, p.crashVel.y, p.crashVel.z], omega: [omegaW.x, omegaW.y, omegaW.z], point: [point.x, point.y, point.z],
    });
    if (!breakup) return;
    this.breakApart(m, p.crashVel, omegaW, point);
    this.wreckFocus = this.wreck.main();
    if (this.rig.mode === 'cockpit') this.rig.mode = 'chase';
  }

  /** The airframe comes apart: every remaining piece of the model becomes debris. */
  private breakApart(m: AircraftModel, crashVel: THREE.Vector3, omegaW: THREE.Vector3, point: THREE.Vector3): void {
    const big = m.cfg.kind !== 'fighter';
    const speed = crashVel.length();
    this.world.ground(point.x, point.z, _sample);
    const water = _sample.surface === 'water';
    m.root.updateMatrixWorld(true);
    for (const part of m.parts) {
      if (part.detached) continue;
      const r = part.pivot.clone().applyQuaternion(m.root.quaternion);
      const piece = m.detach(part.def.id, this.scene);
      if (!piece) continue;
      // energy goes into the ground; the rest scatters the pieces
      _v.crossVectors(omegaW, r).add(crashVel).multiplyScalar(part.def.role === 'core' ? 0.55 : 0.7);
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
    const size = (big ? 24 : 13) * Math.min(1.4, 0.5 + speed / 80);
    if (water) this.fx.splash(point, crashVel, size * 1.4);
    else this.fx.explosion(point, crashVel, size, m.parts[m.parts.length - 1]?.color ?? new THREE.Color('#9AA0A6'));
  }

  // ------------------------------------------------------------------ crash replay
  private startReplay(): boolean {
    const rec = this.recorder;
    if (!rec || this.paused) return false;
    const p = this.physics;
    const ok = this.replay.start(rec, this.fx, this.scene, this.crashRecT, this.crashPoint, p.crashVel,
      p.cfg.chaseDistance, (x, z) => {
        // ground or roof right around the camera spot
        let h = -Infinity;
        for (const [dx, dz] of [[0, 0], [15, 0], [-15, 0], [0, 15], [0, -15]]) {
          h = Math.max(h, this.world.terrain.height(x + dx, z + dz), this.world.obstacleTop(x + dx, z + dz, -1e9));
        }
        return h;
      });
    if (!ok) return false;
    this.hud.setVisible(false);
    this.flightUi.setVisible(false);
    this.touch.setVisible(false);
    this.remote.setVisible(false);
    this.replayUi.show(() => this.endReplay());
    return true;
  }

  private replayFrame(dt: number): void {
    const cam = this.rig.camera;
    const running = this.replay.update(dt, this.replayCam, (x, z) => this.world.terrain.height(x, z));
    this.replayUi.progress(this.replay.progress);
    cam.position.copy(this.replayCam.position);
    cam.up.set(0, 1, 0);
    cam.lookAt(this.replayCam.target);
    if (Math.abs(cam.fov - 50) > 0.01 || cam.near !== 0.5) {
      cam.fov = 50;
      cam.near = 0.5;
      cam.updateProjectionMatrix();
    }
    this.atmosphere.update(cam.position, this.replayCam.target);
    this.world.city.update(cam.position.x, cam.position.z);
    this.remote.update(dt, cam, this.canvas.clientWidth, this.canvas.clientHeight);
    this.netFrame(dt);
    this.audio.update({
      spool: 0, thrustFrac: 0, afterburner: 0, airspeed: 0, stallWarning: false, engineRunning: false,
      jet: this.physics.cfg.kind === 'fighter' ? 'fighter' : 'airliner', cockpit: false, paused: true,
    });
    this.sat?.update(dt, cam);
    this.trees?.update(dt, cam.position);
    this.renderer.render(this.scene, cam);
    if (!running) this.endReplay();
  }

  private endReplay(): void {
    this.replay.stop();
    this.replayUi.hide();
    this.replayDone = true;
    this.remote.setVisible(true);
    this.rig.snap();
    this.showCrashDialog();
  }

  private showCrashDialog(): void {
    const p = this.physics;
    this.crashShown = true;
    if (this.mission) {
      this.endMission();
      return;
    }
    this.crashDlg.show(p.lost.size > 0 ? `${p.crashReason} · ${p.lost.size} PARTS LOST` : p.crashReason);
  }

  // ------------------------------------------------------------------ home + multiplayer
  private get session(): RoomSession | null {
    return this.net?.session ?? null;
  }

  // ------------------------------------------------------------------ career
  private openCareer(): void {
    this.home.hide();
    this.leaveServer();
    this.net?.setPresence('solo');
    if (!this.career) this.career = new Career(this.world.airports);
    const career = this.career;
    if (!this.board) {
      this.board = new CareerBoard(this.ui, career, {
        accept: (job) => void this.startJob(job),
        back: () => {
          this.board?.hide();
          this.showHome();
        },
      });
    }
    if (!this.resultDlg) {
      const dlg = new ResultDialog(this.ui);
      dlg.onNext = () => {
        dlg.hide();
        this.mission = null;
        this.physics.payload = 0;
        this.started = false;
        this.paused = true;
        this.hud.setVisible(false);
        this.flightUi.setVisible(false);
        this.touch.setVisible(false);
        this.crashDlg.hide();
        this.board?.show();
      };
      dlg.onRetry = () => {
        const job = this.mission?.job;
        dlg.hide();
        if (job) void this.startJob(job);
      };
      this.resultDlg = dlg;
    }
    this.board.show();
  }

  private async startJob(job: Job): Promise<void> {
    if (this.switching) return;
    this.board?.hide();
    this.resultDlg?.hide();
    if (this.physics.cfg.id !== job.aircraft) {
      await this.selectAircraft(job.aircraft);
      this.applyQuality();
    }
    const dest = this.airport(job.to);
    this.started = false;
    this.spawn(job.from);
    this.physics.payload = job.payload;
    this.mission = new Mission(job, dest);
    this.missionEndT = 0;
    this.flightUi.setObjectives(job.title.toUpperCase(), this.mission.objectives());
    const start = new StartDialog(this.ui, () => {
      start.hide();
      this.beginFlight();
    });
    start.set(this.physics.cfg.name, `${this.spawnLabel(job.from)} → ${job.to}`, job.brief,
      job.payload > 0 ? `PAYLOAD ${(job.payload / 1000).toFixed(1)} T · AT THE STAND` : 'AT THE STAND · PARKING BRAKE SET');
  }

  private missionFrame(dt: number, aglFt: number): void {
    if (this.walker) {
      this.flightUi.setObjectives('ON FOOT', [
        { text: 'Walk: W / S, turn: A / D, run: Shift', state: 'active' },
        { text: 'At the door press E: your aircraft = captain, a friend\'s = co-pilot', state: 'todo' },
      ]);
      return;
    }
    if (this.crewOf >= 0) {
      const t = this.crewTasks;
      const st = (done: boolean, active: boolean): 'done' | 'active' | 'todo' => (done ? 'done' : active ? 'active' : 'todo');
      const crew = [
        { text: 'Co-pilot: takeoff flaps (F)', state: st(t.flaps, !t.flaps) },
        { text: 'Co-pilot: positive climb, gear up (G)', state: st(t.gearUp, t.flaps && !t.gearUp) },
        { text: 'Co-pilot: approach, gear down (G)', state: st(t.gearDown, t.gearUp && !t.gearDown) },
        { text: 'Co-pilot: land safely', state: st(t.landed, t.gearDown && !t.landed) },
      ];
      const job = this.crewJob && performance.now() - this.crewJob.t < 5000 ? this.crewJob : null;
      if (job) {
        const items = job.items.map(([text, state]) => ({ text, state: state as 'done' | 'active' | 'todo' | 'failed' }));
        this.flightUi.setObjectives(job.title.toUpperCase(), [...items, ...crew], job.foot || 'E: LEAVE ON THE GROUND');
      } else {
        this.flightUi.setObjectives('CO-PILOT · FREE FLIGHT', crew, 'E: LEAVE ON THE GROUND');
      }
      return;
    }
    if (this.ground && this.ground.phase !== 'done') {
      this.flightUi.setObjectives('PUSHBACK', this.ground.objectives());
      return;
    }
    const ms = this.mission;
    if (!ms) {
      this.flightUi.setObjectives(null, []);
      return;
    }
    if (!ms.done) {
      ms.update(dt, this.physics, aglFt);
      const msg = ms.takeMessage();
      if (msg) this.hud.flash(msg, msg.startsWith('TOO HIGH') ? 'caution' : 'info', 3);
    }
    const j = ms.job;
    const foot = j.timeLimit > 0 ? `${fmtTime(Math.max(0, j.timeLimit - ms.time))} LEFT · € ${j.reward.toLocaleString('en-US')}` : `${fmtTime(ms.time)} · € ${j.reward.toLocaleString('en-US')}`;
    this.flightUi.setObjectives(j.title.toUpperCase(), ms.objectives(), foot);
    this.jobSendT -= dt;
    if (this.session && this.jobSendT <= 0) {
      this.jobSendT = 1;
      this.session.sendEvent({ k: 'job', title: j.title, items: ms.objectives().map((o): [string, string] => [o.text, o.state]), foot });
    }
    // a successful job ends after a short pause on the runway; a crash goes through the crash flow
    if (ms.done && ms.result?.success && !this.resultDlg?.visible) {
      this.missionEndT += dt;
      if (this.missionEndT > 1.5) this.endMission();
    } else if (ms.done && !ms.result?.success && !this.physics.crashed && !this.resultDlg?.visible) {
      this.endMission();
    }
  }

  private endMission(): void {
    const ms = this.mission;
    const career = this.career;
    if (!ms || !ms.result || !career || this.resultDlg?.visible) return;
    const p = career.profile;
    const before = career.rank;
    p.money = Math.max(0, p.money + ms.result.money);
    p.xp += ms.result.xp;
    if (ms.result.success) {
      p.jobs += 1;
      const fpm = ms.touchdownFpm;
      if (fpm > 0 && (p.bestTouchdownFpm === 0 || fpm < p.bestTouchdownFpm)) p.bestTouchdownFpm = fpm;
      career.newBoard();
    } else {
      p.failed += 1;
      career.save();
    }
    const after = career.rank;
    if (this.session) {
      // multiplayer: no result screen, the crew keeps playing
      const r = ms.result;
      this.hud.flash(r.success ? `JOB DONE · +€ ${r.money.toLocaleString('en-US')} · +${r.xp} XP` : `JOB FAILED · ${r.reason}`, r.success ? 'info' : 'warn', 6);
      if (after > before) window.setTimeout(() => this.hud.flash(`PROMOTED: ${RANKS[after].name}`, 'info', 5), 6500);
      this.session.sendEvent({ k: 'job', title: r.success ? 'JOB DONE' : 'JOB FAILED', items: [[r.success ? `+€ ${r.money}` : r.reason, r.success ? 'done' : 'failed']], foot: '' });
      this.mission = null;
      this.physics.payload = 0;
      return;
    }
    this.paused = true;
    this.crashDlg.hide();
    this.resultDlg?.show(ms.result, after > before ? RANKS[after].name : null);
  }

  /** Multiplayer: pick a job that starts right here; the co-pilots see its steps. */
  private openCrewJobs(): void {
    if (!this.session || this.walker || this.crewOf >= 0 || this.mission) return;
    const p = this.physics;
    if (!p.onGround || p.vel.length() > 3) {
      this.hud.flash('JOBS: STOP ON THE GROUND FIRST', 'caution', 2.5);
      return;
    }
    if (!this.career) this.career = new Career(this.world.airports);
    const here = this.routeAp ?? this.world.nearestAirport(p.pos.x, p.pos.z).id;
    const jobs = this.career.crewJobs(here, p.cfg.id);
    this.jobsUi?.remove();
    const box = document.createElement('div');
    box.className = 'crew-jobs panel';
    const h = document.createElement('div');
    h.className = 'cj-h';
    h.textContent = `JOBS FROM ${here} · ${p.cfg.short}`;
    box.appendChild(h);
    const close = () => {
      box.remove();
      this.jobsUi = null;
    };
    for (const job of jobs) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'cj-job';
      b.innerHTML = '';
      const t = document.createElement('span');
      t.className = 'cj-t';
      t.textContent = job.title;
      const d = document.createElement('span');
      d.className = 'cj-d';
      d.textContent = job.brief;
      const r = document.createElement('span');
      r.className = 'cj-r';
      r.textContent = `€ ${job.reward.toLocaleString('en-US')} · ${job.distanceKm} KM${job.timeLimit ? ` · ${fmtTime(job.timeLimit)}` : ''}`;
      b.append(t, d, r);
      b.addEventListener('pointerdown', (e) => e.stopPropagation());
      b.addEventListener('click', () => {
        close();
        this.mission = new Mission(job, this.airport(job.to));
        this.missionEndT = 0;
        this.jobSendT = 0;
        this.physics.payload = job.payload;
        this.hud.flash(`JOB ACCEPTED · ${job.title.toUpperCase()}`, 'info', 5);
      });
      box.appendChild(b);
    }
    const x = document.createElement('button');
    x.type = 'button';
    x.className = 'btn small';
    x.textContent = 'CLOSE';
    x.addEventListener('pointerdown', (e) => e.stopPropagation());
    x.addEventListener('click', close);
    box.appendChild(x);
    this.ui.appendChild(box);
    this.jobsUi = box;
  }

  // ------------------------------------------------------------------ on foot / crew
  /** Boarding door: left side, a bit behind the nose gear, at ground level. */
  private doorOf(model: AircraftModel, pos: THREE.Vector3, quat: THREE.Quaternion): THREE.Vector3 {
    const nose = model.gearPoints.find((g) => g.name === 'gear_front');
    const half = { fighter: 2.2, narrow: 2.9, wide: 4.2 }[model.cfg.kind];
    const v = new THREE.Vector3(-half, 0, (nose ? nose.p.z : -8) + (model.cfg.kind === 'fighter' ? 1.5 : 3));
    v.applyQuaternion(quat).add(pos);
    v.y = this.world.ground(v.x, v.z, _sample).height;
    return v;
  }

  private footUi: HTMLElement | null = null;
  private jobsBtn: HTMLElement | null = null;

  /** USE (E) button, and a walk pad on touch screens. */
  private buildFootUi(): void {
    const box = document.createElement('div');
    box.className = 'foot-ui';
    const pad = document.createElement('div');
    pad.className = 'walk-pad';
    const btn = (label: string, cls: string, down: () => void, up: () => void) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = `btn ${cls}`;
      b.textContent = label;
      b.addEventListener('pointerdown', (e) => {
        e.stopPropagation();
        e.preventDefault();
        down();
      });
      for (const ev of ['pointerup', 'pointercancel', 'pointerleave']) b.addEventListener(ev, () => up());
      return b;
    };
    const w = this.input.walk;
    pad.append(
      btn('◀', 'wp-l', () => (w.turn = 1), () => (w.turn = 0)),
      btn('▲', 'wp-u', () => (w.fwd = 1), () => (w.fwd = 0)),
      btn('▼', 'wp-d', () => (w.fwd = -1), () => (w.fwd = 0)),
      btn('▶', 'wp-r', () => (w.turn = -1), () => (w.turn = 0)),
    );
    const use = btn('USE DOOR (E)', 'primary use-btn', () => this.useDoor(), () => undefined);
    box.append(pad, use);
    this.ui.appendChild(box);
    this.footUi = box;
  }

  private startFoot(): void {
    this.endFoot();
    const p = this.physics;
    const door = this.doorOf(this.model, p.pos, p.quat);
    const out = new THREE.Vector3(-1, 0, 0.4).applyQuaternion(p.quat).setY(0).normalize();
    const at = door.clone().addScaledVector(out, 7 + (this.session ? this.session.slot : 0) * 1.5);
    const w = new Walker(this.world, this.account.name, at, Math.atan2(-out.x, out.z));
    this.walker = w;
    this.scene.add(w.mesh.root);
    this.rig.snap();
  }

  private endFoot(): void {
    if (!this.walker) return;
    this.walker.mesh.dispose();
    this.walker = null;
  }

  /** E: get in (on foot), get out (parked or as co-pilot on the ground). */
  private useDoor(): void {
    const p = this.physics;
    if (this.walker) {
      const w = this.walker.pos;
      let best: { id: number; d: number } | null = null;
      if (!p.crashed) {
        const d = this.doorOf(this.model, p.pos, p.quat).distanceTo(w);
        if (d < 8) best = { id: -1, d };
      }
      for (const id of this.remote.aircraftIds()) {
        const ra = this.remote.aircraft(id);
        if (!ra || !(ra.flags & 4)) continue;
        const d = this.doorOf(ra.model, ra.pos, ra.quat).distanceTo(w);
        if (d < 8 && (!best || d < best.d)) best = { id, d };
      }
      if (!best) {
        this.hud.flash('GO TO THE DOOR (LEFT SIDE, BEHIND THE NOSE)', 'caution', 2.5);
        return;
      }
      if (best.id < 0) this.boardOwn(false);
      else this.boardCrew(best.id);
      return;
    }
    if (this.crewOf >= 0) {
      const ra = this.remote.aircraft(this.crewOf);
      if (ra && (!(ra.flags & 4) || ra.vel.length() > 2)) {
        this.hud.flash('WAIT UNTIL THE AIRCRAFT HAS STOPPED', 'caution', 2.5);
        return;
      }
      this.leaveCrew('');
      return;
    }
    // captain gets out: only on a server, stopped with the parking brake set
    if (!this.session || !p.onGround || p.vel.length() > 1 || !this.input.parkingBrake || p.crashed) return;
    if (p.engine !== 'off') {
      this.hud.flash('SHUT DOWN THE ENGINES (I) TO GET OUT', 'caution', 2.5);
      return;
    }
    this.startFoot();
    this.hud.flash('ON FOOT · E AT A DOOR TO GET IN', 'info', 3);
  }

  private boardOwn(silent: boolean): void {
    this.endFoot();
    this.input.throttle = 0;
    this.input.parkingBrake = true;
    this.rig.snap();
    if (silent) return;
    const atStand = this.routeAp && this.physics.vel.length() < 0.5 && this.physics.pos.distanceTo(this.airfields?.stand(this.routeAp, this.session ? this.session.slot : 0)?.position ?? _far) < 5;
    if (atStand) {
      this.startGroundOps();
      this.hud.flash('CAPTAIN · FIRST TOW THE AIRCRAFT OUT WITH THE TRACTOR', 'info', 5);
    } else {
      this.hud.flash('CAPTAIN · ENGINES I · PARKING BRAKE .', 'info', 4);
    }
  }

  private boardCrew(id: number): void {
    const ra = this.remote.aircraft(id);
    if (!ra) return;
    this.endFoot();
    this.crewOf = id;
    this.crewTasks = { flaps: false, gearUp: false, gearDown: false, landed: false };
    this.crewPrev = { gear: 1, onGround: true, alt: ra.pos.y };
    this.rig.snap();
    this.hud.flash(`CO-PILOT · ${ra.name} FLIES · G GEAR · F FLAPS · E LEAVE`, 'info', 6);
  }

  private leaveCrew(msg: string): void {
    const ra = this.crewOf >= 0 ? this.remote.aircraft(this.crewOf) : null;
    for (const cp of this.crewCockpits.values()) cp.root.removeFromParent();
    this.crewOf = -1;
    if (ra) {
      this.startFoot();
      const d = this.doorOf(ra.model, ra.pos, ra.quat);
      const out = new THREE.Vector3(-1, 0, 0).applyQuaternion(ra.quat).setY(0).normalize();
      this.walker?.place(d.addScaledVector(out, 2.5), Math.atan2(-out.x, out.z));
    } else {
      this.startFoot();
    }
    if (msg) this.hud.flash(msg, 'caution', 4);
  }

  private crewEye(model: AircraftModel): THREE.Vector3 {
    _crewEye.copy(model.cockpitEye);
    if (model.cfg.kind !== 'fighter') _crewEye.x = Math.max(0.5, Math.abs(_crewEye.x));
    return _crewEye;
  }

  /** Co-pilot: cockpit for the other aircraft, task tracking, readouts. */
  private crewFrame(dt: number, ra: ReturnType<RemotePlayers['aircraft']>): void {
    // pilot side: who rides with us
    const s = this.session;
    if (s && !ra) {
      const names = this.remote.crewOf(s.me).join(', ');
      if (names !== this.crewKnown) {
        if (names) this.hud.flash(`CO-PILOT ON BOARD: ${names}`, 'info', 4);
        this.crewKnown = names;
      }
    }
    if (!ra) return;
    const ac = ra.model.cfg.id as AcId;
    let cp = this.crewCockpits.get(ac);
    if (!cp) {
      const eye = ra.model.cockpitEye.clone();
      if (ra.model.cfg.kind !== 'fighter') eye.x = -Math.max(0.5, Math.abs(eye.x));
      cp = new Cockpit(ra.model.cfg.kind, eye, this.envMap);
      this.crewCockpits.set(ac, cp);
    }
    if (cp.root.parent !== ra.model.root) ra.model.root.add(cp.root);
    const vs = ra.vel.y;
    const spd = ra.vel.length();
    const alt = ra.pos.y;
    const gear = ra.gear > 0.5 ? 1 : 0;
    const onGround = !!(ra.flags & 4);
    const t = this.crewTasks;
    const flapsSet = ra.flaps > 1;
    if (!t.flaps && flapsSet) t.flaps = true;
    if (!t.gearUp && !onGround && gear === 0) t.gearUp = true;
    if (t.gearUp && !t.gearDown && gear === 1 && !onGround) t.gearDown = true;
    if (t.gearDown && !t.landed && onGround && spd < 30 && !this.crewPrev.onGround) t.landed = true;
    if (t.landed && this.crewPrev.onGround === false) this.hud.flash('LANDED · GOOD WORK, CO-PILOT', 'info', 4);
    this.crewPrev = { gear, onGround, alt };
    const inCp = this.rig.mode === 'cockpit';
    const e = new THREE.Euler().setFromQuaternion(ra.quat, 'YXZ');
    const hdg = wrap360(-e.y * 180 / Math.PI);
    cp.update(dt, {
      ias: spd * MS_TO_KT, alt: alt * M_TO_FT, vsi: vs * MS_TO_FPM, hdg, pitch: e.x * 180 / Math.PI, roll: -e.z * 180 / Math.PI,
      throttle: ra.spool, spool: ra.spool, flaps: ra.flaps, flapsTarget: ra.flaps,
      gearDown: gear === 1, gearPos: gear, engine: ra.spool > 0.05 ? 'running' : 'off', parkBrake: false,
      brakes: false, navId: '', navBrg: 0, navDst: 0, g: 1, stall: false,
    }, inCp);
  }

  /** Our co-pilot operated something. */
  private onCrewAction(id: number, a: CrewAction): void {
    const p = this.physics;
    if (this.walker || this.crewOf >= 0 || p.crashed) return;
    const who = this.remote.name(id);
    let what = '';
    switch (a) {
      case 'gear':
        if (p.toggleGear()) what = p.gearDown ? 'GEAR DOWN' : 'GEAR UP';
        else what = 'GEAR LOCKED (ON THE GROUND)';
        break;
      case 'flaps':
        p.cycleFlaps();
        what = `FLAPS ${FLAP_STOPS[p.flapsIndex]}`;
        break;
      case 'flapsUp':
        while (p.flapsIndex > 0) p.cycleFlaps();
        what = 'FLAPS UP';
        break;
      case 'engine':
        p.toggleEngine();
        what = 'ENGINES';
        break;
      case 'parkBrake':
        this.input.parkingBrake = !this.input.parkingBrake;
        what = this.input.parkingBrake ? 'PARKING BRAKE SET' : 'PARKING BRAKE RELEASED';
        break;
      default:
        break;
    }
    if (what) this.hud.flash(`${who}: ${what}`, 'info', 2.5);
  }

  // ------------------------------------------------------------------ tow tractor
  private startGroundOps(): void {
    this.endGroundOps(true);
    this.physics.update(0.05, this.controls, this.world); // settle on the gear
    const g = new GroundOps(this.contact, this.model.gearPoints, this.physics);
    this.ground = g;
    this.scene.add(g.root);
    this.rig.snap();
    if (!this.tugUi) {
      const b = document.createElement('div');
      b.className = 'tug-ui';
      const skip = document.createElement('button');
      skip.type = 'button';
      skip.className = 'btn small';
      skip.textContent = 'SKIP TO RUNWAY';
      skip.addEventListener('pointerdown', (e) => e.stopPropagation());
      skip.addEventListener('click', () => this.skipToRunway());
      const rel = document.createElement('button');
      rel.type = 'button';
      rel.className = 'btn small primary rel';
      rel.textContent = 'RELEASE (E)';
      rel.addEventListener('pointerdown', (e) => e.stopPropagation());
      rel.addEventListener('click', () => this.onAction('tug'));
      b.append(skip, rel);
      this.ui.appendChild(b);
      this.tugUi = b;
    }
    // visibility comes from the body classes tug-phase / follow-phase
  }

  /** Tractor phase over: control goes to the aircraft (or the phase is cancelled). */
  private endGroundOps(cancel: boolean): void {
    // (tug UI visibility follows the body classes)
    const g = this.ground;
    if (!g) return;
    this.ground = null;
    if (cancel) {
      g.dispose();
      return;
    }
    this.input.parkingBrake = false;
    this.rig.snap();
    const site = this.routeAp ? this.airfields?.sites.get(this.routeAp) : undefined;
    if (site && this.routeAp) {
      // the tractor becomes the FOLLOW ME car and leads the way to the runway
      this.airfields?.showRoute(this.routeAp, this.physics.pos);
      this.endFollow();
      const v = g.releaseVehicle();
      this.scene.add(v.root);
      this.follow = new FollowMe(v, this.contact, [this.physics.pos.clone(), ...site.route]);
    } else {
      g.dispose();
    }
  }

  /** Straight onto the runway: lined up at the start, brakes off, ready for take-off. */
  private skipToRunway(): void {
    const id = this.routeAp;
    const site = id ? this.airfields?.sites.get(id) : undefined;
    this.endGroundOps(true);
    this.endFollow();
    if (!site) return;
    const { position, quaternion } = this.world.runwayStart(site.ap, 70);
    this.physics.reset(position, quaternion);
    this.input.parkingBrake = false;
    this.routeAp = null;
    this.airfields?.showRoute(null);
    this.rig.snap();
    this.hud.flash(`LINED UP RWY ${site.rwy} · ENGINES (I) · FULL THRUST · ROTATE`, 'info', 6);
  }

  private endFollow(): void {
    const f = this.follow;
    if (!f) return;
    this.follow = null;
    f.v.root.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) m.geometry.dispose();
    });
    f.v.root.removeFromParent();
  }

  /** R / reset / crash dialog: restart the job in career, otherwise the chosen airport. */
  private respawn(): void {
    const ms = this.mission;
    if (ms && this.career) {
      this.resultDlg?.hide();
      this.spawn(ms.job.from);
      this.physics.payload = ms.job.payload;
      this.mission = new Mission(ms.job, this.airport(ms.job.to));
      this.missionEndT = 0;
      this.paused = false;
      return;
    }
    this.spawn(this.settings.airportId);
  }

  private uiTarget(): UiTarget | null {
    if (this.walker) {
      const d = this.doorOf(this.model, this.physics.pos, this.physics.quat);
      return { x: d.x, y: d.y + 2, z: d.z, label: 'YOUR AIRCRAFT' };
    }
    if (this.crewOf >= 0) return null;
    if (this.ground && this.ground.phase !== 'done') {
      const t = this.ground.target(this.physics);
      return { x: t.x, y: this.world.terrain.height(t.x, t.z) + 3, z: t.z, label: this.ground.phase === 'drive' ? 'AIRCRAFT NOSE' : 'TOW HERE' };
    }
    // on the ground at the start: guide to the holding point of the runway
    const site = this.routeAp ? this.airfields?.sites.get(this.routeAp) : undefined;
    if (site) {
      const pos = this.model.root.position;
      const lu = site.lineup;
      if ((!this.physics.onGround && this.physics.agl > 15) || this.physics.vel.length() > 45) {
        this.routeAp = null;
        this.airfields?.showRoute(null);
      } else {
        const near = Math.hypot(lu.x - pos.x, lu.z - pos.z) < 30;
        return { x: lu.x, y: lu.y + 8, z: lu.z, label: near ? `RWY ${site.rwy} · TAKE OFF` : `RWY ${site.rwy} · LINE UP` };
      }
    }
    const ms = this.mission;
    if (ms) {
      const t = ms.target();
      if (!t) return null;
      return { x: t.x, y: this.world.terrain.height(t.x, t.z) + 40, z: t.z, label: t.label };
    }
    const pos = this.model.root.position;
    const ap = this.navIndex < 0 ? this.world.nearestAirport(pos.x, pos.z) : this.world.airports[this.navIndex];
    return { x: ap.position[0], y: ap.position[1] + 30, z: ap.position[2], label: `${ap.id} RWY ${ap.designator}` };
  }

  private showHome(): void {
    this.mission = null;
    this.physics.payload = 0;
    this.flightUi.setObjectives(null, []);
    this.resultDlg?.hide();
    this.board?.hide();
    if (this.physics.cfg.id !== this.settings.aircraft && !this.switching) void this.selectAircraft(this.settings.aircraft).then(() => this.applyQuality());
    this.started = false;
    this.paused = true;
    this.clearWreck();
    this.crashDlg.hide();
    this.hud.setVisible(false);
    this.flightUi.setVisible(false);
    this.touch.setVisible(false);
    this.mpScreen?.hide();
    this.net?.setPresence('menu');
    this.home.show(this.settings.aircraft, this.world.terrain.meta.attribution);
  }

  private beginFlight(): void {
    this.audio.unlock();
    this.started = true;
    this.paused = false;
    this.last = performance.now();
    this.home.hide();
    this.mpScreen?.hide();
    this.hud.setVisible(true);
    this.flightUi.setVisible(true);
    this.touch.setVisible(true);
  }

  private startSingleplayer(): void {
    this.home.hide();
    this.leaveServer();
    this.net?.setPresence('solo');
    this.spawn(this.settings.airportId);
    const start = new StartDialog(this.ui, () => {
      start.hide();
      this.beginFlight();
    });
    start.set(this.physics.cfg.name, this.spawnLabel(this.settings.airportId), this.world.terrain.meta.attribution,
      this.settings.airportId === AIR_START ? 'ENGINE RUNNING, 1500 FT AGL' : 'PARKED AT THE STAND · PARKING BRAKE SET');
  }

  private chooseAircraft(id: AircraftId): void {
    if (id === this.settings.aircraft || this.switching) return;
    this.settings.aircraft = id;
    saveSettings(this.settings);
    this.mpScreen?.setAircraft(id);
    void this.selectAircraft(id).then(() => {
      this.applyQuality();
      this.spawn(this.started ? this.settings.airportId : this.session?.spawn ?? this.settings.airportId);
    });
  }

  private spawnList(): [string, string][] {
    return [...this.world.airports.map((a): [string, string] => [a.id, a.id]), [AIR_START, 'AIR']];
  }

  private ensureNet(): Net {
    if (this.net) return this.net;
    const net = new Net();
    net.setName(this.account.name);
    this.net = net;
    net.onChange = () => {
      this.mpScreen?.render();
      if (this.globalChat) this.globalChat.name = net.name;
      this.updateGroupStatus();
    };
    net.onInvite = (inv) => {
      if (this.started) this.hud.flash(`${inv.name} INVITES YOU · MENU`, 'info', 6);
      this.chat.system('group', `${inv.name} INVITES YOU TO SERVER ${inv.room} (MULTIPLAYER MENU)`);
    };
    net.onChat = (m) => this.chat.add('group', { id: m.id, name: m.name, text: m.text, via: m.via === 'server' ? 'SRV' : 'FRD' });
    void net.start();
    return net;
  }

  private updateGroupStatus(): void {
    const net = this.net;
    if (!net) return;
    if (net.state !== 'online') {
      this.chat.setStatus('group', net.state === 'error' ? net.error : 'CONNECTING ...');
      return;
    }
    const r = net.groupReach();
    this.chat.setStatus('group', `${r.friends} FRIENDS ONLINE · ${this.session ? `${r.server} OTHERS ON ${this.session.code}` : 'NO SERVER'}`);
  }

  private async startGlobalChat(): Promise<void> {
    try {
      const { GlobalChat } = await import('../net/GlobalChat');
      const g = new GlobalChat();
      this.globalChat = g;
      g.name = this.account.name;
      g.onMessage = (m, history) => this.chat.add('global', { id: m.id, name: m.name, text: m.text, mine: m.mine, at: m.at }, history);
      g.onStatus = () => {
        const err = g.lastError ? ` · ${g.lastError}` : '';
        this.chat.setStatus('global', `${g.connected}/${g.total} RELAYS · PUBLIC${err}`);
      };
      g.onStatus();
    } catch {
      this.chat.setStatus('global', 'GLOBAL CHAT UNAVAILABLE');
    }
  }

  private sendChat(tab: ChatTab, raw: string): string {
    const text = cleanText(raw);
    if (!text) return '';
    if (tab === 'global') return this.globalChat ? this.globalChat.send(text) : 'GLOBAL CHAT CONNECTING';
    const net = this.net;
    if (!net || net.state !== 'online') return 'NOT CONNECTED';
    const r = net.groupReach();
    if (r.friends + r.server === 0) return 'NOBODY TO REACH: ADD FRIENDS OR JOIN A SERVER';
    const id = net.sendGroupChat(text);
    this.chat.add('group', { id, name: net.name, text, mine: true });
    return '';
  }

  private openMultiplayer(): void {
    this.home.hide();
    const net = this.ensureNet();
    if (!this.mpScreen) {
      this.mpScreen = new MultiplayerScreen(this.ui, net, {
        back: () => {
          this.mpScreen?.hide();
          if (this.started) this.closeMenu();
          else this.home.show(this.settings.aircraft, this.world.terrain.meta.attribution);
        },
        create: () => void this.createServer(),
        join: (code) => void this.joinServer(code),
        fly: () => this.flyOnServer(),
        leave: () => this.leaveServer(),
        spawn: (id) => this.session?.setSpawn(id),
        aircraft: (id) => this.chooseAircraft(id),
      });
    }
    this.mpScreen?.setSpawns(this.spawnList());
    this.mpScreen?.setAircraft(this.settings.aircraft);
    if (this.mpScreen) this.mpScreen.flying = this.started;
    this.mpScreen?.show();
    void net.start();
  }

  private wireSession(s: RoomSession): void {
    s.onState = (id, d) => this.remote.state(id, d);
    s.onEvent = (id, e: RoomEvent) => {
      if (e.k === 'hit') {
        if (e.target === s.me) this.onHitBy(id, e.part, e.speed);
        return;
      }
      if (e.k === 'crew') {
        if (e.target === s.me) this.onCrewAction(id, e.a);
        return;
      }
      if (e.k === 'job') {
        if (id === this.crewOf) this.crewJob = { title: e.title, items: e.items, foot: e.foot, t: performance.now() };
        return;
      }
      this.remote.event(id, e);
    };
    this.rosterNames = new Map(s.players.map((p) => [p.id, p.name]));
    this.chat.system('group', `${s.isHost ? 'SERVER CREATED' : 'JOINED SERVER'} ${s.code}`);
    s.onRoster = () => {
      this.remote.sync(s.players, s.me);
      const now = new Map(s.players.map((p) => [p.id, p.name]));
      for (const [id, n] of now) if (!this.rosterNames.has(id)) this.chat.system('group', `${n} JOINED THE SERVER`);
      for (const [id, n] of this.rosterNames) if (!now.has(id)) this.chat.system('group', `${n} LEFT THE SERVER`);
      this.rosterNames = now;
      this.mpScreen?.render();
      this.updateGroupStatus();
    };
    s.onClosed = (reason) => {
      this.remote.clear();
      if (this.crewOf >= 0) this.leaveCrew('');
      if (this.walker) this.boardOwn(true);
      this.chat.system('group', reason || `LEFT SERVER ${s.code}`);
      window.setTimeout(() => this.updateGroupStatus(), 0);
      if (reason) {
        if (this.started) this.hud.flash(reason, 'warn', 6);
        this.mpScreen?.setServerMessage(reason);
      }
      this.mpScreen?.render();
    };
    this.remote.sync(s.players, s.me);
  }

  private async createServer(): Promise<void> {
    if (!this.net || !this.mpScreen) return;
    this.mpScreen.setServerMessage('CREATING SERVER ...', true);
    try {
      const spawn = this.settings.airportId;
      const s = await this.net.createRoom(spawn, this.settings.aircraft as AcId);
      this.wireSession(s);
      this.mpScreen.setServerMessage('');
    } catch (e) {
      this.mpScreen.setServerMessage((e as Error).message);
    }
  }

  private async joinServer(input: string): Promise<void> {
    if (!this.net || !this.mpScreen) return;
    const code = input.toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (code.length !== 6) {
      this.mpScreen.setServerMessage('A SERVER CODE HAS 6 CHARACTERS');
      return;
    }
    this.mpScreen.setServerMessage(`JOINING ${code} ...`, true);
    try {
      const s = await this.net.joinRoom(code, this.settings.aircraft as AcId);
      this.net.dismissInvite(code);
      this.wireSession(s);
      this.mpScreen.setServerMessage('');
      if (this.started) {
        this.spawn(s.spawn);
        this.mpScreen.flying = true;
      }
    } catch (e) {
      this.mpScreen.setServerMessage((e as Error).message);
    }
  }

  private flyOnServer(): void {
    const s = this.session;
    if (!s) return;
    if (!this.started) {
      this.spawn(s.spawn);
      this.beginFlight();
      this.hud.flash(`SERVER ${s.code} · ${s.players.length} PLAYERS`, 'info', 5);
    } else {
      this.mpScreen?.hide();
      this.closeMenu();
    }
  }

  private leaveServer(): void {
    const s = this.session;
    if (!s) return;
    s.leave();
    this.remote.clear();
    this.mpScreen?.render();
  }

  // ------------------------------------------------------------------ mid-air collisions
  private reachFor(m: AircraftModel): number {
    let r = this.reachOf.get(m);
    if (r === undefined) {
      r = reach(m);
      this.reachOf.set(m, r);
    }
    return r;
  }

  /** Own aircraft against every airborne remote aircraft; only while flying, never while rolling. */
  private checkCollisions(dt: number): void {
    const s = this.session;
    const p = this.physics;
    if (!s || !this.started || p.crashed || p.onGround || p.agl < 1) return;
    const remotes = this.remote.collisionBodies();
    if (!remotes.length) return;
    const own = this.ownBody ?? (this.ownBody = {
      model: this.model, pos: p.pos, quat: p.quat, vel: p.vel, gearDown: true, lost: () => false,
    });
    own.model = this.model;
    own.quat = p.quat;
    own.vel = p.vel;
    own.gearDown = p.gearPos > 0.5;
    own.lost = (id) => p.lost.has(id);
    const now = performance.now();
    const rOwn = this.reachFor(this.model);
    for (const r of remotes) {
      if ((this.hitCooldown.get(r.id) ?? 0) > now) continue;
      const rOther = this.reachFor(r.body.model);
      if (p.pos.distanceTo(r.body.pos) > rOwn + rOther + 400 * dt) continue;
      // sweep the relative motion of this frame so fast closures cannot tunnel through
      _w.subVectors(p.vel, r.body.vel);
      const steps = Math.min(16, Math.max(1, Math.ceil((_w.length() * dt) / 1.2)));
      let hit = null;
      for (let k = 1; k <= steps && !hit; k += 1) {
        own.pos = _v.copy(p.pos).addScaledVector(_w, -dt * (1 - k / steps));
        hit = collide(own, r.body, rOwn, rOther);
      }
      own.pos = p.pos;
      if (!hit || hit.relSpeed < 2) continue;
      this.hitCooldown.set(r.id, now + 1500);
      s.sendEvent({ k: 'hit', target: r.id, part: hit.theirs.def.id, speed: hit.relSpeed });
      this.hud.flash(`MID-AIR COLLISION · ${r.name}`, 'warn', 5);
      this.fx.sparkBurst(hit.point, p.vel, 40, 18);
      p.strike(hit.mine.def.id, hit.point, hit.relSpeed, 'MID-AIR COLLISION');
      break;
    }
  }

  /** Another player's client saw its aircraft hit ours. */
  private onHitBy(id: number, part: string, speed: number): void {
    const p = this.physics;
    if (!this.started || p.crashed || p.onGround) return;
    const now = performance.now();
    if ((this.hitCooldown.get(id) ?? 0) > now) return; // we already registered this one ourselves
    this.hitCooldown.set(id, now + 1500);
    const mp = this.model.part(part);
    const at = mp ? mp.pivot.clone().applyQuaternion(p.quat).add(p.pos) : p.pos.clone();
    this.hud.flash(`MID-AIR COLLISION · ${this.remote.name(id)}`, 'warn', 5);
    this.fx.sparkBurst(at, p.vel, 40, 18);
    p.strike(part, at, speed, 'MID-AIR COLLISION');
  }

  /** Sends the own state to the server at a fixed rate. */
  private netFrame(dt: number): void {
    const s = this.session;
    if (!s || !this.started) return;
    this.sendAcc += dt;
    if (this.sendAcc < 1 / SEND_HZ) return;
    this.sendAcc = 0;
    const p = this.physics;
    const d = this.stateBuf;
    const r2 = (v: number) => Math.round(v * 100) / 100;
    const r4 = (v: number) => Math.round(v * 10000) / 10000;
    d[0] = r4(performance.now() / 1000);
    d[1] = r2(p.pos.x); d[2] = r2(p.pos.y); d[3] = r2(p.pos.z);
    d[4] = r4(p.quat.x); d[5] = r4(p.quat.y); d[6] = r4(p.quat.z); d[7] = r4(p.quat.w);
    d[8] = r2(p.vel.x); d[9] = r2(p.vel.y); d[10] = r2(p.vel.z);
    d[11] = r2(p.gearCollapsed ? 0 : p.gearPos); d[12] = r2(p.flapsDeg); d[13] = r2(p.abLevel); d[14] = r2(p.spool);
    d[15] = r2(p.deflection.pitch); d[16] = r2(p.deflection.roll); d[17] = r2(p.deflection.yaw);
    d[18] = (p.crashed ? 1 : 0) | (p.breakup ? 2 : 0) | (p.onGround ? 4 : 0);
    const w = this.walker;
    d[19] = w ? 1 : this.crewOf >= 0 ? 2 : 0;
    d[20] = r2(w ? w.pos.x : 0); d[21] = r2(w ? w.pos.y : 0); d[22] = r2(w ? w.pos.z : 0);
    d[23] = r4(w ? Math.atan2(Math.sin(w.heading), Math.cos(w.heading)) : 0);
    d[24] = this.crewOf >= 0 ? this.crewOf : 255;
    s.sendState(d);
  }

  private async loadPristine(id: AircraftId): Promise<THREE.Group> {
    let scene = this.pristine.get(id);
    if (!scene) {
      const gltf = await this.loader.loadAsync(`${BASE}${AIRCRAFT[id].model}`);
      scene = gltf.scene;
      scene.updateMatrixWorld(true);
      this.pristine.set(id, scene);
    }
    return scene;
  }

  private async makeRemoteModel(ac: AcId): Promise<AircraftModel> {
    const scene = await this.loadPristine(ac);
    return new AircraftModel({ scene: scene.clone(true) }, AIRCRAFT[ac], this.envMap);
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
      gearWarning: airborne && gearState !== 'DN' && aglM < 300 && vy < -1 && p.ias * MS_TO_KT < (p.cfg.kind === 'fighter' ? 220 : 200),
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
