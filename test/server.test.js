'use strict';
process.env.T1324_GRACE_MS = '60';
process.env.T1324_BOT_FACTOR = '0'; // les bots jouent instantanément dans les tests
const test = require('node:test');
const assert = require('node:assert/strict');
const { Room, BOT_POOLS } = require('../server/game.js');
const R = require('../public/js/rules.js');

const SUIT = { S: 0, H: 1, D: 2, C: 3 };
const RANK = { A: 1, J: 11, Q: 12, K: 13 };
const c = (r, s) => SUIT[s] * 13 + (RANK[r] || r) - 1;
const J = (i = 0) => 104 + i;

function fakeWs() {
  const w = { msgs: [], closed: false };
  w.send = (m) => { w.msgs.push(JSON.parse(m)); return true; };
  w.close = () => { w.closed = true; };
  w.last = () => w.msgs.filter((m) => m.t === 'state').pop();
  return w;
}
function room(n = 3) {
  const r = new Room('0001');
  const ps = [];
  for (let i = 0; i < n; i++) {
    const p = r.addPlayer('J' + (i + 1));
    p.fake = fakeWs();
    r.attach(p, p.fake);
    ps.push(p);
  }
  return { r, ps };
}
// Place des mains connues et donne la main à `ps[turn]`.
function rig(r, hands, { turn = 0, phase = 'discard', offered = null } = {}) {
  hands.forEach((h, i) => { r.players[i].hand = h.slice(); r.players[i].layout = [h.slice()]; });
  r.turn = turn; r.turnPhase = phase; r.offered = offered;
  r.phase = 'playing';
}
const VALID_14 = [c(5, 'S'), c(6, 'S'), c(7, 'S'), c(8, 'H'), c(8, 'C'), c(8, 'D'), c(2, 'C'), c(3, 'C'), c(4, 'C'), c(5, 'C'), c(9, 'D'), J(), c('J', 'D'), c('K', 'H')];

test('démarrage : 13 cartes chacun, pioche = reste, ouverture au hasard puis rotation', () => {
  const { r, ps } = room(4);
  r.handle(ps[0], { t: 'start' });
  assert.equal(r.phase, 'playing');
  for (const p of ps) assert.equal(p.hand.length, 13);
  assert.equal(r.pile.length, 106 - 52 - 1, 'une carte du talon est retournée sur la défausse');
  assert.equal(r.offered.by, null, 'carte de départ : elle n’appartient à personne');
  const first = r.turn;
  // fermer la manche rapidement : on fabrique une fermeture valide
  const hands = ps.map((p, i) => (i === first ? VALID_14 : p.hand));
  rig(r, hands, { turn: first, phase: 'discard' });
  r.handle(ps[first], { t: 'close', discard: c('K', 'H') });
  assert.equal(r.phase, 'roundEnd');
  for (const p of ps) p.fake.msgs.length = 0;
  r.players.forEach((p) => r.handle(p, { t: 'ready' }));
  assert.equal(r.phase, 'playing');
  assert.equal(r.turn, (first + 1) % 4, "l'ouverture passe au joueur suivant");
});

test('premier tour : une carte est déjà sur la défausse ; piocher l’écarte face cachée', () => {
  const { r, ps } = room(3);
  r.handle(ps[0], { t: 'start' });
  const cur = r.players[r.turn];
  const flipped = r.offered.card;
  assert.ok(Number.isInteger(flipped));
  assert.ok(!r.pile.includes(flipped), 'la carte retournée n’est plus dans le talon');
  r.handle(cur, { t: 'draw', from: 'pile' });
  assert.equal(cur.hand.length, 14);
  assert.ok(!cur.hand.includes(flipped));
  assert.equal(r.dead.at(-1), flipped, 'carte de départ refusée : face cachée au fond de la défausse');
  const card = cur.hand[3];
  r.handle(cur, { t: 'discard', card });
  assert.equal(r.offered.card, card);
  const next = r.players[r.turn];
  assert.notEqual(next, cur);
  r.handle(next, { t: 'draw', from: 'pile' }); // refuse
  assert.equal(r.offered, null);
  assert.equal(r.dead.at(-1), card, 'carte refusée au fond de la défausse, face cachée');
  assert.equal(next.hand.length, 14);
});

