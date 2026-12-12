// Open-world ("Horizon") definition: regions, the road network, and everything
// placed along it. Coordinates are metres; +x is east, +z is south (so the map
// draws z downward). The world is an island about 6 km across, centred on the origin.
//
// Roads are Catmull-Rom control-point lists. Items on roads are placed by `t`,
// the fraction of the road's length from its first point, or by `at`, a point
// the item snaps to on its road (sturdier when a road's shape changes).

export const WORLD_HALF = 3000;   // half-size of the square the island sits in
export const SEA_Z = 2600;        // south superellipse half-size; wobble pushes the actual south coast to z~2670 at x=0 (see COAST/coastDist)
export const SEA_LEVEL = -7;

/**
 * The coastline: a rounded square (superellipse) with these half-sizes, pushed out
 * by low-frequency wobble, a few headlands and pulled in by one bay. See coastDist
 * in world.js. Headlands/bays are { a: angle (atan2(z, x)), w: angular width, d: metres }.
 */
export const COAST = {
  east: 2960, west: 2960, north: 2985, south: SEA_Z, power: 4.6,
  features: [
    { name: 'Lighthouse Point', a: 2.29, w: 0.11, d: 300 },    // south-west headland
    { name: 'Driftwood Head', a: -2.72, w: 0.12, d: 200 },     // west-north-west
    { name: 'Sunset Cape', a: 0.26, w: 0.09, d: 230 },         // east
    { name: 'Crescent Bay', a: -0.79, w: 0.13, d: -330 },      // north-east corner, cut into the land
    { name: 'Gull Spit', a: 1.32, w: 0.05, d: 170 },           // a narrow spit on the south coast
    { name: 'Frost Point', a: -1.78, w: 0.1, d: 240 },         // under the mountains in the north
    { name: 'Seal Cove', a: 2.97, w: 0.07, d: -170 },          // a small cove on the west coast
  ],
};

/** Regions blend by distance from a centre; `grass` is whatever is left over. */
export const REGIONS = [
  { id: 'alpine', name: 'Frostpeak Pass', cx: 0, cz: -2700, r: 1000, soft: 800, lx: 750, lz: -2560 },
  { id: 'forest', name: 'Pinewood Hills', cx: -1900, cz: -1200, r: 950, soft: 650 },
  { id: 'desert', name: 'Red Mesa Flats', cx: 2250, cz: -600, r: 950, soft: 650, lx: 2330, lz: -960 },
  { id: 'city', name: 'Velocity City', cx: 1912, cz: 1712, r: 520, soft: 280, lx: 1912, lz: 1170 },
  { id: 'coast', name: 'Azure Shore', lx: -1500, lz: 2700 },   // z-based, see World.regionWeights
  { id: 'grass', name: 'Meadowvale', lx: -700, lz: 1450 },
];

/**
 * Mountain peaks: Gaussian bumps added to baseHeight in World.baseHeight.
 * Measured nearest-road distances: Frostpeak Summit 35 m (observatory/
 * hiking -- the bump is the summit the road climbs, by design), West Peak
 * 292 m, North Ridge 353 m. Sigma 90-100 m.
 * Frostpeak Summit is the island's highest point and the observatory site.
 */
export const PEAKS = [
  { name: 'Frostpeak Summit', x: 950, z: -2500, amp: 140, sigma: 100 },
  { name: 'North Ridge', x: 700, z: -1900, amp: 120, sigma: 100 },
  { name: 'West Peak', x: -200, z: -1500, amp: 110, sigma: 90 },
];

/**
 * The eight zones of the island (master layout). zoneAt checks them in this
 * order, first match wins; the highway network is not geographic — the car is
 * in it when it is on a highway-kind road (checked first in World.zoneAt).
 * 1 City Center, 2 Residential Outskirts, 3 Industrial Zone, 4 Mountain
 * Region, 5 Countryside, 6 Forest Region, 7 Highway Network, 8 Adventure Zone.
 */
export const ZONES = [
  { id: 'city', name: 'City Center', cx: 1912, cz: 1712, r: 520 },
  { id: 'industrial', name: 'Industrial Zone', cx: 1900, cz: 900, r: 450 },
  { id: 'mountain', name: 'Mountain Region', cx: 0, cz: -2700, r: 1000 },
  { id: 'forest', name: 'Forest Region', cx: -1900, cz: -1200, r: 950 },
  { id: 'adventure', name: 'Adventure Zone', cx: 2250, cz: -600, r: 950 },
  { id: 'residential', name: 'Residential Outskirts', cx: 1912, cz: 1712, r: 950 },
  { id: 'countryside', name: 'Countryside', cx: -1000, cz: 1000, r: 1300 },
];

