# Velocity Isle — free 3D car racing game in your browser

**[▶ Play Velocity Isle](https://uzairkadher.github.io/velocity-isle/)** — free, no download, no sign-up.

Based on Turbo Tour by Sahil Koditkar, used under the MIT licence (see LICENSE). Copyright 2026 Punjabi Studio (CPM Punjabi).

Velocity Isle is a free browser racing game: a 3D car game that runs instantly in any modern browser
with WebGL. Drive an open-world island in free roam, race 16 circuits and four point-to-point
stages, drift with the handbrake, and play 2-player split screen on the same keyboard. It works on
desktop and on phones and tablets with touch controls. Built with [Three.js](https://threejs.org/)
and plain ES modules: no build step, no bundler, no server-side code. The repository *is* the
website, so it is hosted directly on GitHub Pages (or any static host).

**Highlights**

- Open-world free roam: a 6 km island with a city, villages, highways and gravel trails
- 16 original circuits with elevation and 4 point-to-point stages
- 12 cars, from a 1960s roadster, a 90s GT coupe and V8 muscle to supercars, a hypercar and an open-wheel car, with upgrades and paint. All twelve are real GLB models in `assets/models/` (CC0): five Kenney Car Kit (Gravel King, Raiden RZ, Centro GT, Vortex S9, Hornet SS, separate wheels that spin/steer) and seven Mint (the rest, single-mesh, wheels baked in so they do not spin). Paint is re-tinted at runtime (`applyGlbPaint` in `src/glbcars.js` re-colours the body in the shader), so the colour picker repaints the body only — tyres stay black, windows glass, lights and rims white.
- Split-screen 2-player racing on one keyboard or two gamepads
- Drifting, crash physics, dynamic AI, championships and a time trial ghost car
- Plays in the browser on PC and mobile; progress saves locally

## Features

- **Free Roam open world** (new): an island about 6 km across, streamed in chunks around you, with sea
  all the way round and an irregular coastline of beaches, headlands (Lighthouse Point, Sunset Cape,
  Frost Point…), a cove and a bay. Six regions: Meadowvale farmland, Pinewood Hills forest, Red Mesa Flats
  desert, the Frostpeak alpine pass, the Azure Shore and Velocity City, whose streets bend and run on uneven
  blocks (two stop short at T-junctions), with buildings turned to face their street and seven roads in
  and out. Twenty-eight roads from a four-lane highway ring and the Shoreline Highway round the coast down
  to gravel trails, all joined into one network: every road meets another at a real junction, where
  both surfaces match across the whole crossing and the markings and kerbs stop at its edge. Outside
  the city the roadsides are lived in: villages, farms with barns, silos and hay bales, forest cabins,
  desert shacks and a water tower, mountain lodges, beach huts and lifeguard towers, gas stations,
  billboards, utility poles, boulders, and green direction signs before every junction. Every circuit and stage
  is placed in the world as a drive-up event: roll onto its ring and press Enter to race it against
  Dynamic AI, with prize money and XP. Ten speed traps, six drift zones, four speed zones and forty bonus
  boards give star ratings and XP; levels pay out credits. The full-screen map (M) works like the ones
  in Forza Horizon or GTA: shaded terrain, city blocks, road and region names, drag to pan and scroll or
  pinch to zoom, filters per marker type, and a waypoint on any marker or any point on a road. The GPS
  plans the shortest route along the roads and draws it in orange on the map and on the radar, and the
  HUD gives turn-by-turn directions ("Turn right onto Meridian Road · 240 m"). The round radar is heading-up, with the compass built into its rim (N/E/S/W and a heading readout),
  shows terrain, road classes and traffic, and zooms out with speed. Fast travel goes to any place you
  have discovered. Your position and all progress
  save in the browser. Ambient traffic drives the network in its lane, slows for corners, queues behind
  you, turns at junctions and can be hit (or passed closely for a near-miss XP bonus).
- **One career, in the world**: Play drops you on the island, and that *is* the career. One wallet
  (shown on every screen and on the HUD, with a "+N cr" pop) collects everything: events, the four
  championships, speed traps, drift zones, bonus boards and level-ups. The championships (Rookie Cup →
  Pro Series → Grand Prix → Legends Endurance) are gold venues on the map: drive up and press Enter to
  see the rounds and standings and race the next round, then you're back on the island. The bigger
  ones need a level as well as a result in the series before (Pro Series: Rookie Cup and level 5;
  Grand Prix: level 8; Legends: level 12). Every money popup says where it went ("+1,200 cr → wallet"),
  and the HUD shows level, XP to the next level and the wallet.
- **Garages you drive to**, each one a 3D room with your car on a turntable (drag to turn it, scroll
  or pinch to zoom, ← → to change car): the **Velocity Motors** dealership on Grand Avenue is a glass
  showroom with all twelve cars, where you try them in any of twelve colours and buy; **Festival HQ**,
  next to the festival start, is your own garage (switch between the cars you own, paint each one,
  upgrade); **Red Mesa Tuning** and **Shoreline Tuning** upgrade the car you drive in. Drive onto a
  garage's pad and press Enter; you leave in whatever car you picked, with no trip back to a menu. All of them show on the map and radar, unlock fast travel once discovered (Festival HQ from
  the start), and the map's **Nearest garage** button (G) routes you to the closest one. Pause → Go to
  garage fast-travels to Festival HQ. New players get a short guided first drive.
  Quick Race, Split Screen and Time Trial are the **Arcade: all cars unlocked, no rewards**.

- Sixteen circuits with elevation: eight original themed tracks (club circuit, coast, harbour,
  desert, canyon, alpine, forest, neon night city) and eight grand circuits (meadow, pinewood,
  misty ridge, lakeside, summit ring, dune night, stateside, dune coast). The grand circuits
  carry hand-authored height profiles (steep climbs, hillside rings, plunging first sectors);
  originals get rolling terrain.
- Four point-to-point stages (6–10 km): a 390 m mountain hillclimb, a coastal highway run, a
  desert dune crossing and a narrow forest rally stage. Single run from start to finish, with
  elevation, varying width, a finish gantry and barriers at both ends.
- Twelve cars, each an original Velocity Isle design with its own dimensions and signature details: a
  1960s-style roadster (the starter), a 90s GT coupe, a late-60s style fastback, a modern V8 pony
  car, a gravel rally car, a 1980s Group B rally car, a V10 coupe, a V10 supercar, a mid-engine V6
  coupe, a V12 targa, a central-seat V12 hypercar and a ground-effect open-wheel car. The twelve
  roster cars are real GLB models (five Kenney with separate wheels that spin and steer; seven
  Mint, single-mesh with wheels baked in). The procedural bodies — smooth lofts with real
  wheel-arch openings, surface-hugging lights, glass and liveries, wheels with brake discs and
  calipers — are the fallback shown while a GLB is still loading or if one fails to load. Race
  cars among them carry per-car numbers and livery colours. Open `showroom.html` to inspect every car up close.
- Arcade driving model with a grip-limited bicycle steering model, off-road grip loss (the
  rally car barely cares), slope gravity and barrier collisions.
- **Crashes with real impulse physics** (`src/crash.js`): every car is a box with its own mass and
  yaw inertia. The contact point and normal come from the two footprints; the impulse
  `j = -(1+e)·vn / (1/mA + 1/mB + (r⊥A·n)²/IA + (r⊥B·n)²/IB)` plus Coulomb friction sets both cars'
  new speed, direction and spin. Restitution falls with impact speed (metal crumples), so a nudge
  bounces and a big hit mostly sticks; momentum is conserved and energy only ever lost. Hitting a
  corner spins a car (PIT manoeuvre), a heavy car shoves a light one further, and camera shake, sound
  and a "Crash · ΔV" readout scale with the change of speed. Traffic you hit slides free, spins, skids
  to a stop, can knock into other traffic, then pulls back into its lane.
- Proper drifting: tap the handbrake while turning and the rear steps out. Throttle holds the
  slide, steering into the corner deepens the angle, counter-steering or lifting off lets the
  tyres hook up again. A long handbrake pull spins the car round for a handbrake turn.
  Sliding tyres lay rubber on the road and throw up smoke (or dust off the track).
- **Split-screen multiplayer**: two players on one keyboard (WASD vs arrow keys) or two gamepads.
  The screen splits left/right on wide displays and top/bottom on tall ones. Computers and tablets
  only: phones don't offer it, since each half would be too small to drive by.
- Championships have points standings and prize money; Velocity Motors sells eleven cars (the Retro 62
  Roadster is your starter), with four upgrade lines and twelve paints, kept per car (a respray at
  Festival HQ costs 250 cr). Progress is saved in the browser (`localStorage`).
- Quick Race and Time Trial modes with adjustable laps, opponent count and AI difficulty
  (Easy, Medium, Hard, or **Dynamic**, where the AI measures its time gap to you continuously and
  paces itself around you: a couple of drivers just ahead, most just behind, on circuits and stages).
- Road width varies from track to track and along each lap, from tight 10 m street sections
  to 20 m+ desert straights.
  Time Trial replays your best lap as a translucent **ghost car** (stored per track and car).
- Touch controls appear automatically on phones and tablets, with four layouts: slide steering,
  a steering wheel, tilt (gyro), and two thumbs with an automatic gear lever.
- AI drivers with racing lines, braking for corners, overtaking/avoidance and un-stuck logic.
- Per-player HUD with position, lap timer, best lap, minimap and live standings.
- Procedural engine, skid, impact and countdown sounds (Web Audio, no asset files).

## Play locally

Any static file server works. For example:

```bash
python3 -m http.server 8000
# then open http://localhost:8000
```

Opening `index.html` directly from disk will not work because browsers block ES-module imports
from `file://` URLs.

## Deploy to GitHub Pages

Two options; both need nothing more than the repository contents.

**Option A — Deploy from branch (current setup).** In *Settings → Pages*, choose
**Deploy from a branch**, pick `main` and the `/ (root)` folder. Every push to `main` is
published automatically. The included `.nojekyll` file makes Pages serve the files as-is.

**Option B — GitHub Actions (repository only).** Create `.github/workflows/deploy.yml`
in a checkout of the repository with these contents (manual-only, so it does
not conflict with Option A; set **Source** to **GitHub Actions** and add a
`push` trigger if you prefer this route):

```yaml
name: Deploy to GitHub Pages

# GitHub Pages is currently configured to deploy from the `main` branch directly
# (Settings -> Pages -> "Deploy from a branch"), so this workflow is manual-only.
# Switch the Pages source to "GitHub Actions" and re-add a `push` trigger if you
# would rather deploy through Actions.
on:
  workflow_dispatch:

permissions:
  contents: read
  pages: write
  id-token: write

concurrency:
  group: pages
  cancel-in-progress: true

jobs:
  deploy:
    environment:
      name: github-pages
      url: ${{ steps.deployment.outputs.page_url }}
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/configure-pages@v5
        with:
          enablement: true
      - uses: actions/upload-pages-artifact@v3
        with:
          path: .
      - id: deployment
        uses: actions/deploy-pages@v4
```

The workflow file is not part of the shipped game archive (the archive excludes
`.github/`), so this option only applies to a checkout of the repo, not to a downloaded ZIP.

This game is live at https://uzairkadher.github.io/velocity-isle/ (in general, a fork is served at
`https://<user>.github.io/<repo>/`). All asset paths are relative,
so it works from a project sub-path as well as from a custom domain.

