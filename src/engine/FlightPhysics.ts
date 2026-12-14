import * as THREE from 'three';
import type { AircraftConfig } from './AircraftConfig';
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
  | { type: 'crash'; reason: string };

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

  constructor(cfg: AircraftConfig, gearPoints: { name: string; p: THREE.Vector3 }[]) {
    this.cfg = cfg;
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
    for (const g of this.gear) g.inContact = true;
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
    const m = cfg.mass;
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
      + 0.4 * Math.sin(this.beta) ** 2;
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
        _tmp.multiplyScalar((qdyn * cfg.wingArea * cl) / ll);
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
    let pitchAcc = e * ctrlScale * cfg.kAlpha * (aTarget - this.alpha)
      - cfg.alphaDamping * (0.35 + 0.65 * e) * this.alphaDot
      - 0.4 * this.omega.x;
    if (this.stalled && this.alpha > 0) pitchAcc -= eStab * cfg.kStall * (this.alpha - aStall + 2 * DEG);
    if (airborne && !this.stalled) {
      // weathervane toward the flight path when slow
      pitchAcc -= (eStab - e) * cfg.kAlpha * this.alpha;
    }

    const rollRateRight = -this.omega.z;
    let rollAcc = e * ctrlScale * cfg.rollAuthority * input.roll
      - cfg.rollDamping * (0.3 + 0.7 * e) * rollRateRight
      - cfg.dihedral * this.beta * eStab;

    const yawRateRight = -this.omega.y;
    let yawAcc = e * cfg.yawAuthority * input.yaw
      + cfg.kBeta * this.beta * eStab
      + cfg.betaDamping * (0.35 + 0.65 * e) * this.betaDot
      - 0.3 * yawRateRight;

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
    const gearLocked = this.gearPos > 0.98;
    for (const g of this.gear) {
      g.inContact = false;
      g.compression = 0;
      if (!gearLocked) continue;
      _rW.copy(g.p).applyQuaternion(q);
      _p.copy(this.pos).add(_rW);
      ground.ground(_p.x, _p.z, _sample, _n);
      const pen = _sample.height - _p.y;
      if (pen <= 0) continue;
      if (_sample.surface === 'water') {
        this.crash('DITCHED');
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
      if (rate > cfg.maxSinkRate) {
        this.crash(`HARD LANDING ${rate.toFixed(1)} M/S`);
        return;
      }
    }
    this.onGround = anyContact;
    this.wasOnGround = anyContact;

    // crash probes
    let tailNow = false;
    for (const pr of cfg.probes) {
      _rW.set(pr.p[0], pr.p[1], pr.p[2]).applyQuaternion(q);
      _p.copy(this.pos).add(_rW);
      ground.ground(_p.x, _p.z, _sample);
      const pen = _sample.height - _p.y;
      if (pr.name === 'TAIL' && pen > 0 && this.gearPos > 0.98 && _sample.surface !== 'water') {
        _vP.crossVectors(_omegaW, _rW).add(this.vel);
        if (_vP.y > -3) {
          // gentle scrape: the tail skids on the surface, survivable
          tailNow = true;
          const main = this.gear[this.gear.length - 1];
          const N = Math.max(0, 2 * main.k * pen - 2 * main.c * _vP.y);
          _tmp.set(-_vP.x, 0, -_vP.z);
          const hl = _tmp.length();
          if (hl > 0.05) _tmp.multiplyScalar((0.5 * N) / hl);
          else _tmp.set(0, 0, 0);
          _tmp.y = N;
          _tmp2.add(_tmp);
          _torqueW.add(_vP.crossVectors(_rW, _tmp));
          continue;
        }
      }
      if (pen > 0.03) {
        if (_sample.surface === 'water') this.crash('DITCHED');
        else if (pr.name === 'BELLY' && this.gearPos < 0.98) this.crash('GEAR-UP LANDING');
        else if (V > 40 && !anyContact) this.crash('TERRAIN IMPACT');
        else this.crash(`${pr.name} STRIKE`);
        return;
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
      this.crash('NUMERIC FAULT');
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
    this.thrust = (cfg.maxThrust * frac + cfg.afterburnerThrust * this.abLevel) * lapse;
  }

  private crash(reason: string): void {
    if (this.crashed) return;
    this.crashed = true;
    this.crashReason = reason;
    this.vel.set(0, 0, 0);
    this.omega.set(0, 0, 0);
    this.engine = 'off';
    this.spool = 0;
    this.abLevel = 0;
    this.thrust = 0;
    this.events.push({ type: 'crash', reason });
  }

  /** Interpolated render pose. */
  renderPose(outPos: THREE.Vector3, outQuat: THREE.Quaternion): void {
    const t = this.alphaInterp;
    outPos.lerpVectors(this.prevPos, this.pos, t);
    outQuat.slerpQuaternions(this.prevQuat, this.quat, t);
  }
}
