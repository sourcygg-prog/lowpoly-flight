import * as THREE from 'three';
import type { AircraftConfig } from './AircraftConfig';
import { collidersFromProbes, type PartCollider } from './Damage';
import type { GroundProvider, GroundSample } from './World';
import {
  DEG, G, MS_TO_KT, approach, clamp, flapTable, isa, prng, smoothstep, type AtmosphereSample,
} from './math';

export type EngineState = 'off' | 'starting' | 'running' | 'stopping';
export const FLAP_STOPS = [0, 15, 30] as const;
export const STEP = 1 / 60;

export interface ControlInput {
  /** -1..1, positive = nose up (stick back) */
  pitch: number;
  /** -1..1, positive = roll right */
  roll: number;
  /** -1..1, positive = yaw right / steer right */
  yaw: number;
  /** 0..1 */
  throttle: number;
  brakes: boolean;
}

export interface GearContact {
  name: string;
  /** wheel contact point, body frame */
  p: THREE.Vector3;
  braked: boolean;
  steer: boolean;
  k: number;
  c: number;
  inContact: boolean;
  compression: number;
}

export type PhysicsEvent =
  | { type: 'touchdown'; rate: number }
  | { type: 'tailstrike' }
  | { type: 'partLost'; id: string; label: string; point: THREE.Vector3; vel: THREE.Vector3; cause: string }
  | { type: 'splash'; point: THREE.Vector3; speed: number }
  | { type: 'crash'; reason: string; breakup: boolean; point: THREE.Vector3 };

/** Aerodynamic consequences of the parts that are gone. */
interface DamageState {
  liftScale: number;
  /** roll moment coefficient from asymmetric lift (+ = roll right), times q S CL */
  liftRoll: number;
  rollAuth: number;
  pitchStab: number;
  yawStab: number;
  thrustScale: number;
  /** yaw moment from asymmetric thrust (+ = yaw right), times max thrust */
  thrustYaw: number;
  dragAdd: number;
}

// scratch objects (no per-step allocation)
const _fwd = new THREE.Vector3();
const _up = new THREE.Vector3();
const _right = new THREE.Vector3();
const _vb = new THREE.Vector3();
const _qInv = new THREE.Quaternion();
const _force = new THREE.Vector3();
const _torqueW = new THREE.Vector3();
const _tmp = new THREE.Vector3();
const _tmp2 = new THREE.Vector3();
const _dir = new THREE.Vector3();
const _rW = new THREE.Vector3();
const _p = new THREE.Vector3();
const _n = new THREE.Vector3();
const _vP = new THREE.Vector3();
const _omegaW = new THREE.Vector3();
const _rollDir = new THREE.Vector3();
const _latDir = new THREE.Vector3();
const _dq = new THREE.Quaternion();
const _angAcc = new THREE.Vector3();
const _sample: GroundSample = { height: 0, surface: 'ground' };
const _hit = new THREE.Vector3();
const _vt = new THREE.Vector3();
const _atm: AtmosphereSample = { rho: 1.225, speedOfSound: 340 };

/**
 * Semi-realistic 6-DOF rigid-body flight model.
 *
 * - Fixed 1/60 s timestep with an accumulator; render state is interpolated between
 *   the previous and current step (identical behaviour at 60 Hz and 120 Hz displays).
 * - Orientation is a quaternion; angular velocity is integrated in the body frame.
 * - Forces: thrust, lift/drag/side force from AoA, sideslip, flaps, gear and Mach,
 *   gravity and spring-damper landing gear with tyre friction, brakes and nose-wheel steering.
 * - Rotational aerodynamics use an angular-acceleration model (static stability toward a
 *   commanded AoA, damping, stall break) that is scaled with dynamic pressure.
 */
export class FlightPhysics {
  readonly cfg: AircraftConfig;
  readonly pos = new THREE.Vector3();
  readonly vel = new THREE.Vector3();
  readonly quat = new THREE.Quaternion();
  /** body-frame angular velocity (x = pitch up, y = yaw left, z = roll left) */
  readonly omega = new THREE.Vector3();
  readonly prevPos = new THREE.Vector3();
  readonly prevQuat = new THREE.Quaternion();

  engine: EngineState = 'off';
  spool = 0;
  abLevel = 0;
  thrust = 0;
  flapsIndex = 0;
  flapsDeg = 0;
  gearDown = true;
  gearPos = 1;
  brakes = false;
  throttle = 0;

