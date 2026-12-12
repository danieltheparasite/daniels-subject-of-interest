/* OLD MAID // net.js
   All networking lives here. Two cooperating layers:

   BUS   a public MQTT broker. Carries WebRTC signaling and acts as the fallback path for game messages.
         Every node listens on  n/<its id>  and  n/all.   Message envelope: {f: from, m: payload}

   MESH  one RTCPeerConnection per other person in the room (full mesh). Each carries camera + mic and a
         "fast" data channel. When that channel is open, game messages skip the broker entirely (no round trip
         through a public server), and face-tracking boxes go straight between players.

   Why the video used to go black: both sides re-called each other at the same time (glare), each side then closed
   the other's call, and nothing retried. Here every pair has exactly ONE offerer (the larger id), the offer is re-sent
   until answered, and any link that fails to connect is torn down and rebuilt automatically.
*/
(function (root) {
  'use strict';
  const CFG = Object.assign({ broker: 'wss://broker.emqx.io:8084/mqtt', prefix: 'dsoi-v12' }, root.OM_CONFIG || {});
  const now = () => Date.now();
  const rid = n => Array.from({ length: n }, () => 'abcdefghjkmnpqrstuvwxyz23456789'[Math.floor(Math.random() * 31)]).join('');
  const log = (...a) => { if (CFG.debug) console.log('[net]', ...a); };

  /* ---------------------------------------------------------------- BUS (MQTT) */
  function Bus(o) {
    const T = t => CFG.prefix + '/' + o.room + '/' + t;
    const mq = root.mqtt.connect(CFG.broker, {
      clientId: 'dsoi-' + rid(10), keepalive: 15, reconnectPeriod: 1000, connectTimeout: 8000,
      queueQoSZero: false, // a heartbeat or state that could not be sent is useless later; drop it, don't replay it
      will: { topic: T('n/' + o.willTo), payload: JSON.stringify({ f: o.me, m: o.will }), qos: 1 }
    });
    let up = false;
    mq.on('connect', () => mq.subscribe([T('n/' + o.me), T('n/all')], { qos: 1 }, err => { if (!err) { up = true; o.onBus(true); } }));
    const down = () => { if (up) { up = false; o.onBus(false); } };
    mq.on('close', down); mq.on('offline', down); mq.on('error', e => log('mqtt error', e && e.message));
    mq.on('message', (t, buf) => {
      let d; try { d = JSON.parse(buf.toString()); } catch (e) { return; }
      if (d && d.m && d.f && d.f !== o.me) o.onMsg(d.f, d.m);
    });
    addEventListener('online', () => { if (!mq.connected && !mq.reconnecting) try { mq.reconnect(); } catch (e) {} });
    return {
      up: () => up,
      send: (to, m, qos) => { try { mq.publish(T('n/' + to), JSON.stringify({ f: o.me, m }), { qos: qos === 0 ? 0 : 1 }); } catch (e) {} },
      end: () => { try { mq.end(true); } catch (e) {} }
    };
  }

  /* ---------------------------------------------------------------- LINK (one WebRTC connection) */
  function Link(M, pid) {
    const o = M.o, self = this;
    self.pid = pid; self.init = o.me > pid; // exactly one side of every pair makes the offer: no glare
    let pc = null, dc = null, gen = '', st = 'new', badSince = 0, t0 = now(), lastBuild = 0, tries = 0, closed = false;
    let offer = null, offerAt = 0, answered = false, answer = null, lastNeed = 0, outQ = [], remoteSet = false;
    const buf = {}; // ICE candidates that arrived before their offer, by generation
    const sig = m => M.sig(pid, m);

    function setSt(s) { if (s !== st) { st = s; o.onLink(pid, s); } }
    function summarize() {
      if (!pc) return setSt('new');
      const c = pc.connectionState || pc.iceConnectionState;
      const n = c === 'connected' || c === 'completed' ? 'connected' : c === 'disconnected' ? 'disconnected' : c === 'failed' || c === 'closed' ? 'failed' : 'connecting';
      if (n === 'connected') { tries = 0; rates(); }
      badSince = n === 'disconnected' || n === 'failed' ? (badSince || now()) : 0;
      setSt(n);
    }
    function rates() { // keep an 8-person mesh inside a normal home uplink
      try {
        const bps = M.count() > 5 ? 110e3 : M.count() > 3 ? 220e3 : 380e3;
        pc.getSenders().forEach(s => { if (s.track && s.track.kind === 'video') { const p = s.getParameters(); if (!p.encodings || !p.encodings.length) p.encodings = [{}]; p.encodings[0].maxBitrate = bps; s.setParameters(p).catch(() => {}); } });
      } catch (e) {}
    }
    function make() {
      const p = pc = new RTCPeerConnection({ iceServers: o.ice, iceCandidatePoolSize: 1 });
      o.local.getTracks().forEach(t => p.addTrack(t, o.local));
      p.onicecandidate = e => { if (p !== pc || !e.candidate) return; const m = { k: 'ice', g: gen, c: e.candidate.toJSON() }; if (outQ) outQ.push(m); else sig(m); };
      p.ontrack = e => {
        if (p !== pc) return;
        let s = e.streams && e.streams[0];
        if (!s) { s = self.stream || new MediaStream(); if (!s.getTracks().includes(e.track)) s.addTrack(e.track); }
        self.stream = s; o.onStream(pid, s);
      };
      p.ondatachannel = e => chan(e.channel);
      p.onconnectionstatechange = p.oniceconnectionstatechange = () => { if (p === pc) summarize(); };
      return p;
    }
    function chan(ch) {
      const p = pc;
      ch.onopen = () => { if (p === pc && ch.readyState === 'open') { dc = ch; o.onFast(pid, true); } };
      ch.onclose = () => { if (dc === ch) { dc = null; o.onFast(pid, false); } };
      ch.onmessage = e => { let m; try { m = JSON.parse(e.data); } catch (x) { return; } o.onMsg(pid, m, 'fast'); };
      if (ch.readyState === 'open') ch.onopen();
    }
    function kill() {
      const p = pc; pc = null; dc = null; offer = answer = null; answered = false; remoteSet = false; outQ = [];
      if (p) { p.onicecandidate = p.ontrack = p.ondatachannel = p.onconnectionstatechange = p.oniceconnectionstatechange = null; try { p.close(); } catch (e) {} }
      if (self.stream) { self.stream = null; o.onStream(pid, null); }
    }
    function flush(g) { const q = buf[g]; delete buf[g]; if (q && pc && remoteSet && g === gen) q.forEach(c => pc.addIceCandidate(c).catch(() => {})); }
    function flushOut() { const q = outQ; outQ = null; q.forEach(sig); }

    /* --- offerer --- */
    function start() {
      kill(); lastBuild = now(); t0 = now(); badSince = 0; gen = rid(4) + (++M.seq); outQ = []; setSt('connecting');
      const p = make(), g = gen; chan(p.createDataChannel('g'));
      p.createOffer().then(d => p.setLocalDescription(d)).then(() => {
        if (p !== pc) return; offer = { k: 'offer', g, sdp: p.localDescription.sdp }; sendOffer(); flushOut();
      }).catch(e => { log('offer failed', e); });
    }
    function sendOffer() { if (offer) { offerAt = now(); sig(offer); } }

    /* --- answerer --- */
    function onOffer(m) {
      if (m.g === gen && pc) { if (answer) sig(answer); return; } // same offer again (our answer got lost): repeat the answer
      kill(); gen = m.g; t0 = now(); badSince = 0; outQ = []; setSt('connecting');
      const p = make(), g = gen;
      p.setRemoteDescription({ type: 'offer', sdp: m.sdp }).then(() => { if (p !== pc) return; remoteSet = true; flush(g); return p.createAnswer(); })
        .then(d => { if (p !== pc || !d) return; return p.setLocalDescription(d); })
        .then(() => { if (p !== pc || !p.localDescription) return; answer = { k: 'answer', g, sdp: p.localDescription.sdp }; sig(answer); flushOut(); })
        .catch(e => log('answer failed', e));
    }

    /* --- incoming signaling --- */
    self.sig = m => {
      if (closed) return;
      if (m.k === 'offer' && !self.init) onOffer(m);
      else if (m.k === 'answer' && self.init) {
        if (m.g !== gen || !pc || answered) return; answered = true;
        pc.setRemoteDescription({ type: 'answer', sdp: m.sdp }).then(() => { remoteSet = true; flush(gen); }).catch(e => { answered = false; log('bad answer', e); });
      } else if (m.k === 'ice') {
        if (m.g === gen && pc && remoteSet) pc.addIceCandidate(m.c).catch(() => {});
        else { (buf[m.g] = buf[m.g] || []).push(m.c); if (buf[m.g].length > 60) buf[m.g].shift(); }
      } else if (m.k === 'need' && self.init) { // the other side has nothing for us (it refreshed, or lost our offer)
        if ((m.g !== gen || st !== 'connected') && now() - lastBuild > 2500) start();
      }
    };

    /* --- supervision: this is what makes a dead link heal itself --- */
    function need() { if (now() - lastNeed < 3000) return; lastNeed = now(); sig({ k: 'need', g: gen }); }
    const timer = setInterval(() => {
      if (closed) return; const t = now();
      if (self.init) {
        if (pc && offer && !answered && t - offerAt > 2500) sendOffer(); // offer or answer lost in transit: say it again
        const wait = Math.min(1500 * Math.pow(2, tries), 12000);
        if (t - lastBuild > wait && (!pc || st === 'failed' || (st === 'disconnected' && t - badSince > 4000) || (st !== 'connected' && t - t0 > 14000))) { tries++; log('rebuild', pid); start(); }
      } else {
        if (!pc && t - t0 > 600) need();                                                           // no offer yet (we just refreshed, or it was lost): ask for one
        else if (pc && (st === 'failed' || (st === 'disconnected' && t - badSince > 6000) || (st !== 'connected' && t - t0 > 16000))) need(); // stuck: ask for a fresh one
      }
    }, 500);

    self.state = () => st;
    self.fastOpen = () => !!(dc && dc.readyState === 'open');
    self.fast = m => { if (!dc || dc.readyState !== 'open' || dc.bufferedAmount > 262144) return false; try { dc.send(JSON.stringify(m)); return true; } catch (e) { return false; } };
    self.close = () => { closed = true; clearInterval(timer); kill(); };
    self.stream = null;
    if (self.init) start(); else { setSt('connecting'); }
  }

  /* ---------------------------------------------------------------- public API */
  function create(o) {
    Object.assign(o, Object.assign({ onMsg() {}, onStream() {}, onLink() {}, onBus() {}, onFast() {} }, o));
    const links = {}; let allowed = null;
    const M = { o, seq: 0, count: () => Object.keys(links).length + 1, sig: (to, m) => bus.send(to, Object.assign({ t: 'sig' }, m), 1) };
    // no WebRTC in this browser (or it blew up): no video, but the game still runs over the broker
    const mk = id => { try { return root.RTCPeerConnection ? new Link(M, id) : null; } catch (e) { log('link failed', e); return null; } };
    const bus = Bus({
      room: o.room, me: o.me, will: o.will, willTo: o.willTo, onBus: o.onBus,
      onMsg: (from, m) => {
        if (m.t !== 'sig') return o.onMsg(from, m, 'bus');
        if (allowed && !allowed.has(from)) return; // not in the room (anymore); a still-valid peer will repeat itself
        const L = links[from] || (links[from] = mk(from)); if (L) L.sig(m);
      }
    });
    return {
      /* make the set of connections match the people in the room */
      sync(ids) {
        allowed = new Set(ids); allowed.delete(o.me);
        allowed.forEach(id => { if (!links[id]) { const L = mk(id); if (L) links[id] = L; } });
        for (const id in links) if (!allowed.has(id)) { links[id].close(); delete links[id]; o.onLink(id, 'gone'); }
      },
      linked: id => !!(links[id] && links[id].fastOpen()),
      linkState: id => (links[id] ? links[id].state() : 'none'),
      /* fast path if the direct channel is open, otherwise the broker */
      send(to, m, qos) { const L = links[to]; if (L && L.fast(m)) return 'fast'; bus.send(to, m, qos); return 'bus'; },
      bus: (to, m, qos) => bus.send(to, m, qos),
      fast: (to, m) => !!(links[to] && links[to].fast(m)),
      bcast(m) { for (const id in links) links[id].fast(m); }, // direct channels only (used for the cosmetic face boxes)
      busUp: () => bus.up(),
      close() { for (const id in links) links[id].close(); bus.end(); }
    };
  }
  root.OMNet = { create };
})(typeof window !== 'undefined' ? window : globalThis);
