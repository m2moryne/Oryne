"""Oryne illustrations: four clay-style 3D scenes with one palette, rendered with a transparent background.

Run: blender -b -P illustrations.py -- <out_dir> [samples]
"""
import math
import sys

import bpy
from mathutils import Vector

argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
OUT = argv[0] if argv else '.'
SAMPLES = int(argv[1]) if len(argv) > 1 else 96

# One palette. Linear-ish values tuned by eye for a soft, matte clay look.
CREAM = (0.93, 0.90, 0.85, 1)
LILAC = (0.52, 0.40, 0.70, 1)
PLUM = (0.16, 0.09, 0.24, 1)
INK = (0.04, 0.06, 0.10, 1)
ORANGE = (0.98, 0.42, 0.08, 1)


def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def material(name, color, rough=0.55, metal=0.0):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes['Principled BSDF']
    bsdf.inputs['Base Color'].default_value = color
    bsdf.inputs['Roughness'].default_value = rough
    bsdf.inputs['Metallic'].default_value = metal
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


def smooth(obj, bevel=None):
    for poly in obj.data.polygons:
        poly.use_smooth = True
    if bevel:
        mod = obj.modifiers.new('bevel', 'BEVEL')
        mod.width = bevel
        mod.segments = 6
        mod.limit_method = 'ANGLE'
    return obj


def put(obj, name, location=(0, 0, 0), rotation=(0, 0, 0)):
    obj.location = location
    obj.rotation_euler = rotation
    obj.data.materials.append(mat(name))
    return obj


def sphere(r, loc, m):
    bpy.ops.mesh.primitive_uv_sphere_add(radius=r, location=loc, segments=64, ring_count=32)
    return smooth(put(bpy.context.object, m, loc))


def torus(major, minor, loc, rot, m):
    bpy.ops.mesh.primitive_torus_add(major_radius=major, minor_radius=minor, major_segments=96, minor_segments=32)
    return smooth(put(bpy.context.object, m, loc, rot))


def coin(r, h, loc, rot, m):
    bpy.ops.mesh.primitive_cylinder_add(radius=r, depth=h, vertices=96)
    obj = put(bpy.context.object, m, loc, rot)
    smooth(obj, bevel=h * 0.28)
    return obj


def box(size, loc, m, bevel=0.12, rot=(0, 0, 0)):
    bpy.ops.mesh.primitive_cube_add(size=1)
    obj = bpy.context.object
    obj.scale = size
    bpy.ops.object.transform_apply(scale=True)
    put(obj, m, loc, rot)
    smooth(obj, bevel=bevel)
    return obj


def ground():
    """Catches shadows only, so the render keeps a transparent background."""
    bpy.ops.mesh.primitive_plane_add(size=40, location=(0, 0, 0))
    plane = bpy.context.object
    plane.is_shadow_catcher = True


def stage(target=(0, 0, 1.1), cam=(7.5, -8.5, 5.2), lens=52):
    scene = bpy.context.scene
    scene.render.engine = 'CYCLES'
    scene.cycles.samples = SAMPLES
    scene.cycles.use_denoising = True
    scene.cycles.device = 'CPU'
    scene.render.film_transparent = True
    scene.render.resolution_x = 1600
    scene.render.resolution_y = 1200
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
        light.energy = energy
        light.size = size
        obj = bpy.data.objects.new('a', light)
        scene.collection.objects.link(obj)
        obj.location = loc
        direction = Vector(target) - Vector(loc)
        obj.rotation_euler = direction.to_track_quat('-Z', 'Y').to_euler()

    area((-5, -5, 8), 900, 6)
    area((7, 2, 4), 380, 5)

    camera = bpy.data.objects.new('cam', bpy.data.cameras.new('cam'))
    scene.collection.objects.link(camera)
    camera.location = cam
    camera.data.lens = lens
    camera.rotation_euler = (Vector(target) - Vector(cam)).to_track_quat('-Z', 'Y').to_euler()
    scene.camera = camera


def render(name):
    scene = bpy.context.scene
    scene.render.filepath = f'{OUT}/{name}.png'
    bpy.ops.render.render(write_still=True)


# ---------------------------------------------------------------- scenes


