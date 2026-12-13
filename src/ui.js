import { CARS, SERIES, UPGRADES, PLAYER_COLORS, PAINT_NAMES, PAINT_COST, MILESTONES, getCar, getSeries, upgradeCost, effectiveStats, levelForXp } from './data.js';
import { listControls, getControl, connectedPads, gamepadDiagnostics, TOUCH_DEFAULTS, requestTiltPermission } from './input.js';
import { seriesState, seriesLock, standings, canBuyUpgrade, explicitPaintOf, setPaint, checkMilestones, recordRaceResult, ensureRecords, milestoneMetrics } from './career.js';
import { platform } from './platform/index.js';
import { fmtTime, escapeHtml } from './util.js';

// PERF: tracks.js and worldmap.js are loaded lazily (see _tracks()/horizonMap):
// the menu graph stays small and the race/world code streams in after the menu
// is up. Both are prefetched once the menu shows (main.js), so by the time the
// player opens race setup or the map the import is already cached.
let _tracksMod = null;
const _tracks = () => _tracksMod || (_tracksMod = import('./tracks.js').catch((e) => { _tracksMod = null; throw e; }));

const hex = (c) => '#' + (Number.isFinite(c) ? c : 0x888888).toString(16).padStart(6, '0');
const money = (n) => `${Math.round(Number.isFinite(n) ? n : 0).toLocaleString()} coins`;
const ORD = (n) => { const v = n % 100; return n + (v >= 11 && v <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] || 'th'); };

// Browser-tab titles. The main menu keeps the full SEO title from index.html; other screens get
// "<label> – Velocity Isle" via UI.show(html, { title }) and, while driving, from the race mode (UI.hide).
const SEO_TITLE = document.title;
const RACE_TITLES = { quick: 'Quick Race', split: 'Split Screen', timetrial: 'Time Trial', career: 'Championship', horizon: 'Free Roam Event' };
const MODE_TITLES = { quick: 'Quick Race', split: 'Split Screen', timetrial: 'Time Trial' };

