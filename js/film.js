// Filming screen: live detection drawn over the camera picture, and a 15 second recording.
const $ = id => document.getElementById(id);
const SECONDS = 15, MIN_SECONDS = 4, FILE_STEPS = 14, EVERY = .5;
const LOOK = {
  wall: ['Wall', 60, 120, 255], floor: ['Floor', 255, 176, 32], ceiling: ['Ceiling', 170, 185, 200], door: ['Door', 190, 90, 255], window: ['Window', 40, 215, 235],
  chair: ['Chair', 255, 84, 84], table: ['Table', 60, 220, 120], couch: ['Sofa', 255, 110, 190], bed: ['Bed', 255, 110, 190], cabinet: ['Cabinet', 240, 230, 70], shelf: ['Shelf', 240, 230, 70],
  fridge: ['Fridge', 160, 240, 255], oven: ['Oven', 160, 240, 255], tv: ['Screen', 255, 140, 60], toilet: ['Toilet', 160, 240, 255], plant: ['Plant', 120, 255, 90],
};
const SURFACES = new Set(['wall', 'floor', 'ceiling']);

// Follows the picture between two detections: shift that best matches two small gray images.
const GW = 64;
class Tracker {
  constructor(gray, h) { this.ref = gray; this.h = h; this.x = this.y = 0; this.trust = 1;
    let m = 0, d = 0; for (const v of gray) m += v / gray.length; for (const v of gray) d += Math.abs(v - m) / gray.length; this.contrast = Math.max(4, d); }
  follow(gray) {
    const { ref, h } = this, score = (dx, dy) => {
      let s = 0, n = 0;
      for (let y = Math.max(0, dy); y < Math.min(h, h + dy); y += 2) for (let x = Math.max(0, dx); x < Math.min(GW, GW + dx); x += 2) { s += Math.abs(gray[y * GW + x] - ref[(y - dy) * GW + x - dx]); n++; }
      return n > GW * h / 16 ? s / n : Infinity;
    };
    let bx = this.x, by = this.y, best = score(bx, by) * .98;
    for (let dy = -3; dy <= 3; dy++) for (let dx = -5; dx <= 5; dx++) { const v = score(this.x + dx, this.y + dy); if (v < best) { best = v; bx = this.x + dx; by = this.y + dy; } }
    this.x = bx; this.y = by;
    // When the picture no longer looks like the one that was analyzed, the outlines fade instead of misleading.
    const ok = score(bx, by) < .55 * this.contrast; this.trust = Math.min(1, Math.max(0, this.trust + (ok ? .12 : -.08)));
  }
}

