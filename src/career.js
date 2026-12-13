import { CARS, SERIES, UPGRADES, AI_DRIVERS, AI_COLORS, POINTS, RETIRED_CARS, PAINT_COST, PLAYER_COLORS, MILESTONES, CLEAN_LAP_COINS, CLEAN_LAP_XP, upgradeCost, effectiveStats, getCar, getSeries } from './data.js';
import { levelForXp } from './data.js';
import { platform } from './platform/index.js';

// All saves go through the platform layer: the portal's Data module on the portal,
// safe local storage everywhere else. Same keys as before.
const storage = () => platform.storage;

const KEY = 'velocityisle.save.v1';
const OLD_KEY = 'apexrush.save.v1'; // pre-rename save, migrated once on load

export function defaultRecords() {
  return { bestRace: {}, eventBest: {}, topSpeedKph: 0, longestDriftM: 0, escapes: 0, missions: 0, nearMisses: 0, cleanLaps: 0 };
}

export function defaultProfile() {
  return {
    name: 'You', money: 5000, cars: ['classic'], selected: 'classic', colorIndex: 0, paint: {}, custom: {},
    upgrades: { classic: { engine: 0, tires: 0, brakes: 0, aero: 0 } },
    series: {}, stats: { races: 0, wins: 0, podiums: 0, earned: 0 },
    bestLaps: {},
    records: defaultRecords(), milestones: [], seen: [], form: 0,
    settings: { quality: 'high', volume: 0.7, sound: true, p1Control: 'wasd', p2Control: 'arrows', shake: true, hudScale: 1, steerSens: 1 },
    horizon: defaultHorizon(),
  };
}

// Live mirrors of the two profile values other modules need without a profile
// handle (seriesField is called with only a series; input/race/HUD read
// settings per frame). Synced on load and on every save, so they can never
// drift from the saved profile for longer than one save.
const _live = { form: 0, settings: { shake: true, hudScale: 1, steerSens: 1 } };
export function liveForm() { return _live.form; }
export function liveSettings() { return _live.settings; }
function syncLive(profile) {
  if (!profile || typeof profile !== 'object') return;
  _live.form = Number.isFinite(profile.form) ? Math.max(-1, Math.min(1, profile.form)) : 0;
  const s = profile.settings || {};
  _live.settings = {
    shake: typeof s.shake === 'boolean' ? s.shake : true,
    hudScale: Number.isFinite(s.hudScale) ? Math.max(1, Math.min(1.3, s.hudScale)) : 1,
    steerSens: Number.isFinite(s.steerSens) ? Math.max(0.6, Math.min(1.6, s.steerSens)) : 1,
  };
}

/**
 * Free Roam progress: XP, best ratings per skill marker, collected boards, event results,
 * saved position, and where the player is in the first-drive guide ('new' → 'garage' →
 * 'event' → 'done'; null = not decided yet, see Horizon).
 */
export function defaultHorizon() {
  return { xp: 0, traps: {}, drifts: {}, zones: {}, boards: [], events: {}, discovered: [], pos: null, stats: { distance: 0 }, guide: null };
}