  alpha = 0;
  beta = 0;
  tas = 0;
  ias = 0;
  mach = 0;
  gLoad = 1;
  agl = 0;
  stallSpeed = 0;
  stalled = false;
  stallWarning = false;
  overspeed = false;
  buffet = 0;
  onGround = false;
  surface: GroundSample['surface'] = 'runway';
  crashed = false;
  crashReason = '';
  lastTouchdownRate = 0;
  /** extra mass in kg carried on a career job (translational only) */
  payload = 0;
  /** the aircraft came apart (wreckage simulation takes over) */
  breakup = false;
  /** linear / angular velocity just before the crash (body-frame omega) */
  readonly crashVel = new THREE.Vector3();
  readonly crashOmega = new THREE.Vector3();
  readonly colliders: PartCollider[];
  readonly lost = new Set<string>();
  gearCollapsed = false;
  /** sliding contact points of the last step (world), for sparks */
  readonly scrapes: { p: THREE.Vector3; speed: number }[] = [];
  scrapeCount = 0;
  /** structural over-speed exposure (s) */
  private overstress = 0;
  private readonly dmg: DamageState = {
    liftScale: 1, liftRoll: 0, rollAuth: 1, pitchStab: 1, yawStab: 1, thrustScale: 1, thrustYaw: 0, dragAdd: 0,
  };
  private readonly reach: number;
  private readonly skidK: number;
  private readonly skidC: number;

  readonly deflection = { pitch: 0, roll: 0, yaw: 0 };
  readonly events: PhysicsEvent[] = [];
  readonly gear: GearContact[];
  /** distance from the CoM down to the wheel contact plane */
  readonly gearHeight: number;
  /** interpolation factor for rendering (0..1) */
  alphaInterp = 1;

  private accumulator = 0;
  private alphaPrev = 0;
  private betaPrev = 0;
  private alphaDot = 0;
  private betaDot = 0;
  private gammaPrev = 0;
  private gammaDot = 0;
  /** auto-trim angle of attack (flight-path hold while the stick is neutral) */
  private trimAlpha = 0;
  /** rate-limited angle-of-attack command */
  private aCmd = 0;
  /** pitch attitude at which the tail touches with the main gear on the ground */
  readonly tailAngle: number;
  private tailContact = false;
  private readonly wheelbase: number;
  private wasOnGround = true;
  private settleTimer = 0;
  private readonly rand = prng(20240611);

  constructor(cfg: AircraftConfig, gearPoints: { name: string; p: THREE.Vector3 }[], colliders?: PartCollider[]) {
    this.cfg = cfg;
    this.colliders = colliders && colliders.length ? colliders : collidersFromProbes(cfg.probes, cfg.id);
    for (let i = 0; i < 8; i += 1) this.scrapes.push({ p: new THREE.Vector3(), speed: 0 });
    const front = gearPoints.find((g) => g.name === 'gear_front');
    const mains = gearPoints.filter((g) => g.name !== 'gear_front');
    if (!front || mains.length === 0) throw new Error('aircraft needs gear_front and main gear');
    const zMain = mains.reduce((s, g) => s + g.p.z, 0) / mains.length;
    const zNose = front.p.z;
    const noseShare = clamp(zMain / (zMain - zNose), 0.03, 0.5);
    const mainShare = (1 - noseShare) / mains.length;
    const w = 2 * Math.PI * cfg.gearFrequency;
    const staticDefl = G / (w * w);
    this.gear = gearPoints.map((g) => {
      const share = g.name === 'gear_front' ? noseShare : mainShare;
      const k = (share * cfg.mass * G) / staticDefl;
      const c = 2 * cfg.gearDamping * Math.sqrt(k * share * cfg.mass);
      return {
        name: g.name,
        p: g.p.clone(),
        braked: g.name !== 'gear_front',
        steer: g.name === 'gear_front',
        k,
        c,
        inContact: false,
        compression: 0,
      };
    });
    this.gearHeight = -Math.min(...gearPoints.map((g) => g.p.y));
    this.wheelbase = Math.max(2, zMain - zNose);
    const tail = cfg.probes.find((pr) => pr.name === 'TAIL');
    this.tailAngle = tail ? Math.atan2(tail.p[1] + this.gearHeight, tail.p[2] - zMain) : 15 * DEG;
    let reach = 0;
    for (const c of this.colliders) for (const h of c.hull) reach = Math.max(reach, h.length());
    this.reach = reach;
    const main = this.gear[this.gear.length - 1];
    this.skidK = 2 * main.k;
    this.skidC = 2 * main.c;
  }

  // ------------------------------------------------------------------ commands
  reset(surfacePoint: THREE.Vector3, q: THREE.Quaternion): void {
    this.pos.copy(surfacePoint);
    this.pos.y += this.gearHeight + 0.02;
    this.quat.copy(q);
    this.vel.set(0, 0, 0);
    this.omega.set(0, 0, 0);
    this.prevPos.copy(this.pos);
    this.prevQuat.copy(this.quat);
    this.engine = 'off';
    this.spool = 0;
    this.abLevel = 0;
    this.thrust = 0;
    this.flapsIndex = 0;
    this.flapsDeg = 0;
    this.gearDown = true;
    this.gearPos = 1;
    this.crashed = false;
    this.crashReason = '';
    this.stalled = false;
    this.stallWarning = false;
    this.onGround = true;
    this.wasOnGround = true;
    this.settleTimer = 1.5;
    this.accumulator = 0;
    this.alphaPrev = this.betaPrev = this.alphaDot = this.betaDot = 0;
    this.gammaPrev = this.gammaDot = 0;
    this.trimAlpha = this.cfg.alphaTrimDeg * DEG;
    this.aCmd = this.trimAlpha;
    this.tailContact = false;
    this.lastTouchdownRate = 0;
    this.events.length = 0;
    this.breakup = false;
    this.lost.clear();
    this.gearCollapsed = false;
    this.overstress = 0;
    this.scrapeCount = 0;
    this.updateDamage();
    for (const g of this.gear) g.inContact = true;
  }

