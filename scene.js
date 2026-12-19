// Vorm - puts the grassland, the players and the little UI quads on the GPU and draws a view.
(function (V) {
  'use strict';
  const M = V.m;

  const WHITE = [1, 1, 1], RED = [0.85, 0.03, 0.02];
  class Scene {
    constructor(gfx, world, rigTpl) {
      this.g = gfx; this.w = world; this.tpl = rigTpl;
      const G = gfx;
      const T = V.makeTextures();
      this.tex = {
        ground: G.texture(T.ground),
        bark: G.texture(T.bark, { nearest: true }),
        leaves: G.texture(T.leaves, { nearest: true }),
        rock: G.texture(T.rock, { nearest: true }),
        wood: G.texture(T.wood, { nearest: true }),
        tuft: G.texture(T.tuft, { nearest: true }),
        clouds: G.texture(T.clouds),
        treeline: G.texture(T.treeline, { clampT: true }),
        sign: G.texture(T.sign, { nearest: true, clamp: true }),
        door: G.texture(T.door, { nearest: true, clamp: true, mips: false }),
        metalDoor: G.texture(T.metalDoor, { nearest: true, clamp: true, mips: false }),
        ptile: G.texture(T.ptile, { nearest: true }), ppool: G.texture(T.ppool, { nearest: true }), pceil: G.texture(T.pceil, { nearest: true }),
        plamp: G.texture(T.plamp, { nearest: true }), water: G.texture(T.water, { nearest: true }), valve: G.texture(T.valve, { nearest: true }),
        metal: G.texture(T.metal, { nearest: true }),
        grate: G.texture(T.grate, { nearest: true }),
        ceil: G.texture(T.ceil, { nearest: true }),
        lamp: G.texture(T.lamp, { nearest: true, mips: false }),
        dreidel: G.texture(T.dreidel, { nearest: true, clamp: true, mips: false }),
      };
      const m = world.meshes;
      this.meshes = {
        ground: G.mesh(m.ground), bark: G.mesh(m.bark), leaves: G.mesh(m.leaves), rock: G.mesh(m.rock), wood: G.mesh(m.wood),
        treeline: G.mesh(treeRing(world)),
        box: G.mesh(unitBox()),
        door: G.mesh(m.door),
        comp: G.mesh(m.comp),
        dreidel: G.mesh(dreidelMesh()),
      };
      this.hTex = G.floatTexture(world.N + 1, world.N + 1, world.H);
      this.grass = [G.mesh(grassField(6500, 64, 0.5, 1.0, 101)), G.mesh(grassField(1700, 22, 0.35, 0.75, 202))];
      this.grassTile = [64, 22];
      this.grassFade = [30, 10.5];
      const sb = world.signBoard;
      this.signModel = M.m4compose([sb.center[0], sb.center[1], sb.center[2] + 0.005], M.qyaw(sb.yaw), [sb.w, sb.h, 1]);
      this.ident = M.m4();
      this.tmp = new Float32Array(16);
      this.sets = {};
      this.ready = this.addRig('vorm', rigTpl);
    }

    // a skinned character set (meshes merged per material + its textures)
    // which joints are the head (for the black faces): the head joint and everything under it
    setHeadJoints(name, list) { const a = new Float32Array(8).fill(-1); list.slice(0, 8).forEach((j, i) => (a[i] = j)); if (this.sets[name]) this.sets[name].headJ = a; }
    addRig(name, tpl) {
      const G = this.g;
      this.noHead = this.noHead || new Float32Array(8).fill(-1);
      this.sets[name] = { tpl, tex: [], color: tpl.materials.map((m) => m.color), meshes: tpl.meshes.map((mm) => ({ mesh: G.mesh({ pos: mm.pos, nrm: mm.nrm, uv: mm.uv, jnt: mm.jnt, wgt: mm.wgt, idx: mm.idx }), mat: mm.mat })) };
      return this.loadRigTextures(name);
    }

    async loadRigTextures(name = 'vorm') {
      const G = this.g, set = this.sets[name], tpl = set.tpl;
      const imgs = await Promise.all(tpl.images.map(async (im) => {
        try {
          const blob = new Blob([im.bytes], { type: im.mime });
          if (self.createImageBitmap) return await createImageBitmap(blob);
          const url = URL.createObjectURL(blob);
          const el = new Image(); el.src = url; await el.decode(); return el;
        } catch (e) { return null; }
      }));
      set.tex = tpl.materials.map((mt) => (mt.image >= 0 && imgs[mt.image] ? G.texture(imgs[mt.image], { nearest: true }) : G.white));
    }

    // level 2: the vents
    addVents(vw) {
      const G = this.g, m = vw.meshes;
      this.vents = { door: G.mesh(m.door), chunks: m.chunks.map((k) => ({ centre: k.centre, radius: k.radius, wall: G.mesh(k.wall), floor: G.mesh(k.floor), ceil: G.mesh(k.ceil), trim: G.mesh(k.trim), lamp: k.lamp.count ? G.mesh(k.lamp) : null })) };
    }
    // level 3: the Poolrooms, plus the valve, bucket and fish models
    addPool(pw) {
      const G = this.g, m = pw.meshes;
      this.pool = { door: G.mesh(m.door), chunks: m.chunks.map((k) => ({ centre: k.centre, radius: k.radius, floor: G.mesh(k.floor), wall: G.mesh(k.wall), pool: G.mesh(k.pool), ceil: G.mesh(k.ceil), lamp: G.mesh(k.lamp) })) };
      this.pw = pw;
      const P = V.poolModels();
      this.poolModels = {}; for (const k in P) this.poolModels[k] = G.mesh(P[k]);
    }
    // fog and clear colour for a level
    setLevel(level) {
      const G = this.g;
      this.level = level;
      if (level === 2) { G.fog = [0.006, 0.006, 0.007]; G.fogDen = 0.085; G.sun = M.norm([0.2, 1, 0.1]); }
      else if (level === 3) { G.fog = [0.76, 0.84, 0.92]; G.fogDen = 0.042; G.sun = M.norm([0.1, 1, 0.2]); }
      else { G.fog = [0.86, 0.88, 0.8]; G.fogDen = 0.0042; G.sun = M.norm([-0.45, 0.62, -0.62]); }
    }

    // view: {vp, cam}. players: [{rig: RigPose, tint:[r,g,b]}]. extras: {tags, boxes, quads, dreidels}
    draw(vp, cam, players, extras) {
      if (this.level === 2 && this.vents) return this.drawVents(vp, cam, players, extras);
      if (this.level === 3 && this.pool) return this.drawPool(vp, cam, players, extras);
      const G = this.g, gl = G.gl, tx = this.tex, ms = this.meshes;
      // sky
      gl.depthMask(false);
      gl.disable(gl.CULL_FACE);
      let u = G.use('sky', vp, cam);
      G.bindTex(u, tx.clouds);
      G.draw(G.sky);
      gl.depthMask(true);

      // static world
      u = G.use('world', vp, cam);
      gl.uniformMatrix4fv(u.uModel, false, this.ident);
      gl.uniform1f(u.uCut, 0.0);
      gl.uniform1f(u.uUnlit, 0.0);
      gl.enable(gl.CULL_FACE);
      const piece = (mesh, tex, tint) => { G.bindTex(u, tex); gl.uniform3fv(u.uTint, tint); G.draw(mesh); };
      piece(ms.ground, tx.ground, [1.0, 1.0, 1.0]);
      piece(ms.bark, tx.bark, [1.0, 1.0, 1.0]);
      gl.disable(gl.CULL_FACE);
      piece(ms.rock, tx.rock, [1.0, 1.0, 1.0]);
      piece(ms.leaves, tx.leaves, [1.05, 1.0, 0.95]);
      piece(ms.wood, tx.wood, [1.0, 1.0, 1.0]);
      piece(ms.door, tx.door, [0.62, 0.6, 0.56]);
      piece(ms.comp, tx.metal, [0.42, 0.42, 0.4]);
      // the computer's screen and keyboard (their textures change as you type)
      for (const pn of (extras && extras.panels) || []) { gl.uniformMatrix4fv(u.uModel, false, pn.model); gl.uniform1f(u.uUnlit, pn.unlit); piece(G.quad, pn.tex, pn.tint); }
      gl.uniformMatrix4fv(u.uModel, false, this.ident); gl.uniform1f(u.uUnlit, 0.0);
      gl.uniform1f(u.uCut, 0.5);
      gl.uniform1f(u.uUnlit, 0.7);
      piece(ms.treeline, tx.treeline, [0.95, 1.0, 0.9]);
      // sign text board
      gl.uniformMatrix4fv(u.uModel, false, this.signModel);
      gl.uniform1f(u.uCut, 0.0);
      gl.uniform1f(u.uUnlit, 0.55);
      piece(G.quad, tx.sign, [1, 1, 1]);
      // simple boxes (laser pointer etc.)
      if (extras && extras.boxes) for (const b of extras.boxes) {
        gl.uniformMatrix4fv(u.uModel, false, b.model);
        gl.uniform1f(u.uUnlit, 1.0);
        piece(ms.box, G.white, b.color);
      }
      gl.uniform1f(u.uUnlit, 0.0);

      // grass (instanced, wraps around the camera)
      u = G.use('grass', vp, cam);
      G.bindTex(u, tx.tuft, 0);
      G.bindTex(u, this.hTex, 1, 'uH');
      gl.uniform3f(u.uHInfo, -this.w.HALF, this.w.CELL, this.w.N + 1);
      for (let k = 0; k < this.grass.length; k++) {
        gl.uniform1f(u.uTile, this.grassTile[k]);
        gl.uniform1f(u.uFade, this.grassFade[k]);
        G.draw(this.grass[k]);
      }

      this.drawCharacters(vp, cam, players, extras);
    }

    drawVents(vp, cam, players, extras) {
      const G = this.g, gl = G.gl, tx = this.tex, V2 = this.vents, ms = this.meshes;
      let u = G.use('world', vp, cam);
      gl.uniformMatrix4fv(u.uModel, false, this.ident);
      gl.uniform1f(u.uCut, 0.0);
      gl.uniform1f(u.uUnlit, 0.55);
      const piece = (mesh, tex, tint) => { G.bindTex(u, tex); gl.uniform3fv(u.uTint, tint); G.draw(mesh); };
      // only the parts of the maze close enough to see through the black fog, back faces culled
      const near = V2.chunks.filter((k) => Math.hypot(k.centre[0] - cam[0], k.centre[2] - cam[2]) - k.radius < 24);
      gl.enable(gl.CULL_FACE);
      for (const k of near) piece(k.floor, tx.grate, [1, 1, 1]);
      for (const k of near) piece(k.wall, tx.metal, [1, 1, 1]);
      for (const k of near) piece(k.ceil, tx.ceil, [1, 1, 1]);
      for (const k of near) piece(k.trim, tx.metal, [0.6, 0.58, 0.55]);
      gl.uniform1f(u.uUnlit, 1.0);
      for (const k of near) if (k.lamp) piece(k.lamp, tx.lamp, [1, 1, 1]);
      gl.uniform1f(u.uUnlit, 0.55);
      gl.disable(gl.CULL_FACE);
      piece(V2.door, tx.metalDoor, [1, 1, 1]);
      gl.uniform1f(u.uUnlit, 0.6);
      for (const d of (extras && extras.dreidels) || []) { gl.uniformMatrix4fv(u.uModel, false, d.model); piece(ms.dreidel, tx.dreidel, d.tint); }
      if (extras && extras.boxes) for (const b of extras.boxes) {
        gl.uniformMatrix4fv(u.uModel, false, b.model);
        gl.uniform1f(u.uUnlit, 1.0);
        piece(ms.box, G.white, b.color);
      }
      gl.uniform1f(u.uUnlit, 0.0);
      this.drawCharacters(vp, cam, players, extras);
    }

    drawPool(vp, cam, players, extras) {
      const G = this.g, gl = G.gl, tx = this.tex, P = this.pool, pm = this.poolModels;
      let u = G.use('world', vp, cam);
      gl.uniformMatrix4fv(u.uModel, false, this.ident);
      gl.uniform1f(u.uCut, 0.0);
      gl.uniform1f(u.uUnlit, 0.75);
      const piece = (mesh, tex, tint) => { G.bindTex(u, tex); gl.uniform3fv(u.uTint, tint); G.draw(mesh); };
      const near = P.chunks.filter((k) => Math.hypot(k.centre[0] - cam[0], k.centre[2] - cam[2]) - k.radius < 40);
      gl.enable(gl.CULL_FACE);
      for (const k of near) piece(k.floor, tx.ptile, [1, 1, 1]);
      for (const k of near) piece(k.wall, tx.ptile, [1, 1, 1]);
      for (const k of near) piece(k.pool, tx.ppool, [1, 1, 1]);
      for (const k of near) piece(k.ceil, tx.pceil, [1, 1, 1]);
      gl.uniform1f(u.uUnlit, 1.0);
      for (const k of near) piece(k.lamp, tx.plamp, [1.1, 1.1, 1.08]);
      gl.uniform1f(u.uUnlit, 0.7);
      gl.disable(gl.CULL_FACE);
      piece(P.door, tx.door, [0.85, 0.85, 0.82]);
      // valves, the bucket and the fish
      for (const o of (extras && extras.props) || []) { gl.uniformMatrix4fv(u.uModel, false, o.model); gl.uniform1f(u.uUnlit, o.unlit || 0.65); piece(pm[o.mesh], o.tex === 'valve' ? tx.valve : o.tex === 'metal' ? tx.metal : G.white, o.tint || [1, 1, 1]); }
      gl.uniformMatrix4fv(u.uModel, false, this.ident);
      if (extras && extras.boxes) for (const b of extras.boxes) {
        gl.uniformMatrix4fv(u.uModel, false, b.model);
        gl.uniform1f(u.uUnlit, 1.0);
        piece(this.meshes.box, G.white, b.color);
      }
      gl.uniform1f(u.uUnlit, 0.0);
      // the water goes on after the bodies but under the overlays, see-through
      this.drawCharacters(vp, cam, players, extras, () => {
        const ws = this.pw.waters.filter((w) => Math.hypot(w.pos[0] - cam[0], w.pos[2] - cam[2]) < 44);
        if (!ws.length) return;
        const u2 = G.use('sprite', vp, cam);
        gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(false);
        G.bindTex(u2, tx.water);
        const t = performance.now() / 1000;
        for (const w of ws) {
          gl.uniform3f(u2.uCenter, w.pos[0], w.pos[1] + 0.004 * Math.sin(t * 1.3 + w.pos[0]), w.pos[2]); gl.uniform3f(u2.uRight, 1, 0, 0); gl.uniform3f(u2.uUp, 0, 0, 1);
          gl.uniform2f(u2.uSize, w.w, w.h); gl.uniform1f(u2.uAlpha, 0.8); gl.uniform3fv(u2.uCol, WHITE);
          G.draw(G.quad);
        }
        gl.depthMask(true); gl.disable(gl.BLEND);
      });
    }

    drawCharacters(vp, cam, players, extras, mid) {
      const G = this.g, gl = G.gl;
      let u;
      // players
      if (players && players.length) {
        u = G.use('skin', vp, cam);
        for (const pl of players) {
          const set = this.sets[pl.set || 'vorm']; if (!set) continue;
          gl.uniformMatrix4fv(u.uBones, false, pl.bones || pl.rig.bones);
          if (u.uHeadJ) gl.uniform1fv(u.uHeadJ, set.headJ || this.noHead);
          if (u.uFaceBlack) gl.uniform1f(u.uFaceBlack, pl.faceBlack || 0);
          if (u.uHeadFwd) gl.uniform3fv(u.uHeadFwd, pl.headFwd || [0, 0, 1]);
          for (const rm of set.meshes) {
            G.bindTex(u, set.tex[rm.mat] || G.white);
            const c = set.color[rm.mat] || [1, 1, 1];
            const t = rm.mat === 0 && pl.tint ? pl.tint : [1, 1, 1];
            gl.uniform3f(u.uTint, c[0] * t[0], c[1] * t[1], c[2] * t[2]);
            G.draw(rm.mesh);
          }
        }
      }

      if (mid) mid();
      // billboards (name tags) and flat UI quads, blended
      if (extras && (extras.tags || extras.quads)) {
        gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
        u = G.use('sprite', vp, cam);
        for (const t of extras.tags || []) {
          G.bindTex(u, t.tex);
          gl.uniform3fv(u.uCenter, t.pos); gl.uniform3fv(u.uRight, t.right); gl.uniform3fv(u.uUp, t.up);
          gl.uniform2f(u.uSize, t.w, t.h); gl.uniform1f(u.uAlpha, t.alpha === undefined ? 1 : t.alpha); gl.uniform3fv(u.uCol, t.color || WHITE);
          G.draw(G.quad);
        }
        for (const q of extras.quads || []) {
          if (q.noDepth) gl.disable(gl.DEPTH_TEST);
          G.bindTex(u, q.tex);
          gl.uniform3fv(u.uCenter, q.pos); gl.uniform3fv(u.uRight, q.right); gl.uniform3fv(u.uUp, q.up);
          gl.uniform2f(u.uSize, q.w, q.h); gl.uniform1f(u.uAlpha, q.alpha === undefined ? 1 : q.alpha); gl.uniform3fv(u.uCol, q.red ? RED : q.color || WHITE);
          G.draw(G.quad);
          if (q.noDepth) gl.enable(gl.DEPTH_TEST);
        }
        gl.disable(gl.BLEND);
      }
    }
  }

  // crossed-quad grass tufts scattered over a square tile
  function grassField(count, tile, smin, smax, seed) {
    const r = M.rng(seed);
    const pos = [], uv = [], idx = [], inst = new Float32Array(count * 4);
    const W = 0.55, H = 0.36;
    for (let k = 0; k < 2; k++) {
      const a = k * Math.PI / 2, c = Math.cos(a) * W / 2, s = Math.sin(a) * W / 2, b = pos.length / 3;
      pos.push(-c, 0, -s, c, 0, s, c, H, s, -c, H, -s);
      uv.push(0, 1, 1, 1, 1, 0, 0, 0);
      idx.push(b, b + 1, b + 2, b, b + 2, b + 3);
    }
    for (let i = 0; i < count; i++) {
      inst[i * 4] = r() * tile; inst[i * 4 + 1] = r() * tile;
      inst[i * 4 + 2] = smin + (smax - smin) * r() * r() + (r() < 0.06 ? 0.5 : 0);
      inst[i * 4 + 3] = r() * Math.PI * 2;
    }
    return { pos: new Float32Array(pos), uv: new Float32Array(uv), idx: new Uint16Array(idx), inst };
  }

  // far ring of tree silhouettes on the horizon
  function treeRing(w) {
    const B = new V.Builder(), seg = 72, R = 300;
    const ring = [];
    for (let i = 0; i <= seg; i++) {
      const a = (i / seg) * Math.PI * 2, x = Math.cos(a) * R, z = Math.sin(a) * R;
      const g = w.heightAt(x * 0.95, z * 0.95) - 3;
      const n = M.norm([-x, 0, -z]);
      const top = g + 30 + 6 * Math.sin(a * 7.0) + 4 * Math.sin(a * 13.0 + 1);
      ring.push([B.vert([x, g, z], n, (i / seg) * 18, 1, [1, 1, 1]), B.vert([x, top, z], n, (i / seg) * 18, 0, [1, 1, 1])]);
    }
    for (let i = 0; i < seg; i++) { const [a0, b0] = ring[i], [a1, b1] = ring[i + 1]; B.tri(a0, a1, b1); B.tri(a0, b1, b0); }
    return B.done();
  }

  // a big wooden spinning top: square body with a letter on each side, a point below, a stem on top
  function dreidelMesh() {
    const B = new V.Builder(), h = 0.17, y0 = 0.22, y1 = 0.58, W = [1, 1, 1];
    const sides = [[[0, 0, 1], [1, 0, 0]], [[1, 0, 0], [0, 0, -1]], [[0, 0, -1], [-1, 0, 0]], [[-1, 0, 0], [0, 0, 1]]];
    sides.forEach(([n, rt], k) => {
      const c = (a, y) => [n[0] * h + rt[0] * a * h, y, n[2] * h + rt[2] * a * h];
      V.addQuad(B, c(-1, y0), c(1, y0), c(1, y1), c(-1, y1), n, [k / 4 + 0.01, 0.98, (k + 1) / 4 - 0.01, 0.98, (k + 1) / 4 - 0.01, 0.02, k / 4 + 0.01, 0.02], W);
      // the point underneath
      const nb = M.norm([n[0], -0.75, n[2]]);
      const a = B.vert(c(-1, y0), nb, k / 4 + 0.02, 0.9, [0.8, 0.8, 0.8]), b = B.vert(c(1, y0), nb, (k + 1) / 4 - 0.02, 0.9, [0.8, 0.8, 0.8]), t = B.vert([0, 0, 0], nb, k / 4 + 0.125, 0.99, [0.6, 0.6, 0.6]);
      B.tri(t, b, a);
    });
    V.addQuad(B, [-h, y1, h], [h, y1, h], [h, y1, -h], [-h, y1, -h], [0, 1, 0], [0.02, 0.9, 0.2, 0.9, 0.2, 0.95, 0.02, 0.95], [0.9, 0.9, 0.9]);
    // stem
    const st = 8, r = 0.035;
    for (let s = 0; s < st; s++) {
      const a0 = s / st * Math.PI * 2, a1 = (s + 1) / st * Math.PI * 2;
      const p = (a, y) => [Math.cos(a) * r, y, Math.sin(a) * r], n = [Math.cos((a0 + a1) / 2), 0, Math.sin((a0 + a1) / 2)];
      V.addQuad(B, p(a1, y1), p(a0, y1), p(a0, 0.8), p(a1, 0.8), n, [0.3, 0.95, 0.32, 0.95, 0.32, 0.9, 0.3, 0.9], [0.7, 0.7, 0.7]);
    }
    return B.done();
  }

  function unitBox() {
    const B = new V.Builder();
    const s = 0.5, f = [[0, 0, 1], [0, 0, -1], [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0]];
    for (const n of f) {
      const up = Math.abs(n[1]) > 0.5 ? [0, 0, 1] : [0, 1, 0], rt = M.cross(up, n);
      const c = (a, b) => [n[0] * s + rt[0] * a * s + up[0] * b * s, n[1] * s + rt[1] * a * s + up[1] * b * s, n[2] * s + rt[2] * a * s + up[2] * b * s - 0.5];
      const i0 = B.vert(c(-1, -1), n, 0, 0, [1, 1, 1]), i1 = B.vert(c(1, -1), n, 1, 0, [1, 1, 1]), i2 = B.vert(c(1, 1), n, 1, 1, [1, 1, 1]), i3 = B.vert(c(-1, 1), n, 0, 1, [1, 1, 1]);
      B.tri(i0, i1, i2); B.tri(i0, i2, i3);
    }
    return B.done();
  }

  V.Scene = Scene;
})(globalThis.V || (globalThis.V = {}));
