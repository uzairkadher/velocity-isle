// Free Roam ("Horizon") mode: an open world streamed in 200 m chunks around the
// player, with the circuits as drive-up events, speed traps, drift zones, speed
// zones and bonus boards. Progress lives in profile.horizon.
import * as THREE from 'three';
import { World, fbm, smoothstep, mulberry32, coastDist, inWater, waterDepth } from './world.js';
import { Car } from './car.js';
import { disposeCarMesh } from './carmodels.js';
import { DriftFx, FlameFx } from './fx.js';
import { buildSun, aimSun, buildEnvironment, disposeEnvironment, disposeScene, releaseShadowTextures, updateChaseCamera, snapChaseCamera, fitFov } from './scenekit.js';
import { buildSky } from './sky.js';
import { addBandAttributes, bandMaterial } from './bands.js';
import { vegetationMesh } from './nature.js';
import { HorizonHUD } from './horizonhud.js';
import { Traffic } from './traffic.js';
import { PropKit, mergeByMaterial } from './props.js';
import { addMintSceneryForWorld } from './mintscenery.js';
import { roadTextures, roadTexturesReady, onRoadTexturesReady } from './roadtex.js';
import { Batcher } from './batcher.js';
import { getCar, getSeries, PLAYER_COLORS } from './data.js';
import { speckleGrain } from './util.js';
import { getTrack } from './tracks.js';
import { playerStats, seriesState, seriesLock, explicitPaintOf } from './career.js';
import { getControl } from './input.js';
import { WORLD_HALF, SEA_Z, SEA_LEVEL, CITY, CITY_OUTSKIRTS, BOARD_XP, REGIONS, TUNNELS, FARMLAND, SWAMP, DUNES, QUARRY, levelForXp } from './worlddef.js';
import { crashShake } from './crash.js';
import { buildWater, updateWater } from './feat-water.js';
import { buildPlaces, updatePlaces, PLACES_FOOTPRINTS } from './feat-places.js';
import { buildTransport, updateTransport } from './feat-transport.js';
import { buildMissing, MISSING_FOOTPRINTS, TREASURE_SPOTS } from './feat-missing.js';
import { Systems } from './feat-systems.js';
import { CarSystems } from './feat-car-systems.js';

const CHUNK = 200;        // metres
const SEG = 20;           // terrain cells per chunk side (10 m)
const VIEW_R = 1150;      // chunks are kept within this radius of the player
const PROP_DRAW = 900;    // markers, gantries and boards further than this are not drawn (beams always are)
const clamp = THREE.MathUtils.clamp;

const ROAD_COLORS = { highway: 0x3a3a40, road: 0x3c3c42, lane: 0x45444a, dirt: 0x8a7352, street: 0x36363c, pad: 0x3b3b41 };

export class Horizon {
  /**
   * @param {object} o { renderer, input, audio, profile, quality, onEvent(marker), onSave(), onLevel(level) }
   *   onEvent is called with the marker the player pressed Enter at: an event, a championship venue or a garage.
   */
  constructor(o) {
    this.renderer = o.renderer; this.input = o.input; this.audio = o.audio; this.profile = o.profile;
    this.quality = o.quality || 'high';
    this.onEvent = o.onEvent; this.onSave = o.onSave; this.onLevel = o.onLevel || (() => {});
    this.prog = this.profile.horizon;
    this.highQ = this.quality !== 'low';

    this.scene = new THREE.Scene();
    this.batcher = new Batcher(this.scene);   // chunk meshes, one draw call per shared material

    this.tmp = new THREE.Vector3(); this.tmp2 = new THREE.Vector3();
    this.chunks = new Map();
    this.boardMeshes = new Map();
    this.time = 0;
    this.paused = false; this.suspended = false;
    this.waypoint = null;
    this.route = null; this.routeIdx = null; this.routeTimer = 0;
    this.prompt = null;
    this.promptCooldown = 0;
    this.requestMap = false;
    this.drift = null;    // active drift zone run
    this.zone = null;     // active speed zone run
    this.saveTimer = 0;
    this.toasts = [];
    this._ownedTexs = [];   // shared-flagged textures this instance created and must free itself (W4-5)
  }

  /**
   * Build the world, asynchronously in phases: after each phase the caller
   * gets an `onPhase` callback and the event loop gets a turn, so the PLAY
   * loading overlay can repaint with the real phase instead of the screen
   * freezing for the whole build. The steps run in exactly the constructor's
   * old order; only the yields between them are new.
   */
  async init(onPhase = () => {}) {
    const tick = () => new Promise((r) => setTimeout(r, 0));
    const step = async (phase, fn) => { onPhase(phase); const r = fn(); await tick(); return r; };

    this.world = await step('Building world…', () => new World());
    const th = this.world.theme;
    this.scene.fog = new THREE.Fog(th.fog, 300, 1900);
    await step('Lighting the island…', () => { buildSky(this.scene, th); this.sun = buildSun(this.scene, th, this.highQ, 100); this.envTex = buildEnvironment(this.renderer, th); });
    this.scene.environment = this.envTex;
    this.scene.environmentIntensity = 0.9;

    await step('Laying roads…', () => this._buildRoads());
    await step('Digging tunnels…', () => this._buildTunnels());
    await step('Shaping the land…', () => this._buildStatic());
    // roadside props, bucketed by chunk for streaming
    this.propKit = new PropKit(this.highQ);
    this.propsByChunk = new Map();
    for (const p of this.world.props) {
      const key = this._chunkKey(Math.floor(p.x / CHUNK), Math.floor(p.z / CHUNK));
      if (!this.propsByChunk.has(key)) this.propsByChunk.set(key, []);
      this.propsByChunk.get(key).push(p);
    }
    await step('Placing signs…', () => this._buildProps());
    // Mint CC0 scenery (palms, lamps, lighthouse, ...): instanced GLB props,
    // one static group for the whole island. No-op until preloaded.
    const mintGroup = new THREE.Group();
    await step('Planting scenery…', () => addMintSceneryForWorld(mintGroup, this.world, CITY, this.quality));
    this.scene.add(mintGroup);
    // World-expansion modules (water, places, transport, missing): each builds
    // its own static group from the World and returns it for per-frame updates.
    this.waterGroup = await step('Filling the reservoir…', () => buildWater(this.scene, this.world, THREE));
    this.placesGroup = await step('Placing landmarks…', () => buildPlaces(this.scene, this.world, THREE));
    this.transportGroup = await step('Laying the railway…', () => buildTransport(this.scene, this.world, THREE));
    this.missingGroup = await step('Hiding treasure…', () => buildMissing(this.scene, this.world, THREE));
    await step('Marking the map…', () => this._addLandmarkMarkers());
    await step('Starting your car…', () => this._setupPlayer());
    this.traffic = await step('Starting your car…', () => new Traffic(this, this.highQ ? 26 : 14));
    this.fx = new DriftFx(this.scene, this.world, this.quality);
    this.flames = new FlameFx(this.scene, this.quality);
    this.camera = new THREE.PerspectiveCamera(70, 1, 0.5, 6000);
    this.camera.userData.shake = 0;
    this.hud = await step('Starting systems…', () => new HorizonHUD(this));
    // Gameplay systems (fuel, damage, police/wanted, missions, weather, NPCs,
    // train, aircraft, businesses, prices, seasons, wildlife, roadworks,
    // accidents, congestion, emergency, random events). Built after the HUD
    // because it reads the HUD for toasts.
    this.systems = await step('Starting systems…', () => new Systems({ car: this.car, world: this.world, hud: this.hud, input: this.input, traffic: this.traffic, scene: this.scene, THREE, profile: this.profile, camera: this.camera }));
    // Car systems (driver/cockpit/night/damage visuals/customisation).
    this.carSystems = new CarSystems({ scene: this.scene, camera: this.camera, car: this.car, quality: this.quality, profile: this.profile, systems: this.systems, sun: this.sun, renderer: this.renderer, toast: (t) => this.hud.toast(t) });
    if (['new', 'moved', 'event'].includes(this.prog.guide)) this._guideStep(this.prog.guide);
    this.resize();
    await step('Growing the world around you…', () => { this._streamChunks(true); this._cullProps(true); });
    this._snapCamera();
    await step('Tuning the engine…', () => this._setupAudio());
    this.input.setTouchVisible(true, 'roam');
  }

  // ------------------------------------------------------------ Setup
  /**
   * Major landmarks + hidden treasure as discoverable map markers (kind
   * 'custom', so the map shows them and _updateMarkers discovers them for
   * 100 XP within 130 m). Treasure markers also pay 250 coins on arrival
   * (see _updateMarkers). Landmark markers come from the places module's
   * footprints (major ones only); treasure from feat-missing.js.
   */
  _addLandmarkMarkers() {
    const W = this.world;
    const major = ['hospital', 'police station', 'fire station', 'city hall', 'stadium', 'shopping mall', 'university'];
    for (const f of PLACES_FOOTPRINTS) {
      if (f.failed || f.skipped) continue; // no marker for a landmark that never built (W3-11)
      const label = (f.label || '').toLowerCase();
      if (!major.some(k => label.includes(k))) continue;
      const id = 'lm-' + f.label.toLowerCase().replace(/[^a-z0-9]+/g, '-');
      if (W.markers.some(m => m.id === id)) continue; // duplicate labels -> duplicate ids (L13)
      W.markers.push({ id, kind: 'custom', name: f.label, x: f.x, z: f.z });
    }
    W.markers.push({ id: 'lm-airport', kind: 'custom', name: 'Velocity Isle International Airport', x: -700, z: 2500 });
    W.markers.push({ id: 'lm-airbase', kind: 'custom', name: 'Isle Airbase', x: 2750, z: -1200 });
    for (const t of TREASURE_SPOTS) W.markers.push({ id: t.id, kind: 'custom', name: t.name, x: t.x, z: t.z });
  }

  _makeCar() {
    const p = this.profile;
    const carDef = getCar(p.selected);
    const paint = explicitPaintOf(p);
    this.car = new Car({ name: p.name, color: paint === null ? null : PLAYER_COLORS[paint], stats: playerStats(p), shape: carDef.shape, isPlayer: true, playerIndex: 0, quality: this.quality });
    this.scene.add(this.car.mesh);
  }

  _setupPlayer() {
    // the first-drive guide: brand-new players get the full tour, everyone else a pointer to the new garage
    const P = this.prog;
    if (!P.guide) P.guide = (P.xp || 0) === 0 && !P.pos && !(P.discovered || []).length ? 'new' : 'moved';
    if (!P.discovered.includes('hq')) P.discovered.push('hq');   // Festival HQ is always on the map
    this._makeCar();
    const saved = P.pos;
    if (Array.isArray(saved) && Number.isFinite(saved[0]) && Number.isFinite(saved[1])
      && Math.abs(saved[0]) < WORLD_HALF && Math.abs(saved[1]) < WORLD_HALF && coastDist(saved[0], saved[1]) > 20) {
      const idx = this.world.nearestGlobal(saved[0], saved[1]).idx;
      this.car.trackIdx = Math.max(0, idx);
      this.tmp.set(saved[0], 0, saved[1]);
      const heading = Number.isFinite(saved[2]) ? saved[2]
        : (this.world.samples[this.car.trackIdx] ? this.world.samples[this.car.trackIdx].heading : 0); // length-2 save (A14)
      this.car.place(saved[0], saved[1], heading, this.world.heightAtPos(this.tmp, this.car.trackIdx));
    } else {
      // a fresh start: on the ring just short of Festival HQ, driving toward it
      const hq = this.world.garages[0];
      this.placeAt(this.world.roadWrap(this.world.roadOf(hq.idx), hq.idx - 30, true));
    }
  }

  /** After the garage: drive away in whichever car is now selected, with its upgrades and paint. */
  swapCar() {
    const old = this.car;
    const { x, z } = old.pos, heading = old.heading, idx = old.trackIdx, y = old.pos.y;
    this.scene.remove(old.mesh);
    disposeCarMesh(old.mesh);      // its own paint and plate textures; the geometry belongs to the shared model template
    this._makeCar();
    this.car.trackIdx = idx;
    this.car.place(x, z, heading, y);
    // Systems (police/missions/fuel/damage/business) captured the old car
    // object at build time: point them at the new car, move the meshes they
    // parented to the old car (spoiler, bus/truck shells) across, and rebase
    // the damage/vehicle-switch stat copies on the new car's stats.
    if (this.systems) {
      const sys = this.systems;
      sys.car = this.car;
      for (const m of [sys._spoiler, sys._busShell, sys._truckShell]) if (m) this.car.mesh.add(m);
      if (sys.vehicleMode && sys.vehicleMode !== 'car') {
        sys.vehicleMode = 'car';
        if (sys._busShell) sys._busShell.visible = false;
        if (sys._truckShell) sys._truckShell.visible = false;
      }
      sys._savedStats = { ...this.car.stats };
      sys._baseMax = this.car.stats.maxSpeed;
      sys._baseGrip = this.car.stats.grip;
      sys._baseAccel = this.car.stats.accel;
      sys.onTeleport(false); // same spot: pursuit stands
    }
    if (this.carSystems) this.carSystems.attach(this.car);
    this._snapCamera();
  }

