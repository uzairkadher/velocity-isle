// Car quality layer for the GLB roster cars: zone paint shader, procedural
// per-class wheels/brakes, exhausts, contact shadow and rear plate.
// Split out of glbcars.js so the menu graph (which only needs the loader,
// templates and factory colours) does not carry this code; it loads with
// the gameplay modules via carmodels.js.
import * as THREE from 'three';
import { mergeByMaterial } from './carkit.js';
import { MINT_CARS, FACTORY_PAINT, factoryPaint, carAnchors, glbTemplate } from './glbcars.js';

// ---------------------------------------------------------------------------
// Procedural wheels, one merged mesh per wheel (plus a caliper mesh, and
// on high quality a textured rotor face + sidewall-lettering ring).
// Merging by folded material (carkit mergeByMaterial) keeps a whole car
// at 12-18 draw calls where the old tyre+rim+5 spokes+hub set cost 35+.
// Geometry is cached per shape/axle/side/quality and shared by every
// clone; materials are shared. Outer face is +x for side=+1 (mirrored
// build for side=-1, so dish, tread direction and lettering read right).
//
// style: rim design per class. tread: road | at | mud | knobbly |
// monster | slick. caliper: [colour, finish] — powder | gloss | gold |
// plain. camber: degrees, visual only (fronts; rears half).
const WHEEL_STYLE = {
  classic: { style: 'steel', rim: 0x9aa0a8, rimRough: 0.42, rimMetal: 0.85, tread: 'road', rimFrac: 0.52, caliper: [0x8b9099, 'plain'], camber: 0 },
  raiden: { style: 'chunky6', rim: 0x3a3d44, rimRough: 0.38, rimMetal: 0.8, tread: 'at', rimFrac: 0.55, caliper: [0x9e0b0f, 'powder'], camber: -0.4 },
  muscle: { style: 'rally10', rim: 0xf0f0ee, rimRough: 0.34, rimMetal: 0.25, tread: 'mud', rimFrac: 0.60, caliper: [0xd99b00, 'powder'], camber: -0.8 },
  pony: { style: 'five', rim: 0xe6e8eb, rimRough: 0.16, rimMetal: 1.0, tread: 'road', rimFrac: 0.58, caliper: [0x9e0b0f, 'powder'], camber: -0.5 },
  rally: { style: 'steelcap', rim: 0x1c1d20, rimRough: 0.45, rimMetal: 0.6, tread: 'road', rimFrac: 0.54, caliper: [0x8b9099, 'plain'], camber: -0.3 },
  groupb: { style: 'beadlock', rim: 0x2c2e33, rimRough: 0.4, rimMetal: 0.8, tread: 'knobbly', rimFrac: 0.50, caliper: [0x59a80f, 'powder'], camber: -0.6, ring: 0xff6a00 },
  mamba: { style: 'wire', rim: 0xe6e8eb, rimRough: 0.14, rimMetal: 1.0, tread: 'road', rimFrac: 0.62, caliper: [0x9c7a3c, 'gold'], camber: -0.7 },
  super: { style: 'disc', rim: 0xc8ccd1, rimRough: 0.22, rimMetal: 1.0, tread: 'road', rimFrac: 0.60, caliper: [0x8b9099, 'plain'], camber: -0.2 },
  kaze: { style: 'beadlock', rim: 0x3a3d44, rimRough: 0.42, rimMetal: 0.8, tread: 'monster', rimFrac: 0.46, caliper: [0x59a80f, 'powder'], camber: 0, ring: 0x59a80f },
  v12: { style: 'twin5', rim: 0x24262b, rimRough: 0.3, rimMetal: 0.85, tread: 'road', rimFrac: 0.64, caliper: [0x9e0b0f, 'gloss'], camber: -1.0 },
  centro: { style: 'turbine', rim: 0x1d1f24, rimRough: 0.26, rimMetal: 0.9, tread: 'road', rimFrac: 0.66, caliper: [0x9c7a3c, 'gold'], camber: -1.0 },
  formula: { style: 'aero', rim: 0x17181c, rimRough: 0.34, rimMetal: 0.7, tread: 'slick', rimFrac: 0.62, caliper: [0x9c7a3c, 'gold'], camber: -1.4, ring: 0xc8102e },
};
const WHEEL_ENV = 0.7;   // one envMapIntensity for every folded wheel material: one fold group, one draw
let WHEEL_MATS = null;
function wheelMats() {
  if (WHEEL_MATS) return WHEEL_MATS;
  const S = (color, roughness, metalness, o = {}) => {
    const m = new THREE.MeshStandardMaterial({ color, roughness, metalness, envMapIntensity: WHEEL_ENV, ...o });
    m.userData.shared = true;
    return m;
  };
  WHEEL_MATS = {
    tyre: S(0x080809, 0.92, 0.0),          // solid black rubber (Uzair 13 Dec)
    tyreDust: S(0x0b0b0c, 0.95, 0.0),      // tread blocks: black, no grey dust wash
    shoulder: S(0x0a0a0b, 0.85, 0.0),      // shoulder: black, faint sheen only
    barrel: S(0x1d1e22, 0.5, 0.6),   // inward-flipped geometry, FrontSide so it folds with the wheel
    disc: S(0xa9adb4, 0.3, 1.0),           // rotor (low tier / rotor edge)
    hat: S(0x2b2d30, 0.38, 0.85),
    dark: S(0x17181c, 0.55, 0.4),
    steel: S(0x8b9099, 0.35, 0.9),
    chrome: S(0xe6e8eb, 0.08, 1.0),
    arm: S(0x232529, 0.6, 0.5),
    rimCache: new Map(),
  };
  return WHEEL_MATS;
}
function rimMat(spec) {
  const M = wheelMats();
  const key = `${spec.rim}|${spec.rimRough}|${spec.rimMetal}`;
  if (!M.rimCache.has(key)) {
    const m = new THREE.MeshStandardMaterial({ color: spec.rim, roughness: spec.rimRough, metalness: spec.rimMetal, envMapIntensity: WHEEL_ENV });
    m.userData.shared = true;
    M.rimCache.set(key, m);
  }
  return M.rimCache.get(key);
}

/** Canvas texture helper (shared, generated once). */
function canvasTex(w, h, draw) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  t.userData.shared = true;
  return t;
}

/** Sidewall lettering ring texture: fictional "VELOCITY" + size spec, radial. */
const LETTERING = new Map();
function letteringTex(kind) {
  if (LETTERING.has(kind)) return LETTERING.get(kind);
  const spec = { road: '265/35 R19', at: '285/65 R18', mud: '205/65 R15', knobbly: '31x10.5 R15', monster: '66x43 R25', slick: '405/720 R18' }[kind] || '265/35 R19';
  const ink = kind === 'slick' ? '#8a7a08' : '#3f4247';   // subtle on black rubber
  const t = canvasTex(512, 512, (x) => {
    x.clearRect(0, 0, 512, 512);
    x.fillStyle = ink; x.strokeStyle = ink; x.textAlign = 'center'; x.textBaseline = 'middle';
    // radial ribbing: fine ticks around the ring
    x.globalAlpha = 0.5; x.lineWidth = 2;
    for (let i = 0; i < 90; i++) {
      const a = (i / 90) * Math.PI * 2;
      x.beginPath();
      x.moveTo(256 + Math.cos(a) * 196, 256 + Math.sin(a) * 196);
      x.lineTo(256 + Math.cos(a) * 208, 256 + Math.sin(a) * 208);
      x.stroke();
    }
    x.globalAlpha = 0.95;
    const ringText = (text, radius, size, flip) => {
      x.font = `700 ${size}px Arial, sans-serif`;
      const step = (Math.PI * 0.78) / Math.max(1, text.length - 1);
      for (let i = 0; i < text.length; i++) {
        const a = -Math.PI / 2 + (flip ? 1 : -1) * (i - (text.length - 1) / 2) * step + (flip ? Math.PI : 0);
        x.save();
        x.translate(256 + Math.cos(a) * radius, 256 + Math.sin(a) * radius);
        x.rotate(a + (flip ? -Math.PI / 2 : Math.PI / 2));
        x.fillText(text[i], 0, 0);
        x.restore();
      }
    };
    ringText('VELOCITY', 220, 30, false);
    ringText(spec, 220, 24, true);
  });
  LETTERING.set(kind, t);
  return t;
}