## Controls

| Action            | Player 1        | Player 2                | Gamepad            |
|-------------------|-----------------|-------------------------|--------------------|
| Accelerate        | `W`             | `↑`                     | RT / A             |
| Brake / reverse   | `S`             | `↓`                     | LT / X             |
| Steer             | `A` / `D`       | `←` / `→`               | Left stick         |
| Handbrake (drift) | `Shift` / `Space` | `Right Shift` / `Right Ctrl` | B / RB      |
| Reset to track    | `R`             | `.`                     | Y                  |
| Pause             | `Esc`           | `Esc`                   | Start              |
| Free Roam: map    | `M` / `Tab`     |                         | Back / Select      |
| Free Roam: start event | `Enter` / `E` |                       | A                  |

On touch devices, on-screen controls are shown for Player 1, laid out for two thumbs on a phone held
sideways. The first time you drive you pick one of four layouts (change it any time from the pause menu):

- **Slide:** put your left thumb anywhere on the left side and slide it to steer (analog). Right thumb:
  hold GAS, slide inward onto BRAKE or up onto DRIFT without lifting; GAS → DRIFT keeps the throttle on.
- **Steering wheel:** turn an on-screen wheel with your left thumb; it springs back when you let go.
  Same pedals as Slide.
- **Tilt (gyro):** turn the phone like a steering wheel. Left thumb brakes, right thumb on GAS / DRIFT.
- **Two thumbs:** hold the left side to turn left, the right side to turn right. Push the gear lever up
  to **D** once and the car drives itself; you only steer. **BRAKE** drops the lever back to **N**, and
  held at a stop it reverses; **R** backs up. A small DRIFT button is the handbrake.