  /** The guide banner for the current step (null hides it). */
  guideText() {
    const g = this.prog.guide;
    // on a phone the prompt is tapped and the map has its own button
    const touch = this.input.isTouchDevice;
    const enter = touch ? 'tap the prompt' : 'press Enter';
    if (g === 'new') return { title: 'Welcome to Velocity Isle', text: `This is Festival HQ, your garage. Drive onto the glowing pad by its doors and ${enter} to see your cars.` };
    if (g === 'moved') return { title: 'New: your garage is on the island', text: `Cars, upgrades and championships now live in the world. Festival HQ is your garage: follow the orange route and ${enter} on its pad.` };
    if (g === 'event') return { title: 'One wallet for everything', text: 'Coins from events, championships, speed traps, drift zones and bonus boards all go to the wallet top right. Follow the route to your first event.' };
    if (g === 'race') return { title: touch ? 'Tap the prompt to race' : 'Press Enter to race', text: `Championships are the gold trophy markers on the map (${touch ? 'MAP' : 'M'}). Higher levels unlock the bigger ones.` };
    return null;
  }

  _guideStep(step) {
    this.prog.guide = step;
    this.guideTimer = 0;
    const W = this.world;
    if (step === 'new' || step === 'moved') this.setWaypoint(W.garages[0]);
    if (step === 'event') {
      // the nearest event by road from here
      let best = null, bd = Infinity;
      for (const e of W.events) { const r = W.route(this.car.trackIdx, e.idx); if (r && r.length < bd) { bd = r.length; best = e; } }
      this.setWaypoint(best);
    }
    this.saveState();
  }

  skipGuide() { this._guideStep('done'); this.setWaypoint(null); }

  /** Called when the player leaves the garage. */
  onGarageClosed() {
    if (this.prog.guide === 'new') this._guideStep('event');
    else if (this.prog.guide === 'moved') this._guideStep('race');
    this.promptCooldown = 1.5;
  }

  _setupAudio() { if (this.engine) this.audio.stopEngines(); this.audio.init(); this.engine = this.audio.createEngine({ road: true, shape: this.car?.shape }); } // no stacked engines (M14)

  /** Put the car on the road at a sample index, stopped and facing along it.
   * `farOverride` forces the onTeleport far flag: R-reset passes false, it is a
   * respawn not fast travel, however far off-road the car was (W4-2). */
  placeAt(idx, back = 0, farOverride) {
    const wrapped = this.world.roadWrap(this.world.roadOf(idx), idx - back, true);
    const s = this.world.samples[wrapped];
    const far = farOverride !== undefined ? farOverride
      : Math.hypot(s.p.x - this.car.pos.x, s.p.z - this.car.pos.z) > 200;
    this._bizFrame = -1;   // nearest-business cache is for the old spot (W4-7)
    this.car.trackIdx = wrapped; // the sample actually used (A14)
    this.car.place(s.p.x, s.p.z, s.heading, s.p.y);
    this.car.slide = 0;
    this.prompt = null;
    if (this.systems) this.systems.onTeleport(far); // vf drop is not a crash (H4); far jump resets tracking (A1)
  }

  /** Lift the chase camera above the ground at its own position and re-aim it
   * at the car, so the lift does not slide the car down-frame (W4-6). */
  _clampCamera() {
    const cam = this.camera, car = this.car;
    const ground = this.world.terrainHeight(cam.position.x, cam.position.z) + 0.6;
    if (cam.position.y >= ground) return;
    cam.position.y = ground;
    const look = this.tmp2.copy(car.pos).addScaledVector(car.forward, 6);
    look.y = (cam.userData.lookY ?? car.pos.y) + 0.9;   // same look target updateChaseCamera used
    cam.lookAt(look);
  }

  /** Snap to the car with the ground clamp applied now, not next frame (W4-6). */
  _snapCamera() {
    snapChaseCamera(this.camera, this.car, this.tmp2);   // also clears shake
    this._clampCamera();
  }

  /** systems.nearestBusiness(), computed at most once per update() frame:
   * the KeyE hook and _updateMarkers share the result (W4-7). Invalidated by
   * placeAt and by a systems teleport, the two ways the car jumps mid-frame. */
  _nearestBusiness() {
    if (!this._frame || this._bizFrame !== this._frame) {   // no frame stamp yet: never serve stale
      this._bizFrame = this._frame;
      this._bizCache = this.systems ? this.systems.nearestBusiness() : null;
    }
    return this._bizCache;
  }

  resize() {
    const w = window.innerWidth, h = window.innerHeight;
    this.camera.aspect = w / h; this.camera.fov = fitFov(70, w / h); this.camera.updateProjectionMatrix();
    this.viewport = { x: 0, y: 0, w, h };
    this.hud.layout();
  }

  // ------------------------------------------------------------ Roads
  _buildRoads() {
    const g = new THREE.Group();
    const pieces = [];   // every strip, merged below into one mesh per material per map tile
    const add = (geo, mat) => pieces.push([geo, mat]);
    const texByKind = {}, matByKind = {}, shMats = {};
    const alive = () => !this._disposed;   // B21 redraw must not re-upload after dispose (W4-5)
    const padTex = makeWorldRoadTexture('pad', 0, alive);
    this._ownedTexs.push(padTex);
    const padMat = new THREE.MeshStandardMaterial({ map: padTex, roughness: 0.9, metalness: 0.02 });
    for (const road of this.world.roads) {
      if (!texByKind[road.kind]) { texByKind[road.kind] = makeWorldRoadTexture(road.kind, road.width, alive); this._ownedTexs.push(texByKind[road.kind]); }
      const tex = texByKind[road.kind];
      const yo = road.yOff;
      const reps = road.closed ? Math.max(1, Math.round(road.length / 14)) : road.length / 14;
      const uv = (li, side) => [side === 0 ? 0 : 1, (li / road.n) * reps];
      const mat = matByKind[road.kind] || (matByKind[road.kind] = new THREE.MeshStandardMaterial({ map: tex, roughness: road.kind === 'dirt' ? 1 : 0.9, metalness: 0.02 }));
      // Inside junctions the surface is plain asphalt (no edge or centre lines running
      // across the other road). A minor road there sits a few centimetres under the
      // major so the two never fight; both lie on the major road's surface.
      const W = this.world;
      const inJ = (li) => !!W.samples[road.i0 + (li % road.n)].jz;
      for (const [a, b] of runs(road, (li) => !inJ(li))) {
        add(this._strip(road, (s) => s.hw, (s) => -s.hw, yo, yo, uv, a, b), mat);
      }
      for (const [a, b] of runs(road, inJ)) {
        const sub = W.samples[road.i0 + (a % road.n)].jroad !== undefined ? -0.035 : 0;
        add(this._strip(road, (s) => s.hw, (s) => -s.hw, yo + sub, yo + sub, uv, a, b, true), road.kind === 'dirt' ? mat : padMat);
      }
      // shoulders: a pavement kerb in the city, a sloping gravel verge elsewhere; dropped
      // on whichever side another road joins
      const street = road.kind === 'street';
      const shW = street ? 2.4 : 2.8;
      const shColor = street ? 0x9a9ca2 : (road.kind === 'dirt' ? 0x7f6b4e : 0x8e8a7c);
      const shMat = shMats[shColor] || (shMats[shColor] = new THREE.MeshStandardMaterial({ color: shColor, roughness: 1 }));
      const yOuter = street ? yo + 0.14 : yo - 0.1, yInner = street ? yo + 0.14 : yo;
      const sideOk = (key) => (li) => !W.samples[road.i0 + (li % road.n)][key];
      for (const [a, b] of runs(road, sideOk('noL'))) {
        add(this._strip(road, (s) => s.hw + shW, (s) => s.hw, yOuter, yInner, null, a, b, true), shMat);
      }
      for (const [a, b] of runs(road, sideOk('noR'))) {
        add(this._strip(road, (s) => -s.hw, (s) => -s.hw - shW, yInner, yOuter, null, a, b, true), shMat);
      }
    }
    // one draw call per material per 1 km tile instead of one per strip (a road was dozens of
    // strips between its junctions and verge gaps); tiles out of view are still culled
    for (const m of mergeByTile(pieces, 1000)) { m.receiveShadow = true; g.add(m); }
    // and then into the world's batches: one draw call per road material for the whole island
    this.batcher.absorb(g, () => true);
    this.roadGroup = g;
    this.scene.add(g);
  }

  /**
   * Drivable tunnels: a bored tube over a road stretch where the terrain rises
   * high on both sides, with a concrete portal at each end, emissive ceiling
   * lamps and a warm point light inside. The road itself is the floor (its
   * profile is unchanged), so the car drives straight through; the tube is
   * sized from each sample's half-width so it clears the asphalt. The terrain
   * hugs the tube (see the tunnel exemption in World.terrainHeight).
   */
  _buildTunnels() {
    const W = this.world;
    const g = new THREE.Group();
    const wallMat = new THREE.MeshStandardMaterial({ color: 0x76767a, roughness: 0.95, metalness: 0.02, side: THREE.DoubleSide });
    const concreteMat = new THREE.MeshStandardMaterial({ color: 0x9a9ca2, roughness: 0.9 });
    const lampMat = new THREE.MeshBasicMaterial({ color: 0xffd9a0 });
    const lampGeo = new THREE.BoxGeometry(0.7, 0.16, 1.4);
    for (const t of TUNNELS) {
      const road = W.roads.find(r => r.id === t.road);
      if (!road) continue;
      // arch profile (u = lateral, v = height above the road surface)
      const prof = (s) => {
        const a = s.hw + 1.5, wh = 3.2, rise = a * 0.55, pts = [[a, 0]];
        for (let j = 0; j <= 8; j++) { const th = (j / 8) * Math.PI; pts.push([a * Math.cos(th), wh + rise * Math.sin(th)]); }
        pts.push([-a, 0]);
        return pts;
      };
      const rings = [];
      for (let k = t.k0; k <= t.k1; k++) {
        const s = W.samples[road.i0 + k];
        rings.push({ s, pts: prof(s) });
      }
      const P = rings[0].pts.length;
      const pos = new Float32Array(rings.length * P * 3);
      const idx = [];
      rings.forEach((ring, ri) => {
        ring.pts.forEach(([u, v], pi) => {
          const o = (ri * P + pi) * 3;
          pos[o] = ring.s.p.x + ring.s.n.x * u;
          pos[o + 1] = ring.s.p.y + v;
          pos[o + 2] = ring.s.p.z + ring.s.n.z * u;
        });
        if (ri === 0) return;
        for (let pi = 0; pi < P - 1; pi++) {
          const a0 = (ri - 1) * P + pi, b0 = (ri - 1) * P + pi + 1, a1 = ri * P + pi, b1 = ri * P + pi + 1;
          idx.push(a0, a1, b0, b0, a1, b1);
        }
      });
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      geo.setIndex(idx);
      geo.computeVertexNormals();
      g.add(new THREE.Mesh(geo, wallMat));
      // portals: concrete frame + wing walls + a name sign at each end
      const crownH = (s) => 3.2 + (s.hw + 1.5) * 0.55 + 0.5;
      for (const [k, dir] of [[t.k0, 1], [t.k1, -1]]) {
        const s = W.samples[road.i0 + k];
        const a = s.hw + 1.5, ch = crownH(s);
        const pg = new THREE.Group();
        pg.position.set(s.p.x, s.p.y, s.p.z);
        pg.rotation.y = s.heading + (dir < 0 ? Math.PI : 0);
        const pilGeo = new THREE.BoxGeometry(1.4, ch, 1.6);
        for (const sd of [1, -1]) {
          const pil = new THREE.Mesh(pilGeo, concreteMat);
          pil.position.set(sd * (a + 0.7), ch / 2, 0);
          pg.add(pil);
        }
        const lin = new THREE.Mesh(new THREE.BoxGeometry(2 * a + 4.2, 1.4, 1.6), concreteMat);
        lin.position.set(0, ch + 0.7, 0);
        pg.add(lin);
        for (const sd of [1, -1]) {
          const wing = new THREE.Mesh(new THREE.BoxGeometry(0.9, 3.2, 7), concreteMat);
          wing.position.set(sd * (a + 3.2), 1.6, -2.4);
          wing.rotation.y = sd * 0.5;
          pg.add(wing);
        }
        g.add(pg);
        // name sign just outside the portal, roadside, facing the driver
        const sk = Math.max(0, Math.min(road.n - 1, k - dir * 16));
        const ss = W.samples[road.i0 + sk];
        g.add(makeSign(t.name, '#ffb347', ss.p.x + ss.n.x * (ss.hw + 4), ss.p.y, ss.p.z + ss.n.z * (ss.hw + 4), ss.heading + (dir > 0 ? Math.PI : 0)));
      }
      // ceiling lamps every ~25 m + one warm point light inside
      for (let k = t.k0; k <= t.k1; k += 12) {
        const s = W.samples[road.i0 + k];
        const a = s.hw + 1.5;
        const lamp = new THREE.Mesh(lampGeo, lampMat);
        lamp.position.set(s.p.x, s.p.y + 3.2 + a * 0.55 - 0.4, s.p.z);
        lamp.rotation.y = s.heading;
        g.add(lamp);
      }
      const mid = W.samples[road.i0 + Math.round((t.k0 + t.k1) / 2)];
      const pl = new THREE.PointLight(0xffc98a, 150, 120, 1.5);
      pl.position.set(mid.p.x, mid.p.y + 4, mid.p.z);
      g.add(pl);
    }
    this.scene.add(g);
  }