/** Rotor face: concentric lathe grooves, swept band, drilled holes, slots, oxidised lip. */
let ROTOR_TEX = null;
function rotorTex() {
  if (ROTOR_TEX) return ROTOR_TEX;
  ROTOR_TEX = canvasTex(512, 512, (x) => {
    const cx = 256, cy = 256;
    x.fillStyle = '#585450'; x.beginPath(); x.arc(cx, cy, 256, 0, 7); x.fill();       // oxidised outer lip
    x.fillStyle = '#b4b8bf'; x.beginPath(); x.arc(cx, cy, 240, 0, 7); x.fill();       // swept face
    x.fillStyle = '#9ea3ab'; x.beginPath(); x.arc(cx, cy, 150, 0, 7); x.fill();       // inner swept tint
    x.fillStyle = '#2b2d30'; x.beginPath(); x.arc(cx, cy, 104, 0, 7); x.fill();       // hat
    // concentric grooves
    for (let r = 112; r < 238; r += 5) {
      x.strokeStyle = r % 10 ? 'rgba(70,74,80,0.35)' : 'rgba(240,242,245,0.35)';
      x.lineWidth = 1.4;
      x.beginPath(); x.arc(cx, cy, r, 0, 7); x.stroke();
    }
    // drilled holes, two staggered rings
    x.fillStyle = '#17181a';
    for (const [r, n, off] of [[196, 18, 0], [164, 14, 0.22]]) {
      for (let i = 0; i < n; i++) {
        const a = off + (i / n) * Math.PI * 2;
        x.beginPath(); x.arc(cx + Math.cos(a) * r, cy + Math.sin(a) * r, 7, 0, 7); x.fill();
      }
    }
    // slots
    x.strokeStyle = '#26282c'; x.lineWidth = 9; x.lineCap = 'round';
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      x.beginPath();
      x.arc(cx, cy, 214, a, a + 0.34);
      x.stroke();
    }
    // hat bolts
    x.fillStyle = '#8b9099';
    for (let i = 0; i < 5; i++) {
      const a = (i / 5) * Math.PI * 2;
      x.beginPath(); x.arc(cx + Math.cos(a) * 66, cy + Math.sin(a) * 66, 13, 0, 7); x.fill();
    }
  });
  return ROTOR_TEX;
}

/** Caliper decal: powder/enamel/gold ground with a VELOCITY stencil. */
const CALIPER_MATS = new Map();
function caliperMat(color, finish) {
  const key = `${color}|${finish}`;
  if (CALIPER_MATS.has(key)) return CALIPER_MATS.get(key);
  const hex = '#' + color.toString(16).padStart(6, '0');
  const ink = finish === 'plain' ? '#121316' : '#eaecef';
  const tex = canvasTex(512, 192, (x) => {
    x.fillStyle = hex; x.fillRect(0, 0, 512, 192);
    // powder-coat grain
    let seed = 11;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    x.globalAlpha = finish === 'gloss' ? 0.05 : 0.13;
    for (let i = 0; i < 2600; i++) { x.fillStyle = rnd() < 0.5 ? '#000' : '#fff'; x.fillRect(rnd() * 512, rnd() * 192, 2, 2); }
    x.globalAlpha = 1;
    x.fillStyle = ink; x.textAlign = 'center'; x.textBaseline = 'middle';
    x.font = 'italic 900 74px Arial, sans-serif';
    x.fillText('VELOCITY', 256, 98);
  });
  const m = new THREE.MeshPhysicalMaterial({
    map: tex, bumpMap: tex, bumpScale: 0.6,
    roughness: finish === 'gloss' ? 0.12 : finish === 'gold' ? 0.22 : 0.28,
    metalness: finish === 'gold' ? 0.85 : 0.15,
    clearcoat: finish === 'gloss' ? 1.0 : finish === 'gold' ? 0.8 : 0.45,
    clearcoatRoughness: finish === 'gloss' ? 0.03 : finish === 'gold' ? 0.06 : 0.18,
    ior: 1.5, envMapIntensity: 0.7,
  });
  m.userData.shared = true;
  CALIPER_MATS.set(key, m);
  return m;
}

const WHEEL_GEO_CACHE = new Map();

/**
 * Build (and cache) the merged wheel geometry set for one axle:
 * { spin: merged geometry+material, rotor, lettering, caliper, arms }.
 * All geometry is in wheel space: origin at the axle centre, outer face
 * toward side*x. Meshes are created per car from these shared assets.
 */
