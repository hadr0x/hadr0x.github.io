"use strict";
/* Polare di velocità per le prove PPC.

   Metodo (lo stesso della drag polar di Analisi Flare):
   - velocità rispetto all'aria (meno il vento del modello alla quota di ogni punto, se c'è),
     lisciate con Savitzky-Golay di 2° grado su 2,2 s; accelerazione dalla stessa finestra;
   - accelerazione aerodinamica = dv/dt − g: la parte opposta alla velocità è la resistenza,
     quella perpendicolare la portanza; kl = portanza / V², kd = resistenza / V² (1/m per unità di massa),
     riportati alla densità dell'aria a metà finestra;
   - velocità sostenute: dove andresti in volo librato stabile con la configurazione (kl, kd) di
     quell'istante, V = √(g / √(kl² + kd²)), vH = V·kl/k, vD = V·kd/k;
   - polare stimata: kd = kd0 + K·kl² ai minimi quadrati sui punti dal punto dei 9 s (o dai 3200 m)
     al Bottom, senza virate (inclinazione sotto 15°). Gli ottimi sono cercati solo nel campo di kl
     volato (con un margine del 15%): fuori sarebbe un'estrapolazione. */

(function () {
  const G = 9.80665;
  const KMH = 3.6;
  const SG_SECONDS = 2.2;
  const MAX_BANK = 15;
  const rho = (h) => 1.225 * Math.max(0, 1 - 2.25577e-5 * h) ** 4.2559;
  const LD_RAYS = [1, 2, 3, 4];

  // Savitzky-Golay di 2° grado: valore lisciato e derivata (per campione) al centro della finestra
  function savgol(v, m) {
    const n = v.length, s = new Array(n), d = new Array(n);
    for (let i = 0; i < n; i++) {
      const h = Math.min(m, i, n - 1 - i);
      if (h < 1) {
        s[i] = v[i];
        d[i] = i > 0 && i < n - 1 ? (v[i + 1] - v[i - 1]) / 2 : i > 0 ? v[i] - v[i - 1] : n > 1 ? v[1] - v[0] : 0;
        continue;
      }
      const norm = (2 * h - 1) * (2 * h + 1) * (2 * h + 3);
      const sk2 = (h * (h + 1) * (2 * h + 1)) / 3;
      let a = 0, b = 0;
      for (let k = -h; k <= h; k++) {
        a += ((3 * (3 * h * h + 3 * h - 1) - 15 * k * k) / norm) * v[i + k];
        b += (k / sk2) * v[i + k];
      }
      s[i] = a; d[i] = b;
    }
    return { s, d };
  }

  // velocità sostenute da (kl, kd) alla densità di riferimento
  function sustained(kl, kd) {
    const k = Math.hypot(kl, kd);
    const V = Math.sqrt(G / k);
    return { vh: (V * kl) / k * KMH, vd: (V * kd) / k * KMH };
  }

  // punti della polare: dal punto di partenza (9 s o quota di partenza) al Bottom
  function points(c) {
    const { pts, hz, wind } = c;
    const m = Math.max(1, (Math.round(SG_SECONDS * hz) | 1) >> 1);
    const dt = 1 / hz;
    const aN = [], aE = [], aD = [];
    for (const p of pts) {
      const w = wind ? wind(p.h) : { e: 0, n: 0 };
      aN.push(p.vn - w.n); aE.push(p.ve - w.e); aD.push(p.vd);
    }
    const N = savgol(aN, m), E = savgol(aE, m), D = savgol(aD, m);
    const rhoRef = rho(c.hRef);
    const out = [];
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      if (p.tr < c.start.tr || p.tr > c.win.bottom.tr) continue;
      const vn = N.s[i], ve = E.s[i], vd = D.s[i];
      const v = Math.hypot(vn, ve, vd);
      if (v < 20) continue;
      const un = vn / v, ue = ve / v, ud = vd / v;
      const fn = N.d[i] / dt, fe = E.d[i] / dt, fd = D.d[i] / dt - G;   // forza aerodinamica per unità di massa (NED)
      const drag = -(fn * un + fe * ue + fd * ud);
      const ln = fn + drag * un, le = fe + drag * ue, ld = fd + drag * ud;
      const lift = Math.hypot(ln, le, ld);
      if (!(drag > 0 && lift > 0)) continue;
      // inclinazione laterale: componente della portanza fuori dal piano verticale
      let l0n = ud * un, l0e = ud * ue, l0d = -1 + ud * ud;            // "su" tolta la componente lungo la velocità
      const l0 = Math.hypot(l0n, l0e, l0d) || 1;
      l0n /= l0; l0e /= l0; l0d /= l0;
      const sn = ue * l0d - ud * l0e, se = ud * l0n - un * l0d, sd = un * l0e - ue * l0n;   // destra
      const bank = (Math.atan2(ln * sn + le * se + ld * sd, ln * l0n + le * l0e + ld * l0d) * 180) / Math.PI;
      const k = rhoRef / rho(p.h) / (v * v);
      const kl = lift * k, kd = drag * k;
      out.push({ tr: p.tr, z: p.z, kl, kd, bank, turn: Math.abs(bank) > MAX_BANK,
        phase: p.tr < c.win.top.tr ? "dive" : "win", ...sustained(kl, kd) });
    }
    return out;
  }

  // kd = kd0 + K·kl² ai minimi quadrati; i punti molto lontani dalla curva non contano per il campo di kl
  function fitPolar(pts) {
    let use = pts.filter((p) => !p.turn);
    let fit = null;
    {
      if (use.length < 20) return null;
      let sx = 0, sy = 0, sxx = 0, sxy = 0;
      for (const p of use) { const x = p.kl * p.kl; sx += x; sy += p.kd; sxx += x * x; sxy += x * p.kd; }
      const n = use.length;
      const K = (sxy - (sx * sy) / n) / (sxx - (sx * sx) / n);
      const kd0 = (sy - K * sx) / n;
      if (!(K > 0 && kd0 > 0)) return null;
      const res = use.map((p) => p.kd - (kd0 + K * p.kl * p.kl));
      const sd = Math.sqrt(res.reduce((a, r) => a + r * r, 0) / n);
      fit = { kd0, K, sd, n };
      use = use.filter((p, i) => Math.abs(res[i]) < 2.5 * sd);
    }
    const kls = use.map((p) => p.kl).sort((a, b) => a - b);
    const q = (f) => kls[Math.min(kls.length - 1, Math.max(0, Math.round(f * (kls.length - 1))))];
    const lo = q(0.03), hi = q(0.97);
    if ((hi - lo) / hi < 0.15) return { ...fit, narrow: true };
    fit.klLo = lo * 0.85;
    fit.klHi = hi * 1.15;
    fit.curve = [];
    for (let i = 0; i <= 200; i++) {
      const kl = fit.klLo + ((fit.klHi - fit.klLo) * i) / 200;
      const kd = fit.kd0 + fit.K * kl * kl;
      fit.curve.push({ kl, kd, ...sustained(kl, kd) });
    }
    const pick = (score) => {
      let best = 0;
      fit.curve.forEach((p, i) => { if (score(p) > score(fit.curve[best])) best = i; });
      return { ...fit.curve[best], edge: best === 0 ? "lo" : best === fit.curve.length - 1 ? "hi" : null };
    };
    fit.opt = {
      time: pick((p) => -p.vd),
      distance: pick((p) => p.vh / p.vd),
      speed: pick((p) => p.vh),
    };
    return fit;
  }

  // ------------------------------------------------------------------ disegno

  const SVG = "http://www.w3.org/2000/svg";
  function s(tag, attrs = {}, text) {
    const node = document.createElementNS(SVG, tag);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
    if (text != null) node.textContent = text;
    return node;
  }
  function el(tag, attrs = {}, ...children) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === "class") node.className = v;
      else node.setAttribute(k, v);
    }
    for (const c of children) if (c != null) node.append(c);
    return node;
  }
  function ticks(lo, hi, count) {
    const raw = (hi - lo || 1) / Math.max(1, count);
    const mag = 10 ** Math.floor(Math.log10(raw));
    const q = raw / mag;
    const step = (q < 1.5 ? 1 : q < 3 ? 2 : q < 7 ? 5 : 10) * mag;
    const out = [];
    for (let v = Math.ceil(lo / step) * step; v <= hi + step * 1e-6; v += step) out.push(+v.toFixed(10));
    return { step, values: out };
  }
  const niceMax = (v) => { const t = ticks(0, v, 5); return Math.max(v, t.values[t.values.length - 1] + (v > t.values[t.values.length - 1] ? t.step : 0)); };

  const OPT_LABEL = { time: "sink minimo", distance: "efficienza massima", speed: "vH massima" };
  const COL = { dive: "var(--muted)", win: "var(--s1)", curve: "var(--ink)", opt: "var(--c4)" };

  function chart(pts, fit, mode, mean) {
    const wrap = el("div", { class: "chart" });
    const svg = s("svg", { role: "img", tabindex: "0",
      "aria-label": "Polare di velocità: velocità verticale in funzione di quella orizzontale, in km/h" });
    const tip = el("div", { class: "tip", hidden: "" });
    wrap.append(svg, tip);

    const vis = pts.filter((p) => !p.turn);
    let xMax = Math.max(...vis.map((p) => p.vh), mean.vh, 50) * 1.06;
    let yMax = Math.max(...vis.map((p) => p.vd), mean.vd, 50) * 1.06;
    if (fit && fit.curve) for (const p of fit.curve) { xMax = Math.max(xMax, p.vh); yMax = Math.max(yMax, p.vd); }
    xMax = Math.min(niceMax(xMax), 400); yMax = Math.min(niceMax(yMax), 400);

    let lastWidth = 0, state = null;
    function draw() {
      const width = Math.round(svg.getBoundingClientRect().width || wrap.clientWidth);
      if (!width || width === lastWidth) return;
      lastWidth = width;
      svg.replaceChildren();
      const m = { l: 44, r: 16, t: 12, b: 40 };
      const w = width - m.l - m.r;
      // stessa scala sui due assi, così le rette di efficienza hanno l'angolo vero
      const h = Math.max(220, Math.min(460, (w * yMax) / xMax));
      const height = Math.round(h + m.t + m.b);
      svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
      svg.setAttribute("height", height);
      const X = (v) => m.l + (v / xMax) * w;
      const Y = (v) => m.t + (v / yMax) * h;          // la discesa va verso il basso

      const yt = ticks(0, yMax, Math.max(3, Math.round(h / 45)));
      for (const v of yt.values) {
        if (v > yMax) continue;
        svg.append(s("line", { class: v === 0 ? "baseline" : "gridline", x1: m.l, x2: m.l + w, y1: Y(v), y2: Y(v) }));
        svg.append(s("text", { class: "tick", x: m.l - 6, y: Y(v) + 4, "text-anchor": "end" }, v.toFixed(0)));
      }
      const xt = ticks(0, xMax, Math.max(2, Math.round(w / 70)));
      for (const v of xt.values) {
        if (v > xMax) continue;
        svg.append(s("line", { class: v === 0 ? "baseline" : "gridline", x1: X(v), x2: X(v), y1: m.t, y2: m.t + h }));
        svg.append(s("text", { class: "tick", x: X(v), y: m.t + h + 16, "text-anchor": "middle" }, v.toFixed(0)));
      }
      svg.append(s("text", { class: "tick", x: m.l + w, y: m.t + h + 32, "text-anchor": "end" }, "velocità orizzontale (km/h) →"));
      svg.append(s("text", { class: "tick", x: m.l + 4, y: m.t + h - 6 }, "↓ velocità verticale (km/h)"));

      // rette di efficienza costante
      for (const ld of LD_RAYS) {
        let ex = xMax, ey = xMax / ld;
        if (ey > yMax) { ey = yMax; ex = yMax * ld; }
        svg.append(s("line", { class: "ray", x1: X(0), y1: Y(0), x2: X(ex), y2: Y(ey) }));
        svg.append(s("text", { class: "ray-label", x: X(ex) - 3, y: Y(ey) - 4, "text-anchor": "end" }, `L/D ${ld}`));
      }

      const dots = [];
      for (const p of vis) {
        const cx = X(p.vh), cy = Y(p.vd);
        svg.append(s("circle", { cx, cy, r: 2.5, fill: COL[p.phase], "fill-opacity": p.phase === "dive" ? 0.55 : 0.8 }));
        dots.push({ p, cx, cy });
      }

      if (fit && fit.curve) {
        const d = fit.curve.map((p, i) => `${i ? "L" : "M"}${X(p.vh).toFixed(1)},${Y(p.vd).toFixed(1)}`).join("");
        svg.append(s("path", { d, fill: "none", stroke: COL.curve, "stroke-width": 2, "stroke-linejoin": "round" }));

        const o = fit.opt[mode];
        // guida dell'ottimo della prova scelta
        if (mode === "time") svg.append(s("line", { class: "mark-line", x1: m.l, x2: m.l + w, y1: Y(o.vd), y2: Y(o.vd) }));
        if (mode === "speed") svg.append(s("line", { class: "mark-line", x1: X(o.vh), x2: X(o.vh), y1: m.t, y2: m.t + h }));
        if (mode === "distance") {
          let ex = xMax, ey = (xMax * o.vd) / o.vh;
          if (ey > yMax) { ey = yMax; ex = (yMax * o.vh) / o.vd; }
          svg.append(s("line", { class: "mark-line", x1: X(0), y1: Y(0), x2: X(ex), y2: Y(ey) }));
        }
        for (const key of ["time", "distance", "speed"]) {
          const q = fit.opt[key], on = key === mode;
          const cx = X(q.vh), cy = Y(q.vd);
          svg.append(s("circle", { cx, cy, r: on ? 7 : 4.5, fill: on ? COL.opt : "var(--surface)",
            stroke: on ? "var(--surface)" : COL.curve, "stroke-width": 2 }));
          if (on) {
            const right = cx > m.l + w - 120;
            svg.append(s("text", { class: "mark-label", x: right ? cx - 10 : cx + 10, y: cy - 10,
              "text-anchor": right ? "end" : "start", "font-weight": 600 }, OPT_LABEL[key]));
          }
        }
      }

      // media in finestra
      const mx = X(mean.vh), my = Y(mean.vd);
      svg.append(s("rect", { x: mx - 5, y: my - 5, width: 10, height: 10, fill: "var(--surface)", stroke: "var(--ink)", "stroke-width": 2 }));
      svg.append(s("text", { class: "mark-label", x: mx + 9, y: my + 4 }, "media"));

      const ring = s("circle", { r: 5, fill: "none", stroke: "var(--ink)", "stroke-width": 1.5, visibility: "hidden" });
      svg.append(ring);
      state = { dots, ring };
    }

    function show(q) {
      const { ring } = state;
      ring.setAttribute("cx", q.cx); ring.setAttribute("cy", q.cy); ring.setAttribute("visibility", "visible");
      const p = q.p;
      tip.replaceChildren(
        el("div", { class: "tip-head" }, `${p.phase === "win" ? "Finestra" : "Tuffo"} · ${Math.round(p.z)} m · ${p.tr.toFixed(1)} s dall'uscita`),
        el("div", { class: "tip-row" }, el("b", {}, `${p.vh.toFixed(0)} km/h`), el("span", {}, "orizzontale")),
        el("div", { class: "tip-row" }, el("b", {}, `${p.vd.toFixed(0)} km/h`), el("span", {}, "verticale")),
        el("div", { class: "tip-row" }, el("b", {}, (p.kl / p.kd).toFixed(2)), el("span", {}, "L/D")));
      tip.hidden = false;
      const tw = tip.offsetWidth;
      tip.style.left = `${Math.max(0, q.cx + 12 + tw > lastWidth ? q.cx - 12 - tw : q.cx + 12)}px`;
      tip.style.top = `${svg.offsetTop + Math.max(0, q.cy - 40)}px`;
    }
    function hide() {
      if (!state) return;
      state.ring.setAttribute("visibility", "hidden");
      tip.hidden = true;
    }
    svg.addEventListener("pointermove", (e) => {
      if (!state) return;
      const rect = svg.getBoundingClientRect();
      const sc = lastWidth / rect.width;
      const px = (e.clientX - rect.left) * sc, py = (e.clientY - rect.top) * sc;
      let best = null, bd = Infinity;
      for (const q of state.dots) {
        const d = (q.cx - px) ** 2 + (q.cy - py) ** 2;
        if (d < bd) { bd = d; best = q; }
      }
      if (best && bd < 400) show(best); else hide();
    });
    svg.addEventListener("pointerleave", hide);
    svg.addEventListener("blur", hide);
    new ResizeObserver(draw).observe(wrap);
    return wrap;
  }

  function legend(mode, fit) {
    const dot = (c, o = 1) => el("i", { class: "key", style: `background:${c};opacity:${o};width:8px;height:8px;border-radius:50%` });
    return el("div", { class: "legend" },
      el("span", {}, dot(COL.dive, 0.6), "tuffo"),
      el("span", {}, dot(COL.win), "finestra"),
      fit && fit.curve ? el("span", {}, el("i", { class: "key", style: `background:${COL.curve}` }), "polare stimata") : null,
      fit && fit.curve ? el("span", {}, dot(COL.opt), OPT_LABEL[mode]) : null,
      el("span", {}, el("i", { class: "key", style: "width:9px;height:9px;border:2px solid var(--ink);border-radius:1px;background:none" }), "media in finestra"));
  }

  // confronto tra l'ottimo della polare e quello che hai fatto, per la prova scelta
  function readout(mode, fit, c, mean) {
    const span = c.top - c.bottom;
    const o = fit.opt[mode];
    const edge = o.edge === "hi"
      ? " L'ottimo cade al bordo di quello che hai volato: la polare dice che conviene volare ancora più cabrato " +
        "(più portanza), ma lì è un'estrapolazione."
      : o.edge === "lo"
        ? " L'ottimo cade al bordo di quello che hai volato: la polare dice che conviene volare ancora più picchiato " +
          "(meno portanza), ma lì è un'estrapolazione."
        : "";
    let rows, text;
    if (mode === "time") {
      const tEq = span / (o.vd / KMH);
      rows = [["Sink minimo della polare", `${o.vd.toFixed(1)}`, "km/h"], ["a velocità orizzontale", `${o.vh.toFixed(0)}`, "km/h"],
        ["Finestra a quel sink", tEq.toFixed(1), "s"], ["Il tuo sink medio", mean.vd.toFixed(1), "km/h"]];
      text = `In volo stabile al sink minimo staresti ${tEq.toFixed(1)} s nella finestra; hai fatto ${c.res.time.toFixed(1)} s.`;
    } else if (mode === "distance") {
      const ld = o.vh / o.vd;
      const dEq = span * ld;
      const meanLd = mean.vh / mean.vd;
      rows = [["Efficienza massima", ld.toFixed(2), ""], ["a velocità orizzontale", `${o.vh.toFixed(0)}`, "km/h"],
        ["Distanza a quell'efficienza", (dEq / 1000).toFixed(3), "km"], ["La tua efficienza media", meanLd.toFixed(2), ""]];
      text = `In volo stabile all'efficienza massima faresti ${(dEq / 1000).toFixed(3)} km rispetto all'aria; ` +
        `hai fatto ${(mean.dist / 1000).toFixed(3)} km${c.air ? " rispetto all'aria" : ""}.`;
    } else {
      rows = [["Velocità orizzontale massima", `${o.vh.toFixed(0)}`, "km/h"], ["con velocità verticale", `${o.vd.toFixed(0)}`, "km/h"],
        ["La tua media in finestra", mean.vh.toFixed(1), "km/h"]];
      text = `In volo stabile la configurazione più veloce della tua polare fa ${o.vh.toFixed(0)} km/h in orizzontale; ` +
        `la tua media${c.air ? " rispetto all'aria" : ""} è ${mean.vh.toFixed(1)} km/h.`;
    }
    return el("div", { class: "air" },
      el("p", { class: "air-title" }, `Ottimo per ${c.modeLabel}`),
      el("dl", { class: "stats small" }, ...rows.flatMap(([k, v, u]) => [el("dt", {}, k), el("dd", {}, v, u ? el("small", {}, ` ${u}`) : null)])),
      el("p", { class: "hint" }, text + edge + " Sono valori di equilibrio: chi entra in finestra con velocità in più dal tuffo può fare meglio dell'equilibrio."));
  }

  /* c: { pts, hz, start, win, res, air, top, bottom, ground, mode, modeLabel, wind(hMSL) → {e, n} | null } */
  function render(root, c) {
    root.replaceChildren();
    c.hRef = c.ground + (c.top + c.bottom) / 2;
    const pts = points(c);
    const fit = fitPolar(pts);
    const T = c.res.time;
    const mean = {
      vh: (c.air ? c.air.speed : c.res.speed) * KMH,
      vd: ((c.top - c.bottom) / T) * KMH,
      dist: c.air ? c.air.distance : c.res.distance,
    };
    const turns = pts.filter((p) => p.turn).length;
    root.append(
      el("p", { class: "hint" },
        `Velocità sostenute ${c.wind ? "rispetto all'aria" : "rispetto al suolo (vento non ancora disponibile)"}, ` +
        `riportate alla densità a ${Math.round(c.hRef)} m s.l.m. (metà finestra). ` +
        (turns ? `Esclusi ${Math.round((turns / pts.length) * 100)}% dei punti in virata.` : "")),
      legend(c.mode, fit),
      chart(pts, fit, c.mode, mean));
    if (!fit) {
      root.append(el("p", { class: "err" }, "Polare non stimabile: troppo pochi punti puliti tra il punto di partenza e il Bottom."));
    } else if (fit.narrow) {
      root.append(el("p", { class: "hint" }, "Hai volato quasi sempre nella stessa configurazione: con un solo pezzo di polare " +
        "non riesco a stimarne la forma e a trovare l'ottimo. Si vede meglio su salti con tuffo e finestra diversi."));
    } else {
      root.append(readout(c.mode, fit, c, mean));
    }
  }

  window.PpcPolar = { render };
})();
