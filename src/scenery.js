import * as THREE from 'three';
import { addVegetation } from './nature.js';
import { addMintSceneryForTrack } from './mintscenery.js';
import { mergeByMaterial } from './carkit.js';
import { addBandAttributes, bandMaterial, bandColors, loopCycle } from './bands.js';

// Deterministic pseudo-random so the scenery is the same every time.
function mulberry32(a) {
  return function () {
    a |= 0; a = a + 0x6D2B79F5 | 0;
    let t = Math.imul(a ^ a >>> 15, 1 | a);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}

export function buildScenery(track, quality = 'high') {
  const g = new THREE.Group();
  if (!track?.samples?.length || !track.bounds || !track.theme) return g;   // no samples: nothing safe to build (C27)
  const th = track.theme;
  const rand = mulberry32(track.def.id.length * 7919 + track.count);
  const highQ = quality !== 'low';
  const b = track.bounds;
  const cx = (b.minX + b.maxX) / 2, cz = (b.minZ + b.maxZ) / 2;
  const extent = Math.max(b.maxX - b.minX, b.maxZ - b.minZ);

  // Terrain: a height-mapped ground that hugs the road and rolls away from it, in flat
  // colour with light and dark bands across the track near the road (see bands.js)
  const terrainSize = extent + 1100;
  const cellsN = Math.min(highQ ? 420 : 200, Math.round(terrainSize / (highQ ? 9 : 20)));   // low: far fewer per-vertex height/nearest calls on phones
  const terrainGeo = new THREE.PlaneGeometry(terrainSize, terrainSize, cellsN, cellsN);
  terrainGeo.rotateX(-Math.PI / 2);
  const tp = terrainGeo.attributes.position;
  for (let i = 0; i < tp.count; i++) {
    const x = tp.getX(i) + cx, z = tp.getZ(i) + cz;
    tp.setY(i, track.terrainHeight(x, z));
  }
  terrainGeo.computeVertexNormals();
  const cycle = track.open ? 48 : loopCycle(track.length);
  addBandAttributes(terrainGeo, (x, z) => { const n = track.nearestGlobal(x, z); return { s: (n.idx >= 0 ? n.idx : 0) * track.spacing, dist: n.dist, cycle }; }, cx, cz);
  const terrain = new THREE.Mesh(terrainGeo, bandMaterial(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 1, metalness: 0 }), { colors: bandColors(th.ground) }));
  terrain.position.set(cx, 0, cz);
  terrain.receiveShadow = true;
  g.add(terrain);
  // Far ground so the horizon never shows the void
  const far = new THREE.Mesh(new THREE.PlaneGeometry(6000, 6000), new THREE.MeshStandardMaterial({ color: th.ground, roughness: 1 }));
  far.rotation.x = -Math.PI / 2;
  far.position.set(cx, Math.min(0, track.minHeight) - (th.hills || 8) - 6, cz);
  g.add(far);
  const hAt = (x, z) => track.terrainHeight(x, z);

  // Water for coastal
  if (th.water != null) {
    const water = new THREE.Mesh(
      new THREE.PlaneGeometry(3000, 1400),
      new THREE.MeshStandardMaterial({ color: th.water, roughness: 0.15, metalness: 0.4, transparent: true, opacity: 0.92 })
    );
    water.rotation.x = -Math.PI / 2;
    water.position.set(cx, track.seaLevel, b.maxZ + 780);
    g.add(water);
  }

  const farFromTrack = (x, z, margin) => track.nearestGlobal(x, z).dist > margin;

  // Grandstand placement first (W10-2): the water flip is decided before
  // vegetation and buildings, so both avoid the stand that will actually be
  // built (the old building check used the pre-flip centre), and mint props
  // get the same footprint exclusion below.
  const s0 = track.samples[0];
  let standSide = -1; // right side of the track
  if (th.water != null && s0.p.z + s0.n.z * standSide * (s0.wall + 12) > b.maxZ + 60) standSide = 1;   // keep it out of the water (C26)
  const standCx = s0.p.x + s0.n.x * standSide * (s0.wall + 12);
  const standCz = s0.p.z + s0.n.z * standSide * (s0.wall + 12);
  const standRot = s0.heading + Math.PI / 2 * standSide;
  // Footprint in stand-local coords: base 60x26 centred z=5, roof 62 wide.
  const inStand = (x, z) => {
    const dx = x - standCx, dz = z - standCz;
    const lx = dx * Math.cos(standRot) - dz * Math.sin(standRot);
    const lz = dx * Math.sin(standRot) + dz * Math.cos(standRot);
    return Math.abs(lx) <= 32 && lz >= -10 && lz <= 20;
  };

  // Trees, bushes and boulders: scattered over the land, plus a band along the
  // roadside where they frame the view
  const vegCells = new Set();   // 20 m grid of planted positions, for building overlap checks (C26)
  const noteVeg = (list) => { for (const [x, z] of list) vegCells.add(`${Math.floor(x / 20)},${Math.floor(z / 20)}`); };
  if (th.biome) {
    const area = (extent + 500) * (extent + 500) / (1500 * 1500);
    const count = Math.round(Math.min(1600, Math.max(200, (highQ ? 420 : 160) * area)));
    const ok = (x, z, margin) => farFromTrack(x, z, margin) && !(th.water != null && z > b.maxZ + 60);
    const positions = [];
    let tries = 0;
    while (positions.length < count && tries < count * 20) {
      tries++;
      const x = cx + (rand() - 0.5) * (extent + 500);
      const z = cz + (rand() - 0.5) * (extent + 500);
      if (!ok(x, z, track.wallOffset + 7 + rand() * 12)) continue;
      positions.push([x, z, 0.8 + rand() * 0.6, rand() * Math.PI * 2, hAt(x, z)]);
    }
    // roadside: every few metres pick a side and plant just beyond the wall
    const roadside = [], under = [];
    const every = highQ ? 9 : 16;
    for (let i = 0; i < track.count; i += every) {
      const s = track.samples[i];
      for (const sd of [-1, 1]) {
        const r = rand();
        const tree = r < 0.36;
        if (!tree && r > 0.7) continue;
        // trees stand clear of the wall (crowns may lean over it); bushes and rocks can sit right behind it
        const off = s.wall + (tree ? 6.5 : 2.5) + rand() * 9;
        const x = s.p.x + s.n.x * sd * off, z = s.p.z + s.n.z * sd * off;
        const near = track.nearestGlobal(x, z);
        const wall = track.samples[near.idx]?.wall ?? track.wallOffset;
        if (near.dist < wall + (tree ? 5.5 : 1.8)) continue;   // too close to another part of the track
        if (th.water != null && z > b.maxZ + 60) continue;
        (tree ? roadside : under).push([x, z, (tree ? 0.85 : 0.8) + rand() * (tree ? 0.55 : 0.9), rand() * Math.PI * 2, hAt(x, z)]);
      }
    }
    // No trees through the grandstand (W10-2). Filtered after generation,
    // so the seeded rand() stream (and everything built from it later) is
    // unchanged; only the few plants inside the footprint are dropped.
    const clearStand = (list) => list.filter(([x, z]) => !inStand(x, z));
    const vegPos = clearStand(positions), vegRoad = clearStand(roadside), vegUnder = clearStand(under);
    noteVeg(vegPos); noteVeg(vegRoad); noteVeg(vegUnder);
    addVegetation(g, th.biome, vegPos.concat(vegRoad), highQ, 'trees');
    addVegetation(g, th.biome, vegUnder, highQ, 'under');
  }

  // Buildings for city theme (standCx/standCz computed above, post-flip)
  if (th.buildings) {
    const boxes = [];
    let tries = 0;
    while (boxes.length < Math.round(Math.min(400, (highQ ? 140 : 60) * Math.max(1, (extent + 500) * (extent + 500) / (1500 * 1500)))) && tries < 6000) {
      tries++;
      const x = cx + (rand() - 0.5) * (extent + 420);
      const z = cz + (rand() - 0.5) * (extent + 420);
      const w = 14 + rand() * 22, d = 14 + rand() * 22;
      if (!farFromTrack(x, z, track.wallOffset + Math.max(w, d) * 0.75 + 4)) continue;
      if (boxes.some(o => Math.abs(o.x - x) < (o.w + w) / 2 + 3 && Math.abs(o.z - z) < (o.d + d) / 2 + 3)) continue;
      if (th.water != null && z + d / 2 > b.maxZ + 60) continue;   // no towers in the water band (C26)
      if (Math.hypot(x - standCx, z - standCz) < Math.max(w, d) / 2 + 36) continue;   // clear of the grandstand
      let vegHit = false;
      for (let gx = Math.floor((x - w / 2) / 20); gx <= Math.floor((x + w / 2) / 20) && !vegHit; gx++)
        for (let gz = Math.floor((z - d / 2) / 20); gz <= Math.floor((z + d / 2) / 20); gz++)
          if (vegCells.has(`${gx},${gz}`)) { vegHit = true; break; }
      if (vegHit) continue;   // no trees inside towers (C26)
      // Ground on the lowest corner so no side floats on a slope (C26);
      // the box is buried 4 m below y in addBuildings.
      const yMin = Math.min(hAt(x, z), hAt(x - w / 2, z - d / 2), hAt(x + w / 2, z - d / 2), hAt(x - w / 2, z + d / 2), hAt(x + w / 2, z + d / 2));
      boxes.push({ x, z, w, d, h: 18 + rand() * 90, hue: rand(), y: yMin });
    }
    addBuildings(g, boxes, rand);
    addStreetLights(g, track, highQ);
  }

  // Grandstand near start line (placement computed above, W10-2)
  const stand = buildGrandstand(th, rand);
  stand.position.set(standCx, s0.p.y - 0.3, standCz);
  stand.rotation.y = standRot;
  g.add(stand);

  // Sponsor boards scattered along the outside. The 10 m width runs ALONG
  // the road (yaw = heading + 90 deg) facing it; the old yaw put the width
  // across the road with the inner metre inside the wall line (C15).
  const boardGeo = new THREE.BoxGeometry(10, 2.2, 0.3);
  const boardGroups = [[], [], []], postMats = [], o = new THREE.Object3D();
  // step is at least 1: floor(count/14) is 0 for a track under 14 samples, which would loop forever
  for (let i = 0; i < track.count; i += Math.max(1, Math.floor(track.count / 14))) {
    const s = track.samples[i];
    const sd = rand() > 0.5 ? 1 : -1;
    const bx = s.p.x + s.n.x * sd * (s.wall + 4), bz = s.p.z + s.n.z * sd * (s.wall + 4);
    if (th.water != null && bz > b.maxZ + 60) continue;
    const near = track.nearestGlobal(bx, bz);
    if (near.idx >= 0 && near.dist < (track.samples[near.idx]?.wall ?? track.wallOffset) + 2) continue;   // clear of other track parts
    // Ground on the terrain where it rises past the road edge, so the board
    // is never buried; where terrain falls away the board stays road-relative
    // and the posts stretch down to the ground (W10-2).
    const boardY = Math.max(s.p.y, hAt(bx, bz)) + 1.35;
    o.position.set(bx, boardY, bz);
    o.rotation.set(0, s.heading + Math.PI / 2, 0);
    o.scale.set(1, 1, 1);
    o.updateMatrix();
    boardGroups[(boardGroups[0].length + boardGroups[1].length + boardGroups[2].length) % 3].push(o.matrix.clone());
    for (const along of [-4, 4]) {
      const px = bx + s.t.x * along, pz = bz + s.t.z * along;
      const top = boardY - 0.5, bottom = Math.min(s.p.y, hAt(px, pz)) - 0.5;   // buried below terrain
      o.position.set(px, (top + bottom) / 2, pz);
      o.rotation.set(0, 0, 0);
      o.scale.set(1, Math.max(0.1, top - bottom) / 1.6, 1);   // post geometry is 1.6 m tall
      o.updateMatrix();
      postMats.push(o.matrix.clone());
    }
    o.scale.set(1, 1, 1);
  }
  // three sponsor textures, one instanced draw call each, plus instanced posts
  boardGroups.forEach((boards) => {
    if (!boards.length) return;
    const bm = new THREE.InstancedMesh(boardGeo,
      new THREE.MeshStandardMaterial({ map: makeBoardTexture(rand), roughness: 0.7 }), boards.length);
    boards.forEach((m, i) => bm.setMatrixAt(i, m));
    bm.computeBoundingSphere();
    bm.castShadow = highQ;
    g.add(bm);
  });
  if (postMats.length) {
    const posts = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.09, 0.11, 1.6, 6),
      new THREE.MeshStandardMaterial({ color: 0x8a8f99, roughness: 0.5, metalness: 0.4 }), postMats.length);
    postMats.forEach((m, i) => posts.setMatrixAt(i, m));
    posts.computeBoundingSphere();
    g.add(posts);
  }

  // Mint CC0 scenery (palms, lamps, cones, fence, ...): instanced GLB props.
  // No-op until the templates preload; the race still works without them.
  addMintSceneryForTrack(g, track, quality, inStand);   // no mint props through the grandstand (W10-2)

  return g;
}

