// Free Roam HUD: speed, radar minimap with its compass bezel, waypoint, event prompt,
// live drift/speed-zone score, XP, and popups/toasts for skills and discoveries.
import { levelForXp, CITY } from './worlddef.js';
import { escapeHtml } from './util.js';
import { terrainLayer, MAP_EXTENT, ROAD_STYLE, ROUTE_COLOR, MARKER_COLORS, drawMarkerIcon, drawPin, drawPlayerArrow, drawPropFootprints, rr } from './worldmap.js';
import { checkMilestones, bumpRecord, ensureRecords, liveSettings } from './career.js';
import { platform } from './platform/index.js';

const RADAR_NEAR = 320, RADAR_FAR = 680;   // metres shown top to bottom, standing still → flat out
const RADAR_KINDS = ['dirt', 'lane', 'street', 'road', 'highway'];
const RADAR_PASSES = ['casing', 'fill'];
const RADAR_ROAD_W = { highway: 20, road: 14, street: 13, lane: 10, dirt: 9 };
const COMPASS = [['N', 0, -1], ['E', 1, 0], ['S', 0, 1], ['W', -1, 0]];   // unit dirs, scaled in _drawBezel

export class HorizonHUD {
  constructor(hz) {
    this.hz = hz;
    this.layer = document.getElementById('hud-layer');
    this.center = document.getElementById('hud-center');
    this.divider = document.getElementById('hud-divider');
    this.el = document.getElementById('hud-0');
    this.other = document.getElementById('hud-1');
    this.live = null;
    this.msgTimer = 0;
    this._popupQueue = [];   // FIFO, max 3 pending (Gate 2)
    this._popupCurrent = null;
    this._gate2T = 0;        // 1 s cadence: milestones / records / siren
    this.regionTimer = 0;
    this._injectHudCss();
    this.show();
  }

  // Portrait phones: the speed + bars block sat mid-screen above the pedals
  // and blocked the road ahead. Shrink it and move it under the radar, top
  // left, so the centre of the screen is clear. Injected here (not style.css)
  // so it stays with the HUD it positions.
  _injectHudCss() {
    if (document.getElementById('hz-hudpos-css')) return;
    const st = document.createElement('style');
    st.id = 'hz-hudpos-css';
    st.textContent = `
@media (orientation: portrait) {
  body.touch-ui .hud.hz .bottom-right { left: var(--hud-l, 12px); right: auto; bottom: auto; top: 134px; transform: none; text-align: left; }
  body.touch-ui .hud.hz .speed { font-size: 30px; }
  body.touch-ui .hud.hz .speed small { font-size: 11px; }
  body.touch-ui .hud.hz .gear-bar, body.touch-ui .hud.hz .nitro-bar, body.touch-ui .hud.hz .fuel-bar, body.touch-ui .hud.hz .dmg-bar { width: 150px; margin-left: 0; height: 4px; }
  body.touch-ui .hud.hz .gear-bar { height: 6px; }
}
@media (orientation: portrait) and (max-width: 380px) {
  body.touch-ui .hud.hz .bottom-right { top: 122px; }
}`;
    document.head.appendChild(st);
  }

