'use strict';
/* Simulation de parties complètes avec de vrais clients WebSocket. */
process.env.T1324_BOT_FACTOR = process.env.T1324_BOT_FACTOR || '0.02'; // bots rapides pour la simulation
const assert = require('node:assert/strict');
const { server, rooms } = require('../server/index.js');
const R = require('../public/js/rules.js');

function client(port, name) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  const c = { ws, name, state: null, token: null, room: null, id: null, errors: [], states: 0, events: [], closed: false };
  c.send = (o) => ws.send(JSON.stringify(o));
  ws.onmessage = (m) => {
    const d = JSON.parse(m.data);
    if (d.t === 'joined') { c.token = d.token; c.room = d.room; c.id = d.you; }
    else if (d.t === 'state') { c.state = d; c.states++; c.events.push(...d.events); c.onState && c.onState(d); }
    else if (d.t === 'error') c.errors.push(d.code);
  };
  ws.onclose = () => { c.closed = true; };
  c.ready = new Promise((res) => { ws.onopen = res; });
  return c;
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 8000) {
  const t0 = Date.now();
  while (!fn()) { if (Date.now() - t0 > ms) throw new Error('timeout'); await wait(5); }
}

// Robot glouton : garde ses combinaisons, jette une carte isolée, ferme dès qu'il le peut.
function decide(c, opts) {
  const s = c.state;
  if (s.phase !== 'playing' || s.turn !== c.id) return null;
  const me = s.players.find((p) => p.id === c.id);
  if (s.turnPhase === 'draw') {
    if (s.offered) {
      const hand = s.hand.flat();
      const before = R.arrange(hand).leftover.length;
      const after = R.arrange(hand.concat(s.offered.card)).leftover.length;
      if (after < before) return { t: 'draw', from: 'discard' };
    }
    return { t: 'draw', from: 'pile' };
  }
  const hand = s.hand.flat();
  assert.equal(hand.length, 14, 'après la pioche : 14 cartes');
  const cands = R.closeCandidates(hand);
  if (cands.length) return { t: 'close', discard: cands[0].discard };
  if (opts.badCloseChance && Math.random() < opts.badCloseChance) return { t: 'close', discard: hand[hand.length - 1] };
  const a = R.arrange(hand);
  const pick = a.leftover.length ? a.leftover[Math.floor(Math.random() * a.leftover.length)] : hand[0];
  return { t: 'discard', card: pick };
}

function invariants(c, deckTotal) {
  const s = c.state;
  if (!s) return;
  // Confidentialité : seul mon jeu est transmis
  assert.ok(Array.isArray(s.hand));
  for (const p of s.players) assert.ok(!('hand' in p), 'les mains adverses ne sont jamais envoyées');
  if (s.phase === 'playing') {
    const inHands = s.players.reduce((n, p) => n + p.count, 0);
    const total = s.pile + s.dead + (s.offered ? 1 : 0) + inHands;
    assert.equal(total, deckTotal, `conservation des cartes (pile ${s.pile} + dead ${s.dead} + offerte ${s.offered ? 1 : 0} + mains ${inHands})`);
    const me = s.players.find((p) => p.id === s.you);
    if (!me.eliminated) assert.equal(s.hand.flat().length, me.count, 'ma disposition = ma main');
  }
}

