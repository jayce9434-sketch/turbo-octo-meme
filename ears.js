// Vorm - the mimic's ears: your microphone, when you start and stop talking, how loud,
// and (where the headset can do it) the actual words, then what they mean.
// Words come from the browser's own speech recognition if it has one (desktop Chrome),
// otherwise from a small Whisper model that runs on the headset itself (downloaded once, ~40 MB).
// Only the meaning (greeting, insult, accusation...) is ever sent to other players, never your words.
(function (V) {
  'use strict';

  // ---------- understanding what was said
  const W = (list) => new RegExp('\\b(?:' + list.join('|') + ')\\b', 'i');
  const SEVERE = [
    W(['f+u+c+k+\\w*', 'fk+', 'fck\\w*', 'motherf\\w*', 'sh+i+t+\\w*', 'bullshit', 'b+i+t+c+h+\\w*', 'bastards?', 'ass ?holes?', 'dick ?heads?', 'dicks?', 'cunts?', 'pricks?', 'piss off', 'wankers?', 'twats?', 'sluts?', 'whores?', 'cocks?', 'stfu', 'dumb ?ass\\w*']),
    // slurs: matched by stem so variants are caught too
    /\bn+[i1!]+g{2,}(?:a|ah|uh|er|ers|as|az)?s?\b/i, /\bf+[a@4]+g+(?:ot|it|s)?s?\b/i, /\bretard\w*/i, /\btrann(?:y|ies)\b/i,
    /\bk[i1]kes?\b/i, /\bsp[i1]cs?\b/i, /\bch[i1]nks?\b/i, /\bwetbacks?\b/i, /\bbeaners?\b/i, /\bgooks?\b/i, /\b(?:rag|towel)heads?\b/i, /\bdykes?\b/i,
    // threats and harassment
    W(['kill (?:your ?self|urself)', 'kys', 'go die', 'hope (?:you|u) die', "i(?:'?ll| will|'?m gonna| am going to) kill (?:you|u)", 'neck (?:your ?self|urself)', 'end (?:your ?self|urself)', 'rape\\w*', 'nudes?']),
    /\w\*{2,}\w*/, // bleeped words like f**k
  ];
  const MILD = W(['shut up', 'shut it', 'stupid', 'idiots?', 'dumb', 'morons?', 'losers?', '(?:you|u) suck', 'trash', 'garbage', 'ugly', 'hate (?:you|u)', 'go away', 'get lost', 'freaks?', 'weirdos?', 'crap', 'wtf', 'screw (?:you|u)', 'jerks?', 'nobody likes (?:you|u)', 'annoying', 'pathetic', 'disgusting', 'creep']);
  const INTENTS = {
    accuse: W(['mimics?', 'not (?:a )?human', 'not real', 'not (?:a )?real (?:player|person|vorm)', 'not a (?:real )?(?:player|person)', 'impost[eo]rs?', 'fake', 'sus', 'monster', "that'?s not \\w+", 'not a player', 'is a bot', 'a bot']),
    greet: W(['hi', 'hello', 'hey', 'yo', 'sup', "what'?s up", 'howdy', 'hiya', 'heya', 'greetings']),
    identity: W(['who are (?:you|u)', "what'?s your name", 'what is your name', 'are (?:you|u) real', 'are (?:you|u) human', 'who is that', "who'?s that", 'are (?:you|u) a player', 'who even are']),
    command: W(['come here', 'follow me', 'come on', 'over here', 'this way', "let'?s go", 'go away from', 'move']),
    where: W(['where are (?:you|u)', 'where is every(?:one|body)', "where'?d (?:you|u) go", 'where did (?:you|u) go']),
    wait: W(['wait', 'hold on', 'stop', 'stay']),
    look: W(['look', 'what is that', "what'?s that", '(?:do|can|did) (?:you|u) see', 'see that', 'over there', 'behind (?:you|u)']),
    laugh: W(['ha(?:ha)+', 'lol', 'lmao', 'he(?:he)+', 'funny']),
    ack: W(['yes', 'yeah', 'yep', 'ok', 'okay', 'sure', 'no', 'nope', 'nah', 'fine', 'cool']),
    yes: W(['yes', 'yeah', 'yea', 'yep', 'yup', 'ya', 'ok', 'okay', 'sure', 'alright', 'of course', 'definitely', 'bet', 'why not', 'sounds good', 'i guess', 'totally', 'absolutely']),
    no: W(['no', 'nope', 'nah', 'never', 'no way', 'not really', "i don'?t want to", 'maybe later', 'not now']),
    bye: W(['bye', 'goodbye', 'see (?:you|ya)', 'later', "i'?m leaving", "i'?m gonna go", 'gotta go']),
    question: /^(?:what|why(?! not)|how|when|where|who|which|do|does|did|are|is|can|could|will|would|have|has|should|was|were|am)\b/i,
    whq: /^(?:what|why(?! not)|how|when|where|who|which|whose)\b/i,
    ynq: /^(?:do|does|did|are|is|can|could|will|would|have|has|should|was|were|am|wanna|want)\b/i,
    why: /^why(?! not)\b/i,
    prompt: /^(?:what|huh|wha|hm+|what is it|what happened|tell me|go on|what what)$/i,
    howareyou: W(['how are (?:you|u)', "how'?s it going", 'how (?:are )?(?:you|u) doing', 'how have (?:you|u) been', '(?:you|u) good', 'are (?:you|u) (?:ok|okay|alright|good|fine)', "what'?s wrong", "you'?re? okay"]),
    doing: W(['what are (?:you|u) doing', 'what (?:you|u) doing', 'wyd', 'what are (?:you|u) up to']),
    hear: W(['can (?:you|u) hear me', 'are (?:you|u) there', 'any ?(?:one|body) there', 'is (?:any|some) ?(?:one|body) there', 'mic check', 'do (?:you|u) have a mic']),
    leave: W(['go away', 'get lost', 'leave (?:me )?alone', 'leave', 'get away from me', 'back off', 'stop following me', 'stay away']),
    prove: W(['prove it', "prove (?:you|u)'?r?e? not", 'say something', 'what did i (?:just )?say', "what'?s my name", 'what is my name', 'repeat after me']),
    mean: W(['what do (?:you|u) mean', 'what does that mean', 'meaning', 'explain', 'that makes no sense', "doesn'?t make sense"]),
    // things the mimic has its own odd lines for
    pickle: W(['pickles?']), rory: W(['rory']), claude: W(['claude']), gilla: W(['gilla', 'gorillas?', 'monkeys?']),
    code: W(['code', 'coding', 'coder', 'programm\\w*', 'scripts?', 'scripting']),
    games: W(['lethal', 'lethal company', 'lethal ape', 'gorilla tag', 'gtag', 'another game', 'other game', 'after this', 'play something else']),
    sorry: W(['sorry', 'my bad', 'apologi[sz]e']),
    you: W(['you', 'u', 'your', 'ya', 'yours', 'yourself']),
  };

  // names are written in Cyrillic (ВОРМ123) but speech comes back in Latin letters (vorm123)
  const CYR = { а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya' };
  const latin = (n) => String(n || '').toLowerCase().replace(/[а-яё]/g, (c) => CYR[c] || '').replace(/[^a-z0-9]/g, '');
  function understand(text, extraNames) {
    const t = ' ' + String(text || '').toLowerCase().replace(/[^\w\s'*@!1]/g, ' ').replace(/(\w)\1{3,}/g, '$1$1').replace(/\s+/g, ' ') + ' ';
    const intents = [];
    let sev = 0;
    for (const re of SEVERE) if (re.test(t)) { sev = 2; break; }
    if (!sev && MILD.test(t)) sev = 1;
    for (const [k, re] of Object.entries(INTENTS)) if (re.test(t.trim())) intents.push(k);
    // names: the first one is the Mimic's (it wears a player's name), the rest are other players'
    if (extraNames) {
      const words = t.replace(/[^a-z0-9 ]/g, ' ').split(/\s+/), joined = words.join('');
      const keys = extraNames.map(latin);
      keys.forEach((k, i) => {
        if (!k || k.length < 3) return;
        const letters = k.replace(/[0-9]+$/, ''); // "vorm" for "vorm123", if no one else's name starts the same
        const uniq = letters.length >= 3 && keys.filter((o) => o.replace(/[0-9]+$/, '') === letters).length === 1;
        const hit = words.includes(k) || joined.includes(k) || (uniq && words.includes(letters));
        if (!hit) return;
        if (i === 0) { if (!intents.includes('name')) intents.push('name'); }
        else if (k !== keys[0] && !intents.includes('othername')) intents.push('othername');
      });
    }
    return { sev, intents, text: t.trim() };
  }

  // Whisper on the device, in a worker so the headset never stutters while it listens
  const WORKER = `
let pipe = null;
// a copy next to the game first (see README: works when the CDNs are blocked), then the CDNs
const CDN = ['https://cdn.jsdelivr.net/npm/@xenova/transformers@2.17.2', 'https://unpkg.com/@xenova/transformers@2.17.2'];
async function load(base) {
  const SRC = [base + 'whisper/transformers.min.js'].concat(CDN);
  for (const s of SRC) {
    try {
      const T = await import(s);
      T.env.allowLocalModels = true; T.env.allowRemoteModels = true; T.env.localModelPath = base + 'whisper/models/';
      if (s.startsWith(base)) { try { T.env.backends.onnx.wasm.wasmPaths = base + 'whisper/'; } catch (e) {} }
      try { T.env.backends.onnx.wasm.numThreads = 1; } catch (e) {}
      pipe = await T.pipeline('automatic-speech-recognition', 'Xenova/whisper-tiny.en', { quantized: true,
        progress_callback: (p) => { if (p && p.status === 'progress') postMessage({ type: 'progress', p: p.progress || 0 }); } });
      postMessage({ type: 'ready' });
      return;
    } catch (e) { postMessage({ type: 'warn', msg: String(e && e.message || e) }); }
  }
  postMessage({ type: 'fail' });
}
onmessage = async (e) => {
  const d = e.data;
  if (d.type === 'load') load(d.base || '');
  else if (d.type === 'asr') {
    if (!pipe) { postMessage({ type: 'text', id: d.id, text: '' }); return; }
    try { const out = await pipe(d.audio); postMessage({ type: 'text', id: d.id, text: (out && out.text) || '' }); }
    catch (err) { postMessage({ type: 'text', id: d.id, text: '' }); }
  }
};`;

  class Ears {
    constructor() {
      this.mode = 'off';         // off | voice (hears you talk) | words (understands what you say)
      this.status = 'Microphone off';
      this.talking = false; this.level = 0; this.floor = 0.004;
      this.events = [];          // finished things you said: {seq, t, dur, peak, sev, intents, text}
      this.seq = 0; this.muteUntil = 0; this.names = [];
    }

    // ask for the microphone early (on the black loading screen)
    async request() {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { this.status = 'No microphone on this browser'; return false; }
      try {
        this.stream = await Promise.race([navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } }), new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 20000))]);
        this.status = 'Microphone ready';
        return true;
      } catch (e) { this.status = 'Microphone blocked'; return false; }
    }

    attach(ctx) {
      if (!this.stream || this.ctx) return;
      this.ctx = ctx;
      const src = ctx.createMediaStreamSource(this.stream);
      const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 120;
      this.an = ctx.createAnalyser(); this.an.fftSize = 1024;
      this.buf = new Float32Array(this.an.fftSize);
      src.connect(hp); hp.connect(this.an);
      // a longer window for the pitch of your voice (rising at the end = a question)
      this.pan = ctx.createAnalyser(); this.pan.fftSize = 2048; this.pbuf = new Float32Array(2048); this.sr0 = ctx.sampleRate;
      hp.connect(this.pan);
      this.mode = 'voice'; this.status = 'Hears your voice';
      // words: the browser's own recogniser where there is one
      const SR = self.SpeechRecognition || self.webkitSpeechRecognition;
      if (SR) {
        try {
          const r = (this.sr = new SR());
          r.continuous = true; r.interimResults = false; r.lang = 'en-US';
          r.onresult = (e) => { for (let i = e.resultIndex; i < e.results.length; i++) if (e.results[i].isFinal) this.gotText(e.results[i][0].transcript, null); };
          r.onend = () => { if (!this.stopped) setTimeout(() => { try { r.start(); } catch (err) {} }, 300); };
          r.onerror = (e) => { if (e.error === 'not-allowed' || e.error === 'service-not-allowed') { this.sr = null; this.startWhisper(src); } };
          r.start();
          this.mode = 'words'; this.status = 'Understands your words';
          return;
        } catch (e) { this.sr = null; }
      }
      this.startWhisper(src);
    }

    startWhisper(src) {
      if (this.worker || !self.Worker) return;
      try {
        this.worker = new Worker(URL.createObjectURL(new Blob([WORKER], { type: 'text/javascript' })), { type: 'module' });
      } catch (e) { this.worker = null; return; }
      this.status = 'Hears your voice · learning words 0%';
      this.worker.onmessage = (e) => {
        const d = e.data;
        if (d.type === 'progress') this.status = `Hears your voice · learning words ${Math.round(d.p)}%`;
        else if (d.type === 'ready') { this.mode = 'words'; this.status = 'Understands your words'; }
        else if (d.type === 'fail') { this.status = 'Hears your voice (word download blocked)'; this.worker = null; }
        else if (d.type === 'text') this.gotText(d.text, d.id);
      };
      this.worker.postMessage({ type: 'load', base: location.href.replace(/[#?].*$/, '').replace(/[^/]*$/, '') });
      // record what you say so it can be transcribed when you stop
      const ctx = this.ctx, sp = ctx.createScriptProcessor(4096, 1, 1), z = ctx.createGain();
      z.gain.value = 0;
      this.rec = { chunks: [], pre: [], on: false };
      sp.onaudioprocess = (e) => {
        const d = new Float32Array(e.inputBuffer.getChannelData(0));
        const R = this.rec;
        if (R.on) { R.chunks.push(d); if (R.chunks.length * 4096 > ctx.sampleRate * 8) R.on = false; }
        else { R.pre.push(d); if (R.pre.length > 3) R.pre.shift(); }
      };
      src.connect(sp); sp.connect(z); z.connect(ctx.destination);
    }

    // called every frame
    tick(now) {
      if (!this.an) return;
      this.an.getFloatTimeDomainData(this.buf);
      let s = 0; for (let i = 0; i < this.buf.length; i++) s += this.buf[i] * this.buf[i];
      const rms = Math.sqrt(s / this.buf.length);
      this.level = rms;
      // adaptive noise floor
      if (rms < this.floor) this.floor = this.floor * 0.9 + rms * 0.1; else this.floor += (rms - this.floor) * 0.0015;
      const thr = Math.max(this.floor * 3.2, 0.012);
      const muted = now < this.muteUntil; // the mimic's own voice coming out of the speakers
      if (!this.talking) {
        if (rms > thr && !muted) { this.above = (this.above || 0) + 1; if (this.above > 4) this.startUtt(now); }
        else this.above = 0;
      } else {
        this.u.peak = Math.max(this.u.peak, rms);
        if (rms > thr * 0.7) this.u.lastLoud = now;
        if (rms > thr && this.pan && (this.pf = !this.pf)) { const f0 = this.pitch(); if (f0) this.u.f0.push([now, f0]); }
        if (now - this.u.lastLoud > 480 || now - this.u.start > 9000) this.endUtt(now);
      }
    }
    startUtt(now) {
      this.talking = true; this.above = 0;
      this.u = { start: now, lastLoud: now, peak: 0, f0: [] };
      if (this.rec) { this.rec.chunks = this.rec.pre.slice(); this.rec.on = true; }
    }
    // pitch of the voice right now (normalised autocorrelation on a 2x downsampled window), or 0
    pitch() {
      this.pan.getFloatTimeDomainData(this.pbuf);
      const b = this.pbuf, n = b.length >> 1, x = this.pdown || (this.pdown = new Float32Array(n)), sr = this.sr0 / 2;
      for (let i = 0; i < n; i++) x[i] = (b[2 * i] + b[2 * i + 1]) * 0.5;
      const lo = Math.floor(sr / 380), hi = Math.min(n - 64, Math.ceil(sr / 75));
      const R = this.pr || (this.pr = new Float32Array(n));
      let best = 0;
      for (let l = lo; l <= hi; l++) {
        let c = 0, e1 = 0, e2 = 0;
        for (let i = 0; i + l < n; i += 2) { const a = x[i], d = x[i + l]; c += a * d; e1 += a * a; e2 += d * d; }
        R[l] = c / Math.sqrt(e1 * e2 + 1e-12);
        if (R[l] > best) best = R[l];
      }
      if (best < 0.62) return 0;
      // the first strong peak is the real pitch (later ones are the same note an octave down)
      for (let l = lo + 1; l < hi; l++) if (R[l] >= best * 0.88 && R[l] >= R[l - 1] && R[l] >= R[l + 1]) return sr / l;
      return 0;
    }
    // how it was said: short, long, voice going up at the end
    prosody(u, dur) {
      const out = [];
      if (dur < 0.75) out.push('short'); else if (dur > 2.4) out.push('long');
      const f = u.f0;
      if (f.length >= 6) {
        const cut = u.start + (u.lastLoud - u.start) * 0.7, med = (a) => { const s = a.map((p) => p[1]).sort((p, q) => p - q); return s[s.length >> 1]; };
        const early = f.filter((p) => p[0] < cut), late = f.filter((p) => p[0] >= cut);
        if (early.length >= 3 && late.length >= 2 && med(late) > med(early) * 1.1) out.push('rising');
      }
      return out;
    }
    endUtt(now) {
      this.talking = false;
      const u = this.u, dur = (u.lastLoud - u.start) / 1000;
      if (dur < 0.25) { if (this.rec) this.rec.on = false; return; } // a cough or a bump
      const pros = this.prosody(u, dur);
      const ev = { seq: ++this.seq, t: now, dur, peak: u.peak, sev: 0, intents: ['speech'].concat(pros, this.mode === 'words' ? [] : ['nowords']), pros, text: '', pending: false };
      if (this.worker && this.mode === 'words' && this.rec) {
        // transcribe at 16 kHz; the event waits for the words (up to a few seconds)
        this.rec.on = false;
        const sr = this.ctx.sampleRate, all = this.rec.chunks, n = all.reduce((a, c) => a + c.length, 0);
        const out = new Float32Array(Math.floor((n * 16000) / sr));
        let k = 0, pos = 0;
        const flat = new Float32Array(n); for (const c of all) { flat.set(c, pos); pos += c.length; }
        for (let i = 0; i < out.length; i++) { const x = (i * sr) / 16000, j = x | 0, f = x - j; out[i] = flat[j] * (1 - f) + (flat[j + 1] || 0) * f; k++; }
        ev.pending = true; ev.deadline = now + 7000;
        this.worker.postMessage({ type: 'asr', id: ev.seq, audio: out }, [out.buffer]);
      } else if (this.sr) { ev.pending = true; ev.deadline = now + 2500; }
      this.events.push(ev);
      if (this.events.length > 12) this.events.shift();
    }
    gotText(text, id) {
      const clean = String(text || '').trim();
      if (/^\s*(\[.*\]|\(.*\)|thank you\.?|you\.?|\.+)?\s*$/i.test(clean)) { if (id) this.resolve(id, ''); return; } // silence / model noise
      const u = understand(clean, this.names);
      if (id) this.resolve(id, clean, u);
      else {
        // browser recogniser: attach to the newest waiting utterance, or make one
        const ev = [...this.events].reverse().find((e) => e.pending) || null;
        if (ev) { Object.assign(ev, { text: clean, sev: u.sev, intents: (u.intents.length ? u.intents : ['speech']).concat(ev.pros || []), pending: false }); }
        else this.events.push({ seq: ++this.seq, t: performance.now(), dur: 1, peak: 0.05, sev: u.sev, intents: u.intents.length ? u.intents : ['speech'], text: clean, pending: false });
      }
    }
    resolve(id, text, u) {
      const ev = this.events.find((e) => e.seq === id);
      if (!ev) return;
      ev.pending = false; ev.text = text;
      if (u) { ev.sev = u.sev; ev.intents = (u.intents.length ? u.intents : ['speech']).concat(ev.pros || []); }
      else ev.intents = ['speech', 'nowords'].concat(ev.pros || []); // it heard you but could not make out the words
    }
    // finished events not yet handed out
    take(now) {
      const out = [];
      for (const e of this.events) {
        if (e.taken) continue;
        if (e.pending && now < e.deadline) continue;
        if (e.pending) e.intents = ['speech', 'nowords'].concat(e.pros || []); // the words never came back in time
        e.pending = false; e.taken = true; out.push(e);
      }
      return out;
    }
  }

  V.Ears = Ears;
  V.understand = understand;
})(globalThis.V || (globalThis.V = {}));