function wheelAssets(shape, axle, front, side, quality) {
  const spec = WHEEL_STYLE[shape] || WHEEL_STYLE.pony;
  const high = quality !== 'low';
  const key = `${shape}|${front ? 'f' : 'r'}|${side}|${high ? 'h' : 'l'}`;
  if (WHEEL_GEO_CACHE.has(key)) return WHEEL_GEO_CACHE.get(key);
  const M = wheelMats();
  const r = axle.r, w = axle.w, hw = w / 2, sx = side;
  const rimR = r * spec.rimFrac;
  const seg = high ? 40 : 26;
  const parts = [];   // {geo, mat, x,y,z, rx,ry,rz} in wheel space, outer = +sx
  const add = (geo, mat, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0) => parts.push({ geo, mat, x, y, z, rx, ry, rz });
  const cylX = (rad, len, n = 24, open = false) => {
    const g = new THREE.CylinderGeometry(rad, rad, len, n, 1, open);
    g.rotateZ(Math.PI / 2);
    return g;
  };

  // Tyre: lathe profile with rounded shoulders, sidewall bulge, rim protector.
  const sw = r - rimR;
  const prof = [
    [rimR + 0.004, -hw + 0.014], [rimR + sw * 0.32, -hw - 0.005], [r - sw * 0.28, -hw + 0.004],
    [r - 0.014, -hw + 0.02], [r, -hw + Math.min(0.05, w * 0.16)], [r, hw - Math.min(0.05, w * 0.16)],
    [r - 0.014, hw - 0.02], [r - sw * 0.28, hw - 0.004], [rimR + sw * 0.32, hw + 0.005], [rimR + 0.004, hw - 0.014],
  ].map(([a, b]) => new THREE.Vector2(a, b));
  const tyre = new THREE.LatheGeometry(prof, seg);
  tyre.rotateZ(-Math.PI / 2);
  add(tyre, M.tyre);
  // Shoulder sheen rings + sidewall rib rings (geometry, both faces).
  for (const s of [-1, 1]) {
    const ring = (rad, tube, mat, xoff) => {
      const g = new THREE.TorusGeometry(rad, tube, 6, seg);
      g.rotateY(Math.PI / 2);
      add(g, mat, s * xoff);
    };
    ring(r - sw * 0.16, 0.006, M.shoulder, hw - 0.012);
    ring(rimR + sw * 0.55, 0.004, M.tyreDust, hw + 0.002);
    ring(rimR + sw * 0.30, 0.004, M.tyreDust, hw + 0.004);
  }
  // Tread: merged blocks (chevron on off-road classes), grooves on road, none on slicks.
  const tread = spec.tread;
  if (tread === 'road') {
    for (const gx of [-0.28, 0, 0.28]) {
      const g = new THREE.TorusGeometry(r - 0.004, 0.007, 5, seg);
      g.rotateY(Math.PI / 2);
      add(g, M.dark, gx * w);
    }
    const n = high ? 30 : 20;
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2;
      for (const s of [-1, 1]) {
        const b = new THREE.BoxGeometry(w * 0.34, 0.008, r * 0.16);
        add(b, M.tyreDust, s * w * 0.26, Math.cos(a) * (r - 0.005), Math.sin(a) * (r - 0.005), -a, 0, s * 0.5);
      }
    }
  } else if (tread !== 'slick') {
    const big = tread === 'monster' ? 1.7 : tread === 'knobbly' ? 1.35 : tread === 'mud' ? 1.15 : 1.0;
    const n = Math.round((high ? 26 : 18) * (tread === 'monster' ? 0.8 : 1));
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2;
      for (const s of [-1, 1]) {
        const b = new THREE.BoxGeometry(w * 0.42, 0.032 * big, r * 0.20 * big);
        add(b, M.tyreDust, s * w * 0.24, Math.cos(a) * (r + 0.002), Math.sin(a) * (r + 0.002), -a, 0, s * (tread === 'monster' ? 0.65 : 0.45));
      }
      if (tread === 'knobbly' || tread === 'monster') {
        const b = new THREE.BoxGeometry(w * 0.3, 0.022 * big, r * 0.16 * big);
        add(b, M.tyreDust, 0, Math.cos(a + 0.12) * (r - 0.004), Math.sin(a + 0.12) * (r - 0.004), -(a + 0.12), 0, 0);
      }
    }
  }

  // Rim barrel + lip + brake disc/hat (disc face is a textured mesh on high).
  // Barrel winding/normals flipped inward: the visible surface through the
  // spokes is its inside, and FrontSide lets it fold into the wheel mesh.
  const barrelGeo = cylX(rimR, w - 0.02, high ? 32 : 20, true);
  {
    const idx = barrelGeo.index.array;
    for (let i = 0; i < idx.length; i += 3) { const t = idx[i + 1]; idx[i + 1] = idx[i + 2]; idx[i + 2] = t; }
    const n = barrelGeo.attributes.normal;
    for (let i = 0; i < n.count; i++) n.setXYZ(i, -n.getX(i), -n.getY(i), -n.getZ(i));
  }
  add(barrelGeo, M.barrel);
  const lip = new THREE.TorusGeometry(rimR - 0.004, 0.013, 6, seg);
  lip.rotateY(Math.PI / 2);
  add(lip, rimMat(spec), sx * (hw - 0.014));
  const discR = rimR * 0.82;
  const discX = sx * (hw - Math.min(0.13, w * 0.42));
  add(cylX(discR, 0.026, high ? 36 : 22), M.disc, discX);
  add(cylX(rimR * 0.38, 0.055, 20), M.hat, discX + sx * 0.028);

  // Spokes / faces per class. face = outer rim plane (inset from tyre face).
  const face = sx * (hw - 0.022);
  const hubR = Math.max(0.045, rimR * 0.20);
  const spoke = (ang, width, depth = 0.034, inset = 0.04, r0 = hubR, r1 = rimR - 0.008, mat = rimMat(spec), twist = 0) => {
    const len = Math.max(0.02, r1 - r0);
    const g = new THREE.BoxGeometry(depth, len, width);
    g.translate(0, r0 + len / 2, 0);
    if (twist) g.rotateY(twist);
    g.rotateZ(-sx * Math.atan2(inset, len));   // dish: hub inboard of the face
    g.rotateX(ang);
    add(g, mat, face - sx * inset);
  };
  const ringBolts = (n, rad, xoff, mat = M.steel, br = 0.011) => {
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2;
      add(cylX(br, 0.02, 6), mat, xoff, Math.cos(a) * rad, Math.sin(a) * rad);
    }
  };
  const style = spec.style;
  if (style === 'steel' || style === 'steelcap') {
    add(cylX(rimR * 0.97, 0.024, seg), rimMat(spec), face - sx * 0.03);
    const holes = style === 'steel' ? 10 : 8;
    for (let i = 0; i < holes; i++) {
      const a = (i / holes) * Math.PI * 2;
      add(cylX(rimR * 0.13, 0.03, 12), M.dark, face - sx * 0.028, Math.cos(a) * rimR * 0.66, Math.sin(a) * rimR * 0.66);
    }
    if (style === 'steelcap') {
      const cap = new THREE.SphereGeometry(rimR * 0.42, 24, 12);
      cap.scale(0.32, 1, 1);
      add(cap, M.chrome, face - sx * 0.01);
    }
  } else if (style === 'disc') {
    add(cylX(rimR * 0.98, 0.026, seg), rimMat(spec), face - sx * 0.028);
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      const slot = new THREE.BoxGeometry(0.03, rimR * 0.34, rimR * 0.10);
      slot.translate(0, rimR * 0.68, 0);
      slot.rotateX(a);
      add(slot, M.dark, face - sx * 0.024);
    }
    const cap = new THREE.SphereGeometry(rimR * 0.34, 24, 12);
    cap.scale(0.3, 1, 1);
    add(cap, M.chrome, face - sx * 0.012);
  } else if (style === 'aero') {
    add(cylX(rimR * 0.98, 0.02, seg), rimMat(spec), face - sx * 0.02);
    const ring = new THREE.TorusGeometry(rimR * 0.78, 0.014, 6, seg);
    ring.rotateY(Math.PI / 2);
    const ringMat = new THREE.MeshStandardMaterial({ color: spec.ring || 0xc8102e, roughness: 0.35, metalness: 0.3, envMapIntensity: WHEEL_ENV });
    ringMat.userData.shared = true;
    add(ring, ringMat, face - sx * 0.008);
    for (let i = 0; i < 5; i++) {
      const a = (i / 5) * Math.PI * 2;
      const vent = new THREE.BoxGeometry(0.024, rimR * 0.3, rimR * 0.16);
      vent.translate(0, rimR * 0.55, 0);
      vent.rotateX(a);
      add(vent, M.dark, face - sx * 0.014);
    }
  } else if (style === 'wire') {
    const n = high ? 28 : 18;
    for (let i = 0; i < n; i++) {
      const a0 = (i / n) * Math.PI * 2, a1 = a0 + (i % 2 ? 0.55 : -0.55);
      const hx = face - sx * (i % 3 === 0 ? 0.11 : 0.03);
      const p0 = new THREE.Vector3(hx, Math.cos(a0) * hubR * 1.15, Math.sin(a0) * hubR * 1.15);
      const p1 = new THREE.Vector3(face - sx * 0.055, Math.cos(a1) * (rimR - 0.012), Math.sin(a1) * (rimR - 0.012));
      const d = p1.clone().sub(p0), len = d.length();
      const g = new THREE.CylinderGeometry(0.0035, 0.0035, len, 4);
      g.translate(0, len / 2, 0);
      g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.normalize()));
      add(g, M.chrome, p0.x, p0.y, p0.z);
    }
    add(cylX(rimR * 0.97, 0.012, seg, true), M.chrome, face - sx * 0.05);
    // two-eared knock-off spinner
    add(cylX(0.052, 0.06, 10), M.chrome, face + sx * 0.01);
    add(new THREE.BoxGeometry(0.032, 0.21, 0.038), M.chrome, face + sx * 0.028);
  } else if (style === 'beadlock') {
    for (let i = 0; i < 6; i++) spoke((i / 6) * Math.PI * 2, rimR * 0.34, 0.05, 0.03);
    const ring = new THREE.TorusGeometry(rimR - 0.01, 0.022, 6, seg);
    ring.rotateY(Math.PI / 2);
    const ringMat = new THREE.MeshStandardMaterial({ color: spec.ring || 0x8b9099, roughness: 0.38, metalness: 0.6, envMapIntensity: WHEEL_ENV });
    ringMat.userData.shared = true;
    add(ring, ringMat, face - sx * 0.01);
    ringBolts(high ? 16 : 10, rimR - 0.01, face + sx * 0.004, M.steel, 0.012);
  } else if (style === 'chunky6') {
    for (let i = 0; i < 6; i++) spoke((i / 6) * Math.PI * 2, rimR * 0.30, 0.045, 0.035);
    ringBolts(12, rimR - 0.016, face - sx * 0.012, M.dark, 0.010);
  } else if (style === 'rally10') {
    for (let i = 0; i < 10; i++) spoke((i / 10) * Math.PI * 2, rimR * 0.15, 0.036, 0.03);
  } else if (style === 'twin5') {
    for (let i = 0; i < 5; i++) {
      const a = (i / 5) * Math.PI * 2;
      spoke(a - 0.14, rimR * 0.13, 0.04, 0.045);
      spoke(a + 0.14, rimR * 0.13, 0.04, 0.045);
    }
  } else if (style === 'turbine') {
    for (let i = 0; i < 12; i++) spoke((i / 12) * Math.PI * 2, rimR * 0.17, 0.03, 0.05, hubR, rimR - 0.008, rimMat(spec), sx * 0.6);
  } else {   // five: deep-dish chrome muscle
    for (let i = 0; i < 5; i++) spoke((i / 5) * Math.PI * 2, rimR * 0.30, 0.05, 0.075);
  }

  // Hub, lug nuts, centre cap, valve stem (not on wire/aero centre-lock).
  if (style !== 'wire') {
    add(cylX(hubR * 1.25, 0.055, 18), rimMat(spec), face - sx * 0.04);
    if (style === 'aero') {
      add(cylX(hubR * 0.62, 0.05, 6), M.steel, face - sx * 0.005);   // centre-lock nut
    } else {
      const lugs = style === 'beadlock' || style === 'chunky6' ? 6 : 5;
      ringBolts(lugs, hubR * 0.78, face - sx * 0.012, M.steel, Math.max(0.011, hubR * 0.20));
      add(cylX(hubR * 0.42, 0.03, 14), M.dark, face - sx * 0.008);
    }
  }
  const va = 0.7;
  add(cylX(0.008, 0.045, 6), M.dark, face - sx * 0.03, Math.cos(va) * (rimR - 0.03), Math.sin(va) * (rimR - 0.03), 0, 0, sx * 0.5);

  // Merge the spin parts into one folded mesh geometry.
  const holder = new THREE.Group();
  for (const p of parts) {
    const mesh = new THREE.Mesh(p.geo, p.mat);
    mesh.position.set(p.x, p.y, p.z);
    mesh.rotation.set(p.rx, p.ry, p.rz);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    holder.add(mesh);
  }
  for (const m of holder.children) m.geometry.clearGroups();
  mergeByMaterial(holder, { fold: true });
  // Fold groups: FrontSide parts and the DoubleSide barrel merge apart.
  const spinParts = holder.children.map((m) => { m.geometry.userData.shared = true; return { geo: m.geometry, mat: m.material }; });
  const out = { spinParts, discR, discX, rimR };

  // Textured rotor face + sidewall lettering (high tier only, +2 draws/wheel).
  if (high) {
    const rotor = new THREE.CircleGeometry(discR, 40);
    rotor.rotateY(sx > 0 ? Math.PI / 2 : -Math.PI / 2);
    rotor.translate(discX + sx * 0.0145, 0, 0);
    rotor.userData.shared = true;
    out.rotorGeo = rotor;
    if (!out.rotorMat) {
      out.rotorMat = new THREE.MeshStandardMaterial({
        map: rotorTex(), roughness: 0.24, metalness: 0.9, envMapIntensity: WHEEL_ENV, side: THREE.DoubleSide,
      });
      out.rotorMat.userData.shared = true;
    }
    const letterR = rimR + sw * 0.52;
    const ring = new THREE.RingGeometry(letterR - sw * 0.34, letterR + sw * 0.34, 48, 1);
    // RingGeometry UVs are planar over the outer radius: rescale so the
    // canvas ring (drawn at 196-256 px of 512) lands on the annulus.
    const uv = ring.attributes.uv, pos = ring.attributes.position;
    const outer = letterR + sw * 0.34;
    for (let i = 0; i < uv.count; i++) {
      uv.setXY(i, 0.5 + (pos.getX(i) / outer) * 0.5, 0.5 + (pos.getY(i) / outer) * 0.5);
    }
    ring.rotateY(sx > 0 ? Math.PI / 2 : -Math.PI / 2);
    ring.translate(sx * (hw + 0.006), 0, 0);
    ring.userData.shared = true;
    out.letterGeo = ring;
    let lt = letteringTex(spec.tread);
    if (sx > 0) {   // ring rotation mirrors the text on the +x face: flip U
      lt = lt.clone();
      lt.wrapS = THREE.RepeatWrapping;
      lt.repeat.x = -1;
      lt.needsUpdate = true;
      lt.userData.shared = true;
    }
    out.letterMat = new THREE.MeshStandardMaterial({
      map: lt, bumpMap: lt, bumpScale: 0.8, transparent: true, roughness: 0.5, metalness: 0,
      envMapIntensity: WHEEL_ENV, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1,
    });
    out.letterMat.userData.shared = true;
  }

  // Caliper (does not spin): multi-piston body + decal texture, on the
  // trailing side of the disc. Suspension arms where the wheel is exposed.
  const [calColor, calFinish] = spec.caliper;
  const calLen = discR * 0.88, calH = discR * 0.44;
  const calGeo = new THREE.BoxGeometry(0.062, calH, calLen);
  calGeo.userData.shared = true;
  out.caliperGeo = calGeo;
  out.caliperMat = caliperMat(calColor, calFinish);
  const calAngle = front ? -0.65 : 0.65;   // trailing edge, slightly high
  out.caliperPos = new THREE.Vector3(discX, Math.sin(0.9) * discR * 0.72, Math.cos(0.9) * discR * 0.72 * Math.sign(calAngle));
  out.caliperRotX = calAngle;
  // Piston bumps merged with the arms into one dark mesh (non-spinning).
  const armParts = [];
  for (let i = -1; i <= 1; i++) {
    const piston = cylX(calH * 0.22, 0.05, 12);
    armParts.push({ geo: piston, mat: M.hat, x: discX - sx * 0.012, y: out.caliperPos.y + i * calH * 0.02, z: out.caliperPos.z + i * calLen * 0.28 });
  }
  // Arch tub: dark liner disc just inboard of the tyre, merged with the
  // arms (no extra draw call), so the arch never shows through the body.
  const liner = new THREE.CircleGeometry(r * 1.04, high ? 28 : 18);
  liner.rotateY(sx > 0 ? Math.PI / 2 : -Math.PI / 2);   // faces outward, FrontSide folds with the arms
  armParts.push({ geo: liner, mat: M.dark, x: -sx * (hw + 0.035), y: 0, z: 0 });
  const exposed = ['groupb', 'kaze', 'formula', 'v12', 'centro', 'mamba'].includes(shape);
  if (exposed) {
    for (const dy of [r * 0.34, -r * 0.30]) {
      const arm = new THREE.BoxGeometry(0.42, 0.055, 0.09);
      armParts.push({ geo: arm, mat: M.arm, x: -sx * 0.16, y: dy, z: 0 });
    }
    const upright = new THREE.BoxGeometry(0.07, r * 0.85, 0.10);
    armParts.push({ geo: upright, mat: M.arm, x: -sx * 0.05, y: 0, z: 0 });
    const coil = cylX(0.045, 0.3, 10);
    armParts.push({ geo: coil, mat: M.dark, x: -sx * 0.2, y: r * 0.42, z: 0, rz: sx * 0.5 });
  }
  const armHolder = new THREE.Group();
  for (const p of armParts) {
    const mesh = new THREE.Mesh(p.geo, p.mat);
    mesh.position.set(p.x, p.y, p.z);
    if (p.rz) mesh.rotation.z = p.rz;
    mesh.castShadow = true;
    armHolder.add(mesh);
  }
  for (const m of armHolder.children) m.geometry.clearGroups();
  mergeByMaterial(armHolder, { fold: true });
  out.armParts = armHolder.children.map((m) => { m.geometry.userData.shared = true; return { geo: m.geometry, mat: m.material }; });

  WHEEL_GEO_CACHE.set(key, out);
  return out;
}

