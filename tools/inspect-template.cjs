/**
 * Numeric inspector for one template's score lines — the precision counterpart
 * to the PNG renders. Use it when a mark looks wrong and you need to know
 * exactly what it is: coordinates, length, and angle expose the generator that
 * produced it faster than squinting at pixels.
 *
 * Usage:
 *   node tools/render-sheet.cjs state.json        # (or npm run render) FIRST — compiles .render-build
 *   node tools/inspect-template.cjs state.json 5              # all lines of template 5
 *   node tools/inspect-template.cjs state.json 5 0 0 18 18    # only lines touching x<18,y<18 window
 */
const { readState, buildResult } = require('./render-sheet.cjs');

const [stateFile, indexArg, wx1, wy1, wx2, wy2] = process.argv.slice(2);
if (!stateFile || !indexArg) {
  console.error('usage: node tools/inspect-template.cjs <state.json> <templateIndex> [x1 y1 x2 y2]');
  process.exit(1);
}
const templateIndex = Number(indexArg);
const win = wx1 !== undefined
  ? { x1: Number(wx1), y1: Number(wy1), x2: Number(wx2), y2: Number(wy2) }
  : null;

// Same settings merge and pipeline as the renderer, so a dump that lacks a
// key (the app is on its defaults) still inspects.
const result = buildResult(readState(stateFile));

const seen = new Set();
let sheet = null;
for (const s of result.sheets) {
  if (seen.has(s.templateId)) continue;
  seen.add(s.templateId);
  if (seen.size === templateIndex) { sheet = s; break; }
}
if (!sheet) {
  console.error(`template ${templateIndex} not found (${seen.size} templates exist)`);
  process.exit(1);
}

const inWindow = (x, y) => !win || (x >= win.x1 && x <= win.x2 && y >= win.y1 && y <= win.y2);

console.log(`template ${templateIndex}: ${sheet.discs.length} discs, ${sheet.scrapCuts.length} scrap cuts, ${sheet.scoreLines.length} score lines\n`);
console.log('discs:');
for (const d of sheet.discs) {
  if (!inWindow(d.x, d.y)) continue;
  console.log(`  c=(${d.x.toFixed(2)}, ${d.y.toFixed(2)}) dia=${d.diameter.toFixed(3)}`);
}
console.log('scrap rects:');
for (const c of sheet.scrapCuts) {
  console.log(`  (${c.x.toFixed(2)}, ${c.y.toFixed(2)}) ${c.width.toFixed(2)} x ${c.height.toFixed(2)}`);
}
console.log('score lines (angle 0=+x, y grows downward):');
for (const l of sheet.scoreLines) {
  if (!inWindow(l.x1, l.y1) && !inWindow(l.x2, l.y2)) continue;
  const len = Math.hypot(l.x2 - l.x1, l.y2 - l.y1);
  const ang = Math.atan2(l.y2 - l.y1, l.x2 - l.x1) * 180 / Math.PI;
  console.log(`  (${l.x1.toFixed(2)}, ${l.y1.toFixed(2)})-(${l.x2.toFixed(2)}, ${l.y2.toFixed(2)})  len=${len.toFixed(2)}  ang=${ang.toFixed(0)}${l.kind ? `  [${l.kind}]` : ''}`);
}