test('premier tour : le premier joueur peut prendre la carte retournée', () => {
  const { r, ps } = room(2);
  r.handle(ps[0], { t: 'start' });
  const cur = r.players[r.turn];
  const flipped = r.offered.card;
  const pileBefore = r.pile.length;
  r.handle(cur, { t: 'draw', from: 'discard' });
  assert.ok(cur.hand.includes(flipped));
  assert.equal(cur.hand.length, 14);
  assert.equal(r.offered, null);
  assert.equal(r.pile.length, pileBefore, 'le talon n’a pas bougé');
  assert.equal(r.dead.length, 0);
  const ev = cur.fake.last().events.find((e) => e.e === 'draw');
  assert.equal(ev.from, 'discard');
  assert.equal(ev.card, flipped);
});

test('prendre la défausse', () => {
  const { r, ps } = room(2);
  r.handle(ps[0], { t: 'start' });
  const a = r.players[r.turn];
  r.handle(a, { t: 'draw', from: 'pile' });
  const card = a.hand[0];
  const deadBefore = r.dead.length;
  r.handle(a, { t: 'discard', card });
  const b = r.players[r.turn];
  r.handle(b, { t: 'draw', from: 'discard' });
  assert.ok(b.hand.includes(card));
  assert.equal(r.offered, null);
  assert.equal(r.dead.length, deadBefore);
});

test('défausse obligatoire : on ne peut pas passer, ni jouer hors tour', () => {
  const { r, ps } = room(3);
  r.handle(ps[0], { t: 'start' });
  const cur = r.players[r.turn];
  const other = ps.find((p) => p !== cur);
  r.handle(other, { t: 'draw', from: 'pile' });
  assert.equal(other.fake.msgs.filter((m) => m.t === 'error').pop().code, 'not_your_turn');
  r.handle(cur, { t: 'discard', card: cur.hand[0] });
  assert.equal(cur.fake.msgs.filter((m) => m.t === 'error').pop().code, 'draw_first');
  r.handle(cur, { t: 'draw', from: 'pile' });
  r.handle(cur, { t: 'draw', from: 'pile' });
  assert.equal(cur.fake.msgs.filter((m) => m.t === 'error').pop().code, 'not_your_turn', 'on ne pioche pas deux fois');
  r.handle(cur, { t: 'discard', card: 9999 });
  assert.equal(cur.fake.msgs.filter((m) => m.t === 'error').pop().code, 'bad_card');
});

test('pioche épuisée : la défausse (y compris les cartes retournées) est mélangée', () => {
  const { r, ps } = room(2);
  r.handle(ps[0], { t: 'start' });
  const cur = r.players[r.turn];
  r.dead = r.pile.splice(0, r.pile.length); // pioche vide, tout au fond de la défausse
  const before = r.dead.length;
  r.handle(cur, { t: 'draw', from: 'pile' });
  assert.equal(cur.hand.length, 14);
  assert.equal(r.dead.length, 0);
  // la carte retournée au départ, refusée, rejoint la défausse avant le mélange
  assert.equal(r.pile.length, before + 1 - 1);
  assert.ok(cur.fake.last().events.some((e) => e.e === 'reshuffle'));
});

