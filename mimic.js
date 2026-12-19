// Vorm - the Mimic.
// Every 200-280 s a "vorm" walks in that looks like a player, wears a player's name, moves with the
// same Gorilla Tag physics as you, looks at whoever is talking, waits for you to finish, and answers.
// It notices staring, hitting, people wandering off alone, accusations and insults. Disrespect makes it
// drop the disguise and hunt whoever said it; so does patience running out (120 s) or a good moment
// (someone alone, close, looking away). A kill sends it away until the next spawn.
(function (V) {
  'use strict';
  const M = V.m;
  const rand = (a, b) => a + Math.random() * (b - a);
  const pick = (arr) => arr[(Math.random() * arr.length) | 0];

  // ---------- snapshot buffer for anything sent over the network (positions lerp, listed quats slerp)
  class Interp {
    constructor(len, quatAt = [], angleAt = []) { this.len = len; this.q = quatAt; this.a = angleAt; this.s = []; this.offs = []; this.off = null; this.out = new Array(len).fill(0); }
    push(t, p) {
      if (!Array.isArray(p) || p.length < this.len) return;
      const r = performance.now();
      this.offs.push(r - t); if (this.offs.length > 40) this.offs.shift();
      this.off = Math.min(...this.offs);
      if (this.s.length && t <= this.s[this.s.length - 1].t) return;
      this.s.push({ t, p: p.slice(0, this.len) }); if (this.s.length > 30) this.s.shift();
    }
    clear() { this.s.length = 0; }
    sample(delay = 110) {
      const s = this.s; if (!s.length) return null;
      const t = performance.now() - this.off - delay;
      let a = s[0], b = s[s.length - 1];
      if (t <= a.t) return a.p; if (t >= b.t) return b.p;
      for (let i = s.length - 2; i >= 0; i--) if (s[i].t <= t) { a = s[i]; b = s[i + 1]; break; }
      const k = (t - a.t) / Math.max(1, b.t - a.t), o = this.out;
      for (let i = 0; i < this.len; i++) o[i] = a.p[i] + (b.p[i] - a.p[i]) * k;
      for (const i of this.a) o[i] = a.p[i] + M.angWrap(b.p[i] - a.p[i]) * k;
      for (const qi of this.q) { const q = M.qslerp(a.p.slice(qi, qi + 4), b.p.slice(qi, qi + 4), k); o[qi] = q[0]; o[qi + 1] = q[1]; o[qi + 2] = q[2]; o[qi + 3] = q[3]; }
      return o;
    }
  }

  // ---------- the revealed form (Mimic.glb), animated procedurally
  function extractClip(ab, tpl, name) {
    const { json, accessor } = V.parseGLB(ab);
    const an = (json.animations || []).find((a) => a.name.toLowerCase().includes(name)) || (json.animations || [])[0];
    if (!an) return null;
    const nodeToJoint = new Map(json.skins[0].joints.map((n, j) => [n, j]));
    const chans = []; let dur = 0;
    for (const ch of an.channels) {
      if (ch.target.path !== 'rotation' || !nodeToJoint.has(ch.target.node)) continue;
      const s = an.samplers[ch.sampler], times = accessor(s.input, true), vals = accessor(s.output, true);
      if (times.length < 3) continue;
      const cubic = s.interpolation === 'CUBICSPLINE';
      const v = new Float32Array(times.length * 4);
      for (let k = 0; k < times.length; k++) for (let c = 0; c < 4; c++) v[k * 4 + c] = vals[(cubic ? 3 * k + 1 : k) * 4 + c];
      chans.push({ j: nodeToJoint.get(ch.target.node), times, v });
      dur = Math.max(dur, times[times.length - 1]);
    }
    return { dur, chans };
  }

  class MonsterPose {
    constructor(tpl, clip) {
      this.tpl = tpl; this.clip = clip;
      const J = tpl.joints, B = tpl.byName;
      this.n = J.length;
      this.lr = J.map((j) => j.r.slice());
      this.mq = J.map(() => [0, 0, 0, 1]); this.mp = J.map(() => [0, 0, 0]);
      this.wp = J.map(() => [0, 0, 0]); this.wq = J.map(() => [0, 0, 0, 1]);
      this.E = J.map(() => null);
      this.bones = new Float32Array(this.n * 16); this.tmp = new Float32Array(16);
      const f = (n) => (B[n] !== undefined ? B[n] : -1);
      this.b = {
        root: f('root'), pelvis: f('pelvis'), spine: f('spine'), chest: f('chest'), neck1: f('neck.01'), neck2: f('neck.02'), head: f('head'),
        uaL: f('upper_arm.L'), faL: f('forearm.L'), uaR: f('upper_arm.R'), faR: f('forearm.R'),
        thL: f('thigh.L'), shL: f('shin.L'), thR: f('thigh.R'), shR: f('shin.R'),
      };
      // rest pose in model space, to know where the face points and how tall it is
      this.fk([0, 0, 0], false);
      let top = 0; for (const m of tpl.meshes) for (let i = 1; i < m.pos.length; i += 3) top = Math.max(top, m.pos[i]);
      this.height = top || 5.7;
      this.headFwdLocal = this.b.head >= 0 ? M.qrot(M.qconj(this.mq[this.b.head]), [0, 0, 1]) : [0, 0, 1];
      this.headUpLocal = this.b.head >= 0 ? M.qrot(M.qconj(this.mq[this.b.head]), [0, 1, 0]) : [0, 1, 0];
    }
    sampleIdle(t) {
      const J = this.tpl.joints;
      for (let j = 0; j < this.n; j++) M.qcopy(J[j].r, this.lr[j]);
      const c = this.clip; if (!c || !c.dur) return;
      const tt = t % c.dur;
      for (const ch of c.chans) {
        const T = ch.times; let k = 0;
        while (k < T.length - 2 && T[k + 1] < tt) k++;
        const u = M.clamp((tt - T[k]) / Math.max(1e-5, T[k + 1] - T[k]), 0, 1);
        const a = [ch.v[k * 4], ch.v[k * 4 + 1], ch.v[k * 4 + 2], ch.v[k * 4 + 3]], b = [ch.v[k * 4 + 4], ch.v[k * 4 + 5], ch.v[k * 4 + 6], ch.v[k * 4 + 7]];
        this.lr[ch.j] = M.qslerp(a, b, u);
      }
    }
    // model-space FK; E[j] is an extra rotation applied at bone j (pivot = its own joint)
    fk(rootOff, useE = true) {
      const J = this.tpl.joints;
      for (const j of this.tpl.order) {
        const par = J[j].parent;
        if (par < 0) { M.copy(J[j].t, this.mp[j]); M.add(this.mp[j], rootOff, this.mp[j]); M.qcopy(this.lr[j], this.mq[j]); }
        else { M.qmul(this.mq[par], this.lr[j], this.mq[j]); M.add(this.mp[par], M.qrot(this.mq[par], J[j].t), this.mp[j]); }
        if (useE && this.E[j]) M.qmul(this.E[j], this.mq[j], this.mq[j]);
      }
    }
    // p: {pos, yaw, scale, t, run 0..1, phase, look [x,y,z]|null, twitch 0..1, climb 0..1, lunge 0..1}
    pose(p) {
      const b = this.b, E = this.E, run = p.run || 0, ph = (p.phase || 0) * Math.PI * 2, tw = p.twitch || 0, cl = p.climb || 0, lu = p.lunge || 0;
      this.sampleIdle(p.t || 0);
      E.fill(null);
      const X = (a) => M.qaxis([1, 0, 0], a), Y = (a) => M.qaxis([0, 1, 0], a), Z = (a) => M.qaxis([0, 0, 1], a);
      const s = Math.sin(ph);
      const set = (j, q) => { if (j >= 0) E[j] = E[j] ? M.qmul(q, E[j]) : q; };
      // body lean and sway
      set(b.spine, X(0.22 * run + 0.15 * lu));
      set(b.chest, M.qmul(X(0.25 * run + 0.25 * lu), Y(0.18 * s * run)));
      // legs
      set(b.thL, X(-0.8 * s * run)); set(b.thR, X(0.8 * s * run));
      set(b.shL, X(run * (0.2 + 1.0 * Math.max(0, -Math.cos(ph))))); set(b.shR, X(run * (0.2 + 1.0 * Math.max(0, Math.cos(ph)))));
      // arms: reach out toward the prey while running, claw upward while climbing
      const reach = -1.05 * run - 0.55 * lu, swing = 0.35 * s * run;
      set(b.uaL, X(reach + swing - 2.2 * cl * (0.8 + 0.3 * Math.sin(ph * 2))));
      set(b.uaR, X(reach - swing - 2.2 * cl * (0.8 - 0.3 * Math.sin(ph * 2))));
      set(b.faL, X(-0.35 * run)); set(b.faR, X(-0.35 * run));
      // twitching: sudden jerks of the head and shoulders
      if (tw > 0) {
        const k = Math.floor((p.t || 0) * 9), r = M.rng(k * 7919);
        set(b.neck2, M.qmul(Z((r() - 0.5) * 0.9 * tw), Y((r() - 0.5) * 0.8 * tw)));
        set(b.uaL, Z((r() - 0.5) * 0.5 * tw)); set(b.uaR, Z((r() - 0.5) * 0.5 * tw));
      }
      const bob = Math.abs(Math.cos(ph)) * 0.18 * run;
      this.fk([0, bob, 0]);
      // aim the head at the target
      const qy = M.qyaw(p.yaw || 0), sc = p.scale;
      if (p.look && b.head >= 0) {
        const hw = M.add(p.pos, M.qrot(qy, M.scale(this.mp[b.head], sc)));
        const dm = M.norm(M.qrot(M.qconj(qy), M.sub(p.look, hw)));
        const fm = M.qrot(this.mq[b.head], this.headFwdLocal);
        let q = M.qfromUnit(fm, dm);
        const ang = 2 * Math.acos(M.clamp(q[3], -1, 1));
        if (ang > 1.1) q = M.qslerp([0, 0, 0, 1], q, 1.1 / ang);
        E[b.head] = q;
        this.fk([0, bob, 0]);
      }
      for (let j = 0; j < this.n; j++) {
        M.add(p.pos, M.qrot(qy, M.scale(this.mp[j], sc)), this.wp[j]);
        M.qmul(qy, this.mq[j], this.wq[j]);
        M.m4compose(this.wp[j], this.wq[j], sc, this.tmp);
        M.m4mul(this.tmp, this.tpl.ibm.subarray(j * 16, j * 16 + 16), this.bones.subarray(j * 16, j * 16 + 16));
      }
      return this.bones;
    }
    headPos(o = [0, 0, 0]) { return M.copy(this.wp[this.b.head >= 0 ? this.b.head : 0], o); }
  }

  // ---------- the disguise: drives a Gorilla Tag body exactly like a player's hands would.
  // Nothing about it is regular: every stroke is a little different, it pushes in bursts and glides,
  // leans into it, shuffles its feet around its "room", fidgets when it stands, and its eyes jump
  // between things the way people's do instead of locking on.
  const IDLE = [['ready', 0.34], ['rest', 0.17], ['onehand', 0.16], ['clap', 0.04], ['scratch', 0.07], ['lookhand', 0.06], ['drum', 0.05], ['shift', 0.08], ['hop', 0.03]];
  class Puppet {
    constructor(world) {
      this.w = world;
      this.loco = new V.Loco(world, { jumpMul: 1.15 });
      this.loco.eyeH = 1.55 + Math.random() * 0.13; this.loco.frozen = false;
      this.headL = [0, this.loco.eyeH, 0]; this.headQL = [0, 0, 0, 1];
      this.hands = [{ pos: [-0.25, 0.8, -0.15], ok: true }, { pos: [0.25, 0.8, -0.15], ok: true }];
      this.gripQ = [[0, 0, 0, 1], [0, 0, 0, 1]];
      this.fingers = [[1, 1, 1], [1, 1, 1]];
      this.t = 0; this.lookYaw = 0; this.lookPitch = 0; this.jumpT = 0; this.jumpLen = 0.45; this.stuck = 0; this.speed = 0; this.turnV = 0;
      // how this one moves: everybody's stroke, rhythm and posture are a bit different
      this.style = { stride: rand(0.88, 1.15), tempo: rand(0.85, 1.18), arc: rand(0.8, 1.3), wide: rand(0.22, 0.32), grip: Math.random() < 0.5 ? 1 : 0.15, lean: rand(0.6, 1.2), dom: Math.random() < 0.85 ? 1 : 0 };
      this.hs = [0, 1].map(() => ({ mode: 'free', t: 0, dur: 0, from: [0, 0, 0], a: [0, 0, 0], b: [0, 0, 0], h: 0, pushDur: 0.3 }));
      this.beat = 0; this.next = Math.random() < 0.5 ? 0 : 1; this.burst = 4; this.glideT = 0; this.wasMoving = false; this.dbl = false;
      this.room = [0, 0]; this.roomTo = [0, 0]; this.roomT = 0; this.bob = 0; this.bobV = 0;
      this.att = { kind: 'main', until: 0, pt: null, switched: 0 }; this.behind = 0; this.needTurn = null;
      this.idle = { kind: 'ready', t: 0, dur: 2 };
      this.fing = [{ trig: 0, thumb: 1, t: 0 }, { trig: 0, thumb: 1, t: 0 }];
      this.trav = [0, -1];
      // body language
      this.gest = null; this.faceTo = null; this.listening = false; this.nodT = 0; this.attend = 'normal';
      this.snapper = Math.random() < 0.55; this.snapCool = 0; // some players snap-turn, some turn smoothly
    }
    // wave, point, shrug, nod, shake... target: a world point for pointing
    gesture(kind, dur, target) { this.gest = { kind, t: 0, dur: dur || 1.2, target: target || null }; }
    spawn(x, z, yaw) { this.loco.spawn(x, z, yaw, this.headL); }
    hop(len) { if (this.jumpT <= 0) { this.jumpT = this.jumpLen = len || 0.45; } }
    dirLocal(wx, wz) { const c = Math.cos(this.loco.rigYaw), s = Math.sin(this.loco.rigYaw); return [wx * c - wz * s, wx * s + wz * c]; }
    // a hand starts a stroke: reach forward, plant, drag back
    startPush(i, T, sp, k) {
      const H = this.hs[i], side = i ? 1 : -1, hx = this.headL[0], hz = this.headL[2], tr = this.trav, pp = [-tr[1], tr[0]], gy = this.loco.restLocalY;
      const reach = (0.3 + 0.24 * sp) * this.style.stride * rand(0.85, 1.15) * k, back = (0.16 + 0.16 * sp) * this.style.stride * rand(0.8, 1.2) * k;
      const lat = side * this.style.wide * rand(0.85, 1.2) + rand(-0.04, 0.04);
      H.a = [hx + tr[0] * reach + pp[0] * lat, gy - 0.05, hz + tr[1] * reach + pp[1] * lat];
      H.b = [hx - tr[0] * back + pp[0] * lat * 1.1, gy - 0.05, hz - tr[1] * back + pp[1] * lat * 1.1];
      H.mode = 'reach'; H.t = 0; H.dur = Math.min(0.15, T * 0.18) * rand(0.8, 1.2); H.from = this.hands[i].pos.slice();
      H.pushDur = Math.max(0.12, T * rand(0.42, 0.52)); H.h = (0.1 + 0.32 * sp) * this.style.arc * rand(0.7, 1.3);
      this.bobV -= 0.3 * (0.4 + sp);
    }
    pickIdle(busy) {
      let r = Math.random() * IDLE.reduce((a, b) => a + b[1], 0), kind = 'ready';
      for (const [k, w] of IDLE) { r -= w; if (r <= 0) { kind = k; break; } }
      if (busy && !['ready', 'rest', 'onehand'].includes(kind)) kind = 'ready';
      const dur = { clap: 1.2, scratch: 1.6, lookhand: 1.8, drum: 1.6, shift: 0.9, hop: 0.7 }[kind] || rand(2, 7);
      this.idle = { kind, t: 0, dur };
      if (kind === 'shift') { const a = rand(0, 6.28); this.trav = [Math.sin(a), -Math.cos(a)]; this.startPush(Math.random() < 0.5 ? 0 : 1, 0.9, 0.12, 0.7); }
      if (kind === 'hop') this.hop(0.36);
    }
    // goal: world point or null; run 0..1; look: world point or null; talk: 0..1 loudness of its own voice
    update(dt, goal, run, look, talk) {
      const L = this.loco;
      this.t += dt;
      const head = L.headW;
      // ---- where it wants to go
      let speed = 0, want = null;
      if (goal && this.w.route) goal = this.w.route(head, goal); // through the vents, not into a wall
      if (goal) {
        const dx = goal[0] - head[0], dz = goal[2] - head[2], d = Math.hypot(dx, dz);
        if (d > 0.55) { want = Math.atan2(-dx, -dz); speed = M.clamp(run, 0, 1) * M.clamp((d - 0.55) / 2.2, 0.2, 1); }
      }
      // steer around trunks/rocks: test a little ahead at body height
      if (want !== null && speed > 0) {
        const probe = (a) => { const p = [head[0] - Math.sin(a) * 1.6, head[1] - 0.25, head[2] - Math.cos(a) * 1.6]; return !this.w.penetration(p, 0.35); };
        if (!probe(want)) { for (const o of [0.5, -0.5, 1.0, -1.0, 1.5, -1.5]) if (probe(want + o)) { want += o; break; } }
      }
      let turnTo = want;
      if (turnTo === null && this.faceTo) { const dx = this.faceTo[0] - head[0], dz = this.faceTo[2] - head[2]; if (dx * dx + dz * dz > 0.04) turnTo = Math.atan2(-dx, -dz); }
      if (turnTo === null && this.needTurn !== null) turnTo = this.needTurn;
      this.speed += (speed - this.speed) * Math.min(1, dt * 2.5);
      const sp = this.speed;
      // ---- body: fast for big turns and easing in, a little lag while walking; some people snap-turn
      this.snapCool -= dt;
      if (turnTo !== null) {
        const diff = M.angWrap(turnTo - L.rigYaw);
        if (this.snapper && Math.abs(diff) > 0.85 && this.snapCool <= 0) { L.turn(Math.sign(diff) * Math.PI / 4, this.headL); this.snapCool = rand(0.25, 0.5); this.turnV = 0; }
        else {
          const maxR = 0.9 + 3.6 * Math.min(1, Math.abs(diff) / 1.6), dead = sp > 0.1 ? 0.22 : 0.12;
          this.turnV += (M.clamp((Math.abs(diff) < dead ? 0 : diff) * 2.4, -maxR, maxR) - this.turnV) * Math.min(1, dt * 7);
        }
      } else this.turnV *= Math.max(0, 1 - dt * 6);
      if (Math.abs(this.turnV) > 1e-3) L.turn(this.turnV * dt, this.headL, true);
      // stuck (pushing but not moving): a jump, like anyone would
      const hsp = Math.hypot(L.vel[0], L.vel[2]);
      this.stuck = sp > 0.4 && hsp < 0.4 ? this.stuck + dt : 0;
      this.jumpT -= dt;
      if ((this.stuck > 0.8 || (sp > 0.8 && Math.random() < dt * 0.06)) && this.jumpT <= 0) { this.hop(0.45); this.stuck = 0; }
      // the way it is travelling, in its own room (forward is -Z)
      if (want !== null) { const wd = this.dirLocal(-Math.sin(want), -Math.cos(want)), n = Math.hypot(wd[0], wd[1]) || 1; this.trav = [wd[0] / n, wd[1] / n]; }
      else if (sp < 0.05 && this.idle.kind !== 'shift') { this.trav[0] *= 0.98; this.trav[1] = -Math.sqrt(Math.max(0, 1 - this.trav[0] * this.trav[0])); }

      // ---- strokes: in bursts, every one a little different; a double push to get going sometimes
      const gy = L.restLocalY, moving = sp > 0.07 && this.jumpT <= 0;
      const T = (1.05 - 0.6 * sp) / this.style.tempo;
      if (moving) {
        if (!this.wasMoving) { this.beat = 0; this.burst = 2 + ((Math.random() * 5) | 0); this.dbl = Math.random() < 0.35; }
        if (this.glideT > 0) this.glideT -= dt;
        else {
          this.beat -= dt;
          if (this.beat <= 0) {
            const jit = rand(0.85, 1.18);
            if (this.dbl) { this.dbl = false; this.startPush(0, T, sp, 1.2); this.startPush(1, T, sp, 1.2); this.beat = T * 0.75 * jit; }
            else { this.startPush(this.next, T * jit, sp, 1); this.next ^= 1; this.beat = T * 0.5 * jit; }
            if (sp < 0.55 && --this.burst <= 0) { this.glideT = rand(0.25, 0.85) * (1.2 - sp); this.burst = 3 + ((Math.random() * 5) | 0); }
          }
        }
      } else if (this.jumpT <= 0) {
        this.idle.t += dt;
        if (this.idle.t > this.idle.dur) this.pickIdle(talk > 0.02 || this.listening || !!this.gest);
      }
      this.wasMoving = moving;
      // fingers: hands on controllers - index finger on and off the trigger, thumb on and off the stick
      for (const f of this.fing) { f.t -= dt; if (f.t <= 0) { f.t = rand(1.2, 4.5); const r = Math.random(); f.trig = r < 0.45 ? 0 : r < 0.75 ? 0.25 : 1; f.thumb = Math.random() < 0.85 ? 1 : 0; } }

      const G = this.gest; let env = 0;
      if (G) { G.t += dt; if (G.t > G.dur) this.gest = null; else env = Math.min(1, G.t / 0.15) * Math.min(1, (G.dur - G.t) / 0.25); }
      const ID = this.idle, it = ID.t, dom = this.style.dom;
      for (let i = 0; i < 2; i++) {
        const side = i === 0 ? -1 : 1, hp = this.hands[i].pos, H = this.hs[i], tr = this.trav, pp = [-tr[1], tr[0]];
        let x, y, z, rate = 9;
        const ready = [this.headL[0] + tr[0] * 0.26 + pp[0] * side * this.style.wide, gy + 0.09 + 0.03 * Math.sin(this.t * 2 + i), this.headL[2] + tr[1] * 0.26 + pp[1] * side * this.style.wide];
        if (this.jumpT > 0) { // both hands slam down and back, then fling
          const q = 1 - this.jumpT / this.jumpLen;
          const hz = this.headL[2], hx = this.headL[0] + side * 0.28;
          if (q < 0.55) { z = hz - 0.35 + q * 1.1; y = gy - 0.04 - q * 0.6; } else { z = hz + 0.25; y = gy + 0.55; }
          x = hx; rate = 30; H.mode = 'free';
        } else if (H.mode === 'reach') {
          H.t += dt; const u = Math.min(1, H.t / H.dur);
          x = H.from[0] + (H.a[0] - H.from[0]) * u; z = H.from[2] + (H.a[2] - H.from[2]) * u; y = H.from[1] + (H.a[1] - H.from[1]) * u + Math.sin(u * Math.PI) * 0.05;
          rate = 40; if (u >= 1) { H.mode = 'push'; H.t = 0; }
        } else if (H.mode === 'push') {
          H.t += dt; const u = Math.min(1, H.t / H.pushDur), e = u * u * (3 - 2 * u);
          x = H.a[0] + (H.b[0] - H.a[0]) * e; z = H.a[2] + (H.b[2] - H.a[2]) * e; y = gy - 0.05;
          rate = 60; if (u >= 1) { H.mode = 'swing'; H.t = 0; H.dur = H.pushDur * rand(0.9, 1.35); H.from = [x, y, z]; }
        } else if (H.mode === 'swing') {
          H.t += dt; const u = Math.min(1, H.t / H.dur);
          x = H.from[0] + (ready[0] - H.from[0]) * u; z = H.from[2] + (ready[2] - H.from[2]) * u; y = gy + 0.04 + (ready[1] - gy - 0.04) * u + Math.sin(u * Math.PI) * H.h;
          rate = 26; if (u >= 1) H.mode = 'free';
        } else if (moving) { x = ready[0]; y = ready[1]; z = ready[2]; rate = 14; }
        else {
          // standing about
          const up = [side * 0.21 + this.headL[0], gy + 0.34 + 0.03 * Math.sin(this.t * 1.1 + i * 2), this.headL[2] - 0.3 + 0.03 * Math.sin(this.t * 0.8 + i)];
          const rest = [side * 0.27 + this.headL[0], gy + 0.01, this.headL[2] - 0.2 + 0.02 * Math.sin(this.t * 0.7 + i)];
          let p = up;
          const k = ID.kind, mine = i === dom;
          if (k === 'rest' || k === 'shift') p = rest;
          else if (k === 'onehand') p = mine ? up : rest;
          else if (k === 'clap') p = [this.headL[0] + side * (0.04 + 0.1 * (0.5 + 0.5 * Math.cos(it * 10))), gy + 0.42, this.headL[2] - 0.32];
          else if (k === 'scratch' && mine) p = [this.headL[0] + side * 0.11, this.headL[1] - 0.04 + 0.02 * Math.sin(it * 14), this.headL[2] + 0.02];
          else if (k === 'lookhand' && mine) p = [this.headL[0] + side * 0.12, gy + 0.55 + 0.04 * Math.sin(it * 3), this.headL[2] - 0.34];
          else if (k === 'drum') p = [rest[0], gy + 0.02 + Math.max(0, Math.sin(it * 9 + i * Math.PI)) * 0.12, rest[2] - 0.04];
          x = p[0]; y = p[1]; z = p[2]; rate = k === 'clap' || k === 'drum' ? 22 : 8;
          if (talk > 0.02 && i === dom) { y = gy + 0.45 + talk * 0.4; z = this.headL[2] - 0.3; rate = 12; } // talks with its hand like people do
          if (talk > 0.05 && i !== dom && k !== 'rest') { y += talk * 0.15; z -= 0.05; }
        }
        // gestures override where the hands go
        if (G && env > 0) {
          const k = G.kind, t = G.t, sh = [side * 0.15 + this.headL[0], gy + 0.62, this.headL[2] - 0.05];
          let g = null;
          if (k === 'wave' && i === 1) g = [sh[0] + 0.19 + 0.12 * Math.sin(t * 11), gy + 0.92, sh[2] - 0.17];
          else if (k === 'beckon' && i === 1) g = [sh[0] + 0.05, gy + 0.52, sh[2] - 0.45 + 0.2 * (0.5 + 0.5 * Math.sin(t * 8))];
          else if ((k === 'point' || k === 'pointyou') && i === 1 && G.target) {
            const tl = this.toLocal(G.target), d = M.norm([tl[0] - sh[0], tl[1] - sh[1] - 0.1, tl[2] - sh[2]]);
            g = [sh[0] + d[0] * 0.62, sh[1] + d[1] * 0.62, sh[2] + d[2] * 0.62];
          }
          else if (k === 'shrug') g = [this.headL[0] + side * 0.38, gy + 0.45 + 0.09 * Math.sin(Math.min(1, t / 0.5) * Math.PI), this.headL[2] - 0.24];
          else if (k === 'palms') g = [this.headL[0] + side * 0.26, gy + 0.42, this.headL[2] - 0.42];
          else if (k === 'fist' && i === 1) g = [sh[0] + 0.01, gy + 0.56 + 0.12 * Math.abs(Math.sin(t * 7)), sh[2] - 0.37];
          else if (k === 'bounce') g = [this.headL[0] + side * 0.24, gy + 0.38 + 0.16 * Math.sin(t * 7 + i * Math.PI), this.headL[2] - 0.3];
          else if (k === 'armsout') g = [this.headL[0] + side * 0.56, gy + 0.5, this.headL[2] - 0.12];
          else if (k === 'hold' && i === 1) g = [sh[0] + 0.05, gy + 0.62, sh[2] - 0.41];
          else if (k === 'flinch') g = [this.headL[0] + side * 0.12, gy + 0.78, this.headL[2] - 0.22];
          if (g && H.mode !== 'push') { x += (g[0] - x) * env; y += (g[1] - y) * env; z += (g[2] - z) * env; rate = Math.max(rate, 16); }
        }
        // smooth (different speeds for different motions) so a hand never teleports
        const kk = 1 - Math.exp(-dt * rate);
        hp[0] += (x - hp[0]) * kk; hp[1] += (y - hp[1]) * kk; hp[2] += (z - hp[2]) * kk;
        // the controller tips back as the hand swings forward, knuckles down when it pushes
        const tilt = H.mode === 'swing' ? -0.6 : H.mode === 'push' ? 0.25 : -0.1 + 0.08 * Math.sin(this.t * 0.9 + i);
        this.gripQ[i] = M.qmul(M.qaxis([1, 0, 0], tilt), M.qaxis([0, 0, 1], side * 0.12));
        // fingers: gestures open or close the hand, otherwise what its fingers happen to be doing
        let fg = [this.fing[i].trig, this.style.grip, this.fing[i].thumb];
        if (G && env > 0.3) {
          if (G.kind === 'wave' && i === 1) fg = [0, 0, 0]; else if ((G.kind === 'point' || G.kind === 'pointyou') && i === 1) fg = [0, 1, 1];
          else if (G.kind === 'fist' && i === 1) fg = [1, 1, 1]; else if (G.kind === 'palms' || G.kind === 'shrug' || G.kind === 'armsout') fg = [0, 0, 0.2];
        }
        const fk = 1 - Math.exp(-dt * 14);
        for (let c = 0; c < 3; c++) this.fingers[i][c] += (fg[c] - this.fingers[i][c]) * fk;
      }

      // ---- head position: shuffling around the room, leaning into the movement, a dip with each push
      this.roomT -= dt; if (this.roomT <= 0) { this.roomT = rand(2, 6); const r = rand(0, 0.22), a = rand(0, 6.28); this.roomTo = [Math.cos(a) * r, Math.sin(a) * r]; }
      this.room[0] += (this.roomTo[0] - this.room[0]) * Math.min(1, dt * 1.2); this.room[1] += (this.roomTo[1] - this.room[1]) * Math.min(1, dt * 1.2);
      this.bobV += (-60 * this.bob - 9 * this.bobV) * dt; this.bob += this.bobV * dt;
      const lean = (0.04 + 0.13 * sp) * this.style.lean * (moving ? 1 : 0.3);
      this.headL[0] = this.room[0] + this.trav[0] * lean;
      this.headL[2] = this.room[1] + this.trav[1] * lean;
      this.headL[1] = L.eyeH - 0.16 * sp * this.style.lean + this.bob + 0.006 * Math.sin(this.t * 1.7);

      // ---- eyes and head: hold on something, then jump to the next thing (where it is going,
      // whoever it cares about, something around it); when someone talks to it, it mostly watches them
      const A = this.att, wf = want !== null ? [-Math.sin(want), -Math.cos(want)] : [-Math.sin(L.rigYaw), -Math.cos(L.rigYaw)];
      if (this.t > A.until) {
        const r = Math.random(), strong = this.attend === 'speaker' || this.listening;
        let kind;
        if (!look) kind = moving ? 'ahead' : r < 0.7 ? 'around' : 'down';
        else if (moving && sp > 0.25) kind = r < 0.45 ? 'ahead' : r < 0.88 ? 'main' : 'around';
        else if (strong) kind = r < 0.86 ? 'main' : 'around';
        else kind = r < 0.66 ? 'main' : r < 0.9 ? 'around' : 'down';
        A.kind = kind; A.switched = this.t; A.until = this.t + (kind === 'main' ? rand(0.9, 3.4) : rand(0.35, 1.1));
        const a = L.rigYaw + rand(-1.5, 1.5);
        A.pt = kind === 'around' ? [head[0] - Math.sin(a) * 8, head[1] + rand(-0.5, 0.9), head[2] - Math.cos(a) * 8] : kind === 'down' ? [head[0] + wf[0] * 0.9 + rand(-0.3, 0.3), head[1] - 1.0, head[2] + wf[1] * 0.9 + rand(-0.3, 0.3)] : null;
      }
      let tgt = A.kind === 'main' ? look : A.kind === 'ahead' ? null : A.pt;
      if (ID.kind === 'lookhand' && !moving) tgt = L.toWorld(this.hands[dom].pos);
      if (!tgt) tgt = [head[0] + wf[0] * 7, head[1] - 0.9, head[2] + wf[1] * 7];
      const d = M.sub(tgt, head), yawW = Math.atan2(-d[0], -d[2]), lyRaw = M.angWrap(yawW - L.rigYaw);
      let ly = M.clamp(lyRaw, -1.5, 1.5), lp = Math.asin(M.clamp(d[1] / (M.len(d) || 1), -1, 1));
      // someone it cares about is behind it: it turns round to face them
      if (look && !moving && A.kind === 'main' && Math.abs(lyRaw) > 1.0) this.behind += dt; else this.behind = Math.max(0, this.behind - dt * 2);
      if (this.behind > 0.5) { const dl = M.sub(look, head); this.needTurn = Math.atan2(-dl[0], -dl[2]); } else if (this.behind === 0) this.needTurn = null;
      // little nods while someone talks to it
      let nod = 0, shake = 0, roll = 0;
      if (this.listening) { this.nodT -= dt; if (this.nodT <= 0) this.nodT = rand(1.2, 2.4); if (this.nodT < 0.45) nod = -0.13 * Math.sin((this.nodT / 0.45) * Math.PI); }
      if (G && env > 0) {
        if (G.kind === 'nod') nod += 0.22 * Math.sin(G.t * 9) * env;
        else if (G.kind === 'shake') shake = 0.32 * Math.sin(G.t * 10) * env;
        else if (G.kind === 'lookaround') { ly = M.clamp(ly + Math.sin(G.t * 2.2) * 1.1 * env, -1.5, 1.5); lp = lp * (1 - env) + 0.05 * env; }
        else if (G.kind === 'shrug' || G.kind === 'palms') roll = 0.14 * env;
        else if (G.kind === 'flinch') { nod -= 0.3 * env; this.headL[2] += 0.08 * env; }
        else if (G.kind === 'bounce') this.headL[1] += 0.05 * Math.abs(Math.sin(G.t * 7)) * env;
        else if (G.kind === 'fist') this.headL[2] -= 0.08 * env;
      }
      // people look away for a moment as they start to speak, then come back to you
      if (talk > 0.03 && !(this.talkWas > 0.03) && Math.random() < 0.6) this.avert = { until: this.t + rand(0.5, 1.2), yaw: (Math.random() < 0.5 ? -1 : 1) * rand(0.22, 0.5), pitch: rand(-0.12, 0.1) };
      this.talkWas = talk * 0.2 + (this.talkWas || 0) * 0.8;
      if (this.avert && this.t < this.avert.until) { const e = Math.min(1, (this.avert.until - this.t) * 3); ly += this.avert.yaw * e; lp += this.avert.pitch * e; }
      // a quick jump to the new thing, then it settles and follows it
      const hrate = this.t - A.switched < 0.18 ? 15 : 4.5, hk = 1 - Math.exp(-dt * hrate);
      this.lookYaw += (ly - this.lookYaw) * hk;
      this.lookPitch += (lp + (talk > 0.02 ? Math.sin(this.t * 11) * talk * 0.25 : 0) - this.lookPitch) * Math.min(1, hk * 1.2);
      this.headQL = M.qmul(M.qmul(M.qyaw(this.lookYaw + shake), M.qaxis([1, 0, 0], M.clamp(this.lookPitch + nod, -1.1, 0.9))), M.qaxis([0, 0, 1], 0.04 * Math.sin(this.t * 0.5) + roll - this.turnV * 0.04));
      L.update(dt, this.headL, this.hands);
    }
    // world point into its own room space (forward is -Z)
    toLocal(w) {
      const L = this.loco, c = Math.cos(L.rigYaw), s = Math.sin(L.rigYaw), dx = w[0] - L.rigPos[0], dz = w[2] - L.rigPos[2];
      return [dx * c - dz * s, w[1] - L.rigPos[1], dx * s + dz * c];
    }
    // world pose for drawing and sending
    out() {
      const L = this.loco, t = this.t, s = this.seedN || (this.seedN = 1 + Math.random() * 9);
      const n3 = (k, a) => [a * (Math.sin(t * (1.3 + k) * 1.7 + s) * 0.6 + Math.sin(t * (3.1 + k) * 1.3 + s * 2) * 0.4), a * (Math.sin(t * (1.1 + k) * 1.9 + s * 3) * 0.6 + Math.sin(t * (2.7 + k) + s) * 0.4), a * (Math.sin(t * (0.9 + k) * 2.3 + s * 5) * 0.6 + Math.sin(t * (3.7 + k) * 1.1 + s * 4) * 0.4)];
      const breath = Math.sin(t * 1.55 + s) * 0.006, hn = n3(0, 0.003);
      const head = M.add(L.headW, [hn[0], hn[1] + breath, hn[2]]);
      const hq = M.qmul(L.toWorldQ(this.headQL), M.qmul(M.qaxis([1, 0, 0], 0.012 * Math.sin(t * 2.1 + s)), M.qaxis([0, 1, 0], 0.014 * Math.sin(t * 1.7 + s * 2))));
      return {
        head, headQ: hq,
        hands: [0, 1].map((i) => ({ pos: M.add(L.handW[i], n3(i + 1, this.hs[i].mode === 'free' ? 0.005 : 0.0015)), q: L.toWorldQ(this.gripQ[i]) })),
        fingers: this.fingers.map((f) => f.slice()), scale: 0,
      };
    }
  }

  // ---------- the brain (runs on one player's headset, everyone else follows its broadcast)
  // what its hands and head do while it says each line
  const GESTURE = {
    hello: 'wave', hey: 'wave', im_coming: 'wave', wait_for_me: 'wave', come_here: 'beckon', lets_talk: 'beckon',
    what_is_that: 'point', wanna_hop: 'pointyou', one_of_us: 'pointyou', pranked: 'pointyou',
    i_dont_know: 'shrug', i_forgot: 'shrug', what_do_you_mean: 'palms', why: 'palms', what_did_i_do: 'palms', so_guess_what: 'palms', what: 'palms',
    yes: 'nod', yeah: 'nod', okay: 'nod', alright: 'nod', i_know: 'nod', im_fine: 'nod',
    no: 'shake', nah: 'shake', not_mimic: 'shake', i_dont_want_to: 'shake', i_cant_answer_that: 'shake',
    shut_up: 'fist', i_hate_you: 'fist', rory: 'bounce', pickle: 'bounce', le_gilla: 'bounce', claudes_plan: 'bounce', i_cant_code: 'shrug',
    why_running: 'armsout', thats_crazy: 'armsout', hold_on: 'hold', where_are_you: 'lookaround',
  };

  class MimicBrain {
    constructor(world, lines) {
      this.w = world; this.lines = lines;
      this.byId = Object.fromEntries(lines.map((l) => [l.id, l]));
      this.state = 'dormant'; this.timer = rand(200, 280);
      this.lineSeq = 0; this.killSeq = 0; this.line = null; this.queue = [];
      this.grudge = {};
      this.reset();
    }
    reset() {
      this.age = 0; this.strikes = {}; this.accused = {}; this.hits = {}; this.stare = {}; this.stares = {}; this.greeted = {};
      this.cool = {}; this.recent = []; this.pendingReveal = null; this.target = null; this.buddy = null; this.waitUntil = 0;
      this.lastLineEnd = 0; this.nextChatter = rand(18, 35); this.lookAway = null; this.followUntil = 0; this.unseen = {};
      this.expect = null; this.lastHeard = {}; this.arrived = false; this.prevD = {}; this.away = {}; this.invited = false; this.chaseLine = false; this.refuseUntil = 0;
      this.conv = null; this.lastSpeech = null; this.faceUntil = 0; this.glance = null; this.turns = {}; this.mood = 0; this.lastInteract = 0; this.lastCut = 0;
      this.pv = {}; this.walking = false; this.side = 1; this.stillT = 0; this.stopped = 0; this.chaseUntil = 0; this.fled = null; this.watch = null;
    }
    durOf(id) { const l = this.byId[id]; return (l && l.dur) || 1.4; }

    // pick a line from tags, never the same one twice in a row
    choose(tags) {
      const pool = this.lines.filter((l) => tags.some((t) => l.tags.includes(t)) && !this.recent.includes(l.id));
      const list = pool.length ? pool : this.lines.filter((l) => tags.some((t) => l.tags.includes(t)));
      return list.length ? pick(list).id : null;
    }
    // weighted pick between named lines ({ yeah: 0.6, okay: 0.4 }), going easy on ones it just said
    weigh(opts) {
      const ids = Object.keys(opts).filter((k) => this.byId[k]);
      const w = ids.map((k) => opts[k] * (this.recent.includes(k) ? 0.15 : 1));
      let r = Math.random() * w.reduce((a, b) => a + b, 0);
      for (let i = 0; i < ids.length; i++) { r -= w[i]; if (r <= 0) return ids[i]; }
      return ids[ids.length - 1] || null;
    }
    say(idOrTags, now, delay = 0, prio = 1) {
      const id = Array.isArray(idOrTags) ? this.choose(idOrTags) : typeof idOrTags === 'object' && idOrTags ? this.weigh(idOrTags) : idOrTags;
      if (!id || !this.byId[id]) return;
      if (this.queue.length && prio <= 1) return; // already about to say something
      this.queue.push({ id, at: now + delay * 1000, prio });
      this.queue.sort((a, b) => b.prio - a.prio);
    }
    // start saying a line right now (and remember what answer it is waiting for)
    speakNow(id, now) {
      if (!this.byId[id]) return;
      this.line = { id, seq: ++this.lineSeq, start: now, end: now + this.durOf(id) * 1000 };
      // the body goes with the words
      const P = this.puppet, who = this.convPlayer, dur = Math.min(2.2, this.durOf(id) + 0.3);
      if (P && this.state === 'disguise') {
        const g = GESTURE[id];
        if (g === 'point') { const la = this.lookAway, a = (la && la.dir) || Math.random() * 6.28, h = P.loco.headW; P.gesture('point', dur, (la && la.pt) || [h[0] - Math.sin(a) * 10, h[1], h[2] - Math.cos(a) * 10]); }
        else if (g === 'pointyou') { if (who) P.gesture('point', dur, who.head); }
        else if (g && Math.random() < 0.85) P.gesture(g, dur);
      }
      this.recent.push(id); if (this.recent.length > 5) this.recent.shift();
      this.nextChatter = this.age + rand(20, 45);
      const ex = this.byId[id].expect;
      this.expect = ex ? { kind: ex, from: now + 250, end: this.line.end, until: this.line.end + 7000, done: false } : null;
      // a line that asks something starts a conversation with whoever it is with
      if (ex && this.buddy && !(this.conv && now < this.conv.until)) this.conv = { id: this.buddy, until: now + 12000 };
      if (id === 'wanna_hop') this.invited = true;
    }
    // the payoff to "so guess what": usually nonsense, sometimes it just forgot
    punchline(now, delay) {
      const o = { i_forgot: 0.2, rory: 0.12, pickle: 0.14, claudes_plan: 0.12, le_gilla: 0.12, i_cant_code: 0.15, i_dont_know: 0.06 };
      if (!this.invited) o.wanna_hop = 0.09;
      this.say(o, now, delay, 2);
    }
    canTalk(now, players) { return !this.line && now - this.lastLineEnd > 400 && now - (this.lastAnyTalk || 0) > (this.gap || 350) && !players.some((p) => p.talking); }
    cooled(key, now, sec) { if ((this.cool[key] || 0) > now) return false; this.cool[key] = now + sec * 1000; return true; }

    update(dt, now, players) {
      this.now = now;
      // the line it is saying; talked over by the person it is talking to, it sometimes stops mid-line
      const L0 = this.line;
      if (L0 && !L0.checked && this.conv && now - L0.start > 450 && now < L0.end - 350 && players.some((p) => p.id === this.conv.id && p.talking)) {
        L0.checked = true;
        if (Math.random() < 0.45) { L0.end = now; this.lastCut = L0.seq; }
      }
      if (this.line && now > this.line.end) { this.lastLineEnd = now; this.line = null; }
      if (players.some((p) => p.talking)) { if (now - (this.lastAnyTalk || 0) > 300) this.gap = rand(260, 850); this.lastAnyTalk = now; }
      for (const p of players) for (const ev of p.events) this.hear(p, ev, now, players);
      if (this.state === 'dormant') {
        if (players.length) this.timer -= dt;
        if (this.timer <= 0 && players.length) this.spawn(players, now);
      } else if (this.state === 'disguise') this.mingle(dt, now, players);
      else if (this.state === 'reveal') this.revealing(dt, now, players);
      else if (this.state === 'chase') this.chase(dt, now, players);
      else if (this.state === 'kill') this.killing(dt, now, players);
      // speak queued lines when nobody is talking
      if (this.queue.length && this.state !== 'dormant' && this.state !== 'chase' && this.state !== 'kill') {
        const q = this.queue[0];
        if (now >= q.at && (this.state !== 'disguise' || this.age > 2.5) && (this.canTalk(now, players) || q.prio > 2)) {
          this.queue.shift();
          this.speakNow(q.id, now);
        }
      }
      // waiting for an answer that never came
      const ex = this.expect;
      if (ex && this.state === 'disguise' && !this.line && !this.queue.length) {
        const quiet = now - ex.end;
        if (ex.kind === 'guess' && quiet > 3000 && this.canTalk(now, players)) { this.expect = null; this.punchline(now, 0); }
        else if ((ex.kind === 'greet' || ex.kind === 'talk' || ex.kind === 'invite') && quiet > 6500) {
          this.expect = null;
          const mh = this.myHead();
          const near = players.some((p) => M.dist(p.head, mh) < 8);
          // ignored: "...hello?"
          if (near && Math.random() < 0.4 && this.cooled('ignored', now, 45)) this.say('hello', now, 0, 1);
        } else if (now > ex.until) this.expect = null;
      }
    }

    // ----- appearing: out of sight, a little way off, then it walks in like someone who just joined
    spawn(players, now) {
      this.reset();
      const names = players.map((p) => p.name);
      const who = players.length === 1 ? players[0] : pick(players.filter((p) => !p.local).concat(players));
      this.name = who.name; this.color = who.color || null; // it wears someone's name and colours
      const c = players.reduce((a, p) => M.add(a, p.head), [0, 0, 0]).map((v) => v / players.length);
      let best = null, bestScore = -1e9;
      const spots = this.w.spawnSpots ? this.w.spawnSpots(players.map((p) => p.head)) : null;
      for (let k = 0; k < 40; k++) {
        let x, z;
        if (spots && spots.length) { const s = spots[(Math.random() * spots.length) | 0]; x = s[0]; z = s[2]; }
        else { const a = Math.random() * Math.PI * 2, r = rand(26, 42); x = c[0] + Math.cos(a) * r; z = c[2] + Math.sin(a) * r; }
        if (Math.hypot(x, z) > this.w.WALL - 6) continue;
        const pt = [x, this.w.heightAt(x, z) + 0.8, z];
        if (this.w.penetration(pt, 0.6)) continue;
        let score = 0;
        for (const p of players) {
          const d = M.norm(M.sub(pt, p.head)), f = M.qrot(p.headQ, [0, 0, -1]);
          score -= Math.max(0, M.dot(d, f)) * 10; // nobody should see it pop in
        }
        // hiding behind a tree is best
        for (const p of players) if (this.w.sphereCast(p.head, pt, 0.3).hit) score += 4;
        if (score > bestScore) { bestScore = score; best = pt; }
      }
      if (!best) best = [c[0] + 35, this.w.heightAt(c[0] + 35, c[2]) + 0.8, c[2]];
      this.puppet = new Puppet(this.w);
      const toC = Math.atan2(-(c[0] - best[0]), -(c[2] - best[2]));
      this.puppet.spawn(best[0], best[2], toC);
      this.puppet.update(1 / 72, null, 0, null, 0); // settle the body before anyone sees it
      this.state = 'disguise';
      // grudges from insults said while it was gone
      for (const [id, g] of Object.entries(this.grudge)) this.strikes[id] = Math.min(1, g);
      this.grudge = {};
    }

    gaze(p, point, cosMin) { const d = M.norm(M.sub(point, p.head)), f = M.qrot(p.headQ, [0, 0, -1]); return M.dot(d, f) > cosMin; }
    myHead() { return this.state === 'disguise' && this.puppet ? this.puppet.loco.headW : this.monster ? M.add(this.monster.pos, [0, 1.9, 0]) : [0, -999, 0]; }

    // ----- hearing
    // Is this person talking to it? Its name, looking at it, how close, already talking with it,
    // nobody else around... versus looking at / talking with someone else.
    addressScore(p, I, dist, mh, players, now) {
      const f = M.qrot(p.headQ, [0, 0, -1]), look = M.dot(f, M.norm(M.sub(mh, p.head))), solo = players.length === 1;
      let s = 0;
      if (I.has('name')) s += 3.5;
      if (I.has('othername')) s -= 3;
      s += look > 0.93 ? 2.2 : look > 0.8 ? 1.3 : look > 0.55 ? 0.3 : solo ? -0.5 : -1.2;
      let other = null;
      for (const o of players) {
        if (o === p) continue;
        const lo = M.dot(f, M.norm(M.sub(o.head, p.head)));
        if (lo > Math.max(0.8, look + 0.05) && M.dist(o.head, p.head) < 14) { other = o; break; }
      }
      if (other) s -= 1.8;
      s += dist < 3 ? 1.2 : dist < 6 ? 0.6 : dist < 12 ? 0 : dist < 20 ? -1.2 : -3;
      if (this.conv && this.conv.id === p.id && now < this.conv.until) s += 1.8;
      if (this.walking && this.buddy === p.id && dist < 6) s += 1.6; // walking side by side: nobody looks at who they talk to
      if (this.expect && now < this.expect.until && now - this.expect.end < 5000) s += 1.2;
      if (I.has('you')) s += 0.6;
      if (solo) s += 1.4;
      if (!other && ['greet', 'identity', 'howareyou', 'command', 'where', 'question', 'accuse', 'prove', 'leave', 'hear', 'doing', 'rising'].some((k) => I.has(k))) s += 0.7;
      const ls = this.lastSpeech; // two people already talking to each other
      if (ls && ls.id !== p.id && !ls.addressed && now - ls.t < 5000 && !solo) { const o = players.find((q) => q.id === ls.id); if (o && M.dist(o.head, p.head) < 10) s -= 0.8; }
      return s;
    }
    get convPlayer() { return this.conv && this.players ? this.players.find((p) => p.id === this.conv.id) : null; }
    nod(now) { if (this.puppet) this.puppet.gesture('nod', 0.8); this.faceUntil = now + 4000; }

    hear(p, ev, now, players) {
      const sev = ev.sev || 0, I = new Set(ev.intents || []);
      if (this.state === 'dormant') {
        // it heard that. it will come back sooner, and it will remember who said it
        if (sev > 0) { this.grudge[p.id] = (this.grudge[p.id] || 0) + sev; this.timer = Math.max(10, this.timer - 45 * sev); }
        return;
      }
      if (this.state !== 'disguise') return;
      const mh = this.myHead(), dist = M.dist(mh, p.head);
      if (dist > 45) return;
      if (dist < 25) this.lastHeard[p.id] = now;
      const addressed = this.addressScore(p, I, dist, mh, players, now) >= 2;
      this.lastSpeech = { id: p.id, t: now, addressed };
      if (addressed) { this.lastAddr = { id: p.id, t: now }; this.conv = { id: p.id, until: now + 15000 }; this.lastInteract = now; this.faceUntil = now + 7000; }
      // people answer greetings and insults fast, and take a moment over questions
      const reply = I.has('greet') ? rand(0.3, 0.7) : I.has('accuse') ? (Math.random() < 0.3 ? rand(1.1, 2.0) : rand(0.25, 0.6))
        : I.has('question') || I.has('rising') ? rand(0.6, 1.4) : rand(0.4, 1.0);
      const S = (o, prio = 2, d = reply) => this.say(o, now, d, prio);
      // disrespect: only from words it understood (loudness alone never counts)
      if (sev >= 2) { this.mood = 1; if (Math.random() < 0.4) S('i_hate_you', 3, 0.3); this.reveal(p, now, 'insult', !!this.queue.length); return; }
      if (sev === 1) {
        this.mood = Math.min(1, this.mood + 0.35);
        this.strikes[p.id] = (this.strikes[p.id] || 0) + 1;
        if (this.strikes[p.id] >= 2) { if (Math.random() < 0.5) S(['rude'], 3, 0.25); this.reveal(p, now, 'insult', !!this.queue.length); }
        else if (I.has('leave')) { S({ i_dont_want_to: 0.7, why: 0.3 }); this.refuseUntil = now + 15000; }
        else S({ what_did_i_do: 0.35, why: 0.2, shut_up: 0.25, i_hate_you: 0.2 });
        return;
      }
      // being called out
      if (I.has('accuse')) {
        this.mood = Math.min(1, this.mood + 0.15);
        if (!addressed && Math.random() < 0.5) { S({ one_of_us: 0.5, i_know: 0.25, yeah: 0.25 }); return; }
        const n = (this.accused[p.id] = (this.accused[p.id] || 0) + 1);
        if (n === 1) S({ not_mimic: 0.35, what_did_i_do: 0.2, what_do_you_mean: 0.15, no: 0.15, one_of_us: 0.15 });
        else if (n === 2) S({ not_mimic: 0.3, one_of_us: 0.25, why: 0.2, i_cant_answer_that: 0.25 });
        else { S('i_know'); if (dist < 12) this.pendingReveal = { id: p.id, why: 'found out' }; }
        return;
      }
      // things it has its own strange answer for
      if (I.has('pickle')) return S('pickle');
      if (I.has('rory')) return S('rory');
      if (I.has('claude')) return S('claudes_plan');
      if (I.has('code')) return S('i_cant_code');
      if (I.has('games') && !this.invited && Math.random() < 0.7) return S('wanna_hop');
      if (I.has('gilla') && Math.random() < 0.6) return S('le_gilla');
      // carrying on a conversation it started
      const ex = this.expect;
      if (ex && now > ex.from && now < ex.until && (addressed || dist < 12) && this.followUp(ex, p, I, now, reply)) { this.expect = null; return; }
      if (!addressed) {
        // overheard: it glances over, and now and then chimes in like people do
        if (dist < 25) this.glance = { id: p.id, until: now + rand(0.8, 2.2) };
        if (dist < 10 && Math.random() < 0.1 && this.cooled('chime', now, 30)) S(Math.random() < 0.3 ? ['random'] : { thats_crazy: 0.4, oh: 0.2, yeah: 0.2, what: 0.2 }, 1, reply + 0.6);
        return;
      }
      this.expect = null;
      if (I.has('nowords')) return this.hearTone(p, I, ev, now, reply);
      if (I.has('sorry')) return S({ okay: 0.55, alright: 0.45 });
      if (I.has('howareyou')) return S({ im_fine: 0.72, i_dont_know: 0.14, i_cant_answer_that: 0.14 });
      if (I.has('hear')) return S({ yeah: 0.45, yes: 0.35, hello: 0.2 });
      if (I.has('greet')) {
        const first = !this.greeted[p.id]; this.greeted[p.id] = 1;
        return S(first ? { hello: 0.35, hey: 0.35, lets_talk: 0.2, oh: 0.1 } : { oh: 0.4, hey: 0.35, yeah: 0.25 });
      }
      if (I.has('prove')) return S({ i_cant_answer_that: 0.45, what_do_you_mean: 0.3, why: 0.25 });
      if (I.has('identity')) return S({ i_forgot: 0.35, what: 0.2, i_cant_answer_that: 0.25, what_do_you_mean: 0.2 });
      if (I.has('leave')) { S({ i_dont_want_to: 0.6, why: 0.25, no: 0.15 }); this.refuseUntil = now + 15000; return; }
      if (I.has('where')) {
        if (dist > 8) { S({ im_coming: 0.55, come_here: 0.45 }); if (Math.random() < 0.6) { this.buddy = p.id; this.followUntil = now + 15000; } }
        else S({ what: 0.4, oh: 0.3, i_dont_know: 0.3 });
        return;
      }
      if (I.has('command')) {
        const r = Math.random();
        if (r < 0.12) { S('i_dont_want_to'); this.refuseUntil = now + 10000; return; }
        if (r < 0.2) S('why'); else if (dist > 10) S({ hold_on: 0.5, im_coming: 0.5 }); else S({ okay: 0.4, alright: 0.35, im_coming: 0.25 });
        this.buddy = p.id; this.followUntil = now + 20000; this.refuseUntil = 0;
        return;
      }
      if (I.has('wait')) { S({ okay: 0.45, alright: 0.4, hold_on: 0.15 }); this.waitUntil = now + 6000; return; }
      if (I.has('look')) { S({ what_is_that: 0.45, i_dont_know: 0.25, what: 0.3 }); this.lookAway = { until: now + 2500, dir: Math.random() * 6.28 }; return; }
      if (I.has('doing')) return S({ i_dont_know: 0.5, oh: 0.2, im_fine: 0.15, i_cant_answer_that: 0.15 });
      if (I.has('mean')) return S({ i_dont_know: 0.4, i_forgot: 0.3, i_cant_answer_that: 0.3 });
      if (I.has('bye')) return S({ wait_for_me: 0.4, hold_on: 0.25, why: 0.2, no: 0.15 });
      if (I.has('laugh')) return S({ pranked: 0.2, thats_crazy: 0.25, oh: 0.3, yeah: 0.25 });
      if (I.has('name')) return S({ what: 0.5, yeah: 0.3, yes: 0.2 });
      if (I.has('why')) return S({ i_dont_know: 0.5, i_cant_answer_that: 0.3, i_forgot: 0.2 });
      if (I.has('ynq')) return S({ yeah: 0.24, yes: 0.16, no: 0.18, nah: 0.14, i_dont_know: 0.18, i_cant_answer_that: 0.1 });
      if (I.has('question') || I.has('rising')) return S({ i_dont_know: 0.4, i_forgot: 0.25, what_do_you_mean: 0.25, i_cant_answer_that: 0.1 });
      if (I.has('yes')) { if (Math.random() < 0.5) S({ yeah: 0.35, okay: 0.35, alright: 0.3 }); else this.nod(now); return; }
      if (I.has('no')) { if (Math.random() < 0.5) S({ why: 0.4, oh: 0.3, okay: 0.3 }); return; }
      if (I.has('ack')) { if (Math.random() < 0.5) S(['ack']); else this.nod(now); return; }
      // just talking (words it has no answer for): reacts like a listener, sometimes only a nod
      if (Math.random() < 0.8) S(Math.random() < 0.12 ? ['random'] : this.mood > 0.5 ? { why: 0.3, what: 0.3, shut_up: 0.2, oh: 0.2 } : { thats_crazy: 0.2, yeah: 0.17, oh: 0.15, okay: 0.1, what: 0.1, i_dont_know: 0.1, what_do_you_mean: 0.09, i_know: 0.09 });
      else this.nod(now);
    }

    // When the headset could not load speech recognition it only knows THAT you talked: how long,
    // and whether your voice went up at the end like a question. It still holds a conversation.
    hearTone(p, I, ev, now, reply) {
      const S = (o, d = reply) => this.say(o, now, d, 2);
      const turns = (this.turns[p.id] = (this.turns[p.id] || 0) + 1);
      if (!this.greeted[p.id]) { this.greeted[p.id] = 1; return S(Math.random() < 0.8 ? { hey: 0.45, hello: 0.4, oh: 0.15 } : 'lets_talk', rand(0.3, 0.7)); }
      if (I.has('rising')) return S({ yeah: 0.2, no: 0.1, nah: 0.1, i_dont_know: 0.24, i_cant_answer_that: 0.1, what_do_you_mean: 0.14, i_forgot: 0.12 });
      if (I.has('long')) { if (Math.random() < 0.82) S({ thats_crazy: 0.32, oh: 0.18, yeah: 0.15, what_do_you_mean: 0.15, i_know: 0.1, i_dont_know: 0.1 }); else this.nod(now); return; }
      if (I.has('short')) return S({ what: 0.25, yeah: 0.2, okay: 0.15, oh: 0.15, why: 0.15, hey: turns < 4 ? 0.1 : 0 });
      // keeps the conversation going: sometimes it brings something up itself
      if (Math.random() < 0.25) return S(Math.random() < 0.6 && !this.recent.includes('so_guess_what') ? 'so_guess_what' : this.invited ? 'lets_talk' : 'wanna_hop');
      S({ yeah: 0.2, oh: 0.15, thats_crazy: 0.2, okay: 0.1, i_know: 0.1, what: 0.1, i_dont_know: 0.15 });
    }

    // what it says next, given what it just said and what you answered
    followUp(ex, p, I, now, reply) {
      const S = (o) => this.say(o, now, reply, 2);
      const said = I.size > 0, nw = I.has('nowords');
      // a clear request of its own always gets its own answer
      const strong = ['leave', 'howareyou', 'identity', 'where', 'command', 'wait', 'look', 'hear', 'prove', 'bye', 'doing', 'mean', 'greet', 'sorry'].some((k) => I.has(k));
      switch (ex.kind) {
        case 'guess': // "so guess what" - whatever you say, here it comes
          if (I.has('no')) { S({ okay: 0.4, oh: 0.3, why: 0.3 }); return true; }
          if (strong && !I.has('prompt')) return false;
          this.punchline(now, reply); return true;
        case 'invite': // "wanna hop on gilla or lethal ape after this?"
          if (I.has('yes')) { S({ alright: 0.4, yeah: 0.35, okay: 0.25 }); return true; }
          if (I.has('no')) { S({ why: 0.55, okay: 0.25, oh: 0.2 }); return true; }
          if (nw) { S({ alright: 0.35, okay: 0.3, why: 0.2, oh: 0.15 }); return true; }
          if (strong) return false;
          if (I.has('why') || I.has('question') || I.has('prompt')) { S({ i_dont_know: 0.5, what_do_you_mean: 0.2, i_forgot: 0.3 }); return true; }
          return false;
        case 'talk': // "let's talk"
          if (I.has('no')) { S({ why: 0.5, oh: 0.3, okay: 0.2 }); return true; }
          if (strong) return false;
          if (said) { S(Math.random() < 0.65 ? 'so_guess_what' : { oh: 0.4, okay: 0.3, yeah: 0.3 }); return true; }
          return false;
        case 'greet': // it said hi first
          if (strong && !I.has('greet') && !I.has('hear')) return false;
          if (I.has('greet') || I.has('hear') || I.has('yes') || I.has('speech')) {
            this.greeted[p.id] = 1;
            if (Math.random() < 0.55) S(Math.random() < 0.55 ? 'so_guess_what' : 'lets_talk');
            else this.nod(now);
            return true;
          }
          return false;
        case 'where': // "where are you?" - you answered, so it comes to you
          if (strong && !I.has('command') && !I.has('where')) return false;
          if (said) { S({ im_coming: 0.6, hold_on: 0.15, oh: 0.25 }); this.buddy = p.id; this.followUntil = now + 15000; return true; }
          return false;
        case 'notice': // "what is that?"
          if (I.has('question') || I.has('prompt') || I.has('where') || I.has('look') || I.has('rising') || nw) { S({ i_dont_know: 0.55, what_do_you_mean: 0.15, oh: 0.15, i_forgot: 0.15 }); return true; }
          if (I.has('no')) { S({ okay: 0.5, oh: 0.5 }); return true; }
          return false;
        case 'asked': // it said "what?" and you explained
          if (I.has('sorry')) { S({ okay: 0.55, alright: 0.45 }); return true; }
          if (strong || I.has('question')) return false;
          if (said) { S({ oh: 0.3, okay: 0.25, thats_crazy: 0.25, i_dont_know: 0.2 }); return true; }
          return false;
        case 'accuse': // "I think one of us might be the mimic"
          if (strong) return false;
          if (I.has('question') || I.has('prompt') || I.has('rising')) { S({ i_dont_know: 0.45, i_cant_answer_that: 0.3, what_do_you_mean: 0.25 }); return true; }
          if (I.has('yes')) { S({ i_know: 0.6, yeah: 0.4 }); return true; }
          if (I.has('no')) { S({ okay: 0.4, what_do_you_mean: 0.3, i_dont_know: 0.3 }); return true; }
          if (nw) { S({ i_dont_know: 0.4, what_do_you_mean: 0.3, okay: 0.3 }); return true; }
          return false;
      }
      return false;
    }

    // something happened in the world (called by the game): it reacts like a person would
    react(kind, now) {
      if (this.state !== 'disguise' || this.age < 3) return;
      const r = Math.random();
      if (kind === 'blackout' && r < 0.5) this.say({ what: 0.35, what_is_that: 0.3, oh: 0.2, i_dont_know: 0.15 }, now, rand(0.8, 1.8), 2);
      else if (kind === 'gray' && r < 0.55) this.say({ what: 0.3, why: 0.25, i_dont_know: 0.25, what_is_that: 0.2 }, now, rand(0.6, 1.4), 2);
      else if (kind === 'dreidel' && r < 0.3) this.say({ oh: 0.5, what_is_that: 0.3, thats_crazy: 0.2 }, now, rand(0.5, 1.2), 1);
      if (this.puppet && (kind === 'blackout' || kind === 'gray')) this.puppet.gesture('lookaround', 1.8);
    }

    // ----- disguised: acting like a player
    mingle(dt, now, players) {
      this.age += dt;
      this.players = players;
      this.mood = Math.max(0, this.mood - dt * 0.01);
      const P = this.puppet, mh = P.loco.headW;
      const info = players.map((p) => ({ p, d: M.dist(p.head, mh), looking: this.gaze(p, mh, 0.9) }));
      info.sort((a, b) => a.d - b.d);
      const nearest = info[0];
      // who to stick with: whoever it is talking with, otherwise someone nearby
      if (this.conv && now < this.conv.until && players.some((p) => p.id === this.conv.id)) this.buddy = this.conv.id;
      let buddy = info.find((x) => x.p.id === this.buddy) || nearest;
      if (!buddy) return;
      if (!this.buddy) this.buddy = buddy.p.id;
      if (now > this.followUntil && !(this.conv && now < this.conv.until) && Math.random() < dt * 0.03 && info.length > 1) this.buddy = pick(info).p.id;
      const alone = (x) => !players.some((o) => o !== x.p && M.dist(o.head, x.p.head) < 14);

      // staring
      for (const x of info) {
        // looking at someone you are talking with is not staring
        const chatting = x.p.talking || now - (this.lastHeard[x.p.id] || -1e9) < 9000 || this.line || now - this.lastLineEnd < 4000;
        if (x.looking && x.d < 9 && !chatting) this.stare[x.p.id] = (this.stare[x.p.id] || 0) + dt; else this.stare[x.p.id] = Math.max(0, (this.stare[x.p.id] || 0) - dt * 2);
        if (this.stare[x.p.id] > 5 && this.cooled('stare' + x.p.id, now, 18)) {
          this.stares[x.p.id] = (this.stares[x.p.id] || 0) + 1;
          this.mood = Math.min(1, this.mood + 0.1);
          this.say(this.stares[x.p.id] >= 2 ? { what: 0.4, i_know: 0.35, why: 0.25 } : 'what', now, 0.2, 2);
          if (this.stares[x.p.id] >= 3 && alone(x)) this.pendingReveal = { id: x.p.id, why: 'stared' };
        }
      }
      // being hit: it flinches first
      const chest = M.add(mh, [0, -0.35, 0]);
      for (const x of info) {
        if (x.d > 3) continue;
        for (const h of x.p.hands) {
          if ((M.dist(h, mh) < 0.32 || M.dist(h, chest) < 0.4) && (x.p.handSpeed || 0) > 1.5 && this.cooled('hit' + x.p.id, now, 0.8)) {
            P.gesture('flinch', 0.55);
            this.mood = Math.min(1, this.mood + 0.25); this.lastInteract = now;
            const n = (this.hits[x.p.id] = (this.hits[x.p.id] || 0) + 1);
            if (n === 1) this.say({ what: 0.45, what_did_i_do: 0.35, why: 0.2 }, now, 0.25, 2);
            else if (n === 2) this.say({ shut_up: 0.35, what_did_i_do: 0.35, i_hate_you: 0.3 }, now, 0.25, 2);
            else this.reveal(x.p, now, 'hit');
          }
        }
      }
      if (this.state !== 'disguise') return;
      // walking up to people like someone who just joined: "hey" and a wave
      if (!this.arrived && nearest.d < 7 && this.age > 2.5) {
        this.arrived = true;
        if (Math.random() < 0.85) this.say({ hey: 0.5, hello: 0.5 }, now, rand(0.2, 0.8), 1);
      }
      // what everyone is doing: how fast and which way they move, jumping, up a tree, out of sight
      for (const x of info) this.track(x, dt, now, mh);
      const bv = this.pv[buddy.p.id] || { v: [0, 0], s: 0, rate: 0 };
      this.notice(info, buddy, bv, now, mh, alone);
      if (this.state !== 'disguise') return;
      // falling behind / losing people
      if (!this.walking && !this.chasing(now) && buddy.d > 14 && buddy.d < 32 && this.cooled('follow', now, 25)) this.say('wait_for_me', now, 0.3, 1);
      if (buddy.d >= 32 && this.cooled('lost', now, 30)) this.say('where_are_you', now, 0.3, 1);
      if (!this.walking && buddy.d > 9 && buddy.d < 18 && alone(buddy) && !buddy.looking && this.cooled('lure', now, 40) && Math.random() < 0.5) this.say('come_here', now, 0.4, 1);
      // small talk when it is quiet (more often right next to someone, most of all on a walk together)
      if (this.age > this.nextChatter && this.canTalk(now, players)) {
        const r = Math.random();
        if (this.walking && r < 0.3) this.pointOut(now, mh, bv);
        else if (r < 0.2) this.say(['random'], now, 0, 1);
        else if (r < 0.38) this.say('so_guess_what', now, 0, 1);
        else if (r < 0.44 && !this.invited) this.say('wanna_hop', now, 0, 1);
        else if (r < 0.55 && players.length > 1) this.say('one_of_us', now, 0, 1);
        else if (r < 0.66) this.pointOut(now, mh, bv);
        else if (r < 0.78) this.say('lets_talk', now, 0, 1);
        else this.say({ oh: 0.25, i_dont_know: 0.2, yeah: 0.15, okay: 0.15, thats_crazy: 0.25 }, now, 0, 1);
        this.nextChatter = this.age + (this.walking ? rand(9, 20) : buddy.d < 10 ? rand(12, 28) : rand(22, 48));
      }
      // the right moment: someone on their own, close by, looking away, not talking to it
      for (const x of info) this.unseen[x.p.id] = this.gaze(x.p, mh, 0.5) ? 0 : (this.unseen[x.p.id] || 0) + dt;
      if (this.walking && buddy.d < 6) this.lastInteract = now; // a walk together counts as doing something with it
      const talkedRecently = now - this.lastInteract < 15000;
      if (this.age > 70 && !this.pendingReveal && !talkedRecently) {
        for (const x of info) if (x.d < 6 && this.unseen[x.p.id] > 5 && alone(x) && Math.random() < dt * 0.02) { this.pendingReveal = { id: x.p.id, why: 'ambush' }; break; }
      }
      // out of patience: at 120 s if nobody is doing anything with it; talking or walking with it buys time (not forever)
      if ((this.age > 120 && now - this.lastInteract > 25000) || this.age > 300) this.pendingReveal = this.pendingReveal || { id: nearest.p.id, why: 'impatient' };
      if (this.pendingReveal && !this.line && !this.queue.length) {
        const t = players.find((p) => p.id === this.pendingReveal.id) || nearest.p;
        this.reveal(t, now, this.pendingReveal.why);
        return;
      }

      // ---- moving
      let goal = null, run = 0;
      const bd = buddy.d, talking = now < this.faceUntil && bd < 7;
      const bdir = bv.s > 0.4 ? [bv.v[0] / bv.s, bv.v[1] / bv.s] : null;
      P.faceTo = null;
      // walking together: they set off and it walks beside them at their pace
      if (!this.walking && bv.s > 0.9 && bd < 14 && !this.chasing(now) && now >= this.waitUntil && this.cooled('walkstart', now, 2)) {
        this.walking = true; this.stillT = 0;
        const pp = bdir ? [-bdir[1], bdir[0]] : [1, 0];
        this.side = (mh[0] - buddy.p.head[0]) * pp[0] + (mh[2] - buddy.p.head[2]) * pp[1] >= 0 ? 1 : -1;
      }
      if (this.walking) { this.stillT = bv.s < 0.5 ? (this.stillT || 0) + dt : 0; if (this.stillT > 0.9 || bd > 22) { this.walking = false; this.stopped = now; } }
      if (now < this.waitUntil) goal = null;
      else if (this.chasing(now)) {
        // after someone who ran off
        goal = [buddy.p.head[0] + bv.v[0] * 0.5, mh[1], buddy.p.head[2] + bv.v[1] * 0.5]; run = 1;
        if (bd < 2.6 && bv.s < 1) this.chaseUntil = 0;
      } else if (this.walking && bdir) {
        // beside them (behind them in the narrow vents), a little ahead of where they are now
        const pp = [-bdir[1], bdir[0]], off = this.w.route ? [-bdir[0] * 1.7, -bdir[1] * 1.7] : [pp[0] * this.side * 1.7 + bdir[0] * 0.15, pp[1] * this.side * 1.7 + bdir[1] * 0.15];
        goal = [buddy.p.head[0] + off[0] + bv.v[0] * 0.45, mh[1], buddy.p.head[2] + off[1] + bv.v[1] * 0.45];
        const e = Math.hypot(goal[0] - mh[0], goal[2] - mh[2]);
        run = M.clamp(0.12 + e * 0.22 + bv.s / 6.5, 0.12, 1);
      } else if (bd < 1.6 && this.mood < 0.6) { goal = M.addScaled(mh, M.norm(M.sub(mh, buddy.p.head)), 2); run = 0.3; } // personal space (less when annoyed)
      else if (talking && bd > 1.2) { P.faceTo = buddy.p.head; this.wander = null; }
      else if (bd > 4.5 || ((now < this.followUntil || now < this.refuseUntil) && bd > 2.2)) {
        const dir = M.norm(M.sub(mh, buddy.p.head));
        goal = M.addScaled(buddy.p.head, dir, now < this.followUntil ? 1.8 : 2.8);
        run = bd > 12 ? 1 : bd > 7 ? 0.7 : 0.35;
      } else if (now - (this.stopped || 0) < 4000 && bd > 1.2) { P.faceTo = buddy.p.head; } // they stopped walking: so does it, and turns to them
      else if (Math.random() < dt * 0.12) {
        // shuffle around near them like a bored player: a few steps to a new spot, sometimes a hop
        const a = Math.atan2(mh[0] - buddy.p.head[0], mh[2] - buddy.p.head[2]) + rand(-0.8, 0.8), r = rand(2.4, 4.0);
        this.wander = { until: now + rand(1.5, 3.5), to: [buddy.p.head[0] + Math.sin(a) * r, mh[1], buddy.p.head[2] + Math.cos(a) * r] };
        if (Math.random() < 0.15 && bd > 3) P.hop(0.45);
      }
      if (!goal && !talking && this.wander && now < this.wander.until) { goal = this.wander.to; run = 0.2; }
      // what it looks at: whoever is talking, whoever just did something, its buddy; a glance at whoever it overheard
      let look = buddy.p.head;
      const talker = info.find((x) => x.p.talking && x.d < 25);
      if (talker) look = talker.p.head;
      if (this.watch && now < this.watch.until) { const g = players.find((q) => q.id === this.watch.id); if (g) look = g.head; }
      if (this.glance && now < this.glance.until) { const g = players.find((q) => q.id === this.glance.id); if (g) look = g.head; }
      if (this.lookAway && now < this.lookAway.until) look = this.lookAway.pt || M.add(mh, [-Math.sin(this.lookAway.dir) * 10, 0.5, -Math.cos(this.lookAway.dir) * 10]);
      P.listening = !!(talker && this.conv && talker.p.id === this.conv.id && talker.d < 8);
      P.attend = P.listening || talking ? 'speaker' : 'normal';
      P.update(dt, goal, run, look, this.voice || 0);
    }

    chasing(now) { return now < (this.chaseUntil || 0); }
    // smoothed movement of a player: velocity, speed, moving away from it or towards it, vertical speed, height off the ground
    track(x, dt, now, mh) {
      const id = x.p.id, h = x.p.head, t = this.pv[id] || (this.pv[id] = { v: [0, 0], vy: 0, s: 0, rate: 0, prev: h.slice(), away: 0, high: 0, hidden: 0, seen: h.slice(), slow: 0 });
      if (dt > 0) {
        const k = 1 - Math.exp(-dt / 0.25), rv = [(h[0] - t.prev[0]) / dt, (h[2] - t.prev[2]) / dt], ry = (h[1] - t.prev[1]) / dt;
        if (Math.hypot(rv[0], rv[1]) < 40) { t.v[0] += (rv[0] - t.v[0]) * k; t.v[1] += (rv[1] - t.v[1]) * k; t.vy += (ry - t.vy) * k; }
      }
      t.prev = h.slice();
      t.s = Math.hypot(t.v[0], t.v[1]);
      const out = M.norm([h[0] - mh[0], 0, h[2] - mh[2]]);
      t.rate = t.v[0] * out[0] + t.v[1] * out[2];
      t.above = h[1] - this.w.heightAt(h[0], h[2]);
    }
    // reacting to what people do, like a person would
    notice(info, buddy, bv, now, mh, alone) {
      const P = this.puppet;
      for (const x of info) {
        const t = this.pv[x.p.id], id = x.p.id; if (!t) continue;
        // running away from it (also sprinting off ahead on a walk)
        const fleeing = x.d < 28 && (t.rate > 3.0 || (t.s > 4.4 && t.rate > 1.2));
        t.away = fleeing ? t.away + 1 / 72 : Math.max(0, t.away - 1 / 36);
        if (t.away > 0.4 && this.age > 4 && this.cooled('flee' + id, now, 16)) {
          this.say(x.d > 14 ? { wait_for_me: 0.45, hold_on: 0.25, why_running: 0.3 } : { why_running: 0.7, wait_for_me: 0.15, hold_on: 0.15 }, now, rand(0.1, 0.35), 2);
          this.buddy = id; this.chaseUntil = now + 9000; this.walking = false; this.fled = { id, t: now };
          this.watch = { id, until: now + 2500 };
        }
        // it caught up after they ran: "why?"
        if (this.fled && this.fled.id === id && now - this.fled.t > 1500 && now - this.fled.t < 30000 && x.d < 3.2 && t.s < 1 && this.cooled('askwhy' + id, now, 30)) {
          this.fled = null; this.chaseUntil = 0;
          this.say({ why: 0.4, what: 0.25, what_did_i_do: 0.35 }, now, rand(0.3, 0.7), 2); this.faceUntil = now + 5000;
        }
        // walking off while it is talking to them
        const leaving = this.conv && this.conv.id === id && now - this.lastLineEnd < 5000 && t.rate > 1.0 && t.s < 3.2 && x.d > 4;
        t.slow = leaving ? t.slow + 1 / 72 : 0;
        if (t.slow > 1.5 && !this.walking && this.cooled('leave' + id, now, 25)) { this.say({ wait_for_me: 0.4, hold_on: 0.3, why: 0.3 }, now, 0.2, 2); this.buddy = id; this.followUntil = now + 15000; }
        // rushing straight at it
        if (t.rate < -3.5 && x.d < 4 && this.cooled('rush' + id, now, 12)) { P.gesture('flinch', 0.5); if (Math.random() < 0.5) this.say({ what: 0.5, oh: 0.5 }, now, 0.2, 1); }
        // a big jump nearby: it watches, and sometimes jumps too
        if (t.vy > 2.6 && x.d < 10 && this.cooled('jump' + id, now, 8)) { this.watch = { id, until: now + 1500 }; if (Math.random() < 0.3) P.hop(0.45); }
        // up a tree: it looks up at them, maybe says something
        t.high = t.above > 2.1 && x.d < 15 ? t.high + 1 / 72 : 0;
        if (t.high > 2 && this.cooled('tree' + id, now, 30)) { this.watch = { id, until: now + 3000 }; if (Math.random() < 0.45) this.say({ what: 0.35, come_here: 0.4, what_is_that: 0.25 }, now, 0.4, 1); }
        // out of sight (behind a tree, round a corner): it goes looking
        const visible = x.d < 3 || !this.w.sphereCast(mh, x.p.head, 0.15).hit;
        if (visible) { t.hidden = 0; t.seen = x.p.head.slice(); } else if (x.d < 20) t.hidden += 1 / 72;
        if (t.hidden > 3.5 && id === buddy.p.id && !this.chasing(now) && this.cooled('hide' + id, now, 25)) {
          this.say({ where_are_you: 0.7, hello: 0.3 }, now, 0.3, 1);
          this.wander = { until: now + 5000, to: t.seen.slice() };
        }
      }
    }
    // "what is that?" pointing at something real nearby (a tree, the door, the computer...), ahead of it if it is walking
    pointOut(now, mh, bv) {
      const W = this.w, fwd = bv && bv.s > 0.5 ? [bv.v[0] / bv.s, bv.v[1] / bv.s] : null, cands = [];
      for (const t of W.trees || []) { const dx = t.x - mh[0], dz = t.z - mh[2], d = Math.hypot(dx, dz); if (d > 4 && d < 30 && (!fwd || (dx * fwd[0] + dz * fwd[1]) / d > 0.4)) cands.push([t.x, t.top - 1, t.z]); }
      if (W.door) cands.push([W.door.pos[0], W.door.pos[1] + 1.2, W.door.pos[2]]);
      if (W.computer) cands.push(W.computer.centre.slice());
      for (const d of W.dreidels || []) cands.push([d.pos[0], 0.3, d.pos[2]]);
      for (const v of W.valves || []) cands.push(v.pos.slice());
      if (W.bucket) cands.push([W.bucket.pos[0], 0.3, W.bucket.pos[2]]);
      const near = cands.filter((c) => Math.hypot(c[0] - mh[0], c[2] - mh[2]) < 32);
      const pt = near.length ? pick(near) : null;
      this.say('what_is_that', now, 0, 1);
      this.lookAway = { until: now + 2600, dir: Math.random() * 6.28, pt };
    }

    reveal(p, now, why, afterLine) {
      if (this.state !== 'disguise') return;
      this.state = 'reveal'; this.target = p.id; this.why = why; this.rt = afterLine ? -this.durOf((this.queue[0] || {}).id || 'oh') : 0;
      this.pendingReveal = null;
    }
    revealing(dt, now, players) {
      this.rt += dt;
      const P = this.puppet;
      const t = players.find((p) => p.id === this.target) || players[0];
      if (this.rt < 0.9) { if (t) P.update(dt, null, 0, t.head, 0); this.twitch = Math.max(0, this.rt) / 0.9; return; }
      if (!this.monster) {
        // the disguise comes off: same spot, the real thing
        const h = P.loco.headW;
        this.monster = { pos: [h[0], this.w.heightAt(h[0], h[2]), h[2]], yaw: P.loco.rigYaw, vel: [0, 0, 0], phase: 0, run: 0, climb: 0, lunge: 0, t: 0 };
        this.queue.length = 0; this.line = null;
        this.screechSeq = (this.screechSeq || 0) + 1;
      }
      const m = this.monster; m.t += dt;
      if (t) m.yaw = Math.atan2(t.head[0] - m.pos[0], t.head[2] - m.pos[2]);
      if (this.rt > 1.6) { this.state = 'chase'; this.chaseT = 0; }
    }
    chase(dt, now, players) {
      const m = this.monster; m.t += dt; this.chaseT += dt;
      let t = players.find((p) => p.id === this.target);
      if (!t) { t = players.slice().sort((a, b) => M.dist(a.head, m.pos) - M.dist(b.head, m.pos))[0]; if (t) this.target = t.id; }
      if (!t) return this.vanish(now);
      const dx = t.head[0] - m.pos[0], dz = t.head[2] - m.pos[2], dh = Math.hypot(dx, dz);
      const ground = this.w.heightAt(m.pos[0], m.pos[2]);
      // straight at you in the open, along the ducts in the vents
      const aim = this.w.route ? this.w.route([m.pos[0], 1, m.pos[2]], t.head) : t.head;
      const want = Math.atan2(aim[0] - m.pos[0], aim[2] - m.pos[2]);
      m.yaw += M.angWrap(want - m.yaw) * Math.min(1, dt * 14);
      // unescapable on purpose: always far faster than you, and faster still the faster you go
      const top = Math.max(17, (t.speed || 0) * 1.6 + 8) + Math.min(4, this.chaseT * 0.5);
      const acc = Math.min(1, dt * 6);
      const sp = dh > 1.2 ? top : 4;
      m.vel[0] += (Math.sin(m.yaw) * sp - m.vel[0]) * acc; m.vel[2] += (Math.cos(m.yaw) * sp - m.vel[2]) * acc;
      m.pos[0] += m.vel[0] * dt; m.pos[2] += m.vel[2] * dt;
      // around trunks and rocks
      const body = [m.pos[0], m.pos[1] + 1.1, m.pos[2]];
      const push = this.w.pushOut(body, 0.42);
      // never stuck behind a trunk: slide round it, never back
      if (M.dot([push[0], 0, push[2]], [Math.sin(want), 0, Math.cos(want)]) < -0.01) { const side = Math.sign(M.angWrap(want - Math.atan2(push[0], push[2]))) || 1; m.pos[0] += Math.cos(want) * side * top * dt * 0.5; m.pos[2] -= Math.sin(want) * side * top * dt * 0.5; }
      m.pos[0] += push[0]; m.pos[2] += push[2];
      // climbing after someone up a tree
      const above = t.head[1] - this.w.heightAt(t.head[0], t.head[2]);
      const climbing = above > 1.9 && dh < 3.5;
      m.climb += ((climbing ? 1 : 0) - m.climb) * Math.min(1, dt * 8);
      const g2 = this.w.heightAt(m.pos[0], m.pos[2]);
      const wantY = climbing ? Math.max(g2, t.head[1] - 1.8) : g2;
      m.pos[1] += (wantY - m.pos[1]) * Math.min(1, dt * (climbing ? 7 : 12));
      void ground;
      const hs = Math.hypot(m.vel[0], m.vel[2]);
      m.run = M.clamp(hs / 6, 0, 1) * (1 - m.climb * 0.7);
      // longer strides as it speeds up (about 8 steps a second flat out)
      m.phase += dt * (0.8 + Math.min(hs, 7) * 0.3 + Math.max(0, hs - 7) * 0.12) * (1 + m.climb);
      m.lunge = M.clamp(1 - (M.dist(t.head, [m.pos[0], m.pos[1] + 1.8, m.pos[2]]) - 1) / 3, 0, 1);
      m.look = t.head;
      // caught
      const reach = M.dist(t.head, [m.pos[0], m.pos[1] + 1.8, m.pos[2]]);
      if (reach < 2.1 || (dh < 1.95 && Math.abs(t.head[1] - (m.pos[1] + 1.5)) < 2.4)) {
        this.kill = { id: t.id, seq: ++this.killSeq };
        this.state = 'kill'; this.killT = 0;
        return;
      }
      // it talks while it hunts you, once
      if (!this.chaseLine && this.chaseT > 2.2 && dh > 12 && !this.line) {
        this.chaseLine = true;
        const r = Math.random();
        if (r < 0.55) this.speakNow('why_running', now); else if (r < 0.8) this.speakNow('come_here', now);
      }
      // got away for long enough
      if (this.chaseT > 75) { this.vanish(now); this.speakNow('pranked', now); this.expect = null; }
    }
    // it lands on whoever it caught, then it is gone
    killing(dt, now, players) {
      const m = this.monster; this.killT += dt; m.t += dt;
      const t = players.find((p) => p.id === (this.kill && this.kill.id));
      if (t) {
        const dx = t.head[0] - m.pos[0], dz = t.head[2] - m.pos[2], d = Math.hypot(dx, dz) || 1;
        m.yaw = Math.atan2(dx, dz);
        const k = Math.min(1, dt * 14), stop = 0.55;
        if (d > stop) { m.pos[0] += dx / d * (d - stop) * k; m.pos[2] += dz / d * (d - stop) * k; }
        m.pos[1] += (Math.max(this.w.heightAt(m.pos[0], m.pos[2]), t.head[1] - 1.9) - m.pos[1]) * k;
        m.look = t.head;
      }
      m.vel = [0, 0, 0]; m.run *= 0.8; m.lunge = 1;
      if (this.killT > 0.45) this.vanish(now, true);
    }
    vanish(now, killed) {
      this.state = 'dormant'; this.timer = rand(200, 280); this.monster = null; this.puppet = null; this.twitch = 0; this.expect = null;
      if (!killed) this.goodbye = true;
      this.queue.length = 0;
    }

    // what to draw and send
    packet() {
      const o = { s: this.state[0], n: this.name || '', c: this.color || null };
      if (this.state === 'disguise' || (this.state === 'reveal' && !this.monster)) { o.f = 'v'; o.v = this.puppet ? this.puppet.out() : null; o.tw = this.twitch || 0; }
      else if (this.monster) { const m = this.monster; o.f = 'm'; o.q = [m.pos[0], m.pos[1], m.pos[2], m.yaw, m.phase, m.run, m.climb, m.lunge, (m.look || m.pos)[0], (m.look || m.pos)[1], (m.look || m.pos)[2], this.state === 'reveal' ? 1 : 0]; }
      if (this.line) o.l = [this.line.id, this.line.seq];
      if (this.lastCut) o.lc = this.lastCut;
      if (this.kill) o.k = [this.kill.id, this.kill.seq];
      o.sc = this.screechSeq || 0;
      return o;
    }
  }

  V.Interp = Interp;
  V.MonsterPose = MonsterPose;
  V.extractClip = extractClip;
  V.Puppet = Puppet;
  V.MimicBrain = MimicBrain;
})(globalThis.V || (globalThis.V = {}));
