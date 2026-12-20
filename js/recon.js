// Reconstruction : profondeur + segmentation -> description de la piece (metres).
// Module pur, sans DOM ni dependance : testable avec Node (tests/recon.test.mjs).
//
// Repere de sortie : x et z suivent les murs, y vers le haut, sol a y = 0,
// origine au pied de la camera.

// ---------- Etiquettes COCO panoptic ----------
const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
const KIND = {};
const kind = (name, ids) => ids.forEach(i => { KIND[i] = name; });
kind('wall', [...range(171, 177), 199]);
kind('floor', [...range(114, 118), 152, 190, 200]);
kind('ceiling', [102, 103, 186]);
kind('window', [68, 180, 181]);
kind('door', [71, 112]);
kind('ignore', [66, 109, 133]);          // miroirs et rideaux : profondeur trompeuse
kind('chair', [62]); kind('couch', [63]); kind('plant', [64]); kind('bed', [65]);
kind('table', [67, 69, 165, 189]); kind('toilet', [70]); kind('tv', [72]);
kind('oven', [79]); kind('fridge', [82]); kind('cabinet', [98, 107, 188]); kind('shelf', [156]);

const STRUCTURE = new Set(['wall', 'floor', 'ceiling', 'window', 'door', 'ignore', 'other']);
// Classes « matiere » : un seul masque pour plusieurs meubles, a separer.
const SPLIT = new Set([98, 107, 165, 188, 189, 156, 68, 180, 181, 112]);

// Largeur, profondeur, hauteur usuelles (m) : [defaut, min, max]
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
const AGAINST_WALL = new Set(['couch', 'bed', 'cabinet', 'shelf', 'fridge', 'oven', 'toilet']);

// ---------- Petits outils ----------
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
function rng(seed) {                       // resultat reproductible d'un essai a l'autre
  return () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
}
function thin(a, n) {                      // sous-echantillonnage regulier
  if (a.length <= n) return a;
  const k = a.length / n; return Array.from({ length: n }, (_, i) => a[Math.floor(i * k)]);
}

// Vecteur propre de la plus petite valeur propre (Jacobi 3x3) = normale du plan.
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

// Plan a peu pres horizontal (|n.y| > minUp dans le repere camera).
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

