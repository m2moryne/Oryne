"""Oryne film: one payment, in the same clay style as the illustrations. 16 s loop at 24 fps.

Run: blender -b -P film.py -- <out> <engine: EEVEE|CYCLES> <samples> <mode: still:<frame> | anim:<start>:<end>>
Frames are written as PNGs: <out>/f_0001.png ...
"""
import math
import sys

import bpy
from mathutils import Euler, Vector

argv = sys.argv[sys.argv.index('--') + 1:]
OUT, ENGINE, SAMPLES, MODE = argv[0], argv[1], int(argv[2]), argv[3]

FPS, END = 24, 384
BG = (0.008, 0.004, 0.016, 1)  # deep plum, matches the page section

CREAM = (0.78, 0.75, 0.71, 1)
LILAC = (0.52, 0.40, 0.70, 1)
ORANGE = (0.98, 0.42, 0.08, 1)
INK = (0.04, 0.06, 0.10, 1)

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene


def material(name, color, rough=0.5, emit=None):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    b = m.node_tree.nodes['Principled BSDF']
    b.inputs['Base Color'].default_value = color
    b.inputs['Roughness'].default_value = rough
    if emit:
        b.inputs['Emission Color'].default_value = emit
        b.inputs['Emission Strength'].default_value = 0.0
    return m


M = dict(
    cream=material('cream', CREAM, 0.6),
    lilac=material('lilac', LILAC, 0.5, emit=LILAC),
    orange=material('orange', ORANGE, 0.4, emit=ORANGE),
    ink=material('ink', INK, 0.45),
    floor=material('floor', (0.07, 0.045, 0.1, 1), 1.0),
)


def finish(obj, mat_name, bevel=None):
    obj.data.materials.append(M[mat_name])
    for poly in obj.data.polygons:
        poly.use_smooth = True
    if bevel:
        mod = obj.modifiers.new('b', 'BEVEL')
        mod.width, mod.segments, mod.limit_method = bevel, 6, 'ANGLE'
    return obj


def sphere(r, loc, m):
    bpy.ops.mesh.primitive_uv_sphere_add(radius=r, location=loc, segments=64, ring_count=32)
    return finish(bpy.context.object, m)


def torus(major, minor, loc, rot, m):
    bpy.ops.mesh.primitive_torus_add(major_radius=major, minor_radius=minor, major_segments=96, minor_segments=32, location=loc, rotation=rot)
    return finish(bpy.context.object, m)


def coin(r, h, loc, m):
    # Axis along X, so it travels face first through the gate.
    bpy.ops.mesh.primitive_cylinder_add(radius=r, depth=h, vertices=96, location=loc, rotation=(0, math.pi / 2, 0))
    return finish(bpy.context.object, m, bevel=h * 0.28)


def box(size, loc, m, bevel=0.15):
    bpy.ops.mesh.primitive_cube_add(size=1, location=loc)
    o = bpy.context.object
    o.scale = size
    bpy.ops.object.transform_apply(scale=True)
    return finish(o, m, bevel=bevel)


def key(obj, frame, **values):
    for path, value in values.items():
        setattr(obj, path, value)
        obj.keyframe_insert(data_path=path, frame=frame)


# ------------------------------------------------------------------ scene
AGENT = Vector((-4.6, 0, 1.7))
GATE_X = 0.0
VAULT = Vector((4.8, 0, 0))
Z = 1.7

# ground
bpy.ops.mesh.primitive_plane_add(size=400, location=(0, 0, 0))
finish(bpy.context.object, 'floor')

# agent: orb, halo, eye
agent = sphere(1.05, AGENT, 'cream')
halo = torus(1.5, 0.05, AGENT, (math.pi / 2.6, 0.2, 0), 'lilac')
eye = sphere(0.26, AGENT + Vector((0.95, 0.0, 0.25)), 'orange')
for o in (halo, eye):
    o.parent = agent
    o.matrix_parent_inverse = agent.matrix_world.inverted()