test('fermeture valide : le fermeur marque 0, les perdants selon leurs cartes', () => {
  const { r, ps } = room(3);
  r.handle(ps[0], { t: 'start' });
  const loser1 = [c(2, 'S'), c(3, 'S'), c(4, 'S'), c(9, 'H'), c(9, 'D'), c(9, 'C'), c('K', 'S'), c('Q', 'D'), c(7, 'D'), c(6, 'H'), c(2, 'D'), c(10, 'C'), c('A', 'H')];
  const loser2 = [c(2, 'H'), c(5, 'H'), c(8, 'H'), c(2, 'D'), c(5, 'D'), c(8, 'D'), c(2, 'C'), c(5, 'C'), c(8, 'C'), c('J', 'S'), c('Q', 'S'), c('K', 'D'), J()];
  rig(r, [VALID_14, loser1, loser2], { turn: 0 });
  r.handle(ps[0], { t: 'close', discard: c('K', 'H') });
  assert.equal(r.phase, 'roundEnd');
  const res = r.result;
  const by = Object.fromEntries(res.players.map((x) => [x.id, x]));
  assert.equal(by.p1.penalty, 0);
  assert.equal(by.p1.groups.flat().length, 13);
  assert.equal(by.p2.admitted, true);
  assert.equal(by.p2.penalty, 13 - 6 - 0, 'franche 2-3-4♠ + brelan 9 = 6 cartes combinées, 7 restent');
  assert.equal(by.p3.admitted, false, 'aucune suite sans joker → 13 points');
  assert.equal(by.p3.penalty, 13);
  assert.equal(ps[0].score, 0);
  assert.equal(ps[1].score, 7);
  assert.equal(ps[2].score, 13);
  assert.equal(r.history.length, 1);
});

test('fermeture refusée : +13, la défausse reste, les cartes reviennent, la manche continue', () => {
  const { r, ps } = room(3);
  r.handle(ps[0], { t: 'start' });
  // main fixe (aucune combinaison possible) : un tirage aléatoire pouvait contenir déjà le K♠ défaussé
  const hand = [c(2, 'S'), c(4, 'H'), c(6, 'D'), c(8, 'C'), c(10, 'S'), c(2, 'H'), c(4, 'D'), c(6, 'C'), c(9, 'S'), c(3, 'H'), c(5, 'D'), c(7, 'C'), c('Q', 'S')];
  const bad = hand.concat([c('K', 'S')]);
  rig(r, [bad, ps[1].hand, ps[2].hand], { turn: 0 });
  r.handle(ps[0], { t: 'close', discard: c('K', 'S') });
  assert.equal(r.phase, 'playing');
  assert.equal(ps[0].score, 13);
  assert.equal(ps[0].hand.length, 13);
  assert.equal(r.offered.card, c('K', 'S'), 'la quatorzième carte reste sur la défausse');
  assert.equal(r.turn, 1);
  const ev = ps[1].fake.last().events.find((e) => e.e === 'badClose');
  assert.ok(ev && ev.penalty === 13 && ev.groups.flat().length === 13);
});

test('fermeture refusée pour absence de tierce franche', () => {
  const { r, ps } = room(2);
  r.handle(ps[0], { t: 'start' });
  const noFranche = [c(5, 'S'), J(), c(7, 'S'), c(8, 'H'), c(8, 'C'), c(8, 'D'), c(2, 'C'), c(3, 'C'), J(1), c(5, 'C'), c(9, 'D'), c(9, 'H'), c(9, 'S'), c('K', 'H')];
  rig(r, [noFranche, ps[1].hand], { turn: 0 });
  r.handle(ps[0], { t: 'close', discard: c('K', 'H') });
  assert.equal(r.phase, 'playing');
  assert.equal(ps[0].score, 13);
});

test('élimination à 24 : dépassement conservé, partie finie quand il reste un joueur', () => {
  const { r, ps } = room(2);
  r.handle(ps[0], { t: 'start' });
  ps[1].score = 23;
  const loser = [c(2, 'S'), c(3, 'S'), c(4, 'S'), c(9, 'H'), c(9, 'D'), c(9, 'C'), c('K', 'S'), c('Q', 'D'), c(7, 'D'), c(6, 'H'), c(2, 'D'), c(10, 'C'), c('A', 'H')];
  rig(r, [VALID_14, loser], { turn: 0 });
  r.handle(ps[0], { t: 'close', discard: c('K', 'H') });
  assert.equal(ps[1].score, 30);
  assert.equal(ps[1].eliminated, true);
  assert.equal(r.phase, 'gameOver');
  assert.equal(r.winner, 'p1');
  // revanche
  r.handle(ps[0], { t: 'rematch' });
  assert.equal(r.phase, 'lobby');
  assert.equal(ps[1].score, 0);
  assert.equal(ps[1].eliminated, false);
});

