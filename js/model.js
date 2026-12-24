/* Snowpack + ski-quality model. Plain script: no imports, so index.html works by double-click.
 * Units inside the model: temperature C, water mm, depth cm. The UI converts to US units. */
(function (root) {
  'use strict';
  const LAPSE = 6.0;                         // C per km between base and summit
  const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
  const logistic = (x, mid, width) => 1 / (1 + Math.exp(-(x - mid) / width));
  const sat = (x, scale) => 1 - Math.exp(-Math.max(0, x) / scale);

  // Snow guns cover a few trails deeply before moving on. `man` is water averaged over all
  // snowmaking trails; COVER is the average needed for every one of them to be open (about 19 inches of dense snow).
  const COVER = 240;
  const covered = man => clamp(Math.pow(man / COVER, 0.65), 0.03, 1);   // spreads out and deepens together

  const emptyState = () => [0, 1, 2].map(() => ({ w: 0, rho: 120, man: 0 }));

  /** Snow-to-liquid ratio from air temperature: wet ~8:1 near freezing, fluffy ~15:1 in deep cold. */
  function ratio(t) { return t > -1 ? 9 : t > -14 ? 9 + (-1 - t) * 0.5 : 15.5; }

  /** Advance the snowpack one hour at one elevation band. Returns {snow cm, rain mm}. */
  function stepHour(st, t, p, sm) {
    const frac = clamp((2.2 - t) / 2.4, 0, 1);         // share of precipitation falling as snow
    const swe = p * frac, rain = p - swe;
    const cm = swe * ratio(t) / 10;
    if (swe > 0) {
      const depth = (st.w > 0 ? st.w / st.rho * 100 : 0) + cm;
      st.w += swe; st.rho = st.w / depth * 100;
    }
    const wet = t > 0.5 || rain > 0.2;
    st.rho += ((wet ? 430 : 340) - st.rho) * (1 - Math.exp(-1 / (24 * (wet ? 3 : 16))));
    // degree-day melt plus heat carried by rain; natural snow goes first, then man-made
    let melt = Math.max(0, t - 0.5) * 3.6 / 24 + 0.0125 * Math.max(0, t) * rain;
    const n = Math.min(st.w, melt); st.w -= n; melt -= n;
    st.man = Math.max(0, st.man - melt * covered(st.man));      // only the covered trails can melt
    if (sm > 0.1 && t < -1.8) {                        // snow guns
      const cap = 60 + 330 * sm;
      st.man += 2.2 * sm * clamp((-1.8 - t) / 4.5, 0, 1) * Math.max(0, 1 - st.man / cap);
    }
    return { snow: cm, rain };
  }

  /** Merge the local best model with the European one. Best model alone through `trust` hours, then the average:
   *  far out, a single model often puts too much (or too little) in one storm. */
  function blend(h, trust) {
    const pick = v => {
      const a = h[v + '_best_match'] || h[v], b = h[v + '_ecmwf_ifs025'];
      return a.map((x, i) => i < trust || !b || b[i] == null ? x : x == null ? b[i] : (x + b[i]) / 2);
    };
    return { t: pick('temperature_2m'), p: pick('precipitation'), g: pick('wind_gusts_10m') };
  }

  /** Run hourly weather through the pack. hours = {t,p,g} at mid-mountain, starting local midnight. */
  function run(res, hours, state) {
    const half = (res.hi - res.lo) / 2000 * LAPSE, off = [half, 0, -half];
    const st = (state || emptyState()).map(s => Object.assign({}, s));
    const days = [], nd = Math.floor(hours.t.length / 24);
    for (let d = 0; d < nd; d++) {
      const day = { s: [0, 0, 0], r: [0, 0, 0], hi: -99, lo: 99, g: 0, p: 0, cold: 0, st: null };
      let any = false;
      for (let h = d * 24; h < d * 24 + 24; h++) {
        const t = hours.t[h]; if (t == null) continue;
        any = true;
        const p = hours.p[h] || 0;
        day.hi = Math.max(day.hi, t); day.lo = Math.min(day.lo, t); day.p += p;
        const hr = h % 24;
        if (hr >= 8 && hr <= 16) day.g = Math.max(day.g, hours.g[h] || 0);
        for (let b = 0; b < 3; b++) {
          const o = stepHour(st[b], t + off[b], p, res.m);
          day.s[b] += o.snow; day.r[b] += o.rain;
        }
      }
      if (!any) break;
      day.st = st.map(s => Object.assign({}, s));
      days.push(day);
    }
    return days;
  }

  // compact day <-> array, for the bundled snapshot and the browser cache
  const R = (x, k) => Math.round(x * k) / k;
  const pack = d => [...d.s.map(x => R(x, 10)), ...d.r.map(x => R(x, 10)), R(d.hi, 10), R(d.lo, 10), Math.round(d.g),
    ...d.st.flatMap(s => [Math.round(s.w), Math.round(s.rho), Math.round(s.man)])];
  const unpack = a => ({ s: a.slice(0, 3), r: a.slice(3, 6), hi: a[6], lo: a[7], g: a[8],
    st: [0, 1, 2].map(b => ({ w: a[9 + b * 3], rho: a[10 + b * 3], man: a[11 + b * 3] })) });

  /** Natural-snow depth (cm) at any elevation, interpolated between the three bands. */
  function naturalAt(res, day, elev) {
    const f = clamp((elev - res.lo) / Math.max(1, res.hi - res.lo), -0.3, 1.2) * 2;
    const d = day.st.map(s => s.w / s.rho * 100);
    const i = f < 1 ? 0 : 1;
    return Math.max(0, d[i] + (d[i + 1] - d[i]) * (f - i));
  }

  /** How a measured shortfall grows with height: f = 0 at the base, 1 at the summit. */
  /** Predict a snow station's reading: its last measured depth plus the change the model expects at its height.
   *  days = the nearby resort's days, from = day index of the reading, to = day wanted, cm = the reading.
   *  SNOTEL (type S) logs the day's snow; NOAA observers mostly read in the morning, before most of the day's weather.
   *  Checked against real readings: a forecast made two days ahead missed by 1.2 in on average, against 1.8 for "no change". */
  function stationAhead(res, days, type, elev, from, to, cm) {
    const part = type === 'S' ? 1 : 0.3, at = i => naturalAt(res, days[Math.max(0, i)], elev);
    const read = i => at(i - 1) + part * (at(i) - at(i - 1));
    return Math.max(0, cm + read(to) - read(from));
  }
  const rise = f => 0.55 + 0.6 * clamp(f, 0, 1.2);

  /** Fit nearby measured depths as  measured = k * modelled + add * rise(height),  leaning on k = 1 and add = 0 when
   *  stations are few or far. Settings were checked by hiding each station and predicting it from the others.
   *  Returns {k, add (cm), n, best}. */
  function calibrate(res, dayAt, obs) {
    const mid = (res.lo + res.hi) / 2, half = (res.hi - res.lo) / 2;
    let best = null, n = 0, A = 200, B = 0, C = 0.05, P = 200, Q = 0;
    for (const o of obs) {
      const day = dayAt(o.date); if (!day) continue;
      const dz = Math.max(0, Math.abs(o.elev - mid) - half);     // metres outside the ski area's range
      const w = Math.exp(-o.km / 18) * Math.exp(-dz / 180);
      if (w < 0.004) continue;
      const m = naturalAt(res, day, o.elev), q = w / (1 + (m + o.cm) / 100), g = rise((o.elev - res.lo) / Math.max(1, res.hi - res.lo));
      A += q * m * m; B += q * m * g; C += q * g * g; P += q * m * o.cm; Q += q * g * o.cm;
      if (w >= 0.02) n++;
      if (!best || w > best.w) best = Object.assign({ w }, o);
    }
    if (!best) return { k: 1, add: 0, n: 0, best: null };
    const det = A * C - B * B;
    let k = (P * C - B * Q) / det, add = (A * Q - B * P) / det;
    if (k < 0.2 || k > 4) { k = clamp(k, 0.2, 4); add = (Q - B * k) / C; }
    return { k, add, n: Math.max(1, n), best };
  }

  /** Share of ground hidden by snow, 0..1. `rough` is the depth (cm) that hides most of it: grass needs less than a forest floor of logs and rocks. */
  const hidden = (cm, rough) => Math.tanh(Math.max(0, cm) / rough);

  /** Snow and bare ground off the trails and on them. Snow guns only ever help the trails.
   *  nat = natural depth in the open (cm) and man = man-made water (mm), each at base, middle, summit. */
  function ground(res, nat, man, share, w) {
    const mean = f => (f(0) + f(1) + f(2)) / 3;
    // Branches catch snow before it lands: evergreens (most western forest) far more than bare hardwoods (most eastern).
    const through = res.c[0] > -100 ? 0.85 : 0.72;
    const deep = nat.map(x => x * through), depth = mean(b => deep[b]);
    const cover = { open: nat.map(x => hidden(x, 10)), woods: deep.map(x => hidden(x, 12)), trail: nat.map((x, b) => { const made = man[b] > 0 ? share * covered(man[b]) : 0; return made + (1 - made) * hidden(x, 10); }) };
    const woodsDirt = 1 - mean(b => cover.woods[b]);
    const trailDirt = 1 - mean(b => cover.trail[b]);
    const dirt = 0.75 * woodsDirt + 0.25 * trailDirt;            // a ski area is mostly woods and open slopes between its trails
    const surface = clamp(0.62 + 0.38 * sat(w.fresh, 14) - 0.045 * Math.max(0, w.thaw - 2) - 0.03 * w.rain2 - (w.refreeze ? 0.28 : 0), 0, 1);
    const quality = 100 * sat(depth, 42) * clamp(depth / 30, 0, 1) * surface;
    const snowy = 100 * (0.65 * (1 - dirt) + 0.25 * sat(depth, 45) + 0.1 * sat(w.fresh, 10));
    return { cover, deep, depth, woodsDirt: woodsDirt * 100, trailDirt: trailDirt * 100, dirt: dirt * 100, quality, snowy };
  }

  /** Everything the map shows for one resort on one day index. */
  function evaluate(res, days, i, cal, nowIdx) {
    const k = cal.k;
    const d = days[i]; if (!d) return null;
    // The correction belongs to snow already on the ground when the station was read (day `at`).
    // Later storms are added as forecast, never multiplied.
    const at = cal.at == null ? nowIdx : cal.at;
    const depth = b => {
      const s = d.st[b];
      let w = s.w * k;
      if (i > at && days[at]) {
        const w0 = days[at].st[b].w;
        w = s.w < w0 ? s.w * k : w0 * k + (s.w - w0);
      }
      const fade = clamp(1 - 0.06 * Math.max(0, i - nowIdx) - 0.05 * Math.max(0, d.hi - 1) * (i > nowIdx), 0, 1), extra = cal.add * rise(b / 2) * fade;   // cm of settled snow
      const nat = Math.max(0, w / s.rho * 100 + extra), guns = s.man / covered(s.man) / 5;   // depth on the trails that have been covered
      w = Math.max(0, w + extra * 3);
      return { nat, swe: w, man: s.man, guns, tot: Math.max(nat + s.man / 10, guns) };
    };
    const D = [0, 1, 2].map(depth), tot = D.map(x => x.tot);
    const sum = (key, b, n) => { let t = 0; for (let j = Math.max(0, i - n + 1); j <= i; j++) t += days[j][key][b]; return t; };
    const avg = f => (f(0) + f(1) + f(2)) / 3;

    // Terrain open: share with snowmaking opens on total depth, the rest needs natural snow
    const share = res.m > 0.1 ? 0.25 + 0.6 * res.m : 0;
    const need = res.hi > 1500 ? 62 : 44;
    const openF = clamp(avg(b => share * clamp(1.05 * covered(D[b].man + 0.7 * D[b].swe) - 0.05, 0, 1) + (1 - share) * logistic(D[b].nat, need, 13)) * 1.03, 0, 1);
    const closed = tot[1] < 14 || openF < 0.04;
    const runs = closed ? 0 : Math.max(1, Math.round(openF * res.r));

    const half = (res.hi - res.lo) / 2000 * LAPSE;
    const fresh3 = sum('s', 1, 3), rain2 = sum('r', 0, 2), rainMid = d.r[1];
    const baseHi = d.hi + half;
    let thaw = 0; for (let j = Math.max(0, i - 2); j <= i; j++) thaw = Math.max(thaw, days[j].hi + half);
    const prev = days[Math.max(0, i - 1)];
    const refreeze = (sum('r', 0, 3) - d.r[0] > 2 || prev.hi + half > 4) && d.lo < -3 && d.s[1] < 8;

    const woods = ground(res, D.map(x => x.nat), D.map(x => x.man), share, { fresh: fresh3, thaw, rain2, refreeze });

    // Ice needs a soaking (rain or thaw in the last three days), then a freeze, and not much new snow on top.
    let soak = 0; for (let j = Math.max(0, i - 2); j <= i; j++) soak += days[j].r[0] / 6 + Math.max(0, days[j].hi + half - 2) / 7;
    const ice = 100 * clamp(soak, 0, 1) * clamp((-0.5 - (d.lo - half * 0.3)) / 3.5, 0, 1) * (1 - 0.85 * sat(sum('s', 1, 2), 8));

    const cover = sat(tot[0] * 0.55 + tot[1] * 0.45, 62);
    let surface = 0.72 + 0.28 * sat(fresh3, 12) - 0.045 * Math.max(0, thaw - 2) - 0.03 * rain2 - (refreeze ? 0.22 : 0);
    surface = clamp(surface, 0, 1);
    const feels = d.hi - Math.max(0, d.g - 20) * 0.12;
    const weather = clamp(1 - 0.05 * Math.max(0, -10 - feels) - 0.014 * Math.max(0, d.g - 45) - 0.09 * d.r[0] - 0.05 * Math.max(0, d.hi - 5), 0, 1);
    const size = clamp((Math.log(Math.max(1, runs) * (res.hi - res.lo)) - 6) / 5.6, 0, 1);
    const parts = { cover, terrain: openF, fresh: sat(fresh3, 14), surface, weather, size };
    let q = 24 * cover + 15 * openF + 18 * parts.fresh + 20 * surface + 11 * weather + 12 * size;
    q *= 1 - 0.3 * clamp(rainMid / 8, 0, 1);          // a washed-out day is a bad day whatever the base
    q *= clamp(tot[0] / 26, 0.25, 1);
    if (closed) q = Math.min(q, 5);

    return { nat: D.map(x => x.nat), base: tot[0], mid: tot[1], summit: tot[2], man: D.map(x => x.guns), snow: d.s, rain: d.r,
      s1: sum('s', 1, 1), s3: fresh3, s7: sum('s', 1, 7), hi: d.hi, lo: d.lo, baseHi, sumLo: d.lo - half,
      gust: d.g, openF, runs, closed, q: Math.round(clamp(q, 0, 100)), parts, refreeze, thaw, rain2, woods, ice };
  }

  root.SnowModel = { run, blend, pack, unpack, emptyState, calibrate, evaluate, ground, naturalAt, stationAhead, clamp, sat };
})(typeof window !== 'undefined' ? window : globalThis);
