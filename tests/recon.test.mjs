// node tests/recon.test.mjs folder [truth.json]  (folder produced by tests/dump.py)
import { readFileSync, writeFileSync } from 'node:fs';
import { panoptic, reconstruct, useful } from '../js/recon.js';
const [dir, truthFile] = process.argv.slice(2);
const f32 = n => { const b = readFileSync(`${dir}/${n}.bin`); return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.length)); };
const m = JSON.parse(readFileSync(`${dir}/meta.json`)), f = v => +v.toFixed(2), video = m.views.length > 1;
const all = m.views.map((v, j) => ({ ...v, depth: f32('depth' + j), conf: f32('conf' + j), rgba: readFileSync(`${dir}/rgba${j}.bin`), pano: panoptic({ logits: f32('logits' + j), masks: f32('masks' + j), boxes: f32('boxes' + j), ...v }) }));
const keep = all.filter(v => useful(v.pano)), views = video && keep.length >= 3 ? keep : all;
all.forEach((v, j) => console.log(`view ${j}:`, v.pano.segments.map(s => `${s.kind} ${s.score.toFixed(2)} ${(s.area * 100).toFixed(0)}%`).join(' | ')));
const t = performance.now(), r = reconstruct({ dw: m.dw, dh: m.dh, views });
console.log(`reconstruction: ${(performance.now() - t).toFixed(0)} ms`, video ? `| turn corrections ${views.map(v => v.drift.toFixed(1)).join(' ')}` : '');
console.log('room', Object.fromEntries(Object.entries(r.room).map(([k, v]) => [k, f(v)])), 'camera', f(r.camera.height));
console.log('walls seen', r.walls.filter(w => w.seen).map(w => w.side).join(' '), '| warnings', r.warnings);
console.log('scale', r.scale.votes.map(v => `${v.why} x${f(v.ratio)}`).join(', '));
for (const o of r.openings) console.log(`${o.type.padEnd(8)} wall ${o.side} width ${f(o.a1 - o.a0)} y ${f(o.y0)}..${f(o.y1)}`);
for (const o of r.objects) console.log(`${o.type.padEnd(8)} pos ${f(o.x)},${f(o.z)} size ${f(o.w)}x${f(o.d)}x${f(o.h)} rot ${(o.rot * 180 / Math.PI).toFixed(0)}, ${o.views} view(s)${o.cropped ? ' (cropped)' : ''}`);

if (truthFile) {
  // Ground truth: Blender frame (x right, y back, z up), origin moved below the (average) camera position.
  const T = JSON.parse(readFileSync(truthFile)), cam = video ? [0, 1, 2].map(k => views.reduce((a, v) => a + T.poses[v.frame][k][3], 0) / views.length) : T.cam.pos;
  const seen = r.walls.filter(w => w.seen).map(w => w.side);
  const want = T.objects.filter(o => video || !o.hidden).map(o => ({ ...o, p: [o.x - cam[0], o.y - cam[1]] }));
  // The room axes can be assigned in four ways (right-handed frame): keep the one that places the furniture best.
  const maps = [o => [o.x, -o.z], o => [o.z, o.x], o => [-o.x, o.z], o => [-o.z, -o.x]];
  const miss = (mp, t) => Math.min(3, ...r.objects.filter(o => o.type === t.type).map(o => Math.hypot(mp(o)[0] - t.p[0], mp(o)[1] - t.p[1])));
  const mp = maps.map(mp => [mp, want.reduce((a, t) => a + miss(mp, t), 0)]).sort((a, b) => a[1] - b[1])[0][0];
  console.log('\n--- compared with ground truth (m) ---');
  let bad = 0; const chk = (n, got, exp, tol) => { const ok = Math.abs(got - exp) <= tol; if (!ok) bad++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${n.padEnd(26)} ${f(got)} / ${f(exp)}`); };
  const side = { x1: { x: 1, z: 0 }, x0: { x: -1, z: 0 }, z1: { x: 0, z: 1 }, z0: { x: 0, z: -1 } };
  const truth = { '1,0': ['right wall', T.room.w - cam[0]], '-1,0': ['left wall', cam[0]], '0,1': ['back wall', T.room.d - cam[1]], '0,-1': ['front wall', cam[1]] };
  for (const s of seen) { const [n, d] = truth[mp(side[s]).map(v => v + 0).join()]; chk(n, Math.abs(r.room[s]), d, .4); }
  chk('ceiling', r.room.h, T.room.h, .25); chk('camera height', r.camera.height, cam[2], .2);
  // Furniture positions are measured from the walls, as with a tape measure: the camera position itself is not part of the result.
  const far = {}; for (const s of seen) { const [x, y] = mp(side[s]); far[`${x + 0},${y + 0}`] = Math.abs(r.room[s]); }
  const axis = (v, plus, minus, size, c) => { const e = []; if (plus) e.push(size - (plus - v)); if (minus) e.push(minus + v); return e.length ? e.reduce((a, b) => a + b) / e.length : c + v; };
  const place = o => { const [x, y] = mp(o); return [axis(x, far['1,0'], far['-1,0'], T.room.w, cam[0]), axis(y, far['0,1'], far['0,-1'], T.room.d, cam[1])]; };
  for (const type of new Set([...want.map(o => o.type), ...r.objects.map(o => o.type)])) {
    const a = want.filter(o => o.type === type), b = r.objects.filter(o => o.type === type);
    chk(`${type} count`, b.length, a.length, 0);
    for (const t of a) {
      const g = b.map(o => ({ o, e: Math.hypot(place(o)[0] - t.x, place(o)[1] - t.y) })).sort((p, q) => p.e - q.e)[0]; if (!g) continue;
      chk(`${type} position error${t.hidden ? ' (hidden)' : ''}`, g.e, 0, .35); chk(`${type} height`, g.o.h, t.h, .15);
      if (type === 'table' || (type === 'couch' && video)) { chk(`${type} width`, g.o.w, t.w, .25); chk(`${type} depth`, g.o.d, t.d, .2); }
    }
  }
  console.log(bad ? `${bad} out of tolerance` : 'everything within tolerance'); process.exitCode = bad ? 1 : 0;
}
