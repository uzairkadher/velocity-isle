// Static game data: cars, upgrades, career series, AI drivers.

export const CARS = [
  {
    id: 'classic', name: 'Metro Van', price: 0,
    desc: 'A tall city panel van with a big windscreen and room for everything. Slow and soft, but forgiving, grippy enough and cheap to upgrade. Your first vehicle.',
    stats: { maxSpeed: 55, accel: 14, grip: 6.2, turn: 0.92, brake: 34, offroad: 0.58 },
    shape: 'classic',
  },
  {
    id: 'raiden', name: 'Ridge Pickup', price: 4500,
    desc: 'A chunky crew-cab pickup with a deep load bed and tall tyres. Steady on rough roads and a cheap first step up that loves upgrades.',
    stats: { maxSpeed: 60, accel: 17, grip: 6.8, turn: 0.98, brake: 37, offroad: 0.78 },
    shape: 'raiden',
  },
  {
    id: 'muscle', name: 'Gravel Hatch', price: 9000,
    desc: 'A wide-arched rally hatchback with a roof scoop and lamp pod. All-wheel drive; barely slows down on grass and gravel.',
    stats: { maxSpeed: 66, accel: 22, grip: 8.0, turn: 1.08, brake: 40, offroad: 0.90 },
    shape: 'muscle',
  },
  {
    id: 'hornet', name: 'Thunder Coupe', price: 16000,
    desc: 'A broad-shouldered muscle coupe with a long bonnet and quad lamps. Monster straight-line speed, needs respect in the corners.',
    stats: { maxSpeed: 71, accel: 22, grip: 6.9, turn: 0.98, brake: 40 },
    shape: 'pony',
  },
  {
    id: 'rally', name: 'Patrol Interceptor', price: 19000,
    desc: 'A black-and-white patrol sedan with a light bar and push bumper. Balanced, quick and planted at speed, just like it looks.',
    stats: { maxSpeed: 73, accel: 23, grip: 7.8, turn: 1.05, brake: 42 },
    shape: 'rally',
  },
  {
    id: 'groupb', name: 'Sand Viper', price: 22000,
    desc: 'An open tube-frame dune buggy with an exposed engine and huge rear tyres. Light, loose and almost unbothered by rough ground.',
    stats: { maxSpeed: 64, accel: 21, grip: 7.4, turn: 1.12, brake: 38, offroad: 0.95 },
    shape: 'groupb',
  },
  {
    id: 'mamba', name: 'Coast Roadster', price: 24000,
    desc: 'A classic open-top roadster with a long bonnet, chrome grille and tan cockpit. Sweet steering and a lovely exhaust note.',
    stats: { maxSpeed: 72, accel: 23, grip: 7.8, turn: 1.08, brake: 42 },
    shape: 'mamba',
  },
  {
    id: 'super', name: 'Regal Limo', price: 26000,
    desc: 'A stretched black limousine with a chrome waterfall grille. Heavy, stately and in no hurry to turn, but it cruises all day.',
    stats: { maxSpeed: 66, accel: 17, grip: 6.6, turn: 0.88, brake: 38 },
    shape: 'super',
  },
  {
    id: 'kaze', name: 'Titan Monster', price: 30000,
    desc: 'A towering monster truck on giant tyres with exhaust stacks behind the cab. Slow on the road, unstoppable off it.',
    stats: { maxSpeed: 58, accel: 18, grip: 6.4, turn: 0.90, brake: 36, offroad: 0.98 },
    shape: 'kaze',
  },
  {
    id: 'fiamma', name: 'Apex GT', price: 40000,
    desc: 'A low, wide supercar with a big rear wing and sharp wedge nose. Very fast, very grippy and surprisingly friendly.',
    stats: { maxSpeed: 80, accel: 25, grip: 8.6, turn: 1.10, brake: 46 },
    shape: 'v12',
  },
  {
    id: 'centro', name: 'Zenith Hyper', price: 50000,
    desc: 'A futuristic electric hypercar concept with a teardrop canopy. Near-silent, brutally quick and glued to the road.',
    stats: { maxSpeed: 85, accel: 26, grip: 9.0, turn: 1.12, brake: 47 },
    shape: 'centro',
  },
  {
    id: 'formula', name: 'Velocity GP', price: 60000,
    desc: 'A ground-effect open-wheel single-seater with halo and wide slicks. The fastest thing on four wheels.',
    stats: { maxSpeed: 90, accel: 27, grip: 9.8, turn: 1.18, brake: 52 },
    shape: 'formula',
  },
];

/**
 * Cars that left the roster, with the car a save that owned one is given instead and the
 * price refunded when it already owns that one (see career.loadProfile).
 */
export const RETIRED_CARS = {
  hatch: { to: 'classic', price: 0 },
  gt: { to: 'hornet', price: 14000 },
  proto: { to: 'fiamma', price: 32000 },
  hyper: { to: 'fiamma', price: 48000 },
};

