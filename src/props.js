// Low-poly models for the Free Roam roadside props (see World._placeProps). Geometry
// and materials are shared across chunks (userData.shared keeps them alive when a
// chunk is dropped); repeated small things are drawn as instanced meshes.
import * as THREE from 'three';
import { buildCarLOD } from './carmodels.js';
import { foldKey, surfaceMaterial, surfaceArrays, writeSurface, setSurfaceAttributes } from './surface.js';

const HOUSE_WALLS = [0xe8dcc4, 0xf2f0ea, 0xe9d49a, 0xb9cfe0, 0xe2a58c, 0xb8c9a3];
const HOUSE_ROOFS = [0x8b3a2e, 0x5a4a42, 0x3f4f5f, 0x7a2f2f, 0x4d5a3a, 0x6b5b4b];
const HUT_COLORS = [0xff6f61, 0x4ecdc4, 0xffd93d, 0x6c5ce7, 0xff9ff3, 0x48dbfb];

/** Map colours (roof seen from above) for the props that show on the map and radar. */
const pickVariant = (arr, v) => arr[((Math.floor(v) || 0) % arr.length + arr.length) % arr.length];
export const PROP_MAP_COLORS = {
  house: (p) => '#' + pickVariant(HOUSE_ROOFS, p.variant).toString(16).padStart(6, '0'), barn: () => '#a8322a', silo: () => '#b9c2cc',
  cabin: () => '#3a2a1e', shack: () => '#c99a6a', watertower: () => '#9aa4ad', lodge: () => '#2b2b30',
  hut: (p) => '#' + pickVariant(HUT_COLORS, p.variant).toString(16).padStart(6, '0'), lifeguard: () => '#d83a2e', gas: () => '#e8e8ea', hq: () => '#ff7a3d', dealer: () => '#00e5c7', tuning: () => '#f97316',
};
// Explicit builder allow-list: a prop kind is data, never a method name to
// dispatch blindly ('dispose'/'build'/'constructor' must be skipped, not run).
const PROP_BUILDERS = new Set(['house', 'barn', 'silo', 'cabin', 'shack', 'watertower', 'lodge', 'hut', 'lifeguard', 'gas', 'hq', 'dealer', 'tuning', 'billboard', 'sign']);

export class PropKit {
  constructor(highQ) {
    this.highQ = highQ;
    const shared = (o) => { o.userData.shared = true; return o; };
    const mat = (color, extra = {}) => shared(new THREE.MeshStandardMaterial({ color, roughness: 0.85, ...extra }));
    this.m = {
      walls: HOUSE_WALLS.map(c => mat(c)), roofs: HOUSE_ROOFS.map(c => mat(c)), huts: HUT_COLORS.map(c => mat(c)),
      door: mat(0x3a2a20), glass: mat(0x8fb8d8, { roughness: 0.2, metalness: 0.4 }), white: mat(0xf4f4f4), red: mat(0xa8322a),
      darkRed: mat(0x6e1f1a), wood: mat(0x6b4a2f), darkWood: mat(0x4a3426), slate: mat(0x2b2b30), adobe: mat(0xc99a6a),
      adobeTop: mat(0xb3875a), metal: mat(0x9aa4ad, { metalness: 0.5, roughness: 0.45 }), concrete: mat(0xb9c2cc),
      pole: mat(0x6a5038), straw: mat(0xd9b65c), rock: mat(0x8a8d92, { flatShading: true }), redRock: mat(0xa8664a, { flatShading: true }),
      post: mat(0x8a8f99, { metalness: 0.5, roughness: 0.4 }), canopy: mat(0xf2f2f2), signGreen: mat(0x0f6b3a), panelBack: mat(0x2a2d33),
      apron: mat(0x6a6e76), orange: mat(0xff6b1a), tyre: mat(0x1c1c20, { roughness: 0.95 }), floor: mat(0xd9dbe0, { roughness: 0.3 }),
      showGlass: mat(0x9fe8dc, { transparent: true, opacity: 0.28, roughness: 0.05, metalness: 0.3, side: THREE.DoubleSide, depthWrite: false }),
      sky: mat(0x0b3a5a), steel: mat(0xa9b0b8, { metalness: 0.55, roughness: 0.4 }),
    };
    const g = (geo) => shared(geo);
    this.g = {
      box: g(new THREE.BoxGeometry(1, 1, 1)),
      // a four-sided cone turned 45° covers a unit square: a hip roof once scaled
      roof: g((() => { const c = new THREE.ConeGeometry(Math.SQRT1_2, 1, 4, 1); c.rotateY(Math.PI / 4); c.translate(0, 0.5, 0); return c; })()),
      cyl: g(new THREE.CylinderGeometry(0.5, 0.5, 1, 14)),
      dome: g(new THREE.SphereGeometry(0.5, 14, 7, 0, Math.PI * 2, 0, Math.PI / 2)),
      pole: g(new THREE.CylinderGeometry(0.13, 0.17, 9, 6).translate(0, 4.5, 0)),
      bar: g(new THREE.BoxGeometry(2.2, 0.14, 0.14).translate(0, 8.3, 0)),
      rock: g((() => { const d = new THREE.DodecahedronGeometry(0.5, 0); d.setIndex([...Array(d.attributes.position.count).keys()]); return d; })()),   // indexed, for mergeByMaterial
      hay: g(new THREE.CylinderGeometry(0.75, 0.75, 1.5, 12).rotateZ(Math.PI / 2).translate(0, 0.75, 0)),
    };
    this.adTextures = new Map();
    this.signTextures = new Map();   // direction-sign faces, cached like adverts (G18)
  }

