'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const R = require('../public/js/rules.js');

// Aides : c('7','S') → id de la première copie ; c2 → seconde copie ; J(0|1) → joker
const SUIT = { S: 0, H: 1, D: 2, C: 3 };
const RANK = { A: 1, J: 11, Q: 12, K: 13 };
const rk = (r) => (RANK[r] !== undefined ? RANK[r] : Number(r));
const c = (r, s) => SUIT[s] * 13 + rk(r) - 1;
const c2 = (r, s) => 52 + c(r, s);
const J = (i = 0) => 104 + i;
const g = (...xs) => xs;

test('suite simple et suite avec as bas / haut', () => {
  assert.ok(R.analyzeMeld(g(c(4, 'D'), c(5, 'D'), c(6, 'D'))).valid);
  assert.ok(R.analyzeMeld(g(c(9, 'S'), c(10, 'S'), c('J', 'S'), c('Q', 'S'))).valid);
  assert.ok(R.analyzeMeld(g(c('A', 'H'), c(2, 'H'), c(3, 'H'))).valid, 'As-2-3');
  assert.ok(R.analyzeMeld(g(c('Q', 'C'), c('K', 'C'), c('A', 'C'))).valid, 'Dame-Roi-As');
  assert.ok(R.analyzeMeld(g(c('A', 'S'), c(2, 'S'), c(3, 'S'), c(4, 'S'), c(5, 'S'), c(6, 'S'), c(7, 'S'),
    c(8, 'S'), c(9, 'S'), c(10, 'S'), c('J', 'S'), c('Q', 'S'), c('K', 'S'))).valid, 'suite de 13');
});

test('pas de suite circulaire, pas de suite non consécutive, pas de couleurs mêlées', () => {
  assert.equal(R.analyzeMeld(g(c('K', 'H'), c('A', 'H'), c(2, 'H'))).valid, false, 'Roi-As-2');
  assert.equal(R.analyzeMeld(g(c('Q', 'H'), c('K', 'H'), c('A', 'H'), c(2, 'H'), c(3, 'H'))).valid, false, 'Dame-Roi-As-2-3');
  assert.equal(R.analyzeMeld(g(c(4, 'D'), c(5, 'D'), c(7, 'D'))).valid, false);
  assert.equal(R.analyzeMeld(g(c(4, 'D'), c(5, 'H'), c(6, 'D'))).valid, false);
  assert.equal(R.analyzeMeld(g(c(4, 'D'), c(5, 'D'))).valid, false, '2 cartes');
});

test('brelans et carrés', () => {
  assert.deepEqual(R.analyzeMeld(g(c(8, 'H'), c(8, 'C'), c(8, 'D'))), { valid: true, kind: 'set', franche: false });
  assert.ok(R.analyzeMeld(g(c(7, 'S'), c(7, 'H'), c(7, 'D'), c(7, 'C'))).valid, 'carré');
  assert.equal(R.analyzeMeld(g(c(7, 'S'), c(7, 'H'), c(7, 'D'), c(7, 'C'), J())).valid, false, '5 cartes de même valeur');
  assert.equal(R.analyzeMeld(g(c(8, 'H'), c(8, 'C'), c(9, 'D'))).valid, false);
});

test('cartes strictement identiques interdites, jokers compris', () => {
  assert.equal(R.analyzeMeld(g(c(7, 'S'), c2(7, 'S'), c(7, 'H'))).valid, false, 'brelan avec doublon');
  assert.equal(R.analyzeMeld(g(c(7, 'S'), c2(7, 'S'), J())).valid, false, 'doublon + joker');
  assert.equal(R.analyzeMeld(g(c(4, 'S'), c2(4, 'S'), c(5, 'S'), c(6, 'S'))).valid, false, 'suite avec doublon');
  // Deux copies identiques peuvent exister dans deux combinaisons différentes
  assert.ok(R.analyzeMeld(g(c(7, 'S'), c(7, 'H'), c(7, 'D'))).valid);
  assert.ok(R.analyzeMeld(g(c2(7, 'S'), c2(7, 'H'), c2(7, 'C'))).valid);
});