const NEON = [0xff2d95, 0x00e5ff, 0x00e5c7, 0xff8a00, 0x39ff88];

/**
 * Night towers: dark blue blocks with bright windows in three palettes, neon strips
 * round the roof line and up a corner, and neon signs. The strips and signs skip tone
 * mapping so they stay vivid, and are merged into one mesh per colour. The towers are
 * merged into one mesh per window palette: each tower's colour is in its vertices and its
 * window repeat in its texture coordinates, so they share three materials.
 */
function addBuildings(g, boxes, rand) {
  if (!boxes.length) return;   // do not create textures/materials for an empty build
  const winTex = [makeWindowTexture('warm', rand), makeWindowTexture('cool', rand), makeWindowTexture('mixed', rand)];
  for (const t of winTex) t.wrapS = t.wrapT = THREE.RepeatWrapping;
  const towerMats = winTex.map(tex => new THREE.MeshStandardMaterial({ vertexColors: true, emissive: 0xffffff, emissiveMap: tex, emissiveIntensity: 1.1, roughness: 0.45, metalness: 0.25 }));
  const towers = winTex.map(() => []);
  const neonMats = NEON.map(c => new THREE.MeshBasicMaterial({ color: c, toneMapped: false }));
  const glowHolder = new THREE.Group();
  const strip = (w, h, d, x, y, z, ci) => { const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), neonMats[ci]); m.position.set(x, y, z); glowHolder.add(m); };
  for (const bx of boxes) {
    const k = Math.floor(rand() * winTex.length);
    const ru = Math.max(1, Math.round(bx.w / 4)), rv = Math.max(1, Math.round(bx.h / 4));
    const c = new THREE.Color().setHSL(0.64 + bx.hue * 0.1, 0.45, 0.07 + rand() * 0.05);
    const y0 = bx.y || 0;
    const box = new THREE.BoxGeometry(bx.w, bx.h + 4, bx.d);
    box.translate(bx.x, y0 + bx.h / 2 - 2, bx.z);
    const uv = box.attributes.uv;
    for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * ru, uv.getY(i) * rv);   // the window repeat, baked in
    for (let i = 8; i < 12; i++) uv.setXY(i, 0.01, 0.01);   // +y roof face: plain dark texel, no window repeat (C25)
    const col = new Float32Array(uv.count * 3);
    for (let i = 0; i < uv.count; i++) col.set([c.r, c.g, c.b], i * 3);
    box.setAttribute('color', new THREE.BufferAttribute(col, 3));
    towers[k].push(box);
    const ci = Math.floor(rand() * NEON.length), top = y0 + bx.h + 2;
    if (rand() < 0.6) {   // neon outline round the roof
      const t = 0.35;
      strip(bx.w + t, t, t, bx.x, top, bx.z + bx.d / 2, ci);
      strip(bx.w + t, t, t, bx.x, top, bx.z - bx.d / 2, ci);
      strip(t, t, bx.d + t, bx.x + bx.w / 2, top, bx.z, ci);
      strip(t, t, bx.d + t, bx.x - bx.w / 2, top, bx.z, ci);
    }
    if (rand() < 0.3) {   // a strip up one corner
      const sx = rand() < 0.5 ? 1 : -1, sz = rand() < 0.5 ? 1 : -1;
      strip(0.3, bx.h + 2, 0.3, bx.x + sx * bx.w / 2, y0 + bx.h / 2, bx.z + sz * bx.d / 2, ci);
    }
    if (rand() < 0.55) {  // a sign on a face
      const face = Math.floor(rand() * 4), along = face < 2 ? bx.w : bx.d;
      const sw = along * (0.35 + rand() * 0.3), sh = 1.4 + rand() * 1.6, sy = y0 + bx.h * (0.35 + rand() * 0.5);
      const off = (face < 2 ? bx.d : bx.w) / 2 + 0.3, sgn = face % 2 ? -1 : 1;
      if (face < 2) strip(sw, sh, 0.3, bx.x, sy, bx.z + sgn * off, (ci + 1) % NEON.length);
      else strip(0.3, sh, sw, bx.x + sgn * off, sy, bx.z, (ci + 1) % NEON.length);
    }
  }
  towers.forEach((list, k) => { if (list.length) g.add(new THREE.Mesh(concatGeometries(list), towerMats[k])); });
  mergeByMaterial(glowHolder);
  glowHolder.traverse(o => { if (o.isMesh) o.castShadow = false; });
  g.add(glowHolder);
}