  show() {
    this.layer.classList.remove('hidden');
    this.other.classList.add('hidden');
    this.divider.className = 'hidden';
    this.el.className = 'hud hz';
    this.el.classList.remove('hidden');
    this.el.innerHTML = `
      <div class="hz-top-left">
        <div class="hz-mode">VELOCITY ISLE</div>
        <div class="hz-region">Velocity Isle</div>
        <div class="hz-road"></div>
      </div>
      <div class="hz-top-right">
        <div class="hz-level">LEVEL <b>1</b></div>
        <div class="hz-xpbar"><i style="width:0%"></i></div>
        <div class="hz-xptext">0 / 1,500 XP</div>
        <div class="hz-wallet"><span>WALLET</span><b class="hz-money">0 coins</b><i class="hz-gain"></i></div>
      </div>
      <div class="bottom-right hz-br">
        <div class="speed"><b>0</b><small>km/h</small></div>
        <div class="gear-bar"><i style="width:0%"></i></div>
        <div class="nitro-bar"><i style="width:100%"></i></div>
        <div class="fuel-bar"><i style="width:100%"></i></div>
        <div class="dmg-bar"><i style="width:0%"></i></div>
        <div class="wanted-bar"></div>
      </div>
      <div class="hz-radarbox"><canvas class="hz-radar"></canvas><div class="hz-radarcap"><b class="hz-capregion"></b><span class="hz-caproad"></span></div></div>
      <div class="hz-waypoint hidden"><span class="turn"></span><div><div class="instr"></div><div class="info"><b></b> · <span class="name"></span></div></div></div>
      <div class="hz-prompt hidden"></div>
      <div class="hz-guide hidden"><div><b></b><span></span></div><button class="small ghost">Skip tour</button></div>
      <div class="hz-live hidden"><div class="label"></div><div class="score"></div></div>
      <div class="msg"><span class="main"></span><span class="sub"></span></div>
      <div class="hz-toasts"></div>
      <div class="hz-hint"><kbd>M</kbd> map · tap the radar for the map · <kbd>N</kbd> nitro · <kbd>Enter</kbd> at a marker · <kbd>R</kbd> back to road · <kbd>Esc</kbd> pause</div>`;
    // Touch and mouse: tapping the prompt starts the event, tapping the radar opens the map.
    this.el.querySelector('.hz-prompt').addEventListener('click', () => { if (!this.hz.paused && !this.hz.suspended && this.hz.prompt && this.hz.promptCooldown <= 0) this.hz.onEvent(this.hz.prompt); });
    this.el.querySelector('.hz-radarbox').addEventListener('click', () => { if (!this.hz.paused && !this.hz.suspended) this.hz.requestMap = true; });
    this.el.querySelector('.hz-guide button').addEventListener('click', () => this.hz.skipGuide());
    const q = (s) => this.el.querySelector(s);
    this.q = {
      region: q('.hz-region'), road: q('.hz-road'), capRegion: q('.hz-capregion'), capRoad: q('.hz-caproad'), level: q('.hz-level b'), xp: q('.hz-xpbar i'), money: q('.hz-money'),
      speed: q('.speed b'), bar: q('.gear-bar i'), nitro: q('.nitro-bar i'), nitroBar: q('.nitro-bar'), fuel: q('.fuel-bar i'), dmg: q('.dmg-bar i'), wanted: q('.wanted-bar'), radar: q('.hz-radar'), wp: q('.hz-waypoint'), wpTurn: q('.hz-waypoint .turn'), wpInstr: q('.hz-waypoint .instr'), wpDist: q('.hz-waypoint .info b'), wpName: q('.hz-waypoint .name'),
      prompt: q('.hz-prompt'), live: q('.hz-live'), liveLabel: q('.hz-live .label'), liveScore: q('.hz-live .score'),
      msg: q('.msg'), msgMain: q('.msg .main'), msgSub: q('.msg .sub'), toasts: q('.hz-toasts'),
      topRight: q('.hz-top-right'), xptext: q('.hz-xptext'), guide: q('.hz-guide'), guideTitle: q('.hz-guide b'), guideText: q('.hz-guide span'), gain: q('.hz-gain'),
    };
    this.regionTimer = 0;
    this._popupQueue = []; this._popupCurrent = null; this.msgTimer = 0;
    document.documentElement.style.setProperty('--hud-scale', String(liveSettings().hudScale || 1));
    this._domCache = {};   // fresh DOM defaults must not match stale cached values (G2)
    this.quiet = undefined;   // fresh top-right has no 'quiet' class yet
  }

  hide() { this.layer.classList.add('hidden'); try { this.hz.audio?.setSiren(false); } catch { /* no audio yet */ } }
  layout() { /* single viewport */ }

  /**
   * Popup queue (Gate 2): FIFO, max 3 pending, 2.2 s each. Identical
   * consecutive popups coalesce; when full, a high-priority popup
   * (milestone / level) drops the oldest ordinary one instead of being
   * lost, and an ordinary one is dropped. Replaces the single slot that
   * overwrote back-to-back rewards (and the level-up delay workaround's
   * reason to exist; that timer lives in horizon.js, outside this file).
   */
  popup(main, sub = '') {
    const item = { main: String(main), sub: String(sub || '') };
    const high = /^(MILESTONE|LEVEL )/.test(item.main);
    const last = this._popupQueue[this._popupQueue.length - 1] || this._popupCurrent;
    if (last && last.main === item.main && last.sub === item.sub) return;
    if (!this._popupCurrent) { this._showPopup(item); return; }
    if (this._popupQueue.length >= 3) {
      if (!high) return;
      const i = this._popupQueue.findIndex(q => !/^(MILESTONE|LEVEL )/.test(q.main));
      if (i < 0) return;
      this._popupQueue.splice(i, 1);
    }
    this._popupQueue.push(item);
  }
  _showPopup(item) {
    this._popupCurrent = item;
    this.q.msgMain.textContent = item.main; this.q.msgSub.textContent = item.sub;
    this.q.msg.classList.add('show');
    this.msgTimer = 2.2;
    // One celebration path: milestone/level popups sting + happytime here,
    // whoever queued them (systems, horizon, this HUD).
    if (/^(MILESTONE|LEVEL )/.test(item.main)) {
      try { this.hz.audio?.milestone(); } catch { /* audio not ready */ }
      try { platform.happytime(); } catch { /* web no-op */ }
    }
  }
  _advancePopup(dt) {
    if (this.msgTimer > 0) {
      this.msgTimer -= dt;
      if (this.msgTimer <= 0) {
        const next = this._popupQueue.shift();
        if (next) this._showPopup(next);
        else { this._popupCurrent = null; this.q.msg.classList.remove('show'); }
      }
    }
  }
  /** Present claimed milestones through the queue (sting/happytime on show). */
  presentMilestones(claimed) {
    for (const m of claimed || []) this.popup('MILESTONE', `${m.label} · +${m.coins.toLocaleString()} coins`);
  }