test('éliminations simultanées, la partie continue avec les joueurs restants', () => {
  const { r, ps } = room(4);
  r.handle(ps[0], { t: 'start' });
  ps[1].score = 20; ps[2].score = 22; ps[3].score = 5;
  const l = [c(2, 'S'), c(3, 'S'), c(4, 'S'), c(9, 'H'), c(9, 'D'), c(9, 'C'), c('K', 'S'), c('Q', 'D'), c(7, 'D'), c(6, 'H'), c(2, 'D'), c(10, 'C'), c('A', 'H')];
  rig(r, [VALID_14, l, l.slice(), l.slice()], { turn: 0 });
  r.handle(ps[0], { t: 'close', discard: c('K', 'H') });
  assert.equal(ps[1].eliminated && ps[2].eliminated, true);
  assert.equal(ps[3].eliminated, false);
  assert.equal(r.phase, 'roundEnd');
  const startedBy = r.starter;
  r.handle(ps[0], { t: 'next' });
  assert.equal(r.phase, 'playing');
  assert.ok(r.players[r.turn] !== ps[1] && r.players[r.turn] !== ps[2], 'les éliminés sont ignorés dans la rotation');
  assert.equal(ps[1].hand.length, 0);
});

test('refus de fermeture qui élimine : le joueur sort, la manche continue', () => {
  const { r, ps } = room(3);
  r.handle(ps[0], { t: 'start' });
  ps[0].score = 12;
  const bad = [c(2, 'S'), c(4, 'H'), c(6, 'D'), c(8, 'C'), c(10, 'S'), c(2, 'H'), c(4, 'D'), c(6, 'C'), c(9, 'S'), c(3, 'H'), c(5, 'D'), c(7, 'C'), c('Q', 'S'), c('K', 'S')];
  rig(r, [bad, ps[1].hand, ps[2].hand], { turn: 0 });
  r.handle(ps[0], { t: 'close', discard: c('K', 'S') });
  assert.equal(ps[0].score, 25);
  assert.equal(ps[0].eliminated, true);
  assert.equal(r.phase, 'playing');
  assert.notEqual(r.players[r.turn], ps[0]);
});

test('jeu automatique : joueur déconnecté pendant son tour', async () => {
  const { r, ps } = room(2);
  r.handle(ps[0], { t: 'start' });
  const cur = r.players[r.turn];
  const idx = r.turn;
  r.detach(cur, cur.fake);
  await new Promise((res) => setTimeout(res, 160));
  assert.equal(cur.hand.length, 13, 'pioche puis défausse la carte piochée');
  assert.notEqual(r.turn, idx);
  assert.ok(r.offered);
  // reconnexion : même joueur, même main
  const w = fakeWs();
  const hand = cur.hand.slice();
  r.attach(cur, w);
  assert.deepEqual(w.last().hand.flat().sort((a, b) => a - b), hand.sort((a, b) => a - b));
});

test('minuteur de tour', async () => {
  const { r, ps } = room(2);
  r.handle(ps[0], { t: 'settings', timer: 30 });
  assert.equal(r.settings.timer, 30);
  r.settings.timer = 0;
  r.handle(ps[0], { t: 'start' });
  assert.equal(r.deadline, null);
  r.settings.timer = 30;
  r.handle(ps[0], { t: 'next' }); // pas la bonne phase
  assert.ok(true);
});

