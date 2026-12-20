// Room description -> Three.js objects (generic furniture, back towards -z).
import * as THREE from 'three';

const mat = (rgb, rough = .8) => {
  const c = new THREE.Color(); rgb ? c.setRGB(rgb[0] / 255, rgb[1] / 255, rgb[2] / 255, THREE.SRGBColorSpace) : c.set('#9aa5ad');
  return new THREE.MeshStandardMaterial({ color: c, roughness: rough });
};
const shade = (m, k) => { const n = m.clone(); n.color.multiplyScalar(k); return n; };
function box(g, m, w, h, d, x, y, z) {
  const b = new THREE.Mesh(new THREE.BoxGeometry(Math.max(w, .005), Math.max(h, .005), Math.max(d, .005)), m);
  b.position.set(x, y, z); b.castShadow = b.receiveShadow = true; g.add(b); return b;
}
const legs = (g, m, w, d, h, t) => { for (const i of [-1, 1]) for (const j of [-1, 1]) box(g, m, t, h, t, i * (w / 2 - t), h / 2, j * (d / 2 - t)); };

const MAKE = {
  chair(g, m, { w, d, h }) {
    const s = h * .5; legs(g, m, w, d, s, .035); box(g, m, w, .045, d, 0, s, 0);
    for (const i of [-1, 1]) box(g, m, .035, h - s, .03, i * (w / 2 - .035), (h + s) / 2, -d / 2 + .03);
    box(g, m, w - .06, (h - s) * .5, .025, 0, h - (h - s) * .28, -d / 2 + .03);
  },
  table(g, m, { w, d, h }) { box(g, m, w, .04, d, 0, h - .02, 0); legs(g, shade(m, .85), w, d, h - .04, .05); },
  couch(g, m, { w, d, h }) {
    const a = Math.min(.2, w * .14), s = h * .5, b = Math.min(.22, d * .28), n = Math.max(1, Math.round((w - 2 * a) / .75)), c = (w - 2 * a) / n;
    box(g, m, w, s * .72, d, 0, s * .36 + .04, 0); box(g, m, w, h - s * .6, b, 0, (h + s * .6) / 2, -d / 2 + b / 2);
    for (const i of [-1, 1]) box(g, m, a, h * .72, d, i * (w - a) / 2, h * .36 + .04, 0);
    const k = shade(m, 1.12); for (let i = 0; i < n; i++) box(g, k, c - .02, .13, d - b - .02, -w / 2 + a + c * (i + .5), s * .76 + .065, b / 2);
  },
  bed(g, m, { w, d, h }) {
    const s = Math.min(h, .5); box(g, shade(m, .6), w, s * .5, d, 0, s * .25 + .03, 0); box(g, m, w - .04, s * .5, d - .06, 0, s * .75, .02);
    box(g, shade(m, .6), w, Math.max(h, .9), .06, 0, Math.max(h, .9) / 2, -d / 2 + .03);
    const p = new THREE.MeshStandardMaterial({ color: '#f3f3f0', roughness: .9 }), n = w > 1.2 ? 2 : 1;
    for (let i = 0; i < n; i++) box(g, p, w / n - .16, .12, .38, (i - (n - 1) / 2) * w / n, s + .05, -d / 2 + .32);
  },
  cabinet(g, m, { w, d, h }) {
    box(g, m, w, h, d, 0, h / 2, 0); const n = Math.max(1, Math.round(w / .55)), k = shade(m, 1.1), b = shade(m, .35);
    for (let i = 0; i < n; i++) { const x = -w / 2 + w / n * (i + .5); box(g, k, w / n - .02, h - .06, .015, x, h / 2, d / 2 + .006); box(g, b, .015, Math.min(.16, h * .3), .02, x + w / n / 2 - .05, h * .55, d / 2 + .02); }
  },
  shelf(g, m, { w, d, h }) {
    for (const i of [-1, 1]) box(g, m, .025, h, d, i * (w / 2 - .0125), h / 2, 0); box(g, shade(m, .8), w, h, .015, 0, h / 2, -d / 2 + .008);
    const n = Math.max(1, Math.round(h / .36)); for (let i = 0; i <= n; i++) box(g, m, w, .025, d, 0, .0125 + (h - .025) * i / n, 0);
  },
  fridge(g, m, { w, d, h }) { box(g, m, w, h, d, 0, h / 2, 0); box(g, shade(m, .6), w, .012, .01, 0, h * .65, d / 2 + .004); for (const y of [.5, .78]) box(g, shade(m, .4), .02, .25, .03, -w / 2 + .06, h * y, d / 2 + .015); },
  oven(g, m, { w, d, h }) { box(g, m, w, h, d, 0, h / 2, 0); box(g, shade(m, .2), w * .8, h * .42, .012, 0, h * .42, d / 2 + .006); box(g, shade(m, .5), w * .7, .02, .03, 0, h * .72, d / 2 + .02); },
  tv(g, m, { w, d, h }) { box(g, new THREE.MeshStandardMaterial({ color: '#10151a', roughness: .25 }), w, h, d, 0, h / 2, 0); },
  toilet(g, m, { w, d, h }) { box(g, m, w, h * .5, d * .28, 0, h * .75, -d / 2 + d * .14); box(g, m, w * .6, h * .45, d * .6, 0, h * .225, 0); box(g, m, w, .06, d * .72, 0, h * .48, d * .12); },
  plant(g, m, { w, d, h }) {
    const r = Math.min(w, d) / 2, pot = new THREE.Mesh(new THREE.CylinderGeometry(r * .6, r * .45, h * .28, 20), new THREE.MeshStandardMaterial({ color: '#b5673f', roughness: .9 }));
    pot.position.y = h * .14; g.add(pot);
    for (let i = 0; i < 7; i++) { const b = new THREE.Mesh(new THREE.IcosahedronGeometry(r * .5, 1), m), a = i * 2.4; b.position.set(Math.cos(a) * r * .45, h * (.45 + .075 * (i % 6)), Math.sin(a) * r * .45); g.add(b); }
    g.traverse(o => { if (o.isMesh) o.castShadow = true; });
  },
};

