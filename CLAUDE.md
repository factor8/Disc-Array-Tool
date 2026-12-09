# Disc Array Tool

Vite + TypeScript app that nests circular discs on sheets for laser cutting,
generates scrap ("disassembly") cuts and score lines, and exports DXF/PDF.
Core logic in `src/core/`, UI in `src/ui/`, dev tooling in `tools/`.

## The target-comparison system

Score-line generation (`src/core/webScoreLines.ts`, mode "Negative Space") is
tuned against **hand-marked reference sheets** made by the user while actually
cutting jobs. This loop is the source of truth for what the generator should
produce — prose descriptions of mark placement have repeatedly failed; the
drawings have not. Do not redesign mark placement from first principles;
compare against targets.

### The loop

1. **Get real state.** `state.json` (repo root, gitignored) is a dump of the
   app's localStorage. The user captures it in the browser console with:
   `copy(JSON.stringify(Object.fromEntries(Object.entries(localStorage)), null, 2))`
   Before comparing, confirm it matches the user's current panel settings —
   stale scrap/score settings silently invalidate every comparison.
2. **Render.** `npm run render -- state.json` runs the real pipeline
   (nest → scrap → score) headless and writes per-template PNGs plus
   `compare.html` to `.render-out/` (gitignored). ALWAYS go through the npm
   script: it compiles TypeScript to `.render-build/` first. Running
   `node tools/render-sheet.cjs` directly uses a stale build.
3. **Targets — DXF pairs (preferred, since Dec 2026).** The user exports a
   sheet, edits the score lines in a CAD/vector editor, and drops
   `targets/sheet_N_got.dxf` (untouched export) + `targets/sheet_N_want.dxf`
   (corrected), with the matching dump in `targets/state.json`.
   `npm run diff -- targets --state targets/state.json` diffs every pair:
   it registers each sheet to its template by disc layout (or, for sheets
   not in the state's nesting, runs the generator on the file's own discs
   and rects), checks got.dxf against the current generator (settings
   drift), and lists removed / added / modified lines with generator kind
   and feature context (what the full crossing runs between, min gap, mark
   % of crossing, end gaps, corridor width), plus a summary table and
   overlay PNGs in `.render-out/diff/`. The baseline is the CURRENT
   generator, so re-running after a code change scores the change. Output
   is in layout coordinates (y down, same as inspect-template); no flipping.
   The user's lines are hand-drawn: treat lengths/angles as ±~0.1"/±5°.
   Their editor saves everything as Bézier SPLINEs (with a junk zero-length
   closing segment on circles) and puts new marks on the Text layer in red —
   the tool handles both; `--dump` shows how each entity was read.
   **Image targets (older).** Marked-up PNGs in
   `targets/template-N.png` (see `targets/README.md`). Targets are drawn on
   the DXF/PDF export view, which is **vertically flipped** relative to the
   renderer (DXF is y-up, layout space is y-down). `compare.html` flips the
   tool output by default; when reading pairs with the Read tool, flip
   mentally, and verify per sheet via scrap-rect positions — the user has
   uploaded unflipped images before.
4. **Compare.** Read each render/target pair. Judge: vocabulary (right kind of
   mark at each feature), placement, length, and count. Then verify
   suspicions numerically:
   `node tools/inspect-template.cjs state.json 5 [x1 y1 x2 y2]`
   prints every disc/rect/score line with coordinates, length, and angle.
   Pixel-squinting misleads; the inspector settles what a mark actually is.
5. **Fix by rule, not by patch.** Every target discrepancy so far has traced
   to a general rule (see the header comment in `webScoreLines.ts` for the
   current model). Derive the rule, implement it, re-render ALL templates —
   fixes for one sheet regress others constantly (rings vs diamonds, lobes vs
   channels). Template 5 is the canonical clean sheet; 8 is the dense
   mixed-size stress test.

### Hard-won rules already encoded (do not re-litigate without new targets)

The user's own principle behind every mark (Dec 2026): "it's based on the
size of chunk that I am throwing away, I just don't want the chunks to be
too big. So if it's a big span I add more." When a placement question has no
target, ask which choice keeps the thrown-away pieces hand-sized.

- Feature marks are short crack starters of roughly constant length (~1–1.5",
  the Max Mark Length setting), never proportional to pocket size — but X
  strokes are exempt: they span the diamond at mark fraction of the crossing,
  uncapped (zoomed t8 target: ~4.7" strokes in 8–9" diamonds).
- The end margin scales down on short crossings (min(endMargin, L/4)): at full
  strength the 0.7" margin erased every tick on throats narrower than ~1.6",
  which the targets all mark. Acceptance tests use the same scaled margin
  (`effectiveLength`) — a full-margin test silently dropped short marks.
- Throat ticks lie flat, straight across the neck — disc↔disc and disc↔edge
  alike. (An earlier 45° edge-tick rule came from unzoomed reads; 3–6× crops
  of three sheets all show flat ticks.)
- Close throats (0.2" < gap ≤ hand-break, disc↔disc and disc↔edge, never
  rect faces) get a tiny flat tick at mark fraction — user ruling Dec 2026:
  "super helpful to have a little tick on those close throats so they just
  break". DXF sheet 1 ticks 0.30–0.73" gaps at 0.08–0.26"; nested-at-kerf
  0.10–0.16" gaps are never ticked. They skip the 0.2" length floor, the
  boundary filter and corridor dedupe, and add no barrier.