  toast(text) {
    // Near misses are counted where they are announced (horizon.nearMiss
    // toasts this exact line): lifetime counter + milestone check.
    if (text === 'NEAR MISS +40 XP' && this.hz.profile) {
      bumpRecord(this.hz.profile, 'nearMisses');
      // no save here: a milestone claim saves, otherwise horizon's periodic
      // saveState persists the counter with the rest of the profile
      this.presentMilestones(checkMilestones(this.hz.profile, { markers: this.hz.world?.markers?.length }));
    }
    const t = document.createElement('div');
    t.className = 'hz-toast'; t.textContent = text;
    this.q.toasts.appendChild(t);
    while (this.q.toasts.children.length > 4) this.q.toasts.firstChild.remove();
    setTimeout(() => t.classList.add('out'), 1800);
    setTimeout(() => t.remove(), 2300);
  }

  update(dt) {
    const hz = this.hz, car = hz.car, W = hz.world;
    const q = this.q;
    const cache = this._domCache || (this._domCache = {});
    const setText = (k, el, v) => { if (cache[k] !== v) { cache[k] = v; el.textContent = v; } };
    const setWidth = (k, el, v) => { const w = Math.round(v); if (cache[k] !== w) { cache[k] = w; el.style.width = `${w}%`; } };
    const kmh = Math.round(car.speed * 3.6);
    setText('speed', q.speed, kmh);
    setWidth('bar', q.bar, Math.min(100, (car.speed / car.stats.maxSpeed) * 100));
    // nitro meter, under the speed bar: drains while boosting, refills after;
    // below the re-arm level the bar and the touch button go dim
    setWidth('nitro', q.nitro, car.nitro * 100);
    const nitroEmpty = car.nitro < 0.25;
    if (cache.nitroEmpty !== nitroEmpty) { cache.nitroEmpty = nitroEmpty; q.nitroBar.classList.toggle('empty', nitroEmpty); if (hz.input) hz.input.setNitroEmpty(nitroEmpty); }
    // fuel / damage / wanted bars (systems module): fuel drains as you drive,
    // damage rises on crashes, wanted shows the police level (1-5 stars)
    let hudData = null;
    if (hz.systems && q.fuel) {
      const d = hudData = hz.systems.getHudData();   // once per frame; radar reuses it (G6)
      setWidth('fuel', q.fuel, d.fuel);
      setWidth('dmg', q.dmg, d.damage);
      const wanted = Math.max(0, Math.min(5, Math.round(d.wanted) || 0));
      const pursuitLabel = d.pursuit && d.pursuit.label ? ` · ${d.pursuit.label}` : '';
      setText('wanted', q.wanted, wanted ? `WANTED ${'★'.repeat(wanted)}${pursuitLabel}` : '');
    }

    this.regionTimer -= dt;
    if (this.regionTimer <= 0) {
      this.regionTimer = 0.5;
      const reg = W.regionAt(car.pos.x, car.pos.z);
      // the region line names the zone the player is in (master layout);
      // outside every zone it falls back to the terrain region name
      const zone = W.zoneAt ? W.zoneAt(car.pos.x, car.pos.z) : null;
      const zoneName = zone ? zone.name : reg.name;
      q.region.textContent = q.capRegion.textContent = zoneName;
      const s = W.samples[car.trackIdx];
      const onRoad = Math.abs(W.lateral(car.pos, car.trackIdx)) < s.hw + 3;
      const roadName = onRoad ? W.roadOf(car.trackIdx).name : (car.offroad ? 'off-road' : '');
      q.road.textContent = roadName;
      // the radar caption is one line: when the road and the region share a
      // name (Frostpeak Pass on Frostpeak Pass) print it once, not twice
      q.capRoad.textContent = roadName === zoneName ? '' : roadName;
      const lv = levelForXp(hz.prog.xp);
      q.level.textContent = lv.level;
      q.xp.style.width = `${lv.need > 0 ? Math.round((lv.into / lv.need) * 100) : 100}%`;
      q.xptext.textContent = lv.need > 0 ? `${Math.round(lv.into).toLocaleString()} / ${lv.need.toLocaleString()} XP to level ${lv.level + 1}` : 'Max level';
      q.money.textContent = `${Math.round(hz.profile.money).toLocaleString()} coins`;
      // the guide banner, with the controls/police/fuel teaching the tour
      // itself never gave (Gate 2, appended here per guide step)
      const g0 = hz.guideText();
      let g = g0;
      if (g0) {
        const touch = hz.input?.isTouchDevice;
        const step = hz.prog.guide;
        const extra = step === 'new' || step === 'moved'
          ? (touch ? 'Steer with the left thumb, GAS/BRAKE/DRIFT on the right, nitro above DRIFT. The reset button puts you back on the road.'
                   : 'Drive with W A S D, Shift drifts, N is nitro, R resets to the road, M opens the map.')
          : step === 'event'
            ? 'Watch the fuel bar: petrol stations refill it. Speeding past cameras and hitting traffic raises police heat; stay out of sight to lose them.'
            : step === 'race'
              ? 'Missions and events pay coins to the same wallet. If police heat rises, break line of sight and stay hidden until it falls.'
              : '';
        if (extra) g = { title: g0.title, text: `${g0.text} ${extra}` };
      }
      q.guide.classList.toggle('hidden', !g);
      if (g && (q.guideTitle.textContent !== g.title || q.guideText.textContent !== g.text)) { q.guideTitle.textContent = g.title; q.guideText.textContent = g.text; }
    }
    // a "+N coins" pop beside the wallet whenever money comes in
    const money = Math.round(hz.profile.money);
    if (this.lastMoney !== undefined && money > this.lastMoney) {
      q.gain.textContent = `+${(money - this.lastMoney).toLocaleString()} coins → wallet`;
      q.gain.classList.remove('pop'); void q.gain.offsetWidth; q.gain.classList.add('pop');
      q.money.textContent = `${money.toLocaleString()} coins`;
    }
    this.lastMoney = money;

    // Level and wallet step back while you drive and come forward when they change, when you slow
    // down or at a marker: at speed the road gets the attention.
    const xp = Math.round(hz.prog.xp);
    if (xp !== this.lastXp || money !== this.lastMoneyShown || car.speed < 8 || hz.prompt) this.quietIn = 4;
    this.lastXp = xp; this.lastMoneyShown = money;
    this.quietIn = (this.quietIn ?? 4) - dt;
    const quiet = this.quietIn <= 0;
    if (quiet !== this.quiet) { this.quiet = quiet; q.topRight.classList.toggle('quiet', quiet); }

    // Waypoint: turn-by-turn from the GPS route
    if (hz.waypoint) {
      const fmt = (d) => d >= 1000 ? `${(d / 1000).toFixed(1)} km` : `${Math.round(d / 10) * 10} m`;
      const g = hz.routeGuide();
      const total = hz.route ? hz.route.length : Math.hypot(hz.waypoint.x - car.pos.x, hz.waypoint.z - car.pos.z);
      q.wp.classList.remove('hidden');
      const turn = g ? g.turn : 'ahead';
      if (cache.wpTurn !== turn) { cache.wpTurn = turn; q.wpTurn.className = `turn t-${turn}`; q.wpTurn.textContent = { left: '↰', right: '↱', ahead: '↑', back: '↶', arrive: '◎' }[turn]; }
      setText('wpInstr', q.wpInstr, g ? (g.dist > 0 && turn !== 'back' ? `${g.text} · ${fmt(g.dist)}` : g.text) : 'Head to the waypoint');
      setText('wpDist', q.wpDist, fmt(total));
      setText('wpName', q.wpName, hz.waypoint.kind === 'custom' ? 'Waypoint' : hz.waypoint.name);
    } else q.wp.classList.add('hidden');

    // Prompt at an event ring, a championship venue or a garage pad
    if (hz.prompt) {
      const e = hz.prompt;
      q.prompt.classList.remove('hidden');
      // on a touch screen the prompt itself is the button
      const touch = document.body.classList.contains('touch-ui');
      // Cache the built HTML keyed by everything it can show (W4-7): prompt,
      // touch wording, XP (series level lock), event best, series progress.
      // seriesStatus/escaping then run only when one of those changes, not
      // every frame the prompt is up. _domCache resets in show() with the DOM.
      // all series progress, not just this one: a lock can depend on the required series
      const ssSig = e.kind === 'series'
        ? Object.entries(hz.profile.series || {}).map(([k, v]) => `${k}:${v.event}/${v.complete ? 1 : 0}/${v.finalRank ?? ''}`).join(',')
        : '';
      const promptKey = `${e.id}|${touch ? 1 : 0}|${hz.prog.xp}|${hz.prog.events[e.id] || ''}|${ssSig}`;
      if (cache.promptKey !== promptKey) {
      cache.promptKey = promptKey;
      const key = touch ? '<kbd class="tap">Tap</kbd>' : '<kbd>Enter</kbd>';
      let html;
      if (e.kind === 'garage') html = e.type === 'dealer' ? `${key} Browse cars at <b>${escapeHtml(e.name)}</b> · buy and drive away`
        : e.type === 'tuning' ? `${key} Upgrade your car at <b>${escapeHtml(e.name)}</b>`
        : `${key} Open the garage at <b>${escapeHtml(e.name)}</b> · switch car, paint, upgrade`;
      else if (e.kind === 'series') {
        const st = hz.seriesStatus(e.series);
        html = st.locked ? `<b>${escapeHtml(e.name)}</b> · ${escapeHtml(st.text.replace('Locked: ', ''))} <span class="meta">(${touch ? 'tap' : 'Enter'} for details)</span>`
          : `${key} <b>${escapeHtml(e.name)}</b> · ${escapeHtml(st.text)}${st.next ? ` · next: ${escapeHtml(st.nextName || '')}` : ''}`;
      } else html = `${key} Start <b>${escapeHtml(e.name)}</b> · ${e.track.kind === 'stage' ? 'point-to-point stage' : `${e.laps} laps`} · ${e.ai} rivals${hz.prog.events[e.id] ? ` · best P${hz.prog.events[e.id]}` : ''}`;
      if (cache.promptHtml !== html) { cache.promptHtml = html; q.prompt.innerHTML = html; }
      }
    } else q.prompt.classList.add('hidden');
    this.el.classList.toggle('has-prompt', !!hz.prompt);
    this.el.classList.toggle('has-zone', !!this.live || q.msg.classList.contains('show'));

    // Live zone score
    if (this.live) { q.live.classList.remove('hidden'); setText('liveLabel', q.liveLabel, this.live.label); setText('liveScore', q.liveScore, this.live.value); }
    else q.live.classList.add('hidden');

    this._advancePopup(dt);
    this._gate2Update(dt, car, hudData);

    this._drawRadar(car, hudData);
  }

