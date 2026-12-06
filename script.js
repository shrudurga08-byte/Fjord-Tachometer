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
