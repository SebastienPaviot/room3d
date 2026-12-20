# room3d

Film a room for 15 seconds: walls, floor, doors, windows and furniture are outlined live on the camera picture,
then the room becomes a 3D model you can edit. A video file or a single photo also works.
Everything runs in the browser, and nothing you film leaves your device.

![The room3d home page, with a room rebuilt from the sample video](img/share.png)

**Try it: https://sebastienpaviot.github.io/room3d/** (about 145 MB to download the first time)

## Run locally

```
python serve.py 8791
```

Then open http://localhost:8791. The `--lan` option makes the page reachable from devices on your local network.
Over plain `http://` on a local network you can still import a video or photo, but the browser disables the camera,
WebGPU, the model cache and multi-core computing: full speed requires `https://`.

## How it works

1. **Live recognition** (`js/film.js`, `js/worker.js`): DETR panoptic outlines the walls, floor, ceiling, doors,
   windows and furniture, one picture after another. Between two detections the outlines follow the camera movement.
   Pictures are saved twice a second whatever the speed of the device, and those the live detection had no time
   for are recognized after filming.
2. **Depth and camera path**: the sharpest pictures of the sweep (8 in landscape, 12 in portrait) go together through
   Depth Anything 3 Small, which estimates depth, field of view and camera poses.
3. **Geometry** (`js/recon.js`, no dependencies): the floor gives the vertical, the walls give the axes,
   the views are lined up, items seen several times are merged, and each piece of furniture gets an oriented box.
4. **Scale**: the AI gives no meters. They are inferred from usual sizes (door, ceiling, table…),
   then the user corrects them with one real measurement.
5. **Display** (`js/build.js`, `js/app.js`): generic Three.js furniture and `.glb` export.
6. **Saved rooms** (`js/store.js`): every change is saved in the browser (IndexedDB), with a small picture of the room.

## Limitations

- Rooms stay in one browser on one device. Clearing its data deletes them, and Safari may do so after a week without
  a visit.
- Dimensions are estimates until you enter one real measurement. On the synthetic sample they can be about 20% off.
- Anything never filmed is not reconstructed, and unseen walls are assumed. Film about half a turn, floor in view.
- An item mostly hidden behind another can be misplaced by up to a meter.
- Live detection takes about half a second per picture with a recent graphics chip, and longer without WebGPU.
- Rectangular rooms only, with one wall per direction.

## Tests

```
python tests/dump.py tests/room.png output      # models -> raw files
node tests/recon.test.mjs output tests/room.json
```

`tests/room.png` is a synthetic image with known dimensions, rendered by `tests/make_room.py` (Blender). The same script
renders a filmed sweep when given `landscape` or `portrait`. `dump.py` also accepts that folder of pictures,
and `tests/poses.py` compares the estimated camera path with the real one. `tests/sweep.mp4` is the sample video.

## Privacy

Visits are counted anonymously with [GoatCounter](https://www.goatcounter.com/), without cookies. Videos, photos and
rooms are never sent.

## Feedback and ideas

Something broken, or a feature you would like? [Open an issue](https://github.com/SebastienPaviot/room3d/issues/new/choose). You need a free GitHub account, and issues are public.

## Third-party components

Their licenses are in `vendor/*/LICENSE` and `models/LICENSE`.

- Three.js 0.187 (MIT), ONNX Runtime Web 1.31.1 (MIT)
- [Depth Anything 3 Small, 8-bit](https://huggingface.co/en970/depth-anything-v3-small-onnx) (Apache 2.0)
- [DETR ResNet-50 panoptic, 16-bit](https://huggingface.co/Xenova/detr-resnet-50-panoptic) (Apache 2.0)
