// Open-world model: terrain, the road network and the things placed on it.
// Exposes the same surface the race `Track` does (samples, nearestIndex,
// lateral, heightAtPos, slopeAtPos, _param, theme...) so the car physics and
// drift effects run unchanged on it. Rendering lives in horizon.js.
import * as THREE from 'three';
import { sampleSpline } from './track.js';
import { THEMES } from './tracks.js';
import {
  ROADS, REGIONS, EVENTS, TRAPS, DRIFTS, SPEEDZONES, BOARD_COUNT, WORLD_HALF, SEA_LEVEL, CITY, CITY_OUTSKIRTS, CITY_PLAZAS, cityNode, COAST, CHAMPIONSHIPS, GARAGES, PEAKS, ZONES, TUNNELS,
  RIVER, LAKES, PONDS, CANYON, SWAMP, DUNE_BUMPS, QUARRY, HILLS,
} from './worlddef.js';
import { getTrack } from './tracks.js';
import { getSeries } from './data.js';

const SPACING = 2;
const ALL_BODIES = [...LAKES, ...PONDS];   // hoisted: waterDepth is a per-frame query

// ------------------------------------------------------------------ Noise
// PERF: hash2 is a pure function of its integer lattice coords, called tens of
// thousands of times per World build (fbm -> vnoise -> 4x hash2) and again per
// frame by ground colours; memoize it. Two-level Map: no key collisions, and
// the lattice points are bounded by the world extent, so the cache converges.
const _hash2Cache = new Map();
let _hash2Entries = 0;
function hash2(ix, iz) {
  // cap rows AND total entries: one row (fixed ix, varying iz from off-world
  // queries) otherwise grows unbounded without ever triggering the row cap
  if (_hash2Cache.size > 20000 || _hash2Entries > 500000) { _hash2Cache.clear(); _hash2Entries = 0; }
  let row = _hash2Cache.get(ix);
  if (row) { const v = row.get(iz); if (v !== undefined) return v; }
  else { row = new Map(); _hash2Cache.set(ix, row); }
  let h = (Math.imul(ix, 374761393) + Math.imul(iz, 668265263)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  const v = (h >>> 0) / 4294967296;
  row.set(iz, v); _hash2Entries++;
  return v;
}
function vnoise(x, z) {
  const ix = Math.floor(x), iz = Math.floor(z);
  const fx = x - ix, fz = z - iz;
  const u = fx * fx * (3 - 2 * fx), v = fz * fz * (3 - 2 * fz);
  const a = hash2(ix, iz), b = hash2(ix + 1, iz), c = hash2(ix, iz + 1), d = hash2(ix + 1, iz + 1);
  return ((a + (b - a) * u) * (1 - v) + (c + (d - c) * u) * v) * 2 - 1;
}
/** Fractal noise in [-1, 1]-ish; `s` is the base wavelength in metres. */
export function fbm(x, z, s, oct = 3, seed = 0) {
  if (!(s > 0) || !(oct > 0)) return 0;
  let sum = 0, amp = 0.55, f = 1 / s, norm = 0;
  for (let i = 0; i < oct; i++) { sum += amp * vnoise(x * f + seed * 17.3, z * f - seed * 9.1); norm += amp; amp *= 0.5; f *= 2.05; }
  return sum / norm;
}
export function smoothstep(a, b, x) { if (b === a) return x < a ? 0 : 1; const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); }

/** Minimum distance from (x, z) to a polyline [[x, z], ...] (2D). */
export function distToPolyline(x, z, pts) {
  if (!pts || !pts.length) return Infinity;
  if (pts.length === 1) return Math.hypot(x - pts[0][0], z - pts[0][1]);
  let best = Infinity;
  for (let i = 0; i < pts.length - 1; i++) {
    const ax = pts[i][0], az = pts[i][1], bx = pts[i + 1][0], bz = pts[i + 1][1];
    const dx = bx - ax, dz = bz - az, L2 = dx * dx + dz * dz;
    let t = L2 > 0 ? ((x - ax) * dx + (z - az) * dz) / L2 : 0;
    t = Math.min(1, Math.max(0, t));
    const px = ax + dx * t - x, pz = az + dz * t - z;
    const d2 = px * px + pz * pz;
    if (d2 < best) best = d2;
  }
  return Math.sqrt(best);
}

/** Metres of pavement between a building footprint and the road edge. */
const ROAD_CLEAR = 4.5;

/** Distance from a point to a segment (xz plane). */
function pointSegDist(px, pz, ax, az, bx, bz) {
  const dx = bx - ax, dz = bz - az, L2 = dx * dx + dz * dz;
  let t = L2 ? ((px - ax) * dx + (pz - az) * dz) / L2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  return Math.hypot(px - (ax + t * dx), pz - (az + t * dz));
}

/** Do two segments (xz plane) cross? (Orientation test.) */
function segsCross(ax, az, bx, bz, cx, cz, dx, dz) {
  const d1 = (dx - cx) * (az - cz) - (dz - cz) * (ax - cx);
  const d2 = (dx - cx) * (bz - cz) - (dz - cz) * (bx - cx);
  const d3 = (bx - ax) * (cz - az) - (bz - az) * (cx - ax);
  const d4 = (bx - ax) * (dz - az) - (bz - az) * (dx - ax);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}

/** Distance between two segments (xz plane); 0 when they touch or cross. */
function segSegDist(ax, az, bx, bz, cx, cz, dx, dz) {
  if (segsCross(ax, az, bx, bz, cx, cz, dx, dz)) return 0;
  return Math.min(
    pointSegDist(ax, az, cx, cz, dx, dz), pointSegDist(bx, bz, cx, cz, dx, dz),
    pointSegDist(cx, cz, ax, az, bx, bz), pointSegDist(dx, dz, ax, az, bx, bz));
}

// ------------------------------------------------------------------ Coastline
/** Radius of the plain superellipse coast along direction (c, s) = (cos, sin). */
function coastBase(c, s) {
  const a = c >= 0 ? COAST.east : COAST.west, b = s >= 0 ? COAST.south : COAST.north, p = COAST.power;
  return 1 / Math.pow(Math.abs(c / a) ** p + Math.abs(s / b) ** p, 1 / p);
}
/** Outward push of the coast at angle th: wobble, headlands and bays. */
function coastWobble(th) {
  // noise sampled round a circle so it wraps seamlessly
  const f = fbm(Math.cos(th) * 900, Math.sin(th) * 900, 300, 3, 31);
  let d = Math.max(0, 95 + 125 * f);
  for (const ft of COAST.features) {
    let da = th - ft.a;
    while (da > Math.PI) da -= Math.PI * 2;
    while (da < -Math.PI) da += Math.PI * 2;
    d += ft.d * Math.exp(-((da / ft.w) ** 2));
  }
  return d;
}
/** Signed distance to the coast in metres (roughly): positive on land, negative at sea. */
export function coastDist(x, z) {
  const r = Math.hypot(x, z);
  if (r < 1) return 2600;
  const c = x / r, s = z / r;
  const R = coastBase(c, s);
  const inland = R - r;
  if (inland > 1900) return inland;       // well inland: skip the noise
  // Fade the wobble out between 900 and 1900 m inland instead of dropping it
  // in one step at 900 (that was a jump of up to ~430 m in the returned
  // distance, visible as a ring in anything shading by raw coastDist). The
  // fade is wide enough that its slope never beats the inland term
  // (smoothstep' peaks at 1.5/1000, so wobble up to ~660 m stays monotonic;
  // the old 900-1400 fade went non-monotonic where wobble exceeded ~333 m).
  // Placement thresholds are all < 900 m inland and baseHeight's sea factor
  // is already 0 there, so only far-inland raw values change.
  const wob = coastWobble(Math.atan2(z, x));
  return inland + (inland > 900 ? wob * (1 - smoothstep(900, 1900, inland)) : wob);
}
/** True if (x, z) is in a lake, a pond or the river; margin widens the water. */
export function inWater(x, z, margin = 0) {
  for (const L of LAKES) if (Math.hypot(x - L.x, z - L.z) < L.r + margin) return true;
  for (const L of PONDS) if (Math.hypot(x - L.x, z - L.z) < L.r + margin) return true;
  const pts = RIVER.points, half = RIVER.width / 2 + margin;
  for (let i = 0; i < pts.length - 1; i++) {
    const [ax, az] = pts[i], [bx, bz] = pts[i + 1];
    const dx = bx - ax, dz = bz - az, l2 = dx * dx + dz * dz;
    let t = l2 ? ((x - ax) * dx + (z - az) * dz) / l2 : 0;
    t = Math.max(0, Math.min(1, t));
    if (Math.hypot(x - (ax + dx * t), z - (az + dz * t)) < half) return true;
  }
  return false;
}
/** Approximate water depth (m) at (x, z): 0 on dry land, ~1-3 in the river
 * channel, up to the lake/pond bowl depth at the centre. Used for water
 * drag on the car; not a rendering height. */
// Rendered depth of each lake/pond, computed the way feat-water places its
// disc: 2 m over the carved floor, capped at the spill level (lowest rim
// point - 0.3). Forest/North ponds only hold ~0.4/~0.15 m, so capping drag
// at a flat 2 m charged for water that is not there. Cached after first use;
// baseHeight/regionWeights use no instance state, so a bare probe object works.
let _visualDepths = null, _waterProbe = null;
function visualDepths() {
  if (_visualDepths) return _visualDepths;
  const probe = _waterProbe = { _regionWeightsInto: World.prototype._regionWeightsInto, baseHeight: World.prototype.baseHeight };
  _visualDepths = ALL_BODIES.map((L) => {
    const floorY = probe.baseHeight(L.x, L.z);
    let rimMin = Infinity;
    for (let a = 0; a < 8; a++) {
      const th = a * Math.PI / 4;
      rimMin = Math.min(rimMin, probe.baseHeight(L.x + Math.cos(th) * L.r, L.z + Math.sin(th) * L.r));
    }
    const waterY = Math.min(floorY + 2, rimMin - 0.3);
    return { vis: Math.max(0, waterY - floorY), waterY };
  });
  return _visualDepths;
}
export function waterDepth(x, z) {
  let depth = 0;
  const vis = visualDepths();
  for (let i = 0; i < ALL_BODIES.length; i++) {
    const L = ALL_BODIES[i];
    const d = Math.hypot(x - L.x, z - L.z), discR = L.r * 0.9;   // feat-water disc radius cap
    if (d >= discR) continue;
    // Depth from actual submergence, not a radial cone: the shoreline discs
    // end where the ground rises to water level, well inside 0.9r on the
    // uphill side, and the cone charged up to ~1.3 m of drag on that dry
    // bank. The cone factor stays as the disc-edge taper (continuous where
    // the shore runs past the cap); on dry ground submergence is 0.
    const submerged = Math.max(0, vis[i].waterY - _waterProbe.baseHeight(x, z));
    depth = Math.max(depth, Math.min(L.depth, vis[i].vis, submerged) * (1 - d / discR));
  }
  // River: charge only inside the rendered ribbon (half-width 7 m in
  // feat-water), not out to the 9 m channel half-width on the dry bank.
  const rd = distToPolyline(x, z, RIVER.points), rw = 7;
  if (rd < rw) depth = Math.max(depth, Math.min(RIVER.depth, 1.2) * (1 - rd / rw));
  return depth;
}
/** A point `offset` metres seaward of the coast at angle th. */
export function coastPointAt(th, offset = 0) {
  const c = Math.cos(th), s = Math.sin(th);
  const r = coastBase(c, s) + coastWobble(th) + offset;
  return [c * r, s * r];
}
/** The coastline as a closed list of [x, z] points. */
export function coastline(n = 1440) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const th = -Math.PI + (i / n) * Math.PI * 2;
    const c = Math.cos(th), s = Math.sin(th);
    const r = coastBase(c, s) + coastWobble(th);
    out.push([c * r, s * r]);
  }
  return out;
}

