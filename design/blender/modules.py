"""Eight small illustrations, one for each part of Oryne on the Product page. Same clay style and palette as
illustrations.py, rendered with a transparent background.

Run: blender -b -P modules.py -- <out_dir> [samples]
Then:  python design/blender/modules_process.py   (crops each to its own frame and writes the WebP files)
"""
import math
import os
import sys

import bpy
from mathutils import Euler, Vector

argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
OUT = argv[0] if argv else '.'
SAMPLES = int(argv[1]) if len(argv) > 1 else 56

CREAM = (0.93, 0.90, 0.85, 1)
LILAC = (0.52, 0.40, 0.70, 1)
PLUM = (0.16, 0.09, 0.24, 1)
INK = (0.04, 0.06, 0.10, 1)
ORANGE = (0.98, 0.42, 0.08, 1)


def material(name, color, rough=0.55):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes['Principled BSDF']
    bsdf.inputs['Base Color'].default_value = color
    bsdf.inputs['Roughness'].default_value = rough
    return mat


MATS = {}


def mat(name):
    if not MATS:
        MATS.update(
            cream=material('cream', CREAM, 0.6),
            lilac=material('lilac', LILAC, 0.5),
            plum=material('plum', PLUM, 0.5),
            ink=material('ink', INK, 0.45),
            orange=material('orange', ORANGE, 0.4),
        )
    return MATS[name]


def finish(obj, m, bevel=None):
    obj.data.materials.append(mat(m))
    for poly in obj.data.polygons:
        poly.use_smooth = True
    if bevel:
        mod = obj.modifiers.new('bevel', 'BEVEL')
        mod.width, mod.segments, mod.limit_method = bevel, 6, 'ANGLE'
    return obj


def sphere(r, loc, m):
    bpy.ops.mesh.primitive_uv_sphere_add(radius=r, location=loc, segments=48, ring_count=24)
    return finish(bpy.context.object, m)


def torus(major, minor, loc, rot, m):
    bpy.ops.mesh.primitive_torus_add(major_radius=major, minor_radius=minor, major_segments=96, minor_segments=32, location=loc, rotation=rot)
    return finish(bpy.context.object, m)


def coin(r, h, loc, m, rot=(0, 0, 0)):
    bpy.ops.mesh.primitive_cylinder_add(radius=r, depth=h, vertices=96, location=loc, rotation=rot)
    return finish(bpy.context.object, m, bevel=h * 0.28)


def box(size, loc, m, bevel=0.1, rot=(0, 0, 0)):
    bpy.ops.mesh.primitive_cube_add(size=1, location=loc)
    o = bpy.context.object
    o.scale = size
    bpy.ops.object.transform_apply(scale=True)
    o.rotation_euler = rot
    return finish(o, m, bevel=bevel)


def rod(a, b, r, m):
    """A cylinder from point a to point b."""
    a, b = Vector(a), Vector(b)
    mid = (a + b) / 2
    direction = b - a
    bpy.ops.mesh.primitive_cylinder_add(radius=r, depth=direction.length, vertices=32, location=mid)
    o = bpy.context.object
    o.rotation_euler = direction.to_track_quat('Z', 'Y').to_euler()
    return finish(o, m)


def ground():
    bpy.ops.mesh.primitive_plane_add(size=40, location=(0, 0, 0))
    bpy.context.object.is_shadow_catcher = True


def stage(target=(0, 0, 1.3), cam=(7.4, -8.6, 5.0), lens=50):
    scene = bpy.context.scene
    scene.render.engine = 'CYCLES'
    scene.cycles.samples = SAMPLES
    scene.cycles.use_denoising = True
    scene.cycles.device = 'CPU'
    scene.render.film_transparent = True
    scene.render.resolution_x, scene.render.resolution_y = 1200, 900
    scene.render.image_settings.file_format = 'PNG'
    scene.render.image_settings.color_mode = 'RGBA'
    try:
        scene.view_settings.view_transform = 'Standard'
    except TypeError:
        pass
    world = bpy.data.worlds.new('w')
    world.use_nodes = True
    bg = world.node_tree.nodes['Background']
    bg.inputs['Color'].default_value = (0.8, 0.78, 0.82, 1)
    bg.inputs['Strength'].default_value = 0.85
    scene.world = world

    def area(loc, energy, size):
        light = bpy.data.lights.new('a', 'AREA')
        light.energy, light.size = energy, size
        o = bpy.data.objects.new('a', light)
        scene.collection.objects.link(o)
        o.location = loc
        o.rotation_euler = (Vector(target) - Vector(loc)).to_track_quat('-Z', 'Y').to_euler()

    area((-5, -5, 8), 900, 6)
    area((7, 2, 4), 380, 5)
    camera = bpy.data.objects.new('cam', bpy.data.cameras.new('cam'))
    scene.collection.objects.link(camera)
    camera.location = cam
    camera.data.lens = lens
    camera.rotation_euler = (Vector(target) - Vector(cam)).to_track_quat('-Z', 'Y').to_euler()
    scene.camera = camera


