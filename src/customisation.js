// customisation.js — purchasable car customisation (13 Dec systems pass).
// Catalogue, tier pricing, buy/equip with no double-charge, save shape and
// the visual overlays applied to a built car mesh (garage turntable and the
// driven car share applyCustomVisuals).
//
// Save shape (profile.custom, whitelisted generically in career.js):
//   { [carId]: { owned: ['finish:pearl', ...],
//                equipped: { finish, tint, rims, spoiler, livery } } }
// Old saves have no `custom` key: every reader defaults to empty, so they
// load unchanged. Colour respray stays the existing 250-coin setPaint flow;
// `finish` here is the paint finish on top of whatever colour is chosen.
//
// Pricing (coins) by car class tier — Street (list < 25,000),
// Sport-GT (25,000-49,999), Hypercar (>= 50,000):
//   gloss finish        500 / 1,500 / 4,000
//   pearl/satin/matte 1,200 / 3,500 / 8,500
//   tint      300-900 / 800-2,200 / 2,000-5,000   (light/mid/dark)
//   rims    1,500-3,500 / 4,000-9,000 / 10,000-22,000 (incl. caliper colour)
//   spoiler 2,000-4,500 / 5,500-12,000 / 14,000-30,000
//   livery  1,000-2,500 / 3,000-7,500 / 8,000-18,000
import * as THREE from 'three';
import { getCar } from './data.js';
import { MINT_CARS, carAnchors } from './glbcars.js';
import { saveProfile } from './career.js';

export const CUSTOM_CATEGORIES = ['finish', 'tint', 'rims', 'spoiler', 'livery'];
export const CUSTOM_LABELS = { finish: 'Paint finish', tint: 'Window tint', rims: 'Rims + calipers', spoiler: 'Spoiler / aero', livery: 'Livery' };

// price: [street, sportGT, hypercar]
export const CUSTOM_ITEMS = [
  { cat: 'finish', id: 'gloss', name: 'Gloss', price: [500, 1500, 4000] },
  { cat: 'finish', id: 'pearl', name: 'Pearl', price: [1200, 3500, 8500] },
  { cat: 'finish', id: 'satin', name: 'Satin', price: [1200, 3500, 8500] },
  { cat: 'finish', id: 'matte', name: 'Matte', price: [1200, 3500, 8500] },
  { cat: 'tint', id: 'light', name: 'Light tint', price: [300, 800, 2000] },
  { cat: 'tint', id: 'mid', name: 'Mid tint', price: [600, 1500, 3500] },
  { cat: 'tint', id: 'dark', name: 'Dark tint', price: [900, 2200, 5000] },
  { cat: 'rims', id: 'street5', name: 'Street Five · red calipers', price: [1500, 4000, 10000], rim: 0xc8ccd1, caliper: 0xd9261c, spokes: 5 },
  { cat: 'rims', id: 'turbine', name: 'Turbine · gold calipers', price: [2500, 6500, 16000], rim: 0x2c2e33, caliper: 0xd99b00, spokes: 10 },
  { cat: 'rims', id: 'aero', name: 'Aero Disc · acid calipers', price: [3500, 9000, 22000], rim: 0xf0f0ee, caliper: 0x7ac70c, spokes: 0 },
  { cat: 'spoiler', id: 'lip', name: 'Lip spoiler', price: [2000, 5500, 14000] },
  { cat: 'spoiler', id: 'wing', name: 'GT wing', price: [3200, 8500, 22000] },
  { cat: 'spoiler', id: 'swan', name: 'Swan-neck wing', price: [4500, 12000, 30000] },
  { cat: 'livery', id: 'stripes', name: 'Velocity Stripes', price: [1000, 3000, 8000] },
  { cat: 'livery', id: 'roundel', name: 'Isle Roundel', price: [1750, 5250, 13000] },
  { cat: 'livery', id: 'fade', name: 'Night Fade', price: [2500, 7500, 18000] },
];
const itemOf = (cat, id) => CUSTOM_ITEMS.find(i => i.cat === cat && i.id === id) || null;

