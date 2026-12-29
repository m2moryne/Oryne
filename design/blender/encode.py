"""Encodes the rendered PNG frames to MP4 (H.264) and WebM (VP9) with Blender's own encoder.

Run: blender -b -P encode.py -- <frames_dir> <out_dir>
"""
import glob
import os
import sys

import bpy

frames_dir, out_dir = sys.argv[sys.argv.index('--') + 1:][:2]
files = sorted(glob.glob(os.path.join(frames_dir, 'f_*.png')))
assert files, 'no frames'

for container, codec, name in [('MPEG4', 'H264', 'oryne-payment.mp4'), ('WEBM', 'WEBM', 'oryne-payment.webm')]:
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.render.resolution_x, scene.render.resolution_y = 1280, 720
    scene.render.resolution_percentage = 100
    scene.render.fps = 24
    scene.frame_start, scene.frame_end = 1, len(files)
    se = scene.sequence_editor_create()
    strips = se.strips if hasattr(se, 'strips') else se.sequences
    strip = strips.new_image('film', files[0], channel=1, frame_start=1)
    for path in files[1:]:
        strip.elements.append(os.path.basename(path))
    scene.render.use_sequencer = True
    try:
        scene.view_settings.view_transform = 'Standard'
    except TypeError:
        pass
    r = scene.render
    try:
        r.image_settings.media_type = 'VIDEO'
    except (AttributeError, TypeError):
        pass
    r.image_settings.file_format = 'FFMPEG'
    r.ffmpeg.format = container
    r.ffmpeg.constant_rate_factor = 'MEDIUM'
    r.ffmpeg.ffmpeg_preset = 'GOOD'
    r.ffmpeg.gopsize = 24
    r.ffmpeg.audio_codec = 'NONE'
    try:
        r.ffmpeg.codec = 'H264' if container == 'MPEG4' else 'VP9'
    except TypeError:
        r.ffmpeg.codec = codec
    r.filepath = os.path.join(out_dir, name.rsplit('.', 1)[0])
    bpy.ops.render.render(animation=True)
    print('ENCODED', name)
