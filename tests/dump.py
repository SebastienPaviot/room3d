"""Passe une image dans les deux modeles et enregistre les sorties pour Node.
python tests/dump.py image.png dossier [cote_court_detr]"""
import sys, os, json, numpy as np, onnxruntime as ort
from PIL import Image
M = np.array([.485, .456, .406], 'f4'); SD = np.array([.229, .224, .225], 'f4')
prep = lambda im, w, h: ((np.asarray(im.resize((w, h), Image.BILINEAR), 'f4') / 255 - M) / SD).transpose(2, 0, 1)
img, out = sys.argv[1:3]; short = int(sys.argv[3]) if len(sys.argv) > 3 else 720
os.makedirs(out, exist_ok=True)
so = ort.SessionOptions(); so.log_severity_level = 3
im = Image.open(img).convert('RGB'); W, H = im.size
k = 504 / max(W, H); dw, dh = [max(14, round(v * k / 14) * 14) for v in (W, H)]
s = ort.InferenceSession('models/depth-anything-v3-small-q8.onnx', so, providers=['CPUExecutionProvider'])
d, c, E, K = s.run(None, {'pixel_values': prep(im, dw, dh)[None, None]})
k = min(short / min(W, H), 1333 / max(W, H)); w, h = round(W * k), round(H * k)
s = ort.InferenceSession('models/detr-panoptic-fp16.onnx', so, providers=['CPUExecutionProvider'])
lo, bx, ma = s.run(None, {'pixel_values': prep(im, w, h)[None].astype(s.get_inputs()[0].type == 'tensor(float16)' and 'f2' or 'f4'), 'pixel_mask': np.ones((1, 64, 64), 'i8')})
for n, a in dict(depth=d, conf=c, logits=lo, boxes=bx, masks=ma).items(): a.astype('f4').tofile(f'{out}/{n}.bin')
np.asarray(im.resize((dw, dh)).convert('RGBA')).tofile(f'{out}/rgba.bin')
K = K[0, 0]
json.dump(dict(dw=dw, dh=dh, K=dict(fx=float(K[0, 0]), fy=float(K[1, 1]), cx=float(K[0, 2]), cy=float(K[1, 2])),
               nq=lo.shape[1], nc=lo.shape[2], mh=ma.shape[2], mw=ma.shape[3]), open(f'{out}/meta.json', 'w'))