export function loadProfile() {
  try {
    if (storage().getItem(KEY) === null) {
      const old = storage().getItem(OLD_KEY);
      if (old !== null) { storage().setItem(KEY, old); storage().removeItem(OLD_KEY); }
    }
    const raw = storage().getItem(KEY);
    if (!raw) { const d0 = defaultProfile(); syncLive(d0); return d0; }
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) { const d0 = defaultProfile(); syncLive(d0); return d0; }
    const p = { ...parsed }; // copy: p.paint/upgrades/series/bestLaps are rebuilt below, and aliasing parsed would wipe each source before it is read
    const d = defaultProfile();
    // Hostile/corrupt values must not poison the wallet, renderer or physics:
    // validate the whole shape, not just money. (xp: 1e999 parses as Infinity
    // and used to hang levelForXp; wrong-typed collections threw later,
    // outside this try/catch.)
    const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
    const fin = (v, fb) => (Number.isFinite(v) ? v : fb);
    const nonNeg = (v, fb = 0) => Math.max(0, fin(v, fb));
    const paintIdx = (v) => (Number.isInteger(v) && v >= 0 && v < PLAYER_COLORS.length ? v : null);
    // '__proto__' would vanish into the points object's prototype setter, and
    // an AI driver's name would merge the player's points into that row.
    if (typeof p.name !== 'string' || !p.name || p.name.length > 40 || ['__proto__', 'constructor', 'prototype'].includes(p.name) || AI_DRIVERS.some(a => a.name === p.name)) p.name = d.name;
    p.money = nonNeg(p.money, d.money);
    p.cars = Array.isArray(p.cars) ? p.cars.filter(id => typeof id === 'string') : [];
    if (typeof p.selected !== 'string') p.selected = d.selected;
    p.colorIndex = paintIdx(p.colorIndex) ?? 0;
    p.paint = {};
    // Retired ids kept too: migrateCars transfers their paint to the replacement (like upgrades).
    for (const [id, v] of Object.entries(obj(parsed.paint))) { const i = paintIdx(v); if (i !== null && (CARS.some(c => c.id === id) || RETIRED_CARS[id])) p.paint[id] = i; }
    p.upgrades = {};
    for (const [id, lv] of Object.entries(obj(parsed.upgrades))) {
      if (!CARS.some(c => c.id === id) && !RETIRED_CARS[id]) continue; // retired kept: migrateCars transfers them
      const o = obj(lv), clean = {};
      for (const u of UPGRADES) clean[u.id] = Math.max(0, Math.min(u.maxLevel, Math.floor(fin(o[u.id], 0))));
      p.upgrades[id] = clean;
    }
    p.series = {};
    for (const [id, st] of Object.entries(obj(parsed.series))) {
      const series = SERIES.find(s => s.id === id);
      if (!series) continue; // unknown series: phantom state that re-saves forever
      const o = obj(st), points = Object.create(null); // null-proto: a '__proto__' row stays a row
      let nPoints = 0;
      for (const [name, v] of Object.entries(obj(o.points))) if (Number.isFinite(v) && name.length <= 40 && nPoints < 1000) { points[name] = Math.max(0, Math.min(10000, v)); nPoints++; }
      // event past the end left the series stuck: neither playable nor complete.
      const rawEvent = Math.floor(nonNeg(o.event));
      p.series[id] = {
        event: Math.min(rawEvent, series.events.length), points,
        complete: !!o.complete || rawEvent >= series.events.length,
        // 0/-5/1.5 would satisfy seriesLock's finalRank <= requireRank and unlock everything
        finalRank: Number.isInteger(o.finalRank) && o.finalRank >= 1 && o.finalRank <= 12 ? o.finalRank : null,
        results: Array.isArray(o.results) ? o.results.filter(r => r && typeof r === 'object' && !Array.isArray(r)).slice(0, 64)
          .map(r => ({ event: Math.floor(nonNeg(r.event)), position: Number.isInteger(r.position) && r.position >= 0 && r.position <= 12 ? r.position : 0 })) : [],
      };
    }
    // Customisation (customisation.js): per-car owned item ids + equipped
    // choices. Generic whitelist (catalogue validation lives in the lazy
    // customisation module, keeping it out of the menu graph): car ids
    // must be real, strings capped, collections bounded. Old saves have
    // no `custom` key and load with {}.
    p.custom = {};
    for (const [id, rec] of Object.entries(obj(parsed.custom))) {
      if (!CARS.some(c => c.id === id)) continue;
      const r = obj(rec);
      const owned = Array.isArray(r.owned)
        ? [...new Set(r.owned.filter(v => typeof v === 'string' && v.length <= 32))].slice(0, 64) : [];
      const equipped = {};
      for (const [cat, v] of Object.entries(obj(r.equipped))) {
        if (['finish', 'tint', 'rims', 'spoiler', 'livery'].includes(cat) && typeof v === 'string' && v.length <= 24) equipped[cat] = v;
      }
      if (owned.length || Object.keys(equipped).length) p.custom[id] = { owned, equipped };
    }
    p.bestLaps = {};
    let nBest = 0;
    for (const [k, v] of Object.entries(obj(parsed.bestLaps))) if (Number.isFinite(v) && v > 0 && k.length <= 64 && nBest < 1000) { p.bestLaps[k] = v; nBest++; }
    // Gate 2 records: same hostile-value rules as bestLaps (finite, sane
    // ceilings, capped maps). Unlisted fields are dropped by this whitelist,
    // so every new save field must be validated and copied here.
    const recIn = obj(parsed.records);
    const timeMap = (v) => {
      const out = {}; let n = 0;
      for (const [k, t] of Object.entries(obj(v))) {
        if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
        if (Number.isFinite(t) && t > 0 && t <= 21600 && k.length <= 64 && n < 1000) { out[k] = t; n++; }
      }
      return out;
    };
    const counter = (v, cap) => Math.max(0, Math.min(cap, Math.floor(fin(v, 0))));
    p.records = {
      bestRace: timeMap(recIn.bestRace), eventBest: timeMap(recIn.eventBest),
      topSpeedKph: Math.max(0, Math.min(600, fin(recIn.topSpeedKph, 0))),
      longestDriftM: Math.max(0, Math.min(100000, fin(recIn.longestDriftM, 0))),
      escapes: counter(recIn.escapes, 1e6), missions: counter(recIn.missions, 1e6),
      nearMisses: counter(recIn.nearMisses, 1e6), cleanLaps: counter(recIn.cleanLaps, 1e6),
    };
    const milestoneIds = new Set(MILESTONES.map(m => m.id));
    p.milestones = Array.isArray(parsed.milestones)
      ? [...new Set(parsed.milestones.filter(id => milestoneIds.has(id)))] : [];
    p.seen = Array.isArray(parsed.seen)
      ? [...new Set(parsed.seen.filter(v => typeof v === 'string' && v.length <= 32))].slice(0, 64) : [];
    p.form = Number.isFinite(parsed.form) ? Math.max(-1, Math.min(1, parsed.form)) : 0;
    const st = obj(p.stats);
    p.stats = { races: nonNeg(st.races), wins: nonNeg(st.wins), podiums: nonNeg(st.podiums), earned: nonNeg(st.earned) };
    const setIn = obj(p.settings);
    p.settings = {};
    for (const k of ['quality', 'volume', 'sound', 'p1Control', 'p2Control', 'touch', 'shake', 'hudScale', 'steerSens']) if (k in setIn) p.settings[k] = setIn[k];
    if (!['high', 'low'].includes(p.settings.quality)) p.settings.quality = d.settings.quality;
    p.settings.volume = Math.max(0, Math.min(1, fin(p.settings.volume, d.settings.volume)));
    if (typeof p.settings.sound !== 'boolean') p.settings.sound = d.settings.sound;
    for (const k of ['p1Control', 'p2Control']) if (typeof p.settings[k] !== 'string') p.settings[k] = d.settings[k];
    if (typeof p.settings.shake !== 'boolean') p.settings.shake = d.settings.shake;
    p.settings.hudScale = [1, 1.15, 1.3].includes(p.settings.hudScale) ? p.settings.hudScale : d.settings.hudScale;
    p.settings.steerSens = Number.isFinite(p.settings.steerSens) ? Math.max(0.6, Math.min(1.6, p.settings.steerSens)) : d.settings.steerSens;
    if (p.settings.touch !== undefined) {
      if (typeof p.settings.touch !== 'object' || p.settings.touch === null || Array.isArray(p.settings.touch)) delete p.settings.touch;
      else { const t = {}; for (const k of ['steer', 'sens', 'autoGas', 'size', 'swap', 'haptics', 'fullscreen', 'chosen', 'pos']) if (k in p.settings.touch) t[k] = p.settings.touch[k]; p.settings.touch = t; }
    }
    const hzIn = obj(p.horizon);
    const hz = { ...d.horizon }; // whitelist: extra keys are save bloat, not state
    hz.xp = nonNeg(hzIn.xp);
    for (const k of ['traps', 'drifts', 'zones', 'events']) {
      hz[k] = {};
      let n = 0;
      for (const [id, v] of Object.entries(obj(hzIn[k]))) if (Number.isFinite(v) && id.length <= 64 && n < 1000) { hz[k][id] = Math.max(0, Math.min(1e6, v)); n++; }
    }
    for (const k of ['boards', 'discovered', 'treasure']) hz[k] = Array.isArray(hzIn[k])
      ? [...new Set(hzIn[k].filter(v => typeof v === 'string' && v.length <= 64))].slice(0, 1000) : [];
    // pos is [x, z, heading]: length 2 left heading undefined and NaN'd the car
    hz.pos = Array.isArray(hzIn.pos) && hzIn.pos.length >= 3 && hzIn.pos.slice(0, 3).every(v => Number.isFinite(v)) ? hzIn.pos.slice(0, 3) : null;
    hz.stats = { distance: nonNeg(obj(hzIn.stats).distance) };
    hz.guide = typeof hzIn.guide === 'string' && hzIn.guide.length <= 32 ? hzIn.guide : null;
    // Systems state (feat-systems mirrors into horizon.systems): whitelist the
    // known keys with the same finite/clamp rules its restore path uses.
    // Before Gate 2 this key was dropped here, so wanted/fuel/business
    // progress silently reset on every reload.
    const sysIn = obj(hzIn.systems), sys = {};
    if (Number.isFinite(sysIn.fuel)) sys.fuel = Math.max(0, Math.min(100, sysIn.fuel));
    if (Number.isFinite(sysIn.damage)) sys.damage = Math.max(0, Math.min(100, sysIn.damage));
    if (Number.isFinite(sysIn.wanted)) sys.wanted = Math.max(0, Math.min(5, Math.round(sysIn.wanted)));
    if (Number.isFinite(sysIn.reputation)) sys.reputation = Math.max(0, Math.min(100, sysIn.reputation));
    if (Number.isFinite(sysIn.bizAcc)) sys.bizAcc = Math.max(0, Math.min(9.999, sysIn.bizAcc));
    if (Number.isFinite(sysIn.lastEscapeRewardAt) && sysIn.lastEscapeRewardAt > 0) sys.lastEscapeRewardAt = sysIn.lastEscapeRewardAt;
    if (['spring', 'summer', 'autumn', 'winter'].includes(sysIn.season)) sys.season = sysIn.season;
    if (['day', 'night'].includes(sysIn.time)) sys.time = sysIn.time;
    if (['off', 'low', 'high'].includes(sysIn.beam)) sys.beam = sysIn.beam;
    sys.businesses = {};
    let nBiz = 0;
    for (const [id, v] of Object.entries(obj(sysIn.businesses))) {
      if (id.length > 64 || nBiz >= 64) continue;
      const b = obj(v);
      sys.businesses[id] = { owned: !!b.owned, upgraded: !!b.upgraded, earnedToday: Math.max(0, Math.min(1000, fin(b.earnedToday, 0))) };
      nBiz++;
    }
    hz.systems = sys;
    const loaded = migrateCars({ ...d, ...p, settings: { ...d.settings, ...p.settings }, horizon: hz });
    syncLive(loaded);
    return loaded;
  } catch (e) { const d0 = defaultProfile(); syncLive(d0); return d0; }
}