  /**
   * Build the props of one chunk into `group`. Every building part, pole, rock and hay bale
   * is merged into one mesh per material (per fold group, for plain colours) for the whole
   * chunk: a village would otherwise be thousands of draw calls.
   */
  build(group, props) {
    const inst = { pole: [], rock: [], redRock: [], hay: [] };
    const holder = new THREE.Group();
    for (const p of props) {
      if (p.kind === 'pole') { inst.pole.push(p); continue; }
      if (p.kind === 'rock') { inst[p.tint ? 'redRock' : 'rock'].push(p); continue; }
      if (p.kind === 'hay') { inst.hay.push(p); continue; }
      const o = PROP_BUILDERS.has(p.kind) ? this[p.kind](p) : null;
      if (!o) continue;
      o.position.set(p.x, p.y, p.z);
      o.rotation.y = p.rot;
      holder.add(o);
    }
    // small repeated things: merged with the rest (a chunk has only a handful of each)
    const place = (list, geo, material, scale = null) => {
      for (const p of list) {
        const m = new THREE.Mesh(geo, material);
        m.position.set(p.x, p.y, p.z); m.rotation.y = p.rot;
        if (scale) m.scale.set(...scale(p));
        holder.add(m);
      }
    };
    place(inst.pole, this.g.pole, this.m.pole);
    place(inst.pole, this.g.bar, this.m.pole);
    place(inst.rock, this.g.rock, this.m.rock, (p) => [p.w, p.h * 2, p.d]);
    place(inst.redRock, this.g.rock, this.m.redRock, (p) => [p.w, p.h * 2, p.d]);
    place(inst.hay, this.g.hay, this.m.straw);
    mergeByMaterial(group, holder, this.highQ);
    // real car models in the dealership's windows (not merged: each has its own materials)
    for (const p of props) if (p.kind === 'dealer') this._showroomCars(group, p);
  }

  // ------------------------------------------------------------ helpers
  _box(parent, material, w, h, d, x, y, z) {
    const m = new THREE.Mesh(this.g.box, material);
    m.scale.set(w, h, d); m.position.set(x, y + h / 2, z);
    m.receiveShadow = true; m.castShadow = this.highQ;
    parent.add(m);
    return m;
  }
  _roof(parent, material, w, h, d, y) {
    const m = new THREE.Mesh(this.g.roof, material);
    m.scale.set(w, h, d); m.position.y = y;
    m.castShadow = this.highQ;
    parent.add(m);
    return m;
  }
  _cyl(parent, material, r, h, x, y, z) {
    const m = new THREE.Mesh(this.g.cyl, material);
    m.scale.set(r * 2, h, r * 2); m.position.set(x, y + h / 2, z);
    m.castShadow = this.highQ;
    parent.add(m);
    return m;
  }