# ---------------------------------------------------------------- scenes


def wallet():
    """Agent wallet: a vault you own, with the passkey that unlocks it."""
    ground()
    box((3.2, 2.4, 1.8), (0, 0, 0.9), 'cream', 0.2)
    box((3.3, 2.5, 0.22), (0, 0, 1.91), 'lilac', 0.1)
    box((0.16, 0.1, 0.55), (0, -1.22, 1.0), 'ink', 0.04)  # keyhole slot
    sphere(0.2, (0, -1.2, 1.32), 'ink')
    # the key, hovering
    torus(0.5, 0.11, (0.6, -0.3, 3.5), (math.pi / 2, 0, 0.4), 'orange')
    rod((1.05, -0.3, 3.4), (2.8, -0.3, 3.0), 0.1, 'orange')
    box((0.16, 0.16, 0.42), (2.2, -0.3, 3.0), 'orange', 0.04)
    box((0.16, 0.16, 0.32), (2.55, -0.3, 2.95), 'orange', 0.04)
    stage(target=(0.5, 0, 1.7))


def mandates():
    """Mandates: a coin too big for the ring waits above a stack that fits."""
    ground()
    for i in range(5):
        coin(0.85, 0.22, (0, 0, 0.12 + i * 0.24), 'lilac' if i % 2 else 'cream')
    torus(1.12, 0.13, (0, 0, 1.55), (0, 0, 0), 'ink')
    coin(1.35, 0.26, (0, 0, 2.9), 'orange', rot=(0.2, 0.1, 0))
    for x in (-2.7, 2.7):
        for i in range(2 if x < 0 else 3):
            coin(0.6, 0.18, (x, 0.4, 0.1 + i * 0.2), 'cream' if i % 2 else 'lilac')
    stage(target=(0, 0, 1.5))


def approvals():
    """Approvals: a request on a card, with Approve and Decline."""
    ground()
    box((3.4, 0.3, 2.4), (0, 0.2, 1.45), 'cream', 0.16)
    box((2.0, 0.12, 0.15), (-0.45, -0.02, 2.22), 'ink', 0.03)
    box((1.4, 0.12, 0.15), (-0.75, -0.02, 1.92), 'ink', 0.03)
    box((1.45, 0.2, 0.56), (0.85, -0.12, 0.85), 'orange', 0.27)   # Approve
    box((1.0, 0.2, 0.56), (-0.78, -0.12, 0.85), 'lilac', 0.27)    # Decline
    stage(target=(0, 0, 1.35), cam=(6.0, -9.2, 4.4))


def receipts():
    """Receipts: a stack of slips, the top one with its lines and a stamp."""
    ground()
    box((2.4, 0.14, 3.2), (0.5, 0.5, 1.65), 'lilac', 0.08, (0, 0, 0.12))
    box((2.4, 0.14, 3.2), (0.2, 0.2, 1.65), 'cream', 0.08, (0, 0, 0.06))
    for i, width in enumerate((1.5, 1.2, 1.5, 0.9)):
        box((width, 0.1, 0.14), (-0.3 + (width - 1.5) / 2, -0.0, 2.55 - i * 0.42), 'ink', 0.03)
    box((1.7, 0.1, 0.06), (0.0, -0.0, 0.95), 'lilac', 0.02)
    coin(0.45, 0.14, (0.75, -0.12, 0.6), 'orange', rot=(math.pi / 2, 0, 0))
    stage(target=(0.3, 0, 1.6), cam=(6.0, -9.5, 4.6))


