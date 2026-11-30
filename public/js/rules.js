/*
 * Moteur de règles du 13-24 — partagé entre le serveur (Node) et le client (navigateur).
 * Une seule source de vérité : ce que le client affiche comme « valide » est exactement
 * ce que le serveur validera.
 *
 * Cartes : identifiants 0..107
 *   0..51    premier jeu de 52 (couleur = floor(i/13), valeur = i%13 + 1)
 *   52..103  second jeu de 52
 *   104..107 les jokers (0 à 4 selon le réglage du chef de table ; 2 par défaut)
 * Couleurs : 0 = pique, 1 = cœur, 2 = carreau, 3 = trèfle
 * Valeurs  : 1 = As … 11 = Valet, 12 = Dame, 13 = Roi
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Rules = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const BASE_DECK = 104;      // deux jeux de 52 cartes, sans joker
  const DEFAULT_JOKERS = 2;
  const MAX_JOKERS = 4;
  const DECK_SIZE = BASE_DECK + MAX_JOKERS; // taille de la table des cartes (jokers inclus)
  const HAND_SIZE = 13;
  const ELIMINATION = 24;
  const MAX_PENALTY = 13;

  const CARDS = [];
  for (let id = 0; id < DECK_SIZE; id++) {
    if (id >= BASE_DECK) CARDS.push({ id, joker: true, suit: -1, rank: 0 });
    else {
      const i = id % 52;
      CARDS.push({ id, joker: false, suit: Math.floor(i / 13), rank: (i % 13) + 1 });
    }
  }
  const card = (id) => CARDS[id];

  /** Identifiants des cartes d'un paquet avec `jokers` jokers (0..4). */
  function deckIds(jokers) {
    const j = Number.isInteger(jokers) ? Math.max(0, Math.min(MAX_JOKERS, jokers)) : DEFAULT_JOKERS;
    return Array.from({ length: BASE_DECK + j }, (_, i) => i);
  }

  /* ------------------------------------------------------------------ */
  /*  Combinaisons                                                        */
  /* ------------------------------------------------------------------ */

  const NO = Object.freeze({ valid: false, kind: null, franche: false });

  /**
   * Analyse un groupe de cartes (ids). Valide si c'est :
   *  - une suite : ≥3 cartes consécutives de même couleur (l'as est bas OU haut, jamais les deux) ;
   *  - un brelan / carré : 3 ou 4 cartes de même valeur et de couleurs toutes différentes.
   * Les jokers remplacent n'importe quelle carte. Deux cartes strictement identiques
   * (même valeur et même couleur) sont interdites dans une même combinaison, jokers compris.
   * `franche` = suite sans aucun joker (tierce franche).
   */
  function analyzeMeld(ids) {
    const n = ids.length;
    if (n < 3 || n > 13) return NO;
    let jokers = 0;
    const nm = [];
    const seen = new Set();
    for (const id of ids) {
      const c = CARDS[id];
      if (!c || seen.has(id)) return NO;
      seen.add(id);
      if (c.joker) jokers++;
      else nm.push(c);
    }
    if (nm.length === 0) return NO;

    // Brelan / carré
    if (n <= 4) {
      const r = nm[0].rank;
      if (nm.every((c) => c.rank === r)) {
        const suits = new Set(nm.map((c) => c.suit));
        return suits.size === nm.length ? { valid: true, kind: 'set', franche: false } : NO;
      }
    }

    // Suite
    const s = nm[0].suit;
    if (!nm.every((c) => c.suit === s)) return NO;
    const ranks = nm.map((c) => c.rank);
    if (new Set(ranks).size !== ranks.length) return NO; // cartes identiques
    const variants = ranks.includes(1) ? [ranks, ranks.map((r) => (r === 1 ? 14 : r))] : [ranks];
    for (const v of variants) {
      let lo = 99, hi = 0;
      for (const r of v) { if (r < lo) lo = r; if (r > hi) hi = r; }
      if (hi - lo + 1 <= n) return { valid: true, kind: 'run', franche: jokers === 0 };
    }
    return NO;
  }

  /* ------------------------------------------------------------------ */
  /*  Solveur : meilleur arrangement d'un ensemble de ≤ 14 cartes         */
  /* ------------------------------------------------------------------ */

  function popcount(x) {
    x -= (x >> 1) & 0x55555555;
    x = (x & 0x33333333) + ((x >> 2) & 0x33333333);
    return (((x + (x >> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
  }

  function makeSolver(ids) {
    const n = ids.length;
    const full = (1 << n) - 1;
    const byLow = Array.from({ length: n }, () => []);
    for (let mask = 7; mask <= full; mask++) {
      const pc = popcount(mask);
      if (pc < 3 || pc > 13) continue;
      const sub = [];
      for (let i = 0; i < n; i++) if (mask & (1 << i)) sub.push(ids[i]);
      const a = analyzeMeld(sub);
      if (a.valid) byLow[31 - Math.clz32(mask & -mask)].push({ mask, franche: a.franche, kind: a.kind });
    }
    const memo = new Map();
    // Nombre minimal de cartes non combinées ; `f` = une tierce franche est déjà posée
    // (ou n'est pas exigée). Infinity si le but est inatteignable.
    function best(mask, f) {
      if (mask === 0) return f ? 0 : Infinity;
      const key = mask * 2 + (f ? 1 : 0);
      const hit = memo.get(key);
      if (hit !== undefined) return hit;
      const low = mask & -mask;
      const li = 31 - Math.clz32(low);
      let res = 1 + best(mask ^ low, f);
      const list = byLow[li];
      for (let k = 0; k < list.length; k++) {
        const m = list[k];
        if ((m.mask & mask) === m.mask) {
          const v = best(mask ^ m.mask, f || m.franche);
          if (v < res) res = v;
        }
      }
      memo.set(key, res);
      return res;
    }
    function build(mask, f) {
      const melds = [];
      const leftover = [];
      while (mask) {
        const low = mask & -mask;
        const li = 31 - Math.clz32(low);
        const target = best(mask, f);
        if (1 + best(mask ^ low, f) === target) {
          leftover.push(ids[li]);
          mask ^= low;
          continue;
        }
        let chosen = null;
        for (const m of byLow[li]) {
          if ((m.mask & mask) === m.mask && best(mask ^ m.mask, f || m.franche) === target) { chosen = m; break; }
        }
        if (!chosen) { leftover.push(ids[li]); mask ^= low; continue; } // ne devrait pas arriver
        const g = [];
        for (let i = 0; i < n; i++) if (chosen.mask & (1 << i)) g.push(ids[i]);
        melds.push(g);
        f = f || chosen.franche;
        mask ^= chosen.mask;
      }
      return { melds, leftover };
    }
    return { n, full, best, build };
  }

  /**
   * Meilleur arrangement d'une main (13 ou 14 cartes) :
   *  - admitted = true  : au moins une tierce franche → les combinaisons comptent,
   *                        `leftover` = cartes non combinées (1 point chacune) ;
   *  - admitted = false : aucune tierce franche possible → aucune combinaison admise
   *                        (13 points). `melds` donne malgré tout le meilleur arrangement
   *                        « à titre indicatif ».
   */
  function arrange(ids) {
    const S = makeSolver(ids);
    if (S.best(S.full, false) < Infinity) {
      const r = S.build(S.full, false);
      return { admitted: true, melds: r.melds, leftover: r.leftover };
    }
    const r = S.build(S.full, true);
    return { admitted: false, melds: r.melds, leftover: r.leftover };
  }

  /** Pénalité de fin de manche pour un perdant (13 cartes). */
  function penaltyOf(ids) {
    const a = arrange(ids);
    return {
      penalty: a.admitted ? a.leftover.length : MAX_PENALTY,
      admitted: a.admitted,
      melds: a.melds,
      leftover: a.leftover,
    };
  }

  /**
   * Fermeture possible avec ces 14 cartes ? Renvoie la liste des cartes qu'on peut
   * défausser pour que les 13 autres soient entièrement combinées, tierce franche comprise.
   */
  function closeCandidates(ids) {
    if (ids.length !== HAND_SIZE + 1) return [];
    const S = makeSolver(ids);
    const out = [];
    for (let i = 0; i < ids.length; i++) {
      const rem = S.full ^ (1 << i);
      if (S.best(rem, false) === 0) out.push({ discard: ids[i], melds: S.build(rem, false).melds });
    }
    return out;
  }

  /**
   * Pour une main de 14 cartes : évalue chaque défausse possible. Pour la carte `discard`
   * retirée, `leftover` = cartes non combinées parmi les 13 restantes, `melds` = les
   * combinaisons, `franche` = une tierce franche est présente. Sans franche, l'arrangement est
   * donné « à titre indicatif » (comme `arrange`). Sert à l'IA des bots.
   */
  function discardOptions(ids) {
    if (ids.length !== HAND_SIZE + 1) return [];
    const S = makeSolver(ids);
    return ids.map((id, i) => {
      const rem = S.full ^ (1 << i);
      const franche = S.best(rem, false) < Infinity;
      const built = S.build(rem, !franche);
      return { discard: id, franche, leftover: built.leftover, melds: built.melds };
    });
  }

  /* ------------------------------------------------------------------ */
  /*  Disposition de la main                                              */
  /* ------------------------------------------------------------------ */

  const byRankThenId = (a, b) => CARDS[a].rank - CARDS[b].rank || a - b;
  const bySuitThenRank = (a, b) => CARDS[a].suit - CARDS[b].suit || CARDS[a].rank - CARDS[b].rank || a - b;

  /** Un groupe par couleur (valeurs croissantes), jokers à part. */
  function layoutBySuit(ids) {
    const groups = [[], [], [], []];
    const jokers = [];
    for (const id of ids) (CARDS[id].joker ? jokers : groups[CARDS[id].suit]).push(id);
    const out = groups.map((g) => g.sort(byRankThenId)).filter((g) => g.length);
    if (jokers.length) out.push(jokers.sort((a, b) => a - b));
    return out;
  }

  /** Cartes de même valeur regroupées ; les cartes seules sont rassemblées par valeur à la fin. */
  function layoutByRank(ids) {
    const byRank = new Map();
    const jokers = [];
    for (const id of ids) {
      if (CARDS[id].joker) { jokers.push(id); continue; }
      const r = CARDS[id].rank;
      if (!byRank.has(r)) byRank.set(r, []);
      byRank.get(r).push(id);
    }
    const out = [];
    const singles = [];
    for (const r of [...byRank.keys()].sort((a, b) => a - b)) {
      const g = byRank.get(r).sort(bySuitThenRank);
      if (g.length >= 2) out.push(g); else singles.push(g[0]);
    }
    if (singles.length) out.push(singles);
    if (jokers.length) out.push(jokers.sort((a, b) => a - b));
    return out;
  }

  /** Disposition « automatique » : meilleures combinaisons d'abord, le reste à droite. */
  function layoutAuto(ids) {
    const a = arrange(ids);
    const orderMeld = (g) => {
      const info = analyzeMeld(g);
      return info.kind === 'set' ? g.slice().sort(bySuitThenRank) : sortRun(g);
    };
    const groups = a.melds
      .map(orderMeld)
      .sort((x, y) => (analyzeMeld(y).franche ? 1 : 0) - (analyzeMeld(x).franche ? 1 : 0));
    if (a.leftover.length) groups.push(a.leftover.slice().sort(bySuitThenRank));
    return groups;
  }

  /** Ordonne une suite pour l'affichage : jokers placés dans les trous, puis en fin de suite. */
  function sortRun(g) {
    const nm = g.filter((id) => !CARDS[id].joker);
    const jk = g.filter((id) => CARDS[id].joker);
    const n = g.length;
    const rankOf = (id, hi) => (hi && CARDS[id].rank === 1 ? 14 : CARDS[id].rank);
    let v = null;
    for (const hi of [false, true]) {
      const pos = nm.map((id) => rankOf(id, hi));
      const lo = Math.min(...pos), up = Math.max(...pos);
      if (up - lo + 1 <= n) { v = { lo, hi }; break; }
    }
    if (!v) return g.slice();
    const start = Math.max(1, Math.min(v.lo, 15 - n));
    const byPos = new Map(nm.map((id) => [rankOf(id, v.hi), id]));
    const out = [];
    let j = 0;
    for (let p = start; p < start + n; p++) out.push(byPos.has(p) ? byPos.get(p) : jk[j++]);
    return out;
  }

  /** Mélange de Fisher-Yates ; `rnd(n)` doit renvoyer un entier dans [0, n). */
  function shuffle(arr, rnd) {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = rnd(i + 1);
      const t = arr[i]; arr[i] = arr[j]; arr[j] = t;
    }
    return arr;
  }

  return {
    BASE_DECK, DEFAULT_JOKERS, MAX_JOKERS, DECK_SIZE, HAND_SIZE, ELIMINATION, MAX_PENALTY,
    card, CARDS, deckIds,
    analyzeMeld, arrange, penaltyOf, closeCandidates, discardOptions,
    layoutBySuit, layoutByRank, layoutAuto, sortRun,
    shuffle,
  };
});
