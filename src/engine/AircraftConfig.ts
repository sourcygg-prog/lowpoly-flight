export type AircraftId = 'f15e' | 'b747';

type Vec3 = [number, number, number];
type FlapTable = [number, number, number]; // values at 0 / 15 / 30 deg

/**
 * Flight-model parameters. Axis convention (three.js body frame):
 * +X right wing, +Y up, -Z nose. Angular "authority" values are angular accelerations
 * in rad/s^2 at the reference dynamic pressure (0.5 * 1.225 * vRef^2).
 */
export interface AircraftConfig {
  id: AircraftId;
  name: string;
  short: string;
  model: string;

  mass: number;
  /** Principal moments of inertia [pitch(X), yaw(Y), roll(Z)] in kg m^2. */
  inertia: Vec3;
  wingArea: number;
  wingSpan: number;

  // --- lift
  cl0: number;
  clAlpha: number;
  alphaStallDeg: number;
  alphaStallNegDeg: number;
  clFlaps: FlapTable;
  stallReductionDeg: FlapTable;
  // --- drag
  cd0: number;
  cdFlaps: FlapTable;
  cdGear: number;
  inducedK: number;
  sideForce: number;
  mcrit: number;
  waveDrag: number;

  // --- propulsion
  maxThrust: number;
  afterburnerThrust: number;
  idleSpool: number;
  spoolUp: number;
  spoolDown: number;
  startTime: number;
  fanRate: number;

  // --- handling (direct angular-acceleration model)
  vRef: number;
  kAlpha: number;
  alphaDamping: number;
  alphaTrimDeg: number;
  /** max rate of the AoA command with the wheels near the ground (deg/s) */
  rotateRateDeg: number;
  alphaMaxCmdDeg: number;
  alphaMinCmdDeg: number;
  gLimit: number;
  gLimitNeg: number;
  rollAuthority: number;
  rollDamping: number;
  yawAuthority: number;
  kBeta: number;
  betaDamping: number;
  dihedral: number;
  kStall: number;
  buffet: number;

  // --- systems
  flapRate: number;
  gearTransit: number;
  vne: number; // kt IAS

  // --- ground
  gearFrequency: number;
  gearDamping: number;
  maxSteerDeg: number;
  brakeMu: number;
  rollMu: number;
  maxSinkRate: number;

  // --- crash probes (body frame, metres)
  probes: { name: string; p: Vec3 }[];

  // --- camera / presentation
  chaseDistance: number;
  chaseHeight: number;
  shadowRadius: number;
  deflection: { elevator: number; aileron: number; rudder: number; stabRoll: number };
}

