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

- **Kenney Car Kit — CC0 1.0 (public domain).** 5 playable cars (Gravel
  King, Raiden RZ, Centro GT, Vortex S9, Hornet SS) and 2 traffic vehicles
  (luxury SUV, van) in `assets/models/` and `assets/traffic/`.
  Source: https://kenney.nl (Kenney Car Kit)
- **Mint free 3D models — CC0 1.0 (public domain).** 7 playable cars
  (Retro 62 Roadster, Thunder V8, Group B Legend, Mamba GTS, Kaze R1,
  Fiamma V12, Velocity GP) in `assets/models/` and 12 scenery models
  (palm, redwood, jungle tree, bush, rock, boulder, lamp, cone, traffic
  light, fence, lighthouse, shop) in `assets/scenery/`.
  Source: https://github.com/mintdotgg/free-3d-models
- **Polyfork — Polyfork licence (GLB files only, no attribution required).**
  5 traffic vehicles (town car, yellow cab, police cruiser, city bus,
  delivery truck) in `assets/traffic/` and 7 scenery/road props
  (guardrail, crash barrier, checkered flag, billboard, street sign,
  pine tree, saguaro cactus) in `assets/scenery/`. The Polyfork licence
  allows use in commercial games and modification, with no attribution
  required, and forbids redistributing the files as standalone assets;
  shipping them inside the game is explicitly allowed. Only the GLB
  files are used (not the .mjs sources or HD editions).
  Source: https://polyfork.dev (https://github.com/lucas-martinic/polyfork-catalog)
  Licence: https://polyfork.dev/licensing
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

- **Google Fonts — SIL Open Font License 1.1.** Lexend (display), Instrument
  Sans (UI) and Red Hat Mono (telemetry), loaded from Google Fonts.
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