# the gate: a ring the coin must fit through
gate = torus(1.85, 0.3, (GATE_X, 0, Z), (0, math.pi / 2, 0), 'lilac')
# the barrier that closes inside the gate when a payment is refused
bpy.ops.mesh.primitive_cylinder_add(radius=1.6, depth=0.12, location=(GATE_X, 0, Z), rotation=(0, math.pi / 2, 0), vertices=96)
barrier = finish(bpy.context.object, 'orange', bevel=0.03)
barrier.scale = (0.001, 0.001, 0.001)

# the vault
vault = box((3.0, 2.8, 2.0), VAULT + Vector((0, 0, 1.0)), 'cream', bevel=0.22)
lid = box((3.1, 2.9, 0.22), VAULT + Vector((0, 0, 2.02)), 'lilac', bevel=0.1)
slot = box((0.14, 1.4, 0.1), VAULT + Vector((0, 0, 2.15)), 'ink', bevel=0.03)
for o in (lid, slot):
    o.parent = vault
    o.matrix_parent_inverse = vault.matrix_world.inverted()

# coins
coin1 = coin(0.5, 0.16, AGENT + Vector((1.6, 0, 0)), 'orange')
coin2 = coin(0.95, 0.2, AGENT + Vector((1.6, 0, 0)), 'lilac')
for c in (coin1, coin2):
    c.scale = (0.001, 0.001, 0.001)

# ------------------------------------------------------------------ motion
def lerp(a, b, t):
    return a + (b - a) * t


def ease(t):
    return t * t * (3 - 2 * t)


# Idle: the agent bobs, in whole cycles so the film loops.
for f in range(1, END + 2, 12):
    s = math.sin(2 * math.pi * (f - 1) / 96)
    key(agent, f, location=AGENT + Vector((0, 0, 0.1 * s)))
    key(halo, f, rotation_euler=(math.pi / 2.6, 0.2, 2 * math.pi * (f - 1) / END))

# Coin 1: appears at the agent, is paid through the gate, drops into the vault.
START = AGENT + Vector((1.7, 0, 0.0))
SLOT = Vector((VAULT.x, 0, 2.5))
key(coin1, 84, scale=(0.001,) * 3, location=START)
key(coin1, 98, scale=(1, 1, 1), location=START)
for f in range(100, 181, 4):
    t = (f - 100) / 80
    p = ease(t)
    x = lerp(START.x, SLOT.x, p)
    z = lerp(START.z, SLOT.z, p) + 0.55 * math.sin(math.pi * p)
    key(coin1, f, location=(x, 0, z), scale=(1, 1, 1))
key(coin1, 186, location=(SLOT.x, 0, SLOT.z - 0.9), scale=(0.9, 0.9, 0.9))
key(coin1, 192, location=(SLOT.x, 0, SLOT.z - 1.3), scale=(0.001,) * 3)

# The gate flashes as the coin passes (emission up, then down), and the vault answers.
em = M['lilac'].node_tree.nodes['Principled BSDF'].inputs['Emission Strength']
for f, v in [(1, 0.0), (120, 0.0), (134, 1.1), (156, 0.0), (390, 0.0)]:
    em.default_value = v
    em.keyframe_insert('default_value', frame=f)
for f, s in [(1, 1.0), (186, 1.0), (192, 1.07), (204, 1.0), (390, 1.0)]:
    key(vault, f, scale=(s, s, s))

# Coin 2: too big. It reaches the gate, the barrier closes, it bounces back and fades.
key(coin2, 226, scale=(0.001,) * 3, location=START)
key(coin2, 240, scale=(1, 1, 1), location=START)
for f in range(244, 273, 4):
    p = ease((f - 244) / 28)
    key(coin2, f, location=(lerp(START.x, -1.35, p), 0, Z + 0.0), scale=(1, 1, 1))