/**
 * Swap cars that left the roster for their replacements: the replacement takes over the
 * retired car's upgrades, paint and selection; if the save already has it, the retired
 * car's price is refunded instead.
 */
function migrateCars(p) {
  const owned = [];
  const carsIn = p.cars || [];
  // Two retired cars can map to one replacement (proto + hyper -> fiamma):
  // the cheaper converts and the dearer refunds, whichever order the save
  // lists them in, so the same garage is always worth the same coins.
  // Upgrades/paint come from the converting car, or a refunded sibling if
  // the converting car has none, so progress is not lost either way.
  const byTarget = new Map(); // replacement id -> [retired ids present, deduped]
  for (const id of carsIn) {
    const r = RETIRED_CARS[id];
    if (!r) continue;
    if (!byTarget.has(r.to)) byTarget.set(r.to, []);
    if (!byTarget.get(r.to).includes(id)) byTarget.get(r.to).push(id);
  }
  const converter = new Map(); // replacement id -> retired id that becomes it (absent: all refund)
  const carry = new Map();     // replacement id -> { upgrades, paint } to transfer
  for (const [to, ids] of byTarget) {
    if (carsIn.includes(to)) continue; // already owns the replacement: every retired car refunds
    const conv = ids.reduce((a, b) => (RETIRED_CARS[b].price < RETIRED_CARS[a].price ? b : a));
    converter.set(to, conv);
    const upSrc = [conv, ...ids].find(id => p.upgrades && p.upgrades[id]);
    const paintSrc = [conv, ...ids].find(id => p.paint && p.paint[id] !== undefined);
    carry.set(to, {
      upgrades: upSrc ? p.upgrades[upSrc] : null,
      paint: paintSrc ? p.paint[paintSrc] : undefined,
    });
  }
  const seenRetired = new Set(); // a duplicated retired id must not refund twice
  for (const id of carsIn) {
    if (RETIRED_CARS[id]) { if (seenRetired.has(id)) continue; seenRetired.add(id); }
    const r = RETIRED_CARS[id];
    if (!r) { if (!owned.includes(id) && CARS.some(c => c.id === id)) owned.push(id); continue; }
    if (converter.get(r.to) === id) {
      owned.push(r.to);
      const c = carry.get(r.to);
      if (c.upgrades && !(p.upgrades && p.upgrades[r.to])) { p.upgrades = p.upgrades || {}; p.upgrades[r.to] = c.upgrades; }
      if (c.paint !== undefined && !(p.paint && p.paint[r.to] !== undefined)) { p.paint = p.paint || {}; p.paint[r.to] = c.paint; }
    } else p.money += r.price;
    if (p.upgrades) delete p.upgrades[id];
    if (p.paint) delete p.paint[id];
  }
  if (!owned.length) owned.push(CARS[0].id);
  p.cars = owned;
  if (RETIRED_CARS[p.selected]) p.selected = RETIRED_CARS[p.selected].to;
  if (!owned.includes(p.selected)) p.selected = owned[0];
  p.upgrades = p.upgrades || {};
  for (const id of owned) p.upgrades[id] = p.upgrades[id] || { engine: 0, tires: 0, brakes: 0, aero: 0 };
  // Paint only ever set on an owned car; drop entries for cars not owned
  // (retired leftovers, hostile saves) so they cannot re-save forever.
  p.paint = p.paint || {};
  for (const id of Object.keys(p.paint)) if (!owned.includes(id)) delete p.paint[id];
  return p;
}

