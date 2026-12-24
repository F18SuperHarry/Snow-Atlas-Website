/* Close-up 3D mountains. Nothing here loads until the map is zoomed in on a ski area, and everything is
 * released again on the way out, so the wide map stays light. Each mountain's file in data/m holds its mapped
 * trails, lifts and satellite tree cover; the ground shape comes from the same terrain tiles as the map. */
(function () {
  'use strict';
  const IN = 11.3, OUT = 10.9, N = 321, EARTH = 40075016.7;
  const K = window.Mountain3D = { on: true, active: null, ready: false, onchange: null };
  const COLOR = K.COLOR = ['#3f7d3a', '#2a62a8', '#1c1714', '#a32a1c'], NONE = '#8a7355', LIFT = K.LIFT = '#6f3f7d';     // easy, intermediate, advanced, expert
  const small = () => innerWidth < 900;
  const mx = lon => (lon + 180) / 360, my = lat => { const s = Math.sin(lat * Math.PI / 180); return 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI); };
  const lonOf = x => x * 360 - 180, latOf = y => Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * 180 / Math.PI;
  const rgb = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16) / 255);
  let map, gl, prog, G = null, token = 0, snow = null;
  const files = new Map(), waiting = {};

  // ---------- loading ----------
  window.MODEL = (i, d) => { files.set(i, d); if (waiting[i]) waiting[i](d); };
  function file(i) {
    if (files.has(i)) return Promise.resolve(files.get(i));
    return new Promise((ok, no) => { waiting[i] = ok; const s = document.createElement('script'); s.src = `data/m/${i}.js?v=1`; s.onerror = () => no(new Error('no model')); s.onload = () => s.remove(); document.head.append(s); });
  }
  const undelta = a => { const o = [[a[0] / 4095, a[1] / 4095]]; let x = a[0], y = a[1]; for (let k = 2; k < a.length; k += 2) { x += a[k]; y += a[k + 1]; o.push([x / 4095, y / 4095]); } return o; };
  const canvas = (w, h) => { const c = document.createElement('canvas'); c.width = w; c.height = h || w; return c; };

  /** Heights in metres on an n x n grid over the box, from terrarium tiles. */
  async function heights(b, n) {
    const w = b.x1 - b.x0, z = w * 2 ** 14 <= 2.6 ? 14 : w * 2 ** 13 <= 3 ? 13 : 12, s = 2 ** z, X0 = Math.floor(b.x0 * s - .01), X1 = Math.floor(b.x1 * s + .01), Y0 = Math.floor(b.y0 * s - .01), Y1 = Math.floor(b.y1 * s + .01);
    const cols = X1 - X0 + 1, rows = Y1 - Y0 + 1, W = cols * 256, H = rows * 256, all = new Float32Array(W * H), jobs = [];
    for (let ty = Y0; ty <= Y1; ty++) for (let tx = X0; tx <= X1; tx++) jobs.push((async () => {
      const r = await fetch(`https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${tx}/${ty}.png`); if (!r.ok) throw new Error('terrain ' + r.status);
      const bmp = await createImageBitmap(await r.blob(), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' }), c = canvas(256), g = c.getContext('2d', { willReadFrequently: true });
      g.drawImage(bmp, 0, 0); const d = g.getImageData(0, 0, 256, 256).data, ox = (tx - X0) * 256, oy = (ty - Y0) * 256;
      for (let j = 0; j < 256; j++) for (let i = 0; i < 256; i++) { const o = (j * 256 + i) * 4; all[(oy + j) * W + ox + i] = d[o] * 256 + d[o + 1] + d[o + 2] / 256 - 32768; }
    })());
    await Promise.all(jobs);
    const out = new Float32Array(n * n);
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const px = Math.min(W - 1.01, Math.max(0, ((b.x0 + (b.x1 - b.x0) * i / (n - 1)) * s - X0) * 256 - .5)), py = Math.min(H - 1.01, Math.max(0, ((b.y0 + (b.y1 - b.y0) * j / (n - 1)) * s - Y0) * 256 - .5));
      const a = Math.floor(px), c = Math.floor(py), u = px - a, v = py - c, o = c * W + a;
      out[j * n + i] = (all[o] * (1 - u) + all[o + 1] * u) * (1 - v) + (all[o + W] * (1 - u) + all[o + W + 1] * u) * v;
    }
    return out;
  }

  async function build(i) {
    const d = await file(i), [w, s, e, n] = d.b, b = { x0: mx(w), x1: mx(e), y0: my(n), y1: my(s) }, lat = (s + n) / 2;
    const metre = 1 / (EARTH * Math.cos(lat * Math.PI / 180)), size = (b.x1 - b.x0) / metre;      // metres across
    const H = await heights(b, N), at = (u, v) => { const x = Math.min(N - 1.001, Math.max(0, u * (N - 1))), y = Math.min(N - 1.001, Math.max(0, v * (N - 1))), a = x | 0, c = y | 0, p = x - a, q = y - c, o = c * N + a; return (H[o] * (1 - p) + H[o + 1] * p) * (1 - q) + (H[o + N] * (1 - p) + H[o + N + 1] * p) * q; };
    const img = new Image(); img.src = 'data:image/png;base64,' + d.t; await img.decode();
    const c0 = canvas(256), g0 = c0.getContext('2d', { willReadFrequently: true }); g0.drawImage(img, 0, 0); const cov = g0.getImageData(0, 0, 256, 256).data;

    // cover map: red = trees, green = trail, blue = water
    const T = small() ? 1024 : 2048, soft = canvas(256), sg = soft.getContext('2d'), id = sg.createImageData(256, 256);
    for (let k = 0; k < 65536; k++) { const v = cov[k * 4]; id.data[k * 4] = v > 40 && v < 120 ? 255 : v >= 120 && v < 200 ? 70 : 0; id.data[k * 4 + 2] = v >= 200 ? 255 : 0; id.data[k * 4 + 3] = 255; }
    sg.putImageData(id, 0, 0);
    const mc = canvas(T), m = mc.getContext('2d'); m.imageSmoothingEnabled = true; m.drawImage(soft, 0, 0, T, T);
    const runs = d.r.map(([dif, name, fl, pts]) => ({ dif, name, lit: fl & 1, glade: fl & 2, area: fl & 4, p: undelta(pts) }));
    m.lineCap = m.lineJoin = 'round';
    for (const r of runs) {
      if (r.glade) continue;
      m.beginPath(); r.p.forEach(([u, v], k) => m[k ? 'lineTo' : 'moveTo'](u * T, v * T));
      m.strokeStyle = m.fillStyle = 'rgb(0,255,0)'; m.lineWidth = Math.max(2, 38 / size * T);
      if (r.area) { m.closePath(); m.fill(); } else m.stroke();
    }

    // ground mesh: height and slope per point; position comes from the vertex number
    const V = new Float32Array(N * N * 3), cell = size / (N - 1);
    for (let j = 0; j < N; j++) for (let a = 0; a < N; a++) { const o = j * N + a, l = H[a ? o - 1 : o], r = H[a < N - 1 ? o + 1 : o], t = H[j ? o - N : o], q = H[j < N - 1 ? o + N : o]; V[o * 3] = H[o]; V[o * 3 + 1] = (r - l) / (2 * cell); V[o * 3 + 2] = (q - t) / (2 * cell); }
    const I = new Uint32Array((N - 1) * (N - 1) * 6); let k = 0;
    for (let j = 0; j < N - 1; j++) for (let a = 0; a < N - 1; a++) { const o = j * N + a; I[k++] = o; I[k++] = o + N; I[k++] = o + 1; I[k++] = o + 1; I[k++] = o + N; I[k++] = o + N + 1; }

    // trees stand where satellites see forest, and never on a trail
    const mask = m.getImageData(0, 0, T, T).data, step = small() ? 90 : 150, trees = [], east = w > -100;
    let seed = i * 7919 + 17; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let j = 0; j < step; j++) for (let a = 0; a < step; a++) {
      const u = (a + rnd()) / step, v = (j + rnd()) / step, o = (Math.min(T - 1, v * T | 0) * T + Math.min(T - 1, u * T | 0)) * 4, r1 = rnd(), r2 = rnd();
      const edge = Math.hypot(u - .5, v - .5); if (edge > .47 || mask[o + 1] > 60 || mask[o + 2] > 90 || mask[o] / 255 < .35 + r1 * .4) continue;
      trees.push(u, v, at(u, v), (.75 + r2 * .55) * (east ? 1 : 1.12), east && rnd() < .55 ? 1 : 0);
    }

    // trails and lifts as lines: a, b (u, v, height), colour, width
    const L = [], seg = (p, q, c, wd) => L.push(p[0], p[1], p[2], q[0], q[1], q[2], c[0], c[1], c[2], wd);
    for (const r of runs) {
      const c = rgb(COLOR[r.dif] || NONE), P = [], gap = 22 / size;
      const pts = r.area ? r.p : r.p;
      for (let q = 0; q < pts.length; q++) { if (q) { const [x0, y0] = pts[q - 1], [x1, y1] = pts[q], len = Math.hypot(x1 - x0, y1 - y0), parts = Math.max(1, Math.ceil(len / gap)); for (let h = 1; h <= parts; h++) P.push([x0 + (x1 - x0) * h / parts, y0 + (y1 - y0) * h / parts]); } else P.push(pts[0]); }
      for (let q = 1; q < P.length; q++) { if (r.glade && q % 3 === 0) continue; seg([...P[q - 1], at(...P[q - 1]) + 3], [...P[q], at(...P[q]) + 3], c, r.area ? .55 : 1); }
    }
    const ink = rgb(LIFT);
    for (const [type, , , raw] of d.l) {
      const p = undelta(raw), up = type === 'S' ? 4 : 16; let total = 0; const cum = [0];
      for (let q = 1; q < p.length; q++) cum.push(total += Math.hypot(p[q][0] - p[q - 1][0], p[q][1] - p[q - 1][1]));
      const along = t => { const x = t * total; let q = 1; while (q < p.length - 1 && cum[q] < x) q++; const f = (x - cum[q - 1]) / Math.max(1e-9, cum[q] - cum[q - 1]); return [p[q - 1][0] + (p[q][0] - p[q - 1][0]) * f, p[q - 1][1] + (p[q][1] - p[q - 1][1]) * f]; };
      const n2 = Math.max(1, Math.round(total * size / (type === 'S' ? 60 : 110))); let prev = null;
      for (let q = 0; q <= n2; q++) { const c = along(q / n2), g = at(...c), top = [...c, g + up]; seg([...c, g], top, ink, .7); if (prev) seg(prev, top, ink, type === 'S' ? .4 : .65); prev = top; }
    }
    return { i, d, b, lat, metre, size, V, I, mc, trees: new Float32Array(trees), lines: new Float32Array(L), runs };
  }

  // ---------- drawing ----------
  /* Depth is nudged toward the eye by `pull` so the model wins over the coarser map terrain beneath it, while
   * nearer ridges still hide it. */
  const HEAD = `#version 300 es
  precision highp float; uniform mat4 M; uniform vec2 AB; uniform float ex, pull;
  vec4 place(vec3 p){ vec4 c = M * vec4(p.xy, p.z * ex, 1.); float w = max(c.w - pull, c.w * .2); c.z = c.w * (AB.x + AB.y / w); return c; }`;
  const GROUND_V = HEAD + `
  layout(location=0) in float h; layout(location=1) in vec2 g; out vec2 uv; out vec2 sl; out float ht;
  void main(){ uv = vec2(float(gl_VertexID % ${N}), float(gl_VertexID / ${N})) / ${N - 1}.; sl = g; ht = h; gl_Position = place(vec3(uv, h)); }`;
  const GROUND_F = `#version 300 es
  precision highp float; in vec2 uv; in vec2 sl; in float ht; out vec4 o;
  uniform sampler2D cover; uniform vec3 open, woods, trail; uniform vec2 span; uniform float ex, size, dust;
  float hash(vec2 p){ p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
  float noise(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3.-2.*f); return mix(mix(hash(i), hash(i+vec2(1,0)), f.x), mix(hash(i+vec2(0,1)), hash(i+vec2(1,1)), f.x), f.y); }
  float band(vec3 v, float f){ return f < .5 ? mix(v.x, v.y, f * 2.) : mix(v.y, v.z, f * 2. - 1.); }
  void main(){
    float r = length(uv - .5), a = 1. - smoothstep(.43, .5, r); if (a <= 0.) discard;
    vec3 c = texture(cover, uv).rgb; float f = clamp((ht - span.x) / max(1., span.y - span.x), 0., 1.), steep = length(sl);
    vec2 q = uv * size; float n = .55 * noise(q / 46.) + .3 * noise(q / 17.) + .15 * noise(q / 7.);
    n = clamp((n - .5) * 1.7 + .5, 0., 1.);
    float tr = smoothstep(.3, .6, c.g), wd = smoothstep(.25, .75, c.r) * (1. - tr);
    float amount = mix(mix(band(open, f) * (1. - .35 * smoothstep(.9, 1.5, steep)), band(woods, f), wd), band(trail, f), tr);
    float s = smoothstep(n - .06, n + .06, amount * 1.12 - .06);
    vec3 dirt = mix(vec3(.80,.67,.46), vec3(.67,.55,.39), noise(q / 30.)); dirt = mix(dirt, vec3(.62,.57,.50), smoothstep(.7, 1.2, steep)); dirt = mix(dirt, vec3(.60,.50,.35), wd * .6);
    vec3 white = mix(vec3(.985,.975,.945), vec3(1.), tr);
    vec3 col = mix(dirt, white, s); col = mix(col, vec3(.47,.50,.36), wd * .3);
    vec3 N3 = normalize(vec3(-sl.x * ex, -sl.y * ex, 1.)); float l = dot(N3, normalize(vec3(-.55, -.55, .62)));
    float shade = clamp(.52 + .62 * l, .3, 1.12);
    col *= mix(vec3(.60,.66,.80), vec3(1.03,1.,.95), smoothstep(.35, 1., shade)) * mix(.84, 1., shade);
    col = mix(col, vec3(.60,.70,.69), smoothstep(.4, .7, c.b) * (1. - .75 * band(open, f)));
    o = vec4(col * a, a);
  }`;
  const TREE_V = HEAD + `
  layout(location=0) in vec4 p; layout(location=1) in vec4 t; layout(location=2) in float kind; uniform float size; out vec3 col; uniform float dust;
  void main(){
    float tall = 30. * t.w, wide = (kind > .5 ? 10.5 : 9.) * t.w; vec3 q = p.xyz; if (kind > .5) q.z = .12 + q.z * .8;
    vec3 at = vec3(t.xy + q.xy * wide / size, t.z + q.z * tall);
    float lit = .82 + .30 * dot(normalize(p.xy + 1e-4), normalize(vec2(-.7,-.7)));
    float v = fract(sin(dot(t.xy, vec2(127.1, 311.7))) * 43758.5);
    vec3 base = kind > .5 ? mix(vec3(.58,.48,.37), vec3(.68,.58,.45), v) : mix(vec3(.31,.41,.27), vec3(.42,.50,.33), v);
    col = mix(base, vec3(.95,.95,.93), dust * (.25 + .6 * q.z)) * lit; gl_Position = place(at);
  }`;
  const TREE_F = `#version 300 es
  precision mediump float; in vec3 col; out vec4 o; void main(){ o = vec4(col, 1.); }`;
  const LINE_V = HEAD + `
  layout(location=0) in vec2 q; layout(location=1) in vec3 a; layout(location=2) in vec3 b; layout(location=3) in vec4 cw; uniform vec2 view; uniform float width, halo; out vec3 col; out float side;
  void main(){
    vec4 A = place(a), B = place(b); if (A.w < 1e-6 || B.w < 1e-6 || distance(a.xy, vec2(.5)) > .47) { gl_Position = vec4(2.,2.,2.,1.); return; }
    vec2 d = (B.xy / B.w - A.xy / A.w) * view; float len = length(d); d = len < 1e-4 ? vec2(1.,0.) : d / len; vec2 n = vec2(-d.y, d.x);
    float w = width * cw.w + halo; vec4 P = mix(A, B, q.x); P.xy += (n * q.y + d * (q.x * 2. - 1.) * .5) * w / view * P.w; gl_Position = P;
    col = halo > 0. ? vec3(.985,.96,.88) : cw.rgb; side = q.y;
  }`;
  const LINE_F = `#version 300 es
  precision highp float; in vec3 col; in float side; uniform float halo; out vec4 o;
  void main(){ float a = (1. - smoothstep(.72, 1., abs(side))) * (halo > 0. ? .8 : 1.); o = vec4(col * a, a); }`;

  function program(v, f) {
    const p = gl.createProgram(); for (const [t, s] of [[gl.VERTEX_SHADER, v], [gl.FRAGMENT_SHADER, f]]) { const h = gl.createShader(t); gl.shaderSource(h, s); gl.compileShader(h); if (!gl.getShaderParameter(h, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(h)); gl.attachShader(p, h); }
    gl.linkProgram(p); if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
    const u = {}, n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); for (let i = 0; i < n; i++) { const a = gl.getActiveUniform(p, i); u[a.name] = gl.getUniformLocation(p, a.name); }
    return { p, u };
  }
  function buffer(kind, data) { const b = gl.createBuffer(); gl.bindBuffer(kind, b); gl.bufferData(kind, data, gl.STATIC_DRAW); return b; }
  function attr(loc, n, stride, off, div) { gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, n, gl.FLOAT, false, stride * 4, off * 4); gl.vertexAttribDivisor(loc, div || 0); }
  function upload(m) {
    if (!prog) prog = { ground: program(GROUND_V, GROUND_F), tree: program(TREE_V, TREE_F), line: program(LINE_V, LINE_F) };
    const g = { bufs: [], vaos: [], m }, vao = () => { const v = gl.createVertexArray(); gl.bindVertexArray(v); g.vaos.push(v); return v; }, buf = (k, d) => { const b = buffer(k, d); g.bufs.push(b); return b; };
    g.ground = vao(); buf(gl.ARRAY_BUFFER, m.V); attr(0, 1, 3, 0); attr(1, 2, 3, 1); buf(gl.ELEMENT_ARRAY_BUFFER, m.I); g.count = m.I.length;
    const cone = [], S = 5; for (let k = 0; k < S; k++) { const a = k / S * 6.2832, c = (k + 1) / S * 6.2832; cone.push(Math.cos(a), Math.sin(a), 0, 0, Math.cos(c), Math.sin(c), 0, 0, 0, 0, 1, 0); }
    g.tree = vao(); buf(gl.ARRAY_BUFFER, new Float32Array(cone)); attr(0, 4, 4, 0); buf(gl.ARRAY_BUFFER, m.trees); attr(1, 4, 5, 0, 1); attr(2, 1, 5, 4, 1); g.coneN = S * 3; g.treeN = m.trees.length / 5;
    g.line = vao(); buf(gl.ARRAY_BUFFER, new Float32Array([0, -1, 1, -1, 0, 1, 1, 1])); attr(0, 2, 2, 0); buf(gl.ARRAY_BUFFER, m.lines); attr(1, 3, 10, 0, 1); attr(2, 3, 10, 3, 1); attr(3, 4, 10, 6, 1); g.lineN = m.lines.length / 10;
    gl.bindVertexArray(null);
    g.tex = gl.createTexture(); gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, g.tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false); gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, m.mc); gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR); for (const k of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, k, gl.CLAMP_TO_EDGE);
    m.V = m.I = m.mc = m.lines = null;        // the graphics card has them now
    return g;
  }
  function release(g) { if (!g) return; g.bufs.forEach(b => gl.deleteBuffer(b)); g.vaos.forEach(v => gl.deleteVertexArray(v)); gl.deleteTexture(g.tex); }

  const layer = {
    id: 'model3d', type: 'custom', renderingMode: '3d',
    onAdd(mp, g) { gl = g; }, onRemove() { release(G); G = null; prog = null; },
    render(g0, args) {
      if (K.pending) { release(G); G = null; try { G = upload(K.pending); } catch (e) { console.error(e); K.on = false; } K.pending = null; }
      if (!G || !map.terrain) return;
      const P = args.defaultProjectionData.mainMatrix, { b, metre, size, d } = G.m, ex = map.terrain.exaggeration, dx = b.x1 - b.x0, dy = b.y1 - b.y0;
      // mercator matrix re-based on this mountain, in double precision so nothing jitters
      const M = new Float64Array(16); for (let r = 0; r < 4; r++) { M[r] = P[r] * dx; M[4 + r] = P[4 + r] * dy; M[8 + r] = P[8 + r] * metre; M[12 + r] = P[12 + r] + P[r] * b.x0 + P[4 + r] * b.y0; }
      const zz = [P[2], P[6], P[10]], ww = [P[3], P[7], P[11]], q = ww.reduce((a, v, k) => Math.abs(v) > Math.abs(ww[a]) ? k : a, 0), A = zz[q] / ww[q], B = M[14] - A * M[15], perM = Math.hypot(...ww) * metre;
      const use = (pr, pull) => { gl.useProgram(pr.p); gl.uniformMatrix4fv(pr.u.M, false, new Float32Array(M)); gl.uniform2f(pr.u.AB, A, B); gl.uniform1f(pr.u.ex, ex); gl.uniform1f(pr.u.pull, pull * perM); };
      const s = snow || { open: [1, 1, 1], woods: [1, 1, 1], trail: [1, 1, 1], lo: 0, hi: 1, dust: 0 };
      gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.depthMask(true); gl.disable(gl.CULL_FACE); gl.disable(gl.STENCIL_TEST); gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      use(prog.ground, 70 * ex); gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, G.tex); const u = prog.ground.u;
      gl.uniform1i(u.cover, 0); gl.uniform3fv(u.open, s.open); gl.uniform3fv(u.woods, s.woods); gl.uniform3fv(u.trail, s.trail); gl.uniform2f(u.span, s.lo, s.hi); gl.uniform1f(u.size, size);
      gl.bindVertexArray(G.ground); gl.drawElements(gl.TRIANGLES, G.count, gl.UNSIGNED_INT, 0);
      use(prog.tree, 72 * ex); gl.uniform1f(prog.tree.u.size, size); gl.uniform1f(prog.tree.u.dust, s.dust); gl.bindVertexArray(G.tree); gl.drawArraysInstanced(gl.TRIANGLES, 0, G.coneN, G.treeN);
      const zm = map.getZoom(), px = devicePixelRatio || 1, width = Math.min(4.4, 1.25 + (zm - 11.3) * .95) * px; gl.depthMask(false); gl.bindVertexArray(G.line);
      for (const halo of [1.4 * px, 0]) { use(prog.line, 100 * ex); const l = prog.line.u; gl.uniform2f(l.view, gl.drawingBufferWidth, gl.drawingBufferHeight); gl.uniform1f(l.width, width); gl.uniform1f(l.halo, halo); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, G.lineN); }
      gl.depthMask(true); gl.bindVertexArray(null);
    }
  };

  // ---------- when to show ----------
  const empty = { type: 'FeatureCollection', features: [] };
  const middle = (p, half) => { for (let k = 1, l = 0; k < p.length; k++) { const s = Math.hypot(p[k][0] - p[k - 1][0], p[k][1] - p[k - 1][1]); if (l + s >= half && s) { const f = (half - l) / s; return [p[k - 1][0] + (p[k][0] - p[k - 1][0]) * f, p[k - 1][1] + (p[k][1] - p[k - 1][1]) * f]; } l += s; } return p[p.length >> 1]; };
  function names(m) {
    const best = {}; if (m) { const add = (n, c, lift, p) => { if (!n) return; let l = 0; for (let k = 1; k < p.length; k++) l += Math.hypot(p[k][0] - p[k - 1][0], p[k][1] - p[k - 1][1]); const id = n + lift; if (!best[id] || best[id].l < l) best[id] = { n, c, lift, p, l }; };
      m.runs.forEach(r => add(r.name, COLOR[r.dif] || NONE, 0, r.p)); m.d.l.forEach(([, n, , raw]) => add(n, LIFT, 1, undelta(raw))); }
    map.getSource('trailnames').setData(m ? { type: 'FeatureCollection', features: Object.values(best).filter(o => { const [u, v] = middle(o.p, o.l / 2); return Math.hypot(u - .5, v - .5) < .46; }).map(o => ({ type: 'Feature', properties: { n: o.n, c: o.c, lift: o.lift, rank: -o.l }, geometry: { type: 'Point', coordinates: (([u, v]) => [lonOf(m.b.x0 + (m.b.x1 - m.b.x0) * u), latOf(m.b.y0 + (m.b.y1 - m.b.y0) * v)])(middle(o.p, o.l / 2)) } })) } : empty);
  }
  function hide() { token++; if (K.active == null && !G) return; K.active = null; K.ready = false; K.pending = null; if (G) { release(G); G = null; } names(null); K.onchange && K.onchange(); map.triggerRepaint(); }
  async function show(i) {
    const t = ++token; K.active = i; K.ready = false; K.onchange && K.onchange();
    try {
      const m = await build(i); if (t !== token) return;
      K.pending = m; K.ready = true; names(m); K.onchange && K.onchange(); map.triggerRepaint();
    } catch (e) { if (t === token) { K.active = null; K.failed = i; names(null); K.onchange && K.onchange(); } }
  }
  function check() {
    const z = map.getZoom(); if (!K.on || z < (K.active == null ? IN : OUT)) { K.failed = null; return hide(); }
    const c = map.getCenter(), kx = Math.cos(c.lat * Math.PI / 180); let best = null, bd = 0.055;
    RESORTS.forEach((r, i) => { const d = Math.hypot((r.c[0] - c.lng) * kx, r.c[1] - c.lat) * (i === K.active ? .8 : 1); if (d < bd) { bd = d; best = i; } });
    if (best == null) return hide(); if (best !== K.active && best !== K.failed) show(best);
  }
  /** Snow and bare ground for the chosen day: shares 0..1 at base, middle and summit. */
  K.setSnow = s => { snow = s; if (G) map.triggerRepaint(); };
  K.enable = on => { K.on = on; check(); };
  K.start = mp => { map = mp; map.addLayer(layer, 'ringlab'); map.on('moveend', check); let last = 0; map.on('move', () => { const n = performance.now(); if (n - last > 250) { last = n; if (map.getZoom() < OUT) check(); } }); check(); };
  /** Zoom that fits a mountain of half-width h metres in the free part of the screen. */
  K.zoomFor = (h, lat, room) => Math.max(IN + .3, Math.min(14, Math.log2(EARTH * Math.cos(lat * Math.PI / 180) / 512 / (2 * h / room))));
})();