  /** Airborne start: wings level, gear up, engine running at `throttle`. */
  resetAir(pos: THREE.Vector3, q: THREE.Quaternion, speed: number, throttle: number): void {
    this.reset(pos, q);
    this.pos.copy(pos);
    this.prevPos.copy(pos);
    this.vel.set(0, 0, -speed).applyQuaternion(q);
    this.engine = 'running';
    this.spool = Math.max(this.cfg.idleSpool, throttle);
    this.gearDown = false;
    this.gearPos = 0;
    this.onGround = false;
    this.wasOnGround = false;
    this.settleTimer = 0;
    for (const g of this.gear) g.inContact = false;
  }

  toggleEngine(): void {
    if (this.crashed) return;
    this.engine = this.engine === 'off' || this.engine === 'stopping' ? 'starting' : 'stopping';
  }

  cycleFlaps(): void {
    if (this.crashed) return;
    this.flapsIndex = (this.flapsIndex + 1) % FLAP_STOPS.length;
  }

  /** Returns false when the request is refused (weight on wheels). */
  toggleGear(): boolean {
    if (this.crashed) return false;
    if (this.gearDown && this.onGround) return false;
    this.gearDown = !this.gearDown;
    return true;
  }

  // ------------------------------------------------------------------ stepping
  update(frameDt: number, input: ControlInput, ground: GroundProvider): void {
    this.accumulator += Math.min(frameDt, 0.25);
    while (this.accumulator >= STEP) {
      this.prevPos.copy(this.pos);
      this.prevQuat.copy(this.quat);
      this.step(STEP, input, ground);
      this.accumulator -= STEP;
    }
    this.alphaInterp = this.accumulator / STEP;
  }