export function saveProfile(p) {
  syncLive(p);
  try { return storage().setItem(KEY, JSON.stringify(p)) !== false; } catch (e) { return false; }
}

export function resetProfile() { try { storage().removeItem(KEY); storage().removeItem(OLD_KEY); } catch (e) { /* ignore */ } const d0 = defaultProfile(); syncLive(d0); return d0; } // OLD too, or the pre-rename save resurrects on next boot

export function seriesState(profile, id) {
  profile.series = profile.series || {};
  // Unknown id: hand back a fresh transient state instead of creating (and
  // later saving) phantom series state for any string.
  if (!SERIES.some(s => s.id === id)) return { event: 0, points: Object.create(null), complete: false, finalRank: null, results: [] };
  if (!profile.series[id]) profile.series[id] = { event: 0, points: Object.create(null), complete: false, finalRank: null, results: [] };
  const st = profile.series[id];
  if (!st.points || typeof st.points !== 'object') st.points = Object.create(null);
  else if (Object.getPrototypeOf(st.points) !== null) st.points = Object.assign(Object.create(null), st.points);
  if (!Array.isArray(st.results)) st.results = [];
  return st;
}

/** Why a championship is locked ({ rank, level } flags), or null when it is open. */
export function seriesLock(profile, series) {
  const st = profile.series[series.id];
  if (st && (st.event > 0 || st.complete)) return null;      // already started: never lock it again
  const req = series.requires ? profile.series[series.requires] : null;
  const rank = !!series.requires && !(req && req.complete && req.finalRank !== null && req.finalRank <= series.requireRank);
  const level = levelForXp((profile.horizon || {}).xp || 0).level < (series.level || 1);
  return rank || level ? { rank, level } : null;
}