test('salon : un invité ne peut pas lancer ni régler ; départ du chef transmet le rôle', () => {
  const { r, ps } = room(3);
  r.handle(ps[1], { t: 'start' });
  assert.equal(ps[1].fake.msgs.filter((m) => m.t === 'error').pop().code, 'not_host');
  r.handle(ps[1], { t: 'settings', timer: 60 });
  assert.equal(r.settings.timer, 0);
  r.leave(ps[0]);
  assert.equal(r.hostId, 'p2');
  assert.equal(r.players.length, 2);
  r.handle(ps[1], { t: 'kick', id: 'p3' });
  assert.equal(r.players.length, 1);
});

test('la disposition de la main est assainie', () => {
  const { r, ps } = room(2);
  r.handle(ps[0], { t: 'start' });
  const p = ps[0];
  const h = p.hand.slice();
  r.handle(p, { t: 'layout', groups: [[h[0], h[0], 999, 'x'], [h[1]]] });
  assert.equal(p.layout.flat().length, 13);
  assert.equal(new Set(p.layout.flat()).size, 13);
  assert.deepEqual(p.layout[0], [h[0]]);
});

test('aucune main adverse dans les messages', () => {
  const { r, ps } = room(3);
  r.handle(ps[0], { t: 'start' });
  const st = ps[1].fake.last();
  assert.equal(st.hand.flat().length, 13);
  assert.ok(st.players.every((p) => !('hand' in p)));
  const mine = new Set(st.hand.flat());
  assert.ok(!JSON.stringify(st).includes('"layout"'));
  assert.equal(st.pile, 106 - 39 - 1);
});

/* ------------------------------------------------------------------ */
/*  Jokers réglables                                                    */
/* ------------------------------------------------------------------ */

test('jokers : réglage par le chef (0 à 4), refus des valeurs invalides ou hors salon', () => {
  const { r, ps } = room(2);
  assert.equal(r.settings.jokers, 2, '2 jokers par défaut');
  r.handle(ps[0], { t: 'settings', jokers: 4 });
  assert.equal(r.settings.jokers, 4);
  r.handle(ps[0], { t: 'settings', jokers: 0 });
  assert.equal(r.settings.jokers, 0);
  for (const bad of [5, -1, 1.5, 'abc', null]) { r.handle(ps[0], { t: 'settings', jokers: bad }); assert.equal(r.settings.jokers, 0, 'valeur refusée : ' + bad); }
  r.handle(ps[0], { t: 'settings', timer: 60 });
  assert.equal(r.settings.jokers, 0, 'régler le minuteur ne change pas les jokers');
  assert.equal(r.settings.timer, 60);
  r.handle(ps[1], { t: 'settings', jokers: 3 });
  assert.equal(r.settings.jokers, 0, 'seul le chef peut régler');
  assert.equal(ps[1].fake.msgs.filter((m) => m.t === 'error').pop().code, 'not_host');
  r.handle(ps[0], { t: 'start' });
  r.handle(ps[0], { t: 'settings', jokers: 3 });
  assert.equal(r.settings.jokers, 0, 'pas de changement en cours de partie');
});

test('jokers : le paquet contient exactement le nombre demandé', () => {
  for (const n of [0, 1, 2, 3, 4]) {
    const { r, ps } = room(3);
    r.handle(ps[0], { t: 'settings', jokers: n });
    r.handle(ps[0], { t: 'start' });
    const all = [...r.pile, ...r.dead, ...r.players.flatMap((p) => p.hand), r.offered.card];
    assert.equal(all.length, 104 + n, `taille du paquet avec ${n} joker(s)`);
    assert.equal(new Set(all).size, all.length, 'aucune carte en double');
    assert.equal(all.filter((id) => R.card(id).joker).length, n);
  }
});

test('jokers : le réglage est conservé pour la revanche', () => {
  const { r, ps } = room(2);
  r.handle(ps[0], { t: 'settings', jokers: 3 });
  r.handle(ps[0], { t: 'start' });
  r.phase = 'gameOver';
  r.handle(ps[0], { t: 'rematch' });
  assert.equal(r.phase, 'lobby');
  assert.equal(r.settings.jokers, 3);
});