/** One procedural wheel on its steer (fronts) + camber + spin pivots. */
function buildWheel(shape, axle, side, front, quality) {
  const spec = WHEEL_STYLE[shape] || WHEEL_STYLE.pony;
  const a = wheelAssets(shape, axle, front, side, quality);
  const pivot = new THREE.Group();
  pivot.position.set(side * axle.x, axle.r, axle.z);
  if (front) pivot.userData.tag = 'steer';
  const camber = new THREE.Group();
  camber.rotation.z = side * (spec.camber * (front ? 1 : 0.5)) * Math.PI / 180;
  pivot.add(camber);
  const spin = new THREE.Group();
  spin.userData.tag = 'spin';
  camber.add(spin);
  const addMesh = (geo, mat, parent = spin) => {
    const mesh = new THREE.Mesh(geo, mat);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.userData.wheel = true;   // exhaust placement skips wheels
    parent.add(mesh);
    return mesh;
  };
  for (const part of a.spinParts) addMesh(part.geo, part.mat);
  if (a.rotorGeo) addMesh(a.rotorGeo, a.rotorMat);
  if (a.letterGeo) { const l = addMesh(a.letterGeo, a.letterMat); l.castShadow = false; l.renderOrder = 1; }
  const cal = addMesh(a.caliperGeo, a.caliperMat, camber);
  cal.position.copy(a.caliperPos);
  cal.rotation.x = a.caliperRotX;
  for (const part of a.armParts) addMesh(part.geo, part.mat, camber);
  return pivot;
}

/** Soft contact-shadow blob under the chassis (grounds the car when the
 * shadow map is off on low quality, and crisps the contact patch on high). */
let BLOB = null;
function contactShadow(dims) {
  if (!BLOB) {
    const tex = canvasTex(256, 256, (x) => {
      const g = x.createRadialGradient(128, 128, 10, 128, 128, 128);
      g.addColorStop(0, 'rgba(0,0,0,0.62)');
      g.addColorStop(0.62, 'rgba(0,0,0,0.42)');
      g.addColorStop(1, 'rgba(0,0,0,0)');
      x.fillStyle = g;
      x.fillRect(0, 0, 256, 256);
    });
    const geo = new THREE.PlaneGeometry(1, 1);
    geo.rotateX(-Math.PI / 2);
    geo.userData.shared = true;
    const mat = new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false });
    mat.userData.shared = true;
    BLOB = { geo, mat };
  }
  const m = new THREE.Mesh(BLOB.geo, BLOB.mat);
  m.scale.set(dims.W * 1.12, 1, dims.L * 1.04);
  m.position.y = 0.015;
  m.renderOrder = 1;
  m.userData.wheel = true;   // exhaust bounds skip it, like the wheels
  m.userData.contactShadow = true;
  return m;
}


/** Procedural orange-peel normal tile for the clearcoat (high tier). */
let PEEL_TEX = null;
function peelTex() {
  if (PEEL_TEX) return PEEL_TEX;
  PEEL_TEX = canvasTex(256, 256, (x) => {
    const img = x.createImageData(256, 256);
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const grid = [];
    for (let i = 0; i < 33 * 33; i++) grid.push(rnd());
    const val = (u, v) => {
      const gx = u * 32, gy = v * 32;
      const x0 = Math.floor(gx) % 32, y0 = Math.floor(gy) % 32;
      const x1 = (x0 + 1) % 32, y1 = (y0 + 1) % 32;
      const fx = gx - Math.floor(gx), fy = gy - Math.floor(gy);
      const a = grid[y0 * 33 + x0], b = grid[y0 * 33 + x1], c = grid[y1 * 33 + x0], d = grid[y1 * 33 + x1];
      return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy;
    };
    for (let j = 0; j < 256; j++) for (let i = 0; i < 256; i++) {
      const e = 1 / 256;
      const dx = (val((i + 1) * e, j * e) - val((i - 1) * e, j * e)) * 0.5;
      const dy = (val(i * e, (j + 1) * e) - val(i * e, (j - 1) * e)) * 0.5;
      const o = (j * 256 + i) * 4;
      img.data[o] = 128 + dx * 90;
      img.data[o + 1] = 128 + dy * 90;
      img.data[o + 2] = 255;
      img.data[o + 3] = 255;
    }
    x.putImageData(img, 0, 0);
  });
  PEEL_TEX.wrapS = PEEL_TEX.wrapT = THREE.RepeatWrapping;
  PEEL_TEX.repeat.set(20, 20);
  PEEL_TEX.colorSpace = THREE.NoColorSpace;
  return PEEL_TEX;
}

/**
 * Re-tint one body material to a paint colour, in the shader, on the
 * masked panels only (aPaintMask.r, the renamed COLOR_0), and classify
 * the unmasked texels into material zones. One single-mesh/single-
 * material GLB cannot carry separate glass/chrome/carbon materials, so
 * zones are detected from the baked texel colour + local position:
 *   paint   mask 1: metallic/solid/pearl per class, clearcoat 1,
 *           coat roughness 0.03, IOR 1.5, flake sparkle + fresnel flop
 *           (high tier), orange-peel clearcoat normal (high tier)
 *   glass   upper body, desaturated blue-grey: smoked tint over a
 *           darker interior gradient + seat silhouettes, roughness
 *           0.04, clearcoat 1 (fresnel env reflection; real transmission
 *           is impossible on a single opaque mesh)
 *   chrome  bright desaturated, not on a fascia: metallic 1,
 *           roughness 0.03, albedo #E6E8EB (never clipped white)
 *   lens    bright desaturated on front/rear fascia: projector/DRL
 *           treatment, cool emissive, blue-violet fresnel fringe;
 *           rear red lens emissive brightens with the brake uniform
 *   brushed mid-grey desaturated: metallic 1, roughness 0.24, aniso
 *   carbon  dark texel in aero positions (spoiler/splitter/mirrors,
 *           carbon classes only): procedural 2x2 twill weave,
 *           metallic 0.65, strand roughness 0.25-0.48, coat 1/0.02
 *   piano   dark upper side (B-pillar area): roughness 0.05, coat 1
 *   ABS     other dark trim: #16171A floor, roughness 0.42, micro-grain
 *   trim    everything else (interior, coloured trim): roughness 0.55
 * High tier is MeshPhysicalMaterial; low tier is MeshStandardMaterial
 * with the same zones minus clearcoat/flake/peel/anisotropy, so low
 * quality never pays for the expensive layers. The material is cloned
 * per car and tagged `glb-paint` so disposeCarMesh() frees it.
 */
