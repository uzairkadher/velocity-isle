# Licence evidence — Velocity Isle

Saved 2026-12-08. Every third-party asset in the game, with its source URL,
its licence, and the saved evidence file. Review before commercial
publication. The in-game credits are in `CREDITS.md` at the repo root.

| Asset in the game | Source | Licence | Evidence file |
|---|---|---|---|
| Original Turbo Tour code (MIT) — the game's code base | https://github.com/sahilkoditkar/game-turbo-tour | MIT | `mit-turbo-tour.txt` (copy of the repo LICENSE) |
| Kenney Car Kit — 5 playable cars + SUV + van traffic models | https://kenney.nl/assets/car-kit · https://kenney-assets.itch.io/car-kit | CC0 1.0 | `kenney-cc0.txt` (page states "CC0 License"; full CC0 1.0 legal text in `mint-cc0.txt`) |
| Mint models — 7 playable cars + 12 scenery models | https://github.com/mintdotgg/free-3d-models · https://mint.gg/free-3d-models | CC0 1.0 | `mint-cc0.txt` (copy of the repo LICENSE file) |
| Polyfork models — 5 traffic vehicles, 5 road props, 2 nature models | https://polyfork.dev/assets · https://polyfork.dev/licensing | CC BY 4.0 (branch used; Polyfork offers CC BY 4.0 **or** Polyfork licence, your pick — GLB mesh files only) | `polyfork-licence.txt` (licensing page text) + `polyfork-models.txt` (per-model credits for all 12 models) |
| Poly Haven — asphalt + grass textures, sky HDRI (HDRI not used in-game; see below) | https://polyhaven.com/license | CC0 1.0 | `polyhaven-cc0.txt` (licence page text) |
| 3DAssets.dev — oak, entry barrier, fern, dune grass, beach umbrella | https://3dassets.dev/ · https://3dassets.dev/terms | CC0 1.0 | `3dassets-dev.txt` (per-model record: site title, pack, source page URL, downloaded file, size, triangles, in-game file and where used; site FAQ quoted for the CC0 statement; per-model URLs located by the third forensic audit report, "Velocity Isle — CrazyGames Publication Readiness Audit" (9 Dec 2026, audit ID VAI-CG-AUDIT-2026-12-09-01, file Velocity_Isle_CrazyGames_Audit_Report_2026-12-09_1.pdf), Appendix D "Asset licence references checked") |
| Google Fonts — Lexend, Instrument Sans | https://fonts.google.com | SIL Open Font License 1.1 | `google-fonts-ofl.txt` (OFL 1.1 text with copyright lines for both Lexend and Instrument Sans) |

Notes:
- Polyfork: this build uses the **CC BY 4.0 branch** (Polyfork offers CC BY
  4.0 or the Polyfork licence, your pick). The Polyfork-licence branch
  forbids redistributing "the files themselves", and this build serves each
  GLB as a directly downloadable file on static hosting, so the CC BY 4.0
  branch applies: all 12 models are credited per model (name + Polyfork +
  model page + CC BY 4.0) in `CREDITS.md` and `polyfork-models.txt`, and in
  each file's embedded `asset.copyright`. The `.mjs` source modules and HD
  editions are NOT used — they are Polyfork-licence-only with no
  redistribution.
- Poly Haven sky HDRI (`kloppenheim_06_puresky_1k.hdr`) was staged but NOT
  wired into the game — the sky is a custom shader dome. No HDRI ships.
- Grass textures were staged but NOT wired in — the terrain shader replaces
  diffuse colour with flat band colours, so a photo texture would be
  overwritten. Only the asphalt textures ship.
- Trademark review: all real circuit names (Silverstone, Monza, Spa, etc.)
  and real manufacturer/model references (Jaguar, Toyota, Ferrari, etc.)
  were removed from displayed names and descriptions in this pass; only
  internal, never-displayed track IDs remain (save compatibility). This is
  a risk review, not a confirmed infringement.
- No other third-party assets are in the game. All other art, code and
  sound is original to Velocity Isle / Punjabi Studio (CPM Punjabi).