export function mulberry32(a) {
  return function () {
    a |= 0; a = a + 0x6D2B79F5 | 0;
    let t = Math.imul(a ^ a >>> 15, 1 | a);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}

/**
 * Wide arcade roads: country roads become four lanes, lanes and city streets get room
 * for two proper lanes, dirt trails a little more; the highways are already wide.
 */
const ROAD_WIDEN = { highway: 1, road: 1.3, lane: 1.3, street: 1.15, dirt: 1.15 };
function widened(def) { return { ...def, width: +(def.width * (ROAD_WIDEN[def.kind] ?? 1)).toFixed(2) }; }

export class World {
  constructor() {
    // A daytime theme for the shared systems (fx, lights). Ground colours per region are in horizon.js.
    this.theme = { ...THEMES.grass, name: 'horizon' };
    this.open = false;
    this.spacing = SPACING;
    this.half = WORLD_HALF;
    this._buildRoads();
    // sample indices inside a tunnel (for the terrainHeight exemption below)
    this.tunnelSamples = new Set();
    for (const t of TUNNELS) {
      const road = this.roads.find(r => r.id === t.road);
      if (!road) continue;
      // prefer the `at` points (they follow the road if its shape changes);
      // k0/k1 are the fallback for older data
      const want0 = t.at0 ? this.indexNear(t.road, t.at0[0], t.at0[1]) - road.i0 : t.k0;
      const want1 = t.at1 ? this.indexNear(t.road, t.at1[0], t.at1[1]) - road.i0 : t.k1;
      const k0 = Math.max(0, Math.min(want0, want1)), k1 = Math.min(road.n - 1, Math.max(want0, want1));
      if (k0 !== Math.min(want0, want1) || k1 !== Math.max(want0, want1)) console.warn(`[world] tunnel ${t.name} range ${want0}-${want1} outside ${t.road} (n=${road.n}); clamped`);
      for (let k = k0; k <= k1; k++) this.tunnelSamples.add(road.i0 + k);
    }
    this._buildGrid();
    this._reconcileJunctions();
    this._finishSamples();
    this._buildGraph();
    this._buildCity();
    this._placeItems();
    this._placeProps();
  }

  // ------------------------------------------------------------ Regions & terrain
  /** Blend weights of each region at a point; they sum to 1. Fresh object per
   * call (callers may hold it); hot internal paths use _regionWeightsInto. */
  regionWeights(x, z) { return this._regionWeightsInto(x, z, {}); }
  _regionWeightsInto(x, z, w) {
    let sum = 0;
    for (const r of REGIONS) {
      if (!r.r) continue;
      // the city's edge wanders a little so it isn't a perfect circle
      const d = Math.hypot(x - r.cx, z - r.cz) * (r.id === 'city' ? 1 + 0.12 * fbm(x, z, 260, 2, 12) : 1);
      w[r.id] = 1 - smoothstep(r.r, r.r + r.soft, d);
      sum += w[r.id];
    }
    w.coast = smoothstep(1350, 2150, z) * (1 - w.city);
    sum += w.coast;
    if (sum > 1) { for (const k in w) w[k] /= sum; sum = 1; }
    w.grass = 1 - sum;
    return w;
  }

  /** Dominant region at a point. */
  regionAt(x, z) {
    const w = this._regionWeightsInto(x, z, this._rwScratch || (this._rwScratch = {}));
    let best = 'grass', bw = -1;
    for (const k in w) if (w[k] > bw) { bw = w[k]; best = k; }
    return REGIONS.find(r => r.id === best);
  }

  /**
   * The zone a point is in (master layout), first match in ZONES order wins.
   * The highway network is not geographic: a point on a highway-kind road is
   * in it. Returns null outside every zone, and the HUD falls back to regionAt.
   */
  zoneAt(x, z) {
    const near = this.nearestGlobal(x, z, 2, this._nearScratch || (this._nearScratch = { idx: -1, dist: Infinity }));
    if (near.idx >= 0) {
      const s = this.samples[near.idx];
      if (this.roads[s.road].kind === 'highway' && near.dist < s.hw + 3 && Math.abs((x - s.p.x) * s.n.x + (z - s.p.z) * s.n.z) < s.hw + 3) return { id: 'highway', name: 'Highway Network' };
    }
    for (const zn of ZONES) {
      if (Math.hypot(x - zn.cx, z - zn.cz) < zn.r) return zn;
    }
    return null;
  }

  /** Natural ground height before roads are cut in. */
  baseHeight(x, z) {
    const w = this._regionWeightsInto(x, z, this._rwScratch || (this._rwScratch = {}));
    let h = 0;
    if (w.grass > 0.001) h += w.grass * (11 * fbm(x, z, 720, 3, 1) + 3 * fbm(x, z, 150, 2, 2));
    if (w.forest > 0.001) h += w.forest * (14 + 34 * fbm(x, z, 640, 3, 3) + 6 * fbm(x, z, 140, 2, 4));
    if (w.desert > 0.001) {
      const m = fbm(x, z, 520, 3, 5);
      h += w.desert * (6 + 8 * fbm(x, z, 320, 2, 6) + 42 * smoothstep(0.12, 0.42, m));
    }
    if (w.alpine > 0.001) h += w.alpine * (60 + 150 * (fbm(x, z, 950, 3, 7) + 0.55) + 35 * fbm(x, z, 260, 2, 8));
    if (w.city > 0.001) h += w.city * (2 + 1.5 * fbm(x, z, 300, 2, 9));
    if (w.coast > 0.001) h += w.coast * (3 + 5 * fbm(x, z, 500, 3, 10));
    // mountain peaks: Gaussian bumps, rock with snow caps above the snowline
    for (const p of PEAKS) {
      const dx = x - p.x, dz = z - p.z;
      h += p.amp * Math.exp(-(dx * dx + dz * dz) / (2 * p.sigma * p.sigma));
    }
    // rolling hills between the flat land and the mountains
    for (const p of HILLS) {
      const dx = x - p.x, dz = z - p.z;
      h += p.amp * Math.exp(-(dx * dx + dz * dz) / (2 * p.sigma * p.sigma));
    }
    // dune field: rolling sand bumps in the desert
    for (const p of DUNE_BUMPS) {
      const dx = x - p.x, dz = z - p.z;
      h += p.amp * Math.exp(-(dx * dx + dz * dz) / (2 * p.sigma * p.sigma));
    }
    // river channel: a smooth U along the river polyline
    const rd = distToPolyline(x, z, RIVER.points), rw = RIVER.width / 2;
    if (rd < rw + 20) h -= RIVER.depth * (1 - smoothstep(rw - 3, rw + 20, rd));
    // canyon: a deep linear cut
    const cd = distToPolyline(x, z, CANYON.points), cw = CANYON.width / 2;
    if (cd < cw + 25) h -= CANYON.depth * (1 - smoothstep(cw - 5, cw + 25, cd));
    // lakes and ponds: smooth bowls so the water sits below the rim
    for (const L of LAKES) {
      const dx = x - L.x, dz = z - L.z, d = Math.sqrt(dx * dx + dz * dz);
      if (d < L.r) h -= L.depth * (1 - smoothstep(L.r * 0.65, L.r, d));
    }
    for (const L of PONDS) {
      const dx = x - L.x, dz = z - L.z, d = Math.sqrt(dx * dx + dz * dz);
      if (d < L.r) h -= L.depth * (1 - smoothstep(L.r * 0.65, L.r, d));
    }
    // quarry: a terraced pit (stepped bowl, 6 terraces)
    {
      const dx = x - QUARRY.x, dz = z - QUARRY.z, d = Math.sqrt(dx * dx + dz * dz);
      if (d < QUARRY.r) h -= QUARRY.depth * (Math.floor((1 - d / QUARRY.r) * 6) / 6) * (1 - smoothstep(QUARRY.r * 0.85, QUARRY.r, d));
    }
    // swamp: a shallow marshy depression
    {
      const dx = x - SWAMP.x, dz = z - SWAMP.z, d = Math.sqrt(dx * dx + dz * dz);
      if (d < SWAMP.r) h -= 2 * (1 - smoothstep(SWAMP.r * 0.6, SWAMP.r, d));
    }
    // the shore: drop into the sea all round the island
    const sea = 1 - smoothstep(-140, 220, coastDist(x, z));
    h = h * (1 - sea) + (SEA_LEVEL - 7) * sea;
    return h;
  }

  /**
   * Final terrain height: hugs the roads nearby (flat shoulder, then a blend
   * back to the natural ground), natural elsewhere.
   */
  /** Road-hug height for one candidate sample: flat shoulder, then blend to base. */
  _hugHeight(idx, dist, x, z, base, ryIn) {
    const s = this.samples[idx];
    // flat out to 8 m past the edge: the terrain mesh is a 10 m grid, so a hillside
    // vertex any closer would slope up through the asphalt between grid points.
    // Inside a tunnel the mountain hugs the tube instead: the flat shoulder is
    // only 1 m past the edge and the ground blends back to the ridge over 20 m,
    // so the tube reads as bored through the ridge, not a pipe on flat ground.
    const inTunnel = this.tunnelSamples && this.tunnelSamples.has(idx);
    const edge = inTunnel ? s.hw + 1 : s.hw + 8;
    const blend = inTunnel ? 20 : 45;
    const ry = ryIn !== undefined ? ryIn
      : s.yl === undefined ? s.p.y : this.surfaceAt(s, (x - s.p.x) * s.n.x + (z - s.p.z) * s.n.z);
    if (dist <= edge) return ry - 0.12;
    const k = smoothstep(edge, edge + blend, dist);
    return (ry - 0.12) * (1 - k) + base * k;
  }

  /** Nearest sample per (road, class) within hug range, class 0 = plain,
   * 1 = tunnel, 2 = bridge/flyover span. Every road in range is a blend
   * candidate, not just the nearest two: keeping only the top two other
   * roads swapped the second road's hug height in at full weight when a
   * third road evicted it at equal distance, and keying the span
   * exemption on the single nearest sample cliffed where that identity
   * switched between a bridge deck and its own approach. Keeping the
   * nearest plain AND span sample of the same road lets the approach
   * embankment persist beside the deck while the deck itself stays open
   * underneath. Scratch array, reused; count in this._candCount. */
  _roadCandidates(x, z) {
    const cx = Math.floor(x / this.cell), cz = Math.floor(z / this.cell);
    const out = this._candScratch || (this._candScratch = []);
    // (road, class) -> entry index via generation-stamped arrays
    const idxArr = this._candIdx || (this._candIdx = new Int16Array(this.roads.length * 3));
    const stamp = this._candStamp || (this._candStamp = new Int32Array(this.roads.length * 3));
    const gen = this._candGen = (this._candGen || 0) + 1;
    let n = 0;
    const maxD2 = 63 * 63;   // widest hw (10) + 53 m hug range
    for (let dx = -2; dx <= 2; dx++) for (let dz = -2; dz <= 2; dz++) {
      // skip cells entirely beyond hug range (the corners, usually)
      const cellX = (cx + dx) * this.cell, cellZ = (cz + dz) * this.cell;
      const gx = Math.max(cellX - x, 0, x - cellX - this.cell);
      const gz = Math.max(cellZ - z, 0, z - cellZ - this.cell);
      if (gx * gx + gz * gz > maxD2) continue;
      const list = this.grid.get(this._cellKey(cx + dx, cz + dz));
      if (!list) continue;
      for (const i of list) {
        const sm = this.samples[i];
        const ddx = sm.p.x - x, ddz = sm.p.z - z, d2 = ddx * ddx + ddz * ddz;
        if (d2 > maxD2) continue;
        if (sm._cls === undefined && this.spanSamples && this.tunnelSamples) {
          sm._cls = this.spanSamples.has(i) ? 2 : this.tunnelSamples.has(i) ? 1 : 0;
        }
        const cls = sm._cls || 0;
        const key = sm.road * 3 + cls;
        if (stamp[key] === gen) {
          const e = out[idxArr[key]];
          if (d2 < e.d2) { e.idx = i; e.d2 = d2; }
        } else {
          const e = out[n] || (out[n] = {});
          e.key = key; e.road = sm.road; e.cls = cls; e.idx = i; e.d2 = d2;
          stamp[key] = gen; idxArr[key] = n;
          n++;
        }
      }
    }
    this._candCount = n;
    return out;
  }

  terrainHeight(x, z) {
    const base = this.baseHeight(x, z);
    const near = this.nearestGlobal(x, z, 2, this._nearScratch || (this._nearScratch = { idx: -1, dist: Infinity }));
    if (near.idx < 0) return this._onPads(x, z, base);
    const s = this.samples[near.idx];
    // Blend the hug heights of EVERY road in range by inverse fourth power
    // of distance, with each weight faded out over hw+43..hw+53 (where its
    // hug height has already blended back to base). No on/off gate: the old
    // blend switched on in one step at hw+4 and off at hw+53 (epsilon jumps
    // up to 5.5 m / 8.2 m), and inside hw+4 of both roads the equidistant
    // cliff it was built to remove still stood (11.9 m per 0.5 m at the
    // interchange). A base anchor comparable to a candidate weight at fade
    // range keeps the blend defined where every candidate weight is zero
    // (under an open deck); every weight fade below ALSO mixes that
    // candidate's hug height toward base by the same factor, because a
    // weight fading to zero against a tiny anchor otherwise holds the
    // full hug height until the last centimetre of the fade, then drops.
    let h = base, cap = Infinity, minVerge = near.dist - s.hw;
    if (near.dist <= 70) {
      const cands = this._roadCandidates(x, z), n = this._candCount;
      let wSum = 1 / (60 ** 4 + 16), hSum = base * wSum;
      for (let j = 0; j < n; j++) {
        const c = cands[j], sc = this.samples[c.idx];
        c.lat = (x - sc.p.x) * sc.n.x + (z - sc.p.z) * sc.n.z;
        c.along = (x - sc.p.x) * sc.t.x + (z - sc.p.z) * sc.t.z;
        // Interpolate the surface height along the road toward the
        // neighbouring sample, and measure distance to the centreline
        // segment, not the sample point: a single sample's ry quantizes
        // the hug height, stepping by the sample-to-sample grade (up to
        // ~0.5 m on the ramps) where the nearest identity switches.
        const f = Math.max(-1, Math.min(1, c.along / SPACING));
        const nb = this.samples[this.roadWrap(this.roads[c.road], c.idx + (f >= 0 ? 1 : -1), true)];
        const af = Math.abs(f);
        const yl = (sc.yl === undefined ? sc.p.y : sc.yl) * (1 - af) + (nb.yl === undefined ? nb.p.y : nb.yl) * af;
        const yr = (sc.yr === undefined ? sc.p.y : sc.yr) * (1 - af) + (nb.yr === undefined ? nb.p.y : nb.yr) * af;
        const t = Math.max(-1, Math.min(1, c.lat / sc.hw));
        c.ry = yr + (yl - yr) * (t + 1) / 2;
        const alongExcess = Math.max(0, Math.abs(c.along) - SPACING / 2);
        c.dist = Math.sqrt(c.lat * c.lat + alongExcess * alongExcess);
        c.hug = this._hugHeight(c.idx, c.dist, x, z, base, c.ry);
        const fade = 1 - smoothstep(sc.hw + 43, sc.hw + 53, c.dist);
        c.hug = base + (c.hug - base) * fade;
        c.w = fade / (c.dist ** 4 + 16);
        // On a bridge/flyover deck the ground below stays open (the river,
        // the canyon, or the road underneath) instead of being flattened up
        // to the deck -- but only when the natural ground really is below
        // the deck. The Velocity Highway flyover crosses in a cutting
        // (natural ground 1.8-7.6 m ABOVE its deck): leaving that ground
        // open buried the carriageway under terrain triangles while the car
        // drove the deck height through the hill, so there the deck hugs
        // like a normal road. Fade the deck's weight out as the ground
        // drops below it (over 2 m, where hug and base still agree), so
        // the exemption itself never switches in one step.
        c.kSpan = c.cls === 2 ? 1 - smoothstep(0, 2, (c.ry - 0.12) - base) : 1;
        if (c.cls === 2) { c.w *= c.kSpan; c.hug = base + (c.hug - base) * c.kSpan; }
        // Terrain must never rise over any carriageway in range, not just
        // the nearest one (the flyover hug buried the ring verge under it
        // by ~10.8 m): cap at ry-0.12 inside the verge, relaxing on a
        // slope that steepens with distance so the cap is inert beyond
        // ~15 m past the edge and never switches off in a step.
        const d1 = Math.max(0, c.dist - (sc.hw + 4));
        cap = Math.min(cap, c.ry - 0.12 + d1 + d1 * d1 / 8);
        minVerge = Math.min(minVerge, c.dist - sc.hw);
      }
      for (let j = 0; j < n; j++) {
        const c = cands[j];
        if (c.cls !== 0) continue;
        // Under an open deck the same road's approach embankment must not
        // fill the span: fade the plain candidate out where the point is
        // under the deck footprint (small lateral AND along-road offset
        // from the nearest deck sample). Beside the approach the lateral
        // term keeps the embankment; on the approach the along term does.
        let under = 0;
        // Fade width scales with the embankment height: a fixed 8 m fade
        // beside the mesa viaduct (approach hug ~142 m over the canyon
        // floor) made a ~20:1 terrain wall. Wider fades there spread the
        // abutment slope; small bridges keep the tight fade.
        const underW = Math.max(8, Math.min(40, (c.hug - base) / 4));
        for (let m = 0; m < n; m++) {
          const sp = cands[m];
          if (sp.cls !== 2 || sp.road !== c.road) continue;
          under = Math.max(under, (1 - sp.kSpan)
            * (1 - smoothstep(this.samples[sp.idx].hw + 2, this.samples[sp.idx].hw + 2 + underW, Math.abs(sp.lat)))
            * (1 - smoothstep(2, 2 + Math.max(10, underW), Math.abs(sp.along))));
        }
        if (under > 0) { c.w *= 1 - under; c.hug = base + (c.hug - base) * (1 - under); }
      }
      for (let j = 0; j < n; j++) { const c = cands[j]; hSum += c.hug * c.w; wSum += c.w; }
      h = hSum / wSum;
    }
    const hug = h;
    h = this._onPads(x, z, h);
    if (h !== hug) {
      // A levelled pad must meet a nearby road on a slope, not a sheer wall
      // at the verge: the airbase pad (y~48) stands ~39 m over Canyon Loop
      // where the loop clips its west edge, and the old hw+4 clamp made a
      // 39 m terrain step 4 m from the road edge. Cap the pad's deviation
      // from the road-hug height to a 1:2 slope away from the verge; far
      // from any road the pad is untouched (runways stay flat).
      // 1:1 slope: full pad deviation is reached within ~40 m of the verge,
      // inside the range where nearestGlobal's distance is exact (its ring
      // search truncates beyond ~80 m, and a shallower cap jumped there)
      // min verge distance over all candidates, not the nearest sample's:
      // keying on the nearest jumped where its identity (and hw) switched
      const maxDev = Math.max(0, minVerge - 4) * 1.0;
      h = Math.min(hug + maxDev, Math.max(hug - maxDev, h));
    }
    // a levelled pad beside a road must never lift the ground over the road or its verge
    if (h > cap) h = cap;
    return h;
  }

  /** Level ground under buildings with a forecourt (Festival HQ): flat inside, blended out over 30 m. */
  _onPads(x, z, h) {
    for (const p of this.pads || []) {
      if (p.x0 !== undefined) {
        // rectangular pad (the two runways): flat inside, blended out over 50 m
        const dx = Math.max(p.x0 - x, 0, x - p.x1), dz = Math.max(p.z0 - z, 0, z - p.z1);
        const d = Math.hypot(dx, dz);
        if (d === 0) return p.y - 0.02;
        if (d < 50) { const k = smoothstep(0, 50, d); h = (p.y - 0.02) * (1 - k) + h * k; }
        continue;
      }
      const d = Math.hypot(x - p.x, z - p.z);
      if (d < p.r) return p.y - 0.02;
      if (d < p.r + 30) { const k = smoothstep(p.r, p.r + 30, d); h = (p.y - 0.02) * (1 - k) + h * k; }
    }
    return h;
  }

  // ------------------------------------------------------------ Roads
  /**
   * Open roads that end near another road are extended to meet it exactly, so
   * every T-junction lands on the other road's centreline instead of stopping
   * short of it or overshooting.
   */
  _snapEndpoints() {
    const sampled = ROADS.map(def => ({ def: widened(def), pts: sampleSpline(def.points, SPACING * 2, !def.closed, def.straight) }));
    const SNAP = 230, EDGE = WORLD_HALF - 120;
    const RANK = { highway: 4, road: 3, street: 2, lane: 1, dirt: 0 };
    return sampled.map(({ def, pts }, ri) => {
      if (def.closed) return def;
      const points = def.points.map(p => [p[0], p[1]]);
      for (const end of [0, points.length - 1]) {
        const ex = points[end][0], ez = points[end][1];
        // roads running off the edge of the map are exits, not junctions
        if (Math.abs(ex) > EDGE || Math.abs(ez) > EDGE) continue;
        // an end joined to another road's end stays where it is
        if (def.freeEnds && def.freeEnds.includes(end === 0 ? 'start' : 'end')) continue;
        // Prefer a road of equal or higher standing (so a highway never bends to meet a lane);
        // if there is none in reach, any road will do (a city street ending on a country lane).
        // Only onto its interior, never onto its own ends.
        let best = null;
        for (const anyRank of [false, true]) {
          let bd = SNAP * SNAP;
          sampled.forEach((o, oi) => {
            if (oi === ri) return;
            if (!anyRank && RANK[o.def.kind] < RANK[def.kind]) return;
            const margin = o.def.closed ? 0 : 6;
            for (let k = margin; k < o.pts.length - margin; k++) {
              const d = (o.pts[k][0] - ex) ** 2 + (o.pts[k][1] - ez) ** 2;
              if (d < bd) { bd = d; best = { pts: o.pts, k, def: o.def }; }
            }
          });
          if (best) break;
        }
        if (!best) continue;
        // continue a little past the centreline so the end edge hides under the other road
        const k = best.k, o = best.pts;
        const a = o[Math.max(0, k - 1)], b = o[Math.min(o.length - 1, k + 1)];
        let tx = b[0] - a[0], tz = b[1] - a[1];
        const l = Math.hypot(tx, tz) || 1; tx /= l; tz /= l;
        const nx = tz, nz = -tx;
        const inner = points[end === 0 ? 1 : end - 1];
        const side = Math.sign((o[k][0] - inner[0]) * nx + (o[k][1] - inner[1]) * nz) || 1;
        const over = best.def.width * 0.15;
        points[end] = [o[k][0] + nx * side * over, o[k][1] + nz * side * over];
      }
      return { ...def, points };
    });
  }

  _buildRoads() {
    this.roads = [];
    this.samples = [];
    this.spans = [];            // bridge/flyover spans: {road, k0, k1, deckY, kind}
    this.spanSamples = new Set();   // global sample indices on a bridge/flyover deck
    this.spanPins = new Set();      // 2 approach samples each side of a deck: pinned like the deck
                                    // (junction blends reaching them left a ~0.49 m step at the
                                    // flyover threshold), but terrain still hugs them normally
    for (const def of this._snapEndpoints()) {
      const closed = !!def.closed;
      const pts = sampleSpline(def.points, SPACING, !closed, def.straight);
      const N = pts.length;
      const i0 = this.samples.length;
      const road = { def, id: def.id, name: def.name, kind: def.kind, width: def.width, closed, i0, i1: i0 + N - 1, n: N, length: (closed ? N : N - 1) * SPACING, yOff: 0.10 + this.roads.length * 0.0025 };
      this.roads.push(road);
      const W = (i) => closed ? ((i % N) + N) % N : Math.max(0, Math.min(N - 1, i));
      // Height: natural ground smoothed along the road, with the grade limited.
      const h = new Float32Array(N);
      for (let i = 0; i < N; i++) h[i] = this.baseHeight(pts[i][0], pts[i][1]);
      smoothProfile(h, W, closed, 18); clampGrade(h, W, closed, SPACING * 0.10); smoothProfile(h, W, closed, 12); smoothProfile(h, W, closed, 6);
      this._applySpans(def, pts, h, W, i0);
      const hw = def.width / 2;
      for (let i = 0; i < N; i++) {
        const prev = pts[W(i - 1)], next = pts[W(i + 1)];
        let tx = next[0] - prev[0], tz = next[1] - prev[1];
        const l = Math.hypot(tx, tz) || 1; tx /= l; tz /= l;
        this.samples.push({
          p: new THREE.Vector3(pts[i][0], h[i], pts[i][1]),
          t: new THREE.Vector3(tx, 0, tz),
          n: new THREE.Vector3(tz, 0, -tx),
          heading: Math.atan2(tx, tz),
          curv: 0, slope: 0,
          hw, wall: Infinity,          // no barriers in the open world
          road: this.roads.length - 1,
          li: i,                        // index within the road
        });
      }
    }
  }

  /**
   * Bridge and flyover spans for one road: stretches where the profile is held
   * level at a deck height (so the road crosses a river or another road on a
   * deck instead of dipping into it), with a smooth ramp on each side whose
   * length keeps the grade under 8%. The deck samples go in spanSamples so
   * terrainHeight leaves the ground open underneath and _reconcileJunctions
   * does not pull the deck down to the road below. The canyon crossing is a
   * viaduct: the mesa road already rides 100 m+ above the canyon floor on its
   * grade-clamped profile, so its span only opens the ground underneath (no
   * profile change). Called from _buildRoads after the profile is smoothed.
   */
  _applySpans(def, pts, h, W, i0) {
    const N = pts.length;
    const ranges = [];
    const scan = (poly, thresh, kind) => {
      let k0 = -1;
      for (let i = 0; i < N; i++) {
        const d = distToPolyline(pts[i][0], pts[i][1], poly);
        if (d < thresh && k0 < 0) k0 = i;
        else if (d >= thresh && k0 >= 0) { ranges.push({ k0, k1: i - 1, kind }); k0 = -1; }
      }
      if (k0 >= 0) ranges.push({ k0, k1: N - 1, kind });
    };
    scan(RIVER.points, RIVER.width / 2 + 8, 'bridge');
    scan(CANYON.points, CANYON.width / 2 + 10, 'viaduct');
    if (def.id === 'velocityhwy') {
      // the real highway x ring crossing (the splines bow off the straight
      // line between the control points, so find the closest sample pair)
      const ring = this.roads.find(r => r.id === 'ring');
      if (ring) {
        let best = Infinity, bi = -1, bj = -1;
        for (let i = 0; i < N; i++) {
          const a = pts[i];
          if (Math.abs(a[0] - 1798) > 200 || Math.abs(a[1] - 302) > 200) continue;
          for (let j = ring.i0; j <= ring.i1; j++) {
            const b = this.samples[j];
            if (Math.abs(b.p.x - 1798) > 200 || Math.abs(b.p.z - 302) > 200) continue;
            const d = (a[0] - b.p.x) ** 2 + (a[1] - b.p.z) ** 2;
            if (d < best) { best = d; bi = i; bj = j; }
          }
        }
        if (bi >= 0) {
          const cx = pts[bi][0], cz = pts[bi][1];
          let k0 = -1;
          for (let i = 0; i < N; i++) {
            const d = Math.hypot(pts[i][0] - cx, pts[i][1] - cz);
            if (d < 40 && k0 < 0) k0 = i;
            else if (d >= 40 && k0 >= 0) { ranges.push({ k0, k1: i - 1, kind: 'flyover', ringY: this.samples[bj].p.y }); k0 = -1; }
          }
          if (k0 >= 0) ranges.push({ k0, k1: N - 1, kind: 'flyover', ringY: this.samples[bj].p.y });
        }
      }
    }
    if (!ranges.length) return;
    for (const sp of ranges) {
      const { k0, k1 } = sp;
      if (sp.kind === 'viaduct') {
        // no profile change: the road already rides high above the canyon
        this.spans.push({ road: def.id, k0, k1, deckY: +h[W(Math.round((k0 + k1) / 2))].toFixed(2), kind: 'viaduct' });
        for (let i = k0; i <= k1; i++) this.spanSamples.add(i0 + W(i));
        continue;
      }
      const closedRoad = !!def.closed;
      // deck at the bank height (terrain beside the channel, or the road below
      // plus 8 m for the flyover), never below the road's own profile
      const bankY = Math.max(
        this.baseHeight(pts[W(k0 - 4)][0], pts[W(k0 - 4)][1]),
        this.baseHeight(pts[W(k1 + 4)][0], pts[W(k1 + 4)][1]),
        h[W(k0 - 4)], h[W(k1 + 4)]);
      let profileMax = -Infinity;
      for (let i = k0; i <= k1; i++) profileMax = Math.max(profileMax, h[W(i)]);
      const deckY = Math.max(sp.kind === 'flyover' && sp.ringY !== undefined ? sp.ringY + 8 : bankY + 1.5, profileMax);
      const rise = Math.max(Math.abs(deckY - h[W(k0 - 1)]), Math.abs(deckY - h[W(k1 + 1)]));
      // smoothstep peak grade is 0.75 * rise / RAMP (RAMP in 2 m samples):
      // rise / 0.107 keeps that peak at the documented 8%
      const RAMP = Math.max(50, Math.ceil(rise / 0.107));
      // Clamp the loop to the road: where a deck sits near an open road end
      // (villagemain: 16 samples past the deck, RAMP >= 50) the clamped W()
      // used to rewrite the end sample repeatedly, compounding the blend
      // and leaving a 0.51 m step at the deck threshold. Keep the original
      // RAMP t curve (renormalising t over the 16 available samples was
      // measured worse: it concentrated the rise into a 1.08 m/sample step
      // just past the deck); the junction levelling pins the road end.
      const lo = closedRoad ? k0 - RAMP : Math.max(0, k0 - RAMP);
      const hi = closedRoad ? k1 + RAMP : Math.min(N - 1, k1 + RAMP);
      for (let i = lo; i <= hi; i++) {
        const ii = W(i);
        if (i < k0) { const t = smoothstep(0, 1, (i - (k0 - RAMP)) / RAMP); h[ii] = h[ii] * (1 - t) + deckY * t; }
        else if (i > k1) { const t = smoothstep(0, 1, ((k1 + RAMP) - i) / RAMP); h[ii] = h[ii] * (1 - t) + deckY * t; }
        else h[ii] = deckY;
      }
      this.spans.push({ road: def.id, k0, k1, deckY: +deckY.toFixed(2), kind: sp.kind });
      for (let i = k0; i <= k1; i++) this.spanSamples.add(i0 + W(i));
      for (const i of [k0 - 2, k0 - 1, k1 + 1, k1 + 2]) {
        if (closedRoad || (i >= 0 && i < N)) this.spanPins.add(i0 + W(i));
      }
    }
  }

  // PERF: numeric cell keys (string keys cost a template + hash per lookup, and
  // nearestGlobal is called tens of thousands of times per build). Cell coords
  // are in [-70, 70], so (cx+128)*256+(cz+128) is collision-free.
  _cellKey(cx, cz) {
    // far off-world queries must not alias onto real cells: outside the
    // encodable range return null (Map.get(null) simply misses)
    if (cx < -128 || cx > 127 || cz < -128 || cz > 127) return null;
    return (cx + 128) * 256 + (cz + 128);
  }

  _buildGrid() {
    this.cell = 40;
    this.grid = new Map();
    this.cellRoads = new Map();   // cell key -> Set of road indices passing through it
    this.samples.forEach((s, i) => {
      const cx = Math.floor(s.p.x / this.cell), cz = Math.floor(s.p.z / this.cell);
      const key = this._cellKey(cx, cz);
      let list = this.grid.get(key);
      if (!list) { list = []; this.grid.set(key, list); }
      list.push(i);
      let roads = this.cellRoads.get(key);
      if (!roads) { roads = new Set(); this.cellRoads.set(key, roads); }
      roads.add(s.road);
    });
  }

  /** Where roads cross, pull both to a shared height so there is no step. */
  _reconcileJunctions() {
    const pairs = [];
    const seenPair = new Set();
    const lastHit = new Map();
    const d2 = (a, b) => (a.p.x - b.p.x) ** 2 + (a.p.z - b.p.z) ** 2;
    for (let i = 0; i < this.samples.length; i++) {
      const s = this.samples[i];
      const cx = Math.floor(s.p.x / this.cell), cz = Math.floor(s.p.z / this.cell);
      // PERF: a junction needs another road within 6 m, i.e. in the same or an
      // adjacent cell (cells are 40 m). If no other road passes through the 3x3
      // cells, this sample cannot pair with anything: skip the scan entirely.
      let otherRoad = false;
      for (let dx = -1; dx <= 1 && !otherRoad; dx++) for (let dz = -1; dz <= 1; dz++) {
        const roads = this.cellRoads.get(this._cellKey(cx + dx, cz + dz));
        if (roads) for (const r of roads) if (r !== s.road) { otherRoad = true; break; }
      }
      if (!otherRoad) continue;
      for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) {
        const list = this.grid.get(this._cellKey(cx + dx, cz + dz));
        if (!list) continue;
        for (const j of list) {
          const o = this.samples[j];
          if (o.road <= s.road) continue;
          // plan distance only: the heights have not been matched yet, so a road coming
          // off a hillside can meet another several metres above or below it
          if (d2(s, o) > 36) continue;
          const key = `${s.road}:${o.road}`;
          const last = lastHit.get(key);
          // AUD5-INFO-10: the skip window must stay below the minimum blend
          // radius (50 samples, below): a crossing skipped here is at most
          // 40 samples from a recorded pair of the same road pair, so it
          // always lies inside that pair's blend. The old window (60) could
          // skip a distinct crossing 50-60 samples out, just past the
          // blend's edge, leaving its height step unreconciled.
          // close along BOTH roads: a second crossing of the same pair that is
          // near along A but far along B is a distinct junction, not a repeat
          if (last !== undefined && Math.abs(last[0] - i) < 40 && Math.abs(last[1] - j) < 40) continue;
          // the first pair within 6 m is not the crossing itself: walk both roads to the closest pair
          const ra = this.roads[s.road], rb = this.roads[o.road];
          let bi = i, bj = j, bd = d2(s, o);
          for (let a = -8; a <= 8; a++) for (let b = -8; b <= 8; b++) {
            const ii = this.roadWrap(ra, i + a), jj = this.roadWrap(rb, j + b);
            if (ii < 0 || jj < 0) continue;
            const d = d2(this.samples[ii], this.samples[jj]);
            if (d < bd) { bd = d; bi = ii; bj = jj; }
          }
          // a flyover crossing is not a junction: the deck passes over the road
          // below, so the two heights must NOT be reconciled to a shared level
          if (this.spanSamples && (this.spanSamples.has(bi) || this.spanSamples.has(bj))) continue;
          if (seenPair.has(`${bi}:${bj}`)) continue;
          seenPair.add(`${bi}:${bj}`);
          lastHit.set(key, [bi, bj]);   // only an accepted pair suppresses repeats
          pairs.push([bi, bj]);
        }
      }
    }
    // The bigger road keeps its height; the smaller one blends onto it. The blend is
    // at least 100 m and long enough to keep the extra grade under about 6%.
    // Several passes: a blend at one junction moves the road under its neighbours too.
    const RANK = { highway: 4, road: 3, street: 2, lane: 1, dirt: 0 };
    for (let pass = 0; pass < 4; pass++) for (const [i, j] of pairs) {
      const ra = this.roads[this.samples[i].road], rb = this.roads[this.samples[j].road];
      const rankA = RANK[ra.kind], rankB = RANK[rb.kind];
      const wA = rankA > rankB ? 1 : rankA < rankB ? 0 : 0.5;   // share of the final height taken from road A
      const target = this.samples[i].p.y * wA + this.samples[j].p.y * (1 - wA);
      for (const c of [i, j]) {
        const road = this.roads[this.samples[c].road];
        const delta = target - this.samples[c].p.y;
        if (Math.abs(delta) < 1e-4) continue;
        const R = Math.min(400, Math.max(50, Math.ceil((Math.abs(delta) * 1.6) / (0.06 * SPACING))));
        for (let k = -R; k <= R; k++) {
          const idx = this.roadWrap(road, c + k);
          if (idx < 0 || (this.spanSamples && this.spanSamples.has(idx)) || (this.spanPins && this.spanPins.has(idx))) continue;   // decks + approaches stay level
          const w = 0.5 + 0.5 * Math.cos((k / R) * Math.PI);
          this.samples[idx].p.y += delta * w;
        }
      }
    }
    this._limitGrades(pairs, 0.10);
    this._levelJunctions(pairs);
    // levelling can leave a step where two zones' corrections meet; re-limit
    // grades with junction-zone and deck samples pinned so crossings still match
    this._limitGrades(pairs, 0.10, true);
    // The final grade limit pins yl samples' centre heights but major-road
    // samples without yl still move, so the stored edge tilt (yl/yr) went
    // stale by up to ~0.49 m against the surface physics drives on
    // (majorSurfaceY). Recompute centre + edges from the final major
    // profile; no other heights change.
    // (centre p.y is NOT reset to the major surface: that moved zone-edge
    // samples against their eased neighbours and created new steps. Only
    // the edge tilt yl/yr is refreshed, iterated because a major road can
    // itself be minor at another junction processed later in the pass.)
    for (let pass = 0; pass < 3; pass++) for (const s of this.samples) {
      if (s.jroad === undefined) continue;
      const major = this.roads[s.jroad];
      s.jhint = this.majorSurfaceY(major, s.jhint, s.p.x, s.p.z).idx;
      s.yl = this.majorSurfaceY(major, s.jhint, s.p.x + s.n.x * s.hw, s.p.z + s.n.z * s.hw).y;
      s.yr = this.majorSurfaceY(major, s.jhint, s.p.x - s.n.x * s.hw, s.p.z - s.n.z * s.hw).y;
    }
    this.junctionPairs = pairs;
    this.junctions = pairs.map(([i]) => i);
    // per-road lists for traffic: [{ li, other }] sorted along the road
    this.roadJunctions = this.roads.map(() => []);
    for (const [i, j] of pairs) {
      this.roadJunctions[this.samples[i].road].push({ li: this.samples[i].li, other: j });
      this.roadJunctions[this.samples[j].road].push({ li: this.samples[j].li, other: i });
    }
    for (const list of this.roadJunctions) list.sort((a, b) => a.li - b.li);
  }

  /**
   * Junction blends can stack up into steep ramps where crossings are close together
   * or a road drops off a hillside onto a highway. Re-limit each road's grade with its
   * junction heights pinned, so the crossings still meet exactly.
   */
  _limitGrades(pairs, grade, pinZones = false) {
    const pins = this.roads.map(() => new Map());
    for (const [i, j] of pairs) for (const c of [i, j]) pins[this.samples[c].road].set(c - this.roads[this.samples[c].road].i0, this.samples[c].p.y);
    if (this.spanSamples) for (const idx of this.spanSamples) pins[this.samples[idx].road].set(this.samples[idx].li, this.samples[idx].p.y);   // bridge/flyover decks are pinned flat
    if (this.spanPins) for (const idx of this.spanPins) pins[this.samples[idx].road].set(this.samples[idx].li, this.samples[idx].p.y);   // and their approach samples
    if (pinZones) this.samples.forEach((sm) => { if (sm.yl !== undefined) pins[sm.road].set(sm.li, sm.p.y); });
    const m = SPACING * grade;
    this.roads.forEach((road, ri) => {
      const P = pins[ri];
      if (!P.size) return;
      const N = road.n, h = new Float32Array(N);
      for (let k = 0; k < N; k++) h[k] = this.samples[road.i0 + k].p.y;
      const W = (k) => road.closed ? ((k % N) + N) % N : Math.max(0, Math.min(N - 1, k));
      // Between two pins the grade may need to be steeper than the limit (a lane dropping
      // from the mountain ring to the valley): then that stretch climbs at a steady grade.
      const pinList = [...P.entries()].sort((a, b) => a[0] - b[0]);
      const mk = new Float32Array(N).fill(m);
      const cone = (k, y, d, mm) => [y - mm * d, y + mm * d];
      const segs = [];
      for (let q = 0; q < pinList.length - 1; q++) segs.push([pinList[q], pinList[q + 1], pinList[q + 1][0] - pinList[q][0]]);
      if (road.closed) { const a = pinList[pinList.length - 1], b = pinList[0]; segs.push([a, b, b[0] + N - a[0]]); }
      for (const [[ca, ya], [, yb], len] of segs) {
        if (len <= 0) continue;
        const mm = Math.max(m, (1.05 * Math.abs(yb - ya)) / len);
        for (let t = 0; t <= len; t++) {
          const k = W(ca + t);
          mk[k] = Math.max(mk[k], mm);
          const [l1, h1] = cone(k, ya, t, mm), [l2, h2] = cone(k, yb, len - t, mm);
          h[k] = Math.min(Math.min(h1, h2), Math.max(Math.max(l1, l2), h[k]));
        }
      }
      if (!road.closed) {
        const [c0, y0] = pinList[0], [c1, y1] = pinList[pinList.length - 1];
        for (let k = 0; k < c0; k++) { const [l, u] = cone(k, y0, c0 - k, m); h[k] = Math.min(u, Math.max(l, h[k])); }
        for (let k = c1 + 1; k < N; k++) { const [l, u] = cone(k, y1, k - c1, m); h[k] = Math.min(u, Math.max(l, h[k])); }
      }
      // then clamp step by step both ways, never moving a pin
      const passes = road.closed ? N * 2 : N - 1;
      for (let rep = 0; rep < 2; rep++) {
        for (let k = 0; k < passes; k++) {
          const a = W(k), b = W(k + 1);
          if (P.has(b)) continue;
          const mm = Math.max(mk[a], mk[b]);
          h[b] = Math.min(h[a] + mm, Math.max(h[a] - mm, h[b]));
        }
        for (let k = passes; k > 0; k--) {
          const a = W(k), b = W(k - 1);
          if (P.has(b)) continue;
          const mm = Math.max(mk[a], mk[b]);
          h[b] = Math.min(h[a] + mm, Math.max(h[a] - mm, h[b]));
        }
      }
      smoothProfile(h, W, road.closed, 4);
      for (const [c, y] of P) h[c] = y;
      // smoothing moves pin neighbours and can re-open a step past the mk
      // bound at a pin; clamp once more (pins themselves never move) so the
      // built profile really respects the per-sample grade bound
      for (let rep = 0; rep < 2; rep++) {
        for (let k = 0; k < passes; k++) {
          const a = W(k), b = W(k + 1);
          if (P.has(b)) continue;
          const mm = Math.max(mk[a], mk[b]);
          h[b] = Math.min(h[a] + mm, Math.max(h[a] - mm, h[b]));
        }
        for (let k = passes; k > 0; k--) {
          const a = W(k), b = W(k - 1);
          if (P.has(b)) continue;
          const mm = Math.max(mk[a], mk[b]);
          h[b] = Math.min(h[a] + mm, Math.max(h[a] - mm, h[b]));
        }
      }
      for (const [c, y] of P) h[c] = y;
      for (let k = 0; k < N; k++) this.samples[road.i0 + k].p.y = h[k];
    });
  }

  /**
   * Shape every junction so the two surfaces match across the whole crossing, not
   * just at its centre. The major road (higher class; on a tie, the one running
   * through rather than ending there, then the flatter one)
   * keeps its profile. The minor road, wherever its surface can overlap the major,
   * takes the major road's surface exactly (tilted across its width if the major
   * is on a slope: per-vertex heights yl / yr), then eases back to its own profile.
   * Samples in a junction area are flagged `jz` (drawn as plain asphalt); shoulders
   * are dropped on whichever side meets the other road (noL / noR).
   */
  _levelJunctions(pairs) {
    const RANK = { highway: 4, road: 3, street: 2, lane: 1, dirt: 0 };
    const d2 = (p, x, z) => (p.x - x) ** 2 + (p.z - z) ** 2;
    const nearOn = (road, hint, x, z, span = 120) => {
      let best = -1, bd = Infinity;
      for (let k = -span; k <= span; k++) { const q = this.roadWrap(road, hint + k); if (q >= 0) { const d = d2(this.samples[q].p, x, z); if (d < bd) { bd = d; best = q; } } }
      return { idx: best, dist: Math.sqrt(bd) };
    };
    const juncs = pairs.map(([i, j]) => {
      const ri = this.roadOf(i), rj = this.roadOf(j);
      const ki = RANK[ri.kind], kj = RANK[rj.kind];
      // a road that ends here (a T) gives way to the one running through
      const ends = (q, r) => !r.closed && (this.samples[q].li < 8 || this.samples[q].li > r.n - 9);
      const ei = ends(i, ri), ej = ends(j, rj);
      // slope is only computed in _finishSamples, after this runs, so read
      // the profile neighbours directly (the old tie-break compared 0 <= 0
      // and always picked i, whatever the grades were)
      const slopeAt = (q, r) => {
        const a = this.samples[this.roadWrap(r, q - 1, true)], b = this.samples[this.roadWrap(r, q + 1, true)];
        return Math.abs(b.p.y - a.p.y);
      };
      const iMajor = ki !== kj ? ki > kj : ei !== ej ? ej : slopeAt(i, ri) <= slopeAt(j, rj);
      return iMajor ? { M: i, m: j } : { M: j, m: i };
    });
    // the minor road's zone (local index range) and the major's, around each junction
    const zoneOf = (c, o) => {
      const road = this.roadOf(c), other = this.roadOf(o);
      const reach = this.samples[o].hw + this.samples[c].hw + 4;
      const far = (q) => nearOn(other, o, this.samples[q].p.x, this.samples[q].p.z).dist > reach;
      // bound the zone to the crossing itself: a shallow crossing overlaps for
      // reach/sin(angle), but a parallel stretch or a different crossing of the
      // same road must not extend the zone along the minor road
      const tc = this.samples[c].t, to = this.samples[o].t;
      const sin = Math.max(0.25, Math.abs(tc.x * to.z - tc.z * to.x));
      const cap = Math.min(120, Math.ceil(reach / (SPACING * sin)) + 4);
      let a = 0, b = 0;
      while (a < cap) { const q = this.roadWrap(road, c - a - 1); if (q < 0 || far(q)) break; a++; }
      while (b < cap) { const q = this.roadWrap(road, c + b + 1); if (q < 0 || far(q)) break; b++; }
      const li = this.samples[c].li;
      return { a: li - a, b: li + b };
    };
    for (const J of juncs) { J.zm = zoneOf(J.m, J.M); J.zM = zoneOf(J.M, J.m); }

    // three passes: a road can be major at one junction and minor at the next
    for (let pass = 0; pass < 3; pass++) {
      const perRoad = this.roads.map(() => []);
      for (const J of juncs) {
        const minor = this.roadOf(J.m), major = this.roadOf(J.M);
        const ys = new Map();
        let hint = J.M;
        for (let k = J.zm.a; k <= J.zm.b; k++) {
          const q = this.roadWrap(minor, minor.i0 + k);
          if (q < 0 || (this.spanSamples && this.spanSamples.has(q)) || (this.spanPins && this.spanPins.has(q))) continue;   // never move a deck/approach
          const s = this.samples[q];
          const at = (x, z) => { const r = this.majorSurfaceY(major, hint, x, z); hint = r.idx; return r.y; };
          ys.set(q - minor.i0, { y: at(s.p.x, s.p.z), yl: at(s.p.x + s.n.x * s.hw, s.p.z + s.n.z * s.hw), yr: at(s.p.x - s.n.x * s.hw, s.p.z - s.n.z * s.hw), major: this.roads.indexOf(major), hint });
        }
        perRoad[this.roads.indexOf(minor)].push({ a: J.zm.a, b: J.zm.b, c: this.samples[J.m].li, ys });
      }
      this.roads.forEach((road, ri) => this._applyJunctionZones(road, perRoad[ri]));
    }
    // flags for the renderer: plain surface, and which shoulders to drop
    for (const J of juncs) {
      for (const [c, o, z] of [[J.m, J.M, J.zm], [J.M, J.m, J.zM]]) {
        const road = this.roadOf(c), other = this.roadOf(o);
        for (let k = z.a; k <= z.b; k++) {
          const q = this.roadWrap(road, road.i0 + k);
          if (q < 0 || (this.spanSamples && this.spanSamples.has(q))) continue;
          const s = this.samples[q];
          s.jz = true;
          for (const side of [1, -1]) {
            const x = s.p.x + s.n.x * side * (s.hw + 1.4), zz = s.p.z + s.n.z * side * (s.hw + 1.4);
            const hit = nearOn(other, o, x, zz);
            if (hit.dist < this.samples[hit.idx].hw + 3) { if (side > 0) s.noL = true; else s.noR = true; }
          }
        }
      }
    }
  }

  /** Set a minor road's junction-zone heights and ease its profile back outside them. */
  _applyJunctionZones(road, Z) {
    if (!Z.length) return;
    const N = road.n;
    const W = (k) => road.closed ? ((k % N) + N) % N : k;
    const orig = new Float32Array(N);
    for (let k = 0; k < N; k++) orig[k] = this.samples[road.i0 + k].p.y;
    const corr = new Float32Array(N), inZone = new Uint8Array(N);
    const edge = Z.map(z => ({ a: null, b: null }));
    const zoneDist = (k, c) => { let d = Math.abs(k - c); if (road.closed) d = Math.min(d, N - d); return d; };
    const bestZoneD = new Float32Array(N).fill(Infinity);
    Z.forEach((z, zi) => {
      for (const [k, v] of z.ys) {
        if ((this.spanSamples && this.spanSamples.has(road.i0 + k)) || (this.spanPins && this.spanPins.has(road.i0 + k))) continue;
        const s = this.samples[road.i0 + k];
        // overlapping zones: the nearest junction centre governs, not whichever
        // zone happens to be applied last
        if (zoneDist(k, z.c) < bestZoneD[k]) {
          bestZoneD[k] = zoneDist(k, z.c);
          corr[k] = v.y - orig[k];
          s.yl = v.yl; s.yr = v.yr; s.jroad = v.major; s.jhint = v.hint;
        }
        inZone[k] = 1;
      }
      const ka = W(z.a), kb = W(z.b);
      if (ka >= 0 && ka < N && z.ys.has(ka)) edge[zi].a = z.ys.get(ka).y - orig[ka];
      if (kb >= 0 && kb < N && z.ys.has(kb)) edge[zi].b = z.ys.get(kb).y - orig[kb];
    });
    const ramp = edge.map(e => Math.min(240, Math.max(20, Math.ceil((Math.max(Math.abs(e.a || 0), Math.abs(e.b || 0)) * 1.6) / (0.02 * SPACING)))));
    for (let k = 0; k < N; k++) {
      if (inZone[k] || (this.spanSamples && this.spanSamples.has(road.i0 + k)) || (this.spanPins && this.spanPins.has(road.i0 + k))) continue;
      // the strongest (nearest) zone's edge correction, undiluted: averaging
      // neighbouring zones left a step where the averaged correction ran out
      let bestF = 0, bestCorr = 0;
      Z.forEach((z, zi) => {
        let dA = z.a - k, dB = k - z.b;
        if (road.closed) { dA = ((dA % N) + N) % N; dB = ((dB % N) + N) % N; }
        else if (dA < 0 && dB < 0) return;
        const useA = road.closed ? dA <= dB : dA > 0;
        const m = useA ? dA : dB;
        const e = useA ? edge[zi].a : edge[zi].b;
        if (e === null || m <= 0 || m >= ramp[zi]) return;
        const f = 0.5 + 0.5 * Math.cos(Math.PI * m / ramp[zi]);
        if (f > bestF) { bestF = f; bestCorr = e * f; }
      });
      if (bestF > 0) corr[k] = bestCorr;
    }
    for (let k = 0; k < N; k++) this.samples[road.i0 + k].p.y = orig[k] + corr[k];
  }

  /**
   * Height of a road's surface at any point near it: its profile at the point's
   * projection onto the centreline, flat across. Returns { y, idx } (idx = nearest
   * sample, a good hint for the next call).
   */
  majorSurfaceY(road, hint, x, z, out = null) {
    let best = hint, bd = Infinity;
    for (let k = -60; k <= 60; k++) {
      const q = this.roadWrap(road, hint + k);
      if (q < 0) continue;
      const p = this.samples[q].p, d = (p.x - x) ** 2 + (p.z - z) ** 2;
      if (d < bd) { bd = d; best = q; }
    }
    const s = this.samples[best];
    const f = Math.max(-1, Math.min(1, ((x - s.p.x) * s.t.x + (z - s.p.z) * s.t.z) / SPACING));
    const o = this.samples[this.roadWrap(road, best + (f >= 0 ? 1 : -1), true)];
    const y = s.p.y + (o.p.y - s.p.y) * Math.abs(f);
    if (out) { out.y = y; out.idx = best; return out; }
    return { y, idx: best };
  }

  /** A sample's surface height at lateral offset `lat` (tilted inside junctions).
   * Linear yr -> yl across the width: the rendered strip has only the two
   * edge vertices, so its centre is (yl + yr) / 2, never p.y (up to 0.435 m
   * off). Interpolating via p.y made terrain hug and traffic tilt disagree
   * with the mesh at junction centres. */
  surfaceAt(s, lat) {
    if (s.yl === undefined) return s.p.y;
    const t = Math.max(-1, Math.min(1, lat / s.hw));
    return s.yr + (s.yl - s.yr) * (t + 1) / 2;
  }

  _finishSamples() {
    for (const road of this.roads) {
      for (let i = road.i0; i <= road.i1; i++) {
        const s = this.samples[i];
        const a = this.samples[this.roadWrap(road, i - 1, true)], b = this.samples[this.roadWrap(road, i + 1, true)];
        s.slope = (b.p.y - a.p.y) / (SPACING * ((a === s || b === s) ? 1 : 2));
        const ia = this.roadWrap(road, i - 2, true), ib = this.roadWrap(road, i + 2, true);
        const ha = this.samples[ia].heading, hb = this.samples[ib].heading;
        let d = hb - ha;
        while (d > Math.PI) d -= Math.PI * 2;
        while (d < -Math.PI) d += Math.PI * 2;
        const span = road.closed ? 4 : Math.max(1, this.samples[ib].li - this.samples[ia].li);
        s.curv = d / (SPACING * span);
      }
    }
    this.count = this.samples.length;
    // Junction pins can force grades past the 10% limit where two major
    // surfaces meet (known worst: rampse 2.01 m/sample). Record the built
    // worst step and warn just past the known envelope, so a regression
    // that makes it worse is visible instead of silent (the old 2.5 m
    // threshold would have passed a regression to 2.4 m/sample).
    let maxDy = 0, maxDyRoad = '';
    for (const road of this.roads) {
      for (let k = 0; k < road.n - (road.closed ? 0 : 1); k++) {
        const d = Math.abs(this.samples[road.i0 + (k + 1) % road.n].p.y - this.samples[road.i0 + k].p.y);
        if (d > maxDy) { maxDy = d; maxDyRoad = road.id; }
      }
    }
    this.maxSampleDy = maxDy;
    if (maxDy > 2.1) console.warn(`[world] worst adjacent-sample step ${maxDy.toFixed(2)} m on ${maxDyRoad} (known envelope 2.01 m, rampse)`);
  }

  /** Index wrap within a road: loops wrap, open roads clamp (or return -1 when `clamp` is false). */
  roadWrap(road, i, clamp = false) {
    const N = road.n;
    let li = i - road.i0;
    if (road.closed) li = ((li % N) + N) % N;
    else if (li < 0 || li >= N) { if (!clamp) return -1; li = Math.max(0, Math.min(N - 1, li)); }
    return road.i0 + li;
  }

  roadOf(idx) { const s = this.samples[idx]; return s ? this.roads[s.road] : undefined; }
  getRoad(id) { return this.roads.find(r => r.id === id); }

  /** Sample index at fraction t along a named road. */
  indexAt(roadId, t) {
    const r = this.getRoad(roadId);
    if (!r) return -1;
    return r.i0 + Math.max(0, Math.min(r.n - 1, Math.round((t || 0) * (r.n - 1))));
  }

  /** Sample index on a named road closest to a point. */
  indexNear(roadId, x, z) {
    const r = this.getRoad(roadId);
    if (!r) return -1;
    let best = r.i0, bd = Infinity;
    for (let i = r.i0; i <= r.i1; i++) {
      const p = this.samples[i].p, d = (p.x - x) ** 2 + (p.z - z) ** 2;
      if (d < bd) { bd = d; best = i; }
    }
    return best;
  }

  /** Where a placed item sits: by `at` point if given, else by fraction `t`. */
  _itemIndex(it, which = '') {
    const at = it['at' + which];
    if (at) return this.indexNear(it.road, at[0], at[1]);
    if (it['t' + which] === undefined) { console.warn(`[world] item ${it.id || it.road} has neither at${which} nor t${which}; using road start`); return this.indexAt(it.road, 0); }
    return this.indexAt(it.road, it['t' + which]);
  }

  /** Track-compatible: clamp a global sample index. */
  wrap(i) { return Math.max(0, Math.min(this.count - 1, i)); }
  sample(i) { return this.samples[this.wrap(i)]; }

  // ------------------------------------------------------------ Queries
  /** Nearest sample to any world point using the grid. Optional `out`
   * scratch for hot internal paths (terrainHeight/zoneAt per frame). */
  nearestGlobal(x, z, maxRing = 4, out) {
    const cx = Math.floor(x / this.cell), cz = Math.floor(z / this.cell);
    let best = -1, bestD = Infinity;
    for (let ring = 0; ring <= maxRing; ring++) {
      for (let dx = -ring; dx <= ring; dx++) for (let dz = -ring; dz <= ring; dz++) {
        if (Math.max(Math.abs(dx), Math.abs(dz)) !== ring) continue;
        const list = this.grid.get(this._cellKey(cx + dx, cz + dz));
        if (!list) continue;
        for (const i of list) {
          const s = this.samples[i];
          const d = (s.p.x - x) * (s.p.x - x) + (s.p.z - z) * (s.p.z - z);
          if (d < bestD) { bestD = d; best = i; }
        }
      }
      if (best >= 0 && Math.sqrt(bestD) < ring * this.cell) break;
    }
    if (out) { out.idx = best; out.dist = best >= 0 ? Math.sqrt(bestD) : Infinity; return out; }
    return { idx: best, dist: best >= 0 ? Math.sqrt(bestD) : Infinity };
  }

  /**
   * Track-compatible nearest sample. Sticky: while the car is still within the
   * width of the road it was on, stay on that road (so crossing a junction does
   * not flip to the other road for a few frames); otherwise look up the grid.
   */
  nearestIndex(pos, hint = null) {
    if (hint !== null && hint !== undefined && hint >= 0 && hint < this.count) {
      const road = this.roadOf(hint);
      let best = -1, bd = Infinity;
      for (let k = -30; k <= 30; k++) {
        const i = this.roadWrap(road, hint + k);
        if (i < 0) continue;
        const s = this.samples[i];
        const d = (s.p.x - pos.x) * (s.p.x - pos.x) + (s.p.z - pos.z) * (s.p.z - pos.z);
        if (d < bd) { bd = d; best = i; }
      }
      if (best >= 0) {
        const hw = this.samples[best].hw;
        if (Math.abs(this.lateral(pos, best)) <= hw + 1.5 && bd < (hw + 4) * (hw + 4)) return best;
      }
    }
    const r = this.nearestGlobal(pos.x, pos.z, 3);
    if (r.idx >= 0) return r.idx;
    return (hint === null || hint === undefined || hint < 0 || hint >= this.count) ? 0 : hint;
  }

  lateral(pos, idx) {
    const s = this.samples[this.wrap(idx)];
    return (pos.x - s.p.x) * s.n.x + (pos.z - s.p.z) * s.n.z;
  }

  _param(pos, idx) {
    const s = this.samples[this.wrap(idx)];
    const dx = pos.x - s.p.x, dz = pos.z - s.p.z;
    let f = (dx * s.t.x + dz * s.t.z) / SPACING;
    const lat = dx * s.n.x + dz * s.n.z;
    const k = 1 - s.curv * lat;
    if (k > 0.3) f /= k;
    return f;
  }

  progressAt(pos, idx) { return idx + Math.max(-0.5, Math.min(0.5, this._param(pos, idx))); }

  /** Road height between samples (Catmull-Rom), or terrain height once off the road. */
  heightAtPos(pos, idx) {
    idx = this.wrap(idx);
    const s = this.samples[idx];
    const lat = Math.abs(this.lateral(pos, idx));
    const road = this.roads[s.road];
    const dist = Math.hypot(pos.x - s.p.x, pos.z - s.p.z);
    const onRoad = lat <= s.hw + 1.2 && dist < s.hw + 6;
    let roadY;
    if (onRoad || (lat < s.hw + 3 && dist < s.hw + 6)) {   // past an open end, lateral alone is not on-road
      let f = Math.max(-1, Math.min(1, this._param(pos, idx)));
      let i1 = idx, u = f;
      if (f < 0) { i1 = this.roadWrap(road, idx - 1, true); u = f + 1; }
      const h0 = this.samples[this.roadWrap(road, i1 - 1, true)].p.y, h1 = this.samples[i1].p.y;
      const h2 = this.samples[this.roadWrap(road, i1 + 1, true)].p.y, h3 = this.samples[this.roadWrap(road, i1 + 2, true)].p.y;
      const u2 = u * u, u3 = u2 * u;
      roadY = 0.5 * ((2 * h1) + (-h0 + h2) * u + (2 * h0 - 5 * h1 + 4 * h2 - h3) * u2 + (-h0 + 3 * h1 - 3 * h2 + h3) * u3);
      // inside a junction the minor road lies on the major road's surface
      if (s.jroad !== undefined) roadY = this.majorSurfaceY(this.roads[s.jroad], s.jhint, pos.x, pos.z, this._majorScratch || (this._majorScratch = {})).y;
      if (onRoad) return roadY;
    }
    const ground = this.terrainHeight(pos.x, pos.z) + 0.06;
    if (roadY === undefined) return ground;
    const k = smoothstep(s.hw + 1.2, s.hw + 3, lat);
    return roadY * (1 - k) + ground * k;
  }

  /** Slope along the road tangent at a point (used for hill gravity). */
  slopeAtPos(pos, idx) {
    idx = this.wrap(idx);
    const s = this.samples[idx];
    const lat = Math.abs(this.lateral(pos, idx));
    if (lat <= s.hw + 1.2 && Math.hypot(pos.x - s.p.x, pos.z - s.p.z) < s.hw + 6) {
      const road = this.roads[s.road];
      const f = Math.max(-1, Math.min(1, this._param(pos, idx)));
      const j = this.roadWrap(road, f >= 0 ? idx + 1 : idx - 1, true);
      const w = Math.abs(f);
      return s.slope * (1 - w) + this.samples[j].slope * w;
    }
    // off-road: finite difference of the terrain along the road tangent
    const d = 3;
    const a = this.terrainHeight(pos.x - s.t.x * d, pos.z - s.t.z * d), b = this.terrainHeight(pos.x + s.t.x * d, pos.z + s.t.z * d);
    return (b - a) / (2 * d);
  }

  /** Max absolute curvature in the next `metres` (AI helper). */
  maxCurvatureAhead(idx, metres) {
    idx = this.wrap(idx);
    const road = this.roads[this.samples[idx].road];
    const n = Math.ceil(metres / SPACING);
    let m = 0;
    for (let k = 0; k < n; k++) m = Math.max(m, Math.abs(this.samples[this.roadWrap(road, idx + k, true)].curv));
    return m;
  }

  /** Is `idx` inside the sample range [i0, i1] of its road (ranges never wrap). */
  inRange(idx, i0, i1) { return idx >= i0 && idx <= i1; }

  // ------------------------------------------------------------ Garages & championship venues
  /**
   * The garages (GARAGES). Festival HQ sits just past the festival start on the outside
   * of the ring; the others go to a quiet stretch of their road with clear ground for
   * the building on one side. Each marker sits on the forecourt in front of the door
   * (drive onto it and press Enter); `idx` is the road sample beside it (fast travel
   * puts you there). The forecourt and building stand on a levelled pad.
   */
  _placeGarages() {
    // metres from the road edge: forecourt pad marker, building centre, levelled pad centre and radius
    const LAYOUT = { hq: { fore: 10, bld: 30, pad: 18, r: 26 }, dealer: { fore: 9, bld: 24, pad: 15, r: 22 }, tuning: { fore: 8, bld: 20, pad: 13, r: 19 } };
    const SIZE = { hq: 22, dealer: 24, tuning: 18 };    // building depth away from the road
    this.pads = [];
    this.garages = [];
    const jpts = this.junctionPairs.map(([a]) => this.samples[a].p);
    const taken = [this.hub, ...this.events, ...this.traps, ...[...this.drifts, ...this.zones].flatMap(z => [this.samples[z.i0].p, this.samples[z.i1].p])];
    const make = (def, idx, side) => {
      const L = LAYOUT[def.type], s = this.samples[idx];
      const at = (off) => ({ x: s.p.x + s.n.x * side * (s.hw + off), z: s.p.z + s.n.z * side * (s.hw + off) });
      const fore = at(L.fore), bld = at(L.bld), pad = at(L.pad);
      const rot = s.heading + (side > 0 ? Math.PI : 0);           // the building's +x (door side) faces the road
      this.pads.push({ x: pad.x, z: pad.z, r: L.r, y: s.p.y });
      const g = { id: def.id, kind: 'garage', type: def.type, name: def.name, idx, x: fore.x, z: fore.z, y: s.p.y, rot, building: { x: bld.x, z: bld.z, rot, reach: L.bld } };
      this.garages.push(g);
      taken.push(g, bld);
      return g;
    };
    /** Room for the building on this side: no other road, city block, sea or marker nearby. */
    const roomFor = (def, idx, side) => {
      const L = LAYOUT[def.type], s = this.samples[idx];
      const far = L.bld + SIZE[def.type] / 2 + 6;
      for (let off = 2; off <= far; off += 4) for (const along of [-18, 0, 18]) {
        const x = s.p.x + s.n.x * side * (s.hw + off) + s.t.x * along, z = s.p.z + s.n.z * side * (s.hw + off) + s.t.z * along;
        if (coastDist(x, z) < 50) return false;
        const near = this.nearestGlobal(x, z, 2);
        if (near.idx >= 0 && this.samples[near.idx].road !== s.road && near.dist < this.samples[near.idx].hw + 10) return false;
        if (this.buildings.some(b => Math.hypot(b.x - x, b.z - z) < b.r + 8)) return false;
      }
      const c = { x: s.p.x + s.n.x * side * (s.hw + L.bld), z: s.p.z + s.n.z * side * (s.hw + L.bld) };
      return taken.every(q => Math.hypot(q.x - c.x, q.z - c.z) > 120);
    };
    // a flat stretch (under 2% for 40 m either way), so the forecourt meets the road all along
    const flat = (road, i) => { for (let k = -20; k <= 20; k++) { const q = this.roadWrap(road, i + k); if (q < 0 || Math.abs(this.samples[q].slope) > 0.02) return false; } return true; };
    for (const def of GARAGES) {
      if (def.type === 'hq') {
        const ring = this.getRoad('ring');
        const want = this.hub.idx + 75;
        const sideOf = (q) => Math.sign(this.samples[q].n.x * this.samples[q].p.x + this.samples[q].n.z * this.samples[q].p.z) || 1;
        let idx = this.roadWrap(ring, want, true), found = false;
        for (const span of [60, 300]) {
          for (let k = 0; k < span && !found; k++) {
            const q = this.roadWrap(ring, want + k, true);
            if (flat(ring, q) && roomFor(def, q, sideOf(q))) { idx = q; found = true; }
          }
          if (found) break;
        }
        if (!found) console.warn('[world] Festival HQ: no flat spot with room near the hub; using the planned spot');
        make(def, idx, sideOf(idx));   // away from the island's centre
        continue;
      }
      const road = this.getRoad(def.road);
      const start = this.indexNear(def.road, def.at[0], def.at[1]);
      const quiet = (i) => !this.samples[i].jz && flat(road, i) && jpts.every(q => Math.hypot(q.x - this.samples[i].p.x, q.z - this.samples[i].p.z) > 70);
      let placed = false;
      for (let k = 0; k < road.n && !placed; k += 2) {
        for (const i of [this.roadWrap(road, start + k), this.roadWrap(road, start - k)]) {
          if (i < 0 || !quiet(i)) continue;
          const side = (def.side ? [def.side] : [1, -1]).find(sd => roomFor(def, i, sd));
          if (side) { make(def, i, side); placed = true; break; }
        }
      }
      if (!placed) console.warn(`[world] garage ${def.id} (${def.name}) could not be placed on ${def.road}`);
    }
    if (this.garages.length < GARAGES.length) console.warn(`[world] only ${this.garages.length}/${GARAGES.length} garages placed`);
  }

  /**
   * Levelled rectangular pads under the two runways (airport + airbase): the
   * desert ground under them rolls by 10-40 m, so without a pad the runway
   * ribbon would sit on a slope and the car would drive a dune, not a runway.
   * The pad flattens the terrain to the base height at the runway centre and
   * blends back to the natural ground over 50 m, so each airfield reads as a
   * levelled strip cut into the desert. Called after _placeGarages (which
   * creates this.pads); the pads feed terrainHeight, so the car drives the
   * runway on flat ground.
   */
  _placeRunwayPads() {
    const pad = (cx, cz, len, wid, ns) => {
      const y = this.baseHeight(cx, cz);
      if (ns) this.pads.push({ x0: cx - wid / 2, z0: cz - len / 2, x1: cx + wid / 2, z1: cz + len / 2, y });
      else this.pads.push({ x0: cx - len / 2, z0: cz - wid / 2, x1: cx + len / 2, z1: cz + wid / 2, y });
    };
    // airport runway (E-W, south coast) and airbase runway (N-S, far east).
    // NOTE: the airbase pad is NOT clear of roads -- Canyon Loop clips its
    // west edge (29 samples inside the rect, ~39 m below pad height). The
    // pad stays wide for the apron/hangars/fence; terrainHeight caps the
    // pad's deviation from the road-hug height to a 1:1 slope near a road
    // so the loop meets the pad on a 1:1 ramp, not a 39 m trench wall.
    pad(-700, 2500, 600, 30, false);  // airport runway (E-W)
    // airbase runway (N-S): the pad is widened west to cover the apron,
    // hangars, jets and fence (x 2715-2820), not just the 30 m runway
    // strip, so none of them float over or bury into the rolling desert.
    this.pads.push({ x0: 2715, z0: -1450, x1: 2820, z1: -950, y: this.baseHeight(2800, -1200) });
  }

  /** A venue per championship on a quiet stretch of its road, with a gantry across it like an event. */
  _placeChampionships(roadside) {
    const taken = [this.hub, ...this.garages, ...this.events, ...this.traps,
      ...[...this.drifts, ...this.zones].flatMap(z => [this.samples[z.i0].p, this.samples[z.i1].p])];
    const jpts = this.junctionPairs.map(([a]) => this.samples[a].p);
    this.championships = CHAMPIONSHIPS.map(c => {
      const road = this.getRoad(c.road);
      const start = this.indexNear(c.road, c.at[0], c.at[1]);
      const ok = (i) => {
        const p = this.samples[i].p;
        return !this.samples[i].jz
          && !inWater(p.x, p.z, 10) && coastDist(p.x, p.z) > 50
          && this.buildings.every(b => Math.hypot(b.x - p.x, b.z - p.z) > b.r + 30)
          && jpts.every(q => Math.hypot(q.x - p.x, q.z - p.z) > 110) && taken.every(q => Math.hypot(q.x - p.x, q.z - p.z) > 160);
      };
      let idx = start, found = false;
      for (let k = 0; k < road.n; k++) {
        const a = this.roadWrap(road, start + k), b = this.roadWrap(road, start - k);
        if (a >= 0 && ok(a)) { idx = a; found = true; break; }
        if (b >= 0 && ok(b)) { idx = b; found = true; break; }
      }
      if (!found) console.warn(`[world] championship venue for ${c.series} could not be placed clear on ${c.road}; using the planned spot`);
      const series = getSeries(c.series);
      if (!series) console.warn(`[world] championship series ${c.series} unknown to getSeries`);
      const m = { id: `champ-${c.series}`, kind: 'series', series: c.series, name: series ? series.name : c.series, idx, ...roadside(idx, 1, 6), heading: this.samples[idx].heading };
      taken.push(m);
      return m;
    });
  }

  // ------------------------------------------------------------ Route finding (GPS)
  /**
   * Road graph for the GPS: a node at every junction and open road end, an edge for
   * each stretch of road between two of them.
   */
  _buildGraph() {
    const stops = this.roads.map(() => []);   // per road: [{ li, node }]
    let nodes = 0;
    for (const [i, j] of this.junctionPairs) {
      const node = nodes++;
      stops[this.samples[i].road].push({ li: this.samples[i].li, node });
      stops[this.samples[j].road].push({ li: this.samples[j].li, node });
    }
    this.roads.forEach((road, ri) => {
      if (road.closed) return;
      const list = stops[ri];
      if (!list.some(s => s.li <= 3)) list.push({ li: 0, node: nodes++ });
      if (!list.some(s => s.li >= road.n - 4)) list.push({ li: road.n - 1, node: nodes++ });
    });
    this.adj = Array.from({ length: nodes }, () => []);
    this.roadStops = stops.map(l => l.sort((a, b) => a.li - b.li));
    this.roadStops.forEach((list, ri) => {
      const road = this.roads[ri];
      const link = (a, b, len) => {
        this.adj[a.node].push({ to: b.node, cost: len * SPACING, road: ri, from: a.li, dir: 1, len });
        this.adj[b.node].push({ to: a.node, cost: len * SPACING, road: ri, from: b.li, dir: -1, len });
      };
      for (let k = 0; k < list.length - 1; k++) link(list[k], list[k + 1], list[k + 1].li - list[k].li);
      if (road.closed && list.length) link(list[list.length - 1], list[0], list[0].li + road.n - list[list.length - 1].li);
    });
  }

  /** Stops either side of a point on a road, as [{ node, steps, dir }]. */
  _neighbourStops(ri, li) {
    const road = this.roads[ri], list = this.roadStops[ri];
    if (!list.length) return [];
    let k = list.findIndex(s => s.li > li);
    if (road.closed) {
      const after = list[k < 0 ? 0 : k], before = list[k < 0 ? list.length - 1 : (k - 1 + list.length) % list.length];
      const fwd = ((after.li - li) % road.n + road.n) % road.n, back = ((li - before.li) % road.n + road.n) % road.n;
      return [{ node: after.node, steps: fwd, dir: 1, li: after.li }, { node: before.node, steps: back, dir: -1, li: before.li }];
    }
    const out = [];
    if (k < 0) k = list.length;
    if (k < list.length) out.push({ node: list[k].node, steps: list[k].li - li, dir: 1, li: list[k].li });
    if (k > 0) out.push({ node: list[k - 1].node, steps: li - list[k - 1].li, dir: -1, li: list[k - 1].li });
    return out;
  }

  /**
   * Shortest drive along the roads between two sample indices. Returns
   * { length (m), legs: [{ road, from, dir, len }] } or null. A leg runs `len`
   * samples from local index `from` in direction `dir` along `road`.
   */
  route(fromIdx, toIdx) {
    const A = this.samples[fromIdx], B = this.samples[toIdx];
    if (!A || !B) return null;
    const ra = A.road, rb = B.road;
    let best = null;
    // the same road, straight there (either way round on a loop)
    if (ra === rb) {
      const road = this.roads[ra];
      let d = B.li - A.li;
      if (road.closed) { const f = ((d % road.n) + road.n) % road.n; d = f <= road.n - f ? f : f - road.n; }
      best = { length: Math.abs(d) * SPACING, legs: [{ road: ra, from: A.li, dir: Math.sign(d) || 1, len: Math.abs(d) }] };
    }
    const starts = this._neighbourStops(ra, A.li), ends = this._neighbourStops(rb, B.li);
    if (!starts.length || !ends.length) return best;
    const n = this.adj.length;
    const dist = new Float64Array(n).fill(Infinity), prev = new Array(n).fill(null);
    const open = new Set();
    for (const s of starts) {
      const c = s.steps * SPACING;
      if (c < dist[s.node]) { dist[s.node] = c; prev[s.node] = { start: s }; open.add(s.node); }
    }
    const endCost = new Map();
    for (const e of ends) { const c = e.steps * SPACING; if (!endCost.has(e.node) || c < endCost.get(e.node).c) endCost.set(e.node, { c, e }); }
    const done = new Uint8Array(n);
    while (open.size) {
      let u = -1, du = Infinity;
      for (const v of open) if (dist[v] < du) { du = dist[v]; u = v; }
      open.delete(u); done[u] = 1;
      if (best && du >= best.length) break;
      const end = endCost.get(u);
      if (end && du + end.c < (best ? best.length : Infinity)) best = { length: du + end.c, node: u, end: end.e };
      for (const ed of this.adj[u]) {
        if (done[ed.to]) continue;
        const nd = du + ed.cost;
        if (nd < dist[ed.to]) { dist[ed.to] = nd; prev[ed.to] = { from: u, edge: ed }; open.add(ed.to); }
      }
    }
    if (!best || best.legs) return best;
    // walk back from the final node to the start
    const legs = [{ road: rb, from: best.end.li, dir: -best.end.dir, len: best.end.steps }];
    let v = best.node;
    while (prev[v] && !prev[v].start) { const { from, edge } = prev[v]; legs.push({ road: edge.road, from: edge.from, dir: edge.dir, len: edge.len }); v = from; }
    const s = prev[v].start;
    legs.push({ road: ra, from: A.li, dir: s.dir, len: s.steps });
    legs.reverse();
    // passing straight through a junction splits a road into two legs; join them back up
    const merged = [];
    for (const l of legs) {
      if (l.len <= 0) continue;
      const p = merged[merged.length - 1];
      if (p && p.road === l.road && p.dir === l.dir) p.len += l.len;
      else merged.push({ ...l });
    }
    return { length: best.length, legs: merged };
  }

  /** Sample indices along a route, every `stride` samples. */
  routeIndices(route, stride = 2) {
    const out = [];
    if (!route) return out;
    stride = Number.isFinite(stride) ? Math.max(1, Math.floor(stride)) : 2;   // 0/negative/NaN would loop forever
    for (const leg of route.legs) {
      const road = this.roads[leg.road];
      for (let k = 0; k <= leg.len; k += stride) out.push(this.roadWrap(road, road.i0 + leg.from + leg.dir * k, true));
      if (leg.len % stride !== 0) out.push(this.roadWrap(road, road.i0 + leg.from + leg.dir * leg.len, true));
    }
    return out;
  }

  // ------------------------------------------------------------ City
  /**
   * Buildings on whatever land the city's streets leave free, each turned to face its
   * nearest street and kept a pavement's width off every road. A loose grid sets the
   * general layout, then an infill sweep puts a building (a smaller one if need be) in
   * every spot still big enough for one, so blocks are packed with an even gap between
   * buildings, except for a few small tree-lined squares (CITY_PLAZAS). Taller towards
   * the centre; the outskirts, one row along the outside of the outer streets, are low
   * warehouses (all along the coast side) and shops. Shared by the 3D world and the maps.
   */
  /**
   * Smallest distance from a rotated-rect footprint (centre x,z, size w×d,
   * heading rot) to any road edge; negative when the footprint touches a
   * road. Exact where the old rule was not: it approximated the rect by a
   * circle (half * 0.78), which let a rotated corner through when the
   * corner, not the centre, faced the road — one shop ended up 1.5 m into
   * the road. The rect's four edges are measured against the road segments
   * near each corner (a corner can face a different road at a junction),
   * plus the centre for a footprint sitting wholly on a road. Returns
   * Infinity when no road is near. Deterministic: no randomness here.
   */
  _rectRoadClear(x, z, w, d, rot) {
    const hw = w / 2, hd = d / 2, half = Math.hypot(w, d) / 2;
    const c = Math.cos(rot), s = Math.sin(rot);
    // corners in world space (three.js rotation.y convention), then the centre
    const corners = [[1, 1], [1, -1], [-1, -1], [-1, 1]].map(([sx, sz]) => {
      const lx = sx * hw, lz = sz * hd;
      return [x + lx * c + lz * s, z - lx * s + lz * c];
    });
    // corners, edge midpoints (a road can pass an edge midpoint while another
    // road is nearer to every corner) and the centre
    const mids = corners.map((c, i) => [(c[0] + corners[(i + 1) % 4][0]) / 2, (c[1] + corners[(i + 1) % 4][1]) / 2]);
    const pts = [...corners, ...mids, [x, z]];
    // a point inside the (convex) rect, by consistent winding
    const inRect = (px, pz) => {
      let sign = 0;
      for (let i = 0; i < 4; i++) {
        const [x1, z1] = corners[i], [x2, z2] = corners[(i + 1) % 4];
        const cr = (x2 - x1) * (pz - z1) - (z2 - z1) * (px - x1);
        if (cr !== 0) { if (!sign) sign = Math.sign(cr); else if (Math.sign(cr) !== sign) return false; }
      }
      return true;
    };
    // nearest road per point, de-duplicated by road
    const ptNear = pts.map(([px, pz]) => ({ px, pz, near: this.nearestGlobal(px, pz, 3) }));
    const roads = new Map();
    for (const { near } of ptNear) {
      if (near.idx < 0) continue;
      const road = this.roadOf(near.idx);
      const cur = roads.get(road.id);
      if (!cur || near.dist < cur.dist) roads.set(road.id, { road, idx: near.idx, dist: near.dist });
    }
    if (!roads.size) return Infinity;
    // fast filter: a point's distance to its nearest sample is an upper bound
    // on its true distance to the road (samples are 2 m apart, so the
    // over-estimate is a fraction of a metre); under ROAD_CLEAR - 0.5 it
    // cannot pass, so reject without the segment walk
    for (const { near } of ptNear) {
      if (near.idx >= 0 && near.dist - this.samples[near.idx].hw < ROAD_CLEAR - 0.5) {
        return near.dist - this.samples[near.idx].hw;
      }
    }
    // exact walk: the rect reaches `half` from its centre, so walk that far
    // along each nearby road and measure the rect's edges against the segments
    let best = Infinity;
    const K = Math.ceil(half / SPACING) + 2;
    for (const { road, idx } of roads.values()) {
      for (let k = -K; k < K; k++) {
        const a = this.roadWrap(road, idx + k), b = this.roadWrap(road, idx + k + 1);
        if (a < 0 || b < 0) continue;
        const sa = this.samples[a], sb = this.samples[b];
        // a segment endpoint inside the footprint touches the road
        if (inRect(sa.p.x, sa.p.z) || inRect(sb.p.x, sb.p.z)) return -Math.max(sa.hw, sb.hw);
        let dd = Infinity;
        for (let i = 0; i < 4; i++) {
          const [x1, z1] = corners[i], [x2, z2] = corners[(i + 1) % 4];
          dd = Math.min(dd, segSegDist(x1, z1, x2, z2, sa.p.x, sa.p.z, sb.p.x, sb.p.z));
        }
        best = Math.min(best, dd - Math.max(sa.hw, sb.hw));
        if (best < ROAD_CLEAR) return best;   // early out: it fails either way
      }
    }
    return best;
  }

  _buildCity() {
    this.buildings = [];
    // PERF: the overlap check below ran over every placed building for every
    // candidate (tens of thousands of candidates x up to 230 buildings). Bucket
    // placed buildings into an 80 m grid and check only the 3x3 cells around the
    // candidate: the overlap radius is at most (37.6+37.6)*0.8+5 = 65.2 m
    // (largest footprint 53.2 m), so every building that could overlap is in
    // those cells; the exact distance test still decides. Identical results.
    const BCELL = 80;
    const bGrid = new Map();
    const bKey = (x, z) => (Math.floor(x / BCELL) + 128) * 256 + (Math.floor(z / BCELL) + 128);
    const bNear = (x, z, half) => {
      const cx = Math.floor(x / BCELL), cz = Math.floor(z / BCELL);
      for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) {
        const list = bGrid.get((cx + dx + 128) * 256 + (cz + dz + 128));
        if (!list) continue;
        for (const b of list) if (Math.hypot(b.x - x, b.z - z) < (b.r + half) * 0.8 + GAP) return true;
      }
      return false;
    };
    this.plazas = CITY_PLAZAS.map(([i, j]) => {
      const c = [cityNode(i, j), cityNode(i + 1, j), cityNode(i, j + 1), cityNode(i + 1, j + 1)];
      return { x: c.reduce((a, p) => a + p[0], 0) / 4, z: c.reduce((a, p) => a + p[1], 0) / 4, r: 30 };
    });
    const SCALE = 1.9;                  // footprint size (the grid spreads out to match)
    const GAP = 5;                      // clear ground between neighbouring buildings
    const M = CITY_OUTSKIRTS;
    /** Put a building here if it fits; true if it did. */
    const tryPlace = (x, z, w, d, hr, mat) => {
      const near = this.nearestGlobal(x, z, 3);
      if (near.idx < 0) return false;
      const s = this.samples[near.idx];
      const half = Math.hypot(w, d) / 2;
      // keep a pavement's width off the road: the footprint itself, measured
      // exactly. The gate skips the exact check only when the centre is so
      // far from every road that no corner can reach one (a corner is at
      // most `half` from the centre, and `near` is the globally nearest road).
      if (near.dist - s.hw < half + ROAD_CLEAR + 6 && this._rectRoadClear(x, z, w, d, s.heading) < ROAD_CLEAR) return false;
      // the outskirts are one row along each side: none diagonally past the rounded corners
      const outX = x < CITY.x0 || x > CITY.x1, outZ = z < CITY.z0 || z > CITY.z1, outskirts = outX || outZ;
      if ((outX && outZ) || (outskirts && near.dist - s.hw > M)) return false;
      if (bNear(x, z, half)) return false;
      if (this.plazas.some(q => Math.hypot(q.x - x, q.z - z) < q.r + half * 0.7)) return false;
      // leave room for the garages placed later (Velocity Motors stands on the outskirts)
      if (GARAGES.some(g => g.at && Math.hypot(g.at[0] - x, g.at[1] - z) < 80 + half)) return false;
      const dc = Math.hypot(x - CITY.cx, z - CITY.cz);
      const style = outskirts ? (z > CITY.z1 || hr < 0.4 ? 'warehouse' : 'shop')
        : dc < 230 ? 'office' : dc < 420 ? 'apartment' : 'house';
      const h = style === 'warehouse' ? 7 + hr * 6 : style === 'shop' ? 6 + hr * 10
        : style === 'apartment' ? 12 + hr * 18 : style === 'house' ? 6 + hr * 6
        : 45 + hr * 90;
      const b = { x, z, w, d, h, hw: w / 2, hd: d / 2, r: half, rot: s.heading, mat, style };
      this.buildings.push(b);
      const bk = bKey(x, z);
      let bl = bGrid.get(bk);
      if (!bl) { bl = []; bGrid.set(bk, bl); }
      bl.push(b);
      return true;
    };
    // 1. A loose grid, centred on the city, with a few gaps left for plazas
    const rand = mulberry32(777), STEP = 28 * SCALE;
    const KX = Math.floor(((CITY.x1 - CITY.x0) / 2 + M) / STEP), KZ = Math.floor(((CITY.z1 - CITY.z0) / 2 + M) / STEP);
    for (let kx = -KX; kx <= KX; kx++) for (let kz = -KZ; kz <= KZ; kz++) {
      const x = CITY.cx + kx * STEP + (rand() - 0.5) * 7 * SCALE, z = CITY.cz + kz * STEP + (rand() - 0.5) * 7 * SCALE;
      const w = (14 + rand() * 14) * SCALE, d = (14 + rand() * 14) * SCALE;
      const plaza = rand() < 0.08, hr = rand(), mat = rand();
      if (!plaza) tryPlace(x, z, w, d, hr, mat);
    }
    // 2. Infill wherever a building still fits (streets moved, blocks merged, the outskirts):
    //    big buildings everywhere first, then medium, and small ones only in what is left
    const fill = mulberry32(4242);
    for (const [lo, hi, FILL] of [[24, 28, 12], [18, 24, 10], [14, 18, 8], [14, 14, 6]]) {
      for (let x = CITY.x0 - M; x <= CITY.x1 + M; x += FILL) for (let z = CITY.z0 - M; z <= CITY.z1 + M; z += FILL) {
        const hr = fill(), mat = fill(), w = (lo + fill() * (hi - lo)) * SCALE, d = (lo + fill() * (hi - lo)) * SCALE;
        tryPlace(x, z, w, d, hr, mat);
      }
    }
  }

  // ------------------------------------------------------------ Placed items
  _placeItems() {
    const roadside = (idx, side, off) => {
      const s = this.samples[idx];
      return { x: s.p.x + s.n.x * side * (s.hw + off), z: s.p.z + s.n.z * side * (s.hw + off), y: s.p.y };
    };
    this.events = EVENTS.map(e => {
      const idx = this._itemIndex(e);
      const track = getTrack(e.id);
      const pos = roadside(idx, e.side, 6);
      return { ...e, kind: 'event', idx, track, name: track.name, ...pos, heading: this.samples[idx].heading };
    });
    this.hub = { id: 'hub', kind: 'hub', name: 'Horizon Festival', idx: this.indexAt('ring', 0), ...roadside(this.indexAt('ring', 0), 1, 8) };
    this.traps = TRAPS.map(t => { const idx = this._itemIndex(t); const s = this.samples[idx]; return { ...t, kind: 'trap', name: 'Speed Trap', idx, x: s.p.x, z: s.p.z, y: s.p.y }; });
    const span = (z) => {
      const r = this.getRoad(z.road);
      let i0 = this._itemIndex(z, '0'), i1 = this._itemIndex(z, '1');
      if (i0 > i1) [i0, i1] = [i1, i0];
      const m = this.samples[Math.round((i0 + i1) / 2)];
      const lengthM = (i1 - i0) * SPACING;
      // drift zone thresholds are given per 100 m of zone and scale with its length
      const stars = z.perHundred ? z.stars.map(v => Math.round((v * lengthM) / 100 / 100) * 100) : z.stars;
      // idx (for the GPS and fast travel) is the start gantry; the marker sits mid-zone
      return { ...z, stars, i0, i1, idx: i0, road: r.id, x: m.p.x, z: m.p.z, y: m.p.y, lengthM };
    };
    this.drifts = DRIFTS.map(z => ({ ...span(z), kind: 'drift', name: 'Drift Zone' }));
    this.zones = SPEEDZONES.map(z => ({ ...span(z), kind: 'zone', name: 'Speed Zone' }));
    this._placeGarages();
    this._placeRunwayPads();
    this._placeChampionships(roadside);
    // Bonus boards: deterministic positions beside roads, never in the sea or on a road.
    const rand = mulberry32(90210);
    const boardAvoid = [this.hub, ...this.garages, ...this.garages.map(g => g.building), ...this.championships, ...this.events, ...this.traps];
    this.boards = [];
    let tries = 0;
    while (this.boards.length < BOARD_COUNT && tries < 4000) {
      tries++;
      const idx = Math.floor(rand() * this.count);
      const s = this.samples[idx];
      const side = rand() < 0.5 ? -1 : 1;
      const off = s.hw + 9 + rand() * 26;
      const x = s.p.x + s.n.x * side * off, z = s.p.z + s.n.z * side * off;
      if (coastDist(x, z) < 70) continue;
      if (inWater(x, z, 2)) continue;
      if (boardAvoid.some(m => Math.hypot(m.x - x, m.z - z) < 25)) continue;
      const nearB = this.nearestGlobal(x, z, 1);
      // clearance against the NEAREST sample's half-width, not the origin
      // sample's (a board beside a lane could sit on a nearby highway)
      if (nearB.idx >= 0 && nearB.dist < this.samples[nearB.idx].hw + 6) continue;
      if ((this.pads || []).some(pd => pd.x0 !== undefined && x > pd.x0 - 6 && x < pd.x1 + 6 && z > pd.z0 - 6 && z < pd.z1 + 6)) continue;   // not on a runway pad
      if (x > CITY.x0 - 60 && x < CITY.x1 + 60 && z > CITY.z0 - 60 && z < CITY.z1 + 60) continue;
      if (this.boards.some(b => Math.hypot(b.x - x, b.z - z) < 250)) continue;
      this.boards.push({ id: `board-${this.boards.length}`, kind: 'board', name: 'Bonus Board', x, z, y: this.terrainHeight(x, z), heading: s.heading + Math.PI / 2 * side, idx });
    }
    this.markers = [this.hub, ...this.garages, ...this.championships, ...this.events, ...this.traps, ...this.drifts, ...this.zones];
  }
}

