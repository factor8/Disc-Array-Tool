# What your Dec 2026 DXF edits say — and what I changed

Five got/want pairs in this folder (`sheet_1` … `sheet_5`). Score any change with:

    npm run diff -- targets --state targets/state.json

Starting score (before any changes below): **38% agreement** overall
(sheet 1: 40%, sheet 2: 43%, sheet 3: 43%, sheet 4: 39%, sheet 5: 20%).

---

## Part 1 — The rules your drawings follow

**1. Corner mark at every inside corner, not just the four sheet corners.**
Wherever the web makes an inside corner (sheet corner, rect against edge,
rect against rect) you drew one mark along the corner's bisector, about
30–45% of the corner-to-disc distance. The tool only did sheet corners and
filled the others with grid lines — those grid lines are most of what you
deleted. *(Sheets 3, 4, 5.)*

**2. "Wall marks" on long strips** (my name for them).
Where a disc nearly touches an edge or rect face (gap under ~1"), the strip
of web running away from that touch point gets one short mark on each side:
- 0.6–0.95" long, leaning ~20–30° toward the touch point
- a bit past halfway along the strip (55–62% of the way from the touch point
  to the next corner)
- only on strips about 13" or longer, and never on a strip that ends in a
  chevron
Strips between two nearly-touching discs get the same placement, but straight
across and ~1.9" long. *(Sheets 4, 5.)*

**3. Chevrons move inward.** Every chevron on sheets 1–4 was slid straight in
from the edge by 0.35–1.16" — same length, same 45°. Each arm ends up roughly
centered on its own crossing. On sheet 1 you also deleted 8 arms that ran
nearly along the edge (from big-disc/small-disc pinches that face the edge at
a slant): only chevron a pocket that faces the edge squarely.

**4. Tiny ticks on very narrow throats.** Sheet 1: ticks 0.08–0.26" long across
throats 0.30–0.73" wide, about 0.4 × the gap. Right now anything under Hand
Break (1") gets nothing.

**5. Grid lines you kept are shorter.** Every one shortened to 29–42% of its
crossing and centered (the tool made them 60–76%).

**6. New marks are ~40% of the crossing.** Your freshly drawn marks
consistently land at 35–40%; X strokes and chevrons stay ~50%.

**7. Minor:** on sheet 3 you rotated two X strokes 9° to line up with the line
between the opposite discs' centers.

---

## Part 2 — Questions for you (no rush)

**Q1. Same corner, two answers.** Sheets 2 and 3 have identical corners (a ⌀24
disc touching both a rect and the edge, ~12" from each touch point to the
corner). Sheet 3 got one corner mark; sheet 2 got two wall marks and no corner
mark. Sheet 5's bigger corners got both — which fits "corner mark always, wall
marks only on long strips", making sheet 2 the odd one out.

**Q2. Chevron pointing at a scrap rect.** Sheet 2 has a new chevron where two
discs pinch toward a rect's face. The old template-8 image has the same setup
and you left it bare (checked zoomed in), and the current rule says pockets
facing a rect get nothing. Is sheet 2 the new rule? Only difference I see:
sheet 2's pocket is bigger (~12" deep vs 8").

**Q3. Separate cutoff for the tiny ticks?** Can't just lower Hand Break — it
also decides what counts as "touching" for chevrons and wall marks, which
still want gaps up to ~1" treated as touching. Sheet 4 has one 0.27" throat
ticked and its mirror twin (also 0.27") not, so a cutoff right around 0.3".

**Q4. Mark Fraction 0.5 → 0.4** — change the default, or leave it to your panel?

**Q5. Old flare question (template 5 vs 6).** The new sheets side with
template 6: sheet 3's ~12" strips between an edge touch and a chevron are
bare. OK to close as "no flares"? (Not exact: template 5's discs sat ~2" off
the edge rather than touching.)

---

## Part 3 — What I did while you rested

Nothing is committed. Changed files: `src/core/webScoreLines.ts` (the
generator), `CLAUDE.md` (rule list), `tools/diff-dxf.cjs` (made importable for
scripts — no behaviour change), and this file.

### Score, step by step

| Step | Sheet 1 | 2 | 3 | 4 | 5 | **All** |
|---|---|---|---|---|---|---|
| Before | 40% | 43% | 43% | 39% | 20% | **38%** |
| Chevrons slide inward | 49% | 43% | 43% | 42% | 20% | **41%** |
| Corner marks at every inside corner | 49% | 43% | 63% | 52% | 23% | **46%** |
| Grid lines shortened | 47% | 43% | 63% | 50% | 23% | **45%** |
| Wall marks | 47% | 43% | 63% | 59% | 50% | **52%** |

The % undersells it: your lines are hand-drawn, so almost nothing can match
exactly, and a line that's merely *close* counts as half. What actually
improved:
- Chevrons now land 0.07–0.44" from where you dragged them (were 0.4–1.1").
- Kept grid lines are within ~0.2" of your length (were ~2.9" too long).
- Sheet 5 went from 9 generated lines vs your 22 to **every one of your 22
  lines having a generated counterpart** — nothing missing, nothing extra.
- Sheet 3: nothing missing, nothing extra.

To look: `npm run diff -- targets --state targets/state.json`, then open
`.render-out/diff/sheet_N.png`. Grey = matches exactly, orange → cyan = my line
→ your line (close but moved), red = I draw it, you don't, green = you draw it,
I don't.

### What went in (rules 1, 2, 3, 5)

**Chevrons (rule 3).** The V slides inward as one piece until its arms are
centred on their crossings — same length, same angle, exactly how you moved
them. The arm that would run along the edge (filler-disc pockets) is dropped;
that removed all 8 of the arms you deleted on sheet 1.
- Also fixed a bug: short marks were being thrown away by a length check that
  didn't match how marks are actually drawn. That brought back the short
  strip-crossing arm beside filler discs that you drew on sheet 1.

**Corner marks (rule 1)** at sheet corners, rect-against-edge and
rect-against-rect corners. Two extra conditions came out of the data:
- The disc has to close off the corner — within 3" (Max Neck) of *both* walls.
  Otherwise it's an open bay, like the 7" notch between two rects on sheet 3's
  bottom edge, which you left bare.
- Small corners: rect corners closer than 4.5" to their disc get nothing (you
  left two ~4.2" ones bare); sheet corners keep their old, smaller minimum
  (the old template-8 image marks a 3.9" sheet corner). Reason: a small
  pocket next to a rect drops into the rect's hole once cut free.

**Wall marks (rule 2)** — went with my lean on Q1: corner mark always, wall
marks only on runs of 13" or more, placed at 58% of the run, leaning 25°. So
sheet 2's top corners get a corner mark instead of your two wall marks there.

**Grid lines (rule 5)** are now centred crack starters at Mark Fraction, capped
like every other mark.

### What I did NOT do (waiting on you)

- **Q2 rect-facing chevron** — not added; conflicts with the old template-8.
- **Q3 tiny ticks** — not added. Sheet 1 is still missing your 10 tiny ticks;
  sheet 4 one. Note your 0.30" gaps disagree between sheets: ticked on
  sheet 1, not on sheet 2 (same disc positions).
- **Q4 Mark Fraction** — unchanged (0.5). Wall marks come out ~0.5" longer
  than you drew them; at 0.4 they'd be close.
- **Q5 flares** — still not drawn.
- **Rule 7 (X strokes along the disc-centre line)** — skipped. Tiny effect, and
  doing it consistently would also rotate the X strokes you left alone.

### New questions that came up

**Q6. Lone arms beside filler discs (sheet 1).** There are 10 places where a
filler disc sits against the edge between two big discs and one chevron arm
crosses the strip. You kept 5 and left 5 bare, and I couldn't find the
pattern. (I tried "only where the big disc stands off the edge" — 0.30" vs
0.10" — and it didn't hold.) All 10 are drawn for now. Which ones should go?

**Q7. Old PNG targets vs wall marks.** The old template images (from August)
don't have wall marks in some places where the new rule puts them:
templates 1/2 have none at their bottom-right corners (a 15" run), and
templates 5–7 have none on a 13.4" run at the bottom-left (template 5 does
have one at its top-right). Your new DXF sheets mark runs from 13.5" up, so I
went with the DXF. If the old images are still what you want there, wall
marks need a stricter rule.

**Leftovers on the five sheets** (for reference): sheet 4 has two extra grid
lines and one wall mark you didn't draw (bottom edge, toward the small
rect). Sheet 2's remaining differences are all Q1/Q2. Sheet 1's are Q3/Q6.

---

## Part 4 — Your answers (Dec 9) and what I did with them

Committed after your OK. Score after this round: **53%** (was 52%), but the
number hides what moved. See the table at the end.

**Q1 (one or two marks).** Your rule: *it's about the size of the chunk
you throw away. A big span gets more marks.* That's how it already works: a
corner gets one corner mark, and wall marks only go on strips of 13" or more.
Sheet 2's two wall marks were overkill, so the tool leaving them off is right.
I added your sentence to CLAUDE.md as the main principle for future changes.
- **Still open:** you said you found more overkill marks while cutting sheets 4
  and 5. If you remember which ones, delete them in those `_want.dxf` files
  (or just tell me roughly where) and I'll find the pattern.

**Q2 (chevron facing a rect): done.** The pocket between two discs gets a
chevron whether it faces the sheet edge or a rect. One condition came from
your drawings: the rect's face has to be the pocket's actual wall, running
past both discs the way the sheet edge does.
- On sheets 4 and 5, a *small* rect sits in the mouth of the pocket. There
  you kept a flat line straight across the pocket instead, so those stay
  as they were.
- The small rects inside the diamonds on sheet 2 also stay bare, as you drew
  them.
- Side effect on the old August template 8: its two pockets facing the big
  left-hand rect now get chevrons. You'd left them bare back then; your new
  answer overrides that.
- Bug found and fixed along the way: on template 8, one pinch's probe ran 75"
  up the gap between two columns of discs, hit a rect at the far end, and
  drew a chevron there. A chevron's wall now has to be within reach of its own
  pinch. That also removed 3 arms on templates 3 and 4 (no target images) that
  had the same problem.

**Q3 (tiny ticks on close throats): done.** Every gap from 0.2" up to Hand
Break (1") gets a tiny tick straight across it, half the gap long. That covers
disc-to-disc and disc-to-sheet-edge gaps.
- Gaps under 0.2" get nothing. Those are discs nested right up against each
  other (0.10–0.16"), and you never ticked one.
- Gaps against a rect face get nothing. On sheet 4 you ticked 1 of 7 of
  those, and not its mirror twin.
- Sheet 1: I now match all 8 ticks you drew. I also add 3 you didn't draw,
  around the small filler discs in the middle of the sheet (gaps 0.48–0.64").
  You confirmed: keep them.
- Sheet 2: three 0.30" gaps now get ticks. You hadn't drawn those, but they
  match your answer.
- The tooltip on the Min Hand-Break Gap setting now describes this.

**Q4 (Mark Fraction), rephrased, and answered from your drawings.** The
question was really: *should marks be shorter?* Your drawings answer it.
Chevrons, X's, throat ticks and grid lines are the same length as mine.
Corner and wall marks you consistently drew shorter:

| | mine (before) | yours | mine (now) |
|---|---|---|---|
| corner marks (27) | 2.6" | 2.1" | 1.9" |
| wall marks (19) | 1.4" | 0.8" | 0.8" |
| chevrons (23) | 2.4" | 2.4" | (unchanged) |

So corner marks are now 70% and wall marks 60% of the normal length, measured
against the Mark Fraction setting, so the setting still scales all marks
together. Nothing else changed length.

**Q5 (flares): plain version.** On one August template (#5) you drew extra
short slanted marks partway along the long strips beside the sheet edge, about
every 6". On another template with the same layout (#6) you didn't. Your new
DXF sheets don't have them either. With your Q1 rule (add marks only when a
chunk would be too big), I'm treating those as one-off extras and leaving them
out. **Nothing to do unless you see strips coming off in pieces that are too
big.**

### Score this round

| Step | Sheet 1 | 2 | 3 | 4 | 5 | **All** |
|---|---|---|---|---|---|---|
| Start of today | 47% | 43% | 63% | 59% | 50% | **52%** |
| + tiny ticks, rect chevrons, reach fix | 56% | 43% | 63% | 59% | 50% | **55%** |
| + shorter corner and wall marks | 55% | 39% | 61% | 58% | 50% | **53%** |

The last step lowers the score but is still an improvement. Only lines whose
ends are within 0.05" of yours count as exact matches. Of 27 corner marks, 22
you redrew shorter and 5 you left at my old length. Those 5 were exact matches
and are now only close, which costs about 2 points. Across all of them, the
average length difference went from −1.0" to about 0.

### Still open

- **Q1 follow-up:** which marks on sheets 4 and 5 were overkill?
- **Q6:** lone chevron arms beside filler discs on sheet 1 (you kept 5 of 10).
- **Q7:** old August images vs wall marks on 13–15" strips.