// Glass band per shape: [zrMin, zrMax, yrMin, rearGlassFlag]. Windows are
// solid black (Uzair 13 Dec): texels inside the cabin band, on sloped or
// side surfaces (never the flat roof), with desaturated baked colour are
// glass even where the asset paint mask wrongly includes them (van
// windshield). Coloured paint is saturated, so it never matches; white /
// silver / black cars only match inside the cabin band.
const GLASS_BAND = {
  classic: [-0.02, 0.50, 0.56, 0], raiden: [-0.16, 0.34, 0.59, 1],
  muscle: [-0.26, 0.22, 0.54, 1], pony: [-0.28, 0.20, 0.60, 1],
  rally: [-0.20, 0.26, 0.57, 1], groupb: [-0.30, 0.16, 0.55, 0],
  mamba: [-0.34, 0.14, 0.62, 0], super: [-0.34, 0.10, 0.72, 1],
  kaze: [-0.18, 0.32, 0.58, 1], v12: [-0.32, 0.16, 0.60, 1],
  centro: [-0.34, 0.14, 0.67, 1], formula: [-0.34, 0.10, 0.58, 0],
};
function paintMaterial(mat, color, shape, quality) {
  if (!mat || typeof mat.clone !== 'function') return mat;
  const high = quality !== 'low';
  const cfg = MINT_CARS[shape];
  const fp = FACTORY_PAINT[shape] || { type: 'metallic', shade: [0.42, 0.74] };
  const paintType = fp.type;
  const m = high ? new THREE.MeshPhysicalMaterial() : new THREE.MeshStandardMaterial();
  m.map = mat.map;
  // New GLBs ship metallicRoughness (384, G remapped 16+0.6G) + normal
  // (512) maps with factors 1.0/1.0. Scalars stay 1/1 so the map reads
  // true; the zone shader below scales its per-zone targets by the map
  // (paint recipe targets apply to map+scalar combined).
  m.roughnessMap = mat.roughnessMap || null;
  m.metalnessMap = mat.metalnessMap || null;
  m.normalMap = mat.normalMap || null;
  if (m.normalMap) m.normalScale = new THREE.Vector2(0.35, 0.35);   // faint panel lines only; 1.6 read as uneven panels
  m.side = mat.side;
  m.color.set(0xffffff);
  m.vertexColors = false;
  m.roughness = 1.0;
  m.metalness = 1.0;
  m.envMapIntensity = 0.5;
  if (high) {
    m.clearcoat = 1.0;
    m.clearcoatRoughness = 0.03;
    m.ior = 1.5;
    m.specularIntensity = 1.0;
    m.anisotropy = 0.6;   // zone-overridden in shader (carbon/brushed/paint)
    if (paintType === 'pearl') { m.iridescence = 0.38; m.iridescenceIOR = 1.3; }
    m.clearcoatNormalMap = peelTex();
    m.clearcoatNormalScale = new THREE.Vector2(0.02, 0.02);   // near-smooth coat: even reflections
  }
  m.userData.role = 'glb-paint';
  m.userData.shared = false;   // per-car clone: disposeScene must free it
  m.userData.idle = 0;
  m.userData.brake = 1;
  const brakeUniform = { value: 0 };
  m.userData.brakeUniform = brakeUniform;   // setBrakeLights drives this
  // Wear hook: x = dust/splatter 0..1 (subtle default), y = wet 0..1.
  // setCarWear() drives it; weather/damage systems can wire in later.
  const wearUniform = { value: new THREE.Vector2(0, 0) };   // no default dust: clean even paint
  m.userData.wearUniform = wearUniform;
  const paint = new THREE.Color(color ?? fp.color ?? 0xffffff);
  const paintOn = (color === null || color === undefined) && !fp.color ? 0 : 1;   // patrol factory: baked two-tone identity
  const dims = cfg ? new THREE.Vector3(cfg.dims.W, cfg.dims.H, cfg.dims.L) : new THREE.Vector3(2, 1.5, 5);
  const params = new THREE.Vector4(
    paintType === 'solid' ? 0.0 : 0.22,          // metallic (0.82 mirrored the env patchily)
    paintType === 'solid' ? 0.24 : paintType === 'pearl' ? 0.28 : 0.30, // base roughness
    paintType === 'metallic' ? 0.25 : paintType === 'pearl' ? 0.12 : 0.0,   // flake, subtle
    paintType === 'solid' ? 0.12 : 0.30,         // flop, subtle
  );
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uPaint = { value: paint };
    sh.uniforms.uPaintOn = { value: paintOn };
    sh.uniforms.uBrake = brakeUniform;
    sh.uniforms.uDims = { value: dims };
    sh.uniforms.uPaintParams = { value: params };
    sh.uniforms.uPaintShade = { value: new THREE.Vector3(fp.shade[0], fp.shade[1], fp.shade[2] || 1) };
    sh.uniforms.uCarbon = { value: fp.carbon ? 1 : 0 };
    sh.uniforms.uDetail = { value: high ? 1 : 0 };
    sh.uniforms.uWear = wearUniform;
    sh.uniforms.uStripe = { value: fp.stripes ? 1 : 0 };
    // Metro Van asset mask is patchy on the rear doors: large unmasked
    // areas carry the baked factory-white texel, which the zone rules
    // below read as lens/chrome and left as white patches under any
    // respray. Treat bright desaturated unmasked texels on the van's
    // rear-door panel as paint instead (taillights sit outboard of the
    // xr bound and are red, so they keep the lens zone).
    sh.uniforms.uRearPaint = { value: shape === 'classic' ? 1 : 0 };
    // Baked-luminance influence on paint: near-flat for even colour;
    // patrol keeps most of it so its black/white two-tone survives.
    sh.uniforms.uShadeAmt = { value: shape === 'rally' ? 0.85 : 0.12 };
    const gb = GLASS_BAND[shape] || [-0.3, 0.25, 0.58, 1];
    sh.uniforms.uGlass = { value: new THREE.Vector4(gb[0], gb[1], gb[2], gb[3]) };
    sh.uniforms.uRearLens = { value: shape === 'v12' ? 1 : 0 };   // Apex taillight strip is baked grey-green
    sh.uniforms.uStripeColor = { value: new THREE.Color(fp.stripes || 0xffffff) };
    sh.uniforms.uRoundel = { value: fp.roundel ? 1 : 0 };
    sh.uniforms.uRoundelColor = { value: new THREE.Color(fp.roundel || 0xffffff) };
    sh.vertexShader = 'attribute vec4 aPaintMask;\nvarying float vPaintMask;\nvarying vec3 vLocal;\nvarying vec3 vLocalNormal;\n'
      + sh.vertexShader.replace('#include <begin_vertex>',
        '#include <begin_vertex>\n  vPaintMask = aPaintMask.r;\n  vLocal = position;\n  vLocalNormal = normal;');
    const zoneGLSL = `
      float gRough = 0.55; float gMetal = 0.05; float gCoat = 0.3; float gCoatRough = 0.2;
      float gAniso = 0.0; vec3 gEmissive = vec3(0.0);
      float gPaint = 0.0; float gGlass = 0.0; float gLens = 0.0; float gCarbon = 0.0; float gAbs = 0.0;
      float gHash(vec3 p) { return fract(sin(dot(p, vec3(12.9898, 78.233, 37.719))) * 43758.5453); }
    `;
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
        uniform vec3 uPaint; uniform float uPaintOn; uniform float uBrake; uniform vec3 uDims;
        uniform vec4 uPaintParams; uniform vec3 uPaintShade;
        uniform float uCarbon; uniform float uDetail; uniform vec2 uWear;
        uniform float uStripe; uniform vec3 uStripeColor; uniform float uRearPaint; uniform float uShadeAmt; uniform vec4 uGlass; uniform float uRearLens;
        uniform float uRoundel; uniform vec3 uRoundelColor;
        varying float vPaintMask; varying vec3 vLocal; varying vec3 vLocalNormal;
        ${zoneGLSL}`)
      .replace('#include <map_fragment>', `#include <map_fragment>
      {
        vec3 tex = diffuseColor.rgb;
        float lum = dot(tex, vec3(0.299, 0.587, 0.114));
        float mx = max(tex.r, max(tex.g, tex.b));
        float mn = min(tex.r, min(tex.g, tex.b));
        float sat = mx > 0.001 ? (mx - mn) / mx : 0.0;
        float zr = vLocal.z / uDims.z;              // -0.5 rear .. +0.5 front
        float yr = vLocal.y / uDims.y;              // 0 ground .. 1 roof
        float xr = abs(vLocal.x) / (uDims.x * 0.5); // 0 centre .. 1 flank
        float front = smoothstep(0.34, 0.46, zr);
        float rear = smoothstep(0.34, 0.46, -zr);
        float fascia = max(front, rear);
        // Van rear-door mask holes (see uRearPaint): bright baked-white
        // texels on the rear panel are bodywork, not lens/chrome.
        float rearDoorPaint = uRearPaint * step(0.42, -zr) * step(0.16, yr) * (1.0 - step(0.80, yr))
          * (1.0 - step(0.82, xr)) * step(0.52, lum) * (1.0 - step(0.30, sat))
          * step(vLocalNormal.z, -0.40);
        // Solid black glass: cabin-band sloped/side desaturated texels,
        // masked or not (fixes the van windshield paint-mask bug), plus
        // the rear window where the shape has one. Flat roof (normal.y
        // high) and saturated paint never match.
        float glassLike = step(uGlass.z, yr) * step(uGlass.x, zr) * step(zr, uGlass.y)
          * (1.0 - step(0.86, abs(vLocalNormal.y))) * (1.0 - step(0.45, sat)) * step(0.006, lum);
        float rearGlass = uGlass.w * step(uGlass.z + 0.06, yr) * step(zr, uGlass.x - 0.03)
          * step(vLocalNormal.z, -0.40) * (1.0 - step(0.45, sat)) * (1.0 - step(0.88, xr)) * step(0.006, lum);
        if (glassLike > 0.5 || rearGlass > 0.5) {
          gGlass = 1.0;
          diffuseColor.rgb = vec3(0.004, 0.0045, 0.005);   // solid black glass
          gRough = 0.22; gMetal = 0.0; gCoat = 0.25; gCoatRough = 0.10; gAniso = 0.0;
        } else if (vPaintMask > 0.5 || rearDoorPaint > 0.5) {
          // Paint: respray/factory colour scaled by baked luminance so
          // panel shading and two-tone liveries survive; saturation
          // lifted a touch to hold vivid colour under AgX.
          gPaint = 1.0;
          float shadeCurve = uPaintShade.x + uPaintShade.y * pow(clamp(lum * 1.6, 0.0, 1.0), uPaintShade.z);
          vec3 painted = uPaint * mix(1.0, shadeCurve, uShadeAmt);   // near-flat: baked AO no longer blotches the paint
          float pl = dot(painted, vec3(0.299, 0.587, 0.114));
          diffuseColor.rgb = mix(tex, mix(vec3(pl), painted, 1.12), uPaintOn);
          if (uPaintOn < 0.5) {
            // Patrol factory two-tone, flattened to even black/white
            // (baked grey shading no longer reads as dirty panels).
            diffuseColor.rgb = mix(vec3(0.012, 0.012, 0.014), vec3(0.90, 0.91, 0.92), smoothstep(0.06, 0.16, lum));
          }
          gRough = uPaintParams.y; gMetal = uPaintParams.x;
          gCoat = 1.0; gCoatRough = 0.06; gAniso = 0.0;
          // Factory livery: matte vinyl twin stripes on top surfaces,
          // number roundel on the flanks (alpha-masked decal look).
          if (uStripe > 0.5 && vLocalNormal.y > 0.45) {
            float band = 1.0 - smoothstep(uDims.x * 0.040, uDims.x * 0.048, abs(abs(vLocal.x) - uDims.x * 0.115));
            diffuseColor.rgb = mix(diffuseColor.rgb, uStripeColor, band * 0.92);
            gRough = mix(gRough, 0.5, band); gMetal = mix(gMetal, 0.05, band);
          }
          if (uRoundel > 0.5 && abs(vLocalNormal.x) > 0.62) {
            float d = length(vec2(vLocal.z - uDims.z * 0.02, vLocal.y - uDims.y * 0.52));
            float disc = smoothstep(uDims.y * 0.175, uDims.y * 0.165, d);
            diffuseColor.rgb = mix(diffuseColor.rgb, uRoundelColor, disc * 0.92);
            gRough = mix(gRough, 0.5, disc); gMetal = mix(gMetal, 0.05, disc);
          }
          // Wear: road dust low on the body, wet look drops roughness.
          float dust = uWear.x * (1.0 - smoothstep(0.04, 0.34, yr));
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.075, 0.066, 0.055), dust * 0.5);
          gRough = mix(gRough, 0.62, dust * 0.6);
          gRough = mix(gRough, 0.10, uWear.y);
          gCoatRough = mix(gCoatRough, 0.008, uWear.y);
        } else if (tex.r > 0.16 && tex.r > tex.g * 2.1 && tex.r > tex.b * 1.7) {
          // Red lens / light bar / red trim: never renders black.
          diffuseColor.rgb = max(tex, vec3(0.22, 0.012, 0.010));
          gRough = 0.14; gMetal = 0.1; gCoat = 1.0; gCoatRough = 0.04; gLens = rear;
          gEmissive = vec3(0.85, 0.03, 0.02) * (rear > 0.3 ? (0.30 + uBrake * 1.9) : 0.55);
        } else if (tex.b > 0.14 && tex.b > tex.r * 1.9 && sat > 0.45) {
          // Blue light-bar / indicator lens.
          diffuseColor.rgb = max(tex, vec3(0.01, 0.05, 0.28));
          gRough = 0.14; gMetal = 0.1; gCoat = 1.0; gCoatRough = 0.04;
          gEmissive = vec3(0.03, 0.16, 0.9) * 0.55;
        } else if (uRearLens > 0.5 && rear > 0.30 && yr > 0.28 && yr < 0.62 && xr > 0.25 && sat < 0.55 && lum > 0.015 && lum < 0.45) {
          // Apex rear light strip: baked grey-green, force red lens so
          // the brake uniform brightens it like every other car.
          diffuseColor.rgb = vec3(0.22, 0.012, 0.010);
          gRough = 0.14; gMetal = 0.1; gCoat = 1.0; gCoatRough = 0.04; gLens = rear;
          gEmissive = vec3(0.85, 0.03, 0.02) * (0.30 + uBrake * 1.9);
        } else if (rear > 0.35 && yr > 0.22 && yr < 0.78 && tex.r > 0.028 && tex.r > tex.g * 1.28 && tex.r > tex.b * 1.15) {
          // Dull red rear lens (Apex taillight texels are not saturated
          // enough for the red-lens branch): brake emissive applies.
          diffuseColor.rgb = max(tex, vec3(0.20, 0.012, 0.010));
          gRough = 0.14; gMetal = 0.1; gCoat = 1.0; gCoatRough = 0.04; gLens = rear;
          gEmissive = vec3(0.85, 0.03, 0.02) * (0.30 + uBrake * 1.9);
        } else if (tex.r > 0.20 && tex.g > 0.045 && tex.g < tex.r * 0.72 && tex.b < tex.g * 0.55 && fascia > 0.25) {
          // Amber indicator on a fascia.
          diffuseColor.rgb = max(tex, vec3(0.30, 0.10, 0.008));
          gRough = 0.16; gMetal = 0.1; gCoat = 1.0; gCoatRough = 0.04;
          gEmissive = vec3(1.0, 0.42, 0.02) * 0.38;
        } else if (yr > 0.48 && abs(zr) < 0.46 && sat < 0.72 && lum > 0.012 && tex.b >= tex.r * 0.75) {
          // Unmasked glass / window surround: solid black, glossy streak
          // only (low coat, no interior fake, no sky tint wash).
          gGlass = 1.0;
          diffuseColor.rgb = vec3(0.004, 0.0045, 0.005);
          gRough = 0.22; gMetal = 0.0; gCoat = 0.25; gCoatRough = 0.10;
        } else if (lum > 0.52 && sat < 0.30) {
          if (fascia > 0.35) {
            // Headlight/taillight lens + reflector: bright internals,
            // DRL emissive at the front, never a black housing.
            gLens = front;
            diffuseColor.rgb = mix(tex, vec3(0.80, 0.88, 0.98), 0.72);
            gRough = 0.03; gMetal = 0.25; gCoat = 1.0; gCoatRough = 0.02;
            gEmissive = vec3(0.82, 0.90, 1.0) * (front > 0.35 ? 0.20 : 0.07);
          } else {
            // Chrome: albedo #E6E8EB, mirror roughness with micro variation.
            diffuseColor.rgb = vec3(0.79, 0.81, 0.84) * (0.72 + 0.38 * clamp(lum, 0.0, 1.0));
            gRough = 0.04;
            gMetal = 1.0; gCoat = 0.0;
          }
        } else if (uCarbon > 0.5 && lum < 0.075 && ((zr < -0.38 && yr > 0.78) || (zr > 0.42 && yr < 0.16) || (xr > 0.82 && yr > 0.46 && yr < 0.74 && zr > 0.04))) {
          // Carbon 2x2 twill in aero positions: procedural weave from
          // local position, strand roughness variation, glossy resin coat.
          gCarbon = 1.0;
          vec3 an = abs(normalize(vLocalNormal));
          vec2 wuv = an.x > an.y && an.x > an.z ? vLocal.zy : an.y > an.z ? vLocal.xz : vLocal.xy;
          vec2 cell = floor(wuv * 95.0);
          float over = mod(cell.x + cell.y, 2.0);
          float strand = 0.5 + 0.5 * sin((over > 0.5 ? wuv.x : wuv.y) * 597.0);
          float base = mix(0.016, 0.040, strand) * mix(0.85, 1.15, over);
          diffuseColor.rgb = vec3(base * 0.96, base, base * 1.10);
          gRough = mix(0.25, 0.48, strand); gMetal = 0.65;
          gCoat = 1.0; gCoatRough = 0.02; gAniso = 0.75;
        } else if (lum < 0.040 && yr > 0.46 && xr > 0.62) {
          // Piano black B-pillar / window surround: dark-glass gloss.
          diffuseColor.rgb = vec3(0.006, 0.0065, 0.0075);
          gRough = 0.05; gMetal = 0.0; gCoat = 1.0; gCoatRough = 0.02;
        } else if (lum < 0.085) {
          // Satin black ABS cladding/diffuser/arch liner: #16171A floor.
          gAbs = 1.0;
          diffuseColor.rgb = max(tex * 1.05, vec3(0.009, 0.0095, 0.011));
          if (front > 0.4 && yr < 0.52) {
            // Recessed radiator mesh behind the grille opening.
            vec2 mesh2 = abs(fract(vec2(vLocal.x, vLocal.y) * 90.0) - 0.5);
            float wire = smoothstep(0.42, 0.5, max(mesh2.x, mesh2.y));
            diffuseColor.rgb *= 0.55 + wire * 0.9;
          }
          gRough = 0.42; gMetal = 0.0; gCoat = 0.25; gCoatRough = 0.18;
        } else if (sat < 0.26 && lum > 0.15) {
          // Brushed aluminium trim: #C8CCD1, stretched roughness variation.
          diffuseColor.rgb = mix(tex, vec3(0.575, 0.60, 0.635) * (0.8 + 0.3 * clamp(lum, 0.0, 1.0)), 0.55);
          gRough = 0.26;
          gMetal = 1.0; gCoat = 0.0; gAniso = 0.85;
        } else {
          // Coloured trim / interior / livery details: keep the texel,
          // lift the shadows a touch so nothing crushes.
          diffuseColor.rgb = tex * 1.06 + vec3(0.004);
          gRough = 0.55; gMetal = 0.05; gCoat = 0.3; gCoatRough = 0.2;
        }
      }`)
      // Keep the MR map in play: zone target scaled by authored variation
      // (paint map G 0.30-0.45 -> x0.90-1.07, trim 0.55-0.75 -> rougher,
      // glass/chrome low G -> smoother). Metal map can only raise a zone
      // the classifier under-read (e.g. monster chrome), never lower paint.
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
        #ifdef USE_ROUGHNESSMAP
          roughnessFactor = (gPaint > 0.5 || gGlass > 0.5)
            ? gRough   // even paint/glass: authored MR variation stays out
            : clamp(gRough * (0.55 + 1.15 * roughnessFactor), 0.02, 0.95);
        #else
          roughnessFactor = gRough;
        #endif`)
      .replace('#include <metalnessmap_fragment>', `#include <metalnessmap_fragment>
        #ifdef USE_METALNESSMAP
          metalnessFactor = (gPaint > 0.5 || gGlass > 0.5)
            ? gMetal
            : clamp(max(gMetal, metalnessFactor * 0.9), 0.0, 1.0);
        #else
          metalnessFactor = gMetal;
        #endif`)
      .replace('#include <emissivemap_fragment>', 'totalEmissiveRadiance = gEmissive;');
    // Fresnel effects + base-normal detail, injected after the clearcoat
    // normal is taken so flake/carbon/ABS grain perturbs the base layer
    // only and the coat stays smooth (Blender recipe).
    const fresnelGLSL = `
      {
        vec3 viewDir = normalize(vViewPosition);
        float facing = clamp(dot(normal, viewDir), 0.0, 1.0);
        float fres = pow(1.0 - facing, 3.0);
        if (gPaint > 0.5) {
          // Flop: darker, hue-shifted at grazing angles.
          float flop = fres * uPaintParams.w;
          diffuseColor.rgb *= 1.0 - flop * 0.14;   // even colour, no hue-shift patchiness
          if (uDetail > 0.5 && uPaintParams.z > 0.01) {
            // Metallic flake: object-space cells, random tilt, sparkle
            // gated to facing angles so shadow/grazing stays clean.
            vec3 cell = floor(vLocal * 520.0);
            vec3 tilt = vec3(gHash(cell), gHash(cell + 17.0), gHash(cell + 43.0)) - 0.5;
            tilt -= normal * dot(tilt, normal);
            normal = normalize(normal + tilt * 0.03 * uPaintParams.z * smoothstep(0.25, 0.75, facing));
          }
        }
        if (gGlass > 0.5) diffuseColor.rgb += fres * vec3(0.012, 0.014, 0.016);   // faint streak on black glass
        if (gLens > 0.5) diffuseColor.rgb += fres * vec3(0.030, 0.085, 0.26);     // projector blue-violet fringe
        if (uDetail > 0.5 && gCarbon > 0.5) {
          vec3 cell = floor(vLocal * 46.0);
          vec3 tilt = vec3(gHash(cell + 5.0), gHash(cell + 23.0), gHash(cell + 59.0)) - 0.5;
          tilt -= normal * dot(tilt, normal);
          normal = normalize(normal + tilt * 0.05);
        }
        if (uDetail > 0.5 && gAbs > 0.5) {
          vec3 cell = floor(vLocal * 640.0);
          vec3 tilt = vec3(gHash(cell + 3.0), gHash(cell + 29.0), gHash(cell + 71.0)) - 0.5;
          tilt -= normal * dot(tilt, normal);
          normal = normalize(normal + tilt * 0.03);
        }
      }`;
    if (high) {
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <clearcoat_normal_fragment_maps>', '#include <clearcoat_normal_fragment_maps>\n' + fresnelGLSL)
        .replace('#include <lights_physical_fragment>',
          '#include <lights_physical_fragment>\n  material.clearcoat = gCoat;\n  material.clearcoatRoughness = gCoatRough;\n  material.anisotropy = gAniso;');
    } else {
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <normal_fragment_maps>', '#include <normal_fragment_maps>\n' + fresnelGLSL);
    }
  };
  m.customProgramCacheKey = () => (high ? 'glb-paint-v9-high' : 'glb-paint-v9-low');
  return m;
}

