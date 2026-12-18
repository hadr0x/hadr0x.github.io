"use strict";
/* Drag polar interattiva dei flare.

   Metodo (come nella guida "Il flare buono", 18/12/26):
   - velocità N/E/D lisciate con Savitzky-Golay di 2° grado su 2,2 s, accelerazione dalla stessa finestra;
   - accelerazione aerodinamica = dv/dt − g: la parte opposta alla velocità è la resistenza (freno),
     quella perpendicolare la portanza;
   - kl = portanza / V², kd = resistenza / V² per unità di massa (×10⁻⁴ 1/m), riportati alla densità
     dell'aria a 2036 m s.l.m. (atmosfera standard). L/D = kl / kd non dipende da tuta, massa né densità;
   - fasi: picchiata (prima dei 45°), 45°→25°, 25°→0°, dopo l'orizzonte. */

(function () {
  const G = 9.80665;
  const KMH = 3.6;
  const SG_SECONDS = 2.2;
  const H_REF = 2036;
  const rho = (h) => 1.225 * Math.max(0, 1 - 2.25577e-5 * h) ** 4.2559;
  const RHO_REF = rho(H_REF);
  const COLORS = ["var(--s1)", "var(--s2)", "var(--s3)", "var(--c4)", "var(--c5)", "var(--c6)", "var(--c7)", "var(--c8)"];
  const PHASES = ["Picchiata", "45°→25°", "25°→0°", "Dopo l'orizzonte"];
  const PHASE_COLORS = ["var(--pp0)", "var(--pp1)", "var(--pp2)", "var(--pp3)"];
  const LD_RAYS = [1, 1.5, 2, 2.5, 3];

  // ------------------------------------------------------------------ calcoli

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

  // portanza, resistenza e coefficienti di tutta la traccia (una volta sola per traccia)
  function aero(tr) {
    if (tr._aero) return tr._aero;
    const m = Math.max(1, (Math.round(SG_SECONDS * tr.hz) | 1) >> 1);
    const dt = 1 / tr.hz;
    const N = savgol(tr.vn, m), E = savgol(tr.ve, m), D = savgol(tr.vd, m);
    const out = { lift: [], drag: [], kl: [], kd: [], v: [], dive: [] };
    for (let i = 0; i < tr.t.length; i++) {
      const vn = N.s[i], ve = E.s[i], vd = D.s[i];
      const v = Math.hypot(vn, ve, vd) || 1e-6;
      const ax = N.d[i] / dt, ay = E.d[i] / dt, az = D.d[i] / dt - G;   // NED, gravità tolta
      const drag = -(ax * vn + ay * ve + az * vd) / v;
      const lift = Math.sqrt(Math.max(0, ax * ax + ay * ay + az * az - drag * drag));
      const k = (1e4 / (v * v)) * (RHO_REF / rho(tr.alt[i]));
      out.lift.push(lift / G); out.drag.push(drag / G);
      out.kl.push(lift * k); out.kd.push(drag * k);
      out.v.push(v * KMH);
      out.dive.push((Math.atan2(vd, Math.hypot(vn, ve)) * 180) / Math.PI);
    }
    tr._aero = out;
    return out;
  }

  // punti di un flare: da 3 s prima dei 45° all'apice, con tempo e fase
  function flareSeries(r, f) {
    const tr = r.tr, a = aero(tr), tl = f.tLevel;
    const p45 = f.t45abs ?? f.t25abs ?? tl, p25 = f.t25abs ?? tl;
    const tStart = Math.max(tr.t[r.lo], (f.t45abs ?? tl - 5) - 3);
    const tEnd = tr.t[f.top] + 0.5;
    const pts = [];
    for (let i = 0; i < tr.t.length; i++) {
      const ta = tr.t[i];
      if (ta < tStart || ta > tEnd) continue;
      pts.push({
        t: ta - tl, kl: a.kl[i], kd: a.kd[i], lift: a.lift[i], drag: a.drag[i], v: a.v[i], dive: a.dive[i],
        ld: a.drag[i] > 0.05 ? a.lift[i] / a.drag[i] : null,
        phase: ta < p45 ? 0 : ta < p25 ? 1 : ta < tl ? 2 : 3,
      });
    }
    return pts;
  }

  // ------------------------------------------------------------------ grafici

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
      else if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
      else node.setAttribute(k, v);
    }
    for (const c of children) if (c != null) node.append(c);
    return node;
  }
  const nf = (v, d = 0) => (v == null || !Number.isFinite(v) ? "–" : v.toFixed(d).replace(".", ","));
  function ticks(lo, hi, count) {
    const raw = (hi - lo || 1) / Math.max(1, count);
    const mag = 10 ** Math.floor(Math.log10(raw));
    const q = raw / mag;
    const step = (q < 1.5 ? 1 : q < 3 ? 2 : q < 7 ? 5 : 10) * mag;
    const out = [];
    for (let v = Math.ceil(lo / step) * step; v <= hi + step * 1e-6; v += step) out.push(+v.toFixed(10));
    return { step, values: out };
  }
  // indice del punto con t più vicino
  function nearestT(pts, t) {
    let best = -1, bd = Infinity;
    pts.forEach((p, i) => { const d = Math.abs(p.t - t); if (d < bd) { bd = d; best = i; } });
    return bd <= 0.6 ? best : -1;
  }

  // grafico x-y generico con griglia; draw(api) disegna il contenuto, ritorna i punti per il passaggio del mouse
  function frame(svg, width, height, { x0, x1, y0, y1, xLabel, yLabel, m }) {
    const w = width - m.l - m.r, h = height - m.t - m.b;
    svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
    svg.setAttribute("height", height);
    const X = (v) => m.l + ((v - x0) / (x1 - x0)) * w;
    const Y = (v) => m.t + (1 - (v - y0) / (y1 - y0)) * h;
    const yt = ticks(y0, y1, Math.max(3, Math.round(h / 45)));
    for (const v of yt.values) {
      if (v < y0 || v > y1) continue;
      svg.append(s("line", { class: v === 0 ? "baseline" : "gridline", x1: m.l, x2: m.l + w, y1: Y(v), y2: Y(v) }));
      svg.append(s("text", { class: "tick", x: m.l - 6, y: Y(v) + 4, "text-anchor": "end" }, nf(v, yt.step < 1 ? 1 : 0)));
    }
    const xt = ticks(x0, x1, Math.max(2, Math.round(w / 70)));
    for (const v of xt.values) {
      if (v < x0 || v > x1) continue;
      svg.append(s("line", { class: v === 0 ? "baseline" : "gridline", x1: X(v), x2: X(v), y1: m.t, y2: m.t + h }));
      svg.append(s("text", { class: "tick", x: X(v), y: m.t + h + 16, "text-anchor": "middle" }, nf(v, xt.step < 1 ? 1 : 0)));
    }
    svg.append(s("text", { class: "tick", x: m.l + w, y: m.t + h + 32, "text-anchor": "end" }, xLabel));
    svg.append(s("text", { class: "tick", x: m.l + 4, y: m.t + 11 }, yLabel));
    return { X, Y, w, h };
  }

  // spezza una traccia in segmenti dello stesso colore
  function paths(svg, pts, X, Y, colorOf, attrs = {}) {
    let d = "", color = null;
    const flush = () => {
      if (d) svg.append(s("path", { d, fill: "none", stroke: color, "stroke-width": 2, "stroke-linejoin": "round", "stroke-linecap": "round", ...attrs }));
    };
    pts.forEach((p, i) => {
      const c = colorOf(p), xy = `${X(p).toFixed(1)},${Y(p).toFixed(1)}`;
      if (c !== color) {
        flush();
        // il nuovo segmento parte dal punto precedente, così la linea resta continua
        d = i ? `M${X(pts[i - 1]).toFixed(1)},${Y(pts[i - 1]).toFixed(1)}L${xy}` : `M${xy}`;
        color = c;
      } else d += `L${xy}`;
    });
    flush();
  }

  // ------------------------------------------------------------------ scheda

  function card(items) {
    if (!items.length) return null;
    const chosen = items.map((_, i) => (i < COLORS.length ? i : null));
    let mode = null;   // "fase" o "flare"; null = automatico
    let hoverT = null;
    const series = items.map((a) => flareSeries(a.r, a.f));

    const chips = el("div", { class: "picks" });
    const modeSeg = el("div", { class: "seg", role: "radiogroup", "aria-label": "Colori" },
      ...[["fase", "Colori per fase"], ["flare", "Colori per flare"]].map(([k, label]) =>
        el("button", { type: "button", role: "radio", "data-mode": k, onclick: () => { mode = k; draw(); } }, label)));
    const legend = el("div", { class: "legend polar-legend" });
    const polarSvg = s("svg", { role: "img", tabindex: "0", "aria-label": "Drag polar: kl in funzione di kd" });
    const timeSvg = s("svg", { role: "img", tabindex: "0", "aria-label": "Portanza e resistenza in g nel tempo" });
    const readout = el("div", { class: "readout" });
    const polarFig = el("figure", { class: "panel" },
      el("figcaption", {}, el("span", { class: "panel-title" }, "Drag polar"),
        el("span", { class: "panel-sub" }, "kl e kd ×10⁻⁴ 1/m a 2036 m · rette a L/D costante")),
      el("div", { class: "chart" }, polarSvg));
    const timeFig = el("figure", { class: "panel" },
      el("figcaption", {}, el("span", { class: "panel-title" }, "Portanza e freno"),
        el("span", { class: "panel-sub" }, "g · linea piena portanza, tratteggiata resistenza · 0 s = orizzontale")),
      el("div", { class: "chart" }, timeSvg));

    const root = el("section", { class: "card polar-card" },
      el("div", { class: "card-head" }, el("h2", {}, "Drag polar del flare")),
      el("p", { class: "meta" }, "Passa sopra un grafico (o tocca e trascina) per vedere lo stesso istante nell'altro e i valori di ogni flare. " +
        "Le fasi hanno i colori della guida in fondo alla pagina."),
      items.length > 1 ? chips : null,
      el("div", { class: "polar-tools" }, modeSeg, legend),
      el("div", { class: "flare-grid" }, polarFig, timeFig),
      readout);

    items.forEach((a, i) => {
      const dot = el("i", { class: "dot" });
      const chip = el("button", { type: "button", class: "chip" }, dot, a.label, el("small", {}, `${a.f.gain > 0 ? "+" : ""}${nf(a.f.gain)} m`));
      const paint = () => {
        chip.setAttribute("aria-pressed", String(chosen[i] != null));
        dot.style.background = chosen[i] == null ? "transparent" : COLORS[chosen[i]];
      };
      chip.addEventListener("click", () => {
        if (chosen[i] == null) {
          const free = COLORS.findIndex((_, c) => !chosen.includes(c));
          if (free < 0) return;
          chosen[i] = free;
        } else chosen[i] = null;
        paint(); draw();
      });
      paint();
      chips.append(chip);
    });

    let geo = null;   // posizioni dei punti per il passaggio del mouse

    function draw() {
      const sel = items.map((a, i) => ({ a, i, pts: series[i], color: COLORS[chosen[i]] })).filter((x) => chosen[x.i] != null);
      const m = mode ?? (sel.length === 1 ? "fase" : "flare");
      modeSeg.querySelectorAll("button").forEach((b) => b.setAttribute("aria-checked", String(b.dataset.mode === m)));
      legend.replaceChildren(...(m === "fase"
        ? PHASES.map((p, k) => el("span", {}, el("i", { class: "key", style: `background:${PHASE_COLORS[k]}` }), p))
        : sel.map((x) => el("span", {}, el("i", { class: "key", style: `background:${x.color}` }), x.a.label))));
      const colorOf = (x) => (m === "fase" ? (p) => PHASE_COLORS[p.phase] : () => x.color);

      // drag polar
      const pw = Math.round(polarSvg.getBoundingClientRect().width || 600);
      polarSvg.replaceChildren();
      const all = sel.flatMap((x) => x.pts);
      if (!all.length) { readout.replaceChildren(el("p", { class: "hint" }, "Nessun flare selezionato.")); geo = null; return; }
      const kdMax = Math.max(...all.map((p) => p.kd)), klMax = Math.max(...all.map((p) => p.kl));
      const kdMin = Math.min(0, ...all.map((p) => p.kd));
      const pm = { l: 44, r: 14, t: 12, b: 40 };
      const P = frame(polarSvg, pw, Math.max(260, Math.min(380, pw * 0.75)), {
        x0: kdMin, x1: kdMax * 1.05 + 0.5, y0: 0, y1: klMax * 1.08 + 0.5, xLabel: "kd ×10⁻⁴", yLabel: "kl ×10⁻⁴", m: pm });
      const x1 = kdMax * 1.05 + 0.5, y1 = klMax * 1.08 + 0.5;
      for (const ld of LD_RAYS) {
        let ex = x1, ey = x1 * ld;
        if (ey > y1) { ey = y1; ex = y1 / ld; }
        polarSvg.append(s("line", { class: "ray", x1: P.X(0), y1: P.Y(0), x2: P.X(ex), y2: P.Y(ey) }));
        const top = ey >= y1 - 1e-9;
        polarSvg.append(s("text", { class: "ray-label", x: P.X(ex) + (top ? 3 : -3), y: P.Y(ey) + (top ? 10 : -4),
          "text-anchor": top ? "start" : "end" }, `L/D ${nf(ld, ld % 1 ? 1 : 0)}`));
      }
      // colori per fase con più flare: il nome a fine curva dice quale flare è
      const endLabel = (svg, x, X, Y) => {
        if (m !== "fase" || sel.length < 2 || !x.pts.length) return;
        const p = x.pts[x.pts.length - 1];
        const width = svg.viewBox.baseVal.width;
        const left = X(p) + 6 + x.a.label.length * 6.5 > width - 4;  // non c'è posto a destra: va a sinistra
        svg.append(s("text", { class: "mark-label end-label", x: left ? X(p) - 8 : X(p) + 6, y: Y(p) + 4,
          "text-anchor": left ? "end" : "start" }, x.a.label));
      };
      const polarPts = [];
      for (const x of sel) {
        endLabel(polarSvg, x, (p) => P.X(p.kd), (p) => P.Y(p.kl));
        paths(polarSvg, x.pts, (p) => P.X(p.kd), (p) => P.Y(p.kl), colorOf(x));
        // inizio di ogni fase: 45°, 25°, orizzontale
        x.pts.forEach((p, k) => {
          if (k && p.phase !== x.pts[k - 1].phase) {
            polarSvg.append(s("circle", { cx: P.X(p.kd), cy: P.Y(p.kl), r: 3.5, fill: m === "fase" ? PHASE_COLORS[p.phase] : x.color,
              stroke: "var(--surface)", "stroke-width": 1.5 }));
            if (sel.length === 1) polarSvg.append(s("text", { class: "mark-label", x: P.X(p.kd) + 7, y: P.Y(p.kl) + 4 },
              ["", "45°", "25°", "orizz."][p.phase]));
          }
          polarPts.push({ x, p, sx: P.X(p.kd), sy: P.Y(p.kl) });
        });
      }

      // portanza e resistenza nel tempo
      const tw = Math.round(timeSvg.getBoundingClientRect().width || 600);
      timeSvg.replaceChildren();
      const tMin = Math.min(...all.map((p) => p.t)), tMax = Math.max(...all.map((p) => p.t));
      const gMax = Math.max(...all.map((p) => Math.max(p.lift, p.drag)));
      const gMin = Math.min(0, ...all.map((p) => p.drag));
      const tm = { l: 36, r: 12, t: 12, b: 40 };
      const T = frame(timeSvg, tw, Math.max(260, Math.min(380, pw * 0.75)), {
        x0: tMin, x1: tMax, y0: gMin, y1: gMax * 1.08, xLabel: "secondi dall'orizzontale", yLabel: "g", m: tm });
      timeSvg.append(s("line", { class: "mark-line", x1: T.X(0), x2: T.X(0), y1: tm.t, y2: tm.t + T.h }));
      for (const x of sel) {
        paths(timeSvg, x.pts, (p) => T.X(p.t), (p) => T.Y(p.lift), colorOf(x));
        endLabel(timeSvg, x, (p) => T.X(p.t) - 4, (p) => T.Y(p.lift) - 10);
        paths(timeSvg, x.pts, (p) => T.X(p.t), (p) => T.Y(p.drag), colorOf(x), { "stroke-dasharray": "5 4", "stroke-width": 1.5 });
      }

      // segni dell'istante scelto
      const cross = s("line", { class: "cross", y1: tm.t, y2: tm.t + T.h, visibility: "hidden" });
      timeSvg.append(cross);
      const marks = sel.map((x) => ({
        x,
        polar: s("circle", { r: 5, fill: x.color, stroke: "var(--surface)", "stroke-width": 2, visibility: "hidden" }),
        lift: s("circle", { r: 4, fill: x.color, stroke: "var(--surface)", "stroke-width": 2, visibility: "hidden" }),
        drag: s("circle", { r: 3.5, fill: "var(--surface)", stroke: x.color, "stroke-width": 2, visibility: "hidden" }),
      }));
      marks.forEach((mk) => { polarSvg.append(mk.polar); timeSvg.append(mk.lift, mk.drag); });
      geo = { polarPts, T, tm, cross, marks, sel, tMin, tMax, pw, tw };
      show(hoverT);
    }

    function show(t) {
      hoverT = t;
      if (!geo) return;
      const { T, cross, marks, sel } = geo;
      if (t == null) {
        cross.setAttribute("visibility", "hidden");
        marks.forEach((mk) => ["polar", "lift", "drag"].forEach((k) => mk[k].setAttribute("visibility", "hidden")));
        readout.replaceChildren(el("p", { class: "hint" }, "Passa sopra i grafici per leggere i valori."));
        return;
      }
      cross.setAttribute("x1", T.X(t)); cross.setAttribute("x2", T.X(t)); cross.setAttribute("visibility", "visible");
      const rows = [];
      for (const mk of marks) {
        const k = nearestT(mk.x.pts, t);
        const vis = k < 0 ? "hidden" : "visible";
        ["polar", "lift", "drag"].forEach((key) => mk[key].setAttribute("visibility", vis));
        if (k < 0) continue;
        const p = mk.x.pts[k];
        const pp = geo.polarPts.find((q) => q.x === mk.x && q.p === p);
        mk.polar.setAttribute("cx", pp.sx); mk.polar.setAttribute("cy", pp.sy);
        mk.lift.setAttribute("cx", T.X(p.t)); mk.lift.setAttribute("cy", T.Y(p.lift));
        mk.drag.setAttribute("cx", T.X(p.t)); mk.drag.setAttribute("cy", T.Y(p.drag));
        rows.push(el("tr", {},
          el("th", { scope: "row" }, el("i", { class: "dot", style: `background:${mk.x.color}` }), " ", mk.x.a.label),
          el("td", {}, el("span", { class: "phase-tag", style: `--pp:${PHASE_COLORS[p.phase]}` }, PHASES[p.phase])),
          el("td", {}, `${nf(p.v)} km/h`), el("td", {}, `${nf(p.dive)}°`),
          el("td", {}, `${nf(p.lift, 2)} g`), el("td", {}, `${nf(p.drag, 2)} g`),
          el("td", { class: "strong" }, nf(p.ld, 2)), el("td", {}, nf(p.kl, 1)), el("td", {}, nf(p.kd, 1))));
      }
      readout.replaceChildren(
        el("p", { class: "readout-head" }, `${t > 0 ? "+" : ""}${nf(t, 1)} s dall'orizzontale`),
        el("div", { class: "scroll" }, el("table", { class: "readout-table" },
          el("thead", {}, el("tr", {}, ...["", "fase", "V", "dive angle", "portanza", "freno", "L/D", "kl", "kd"].map((h) => el("th", { scope: "col" }, h)))),
          el("tbody", {}, ...rows))));
    }

    // mouse e dita
    const local = (svg, e) => {
      const rect = svg.getBoundingClientRect();
      const sc = (svg === polarSvg ? geo.pw : geo.tw) / rect.width;
      return [(e.clientX - rect.left) * sc, (e.clientY - rect.top) * sc];
    };
    const onPolar = (e) => {
      if (!geo) return;
      const [qx, qy] = local(polarSvg, e);
      let best = null, bd = 40 * 40;
      for (const q of geo.polarPts) { const d = (q.sx - qx) ** 2 + (q.sy - qy) ** 2; if (d < bd) { bd = d; best = q; } }
      if (best) show(best.p.t);
    };
    const onTime = (e) => {
      if (!geo) return;
      const [qx] = local(timeSvg, e);
      const { T, tm, tMin, tMax } = geo;
      const t = tMin + ((qx - tm.l) / T.w) * (tMax - tMin);
      if (t >= tMin - 0.3 && t <= tMax + 0.3) show(Math.min(tMax, Math.max(tMin, t)));
    };
    for (const [svg, fn] of [[polarSvg, onPolar], [timeSvg, onTime]]) {
      svg.addEventListener("pointermove", fn);
      svg.addEventListener("pointerdown", fn);
      svg.addEventListener("keydown", (e) => {
        if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
        e.preventDefault();
        const step = (e.shiftKey ? 1 : 0.2) * (e.key === "ArrowRight" ? 1 : -1);
        show(Math.min(geo.tMax, Math.max(geo.tMin, (hoverT ?? 0) + step)));
      });
    }

    let lastW = 0;
    new ResizeObserver(() => {
      const w = Math.round(polarSvg.getBoundingClientRect().width);
      if (w && w !== lastW) { lastW = w; draw(); }
    }).observe(root);
    return root;
  }

  window.FlarePolar = { card, flareSeries };
})();
