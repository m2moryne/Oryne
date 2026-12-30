"""The badge shown next to Oryne team members on community.oryne.org: a small clay seal with the Oryne mark.

It is seen at about 20 px, so it faces the camera, has one shape and two colours, and no ground shadow.

Run: blender -b -P design/blender/team_badge.py -- <out_dir> [samples] [seal|shield ...]
"""
import math
import os
import re
import sys

import bpy
from mathutils import Vector

argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
OUT = os.path.abspath(argv[0]) if argv else '.'
SAMPLES = int(argv[1]) if len(argv) > 1 else 96
SHAPES = argv[2:] or ['seal']
LOGO = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', 'apps', 'web', 'public', 'favicon.svg')

WHITE = (0.95, 0.93, 0.90, 1)
ORANGE = (0.98, 0.20, 0.012, 1)
PLUM = (0.045, 0.016, 0.085, 1)


def material(name, color, rough):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes['Principled BSDF']
    bsdf.inputs['Base Color'].default_value = color
    bsdf.inputs['Roughness'].default_value = rough
    return mat


def curve_object(name, splines, extrude, bevel, z, mat):
    """Filled, extruded shape. splines: closed lists of (point, handle_left, handle_right)."""
    data = bpy.data.curves.new(name, 'CURVE')
    data.dimensions, data.fill_mode = '2D', 'BOTH'
    data.extrude, data.bevel_depth, data.bevel_resolution, data.resolution_u = extrude, bevel, 8, 24
    for knots in splines:
        spline = data.splines.new('BEZIER')
        spline.bezier_points.add(len(knots) - 1)
        spline.use_cyclic_u = True
        for target, (co, left, right) in zip(spline.bezier_points, knots):
            target.handle_left_type = target.handle_right_type = 'FREE'
            target.co, target.handle_left, target.handle_right = (*co, 0), (*left, 0), (*right, 0)
    obj = bpy.data.objects.new(name, data)
    obj.location.z = z
    data.materials.append(mat)
    bpy.context.scene.collection.objects.link(obj)
    return obj


def smooth(points):
    """A smooth closed outline through the points."""
    n, knots = len(points), []
    for i, p in enumerate(points):
        a, b = points[i - 1], points[(i + 1) % n]
        t = ((b[0] - a[0]) / 6, (b[1] - a[1]) / 6)
        knots.append((p, (p[0] - t[0], p[1] - t[1]), (p[0] + t[0], p[1] + t[1])))
    return knots


def seal(radius, depth, petals=10):
    return smooth([
        ((radius + depth * math.cos(petals * a)) * math.sin(a), (radius + depth * math.cos(petals * a)) * math.cos(a))
        for a in (2 * math.pi * i / (petals * 8) for i in range(petals * 8))
    ])


def shield():
    k = [((0, 1.12), (0.3, 1.0), (-0.3, 1.0)), ((-0.95, 0.8), (-0.62, 0.86), (-0.97, 0.3)), ((0, -1.12), (-0.85, -0.7), (0.85, -0.7)), ((0.95, 0.8), (0.97, 0.3), (0.62, 0.86))]
    return k


def logo(size):
    """The two pieces of the mark, from the favicon's paths (absolute M, L, C and Z only), centred on 0,0."""
    shapes = []
    for path in re.findall(r' d="([^"]+)"', open(LOGO, encoding='utf-8').read()):
        for sub in re.findall(r'M[^M]+', path):
            knots, last = [], None
            for op, args in re.findall(r'([MLC])([^MLCZ]*)', sub):
                n = [float(v) for v in re.findall(r'-?\d+(?:\.\d+)?', args)]
                step = 6 if op == 'C' else 2
                for i in range(0, len(n), step):
                    pts = [(n[j], n[j + 1]) for j in range(i, i + step, 2)]
                    end = pts[-1]
                    if last is not None:
                        c1, c2 = (pts[0], pts[1]) if op == 'C' else (last, end)
                        knots[-1][2] = c1
                        knots.append([end, c2, end])
                    else:
                        knots.append([end, end, end])
                    last = end
            if math.dist(knots[0][0], knots[-1][0]) < 0.01:
                knots[0][1] = knots.pop()[1]
            shapes.append(knots)
    xs = [k[0][0] for s in shapes for k in s]
    ys = [k[0][1] for s in shapes for k in s]
    cx, cy, scale = (min(xs) + max(xs)) / 2, (min(ys) + max(ys)) / 2, size / max(max(xs) - min(xs), max(ys) - min(ys))
    fit = lambda p: ((p[0] - cx) * scale, (cy - p[1]) * scale)
    return [[tuple(fit(p) for p in k) for k in s] for s in shapes]


def stage():
    scene = bpy.context.scene
    scene.render.engine = 'CYCLES'
    scene.cycles.samples, scene.cycles.use_denoising, scene.cycles.device = SAMPLES, True, 'CPU'
    scene.render.film_transparent = True
    scene.render.resolution_x = scene.render.resolution_y = 768
    scene.render.image_settings.file_format, scene.render.image_settings.color_mode = 'PNG', 'RGBA'
    scene.view_settings.view_transform = 'Standard'
    world = bpy.data.worlds.new('w')
    world.use_nodes = True
    world.node_tree.nodes['Background'].inputs['Color'].default_value = (1, 1, 1, 1)
    world.node_tree.nodes['Background'].inputs['Strength'].default_value = 0.55
    scene.world = world
    for loc, energy, size in [((-3, 4, 5), 260, 2.5), ((4, -2, 5), 60, 4)]:
        light = bpy.data.lights.new('a', 'AREA')
        light.energy, light.size = energy, size
        obj = bpy.data.objects.new('a', light)
        obj.location = loc
        obj.rotation_euler = (-Vector(loc)).to_track_quat('-Z', 'Y').to_euler()
        scene.collection.objects.link(obj)
    cam = bpy.data.cameras.new('c')
    cam.type, cam.ortho_scale = 'ORTHO', 2.5
    obj = bpy.data.objects.new('c', cam)
    obj.location = (0, 0, 8)
    scene.collection.objects.link(obj)
    scene.camera = obj


for shape in SHAPES:
    bpy.ops.wm.read_factory_settings(use_empty=True)
    stage()
    base = material('base', ORANGE if shape == 'seal' else PLUM, 0.42)
    white = material('white', WHITE, 0.5)
    curve_object('body', [seal(1.0, 0.07) if shape == 'seal' else shield()], 0.12, 0.1, 0, base)
    mark = logo(1.48 if shape == 'seal' else 1.15)
    for i, piece in enumerate(mark):
        curve_object('mark', [piece], 0.05, 0.03, 0.26, material('o', ORANGE, 0.42) if shape == 'shield' and i == 1 else white)
    bpy.context.scene.render.filepath = os.path.join(OUT, f'team-{shape}.png')
    bpy.ops.render.render(write_still=True)
