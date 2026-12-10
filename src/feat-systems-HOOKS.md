# feat-systems HOOKS — wiring for `src/feat-systems.js`

The module is self-contained: `import { Systems, SYSTEMS_FOOTPRINTS } from './feat-systems.js'`.
It never imports horizon/car/traffic. The lead adds the hooks below; nothing
else in the shared files changes. All hooks are 2–5 lines unless noted.

## H1 — Construct (horizon.js, `Horizon` constructor, after `this.hud = new HorizonHUD(this);` ~line 95)

```js
import { Systems } from './feat-systems.js'; // top of horizon.js
this.systems = new Systems({ car: this.car, world: this.world, hud: this.hud, input: this.input, traffic: this.traffic, scene: this.scene, THREE, profile: this.profile, camera: this.camera });
```

What it calls: `new Systems(game)`. Returns: the systems object; keep it on `this.systems`.

## H2 — Per-frame update (horizon.js, `Horizon.update`, AFTER `this.traffic.update(dt);` ~line 763 and BEFORE `car.carHit = 0;` ~line 779)

```js
if (this.systems) this.systems.update(dt);
```

What it calls: `Systems.update(dt)` — fuel, damage, police, missions, weather,
NPCs, train, aircraft, buses, wildlife, roadworks, accidents, emergency,
businesses, road events (prices + congestion run on its internal 0.25 s cadence).
Order matters: `car.carHit` is the traffic-collision signal and horizon zeroes
it every frame, so systems must read it first.

## H3 — Reset / refuel (horizon.js, `Horizon.resetCar`, after `this.placeAt(idx);` ~line 732)

```js
if (this.systems) this.systems.onReset();
```

What it calls: `Systems.onReset()` — refuels an empty tank to 25%. Returns nothing.
(This is the existing R "back to road" reset; no new key.)

## H4 — Keys B / P / E (horizon.js, `Horizon.update`, next to the `KeyM` map check ~line 748)

```js
if (this.input.justPressed('KeyB') && this.systems) this.systems.handleKey('KeyB');
if (this.input.justPressed('KeyP') && this.systems) this.systems.handleKey('KeyP');
if (this.input.justPressed('KeyE') && !this.prompt && this.systems) this.systems.handleKey('KeyE');
```

What it calls: `handleKey(code)` — B cycles car/bus/truck at the Bus Terminal,
P toggles the spoiler, E talks to the nearest NPC. The `!this.prompt` guard is
required: horizon.js already uses E to accept event/garage prompts.
Returns: true if the key did something.

## H5 — HUD bars (horizonhud.js, `HorizonHUD.show()` HTML, inside `.bottom-right .hz-br` after the nitro bar)

```html
<div class="fuel-bar"><i style="width:100%"></i></div>
<div class="dmg-bar"><i style="width:0%"></i></div>
<div class="wanted-bar"></div>
```

And in `HorizonHUD.update(dt)` (~line 130), after the nitro lines:

```js
const sy = this.hz.systems;
if (sy) { const d = sy.getHudData();
  this.q.fuel.style.width = d.fuel + '%';
  this.q.dmg.style.width = d.damage + '%';
  this.q.wanted.textContent = d.wanted ? 'WANTED ' + '★'.repeat(d.wanted) : '';
}
```

What it calls: `getHudData()` — `{ fuel, damage, wanted, reputation, coins,
season, snowline, raining, flooded, rushHour, vehicleMode, spoiler, mission,
event, roadworks, notices }`. Add `fuel/dmg/wanted` to the `this.q` map in `show()`.
Reputation: show in the profile/pause screen via `sy.getReputation()` (no HUD slot yet).

## H6 — Mission list + accept (ui.js / map screen, wherever the map menu is built)

```js
const sys = window.app.horizon.systems;
const offers = sys.getMissions(); // [{ id, type, start, end, dist, reward, timeLimit }]
// render one row per offer; on tap:
sys.acceptMission(id);
```

What it calls: `getMissions()`, `acceptMission(id)` (returns false if a mission
is already active). Active-mission arrow: `sys.getMissionHud()` returns
`{ type, dist, bearing, timeLeft, reward }` or null; the existing waypoint
arrow can render it. The mission target beam is drawn by the module itself.

## H7 — Business purchase prompt (horizon.js, `_updateMarkers` or the prompt area)

```js
const b = this.systems && this.systems.nearestBusiness();
if (b && !b.owned) this.hud.toast(`Press E to buy ${b.name} — ${b.price} coins`); // wire E via H4 when near
```

What it calls: `nearestBusiness()` (within 25 m), `buyBusiness(id)` /
`upgradeBusiness(id)` — both return `{ ok, reason }`. `getBusinesses()` lists
all three with owned/upgraded/earnedToday. NOTE: E near a business should buy,
not talk to an NPC — check `nearestBusiness()` before `handleKey('KeyE')` in H4
when a business is near. (Lead's call; the module does not decide the priority.)

## H8 — Price ticker (garage UI, wherever car prices are rendered)

```js
const sys = window.app.horizon.systems; // or the garage's own Systems instance
const price = sys.getPrice(carId);       // drifted price, ±5% walk, updated every 60 s
const driftPct = sys.getPriceDrift(carId); // e.g. +2.3 (percent) for the ticker
```

What it calls: `getPrice(carId)`, `getPriceDrift(carId)`. The drift itself lives
in the module; the garage still charges `car.price` unless the lead wires the
drifted price into the purchase (that is a one-line change in career.js
`buyCar` — lead's decision, not done here).

## H9 — Season selector (settings/pause menu, one menu row)

```js
sys.setSeason('winter'); // 'spring' | 'summer' | 'autumn' | 'winter'
```

What it calls: `setSeason(name)` — returns false for an unknown name. Effect:
fog colour tints + `snowline` value changes (`getSeasonInfo()` returns
`{ season, snowline }`). Terrain/tree colours do NOT change (materials are
inside horizon.js's merged Batcher meshes — see the module header).

## H10 — Traffic hooks (NO code change needed — verified, not a hook)

- Highway: traffic already spawns from any world sample, including the
  `velocityhwy` road — no pool change needed.
- Lane offsets: `Traffic.laneFor` already offsets per lane/direction.
- Player avoidance: `Traffic.update` already slows/queues behind the player.
- Congestion: the module sets `traffic.count = base + 3` during rush hour
  (3 min every 15 min of driving); `Traffic.update` spawns up to `count`
  automatically. No traffic.js edit.

## H11 — Dispose (horizon.js, `Horizon.dispose` / scene teardown ~line 1118)

```js
if (this.systems) this.systems.dispose();
```

What it calls: `Systems.dispose()` — removes the module's group from the scene.

## Footprints the places/transport modules must match

`SYSTEMS_FOOTPRINTS` (exported from feat-systems.js): Highway Petrol
(1500,600), City Petrol (1750,1400), Workshop (2000,800), City Checkpoint
(1900,2100), Highway Checkpoint (800,300), Prison (2400,1500), Bus Terminal
(1750,2100), parked plane (2200,-400), helipads (1500,1200), (2100,1800),
(1200,700), construction sites (1600,1900), (2100,1600). If the places module
moves any of these, update the footprint in feat-systems.js (one place) — the
detection radii are all 25 m.
