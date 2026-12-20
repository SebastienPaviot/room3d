import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { furniture, shell } from './build.js';
import { SIZES } from './recon.js';

const $ = id => document.getElementById(id);
const NAMES = { chair: 'Chaise', couch: 'Canapé', table: 'Table', bed: 'Lit', cabinet: 'Meuble bas', shelf: 'Étagère', fridge: 'Réfrigérateur', oven: 'Four', tv: 'Écran', toilet: 'Toilettes', plant: 'Plante' };
const m2 = v => v.toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

// ---------- Vue 3D ----------
const view = $('view'), renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
renderer.setPixelRatio(Math.min(2, devicePixelRatio)); renderer.shadowMap.enabled = true; view.append(renderer.domElement);
const scene = new THREE.Scene(); scene.background = new THREE.Color('#d5dde3');
const hemi = new THREE.HemisphereLight('#ffffff', '#cfc8bd', 2.7), sun = new THREE.DirectionalLight('#fff6e8', 1.1);
sun.castShadow = true; sun.shadow.mapSize.set(2048, 2048); sun.shadow.bias = -.0005; sun.shadow.normalBias = .03; scene.add(hemi, sun, sun.target);
const persp = new THREE.PerspectiveCamera(45, 1, .05, 100), ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, .05, 100);
let camera = persp, controls = new OrbitControls(persp, renderer.domElement), mode = '3d', dirty = true;
controls.addEventListener('change', () => { dirty = true; });

let S = null, root = null, selected = null;
const outline = new THREE.Box3Helper(new THREE.Box3(), '#1746d1'); outline.visible = false; scene.add(outline);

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
  // OrbitControls reoriente la camera des sa creation : on la place ensuite.
  controls = new OrbitControls(camera, renderer.domElement); controls.target.copy(c);
  if (next === 'photo') {
    // Meme point de vue que la photo : permet de juger le resultat d'un coup d'oeil.
    const { ax, up, az } = S.camera.axes, B = new THREE.Matrix4().makeBasis(...[0, 1, 2].map(i => new THREE.Vector3(ax[i], up[i], az[i])));
    controls.enabled = false; persp.position.set(0, S.camera.height, 0); persp.quaternion.setFromRotationMatrix(B);
  } else if (next === '3d') {
    // Depuis le cote oppose au coin vu sur la photo, un peu en hauteur.
    const seen = k => S.walls.find(w => w.side === k).seen, sx = seen('x1') || !seen('x0') ? -1 : 1, sz = seen('z1') || !seen('z0') ? -1 : 1;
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
    // En vue photo, l'image entiere tient dans le cadre, quel que soit son format.
    const t = Math.tan(S.camera.vfov * Math.PI / 360); persp.fov = mode === 'photo' ? Math.atan(t * Math.max(1, S.camera.aspect / a)) * 360 / Math.PI : a < 1 ? 58 : 42;
  }
  persp.aspect = w / h; persp.updateProjectionMatrix(); dirty = true;
}
new ResizeObserver(resize).observe(view);
renderer.setAnimationLoop(() => { if (dirty) { dirty = false; renderer.render(scene, camera); } });

// ---------- Selection et deplacement ----------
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
  o.x = Math.min(q.x1, Math.max(q.x0, hit.x + drag.dx)); o.z = Math.min(q.z1, Math.max(q.z0, hit.z + drag.dz)); groupOf(o).position.set(o.x, o.y || 0, o.z); showSelection();
});
for (const n of ['pointerup', 'pointercancel']) renderer.domElement.addEventListener(n, () => { if (drag) { drag = null; controls.enabled = mode !== 'photo'; } });