/** Paint the body mesh(es) of a cloned GLB car. Returns the body meshes
 * (the brake-light hook: their material carries the brake uniform). */
function applyGlbPaint(root, color, shape, quality) {
  const painted = new Map();
  const bodies = [];
  if (!root) return bodies;
  root.traverse((o) => {
    if (!o.isMesh || !o.userData.paintable) return;
    const src = o.material;
    if (!src || Array.isArray(src)) return;
    if (!painted.has(src)) painted.set(src, paintMaterial(src, color, shape, quality));
    o.material = painted.get(src);
    bodies.push(o);
  });
  return bodies;
}

/**
 * Clone a loaded GLB car, with the same userData contract as buildCarMesh():
 * { wheels, frontWheels, body, brakeLights, anchors }. Returns null if
 * not loaded (the caller falls back to the procedural car). `color` is the
 * respray paint (0xRRGGBB) or null for the per-class factory colour.
 * brakeLights is the body mesh list: setBrakeLights drives the brake
 * uniform in the paint shader, brightening the rear red lens zone.
 * Clones
 * share geometry with the template; body materials are cloned per car.
 * Do not clone() a built car: userData holds object references (wheels,
 * body) and three JSON-copies userData on clone, which throws on the
 * circular graph. Build a fresh car instead.
 */