export function isSeriesUnlocked(profile, series) { return !seriesLock(profile, series); }

export function playerStats(profile, carId = profile.selected) {
  const car = getCar(carId);
  // car.id, not carId: an unknown id falls back to the classic, and must not
  // pick up phantom upgrades stored under the unknown id.
  return effectiveStats(car, (profile.upgrades && profile.upgrades[car.id]) || {});
}

export function canBuyUpgrade(profile, carId, upId) {
  // Upgrades for an unowned car were charged, then wiped by buyCar's reset.
  if (!profile.cars?.includes(carId)) return { ok: false, reason: 'Not owned', cost: 0 };
  const car = getCar(carId);
  const lvl = (profile.upgrades[carId] || {})[upId] || 0;
  const up = UPGRADES.find(u => u.id === upId);
  if (!up) return { ok: false, reason: 'MAX', cost: 0 };
  if (lvl >= up.maxLevel) return { ok: false, reason: 'MAX', cost: 0 };
  const cost = upgradeCost(car, upId, lvl);
  return { ok: profile.money >= cost, cost, reason: profile.money >= cost ? '' : 'Not enough coins' };
}

/**
 * Buy an upgrade level. Returns { ok, cloudOk }: ok is whether the purchase
 * went through (false = already maxed or not enough coins); cloudOk is
 * whether the save reached the cloud — a cloud failure still keeps the
 * purchase in the local fallback copy, and the caller must say so (VEL-AUD-001).
 */
export function buyUpgrade(profile, carId, upId) {
  const r = canBuyUpgrade(profile, carId, upId);
  if (!r.ok) return { ok: false, cloudOk: true };
  profile.money -= r.cost;
  profile.upgrades[carId] = profile.upgrades[carId] || { engine: 0, tires: 0, brakes: 0, aero: 0 };
  profile.upgrades[carId][upId] = (profile.upgrades[carId][upId] || 0) + 1;
  return { ok: true, cloudOk: saveProfile(profile) };
}

/** A car's paint (index into PLAYER_COLORS). Each car keeps its own; colorIndex is the old single colour, used until a car is painted. */
export function paintOf(profile, carId = profile.selected) {
  const v = profile.paint && profile.paint[carId];
  const idx = v ?? profile.colorIndex ?? 0;
  return Number.isInteger(idx) && idx >= 0 && idx < PLAYER_COLORS.length ? idx : 0;
}

/**
 * The respray a player actually chose for a car, or null for the baked
 * factory finish. Rendering uses this: a car with no saved paint shows
 * its authored texture, and only a saved respray (per-car paint, or a
 * non-default legacy colorIndex from before per-car paint) tints it.
 * paintOf above stays for UI defaults that need some index.
 */
export function explicitPaintOf(profile, carId = profile.selected) {
  const v = profile.paint && profile.paint[carId];
  if (Number.isInteger(v) && v >= 0 && v < PLAYER_COLORS.length) return v;
  const legacy = profile.colorIndex;
  return Number.isInteger(legacy) && legacy > 0 && legacy < PLAYER_COLORS.length ? legacy : null;
}

/** Respray a car you own: PAINT_COST coins. Returns { ok, cloudOk } (see buyUpgrade):
 * ok is false (and nothing changes) if it is already that colour or you can't pay. */
export function setPaint(profile, carId, index) {
  if (!profile.cars?.includes(carId) || !Number.isInteger(index) || index < 0 || index >= PLAYER_COLORS.length) return { ok: false, cloudOk: true };
  if (explicitPaintOf(profile, carId) === index || profile.money < PAINT_COST) return { ok: false, cloudOk: true };
  profile.money -= PAINT_COST;
  profile.paint = profile.paint || {};
  profile.paint[carId] = index;
  return { ok: true, cloudOk: saveProfile(profile) };
}

/** Buy a car at the given price (H8: the garage passes the drifted market
 * price; when `price` is omitted the list price is charged, as before). */
export function buyCar(profile, carId, paint, price) {
  const car = CARS.find(c => c.id === carId);
  if (!car) return { ok: false, cloudOk: true }; // unknown id: getCar's fallback would charge for a phantom car
  const cost = price ?? car.price;
  // Integer coins only; 0 is only the free starter car (a broken market lookup
  // returning 0 must not give a paid car away), fractional prices poison money.
  if (!Number.isInteger(cost) || cost < 0 || (cost === 0 && car.price !== 0)) return { ok: false, cloudOk: true };
  if (paint !== undefined && (!Number.isInteger(paint) || paint < 0 || paint >= PLAYER_COLORS.length)) return { ok: false, cloudOk: true };
  if (profile.cars.includes(carId) || profile.money < cost) return { ok: false, cloudOk: true };
  profile.money -= cost;
  profile.cars.push(carId);
  if (paint !== undefined) { profile.paint = profile.paint || {}; profile.paint[carId] = paint; }
  profile.upgrades[carId] = { engine: 0, tires: 0, brakes: 0, aero: 0 };
  profile.selected = carId;
  return { ok: true, cloudOk: saveProfile(profile) };
}

