/* 13-24 — application cliente. */
(function () {
  'use strict';
  const { h, icon, cardEl, cardBack } = UI;
  const $ = (s, r = document) => r.querySelector(s);
  const t = (k, p) => I18n.t(k, p);

  /* ===================================================================== */
  /*  Stockage local                                                        */
  /* ===================================================================== */
  const store = {
    get(k, d) { try { const v = localStorage.getItem('c1324.' + k); return v == null ? d : JSON.parse(v); } catch (_) { return d; } },
    set(k, v) { try { localStorage.setItem('c1324.' + k, JSON.stringify(v)); } catch (_) { /* */ } },
    del(k) { try { localStorage.removeItem('c1324.' + k); } catch (_) { /* */ } },
  };

  /* ===================================================================== */
  /*  État                                                                  */
  /* ===================================================================== */
  const S = {
    conn: 'connecting',
    session: store.get('session', null),
    st: null,
    seq: -1,
    clock: 0,
    rack: null,
    els: {},
    pending: null, // emplacement choisi pour la carte qu'on est en train de piocher
    busy: false,
    sortMode: 'suit',
    flash: null,
    ticker: null,
    lastRound: -1,
    lastPhase: null,
    lastTurn: null,
    hideDiscardTop: false,
    layoutTimer: null,
    layoutDirty: false,
    lastDrawn: null,
    settings: Object.assign({ sound: true, aid: true, fourColor: false }, store.get('settings', {})),
    invite: null,
    resuming: false,
  };

  const isMyTurn = () => !!(S.st && S.st.phase === 'playing' && S.st.turn === S.st.you);
  const me = () => S.st && S.st.players.find((p) => p.id === S.st.you);
  const seatOf = (id) => (S.st ? S.st.players.findIndex((p) => p.id === id) : 0);
  const pById = (id) => (S.st ? S.st.players.find((p) => p.id === id) : null);
  const nameOf = (id) => { const p = pById(id); return p ? p.name : '?'; };
  const now = () => Date.now() + S.clock;

  function avatar(p, seat) {
    const name = p ? p.name : '?';
    if (p && p.bot) return h('div', { class: 'avatar bot av' + (seat % 6), title: t('bot') }, icon('bot'));
    return h('div', { class: 'avatar av' + (seat % 6) }, Array.from(name)[0].toUpperCase());
  }

  /* ===================================================================== */
  /*  Sons, vibrations                                                      */
  /* ===================================================================== */
  const Snd = {
    ctx: null,
    unlock() {
      if (!this.ctx) { try { this.ctx = new (window.AudioContext || window.webkitAudioContext)(); } catch (_) { /* */ } }
      if (this.ctx && this.ctx.state === 'suspended') this.ctx.resume();
    },
    tone(f, d = 0.1, o = {}) {
      if (!S.settings.sound || !this.ctx) return;
      const { type = 'sine', vol = 0.07, at = 0, to = null } = o;
      const t0 = this.ctx.currentTime + at;
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(f, t0);
      if (to) osc.frequency.exponentialRampToValueAtTime(to, t0 + d);
      g.gain.setValueAtTime(vol, t0);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + d);
      osc.connect(g).connect(this.ctx.destination);
      osc.start(t0);
      osc.stop(t0 + d + 0.03);
    },
    card() { this.tone(540, 0.07, { type: 'triangle', vol: 0.06, to: 250 }); },
    turn() { this.tone(660, 0.12); this.tone(880, 0.2, { at: 0.12 }); },
    bad() { this.tone(240, 0.3, { type: 'sawtooth', vol: 0.05, to: 120 }); },
    win() { [523, 659, 784, 1047].forEach((f, i) => this.tone(f, 0.22, { at: i * 0.11 })); },
    tick() { this.tone(980, 0.04, { vol: 0.035 }); },
  };
  const buzz = (ms) => { if (navigator.vibrate) { try { navigator.vibrate(ms); } catch (_) { /* */ } } };

  /* ===================================================================== */
  /*  Messages éphémères                                                    */
  /* ===================================================================== */
  function toast(text, kind = '') {
    const box = $('#toasts');
    const el = h('div', { class: 'toast ' + kind }, text);
    box.appendChild(el);
    while (box.children.length > 3) box.firstChild.remove();
    setTimeout(() => el.remove(), 3300);
  }

  /** Message court dans la barre de consigne (et secousse sur l'élément visé). */
  function flash(text, el) {
    S.flash = { text, until: Date.now() + 2600 };
    renderCoach();
    setTimeout(() => { if (S.flash && Date.now() >= S.flash.until) { S.flash = null; renderCoach(); } }, 2700);
    if (el) { el.classList.remove('shake'); void el.offsetWidth; el.classList.add('shake'); setTimeout(() => el.classList.remove('shake'), 450); }
    buzz(20);
  }

  /* ===================================================================== */
  /*  Fenêtres                                                              */
  /* ===================================================================== */
  const modals = [];
  function openModal(id, o) {
    closeModal(id, true);
    const tr = $('#toasts'); if (tr) tr.replaceChildren();
    const close = () => closeModal(id);
    const dismissible = o.dismissible !== false;
    const dlg = h('div', { class: 'dialog' + (o.wide ? ' wide' : ''), role: 'dialog', 'aria-modal': 'true', 'aria-label': o.title || '' },
      h('header', null,
        h('h2', null, o.title || ''),
        dismissible ? h('button', { class: 'icon-btn', type: 'button', onclick: close, 'aria-label': t('close') }, icon('x')) : null),
      h('div', { class: 'body' }, o.body),
      o.footer && o.footer.length ? h('footer', null, o.footer) : null);
    const ov = h('div', { class: 'overlay', dataset: { modal: id } }, dlg);
    if (dismissible) ov.addEventListener('pointerdown', (e) => { if (e.target === ov) close(); });
    $('#modal-root').appendChild(ov);
    modals.push({ id, ov, dlg, onClose: o.onClose, dismissible });
    return dlg;
  }
  function closeModal(id, silent) {
    const i = modals.findIndex((m) => m.id === id);
    if (i < 0) return;
    const m = modals.splice(i, 1)[0];
    m.ov.remove();
    if (!silent && m.onClose) m.onClose();
  }
  const hasModal = (id) => modals.some((m) => m.id === id);
  function updateModal(id, { title, body, footer }) {
    const m = modals.find((x) => x.id === id);
    if (!m) return false;
    const bodyEl = m.dlg.querySelector('.body');
    const st = bodyEl.scrollTop;
    if (title != null) m.dlg.querySelector('h2').textContent = title;
    bodyEl.replaceChildren(...[].concat(body));
    const old = m.dlg.querySelector('footer');
    if (old) old.remove();
    if (footer && footer.length) m.dlg.appendChild(h('footer', null, footer));
    bodyEl.scrollTop = st;
    return true;
  }
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { const m = modals[modals.length - 1]; if (m && m.dismissible) closeModal(m.id); }
  });

  function confirmDialog(text, yesLabel, onYes, danger = true) {
    openModal('confirm', {
      title: t('confirm'),
      body: [h('p', null, text)],
      footer: [
        h('button', { class: 'btn', type: 'button', onclick: () => closeModal('confirm') }, t('cancel')),
        h('button', { class: 'btn ' + (danger ? 'danger' : 'primary'), type: 'button', onclick: () => { closeModal('confirm'); onYes(); } }, yesLabel),
      ],
    });
  }

  /* ===================================================================== */
  /*  Réseau                                                                */
  /* ===================================================================== */
  const Net = {
    ws: null, backoff: 400, pingTimer: null, queue: null, retry: null,
    connect() {
      clearTimeout(this.retry);
      if (this.ws && (this.ws.readyState === 0 || this.ws.readyState === 1)) return;
      S.conn = 'connecting';
      let ws;
      try { ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws'); } catch (_) { return this.later(); }
      this.ws = ws;
      ws.onopen = () => {
        S.conn = 'open';
        this.backoff = 400;
        if (this.queue) { const q = this.queue; this.queue = null; this.send(q); }
        else if (S.session) { S.resuming = true; this.send({ t: 'resume', room: S.session.room, token: S.session.token }); }
        clearInterval(this.pingTimer);
        this.pingTimer = setInterval(() => this.send({ t: 'ping' }), 20000);
        renderNet();
      };
      ws.onmessage = (m) => { try { onMessage(JSON.parse(m.data)); } catch (e) { console.error(e); } };
      ws.onclose = () => {
        if (this.ws !== ws) return;
        S.conn = 'closed';
        clearInterval(this.pingTimer);
        renderNet();
        this.later();
      };
      ws.onerror = () => { /* onclose suit */ };
    },
    later() {
      clearTimeout(this.retry);
      this.retry = setTimeout(() => this.connect(), this.backoff);
      this.backoff = Math.min(this.backoff * 1.6, 4000);
    },
    send(o) {
      if (this.ws && this.ws.readyState === 1) { this.ws.send(JSON.stringify(o)); return true; }
      return false;
    },
    /** Envoie dès que la connexion est ouverte (création / jointure). */
    sendWhenOpen(o) {
      if (!this.send(o)) { this.queue = o; this.connect(); }
    },
  };

  function onMessage(d) {
    switch (d.t) {
      case 'joined':
        S.session = { room: d.room, token: d.token, you: d.you };
        store.set('session', S.session);
        S.resuming = false;
        if (location.pathname !== '/') history.replaceState(null, '', '/');
        break;
      case 'state': onState(d); break;
      case 'error': onError(d.code); break;
      case 'kicked':
        resetToHome();
        toast(t('toast.kicked'), 'warn');
        break;
      default: break;
    }
  }

  function onError(code) {
    S.busy = false;
    if (code === 'no_session') {
      const wasResuming = S.resuming;
      S.resuming = false;
      S.session = null;
      store.del('session');
      if (wasResuming || !S.st) { resetToHome(); return; }
    }
    const msg = t('err.' + code);
    if (!S.st || code === 'room_not_found' || code === 'room_full' || code === 'game_started' || code === 'server_busy') {
      showHomeError(msg);
      return;
    }
    toast(msg, 'warn');
    Net.send({ t: 'sync' });
    renderAll();
  }

  /* ===================================================================== */
  /*  Réception d'un état                                                   */
  /* ===================================================================== */
  function captureRects() {
    const q = (el) => (el ? el.getBoundingClientRect() : null);
    const r = { pile: q(S.els.pile), discard: q(S.els.discard), discardTop: q(S.els.discard && S.els.discard.querySelector('.layer.top .card')), opps: {} };
    document.querySelectorAll('.opp').forEach((o) => { r.opps[o.dataset.pid] = q(o.querySelector('.avatar')); });
    return r;
  }

  function onState(d) {
    if (d.seq < S.seq && d.room === (S.st && S.st.room)) return;
    S.seq = d.seq;
    S.resuming = false;
    S.clock = d.now - Date.now();
    const prev = S.st;
    const rects = prev && prev.phase !== 'lobby' ? captureRects() : null;
    S.st = d;
    S.busy = false;
    if (S.session && S.session.room !== d.room) { S.session.room = d.room; store.set('session', S.session); }

    const justDealt = d.phase === 'playing' && (!prev || prev.phase !== 'playing' || prev.round !== d.round);
    syncHand(d, prev, justDealt);

    const myTurnBefore = prev && prev.phase === 'playing' && prev.turn === prev.you;
    renderAll();
    processEvents(d, prev, rects);

    // C'est à moi : signal discret
    if (isMyTurn() && !myTurnBefore) {
      Snd.turn();
      buzz([40, 40, 40]);
      if (document.hidden) document.title = '🔔 13-24';
    }
    S.lastRound = d.round;
    S.lastPhase = d.phase;
  }

  /** Fusionne la disposition locale (source de vérité) avec la main envoyée par le serveur. */
  function syncHand(d, prev, justDealt) {
    const rack = S.rack;
    const serverGroups = d.hand;
    const sIds = new Set(serverGroups.flat());
    if (d.phase !== 'playing' || !sIds.size) {
      if (rack.ids().length) rack.setGroups([], { animate: false });
      S.pending = null;
      return;
    }
    if (justDealt || !rack.ids().length) {
      rack.setGroups(serverGroups, { animate: false });
      S.sortMode = 'suit';
      S.pending = null;
      S.lastDrawn = null;
      if (justDealt) dealAnimation();
      return;
    }
    const local = rack.getGroups();
    const lIds = new Set(local.flat());
    let groups = local.map((g) => g.filter((id) => sIds.has(id))).filter((g) => g.length);
    const removed = local.flat().length - groups.flat().length;
    const added = [...sIds].filter((id) => !lIds.has(id));
    for (const id of added) {
      groups = Rack.place(groups, id, S.pending ? S.pending.target : null);
      S.lastDrawn = id;
    }
    S.pending = null;
    if (added.length || removed) {
      rack.setGroups(groups);
      for (const id of added) rack.markFresh(id);
      scheduleLayout();
    }
  }

  function dealAnimation() {
    const root = S.rack.root;
    let i = 0;
    for (const el of root.querySelectorAll('.card')) el.style.setProperty('--i', i++);
    root.classList.add('deal-in');
    setTimeout(() => root.classList.remove('deal-in'), 1200);
  }

  /* ===================================================================== */
  /*  Évènements : animations et messages                                   */
  /* ===================================================================== */
  function flyCard({ from, to, id, back, flip, duration = 420, done }) {
    if (!from || !to) { done && done(); return; }
    const wrap = h('div', { style: { position: 'fixed', left: from.left + 'px', top: from.top + 'px', width: from.width + 'px', height: from.height + 'px', zIndex: 1800, margin: 0 } });
    const mk = (b) => { const c = b ? cardBack() : cardEl(id); c.style.setProperty('--cw', from.width + 'px'); c.style.position = 'absolute'; c.style.left = 0; c.style.top = 0; return c; };
    let inner = mk(back);
    wrap.appendChild(inner);
    $('#fx').appendChild(wrap);
    const dx = to.left - from.left, dy = to.top - from.top, sx = to.width / from.width;
    const a = wrap.animate(
      [{ transform: 'translate(0,0) scale(1)' }, { transform: `translate(${dx * 0.5}px,${dy * 0.5 - 18}px) scale(${(1 + sx) / 2 + 0.06})`, offset: 0.5 }, { transform: `translate(${dx}px,${dy}px) scale(${sx})` }],
      { duration, easing: 'cubic-bezier(.3,.7,.25,1)', fill: 'forwards' });
    if (flip && back) {
      const half = duration * 0.45;
      inner.animate([{ transform: 'scaleX(1)' }, { transform: 'scaleX(0)' }], { duration: half, delay: duration * 0.1, fill: 'forwards', easing: 'ease-in' });
      setTimeout(() => {
        const face = mk(false);
        wrap.replaceChild(face, inner);
        inner = face;
        face.animate([{ transform: 'scaleX(0)' }, { transform: 'scaleX(1)' }], { duration: half, fill: 'forwards', easing: 'ease-out' });
      }, duration * 0.1 + half);
    }
    const fin = () => { wrap.remove(); done && done(); };
    a.onfinish = fin;
    a.oncancel = fin;
  }

  function oppAvatarRect(pid) {
    const o = document.querySelector(`.opp[data-pid="${pid}"] .avatar`);
    return o ? o.getBoundingClientRect() : null;
  }

  function processEvents(d, prev, rects) {
    for (const e of d.events) {
      switch (e.e) {
        case 'deal': {
          Snd.card();
          if (d.round >= 1) toast(t('toast.round', { n: d.round, name: nameOf(e.starter) }));
          S.ticker = null;
          break;
        }
        case 'draw': animateDraw(e, d, rects); break;
        case 'discard': animateDiscard(e, d, rects); break;
        case 'reshuffle': toast(t('toast.reshuffle')); break;
        case 'autoplay': toast(t('toast.autoplay', { name: nameOf(e.by) }), 'warn'); break;
        case 'removed': toast(t('toast.removed', { name: nameOf(e.who) }), 'warn'); break;
        case 'badClose': Snd.bad(); showBadClose(e); break;
        case 'close': break;
        default: break;
      }
    }
    renderTicker();
  }

  function animateDraw(e, d, rects) {
    const mine = e.by === d.you;
    Snd.card();
    const src = e.from === 'pile' ? rects && rects.pile : rects && (rects.discardTop || rects.discard);
    if (!mine) {
      S.ticker = e.from === 'pile'
        ? { k: 'tick.drewPile', p: { name: nameOf(e.by) } }
        : { k: 'tick.tookDiscard', p: { name: nameOf(e.by), card: I18n.cardName(e.card) } };
      const to = oppAvatarRect(e.by);
      if (src && to) flyCard({ from: src, to, id: e.card, back: e.from === 'pile', duration: 380 });
      return;
    }
    S.ticker = null;
    const el = S.rack.cardEl(e.card);
    if (!el || !src) return;
    el.classList.add('hide');
    const to = el.getBoundingClientRect();
    flyCard({
      from: src, to, id: e.card, back: e.from === 'pile', flip: e.from === 'pile', duration: 460,
      done: () => { el.classList.remove('hide'); S.rack.markFresh(e.card); },
    });
  }

  function animateDiscard(e, d, rects) {
    if (e.by === d.you) return; // déjà animé au moment du geste
    Snd.card();
    S.ticker = { k: 'tick.discarded', p: { name: nameOf(e.by), card: I18n.cardName(e.card) } };
    const top = S.els.discard && S.els.discard.querySelector('.layer.top .card');
    const from = rects && rects.opps[e.by] || oppAvatarRect(e.by);
    if (!top || !from) return;
    top.classList.add('hide');
    flyCard({ from, to: top.getBoundingClientRect(), id: e.card, back: false, duration: 380, done: () => top.classList.remove('hide') });
  }

  /* ===================================================================== */
  /*  Rendu global                                                          */
  /* ===================================================================== */
  function showScreen(name) {
    for (const n of ['home', 'lobby', 'table']) $('#screen-' + n).hidden = n !== name;
  }

  function renderAll() {
    const st = S.st;
    if (!st) { showScreen('home'); renderHome(); renderNet(); return; }
    document.body.classList.toggle('four-color', !!S.settings.fourColor);
    if (st.phase === 'lobby') {
      closeModal('result', true); closeModal('close', true); closeModal('bad', true);
      showScreen('lobby');
      renderLobby();
    } else {
      showScreen('table');
      renderTable();
    }
    renderNet();
    renderResultModal();
  }

  function renderNet() {
    const b = $('#net-banner');
    const bad = S.conn !== 'open' && S.st;
    if (b) { b.hidden = !bad; if (bad) b.textContent = t('net.reconnecting'); }
    const note = $('#conn-note');
    if (note) {
      if (S.resuming && !S.st) { note.hidden = false; note.textContent = t('net.resuming'); }
      else if (S.conn !== 'open') { note.hidden = false; note.textContent = t('net.connecting'); }
      else note.hidden = true;
    }
  }

  function resetToHome() {
    S.session = null; store.del('session');
    S.st = null; S.seq = -1; S.pending = null; S.busy = false; S.resuming = false;
    if (S.rack) S.rack.setGroups([], { animate: false });
    for (const m of [...modals]) closeModal(m.id, true);
    renderAll();
  }

  /* ===================================================================== */
  /*  Accueil                                                               */
  /* ===================================================================== */
  function langButtons(container) {
    container.replaceChildren(...I18n.LANGS.map((l) =>
      h('button', { type: 'button', 'aria-pressed': String(I18n.lang === l.code), lang: l.code, onclick: () => setLanguage(l.code) }, l.label)));
  }

  function setLanguage(code) {
    I18n.setLang(code);
    store.set('lang', code);
    applyStaticTexts();
    if (S.rack) S.rack.rebuildFaces();
    renderAll();
    for (const id of ['settings', 'rules', 'scores', 'menu']) if (hasModal(id)) { closeModal(id, true); }
  }

  function applyStaticTexts() {
    document.documentElement.lang = I18n.lang;
    document.documentElement.dir = I18n.dir;
    document.documentElement.dataset.lang = I18n.lang;
    document.querySelectorAll('[data-i18n]').forEach((el) => { el.textContent = t(el.dataset.i18n); });
    document.querySelectorAll('[data-i18n-ph]').forEach((el) => { el.placeholder = t(el.dataset.i18nPh); });
    $('#btn-create').textContent = t('create');
    $('#btn-join').textContent = t('join');
    $('#btn-rules-home').textContent = t('rules.link');
    $('#btn-share').replaceChildren(icon('share'), ' ', t('share'));
    $('#btn-copy').replaceChildren(icon('copy'), ' ', t('copyLink'));
    $('#btn-sort span').textContent = t('sort');
    $('#btn-auto span').textContent = t('auto');
    $('#btn-close span').textContent = t('close.btn');
    $('#btn-discard').textContent = t('discard.btn');
    langButtons($('#lang-home'));
    document.title = '13-24';
    const names = { 'btn-menu': 'menu', 'btn-scores': 'scores', 'btn-leave-lobby': 'leave', 'btn-settings-lobby': 'settings' };
    for (const [id, k] of Object.entries(names)) $('#' + id).setAttribute('aria-label', t(k));
  }

  function renderHome() {
    const inv = S.invite;
    const banner = $('#invite-banner');
    banner.hidden = !inv;
    if (inv) banner.replaceChildren(t('invite.text'), ' ', h('b', { dir: 'ltr' }, inv));
    $('#inp-code').closest('.join-row').hidden = !!inv;
    $('.or').hidden = !!inv;
    $('#btn-create').textContent = inv ? t('join.invite') : t('create');
    $('#btn-create').dataset.mode = inv ? 'invite' : 'create';
    $('#btn-rules-home').hidden = false;
    langButtons($('#lang-home'));
    renderNet();
  }

  function showHomeError(msg) {
    const e = $('#home-error');
    e.textContent = msg;
    e.hidden = !msg;
    if (!S.st) { showScreen('home'); }
  }

  const normalizeDigits = (s) => s
    .replace(/[٠-٩]/g, (c) => String(c.charCodeAt(0) - 0x660))
    .replace(/[۰-۹]/g, (c) => String(c.charCodeAt(0) - 0x6f0))
    .replace(/\D/g, '');

  function playerName() {
    const inp = $('#inp-name');
    const v = inp.value.replace(/\s+/g, ' ').trim();
    if (!v) {
      inp.classList.remove('shake'); void inp.offsetWidth; inp.classList.add('shake');
      inp.focus();
      return null;
    }
    store.set('name', v);
    return v;
  }

  function setupHome() {
    const nameInp = $('#inp-name');
    nameInp.value = store.get('name', '');
    const codeInp = $('#inp-code');
    codeInp.addEventListener('input', () => { codeInp.value = normalizeDigits(codeInp.value).slice(0, 4); showHomeError(''); });
    codeInp.addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#btn-join').click(); });
    nameInp.addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#btn-create').click(); });
    $('#btn-create').addEventListener('click', () => {
      showHomeError('');
      const name = playerName();
      if (!name) return;
      if (S.invite) Net.sendWhenOpen({ t: 'join', room: S.invite, name });
      else Net.sendWhenOpen({ t: 'create', name });
    });
    $('#btn-join').addEventListener('click', () => {
      showHomeError('');
      const code = normalizeDigits(codeInp.value);
      if (code.length !== 4) { codeInp.classList.remove('shake'); void codeInp.offsetWidth; codeInp.classList.add('shake'); codeInp.focus(); return; }
      const name = playerName();
      if (!name) return;
      Net.sendWhenOpen({ t: 'join', room: code, name });
    });
    $('#btn-rules-home').addEventListener('click', openRules);
  }

  /* ===================================================================== */
  /*  Salon                                                                 */
  /* ===================================================================== */
  function inviteUrl() { return `${location.origin}/join/${S.st.room}`; }

  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); return true; } catch (_) { /* repli */ }
    const ta = h('textarea', { style: { position: 'fixed', opacity: 0 } });
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch (_) { /* */ }
    ta.remove();
    return ok;
  }

  function renderLobby() {
    const st = S.st;
    const isHost = st.host === st.you;
    $('#lobby-code').textContent = st.room;
    const list = $('#lobby-players');
    const rows = st.players.map((p, i) => {
      const removeBtn = isHost && p.id !== st.you
        ? h('button', {
          class: 'icon-btn', type: 'button', 'aria-label': p.bot ? t('bot.remove') : t('kick'),
          onclick: p.bot ? () => Net.send({ t: 'kick', id: p.id }) : () => confirmDialog(t('kick.confirm', { name: p.name }), t('kick'), () => Net.send({ t: 'kick', id: p.id })),
        }, icon('x'))
        : null;
      return h('li', { class: p.connected ? '' : 'off' },
        avatar(p, i),
        h('span', { class: 'name' }, p.name, p.id === st.you ? h('span', { class: 'you' }, ' · ' + t('you')) : null),
        p.bot ? h('span', { class: 'tag' }, icon('bot'), ' ', t('bot')) : null,
        p.id === st.host ? h('span', { class: 'tag', title: t('host') }, icon('crown', 'ic fill'), ' ', t('host')) : null,
        !p.connected ? h('span', { class: 'tag' }, icon('wifi-off'), ' ', t('offline')) : null,
        removeBtn);
    });
    if (st.players.length < 6) {
      rows.push(h('li', { class: 'empty' },
        h('span', null, t('lobby.waiting')),
        isHost ? h('button', { class: 'btn small', id: 'btn-add-bot', type: 'button', onclick: () => Net.send({ t: 'addBot' }) }, icon('plus'), ' ', t('bot.add')) : null));
    }
    list.replaceChildren(...rows);

    const panel = $('#lobby-host');
    const timerOpts = [0, 30, 60, 90, 120];
    const jokerOpts = [0, 1, 2, 3, 4];
    const timerTxt = st.settings.timer ? t('timer.s', { n: st.settings.timer }) : t('timer.off');
    const jokerRow = (control) => h('div', { class: 'setting-row' }, h('span', null, icon('star', 'ic fill'), ' ', t('jokers')), control);
    if (isHost) {
      const sel = h('select', { id: 'sel-timer', 'aria-label': t('timer') }, timerOpts.map((v) => h('option', { value: v, selected: st.settings.timer === v }, v ? t('timer.s', { n: v }) : t('timer.off'))));
      sel.addEventListener('change', () => Net.send({ t: 'settings', timer: Number(sel.value) }));
      const selJ = h('select', { id: 'sel-jokers', 'aria-label': t('jokers') }, jokerOpts.map((v) => h('option', { value: v, selected: st.settings.jokers === v }, v ? String(v) : t('jokers.none'))));
      selJ.addEventListener('change', () => Net.send({ t: 'settings', jokers: Number(selJ.value) }));
      panel.replaceChildren(
        h('div', { class: 'setting-row' }, h('span', null, icon('clock'), ' ', t('timer')), sel),
        jokerRow(selJ),
        h('button', { class: 'btn primary big', type: 'button', disabled: st.players.length < 2, onclick: () => { Snd.unlock(); Net.send({ t: 'start' }); } }, t('start')));
    } else {
      panel.replaceChildren(
        h('div', { class: 'setting-row' }, h('span', null, icon('clock'), ' ', t('timer')), h('b', null, timerTxt)),
        jokerRow(h('b', null, st.settings.jokers ? String(st.settings.jokers) : t('jokers.none'))));
    }
    $('#lobby-hint').textContent = isHost
      ? (st.players.length < 2 ? t('lobby.needTwo') : t('lobby.ready'))
      : t('lobby.waitHost', { name: nameOf(st.host) });
  }

  function setupLobby() {
    $('#btn-leave-lobby').addEventListener('click', () => confirmDialog(t('leave.confirm'), t('leave'), leaveGame));
    $('#btn-settings-lobby').addEventListener('click', openSettings);
    $('#lobby-code').addEventListener('click', async () => { if (await copyText(S.st.room)) toast(t('copied'), 'good'); });
    $('#btn-copy').addEventListener('click', async () => { if (await copyText(inviteUrl())) toast(t('copied'), 'good'); });
    $('#btn-share').addEventListener('click', async () => {
      const url = inviteUrl();
      if (navigator.share) {
        try { await navigator.share({ title: '13-24', text: t('share.text', { code: S.st.room }), url }); return; } catch (e) { if (e && e.name === 'AbortError') return; }
      }
      if (await copyText(url)) toast(t('copied'), 'good');
    });
  }

  function leaveGame() {
    Net.send({ t: 'leave' });
    resetToHome();
  }

  /* ===================================================================== */
  /*  Table                                                                 */
  /* ===================================================================== */
  function buildTable() {
    if (S.els.built) return;
    S.els.built = true;
    const mkPile = (id, from) => {
      const el = h('div', { class: 'pile', id, role: 'button', tabindex: '0' });
      el.addEventListener('pointerdown', (e) => onPilePointer(e, from, el));
      el.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pileTap(from, el); } });
      return el;
    };
    S.els.pile = mkPile('pile', 'pile');
    S.els.discard = mkPile('discard', 'discard');
    S.els.pileLabel = h('div', { class: 'plabel' });
    S.els.discardLabel = h('div', { class: 'plabel' });
    $('#drawpile').replaceChildren(S.els.pile, S.els.pileLabel);
    $('#discardpile').replaceChildren(S.els.discard, S.els.discardLabel);
  }

  function renderTable() {
    buildTable();
    const st = S.st;
    $('#tb-round').textContent = t('round', { n: st.round });
    $('#tb-room').textContent = st.room;
    renderOpps();
    renderTicker();
    renderPiles();
    renderCoach();
    const m = me();
    S.rack.root.classList.toggle('spectator', !!(m && m.eliminated) || st.phase !== 'playing');
    if (st.phase !== 'playing' || !isMyTurn() || st.turnPhase !== 'discard') S.rack.setSelected(null);
    renderActions();
  }

  function renderOpps() {
    const st = S.st;
    const n = st.players.length;
    const myIdx = seatOf(st.you);
    const others = [];
    for (let k = 1; k < n; k++) others.push((myIdx + k) % n);
    const box = $('#opps');
    box.replaceChildren(...others.map((i) => {
      const p = st.players[i];
      const turn = st.phase === 'playing' && st.turn === p.id;
      const cls = 'opp' + (turn ? ' turn' : '') + (p.eliminated ? ' out' : '') + (!p.connected && !p.eliminated ? ' off' : '');
      const cards = Math.min(p.count, 14);
      return h('div', { class: cls, dataset: { pid: p.id } },
        turn && st.deadline ? h('span', { class: 'timer', dataset: { dl: st.deadline } }, '') : null,
        h('div', { style: { position: 'relative' } }, avatar(p, i)),
        h('div', { class: 'oname' }, p.name),
        h('div', { class: 'opts' + (p.score >= 18 ? ' crit' : p.score >= 12 ? ' warn' : '') }, p.eliminated ? t('out') : `${p.score}/24`),
        !p.eliminated ? h('div', { class: 'ocards' }, h('i'), cards || ''): null);
    }));
    tickTimers();
  }

  function renderTicker() {
    const el = $('#ticker');
    el.textContent = S.ticker ? t(S.ticker.k, S.ticker.p) : '';
  }

  /** Piles : les éléments persistent (un glissement peut être en cours dessus). */
  function renderPiles() {
    const st = S.st;
    const can = isMyTurn() && st.turnPhase === 'draw';
    const dp = S.els.pile, dc = S.els.discard;
    const layers = [];
    if (st.pile > 0) {
      const n = Math.min(3, st.pile);
      for (let i = n - 1; i >= 0; i--) layers.push(h('div', { class: 'layer', style: { transform: `translate(${i * -2.5}px, ${i * -2.5}px)` } }, cardBack()));
      layers.push(h('span', { class: 'count' }, st.pile));
    } else layers.push(h('div', { class: 'empty' }, t('pile.empty')));
    dp.replaceChildren(...layers);
    dp.classList.toggle('can', can);
    dp.setAttribute('aria-label', t('pile.draw'));

    const dl = [];
    const dead = Math.min(3, st.dead);
    for (let i = dead; i >= 1; i--) dl.push(h('div', { class: 'layer', style: { transform: `translate(${i * 2.5}px, ${i * 2.5}px)` } }, cardBack()));
    if (st.offered) {
      const top = cardEl(st.offered.card);
      if (S.hideDiscardTop) top.classList.add('hide');
      dl.push(h('div', { class: 'layer top' }, top));
    } else if (!dead) dl.push(h('div', { class: 'empty' }, t('pile.noDiscard')));
    else dl.push(h('div', { class: 'empty' }, ''));
    dc.replaceChildren(...dl);
    dc.classList.toggle('can', can && !!st.offered);
    dc.setAttribute('aria-label', t('pile.discard'));

    S.els.pileLabel.textContent = t('pile.draw');
    S.els.discardLabel.textContent = st.offered && st.offered.by ? t('pile.discardOf', { name: nameOf(st.offered.by) }) : t('pile.discard');
  }

  function coachInfo() {
    const st = S.st;
    const m = me();
    if (S.flash && Date.now() < S.flash.until) return { text: S.flash.text, mine: isMyTurn() };
    if (st.phase !== 'playing') return { text: '', mine: false };
    if (m && m.eliminated) return { text: t('coach.spectate'), mine: false };
    if (isMyTurn()) {
      if (st.turnPhase === 'draw') return { text: st.offered ? t('coach.drawOrTake') : t('coach.drawOnly'), mine: true };
      return { text: t('coach.discard'), mine: true };
    }
    return { text: t('coach.waiting', { name: nameOf(st.turn) }), mine: false, spin: true };
  }

  function renderCoach() {
    if (!S.st) return;
    const c = coachInfo();
    const el = $('#coach');
    el.classList.toggle('mine', !!c.mine);
    el.hidden = !c.text;
    const kids = [];
    if (c.spin) kids.push(h('span', { class: 'spin' }));
    kids.push(h('span', null, c.text));
    if (c.mine && S.st.deadline) kids.push(h('span', { class: 'timer-inline', dataset: { dl: S.st.deadline } }));
    el.replaceChildren(...kids);
    tickTimers();
  }

  function handCovered() {
    const groups = S.rack.getGroups();
    let covered = 0, franche = false;
    for (const g of groups) {
      const a = Rules.analyzeMeld(g);
      if (a.valid) { covered += g.length; if (a.franche) franche = true; }
    }
    return { covered, franche };
  }

  function renderActions() {
    const st = S.st;
    const m = me();
    const playing = st.phase === 'playing' && m && !m.eliminated;
    const mine = isMyTurn();
    $('.actions').hidden = !playing;
    if (!playing) return;
    $('#btn-auto').hidden = !S.settings.aid;
    $('#hand-status').hidden = !S.settings.aid;
    const discardMode = mine && st.turnPhase === 'discard';
    const sel = S.rack.selected;
    const bd = $('#btn-discard');
    bd.hidden = !(discardMode && sel != null);
    bd.className = 'btn primary';
    const bc = $('#btn-close');
    bc.hidden = !discardMode;
    const { covered, franche } = handCovered();
    bc.classList.toggle('ready', S.settings.aid && covered >= 13 && franche);
    updateHandStatus();
  }

  function updateHandStatus() {
    if (!S.st || !S.settings.aid) return;
    const { covered, franche } = handCovered();
    const total = S.rack.ids().length;
    const target = 13;
    $('#hand-status').replaceChildren(
      h('span', { class: 'st' + (franche ? ' on' : ''), title: t('status.franche') }, icon('star', 'ic fill')),
      h('span', { class: covered >= target && franche ? 'done' : '' }, `${Math.min(covered, target)}/${target}`));
    $('#hand-status').title = t('status.title');
    void total;
  }

  function tickTimers() {
    const nowMs = now();
    document.querySelectorAll('[data-dl]').forEach((el) => {
      const left = Math.max(0, Math.ceil((Number(el.dataset.dl) - nowMs) / 1000));
      el.textContent = el.classList.contains('timer-inline') ? `⏱ ${left}s` : left + 's';
      el.classList.toggle('low', left <= 8);
    });
  }

  /* ----------------------------- interactions ---------------------------- */
  function canDiscardNow() { return isMyTurn() && S.st.turnPhase === 'discard' && !S.busy; }

  function hintNotAllowed(el) {
    const st = S.st;
    if (!st || st.phase !== 'playing') return;
    if (!isMyTurn()) return flash(t('hint.notYourTurn', { name: nameOf(st.turn) }), el);
    if (st.turnPhase === 'discard') return flash(t('hint.alreadyDrew'), el);
    return flash(t('hint.drawFirst'), el);
  }

  function onCardTap(id) {
    if (!S.st || S.st.phase !== 'playing') return;
    if (!isMyTurn()) return;
    if (S.st.turnPhase === 'draw') return flash(t('hint.drawFirst'), S.els.pile);
    S.rack.setSelected(S.rack.selected === id ? null : id);
    renderActions();
  }

  function doDiscard(id, dragEl, transform) {
    if (!canDiscardNow()) return false;
    flushLayout();
    const base = S.rack.cardSize().w;
    const el = S.rack.cardEl(id);
    const pile = S.els.discard.getBoundingClientRect();
    let fly = dragEl;
    let tf = transform;
    if (!fly && el) {
      const r = el.getBoundingClientRect();
      fly = cardEl(id);
      fly.classList.add('dragging');
      fly.style.setProperty('--cw', r.width + 'px');
      document.body.appendChild(fly);
      tf = `translate(${r.left}px, ${r.top}px)`;
      fly.style.transform = tf;
    }
    S.rack.removeLocal(id);
    S.busy = true;
    Snd.card();
    if (fly) {
      const a = fly.animate(
        [{ transform: tf }, { transform: `translate(${pile.left}px, ${pile.top}px) scale(${pile.width / base}) rotate(0deg)` }],
        { duration: 240, easing: 'cubic-bezier(.3,.7,.3,1)', fill: 'forwards' });
      const fin = () => fly.remove();
      a.onfinish = fin;
      a.oncancel = fin;
    }
    Net.send({ t: 'discard', card: id });
    return true;
  }

  function doDraw(from, target) {
    const st = S.st;
    if (!isMyTurn() || st.turnPhase !== 'draw' || S.busy) return false;
    if (from === 'discard' && !st.offered) return false;
    S.pending = target ? { target } : null;
    S.busy = true;
    Net.send({ t: 'draw', from });
    return true;
  }

  /** Appui / glissement sur la pioche ou la défausse. */
  function onPilePointer(e, from, el) {
    if (e.button > 0) return;
    Snd.unlock();
    const st = S.st;
    if (!st || st.phase !== 'playing') return;
    const allowed = isMyTurn() && st.turnPhase === 'draw' && (from === 'pile' || !!st.offered);
    const x0 = e.clientX, y0 = e.clientY, pid = e.pointerId;
    let ghost = null, target = null;
    const size = S.rack.cardSize();
    const rect = el.getBoundingClientRect();
    const move = (ev) => {
      if (ev.pointerId !== pid) return;
      if (!ghost) {
        if (Math.hypot(ev.clientX - x0, ev.clientY - y0) < 8 || !allowed) return;
        ghost = from === 'pile' ? cardBack() : cardEl(st.offered.card);
        ghost.classList.add('dragging');
        ghost.style.setProperty('--cw', size.w + 'px');
        document.body.appendChild(ghost);
        S.rack.root.classList.add('dragging-now');
      }
      ev.preventDefault();
      const lift = ev.pointerType === 'touch' ? -size.h * 0.62 : 0;
      const x = ev.clientX - size.w / 2, y = ev.clientY - size.h / 2 + lift;
      ghost._tf = `translate(${x}px, ${y}px) scale(1.08)`;
      ghost.style.transform = ghost._tf;
      ghost._cx = x + size.w / 2; ghost._cy = y + size.h / 2;
      target = S.rack.hit(ghost._cx, ghost._cy);
      S.rack.showBar(target);
    };
    const end = (ev) => {
      if (ev.pointerId !== pid) return;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
      S.rack.hideBar();
      S.rack.root.classList.remove('dragging-now');
      if (!ghost) {
        if (ev.type !== 'pointercancel') pileTap(from, el);
        return;
      }
      const cancelled = ev.type === 'pointercancel';
      if (!cancelled && target && doDraw(from, target)) {
        S.dropGhost = ghost; // sera retiré à l'arrivée de la carte
        setTimeout(() => { ghost.remove(); }, 450);
        ghost.animate([{ transform: ghost._tf, opacity: 1 }, { transform: ghost._tf, opacity: 0 }], { duration: 400, fill: 'forwards' });
        return;
      }
      const back = ghost.animate([{ transform: ghost._tf }, { transform: `translate(${rect.left}px, ${rect.top}px) scale(${rect.width / size.w})` }], { duration: 220, easing: 'ease-out', fill: 'forwards' });
      back.onfinish = () => ghost.remove();
      if (!cancelled && Math.hypot(ev.clientX - x0, ev.clientY - y0) < 36) pileTap(from, el);
    };
    window.addEventListener('pointermove', move, { passive: false });
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
  }

  function pileTap(from, el) {
    const st = S.st;
    if (!st || st.phase !== 'playing') return;
    // Défausse touchée avec une carte sélectionnée : on défausse cette carte
    if (from === 'discard' && canDiscardNow()) {
      if (S.rack.selected != null) { doDiscard(S.rack.selected); return; }
      return flash(t('hint.pickCard'), el);
    }
    if (!isMyTurn() || st.turnPhase !== 'draw') return hintNotAllowed(el);
    if (from === 'discard' && !st.offered) return flash(t('hint.noDiscard'), el);
    doDraw(from, null);
  }

  function setupTable() {
    S.rack = new Rack($('#rack'), {
      onChange: () => { scheduleLayout(); renderActions(); },
      onTap: onCardTap,
      zoneAt(cx, cy) {
        if (!S.els.discard || !S.st || S.st.phase !== 'playing') return null;
        const r = S.els.discard.getBoundingClientRect();
        const pad = 26;
        return cx > r.left - pad && cx < r.right + pad && cy > r.top - pad && cy < r.bottom + pad ? 'discard' : null;
      },
      onZone(zone) {
        const el = S.els.discard;
        if (!el) return;
        el.classList.toggle('drop-ok', zone === 'discard' && canDiscardNow());
        el.classList.toggle('drop-bad', zone === 'discard' && !canDiscardNow());
      },
      onDropZone(zone, id, dragEl, transform) {
        if (zone !== 'discard') return false;
        if (!canDiscardNow()) { hintNotAllowed(S.els.discard); return false; }
        return doDiscard(id, dragEl, transform);
      },
      onDragStart() { S.rack.setSelected(null); },
      onDragEnd() { renderActions(); },
    });
    S.rack.setAid((ids) => (S.settings.aid ? Rules.analyzeMeld(ids) : null));

    $('#btn-sort').addEventListener('click', () => {
      const ids = S.rack.ids();
      if (!ids.length) return;
      S.sortMode = S.sortMode === 'suit' ? 'rank' : 'suit';
      S.rack.setGroups(S.sortMode === 'suit' ? Rules.layoutBySuit(ids) : Rules.layoutByRank(ids));
      scheduleLayout(); renderActions();
      toast(t(S.sortMode === 'suit' ? 'sorted.suit' : 'sorted.rank'));
    });
    $('#btn-auto').addEventListener('click', () => {
      const ids = S.rack.ids();
      if (!ids.length) return;
      S.rack.setGroups(Rules.layoutAuto(ids));
      scheduleLayout(); renderActions();
      toast(t('sorted.auto'));
    });
    $('#btn-discard').addEventListener('click', () => { if (S.rack.selected != null) doDiscard(S.rack.selected); });
    $('#btn-close').addEventListener('click', () => { Snd.unlock(); openCloseDialog(); });
    $('#btn-menu').addEventListener('click', openMenu);
    $('#btn-scores').addEventListener('click', openScores);
  }

  /* ---------------------------- synchronisation main ---------------------------- */
  function scheduleLayout() {
    S.layoutDirty = true;
    clearTimeout(S.layoutTimer);
    S.layoutTimer = setTimeout(flushLayout, 350);
    if (S.rack) { S.rack.refreshAid(); renderActionsSoon(); }
  }
  let actionsRaf = 0;
  function renderActionsSoon() {
    cancelAnimationFrame(actionsRaf);
    actionsRaf = requestAnimationFrame(() => { if (S.st && S.st.phase === 'playing') renderActions(); });
  }
  function flushLayout() {
    clearTimeout(S.layoutTimer);
    if (!S.layoutDirty || !S.st || S.st.phase !== 'playing') return;
    S.layoutDirty = false;
    Net.send({ t: 'layout', groups: S.rack.getGroups() });
  }

  /* ===================================================================== */
  /*  Fermer la manche                                                      */
  /* ===================================================================== */
  const lookKey = (id) => { const c = Rules.card(id); return c.joker ? 'J' : c.suit * 100 + c.rank; };

  function miniGroups(groups, { leftover = [], voided = false } = {}) {
    const wrap = h('div', { class: 'cards' });
    for (const g of groups) {
      const a = Rules.analyzeMeld(g);
      const ordered = a.kind === 'run' ? Rules.sortRun(g) : g.slice().sort((x, y) => Rules.card(x).suit - Rules.card(y).suit);
      wrap.append(h('div', { class: 'mg' + (a.franche && !voided ? ' franche' : '') + (voided ? ' void' : '') }, ordered.map((id) => cardEl(id))));
    }
    if (leftover.length) wrap.append(h('div', { class: 'left' }, leftover.map((id) => cardEl(id))));
    return wrap;
  }

  function openCloseDialog() {
    if (!canDiscardNow()) return;
    flushLayout();
    const hand = S.rack.ids();
    if (hand.length !== 14) return;
    const cands = Rules.closeCandidates(hand);
    const groups = S.rack.getGroups();
    const single = groups.filter((g) => g.length === 1).map((g) => g[0]);
    let chosen;
    const area = h('div', { class: 'res' });
    const pickRow = h('div', { class: 'mini-row pick' });
    const cta = h('button', { class: 'btn good big', type: 'button' });
    const body = [];
    const finish = () => { closeModal('close'); S.busy = true; Net.send({ t: 'close', discard: chosen }); };

    if (cands.length) {
      const uniq = [];
      const seen = new Set();
      for (const c of cands) { const k = lookKey(c.discard); if (!seen.has(k)) { seen.add(k); uniq.push(c); } }
      const pref = uniq.find((c) => single.includes(c.discard)) || uniq.find((c) => c.discard === S.lastDrawn) || uniq[0];
      chosen = pref.discard;
      const paint = () => {
        const cand = cands.find((c) => c.discard === chosen);
        area.replaceChildren(miniGroups(cand.melds), h('div', { class: 'mini-row' }, h('span', { class: 'note' }, t('close.discarding')), h('div', { class: 'cards' }, cardEl(chosen))));
        pickRow.querySelectorAll('.card').forEach((c) => c.classList.toggle('sel', Number(c.dataset.id) === chosen));
      };
      body.push(h('p', { class: 'center-text' }, t('close.valid')));
      body.push(area);
      if (uniq.length > 1) {
        body.push(h('div', { class: 'note center-text' }, t('close.choose')));
        pickRow.append(h('div', { class: 'cards' }, uniq.map((c) => { const el = cardEl(c.discard); el.addEventListener('click', () => { chosen = c.discard; paint(); }); return el; })));
        body.push(pickRow);
      }
      paint();
      cta.textContent = t('close.confirm');
      cta.onclick = finish;
      openModal('close', {
        title: t('close.title'), body,
        footer: [h('button', { class: 'btn', type: 'button', onclick: () => closeModal('close') }, t('cancel')), cta],
      });
    } else {
      chosen = single[single.length - 1] != null ? single[single.length - 1] : (S.lastDrawn != null && hand.includes(S.lastDrawn) ? S.lastDrawn : hand[hand.length - 1]);
      const paint = () => pickRow.querySelectorAll('.card').forEach((c) => c.classList.toggle('sel', Number(c.dataset.id) === chosen));
      body.push(h('p', { class: 'error' }, t('close.invalid')));
      body.push(h('div', { class: 'note center-text' }, t('close.choose')));
      pickRow.append(h('div', { class: 'cards', style: { flexWrap: 'wrap', justifyContent: 'center', '--cw': '34px' } },
        hand.map((id) => { const el = cardEl(id); el.addEventListener('click', () => { chosen = id; paint(); }); return el; })));
      body.push(pickRow);
      paint();
      cta.className = 'btn danger big';
      cta.textContent = t('close.force');
      cta.onclick = finish;
      openModal('close', {
        title: t('close.title'), body,
        footer: [h('button', { class: 'btn primary big', type: 'button', onclick: () => closeModal('close') }, t('cancel')), cta],
      });
    }
  }

  function showBadClose(e) {
    const mineBad = e.by === S.st.you;
    const name = nameOf(e.by);
    const body = [
      h('p', { class: 'center-text' }, mineBad ? t('bad.mine') : t('bad.other', { name })),
      h('div', { class: 'res' }, miniGroups(e.groups, { voided: false }), h('div', { class: 'mini-row' }, h('span', { class: 'note' }, t('close.discarding')), h('div', { class: 'cards' }, cardEl(e.discard)))),
      h('p', { class: 'center-text' }, h('b', null, `+${e.penalty}`), ' → ', h('b', null, `${e.total}/24`)),
      e.eliminated ? h('p', { class: 'error' }, t('bad.elim', { name })) : null,
    ];
    const dlg = openModal('bad', { title: t('bad.title'), body, footer: [h('button', { class: 'btn primary', type: 'button', onclick: () => closeModal('bad') }, t('ok'))] });
    void dlg;
    clearTimeout(showBadClose._t);
    showBadClose._t = setTimeout(() => closeModal('bad'), 9000);
  }

  /* ===================================================================== */
  /*  Fin de manche / de partie                                             */
  /* ===================================================================== */
  function confetti() {
    const box = h('div', { class: 'confetti' });
    const colors = ['#f3c14f', '#3ddc84', '#4aa3ff', '#ff6b5e', '#c78bff', '#fff'];
    for (let i = 0; i < 70; i++) {
      box.append(h('i', { style: { left: Math.random() * 100 + '%', background: colors[i % colors.length], animationDuration: 2200 + Math.random() * 2200 + 'ms', animationDelay: Math.random() * 700 + 'ms', transform: `rotate(${Math.random() * 360}deg)` } }));
    }
    document.body.appendChild(box);
    setTimeout(() => box.remove(), 5200);
  }

  function resRow(pr) {
    const st = S.st;
    const p = pById(pr.id);
    const seat = seatOf(pr.id);
    const isCloser = pr.id === st.result.closer;
    const row = h('div', { class: 'res' + (isCloser ? ' closer' : '') + (pr.id === st.you ? ' me' : '') });
    const penText = pr.penalty === 0 ? '0' : `+${pr.penalty}`;
    row.append(h('div', { class: 'rh' },
      avatar(p, seat),
      h('div', { class: 'rn' }, p ? p.name : '?', isCloser ? h('span', { class: 'tag' }, ' ', icon('flag')) : null),
      h('div', { class: 'pen ' + (pr.penalty === 0 ? 'zero' : pr.penalty >= 13 ? 'bad' : '') }, penText)));
    row.append(miniGroups(pr.groups, { leftover: pr.leftover, voided: !pr.admitted }));
    if (!pr.admitted) row.append(h('div', { class: 'why' }, t('res.noFranche')));
    if (isCloser) row.append(h('div', { class: 'mini-row' }, h('span', { class: 'note' }, t('close.discarding')), h('div', { class: 'cards' }, cardEl(st.result.discard))));
    const bits = [];
    if (pr.refused) bits.push(t('res.refused', { n: pr.refused }));
    bits.push(`${pr.total}/24`);
    row.append(h('div', { class: 'tot' + (pr.eliminated ? ' elim' : '') }, pr.eliminated ? t('res.eliminated') + ' · ' : '', bits.join(' · ')));
    return row;
  }

  function renderResultModal() {
    const st = S.st;
    if (!st || (st.phase !== 'roundEnd' && st.phase !== 'gameOver')) { closeModal('result', true); return; }
    const over = st.phase === 'gameOver';
    const m = me();
    const isHost = st.host === st.you;
    const body = [];
    const res = st.result;
    if (over && st.winner) {
      const w = pById(st.winner);
      body.push(h('div', { class: 'winner-banner' }, h('div', { class: 'trophy' }, '🏆'), h('h3', null, st.winner === st.you ? t('res.youWin') : t('res.winner', { name: w ? w.name : '?' }))));
    }
    if (res) {
      body.push(h('p', { class: 'note center-text' }, t('res.closedBy', { name: nameOf(res.closer) })));
      const order = [...res.players].sort((a, b) => (a.id === res.closer ? -1 : b.id === res.closer ? 1 : seatOf(a.id) - seatOf(b.id)));
      for (const pr of order) body.push(resRow(pr));
    } else if (over) {
      for (const p of st.players) body.push(h('div', { class: 'score-row' }, avatar(p, seatOf(p.id)), h('div', { class: 'nm' }, p.name), h('div', { class: 'pts' }, p.score)));
    }
    const footer = [];
    if (over) {
      if (isHost) footer.push(h('button', { class: 'btn primary big', type: 'button', onclick: () => Net.send({ t: 'rematch' }) }, t('res.again')));
      else footer.push(h('div', { class: 'note center-text', style: { flex: '1 1 100%' } }, t('res.waitHostAgain')));
      footer.push(h('button', { class: 'btn', type: 'button', onclick: () => confirmDialog(t('leave.confirm'), t('leave'), leaveGame) }, t('leave')));
    } else {
      const waiting = st.players.filter((p) => !p.eliminated && p.connected);
      const nReady = waiting.filter((p) => p.ready).length;
      if (m && !m.eliminated) {
        footer.push(m.ready
          ? h('button', { class: 'btn big', type: 'button', disabled: true }, t('res.waiting', { a: nReady, b: waiting.length }))
          : h('button', { class: 'btn primary big', type: 'button', onclick: () => { Snd.unlock(); Net.send({ t: 'ready' }); } }, t('res.next')));
      } else footer.push(h('div', { class: 'note center-text', style: { flex: '1 1 100%' } }, t('coach.spectate')));
      if (isHost && !(m && m.ready && nReady === waiting.length)) footer.push(h('button', { class: 'btn', type: 'button', onclick: () => Net.send({ t: 'next' }) }, t('res.startNow')));
    }
    const title = over ? t('res.gameOver') : t('res.roundOver', { n: st.round });
    const key = `${st.phase}:${st.round}`;
    if (hasModal('result')) {
      if (S.resultKey !== key) { closeModal('result', true); } else { updateModal('result', { title, body, footer }); return; }
    }
    S.resultKey = key;
    openModal('result', { title, body, footer, wide: true, dismissible: false });
    if (over && st.winner) { Snd.win(); confetti(); }
    else if (res) { if (res.closer === st.you) { Snd.win(); } else Snd.bad(); }
  }

  /* ===================================================================== */
  /*  Scores, menu, règles, réglages                                        */
  /* ===================================================================== */
  function openScores() {
    const st = S.st;
    if (!st) return;
    const rows = st.players.map((p, i) =>
      h('div', { class: 'score-row' + (p.eliminated ? ' out' : '') },
        avatar(p, i),
        h('div', { class: 'nm' }, p.name, p.id === st.you ? ' · ' + t('you') : '', p.eliminated ? h('span', { class: 'badge-elim' }, ' · ' + t('out')) : null),
        h('div', { class: 'pts' }, `${p.score}/24`),
        h('div', { class: 'bar' }, h('i', { style: { width: Math.min(100, (p.score / 24) * 100) + '%' } }))));
    const body = [...rows, h('div', { class: 'note center-text' }, t('scores.note'))];
    if (st.history.length) {
      const head = h('tr', null, h('th', null, ''), st.history.map((r, i) => h('th', null, '#' + (i + 1))), h('th', null, 'Σ'));
      const trs = st.players.map((p) => h('tr', null,
        h('td', null, p.name),
        st.history.map((r) => {
          const v = r.pens[p.id];
          if (r.closer === p.id) return h('td', { class: 'win' }, '0');
          return h('td', { class: v ? 'pen' : '' }, v == null ? '–' : '+' + v);
        }),
        h('td', null, h('b', null, p.score))));
      body.push(h('div', { style: { overflowX: 'auto' } }, h('table', { class: 'hist' }, h('thead', null, head), h('tbody', null, trs))));
    }
    openModal('scores', { title: t('scores'), body, wide: true });
  }

  function openRules() {
    const items = [];
    for (let i = 1; i <= 10; i++) items.push(h('li', null, t('rules.' + i)));
    openModal('rules', {
      title: t('rules.title'),
      body: [h('ol', { class: 'rules-list' }, items), h('p', { class: 'note' }, t('rules.note'))],
      footer: [h('button', { class: 'btn primary', type: 'button', onclick: () => closeModal('rules') }, t('ok'))],
    });
  }

  function openSettings() {
    const sw = (key, label, onchange) => {
      const b = h('button', { class: 'switch', type: 'button', role: 'switch', 'aria-checked': String(!!S.settings[key]), 'aria-label': label });
      b.addEventListener('click', () => {
        S.settings[key] = !S.settings[key];
        store.set('settings', S.settings);
        b.setAttribute('aria-checked', String(!!S.settings[key]));
        if (key === 'sound') Snd.unlock();
        onchange && onchange();
      });
      return h('div', { class: 'setting-row' }, h('span', null, label), b);
    };
    const seg = h('div', { class: 'seg', role: 'group', dir: 'ltr' });
    const paintSeg = () => seg.replaceChildren(...I18n.LANGS.map((l) => h('button', { type: 'button', 'aria-pressed': String(I18n.lang === l.code), lang: l.code, onclick: () => { setLanguage(l.code); openSettings(); } }, l.label)));
    paintSeg();
    openModal('settings', {
      title: t('settings'),
      body: [
        h('div', { class: 'setting-row' }, h('span', null, icon('globe'), ' ', t('language')), seg),
        sw('sound', t('set.sound'), null),
        sw('aid', t('set.aid'), () => { if (S.rack) { S.rack.refreshAid(); } if (S.st && S.st.phase !== 'lobby') renderTable(); }),
        sw('fourColor', t('set.fourColor'), () => document.body.classList.toggle('four-color', !!S.settings.fourColor)),
      ],
      footer: [h('button', { class: 'btn primary', type: 'button', onclick: () => closeModal('settings') }, t('ok'))],
    });
  }

  function openMenu() {
    const item = (ic, label, fn, cls = '') => h('button', { class: 'btn ' + cls, type: 'button', onclick: () => { closeModal('menu'); fn(); } }, icon(ic), label);
    openModal('menu', {
      title: t('menu'),
      body: [h('div', { class: 'menu-list' },
        item('trophy', t('scores'), openScores),
        item('book', t('rules.title'), openRules),
        item('globe', t('settings'), openSettings),
        item('exit', t('leave'), () => confirmDialog(t('leave.confirm.game'), t('leave'), leaveGame), 'danger'))],
    });
  }

  /* ===================================================================== */
  /*  Démarrage                                                             */
  /* ===================================================================== */
  function init() {
    const saved = store.get('lang', null);
    I18n.setLang(saved || 'fr');
    const m = /^\/join\/(\d{3,8})\/?$/.exec(location.pathname);
    if (m) {
      S.invite = m[1].slice(0, 4);
      if (S.session && S.session.room !== S.invite) { S.session = null; store.del('session'); }
    }
    setupHome();
    setupLobby();
    setupTable();
    applyStaticTexts();
    if (S.session) S.resuming = true;
    renderAll();
    Net.connect();
    setInterval(() => { tickTimers(); }, 1000);
    document.addEventListener('pointerdown', () => Snd.unlock(), { once: false, passive: true });
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) {
        document.title = '13-24';
        if (!Net.ws || Net.ws.readyState > 1) Net.connect();
        else if (S.st) Net.send({ t: 'sync' });
        requestWake();
      }
    });
    window.addEventListener('online', () => Net.connect());
    requestWake();
    if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
      navigator.serviceWorker.register('/sw.js').catch(() => { /* */ });
    }
    window.__app = { S, Net, t }; // aide au débogage / tests
  }

  let wake = null;
  async function requestWake() {
    try { if ('wakeLock' in navigator && !wake) { wake = await navigator.wakeLock.request('screen'); wake.addEventListener('release', () => { wake = null; }); } } catch (_) { /* */ }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