/** Concatenate indexed geometries with the same attributes (already in place) into one; frees the parts. */
function concatGeometries(list) {
  const names = Object.keys(list[0].attributes);
  let nv = 0, ni = 0;
  for (const geo of list) { nv += geo.attributes.position.count; ni += geo.index.count; }
  const out = new THREE.BufferGeometry(), idx = new Uint32Array(ni);
  for (const n of names) out.setAttribute(n, new THREE.BufferAttribute(new Float32Array(nv * list[0].attributes[n].itemSize), list[0].attributes[n].itemSize));
  let vo = 0, io = 0;
  for (const geo of list) {
    for (const n of names) out.attributes[n].array.set(geo.attributes[n].array, vo * geo.attributes[n].itemSize);
    const I = geo.index.array;
    for (let i = 0; i < I.length; i++) idx[io++] = I[i] + vo;
    vo += geo.attributes.position.count;
    geo.dispose();
  }
  out.setIndex(new THREE.BufferAttribute(idx, 1));
  out.computeBoundingSphere();
  return out;
}

/** Soft round glow sprite (white core fading out) for lamp halos and light pools. */
function glowTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const x = c.getContext('2d');
  const gr = x.createRadialGradient(64, 64, 0, 64, 64, 64);
  gr.addColorStop(0, 'rgba(255,255,255,1)');
  gr.addColorStop(0.3, 'rgba(255,255,255,0.55)');
  gr.addColorStop(0.7, 'rgba(255,255,255,0.12)');
  gr.addColorStop(1, 'rgba(255,255,255,0)');
  x.fillStyle = gr; x.fillRect(0, 0, 128, 128);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/**
 * Street lamps on arms over the road, each with a glowing head, a soft halo and a pool of
 * light on the tarmac (additive decals, so the road reads without dozens of real lights).
 */