  private step(dt: number, input: ControlInput, ground: GroundProvider): void {
    if (this.crashed) return;
    const cfg = this.cfg;
    const m = cfg.mass + this.payload;
    this.throttle = input.throttle;
    this.brakes = input.brakes;
    if (this.settleTimer > 0) this.settleTimer -= dt;
    isa(this.pos.y, _atm);

    this.updateEngine(dt);
    this.flapsDeg = approach(this.flapsDeg, FLAP_STOPS[this.flapsIndex], cfg.flapRate, dt);
    this.gearPos = approach(this.gearPos, this.gearDown ? 1 : 0, 1 / cfg.gearTransit, dt);

    // ---------------------------------------------------------- kinematics
    const q = this.quat;
    _fwd.set(0, 0, -1).applyQuaternion(q);
    _up.set(0, 1, 0).applyQuaternion(q);
    _right.set(1, 0, 0).applyQuaternion(q);
    _qInv.copy(q).invert();
    _vb.copy(this.vel).applyQuaternion(_qInv);
    const V = this.vel.length();
    const rho = _atm.rho;
    const qdyn = 0.5 * rho * V * V;
    this.tas = V;
    this.ias = V * Math.sqrt(rho / 1.225);
    this.mach = V / _atm.speedOfSound;
    this.overspeed = this.ias * MS_TO_KT > cfg.vne;

    if (V > 2) {
      this.alpha = Math.atan2(-_vb.y, -_vb.z);
      this.beta = Math.atan2(_vb.x, Math.hypot(_vb.y, _vb.z));
    } else {
      this.alpha = 0;
      this.beta = 0;
    }
    this.alphaDot = clamp((this.alpha - this.alphaPrev) / dt, -4, 4);
    this.betaDot = clamp((this.beta - this.betaPrev) / dt, -4, 4);
    this.alphaPrev = this.alpha;
    this.betaPrev = this.beta;
    // flight-path angle rate (used to damp the phugoid with the stick released)
    const gamma = V > 20 ? Math.asin(clamp(this.vel.y / V, -1, 1)) : 0;
    const gd = clamp((gamma - this.gammaPrev) / dt, -2, 2);
    this.gammaDot += (gd - this.gammaDot) * 0.2;
    this.gammaPrev = gamma;

    // height above ground (for ground effect, HUD and warnings)
    const groundBelow = ground.ground(this.pos.x, this.pos.z, _sample).height;
    this.agl = this.pos.y - this.gearHeight - groundBelow;

    // ---------------------------------------------------------- aerodynamics
    const dCLf = flapTable(cfg.clFlaps, this.flapsDeg);
    const aStall = (cfg.alphaStallDeg - flapTable(cfg.stallReductionDeg, this.flapsDeg)) * DEG;
    const aStallNeg = -cfg.alphaStallNegDeg * DEG;
    const geF = clamp(1 - this.agl / cfg.wingSpan, 0, 1) ** 2;
    let cl = this.liftCoefficient(this.alpha, dCLf, aStall, aStallNeg) * (1 + 0.1 * geF);
    const absA = Math.abs(this.alpha);
    const postStall = smoothstep(aStall, aStall + 15 * DEG, absA);
    const machF = 1 + cfg.waveDrag * smoothstep(cfg.mcrit, cfg.mcrit + 0.22, this.mach);
    const cd = cfg.cd0 * machF
      + flapTable(cfg.cdFlaps, this.flapsDeg)
      + cfg.cdGear * this.gearPos
      + cfg.inducedK * (1 - 0.45 * geF) * cl * cl
      + 1.1 * Math.sin(this.alpha) ** 2 * postStall
      + 0.4 * Math.sin(this.beta) ** 2
      + this.dmg.dragAdd;
    if (!Number.isFinite(cl)) cl = 0;
    const clMax = cfg.cl0 + dCLf + cfg.clAlpha * aStall;
    // 1 g stall speed expressed as indicated airspeed (sea-level density)
    this.stallSpeed = Math.sqrt((2 * m * G) / (1.225 * cfg.wingArea * clMax));

    _force.set(0, -m * G, 0);
    _tmp2.set(0, 0, 0); // non-gravity force accumulator for g-load
    if (V > 0.5) {
      _dir.copy(this.vel).divideScalar(V);
      // lift: perpendicular to the relative wind in the plane of symmetry
      _tmp.crossVectors(_right, _dir);
      const ll = _tmp.length();
      if (ll > 1e-4) {
        _tmp.multiplyScalar((qdyn * cfg.wingArea * cl * this.dmg.liftScale) / ll);
        _tmp2.add(_tmp);
      }
      _tmp2.addScaledVector(_dir, -qdyn * cfg.wingArea * cd);
      _tmp2.addScaledVector(_right, -qdyn * cfg.wingArea * cfg.sideForce * this.beta);
    }
    _tmp2.addScaledVector(_fwd, this.thrust);

    // ---------------------------------------------------------- rotational aerodynamics
    const qref = 0.5 * 1.225 * cfg.vRef * cfg.vRef;
    const e = clamp(qdyn / qref, 0, 1);
    const airborne = !this.wasOnGround;
    const eStab = airborne ? Math.max(e, 0.12) : e;
    this.stalled = airborne && V > 5 && (this.alpha > aStall || this.alpha < aStallNeg);
    this.stallWarning = airborne && V > 5 && (this.alpha > aStall - 3 * DEG || this.stalled);
    const ctrlScale = this.stalled ? 0.5 : 1;

    let aMax = cfg.alphaMaxCmdDeg * DEG;
    let aMin = -cfg.alphaMinCmdDeg * DEG;
    if (qdyn > 50) {
      const base = cfg.cl0 + dCLf;
      const aG = ((cfg.gLimit * m * G) / (qdyn * cfg.wingArea) - base) / cfg.clAlpha;
      const aGn = ((-cfg.gLimitNeg * m * G) / (qdyn * cfg.wingArea) - base) / cfg.clAlpha;
      aMax = clamp(aG, 2 * DEG, aMax);
      aMin = clamp(aGn, aMin, -1 * DEG);
    }
    const p = input.pitch;
    // Pitch law: the stick commands angle of attack around an auto-trim value.
    // With the stick neutral a PI loop on the flight-path rate holds the current
    // flight path (C*-like), which damps the phugoid and makes gentle turns easy.
    // Hands-off it never trims beyond 2.5 deg below the stall; pulling still can.
    const neutral = clamp(1 - Math.abs(p) * 5, 0, 1);
    if (!airborne) {
      this.trimAlpha = cfg.alphaTrimDeg * DEG;
    } else if (!this.stalled) {
      const level = Math.abs(_right.y) < 0.64 ? 1 : 0; // no turn compensation beyond ~40 deg bank
      this.trimAlpha -= neutral * level * 1.5 * this.gammaDot * dt;
      this.trimAlpha = clamp(this.trimAlpha, Math.max(aMin, -4 * DEG), Math.min(aMax, aStall - 2.5 * DEG));
    }
    const trim = this.trimAlpha;
    let aTarget = p >= 0 ? trim + p * Math.max(aMax - trim, 0) : trim + p * Math.max(trim - aMin, 0);
    if (airborne) aTarget = clamp(aTarget - neutral * 0.9 * this.gammaDot, aMin, aMax);
    // Rotation protection with the gear down near the runway: keep the attitude
    // 2 deg below the tail-strike angle (relaxing with height) and rate-limit the
    // command, so a held key gives a clean rotation instead of a tail strike.
    const lowGear = this.gearPos > 0.98 && this.agl < 3;
    if (this.gearPos > 0.98) {
      const relax = Math.max(0, this.agl - 2) * 3 * DEG;
      aTarget = Math.min(aTarget, this.tailAngle - 2 * DEG - Math.min(gamma, 0) + relax);
    }
    this.aCmd = approach(this.aCmd, aTarget, (lowGear ? cfg.rotateRateDeg : 40) * DEG, dt);
    aTarget = this.aCmd;
    const dm = this.dmg;
    let pitchAcc = e * ctrlScale * cfg.kAlpha * dm.pitchStab * (aTarget - this.alpha)
      - cfg.alphaDamping * (0.35 + 0.65 * e) * (0.3 + 0.7 * dm.pitchStab) * this.alphaDot
      - 0.4 * this.omega.x
      // without horizontal tail the aircraft is statically unstable in pitch
      + (1 - dm.pitchStab) * eStab * 2.5 * this.alpha;
    if (this.stalled && this.alpha > 0) pitchAcc -= eStab * cfg.kStall * (this.alpha - aStall + 2 * DEG);
    if (airborne && !this.stalled) {
      // weathervane toward the flight path when slow
      pitchAcc -= (eStab - e) * cfg.kAlpha * this.alpha;
    }

    const rollRateRight = -this.omega.z;
    let rollAcc = e * ctrlScale * cfg.rollAuthority * dm.rollAuth * input.roll
      - cfg.rollDamping * (0.3 + 0.7 * e) * rollRateRight
      - cfg.dihedral * this.beta * eStab
      + (qdyn * cfg.wingArea * cl * dm.liftRoll) / cfg.inertia[2];

    const yawRateRight = -this.omega.y;
    let yawAcc = e * cfg.yawAuthority * dm.yawStab * input.yaw
      + cfg.kBeta * this.beta * eStab * (dm.yawStab * 1.1 - 0.1)
      + cfg.betaDamping * (0.35 + 0.65 * e) * (0.3 + 0.7 * dm.yawStab) * this.betaDot
      - 0.3 * yawRateRight
      + (this.thrust * dm.thrustYaw) / cfg.inertia[1];

    this.buffet = this.stallWarning ? clamp((this.alpha - (aStall - 3 * DEG)) / (4 * DEG), 0.25, 1) : 0;
    if (this.buffet > 0) {
      const b = cfg.buffet * this.buffet * Math.max(e, 0.3);
      pitchAcc += (this.rand() - 0.5) * b;
      rollAcc += (this.rand() - 0.5) * b * 1.4;
      yawAcc += (this.rand() - 0.5) * b * 0.3;
    }

    this.deflection.pitch = input.pitch;
    this.deflection.roll = input.roll;
    this.deflection.yaw = input.yaw;

    // ---------------------------------------------------------- landing gear
    _torqueW.set(0, 0, 0);
    _omegaW.copy(this.omega).applyQuaternion(q);
    let anyContact = false;
    // nose-wheel steering, limited so the turn never exceeds ~0.3 g lateral (no tip-over)
    const steerLimit = Math.min(cfg.maxSteerDeg * DEG, Math.atan((this.wheelbase * 0.3 * G) / Math.max(V * V, 1)));
    const steer = input.yaw * steerLimit;
    const gearLocked = this.gearPos > 0.98 && !this.gearCollapsed;
    for (const g of this.gear) {
      g.inContact = false;
      g.compression = 0;
      if (!gearLocked || this.lost.has(g.name)) continue;
      _rW.copy(g.p).applyQuaternion(q);
      _p.copy(this.pos).add(_rW);
      ground.ground(_p.x, _p.z, _sample, _n);
      const pen = _sample.height - _p.y;
      if (pen <= 0) continue;
      if (_sample.surface === 'water') {
        this.ditch(_p, V);
        return;
      }
      anyContact = true;
      this.surface = _sample.surface;
      g.inContact = true;
      g.compression = pen;
      _vP.crossVectors(_omegaW, _rW).add(this.vel);
      const vn = _vP.dot(_n);
      const N = Math.max(0, g.k * pen - g.c * vn);
      _rollDir.copy(_fwd).addScaledVector(_n, -_fwd.dot(_n));
      if (_rollDir.lengthSq() < 1e-6) _rollDir.copy(_up).negate();
      _rollDir.normalize();
      if (g.steer && steer !== 0) _rollDir.applyAxisAngle(_n, -steer);
      _latDir.crossVectors(_rollDir, _n);
      const vRoll = _vP.dot(_rollDir);
      const vLat = _vP.dot(_latDir);
      const paved = _sample.surface === 'runway';
      const braking = g.braked && this.brakes;
      const mu = braking ? cfg.brakeMu * (paved ? 1 : 0.7) : cfg.rollMu * (paved ? 1 : 3.5);
      const fRoll = -mu * N * clamp(vRoll / 0.3, -1, 1);
      const fLat = -0.85 * N * clamp(vLat / 0.35, -1, 1);
      _tmp.copy(_n).multiplyScalar(N).addScaledVector(_rollDir, fRoll).addScaledVector(_latDir, fLat);
      _tmp2.add(_tmp);
      _torqueW.add(_vP.crossVectors(_rW, _tmp));
    }

    // touchdown detection
    if (anyContact && !this.wasOnGround) {
      const rate = Math.max(0, -this.vel.y);
      this.lastTouchdownRate = rate;
      if (this.settleTimer <= 0) this.events.push({ type: 'touchdown', rate });
      if (rate > cfg.maxSinkRate * 1.5) {
        this.crash(`HARD LANDING ${rate.toFixed(1)} M/S`, true, this.pos);
        return;
      }
      if (rate > cfg.maxSinkRate) {
        // the gear gives way; the aircraft drops onto its belly and slides
        // the gear gives way; its stroke still absorbs most of the sink rate
        this.gearCollapsed = true;
        this.vel.y = Math.min(0, this.vel.y + cfg.maxSinkRate * 0.8);
        for (const g of this.gear) this.loseGear(g.name, 'GEAR COLLAPSE');
        anyContact = false;
      }
    }
    this.onGround = anyContact;
    this.wasOnGround = anyContact;

    // structure: every part's contact points against terrain and buildings
    let tailNow = false;
    let hullContact = false;
    this.scrapeCount = 0;
    const roofs = ground.obstacleTop !== undefined && (ground.obstacleNear?.(this.pos.x, this.pos.z) ?? Infinity) > this.pos.y - this.reach;
    if (this.agl < this.reach + 3 || roofs) {
      for (const pc of this.colliders) {
        if (pc.role === 'gear' || this.lost.has(pc.id)) continue;
        for (const h of pc.hull) {
          if (this.lost.has(pc.id)) break;
          _rW.copy(h).applyQuaternion(q);
          _p.copy(this.pos).add(_rW);
          let pen = 0;
          let building = false;
          if (roofs && ground.obstacleTop && ground.obstacleTop(_p.x, _p.z, _p.y) > _p.y) {
            building = true;
          } else {
            ground.ground(_p.x, _p.z, _sample, _n);
            pen = _sample.height - _p.y;
            if (pen <= 0) continue;
            if (_sample.surface === 'water') {
              this.ditch(_p, V);
              return;
            }
          }
          _vP.crossVectors(_omegaW, _rW).add(this.vel);
          const core = pc.role === 'core' || pc.role === 'body';
          if (building) {
            const sev = _vP.length();
            if (core && sev > 3) {
              this.crash('BUILDING IMPACT', true, _p);
              return;
            }
            if (!core && sev > Math.min(pc.strength, 3)) {
              this.losePart(pc, _p, 'HIT BUILDING');
              continue;
            }
            // creeping into a roof: treat it like solid ground at the roof level
            pen = 0.05;
            _n.set(0, 1, 0);
          }
          const vnInto = -_vP.dot(_n);
          _vt.copy(_vP).addScaledVector(_n, vnInto);
          const vtLen = _vt.length();
          // fuselage skins slide well, wingtips and nacelles dig in
          const sev = Math.max(vnInto, 0) + (core ? 0.025 : 0.06) * vtLen;
          if (sev > pc.strength) {
            if (core) {
              const reason = this.gearCollapsed ? 'GEAR COLLAPSE, BREAKUP' : !anyContact && V > 40 ? 'TERRAIN IMPACT' : `${pc.label} STRIKE`;
              this.crash(reason, true, _p);
              return;
            }
            this.losePart(pc, _p, 'GROUND STRIKE');
            continue;
          }
          // survivable: the structure skids on the surface (belly slide, tail or wingtip scrape)
          hullContact = true;
          if (core && h.z > 2 && this.gearPos > 0.98) tailNow = true;
          const N = Math.max(0, this.skidK * pen + this.skidC * vnInto);
          const mu = _sample.surface === 'runway' ? 0.42 : 0.6;
          _tmp.copy(_n).multiplyScalar(N);
          if (vtLen > 0.05) _tmp.addScaledVector(_vt, (-mu * N * Math.min(vtLen / 0.5, 1)) / vtLen);
          _tmp2.add(_tmp);
          _torqueW.add(_hit.crossVectors(_rW, _tmp));
          if (vtLen > 4 && this.scrapeCount < this.scrapes.length) {
            const sc = this.scrapes[this.scrapeCount++];
            sc.p.copy(_p);
            sc.speed = vtLen;
          }
        }
      }
    }
    // a belly slide that came to rest ends the flight (no explosion)
    if (hullContact && !anyContact && V < 0.6 && (this.gearCollapsed || this.gearPos < 0.98)) {
      this.crash(this.gearCollapsed ? 'GEAR COLLAPSE' : 'GEAR-UP LANDING', false, this.pos);
      return;
    }
    // structural over-speed: flutter tears off tail surfaces, then wings
    const over = this.ias * MS_TO_KT / cfg.vne;
    this.overstress = over > 1.18 ? this.overstress + dt * (over - 1.1) * 4 : Math.max(0, this.overstress - dt);
    if (this.overstress > 1) {
      this.overstress = 0;
      const order = ['stab', 'fin', 'wing'];
      for (const role of order) {
        const c = this.colliders.find((pc) => pc.role === role && !this.lost.has(pc.id));
        if (c) {
          _p.copy(c.center).applyQuaternion(q).add(this.pos);
          this.losePart(c, _p, 'OVERSPEED');
          break;
        }
      }
    }

    if (tailNow && !this.tailContact) this.events.push({ type: 'tailstrike' });
    this.tailContact = tailNow;

    // ---------------------------------------------------------- integrate
    _force.add(_tmp2);
    this.gLoad = _tmp2.dot(_up) / (m * G);
    this.vel.addScaledVector(_force, dt / m);
    this.pos.addScaledVector(this.vel, dt);

    _tmp.copy(_torqueW).applyQuaternion(_qInv); // body-frame torque
    const I = cfg.inertia;
    _angAcc.set(
      pitchAcc + _tmp.x / I[0],
      -yawAcc + _tmp.y / I[1],
      -rollAcc + _tmp.z / I[2],
    );
    this.omega.addScaledVector(_angAcc, dt);
    const wl = this.omega.length();
    if (wl > 6) this.omega.multiplyScalar(6 / wl);
    const ang = this.omega.length() * dt;
    if (ang > 1e-9) {
      _dir.copy(this.omega).normalize();
      _dq.setFromAxisAngle(_dir, ang);
      this.quat.multiply(_dq).normalize();
    }

    if (!Number.isFinite(this.pos.x + this.pos.y + this.pos.z + this.vel.x + this.vel.y + this.vel.z)) {
      this.crash('NUMERIC FAULT', false, this.pos);
    }
  }