// ------------------------------------------------------------ Roadside props
const BILLBOARDS = [
  { text: 'VELOCITY ISLE FESTIVAL', bg: '#ff6b1a', fg: '#fff' }, { text: 'DRIFT KINGS · RED MESA', bg: '#0a141a', fg: '#00e5c7' },
  { text: 'NEON NIGHTS · VELOCITY CITY', bg: '#0d1b3d', fg: '#3df2ff' }, { text: 'FROSTPEAK SKI LODGE', bg: '#e9f1f7', fg: '#1d3f66' },
  { text: 'AZURE SHORE RESORT', bg: '#1d7fc4', fg: '#fff' }, { text: 'ISLE COLA', bg: '#c8102e', fg: '#fff' },
  { text: 'GRIP TYRES', bg: '#111', fg: '#ffd23f' }, { text: 'MESA MOTORS', bg: '#d4ab6e', fg: '#3a2410' },
];
/** Footprint, height and look of each building-like prop (w across, d along its facing). */
const KINDS = {
  house: { w: [9, 12], d: [8, 10], h: [4.2, 5.6], solid: true, map: true },
  barn: { w: [11, 13], d: [16, 20], h: [6, 7.5], solid: true, map: true },
  silo: { w: [6, 6], d: [6, 6], h: [12, 15], solid: true, map: true },
  cabin: { w: [6, 8], d: [6, 7], h: [3, 3.8], solid: true, map: true },
  shack: { w: [7, 9], d: [6, 8], h: [3.2, 4], solid: true, map: true },
  watertower: { w: [8, 8], d: [8, 8], h: [15, 17], solid: true, map: true },
  lodge: { w: [12, 15], d: [9, 11], h: [5.5, 6.5], solid: true, map: true },
  hut: { w: [3.6, 4.4], d: [3.6, 4.4], h: [2.6, 3], solid: true, map: true },
  lifeguard: { w: [3.2, 3.2], d: [3.2, 3.2], h: [5, 5], solid: true, map: true },
  gas: { w: [28, 28], d: [18, 18], h: [5.5, 5.5], solid: false, map: true },
  hq: { w: [22, 22], d: [36, 36], h: [9, 9], solid: true, map: true },
  dealer: { w: [24, 24], d: [34, 34], h: [8, 8], solid: true, map: true },
  tuning: { w: [18, 18], d: [24, 24], h: [7, 7], solid: true, map: true },
  billboard: { w: [2, 2], d: [11, 11], h: [9, 9], solid: false },
  sign: { w: [1, 1], d: [5.4, 5.4], h: [4.6, 4.6], solid: false },
  pole: { w: [0.5, 0.5], d: [0.5, 0.5], h: [9, 9], solid: true },
  rock: { w: [1.5, 5], d: [1.5, 5], h: [1, 3.5], solid: true },
  hay: { w: [1.6, 1.6], d: [1.6, 1.6], h: [1.5, 1.5], solid: true },
};