def mandate():
    """A coin passing through a gate: the limit it must fit inside."""
    ground()
    torus(2.0, 0.34, (0, 0, 2.05), (math.pi / 2, 0, 0), 'lilac')
    torus(1.45, 0.07, (0, 0, 2.05), (math.pi / 2, 0, 0), 'cream')
    coin(0.9, 0.2, (0, -0.2, 2.05), (math.pi / 2, 0, 0), 'orange')
    # Two coins that are too big wait outside, and the rest of the stack is behind the gate.
    coin(1.25, 0.24, (-3.3, -1.2, 0.15), (0.1, 0.1, 0), 'cream')
    coin(1.25, 0.24, (-3.3, -1.2, 0.4), (0.1, 0.1, 0), 'cream')
    for i in range(4):
        coin(0.8, 0.2, (3.0, 1.1, 0.12 + i * 0.22), (0, 0, 0), 'ink' if i % 2 else 'plum')
    stage(target=(0, 0, 1.5), cam=(9.2, -10.4, 6.2), lens=46)


def wallet():
    """A vault you own, with a coin on its way in."""
    ground()
    box((3.4, 2.4, 2.0), (0, 0, 1.0), 'plum', bevel=0.22)
    box((3.5, 2.5, 0.22), (0, 0, 2.02), 'lilac', bevel=0.1)
    box((1.6, 0.14, 0.1), (0, -1.2, 2.14), 'ink', bevel=0.03)  # the slot
    coin(0.62, 0.16, (0, -1.12, 3.15), (math.pi / 2.3, 0, 0), 'orange')
    sphere(0.22, (1.15, -1.22, 1.05), 'orange')  # the lock
    for i in range(3):
        coin(0.7, 0.18, (-3.0, 0.2, 0.1 + i * 0.2), (0, 0, 0), 'cream')
    stage(target=(0, 0, 1.4), cam=(7.2, -9.0, 5.8))


def agent():
    """An agent that pays: an orb, a halo, and a trail of small payments to a stack."""
    ground()
    sphere(1.1, (-1.2, 0.0, 1.5), 'ink')
    torus(1.55, 0.06, (-1.2, 0.0, 1.5), (math.pi / 2.6, 0.2, 0), 'cream')
    sphere(0.28, (-1.2, -0.98, 1.7), 'orange')  # the eye
    for i in range(5):
        t = i / 4
        x = 0.55 + t * 2.1
        z = 1.55 + math.sin(t * math.pi) * 0.85 - t * 1.0
        sphere(0.17 + (0.04 if i == 2 else 0), (x, -0.1, z), 'orange' if i % 2 == 0 else 'cream')
    for i in range(5):
        coin(0.85, 0.2, (3.7, 0.0, 0.12 + i * 0.22), (0, 0, 0), 'lilac' if i % 2 else 'plum')
    stage(target=(1.2, 0, 1.2), cam=(7.0, -9.0, 4.8))


def network():
    """Orbits around one point: the network the payments settle on."""
    centre = Vector((0, 0, 0))
    orbits = [
        (1.8, (1.0, 0.25, 0.0), 'cream', 0.05),
        (2.7, (0.45, -0.6, 0.8), 'lilac', 0.06),
        (3.6, (0.95, 0.7, 1.2), 'cream', 0.05),
    ]
    sphere(0.85, centre, 'orange')
    for radius, rot, m, thickness in orbits:
        torus(radius, thickness, centre, rot, m)
    from mathutils import Euler
    nodes = [(0, 0.6, 'lilac', 0.26), (1, 2.4, 'plum', 0.34), (1, 4.7, 'cream', 0.22), (2, 1.5, 'ink', 0.36), (2, 4.0, 'orange', 0.24)]
    for which, angle, m, size in nodes:
        radius, rot, _, _ = orbits[which]
        point = Vector((radius * math.cos(angle), radius * math.sin(angle), 0))
        point.rotate(Euler(rot))
        sphere(size, point, m)
    stage(target=(0, 0, 0), cam=(9.5, -10.5, 6.0), lens=50)


for name, build in [('mandate', mandate), ('wallet', wallet), ('agent', agent), ('network', network)]:
    reset()
    MATS.clear()
    build()
    render(name)
