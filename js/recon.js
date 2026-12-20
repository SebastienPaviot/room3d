// Reconstruction: depth + segmentation -> room description (meters).
// Pure module, no DOM and no dependency: testable with Node (tests/recon.test.mjs).
//
// Output frame: x and z follow the walls, y points up, the floor is at y = 0,
// and the origin is on the floor below the camera.

// ---------- COCO panoptic labels ----------
const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
const KIND = {};
const kind = (name, ids) => ids.forEach(i => { KIND[i] = name; });
kind('wall', [...range(171, 177), 199]);
kind('floor', [...range(114, 118), 152, 190, 200]);
kind('ceiling', [102, 103, 186]);
kind('window', [68, 180, 181]);
kind('door', [71, 112]);
kind('ignore', [66, 109, 133]);          // mirrors and curtains: misleading depth
kind('chair', [62]); kind('couch', [63]); kind('plant', [64]); kind('bed', [65]);
kind('table', [67, 69, 165, 189]); kind('toilet', [70]); kind('tv', [72]);
kind('oven', [79]); kind('fridge', [82]); kind('cabinet', [98, 107, 188]); kind('shelf', [156]);

const STRUCTURE = new Set(['wall', 'floor', 'ceiling', 'window', 'door', 'ignore', 'other']);
// "Stuff" classes: one mask can cover several items, so it has to be split.
const SPLIT = new Set([98, 107, 165, 188, 189, 156, 68, 180, 181, 112]);

// Usual width, depth and height (m): [default, min, max]
export const SIZES = {
  chair:   { w: [.46, .4, .7],   d: [.48, .4, .7],  h: [.88, .7, 1.2] },
  couch:   { w: [1.9, .8, 3.4],  d: [.9, .75, 1.1], h: [.82, .6, 1.1] },
  table:   { w: [1.2, .4, 3],    d: [.75, .4, 1.4], h: [.74, .35, 1.1] },
  bed:     { w: [1.5, .8, 2.2],  d: [2, 1.8, 2.2],  h: [.55, .3, 1.3] },
  cabinet: { w: [1, .3, 4],      d: [.45, .3, .75], h: [1, .3, 2.6] },
  shelf:   { w: [.8, .3, 3],     d: [.3, .2, .5],   h: [1.8, .2, 2.6] },
  fridge:  { w: [.6, .5, 1],     d: [.65, .5, .8],  h: [1.8, .8, 2.1] },
  oven:    { w: [.6, .5, .9],    d: [.6, .5, .7],   h: [.85, .4, 1.5] },
  tv:      { w: [1, .3, 2],      d: [.06, .04, .12], h: [.6, .2, 1.2] },
  toilet:  { w: [.38, .35, .5],  d: [.68, .55, .8], h: [.78, .4, 1] },
  plant:   { w: [.4, .15, 1.2],  d: [.4, .15, 1.2], h: [.8, .2, 2.4] },
};
// Long items: every view adds a part, even when the item is cut off. Small ones: told apart by distance.
const LONG = new Set(['couch', 'bed', 'cabinet', 'shelf']), SMALL = new Set(['chair', 'plant', 'toilet', 'tv']);
const AGAINST_WALL = new Set(['couch', 'bed', 'cabinet', 'shelf', 'fridge', 'oven', 'toilet']);