  /**
   * Triangle strip along a road between lateral offsets a (left) and b (right), with
   * per-side height offsets. Loops get the first vertex pair duplicated at the end so
   * the texture coordinate keeps running across the seam instead of snapping back to 0.
   */
  _strip(road, a, b, ya, yb, uvFn = null, from = 0, to = null, tilt = false) {
    const W = this.world, N = road.n;
    const last = to === null ? (road.closed ? N : N - 1) : to;
    const M = last - from + 1;
    const pos = new Float32Array(M * 6), uv = new Float32Array(M * 4);
    for (let m = 0; m < M; m++) {
      const li = from + m;
      const s = W.samples[road.i0 + (li % N)];
      const A = a(s), B = b(s);
      // inside a junction a minor road is tilted to lie on the major road's surface
      const yA = tilt ? W.surfaceAt(s, A) : s.p.y, yB = tilt ? W.surfaceAt(s, B) : s.p.y;
      pos.set([s.p.x + s.n.x * A, yA + ya, s.p.z + s.n.z * A, s.p.x + s.n.x * B, yB + yb, s.p.z + s.n.z * B], m * 6);
      const ua = uvFn ? uvFn(li, 0) : [0, li / 4], ub = uvFn ? uvFn(li, 1) : [1, li / 4];
      uv.set([ua[0], ua[1], ub[0], ub[1]], m * 4);
    }
    const idx = [];
    for (let m = 0; m < M - 1; m++) {
      const j = m + 1;
      idx.push(m * 2, m * 2 + 1, j * 2, m * 2 + 1, j * 2 + 1, j * 2);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    return geo;
  }

  // ------------------------------------------------------------ Static scenery
  _buildStatic() {
    const W = this.world;
    // Far ground: a coarse mesh of the natural terrain so nothing beyond the chunk radius shows the void.
    const far = new THREE.PlaneGeometry(WORLD_HALF * 3, WORLD_HALF * 3, 72, 72);
    far.rotateX(-Math.PI / 2);
    const fp = far.attributes.position, fc = new Float32Array(fp.count * 3);
    const col = new THREE.Color();
    for (let i = 0; i < fp.count; i++) {
      const x = fp.getX(i), z = fp.getZ(i);
      // Roads are smoothed and grade-limited, so they can sit well below the natural ground;
      // keep the far mesh under any road within reach so it never pokes through a cutting.
      let h = W.baseHeight(x, z);
      const near = W.nearestGlobal(x, z, 5);
      if (near.idx >= 0) h = Math.min(h, W.samples[near.idx].p.y);
      fp.setY(i, h - 4);
      groundColor(W, x, z, fp.getY(i), col);
      fc.set([col.r, col.g, col.b], i * 3);
    }
    far.setAttribute('color', new THREE.BufferAttribute(fc, 3));
    far.computeVertexNormals();
    this.scene.add(new THREE.Mesh(far, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1 })));

    // The sea, all the way round the island to the horizon
    const sea = new THREE.Mesh(new THREE.PlaneGeometry(24000, 24000), new THREE.MeshStandardMaterial({ color: 0x2277cc, roughness: 0.2, metalness: 0.35, transparent: true, opacity: 0.9 }));
    sea.rotation.x = -Math.PI / 2;
    sea.position.set(0, SEA_LEVEL, 0);
    this.scene.add(sea);

