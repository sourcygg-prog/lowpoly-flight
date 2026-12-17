import * as THREE from 'three';
import { clamp, damp } from './math';

export type CameraMode = 'chase' | 'cockpit' | 'orbit';
const MODES: CameraMode[] = ['chase', 'cockpit', 'orbit'];

export interface CameraTarget {
  position: THREE.Vector3;
  quaternion: THREE.Quaternion;
  cockpitEye: THREE.Vector3;
  chaseDistance: number;
  chaseHeight: number;
  /** 0..1 stall buffet / impact shake */
  shake: number;
}

const _v = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _q2 = new THREE.Quaternion();
const _e = new THREE.Euler(0, 0, 0, 'YXZ');
const UP = new THREE.Vector3(0, 1, 0);

/**
 * Chase / cockpit / free-orbit camera. One-finger drag on the canvas orbits or looks around,
 * two-finger pinch zooms (distance or field of view). Mouse drag + wheel work on desktop.
 */
export class CameraRig {
  readonly camera: THREE.PerspectiveCamera;
  mode: CameraMode = 'chase';
  private yawOff = 0;
  private pitchOff = 0;
  private zoom = 1;
  private lastInteraction = -1e9;
  private orbitYaw = 0;
  private orbitPitch = 0.25;
  private readonly smoothQ = new THREE.Quaternion();
  private readonly pointers = new Map<number, { x: number; y: number }>();
  private pinchDist = 0;
  private time = 0;
  private initialised = false;
  onGesture: (() => void) | null = null;

  constructor(aspect: number) {
    this.camera = new THREE.PerspectiveCamera(60, aspect, 0.5, 90000);
  }

  attach(el: HTMLElement): void {
    el.addEventListener('pointerdown', this.onDown);
    el.addEventListener('pointermove', this.onMove);
    el.addEventListener('pointerup', this.onUp);
    el.addEventListener('pointercancel', this.onUp);
    el.addEventListener('lostpointercapture', this.onUp);
    el.addEventListener('wheel', (e) => {
      e.preventDefault();
      this.zoom = clamp(this.zoom * Math.exp(e.deltaY * 0.001), 0.35, 3.5);
      this.lastInteraction = this.time;
    }, { passive: false });
  }

  cycle(): CameraMode {
    const i = MODES.indexOf(this.mode);
    this.setMode(MODES[(i + 1) % MODES.length]);
    return this.mode;
  }

  setMode(m: CameraMode): void {
    if (m === 'orbit') {
      // start the orbit where the chase camera currently is
      _v.copy(this.camera.position).sub(this.lastTarget);
      this.orbitYaw = Math.atan2(_v.x, _v.z);
      this.orbitPitch = Math.asin(clamp(_v.y / Math.max(_v.length(), 1e-3), -0.95, 0.95));
    }
    this.mode = m;
    this.yawOff = 0;
    // in the cockpit look slightly down, so the panel and the outside are both in view
    this.pitchOff = m === 'cockpit' ? -0.16 : 0;
    this.zoom = 1;
  }

  snap(): void {
    this.initialised = false;
  }

  private readonly lastTarget = new THREE.Vector3();

  private readonly onDown = (e: PointerEvent): void => {
    e.preventDefault();
    this.onGesture?.();
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (this.pointers.size === 2) this.pinchDist = this.pinchSpan();
    this.lastInteraction = this.time;
  };

  private readonly onMove = (e: PointerEvent): void => {
    const p = this.pointers.get(e.pointerId);
    if (!p) return;
    e.preventDefault();
    if (this.pointers.size === 1) {
      const dx = e.clientX - p.x;
      const dy = e.clientY - p.y;
      const k = this.mode === 'cockpit' ? 0.0045 : 0.006;
      if (this.mode === 'orbit') {
        this.orbitYaw -= dx * k;
        this.orbitPitch = clamp(this.orbitPitch + dy * k, -1.2, 1.45);
      } else {
        this.yawOff -= dx * k;
        this.pitchOff = clamp(this.pitchOff - dy * k, -1.2, 1.2);
      }
    }
    p.x = e.clientX;
    p.y = e.clientY;
    if (this.pointers.size === 2) {
      const d = this.pinchSpan();
      if (this.pinchDist > 0 && d > 0) this.zoom = clamp(this.zoom * (this.pinchDist / d), 0.35, 3.5);
      this.pinchDist = d;
    }
    this.lastInteraction = this.time;
  };

