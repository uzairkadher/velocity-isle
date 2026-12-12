import { fmtTime, escapeHtml } from './util.js';
import { liveSettings } from './career.js';

const ORD = (n) => { const v = n % 100; return n + (v >= 11 && v <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] || 'th'); };

export class HUD {
  constructor(nPlayers, track, cars, config) {
    this.layer = document.getElementById('hud-layer');
    this.center = document.getElementById('hud-center');
    this.divider = document.getElementById('hud-divider');
    this.track = track; this.cars = cars; this.config = config;
    this.panels = [];
    this.layer.classList.remove('hidden');
    for (let i = 0; i < 2; i++) {
      const el = document.getElementById(`hud-${i}`);
      el.className = 'hud';
      el.innerHTML = '';
      el.classList.toggle('hidden', i >= nPlayers);
      if (i >= nPlayers) continue;
      el.innerHTML = `
        <div class="top-left">
          <div class="name">${escapeHtml(config.players[i].name)}</div>
          <div class="pos"><b>-</b>${cars.length > 1 ? `<span class="of">/ ${cars.length}</span>` : ''}</div>
          <div class="lap">${track.open ? 'STAGE <b></b><span></span>' : `LAP <b>0</b><span>/${config.laps}</span>`}</div>
          <div class="time"><span>${track.open ? 'TIME' : 'LAP'}</span> <b>0:00.000</b></div>
          <div class="time"><span>BEST</span> <b>--:--.---</b></div>
        </div>
        <div class="standings"></div>
        <div class="bottom-right">
          <div class="speed"><b>0</b><small>km/h</small></div>
          <div class="gear-bar"><i style="width:0%"></i></div>
          <div class="nitro-bar"><i style="width:100%"></i></div>
        </div>
        <canvas class="minimap" width="220" height="220"></canvas>
        <div class="msg"><span class="main"></span><span class="sub"></span></div>
        <div class="wrong hidden">WRONG WAY</div>`;
      const q = (sel) => el.querySelector(sel);
      this.panels.push({
        el, pos: q('.pos b'), lap: q('.lap b'), lapSpan: q('.lap span'), lapTime: q('.time:nth-of-type(4) b'), best: q('.time:nth-of-type(5) b'),
        speed: q('.speed b'), bar: q('.gear-bar i'), nitro: q('.nitro-bar i'), nitroBar: q('.nitro-bar'), map: q('.minimap'), msg: q('.msg'), msgMain: q('.msg .main'), msgSub: q('.msg .sub'),
        wrong: q('.wrong'), standings: q('.standings'), msgTimer: 0,
      });
    }
    this.standingsTimer = 0;
    document.documentElement.style.setProperty('--hud-scale', String(liveSettings().hudScale || 1));
    this._prepMinimap();
  }

  layout(n, vertical) {
    const [a, b] = this.panels.map(p => p.el);
    for (const el of [a, b]) if (el) el.className = 'hud';
    if (n === 2) {
      a.classList.add(vertical ? 'half-left' : 'half-top');
      b.classList.add(vertical ? 'half-right' : 'half-bottom');
      this.divider.className = vertical ? 'vertical' : 'horizontal';
    } else this.divider.className = 'hidden';
  }

  _prepMinimap() {
    const b = this.track.bounds;
    const pad = 16;
    const size = 220;
    const w = Math.max(1, b.maxX - b.minX), h = Math.max(1, b.maxZ - b.minZ);
    const scale = (size - pad * 2) / Math.max(w, h);
    this.mapScale = scale;
    this.mapOff = { x: pad + (size - pad * 2 - w * scale) / 2 - b.minX * scale, z: pad + (size - pad * 2 - h * scale) / 2 - b.minZ * scale };
    this.mapPath = new Path2D();
    this.track.samples.forEach((s, i) => {
      const x = s.p.x * scale + this.mapOff.x, y = s.p.z * scale + this.mapOff.z;
      if (i === 0) this.mapPath.moveTo(x, y); else this.mapPath.lineTo(x, y);
    });
    if (!this.track.open) this.mapPath.closePath();
    // Prerender the static track once; per frame only blit + car dots.
    this.mapBase = document.createElement('canvas');
    this.mapBase.width = this.mapBase.height = size;
    const bctx = this.mapBase.getContext('2d');
    bctx.lineCap = 'round'; bctx.lineJoin = 'round';
    bctx.strokeStyle = 'rgba(0,0,0,0.55)'; bctx.lineWidth = 11; bctx.stroke(this.mapPath);
    bctx.strokeStyle = 'rgba(255,255,255,0.75)'; bctx.lineWidth = 7; bctx.stroke(this.mapPath);
    const s0 = this.track.samples[this.track.startIdx || 0];
    if (s0) { bctx.fillStyle = '#fff'; bctx.fillRect(s0.p.x * scale + this.mapOff.x - 4, s0.p.z * scale + this.mapOff.z - 4, 8, 8); }
    if (this.track.open) { const sf = this.track.samples[this.track.finishIdx]; if (sf) { bctx.fillStyle = '#3ddc84'; bctx.fillRect(sf.p.x * scale + this.mapOff.x - 4, sf.p.z * scale + this.mapOff.z - 4, 8, 8); } }
    this._carColors = new WeakMap();
  }