  // ------------------------------------------------------------ buildings (+x faces the road)
  house(p) {
    const o = new THREE.Group(), M = this.m;
    const base = 0.6;                                   // a plinth hides any slope under the footprint
    this._box(o, M.concrete, p.w + 0.4, base, p.d + 0.4, 0, 0, 0);
    this._box(o, pickVariant(M.walls, p.variant), p.w, p.h, p.d, 0, base, 0);
    this._roof(o, pickVariant(M.roofs, p.variant), p.w * 1.18, p.h * 0.62, p.d * 1.18, base + p.h);
    this._box(o, M.door, 0.15, 2.1, 1.1, p.w / 2 + 0.05, base, 0);
    for (const z of [-p.d * 0.28, p.d * 0.28]) this._box(o, M.glass, 0.12, 1.1, 1.3, p.w / 2 + 0.04, base + 1.3, z);
    this._box(o, pickVariant(M.roofs, p.variant), 0.8, 2.2, 0.8, -p.w * 0.2, base + p.h + p.h * 0.2, p.d * 0.25);
    return o;
  }

  barn(p) {
    const o = new THREE.Group(), M = this.m;
    this._box(o, M.red, p.w, p.h, p.d, 0, 0, 0);
    this._roof(o, M.darkRed, p.w * 1.1, p.h * 0.6, p.d * 1.06, p.h);
    this._box(o, M.white, 0.2, p.h * 0.65, p.w * 0.45, p.w / 2 + 0.05, 0, 0);
    this._box(o, M.door, 0.15, p.h * 0.55, p.w * 0.35, p.w / 2 + 0.12, 0, 0);
    return o;
  }

  silo(p) {
    const o = new THREE.Group(), M = this.m;
    this._cyl(o, M.concrete, p.w / 2, p.h, 0, 0, 0);
    const d = new THREE.Mesh(this.g.dome, M.metal); d.scale.setScalar(p.w); d.position.y = p.h; o.add(d);
    return o;
  }

  cabin(p) {
    const o = new THREE.Group(), M = this.m;
    this._box(o, M.wood, p.w, p.h, p.d, 0, 0, 0);
    this._roof(o, M.slate, p.w * 1.25, p.h * 0.95, p.d * 1.2, p.h);
    this._box(o, M.door, 0.15, 1.9, 1, p.w / 2 + 0.05, 0, 0);
    this._box(o, M.glass, 0.12, 0.9, 1, p.w / 2 + 0.04, 1.1, p.d * 0.28);
    this._box(o, M.darkWood, 0.9, 2, 0.9, -p.w * 0.25, p.h + 0.4, -p.d * 0.2);
    return o;
  }

  shack(p) {
    const o = new THREE.Group(), M = this.m;
    this._box(o, M.adobe, p.w, p.h, p.d, 0, 0, 0);
    this._box(o, M.adobeTop, p.w + 0.5, 0.35, p.d + 0.5, 0, p.h, 0);
    this._box(o, M.door, 0.15, 2, 1, p.w / 2 + 0.05, 0, -p.d * 0.15);
    this._box(o, M.glass, 0.12, 0.8, 0.9, p.w / 2 + 0.04, 1.2, p.d * 0.25);
    return o;
  }

  watertower(p) {
    const o = new THREE.Group(), M = this.m;
    const legH = p.h - 6;
    for (const [x, z] of [[-2.4, -2.4], [2.4, -2.4], [-2.4, 2.4], [2.4, 2.4]]) this._box(o, M.metal, 0.3, legH, 0.3, x, 0, z);
    this._cyl(o, M.metal, 3.5, 4.5, 0, legH, 0);
    const cap = new THREE.Mesh(this.g.roof, M.slate); cap.scale.set(7.4, 1.6, 7.4); cap.position.y = legH + 4.5; cap.rotation.y = Math.PI / 4; o.add(cap);
    return o;
  }

