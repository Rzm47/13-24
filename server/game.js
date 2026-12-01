'use strict';
/*
 * Logique d'une salle de 13-24 — le serveur est l'autorité :
 * les mains restent secrètes, chaque action est validée ici.
 */
const crypto = require('crypto');
const Rules = require('../public/js/rules.js');
const Bot = require('./bot');

const MAX_PLAYERS = 6;
const MIN_PLAYERS = 2;
const TIMERS = [0, 30, 60, 90, 120];
const GRACE_DISCONNECT_MS = Number(process.env.T1324_GRACE_MS) || 15000; // un joueur déconnecté pendant son tour est « joué » automatiquement
const LOBBY_GRACE_MS = 20000;
// Prénoms des bots, en trois familles pour qu'une table ne ressemble pas à une liste d'un seul pays.
// Noms courts (7 lettres max) : ils doivent tenir dans les vignettes des adversaires.
const BOT_POOLS = [
  ['Nour', 'Sami', 'Lina', 'Karim', 'Salma', 'Walid', 'Yasmine', 'Mehdi', 'Amel', 'Rayan', 'Dalia', 'Hakim', 'Soraya', 'Idris', 'Leïla', 'Tarek', 'Meriem', 'Anis'],
  ['Camille', 'Hugo', 'Élodie', 'Mathis', 'Chloé', 'Louis', 'Julie', 'Théo', 'Giulia', 'Marco', 'Elena', 'Lukas', 'Sofia', 'Mateo', 'Anna', 'Piotr', 'Inès', 'Paul'],
  ['Emma', 'Jack', 'Olivia', 'Noah', 'Ava', 'Ethan', 'Mia', 'Aiko', 'Kenji', 'Priya', 'Arjun', 'Amara', 'Kwame', 'Zara', 'Omar', 'Lucas', 'Nina', 'Diego'],
];
const plain = (s) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const BOT_DRAW_MS = [1100, 2000];     // le bot « réfléchit » avant de piocher…
const BOT_DISCARD_MS = [900, 1600];   // …puis avant de défausser, pour qu'on puisse suivre
const BOT_FACTOR = process.env.T1324_BOT_FACTOR !== undefined ? Number(process.env.T1324_BOT_FACTOR) : 1; // 0 = instantané (tests)
const NEXT_ROUND_BOTS_MS = 6000;      // il ne reste que des bots : on enchaîne la manche suivante
const rndInt = (n) => crypto.randomInt(n);

