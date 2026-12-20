// node tests/recon.test.mjs folder [room.json]  (folder produced by tests/dump.py)
import { readFileSync } from 'node:fs';
import { panoptic, reconstruct } from '../js/recon.js';
const [dir, truthFile] = process.argv.slice(2);
const f32 = n => { const b = readFileSync(`${dir}/${n}.bin`); return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.length)); };
const m = JSON.parse(readFileSync(`${dir}/meta.json`));
const pano = panoptic({ logits: f32('logits'), masks: f32('masks'), boxes: f32('boxes'), ...m });
console.log('segments:', pano.segments.map(s => `${s.kind}(${s.label}) ${s.score.toFixed(2)} ${(s.area * 100).toFixed(1)}%`).join(' | '));
const t = performance.now();
const r = reconstruct({ depth: f32('depth'), conf: f32('conf'), rgba: readFileSync(`${dir}/rgba.bin`), pano, ...m });
console.log(`reconstruction: ${(performance.now() - t).toFixed(0)} ms`);
const f = v => +v.toFixed(2);
console.log('room', Object.fromEntries(Object.entries(r.room).map(([k, v]) => [k, f(v)])), 'camera', f(r.camera.height));
console.log('walls seen', r.walls.filter(w => w.seen).map(w => w.side).join(' '), '| warnings', r.warnings);
console.log('scale', r.scale.votes.map(v => `${v.why} x${f(v.ratio)}`).join(', '));
for (const o of r.openings) console.log(`${o.type.padEnd(8)} wall ${o.side} width ${f(o.a1 - o.a0)} y ${f(o.y0)}..${f(o.y1)}`);
for (const o of r.objects) console.log(`${o.type.padEnd(8)} pos ${f(o.x)},${f(o.z)} size ${f(o.w)}x${f(o.d)}x${f(o.h)} rot ${(o.rot * 180 / Math.PI).toFixed(0)}${o.cropped ? ' (cropped)' : ''}`);

if (truthFile) {
  // Ground truth: Blender frame (x right, y back, z up), aligned on the corner the camera sees.
  const T = JSON.parse(readFileSync(truthFile)), cam = T.cam.pos, seen = r.walls.filter(w => w.seen).map(w => w.side);
  const want = [['right wall', T.room.w - cam[0]], ['back wall', T.room.d - cam[1]]];
  const dist = s => Math.abs(r.room[s]);
  // The room axes can be assigned in four ways: pick the one that matches (right-handed frame).
  const maps = [['x1', 'z0', o => [o.x, -o.z]], ['z1', 'x1', o => [o.z, o.x]], ['x0', 'z1', o => [-o.x, o.z]], ['z0', 'x0', o => [-o.z, -o.x]]];
  const mp = maps.find(([a, b]) => seen.includes(a) && seen.includes(b));
  if (!mp) { console.log('FAILED: the two corner walls were not found'); process.exit(1); }
  console.log('\n--- compared with ground truth (m) ---');
  let bad = 0; const chk = (n, got, exp, tol) => { const ok = Math.abs(got - exp) <= tol; if (!ok) bad++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${n.padEnd(26)} ${f(got)} / ${f(exp)}`); };
  chk(want[0][0], dist(mp[0]), want[0][1], .4); chk(want[1][0], dist(mp[1]), want[1][1], .4);
  chk('ceiling', r.room.h, T.room.h, .25); chk('camera height', r.camera.height, cam[2], .2);
  for (const type of new Set(T.objects.map(o => o.type))) {
    const a = T.objects.filter(o => o.type === type && !o.hidden), b = r.objects.filter(o => o.type === type);
    chk(`${type} count`, b.length, a.length, 0);
    for (const t of a) {
      const g = b.map(o => ({ o, e: Math.hypot(mp[2](o)[0] - (t.x - cam[0]), mp[2](o)[1] - (t.y - cam[1])) })).sort((p, q) => p.e - q.e)[0];
      if (!g) continue;
      chk(`${type} position error`, g.e, 0, .35); chk(`${type} height`, g.o.h, t.h, .15);
      if (type === 'table') { chk('table width', g.o.w, t.w, .25); chk('table depth', g.o.d, t.d, .2); }
    }
  }
  console.log(bad ? `${bad} out of tolerance` : 'everything within tolerance'); process.exitCode = bad ? 1 : 0;
}
