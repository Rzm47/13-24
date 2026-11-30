'use strict';
/*
 * Cerveau des bots. Fonctions pures : elles reçoivent une main et renvoient une décision,
 * sans jamais toucher à l'état de la salle (c'est game.js qui l'applique, avec les mêmes
 * vérifications que pour un humain).
 *
 * Idée : on mesure à quel point une main de 13 cartes est « loin » de la fermeture.
 *   coût = cartes non combinées
 *        + 2 si aucune tierce franche n'est possible (sans elle, rien ne compte)
 *        − un petit bonus pour les paires prometteuses parmi les cartes isolées
 * Le bot prend la défausse seulement si elle améliore nettement ce coût ; sinon il pioche.
 * Il ferme dès qu'une défausse rend les 13 cartes restantes entièrement combinées.
 */
const Rules = require('../public/js/rules.js');

const { CARDS } = Rules;

const NO_FRANCHE_COST = 2;      // une main sans tierce franche possible vaut deux cartes de plus
const SYNERGY_WEIGHT = 0.3;
const SYNERGY_CAP = 3;
const TAKE_DISCARD_GAIN = 0.45; // gain minimal pour préférer la défausse à une carte inconnue
const JOKER_KEEP_COST = 0.6;    // on évite de se défausser d'un joker

/** Écart minimal entre deux valeurs (l'as peut être bas ou haut). */
function gap(a, b) {
  let d = Math.abs(a.rank - b.rank);
  if (a.rank === 1) d = Math.min(d, Math.abs(14 - b.rank));
  if (b.rank === 1) d = Math.min(d, Math.abs(14 - a.rank));
  return d;
}

/** Valeur des paires « presque combinaison » parmi des cartes isolées. */
function synergy(ids) {
  let s = 0;
  for (let i = 0; i < ids.length; i++) {
    for (let j = i + 1; j < ids.length; j++) {
      const a = CARDS[ids[i]];
      const b = CARDS[ids[j]];
      if (a.joker || b.joker) continue;
      if (a.suit === b.suit) {
        const d = gap(a, b);
        if (d === 1) s += 1;
        else if (d === 2) s += 0.6;
      } else if (a.rank === b.rank) {
        s += 0.5;
      }
    }
  }
  return s;
}

function costOf(franche, leftover) {
  return leftover.length + (franche ? 0 : NO_FRANCHE_COST) - SYNERGY_WEIGHT * Math.min(SYNERGY_CAP, synergy(leftover));
}

/** Coût d'une main de 13 cartes. */
function handCost(hand13) {
  const a = Rules.arrange(hand13);
  return costOf(a.admitted, a.leftover);
}

/**
 * Main de 14 cartes : meilleure défausse. `close` = vrai si les 13 cartes restantes sont
 * entièrement combinées avec une tierce franche (on peut fermer la manche).
 */
function bestDiscard(hand14) {
  const options = Rules.discardOptions(hand14);
  let best = null;
  for (const o of options) {
    if (o.franche && o.leftover.length === 0) return { discard: o.discard, close: true, cost: 0 };
    const cost = costOf(o.franche, o.leftover) + (CARDS[o.discard].joker ? JOKER_KEEP_COST : 0);
    if (!best || cost < best.cost) best = { discard: o.discard, close: false, cost };
  }
  return best;
}

/** 'discard' (prendre la carte visible) ou 'pile' (piocher). */
function chooseDraw(hand13, offeredCard) {
  if (offeredCard == null) return 'pile';
  const take = bestDiscard(hand13.concat(offeredCard));
  if (take.close) return 'discard';
  return take.cost < handCost(hand13) - TAKE_DISCARD_GAIN ? 'discard' : 'pile';
}

/** Après avoir pioché (14 cartes) : fermer, ou défausser quelle carte. */
function chooseDiscard(hand14) {
  return bestDiscard(hand14);
}

module.exports = { chooseDraw, chooseDiscard, handCost, synergy };