  /**
   * Gate 2 free-roam hooks, driven from the HUD update (horizon.js is not
   * this module): milestone checks with live totals, top-speed/longest-drift
   * records, free-roam drift XP (capped), police siren, shake toggle.
   */
  _gate2Update(dt, car, hudData) {
    const hz = this.hz;
    if (liveSettings().shake === false && hz.camera) hz.camera.userData.shake = 0;
    // Siren: only during pursuit, gain by nearest unit distance.
    try {
      const wanted = hz.systems?.wanted || 0;
      if (wanted >= 1 && hz.audio) {
        let nearest = 240;
        for (const m of hudData?.policeMarkers || []) nearest = Math.min(nearest, Math.hypot(m.x - car.pos.x, m.z - car.pos.z));
        hz.audio.setSiren(true, nearest);
      } else if (hz.audio?.sirenOn) hz.audio.setSiren(false);
    } catch { /* audio/systems not ready */ }
    // Free-roam drift chain (outside drift zones): same scoring as zones,
    // every 1,000 pts in one continuous drift = +25 XP, cap 200 XP/minute.
    if (car.drifting && !hz.drift) {
      this._driftScore = (this._driftScore || 0) + Math.abs(car.vr || 0) * car.speed * dt * 2.2 * (1 + car.speed / 60);
      this._driftDist = (this._driftDist || 0) + car.speed * dt;
      while (this._driftScore >= 1000) {
        this._driftScore -= 1000;
        const now = performance.now();
        if (!this._driftXpWindow || now - this._driftXpWindow > 60000) { this._driftXpWindow = now; this._driftXpPaid = 0; }
        if ((this._driftXpPaid || 0) < 200) { this._driftXpPaid = (this._driftXpPaid || 0) + 25; hz.addXp(25); }
      }
    } else if (this._driftDist) {
      const r = ensureRecords(hz.profile);
      if (this._driftDist > r.longestDriftM) r.longestDriftM = Math.round(this._driftDist); // persisted by horizon saveState
      this._driftScore = 0; this._driftDist = 0;
    }
    // 1 s cadence: top speed record + milestone sweep (distance, boards,
    // treasures, discovery, wins) with the live marker total.
    this._gate2T -= dt;
    if (this._gate2T <= 0) {
      this._gate2T = 1;
      const kph = Math.round(car.speed * 3.6);
      const r = ensureRecords(hz.profile);
      if (kph > r.topSpeedKph && kph <= 600) r.topSpeedKph = kph; // persisted by horizon saveState
      this.presentMilestones(checkMilestones(hz.profile, { markers: hz.world?.markers?.length }));
    }
  }

