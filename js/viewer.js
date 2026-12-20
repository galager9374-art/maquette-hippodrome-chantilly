/* Visualiseur d'image pré-rendue (pyramide de tuiles WebP) : glisser, pincer, double-tap, molette, boutons.
   Molette sur la vue : zoom avant / arrière. Une fois dézoomé au maximum, la molette vers le bas
   laisse la page défiler ; quand la page est déjà descendue, la molette fait toujours défiler la page. */
window.RenderViewer = (() => {
  'use strict';
  const clamp = (v, a, b) => Math.min(Math.max(v, a), b);
  const easeInOut = t => (t < .5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

  function create(el, { base, onChange, reducedMotion, homeZoom = () => 1, padBottom = () => 0 }) {
    const canvas = document.createElement('canvas');
    canvas.className = 'v-canvas';
    el.append(canvas);
    const ctx = canvas.getContext('2d', { alpha: false });
    let meta = null, W = 1, H = 1;
    let cw = 1, ch = 1, dpr = 1;
    // vue : centre (cx, cy) en pixels de l'image pleine résolution, échelle s = px écran (CSS) par px image
    let cx = 0, cy = 0, s = 1, active = true, dirty = true, anim = null;
    const tiles = new Map();
    let loading = 0;
    const queue = [];

    const minScale = () => Math.max(cw / W, ch / H);
    const maxScale = () => Math.max(minScale() * 6, 1.6 / dpr);
    // vue d'accueil un peu plus serrée que l'image entière : on peut se promener librement dès l'arrivée
    const homeScale = () => minScale() * homeZoom();

    function constrain() {
      s = clamp(s, minScale(), maxScale());
      const hw = cw / 2 / s, hh = ch / 2 / s;
      cx = clamp(cx, hw, W - hw);
      // marge basse (téléphone) : le bas de l'image peut remonter au-dessus des boutons fixes
      cy = clamp(cy, hh, H - hh + padBottom() / s);
    }

    function resize() {
      const r = el.getBoundingClientRect();
      cw = Math.max(1, r.width); ch = Math.max(1, r.height);
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(cw * dpr); canvas.height = Math.round(ch * dpr);
      if (meta) constrain();
      dirty = true;
    }

    function tile(l, c, r) {
      const key = `${l}/${c}_${r}`;
      let t = tiles.get(key);
      if (!t) {
        t = { img: null, ok: false, used: 0, l, c, r, key };
        tiles.set(key, t);
        queue.push(t);
      }
      t.used = performance.now();
      return t;
    }
    function pump() {
      // les tuiles demandées en dernier (vue actuelle) passent en premier
      queue.sort((a, b) => b.used - a.used || b.l - a.l);
      while (loading < 6 && queue.length) {
        const t = queue.shift();
        if (performance.now() - t.used > 1500 && t.l < meta.levels.length - 1) { tiles.delete(t.key); continue; }
        loading++;
        const img = new Image();
        img.decoding = 'async';
        img.src = `${base}/${t.l}/${t.c}_${t.r}.webp`;
        const done = ok => { loading--; t.ok = ok; t.img = ok ? img : null; dirty = true; pump(); };
        (img.decode ? img.decode() : new Promise((res, rej) => { img.onload = res; img.onerror = rej; }))
          .then(() => done(true), () => done(false));
      }
      if (tiles.size > 420) {   // éviction des plus anciennes, jamais le niveau le plus grossier
        [...tiles.values()].filter(t => t.ok && t.l < meta.levels.length - 1)
          .sort((a, b) => a.used - b.used).slice(0, 120).forEach(t => tiles.delete(t.key));
      }
    }

    function drawLevel(l, need) {
      const L = meta.levels[l], f = W / L.w, T = meta.tile;
      const x0 = cx - cw / 2 / s, y0 = cy - ch / 2 / s, x1 = cx + cw / 2 / s, y1 = cy + ch / 2 / s;
      const c0 = Math.max(0, Math.floor(x0 / f / T)), c1 = Math.min(L.cols - 1, Math.floor(x1 / f / T));
      const r0 = Math.max(0, Math.floor(y0 / f / T)), r1 = Math.min(L.rows - 1, Math.floor(y1 / f / T));
      let complete = true;
      for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) {
        const t = need ? tile(l, c, r) : tiles.get(`${l}/${c}_${r}`);
        if (!t || !t.ok) { complete = false; continue; }
        if (!need) t.used = performance.now();
        const ix = c * T * f, iy = r * T * f;
        const dx = (ix - x0) * s * dpr, dy = (iy - y0) * s * dpr;
        // +0.5 px de recouvrement : pas de joint visible entre les tuiles
        ctx.drawImage(t.img, Math.floor(dx), Math.floor(dy),
          Math.ceil(t.img.naturalWidth * f * s * dpr + .5), Math.ceil(t.img.naturalHeight * f * s * dpr + .5));
      }
      return complete;
    }

    function draw() {
      if (!meta) return;
      ctx.fillStyle = '#0d1411';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      const n = meta.levels.length;
      // niveau idéal : ~1 pixel d'image par pixel physique
      const want = clamp(Math.floor(Math.log2(1 / (s * dpr) * .9)), 0, n - 1);   // toujours réduit, jamais agrandi : net
      // du plus grossier au plus fin : un niveau manquant laisse voir le précédent (jamais de trou)
      for (let l = n - 1; l > want; l--) drawLevel(l, l === n - 1 || l === want + 1);
      drawLevel(want, true);
      pump();
    }

    function frame(now) {
      if (anim) {
        const t = clamp((now - anim.t0) / anim.ms, 0, 1), e = anim.ease(t);
        // zoom interpolé en échelle logarithmique : mouvement régulier
        s = Math.exp(Math.log(anim.s0) + (Math.log(anim.s1) - Math.log(anim.s0)) * e);
        cx = anim.x0 + (anim.x1 - anim.x0) * e;
        cy = anim.y0 + (anim.y1 - anim.y0) * e;
        constrain();
        dirty = true;
        if (t >= 1) { const cb = anim.done; anim = null; cb && cb(); }
      } else if (inertia && !drag) {
        cx -= inertia.vx / s; cy -= inertia.vy / s;
        inertia.vx *= .92; inertia.vy *= .92;
        if (Math.hypot(inertia.vx, inertia.vy) < .05) inertia = null;
        constrain(); dirty = true;
      }
      if (dirty && active) { dirty = false; draw(); onChange && onChange(api); }
      requestAnimationFrame(frame);
    }

    function animateTo(x, y, sc, ms = 900, done) {
      const s1 = clamp(sc, minScale(), maxScale());
      // centre final ramené dans les limites pour l'échelle d'arrivée
      const hw = cw / 2 / s1, hh = ch / 2 / s1;
      const x1 = clamp(x, hw, W - hw), y1 = clamp(y, hh, H - hh + padBottom() / s1);
      inertia = null;
      if (reducedMotion() || ms <= 0) { s = s1; cx = x1; cy = y1; constrain(); dirty = true; done && done(); return; }
      anim = { t0: performance.now(), ms, s0: s, s1, x0: cx, y0: cy, x1, y1, ease: easeInOut, done };
    }
    function zoomAt(px, py, k, ms = 0) {
      // zoom autour d'un point écran (px, py) : ce point reste sous le doigt
      const s1 = clamp(s * k, minScale(), maxScale());
      const ix = cx + (px - cw / 2) / s, iy = cy + (py - ch / 2) / s;
      const nx = ix - (px - cw / 2) / s1, ny = iy - (py - ch / 2) / s1;
      if (ms) animateTo(nx, ny, s1, ms); else { s = s1; cx = nx; cy = ny; constrain(); dirty = true; }
    }

    /* ---------- Gestes ---------- */
    const pts = new Map();
    let drag = null, inertia = null, lastTap = 0;
    canvas.addEventListener('pointerdown', e => {
      if (!active) return;
      canvas.setPointerCapture(e.pointerId);
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      anim = null; inertia = null;
      drag = { moved: 0, t: performance.now(), vx: 0, vy: 0, d0: null, s0: s };
      if (pts.size === 2) { const [a, b] = [...pts.values()]; drag.d0 = Math.hypot(a.x - b.x, a.y - b.y); drag.s0 = s; }
      el.dispatchEvent(new CustomEvent('v-interact'));
    });
    canvas.addEventListener('pointermove', e => {
      const p = pts.get(e.pointerId);
      if (!p || !drag) return;
      const r = el.getBoundingClientRect();
      if (pts.size === 1) {
        const dx = e.clientX - p.x, dy = e.clientY - p.y, now = performance.now(), dt = Math.max(1, now - drag.t);
        cx -= dx / s; cy -= dy / s; constrain(); dirty = true;
        drag.moved += Math.abs(dx) + Math.abs(dy);
        drag.vx = dx / dt * 16 * .5 + drag.vx * .5; drag.vy = dy / dt * 16 * .5 + drag.vy * .5; drag.t = now;
      } else if (pts.size === 2) {
        const [a, b] = [...pts.values()];
        const ma = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
        p.x = e.clientX; p.y = e.clientY;
        const [a2, b2] = [...pts.values()];
        const mb = { x: (a2.x + b2.x) / 2, y: (a2.y + b2.y) / 2 };
        const d = Math.hypot(a2.x - b2.x, a2.y - b2.y);
        cx -= (mb.x - ma.x) / s; cy -= (mb.y - ma.y) / s;
        if (drag.d0) zoomAt(mb.x - r.left, mb.y - r.top, (drag.s0 * d / drag.d0) / s);
        drag.moved += 99;
        constrain(); dirty = true;
        return;
      }
      p.x = e.clientX; p.y = e.clientY;
    });
    const up = e => {
      if (!pts.has(e.pointerId)) return;
      pts.delete(e.pointerId);
      if (pts.size === 1 && drag) { drag.d0 = null; return; }
      if (pts.size === 0 && drag) {
        if (drag.moved < 6) {           // tap ou double-tap
          const now = performance.now(), r = el.getBoundingClientRect();
          if (now - lastTap < 320) { zoomAt(e.clientX - r.left, e.clientY - r.top, 2.2, 500); lastTap = 0; }
          else { lastTap = now; el.dispatchEvent(new CustomEvent('v-tap')); }
        } else if (performance.now() - drag.t < 80 && !reducedMotion()) inertia = { vx: drag.vx, vy: drag.vy };
        drag = null;
      }
    };
    canvas.addEventListener('pointerup', up);
    canvas.addEventListener('pointercancel', up);
    // Molette : zoom. Dézoomé au maximum (ou page déjà descendue), on laisse défiler la page.
    canvas.addEventListener('wheel', e => {
      if (!active) return;
      if (!e.ctrlKey && (window.scrollY > 2 || (e.deltaY > 0 && s <= minScale() * 1.02))) return;
      e.preventDefault();
      const r = el.getBoundingClientRect();
      anim = null; inertia = null;
      zoomAt(e.clientX - r.left, e.clientY - r.top, Math.exp(-clamp(e.deltaY, -120, 120) * (e.deltaMode ? .05 : .0022)));
      el.dispatchEvent(new CustomEvent('v-interact'));
    }, { passive: false });
    canvas.tabIndex = 0;
    canvas.addEventListener('keydown', e => {
      const k = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
      if (k) { e.preventDefault(); animateTo(cx + k[0] * 160 / s, cy + k[1] * 160 / s, s, 300); }
      if (e.key === '+' || e.key === '=') { e.preventDefault(); api.zoomBy(1.6); }
      if (e.key === '-') { e.preventDefault(); api.zoomBy(1 / 1.6); }
    });

    const ro = new ResizeObserver(resize);
    ro.observe(el);
    resize();
    requestAnimationFrame(frame);

    const api = {
      canvas,
      ready: fetch(`${base}/meta.json`).then(r => r.json()).then(m => {
        meta = m; W = m.w; H = m.h;
        cx = W / 2; cy = H / 2; s = homeScale();
        // le niveau le plus grossier en entier, tout de suite
        const L = m.levels.length - 1;
        for (let r = 0; r < m.levels[L].rows; r++) for (let c = 0; c < m.levels[L].cols; c++) tile(L, c, r);
        pump(); dirty = true;
        return api;
      }),
      // précharge le niveau qui sera affiché à la vue d'accueil (avant l'arrivée)
      preload() {
        return api.ready.then(() => new Promise(res => {
          draw();
          const t0 = performance.now();
          // au plus 3,5 s : sur un réseau lent l'accueil s'affiche et les tuiles arrivent ensuite
          const check = () => ((queue.length || loading) && performance.now() - t0 < 3500 ? setTimeout(check, 60) : res());
          check();
        }));
      },
      setActive(on) { active = on; dirty = true; if (!on) { anim = null; inertia = null; } },
      get scale() { return s; },
      get minScale() { return minScale(); },
      get size() { return { w: cw, h: ch }; },
      // position écran (CSS, relative au conteneur) d'un point de l'image donné en fraction (u, v)
      project(u, v) { return { x: (u * W - cx) * s + cw / 2, y: (v * H - cy) * s + ch / 2 }; },
      home(ms = 900, done) { animateTo(W / 2, H / 2, homeScale(), ms, done); },
      // image entière (cadrage identique à la dernière image de la vidéo d'arrivée)
      full(ms = 0, done) { animateTo(W / 2, H / 2, minScale(), ms, done); },
      atMin() { return Math.abs(s - minScale()) < 1e-6; },
      // centre (u, v) à l'échelle sc (relative à minScale), décalé de (ox, oy) px écran
      focus(u, v, { zoom = 2, offset = [0, 0], ms = 900 } = {}) {
        const sc = Math.max(minScale() * zoom, s);
        animateTo(u * W - offset[0] / sc, v * H - offset[1] / sc, sc, ms);
      },
      zoomBy(k, ms = 400) { zoomAt(cw / 2, ch / 2, k, ms); },
      redraw() { dirty = true; }
    };
    return api;
  }
  return { create };
})();