  private liftCoefficient(alpha: number, dCLf: number, aStall: number, aStallNeg: number): number {
    const cfg = this.cfg;
    if (alpha >= aStall) {
      const clMax = cfg.cl0 + dCLf + cfg.clAlpha * aStall;
      let cl = clMax * (1 - 0.42 * smoothstep(aStall, aStall + 10 * DEG, alpha));
      const beyond = alpha - aStall - 10 * DEG;
      if (beyond > 0) cl *= Math.max(0, 1 - beyond / (60 * DEG));
      return cl;
    }
    if (alpha <= aStallNeg) {
      const clMin = cfg.cl0 + dCLf + cfg.clAlpha * aStallNeg;
      let cl = clMin * (1 - 0.42 * smoothstep(-aStallNeg, -aStallNeg + 10 * DEG, -alpha));
      const beyond = -alpha + aStallNeg - 10 * DEG;
      if (beyond > 0) cl *= Math.max(0, 1 - beyond / (60 * DEG));
      return cl;
    }
    return cfg.cl0 + dCLf + cfg.clAlpha * alpha;
  }

  private updateEngine(dt: number): void {
    const cfg = this.cfg;
    const idle = cfg.idleSpool;
    const hasAB = cfg.afterburnerThrust > 0;
    switch (this.engine) {
      case 'starting':
        this.spool = approach(this.spool, idle, idle / cfg.startTime, dt);
        if (this.spool >= idle - 1e-4) this.engine = 'running';
        break;
      case 'running': {
        const cmd = hasAB ? Math.min(this.throttle / 0.85, 1) : this.throttle;
        const target = idle + (1 - idle) * cmd;
        this.spool = approach(this.spool, target, target > this.spool ? cfg.spoolUp : cfg.spoolDown, dt);
        break;
      }
      default:
        this.spool = approach(this.spool, 0, 0.12, dt);
        if (this.engine === 'stopping' && this.spool <= 0) this.engine = 'off';
    }
    const abTarget = this.engine === 'running' && hasAB && this.throttle > 0.85 && this.spool > 0.93
      ? (this.throttle - 0.85) / 0.15 : 0;
    this.abLevel = approach(this.abLevel, abTarget, abTarget > this.abLevel ? 1.6 : 3.0, dt);

    let frac = 0;
    if (this.engine === 'running' || this.engine === 'starting') {
      frac = this.spool <= idle
        ? 0.03 * (this.spool / idle) ** 2
        : 0.03 + 0.97 * ((this.spool - idle) / (1 - idle)) ** 1.25;
    }
    const lapse = Math.pow(_atm.rho / 1.225, 0.75);
    this.thrust = (cfg.maxThrust * frac + cfg.afterburnerThrust * this.abLevel) * lapse * this.dmg.thrustScale;
    if (this.dmg.thrustScale <= 0) this.abLevel = 0;
  }