/**
 * Drivable tunnels: a road stretch through a ridge, built as a tube over the
 * road's samples in horizon.js. at0/at1 are points on the road (the World
 * snaps them to sample indices, so they follow the road if its shape
 * changes); k0/k1 are the equivalent sample indices, kept as fallback.
 * Frostpeak Tunnel is the long one (pass road, ~336 m, rise up to 62 m);
 * Meridian Tunnel is the spine road's northern ridge stretch (~236 m).
 */
export const TUNNELS = [
  { name: 'Frostpeak Tunnel', road: 'pass', k0: 184, k1: 352, at0: [-634, -2053], at1: [-541, -2138] },
  { name: 'Meridian Tunnel', road: 'spine', k0: 2337, k1: 2455, at0: [42, -2279], at1: [-38, -2501] },
];

/**
 * Terrain features carved into baseHeight (World.baseHeight). All deterministic.
 * RIVER: a mountain stream that becomes a river, flowing north to south into
 * the sea at the south coast. LAKES/PONDS: depressions with a water disc at
 * a level derived from the carved floor (feat-water). CANYON: a deep linear cut across Mesa Road (bridged). SWAMP: a
 * marshy lowland. DUNES: rolling sandy hills. QUARRY: a terraced pit.
 * FARMLAND: a rectangle whose ground gets crop-row colouring. HILLS: low
 * rolling Gaussians between the flat land and the mountains.
 */
export const RIVER = {
  name: 'Isle River',
  // extended past the coast road, west of the airport strip, into the sea:
  // ending at (-900, 2300) left the ribbon stopping 408 m inland on dry land
  points: [[300, -2400], [500, -1800], [300, -1200], [0, -600], [-200, 0], [-400, 600], [-600, 1200], [-800, 1800], [-900, 2300], [-1020, 2480], [-1080, 2680]],
  width: 18, depth: 3,
};
export const LAKES = [
  { name: 'Mirror Lake', x: -800, z: 1500, r: 120, depth: 6 },
  { name: 'Hidden Lake', x: -2200, z: -1800, r: 90, depth: 5 },
];
export const PONDS = [
  { name: 'Forest Pond', x: -1500, z: -800, r: 45, depth: 3 },
  { name: 'South Pond', x: 1200, z: 1800, r: 40, depth: 3 },
  { name: 'North Pond', x: 500, z: -1000, r: 38, depth: 3 },
];
export const CANYON = { name: 'Frostpeak Canyon', points: [[1650, -2150], [1800, -1950], [1950, -1750]], width: 60, depth: 25 };
export const SWAMP = { name: 'Azure Marsh', x: -1200, z: 2200, r: 320 };
export const DUNES = { name: 'Red Mesa Dunes', x: 2400, z: -800, r: 420 };
// rolling sand bumps inside the dune field (fixed, deterministic)
export const DUNE_BUMPS = [
  { x: 2300, z: -700, amp: 9, sigma: 150 },
  { x: 2500, z: -950, amp: 11, sigma: 170 },
  { x: 2200, z: -950, amp: 8, sigma: 130 },
  { x: 2550, z: -600, amp: 10, sigma: 160 },
  { x: 2350, z: -1100, amp: 7, sigma: 140 },
  { x: 2450, z: -800, amp: 12, sigma: 180 },
];
export const QUARRY = { name: 'Isle Quarry', x: 2200, z: 400, r: 180, depth: 18 };
export const FARMLAND = { x0: -1400, z0: 700, x1: 200, z1: 1700 };
export const HILLS = [
  { x: -600, z: -1400, amp: 22, sigma: 260 },
  { x: 300, z: -1500, amp: 18, sigma: 240 },
  { x: 900, z: -1200, amp: 20, sigma: 220 },
  { x: -100, z: -1100, amp: 15, sigma: 280 },
];
/** Railway line across the island (tracks only in this batch). */
export const RAILWAY = {
  points: [[-2600, 1400], [-2000, 1100], [-1200, 900], [-400, 700], [400, 600], [1200, 700], [1900, 900], [2400, 700], [2700, 400]],
};
export const RAILWAY_STATION = { name: 'Velocity Central Station', x: 1200, z: 700 };
export const FREIGHT_YARD = { name: 'Isle Freight Yard', x: 1900, z: 900 };

const RING_R = 1750;
function ring(n = 20) {
  const pts = [];
  for (let i = 0; i < n; i++) {
    const a = Math.PI / 2 + (i / n) * Math.PI * 2;  // start at the south point (0, +R)
    const r = RING_R + 140 * Math.sin(a * 3 + 0.6) + 70 * Math.sin(a * 5 - 1.1);
    pts.push([Math.round(Math.cos(a) * r), Math.round(Math.sin(a) * r)]);
  }
  return pts;
}

