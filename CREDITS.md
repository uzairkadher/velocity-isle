# Velocity Isle — Credits & Provenance

Every third-party asset in this game, in one place. No other third-party
assets are in the game. Full licence evidence (saved copies of the licence
texts and source pages) is included in this archive at
`docs/licence-evidence/` — the same record is also kept at
`~/workspace/turbo-tour/licence-evidence/` for review before commercial
publication.

## Code

- **Turbo Tour (original game code) — MIT.** Copyright (c) Sahil Koditkar.
  Velocity Isle is built on the Turbo Tour codebase (Three.js, plain ES
  modules, no build step) and reworked into its own game: new name, new
  cars, new scenery, new UI, new platform layer. The MIT licence notice is
  kept in `LICENSE` at the repo root, crediting Sahil Koditkar as the
  original author and Punjabi Studio (CPM Punjabi) for the Velocity Isle
  changes. Source: https://github.com/sahilkoditkar/game-turbo-tour
- **Three.js — MIT.** The 3D engine, vendored in `vendor/` (r170) with its
  GLTFLoader, BufferGeometryUtils and meshopt decoder.
  Source: https://threejs.org (https://github.com/mrdoob/three.js)

## 3D models

- **Police kit — original, Punjabi Studio.** Police helicopter, roadblock
  barrier and traffic cone in `assets/police/`, modelled for Velocity Isle.
- **Kenney Car Kit — CC0 1.0 (public domain).** 2 traffic vehicles
  (luxury SUV, van) in `assets/traffic/`. No playable car uses Kenney
  models any more.
  Source: https://kenney.nl (Kenney Car Kit)
- **Mint free 3D models — CC0 1.0 (public domain).** All 12 playable cars
  (Metro Van, Ridge Pickup, Gravel Hatch, Thunder Coupe, Patrol
  Interceptor, Sand Viper, Coast Roadster, Regal Limo, Titan Monster,
  Apex GT, Zenith Hyper, Velocity GP) in `assets/models/` and 12 scenery models
  (palm, redwood, jungle tree, bush, rock, boulder, lamp, cone, traffic
  light, fence, lighthouse, shop) in `assets/scenery/`.
  Source: https://github.com/mintdotgg/free-3d-models
- **Polyfork — CC BY 4.0.** 12 models, credited per model below. Polyfork
  offers every free low-poly model's mesh files under CC BY 4.0 OR under
  the Polyfork licence, whichever suits the user; Velocity Isle uses the
  CC BY 4.0 branch because this build serves the GLBs as directly
  downloadable files on static hosting, and the Polyfork-licence branch
  forbids redistributing "the files themselves". The models were optimised
  for the web build with glTF-Transform (meshopt compression, texture
  downscale where applied) and are otherwise unmodified. Only the GLB
  files are used (not the .mjs sources or HD editions, which are
  Polyfork-licence-only).
  Traffic (5) in `assets/traffic/`: Town Car
  (https://polyfork.dev/asset/town-car-56eeb6), Yellow Cab
  (https://polyfork.dev/asset/yellow-cab-8df4a0), Police Cruiser
  (https://polyfork.dev/asset/police-cruiser-a2d25e), City Bus
  (https://polyfork.dev/asset/city-bus-49fd97), Delivery Truck
  (https://polyfork.dev/asset/delivery-truck-a9537e).
  Scenery (7) in `assets/scenery/`: Guardrail
  (https://polyfork.dev/asset/guardrail-d3bd42), Crash Barrier Run
  (https://polyfork.dev/asset/crash-barrier-run-b47d1d), Checkered-flag
  (https://polyfork.dev/asset/checkered-flag-81784a), Roadside Billboard
  (https://polyfork.dev/asset/roadside-billboard-c3c053), Street Sign Post
  (https://polyfork.dev/asset/street-sign-post-c621b4), Pine Tree
  (https://polyfork.dev/asset/pine-tree-3ea075), Saguaro Cactus
  (https://polyfork.dev/asset/saguaro-cactus-6b27eb).
  Each model is credited as "<Name> by Polyfork (<model page>), CC BY 4.0";
  the full per-model list is in `docs/licence-evidence/polyfork-models.txt`.
  Source: https://polyfork.dev (https://github.com/lucas-martinic/polyfork-catalog)
  Licence: https://creativecommons.org/licenses/by/4.0/ (licensing page: https://polyfork.dev/licensing)
- **3DAssets.dev — CC0 1.0 (public domain).** 5 scenery models (oak tree,
  entry barrier, fern, dune grass, beach umbrella) in `assets/scenery/`.
  Source: https://3dassets.dev

## Textures & sky

- **Poly Haven — CC0 1.0 (public domain).** Asphalt texture set
  (downscaled to 512 px, 115 KB) in `assets/textures/`. The grass ground
  set was removed: it was unused (the terrain shader overwrites diffuse
  colours with flat band colours).
  Source: https://polyhaven.com

## Fonts

- **Google Fonts — SIL Open Font License 1.1.** Lexend (display) and
  Instrument Sans (UI), loaded from Google Fonts.
  Source: https://fonts.google.com

## Everything else

- All other art in the game (UI, logo, procedural cars' paint/liveries,
  track layouts, world, sounds) is original work made for Velocity Isle.
  The circuit layouts and car designs are original: no real-world circuit
  names and no real manufacturer or model names appear anywhere in the
  game. All vehicle and track names are fictional in-world names.
- Sounds are procedural Web Audio (no audio asset files).

## Copyright

Copyright (c) 2026 Punjabi Studio (CPM Punjabi). See `LICENSE`.