function addStreetLights(g, track, highQ) {
  const poleMat = new THREE.MeshStandardMaterial({ color: 0x3a3f52, roughness: 0.5, metalness: 0.4 });
  const headMat = new THREE.MeshBasicMaterial({ color: 0xfff1d0, toneMapped: false });
  const glowTex = glowTexture();
  const haloMat = new THREE.SpriteMaterial({ map: glowTex, color: 0xffc46b, transparent: true, opacity: 0.85, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false });
  const holder = new THREE.Group();
  const pools = [];
  const step = 16;
  // Real point lights spread round the whole circuit at the same cap (<=8):
  // the old pools.length<=32 gate clustered them all on the first segment
  // of a long circuit (W10-12, C25 bounded subset; halo sprites unchanged).
  const totalLamps = Math.ceil(track.count / step);
  const lightEvery = Math.max(4, Math.ceil(totalLamps / 8));
  for (let i = 0; i < track.count; i += step) {
    const s = track.samples[i];
    const sd = (Math.floor(i / step) % 2) ? 1 : -1;
    const bx = s.p.x + s.n.x * sd * (s.wall + 1.2), bz = s.p.z + s.n.z * sd * (s.wall + 1.2), y = s.p.y;
    // Pole clear of every track leg, not just its own (W10-2): at a hairpin
    // the other leg can run through the pole spot.
    const nearPole = track.nearestGlobal(bx, bz);
    if (nearPole.dist < (track.samples[nearPole.idx]?.wall ?? s.wall) + 0.6) continue;
    const reach = Math.min(5, s.wall * 0.4);   // arm reaches out over the road
    const hx = bx - s.n.x * sd * reach, hz = bz - s.n.z * sd * reach;
    const baseY = Math.min(y, track.terrainHeight(bx, bz));   // pole reaches shoulder terrain, never floats (C25)
    const poleH = (y + 8) - baseY;
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.13, 0.18, poleH, 6), poleMat); pole.position.set(bx, baseY + poleH / 2, bz); holder.add(pole);
    const arm = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.16, reach), poleMat);
    arm.position.set((bx + hx) / 2, y + 7.9, (bz + hz) / 2); arm.lookAt(hx, y + 7.9, hz); holder.add(arm);
    const head = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.18, 0.45), headMat);
    head.position.set(hx, y + 7.75, hz); head.rotation.y = s.heading + Math.PI / 2; holder.add(head);
    const halo = new THREE.Sprite(haloMat); halo.position.set(hx, y + 7.6, hz); halo.scale.set(5, 5, 1); g.add(halo);
    pools.push([hx, y + 0.17, hz]);
    if (highQ && (Math.floor(i / step) % lightEvery === 0)) {   // cap real point lights (<=8), spread round the circuit (W10-12)
      const pl = new THREE.PointLight(0xffc46b, 70, 40, 2);
      pl.position.set(hx, y + 7, hz);
      g.add(pl);
    }
  }
  mergeByMaterial(holder);
  g.add(holder);
  // light pools: one mesh of flat quads
  const R = 11, pos = [], uv = [], idx = [];
  pools.forEach(([x, y, z], k) => {
    pos.push(x - R, y, z - R, x + R, y, z - R, x + R, y, z + R, x - R, y, z + R);
    uv.push(0, 0, 1, 0, 1, 1, 0, 1);
    const o = k * 4; idx.push(o, o + 2, o + 1, o, o + 3, o + 2);
  });
  const pg = new THREE.BufferGeometry();
  pg.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  pg.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  pg.setIndex(idx);
  const pool = new THREE.Mesh(pg, new THREE.MeshBasicMaterial({ map: glowTex, color: 0xc08a48, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4 }));
  pool.renderOrder = 1;
  g.add(pool);
}