    // Shared terrain material: flat region colours, with light bands across each road near it
    this.terrainMat = bandMaterial(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1 }), { near: 70, far: 110, lift: 0.7 });
  }

  // ------------------------------------------------------------ Props (markers, gantries, boards)
  _buildProps() {
    const W = this.world, g = new THREE.Group();
    this.props = g;
    const hub = W.hub;
    const hs = W.samples[hub.idx];
    const hubG = makeGantry(hs.hw * 2 + 10, 'HORIZON FESTIVAL', '#ff6b1a', '#fff', 7.5);
    hubG.position.set(hs.p.x, hs.p.y, hs.p.z); hubG.rotation.y = hs.heading; g.add(hubG);
    const flagColors = [0xff6b1a, 0x2f7bff, 0x3ddc84, 0xffd23f, 0x00e5c7, 0xff4d9d];
    for (let i = 0; i < 12; i++) {
      const side = i % 2 ? 1 : -1, s = W.samples[W.roadWrap(W.roadOf(hub.idx), hub.idx + (i - 6) * 9, true)];
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.1, 9, 5), new THREE.MeshStandardMaterial({ color: 0xdddddd }));
      const x = s.p.x + s.n.x * side * (s.hw + 5), z = s.p.z + s.n.z * side * (s.hw + 5);
      pole.position.set(x, s.p.y + 4.5, z); g.add(pole);
      const flag = new THREE.Mesh(new THREE.BoxGeometry(0.1, 3.2, 1.6), new THREE.MeshStandardMaterial({ color: flagColors[i % flagColors.length], side: THREE.DoubleSide }));
      flag.position.set(x, s.p.y + 7.4, z + 0.8); g.add(flag);
    }
    g.add(makeBeam(0xff6b1a, hub.x, hub.y, hub.z, 90));

    // Events: roadside sign, light beam and a glowing start ring on the road
    this.eventRings = [];
    for (const e of W.events) {
      const s = W.samples[e.idx];
      g.add(makeSign(e.name, e.track.kind === 'stage' ? '#3ddc84' : '#ff6b1a', e.x, W.terrainHeight(e.x, e.z), e.z, s.heading + Math.PI / 2 * e.side));
      g.add(makeBeam(e.track.kind === 'stage' ? 0x3ddc84 : 0xff8a3d, e.x, e.y, e.z, 70));
      const ring = new THREE.Mesh(new THREE.RingGeometry(Math.max(6, s.hw + 1) - 1.4, Math.max(6, s.hw + 1), 48), new THREE.MeshBasicMaterial({ color: 0xffb347, transparent: true, opacity: 0.7, side: THREE.DoubleSide, depthWrite: false }));
      ring.rotation.x = -Math.PI / 2; ring.position.set(s.p.x, s.p.y + W.roadOf(e.idx).yOff + 0.06, s.p.z);
      g.add(ring); this.eventRings.push(ring);
    }
    // Championship venues: a gold gantry over the road, a trophy-gold beam and start ring
    for (const c of W.championships) {
      const s = W.samples[c.idx];
      const gt = makeGantry(s.hw * 2 + 8, c.name, '#4a3600', '#ffd23f', 7.4);
      gt.position.set(s.p.x, s.p.y, s.p.z); gt.rotation.y = s.heading; g.add(gt);
      g.add(makeSign(c.name, '#ffd23f', c.x, W.terrainHeight(c.x, c.z), c.z, s.heading + Math.PI / 2));
      g.add(makeBeam(0xffd23f, c.x, c.y, c.z, 110));
      const ring = new THREE.Mesh(new THREE.RingGeometry(Math.max(6, s.hw + 1) - 1.4, Math.max(6, s.hw + 1), 48), new THREE.MeshBasicMaterial({ color: 0xffd23f, transparent: true, opacity: 0.7, side: THREE.DoubleSide, depthWrite: false }));
      ring.rotation.x = -Math.PI / 2; ring.position.set(s.p.x, s.p.y + W.roadOf(c.idx).yOff + 0.06, s.p.z);
      g.add(ring); this.eventRings.push(ring);
    }
    // Garages: a coloured pad on the forecourt (drive onto it) and a beam to find it from afar
    // AUD6-INFO-01: the dealer pad used to be sky blue — palette is teal/orange/dark
    // plus white, so the dealer pad/beam is white (distinct from teal HQ and orange tuning).
    const GARAGE_COLOR = { hq: 0x22d3b5, dealer: 0xffffff, tuning: 0xf97316 };
    for (const gr of W.garages) {
      const col = GARAGE_COLOR[gr.type];
      const ring = new THREE.Mesh(new THREE.RingGeometry(5.4, 7, 48), new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: 0.75, side: THREE.DoubleSide, depthWrite: false }));
      ring.rotation.x = -Math.PI / 2; ring.position.set(gr.x, gr.y + 0.1, gr.z);
      g.add(ring); this.eventRings.push(ring);
      g.add(makeBeam(col, gr.x, gr.y, gr.z, 90));
    }
    // Speed traps: a camera gantry across the road
    for (const t of W.traps) {
      const s = W.samples[t.idx];
      const gt = makeGantry(s.hw * 2 + 6, 'SPEED TRAP', '#1d3f7a', '#8fd0ff', 6.4, true);
      gt.position.set(s.p.x, s.p.y, s.p.z); gt.rotation.y = s.heading; g.add(gt);
    }
    // Drift and speed zones: start and finish gantries
    for (const z of [...W.drifts, ...W.zones]) {
      const drift = z.kind === 'drift';
      for (const [i, label] of [[z.i0, drift ? 'DRIFT ZONE' : 'SPEED ZONE'], [z.i1, 'END']]) {
        const s = W.samples[i];
        const gz = makeGantry(s.hw * 2 + 6, label, drift ? '#ff6b1a' : '#135a66', drift ? '#0a141a' : '#9df3ff', 5.8);
        gz.position.set(s.p.x, s.p.y, s.p.z); gz.rotation.y = s.heading; g.add(gz);
      }
    }
    // Bonus boards
    const boardTex = makeBoardTexture();
    this._ownedTexs.push(boardTex);   // shared by every board, freed once in dispose (W4-5)
    for (const b of W.boards) {
      if (this.prog.boards.includes(b.id)) continue;
      const bm = new THREE.Group();
      const post = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.14, 2.2, 6), new THREE.MeshStandardMaterial({ color: 0x5a5e66 }));
      post.position.y = 1.1; bm.add(post);
      const panel = new THREE.Mesh(new THREE.BoxGeometry(3.4, 2.1, 0.16), new THREE.MeshStandardMaterial({ map: boardTex, roughness: 0.6, emissive: 0x3ddc84, emissiveIntensity: 0.25 }));
      panel.position.y = 3.1; panel.castShadow = this.highQ; bm.add(panel);
      bm.position.set(b.x, b.y, b.z); bm.rotation.y = b.heading;
      g.add(bm); this.boardMeshes.set(b.id, bm);
    }
    this.scene.add(g);
  }

  /**
   * Markers stand all over the island in one group, so without this every gantry, sign, ring
   * and board was drawn even kilometres away in the haze. Beyond PROP_DRAW metres they are
   * hidden; the tall light beams (the way to find an event from afar) always show.
   */
  _cullProps(force = false) {
    if (!this.props || !this.car) return;
    this.propCull = (this.propCull || 0) - 1;
    if (this.propCull > 0 && !force) return;
    this.propCull = 10;   // every 10 frames is plenty at driving speed
    const p = this.car.pos, r2 = PROP_DRAW * PROP_DRAW;
    for (const o of this.props.children) {
      if (o.userData.beam) {
        // beams always show, but the glow fades at very long range so it
        // does not read as a thin sky glitch; the solid core stays full so
        // the marker is still findable from afar
        const dx = o.position.x - p.x, dz = o.position.z - p.z;
        const d = Math.sqrt(dx * dx + dz * dz);
        const f = d < 500 ? 1 : Math.max(0.3, 1 - (d - 500) / 1500 * 0.7);
        if (o.userData.beamGlow) o.userData.beamGlow.material.opacity = o.userData.beamGlowBase * f;
        continue;
      }
      const dx = o.position.x - p.x, dz = o.position.z - p.z;
      o.visible = dx * dx + dz * dz < r2;
    }
  }

  // ------------------------------------------------------------ Chunk streaming
  _chunkKey(cx, cz) { return `${cx},${cz}`; }

  /** Build missing chunks near the player (all of them when `all`, else a couple per frame) and drop far ones; `dt` is the frame's game time. */
  _streamChunks(all = false, dt = 0) {
    const px = this.car.pos.x, pz = this.car.pos.z;
    // Drop far chunks once a second of game time, whatever the frame rate (a slow device must
    // not skip it, or it keeps ever more chunks and slows down further), and straight away
    // after a jump (`all`: fast travel, resume), before the new area is built.
    this.evictTimer = (this.evictTimer ?? 1) - dt;
    if (all || this.evictTimer <= 0) {
      this.evictTimer = 1;
      for (const [key, c] of this.chunks) {
        if (Math.hypot(c.x - px, c.z - pz) > VIEW_R + 320) {
          this.scene.remove(c.group);
          for (const h of c.batched) this.batcher.remove(h);
          disposeGroup(c.group);
          this.chunks.delete(key);
        }
      }
      // after a jump the old area's slots rarely fit the new one's pieces: pack the batches
      if (all) this.batcher.compact();
    }
    const ccx = Math.floor(px / CHUNK), ccz = Math.floor(pz / CHUNK);
    // A17: skip the want-list build/sort when the player has not moved 50 m,
    // no eviction was due and no chunk builds are pending.
    const cellKey = Math.floor(px / 50) + ',' + Math.floor(pz / 50);
    if (!all && this.evictTimer > 0 && this._streamCell === cellKey && !this._streamPending) return;
    this._streamCell = cellKey;
    const R = Math.ceil(VIEW_R / CHUNK);
    const want = [];
    for (let dx = -R; dx <= R; dx++) for (let dz = -R; dz <= R; dz++) {
      const cx = ccx + dx, cz = ccz + dz;
      const wx = (cx + 0.5) * CHUNK, wz = (cz + 0.5) * CHUNK;
      if (coastDist(wx, wz) < -CHUNK) continue;   // open sea: nothing to build
      const d = Math.hypot(wx - px, wz - pz);
      if (d > VIEW_R) continue;
      const key = this._chunkKey(cx, cz);
      if (!this.chunks.has(key)) want.push({ cx, cz, key, d });
    }
    want.sort((a, b) => a.d - b.d);
    const budget = all ? want.length : 2;
    this._streamPending = want.length > budget;
    for (let i = 0; i < Math.min(budget, want.length); i++) {
      const w = want[i];
      const c = this._buildChunk(w.cx, w.cz);
      this.chunks.set(w.key, c);
      this.scene.add(c.group);
    }
  }

  _buildChunk(cx, cz) {
    const W = this.world;
    const x0 = (cx + 0.5) * CHUNK, z0 = (cz + 0.5) * CHUNK;
    const group = new THREE.Group();
    const geo = new THREE.PlaneGeometry(CHUNK, CHUNK, SEG, SEG);
    geo.rotateX(-Math.PI / 2);
    const pos = geo.attributes.position;
    const n = pos.count;
    const colors = new Float32Array(n * 3), normals = new Float32Array(n * 3);
    const col = new THREE.Color();
    const d = 3;
    // PERF: the old loop called terrainHeight 5x per vertex (centre + 4 for the
    // normal's finite differences) — ~2,200 calls per chunk. The heights form a
    // regular 10 m grid (SEG=20 over a 200 m chunk), so interior normals come
    // from the already-computed neighbour heights instead: same smooth-field
    // normals, ~5x fewer terrainHeight calls. Edge vertices keep the exact
    // +/-3 m sampling (their neighbours live in the next chunk). Verified by
    // screenshot against the old normals (qa-vi/vi-chunk-before.png).
    const hs = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const x = x0 + pos.getX(i), z = z0 + pos.getZ(i);
      const h = W.terrainHeight(x, z);
      hs[i] = h;
      pos.setY(i, h);
      groundColor(W, x, z, h, col);
      colors.set([col.r, col.g, col.b], i * 3);
    }
    const W1 = SEG + 1;   // vertices per grid row
    for (let i = 0; i < n; i++) {
      const r = (i / W1) | 0, c = i % W1;
      let nx, nz;
      if (c > 0 && c < SEG && r > 0 && r < SEG) {
        nx = -(hs[i + 1] - hs[i - 1]) / (2 * (CHUNK / SEG));
        nz = -(hs[i + W1] - hs[i - W1]) / (2 * (CHUNK / SEG));
      } else {
        const x = x0 + pos.getX(i), z = z0 + pos.getZ(i);
        const hx = W.terrainHeight(x + d, z) - W.terrainHeight(x - d, z);
        const hz = W.terrainHeight(x, z + d) - W.terrainHeight(x, z - d);
        nx = -hx / (2 * d); nz = -hz / (2 * d);
      }
      const l = Math.hypot(nx, 1, nz);
      normals.set([nx / l, 1 / l, nz / l], i * 3);
    }
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
    addBandAttributes(geo, (x, z) => {
      const nr = W.nearestGlobal(x, z, 3);   // 40 m cells: reaches past the 110 m fade
      return nr.idx < 0 ? { s: 0, dist: 1e4 } : { s: W.samples[nr.idx].li * 2, dist: nr.dist };
    }, x0, z0);
    const mesh = new THREE.Mesh(geo, this.terrainMat);
    mesh.position.set(x0, 0, z0);
    mesh.receiveShadow = true;
    group.add(mesh);

    const chunk = { group, x: x0, z: z0, buildings: [] };
    const rand = mulberry32(cx * 73856093 ^ cz * 19349663 ^ 0x5bd1e995);
    const cityPad = CITY_OUTSKIRTS + CHUNK / 2 + 30;   // any chunk that can hold a city building
    const inCity = x0 > CITY.x0 - cityPad && x0 < CITY.x1 + cityPad && z0 > CITY.z0 - cityPad && z0 < CITY.z1 + cityPad;

    // Trees, then bushes and boulders (denser near the roads, where they frame the view)
    const region = W.regionAt(x0, z0).id;
    const density = { forest: 0.0011, grass: 0.00022, alpine: 0.00035, coast: 0.00026, desert: 0.00014, city: 0 }[region] || 0;
    const biome = { forest: 'forest', grass: 'meadow', alpine: 'alpine', coast: 'coast', desert: 'desert' }[region];
    if (density > 0 && biome && coastDist(x0, z0) > -CHUNK) {
      const spot = (count, clearance, scale) => {
        const out = [];
        for (let t = 0; t < count * 3 && out.length < count; t++) {
          const x = x0 + (rand() - 0.5) * CHUNK, z = z0 + (rand() - 0.5) * CHUNK;
          if (coastDist(x, z) < 45) continue;
          if (inWater(x, z, 2)) continue;
          if (x > CITY.x0 - 90 && x < CITY.x1 + 90 && z > CITY.z0 - 90 && z < CITY.z1 + 90) continue;
          const near = W.nearestGlobal(x, z, 1);
          if (near.idx >= 0 && near.dist < W.samples[near.idx].hw + clearance) continue;
          const h = W.terrainHeight(x, z);
          if (region === 'alpine' && h > 190) continue;  // above the tree line
          out.push([x, z, scale[0] + rand() * scale[1], rand() * Math.PI * 2, h]);
        }
        return out;
      };
      const q = this.highQ ? 1 : 0.55;
      const trees = spot(Math.round(density * CHUNK * CHUNK * q), 6.5, [0.75, 0.6]);
      const under = spot(Math.round(Math.max(6, density * CHUNK * CHUNK * 0.6) * q), 3.5, [0.7, 0.9]);
      const veg = vegetationMesh([[biome, trees, 'trees'], [biome, under, 'under']], this.highQ);   // one draw call per chunk
      if (veg) group.add(veg);
    }

    // City blocks: buildings on lots between the streets
    if (inCity) this._buildCityLots(chunk, x0, z0);
    // Roadside props; the solid ones join the chunk's colliders
    const props = this.propsByChunk.get(this._chunkKey(cx, cz));
    if (props) {
      this.propKit.build(group, props);
      for (const p of props) chunk.buildings.push(...p.colliders);
    }
    // Terrain, plants, buildings and props share their materials with every other chunk:
    // move them into the world's batches (one draw call per material for all chunks).
    // Cars in showroom windows (LOD objects) stay as they are.
    const underLOD = (o) => { for (let x = o.parent; x && x !== group; x = x.parent) if (x.isLOD) return true; return false; };
    chunk.batched = this.batcher.absorb(group, (m) => m === this.terrainMat || m.userData.shared, underLOD);
    return chunk;
  }

  _buildCityLots(chunk, x0, z0) {
    const W = this.world;
    if (!this.facadeMats) {
      this.facadeMats = [0x9aa4b4, 0x6f8aa8, 0xb9ad98, 0x7c7f88].map(c => new THREE.MeshStandardMaterial({ map: makeFacadeTexture(c), roughness: 0.55, metalness: 0.15 }));
      // the outskirts: corrugated warehouses and brick shopfronts
      this.warehouseMats = [0x8e9aa3, 0x6d7f74, 0xa58b6a].map(c => new THREE.MeshStandardMaterial({ map: makeWarehouseTexture(c), roughness: 0.7, metalness: 0.25 }));
      this.shopMats = [0x9a5a44, 0xb9a27e, 0x7a6e66].map(c => new THREE.MeshStandardMaterial({ map: makeShopTexture(c), roughness: 0.8, metalness: 0.05 }));
      this.roofMat = new THREE.MeshStandardMaterial({ color: 0x4a4d55, roughness: 1 });
      for (const m of [...this.facadeMats, ...this.warehouseMats, ...this.shopMats, this.roofMat]) m.userData.shared = true;   // reused by every city chunk
    }
    const holder = new THREE.Group();   // merged per material below: one draw call per facade
    for (const b of W.buildings) {
      if (Math.abs(b.x - x0) > CHUNK / 2 || Math.abs(b.z - z0) > CHUNK / 2) continue;
      const { w, d, h } = b;
      const geo = new THREE.BoxGeometry(w, h, d);
      const uv = geo.attributes.uv;
      for (let v = 0; v < uv.count; v++) {
        const face = Math.floor(v / 4);
        const su = face < 2 ? d : face < 4 ? w : w, sv = face < 2 ? h : face < 4 ? d : h;
        // office facades repeat a 4 m × 3.6 m window bay; outskirts walls take their texture
        // once over the full height (a shopfront at street level), every 10 m along
        if (b.style === 'office' || !b.style) uv.setXY(v, uv.getX(v) * su / 4, uv.getY(v) * sv / 3.6);
        else uv.setXY(v, uv.getX(v) * su / 10, uv.getY(v) * (face < 2 || face > 3 ? 1 : sv / 10));
      }
      const mats = b.style === 'warehouse' ? this.warehouseMats : b.style === 'shop' ? this.shopMats : this.facadeMats;
      const facade = mats[Math.floor(b.mat * mats.length)];
      const m = new THREE.Mesh(geo, [facade, facade, this.roofMat, this.roofMat, facade, facade]);
      const gy = W.terrainHeight(b.x, b.z);
      b.baseY = gy;   // collision level guard reuses this instead of re-sampling per substep (W4-4)
      m.position.set(b.x, gy + h / 2 - 0.4, b.z);
      m.rotation.y = b.rot;
      holder.add(m);
      chunk.buildings.push(b);
    }
    mergeByMaterial(chunk.group, holder);
    holder.traverse(o => { if (o.isMesh) o.geometry.dispose(); });
    // the squares: a ring of trees round each one
    const trees = [];
    for (const q of W.plazas) {
      if (Math.abs(q.x - x0) > CHUNK / 2 || Math.abs(q.z - z0) > CHUNK / 2) continue;
      for (let k = 0; k < 9; k++) {
        const a = (k / 9) * Math.PI * 2, rr = k % 3 === 0 ? q.r * 0.35 : q.r * 0.75;
        const x = q.x + Math.cos(a) * rr, z = q.z + Math.sin(a) * rr;
        trees.push([x, z, 0.8 + ((k * 37) % 10) / 25, a, W.terrainHeight(x, z)]);
      }
    }
    const park = vegetationMesh([['park', trees, 'trees']], this.highQ);
    if (park) chunk.group.add(park);
  }

  // ------------------------------------------------------------ Game loop
  setPaused(p) { if (this.paused === p) return; this.paused = p; if (p) this.audio.stopEngines(); else this._setupAudio(); } // idempotent (M14)

  /** Hide the world while a circuit event runs. */
  suspend() {
    if (this._levelTimer) { clearTimeout(this._levelTimer); this._levelTimer = null; }
    this.suspended = true;
    this.audio.stopEngines();
    this.hud.hide();
    if (this.carSystems) this.carSystems.setButtonsVisible(false);
    this.input.setTouchVisible(false);
    this.endDrift(true); this.zone = null;
  }

  /** Back from an event: car parked at the event marker. */
  resume(marker) {
    this.suspended = false;
    if (marker) this.placeAt(marker.idx, 4);
    this.car.input.throttle = 0; this.car.input.brake = 0;
    this.hud.show();
    if (this.carSystems) this.carSystems.setButtonsVisible(true);
    this._streamChunks(true); this._cullProps(true);
    this._snapCamera();
    this._setupAudio();
    this.input.setTouchVisible(true, 'roam');
    this.prompt = null; this.promptCooldown = 2;
  }

  /** Fast travel to a marker. */
  teleportTo(marker) {
    this.placeAt(marker.idx, 4);
    this._updateRoute();
    this.endDrift(true); this.zone = null;
    this._streamChunks(true); this._cullProps(true);
    this._snapCamera();
    this.promptCooldown = 2;
    this.hud.popup(marker.name.toUpperCase(), 'fast travel');
  }

  resetCar() {
    const idx = this.world.nearestGlobal(this.car.pos.x, this.car.pos.z).idx;
    if (idx >= 0) this.placeAt(idx, 0, false);   // respawn, not fast travel: pursuit tracking stands (W4-2)
    this.endDrift(true); this.zone = null;
    if (idx >= 0 && this.systems) this.systems.onReset(); // refuel only on an actual reset (A30)
  }

  update(dt) {
    if (this._disposed || this.paused || this.suspended) return;
    if (!Number.isFinite(dt) || dt <= 0) return; // NaN/negative dt guard (L13)
    dt = Math.min(dt, 1 / 20);
    this.time += dt;
    this._frame = (this._frame || 0) + 1;   // per-frame cache stamp (W4-7)
    const car = this.car;
    const p = this.profile;
    const ctl = getControl(p.settings.p1Control);
    this.input.vf = car.vf;
    const r = this.input.read(ctl.scheme === 'none' ? 'wasd' : ctl.scheme, this.padIndex(), 0);
    car.input.throttle = r.throttle; car.input.brake = r.brake; car.input.steer = r.steer; car.input.handbrake = r.handbrake; car.input.nitro = r.nitro;
    if (this.systems && this.systems.fuel <= 0) { car.input.throttle = 0; car.input.nitro = false; if (car.vf <= 0.3) car.input.brake = 0; } // empty: no throttle/reverse BEFORE physics (H5/A3)
    if (r.reset) this.resetCar();
    const accept = this.input.justPressed('Enter') || this.input.justPressed('NumpadEnter') || this.input.justPressed('KeyE') || this._padJust(0);
    if ((this.input.justPressed('KeyM') || this.input.justPressed('Tab') || this._padJust(8))) this.requestMap = true;
    // Systems keys: B cycles car/bus/truck at the Bus Terminal, P toggles the
    // spoiler, E talks to the nearest NPC (or buys a business when near one).
    // E is guarded by !this.prompt: horizon already uses E to accept prompts.
    if (this.input.justPressed('KeyB') && this.systems) this.systems.handleKey('KeyB');
    if (this.carSystems) for (const k of ['KeyC', 'KeyL', 'KeyT']) if (this.input.justPressed(k)) this.carSystems.handleKey(k);
    if (this.input.justPressed('KeyP') && this.systems) this.systems.handleKey('KeyP');
    if (this.input.justPressed('KeyE') && !this.prompt && this.systems) {
      const b = this._nearestBusiness();
      if (b && !b.owned) { const res = this.systems.buyBusiness(b.id); if (!res.ok) this.hud.toast(res.reason); } // never silent (M7)
      else if (b && b.owned && !b.upgraded) { const res = this.systems.upgradeBusiness(b.id); if (!res.ok) this.hud.toast(res.reason); } // upgrade reachable (L13)
      else this.systems.handleKey('KeyE');
    }
    if (this.promptCooldown > 0) this.promptCooldown -= dt;
    if (accept && this.prompt && this.promptCooldown <= 0) {
      if (this.prompt.kind === 'event' && (this.prog.guide === 'event' || this.prog.guide === 'race')) this._guideStep('done');
      this.onEvent(this.prompt);
      return;
    }

    if (this.carSystems) this.carSystems.prePhysics(car, dt); // damage steering pull / misfire
    const prevIdx = car.trackIdx;
    const prevPos = this.tmp.copy(car.pos);
    const steps = 2, sdt = dt / steps;
    for (let s = 0; s < steps; s++) {
      car.update(sdt, { track: this.world, live: true, waterDepth });
      this._collideWorld(car);
    }
    this.traffic.update(dt);
    // Systems read car.carHit (the traffic-collision signal) before horizon
    // zeroes it every frame, so the systems update goes here, not later.
    if (this.systems) this.systems.update(dt);
    // car-to-car hits: shake and sound scale with the change of speed (ΔV) the hit gave us
    this.crashCd = (this.crashCd || 0) - dt;
    if (car.carHit > 1.5) {
      this.camera.userData.shake = Math.max(this.camera.userData.shake, crashShake(car.carHit));
      this.audio.impact(car.carHit);
      if (car.carHit > 6 && this.crashCd <= 0) { this.crashCd = 2; this.hud.toast(`Crash · ΔV ${Math.round(car.carHit * 3.6)} km/h`); }
    }
    car.carHit = 0;
    const teleported = (this.systems && this.systems._teleported) || Math.hypot(car.pos.x - prevPos.x, car.pos.z - prevPos.z) > 50;
    let moved = Math.hypot(car.pos.x - prevPos.x, car.pos.z - prevPos.z);
    // a systems teleport (busted) is not driving (H3): exclude the jump from
    // distance and rebase the zone index instead of crossing everything between
    if ((this.systems && this.systems._teleported) || moved > 50) {
      const jump = moved;
      moved = 0;
      if (this.systems) this.systems._teleported = false;
      this.endDrift(true); this.zone = null;
      this._bizFrame = -1;   // nearest-business cache is for the old spot (W4-7)
      // A far systems teleport (busted: car placed at the prison) gets the same
      // arrival handling as fast travel, not 2-chunks-a-frame streaming with
      // terrain holes and a camera easing from the arrest site (W4-3). The
      // synchronous stream-all hitch is what teleportTo already accepts.
      if (jump > 200) { this._streamChunks(true); this._cullProps(true); this._snapCamera(); }
      this._updateZones(car, car.trackIdx, dt);
    } else this._updateZones(car, prevIdx, dt);
    this.prog.stats.distance = (this.prog.stats.distance || 0) + moved / 1000;

    this._updateBoards(car, teleported ? car.pos : prevPos); // teleport segment collects nothing (A12)
    this._updateMarkers(car, dt);
    this.routeTimer = (this.routeTimer || 0) - dt;
    if (this.waypoint && this.routeTimer <= 0) { this.routeTimer = 0.4; this._updateRoute(); }

    // Effects, camera, sound
    const fxCars = this._fxCars || (this._fxCars = [car]);   // reused, car object swaps at the garage (W4-7)
    fxCars[0] = car;
    this.fx.setViewport(this.viewport.h, this.camera.fov);
    this.fx.update(fxCars, dt);
    this.flames.setViewport(this.viewport.h, this.camera.fov);
    this.flames.update(fxCars, dt);
    // World-expansion module animations (waterfalls, ferris wheel, blinking
    // tower lights, moving gondolas/funicular).
    if (this.waterGroup) updateWater(dt, this.time, this.waterGroup);
    if (this.placesGroup) updatePlaces(dt, this.time);
    if (this.transportGroup) updateTransport(dt, this.time);
    const wallPeak = Math.max(car.wallHit || 0, car.wallHitPeak || 0); // both substeps (A13)
    if (wallPeak > 4) { this.camera.userData.shake = Math.min(0.6, wallPeak * 0.05); this.audio.impact(wallPeak); }
    car.wallHitPeak = 0; // consumed (systems already read it this frame)
    updateChaseCamera(this.camera, car, dt, this.tmp2);
    if (this.carSystems) this.carSystems.update(dt); // cockpit overrides chase when active
    // Never let the chase camera bury itself in a hillside: on steep
    // switchbacks the heading lag swings it into the slope behind the car.
    // Lift it just above the ground at its own position and re-aim (in tunnels
    // and on flat roads the ground there is road level, so this never bites).
    if (!this.carSystems || this.carSystems.camMode !== 'cockpit') this._clampCamera();
    aimSun(this.sun, this.tmp2.copy(car.pos));
    if (this.engine) this.audio.updateEngine(this.engine, clamp(car.speed / car.stats.maxSpeed, 0, 1), car.input.throttle, car.drifting || (car.input.handbrake && car.speed > 5), 1);
    if (this.engine) {
      const dirt = this.world.roadOf(car.trackIdx)?.kind === 'dirt';
      this.audio.updateRoad(this.engine, car.speed, car.offroad || dirt);
      // the traffic nearest the camera
      const e = this.camera.matrixWorld.elements, rl = Math.hypot(e[0], e[2]) || 1;
      // reused crowd buffer (M20): no per-frame array/object allocation
      const crowd = this._crowdBuf || (this._crowdBuf = []);
      crowd.length = this.traffic.cars.length;
      for (let i = 0; i < crowd.length; i++) {
        const t = this.traffic.cars[i];
        const o = crowd[i] || (crowd[i] = { key: '', x: 0, z: 0, speedFrac: 0, throttle: 0.4 });
        o.key = 'tr' + t.id; o.x = t.pos.x; o.z = t.pos.z; o.speedFrac = clamp(t.speed / 50, 0, 1);
      }
      const camPos = this._crowdCam || (this._crowdCam = { x: 0, z: 0, rx: 0, rz: 0 });
      camPos.x = this.camera.position.x; camPos.z = this.camera.position.z; camPos.rx = e[0] / rl; camPos.rz = e[2] / rl;
      this.audio.updateCrowd(crowd, camPos);
    }
    const ringOpacity = 0.45 + 0.3 * Math.sin(this.time * 3);
    for (const ring of this.eventRings) if (ring.visible) ring.material.opacity = ringOpacity;   // culled rings need no write (W4-7)

    this._streamChunks(false, dt);
    this._cullProps();
    this.hud.update(dt);

    this.saveTimer += dt;
    if (this.saveTimer > 6) { this.saveTimer = 0; this.saveState(); }
  }

  padIndex() {
    // AUD4-LOW-01: the chosen control scheme wins. A connected gamepad must
    // not hijack driving when the player picked keys: races already respect
    // the scheme via getControl() (pad: -1 for wasd/arrows); free roam did not.
    const m = /^pad(\d+)$/.exec(this.profile.settings.p1Control || '');
    return m ? +m[1] : -1;
  }

  _padJust(button) {
    const pi = this.padIndex();
    if (pi < 0) return false;
    const gp = this.input.gamepad(pi);
    const down = !!(gp && gp.buttons[button] && gp.buttons[button].pressed);
    const key = `hz:${pi}:${button}`;
    const was = this.input.padPressed.get(key);
    this.input.padPressed.set(key, down);
    return down && !was;
  }

  /** The shoreline (a little way into the water) and city buildings are solid. */
  _collideWorld(car) {
    let hit = 0;
    const push = (nx, nz, pen) => {
      car.pos.x += nx * pen; car.pos.z += nz * pen;
      const vn = car.vel.x * nx + car.vel.z * nz;
      if (vn < 0) { hit = Math.max(hit, -vn); car.vel.x -= nx * vn * 1.3; car.vel.z -= nz * vn * 1.3; }
    };
    // wading out to sea: pushed back toward the beach at the shoreline
    // itself, so the beach is drivable to the water's edge but the car
    // stops before it submerges (the old -20 let it sink ~2 m under).
    const DEEP = 14;
    const d = coastDist(car.pos.x, car.pos.z);
    if (d < DEEP) {
      const e = 3;
      let gx = coastDist(car.pos.x + e, car.pos.z) - coastDist(car.pos.x - e, car.pos.z);
      let gz = coastDist(car.pos.x, car.pos.z + e) - coastDist(car.pos.x, car.pos.z - e);
      const gl = Math.hypot(gx, gz) || 1;
      push(gx / gl, gz / gl, DEEP - d);
    }
    // buildings in the surrounding chunks (each is a box turned to face its street)
    const ccx = Math.floor(car.pos.x / CHUNK), ccz = Math.floor(car.pos.z / CHUNK);
    for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) {
      const c = this.chunks.get(this._chunkKey(ccx + dx, ccz + dz));
      if (!c || !c.buildings.length) continue;
      for (const b of c.buildings) {
        const ox = car.pos.x - b.x, oz = car.pos.z - b.z;
        if (ox * ox + oz * oz > (b.r + 3) * (b.r + 3)) continue;   // distance cull first (W4-4)
        // different level (A16): above the roof (flyover over a building)
        // or well below its base (tunnel under it) does not collide
        if (b.h) {
          const baseY = b.baseY ?? this.world.terrainHeight(b.x, b.z);   // cached at chunk build (W4-4)
          if (car.pos.y > baseY + b.h - 0.4 || car.pos.y < baseY - 6) continue;
        }
        const cs = Math.cos(b.rot), sn = Math.sin(b.rot);
        const lx = ox * cs - oz * sn, lz = ox * sn + oz * cs;     // car in the building's own frame
        const px = b.hw + 1.1 - Math.abs(lx), pz = b.hd + 1.1 - Math.abs(lz);
        if (px <= 0 || pz <= 0) continue;
        // push out along the shallower local axis, back in world space
        if (px < pz) { const sx = Math.sign(lx || 1); push(sx * cs, -sx * sn, px); }
        else { const sz = Math.sign(lz || 1); push(sz * sn, sz * cs, pz); }
      }
    }
    if (hit > 0) {
      const fx = Math.sin(car.heading), fz = Math.cos(car.heading);
      car.vf = car.vel.x * fx + car.vel.z * fz;
      car.vr = car.vel.x * -fz + car.vel.z * fx;
      car.wallHit = Math.max(car.wallHit, hit);
      car.wallHitPeak = Math.max(car.wallHitPeak || 0, hit);
    }
  }

  // ------------------------------------------------------------ Skills: traps, drift & speed zones, boards
  _updateZones(car, prevIdx, dt) {
    const W = this.world;
    const idx = car.trackIdx;
    const s = W.samples[idx];
    const onRoad = Math.abs(W.lateral(car.pos, idx)) < s.hw + 3;
    // seam-aware index delta (M13): on a closed road, wrapping the index seam
    // is a small step, not a jump across the whole road
    const road = W.roadOf(idx);
    const wrapDelta = (d) => road.closed ? ((d % road.n) + road.n * 1.5) % road.n - road.n / 2 : d;
    const delta = W.samples[prevIdx].road === s.road ? wrapDelta(idx - prevIdx) : Infinity;
    const sameRoad = Math.abs(delta) < 60;
    const crossed = (i) => {
      if (!sameRoad || !onRoad || car.speed <= 2 || delta === 0) return false;
      const rel = wrapDelta(i - prevIdx);
      return delta > 0 ? (rel > 0 && rel <= delta) : (rel < 0 && rel >= delta);
    };

    // Speed traps
    for (const t of W.traps) if (crossed(t.idx)) this._trap(t, car.speed * 3.6);

    // Drift zones
    if (this.drift) {
      const z = this.drift.zone;
      const inside = W.roadOf(idx).id === z.road && W.inRange(idx, z.i0 - 2, z.i1 + 2);
      if (car.drifting && onRoad) this.drift.score += Math.abs(car.vr) * car.speed * dt * 2.2 * (1 + car.speed / 60);
      if (car.speed < 1.5) this.drift.stopped += dt; else this.drift.stopped = 0;
      const exitIdx = (this.drift.dir || 1) > 0 ? z.i1 : z.i0;
      if (crossed(exitIdx)) this.endDrift(false); // passing the END gantry completes, seam or not (M13)
      else if (!inside || this.drift.stopped > 2) this.endDrift(true); // only the END gantry pays out (A15)
    } else if (onRoad) {
      for (const z of W.drifts) if ((crossed(z.i0) && delta > 0) || (crossed(z.i1) && delta < 0)) {
        this.drift = { zone: z, score: 0, stopped: 0, dir: delta > 0 ? 1 : -1 };
        this.hud.popup('DRIFT ZONE', z.lengthM + ' m · slide to the END gantry');
      }
    }

    // Speed zones (average speed between the gantries, either direction)
    if (this.zone) {
      const z = this.zone.zone;
      this.zone.time += dt;
      const exitIdx = this.zone.dir > 0 ? z.i1 : z.i0;
      const entryIdx = this.zone.dir > 0 ? z.i0 : z.i1;
      if (crossed(exitIdx)) { this._zoneDone(z, this.zone.time); this.zone = null; }
      else if (crossed(entryIdx) || !onRoad && Math.abs(W.lateral(car.pos, idx)) > s.hw + 12 || W.roadOf(idx).id !== z.road) { this.zone = null; this.hud.toast('Speed zone cancelled'); }
    } else if (onRoad) {
      for (const z of W.zones) {
        if (crossed(z.i0) && delta > 0) { this.zone = { zone: z, time: 0, dir: 1 }; this.hud.popup('SPEED ZONE', z.lengthM + ' m · average speed counts'); }
        else if (crossed(z.i1) && delta < 0) { this.zone = { zone: z, time: 0, dir: -1 }; this.hud.popup('SPEED ZONE', z.lengthM + ' m · average speed counts'); }
      }
    }
    this.hud.live = this.drift ? { label: 'DRIFT ZONE', value: Math.round(this.drift.score).toLocaleString() } : this.zone ? { label: 'SPEED ZONE', value: this.zone.time.toFixed(1) + ' s' } : null;
  }

  _stars(value, thresholds) { let n = 0; for (const t of thresholds) if (value >= t) n++; return n; }
  _starStr(n) { return `${n} of 3`; }

  _trap(t, kph) {
    const stars = this._stars(kph, t.stars);
    const prev = this.prog.traps[t.id] || 0;
    const prevStars = this._stars(prev, t.stars);
    const best = kph > prev;
    if (best) this.prog.traps[t.id] = Math.round(kph);
    this.audio.lap();
    this.hud.popup(`${Math.round(kph)} km/h · ${this._starStr(stars)}`, best ? (prev ? 'SPEED TRAP · NEW BEST' : 'SPEED TRAP') : `SPEED TRAP · best ${Math.round(prev)} km/h`);
    this._reward(stars - prevStars, 300);
  }

  endDrift(cancel = false) {
    if (!this.drift) return;
    const { zone, score } = this.drift;
    this.drift = null;
    if (cancel || score < 50) { this.hud.toast('Drift zone ended'); return; }
    const stars = this._stars(score, zone.stars);
    const prev = this.prog.drifts[zone.id] || 0;
    const prevStars = this._stars(prev, zone.stars);
    if (score > prev) this.prog.drifts[zone.id] = Math.round(score);
    this.audio.lap();
    this.hud.popup(`${Math.round(score).toLocaleString()} · ${this._starStr(stars)}`, score > prev ? 'DRIFT ZONE · NEW BEST' : `DRIFT ZONE · best ${Math.round(prev).toLocaleString()}`);
    this._reward(stars - prevStars, 300);
  }

  _zoneDone(z, time) {
    const avg = (z.lengthM / Math.max(0.1, time)) * 3.6;
    const stars = this._stars(avg, z.stars);
    const prev = this.prog.zones[z.id] || 0;
    const prevStars = this._stars(prev, z.stars);
    if (avg > prev) this.prog.zones[z.id] = Math.round(avg);
    this.audio.lap();
    this.hud.popup(`${Math.round(avg)} km/h avg · ${this._starStr(stars)}`, avg > prev ? 'SPEED ZONE · NEW BEST' : `SPEED ZONE · best ${Math.round(prev)} km/h`);
    this._reward(stars - prevStars, 300);
  }

  /** New stars earned → XP and credits. */
  _reward(newStars, xpPerStar) {
    if (newStars <= 0) return;
    this.addXp(newStars * xpPerStar);
    this.profile.money += newStars * 250;
    this.hud.toast(`+${(newStars * 250).toLocaleString()} coins → wallet`);
    this.saveState();
  }

  addXp(n) {
    const before = levelForXp(this.prog.xp).level;
    this.prog.xp += n;
    this.hud.toast(`+${n} XP`);
    const after = levelForXp(this.prog.xp).level;
    if (after > before) {
      this.profile.money += 2000 * (after - before);
      if (this._levelTimer) clearTimeout(this._levelTimer);
      this._levelTimer = setTimeout(() => { this._levelTimer = null; if (!this.suspended && !this.paused) this.hud.popup(`LEVEL ${after}`, `+${(2000 * (after - before)).toLocaleString()} coins → wallet`); }, 900); // cleared on suspend/dispose (L8)
      this.audio.finish();
      this.onLevel(after);
    }
  }

  /** Passing traffic closely at speed. */
  nearMiss() {
    this.addXp(40); // level-up handling lives in addXp; toast after it so NEAR MISS stays visible
    this.hud.toast('NEAR MISS +40 XP');
  }

  _updateBoards(car, prevPos) {
    if (car.speed < 0.5) return; // slow drive-over collects too (L7)
    for (const b of this.world.boards) {
      const m = this.boardMeshes.get(b.id);
      if (!m) continue;
      // distance from the board to this frame's travel segment, so a fast
      // offset pass cannot step over the chord between frames (L7)
      const ax = prevPos ? prevPos.x : car.pos.x, az = prevPos ? prevPos.z : car.pos.z;
      const vx = car.pos.x - ax, vz = car.pos.z - az;
      const L2 = vx * vx + vz * vz;
      const u = L2 > 0 ? clamp(((b.x - ax) * vx + (b.z - az) * vz) / L2, 0, 1) : 0;
      const dx = ax + vx * u - b.x, dz = az + vz * u - b.z;
      if (dx * dx + dz * dz > 3.4 * 3.4) continue;
      this.props.remove(m); disposeGroup(m); this.boardMeshes.delete(b.id);
      this.prog.boards.push(b.id);
      this.audio.impact(6);
      this.hud.popup('BONUS BOARD', `${this.prog.boards.length} / ${this.world.boards.length} found`);
      this.addXp(BOARD_XP);
      this.saveState();
    }
  }

  /** Discovery of markers and the "start event" prompt. */
  _updateMarkers(car, dt = 1 / 60) {
    const W = this.world;
    this.prompt = null;
    let promptD2 = Infinity; // nearest marker wins, not last in range (M12)
    // discovered as a Set, rebuilt only when the saved array changes (W4-7;
    // same sync pattern as the radar's _discSet in horizonhud.js)
    if (!this._discSet || this._discSrc !== this.prog.discovered || this._discLen !== this.prog.discovered.length) {
      this._discSrc = this.prog.discovered; this._discLen = this.prog.discovered.length;
      this._discSet = new Set(this.prog.discovered);
    }
    for (const m of W.markers) {
      const dx = car.pos.x - m.x, dz = car.pos.z - m.z;
      const d2 = dx * dx + dz * dz;
      if (d2 < 130 * 130 && !this._discSet.has(m.id)) {
        this.prog.discovered.push(m.id);
        this._discSet.add(m.id); this._discLen = this.prog.discovered.length;
        this.hud.toast(`Discovered ${m.name}`);
        this.addXp(100);
      }
      // Hidden treasure: driving within 15 m of an uncollected treasure chest
      // pays 250 coins on top of the generic 100 XP discovery above.
      if (m.id && m.id.startsWith('treasure-')) {
        const t = (this.prog.treasure = this.prog.treasure || []);
        if (d2 < 15 * 15 && !t.includes(m.id)) {
          t.push(m.id);
          this.profile.money = (this.profile.money || 0) + 250;
          this.hud.toast('Hidden Treasure found · +250 coins');
        }
      }
      if (m.kind === 'event' || m.kind === 'series') {
        const s = W.samples[m.idx];
        const ex = car.pos.x - s.p.x, ez = car.pos.z - s.p.z;
        const r = Math.max(15, s.hw + 5);
        const ed2 = ex * ex + ez * ez;
        if (ed2 < r * r && ed2 < promptD2) { promptD2 = ed2; this.prompt = m; }
      } else if (m.kind === 'garage' && d2 < 9 * 9 && d2 < promptD2) { promptD2 = d2; this.prompt = m; }
    }
    // guide: reaching the first event's ring moves the tour on; the last tip times out
    this.guideTimer = (this.guideTimer || 0) + dt; // real elapsed time, not a 60 fps assumption
    // business purchase prompt: standing near an ownable business you do not
    // own yet shows the buy hint (E buys it — see the KeyE hook in update).
    // Throttled to one toast every 5 s so it never floods the toast area.
    if (this.systems) {
      const b = this._nearestBusiness();
      if (b && (!b.owned || !b.upgraded)) {
        this._bizToastIn = (this._bizToastIn || 0) - dt;
        if (this._bizToastIn <= 0) {
          this._bizToastIn = 5;
          // touch-aware wording (M6 partial: no touch button exists in scope)
          const key = this.input.isTouchDevice ? 'Business here (keyboard E)' : 'Press E';
          this.hud.toast(b.owned ? `${key} to upgrade ${b.name} — 500 coins` : `${key} to buy ${b.name} — ${b.price.toLocaleString()} coins`);
        }
      } else this._bizToastIn = 0;
    }
    if (this.prog.guide === 'event' && this.prompt && this.prompt.kind === 'event') this._guideStep('race');
    else if (this.prog.guide === 'race' && this.guideTimer > 14) this._guideStep('done');
    if (this.waypoint) {
      const d = Math.hypot(car.pos.x - this.waypoint.x, car.pos.z - this.waypoint.z);
      if (d < 35) { this.hud.toast(`Arrived: ${this.waypoint.kind === 'custom' ? 'waypoint' : this.waypoint.name}`); this.setWaypoint(null); }
    }
  }

  // ------------------------------------------------------------ Progress summary (for the map screen)
  summary() {
    const W = this.world, P = this.prog;
    const stars = (list, key) => list.reduce((a, z) => a + this._stars(P[key][z.id] || 0, z.stars), 0);
    return {
      level: levelForXp(P.xp), xp: P.xp, money: this.profile.money,
      events: Object.keys(P.events).length, eventsTotal: W.events.length,
      trapStars: stars(W.traps, 'traps'), trapTotal: W.traps.length * 3,
      driftStars: stars(W.drifts, 'drifts'), driftTotal: W.drifts.length * 3,
      zoneStars: stars(W.zones, 'zones'), zoneTotal: W.zones.length * 3,
      boards: P.boards.length, boardsTotal: W.boards.length,
      distance: P.stats.distance || 0,
      discovered: P.discovered.length, markers: W.markers.length,
    };
  }

  markerBest(m) {
    const P = this.prog;
    if (m.kind === 'trap') return P.traps[m.id] ? `${P.traps[m.id]} km/h · ${this._starStr(this._stars(P.traps[m.id], m.stars))}` : 'Not set';
    if (m.kind === 'drift') return P.drifts[m.id] ? `${P.drifts[m.id].toLocaleString()} pts · ${this._starStr(this._stars(P.drifts[m.id], m.stars))}` : 'Not set';
    if (m.kind === 'zone') return P.zones[m.id] ? `${P.zones[m.id]} km/h avg · ${this._starStr(this._stars(P.zones[m.id], m.stars))}` : 'Not set';
    if (m.kind === 'event') return P.events[m.id] ? `Best finish: P${P.events[m.id]}` : 'Not raced yet';
    if (m.kind === 'series') return this.seriesStatus(m.series).text;
    if (m.kind === 'garage') return { hq: 'Your cars: switch, paint, upgrade', dealer: 'Browse and buy cars', tuning: 'Upgrade your car' }[m.type];
    return '';
  }

  /** A championship's state for prompts and the map: { text, locked, next }. */
  seriesStatus(id) {
    const series = getSeries(id), st = seriesState(this.profile, id), lock = seriesLock(this.profile, series);
    if (lock) {
      const why = [lock.rank ? `finish ${series.requireRank === 1 ? '1st' : 'top ' + series.requireRank} in ${getSeries(series.requires).name}` : '', lock.level ? `reach level ${series.level}` : ''].filter(Boolean).join(' and ');
      return { locked: true, text: `Locked: ${why}` };
    }
    if (st.complete) {
      const r = st.finalRank, ord = (r % 100 >= 11 && r % 100 <= 13) ? 'th' : (['th', 'st', 'nd', 'rd'][r % 10] || 'th');
      return { text: r === 1 ? 'Champion' : `Finished ${r}${ord}` };
    }
    const next = series.events[st.event];
    return { next, nextName: getTrack(next.track).name, text: `Round ${st.event + 1} of ${series.events.length}` };
  }

  saveState() {
    if (this.carSystems) this.carSystems._persist();
    this.prog.pos = [+this.car.pos.x.toFixed(1), +this.car.pos.z.toFixed(1), +this.car.heading.toFixed(3)];
    this.onSave();
  }

  // ------------------------------------------------------------ GPS
  setWaypoint(marker) {
    this.waypoint = marker || null;
    this.routeTimer = 0;
    this._updateRoute();
  }

  _updateRoute() {
    const wp = this.waypoint;
    if (!wp || wp.idx === undefined) { this.route = null; this.routeIdx = null; return; }
    this.route = this.world.route(this.car.trackIdx, wp.idx);
    this.routeIdx = this.world.routeIndices(this.route, 2);
  }

  /**
   * The next instruction on the route: { text, dist (m), turn: left|right|ahead|back|arrive }.
   */
  routeGuide() {
    const r = this.route, W = this.world, car = this.car;
    if (!r || !r.legs.length) return null;
    const out = this._routeGuideOut || (this._routeGuideOut = { text: '', dist: 0, turn: 'ahead' });   // reused: sole caller consumes it immediately (W4-7)
    const legs = r.legs, l0 = legs[0], road0 = W.roads[l0.road];
    // driving the wrong way along the first leg?
    const s0 = W.samples[W.roadWrap(road0, road0.i0 + l0.from, true)];
    const fx = Math.sin(car.heading), fz = Math.cos(car.heading);
    const along = (s0.t.x * fx + s0.t.z * fz) * l0.dir;
    if (along < -0.3 && r.length > 60) { out.text = 'Turn around'; out.dist = 0; out.turn = 'back'; return out; }
    if (legs.length === 1) { out.text = r.length < 120 ? 'Arriving' : `Follow ${road0.name}`; out.dist = r.length; out.turn = r.length < 120 ? 'arrive' : 'ahead'; return out; }
    const l1 = legs[1], road1 = W.roads[l1.road];
    const hAt = (road, li, dir) => { const s = W.samples[W.roadWrap(road, road.i0 + li, true)]; return s.heading + (dir < 0 ? Math.PI : 0); };
    const h0 = hAt(road0, l0.from + l0.dir * Math.max(0, l0.len - 6), l0.dir);
    const h1 = hAt(road1, l1.from + l1.dir * Math.min(l1.len, 8), l1.dir);
    let d = h1 - h0;
    while (d > Math.PI) d -= Math.PI * 2;
    while (d < -Math.PI) d += Math.PI * 2;
    const turn = Math.abs(d) < 0.35 ? 'ahead' : d < 0 ? 'right' : 'left';
    out.text = turn === 'ahead' ? `Continue onto ${road1.name}` : `Turn ${turn} onto ${road1.name}`;
    out.dist = l0.len * W.spacing; out.turn = turn;
    return out;
  }

  render() {
    const r = this.renderer;
    r.setScissorTest(false);
    r.setViewport(0, 0, this.viewport.w, this.viewport.h);
    r.render(this.scene, this.camera);
  }

  dispose() {
    if (this._disposed) return; // idempotent / partial-init safe (A23)
    this._disposed = true;
    if (this._levelTimer) { clearTimeout(this._levelTimer); this._levelTimer = null; }
    if (this.audio) this.audio.stopEngines();
    if (this.hud) this.hud.dispose();
    if (this.carSystems) this.carSystems.dispose();
    if (this.systems) this.systems.dispose();
    if (this.fx) this.fx.dispose();
    if (this.input) this.input.setTouchVisible(false);
    if (this.envTex) disposeEnvironment(this.envTex);
    if (this.scene) disposeScene(this.scene);   // everything, lights' shadow maps and every texture slot included
    if (this.batcher) this.batcher.dispose();     // and the batches' own matrix textures
    // materials shared between chunks are only reachable through loaded chunks: free them
    // directly in case none of the chunks that use them is loaded now
    if (this.propKit) this.propKit.dispose();
    for (const m of [...(this.facadeMats || []), ...(this.warehouseMats || []), ...(this.shopMats || []), this.roofMat]) {
      if (m) { m.map?.dispose(); m.dispose(); }
    }
    // Shared-flagged road/board textures: disposeScene skips shared textures by
    // design and no material owns these, so free them here (W4-5).
    for (const t of this._ownedTexs || []) t.dispose();
    this._ownedTexs = [];
    if (this.renderer) releaseShadowTextures(this.renderer);
  }
}

