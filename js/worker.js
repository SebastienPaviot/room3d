// Heavy work off the UI thread: AI models, then reconstruction.
import * as ort from '../vendor/ort/ort.webgpu.min.mjs';
import { panoptic, reconstruct, useful } from './recon.js';

ort.env.wasm.wasmPaths = new URL('../vendor/ort/', import.meta.url).href;
ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 1) : 1;
ort.env.logLevel = 'error';

const MODELS = {
  depth: { url: new URL('../models/depth-anything-v3-small-q8.onnx', import.meta.url).href, size: 28941058 },
  seg: { url: new URL('../models/detr-panoptic-fp16.onnx', import.meta.url).href, size: 86559030 },
};
const MEAN = [.485, .456, .406], STD = [.229, .224, .225];
const say = (stage, ratio) => stage !== 'quiet' && postMessage({ type: 'progress', stage, ratio });

async function fetchModel({ url, size }, label) {
  const cache = await self.caches?.open('room3d-models-v1').catch(() => null);
  const hit = await cache?.match(url);
  if (hit) return new Uint8Array(await hit.arrayBuffer());
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Model not found (${res.status}): ${url.split('/').pop()}`);
  const total = +res.headers.get('content-length') || size, parts = []; let got = 0;
  const reader = res.body.getReader();
  for (;;) { const { done, value } = await reader.read(); if (done) break; parts.push(value); got += value.length; say(label, Math.min(1, got / total)); }
  const all = new Uint8Array(got); let o = 0; for (const p of parts) { all.set(p, o); o += p.length; }
  await cache?.put(url, new Response(all)).catch(() => {});     // storage quota reached: carry on
  return all;
}

const sessions = {};
async function session(name, label, preferGpu) {
  if (sessions[name]) return sessions[name];
  const bytes = await fetchModel(MODELS[name], label);
  say(`${label}: getting ready`, null);
  if (preferGpu && navigator.gpu) {
    const ad = await navigator.gpu.requestAdapter().catch(() => null);
    if (ad?.features.has('shader-f16')) {
      try { return sessions[name] = { s: await ort.InferenceSession.create(bytes, { executionProviders: ['webgpu', 'wasm'] }), ep: 'webgpu' }; }
      catch (e) { console.warn('WebGPU unavailable for', name, e); }
    }
  }
  return sessions[name] = { s: await ort.InferenceSession.create(bytes, { executionProviders: ['wasm'] }), ep: 'wasm' };
}
async function run(name, label, preferGpu, feeds) {
  let x = await session(name, label, preferGpu);
  say(label, null);
  try { return { out: await x.s.run(feeds), ep: x.ep }; }
  catch (e) {
    if (x.ep !== 'webgpu') throw e;
    console.warn('WebGPU failed, retrying on the CPU', e);
    await x.s.release().catch(() => {}); delete sessions[name];
    x = await session(name, label, false); say(label, null);
    return { out: await x.s.run(feeds), ep: x.ep };
  }
}

function pixels(bitmap, w, h) {
  const c = new OffscreenCanvas(w, h), g = c.getContext('2d', { willReadFrequently: true });
  g.imageSmoothingQuality = 'high'; g.drawImage(bitmap, 0, 0, w, h);
  return g.getImageData(0, 0, w, h).data;
}
function tensor(rgba, w, h, dims) {
  const n = w * h, t = new Float32Array(3 * n);
  for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) t[c * n + i] = (rgba[i * 4 + c] / 255 - MEAN[c]) / STD[c];
  return new ort.Tensor('float32', t, dims);
}

const round = (v, m) => Math.max(m, Math.round(v / m) * m);

async function segment(bitmap, short, label) {
  const W = bitmap.width, H = bitmap.height, k = Math.min(short / Math.min(W, H), 1333 / Math.max(W, H)), w = round(W * k, 32), h = round(H * k, 32);
  const { out, ep } = await run('seg', label, true, {
    pixel_values: tensor(pixels(bitmap, w, h), w, h, [1, 3, h, w]),
    pixel_mask: new ort.Tensor('int64', new BigInt64Array(64 * 64).fill(1n), [1, 64, 64]),
  });
  const { logits, pred_masks: pm, pred_boxes: pb } = out;
  return { ep, pano: panoptic({ logits: logits.data, masks: pm.data, boxes: pb.data, nq: logits.dims[1], nc: logits.dims[2], mh: pm.dims[2], mw: pm.dims[3] }) };
}

// frames: [{ bitmap, pano }]. Depth and camera poses are estimated together, so the views share one frame.
async function build(frames, time = {}) {
  let t = performance.now(); const lap = k => { time[k] = Math.round(performance.now() - t); t = performance.now(); };
  const { width: W, height: H } = frames[0].bitmap, k = 504 / Math.max(W, H), dw = round(W * k, 14), dh = round(H * k, 14), n = dw * dh, c = frames.length;
  const rgba = frames.map(f => pixels(f.bitmap, dw, dh)), input = new Float32Array(c * 3 * n);
  // The first view is the reference and accuracy drops with the angle to it, so the middle of the sweep goes first.
  const mid = c >> 1, order = [mid, ...frames.keys()].filter((v, i) => i === 0 || v !== mid), slot = frames.map((_, i) => order.indexOf(i));
  rgba.forEach((p, i) => input.set(tensor(p, dw, dh, [3, dh, dw]).data, slot[i] * 3 * n));
  const { out, ep } = await run('depth', 'Estimating depth', false, { pixel_values: new ort.Tensor('float32', input, [1, c, 3, dh, dw]) }).catch(e => { e.heavy = true; throw e; });
  const D = out.predicted_depth.data, Q = out.confidence.data, I = out.intrinsics.data, X = out.extrinsics.data;
  lap('depth');
  say('Building the room', null);
  const views = frames.map((f, j) => {
    const i = slot[j];
    return {
      depth: D.slice(i * n, (i + 1) * n), conf: Q.slice(i * n, (i + 1) * n), rgba: rgba[j], pano: f.pano,
      K: { fx: I[i * 9], fy: I[i * 9 + 4], cx: I[i * 9 + 2], cy: I[i * 9 + 5] }, E: c > 1 ? Array.from(X.slice(i * 12, (i + 1) * 12)) : null,
    };
  });
  const scene = reconstruct({ views, dw, dh }), best = scene.camera.view;
  scene.camera.vfov = 2 * Math.atan(dh / 2 / views[best].K.fy) * 180 / Math.PI; scene.camera.aspect = W / H;
  lap('reconstruction');
  scene.debug = { time, ep, views: c };
  return { scene, best };
}

async function photo(bitmap) {
  const t = performance.now(), { pano } = await segment(bitmap, 720, 'Recognizing objects');
  return build([{ bitmap, pano }], { segmentation: Math.round(performance.now() - t) });
}

// ---------- Filming ----------
const LIVE_GPU = 256, LIVE_CPU = 192;
let kept = [];
async function live({ bitmap, keep, time }) {
  const t = performance.now(), gpu = sessions.seg?.ep === 'webgpu';
  const { pano } = await segment(bitmap, gpu ? LIVE_GPU : LIVE_CPU, 'Recognizing objects');
  if (keep) kept.push({ bitmap, pano, time, sharp: sharpness(bitmap) });
  const kinds = new Uint8Array(pano.labels.length), names = [...new Set(pano.segments.map(s => s.kind))];
  for (let i = 0; i < kinds.length; i++) if (pano.labels[i] >= 0) kinds[i] = 1 + names.indexOf(pano.segments[pano.labels[i]].kind);
  // Label position: the pixel of the segment closest to its center, so a label always sits on its object.
  const c = pano.segments.map(() => [0, 0, 0]); pano.labels.forEach((l, i) => { if (l >= 0) { c[l][0] += i % pano.mw; c[l][1] += (i / pano.mw) | 0; c[l][2]++; } });
  const at = c.map(([x, y, n]) => ({ x: x / n, y: y / n, d: Infinity, i: 0 }));
  pano.labels.forEach((l, i) => { if (l >= 0) { const a = at[l], d = (i % pano.mw - a.x) ** 2 + (((i / pano.mw) | 0) - a.y) ** 2; if (d < a.d) { a.d = d; a.i = i; } } });
  const items = pano.segments.map((s, i) => ({ kind: s.kind, area: s.area, x: (at[i].i % pano.mw + .5) / pano.mw, y: (((at[i].i / pano.mw) | 0) + .5) / pano.mh }));
  return { kinds, names, items, mw: pano.mw, mh: pano.mh, ms: Math.round(performance.now() - t), kept: kept.length, ep: sessions.seg.ep };
}
function sharpness(bitmap) {
  const w = 160, h = Math.round(160 * bitmap.height / bitmap.width), p = pixels(bitmap, w, h); let s = 0;
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) { const i = (y * w + x) * 4 + 1, l = 4 * p[i] - p[i - 4] - p[i + 4] - p[i - 4 * w] - p[i + 4 * w]; s += l * l; }
  return s;
}
const slotOf = (f, t0, span, n) => Math.min(n - 1, Math.floor((f.time - t0) / span * n));
async function finish() {
  if (!kept.length) throw new Error('Nothing was recorded. Film for a few seconds.');
  kept.sort((a, b) => a.time - b.time);
  // An upright phone sees a narrower slice of the room: it takes more views for them to overlap.
  const MAX_VIEWS = kept[0].bitmap.height > kept[0].bitmap.width ? 12 : 8;
  // Live detection only looks at some of the pictures. Complete it: first over the whole recording,
  // then over the part that shows more than bare walls.
  const short = sessions.seg?.ep === 'webgpu' ? LIVE_GPU : LIVE_CPU, live = kept.filter(f => f.pano).length, fine = f => f.pano && useful(f.pano);
  for (const pass of [0, 1]) {
    const part = pass ? kept.filter(fine) : kept; if (part.length < 2) break;
    const from = part[0].time, to = part.at(-1).time, missing = [];
    for (let b = 0; b < MAX_VIEWS; b++) {
      const here = kept.filter(f => f.time >= from && f.time <= to && slotOf(f, from, Math.max(1e-3, to - from), MAX_VIEWS) === b), left = here.filter(f => !f.pano);
      if (left.length && !here.some(pass ? fine : f => f.pano)) missing.push(left.reduce((a, f) => f.sharp > a.sharp ? f : a));
    }
    for (const [i, f] of missing.entries()) { say('Recognizing the remaining objects', i / missing.length); f.pano = (await segment(f.bitmap, short, 'quiet')).pano; }
  }
  const known = kept.filter(f => f.pano), good = known.filter(fine), pool = good.length >= 3 ? good : known;
  // The sharpest picture in each time slot, so that the views cover the whole sweep.
  const t0 = pool[0].time, span = Math.max(1e-3, pool.at(-1).time - t0), slots = new Map();
  for (const f of pool) { const b = slotOf(f, t0, span, MAX_VIEWS); if (!slots.has(b) || slots.get(b).sharp < f.sharp) slots.set(b, f); }
  let frames = [...slots.keys()].sort((a, b) => a - b).map(b => slots.get(b)), r;
  try { r = await build(frames); }
  catch (e) {
    if (!e.heavy || frames.length < 4) throw e;
    // Most likely out of memory: start again with half the views.
    console.warn('Retrying with fewer views', e); await sessions.depth?.s.release().catch(() => {}); delete sessions.depth;
    frames = frames.filter((_, i) => i % 2 === 0); r = await build(frames);
  }
  const b = frames[r.best].bitmap, c = new OffscreenCanvas(b.width, b.height); c.getContext('2d').drawImage(b, 0, 0);
  r.picture = await c.convertToBlob({ type: 'image/jpeg', quality: .85 }); r.scene.debug.kept = { saved: kept.length, live, after: known.length - live, useful: good.length, views: frames.map(f => ({ time: +(f.time - kept[0].time).toFixed(1), sees: f.pano.segments.map(s => `${s.kind} ${Math.round(s.area * 100)}%`).join(', ') })), ep: sessions.seg?.ep }; clear(); return r;
}
function clear() { for (const f of kept) f.bitmap.close(); kept = []; }

// One request at a time, in order.
let queue = Promise.resolve();
self.onmessage = ({ data }) => { queue = queue.then(() => handle(data)); };
async function handle(data) {
  const { type, id } = data;
  try {
    if (type === 'photo') { const { scene } = await photo(data.bitmap); data.bitmap.close(); postMessage({ type: 'done', id, scene }); }
    else if (type === 'warm') { await session('seg', 'Recognizing objects', true); postMessage({ type: 'warm', id }); fetchModel(MODELS.depth, 'quiet').catch(() => {}); }
    else if (type === 'live') { const r = await live(data); if (!data.keep) data.bitmap.close(); postMessage({ type: 'live', id, ...r }, [r.kinds.buffer]); }
    else if (type === 'frame') kept.push({ bitmap: data.bitmap, pano: null, time: data.time, sharp: sharpness(data.bitmap) });
    else if (type === 'clear') clear();
    else if (type === 'finish') { const { scene, picture } = await finish(); postMessage({ type: 'done', id, scene, picture }); }
  } catch (e) { console.error(e); postMessage({ type: 'error', id, message: e.message || String(e) }); }
}