/** n = humains (robots gloutons côté client), opts.bots = bots du serveur, opts.jokers = 0..4 */
async function playGame(n, opts = {}) {
  const port = server.address().port;
  const bots = opts.bots || 0;
  const jokers = opts.jokers === undefined ? 2 : opts.jokers;
  const deckTotal = 104 + jokers;
  const seats = n + bots;
  const cs = [];
  for (let i = 0; i < n; i++) { const c = client(port, `J${i + 1}`); await c.ready; cs.push(c); }
  cs[0].send({ t: 'create', name: 'J1' });
  await until(() => cs[0].room);
  for (let i = 1; i < n; i++) { cs[i].send({ t: 'join', room: cs[0].room, name: `J${i + 1}` }); }
  await until(() => cs.every((c) => c.state && c.state.players.length === n));
  for (let i = 0; i < bots; i++) cs[0].send({ t: 'addBot' });
  await until(() => cs.every((c) => c.state.players.length === seats));
  assert.equal(cs[0].state.players.filter((p) => p.bot).length, bots, 'les bots sont signalés');
  cs[0].send({ t: 'settings', jokers });
  if (opts.timer) cs[0].send({ t: 'settings', timer: opts.timer });
  await until(() => cs.every((c) => c.state.settings.jokers === jokers));
  cs[0].send({ t: 'start' });
  await until(() => cs.every((c) => c.state.phase === 'playing'));
  assert.ok(cs[0].state.offered && cs[0].state.offered.by === null, 'une carte est retournée sur la défausse au départ');

  let turns = 0, rounds = 0, badCloses = 0, reshuffles = 0;
  const seenPhase = new Set();
  const startedAt = Date.now();
  let reconnected = false;
  let lastSeq = -1;
  for (const c of cs) {
    c.onState = (st) => {
      assert.ok(st.seq >= lastSeq - 1000);
      invariants(c, deckTotal);
      seenPhase.add(st.phase);
      if (st.events.some((e) => e.e === 'badClose')) badCloses++;
      if (st.events.some((e) => e.e === 'reshuffle')) reshuffles++;
    };
  }
  while (cs[0].state.phase !== 'gameOver') {
    if (Date.now() - startedAt > 60000) throw new Error('partie trop longue');
    const st = cs[0].state;
    if (st.phase === 'roundEnd') {
      rounds++;
      // Les scores du résultat sont cohérents
      const res = st.result;
      assert.ok(res.players.length >= 2);
      for (const pr of res.players) {
        const cardsShown = pr.groups.flat().length + pr.leftover.length;
        if (pr.id === res.closer) { assert.equal(cardsShown, 13); assert.equal(pr.penalty, 0); }
        else {
          assert.equal(cardsShown, 13);
          if (pr.admitted) assert.equal(pr.penalty, pr.leftover.length); else assert.equal(pr.penalty, 13);
        }
        for (const g of pr.groups) assert.ok(R.analyzeMeld(g).valid);
        const p = st.players.find((q) => q.id === pr.id);
        assert.equal(p.score, pr.total);
        assert.equal(pr.eliminated, pr.total >= 24);
      }
      const closerP = st.players.find((q) => q.id === res.closer);
      assert.ok(!closerP.eliminated, 'le fermeur ne peut pas être éliminé');
      for (const c of cs) if (c.state.phase === 'roundEnd' && c.state.players.find((q) => q.id === c.id && !q.eliminated)) c.send({ t: 'ready' });
      await until(() => cs[0].state.phase !== 'roundEnd' || cs[0].state.round !== st.round, 3000);
      await wait(10);
      continue;
    }
    // Test de reconnexion une fois : coupe un client puis le reprend avec son jeton
    if (opts.reconnect && !reconnected && turns === 6) {
      reconnected = true;
      const victim = cs[1];
      const token = victim.token, room = victim.room;
      victim.ws.close();
      await until(() => victim.closed);
      const fresh = client(port, 'J2');
      await fresh.ready;
      fresh.onState = victim.onState;
      fresh.send({ t: 'resume', room, token });
      await until(() => fresh.state);
      assert.equal(fresh.id, victim.id, 'même identité après reconnexion');
      cs[1] = fresh;
    }
    const actor = cs.find((c) => c.state && c.state.phase === 'playing' && c.state.turn === c.id && !c.state.players.find((p) => p.id === c.id).eliminated);
    if (!actor) { await wait(5); continue; }
    const act = decide(actor, opts);
    if (!act) { await wait(5); continue; }
    const seqBefore = actor.states;
    actor.send(act);
    turns++;
    try { await until(() => actor.states > seqBefore || actor.state.phase !== 'playing', 3000); } catch (e) { console.error('action sans réponse', JSON.stringify(act), 'erreurs:', actor.errors, 'tour:', actor.state.turn, actor.id, actor.state.turnPhase);
      const room = rooms.get(actor.room); const pl = room.players.find((q) => q.id === actor.id);
      console.error('SERVEUR: phase', room.phase, 'turn', room.players[room.turn] && room.players[room.turn].id, room.turnPhase, 'seq', room.seq, 'client seq', actor.state.seq, 'main serveur', pl.hand.length, 'inclut?', pl.hand.includes(act.card), 'ws?', !!pl.ws, 'connected', pl.connected, 'ws.closed', pl.ws && pl.ws.closed);
      throw e; }
    await wait(22);
  }
  const final = cs[0].state;
  assert.ok(final.winner);
  assert.equal(final.players.filter((p) => !p.eliminated).length, 1);
  assert.equal(final.players.find((p) => p.id === final.winner).eliminated, false);
  for (const c of cs) c.ws.close();
  return { jokers, bots, turns, rounds, badCloses, reshuffles, winner: final.players.find((p) => p.id === final.winner).name, scores: final.players.map((p) => p.score) };
}

(async () => {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const results = [];
  for (const n of [2, 3, 4, 6]) {
    const r = await playGame(n, { badCloseChance: 0.04, reconnect: n === 3 });
    results.push({ joueurs: n, ...r });
    console.log(`✔ ${n} joueurs :`, JSON.stringify(r));
  }
  // Jokers réglables : de 0 à 4
  for (const jokers of [0, 1, 3, 4]) {
    const r = await playGame(3, { jokers });
    console.log(`✔ 3 joueurs, ${jokers} joker(s) :`, JSON.stringify(r));
  }
  // Un humain seul contre des bots, puis un salon mixte plein
  for (const [n, bots] of [[1, 1], [1, 3], [2, 4], [1, 5]]) {
    const r = await playGame(n, { bots, jokers: 2 });
    console.log(`✔ ${n} humain(s) + ${bots} bot(s) :`, JSON.stringify(r));
  }
  console.log('Simulation terminée sans erreur.');
  process.exit(0);
})().catch((e) => { console.error('✘ ÉCHEC', e); process.exit(1); });
