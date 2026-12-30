"""Small illustrations: one for each part of Oryne on the Product page, and one for OryneAI. Same clay style and palette as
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


def tube(points, radius, m):
    """A rounded tube through the points: for ticks and arrows that have to join up."""
    curve = bpy.data.curves.new('tube', 'CURVE')
    curve.dimensions = '3D'
    curve.bevel_depth = radius
    curve.bevel_resolution = 8
    curve.use_fill_caps = True
    spline = curve.splines.new('POLY')
    spline.points.add(len(points) - 1)
    for point, coords in zip(spline.points, points):
        point.co = (*coords, 1)
    obj = bpy.data.objects.new('tube', curve)
    bpy.context.scene.collection.objects.link(obj)
    obj.data.materials.append(mat(m))
    return obj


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
    """Approvals: the stamp you press on a request. Approved is a tick in a ring."""
    ground()
    box((3.9, 2.8, 0.2), (0, 0, 0.1), 'cream', 0.1)                      # the request, on paper
    for i, width in enumerate((1.5, 1.1, 1.3)):
        box((width, 0.13, 0.08), (-1.2 + width / 2 - 0.1, 0.8 - i * 0.42, 0.24), 'ink', 0.02)
    cx, cy = 0.95, -0.45
    torus(0.8, 0.075, (cx, cy, 0.25), (0, 0, 0), 'orange')               # the imprint: a ring
    tube([(cx - 0.36, cy + 0.04, 0.3), (cx - 0.1, cy - 0.24, 0.3), (cx + 0.4, cy + 0.36, 0.3)], 0.085, 'orange')
    # the stamp, lifted just off the paper
    coin(0.92, 0.24, (cx, cy, 1.9), 'lilac')
    coin(0.34, 0.9, (cx, cy, 2.55), 'lilac')
    sphere(0.55, (cx, cy, 3.3), 'orange')
    stage(target=(0.3, 0, 1.3), cam=(6.6, -8.6, 6.0))


def receipts():
    """Receipts: the slip that comes out of the little printer, with the lines, the total and a barcode."""
    ground()
    box((3.1, 1.9, 1.3), (0, 0, 0.65), 'lilac', 0.2)                      # the printer
    box((2.3, 0.2, 0.07), (0, -0.0, 1.31), 'ink', 0.02)                    # the slot
    coin(0.2, 0.1, (1.15, -0.96, 0.7), 'orange', rot=(math.pi / 2, 0, 0))  # its light
    top = 5.0
    box((2.1, 0.07, 3.7), (0, 0, 1.3 + 1.85), 'cream', 0.04)               # the paper
    for i, z in enumerate((4.35, 3.95, 3.55)):                               # lines: item and price
        box((0.9 - i * 0.1, 0.06, 0.13), (-0.45 - i * 0.05, -0.05, z), 'ink', 0.02)
        box((0.4, 0.06, 0.13), (0.6, -0.05, z), 'ink', 0.02)
    for i in range(9):                                                       # dotted line
        box((0.12, 0.05, 0.05), (-0.85 + i * 0.21, -0.04, 3.2), 'lilac', 0.01)
    box((0.8, 0.06, 0.2), (-0.55, -0.05, 2.85), 'ink', 0.03)                 # total, heavier
    box((0.5, 0.06, 0.2), (0.6, -0.05, 2.85), 'ink', 0.03)
    for i, width in enumerate((0.05, 0.1, 0.05, 0.13, 0.05, 0.08, 0.05, 0.11, 0.05)):  # barcode
        box((width, 0.05, 0.55), (-0.85 + i * 0.11, -0.04, 2.15), 'ink', 0.01)
    coin(0.34, 0.1, (0.58, -0.08, 2.15), 'orange', rot=(math.pi / 2, 0, 0))  # paid
    stage(target=(0, 0, 2.6), cam=(5.6, -9.6, 5.2), lens=50)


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
    """Merchant kit: a vending machine. Put the price in, get the thing out; here the coin is an agent's payment."""
    ground()
    box((3.1, 2.0, 0.2), (0, 0, 0.1), 'cream', 0.08)                       # base
    box((2.7, 1.7, 3.7), (0, 0, 2.05), 'lilac', 0.16)                      # body
    box((1.55, 0.06, 2.55), (-0.38, -0.86, 2.4), 'ink', 0.03)              # glass
    for row, z in enumerate((1.5, 2.3, 3.1)):
        box((1.5, 0.22, 0.06), (-0.38, -0.95, z - 0.27), 'cream', 0.02)    # shelf
        for column in range(4):
            colour = ('orange', 'cream', 'lilac', 'cream', 'orange', 'lilac')[(row * 2 + column) % 6]
            x = -0.95 + column * 0.38
            if (row + column) % 3 == 0:
                sphere(0.17, (x, -0.98, z - 0.07), colour)
            elif (row + column) % 3 == 1:
                box((0.3, 0.26, 0.3), (x, -0.98, z - 0.1), colour, 0.05)
            else:
                coin(0.15, 0.34, (x, -0.98, z - 0.08), colour)
    box((0.78, 0.08, 2.7), (1.0, -0.88, 2.35), 'cream', 0.05)              # panel
    box((0.56, 0.06, 0.32), (1.0, -0.95, 3.3), 'ink', 0.03)                # price display
    box((0.3, 0.04, 0.08), (0.93, -0.99, 3.3), 'orange', 0.02)
    box((0.3, 0.05, 0.56), (1.0, -0.94, 2.4), 'ink', 0.04)                 # coin slot
    coin(0.3, 0.1, (1.0, -1.15, 3.0), 'orange', rot=(math.pi / 2, 0, 0))   # the payment, on its way in
    for z in (1.85, 1.5, 1.15):
        coin(0.12, 0.08, (1.0, -0.96, z), 'lilac', rot=(math.pi / 2, 0, 0))
    box((1.55, 0.1, 0.55), (-0.38, -0.9, 0.65), 'ink', 0.04)               # the tray
    box((0.34, 0.3, 0.34), (-0.38, -1.0, 0.45), 'orange', 0.06, (0, 0, 0.3))
    stage(target=(0.1, -0.3, 1.9), cam=(5.6, -10.0, 4.4))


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