export function carTier(carId) {
  const price = getCar(carId)?.price || 0;
  return price >= 50000 ? 2 : price >= 25000 ? 1 : 0;
}
export const TIER_NAMES = ['Street', 'Sport-GT', 'Hypercar'];
export function customPrice(carId, cat, id) {
  const it = itemOf(cat, id);
  return it ? it.price[carTier(carId)] : null;
}

/** The customisation record for one car (created on write, never on read). */
export function customOf(profile, carId) {
  const rec = profile?.custom?.[carId];
  if (!rec || typeof rec !== 'object') return { owned: [], equipped: {} };
  return {
    owned: Array.isArray(rec.owned) ? rec.owned.filter(v => typeof v === 'string') : [],
    equipped: (rec.equipped && typeof rec.equipped === 'object' && !Array.isArray(rec.equipped)) ? rec.equipped : {},
  };
}
export const ownsCustom = (profile, carId, cat, id) => customOf(profile, carId).owned.includes(`${cat}:${id}`);
export const equippedCustom = (profile, carId) => customOf(profile, carId).equipped;

/**
 * Buy (if needed) and equip one item. Owned items equip free — never a
 * second charge. Returns { ok, charged, reason, cloudOk }.
 */
export function buyCustom(profile, carId, cat, id) {
  const it = itemOf(cat, id);
  if (!it || !profile?.cars?.includes(carId)) return { ok: false, charged: 0, reason: 'Not available', cloudOk: true };
  const price = it.price[carTier(carId)];
  const owned = ownsCustom(profile, carId, cat, id);
  if (!owned && profile.money < price) {
    return { ok: false, charged: 0, reason: `Need ${(price - profile.money).toLocaleString()} more coins`, cloudOk: true };
  }
  profile.custom = (profile.custom && typeof profile.custom === 'object' && !Array.isArray(profile.custom)) ? profile.custom : {};
  const rec = customOf(profile, carId);
  if (!owned) { profile.money -= price; rec.owned.push(`${cat}:${id}`); }
  rec.equipped = { ...rec.equipped, [cat]: id };
  profile.custom[carId] = rec;
  return { ok: true, charged: owned ? 0 : price, reason: '', cloudOk: saveProfile(profile) };
}

/** Unequip a category (free; the item stays owned). */
export function unequipCustom(profile, carId, cat) {
  if (!CUSTOM_CATEGORIES.includes(cat) || !profile?.custom?.[carId]) return { ok: false, cloudOk: true };
  const rec = customOf(profile, carId);
  delete rec.equipped[cat];
  profile.custom[carId] = rec;
  return { ok: true, cloudOk: saveProfile(profile) };
}

// ---------------------------------------------------------------- visuals
// The body is one opaque mesh with a zone shader (glbcars.js): there is no
// finish/tint uniform hook, so finish reads through env reflection strength
// (+ iridescence for pearl on the physical material) and tint through a
// dark translucent canopy shell over the cabin. Rims/spoiler/livery are
// overlay geometry parented to the wheel spin pivots / body, removed and
// rebuilt on every apply so re-equipping never stacks duplicates.
const OVERLAY = 'custom-overlay';
function disposeOverlay(root) {
  const olds = [];
  root.traverse(o => { if (o.name === OVERLAY) olds.push(o); });
  for (const old of olds) {
    old.parent?.remove(old);
    old.traverse(o => {
      if (o.geometry && !o.geometry.userData.shared) o.geometry.dispose();
      if (o.material && !o.material.userData.shared) o.material.dispose();
    });
  }
}
const std = (color, rough = 0.4, metal = 0.2, extra = {}) =>
  new THREE.MeshStandardMaterial({ color, roughness: rough, metalness: metal, envMapIntensity: 0.8, ...extra });

