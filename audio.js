// Vorm - sound. Only the recorded sounds that come with the game, nothing generated:
// hand hits on the ground, the grassland ambience, the Mimic's voice, its footsteps (only in its
// true form) and the sound of it coming out of its disguise.
(function (V) {
  'use strict';

  // the sound files (next to index.html)
  V.SFX = {
    grass: 'Grass_Hit_Sound.mp3',
    ambience: 'Grasslands_Ambience.mp3',
    step: 'Mimic_Footstep_ONLY_when_unmimiced.mp3',
    untransform: 'Mimic_Untransform_Intentionally_Loud.mp3',
    tap2: 'Level_2_hit_sound.mp3',
    spin: 'spin_dreidel_.mp3',
    door: 'Open_Door.mp3',
    blackout: 'RepeatBlackscreenAudio.mp3',
    looks: 'everyone_looks_at_you_event.mp3',
    death: 'death_sound.mp3',
    wood: 'wood_hit_sound.mp3',
    concrete: 'poolrooms_hit_sound.mp3',
    splash: 'splash.mp3',
    valve: 'valve_turn.mp3',
    key: 'keyboard_key_tap.mp3',
  };
  // sounds to trim, and the peak to bring them to (0 = trim only)
  const TRIM = { grass: 0.85, tap2: 0.85, wood: 0.85, concrete: 0.85, splash: 0.85, key: 0.7, valve: 0.75, step: 0, spin: 0 };
  function trimNorm(ctx, b, peakTo) {
    const n = b.length, ch = b.numberOfChannels, sr = b.sampleRate;
    let peak = 0;
    for (let c = 0; c < ch; c++) { const d = b.getChannelData(c); for (let i = 0; i < n; i++) { const v = Math.abs(d[i]); if (v > peak) peak = v; } }
    if (peak < 1e-5) return b;
    const th = Math.max(peak * 0.06, 0.002);
    let first = n;
    for (let c = 0; c < ch; c++) { const d = b.getChannelData(c); for (let i = 0; i < first; i++) if (Math.abs(d[i]) > th) { first = i; break; } }
    const start = Math.max(0, first - Math.round(sr * 0.003)), len = n - start;
    if (len < sr * 0.02) return b;
    const k = peakTo > 0 ? peakTo / peak : 1, out = ctx.createBuffer(ch, len, sr);
    for (let c = 0; c < ch; c++) {
      const d = b.getChannelData(c), o = out.getChannelData(c);
      for (let i = 0; i < len; i++) o[i] = d[start + i] * k * (i < 64 ? i / 64 : 1);
    }
    return out;
  }
  // what a hand sounds like on each thing: grass in the field, metal in the vents, concrete in the Poolrooms,
  // wood on anything wooden (trees and their canopies, logs, the door, the desk, signs), concrete on rocks, grass on bushes
  const WOODY = { trunk: 1, branch: 1, leaves: 1, log: 1, post: 1, sign: 1, stump: 1, wood: 1, radio: 1 }; // anything on a tree is the tree; bushes are grass
  function hitSound(kind, level) {
    if (level === 2) return 'tap2';
    if (level === 3) return 'concrete';
    if (WOODY[kind]) return 'wood';
    if (kind === 'rock') return 'concrete';
    return 'grass';
  }

  class Sound {
    constructor() { this.ctx = null; this.vol = 0.8; this.buf = {}; }

    start() {
      if (this.ctx) { if (this.ctx.state === 'suspended') this.ctx.resume(); return; }
      const AC = self.AudioContext || self.webkitAudioContext;
      if (!AC) return;
      const c = (this.ctx = new AC());
      this.master = c.createGain(); this.master.gain.value = this.vol; this.master.connect(c.destination);
      if (this.waitingVoices) for (const [id, st] of [...this.waitingVoices]) this.voiceAdd(id, st);
    }
    setVolume(v) { this.vol = v; if (this.master) this.master.gain.value = v; }

    // decoded sound files arrive here
    loaded(name, buf) {
      // short hit sounds start the instant you touch something: cut the silence at the front of the
      // recording (up to 0.2 s in these files), and even out how loud they are
      if (TRIM[name] !== undefined && this.ctx) buf = trimNorm(this.ctx, buf, TRIM[name]);
      this.buf[name] = buf;
      if (name === 'ambience') this.ambience();
    }

    // the field: the ambience is kept as quiet as it was recorded. It fades in and out on its own,
    // so copies are overlapped (each starts while the last one fades) instead of looped with a gap.
    ambience() {
      const c = this.ctx, b = this.buf.ambience;
      if (!c || !b || this.ambOn) return;
      this.ambOn = true;
      this.ambGain = c.createGain(); this.ambGain.gain.value = this.ambLevel || 2; this.ambGain.connect(this.master);
      const skip = Math.min(0.7, b.duration * 0.1), every = Math.max(1, b.duration - skip - 2.1);
      let next = c.currentTime + 0.05;
      const tick = () => {
        if (!this.ctx) return;
        while (next < c.currentTime + 1.5) {
          const s = c.createBufferSource(); s.buffer = b;
          s.connect(this.ambGain); s.start(next, skip);
          next += every;
        }
      };
      tick(); this.ambTimer = setInterval(tick, 500);
    }

    // ambience loudness: 2x in the field, 3x in the vents
    setAmbience(level) { this.ambLevel = level; if (this.ambGain) this.ambGain.gain.setTargetAtTime(level * (this.ambDuck === undefined ? 1 : this.ambDuck), this.ctx.currentTime, 0.4); }
    // the world going quiet (1 = normal, 0 = silent)
    duck(k, sec = 0.6) { this.ambDuck = k; if (this.ambGain) this.ambGain.gain.setTargetAtTime((this.ambLevel || 2) * k, this.ctx.currentTime, sec / 3); }

    // ----- voice chat: each other player's voice comes from their head, quieter with distance
    voiceAdd(id, stream) {
      this.voices = this.voices || new Map(); this.waitingVoices = this.waitingVoices || new Map();
      if (!this.ctx) { this.waitingVoices.set(id, stream); return; }
      this.voiceDrop(id);
      const c = this.ctx;
      // Chrome only plays a remote WebRTC stream through Web Audio if it is also on a (muted) media element
      const el = new Audio(); el.muted = true; el.srcObject = stream; el.play().catch(() => {});
      const src = c.createMediaStreamSource(stream), g = c.createGain(), p = c.createPanner();
      g.gain.value = 0; p.panningModel = 'HRTF'; p.distanceModel = 'inverse'; p.refDistance = 1.2; p.rolloffFactor = 1.0; p.maxDistance = 80;
      src.connect(g); g.connect(p); p.connect(this.master);
      this.voices.set(id, { el, src, g, p });
    }
    voicePos(id, pos, audible) {
      const v = this.voices && this.voices.get(id); if (!v) return;
      const t = this.ctx.currentTime;
      if (v.p.positionX) { v.p.positionX.setTargetAtTime(pos[0], t, 0.05); v.p.positionY.setTargetAtTime(pos[1], t, 0.05); v.p.positionZ.setTargetAtTime(pos[2], t, 0.05); } else v.p.setPosition(pos[0], pos[1], pos[2]);
      v.g.gain.setTargetAtTime(audible ? 1.3 : 0, t, 0.1);
    }
    voiceDrop(id) {
      if (this.waitingVoices) this.waitingVoices.delete(id);
      const v = this.voices && this.voices.get(id); if (!v) return;
      try { v.src.disconnect(); v.g.disconnect(); v.p.disconnect(); v.el.srcObject = null; } catch (e) {}
      this.voices.delete(id);
    }
    // the Mimic stops talking mid-line
    stopLine() { if (this.mSrc) { try { this.mSrc.stop(this.ctx.currentTime + 0.05); } catch (e) {} this.mSrc = null; } }

    // a hand hitting something; speed in m/s; side -1 left, +1 right; level 2 has its own hit sound
    tap(kind, speed, side, level) {
      const c = this.ctx, b = this.buf[hitSound(kind, level)] || this.buf.grass;
      if (!c || !b || kind === 'wall' || kind === 'keys') return;
      const s = c.createBufferSource(), g = c.createGain();
      s.buffer = b; s.playbackRate.value = 0.93 + Math.random() * 0.14;
      g.gain.value = Math.min(1.1, 0.42 + speed * 0.22);
      s.connect(g);
      if (c.createStereoPanner) { const p = c.createStereoPanner(); p.pan.value = side * 0.4; g.connect(p); p.connect(this.master); }
      else g.connect(this.master);
      s.start();
    }

    // one sound, straight in your ears. sec: cut it off after this long (with a short fade)
    play(name, gain = 1, sec = 0, loop = false) {
      const c = this.ctx, b = this.buf[name]; if (!c || !b) return null;
      const s = c.createBufferSource(), g = c.createGain();
      s.buffer = b; s.loop = loop; g.gain.value = gain; s.connect(g); g.connect(this.master);
      const t = c.currentTime; s.start(t);
      if (sec > 0) { g.gain.setValueAtTime(gain, t + Math.max(0, sec - 0.25)); g.gain.linearRampToValueAtTime(0.0001, t + sec); s.stop(t + sec + 0.05); }
      return { stop: () => { try { const n = c.currentTime; g.gain.cancelScheduledValues(n); g.gain.setValueAtTime(g.gain.value, n); g.gain.linearRampToValueAtTime(0.0001, n + 0.15); s.stop(n + 0.2); } catch (e) {} } };
    }
    // one sound from a place in the world
    playAt(name, pos, gain = 1, rate = 1) {
      const c = this.ctx, b = this.buf[name]; if (!c || !b) return;
      const p = c.createPanner(); p.panningModel = 'HRTF'; p.distanceModel = 'inverse'; p.refDistance = 1.5; p.rolloffFactor = 1.2; p.maxDistance = 120;
      if (p.positionX) { p.positionX.value = pos[0]; p.positionY.value = pos[1]; p.positionZ.value = pos[2]; } else p.setPosition(pos[0], pos[1], pos[2]);
      const s = c.createBufferSource(), g = c.createGain(); s.buffer = b; g.gain.value = gain; s.playbackRate.value = rate;
      s.connect(g); g.connect(p); p.connect(this.master); s.start();
    }

    // ----- the mimic: one positional voice that follows it around
    mimicSetup() {
      const c = this.ctx; if (!c || this.mPan) return;
      const p = (this.mPan = c.createPanner());
      p.panningModel = 'HRTF'; p.distanceModel = 'inverse'; p.refDistance = 1.8; p.rolloffFactor = 1.1; p.maxDistance = 200;
      this.mAn = c.createAnalyser(); this.mAn.fftSize = 512; this.mBuf = new Float32Array(512);
      this.mGain = c.createGain(); this.mGain.gain.value = 1.0;
      this.mGain.connect(p); this.mGain.connect(this.mAn); p.connect(this.master);
      // the untransform is meant to be loud: same direction, but no quieter with distance
      const u = (this.uPan = c.createPanner());
      u.panningModel = 'HRTF'; u.distanceModel = 'linear'; u.rolloffFactor = 0; u.refDistance = 1; u.maxDistance = 10000;
      u.connect(this.master);
    }
    mimicPos(pos) {
      if (!this.mPan) return;
      const t = this.ctx.currentTime;
      for (const p of [this.mPan, this.uPan]) {
        if (p.positionX) { p.positionX.setTargetAtTime(pos[0], t, 0.03); p.positionY.setTargetAtTime(pos[1], t, 0.03); p.positionZ.setTargetAtTime(pos[2], t, 0.03); }
        else p.setPosition(pos[0], pos[1], pos[2]);
      }
    }
    playLine(buf, monster) {
      this.mimicSetup(); if (!this.mPan || !buf) return;
      if (this.mSrc) { try { this.mSrc.stop(); } catch (e) {} }
      const c = this.ctx, s = (this.mSrc = c.createBufferSource());
      s.buffer = buf; s.playbackRate.value = monster ? 0.74 : 0.985 + Math.random() * 0.03;
      if (monster) {
        if (!this.mRough) {
          const sh = (this.mRough = c.createWaveShaper()), curve = new Float32Array(256);
          for (let i = 0; i < 256; i++) { const x = i / 128 - 1; curve[i] = Math.tanh(x * 3.2); }
          sh.curve = curve;
          const g = c.createGain(); g.gain.value = 1.5; sh.connect(g); g.connect(this.mGain);
        }
        s.connect(this.mRough);
      } else s.connect(this.mGain);
      s.start();
    }
    mimicLevel() {
      if (!this.mAn) return 0;
      this.mAn.getFloatTimeDomainData(this.mBuf);
      let s = 0; for (let i = 0; i < this.mBuf.length; i++) s += this.mBuf[i] * this.mBuf[i];
      return Math.sqrt(s / this.mBuf.length);
    }
    // the disguise coming off
    untransform(pos) {
      this.mimicSetup(); const c = this.ctx, b = this.buf.untransform;
      if (!c || !b) return;
      if (pos) this.mimicPos(pos);
      const s = c.createBufferSource(); s.buffer = b; s.connect(this.uPan); s.start();
    }
    // its footsteps, only in its true form
    step(k) {
      this.mimicSetup(); const c = this.ctx, b = this.buf.step;
      if (!c || !b) return;
      const s = c.createBufferSource(), g = c.createGain();
      s.buffer = b; s.playbackRate.value = 0.94 + Math.random() * 0.12;
      g.gain.value = 0.6 + 0.6 * k;
      s.connect(g); g.connect(this.mPan); s.start();
    }

    // the mimic footstep from somewhere in the world (Blood and Siphus use it too)
    stepAt(pos, gain = 1, rate = 1) {
      const c = this.ctx, b = this.buf.step; if (!c || !b) return;
      const p = c.createPanner(); p.panningModel = 'HRTF'; p.distanceModel = 'inverse'; p.refDistance = 2.2; p.rolloffFactor = 1.0; p.maxDistance = 150;
      if (p.positionX) { p.positionX.value = pos[0]; p.positionY.value = pos[1]; p.positionZ.value = pos[2]; } else p.setPosition(pos[0], pos[1], pos[2]);
      const s = c.createBufferSource(), g = c.createGain(); s.buffer = b; s.playbackRate.value = rate * (0.92 + Math.random() * 0.16); g.gain.value = gain;
      s.connect(g); g.connect(p); p.connect(this.master); s.start();
    }
    // the mimic scream from a moving thing: returns something to move it with
    screamAt(pos, gain = 1.2) {
      const c = this.ctx, b = this.buf.untransform; if (!c || !b) return null;
      const p = c.createPanner(); p.panningModel = 'HRTF'; p.distanceModel = 'inverse'; p.refDistance = 6; p.rolloffFactor = 0.6; p.maxDistance = 400;
      const set = (q) => { if (p.positionX) { const t = c.currentTime; p.positionX.setTargetAtTime(q[0], t, 0.03); p.positionY.setTargetAtTime(q[1], t, 0.03); p.positionZ.setTargetAtTime(q[2], t, 0.03); } else p.setPosition(q[0], q[1], q[2]); };
      if (p.positionX) { p.positionX.value = pos[0]; p.positionY.value = pos[1]; p.positionZ.value = pos[2]; } else p.setPosition(pos[0], pos[1], pos[2]);
      const s = c.createBufferSource(), g = c.createGain(); s.buffer = b; g.gain.value = gain;
      s.connect(g); g.connect(p); p.connect(this.master); s.start();
      return { move: set, stop: () => { try { const n = c.currentTime; g.gain.setValueAtTime(g.gain.value, n); g.gain.linearRampToValueAtTime(0.0001, n + 0.12); s.stop(n + 0.15); } catch (e) {} } };
    }

    listener(pos, q) {
      const c = this.ctx; if (!c) return;
      const L = c.listener, f = V.m.qrot(q, [0, 0, -1]), u = V.m.qrot(q, [0, 1, 0]);
      if (L.positionX) {
        const t = c.currentTime;
        L.positionX.setTargetAtTime(pos[0], t, 0.02); L.positionY.setTargetAtTime(pos[1], t, 0.02); L.positionZ.setTargetAtTime(pos[2], t, 0.02);
        L.forwardX.setTargetAtTime(f[0], t, 0.02); L.forwardY.setTargetAtTime(f[1], t, 0.02); L.forwardZ.setTargetAtTime(f[2], t, 0.02);
        L.upX.setTargetAtTime(u[0], t, 0.02); L.upY.setTargetAtTime(u[1], t, 0.02); L.upZ.setTargetAtTime(u[2], t, 0.02);
      } else { L.setPosition(pos[0], pos[1], pos[2]); L.setOrientation(f[0], f[1], f[2], u[0], u[1], u[2]); }
    }
  }

  V.Sound = Sound;
  V.hitSound = hitSound;
})(globalThis.V || (globalThis.V = {}));
