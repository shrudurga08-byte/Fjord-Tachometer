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