- One break per corridor: parallel same-corridor marks dedupe at 2.75".
- X every empty compact diamond; never X rings around filler discs or long
  crescent channels. Pocket character is judged on a geometry-only region map
  with throat-width gaps sealed (rect adjacency must be tested against
  clearance-grown rects, not raw cell contact). A stretched diamond (long
  chord > 2× the enclosed-span limit) doubles its short stroke: long diagonal
  plus two parallel shorts.
- Nothing against disc/sheet-edge tangencies (slivers snap off), and no
  throats, ticks or dashes against scrap rects (they fall out) — zoomed t7/t8
  targets show those rect boundaries bare.
- Chevrons face rects too (user ruling Dec 2026, overturning "rect-facing
  pockets get nothing" and the bare t8 pocket): "that panty-shaped space
  between two discs, I usually put the chevron, doesn't matter what kind of
  edge". The rect's face must be the pocket's wall — its span covers both
  discs' centres, as the sheet edge does. A small rect merely sitting in a
  pocket's mouth (DXF sheets 4/5) or in a diamond's hole (sheet 2) leaves
  the pocket to subdivision, whose flat break across it the targets keep.
- Apex pairs: a disc's closest approach to a sheet edge with gap in
  (Max Neck, 1.5×Max Neck], or to a rect face with gap in (hand-break,
  1.5×Max Neck], gets two 45° slants straddling the apex, leaning toward it,
  placed where the strip has deepened by ~1.75".
- Chevrons (DXF pairs, Dec 2026 — overturned "vertex at the edge"): the V is
  slid in from the edge as one rigid piece, arm length and angle kept, until
  each arm is centred on its crossing (the user dragged every V 0.35–1.16"
  inward); slide capped at half the shorter arm. An arm within 30° of the
  edge's own direction is dropped (filler-disc pockets meet the edge on a
  slant; the user deletes that arm, keeps its partner). The wall must lie
  within the larger disc's radius + Max Neck of the pinch — past that the
  probe has tunnelled down a channel between disc rows (t8: 75" to a rect).
- Corner marks (DXF pairs): along the bisector of every inside corner — sheet
  corners, rect/edge, rect/rect (one open quadrant, seams ≤0.35" closed),
  centred on the corner→disc crossing. Disc must be within Max Neck of both
  walls (else it's a bay, e.g. a notch between rects), and further than
  1.5×Max Neck from a rect corner (smaller rect-corner pockets fall into the
  void; DXF leaves 4.2" ones bare) or hand-break from a sheet corner (t8
  marks a 3.9" one). Max reach 1.5×Max Piece Span. Emitted at 0.7×mark
  fraction: every corner the user redrew came back at 26–46% of its crossing.
- Wall marks (DXF pairs): a disc within hand-break of a sheet edge or rect
  face gets one ~25° slant on each run of wall leading away from the touch,
  at 58% of the run, leaning back toward the touch — only on runs ≥13" that
  end at the wall's end (corner, rect on the edge, face end) or at a disc in
  apex range; never on runs ending at another touch (chevron pockets). Run
  length is the shakiest part: DXF marks 13.47"+, old t5–t7 PNGs leave
  13.4" bare and t1/t2 leave 15" corner runs bare — the DXF pairs won. The
  user called sheet 2's wall marks on ~12" runs "probably overkill" (a corner
  mark alone does there) and found more overkill while cutting sheets 4/5 —
  which ones is still open. Emitted at 0.6×mark fraction (user's: 25–42%).
- Grid cuts only where both region dimensions exceed Max Piece Span; the full
  line is the barrier, but the emitted mark is a centred crack starter at mark
  fraction, capped (the DXF user cut every kept grid line to 30–42%).
- UNRESOLVED: t5's target adds 45° flare slants mid-pocket along edge strips
  (between each edge-throat tick and the neighbouring chevrons, ~every 6");
  t6's target has identical strip geometry and none. Flares are currently not
  emitted; the newer DXF pairs side with t6. Still open, with the other
  unanswered questions, in `targets/dec-2026-findings.md` (Part 4 has the
  user's Dec 2026 answers).

### Maintenance

- `tools/render-sheet.cjs` mirrors `defaultScoreConfig` from `src/main.ts` in
  its DEFAULTS block — keep them in sync when adding settings.
- Template numbering follows nesting output order: stable for a given
  `state.json`, invalid the moment the disc list or nesting settings change.
  Old target images then no longer correspond to their numbers.
- Sheets sharing a `templateId` are identical; score/scrap generation is
  memoized per template in `src/main.ts`.
- Every Negative Space mark carries a `kind` (throat, chevron, dash, corner,
  wall, apex, x, grid) that the diff tool reports by. Tag any new feature in
  `generateWebScoreLines`; marks considered but not emitted go to the
  optional `WebScoreDebug` sink (too-short / boundary / dedupe), which the
  diff tool matches against added lines.
- `tools/diff-dxf.cjs` loads the pipeline through `render-sheet.cjs`'s
  exports (`readState`, `buildResult`) — one settings-merge path for both.
- DXF pairs, unlike template PNGs, survive renumbering: the diff tool finds
  each sheet's template by disc layout, not by number.

## Build

- `npm run dev` / `npm run build` (tsc + vite). No test suite; the render
  loop above is the regression harness — compare counts and renders before
  and after any scoring change.