// ------------------------------------------------------------------ Helpers
/**
 * Runs of consecutive local sample indices along a road where `keep(li)` holds, as
 * [from, to] pairs (inclusive, sharing their end samples so strips join up). A loop's
 * run may continue past N - 1 (indices are taken modulo N).
 */
/**
 * Merge [geometry, material] pieces into one mesh per material per square tile (by the
 * piece's centre). Pieces carry position, normal and uv; the source geometries are freed.
 */
function mergeByTile(pieces, tile) {
  const bins = new Map();
  for (const [geo, mat] of pieces) {
    geo.computeBoundingBox();
    const c = geo.boundingBox.getCenter(new THREE.Vector3());
    const key = mat.uuid + ':' + Math.floor(c.x / tile) + ',' + Math.floor(c.z / tile);
    if (!bins.has(key)) bins.set(key, { mat, list: [] });
    bins.get(key).list.push(geo);
  }
  const out = [];
  for (const { mat, list } of bins.values()) {
    let nv = 0, ni = 0;
    for (const g of list) { nv += g.attributes.position.count; ni += g.index.count; }
    const pos = new Float32Array(nv * 3), nor = new Float32Array(nv * 3), uv = new Float32Array(nv * 2), idx = new Uint32Array(ni);
    let vo = 0, io = 0;
    for (const g of list) {
      pos.set(g.attributes.position.array, vo * 3);
      nor.set(g.attributes.normal.array, vo * 3);
      uv.set(g.attributes.uv.array, vo * 2);
      const I = g.index.array;
      for (let i = 0; i < I.length; i++) idx[io++] = I[i] + vo;
      vo += g.attributes.position.count;
      g.dispose();
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    geo.setIndex(new THREE.BufferAttribute(idx, 1));
    geo.computeBoundingSphere();
    out.push(new THREE.Mesh(geo, mat));
  }
  return out;
}

function runs(road, keep) {
  const N = road.n, last = road.closed ? N : N - 1;
  const out = [];
  let start = -1;
  for (let li = 0; li <= last; li++) {
    const k = keep(li % N);
    if (k && start < 0) start = li;
    if ((!k || li === last) && start >= 0) {
      // a run ends on the first excluded sample so neighbouring strips share it and meet
      if (li > start) out.push([start, li]);
      start = -1;
    }
  }
  // a loop whose run wraps through index 0: join the last run onto the first
  if (road.closed && out.length > 1 && out[0][0] === 0 && out[out.length - 1][1] === last) {
    const tail = out.pop();
    out[0] = [tail[0], out[0][1] + N];
  }
  return out;
}

/** Free a group's GPU resources, keeping geometry, materials and textures marked shared. */
function disposeGroup(root, all = false) {
  root.traverse(o => {
    if (o.geometry && (all || !o.geometry.userData.shared)) o.geometry.dispose();
    if (o.material) {
      const ms = Array.isArray(o.material) ? o.material : [o.material];
      for (const m of ms) {
        if (!all && m.userData.shared) continue;
        for (const k of Object.keys(m)) if (m[k] && m[k].isTexture && (all || !m[k].userData.shared)) m[k].dispose();
        m.dispose();
      }
    }
  });
}

/** Ground colour at a point from the region blend, height (snow) and a little noise. */
const C = {
  grass: new THREE.Color(0x4f8f3c), grassAlt: new THREE.Color(0x3f7530), forest: new THREE.Color(0x2f6a2a), desert: new THREE.Color(0xd4ab6e), desertAlt: new THREE.Color(0xb8865a),
  rock: new THREE.Color(0x8d9196), snow: new THREE.Color(0xf0f4f8), city: new THREE.Color(0x707379), sand: new THREE.Color(0xe6d6a6), seabed: new THREE.Color(0x3b6f7a), coast: new THREE.Color(0x5f9a4a),
  crop: new THREE.Color(0x9a8a3a), cropAlt: new THREE.Color(0x7a8a3a), swamp: new THREE.Color(0x4a5a3a), swampAlt: new THREE.Color(0x5a6a44), quarry: new THREE.Color(0x8a8578), dune: new THREE.Color(0xe0c088),
};
const tmpC = new THREE.Color();
function groundColor(W, x, z, h, out) {
  const w = W.regionWeights(x, z);
  const n = fbm(x, z, 60, 2, 21) * 0.5 + 0.5;
  out.setRGB(0, 0, 0);
  const add = (c, k) => { if (k > 0.001) out.add(tmpC.copy(c).multiplyScalar(k)); };
  add(tmpC.copy(C.grass).lerp(C.grassAlt, n), w.grass);
  add(C.forest, w.forest);
  add(tmpC.copy(C.desert).lerp(C.desertAlt, n), w.desert);
  add(tmpC.copy(C.rock).lerp(C.snow, smoothstep(150, 200, h)), w.alpine);
  add(C.city, w.city);
  add(C.coast, w.coast);
  // farmland crop rows: alternating crop strips inside the FARMLAND rect,
  // distinct from plain grass (rows run E-W, ~24 m wide, alternating tone)
  if (x >= FARMLAND.x0 && x <= FARMLAND.x1 && z >= FARMLAND.z0 && z <= FARMLAND.z1) {
    const row = Math.floor((z - FARMLAND.z0) / 24) % 2 === 0 ? C.crop : C.cropAlt;
    out.lerp(row, 0.55);
  }
  // swamp: muddy reed tint inside the SWAMP disc
  {
    const d = Math.hypot(x - SWAMP.x, z - SWAMP.z);
    if (d < SWAMP.r) out.lerp(tmpC.copy(C.swamp).lerp(C.swampAlt, n), 1 - smoothstep(SWAMP.r * 0.8, SWAMP.r, d));
  }
  // dunes: sand colour inside the DUNES disc
  {
    const d = Math.hypot(x - DUNES.x, z - DUNES.z);
    if (d < DUNES.r) out.lerp(tmpC.copy(C.dune).lerp(C.desert, n * 0.5), 1 - smoothstep(DUNES.r * 0.85, DUNES.r, d));
  }
  // quarry: grey rock inside the QUARRY disc
  {
    const d = Math.hypot(x - QUARRY.x, z - QUARRY.z);
    if (d < QUARRY.r) out.lerp(C.quarry, 1 - smoothstep(QUARRY.r * 0.8, QUARRY.r, d));
  }
  // beaches all round the island (rocky under the mountains), sea bed beyond
  const cd = coastDist(x, z);
  const beach = 1 - smoothstep(25, 120, cd);
  if (beach > 0) out.lerp(tmpC.copy(C.sand).lerp(C.rock, w.alpine * 0.85), beach);
  if (cd < 0) out.lerp(C.seabed, smoothstep(0, -120, cd));
  out.multiplyScalar(0.92 + n * 0.16);
}

function makeWorldRoadTexture(kind, width, isAlive) {
  const c = document.createElement('canvas');
  c.width = 256; c.height = 256;
  const ctx = c.getContext('2d');
  const base = new THREE.Color(ROAD_COLORS[kind] || 0x3a3a40);
  const draw = () => {
    if (kind !== 'dirt' && kind !== 'pad' && roadTexturesReady && roadTextures.diff?.image) {
      // Photo asphalt base, same treatment as the race tracks (see track.js).
      ctx.drawImage(roadTextures.diff.image, 0, 0, 256, 256);
      ctx.globalCompositeOperation = 'multiply';
      const tint = base.clone().offsetHSL(0, 0, 0.35);
      ctx.fillStyle = `rgb(${tint.r * 255 | 0},${tint.g * 255 | 0},${tint.b * 255 | 0})`;
      ctx.fillRect(0, 0, 256, 256);
      ctx.globalCompositeOperation = 'source-over';
    } else {
      ctx.fillStyle = `rgb(${base.r * 255 | 0},${base.g * 255 | 0},${base.b * 255 | 0})`;
      ctx.fillRect(0, 0, 256, 256);
    }
    // PERF: grain without getImageData — the first readback in a session costs
    // seconds on software GL (3.4 s measured); speckle dots look the same and
    // the old noise was random per load anyway.
    speckleGrain(ctx, 256, 256, kind === 'dirt' ? 20 : 3);
    if (kind !== 'dirt' && kind !== 'pad') {
      // bold markings: solid edge lines; highways and main roads have four lanes (solid yellow
      // centre, dashed white dividers), streets and lanes two (dashed white centre)
      ctx.fillStyle = 'rgba(255,255,255,0.88)';
      ctx.fillRect(5, 0, 6, 256); ctx.fillRect(245, 0, 6, 256);
      if (kind === 'highway' || kind === 'road') {
        ctx.fillStyle = 'rgba(255,205,40,0.95)'; ctx.fillRect(125, 0, 6, 256);
        ctx.fillStyle = 'rgba(255,255,255,0.85)'; ctx.fillRect(65, 0, 5, 96); ctx.fillRect(186, 0, 5, 96);
      } else {
        ctx.fillStyle = 'rgba(255,255,255,0.85)'; ctx.fillRect(125, 0, 6, 96);
      }
    }
  };
  draw();
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapT = THREE.RepeatWrapping; tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.anisotropy = 8;
  tex.userData.shared = true;
  // Built before the asphalt photo landed: redraw the same canvas in place
  // when it does, so early-built roads do not stay flat all session (B21).
  if (kind !== 'dirt' && kind !== 'pad' && !roadTexturesReady) {
    onRoadTexturesReady((t) => { if (t.diff?.image && (!isAlive || isAlive())) { draw(); tex.needsUpdate = true; } });
  }
  return tex;
}

function textTexture(text, bg, fg, w = 1024, h = 128, font = 'italic 900 64px Arial') {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const ctx = c.getContext('2d');
  ctx.fillStyle = bg; ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = fg; ctx.fillRect(0, 0, w, 10); ctx.fillRect(0, h - 10, w, 10);
  ctx.font = font; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  const label = text.toUpperCase();
  const m = /(\d+)px/.exec(font);
  if (m) {
    let px = +m[1];
    while (px > 20 && ctx.measureText(label).width > w - 70) { px -= 4; ctx.font = font.replace(/\d+px/, px + 'px'); }
  }
  ctx.fillText(label, w / 2, h / 2 + 2);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** Two posts and a banner beam across the road. `camera` adds a speed-camera box. */
function makeGantry(span, text, bg, fg, height = 6.4, camera = false) {
  const g = new THREE.Group();
  const postMat = new THREE.MeshStandardMaterial({ color: 0x8a8f99, metalness: 0.5, roughness: 0.4 });
  const postGeo = new THREE.BoxGeometry(0.45, height, 0.45);
  for (const sd of [1, -1]) { const post = new THREE.Mesh(postGeo, postMat); post.position.set(sd * (span / 2), height / 2, 0); g.add(post); }
  const beam = new THREE.Mesh(new THREE.BoxGeometry(span + 1, 1.4, 0.8), new THREE.MeshStandardMaterial({ map: textTexture(text, bg, fg), roughness: 0.6 }));
  beam.position.set(0, height - 0.2, 0); g.add(beam);
  if (camera) {
    const cam = new THREE.Mesh(new THREE.BoxGeometry(0.8, 0.6, 1.2), new THREE.MeshStandardMaterial({ color: 0x222228, metalness: 0.6, roughness: 0.3 }));
    cam.position.set(0, height - 1.3, 0.3); g.add(cam);
    const lens = new THREE.Mesh(new THREE.SphereGeometry(0.2, 8, 8), new THREE.MeshStandardMaterial({ color: 0x8fd0ff, emissive: 0x8fd0ff, emissiveIntensity: 2 }));
    lens.position.set(0, height - 1.3, 0.95); g.add(lens);
  }
  return g;
}

/** Roadside sign with the event name. */
function makeSign(text, color, x, y, z, heading) {
  const g = new THREE.Group();
  const post = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.14, 3.2, 6), new THREE.MeshStandardMaterial({ color: 0x8a8f99 }));
  post.position.y = 1.6; g.add(post);
  const board = new THREE.Mesh(new THREE.BoxGeometry(4.4, 1.3, 0.16), new THREE.MeshStandardMaterial({ map: textTexture(text, '#15171d', color, 1024, 300, 'italic 900 150px Arial'), roughness: 0.6 }));
  board.position.y = 3.6; g.add(board);
  g.position.set(x, y, z); g.rotation.y = heading;
  return g;
}