/* ------------------------------------------------------------------ */
/*  Bots                                                                */
/* ------------------------------------------------------------------ */

const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
async function until(fn, ms = 4000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (fn()) return true; await sleep(5); }
  return false;
}

test('bots : ajout et retrait par le chef dans le salon uniquement', () => {
  const { r, ps } = room(1);
  r.handle(ps[0], { t: 'addBot' });
  assert.equal(r.players.length, 2);
  const bot = r.players[1];
  assert.equal(bot.bot, true);
  assert.equal(bot.connected, true);
  assert.equal(ps[0].fake.last().players[1].bot, true, 'le client sait que c’est un bot');
  assert.equal(r.hostId, ps[0].id);
  r.handle(ps[0], { t: 'kick', id: bot.id });
  assert.equal(r.players.length, 1, 'un bot se retire comme un joueur');
  r.handle(ps[0], { t: 'addBot' });
  assert.equal(r.players.length, 2);
  r.handle(ps[0], { t: 'start' });
  assert.equal(r.phase, 'playing', 'un humain contre un bot peut jouer');
  r.handle(ps[0], { t: 'addBot' });
  assert.equal(r.players.length, 2, 'pas d’ajout en cours de partie');
  assert.equal(ps[0].fake.msgs.filter((m) => m.t === 'error').pop().code, 'bad_phase');
  r.destroy();
});

test('bots : seul le chef en ajoute, jamais plus de 6 joueurs, noms uniques', () => {
  const { r, ps } = room(2);
  r.handle(ps[1], { t: 'addBot' });
  assert.equal(r.players.length, 2);
  assert.equal(ps[1].fake.msgs.filter((m) => m.t === 'error').pop().code, 'not_host');
  for (let i = 0; i < 6; i++) r.handle(ps[0], { t: 'addBot' });
  assert.equal(r.players.length, 6);
  assert.equal(ps[0].fake.msgs.filter((m) => m.t === 'error').pop().code, 'room_full');
  assert.equal(new Set(r.players.map((p) => p.name)).size, 6);
});

test('bots : le chef passe à un humain, jamais à un bot', () => {
  const { r, ps } = room(2);
  r.handle(ps[0], { t: 'addBot' });
  r.handle(ps[0], { t: 'addBot' });
  r.leave(ps[0]);
  assert.equal(r.hostId, ps[1].id);
  r.leave(ps[1]);
  assert.equal(r.hostId, null, 'plus aucun humain : pas de chef bot');
  assert.equal(r.isEmpty(), true, 'des bots seuls ne gardent pas la salle en vie');
});

test('bots : un bot joue seul son tour (pioche puis défausse) et la main revient à l’humain', async () => {
  const { r, ps } = room(1);
  r.handle(ps[0], { t: 'addBot' });
  r.handle(ps[0], { t: 'start' });
  const bot = r.players[1];
  r.starter = 1; r.turn = 1; r.turnPhase = 'draw'; // on force l'ouverture par le bot
  r.beginTurn();
  assert.ok(await until(() => r.turn === 0), 'le bot a terminé son tour');
  assert.equal(bot.hand.length, 13);
  assert.equal(r.turnPhase, 'draw');
  const evs = ps[0].fake.msgs.filter((m) => m.t === 'state').flatMap((m) => m.events);
  assert.ok(evs.some((e) => e.e === 'draw' && e.by === bot.id), 'le joueur voit que le bot a pioché');
  assert.ok(evs.some((e) => e.e === 'discard' && e.by === bot.id), 'et défaussé');
  assert.ok(!JSON.stringify(ps[0].fake.msgs).includes(JSON.stringify(bot.hand.slice().sort())), 'la main du bot reste privée');
  r.destroy();
});