// ------------------------------------------------------------------ Velocity City
// Six north-south and six east-west streets on uneven spacing, every crossing
// nudged a little so blocks are not perfect squares, two streets that stop short
// and curve into each other, and six ways in and out. Deterministic, so the map never changes.
const CITY_COLS = [1500, 1655, 1830, 1990, 2170, 2325];   // x of the north-south streets
const CITY_ROWS = [1300, 1462, 1630, 1790, 1962, 2125];   // z of the east-west streets
export const CITY = {
  x0: CITY_COLS[0], z0: CITY_ROWS[0], x1: CITY_COLS[5], z1: CITY_ROWS[5],
  cx: (CITY_COLS[0] + CITY_COLS[5]) / 2, cz: (CITY_ROWS[0] + CITY_ROWS[5]) / 2,
};

/** How far past the outer streets the city's buildings carry on (the outskirts: one row). */
export const CITY_OUTSKIRTS = 60;
/** Blocks (by their north-west crossing, column i / row j) with a small tree-lined square in the middle. */
export const CITY_PLAZAS = [[1, 1], [3, 0], [4, 4]];

function cityRand(i, j, k) {
  let h = Math.imul(i * 73856093 ^ j * 19349663 ^ k * 83492791, 0x5bd1e995);
  h ^= h >>> 13; h = Math.imul(h, 0x5bd1e995); h ^= h >>> 15;
  return ((h >>> 0) / 4294967296) * 2 - 1;
}
/** A street crossing, nudged up to ~24 m (less on the outer streets so the city keeps its shape). */
function node(i, j) {
  const edge = i === 0 || i === 5 || j === 0 || j === 5;
  const k = edge ? 12 : 24;
  return [Math.round(CITY_COLS[i] + cityRand(i, j, 1) * k), Math.round(CITY_ROWS[j] + cityRand(i, j, 2) * k)];
}
export const cityNode = node;
const off = (p, dx, dz) => [p[0] + dx, p[1] + dz];
/** A cubic Bézier from p0 to p3 (pulled toward p1, p2), as a function of t in [0, 1]. */
const bezier = (p0, p1, p2, p3) => (t) => {
  const u = 1 - t, b0 = u * u * u, b1 = 3 * u * u * t, b2 = 3 * u * t * t, b3 = t * t * t;
  return [0, 1].map(c => Math.round(b0 * p0[c] + b1 * p1[c] + b2 * p2[c] + b3 * p3[c]));
};