  /** GTA-style radar: heading-up terrain, roads by class, the GPS route, and markers clamped to the edge. */
  _drawRadar(car, hudData = null) {
    const c = this.q.radar, hz = this.hz, W = hz.world;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const cw = c.clientWidth || 210, ch = c.clientHeight || 210;
    if (c.width !== Math.round(cw * dpr) || c.height !== Math.round(ch * dpr)) { c.width = Math.round(cw * dpr); c.height = Math.round(ch * dpr); }
    const ctx = c.getContext('2d');
    if (!this.terrain) this.terrain = terrainLayer(W);
    // zoom out with speed so there is time to read the junction coming up
    this.radarSpan = (this.radarSpan || RADAR_NEAR) + ((RADAR_NEAR + (RADAR_FAR - RADAR_NEAR) * Math.min(1, car.speed / 55)) - (this.radarSpan || RADAR_NEAR)) * 0.04;
    const sc = ch / this.radarSpan;
    // round radar: the car sits well below the middle, so about twice as much road shows ahead
    // as behind (1.38 R ahead, 0.62 R behind)
    const R = Math.min(cw, ch) / 2 - 1;
    const ring = this._ring || (this._ring = { ox: 0, oy: 0, R: 0 });
    ring.ox = cw / 2; ring.oy = ch / 2; ring.R = R;
    const cx = cw / 2, cy = ch / 2 + R * 0.38;
    const th = car.heading + Math.PI, cos = Math.cos(th), sin = Math.sin(th);
    const pt = this._pt || (this._pt = { x: 0, y: 0 });   // scratch: every caller uses the point before the next toR call
    const toR = (x, z) => { const dx = x - car.pos.x, dz = z - car.pos.z; pt.x = cx + (dx * cos - dz * sin) * sc; pt.y = cy + (dx * sin + dz * cos) * sc; return pt; };
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cw, ch);
    ctx.save();
    ctx.beginPath(); ctx.arc(cw / 2, ch / 2, R, 0, Math.PI * 2); ctx.clip();
    ctx.fillStyle = 'rgb(38,104,168)'; ctx.fillRect(0, 0, cw, ch);
    // world layer
    ctx.save();
    ctx.translate(cx, cy); ctx.rotate(th); ctx.scale(sc, sc); ctx.translate(-car.pos.x, -car.pos.z);
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(this.terrain, -MAP_EXTENT, -MAP_EXTENT, MAP_EXTENT * 2, MAP_EXTENT * 2);
    const reach = this.radarSpan * 0.95;
    if (Math.abs(car.pos.x - CITY.cx) < 900 && Math.abs(car.pos.z - CITY.cz) < 900) {
      for (const b of W.buildings) {
        if (Math.abs(b.x - car.pos.x) > reach || Math.abs(b.z - car.pos.z) > reach) continue;
        ctx.save(); ctx.translate(b.x, b.z); ctx.rotate(-b.rot);
        ctx.fillStyle = '#a9adb8'; ctx.fillRect(-b.hw, -b.hd, b.w, b.d);
        ctx.restore();
      }
    }
    drawPropFootprints(ctx, W.props, { x0: car.pos.x - reach, z0: car.pos.z - reach, x1: car.pos.x + reach, z1: car.pos.z + reach }, sc);
    // roads from the grid cells in reach, batched by class
    const cell = W.cell, CR = Math.ceil(reach / cell);
    const gx = Math.floor(car.pos.x / cell), gz = Math.floor(car.pos.z / cell);
    const segs = this._segs || (this._segs = Object.fromEntries(RADAR_KINDS.map(k => [k, []])));
    for (const k of RADAR_KINDS) segs[k].length = 0;
    for (let dx = -CR; dx <= CR; dx++) for (let dz = -CR; dz <= CR; dz++) {
      const list = W.grid.get(W._cellKey(gx + dx, gz + dz));   // numeric keys (world.js _cellKey); a string key never hits (G1)
      if (!list) continue;
      for (const i of list) {
        const s = W.samples[i];
        if (s.li % 2) continue;
        const road = W.roads[s.road];
        const j = W.roadWrap(road, i + 2);
        if (j < 0) continue;
        if (segs[road.kind]) segs[road.kind].push(s.p, W.samples[j].p);
      }
    }
    ctx.lineCap = 'round';
    for (const pass of RADAR_PASSES) for (const kind of RADAR_KINDS) {
      const list = segs[kind];
      if (!list.length) continue;
      const st = ROAD_STYLE[kind];
      const wpx = Math.max(st.min * 1.2, RADAR_ROAD_W[kind] * sc);
      ctx.lineWidth = (pass === 'casing' ? wpx + 2.4 : wpx) / sc;
      ctx.strokeStyle = pass === 'casing' ? st.casing : st.fill;
      ctx.beginPath();
      for (let k = 0; k < list.length; k += 2) { ctx.moveTo(list[k].x, list[k].z); ctx.lineTo(list[k + 1].x, list[k + 1].z); }
      ctx.stroke();
    }
    // GPS route
    if (hz.routeIdx && hz.routeIdx.length > 1) {
      ctx.lineJoin = 'round';
      ctx.beginPath();
      let pen = false;
      for (const i of hz.routeIdx) {
        const smp = W.samples[i];
        if (!smp) { pen = false; continue; }   // stale index after a world rebuild
        const p = smp.p;
        const near = Math.abs(p.x - car.pos.x) < reach * 1.3 && Math.abs(p.z - car.pos.z) < reach * 1.3;
        if (!near) { pen = false; continue; }
        if (pen) ctx.lineTo(p.x, p.z); else { ctx.moveTo(p.x, p.z); pen = true; }
      }
      ctx.strokeStyle = 'rgba(30,8,48,0.7)'; ctx.lineWidth = 8.5 / sc; ctx.stroke();
      ctx.strokeStyle = ROUTE_COLOR; ctx.lineWidth = 5.5 / sc; ctx.stroke();
    }
    ctx.restore();