export class UI {
  constructor(app) {
    this.app = app;
    this.el = document.getElementById('screen');
    this.rerender = null; // re-render function for screens that show a controls chooser
    window.addEventListener('controls-changed', (e) => {
      const pads = e.detail || [];
      if (this._padCount !== undefined && pads.length !== this._padCount) {
        this.toast(pads.length > this._padCount ? `Gamepad connected: ${pads[pads.length - 1].name}` : 'Gamepad disconnected');
      }
      this._padCount = pads.length;
      if (this.rerender && !this.el.classList.contains('empty')) this.rerender();
    });
    // Chips/swatches are plain divs (button-fit layout); make them keyboard
    // operable centrally: show() gives them tabindex/role/aria-pressed, and
    // Enter/Space here activates the focused one through its click handler.
    this.el.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const el = e.target.closest?.('.chip, .swatch');
      if (!el || el.classList.contains('disabled')) return;
      e.preventDefault();
      if (e.repeat) return;
      const sig = this._kbFocusSig = UI._chipSig(el);   // show() restores focus after a re-render
      el.click();
      // No synchronous re-render consumed the signature (no-op handler, or the
      // async tilt-permission path, which re-arms it itself on grant): clear it
      // so a later, unrelated screen cannot have its focus stolen by a chip
      // that happens to share the signature.
      if (this._kbFocusSig === sig) this._kbFocusSig = null;
    });
    this.initAbout();
  }

  static _chipSig(el) {
    return [el.classList.contains('swatch') ? 'swatch' : 'chip',
      ...Object.entries(el.dataset).sort().map(([k, v]) => `${k}=${v}`),
      el.title || '', el.textContent.trim()].join('|');
  }

  /** Set the browser-tab title: '' restores the SEO title (main menu). */
  setTitle(label) {
    this._title = label;
    document.title = label ? `${label} – Velocity Isle` : SEO_TITLE;
  }

  /** Title while a race or the open world is running (no menu on screen). */
  _liveTitle() {
    const app = this.app;
    if (app.race) return RACE_TITLES[app.raceCtx && app.raceCtx.mode] || 'Race';
    if (app.horizon) return 'Free Roam';
    return this._title;
  }

  // ------------------------------------------------------------ About
  /**
   * The static <section id="about"> in index.html (crawlable, readable without JavaScript) is hidden
   * by main.js on start-up and shown as an overlay from the main menu's "About Velocity Isle" button.
   */
  initAbout() {
    const about = this.aboutEl = document.getElementById('about');
    if (!about) return;
    about.classList.add('hidden');
    const panel = about.querySelector('.about-panel');
    // PROMO-001: on CrazyGames, remove every path to the external playable
    // build. The GitHub link in the About text goes, with its lead-in and the
    // separator left dangling behind it. Terms of Service and Privacy Policy
    // links stay: they open the in-game legal pages.
    if (this.app.isCrazyGames) {
      // No link may navigate the portal iframe away: unwrap every About link
      // except the in-game legal pages, keeping the credit text itself.
      about.querySelectorAll('a:not([data-legal])').forEach((a) => a.replaceWith(document.createTextNode(a.textContent)));
      const links = about.querySelector('.about-links');
      if (links) {
        const gh = links.querySelector('a[href*="github.com"]');
        if (gh) {
          const kids = [...links.childNodes];
          const gi = kids.indexOf(gh);
          gh.remove();
          if (kids[gi - 1]?.nodeType === 3) kids[gi - 1].remove(); // "Velocity Isle is open source: "
          if (kids[gi + 1]?.nodeType === 3 && /^\s*·\s*$/.test(kids[gi + 1].textContent)) kids[gi + 1].remove();
        }
      }
    }
    // One way back, at the top: the bottom "Back to the menu" button did the
    // same thing and only pushed the panel taller on phones. The bar is sticky,
    // so Back stays reachable while the (long) article scrolls.
    const bar = document.createElement('div');
    bar.className = 'about-backbar';
    const back = document.createElement('button');
    back.type = 'button'; back.className = 'small ghost about-back'; back.textContent = '← Back';
    bar.append(back);
    panel.prepend(bar);
    back.addEventListener('click', () => { this.app.audio.click(); this.closeAbout(); });
    about.addEventListener('click', (e) => { if (e.target === about) this.closeAbout(); });
    // Terms of Service and Privacy Policy links in the About text open the
    // in-game legal pages (the About overlay closes first).
    about.querySelectorAll('[data-legal]').forEach((a) => a.addEventListener('click', (e) => {
      e.preventDefault();
      const kind = a.dataset.legal;
      this.closeAbout();
      this.legal(kind, true);
    }));
    window.addEventListener('keydown', (e) => { if (e.key === 'Escape' && this.aboutOpen) { e.preventDefault(); this.closeAbout(); } });
  }

  openAbout() {
    if (!this.aboutEl) return;
    this.aboutOpen = true;
    this.aboutEl.classList.remove('hidden');
    this.aboutEl.scrollTop = 0;
    document.title = 'About – Velocity Isle';
    const back = this.aboutEl.querySelector('.about-back');
    if (back) back.focus({ preventScroll: true });
  }

  closeAbout() {
    if (!this.aboutEl || !this.aboutOpen) return;
    this.aboutOpen = false;
    this.aboutEl.classList.add('hidden');
    this.setTitle(this._title);
  }

  /** Remove listeners the last screen added outside its own DOM (e.g. the garage's arrow keys). */
  _cleanupScreen() { clearInterval(this._padDiagTimer); if (this._screenCleanup) { const f = this._screenCleanup; this._screenCleanup = null; f(); } }

  hide() {
    try { this.app.audio?.stopMenuMusic(); } catch { /* audio not ready */ }
    this._screenGen = (this._screenGen || 0) + 1;
    if (this.worldMap) { this.worldMap.dispose(); this.worldMap = null; }
    this._cleanupScreen();
    this.el.innerHTML = ''; this.el.className = 'screen empty'; this.rerender = null; this.mapOpen = false;
    this.hideAdVeil();
    this.closeAbout();
    // the caller usually starts or resumes a race / the world right after hiding the menu
    queueMicrotask(() => { if (this.el.classList.contains('empty')) this.setTitle(this._liveTitle()); });
  }

  show(html, { transparent = false, title, cls = '' } = {}) {
    // Menu pad trial: only once audio exists (a gesture created it), and
    // never over the transparent map screen.
    try { if (!transparent && this.app.audio?.ctx) this.app.audio.startMenuMusic(); } catch { /* audio not ready */ }
    this._screenGen = (this._screenGen || 0) + 1;
    this.rerender = null;   // screens that want re-render set it after showing
    if (this.worldMap) { this.worldMap.dispose(); this.worldMap = null; }
    this._cleanupScreen();
    if (title !== undefined) this.setTitle(title);
    this.el.className = 'screen' + (transparent ? ' transparent' : '') + (cls ? ' ' + cls : '');
    this.el.innerHTML = html;
    this.el.querySelectorAll('button').forEach(b => b.addEventListener('click', () => this.app.audio.click()));
    // Keyboard/screen-reader operation for chip/swatch divs (see constructor).
    // No layout change: attributes only; the :focus-visible style already exists.
    this.el.querySelectorAll('.chip, .swatch').forEach(el => {
      if (el.classList.contains('disabled')) { el.setAttribute('aria-disabled', 'true'); return; }
      el.tabIndex = 0;
      el.setAttribute('role', 'button');
      el.setAttribute('aria-pressed', el.classList.contains('active') ? 'true' : 'false');
      if (!el.textContent.trim()) el.setAttribute('aria-label', el.title || 'Colour');
    });
    if (this._kbFocusSig) {
      const sig = this._kbFocusSig; this._kbFocusSig = null;
      const el = [...this.el.querySelectorAll('.chip, .swatch')].find(c => UI._chipSig(c) === sig);
      if (el) el.focus({ preventScroll: true });
    }
  }

  on(selector, event, fn) {
    this.el.querySelectorAll(selector).forEach(el => el.addEventListener(event, (e) => fn(e, el)));
  }

  toast(msg, ms = 2200) {
    while (document.querySelectorAll('.toast').length >= 4) document.querySelector('.toast').remove();
    const t = document.createElement('div');
    t.className = 'toast'; t.textContent = msg;
    document.body.appendChild(t);
    setTimeout(() => t.remove(), ms);
  }

  /** Block the whole screen while an ad request is pending: the player must
   * not click through the results screen while the platform decides the ad.
   * Always paired with hideAdVeil() when the request settles, fails or times
   * out — a veil must never stay up forever. */
  showAdVeil() {
    if (document.querySelector('.ad-veil')) return;
    const v = document.createElement('div');
    v.className = 'ad-veil';
    v.innerHTML = '<div class="ad-veil-card"><div class="ad-veil-spin"></div><div class="ad-veil-title">Advertisement</div><div class="ad-veil-sub">Loading…</div></div>';
    document.body.appendChild(v);
  }

  hideAdVeil() {
    document.querySelectorAll('.ad-veil').forEach((v) => v.remove());
  }

  /** Skeleton placeholder screen: grey blocks while a screen loads (garage,
   * race setup, free-roam build). Replaced by the real screen moments later. */
  skeletonScreen(title) {
    this.rerender = null;
    this.show(`
      <div class="panel narrow">
        <div class="skel title" role="status" aria-label="Loading"></div>
        <div style="display:flex;flex-direction:column;gap:10px;margin-top:18px">
          <div class="skel row"><span class="skel"></span><span class="skel"></span></div>
          <div class="skel line"></div>
          <div class="skel line short"></div>
          <div class="skel card"></div>
          <div class="skel btn"></div>
        </div>
      </div>`, { title, transparent: true });
  }

  // ------------------------------------------------------------ Terms of Service / Privacy Policy
  /** Plain-language legal pages, reachable from the main menu and About. */
  legal(kind, fromAbout = false) {
    const tos = kind === 'tos';
    // No explicit click sound here: show() already adds one to every button
    // on this screen (the About overlay's own Back bar is outside show()).
    const back = () => { if (fromAbout) this.openAbout(); else this.mainMenu(); };
    // PROMO-001: on CrazyGames, no contact line may point at the external
    // playable build (the GitHub repo README links to it).
    const contactLine = this.app.isCrazyGames ? 'contact us through the CrazyGames game page.' : 'see the project page at github.com/uzairkadher/velocity-isle.';
    this.rerender = null;
    this.show(`
      <div class="panel narrow legal">
        <div class="row between"><h2>${tos ? 'Terms of Service' : 'Privacy Policy'}</h2><button class="small ghost" data-back>← Back</button></div>
        ${tos ? `
        <h3>The game</h3>
        <p>Velocity Isle is a free single-player browser racing game. No account is needed to play. Two-player split screen is local only, on one screen, with no online play.</p>
        <h3>Free to play</h3>
        <p>The full game is free. Virtual coins have no real-world value: they cannot be bought, sold, exchanged or cashed out. There are no real-money purchases in the game. On CrazyGames, short platform advertisements may play between races. Those ads are served by the platform, not by the game.</p>
        <h3>Your progress</h3>
        <p>Progress is saved in your browser, or, on CrazyGames, through the platform Data module (in your CrazyGames account when you are logged in, otherwise on your device). Time-trial ghost recordings stay on your device only.</p>
        <h3>Ownership and licences</h3>
        <p>The game code is based on Turbo Tour by Sahil Koditkar, released under the MIT licence, and is used here with that licence notice kept. The changes that make Velocity Isle are by Punjabi Studio (CPM Punjabi). The 3D models are third-party assets under their own licences: Mint (CC0, all twelve playable cars), Kenney (CC0, two traffic vehicles), Polyfork (CC BY 4.0), Poly Haven (CC0) and 3DAssets.dev (CC0). The Lexend and Instrument Sans fonts are under the SIL Open Font License. Full credits are in CREDITS.md and the licence evidence shipped with the game.</p>
        <h3>Acceptable use</h3>
        <p>Play fairly. Do not try to break, copy or resell the game, and do not use it to harm others.</p>
        <h3>No warranty</h3>
        <p>The game is provided as is, without warranty of any kind. We may update or change it at any time.</p>
        <h3>Platform terms</h3>
        <p>When you play on CrazyGames, the CrazyGames terms of service and privacy policy also apply.</p>
        <h3>Contact</h3>
        <p>Questions about the game: ${contactLine}</p>` : `
        <h3>What the game collects</h3>
        <p>Nothing personal. Velocity Isle collects no personal information, has no analytics, no tracking and no account system of its own. There is no chat and no user content.</p>
        <h3>Where progress is stored</h3>
        <p>Your career, cars, settings and best laps are stored on your device in your browser local storage. When you play on CrazyGames and are logged in, they are also stored in the CrazyGames Data module tied to your CrazyGames account, so your progress can sync across your devices, which means your gameplay progress is sent to CrazyGames and stored there. Guests on CrazyGames keep progress on the device only. Time-trial ghost recordings are stored on your device only and are never sent to the cloud.</p>
        <h3>Third-party services</h3>
        <p>The game loads the Lexend and Instrument Sans fonts from Google Fonts, which means your browser contacts Google servers to fetch them. On CrazyGames, the CrazyGames SDK loads from the platform, and the platform may collect data under its own privacy policy. Apart from the progress sync described above, the game sends no personal information to any server.</p>
        <h3>What is shared</h3>
        <p>The game sells no data. When you are logged in on CrazyGames, the only thing it shares is your gameplay progress with CrazyGames, as described above, so your progress can sync. Guests share nothing. No personal information is shared with anyone.</p>
        <h3>Children</h3>
        <p>The game is a racing game with no chat, no user content and no personal data collection.</p>
        <h3>Changes</h3>
        <p>If the game ever starts collecting personal data, this policy will be updated here first.</p>
        <h3>Contact</h3>
        <p>Questions about privacy: ${contactLine}</p>`}
        <div class="row end" style="margin-top:18px"><button class="primary" data-back>Back</button></div>
      </div>`, { title: tos ? 'Terms of Service' : 'Privacy Policy' });
    this.on('[data-back]', 'click', back);
  }

  // ------------------------------------------------------------ Main menu
  mainMenu() {
    this.app._invalidateRaceStart?.();   // reaching the menu cancels a race start still waiting
    this.rerender = null;
    // Split screen needs a screen two players can share: not offered on a phone (each half would be
    // a ~375 px strip with the HUD over the car). Tablets and computers keep it.
    const phone = this.app.input.isTouchDevice && Math.min(screen.width, screen.height) < 500;
    this.show(`
      <div class="panel narrow mainmenu"><div class="mm">
        <div class="mm-head">
        <div class="logo">VELOCITY <span>ISLE</span></div>
        <div class="tagline">3D arcade racing · open world${phone ? '' : ' · split screen'}</div>
        ${this._walletBar()}
        ${this.app.isCrazyGames && this.app.portalUsername ? `<div class="cg-user">${this.app.portalAvatar ? `<img class="cg-avatar" src="${escapeHtml(this.app.portalAvatar)}" alt="" referrerpolicy="no-referrer" onerror="this.remove()">` : ''}Signed in as ${escapeHtml(this.app.portalUsername)}</div>` : ''}
        </div>
        <div class="menu">
          <button class="primary" data-go="horizon">Play <span class="hint" style="color:#fff;opacity:.85">Open-world career · championships, events, garage</span></button>
          <div class="menu-label">Arcade <span>· all cars unlocked, no rewards</span></div>
          <button data-go="quick">Quick Race <span class="hint">Single player vs AI</span></button>
          ${phone ? '' : `<button data-go="split">Split Screen <span class="hint">${this.app.input.isTouchDevice && !connectedPads().length ? '2 players · needs gamepads or a keyboard' : '2 players, one screen'}</span></button>`}
          <button data-go="timetrial">Time Trial <span class="hint">Beat your best laps</span></button>
          <button data-go="settings" class="ghost">Settings &amp; Controls</button>
          <button data-go="about" class="ghost">About Velocity Isle <span class="hint">Features, controls, FAQ</span></button>
        </div>
        <div class="footer-note">
          <div class="keys-row"><span>Player 1</span><kbd>W</kbd><kbd>A</kbd><kbd>S</kbd><kbd>D</kbd><span>steer</span><kbd>Shift</kbd><span>drift</span></div>
          <div class="keys-row"><span>Player 2</span><kbd>↑</kbd><kbd>←</kbd><kbd>↓</kbd><kbd>→</kbd><span>steer</span><kbd>R-Shift</kbd><span>drift</span></div>
          <div class="keys-row"><span>Any</span><kbd>Esc</kbd><span>pause</span><kbd>R</kbd><span>reset</span><span>· gamepads and touch supported</span></div>
          ${this.app.isCrazyGames ? '' : '<a href="./showroom.html" target="_blank" rel="noopener">Car showroom: see every car up close →</a>'}
          <span><a href="#" data-go="tos">Terms of Service</a> · <a href="#" data-go="privacy">Privacy Policy</a></span>
        </div>
      </div></div>`, { title: '', transparent: true });
    // The menu sits over the live attract-mode demo: start it (a no-op when a
    // race or the world is already running, or the demo is already on).
    this.app._startDemo?.();
    // AUD4-MED-02 / AUD5-INFO-02: re-check the portal username AND avatar on
    // each menu visit (covers a sign-in that happened after boot); the line
    // above renders when they land. AUD6-LOW-06: only while no fetch has run
    // yet this session — a logged-in player without a picture is not
    // re-fetched on every visit (a mid-session sign-in re-fetches via onLogin).
    if (this.app.isCrazyGames && !this.app.portalUserFetched) this.app.refreshPortalUser?.();
    this.on('[data-go]', 'click', (e, el) => {
      if (el.tagName === 'A') e.preventDefault();
      const go = el.dataset.go;
      // Direct gameplay: one click from the menu to driving. Play goes
      // straight into Free Roam (the island overview lives in the pause
      // menu); Quick Race and Time Trial start with the saved setup, no
      // setup screen. Split Screen still opens setup: two players need to
      // confirm their controls first.
      if (go === 'horizon') this._launchHorizon();
      else if (go === 'settings') this.settings();
      else if (go === 'about') this.openAbout();
      else if (go === 'tos' || go === 'privacy') this.legal(go);
      else if (go === 'split') this.raceSetup(go);
      else this.quickStart(go);
    });
  }

  /** AUD6-LOW-06: refresh the "Signed in as ..." line where it sits, without
   * re-rendering the menu. A late-resolving avatar must not discard
   * in-progress menu interaction (an open Settings/About/TOS/race setup, or
   * a scroll position in About). No-op when the main menu is not showing or
   * the player is a guest: the next mainMenu() render includes the line. */
  updatePortalUserLine() {
    const head = document.querySelector('.mainmenu .mm-head');
    if (!head) return;
    const name = this.app.portalUsername, avatar = this.app.portalAvatar;
    if (!name) { head.querySelector('.cg-user')?.remove(); return; }
    const html = `<div class="cg-user">${avatar ? `<img class="cg-avatar" src="${escapeHtml(avatar)}" alt="" referrerpolicy="no-referrer" onerror="this.remove()">` : ''}Signed in as ${escapeHtml(name)}</div>`;
    const existing = head.querySelector('.cg-user');
    if (existing) { existing.outerHTML = html; return; }
    const wallet = head.querySelector('.wallet-bar');
    if (wallet) wallet.insertAdjacentHTML('afterend', html);
    else head.insertAdjacentHTML('beforeend', html);
  }

  /** One wallet for the whole game: credits, level, cars, championship titles. */
  _walletBar() {
    const p = this.app.profile;
    const lv = levelForXp((p.horizon || {}).xp || 0).level;
    const titles = SERIES.filter(s => (p.series[s.id] || {}).finalRank === 1).length;
    return `<div class="wallet-bar">
      <div><span>Wallet</span><b class="money">${money(p.money)}</b></div>
      <div><span>Level</span><b>${lv}</b></div>
      <div><span>Cars</span><b>${p.cars.length}<small>/${CARS.length}</small></b></div>
      <div><span>Titles</span><b>${titles}<small>/${SERIES.length}</small></b></div>
    </div>`;
  }

  // ------------------------------------------------------------ Race setup
  /** Default arcade setup (first run, or after a reset). */
  ensureSetup(mode) {
    const app = this.app, p = app.profile;
    app.setup = app.setup || {
      trackId: 'sunrise', laps: 3, aiCount: 5, difficulty: 1,
      players: [
        { name: 'Player 1', carId: 'classic', colorIndex: 0, control: p.settings.p1Control || 'wasd' },
        { name: 'Player 2', carId: 'hornet', colorIndex: 1, control: p.settings.p2Control || 'arrows' },
      ],
    };
    // A stale/corrupt setup must not crash a screen: validate ids/controls.
    if (!CARS.some(c => c.id === app.setup.players?.[0]?.carId)) app.setup.players[0].carId = 'classic';
    if (!CARS.some(c => c.id === app.setup.players?.[1]?.carId)) app.setup.players[1].carId = 'hornet';
    for (const [i, dflt] of [[0, 'wasd'], [1, 'arrows']]) {
      const pl = app.setup.players[i];
      if (typeof pl.control !== 'string' || !pl.control) pl.control = dflt;
      pl.colorIndex = ((pl.colorIndex % PLAYER_COLORS.length) + PLAYER_COLORS.length) % PLAYER_COLORS.length || 0;
    }
    app.setup.mode = mode;
    return app.setup;
  }

  /** One click from the menu to driving: start with the saved setup, no setup screen. */
  quickStart(mode) {
    this.ensureSetup(mode);
    this.app.startQuickRace(mode);
  }

  raceSetup(mode, fromPause = false, fromResults = false) {
    const app = this.app;
    const p = app.profile;
    const st = this.ensureSetup(mode);
    // Skeleton first: the setup screen renders a beat later, so the tap never
    // lands on a blank panel.
    this.skeletonScreen({ quick: 'Quick Race', split: 'Split Screen', timetrial: 'Time Trial' }[mode]);
    // AUD4-LOW-06: the delayed re-render must not fire after the player has
    // moved on (e.g. back to the menu): only the latest raceSetup call renders.
    const gen = (this._setupGen = (this._setupGen || 0) + 1);
    const token = this._screenGen;
    setTimeout(() => { if (this._setupGen === gen && this._screenGen === token) this._renderRaceSetup(mode, fromPause, st, fromResults); }, 60);
  }

  async _renderRaceSetup(mode, fromPause, st, fromResults = false) {
    const token0 = this._screenGen;
    let TRACKS, getTrack;
    try { ({ TRACKS, getTrack } = await _tracks()); }
    catch (e) { this.toast('Race setup could not load. Please try again.'); if (this._screenGen === token0) { if (fromPause) this.pause(); else if (fromResults) this.app.leaveRace('menu'); else this.mainMenu(); } return; }
    if (this._screenGen !== token0) return;   // player moved on while loading
    let token = token0;
    const app = this.app;
    const p = app.profile;
    const nPlayers = mode === 'split' ? 2 : 1;
    const titleName = { quick: 'Quick Race', split: 'Split Screen', timetrial: 'Time Trial' }[mode];
    const render = () => {
      if (this._screenGen !== token) return;   // stale screen must not repaint
      const tr = getTrack(st.trackId);
      this.show(`
        <div class="panel race-setup${nPlayers > 1 ? ' split' : ''}">
          <div class="row between rs-head"><h2>${titleName}</h2><button class="small ghost" data-back>← Back</button></div>
          <div class="rs-badge"><span class="badge" title="Arcade: all cars unlocked, no rewards">Arcade: all cars unlocked, no rewards</span></div>
          <div class="rs-cols${nPlayers > 1 ? ' split' : ''}">
          <div class="rs-left">
          <div class="field"><label>Track</label><select data-tracksel>
            ${[['original', 'Circuits'], ['stage', 'Point-to-point stages']].map(([kind, label]) => `<optgroup label="${label}">${TRACKS.filter(t => t.kind === kind).map(t => `<option value="${t.id}" ${t.id === st.trackId ? 'selected' : ''}>${t.name}</option>`).join('')}</optgroup>`).join('')}
          </select><div class="meta rs-meta" style="margin-top:6px">${tr.desc} · difficulty ${tr.difficulty} of 4 · ${tr.theme}${tr.lengthKm ? ' · ' + tr.lengthKm + ' km' : ''}</div></div>
          <div class="grid-2 rs-opts" style="margin-top:16px">
            ${tr.open ? `<div class="field"><label>Stage</label><div>Single run, start to finish · ${tr.lengthKm ? tr.lengthKm + ' km' : 'long'}</div></div>` : `<div class="field"><label>Laps: <b id="lapsv">${st.laps}</b></label><input type="range" min="1" max="10" value="${st.laps}" data-field="laps"></div>`}
            ${mode !== 'timetrial' ? `
            <div class="field"><label>AI opponents: <b id="aiv">${st.aiCount}</b></label><input type="range" min="0" max="11" value="${st.aiCount}" data-field="aiCount"></div>
            <div class="field"><label>AI difficulty</label><div class="chips">
              ${['Easy', 'Medium', 'Hard', 'Dynamic'].map((d, i) => `<div class="chip ${st.difficulty === i ? 'active' : ''}" data-diff="${i}">${d}</div>`).join('')}
            </div><div class="meta rs-diffdesc" style="margin-top:6px">${['Club-level opponents.', 'Quick, consistent drivers.', 'Elite pace, no mistakes.', 'The AI reads your pace in real time and races around you: a couple just ahead, most just behind. Works on stages too.'][st.difficulty]}</div></div>` : `<div class="field"><label>Best lap here</label><div>${this._bestLapLine(tr.id)}</div><div class="meta rs-diffdesc" style="margin-top:6px">Your best lap is replayed as a ghost car. Beat it to record a new one.</div></div>`}
          </div>
          </div>
            ${st.players.slice(0, nPlayers).map((pl, i) => `
              <div class="card rs-card">
                <h4>${nPlayers > 1 ? `Player ${i + 1}` : 'Your car'}</h4>
                <div class="rs-id">
                <div class="field"><label>Name</label><input type="text" maxlength="14" value="${escapeHtml(pl.name)}" data-name="${i}"></div>
                <div class="field"><label>Car</label><select data-car="${i}">${CARS.map(c => `<option value="${c.id}" ${c.id === pl.carId ? 'selected' : ''}>${c.name}</option>`).join('')}</select></div>
                </div>
                <div class="field"><label>Controls</label>${this._controlChips(pl.control, `data-control="${i}"`, i)}</div>
                <div class="rs-stats">${this._statBars(effectiveStats(getCar(pl.carId), { engine: 2, tires: 2, brakes: 2, aero: 2 }))}</div>
                <div class="field"><label>Colour</label><div class="chips rs-colors">${PLAYER_COLORS.map((c, ci) => `<div class="swatch ${pl.colorIndex === ci ? 'active' : ''}" data-color="${i}:${ci}" style="background:${hex(c)}"></div>`).join('')}</div></div>
              </div>`).join('')}
          </div>
          <div class="row end" style="margin-top:18px"><button class="primary" data-start style="min-width:220px">Start Race</button></div>
        </div>`, { title: MODE_TITLES[mode] });
      token = this._screenGen;
      this.on('[data-back]', 'click', () => fromPause ? this.pause() : fromResults ? app.leaveRace('menu') : this.mainMenu());
      this.on('[data-tracksel]', 'change', (e, el) => { st.trackId = el.value; render(); });
      this.on('[data-field]', 'input', (e, el) => { st[el.dataset.field] = parseInt(el.value, 10); const v = document.getElementById(el.dataset.field === 'laps' ? 'lapsv' : 'aiv'); if (v) v.textContent = el.value; });
      this.on('[data-diff]', 'click', (e, el) => { st.difficulty = parseInt(el.dataset.diff, 10); render(); });
      this.on('[data-name]', 'input', (e, el) => { st.players[+el.dataset.name].name = el.value.trim() || `Player ${+el.dataset.name + 1}`; });
      this.on('[data-car]', 'change', (e, el) => { st.players[+el.dataset.car].carId = el.value; render(); });
      const onControl = (e, el) => {
        if (el.classList.contains('disabled')) return;
        const i = +el.dataset.control, id = el.dataset.id || el.value;
        const other = st.players[1 - i];
        if (other && other.control === id && nPlayers > 1) other.control = st.players[i].control; // swap
        st.players[i].control = id;
        p.settings.p1Control = st.players[0].control; p.settings.p2Control = st.players[1].control; app.save();
        render();
      };
      this.on('[data-control].chip', 'click', onControl);
      this.on('select[data-control]', 'change', onControl);
      this.on('[data-color]', 'click', (e, el) => { const [i, ci] = el.dataset.color.split(':').map(Number); st.players[i].colorIndex = ci; render(); });
      this.on('[data-start]', 'click', () => app.startQuickRace(mode));
      this.rerender = render;
    };
    render();
  }

  _controlChips(current, attr, playerIndex = 0) {
    const touch = this.app.input.isTouchDevice;
    const list = listControls().filter(c => !c.touchOnly || (touch && playerIndex === 0));
    const pads = connectedPads();
    const selectedMissing = /^pad\d+$/.test(current || '') && !list.some(c => c.id === current);
    // SEC-001: control names can be gamepad device names, which are untrusted: escape them.
    const chips = list.map(c => `<div class="chip ${current === c.id ? 'active' : ''}" ${attr} data-id="${c.id}" title="${escapeHtml(c.keys)}">${escapeHtml(c.name)}${c.sub ? ` <span class="badge done">${escapeHtml(c.sub)}</span>` : ''}</div>`);
    if (selectedMissing) chips.push(`<div class="chip active" ${attr} data-id="${escapeHtml(current)}" title="Reconnect the controller">${escapeHtml(getControl(current).name)} <span class="badge locked">disconnected</span></div>`);
    const hint = pads.length === 0
      ? '<div class="meta ctl-hint" style="margin-top:6px">No gamepad detected. Plug one in and press any button on it; it will appear here.</div>'
      : `<div class="meta ctl-hint" style="margin-top:6px">${pads.length} gamepad${pads.length > 1 ? 's' : ''} detected.</div>`;
    // At <=380 px the chip row becomes a select (same options, same state):
    // six chips need four rows in a 220 px card, a select needs one.
    const sel = `<select class="ctl-sel" ${attr} aria-label="Controls">${list.map(c => `<option value="${c.id}" ${current === c.id ? 'selected' : ''}>${escapeHtml(c.name)}</option>`).join('')}${selectedMissing ? `<option value="${escapeHtml(current)}" selected>${escapeHtml(getControl(current).name)} (disconnected)</option>` : ''}</select>`;
    return `<div class="chips ctl-chips">${chips.join('')}</div>${sel}${hint}`;
  }

  _bestLapLine(trackId) {
    const bl = this.app.profile.bestLaps;
    const entries = Object.entries(bl).filter(([k]) => k.startsWith(trackId + ':'));
    if (!entries.length) return '<span class="meta">No time set yet</span>';
    const totals = ensureRecords(this.app.profile).bestRace;
    return entries.map(([k, t]) => `<div>${getCar(k.split(':')[1]).name}: <b>${fmtTime(t)}</b>${totals[k] ? ` <span class="meta">· best total ${fmtTime(totals[k])}</span>` : ''}</div>`).join('');
  }

  _statBars(s) {
    const rows = [['Top speed', s.maxSpeed / 95], ['Acceleration', s.accel / 32], ['Grip', s.grip / 12.5], ['Braking', s.brake / 62]];
    return rows.map(([n, v]) => `<div class="stat"><div class="stat-row"><span>${n}</span><span>${Math.min(100, Math.round(v * 100))}</span></div><div class="stat-bar"><i style="width:${Math.min(100, v * 100)}%"></i></div></div>`).join('');
  }

  // ------------------------------------------------------------ Championship (opened at its venue in the world)
  async seriesPanel(id, { onClose, onRace }) {
    const token = this._screenGen;
    let getTrack;
    try { ({ getTrack } = await _tracks()); }
    catch (e) { this.toast('Championship could not load. Please try again.'); if (this._screenGen === token) onClose(); return; }
    if (this._screenGen !== token) return;   // panel already closed/replaced
    const app = this.app, p = app.profile;
    const s = getSeries(id), st = seriesState(p, id), lock = seriesLock(p, s);
    const car = getCar(p.selected);
    const rows = standings(p, id);
    const myRank = rows.findIndex(r => r.isPlayer) + 1;
    const next = !lock && !st.complete ? s.events[st.event] : null;
    const badge = lock ? '<span class="badge locked">Locked</span>'
      : st.complete ? `<span class="badge ${st.finalRank === 1 ? 'gold' : 'done'}">${st.finalRank === 1 ? 'Champion' : 'Finished ' + ORD(st.finalRank)}</span>`
      : st.event > 0 ? `<span class="badge">Round ${st.event + 1}/${s.events.length}${myRank ? ' · ' + ORD(myRank) + ' in standings' : ''}</span>` : '<span class="badge">Not started</span>';
    const rankNeed = s.requires ? `finish ${s.requireRank === 1 ? '1st' : 'top ' + s.requireRank} in ${getSeries(s.requires).name}` : '';
    const needs = [rankNeed, (s.level || 1) > 1 ? `reach level ${s.level}` : ''].filter(Boolean);
    const myLevel = levelForXp((p.horizon || {}).xp || 0).level;
    this.rerender = null;
    this.show(`
      <div class="panel series">
        <div class="row between"><div><div class="meta eyebrow">Championship</div><h2 style="margin:2px 0 0">${s.name} ${badge}</h2></div>
          <div class="series-wallet"><div class="money">${money(p.money)}</div><div class="meta">your wallet</div></div></div>
        <p class="series-desc">${s.desc}</p>
        <div class="meta series-meta">${s.aiCount} opponents · ${s.events.length} rounds · prize up to ${money(s.prize[0])} a race · champion bonus ${money(s.bonus)} (2nd ${money(s.bonus / 2)}, 3rd ${money(s.bonus / 4)})${needs.length ? ` · needs: ${needs.join(' and ')}` : ''}</div>
        ${lock ? `<div class="notice" style="margin-top:12px">To enter: ${[lock.rank ? rankNeed : '', lock.level ? `reach level ${s.level} (you are level ${myLevel})` : ''].filter(Boolean).join(' and ')}. Earn XP from events, skills, bonus boards and discoveries around the island.</div>` : ''}
        <div class="grid-2" style="margin-top:14px">
          <div class="card series-rounds"><h4>Rounds</h4>
            <div class="rounds-list">${s.events.map((e, i) => {
              const res = (st.results || []).find(r => r.event === i);
              const state = res ? `<b>${ORD(res.position)}</b>` : i === st.event && !st.complete ? '<span class="badge gold">next</span>' : '<span class="meta">–</span>';
              return `<div class="row between round-row"><span>${i + 1}. ${getTrack(e.track).name} <span class="meta">· ${e.laps} laps</span></span>${state}</div>`;
            }).join('')}</div>
          </div>
          <div class="card"><h4>Standings</h4>${st.event > 0 ? this._standingsTable(id, 8) : '<div class="meta">No rounds raced yet.</div>'}</div>
        </div>
        <div class="meta series-drive" style="margin-top:12px">Driving: <b>${car.name}</b> · change car or upgrade at Festival HQ (pause → Go to garage)</div>
        <div class="meta" style="margin-top:6px">Field pace adjusts slightly to your recent championship results.</div>
        <div class="row end" style="margin-top:16px">
          <button class="ghost" data-close>Close <kbd>Esc</kbd></button>
          ${st.complete ? '<button data-restart>Replay series</button>' : ''}
          ${next ? `<button class="primary series-race" data-race>Race round ${st.event + 1}: ${getTrack(next.track).name}</button>` : ''}
        </div>
      </div>`, { title: s.name });
    this.on('[data-close]', 'click', () => onClose());
    this.on('[data-race]', 'click', () => onRace());
    this.on('[data-restart]', 'click', (e, el) => {
      // Two-step in-game confirm: native confirm() can be blocked in a portal iframe.
      if (!el.dataset.armed) { el.dataset.armed = '1'; el.textContent = 'Tap again: reset standings'; return; }
      app.restartSeries(id); this.seriesPanel(id, { onClose, onRace });
    });
  }

  _standingsTable(seriesId, limit = 12) {
    const rows = standings(this.app.profile, seriesId).slice(0, limit);
    return `<table style="margin-top:12px"><tr><th>#</th><th>Driver</th><th class="num">Points</th></tr>
      ${rows.map((r, i) => `<tr class="${r.isPlayer ? 'you' : ''}"><td>${i + 1}</td><td>${escapeHtml(r.name)}</td><td class="num">${r.points}</td></tr>`).join('')}</table>`;
  }

  // ------------------------------------------------------------ Garage
  /**
   * A garage in the world, drawn over its 3D room (opts.stage, a GarageStage): the car on a
   * turntable, a side panel and a strip of cars along the bottom. opts.mode:
   *  'dealer' (Velocity Motors: every car, pick a colour, buy; a new car is the one you drive away in),
   *  'hq'     (Festival HQ: your own cars only: switch car, paint, upgrades; no buying),
   *  'tuning' (upgrades for the car you came in).
   * opts.onClose drives away.
   */
  garage(opts = {}) {
    this._gxScrolledCar = null;   // fresh strip each visit: scroll the selected car into view once
    const app = this.app, p = app.profile, stage = opts.stage;
    // H8: market prices — when the systems module is live (it is whenever
    // the garage is open from free roam), the dealer shows and charges the
    // drifted market price instead of the list price; otherwise list price.
    const sys = app.horizon && app.horizon.systems;
    const priceFor = (c) => { const v = sys ? sys.getPrice(c.id) : c.price; return Number.isFinite(v) && v > 0 ? v : c.price; };
    const driftFor = (c) => (sys ? sys.getPriceDrift(c.id) : 0);
    // mode is mutable: the garage lets the player switch between Festival HQ
    // (own cars) and the Velocity Motors dealership (buy) without driving
    // across the island to find the other building.
    let mode = opts.mode || 'hq';
    this.rerender = null;
    // what the strip offers: the dealer every car, Festival HQ the ones you own, a tuning shop the one you came in
    const listFor = () => mode === 'dealer' ? CARS : mode === 'hq' ? CARS.filter(c => p.cars.includes(c.id)) : [getCar(p.selected)];
    const st = { carId: p.selected, preview: {}, customMod: null, driverMod: null };
    const customGen = (this._garageCustomGen = (this._garageCustomGen || 0) + 1);
    Promise.all([import('./customisation.js'), import('./feat-driver.js')]).then(([cm, dm]) => {
      st.customMod = cm; st.driverMod = dm;
      if (this._garageCustomGen === customGen && this.el.querySelector('.gx')) render();
    }).catch(() => { /* customisation section stays hidden */ });
    // No respray chosen = the baked factory finish (paint null), in the
    // dealer and at HQ alike; a saved respray applies to the new body.
    // st.preview: a colour tried on the turntable (dealer: the one you'll buy in; Festival HQ: not paid for until you respray)
    const paintFor = (c) => st.preview[c.id] ?? (p.cars.includes(c.id) ? explicitPaintOf(p, c.id) : null);
    const pips = (lvl, max) => `<span class="gx-pips">${Array.from({ length: max }, (_, i) => `<i class="${i < lvl ? 'on' : ''}"></i>`).join('')}</span>`;
    const chips = (active, attr) => `<div class="chips gx-paint">${PLAYER_COLORS.map((c, ci) => `<div class="swatch ${active === ci ? 'active' : ''}" ${attr}="${ci}" style="background:${hex(c)}" title="${PAINT_NAMES[ci]}"></div>`).join('')}</div>`;
    const upgrades = (car) => {
      const lv = p.upgrades[car.id] || {};
      return `<h3>Upgrades</h3><div class="gx-ups">${UPGRADES.map(u => {
        const lvl = lv[u.id] || 0, r = canBuyUpgrade(p, car.id, u.id);
        return `<div class="gx-up"><div><b>${u.name}</b> ${pips(lvl, u.maxLevel)}<div class="meta">${u.desc}</div></div>
          ${r.reason === 'MAX' ? '<span class="badge gold">MAX</span>' : `<button class="small primary" data-up="${u.id}" ${r.ok ? '' : 'disabled'}>${money(r.cost)}</button>${r.ok ? '' : `<div class="meta">${r.reason || 'Not available'}</div>`}`}</div>`;
      }).join('')}</div>`;
    };

    const customSection = (car) => {
      const cm = st.customMod;
      if (!cm) return '<h3>Customisation</h3><div class="meta">Loading…</div>';
      const eq = cm.equippedCustom(p, car.id);
      return `<h3>Customisation · ${cm.TIER_NAMES[cm.carTier(car.id)]}</h3>` + cm.CUSTOM_CATEGORIES.map(cat => `
        <div class="meta" style="margin-top:8px">${cm.CUSTOM_LABELS[cat]}${eq[cat] ? ` · <button class="small ghost" data-unequip="${cat}">Remove</button>` : ''}</div>
        <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:4px">${cm.CUSTOM_ITEMS.filter(i => i.cat === cat).map(i => {
          const owned = cm.ownsCustom(p, car.id, cat, i.id);
          const price = cm.customPrice(car.id, cat, i.id);
          const active = eq[cat] === i.id;
          return `<button class="small ${active ? 'primary' : 'ghost'}" data-custom="${cat}:${i.id}" ${!owned && p.money < price ? 'disabled' : ''}>${i.name} · ${active ? 'Fitted' : owned ? 'Fit free' : money(price)}</button>`;
        }).join('')}</div>`).join('');
    };
    const render = () => {
      const list = listFor();
      if (!list.length) list.push(getCar(p.selected));
      if (!list.some(c => c.id === st.carId)) st.carId = list[0].id;
      const car = getCar(st.carId), sel = getCar(p.selected);
      const owned = p.cars.includes(car.id), driving = car.id === p.selected;
      const paint = paintFor(car);
      const shownPrice = priceFor(car);   // charge exactly what was shown
      if (stage) stage.show(car.shape, paint === null ? null : PLAYER_COLORS[paint]);
      if (stage?.current && st.customMod) st.customMod.applyCustomVisuals(stage.current, car.shape, st.customMod.equippedCustom(p, car.id));
      if (stage?.current && st.driverMod && !stage.current.getObjectByName('driver')) {
        const drv = st.driverMod.buildDriver(car.shape, 'high');
        stage.current.add(drv.group);
        drv.update({ steer: 0, latAccel: 0, longAccel: 0, pos: stage.current.position }, stage.camera, 0.016, 'garage');
      }
      const eyebrow = { hq: 'Garage', dealer: 'Dealership', tuning: 'Tuning shop' }[mode];
      const elsewhere = {
        hq: 'New cars are sold at Velocity Motors in Velocity City. Tuning shops do upgrades too.',
        dealer: 'Paint, switch cars and upgrade at Festival HQ · upgrades at any tuning shop.',
        tuning: 'Switch cars and paint at Festival HQ · buy new cars at Velocity Motors.',
      }[mode];
      const garageName = mode === 'dealer' ? 'Velocity Motors' : (opts.name || 'Festival HQ');
      const badge = driving ? '<span class="badge gold">Driving</span>' : owned ? '<span class="badge done">Owned</span>' : `<span class="badge">${money(priceFor(car))}</span>`;
      let section = '';
      if (mode === 'dealer') {
        const price = priceFor(car), drift = driftFor(car);
        section = `<button class="ghost gx-mode" data-mode="hq">← Back to my garage</button>`
          + (owned
          ? `<div class="gx-note">${driving ? 'You are driving this one.' : 'In your garage. Switch to it at Festival HQ.'}</div>`
          : `<h3>Colour · <span class="gx-pname">${paint === null ? 'Factory' : PAINT_NAMES[paint]}</span></h3>${chips(paint, 'data-preview')}
             <button class="primary gx-buy" data-buy="${car.id}" ${p.money < price ? 'disabled' : ''}>Buy · ${money(price)}</button>
             ${drift ? `<div class="meta">Market ${drift > 0 ? '+' : ''}${drift}% vs list price (${money(car.price)})</div>` : ''}
             ${p.money < price ? `<div class="gx-note">You need ${money(price - p.money)} more. Win events and championships to earn it.</div>` : ''}`);
      } else if (mode === 'hq') {
        const tryingPaint = paint !== explicitPaintOf(p, car.id);
        section = `<button class="primary gx-buy" data-mode="dealer">Buy new cars · Velocity Motors →</button>`
          + `${driving ? '' : `<button class="primary gx-buy" data-select="${car.id}">Drive this one</button>`}
          <h3>Paint · <span class="gx-pname">${paint === null ? 'Factory' : PAINT_NAMES[paint]}</span>${tryingPaint ? '<span class="gx-cost">preview</span>' : `<span class="gx-cost">respray ${money(PAINT_COST)}</span>`}</h3>${chips(paint, 'data-paint')}
          ${tryingPaint ? `<div class="gx-respray">
              <button class="primary" data-respray ${p.money < PAINT_COST ? 'disabled' : ''}>Respray · ${money(PAINT_COST)}</button>
              <button class="ghost" data-unpaint>Cancel</button></div>
            ${p.money < PAINT_COST ? `<div class="gx-note">You need ${money(PAINT_COST - p.money)} more for a respray.</div>` : ''}` : ''}
          ${upgrades(car)}${customSection(car)}`;
      } else {
        section = upgrades(car);
      }
      const strip = list.length > 1 ? `<div class="gx-strip">
          <button class="small gx-arrow" data-step="-1" aria-label="Previous car">‹</button>
          <div class="gx-cars">${list.map(c => {
            const own = p.cars.includes(c.id);
            const sub = c.id === p.selected ? 'Driving' : own ? 'Owned' : money(priceFor(c));
            return `<button class="gx-car ${c.id === car.id ? 'on' : ''}" data-car="${c.id}"><b>${c.name}</b><span>${sub}</span></button>`;
          }).join('')}</div>
          <button class="small gx-arrow" data-step="1" aria-label="Next car">›</button></div>` : '';
      // a paint is being tried when the turntable colour differs from the saved
      // one (Festival HQ only); the sheet grows so Respray/Cancel stay on screen
      const trying = mode === 'hq' && paint !== explicitPaintOf(p, car.id);
      this.show(`
        <div class="gx gx-${mode}">
          <div class="gx-top">
            <div><div class="meta eyebrow">${eyebrow}</div><h2>${garageName}</h2></div>
            <div class="gx-wallet"><div class="money">${money(p.money)}</div><div class="meta">your wallet</div></div>
          </div>
          <div class="gx-side${trying ? ' trying' : ''}">
            <div class="row between gx-head"><h1>${car.name}</h1>${badge}</div>
            <div class="gx-info"><p class="gx-desc">${car.desc}</p>
            ${this._statBars(effectiveStats(car, p.upgrades[car.id] || {}))}</div>
            <div class="gx-act">${section}</div>
            <div class="meta gx-else">${elsewhere}</div>
          </div>
          <div class="gx-bottom">
            ${strip}
            <div class="gx-actions"><span class="meta gx-hint">Drag to turn the car · scroll to zoom${list.length > 1 ? ' · <kbd>←</kbd> <kbd>→</kbd> change car' : ''}</span>
              <button data-photo>Photo mode</button>
              <button class="primary" data-back>Drive away in the ${sel.name} <kbd>Esc</kbd></button></div>
          </div>
        </div>`, { title: eyebrow, transparent: true, cls: 'garage3d' });
      const on = this.el.querySelector('.gx-car.on');
      if (on && this._gxScrolledCar !== car.id) { this._gxScrolledCar = car.id; on.scrollIntoView({ block: 'nearest', inline: 'center' }); }
      this._frameGarageCar(stage);
      // changing car at Festival HQ drops any colour you were only trying (nothing was paid)
      const goTo = (id) => { if (mode === 'hq') st.preview = {}; st.carId = id; render(); };
      const step = (d) => { const i = list.findIndex(c => c.id === st.carId); goTo(list[(i + d + list.length) % list.length].id); };
      const keys = (e) => {
        if (e.repeat) return;
        if (e.code === 'ArrowLeft' || e.code === 'KeyA') step(-1);
        else if (e.code === 'ArrowRight' || e.code === 'KeyD') step(1);
      };
      const reframe = () => this._frameGarageCar(stage);
      if (list.length > 1) addEventListener('keydown', keys);
      addEventListener('resize', reframe);
      this._screenCleanup = () => { removeEventListener('keydown', keys); removeEventListener('resize', reframe); };
      this.on('[data-back]', 'click', () => (opts.onClose ? opts.onClose() : this.mainMenu()));
      this.on('[data-mode]', 'click', (e, el) => {
        mode = el.dataset.mode;
        st.preview = {};
        // dealer opens on the first car the player does not own yet, so the
        // Buy button and prices are in front of them at once; HQ opens on the car they drive
        st.carId = mode === 'dealer' ? (CARS.find(c => !p.cars.includes(c.id)) || getCar(p.selected)).id : p.selected;
        render();
      });
      this.on('[data-car]', 'click', (e, el) => goTo(el.dataset.car));
      this.on('[data-step]', 'click', (e, el) => step(+el.dataset.step));
      this.on('[data-preview]', 'click', (e, el) => { const ci = +el.dataset.preview; if (st.preview[car.id] === ci) delete st.preview[car.id]; else st.preview[car.id] = ci; render(); });
      this.on('[data-paint]', 'click', (e, el) => {   // try a colour: free, only on the turntable
        const ci = +el.dataset.paint;
        if (ci === explicitPaintOf(p, car.id)) delete st.preview[car.id]; else st.preview[car.id] = ci;
        render();
      });
      this.on('[data-unpaint]', 'click', () => { delete st.preview[car.id]; render(); });
      this.on('[data-respray]', 'click', () => {
        const r = setPaint(p, car.id, paint);
        if (!r.ok) { this.toast(`A respray costs ${money(PAINT_COST)}`); return; }
        if (!r.cloudOk) this.app._reportSaveFailure(true); // VEL-AUD-001: respray kept locally, cloud sync failed
        delete st.preview[car.id];
        this.toast(`Resprayed ${PAINT_NAMES[paint]} · −${money(PAINT_COST)}`);
        if (car.id === p.selected) app._refreshIdleCars();
        render();
      });
      this.on('[data-select]', 'click', (e, el) => { p.selected = el.dataset.select; app.save(); app._refreshIdleCars(); render(); });
      this.on('[data-buy]', 'click', () => {
        if (app.buyCar(car.id, paint === null ? undefined : paint, shownPrice)) this.toast(`Bought the ${car.name}! It's the one you'll drive away in.`);
        else this.toast('That car could not be bought. Check your wallet.');
        render();
      });
      this.on('[data-up]', 'click', (e, el) => { if (app.buyUpgrade(car.id, el.dataset.up)) this.toast('Upgrade installed'); else this.toast('That upgrade could not be bought.'); render(); });
      this.on('[data-custom]', 'click', (e, el) => {
        const [cat, id] = el.dataset.custom.split(':');
        const r = st.customMod.buyCustom(p, car.id, cat, id);
        if (!r.ok) { this.toast(r.reason || 'That item could not be bought.'); return; }
        if (!r.cloudOk) app._reportSaveFailure(true);
        this.toast(r.charged ? `Fitted · −${money(r.charged)}` : 'Fitted · already owned, no charge');
        render();
      });
      this.on('[data-unequip]', 'click', (e, el) => { st.customMod.unequipCustom(p, car.id, el.dataset.unequip); render(); });
      this.on('[data-photo]', 'click', () => app.openPhotoMode());
    };
    render();
  }

  /** Tell the garage's 3D room which part of the screen the menus cover, so the car is framed in the rest. */
  _frameGarageCar(stage) {
    if (!stage) return;
    const side = this.el.querySelector('.gx-side'), bottom = this.el.querySelector('.gx-bottom');
    if (!side) return;
    const r = side.getBoundingClientRect(), b = bottom ? bottom.getBoundingClientRect() : { top: innerHeight };
    // same breakpoint as the .gx layout in style.css: side panel on the left, or a sheet along the bottom
    const narrow = matchMedia('(max-width: 900px), (max-height: 520px) and (max-width: 1100px)').matches;
    if (!narrow) stage.setInset(r.right, innerHeight - b.top);
    else stage.setInset(0, innerHeight - Math.min(r.top, b.top));
  }

  // ------------------------------------------------------------ Settings
  settings() {
    const app = this.app, s = app.profile.settings;
    // A phone has no room for the desktop-only bits: Player 2 controls (split
    // screen isn't offered on phones) and the gamepad diagnostics go away, and
    // the fullscreen toggle only shows where fullscreen actually works.
    const phone = app.input.isTouchDevice && Math.min(screen.width, screen.height) < 500;
    const keyRow = (label, keys) => `<tr><td>${label}</td><td>${keys.map(k => `<kbd>${k}</kbd>`).join(' ')}</td></tr>`;
    this.show(`
      <div class="panel">
        <div class="row between"><h2>Settings</h2><button class="small ghost" data-back>← Back</button></div>
        <div class="grid-2 set-cols">
          ${app.input.isTouchDevice ? `<div class="set-touch">${this._touchFields(true)}</div>` : ''}
          <div class="set-general">
            <div class="field"><label>Graphics quality</label><div class="chips q-chips">
              <div class="chip ${s.quality === 'high' ? 'active' : ''}" data-q="high">High (shadows)</div>
              <div class="chip ${s.quality === 'low' ? 'active' : ''}" data-q="low">Low (fast)</div></div>
              <select class="q-sel" data-qsel aria-label="Graphics quality"><option value="high" ${s.quality === 'high' ? 'selected' : ''}>High (shadows)</option><option value="low" ${s.quality === 'low' ? 'selected' : ''}>Low (fast)</option></select></div>
            <div class="field"><label>Sound: ${s.sound ? 'on' : 'off'}</label><div class="chips">
              <div class="chip ${s.sound ? 'active' : ''}" data-sound="1">On</div><div class="chip ${!s.sound ? 'active' : ''}" data-sound="0">Off</div></div></div>
            <div class="field"><label>Volume</label><input type="range" min="0" max="1" step="0.05" value="${Math.min(1, Math.max(0, Number(s.volume) || 0))}" data-vol></div>
            <div class="field"><label>Camera shake</label><div class="chips">
              <div class="chip ${s.shake !== false ? 'active' : ''}" data-shake="1">On</div><div class="chip ${s.shake === false ? 'active' : ''}" data-shake="0">Off</div></div></div>
            <div class="field"><label>HUD size</label><div class="chips">
              ${[1, 1.15, 1.3].map(v => `<div class="chip ${(s.hudScale || 1) === v ? 'active' : ''}" data-hudscale="${v}">${Math.round(v * 100)}%</div>`).join('')}</div></div>
            <div class="field"><label>Gamepad steering sensitivity: <b id="steersens">${Math.round((s.steerSens || 1) * 100)}%</b></label><input type="range" min="0.6" max="1.6" step="0.1" value="${Math.min(1.6, Math.max(0.6, Number(s.steerSens) || 1))}" data-steersens></div>
            <div class="field"><label>First-drive tour</label><div class="chips"><div class="chip" data-replay-tour>Replay tour</div></div></div>
            <div class="field"><label>Player 1 controls (default)</label>${this._controlChips(s.p1Control || 'wasd', 'data-ctl="p1Control"', 0)}</div>
            ${phone ? '' : `<div class="field"><label>Player 2 controls (default)</label>${this._controlChips(s.p2Control || 'arrows', 'data-ctl="p2Control"', 1)}</div>`}
          </div>
          <div class="set-info">
            <div class="kbd-only"><h3>Controls</h3>
            <table class="controls-table">
              ${keyRow('Accelerate', ['W', '↑', 'Pad: RT / A'])}
              ${keyRow('Brake / reverse', ['S', '↓', 'Pad: LT / X'])}
              ${keyRow('Steer', ['A', 'D', '←', '→', 'Pad: left stick'])}
              ${keyRow('Handbrake (drift)', ['Shift', 'Space', 'R-Shift', 'R-Ctrl', 'Pad: B / RB'])}
              ${keyRow('Reset to track', ['R', '.', 'Pad: Y'])}
              ${keyRow('Pause', ['Esc', 'Pad: Start'])}
            </table></div>
            <p class="set-info-p">Gamepad 1 drives Player 1, gamepad 2 drives Player 2. Keyboard always works too.</p>
            ${phone ? '' : `<h3>Controller test</h3><div id="pad-diag" class="card" style="font-size:13px"></div>`}
          </div>
        </div>
        <div class="row end" style="margin-top:14px">
          <button class="small ghost" data-reset style="border-color:var(--bad);color:var(--bad)">Reset career progress</button>
          ${app.fullscreenAllowed() ? '<button class="small" data-fullscreen>Toggle fullscreen</button>' : ''}
        </div>
      </div>`, { title: 'Settings' });
    this.rerender = () => this.settings();
    this._startPadDiag();
    this.on('[data-back]', 'click', () => this.mainMenu());
    this.on('[data-q]', 'click', (e, el) => { s.quality = el.dataset.q; app.save(); this.settings(); });
    this.on('[data-qsel]', 'change', (e, el) => { s.quality = el.value; app.save(); this.settings(); });
    this.on('[data-sound]', 'click', (e, el) => { s.sound = el.dataset.sound === '1'; app.audio.setEnabled(s.sound); app.save(); this.settings(); });
    this.on('[data-vol]', 'input', (e, el) => { s.volume = parseFloat(el.value); app.audio.setVolume(s.volume); });
    this.on('[data-vol]', 'change', () => app.save());   // save once per drag, not per tick
    this.on('[data-ctl].chip', 'click', (e, el) => { s[el.dataset.ctl] = el.dataset.id; if (app.setup) { app.setup.players[0].control = s.p1Control; app.setup.players[1].control = s.p2Control; } app.save(); this.settings(); });
    this.on('select[data-ctl]', 'change', (e, el) => { s[el.dataset.ctl] = el.value; if (app.setup) { app.setup.players[0].control = s.p1Control; app.setup.players[1].control = s.p2Control; } app.save(); this.settings(); });
    this.on('[data-fullscreen]', 'click', () => app.toggleFullscreen());
    this.on('[data-shake]', 'click', (e, el) => { s.shake = el.dataset.shake === '1'; app.save(); this.settings(); });
    this.on('[data-hudscale]', 'click', (e, el) => { s.hudScale = parseFloat(el.dataset.hudscale); document.documentElement.style.setProperty('--hud-scale', String(s.hudScale)); app.save(); this.settings(); });
    this.on('[data-steersens]', 'input', (e, el) => { s.steerSens = parseFloat(el.value); const out = document.getElementById('steersens'); if (out) out.textContent = Math.round(s.steerSens * 100) + '%'; });
    this.on('[data-steersens]', 'change', () => app.save());
    this.on('[data-replay-tour]', 'click', () => {
      app.profile.horizon = app.profile.horizon || {};
      app.profile.horizon.guide = 'new';
      app.save();
      this.toast('Tour will replay next time you drive');
    });
    this._bindTouchFields(() => this.settings());
    this.on('[data-reset]', 'click', (e, el) => {
      if (!el.dataset.armed) { el.dataset.armed = '1'; el.textContent = 'Tap again: delete all progress'; return; }
      app.resetProfile(); this.toast('Progress reset'); this.settings();
    });
  }

  // ------------------------------------------------------------ Touch controls
  /** A small landscape-phone diagram of where each touch layout puts the controls. */
  _layoutIcon(id) {
    const phone = '<rect x="2" y="2" width="116" height="60" rx="9" fill="rgba(255,255,255,.04)" stroke="rgba(255,255,255,.35)" stroke-width="2"/>';
    const G = '#00e5c7', R = '#ff6b1a', O = '#ff6b1a', W = 'rgba(255,255,255,.75)';
    const pedals = `<rect x="96" y="26" width="15" height="30" rx="4" fill="${G}" opacity=".8"/><rect x="79" y="36" width="14" height="20" rx="4" fill="${R}" opacity=".8"/><rect x="79" y="24" width="14" height="9" rx="3" fill="${O}" opacity=".8"/>`;
    const parts = {
      drag: `<rect x="9" y="38" width="44" height="13" rx="6.5" fill="none" stroke="${W}" stroke-width="1.5"/><circle cx="38" cy="44.5" r="6" fill="${W}"/><path d="M22 44.5h-8m0 0l3-3m-3 3l3 3M44 30h6m0 0l-2.5-2.5M50 30l-2.5 2.5" stroke="${W}" stroke-width="1.3" fill="none"/>${pedals}`,
      wheel: `<circle cx="28" cy="40" r="14" fill="none" stroke="${W}" stroke-width="3"/><path d="M28 40V54M28 40L16 33M28 40L40 33" stroke="${W}" stroke-width="2"/><circle cx="28" cy="40" r="3.5" fill="${W}"/>${pedals}`,
      tilt: `<path d="M44 14a24 24 0 0 1 32 0" fill="none" stroke="${W}" stroke-width="1.6"/><path d="M76 14l-5-1m5 1l-1 -5M44 14l5-1m-5 1l1-5" stroke="${W}" stroke-width="1.6"/><rect x="12" y="30" width="22" height="22" rx="5" fill="${R}" opacity=".8"/><rect x="96" y="26" width="15" height="30" rx="4" fill="${G}" opacity=".8"/><rect x="79" y="40" width="14" height="16" rx="3" fill="${O}" opacity=".8"/>`,
      thumbs: `<circle cx="19" cy="42" r="11" fill="rgba(255,255,255,.15)" stroke="${W}" stroke-width="1.5"/><path d="M22 37l-7 5 7 5z" fill="${W}"/><circle cx="101" cy="42" r="11" fill="rgba(255,255,255,.15)" stroke="${W}" stroke-width="1.5"/><path d="M98 37l7 5-7 5z" fill="${W}"/><rect x="43" y="26" width="9" height="30" rx="3" fill="rgba(0,0,0,.3)" stroke="${W}" stroke-width="1.2"/><rect x="42" y="27" width="11" height="9" rx="2.5" fill="${G}"/><rect x="66" y="40" width="12" height="16" rx="3" fill="${R}" opacity=".8"/><rect x="66" y="31" width="12" height="7" rx="2" fill="${O}" opacity=".8"/><path d="M57 50c1-6 4-9 3-14" stroke="rgba(255,255,255,.25)" stroke-width="1" fill="none"/>`,
    };
    return `<svg viewBox="0 0 120 64" aria-hidden="true">${phone}${parts[id]}</svg>`;
  }

  /** Touch-control options (Settings, the pause menu and the first-drive chooser).
   * split=true (Settings only) groups the fields into two columns (tf-a / tf-b)
   * so a landscape phone can lay them out in three panel columns instead of one
   * tall stack; on a portrait phone the groups flatten back into the same
   * two-column field grid as the flat version. */
  _touchFields(split = false) {
    const t = { ...TOUCH_DEFAULTS, ...(this.app.profile.settings.touch || {}) };
    const chip = (key, val, label) => `<div class="chip ${t[key] === val ? 'active' : ''}" data-touch="${key}" data-val="${val}">${label}</div>`;
    const layouts = [
      ['drag', 'Slide', 'Slide your thumb to steer · gas, brake, drift pedals'],
      ['wheel', 'Steering wheel', 'Turn a wheel with your thumb · pedals'],
      ['tilt', 'Tilt (gyro)', 'Turn the phone to steer · thumbs on the pedals'],
      ['thumbs', 'Two thumbs', 'Left / right buttons · gear lever and brake'],
    ];
    const help = {
      drag: 'Put your left thumb anywhere on the left side and slide it. The further you slide, the more you steer. Right thumb: hold GAS, slide onto BRAKE, or up onto DRIFT (keeps the gas on), without lifting.',
      wheel: 'Turn the wheel with your left thumb, round its rim or anywhere on the left side. It springs back when you let go. Right thumb: hold GAS, slide onto BRAKE, or up onto DRIFT.',
      tilt: 'Turn the phone like a steering wheel. Left thumb: BRAKE. Right thumb: hold GAS, slide up onto DRIFT.',
      thumbs: 'Hold the left side to turn left, the right side to turn right. Push the lever up to D once and the car drives itself: you only steer. BRAKE drops the lever back to N; keep holding it at a stop to reverse. Pull the lever down to R to back up. DRIFT is the handbrake.',
    }[t.steer];
    const pedalLayout = t.steer !== 'thumbs';
    const layoutField = `<div class="field tf-layout"><label>Control layout</label>
        <div class="layout-cards">${layouts.map(([id, name, sub]) => `<button type="button" class="layout-card ${t.steer === id ? 'active' : ''}" data-touch="steer" data-val="${id}">${this._layoutIcon(id)}<b>${name}</b><span>${sub}</span></button>`).join('')}</div>
        <select class="layout-sel" data-touchsel aria-label="Control layout">${layouts.map(([id, name]) => `<option value="${id}" ${t.steer === id ? 'selected' : ''}>${name}</option>`).join('')}</select>
        <div class="meta layout-help" style="margin-top:8px">${help}</div></div>`;
    const posField = `<div class="field"><label>Position</label>
        <div class="row" style="gap:8px;flex-wrap:wrap"><button type="button" class="small" data-tmove>Move controls</button>${t.pos ? '<button type="button" class="small ghost" data-tposreset>Reset positions</button>' : ''}</div>
        <div class="meta hide-narrow" style="margin-top:6px">${t.steer === 'thumbs' ? 'Drag the gear lever and the brake / drift buttons wherever you like.' : 'Drag the steering and the pedals wherever your thumbs rest, either side of the screen.'}</div></div>`;
    const sensField = t.steer !== 'thumbs' ? `<div class="field"><label>Steering sensitivity: <b id="tsens">${Math.round(t.sens * 100)}%</b></label><input type="range" min="0.6" max="1.6" step="0.1" value="${Math.min(1.6, Math.max(0.6, Number(t.sens) || 1))}" data-trange="sens"></div>` : '';
    const accelField = pedalLayout ? `<div class="field"><label>Accelerator</label><div class="chips">${chip('autoGas', false, 'Hold GAS')}${chip('autoGas', true, 'Automatic')}</div>
        ${t.autoGas ? '<div class="meta hide-narrow" style="margin-top:6px">The car accelerates by itself; your right thumb only brakes and drifts.</div>' : ''}</div>` : '';
    const sizeField = `<div class="field"><label>Control size: <b id="tsize">${Math.round(t.size * 100)}%</b></label><input type="range" min="0.8" max="1.3" step="0.05" value="${Math.min(1.3, Math.max(0.8, Number(t.size) || 1))}" data-trange="size"></div>`;
    const sidesField = pedalLayout ? `<div class="field"><label>Sides</label><div class="chips">${chip('swap', false, t.steer === 'tilt' ? 'Brake left' : 'Steer left')}${chip('swap', true, t.steer === 'tilt' ? 'Brake right' : 'Steer right')}</div></div>` : '';
    const fsField = this.app.fullscreenAllowed() ? `<div class="field"><label>Full screen</label><div class="chips">${chip('fullscreen', true, 'When driving')}${chip('fullscreen', false, 'Off')}</div></div>`
      : this.app.isCrazyGames ? `<div class="field"><label>Full screen</label><div class="meta">Full screen is provided by CrazyGames: use the site's full-screen button.</div></div>`
      : `<div class="field"><label>Full screen</label><div class="meta">iPhone browsers can't go full screen from a page: tap Share → "Add to Home Screen" and start Velocity Isle from there.</div></div>`;
    const vibField = navigator.vibrate ? `<div class="field"><label>Vibration</label><div class="chips">${chip('haptics', true, 'On')}${chip('haptics', false, 'Off')}</div></div>` : '';
    if (!split) return `<div class="touch-fields">${layoutField}${posField}${sensField}${accelField}${sizeField}${sidesField}${fsField}${vibField}</div>`;
    return `<div class="touch-fields split"><div class="tf-a"><h3 style="margin-top:0">Touch controls</h3>${layoutField}${posField}${sensField}${accelField}</div><div class="tf-b">${sizeField}${sidesField}${fsField}${vibField}</div></div>`;
  }

  _bindTouchFields(rerender) {
    const app = this.app, s = app.profile.settings;
    const set = (k, v, save = true) => { s.touch = { ...TOUCH_DEFAULTS, ...(s.touch || {}), [k]: v }; app.input.setTouchPrefs(s.touch); if (save) app.save(); };
    this.on('[data-touch]', 'click', async (e, el) => {
      const k = el.dataset.touch, raw = el.dataset.val;
      const v = raw === 'true' ? true : raw === 'false' ? false : raw;
      const token = this._screenGen;
      if (k === 'steer' && v === 'tilt' && !(await requestTiltPermission())) { this.toast('Motion sensors are not available, so tilt steering is off'); return; }
      if (this._screenGen !== token) return;   // navigated away during the prompt
      // Async re-render (tilt prompt): re-arm keyboard focus restore only if
      // the chip still has focus; the keydown handler cleared its signature
      // when no synchronous show() consumed it (see constructor).
      if (document.activeElement === el && el.classList.contains('chip')) this._kbFocusSig = UI._chipSig(el);
      if (k === 'fullscreen' && v === true) app.enterFullscreen();
      set(k, v); rerender();
    });
    this.on('[data-touchsel]', 'change', async (e, el) => {
      const v = el.value;
      const token = this._screenGen;
      if (v === 'tilt' && !(await requestTiltPermission())) { this.toast('Motion sensors are not available, so tilt steering is off'); return; }
      if (this._screenGen !== token) return;
      set('steer', v); rerender();
    });
    this.on('[data-tposreset]', 'click', () => { set('pos', null); rerender(); });
    this.on('[data-tmove]', 'click', () => {
      this.hide();
      app.input.editLayout({
        onChange: (p) => {   // debounce: a drag fires this per move
          s.touch = { ...TOUCH_DEFAULTS, ...(s.touch || {}), pos: p.pos, swap: p.swap };
          clearTimeout(this._touchSaveTimer);
          this._touchSaveTimer = setTimeout(() => app.save(), 300);
        },
        onDone: () => { clearTimeout(this._touchSaveTimer); app.save(); rerender(); },
      });
    });
    this.on('[data-trange]', 'input', (e, el) => {
      const k = el.dataset.trange, v = parseFloat(el.value);
      set(k, v, false);   // live only; save once on change
      const out = document.getElementById(k === 'sens' ? 'tsens' : 'tsize'); if (out) out.textContent = Math.round(v * 100) + '%';
    });
    this.on('[data-trange]', 'change', () => app.save());
  }

  /** Touch-control settings over a paused race, from the pause menu. (First
   * drive uses the default layout; see App._touchGuard.) */
  touchSettings() {
    this.show(`
      <div class="panel">
        <div class="row between"><h2>Touch controls</h2><button class="small ghost" data-back>← Back</button></div>
        ${this._touchFields()}
        <div class="row end" style="margin-top:14px"><button class="primary" data-resume data-drive style="min-width:200px">Resume</button></div>
      </div>`, { title: 'Touch controls' });
    this.on('[data-back]', 'click', () => this.pause());
    this.on('[data-resume]', 'click', () => { if (this.app.paused) this.app.togglePause(); else this.hide(); });
    this._bindTouchFields(() => this.touchSettings());
  }

  /** Live gamepad readout on the settings screen; stops itself when the panel goes away. */
  _startPadDiag() {
    clearInterval(this._padDiagTimer);
    const render = () => {
      const box = document.getElementById('pad-diag');
      if (!box) { clearInterval(this._padDiagTimer); return; }
      const d = gamepadDiagnostics();
      const pads = d.pads.filter(Boolean);
      let html = `<div class="meta">Gamepad API: <b>${d.supported ? 'available' : 'NOT available'}</b> · secure context: <b>${d.secure ? 'yes' : 'no'}</b> · page focused: <b>${d.focused ? 'yes' : 'no'}</b> · slots: ${d.pads.length}</div>`;
      if (!pads.length) {
        html += `<div style="margin-top:8px">No controller reported by the browser.</div>
          <div class="meta" style="margin-top:6px">Browsers hide controllers until you press a button on them while this tab is focused. Click anywhere on this page, then press A / X or a trigger. If nothing appears after that, the browser itself doesn't see the controller: check it works in another app, try a different USB port or cable, or a different browser.</div>`;
      } else {
        for (const p of pads) {
          const pressed = p.buttons.map((b, i) => b ? `B${i}${b === 1 ? '' : ':' + b}` : null).filter(Boolean).join(' ') || 'none';
          html += `<div style="margin-top:8px"><b>#${p.index + 1}</b> ${escapeHtml(p.id)}<br><span class="meta">mapping: ${p.mapping || 'none'} · connected: ${p.connected}</span><br>axes: <code>${p.axes.join(' ')}</code><br>pressed: <code>${pressed}</code></div>`;
        }
        html += `<div class="meta" style="margin-top:6px">Move the sticks and press buttons: the values above should change. Steering uses axis 0; gas is B7 (right trigger) or B0; brake is B6 or B2.</div>`;
      }
      if (d.error) html += `<div class="meta">error: ${escapeHtml(d.error)}</div>`;
      if (box._lastHtml !== html) { box._lastHtml = html; box.innerHTML = html; }
    };
    render();
    this._padDiagTimer = setInterval(render, 200);
  }

  // ------------------------------------------------------------ Pause
  pause() {
    const app = this.app;
    const inEvent = !!(app.race && app.horizon);
    const roaming = !!(app.horizon && !app.race);
    const sys = roaming && app.horizon.systems;
    const curSeason = sys ? sys.getSeasonInfo().season : 'summer';
    const seasonLabel = { spring: 'Spring', summer: 'Summer', autumn: 'Autumn', winter: 'Winter' };
    this.show(`
      <div class="panel narrow">
        <h2>Paused</h2>
        <div class="menu pause-menu">
          <button class="primary" data-resume>Resume</button>
          ${app.input.touchVisible ? '<button data-touchset>Touch controls <span class="hint">Layout: slide, wheel, tilt, two thumbs</span></button>' : ''}
          ${roaming ? '<button data-photo>Photo mode <span class="hint">Orbit, presets, save a picture</span></button><button data-map>Map <span class="hint">Waypoints, fast travel, progress</span></button><button data-garage>Go to garage <span class="hint">Fast travel to Festival HQ: cars, upgrades, paint</span></button><button data-overview>Island overview <span class="hint">Championships, your car, progress</span></button><button data-replay-tour>Replay tour <span class="hint">First-drive guide, from the start</span></button>' : '<button data-restart>Restart race</button>'}
          ${app.race && !app.horizon ? '<button data-setup>Race setup <span class="hint">Track, car, opponents</span></button>' : ''}
          ${inEvent ? '<button data-quit>Back to Free Roam</button>' : roaming ? '<button data-quit-roam>Quit to menu <span class="hint">Position is saved</span></button>' : '<button data-quit>Quit to menu</button>'}
        </div>
        ${sys ? `<div class="meta" style="margin-top:12px">Season <span class="hint">Fog tint and snowline change with the season</span></div>
        <div class="row" style="margin-top:6px">${['spring', 'summer', 'autumn', 'winter'].map(s => `<button class="small ${s === curSeason ? 'primary' : 'ghost'}" data-season="${s}">${seasonLabel[s]}</button>`).join('')}</div>` : ''}
      </div>`, { title: 'Paused' });
    this.on('[data-resume]', 'click', () => app.togglePause());
    this.on('[data-season]', 'click', (e, el) => {
      const s = app.horizon && app.horizon.systems;
      if (s && s.setSeason(el.dataset.season)) this.pause();
    });
    this.on('[data-touchset]', 'click', () => this.touchSettings());
    this.on('[data-restart]', 'click', () => app.restartRace());
    this.on('[data-setup]', 'click', () => this.raceSetup(app.lastRaceConfig?.ctx?.mode || 'quick', true));
    this.on('[data-overview]', 'click', () => this.horizonIntro(true));
    this.on('[data-replay-tour]', 'click', () => {
      const hz = app.horizon;
      if (hz) { hz.prog.guide = 'new'; try { hz._guideStep('new'); } catch { /* guide state set; waypoint next drive */ } app.save(); }
      app.togglePause();
    });
    this.on('[data-photo]', 'click', () => app.openPhotoMode());
    this.on('[data-map]', 'click', () => { this.horizonMap(true); });
    this.on('[data-garage]', 'click', () => app.goToGarage());
    this.on('[data-quit]', 'click', () => app.quitRace());
    this.on('[data-quit-roam]', 'click', () => app.quitHorizon());
  }

  // ------------------------------------------------------------ Free Roam
  horizonIntro(fromPause = false) {
    const app = this.app, p = app.profile;
    const claimed = checkMilestones(p);
    if (claimed.length) setTimeout(() => this.toast(`Milestone: ${claimed.map(m => m.label).join(', ')} · +${claimed.reduce((a, m) => a + m.coins, 0).toLocaleString()} coins`), 50);
    const car = getCar(p.selected);
    const hz = p.horizon || {};
    const lv = levelForXp(hz.xp || 0);
    this.show(`
      <div class="panel">
        <div class="row between"><h2>Velocity Isle</h2><button class="small ghost" data-back>← Back</button></div>
        <p class="hz-intro">Your career is the island. Race drive-up events, take on the four championships at their venues, hunt speed traps, drift zones and bonus boards,
        and spend what you win on new cars at Velocity Motors in Velocity City and on upgrades at Festival HQ or the tuning shops.</p>
        ${this._walletBar()}
        <div class="grid-2">
          <div class="card">
            <h4>Your car: ${car.name}</h4>
            <div class="meta hz-car-desc">${car.desc}</div>
            <div class="rs-stats">${this._statBars(effectiveStats(car, p.upgrades[car.id] || {}))}</div>
            <div class="meta hz-car-meta" style="margin-top:6px">Buy cars at Velocity Motors in Velocity City · switch, paint and upgrade them at Festival HQ (or pause → Go to garage).</div>
          </div>
          <div class="card">
            <h4>Championships</h4>
            ${SERIES.map(s => {
              const st = seriesState(p, s.id), lock = seriesLock(p, s);
              const tag = lock ? `<span class="badge locked">${lock.level ? 'Level ' + s.level : 'Locked'}</span>`
                : st.complete ? `<span class="badge ${st.finalRank === 1 ? 'gold' : 'done'}">${st.finalRank === 1 ? '1st' : ORD(st.finalRank)}</span>`
                : st.event > 0 ? `<span class="badge">Round ${st.event + 1}/${s.events.length}</span>` : '<span class="badge">Open</span>';
              return `<div class="row between" style="padding:3px 0">${s.name}${tag}</div>`;
            }).join('')}
            <div class="meta hz-champ-meta" style="margin-top:6px">Level ${lv.level} · ${(hz.xp || 0).toLocaleString()} XP · ${(hz.discovered || []).length} places discovered · ${((hz.stats || {}).distance || 0).toFixed(1)} km driven</div>
            <div class="field kbd-only" style="margin-top:10px"><label>Controls</label>${this._controlChips(p.settings.p1Control || 'wasd', 'data-ctl="1"', 0)}</div>
            <div class="meta kbd-only"><kbd>M</kbd> map · <kbd>Enter</kbd> at a marker · <kbd>R</kbd> back to the road · <kbd>Esc</kbd> pause</div>
            <div class="meta" style="margin-top:6px">Championship field pace adjusts slightly to your recent results.</div>
          </div>
        </div>
        ${this._recordsCard()}
        <div class="row end" style="margin-top:18px">
          ${hz.pos ? '<button data-fresh>Start at Festival HQ</button>' : ''}
          <button class="primary" data-start style="min-width:240px">${fromPause ? 'Back to driving' : hz.pos ? 'Continue' : 'Drive'}</button>
        </div>
      </div>`, { title: 'Free Roam' });
    this.rerender = () => this.horizonIntro(fromPause);
    this.on('[data-back]', 'click', () => fromPause ? this.pause() : this.mainMenu());
    const setCtl = (id) => { p.settings.p1Control = id; if (app.setup) app.setup.players[0].control = id; app.save(); this.horizonIntro(fromPause); };
    this.on('[data-ctl].chip', 'click', (e, el) => setCtl(el.dataset.id));
    this.on('select[data-ctl]', 'change', (e, el) => setCtl(el.value));
    this.on('[data-fresh]', 'click', () => { p.horizon.pos = null; app.save(); this._launchHorizon(); });
    this.on('[data-start]', 'click', () => fromPause ? app.togglePause() : this._launchHorizon());
  }

  /** Lifetime records + milestone progress (the local leaderboard). */
  _recordsCard() {
    const p = this.app.profile, hz = p.horizon || {}, r = ensureRecords(p);
    const metrics = milestoneMetrics(p);
    const next = MILESTONES.find(m => !p.milestones.includes(m.id) && Number.isFinite(metrics[m.metric]));
    const row = (label, value) => `<div class="row between" style="padding:3px 0"><span class="meta">${label}</span><b>${value}</b></div>`;
    return `<div class="card" style="margin-top:16px">
      <h4>Records</h4>
      <div class="grid-2">
        <div>
          ${row('Best laps set', Object.keys(p.bestLaps || {}).length)}
          ${row('Best race totals set', Object.keys(r.bestRace).length)}
          ${row('Top speed', r.topSpeedKph ? `${Math.round(r.topSpeedKph)} km/h` : '—')}
          ${row('Longest drift', r.longestDriftM ? `${Math.round(r.longestDriftM)} m` : '—')}
          ${row('Distance driven', `${((hz.stats || {}).distance || 0).toFixed(1)} km`)}
          ${row('Clean laps', r.cleanLaps)}
        </div>
        <div>
          ${row('Race wins', (p.stats || {}).wins || 0)}
          ${row('Police escapes', r.escapes)}
          ${row('Missions completed', r.missions)}
          ${row('Near misses', r.nearMisses)}
          ${row('Bonus boards', `${(hz.boards || []).length} / 40`)}
          ${row('Hidden treasures', `${(hz.treasure || []).length} / 5`)}
        </div>
      </div>
      <div class="meta" style="margin-top:8px">Milestones ${p.milestones.length} / ${MILESTONES.length}${next ? ` · next: ${next.label} (+${next.coins.toLocaleString()} coins)` : ' · all claimed'}</div>
    </div>`;
  }

  _launchHorizon() {
    // AUD5-LOW-05: the skeleton has no Back button, so a rapid double-tap is
    // the only way to launch twice — drop the second tap outright. (main.js
    // startHorizon has the same guard as a backstop.)
    if (this._horizonLaunchPending) return;
    this._horizonLaunchPending = true;
    this.skeletonScreen('Free Roam');
    setTimeout(() => { this._horizonLaunchPending = false; this.app.startHorizon(); }, 60);
  }

  /** Full-screen world map: pan/zoom, GPS waypoints, fast travel and progress. */
  async horizonMap(fromPause = false) {
    const app = this.app;
    if (!app.horizon) return;
    const hz0 = app.horizon, token = this._screenGen;
    let WorldMap;
    try { ({ WorldMap } = await import('./worldmap.js')); }
    catch (e) { this.toast('The map could not load. Please try again.'); if (this._screenGen === token && !fromPause) app.closeMap(); return; }
    const hz = app.horizon;
    if (!hz || hz !== hz0 || app.race || this._screenGen !== token) return;   // stale: world/screen changed
    if (this.worldMap) this.worldMap.dispose();
    this.mapOpen = true;
    this.rerender = null;
    this.show('', { transparent: true, title: 'Map' });
    this.el.classList.add('fullbleed');
    try {
      this.worldMap = new WorldMap(this.el, {
        hz, app, fromPause,
        onClose: () => { this.worldMap = null; if (fromPause) { this.mapOpen = false; this.el.classList.remove('fullbleed'); this.pause(); } else app.closeMap(); },
      });
    } catch (e) {
      // A constructor throw (e.g. terrain OOM) must not strand a touch player
      // on a blank paused screen with no close button.
      console.warn('[map] could not build', e);
      this.worldMap = null; this.mapOpen = false; this.el.classList.remove('fullbleed');
      this.toast('The map could not load. Please try again.');
      if (fromPause) this.pause(); else app.closeMap();
    }
  }

  // ------------------------------------------------------------ Results
  results(results, ctx) {
    const app = this.app;
    // Gate 2 records/milestones/celebration, once per results array
    // (main.js hands each finished race's results here exactly once; the
    // WeakSet also stops a re-render double-paying the clean lap).
    let gate2 = null;
    this._resultsSeen = this._resultsSeen || new WeakSet();
    if (Array.isArray(results) && !this._resultsSeen.has(results)) {
      this._resultsSeen.add(results);
      const me = results.find(r => r.isPlayer && r.playerIndex === 0);
      if (me && ctx.mode !== 'split') {
        const paidMode = ctx.mode === 'career' || ctx.mode === 'horizon';
        gate2 = recordRaceResult(app.profile, {
          trackId: ctx.trackId, carId: ctx.carId, eventId: ctx.eventId,
          totalTime: me.finished ? me.time : null,
          cleanLap: !!me.cleanLap, payCleanLap: paidMode, topSpeedKph: me.topSpeedKph || 0,
        });
        gate2.milestones = [...(ctx.career?.milestones || []), ...checkMilestones(app.profile)];
        gate2.win = me.rank === 1;
        // Leaderboard stub: fire-and-forget, no-op without dashboard ids.
        try {
          if (gate2.bestRace) platform.submitScore('bestTotal', gate2.bestRace);
          if (ctx.eventId && gate2.newEventBest) platform.submitScore('eventBest', me.time);
        } catch { /* stub never breaks results */ }
        if (gate2.win || ctx.newBest || gate2.newBestRace || gate2.newEventBest || gate2.levelUp || ctx.career?.seriesComplete) {
          try { platform.happytime(); } catch { /* web no-op */ }
        }
        if (gate2.milestones.length || gate2.levelUp) { try { app.audio?.milestone(); } catch { /* audio not ready */ } }
        app.save();
      }
    }
    const winner = results[0];
    const top3 = results.slice(0, 3);
    const players = results.filter(r => r.isPlayer);
    const heading = ctx.mode === 'timetrial' ? 'Time Trial Complete'
      : players.length === 1 ? `${ORD(players[0].rank)} place`
      : players.length ? `${escapeHtml(players.sort((a, b) => a.rank - b.rank)[0].name)} wins the duel!` : 'Race complete';
    const bestOverall = Math.min(...results.filter(r => r.bestLap).map(r => r.bestLap));
    let careerHtml = '';
    if (ctx.career) {
      const c = ctx.career;
      careerHtml = `<div class="card" style="margin-top:14px">
        <h4>Championship update</h4>
        <div class="row" style="gap:24px">
          <div><div class="meta">Points earned</div><div style="font-size:24px;font-weight:800">+${c.pointsEarned}</div></div>
          <div><div class="meta">Prize money → wallet</div><div class="money" style="font-size:24px">+${money(c.money)}</div></div>
          ${c.championBonus ? `<div><div class="meta">Title bonus → wallet</div><div class="money" style="font-size:24px">+${money(c.championBonus)}</div></div>` : ''}
        </div>
        ${c.seriesComplete ? `<div class="notice" style="margin-top:10px">Series complete. You finished <b>${ORD(c.finalRank)}</b> overall.${c.unlocked ? ` <b>${c.unlocked.name}</b> unlocked!` : ''}</div>` : ''}
        ${this._standingsTable(ctx.seriesId, 6)}
      </div>`;
    }
    const rewardHtml = ctx.horizonReward ? `<div class="notice" style="margin-top:12px">Reward: <b class="money">+${money(ctx.horizonReward.credits)} → wallet</b> · <b>+${ctx.horizonReward.xp} XP</b></div>` : '';
    this.show(`
      <div class="panel results">
        <h1>${heading}</h1>
        <div class="tagline">${ctx.trackName} · ${ctx.stage ? 'point-to-point stage' : `${ctx.laps} lap${ctx.laps === 1 ? '' : 's'}`}${ctx.dynamic ? ' · dynamic AI' : ''}</div>
        <div class="results-main${ctx.mode === 'timetrial' ? ' no-podium' : ''}">
        ${ctx.mode !== 'timetrial' ? `<div class="podium">${top3.map(r => `<div class="step p${r.rank}"><div class="n">${r.rank}</div><div class="who"><span style="display:inline-block;width:9px;height:9px;border-radius:50%;background:${hex(r.color)};margin-right:5px"></span>${escapeHtml(r.name)}</div></div>`).join('')}</div>` : ''}
        <table>
          <tr><th>#</th><th>Driver</th><th class="num">Time</th><th class="num">${ctx.stage ? 'Stage time' : 'Best lap'}</th></tr>
          ${results.map(r => `<tr class="${r.isPlayer ? 'you' : ''}"><td>${r.rank}</td><td><span style="display:inline-block;width:10px;height:10px;border-radius:50%;background:${hex(r.color)};margin-right:8px"></span>${escapeHtml(r.name)}</td>
            <td class="num">${r.finished ? (r.rank === 1 || !winner.finished ? fmtTime(r.time) : '+' + (r.time - winner.time).toFixed(3)) : (r.stagePct !== null && r.stagePct !== undefined ? `${r.stagePct}% of stage` : `${r.laps}/${ctx.laps} laps`)}</td>
            <td class="num" style="${r.bestLap === bestOverall ? 'color:var(--accent-2);font-weight:700' : ''}">${fmtTime(r.bestLap)}</td></tr>`).join('')}
        </table>
        </div>
        ${ctx.newBest ? `<div class="notice" style="margin-top:12px">New personal best ${ctx.stage ? 'stage time' : 'lap'}: <b>${fmtTime(ctx.newBest)}</b>${ctx.ghostSaved ? ' · saved as your ghost' : ''}</div>` : ''}
        ${gate2 && gate2.bestRace ? `<div class="notice" style="margin-top:12px">${gate2.newBestRace ? 'New best total' : 'Best total'}: <b>${fmtTime(gate2.bestRace)}</b>${gate2.delta !== null && !gate2.newBestRace ? ` · this race ${gate2.delta <= 0 ? '-' : '+'}${Math.abs(gate2.delta).toFixed(1)}s` : gate2.delta !== null ? ` · ${Math.abs(gate2.delta).toFixed(1)}s faster` : ''}</div>` : ''}
        ${gate2 && gate2.cleanLapCoins ? `<div class="notice" style="margin-top:12px">Clean lap: <b class="money">+${money(gate2.cleanLapCoins)} → wallet</b> · <b>+${gate2.cleanLapXp} XP</b>${gate2.levelUp ? ` · Level ${gate2.levelUp}!` : ''}</div>` : ''}
        ${gate2 && gate2.milestones.length ? gate2.milestones.map(m => `<div class="notice" style="margin-top:12px">Milestone: <b>${m.label}</b> · <b class="money">+${money(m.coins)} → wallet</b></div>`).join('') : ''}
        ${rewardHtml}
        ${careerHtml}
        <div class="row end" style="margin-top:18px">
          ${ctx.mode !== 'career' ? '<button data-retry>Race again</button>' : ''}
          ${['quick', 'timetrial', 'split'].includes(ctx.mode) ? '<button data-setup>Change setup</button>' : ''}
          <button class="primary" data-continue>${ctx.mode === 'horizon' || (ctx.mode === 'career' && app.horizon) ? 'Back to the island' : ctx.mode === 'career' ? 'Continue' : 'Main menu'}</button>
        </div>
      </div>`, { title: 'Results' });
    this.on('[data-retry]', 'click', () => app.restartRace());
    this.on('[data-setup]', 'click', () => this.raceSetup(ctx.mode, false, true));
    this.on('[data-continue]', 'click', () => app.leaveRace(ctx.mode === 'career' ? 'career' : ctx.mode === 'horizon' ? 'horizon' : 'menu'));
  }
}