// ---------- Helpers ----------
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = a => { const l = Math.hypot(...a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
function quantile(values, q) {
  if (!values.length) return NaN;
  const s = Float64Array.from(values).sort();
  return s[Math.round(q * (s.length - 1))];
}
const median = v => quantile(v, .5);
function rng(seed) {                       // same result on every run
  return () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
}
function thin(a, n) {                      // even subsampling
  if (a.length <= n) return a;
  const k = a.length / n; return Array.from({ length: n }, (_, i) => a[Math.floor(i * k)]);
}

// Eigenvector of the smallest eigenvalue (3x3 Jacobi) = plane normal.
function planeFit(P) {
  const c = [0, 0, 0]; for (const p of P) for (let i = 0; i < 3; i++) c[i] += p[i] / P.length;
  const A = [[0, 0, 0], [0, 0, 0], [0, 0, 0]], V = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  for (const p of P) for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) A[i][j] += (p[i] - c[i]) * (p[j] - c[j]);
  for (let it = 0; it < 24; it++) for (const [p, q] of [[0, 1], [0, 2], [1, 2]]) {
    if (Math.abs(A[p][q]) < 1e-14) continue;
    const t = .5 * Math.atan2(2 * A[p][q], A[q][q] - A[p][p]), co = Math.cos(t), s = Math.sin(t);
    for (let k = 0; k < 3; k++) { const a = A[k][p], b = A[k][q]; A[k][p] = co * a - s * b; A[k][q] = s * a + co * b; }
    for (let k = 0; k < 3; k++) { const a = A[p][k], b = A[q][k]; A[p][k] = co * a - s * b; A[q][k] = s * a + co * b; }
    for (let k = 0; k < 3; k++) { const a = V[k][p], b = V[k][q]; V[k][p] = co * a - s * b; V[k][q] = s * a + co * b; }
  }
  const m = [0, 1, 2].reduce((a, b) => A[b][b] < A[a][a] ? b : a);
  const n = norm([V[0][m], V[1][m], V[2][m]]);
  return { n, d: -dot(n, c) };
}

// Roughly horizontal plane (|n.y| > minUp in the camera frame).
function ransacHorizontal(P, tol, minUp) {
  const r = rng(7), S = thin(P, 2500); let best = null, bestN = 0;
  for (let it = 0; it < 400; it++) {
    const [a, b, c] = [0, 0, 0].map(() => S[Math.floor(r() * S.length)]);
    const n = cross([b[0] - a[0], b[1] - a[1], b[2] - a[2]], [c[0] - a[0], c[1] - a[1], c[2] - a[2]]);
    if (Math.hypot(...n) < 1e-9) continue;
    const u = norm(n); if (Math.abs(u[1]) < minUp) continue;
    const d = -dot(u, a); let k = 0;
    for (const p of S) if (Math.abs(dot(u, p) + d) < tol) k++;
    if (k > bestN) { bestN = k; best = { n: u, d }; }
  }
  if (!best) return null;
  for (let i = 0; i < 3; i++) {
    const inl = S.filter(p => Math.abs(dot(best.n, p) + best.d) < tol);
    if (inl.length < 20) break;
    best = planeFit(inl);
  }
  if (best.n[1] < 0) best = { n: best.n.map(v => -v), d: -best.d };
  best.ratio = bestN / S.length;
  return best;
}

// ---------- Segmentation ----------
export function panoptic({ logits, masks, boxes, nq, nc, mw, mh }, minScore = .6) {
  const kept = [];
  for (let q = 0; q < nq; q++) {
    const o = q * nc; let mx = -Infinity, best = 0;
    for (let c = 0; c < nc; c++) mx = Math.max(mx, logits[o + c]);
    let sum = 0, bp = -1;
    for (let c = 0; c < nc; c++) { const e = Math.exp(logits[o + c] - mx); sum += e; if (c < nc - 1 && e > bp) { bp = e; best = c; } }
    const score = bp / sum;
    if (score >= minScore) kept.push({ q, label: best, score, kind: KIND[best] || 'other', box: Array.from(boxes.subarray(q * 4, q * 4 + 4)) });
  }
  const n = mw * mh, map = new Int16Array(n).fill(-1), full = kept.map(() => 0);
  for (let i = 0; i < n; i++) {
    let b = .25;
    for (let k = 0; k < kept.length; k++) {
      const m = 1 / (1 + Math.exp(-masks[kept[k].q * n + i]));
      if (m > .5) full[k]++;
      if (m * kept[k].score > b) { b = m * kept[k].score; map[i] = k; }
    }
  }
  const segments = [];
  kept.forEach((s, k) => {
    const px = []; for (let i = 0; i < n; i++) if (map[i] === k) px.push(i);
    if (px.length < n * .0008 || px.length < .35 * full[k]) return;
    const parts = SPLIT.has(s.label) ? components(px, mw, mh).filter(c => c.length > n * .004) : [px];
    for (const p of parts) segments.push({ ...s, pixels: p });
  });
  const labels = new Int16Array(n).fill(-1);
  segments.forEach((s, id) => {
    s.id = id; let x0 = mw, x1 = 0, y0 = mh, y1 = 0;
    for (const i of s.pixels) { labels[i] = id; const x = i % mw, y = (i / mw) | 0; x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
    s.rect = [x0 / mw, y0 / mh, (x1 + 1) / mw, (y1 + 1) / mh]; s.area = s.pixels.length / n; delete s.pixels;
  });
  return { segments, labels, mw, mh };
}
function components(px, w, h) {
  const inside = new Uint8Array(w * h), out = []; for (const i of px) inside[i] = 1;
  for (const s of px) {
    if (!inside[s]) continue;
    const st = [s], c = []; inside[s] = 0;
    while (st.length) {
      const i = st.pop(), x = i % w, y = (i / w) | 0; c.push(i);
      for (const [a, b] of [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]])
        if (a >= 0 && b >= 0 && a < w && b < h && inside[b * w + a]) { inside[b * w + a] = 0; st.push(b * w + a); }
    }
    out.push(c);
  }
  return out;
}

// A close-up of a bare wall gives nothing to line the views up with, and its camera pose is unreliable.
export function useful(pano) {
  const kinds = new Set(pano.segments.filter(s => s.kind !== 'other').map(s => s.kind)); return kinds.size >= 2;
}

// ---------- Reconstruction ----------
// views: [{ depth, conf, K, E, pano, rgba }], all on the same dw*dh grid.
//   depth: Float32Array; K: { fx, fy, cx, cy } on that grid; rgba: dw*dh image
//   E: world-to-camera matrix [R|t], 12 numbers by rows (not needed for a single view)
export function reconstruct({ views, dw, dh }) {
  // Camera pixels are square, but in portrait the model gives two different focal lengths.
  // The one measured along the short side is the accurate one.
  for (const { K } of views) { if (dw < dh) K.fy = K.fx; else K.fx = K.fy; }
  const n = dw * dh, N = n * views.length, many = views.length > 1, warnings = [];
  const med = median(views.flatMap(v => thin(v.depth, 5000 / views.length)));
  const segments = [], seg = new Int32Array(N).fill(-1), P = new Array(N), good = new Uint8Array(N);
  views.forEach((v, j) => {
    const { depth, conf, K, pano } = v, { labels, mw, mh } = pano, base = j * n, first = segments.length;
    for (const s of pano.segments) segments.push({ ...s, local: s.id, id: segments.length, view: j });
    // Camera pose, converted from x right / y down / z forward to x right / y up / z back.
    const E = v.E || [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0], f = [1, -1, -1];
    v.M = [0, 1, 2].map(r => [0, 1, 2].map(c => f[r] * f[c] * E[c * 4 + r]));
    v.C = [0, 1, 2].map(r => -f[r] * (E[r] * E[3] + E[4 + r] * E[7] + E[8 + r] * E[11]));
    for (let y = 0; y < dh; y++) for (let x = 0; x < dw; x++) {
      const i = y * dw + x, d = depth[i], g = base + i;
      const l = labels[Math.min(mh - 1, ((y + .5) * mh / dh) | 0) * mw + Math.min(mw - 1, ((x + .5) * mw / dw) | 0)];
      if (l >= 0) seg[g] = first + l;
      const p = [(x + .5 - K.cx) / K.fx * d, -(y + .5 - K.cy) / K.fy * d, -d];
      P[g] = [dot(v.M[0], p) + v.C[0], dot(v.M[1], p) + v.C[1], dot(v.M[2], p) + v.C[2]];
      // Skip "flying" points, where depth jumps between neighbors.
      if (x > 1 && y > 1 && x < dw - 2 && y < dh - 2) {
        const e = Math.max(Math.abs(depth[i + 2] - depth[i - 2]), Math.abs(depth[i + 2 * dw] - depth[i - 2 * dw]));
        good[g] = e < .12 * d && (!conf || conf[i] > 1.01) ? 1 : 0;
      }
    }
  });
  const viewOf = i => views[(i / n) | 0], colorOf = ids => color(views, n, ids);
  const byKind = {}; for (let i = 0; i < N; i++) if (good[i]) (byKind[seg[i] < 0 ? 'other' : segments[seg[i]].kind] ||= []).push(i);
  const pts = k => (byKind[k] || []).map(i => P[i]);

  // 1. The floor gives the vertical.
  let floor = null, lowest = false;
  if ((byKind.floor || []).length > N * .01) floor = ransacHorizontal(pts('floor'), .015 * med, .35);
  if (!floor) {
    const ceil = (byKind.ceiling || []).length > N * .02 && ransacHorizontal(pts('ceiling'), .02 * med, .35);
    if (!ceil) throw new Error(many ? 'Not enough floor is visible. Film again and tilt the camera down a little.' : 'Not enough floor is visible. Step back or tilt the camera down.');
    warnings.push('Little floor visible: the vertical was taken from the ceiling.');
    floor = { n: ceil.n, d: 0 }; lowest = true;
  }
  const up = floor.n;
  if (many) { align(views, P, byKind, { n, dw, dh, med, up }); if (!lowest) floor.d = -median(thin(byKind.floor, 8000).map(i => dot(up, P[i]))); }
  if (lowest) floor.d = -quantile(thin(P.filter((_, i) => good[i]), 8000).map(p => dot(up, p)), .01);

  // 2. Wall direction: horizontal normals, folded to 90 degrees.
  let ax = norm(cross(up, [0, 0, 1])), az = cross(ax, up);
  const wallN = [];
  for (const i of byKind.wall || []) {
    const m = normalAt(P, i, n, dw, dh, viewOf(i).C); if (!m || Math.abs(dot(m, up)) > .35) continue;
    const t = Math.atan2(dot(m, az), dot(m, ax)); wallN.push([i, t, m]);
  }
  let yaw = 0;
  if (wallN.length > 200) yaw = peak90(wallN.map(w => w[1])) * Math.PI / 180;
  else warnings.push('Few walls visible: the orientation is approximate.');
  { const c = Math.cos(yaw), s = Math.sin(yaw), x = ax, z = az;
    ax = x.map((v, i) => c * v + s * z[i]); az = cross(ax, up); }

  // Room frame, unitless for now: origin on the floor below the (average) camera position.
  const O = [0, 1, 2].map(k => views.reduce((a, v) => a + v.C[k], 0) / views.length), ox = dot(O, ax), oz = dot(O, az);
  const toRoom = p => [dot(p, ax) - ox, dot(p, up) + floor.d, dot(p, az) - oz];
  const R = P.map(toRoom); for (const v of views) v.c = toRoom(v.C);
  const camH = median(views.map(v => v.c[1]));

  // 3. One wall per direction: the distance peak.
  const DIRS = [[1, 0], [0, 1], [-1, 0], [0, -1]];           // direction "towards the wall"
  const bucket = [[], [], [], []];
  for (const [i, , m] of wallN) { const nx = -dot(m, ax), nz = -dot(m, az); DIRS.forEach(([dx, dz], k) => { if (nx * dx + nz * dz > .9) bucket[k].push(i); }); }
  const walls = [];
  bucket.forEach((ids, k) => {
    if (ids.length < Math.max(150, wallN.length * .04)) return;
    const [dx, dz] = DIRS[k], off = ids.map(i => R[i][0] * dx + R[i][2] * dz), bin = .02 * med, h = new Map();
    for (const o of off) { const b = Math.round(o / bin); h.set(b, (h.get(b) || 0) + 1); }
    let best = 0, bv = -1; for (const b of h.keys()) { let v = 0; for (let j = -2; j <= 2; j++) v += h.get(b + j) || 0; if (v > bv) { bv = v; best = b; } }
    const dist = median(off.filter(o => Math.abs(o - best * bin) < 3 * bin));
    if (dist > .1 * med + Math.max(...views.map(v => v.c[0] * dx + v.c[2] * dz))) walls.push({ k, dir: DIRS[k], dist, count: ids.length });
  });

  // 4. Scale: the model gives no meters, so we rely on usual sizes.
  const pixelsOf = segments.map(() => []); for (let i = 0; i < N; i++) if (good[i] && seg[i] >= 0) pixelsOf[seg[i]].push(i);
  const votes = []; const vote = (why, real, raw, w) => { if (raw > 0 && isFinite(raw)) votes.push({ why, s: real / raw, w }); };
  let ceilRaw = null;
  if ((byKind.ceiling || []).length > N * .005) { ceilRaw = median(byKind.ceiling.map(i => R[i][1])); if (ceilRaw > camH * 1.05) vote('ceiling', 2.5, ceilRaw, 3); else ceilRaw = null; }
  vote('camera height', 1.5, camH, 1);
  const seen = [], each = 1 / views.length;
  for (const s of segments) {
    const ids = pixelsOf[s.id]; if (ids.length < 40) continue;
    const topSeen = s.rect[1] > .01;
    if (s.kind === 'chair' && topSeen) vote('chair', .88, quantile(ids.map(i => R[i][1]), .97), each);
    if (s.kind === 'couch' && topSeen) vote('sofa', .82, quantile(ids.map(i => R[i][1]), .97), each);
    if (s.kind === 'table') vote('table', .74, quantile(ids.map(i => R[i][1]), .75), 2 * each);
    if (s.kind === 'door' || s.kind === 'window') { const o = onWall(s, walls, views[s.view], { dw, dh, ax, az, up, R, ids }); if (o) seen.push(o); }
  }
  const openings = mergeOpenings(seen, views.length);
  for (const o of openings) if (o.type === 'door' && o.whole && o.y0 < .12 * o.y1) vote('door', 2.04, o.y1, 3);
  votes.sort((a, b) => a.s - b.s);
  let acc = 0; const tot = votes.reduce((a, v) => a + v.w, 0); let scale = votes[0].s;
  for (const v of votes) { acc += v.w; if (acc >= tot / 2) { scale = v.s; break; } }

  // 5. Room and furniture, in meters.
  const W = walls.map(w => ({ ...w, dist: w.dist * scale })), wallAt = k => W.find(w => w.k === k)?.dist;
  const M = i => [R[i][0] * scale, R[i][1] * scale, R[i][2] * scale], cams = views.map(v => v.c.map(x => x * scale));
  const found = [];
  for (const s of segments) {
    if (STRUCTURE.has(s.kind)) continue;
    const ids = thin(pixelsOf[s.id], 6000), p = ids.map(M).filter(q => q[1] > .03); if (p.length < (many ? 25 : 60)) continue;
    const r = s.rect; found.push({ s, p, ids, box: rect(p, 0, .05), left: r[0] < .008, right: r[2] > .992, cropped: r[0] < .008 || r[2] > .992 || r[3] > .992 });
  }
  const objects = [];
  for (let g of group(found)) {
    if (g[0].s.kind === 'table') {
      // Scraps of floor or wall sometimes pass for a table: trust the largest piece, and drop those at another height.
      const height = o => quantile(o.p.map(q => q[1]), .75), main = g.reduce((a, o) => o.ids.length * o.s.score > a.ids.length * a.s.score ? o : a), h = height(main); g = g.filter(o => Math.abs(height(o) - h) < .2);
    }
    // A single weak detection in a whole video is usually a mistake.
    if (views.length >= 5 && g.length < 2 && !(g[0].s.score > .9 && g[0].s.area > .03)) continue;
    const whole = g.filter(o => !o.cropped), use = whole.length && !LONG.has(g[0].s.kind) ? whole : g;
    const cam = [0, 1, 2].map(k => use.reduce((a, o) => a + cams[o.s.view][k], 0) / use.length);
    // Pixels of the item measured close to height h, projected onto the horizontal plane at h.
    const onPlane = h => use.map(({ s }) => {
      const out = [], c = cams[s.view];
      for (let i = s.view * n, e = i + n; i < e; i++) {
        if (seg[i] !== s.id) continue;
        const q = M(i), down = c[1] - q[1]; if (q[1] < h - .1 || q[1] > h + .12 || down < .1) continue;
        const t = (c[1] - h) / down; if (t > 0) out.push([c[0] + (q[0] - c[0]) * t, h, c[2] + (q[2] - c[2]) * t]);
      }
      return out;
    });
    const o = fitObject(g[0].s.kind, use.map(o => o.p), W, onPlane, cam, whole.length === use.length); if (!o) continue;
    o.cropped = !whole.length && !(g.some(o => o.left && !o.right) && g.some(o => o.right && !o.left));
    o.color = colorOf(use.flatMap(o => o.ids)); o.score = Math.max(...g.map(o => o.s.score)); o.views = g.length; objects.push(o);
  }
  dedupe(objects);

  const fl = thin(byKind.floor || [], 4000).map(M), ext = (axis, q) => fl.length ? quantile(fl.map(p => p[axis]), q) : 0;
  const xs = [...objects.flatMap(o => [o.x - o.w / 2, o.x + o.w / 2]), ...cams.flatMap(c => [c[0] - .4, c[0] + .4])];
  const zs = [...objects.flatMap(o => [o.z - o.d / 2, o.z + o.d / 2]), ...cams.flatMap(c => [c[2] - .4, c[2] + .4])];
  const room = {
    x1: wallAt(0) ?? Math.max(ext(0, .99), ...xs), x0: wallAt(2) != null ? -wallAt(2) : Math.min(ext(0, .01), ...xs),
    z1: wallAt(1) ?? Math.max(ext(2, .99), ...zs), z0: wallAt(3) != null ? -wallAt(3) : Math.min(ext(2, .01), ...zs),
    h: ceilRaw ? ceilRaw * scale : 2.5,
  };
  const colors = { floor: colorOf(byKind.floor), wall: colorOf(byKind.wall), ceiling: colorOf(byKind.ceiling) };
  // Room photos are often underexposed: brighten everything so the ceiling (or wall) looks light,
  // keeping the ratios between colors.
  const ref = Math.max(...(colors.ceiling || [0]), ...(colors.wall || [0])), gain = ref ? clamp(228 / ref, 1, 1.5) : 1;
  const lift = c => c && c.map(v => Math.min(245, Math.round(v * gain)));
  for (const k in colors) colors[k] = lift(colors[k]); for (const o of objects) o.color = lift(o.color);
  if (W.length < 2) warnings.push(`${W.length === 1 ? 'Only one wall' : 'No wall'} detected: the other sides are assumed.`);
  if (camH <= 0) warnings.push('The floor estimate is unreliable.');

  // View used to compare the model with the picture: the one showing the most.
  const worth = views.map((_, j) => segments.filter(s => s.view === j).reduce((a, s) => a + (STRUCTURE.has(s.kind) ? .02 : .1 + s.area), 0)), bestView = worth.indexOf(Math.max(...worth));
  const toCam = (m, a) => [0, 1, 2].map(c => m[0][c] * a[0] + m[1][c] * a[1] + m[2][c] * a[2]), B = views[bestView];
  return {
    version: 2, room, ceilingSeen: !!ceilRaw, colors, warnings,
    walls: DIRS.map((dir, k) => ({ side: ['x1', 'z1', 'x0', 'z0'][k], seen: W.some(w => w.k === k) })),
    // A door cut off at the top of every picture gets the usual height.
    openings: openings.map(o => ({ type: o.type, side: ['x1', 'z1', 'x0', 'z0'][o.k], a0: o.a0 * scale, a1: o.a1 * scale, y0: o.y0 * scale,
      y1: o.type === 'door' && !o.whole ? Math.max(2.04, o.y1 * scale) : o.y1 * scale, color: lift(colorOf(o.ids)) })),
    objects, camera: { view: bestView, pos: cams[bestView], height: camH * scale, axes: { ax: toCam(B.M, ax), up: toCam(B.M, up), az: toCam(B.M, az) }, path: cams },
    scale: { votes: votes.map(v => ({ why: v.why, ratio: v.s / scale })), factor: scale },
  };
}

// Surface normal at a pixel, facing the camera.
function normalAt(P, i, n, dw, dh, C) {
  const x = i % dw, y = ((i % n) / dw) | 0; if (x < 4 || y < 4 || x >= dw - 4 || y >= dh - 4) return null;
  const a = P[i + 4], b = P[i - 4], c = P[i - 4 * dw], d = P[i + 4 * dw], p = P[i];
  const m = norm(cross([a[0] - b[0], a[1] - b[1], a[2] - b[2]], [c[0] - d[0], c[1] - d[1], c[2] - d[2]]));
  return dot(m, [p[0] - C[0], p[1] - C[1], p[2] - C[2]]) > 0 ? m.map(v => -v) : m;
}
// Dominant direction of a set of angles (radians), modulo 90 degrees, in degrees.
function peak90(angles) {
  const hist = new Float64Array(90), deg = angles.map(t => ((t * 180 / Math.PI) % 90 + 90) % 90); for (const t of deg) hist[Math.min(89, Math.floor(t))]++;
  let peak = 0, bv = -1;
  for (let k = 0; k < 90; k++) { let v = 0; for (let j = -4; j <= 4; j++) v += hist[(k + j + 90) % 90]; if (v > bv) { bv = v; peak = k + .5; } }
  let s = 0, w = 0; for (const t of deg) { const e = (t - peak + 135) % 90 - 45; if (Math.abs(e) < 9) { s += e; w++; } }
  return peak + s / Math.max(1, w);
}

// The estimated camera turn drifts a little from one view to the next. Walls meet at right angles and the
// floor is flat, so each view is turned, tilted and scaled around its own camera to agree with the others.
function align(views, P, byKind, { n, dw, dh, med, up }) {
  const own = k => { const out = views.map(() => []); for (const i of byKind[k] || []) out[(i / n) | 0].push(i); return out; }, floors = own('floor'), walls = own('wall');
  const apply = (j, f) => { const v = views[j], C = v.C; for (let i = j * n; i < (j + 1) * n; i++) { const q = f([P[i][0] - C[0], P[i][1] - C[1], P[i][2] - C[2]]); P[i] = [q[0] + C[0], q[1] + C[1], q[2] + C[2]]; } };
  const turn = (j, axis, angle) => {           // Rodrigues rotation, applied to the points and to the camera
    const c = Math.cos(angle), s = Math.sin(angle), f = p => { const x = cross(axis, p), d = dot(axis, p) * (1 - c); return [0, 1, 2].map(k => p[k] * c + x[k] * s + axis[k] * d); };
    apply(j, f); const M = views[j].M, col = [0, 1, 2].map(k => f([M[0][k], M[1][k], M[2][k]])); views[j].M = [0, 1, 2].map(r => [0, 1, 2].map(k => col[k][r]));
  };
  // Tilt, then camera height above the floor.
  const heights = views.map((v, j) => {
    if (floors[j].length < n * .03) return null;
    const f = ransacHorizontal(floors[j].map(i => P[i]), .015 * med, .35); if (!f) return null;
    const axis = cross(f.n, up), s = Math.hypot(...axis), a = Math.asin(Math.min(1, s)); if (s > 1e-4 && a < .35) turn(j, norm(axis), a);
    return -median(thin(floors[j], 3000).map(i => dot(up, P[i]))) + dot(up, v.C);
  });
  const H = median(heights.filter(h => h > 0));
  if (H > 0) heights.forEach((h, j) => { if (h > 0) { const k = clamp(H / h, .75, 1.33); apply(j, p => p.map(v => v * k)); } });
  // Turn: the correction varies slowly, so follow it from view to view.
  const ax = norm(cross(up, [0, 0, 1])), az = cross(ax, up); let ref = null, last = 0, step = 0;
  views.forEach((v, j) => {
    const t = []; for (const i of walls[j]) { const m = normalAt(P, i, n, dw, dh, v.C); if (m && Math.abs(dot(m, up)) < .35) t.push(Math.atan2(dot(m, az), dot(m, ax))); }
    let d = last + step;
    if (t.length > 150) { const p = peak90(t); if (ref == null) ref = p; else { const e = (((ref - p - d) % 90) + 135) % 90 - 45; if (Math.abs(e) < 25) d += e; } step = j ? clamp(d - last, -8, 8) : 0; }
    v.drift = last = d; if (Math.abs(d) > .05) turn(j, up, -d * Math.PI / 180);
  });
}

// The same item seen from several views, grouped by type and position.
function group(found) {
  const groups = found.map(o => [o]), area = b => (b.a1 - b.a0) * (b.b1 - b.b0), pad = .1;
  const over = (a, b) => Math.max(0, Math.min(a.a1, b.a1) - Math.max(a.a0, b.a0) + pad) * Math.max(0, Math.min(a.b1, b.b1) - Math.max(a.b0, b.b0) + pad);
  const mid = g => { const w = g.filter(o => !o.cropped), u = w.length ? w : g; return [median(u.map(o => (o.box.a0 + o.box.a1) / 2)), median(u.map(o => (o.box.b0 + o.box.b1) / 2))]; };
  const same = (g, h) => {
    const t = g[0].s.kind; if (t !== h[0].s.kind) return 0;
    const a = mid(g), b = mid(h), d = Math.hypot(a[0] - b[0], a[1] - b[1]);
    if (SMALL.has(t)) {
      // Two items in the same picture are really two items.
      if (g.some(o => h.some(q => q.s.view === o.s.view)) && d > .2) return 0;
      return d < .5 ? 1 - d : 0;
    }
    let best = 0; for (const o of g) for (const q of h) best = Math.max(best, over(o.box, q.box) / Math.max(.05, Math.min(area(o.box), area(q.box)))); return best > .3 ? best : 0;
  };
  for (;;) {                                 // closest pair first
    let best = 0, bi = 0, bj = 0;
    for (let i = 0; i < groups.length; i++) for (let j = i + 1; j < groups.length; j++) { const v = same(groups[i], groups[j]); if (v > best) { best = v; bi = i; bj = j; } }
    if (!best) return groups;
    groups[bi] = groups[bi].concat(groups[bj]); groups.splice(bj, 1);
  }
}

function mergeOpenings(list, views) {
  const groups = [];
  for (const o of list.sort((a, b) => (b.a1 - b.a0) - (a.a1 - a.a0))) {
    const g = groups.find(g => g[0].type === o.type && g.some(q => q.k === o.k && Math.min(q.a1, o.a1) - Math.max(q.a0, o.a0) > .3 * Math.min(q.a1 - q.a0, o.a1 - o.a0)));
    g ? g.push(o) : groups.push([o]);
  }
  return groups.filter(g => views < 5 || g.length > 1 || g[0].sure).map(g => {
    const full = g.filter(o => !o.cropped), tall = g.filter(o => !o.cut), u = full.length ? full : g, v = tall.length ? tall : g, m = (a, k, f) => full.length ? median(a.map(o => o[k])) : f(...a.map(o => o[k]));
    return { type: g[0].type, k: g[0].k, a0: m(u, 'a0', Math.min), a1: m(u, 'a1', Math.max), y0: tall.length ? median(v.map(o => o.y0)) : Math.min(...v.map(o => o.y0)), y1: tall.length ? median(v.map(o => o.y1)) : Math.max(...v.map(o => o.y1)), whole: tall.length > 0, ids: g.flatMap(o => o.ids) };
  });
}

// Door or window: cast one ray per mask pixel onto the wall plane,
// more accurate than depth (often wrong on glass).
function onWall(s, walls, { pano: { labels, mw, mh }, K, M, c }, { dw, dh, ax, az, up, R, ids }) {
  if (!walls.length) return null;
  let best = null, be = Infinity;
  for (const w of walls) {
    const e = median(ids.map(i => Math.abs(R[i][0] * w.dir[0] + R[i][2] * w.dir[1] - w.dist)));
    if (e < be) { be = e; best = w; }
  }
  const A = [], Y = [], gap = best.dist - c[0] * best.dir[0] - c[2] * best.dir[1];
  for (let i = 0; i < labels.length; i++) {
    if (labels[i] !== s.local) continue;
    const u = (i % mw + .5) * dw / mw, v = (((i / mw) | 0) + .5) * dh / mh;
    const r = [(u - K.cx) / K.fx, -(v - K.cy) / K.fy, -1], d = M.map(m => dot(m, r));
    const q = [dot(d, ax), dot(d, up), dot(d, az)], den = q[0] * best.dir[0] + q[2] * best.dir[1];
    if (den < .05) continue;
    const t = gap / den; A.push(best.dir[0] ? c[2] + t * q[2] : c[0] + t * q[0]); Y.push(c[1] + t * q[1]);
  }
  if (A.length < 30) return null;
  const o = { type: s.kind, k: best.k, a0: quantile(A, .02), a1: quantile(A, .98), y0: Math.max(0, quantile(Y, .02)), y1: quantile(Y, .98), ids,
    sure: s.score > .8 && s.area > .05, cropped: s.rect[0] < .01 || s.rect[2] > .99, cut: s.rect[1] < .01 || s.rect[3] > .99 };
  if (o.type === 'door') o.y0 = o.y0 < .15 * o.y1 ? 0 : o.y0;
  return o;
}

function rect(P, angle, q = .02) {
  const c = Math.cos(angle), s = Math.sin(angle), a = P.map(p => p[0] * c + p[2] * s), b = P.map(p => -p[0] * s + p[2] * c);
  const a0 = quantile(a, q), a1 = quantile(a, 1 - q), b0 = quantile(b, q), b1 = quantile(b, 1 - q);
  return { a0, a1, b0, b1, angle, area: (a1 - a0) * (b1 - b0) };
}
function minRect(P, q = .02) {
  const S = thin(P, 1200), zero = rect(S, 0, q); let best = zero;
  for (let k = 2; k < 90; k += 2) { const r = rect(S, k * Math.PI / 180, q); if (r.area < best.area) best = r; }
  // Furniture is usually aligned with the walls: only deviate when the gain is clear.
  return best.area > .9 * zero.area ? zero : best;
}
// Only one face is visible: if it is too thin, extend it away from the camera.
function grow(lo, hi, [, min, max], camSide) {
  const len = hi - lo;
  if (len > max) { const m = (lo + hi) / 2; return [m - max / 2, m + max / 2]; }
  if (len >= min) return [lo, hi];
  if (camSide < lo) return [lo, lo + min];
  if (camSide > hi) return [hi - min, hi];
  const m = (lo + hi) / 2; return [m - min / 2, m + min / 2];
}

// Outline of an item from one set of points per view. Views never line up perfectly, so merging all the points
// would make the item too big: with several complete views, take the median of their outlines.
function outline(sets, whole, free, q) {
  const all = sets.flat(), r = free ? minRect(all, q) : rect(all, 0, q), most = Math.max(...sets.map(s => s.length)), each = sets.filter(s => s.length > 60 && s.length > .4 * most);   // not the scraps
  if (!whole || each.length < 2) return r;
  const rs = each.map(s => rect(s, r.angle, q)); for (const k of ['a0', 'a1', 'b0', 'b1']) r[k] = median2(rs.map(v => v[k])); return r;
}
const median2 = v => (quantile(v, .49) + quantile(v, .51)) / 2;

function fitObject(type, sets, walls, onPlane, cam, whole) {
  let p = thin(sets.flat(), 12000); const S = SIZES[type]; if (!S) return null;
  const cx = median(p.map(q => q[0])), cz = median(p.map(q => q[2])), reach = Math.hypot(S.w[2], S.d[2]) * .75;
  const close = q => Math.hypot(q[0] - cx, q[2] - cz) < reach; p = p.filter(close); sets = sets.map(s => s.filter(close)); if (p.length < 40) return null;
  let top = quantile(p.map(q => q[1]), .98), r, rot = 0, base = 0;

  if (type === 'table') {
    // The tabletop: the most populated height slice.
    const h = new Float64Array(80); for (const q of p) h[clamp(Math.floor(q[1] / .04), 0, 79)]++;
    let b = 0, bv = -1; for (let i = 5; i < 79; i++) { const v = h[i - 1] + h[i] + h[i + 1]; if (v > bv) { bv = v; b = i; } }
    const tp = p.filter(q => Math.abs(q[1] - (b + .5) * .04) < .07); top = median(tp.map(q => q[1]));
    // Dining tables are almost always 72 to 76 cm high: correct halfway towards that.
    if (Math.abs(top - .74) < .12) top = (top + .74) / 2;
    // Depth gets compressed far away and loses the edges: projecting the outline onto the tabletop plane is more accurate.
    const flat = onPlane(top); r = outline(flat.flat().length > 60 ? flat : [tp], whole, true, .01);
  } else r = outline(sets, whole, type === 'chair' || type === 'plant', .02);

  const c = Math.cos(r.angle), n = Math.sin(r.angle), camA = cam[0] * c + cam[2] * n, camB = -cam[0] * n + cam[2] * c;
  let alongA = r.a1 - r.a0 >= r.b1 - r.b0;
  let facing = null;                                          // direction of the backrest
  if (type === 'chair') {
    const hi = p.filter(q => q[1] > .62 * top), mid = p.filter(q => q[1] > .38 * top && q[1] < .58 * top);
    if (hi.length > 10 && mid.length > 10) {
      const v = [median(hi.map(q => q[0])) - median(mid.map(q => q[0])), median(hi.map(q => q[2])) - median(mid.map(q => q[2]))];
      const va = v[0] * c + v[1] * n, vb = -v[0] * n + v[1] * c; facing = Math.abs(va) > Math.abs(vb) ? [Math.sign(va), 0] : [0, Math.sign(vb)];
    } else facing = [0, 1];
    alongA = facing[0] === 0;
  }
  if (AGAINST_WALL.has(type) || type === 'tv') {
    const gaps = walls.map(w => { const far = w.dir[0] ? (w.dir[0] > 0 ? r.a1 : -r.a0) : (w.dir[1] > 0 ? r.b1 : -r.b0); return { w, gap: w.dist - far }; }).sort((a, b) => a.gap - b.gap);
    // The back goes to a nearby wall; between two, the one along the longer side.
    const near = gaps.filter(g => g.gap < (type === 'tv' ? .25 : .45));
    let pick = near[0];
    if (near.length > 1 && type !== 'bed') pick = near.find(g => (g.w.dir[0] === 0) === alongA) || pick;
    if (pick) {
      facing = pick.w.dir; const { dist, dir } = pick.w;
      if (dir[0] > 0) r.a1 = dist; if (dir[0] < 0) r.a0 = -dist; if (dir[1] > 0) r.b1 = dist; if (dir[1] < 0) r.b0 = -dist;
    } else facing = alongA ? [0, Math.sign((r.b0 + r.b1) / 2 - camB) || 1] : [Math.sign((r.a0 + r.a1) / 2 - camA) || 1, 0];
    alongA = facing[0] === 0;
    if (type === 'tv') base = quantile(p.map(q => q[1]), .03);
  }
  const [Sa, Sb] = alongA ? [S.w, S.d] : [S.d, S.w];
  // Item against a wall: keep the contact while adjusting its depth.
  const pin = (lo, hi, lim, f, cam) => {
    if (!f || !AGAINST_WALL.has(type)) return grow(lo, hi, lim, cam);
    const L = clamp(hi - lo, lim[1], lim[2]); return f > 0 ? [hi - L, hi] : [lo, lo + L];
  };
  [r.a0, r.a1] = pin(r.a0, r.a1, Sa, facing?.[0], camA); [r.b0, r.b1] = pin(r.b0, r.b1, Sb, facing?.[1], camB);

  const a = (r.a0 + r.a1) / 2, b = (r.b0 + r.b1) / 2;
  // rot: rotation around y (three.js convention); the back of the item faces local -z.
  rot = -r.angle;
  if (facing) rot += facing[1] < 0 ? 0 : facing[1] > 0 ? Math.PI : facing[0] < 0 ? Math.PI / 2 : -Math.PI / 2;
  else if (!alongA) rot += Math.PI / 2;
  const height = type === 'tv' ? clamp(top - base, S.h[1], S.h[2]) : clamp(top, S.h[1], S.h[2]);
  return {
    type, x: a * c - b * n, z: a * n + b * c, y: base, rot: Math.atan2(Math.sin(rot), Math.cos(rot)),
    w: alongA ? r.a1 - r.a0 : r.b1 - r.b0, d: alongA ? r.b1 - r.b0 : r.a1 - r.a0, h: height,
  };
}

// Two detections of the same item: keep the one seen most often. Real chairs are never closer than 40 cm.
const SEAT = new Set(['couch', 'bed']);
function dedupe(list) {
  list.sort((a, b) => b.views - a.views || b.score - a.score);
  for (let i = 0; i < list.length; i++) for (let j = list.length - 1; j > i; j--) {
    const a = list[i], b = list[j];
    // A sofa can pass for a bed in one picture: these two never share the same place.
    const alike = a.type === b.type || (SEAT.has(a.type) && SEAT.has(b.type));
    if (alike && Math.hypot(a.x - b.x, a.z - b.z) < (a.type === 'chair' ? .4 : (a.type === b.type ? .35 : .6) * Math.min(a.w, b.w))) list.splice(j, 1);
  }
}

function color(views, n, ids) {
  if (!views[0].rgba || !ids?.length) return null;
  const s = thin(ids, 1500);
  return [0, 1, 2].map(c => Math.round(median(s.map(i => views[(i / n) | 0].rgba[(i % n) * 4 + c]))));
}
