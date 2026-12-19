// Vorm - Level 3: the Poolrooms. Endless-feeling white tiled rooms with archways, pillars and sunken
// pools under flat fluorescent light. 5 valves on the walls, 3 fish in the pools (a clownfish, an
// octopus and a pike) to carry to the bucket by the exit. Same collision interface as the grassland.
(function (V) {
  'use strict';
  const M = V.m;

  function buildPoolrooms(seed = 3) {
    const rnd = M.rng(seed);
    const GN = 11, CW = 4, HGT = 4.5, T = 0.15, DEEP = 0.95, WATER = -0.14;
    const X0 = -GN * CW / 2, Z0 = -GN * CW / 2, NC = GN * GN;
    const id = (i, j) => j * GN + i, ci = (c) => c % GN, cj = (c) => (c / GN) | 0;
    const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]], OPP = [1, 0, 3, 2];
    const inb = (i, j) => i >= 0 && j >= 0 && i < GN && j < GN;
    const centre = (c, y = 0) => [X0 + (ci(c) + 0.5) * CW, y, Z0 + (cj(c) + 0.5) * CW];
    const cellAt = (x, z) => id(M.clamp(Math.floor((x - X0) / CW), 0, GN - 1), M.clamp(Math.floor((z - Z0) / CW), 0, GN - 1));
    const open = Array.from({ length: NC }, () => [false, false, false, false]);

    // ----- rooms: a maze with lots of extra openings, so it feels like it goes on in every direction
    const start = id(0, (GN / 2) | 0);
    const seen = new Uint8Array(NC), stack = [start]; seen[start] = 1;
    while (stack.length) {
      const c = stack[stack.length - 1], i = ci(c), j = cj(c), opts = [];
      for (let d = 0; d < 4; d++) { const ni = i + DIRS[d][0], nj = j + DIRS[d][1]; if (inb(ni, nj) && !seen[id(ni, nj)]) opts.push(d); }
      if (!opts.length) { stack.pop(); continue; }
      const d = opts[(rnd() * opts.length) | 0], n = id(i + DIRS[d][0], j + DIRS[d][1]);
      open[c][d] = true; open[n][OPP[d]] = true; seen[n] = 1; stack.push(n);
    }
    for (let k = 0; k < NC * 0.42; k++) {
      const c = (rnd() * NC) | 0, d = (rnd() * 4) | 0, ni = ci(c) + DIRS[d][0], nj = cj(c) + DIRS[d][1];
      if (inb(ni, nj)) { open[c][d] = true; open[id(ni, nj)][OPP[d]] = true; }
    }
    { const e = id(1, cj(start)); open[start][0] = true; open[e][1] = true; }
    const nbrs = (c) => { const o = []; for (let d = 0; d < 4; d++) if (open[c][d]) o.push(id(ci(c) + DIRS[d][0], cj(c) + DIRS[d][1])); return o; };
    function bfs(from) {
      const dist = new Int16Array(NC).fill(-1), par = new Int16Array(NC).fill(-1), q = [from]; dist[from] = 0;
      for (let h = 0; h < q.length; h++) { const c = q[h]; for (const n of nbrs(c)) if (dist[n] < 0) { dist[n] = dist[c] + 1; par[n] = c; q.push(n); } }
      return { dist, par };
    }
    const next = new Int16Array(NC * NC);
    for (let dst = 0; dst < NC; dst++) { const { par } = bfs(dst); for (let s = 0; s < NC; s++) next[s * NC + dst] = s === dst ? s : par[s]; }
    const fromStart = bfs(start).dist;

    // ----- the exit (far away, against a wall), pools, valves
    let exitCell = 0;
    for (let c = 0; c < NC; c++) if (fromStart[c] > fromStart[exitCell] && open[c].filter(Boolean).length < 4) exitCell = c;
    const spread = (pool, n, avoid) => {
      const chosen = [];
      const far = (c) => Math.min(...avoid.concat(chosen).map((o) => Math.hypot(ci(c) - ci(o), cj(c) - cj(o))));
      const p = pool.slice();
      while (chosen.length < n && p.length) { p.sort((a, b) => far(b) - far(a)); chosen.push(p.shift()); }
      return chosen;
    };
    const exitNbrs = nbrs(exitCell);
    const poolCand = []; for (let c = 0; c < NC; c++) if (c !== start && c !== exitCell && !exitNbrs.includes(c) && fromStart[c] > 1) poolCand.push(c);
    const pools = spread(poolCand, 7, [start, exitCell]);
    const isPool = new Uint8Array(NC); for (const c of pools) isPool[c] = 1;
    // valves: on a solid wall of a dry room, spread out
    const valveCand = []; for (let c = 0; c < NC; c++) if (!isPool[c] && c !== start && c !== exitCell && open[c].some((o) => !o)) valveCand.push(c);
    const valveCells = spread(valveCand, 5, [start, exitCell].concat(pools));
    const valves = valveCells.map((c, k) => {
      const ds = [0, 1, 2, 3].filter((d) => !open[c][d]), d = ds[(rnd() * ds.length) | 0], m = centre(c);
      const pos = [m[0] + DIRS[d][0] * (CW / 2 - T - 0.2), 1.05, m[2] + DIRS[d][1] * (CW / 2 - T - 0.2)];
      return { k, cell: c, pos, n: [-DIRS[d][0], 0, -DIRS[d][1]], r: 0.3 };
    });

    // ----- colliders: boxes for floors (pools are sunken), walls, pillars, arch tops
    const boxes = [];
    const addB = (min, max, kind = 'tile') => boxes.push({ min, max, kind });
    for (let c = 0; c < NC; c++) {
      const i = ci(c), j = cj(c), xa = X0 + i * CW, za = Z0 + j * CW, x1 = xa + CW, z1 = za + CW;
      addB([xa, -3, za], [x1, isPool[c] ? -DEEP : 0, z1], isPool[c] ? 'pool' : 'tile');
      if (isPool[c]) { // the pool's rim, so its edge is a step you climb out over
        for (const d of [0, 1, 2, 3]) {
          const nb = inb(i + DIRS[d][0], j + DIRS[d][1]) ? id(i + DIRS[d][0], j + DIRS[d][1]) : -1;
          if (nb >= 0 && isPool[nb]) continue;
          if (d === 0) addB([x1 - 0.12, -DEEP, za], [x1, 0, z1]); if (d === 1) addB([xa, -DEEP, za], [xa + 0.12, 0, z1]);
          if (d === 2) addB([xa, -DEEP, z1 - 0.12], [x1, 0, z1]); if (d === 3) addB([xa, -DEEP, za], [x1, 0, za + 0.12]);
        }
      }
      const wall = (min, max) => addB(min, max, 'tile');
      if (!open[c][0]) wall([x1 - T, -1, za - T], [x1 + T, HGT + 1, z1 + T]); else wall([x1 - T, 3.1, za], [x1 + T, HGT + 1, z1]);
      if (!open[c][2]) wall([xa - T, -1, z1 - T], [x1 + T, HGT + 1, z1 + T]); else wall([xa, 3.1, z1 - T], [x1, HGT + 1, z1 + T]);
      if (i === 0) wall([xa - T, -1, za - T], [xa + T, HGT + 1, z1 + T]);
      if (j === 0) wall([xa - T, -1, za - T], [x1 + T, HGT + 1, za + T]);
    }
    for (let j = 0; j <= GN; j++) for (let i = 0; i <= GN; i++) addB([X0 + i * CW - 0.32, -1, Z0 + j * CW - 0.32], [X0 + i * CW + 0.32, HGT + 1, Z0 + j * CW + 0.32]);
    const hash = Array.from({ length: (GN + 2) * (GN + 2) }, () => []);
    const hk = (i, j) => (M.clamp(j, -1, GN) + 1) * (GN + 2) + (M.clamp(i, -1, GN) + 1);
    boxes.forEach((b, bi) => {
      for (let i = Math.floor((b.min[0] - X0) / CW); i <= Math.floor((b.max[0] - X0) / CW); i++)
        for (let j = Math.floor((b.min[2] - Z0) / CW); j <= Math.floor((b.max[2] - Z0) / CW); j++) hash[hk(i, j)].push(bi);
    });
    const heightAt = (x, z) => (isPool[cellAt(x, z)] ? -DEEP : 0);
    const normalAt = (x, z, o = [0, 1, 0]) => M.set(o, 0, 1, 0);
    let stamp = 1; const marks = new Uint32Array(boxes.length);
    function penetration(p, r, out = { d: 0, n: [0, 1, 0], kind: '' }) {
      let best = 0;
      if (p[1] + r > HGT) { best = p[1] + r - HGT; M.set(out.n, 0, -1, 0); out.kind = 'tile'; }
      stamp++;
      const i0 = Math.floor((p[0] - r - X0) / CW), i1 = Math.floor((p[0] + r - X0) / CW), j0 = Math.floor((p[2] - r - Z0) / CW), j1 = Math.floor((p[2] + r - Z0) / CW);
      for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) {
        for (const bi of hash[hk(i, j)]) {
          if (marks[bi] === stamp) continue; marks[bi] = stamp;
          const b = boxes[bi];
          if (p[0] + r < b.min[0] || p[0] - r > b.max[0] || p[1] + r < b.min[1] || p[1] - r > b.max[1] || p[2] + r < b.min[2] || p[2] - r > b.max[2]) continue;
          const qx = M.clamp(p[0], b.min[0], b.max[0]), qy = M.clamp(p[1], b.min[1], b.max[1]), qz = M.clamp(p[2], b.min[2], b.max[2]);
          const dx = p[0] - qx, dy = p[1] - qy, dz = p[2] - qz, dist = Math.hypot(dx, dy, dz);
          let d, nx, ny, nz;
          if (dist > 1e-6) { d = r - dist; nx = dx / dist; ny = dy / dist; nz = dz / dist; }
          else {
            const f = [p[0] - b.min[0], b.max[0] - p[0], p[1] - b.min[1], b.max[1] - p[1], p[2] - b.min[2], b.max[2] - p[2]], mn = Math.min(...f), k = f.indexOf(mn);
            d = r + mn; nx = k === 0 ? -1 : k === 1 ? 1 : 0; ny = k === 2 ? -1 : k === 3 ? 1 : 0; nz = k === 4 ? -1 : k === 5 ? 1 : 0;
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
    function route(from, to) {
      const s = cellAt(from[0], from[2]), dst = cellAt(to[0], to[2]);
      const inCell = (c, p) => { const m = centre(c), h = CW / 2 - 0.7; return [M.clamp(p[0], m[0] - h, m[0] + h), from[1], M.clamp(p[2], m[2] - h, m[2] + h)]; };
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
    function spawnSpots(heads) {
      const ds = heads.map((h) => bfs(cellAt(h[0], h[2])).dist), out = [];
      for (let c = 0; c < NC; c++) { if (isPool[c]) continue; const m = Math.min(...ds.map((d) => (d[c] < 0 ? 99 : d[c]))); if (m >= 4) out.push(centre(c, 0.8)); }
      if (!out.length) for (let c = 0; c < NC; c++) if (!isPool[c]) out.push(centre(c, 0.8));
      return out;
    }
    // a random dry spot (for things that wander)
    const dryCells = []; for (let c = 0; c < NC; c++) if (!isPool[c]) dryCells.push(c);
    const randomSpot = (r) => { const c = dryCells[((r ? r() : Math.random()) * dryCells.length) | 0], m = centre(c); return [m[0] + ((r ? r() : Math.random()) - 0.5) * 2, 0, m[2] + ((r ? r() : Math.random()) - 0.5) * 2]; };

    // ----- doors and the bucket
    const sc = centre(start), ec = centre(exitCell);
    const entry = { pos: [X0 + T + 0.02, 0, sc[2]], fwd: [1, 0, 0], w: 1.15, h: 2.2, solid: true };
    const shut = [0, 1, 2, 3].filter((d) => !open[exitCell][d]);
    const ed = shut.length ? shut[0] : 0;
    const door = { pos: [ec[0] + DIRS[ed][0] * (CW / 2 - T - 0.02), 0, ec[2] + DIRS[ed][1] * (CW / 2 - T - 0.02)], fwd: [-DIRS[ed][0], 0, -DIRS[ed][1]], w: 1.15, h: 2.2, solid: true };
    const dright = [door.fwd[2], 0, -door.fwd[0]];
    door.text = { pos: M.add(door.pos, [door.fwd[0] * 0.07, door.h + 0.95, door.fwd[2] * 0.07]), right: dright, up: [0, 1, 0], w: 1.6, h: 0.55 };
    door.text2 = { pos: M.add(door.pos, [door.fwd[0] * 0.07, door.h + 0.4, door.fwd[2] * 0.07]), right: dright, up: [0, 1, 0], w: 1.3, h: 0.5 };
    const bucket = { pos: [door.pos[0] + door.fwd[0] * 1.1 + dright[0] * 1.15, 0, door.pos[2] + door.fwd[2] * 1.1 + dright[2] * 1.15], r: 0.24, h: 0.42 };
    addB([bucket.pos[0] - 0.22, -1, bucket.pos[2] - 0.22], [bucket.pos[0] + 0.22, 0.38, bucket.pos[2] + 0.22]);
    boxes.forEach((b, bi) => { /* the bucket box was added last: index it */ if (bi === boxes.length - 1) { for (let i = Math.floor((b.min[0] - X0) / CW); i <= Math.floor((b.max[0] - X0) / CW); i++) for (let j = Math.floor((b.min[2] - Z0) / CW); j <= Math.floor((b.max[2] - Z0) / CW); j++) hash[hk(i, j)].push(bi); } });

    // fish: which pools they live in (one each; the extra pikes are just there to bite)
    const fishPools = spread(pools.slice(), 3, [start]);
    const fish = [
      { k: 0, kind: 'clown', name: 'Clownfish', pool: fishPools[0] },
      { k: 1, kind: 'octo', name: 'Octopus', pool: fishPools[1] },
      { k: 2, kind: 'pike', name: 'Pike', pool: fishPools[2] },
    ];
    const wildPikes = pools.filter((c) => !fishPools.includes(c)).slice(0, 2).map((c, k) => ({ k: 3 + k, kind: 'pike', wild: true, pool: c }));
    const poolInfo = (c) => { const m = centre(c); return { c, x0: m[0] - CW / 2 + 0.35, x1: m[0] + CW / 2 - 0.35, z0: m[2] - CW / 2 + 0.35, z1: m[2] + CW / 2 - 0.35, y0: -DEEP + 0.18, y1: WATER - 0.12 }; };

    // ----- meshes (chunked so far rooms can be skipped), with soft baked light
    const CH = 4, NCH = Math.ceil(GN / CH), chunks = [];
    for (let b = 0; b < NCH; b++) for (let a = 0; a < NCH; a++) chunks.push({ floor: new V.Builder(), wall: new V.Builder(), pool: new V.Builder(), ceil: new V.Builder(), lamp: new V.Builder(), centre: [X0 + (a + 0.5) * CH * CW, HGT / 2, Z0 + (b + 0.5) * CH * CW], radius: CH * CW * 0.75 });
    const chunkOf = (i, j) => chunks[Math.min(NCH - 1, (j / CH) | 0) * NCH + Math.min(NCH - 1, (i / CH) | 0)];
    const stain = V.makeNoise(seed + 9);
    const light = (p) => {
      // flat bright light, a little darker low down and in corners, a faint sickly tint in places
      const ao = 0.78 + 0.22 * M.smooth(-1, 1.6, p[1]), n = stain(p[0] * 0.21 + p[1] * 0.1, p[2] * 0.21);
      const k = ao * (0.92 + 0.1 * n);
      return [k * 0.98, k * (1.0 + 0.02 * n), k * (0.97 + 0.04 * n)];
    };
    function panel(B, o, u, v, nu, nv, n, uvU, uvV, col) {
      const base = B.vc;
      for (let b = 0; b <= nv; b++) for (let a = 0; a <= nu; a++) {
        const p = [o[0] + u[0] * a / nu + v[0] * b / nv, o[1] + u[1] * a / nu + v[1] * b / nv, o[2] + u[2] * a / nu + v[2] * b / nv];
        const l = light(p); B.vert(p, n, uvU(p), uvV(p), col ? [l[0] * col[0], l[1] * col[1], l[2] * col[2]] : l);
      }
      const cr = M.cross(u, v), front = cr[0] * n[0] + cr[1] * n[1] + cr[2] * n[2] > 0;
      for (let b = 0; b < nv; b++) for (let a = 0; a < nu; a++) { const i = base + b * (nu + 1) + a; if (front) { B.tri(i, i + 1, i + nu + 2); B.tri(i, i + nu + 2, i + nu + 1); } else { B.tri(i, i + nu + 2, i + 1); B.tri(i, i + nu + 1, i + nu + 2); } }
    }
    const fu = (p) => p[0], fv = (p) => p[2], wv = (p) => -p[1];
    const waters = [];
    for (let c = 0; c < NC; c++) {
      const i = ci(c), j = cj(c), xa = X0 + i * CW, za = Z0 + j * CW, x1 = xa + CW, z1 = za + CW, K = chunkOf(i, j);
      if (!isPool[c]) panel(K.floor, [xa, 0, za], [CW, 0, 0], [0, 0, CW], 4, 4, [0, 1, 0], fu, fv);
      else {
        panel(K.pool, [xa, -DEEP, za], [CW, 0, 0], [0, 0, CW], 4, 4, [0, 1, 0], fu, fv, [0.85, 0.97, 1.05]);
        // basin sides
        for (const d of [0, 1, 2, 3]) {
          const nb = inb(i + DIRS[d][0], j + DIRS[d][1]) ? id(i + DIRS[d][0], j + DIRS[d][1]) : -1;
          if (nb >= 0 && isPool[nb]) continue;
          if (d === 0) panel(K.pool, [x1 - 0.12, -DEEP, z1], [0, 0, -CW], [0, DEEP, 0], 4, 1, [-1, 0, 0], (p) => p[2], wv, [0.85, 0.97, 1.05]);
          if (d === 1) panel(K.pool, [xa + 0.12, -DEEP, za], [0, 0, CW], [0, DEEP, 0], 4, 1, [1, 0, 0], (p) => p[2], wv, [0.85, 0.97, 1.05]);
          if (d === 2) panel(K.pool, [xa, -DEEP, z1 - 0.12], [CW, 0, 0], [0, DEEP, 0], 4, 1, [0, 0, -1], fu, wv, [0.85, 0.97, 1.05]);
          if (d === 3) panel(K.pool, [x1, -DEEP, za + 0.12], [-CW, 0, 0], [0, DEEP, 0], 4, 1, [0, 0, 1], fu, wv, [0.85, 0.97, 1.05]);
        }
        waters.push({ pos: [xa + CW / 2, WATER, za + CW / 2], w: CW, h: CW });
      }
      panel(K.ceil, [xa, HGT, z1], [CW, 0, 0], [0, 0, -CW], 2, 2, [0, -1, 0], fu, fv);
      V.addBox(K.lamp, [xa + CW / 2, HGT - 0.02, za + CW / 2], [0.7, 0.02, 0.7], [0, 0, 0, 1], [1, 1, 1], 1);
      // walls (closed sides) and arch tops (open sides), each cell drawing its own inside faces
      const sp = CW - 2 * T;
      const face = (d, y0, y1) => {
        const h = y1 - y0;
        if (d === 0) panel(K.wall, [x1 - T, y0, z1 - T], [0, 0, -sp], [0, h, 0], 4, 3, [-1, 0, 0], (p) => p[2], wv);
        if (d === 1) panel(K.wall, [xa + T, y0, za + T], [0, 0, sp], [0, h, 0], 4, 3, [1, 0, 0], (p) => p[2], wv);
        if (d === 2) panel(K.wall, [xa + T, y0, z1 - T], [sp, 0, 0], [0, h, 0], 4, 3, [0, 0, -1], fu, wv);
        if (d === 3) panel(K.wall, [x1 - T, y0, za + T], [-sp, 0, 0], [0, h, 0], 4, 3, [0, 0, 1], fu, wv);
      };
      for (const d of [0, 1, 2, 3]) {
        if (!open[c][d]) face(d, isPool[c] ? -DEEP : 0, HGT);
        else {
          face(d, 3.1, HGT);
          // the underside of the arch
          const y = 3.1;
          if (d === 0) panel(K.wall, [x1 - T, y, za + T], [0, 0, sp], [T * 2, 0, 0], 2, 1, [0, -1, 0], (p) => p[2], (p) => p[0]);
          if (d === 2) panel(K.wall, [xa + T, y, z1 - T], [sp, 0, 0], [0, 0, T * 2], 2, 1, [0, -1, 0], fu, (p) => p[2]);
        }
      }
    }
    // pillars at every corner
    for (let j = 0; j <= GN; j++) for (let i = 0; i <= GN; i++) {
      const x = X0 + i * CW, z = Z0 + j * CW, K = chunkOf(M.clamp(i, 0, GN - 1), M.clamp(j, 0, GN - 1));
      V.addBox(K.wall, [x, HGT / 2 - 0.5, z], [0.32, HGT / 2 + 0.5, 0.32], [0, 0, 0, 1], light([x, 1.5, z]), 1);
    }
    const Door = new V.Builder();
    for (const d of [entry, door]) V.addDoor(Door, Door, d, [0.75, 0.75, 0.72], true, [0.95, 0.95, 0.92]);

    return {
      level: 3, seed, GN, CW, HGT, DEEP, WATER, WALL: 1e9, heightAt, normalAt, penetration, pushOut, sphereCast, route, spawnSpots, cellAt, randomSpot, isPoolAt: (x, z) => !!isPool[cellAt(x, z)],
      spawn: [sc[0] - CW / 2 + 1.1, 0, sc[2]], spawnYaw: -Math.PI / 2, caps: [], trees: [], boxes,
      door, entry, valves, bucket, fish, wildPikes, pools, poolInfo, waters, exitCell, start,
      meshes: { door: Door.done(), chunks: chunks.map((k) => ({ centre: k.centre, radius: k.radius, floor: k.floor.done(), wall: k.wall.done(), pool: k.pool.done(), ceil: k.ceil.done(), lamp: k.lamp.done() })) },
    };
  }


  // ---------- models: a valve wheel, a bucket and the three fish (vertex coloured, low poly)
  function poolModels() {
    const out = {};
    // valve: wheel in the XY plane facing +Z, its stem going back into the wall (-Z)
    {
      const B = new V.Builder(), R = 0.3, red = [1, 1, 1];
      for (let k = 0; k < 14; k++) { const a = (k / 14) * Math.PI * 2; V.addBox(B, [Math.cos(a) * R, Math.sin(a) * R, 0], [0.072, 0.024, 0.026], M.qaxis([0, 0, 1], a + Math.PI / 2), red, 1); }
      for (let k = 0; k < 4; k++) { const a = (k / 4) * Math.PI * 2 + 0.4; V.addBox(B, [Math.cos(a) * R / 2, Math.sin(a) * R / 2, 0], [R / 2, 0.018, 0.016], M.qaxis([0, 0, 1], a), red, 1); }
      V.addBox(B, [0, 0, 0.01], [0.05, 0.05, 0.04], [0, 0, 0, 1], red, 1);
      V.addCylinder(B, [0, 0, -0.22], [0, 0, 0], 0.03, 0.03, 8, [0.45, 0.45, 0.45], 1, 1);
      V.addCylinder(B, [0, 0, -0.25], [0, 0, -0.2], 0.1, 0.1, 10, [0.5, 0.5, 0.5], 1, 1);
      out.valve = B.done();
    }
    // bucket: a tapered pail, open at the top, with a wire handle
    {
      const B = new V.Builder(), sides = 14, r0 = 0.19, r1 = 0.245, h = 0.42;
      for (let k = 0; k <= sides; k++) {
        const a = (k / sides) * Math.PI * 2, c = Math.cos(a), s = Math.sin(a), ring = (k % 2 ? 0.92 : 1);
        B.vert([c * r0, 0, s * r0], [c, -0.1, s], k / sides, 1, [0.62 * ring, 0.63 * ring, 0.6 * ring]);
        B.vert([c * r1, h, s * r1], [c, -0.1, s], k / sides, 0, [0.72 * ring, 0.73 * ring, 0.7 * ring]);
      }
      for (let k = 0; k < sides; k++) { const i = k * 2; B.tri(i, i + 1, i + 3); B.tri(i, i + 3, i + 2); }
      const cbase = B.vc; B.vert([0, 0.01, 0], [0, 1, 0], 0.5, 0.5, [0.35, 0.36, 0.34]);
      for (let k = 0; k <= sides; k++) { const a = (k / sides) * Math.PI * 2; B.vert([Math.cos(a) * r0, 0.01, Math.sin(a) * r0], [0, 1, 0], 0.5, 0.5, [0.35, 0.36, 0.34]); }
      for (let k = 0; k < sides; k++) B.tri(cbase, cbase + 1 + k, cbase + 2 + k);
      // rim and handle
      for (let k = 0; k < sides; k++) { const a = ((k + 0.5) / sides) * Math.PI * 2; V.addBox(B, [Math.cos(a) * r1, h, Math.sin(a) * r1], [0.012, 0.012, 0.058], M.qyaw(-a), [0.5, 0.5, 0.48], 1); }
      for (let k = 0; k <= 8; k++) { const a = (k / 8) * Math.PI; V.addBox(B, [Math.cos(a) * r1, h + Math.sin(a) * 0.2, 0], [0.008, 0.008, 0.008], [0, 0, 0, 1], [0.3, 0.3, 0.3], 1); }
      out.bucket = B.done();
    }
    // a body of revolution along +Z (head forward), flattened sideways
    const lathe = (B, prof, sides, sx, sy, colAt) => {
      const base = B.vc;
      for (let r = 0; r < prof.length; r++) {
        const [z, rad] = prof[r];
        for (let k = 0; k <= sides; k++) {
          const a = (k / sides) * Math.PI * 2, c = Math.cos(a), s = Math.sin(a);
          B.vert([c * rad * sx, s * rad * sy, z], M.norm([c / sx, s / sy, 0.0001]), k / sides, r / prof.length, colAt(z, s));
        }
      }
      for (let r = 0; r < prof.length - 1; r++) for (let k = 0; k < sides; k++) { const i = base + r * (sides + 1) + k, j = i + sides + 1; B.tri(i, i + 1, j + 1); B.tri(i, j + 1, j); }
    };
    const fin = (B, pts, col) => { const n = M.norm(M.cross(M.sub(pts[1], pts[0]), M.sub(pts[2], pts[0]))), b = B.vc; for (const p of pts) B.vert(p, n, 0, 0, col); B.tri(b, b + 1, b + 2); };
    // clownfish
    {
      const B = new V.Builder(), O = [1, 0.42, 0.04], W = [0.97, 0.96, 0.92], K = [0.08, 0.06, 0.05];
      const band = (z) => { for (const c of [0.075, 0.0, -0.075]) { const d = Math.abs(z - c); if (d < 0.014) return W; if (d < 0.019) return K; } return O; };
      lathe(B, [[0.13, 0.0], [0.12, 0.03], [0.09, 0.055], [0.05, 0.068], [0.0, 0.07], [-0.05, 0.062], [-0.09, 0.045], [-0.12, 0.022], [-0.13, 0.01]], 10, 0.55, 1.15, (z) => band(z));
      fin(B, [[0, 0, -0.12], [0, 0.07, -0.2], [0, -0.07, -0.2]], O); fin(B, [[0, 0.07, -0.2], [0, 0.075, -0.205], [0, -0.07, -0.2]], K);
      fin(B, [[0, 0.075, 0.05], [0, 0.11, -0.02], [0, 0.065, -0.08]], O);
      fin(B, [[0.03, -0.02, 0.05], [0.07, -0.05, 0.02], [0.03, -0.03, 0.0]], O); fin(B, [[-0.03, -0.02, 0.05], [-0.07, -0.05, 0.02], [-0.03, -0.03, 0.0]], O);
      for (const sx of [-1, 1]) V.addBox(B, [sx * 0.032, 0.022, 0.095], [0.006, 0.009, 0.009], [0, 0, 0, 1], K, 1);
      out.clown = B.done();
    }
    // octopus: a soft head and eight curling arms
    {
      const B = new V.Builder(), C = [0.72, 0.22, 0.38], D = [0.55, 0.14, 0.28];
      const head = new V.Builder();
      lathe(B, [[0.2, 0.0], [0.19, 0.04], [0.16, 0.07], [0.12, 0.085], [0.08, 0.08], [0.05, 0.06], [0.03, 0.04]], 10, 1, 1, (z) => (z > 0.15 ? D : C));
      // the lathe runs along Z: turn it upright afterwards by building arms in the same frame (Z = up)
      for (let k = 0; k < 8; k++) {
        const a = (k / 8) * Math.PI * 2 + 0.2, c = Math.cos(a), s = Math.sin(a), curl = 0.5 + ((k * 37) % 5) * 0.12;
        const pts = [[c * 0.04, s * 0.04, 0.04], [c * 0.11, s * 0.11, 0.0], [c * 0.19, s * 0.19, -0.01], [c * (0.24 + 0.02 * curl), s * (0.24 + 0.02 * curl), 0.02 + 0.03 * curl], [c * 0.25, s * 0.25, 0.07 * curl]];
        for (let i = 0; i < pts.length - 1; i++) V.addCylinder(B, pts[i], pts[i + 1], 0.022 * (1 - i * 0.22), 0.022 * (1 - (i + 1) * 0.22) + 0.002, 5, i % 2 ? C : D, 1, 1);
      }
      for (const sx of [-1, 1]) { V.addBox(B, [sx * 0.045, -0.07, 0.1], [0.014, 0.008, 0.014], [0, 0, 0, 1], [0.95, 0.9, 0.7], 1); V.addBox(B, [sx * 0.045, -0.078, 0.1], [0.007, 0.004, 0.008], [0, 0, 0, 1], [0.03, 0.03, 0.03], 1); }
      // Z-up -> Y-up
      const d = B.done(), q = M.qaxis([1, 0, 0], -Math.PI / 2);
      for (let i = 0; i < d.pos.length; i += 3) { const p = M.qrot(q, [d.pos[i], d.pos[i + 1], d.pos[i + 2]]), n = M.qrot(q, [d.nrm[i], d.nrm[i + 1], d.nrm[i + 2]]); d.pos.set(p, i); d.nrm.set(n, i); }
      out.octo = d;
    }
    // pike: long, olive, spotted, a duck-bill snout full of teeth
    {
      const B = new V.Builder(), r = M.rng(77);
      const col = (z, s) => { const top = s > 0.2, spot = r() < 0.18 && s > -0.5; return top ? (spot ? [0.62, 0.62, 0.32] : [0.26, 0.34, 0.16]) : s < -0.5 ? [0.78, 0.76, 0.6] : (spot ? [0.7, 0.68, 0.38] : [0.4, 0.46, 0.22]); };
      lathe(B, [[0.4, 0.0], [0.37, 0.018], [0.31, 0.03], [0.24, 0.045], [0.14, 0.06], [0.0, 0.065], [-0.14, 0.058], [-0.24, 0.042], [-0.31, 0.024], [-0.34, 0.016]], 9, 0.62, 1.05, col);
      const F = [0.36, 0.3, 0.14];
      fin(B, [[0, 0, -0.32], [0, 0.11, -0.45], [0, 0.01, -0.4]], F); fin(B, [[0, 0, -0.32], [0, -0.11, -0.45], [0, -0.01, -0.4]], F);
      fin(B, [[0, 0.055, -0.15], [0, 0.11, -0.22], [0, 0.04, -0.28]], F); fin(B, [[0, -0.05, -0.15], [0, -0.1, -0.22], [0, -0.035, -0.27]], F);
      // open jaw with teeth
      fin(B, [[0.012, -0.02, 0.38], [0.012, -0.055, 0.22], [0.012, -0.03, 0.2]], [0.55, 0.2, 0.18]); fin(B, [[-0.012, -0.02, 0.38], [-0.012, -0.03, 0.2], [-0.012, -0.055, 0.22]], [0.55, 0.2, 0.18]);
      for (let k = 0; k < 7; k++) { const z = 0.37 - k * 0.022; for (const sx of [-1, 1]) fin(B, [[sx * 0.014, -0.012, z], [sx * 0.014, -0.012, z - 0.012], [sx * 0.013, -0.03, z - 0.006]], [0.95, 0.95, 0.88]); }
      for (const sx of [-1, 1]) V.addBox(B, [sx * 0.03, 0.02, 0.26], [0.006, 0.01, 0.01], [0, 0, 0, 1], [0.9, 0.75, 0.2], 1);
      out.pike = B.done();
    }
    return out;
  }
  V.poolModels = poolModels;
  V.buildPoolrooms = buildPoolrooms;
})(globalThis.V || (globalThis.V = {}));