  lodge(p) {
    const o = new THREE.Group(), M = this.m;
    this._box(o, M.concrete, p.w + 0.6, 0.8, p.d + 0.6, 0, 0, 0);
    this._box(o, M.darkWood, p.w, p.h, p.d, 0, 0.8, 0);
    this._roof(o, M.slate, p.w * 1.2, p.h * 1.1, p.d * 1.15, 0.8 + p.h);
    for (const z of [-p.d * 0.3, 0, p.d * 0.3]) this._box(o, M.glass, 0.12, 1.4, 1.6, p.w / 2 + 0.04, 2.2, z);
    this._box(o, M.concrete, 1.1, 3, 1.1, -p.w * 0.3, 0.8 + p.h, 0);
    return o;
  }

  hut(p) {
    const o = new THREE.Group(), M = this.m;
    for (const [x, z] of [[-p.w * 0.4, -p.d * 0.4], [p.w * 0.4, -p.d * 0.4], [-p.w * 0.4, p.d * 0.4], [p.w * 0.4, p.d * 0.4]]) this._box(o, M.wood, 0.2, 0.7, 0.2, x, 0, z);
    this._box(o, pickVariant(M.huts, p.variant), p.w, p.h, p.d, 0, 0.7, 0);
    this._roof(o, M.white, p.w * 1.3, 1.3, p.d * 1.3, 0.7 + p.h);
    return o;
  }

  lifeguard(p) {
    const o = new THREE.Group(), M = this.m;
    for (const [x, z] of [[-1.3, -1.3], [1.3, -1.3], [-1.3, 1.3], [1.3, 1.3]]) this._box(o, M.white, 0.2, 2.6, 0.2, x, 0, z);
    this._box(o, M.white, 3.6, 0.2, 3.6, 0, 2.6, 0);
    this._box(o, M.huts[0], 2.6, 1.8, 2.6, 0, 2.8, 0);
    this._roof(o, M.huts[0], 3.6, 0.9, 3.6, 4.6);
    return o;
  }

  gas(p) {
    const o = new THREE.Group(), M = this.m;
    // canopy over the pumps (toward the road), kiosk at the back
    for (const [x, z] of [[-1, -6], [-1, 6], [5, -6], [5, 6]]) this._box(o, M.post, 0.4, 5, 0.4, x, 0, z);
    this._box(o, M.canopy, 9, 0.8, 16, 2, 5, 0);
    this._box(o, M.red, 9.1, 0.3, 16.1, 2, 5.3, 0);
    for (const z of [-4, 4]) { this._box(o, M.concrete, 1.6, 0.25, 4.4, 2, 0, z); this._box(o, M.red, 0.8, 1.7, 1.2, 2, 0.25, z); }
    this._box(o, M.walls[1], 9, 3.6, 7, -8, 0, 0);
    this._box(o, M.red, 9.3, 0.5, 7.3, -8, 3.6, 0);
    this._box(o, M.glass, 0.12, 1.8, 4.5, -3.45, 0.6, 0);
    // a tall price sign at the roadside
    this._box(o, M.post, 0.35, 7, 0.35, 12.5, 0, -8);
    const sign = new THREE.Mesh(this.g.box, [M.red, M.red, M.red, M.red, this._adMat('FUEL', '#c8102e', '#fff'), this._adMat('FUEL', '#c8102e', '#fff')]);
    sign.scale.set(2.4, 1.8, 0.3); sign.position.set(12.5, 7.6, -8); sign.rotation.y = Math.PI / 2;
    o.add(sign);
    return o;
  }

