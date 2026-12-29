# Blender sources

The 3D illustrations and the home page film are made with Blender 5.3 from these scripts. Nothing here is
needed to build or run the site; the results are committed (`apps/web/src/assets/illustrations`,
`apps/web/public/film`).

| Script | Makes |
|---|---|
| `illustrations.py` | Four stills (mandate, wallet, agent, network), transparent PNG |
| `film.py` | The 16-second payment film, as PNG frames |
| `encode.py` | MP4 and WebM from those frames |

Palette: cream, lilac, ink, plum and one orange accent. The film's background is a deep plum.

## Stills

```sh
blender -b -P illustrations.py -- <out_dir> 72      # 72 samples; Cycles on CPU, about 2 minutes each
```

Then crop and fade the edges, and save as WebP (see how `apps/web/src/assets/illustrations` was made: one shared
crop, 4:3, a 100 px fade at the edges so the soft shadow does not end in a visible line).

## Film

```sh
blender -b -P film.py -- <frames_dir> EEVEE 48 anim:1:384      # about 5 s a frame at 1280x720
blender -b -P film.py -- <frames_dir> EEVEE 48 still:140       # one frame, for a poster or a look
blender -b -P encode.py -- <frames_dir> <out_dir>               # writes oryne-payment0001-0384.mp4 and .webm
```

Copy the two videos to `apps/web/public/film/` as `oryne-payment.mp4` and `oryne-payment.webm`, and a poster
frame as `poster.webp`.

- Beats (24 fps): 1-84 the mandate; 84-192 the first coin is paid through the gate into the vault; 226-345 a
  bigger coin is refused at the closed gate. The step captions in `sections/home/Film.tsx` use seconds from the
  start, so change both together.
- 1080p: change `resolution_x/y` in `film.py` (and in `encode.py`); about 1.5 hours.
- The frames end where they began, so the video loops without a jump.