function buildGrandstand(th, rand) {
  const g = new THREE.Group();
  // Base slab extends under the roof posts (z 12) and all rows (C25).
  const base = new THREE.Mesh(new THREE.BoxGeometry(60, 1, 26), new THREE.MeshStandardMaterial({ color: 0x777c88 }));
  base.position.set(0, 0.5, 5); g.add(base);
  const seatColors = [0xff6b1a, 0x2f7bff, 0xffd23f, 0x3ddc84];
  const rowGeo = new THREE.BoxGeometry(60, 1.2, 2.2);
  const rowMats = seatColors.map(c => new THREE.MeshStandardMaterial({ color: c }));
  const crowdGeo = new THREE.SphereGeometry(0.35, 5, 5);
  const crowdMat = new THREE.MeshStandardMaterial({ color: 0xffffff });
  for (let r = 0; r < 6; r++) {
    const row = new THREE.Mesh(rowGeo, rowMats[r % seatColors.length]);
    row.position.set(0, 1.6 + r * 1.1, -2 + r * 2.1);
    g.add(row);
    // crowd dots
    const crowd = new THREE.InstancedMesh(crowdGeo, crowdMat, 40);
    const m = new THREE.Matrix4(); const c = new THREE.Color();
    // crowd dots — AUD5-LOW-08: hues are palette-only (orange, yellow,
    // green, teal, blue, plus white). A full random hue put off-palette dots
    // in the grandstand.
    const CROWD_HUES = [0.07, 0.13, 0.37, 0.48, 0.60];
    for (let i = 0; i < 40; i++) {
      m.makeTranslation(-29 + i * 1.5 + rand() * 0.5, 2.6 + r * 1.1, -2 + r * 2.1);
      crowd.setMatrixAt(i, m);
      if (rand() < 0.12) c.setHSL(0, 0, 0.92);
      else c.setHSL(CROWD_HUES[Math.floor(rand() * CROWD_HUES.length)], 0.7, 0.55);
      crowd.setColorAt(i, c);
    }
    g.add(crowd);
  }
  const roof = new THREE.Mesh(new THREE.BoxGeometry(62, 0.6, 18), new THREE.MeshStandardMaterial({ color: 0xdddddd, side: THREE.DoubleSide }));
  roof.position.set(0, 10, 4); roof.rotation.x = 0.15; g.add(roof);
  const postGeo = new THREE.CylinderGeometry(0.3, 0.3, 10, 6);
  const postMat = new THREE.MeshStandardMaterial({ color: 0x8a8f99 });
  for (const x of [-28, 0, 28]) {
    const post = new THREE.Mesh(postGeo, postMat);
    post.position.set(x, 5, 12); g.add(post);
  }
  return g;
}

