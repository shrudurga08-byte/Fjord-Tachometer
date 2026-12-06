(() => {
  'use strict';

  /* ==========================================================================
     1. OPERATOR AUTHENTICATION & PER-PILOT SAVE SYSTEM
     ========================================================================== */
  const USERS_KEY = 'fjord_tacho_users_v1';
  const SESSION_KEY = 'fjord_tacho_session_v1';

  const DEFAULT_SAVE = () => ({
    unlockedLevel: 1,
    lastPlayedLevel: 1,
    bestScores: { 1: 0, 2: 0 },
    stars: { 1: 0, 2: 0 },
    totalShards: 0,
    achievements: {},
    settings: {
      master: 0.8,
      music: 0.65,
      sfx: 0.85,
      shake: true
    }
  });

  const ACHIEVEMENT_DEFS = [
    { id: 'first_clean', title: 'Harmonic Alignment', desc: 'Complete your first Clean Pass through a Buoy Gate.' },
    { id: 'combo_3', title: 'Governor Virtuoso', desc: 'Chain a x3.0 Clean Pass combo streak.' },
    { id: 'lvl1_clear', title: 'Stillwater Helmsman', desc: 'Secure Channel 01: Stillwater Fjord.' },
    { id: 'lvl2_clear', title: 'Borealis Breaker', desc: 'Defeat the Glacier Dam Boss in Channel 02.' },
    { id: 'cryo_user', title: 'Sub-Zero Surge', desc: 'Trigger the Cryo-Govern Pulse to stabilize flywheels.' },
    { id: 'shard_hoarder', title: 'Glacial Prospector', desc: 'Collect 25 Cryo-Shards across expeditions.' },
    { id: 'zero_redline', title: 'Ice-Cold Discipline', desc: 'Clear any channel without a single redline overload.' },
    { id: 'score_15k', title: 'Master Tachometrist', desc: 'Achieve a single-run score over 15,000 points.' }
  ];

  class AuthSystem {
    constructor() {
      this.users = this.loadUsers();
      this.currentUser = null;
      this.isGuest = false;
    }

    loadUsers() {
      try {
        const raw = localStorage.getItem(USERS_KEY);
        return raw ? JSON.parse(raw) : {};
      } catch (e) {
        return {};
      }
    }

    saveUsers() {
      try {
        localStorage.setItem(USERS_KEY, JSON.stringify(this.users));
      } catch (e) {}
    }

    normalizeCallsign(raw) {
      return raw.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '');
    }

    register(rawCallsign, pin, confirmPin) {
      const callsign = this.normalizeCallsign(rawCallsign);
      if (callsign.length < 3 || callsign.length > 16) {
        return { ok: false, msg: 'Callsign must be 3–16 alphanumeric characters.' };
      }
      if (!pin || pin.length < 4) {
        return { ok: false, msg: 'Access passcode must be at least 4 characters.' };
      }
      if (pin !== confirmPin) {
        return { ok: false, msg: 'Passcodes do not match.' };
      }
      if (this.users[callsign]) {
        return { ok: false, msg: `Callsign "${callsign}" is already registered.` };
      }

      this.users[callsign] = {
        callsign,
        pinHash: btoa(pin),
        createdAt: Date.now(),
        lastLogin: Date.now()
      };
      this.saveUsers();
      return this.login(callsign, pin, true);
    }

    login(rawCallsign, pin, remember = true) {
      const callsign = this.normalizeCallsign(rawCallsign);
      const record = this.users[callsign];
      if (!record) {
        return { ok: false, msg: `Unknown callsign "${callsign}". Register first or use Cadet Access.` };
      }
      if (record.pinHash !== btoa(pin)) {
        return { ok: false, msg: 'Invalid operator passcode.' };
      }

      record.lastLogin = Date.now();
      this.saveUsers();
      this.currentUser = callsign;
      this.isGuest = false;

      if (remember) {
        try {
          localStorage.setItem(SESSION_KEY, JSON.stringify({ callsign }));
        } catch (e) {}
      } else {
        try {
          localStorage.removeItem(SESSION_KEY);
        } catch (e) {}
      }

      return { ok: true, callsign };
    }

    loginAsGuest() {
      this.currentUser = 'CADET-GUEST';
      this.isGuest = true;
      try {
        localStorage.removeItem(SESSION_KEY);
      } catch (e) {}
      return { ok: true, callsign: this.currentUser };
    }

    restoreSession() {
      try {
        const raw = localStorage.getItem(SESSION_KEY);
        if (!raw) return null;
        const { callsign } = JSON.parse(raw);
        if (callsign && this.users[callsign]) {
          this.currentUser = callsign;
          this.isGuest = false;
          this.users[callsign].lastLogin = Date.now();
          this.saveUsers();
          return callsign;
        }
      } catch (e) {}
      return null;
    }

    logout() {
      this.currentUser = null;
      this.isGuest = false;
      try {
        localStorage.removeItem(SESSION_KEY);
      } catch (e) {}
    }

    getRecentOperators() {
      return Object.values(this.users)
        .sort((a, b) => (b.lastLogin || 0) - (a.lastLogin || 0))
        .slice(0, 4)
        .map(u => u.callsign);
    }
  }

  class SaveSystem {
    constructor() {
      this.profileKey = 'fjord_tacho_profile_CADET-GUEST';
      this.data = DEFAULT_SAVE();
    }

    setActiveOperator(callsign) {
      this.profileKey = `fjord_tacho_profile_${callsign || 'CADET-GUEST'}`;
      this.data = this.load();
    }

    load() {
      try {
        const raw = localStorage.getItem(this.profileKey);
        if (!raw) return DEFAULT_SAVE();
        const parsed = JSON.parse(raw);
        const def = DEFAULT_SAVE();
        return {
          ...def,
          ...parsed,
          bestScores: { ...def.bestScores, ...(parsed.bestScores || {}) },
          stars: { ...def.stars, ...(parsed.stars || {}) },
          achievements: { ...(parsed.achievements || {}) },
          settings: { ...def.settings, ...(parsed.settings || {}) }
        };
      } catch (e) {
        return DEFAULT_SAVE();
      }
    }

    save() {
      try {
        localStorage.setItem(this.profileKey, JSON.stringify(this.data));
      } catch (e) {}
    }

    reset() {
      this.data = DEFAULT_SAVE();
      this.save();
    }
  }

  /* ==========================================================================
     2. PROCEDURAL WEB AUDIO ENGINE
     ========================================================================== */
  class SoundEngine {
    constructor(saveSystem) {
      this.saveSystem = saveSystem;
      this.ctx = null;
      this.humOsc = null;
      this.humGain = null;
      this.ambientTimer = null;
    }

    init() {
      if (!this.ctx) {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtx) return;
        this.ctx = new AudioCtx();
      }
      if (this.ctx.state === 'suspended') {
        this.ctx.resume();
      }
      this.startEngineHum();
    }

    getVol(type) {
      const s = this.saveSystem.data.settings;
      return s.master * (type === 'music' ? s.music : s.sfx);
    }

    startEngineHum() {
      if (!this.ctx || this.humOsc) return;
      this.humOsc = this.ctx.createOscillator();
      this.humGain = this.ctx.createGain();
      this.humOsc.type = 'sawtooth';
      this.humOsc.frequency.value = 54;

      const filter = this.ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = 180;

      this.humGain.gain.value = 0.0001;
      this.humOsc.connect(filter);
      filter.connect(this.humGain);
      this.humGain.connect(this.ctx.destination);
      this.humOsc.start();
    }

    updateEngineHum(avgRpmNorm, isPlaying) {
      if (!this.ctx || !this.humOsc || !this.humGain) return;
      const vol = isPlaying ? Math.max(0.001, this.getVol('music') * 0.11) : 0.0001;
      this.humGain.gain.setTargetAtTime(vol, this.ctx.currentTime, 0.08);
      this.humOsc.frequency.setTargetAtTime(48 + avgRpmNorm * 68, this.ctx.currentTime, 0.08);
    }

    playTone(freq, duration, type = 'sine', volScale = 0.25, slideTo = null) {
      if (!this.ctx) return;
      const vol = this.getVol('sfx') * volScale;
      if (vol <= 0.001) return;

      const now = this.ctx.currentTime;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, now);
      if (slideTo) {
        osc.frequency.exponentialRampToValueAtTime(slideTo, now + duration);
      }
      gain.gain.setValueAtTime(vol, now);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

      osc.connect(gain);
      gain.connect(this.ctx.destination);
      osc.start(now);
      osc.stop(now + duration);
    }

    playUiClick() {
      this.init();
      this.playTone(620, 0.07, 'triangle', 0.18, 840);
    }

    playCleanPass(combo) {
      const base = 440 + Math.min(combo, 6) * 55;
      this.playTone(base, 0.14, 'triangle', 0.28);
      setTimeout(() => this.playTone(base * 1.25, 0.22, 'sine', 0.26), 70);
    }

    playMissedGate() {
      this.playTone(210, 0.26, 'sawtooth', 0.22, 130);
    }

    playRedlineAlarm() {
      this.playTone(880, 0.12, 'square', 0.2, 660);
    }

    playCryoPulse() {
      this.playTone(920, 0.45, 'sine', 0.34, 240);
      this.playTone(540, 0.4, 'triangle', 0.25, 180);
    }

    playShardPickup() {
      this.playTone(780, 0.1, 'sine', 0.22, 1180);
    }

    playIceImpact() {
      this.playTone(130, 0.32, 'sawtooth', 0.35, 45);
    }

    playVictory() {
      [523.25, 659.25, 783.99, 1046.5].forEach((f, idx) => {
        setTimeout(() => this.playTone(f, 0.28, 'triangle', 0.26), idx * 110);
      });
    }

    playGameOver() {
      [330, 277.18, 220, 164.81].forEach((f, idx) => {
        setTimeout(() => this.playTone(f, 0.32, 'sawtooth', 0.24), idx * 140);
      });
    }
  }

  /* ==========================================================================
     3. PARTICLE & FLOATING TEXT SYSTEM
     ========================================================================== */
  class ParticleSystem {
    constructor() {
      this.particles = [];
      this.popups = [];
    }

    spawn(x, y, count, color, speed = 120, life = 0.6, size = 3) {
      for (let i = 0; i < count; i++) {
        const ang = Math.random() * Math.PI * 2;
        const spd = (0.3 + Math.random() * 0.7) * speed;
        this.particles.push({
          x,
          y,
          vx: Math.cos(ang) * spd,
          vy: Math.sin(ang) * spd,
          life,
          maxLife: life,
          color,
          size: size * (0.6 + Math.random() * 0.8)
        });
      }
    }

    spawnText(x, y, text, color = '#4deeea') {
      this.popups.push({
        x,
        y,
        vy: -42,
        text,
        color,
        life: 1.15,
        maxLife: 1.15
      });
    }

    update(dt) {
      for (let i = this.particles.length - 1; i >= 0; i--) {
        const p = this.particles[i];
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.life -= dt;
        if (p.life <= 0) this.particles.splice(i, 1);
      }
      for (let i = this.popups.length - 1; i >= 0; i--) {
        const t = this.popups[i];
        t.y += t.vy * dt;
        t.life -= dt;
        if (t.life <= 0) this.popups.splice(i, 1);
      }
    }

    render(ctx) {
      for (const p of this.particles) {
        ctx.save();
        ctx.globalAlpha = Math.max(0, p.life / p.maxLife);
        ctx.fillStyle = p.color;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }

      for (const t of this.popups) {
        ctx.save();
        ctx.globalAlpha = Math.max(0, t.life / t.maxLife);
        ctx.font = '800 15px Consolas, monospace';
        ctx.textAlign = 'center';
        ctx.fillStyle = '#041019';
        ctx.fillText(t.text, t.x + 1, t.y + 1);
        ctx.fillStyle = t.color;
        ctx.fillText(t.text, t.x, t.y);
        ctx.restore();
      }
    }
  }

  /* ==========================================================================
     4. COUPLED FLYWHEEL GOVERNOR SYSTEM
     ========================================================================== */
  class FlywheelGovernorSystem {
    constructor() {
      this.shafts = [
        { rpm: 68, governor: 58, phase: 0, surgeFreq: 1.1, redlineTimer: 0 },
        { rpm: 71, governor: 60, phase: 2.1, surgeFreq: 1.45, redlineTimer: 0 },
        { rpm: 66, governor: 56, phase: 4.2, surgeFreq: 0.92, redlineTimer: 0 }
      ];
      this.greenMin = 60;
      this.greenMax = 82;
      this.redline = 92;
      this.cryoCharge = 40;
      this.cryoActiveTimer = 0;
    }

    reset() {
      this.shafts.forEach((s, i) => {
        s.rpm = 67 + i * 2;
        s.governor = 58;
        s.redlineTimer = 0;
      });
      this.cryoCharge = 40;
      this.cryoActiveTimer = 0;
    }

    adjustGovernor(index, delta) {
      const s = this.shafts[index];
      if (!s) return;
      s.governor = Math.max(0, Math.min(100, s.governor + delta));
    }

    setGovernor(index, value) {
      const s = this.shafts[index];
      if (!s) return;
      s.governor = Math.max(0, Math.min(100, value));
    }

    triggerCryoPulse() {
      if (this.cryoCharge < 100) return false;
      this.cryoCharge = 0;
      this.cryoActiveTimer = 4.0;
      this.shafts.forEach(s => {
        s.rpm = 71;
        s.governor = 60;
        s.redlineTimer = 0;
      });
      return true;
    }

    update(dt, time, levelNum, harmonicWaveActive) {
      if (this.cryoActiveTimer > 0) {
        this.cryoActiveTimer = Math.max(0, this.cryoActiveTimer - dt);
      }

      const surgeAmp = (levelNum === 1 ? 7.5 : 13.5) + (harmonicWaveActive ? 11 : 0);
      const events = { redlineHits: 0, allOptimal: true };

      for (let i = 0; i < 3; i++) {
        const s = this.shafts[i];
        const left = this.shafts[(i + 2) % 3];
        const right = this.shafts[(i + 1) % 3];

        // Natural fjord current surge + inter-shaft harmonic coupling
        const naturalSurge = Math.sin(time * s.surgeFreq + s.phase) * surgeAmp;
        const couplingBleed = ((left.rpm - s.rpm) + (right.rpm - s.rpm)) * 0.14;
        const targetRpm = 24 + s.governor * 0.82 + naturalSurge + couplingBleed;

        const lerpRate = this.cryoActiveTimer > 0 ? 6.0 : 3.1;
        s.rpm += (targetRpm - s.rpm) * Math.min(1, dt * lerpRate);
        s.rpm = Math.max(10, Math.min(105, s.rpm));

        if (s.rpm < this.greenMin || s.rpm > this.greenMax) {
          events.allOptimal = false;
        }

        if (s.rpm >= this.redline) {
          s.redlineTimer += dt;
          if (s.redlineTimer >= 0.85) {
            s.redlineTimer = 0;
            events.redlineHits++;
          }
        } else {
          s.redlineTimer = Math.max(0, s.redlineTimer - dt * 1.5);
        }
      }

      return events;
    }

    getShaftStatus(index) {
      const rpm = this.shafts[index].rpm;
      if (rpm >= this.redline) return 'REDLINE';
      if (rpm > this.greenMax) return 'HIGH TORQUE';
      if (rpm < this.greenMin) return 'UNDER-REV';
      return 'OPTIMAL';
    }
  }

  /* ==========================================================================
     5. MAIN GAME CONTROLLER
     ========================================================================== */
  class FjordTachometerGame {
    constructor() {
      this.canvas = document.getElementById('game-canvas');
      this.ctx = this.canvas.getContext('2d');
      this.dials = [
        document.getElementById('dial-0').getContext('2d'),
        document.getElementById('dial-1').getContext('2d'),
        document.getElementById('dial-2').getContext('2d')
      ];

      this.auth = new AuthSystem();
      this.save = new SaveSystem();
      this.audio = new SoundEngine(this.save);
      this.particles = new ParticleSystem();
      this.governor = new FlywheelGovernorSystem();

      this.state = 'BOOT'; // BOOT | LOGIN | MENU | PLAYING | PAUSED | VICTORY | GAMEOVER
      this.currentLevel = 1;
      this.lastFrame = performance.now();
      this.elapsed = 0;

      // Gameplay run variables
      this.rig = { x: 0, y: 0, vx: 0, width: 64, height: 86, hull: 100, invuln: 0, wakeTimer: 0 };
      this.timer = 25;
      this.score = 0;
      this.combo = 1.0;
      this.maxCombo = 1.0;
      this.runShards = 0;
      this.gatesCleared = 0;
      this.gatesTarget = 8;
      this.redlineCount = 0;
      this.scrollSpeed = 165;

      this.gates = [];
      this.icebergs = [];
      this.pickups = [];
      this.boss = null;
      this.harmonicWaveTimer = 0;
      this.shakeTimer = 0;
      this.shakeIntensity = 0;
      this.settingsReturnScreen = 'screen-menu';

      this.keys = {};
      this.touchSteer = 0;

      this.resize();
      window.addEventListener('resize', () => this.resize());
      this.bindInputs();
      this.bindUI();
      this.runBootSequence();
      requestAnimationFrame((t) => this.loop(t));
    }

    resize() {
      this.canvas.width = window.innerWidth;
      this.canvas.height = window.innerHeight;
      if (this.rig.x === 0) {
        this.rig.x = this.canvas.width * 0.5;
      }
      this.rig.y = this.canvas.height - 235;
    }

    /* ---------------- BOOT & SCREENS ---------------- */
    runBootSequence() {
      const bar = document.getElementById('boot-bar');
      const status = document.getElementById('boot-status');
      const steps = [
        [25, 'Calibrating Coupled Flywheel Tachometers...'],
        [58, 'Mapping Glacial Fjord Sonar Channels...'],
        [86, 'Verifying Operator Clearance Terminal...'],
        [100, 'All Rig Systems Nominal.']
      ];
      let idx = 0;
      const tick = () => {
        if (idx < steps.length) {
          bar.style.width = steps[idx][0] + '%';
          status.textContent = steps[idx][1];
          idx++;
          setTimeout(tick, 260);
        } else {
          setTimeout(() => {
            const restored = this.auth.restoreSession();
            if (restored) {
              this.save.setActiveOperator(restored);
              this.refreshMenuUI();
              this.showScreen('screen-menu');
              this.state = 'MENU';
            } else {
              this.refreshRecentOperatorsUI();
              this.showScreen('screen-login');
              this.state = 'LOGIN';
            }
          }, 220);
        }
      };
      tick();
    }

    showScreen(screenId) {
      document.querySelectorAll('.overlay-screen').forEach(el => el.classList.remove('active'));
      if (screenId) {
        document.getElementById(screenId).classList.add('active');
      }
      const hud = document.getElementById('hud');
      if (screenId === null && this.state === 'PLAYING') {
        hud.classList.remove('hidden');
      } else {
        hud.classList.add('hidden');
      }
    }

    refreshRecentOperatorsUI() {
      const wrap = document.getElementById('recent-pilots-wrap');
      const list = document.getElementById('recent-pilots-list');
      const recent = this.auth.getRecentOperators();
      if (!recent.length) {
        wrap.classList.add('hidden');
        return;
      }
      wrap.classList.remove('hidden');
      list.innerHTML = '';
      recent.forEach(callsign => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'recent-pill';
        btn.textContent = callsign;
        btn.addEventListener('click', () => {
          this.switchAuthTab('login');
          document.getElementById('login-callsign').value = callsign;
          document.getElementById('login-pin').focus();
        });
        list.appendChild(btn);
      });
    }

    switchAuthTab(mode) {
      const isLogin = mode === 'login';
      document.getElementById('tab-login').classList.toggle('active', isLogin);
      document.getElementById('tab-register').classList.toggle('active', !isLogin);
      document.getElementById('form-login').classList.toggle('hidden', !isLogin);
      document.getElementById('form-register').classList.toggle('hidden', isLogin);
      this.showAuthAlert('', '');
    }

    showAuthAlert(msg, type) {
      const el = document.getElementById('auth-alert');
      if (!msg) {
        el.classList.add('hidden');
        return;
      }
      el.textContent = msg;
      el.className = `auth-alert ${type}`;
    }

    computePilotRank() {
      const d = this.save.data;
      const unlockedCount = Object.keys(d.achievements).length;
      if (this.auth.isGuest) return 'RANK: PROVISIONAL CADET';
      if (d.stars[2] >= 2 || unlockedCount >= 6) return 'RANK: CHIEF TACHOMETER ENGINEER';
      if (d.unlockedLevel >= 2 || unlockedCount >= 3) return 'RANK: SENIOR FJORD HELMSMAN';
      return 'RANK: JUNIOR RIG OPERATOR';
    }

    refreshMenuUI() {
      const d = this.save.data;
      const callsign = this.auth.currentUser || 'CADET-GUEST';
      document.getElementById('pilot-display-name').textContent = callsign;
      document.getElementById('pilot-avatar').textContent = callsign.slice(0, 2);
      document.getElementById('pilot-display-rank').textContent = this.computePilotRank();

      const best = Math.max(d.bestScores[1] || 0, d.bestScores[2] || 0);
      document.getElementById('menu-best-score').textContent = best.toLocaleString();
      document.getElementById('menu-total-shards').textContent = d.totalShards;
      const unlockedCount = Object.keys(d.achievements).length;
      document.getElementById('menu-achievements').textContent = `${unlockedCount} / ${ACHIEVEMENT_DEFS.length}`;

      document.getElementById('lvl1-best').textContent = `BEST: ${d.bestScores[1] || 0}`;
      document.getElementById('lvl1-stars').textContent = this.renderStarString(d.stars[1] || 0);
      document.getElementById('lvl2-best').textContent = `BEST: ${d.bestScores[2] || 0}`;
      document.getElementById('lvl2-stars').textContent = this.renderStarString(d.stars[2] || 0);

      const lvl2Btn = document.getElementById('btn-start-lvl2');
      if (d.unlockedLevel >= 2) {
        lvl2Btn.disabled = false;
        lvl2Btn.textContent = 'LAUNCH CHANNEL 02';
      } else {
        lvl2Btn.disabled = true;
        lvl2Btn.textContent = 'LOCKED (CLEAR CH-01)';
      }

      // Sync Settings Sliders
      document.getElementById('set-master').value = Math.round(d.settings.master * 100);
      document.getElementById('val-master').textContent = Math.round(d.settings.master * 100) + '%';
      document.getElementById('set-music').value = Math.round(d.settings.music * 100);
      document.getElementById('val-music').textContent = Math.round(d.settings.music * 100) + '%';
      document.getElementById('set-sfx').value = Math.round(d.settings.sfx * 100);
      document.getElementById('val-sfx').textContent = Math.round(d.settings.sfx * 100) + '%';
      const shakeBtn = document.getElementById('btn-toggle-shake');
      shakeBtn.textContent = d.settings.shake ? 'ENABLED' : 'DISABLED';
      shakeBtn.classList.toggle('active', d.settings.shake);

      this.renderAchievementsList();
    }

    renderStarString(count) {
      return '★'.repeat(count) + '☆'.repeat(3 - count);
    }

    renderAchievementsList() {
      const container = document.getElementById('achievements-list');
      container.innerHTML = '';
      for (const a of ACHIEVEMENT_DEFS) {
        const unlocked = !!this.save.data.achievements[a.id];
        const div = document.createElement('div');
        div.className = 'ach-item' + (unlocked ? ' unlocked' : '');
        div.innerHTML = `
          <div class="ach-medal">${unlocked ? '★' : '•'}</div>
          <div class="ach-info">
            <strong>${a.title}</strong>
            <span>${a.desc}</span>
          </div>
        `;
        container.appendChild(div);
      }
    }

    unlockAchievement(id) {
      if (this.save.data.achievements[id]) return;
      this.save.data.achievements[id] = Date.now();
      this.save.save();
      const def = ACHIEVEMENT_DEFS.find(a => a.id === id);
      if (def) {
        const toast = document.getElementById('toast');
        document.getElementById('toast-name').textContent = def.title;
        toast.classList.remove('hidden');
        clearTimeout(this.toastTimer);
        this.toastTimer = setTimeout(() => toast.classList.add('hidden'), 3200);
      }
    }

    /* ---------------- INPUTS & UI ---------------- */
    bindInputs() {
      window.addEventListener('keydown', (e) => {
        if (['INPUT', 'TEXTAREA'].includes(document.activeElement?.tagName)) return;
        const code = e.code;
        this.keys[code] = true;

        if (code === 'Escape' || code === 'KeyP') {
          if (this.state === 'PLAYING') this.pauseGame();
          else if (this.state === 'PAUSED') this.resumeGame();
        }
        if (code === 'KeyR' && (this.state === 'PLAYING' || this.state === 'PAUSED' || this.state === 'GAMEOVER')) {
          this.startLevel(this.currentLevel);
        }
        if (code === 'Space' && this.state === 'PLAYING') {
          e.preventDefault();
          this.activateCryoPulse();
        }
      });

      window.addEventListener('keyup', (e) => {
        this.keys[e.code] = false;
      });

      // Governor Sliders & Step Buttons
      for (let i = 0; i < 3; i++) {
        const slider = document.getElementById(`slider-${i}`);
        slider.addEventListener('input', (e) => {
          this.governor.setGovernor(i, parseFloat(e.target.value));
        });
      }

      document.querySelectorAll('.gov-btn').forEach(btn => {
        btn.addEventListener('click', () => {
          this.audio.playUiClick();
          const s = parseInt(btn.dataset.shaft, 10);
          const dir = parseInt(btn.dataset.dir, 10);
          this.governor.adjustGovernor(s, dir * 5);
          document.getElementById(`slider-${s}`).value = this.governor.shafts[s].governor;
        });
      });

      // Steering buttons (mouse & touch)
      const bindHold = (id, dir) => {
        const el = document.getElementById(id);
        const start = (e) => { e.preventDefault(); this.touchSteer = dir; };
        const end = () => { if (this.touchSteer === dir) this.touchSteer = 0; };
        el.addEventListener('mousedown', start);
        el.addEventListener('touchstart', start, { passive: false });
        window.addEventListener('mouseup', end);
        window.addEventListener('touchend', end);
      };
      bindHold('btn-steer-left', -1);
      bindHold('btn-steer-right', 1);

      document.getElementById('btn-cryo-pulse').addEventListener('click', () => this.activateCryoPulse());
    }

    bindUI() {
      const click = (id, fn) => {
        const el = document.getElementById(id);
        if (el) el.addEventListener('click', () => { this.audio.playUiClick(); fn(); });
      };

      // Auth Terminal Tabs & Forms
      click('tab-login', () => this.switchAuthTab('login'));
      click('tab-register', () => this.switchAuthTab('register'));

      document.getElementById('form-login').addEventListener('submit', (e) => {
        e.preventDefault();
        this.audio.playUiClick();
        const callsign = document.getElementById('login-callsign').value;
        const pin = document.getElementById('login-pin').value;
        const remember = document.getElementById('login-remember').checked;
        const res = this.auth.login(callsign, pin, remember);
        if (!res.ok) {
          this.showAuthAlert(res.msg, 'error');
          return;
        }
        this.save.setActiveOperator(res.callsign);
        this.refreshMenuUI();
        this.showScreen('screen-menu');
        this.state = 'MENU';
      });

      document.getElementById('form-register').addEventListener('submit', (e) => {
        e.preventDefault();
        this.audio.playUiClick();
        const callsign = document.getElementById('reg-callsign').value;
        const pin = document.getElementById('reg-pin').value;
        const confirm = document.getElementById('reg-pin-confirm').value;
        const res = this.auth.register(callsign, pin, confirm);
        if (!res.ok) {
          this.showAuthAlert(res.msg, 'error');
          return;
        }
        this.save.setActiveOperator(res.callsign);
        this.refreshMenuUI();
        this.showScreen('screen-menu');
        this.state = 'MENU';
      });

      click('btn-guest-login', () => {
        const res = this.auth.loginAsGuest();
        this.save.setActiveOperator(res.callsign);
        this.refreshMenuUI();
        this.showScreen('screen-menu');
        this.state = 'MENU';
      });

      click('btn-logout', () => {
        this.auth.logout();
        document.getElementById('login-pin').value = '';
        this.showAuthAlert('Operator session closed. Enter credentials to switch pilot.', 'success');
        this.refreshRecentOperatorsUI();
        this.showScreen('screen-login');
        this.state = 'LOGIN';
      });

      click('btn-play', () => this.startLevel(1));
      click('btn-continue', () => this.startLevel(this.save.data.lastPlayedLevel || 1));
      click('btn-levels', () => { this.refreshMenuUI(); this.showScreen('screen-levels'); });
      click('btn-achievements', () => { this.refreshMenuUI(); this.showScreen('screen-achievements'); });
      click('btn-settings', () => { this.settingsReturnScreen = 'screen-menu'; this.refreshMenuUI(); this.showScreen('screen-settings'); });
      click('btn-credits', () => this.showScreen('screen-credits'));
      click('btn-exit', () => this.showScreen('screen-exit'));
      click('btn-reboot', () => {
        this.refreshRecentOperatorsUI();
        this.showScreen('screen-login');
        this.state = 'LOGIN';
      });

      document.querySelectorAll('[data-back]').forEach(btn => {
        btn.addEventListener('click', () => {
          this.audio.playUiClick();
          this.refreshMenuUI();
          this.showScreen(btn.dataset.back);
        });
      });

      document.querySelectorAll('[data-start-level]').forEach(btn => {
        btn.addEventListener('click', () => {
          this.audio.playUiClick();
          this.startLevel(parseInt(btn.dataset.startLevel, 10));
        });
      });

      // HUD & Pause
      click('btn-hud-pause', () => this.pauseGame());
      click('btn-resume', () => this.resumeGame());
      click('btn-restart-pause', () => this.startLevel(this.currentLevel));
      click('btn-pause-settings', () => { this.settingsReturnScreen = 'screen-pause'; this.refreshMenuUI(); this.showScreen('screen-settings'); });
      click('btn-settings-back', () => this.showScreen(this.settingsReturnScreen));
      click('btn-quit-menu', () => { this.state = 'MENU'; this.refreshMenuUI(); this.showScreen('screen-menu'); });

      // Victory & GameOver
      click('btn-next-level', () => this.startLevel(2));
      click('btn-replay-victory', () => this.startLevel(this.currentLevel));
      click('btn-vic-menu', () => { this.state = 'MENU'; this.refreshMenuUI(); this.showScreen('screen-menu'); });
      click('btn-retry', () => this.startLevel(this.currentLevel));
      click('btn-go-menu', () => { this.state = 'MENU'; this.refreshMenuUI(); this.showScreen('screen-menu'); });

      // Settings controls
      const bindSlider = (id, valId, key) => {
        const el = document.getElementById(id);
        el.addEventListener('input', () => {
          const v = parseInt(el.value, 10) / 100;
          this.save.data.settings[key] = v;
          document.getElementById(valId).textContent = el.value + '%';
          this.save.save();
        });
      };
      bindSlider('set-master', 'val-master', 'master');
      bindSlider('set-music', 'val-music', 'music');
      bindSlider('set-sfx', 'val-sfx', 'sfx');

      click('btn-toggle-shake', () => {
        this.save.data.settings.shake = !this.save.data.settings.shake;
        this.save.save();
        this.refreshMenuUI();
      });

      click('btn-fullscreen', () => {
        if (!document.fullscreenElement) {
          document.documentElement.requestFullscreen().catch(() => {});
        } else {
          document.exitFullscreen().catch(() => {});
        }
      });

      click('btn-reset-save', () => {
        this.save.reset();
        this.refreshMenuUI();
      });
    }

    /* ---------------- LEVEL & RUN LIFECYCLE ---------------- */
    startLevel(levelNum) {
      this.audio.init();
      this.currentLevel = levelNum;
      this.save.data.lastPlayedLevel = levelNum;
      this.save.save();

      this.governor.reset();
      for (let i = 0; i < 3; i++) {
        document.getElementById(`slider-${i}`).value = this.governor.shafts[i].governor;
      }

      this.rig.x = this.canvas.width * 0.5;
      this.rig.y = this.canvas.height - 235;
      this.rig.vx = 0;
      this.rig.hull = 100;
      this.rig.invuln = 0;

      this.timer = levelNum === 1 ? 26.0 : 28.0;
      this.score = 0;
      this.combo = 1.0;
      this.maxCombo = 1.0;
      this.runShards = 0;
      this.gatesCleared = 0;
      this.gatesTarget = levelNum === 1 ? 8 : 12;
      this.redlineCount = 0;
      this.scrollSpeed = levelNum === 1 ? 160 : 195;

      this.gates = [];
      this.icebergs = [];
      this.pickups = [];
      this.boss = null;
      this.harmonicWaveTimer = 0;
      this.particles.particles = [];
      this.particles.popups = [];

      // Pre-seed initial Buoy Gates
      for (let i = 0; i < 3; i++) {
        this.spawnGate(-180 - i * 310, i + 1);
      }
      this.nextGateIndex = 4;

      // Radio briefing
      const banner = document.getElementById('radio-banner');
      const rText = document.getElementById('radio-text');
      banner.classList.remove('hidden');
      rText.textContent = levelNum === 1
        ? 'CHANNEL 01 CALIBRATION: Align Alpha [Q/A], Beta [W/S], and Gamma [E/D] into the Emerald Zone (60–82%) before crossing each Buoy Gate!'
        : 'CHANNEL 02 BOREALIS TRENCH: Dodge calving icebergs, chain Clean Passes to extend the timer, and breach the Glacier Dam Boss!';
      clearTimeout(this.bannerTimer);
      this.bannerTimer = setTimeout(() => banner.classList.add('hidden'), 6500);

      this.state = 'PLAYING';
      this.showScreen(null);
    }

    pauseGame() {
      if (this.state !== 'PLAYING') return;
      this.state = 'PAUSED';
      this.showScreen('screen-pause');
    }

    resumeGame() {
      if (this.state !== 'PAUSED') return;
      this.state = 'PLAYING';
      this.showScreen(null);
    }

    activateCryoPulse() {
      if (this.state !== 'PLAYING') return;
      if (this.governor.triggerCryoPulse()) {
        this.audio.playCryoPulse();
        this.unlockAchievement('cryo_user');
        this.particles.spawn(this.rig.x, this.rig.y, 40, '#4deeea', 220, 0.85, 4);
        this.particles.spawnText(this.rig.x, this.rig.y - 50, 'CRYO-GOVERN PULSE!', '#4deeea');
        this.triggerShake(0.25, 6);
        for (let i = 0; i < 3; i++) {
          document.getElementById(`slider-${i}`).value = this.governor.shafts[i].governor;
        }
      }
    }

    triggerShake(duration, intensity) {
      if (!this.save.data.settings.shake) return;
      this.shakeTimer = duration;
      this.shakeIntensity = intensity;
    }

    /* ---------------- SPAWNERS ---------------- */
    getChannelBounds() {
      const margin = Math.max(70, this.canvas.width * 0.16);
      return { left: margin, right: this.canvas.width - margin };
    }

    spawnGate(yPos, index) {
      const bounds = this.getChannelBounds();
      const gateWidth = this.currentLevel === 1 ? 185 : 155;
      const minX = bounds.left + gateWidth * 0.5 + 16;
      const maxX = bounds.right - gateWidth * 0.5 - 16;
      const x = minX + Math.random() * Math.max(20, maxX - minX);

      this.gates.push({
        x,
        y: yPos,
        width: gateWidth,
        index,
        passed: false,
        clean: false
      });

      // Spawn Cryo-Shard or Hull Repair Canister between gates
      if (Math.random() < 0.75) {
        const px = bounds.left + 40 + Math.random() * (bounds.right - bounds.left - 80);
        const type = (this.rig.hull < 75 && Math.random() < 0.32) ? 'repair' : 'shard';
        this.pickups.push({ x: px, y: yPos - 145, r: 14, type, bob: Math.random() * 6 });
      }

      // Spawn Calving Icebergs (late Level 1 or throughout Level 2)
      const allowBergs = this.currentLevel === 2 || index >= 6;
      if (allowBergs) {
        const bx = bounds.left + 45 + Math.random() * (bounds.right - bounds.left - 90);
        const isFalling = this.currentLevel === 2 && Math.random() < 0.45;
        this.icebergs.push({
          x: bx,
          y: yPos - 165,
          r: 24 + Math.random() * 14,
          vx: (Math.random() - 0.5) * (this.currentLevel === 2 ? 75 : 30),
          fallingTimer: isFalling ? 1.15 : 0,
          rot: Math.random() * Math.PI * 2,
          vrot: (Math.random() - 0.5) * 0.9
        });
      }
    }

    spawnGlacierBoss() {
      const bounds = this.getChannelBounds();
      this.boss = {
        x: (bounds.left + bounds.right) * 0.5,
        y: 135,
        width: 240,
        height: 54,
        vx: 115,
        hp: 3,
        maxHp: 3,
        flash: 0
      };
      const banner = document.getElementById('radio-banner');
      document.getElementById('radio-text').textContent = 'WARNING: GLACIER DAM BARRIER AHEAD! Align all 3 flywheels in the Emerald Zone to fire harmonic breaker pulses!';
      banner.classList.remove('hidden');
    }

    /* ---------------- SIMULATION STEP ---------------- */
    loop(now) {
      const dt = Math.min(0.05, (now - this.lastFrame) / 1000);
      this.lastFrame = now;

      if (this.state === 'PLAYING') {
        this.update(dt);
      }
      this.render();
      requestAnimationFrame((t) => this.loop(t));
    }

    update(dt) {
      this.elapsed += dt;
      if (this.shakeTimer > 0) this.shakeTimer -= dt;
      if (this.rig.invuln > 0) this.rig.invuln -= dt;

      // Keyboard Governor Controls
      const govRate = 48 * dt;
      if (this.keys['KeyQ']) this.governor.adjustGovernor(0, govRate);
      if (this.keys['KeyA']) this.governor.adjustGovernor(0, -govRate);
      if (this.keys['KeyW']) this.governor.adjustGovernor(1, govRate);
      if (this.keys['KeyS']) this.governor.adjustGovernor(1, -govRate);
      if (this.keys['KeyE']) this.governor.adjustGovernor(2, govRate);
      if (this.keys['KeyD']) this.governor.adjustGovernor(2, -govRate);

      for (let i = 0; i < 3; i++) {
        document.getElementById(`slider-${i}`).value = this.governor.shafts[i].governor;
      }

      // Level 2 periodic harmonic surge wave
      if (this.currentLevel === 2) {
        this.harmonicWaveTimer += dt;
        if (this.harmonicWaveTimer > 11) this.harmonicWaveTimer = 0;
      }
      const waveActive = this.currentLevel === 2 && this.harmonicWaveTimer > 8.2;

      // Update Flywheel Governor
      const govEvents = this.governor.update(dt, this.elapsed, this.currentLevel, waveActive);
      if (govEvents.redlineHits > 0) {
        this.redlineCount += govEvents.redlineHits;
        this.combo = 1.0;
        this.damageRig(14 * govEvents.redlineHits, 'FLYWHEEL REDLINE OVERLOAD!');
        this.audio.playRedlineAlarm();
      }

      // Rig Horizontal Steering
      let steer = this.touchSteer;
      if (this.keys['ArrowLeft']) steer -= 1;
      if (this.keys['ArrowRight']) steer += 1;

      const accel = 980;
      this.rig.vx += steer * accel * dt;
      this.rig.vx *= Math.pow(0.06, dt);
      this.rig.x += this.rig.vx * dt;

      const bounds = this.getChannelBounds();
      const halfW = this.rig.width * 0.45;
      if (this.rig.x < bounds.left + halfW) {
        this.rig.x = bounds.left + halfW;
        this.rig.vx = Math.abs(this.rig.vx) * 0.3;
      } else if (this.rig.x > bounds.right - halfW) {
        this.rig.x = bounds.right - halfW;
        this.rig.vx = -Math.abs(this.rig.vx) * 0.3;
      }

      // Water wake particles
      this.rig.wakeTimer += dt;
      if (this.rig.wakeTimer > 0.04) {
        this.rig.wakeTimer = 0;
        this.particles.spawn(this.rig.x - 14, this.rig.y + 38, 1, 'rgba(190,245,255,0.55)', 35, 0.5, 3);
        this.particles.spawn(this.rig.x + 14, this.rig.y + 38, 1, 'rgba(190,245,255,0.55)', 35, 0.5, 3);
      }

      // Countdown Timer
      this.timer -= dt;
      if (this.timer <= 0) {
        this.timer = 0;
        this.endGame(false, 'Calving countdown expired — glacial ice sealed the fjord channel.');
        return;
      }

      // Passive score & cryo charge when holding all 3 shafts in Emerald Zone
      if (govEvents.allOptimal) {
        this.score += Math.round(45 * this.combo * dt);
        this.governor.cryoCharge = Math.min(100, this.governor.cryoCharge + dt * 9);
      }

      // Update Gates
      const speed = this.scrollSpeed + (this.combo - 1) * 14;
      for (const g of this.gates) {
        g.y += speed * dt;
        if (!g.passed && Math.abs(g.y - this.rig.y) < 24) {
          const insideGate = Math.abs(this.rig.x - g.x) <= g.width * 0.5;
          g.passed = true;

          if (insideGate && govEvents.allOptimal) {
            // CLEAN PASS!
            g.clean = true;
            this.gatesCleared++;
            this.combo = Math.min(5.0, +(this.combo + 0.5).toFixed(1));
            this.maxCombo = Math.max(this.maxCombo, this.combo);

            const timeAdd = +(4.5 + this.combo * 0.6).toFixed(1);
            this.timer = Math.min(45, this.timer + timeAdd);
            const pts = Math.round(500 * this.combo);
            this.score += pts;
            this.governor.cryoCharge = Math.min(100, this.governor.cryoCharge + 28);

            this.audio.playCleanPass(this.combo);
            this.particles.spawn(g.x, g.y, 26, '#2ee59d', 170, 0.7, 3.5);
            this.particles.spawnText(this.rig.x, this.rig.y - 44, `CLEAN PASS +${timeAdd}s  +${pts}`, '#2ee59d');
            this.flashTimerBonus(`+${timeAdd}s`);

            this.unlockAchievement('first_clean');
            if (this.combo >= 3.0) this.unlockAchievement('combo_3');
          } else {
            // MISSED OR UNGOVERNED PASS
            this.combo = 1.0;
            this.audio.playMissedGate();
            this.particles.spawnText(this.rig.x, this.rig.y - 40, insideGate ? 'UNGOVERNED PASS!' : 'GATE MISSED!', '#ffb74d');
          }
        }
      }

      // Spawn subsequent gates until target reached
      const topMostY = this.gates.reduce((min, g) => Math.min(min, g.y), 9999);
      if (this.nextGateIndex <= this.gatesTarget && topMostY > -80) {
        this.spawnGate(topMostY - 310, this.nextGateIndex++);
      }
      this.gates = this.gates.filter(g => g.y < this.canvas.height + 100);

      // Check Level 1 completion or Level 2 Boss spawn
      if (this.gatesCleared >= this.gatesTarget) {
        if (this.currentLevel === 1) {
          this.endGame(true);
          return;
        } else if (!this.boss) {
          this.spawnGlacierBoss();
        }
      }

      // Update Boss (Level 2 Finale)
      if (this.boss) {
        this.boss.x += this.boss.vx * dt;
        if (this.boss.x - this.boss.width * 0.5 < bounds.left + 12 || this.boss.x + this.boss.width * 0.5 > bounds.right - 12) {
          this.boss.vx *= -1;
        }
        if (this.boss.flash > 0) this.boss.flash -= dt;

        // Harmonic breaker pulse fires automatically when aligned beneath boss
        if (govEvents.allOptimal && Math.abs(this.rig.x - this.boss.x) < this.boss.width * 0.45) {
          this.boss.breakerCharge = (this.boss.breakerCharge || 0) + dt;
          if (this.boss.breakerCharge >= 1.35) {
            this.boss.breakerCharge = 0;
            this.boss.hp--;
            this.boss.flash = 0.3;
            this.score += 1200;
            this.audio.playCleanPass(4);
            this.triggerShake(0.3, 8);
            this.particles.spawn(this.boss.x, this.boss.y + 20, 35, '#4deeea', 230, 0.8, 4);
            this.particles.spawnText(this.boss.x, this.boss.y + 45, 'GLACIER DAM FRACTURED!', '#4deeea');

            if (this.boss.hp <= 0) {
              this.score += 2500;
              this.endGame(true);
              return;
            }
          }
        } else {
          this.boss.breakerCharge = Math.max(0, (this.boss.breakerCharge || 0) - dt * 0.5);
        }
      }

      // Update Pickups
      for (let i = this.pickups.length - 1; i >= 0; i--) {
        const p = this.pickups[i];
        p.y += speed * dt;
        p.bob += dt * 4;
        const dist = Math.hypot(p.x - this.rig.x, p.y - this.rig.y);
        if (dist < p.r + 30) {
          this.audio.playShardPickup();
          if (p.type === 'shard') {
            this.runShards++;
            this.save.data.totalShards++;
            this.score += 250;
            this.particles.spawn(p.x, p.y, 14, '#ffb74d', 130, 0.5, 3);
            this.particles.spawnText(p.x, p.y - 20, '+1 CRYO-SHARD', '#ffb74d');
            if (this.save.data.totalShards >= 25) this.unlockAchievement('shard_hoarder');
          } else {
            this.rig.hull = Math.min(100, this.rig.hull + 25);
            this.particles.spawn(p.x, p.y, 14, '#2ee59d', 130, 0.5, 3);
            this.particles.spawnText(p.x, p.y - 20, '+25% HULL REPAIR', '#2ee59d');
          }
          this.pickups.splice(i, 1);
          continue;
        }
        if (p.y > this.canvas.height + 60) this.pickups.splice(i, 1);
      }

      // Update Calving Icebergs
      for (let i = this.icebergs.length - 1; i >= 0; i--) {
        const b = this.icebergs[i];
        if (b.fallingTimer > 0) {
          b.fallingTimer -= dt;
          if (b.fallingTimer <= 0) {
            this.particles.spawn(b.x, b.y, 18, '#eaf6ff', 140, 0.6, 3.5);
            this.triggerShake(0.18, 4);
          }
          continue;
        }

        b.y += speed * 1.08 * dt;
        b.x += b.vx * dt;
        b.rot += b.vrot * dt;

        if (b.x - b.r < bounds.left || b.x + b.r > bounds.right) {
          b.vx *= -1;
        }

        const dist = Math.hypot(b.x - this.rig.x, b.y - this.rig.y);
        if (dist < b.r + 24) {
          this.audio.playIceImpact();
          this.damageRig(22, 'CALVING ICEBERG IMPACT!');
          this.particles.spawn(b.x, b.y, 24, '#eaf6ff', 180, 0.7, 4);
          this.icebergs.splice(i, 1);
          continue;
        }
        if (b.y > this.canvas.height + 90) this.icebergs.splice(i, 1);
      }

      this.particles.update(dt);
      const avgRpm = this.governor.shafts.reduce((acc, s) => acc + s.rpm, 0) / 300;
      this.audio.updateEngineHum(avgRpm, true);
      this.updateHUD();
    }

    damageRig(amount, label) {
      if (this.rig.invuln > 0) return;
      this.rig.hull = Math.max(0, this.rig.hull - amount);
      this.rig.invuln = 0.75;
      this.triggerShake(0.3, 7);
      this.particles.spawnText(this.rig.x, this.rig.y - 36, label, '#ff4d6d');

      if (this.rig.hull <= 0) {
        this.endGame(false, 'Hull integrity compromised by redline surges and glacial impacts.');
      }
    }

    flashTimerBonus(text) {
      const el = document.getElementById('hud-timer-bonus');
      el.textContent = text;
      el.classList.add('show');
      clearTimeout(this.bonusFlashTimer);
      this.bonusFlashTimer = setTimeout(() => el.classList.remove('show'), 1200);
    }

    endGame(victory, reason = '') {
      this.audio.updateEngineHum(0, false);

      if (victory) {
        this.state = 'VICTORY';
        this.audio.playVictory();
        const timeBonus = Math.round(this.timer * 80);
        this.score += timeBonus;

        const stars = this.score >= (this.currentLevel === 1 ? 6500 : 12000) ? 3
          : this.score >= (this.currentLevel === 1 ? 4000 : 8000) ? 2 : 1;

        const d = this.save.data;
        d.bestScores[this.currentLevel] = Math.max(d.bestScores[this.currentLevel] || 0, this.score);
        d.stars[this.currentLevel] = Math.max(d.stars[this.currentLevel] || 0, stars);
        if (this.currentLevel === 1) {
          d.unlockedLevel = 2;
          this.unlockAchievement('lvl1_clear');
        } else {
          this.unlockAchievement('lvl2_clear');
        }
        if (this.redlineCount === 0) this.unlockAchievement('zero_redline');
        if (this.score >= 15000) this.unlockAchievement('score_15k');
        this.save.save();

        document.getElementById('vic-title').textContent =
          this.currentLevel === 1 ? 'STILLWATER FJORD SECURED' : 'BOREALIS TRENCH CONQUERED';
        document.getElementById('vic-stars').textContent = this.renderStarString(stars);
        document.getElementById('vic-score').textContent = this.score.toLocaleString();
        document.getElementById('vic-combo').textContent = `x${this.maxCombo.toFixed(1)}`;
        document.getElementById('vic-time').textContent = `${this.timer.toFixed(1)}s`;
        document.getElementById('vic-shards').textContent = this.runShards;

        const nextBtn = document.getElementById('btn-next-level');
        nextBtn.style.display = this.currentLevel === 1 ? 'block' : 'none';
        this.showScreen('screen-victory');
      } else {
        this.state = 'GAMEOVER';
        this.audio.playGameOver();
        const d = this.save.data;
        d.bestScores[this.currentLevel] = Math.max(d.bestScores[this.currentLevel] || 0, this.score);
        this.save.save();

        document.getElementById('go-reason').textContent = reason;
        document.getElementById('go-score').textContent = this.score.toLocaleString();
        document.getElementById('go-gates').textContent = `${this.gatesCleared} / ${this.gatesTarget}`;
        document.getElementById('go-combo').textContent = `x${this.maxCombo.toFixed(1)}`;
        document.getElementById('go-best').textContent = d.bestScores[this.currentLevel].toLocaleString();
        this.showScreen('screen-gameover');
      }
    }

    /* ---------------- HUD & DIAL RENDERING ---------------- */
    updateHUD() {
      const hullPct = Math.round(this.rig.hull);
      const hullFill = document.getElementById('hull-fill');
      hullFill.style.width = hullPct + '%';
      hullFill.style.background = hullPct > 45
        ? 'linear-gradient(90deg, var(--emerald), var(--cyan))'
        : 'linear-gradient(90deg, var(--crimson), var(--amber))';
      document.getElementById('hull-text').textContent = hullPct + '%';

      document.getElementById('hud-level').textContent = `CH-0${this.currentLevel}`;
      document.getElementById('hud-gates').textContent = `${this.gatesCleared} / ${this.gatesTarget}`;

      const tEl = document.getElementById('hud-timer');
      tEl.textContent = this.timer.toFixed(1) + 's';
      tEl.classList.toggle('low', this.timer <= 6.5);

      document.getElementById('hud-score').textContent = String(this.score).padStart(6, '0');
      document.getElementById('hud-combo').textContent = `x${this.combo.toFixed(1)}`;
      document.getElementById('hud-shards').textContent = this.runShards;

      // Cryo button
      const cryoBtn = document.getElementById('btn-cryo-pulse');
      cryoBtn.disabled = this.governor.cryoCharge < 100;
      document.getElementById('cryo-fill').style.width = `${Math.round(this.governor.cryoCharge)}%`;

      // Tachometer Dials
      for (let i = 0; i < 3; i++) {
        const rpm = this.governor.shafts[i].rpm;
        const status = this.governor.getShaftStatus(i);
        const unit = document.querySelector(`.tach-unit[data-shaft="${i}"]`);
        unit.classList.toggle('optimal', status === 'OPTIMAL');
        unit.classList.toggle('danger', status === 'REDLINE');

        document.getElementById(`rpm-${i}`).textContent = `${Math.round(rpm * 45)} RPM`;
        const stEl = document.getElementById(`state-${i}`);
        stEl.textContent = status;
        stEl.style.color = status === 'OPTIMAL' ? '#2ee59d'
          : status === 'REDLINE' ? '#ff4d6d' : '#ffb74d';

        this.drawDial(this.dials[i], rpm);
      }
    }

    drawDial(ctx, rpm) {
      const w = 136, h = 90;
      const cx = w * 0.5, cy = h - 14, r = 52;
      ctx.clearRect(0, 0, w, h);

      // Base arc
      ctx.lineWidth = 9;
      ctx.lineCap = 'round';
      ctx.strokeStyle = 'rgba(255,255,255,0.12)';
      ctx.beginPath();
      ctx.arc(cx, cy, r, Math.PI, 0);
      ctx.stroke();

      // Emerald Optimal Zone (60% to 82%)
      const startGreen = Math.PI + (0.60 * Math.PI);
      const endGreen = Math.PI + (0.82 * Math.PI);
      ctx.strokeStyle = '#2ee59d';
      ctx.beginPath();
      ctx.arc(cx, cy, r, startGreen, endGreen);
      ctx.stroke();

      // Redline Zone (92% to 100%)
      const startRed = Math.PI + (0.92 * Math.PI);
      ctx.strokeStyle = '#ff4d6d';
      ctx.beginPath();
      ctx.arc(cx, cy, r, startRed, 0);
      ctx.stroke();

      // Needle
      const norm = Math.max(0, Math.min(1, rpm / 100));
      const angle = Math.PI + norm * Math.PI;
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(angle);
      ctx.strokeStyle = rpm >= 92 ? '#ff4d6d' : '#ffffff';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.moveTo(-4, 0);
      ctx.lineTo(r - 4, 0);
      ctx.stroke();
      ctx.restore();

      // Center Hub
      ctx.fillStyle = '#4deeea';
      ctx.beginPath();
      ctx.arc(cx, cy, 5, 0, Math.PI * 2);
      ctx.fill();
    }

    /* ---------------- 2D CANVAS WORLD RENDERER ---------------- */
    render() {
      const ctx = this.ctx;
      const w = this.canvas.width;
      const h = this.canvas.height;

      ctx.save();
      if (this.shakeTimer > 0) {
        const dx = (Math.random() - 0.5) * this.shakeIntensity * 2;
        const dy = (Math.random() - 0.5) * this.shakeIntensity * 2;
        ctx.translate(dx, dy);
      }

      // 1. Deep Arctic Fjord Water Gradient
      const waterGrad = ctx.createLinearGradient(0, 0, 0, h);
      if (this.currentLevel === 1) {
        waterGrad.addColorStop(0, '#072235');
        waterGrad.addColorStop(0.5, '#0b344f');
        waterGrad.addColorStop(1, '#061a29');
      } else {
        waterGrad.addColorStop(0, '#071c2e');
        waterGrad.addColorStop(0.5, '#0d2b45');
        waterGrad.addColorStop(1, '#051320');
      }
      ctx.fillStyle = waterGrad;
      ctx.fillRect(0, 0, w, h);

      // Level 2 Borealis Aurora Shimmer
      if (this.currentLevel === 2) {
        const aurora = ctx.createLinearGradient(0, 0, w, h * 0.45);
        aurora.addColorStop(0, 'rgba(46, 229, 157, 0.08)');
        aurora.addColorStop(0.5, 'rgba(77, 238, 234, 0.12)');
        aurora.addColorStop(1, 'rgba(138, 92, 246, 0.06)');
        ctx.fillStyle = aurora;
        ctx.fillRect(0, 0, w, h);
      }

      // 2. Parallax Water Ripples
      const bounds = this.getChannelBounds();
      ctx.strokeStyle = 'rgba(135, 225, 255, 0.09)';
      ctx.lineWidth = 2;
      const offset = (this.elapsed * (this.state === 'PLAYING' ? this.scrollSpeed : 50)) % 90;
      for (let y = offset - 90; y < h; y += 90) {
        for (let x = bounds.left + 40; x < bounds.right - 40; x += 130) {
          ctx.beginPath();
          ctx.moveTo(x, y);
          ctx.quadraticCurveTo(x + 25, y - 6, x + 50, y);
          ctx.stroke();
        }
      }

      // 3. Glacial Fjord Cliffs (Left & Right Walls)
      this.drawFjordWalls(ctx, w, h, bounds);

      // 4. Buoy Gates
      for (const g of this.gates) {
        this.drawGate(ctx, g);
      }

      // 5. Pickups (Cryo-Shards & Hull Repair)
      for (const p of this.pickups) {
        this.drawPickup(ctx, p);
      }

      // 6. Calving Icebergs
      for (const b of this.icebergs) {
        this.drawIceberg(ctx, b);
      }

      // 7. Level 2 Glacier Dam Boss
      if (this.boss) {
        this.drawBoss(ctx, this.boss);
      }

      // 8. Player Glacier-Floe Tachometer Rig
      this.drawPlayerRig(ctx);

      // 9. Particles & Floating Combat/Score Popups
      this.particles.render(ctx);

      ctx.restore();
    }

    drawFjordWalls(ctx, w, h, bounds) {
      // Left Cliff
      const leftGrad = ctx.createLinearGradient(0, 0, bounds.left, 0);
      leftGrad.addColorStop(0, '#0a1926');
      leftGrad.addColorStop(0.75, '#193b52');
      leftGrad.addColorStop(1, '#79c2d9');
      ctx.fillStyle = leftGrad;
      ctx.fillRect(0, 0, bounds.left, h);

      // Right Cliff
      const rightGrad = ctx.createLinearGradient(bounds.right, 0, w, 0);
      rightGrad.addColorStop(0, '#79c2d9');
      rightGrad.addColorStop(0.25, '#193b52');
      rightGrad.addColorStop(1, '#0a1926');
      ctx.fillStyle = rightGrad;
      ctx.fillRect(bounds.right, 0, w - bounds.right, h);

      // Jagged Ice Shelf Edge
      ctx.fillStyle = '#c4f1ff';
      const step = 48;
      const shift = (this.elapsed * (this.state === 'PLAYING' ? this.scrollSpeed : 50)) % step;
      for (let y = shift - step; y < h + step; y += step) {
        ctx.beginPath();
        ctx.moveTo(bounds.left, y);
        ctx.lineTo(bounds.left + 12, y + step * 0.5);
        ctx.lineTo(bounds.left, y + step);
        ctx.fill();

        ctx.beginPath();
        ctx.moveTo(bounds.right, y);
        ctx.lineTo(bounds.right - 12, y + step * 0.5);
        ctx.lineTo(bounds.right, y + step);
        ctx.fill();
      }
    }

    drawGate(ctx, g) {
      const leftX = g.x - g.width * 0.5;
      const rightX = g.x + g.width * 0.5;
      const allOptimal = [0, 1, 2].every(i => this.governor.getShaftStatus(i) === 'OPTIMAL');

      // Laser / Sonar Beam between buoys
      ctx.save();
      ctx.strokeStyle = g.passed
        ? (g.clean ? 'rgba(46, 229, 157, 0.35)' : 'rgba(255, 183, 77, 0.25)')
        : (allOptimal ? '#2ee59d' : '#ffb74d');
      ctx.lineWidth = g.passed ? 2 : 4;
      ctx.setLineDash([10, 8]);
      ctx.beginPath();
      ctx.moveTo(leftX, g.y);
      ctx.lineTo(rightX, g.y);
      ctx.stroke();
      ctx.restore();

      // Buoy Pylons
      [leftX, rightX].forEach(bx => {
        ctx.fillStyle = '#0d2233';
        ctx.beginPath();
        ctx.arc(bx, g.y, 13, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = allOptimal ? '#2ee59d' : '#ffb74d';
        ctx.beginPath();
        ctx.arc(bx, g.y, 7, 0, Math.PI * 2);
        ctx.fill();
      });

      // Gate Number Tag
      ctx.font = '700 11px Consolas, monospace';
      ctx.fillStyle = '#eaf6ff';
      ctx.textAlign = 'center';
      ctx.fillText(`GATE 0${g.index}`, g.x, g.y - 10);
    }

    drawPickup(ctx, p) {
      const y = p.y + Math.sin(p.bob) * 4;
      ctx.save();
      ctx.translate(p.x, y);
      if (p.type === 'shard') {
        ctx.fillStyle = '#ffb74d';
        ctx.strokeStyle = '#fff3d6';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(0, -13);
        ctx.lineTo(10, 0);
        ctx.lineTo(0, 13);
        ctx.lineTo(-10, 0);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      } else {
        ctx.fillStyle = '#2ee59d';
        ctx.beginPath();
        ctx.arc(0, 0, 12, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#04141c';
        ctx.fillRect(-6, -2, 12, 4);
        ctx.fillRect(-2, -6, 4, 12);
      }
      ctx.restore();
    }

    drawIceberg(ctx, b) {
      ctx.save();
      ctx.translate(b.x, b.y);
      if (b.fallingTimer > 0) {
        // Calving shadow warning indicator
        ctx.strokeStyle = '#ff4d6d';
        ctx.lineWidth = 2;
        ctx.setLineDash([5, 5]);
        ctx.beginPath();
        ctx.arc(0, 0, b.r * (1 + b.fallingTimer * 0.4), 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
        return;
      }

      ctx.rotate(b.rot);
      ctx.fillStyle = '#b8ebff';
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 2;
      ctx.beginPath();
      const sides = 7;
      for (let i = 0; i < sides; i++) {
        const ang = (i / sides) * Math.PI * 2;
        const rad = b.r * (0.82 + (i % 2) * 0.24);
        const px = Math.cos(ang) * rad;
        const py = Math.sin(ang) * rad;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }

    drawBoss(ctx, boss) {
      ctx.save();
      ctx.translate(boss.x, boss.y);
      ctx.fillStyle = boss.flash > 0 ? '#ffffff' : '#6ec6e6';
      ctx.strokeStyle = '#eaf6ff';
      ctx.lineWidth = 3;
      ctx.fillRect(-boss.width * 0.5, -boss.height * 0.5, boss.width, boss.height);
      ctx.strokeRect(-boss.width * 0.5, -boss.height * 0.5, boss.width, boss.height);

      // Boss HP Bar
      ctx.fillStyle = '#05121d';
      ctx.fillRect(-70, -boss.height * 0.5 - 16, 140, 8);
      ctx.fillStyle = '#ff4d6d';
      ctx.fillRect(-70, -boss.height * 0.5 - 16, 140 * (boss.hp / boss.maxHp), 8);

      // Harmonic Lock Beam from player when breaking boss
      if (boss.breakerCharge > 0) {
        ctx.strokeStyle = '#4deeea';
        ctx.lineWidth = 3 + boss.breakerCharge * 4;
        ctx.beginPath();
        ctx.moveTo(0, boss.height * 0.5);
        ctx.lineTo(this.rig.x - boss.x, this.rig.y - boss.y - 35);
        ctx.stroke();
      }
      ctx.restore();
    }

    drawPlayerRig(ctx) {
      const r = this.rig;
      ctx.save();
      ctx.translate(r.x, r.y);

      if (r.invuln > 0 && Math.floor(r.invuln * 16) % 2 === 0) {
        ctx.globalAlpha = 0.5;
      }

      // Glacier-Floe Pontoon Base
      ctx.fillStyle = '#a5e3f7';
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(0, -44);
      ctx.lineTo(32, -16);
      ctx.lineTo(28, 36);
      ctx.lineTo(-28, 36);
      ctx.lineTo(-32, -16);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Industrial Tachometer Deck Housing
      ctx.fillStyle = '#10283d';
      ctx.fillRect(-19, -14, 38, 42);

      // 3 Spinning Coupled Flywheels on the Rig Deck
      for (let i = 0; i < 3; i++) {
        const fy = -6 + i * 13;
        const rpm = this.governor.shafts[i].rpm;
        const status = this.governor.getShaftStatus(i);
        const spin = this.elapsed * (rpm * 0.25);

        ctx.save();
        ctx.translate(0, fy);
        ctx.rotate(spin);
        ctx.strokeStyle = status === 'OPTIMAL' ? '#2ee59d'
          : status === 'REDLINE' ? '#ff4d6d' : '#ffb74d';
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.arc(0, 0, 6, 0, Math.PI * 2);
        ctx.moveTo(-6, 0);
        ctx.lineTo(6, 0);
        ctx.stroke();
        ctx.restore();
      }

      // Cryo-Shield Aura if active
      if (this.governor.cryoActiveTimer > 0) {
        ctx.strokeStyle = '#4deeea';
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.arc(0, 0, 50, 0, Math.PI * 2);
        ctx.stroke();
      }

      ctx.restore();
    }
  }

  window.addEventListener('DOMContentLoaded', () => {
    window.fjordGame = new FjordTachometerGame();
  });
})();