/* OLD MAID game rules. No DOM, no network: the host's browser runs this and sends each player their own view. */
(function (root) {
  'use strict';
  const R = 'A23456789TJQK', S = 'SHDC', DAN = 'XO'; // XO = the Daniel card (replaces the joker)
  const mul = a => () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
  const fresh = () => { const d = [DAN]; for (const r of R) for (const s of S) d.push(r + s); return d; };
  const shuf = (a, rf) => { rf = rf || Math.random; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rf() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
  // matching = same rank (any suit). Cards that pair up are discarded; Daniel can never pair.
  const pair = h => {
    const by = {}; h.forEach(c => (by[c[0]] = by[c[0]] || []).push(c));
    const dr = new Set(); for (const r in by) { const a = by[r], k = a.length % 2; a.slice(k).forEach(c => dr.add(c)); }
    return { hand: h.filter(c => !dr.has(c)), drop: h.filter(c => dr.has(c)) };
  };

  class Game {
    constructor() {
      this.p = {}; this.order = []; this.spec = []; this.phase = 'lobby'; this.hostId = 'host';
      this.deck = shuf(fresh()); this.sh = 0; this.by = ''; this.turn = null; this.loser = null;
      this.disc = []; this.log = []; this.round = 0;
    }
    all() { return this.order.concat(this.spec); }
    say(t) { this.log.push(t); this.log = this.log.slice(-8); }
    active() { return this.order.filter(i => this.p[i].hand.length); }
    next(from) { const o = this.order, n = o.length, k = o.indexOf(from); for (let s = 1; s <= n; s++) { const i = o[(k + s) % n]; if (this.p[i].hand.length) return i; } return null; }

    free(c, id) { // every player gets their own color
      const used = Object.keys(this.p).filter(i => i !== id).map(i => this.p[i].color);
      return Number.isInteger(c) && c >= 0 && c < 8 && !used.includes(c) ? c : [0, 1, 2, 3, 4, 5, 6, 7].find(i => !used.includes(i)) || 0;
    }
    setColor(id, c) { const p = this.p[id]; if (p && this.free(c, id) === c) p.color = c; }
    add(id, name, cam, color) {
      name = String(name || '').replace(/[^\w ]/g, '').trim().toUpperCase().slice(0, 12) || 'GUEST';
      const p = this.p[id];
      if (p) { clearTimeout(p.to); p.off = false; p.name = name; p.cam = cam; return; }
      this.p[id] = { color: this.free(color, id), name, hand: [], cam, ready: false, off: false };
      (this.phase === 'lobby' && this.order.length < 8 ? this.order : this.spec).push(id); // late joiners watch until the next round
    }
    setOff(id, f) { if (this.p[id]) this.p[id].off = f; if (f) this.checkReady(); }

    shuffleDeck(id, seed) { // any seated player can shuffle the deck before dealing
      if (this.phase !== 'lobby' || !this.order.includes(id)) return;
      shuf(this.deck, mul((seed >>> 0) ^ (Date.now() & 0xffffffff) ^ Math.imul(this.sh + 1, 2654435761)));
      this.sh++; this.by = this.p[id].name; this.say(this.by + ' SHUFFLED THE DECK');
    }
    deal() {
      if (this.phase !== 'lobby') return false;
      while (this.order.length < 8 && this.spec.length) this.order.push(this.spec.shift());
      if (this.order.length < 2) return false;
      for (let tries = 0; tries < 20; tries++) {
        this.disc = []; this.order.forEach(i => { this.p[i].hand = []; this.p[i].ready = false; });
        this.deck.forEach((c, k) => this.p[this.order[k % this.order.length]].hand.push(c));
        this.order.forEach(i => { const r = pair(this.p[i].hand); this.p[i].hand = shuf(r.hand); this.disc.push(...r.drop); });
        if (this.active().length >= 2) break;
        shuf(this.deck);
      }
      this.deck = []; this.last = null; this.phase = 'arrange'; this.loser = null; this.turn = null; this.round++;
      this.order.forEach(i => { if (!this.p[i].hand.length) this.p[i].ready = true; });
      this.log = ['CARDS DEALT. MATCHES DISCARDED. ARRANGE YOUR HAND.'];
      return true;
    }
    arrange(id, ord) { // a player's own shuffle of their hand
      const p = this.p[id]; if (!p || !Array.isArray(ord) || ord.length !== p.hand.length) return;
      ord = ord.map(String);
      if ([...ord].sort().join() === [...p.hand].sort().join()) p.hand = ord;
    }
    ready(id) { if (this.phase !== 'arrange' || !this.order.includes(id)) return; this.p[id].ready = true; this.checkReady(); }
    checkReady() {
      if (this.phase === 'arrange' && this.order.every(i => this.p[i].ready || this.p[i].off)) {
        this.phase = 'play'; const a = this.active(); this.turn = a[Math.floor(Math.random() * a.length)];
        this.say('ALL READY. ' + this.p[this.turn].name + ' GOES FIRST.');
      }
    }
    draw(id, i) {
      if (this.phase !== 'play' || this.turn !== id) return;
      const t = this.next(id); if (!t) return;
      const th = this.p[t].hand; i = i | 0; if (i < 0 || i >= th.length) return;
      const me = this.p[id], c = th.splice(i, 1)[0];
      me.hand.splice(Math.floor(Math.random() * (me.hand.length + 1)), 0, c); // slotted in at a random spot
      const r = pair(me.hand); me.hand = r.hand; this.disc.push(...r.drop);
      this.last = { n: this.seq = (this.seq || 0) + 1, from: t, to: id, c, m: r.drop.length > 0 };
      this.say(me.name + ' TOOK A CARD FROM ' + this.p[t].name + (r.drop.length ? ' // MATCH ' + r.drop[0][0].replace('T', '10') : ''));
      this.finish(id);
    }
    finish(from) {
      const a = this.active();
      if (a.length <= 1) { this.phase = 'over'; this.loser = a[0] || null; this.turn = null; this.say(this.loser ? this.p[this.loser].name + ' IS THE SUBJECT OF INTEREST' : 'GAME OVER'); }
      else this.turn = this.next(from);
    }
    reset() { // back to the table: new deck, shuffle again
      this.order.push(...this.spec.splice(0, Math.max(0, 8 - this.order.length)));
      this.order.forEach(i => { this.p[i].hand = []; this.p[i].ready = false; });
      this.last = null; this.phase = 'lobby'; this.deck = shuf(fresh()); this.sh = 0; this.by = ''; this.disc = []; this.loser = null; this.turn = null;
      this.log = ['NEW ROUND. SHUFFLE THE DECK.'];
    }
    leave(id) {
      const p = this.p[id]; if (!p) return; clearTimeout(p.to);
      if (this.spec.includes(id)) this.spec = this.spec.filter(i => i !== id);
      else {
        const nx = this.next(id), live = this.phase === 'play' || this.phase === 'arrange';
        if (live && nx && nx !== id) { const q = this.p[nx], r = pair(q.hand.concat(p.hand)); q.hand = r.hand; this.disc.push(...r.drop); }
        this.order = this.order.filter(i => i !== id);
        if (live) {
          if (this.order.length < 2) this.reset();
          else if (this.phase === 'play') { if (this.active().length <= 1) this.finish(nx); else if (this.turn === id) this.turn = nx; }
          else this.checkReady();
        }
      }
      delete this.p[id];
    }
    view(id) { // what one particular player is allowed to see
      const me = this.p[id], spec = this.spec.includes(id);
      const f = i => ({ id: i, name: this.p[i].name, color: this.p[i].color, n: this.p[i].hand.length, off: !!this.p[i].off, ready: !!this.p[i].ready, cam: this.p[i].cam !== false });
      const ghost = spec || (this.phase === 'play' && !!me && me.hand.length === 0); // spectators & finished players see every hand
      let hands = null; if (ghost) { hands = {}; this.order.forEach(i => { if (i !== id) hands[i] = this.p[i].hand; }); }
      return {
        phase: this.phase, turn: this.turn, target: this.phase === 'play' ? this.next(this.turn) : null, loser: this.loser,
        last: this.last && Object.assign({}, this.last, { c: ghost || id === this.last.from || id === this.last.to ? this.last.c : null }), host: this.hostId, round: this.round, pl: this.order.map(f), sp: this.spec.map(f), hand: me ? me.hand : [], hands, ghost,
        disc: this.disc.slice(-14), dn: this.disc.length, dk: this.deck.length, sh: this.sh, by: this.by, log: this.log.slice(-6)
      };
    }
  }
  Game.pair = pair; Game.fresh = fresh;
  root.Game = Game; if (typeof module !== 'undefined') module.exports = Game;
})(typeof window !== 'undefined' ? window : globalThis);