function cityStreets() {
  const NS = ['Harbour St', 'Festival Ave', 'Velocity Blvd', 'North Gate Rd', 'Dock Lane', 'Skyline Dr'];
  const EW = ['Grand Avenue', 'Market St', 'Union St', 'Harbour Road', 'Beacon St', 'Cannery Row'];
  // Festival Ave and Beacon St stop short and sweep into each other: one quarter-ellipse
  // arc from Festival Ave heading south to Beacon St heading east, each street taking
  // half, so they meet mid-bend
  const S = node(1, 3), E = node(2, 4);
  const kx = 0.55 * (E[0] - S[0]), kz = 0.55 * (E[1] - S[1]);   // 0.55: a near-circular bend
  const arc = bezier(S, off(S, 0, kz), off(E, -kx, 0), E);
  const arcFestival = [0.125, 0.25, 0.375, 0.5].map(arc);
  const arcBeacon = [0.5, 0.625, 0.75, 0.875].map(arc);
  // Three outer corners are rounded (Harbour St meets Grand Avenue square on, in the north-west,
  // where Grand Avenue runs on west): a quarter-circle from CORNER_R before the crossing
  // (travelling dIn) to CORNER_R after it (travelling dOut). Where both streets end at the
  // corner they share it, half each.
  const CORNER_R = 60;
  const corner = (c, dIn, dOut) => {
    const k = 0.55 * CORNER_R;
    const p0 = off(c, -dIn[0] * CORNER_R, -dIn[1] * CORNER_R), p3 = off(c, dOut[0] * CORNER_R, dOut[1] * CORNER_R);
    return bezier(p0, off(p0, dIn[0] * k, dIn[1] * k), off(p3, -dOut[0] * k, -dOut[1] * k), p3);
  };
  const ne = corner(node(5, 0), [1, 0], [0, 1]);    // Grand Avenue into Skyline Dr
  const sw = corner(node(0, 5), [0, 1], [1, 0]);    // Harbour St into Cannery Row
  const se = corner(node(5, 5), [1, 0], [0, -1]);   // Cannery Row into Skyline Dr
  const firstHalf = [0, 0.25, 0.5], secondHalf = [0.5, 0.75, 1];
  // ends that meet another street's end (not snapped onto a nearby road)
  const freeEnds = { ns0: ['end'], ns1: ['end'], ns5: ['start', 'end'], ew0: ['end'], ew4: ['start'], ew5: ['start', 'end'] };
  // which rows / columns each street spans
  const nsSpan = [[0, 5], [0, 3], [0, 5], [0, 5], [1, 5], [0, 5]];
  const ewSpan = [[0, 5], [0, 5], [0, 3], [0, 5], [2, 5], [0, 5]];   // Union St stops at North Gate Rd
  const out = [];
  for (let i = 0; i < 6; i++) {
    const [a, b] = nsSpan[i];
    const pts = [];
    for (let j = a; j <= b; j++) pts.push(node(i, j));
    // the outer streets carry on a little past the corners so the corners meet cleanly
    if (a === 0) pts.unshift(off(pts[0], 0, -26)); else pts.unshift(off(pts[0], 0, -8));
    if (b === 5) pts.push(off(pts[pts.length - 1], 0, 26)); else pts.push(off(pts[pts.length - 1], 0, 8));
    if (i === 3) pts.splice(pts.length - 1, 1, [node(2, 5)[0] + 35, 2300]);                         // south to the coast highway
    if (i === 3) pts.splice(0, 1, [1755, 834], [1905, 960], off(node(3, 0), -22, -160));                 // north out to the ring road, meeting Sunflower Lane
    if (i === 1) pts.splice(pts.length - 1, 1, ...arcFestival);                                            // curves round into Beacon St
    if (i === 0) pts.splice(pts.length - 2, 2, ...firstHalf.map(sw));                                      // rounded south-west corner
    if (i === 5) pts.splice(0, 2, ...secondHalf.map(ne));                                                  // rounded north-east corner
    if (i === 5) pts.splice(pts.length - 2, 2, ...secondHalf.map(se).reverse());                           // rounded south-east corner
    out.push({ id: `st-ns${i}`, name: NS[i], kind: 'street', width: 13, points: pts, ...(freeEnds[`ns${i}`] && { freeEnds: freeEnds[`ns${i}`] }) });
  }
  for (let j = 0; j < 6; j++) {
    const [a, b] = ewSpan[j];
    const pts = [];
    for (let i = a; i <= b; i++) pts.push(node(i, j));
    if (a === 0) pts.unshift(off(pts[0], -26, 0)); else pts.unshift(off(pts[0], -8, 0));
    if (b === 5) pts.push(off(pts[pts.length - 1], 26, 0)); else pts.push(off(pts[pts.length - 1], 8, 0));
    if (j === 0) pts.splice(0, 1, [1262, 1290], off(node(0, 0), -110, -4));        // west to the ring road
    if (j === 4) pts.splice(pts.length - 1, 1, off(node(5, 4), 160, -6), [2694, node(5, 4)[1] - 4]);  // east to the coast highway
    if (j === 3) pts.splice(0, 1, [180, 1958], [430, 1965], [820, 1935], [1250, 1830]);                   // west across the farms to Meridian Road
    if (j === 4) pts.splice(0, 1, ...arcBeacon);                                                           // curves round into Festival Ave
    if (j === 0) pts.splice(pts.length - 2, 2, ...firstHalf.map(ne));                                      // rounded north-east corner
    if (j === 5) pts.splice(0, 2, ...secondHalf.map(sw));                                                  // rounded south-west corner
    if (j === 5) pts.splice(pts.length - 2, 2, ...firstHalf.map(se));                                      // rounded south-east corner
    // Harbour Road runs dead straight from Velocity Blvd to North Gate Rd
    const straight = j === 3 ? [pts.findIndex(p => p[0] === node(2, 3)[0] && p[1] === node(2, 3)[1])] : undefined;
    out.push({ id: `st-ew${j}`, name: EW[j], kind: 'street', width: 13, points: pts, ...(freeEnds[`ew${j}`] && { freeEnds: freeEnds[`ew${j}`] }), ...(straight && { straight }) });
  }
  // Harbour Road forks at North Gate Rd: the main road stops at Skyline Dr, this branch
  // heads north-east across Skyline Dr to Shoreline Highway
  out.push({ id: 'st-harbour-n', name: 'Harbour Road North', kind: 'street', width: 13, points: [node(3, 3), [2085, 1680], [2180, 1628], [2337, 1581], [2730, 1430]] });
  return out;
}

/**
 * kind: highway (wide, dual carriageway look) | road (two-lane) | lane (narrow
 * country road) | dirt (gravel trail, no markings) | street (city, kerbs).
 * freeEnds: ['start' | 'end'] ends that join another road's end and must not be
 * snapped onto a nearby road (see World._snapEndpoints).
 * straight: segments (by the index of their first point) drawn as a straight line
 * instead of curving through the neighbouring points.
 */
