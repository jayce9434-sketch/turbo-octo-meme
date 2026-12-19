// Vorm - what happens in the Poolrooms: turning the valves, catching the fish, the bucket, the pikes.
// Everyone on level 3 shares the valves and the bucket; each headset swims its own fish around.
(function (V) {
  'use strict';
  const M = V.m;
  const TURNS = 4, FULL = TURNS * Math.PI * 2;
  const rand = (a, b) => a + Math.random() * (b - a);

  class PoolGame {
    constructor(app) {
      this.app = app; this.w = app.worlds[3];
      this.valves = this.w.valves.map((v) => {
        const u = [-v.n[2], 0, v.n[0]];
        return { v, u, prog: 0, done: false, hand: -1, last: 0, tick: 0, model: new Float32Array(16) };
      });
      this.fish = this.w.fish.concat(this.w.wildPikes).map((f) => ({ k: f.k, kind: f.kind, wild: !!f.wild, home: f.pool, pool: this.w.poolInfo(f.pool), pos: [0, 0, 0], yaw: 0, pitch: 0, tgt: null, mode: 'swim', hand: -1, vy: 0, wig: Math.random() * 6, biteCD: 0, dart: 0, holdBite: rand(2.5, 5), model: new Float32Array(16) }));
      this.bucketMask = 0; this.grabbing = [false, false]; this.gripWas = [0, 0];
      this.bucketModel = M.m4compose(this.w.bucket.pos, [0, 0, 0, 1], 1, new Float32Array(16));
      this.texV = null; this.texF = null; this.shown = '';
      this.reset();
    }
    reset() {
      for (const s of this.valves) { s.prog = 0; s.done = false; s.hand = -1; }
      this.bucketMask = 0;
      for (const f of this.fish) this.home(f);
    }
    home(f) {
      f.pool = this.w.poolInfo(f.home); f.mode = 'swim'; f.hand = -1;
      f.pos = [rand(f.pool.x0, f.pool.x1), f.kind === 'octo' ? f.pool.y0 : rand(f.pool.y0, f.pool.y1), rand(f.pool.z0, f.pool.z1)];
      f.tgt = null;
    }
    valvesDone() { return this.valves.filter((s) => s.done).length; }
    fishDone() { let n = 0; for (let k = 0; k < 3; k++) if (this.bucketMask & (1 << k)) n++; return n; }
    complete() { return this.valvesDone() === 5 && this.fishDone() === 3; }

    // ---------- every frame (only while on level 3)
    update(now, dt, headW, hands, grip, remotes) {
      this.grip = grip;
      const A = this.app;
      this.merge(remotes, now);
      const canAct = !A.dead && !A.trans;
      for (let i = 0; i < 2; i++) {
        const g = grip[i], press = g > 0.62 && this.gripWas[i] <= 0.62, rel = g < 0.35;
        this.gripWas[i] = g;
        if (press && canAct) this.grab(i, hands[i], now);
        if (rel) this.release(i, now);
      }
      for (const s of this.valves) this.valveFrame(s, hands, now);
      this.splashes([hands[0], hands[1], headW], dt);
      for (const f of this.fish) this.fishFrame(f, dt, now, headW, hands);
      if (this.valvesDone() === 5) A.badge('valves');
      if (this.fishDone() === 3) A.badge('fish');
    }
    // anything of yours breaking the surface of a pool makes a splash
    splashes(pts, dt) {
      const W = this.w, Y = W.WATER;
      this.prevPts = this.prevPts || pts.map((p) => p.slice());
      pts.forEach((p, i) => {
        const q = this.prevPts[i], v = Math.abs(p[1] - q[1]) / Math.max(dt, 1e-3);
        if (W.isPoolAt(p[0], p[2]) && (q[1] - Y) * (p[1] - Y) < 0 && v > 0.35 && (this.splashT || 0) <= 0) {
          this.app.sound.playAt('splash', [p[0], Y, p[2]], Math.min(1.3, 0.35 + v * 0.3) * (i === 2 ? 1.3 : 1), i === 2 ? 0.85 : 0.95 + Math.random() * 0.15);
          this.splashT = 0.12;
        }
        M.copy(p, q);
      });
      this.splashT = Math.max(0, (this.splashT || 0) - dt);
    }
    grab(i, h, now) {
      // a valve wheel first, then a fish
      for (const s of this.valves) {
        if (s.done || s.hand >= 0) continue;
        const d = M.sub(h, s.v.pos), pl = M.dot(d, s.v.n), rr = Math.hypot(M.dot(d, s.u), d[1]);
        if (Math.abs(pl) < 0.2 && rr < s.v.r + 0.16) { s.hand = i; s.last = Math.atan2(d[1], M.dot(d, s.u)); this.app.buzz(i, 0.5, 30); return; }
      }
      let best = null, bd = 0.3;
      for (const f of this.fish) {
        if (f.mode === 'held' || f.mode === 'bucket' || f.mode === 'remote') continue;
        const d = this.reach(f, h); if (d < bd) { bd = d; best = f; }
      }
      if (best) this.catch(best, i);
    }
    // how far a hand is from a fish: from its centre, or for a pike anywhere along its long body
    reach(f, h) {
      if (f.kind !== 'pike') return M.dist(h, f.pos) - 0.02;
      const ax = [Math.sin(f.yaw) * Math.cos(f.pitch), -Math.sin(f.pitch), Math.cos(f.yaw) * Math.cos(f.pitch)];
      return V.segDist ? V.segDist(h, M.addScaled(f.pos, ax, -0.36), M.addScaled(f.pos, ax, 0.38)) : M.dist(h, f.pos);
    }
    catch(f, i) { f.mode = 'held'; f.hand = i; f.holdBite = rand(4, 8); f.dart = 0; this.app.buzz(i, 0.6, 50); }
    release(i, now) {
      for (const s of this.valves) if (s.hand === i) s.hand = -1;
      for (const f of this.fish) {
        if (f.mode !== 'held' || f.hand !== i) continue;
        f.hand = -1;
        const b = this.w.bucket.pos;
        if (Math.hypot(f.pos[0] - b[0], f.pos[2] - b[2]) < 0.4 && f.pos[1] > b[1] - 0.05 && f.pos[1] < b[1] + 1.1) this.toBucket(f);
        else { f.mode = 'fall'; f.vy = 0; }
      }
    }
    toBucket(f) {
      const bit = f.kind === 'clown' ? 0 : f.kind === 'octo' ? 1 : 2;
      f.mode = 'bucket'; this.bucketMask |= 1 << bit;
      this.app.sound.playAt('splash', [this.w.bucket.pos[0], 0.4, this.w.bucket.pos[2]], 0.7, 1.15);
      this.app.buzz(0, 0.3, 40); this.app.buzz(1, 0.3, 40);
    }
    valveFrame(s, hands, now) {
      if (s.hand >= 0) {
        const h = hands[s.hand], d = M.sub(h, s.v.pos);
        if (M.len(d) > 0.75) { s.hand = -1; }
        else {
          const x = M.dot(d, s.u), y = d[1], rr = Math.hypot(x, y);
          if (rr > 0.06) {
            const a = Math.atan2(y, x), da = M.angWrap(a - s.last); s.last = a;
            s.prog += M.clamp(da, -0.6, 0.6);
            const tk = Math.floor(Math.abs(s.prog) / 0.52);
            if (tk !== s.tick) { s.tick = tk; this.app.buzz(s.hand, 0.35, 18); }
            const qt = Math.floor(Math.abs(s.prog) / (Math.PI / 2));
            if (qt !== s.qt) { s.qt = qt; this.app.sound.playAt('valve', s.v.pos, 0.85, 0.92 + Math.random() * 0.16); }
            if (Math.abs(s.prog) >= FULL) {
              s.prog = Math.sign(s.prog) * FULL; s.done = true; s.hand = -1;
              this.app.sound.playAt('valve', s.v.pos, 1.1, 0.7);
              this.app.buzz(0, 0.8, 90); this.app.buzz(1, 0.8, 90);
            }
          }
        }
      }
      const q = M.qmul(M.qfromUnit([0, 0, 1], s.v.n), M.qaxis([0, 0, 1], s.prog));
      M.m4compose(s.v.pos, q, 1, s.model);
    }
    fishFrame(f, dt, now, headW, hands) {
      const P = f.pool, A = this.app;
      f.biteCD = Math.max(0, f.biteCD - dt);
      f.wig += dt * (f.mode === 'held' || f.mode === 'floor' ? 22 : f.dart > 0 ? 16 : 7);
      if (f.mode === 'swim') {
        let sp = f.kind === 'pike' ? 0.45 : f.kind === 'octo' ? 0.16 : 0.32, aim = null;
        // pikes go for anything of yours that comes into their water
        if (f.kind === 'pike' && !A.dead) {
          const pts = [headW, hands[0], hands[1]];
          let pi = -1, pd = 1.7;
          pts.forEach((p, i) => { if (p[1] < this.w.WATER && p[0] > P.x0 - 0.4 && p[0] < P.x1 + 0.4 && p[2] > P.z0 - 0.4 && p[2] < P.z1 + 0.4) { const d = M.dist(p, f.pos); if (d < pd) { pd = d; pi = i; } } });
          if (pi >= 0 && f.biteCD <= 0) {
            aim = pts[pi]; sp = 3.0; f.dart = 0.3;
            if (pi > 0 && (this.grip[pi - 1] || 0) > 0.6 && this.reach(f, pts[pi]) < 0.32) { this.catch(f, pi - 1); return this.fishFrame(f, 0, now, headW, hands); }
            if (pd < 0.24) { this.bite(pi === 0 ? 'head' : pi - 1, now, f); f.biteCD = 3; f.tgt = null; }
          } else f.dart = Math.max(0, f.dart - dt);
        }
        if (!aim) {
          if (!f.tgt || M.dist(f.tgt, f.pos) < 0.15) f.tgt = [rand(P.x0, P.x1), f.kind === 'octo' ? P.y0 : rand(P.y0, P.y1), rand(P.z0, P.z1)];
          aim = f.tgt;
        }
        const d = M.sub(aim, f.pos), L = M.len(d);
        if (L > 1e-3) {
          const want = Math.atan2(d[0], d[2]), err = M.angWrap(want - f.yaw);
          f.yaw += M.clamp(err, -dt * (f.dart > 0 ? 9 : 2.4), dt * (f.dart > 0 ? 9 : 2.4));
          const go = Math.min(L, sp * dt * M.clamp(Math.cos(err) + 0.4, 0.2, 1));
          f.pos[0] += (d[0] / L) * go; f.pos[1] += (d[1] / L) * go; f.pos[2] += (d[2] / L) * go;
          f.pitch = M.clamp(-Math.asin(M.clamp(d[1] / L, -1, 1)), -0.5, 0.5) * 0.6;
        }
        f.pos[0] = M.clamp(f.pos[0], P.x0, P.x1); f.pos[2] = M.clamp(f.pos[2], P.z0, P.z1); f.pos[1] = M.clamp(f.pos[1], P.y0, P.y1 + 0.05);
      } else if (f.mode === 'held') {
        const h = hands[f.hand];
        f.pos = [h[0], h[1] - 0.07, h[2]];
        f.yaw += M.angWrap(Math.atan2(h[0] - headW[0], h[2] - headW[2]) + Math.PI / 2 - f.yaw) * Math.min(1, dt * 6);
        f.pitch = 1.0;
        // a pike out of the water thrashes and bites the hand holding it
        if (f.kind === 'pike') {
          f.holdBite -= dt;
          if (f.holdBite <= 0) { f.holdBite = rand(4, 8); if (Math.random() < 0.25) { const hd = f.hand; f.mode = 'fall'; f.vy = 0; f.hand = -1; this.bite(hd, now, f, 0.1); } }
        }
      } else if (f.mode === 'fall') {
        f.vy -= 9.8 * dt; f.pos[1] += f.vy * dt; f.pitch = 0;
        const g = this.w.heightAt(f.pos[0], f.pos[2]), b = this.w.bucket.pos;
        if (Math.hypot(f.pos[0] - b[0], f.pos[2] - b[2]) < 0.26 && f.pos[1] < b[1] + 0.42) this.toBucket(f);
        else if (this.w.isPoolAt(f.pos[0], f.pos[2]) && f.pos[1] < this.w.WATER) { this.app.sound.playAt('splash', f.pos, 0.9); f.mode = 'swim'; f.pool = this.w.poolInfo(this.w.cellAt(f.pos[0], f.pos[2])); f.tgt = null; }
        else if (f.pos[1] <= g + 0.04) { f.pos[1] = g + 0.04; f.mode = 'floor'; f.vy = 0; }
      } else if (f.mode === 'floor') {
        f.pitch = 0; f.pos[1] = this.w.heightAt(f.pos[0], f.pos[2]) + 0.04 + Math.max(0, Math.sin(f.wig * 0.35)) * 0.05;
      }
      // pose
      let q;
      if (f.mode === 'bucket') {
        const b = this.w.bucket.pos, slot = f.kind === 'clown' ? 0 : f.kind === 'octo' ? 1 : 2, a = slot * 2.1;
        f.pos = [b[0] + Math.cos(a) * 0.07, b[1] + (f.kind === 'pike' ? 0.3 : f.kind === 'octo' ? 0.16 : 0.32), b[2] + Math.sin(a) * 0.07];
        q = f.kind === 'pike' ? M.qmul(M.qyaw(a), M.qaxis([1, 0, 0], -0.75)) : f.kind === 'octo' ? M.qyaw(a) : M.qmul(M.qyaw(a), M.qaxis([1, 0, 0], -0.9));
      } else if (f.kind === 'octo') {
        q = M.qmul(M.qyaw(f.yaw), M.qaxis([1, 0, 0], f.mode === 'held' ? Math.PI : 0));
      } else {
        const wag = Math.sin(f.wig) * (f.mode === 'held' || f.mode === 'floor' ? 0.45 : 0.16);
        q = M.qmul(M.qyaw(f.yaw + wag), M.qaxis([1, 0, 0], f.pitch));
        if (f.mode === 'floor') q = M.qmul(q, M.qaxis([0, 0, 1], Math.PI / 2 + Math.sin(f.wig * 0.35) * 0.3));
      }
      const sc = f.kind === 'octo' ? [1 + 0.06 * Math.sin(f.wig * 0.6), 1 - 0.08 * Math.sin(f.wig * 0.6), 1 + 0.06 * Math.sin(f.wig * 0.6)] : 1;
      M.m4compose(f.pos, q, sc, f.model);
    }
    // a pike bit you: a red flash and a hard buzz. Sometimes that's the end of you.
    bite(where, now, f, killChance) {
      const A = this.app;
      A.bite = { t0: now, a0: 0.55, a: 0.55, ms: 900 };
      if (where === 'head') { A.buzz(0, 1, 160); A.buzz(1, 1, 160); } else A.buzz(where, 1, 220);
      A.badge('bitten');
      const kc = killChance !== undefined ? killChance : where === 'head' ? 0.4 : 0.2;
      if (Math.random() < kc) A.die(now, 'pike');
    }

    // ---------- sharing with everyone else down here
    xtra() {
      const o = { vp: this.valves.map((s) => Math.round(s.prog * 20) / 20), fb: this.bucketMask };
      const held = this.fish.find((f) => f.mode === 'held');
      if (held) o.fc = [held.k, Math.round(held.pos[0] * 100) / 100, Math.round(held.pos[1] * 100) / 100, Math.round(held.pos[2] * 100) / 100];
      return o;
    }
    merge(remotes, now) {
      const carried = new Map();
      for (const [, r] of remotes) {
        if (!r.x || r.x.lv !== 3 || performance.now() - r.last > 3000) continue;
        if (Array.isArray(r.x.vp)) r.x.vp.forEach((p, k) => {
          const s = this.valves[k]; if (!s || s.hand >= 0 || typeof p !== 'number') return;
          if (Math.abs(p) > Math.abs(s.prog) + 0.01) {
            const q0 = Math.floor(Math.abs(s.prog) / (Math.PI / 2)), q1 = Math.floor(Math.abs(p) / (Math.PI / 2));
            if (q1 !== q0) this.app.sound.playAt('valve', s.v.pos, 0.7, 0.92 + Math.random() * 0.16); // someone else turning it
            s.prog = M.clamp(p, -FULL, FULL); s.qt = q1;
            if (Math.abs(p) >= FULL - 0.01 && !s.done) { s.done = true; this.app.sound.playAt('valve', s.v.pos, 1, 0.7); }
          }
        });
        if (typeof r.x.fb === 'number') {
          const fresh = r.x.fb & 7 & ~this.bucketMask;
          if (fresh) { this.bucketMask |= fresh; for (const f of this.fish) { const bit = f.kind === 'clown' ? 0 : f.kind === 'octo' ? 1 : 2; if (!f.wild && fresh & (1 << bit)) f.mode = 'bucket'; } }
        }
        if (Array.isArray(r.x.fc)) carried.set(r.x.fc[0], r.x.fc);
      }
      for (const f of this.fish) {
        const c = carried.get(f.k);
        if (c && f.mode !== 'bucket') { if (f.mode === 'held') continue; f.mode = 'remote'; f.pos = [c[1], c[2], c[3]]; }
        else if (f.mode === 'remote') { f.mode = 'fall'; f.vy = 0; }
      }
    }

    // ---------- drawing
    props(now, headW, scare) {
      const out = [];
      for (const s of this.valves) out.push({ model: s.model, mesh: 'valve', tex: 'valve', tint: s.done ? [0.35, 3.6, 0.6] : [1, 1, 1], unlit: 0.7 });
      out.push({ model: this.bucketModel, mesh: 'bucket', tex: 'white', tint: [1, 1, 1.05], unlit: 0.55 });
      for (const f of this.fish) if (M.dist(f.pos, headW) < 40) out.push({ model: f.model, mesh: f.kind, tex: 'white', tint: [1, 1, 1], unlit: f.mode === 'swim' ? 0.75 : 0.6 });
      if (scare) out.push(scare);
      return out;
    }
    texts() {
      const A = this.app, d = this.w.door, vtxt = this.valvesDone() + '/5 valves', ftxt = this.fishDone() + '/3 fish';
      const tex = (c) => A.gfx.texture(c, { nearest: true, clamp: true, mips: false });
      if (!this.texV) { this.texV = tex(V.lowText(vtxt)); this.texF = tex(V.lowText(ftxt)); this.shown = vtxt + ftxt; }
      if (this.shown !== vtxt + ftxt) { A.gfx.updateTexture(this.texV, V.lowText(vtxt)); A.gfx.updateTexture(this.texF, V.lowText(ftxt)); this.shown = vtxt + ftxt; }
      return [Object.assign({ tex: this.texV, alpha: 1 }, d.text), Object.assign({ tex: this.texF, alpha: 1 }, d.text2)];
    }
  }

  V.PoolGame = PoolGame;
  V.POOL_FULL = FULL;
})(globalThis.V || (globalThis.V = {}));