Object.assign(World.prototype, {
  /**
   * Things beside the roads outside the city: villages, farms with barns and silos,
   * forest cabins, desert shacks and water towers, mountain lodges, beach huts and
   * lifeguard towers, gas stations, billboards, utility poles, rocks, hay bales and
   * direction signs before junctions. All deterministic. Each prop: { kind, x, z, rot,
   * w, d, h, y, variant, colliders: [{ x, z, hw, hd, r, rot }] }.
   */
  _placeProps() {
    const rand = mulberry32(4711);
    const R = (a, b) => a + (b - a) * rand();
    this.props = [];
    const grid = new Map();
    const cellOf = (x, z) => `${Math.floor(x / 30)},${Math.floor(z / 30)}`;
    const avoid = [this.hub, ...this.events, ...this.traps, ...this.boards, ...this.championships,
      ...this.garages.flatMap(g => [{ x: g.x, z: g.z, avoidR: 12 }, { x: g.building.x, z: g.building.z, avoidR: 22 }]),
      ...this.drifts.flatMap(z => [this.samples[z.i0].p, this.samples[z.i1].p]), ...this.zones.flatMap(z => [this.samples[z.i0].p, this.samples[z.i1].p])];
    const cityPad = 90;
    const free = (x, z, r, roadGap, coastGap = 35) => {
      if (coastDist(x, z) < coastGap + r) return false;
      if (inWater(x, z, r)) return false;
      // not on a levelled runway pad (airbase apron/runway, airport strip)
      for (const pd of this.pads || []) {
        if (pd.x0 !== undefined && x > pd.x0 - r && x < pd.x1 + r && z > pd.z0 - r && z < pd.z1 + r) return false;
      }
      if (x > CITY.x0 - cityPad && x < CITY.x1 + cityPad && z > CITY.z0 - cityPad && z < CITY.z1 + cityPad) return false;
      const near = this.nearestGlobal(x, z, 2);
      if (near.idx >= 0 && near.dist - this.samples[near.idx].hw < r + roadGap) return false;
      for (const a of avoid) if (Math.hypot(a.x - x, a.z - z) < r + 26 + (a.avoidR || 0)) return false;
      const cx = Math.floor(x / 30), cz = Math.floor(z / 30);
      for (let dx = -2; dx <= 2; dx++) for (let dz = -2; dz <= 2; dz++) {
        for (const p of grid.get(`${cx + dx},${cz + dz}`) || []) if (Math.hypot(p.x - x, p.z - z) < p.r + r + 1.5) return false;
      }
      return true;
    };
    const add = (kind, x, z, rot, extra = {}) => {
      const K = KINDS[kind];
      const w = extra.w || R(K.w[0], K.w[1]), d = extra.d || R(K.d[0], K.d[1]), h = extra.h || R(K.h[0], K.h[1]);
      const r = Math.hypot(w, d) / 2;
      // sit on the lowest ground under the footprint so nothing floats on a slope
      const cs = Math.cos(rot), sn = Math.sin(rot);
      let y = this.terrainHeight(x, z);
      for (const [lx, lz] of [[-w / 2, -d / 2], [w / 2, -d / 2], [-w / 2, d / 2], [w / 2, d / 2]]) y = Math.min(y, this.terrainHeight(x + lx * cs + lz * sn, z - lx * sn + lz * cs));
      const p = { kind, x, z, rot, w, d, h, y, r, variant: Math.floor(rand() * 6), map: !!K.map, colliders: [], ...extra };
      if (K.solid) p.colliders.push({ x, z, hw: w / 2, hd: d / 2, r, rot });
      this.props.push(p);
      const key = cellOf(x, z);
      if (!grid.has(key)) grid.set(key, []);
      grid.get(key).push(p);
      return p;
    };
    /** Spot beside a road sample: side ±1, `off` metres past the edge; its +x faces the road. */
    const beside = (idx, side, off) => {
      const s = this.samples[idx];
      return { x: s.p.x + s.n.x * side * (s.hw + off), z: s.p.z + s.n.z * side * (s.hw + off), rot: s.heading + (side > 0 ? Math.PI : 0), s };
    };
    const roadsNear = (x, z, rad) => {
      const out = [];
      for (let i = 0; i < this.count; i += 6) { const p = this.samples[i].p; if (Math.abs(p.x - x) < rad && Math.abs(p.z - z) < rad && Math.hypot(p.x - x, p.z - z) < rad) out.push(i); }
      return out;
    };

    // 0. The garage buildings (each model includes its forecourt out to the road)
    for (const g of this.garages) add(g.type, g.building.x, g.building.z, g.building.rot, { reach: g.building.reach, name: g.name });

    // 1. Direction signs before junctions (placed first: they matter most)
    this.signs = [];
    for (const [i, j] of this.junctionPairs) {
      for (const [c, o] of [[i, j], [j, i]]) {
        const road = this.roadOf(c), other = this.roadOf(o);
        if (road.kind === 'street' && other.kind === 'street') continue;
        const arms = [12, -12].map(k => this.roadWrap(other, o + k)).filter(q => q >= 0 && this.roadWrap(other, o + Math.sign(q - o) * 40) >= 0);
        if (!arms.length) continue;
        const sc = this.samples[c];
        for (const dir of [1, -1]) {
          const k = this.roadWrap(road, c - dir * 30);
          if (k < 0 || this.roadWrap(road, c - dir * 45) < 0) continue;
          if (this.samples[k].jz) continue;
          const crowded = (this.roadJunctions[this.samples[c].road] || []).some(J => J.li !== sc.li && Math.abs(J.li - this.samples[k].li) < 22);
          if (crowded) continue;
          let left = false, right = false;
          for (const q of arms) {
            const lat = (this.samples[q].p.x - sc.p.x) * sc.n.x + (this.samples[q].p.z - sc.p.z) * sc.n.z;
            if (lat * dir > 0) left = true; else right = true;
          }
          const s = this.samples[k];
          const side = -dir;                        // drivers keep right: the sign stands on their right
          // the board is 5.4 m wide and stands across the verge, its inner edge 3 m off the road
          const x = s.p.x + s.n.x * side * (s.hw + 6), z = s.p.z + s.n.z * side * (s.hw + 6);
          if (!free(x, z, 2.8, 0.2, 10)) continue;
          const face = Math.atan2(-dir * s.t.x, -dir * s.t.z);   // board faces the oncoming driver
          const p = add('sign', x, z, face, { text: other.name, left, right, kindOf: other.kind });
          p.colliders.push(...[-2.1, 2.1].map(l => ({ x: x + Math.cos(face) * l, z: z - Math.sin(face) * l, hw: 0.2, hd: 0.2, r: 0.3, rot: face })));
          this.signs.push(p);
        }
      }
    }

    // 2. Gas stations at a few busy spots
    for (const [road, ax, az] of [['coast', -1000, 2290], ['ring', -1500, -900], ['ew', 650, 150], ['coast', 2700, 1250], ['spine', 60, -1200]]) {
      const i = this.indexNear(road, ax, az);
      for (const side of [1, -1]) {
        const b = beside(i, side, 17);
        if (!free(b.x, b.z, 14, 2)) continue;
        const p = add('gas', b.x, b.z, b.rot);
        const cs = Math.cos(b.rot), sn = Math.sin(b.rot);
        const at = (lx, lz) => ({ x: b.x + lx * cs + lz * sn, z: b.z - lx * sn + lz * cs });
        // the kiosk at the back and two pump islands under the canopy are solid
        // (in a prop's own frame +x points at the road, +z along it)
        for (const [lx, lz, hw, hd] of [[-8, 0, 4.5, 3.5], [2, -4, 0.8, 2.2], [2, 4, 0.8, 2.2]]) {
          const q = at(lx, lz);
          p.colliders.push({ x: q.x, z: q.z, hw, hd, r: Math.hypot(hw, hd), rot: b.rot });
        }
        break;
      }
    }

    // 3. Villages: houses along the roads near a few crossroads
    const VILLAGES = [[-1150, 1000], [-800, 2050], [600, 1150], [-2420, 760], [2470, 160], [-1350, -500], [1250, -650]];
    for (const [vx, vz] of VILLAGES) {
      for (const i of roadsNear(vx, vz, 260)) {
        const s = this.samples[i];
        if (s.jz || rand() > 0.55) continue;
        const side = rand() < 0.5 ? 1 : -1;
        const b = beside(i, side, R(9, 14));
        const region = this.regionAt(b.x, b.z).id;
        const kind = region === 'desert' ? 'shack' : region === 'forest' ? 'cabin' : region === 'alpine' ? 'lodge' : 'house';
        if (free(b.x, b.z, kind === 'lodge' ? 7.5 : 6.5, 3)) add(kind, b.x, b.z, b.rot);
      }
    }

    // 4. Along every road outside the city: farms, cabins, shacks, lodges, billboards, poles
    for (const road of this.roads) {
      if (road.kind === 'street') continue;
      const big = road.kind === 'highway' || road.kind === 'road';
      // utility poles along a few long stretches of the country roads
      const poles = road.kind !== 'dirt' && rand() < 0.75;
      let poleSide = rand() < 0.5 ? 1 : -1, poleRun = 0;
      for (let li = 10; li < road.n - 10; li += 20) {
        const idx = road.i0 + li, s = this.samples[idx];
        if (s.jz) continue;
        const region = this.regionAt(s.p.x, s.p.z).id;
        if (region === 'city') continue;
        if (poles && region !== 'forest' && region !== 'alpine') {
          if (poleRun <= 0 && rand() < 0.02) { poleRun = 30 + Math.floor(rand() * 40); poleSide = -poleSide; }
          if (poleRun-- > 0) { const b = beside(idx, poleSide, 4.5); if (free(b.x, b.z, 0.4, 3, 20)) add('pole', b.x, b.z, b.rot); }
        }
        if (li % 60 !== 10) continue;
        const r = rand(), side = rand() < 0.5 ? 1 : -1;
        if (big && r < 0.07) {
          const b = beside(idx, side, 12);
          const ad = BILLBOARDS[Math.floor(rand() * BILLBOARDS.length)];
          if (free(b.x, b.z, 5.5, 4)) {
            const p = add('billboard', b.x, b.z, b.rot, ad);
            const cs = Math.cos(b.rot), sn = Math.sin(b.rot);
            p.colliders.push(...[-3.5, 3.5].map(l => ({ x: b.x + l * sn, z: b.z + l * cs, hw: 0.3, hd: 0.3, r: 0.4, rot: b.rot })));
          }
          continue;
        }
        if (r > 0.16) continue;
        if (region === 'grass' || region === 'coast') {
          // a farm: house by the road, barn and silo behind, hay bales in the field
          const b = beside(idx, side, R(10, 14));
          if (!free(b.x, b.z, 6.5, 3)) continue;
          add('house', b.x, b.z, b.rot);
          if (region === 'grass' && rand() < 0.7) {
            const back = beside(idx, side, 38), bx = back.x + s.t.x * R(-12, 12), bz = back.z + s.t.z * R(-12, 12);
            if (free(bx, bz, 12, 20)) add('barn', bx, bz, back.rot + R(-0.2, 0.2));
            const sx = bx + s.t.x * 16, sz = bz + s.t.z * 16;
            if (free(sx, sz, 4, 20)) add('silo', sx, sz, 0);
            const fx = back.x + s.n.x * side * 35, fz = back.z + s.n.z * side * 35;
            for (let h = 0; h < 8; h++) { const hx = fx + R(-30, 30), hz = fz + R(-30, 30); if (free(hx, hz, 1.2, 10)) add('hay', hx, hz, rand() * Math.PI); }
          }
        } else if (region === 'forest') {
          const b = beside(idx, side, R(9, 16));
          if (free(b.x, b.z, 6, 4)) add('cabin', b.x, b.z, b.rot + R(-0.3, 0.3));
        } else if (region === 'desert') {
          const b = beside(idx, side, R(10, 18));
          if (rand() < 0.2) { if (free(b.x, b.z, 6, 6)) add('watertower', b.x, b.z, 0); }
          else if (free(b.x, b.z, 6, 4)) add('shack', b.x, b.z, b.rot + R(-0.3, 0.3));
        } else if (region === 'alpine') {
          const b = beside(idx, side, R(12, 18));
          if (free(b.x, b.z, 7.5, 4)) add('lodge', b.x, b.z, b.rot);
        }
      }
    }

    // 5. Beach huts and lifeguard towers along the south shore
    for (let th = 0.35; th < 2.75; th += 0.035) {
      if (rand() > 0.45) continue;
      const [x, z] = coastPointAt(th, -R(30, 55));
      const kind = rand() < 0.25 ? 'lifeguard' : 'hut';
      if (free(x, z, 3, 8, 12)) add(kind, x, z, -th);   // +x faces the sea
    }

    // 6. Rocks: boulders on the mountains and in the desert, a few in the forest
    for (let t = 0; t < 5000; t++) {
      const x = R(-WORLD_HALF, WORLD_HALF), z = R(-WORLD_HALF, WORLD_HALF);
      const w = this.regionWeights(x, z);
      const p = w.alpine * 0.5 + w.desert * 0.35 + w.forest * 0.12;
      if (rand() > p) continue;
      const size = R(1.6, w.alpine > 0.5 ? 5 : 3.5);
      if (free(x, z, size / 2, 5)) add('rock', x, z, rand() * Math.PI * 2, { w: size, d: size * R(0.7, 1), h: size * R(0.5, 0.8), tint: w.desert > 0.5 ? 1 : 0 });
    }
  },
});

// ------------------------------------------------------------ Profile helpers
function smoothProfile(out, W, closed, half) {
  const copy = Float32Array.from(out);
  const N = out.length, w = half * 2 + 1;
  for (let i = 0; i < N; i++) {
    let acc = 0;
    for (let k = -half; k <= half; k++) acc += copy[W(i + k)];
    out[i] = acc / w;
  }
}
function clampGrade(out, W, closed, maxStep) {
  const N = out.length;
  const passes = closed ? N * 2 : N - 1;
  for (let i = 0; i < passes; i++) {
    const a = W(i), b = W(i + 1);
    const d = out[b] - out[a];
    if (d > maxStep) out[b] = out[a] + maxStep;
    else if (d < -maxStep) out[b] = out[a] - maxStep;
  }
  if (!closed) for (let i = N - 1; i > 0; i--) {
    const d = out[i - 1] - out[i];
    if (d > maxStep) out[i - 1] = out[i] + maxStep;
    else if (d < -maxStep) out[i - 1] = out[i] - maxStep;
  }
}
