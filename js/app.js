import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { furniture, shell } from './build.js';
import { SIZES } from './recon.js';
import { film } from './film.js';
import { listRooms, readRoom, writeRoom, removeRoom, protect } from './store.js';

const $ = id => document.getElementById(id);
const NAMES = { chair: 'Chair', couch: 'Sofa', table: 'Table', bed: 'Bed', cabinet: 'Cabinet', shelf: 'Shelf', fridge: 'Fridge', oven: 'Oven', tv: 'Screen', toilet: 'Toilet', plant: 'Plant' };
const m2 = v => v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

// ---------- 3D view ----------
const view = $('view'), renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
renderer.setPixelRatio(Math.min(2, devicePixelRatio)); renderer.shadowMap.enabled = true; view.append(renderer.domElement);
const scene = new THREE.Scene(), BACK = new THREE.Color('#0e4a4a');
const hemi = new THREE.HemisphereLight('#ffffff', '#d8d2c8', 3.1), sun = new THREE.DirectionalLight('#fff6e8', 1.1);
sun.castShadow = true; sun.shadow.mapSize.set(2048, 2048); sun.shadow.bias = -.0005; sun.shadow.normalBias = .03; scene.add(hemi, sun, sun.target);
const persp = new THREE.PerspectiveCamera(45, 1, .05, 100), ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, .05, 100);
let camera = persp, controls = new OrbitControls(persp, renderer.domElement), mode = '3d', dirty = true;
controls.addEventListener('change', () => { dirty = true; });

let S = null, root = null, selected = null;
const outline = new THREE.Box3Helper(new THREE.Box3(), '#ff5a4d'); outline.visible = false; scene.add(outline);

function rebuild() {
  if (root) { scene.remove(root); root.traverse(o => { o.geometry?.dispose(); }); }
  root = new THREE.Group(); root.name = 'room3d'; root.add(shell(S)); for (const o of S.objects) root.add(furniture(o)); scene.add(root);
  const { x0, x1, z0, z1, h } = S.room, c = new THREE.Vector3((x0 + x1) / 2, 0, (z0 + z1) / 2), r = Math.max(x1 - x0, z1 - z0);
  sun.target.position.copy(c); sun.position.set(c.x - r * .3, h * 2.6, c.z - r * .2); const k = sun.shadow.camera; k.left = k.bottom = -r; k.right = k.top = r; k.far = h * 6; k.updateProjectionMatrix();
  showSelection(); summary(); dirty = true;
}
function setMode(next) {
  mode = next; document.querySelectorAll('[data-mode]').forEach(b => b.setAttribute('aria-pressed', b.dataset.mode === next));
  const { x0, x1, z0, z1, h } = S.room, c = new THREE.Vector3((x0 + x1) / 2, h * .35, (z0 + z1) / 2), r = Math.hypot(x1 - x0, z1 - z0);
  controls.dispose(); camera = next === 'plan' ? ortho : persp;
  // OrbitControls re-aims the camera as soon as it is created, so the camera is placed afterwards.
  controls = new OrbitControls(camera, renderer.domElement); controls.target.copy(c);
  if (next === 'photo') {
    // Same viewpoint as the camera, to judge the result at a glance.
    const { ax, up, az } = S.camera.axes, B = new THREE.Matrix4().makeBasis(...[0, 1, 2].map(i => new THREE.Vector3(ax[i], up[i], az[i])));
    controls.enabled = false; persp.position.set(...S.camera.pos); persp.quaternion.setFromRotationMatrix(B);
  } else if (next === '3d') {
    // Slightly raised, from the corner that shows the most walls, doors and windows.
    const worth = k => (S.walls.find(w => w.side === k).seen ? 1 : 0) + 2 * S.openings.filter(o => o.side === k).length, sx = worth('x1') >= worth('x0') ? -1 : 1, sz = worth('z1') >= worth('z0') ? -1 : 1;
    persp.position.set(c.x + sx * r * .8, h * .6 + r * .75, c.z + sz * r * .95); controls.update();
  } else {
    controls.target.y = 0; ortho.position.set(c.x, 20, c.z); ortho.zoom = 1; controls.enableRotate = false;
    controls.mouseButtons.LEFT = THREE.MOUSE.PAN; controls.touches.ONE = THREE.TOUCH.PAN; controls.update();
  }
  controls.maxPolarAngle = Math.PI * .49; controls.addEventListener('change', () => { dirty = true; }); resize();
}
function resize() {
  const w = view.clientWidth, h = view.clientHeight; if (!w || !h) return; renderer.setSize(w, h);
  if (S) {
    const { x0, x1, z0, z1 } = S.room, a = w / h, s = Math.max((z1 - z0) / 2, (x1 - x0) / 2 / a) * 1.2;
    ortho.left = -s * a; ortho.right = s * a; ortho.top = s; ortho.bottom = -s; ortho.updateProjectionMatrix();
    // In photo view the whole picture fits the frame, whatever its aspect ratio.
    const t = Math.tan(S.camera.vfov * Math.PI / 360); persp.fov = mode === 'photo' ? Math.atan(t * Math.max(1, S.camera.aspect / a)) * 360 / Math.PI : a < 1 ? 58 : 42;
  }
  persp.aspect = w / h; persp.updateProjectionMatrix(); dirty = true;
}
// Doors and windows disappear with their wall when seen from outside.
const from = new THREE.Vector3();
function facing(cam) { for (const q of root?.children[0].children || []) if (q.userData.normal) q.visible = !cam || from.subVectors(cam.position, q.position).dot(q.userData.normal) > 0; }
new ResizeObserver(resize).observe(view);
renderer.setAnimationLoop(now => { sway(now); if (dirty) { dirty = false; facing(camera); renderer.render(scene, camera); tags(); } });