  /** Festival HQ: the garage. Roller doors and a sign face the road; the forecourt runs to the kerb. */
  hq(p) {
    const o = new THREE.Group(), M = this.m;
    const W = p.w, D = p.d, H = p.h;
    this._forecourt(o, p);
    this._box(o, M.concrete, W + 1, 0.6, D + 1, 0, -0.3, 0);
    this._box(o, M.walls[1], W, H, D, 0, 0.3, 0);
    this._box(o, M.glass, W + 0.1, 1.6, D + 0.1, 0, H - 2.2, 0);
    this._box(o, M.slate, W + 0.6, 0.5, D + 0.6, 0, H + 0.3, 0);
    // two bays: one roller door down, one open with the workshop lit inside
    for (const [z, open] of [[-8, true], [8, false]]) {
      this._box(o, M.orange, 0.3, 6, 8.4, W / 2 + 0.1, 0.3, z);
      this._box(o, open ? M.door : M.metal, 0.35, 5.2, 7, W / 2 + 0.2, 0.3, z);
      if (!open) for (let k = 1; k < 9; k++) this._box(o, M.slate, 0.4, 0.06, 7, W / 2 + 0.22, 0.3 + k * 0.58, z);
    }
    const sign = new THREE.Mesh(this.g.box, [this._adMat('FESTIVAL HQ · GARAGE', '#ff6b1a', '#fff'), M.orange, M.orange, M.orange, M.orange, M.orange]);
    sign.scale.set(0.4, 2.4, 20); sign.position.set(W / 2 + 0.3, 7.6, 0);
    o.add(sign);
    // flags at the forecourt corners
    for (const z of [-D / 2 + 1, D / 2 - 1]) {
      this._box(o, M.post, 0.15, 9, 0.15, W / 2 + 18, 0, z);
      this._box(o, M.orange, 0.08, 1.6, 2.4, W / 2 + 18, 7, z + (z < 0 ? 1.25 : -1.25));
    }
    return o;
  }

  /** Concrete from the building's front to the road edge (local +x is toward the road), with bay lines. */
  _forecourt(o, p) {
    const len = (p.reach || p.w / 2 + 19) - p.w / 2 - 0.5, mid = p.w / 2 + len / 2;
    this._box(o, this.m.apron, len, 0.3, p.d - 2, mid, -0.25, 0);
    for (const z of [-p.d / 2 + 3, p.d / 2 - 3]) this._box(o, this.m.white, len - 2, 0.32, 0.25, mid, -0.25, z);
  }

  /** Velocity Motors: a glass showroom with three cars on turntables. */
  dealer(p) {
    const o = new THREE.Group(), M = this.m;
    const W = p.w, D = p.d, H = p.h;
    this._forecourt(o, p);
    this._box(o, M.concrete, W + 1, 0.6, D + 1, 0, -0.3, 0);
    this._box(o, M.floor, W, 0.1, D, 0, 0.3, 0);
    // glass walls on a slim frame; a solid back wall
    this._box(o, M.showGlass, 0.12, H - 1, D, W / 2, 0.4, 0);
    for (const z of [-D / 2, D / 2]) this._box(o, M.showGlass, W, H - 1, 0.12, 0, 0.4, z);
    this._box(o, M.walls[1], 0.4, H, D, -W / 2, 0.3, 0);
    for (const z of [-D / 2, -D / 6, D / 6, D / 2]) this._box(o, M.post, 0.35, H - 0.6, 0.35, W / 2, 0.3, z);
    for (const x of [W / 2, -W / 2 + 0.2]) for (const z of [-D / 2, D / 2]) this._box(o, M.post, 0.35, H - 0.6, 0.35, x, 0.3, z);
    this._box(o, M.white, W + 1.4, 0.7, D + 1.4, 0, H - 0.3, 0);
    // turntables under the display cars
    for (const z of [-11, 0, 11]) this._cyl(o, M.slate, 3.1, 0.12, 0, 0.4, z);
    const sign = new THREE.Mesh(this.g.box, [this._adMat(String(p.name ?? '').toUpperCase(), '#0b3a5a', '#00e5c7'), M.sky, M.sky, M.sky, M.sky, M.sky]);
    sign.scale.set(0.4, 2, 16); sign.position.set(W / 2 + 0.5, H + 1.3, 0);
    o.add(sign);
    return o;
  }

  _showroomCars(group, p) {
    const cs = Math.cos(p.rot), sn = Math.sin(p.rot);
    [['v12', 0xd2141e, -11, 0.6], ['mamba', 0x1f4fd1, 0, -0.5], ['pony', 0xffc61a, 11, 0.8]].forEach(([shape, color, lz, yaw]) => {
      const car = buildCarLOD(shape, color, this.highQ ? 'high' : 'low');
      // The model's geometry and most materials belong to the shared template (and the glow
      // sprite to every car): never free them with the chunk. This car's own paint, lamp and
      // number-plate materials (those with a role) and its one-piece material are freed with it.
      car.traverse(m => {
        if (m.geometry) m.geometry.userData.shared = true;
        for (const mm of [].concat(m.material || [])) {
          if (m.userData.lite) continue;
          const role = mm.userData.role;
          if (!role) mm.userData.shared = true;
          if (mm.map && role !== 'plate' && role !== 'num') mm.map.userData.shared = true;
        }
      });
      car.position.set(p.x + lz * sn, p.y + 0.42, p.z + lz * cs);
      car.rotation.y = p.rot + Math.PI / 2 + yaw;
      group.add(car);
    });
  }