/** Standings for a series: [{name, points, isPlayer}] sorted. */
export function standings(profile, seriesId) {
  const st = seriesState(profile, seriesId);
  const rows = Object.entries(st.points).map(([name, points]) => ({ name, points, isPlayer: name === profile.name }));
  rows.sort((a, b) => b.points - a.points || a.name.localeCompare(b.name));
  return rows;
}

/**
 * Build the AI field for a series (consistent across its events).
 * Career form adaptation (Gate 2): `form` in [-1, 1] is the player's recent
 * championship form (persisted, updated between events in applyCareerResult,
 * never mid-race). The field's skill scales by 1 + form * 0.06 (max +/-6%,
 * about +/-1% top speed via the 0.86+0.14*skill term). The player is never
 * slowed and no result is forced. Caps: Rookie never drops below aiSkill
 * 0.62, Legends never rises above 1.10. Callers that pass no form get the
 * live saved form (main.js builds the field with only the series).
 */
export function seriesField(series, form) {
  const tier = Number.isFinite(series?.tier) ? Math.max(1, Math.min(4, Math.floor(series.tier))) : 1;
  const tierCar = ['classic', 'hornet', 'fiamma', 'formula'][tier - 1] || 'formula';
  const lvl = Math.max(0, Math.min(5, tier - 1));
  const baseStats = effectiveStats(getCar(tierCar), { engine: lvl, tires: lvl, brakes: lvl, aero: lvl });
  const baseSkill = Number.isFinite(series.aiSkill) ? Math.max(0, Math.min(2, series.aiSkill)) : 1;
  const f = Number.isFinite(form) ? Math.max(-1, Math.min(1, form)) : liveForm();
  let aiSkill = baseSkill * (1 + f * 0.06);
  if (baseSkill <= 0.72) aiSkill = Math.max(Math.min(0.62, baseSkill), aiSkill);
  if (baseSkill >= 1.06) aiSkill = Math.min(Math.max(1.10, baseSkill), aiSkill);
  return AI_DRIVERS.slice(0, Math.max(0, Math.min(AI_DRIVERS.length, Math.floor(series.aiCount) || 0))).map((d, i) => {
    const skill = aiSkill * d.skill;
    const stats = { ...baseStats, maxSpeed: baseStats.maxSpeed * (0.86 + 0.14 * skill), accel: baseStats.accel * (0.88 + 0.12 * skill), grip: baseStats.grip * (0.9 + 0.1 * skill) };
    return { name: d.name, skill, color: AI_COLORS[i % AI_COLORS.length], stats, shape: getCar(tierCar).shape };
  });
}

/** Generic AI field for quick races. difficulty 0..1 */
export function quickField(count, difficulty, carId) {
  const car = getCar(carId);
  difficulty = Number.isFinite(difficulty) ? Math.max(0, Math.min(1, difficulty)) : 0; // NaN difficulty NaN'd every AI stat
  count = Math.max(0, Math.min(AI_DRIVERS.length, Math.floor(count) || 0));
  const lvl = Math.round(difficulty * 4);
  const base = effectiveStats(car, { engine: lvl, tires: lvl, brakes: lvl, aero: lvl });
  return AI_DRIVERS.slice(0, count).map((d, i) => {
    const skill = (0.72 + difficulty * 0.34) * d.skill;
    const stats = { ...base, maxSpeed: base.maxSpeed * (0.88 + 0.14 * skill), accel: base.accel * (0.9 + 0.12 * skill), grip: base.grip * (0.9 + 0.1 * skill) };
    return { name: d.name, skill, color: AI_COLORS[i % AI_COLORS.length], stats, shape: car.shape };
  });
}

/**
 * Apply a finished career race to the profile.
 * Returns { pointsEarned, money, position, seriesComplete, finalRank, championBonus, unlocked, cloudOk }:
 * cloudOk is whether the save reached the cloud (VEL-AUD-001) — the race still
 * counts locally when it is false, but the caller must say the sync failed.
 */