  private crash(reason: string, breakup = false, point?: THREE.Vector3): void {
    if (this.crashed) return;
    this.crashed = true;
    this.crashReason = reason;
    this.breakup = breakup;
    this.crashVel.copy(this.vel);
    this.crashOmega.copy(this.omega);
    this.vel.set(0, 0, 0);
    this.omega.set(0, 0, 0);
    this.engine = 'off';
    this.spool = 0;
    this.abLevel = 0;
    this.thrust = 0;
    this.events.push({ type: 'crash', reason, breakup, point: (point ?? this.pos).clone() });
  }

  /**
   * External hit on one part (mid-air collision). Fuselage hits break the aircraft up,
   * anything else tears that part off and the flight goes on with the damage.
   */
  strike(partId: string, at: THREE.Vector3, relSpeed: number, reason: string): void {
    if (this.crashed) return;
    const c = this.colliders.find((x) => x.id === partId);
    if (!c || this.lost.has(c.id)) return;
    // the blow knocks the aircraft around
    const k = Math.min(1, relSpeed / 60) * 0.9;
    this.omega.x += (Math.random() - 0.5) * k;
    this.omega.y += (Math.random() - 0.5) * k * 0.6;
    this.omega.z += (Math.random() - 0.5) * k * 1.6;
    if (c.role === 'core' || c.role === 'body') this.crash(reason, true, at);
    else this.losePart(c, at, reason);
  }

