// Calculs lourds hors de l'interface : modeles d'IA puis reconstruction.
import * as ort from '../vendor/ort/ort.webgpu.min.mjs';
import { panoptic, reconstruct } from './recon.js';

ort.env.wasm.wasmPaths = new URL('../vendor/ort/', import.meta.url).href;
ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 1) : 1;
ort.env.logLevel = 'error';

const MODELS = {
  depth: { url: new URL('../models/depth-anything-v3-small-q8.onnx', import.meta.url).href, size: 28941058 },
  seg: { url: new URL('../models/detr-panoptic-fp16.onnx', import.meta.url).href, size: 86559030 },
};
const MEAN = [.485, .456, .406], STD = [.229, .224, .225];
const say = (stage, ratio) => postMessage({ type: 'progress', stage, ratio });

async function fetchModel({ url, size }, label) {
  const cache = await self.caches?.open('room3d-models-v1').catch(() => null);
  const hit = await cache?.match(url);
  if (hit) return new Uint8Array(await hit.arrayBuffer());
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Modèle introuvable (${res.status}) : ${url.split('/').pop()}`);
  const total = +res.headers.get('content-length') || size, parts = []; let got = 0;
  const reader = res.body.getReader();
  for (;;) { const { done, value } = await reader.read(); if (done) break; parts.push(value); got += value.length; say(label, Math.min(1, got / total)); }
  const all = new Uint8Array(got); let o = 0; for (const p of parts) { all.set(p, o); o += p.length; }
  await cache?.put(url, new Response(all)).catch(() => {});     // quota plein : tant pis
  return all;
}

const sessions = {};
async function session(name, label, preferGpu) {
  if (sessions[name]) return sessions[name];
  const bytes = await fetchModel(MODELS[name], label);
  say(`${label} : préparation`, null);
  if (preferGpu && navigator.gpu) {
    const ad = await navigator.gpu.requestAdapter().catch(() => null);
    if (ad?.features.has('shader-f16')) {
      try { return sessions[name] = { s: await ort.InferenceSession.create(bytes, { executionProviders: ['webgpu', 'wasm'] }), ep: 'webgpu' }; }
      catch (e) { console.warn('WebGPU indisponible pour', name, e); }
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
    console.warn('Échec WebGPU, reprise sur le processeur', e);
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

async function analyse(bitmap) {
  const W = bitmap.width, H = bitmap.height, time = {}; let t = performance.now();
  const lap = k => { time[k] = Math.round(performance.now() - t); t = performance.now(); };

  let k = Math.min(720 / Math.min(W, H), 1333 / Math.max(W, H));
  const sw = Math.round(W * k), sh = Math.round(H * k);
  const seg = await run('seg', 'Reconnaissance des objets', true, {
    pixel_values: tensor(pixels(bitmap, sw, sh), sw, sh, [1, 3, sh, sw]),
    pixel_mask: new ort.Tensor('int64', new BigInt64Array(64 * 64).fill(1n), [1, 64, 64]),
  });
  const { logits, pred_masks: pm, pred_boxes: pb } = seg.out;
  const pano = panoptic({ logits: logits.data, masks: pm.data, boxes: pb.data, nq: logits.dims[1], nc: logits.dims[2], mh: pm.dims[2], mw: pm.dims[3] });
  lap('segmentation');

  k = 504 / Math.max(W, H);
  const dw = Math.round(W * k / 14) * 14, dh = Math.round(H * k / 14) * 14, rgba = pixels(bitmap, dw, dh);
  const dep = await run('depth', 'Estimation de la profondeur', false, { pixel_values: tensor(rgba, dw, dh, [1, 1, 3, dh, dw]) });
  const Ki = dep.out.intrinsics.data, K = { fx: Ki[0], fy: Ki[4], cx: Ki[2], cy: Ki[5] };
  lap('profondeur');

  say('Construction de la pièce', null);
  const scene = reconstruct({ depth: dep.out.predicted_depth.data, conf: dep.out.confidence.data, dw, dh, K, pano, rgba });
  scene.camera.vfov = 2 * Math.atan(dh / 2 / K.fy) * 180 / Math.PI; scene.camera.aspect = W / H;
  lap('reconstruction');
  scene.debug = { time, ep: { seg: seg.ep, depth: dep.ep }, segments: pano.segments.map(s => ({ kind: s.kind, score: +s.score.toFixed(2), area: +s.area.toFixed(3) })) };
  return scene;
}

self.onmessage = async ({ data }) => {
  try { postMessage({ type: 'done', id: data.id, scene: await analyse(data.bitmap) }); }
  catch (e) { console.error(e); postMessage({ type: 'error', id: data.id, message: e.message || String(e) }); }
  finally { data.bitmap.close?.(); }
};