  _drawMinimap(p, me) {
    const ctx = p.map.getContext('2d');
    ctx.clearRect(0, 0, 220, 220);
    if (this.mapBase) ctx.drawImage(this.mapBase, 0, 0);
    for (const c of this.cars) {
      const x = c.pos.x * this.mapScale + this.mapOff.x, y = c.pos.z * this.mapScale + this.mapOff.z;
      ctx.beginPath();
      ctx.arc(x, y, c === me ? 6 : c.isPlayer ? 5 : 3.5, 0, Math.PI * 2);
      let col = this._carColors && this._carColors.get(c);
      if (!col || col.src !== c.color) { col = { src: c.color, css: '#' + (Number.isFinite(c.color) ? c.color : 0x888888).toString(16).padStart(6, '0') }; if (this._carColors) this._carColors.set(c, col); }
      ctx.fillStyle = col.css;
      ctx.fill();
      if (c === me) { ctx.strokeStyle = '#fff'; ctx.lineWidth = 2; ctx.stroke(); }
    }
  }

  showCountdown(text, go = false) {
    this.center.innerHTML = `<div class="count ${go ? 'go' : ''}">${escapeHtml(text)}</div>`;   // hardening (W4-9): callers pass '1'..'GO!' today
    clearTimeout(this._cdTimer);
    this._cdTimer = setTimeout(() => { this.center.innerHTML = ''; }, go ? 900 : 1000);
  }

  flash(playerIndex, main, sub = '') {
    const p = this.panels[playerIndex];
    if (!p) return;
    p.msgMain.textContent = main; p.msgSub.textContent = sub;
    p.msg.classList.add('show');
    p.msgTimer = 2.2;
  }

  update(race, dt) {
    this.standingsTimer -= dt;
    const doStandings = this.standingsTimer <= 0;
    if (doStandings) this.standingsTimer = 0.3;
    race.players.forEach((car, i) => {
      const p = this.panels[i];
      if (!p) return;
      const cache = p._cache || (p._cache = {});
      const setText = (k, el, v) => { if (cache[k] !== v) { cache[k] = v; el.textContent = v; } };
      setText('pos', p.pos, ORD(car.rank));
      if (race.track.open) {
        const remain = Math.max(0, (race.track.finishIdx - car.trackIdx) * race.track.spacing / 1000);
        setText('lap', p.lap, car.finished ? 'DONE' : `${remain.toFixed(1)} km`);
        setText('lapSpan', p.lapSpan, car.finished ? '' : ' to go');
      } else setText('lap', p.lap, Math.min(race.config.laps, Math.max(0, car.lap)));
      setText('lapTime', p.lapTime, race.state === 'countdown' ? '0:00.000' : fmtTime(car.finished ? car.finishTime : race.time - car.lapStart));
      setText('best', p.best, fmtTime(car.bestLap));
      setText('speed', p.speed, Math.round(car.speed * 3.6));
      const barW = Math.round(Math.min(100, (car.speed / car.stats.maxSpeed) * 100));
      if (cache.bar !== barW) { cache.bar = barW; p.bar.style.width = `${barW}%`; }
      const nitroW = Math.round(car.nitro * 100);
      if (cache.nitro !== nitroW) { cache.nitro = nitroW; p.nitro.style.width = `${nitroW}%`; }
      const nitroEmpty = car.nitro < 0.25;
      if (cache.nitroEmpty !== nitroEmpty) { cache.nitroEmpty = nitroEmpty; p.nitroBar.classList.toggle('empty', nitroEmpty); if (i === 0 && race.input) race.input.setNitroEmpty(nitroEmpty); }
      const wrong = !!car.wrongWay;
      if (cache.wrong !== wrong) { cache.wrong = wrong; p.wrong.classList.toggle('hidden', !wrong); }
      if (p.msgTimer > 0) { p.msgTimer -= dt; if (p.msgTimer <= 0) p.msg.classList.remove('show'); }
      this._drawMinimap(p, car);
      if (doStandings) {
        const list = race.ranking || race.cars;
        const top = list.slice(0, 5);
        if (!top.includes(car)) top.push(car);
        // Gap to the player in seconds (Gate 2): progress difference over
        // track spacing at the player's speed; finished cars use real times.
        const gapOf = (c) => {
          if (c === car) return '';
          if (c.finished && car.finished) { const d = c.finishTime - car.finishTime; return Number.isFinite(d) ? ` ${d <= 0 ? '-' : '+'}${Math.abs(d).toFixed(1)}s` : ''; }
          const spacing = race.track.spacing || 10;
          const vRef = Math.max(8, car.speed || 0);
          const d = ((car.progress || 0) - (c.progress || 0)) * spacing / vRef;
          return Number.isFinite(d) ? ` ${d <= 0 ? '-' : '+'}${Math.min(99, Math.abs(d)).toFixed(1)}s` : '';
        };
        const sig = top.map(c => `${c.rank}:${c.finished ? 1 : 0}:${c === car ? 1 : 0}:${c.name}:${gapOf(c)}`).join('|');
        if (cache.standingsSig !== sig) {
          cache.standingsSig = sig;
          p.standings.innerHTML = top.map(c => `<div class="${c === car ? 'me' : ''}"><span>${c.rank}</span><span>${escapeHtml(c.name)}</span><span>${c.finished && c !== car ? 'done' : gapOf(c).trim()}</span></div>`).join('');
        }
      }
    });
  }

  dispose() {
    clearTimeout(this._cdTimer); // stale countdown callback must not wipe the next race's text
    this.layer.classList.add('hidden');
    this.center.innerHTML = '';
    this.divider.className = 'hidden';
    for (const p of this.panels) { p.el.innerHTML = ''; p.el.className = 'hud hidden'; }
  }
}