Reset and pause are small buttons at the top, out of the thumbs' way. Options: steering sensitivity,
automatic accelerator, control size, left-handed sides, vibration and full screen. **Move controls**
lets you drag the steering and pedals (or, in Two thumbs, the gear lever and brake) anywhere on the
screen; dragging one across the middle swaps the sides.

Portrait and landscape both play: turning the phone upright keeps driving, with a wider
camera view and the touch controls stacked at the bottom (steering bottom-left, pedals
bottom-right). The game goes full screen when you start driving (Android and most tablets;
there is also a ⛶ button). iPhone browsers can't do that from a web page: add Velocity Isle to
the home screen to play it full screen.

Each player picks their controls (WASD, arrows, gamepad 1, gamepad 2, or touch) on the race
setup screen; the choice is remembered. Career uses the Player 1 choice, changeable on the
career screen or in *Settings*.

## Project layout

```
index.html            entry page, import map, HUD/menu containers
style.css             menus and HUD styling
vendor/three.module.js vendored Three.js (r170) so no CDN is needed
vendor/addons/         vendored GLTFLoader (r170) + BufferGeometryUtils, for the GLB cars
assets/models/         twelve GLB cars (CC0): five Kenney (hatchback, sedan-sports, race-future, race, sedan) + seven Mint (vintage, muscle, rally-car, supercar, sports, red-sports, formula-mint)
src/glbcars.js         loads the twelve roster GLBs and the seven traffic GLBs, scales them to their real cars and builds the body/wheel hierarchy
src/main.js           app state machine, render loop, race lifecycle
src/race.js           race manager: physics loop, collisions, laps, ranking, split-screen rendering
src/car.js            car physics
src/carmodels.js      the twelve procedural car models (proportions, lights, aero, liveries) — the fallback bodies when a GLB has not loaded
src/carkit.js         procedural body toolkit: lofted shells, arch cut-outs, surface panels, wheels
showroom.html         turntable viewer for every car (drag to orbit, pick colours)
src/garage3d.js       the 3D garage rooms (dealer showroom, Festival HQ, tuning shop) behind the garage menus
404.html              branded not-found page (GitHub Pages serves it for missing paths)
robots.txt, sitemap.xml  crawler hints (see Publishing checklist)
assets/               favicons, app icons and og-image.png (1200x630 social preview)
src/ai.js             AI driver behaviour
src/track.js          spline sampling, road/curb/barrier geometry, track queries
src/tracks.js         track definitions (control points, incl. real-circuit-inspired layouts) and themes
src/scenery.js        ground, trees, buildings, mountains, grandstand, sponsor boards
src/hud.js            per-player HUD and minimap
src/ui.js             all menu screens (main, setup, career, garage, settings, results, pause)
src/career.js         save/load, championships, prize money, garage logic
src/data.js           cars, upgrades, series, AI roster, points table
src/input.js          keyboard schemes and gamepad polling
src/audio.js          procedural Web Audio sound effects
```