    // markers (screen space so icons stay upright)
    const inset = 12;
    const inside = (p, m = 0) => Math.hypot(p.x - cw / 2, p.y - ch / 2) < R - m;
    for (const b of W.boards) {
      if (!hz.boardMeshes.has(b.id)) continue;
      if (Math.abs(b.x - car.pos.x) > reach || Math.abs(b.z - car.pos.z) > reach) continue;
      const p = toR(b.x, b.z);
      if (inside(p, 4)) drawMarkerIcon(ctx, p.x, p.y, b, { noShadow: true }, 5);
    }
    for (const t of hz.traffic.cars) {
      if (Math.abs(t.pos.x - car.pos.x) > reach || Math.abs(t.pos.z - car.pos.z) > reach) continue;
      const p = toR(t.pos.x, t.pos.z);
      if (!inside(p)) continue;
      ctx.fillStyle = 'rgba(255,255,255,0.95)'; ctx.strokeStyle = 'rgba(0,0,0,0.6)'; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.arc(p.x, p.y, 2.6, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    }
    if (!this._discSet || this._discSrc !== hz.prog.discovered || this._discLen !== hz.prog.discovered.length) { this._discSrc = hz.prog.discovered; this._discLen = hz.prog.discovered.length; this._discSet = new Set(hz.prog.discovered); }
    for (const m of W.markers) {
      const dx = m.x - car.pos.x, dz = m.z - car.pos.z;
      if (Math.abs(dx) > this.radarSpan * 1.6 || Math.abs(dz) > this.radarSpan * 1.6) continue;
      const p = toR(m.x, m.z);
      const done = m.kind === 'event' ? !!hz.prog.events[m.id] : false;
      if (inside(p, 6)) drawMarkerIcon(ctx, p.x, p.y, m, { done, locked: m.kind !== 'hub' && !this._discSet.has(m.id), noShadow: true }, 7.5);
      else if (m.kind === 'event' || m.kind === 'hub' || m.kind === 'series' || m.kind === 'garage') {
        const d = Math.hypot(dx, dz);
        if (d < this.radarSpan * 1.6) { const e = this._edge(cx, cy, p, inset); ctx.globalAlpha = 0.75; drawMarkerIcon(ctx, e.x, e.y, m, { noShadow: true }, 5.5); ctx.globalAlpha = 1; }
      }
    }
    // waypoint: pin, or clamped to the edge with its distance
    if (hz.waypoint) {
      const wp = hz.waypoint, p = toR(wp.x, wp.z);
      if (inside(p, 8)) drawPin(ctx, p.x, p.y, 6, MARKER_COLORS.custom);
      else {
        const e = this._edge(cx, cy, p, inset + 2);
        ctx.fillStyle = MARKER_COLORS.custom; ctx.strokeStyle = '#2a2000'; ctx.lineWidth = 1.5;
        ctx.beginPath(); ctx.arc(e.x, e.y, 6.5, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
        ctx.fillStyle = '#2a2000'; ctx.beginPath(); ctx.arc(e.x, e.y, 2.4, 0, Math.PI * 2); ctx.fill();
      }
    }
    // police pursuit markers: units (red/blue dots), helicopter (ringed H),
    // roadblock (orange bar) — clamped to the radar edge when out of range
    if (hz.systems && hz.systems.wanted > 0) {
      const d = hudData || hz.systems.getHudData();
      const dot = (x, z, draw) => {
        const p = toR(x, z);
        draw(inside(p, 8) ? p : this._edge(cx, cy, p, inset));
      };
      for (const m of d.policeMarkers || []) dot(m.x, m.z, (p) => {
        ctx.fillStyle = '#2244ff'; ctx.strokeStyle = '#ff2222'; ctx.lineWidth = 1.6;
        ctx.beginPath(); ctx.arc(p.x, p.y, 4, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      });
      if (d.heliMarker) dot(d.heliMarker.x, d.heliMarker.z, (p) => {
        ctx.fillStyle = d.heliMarker.tracking ? '#ff2222' : 'rgba(120,120,120,0.9)';
        ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.2;
        ctx.beginPath(); ctx.arc(p.x, p.y, 6, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
        ctx.fillStyle = '#fff'; ctx.font = '900 8px Segoe UI, Arial';
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText('H', p.x, p.y + 0.5);
      });
      if (d.roadblockMarker) dot(d.roadblockMarker.x, d.roadblockMarker.z, (p) => {
        ctx.fillStyle = '#ff7722'; ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.2;
        ctx.fillRect(p.x - 7, p.y - 2.5, 14, 5); ctx.strokeRect(p.x - 7, p.y - 2.5, 14, 5);
      });
    }
    drawPlayerArrow(ctx, cx, cy, 0, 8);
    ctx.restore();
    ctx.strokeStyle = 'rgba(255,255,255,0.6)'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(cw / 2, ch / 2, R, 0, Math.PI * 2); ctx.stroke();
    this._drawBezel(ctx, car, toR, cx, cy, cw, ch);
  }

  /** The compass, built into the radar like the open-world games do it: N / E / S / W ride the ring
   * as the radar turns, and a heading readout ("NW 315°") sits on the rim as a tab at the top. A rim letter that
   * would sit under the readout is left out: the readout already says it. */
  _drawBezel(ctx, car, toR, cx, cy, cw, ch) {
    const small = ch < 150;
    const r = small ? 6.5 : 8;
    const font = (px) => `900 ${px}px Segoe UI, Arial`;
    // compass bearing: 0° north (-z), 90° east (+x)
    const bearing = ((180 - car.heading * 180 / Math.PI) % 360 + 360) % 360;
    const card = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round(bearing / 45) % 8];
    const label = `${card} ${String(Math.round(bearing) % 360).padStart(3, '0')}°`;
    ctx.font = font(small ? 9 : 11);
    const tw = ctx.measureText(label).width + (small ? 12 : 16), th = small ? 15 : 19;
    const tx = cw / 2 - tw / 2, ty = 0;   // a tab sitting on the rim
    const D = 10000;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    for (const [l, ux, uz] of COMPASS) {
      const e = this._edge(cx, cy, toR(car.pos.x + ux * D, car.pos.z + uz * D), r + 3);
      if (e.y < ty + th + r && Math.abs(e.x - cw / 2) < tw / 2 + r) continue;
      ctx.fillStyle = l === 'N' ? 'rgba(10,14,22,0.9)' : 'rgba(10,14,22,0.7)';
      ctx.beginPath(); ctx.arc(e.x, e.y, l === 'N' ? r : r - 1, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = l === 'N' ? '#ff6b1a' : 'rgba(255,255,255,0.9)';
      ctx.font = font(l === 'N' ? (small ? 9 : 10) : (small ? 8 : 9));
      ctx.fillText(l, e.x, e.y + 0.5);
    }
    // heading readout on the top edge, with a notch pointing down the way you face
    ctx.fillStyle = 'rgba(10,14,22,0.85)';
    ctx.beginPath(); rr(ctx, tx, ty, tw, th, th / 2); ctx.fill();
    ctx.beginPath(); ctx.moveTo(cw / 2 - 4, ty + th); ctx.lineTo(cw / 2 + 4, ty + th); ctx.lineTo(cw / 2, ty + th + 4); ctx.closePath(); ctx.fill();
    ctx.fillStyle = card === 'N' ? '#ff6b1a' : '#fff';
    ctx.font = font(small ? 9 : 11);
    ctx.fillText(label, cw / 2, ty + th / 2 + 0.5);
  }

  /** Where the ray from the car (cx, cy) toward p meets the radar's ring (inset by m), or p itself
   * if it is inside. Markers out of range and the compass letters sit on that ring. */
  _edge(cx, cy, p, m) {
    const { ox, oy, R } = this._ring, r = R - m;
    const dx = p.x - cx, dy = p.y - cy, fx = cx - ox, fy = cy - oy;
    const out = this._edgePt || (this._edgePt = { x: 0, y: 0 });   // scratch: callers use it before the next _edge call
    const a = dx * dx + dy * dy;
    if (a < 1e-9) { out.x = cx; out.y = cy; return out; }
    const b = 2 * (fx * dx + fy * dy), c = fx * fx + fy * fy - r * r;
    const t = Math.min(1, (-b + Math.sqrt(Math.max(0, b * b - 4 * a * c))) / (2 * a));
    out.x = cx + dx * t; out.y = cy + dy * t;
    return out;
  }

  dispose() {
    try { this.hz.audio?.setSiren(false); } catch { /* no audio yet */ }
    this.layer.classList.add('hidden');
    this.center.innerHTML = '';
    this.el.innerHTML = '';
  }
}