export const AIRCRAFT: Record<AircraftId, AircraftConfig> = {
  f15e: {
    id: 'f15e',
    name: 'F-15E Strike Eagle',
    short: 'F-15E',
    model: 'f15e.glb',
    mass: 28000,
    inertia: [28000 * 3.1 ** 2, 28000 * 3.4 ** 2, 28000 * 1.7 ** 2],
    wingArea: 56.5,
    wingSpan: 13.05,
    cl0: 0.05,
    clAlpha: 3.9,
    alphaStallDeg: 24,
    alphaStallNegDeg: 14,
    clFlaps: [0, 0.18, 0.32],
    stallReductionDeg: [0, 1, 2],
    cd0: 0.024,
    cdFlaps: [0, 0.012, 0.028],
    cdGear: 0.02,
    inducedK: 0.14,
    sideForce: 0.9,
    mcrit: 0.88,
    waveDrag: 2.4,
    maxThrust: 158000,
    afterburnerThrust: 100000,
    idleSpool: 0.22,
    spoolUp: 0.45,
    spoolDown: 0.6,
    startTime: 5,
    fanRate: 0,
    vRef: 120,
    kAlpha: 9,
    alphaDamping: 4.2,
    alphaTrimDeg: 2.5,
    rotateRateDeg: 8,
    alphaMaxCmdDeg: 27,
    alphaMinCmdDeg: 8,
    gLimit: 9,
    gLimitNeg: 3,
    rollAuthority: 15,
    rollDamping: 4.3,
    yawAuthority: 1.6,
    kBeta: 6,
    betaDamping: 2.6,
    dihedral: 1.4,
    kStall: 6,
    buffet: 3.0,
    flapRate: 12,
    gearTransit: 3.5,
    vne: 750,
    gearFrequency: 1.8,
    gearDamping: 0.7,
    maxSteerDeg: 32,
    brakeMu: 0.6,
    rollMu: 0.02,
    maxSinkRate: 8,
    probes: [
      { name: 'NOSE', p: [0, 0.05, -10.5] },
      { name: 'TAIL', p: [0, 0.0, 9.0] },
      { name: 'L WING', p: [-6.5, -0.05, 3.6] },
      { name: 'R WING', p: [6.5, -0.05, 3.6] },
      { name: 'BELLY', p: [0, -1.5, 0.3] },
    ],
    chaseDistance: 24,
    chaseHeight: 5.0,
    shadowRadius: 34,
    deflection: { elevator: 20, aileron: 22, rudder: 25, stabRoll: 8 },
  },
  b747: {
    id: 'b747',
    name: 'Boeing 747-400',
    short: 'B747',
    model: 'b747.glb',
    mass: 300000,
    inertia: [300000 * 12.5 ** 2, 300000 * 15.0 ** 2, 300000 * 9.5 ** 2],
    wingArea: 541,
    wingSpan: 64.4,
    cl0: 0.22,
    clAlpha: 5.2,
    alphaStallDeg: 15,
    alphaStallNegDeg: 9,
    clFlaps: [0, 0.55, 0.95],
    stallReductionDeg: [0, 1, 2],
    cd0: 0.021,
    cdFlaps: [0, 0.018, 0.05],
    cdGear: 0.016,
    inducedK: 0.047,
    sideForce: 0.7,
    mcrit: 0.86,
    waveDrag: 8,
    maxThrust: 1008000,
    afterburnerThrust: 0,
    idleSpool: 0.22,
    spoolUp: 0.16,
    spoolDown: 0.22,
    startTime: 9,
    fanRate: 42,
    vRef: 95,
    kAlpha: 2.6,
    alphaDamping: 2.2,
    alphaTrimDeg: 2.5,
    rotateRateDeg: 3,
    alphaMaxCmdDeg: 16,
    alphaMinCmdDeg: 5,
    gLimit: 2.5,
    gLimitNeg: 1,
    rollAuthority: 1.1,
    rollDamping: 1.9,
    yawAuthority: 0.35,
    kBeta: 1.6,
    betaDamping: 1.4,
    dihedral: 0.6,
    kStall: 1.8,
    buffet: 0.8,
    flapRate: 2.5,
    gearTransit: 8,
    vne: 365,
    gearFrequency: 1.3,
    gearDamping: 0.7,
    maxSteerDeg: 45,
    brakeMu: 0.5,
    rollMu: 0.015,
    maxSinkRate: 8,
    probes: [
      { name: 'NOSE', p: [0, -0.75, -33.2] },
      { name: 'TAIL', p: [0, 1.9, 37.4] },
      { name: 'L WING', p: [-32.3, 1.5, 17.0] },
      { name: 'R WING', p: [32.3, 1.5, 17.0] },
      { name: 'BELLY', p: [0, -3.25, 0] },
      { name: 'ENG 1', p: [-21.0, -3.2, 5.4] },
      { name: 'ENG 4', p: [21.0, -3.2, 5.4] },
    ],
    chaseDistance: 92,
    chaseHeight: 17,
    shadowRadius: 80,
    deflection: { elevator: 22, aileron: 20, rudder: 25, stabRoll: 0 },
  },
};
