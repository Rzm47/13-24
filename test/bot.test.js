'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const Bot = require('../server/bot.js');
const R = require('../public/js/rules.js');

const SUIT = { S: 0, H: 1, D: 2, C: 3 };
const RANK = { A: 1, J: 11, Q: 12, K: 13 };
const c = (r, s) => SUIT[s] * 13 + (RANK[r] || r) - 1;
const J = (i = 0) => R.BASE_DECK + i;

// 13 cartes entièrement combinées, avec tierce franche : 5♠6♠7♠ · 8♥8♣8♦ · 2♣3♣4♣5♣ · 9♦ J♦ K♥ (jokers) …
const MELDED_13 = [c(5, 'S'), c(6, 'S'), c(7, 'S'), c(8, 'H'), c(8, 'C'), c(8, 'D'), c(2, 'C'), c(3, 'C'), c(4, 'C'), c(5, 'C'), c(9, 'D'), J(), c('J', 'D')];

test('jeux : deckIds fournit 104 cartes + 0 à 4 jokers, valeur par défaut 2', () => {
  assert.equal(R.deckIds(0).length, 104);
  assert.equal(R.deckIds(4).length, 108);
  assert.equal(R.deckIds().length, 106);
  assert.equal(R.deckIds(9).length, 108, 'borné à 4');
  assert.equal(R.deckIds(-3).length, 104, 'borné à 0');
  assert.equal(R.deckIds(3).filter((id) => R.card(id).joker).length, 3);
});

test('bot : ferme dès qu’une défausse laisse 13 cartes combinées avec tierce franche', () => {
  const junk = c('K', 'S');
  const m = Bot.chooseDiscard(MELDED_13.concat(junk));
  assert.equal(m.close, true);
  assert.ok(R.closeCandidates(MELDED_13.concat(junk)).some((x) => x.discard === m.discard));
});

test('bot : prend la défausse quand elle permet de fermer, puis ferme', () => {
  // 5♠6♠7♠ · 8♥8♣8♦ · 2♣3♣4♣5♣ · 9♦ 10♦ + K♥ isolé : le J♦ visible complète la dernière suite
  const hand13 = [c(5, 'S'), c(6, 'S'), c(7, 'S'), c(8, 'H'), c(8, 'C'), c(8, 'D'), c(2, 'C'), c(3, 'C'), c(4, 'C'), c(5, 'C'), c(9, 'D'), c(10, 'D'), c('K', 'H')];
  assert.equal(Bot.chooseDraw(hand13, c('J', 'D')), 'discard');
  const m = Bot.chooseDiscard(hand13.concat(c('J', 'D')));
  assert.equal(m.close, true);
  assert.equal(m.discard, c('K', 'H'));
});

test('bot : ignore une défausse inutile et pioche', () => {
  const hand = [c(2, 'S'), c(4, 'H'), c(6, 'D'), c(8, 'C'), c(10, 'S'), c(2, 'H'), c(4, 'D'), c(6, 'C'), c(9, 'S'), c(3, 'H'), c(5, 'D'), c(7, 'C'), c('Q', 'S')];
  assert.equal(Bot.chooseDraw(hand, c('K', 'D')), 'pile');
  assert.equal(Bot.chooseDraw(hand, null), 'pile', 'rien à prendre au départ de la défausse vide');
});

test('bot : prend la défausse qui complète une combinaison', () => {
  // 5♠ 6♠ en main : le 7♠ visible forme une suite
  const hand = [c(5, 'S'), c(6, 'S'), c(8, 'H'), c(8, 'C'), c(8, 'D'), c(2, 'C'), c(3, 'C'), c(4, 'C'), c(10, 'D'), c('K', 'H'), c(9, 'H'), c(2, 'D'), c(12, 'D')];
  assert.equal(Bot.chooseDraw(hand, c(7, 'S')), 'discard');
});

test('bot : la défausse choisie est toujours une carte de la main (parties aléatoires)', () => {
  let seed = 7;
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
  for (let i = 0; i < 150; i++) {
    const deck = R.shuffle(R.deckIds(2 + (i % 3)), rnd);
    const hand = deck.slice(0, 14);
    const m = Bot.chooseDiscard(hand);
    assert.ok(hand.includes(m.discard));
    if (m.close) {
      const a = R.arrange(hand.filter((id) => id !== m.discard));
      assert.ok(a.admitted && a.leftover.length === 0, 'close annoncé ⇒ fermeture réellement valide');
    }
    const draw = Bot.chooseDraw(hand.slice(0, 13), hand[13]);
    assert.ok(draw === 'pile' || draw === 'discard');
  }
});

test('bot : évite de se défausser d’un joker quand une autre carte est aussi inutile', () => {
  const hand = [c(2, 'S'), c(4, 'H'), c(6, 'D'), c(8, 'C'), c(10, 'S'), c(2, 'H'), c(4, 'D'), c(6, 'C'), c(9, 'S'), c(3, 'H'), c(5, 'D'), c('Q', 'S'), J(), c('K', 'C')];
  assert.notEqual(Bot.chooseDiscard(hand).discard, J());
});