export const ROADS = [
  { id: 'ring', name: 'Horizon Ring', kind: 'highway', width: 20, closed: true, points: ring() },
  // leaves the ring in the west, runs down the west coast, along the south shore
  // past the city and back up the east side to the ring
  { id: 'coast', name: 'Shoreline Highway', kind: 'highway', width: 18,
    points: [[-1730, 595], [-2150, 720], [-2560, 980], [-2740, 1450], [-2680, 1960], [-2380, 2250], [-1800, 2340], [-1200, 2250],
      [-600, 2320], [0, 2270], [600, 2330], [1200, 2280], [1800, 2310], [2380, 2240], [2690, 1960], [2730, 1420], [2560, 920], [2220, 560], [1840, 420]] },
  { id: 'spine', name: 'Meridian Road', kind: 'road', width: 14,
    points: [[40, 2275], [230, 1690], [120, 900], [-120, 0], [-60, -900], [150, -1760], [0, -2400], [-150, -2715]] },
  { id: 'ew', name: 'Old Valley Road', kind: 'road', width: 14,
    points: [[-2560, 255], [-2300, 320], [-1750, 180], [-1200, 100], [-400, -100], [400, 200], [1200, 50], [1750, -150], [2300, -250], [2560, -430]] },
  { id: 'trail', name: 'Pinewood Trail', kind: 'dirt', width: 9,
    points: [[-2500, -2300], [-2250, -2050], [-2000, -1700], [-1700, -1900], [-1500, -1550], [-1250, -1350], [-1400, -950], [-1100, -650], [-900, -350], [-760, -120], [-700, 180]] },
  { id: 'canyongate', name: 'Canyon Gate Road', kind: 'road', width: 14,
    points: [[2000, -195], [2045, -310], [2080, -420]] },
  { id: 'pass', name: 'Frostpeak Pass', kind: 'lane', width: 10,
    points: [[-700, -1800], [-760, -2020], [-430, -2090], [-800, -2250], [-380, -2450], [-760, -2650], [-350, -2780], [-120, -2700], [150, -2620], [420, -2420], [600, -2250]] },
  { id: 'canyon', name: 'Canyon Loop', kind: 'road', width: 14, closed: true,
    points: [[2080, -420], [2350, -650], [2620, -470], [2720, -960], [2550, -1350], [2050, -1500], [1950, -1150], [1900, -700]] },
  { id: 'farm1', name: 'Orchard Lane', kind: 'lane', width: 11,
    points: [[-1400, 1060], [-1200, 980], [-800, 1120], [-300, 820], [100, 900]] },
  // a few wide, easy bends between the farms; straight where it crosses the ring
  { id: 'farm2', name: 'Millbrook Lane', kind: 'lane', width: 11,
    points: [[-1760, -20], [-1540, 300], [-1500, 620], [-1230, 980], [-1120, 1280], [-1010, 1530], [-900, 1800], [-860, 2080], [-700, 2320]] },
  { id: 'hilltop', name: 'Ridge Road', kind: 'lane', width: 10,
    points: [[880, -1520], [620, -1120], [900, -720], [1250, -450], [1450, -45]] },
  { id: 'dunes', name: 'Dune Track', kind: 'dirt', width: 10,
    points: [[2300, -250], [2500, 200], [2700, 450], [2640, 760], [2560, 905]] },
  // a long country lane up the west side: coast highway → forest → over to the pass
  { id: 'timber', name: 'Timberline Road', kind: 'lane', width: 10,
    points: [[-2525, 985], [-2500, 650], [-2580, 250], [-2650, -400], [-2550, -1100], [-2720, -1700],
      [-2500, -2300], [-2150, -2560], [-1650, -2620], [-1250, -2420], [-800, -2250]] },
  // over the top of the map from the mountains to the desert
  { id: 'mesa', name: 'Mesa Road', kind: 'road', width: 14,
    points: [[100, -2150], [600, -2250], [1200, -2150], [1800, -1950], [2300, -1700], [2550, -1350]] },
  { id: 'sunflower', name: 'Sunflower Lane', kind: 'lane', width: 11,
    points: [[180, 1300], [600, 1150], [950, 800], [1250, 700], [1755, 834]] },   // meets North Gate Rd on the ring
  { id: 'quarry', name: 'Quarry Track', kind: 'dirt', width: 9,
    points: [[-85, -500], [-450, -650], [-800, -1000], [-1250, -1350]] },
  // Four more dirt trails in the open world, each joining the road network at
  // both ends so the player can drive from asphalt onto dirt and back without
  // crossing open country. Dirt kind (width 8): the road pipeline smooths the
  // terrain along them, renders a dirt strip and draws them tan on the maps,
  // like the three existing trails. Routes stay on open ground, clear of the
  // city, the garages and all buildings (the city builder already keeps every
  // building a pavement's width off every road, trails included).
  { id: 'meadow', name: 'Shore Meadow Trail', kind: 'dirt', width: 8,
    points: [[-1010, 1530], [-1350, 1700], [-1600, 1950], [-1750, 2200], [-1800, 2340]] },
  { id: 'canyonview', name: 'Canyon View Trail', kind: 'dirt', width: 8,
    points: [[900, -720], [1250, -780], [1600, -720], [1900, -700]] },
  { id: 'desertwash', name: 'Desert Wash Trail', kind: 'dirt', width: 8,
    points: [[2050, -1500], [2200, -1150], [2150, -750], [2080, -420]] },
  { id: 'orchard', name: 'Orchard Trail', kind: 'dirt', width: 8,
    points: [[-300, 820], [0, 1000], [100, 1180], [180, 1300]] },
  // Velocity Highway: the long corner-to-corner highway, south-west to
  // north-east, 2 lanes each way (kind highway already renders four lanes
  // with a yellow centre and gold on the map). Width 24, wider than the
  // Horizon Ring (20) and Shoreline Highway (18). It starts on the coast
  // road in the south-west and ends on Mesa Road in the north-east, passing
  // north of the city (700 m clear of the city block) and west of Red Mesa
  // Tuning (~210 m). Junctions: coast, ring (south-west), Millbrook Lane,
  // Meridian Road, ring (east), Mesa Road.
  { id: 'velocityhwy', name: 'Velocity Highway', kind: 'highway', width: 24,
    points: [[-2380, 2250], [-1900, 2050], [-1200, 1950], [-700, 1600], [-400, 1100], [0, 500],
      [800, 300], [1500, 600], [1900, 200], [1950, -300], [2100, -900], [2400, -1200], [2550, -1350]] },
  // Observatory Road: a winding mountain lane from Mesa Road up to the
  // viewpoint below Frostpeak Summit (the observatory site). Starts exactly
  // on Mesa Road; the road pipeline's 10% grade clamp keeps it passable.
  { id: 'observatory', name: 'Observatory Road', kind: 'lane', width: 9,
    points: [[900, -2200], [700, -2270], [950, -2330], [750, -2400], [950, -2460], [900, -2440]] },
  // City Bypass: loops around the city's west and north sides, coast road to
  // the ring, so through traffic need not enter the city. Meets the highway
  // and Sunflower Lane on the way. The middle two points sit EAST of the
  // dealer's forecourt: the bypass used to cross Grand Avenue at x~1375,
  // straight through the Velocity Motors forecourt (1373,1301), which broke
  // _placeGarages' dealer search (no quiet flat stretch with room left).
  // It now crosses at x~1527, 180 m east of the dealer.
  { id: 'bypass', name: 'City Bypass', kind: 'road', width: 14,
    points: [[1200, 2280], [1300, 1900], [1500, 1500], [1550, 1100], [1500, 800], [1700, 500], [1650, 0], [1589, -516]] },
  // Dirt roads (actual roads, smoother than the off-road trails, with a road
  // line on the map): a farm road from the village to the coast, and a quarry
  // road from the industrial zone through the quarry to Canyon Gate Road.
  { id: 'farmroad', name: 'Farm Road', kind: 'dirt', width: 10,
    points: [[-600, 900], [-900, 1200], [-1200, 1600], [-1400, 2000], [-1500, 2295]] },
  { id: 'quarryroad', name: 'Quarry Road', kind: 'dirt', width: 10,
    points: [[1900, 900], [2100, 700], [2200, 400], [2250, 100], [2200, -200], [2080, -420]] },
  // Village streets: two narrow lanes through the village at (-600, 900).
  { id: 'villagemain', name: 'Village Main Street', kind: 'lane', width: 8,
    points: [[-750, 900], [-600, 900], [-450, 900]] },
  { id: 'villagecross', name: 'Village Cross Street', kind: 'lane', width: 8,
    points: [[-600, 750], [-600, 900], [-600, 1050]] },
  // Forest trails: three dirt trails through Pinewood Hills, each joining the
  // road network at both ends.
  { id: 'forestnorth', name: 'Forest North Trail', kind: 'dirt', width: 8,
    points: [[-2500, 650], [-2200, 300], [-1900, 0], [-1700, -300], [-1500, -600], [-1250, -1350]] },
  { id: 'foresteast', name: 'Forest East Trail', kind: 'dirt', width: 8,
    points: [[-1100, -650], [-1500, -1000], [-1900, -1400], [-2200, -1800], [-2400, -2100], [-2500, -2300]] },
  { id: 'forestlink', name: 'Forest Link Trail', kind: 'dirt', width: 8,
    points: [[-1700, -300], [-1800, -700], [-1900, -1100], [-2000, -1500], [-2100, -1800]] },
  // Adventure-zone tracks: a tight karting loop and a dirt bike loop (both
  // closed), an ATV trail in the forest, and a hiking trail to the summit.
  { id: 'karting', name: 'Isle Karting Circuit', kind: 'lane', width: 9, closed: true,
    points: [[2000, -400], [2100, -300], [2150, -400], [2100, -500], [2000, -550], [1900, -500], [1850, -400], [1900, -300]] },
  { id: 'dirtbike', name: 'Dirt Bike Loop', kind: 'dirt', width: 8, closed: true,
    points: [[2400, -1000], [2500, -900], [2550, -1000], [2500, -1100], [2400, -1150], [2300, -1100], [2250, -1000], [2300, -900]] },
  { id: 'atv', name: 'ATV Trail', kind: 'dirt', width: 7,
    points: [[-1900, 0], [-2000, -300], [-1800, -600], [-1900, -900], [-1700, -1100], [-1500, -900]] },
  { id: 'hiking', name: 'Summit Hiking Trail', kind: 'dirt', width: 6,
    points: [[1200, -2150], [1100, -2300], [1000, -2400], [950, -2500]] },
  // Airport access road: the airport sits on the flat south-coast strip
  // (z 2500), 120 m south of the coast road; this lane joins the two.
  // freeEnds ['end']: the airport end must stay at the terminal, not snap
  // back to the coast road (it is within the 230 m snap radius of it).
  { id: 'airportroad', name: 'Airport Road', kind: 'lane', width: 8, freeEnds: ['end'],
    points: [[-739, 2309], [-700, 2500]] },
  // Interchange ramps: a diamond where Velocity Highway crosses the ring
  // (crossing at about (1798, 302)). The highway passes over the ring on a
  // bridge (flyover span, see World); the four ramps connect at ground level.
  // The ramp highway ends are 280 m / 326 m from the crossing, outside the
  // flyover's ramp zone, so they meet the highway at its natural height.
  { id: 'rampsw', name: 'Interchange Ramp SW', kind: 'lane', width: 9,
    points: [[1600, 500], [1700, 490], [1818, 500]] },
  { id: 'rampse', name: 'Interchange Ramp SE', kind: 'lane', width: 9,
    points: [[1920, 0], [1880, 250], [1818, 500]] },
  { id: 'rampne', name: 'Interchange Ramp NE', kind: 'lane', width: 9,
    points: [[1920, 0], [1850, 100], [1777, 100]] },
  { id: 'rampnw', name: 'Interchange Ramp NW', kind: 'lane', width: 9,
    points: [[1600, 500], [1650, 300], [1750, 150], [1777, 100]] },
  ...cityStreets(),
];

