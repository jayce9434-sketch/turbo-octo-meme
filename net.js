// Vorm - multiplayer and voice chat.
// On GitHub Pages (or any normal site):
//  1. Everyone in a room meets on free public relay servers (MQTT over secure WebSocket, two
//     different companies at once in case one is down or blocked). Movement always gets through
//     the relay, even on networks that block direct connections.
//  2. Through the relay, every pair of players also opens a direct WebRTC link: faster movement
//     and the voice chat. When a direct link works, the relay is no longer needed for that player.
//  3. If neither relay server can be reached, it falls back to the old PeerJS cloud introductions.
// Inside a Claude artifact (where WebRTC and outside servers are blocked) it uses the page's live
// room instead (movement only, no voice).
(function (V) {
  'use strict';
  const M = V.m;

  const SIGNAL = (globalThis.V && V.SIGNAL_URL) || 'wss://0.peerjs.com/peerjs';
  const BROKERS = (globalThis.V && V.RELAY_URLS) || ['wss://broker.emqx.io:8084/mqtt', 'wss://broker.hivemq.com:8884/mqtt'];
  const ICE = [
    { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] },
    { urls: ['turn:eu-0.turn.peerjs.com:3478', 'turn:us-0.turn.peerjs.com:3478'], username: 'peerjs', credential: 'peerjsp' },
  ];
  const MAX_PLAYERS = 10;
  const POSE_LEN = 29;
  // pose layout: head pos(3) quat(4), left grip pos(3) quat(4), right grip pos(3) quat(4), fingers(6), scale, flags
  const QUAT_AT = [3, 10, 17];
  const IS_QUAT = Array.from({ length: 29 }, (_, i) => QUAT_AT.some((q) => i >= q && i < q + 4));

  const rid = (n) => { const a = 'abcdefghijkmnopqrstuvwxyz23456789'; let s = ''; for (let i = 0; i < n; i++) s += a[(Math.random() * a.length) | 0]; return s; };
  const cleanRoom = (r) => (String(r || 'vorm').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 16) || 'vorm');
  const now = () => performance.now();

  // ---------- remote player store with interpolation
  class Remote {
    constructor(id) { this.id = id; this.snaps = []; this.name = '...'; this.color = '#d8d0c0'; this.offset = null; this.offs = []; this.last = now(); this.out = new Array(POSE_LEN).fill(0); }
    push(t, p, x) {
      const r = now();
      this.last = r;
      if (x && typeof x === 'object') { this.x = x; this.xt = r; this.xT = t; }
      if (!Array.isArray(p) || p.length < POSE_LEN || typeof t !== 'number') return;
      for (let i = 0; i < POSE_LEN; i++) if (typeof p[i] !== 'number' || !isFinite(p[i])) return;
      // estimate sender clock offset from the least-delayed recent packets
      this.offs.push(r - t); if (this.offs.length > 40) this.offs.shift();
      this.offset = Math.min(...this.offs);
      if (this.snaps.length && t <= this.snaps[this.snaps.length - 1].t) return; // stale / out of order
      this.snaps.push({ t, p: p.slice(0, POSE_LEN) }); if (this.snaps.length > 30) this.snaps.shift();
    }
    sample(delay = 110) {
      const s = this.snaps; if (!s.length || this.offset === null) return null;
      const t = now() - this.offset - delay;
      let a = s[0], b = s[s.length - 1];
      if (t <= a.t) return a.p;
      if (t >= b.t) return b.p; // hold the newest (no wild extrapolation)
      for (let i = s.length - 2; i >= 0; i--) if (s[i].t <= t) { a = s[i]; b = s[i + 1]; break; }
      const k = (t - a.t) / Math.max(1, b.t - a.t), o = this.out;
      for (let i = 0; i < POSE_LEN; i++) o[i] = a.p[i] + (b.p[i] - a.p[i]) * k;
      for (const qi of QUAT_AT) {
        const q = M.qslerp(a.p.slice(qi, qi + 4), b.p.slice(qi, qi + 4), k);
        o[qi] = q[0]; o[qi + 1] = q[1]; o[qi + 2] = q[2]; o[qi + 3] = q[3];
      }
      return o;
    }
  }

  // ---------- one registered name on the PeerJS signalling server
  class Signal {
    constructor(id, onMsg) { this.id = id; this.onMsg = onMsg; this.open = false; }
    connect() {
      return new Promise((resolve) => {
        let done = false;
        const fin = (v) => { if (!done) { done = true; resolve(v); } };
        let ws;
        try { ws = this.ws = new WebSocket(`${SIGNAL}?key=peerjs&id=${encodeURIComponent(this.id)}&token=${rid(12)}&version=1.5.4`); }
        catch (e) { fin('error'); return; }
        const to = setTimeout(() => { fin('timeout'); try { ws.close(); } catch (e) {} }, 9000);
        ws.onmessage = (ev) => {
          let m; try { m = JSON.parse(ev.data); } catch (e) { return; }
          if (m.type === 'OPEN') { this.open = true; clearTimeout(to); fin('open'); this.hb = setInterval(() => this.raw({ type: 'HEARTBEAT' }), 5000); }
          else if (m.type === 'ID-TAKEN') { clearTimeout(to); fin('taken'); }
          else if (m.type === 'ERROR') { clearTimeout(to); fin('error'); }
          else this.onMsg(m, this);
        };
        ws.onerror = () => { clearTimeout(to); fin('error'); };
        ws.onclose = () => { this.open = false; clearInterval(this.hb); clearTimeout(to); fin('closed'); if (this.onClose) this.onClose(); };
      });
    }
    raw(o) { if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify(o)); }
    send(type, dst, payload) { this.raw({ type, dst, payload }); }
    close() { this.closing = true; clearInterval(this.hb); try { this.ws && this.ws.close(); } catch (e) {} }
  }

  // ---------- voice: the microphone goes into every direct link, other people's voices come out
  function addMic(pc, net) {
    const s = net.micStream ? net.micStream() : null, tr = s && s.getAudioTracks ? s.getAudioTracks()[0] : null;
    if (tr) { const snd = pc.addTrack(tr, s); if (!net.micOn) try { snd.replaceTrack(null); } catch (e) {} }
    else { try { pc.addTransceiver('audio', { direction: 'recvonly' }); } catch (e) {} }
  }
  function setMicOn(pc, net, on) {
    const s = net.micStream ? net.micStream() : null, tr = s && s.getAudioTracks ? s.getAudioTracks()[0] : null;
    for (const snd of pc.getSenders()) if (!snd.track || snd.track.kind === 'audio') { try { snd.replaceTrack(on ? tr : null); } catch (e) {} }
  }

  // ---------- a tiny MQTT 3.1.1 client over WebSocket (publish/subscribe, QoS 0)
  const enc = new TextEncoder(), dec = new TextDecoder();
  const mstr = (s) => { const b = enc.encode(s); return [b.length >> 8, b.length & 255, ...b]; };
  const mlen = (n) => { const o = []; do { let d = n % 128; n = Math.floor(n / 128); if (n > 0) d |= 128; o.push(d); } while (n > 0); return o; };
  class MQTT {
    constructor(url, onMsg) { this.url = url; this.onMsg = onMsg; this.open = false; this.pid = 1; this.buf = new Uint8Array(0); }
    connect(clientId, will) {
      return new Promise((resolve) => {
        let done = false; const fin = (v) => { if (!done) { done = true; resolve(v); } };
        let ws;
        try { ws = this.ws = new WebSocket(this.url, ['mqtt']); ws.binaryType = 'arraybuffer'; } catch (e) { fin('error'); return; }
        const to = setTimeout(() => { fin('timeout'); try { ws.close(); } catch (e) {} }, 9000);
        ws.onopen = () => {
          const flags = 0x02 | (will ? 0x04 : 0);
          const vh = [...mstr('MQTT'), 4, flags, 0, 30];
          const pl = [...mstr(clientId)].concat(will ? [...mstr(will.topic), ...mstr(will.msg)] : []);
          this.raw(0x10, vh.concat(pl));
        };
        ws.onmessage = (ev) => {
          const d = new Uint8Array(ev.data), b = new Uint8Array(this.buf.length + d.length); b.set(this.buf); b.set(d, this.buf.length); this.buf = b;
          for (;;) {
            if (this.buf.length < 2) break;
            let len = 0, mul = 1, i = 1, byte;
            do { if (i >= this.buf.length) return; byte = this.buf[i++]; len += (byte & 127) * mul; mul *= 128; } while (byte & 128 && i < 5);
            if (this.buf.length < i + len) break;
            const type = this.buf[0] >> 4, flags = this.buf[0] & 15, p = this.buf.subarray(i, i + len);
            this.buf = this.buf.slice(i + len);
            if (type === 2) { clearTimeout(to); if (p[1] === 0) { this.open = true; this.ping = setInterval(() => this.raw(0xc0, []), 20000); fin('open'); } else fin('refused'); }
            else if (type === 3) {
              const tl = (p[0] << 8) | p[1], topic = dec.decode(p.subarray(2, 2 + tl));
              let off = 2 + tl; if ((flags >> 1) & 3) off += 2;
              try { this.onMsg(topic, dec.decode(p.subarray(off))); } catch (e) {}
            }
          }
        };
        ws.onerror = () => { clearTimeout(to); fin('error'); };
        ws.onclose = () => { const was = this.open; this.open = false; clearInterval(this.ping); clearTimeout(to); fin('closed'); if (was && this.onClose) this.onClose(); };
      });
    }
    raw(h, body) { if (!this.ws || this.ws.readyState !== 1) return; const a = new Uint8Array([h, ...mlen(body.length), ...body]); try { this.ws.send(a); } catch (e) {} }
    sub(topic) { const id = this.pid++ & 0xffff || 1; this.raw(0x82, [id >> 8, id & 255, ...mstr(topic), 0]); }
    pub(topic, text) {
      if (!this.open || this.ws.bufferedAmount > 64000) return;
      const t = mstr(topic), b = enc.encode(text), body = new Uint8Array(t.length + b.length); body.set(t); body.set(b, t.length);
      const head = [0x30, ...mlen(body.length)], a = new Uint8Array(head.length + body.length); a.set(head); a.set(body, head.length);
      try { this.ws.send(a); } catch (e) {}
    }
    close() { this.closing = true; clearInterval(this.ping); this.raw(0xe0, []); try { this.ws && this.ws.close(); } catch (e) {} }
  }

  // ---------- relay mesh: meet on the relay, move over it, and open direct links through it
  class RelayMesh {
    constructor(net) {
      this.net = net; this.mode = 'relay';
      this.room = cleanRoom(net.room);
      this.myId = 'vorm-' + this.room + '-' + rid(10);
      this.base = 'vormkord/v1/' + this.room;
      this.brokers = []; this.peers = new Map(); this.links = new Map(); this.mids = new Map();
      this.lastRelay = 0; this.lastHello = 0;
    }
    async start() {
      if (!self.WebSocket) return false;
      this.net.status('Connecting to the relay...');
      const will = { topic: this.base + '/hello', msg: JSON.stringify({ k: 'bye', id: this.myId }) };
      const tries = BROKERS.map((url) => {
        const m = new MQTT(url, (topic, text) => this.onRelay(topic, text));
        return m.connect('vorm' + rid(14), will).then((r) => { if (r === 'open') this.attach(m); else m.close(); return r; });
      });
      // as soon as one relay is up we are in; the other one joins when it answers
      await Promise.race([Promise.all(tries), new Promise((res) => { this.firstUp = res; })]);
      if (!this.brokers.length) return false;
      this.timer = setInterval(() => this.tick(), 500);
      this.bye = () => { this.pub('/hello', { k: 'bye', id: this.myId }); for (const l of this.links.values()) this.sendR(l, { k: 'bye' }); };
      addEventListener('pagehide', this.bye);
      return true;
    }
    attach(m) {
      if (this.stopped) { m.close(); return; }
      for (const t of ['/hello', '/p', '/to/' + this.myId]) m.sub(this.base + t);
      this.brokers.push(m);
      m.onClose = () => {
        this.brokers = this.brokers.filter((b) => b !== m);
        if (!this.stopped) setTimeout(() => { const n = new MQTT(m.url, (topic, text) => this.onRelay(topic, text)); n.connect('vorm' + rid(14), { topic: this.base + '/hello', msg: JSON.stringify({ k: 'bye', id: this.myId }) }).then((r) => { if (r === 'open') this.attach(n); else n.close(); }); }, 4000);
      };
      this.hello();
      if (this.firstUp) this.firstUp();
    }
    pub(topic, obj) { const s = JSON.stringify(obj); for (const b of this.brokers) b.pub(this.base + topic, s); }
    hello() { this.lastHello = now(); this.pub('/hello', { k: 'hello', id: this.myId, name: this.net.name, color: this.net.color }); }
    validId(id) { return typeof id === 'string' && id.length < 64 && id.startsWith('vorm-' + this.room + '-') && id !== this.myId; }
    onRelay(topic, text) {
      if (this.stopped) return;
      let m; try { m = JSON.parse(text); } catch (e) { return; }
      if (!m || typeof m !== 'object') return;
      if (topic.endsWith('/p')) { if (m.k === 'p' && this.validId(m.id) && this.touch(m.id)) this.net.pose(m.id, m.t, m.p, m.x); return; }
      if (topic.endsWith('/hello')) {
        if (!this.validId(m.id)) return;
        if (m.k === 'hello') this.touch(m.id, m.name, m.color);
        else if (m.k === 'bye') this.gone(m.id);
        return;
      }
      if (m.k === 'sig' && this.validId(m.from)) {
        if (this.mids.has(m.mid)) return; // the same message through the second relay
        this.mids.set(m.mid, now());
        this.touch(m.from);
        this.onSig(m);
      }
    }
    touch(id, name, color) {
      let p = this.peers.get(id);
      if (!p) {
        if (this.peers.size >= MAX_PLAYERS - 1) return false;
        p = { id, seen: now(), tries: 0, nextTry: now() + 300, link: null };
        this.peers.set(id, p);
        this.hello(); // so they learn about us straight away
      }
      p.seen = now();
      if (name !== undefined) this.net.profile(id, name, color);
      return true;
    }
    gone(id) {
      const p = this.peers.get(id); if (!p) return;
      this.peers.delete(id);
      if (p.link) this.drop(p.link, 'gone');
      this.net.leave(id);
    }
    tick() {
      const t = now();
      if (t - this.lastHello > 2000) this.hello();
      for (const p of [...this.peers.values()]) {
        if (t - p.seen > 9000) { this.gone(p.id); continue; }
        // the smaller id calls; a few tries, then the relay alone carries that player
        if (self.RTCPeerConnection && !p.link && this.myId < p.id && t > p.nextTry && p.tries < 4) this.dial(p);
      }
      for (const l of [...this.links.values()]) {
        if (l.open && t - l.lastHeard > 7000) this.drop(l, 'timeout');
        if (!l.open && t - l.made > 15000) this.drop(l, 'never opened');
      }
      for (const [k, v] of this.mids) if (t - v > 30000) this.mids.delete(k);
      if (t - (this.lastKa || 0) > 2000) { this.lastKa = t; for (const l of this.links.values()) if (l.open) this.sendR(l, { k: 'ka' }); }
      this.net.count(this.peers.size + 1);
      const direct = this.directCount();
      this.net.status(this.peers.size ? (direct === this.peers.size ? 'Connected (direct)' : direct ? 'Connected (direct + relay)' : 'Connected (relay)') : 'Waiting for players');
    }
    directCount() { let n = 0; for (const p of this.peers.values()) if (p.link && p.link.open) n++; return n; }
    sig(to, o) { o.k = 'sig'; o.from = this.myId; o.mid = rid(10); this.pub('/to/' + to, o); }
    newLink(cid, peerId, caller) {
      const pc = new RTCPeerConnection({ iceServers: ICE });
      const l = { cid, pc, peer: peerId, open: false, made: now(), lastHeard: now(), pending: [], caller };
      l.r = pc.createDataChannel('r', { negotiated: true, id: 0, ordered: true });
      l.u = pc.createDataChannel('u', { negotiated: true, id: 1, ordered: false, maxRetransmits: 0 });
      pc.onicecandidate = (e) => { if (e.candidate) this.sig(peerId, { type: 'cand', cid, c: e.candidate.toJSON ? e.candidate.toJSON() : e.candidate }); };
      pc.onconnectionstatechange = () => { if (pc.connectionState === 'failed' || pc.connectionState === 'closed') this.drop(l, pc.connectionState); };
      pc.ontrack = (e) => { const st = (e.streams && e.streams[0]) || new MediaStream([e.track]); this.net.track(peerId, st); };
      l.r.onopen = () => { l.open = true; l.lastHeard = now(); const p = this.peers.get(peerId); if (p) { p.link = l; p.tries = 0; } this.sendR(l, { k: 'hi', id: this.myId, name: this.net.name, color: this.net.color }); };
      l.r.onmessage = (e) => this.onData(l, e.data);
      l.u.onmessage = (e) => this.onData(l, e.data);
      l.r.onclose = () => this.drop(l, 'closed');
      this.links.set(cid, l);
      return l;
    }
    async dial(p) {
      p.tries++; p.nextTry = now() + 12000 * p.tries;
      const cid = rid(12), l = this.newLink(cid, p.id, true);
      p.link = l;
      try {
        addMic(l.pc, this.net);
        await l.pc.setLocalDescription(await l.pc.createOffer());
        this.sig(p.id, { type: 'offer', cid, sdp: l.pc.localDescription.sdp });
      } catch (e) { this.drop(l, 'offer failed'); }
    }
    async onSig(m) {
      let l = this.links.get(m.cid);
      try {
        if (m.type === 'offer') {
          if (l || !self.RTCPeerConnection) return;
          const p = this.peers.get(m.from); if (!p) return;
          if (p.link && p.link.open) return;
          if (p.link) this.drop(p.link, 'replaced');
          l = this.newLink(m.cid, m.from, false); p.link = l;
          await l.pc.setRemoteDescription({ type: 'offer', sdp: m.sdp });
          addMic(l.pc, this.net); // after the offer, so our voice rides on the line they opened
          for (const c of l.pending) await l.pc.addIceCandidate(c).catch(() => {});
          l.pending.length = 0;
          await l.pc.setLocalDescription(await l.pc.createAnswer());
          this.sig(m.from, { type: 'answer', cid: m.cid, sdp: l.pc.localDescription.sdp });
        } else if (m.type === 'answer' && l && !l.pc.remoteDescription) {
          await l.pc.setRemoteDescription({ type: 'answer', sdp: m.sdp });
          for (const c of l.pending) await l.pc.addIceCandidate(c).catch(() => {});
          l.pending.length = 0;
        } else if (m.type === 'cand' && l) {
          if (l.pc.remoteDescription) await l.pc.addIceCandidate(m.c).catch(() => {}); else l.pending.push(m.c);
        }
      } catch (e) { if (l) this.drop(l, 'signal error'); }
    }
    onData(l, data) {
      l.lastHeard = now();
      let m; try { m = JSON.parse(data); } catch (e) { return; }
      if (!m || typeof m !== 'object') return;
      if (m.k === 'p') { this.net.pose(l.peer, m.t, m.p, m.x); const p = this.peers.get(l.peer); if (p) p.seen = now(); return; }
      if (m.k === 'hi' || m.k === 'prof') { this.net.profile(l.peer, m.name, m.color); return; }
      if (m.k === 'bye') { this.gone(l.peer); }
    }
    sendR(l, o) { try { if (l.r.readyState === 'open') l.r.send(JSON.stringify(o)); } catch (e) {} }
    drop(l, why) {
      if (!this.links.has(l.cid)) return;
      this.links.delete(l.cid);
      try { l.pc.close(); } catch (e) {}
      const p = this.peers.get(l.peer); if (p && p.link === l) p.link = null;
      this.net.untrack(l.peer);
      void why;
    }
    sendPose(t, pose, x) {
      const s = JSON.stringify({ k: 'p', t, p: pose, x });
      let needRelay = false;
      for (const p of this.peers.values()) {
        const l = p.link;
        if (l && l.open && l.u.readyState === 'open') { try { if (l.u.bufferedAmount < 16000) l.u.send(s); } catch (e) {} }
        else needRelay = true;
      }
      // anyone we cannot reach directly gets us through the relay (about 12 a second)
      if (needRelay && t - this.lastRelay > 80) { this.lastRelay = t; this.pub('/p', { k: 'p', id: this.myId, t, p: pose, x }); }
    }
    sendProfile() { this.hello(); for (const l of this.links.values()) this.sendR(l, { k: 'prof', name: this.net.name, color: this.net.color }); }
    setMic(on) { for (const l of this.links.values()) setMicOn(l.pc, this.net, on); }
    info() { return { mode: 'relay', relays: this.brokers.length, direct: this.directCount(), peers: this.peers.size }; }
    stop() {
      this.stopped = true;
      if (this.bye) { this.bye(); removeEventListener('pagehide', this.bye); }
      clearInterval(this.timer);
      for (const l of [...this.links.values()]) this.drop(l, 'stop');
      for (const b of this.brokers) b.close();
      this.brokers = [];
    }
  }

  // ---------- WebRTC mesh transport (old: PeerJS cloud introductions; used if no relay answers)
  class Mesh {
    constructor(net) {
      this.net = net;
      this.room = cleanRoom(net.room);
      this.myId = 'vorm-' + this.room + '-' + rid(10);
      this.hostName = 'vorm-' + this.room + '-host';
      this.conns = new Map();   // connection id -> conn
      this.byPeer = new Map();  // canonical player id -> conn
      this.introducer = false;
      this.hostConn = null;
      this.mode = 'direct';
    }
    async start() {
      if (!self.RTCPeerConnection || !self.WebSocket) { this.net.status('Multiplayer not supported on this browser'); return; }
      this.sig = new Signal(this.myId, (m, s) => this.onSignal(m, s));
      this.sig.onClose = () => { if (!this.stopped) setTimeout(() => this.reconnectSignal(), 3000); };
      const r = await this.sig.connect();
      if (r !== 'open') { this.net.status('Server unreachable - playing offline'); this.retry = setTimeout(() => this.start(), 15000); return; }
      await this.claimHost();
      this.watch = setInterval(() => this.housekeeping(), 3000);
      // keep links alive even when the page stops drawing (tab hidden), and say goodbye on close
      this.ka = setInterval(() => { for (const c of this.byPeer.values()) this.sendR(c, { k: 'ka' }); }, 2000);
      this.bye = () => { for (const c of this.conns.values()) this.sendR(c, { k: 'bye' }); };
      addEventListener('pagehide', this.bye);
    }
    async reconnectSignal() {
      if (this.stopped || (this.sig && this.sig.open)) return;
      const r = await this.sig.connect();
      if (r !== 'open') setTimeout(() => this.reconnectSignal(), 6000);
    }
    async claimHost() {
      if (this.stopped || this.claiming) return;
      this.claiming = true;
      const hs = new Signal(this.hostName, (m, s) => this.onSignal(m, s));
      const r = await hs.connect();
      this.claiming = false;
      if (r === 'open') {
        this.introducer = true; this.hostSig = hs;
        hs.onClose = () => { this.introducer = false; this.hostSig = null; if (!this.stopped) setTimeout(() => this.claimHost(), 1500 + Math.random() * 2000); };
        this.net.status(this.byPeer.size ? 'Connected' : 'Waiting for players');
      } else if (r === 'taken') {
        hs.close();
        if (!this.hostConn) this.dial(this.hostName, true);
      } else {
        hs.close();
        this.net.status('Server busy - retrying');
      }
    }
    housekeeping() {
      const t = now();
      for (const c of this.conns.values()) {
        if (c.open && t - c.lastHeard > 7000) this.drop(c, 'timeout');
        if (!c.open && t - c.made > 20000) this.drop(c, 'never opened');
      }
      if (!this.introducer && !this.hostConn && !this.claiming) this.claimHost();
      this.net.count(this.byPeer.size + 1);
    }
    newConn(cid, remoteSig, localSig, toHost) {
      const pc = new RTCPeerConnection({ iceServers: ICE });
      const c = { cid, pc, remoteSig, localSig, toHost, open: false, made: now(), lastHeard: now(), pending: [], peer: null };
      c.r = pc.createDataChannel('r', { negotiated: true, id: 0, ordered: true });
      c.u = pc.createDataChannel('u', { negotiated: true, id: 1, ordered: false, maxRetransmits: 0 });
      pc.onicecandidate = (e) => { if (e.candidate) localSig.send('CANDIDATE', remoteSig, { k: 'cand', cid, c: e.candidate.toJSON ? e.candidate.toJSON() : e.candidate }); };
      pc.onconnectionstatechange = () => { if (pc.connectionState === 'failed' || pc.connectionState === 'closed') this.drop(c, pc.connectionState); };
      pc.ontrack = (e) => { c.stream = (e.streams && e.streams[0]) || new MediaStream([e.track]); if (c.peer) this.net.track(c.peer, c.stream); };
      c.r.onopen = () => {
        c.open = true; c.lastHeard = now();
        this.sendR(c, { k: 'hi', id: this.myId, name: this.net.name, color: this.net.color, intro: this.introducer });
      };
      c.r.onmessage = (e) => this.onData(c, e.data);
      c.u.onmessage = (e) => this.onData(c, e.data);
      c.r.onclose = () => this.drop(c, 'closed');
      this.conns.set(cid, c);
      if (toHost) this.hostConn = c;
      return c;
    }
    async dial(target, toHost) {
      if (this.stopped) return;
      const cid = rid(12);
      const c = this.newConn(cid, target, this.sig, toHost);
      try {
        addMic(c.pc, this.net);
        const off = await c.pc.createOffer();
        await c.pc.setLocalDescription(off);
        this.sig.send('OFFER', target, { k: 'offer', cid, sdp: c.pc.localDescription.sdp, from: this.myId });
      } catch (e) { this.drop(c, 'offer failed'); }
    }
    async onSignal(m, viaSig) {
      const p = m.payload || {};
      if (m.type === 'EXPIRE') {
        // nobody holds that name any more
        for (const c of this.conns.values()) if (!c.open && c.remoteSig === m.src) this.drop(c, 'expired');
        if (m.src === this.hostName && !this.introducer) setTimeout(() => this.claimHost(), 500 + Math.random() * 1500);
        return;
      }
      if (!p.cid) return;
      let c = this.conns.get(p.cid);
      try {
        if (p.k === 'offer' && m.type === 'OFFER') {
          if (c) return;
          if (this.byPeer.size >= MAX_PLAYERS - 1) { viaSig.send('ANSWER', m.src, { k: 'full', cid: p.cid }); return; }
          c = this.newConn(p.cid, m.src, viaSig, false);
          await c.pc.setRemoteDescription({ type: 'offer', sdp: p.sdp });
          addMic(c.pc, this.net);
          for (const cand of c.pending) await c.pc.addIceCandidate(cand).catch(() => {});
          c.pending.length = 0;
          const ans = await c.pc.createAnswer();
          await c.pc.setLocalDescription(ans);
          viaSig.send('ANSWER', m.src, { k: 'answer', cid: p.cid, sdp: c.pc.localDescription.sdp });
        } else if (p.k === 'answer' && c) {
          await c.pc.setRemoteDescription({ type: 'answer', sdp: p.sdp });
          for (const cand of c.pending) await c.pc.addIceCandidate(cand).catch(() => {});
          c.pending.length = 0;
        } else if (p.k === 'full' && c) {
          this.net.status('Room is full (10 players)');
          this.drop(c, 'full');
        } else if (p.k === 'cand') {
          if (!c) return;
          if (c.pc.remoteDescription) await c.pc.addIceCandidate(p.c).catch(() => {});
          else c.pending.push(p.c);
        }
      } catch (e) { if (c) this.drop(c, 'signal error'); }
    }
    onData(c, data) {
      c.lastHeard = now();
      let m; try { m = JSON.parse(data); } catch (e) { return; }
      if (!m || typeof m !== 'object') return;
      if (m.k === 'p') { if (c.peer) this.net.pose(c.peer, m.t, m.p, m.x); return; }
      if (m.k === 'hi' && typeof m.id === 'string' && m.id.length < 64) {
        const existing = this.byPeer.get(m.id);
        if (existing && existing !== c) {
          // a second link to someone we already have (e.g. re-dialling the room name after the
          // introducer changed): both ends keep the older link and close this one
          if (c.toHost) { existing.toHost = true; this.hostConn = existing; }
          this.drop(c, 'duplicate');
          return;
        }
        c.peer = m.id;
        this.byPeer.set(m.id, c);
        if (c.stream) this.net.track(m.id, c.stream);
        this.net.profile(m.id, m.name, m.color);
        this.net.status('Connected');
        if (this.introducer && c.remoteSig !== this.hostName) {
          const ids = [...this.byPeer.keys()].filter((id) => id !== m.id);
          this.sendR(c, { k: 'roster', ids });
        }
        this.net.count(this.byPeer.size + 1);
        return;
      }
      if (m.k === 'roster' && Array.isArray(m.ids)) {
        for (const id of m.ids.slice(0, MAX_PLAYERS)) if (typeof id === 'string' && id !== this.myId && !this.byPeer.has(id) && id.startsWith('vorm-' + this.room + '-')) this.dial(id, false);
        return;
      }
      if (m.k === 'bye') { this.drop(c, 'bye'); return; }
      if (m.k === 'prof' && c.peer) this.net.profile(c.peer, m.name, m.color);
    }
    sendR(c, o) { try { if (c.r.readyState === 'open') c.r.send(JSON.stringify(o)); } catch (e) {} }
    drop(c, why) {
      if (!this.conns.has(c.cid)) return;
      this.conns.delete(c.cid);
      try { c.pc.close(); } catch (e) {}
      if (c.peer && this.byPeer.get(c.peer) === c) { this.byPeer.delete(c.peer); this.net.leave(c.peer); this.net.untrack(c.peer); }
      if (this.hostConn === c) {
        this.hostConn = null;
        if (!this.stopped) setTimeout(() => this.claimHost(), 600 + Math.random() * 2400);
      }
      this.net.count(this.byPeer.size + 1);
      void why;
    }
    sendPose(t, p, x) {
      const s = JSON.stringify({ k: 'p', t, p, x });
      for (const c of this.byPeer.values()) { try { if (c.u.readyState === 'open' && c.u.bufferedAmount < 16000) c.u.send(s); } catch (e) {} }
    }
    sendProfile() { for (const c of this.byPeer.values()) this.sendR(c, { k: 'prof', name: this.net.name, color: this.net.color }); }
    setMic(on) { for (const c of this.conns.values()) setMicOn(c.pc, this.net, on); }
    info() { return { mode: 'peerjs', relays: 0, direct: this.byPeer.size, peers: this.byPeer.size }; }
    stop() {
      this.stopped = true;
      if (this.bye) { this.bye(); removeEventListener('pagehide', this.bye); }
      clearInterval(this.watch); clearInterval(this.ka); clearTimeout(this.retry);
      for (const c of [...this.conns.values()]) this.drop(c, 'stop');
      if (this.sig) this.sig.close();
      if (this.hostSig) this.hostSig.close();
    }
  }

  // ---------- Claude artifact live room transport (presence carries the pose)
  class RoomLink {
    constructor(net, api) { this.net = net; this.api = api; this.mode = 'room'; }
    async start() {
      try { this.r = await this.api.join('vorm-' + cleanRoom(this.net.room)); }
      catch (e) { this.net.status('Live room unavailable'); return false; }
      this.seen = new Map();
      this.unsub = this.r.onPeers((ch) => { for (const p of ch.left) this.gone(p.peer); this.read(ch.peers); }, () => this.net.status('Live room closed'));
      this.net.status('Connected (live room)');
      return true;
    }
    read(peers) {
      let n = 1;
      for (const p of peers) {
        if (p.sameTab) { this.me = 'r-' + p.peer; continue; }
        if (p.kind !== 'viewer') continue;
        const pr = p.presence || {};
        n++;
        if (this.seen.get(p.peer) !== pr) {
          this.seen.set(p.peer, pr);
          if (typeof pr.n === 'string') this.net.profile('r-' + p.peer, pr.n, typeof pr.c === 'string' ? pr.c : undefined);
          if (Array.isArray(pr.p)) this.net.pose('r-' + p.peer, pr.t, pr.p, pr.x);
        }
      }
      this.net.count(n);
    }
    gone(peer) { this.seen.delete(peer); this.net.leave('r-' + peer); }
    poll() { if (this.r) { try { this.read(this.r.peers()); } catch (e) {} } }
    sendPose(t, p, x) { if (this.r) this.r.presence({ t, p, x, n: this.net.name, c: this.net.color }).catch(() => {}); }
    sendProfile() {}
    setMic() {}
    info() { return { mode: 'room', relays: 1, direct: 0, peers: Math.max(0, this.net.players - 1) }; }
    stop() { try { this.unsub && this.unsub(); this.r && this.r.leave(); } catch (e) {} }
  }

  // ---------- public face
  class Net {
    constructor(o) {
      this.room = o.room; this.name = o.name; this.color = o.color;
      this.remotes = new Map();
      this.onStatus = o.onStatus || (() => {});
      this.onLeave = o.onLeave || (() => {});
      this.statusText = 'Offline'; this.players = 1;
      this.lastSend = 0;
      this.micStream = o.micStream || null; this.micOn = o.micOn !== false;
      this.onTrack = o.onTrack || (() => {}); this.onUntrack = o.onUntrack || (() => {});
    }
    async start() {
      this.status('Connecting...');
      const cl = self.claude;
      if (cl && typeof cl.use === 'function') {
        // inside a Claude artifact: WebRTC and outside sockets are blocked, use the live room
        let api = null;
        try { api = await Promise.race([cl.use('room'), new Promise((r) => setTimeout(() => r(null), 12000))]); } catch (e) { api = null; }
        if (api) { const link = new RoomLink(this, api); if (await link.start()) { this.link = link; return; } }
        this.status('Multiplayer needs the GitHub version here');
        return;
      }
      if (!self.RTCPeerConnection && !self.WebSocket) { this.status('Multiplayer not supported on this browser'); return; }
      const relay = new RelayMesh(this);
      if (await relay.start()) { if (this.stopped) relay.stop(); else this.link = relay; return; }
      relay.stop();
      if (this.stopped) return;
      this.status('Relay unreachable - trying PeerJS');
      this.link = new Mesh(this);
      this.link.start();
    }
    track(id, stream) { this.onTrack(id, stream); }
    untrack(id) { this.onUntrack(id); }
    setMic(on) { this.micOn = on; if (this.link && this.link.setMic) this.link.setMic(on); }
    info() { return this.link && this.link.info ? this.link.info() : { mode: 'offline', relays: 0, direct: 0, peers: 0 }; }
    status(t) { if (t === this.statusText) return; this.statusText = t; this.onStatus(t, this.players); }
    count(n) { if (n !== this.players) { this.players = n; this.onStatus(this.statusText, n); } }
    remote(id) { let r = this.remotes.get(id); if (!r) { r = new Remote(id); this.remotes.set(id, r); } return r; }
    pose(id, t, p, x) { this.remote(id).push(t, p, x); }
    myId() { return (this.link && (this.link.myId || this.link.me)) || 'solo'; }
    profile(id, name, color) {
      const r = this.remote(id);
      if (typeof name === 'string') r.name = name.replace(/[\u0000-\u001f]/g, '').slice(0, 16) || '...';
      if (typeof color === 'string' && /^#[0-9a-f]{6}$/i.test(color)) r.color = color;
      r.tagDirty = true;
    }
    leave(id) { this.remotes.delete(id); this.onLeave(id); }
    // round to keep packets small
    sendPose(p, x) {
      if (!this.link) return;
      const t = now();
      if (t - this.lastSend < 48) return; // ~20 per second
      this.lastSend = t;
      const q = p.map((v, i) => (IS_QUAT[i] ? Math.round(v * 10000) / 10000 : Math.round(v * 1000) / 1000));
      this.link.sendPose(Math.round(t), q, x);
    }
    setProfile(name, color) { this.name = name; this.color = color; if (this.link) this.link.sendProfile(); }
    tick() {
      if (this.link && this.link.poll) this.link.poll();
      const t = now();
      for (const [id, r] of this.remotes) if (t - r.last > 9000) this.leave(id);
    }
    stop() { this.stopped = true; if (this.link) this.link.stop(); this.link = null; for (const id of [...this.remotes.keys()]) { this.leave(id); this.untrack(id); } }
  }

  V.Net = Net;
  V.NET_POSE_LEN = POSE_LEN;
  V.cleanRoom = cleanRoom;
  V._Remote = Remote;
})(globalThis.V || (globalThis.V = {}));