  private readonly onUp = (e: PointerEvent): void => {
    this.pointers.delete(e.pointerId);
    this.pinchDist = this.pointers.size === 2 ? this.pinchSpan() : 0;
  };

  private pinchSpan(): number {
    const pts = [...this.pointers.values()];
    if (pts.length < 2) return 0;
    return Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
  }

  update(dt: number, t: CameraTarget): void {
    this.time += dt;
    this.lastTarget.copy(t.position);
    const cam = this.camera;
    if (!this.initialised) {
      this.smoothQ.copy(t.quaternion);
      this.initialised = true;
    }
    this.smoothQ.slerp(t.quaternion, damp(5, dt));

    const idle = this.time - this.lastInteraction > 2.5;
    if (idle && this.mode === 'chase') {
      const k = damp(1.5, dt);
      this.yawOff -= this.yawOff * k;
      this.pitchOff -= this.pitchOff * k;
    }

    let near = 0.5;
    let fov = 60;
    if (this.mode === 'chase') {
      const dist = t.chaseDistance * this.zoom;
      _q.setFromEuler(_e.set(this.pitchOff, this.yawOff, 0, 'YXZ'));
      _v.set(0, t.chaseHeight * this.zoom, dist).applyQuaternion(_q).applyQuaternion(this.smoothQ);
      cam.position.copy(t.position).add(_v);
      cam.up.set(0, 1, 0).applyQuaternion(this.smoothQ);
      _v2.set(0, t.chaseHeight * 0.3, 0).applyQuaternion(this.smoothQ).add(t.position);
      cam.lookAt(_v2);
      near = clamp(dist * 0.06, 0.5, 6);
      fov = 60;
    } else if (this.mode === 'cockpit') {
      _v.copy(t.cockpitEye).applyQuaternion(t.quaternion);
      cam.position.copy(t.position).add(_v);
      _q.setFromEuler(_e.set(this.pitchOff, this.yawOff, 0, 'YXZ'));
      cam.quaternion.copy(t.quaternion).multiply(_q);
      cam.up.set(0, 1, 0).applyQuaternion(t.quaternion);
      near = 0.6;
      fov = clamp(68 * this.zoom, 25, 90);
    } else {
      const dist = t.chaseDistance * 1.15 * this.zoom;
      const cp = Math.cos(this.orbitPitch);
      _v.set(Math.sin(this.orbitYaw) * cp, Math.sin(this.orbitPitch), Math.cos(this.orbitYaw) * cp).multiplyScalar(dist);
      cam.position.copy(t.position).add(_v);
      cam.up.copy(UP);
      cam.lookAt(t.position);
      near = clamp(dist * 0.06, 0.5, 6);
      fov = 55;
    }

    if (t.shake > 0) {
      const a = t.shake * (this.mode === 'cockpit' ? 0.006 : 0.004);
      _q2.setFromEuler(_e.set(
        (Math.sin(this.time * 61) + Math.sin(this.time * 37)) * a,
        Math.sin(this.time * 53) * a,
        Math.sin(this.time * 71) * a * 1.5,
        'YXZ',
      ));
      cam.quaternion.multiply(_q2);
    }

    if (Math.abs(cam.near - near) > 1e-3 || Math.abs(cam.fov - fov) > 1e-3) {
      cam.near = near;
      cam.fov = fov;
      cam.updateProjectionMatrix();
    }
  }

  setAspect(aspect: number): void {
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
  }

  setFar(far: number): void {
    this.camera.far = far;
    this.camera.updateProjectionMatrix();
  }
}