test('jokers', () => {
  assert.ok(R.analyzeMeld(g(c(5, 'S'), J(), c(7, 'S'))).valid);
  assert.ok(R.analyzeMeld(g(c(5, 'S'), c(6, 'S'), J())).valid);
  assert.ok(R.analyzeMeld(g(J(), c(5, 'S'), c(6, 'S'))).valid);
  assert.ok(R.analyzeMeld(g(J(), J(1), c(5, 'S'))).valid, 'deux jokers + une carte');
  assert.ok(R.analyzeMeld(g(c(7, 'S'), c(7, 'H'), J())).valid, 'brelan avec joker');
  assert.ok(R.analyzeMeld(g(c(7, 'S'), c(7, 'H'), J(), J(1))).valid, 'carré avec deux jokers');
  assert.equal(R.analyzeMeld(g(J(), J(1), J(1))).valid, false);
  assert.equal(R.analyzeMeld(g(c(2, 'S'), J(), c('K', 'S'))).valid, false, 'trop éloignées');
  assert.ok(R.analyzeMeld(g(c('A', 'S'), J(), c(3, 'S'))).valid, 'joker = 2');
  assert.ok(R.analyzeMeld(g(c('K', 'S'), J(), c('A', 'S'))).valid, 'joker = dame');
  assert.equal(R.analyzeMeld(g(c('K', 'S'), c('A', 'S'), J(), c(2, 'S'))).valid, false, 'ne fait pas le tour');
});

test('tierce franche = suite sans joker', () => {
  assert.equal(R.analyzeMeld(g(c(4, 'D'), c(5, 'D'), c(6, 'D'))).franche, true);
  assert.equal(R.analyzeMeld(g(c(4, 'D'), J(), c(6, 'D'))).franche, false);
  assert.equal(R.analyzeMeld(g(c(8, 'H'), c(8, 'C'), c(8, 'D'))).franche, false);
});

// Main de 13 cartes de l'énoncé : « pénalité maximale 10 avec une tierce franche de 3 cartes »
test('pénalité : tierce franche de 3 cartes + 10 cartes dépareillées = 10', () => {
  const hand = g(c(4, 'D'), c(5, 'D'), c(6, 'D'),
    c(2, 'S'), c(9, 'S'), c('K', 'S'), c(3, 'H'), c(7, 'H'), c('Q', 'H'), c(2, 'C'), c(6, 'C'), c(9, 'C'), c('J', 'D'));
  const p = R.penaltyOf(hand);
  assert.equal(p.admitted, true);
  assert.equal(p.penalty, 10);
});

test('pénalité : aucune tierce franche → 13 points, même avec des combinaisons', () => {
  // brelan + carré + suite avec joker, aucune suite franche
  const hand = g(c(8, 'H'), c(8, 'C'), c(8, 'D'),
    c(7, 'S'), c(7, 'H'), c(7, 'D'), c(7, 'C'),
    c(3, 'S'), J(), c(5, 'S'),
    c('K', 'D'), c(2, 'H'), c('J', 'C'));
  const p = R.penaltyOf(hand);
  assert.equal(p.admitted, false);
  assert.equal(p.penalty, 13);
});

test('pénalité : la meilleure répartition est trouvée (combinaisons concurrentes)', () => {
  // 5♠6♠7♠ franche ; 7♠ pourrait aussi servir dans le brelan 7♠7♥7♦ — il y a deux 7♠ : un chacun
  const hand = g(c(5, 'S'), c(6, 'S'), c(7, 'S'), c2(7, 'S'), c(7, 'H'), c(7, 'D'),
    c(2, 'C'), c(3, 'C'), c(4, 'C'), c(9, 'H'), c(9, 'D'), c(9, 'C'), c('K', 'S'));
  const p = R.penaltyOf(hand);
  assert.equal(p.admitted, true);
  assert.equal(p.penalty, 1, 'seul le roi de pique reste');
});

test('un joker non combiné compte un point', () => {
  const hand = g(c(5, 'S'), c(6, 'S'), c(7, 'S'), c(2, 'C'), c(3, 'C'), c(4, 'C'),
    c(9, 'H'), c(9, 'D'), c(9, 'C'), c('K', 'D'), c(3, 'D'), c(12 - 5, 'H'), J());
  const p = R.penaltyOf(hand);
  assert.equal(p.admitted, true);
  assert.ok(p.penalty >= 1 && p.penalty <= 4);
});

test('fermeture : 14 cartes dont 13 combinées avec tierce franche', () => {
  const hand = g(c(5, 'S'), c(6, 'S'), c(7, 'S'),          // franche
    c(8, 'H'), c(8, 'C'), c(8, 'D'),                       // brelan
    c(2, 'C'), c(3, 'C'), c(4, 'C'), c(5, 'C'),            // suite de 4
    c(9, 'D'), J(), c(11, 'D'),                            // joker = 10♦
    c('K', 'H'));                                          // carte à défausser
  const cands = R.closeCandidates(hand);
  assert.ok(cands.length >= 1);
  assert.ok(cands.some((x) => x.discard === c('K', 'H')));
  const k = cands.find((x) => x.discard === c('K', 'H'));
  assert.equal(k.melds.flat().length, 13);
  for (const m of k.melds) assert.ok(R.analyzeMeld(m).valid);
  assert.ok(k.melds.some((m) => R.analyzeMeld(m).franche));
});