function select(o) { selected = o; showSelection(); summary(); }
function showSelection() {
  const g = selected && groupOf(selected); outline.visible = !!g; if (g) { g.updateMatrixWorld(true); outline.box.setFromObject(g); }
  $('edit').hidden = !selected; dirty = true;
  if (selected && !$('edit').contains(document.activeElement)) { $('e-type').value = selected.type; for (const k of 'wdh') $(`e-${k}`).value = Math.round(selected[k] * 100); $('e-rot').value = Math.round(selected.rot * 180 / Math.PI); }
}
for (const k of 'wdh') $(`e-${k}`).addEventListener('change', e => { const v = +e.target.value / 100; if (selected && v >= .02 && v < 10) { selected[k] = v; rebuild(); } });
$('e-rot').addEventListener('input', e => { if (selected) { selected.rot = +e.target.value * Math.PI / 180; groupOf(selected).rotation.y = selected.rot; showSelection(); } });
$('e-type').addEventListener('change', e => { if (selected) { selected.type = e.target.value; rebuild(); } });
$('e-del').addEventListener('click', () => { S.objects.splice(S.objects.indexOf(selected), 1); selected = null; rebuild(); });
for (const id of ['e-type', 'add']) for (const [k, v] of Object.entries(NAMES)) $(id).append(new Option(v, k));
$('add').addEventListener('change', e => {
  const t = e.target.value; e.target.value = ''; if (!t || !S) return; const q = S.room, z = SIZES[t];
  const o = { type: t, x: (q.x0 + q.x1) / 2, z: (q.z0 + q.z1) / 2, y: t === 'tv' ? 1 : 0, rot: 0, w: z.w[0], d: z.d[0], h: z.h[0], color: null }; S.objects.push(o); selected = o; rebuild();
});

// ---------- Resume et echelle ----------
function summary() {
  if (!S) return; const { x0, x1, z0, z1, h } = S.room, W = x1 - x0, D = z1 - z0;
  $('dims').textContent = `${m2(W)} × ${m2(D)} m`; $('area').textContent = `${m2(W * D)} m², ${m2(h)} m sous plafond${S.ceilingSeen ? '' : ' (supposé)'}`;
  const warn = [...S.warnings]; if (S.objects.some(o => o.cropped)) warn.push('Un meuble est coupé par le bord de la photo : sa taille est à vérifier.'); $('warn').hidden = !warn.length; $('warn').textContent = warn.join(' ');
  const ul = $('list'); ul.textContent = '';
  for (const o of S.objects) { const b = document.createElement('button'); b.type = 'button'; b.setAttribute('aria-pressed', o === selected); const a = document.createElement('span'), c = document.createElement('span'); a.textContent = NAMES[o.type]; c.textContent = `${Math.round(o.w * 100)} × ${Math.round(o.d * 100)} × ${Math.round(o.h * 100)} cm`; b.append(a, c); b.onclick = () => select(o); const li = document.createElement('li'); li.append(b); ul.append(li); }
  if (!S.objects.length) ul.innerHTML = '<li class="none">Aucun meuble reconnu. Ajoute-les à la main.</li>';
  const ref = $('ref'), old = ref.value, list = refs(); ref.textContent = ''; list.forEach((r, i) => ref.append(new Option(r.name, i))); if (old && list[old]) ref.value = old; showRef();
}
function refs() {
  const { x0, x1, z0, z1, h } = S.room, out = [];
  if (S.ceilingSeen) out.push({ name: 'Hauteur sous plafond', v: h });
  for (const o of S.openings) out.push({ name: o.type === 'door' ? 'Hauteur de la porte' : 'Largeur de la fenêtre', v: o.type === 'door' ? o.y1 - o.y0 : o.a1 - o.a0 });
  if (selected) out.push({ name: `Largeur : ${NAMES[selected.type].toLowerCase()} sélectionné(e)`, v: selected.w });
  out.push({ name: 'Côté A de la pièce', v: x1 - x0 }, { name: 'Côté B de la pièce', v: z1 - z0 }); return out;
}
function showRef() { const r = refs()[$('ref').value || 0]; if (document.activeElement !== $('real')) $('real').value = Math.round(r.v * 100); }
$('ref').addEventListener('change', showRef);
$('scale').addEventListener('submit', e => {
  e.preventDefault(); const r = refs()[$('ref').value || 0], k = +$('real').value / 100 / r.v; if (!(k > .2 && k < 5)) return;
  for (const n of Object.keys(S.room)) if (n !== 'h' || S.ceilingSeen) S.room[n] *= k;
  for (const o of S.openings) for (const n of ['a0', 'a1', 'y0', 'y1']) o[n] *= k; for (const o of S.objects) for (const n of ['x', 'y', 'z', 'w', 'd', 'h']) o[n] *= k;
  S.camera.height *= k; $('real').blur(); rebuild(); setMode(mode);
});