/** Event markers: each existing circuit/stage lives somewhere in the world. */
export const EVENTS = [
  { id: 'sunrise', road: 'ring', t: 0.06, side: 1, laps: 2, ai: 6 },
  { id: 'coastal', road: 'coast', at: [-1650, 2310], side: -1, laps: 2, ai: 6 },
  { id: 'harbor', road: 'coast', at: [1300, 2285], side: -1, laps: 3, ai: 6 },
  { id: 'desert', road: 'canyon', t: 0.3, side: 1, laps: 2, ai: 6 },
  { id: 'canyon', road: 'canyon', t: 0.68, side: -1, laps: 2, ai: 6 },
  { id: 'alpine', road: 'pass', t: 0.12, side: 1, laps: 2, ai: 6 },
  { id: 'pinecrest', road: 'trail', t: 0.33, side: 1, laps: 2, ai: 6 },
  { id: 'neon', road: 'st-ns3', at: [1990, 1710], side: 1, laps: 3, ai: 6 },
  { id: 'silverstone', road: 'ew', at: [-1450, 140], side: -1, laps: 2, ai: 8 },
  { id: 'monza', road: 'ring', t: 0.62, side: 1, laps: 2, ai: 8 },
  { id: 'spa', road: 'trail', t: 0.62, side: -1, laps: 2, ai: 8 },
  { id: 'interlagos', road: 'farm1', t: 0.5, side: 1, laps: 2, ai: 8 },
  { id: 'redbull', road: 'spine', at: [190, 1500], side: -1, laps: 2, ai: 8 },
  { id: 'bahrain', road: 'ew', at: [1100, 75], side: 1, laps: 2, ai: 8 },
  { id: 'cota', road: 'hilltop', t: 0.5, side: 1, laps: 2, ai: 8 },
  { id: 'zandvoort', road: 'coast', at: [-2725, 1700], side: -1, laps: 2, ai: 8 },
  { id: 'summit', road: 'pass', at: [-560, -2700], side: 1, laps: 1, ai: 5 },
  { id: 'coastroad', road: 'coast', at: [-330, 2290], side: -1, laps: 1, ai: 5 },
  { id: 'dunes', road: 'dunes', at: [2560, 260], side: 1, laps: 1, ai: 5 },
  { id: 'forestrally', road: 'trail', t: 0.1, side: -1, laps: 1, ai: 5 },
  // Dirt rally events: Farm Road as a point-to-point stage, the closed
  // Dirt Bike Loop as a one-lap circuit (definitions in tracks.js).
  { id: 'farmrally', road: 'farmroad', t: 0.1, side: 1, laps: 1, ai: 5 },
  { id: 'bikerally', road: 'dirtbike', t: 0.1, side: 1, laps: 1, ai: 5 },
];

