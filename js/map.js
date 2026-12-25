/* The map: antique base style, plus two generated tile sets that turn numbers into landscape.
 *   mound://  raster-dem tiles, a height field with a hill at every ski area
 *   tint://   matching colour bands and contour lines draped over it */
(function () {
  'use strict';
  const FELL = ['IM Fell English', 'Georgia', 'serif'], CAPS = ['IM Fell English SC', 'Georgia', 'serif'], ALG = ['Alegreya', 'Georgia', 'serif'];
  const TOP = 8000;                       // metres of DEM given to the tallest hill
  const field = { pts: [], version: 0, km: 40, ramp: [], heat: false };
  const S = { mode: 'mound', grow: 1, map: null };
  window.SnowMap = S;
  const raised = () => S.mode === 'topo' || S.mode === 'plain';     // views that show the real land, stretched upward

  // ---------- generated tiles ----------
  const mx = lon => (lon + 180) / 360, my = lat => { const s = Math.sin(lat * Math.PI / 180); return 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI); };

  /** Fill arrays for a tile: f = height 0..1, and for heat maps w = presence. */
  function sample(z, x, y, n) {
    const f = new Float32Array(n * n), w = new Float32Array(n * n), scale = n * 2 ** z;
    for (const p of field.pts) {
      const px = p.x * scale - x * n, py = p.y * scale - y * n;
      const s = field.km / (40075 * Math.cos(p.lat * Math.PI / 180)) * scale, R = s * (field.heat ? 2.7 : 2.5);
      if (px < -R || py < -R || px > n + R || py > n + R) continue;
      const x0 = Math.max(0, Math.floor(px - R)), x1 = Math.min(n - 1, Math.ceil(px + R)), y0 = Math.max(0, Math.floor(py - R)), y1 = Math.min(n - 1, Math.ceil(py + R));
      for (let j = y0; j <= y1; j++) for (let i = x0; i <= x1; i++) {
        const d2 = ((i + 0.5 - px) ** 2 + (j + 0.5 - py) ** 2) / (s * s), k = j * n + i;
        if (field.heat) { const e = Math.exp(-d2 * 1.1); if (e > 0.001) { const e2 = e * e; f[k] += e2 * p.v; w[k] += e2; } }
        else { const e = p.v * Math.exp(-Math.pow(d2, 0.72) * 1.25); if (e > 0.003) { const e2 = e * e; f[k] += e2 * e2; } }   // smooth maximum: neighbours merge, never add up
      }
    }
    for (let k = 0; k < f.length; k++) {
      if (field.heat) { const m = w[k] > 0 ? f[k] / w[k] : 0; w[k] = Math.min(1, Math.sqrt(w[k])); f[k] = m; }
      else f[k] = f[k] > 0 ? Math.pow(f[k], 0.25) : 0;
    }
    return { f, w };
  }
  const bitmap = (data, n) => createImageBitmap(new ImageData(data, n, n), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
  // textures are blended premultiplied
  const premul = d => { for (let o = 0; o < d.length; o += 4) { const a = d[o + 3] / 255; d[o] *= a; d[o + 1] *= a; d[o + 2] *= a; } return d; };
  const parse = u => u.split('://')[1].split('/').map(Number);

  maplibregl.addProtocol('mound', async req => {
    const [, z, x, y] = parse(req.url), n = 256, { f, w } = sample(z, x, y, n), d = new Uint8ClampedArray(n * n * 4);
    for (let k = 0; k < n * n; k++) {
      const e = field.heat ? f[k] * Math.min(1, w[k] * 1.0) : f[k];
      const v = 32768 + Math.min(1, e) * TOP, i = Math.floor(v);
      d[k * 4] = i >> 8; d[k * 4 + 1] = i & 255; d[k * 4 + 2] = Math.floor((v - i) * 256); d[k * 4 + 3] = 255;
    }
    return { data: await bitmap(d, n) };
  });
  maplibregl.addProtocol('tint', async req => {
    const [, z, x, y] = parse(req.url), n = 512, { f, w } = sample(z, x, y, n), d = new Uint8ClampedArray(n * n * 4), R = field.ramp, N = R.length;
    if (!N) return { data: await bitmap(d, n) };
    const sub = 2, band = v => v < 0.012 ? -1 : Math.min(N * sub - 1, Math.floor(v * N * sub));
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const k = j * n + i, v = f[k];
      if (field.heat) {
        if (w[k] < 0.06) continue;
        const t = Math.min(N - 1.001, Math.max(0, v * (N - 1))), a = Math.floor(t), m = t - a;
        for (let c = 0; c < 3; c++) d[k * 4 + c] = R[a][c] + (R[a + 1][c] - R[a][c]) * m;
        d[k * 4 + 3] = 225 * Math.min(1, (w[k] - 0.06) * 1.5); continue;
      }
      const b = band(v); if (b < 0) continue;
      const c = R[Math.floor(b / sub)], r = i < n - 1 ? band(f[k + 1]) : b, u = j < n - 1 ? band(f[k + n]) : b;
      const edge = r !== b || u !== b, o = k * 4;
      if (edge) { d[o] = 54; d[o + 1] = 39; d[o + 2] = 26; d[o + 3] = 165; }
      else { d[o] = c[0]; d[o + 1] = c[1]; d[o + 2] = c[2]; d[o + 3] = b === 0 ? 150 : 222; }
    }
    return { data: await bitmap(premul(d), n) };
  });

  // ---------- antique base style ----------
  const DEM = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png';
  // Safari’s background workers cannot read images when the page is opened from a folder, so contours are worked out on the page itself there
  const folderSafari = location.protocol === 'file:' && /Apple/.test(navigator.vendor);
  const demSource = new mlcontour.DemSource({ url: DEM, encoding: 'terrarium', maxzoom: 12, worker: !folderSafari });
  demSource.setupMaplibre(maplibregl);
  const tiles = p => `${p}://${field.version}/{z}/{x}/{y}`;
  const z = (...a) => ['interpolate', ['linear'], ['zoom'], ...a];

  function graticule() {
    const L = [];
    for (let lo = -180; lo <= -50; lo += 5) L.push(Array.from({ length: 60 }, (_, i) => [lo, 14 + i]));
    for (let la = 15; la <= 75; la += 5) L.push(Array.from({ length: 131 }, (_, i) => [-180 + i, la]));
    return { type: 'Feature', properties: {}, geometry: { type: 'MultiLineString', coordinates: L } };
  }
  /** Elevation tints for the height layer: [from, in feet; colour]. Every edge sits on a contour line. */
  const BANDS = S.BANDS = [[0, '#c3c596'], [1000, '#d6cf9c'], [2000, '#e6d698'], [3000, '#e5c581'], [4000, '#dbaa67'], [6000, '#c98c52'], [8000, '#b06f47'], [10000, '#8f5541'], [12000, '#cdbfb2'], [14000, '#fbf7ee']];
  const steps = () => { const o = ['interpolate', ['linear'], ['elevation'], -2, 'rgba(195,197,150,0)', 0, BANDS[0][1]]; for (let i = 1; i < BANDS.length; i++) { const m = BANDS[i][0] / 3.28084; o.push(m - 0.5, BANDS[i - 1][1], m + 0.5, BANDS[i][1]); } return o; };
  const empty = { type: 'FeatureCollection', features: [] };
  const style = () => ({
    version: 8,
    sky: { 'sky-color': '#d9c79d', 'horizon-color': '#eadcb8', 'fog-color': '#e6d6b0', 'fog-ground-blend': 0.75, 'horizon-fog-blend': 0.7, 'sky-horizon-blend': 0.8, 'atmosphere-blend': 0 },
    light: { anchor: 'map', color: '#fff3d6', intensity: 0.4 },
    sources: {
      base: { type: 'vector', url: 'https://tiles.openfreemap.org/planet' },
      shade: { type: 'raster-dem', tiles: [demSource.sharedDemProtocolUrl], tileSize: 256, maxzoom: 12, encoding: 'terrarium', attribution: 'Terrain: Mapzen / AWS' },
      real: { type: 'raster-dem', tiles: [demSource.sharedDemProtocolUrl], tileSize: 256, maxzoom: 12, encoding: 'terrarium' },
      mound: { type: 'raster-dem', tiles: [tiles('mound')], tileSize: 512, maxzoom: 9, encoding: 'terrarium' },
      tint: { type: 'raster', tiles: [tiles('tint')], tileSize: 512, maxzoom: 9 },
      contours: { type: 'vector', maxzoom: 14, tiles: [demSource.contourProtocolUrl({ multiplier: 3.28084, thresholds: { 2: [1000, 5000], 8: [500, 2500], 10: [200, 1000], 13: [100, 500] }, elevationKey: 'ele', levelKey: 'level', contourLayer: 'contours' })] },
      trailnames: { type: 'geojson', data: empty }, grid: { type: 'geojson', data: graticule() }, rings: { type: 'geojson', data: empty }, ringlab: { type: 'geojson', data: empty },
      resorts: { type: 'geojson', data: empty, attribution: 'Ski areas: OpenSkiMap · Weather: Open-Meteo · Depths: NOAA, USDA' }
    },
    layers: [
      { id: 'land', type: 'background', paint: { 'background-color': '#eadbb5' } },
      { id: 'wood', type: 'fill', source: 'base', 'source-layer': 'landcover', filter: ['==', ['get', 'class'], 'wood'], paint: { 'fill-color': '#b9b183', 'fill-opacity': z(5, 0.15, 10, 0.35) } },
      { id: 'park', type: 'fill', source: 'base', 'source-layer': 'park', minzoom: 5, paint: { 'fill-color': '#aeb07c', 'fill-opacity': 0.2 } },
      { id: 'relief', type: 'color-relief', source: 'shade', layout: { visibility: 'none' }, paint: { 'color-relief-opacity': 0.78, 'color-relief-color': steps() } },
      { id: 'hills', type: 'hillshade', source: 'shade', paint: { 'hillshade-exaggeration': z(3, 0.62, 7, 0.5, 12, 0.4), 'hillshade-shadow-color': '#5a3c22', 'hillshade-highlight-color': '#fff6de', 'hillshade-accent-color': '#8a6338', 'hillshade-illumination-direction': 315 } },
      { id: 'water', type: 'fill', source: 'base', 'source-layer': 'water', paint: { 'fill-color': '#a5bab0', 'fill-outline-color': '#5d7069' } },
      { id: 'shore', type: 'line', source: 'base', 'source-layer': 'water', paint: { 'line-color': '#53665f', 'line-width': z(3, 0.6, 8, 1.2) } },
      { id: 'river', type: 'line', source: 'base', 'source-layer': 'waterway', paint: { 'line-color': '#6f8b85', 'line-width': z(4, 0.4, 12, 1.8), 'line-opacity': 0.8 } },
      { id: 'contour', type: 'line', source: 'contours', 'source-layer': 'contours', minzoom: 2, filter: ['>', ['get', 'ele'], 0], layout: { visibility: 'none' }, paint: { 'line-color': '#4a2814', 'line-opacity': z(3, 0.55, 8, 0.75), 'line-width': ['interpolate', ['linear'], ['zoom'], 3, ['match', ['get', 'level'], 1, 0.9, 0.5], 8, ['match', ['get', 'level'], 1, 1.9, 0.8]] } },
      { id: 'grid', type: 'line', source: 'grid', paint: { 'line-color': '#6b543d', 'line-width': 0.5, 'line-opacity': 0.35 } },
      { id: 'road', type: 'line', source: 'base', 'source-layer': 'transportation', minzoom: 6, filter: ['match', ['get', 'class'], ['motorway', 'trunk', 'primary'], true, false], paint: { 'line-color': '#94533a', 'line-width': z(6, 0.5, 12, 2), 'line-opacity': 0.65 } },
      { id: 'road2', type: 'line', source: 'base', 'source-layer': 'transportation', minzoom: 10, filter: ['match', ['get', 'class'], ['secondary', 'tertiary', 'minor'], true, false], paint: { 'line-color': '#94704a', 'line-width': 0.8, 'line-opacity': 0.6 } },
      { id: 'state', type: 'line', source: 'base', 'source-layer': 'boundary', filter: ['all', ['==', ['get', 'admin_level'], 4], ['!=', ['get', 'maritime'], 1]], paint: { 'line-color': '#5b4330', 'line-width': z(3, 0.7, 8, 1.5), 'line-dasharray': [4, 2, 1, 2] } },
      { id: 'nationwash', type: 'line', source: 'base', 'source-layer': 'boundary', filter: ['all', ['==', ['get', 'admin_level'], 2], ['!=', ['get', 'maritime'], 1]], paint: { 'line-color': '#b0523c', 'line-width': 7, 'line-opacity': 0.25 } },
      { id: 'nation', type: 'line', source: 'base', 'source-layer': 'boundary', filter: ['all', ['==', ['get', 'admin_level'], 2], ['!=', ['get', 'maritime'], 1]], paint: { 'line-color': '#5b2a1c', 'line-width': 1.4 } },
      { id: 'tint', type: 'raster', source: 'tint', paint: { 'raster-opacity': z(9, 0.92, 10.2, 0), 'raster-fade-duration': 120 } },
      { id: 'rings', type: 'line', source: 'rings', paint: { 'line-color': '#8c2f22', 'line-width': ['get', 'w'], 'line-opacity': 0.75, 'line-dasharray': [3, 2] } },
      { id: 'ringlab', type: 'symbol', source: 'ringlab', layout: { 'text-field': ['get', 't'], 'text-font': FELL, 'text-size': 13, 'text-allow-overlap': false }, paint: { 'text-color': '#8c2f22', 'text-halo-color': '#efe2c0', 'text-halo-width': 1.6 } },
      { id: 'statename', type: 'symbol', source: 'base', 'source-layer': 'place', minzoom: 2.9, maxzoom: 8, filter: ['==', ['get', 'class'], 'state'], layout: { 'text-field': ['coalesce', ['get', 'name:en'], ['get', 'name']], 'text-font': CAPS, 'text-size': z(2.9, 9.5, 3.5, 11, 7, 22), 'text-letter-spacing': 0.14, 'text-max-width': 7 }, paint: { 'text-color': '#6d5338', 'text-halo-color': 'rgba(236,222,186,.85)', 'text-halo-width': 1.3 } },
      { id: 'city', type: 'symbol', source: 'base', 'source-layer': 'place', minzoom: 5, filter: ['match', ['get', 'class'], ['city', 'town'], true, false], layout: { 'text-field': ['coalesce', ['get', 'name:en'], ['get', 'name']], 'text-font': FELL, 'text-size': z(5, 12, 11, 17), 'symbol-sort-key': ['get', 'rank'] }, paint: { 'text-color': '#4a3725', 'text-halo-color': '#ecdeba', 'text-halo-width': 1.4 } },
      { id: 'peak', type: 'symbol', source: 'base', 'source-layer': 'mountain_peak', minzoom: 9, filter: ['has', 'ele_ft'], layout: { visibility: 'none', 'text-field': ['concat', '▲ ', ['coalesce', ['get', 'name:en'], ['get', 'name'], ''], '\n', ['to-string', ['get', 'ele_ft']], ' ft'], 'text-font': FELL, 'text-size': 13 }, paint: { 'text-color': '#3c5a78', 'text-halo-color': '#f6ecd3', 'text-halo-width': 1.7 } },
      { id: 'contourlab', type: 'symbol', source: 'contours', 'source-layer': 'contours', minzoom: 7, filter: ['all', ['>', ['get', 'ele'], 0], ['==', ['get', 'level'], 1]], layout: { visibility: 'none', 'symbol-placement': 'line', 'symbol-spacing': 240, 'text-max-angle': 60, 'text-field': ['concat', ['number-format', ['get', 'ele'], {}], ' ft'], 'text-font': FELL, 'text-size': 12.5, 'text-padding': 4 }, paint: { 'text-color': '#5a3420', 'text-halo-color': '#ecdcb4', 'text-halo-width': 1.5 } },
      { id: 'trailnames', type: 'symbol', source: 'trailnames', minzoom: 11,
        layout: { 'text-field': ['get', 'n'], 'text-font': ['case', ['==', ['get', 'lift'], 1], ['literal', FELL], ['literal', ALG]], 'text-size': z(11.3, 11.5, 14, 15), 'symbol-sort-key': ['get', 'rank'], 'text-padding': 5, 'text-max-width': 12, 'text-variable-anchor': ['center', 'top', 'bottom'], 'text-letter-spacing': 0.02 },
        paint: { 'text-color': ['get', 'c'], 'text-halo-color': '#fffaf0', 'text-halo-width': 2 } },
      { id: 'resort', type: 'symbol', source: 'resorts',
        layout: { 'icon-image': ['get', 'icon'], 'icon-size': ['interpolate', ['linear'], ['zoom'], 3.6, ['*', ['get', 'size'], 0.72], 5.6, ['get', 'size']], 'icon-allow-overlap': true, 'icon-anchor': 'bottom', 'symbol-sort-key': ['get', 'rank'],
          'text-field': ['step', ['zoom'], ['get', 'short'], 5.6, ['format', ['get', 'name'], { 'font-scale': 1 }, '\n', {}, ['get', 'val'], { 'font-scale': 0.95 }]],
          'text-font': ALG, 'text-size': z(3, 13, 8, 16), 'text-offset': [0, 0.15], 'text-anchor': 'top', 'text-optional': true, 'text-padding': 3, 'text-max-width': 9, 'text-line-height': 1.05 },
        paint: { 'text-color': '#2a1b10', 'text-halo-color': '#f6ecd3', 'text-halo-width': 1.8, 'icon-opacity': ['get', 'op'], 'text-opacity': ['get', 'op'] } }
    ]
  });

  // ---------- map pins, drawn in ink ----------
  function pin(color, ikon) {
    const s = 2, c = document.createElement('canvas'); c.width = 22 * s; c.height = 20 * s; const g = c.getContext('2d'); g.scale(s, s);
    g.lineJoin = 'round'; g.beginPath(); g.moveTo(2, 18.5); g.lineTo(11, 2.5); g.lineTo(20, 18.5); g.closePath();
    g.fillStyle = color; g.fill(); g.lineWidth = 1.7; g.strokeStyle = '#2a1b10'; g.stroke();
    g.beginPath(); g.moveTo(11, 2.5); g.lineTo(7.2, 9.3); g.lineTo(9.6, 8.3); g.lineTo(11, 10.2); g.lineTo(12.8, 8.2); g.lineTo(14.8, 9.3); g.closePath(); g.fillStyle = '#fffaf0'; g.fill(); g.lineWidth = 0.8; g.stroke();
    if (ikon) { g.beginPath(); g.arc(11, 14.6, 2.1, 0, 7); g.fillStyle = '#fffaf0'; g.fill(); g.lineWidth = 0.9; g.stroke(); }
    return { img: g.getImageData(0, 0, c.width, c.height), ratio: s };
  }
  S.addPins = colors => colors.forEach((c, i) => [0, 1].forEach(k => { const p = pin(c, k), id = `p-${c}-${k}`; if (!S.map.hasImage(id)) S.map.addImage(id, p.img, { pixelRatio: p.ratio }); }));

  // ---------- height control ----------
  const mpp = zm => 78271.5 * Math.cos(40 * Math.PI / 180) / 2 ** zm;
  function exaggeration(at, src) {
    const zm = at == null ? S.map.getZoom() : at, grow = at == null ? S.grow : 1;
    if ((src || S.src) === 'real') return (raised() ? Math.min(115, Math.max(2.1, 2.4 * 2 ** ((10.5 - zm) * 0.8))) : 1.6) * grow;
    return (S.mode === 'heat' ? 40 : zm < 5 ? 155 : zm < 6 ? 155 - 20 * (zm - 5) : 135) * mpp(zm) / TOP * grow;
  }
  function applyTerrain() {
    const m = S.map; if (!m || !m.isStyleLoaded && !m.style) return;
    const want = raised() || m.getZoom() >= 9.6 ? 'real' : 'mound';
    if (S.src !== want || !m.terrain) { S.src = want; m.setTerrain({ source: want, exaggeration: exaggeration() });
      if (!S.flying) m.setCenterClampedToGround(want === 'real'); S.onSource && S.onSource(want); }
    else { m.terrain.exaggeration = m.terrain.options.exaggeration = exaggeration(); m.triggerRepaint(); }
  }
  /** Fly with an explicit target height, so stretched terrain never pulls the camera off its mark. */
  S.fly = function (o, ground) {
    const m = S.map, src = raised() || o.zoom >= 9.6 ? 'real' : 'mound', id = S.flying = (S.flying || 0) + 1;
    const from = m.getCenterElevation(), to = src === 'real' ? (ground || 0) * exaggeration(o.zoom, src) : 0, t0 = performance.now();
    // MapLibre's own flight eases to the ground height of the *current* stretch; ours changes with zoom.
    const lift = () => { const k = Math.min(1, (performance.now() - t0) / (o.duration || 1)); m.transform.setElevation(from + (to - from) * k * k * (3 - 2 * k)); };
    m.stop(); m.setCenterClampedToGround(false);
    m.on('move', lift);
    m.flyTo(o);
    m.once('moveend', () => { m.off('move', lift); if (S.flying !== id) return; m.transform.setElevation(to); S.flying = 0;
      // rising ground can back the zoom off at the end of a flight: land where we were asked to, unless someone took over
      if (performance.now() - t0 >= (o.duration || 1) * 0.98 && Math.abs(m.getZoom() - o.zoom) > 0.02) m.jumpTo({ center: o.center, zoom: o.zoom, pitch: o.pitch == null ? m.getPitch() : o.pitch, bearing: o.bearing == null ? m.getBearing() : o.bearing, padding: o.padding, elevation: to });
      m.setCenterClampedToGround(S.src === 'real'); m.triggerRepaint(); });
  };
  const kmFor = zm => field.heat ? (zm < 4.6 ? 62 : zm < 5.8 ? 40 : zm < 7 ? 24 : 13) : zm < 4.6 ? 58 : zm < 5.6 ? 30 : zm < 6.6 ? 19 : zm < 7.6 ? 11 : 6.5;
  function retile() {
    field.version++;
    S.map.getSource('mound').setTiles([tiles('mound')]);
    S.map.getSource('tint').setTiles([tiles('tint')]);
  }
  function growIn() {
    if (matchMedia('(prefers-reduced-motion:reduce)').matches || document.hidden) { S.grow = 1; return applyTerrain(); }
    const t0 = performance.now(); cancelAnimationFrame(S.raf);
    (function f(t) { const k = Math.min(1, Math.max(0, (t - t0) / 900)); S.grow = 1 - (1 - k) ** 3; applyTerrain(); if (k < 1) S.raf = requestAnimationFrame(f); })(t0);
  }

  /** pts: [{lon,lat,v 0..1}], ramp: [[r,g,b]], mode: mound | heat | topo | plain */
  S.setField = function (pts, ramp, mode, animate) {
    const changed = mode !== S.mode; S.mode = mode; field.heat = mode === 'heat'; field.ramp = ramp;
    field.pts = pts.filter(p => p.v > 0.004).map(p => ({ x: mx(p.lon), y: my(p.lat), lat: p.lat, v: Math.min(1, p.v) }));
    field.km = kmFor(S.map.getZoom());
    const topo = raised(), vis = (id, on) => S.map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none');
    if (changed || animate) { vis('tint', !topo); vis('relief', mode === 'topo'); vis('contour', topo); vis('contourlab', topo); vis('peak', topo);
      S.map.setPaintProperty('peak', 'text-color', mode === 'topo' ? '#3c5a78' : '#5a4632');     // blue names belong to Mountain heights only
      // ink-blue labels on the brown height map only
      const ink = mode === 'topo' ? ['#173a63', '#fbf3dd', 2.2] : ['#2a1b10', '#f6ecd3', 1.8];
      ['text-color', 'text-halo-color', 'text-halo-width'].forEach((p, i) => S.map.setPaintProperty('resort', p, ink[i])); }
    if (!topo) retile();
    if (animate) growIn(); else applyTerrain();
  };

  S.create = async function (opts) {
    await Promise.race([Promise.all([...FELL.slice(0, 1), ...CAPS.slice(0, 1), ...ALG.slice(0, 1)].map(f => document.fonts.load(`24px "${f}"`))), new Promise(r => setTimeout(r, 3500))]);
    const map = S.map = new maplibregl.Map(Object.assign({ container: 'map', style: style(), maxPitch: 80, minZoom: 2, maxZoom: 14.5, attributionControl: false, centerClampedToGround: false, canvasContextAttributes: { antialias: true } }, opts));
    map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), 'bottom-left');
    map.addControl(new maplibregl.AttributionControl({ compact: true }), 'bottom-left');
    map.addControl(new maplibregl.ScaleControl({ unit: 'imperial' }), 'bottom-left');
    await new Promise(r => map.once('load', r));
    document.querySelector('.maplibregl-ctrl-attrib').classList.remove('maplibregl-compact-show');
    map.on('zoom', applyTerrain);
    map.on('zoomend', () => { const k = kmFor(map.getZoom()); if (k !== field.km && !raised()) { field.km = k; retile(); } });
    return map;
  };
})();
