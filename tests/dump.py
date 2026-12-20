"""Runs a photo, or several frames of a video, through both models and saves the outputs for Node.
python tests/dump.py image.png output
python tests/dump.py frames_folder output [views=8] [detr_short_side=256] [depth_long_side=504]"""
import sys, os, glob, json, numpy as np, onnxruntime as ort
from PIL import Image
M = np.array([.485, .456, .406], 'f4'); SD = np.array([.229, .224, .225], 'f4')
prep = lambda im, w, h: ((np.asarray(im.resize((w, h), Image.BILINEAR), 'f4') / 255 - M) / SD).transpose(2, 0, 1)
src, out, *opt = sys.argv[1:]; video = os.path.isdir(src); opt = [int(o) for o in opt]
count, short, side = (opt + [8, 256, 504][len(opt):]) if video else (1, 720, 504)
files = sorted(glob.glob(src + '/*.png')) if video else [src]
pick = sorted({round(i) for i in np.linspace(0, len(files) - 1, count)})
ims = [Image.open(files[i]).convert('RGB') for i in pick]; W, H = ims[0].size
os.makedirs(out, exist_ok=True)
so = ort.SessionOptions(); so.log_severity_level = 3
k = side / max(W, H); dw, dh = [max(14, round(v * k / 14) * 14) for v in (W, H)]
s = ort.InferenceSession('models/depth-anything-v3-small-q8.onnx', so, providers=['CPUExecutionProvider'])
# The first view is the reference and accuracy drops with the angle to it, so the middle of the sweep goes first.
mid = len(ims) // 2; order = [mid] + [i for i in range(len(ims)) if i != mid]; back = np.argsort(order)
d, c, E, K = [o[:, back] for o in s.run(None, {'pixel_values': np.stack([prep(ims[i], dw, dh) for i in order])[None]})]
k = min(short / min(W, H), 1333 / max(W, H)); w, h = round(W * k), round(H * k)
s = ort.InferenceSession('models/detr-panoptic-fp16.onnx', so, providers=['CPUExecutionProvider'])
views = []
for j, im in enumerate(ims):
    lo, bx, ma = s.run(None, {'pixel_values': prep(im, w, h)[None], 'pixel_mask': np.ones((1, 64, 64), 'i8')})
    for n, a in dict(depth=d[0, j], conf=c[0, j], logits=lo, boxes=bx, masks=ma).items(): a.astype('f4').tofile(f'{out}/{n}{j}.bin')
    np.asarray(im.resize((dw, dh)).convert('RGBA')).tofile(f'{out}/rgba{j}.bin'); k_ = K[0, j]
    views.append(dict(frame=int(pick[j]), K=dict(fx=float(k_[0, 0]), fy=float(k_[1, 1]), cx=float(k_[0, 2]), cy=float(k_[1, 2])),
                      E=E[0, j].ravel().tolist() if video else None, nq=lo.shape[1], nc=lo.shape[2], mh=ma.shape[2], mw=ma.shape[3]))
json.dump(dict(dw=dw, dh=dh, views=views), open(f'{out}/meta.json', 'w'))