test('bots : un bot ferme la manche quand sa main est complète', async () => {
  const { r, ps } = room(1);
  r.handle(ps[0], { t: 'addBot' });
  r.handle(ps[0], { t: 'start' });
  const bot = r.players[1];
  // 13 cartes déjà toutes combinées (avec une tierce franche) ; la carte visible lui est inutile
  rig(r, [ps[0].hand, VALID_14.slice(0, 13)], { turn: 1, phase: 'draw', offered: { card: c('K', 'S'), by: null } });
  r.beginTurn();
  assert.ok(await until(() => r.phase === 'roundEnd'), 'le bot ferme la manche');
  assert.equal(r.result.closer, bot.id);
  assert.equal(r.result.players.find((p) => p.id === bot.id).penalty, 0);
  r.destroy();
});

test('bots : toujours prêts entre deux manches, la manche suivante attend les humains', async () => {
  const { r, ps } = room(1);
  r.handle(ps[0], { t: 'addBot' });
  r.handle(ps[0], { t: 'start' });
  const hands = [VALID_14, r.players[1].hand];
  rig(r, hands, { turn: 0, phase: 'discard' });
  r.handle(ps[0], { t: 'close', discard: c('K', 'H') });
  assert.equal(r.phase, 'roundEnd');
  assert.equal(r.players[1].ready, true, 'le bot est prêt d’office');
  assert.equal(r.phase, 'roundEnd', 'on attend toujours l’humain');
  r.handle(ps[0], { t: 'ready' });
  assert.equal(r.phase, 'playing');
  r.destroy();
});

test('bots : la partie est suspendue quand plus aucun humain n’est connecté, et reprend à son retour', async () => {
  const { r, ps } = room(1);
  r.handle(ps[0], { t: 'addBot' });
  r.handle(ps[0], { t: 'start' });
  r.starter = 1; r.turn = 1; r.turnPhase = 'draw';
  r.detach(ps[0], ps[0].fake); // l'humain se déconnecte avant que le bot ne joue
  r.beginTurn();
  await sleep(60);
  assert.equal(r.turn, 1, 'le bot attend : personne ne regarde');
  r.attach(ps[0], ps[0].fake);
  assert.ok(await until(() => r.turn === 0), 'le bot reprend dès le retour du joueur');
  r.destroy();
});

test('bots : prénoms variés (familles différentes, initiales différentes, jamais deux fois le même)', () => {
  const plain = (x) => x.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  for (let essai = 0; essai < 60; essai++) {
    const { r, ps } = room(1);
    for (let i = 0; i < 5; i++) r.handle(ps[0], { t: 'addBot' });
    const bots = r.players.filter((p) => p.bot);
    assert.equal(bots.length, 5);
    const names = r.players.map((p) => plain(p.name));
    assert.equal(new Set(names).size, 6, 'aucun prénom en double : ' + names);
    assert.equal(new Set(bots.map((p) => plain(p.name)[0])).size, 5, 'initiales toutes différentes : ' + bots.map((p) => p.name));
    const parFamille = BOT_POOLS.map((pool) => bots.filter((p) => pool.includes(p.name)).length);
    assert.ok(Math.max(...parFamille) - Math.min(...parFamille) <= 1, 'répartition équilibrée entre familles : ' + parFamille);
  }
});

test('bots : jamais le prénom d’un joueur humain, même sans accent ni majuscule', () => {
  const { r, ps } = room(1);
  ps[0].name = 'ÉLODIE';
  for (let i = 0; i < 5; i++) r.handle(ps[0], { t: 'addBot' });
  assert.ok(!r.players.filter((p) => p.bot).some((p) => p.name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase() === 'elodie'));
});

test('bots : tous les prénoms de la réserve sont courts et uniques', () => {
  const all = BOT_POOLS.flat();
  assert.equal(new Set(all.map((x) => x.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase())).size, all.length);
  assert.ok(all.every((x) => Array.from(x).length <= 7), 'tient dans une vignette adverse');
});