/**
 * Championships live in the world: each series (data.js SERIES) has a venue on a road.
 * `at` is where to look; the venue moves along the road to a quiet stretch (clear of
 * junctions and other markers).
 */
export const CHAMPIONSHIPS = [
  { series: 'rookie', road: 'farm2', at: [-1000, 1550] },
  { series: 'pro', road: 'canyon', at: [2700, -760] },
  { series: 'gp', road: 'timber', at: [-2580, -1050] },   // Timberline Road, deep in Pinewood Hills
  { series: 'legends', road: 'mesa', at: [1500, -2050] },
];

/**
 * Garages on the island. Festival HQ (your cars: switch, paint, upgrade) sits just
 * past the festival start; the dealership only sells cars, the tuning shops only upgrade.
 * Like the championship venues, each moves along its road to a quiet stretch with room
 * for the building beside it. `side` (1: left of the road's direction, -1: right) keeps
 * a garage on that side; without it, whichever side has room.
 */
export const GARAGES = [
  { id: 'hq', type: 'hq', name: 'Festival HQ' },
  { id: 'dealer', type: 'dealer', name: 'Velocity Motors', road: 'st-ew0', at: [1345, 1296], side: -1 },   // south of Grand Avenue
  { id: 'tune-mesa', type: 'tuning', name: 'Red Mesa Tuning', road: 'ew', at: [2150, -230] },
  { id: 'tune-coast', type: 'tuning', name: 'Shoreline Tuning', road: 'coast', at: [-1450, 2280] },
];

