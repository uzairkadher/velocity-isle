// Tiny pure helpers shared by the menu and the race code. Kept in their own
// module so the menu graph does not have to pull in race.js (the whole race
// engine) just to format a time or escape a name. (Moved verbatim from race.js.)
export function fmtTime(t) {
  if (t === null || t === undefined || !isFinite(t) || t < 0) return '--:--.---';
  const m = Math.floor(t / 60), s = Math.floor(t % 60), ms = Math.floor((t * 1000) % 1000);
  return `${m}:${String(s).padStart(2, '0')}.${String(ms).padStart(3, '0')}`;
}

/** Escape user-controlled text before it is interpolated into HTML (SEC-001):
 *  player names, gamepad device names and waypoint names must render as plain
 *  text, never as markup. For HTML text and quoted-attribute contexts only:
 *  it does not make a value safe as a URL or in an unquoted attribute. */
export function escapeHtml(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;').replace(/`/g, '&#96;');
}

/** Speckle grain on a 2D canvas WITHOUT getImageData: the first getImageData
 *  readback in a session costs seconds on software GL (3.4 s measured), and
 *  the old per-pixel noise loop was random on every load anyway, so nothing
 *  visible is lost. Draws ~1 dot per 8 pixels, each a 1x1 black/white dot at a
 *  random low alpha; `amount` is the old peak brightness shift in /255
 *  (roads ~3, tracks ~2.5, dirt ~20). */
export function speckleGrain(ctx, w, h, amount) {
  if (!ctx || !isFinite(w) || !isFinite(h) || w <= 0 || h <= 0) return;
  const maxA = Math.min(0.6, Math.max(0, (isFinite(amount) ? amount : 0) / 255) * 4);
  if (!(maxA > 0)) return;   // amount <= 0 / NaN: every dot would be invisible, don't draw 250k of them
  const dots = Math.min(250000, Math.round((w * h) / 8));   // bounded cost on a huge canvas (G21)
  const styles = [];   // precomputed alpha steps instead of a string per dot
  for (const v of [0, 255]) for (let k = 0; k < 16; k++) styles.push(`rgba(${v},${v},${v},${(maxA * k / 15).toFixed(3)})`);
  for (let i = 0; i < dots; i++) {
    ctx.fillStyle = styles[(Math.random() * 32) | 0];
    ctx.fillRect((Math.random() * w) | 0, (Math.random() * h) | 0, 1, 1);
  }
}