  /** A tuning workshop: a steel shed with two open bays, tyre stacks and a sign. */
  tuning(p) {
    const o = new THREE.Group(), M = this.m;
    const W = p.w, D = p.d, H = p.h;
    this._forecourt(o, p);
    this._box(o, M.concrete, W + 1, 0.6, D + 1, 0, -0.3, 0);
    this._box(o, M.steel, W, H, D, 0, 0.3, 0);
    this._roof(o, M.slate, W * 1.08, 1.6, D * 1.05, H + 0.3);
    for (const z of [-D / 4, D / 4]) {
      this._box(o, M.orange, 0.3, 5, 7.6, W / 2 + 0.1, 0.3, z);
      this._box(o, M.door, 0.35, 4.4, 6.4, W / 2 + 0.2, 0.3, z);
    }
    const sign = new THREE.Mesh(this.g.box, [this._adMat(String(p.name ?? '').toUpperCase(), '#1c1c20', '#f97316'), M.orange, M.orange, M.orange, M.orange, M.orange]);
    sign.scale.set(0.35, 1.6, 15); sign.position.set(W / 2 + 0.3, H - 0.6, 0);
    o.add(sign);
    // stacks of tyres by the doors
    for (const [x, z] of [[W / 2 + 2, -D / 2 + 1.5], [W / 2 + 2, D / 2 - 1.5], [W / 2 + 3.6, D / 2 - 1.5]]) {
      for (let k = 0; k < 4; k++) this._cyl(o, M.tyre, 0.45, 0.3, x, 0.3 + k * 0.31, z);
    }
    return o;
  }

  billboard(p) {
    const o = new THREE.Group(), M = this.m;
    for (const z of [-3.5, 3.5]) this._box(o, M.post, 0.35, 5, 0.35, 0, 0, z);
    const face = this._adMat(p.text, p.bg, p.fg);
    const panel = new THREE.Mesh(this.g.box, [face, M.panelBack, M.panelBack, M.panelBack, M.panelBack, M.panelBack]);
    panel.scale.set(0.3, 4.2, 11); panel.position.y = 6.9;
    panel.castShadow = this.highQ;
    o.add(panel);
    return o;
  }

  /** Green direction sign facing oncoming drivers: the road ahead and which way it goes. */
  sign(p) {
    const o = new THREE.Group(), M = this.m;
    for (const x of [-2.1, 2.1]) this._box(o, M.post, 0.18, 4.4, 0.18, x, 0, -0.1);
    const face = this._signMat(p.text, p.left, p.right);
    const board = new THREE.Mesh(this.g.box, [M.signGreen, M.signGreen, M.signGreen, M.signGreen, face, M.panelBack]);
    board.scale.set(5.4, 1.7, 0.14); board.position.y = 3.7;
    o.add(board);
    return o;
  }

  /** Free the kit's shared materials, geometries and advert textures (when leaving Free Roam). */
  dispose() {
    for (const v of Object.values(this.m)) for (const m of [].concat(v)) m.dispose();
    for (const g of Object.values(this.g)) g.dispose();
    for (const m of this.adTextures.values()) { m.map.dispose(); m.dispose(); }
    this.adTextures.clear();
    for (const m of this.signTextures.values()) { m.map.dispose(); m.dispose(); }
    this.signTextures.clear();
  }

  _signMat(text, left, right) {
    const key = `${text}|${left ? 1 : 0}|${right ? 1 : 0}`;
    if (!this.signTextures.has(key)) {
      const t = signTexture(text, left, right);
      const m = new THREE.MeshStandardMaterial({ map: t, roughness: 0.5 });
      t.userData.shared = true; m.userData.shared = true;   // kit-owned, freed in dispose()
      this.signTextures.set(key, m);
    }
    return this.signTextures.get(key);
  }