## Adding a track

Add an entry to `src/tracks.js` with an `id`, `name`, `theme` (one of `grass`, `coastal`,
`desert`, `forest`, `alpine`, `city`), `kind` (`original` for circuits, `stage` for point-to-point stages), a road `width` and a list
of 2D control `points`. The points are joined by a closed Catmull-Rom spline; keep neighbouring
points roughly 80–150 m apart and avoid crossings. The car starts at the first point heading
toward the second. Optionally add `elevation: [[t, height], ...]` keypoints (t is the lap
fraction from the start line) or an `elevationAmp` for a seeded rolling profile.

## Publishing checklist (for the repo owner)

Search engines and social sites only know about the game once it is linked and submitted. In order:

1. **Rename the repository** on GitHub to `velocity-isle` (*Settings → General → Repository name*)
   before sharing links or submitting anything, so the live URL is https://uzairkadher.github.io/velocity-isle/.
2. **Repository "About" box** (gear icon on the repo home page): description
   "Free 3D car racing game in your browser: open world, 16 circuits, split screen, drifting. No download.",
   website `https://uzairkadher.github.io/velocity-isle/`, and topics: `racing-game`, `browser-game`, `html5-game`, `webgl`, `threejs`,
   `javascript`, `open-world`, `split-screen`, `drift`, `car-game`, `free-game`, `github-pages`.