export function buildGlbCarMesh(shape, color, quality = 'high') {
  const template = glbTemplate(shape);
  const cfg = MINT_CARS[shape];
  if (!template || !cfg) return null;
  const g = template.clone(true);
  let body = null;
  g.traverse((o) => { if (o.userData.tag === 'body') body = o; });
  // No respray chosen = the per-class factory colour, same shader.
  const bodies = applyGlbPaint(g, color ?? factoryPaint(shape), shape, quality);
  for (const [axle, front] of [[cfg.wheels.front, true], [cfg.wheels.rear, false]]) {
    for (const side of [1, -1]) g.add(buildWheel(shape, axle, side, front, quality));
  }
  g.add(contactShadow(cfg.dims));
  if (['classic', 'raiden', 'muscle', 'pony', 'rally', 'mamba', 'super'].includes(shape)) g.add(rearPlate(cfg.dims));
  const wheels = [], frontWheels = [];
  g.traverse((o) => {
    const tag = o.userData.tag;
    if (tag === 'spin') wheels.push(o);
    if (tag === 'steer') frontWheels.push(o);
  });
  g.userData = { wheels, frontWheels, body, brakeLights: bodies, anchors: carAnchors(shape) };
  attachExhausts(g, shape, 'glb');
  return g;
}

/** Exhaust pipes per shape: 1 for the van, the rally hatch and the
 * single-seater (central), 2 for everything else. */
const EXHAUST_COUNT = {
  classic: 1, muscle: 1, groupb: 2, formula: 1,
  raiden: 2, pony: 2, rally: 2, mamba: 2, super: 2, kaze: 2,
  v12: 2, centro: 2,
};

/** Shared exhaust assets: one merged mesh per pipe (dark pipe, chrome or
 * titanium-heat-tinted tip with real wall thickness at the lip, soot ring
 * and a recessed dark baffle so the tip has depth, never a flat cap).
 * Materials carry no `userData.role`, so disposeCarMesh leaves them alone. */