  _adMat(text, bg, fg) {
    const key = `${text}|${bg}|${fg}`;
    if (!this.adTextures.has(key)) {
      const c = document.createElement('canvas'); c.width = 1024; c.height = 400;
      const ctx = c.getContext('2d');
      ctx.fillStyle = bg; ctx.fillRect(0, 0, 1024, 400);
      ctx.fillStyle = fg; ctx.fillRect(0, 0, 1024, 18); ctx.fillRect(0, 382, 1024, 18);
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      let px = 150;
      ctx.font = `italic 900 ${px}px Arial`;
      while (px > 40 && ctx.measureText(text).width > 940) { px -= 6; ctx.font = `italic 900 ${px}px Arial`; }
      ctx.fillText(text, 512, 205);
      const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
      const m = new THREE.MeshStandardMaterial({ map: t, roughness: 0.55 });
      t.userData.shared = true; m.userData.shared = true;
      this.adTextures.set(key, m);
    }
    return this.adTextures.get(key);
  }
}

/**
 * Add every mesh under `holder` to `group` merged into one mesh per material (multi-
 * material meshes are split by their geometry groups). Plain-coloured materials are folded
 * together into shared surface materials (surface.js), so a village's dozens of wall, roof,
 * door and trim colours cost a few draw calls, not one each. The parts' geometries are
 * copied, so `holder` itself is thrown away.
 */
export function mergeByMaterial(group, holder, castShadow = false) {
  if (holder.visible === false) return;   // an invisible root must not resurrect (W10-14, same as Batcher.absorb G4)
  const batches = new Map();
  holder.updateMatrixWorld(true);
  holder.traverse(m => {
    if (!m.isMesh || m.visible === false) return;
    for (let a = m.parent; a && a !== holder; a = a.parent) if (a.visible === false) return;
    if (!m.geometry?.attributes?.position) return;
    const mats = Array.isArray(m.material) ? m.material : [m.material];
    const indexCount = m.geometry.index ? m.geometry.index.count : m.geometry.attributes.position.count;
    // Same contract as the carkit copy, adapted to this signature (holder is
    // thrown away, parts are split by group): only the range three.js would
    // actually draw is merged. A material array with no groups draws nothing
    // (never the whole mesh in material 0); a partial drawRange intersects
    // each group range; empty/out-of-range groups contribute nothing.
    // castShadow (the parameter) and receiveShadow stay uniform by design;
    // renderOrder/layers are keyed and copied so they cannot collapse.
    const groups = Array.isArray(m.material)
      ? (m.geometry.groups?.length ? m.geometry.groups : [])
      : [{ start: 0, count: indexCount, materialIndex: 0 }];
    const dr = m.geometry.drawRange;
    const drStart = dr && Number.isFinite(dr.start) ? Math.max(0, dr.start) : 0;
    const drEnd = dr && Number.isFinite(dr.count) ? drStart + Math.max(0, dr.count) : Infinity;
    for (const g of groups) {
      const mat = mats[g.materialIndex];
      if (!mat || !Number.isFinite(g.start)) continue;
      const start = Math.max(g.start, drStart, 0);
      const end = Math.min(g.start + (Number.isFinite(g.count) ? g.count : indexCount), drEnd, indexCount);
      if (end <= start) continue;
      const fk = foldKey(mat);
      const key = [fk ? 'fold:' + fk : 'mat:' + mat.id, m.renderOrder, m.layers.mask].join('|');
      if (!batches.has(key)) batches.set(key, { fk, like: mat, renderOrder: m.renderOrder, layers: m.layers.mask, parts: [] });
      batches.get(key).parts.push({ geo: m.geometry, matrix: m.matrixWorld, start, count: end - start, mat });
    }
  });
  for (const { fk, like, renderOrder, layers, parts } of batches.values()) {
    const mesh = new THREE.Mesh(mergeParts(parts, fk ? like.type === 'MeshPhysicalMaterial' : null), fk ? surfaceMaterial(fk, like) : like);
    mesh.receiveShadow = true; mesh.castShadow = castShadow;
    mesh.renderOrder = renderOrder; mesh.layers.mask = layers;
    group.add(mesh);
  }
}