export function applyCareerResult(profile, seriesId, results) {
  let summary = { pointsEarned: 0, money: 0, position: 0, seriesComplete: false, finalRank: null, championBonus: 0, unlocked: null, cloudOk: true };
  const series = SERIES.find(s => s.id === seriesId);
  if (!series || !Array.isArray(results)) return summary; // unknown id must not score into the rookie series under a phantom state
  const st = seriesState(profile, seriesId);
  // A completed series pays once: a repeat call (double finish handling)
  // re-paid prize + champion bonus and re-counted stats every time.
  if (st.complete || st.event >= series.events.length) {
    summary.seriesComplete = true;
    summary.finalRank = Number.isInteger(st.finalRank) && st.finalRank >= 1 ? st.finalRank : null;
    return summary;
  }
  const seen = new Set(), seenRanks = new Set();
  for (const r of results) {
    if (seen.size >= series.prize.length) break; // a field larger than the prize table is invented entries
    if (!r || !Number.isInteger(r.rank) || r.rank < 1 || r.rank > series.prize.length || seenRanks.has(r.rank)) continue;
    const name = r.isPlayer ? profile.name : r.name;
    if (typeof name !== 'string' || !name || seen.has(name)) continue;
    seen.add(name);
    seenRanks.add(r.rank);
    const pts = POINTS[r.rank - 1] || 0;
    st.points[name] = (st.points[name] || 0) + pts;
    if (r.isPlayer) {
      summary.pointsEarned = pts;
      summary.position = r.rank;
      summary.money = series.prize[r.rank - 1] || 0;
    }
  }
  profile.money += summary.money;
  profile.stats.earned += summary.money;
  profile.stats.races++;
  if (summary.position === 1) profile.stats.wins++;
  // AUD4-LOW-04: position starts at 0 (no player entry); 0 <= 3 would count
  // a phantom podium. Only count a real finish.
  if (summary.position >= 1 && summary.position <= 3) profile.stats.podiums++;
  st.results.push({ event: st.event, position: summary.position });
  st.event++;
  if (st.event >= series.events.length) {
    st.complete = true;
    const rows = standings(profile, seriesId);
    const fi = rows.findIndex(r => r.isPlayer);
    st.finalRank = fi >= 0 ? fi + 1 : null; // no player entry: 0 would read as a qualifying rank
    summary.seriesComplete = true;
    summary.finalRank = st.finalRank;
    const bonus = st.finalRank === 1 ? series.bonus : st.finalRank === 2 ? Math.round(series.bonus / 2) : st.finalRank === 3 ? Math.round(series.bonus / 4) : 0;
    summary.championBonus = bonus;
    profile.money += bonus;
    profile.stats.earned += bonus;
    const next = SERIES.find(s => s.requires === seriesId);
    if (next && isSeriesUnlocked(profile, next)) summary.unlocked = next;
  }
  // Form adaptation: between events only. A last place in a 6-car field
  // moves form about -0.14 after decay; three bad results about -0.36
  // (field about 2% softer); a win streak presses the other way, capped.
  if (summary.position >= 1) {
    const fieldSize = Math.max(2, series.prize.length);
    const midField = (fieldSize + 1) / 2;
    const delta = Math.max(-0.5, Math.min(0.5, (midField - summary.position) / fieldSize)) * 0.4;
    const before = Number.isFinite(profile.form) ? Math.max(-1, Math.min(1, profile.form)) : 0;
    profile.form = Math.max(-1, Math.min(1, (before + delta) * 0.85));
    summary.form = profile.form;
  }
  summary.milestones = checkMilestones(profile);
  summary.cloudOk = saveProfile(profile);
  return summary;
}

export function restartSeries(profile, seriesId) {
  if (!SERIES.some(s => s.id === seriesId)) return true; // unknown id: no phantom state, nothing to save
  profile.series = profile.series || {};
  profile.series[seriesId] = { event: 0, points: Object.create(null), complete: false, finalRank: null, results: [] };
  return saveProfile(profile); // VEL-AUD-001: the caller reports a failed cloud save
}

export function recordBestLap(profile, trackId, carId, t) {
  if (!Number.isFinite(t) || t <= 0 || typeof trackId !== 'string' || !trackId || typeof carId !== 'string' || !carId) return { newBest: false, cloudOk: true };
  profile.bestLaps = profile.bestLaps || {};
  const k = `${trackId}:${carId}`;
  if (!profile.bestLaps[k] || t < profile.bestLaps[k]) {
    profile.bestLaps[k] = t;
    try { platform.submitScore('bestLap', t); } catch { /* leaderboard stub: no-op without dashboard ids */ }
    // VEL-AUD-001: a new best still counts locally when the cloud save fails.
    return { newBest: true, cloudOk: saveProfile(profile) };
  }
  return { newBest: false, cloudOk: true };
}

/** Records/milestones/seen with defaults filled (old in-memory profiles). */
export function ensureRecords(profile) {
  if (!profile.records || typeof profile.records !== 'object' || Array.isArray(profile.records)) profile.records = defaultRecords();
  const r = profile.records, d = defaultRecords();
  for (const k of Object.keys(d)) if (r[k] === undefined) r[k] = d[k];
  if (!Array.isArray(profile.milestones)) profile.milestones = [];
  if (!Array.isArray(profile.seen)) profile.seen = [];
  return r;
}

/** Current milestone metric values. totals.markers (live world marker count)
 * is required for discoveredPct; without it that metric is null and its
 * milestones simply do not claim yet. */
export function milestoneMetrics(profile, totals = {}) {
  const r = ensureRecords(profile);
  const hz = profile.horizon || {};
  const discovered = Array.isArray(hz.discovered) ? hz.discovered.length : 0;
  const markers = Number.isInteger(totals.markers) && totals.markers > 0 ? totals.markers : 0;
  return {
    distanceKm: Number.isFinite(hz.stats?.distance) ? Math.max(0, hz.stats.distance) : 0,
    wins: Number.isFinite(profile.stats?.wins) ? Math.max(0, profile.stats.wins) : 0,
    escapes: r.escapes, missions: r.missions, nearMisses: r.nearMisses,
    boards: Array.isArray(hz.boards) ? hz.boards.length : 0,
    treasures: Array.isArray(hz.treasure) ? hz.treasure.length : 0,
    discoveredPct: markers ? Math.min(100, (discovered / markers) * 100) : null,
  };
}

