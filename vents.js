// Vorm - Level 2: the vents. A maze of rusty square ducts in the dark, 8 dreidels hidden in its dead
// ends and a door out at the far end. Same collision interface as the grassland (pure JS, no GPU).
(function (V) {
  'use strict';
  const M = V.m;

  function buildVents(seed = 2) {
    const rnd = M.rng(seed);
    const GN = 12, CW = 2.8, HGT = 2.3, T = 0.12;          // cells per side, cell width, duct height, half wall
    const X0 = -GN * CW / 2, Z0 = -GN * CW / 2, NC = GN * GN;
    const id = (i, j) => j * GN + i, ci = (c) => c % GN, cj = (c) => (c / GN) | 0;
    const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]], OPP = [1, 0, 3, 2];
    const open = Array.from({ length: NC }, () => [false, false, false, false]);
    const inb = (i, j) => i >= 0 && j >= 0 && i < GN && j < GN;
    const centre = (c, y = 0) => [X0 + (ci(c) + 0.5) * CW, y, Z0 + (cj(c) + 0.5) * CW];
    const cellAt = (x, z) => id(M.clamp(Math.floor((x - X0) / CW), 0, GN - 1), M.clamp(Math.floor((z - Z0) / CW), 0, GN - 1));

    // ----- the maze: a winding backtracker, then some extra holes so there are loops to run round
    const start = id(0, (GN / 2) | 0);
    const seen = new Uint8Array(NC), stack = [start]; seen[start] = 1;
    while (stack.length) {
      const c = stack[stack.length - 1], i = ci(c), j = cj(c);
      const opts = [];
      for (let d = 0; d < 4; d++) { const ni = i + DIRS[d][0], nj = j + DIRS[d][1]; if (inb(ni, nj) && !seen[id(ni, nj)]) opts.push(d); }
      if (!opts.length) { stack.pop(); continue; }
      const d = opts[(rnd() * opts.length) | 0], n = id(i + DIRS[d][0], j + DIRS[d][1]);
      open[c][d] = true; open[n][OPP[d]] = true; seen[n] = 1; stack.push(n);
    }
    for (let k = 0; k < NC * 0.11; k++) {
      const c = (rnd() * NC) | 0, d = (rnd() * 4) | 0, ni = ci(c) + DIRS[d][0], nj = cj(c) + DIRS[d][1];
      if (!inb(ni, nj)) continue;
      open[c][d] = true; open[id(ni, nj)][OPP[d]] = true;
    }
    // the door you arrive through is on the west wall, so a duct always leads straight on from it
    { const e = id(1, cj(start)); open[start][0] = true; open[e][1] = true; }
    const nbrs = (c) => { const o = []; for (let d = 0; d < 4; d++) if (open[c][d]) o.push(id(ci(c) + DIRS[d][0], cj(c) + DIRS[d][1])); return o; };
    function bfs(from) {
      const dist = new Int16Array(NC).fill(-1), par = new Int16Array(NC).fill(-1), q = [from]; dist[from] = 0;
      for (let h = 0; h < q.length; h++) { const c = q[h]; for (const n of nbrs(c)) if (dist[n] < 0) { dist[n] = dist[c] + 1; par[n] = c; q.push(n); } }
      return { dist, par };
    }
    // next step from any cell toward any other (for the Mimic finding its way)
    const next = new Int16Array(NC * NC);
    for (let dst = 0; dst < NC; dst++) { const { par } = bfs(dst); for (let s = 0; s < NC; s++) next[s * NC + dst] = s === dst ? s : par[s]; }
    const fromStart = bfs(start).dist;

    // ----- where things go: the door out at the far end, dreidels in dead ends spread apart
    const deadEnds = [];
    for (let c = 0; c < NC; c++) if (open[c].filter(Boolean).length === 1 && c !== start) deadEnds.push(c);
    deadEnds.sort((a, b) => fromStart[b] - fromStart[a]);
    const exitCell = deadEnds.length ? deadEnds[0] : NC - 1;
    const pool = deadEnds.filter((c) => c !== exitCell && fromStart[c] > 2);
    for (let c = 0; c < NC && pool.length < 14; c++) if (!pool.includes(c) && c !== exitCell && c !== start && fromStart[c] > 4) pool.push(c);
    const chosen = [];
    const far = (c) => Math.min(...[start, exitCell].concat(chosen).map((o) => Math.hypot(ci(c) - ci(o), cj(c) - cj(o))));
    while (chosen.length < 8 && pool.length) { pool.sort((a, b) => far(b) - far(a)); chosen.push(pool.shift()); }
    const dreidels = chosen.map((c, k) => {
      const p = centre(c); const open1 = open[c].findIndex(Boolean);
      // sit it a little toward the closed end of a dead end
      if (open1 >= 0) { p[0] -= DIRS[open1][0] * 0.55; p[2] -= DIRS[open1][1] * 0.55; }
      return { pos: p, cell: c, yaw: rnd() * 6.28, k };
    });

    // ----- walls (colliders are boxes)
    const boxes = [];
    const addBoxC = (min, max, kind = 'metal') => boxes.push({ min, max, kind });
    for (let j = 0; j < GN; j++) for (let i = 0; i < GN; i++) {
      const c = id(i, j), x1 = X0 + (i + 1) * CW, z1 = Z0 + (j + 1) * CW, xa = X0 + i * CW, za = Z0 + j * CW;
      if (!open[c][0]) addBoxC([x1 - T, -1, za - T], [x1 + T, HGT + 1, z1 + T]);
      if (!open[c][2]) addBoxC([xa - T, -1, z1 - T], [x1 + T, HGT + 1, z1 + T]);
      if (i === 0) addBoxC([xa - T, -1, za - T], [xa + T, HGT + 1, z1 + T]);
      if (j === 0) addBoxC([xa - T, -1, za - T], [x1 + T, HGT + 1, za + T]);
    }
    // spatial hash on the duct grid
    const hash = Array.from({ length: (GN + 2) * (GN + 2) }, () => []);
    const hk = (i, j) => (M.clamp(j, -1, GN) + 1) * (GN + 2) + (M.clamp(i, -1, GN) + 1);
    boxes.forEach((b, bi) => {
      for (let i = Math.floor((b.min[0] - X0) / CW); i <= Math.floor((b.max[0] - X0) / CW); i++)
        for (let j = Math.floor((b.min[2] - Z0) / CW); j <= Math.floor((b.max[2] - Z0) / CW); j++) hash[hk(i, j)].push(bi);
    });

    const heightAt = () => 0;
    const normalAt = (x, z, o = [0, 1, 0]) => M.set(o, 0, 1, 0);
    let stamp = 1; const marks = new Uint32Array(boxes.length);
    function penetration(p, r, out = { d: 0, n: [0, 1, 0], kind: '' }) {
      let best = 0;
      if (p[1] - r < 0) { best = r - p[1]; M.set(out.n, 0, 1, 0); out.kind = 'ground'; }
      if (p[1] + r > HGT) { const d = p[1] + r - HGT; if (d > best) { best = d; M.set(out.n, 0, -1, 0); out.kind = 'metal'; } }
      stamp++;
      const i0 = Math.floor((p[0] - r - X0) / CW), i1 = Math.floor((p[0] + r - X0) / CW);
      const j0 = Math.floor((p[2] - r - Z0) / CW), j1 = Math.floor((p[2] + r - Z0) / CW);
      for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) {
        for (const bi of hash[hk(i, j)]) {
          if (marks[bi] === stamp) continue; marks[bi] = stamp;
          const b = boxes[bi];
          const qx = M.clamp(p[0], b.min[0], b.max[0]), qy = M.clamp(p[1], b.min[1], b.max[1]), qz = M.clamp(p[2], b.min[2], b.max[2]);
          const dx = p[0] - qx, dy = p[1] - qy, dz = p[2] - qz, dist = Math.hypot(dx, dy, dz);
          let d, nx, ny, nz;
          if (dist > 1e-6) { d = r - dist; nx = dx / dist; ny = dy / dist; nz = dz / dist; }
          else { // centre inside the wall: out the nearest side
            const f = [p[0] - b.min[0], b.max[0] - p[0], p[2] - b.min[2], b.max[2] - p[2]], m = Math.min(...f), k = f.indexOf(m);
            d = r + m; nx = k === 0 ? -1 : k === 1 ? 1 : 0; ny = 0; nz = k === 2 ? -1 : k === 3 ? 1 : 0;
          }
          if (d > best) { best = d; M.set(out.n, nx, ny, nz); out.kind = b.kind; }
        }
      }
      out.d = best;
      return best > 0 ? out : null;
    }
    const pen = { d: 0, n: [0, 1, 0], kind: '' };
    function pushOut(p, r, iters = 4) {
      const push = [0, 0, 0];
      for (let k = 0; k < iters; k++) {
        const h = penetration(p, r, pen); if (!h) break;
        const d = h.d + 1e-4;
        p[0] += h.n[0] * d; p[1] += h.n[1] * d; p[2] += h.n[2] * d;
        push[0] += h.n[0] * d; push[1] += h.n[1] * d; push[2] += h.n[2] * d;
      }
      return push;
    }
    const pc = [0, 0, 0], pen2 = { d: 0, n: [0, 1, 0], kind: '' };
    function sphereCast(a, b, r) {
      const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2], L = Math.hypot(dx, dy, dz);
      const st = penetration(a, r, pen2);
      if (st && st.d > r * 0.02) { const p = M.copy(a); pushOut(p, r); return { hit: true, pos: p, n: M.copy(pen2.n), kind: pen2.kind, t: 0, inside: true }; }
      const steps = Math.min(96, Math.max(1, Math.ceil(L / (r * 0.5))));
      let tPrev = 0;
      for (let s = 1; s <= steps; s++) {
        const t = s / steps;
        pc[0] = a[0] + dx * t; pc[1] = a[1] + dy * t; pc[2] = a[2] + dz * t;
        if (penetration(pc, r, pen2)) {
          let lo = tPrev, hi = t;
          for (let k = 0; k < 10; k++) { const m = (lo + hi) / 2; pc[0] = a[0] + dx * m; pc[1] = a[1] + dy * m; pc[2] = a[2] + dz * m; if (penetration(pc, r, pen2)) hi = m; else lo = m; }
          pc[0] = a[0] + dx * hi; pc[1] = a[1] + dy * hi; pc[2] = a[2] + dz * hi;
          const h = penetration(pc, r, pen2);
          return { hit: true, pos: [a[0] + dx * lo, a[1] + dy * lo, a[2] + dz * lo], n: h ? M.copy(h.n) : [0, 1, 0], kind: h ? h.kind : '', t: lo };
        }
        tPrev = t;
      }
      return { hit: false, pos: [b[0], b[1], b[2]], n: null, kind: '', t: 1 };
    }

    // which way to go to reach `to` from `from` through the ducts (straight runs, then the turn)
    function route(from, to) {
      const s = cellAt(from[0], from[2]), dst = cellAt(to[0], to[2]);
      const inCell = (c, p) => { const m = centre(c), h = CW / 2 - 0.55; return [M.clamp(p[0], m[0] - h, m[0] + h), from[1], M.clamp(p[2], m[2] - h, m[2] + h)]; };
      if (s === dst) return inCell(dst, to);
      let c = s, dir = null;
      for (let k = 0; k < NC; k++) {
        const n = next[c * NC + dst]; if (n < 0 || n === c) break;
        const d = n - c;
        if (dir !== null && d !== dir) break;
        dir = d; c = n;
        if (c === dst) return inCell(dst, to);
      }
      const m = centre(c); return [m[0], from[1], m[2]];
    }
    // places the Mimic can appear: far down the ducts from everyone
    function spawnSpots(heads) {
      const ds = heads.map((h) => bfs(cellAt(h[0], h[2])).dist), out = [];
      for (let c = 0; c < NC; c++) { const m = Math.min(...ds.map((d) => (d[c] < 0 ? 99 : d[c]))); if (m >= 6) out.push(centre(c, 0.8)); }
      if (!out.length) for (let c = 0; c < NC; c++) { const m = Math.min(...ds.map((d) => d[c])); if (m >= 3) out.push(centre(c, 0.8)); }
      return out;
    }

    // ----- doors: the one you came in by (shut for good) and the way out
    const sc = centre(start), ec = centre(exitCell);
    const entry = { pos: [X0 + T + 0.02, 0, sc[2]], fwd: [1, 0, 0], w: 1.0, h: 1.5, solid: true };
    const eo = open[exitCell].findIndex(Boolean); // the exit hatch is on the wall opposite the way in
    const ed = eo >= 0 ? OPP[eo] : 0;
    const exitDoor = { pos: [ec[0] + DIRS[ed][0] * (CW / 2 - T - 0.02), 0, ec[2] + DIRS[ed][1] * (CW / 2 - T - 0.02)], fwd: [-DIRS[ed][0], 0, -DIRS[ed][1]], w: 1.0, h: 1.5, solid: true };
    // "X dreidels" right above it
    exitDoor.text = { pos: [exitDoor.pos[0] + exitDoor.fwd[0] * 0.07, exitDoor.h + 0.34, exitDoor.pos[2] + exitDoor.fwd[2] * 0.07], right: [exitDoor.fwd[2], 0, -exitDoor.fwd[0]], up: [0, 1, 0], w: 1.45, h: 0.5 };

    // ----- lamps and baked light (most of the ducts stay nearly black)
    const lamps = [];
    for (let c = 0; c < NC; c++) if (c === start || c === exitCell || rnd() < 0.13) lamps.push({ c, pos: centre(c, HGT - 0.05), red: c !== start && c !== exitCell && rnd() < 0.18, I: 0.6 + rnd() * 0.5 });
    const lampNear = Array.from({ length: NC }, () => []);
    for (const L of lamps) { const d = bfs(L.c).dist; for (let c = 0; c < NC; c++) if (d[c] >= 0 && d[c] <= 1) lampNear[c].push(L); }
    const stain = V.makeNoise(seed + 5);
    function light(p, c, n) {
      let r = 0.09, g = 0.085, b = 0.08;
      for (const L of lampNear[c]) {
        const dx = p[0] - L.pos[0], dy = p[1] - L.pos[1], dz = p[2] - L.pos[2], d = Math.hypot(dx, dy, dz);
        let k = Math.max(0, 1 - d / 5.2); k = k * k * L.I;
        if (n) { const nd = -(dx * n[0] + dy * n[1] + dz * n[2]) / (d || 1); k *= 0.45 + 0.55 * Math.max(0, nd); }
        if (L.red) { r += k * 0.9; g += k * 0.12; b += k * 0.08; } else { r += k * 1.0; g += k * 0.93; b += k * 0.68; }
      }
      const s = 0.65 + 0.5 * stain(p[0] * 0.45 + p[1] * 0.3, p[2] * 0.45 - p[1] * 0.2);
      return [Math.min(1.3, r * s), Math.min(1.3, g * s), Math.min(1.3, b * s * 0.92)];
    }

    // ----- meshes
    const CH = 5, NCH = Math.ceil(GN / CH);
    const chunks = [];
    for (let b = 0; b < NCH; b++) for (let a = 0; a < NCH; a++) chunks.push({ wall: new V.Builder(), floor: new V.Builder(), ceil: new V.Builder(), trim: new V.Builder(), lamp: new V.Builder(),
      centre: [X0 + (a + 0.5) * CH * CW, HGT / 2, Z0 + (b + 0.5) * CH * CW], radius: CH * CW * 0.75 });
    const chunkOf = (i, j) => chunks[Math.min(NCH - 1, (j / CH) | 0) * NCH + Math.min(NCH - 1, (i / CH) | 0)];
    const Door = new V.Builder();
    // a subdivided flat panel so the baked light can fall off across it
    function panel(B, o, u, v, nu, nv, n, c, uvU, uvV) {
      const base = B.vc;
      for (let b = 0; b <= nv; b++) for (let a = 0; a <= nu; a++) {
        const p = [o[0] + u[0] * a / nu + v[0] * b / nv, o[1] + u[1] * a / nu + v[1] * b / nv, o[2] + u[2] * a / nu + v[2] * b / nv];
        B.vert(p, n, uvU(p, a / nu, b / nv), uvV(p, a / nu, b / nv), light(p, c, n));
      }
      const cr = M.cross(u, v), front = cr[0] * n[0] + cr[1] * n[1] + cr[2] * n[2] > 0;
      for (let b = 0; b < nv; b++) for (let a = 0; a < nu; a++) {
        const i = base + b * (nu + 1) + a;
        if (front) { B.tri(i, i + 1, i + nu + 2); B.tri(i, i + nu + 2, i + nu + 1); } else { B.tri(i, i + nu + 2, i + 1); B.tri(i, i + nu + 1, i + nu + 2); }
      }
    }
    const span = CW - 2 * T;
    for (let c = 0; c < NC; c++) {
      const i = ci(c), j = cj(c), xa = X0 + i * CW + T, za = Z0 + j * CW + T;
      const K = chunkOf(i, j), Floor = K.floor, Ceil = K.ceil, Wall = K.wall, Trim = K.trim;
      // floor grate and ceiling
      panel(Floor, [xa, 0, za], [span, 0, 0], [0, 0, span], 4, 4, [0, 1, 0], c, (p) => p[0] / 1.4, (p) => p[2] / 2.6);
      panel(Ceil, [xa, HGT, za + span], [span, 0, 0], [0, 0, -span], 3, 3, [0, -1, 0], c, (p) => p[0] / 2.8, (p) => p[2] / 5.6);
      // walls where there is no opening (their inner faces), stretched tall like Kord's textures
      const wv = (p) => 1 - p[1] / HGT * 0.55;
      if (!open[c][0]) panel(Wall, [xa + span, 0, za + span], [0, 0, -span], [0, HGT, 0], 4, 3, [-1, 0, 0], c, (p) => p[2] / 2.2, wv);
      if (!open[c][1]) panel(Wall, [xa, 0, za], [0, 0, span], [0, HGT, 0], 4, 3, [1, 0, 0], c, (p) => p[2] / 2.2, wv);
      if (!open[c][2]) panel(Wall, [xa, 0, za + span], [span, 0, 0], [0, HGT, 0], 4, 3, [0, 0, -1], c, (p) => p[0] / 2.2, wv);
      if (!open[c][3]) panel(Wall, [xa + span, 0, za], [-span, 0, 0], [0, HGT, 0], 4, 3, [0, 0, 1], c, (p) => p[0] / 2.2, wv);
      // a rib across the ceiling at every opening (the joints between duct sections)
      for (const d of [0, 2]) if (open[c][d]) {
        const bx = d === 0 ? X0 + (i + 1) * CW : X0 + (i + 0.5) * CW, bz = d === 0 ? Z0 + (j + 0.5) * CW : Z0 + (j + 1) * CW;
        const half = d === 0 ? [0.09, 0.07, CW / 2] : [CW / 2, 0.07, 0.09];
        V.addBox(Trim, [bx, HGT - 0.07, bz], half, [0, 0, 0, 1], light([bx, HGT - 0.3, bz], c), 1);
      }
    }
    // corner posts wherever walls meet
    for (let j = 0; j <= GN; j++) for (let i = 0; i <= GN; i++) {
      const x = X0 + i * CW, z = Z0 + j * CW, c = id(M.clamp(i, 0, GN - 1), M.clamp(j, 0, GN - 1));
      V.addBox(chunkOf(M.clamp(i, 0, GN - 1), M.clamp(j, 0, GN - 1)).trim, [x, HGT / 2, z], [T + 0.01, HGT / 2, T + 0.01], [0, 0, 0, 1], light([x, 1, z], c), 1);
    }
    // lamps: dirty little cages on the ceiling
    for (const L of lamps) V.addBox(chunkOf(ci(L.c), cj(L.c)).lamp, [L.pos[0], HGT - 0.06, L.pos[2]], [0.16, 0.05, 0.16], [0, 0, 0, 1], L.red ? [0.9, 0.18, 0.12] : [1, 0.94, 0.7], 1);
    // doors (texture comes from the renderer), with light baked in by scaling the frame colour
    const doorCol = (d) => light([d.pos[0] + d.fwd[0] * 0.4, 1.2, d.pos[2] + d.fwd[2] * 0.4], cellAt(d.pos[0] + d.fwd[0] * 0.4, d.pos[2] + d.fwd[2] * 0.4));
    for (const d of [entry, exitDoor]) {
      const col = doorCol(d);
      V.addDoor(Door, Door, d, [col[0] * 0.7, col[1] * 0.7, col[2] * 0.7], true, col);
      d.light = col;
    }

    return {
      level: 2, seed, GN, CW, HGT, WALL: 1e9, _next: next, _open: open, heightAt, normalAt, penetration, pushOut, sphereCast, route, spawnSpots, cellAt, lightAt: (p) => light(p, cellAt(p[0], p[2]), null),
      spawn: [sc[0] - CW / 2 + 1.0, 0, sc[2]], spawnYaw: -Math.PI / 2, caps: [], trees: [], boxes,
      door: exitDoor, entry, dreidels, lamps, exitCell, start,
      meshes: { door: Door.done(), chunks: chunks.map((k) => ({ centre: k.centre, radius: k.radius, wall: k.wall.done(), floor: k.floor.done(), ceil: k.ceil.done(), trim: k.trim.done(), lamp: k.lamp.done() })) },
    };
  }

  V.buildVents = buildVents;
})(globalThis.V || (globalThis.V = {}));