  private ditch(p: THREE.Vector3, V: number): void {
    this.events.push({ type: 'splash', point: p.clone(), speed: V });
    // a shallow, slow touchdown on water stays in one piece (Hudson: ~67 m/s, ~4 m/s sink)
    const sink = Math.max(0, -this.vel.y);
    if (sink > 6 || V > 95 || sink + 0.06 * V > 10) this.crash('WATER IMPACT', true, p);
    else this.crash('DITCHED', false, p);
  }

  /** Separates a part (and whatever hangs on it) and updates the aerodynamics. */
  private losePart(pc: PartCollider, at: THREE.Vector3, cause: string): void {
    if (this.lost.has(pc.id)) return;
    const queue = [pc.id];
    while (queue.length) {
      const id = queue.shift() as string;
      if (this.lost.has(id)) continue;
      const c = this.colliders.find((x) => x.id === id);
      if (!c) continue;
      this.lost.add(id);
      const r = c.center.clone().applyQuaternion(this.quat);
      const point = id === pc.id ? at.clone() : r.clone().add(this.pos);
      const omegaW = this.omega.clone().applyQuaternion(this.quat);
      const vel = omegaW.cross(r).add(this.vel);
      this.events.push({ type: 'partLost', id, label: c.label, point, vel, cause });
      queue.push(...c.carries);
    }
    this.updateDamage();
  }