def wedge(points, depth, m, bevel):
    """A flat shape in the x-z plane, `depth` thick along y, centred on y = 0."""
    n = len(points)
    mesh = bpy.data.meshes.new('wedge')
    verts = [(x, y, z) for y in (-depth / 2, depth / 2) for x, z in points]
    faces = [list(range(n)), list(range(2 * n - 1, n - 1, -1))]
    faces += [[i, i + n, (i + 1) % n + n, (i + 1) % n] for i in range(n)]
    mesh.from_pydata(verts, [], faces)
    mesh.update()
    obj = bpy.data.objects.new('wedge', mesh)
    bpy.context.scene.collection.objects.link(obj)
    return finish(obj, m, bevel=bevel)


def robot_head(stem='ink'):
    mat('orange').node_tree.nodes['Principled BSDF'].inputs['Base Color'].default_value = (0.95, 0.2, 0.02, 1)
    z = 2.75
    box((2.9, 1.5, 2.0), (0, 0.1, z), 'lilac', 0.48)                         # the head, a speech bubble
    wedge([(-0.95, z - 0.7), (0.2, z - 0.7), (-0.9, z - 1.62)], 0.8, 'lilac', 0.1)
    box((2.2, 0.16, 1.2), (0, -0.66, z + 0.03), 'ink', 0.075)                # its face
    for x in (-0.46, 0.46):
        eye = sphere(0.19, (x, -0.76, z + 0.14), 'orange')
        eye.scale = (0.85, 0.4, 1.3)
    tube([(0.3 * math.sin(a), -0.78, z - 0.12 - 0.2 * math.cos(a)) for a in [math.radians(d) for d in range(-65, 66, 10)]], 0.045, 'orange')
    for side in (-1, 1):
        coin(0.42, 0.28, (side * 1.52, 0.1, z), 'plum', rot=(0, math.pi / 2, 0))
    rod((0, 0.1, z + 0.9), (0, 0.1, z + 1.5), 0.07 if stem == 'ink' else 0.12, stem)
    sphere(0.24, (0, 0.1, z + 1.62), 'orange')


def assistant_icon():
    """OryneAI's icon: only the head, straight on, for 24 to 40 px on white or on black."""
    robot_head(stem='lilac')
    stage(target=(0, 0, 2.95), cam=(0, -12, 3.3), lens=80)
    bpy.context.scene.view_settings.exposure = -0.45


def assistant():
    """OryneAI: a helper whose head is a speech bubble, reading from the open book of docs below it."""
    ground()
    for side in (-1, 1):                                                     # the book, open towards us
        tilt = -side * 0.13
        box((2.1, 2.3, 0.12), (side * 1.05, -0.1, 0.2), 'lilac', 0.05, (0, tilt, 0))
        box((1.92, 2.1, 0.2), (side * 0.99, -0.1, 0.36), 'cream', 0.07, (0, tilt, 0))
        for i, width in enumerate((1.25, 1.0, 1.15)):
            box((width, 0.1, 0.05), (side * 1.05, -0.35 - i * 0.28, 0.47), 'ink', 0.02, (0, tilt, 0))
    robot_head()
    stage(target=(0, 0, 2.05), cam=(3.8, -10.8, 4.6))
    bpy.context.scene.view_settings.exposure = -0.55                         # seen small and on white: deeper colours


for name, build in [
    ('wallet', wallet), ('mandates', mandates), ('approvals', approvals), ('receipts', receipts),
    ('integrations', integrations), ('merchant', merchant), ('directory', directory), ('money', money),
    ('assistant', assistant), ('assistant-icon', assistant_icon),
]:
    if os.environ.get('ONLY') and name not in os.environ['ONLY'].split(','):
        continue
    bpy.ops.wm.read_factory_settings(use_empty=True)
    MATS.clear()
    build()
    bpy.context.scene.render.filepath = f'{OUT}/{name}.png'
    bpy.ops.render.render(write_still=True)
