"""Compares the estimated camera poses with the Blender ones: python tests/poses.py output truth.json"""
import sys, json, numpy as np
m = json.load(open(sys.argv[1] + '/meta.json'))['views']; T = json.load(open(sys.argv[2])) ; F = np.diag([1, -1, -1.])
est = [np.array(v['E']).reshape(3, 4) for v in m]; tru = [np.array(T['poses'][v['frame']]) for v in m]
Re = [e[:, :3].T for e in est]; Ce = np.array([-e[:, :3].T @ e[:, 3] for e in est])
Rt = [t[:3, :3] @ F for t in tru]; Ct = np.array([t[:3, 3] for t in tru])
deg = lambda R: np.degrees(np.arccos(np.clip((np.trace(R) - 1) / 2, -1, 1)))
for i in range(len(m)):
    print('frame', m[i]['frame'], 'turn from first: estimated %.1f, true %.1f, error %.1f deg' % (deg(Re[0].T @ Re[i]), deg(Rt[0].T @ Rt[i]), deg((Re[0].T @ Re[i]).T @ (Rt[0].T @ Rt[i]))), 'hfov %.0f' % np.degrees(2 * np.arctan(m[i]['K']['cx'] / m[i]['K']['fx'])))
print('path length, estimated (no unit) %.3f, true %.2f m' % (np.linalg.norm(np.diff(Ce, axis=0), axis=1).sum(), np.linalg.norm(np.diff(Ct, axis=0), axis=1).sum()))
