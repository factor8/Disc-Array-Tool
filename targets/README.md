# Targets

How the score lines *should* come out, marked up by hand.

## DXF pairs (preferred)

For each sheet you correct:

```
targets/sheet_N_got.dxf    the tool's export, untouched
targets/sheet_N_want.dxf   a copy with the score lines fixed
targets/state.json         localStorage dump from the same session
```

Export per sheet. In the want copy, delete, move, resize or add score lines;
leave discs, scrap rects and the sheet boundary where they are. New marks can
go on any layer (Score, Text, a new one) as long as they're straight. Any
editor works: splines and odd layer colors are read fine.

```
npm run diff -- targets --state targets/state.json
```

prints every removed / added / modified line per sheet, with the feature it
sits on, plus a summary table and overlay images in `.render-out/diff/`
(gray unchanged, red removed, green added, orange→cyan modified). Without
`--state` it compares the two files as drawn. `npm run diff -- --help` lists
the options.

## Image targets (older)

Marked-up images named to match the renderer's output:

```
targets/template-1.png
targets/template-2.png
...
```

`.jpg` works too. After `npm run render -- state.json`, open
`.render-out/compare.html` to see every template's actual output side by side
with its target. Templates without a target image just show the render.

Template numbering follows the renderer's output order, which is stable for a
given `state.json`. If the disc list or nesting settings change, re-check which
template is which before trusting old target images.