/**
 * Apply equipped customisation to a built car mesh (root group with
 * userData.wheels/body/anchors, as buildCarMesh returns). Safe to call
 * repeatedly and with an empty equipped set (clears overlays, restores
 * the finish defaults).
 */
export function applyCustomVisuals(mesh, shape, equipped = {}) {
  if (!mesh) return;
  disposeOverlay(mesh);
  const dims = MINT_CARS[shape]?.dims || { W: 2, H: 1.5, L: 4.6 };
  const anchors = mesh.userData.anchors || carAnchors(shape) || { spoilerSpan: 1.6, spoilerY: 1.0, spoilerZ: -2.0 };

  // Finish: env reflection + iridescence on the per-car paint material(s).
  const finish = equipped.finish || null;
  mesh.traverse(o => {
    const m = o.material;
    if (!m || m.userData?.role !== 'glb-paint') return;
    m.envMapIntensity = finish === 'matte' ? 0.18 : finish === 'satin' ? 0.38 : finish === 'pearl' ? 0.85 : 0.65;
    if ('iridescence' in m) m.iridescence = finish === 'pearl' ? 0.65 : finish ? 0.05 : m.iridescence;
    if ('clearcoatRoughness' in m) m.clearcoatRoughness = finish === 'matte' ? 0.6 : finish === 'satin' ? 0.3 : 0.03;
  });

  const g = new THREE.Group();
  g.name = OVERLAY;
  mesh.add(g);

  // Tint: translucent canopy shell over the cabin (alpha by darkness).
  const tintAlpha = { light: 0.14, mid: 0.26, dark: 0.42 }[equipped.tint];
  if (tintAlpha) {
    const shell = new THREE.Mesh(
      new THREE.SphereGeometry(1, 20, 12),
      new THREE.MeshStandardMaterial({ color: 0x0a0e14, roughness: 0.08, metalness: 0.1, transparent: true, opacity: tintAlpha, depthWrite: false, envMapIntensity: 1.2 }),
    );
    shell.scale.set(dims.W * 0.40, dims.H * 0.34, dims.L * 0.26);
    shell.position.set(0, dims.H * 0.70, dims.L * 0.02);
    shell.renderOrder = 3;
    g.add(shell);
  }

  // Spoiler / aero.
  if (equipped.spoiler) {
    const carbon = std(0x14161a, 0.32, 0.65);
    const span = anchors.spoilerSpan, y = anchors.spoilerY, z = anchors.spoilerZ;
    if (equipped.spoiler === 'lip') {
      const lip = new THREE.Mesh(new THREE.BoxGeometry(span * 0.92, 0.05, 0.30), carbon);
      lip.position.set(0, y + 0.04, z - 0.05); lip.rotation.x = -0.18; g.add(lip);
    } else {
      const lift = equipped.spoiler === 'swan' ? 0.34 : 0.22;
      const wing = new THREE.Mesh(new THREE.BoxGeometry(span, 0.045, 0.42), carbon);
      wing.position.set(0, y + lift, z); wing.rotation.x = 0.16; wing.castShadow = true; g.add(wing);
      for (const sx of [-1, 1]) {
        const plate = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.24, 0.5), carbon);
        plate.position.set(sx * span / 2, y + lift, z); g.add(plate);
        const strut = new THREE.Mesh(new THREE.BoxGeometry(0.06, lift, 0.10), carbon);
        strut.position.set(sx * span * (equipped.spoiler === 'swan' ? 0.16 : 0.34), y + lift / 2, z + (equipped.spoiler === 'swan' ? 0.12 : 0));
        if (equipped.spoiler === 'swan') strut.rotation.x = 0.5;
        g.add(strut);
      }
    }
  }

  // Livery: roof stripes / door roundels / dark fade band, as thin decals
  // floated 6 mm off the panels with polygon offset (no z-fighting).
  if (equipped.livery) {
    const decal = (color) => new THREE.MeshStandardMaterial({
      color, roughness: 0.5, metalness: 0.05, polygonOffset: true, polygonOffsetFactor: -2,
    });
    if (equipped.livery === 'stripes') {
      for (const sx of [-1, 1]) {
        const s = new THREE.Mesh(new THREE.BoxGeometry(dims.W * 0.11, 0.012, dims.L * 0.45), decal(0xf7f7f5));
        s.position.set(sx * dims.W * 0.10, dims.H * 0.90, dims.L * 0.03); s.rotation.x = 0.08; g.add(s);
      }
    } else if (equipped.livery === 'roundel') {
      for (const sx of [-1, 1]) {
        const disc = new THREE.Mesh(new THREE.CircleGeometry(dims.H * 0.20, 28), decal(0xf7f7f5));
        disc.position.set(sx * (dims.W / 2 + 0.006), dims.H * 0.52, dims.L * 0.02);
        disc.rotation.y = sx > 0 ? Math.PI / 2 : -Math.PI / 2; g.add(disc);
        const dot = new THREE.Mesh(new THREE.CircleGeometry(dims.H * 0.09, 20), decal(0xe01a12));
        dot.position.set(sx * (dims.W / 2 + 0.010), dims.H * 0.52, dims.L * 0.02);
        dot.rotation.y = disc.rotation.y; g.add(dot);
      }
    } else { // fade: dark band low on the flanks + rear
      for (const sx of [-1, 1]) {
        const band = new THREE.Mesh(new THREE.BoxGeometry(0.012, dims.H * 0.30, dims.L * 0.86), decal(0x14161a));
        band.position.set(sx * (dims.W / 2 + 0.004), dims.H * 0.30, 0); g.add(band);
      }
    }
  }

  // Rims + calipers: overlay face on each spin pivot (spins with the
  // wheel), caliper block on the non-spinning parent.
  const rimItem = itemOf('rims', equipped.rims);
  if (rimItem && Array.isArray(mesh.userData.wheels)) {
    const rimMat = std(rimItem.rim, 0.24, 0.9);
    const calMat = std(rimItem.caliper, 0.3, 0.15);
    for (const spin of mesh.userData.wheels) {
      const pivot = spin.parent; // camber group; its parent is the steer pivot at axle height
      const steer = pivot?.parent;
      const r = steer ? Math.max(0.2, steer.position.y) : 0.4; // axle height = wheel radius
      const side = steer && steer.position.x < 0 ? -1 : 1;
      const face = new THREE.Group();
      face.name = OVERLAY;
      const ring = new THREE.Mesh(new THREE.TorusGeometry(r * 0.58, r * 0.07, 8, 28), rimMat);
      ring.rotation.y = Math.PI / 2; face.add(ring);
      if (rimItem.spokes > 0) {
        for (let i = 0; i < rimItem.spokes; i++) {
          const a = (i / rimItem.spokes) * Math.PI * 2;
          const spoke = new THREE.Mesh(new THREE.BoxGeometry(0.035, r * 0.58, r * 0.13), rimMat);
          spoke.position.set(0, Math.cos(a) * r * 0.29, Math.sin(a) * r * 0.29);
          spoke.rotation.x = -a; face.add(spoke);
        }
      } else {
        const disc = new THREE.Mesh(new THREE.CircleGeometry(r * 0.60, 28), rimMat);
        disc.rotation.y = side > 0 ? Math.PI / 2 : -Math.PI / 2; face.add(disc);
      }
      const hub = new THREE.Mesh(new THREE.CylinderGeometry(r * 0.14, r * 0.14, 0.05, 14), rimMat);
      hub.rotation.z = Math.PI / 2; face.add(hub);
      face.position.x = side * r * 0.62;
      spin.add(face);
      if (pivot) {
        const cal = new THREE.Mesh(new THREE.BoxGeometry(0.07, r * 0.42, r * 0.30), calMat);
        cal.name = OVERLAY;
        cal.position.set(side * r * 0.52, r * 0.30, -r * 0.42);
        pivot.add(cal);
      }
    }
  }
  if (!g.children.length && !rimItem) mesh.remove(g);
}
