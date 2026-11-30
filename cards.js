/* Helpers DOM + rendu des cartes (sans innerHTML : les noms de joueurs restent du texte). */
(function () {
  'use strict';
  const NS = 'http://www.w3.org/2000/svg';

  /** h('div', {class:'x', onclick: fn, dataset:{a:1}}, 'texte', autreNoeud) */
  function h(tag, props, ...kids) {
    const el = document.createElement(tag);
    if (props) {
      for (const k of Object.keys(props)) {
        const v = props[k];
        if (v == null || v === false) continue;
        if (k === 'class') el.className = v;
        else if (k === 'dataset') Object.assign(el.dataset, v);
        else if (k === 'style' && typeof v === 'object') {
          for (const sk of Object.keys(v)) { if (sk.startsWith('--')) el.style.setProperty(sk, v[sk]); else el.style[sk] = v[sk]; }
        }
        else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
        else if (k === 'text') el.textContent = v;
        else el.setAttribute(k, v === true ? '' : v);
      }
    }
    for (const kid of kids.flat()) {
      if (kid == null || kid === false) continue;
      el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
    }
    return el;
  }

  function svgUse(href, cls) {
    const s = document.createElementNS(NS, 'svg');
    s.setAttribute('viewBox', '0 0 24 24');
    if (cls) s.setAttribute('class', cls);
    s.setAttribute('aria-hidden', 'true');
    const u = document.createElementNS(NS, 'use');
    u.setAttribute('href', '#' + href);
    s.appendChild(u);
    return s;
  }
  const icon = (name, cls = 'ic') => svgUse('i-' + name, cls);
  const suitIcon = (suit) => svgUse('suit-' + suit);

  function corner(pos, c, label) {
    if (c.joker) return h('span', { class: 'corner ' + pos }, icon('star', 'ic fill'));
    return h('span', { class: 'corner ' + pos }, h('b', null, label), suitIcon(c.suit));
  }

  function cardEl(id, extra) {
    const c = Rules.card(id);
    const label = c.joker ? '' : I18n.rank(c.rank);
    const el = h('div', {
      class: 'card ' + (c.joker ? 'joker' : 's' + c.suit + (c.rank === 1 ? ' ace' : '') + (c.rank === 10 ? ' r10' : '')),
      dataset: { id: String(id) },
      role: 'img',
      'aria-label': I18n.cardName(id),
    });
    el.append(corner('tl', c, label));
    if (c.joker) {
      el.append(h('span', { class: 'jk' }, 'JOKER'), h('span', { class: 'mid' }, icon('star', 'ic fill')));
    } else if (c.rank >= 11) {
      el.append(h('span', { class: 'mid' }, h('span', { class: 'face' }, label, suitIcon(c.suit))));
    } else {
      el.append(h('span', { class: 'mid' }, suitIcon(c.suit)));
    }
    el.append(corner('br', c, label));
    if (extra) el.classList.add(...extra.split(' '));
    return el;
  }

  const cardBack = () => h('div', { class: 'card back' });

  window.UI = { h, icon, suitIcon, cardEl, cardBack, svgUse };
})();