/** Tall light beam marking a point of interest from afar. A solid saturated
 * core so the colour holds against bright sky and snow, a narrower additive
 * glow round it, and a glowing base ring at its foot so it reads as a
 * deliberate beacon, not a stray white pillar. Returns a Group; the glow
 * fades with distance in Horizon._cullProps while the core stays full. */
function makeBeam(color, x, y, z, h) {
  const g = new THREE.Group();
  const core = new THREE.Mesh(new THREE.CylinderGeometry(0.26, 0.3, h, 8, 1, true),
    new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.9, side: THREE.DoubleSide, fog: false }));
  core.position.y = h / 2; g.add(core);
  const glow = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 1.0, h, 10, 1, true),
    new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.3, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, fog: false }));
  glow.position.y = h / 2; g.add(glow);
  const ring = new THREE.Mesh(new THREE.RingGeometry(1.5, 2.4, 48),
    new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.85, side: THREE.DoubleSide, depthWrite: false }));
  ring.rotation.x = -Math.PI / 2; ring.position.y = 0.08; g.add(ring);
  const outer = new THREE.Mesh(new THREE.RingGeometry(2.9, 3.3, 48),
    new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.35, side: THREE.DoubleSide, depthWrite: false }));
  outer.rotation.x = -Math.PI / 2; outer.position.y = 0.06; g.add(outer);
  g.userData.beam = true;   // always drawn: see Horizon._cullProps
  g.userData.beamGlow = glow; g.userData.beamGlowBase = 0.3;
  g.position.set(x, y, z);
  return g;
}