/** Lit windows on a dark facade; palette 'warm', 'cool' or 'mixed'. */
function makeWindowTexture(palette = 'warm', rand = Math.random) {
  const c = document.createElement('canvas');
  c.width = 32; c.height = 32;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#000'; ctx.fillRect(0, 0, 32, 32);
  const pick = () => {
    const r = rand();
    if (palette === 'warm') return `rgb(255,${190 + rand() * 60 | 0},${110 + rand() * 80 | 0})`;
    if (palette === 'cool') return r < 0.8 ? `rgb(${170 + rand() * 60 | 0},${225 + rand() * 30 | 0},255)` : 'rgb(255,240,210)';
    return r < 0.5 ? 'rgb(255,214,150)' : r < 0.75 ? 'rgb(140,230,255)' : r < 0.9 ? 'rgb(255,120,200)' : 'rgb(200,160,255)';
  };
  for (let y = 0; y < 32; y += 8) for (let x = 0; x < 32; x += 8) {
    if (rand() < 0.5) { ctx.fillStyle = pick(); ctx.fillRect(x + 2, y + 2, 4, 4); }
  }
  const tex = new THREE.CanvasTexture(c);
  tex.magFilter = THREE.NearestFilter;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function makeBoardTexture(rand) {
  const c = document.createElement('canvas');
  c.width = 512; c.height = 112;
  const ctx = c.getContext('2d');
  const names = ['VELOCITY ISLE', 'OCTANE OIL', 'NITRO TYRES', 'VELOCITA', 'GRIP&GO', 'PIT STOP CAFE'];
  const colors = ['#ff6b1a', '#2f7bff', '#3ddc84', '#ffd23f', '#00e5c7', '#ffffff'];
  const i = Math.floor(rand() * names.length);
  ctx.fillStyle = '#14161c'; ctx.fillRect(0, 0, 512, 112);
  ctx.fillStyle = colors[i]; ctx.fillRect(0, 0, 512, 12); ctx.fillRect(0, 100, 512, 12);
  ctx.font = 'italic 900 56px Arial'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillStyle = colors[i]; ctx.fillText(names[i], 256, 56);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}