3. **Social preview**: *Settings → General → Social preview* → upload `assets/og-image.png` so links to
   the repository show the same card as links to the game.
4. **Google Search Console**: add a **URL-prefix** property for `https://uzairkadher.github.io/velocity-isle/` (a Domain property needs DNS,
   which github.io does not allow). Verify with either
   - the **HTML file** method: put the `googleXXXX.html` file Google gives you in the repository root, or
   - the **HTML tag** method: paste the `<meta name="google-site-verification" content="...">` tag into
     `index.html`, replacing the commented-out placeholder near the top of `<head>` (just below the
     `robots` meta tag). Keep it there permanently.

   Then *Indexing → Sitemaps* → submit `sitemap.xml`, and *URL Inspection* → enter the home page →
   **Request indexing**. Use *Live test → View tested page* to check Google sees the About text.
5. **Bing Webmaster Tools**: *Add site → Import from Google Search Console*; the site and sitemap are
   verified and imported automatically (this also feeds DuckDuckGo and others that use Bing).
6. **The old URL will 404**: GitHub redirects the repository and git URLs after a rename, but **not**
   the Pages site, so `https://uzairkadher.github.io/game-race/` stops working. To keep old links
   alive, create a repository named `uzairkadher.github.io` (your user site) containing
   `game-race/index.html`:

   ```html
   <!DOCTYPE html>
   <meta charset="utf-8">
   <title>Velocity Isle has moved</title>
   <link rel="canonical" href="https://uzairkadher.github.io/velocity-isle/">
   <meta http-equiv="refresh" content="0; url=https://uzairkadher.github.io/velocity-isle/">
   <p>Velocity Isle has moved to <a href="https://uzairkadher.github.io/velocity-isle/">https://uzairkadher.github.io/velocity-isle/</a>.</p>
   ```

   That user-site repository is also the only place a robots.txt that crawlers actually read can live
   (`https://uzairkadher.github.io/robots.txt`); the `robots.txt` in this repository only takes effect
   on a custom domain. Add `Sitemap: https://uzairkadher.github.io/velocity-isle/sitemap.xml` to it if you create one.
7. **Favicon in Google results**: Google shows one favicon per host, taken from the host's home page
   (`https://uzairkadher.github.io/`), not from this project's sub-path. Only a custom domain (or an
   icon on the user-site home page) changes the icon shown next to search results; browser tabs,
   bookmarks and home-screen icons already use this project's icons.
8. **Custom domain (optional)**: a domain such as `velocityisle.example` fixes the favicon, robots.txt and
   rename-redirect problems at once. Add it under *Settings → Pages → Custom domain*, then update the
   canonical, Open Graph, JSON-LD and sitemap URLs (search the repo for `uzairkadher.github.io`).

Check link previews with the [Facebook Sharing Debugger](https://developers.facebook.com/tools/debug/)
and [LinkedIn Post Inspector](https://www.linkedin.com/post-inspector/), and the structured data with
Google's [Rich Results Test](https://search.google.com/test/rich-results).

## Where to share it

- **itch.io** — upload a ZIP of the repo (index.html at the root) as an HTML game and link back to the live site: https://itch.io/game/new
- **CrazyGames** — free developer portal, a Basic Launch needs no SDK: https://developer.crazygames.com
- **Newgrounds** — HTML5 game upload as a ZIP: https://www.newgrounds.com/projects/games/new
- **Game Jolt** — add a game, then an HTML build: https://gamejolt.com/dashboard
- **GameDistribution** — distribution to many portals, revenue share via their SDK: https://gamedistribution.com/developers
- **r/WebGames** — link straight to the playable page, title starts with the game name, no reposts within 3 months: https://www.reddit.com/r/WebGames/
- **Show HN** — the original Turbo Tour by Sahil Koditkar: https://news.ycombinator.com/showhn.html
- **three.js forum, Showcase category**: https://discourse.threejs.org/c/showcase/8
- **r/threejs**: https://www.reddit.com/r/threejs/

## License

Game code: MIT. Three.js is © its authors, MIT licensed (see `vendor/THREE_LICENSE`).