function makeBoardTexture() {
  const c = document.createElement('canvas'); c.width = 512; c.height = 320;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#1f9a58'; ctx.fillRect(0, 0, 512, 320);
  ctx.fillStyle = '#3ddc84'; ctx.fillRect(16, 16, 480, 288);
  ctx.fillStyle = '#0b3d22'; ctx.font = 'italic 900 150px Arial'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText('XP', 256, 150);
  ctx.font = '700 44px Arial'; ctx.fillText('BONUS BOARD', 256, 262);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.userData.shared = true;
  return t;
}

/** Corrugated metal siding with a big loading door every so often. */
function makeWarehouseTexture(baseHex) {
  const c = document.createElement('canvas'); c.width = 64; c.height = 64;
  const ctx = c.getContext('2d');
  const b = new THREE.Color(baseHex);
  ctx.fillStyle = `rgb(${b.r * 255 | 0},${b.g * 255 | 0},${b.b * 255 | 0})`; ctx.fillRect(0, 0, 64, 64);
  for (let x = 0; x < 64; x += 4) { ctx.fillStyle = 'rgba(0,0,0,0.14)'; ctx.fillRect(x, 0, 1, 64); ctx.fillStyle = 'rgba(255,255,255,0.12)'; ctx.fillRect(x + 2, 0, 1, 64); }
  ctx.fillStyle = 'rgba(40,44,50,0.9)'; ctx.fillRect(18, 34, 28, 30);              // loading door
  ctx.fillStyle = 'rgba(255,255,255,0.15)'; for (let y = 36; y < 64; y += 4) ctx.fillRect(18, y, 28, 1);
  ctx.fillStyle = 'rgba(255,200,60,0.85)'; ctx.fillRect(0, 30, 64, 2);             // safety stripe
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  t.userData.shared = true;
  return t;
}