/**
 * Claim every milestone whose condition now holds. Id-guarded: a claimed id
 * never pays again, across reloads. The condition is re-validated here from
 * live counters, so a caller cannot pay a milestone by naming it. Pays into
 * the wallet, saves, and returns [{ id, label, coins }] for presentation.
 */
export function checkMilestones(profile, totals = {}) {
  if (!profile || typeof profile !== 'object') return [];
  ensureRecords(profile);
  const metrics = milestoneMetrics(profile, totals);
  const claimed = [];
  for (const m of MILESTONES) {
    if (profile.milestones.includes(m.id)) continue;
    const v = metrics[m.metric];
    if (!Number.isFinite(v) || v < m.at) continue;
    profile.milestones.push(m.id);
    profile.money = (Number.isFinite(profile.money) ? profile.money : 0) + m.coins;
    if (profile.stats) profile.stats.earned = (Number.isFinite(profile.stats.earned) ? profile.stats.earned : 0) + m.coins;
    claimed.push({ id: m.id, label: m.label, coins: m.coins });
  }
  if (claimed.length) saveProfile(profile);
  return claimed;
}

/** Increment a lifetime record counter (escapes / missions / nearMisses). */
export function bumpRecord(profile, key, amount = 1) {
  if (!['escapes', 'missions', 'nearMisses', 'cleanLaps'].includes(key)) return 0;
  const r = ensureRecords(profile);
  const add = Number.isFinite(amount) ? Math.max(0, Math.min(1000, Math.floor(amount))) : 0;
  r[key] = Math.max(0, Math.min(1e6, (Number.isFinite(r[key]) ? r[key] : 0) + add));
  return r[key];
}

/** One-time contextual hint guard (profile.seen). True only the first time. */
export function markSeen(profile, id) {
  if (!profile || typeof id !== 'string' || !id || id.length > 32) return false;
  ensureRecords(profile);
  if (profile.seen.includes(id)) return false;
  profile.seen.push(id);
  saveProfile(profile);
  return true;
}

/**
 * Record a finished race's total time (and island-event best), plus the
 * clean-lap reward when `payCleanLap` is set (paid modes only; quick races
 * stay arcade no-rewards). The caller guards once-per-race. Returns deltas
 * for the results screen; saves when anything changed.
 */
export function recordRaceResult(profile, { trackId, carId, eventId, totalTime, cleanLap = false, payCleanLap = false, topSpeedKph = 0 } = {}) {
  const out = { newBestRace: false, prevBestRace: null, bestRace: null, delta: null, newEventBest: false, prevEventBest: null, cleanLapCoins: 0, cleanLapXp: 0, levelUp: 0 };
  if (!profile || typeof profile !== 'object') return out;
  const r = ensureRecords(profile);
  let changed = false;
  if (Number.isFinite(topSpeedKph) && topSpeedKph > r.topSpeedKph && topSpeedKph <= 600) { r.topSpeedKph = Math.round(topSpeedKph); changed = true; }
  if (Number.isFinite(totalTime) && totalTime > 0 && totalTime <= 21600) {
    if (typeof trackId === 'string' && trackId && typeof carId === 'string' && carId) {
      const k = `${trackId}:${carId}`;
      if (k.length <= 64) {
        out.prevBestRace = Number.isFinite(r.bestRace[k]) ? r.bestRace[k] : null;
        if (out.prevBestRace === null || totalTime < out.prevBestRace) { r.bestRace[k] = totalTime; out.newBestRace = out.prevBestRace !== null; changed = true; }
        out.bestRace = r.bestRace[k];
        out.delta = out.prevBestRace === null ? null : totalTime - out.prevBestRace;
      }
    }
    if (typeof eventId === 'string' && eventId && eventId.length <= 64) {
      out.prevEventBest = Number.isFinite(r.eventBest[eventId]) ? r.eventBest[eventId] : null;
      if (out.prevEventBest === null || totalTime < out.prevEventBest) { r.eventBest[eventId] = totalTime; out.newEventBest = out.prevEventBest !== null; changed = true; }
    }
    if (cleanLap && payCleanLap) {
      bumpRecord(profile, 'cleanLaps');
      out.cleanLapCoins = CLEAN_LAP_COINS;
      out.cleanLapXp = CLEAN_LAP_XP;
      profile.money = (Number.isFinite(profile.money) ? profile.money : 0) + CLEAN_LAP_COINS;
      if (profile.stats) profile.stats.earned = (Number.isFinite(profile.stats.earned) ? profile.stats.earned : 0) + CLEAN_LAP_COINS;
      // XP + level coins mirror Horizon.addXp so a clean lap in a
      // championship pays the same as one in free roam.
      profile.horizon = profile.horizon || defaultHorizon();
      const before = levelForXp(profile.horizon.xp || 0).level;
      profile.horizon.xp = (Number.isFinite(profile.horizon.xp) ? profile.horizon.xp : 0) + CLEAN_LAP_XP;
      const after = levelForXp(profile.horizon.xp).level;
      if (after > before) { out.levelUp = after; profile.money += 2000 * (after - before); }
      changed = true;
    }
  }
  if (changed) saveProfile(profile);
  return out;
}

export { CARS, SERIES, UPGRADES, getCar, getSeries, upgradeCost, effectiveStats };