/**
 * One indexed geometry from parts { geo, matrix, start, count, mat } (an index range of geo).
 * `surface` (null, or whether the fold group is physical) adds the surface attributes.
 */
function mergeParts(parts, surface = null) {
  // Plan each part's copied vertices first (W10-3 / G18 bounded subset): a
  // part that references only a subset of its geometry (one material group
  // of a multi-material box) copies just the referenced vertices, remapped
  // through a per-part Map, instead of duplicating the whole geometry per
  // group. A part covering the whole geometry keeps the direct copy path.
  const plans = parts.map((p) => {
    const P = p.geo.attributes.position, I = p.geo.index;
    const refs = new Array(p.count);
    for (let k = 0; k < p.count; k++) refs[k] = I ? I.getX(p.start + k) : p.start + k;
    const remap = new Map();
    for (const r of refs) if (!remap.has(r)) remap.set(r, remap.size);
    const whole = remap.size >= P.count;
    return { refs, remap, whole, copied: whole ? P.count : remap.size };
  });
  let nv = 0, ni = 0;
  parts.forEach((p, i) => { nv += plans[i].copied; ni += p.count; });
  const pos = new Float32Array(nv * 3), nor = new Float32Array(nv * 3), uv = new Float32Array(nv * 2), idx = new Uint32Array(ni);
  const surf = surface === null ? null : surfaceArrays(nv, surface);
  const v = new THREE.Vector3(), nm = new THREE.Matrix3();
  let vo = 0, io = 0;
  parts.forEach((p, pi) => {
    const plan = plans[pi];
    const P = p.geo.attributes.position, N = p.geo.attributes.normal, U = p.geo.attributes.uv;
    nm.getNormalMatrix(p.matrix);
    const copyVertex = (src, dst) => {
      v.fromBufferAttribute(P, src).applyMatrix4(p.matrix); pos.set([v.x, v.y, v.z], dst * 3);
      if (N) { v.fromBufferAttribute(N, src).applyMatrix3(nm).normalize(); nor.set([v.x, v.y, v.z], dst * 3); }
      if (U) uv.set([U.getX(src), U.getY(src)], dst * 2);
    };
    if (plan.whole) {
      for (let k = 0; k < P.count; k++) copyVertex(k, vo + k);
      for (let k = 0; k < p.count; k++) idx[io + k] = plan.refs[k] + vo;
    } else {
      for (const [src, dst] of plan.remap) copyVertex(src, vo + dst);
      for (let k = 0; k < p.count; k++) idx[io + k] = plan.remap.get(plan.refs[k]) + vo;
    }
    if (surf) writeSurface(surf, vo, plan.copied, p.mat);
    vo += plan.copied; io += p.count;
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  if (surf) setSurfaceAttributes(g, surf);
  g.setIndex(new THREE.BufferAttribute(idx, 1));
  return g;
}

function signTexture(text, left, right) {
  const c = document.createElement('canvas'); c.width = 640; c.height = 200;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#0f6b3a'; ctx.fillRect(0, 0, 640, 200);
  ctx.strokeStyle = '#fff'; ctx.lineWidth = 8; ctx.strokeRect(10, 10, 620, 180);
  ctx.fillStyle = '#fff'; ctx.textBaseline = 'middle'; ctx.textAlign = 'center';
  const arrow = (x, dir) => {
    ctx.beginPath();
    ctx.moveTo(x + dir * 46, 100); ctx.lineTo(x - dir * 4, 58); ctx.lineTo(x - dir * 4, 84); ctx.lineTo(x - dir * 42, 84);
    ctx.lineTo(x - dir * 42, 116); ctx.lineTo(x - dir * 4, 116); ctx.lineTo(x - dir * 4, 142); ctx.closePath(); ctx.fill();
  };
  if (left) arrow(70, -1);
  if (right) arrow(570, 1);
  const x0 = left ? 130 : 30, x1 = right ? 510 : 610;
  let px = 66;
  ctx.font = `700 ${px}px Arial`;
  while (px > 30 && ctx.measureText(text).width > x1 - x0) { px -= 3; ctx.font = `700 ${px}px Arial`; }
  ctx.fillText(text, (x0 + x1) / 2, 102);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
  return t;
}