/** Brick with a lit shopfront and an awning on the ground floor. */
function makeShopTexture(baseHex) {
  const c = document.createElement('canvas'); c.width = 64; c.height = 64;
  const ctx = c.getContext('2d');
  const b = new THREE.Color(baseHex);
  ctx.fillStyle = `rgb(${b.r * 255 | 0},${b.g * 255 | 0},${b.b * 255 | 0})`; ctx.fillRect(0, 0, 64, 64);
  ctx.fillStyle = 'rgba(0,0,0,0.12)';
  for (let y = 0; y < 64; y += 4) { ctx.fillRect(0, y, 64, 1); for (let x = (y / 4) % 2 ? 0 : 4; x < 64; x += 8) ctx.fillRect(x, y, 1, 4); }
  ctx.fillStyle = 'rgba(255,236,190,0.9)'; ctx.fillRect(4, 40, 56, 22);             // shop window
  ctx.fillStyle = 'rgba(0,0,0,0.35)'; ctx.fillRect(30, 40, 3, 22);
  const awning = ['#d1453b', '#2f7fb5', '#3a9a5b'][Math.floor(Math.random() * 3)];
  ctx.fillStyle = awning; ctx.fillRect(0, 34, 64, 6);
  ctx.fillStyle = 'rgba(30,40,60,0.85)'; for (const x of [10, 38]) ctx.fillRect(x, 10, 14, 12);   // upstairs windows
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  t.userData.shared = true;
  return t;
}

function makeFacadeTexture(baseHex) {
  const c = document.createElement('canvas'); c.width = 64; c.height = 64;
  const ctx = c.getContext('2d');
  const b = new THREE.Color(baseHex);
  ctx.fillStyle = `rgb(${b.r * 255 | 0},${b.g * 255 | 0},${b.b * 255 | 0})`; ctx.fillRect(0, 0, 64, 64);
  for (let y = 4; y < 64; y += 16) for (let x = 4; x < 64; x += 16) {
    const lit = Math.random() < 0.18;
    ctx.fillStyle = lit ? 'rgba(255,240,200,0.9)' : 'rgba(30,40,60,0.85)';
    ctx.fillRect(x, y, 8, 9);
    ctx.fillStyle = 'rgba(255,255,255,0.25)'; ctx.fillRect(x, y, 8, 2);
  }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  t.userData.shared = true;
  return t;
}

export { REGIONS };