for f, dx in [(276, -1.6), (282, -2.1), (288, -1.95), (296, -2.3), (304, -2.2)]:
    key(coin2, f, location=(dx, 0, Z), scale=(1, 1, 1))
for f in range(308, 345, 6):
    p = ease((f - 308) / 36)
    key(coin2, f, location=(lerp(-2.2, START.x, p), 0, Z), scale=(1, 1, 1) if f < 336 else (0.001,) * 3)
key(coin2, 345, location=START, scale=(0.001,) * 3)

key(barrier, 256, scale=(0.001, 0.001, 0.001))
key(barrier, 268, scale=(1, 1, 1))
key(barrier, 312, scale=(1, 1, 1))
key(barrier, 326, scale=(0.001, 0.001, 0.001))
key(barrier, 390, scale=(0.001, 0.001, 0.001))

# Make the animation loop-clean: everything is back where it began by the last frame.
for o in (coin1, coin2):
    key(o, 1, scale=(0.001,) * 3, location=START)
    key(o, END + 1, scale=(0.001,) * 3, location=START)

# ------------------------------------------------------------------ stage
world = bpy.data.worlds.new('w')
world.use_nodes = True
bgn = world.node_tree.nodes['Background']
bgn.inputs['Color'].default_value = BG
bgn.inputs['Strength'].default_value = 1.0
scene.render.film_transparent = False
scene.world = world


def area(loc, energy, size, target):
    light = bpy.data.lights.new('a', 'AREA')
    light.energy, light.size = energy, size
    o = bpy.data.objects.new('a', light)
    scene.collection.objects.link(o)
    o.location = loc
    o.rotation_euler = (Vector(target) - Vector(loc)).to_track_quat('-Z', 'Y').to_euler()


area((-6, -7, 9), 900, 7, (0, 0, 1.5))
area((9, -3, 5), 420, 6, (2, 0, 1.5))
area((0, 8, 6), 260, 8, (0, 0, 1.5))

cam = bpy.data.objects.new('cam', bpy.data.cameras.new('cam'))
scene.collection.objects.link(cam)
cam.data.lens = 40
scene.camera = cam
target = Vector((0.2, 0, 0.9))
for f in range(1, END + 2, 8):
    a = math.radians(-24 + 7 * math.sin(2 * math.pi * (f - 1) / END))
    r = 15.0
    pos = Vector((target.x + r * math.sin(a), -r * math.cos(a), 8.0 + 0.5 * math.sin(2 * math.pi * (f - 1) / END)))
    key(cam, f, location=pos, rotation_euler=(target - pos).to_track_quat('-Z', 'Y').to_euler())

# ------------------------------------------------------------------ render
scene.render.resolution_x, scene.render.resolution_y = 1280, 720
scene.render.fps = FPS
scene.frame_start, scene.frame_end = 1, END
scene.render.image_settings.file_format = 'PNG'
scene.render.image_settings.color_mode = 'RGB'
try:
    scene.view_settings.view_transform = 'Standard'
except TypeError:
    pass

if ENGINE == 'CYCLES':
    scene.render.engine = 'CYCLES'
    scene.cycles.samples = SAMPLES
    scene.cycles.use_denoising = True
    scene.cycles.device = 'CPU'
else:
    scene.render.engine = 'BLENDER_EEVEE'
    scene.eevee.taa_render_samples = SAMPLES
    try:
        scene.eevee.use_shadows = True
    except AttributeError:
        pass

if MODE.startswith('still:'):
    scene.frame_set(int(MODE.split(':')[1]))
    scene.render.filepath = f'{OUT}/still.png'
    bpy.ops.render.render(write_still=True)
else:
    _, a, b = MODE.split(':')
    scene.frame_start, scene.frame_end = int(a), int(b)
    scene.render.filepath = f'{OUT}/f_'
    bpy.ops.render.render(animation=True)