// ---------- Example room, shown until the visitor films ----------
const still = matchMedia('(prefers-reduced-motion: reduce)'); let swayed = 0, touched = false;
const onExample = () => S?.example && document.body.dataset.state === 'empty';
function sway(now) {
  // Never while filming: the graphics chip is busy with the detection.
  if (!onExample() || touched || still.matches || $('film').open || now - swayed < 33) return;
  swayed = now; frame(Math.sin(now / 5000) * .22);
}
function frame(turn) {
  const c = controls.target, p = S.example, a = p.angle + turn, phone = innerWidth <= 800, k = phone ? 1.02 : 1.09, y = p.y * (phone ? 1.1 : .96);
  persp.position.set(c.x + Math.sin(a) * p.far * k, y, c.z + Math.cos(a) * p.far * k); persp.lookAt(c); dirty = true;
}
const tag = new THREE.Vector3();
function tags() {
  const box = $('tags'), on = onExample(); box.hidden = !on; if (!on) return;
  while (box.children.length < S.objects.length) box.append(document.createElement('span')); while (box.children.length > S.objects.length) box.lastChild.remove();
  const placed = [];
  S.objects.forEach((o, i) => {
    const e = box.children[i]; if (e.textContent !== NAMES[o.type]) { e.textContent = NAMES[o.type]; e.dataset.type = o.type; }
    tag.set(o.x, o.type === 'table' ? o.h : o.h + .12, o.z).project(camera); const x = (tag.x + 1) / 2 * view.clientWidth, y = (1 - tag.y) / 2 * view.clientHeight;
    e.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) translate(-50%, -100%)`;
    // A label never covers another one.
    const free = placed.every(q => Math.abs(q[0] - x) > 62 || Math.abs(q[1] - y) > 32); e.style.opacity = free ? 1 : 0; if (free) placed.push([x, y]);
  });
}
renderer.domElement.addEventListener('pointerdown', () => { touched = true; }, true);
let sample = null;
function home() {
  S = structuredClone(sample); S.example = {}; R = null; selected = null; touched = false; $('photo').removeAttribute('src'); rebuild(); setMode('3d');
  const c = controls.target, p = persp.position; Object.assign(S.example, { angle: Math.atan2(p.x - c.x, p.z - c.z), far: Math.hypot(p.x - c.x, p.z - c.z), y: p.y }); frame(0);
}

// ---------- Selection and dragging ----------
const ray = new THREE.Raycaster(), ptr = new THREE.Vector2(), ground = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), hit = new THREE.Vector3(); let drag = null;
function aim(e) { const r = renderer.domElement.getBoundingClientRect(); ptr.set((e.clientX - r.left) / r.width * 2 - 1, 1 - (e.clientY - r.top) / r.height * 2); ray.setFromCamera(ptr, camera); }
const groupOf = item => root?.children.find(g => g.userData.item === item);
renderer.domElement.addEventListener('pointerdown', e => {
  if (!S || e.button) return; aim(e); const f = ray.intersectObjects(root.children.filter(g => g.userData.item), true)[0];
  let g = f?.object; while (g && !g.userData.item) g = g.parent; select(g?.userData.item || null);
  if (g) { ground.constant = -f.point.y; drag = { item: g.userData.item, dx: g.position.x - f.point.x, dz: g.position.z - f.point.z }; controls.enabled = false; renderer.domElement.setPointerCapture(e.pointerId); }
}, true);
renderer.domElement.addEventListener('pointermove', e => {
  if (!drag) return; aim(e); if (!ray.ray.intersectPlane(ground, hit)) return; const o = drag.item, q = S.room;
  drag.moved = true; o.x = Math.min(q.x1, Math.max(q.x0, hit.x + drag.dx)); o.z = Math.min(q.z1, Math.max(q.z0, hit.z + drag.dz)); groupOf(o).position.set(o.x, o.y || 0, o.z); showSelection();
});
for (const n of ['pointerup', 'pointercancel']) renderer.domElement.addEventListener(n, () => { if (drag) { if (drag.moved) keep(); drag = null; controls.enabled = mode !== 'photo'; } });

function select(o) { selected = o; showSelection(); summary(); }
function showSelection() {
  const g = selected && groupOf(selected); outline.visible = !!g; if (g) { g.updateMatrixWorld(true); outline.box.setFromObject(g); }
  $('edit').hidden = !selected; dirty = true;
  if (selected && !$('edit').contains(document.activeElement)) { $('e-type').value = selected.type; for (const k of 'wdh') $(`e-${k}`).value = Math.round(selected[k] * 100); $('e-rot').value = Math.round(selected.rot * 180 / Math.PI); }
}
for (const k of 'wdh') $(`e-${k}`).addEventListener('change', e => { const v = +e.target.value / 100; if (selected && v >= .02 && v < 10) { selected[k] = v; rebuild(); keep(); } });
$('e-rot').addEventListener('input', e => { if (selected) { selected.rot = +e.target.value * Math.PI / 180; groupOf(selected).rotation.y = selected.rot; showSelection(); keep(); } });
$('e-type').addEventListener('change', e => { if (selected) { selected.type = e.target.value; rebuild(); keep(); } });
$('e-del').addEventListener('click', () => { S.objects.splice(S.objects.indexOf(selected), 1); selected = null; rebuild(); keep(); });
for (const id of ['e-type', 'add']) for (const [k, v] of Object.entries(NAMES)) $(id).append(new Option(v, k));
$('add').addEventListener('change', e => {
  const t = e.target.value; e.target.value = ''; if (!t || !S) return; const q = S.room, z = SIZES[t];
  const o = { type: t, x: (q.x0 + q.x1) / 2, z: (q.z0 + q.z1) / 2, y: t === 'tv' ? 1 : 0, rot: 0, w: z.w[0], d: z.d[0], h: z.h[0], color: null }; S.objects.push(o); selected = o; rebuild(); keep();
});

// ---------- Summary and scale ----------
function summary() {
  if (!S) return; const { x0, x1, z0, z1, h } = S.room, W = x1 - x0, D = z1 - z0;
  $('dims').textContent = `${m2(W)} × ${m2(D)} m`; $('area').textContent = `${m2(W * D)} m², ${m2(h)} m ceiling${S.ceilingSeen ? '' : ' (assumed)'}`;
  const warn = [...S.warnings]; if (S.objects.some(o => o.cropped)) warn.push('An item is cut off by the edge of the picture: check its size.'); $('warn').hidden = !warn.length; $('warn').textContent = warn.join(' ');
  const ul = $('list'); ul.textContent = '';
  for (const o of S.objects) { const b = document.createElement('button'); b.type = 'button'; b.setAttribute('aria-pressed', o === selected); const a = document.createElement('span'), c = document.createElement('span'); a.textContent = NAMES[o.type]; a.style.setProperty('--tint', o.color ? `rgb(${o.color})` : '#9aa5ad'); c.textContent = `${Math.round(o.w * 100)} × ${Math.round(o.d * 100)} × ${Math.round(o.h * 100)} cm`; b.append(a, c); b.onclick = () => select(o); const li = document.createElement('li'); li.append(b); ul.append(li); }
  if (!S.objects.length) ul.innerHTML = '<li class="none">No furniture recognized. Add it by hand.</li>';
  const ref = $('ref'), old = ref.value, list = refs(); ref.textContent = ''; list.forEach((r, i) => ref.append(new Option(r.name, i))); if (old && list[old]) ref.value = old; showRef();
}
function refs() {
  const { x0, x1, z0, z1, h } = S.room, out = [];
  if (S.ceilingSeen) out.push({ name: 'Ceiling height', v: h });
  for (const o of S.openings) out.push({ name: o.type === 'door' ? 'Door height' : 'Window width', v: o.type === 'door' ? o.y1 - o.y0 : o.a1 - o.a0 });
  if (selected) out.push({ name: `Width of the selected ${NAMES[selected.type].toLowerCase()}`, v: selected.w });
  out.push({ name: 'Room side A', v: x1 - x0 }, { name: 'Room side B', v: z1 - z0 }); return out;
}
function showRef() { const r = refs()[$('ref').value || 0]; if (document.activeElement !== $('real')) $('real').value = Math.round(r.v * 100); }
$('ref').addEventListener('change', showRef);
$('scale').addEventListener('submit', e => {
  e.preventDefault(); const r = refs()[$('ref').value || 0], k = +$('real').value / 100 / r.v; if (!(k > .2 && k < 5)) return;
  for (const n of Object.keys(S.room)) if (n !== 'h' || S.ceilingSeen) S.room[n] *= k;
  for (const o of S.openings) for (const n of ['a0', 'a1', 'y0', 'y1']) o[n] *= k; for (const o of S.objects) for (const n of ['x', 'y', 'z', 'w', 'd', 'h']) o[n] *= k;
  S.camera.height *= k; S.camera.pos = S.camera.pos.map(v => v * k); $('real').blur(); rebuild(); setMode(mode); keep();
});

// ---------- Saved rooms ----------
// Every change is saved on its own, in this browser only. R is the saved room on screen.
let R = null, timer = 0, writing = Promise.resolve(), removed = null, unsaved = null;
function saved(text, bad) { $('saved').textContent = text; $('saved').classList.toggle('bad', !!bad); }
function keep() { if (!R) return; unsaved = R; R.updated = Date.now(); saved('Saving…'); clearTimeout(timer); timer = setTimeout(flush, 400); }
function flush() {
  if (!timer) return writing; clearTimeout(timer); timer = 0; const r = R, at = r.updated;
  // One write at a time, so that an older version never lands after a newer one.
  return writing = writing.then(() => writeRoom(r)).then(() => { if (unsaved === r && r.updated === at) { unsaved = null; spare(null); } if (R === r && !timer) saved('Saved in this browser'); return rooms(); })
    .catch(() => { if (R === r) saved('This browser can’t save the room. Export it before you close the page.', true); });
}
// A closing page cuts off the write in progress. This small copy is written at once, and picked up at the next visit.
function spare(r) { try { r ? localStorage.setItem('room3d-unsaved', JSON.stringify({ ...r, picture: null })) : localStorage.removeItem('room3d-unsaved'); } catch { /* storage refused */ } }
function leave() { if (unsaved) spare(unsaved); flush(); }
addEventListener('visibilitychange', () => { if (document.hidden) leave(); }); addEventListener('pagehide', leave);
async function recover() {
  try {
    const r = JSON.parse(localStorage.getItem('room3d-unsaved')); if (!r) return; const old = await readRoom(r.id);
    if (!old || old.updated < r.updated) await writeRoom({ ...r, picture: old?.picture || null }); spare(null);
  } catch { /* nothing to pick up */ }
}
async function names() { try { return new Set((await listRooms()).map(r => r.name)); } catch { return new Set(); } }
async function unused(base, n) { const all = await names(); let name = n ? `${base} ${n}` : base; for (n ||= 1; all.has(name);) name = `${base} ${++n}`; return name; }
// A small picture is enough to recognize the room.
async function small(blob) {
  try {
    const b = await createImageBitmap(blob, { imageOrientation: 'from-image' }), k = Math.min(1, 800 / Math.max(b.width, b.height)), c = document.createElement('canvas');
    c.width = Math.round(b.width * k); c.height = Math.round(b.height * k); c.getContext('2d').drawImage(b, 0, 0, c.width, c.height); b.close();
    return await new Promise(ok => c.toBlob(ok, 'image/jpeg', .82));
  } catch { return null; }
}
async function create(scene, name, picture) {
  const r = { id: crypto.randomUUID?.() || `${Date.now()}-${Math.random()}`, name, created: Date.now(), updated: Date.now(), scene, picture };
  flush(); R = r; $('name').value = name; keep(); await flush(); protect();
}
async function openRoom(id) {
  await flush(); let r; try { r = await readRoom(id); } catch { /* handled below */ } if (!r) return rooms();
  job++; R = r; S = r.scene; window.room3d = S; selected = null; removed = null; $('error').hidden = true; $('name').value = r.name; saved('Saved in this browser');
  r.picture ? show(r.picture) : $('photo').removeAttribute('src'); idle(); rebuild(); setMode('3d'); rooms(); document.querySelector('aside').scrollTop = 0; scrollTo(0, 0);
}
async function rooms() {
  let all = []; try { all = await listRooms(); } catch { /* no storage: no list */ }
  const ul = $('room-list'); for (const i of ul.querySelectorAll('img')) URL.revokeObjectURL(i.src); ul.textContent = ''; $('rooms').hidden = !all.length && !removed;
  const button = (text, label, act) => { const b = document.createElement('button'); b.type = 'button'; b.textContent = text; if (label) b.setAttribute('aria-label', label); b.onclick = act; return b; };
  if (removed) { const li = document.createElement('li'), t = document.createElement('span'); li.className = 'gone'; t.textContent = `“${removed.name}” deleted.`; li.append(t, button('Undo', '', async () => { const r = removed; removed = null; await writeRoom(r).catch(() => {}); rooms(); })); ul.append(li); }
  for (const r of all) {
    const li = document.createElement('li'), b = button('', '', () => openRoom(r.id)), i = document.createElement('img'), t = document.createElement('span'), n = document.createElement('strong'), d = document.createElement('small'), q = r.scene.room;
    i.alt = ''; if (r.picture) i.src = URL.createObjectURL(r.picture); n.textContent = r.name;
    d.textContent = `${m2(q.x1 - q.x0)} × ${m2(q.z1 - q.z0)} m, ${new Date(r.updated).toLocaleDateString('en-US', { day: 'numeric', month: 'short', year: 'numeric' })}`;
    if (r.id === R?.id) b.setAttribute('aria-current', 'true');
    t.append(n, d); b.append(i, t); li.append(b, button('Delete', `Delete ${r.name}`, () => drop(r.id))); ul.append(li);
  }
}
async function drop(id) {
  await flush(); try { const r = await readRoom(id); await removeRoom(id); removed = r; } catch { return; }
  if (R?.id === id) sample ? (home(), idle()) : location.reload(); await rooms(); $('room-list').querySelector('.gone button')?.focus();
}
$('name').addEventListener('input', e => { if (R && e.target.value.trim()) { R.name = e.target.value.trim(); keep(); } });
$('name').addEventListener('change', e => { if (R) e.target.value = R.name; });
$('copy').addEventListener('click', async () => {
  if (!R) return; await flush(); const r = R, name = await unused(`${r.name.replace(/ \(copy( \d+)?\)$/, '')} (copy)`, 0); if (R !== r) return;
  S = structuredClone(S); window.room3d = S; selected = null; rebuild(); await create(S, name, r.picture); $('name').focus(); $('name').select();
});

// ---------- Analysis ----------
let worker = null, job = 0, film_ = null, source = 'Room', shot = null;
function status(text, ratio) { $('busy').hidden = !text; $('stage').textContent = text || ''; const b = $('bar'); if (ratio == null) b.removeAttribute('value'); else b.value = ratio; }
function idle() { status(''); document.body.dataset.state = S && !S.example ? 'ready' : 'empty'; dirty = true; }
function fail(msg) { film_?.close(); film_ = null; idle(); if (R?.picture) show(R.picture); $('error').hidden = false; $('error').textContent = msg; }
function show(picture) { shot = picture; if ($('photo').src) URL.revokeObjectURL($('photo').src); $('photo').src = URL.createObjectURL(picture); }
function busy(picture) { $('error').hidden = true; if (picture) show(picture); document.body.dataset.state = 'busy'; dirty = true; status('Loading', null); }
function engine() {
  if (worker) return worker;
  worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
  worker.onerror = e => { worker = null; fail(`The analysis stopped: ${e.message || 'not enough memory, or the browser is too old'}.`); };
  worker.onmessage = ({ data }) => {
    if (data.type === 'progress') return film_ ? film_.progress(data.stage, data.ratio) : status(data.stage, data.ratio);
    if (data.type === 'live' || data.type === 'warm') return film_?.reply(data);
    if (data.id !== job) return; if (data.type === 'error') return fail(data.message);
    if (data.picture) show(data.picture);
    flush(); S = data.scene; R = null; selected = null; removed = null; idle(); window.room3d = S; rebuild(); setMode('3d'); added(S);
  };
  return worker;
}
async function added(scene) {
  const id = job, from = source, picture = shot && await small(shot), name = await unused(from, from === 'Room' ? 1 : 0); if (id === job && S === scene) create(scene, name, picture);
}
async function analyze(blob) {
  let bmp;
  try { bmp = await createImageBitmap(blob, { imageOrientation: 'from-image' }); } catch { return fail('This image can’t be read. Try a JPEG, PNG or WebP file.'); }
  // No need to keep 12 MP: the models work at a much lower resolution.
  const k = Math.min(1, 1600 / Math.max(bmp.width, bmp.height)); if (k < 1) { const b = await createImageBitmap(bmp, { resizeWidth: Math.round(bmp.width * k), resizeHeight: Math.round(bmp.height * k), resizeQuality: 'high' }); bmp.close(); bmp = b; }
  busy(blob); engine().postMessage({ type: 'photo', id: ++job, bitmap: bmp }, [bmp]);
}
// Films with the camera, or goes through a video file when one is given.
function startFilm(file) {
  $('error').hidden = true; const id = ++job;
  film_ = film({
    file, send: (m, transfer) => engine().postMessage({ id, ...m }, transfer || []),
    done: picture => { film_ = null; busy(picture); worker.postMessage({ type: 'finish', id }); },
    cancel: () => { film_ = null; worker?.postMessage({ type: 'clear' }); }, fail,
  });
}
const open = (f, name = 'Room') => { source = name; return f && (f.type.startsWith('video/') ? startFilm(f) : analyze(f)); };
$('file').addEventListener('change', e => { const f = e.target.files[0]; e.target.value = ''; open(f); });
$('camera').addEventListener('click', () => { source = 'Room'; startFilm(); });
$('demo').addEventListener('click', async () => open(await (await fetch('tests/sweep.mp4')).blob(), 'Sample room'));
addEventListener('dragover', e => e.preventDefault()); addEventListener('drop', e => { e.preventDefault(); open(e.dataTransfer.files[0]); });

// ---------- Toolbar and export ----------
document.querySelectorAll('[data-mode]').forEach(b => b.addEventListener('click', () => setMode(b.dataset.mode)));
function save(blob, name) { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000); }
$('glb').addEventListener('click', async () => { try { facing(null); dirty = true; save(new Blob([await new GLTFExporter().parseAsync(root, { binary: true })], { type: 'model/gltf-binary' }), 'room.glb'); } catch (e) { fail(`Export failed: ${e.message}`); } });
$('png').addEventListener('click', () => { outline.visible = false; scene.background = BACK; renderer.render(scene, camera); renderer.domElement.toBlob(b => save(b, 'room.png')); scene.background = null; showSelection(); });
fetch('js/example.json').then(r => r.json()).then(s => { sample = s; if (!S) home(); }).catch(() => {});
recover().then(rooms);
window.room3dView = { setMode, open, exportGlb: () => new GLTFExporter().parseAsync(root, { binary: true }) };
