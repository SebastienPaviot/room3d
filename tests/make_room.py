"""Renders a test room with known dimensions (Blender, Cycles).
blender -b --factory-startup -P tests/make_room.py -- tests/room.png tests/room.json
Add "landscape" or "portrait" to render a 15 s hand-held sweep instead (first argument = folder)."""
import bpy, sys, json, math
from mathutils import Vector
args = sys.argv[sys.argv.index('--')+1:]; out, meta = args[:2]; sweep = args[2] if len(args) > 2 else None
bpy.ops.wm.read_factory_settings(use_empty=True)
S = bpy.context.scene
W, D, H = 4.2, 3.6, 2.5      # x, y, height (m)

def mat(name, color, rough=.6, wood=False):
    m = bpy.data.materials.new(name); m.use_nodes = True
    n, l = m.node_tree.nodes, m.node_tree.links
    b = next(x for x in n if x.type == 'BSDF_PRINCIPLED')
    b.inputs['Base Color'].default_value = (*color, 1); b.inputs['Roughness'].default_value = rough
    if wood:
        tc, br, no = n.new('ShaderNodeTexCoord'), n.new('ShaderNodeTexBrick'), n.new('ShaderNodeTexNoise')
        br.inputs['Scale'].default_value = 1; br.inputs['Brick Width'].default_value = 1.2
        br.inputs['Row Height'].default_value = .14; br.inputs['Mortar Size'].default_value = .003
        br.inputs['Color1'].default_value = (*color, 1)
        br.inputs['Color2'].default_value = (*[c*.65 for c in color], 1)
        br.inputs['Mortar'].default_value = (.05, .03, .02, 1)
        l.new(tc.outputs['Object'], br.inputs['Vector']); l.new(br.outputs['Color'], b.inputs['Base Color'])
    return m

def box(c, s, m, rz=0, pivot=None, bevel=.008):
    bpy.ops.mesh.primitive_cube_add(size=1)
    o = bpy.context.object; o.scale = s
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    p = Vector(pivot or (0, 0, 0)); v = Vector(c)
    r = Vector((v.x*math.cos(rz)-v.y*math.sin(rz), v.x*math.sin(rz)+v.y*math.cos(rz), v.z))
    o.location = p + r; o.rotation_euler[2] = rz; o.data.materials.append(m)
    if bevel:
        b = o.modifiers.new('b', 'BEVEL'); b.width = min(bevel, min(s)*.4); b.segments = 3
    return o

wall, floor, white = mat('wall', (.78,.75,.69), .9), mat('floor', (.42,.24,.12), .45, True), mat('white', (.9,.9,.9))
oak, fabric, dark = mat('oak', (.5,.3,.15), .4), mat('fabric', (.12,.2,.28), .95), mat('dark', (.05,.05,.06), .5)
glow = bpy.data.materials.new('sky'); glow.use_nodes = True
glow.node_tree.nodes.clear()
e, o_ = glow.node_tree.nodes.new('ShaderNodeEmission'), glow.node_tree.nodes.new('ShaderNodeOutputMaterial')
e.inputs['Color'].default_value = (.8,.9,1,1); e.inputs['Strength'].default_value = 3
glow.node_tree.links.new(e.outputs[0], o_.inputs[0])

box((W/2, D/2, -.05), (W, D, .1), floor, bevel=0)
box((W/2, D/2, H+.05), (W, D, .1), white, bevel=0)
box((W/2, D+.05, H/2), (W, .1, H), wall, bevel=0)      # back wall
box((W+.05, D/2, H/2), (.1, D, H), wall, bevel=0)      # right wall
box((W/2, -.05, H/2), (W, .1, H), wall, bevel=0); box((-.05, D/2, H/2), (.1, D, H), wall, bevel=0)
for a in ((W/2, D-.01, .05, W, .02, .1), (W-.01, D/2, .05, .02, D, .1)): box(a[:3], a[3:], white)  # baseboards
# window on the back wall
box((1.5, D-.005, 1.5), (1.3, .02, 1.1), glow, bevel=0)
for x in (.85, 1.5, 2.15): box((x, D-.02, 1.5), (.06, .05, 1.16), white)
for z in (.95, 2.05): box((1.5, D-.02, z), (1.36, .05, .06), white)
# door on the right wall
box((W-.02, 1.0, 1.02), (.05, .83, 2.04), oak); box((W-.06, 1.33, 1.0), (.08, .03, .03), dark)

