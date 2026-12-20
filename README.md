# room3d

Turns a photo of a room into an editable 3D model: floor, walls, doors, windows and furniture.
Everything runs in the browser, and the photo never leaves your device.

**Try it: https://sebastienpaviot.github.io/room3d/** (about 145 MB to download the first time)

## Run locally

```
python serve.py 8791
```

Then open http://localhost:8791. The `--lan` option makes the page reachable from devices on your local network.
Over plain `http://` on a local network you can still import a photo, but the browser disables WebGPU, the model
cache and multi-core computing: full speed requires `https://`.

## How it works

1. **Recognition** (`js/worker.js`): DETR panoptic outlines the walls, floor, ceiling, doors, windows and furniture.
2. **Depth**: Depth Anything 3 Small estimates depth and the camera's field of view.
3. **Geometry** (`js/recon.js`, no dependencies): the floor gives the vertical, the walls give the axes,
   and each piece of furniture gets an oriented box.
4. **Scale**: the AI gives no meters. They are inferred from usual sizes (door, ceiling, table…),
   then the user corrects them with one real measurement.
5. **Display** (`js/build.js`, `js/app.js`): generic Three.js furniture and `.glb` export.

## Limitations

- Single photo: anything hidden or out of frame is not reconstructed, and unseen walls are assumed.
- Rectangular rooms only, with one wall per direction.
- Heavily hidden objects are not recognized.

## Tests

```
python tests/dump.py tests/room.png output      # models -> raw files
node tests/recon.test.mjs output tests/room.json
```

`tests/room.png` is a synthetic image with known dimensions, rendered by `tests/make_room.py` (Blender).

## Third-party components

Their licenses are in `vendor/*/LICENSE` and `models/LICENSE`.

- Three.js 0.187 (MIT), ONNX Runtime Web 1.31.1 (MIT)
- [Depth Anything 3 Small, 8-bit](https://huggingface.co/en970/depth-anything-v3-small-onnx) (Apache 2.0)
- [DETR ResNet-50 panoptic, 16-bit](https://huggingface.co/Xenova/detr-resnet-50-panoptic) (Apache 2.0)