export const UPGRADES = [
  { id: 'engine', name: 'Engine', desc: '+top speed, +acceleration', maxLevel: 5 },
  { id: 'tires', name: 'Tires', desc: '+cornering grip', maxLevel: 5 },
  { id: 'brakes', name: 'Brakes', desc: '+braking power', maxLevel: 5 },
  { id: 'aero', name: 'Aero kit', desc: '+turn-in response, +high-speed stability', maxLevel: 5 },
];

const clampLevel = (v) => Number.isFinite(v) ? Math.max(0, Math.min(5, Math.floor(v))) : 0;

export function upgradeCost(car, upgradeId, currentLevel) {
  const price = Number.isFinite(car?.price) ? Math.max(0, car.price) : 0;
  const base = 900 + price * 0.045;
  return Math.round((base * Math.pow(clampLevel(currentLevel) + 1, 1.45)) / 50) * 50;
}

/** Apply upgrade levels to a car's base stats. */
export function effectiveStats(car, levels = {}) {
  const e = clampLevel(levels?.engine), t = clampLevel(levels?.tires), b = clampLevel(levels?.brakes), a = clampLevel(levels?.aero);
  const s = car?.stats || {};   // a missing/stat-less car degrades to zero stats, like upgradeCost's price guard
  const num = (v) => Number.isFinite(v) ? v : 0;
  return {
    maxSpeed: num(s.maxSpeed) * (1 + 0.045 * e),
    accel: num(s.accel) * (1 + 0.07 * e),
    grip: num(s.grip) * (1 + 0.06 * t + 0.02 * a),
    turn: num(s.turn) * (1 + 0.035 * a),
    brake: num(s.brake) * (1 + 0.08 * b),
    offroad: s.offroad,
  };
}

/** Paint colours: the player colours for split screen and the garage's paint
 * shop (same order as PAINT_NAMES). Vivid true colours with clean white/black
 * (never pure #ffffff/#000000, which clip/crush under AgX); hues stay in the
 * same families as before, so a saved paint index keeps its identity. */
export const PLAYER_COLORS = [
  0xff6a00, 0x1f7ae0, 0x12c46a, 0xf5b800, 0x00c2a8, 0xff4f9a, 0x00b7eb, 0xf7f7f5,
  0x14161a, 0x20409a, 0xe01a12, 0xc9ced6,
];
/** A respray at Festival HQ (a new car's colour at the dealer is free). */
export const PAINT_COST = 250;
export const PAINT_NAMES = [
  'Festival Orange', 'Electric Blue', 'Mint Green', 'Sunburst Yellow', 'Lagoon Teal', 'Hot Pink', 'Cyan Rush', 'Pearl White',
  'Midnight Black', 'Navy Blue', 'Racing Red', 'Silver',
];

export const AI_COLORS = [
  0xd9261c, 0x1f7ae0, 0x18a058, 0xf5a800, 0x00c2a8, 0x0f9b8a, 0xe85d04, 0x8b95a1,
  0x2c3e50, 0xff2e88, 0x00b7eb, 0xa8b820,
];

export const AI_DRIVERS = [
  { name: 'M. Voss', skill: 1.00 },
  { name: 'K. Rinne', skill: 0.97 },
  { name: 'L. Hart', skill: 0.99 },
  { name: 'S. Ortiz', skill: 0.94 },
  { name: 'A. Nakamura', skill: 0.95 },
  { name: 'J. Kowalski', skill: 0.91 },
  { name: 'D. Okafor', skill: 0.93 },
  { name: 'E. Lindqvist', skill: 0.90 },
  { name: 'R. Da Silva', skill: 0.92 },
  { name: 'T. Brennan', skill: 0.88 },
  { name: 'Y. Petrova', skill: 0.89 },
  { name: 'F. Moreau', skill: 0.87 },
];

export const POINTS = [25, 18, 15, 12, 10, 8, 6, 4, 2, 1];

export const SERIES = [
  {
    id: 'rookie', name: 'Rookie Cup', tier: 1,
    desc: 'Three short races against club drivers. Win it to earn your Pro licence.',
    aiCount: 5, aiSkill: 0.72, requires: null, requireRank: 3, level: 1,
    prize: [3000, 2200, 1600, 1100, 800, 500],
    bonus: 6000,
    events: [
      { track: 'sunrise', laps: 2 },
      { track: 'coastal', laps: 2 },
      { track: 'alpine', laps: 2 },
    ],
  },
  {
    id: 'pro', name: 'Pro Series', tier: 2,
    desc: 'Longer races, sharper opponents, real prize money.',
    aiCount: 7, aiSkill: 0.9, requires: 'rookie', requireRank: 3, level: 5,
    prize: [6000, 4400, 3200, 2400, 1800, 1200, 800, 500],
    bonus: 15000,
    events: [
      { track: 'desert', laps: 3 },
      { track: 'monza', laps: 2 },
      { track: 'neon', laps: 3 },
      { track: 'interlagos', laps: 2 },
      { track: 'coastal', laps: 3 },
    ],
  },
  {
    id: 'gp', name: 'Grand Prix Championship', tier: 3,
    desc: 'The world championship. Nine elite drivers, six circuits, no mercy.',
    aiCount: 9, aiSkill: 1.0, requires: 'pro', requireRank: 2, level: 8,
    prize: [14000, 10000, 7500, 5500, 4000, 3000, 2200, 1500, 1000, 600],
    bonus: 40000,
    events: [
      { track: 'silverstone', laps: 3 },
      { track: 'alpine', laps: 4 },
      { track: 'monza', laps: 3 },
      { track: 'spa', laps: 3 },
      { track: 'interlagos', laps: 3 },
      { track: 'neon', laps: 4 },
    ],
  },
  {
    id: 'legends', name: 'Legends Endurance', tier: 4,
    desc: 'Long-distance showdown for champions only. Everything you own, on the line.',
    aiCount: 11, aiSkill: 1.06, requires: 'gp', requireRank: 1, level: 12,
    prize: [30000, 20000, 14000, 10000, 8000, 6000, 4500, 3500, 2500, 2000, 1500, 1000],
    bonus: 100000,
    events: [
      { track: 'spa', laps: 5 },
      { track: 'silverstone', laps: 5 },
      { track: 'monza', laps: 6 },
      { track: 'neon', laps: 6 },
    ],
  },
];