export function furniture(o) {
  const g = new THREE.Group(); g.name = o.type; MAKE[o.type](g, mat(o.color), o);
  g.position.set(o.x, o.y || 0, o.z); g.rotation.y = o.rot; g.userData.item = o; return g;
}

// Single-sided walls facing inwards: from outside you can see through them.
export function shell(s) {
  const g = new THREE.Group(); g.name = 'room'; const { x0, x1, z0, z1, h } = s.room, W = x1 - x0, D = z1 - z0, cx = (x0 + x1) / 2, cz = (z0 + z1) / 2;
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(W, D), mat(s.colors.floor, .7)); floor.rotation.x = -Math.PI / 2; floor.position.set(cx, 0, cz); floor.receiveShadow = true; floor.name = 'floor'; g.add(floor);
  // A thin base makes it look like a scale model.
  const base = new THREE.Mesh(new THREE.BoxGeometry(W + .16, .14, D + .16), new THREE.MeshStandardMaterial({ color: '#f4efe6', roughness: .9 })); base.position.set(cx, -.075, cz); base.name = 'base'; g.add(base);
  const wm = mat(s.colors.wall, .95), ghost = wm.clone(); ghost.transparent = true; ghost.opacity = .28;
  const side = { x1: [x1, cz, -Math.PI / 2, D], x0: [x0, cz, Math.PI / 2, D], z1: [cx, z1, Math.PI, W], z0: [cx, z0, 0, W] };
  for (const w of s.walls) {
    const [x, z, r, len] = side[w.side];
    const m = new THREE.Mesh(new THREE.PlaneGeometry(len, h), w.seen ? wm : ghost); m.position.set(x, h / 2, z); m.rotation.y = r; m.receiveShadow = true; m.name = w.seen ? 'wall' : 'assumed wall'; g.add(m);
    if (w.seen) { const n = new THREE.Vector3(Math.sin(r), 0, Math.cos(r)), k = new THREE.Group(); k.name = 'skirting'; k.position.set(x, .045, z).addScaledVector(n, .012); k.rotation.y = r; k.userData.normal = n; box(k, new THREE.MeshStandardMaterial({ color: '#f5f6f6', roughness: .6 }), len, .09, .02, 0, 0, 0); g.add(k); }
  }
  for (const o of s.openings) {
    const [x, z, r] = side[o.side], alongX = o.side[0] === 'z', n = new THREE.Vector3(0, 0, 1).applyAxisAngle(new THREE.Vector3(0, 1, 0), r);
    const lo = alongX ? x0 : z0, hi = alongX ? x1 : z1, a0 = Math.max(lo, o.a0), a1 = Math.min(hi, o.a1), y1 = Math.min(h, o.y1); if (a1 - a0 < .15) continue;
    const q = new THREE.Group(); q.name = o.type;
    const w = a1 - a0, H = y1 - o.y0, a = (a0 + a1) / 2; q.position.set(alongX ? a : x, o.y0 + H / 2, alongX ? z : a).addScaledVector(n, .02); q.rotation.y = r; q.userData.normal = n;
    const white = new THREE.MeshStandardMaterial({ color: '#f5f6f6', roughness: .6 });
    if (o.type === 'door') { box(q, mat(o.color), w, H, .04, 0, 0, 0); const k = mat([60, 60, 62], .3); box(q, k, .1, .02, .05, w / 2 - .12, 1.02 - H / 2 - o.y0, .04); }
    else { box(q, new THREE.MeshStandardMaterial({ color: '#cfe4f2', emissive: '#cfe4f2', emissiveIntensity: .35, roughness: .1 }), w, H, .015, 0, 0, 0); box(q, white, .04, H, .04, 0, 0, 0); for (const i of [-1, 1]) { box(q, white, .05, H, .05, i * (w / 2 - .025), 0, 0); box(q, white, w, .05, .05, 0, i * (H / 2 - .025), 0); } }
    g.add(q);
  }
  return g;
}
