import * as THREE from 'three';

export type Quality = 'low' | 'medium' | 'high';

export interface QualityProfile {
  pixelRatio: number;
  shadows: boolean;
  shadowMapSize: number;
  far: number;
  fogDensity: number;
  clouds: number;
}

export const QUALITY: Record<Quality, QualityProfile> = {
  low: { pixelRatio: 1, shadows: false, shadowMapSize: 512, far: 45000, fogDensity: 0.000072, clouds: 22 },
  medium: { pixelRatio: 1.5, shadows: true, shadowMapSize: 1024, far: 65000, fogDensity: 0.000054, clouds: 40 },
  high: { pixelRatio: 2, shadows: true, shadowMapSize: 2048, far: 90000, fogDensity: 0.000042, clouds: 60 },
};

// palette (sRGB); THREE.Color converts to the linear working space
const ZENITH = '#5E84AA';
const HORIZON = '#C2CFD9';
const BELOW = '#A3AEB4';
const SUN = '#FFE4C0';

const skyVertex = /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = position;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mv;
}`;

const skyFragment = /* glsl */ `
uniform vec3 uZenith;
uniform vec3 uHorizon;
uniform vec3 uBelow;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
varying vec3 vDir;
void main() {
  vec3 d = normalize(vDir);
  float t = d.y;
  vec3 col;
  if (t >= 0.0) {
    float k = pow(smoothstep(0.0, 0.62, t), 0.75);
    col = mix(uHorizon, uZenith, k);
  } else {
    col = mix(uHorizon, uBelow, smoothstep(0.0, -0.18, t));
  }
  float s = max(dot(d, uSunDir), 0.0);
  col += uSunColor * (pow(s, 1400.0) * 5.0 + pow(s, 28.0) * 0.10);
  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

/**
 * Sky dome, horizon-matched exponential fog, warm sun with an aircraft-centred shadow
 * frustum and a cool hemisphere fill.
 */
export class Atmosphere {
  readonly sunDir = new THREE.Vector3(0.48, 0.62, 0.62).normalize();
  readonly horizon = new THREE.Color(HORIZON);
  readonly fog: THREE.FogExp2;
  readonly sun: THREE.DirectionalLight;
  readonly hemi: THREE.HemisphereLight;
  readonly sky: THREE.Mesh;
  private readonly skyMat: THREE.ShaderMaterial;
  private shadowRadius = 40;

  constructor(scene: THREE.Scene) {
    this.fog = new THREE.FogExp2(this.horizon.getHex(), QUALITY.high.fogDensity);
    this.fog.color.copy(this.horizon);
    scene.fog = this.fog;
    scene.background = this.horizon.clone();

    this.skyMat = new THREE.ShaderMaterial({
      uniforms: {
        uZenith: { value: new THREE.Color(ZENITH) },
        uHorizon: { value: this.horizon },
        uBelow: { value: new THREE.Color(BELOW) },
        uSunDir: { value: this.sunDir },
        uSunColor: { value: new THREE.Color(SUN) },
      },
      vertexShader: skyVertex,
      fragmentShader: skyFragment,
      side: THREE.BackSide,
      depthWrite: false,
      depthTest: false,
      fog: false,
    });
    this.sky = new THREE.Mesh(new THREE.SphereGeometry(1, 48, 24), this.skyMat);
    this.sky.renderOrder = -10;
    this.sky.frustumCulled = false;
    scene.add(this.sky);

    this.hemi = new THREE.HemisphereLight('#C9D9E8', '#5D5747', 1.15);
    scene.add(this.hemi);

    this.sun = new THREE.DirectionalLight(SUN, 2.5);
    this.sun.castShadow = true;
    this.sun.shadow.bias = -0.0004;
    this.sun.shadow.normalBias = 0.04;
    scene.add(this.sun);
    scene.add(this.sun.target);
  }

  setQuality(q: QualityProfile, shadowRadius: number): void {
    this.fog.density = q.fogDensity;
    this.sky.scale.setScalar(q.far * 0.9);
    this.sun.castShadow = q.shadows;
    this.shadowRadius = shadowRadius;
    const sh = this.sun.shadow;
    if (sh.mapSize.x !== q.shadowMapSize) {
      sh.mapSize.set(q.shadowMapSize, q.shadowMapSize);
      sh.map?.dispose();
      sh.map = null;
    }
    const cam = sh.camera;
    cam.left = -shadowRadius;
    cam.right = shadowRadius;
    cam.top = shadowRadius;
    cam.bottom = -shadowRadius;
    cam.near = 1;
    cam.far = shadowRadius * 2 + 1200;
    cam.updateProjectionMatrix();
  }

  /** Keep the sky centred on the camera and the shadow frustum on the aircraft. */
  update(cameraPos: THREE.Vector3, focus: THREE.Vector3): void {
    this.sky.position.copy(cameraPos);
    // snap to shadow texels to avoid shimmering
    const texel = (this.shadowRadius * 2) / this.sun.shadow.mapSize.x;
    const fx = Math.round(focus.x / texel) * texel;
    const fy = Math.round(focus.y / texel) * texel;
    const fz = Math.round(focus.z / texel) * texel;
    this.sun.target.position.set(fx, fy, fz);
    this.sun.position.set(fx, fy, fz).addScaledVector(this.sunDir, this.shadowRadius + 600);
  }

  /** Pre-filtered environment from the sky gradient for metallic aircraft surfaces. */
  buildEnvironment(renderer: THREE.WebGLRenderer): THREE.Texture {
    const pmrem = new THREE.PMREMGenerator(renderer);
    const envScene = new THREE.Scene();
    const dome = new THREE.Mesh(new THREE.SphereGeometry(100, 32, 16), this.skyMat.clone());
    envScene.add(dome);
    const ground = new THREE.Mesh(
      new THREE.CircleGeometry(95, 24).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: '#59614A' }),
    );
    ground.position.y = -8;
    envScene.add(ground);
    const rt = pmrem.fromScene(envScene, 0.02);
    pmrem.dispose();
    return rt.texture;
  }
}