// ---------- Reconstruction ----------
// depth : Float32Array dw*dh ; K : { fx, fy, cx, cy } sur cette grille ; rgba : image dw*dh
export function reconstruct({ depth, conf, dw, dh, K, pano, rgba }) {
  const { segments, labels, mw, mh } = pano, N = dw * dh, warnings = [];
  const med = median(thin(Array.from(depth), 5000));
  const seg = new Int16Array(N), P = new Array(N), good = new Uint8Array(N);
  for (let y = 0; y < dh; y++) for (let x = 0; x < dw; x++) {
    const i = y * dw + x, d = depth[i];
    seg[i] = labels[Math.min(mh - 1, ((y + .5) * mh / dh) | 0) * mw + Math.min(mw - 1, ((x + .5) * mw / dw) | 0)];
    P[i] = [(x + .5 - K.cx) / K.fx * d, -(y + .5 - K.cy) / K.fy * d, -d];
    // Points « volants » : la profondeur saute entre deux voisins, ou l'etiquette change.
    if (x > 1 && y > 1 && x < dw - 2 && y < dh - 2) {
      const g = Math.max(Math.abs(depth[i + 2] - depth[i - 2]), Math.abs(depth[i + 2 * dw] - depth[i - 2 * dw]));
      good[i] = g < .12 * d && (!conf || conf[i] > 1.01) ? 1 : 0;
    }
  }
  const kindAt = i => seg[i] < 0 ? 'other' : segments[seg[i]].kind;
  const byKind = {}; for (let i = 0; i < N; i++) if (good[i]) (byKind[kindAt(i)] ||= []).push(i);
  const pts = k => (byKind[k] || []).map(i => P[i]);

  // 1. Le sol donne la verticale.
  let floor = null, floorY = null;
  if ((byKind.floor || []).length > N * .01) floor = ransacHorizontal(pts('floor'), .015 * med, .35);
  if (!floor) {
    const ceil = (byKind.ceiling || []).length > N * .02 && ransacHorizontal(pts('ceiling'), .02 * med, .35);
    if (!ceil) throw new Error('Le sol n’est pas assez visible. Recule-toi ou incline la caméra vers le bas.');
    warnings.push('Sol peu visible : verticale déduite du plafond.');
    floor = { n: ceil.n, d: 0 }; floorY = 'lowest';
  }
  const up = floor.n;

  // 2. Direction des murs : normales horizontales, repliees a 90 degres.
  let ax = norm(cross(up, [0, 0, 1])), az = cross(ax, up);
  if (floorY === 'lowest') floor.d = -quantile(thin(P.filter((_, i) => good[i]), 8000).map(p => dot(up, p)), .01);
  const wallN = [], hist = new Float64Array(90);
  for (const i of byKind.wall || []) {
    const x = i % dw, y = (i / dw) | 0; if (x < 4 || y < 4 || x >= dw - 4 || y >= dh - 4) continue;
    const a = P[i + 4], b = P[i - 4], c = P[i - 4 * dw], d = P[i + 4 * dw];
    let n = norm(cross([a[0] - b[0], a[1] - b[1], a[2] - b[2]], [c[0] - d[0], c[1] - d[1], c[2] - d[2]]));
    if (dot(n, P[i]) > 0) n = n.map(v => -v);      // tournee vers la camera
    if (Math.abs(dot(n, up)) > .35) continue;
    const t = Math.atan2(dot(n, az), dot(n, ax)); wallN.push([i, t]);
    hist[Math.floor(((t * 180 / Math.PI) % 90 + 90) % 90)]++;
  }
  let yaw = 0;
  if (wallN.length > 200) {
    let peak = 0, bv = -1;
    for (let k = 0; k < 90; k++) { let v = 0; for (let j = -4; j <= 4; j++) v += hist[(k + j + 90) % 90]; if (v > bv) { bv = v; peak = k + .5; } }
    let s = 0, w = 0;
    for (const [, t] of wallN) { const e = ((t * 180 / Math.PI - peak) % 90 + 135) % 90 - 45; if (Math.abs(e) < 9) { s += e; w++; } }
    yaw = (peak + s / Math.max(1, w)) * Math.PI / 180;
  } else warnings.push('Murs peu visibles : orientation approximative.');
  { const c = Math.cos(yaw), s = Math.sin(yaw), x = ax, z = az;
    ax = x.map((v, i) => c * v + s * z[i]); az = cross(ax, up); }

  const R = new Array(N);                    // points dans le repere de la piece, sans unite
  for (let i = 0; i < N; i++) R[i] = [dot(P[i], ax), dot(P[i], up) + floor.d, dot(P[i], az)];
  const camH = floor.d;

  // 3. Un mur par direction : le pic de distance.
  const DIRS = [[1, 0], [0, 1], [-1, 0], [0, -1]];           // sens « vers le mur »
  const bucket = [[], [], [], []], axisX = ax, axisZ = az;
  for (const [i] of wallN) {
    const a = P[i + 4], b = P[i - 4], c = P[i - 4 * dw], d = P[i + 4 * dw];
    let n = norm(cross([a[0] - b[0], a[1] - b[1], a[2] - b[2]], [c[0] - d[0], c[1] - d[1], c[2] - d[2]]));
    if (dot(n, P[i]) > 0) n = n.map(v => -v);
    const nx = -dot(n, axisX), nz = -dot(n, axisZ);
    DIRS.forEach(([dx, dz], k) => { if (nx * dx + nz * dz > .9) bucket[k].push(i); });
  }
  const walls = [];
  bucket.forEach((ids, k) => {
    if (ids.length < Math.max(150, wallN.length * .04)) return;
    const [dx, dz] = DIRS[k], off = ids.map(i => R[i][0] * dx + R[i][2] * dz), bin = .02 * med, h = new Map();
    for (const o of off) { const b = Math.round(o / bin); h.set(b, (h.get(b) || 0) + 1); }
    let best = 0, bv = -1; for (const b of h.keys()) { let v = 0; for (let j = -2; j <= 2; j++) v += h.get(b + j) || 0; if (v > bv) { bv = v; best = b; } }
    const dist = median(off.filter(o => Math.abs(o - best * bin) < 3 * bin));
    if (dist > .1 * med) walls.push({ k, dir: DIRS[k], dist, count: ids.length });
  });

  // 4. Echelle : le modele ne donne pas de metres, on s'appuie sur des tailles usuelles.
  const pixelsOf = segments.map(() => []); for (let i = 0; i < N; i++) if (good[i] && seg[i] >= 0) pixelsOf[seg[i]].push(i);
  const votes = []; const vote = (why, real, raw, w) => { if (raw > 0 && isFinite(raw)) votes.push({ why, s: real / raw, w }); };
  let ceilRaw = null;
  if ((byKind.ceiling || []).length > N * .005) { ceilRaw = median(byKind.ceiling.map(i => R[i][1])); if (ceilRaw > camH * 1.05) vote('plafond', 2.5, ceilRaw, 3); else ceilRaw = null; }
  vote('hauteur de la caméra', 1.5, camH, 1);
  const openings = [];
  for (const s of segments) {
    const ids = pixelsOf[s.id]; if (ids.length < 40) continue;
    const top = quantile(ids.map(i => R[i][1]), .97);
    if (s.kind === 'chair' && s.rect[1] > .01) vote('chaise', .88, top, 1);
    if (s.kind === 'couch') vote('canapé', .82, top, 1);
    if (s.kind === 'table') vote('table', .74, quantile(ids.map(i => R[i][1]), .75), 2);
    if (s.kind === 'door' || s.kind === 'window') {
      const o = onWall(s, walls, { labels, mw, mh, dw, dh, K, ax, az, up, camH, R, ids });
      if (o) { openings.push(o); if (s.kind === 'door' && s.rect[1] > .01 && o.y0 < .12 * o.y1) vote('porte', 2.04, o.y1, 3); }
    }
  }
  votes.sort((a, b) => a.s - b.s);
  let acc = 0; const tot = votes.reduce((a, v) => a + v.w, 0); let scale = votes[0].s;
  for (const v of votes) { acc += v.w; if (acc >= tot / 2) { scale = v.s; break; } }

  // 5. Pieces et meubles, en metres.
  const M = i => [R[i][0] * scale, R[i][1] * scale, R[i][2] * scale];
  const W = walls.map(w => ({ ...w, dist: w.dist * scale }));
  const wallAt = k => W.find(w => w.k === k)?.dist;
  const objects = [];
  for (const s of segments) {
    if (STRUCTURE.has(s.kind)) continue;
    let p = pixelsOf[s.id].map(M).filter(q => q[1] > .03);
    if (p.length < 60) continue;
    // Pixels du meuble dont la hauteur mesuree est proche de h, projetes sur le plan horizontal h.
    const onPlane = h => {
      const out = [];
      for (let i = 0; i < N; i++) {
        if (seg[i] !== s.id) continue;
        const y = R[i][1] * scale, down = camH * scale - y; if (y < h - .1 || y > h + .12 || down < .1) continue;
        const t = (camH * scale - h) / down; if (t > 0) out.push([R[i][0] * scale * t, h, R[i][2] * scale * t]);
      }
      return out;
    };
    const o = fitObject(s, p, W, onPlane); if (o) { o.color = color(rgba, pixelsOf[s.id]); o.score = s.score; objects.push(o); }
  }
  dedupe(objects);

  const fl = thin(byKind.floor || [], 4000).map(M);
  const ext = (axis, q) => fl.length ? quantile(fl.map(p => p[axis]), q) : 0;
  const ox = objects.flatMap(o => [o.x - o.w / 2, o.x + o.w / 2]), oz = objects.flatMap(o => [o.z - o.d / 2, o.z + o.d / 2]);
  const room = {
    x1: wallAt(0) ?? Math.max(.4, ext(0, .99), ...ox), x0: -(wallAt(2) ?? Math.max(.4, -ext(0, .01), ...ox.map(v => -v))),
    z1: wallAt(1) ?? Math.max(.4, ext(2, .99), ...oz), z0: -(wallAt(3) ?? Math.max(.4, -ext(2, .01), ...oz.map(v => -v))),
    h: ceilRaw ? ceilRaw * scale : 2.5,
  };
  const colors = { floor: color(rgba, byKind.floor), wall: color(rgba, byKind.wall), ceiling: color(rgba, byKind.ceiling) };
  // Une piece photographiee est souvent sous-exposee : on remonte l'ensemble pour que le plafond
  // (ou le mur) soit clair, en gardant les rapports entre les couleurs.
  const ref = Math.max(...(colors.ceiling || [0]), ...(colors.wall || [0])), gain = ref ? clamp(228 / ref, 1, 1.5) : 1;
  const lift = c => c && c.map(v => Math.min(245, Math.round(v * gain)));
  for (const k in colors) colors[k] = lift(colors[k]); for (const o of objects) o.color = lift(o.color);
  if (W.length < 2) warnings.push(`${W.length} mur(s) détecté(s) : les autres côtés sont supposés.`);
  if (camH <= 0) warnings.push('Sol mal estimé.');

  return {
    version: 1, room, ceilingSeen: !!ceilRaw, colors, warnings,
    walls: DIRS.map((dir, k) => ({ side: ['x1', 'z1', 'x0', 'z0'][k], seen: W.some(w => w.k === k) })),
    openings: openings.map(o => ({ type: o.type, side: ['x1', 'z1', 'x0', 'z0'][o.k], a0: o.a0 * scale, a1: o.a1 * scale, y0: o.y0 * scale, y1: o.y1 * scale, color: lift(color(rgba, o.ids)) })),
    objects, camera: { height: camH * scale, axes: { ax, up, az } },
    scale: { votes: votes.map(v => ({ why: v.why, ratio: v.s / scale })), factor: scale },
  };
}