export function getCar(id) { return CARS.find(c => c.id === id) || CARS[0]; }
export function getSeries(id) { return SERIES.find(s => s.id === id) || SERIES[0]; } // degrade like getCar/getTrack

/** XP needed to reach each level; beyond the table it grows by the last step.
 *  Moved here from worlddef.js (verbatim) so the menu graph can use it without
 *  pulling in the whole world definition. */
export function levelForXp(xp) {
  if (!Number.isFinite(xp) || xp <= 0) return { level: 1, into: 0, need: 1500 }; // Infinity would loop forever
  let lvl = 1, need = 1500;
  while (xp >= need) { xp -= need; lvl++; need = Math.round(need * 1.18); }
  return { level: lvl, into: xp, need };
}

/** Prize coins by finishing position in a world event. Moved here from
 *  worlddef.js (verbatim) for the same reason. */
export const EVENT_PRIZE = [6000, 4200, 3000, 2200, 1600, 1200, 900, 700, 500, 400, 300, 200];

/**
 * One-time milestone rewards (Gate 2). Each id pays once per profile
 * (profile.milestones is the claimed-id guard, like bonus boards).
 * metric keys are resolved by career.milestoneMetrics; discoveredPct is a
 * percentage of the world's markers and needs the live marker total.
 * Total pool: 22,750 coins over a full playthrough.
 */
export const MILESTONES = [
  { id: 'dist-25', label: '25 km driven', metric: 'distanceKm', at: 25, coins: 250 },
  { id: 'dist-100', label: '100 km driven', metric: 'distanceKm', at: 100, coins: 500 },
  { id: 'dist-250', label: '250 km driven', metric: 'distanceKm', at: 250, coins: 1000 },
  { id: 'dist-500', label: '500 km driven', metric: 'distanceKm', at: 500, coins: 2000 },
  { id: 'wins-1', label: 'First race win', metric: 'wins', at: 1, coins: 500 },
  { id: 'wins-5', label: '5 race wins', metric: 'wins', at: 5, coins: 750 },
  { id: 'wins-10', label: '10 race wins', metric: 'wins', at: 10, coins: 1500 },
  { id: 'wins-25', label: '25 race wins', metric: 'wins', at: 25, coins: 3000 },
  { id: 'escapes-1', label: 'First police escape', metric: 'escapes', at: 1, coins: 250 },
  { id: 'escapes-5', label: '5 police escapes', metric: 'escapes', at: 5, coins: 750 },
  { id: 'escapes-10', label: '10 police escapes', metric: 'escapes', at: 10, coins: 1500 },
  { id: 'boards-10', label: '10 bonus boards', metric: 'boards', at: 10, coins: 500 },
  { id: 'boards-20', label: '20 bonus boards', metric: 'boards', at: 20, coins: 1000 },
  { id: 'boards-40', label: 'All 40 bonus boards', metric: 'boards', at: 40, coins: 2500 },
  { id: 'treasures-5', label: 'All 5 hidden treasures', metric: 'treasures', at: 5, coins: 1000 },
  { id: 'discovered-50', label: 'Half the island discovered', metric: 'discoveredPct', at: 50, coins: 750 },
  { id: 'discovered-100', label: 'Whole island discovered', metric: 'discoveredPct', at: 100, coins: 2000 },
  { id: 'nearmiss-25', label: '25 near misses', metric: 'nearMisses', at: 25, coins: 250 },
  { id: 'nearmiss-100', label: '100 near misses', metric: 'nearMisses', at: 100, coins: 750 },
  { id: 'missions-5', label: '5 missions completed', metric: 'missions', at: 5, coins: 500 },
  { id: 'missions-20', label: '20 missions completed', metric: 'missions', at: 20, coins: 1500 },
];

/** Clean-lap reward: once per paid race (championship / island event). */
export const CLEAN_LAP_COINS = 150;
export const CLEAN_LAP_XP = 100;