  private loseGear(name: string, cause: string): void {
    const c = this.colliders.find((x) => x.id === name);
    if (c) {
      this.losePart(c, c.center.clone().applyQuaternion(this.quat).add(this.pos), cause);
      return;
    }
    // headless setups without gear colliders
    this.lost.add(name);
    const g = this.gear.find((x) => x.name === name);
    const p = g ? g.p.clone().applyQuaternion(this.quat).add(this.pos) : this.pos.clone();
    this.events.push({ type: 'partLost', id: name, label: name.toUpperCase().replace('_', ' '), point: p, vel: this.vel.clone(), cause });
  }

  private updateDamage(): void {
    const d = this.dmg;
    let liftAll = 0;
    let liftOk = 0;
    let roll = 0;
    let thrAll = 0;
    let thrOk = 0;
    let thrYaw = 0;
    let wingAll = 0;
    let wingOk = 0;
    let stab = 0;
    let stabOk = 0;
    let fin = 0;
    let finOk = 0;
    let lostCount = 0;
    const span = this.cfg.wingSpan;
    for (const c of this.colliders) {
      const gone = this.lost.has(c.id);
      if (gone) lostCount += 1;
      liftAll += c.lift;
      thrAll += c.thrust;
      if (!gone) {
        liftOk += c.lift;
        thrOk += c.thrust;
      } else {
        // the remaining opposite lift / thrust is no longer balanced
        roll += c.side * c.lift * Math.max(Math.abs(c.center.x), span * 0.15);
        thrYaw += c.side * c.thrust * Math.abs(c.center.x);
      }
      if (c.role === 'wing') {
        wingAll += 1;
        if (!gone) wingOk += 1;
      } else if (c.role === 'stab') {
        stab += 1;
        if (!gone) stabOk += 1;
      } else if (c.role === 'fin') {
        fin += 1;
        if (!gone) finOk += 1;
      }
    }
    d.liftScale = liftAll > 0 ? liftOk / liftAll : 1;
    d.liftRoll = liftAll > 0 ? roll / liftAll : 0;
    d.rollAuth = wingAll > 0 ? 0.25 + 0.75 * (wingOk / wingAll) : 1;
    d.pitchStab = stab > 0 ? 0.15 + 0.85 * (stabOk / stab) : 1;
    d.yawStab = fin > 0 ? 0.1 + 0.9 * (finOk / fin) : 1;
    d.thrustScale = thrAll > 0 ? thrOk / thrAll : 1;
    d.thrustYaw = thrAll > 0 && thrOk > 0 ? thrYaw / thrOk : 0;
    d.dragAdd = lostCount * 0.006;
  }


  /** Interpolated render pose. */
  renderPose(outPos: THREE.Vector3, outQuat: THREE.Quaternion): void {
    const t = this.alphaInterp;
    outPos.lerpVectors(this.prevPos, this.pos, t);
    outQuat.slerpQuaternions(this.prevQuat, this.quat, t);
  }
}