// Porte ou fenetre : on lance un rayon par pixel du masque sur le plan du mur,
// plus precis que la profondeur (souvent fausse sur du verre).
function onWall(s, walls, { labels, mw, mh, dw, dh, K, ax, az, up, camH, R, ids }) {
  if (!walls.length) return null;
  let best = null, be = Infinity;
  for (const w of walls) {
    const e = median(ids.map(i => Math.abs(R[i][0] * w.dir[0] + R[i][2] * w.dir[1] - w.dist)));
    if (e < be) { be = e; best = w; }
  }
  const A = [], Y = [];
  for (let i = 0; i < labels.length; i++) {
    if (labels[i] !== s.id) continue;
    const u = (i % mw + .5) * dw / mw, v = (((i / mw) | 0) + .5) * dh / mh;
    const r = [(u - K.cx) / K.fx, -(v - K.cy) / K.fy, -1];
    const q = [dot(r, ax), dot(r, up), dot(r, az)], den = q[0] * best.dir[0] + q[2] * best.dir[1];
    if (den < .05) continue;
    const t = best.dist / den; A.push(t * (best.dir[0] ? q[2] : q[0])); Y.push(t * q[1] + camH);
  }
  if (A.length < 30) return null;
  const o = { type: s.kind, k: best.k, a0: quantile(A, .02), a1: quantile(A, .98), y0: Math.max(0, quantile(Y, .02)), y1: quantile(Y, .98), ids };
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
  // Les meubles sont souvent alignes sur les murs : on ne s'en ecarte que si c'est net.
  return best.area > .9 * zero.area ? zero : best;
}
// Une face seulement est visible : si c'est trop mince, on prolonge du cote oppose a la camera.
function grow(lo, hi, [, min, max], camSide) {
  const len = hi - lo;
  if (len > max) { const m = (lo + hi) / 2; return [m - max / 2, m + max / 2]; }
  if (len >= min) return [lo, hi];
  if (camSide < lo) return [lo, lo + min];
  if (camSide > hi) return [hi - min, hi];
  const m = (lo + hi) / 2; return [m - min / 2, m + min / 2];
}