const EXHAUST_GEO = new Map();
function exhaustGeo(hero) {
  const key = hero ? 'titanium' : 'chrome';
  if (EXHAUST_GEO.has(key)) return EXHAUST_GEO.get(key);
  const S = (color, roughness, metalness) => {
    const m = new THREE.MeshStandardMaterial({ color, roughness, metalness, envMapIntensity: 0.8 });
    m.userData.shared = true;
    return m;
  };
  const holder = new THREE.Group();
  const add = (geo, mat, z) => {
    const mesh = new THREE.Mesh(geo, mat);
    mesh.rotation.x = Math.PI / 2;   // cylinder axis along Z, rear at local z=0
    mesh.position.z = z;
    holder.add(mesh);
  };
  const cyl = (r0, r1, len, open = false) => new THREE.CylinderGeometry(r0, r1, len, 18, 1, open);
  add(cyl(0.05, 0.05, 0.35), S(0x2a2d30, 0.35, 0.85), 0.26);                    // pipe
  if (hero) {
    // Titanium heat gradient toward the lip: silver, gold, violet, blue.
    add(cyl(0.068, 0.066, 0.05, true), S(0xc8ccd1, 0.22, 1.0), 0.095);
    add(cyl(0.069, 0.068, 0.035, true), S(0xc49a45, 0.26, 1.0), 0.055);
    add(cyl(0.070, 0.069, 0.025, true), S(0x7a3b8c, 0.24, 1.0), 0.028);
    add(cyl(0.071, 0.070, 0.018, true), S(0x1e4d8c, 0.22, 1.0), 0.009);
  } else {
    add(cyl(0.068, 0.066, 0.12, true), S(0xe6e8eb, 0.05, 1.0), 0.06);           // chrome tip
  }
  const lip = new THREE.TorusGeometry(0.064, 0.0075, 8, 22);                    // wall thickness
  const lipMesh = new THREE.Mesh(lip, S(hero ? 0x8a6a9c : 0xd7dade, 0.18, 1.0));
  lipMesh.position.z = 0.002;
  holder.add(lipMesh);
  const soot = new THREE.TorusGeometry(0.056, 0.006, 6, 20);
  const sootMesh = new THREE.Mesh(soot, S(0x141210, 0.9, 0.1));
  sootMesh.position.z = 0.016;
  holder.add(sootMesh);
  const baffle = new THREE.CircleGeometry(0.058, 20);
  baffle.rotateY(Math.PI);                                                      // faces rearward
  const baffleMesh = new THREE.Mesh(baffle, S(0x0a0a0b, 0.95, 0.1));
  baffleMesh.position.z = 0.055;                                                // recessed depth
  holder.add(baffleMesh);
  for (const m of holder.children) m.geometry.clearGroups();
  mergeByMaterial(holder, { fold: true });
  const parts = holder.children.map((m) => { m.geometry.userData.shared = true; return { geo: m.geometry, mat: m.material }; });
  EXHAUST_GEO.set(key, parts);
  return parts;
}
const HERO_EXHAUST = new Set(['v12', 'centro', 'formula', 'mamba']);

/**
 * Bolt exhaust pipes onto a built car group, measured from the car's own
 * bounds so they sit right on every model. The rear plane is measured at
 * pipe height near the pipe positions, so a rear wing/endplates behind the
 * bumper do not leave the pipes floating; the shadow proxy and glow halos
 * are excluded from every bound, so placement does not depend on whether
 * the car was built with a shadow proxy. The pipes
 * are cylinders along Z with a wider tip, their rear ends just past the
 * rearmost point, and the tip positions are stored on userData.exhaustTips
 * for the flame fx. Call after the group's userData is set: it extends it,
 * never replaces it. `variant` ('glb', 'proc:high', 'proc:low') keys the
 * placement cache: placement is deterministic per shape+variant and
 * colour-independent, so the vertex scan runs once, not per spawn. Callers
 * that cannot name their variant get the uncached scan.
 */
const EXHAUST_CACHE = new Map();
export function attachExhausts(group, shape, variant = '') {
  if (group.userData.exhaustTips) return group.userData.exhaustTips;   // never duplicate pipes
  const count = Object.prototype.hasOwnProperty.call(EXHAUST_COUNT, shape) ? EXHAUST_COUNT[shape] : 2;
  const parts = exhaustGeo(HERO_EXHAUST.has(shape));
  const cacheKey = variant ? `${String(shape)}|${variant}` : null;   // String(): Symbol shapes must not throw
  const cached = cacheKey ? EXHAUST_CACHE.get(cacheKey) : null;
  if (cached) return placeExhausts(group, parts, cached.xs, cached.y, cached.minZ);
  const body = group.userData.body || null;
  group.updateMatrixWorld(true);
  const skip = (o) => o.userData.shadowProxy || o.userData.exhaust || o.userData.wheel || o.material?.userData?.role === 'glow';
  const invGroup = group.matrixWorld.clone().invert();
  const meshBox = (root) => {
    const out = new THREE.Box3();
    root.traverse((o) => {
      if (!o.isMesh || skip(o) || !o.geometry?.attributes?.position) return;
      if (!o.geometry.boundingBox) o.geometry.computeBoundingBox();
      out.union(o.geometry.boundingBox.clone().applyMatrix4(new THREE.Matrix4().multiplyMatrices(invGroup, o.matrixWorld)));
    });
    return out;
  };
  const bodyBox = meshBox(body || group);
  const groupBox = body ? meshBox(group) : bodyBox;
  if (bodyBox.isEmpty() || !isFinite(bodyBox.min.x) || !isFinite(groupBox.min.z)) { group.userData.exhaustTips = []; return []; }
  const halfW = (bodyBox.max.x - bodyBox.min.x) / 2, cx = (bodyBox.max.x + bodyBox.min.x) / 2;
  const y = Math.max(0.22, Math.min(0.45, bodyBox.min.y + 0.12));   // just under the rear bumper
  // lateral positions as fractions of half-width: 1 pipe centre, 2 at ±0.45,
  // 4 at ±0.25 and ±0.55
  const fracs = count === 1 ? [0] : count === 2 ? [-0.45, 0.45] : [-0.55, -0.25, 0.25, 0.55];
  const xs = fracs.map((f) => cx + f * halfW);
  // Rear plane at pipe height, near a pipe: the rearmost low vertex there is
  // the bumper/diffuser, not the wing above it or the endplates outboard.
  let rearZ = Infinity;
  const v = new THREE.Vector3();
  group.traverse((o) => {
    if (!o.isMesh || skip(o)) return;
    const P = o.geometry?.attributes?.position;
    if (!P) return;
    const mtx = new THREE.Matrix4().multiplyMatrices(invGroup, o.matrixWorld);
    for (let i = 0; i < P.count; i++) {
      v.fromBufferAttribute(P, i).applyMatrix4(mtx);
      if (v.y < 0.02 || v.y > 0.55) continue;
      if (!xs.some((x) => Math.abs(v.x - x) < 0.32)) continue;
      if (v.z < rearZ) rearZ = v.z;
    }
  });
  const minZ = isFinite(rearZ) ? rearZ : groupBox.min.z;   // bumper plane (fallback: rearmost point)
  if (cacheKey) EXHAUST_CACHE.set(cacheKey, { xs: [...xs], y, minZ });
  return placeExhausts(group, parts, xs, y, minZ);
}

function placeExhausts(group, parts, xs, y, minZ) {
  const tips = [];
  for (const x of xs) {
    for (const part of parts) {
      const m = new THREE.Mesh(part.geo, part.mat);
      m.position.set(x, y, minZ - 0.08);   // tip rear plane just past the bumper
      m.castShadow = false;
      m.userData.exhaust = true;
      group.add(m);
    }
    tips.push(new THREE.Vector3(x, y, minZ - 0.08));
  }
  group.userData.exhaustTips = tips;
  return tips;
}

/** Wear/wet hook for weather + damage systems: dust 0..1, wet 0..1. */
export function setCarWear(mesh, dust, wet) {
  mesh?.traverse?.((o) => {
    const u = o.material?.userData?.wearUniform;
    if (u) u.value.set(
      Math.max(0, Math.min(1, Number.isFinite(dust) ? dust : 0.22)),
      Math.max(0, Math.min(1, Number.isFinite(wet) ? wet : 0)),
    );
  });
}

/** Fictional rear plate (VELOCITY / ISLE-01), stamped canvas texture. */
let PLATE = null;
function rearPlate(dims) {
  if (!PLATE) {
    const tex = canvasTex(512, 128, (x) => {
      x.fillStyle = '#eef0f2'; x.fillRect(0, 0, 512, 128);
      x.strokeStyle = '#14161a'; x.lineWidth = 10; x.strokeRect(8, 8, 496, 112);
      x.fillStyle = '#14161a'; x.textAlign = 'center'; x.textBaseline = 'middle';
      x.font = '900 62px Arial, sans-serif';
      x.fillText('ISLE-01', 256, 52);
      x.font = '700 30px Arial, sans-serif';
      x.fillText('V E L O C I T Y', 256, 102);
      x.fillStyle = '#8b9099';
      for (const sx of [26, 486]) { x.beginPath(); x.arc(sx, 26, 9, 0, 7); x.fill(); }
    });
    const geo = new THREE.BoxGeometry(0.46, 0.115, 0.012);
    geo.userData.shared = true;
    const mat = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.38, metalness: 0.1, envMapIntensity: 0.5 });
    mat.userData.shared = true;
    PLATE = { geo, mat };
  }
  const m = new THREE.Mesh(PLATE.geo, PLATE.mat);
  m.position.set(0, Math.max(0.42, dims.H * 0.36), -dims.L / 2 - 0.004);
  m.rotation.y = Math.PI;
  m.userData.wheel = true;   // exhaust bounds skip it
  return m;
}