function cleanName(raw, fallback) {
  let s = String(raw == null ? '' : raw)
    .replace(/[\u0000-\u001f\u007f<>‎‏‪-‮]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  s = Array.from(s).slice(0, 16).join('');
  return s || fallback;
}

class Room {
  constructor(code) {
    this.code = code;
    this.players = [];
    this.hostId = null;
    this.phase = 'lobby'; // lobby | playing | roundEnd | gameOver
    this.settings = { timer: 0, jokers: Rules.DEFAULT_JOKERS };
    this.round = 0;
    this.starter = -1;
    this.turn = -1;
    this.turnPhase = null; // draw | discard
    this.turnStartedAt = 0;
    this.deadline = null;
    this.pile = [];
    this.dead = []; // cartes retournées face cachée au fond de la défausse
    this.offered = null; // { card, by } — seule carte visible de la défausse
    this.result = null;
    this.winner = null;
    this.history = [];
    this.roundPens = {};
    this.seq = 0;
    this.nextPid = 1;
    this.timerHandle = null;
    this.botHandle = null;
    this.nextHandle = null;
    this.createdAt = Date.now();
    this.lastActivity = Date.now();
  }

  /* ----------------------------- joueurs ----------------------------- */

  addPlayer(rawName) {
    const base = cleanName(rawName, `Joueur ${this.players.length + 1}`);
    let name = base;
    let k = 2;
    while (this.players.some((p) => p.name === name)) name = `${base} (${k++})`;
    const p = this.makePlayer(name);
    this.players.push(p);
    if (!this.hostId) this.hostId = p.id;
    return p;
  }

  makePlayer(name) {
    return {
      id: `p${this.nextPid++}`,
      token: crypto.randomBytes(16).toString('hex'),
      name,
      bot: false,
      ws: null,
      connected: false,
      disconnectedAt: 0,
      score: 0,
      eliminated: false,
      left: false,
      hand: [],
      layout: [],
      ready: false,
      lastDrawn: null,
      removeTimer: null,
    };
  }

  /**
   * Prénom varié pour un nouveau bot : on prend dans la famille la moins représentée à la table,
   * sans reprendre un prénom déjà présent (même sans accents ni majuscules) ni, si possible, une initiale déjà prise.
   */
  pickBotName() {
    const taken = new Set(this.players.map((q) => plain(q.name)));
    const initials = new Set([...taken].map((n) => n[0]));
    const count = BOT_POOLS.map((pool) => this.players.filter((q) => q.bot && pool.includes(q.name)).length);
    const order = BOT_POOLS.map((_, i) => i).sort((a, b) => count[a] - count[b] || rndInt(3) - 1);
    const ok = (n) => !taken.has(plain(n));
    for (const strict of [true, false]) {
      for (const i of order) {
        const cands = BOT_POOLS[i].filter((n) => ok(n) && (!strict || !initials.has(plain(n)[0])));
        if (cands.length) return cands[rndInt(cands.length)];
      }
    }
    return `Bot ${this.nextPid}`;
  }

  /** Ajoute un joueur contrôlé par le serveur (toujours « connecté »). */
  addBot() {
    const p = this.makePlayer(this.pickBotName());
    p.bot = true;
    p.connected = true;
    this.players.push(p);
    return p;
  }

  byId(id) { return this.players.find((p) => p.id === id); }
  byToken(tok) { return this.players.find((p) => p.token === tok); }
  seatOf(p) { return this.players.indexOf(p); }
  active() { return this.players.filter((p) => !p.eliminated); }
  connectedCount() { return this.players.filter((p) => p.connected && !p.bot).length; }
  /** Aucun humain connecté (les bots seuls ne font pas vivre une salle). */
  isEmpty() { return this.connectedCount() === 0; }

  attach(p, ws) {
    if (p.ws && p.ws !== ws) { const old = p.ws; p.ws = null; try { old.close(4000); } catch (_) { /* */ } }
    clearTimeout(p.removeTimer);
    p.ws = ws;
    p.connected = true;
    this.lastActivity = Date.now();
    if (this.phase === 'playing') { this.armTimer(); this.scheduleBot(); }
    this.push();
  }

  detach(p, ws) {
    if (p.ws !== ws) return; // déjà remplacé par une connexion plus récente
    p.ws = null;
    p.connected = false;
    p.disconnectedAt = Date.now();
    this.lastActivity = Date.now();
    if (this.phase === 'lobby') {
      clearTimeout(p.removeTimer);
      p.removeTimer = setTimeout(() => {
        if (!p.connected && this.phase === 'lobby' && this.byId(p.id)) { this.removePlayer(p); this.push(); }
      }, LOBBY_GRACE_MS);
      p.removeTimer.unref();
    }
    if (this.phase === 'playing' && this.players[this.turn] === p) this.armTimer();
    this.push();
  }

  /** Retire (salon) ou élimine (partie en cours) un joueur. */
  removePlayer(p, leftVoluntarily = false) {
    clearTimeout(p.removeTimer);
    if (this.phase === 'lobby') {
      this.players = this.players.filter((q) => q !== p);
    } else if (!p.eliminated) {
      p.eliminated = true;
      p.left = true;
      p.score = Math.max(p.score, Rules.ELIMINATION);
      if (this.phase === 'playing') {
        this.dead.push(...p.hand);
        p.hand = [];
        p.layout = [];
        if (this.offered && this.offered.by === p.id) { /* sa défausse reste offerte */ }
      }
    }
    if (this.hostId === p.id) {
      const next = this.players.find((q) => q !== p && !q.bot && q.connected && !q.left) || this.players.find((q) => q !== p && !q.bot && !q.left);
      this.hostId = next ? next.id : null;
    }
    if (this.phase === 'playing') {
      const wasTurn = this.players[this.turn] === p;
      if (this.active().length <= 1) return this.finishGame();
      if (wasTurn) this.advanceTurn();
    } else if (this.phase === 'roundEnd') {
      if (this.active().length <= 1) this.finishGame();
      else this.maybeStartNext();
    }
  }

  /* ------------------------------ messages --------------------------- */

  err(p, code) {
    if (p.ws) p.ws.send(JSON.stringify({ t: 'error', code }));
  }

  handle(p, msg) {
    this.lastActivity = Date.now();
    switch (msg.t) {
      case 'settings': return this.onSettings(p, msg);
      case 'start': return this.onStart(p);
      case 'layout': return this.onLayout(p, msg.groups);
      case 'draw': return this.onDraw(p, msg.from);
      case 'discard': return this.onDiscard(p, msg.card);
      case 'close': return this.onClose(p, msg.discard);
      case 'ready': return this.onReady(p);
      case 'next': return this.onNext(p);
      case 'rematch': return this.onRematch(p);
      case 'kick': return this.onKick(p, msg.id);
      case 'addBot': return this.onAddBot(p);
      case 'sync': return this.push([], p);
      default: return this.err(p, 'bad_message');
    }
  }

  onSettings(p, msg) {
    if (p.id !== this.hostId || this.phase !== 'lobby') return this.err(p, 'not_host');
    if (msg.timer !== undefined) {
      const t = Number(msg.timer);
      if (TIMERS.includes(t)) this.settings.timer = t;
    }
    if (msg.jokers !== undefined) {
      const j = Number(msg.jokers);
      if (Number.isInteger(j) && j >= 0 && j <= Rules.MAX_JOKERS) this.settings.jokers = j;
    }
    this.push();
  }

  onAddBot(p) {
    if (p.id !== this.hostId) return this.err(p, 'not_host');
    if (this.phase !== 'lobby') return this.err(p, 'bad_phase');
    if (this.players.length >= MAX_PLAYERS) return this.err(p, 'room_full');
    this.addBot();
    this.push();
  }

  onStart(p) {
    if (p.id !== this.hostId) return this.err(p, 'not_host');
    if (this.phase !== 'lobby') return this.err(p, 'bad_phase');
    if (this.players.length < MIN_PLAYERS) return this.err(p, 'not_enough_players');
    for (const q of this.players) { q.score = 0; q.eliminated = false; q.left = false; }
    this.round = 0;
    this.history = [];
    this.winner = null;
    this.starter = -1;
    this.startRound();
  }

  onLayout(p, groups) {
    if (p.eliminated || !p.hand.length) return;
    if (!Array.isArray(groups) || groups.length > 20) return;
    const inHand = new Set(p.hand);
    const used = new Set();
    const out = [];
    for (const g of groups) {
      if (!Array.isArray(g)) continue;
      const clean = [];
      for (const id of g) {
        if (Number.isInteger(id) && inHand.has(id) && !used.has(id)) { used.add(id); clean.push(id); }
      }
      if (clean.length) out.push(clean);
    }
    const missing = p.hand.filter((id) => !used.has(id));
    if (missing.length) out.push(missing);
    p.layout = out;
    // Pas de diffusion : la disposition de la main est privée.
  }

  onDraw(p, from) {
    if (this.phase !== 'playing' || this.players[this.turn] !== p || this.turnPhase !== 'draw') return this.err(p, 'not_your_turn');
    if (from !== 'pile' && from !== 'discard') return this.err(p, 'bad_message');
    if (from === 'discard' && !this.offered) return this.err(p, 'no_discard');
    const ev = [];
    if (!this._draw(p, from, ev)) return this.err(p, 'no_cards');
    this.push(ev);
  }

  onDiscard(p, card) {
    if (this.phase !== 'playing' || this.players[this.turn] !== p) return this.err(p, 'not_your_turn');
    if (this.turnPhase !== 'discard') return this.err(p, 'draw_first');
    if (!Number.isInteger(card) || !p.hand.includes(card)) return this.err(p, 'bad_card');
    const ev = [];
    this._discard(p, card, ev);
    this.push(ev);
  }

  onClose(p, discard) {
    if (this.phase !== 'playing' || this.players[this.turn] !== p) return this.err(p, 'not_your_turn');
    if (this.turnPhase !== 'discard') return this.err(p, 'draw_first');
    if (!Number.isInteger(discard) || !p.hand.includes(discard)) return this.err(p, 'bad_card');
    const rest = p.hand.filter((id) => id !== discard);
    const arr = Rules.arrange(rest);
    if (arr.admitted && arr.leftover.length === 0) this.endRound(p, discard, arr);
    else this.refuseClose(p, discard);
  }

  onReady(p) {
    if (this.phase !== 'roundEnd' || p.eliminated) return;
    p.ready = true;
    this.push();
    this.maybeStartNext();
  }

  onNext(p) {
    if (p.id !== this.hostId) return this.err(p, 'not_host');
    if (this.phase !== 'roundEnd') return this.err(p, 'bad_phase');
    this.startRound();
  }

  onRematch(p) {
    if (p.id !== this.hostId) return this.err(p, 'not_host');
    if (this.phase !== 'gameOver') return this.err(p, 'bad_phase');
    this.players = this.players.filter((q) => q.connected && !q.left);
    for (const q of this.players) {
      q.score = 0; q.eliminated = false; q.left = false; q.hand = []; q.layout = []; q.ready = false; q.lastDrawn = null;
    }
    if (!this.players.find((q) => q.id === this.hostId)) { const h = this.players.find((q) => !q.bot); this.hostId = h ? h.id : null; }
    this.phase = 'lobby';
    this.round = 0;
    this.history = [];
    this.result = null;
    this.winner = null;
    this.starter = -1;
    this.turn = -1;
    this.turnPhase = null;
    this.offered = null;
    this.pile = [];
    this.dead = [];
    this.roundPens = {};
    this.push();
  }

  onKick(p, id) {
    if (p.id !== this.hostId) return this.err(p, 'not_host');
    const t = this.byId(id);
    if (!t || t === p) return;
    if (this.phase === 'lobby') {
      const ws = t.ws;
      this.removePlayer(t);
      if (ws) { try { ws.send(JSON.stringify({ t: 'kicked' })); ws.close(4001); } catch (_) { /* */ } }
      this.push();
    } else if (!t.connected && !t.eliminated) {
      this.removePlayer(t);
      this.push([{ e: 'removed', who: t.id }]);
    }
  }

  /** Départ volontaire (bouton « Quitter »). */
  leave(p) {
    if (!this.byId(p.id)) return;
    const ws = p.ws;
    p.ws = null;
    p.connected = false;
    this.removePlayer(p, true);
    if (ws) { try { ws.close(1000); } catch (_) { /* */ } }
    this.push();
  }

  /* ------------------------------ manches ---------------------------- */

  startRound() {
    clearTimeout(this.timerHandle);
    clearTimeout(this.botHandle);
    clearTimeout(this.nextHandle);
    const deck = Rules.shuffle(Rules.deckIds(this.settings.jokers), rndInt);
    const act = this.active();
    for (const p of act) {
      p.hand = deck.splice(0, Rules.HAND_SIZE);
      p.layout = Rules.layoutBySuit(p.hand);
      p.ready = false;
      p.lastDrawn = null;
    }
    // Comme à la table : la première carte du talon est retournée sur la défausse.
    // Le premier joueur peut la prendre, ou piocher (elle est alors écartée).
    this.offered = { card: deck.pop(), by: null };
    this.pile = deck;
    this.dead = [];
    this.result = null;
    this.roundPens = {};
    this.round += 1;
    if (this.starter < 0) {
      this.starter = this.players.indexOf(act[rndInt(act.length)]);
    } else {
      this.starter = this.nextActiveSeat(this.starter);
    }
    this.phase = 'playing';
    this.turn = this.starter;
    this.turnPhase = 'draw';
    this.beginTurn();
    this.push([{ e: 'deal', round: this.round, starter: this.players[this.turn].id }]);
  }

  nextActiveSeat(from) {
    const n = this.players.length;
    for (let k = 1; k <= n; k++) {
      const i = (from + k) % n;
      if (!this.players[i].eliminated) return i;
    }
    return from;
  }

  beginTurn() {
    this.turnStartedAt = Date.now();
    this.deadline = this.settings.timer > 0 ? this.turnStartedAt + this.settings.timer * 1000 : null;
    this.armTimer();
    this.scheduleBot();
  }

  advanceTurn() {
    this.turn = this.nextActiveSeat(this.turn);
    this.turnPhase = 'draw';
    this.beginTurn();
  }

  armTimer() {
    clearTimeout(this.timerHandle);
    this.timerHandle = null;
    if (this.phase !== 'playing') return;
    const cur = this.players[this.turn];
    if (!cur) return;
    let at = this.deadline || Infinity;
    if (!cur.connected) {
      at = Math.min(at, Math.max(cur.disconnectedAt, this.turnStartedAt) + GRACE_DISCONNECT_MS);
    }
    if (at === Infinity) return;
    this.timerHandle = setTimeout(() => this.autoplay(), Math.max(0, at - Date.now()));
    this.timerHandle.unref();
  }

  /** Temps écoulé (ou joueur déconnecté) : pioche, puis défausse la carte piochée. */
  autoplay() {
    if (this.phase !== 'playing') return;
    const p = this.players[this.turn];
    if (!p) return;
    const ev = [];
    if (this.turnPhase === 'draw' && !this._draw(p, 'pile', ev)) return;
    const card = p.lastDrawn != null && p.hand.includes(p.lastDrawn) ? p.lastDrawn : p.hand[p.hand.length - 1];
    this._discard(p, card, ev);
    ev.push({ e: 'autoplay', by: p.id });
    this.push(ev);
  }

  /* ---- bots ---- */

  /** Si c'est au tour d'un bot, programme sa prochaine action (piocher, puis défausser/fermer). */
  scheduleBot() {
    clearTimeout(this.botHandle);
    this.botHandle = null;
    if (this.phase !== 'playing') return;
    const p = this.players[this.turn];
    if (!p || !p.bot || p.eliminated || this.isEmpty()) return; // personne ne regarde : on attend
    const [lo, hi] = this.turnPhase === 'draw' ? BOT_DRAW_MS : BOT_DISCARD_MS;
    this.botHandle = setTimeout(() => this.botStep(p), (lo + rndInt(hi - lo)) * BOT_FACTOR);
    this.botHandle.unref();
  }

  botStep(p) {
    this.botHandle = null;
    if (this.phase !== 'playing' || this.players[this.turn] !== p || p.eliminated || this.isEmpty()) return;
    try {
      const ev = [];
      if (this.turnPhase === 'draw') {
        const from = Bot.chooseDraw(p.hand, this.offered ? this.offered.card : null);
        if (!this._draw(p, from, ev)) return;
        this.push(ev);
        this.scheduleBot(); // la défausse viendra un instant plus tard
        return;
      }
      const move = Bot.chooseDiscard(p.hand);
      if (move.close) {
        const arr = Rules.arrange(p.hand.filter((id) => id !== move.discard));
        if (arr.admitted && arr.leftover.length === 0) return this.endRound(p, move.discard, arr);
      }
      this._discard(p, move.discard, ev);
      this.push(ev);
    } catch (e) {
      console.error('[bot]', e && e.stack || e);
      this.autoplay(); // filet de sécurité : le tour est joué quand même
    }
  }

  /* ---- primitives (mutent l'état, ajoutent des évènements) ---- */

  _draw(p, from, ev) {
    let cardId;
    if (from === 'discard') {
      if (!this.offered) return false;
      cardId = this.offered.card;
      this.offered = null;
      ev.push({ e: 'draw', by: p.id, from: 'discard', card: cardId });
    } else {
      let refused = null;
      if (this.offered) {
        refused = this.offered.card;
        this.dead.push(refused); // retournée face cachée au fond de la défausse
        this.offered = null;
      }
      if (!this.pile.length) {
        if (!this.dead.length) return false;
        this.pile = Rules.shuffle(this.dead, rndInt);
        this.dead = [];
        ev.push({ e: 'reshuffle' });
      }
      cardId = this.pile.pop();
      ev.push({ e: 'draw', by: p.id, from: 'pile', refused, priv: { card: cardId } });
    }
    p.hand.push(cardId);
    p.layout.push([cardId]);
    p.lastDrawn = cardId;
    this.turnPhase = 'discard';
    return true;
  }

  _discard(p, cardId, ev) {
    p.hand = p.hand.filter((id) => id !== cardId);
    p.layout = p.layout.map((g) => g.filter((id) => id !== cardId)).filter((g) => g.length);
    this.offered = { card: cardId, by: p.id };
    ev.push({ e: 'discard', by: p.id, card: cardId });
    this.advanceTurn();
  }

  /* ---- fermeture ---- */

  endRound(closer, discardId, arr) {
    clearTimeout(this.timerHandle);
    const results = [];
    const pens = Object.assign({}, this.roundPens);
    for (const p of this.active()) {
      let groups, leftover, penalty, admitted;
      if (p === closer) {
        groups = arr.melds; leftover = []; penalty = 0; admitted = true;
      } else {
        const r = Rules.penaltyOf(p.hand);
        groups = r.melds; leftover = r.leftover; penalty = r.penalty; admitted = r.admitted;
      }
      const refused = this.roundPens[p.id] || 0;
      p.score += penalty;
      pens[p.id] = refused + penalty;
      results.push({ id: p.id, groups, leftover, penalty, refused, admitted, total: p.score, eliminated: false });
    }
    for (const r of results) {
      const p = this.byId(r.id);
      if (p.score >= Rules.ELIMINATION) { p.eliminated = true; r.eliminated = true; }
    }
    this.result = { round: this.round, closer: closer.id, discard: discardId, players: results };
    this.history.push({ round: this.round, closer: closer.id, pens });
    this.roundPens = {};
    this.offered = null;
    clearTimeout(this.botHandle);
    for (const p of this.players) { p.hand = []; p.layout = []; p.ready = !!p.bot; } // les bots sont toujours prêts
    this.turnPhase = null;
    this.deadline = null;
    const left = this.active();
    if (left.length <= 1) {
      this.phase = 'gameOver';
      this.winner = left[0] ? left[0].id : closer.id;
    } else {
      this.phase = 'roundEnd';
      // Plus aucun humain en jeu (tous éliminés) : personne ne cliquera « prêt », les bots enchaînent.
      if (!left.some((q) => !q.bot)) {
        this.nextHandle = setTimeout(() => this.maybeStartNext(), NEXT_ROUND_BOTS_MS * BOT_FACTOR);
        this.nextHandle.unref();
      }
    }
    this.push([{ e: 'close', by: closer.id, discard: discardId }]);
  }

  refuseClose(p, discardId) {
    const shown = p.layout.map((g) => g.filter((id) => id !== discardId)).filter((g) => g.length);
    p.hand = p.hand.filter((id) => id !== discardId);
    p.layout = shown.map((g) => g.slice());
    p.score += Rules.MAX_PENALTY;
    this.roundPens[p.id] = (this.roundPens[p.id] || 0) + Rules.MAX_PENALTY;
    this.offered = { card: discardId, by: p.id };
    const eliminated = p.score >= Rules.ELIMINATION;
    const ev = [{
      e: 'badClose', by: p.id, groups: shown, discard: discardId,
      penalty: Rules.MAX_PENALTY, total: p.score, eliminated,
    }];
    if (eliminated) {
      p.eliminated = true;
      this.dead.push(...p.hand);
      p.hand = [];
      p.layout = [];
      if (this.active().length <= 1) {
        this.history.push({ round: this.round, closer: null, pens: Object.assign({}, this.roundPens), aborted: true });
        this.roundPens = {};
        this.finishGame(ev);
        return;
      }
    }
    this.advanceTurn();
    this.push(ev);
  }

  finishGame(ev = []) {
    clearTimeout(this.timerHandle);
    clearTimeout(this.botHandle);
    const left = this.active();
    this.phase = 'gameOver';
    this.winner = left[0] ? left[0].id : null;
    this.turnPhase = null;
    this.deadline = null;
    this.push(ev);
  }

  maybeStartNext() {
    if (this.phase !== 'roundEnd') return;
    const waiting = this.active().filter((p) => p.connected);
    if (waiting.length && waiting.every((p) => p.ready)) this.startRound();
  }

  /* ------------------------------ diffusion -------------------------- */

  view(p, events) {
    const turnP = this.phase === 'playing' ? this.players[this.turn] : null;
    return {
      t: 'state',
      seq: this.seq,
      now: Date.now(),
      room: this.code,
      you: p.id,
      host: this.hostId,
      phase: this.phase,
      settings: this.settings,
      round: this.round,
      starter: this.starter >= 0 && this.players[this.starter] ? this.players[this.starter].id : null,
      players: this.players.map((q) => ({
        id: q.id, name: q.name, score: q.score, eliminated: q.eliminated, left: q.left,
        connected: q.connected, count: q.hand.length, ready: q.ready, bot: !!q.bot,
      })),
      turn: turnP ? turnP.id : null,
      turnPhase: turnP ? this.turnPhase : null,
      deadline: turnP ? this.deadline : null,
      pile: this.pile.length,
      dead: this.dead.length,
      offered: this.offered,
      hand: p.eliminated ? [] : p.layout,
      result: this.result,
      winner: this.winner,
      history: this.history,
      events: (events || []).map((e) => {
        if (!e.priv) return e;
        const { priv, ...pub } = e;
        return e.by === p.id ? { ...pub, ...priv } : pub;
      }),
    };
  }

  push(events = [], only = null) {
    this.seq += 1;
    for (const p of this.players) {
      if (only && p !== only) continue;
      if (p.ws) p.ws.send(JSON.stringify(this.view(p, only ? [] : events)));
    }
  }

  destroy() {
    clearTimeout(this.timerHandle);
    clearTimeout(this.botHandle);
    clearTimeout(this.nextHandle);
    for (const p of this.players) clearTimeout(p.removeTimer);
  }
}

module.exports = { Room, MAX_PLAYERS, MIN_PLAYERS, cleanName, TIMERS, BOT_POOLS };