function fitObject(s, p, walls, onPlane) {
  const type = s.kind, S = SIZES[type]; if (!S) return null;
  const cx = median(p.map(q => q[0])), cz = median(p.map(q => q[2])), reach = Math.hypot(S.w[2], S.d[2]) * .75;
  p = p.filter(q => Math.hypot(q[0] - cx, q[2] - cz) < reach); if (p.length < 40) return null;
  const cropped = s.rect[0] < .008 || s.rect[2] > .992 || s.rect[3] > .992;
  let top = quantile(p.map(q => q[1]), .98), r, rot = 0, base = 0;

  if (type === 'table') {
    // Le plateau : la tranche de hauteur la plus peuplee.
    const h = new Float64Array(80); for (const q of p) h[clamp(Math.floor(q[1] / .04), 0, 79)]++;
    let b = 0, bv = -1; for (let i = 5; i < 79; i++) { const v = h[i - 1] + h[i] + h[i + 1]; if (v > bv) { bv = v; b = i; } }
    const tp = p.filter(q => Math.abs(q[1] - (b + .5) * .04) < .07); top = median(tp.map(q => q[1]));
    // Une table a manger fait presque toujours 72 a 76 cm : on corrige a moitie vers cette valeur.
    if (Math.abs(top - .74) < .12) top = (top + .74) / 2;
    // La profondeur se tasse au loin et perd les bords : le contour projete sur le plan du plateau est plus juste.
    const flat = onPlane(top); r = minRect(flat.length > 60 ? flat : tp, .01);
  } else if (type === 'chair' || type === 'plant') r = minRect(p);
  else r = rect(p, 0);

  const c = Math.cos(r.angle), n = Math.sin(r.angle);        // camera = origine
  let alongA = r.a1 - r.a0 >= r.b1 - r.b0;
  let facing = null;                                          // direction du dossier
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
    // Le dos va vers un mur proche ; entre deux murs proches, vers celui que longe le grand cote.
    const near = gaps.filter(g => g.gap < (type === 'tv' ? .25 : .45));
    let pick = near[0];
    if (near.length > 1 && type !== 'bed') pick = near.find(g => (g.w.dir[0] === 0) === alongA) || pick;
    if (pick) {
      facing = pick.w.dir; const { dist, dir } = pick.w;
      if (dir[0] > 0) r.a1 = dist; if (dir[0] < 0) r.a0 = -dist; if (dir[1] > 0) r.b1 = dist; if (dir[1] < 0) r.b0 = -dist;
    } else facing = alongA ? [0, Math.sign((r.b0 + r.b1)) || 1] : [Math.sign((r.a0 + r.a1)) || 1, 0];
    alongA = facing[0] === 0;
    if (type === 'tv') base = quantile(p.map(q => q[1]), .03);
  }
  const [Sa, Sb] = alongA ? [S.w, S.d] : [S.d, S.w];
  // Meuble adosse : on garde le contact avec le mur en ajustant la profondeur.
  const pin = (lo, hi, lim, f, cam) => {
    if (!f || !AGAINST_WALL.has(type)) return grow(lo, hi, lim, cam);
    const L = clamp(hi - lo, lim[1], lim[2]); return f > 0 ? [hi - L, hi] : [lo, lo + L];
  };
  [r.a0, r.a1] = pin(r.a0, r.a1, Sa, facing?.[0], 0); [r.b0, r.b1] = pin(r.b0, r.b1, Sb, facing?.[1], 0);

  const a = (r.a0 + r.a1) / 2, b = (r.b0 + r.b1) / 2;
  // rot : rotation autour de y (convention three.js) ; le dos du meuble est vers -z local.
  rot = -r.angle;
  if (facing) rot += facing[1] < 0 ? 0 : facing[1] > 0 ? Math.PI : facing[0] < 0 ? Math.PI / 2 : -Math.PI / 2;
  else if (!alongA) rot += Math.PI / 2;
  const height = type === 'tv' ? clamp(top - base, S.h[1], S.h[2]) : clamp(top, S.h[1], S.h[2]);
  return {
    type, x: a * c - b * n, z: a * n + b * c, y: base, rot: Math.atan2(Math.sin(rot), Math.cos(rot)),
    w: alongA ? r.a1 - r.a0 : r.b1 - r.b0, d: alongA ? r.b1 - r.b0 : r.a1 - r.a0, h: height, cropped,
  };
}

// Deux detections du meme meuble : on garde la plus sure.
function dedupe(list) {
  list.sort((a, b) => b.score - a.score);
  for (let i = 0; i < list.length; i++) for (let j = list.length - 1; j > i; j--) {
    const a = list[i], b = list[j];
    if (a.type === b.type && Math.hypot(a.x - b.x, a.z - b.z) < .35 * Math.min(a.w, b.w)) list.splice(j, 1);
  }
}

function color(rgba, ids) {
  if (!rgba || !ids?.length) return null;
  const s = thin(ids, 1500);
  return [0, 1, 2].map(c => Math.round(median(s.map(i => rgba[i * 4 + c]))));
}