// ---------- Analyse d'une image ----------
let worker = null, job = 0;
function status(text, ratio) { $('busy').hidden = !text; $('stage').textContent = text || ''; const b = $('bar'); if (ratio == null) b.removeAttribute('value'); else b.value = ratio; }
function fail(msg) { status(''); $('error').hidden = false; $('error').textContent = msg; }
async function analyse(blob) {
  $('error').hidden = true; let bmp;
  try { bmp = await createImageBitmap(blob, { imageOrientation: 'from-image' }); } catch { return fail('Cette image ne peut pas être lue. Essaie un fichier JPEG, PNG ou WebP.'); }
  // Inutile de garder 12 Mpx : les modeles travaillent bien en dessous.
  const k = Math.min(1, 1600 / Math.max(bmp.width, bmp.height)); if (k < 1) { const b = await createImageBitmap(bmp, { resizeWidth: Math.round(bmp.width * k), resizeHeight: Math.round(bmp.height * k), resizeQuality: 'high' }); bmp.close(); bmp = b; }
  if ($('photo').src) URL.revokeObjectURL($('photo').src); $('photo').src = URL.createObjectURL(blob);
  document.body.dataset.state = 'busy'; status('Chargement', null);
  if (!worker) {
    worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
    worker.onerror = e => { worker = null; document.body.dataset.state = S ? 'ready' : 'empty'; fail(`Le calcul s’est arrêté : ${e.message || 'mémoire insuffisante ou navigateur trop ancien'}.`); };
    worker.onmessage = ({ data }) => {
      if (data.type === 'progress') return status(data.stage, data.ratio); if (data.id !== job) return;
      if (data.type === 'error') { document.body.dataset.state = S ? 'ready' : 'empty'; return fail(data.message); }
      S = data.scene; selected = null; status(''); document.body.dataset.state = 'ready'; window.room3d = S; rebuild(); setMode('3d');
    };
  }
  worker.postMessage({ id: ++job, bitmap: bmp }, [bmp]);
}
for (const id of ['file', 'shot']) $(id).addEventListener('change', e => { const f = e.target.files[0]; e.target.value = ''; if (f) analyse(f); });
$('demo').addEventListener('click', async () => analyse(await (await fetch('tests/room.png')).blob()));
addEventListener('dragover', e => e.preventDefault()); addEventListener('drop', e => { e.preventDefault(); const f = e.dataTransfer.files[0]; if (f) analyse(f); });

// Webcam (ordinateur) ; sur telephone, le bouton « Prendre une photo » ouvre l'appareil photo.
let stream = null; const stopCam = () => { stream?.getTracks().forEach(t => t.stop()); stream = null; $('cam').close(); };
$('webcam').addEventListener('click', async () => {
  try { stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1920 } } }); $('video').srcObject = stream; $('cam').showModal(); }
  catch { fail('La caméra n’est pas accessible. Autorise-la dans le navigateur, ou importe une photo.'); }
});
$('snap').addEventListener('click', () => { const v = $('video'), c = document.createElement('canvas'); c.width = v.videoWidth; c.height = v.videoHeight; c.getContext('2d').drawImage(v, 0, 0); stopCam(); c.toBlob(b => b && analyse(b), 'image/jpeg', .95); });
$('cancel').addEventListener('click', stopCam); $('cam').addEventListener('cancel', stopCam);

// ---------- Commandes ----------
document.querySelectorAll('[data-mode]').forEach(b => b.addEventListener('click', () => setMode(b.dataset.mode)));
function save(blob, name) { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000); }
$('glb').addEventListener('click', async () => { try { save(new Blob([await new GLTFExporter().parseAsync(root, { binary: true })], { type: 'model/gltf-binary' }), 'piece.glb'); } catch (e) { fail(`Export impossible : ${e.message}`); } });
$('png').addEventListener('click', () => { outline.visible = false; renderer.render(scene, camera); renderer.domElement.toBlob(b => save(b, 'piece.png')); showSelection(); });
window.room3dView = { setMode, analyse, exportGlb: () => new GLTFExporter().parseAsync(root, { binary: true }) };
