// Vorm - VR only. Black loading screen with a tree, then straight into the headset.
(function () {
  'use strict';
  const V = globalThis.V, M = V.m;
  const $ = (id) => document.getElementById(id);

  // ---------- settings (kept on this device)
  const DEFAULTS = { name: '', room: 'vorm', height: 0, eyeH: 0, turn: 'snap', handTilt: 0, arm: 1.12, vol: 0.8, vrRes: 0.8, mic: true, color: [9, 9, 9], ver: 2 };
  const S = Object.assign({}, DEFAULTS);
  try { const saved = JSON.parse(localStorage.getItem('vorm.settings') || '{}'); Object.assign(S, saved); if (!saved.ver || saved.ver < 2) { S.arm = Math.max(S.arm || 1, 1.12); S.ver = 2; } } catch (e) {}
  if (!S.name) S.name = 'ВОРМ' + ((Math.random() * 900 + 100) | 0);
  // a room code can ride on the link: .../index.html#myroom
  const hashRoom = (location.hash || '').replace('#', '');
  S.room = hashRoom ? V.cleanRoom(hashRoom) : 'vorm';
  const save = () => { try { localStorage.setItem('vorm.settings', JSON.stringify(S)); } catch (e) {} };

  const app = { S };
  const msg = (t) => { const el = $('msg'); el.textContent = t || ''; el.classList.toggle('hide', !t); };

  // ---------- the loading screen: one still tree on black
  function drawTree() {
    const c = $('tree'), x = c.getContext('2d'), W = c.width, H = c.height;
    x.fillStyle = '#000'; x.fillRect(0, 0, W, H);
    const r = M.rng(1987);
    x.strokeStyle = x.fillStyle = '#b9b2a2';
    x.lineCap = 'round';
    const leaves = [];
    const branch = (px, py, ang, len, w, depth) => {
      const ex = px + Math.cos(ang) * len, ey = py + Math.sin(ang) * len;
      x.lineWidth = w; x.beginPath(); x.moveTo(px, py);
      x.quadraticCurveTo((px + ex) / 2 + (r() - 0.5) * len * 0.25, (py + ey) / 2, ex, ey); x.stroke();
      if (depth <= 0 || len < 6) { leaves.push([ex, ey]); return; }
      const n = depth > 3 ? 2 : 2 + (r() < 0.5 ? 1 : 0);
      for (let i = 0; i < n; i++) branch(ex, ey, ang + (r() - 0.5) * 1.3 + (i - (n - 1) / 2) * 0.55, len * (0.66 + r() * 0.14), w * 0.66, depth - 1);
    };
    branch(W / 2, H * 0.92, -Math.PI / 2 + (r() - 0.5) * 0.06, H * 0.2, W * 0.032, 7);
    for (const [lx, ly] of leaves) { x.beginPath(); x.arc(lx, ly, 2.2 + r() * 3.2, 0, Math.PI * 2); x.fill(); }
    x.fillRect(W * 0.3, H * 0.92, W * 0.4, 2); // a strip of ground
  }

  async function loadRigBytes() {
    try {
      const r = await fetch('Vorm_Rig.glb', { cache: 'no-cache' });
      if (r.ok) { const b = await r.arrayBuffer(); if (new DataView(b).getUint32(0, true) === 0x46546c67) return b; }
    } catch (e) {}
    // fall back to the copy embedded in rig_data.js (used where .glb files cannot be served)
    if (!self.VORM_RIG_B64) {
      await new Promise((res) => { const s = document.createElement('script'); s.src = 'rig_data.js'; s.onload = res; s.onerror = res; document.head.appendChild(s); });
    }
    if (self.VORM_RIG_B64) return V.b64ToBuffer(self.VORM_RIG_B64);
    throw new Error('Could not load Vorm_Rig.glb');
  }

  async function boot() {
    drawTree();
    if (!navigator.xr) { msg('Vorm is VR only. Open this page in the Meta Quest browser.'); return; }
    let gfx;
    try { gfx = new V.GFX($('c')); } catch (e) { msg('This browser cannot run WebGL2.'); return; }
    let tpl;
    try { tpl = V.buildRig(await loadRigBytes()); V.analyseHands(tpl); } catch (e) { msg('The rig failed to load.'); return; }
    await new Promise((r) => setTimeout(r, 20));
    const world = V.buildWorld(1987);
    const vents = V.buildVents(2);
    const pools = V.buildPoolrooms(3);
    const scene = new V.Scene(gfx, world, tpl);
    scene.addVents(vents);
    scene.addPool(pools);
    scene.setLevel(1);
    await scene.ready;
    Object.assign(app, { gfx, world, scene, tpl, level: 1, worlds: { 1: world, 2: vents, 3: pools } });
    setupLevels();
    app.die = (now, kind) => die(now, kind);
    Object.assign(app, { goLevel, startDoor, startGray: (now) => startGray(now), startCopy: (now) => startCopy(now) });
    await loadMimic();
    await loadMonsters();
    app.localRig = new V.RigPose(tpl);
    scene.setHeadJoints('vorm', app.localRig.headSet);
    app.localRig.setHandTilt(S.handTilt);
    app.loco = new V.Loco(world);
    if (S.eyeH) app.loco.eyeH = S.eyeH;
    app.loco.heightOffset = S.height; app.loco.armScale = S.arm;
    app.sound = new V.Sound(); app.sound.vol = S.vol;
    app.panel = new V.Panel(gfx, app);
    app.hud = new V.Hud(gfx);
    app.remoteRigs = new Map();
    app.computer = new V.Computer(app);
    app.badges = new V.BadgeBoard(app);
    app.badge = (id) => app.badges.earn(id);
    app.ears = new V.Ears();
    await app.ears.request(); // asks for the microphone here, on the black screen, not inside VR
    startNet(); // after the microphone, so voice chat has it from the first connection
    app.ready = true;
    if (V.TEST_MODE) V.app = app;
    let ok = false;
    try { ok = await navigator.xr.isSessionSupported('immersive-vr'); } catch (e) {}
    if (!ok) { msg('Vorm is VR only. Open this page in the Meta Quest browser.'); return; }
    goIn();
  }


  // ---------- the mimic's body, its true form and its voice
  async function loadBytes(file, b64name, script) {
    try { const r = await fetch(file, { cache: 'no-cache' }); if (r.ok) { const b = await r.arrayBuffer(); if (b.byteLength > 12 && new DataView(b).getUint32(0, true) === 0x46546c67) return b; } } catch (e) {}
    if (!self[b64name] && script) await new Promise((res) => { const s = document.createElement('script'); s.src = script; s.onload = res; s.onerror = res; document.head.appendChild(s); });
    return self[b64name] ? V.b64ToBuffer(self[b64name]) : null;
  }
  async function loadMimic() {
    app.mimicRig = new V.RigPose(app.tpl);
    app.lines = V.MIMIC_LINES.map((l) => Object.assign({}, l));
    app.lineBuf = {};
    app.brains = { 1: new V.MimicBrain(app.worlds[1], app.lines), 2: new V.MimicBrain(app.worlds[2], app.lines), 3: new V.MimicBrain(app.worlds[3], app.lines) };
    app.brains[2].timer = 70 + Math.random() * 40; // down in the vents it shows up sooner
    app.brains[3].timer = 90 + Math.random() * 50;
    app.brain = app.brains[1];
    app.mimV = new V.Interp(29, [3, 10, 17]);
    app.mimQ = new V.Interp(12, [], [3]);
    app.seen = { line: '', screech: '', kill: '', xT: 0 };
    app.evSeen = {};
    app.sfxBytes = await Promise.all(Object.values(V.SFX).map((f) => fetch(f).then((r) => (r.ok ? r.arrayBuffer() : null)).catch(() => null)));
    app.lineBytes = await Promise.all(app.lines.map((l) => fetch(l.file).then((r) => (r.ok ? r.arrayBuffer() : null)).catch(() => null)));
    try {
      const mb = await loadBytes('Mimic.glb', 'VORM_MIMIC_B64', 'mimic_data.js');
      if (mb) {
        app.monTpl = V.buildRig(mb);
        await app.scene.addRig('monster', app.monTpl);
        app.monPose = new V.MonsterPose(app.monTpl, V.extractClip(mb, app.monTpl, 'idle'));
        app.monScale = 2.5 / app.monPose.height;
        app.monScales = { 1: 2.5 / app.monPose.height, 2: 1.95 / app.monPose.height, 3: 2.35 / app.monPose.height }; // it has to fit in the ducts and the arches
      }
    } catch (e) { app.monPose = null; }
  }
  // Blood (a statue-like thing with no skeleton) and Siphus (four legs, no animations)
  async function loadMonsters() {
    app.mons = { 1: { blood: new V.BloodBrain(app.worlds[1], 1) }, 2: {}, 3: { blood: new V.BloodBrain(app.worlds[3], 3), siphus: new V.SiphusBrain(app.worlds[3]) } };
    app.bloodI = new V.Interp(7, [], [4]); app.siphI = new V.Interp(8, [], [3]);
    app.monSeen = { bseq: null, xT: 0 };
    try {
      const bb = await loadBytes('blood.glb', 'VORM_BLOOD_B64', 'blood_data.js');
      if (bb) { app.bloodTpl = V.buildRig(bb); await app.scene.addRig('blood', app.bloodTpl); app.bloodH = app.bloodTpl.bounds ? app.bloodTpl.bounds.hi[1] : 5.9; }
    } catch (e) { app.bloodTpl = null; }
    try {
      const sb = await loadBytes('Siphus.glb', 'VORM_SIPHUS_B64', 'siphus_data.js');
      if (sb) {
        app.siphTpl = V.buildRig(sb); await app.scene.addRig('siphus', app.siphTpl);
        app.siphPose = new V.SiphusPose(app.siphTpl); app.siphScale = 1.85 / app.siphPose.height;
        app.mons[3].siphus.strideW = app.siphPose.stride * app.siphScale;
      }
    } catch (e) { app.siphPose = null; }
    // what you see when one of them gets you
    app.scareMakers = {
      siphus: (target, yaw, e, headW) => {
        if (!app.siphPose) return [];
        target = M.addScaled(target, M.norm(M.sub(target, headW)), 0.25 + 1.0 * app.siphScale); // its mouth, not its head, in your face
        const sc = app.siphScale, args = { pos: [0, 0, 0], yaw, phase: e * 1.5, run: 1, speed: 1, t: e * 3, scale: sc, lunge: 1, sweep: Math.sin(e * 40) * 0.3 };
        app.siphPose.pose(args); const hp = app.siphPose.headPos();
        args.pos = [target[0] - hp[0], target[1] - hp[1] - 0.1, target[2] - hp[2]];
        return [{ bones: app.siphPose.pose(args), set: 'siphus', tint: [0.8, 0.75, 0.72] }];
      },
      pike: (target, yaw, e, headW) => { const f = M.norm(M.sub(target, headW)), c = M.addScaled(headW, f, 0.32 + 0.4 * 1.7); app.scarePike = M.m4compose(c, M.qmul(M.qyaw(yaw + Math.sin(e * 47) * 0.18), M.qaxis([1, 0, 0], Math.sin(e * 31) * 0.1)), 1.7, app.scarePike || new Float32Array(16)); return []; },
    };
  }
  // ---------- Blood and Siphus, every frame: the headset in charge of this level runs them, everyone draws them
  function monstersFrame(now, dt, live, ar, headW, headQW, players, xtra) {
    const lv = app.level, mo = app.mons[lv], out = [];
    let bq = null, sq = null;
    if (live) {
      const o = {};
      if (mo.blood) { mo.blood.update(dt, players); bq = mo.blood.packet(); o.b = bq; }
      if (mo.siphus) { mo.siphus.update(dt); sq = mo.siphus.packet(); o.s = sq; }
      xtra.mo = o; app.monWasLive = true;
    } else {
      const r = ar && ar.x && ar.x.lv === lv ? ar.x.mo : null;
      if (r && ar.xT !== app.monSeen.xT) { app.monSeen.xT = ar.xT; if (r.b) app.bloodI.push(ar.xT, r.b); if (r.s) app.siphI.push(ar.xT, r.s); }
      bq = r && r.b ? (r.b[0] ? app.bloodI.sample(90) : r.b) : null; sq = r && r.s ? app.siphI.sample() : null;
      // whoever takes over carries on from where it was
      if (r) { if (mo.blood && r.b) mo.blood.adopt(r.b); if (mo.siphus && r.s) mo.siphus.adopt(r.s); }
      app.monWasLive = false;
    }
    // Blood
    if (bq && bq[0] > 0 && app.bloodTpl) {
      const seq = Math.round(bq[5]), pos = [bq[1], bq[2], bq[3]], st = Math.round(bq[0]);
      if (app.monSeen.bseq !== seq) { app.monSeen.bseq = seq; app.bloodScream && app.bloodScream.stop(); app.bloodScream = app.sound.screamAt([pos[0], pos[1] + 1.8, pos[2]]); app.bloodScreamT = now; app.bloodLast = pos.slice(); app.bloodGone = false; }
      if (app.bloodScream) app.bloodScream.move([pos[0], pos[1] + 1.8, pos[2]]);
      if (st === 2 && now - app.bloodScreamT > 3300) { app.bloodScream = app.sound.screamAt([pos[0], pos[1] + 1.8, pos[2]]); app.bloodScreamT = now; }
      // footsteps: a lot of them, fast
      if (app.bloodLast && st === 2) { app.bloodDist = (app.bloodDist || 0) + Math.hypot(pos[0] - app.bloodLast[0], pos[2] - app.bloodLast[2]); if (app.bloodDist > 1.7) { app.bloodDist = 0; app.sound.stepAt(pos, 1.3, 0.95); } }
      app.bloodLast = pos.slice();
      const dh = Math.hypot(pos[0] - headW[0], pos[2] - headW[2]);
      // it got to you: it's gone, and so is your breath for a moment
      if (st === 2 && dh < 1.25 && !app.bloodGone) { app.bloodGone = true; app.bite = { t0: now, a0: 0.75, a: 0.75, ms: 800 }; app.buzz(0, 1, 260); app.buzz(1, 1, 260); app.shake = 0.6; setTimeout(() => { if (!app.dead) app.shake = 0; }, 350); app.badge('blood'); if (app.bloodScream) { app.bloodScream.stop(); app.bloodScream = null; } }
      if (!app.bloodGone) {
        const H = lv === 3 ? 2.6 : 3.1, sc = H / (app.bloodH || 5.9);
        const jit = st === 1 ? 0.05 : 0.025, q = M.qmul(M.qyaw(bq[4] + (Math.random() - 0.5) * jit * 2), M.qaxis([1, 0, 0], st === 2 ? 0.2 : (Math.random() - 0.5) * 0.08));
        const bones = M.m4compose([pos[0] + (Math.random() - 0.5) * jit, pos[1], pos[2] + (Math.random() - 0.5) * jit], q, sc, app.bloodBones || (app.bloodBones = new Float32Array(16)));
        out.push({ bones, set: 'blood', tint: [0.9, 0.82, 0.8] });
        threat(dh);
      }
    } else if (app.bloodScream && (!bq || !bq[0])) { app.bloodScream.stop(); app.bloodScream = null; }
    // Siphus
    if (sq && app.siphPose) {
      const sc = app.siphScale, args = { pos: [sq[0], sq[1], sq[2]], yaw: sq[3], phase: sq[4], run: sq[5], sweep: sq[6], speed: sq[7], t: (app.siphT = (app.siphT || 0) + dt), scale: sc };
      const bones = app.siphPose.pose(args);
      out.push({ bones: new Float32Array(bones), set: 'siphus', tint: null });
      const step = Math.floor(sq[4] * 2);
      if (app.siphStep !== undefined && step !== app.siphStep && sq[7] > 0.3) { const ft = app.siphPose.feet(sc); app.sound.stepAt(ft[step % 2 ? 1 : 0] || args.pos, sq[5] > 0.5 ? 1.4 : 0.9, 0.78); app.sound.stepAt(ft[step % 2 ? 2 : 3] || args.pos, sq[5] > 0.5 ? 1.2 : 0.7, 0.72); }
      app.siphStep = step;
      const d = M.dist(args.pos, headW);
      threat(d + 2);
      // it can't find you; you can only walk into it
      if (!app.dead && !app.trans && d < 6 && [headW, app.loco.handW[0], app.loco.handW[1]].some((p) => app.siphPose.touches(p, sc))) { die(now, 'siphus'); app.badge('siphus'); }
    }
    return out;
  }
  // decode the voicelines once sound is allowed to start
  function decodeLines() {
    const c = app.sound.ctx; if (!c || app.decoded) return;
    app.decoded = true;
    app.lines.forEach((l, i) => {
      const b = app.lineBytes[i]; if (!b) return;
      c.decodeAudioData(b.slice(0)).then((buf) => { app.lineBuf[l.id] = buf; l.dur = buf.duration; }).catch(() => {});
    });
    Object.keys(V.SFX).forEach((name, i) => {
      const b = app.sfxBytes && app.sfxBytes[i]; if (!b) return;
      c.decodeAudioData(b.slice(0)).then((buf) => app.sound.loaded(name, buf)).catch(() => {});
    });
  }
  const solidTex = (col) => { const c = V.canvas(4, 4), x = c.getContext('2d'); x.fillStyle = col; x.fillRect(0, 0, 4, 4); return app.gfx.texture(c, { mips: false, clamp: true }); };

  // ---------- getting into the headset
  // Browsers only open VR from a press, so: try straight away (works when the page was opened
  // from inside VR), let the browser offer its own VR prompt where it can, and otherwise any
  // press anywhere on the black screen goes in. No buttons, no menu.
  let granted = false, pressArmed = false;
  if (navigator.xr && navigator.xr.addEventListener) navigator.xr.addEventListener('sessiongranted', () => { granted = true; if (app.ready && !app.vr) enterVR(); });
  async function goIn() {
    if (app.vr) return;
    if (await enterVR(true)) return;
    if (navigator.xr.offerSession && !app.offered) {
      app.offered = true;
      navigator.xr.offerSession('immersive-vr', sessionOpts()).then((s) => startSession(s)).catch(() => {});
    }
    armPress();
  }
  function armPress() {
    if (pressArmed) return;
    pressArmed = true;
    const go = () => { if (!app.vr && app.ready) enterVR(false); };
    addEventListener('pointerdown', go);
    addEventListener('keydown', go);
    $('tree').style.cursor = 'pointer';
  }
  const sessionOpts = () => ({ requiredFeatures: ['local-floor'], optionalFeatures: ['bounded-floor'] });
  async function enterVR(quiet) {
    if (app.vr || app.starting) return !!app.vr;
    app.starting = true;
    if (!quiet) app.sound.start();
    let session = null;
    try { session = await navigator.xr.requestSession('immersive-vr', sessionOpts()); }
    catch (e) {
      try { session = await navigator.xr.requestSession('immersive-vr', { optionalFeatures: ['local-floor', 'bounded-floor'] }); } catch (e2) { session = null; }
    }
    app.starting = false;
    if (!session) return false;
    await startSession(session);
    return true;
  }
  async function startSession(session) {
    if (app.vr) { session.end(); return; }
    const gl = app.gfx.gl;
    try { await gl.makeXRCompatible(); } catch (e) {}
    let layer;
    try { layer = new XRWebGLLayer(session, gl, { antialias: false, depth: true, framebufferScaleFactor: S.vrRes }); }
    catch (e) { layer = new XRWebGLLayer(session, gl); }
    session.updateRenderState({ baseLayer: layer, depthNear: 0.03, depthFar: 900 });
    try { if ('fixedFoveation' in layer) layer.fixedFoveation = 1; } catch (e) {}
    let ref, floorShift = 0;
    try { ref = await session.requestReferenceSpace('local-floor'); }
    catch (e) { ref = await session.requestReferenceSpace('local'); floorShift = null; } // floor unknown: guessed from your first head height
    app.vr = { session, ref, floorShift, last: 0, prevButtons: [[], []], snapArmed: true };
    // sound needs a press to start; a trigger pull in VR counts
    app.sound.start();
    app.sound.setAmbience(app.level === 2 ? 3 : 2);
    session.addEventListener('select', () => { app.sound.start(); decodeLines(); if (app.sound.ctx) app.ears.attach(app.sound.ctx); });
    decodeLines();
    if (app.sound.ctx) { app.ears.attach(app.sound.ctx); app.sound.mimicSetup(); }
    app.cal = { start: null, samples: [] };
    app.loco.frozen = true;
    app.hud.say('Stand up straight and look ahead... measuring your height', 2400);
    session.addEventListener('end', () => { app.vr = null; app.loco.initialised = false; armPress(); });
    session.requestAnimationFrame(xrFrame);
  }

  // ---------- settings actions (used by the VR panel)
  Object.assign(app, {
    setHeight(v) { S.height = M.clamp(Math.round(v * 100) / 100, -0.3, 0.45); app.loco.heightOffset = S.height; save(); if (app.vr) app.loco.spawnHere = true; },
    cycleTurn(d) { const o = ['snap', 'smooth', 'off']; S.turn = o[(o.indexOf(S.turn) + d + 3) % 3]; save(); },
    setHandTilt(v) { S.handTilt = M.clamp(v, -40, 40); app.localRig.setHandTilt(S.handTilt); save(); },
    setArm(v) { S.arm = M.clamp(Math.round(v * 100) / 100, 0.8, 1.3); app.loco.armScale = S.arm; save(); },
    setVol(v) { S.vol = M.clamp(Math.round(v * 10) / 10, 0, 1); app.sound.setVolume(S.vol); save(); },
    // from the computer
    joinRoom(code) {
      S.room = V.cleanRoom(code); save();
      try { history.replaceState(null, '', '#' + S.room); } catch (e) {}
      if (app.net) app.net.stop();
      app.remoteRigs.clear(); app.evSeen = {};
      startNet();
      app.hud.say('Joining room ' + S.room.toUpperCase(), 2500);
    },
    setName(n) { S.name = String(n).toUpperCase().slice(0, 12); save(); app.net.setProfile(S.name, colorHex(S.color)); app.panel.dirty = true; },
    setColor(rgb) { S.color = rgb.map((v) => M.clamp(v | 0, 0, 9)); save(); app.net.setProfile(S.name, colorHex(S.color)); },
    setMic(on) { S.mic = !!on; save(); app.net.setMic(S.mic); app.panel.dirty = true; if (app.computer) app.computer.drawKeys(); },
    respawn() { if (app.vr) app.loco.spawn(app.world.spawn[0], app.world.spawn[2], app.world.spawnYaw || 0, app.headL); },
    recalibrate() { if (app.vr) { app.cal = { start: null, samples: [] }; app.loco.frozen = true; app.hud.say('Stand up straight and look ahead... measuring your height', 2400); } },
  });

  // ---------- networking
  function startNet() {
    app.net = new V.Net({
      room: S.room, name: S.name, color: colorHex(S.color),
      micStream: () => app.ears && app.ears.stream, micOn: S.mic !== false,
      onTrack: (id, st) => app.sound.voiceAdd(id, st), onUntrack: (id) => app.sound.voiceDrop(id),
      onStatus: () => { app.panel.dirty = true; },
      onLeave: (id) => app.remoteRigs.delete(id),
    });
    app.net.start();
  }

  // pose array that goes over the network
  const poseBuf = new Array(29).fill(0);
  function packPose(head, headQ, hands, fingers, scale, vr) {
    const p = poseBuf;
    p[0] = head[0]; p[1] = head[1]; p[2] = head[2]; p[3] = headQ[0]; p[4] = headQ[1]; p[5] = headQ[2]; p[6] = headQ[3];
    for (let i = 0; i < 2; i++) {
      const b = 7 + i * 7; p[b] = hands[i].pos[0]; p[b + 1] = hands[i].pos[1]; p[b + 2] = hands[i].pos[2];
      p[b + 3] = hands[i].q[0]; p[b + 4] = hands[i].q[1]; p[b + 5] = hands[i].q[2]; p[b + 6] = hands[i].q[3];
    }
    p[21] = fingers[0][0]; p[22] = fingers[0][1]; p[23] = fingers[0][2]; p[24] = fingers[1][0]; p[25] = fingers[1][1]; p[26] = fingers[1][2];
    p[27] = scale; p[28] = vr ? 1 : 0;
    return p;
  }

  // remote players to draw this frame (everyone wears the rig's own colours)
  function remotePlayers(dt, camPos, camRight) {
    const list = [], tags = [], infos = [], all = [];
    app.net.tick();
    const tnow = performance.now();
    for (const [id, r] of app.net.remotes) {
      const p = r.sample();
      if (!p) continue;
      if (tnow - r.last < 3000 && p[28] === 1) all.push({ id, r });
      const here = ((r.x && r.x.lv) || 1) === app.level;
      app.sound.voicePos(id, [p[0], p[1], p[2]], here); // their voice comes from their head (silent on the other level)
      if (!here) continue; // somewhere else (the other level)
      let e = app.remoteRigs.get(id);
      if (!e) { e = { rig: new V.RigPose(app.tpl), tag: null, tagName: '' }; app.remoteRigs.set(id, e); }
      // during the grey event everyone is frozen where they stood (only their heads turn to you)
      const ph = grayPhase(tnow), live = poseArgs(p);
      if (ph === 2) { if (!e.frozen) e.frozen = live; } else e.frozen = null;
      const use = e.frozen || live, lq = ph === 2 ? lookAt(use.head, camPos) : null;
      e.rig.pose(Object.assign({}, use, { lookQ: lq, dt: e.frozen ? 1e-6 : dt }));
      list.push({ rig: e.rig, tint: tintOf(r.color), faceBlack: faceBlackAmt(tnow), headFwd: M.qrot(lq || use.headQ, [0, 0, -1]) });
      // what the mimic knows about this player
      const head = [p[0], p[1], p[2]], hands = [[p[7], p[8], p[9]], [p[14], p[15], p[16]]];
      let speed = 0, handSpeed = 0;
      if (e.prev && dt > 0) { speed = Math.hypot(head[0] - e.prev.head[0], head[2] - e.prev.head[2]) / dt; handSpeed = Math.max(M.dist(hands[0], e.prev.hands[0]), M.dist(hands[1], e.prev.hands[1])) / dt; }
      e.prev = { head, hands };
      const xs = r.x || {}, evs = [];
      for (const ev of Array.isArray(xs.e) ? xs.e : []) {
        if (!ev || typeof ev.s !== 'number' || ev.s <= (app.evSeen[id] || 0)) continue;
        app.evSeen[id] = ev.s;
        evs.push({ seq: ev.s, intents: Array.isArray(ev.i) ? ev.i.filter((k) => typeof k === 'string').slice(0, 12) : ['speech'], sev: M.clamp(ev.v | 0, 0, 2), dur: +ev.d || 0.5, peak: +ev.p || 0.05 });
      }
      if (tnow - r.last < 3000 && p[28] === 1) infos.push({ id, name: r.name, color: r.color, local: false, head, headQ: M.qnorm([p[3], p[4], p[5], p[6]]), hands, speed: Math.min(speed, 20), handSpeed: Math.min(handSpeed, 30), talking: xs.v === 1, events: evs });
      if (!e.tag || r.tagDirty || e.tagName !== r.name) {
        const c = V.nameTag(r.name, '#f2efe4');
        if (e.tag) app.gfx.updateTexture(e.tag, c); else e.tag = app.gfx.texture(c, { mips: false, clamp: true });
        e.tagName = r.name; r.tagDirty = false;
      }
      const d = M.dist(camPos, [p[0], p[1], p[2]]);
      if (d < 40) tags.push({ tex: e.tag, pos: [use.head[0], use.head[1] + 0.32, use.head[2]], right: camRight, up: [0, 1, 0], w: 0.56, h: 0.14, alpha: M.clamp((40 - d) / 10, 0, 1) });
    }
    return { list, tags, infos, all };
  }
  // network pose array -> what RigPose wants
  function poseArgs(p) {
    return { head: [p[0], p[1], p[2]], headQ: M.qnorm([p[3], p[4], p[5], p[6]]), hands: [{ pos: [p[7], p[8], p[9]], q: M.qnorm([p[10], p[11], p[12], p[13]]) }, { pos: [p[14], p[15], p[16]], q: M.qnorm([p[17], p[18], p[19], p[20]]) }], fingers: [[p[21], p[22], p[23]], [p[24], p[25], p[26]]], scale: M.clamp(p[27], 0.15, 0.8) };
  }
  // player colour (#rrggbb) -> rig tint; the old default colours mean "the rig's own colours"
  function tintOf(c) {
    if (typeof c !== 'string' || !/^#[0-9a-f]{6}$/i.test(c) || /^#(ffffff|e8e2d0|d8d0c0)$/i.test(c)) return null;
    return [parseInt(c.slice(1, 3), 16) / 255, parseInt(c.slice(3, 5), 16) / 255, parseInt(c.slice(5, 7), 16) / 255];
  }
  const colorHex = (rgb) => '#' + rgb.map((v) => Math.round((M.clamp(v, 0, 9) / 9) * 255).toString(16).padStart(2, '0')).join('');
  app.colorHex = colorHex;
  // grey event: 1 = faces going black (10 s before), 2 = the event (15 s)
  function grayPhase(now) { const g = app.ev && app.ev.gray; if (!g) return 0; return now - g.t0 < 10000 ? 1 : 2; }
  function faceBlackAmt(now) { const g = app.ev && app.ev.gray; return g ? Math.min(1, (now - g.t0) / 600) : 0; }
  // a head at `from` turned to look straight at `to`
  function lookAt(from, to) {
    const dx = to[0] - from[0], dy = to[1] - from[1], dz = to[2] - from[2];
    return M.qmul(M.qyaw(Math.atan2(-dx, -dz)), M.qaxis([1, 0, 0], Math.atan2(dy, Math.hypot(dx, dz))));
  }

  const view = new Float32Array(16), vpm = new Float32Array(16);
  const xrProj = new Float32Array(16), rigM = new Float32Array(16), tmpM = new Float32Array(16);
  app.headL = [0, 1.6, 0];
  function xrFrame(t, frame) {
    const vr = app.vr; if (!vr) return;
    const session = frame.session;
    session.requestAnimationFrame(xrFrame);
    const dt = vr.last ? Math.min(0.05, (t - vr.last) / 1000) : 1 / 72; vr.last = t;
    const G = app.gfx, gl = G.gl, L = app.loco;
    G.time = t / 1000;
    const pose = frame.getViewerPose(vr.ref);
    if (!pose) return;
    const hp = pose.transform.position, ho = pose.transform.orientation;
    if (vr.floorShift === null) vr.floorShift = 1.55 - hp.y; // 'local' space: assume you started standing
    const fs = vr.floorShift;
    const headL = (app.headL = [hp.x, hp.y + fs, hp.z]);
    const headQL = [ho.x, ho.y, ho.z, ho.w];

    // controllers
    const hands = [{ pos: [0, 0, 0], q: [0, 0, 0, 1], ok: false }, { pos: [0, 0, 0], q: [0, 0, 0, 1], ok: false }];
    const rays = [null, null], pads = [null, null];
    for (const src of session.inputSources) {
      const i = src.handedness === 'left' ? 0 : src.handedness === 'right' ? 1 : -1;
      if (i < 0) continue;
      if (src.gripSpace) {
        const gp = frame.getPose(src.gripSpace, vr.ref);
        if (gp) { const p = gp.transform.position, o = gp.transform.orientation; hands[i] = { pos: [p.x, p.y + fs, p.z], q: [o.x, o.y, o.z, o.w], ok: true }; }
      }
      if (src.targetRaySpace) {
        const rp = frame.getPose(src.targetRaySpace, vr.ref);
        if (rp) { const p = rp.transform.position, o = rp.transform.orientation; rays[i] = { pos: [p.x, p.y + fs, p.z], q: [o.x, o.y, o.z, o.w] }; }
      }
      pads[i] = src.gamepad || null;
      vr.src = vr.src || []; vr.src[i] = src;
    }
    // keep last known hand pose if tracking drops for a moment
    vr.lastHands = vr.lastHands || [null, null];
    for (let i = 0; i < 2; i++) { if (hands[i].ok) vr.lastHands[i] = hands[i]; else if (vr.lastHands[i]) hands[i] = Object.assign({}, vr.lastHands[i], { ok: false }); else hands[i].pos = [headL[0] + (i ? 0.2 : -0.2), headL[1] - 0.6, headL[2] - 0.2]; }

    // buttons: fingers, menu toggle, turning, clicking the panel
    const btn = (i, b) => { const g = pads[i]; return g && g.buttons[b] ? g.buttons[b] : { pressed: false, touched: false, value: 0 }; };
    const edge = (i, b) => { const now = btn(i, b).pressed, was = !!vr.prevButtons[i][b]; vr.prevButtons[i][b] = now; return now && !was; };
    const fingers = [0, 1].map((i) => {
      const trig = btn(i, 0), grip = btn(i, 1);
      const thumb = btn(i, 3).touched || btn(i, 4).touched || btn(i, 5).touched || btn(i, 4).pressed || btn(i, 5).pressed || btn(i, 3).pressed;
      return [Math.max(trig.value, trig.touched ? 0.25 : 0), grip.value, thumb ? 1 : 0];
    });
    app.grip = [fingers[0][1], fingers[1][1]];
    vr.fing = vr.fing || [[0, 0, 0], [0, 0, 0]];
    for (let i = 0; i < 2; i++) for (let k = 0; k < 3; k++) vr.fing[i][k] += (fingers[i][k] - vr.fing[i][k]) * Math.min(1, dt * 18);
    if (edge(0, 3)) { app.panel.toggle(headL, headQL); app.panel.dirty = true; }
    const rightClick = edge(1, 0);
    edge(0, 0);
    // turning on the right stick (skipped while the menu is open)
    const ax = pads[1] && pads[1].axes ? (pads[1].axes.length >= 4 ? pads[1].axes[2] : pads[1].axes[0]) : 0;
    if (!app.panel.open && L.initialised) {
      if (S.turn === 'snap') {
        if (Math.abs(ax) > 0.75 && vr.snapArmed) { L.turn(ax > 0 ? -Math.PI / 4 : Math.PI / 4, headL); vr.snapArmed = false; }
        if (Math.abs(ax) < 0.35) vr.snapArmed = true;
      } else if (S.turn === 'smooth' && Math.abs(ax) > 0.2) L.turn(-ax * 2.4 * dt, headL, true);
    }

    // height measurement (first seconds in VR, or from the menu)
    if (!L.initialised) L.spawn(app.world.spawn[0], app.world.spawn[2], app.world.spawnYaw || 0, headL);
    if (app.cal) {
      if (app.cal.start === null) app.cal.start = t;
      app.cal.samples.push(headL[1]);
      if (t - app.cal.start > 1800 && app.cal.samples.length > 20) {
        const sm = app.cal.samples.slice().sort((a, b) => a - b), med = sm[(sm.length * 0.6) | 0];
        const eyeH = M.clamp(med, 0.9, 2.1);
        S.eyeH = eyeH; save(); L.eyeH = eyeH;
        const hw = L.toWorld(headL);
        L.spawn(hw[0], hw[2], L.rigYaw, headL);
        L.frozen = false; app.cal = null;
        app.hud.say(`Height measured (${Math.round(eyeH * 100)} cm eyes). Click the left stick for settings.`, 4500);
      }
    }
    if (L.spawnHere) { const hw = L.toWorld(headL); L.spawn(hw[0], hw[2], L.rigYaw, headL); L.spawnHere = false; }

    L.update(dt, headL, hands);
    if (app.level === 1) app.computer.update(performance.now(), L.taps);
    for (const tp of L.taps) if (tp.speed > 0.1 && tp.speed < 15 && tp.kind !== 'keys') { app.sound.tap(tp.kind, tp.speed, tp.hand ? 1 : -1, tp.level || app.level); app.buzz(tp.hand, Math.min(1, 0.15 + tp.speed / 4), 22); }

    // pose the local rig at the followers (hands rest on surfaces instead of sinking in)
    const headW = L.headW, headQW = L.toWorldQ(headQL);
    const handW = [0, 1].map((i) => ({ pos: L.handW[i], q: L.toWorldQ(hands[i].q) }));
    const scale = L.virtualEye / app.localRig.eyeHeight;
    app.localRig.pose({ head: headW, headQ: headQW, hands: handW, fingers: vr.fing, scale, dt, hideHead: true });

    // ---------- the mimic (and dying to it)
    const now = performance.now();
    app.ears.tick(now);
    const mine = app.ears.take(now);
    app.myEvents = (app.myEvents || []).concat(mine.map((e) => ({ s: e.seq, i: e.intents, v: e.sev, d: Math.round(e.dur * 100) / 100, p: Math.round(e.peak * 1000) / 1000 }))).slice(-3);
    const xtra = { v: app.ears.talking ? 1 : 0, e: app.myEvents, lv: app.level, ev: [app.ev.bSeq, app.ev.gSeq, app.ev.cSeq] };
    if (app.level === 2) xtra.dm = app.drei.mask;
    if (app.level === 3) { if (!app.trans) app.pool.update(now, dt, L.headW, L.handW, app.grip || [0, 0], app.net.remotes); Object.assign(xtra, app.pool.xtra()); }
    const myId = app.net.myId();
    const meInfo = { id: myId, name: S.name, color: colorHex(S.color), local: true, head: L.headW, headQ: headQW, hands: [L.handW[0], L.handW[1]], speed: Math.hypot(L.vel[0], L.vel[2]), handSpeed: Math.max(M.len(L.handVel[0]), M.len(L.handVel[1])), talking: app.ears.talking, events: app.dead ? [] : mine };
    const right0 = M.qrot(headQW, [1, 0, 0]);
    const rp = remotePlayers(dt, headW, right0);
    app.lastRemoteCount = rp.list.length;
    const everyone = (app.dead ? [] : [meInfo]).concat(rp.infos);
    const ids = [myId].concat(rp.infos.map((p) => p.id)).sort();
    const authority = ids[0];
    let pk = null, live = false;
    if (authority === myId) {
      if (app.lastAuth !== myId && app.lastPk && app.lastPk.s !== 'd') app.brain.timer = Math.min(app.brain.timer, 30); // took over mid-hunt
      app.brain.voice = Math.min(1, app.sound.mimicLevel() * 6);
      app.simT = (app.simT || 0) + dt * 1000; // the brain runs on game time
      app.brain.update(dt, app.simT, everyone);
      pk = app.brain.packet(); live = true; pk.lv = app.level;
      if (pk.v) pk.v = packPose(pk.v.head, pk.v.headQ, pk.v.hands, pk.v.fingers, app.brain.puppet.loco.virtualEye / app.mimicRig.eyeHeight, true).slice();
      xtra.m = pk;
    } else {
      const ar = app.net.remotes.get(authority);
      pk = ar && ar.x && ar.x.m && (ar.x.m.lv || 1) === app.level ? ar.x.m : null;
      if (pk && ar.xT !== app.seen.xT) { app.seen.xT = ar.xT; if (pk.v) app.mimV.push(ar.xT, pk.v); if (pk.q) app.mimQ.push(ar.xT, pk.q); }
    }
    app.lastAuth = authority; app.lastPk = pk;
    const monDraw = monstersFrame(now, dt, authority === myId, app.net.remotes.get(authority), headW, headQW, everyone, xtra);
    app.net.sendPose(packPose(headW, headQW, handW, vr.fing, scale, true), xtra);
    const mimicDraw = [], mimicTags = [];
    let mimHead = null;
    if (pk && pk.f === 'v') {
      let v = live ? pk.v : app.mimV.sample();
      if (v) {
        const ph = grayPhase(now), liveM = poseArgs(v);
        if (ph === 2) { if (!app.mimFrozen) app.mimFrozen = liveM; } else app.mimFrozen = null;
        const useM = app.mimFrozen || liveM, lqM = ph === 2 ? lookAt(useM.head, headW) : null;
        app.mimicRig.pose(Object.assign({}, useM, { lookQ: lqM, dt: app.mimFrozen ? 1e-6 : dt }));
        v = [useM.head[0], useM.head[1], useM.head[2]].concat(v.slice(3));
        mimicDraw.push({ rig: app.mimicRig, tint: tintOf(pk.c), faceBlack: faceBlackAmt(now), headFwd: M.qrot(lqM || useM.headQ, [0, 0, -1]) });
        mimHead = [v[0], v[1], v[2]];
        if (pk.n) {
          if (!app.mimTag || app.mimTagName !== pk.n) { const c = V.nameTag(pk.n, '#f2efe4'); if (app.mimTag) app.gfx.updateTexture(app.mimTag, c); else app.mimTag = app.gfx.texture(c, { mips: false, clamp: true }); app.mimTagName = pk.n; }
          const d = M.dist(headW, mimHead);
          if (d < 40) mimicTags.push({ tex: app.mimTag, pos: [v[0], v[1] + 0.32, v[2]], right: right0, up: [0, 1, 0], w: 0.56, h: 0.14, alpha: M.clamp((40 - d) / 10, 0, 1) });
          app.ears.names = [pk.n].concat(rp.infos.map((q) => q.name)); // its name first, then everyone else's
        }
      }
    } else if (pk && pk.f === 'm' && app.monPose) {
      const q = live ? pk.q : app.mimQ.sample();
      if (q) {
        app.monT = (app.monT || 0) + dt;
        const bones = app.monPose.pose({ pos: [q[0], q[1], q[2]], yaw: q[3], phase: q[4], run: q[5], climb: q[6], lunge: q[7], look: app.ev.gray ? headW : [q[8], q[9], q[10]], twitch: q[11] ? 1 : Math.min(1, 0.35 + 0.5 * q[5] + (Math.sin(app.monT * 13.7) > 0.86 ? 0.6 : 0)), t: app.monT, scale: app.monScales ? app.monScales[app.level] : app.monScale });
        mimicDraw.push({ bones, set: 'monster', tint: null });
        mimHead = app.monPose.headPos();
        threat(M.dist(mimHead, headW));
        // footsteps
        const step = Math.floor(q[4] * 2);
        if (app.lastStep !== undefined && step !== app.lastStep && q[5] > 0.2) app.sound.step(Math.min(1, q[5]));
        app.lastStep = step;
      }
    }
    if (mimHead) app.sound.mimicPos(mimHead);
    if (pk) {
      // lines, the screech and kills arrive as numbered events (so a dropped packet never repeats one).
      // The first packet from a new authority (or level) is only noted, never acted on.
      const ak = authority + ':' + app.level;
      if (app.seen.ak !== ak) { app.seen.ak = ak; app.seen.line = pk.l ? ak + ':' + pk.l[1] : ''; app.seen.screech = ak + ':' + (pk.sc || 0); app.seen.kill = pk.k ? ak + ':' + pk.k[1] : ''; app.seen.cut = pk.lc ? ak + ':' + pk.lc : ''; }
      // it got talked over and stopped mid-line
      if (pk.lc) { const ck = ak + ':' + pk.lc; if (ck !== app.seen.cut) { app.seen.cut = ck; if (ck === app.seen.line) app.sound.stopLine(); } }
      if (pk.l) { const key = ak + ':' + pk.l[1]; if (key !== app.seen.line) { app.seen.line = key; const mon = pk.s === 'c' || pk.f === 'm'; app.sound.playLine(app.lineBuf[pk.l[0]], mon); const l = app.lines.find((x) => x.id === pk.l[0]); if (mimHead && M.dist(mimHead, headW) < (mon ? 30 : 10)) app.ears.muteUntil = now + ((l && l.dur) || 1.5) * (mon ? 1.36 : 1) * 1000 + 300; } }
      const sk = ak + ':' + (pk.sc || 0);
      if (pk.sc && sk !== app.seen.screech) { app.seen.screech = sk; app.sound.untransform(mimHead); app.flickerT = now; }
      if (pk.k) { const kk = ak + ':' + pk.k[1]; if (kk !== app.seen.kill) { app.seen.kill = kk; if (pk.k[0] === myId) die(now, 'mimic'); } }
    }
    if (app.dead) deathFrame(now);
    // badges for what you did with it
    if (rp.all.length) app.badge('friends');
    if (pk && pk.f === 'v' && mimHead && !app.dead) {
      const dm = M.dist(mimHead, headW);
      if (mine.length && dm < 8) app.badge('talk');
      const moved = Math.hypot(L.vel[0], L.vel[2]) * dt;
      app.walkWith = dm < 4.5 && moved > 0.01 ? (app.walkWith || 0) + moved : app.walkWith || 0;
      if (app.walkWith > 60) app.badge('walk');
    }
    if (pk && pk.f === 'm' && mimHead && M.dist(mimHead, headW) < 35) app.sawMonster = true;
    if (pk && pk.s === 'd' && app.sawMonster) { app.sawMonster = false; if (!app.dead) app.badge('survive'); }
    // the doors, the dreidels, and the screen going black (or grey) for everyone
    levelFrame(now, dt, headW);
    eventFrame(now, dt, myId, rp.all);
    const copyOut = copyFrame(now, dt, headW, headQW, handW, vr.fing, scale, right0);
    if (app.ears.status !== app.lastEarStatus) { app.lastEarStatus = app.ears.status; app.panel.dirty = true; }
    app.sound.listener(headW, headQW);

    // settings panel pointer
    const boxes = [], quads = [];
    if (app.panel.open) {
      const r = rays[1];
      if (r) {
        const o = L.toWorld(r.pos), d = M.qrot(L.toWorldQ(r.q), [0, 0, -1]);
        const hit = app.panel.pointer(L, o, d, rightClick);
        const len = hit ? hit.t : 1.2;
        boxes.push({ model: M.m4compose(o, L.toWorldQ(r.q), [0.004, 0.004, len], new Float32Array(16)), color: [0.9, 0.12, 0.08] });
        if (hit) quadsDot(quads, hit.hit, headW);
      }
      quads.unshift(app.panel.quad(L));
    }
    const hq = app.hud.quad(headW, headQW, dt);
    if (hq) quads.push(hq);
    // the texts by the doors
    for (const tq of levelTexts(headW)) quads.push(tq);
    overlays(quads, now, headW, headQW, right0);
    G.gray = grayPhase(now) === 2 ? 1 : 0;

    // render both eyes
    const layer = session.renderState.baseLayer;
    gl.bindFramebuffer(gl.FRAMEBUFFER, layer.framebuffer);
    gl.clearColor(G.fog[0], G.fog[1], G.fog[2], 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    // a violent shake when something gets you
    const sh = app.shake || 0, jit = sh > 0.01 ? [(Math.random() - 0.5) * 0.05 * sh, (Math.random() - 0.5) * 0.05 * sh, (Math.random() - 0.5) * 0.05 * sh] : [0, 0, 0];
    M.m4compose([L.rigPos[0] + jit[0], L.rigPos[1] + fs + jit[1], L.rigPos[2] + jit[2]], M.qmul(M.qyaw(L.rigYaw + jit[0] * 0.8), M.qaxis([1, 0, 0], jit[1] * 0.8)), 1, rigM);
    const players = [{ rig: app.localRig, tint: tintOf(colorHex(S.color)) }].concat(rp.list, mimicDraw, monDraw, copyOut.draw, app.dead && app.dead.scare ? scareModels(now, headW, headQW) : []);
    const scareFish = app.dead && app.dead.scare && app.dead.kind === 'pike' && app.scarePike ? { model: app.scarePike, mesh: 'pike', tex: 'white', tint: [1, 1, 1], unlit: 0.8 } : null;
    for (const v of pose.views) {
      const vp = layer.getViewport(v);
      gl.viewport(vp.x, vp.y, vp.width, vp.height);
      M.m4mul(rigM, v.transform.matrix, tmpM);
      M.m4invert(tmpM, view);
      xrProj.set(v.projectionMatrix);
      M.m4mul(xrProj, view, vpm);
      app.scene.draw(vpm, headW, players, { tags: rp.tags.concat(mimicTags, copyOut.tags), boxes, quads, dreidels: app.level === 2 ? app.dreiDraw : null, props: app.level === 3 ? app.pool.props(now, headW, scareFish) : null, panels: app.level === 1 ? app.computer.panels().concat([app.badges.panel()]) : null });
    }
  }

  // ---------- caught: the thing that got you in your face, a red/black strobe, the world shaking,
  // then black with ТЫ УМЕР twitching on it and your heart pounding in your hands, then back at the start
  function die(now, kind) {
    if (app.dead) return;
    app.dead = { t0: now, kind: kind || 'mimic' };
    app.deaths = (app.deaths || 0) + 1;
    app.loco.frozen = true;
    app.sound.play('death', 1);
    app.ears.muteUntil = now + 5500;
    app.buzz(0, 1, 700); app.buzz(1, 1, 700);
    if (app.badge) { app.badge('died'); S.deathsTotal = (S.deathsTotal || 0) + 1; save(); if (S.deathsTotal >= 10) app.badge('died10'); }
  }
  function deathFrame(now) {
    const D = app.dead, e = (now - D.t0) / 1000;
    D.scare = e < 0.8;
    if (e < 0.8) { app.fade = 0; app.shake = 1 - e * 0.6; }
    else if (e < 1.4) { const s = Math.floor((e - 0.8) / 0.07) % 2; app.fadeRed = !s; app.fade = s ? 1 : 0.92; app.shake = 0.45; }
    else if (e < 4.0) {
      app.fadeRed = false; app.fade = 1; app.shake = 0; D.text = true;
      const beat = Math.floor(e / 0.85); if (beat !== D.beat) { D.beat = beat; app.buzz(0, 0.8, 70); app.buzz(1, 0.8, 70); setTimeout(() => { app.buzz(0, 0.5, 60); app.buzz(1, 0.5, 60); }, 180); }
    } else if (e < 4.8) {
      D.text = false;
      if (!D.back) { D.back = true; app.loco.spawn(app.world.spawn[0], app.world.spawn[2], app.world.spawnYaw || 0, app.headL); app.loco.frozen = false; }
      app.fade = 1 - (e - 4.0) / 0.8;
    } else { app.fade = 0; app.shake = 0; app.dead = null; }
  }
  // the killer, right in front of your eyes and lunging at you
  function scareModels(now, headW, headQW) {
    const D = app.dead, e = (now - D.t0) / 1000, f = M.qrot(headQW, [0, 0, -1]), yaw = Math.atan2(-f[0], -f[2]);
    const dist = 0.75 - Math.min(0.4, e * 0.7), target = M.addScaled(headW, f, dist);
    const maker = app.scareMakers && app.scareMakers[D.kind];
    if (maker) return maker(target, yaw, e, headW);
    if (!app.monPose) return [];
    const sc = 1.6 / app.monPose.height, args = { pos: [0, 0, 0], yaw, phase: e * 3, run: 0.2, climb: 0, lunge: 1, look: headW, twitch: 1, t: app.monT || e, scale: sc };
    app.monPose.pose(args); const hp = app.monPose.headPos();
    args.pos = [target[0] - hp[0], target[1] - hp[1] - 0.05, target[2] - hp[2]];
    return [{ bones: app.monPose.pose(args), set: 'monster', tint: [0.75, 0.6, 0.6] }];
  }
  // something that can kill you is near: the edges of your sight go dark red, pulsing faster as it closes in
  function threat(d) { app.threatD = Math.min(app.threatD === undefined ? 1e9 : app.threatD, d); }
  function overlays(quads, now, headW, headQW, right0) {
    if (!app.texRed) { app.texRed = solidTex('#7a0000'); app.texBlack = solidTex('#000000'); }
    const f = M.qrot(headQW, [0, 0, -1]), up = M.qrot(headQW, [0, 1, 0]), at = (k) => M.addScaled(headW, f, k);
    const full = (tex, alpha, k) => quads.push({ tex, pos: at(k || 0.12), right: right0, up, w: 1.2, h: 1.2, alpha: Math.min(1, alpha), noDepth: true });
    // dread
    const td = app.threatD === undefined ? 1e9 : app.threatD; app.threatD = undefined;
    if (td < 16 && !app.dead) {
      if (!app.texVig) { const c = V.canvas(64, 64), x = c.getContext('2d'), g = x.createRadialGradient(32, 32, 10, 32, 32, 34); g.addColorStop(0, 'rgba(60,0,0,0)'); g.addColorStop(0.6, 'rgba(80,0,0,0.35)'); g.addColorStop(1, 'rgba(25,0,0,1)'); x.fillStyle = g; x.fillRect(0, 0, 64, 64); app.texVig = app.gfx.texture(c, { mips: false, clamp: true }); }
      const k = M.clamp((16 - td) / 13, 0, 1), rate = 1.2 + 3 * k, pulse = 0.75 + 0.25 * Math.sin(now / 1000 * rate * Math.PI * 2);
      quads.push({ tex: app.texVig, pos: at(0.13), right: right0, up, w: 1.0, h: 1.0, alpha: k * 0.85 * pulse, noDepth: true });
      const beat = Math.floor((now / 1000) * rate); if (beat !== app.lastDreadBeat) { app.lastDreadBeat = beat; app.buzz(0, 0.25 + 0.5 * k, 40); app.buzz(1, 0.25 + 0.5 * k, 40); }
    }
    if (app.copyFlash && now - app.copyFlash < 450) full(app.texBlack, 1);
    // the world flickers out when the disguise comes off
    if (app.flickerT && now - app.flickerT < 700) { const s = Math.floor((now - app.flickerT) / 90) % 2; if (!s) full(app.texBlack, 0.88); }
    // a bite or Blood going through you: a red flash that always fades out, on every level
    if (app.bite) { const k = 1 - (now - app.bite.t0) / (app.bite.ms || 800); app.bite.a = Math.max(0, (app.bite.a0 || 0.6) * k); if (k <= 0) app.bite = null; }
    const wash = Math.max(app.dead ? app.fade : 0, app.transFade || 0, app.ev.black ? 1 : 0);
    if (wash > 0.001) full(app.dead && app.fadeRed && !app.ev.black ? app.texRed : app.texBlack, wash);
    if (app.bite && !app.dead && !app.ev.black && app.bite.a > 0.001) full(app.texRed, app.bite.a);
    if (app.dead && app.dead.text && !app.ev.black) {
      if (!app.texDeath) app.texDeath = app.gfx.texture(V.lowText('ТЫ УМЕР'), { nearest: true, clamp: true, mips: false });
      const right = right0;
      // far enough away that both eyes see one word, jittering like a bad signal
      const j2 = () => (Math.random() - 0.5) * 0.07, off = (k) => [right[0] * j2() * k + up[0] * j2() * k, right[1] * j2() * k + up[1] * j2() * k, right[2] * j2() * k + up[2] * j2() * k];
      quads.push({ tex: app.texDeath, pos: M.add(at(1.2), off(1)), right, up, w: 1.15 * (1 + 0.04 * Math.sin(now / 37)), h: 0.36, alpha: Math.random() < 0.08 ? 0.3 : 0.95, noDepth: true, red: true });
      if (Math.random() < 0.3) quads.push({ tex: app.texDeath, pos: M.add(at(1.21), off(2.5)), right, up, w: 1.2, h: 0.38, alpha: 0.3, noDepth: true, red: true });
    }
  }
  // ---------- levels: the door in the field, the vents, the dreidels
  function setupLevels() {
    const vents = app.worlds[2], g = app.gfx;
    const tex = (c) => g.texture(c, { nearest: true, clamp: true, mips: false });
    app.texEnter = tex(V.lowText('enter the door'));
    app.texCount = tex(V.lowText('0 dreidels')); app.countShown = 0;
    app.drei = { mask: 0, st: vents.dreidels.map(() => ({ t0: null })) };
    app.dreiTint = vents.dreidels.map((d) => vents.lightAt([d.pos[0], 0.5, d.pos[2]]).map((c) => Math.max(0.32, Math.min(1.1, c * 1.4))));
    app.dreiDraw = vents.dreidels.map(() => ({ model: new Float32Array(16), tint: [1, 1, 1] }));
    app.pool = new V.PoolGame(app);
    app.ev = { blackT: 180 + Math.random() * 20, grayT: 300 + Math.random() * 50, copyT: 250 + Math.random() * 50, bSeq: 0, gSeq: 0, cSeq: 0, black: null, gray: null, copy: null, seenAuth: null };
  }
  const popcount = (m) => { let n = 0; for (let k = 0; k < 8; k++) if (m & (1 << k)) n++; return n; };
  function goLevel(level, out) {
    const w = app.worlds[level];
    app.level = level; app.world = w; app.loco.w = w;
    app.scene.setLevel(level);
    app.sound.setAmbience(level === 2 ? 3 : 2);
    if (level === 2) app.badge('door');
    app.brain = app.brains[level];
    app.mimV = new V.Interp(29, [3, 10, 17]); app.mimQ = new V.Interp(12, [], [3]);
    app.seen.ak = null; app.lastStep = undefined;
    const sp = out || { x: w.spawn[0], z: w.spawn[2], yaw: w.spawnYaw || 0 };
    app.loco.spawn(sp.x, sp.z, sp.yaw, app.headL);
    if (level === 2) {
      // nobody else down here: a fresh set of dreidels
      const others = [...app.net.remotes.values()].some((r) => r.x && r.x.lv === 2 && performance.now() - r.last < 3000);
      if (!others) { app.drei.mask = 0; app.drei.st.forEach((s) => { s.t0 = null; }); }
    }
    if (level === 3) {
      const others = [...app.net.remotes.values()].some((r) => r.x && r.x.lv === 3 && performance.now() - r.last < 3000);
      if (!others) app.pool.reset();
    }
    if (app.ev.copy) endCopy(performance.now());
    if (app.bloodI) { app.bloodI.clear(); app.siphI.clear(); app.siphStep = undefined; app.monSeen.bseq = null; if (app.bloodScream) { app.bloodScream.stop(); app.bloodScream = null; } }
  }
  function startDoor(to, out, now) {
    if (app.trans || app.dead) return;
    app.trans = { t0: now, to, out, switched: false };
    app.loco.frozen = true;
    app.sound.play('door', 1);
    app.ears.muteUntil = Math.max(app.ears.muteUntil || 0, now + 2500);
  }
  function levelFrame(now, dt, headW) {
    const L = app.loco;
    // walking through a door
    if (app.trans) {
      const e = (now - app.trans.t0) / 1000;
      if (e < 0.45) app.transFade = e / 0.45;
      else if (!app.trans.switched) { app.trans.switched = true; app.transFade = 1; goLevel(app.trans.to, app.trans.out); }
      else if (e < 1.35) app.transFade = 1 - (e - 0.55) / 0.8;
      else { app.transFade = 0; app.trans = null; if (!app.dead && !app.cal) L.frozen = false; }
    } else if (!app.dead && !app.cal && L.initialised) {
      const d = app.world.door;
      if (app.level === 1 && d && (V.inDoor(d, headW) || L.handW.some((h) => V.inDoor(d, h, 0.12)))) startDoor(2, null, now);
      if (app.level === 2 && d && popcount(app.drei.mask) >= 8 && (V.inDoor(d, headW, 0.55) || L.handW.some((h) => V.inDoor(d, h, 0.2)))) startDoor(3, null, now);
      if (app.level === 3 && d && app.pool.complete() && (V.inDoor(d, headW, 0.55) || L.handW.some((h) => V.inDoor(d, h, 0.2)))) { app.badge('poolrooms'); startDoor(1, app.worlds[1].door && app.worlds[1].door.out, now); }
    }
    if (app.level !== 2) return;
    // dreidels: spin one by touching it; everyone down here shares the count
    const ds = app.worlds[2].dreidels, D = app.drei;
    for (const [, r] of app.net.remotes) {
      if (!r.x || r.x.lv !== 2 || typeof r.x.dm !== 'number' || performance.now() - r.last > 3000) continue;
      const fresh = r.x.dm & 255 & ~D.mask;
      if (fresh) for (let k = 0; k < 8; k++) if (fresh & (1 << k)) spinDreidel(k, now, true);
    }
    if (!app.dead && !app.trans) for (let k = 0; k < ds.length; k++) {
      if (D.mask & (1 << k)) continue;
      const c = [ds[k].pos[0], 0.3, ds[k].pos[2]];
      if (L.handW.some((h) => M.dist(h, c) < 0.36)) spinDreidel(k, now, false);
    }
    const n = popcount(D.mask);
    if (n !== app.countShown) { app.countShown = n; app.gfx.updateTexture(app.texCount, V.lowText(n + ' dreidels')); if (n >= 8) app.badge('dreidels'); }
    for (let k = 0; k < ds.length; k++) dreidelPose(k, now);
  }
  // the Mimic notices things that happen (only the headset running it tells it)
  function mimicReact(kind) { if (app.brain && app.lastAuth === app.net.myId()) app.brain.react(kind, app.simT || 0); }
  function spinDreidel(k, now, remote) {
    const D = app.drei, d = app.worlds[2].dreidels[k];
    mimicReact('dreidel');
    D.mask |= 1 << k; D.st[k].t0 = now;
    app.sound.playAt('spin', [d.pos[0], 0.35, d.pos[2]], remote ? 0.9 : 1);
    if (!remote) { app.buzz(0, 0.4, 60); app.buzz(1, 0.4, 60); }
  }
  // spinning fast, slowing, wobbling, then it falls over and stays down
  function dreidelPose(k, now) {
    const d = app.worlds[2].dreidels[k], st = app.drei.st[k], spun = app.drei.mask & (1 << k), S = 0.8;
    let spin = d.yaw, tilt = 0, prec = d.yaw;
    if (spun) {
      const e = st.t0 === null ? 99 : (now - st.t0) / 1000;
      if (e < 3.4) { spin = d.yaw + 30 * (1 - Math.exp(-0.55 * e)) / 0.55; tilt = 0.04 + 0.22 * (e / 3.4) * (e / 3.4); prec = d.yaw + e * 5; }
      else if (e < 3.9) { const q = (e - 3.4) / 0.5; spin = d.yaw + 30 * (1 - Math.exp(-0.55 * 3.4)) / 0.55 + q * 1.2; tilt = 0.26 + 0.86 * q * q; prec = d.yaw + 17 + q * 1.5; }
      else { spin = d.yaw + 30 * (1 - Math.exp(-0.55 * 3.4)) / 0.55 + 1.2; tilt = 1.12; prec = d.yaw + 18.5; }
    }
    const lift = Math.max(0, 0.17 * Math.sin(tilt) - 0.22 * Math.cos(tilt)) * S;
    const q = M.qmul(M.qmul(M.qyaw(prec), M.qaxis([1, 0, 0], tilt)), M.qyaw(spin - prec));
    M.m4compose([d.pos[0], lift, d.pos[2]], q, S, app.dreiDraw[k].model);
    app.dreiDraw[k].tint = app.dreiTint[k];
  }
  function levelTexts(headW) {
    if (app.level === 3) return app.pool.texts();
    const out = [], d = app.world.door; if (!d || !d.text) return out;
    const tx = d.text, dist = M.dist(headW, tx.pos);
    const tex = app.level === 1 ? app.texEnter : app.texCount;
    const a = app.level === 1 ? M.clamp((16 - dist) / 5, 0, 1) : 1;
    if (a > 0.01) out.push({ tex, pos: tx.pos, right: tx.right, up: tx.up, w: tx.w, h: tx.h, alpha: a });
    return out;
  }

  // ---------- events: black screen every 180-200 s; with others around, every 300-350 s the world goes grey,
  // every head turns to you for 15 s, then the black screen. One player keeps the clock for everyone.
  function eventFrame(now, dt, myId, all) {
    const E = app.ev, ids = [myId].concat(all.map((a) => a.id)).sort(), auth = ids[0], crowd = ids.length >= 2;
    const busy = E.black || E.gray || E.copy;
    if (!busy) { E.blackT -= dt; E.copyT -= dt; if (crowd) E.grayT -= dt; }
    if (auth === myId) {
      if (crowd && E.grayT <= 0 && !busy) { E.gSeq++; startGray(now); }
      else if (E.blackT <= 0 && !busy) { E.bSeq++; startBlack(now); }
      else if (E.copyT <= 0 && !busy) { E.cSeq++; startCopy(now); }
    } else {
      const a = all.find((x) => x.id === auth), ev = a && a.r.x && Array.isArray(a.r.x.ev) ? a.r.x.ev : null;
      if (ev) {
        if (E.seenAuth !== auth) { E.seenAuth = auth; E.seenB = ev[0]; E.seenG = ev[1]; E.seenC = ev[2]; }
        else {
          if (ev[2] !== undefined && ev[2] !== E.seenC) { E.seenC = ev[2]; startCopy(now); }
          if (ev[1] !== E.seenG) { E.seenG = ev[1]; startGray(now); }
          if (ev[0] !== E.seenB) { E.seenB = ev[0]; startBlack(now); }
        }
      }
    }
    if (E.gray && !E.gray.music && now - E.gray.t0 > 10000) { E.gray.music = true; app.badge('gray'); app.sound.play('looks', 1, 15); app.ears.muteUntil = Math.max(app.ears.muteUntil || 0, now + 15400); }
    if (E.gray && now - E.gray.t0 > 25000) { E.gray = null; startBlack(now); mimicReact('gray'); }
    if (E.black && now - E.black.t0 > 8000) { E.black = null; E.blackT = 180 + Math.random() * 20; mimicReact('blackout'); }
  }
  function startGray(now) {
    const E = app.ev; if (E.gray || E.black) return;
    if (E.copy) endCopy(now);
    E.gray = { t0: now, music: false }; E.grayT = 300 + Math.random() * 50; E.blackT = Math.max(E.blackT, 50);
  }
  function startBlack(now) {
    const E = app.ev; if (E.black) return;
    if (E.copy) endCopy(now);
    E.black = { t0: now }; E.blackT = 180 + Math.random() * 20; app.badge('blackout');
    app.sound.play('blackout', 1, 8, true);
    app.ears.muteUntil = Math.max(app.ears.muteUntil || 0, now + 8400);
  }

  // ---------- the fourth event, "ТЫ": every 250-300 s the world goes silent and you are not alone. Out at
  // the edge of your sight stands you: your body, your colours, your name, a black face, doing what you
  // did a second ago, mirrored. It never moves while you look at it. Look away and it is closer.
  // When it reaches you it looks into your face, and the lights go out for a moment. Only you see yours.
  const copyHist = [];
  function startCopy(now) {
    const E = app.ev; if (E.copy || E.black || E.gray || !app.loco || !app.loco.initialised) return;
    const W = app.world, h = app.loco.headW, f = M.qrot(app.lastHeadQ || [0, 0, 0, 1], [0, 0, -1]), fa = Math.atan2(f[0], f[2]);
    let pos = null;
    for (let k = 0; k < 60 && !pos; k++) {
      let p;
      if (W.spawnSpots) { const s = W.spawnSpots([h]).filter((q) => { const d = Math.hypot(q[0] - h[0], q[2] - h[2]); return d > 7 && d < 18; }); if (!s.length) break; p = s[(Math.random() * s.length) | 0]; }
      else { const a = fa + (Math.random() < 0.5 ? -1 : 1) * (0.75 + Math.random() * 0.35), r = 13 + Math.random() * 6; p = [h[0] + Math.sin(a) * r, 0, h[2] + Math.cos(a) * r]; }
      const g = W.heightAt(p[0], p[2]);
      if (W.penetration([p[0], g + 1.0, p[2]], 0.35) || W.penetration([p[0], g + 1.6, p[2]], 0.3)) continue;
      pos = [p[0], g, p[2]];
    }
    if (!pos) { E.copyT = 15; return; } // nowhere to stand right now: try again soon
    E.copy = { t0: now, pos, hidden: 0, steps: 0, reach: null, seen: false };
    app.sound.duck(0, 1.2);
    mimicReact('gray');
  }
  function endCopy(now) {
    const E = app.ev; if (!E.copy) return;
    E.copy = null; E.copyT = 250 + Math.random() * 50; app.sound.duck(1, 2.5);
  }
  function copyFrame(now, dt, headW, headQW, handW, fing, scale, right0) {
    app.lastHeadQ = headQW;
    // what you did, kept for a couple of seconds, in your own facing
    const yaw = M.yawOf(headQW), inv = M.qconj(M.qyaw(yaw)), g0 = app.world.heightAt(headW[0], headW[2]);
    copyHist.push({ t: now, h: headW[1] - g0, hq: M.qmul(inv, headQW), hands: handW.map((x) => ({ p: M.qrot(inv, M.sub(x.pos, headW)), q: M.qmul(inv, x.q) })), f: fing.map((x) => x.slice()) });
    while (copyHist.length > 2 && now - copyHist[1].t > 2500) copyHist.shift();
    const out = { draw: [], tags: [] }, C = app.ev.copy;
    if (!C) return out;
    const W = app.world, e = (now - C.t0) / 1000;
    const d = Math.hypot(C.pos[0] - headW[0], C.pos[2] - headW[2]);
    const to = M.norm([C.pos[0] - headW[0], C.pos[1] + 1.4 - headW[1], C.pos[2] - headW[2]]), fwd = M.qrot(headQW, [0, 0, -1]);
    const looking = M.dot(to, fwd) > Math.cos(0.95) && !(W.sphereCast && W.sphereCast(headW, [C.pos[0], C.pos[1] + 1.4, C.pos[2]], 0.05).hit);
    if (looking) { C.seen = true; C.hidden = 0; } else C.hidden += dt;
    if (!C.reach) {
      // you looked away: it is closer, and you hear one step
      if (C.hidden > 0.7 && C.seen && C.steps < 7) {
        const want = Math.max(1.4, d * 0.58);
        let p = C.pos.slice();
        for (let k = 0; k < 200 && Math.hypot(p[0] - headW[0], p[2] - headW[2]) > want; k++) {
          const wp = W.route ? W.route([p[0], 1, p[2]], headW) : headW, dx = wp[0] - p[0], dz = wp[2] - p[2], l = Math.hypot(dx, dz) || 1;
          p[0] += (dx / l) * 0.4; p[2] += (dz / l) * 0.4;
        }
        p[1] = W.heightAt(p[0], p[2]);
        C.pos = p; C.hidden = 0; C.steps++; C.seen = false;
        app.sound.stepAt([p[0], p[1] + 0.1, p[2]], 1.2, 0.85);
      }
      if (d < 2.4 && looking) C.reach = now;
      if (e > 40 && !looking) { endCopy(now); return out; }
    } else if (now - C.reach > 1500) {
      app.copyFlash = now; app.buzz(0, 0.9, 120); app.buzz(1, 0.9, 120); app.badge('copy'); endCopy(now); return out;
    }
    // its body: your movements from a second ago, mirrored, facing you
    let s = copyHist[0];
    for (let i = copyHist.length - 1; i >= 0; i--) if (now - copyHist[i].t >= 1000) { s = copyHist[i]; break; }
    const dir = M.norm([headW[0] - C.pos[0], 0, headW[2] - C.pos[2]]), qc = M.qyaw(Math.atan2(-dir[0], -dir[2]));
    const mv = (v) => [-v[0], v[1], v[2]], mq = (q) => [q[0], -q[1], -q[2], q[3]];
    const head = [C.pos[0], C.pos[1] + Math.max(0.9, s.h), C.pos[2]];
    const hands = [0, 1].map((i) => ({ pos: M.add(head, M.qrot(qc, mv(s.hands[1 - i].p))), q: M.qmul(qc, mq(s.hands[1 - i].q)) }));
    const reachLook = C.reach ? lookAt(head, headW) : null;
    app.copyRig = app.copyRig || new V.RigPose(app.tpl);
    app.copyRig.pose({ head, headQ: M.qmul(qc, mq(s.hq)), lookQ: reachLook, hands, fingers: [s.f[1], s.f[0]], scale, dt });
    out.draw.push({ rig: app.copyRig, tint: tintOf(colorHex(S.color)), faceBlack: 1, headFwd: M.qrot(reachLook || M.qmul(qc, mq(s.hq)), [0, 0, -1]) });
    if (!app.copyTag || app.copyTagName !== S.name) { const c = V.nameTag(S.name, '#f2efe4'); if (app.copyTag) app.gfx.updateTexture(app.copyTag, c); else app.copyTag = app.gfx.texture(c, { mips: false, clamp: true }); app.copyTagName = S.name; }
    out.tags.push({ tex: app.copyTag, pos: [head[0], head[1] + 0.32, head[2]], right: right0, up: [0, 1, 0], w: 0.56, h: 0.14, alpha: 1 });
    threat(d + 6);
    return out;
  }

  function quadsDot(quads, p, head) {
    if (!app.dotTex) { const c = V.canvas(32, 32), x = c.getContext('2d'); x.fillStyle = '#ff3b2b'; x.beginPath(); x.arc(16, 16, 12, 0, 7); x.fill(); app.dotTex = app.gfx.texture(c, { mips: false, clamp: true }); }
    const toHead = M.norm(M.sub(head, p)), right = M.norm(M.cross([0, 1, 0], toHead)), up = M.cross(toHead, right);
    quads.push({ tex: app.dotTex, pos: M.addScaled(p, toHead, 0.004), right, up, w: 0.014, h: 0.014, noDepth: true });
  }
  app.buzz = (i, strength, ms) => {
    try {
      const src = app.vr && app.vr.src && app.vr.src[i];
      const ha = src && src.gamepad && src.gamepad.hapticActuators && src.gamepad.hapticActuators[0];
      if (ha && ha.pulse) ha.pulse(strength, ms);
    } catch (e) {}
  };


  if (document.readyState === 'loading') addEventListener('DOMContentLoaded', boot); else boot();
})();