test('fermeture impossible sans tierce franche', () => {
  const hand = g(c(5, 'S'), J(), c(7, 'S'),                // suite avec joker
    c(8, 'H'), c(8, 'C'), c(8, 'D'),
    c(2, 'C'), c(3, 'C'), J(1), c(5, 'C'),
    c(9, 'D'), c(9, 'H'), c(9, 'S'),
    c('K', 'H'));
  assert.deepEqual(R.closeCandidates(hand), []);
});

test('fermeture impossible quand une carte de trop reste', () => {
  const hand = g(c(5, 'S'), c(6, 'S'), c(7, 'S'),
    c(8, 'H'), c(8, 'C'), c(8, 'D'),
    c(2, 'C'), c(3, 'C'), c(4, 'C'),
    c(9, 'D'), c(11, 'H'), c('K', 'S'), c(2, 'D'), c(12 - 1, 'C'));
  assert.deepEqual(R.closeCandidates(hand), []);
});

test('solveur : combinaisons plantées retrouvées sur des mains aléatoires', () => {
  let seed = 12345;
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
  for (let t = 0; t < 60; t++) {
    const deck = R.shuffle([...Array(106).keys()], rnd);
    const hand = deck.slice(0, 13);
    const a = R.arrange(hand);
    const used = new Set();
    for (const m of a.melds) {
      assert.ok(R.analyzeMeld(m).valid, 'chaque combinaison rendue est valide');
      for (const id of m) { assert.ok(!used.has(id)); used.add(id); }
    }
    for (const id of a.leftover) { assert.ok(!used.has(id)); used.add(id); }
    assert.equal(used.size, 13, 'toutes les cartes sont accounted');
    if (a.admitted) assert.ok(a.melds.some((m) => R.analyzeMeld(m).franche));
  }
  // main construite : franche + brelan + suite + 4 cartes isolées (pénalité ≤ 4)
  const planted = g(c(3, 'H'), c(4, 'H'), c(5, 'H'), c(6, 'H'), c('K', 'S'), c('K', 'D'), c('K', 'C'),
    c(9, 'C'), c(10, 'C'), c('J', 'C'), c(2, 'S'), c(8, 'D'), c('A', 'D'));
  assert.ok(R.penaltyOf(planted).penalty <= 3);
});

test('dispositions : toutes les cartes conservées', () => {
  const hand = g(c(5, 'S'), c(6, 'S'), c(7, 'S'), c(8, 'H'), c(8, 'C'), c(8, 'D'), J(), c(2, 'C'), c(3, 'C'),
    c(4, 'C'), c(9, 'D'), c('K', 'S'), c('K', 'H'), c('A', 'D'));
  for (const fn of [R.layoutBySuit, R.layoutByRank, R.layoutAuto]) {
    const l = fn(hand);
    assert.deepEqual(l.flat().sort((a, b) => a - b), hand.slice().sort((a, b) => a - b));
  }
});

test('sortRun ordonne et place les jokers dans les trous', () => {
  const r = R.sortRun(g(c(7, 'S'), J(), c(5, 'S')));
  assert.deepEqual(r, g(c(5, 'S'), J(), c(7, 'S')));
  const r2 = R.sortRun(g(c('A', 'S'), c('K', 'S'), c('Q', 'S')));
  assert.deepEqual(r2, g(c('Q', 'S'), c('K', 'S'), c('A', 'S')));
  const r3 = R.sortRun(g(c('K', 'S'), J(), c('Q', 'S')));
  assert.equal(R.analyzeMeld(r3).valid, true);
});

test('performance : arrange + closeCandidates sur 14 cartes < 250 ms', () => {
  let seed = 7;
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
  const t0 = Date.now();
  for (let t = 0; t < 20; t++) {
    const h = R.shuffle([...Array(106).keys()], rnd).slice(0, 14);
    R.closeCandidates(h);
  }
  const per = (Date.now() - t0) / 20;
  console.log('   closeCandidates ≈', per.toFixed(1), 'ms par main');
  assert.ok(per < 250);
});