def integrations():
    """MCP server and SDKs: one hub that agents and libraries plug into."""
    ground()
    box((1.5, 1.5, 1.5), (0, 0, 0.75), 'cream', 0.2)
    box((0.9, 0.05, 0.18), (0, -0.78, 0.95), 'ink', 0.02)
    hub = (0, 0, 1.2)
    sphere(0.55, (-2.7, -0.6, 2.7), 'orange')
    box((0.9, 0.9, 0.9), (2.7, -0.4, 2.5), 'lilac', 0.15)
    coin(0.55, 0.5, (0.2, -2.5, 0.35), 'lilac')
    rod(hub, (-2.7, -0.6, 2.7), 0.08, 'ink')
    rod(hub, (2.7, -0.4, 2.5), 0.08, 'ink')
    rod(hub, (0.2, -2.5, 0.4), 0.08, 'ink')
    stage(target=(0, -0.6, 1.4), cam=(7.8, -9.0, 5.4), lens=46)


def merchant():
    """Merchant kit: a shop with an awning, getting paid."""
    ground()
    box((3.2, 2.2, 1.8), (0, 0, 0.9), 'cream', 0.14)
    for i in range(6):
        box((0.56, 1.05, 0.12), (-1.4 + i * 0.56, -1.5, 2.1), 'orange' if i % 2 else 'lilac', 0.04, (0.3, 0, 0))
    box((0.85, 0.06, 1.2), (-0.8, -1.12, 0.65), 'lilac', 0.04)
    box((1.0, 0.06, 0.7), (0.85, -1.12, 0.8), 'ink', 0.04)
    coin(0.55, 0.16, (2.8, -1.7, 1.3), 'orange', rot=(math.pi / 2, 0, 0))
    coin(0.4, 0.14, (3.4, -0.9, 0.8), 'lilac', rot=(math.pi / 2, 0, 0.3))
    stage(target=(0.3, -0.6, 1.2), cam=(3.4, -11.0, 4.6))


def directory():
    """Directory: services laid out to be found."""
    ground()
    colours = ['cream', 'lilac', 'cream', 'lilac', 'orange', 'cream', 'cream', 'lilac', 'cream']
    for row in range(3):
        for column in range(3):
            index = row * 3 + column
            height = 0.7 if colours[index] != 'orange' else 0.9
            box((0.95, 0.95, height), (-1.15 + column * 1.15, -1.15 + row * 1.15 + 1.1, height / 2), colours[index], 0.14)
    torus(0.95, 0.13, (0.0, 0.2, 2.2), (math.radians(65), 0, 0), 'ink')
    rod((0.68, -0.05, 1.82), (1.75, -0.95, 1.1), 0.14, 'ink')
    stage(target=(0, 0.6, 1.0), cam=(7.0, -8.6, 5.6))


def money():
    """Local money in and out: two currencies, and a loop between them."""
    ground()
    for i in range(4):
        coin(1.05, 0.24, (-1.9, 0, 0.12 + i * 0.26), 'cream' if i % 2 else 'lilac')
    for i in range(3):
        coin(0.8, 0.2, (1.9, 0, 0.1 + i * 0.22), 'plum' if i % 2 else 'lilac')
    loop = torus(3.5, 0.08, (0, 0, 0.1), (0, 0, 0), 'orange')
    loop.scale = (1.0, 0.62, 1.0)
    for angle in (math.radians(70), math.radians(250)):
        sphere(0.3, (3.5 * math.cos(angle), 3.5 * 0.62 * math.sin(angle), 0.32), 'orange')
    stage(target=(0, 0, 0.9), cam=(8.4, -9.6, 5.4))


for name, build in [
    ('wallet', wallet), ('mandates', mandates), ('approvals', approvals), ('receipts', receipts),
    ('integrations', integrations), ('merchant', merchant), ('directory', directory), ('money', money),
]:
    if os.environ.get('ONLY') and name not in os.environ['ONLY'].split(','):
        continue
    bpy.ops.wm.read_factory_settings(use_empty=True)
    MATS.clear()
    build()
    bpy.context.scene.render.filepath = f'{OUT}/{name}.png'
    bpy.ops.render.render(write_still=True)
