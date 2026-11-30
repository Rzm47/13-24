/*
 * La main du joueur : des GROUPES de cartes (une suite ou un brelan en préparation).
 * Glisser-déposer au doigt ou à la souris, insertion précise (barre indicatrice),
 * animations FLIP, zone de défausse.
 */
(function () {
  'use strict';
  const { h, icon, cardEl } = UI;

  const THRESHOLD = 6; // px avant qu'un appui devienne un glissement

  class Rack {
    /**
     * hooks : onChange(groups), onTap(id), zoneAt(cx, cy) → 'discard' | null,
     *         onZone(zone), onDropZone(zone, id, dragEl, transform) → bool, onDragStart(id), onDragEnd()
     */
    constructor(root, hooks) {
      this.root = root;
      this.hooks = hooks || {};
      this.groups = [];
      this.els = new Map();
      this.groupEls = [];
      this.selected = null;
      this.drag = null;
      this.cand = null;
      this.deferred = null;
      this.aid = null;
      this.bar = h('div', { class: 'dropbar', hidden: true });
      this._mv = (e) => this._move(e);
      this._up = (e) => this._end(e, false);
      this._cn = (e) => this._end(e, true);
      let to;
      window.addEventListener('resize', () => {
        clearTimeout(to);
        to = setTimeout(() => this.render({ animate: false }), 120);
      });
    }

    /* ------------------------------ accès ------------------------------ */
    getGroups() { return this.groups.map((g) => g.slice()); }
    ids() { return this.groups.flat(); }
    cardEl(id) { return this.els.get(id) || null; }
    rectOf(id) { const e = this.els.get(id); return e ? e.getBoundingClientRect() : null; }
    cardSize() {
      const any = this.els.values().next().value;
      if (any && any.offsetWidth) return { w: any.offsetWidth, h: any.offsetHeight };
      const w = parseFloat(getComputedStyle(this.root).getPropertyValue('--cw')) || 52;
      return { w, h: w * 1.42 };
    }
    setAid(fn) { this.aid = fn; this._applyAid(); }
    refreshAid() { this._applyAid(); }

    setGroups(groups, opts = {}) {
      if (this.drag) { this.deferred = groups; return; }
      this.groups = groups.map((g) => g.slice()).filter((g) => g.length);
      if (this.selected != null && !this.ids().includes(this.selected)) this.selected = null;
      this.render({ animate: opts.animate !== false });
    }

    /** Recrée les faces (changement de langue : lettres des figures). */
    rebuildFaces() {
      for (const el of this.els.values()) el.remove();
      this.els.clear();
      this.render({ animate: false });
    }

    setSelected(id) {
      this.selected = id;
      for (const [cid, el] of this.els) el.classList.toggle('selected', cid === id);
    }
    markFresh(id) {
      const el = this.els.get(id);
      if (!el) return;
      el.classList.remove('fresh');
      void el.offsetWidth;
      el.classList.add('fresh');
      setTimeout(() => el.classList.remove('fresh'), 1500);
    }
    removeLocal(id) {
      this.groups = this.groups.map((g) => g.filter((x) => x !== id)).filter((g) => g.length);
      if (this.selected === id) this.selected = null;
      this.render({ animate: true });
    }

    /* ----------------------------- rendu ------------------------------ */
    _makeCard(id) {
      const el = cardEl(id);
      el.addEventListener('pointerdown', (e) => this._down(e, id, el));
      el.addEventListener('contextmenu', (e) => e.preventDefault());
      el.addEventListener('dragstart', (e) => e.preventDefault());
      return el;
    }

    render({ animate = true } = {}) {
      const first = new Map();
      if (animate) for (const [id, el] of this.els) if (el.isConnected) first.set(id, el.getBoundingClientRect());
      const ids = new Set(this.groups.flat());
      for (const [id, el] of [...this.els]) if (!ids.has(id)) { el.remove(); this.els.delete(id); }
      for (const id of ids) if (!this.els.has(id)) this.els.set(id, this._makeCard(id));
      while (this.groupEls.length < this.groups.length) this.groupEls.push(h('div', { class: 'group' }));
      while (this.groupEls.length > this.groups.length) this.groupEls.pop().remove();
      this.groups.forEach((g, gi) => {
        const ge = this.groupEls[gi];
        const kids = g.map((id) => this.els.get(id));
        const badge = ge.querySelector(':scope > .gbadge');
        ge.replaceChildren(...kids, ...(badge ? [badge] : []));
      });
      this.root.replaceChildren(...this.groupEls, this.bar);
      this.root.classList.toggle('dragging-now', !!this.drag);
      for (const [id, el] of this.els) el.classList.toggle('selected', id === this.selected);
      this._squeeze();
      this._applyAid();
      if (animate && first.size) {
        for (const [id, el] of this.els) {
          const f = first.get(id);
          if (!f || el === (this.drag && this.drag.el)) continue;
          const l = el.getBoundingClientRect();
          const dx = f.left - l.left, dy = f.top - l.top;
          if (Math.abs(dx) < 1 && Math.abs(dy) < 1) continue;
          el.animate([{ transform: `translate(${dx}px,${dy}px)` }, { transform: 'none' }], { duration: 230, easing: 'cubic-bezier(.2,.8,.2,1)' });
        }
      }
    }

    /** Un groupe très long se resserre pour ne jamais dépasser la largeur de l'écran. */
    _squeeze() {
      const cw = this.cardSize().w;
      const cs = getComputedStyle(this.root);
      const W = this.root.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
      const base = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--vis')) || 0.52;
      this.groups.forEach((g, gi) => {
        const ge = this.groupEls[gi];
        const n = g.length;
        const pad = cw * 0.2;
        const need = pad + cw * (1 + (n - 1) * base);
        if (n > 1 && need > W) {
          const vis = Math.max(0.3, (W - pad - cw) / ((n - 1) * cw));
          ge.style.setProperty('--vis', vis.toFixed(3));
        } else ge.style.removeProperty('--vis');
      });
    }

    _applyAid() {
      this.groups.forEach((g, gi) => {
        const ge = this.groupEls[gi];
        const info = this.aid && g.length >= 3 ? this.aid(g) : null;
        const ok = !!(info && info.valid);
        ge.classList.toggle('ok', ok);
        ge.classList.toggle('franche', ok && info.franche);
        let b = ge.querySelector(':scope > .gbadge');
        if (ok) {
          if (!b) { b = h('span', { class: 'gbadge' }); ge.appendChild(b); }
          b.replaceChildren(icon(info.franche ? 'star' : 'check', info.franche ? 'ic fill' : 'ic'));
        } else if (b) b.remove();
      });
    }

    /* ----------------------- glisser-déposer --------------------------- */
    _down(e, id, el) {
      if (this.drag || this.cand) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      this.cand = { id, el, x: e.clientX, y: e.clientY, pid: e.pointerId, type: e.pointerType, started: false };
      try { el.setPointerCapture(e.pointerId); } catch (_) { /* */ }
      window.addEventListener('pointermove', this._mv, { passive: false });
      window.addEventListener('pointerup', this._up);
      window.addEventListener('pointercancel', this._cn);
    }

    _move(e) {
      const c = this.cand;
      if (!c || e.pointerId !== c.pid) return;
      if (!c.started) {
        if (Math.hypot(e.clientX - c.x, e.clientY - c.y) < THRESHOLD) return;
        this._start(e);
      }
      e.preventDefault();
      this._place(e);
    }

    _start(e) {
      const c = this.cand;
      c.started = true;
      const r = c.el.getBoundingClientRect();
      const dragEl = cardEl(c.id);
      dragEl.classList.add('dragging');
      dragEl.style.setProperty('--cw', r.width + 'px');
      document.body.appendChild(dragEl);
      this.drag = {
        id: c.id, el: c.el, dragEl, w: r.width, h: r.height,
        grabX: c.x - r.left, grabY: c.y - r.top,
        lift: c.type === 'touch' || c.type === 'pen' ? -r.height * 0.62 : 0,
        target: null, zone: null, lastX: e.clientX, tilt: 0, transform: '',
      };
      c.el.classList.add('ghost');
      this.root.classList.add('dragging-now');
      if (navigator.vibrate) { try { navigator.vibrate(8); } catch (_) { /* */ } }
      this.hooks.onDragStart && this.hooks.onDragStart(c.id);
    }

    _place(e) {
      const d = this.drag;
      const x = e.clientX - d.grabX;
      const y = e.clientY - d.grabY + d.lift;
      d.tilt = Math.max(-9, Math.min(9, d.tilt * 0.6 + (e.clientX - d.lastX) * 0.55));
      d.lastX = e.clientX;
      d.transform = `translate(${x}px, ${y}px) scale(1.08) rotate(${d.tilt.toFixed(1)}deg)`;
      d.dragEl.style.transform = d.transform;
      const cx = x + d.w / 2, cy = y + d.h / 2;
      d.cx = cx; d.cy = cy; d.x = x; d.y = y;
      const zone = this.hooks.zoneAt ? this.hooks.zoneAt(cx, cy) : null;
      if (zone !== d.zone) {
        d.zone = zone;
        this.hooks.onZone && this.hooks.onZone(zone);
      }
      if (zone) { d.target = null; this.hideBar(); return; }
      d.target = this.hit(cx, cy);
      this.showBar(d.target);
    }

    _end(e, cancelled) {
      const c = this.cand;
      if (!c || (e && e.pointerId !== c.pid)) return;
      window.removeEventListener('pointermove', this._mv);
      window.removeEventListener('pointerup', this._up);
      window.removeEventListener('pointercancel', this._cn);
      try { c.el.releasePointerCapture(c.pid); } catch (_) { /* */ }
      this.cand = null;
      const d = this.drag;
      if (!d) {
        if (!cancelled && this.hooks.onTap) this.hooks.onTap(c.id);
        return;
      }
      this.drag = null;
      this.hideBar();
      this.hooks.onZone && d.zone && this.hooks.onZone(null);
      this.root.classList.remove('dragging-now');
      c.el.classList.remove('ghost');
      let handled = false;
      if (!cancelled && d.zone && this.hooks.onDropZone) {
        handled = !!this.hooks.onDropZone(d.zone, d.id, d.dragEl, d.transform, d);
      }
      if (handled) {
        // l'appelant anime et supprime dragEl
      } else if (!cancelled && d.target) {
        this.groups = Rack.place(this.groups, d.id, d.target);
        const el = this.els.get(d.id);
        if (el) el.classList.add('hide');
        this.render({ animate: true });
        const final = (this.els.get(d.id) || el).getBoundingClientRect();
        this._land(d.dragEl, d.transform, final, () => { const n = this.els.get(d.id); if (n) n.classList.remove('hide'); });
        this.hooks.onChange && this.hooks.onChange(this.getGroups());
      } else {
        this._land(d.dragEl, d.transform, c.el.getBoundingClientRect());
      }
      this.hooks.onDragEnd && this.hooks.onDragEnd();
      if (this.deferred) { const g = this.deferred; this.deferred = null; this.setGroups(g); }
    }

    _land(dragEl, from, rect, done) {
      const to = `translate(${rect.left}px, ${rect.top}px) scale(1) rotate(0deg)`;
      const a = dragEl.animate([{ transform: from }, { transform: to }], { duration: 190, easing: 'cubic-bezier(.2,.8,.2,1)', fill: 'forwards' });
      const fin = () => { dragEl.remove(); done && done(); };
      a.onfinish = fin;
      a.oncancel = fin;
    }

    /** Où tomberait une carte dont le centre est (cx, cy) ? */
    hit(cx, cy) {
      const rr = this.root.getBoundingClientRect();
      const M = 46;
      if (cx < rr.left - M || cx > rr.right + M || cy < rr.top - M * 1.3 || cy > rr.bottom + M) return null;
      if (!this.groups.length) return { kind: 'new', at: 0 };
      const rects = this.groupEls.map((ge) => ge.getBoundingClientRect());
      for (let gi = 0; gi < rects.length; gi++) {
        const r = rects[gi];
        if (cx >= r.left - 3 && cx <= r.right + 3 && cy >= r.top - 10 && cy <= r.bottom + 10) {
          const cards = this.groups[gi].map((id) => this.els.get(id));
          let idx = cards.length;
          for (let k = 0; k < cards.length; k++) {
            const a = cards[k].getBoundingClientRect();
            const next = cards[k + 1];
            const right = next ? next.getBoundingClientRect().left : a.right;
            if (cx < (a.left + right) / 2) { idx = k; break; }
          }
          return { kind: 'in', g: gi, i: idx };
        }
      }
      let best = 0, bd = Infinity;
      for (let gi = 0; gi < rects.length; gi++) {
        const r = rects[gi];
        const dx = Math.max(r.left - cx, 0, cx - r.right);
        const dy = Math.max(r.top - cy, 0, cy - r.bottom);
        const dd = Math.hypot(dx, dy * 1.5);
        if (dd < bd) { bd = dd; best = gi; }
      }
      const r = rects[best];
      const before = cy < r.top ? true : cy > r.bottom ? false : cx < (r.left + r.right) / 2;
      return { kind: 'new', at: before ? best : best + 1 };
    }

    showBar(t) {
      if (!t) return this.hideBar();
      const rr = this.root.getBoundingClientRect();
      const bar = this.bar;
      bar.hidden = false;
      if (t.kind === 'in') {
        const ids = this.groups[t.g];
        const cards = ids.map((id) => this.els.get(id));
        const gr = this.groupEls[t.g].getBoundingClientRect();
        const x = t.i < cards.length ? cards[t.i].getBoundingClientRect().left : cards[cards.length - 1].getBoundingClientRect().right;
        bar.classList.remove('new');
        bar.style.left = x - rr.left - 2.5 + 'px';
        bar.style.top = gr.top - rr.top + 'px';
        bar.style.height = gr.height + 'px';
      } else {
        const n = this.groups.length;
        const ref = this.groupEls[Math.min(t.at, n - 1)];
        const gr = ref.getBoundingClientRect();
        const before = t.at < n;
        const w = this.cardSize().w * 0.34;
        const gap = this.cardSize().w * 0.13;
        const x = before ? gr.left - gap : gr.right + gap;
        bar.classList.add('new');
        bar.style.left = x - rr.left - w / 2 + 'px';
        bar.style.top = gr.top - rr.top + 'px';
        bar.style.height = gr.height + 'px';
      }
    }
    hideBar() { this.bar.hidden = true; }

    /** Applique une insertion (pure) : retire `id` s'il existe déjà, puis le place. */
    static place(groups, id, t) {
      const g = groups.map((x) => x.slice());
      let sg = -1, si = -1;
      g.forEach((grp, gi) => { const k = grp.indexOf(id); if (k >= 0) { sg = gi; si = k; } });
      if (!t) t = { kind: 'new', at: g.length };
      if (t.kind === 'in' && g[t.g]) {
        g[t.g].splice(t.i, 0, id);
        if (sg >= 0) { const k = sg === t.g && si >= t.i ? si + 1 : si; g[sg].splice(k, 1); }
      } else {
        const at = Math.max(0, Math.min(t.at, g.length));
        g.splice(at, 0, [id]);
        if (sg >= 0) { const k = sg >= at ? sg + 1 : sg; g[k].splice(si, 1); }
      }
      return g.filter((x) => x.length);
    }
  }

  window.Rack = Rack;
})();