objs = []
def table(x, y, w, d, h, rz):
    p = (x, y, 0); box((0, 0, h-.02), (w, d, .04), oak, rz, p)
    for i in (-1, 1):
        for j in (-1, 1): box((i*(w/2-.05), j*(d/2-.05), (h-.04)/2), (.05, .05, h-.04), oak, rz, p)
    objs.append(dict(type='table', x=x, y=y, w=w, d=d, h=h, rz=rz))
def chair(x, y, rz):
    p = (x, y, 0); box((0, 0, .45), (.42, .42, .04), dark, rz, p)
    for i in (-1, 1):
        for j in (-1, 1): box((i*.18, j*.18, .22), (.035, .035, .44), dark, rz, p)
        box((i*.18, .19, .67), (.035, .03, .44), dark, rz, p)
    box((0, .19, .78), (.38, .025, .2), dark, rz, p)
    objs.append(dict(type='chair', x=x, y=y, w=.42, d=.42, h=.89, rz=rz))
def sofa(x, y, w, d, rz):
    p = (x, y, 0); box((0, 0, .2), (w, d, .3), fabric, rz, p, .04); box((0, d/2-.1, .55), (w, .2, .5), fabric, rz, p, .06)
    for i in (-1, 1): box((i*(w/2-.1), 0, .42), (.2, d, .4), fabric, rz, p, .06)
    for i in (-1, 1): box((i*(w/4-.05), -.08, .41), (w/2-.12, d-.24, .14), fabric, rz, p, .05)
    objs.append(dict(type='couch', x=x, y=y, w=w, d=d, h=.8, rz=rz))
table(2.75, 2.0, 1.3, .75, .74, 0)
chair(2.45, 1.4, math.pi); chair(3.05, 2.6, 0); chair(1.8, 2.0, math.pi/2+.2)
sofa(1.15, 3.05, 1.7, .85, 0)
objs[2]['hidden'] = True   # chair almost entirely hidden by the table

for loc, en, sz in (((1.6, 1.5, 2.42), 45, 1.2), ((.5, .5, 2.3), 18, .6)):
    d = bpy.data.lights.new('l', 'AREA'); d.energy = en; d.size = sz
    o = bpy.data.objects.new('l', d); o.location = loc; S.collection.objects.link(o)
cam = bpy.data.cameras.new('c'); cam.angle = math.radians(72); cam.clip_start = .02
co = bpy.data.objects.new('c', cam); co.location = (.25, .25, 1.55)
co.rotation_euler = (Vector((2.9, 2.75, .75)) - co.location).to_track_quat('-Z', 'Y').to_euler()
S.collection.objects.link(co); S.camera = co
S.world = bpy.data.worlds.new('w')
S.render.engine = 'CYCLES'; S.cycles.samples = 48; S.cycles.use_denoising = True; S.cycles.device = 'CPU'
S.render.threads_mode = 'FIXED'; S.render.threads = 6
S.render.resolution_x, S.render.resolution_y = 1200, 900
S.render.filepath = out; S.render.image_settings.file_format = 'PNG'
import os
def facts(**k): json.dump(dict(room=dict(w=W, d=D, h=H), objects=objs, **k), open(meta, 'w'), indent=1)
if not sweep:
    S.render.filepath = os.path.abspath(out); bpy.ops.render.render(write_still=True)
    facts(cam=dict(pos=list(co.location), hfov=72))
else:
    # Someone standing in the room turns by about 180 degrees, with some hand shake.
    FRAMES, portrait = 45, sweep == 'portrait'
    S.render.resolution_x, S.render.resolution_y = (432, 768) if portrait else (768, 432)
    S.cycles.samples = 12; S.render.use_persistent_data = True
    cam.sensor_fit = 'HORIZONTAL'; cam.angle = math.radians(44 if portrait else 68)
    poses = []
    for f in range(FRAMES):
        t = f / (FRAMES - 1); yaw = math.radians(150 - 180 * t)
        co.location = (.95 + .25 * math.sin(3 * t), .8 + .15 * math.cos(4 * t), 1.5 + .03 * math.sin(11 * t))
        look = Vector((math.cos(yaw), math.sin(yaw), -.32 + .05 * math.sin(7 * t)))
        co.rotation_euler = look.to_track_quat('-Z', 'Y').to_euler()
        bpy.context.view_layer.update(); poses.append([list(r) for r in co.matrix_world])
        S.render.filepath = os.path.join(os.path.abspath(out), f'{f:03d}.png'); bpy.ops.render.render(write_still=True)
    facts(poses=poses, hfov=math.degrees(cam.angle), seconds=15)
