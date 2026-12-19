// Vorm - the computer by spawn, Gorilla Tag style: press the keys with your hands to type a room
// code and join it, change your name, or turn your voice chat microphone on and off.
(function (V) {
  'use strict';
  const M = V.m;
  const ROWS = ['1234567890', 'QWERTYUIOP', 'ASDFGHJKL', 'ZXCVBNM'];
  const SIDE = [['ROOM', 'NAME'], ['COLOR', 'MIC']]; // two small keys per row, then a big ENTER
  const KW = 20, KH = 23; // keyboard texture: 10 keys of 20 px (1.0 m) + a 80 px column (0.4 m); 4 rows

  class Computer {
    constructor(app) {
      this.app = app; this.c = app.worlds[1].computer;
      this.mode = 'room'; this.buf = ''; this.msg = ''; this.msgUntil = 0; this.flash = null; this.lastPress = [0, 0];
      this.scr = V.canvas(160, 100); this.kb = V.canvas(280, 92);
      const g = app.gfx, o = { nearest: true, clamp: true, mips: false };
      this.texS = g.texture(this.scr, o); this.texK = g.texture(this.kb, o);
      this.mS = M.m4compose(this.c.screen.pos, [0, 0, 0, 1], [this.c.screen.w, this.c.screen.h, 1], new Float32Array(16));
      this.mK = M.m4compose(this.c.board.pos, M.qaxis([1, 0, 0], -Math.PI / 2), [this.c.board.w, this.c.board.h, 1], new Float32Array(16));
      this.drawKeys(); this.drawScreen(0); this.nextDraw = 0;
    }
    // which key is under a hand that just touched the keyboard
    keyAt(p) {
      const k = this.c.keys, lx = p[0] - k.x0, lz = p[2] - k.z0;
      if (lx < 0 || lx > k.w || lz < 0 || lz > k.d) return null;
      const row = Math.min(3, Math.floor((lz / k.d) * 4));
      if (lx >= 1.0) return row >= 2 ? 'ENTER' : SIDE[row][lx < 1.2 ? 0 : 1];
      const col = Math.min(9, Math.floor(lx / 0.1));
      if (row === 3 && col >= 7) return 'DEL';
      return ROWS[row][col] || null;
    }
    say(t, now) { this.msg = t; this.msgUntil = now + 4000; }
    press(key, now, hand, pos) {
      const A = this.app, S = A.S;
      this.flash = { key, until: now + 170 }; this.drawKeys();
      if (A.sound) A.sound.playAt('key', pos || this.c.keys.centre || this.c.centre, 0.9, 0.95 + Math.random() * 0.1);
      A.buzz(hand, 0.5, 30);
      if (key === 'ROOM') { this.mode = 'room'; this.buf = ''; }
      else if (key === 'NAME') { this.mode = 'name'; this.buf = ''; }
      else if (key === 'COLOR') { this.mode = 'color'; this.buf = ''; this.chan = this.chan || 0; }
      else if (this.mode === 'color' && (key === 'R' || key === 'G' || key === 'B')) this.chan = 'RGB'.indexOf(key);
      else if (this.mode === 'color' && /^[0-9]$/.test(key)) { const c = S.color.slice(); c[this.chan || 0] = +key; A.setColor(c); if (A.badge) A.badge('color'); }
      else if (this.mode === 'color' && key === 'ENTER') this.say('COLOUR SAVED', now);
      else if (key === 'MIC') { A.setMic(S.mic === false); this.say('VOICE CHAT MIC ' + (S.mic === false ? 'OFF' : 'ON'), now); }
      else if (key === 'DEL') this.buf = this.buf.slice(0, -1);
      else if (key === 'ENTER') {
        if (!this.buf) this.say(this.mode === 'room' ? 'TYPE A CODE FIRST' : 'TYPE A NAME FIRST', now);
        else if (this.mode === 'room') { const r = V.cleanRoom(this.buf); A.joinRoom(r); this.say('JOINING ROOM ' + r.toUpperCase(), now); this.buf = ''; }
        else { A.setName(this.buf); this.say('NAME SET: ' + this.buf, now); this.buf = ''; }
      } else if (this.buf.length < 12) this.buf += key;
      this.drawScreen(now);
    }
    // called every frame with the hand taps of that frame
    update(now, taps) {
      for (const tp of taps) {
        if (tp.kind !== 'keys') continue;
        const key = this.keyAt(tp.pos);
        if (key && now - this.lastPress[tp.hand] > 180) { this.lastPress[tp.hand] = now; this.press(key, now, tp.hand, tp.pos); }
      }
      if (this.flash && now > this.flash.until) { this.flash = null; this.drawKeys(); }
      if (now > this.nextDraw) { this.nextDraw = now + 500; this.drawScreen(now); }
    }
    netLine() {
      const n = this.app.net; if (!n) return 'STARTING...';
      const i = n.info(), st = (n.statusText || '').toUpperCase();
      if (i.mode === 'relay') {
        if (!i.peers) return 'ONLINE - WAITING FOR PLAYERS';
        const relay = i.peers - i.direct;
        return 'ONLINE: ' + (i.direct ? i.direct + ' DIRECT' : '') + (i.direct && relay ? ', ' : '') + (relay ? relay + ' VIA RELAY' : '');
      }
      if (i.mode === 'peerjs') return 'PEERJS: ' + st;
      if (i.mode === 'room') return 'LIVE ROOM (NO VOICE HERE)';
      return st || 'OFFLINE';
    }
    drawScreen(now) {
      const A = this.app, S = A.S, x = this.scr.getContext('2d'), n = A.net ? A.net.players : 1;
      x.fillStyle = '#050805'; x.fillRect(0, 0, 160, 100);
      x.font = '8px monospace'; x.textBaseline = 'top';
      const line = (t, y, col) => { x.fillStyle = col || '#6fe36f'; x.fillText(String(t).slice(0, 32), 4, y); };
      line('VORM COMPUTER', 3, '#bfffbf');
      line('ROOM: ' + S.room.toUpperCase() + '  ' + n + (n === 1 ? ' PLAYER' : ' PLAYERS'), 14);
      line(this.netLine(), 24);
      const vs = A.ears && A.ears.stream ? (S.mic === false ? 'OFF' : 'ON') : 'NO MIC';
      line('VOICE CHAT: ' + vs, 34);
      x.fillStyle = '#2f6f2f'; x.fillRect(4, 45, 152, 1);
      if (this.mode === 'color') {
        const c = S.color, ch = this.chan || 0;
        line('COLOUR: PRESS R, G OR B', 49, '#bfffbf');
        x.font = '8px monospace';
        ['R', 'G', 'B'].forEach((k, i) => { x.fillStyle = i === ch ? '#ffffff' : '#6fe36f'; x.fillText((i === ch ? '>' : ' ') + k + ':' + c[i], 4 + i * 34, 59); });
        x.fillStyle = A.colorHex(c); x.fillRect(110, 57, 40, 11); x.strokeStyle = '#6fe36f'; x.strokeRect(110.5, 57.5, 39, 10);
        line('THEN A NUMBER 0-9', 70);
      } else {
        line(this.mode === 'room' ? 'TYPE A ROOM CODE:' : 'TYPE YOUR NAME:', 49, '#bfffbf');
        line('> ' + this.buf + (Math.floor(now / 500) % 2 ? '_' : ' '), 59, '#ffffff');
        line('ENTER: OK   DEL: BACK', 70);
      }
      if (now < this.msgUntil) line(this.msg, 80, '#ffe680');
      else line('NAME: ' + S.name, 80);
      line('ROOM NAME COLOR MIC: SIDE', 90, '#3f9f3f');
      A.gfx.updateTexture(this.texS, this.scr);
    }
    drawKeys() {
      const x = this.kb.getContext('2d');
      x.fillStyle = '#2a2622'; x.fillRect(0, 0, 280, 92);
      x.textAlign = 'center'; x.textBaseline = 'middle';
      const key = (label, cx, cy, w, h) => {
        const lit = this.flash && this.flash.key === label;
        const on = (label === 'ROOM' && this.mode === 'room') || (label === 'NAME' && this.mode === 'name') || (label === 'COLOR' && this.mode === 'color') || (label === 'MIC' && this.app.S.mic !== false);
        x.fillStyle = lit ? '#fff3a0' : on ? '#9fd59f' : '#b9b2a2'; x.fillRect(cx + 1, cy + 1, w - 2, h - 2);
        x.fillStyle = 'rgba(0,0,0,0.25)'; x.fillRect(cx + 1, cy + h - 4, w - 2, 3);
        x.fillStyle = '#1b1814'; x.font = (label.length > 3 ? 'bold 8px' : label.length > 1 ? 'bold 9px' : 'bold 12px') + ' monospace';
        x.fillText(label, cx + w / 2, cy + h / 2);
      };
      ROWS.forEach((r, j) => { for (let i = 0; i < r.length; i++) key(r[i], i * KW, j * KH, KW, KH); });
      key('DEL', 7 * KW, 3 * KH, 3 * KW, KH);
      SIDE.forEach((r, j) => { key(r[0], 200, j * KH, 40, KH); key(r[1], 240, j * KH, 40, KH); });
      key('ENTER', 200, 2 * KH, 80, 2 * KH);
      this.app.gfx.updateTexture(this.texK, this.kb);
    }
    panels() {
      return [{ model: this.mS, tex: this.texS, tint: [1, 1, 1], unlit: 1 }, { model: this.mK, tex: this.texK, tint: [1, 1, 1], unlit: 0.5 }];
    }
  }

  // ---------- the badge board next to spawn: what you have done (kept on this headset)
  const BADGES = [
    ['door', 'THROUGH THE DOOR'], ['dreidels', 'ALL 8 DREIDELS'], ['valves', 'ALL 5 VALVES'], ['fish', 'FISH IN THE BUCKET'], ['poolrooms', 'LEFT THE POOLROOMS'],
    ['talk', 'TALKED TO IT'], ['walk', 'WENT FOR A WALK'], ['survive', 'SAW IT AND LIVED'], ['died', 'TY UMER'], ['died10', 'DIED 10 TIMES'],
    ['blood', 'BLOOD CAME FOR YOU'], ['siphus', 'TOUCHED SIPHUS'], ['bitten', 'BITTEN BY A PIKE'], ['gray', 'EVERYONE LOOKED'], ['blackout', 'LIGHTS OUT'],
    ['friends', 'NOT ALONE'], ['color', 'NEW COLOURS'], ['copy', 'MET YOURSELF'],
  ];
  class BadgeBoard {
    constructor(app) {
      this.app = app; this.b = app.worlds[1].board;
      try { this.got = new Set(JSON.parse(localStorage.getItem('vorm.badges') || '[]')); } catch (e) { this.got = new Set(); }
      this.cv = V.canvas(192, 128);
      this.tex = app.gfx.texture(this.cv, { nearest: true, clamp: true, mips: false });
      this.model = M.m4compose(this.b.pos, [0, 0, 0, 1], [this.b.w, this.b.h, 1], new Float32Array(16));
      this.draw();
    }
    earn(id) {
      if (this.got.has(id) || !BADGES.some((b) => b[0] === id)) return;
      this.got.add(id);
      try { localStorage.setItem('vorm.badges', JSON.stringify([...this.got])); } catch (e) {}
      const b = BADGES.find((q) => q[0] === id);
      this.app.hud.say('BADGE: ' + b[1], 3200);
      this.draw();
    }
    draw() {
      const x = this.cv.getContext('2d');
      x.fillStyle = '#1d1712'; x.fillRect(0, 0, 192, 128);
      x.fillStyle = '#3a2e24'; x.fillRect(2, 2, 188, 124);
      x.font = 'bold 9px monospace'; x.textBaseline = 'top';
      x.fillStyle = '#e8d9a8'; x.fillText('BADGES  ' + this.got.size + '/' + BADGES.length, 6, 4);
      x.font = '6px monospace';
      BADGES.forEach(([id, name], i) => {
        const col = i < 9 ? 0 : 1, row = i < 9 ? i : i - 9, has = this.got.has(id), px = 5 + col * 94, py = 17 + row * 12;
        x.fillStyle = has ? '#f2c94c' : '#5a4c3e'; x.fillRect(px, py + 1, 7, 7);
        if (has) { x.fillStyle = '#1d1712'; x.fillRect(px + 2, py + 3, 3, 3); }
        x.fillStyle = has ? '#f4ead0' : '#7d6d5c'; x.fillText(name, px + 10, py + 1);
      });
      this.app.gfx.updateTexture(this.tex, this.cv);
    }
    panel() { return { model: this.model, tex: this.tex, tint: [1, 1, 1], unlit: 0.7 }; }
  }

  V.Computer = Computer;
  V.BadgeBoard = BadgeBoard;
})(globalThis.V || (globalThis.V = {}));