/** Speed traps: a camera gantry; the star rating is by the speed through it. Thresholds are km/h for 1/2/3 stars. */
export const TRAPS = [
  { id: 'trap-ring-s', road: 'ring', t: 0.18, stars: [130, 180, 220] },
  { id: 'trap-ring-w', road: 'ring', t: 0.4, stars: [130, 180, 220] },
  { id: 'trap-ring-n', road: 'ring', t: 0.7, stars: [130, 180, 220] },
  { id: 'trap-ring-e', road: 'ring', t: 0.9, stars: [130, 180, 220] },
  { id: 'trap-coast-w', road: 'coast', at: [-830, 2300], stars: [130, 180, 220] },
  { id: 'trap-coast-e', road: 'coast', at: [700, 2320], stars: [130, 180, 220] },
  { id: 'trap-spine', road: 'spine', at: [160, 1100], stars: [110, 150, 190] },
  { id: 'trap-valley', road: 'ew', at: [0, 30], stars: [110, 150, 190] },
  { id: 'trap-canyon', road: 'canyon', t: 0.15, stars: [110, 150, 190] },
  { id: 'trap-city', road: 'st-ew2', at: [1745, 1630], stars: [85, 115, 150] },
];

/** Drift zones: score accumulates while sliding between the two signs. Star thresholds are per 100 m of zone. */
const DRIFT_STARS = [700, 2000, 4000];
export const DRIFTS = [
  { id: 'drift-pass', road: 'pass', at0: [-600, -2330], at1: [-650, -2600], stars: DRIFT_STARS, perHundred: true },
  { id: 'drift-trail', road: 'trail', at0: [-1700, -1900], at1: [-1460, -1510], stars: DRIFT_STARS, perHundred: true },
  { id: 'drift-canyon', road: 'canyon', t0: 0.78, t1: 0.92, stars: DRIFT_STARS, perHundred: true },
  { id: 'drift-mill', road: 'farm2', at0: [-1560, 320], at1: [-1330, 780], stars: DRIFT_STARS, perHundred: true },
  { id: 'drift-ridge', road: 'hilltop', t0: 0.2, t1: 0.36, stars: DRIFT_STARS, perHundred: true },
  { id: 'drift-festival', road: 'st-ns1', at0: [1650, 1738], at1: [1706, 1889], stars: DRIFT_STARS, perHundred: true },   // the bend into Beacon St
  { id: 'drift-dunes', road: 'dunes', at0: [2620, 380], at1: [2650, 700], stars: DRIFT_STARS, perHundred: true },
];

/** Speed zones: average speed between the two signs. Thresholds in km/h. */
export const SPEEDZONES = [
  { id: 'zone-coast', road: 'coast', at0: [2725, 1800], at1: [2650, 1100], stars: [110, 150, 185] },
  { id: 'zone-ring', road: 'ring', t0: 0.25, t1: 0.32, stars: [110, 150, 185] },
  { id: 'zone-valley', road: 'ew', at0: [-2250, 310], at1: [-1850, 210], stars: [95, 130, 165] },
  { id: 'zone-spine', road: 'spine', at0: [-75, -580], at1: [-20, -1050], stars: [95, 130, 165] },
];

export const BOARD_COUNT = 40;
export const BOARD_XP = 250;

// PERF: levelForXp and EVENT_PRIZE live in data.js now (moved verbatim);
// re-exported here so the world code keeps importing them from here.
export { levelForXp, EVENT_PRIZE } from './data.js';