export function film({ file, send, done, cancel, fail }) {
  const dialog = $('film'), video = $('video'), canvas = $('overlay'), g = canvas.getContext('2d'), record = $('record');
  const small = document.createElement('canvas'), sg = small.getContext('2d', { willReadFrequently: true }), tint = document.createElement('canvas'), tg = tint.getContext('2d'), grab = document.createElement('canvas');
  let stream = null, open = true, ready = false, warm = false, recording = false, recorded = false, saved = 0, t0 = 0, shown = null, pending = null, result = null, waiter = null, speed = 0, last = null;
  const hint = (text, warn) => { $('hint').textContent = text; $('hint').classList.toggle('warn', !!warn); };
  const ask = (m, transfer) => new Promise(r => { waiter = r; send(m, transfer); });

  function gray() {
    const h = Math.max(8, Math.round(GW * video.videoHeight / video.videoWidth)); if (small.width !== GW || small.height !== h) { small.width = GW; small.height = h; }
    sg.drawImage(video, 0, 0, GW, h); const d = sg.getImageData(0, 0, GW, h).data, out = new Uint8Array(GW * h); for (let i = 0; i < out.length; i++) out[i] = (d[i * 4] + 2 * d[i * 4 + 1] + d[i * 4 + 2]) >> 2; return { out, h };
  }
  function snap() {
    const k = Math.min(1, 768 / Math.max(video.videoWidth, video.videoHeight)); grab.width = Math.round(video.videoWidth * k); grab.height = Math.round(video.videoHeight * k);
    grab.getContext('2d').drawImage(video, 0, 0, grab.width, grab.height); return createImageBitmap(grab);
  }
  // While recording, pictures are saved at a steady pace, however slow the detection is.
  async function save(time) { const bitmap = await snap(); if (open) send({ type: 'frame', bitmap, time }, [bitmap]); else bitmap.close(); }
  async function detect(keep, time) {
    const taken = snap(), s = gray(); pending = new Tracker(s.out, s.h);
    const bitmap = await taken, r = await ask({ type: 'live', bitmap, keep, time }, [bitmap]); if (!open) return;
    result = r; shown = pending; pending = null; paintTint(r);
    const count = {}; for (const i of r.items) if (LOOK[i.kind]) count[i.kind] = (count[i.kind] || 0) + 1;
    $('found').textContent = Object.keys(LOOK).filter(k => count[k]).map(k => SURFACES.has(k) || count[k] === 1 ? LOOK[k][0] : `${LOOK[k][0]} ×${count[k]}`).join(', ');
  }
  function paintTint({ kinds, names, mw, mh }) {
    // The detection is coarse: enlarge it with a weighted vote between neighbors to get smooth outlines.
    const Z = 4, w = mw * Z, h = mh * Z, fine = new Uint8Array(w * h), votes = new Float32Array(names.length + 1), G = [];
    for (let s = 0; s < Z; s++) { const p = (s + .5) / Z - .5; G.push([-1, 0, 1].map(o => Math.exp(-((o - p) ** 2) / .7))); }
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const cx = (x / Z) | 0, cy = (y / Z) | 0, gx = G[x % Z], gy = G[y % Z], here = kinds[cy * mw + cx]; let best = here, bv = 0, mixed = false; votes.fill(0);
      for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) { const k = kinds[Math.min(mh - 1, Math.max(0, cy + j)) * mw + Math.min(mw - 1, Math.max(0, cx + i))]; votes[k] += gx[i + 1] * gy[j + 1]; if (k !== here) mixed = true; }
      if (mixed) for (let k = 0; k < votes.length; k++) if (votes[k] > bv) { bv = votes[k]; best = k; }
      fine[y * w + x] = best;
    }
    tint.width = w; tint.height = h; const im = tg.createImageData(w, h), look = names.map(n => LOOK[n]), solid = names.map(n => SURFACES.has(n));
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x, k = fine[i] - 1; if (k < 0 || !look[k]) continue;
      const edge = (x > 1 && fine[i - 2] !== fine[i]) || (x < w - 2 && fine[i + 2] !== fine[i]) || (y > 1 && fine[i - 2 * w] !== fine[i]) || (y < h - 2 && fine[i + 2 * w] !== fine[i]);
      im.data.set([look[k][1], look[k][2], look[k][3], edge && !solid[k] ? 245 : solid[k] ? 70 : 120], i * 4);
    }
    tg.putImageData(im, 0, 0);
  }
  function draw() {
    if (!open) return; requestAnimationFrame(draw); if (!video.videoWidth) return;
    const k = Math.min(1, 1280 / Math.max(video.videoWidth, video.videoHeight)), W = Math.round(video.videoWidth * k), H = Math.round(video.videoHeight * k);
    if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; } g.clearRect(0, 0, W, H);
    if (!file) {
      const s = gray(), now = performance.now(); pending?.follow(s.out); shown?.follow(s.out);
      const f = pending || shown; if (f && last?.f === f && f.trust > .5) speed = speed * .85 + .15 * Math.hypot(f.x - last.x, f.y - last.y) / GW / Math.max(.008, (now - last.t) / 1000); last = f && { f, x: f.x, y: f.y, t: now };
    }
    if (result && shown) {
      const dx = shown.x / GW * W, dy = shown.y / shown.h * H; g.globalAlpha = shown.trust; g.imageSmoothingQuality = 'high'; g.drawImage(tint, dx, dy, W, H);
      // Labels keep the same size on screen, whatever the video resolution.
      const r = canvas.getBoundingClientRect(), z = 1 / Math.max(r.width / W, r.height / H), big = {}; g.font = `600 ${15 * z}px system-ui, sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle';
      for (const i of result.items) if (LOOK[i.kind] && SURFACES.has(i.kind) && !(big[i.kind]?.area > i.area)) big[i.kind] = i;
      for (const i of result.items) {
        if (!LOOK[i.kind] || (SURFACES.has(i.kind) && (big[i.kind] !== i || i.area < .04))) continue;
        const [name, ...c] = LOOK[i.kind], w = g.measureText(name).width + 16 * z, x = i.x * W + dx, y = i.y * H + dy;
        g.fillStyle = 'rgb(11 17 22 / .82)'; g.beginPath(); g.roundRect ? g.roundRect(x - w / 2, y - 13 * z, w, 26 * z, 5 * z) : g.rect(x - w / 2, y - 13 * z, w, 26 * z); g.fill();
        g.fillStyle = `rgb(${c})`; g.fillRect(x - w / 2, y + 10 * z, w, 3 * z); g.fillStyle = '#fff'; g.fillText(name, x, y);
      }
      g.globalAlpha = 1;
    }
    if (recording) {
      const s = (performance.now() - t0) / 1000; $('clock').textContent = `${Math.max(0, Math.ceil(SECONDS - s))} s`; $('ring').style.strokeDasharray = `${Math.min(100, s / SECONDS * 100)} 100`;
      speed > .55 ? hint('Turn more slowly', true) : hint(s < 5 ? 'Turn slowly, keep the floor in view' : s < 10 ? 'Keep turning, show every wall' : 'Almost done');
      if (s >= SECONDS) recording = false; else if (s >= saved * EVERY) { saved = Math.floor(s / EVERY) + 1; save(performance.now() / 1000); }
    }
  }
  function close() {
    if (!open) return; open = false; recording = false; waiter?.(null); stream?.getTracks().forEach(t => t.stop()); video.pause(); video.srcObject = null;
    if (video.src) { URL.revokeObjectURL(video.src); video.removeAttribute('src'); } removeEventListener('pagehide', quit);
    record.onclick = $('film-cancel').onclick = dialog.oncancel = null; record.classList.remove('on'); $('ring').style.strokeDasharray = '0 100'; g.clearRect(0, 0, canvas.width, canvas.height); dialog.close();
  }
  const quit = () => { if (open) { close(); cancel(); } };
  const finish = () => grab.toBlob(b => { close(); done(b); }, 'image/jpeg', .85);

  async function camera() {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('The camera needs a secure address (https). You can still import a video.');
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } } }); }
    catch { throw new Error('The camera isn’t available. Allow it in your browser, or import a video.'); }
    if (!open) return stream.getTracks().forEach(t => t.stop());
    video.srcObject = stream; await video.play(); draw(); await ask({ type: 'warm' }); if (!open) return;
    hint('Starting detection'); warm = true; await detect(false, 0); if (!open) return;
    ready = true; record.disabled = false; hint('Stand where you can see most of the room, then press the red button');
    while (open) {
      const on = recording; await detect(on, performance.now() / 1000);
      if (recorded && !recording && open) return finish();
    }
  }
  record.onclick = () => {
    if (!ready) return;
    if (!recording) { send({ type: 'clear' }); recorded = recording = true; saved = 0; t0 = performance.now(); record.classList.add('on'); record.setAttribute('aria-label', 'Stop filming'); }
    else if (performance.now() - t0 > MIN_SECONDS * 1000) recording = false;
  };
  // A video file is read step by step, so the result does not depend on the speed of the device.
  async function steps() {
    const event = name => new Promise((r, j) => { video.addEventListener(name, r, { once: true }); video.addEventListener('error', () => j(new Error('This video can’t be read. Try an MP4 file.')), { once: true }); });
    const loaded = event('loadeddata'); video.src = URL.createObjectURL(file);
    video.play().catch(() => {});      // iPhones only load the pictures of a video once it plays
    await loaded; if (!open) return; video.pause();
    // Videos recorded by a browser don't state their duration: going to the very end reveals it.
    if (video.duration === Infinity) { const end = event('seeked'); video.currentTime = 1e7; await end; if (!open) return; }
    draw(); await ask({ type: 'warm' }); ready = true; hint('Detecting walls and furniture');
    const length = video.duration === Infinity ? video.currentTime : video.duration, total = Math.min(length || 1, 60);
    for (let i = 0; i < FILE_STEPS && open; i++) {
      const t = total * (i + .5) / FILE_STEPS, seeked = event('seeked'); video.currentTime = t; await seeked; if (!open) return;
      shown = null; await detect(true, t); $('ring').style.strokeDasharray = `${(i + 1) / FILE_STEPS * 100} 100`; $('clock').textContent = `${i + 1}/${FILE_STEPS}`;
      await new Promise(r => setTimeout(r, 350));      // long enough to see what was detected
    }
    if (open) finish();
  }

  record.disabled = true; record.hidden = !!file; record.setAttribute('aria-label', 'Start filming'); $('clock').textContent = file ? '' : `${SECONDS} s`; $('found').textContent = ''; hint('Starting');
  $('film-cancel').onclick = quit; dialog.oncancel = e => { e.preventDefault(); quit(); }; addEventListener('pagehide', quit); dialog.showModal();
  (file ? steps() : camera()).catch(e => { if (open) fail(e.message); });
  return {
    close, reply: d => { const w = waiter; waiter = null; w?.(d); },
    progress: (stage, ratio) => { if (!ready && !warm) hint(ratio == null ? stage : `${stage}: downloading ${Math.round(ratio * 100)}%`); },
  };
}
