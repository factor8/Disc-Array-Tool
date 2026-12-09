/**
 * Score-line diff: the tool's DXF export against a hand-corrected copy of it.
 * This is the numeric form of the target loop in CLAUDE.md — instead of
 * reading marks off a PNG, it measures every line that was added, removed or
 * moved and describes the web feature each one sits in.
 *
 * Usage:
 *   npm run diff -- <got.dxf> <want.dxf> [--state state.json]
 *   npm run diff -- <dir> [--state state.json]       every <stem>_got.dxf / <stem>_want.dxf pair
 *   npm run diff -- <want.dxf> --state state.json    no got file: current generator vs want
 *
 * Options:
 *   --state <file>        localStorage dump (see render-sheet.cjs). Regenerates every template
 *                         with the CURRENT code, matches each DXF sheet to its template by disc
 *                         layout, tags lines with the feature that made them, and checks got.dxf
 *                         against the regenerated output. A sheet the state doesn't nest (an old
 *                         export) is scored by running the generator on the file's own discs and
 *                         rects with the state's settings. With --state the diff baseline is the
 *                         current generator, so re-running after a code change scores the change.
 *   --base got            with --state, diff got.dxf (not the generator) against want
 *   --score-layer <name>  read score lines from this layer only. Default: every straight line
 *                         not on the export's Boundary / Cuts / Disassembly layers — so marks
 *                         drawn on Text, 0 or a new layer count
 *   --score-color <c>     read score lines by color instead: ACI number or #rrggbb
 *   --tol <in>            endpoint tolerance for "unchanged" (default 0.05)
 *   --brief               summary only, no per-line listing
 *   --png <dir>           where overlay PNGs go (default .render-out/diff); --no-png to skip
 *   --dump                list every entity of each file and what it was read as, then stop —
 *                         for an editor that saved the drawing in an unexpected form
 *
 * Coordinates are printed in layout space — origin top-left, y down, inches —
 * the same space as the generator, the renderer and inspect-template.cjs. The
 * DXF export flips y (DXF is y-up) so a CAD view of the file shows the sheet
 * the same way up as the renderer: "top" here is the top of the CAD view.
 * Angles are undirected, 0–180°, 0 = +x, measured with y down.
 *
 * Overlay PNG colors: gray unchanged · red removed · green added ·
 * orange → cyan modified (before → after) · white crosses are text notes.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { Canvas } = require('./png.cjs');

// ── CLI ────────────────────────────────────────────────────────────────

function usage(code) {
  const text = fs.readFileSync(__filename, 'utf8').split('*/')[0];
  console.log(text.replace(/^\/\*\*\n?/, '').replace(/^ \* ?/gm, ''));
  process.exit(code);
}

function die(msg) {
  console.error(`error: ${msg}`);
  process.exit(1);
}

function parseColorArg(s) {
  if (/^#?[0-9a-f]{6}$/i.test(s)) return parseInt(s.replace('#', ''), 16);
  const n = parseInt(s, 10);
  if (Number.isNaN(n)) die(`--score-color wants an ACI number or #rrggbb, got "${s}"`);
  return aciToRgb(n) ?? -n;
}

function parseArgs(argv) {
  const opts = {
    files: [], state: null, base: 'generator', scoreLayer: null, scoreColor: null,
    tol: 0.05, brief: false, dump: false, png: path.join(__dirname, '..', '.render-out', 'diff'),
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => (i + 1 < argv.length ? argv[++i] : die(`${a} needs a value`));
    if (a === '--state') opts.state = next();
    else if (a === '--base') opts.base = next();
    else if (a === '--score-layer') opts.scoreLayer = next();
    else if (a === '--score-color') opts.scoreColor = parseColorArg(next());
    else if (a === '--tol') opts.tol = Number(next());
    else if (a === '--brief') opts.brief = true;
    else if (a === '--dump') opts.dump = true;
    else if (a === '--png') opts.png = next();
    else if (a === '--no-png') opts.png = null;
    else if (a === '-h' || a === '--help') usage(0);
    else if (a.startsWith('--')) die(`unknown option ${a}`);
    else opts.files.push(a);
  }
  if (!['generator', 'got'].includes(opts.base)) die('--base is "generator" or "got"');
  if (!(opts.tol > 0)) die('--tol must be a positive number of inches');
  return opts;
}

// ── DXF reading ────────────────────────────────────────────────────────

const ACI_RGB = {
  1: 0xff0000, 2: 0xffff00, 3: 0x00ff00, 4: 0x00ffff, 5: 0x0000ff, 6: 0xff00ff, 7: 0xffffff,
};
function aciToRgb(aci) {
  return ACI_RGB[Math.abs(aci)] ?? null;
}
function colorName(c) {
  if (c === null || c === undefined) return 'bylayer?';
  if (c < 0) return `aci ${-c}`;
  return `#${c.toString(16).padStart(6, '0')}`;
}

/** Group-code / value pairs of an ASCII DXF. */
function readPairs(text, file) {
  if (text.startsWith('AutoCAD Binary DXF')) die(`${file} is a binary DXF — re-save it as ASCII DXF`);
  const lines = text.split(/\r\n|\r|\n/);
  const pairs = [];
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const code = parseInt(lines[i].trim(), 10);
    if (Number.isNaN(code)) die(`${file}: unreadable group code "${lines[i]}" on line ${i + 1}`);
    pairs.push([code, lines[i + 1].trim()]);
  }
  return pairs;
}

/** Split a section's pairs into records, one per `0` code. */
function records(pairs) {
  const out = [];
  let cur = null;
  for (const [c, v] of pairs) {
    if (c === 0) { cur = { type: v, tags: [] }; out.push(cur); }
    else if (cur) cur.tags.push([c, v]);
  }
  // Old-style POLYLINE carries its points in VERTEX records up to SEQEND.
  const folded = [];
  for (let i = 0; i < out.length; i++) {
    const r = out[i];
    if (r.type === 'POLYLINE') {
      r.vertices = [];
      while (i + 1 < out.length && out[i + 1].type === 'VERTEX') r.vertices.push(out[++i]);
      if (i + 1 < out.length && out[i + 1].type === 'SEQEND') i++;
    }
    folded.push(r);
  }
  return folded;
}

const tag = (rec, code) => { const t = rec.tags.find(([c]) => c === code); return t ? t[1] : undefined; };
const num = (rec, code, d = 0) => { const v = tag(rec, code); return v === undefined ? d : parseFloat(v); };

/**
 * One record → a plain entity in raw drawing units: points for anything
 * line-like, center/radius for circles and arcs, text for notes.
 */
function toEntity(rec) {
  const aci = tag(rec, 62);
  const rgb = tag(rec, 420);
  const e = {
    type: rec.type,
    layer: tag(rec, 8) ?? '0',
    aci: aci === undefined ? null : parseInt(aci, 10),
    rgb: rgb === undefined ? null : parseInt(rgb, 10),
  };
  // Entities in a mirrored object coordinate system (extrusion 0,0,-1) have x negated.
  const ocsX = num(rec, 230, 1) < 0 ? -1 : 1;
  switch (rec.type) {
    case 'LINE':
      e.points = [[num(rec, 10), num(rec, 20)], [num(rec, 11), num(rec, 21)]];
      e.closed = false;
      return e;
    case 'LWPOLYLINE': {
      e.points = [];
      for (const [c, v] of rec.tags) {
        if (c === 10) e.points.push([ocsX * parseFloat(v), 0]);
        else if (c === 20 && e.points.length) e.points[e.points.length - 1][1] = parseFloat(v);
        else if (c === 42 && parseFloat(v) !== 0) e.bulged = true;
      }
      e.closed = (num(rec, 70) & 1) === 1;
      return e;
    }
    case 'POLYLINE':
      e.points = rec.vertices.map(v => [ocsX * num(v, 10), num(v, 20)]);
      e.bulged = rec.vertices.some(v => num(v, 42) !== 0);
      e.closed = (num(rec, 70) & 1) === 1;
      return e;
    case 'SPLINE': {
      const fit = [], ctrl = [];
      for (const [c, v] of rec.tags) {
        if (c === 10) ctrl.push([parseFloat(v), 0]);
        else if (c === 20 && ctrl.length) ctrl[ctrl.length - 1][1] = parseFloat(v);
        else if (c === 11) fit.push([parseFloat(v), 0]);
        else if (c === 21 && fit.length) fit[fit.length - 1][1] = parseFloat(v);
      }
      const flags = num(rec, 70);
      const degree = num(rec, 71, 3);
      e.spline = true;
      e.ctrl = ctrl;
      if (fit.length >= 2) {
        e.points = fit;
        e.curved = !(flags & 16);
      } else if (degree <= 1 || (flags & 16)) {
        e.points = ctrl;
        e.curved = false;
      } else if (ctrl.length >= degree + 1 && (ctrl.length - 1) % degree === 0) {
        // Vector editors write every path as piecewise Bézier: on-curve points
        // at every `degree`-th control point, handles between. A segment is
        // straight when its handles lie on its chord.
        e.points = [];
        e.bezier = [];
        e.curved = false;
        for (let i = 0; i + degree < ctrl.length; i += degree) {
          const seg = ctrl.slice(i, i + degree + 1);
          const A = seg[0], B = seg[degree];
          const L = Math.hypot(B[0] - A[0], B[1] - A[1]);
          // Zero-length pieces are editor junk — some close every path with
          // one whose handles fly hundreds of inches out. Skip them.
          if (L < 1e-3) continue;
          if (!e.points.length) e.points.push(A);
          e.points.push(B);
          e.bezier.push(seg);
          for (let k = 1; k < degree; k++) {
            const H = seg[k];
            const off = Math.abs((H[0] - A[0]) * (B[1] - A[1]) - (H[1] - A[1]) * (B[0] - A[0])) / L;
            if (off > 1e-4 * Math.max(1, L)) e.curved = true;
          }
        }
        if (!e.points.length) e.points = [ctrl[0]];
      } else {
        e.points = ctrl;
        e.curved = true;
      }
      e.closed = (flags & 1) === 1 || (e.points.length > 2 && near2(e.points[0], e.points[e.points.length - 1], 1e-6));
      return e;
    }
    case 'CIRCLE':
      e.center = [ocsX * num(rec, 10), num(rec, 20)];
      e.r = num(rec, 40);
      return e;
    case 'ARC':
      e.center = [ocsX * num(rec, 10), num(rec, 20)];
      e.r = num(rec, 40);
      e.a0 = num(rec, 50);
      e.a1 = num(rec, 51);
      return e;
    case 'TEXT':
    case 'MTEXT': {
      const parts = rec.tags.filter(([c]) => c === 3 || c === 1).map(([, v]) => v);
      e.type = 'TEXT';
      e.text = parts.join('')
        .replace(/\\P/g, ' ')
        .replace(/\\[A-Za-z][^;\\]*;/g, '')
        .replace(/[{}]/g, '')
        .trim();
      e.at = [num(rec, 10), num(rec, 20)];
      return e;
    }
    case 'INSERT':
      e.block = tag(rec, 2);
      e.at = [num(rec, 10), num(rec, 20)];
      e.sx = num(rec, 41, 1);
      e.sy = num(rec, 42, 1);
      e.rot = num(rec, 50, 0);
      return e;
    default:
      return null;
  }
}

/** Place a block's entities at an INSERT (translate, scale, rotate). */
function expandInsert(ins, blocks, depth) {
  const block = blocks.get(ins.block);
  if (!block || depth > 8) return [];
  const cos = Math.cos(ins.rot * Math.PI / 180);
  const sin = Math.sin(ins.rot * Math.PI / 180);
  const xf = ([x, y]) => {
    const lx = (x - block.base[0]) * ins.sx;
    const ly = (y - block.base[1]) * ins.sy;
    return [ins.at[0] + lx * cos - ly * sin, ins.at[1] + lx * sin + ly * cos];
  };
  const out = [];
  for (const src of block.entities) {
    if (src.type === 'INSERT') {
      out.push(...expandInsert({ ...src, at: xf(src.at), sx: src.sx * ins.sx, sy: src.sy * ins.sy, rot: src.rot + ins.rot }, blocks, depth + 1));
      continue;
    }
    const e = { ...src };
    // Layer 0 and BYBLOCK color inherit from the insert.
    if (e.layer === '0') e.layer = ins.layer;
    if (e.aci === 0) { e.aci = ins.aci; e.rgb = e.rgb ?? ins.rgb; }
    if (e.points) e.points = e.points.map(xf);
    if (e.center) { e.center = xf(e.center); e.r *= Math.abs(ins.sx); }
    if (e.at) e.at = xf(e.at);
    if (e.a0 !== undefined) { e.a0 += ins.rot; e.a1 += ins.rot; }
    out.push(e);
  }
  return out;
}

const INSUNITS_TO_INCHES = { 1: 1, 2: 12, 4: 1 / 25.4, 5: 1 / 2.54, 6: 1 / 0.0254 };

function parseDxf(file) {
  // Modern DXF is UTF-8; older files are in a code page — fall back to latin1.
  const bytes = fs.readFileSync(file);
  let text = bytes.toString('utf8');
  if (text.includes('�')) text = bytes.toString('latin1');
  const pairs = readPairs(text, file);
  const sections = new Map();
  for (let i = 0; i < pairs.length; i++) {
    if (pairs[i][0] === 0 && pairs[i][1] === 'SECTION' && pairs[i + 1]?.[0] === 2) {
      const name = pairs[i + 1][1];
      let j = i + 2;
      while (j < pairs.length && !(pairs[j][0] === 0 && pairs[j][1] === 'ENDSEC')) j++;
      sections.set(name, pairs.slice(i + 2, j));
      i = j;
    }
  }

  let insunits = 0;
  const header = sections.get('HEADER') ?? [];
  for (let i = 0; i < header.length; i++) {
    if (header[i][0] === 9 && header[i][1] === '$INSUNITS' && header[i + 1]?.[0] === 70) {
      insunits = parseInt(header[i + 1][1], 10);
    }
  }

  const layers = new Map();
  for (const r of records(sections.get('TABLES') ?? [])) {
    if (r.type !== 'LAYER') continue;
    const name = tag(r, 2);
    const aci = tag(r, 62);
    const rgb = tag(r, 420);
    layers.set(name, { aci: aci === undefined ? null : parseInt(aci, 10), rgb: rgb === undefined ? null : parseInt(rgb, 10) });
  }

  const blocks = new Map();
  let current = null;
  for (const r of records(sections.get('BLOCKS') ?? [])) {
    if (r.type === 'BLOCK') { current = { name: tag(r, 2), base: [num(r, 10), num(r, 20)], entities: [] }; blocks.set(current.name, current); }
    else if (r.type === 'ENDBLK') current = null;
    else if (current) { const e = toEntity(r); if (e) current.entities.push(e); }
  }

  const entities = [];
  const skipped = new Map();
  for (const r of records(sections.get('ENTITIES') ?? [])) {
    const e = toEntity(r);
    if (!e) {
      if (!['VERTEX', 'SEQEND', 'ATTRIB', 'VIEWPORT'].includes(r.type)) skipped.set(r.type, (skipped.get(r.type) ?? 0) + 1);
      continue;
    }
    if (e.type === 'INSERT') entities.push(...expandInsert(e, blocks, 0));
    else entities.push(e);
  }

  for (const e of entities) {
    // Effective color: entity truecolor, entity ACI, then the layer's.
    if (e.rgb !== null) e.color = e.rgb;
    else if (e.aci !== null && e.aci !== 256 && e.aci !== 0) e.color = aciToRgb(e.aci) ?? -e.aci;
    else {
      const L = layers.get(e.layer);
      e.color = L ? (L.rgb ?? (L.aci !== null ? aciToRgb(L.aci) ?? -Math.abs(L.aci) : null)) : null;
    }
  }

  return { file, insunits, layers, entities, skipped };
}

// ── Sheet frames ───────────────────────────────────────────────────────

/** Axis-aligned rectangle {minX,minY,maxX,maxY} if these points trace one. */
function asRect(points) {
  let pts = dedupePoints(points);
  if (pts.length === 5 && near2(pts[0], pts[4], 1e-6)) pts = pts.slice(0, 4);
  if (pts.length !== 4) return null;
  for (let i = 0; i < 4; i++) {
    const [ax, ay] = pts[i];
    const [bx, by] = pts[(i + 1) % 4];
    if (Math.abs(ax - bx) > 1e-6 && Math.abs(ay - by) > 1e-6) return null;
  }
  const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
  return { minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys) };
}

function near2(a, b, tol) {
  return Math.abs(a[0] - b[0]) <= tol && Math.abs(a[1] - b[1]) <= tol;
}

/** Drop consecutive repeats (editors often double up corner points). */
function dedupePoints(points) {
  const out = [];
  for (const p of points) if (!out.length || !near2(out[out.length - 1], p, 1e-4)) out.push(p);
  return out;
}

/** Point on a Bézier segment at t (de Casteljau). */
function bezierAt(seg, t) {
  let pts = seg;
  while (pts.length > 1) {
    const next = [];
    for (let i = 0; i + 1 < pts.length; i++) {
      next.push([pts[i][0] + (pts[i + 1][0] - pts[i][0]) * t, pts[i][1] + (pts[i + 1][1] - pts[i][1]) * t]);
    }
    pts = next;
  }
  return pts[0];
}

/** Least-squares circle through points (Kåsa fit), or null if degenerate. */
function fitCircle(points) {
  // Minimise Σ(x² + y² + Dx + Ey + F)² — linear in D, E, F. Work relative to
  // the centroid: a ¼" hole 200" from the origin otherwise drowns in rounding.
  const n = points.length;
  const mx = points.reduce((s, p) => s + p[0], 0) / n;
  const my = points.reduce((s, p) => s + p[1], 0) / n;
  const pts = points.map(([x, y]) => [x - mx, y - my]);
  let sxx = 0, sxy = 0, syy = 0, sx = 0, sy = 0, sxz = 0, syz = 0, sz = 0;
  for (const [x, y] of pts) {
    const z = x * x + y * y;
    sxx += x * x; sxy += x * y; syy += y * y; sx += x; sy += y;
    sxz += x * z; syz += y * z; sz += z;
  }
  const M = [[sxx, sxy, sx], [sxy, syy, sy], [sx, sy, n]];
  const b = [-sxz, -syz, -sz];
  const det = m => m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) -
                   m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) +
                   m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
  const D0 = det(M);
  if (Math.abs(D0) < 1e-12) return null;
  const col = k => M.map((row, i) => row.map((v, j) => (j === k ? b[i] : v)));
  const [D, E, F] = [0, 1, 2].map(k => det(col(k)) / D0);
  const cx = -D / 2, cy = -E / 2;
  const r2 = cx * cx + cy * cy - F;
  return r2 > 0 ? { center: [cx + mx, cy + my], r: Math.sqrt(r2) } : null;
}

/** A closed outline that is really a circle (some editors export circles as polylines or splines). */
function asCircle(e) {
  if (e.type === 'CIRCLE') return { center: e.center, r: e.r };
  if (!e.points || !e.closed) return null;
  let samples;
  if (e.bezier) {
    // Sample the actual curve: a Bézier circle's handles sit off the radius,
    // but every point along it is on it.
    if (!e.curved || e.bezier.length < 2) return null;
    samples = e.bezier.flatMap(seg => [0, 0.25, 0.5, 0.75].map(t => bezierAt(seg, t)));
  } else {
    samples = dedupePoints(e.points);
    if (samples.length > 1 && near2(samples[0], samples[samples.length - 1], 1e-4)) samples = samples.slice(0, -1);
    if (samples.length < 8) return null;
  }
  const c = fitCircle(samples);
  if (!c) return null;
  return samples.every(p => Math.abs(Math.hypot(p[0] - c.center[0], p[1] - c.center[1]) - c.r) <= 0.01 * c.r) ? c : null;
}

/** Arcs that together close a full circle (another common editor export). */
function arcsToCircles(arcs) {
  const groups = new Map();
  for (const a of arcs) {
    const key = `${a.center[0].toFixed(3)},${a.center[1].toFixed(3)},${a.r.toFixed(3)}`;
    const g = groups.get(key) ?? { center: a.center, r: a.r, sweep: 0, layer: a.layer };
    g.sweep += ((a.a1 - a.a0) % 360 + 360) % 360 || 360;
    groups.set(key, g);
  }
  return [...groups.values()].filter(g => g.sweep >= 350);
}

function entityPoint(e) {
  if (e.center) return e.center;
  if (e.at) return e.at;
  const xs = e.points.map(p => p[0]), ys = e.points.map(p => p[1]);
  return [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2];
}

function entityBounds(e) {
  if (e.center) return [e.center[0] - e.r, e.center[1] - e.r, e.center[0] + e.r, e.center[1] + e.r];
  if (e.at) return [e.at[0], e.at[1], e.at[0], e.at[1]];
  const xs = e.points.map(p => p[0]), ys = e.points.map(p => p[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

/** Layers the export draws non-score geometry on. */
const EXPORT_GEOMETRY_LAYER = /boundary|cuts|disassembly/i;

/**
 * Is this entity a score line? By default: anything straight that is not on
 * one of the export's geometry layers — the Score layer itself, plus marks
 * drawn on whatever layer the editor had active (the export's Text layer, 0,
 * a new layer). The CLI overrides narrow it to one layer or one color.
 */
function scoreSelector(doc, opts) {
  const straight = e => !!e.points && !(e.spline && e.curved);
  if (opts.scoreLayer) {
    const want = opts.scoreLayer.toLowerCase();
    return e => e.layer.toLowerCase() === want && (straight(e) || e.type === 'ARC');
  }
  if (opts.scoreColor !== null) return e => e.color === opts.scoreColor && (straight(e) || e.type === 'ARC');
  const sel = e => (/score/i.test(e.layer) && (straight(e) || e.type === 'ARC')) ||
                   (!EXPORT_GEOMETRY_LAYER.test(e.layer) && straight(e));
  if (!doc.entities.some(sel)) {
    const byLayer = new Map();
    for (const e of doc.entities) {
      const k = `${e.layer}`;
      const s = byLayer.get(k) ?? new Map();
      const t = `${e.type}×${colorName(e.color)}`;
      s.set(t, (s.get(t) ?? 0) + 1);
      byLayer.set(k, s);
    }
    const listing = [...byLayer].map(([l, s]) => `  ${l}: ${[...s].map(([t, n]) => `${n} ${t}`).join(', ')}`).join('\n');
    die(`${doc.file}: no score lines found.\nLayers found:\n${listing}\n` +
        'Re-run with --score-layer <name> or --score-color <aci|#rrggbb>.');
  }
  return sel;
}

/**
 * Split a document into sheets. Each sheet boundary (the export's Boundary
 * layer) is one frame; a per-sheet export has one, a combined export many.
 * With no boundary, the whole drawing is one frame sized to its contents —
 * good enough once --state pins it down by disc layout.
 */
function buildFrames(doc, opts) {
  const isScore = scoreSelector(doc, opts);
  const boundaryLayers = /boundary/i;
  const scrapLayers = /disassembly/i;
  const hasCutsLayer = doc.entities.some(e => /cuts/i.test(e.layer));

  let rects = doc.entities
    .filter(e => boundaryLayers.test(e.layer) && e.points && !isScore(e))
    .map(e => asRect(e.points)).filter(Boolean);
  let exact = rects.length > 0;
  if (!exact) {
    // No boundary layer: fall back to the bounding box of everything drawn.
    const geo = doc.entities.filter(e => e.type !== 'TEXT');
    if (geo.length === 0) die(`${doc.file}: no geometry`);
    const b = geo.map(entityBounds);
    rects = [{
      minX: Math.min(...b.map(v => v[0])), minY: Math.min(...b.map(v => v[1])),
      maxX: Math.max(...b.map(v => v[2])), maxY: Math.max(...b.map(v => v[3])),
    }];
  }

  const frames = rects
    .sort((a, b) => (b.maxY - a.maxY) || (a.minX - b.minX))
    .map(r => ({ ...r, exact, circles: [], score: [], scrap: [], texts: [], label: null, layerPrefix: null, curvedIgnored: 0 }));

  const frameOf = (pt, isText) => {
    if (frames.length === 1) return frames[0];
    const pad = 0.01 * (frames[0].maxX - frames[0].minX);
    const inside = frames.find(f => pt[0] >= f.minX - pad && pt[0] <= f.maxX + pad && pt[1] >= f.minY - pad && pt[1] <= f.maxY + pad);
    if (inside || !isText) return inside ?? null;
    // Export labels sit just under their sheet (DXF y-up).
    const below = frames.filter(f => pt[0] >= f.minX - pad && pt[0] <= f.maxX + pad && pt[1] < f.minY);
    below.sort((a, b) => (a.minY - pt[1]) - (b.minY - pt[1]));
    return below[0] ?? null;
  };

  let orphans = 0;
  const arcs = [];
  for (const e of doc.entities) {
    if (boundaryLayers.test(e.layer) && !isScore(e)) { e.readAs = asRect(e.points ?? []) ? 'boundary' : 'boundary layer, not a rect (ignored)'; continue; }
    if (e.type === 'ARC') { if (!isScore(e)) { e.readAs = 'arc (circle piece?)'; arcs.push(e); continue; } }
    const f = frameOf(entityPoint(e), e.type === 'TEXT');
    if (!f) { orphans++; e.readAs = 'outside every sheet (ignored)'; continue; }
    const m = e.layer.match(/^(Sheet\d+)_/i);
    if (m && EXPORT_GEOMETRY_LAYER.test(e.layer)) f.layerPrefix = m[1];

    if (e.type === 'TEXT') { e.readAs = 'text'; f.texts.push(e); continue; }
    if (isScore(e)) {
      e.readAs = 'score';
      if (e.type === 'ARC') {
        const a0 = e.a0 * Math.PI / 180, a1 = e.a1 * Math.PI / 180;
        f.score.push({ layer: e.layer, color: e.color, points: [[e.center[0] + e.r * Math.cos(a0), e.center[1] + e.r * Math.sin(a0)],
                                [e.center[0] + e.r * Math.cos(a1), e.center[1] + e.r * Math.sin(a1)]], closed: false, arc: true });
      } else f.score.push(e);
      continue;
    }
    if (!EXPORT_GEOMETRY_LAYER.test(e.layer) && e.spline && e.curved && !asCircle(e)) { e.readAs = 'curved, off export layers (ignored)'; f.curvedIgnored++; continue; }
    if (scrapLayers.test(e.layer) && e.points) { e.readAs = 'scrap'; f.scrap.push(e); continue; }
    const c = asCircle(e);
    if (c && (!hasCutsLayer || /cuts/i.test(e.layer))) { e.readAs = `circle r=${c.r.toFixed(3)}`; f.circles.push(c); }
    else e.readAs = 'ignored';
  }
  for (const c of arcsToCircles(arcs)) {
    if (hasCutsLayer && !/cuts/i.test(c.layer)) continue;
    const f = frameOf(c.center, false);
    if (f) f.circles.push(c);
  }

  for (const f of frames) {
    // Center holes are concentric circles inside a disc: keep the outer one.
    f.circles.sort((a, b) => b.r - a.r);
    const kept = [];
    for (const c of f.circles) {
      if (!kept.some(k => near2(k.center, c.center, 1e-3 * Math.max(1, k.r)))) kept.push(c);
    }
    f.circles = kept;
    for (const t of f.texts) {
      const m = t.text.match(/^Sheet (\d+) of (\d+)/);
      if (m) f.label = `sheet ${m[1]}`;
    }
    if (!f.label && f.layerPrefix) f.label = f.layerPrefix.toLowerCase().replace('sheet', 'sheet ');
    // The export's own label and legend sit below the sheet; text inside it is a note.
    f.notes = f.texts.filter(t => t.text && t.at[0] >= f.minX && t.at[0] <= f.maxX && t.at[1] >= f.minY && t.at[1] <= f.maxY);
  }
  // Combined exports: report sheets in sheet order, not drawing position.
  const sheetNo = f => Number((f.label ?? '').match(/\d+/)?.[0] ?? Infinity);
  frames.sort((a, b) => sheetNo(a) - sheetNo(b));
  return { frames, orphans };
}

/** Raw drawing units → inches, from $INSUNITS, or guessed from the sheet size. */
function unitScale(doc, frame) {
  if (INSUNITS_TO_INCHES[doc.insunits]) return INSUNITS_TO_INCHES[doc.insunits];
  const w = frame.maxX - frame.minX;
  if (w > 400 && w / 25.4 < 200) return 1 / 25.4; // looks like millimetres
  if (w > 400 && w / 72 < 200) return 1 / 72;     // looks like points (Illustrator)
  return 1;
}

// ── Lines ─────────────────────────────────────────────────────────────

const RAD = 180 / Math.PI;

function mkLine(x1, y1, x2, y2, kind) {
  // Canonical endpoint order — left to right, then top to bottom — so printed
  // coordinates and "end gaps" read the same way for every line.
  if (x2 < x1 - 1e-9 || (Math.abs(x2 - x1) <= 1e-9 && y2 < y1)) [x1, y1, x2, y2] = [x2, y2, x1, y1];
  const len = Math.hypot(x2 - x1, y2 - y1);
  const ang = ((Math.atan2(y2 - y1, x2 - x1) * RAD) % 180 + 180) % 180;
  return { x1, y1, x2, y2, len, ang, mx: (x1 + x2) / 2, my: (y1 + y2) / 2, kind: kind ?? null };
}

function angDiff(a, b) {
  const d = Math.abs(a - b) % 180;
  return Math.min(d, 180 - d);
}

/** Polyline → segments, with runs of collinear points merged into one line. */
function segmentsOf(points, closed) {
  const pts = closed ? [...points, points[0]] : points;
  const segs = [];
  for (let i = 0; i + 1 < pts.length; i++) {
    const [a, b] = [pts[i], pts[i + 1]];
    if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 1e-9) continue;
    const last = segs[segs.length - 1];
    if (last && collinearChain(last, a, b)) last[1] = b;
    else segs.push([a, b]);
  }
  return segs;
}

function collinearChain(seg, a, b) {
  const [p, q] = seg;
  if (!near2(q, a, 1e-9)) return false;
  const u = Math.atan2(q[1] - p[1], q[0] - p[0]) * RAD;
  const v = Math.atan2(b[1] - a[1], b[0] - a[0]) * RAD;
  const d = Math.abs(((v - u) % 360 + 540) % 360 - 180);
  return d < 0.5;
}

/**
 * Tidy a line set: drop exact duplicates and join collinear pieces that touch
 * or overlap — a mark extended by drawing a second segment is one mark.
 */
function normalizeLines(lines) {
  const out = [];
  let dupes = 0, joins = 0;
  for (const l of lines) {
    if (l.len < 1e-6) continue;
    if (out.some(o => sameLine(o, l, 1e-4))) { dupes++; continue; }
    out.push(l);
  }
  let merged = true;
  while (merged) {
    merged = false;
    outer: for (let i = 0; i < out.length; i++) {
      for (let j = i + 1; j < out.length; j++) {
        const a = out[i], b = out[j];
        if (angDiff(a.ang, b.ang) > 1) continue;
        const ux = (a.x2 - a.x1) / a.len, uy = (a.y2 - a.y1) / a.len;
        const off = (x, y) => Math.abs((x - a.x1) * uy - (y - a.y1) * ux);
        if (off(b.x1, b.y1) > 0.02 || off(b.x2, b.y2) > 0.02) continue;
        const t = (x, y) => (x - a.x1) * ux + (y - a.y1) * uy;
        const tb = [t(b.x1, b.y1), t(b.x2, b.y2)].sort((p, q) => p - q);
        if (tb[0] > a.len + 0.02 || tb[1] < -0.02) continue;
        const t0 = Math.min(0, tb[0]), t1 = Math.max(a.len, tb[1]);
        out[i] = mkLine(a.x1 + ux * t0, a.y1 + uy * t0, a.x1 + ux * t1, a.y1 + uy * t1, a.kind ?? b.kind);
        out.splice(j, 1);
        joins++;
        merged = true;
        break outer;
      }
    }
  }
  return { lines: out, dupes, joins };
}

function sameLine(a, b, tol) {
  const n = (ax, ay, bx, by) => Math.abs(ax - bx) <= tol && Math.abs(ay - by) <= tol;
  return (n(a.x1, a.y1, b.x1, b.y1) && n(a.x2, a.y2, b.x2, b.y2)) ||
         (n(a.x1, a.y1, b.x2, b.y2) && n(a.x2, a.y2, b.x1, b.y1));
}

// ── Sheet geometry (layout space) ──────────────────────────────────────

/**
 * Frame contents in layout space. `scale` turns drawing units to inches;
 * `ox, oy` shift the frame's own origin onto the template's (both zero when
 * the boundary rect is present).
 */
function frameToLayout(frame, scale, ox = 0, oy = 0) {
  const X = x => (x - frame.minX) * scale + ox;
  const Y = y => (frame.maxY - y) * scale + oy;
  const lines = [];
  const sources = new Map();
  let arcs = 0, bulges = 0;
  for (const e of frame.score) {
    if (e.arc) arcs++;
    if (e.bulged) bulges++;
    const segs = segmentsOf(e.points, e.closed);
    for (const [a, b] of segs) lines.push(mkLine(X(a[0]), Y(a[1]), X(b[0]), Y(b[1])));
    const key = `${e.layer} (${colorName(e.color)})`;
    sources.set(key, (sources.get(key) ?? 0) + segs.length);
  }
  return {
    W: (frame.maxX - frame.minX) * scale,
    H: (frame.maxY - frame.minY) * scale,
    discs: frame.circles.map(c => ({ x: X(c.center[0]), y: Y(c.center[1]), r: c.r * scale })),
    scrapChains: frame.scrap.map(e => segmentsOf(e.points, e.closed).map(([a, b]) => [[X(a[0]), Y(a[1])], [X(b[0]), Y(b[1])]])),
    lines,
    notes: frame.notes.map(t => ({ text: t.text, x: X(t.at[0]), y: Y(t.at[1]) })),
    sources: [...sources].map(([k, n]) => `${n} from ${k}`).join(', '),
    warnings: [
      arcs && `${arcs} score entities are arcs (read as their chords)`,
      bulges && `${bulges} score polylines have arc segments (read as straight)`,
      frame.curvedIgnored && `${frame.curvedIgnored} curved entities off the export layers ignored (not straight marks)`,
    ].filter(Boolean),
  };
}

/**
 * Scrap rects from the Disassembly layer, for runs without --state. The
 * export leaves out rect edges that lie on the sheet boundary, so a chain is
 * often an L or a U (its bounding box is the rect) and sometimes a single
 * edge, whose rect runs to whichever sheet edge has no disc in the way.
 */
function rectsFromChains(chains, W, H, discs) {
  const rects = [];
  const singles = [];
  for (const chain of chains) {
    const xs = chain.flat().map(p => p[0]), ys = chain.flat().map(p => p[1]);
    const r = { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
    if (r.w > 0.05 && r.h > 0.05) rects.push(r);
    else singles.push(r);
  }
  const free = r => !discs.some(d => d.x > r.x && d.x < r.x + r.w && d.y > r.y && d.y < r.y + r.h);
  const used = new Set();
  // Two parallel edges with the same extent are opposite sides of one band.
  for (let i = 0; i < singles.length; i++) {
    if (used.has(i)) continue;
    const a = singles[i];
    for (let j = i + 1; j < singles.length; j++) {
      if (used.has(j)) continue;
      const b = singles[j];
      const horiz = a.h <= 0.05 && b.h <= 0.05 && Math.abs(a.x - b.x) < 0.05 && Math.abs(a.w - b.w) < 0.05;
      const vert = a.w <= 0.05 && b.w <= 0.05 && Math.abs(a.y - b.y) < 0.05 && Math.abs(a.h - b.h) < 0.05;
      const r = horiz ? { x: a.x, y: Math.min(a.y, b.y), w: a.w, h: Math.abs(a.y - b.y) }
              : vert ? { x: Math.min(a.x, b.x), y: a.y, w: Math.abs(a.x - b.x), h: a.h } : null;
      if (r && free(r)) { rects.push(r); used.add(i); used.add(j); break; }
    }
  }
  singles.forEach((s, i) => {
    if (used.has(i)) return;
    const options = s.h <= 0.05
      ? [{ x: s.x, y: 0, w: s.w, h: s.y }, { x: s.x, y: s.y, w: s.w, h: H - s.y }]
      : [{ x: 0, y: s.y, w: s.x, h: s.h }, { x: s.x, y: s.y, w: W - s.x, h: s.h }];
    const ok = options.filter(r => r.w > 0.05 && r.h > 0.05 && free(r)).sort((a, b) => a.w * a.h - b.w * b.h);
    if (ok.length) rects.push(ok[0]);
  });
  return rects;
}

function makeGeometry(W, H, discs, rects) {
  const G = {
    W, H,
    discs: discs.map((d, i) => ({ x: d.x, y: d.y, r: d.r, label: `D${i + 1}` })),
    rects: rects.map((r, i) => ({ x: r.x, y: r.y, w: r.w, h: r.h, label: `R${i + 1}` })),
  };
  G.byLabel = new Map([...G.discs, ...G.rects].map(o => [o.label, o]));
  return G;
}

// ── Feature context ───────────────────────────────────────────────────

/** First obstacle (disc, rect or sheet edge) hit going from p along u. */
function rayHit(G, p, ux, uy) {
  let best = { t: Infinity, what: null };
  const consider = (t, what) => { if (t > 1e-9 && t < best.t) best = { t, what }; };
  if (ux > 1e-12) consider((G.W - p.x) / ux, 'edge:right');
  if (ux < -1e-12) consider(-p.x / ux, 'edge:left');
  if (uy > 1e-12) consider((G.H - p.y) / uy, 'edge:bottom');
  if (uy < -1e-12) consider(-p.y / uy, 'edge:top');
  for (const d of G.discs) {
    const fx = p.x - d.x, fy = p.y - d.y;
    const b = fx * ux + fy * uy;
    const c = fx * fx + fy * fy - d.r * d.r;
    const disc = b * b - c;
    if (c > 0 && disc >= 0) consider(-b - Math.sqrt(disc), d.label);
  }
  for (const r of G.rects) {
    let t0 = -Infinity, t1 = Infinity, ok = true;
    for (const [pp, u, lo, hi] of [[p.x, ux, r.x, r.x + r.w], [p.y, uy, r.y, r.y + r.h]]) {
      if (Math.abs(u) < 1e-12) { if (pp <= lo || pp >= hi) ok = false; continue; }
      const ta = (lo - pp) / u, tb = (hi - pp) / u;
      t0 = Math.max(t0, Math.min(ta, tb));
      t1 = Math.min(t1, Math.max(ta, tb));
    }
    if (ok && t0 <= t1) consider(t0, r.label);
  }
  return best;
}

function insideObstacle(G, p) {
  if (p.x < 0 || p.y < 0 || p.x > G.W || p.y > G.H) return 'off-sheet';
  for (const d of G.discs) if (Math.hypot(p.x - d.x, p.y - d.y) < d.r - 1e-6) return d.label;
  for (const r of G.rects) if (p.x > r.x && p.x < r.x + r.w && p.y > r.y && p.y < r.y + r.h) return r.label;
  return null;
}

function clearance(G, p) {
  let best = { d: Infinity, what: null };
  const consider = (d, what) => { if (d < best.d) best = { d, what }; };
  consider(p.x, 'edge:left');
  consider(G.W - p.x, 'edge:right');
  consider(p.y, 'edge:top');
  consider(G.H - p.y, 'edge:bottom');
  for (const d of G.discs) consider(Math.hypot(p.x - d.x, p.y - d.y) - d.r, d.label);
  for (const r of G.rects) {
    const cx = Math.max(r.x, Math.min(p.x, r.x + r.w)), cy = Math.max(r.y, Math.min(p.y, r.y + r.h));
    consider(Math.hypot(p.x - cx, p.y - cy), r.label);
  }
  return best;
}

const EDGE_NORMAL = { 'edge:left': [1, 0], 'edge:right': [-1, 0], 'edge:top': [0, 1], 'edge:bottom': [0, -1] };

/** Gap between two obstacles, and the direction straight across it. */
function relation(G, a, b) {
  const A = G.byLabel.get(a), B = G.byLabel.get(b);
  const isDisc = o => o && o.r !== undefined;
  const isRect = o => o && o.w !== undefined;
  const edgeGap = (o, e) => {
    if (isDisc(o)) return { 'edge:left': o.x - o.r, 'edge:right': G.W - o.x - o.r, 'edge:top': o.y - o.r, 'edge:bottom': G.H - o.y - o.r }[e];
    return { 'edge:left': o.x, 'edge:right': G.W - o.x - o.w, 'edge:top': o.y, 'edge:bottom': G.H - o.y - o.h }[e];
  };
  if (isDisc(A) && isDisc(B)) {
    const d = Math.hypot(B.x - A.x, B.y - A.y);
    return { gap: d - A.r - B.r, axis: Math.atan2(B.y - A.y, B.x - A.x) * RAD };
  }
  const [o, e] = A && EDGE_NORMAL[b] ? [A, b] : B && EDGE_NORMAL[a] ? [B, a] : [null, null];
  if (o) return { gap: edgeGap(o, e), axis: Math.atan2(EDGE_NORMAL[e][1], EDGE_NORMAL[e][0]) * RAD };
  const [d, r] = isDisc(A) && isRect(B) ? [A, B] : isDisc(B) && isRect(A) ? [B, A] : [null, null];
  if (d) {
    const cx = Math.max(r.x, Math.min(d.x, r.x + r.w)), cy = Math.max(r.y, Math.min(d.y, r.y + r.h));
    return { gap: Math.hypot(d.x - cx, d.y - cy) - d.r, axis: Math.atan2(cy - d.y, cx - d.x) * RAD };
  }
  if (EDGE_NORMAL[a] && EDGE_NORMAL[b]) {
    const na = EDGE_NORMAL[a], nb = EDGE_NORMAL[b];
    return na[0] * nb[0] + na[1] * nb[1] === 0 ? { corner: true } : { gap: null };
  }
  return null;
}

/**
 * Where a line sits in the web: what the full crossing along its own
 * direction runs between, how much of that crossing the mark covers and where,
 * how wide the corridor is the other way, and how close the nearest cut is.
 */
function lineContext(G, l) {
  const M = { x: l.mx, y: l.my };
  const ins = insideObstacle(G, M);
  if (ins) return { inside: ins };
  const ux = (l.x2 - l.x1) / l.len, uy = (l.y2 - l.y1) / l.len;
  const fwd = rayHit(G, M, ux, uy), back = rayHit(G, M, -ux, -uy);
  const side1 = rayHit(G, M, uy, -ux), side2 = rayHit(G, M, -uy, ux);
  const h = l.len / 2;
  return {
    ends: [back.what, fwd.what],
    crossing: back.t + fwd.t,
    gaps: [back.t - h, fwd.t - h],
    rel: relation(G, back.what, fwd.what),
    corridor: side1.t + side2.t,
    sides: [side1.what, side2.what],
    clear: clearance(G, M),
  };
}

function fmtContext(ctx, l) {
  if (ctx.inside) return `midpoint inside ${ctx.inside}`;
  const parts = [];
  let s = `crosses ${ctx.ends[0]}↔${ctx.ends[1]}`;
  if (ctx.rel?.corner) s += ' (corner)';
  else if (ctx.rel && ctx.rel.gap !== null && ctx.rel.gap !== undefined) {
    s += ` (min gap ${ctx.rel.gap.toFixed(2)}, ∠axis ${angDiff(l.ang, ((ctx.rel.axis % 180) + 180) % 180).toFixed(0)}°)`;
  }
  parts.push(s);
  parts.push(`crossing ${ctx.crossing.toFixed(2)}`);
  parts.push(`mark ${Math.round((100 * l.len) / ctx.crossing)}%`);
  parts.push(`end gaps ${ctx.gaps[0].toFixed(2)}/${ctx.gaps[1].toFixed(2)}`);
  parts.push(`⊥ ${ctx.corridor.toFixed(2)} [${ctx.sides[0]}↔${ctx.sides[1]}]`);
  parts.push(`clear ${ctx.clear.d.toFixed(2)} (${ctx.clear.what})`);
  return parts.join(' · ');
}

// ── Diff ──────────────────────────────────────────────────────────────

/**
 * Pair the baseline's lines with the wanted ones: exact matches first, then
 * the same mark moved or resized (similar angle, and either nearby or still
 * crossing the same two obstacles). What is left over was removed or added.
 */
function diffLines(base, want, tol) {
  const unchanged = [], modified = [];
  const bLeft = new Set(base.map((_, i) => i));
  const wLeft = new Set(want.map((_, i) => i));
  for (const i of [...bLeft]) {
    for (const j of wLeft) {
      if (sameLine(base[i], want[j], tol)) {
        unchanged.push({ a: base[i], b: want[j] });
        bLeft.delete(i);
        wLeft.delete(j);
        break;
      }
    }
  }
  const cands = [];
  for (const i of bLeft) {
    for (const j of wLeft) {
      const a = base[i], b = want[j];
      const da = angDiff(a.ang, b.ang);
      if (da > 25) continue;
      const dm = Math.hypot(a.mx - b.mx, a.my - b.my);
      const sameEnds = a.ctx?.ends && b.ctx?.ends &&
        [...a.ctx.ends].sort().join() === [...b.ctx.ends].sort().join();
      if (dm <= 1.5 || (sameEnds && dm <= 4)) cands.push({ i, j, cost: dm + da / 30 - (sameEnds ? 0.5 : 0) });
    }
  }
  cands.sort((p, q) => p.cost - q.cost);
  for (const c of cands) {
    if (!bLeft.has(c.i) || !wLeft.has(c.j)) continue;
    modified.push({ a: base[c.i], b: want[c.j] });
    bLeft.delete(c.i);
    wLeft.delete(c.j);
  }
  return {
    unchanged, modified,
    removed: [...bLeft].map(i => base[i]),
    added: [...wLeft].map(j => want[j]),
  };
}

/** Give each line the kind of an identical generator line, if there is one. */
function tagKinds(lines, generated, tol) {
  for (const l of lines) {
    const g = generated.find(k => sameLine(k, l, tol));
    l.kind = g ? g.kind : (l.kind ?? null);
  }
}

/** A dropped generator candidate that an added line reproduces. */
function droppedMatch(l, dropped) {
  let best = null;
  for (const d of dropped) {
    if (angDiff(l.ang, d.ang) > 20) continue;
    // too-short candidates are the full crossing; the mark lies inside it.
    const dist = d.reason === 'too-short' ? pointSegDist(l.mx, l.my, d) : Math.hypot(l.mx - d.mx, l.my - d.my);
    if (dist <= 1.0 && (!best || dist < best.dist)) best = { d, dist };
  }
  return best?.d ?? null;
}

function pointSegDist(px, py, s) {
  const vx = s.x2 - s.x1, vy = s.y2 - s.y1;
  const L2 = vx * vx + vy * vy;
  const t = L2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - s.x1) * vx + (py - s.y1) * vy) / L2));
  return Math.hypot(px - (s.x1 + vx * t), py - (s.y1 + vy * t));
}

// ── Reporting ─────────────────────────────────────────────────────────

const f2 = v => v.toFixed(2);
const pt = (x, y) => `(${f2(x)}, ${f2(y)})`;
const signed = v => (v >= 0 ? '+' : '') + v.toFixed(2);
const kindTag = l => (l.kind ? `[${l.kind}] ` : '');
const geomStr = l => `${pt(l.x1, l.y1)}-${pt(l.x2, l.y2)}  len ${f2(l.len)}  ang ${l.ang.toFixed(0)}°`;

function agreement(d) {
  const n = d.unchanged.length + d.modified.length + d.removed.length + d.added.length;
  return n === 0 ? 1 : (d.unchanged.length + 0.5 * d.modified.length) / n;
}

function printSheet(rep, opts) {
  const { name, G, d, base, want } = rep;
  const out = [];
  const log = s => out.push(s);
  log(`\n━━ ${name} ━━  ${rep.where}`);
  log(`   ${f2(G.W)} x ${f2(G.H)} · ${G.discs.length} discs · ${G.rects.length} scrap rects`);
  for (const w of rep.info) log(`   ${w}`);
  for (const w of rep.warnings) log(`   ⚠ ${w}`);
  log(`   base ${base.length} lines (${rep.baseName}) · want ${want.length} lines`);
  log(`   unchanged ${d.unchanged.length} · modified ${d.modified.length} · removed ${d.removed.length} · added ${d.added.length}` +
      `   agreement ${Math.round(100 * agreement(d))}%`);

  if (base.some(l => l.kind)) {
    const kinds = new Map();
    const bump = (k, field) => {
      const row = kinds.get(k) ?? { total: 0, unchanged: 0, modified: 0, removed: 0, dlen: 0, dang: 0, shift: 0 };
      row[field]++;
      kinds.set(k, row);
      return row;
    };
    for (const l of base) bump(l.kind ?? '?', 'total');
    for (const p of d.unchanged) bump(p.a.kind ?? '?', 'unchanged');
    for (const p of d.modified) {
      const row = bump(p.a.kind ?? '?', 'modified');
      row.dlen += p.b.len - p.a.len;
      row.dang += angDiff(p.a.ang, p.b.ang);
      row.shift += Math.hypot(p.b.mx - p.a.mx, p.b.my - p.a.my);
    }
    for (const l of d.removed) bump(l.kind ?? '?', 'removed');
    log('');
    log('   by kind      total  unch   mod   rem    mod avg: Δlen   |Δang|  shift');
    for (const [k, r] of [...kinds].sort((a, b) => b[1].total - a[1].total)) {
      const avg = r.modified ? `${signed(r.dlen / r.modified).padStart(14)}  ${(r.dang / r.modified).toFixed(0).padStart(5)}°  ${f2(r.shift / r.modified).padStart(5)}` : '';
      log(`   ${k.padEnd(10)} ${String(r.total).padStart(6)} ${String(r.unchanged).padStart(5)} ${String(r.modified).padStart(5)} ${String(r.removed).padStart(5)}  ${avg}`);
    }
  }

  if (!opts.brief) {
    if (d.removed.length) {
      log('\n   REMOVED (in base, not wanted)');
      for (const l of d.removed) {
        log(`   - ${kindTag(l)}${geomStr(l)}`);
        log(`       ${fmtContext(l.ctx, l)}`);
      }
    }
    if (d.added.length) {
      log('\n   ADDED (wanted, not in base)');
      for (const l of d.added) {
        log(`   + ${geomStr(l)}`);
        log(`       ${fmtContext(l.ctx, l)}`);
        const hints = [];
        const dm = rep.dropped && droppedMatch(l, rep.dropped);
        if (dm) hints.push(`≈ generator candidate [${dm.kind}] dropped: ${dm.reason}`);
        let near = null;
        for (const b of base) {
          const dist = Math.hypot(b.mx - l.mx, b.my - l.my);
          if (!near || dist < near.dist) near = { b, dist };
        }
        if (near && near.dist < 4) hints.push(`nearest base line ${kindTag(near.b)}${f2(near.dist)} away at ang ${near.b.ang.toFixed(0)}°`);
        if (hints.length) log(`       ${hints.join(' · ')}`);
      }
    }
    if (d.modified.length) {
      log('\n   MODIFIED (base → want)');
      for (const { a, b } of d.modified) {
        const ux = (a.x2 - a.x1) / a.len, uy = (a.y2 - a.y1) / a.len;
        const sx = b.mx - a.mx, sy = b.my - a.my;
        log(`   ~ ${kindTag(a)}len ${f2(a.len)}→${f2(b.len)} (${signed(b.len - a.len)}) · ang ${a.ang.toFixed(0)}°→${b.ang.toFixed(0)}° · ` +
            `shift ${signed(sx * ux + sy * uy)} along, ${signed(sx * uy - sy * ux)} across`);
        log(`       was ${pt(a.x1, a.y1)}-${pt(a.x2, a.y2)}  ${fmtContext(a.ctx, a)}`);
        log(`       now ${pt(b.x1, b.y1)}-${pt(b.x2, b.y2)}  ${fmtContext(b.ctx, b)}`);
      }
    }
    if (rep.notes.length) {
      log('\n   NOTES');
      const changed = [...d.removed, ...d.added, ...d.modified.map(p => p.b)];
      for (const n of rep.notes) {
        let near = null;
        for (const l of changed) {
          const dist = pointSegDist(n.x, n.y, l);
          if (!near || dist < near.dist) near = { l, dist };
        }
        const which = near ? ` — nearest change ${f2(near.dist)} away: ${geomStr(near.l)}` : '';
        log(`   "${n.text}" at ${pt(n.x, n.y)}${which}`);
      }
    }
    const refs = new Set();
    for (const l of [...d.removed, ...d.added, ...d.modified.flatMap(p => [p.a, p.b])]) {
      if (!l.ctx || l.ctx.inside) continue;
      for (const w of [...l.ctx.ends, ...l.ctx.sides, l.ctx.clear.what]) if (w && /^[DR]\d/.test(w)) refs.add(w);
    }
    if (refs.size) {
      log('\n   referenced');
      const sorted = [...refs].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
      for (const r of sorted) {
        const o = G.byLabel.get(r);
        log(o.r !== undefined
          ? `     ${r.padEnd(4)} c=${pt(o.x, o.y)} ⌀${(2 * o.r).toFixed(3)}`
          : `     ${r.padEnd(4)} ${pt(o.x, o.y)} ${f2(o.w)} x ${f2(o.h)}`);
      }
    }
  }
  console.log(out.join('\n'));
}

function writeOverlay(rep, dir) {
  const s = 8, pad = 2;
  const { G, d } = rep;
  const cv = new Canvas(G.W * s + pad * 2, G.H * s + pad * 2, [15, 15, 35]);
  const X = x => pad + x * s, Y = y => pad + y * s;
  cv.rect(X(0), Y(0), X(G.W), Y(G.H), [90, 90, 100]);
  for (const r of G.rects) cv.rect(X(r.x), Y(r.y), X(r.x + r.w), Y(r.y + r.h), [120, 40, 120]);
  for (const c of G.discs) cv.disc(X(c.x), Y(c.y), c.r * s, [36, 28, 58], [100, 70, 170]);
  const draw = (l, color, w) => cv.line(X(l.x1), Y(l.y1), X(l.x2), Y(l.y2), color, w);
  for (const p of d.unchanged) draw(p.b, [150, 150, 150], 0);
  for (const p of d.modified) draw(p.a, [255, 170, 0], 1);
  for (const p of d.modified) draw(p.b, [0, 220, 255], 1);
  for (const l of d.removed) draw(l, [255, 60, 60], 1);
  for (const l of d.added) draw(l, [60, 255, 90], 1);
  for (const n of rep.notes) {
    cv.line(X(n.x) - 4, Y(n.y) - 4, X(n.x) + 4, Y(n.y) + 4, [255, 255, 255], 0);
    cv.line(X(n.x) - 4, Y(n.y) + 4, X(n.x) + 4, Y(n.y) - 4, [255, 255, 255], 0);
  }
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${rep.name.replace(/[^\w.-]+/g, '_')}.png`);
  fs.writeFileSync(file, cv.toPNG());
  return file;
}

// ── Pipeline (--state) ─────────────────────────────────────────────────

function loadPipeline(stateFile) {
  const rs = require('./render-sheet.cjs');
  const { generateWebScoreLines } = require(path.join(rs.BUILD_ROOT, 'core', 'webScoreLines.js'));
  const state = rs.readState(stateFile);
  const result = rs.buildResult(state);
  const templates = [];
  const byId = new Map();
  // Score lines for any sheet with the state's settings, plus the marks the
  // generator considered and dropped (Negative Space mode only).
  const generate = (sheet) => {
    let lines = sheet.scoreLines || [];
    let dropped = [];
    if (state.score.enabled && state.score.mode === 'web') {
      const debug = { dropped: [] };
      lines = generateWebScoreLines(sheet, state.score, debug);
      dropped = debug.dropped.map(l => ({ ...mkLine(l.x1, l.y1, l.x2, l.y2, l.kind), reason: l.reason }));
    }
    return { lines: normalizeLines(lines.map(l => mkLine(l.x1, l.y1, l.x2, l.y2, l.kind))).lines, dropped };
  };
  result.sheets.forEach((sheet, i) => {
    let t = byId.get(sheet.templateId);
    if (!t) {
      t = { index: templates.length + 1, sheet, ...generate(sheet), exportSheets: [] };
      templates.push(t);
      byId.set(sheet.templateId, t);
    }
    t.exportSheets.push(i + 1);
  });
  const w = state.score.webSettings;
  const summary = state.score.mode === 'web'
    ? `handBreak=${w.minHandBreak}" maxNeck=${w.maxNeckWidth}" pieceSpan=${w.maxPieceSpan}" markFraction=${w.markFraction} maxMark=${w.maxMarkLength}" endMargin=${w.endMargin}"`
    : `score mode "${state.score.mode}" — not Negative Space`;
  return { state, templates, summary, generate };
}

/**
 * Find the template a frame shows, by disc layout. Tries the file's declared
 * units first, then the scale implied by the sheet and disc sizes; the offset
 * is zero when the boundary is present, otherwise found by lining up a disc.
 */
function registerFrame(frame, doc, pipeline) {
  const raw = frame.circles;
  if (raw.length === 0) return null;
  const rawMaxR = Math.max(...raw.map(c => c.r));
  const scales = [unitScale(doc, frame)];
  for (const t of pipeline.templates) {
    const maxR = Math.max(...t.sheet.discs.map(d => d.diameter / 2));
    scales.push(maxR / rawMaxR);
    if (frame.exact) scales.push(t.sheet.width / (frame.maxX - frame.minX));
  }
  const tried = new Set();
  for (const scale of scales) {
    const key = scale.toPrecision(6);
    if (tried.has(key)) continue;
    tried.add(key);
    const circles = raw.map(c => ({ x: (c.center[0] - frame.minX) * scale, y: (frame.maxY - c.center[1]) * scale, r: c.r * scale }));
    for (const t of pipeline.templates) {
      const discs = t.sheet.discs;
      if (discs.length !== circles.length) continue;
      const c0 = circles.reduce((m, c) => (c.r > m.r ? c : m));
      const offsets = frame.exact ? [[0, 0]] : [];
      for (const dd of discs) if (Math.abs(dd.diameter / 2 - c0.r) < 0.02) offsets.push([dd.x - c0.x, dd.y - c0.y]);
      for (const [ox, oy] of offsets) {
        const all = circles.every(c => discs.some(dd =>
          Math.abs(dd.x - (c.x + ox)) < 0.05 && Math.abs(dd.y - (c.y + oy)) < 0.05 && Math.abs(dd.diameter / 2 - c.r) < 0.02));
        if (all) return { template: t, scale, ox, oy };
      }
    }
  }
  return null;
}

function dumpDoc(doc, opts) {
  buildFrames(doc, opts);
  console.log(`\n== ${doc.file}  ($INSUNITS ${doc.insunits})`);
  for (const e of doc.entities) {
    const pts = e.points ? dedupePoints(e.points) : null;
    const geo = e.center ? `c=(${e.center.map(v => v.toFixed(3)).join(', ')}) r=${e.r.toFixed(3)}`
      : e.at ? `at (${e.at.map(v => v.toFixed(3)).join(', ')}) "${e.text ?? e.block}"`
      : `${pts.length} pts ${pts.slice(0, 3).map(p => `(${p[0].toFixed(3)}, ${p[1].toFixed(3)})`).join(' ')}${pts.length > 3 ? ' …' : ''}`;
    const shape = [e.spline && (e.curved ? 'curved spline' : 'straight spline'), e.closed && 'closed'].filter(Boolean).join(', ');
    console.log(`  ${e.type.padEnd(10)} ${e.layer.padEnd(18)} ${colorName(e.color).padEnd(8)} ${(e.readAs ?? '?').padEnd(16)} ${shape ? `[${shape}] ` : ''}${geo}`);
  }
}

/**
 * The baseline to diff `want` against: the current generator, unless --base
 * got. Either way, report whether got.dxf still matches the generator.
 */
function pickBase(gen, gotLines, opts, info, warnings, fromFile) {
  if (gotLines) {
    const drift = diffLines(gen, gotLines, opts.tol);
    const n = drift.modified.length + drift.removed.length + drift.added.length;
    if (n === 0) info.push(`got.dxf = current generator (${gen.length} lines) — settings verified`);
    else {
      const what = `got.dxf differs from the current generator: ${drift.removed.length} only in generator, ` +
        `${drift.added.length} only in got, ${drift.modified.length} moved`;
      if (fromFile) info.push(`${what} (expected if it was exported with older code or settings)`);
      else warnings.push(`${what}. Expected after a code change; before one it means state.json is stale.`);
    }
  }
  if (opts.base === 'got' && gotLines) {
    tagKinds(gotLines, gen, opts.tol);
    return { baseLines: gotLines, baseName: 'got.dxf, kinds from generator' };
  }
  return { baseLines: gen, baseName: 'current generator' };
}

// ── Jobs ──────────────────────────────────────────────────────────────

function collectJobs(opts) {
  const { files } = opts;
  if (files.length === 1 && fs.existsSync(files[0]) && fs.statSync(files[0]).isDirectory()) {
    const groups = new Map();
    for (const name of fs.readdirSync(files[0])) {
      const m = name.match(/^(.*?)[-_. ]*(got|want)\.dxf$/i);
      if (!m) continue;
      const g = groups.get(m[1]) ?? { stem: m[1] };
      g[m[2].toLowerCase()] = path.join(files[0], name);
      groups.set(m[1], g);
    }
    const jobs = [...groups.values()].sort((a, b) => a.stem.localeCompare(b.stem, undefined, { numeric: true }));
    const usable = [];
    for (const j of jobs) {
      if (!j.want) console.log(`skip ${j.stem}: no want file`);
      else if (!j.got && !opts.state) console.log(`skip ${j.stem}: no got file (pass --state to diff against the generator)`);
      else usable.push(j);
    }
    if (usable.length === 0) die(`no <stem>-got.dxf / <stem>-want.dxf pairs in ${files[0]}`);
    return usable;
  }
  for (const f of files) if (!fs.existsSync(f)) die(`no such file: ${f}`);
  const stemOf = f => path.basename(f).replace(/\.dxf$/i, '').replace(/[-_. ]*(got|want)$/i, '');
  if (files.length === 2) return [{ stem: stemOf(files[1]), got: files[0], want: files[1] }];
  if (files.length === 1) {
    if (!opts.state) die('a lone want file needs --state (the current generator is the baseline)');
    return [{ stem: stemOf(files[0]), got: null, want: files[0] }];
  }
  usage(1);
}

/** Discs of two frames, in raw units, describe the same sheet. */
function sameDiscs(a, b) {
  if (a.circles.length !== b.circles.length) return false;
  const rel = f => f.circles.map(c => [c.center[0] - f.minX, c.center[1] - f.minY, c.r]);
  const A = rel(a), B = rel(b);
  const tol = 1e-3 * Math.max(a.maxX - a.minX, 1);
  return A.every(p => B.some(q => Math.abs(p[0] - q[0]) < tol && Math.abs(p[1] - q[1]) < tol && Math.abs(p[2] - q[2]) < tol));
}

function runJob(job, opts, pipeline) {
  const wantDoc = parseDxf(job.want);
  const gotDoc = job.got ? parseDxf(job.got) : null;
  const wantFrames = buildFrames(wantDoc, opts);
  const gotFrames = gotDoc ? buildFrames(gotDoc, opts) : null;
  const reports = [];

  for (const [i, wf] of wantFrames.frames.entries()) {
    const multi = wantFrames.frames.length > 1;
    const name = multi ? `${job.stem} ${wf.label ?? `#${i + 1}`}` : job.stem;
    const info = [], warnings = [];
    if (i === 0) {
      if (wantFrames.orphans) warnings.push(`want: ${wantFrames.orphans} entities lie outside every sheet boundary (ignored)`);
      if (gotFrames?.orphans) warnings.push(`got: ${gotFrames.orphans} entities lie outside every sheet boundary (ignored)`);
      for (const doc of [wantDoc, gotDoc].filter(Boolean)) {
        if (doc.skipped.size) warnings.push(`${path.basename(doc.file)}: ignored ${[...doc.skipped].map(([t, n]) => `${n} ${t}`).join(', ')}`);
      }
    }
    if (!wf.exact) warnings.push('want has no Boundary layer — sheet bounds taken from the drawing extents');

    // Pair with the got frame showing the same discs.
    let gf = null;
    if (gotFrames) {
      gf = gotFrames.frames.length === 1 && wantFrames.frames.length === 1
        ? gotFrames.frames[0]
        : gotFrames.frames.find(f => sameDiscs(f, wf)) ?? null;
      if (!gf) warnings.push('no sheet in the got file has the same discs — diffing without it');
      else if (!sameDiscs(gf, wf)) warnings.push('got and want disc layouts differ — were discs moved while editing?');
    }

    let G, wantLines, gotLines = null, baseLines, baseName, dropped = null, notes;
    let where = wf.label ? `export ${wf.label}` : '';

    if (pipeline) {
      const reg = registerFrame(wf, wantDoc, pipeline);
      if (!reg) {
        info.push(`not in state.json's nesting (${wf.circles.length} circles) — generator runs on this file's own discs and rects, with state.json's settings`);
      } else {
        const t = reg.template;
        where = `template ${t.index}${where ? ` (${where})` : ''} · state sheets ${t.exportSheets.join(', ')}`;
        if (Math.abs(reg.scale - 1) > 1e-6) info.push(`drawing units scaled ×${reg.scale.toPrecision(5)} to inches`);
        const wl = frameToLayout(wf, reg.scale, reg.ox, reg.oy);
        warnings.push(...wl.warnings.map(w => `want: ${w}`));
        info.push(`want lines: ${wl.sources || 'none'}`);
        G = makeGeometry(t.sheet.width, t.sheet.height,
          t.sheet.discs.map(dd => ({ x: dd.x, y: dd.y, r: dd.diameter / 2 })),
          (t.sheet.scrapCuts || []).map(c => ({ x: c.x, y: c.y, w: c.width, h: c.height })));
        wantLines = wl.lines;
        notes = wl.notes;
        dropped = t.dropped;
        if (gf) {
          const greg = registerFrame(gf, gotDoc, pipeline);
          if (!greg || greg.template !== t) warnings.push('got file does not register to the same template');
          else gotLines = normalizeLines(frameToLayout(gf, greg.scale, greg.ox, greg.oy).lines).lines;
        }
        ({ baseLines, baseName } = pickBase(t.lines, gotLines, opts, info, warnings, false));
      }
    }

    if (!G) {
      const scale = unitScale(wantDoc, wf);
      if (Math.abs(scale - 1) > 1e-6) info.push(`drawing units scaled ×${scale.toPrecision(5)} to inches`);
      const wl = frameToLayout(wf, scale);
      warnings.push(...wl.warnings.map(w => `want: ${w}`));
      info.push(`want lines: ${wl.sources || 'none'}`);
      const rects = rectsFromChains(wl.scrapChains, wl.W, wl.H, wl.discs);
      G = makeGeometry(wl.W, wl.H, wl.discs, rects);
      wantLines = wl.lines;
      notes = wl.notes;
      if (gf) gotLines = normalizeLines(frameToLayout(gf, unitScale(gotDoc, gf)).lines).lines;
      if (pipeline) {
        // Not a sheet the state nests to — score the file's own geometry.
        const g = pipeline.generate({
          id: 'file', templateId: 'file', width: wl.W, height: wl.H,
          discs: wl.discs.map(dd => ({ x: dd.x, y: dd.y, diameter: 2 * dd.r, centerHole: null, specId: 'file' })),
          scrapCuts: rects.map(r => ({ x: r.x, y: r.y, width: r.w, height: r.h, edges: { top: true, right: true, bottom: true, left: true } })),
        });
        dropped = g.dropped;
        ({ baseLines, baseName } = pickBase(g.lines, gotLines, opts, info, warnings, true));
        baseName += ', on file geometry';
      } else {
        if (!gotLines) { warnings.push('nothing to diff against'); continue; }
        baseLines = gotLines;
        baseName = 'got.dxf';
      }
    }

    const wn = normalizeLines(wantLines);
    if (wn.dupes) info.push(`want: dropped ${wn.dupes} duplicate lines`);
    if (wn.joins) info.push(`want: joined ${wn.joins} collinear pieces into longer lines`);
    wantLines = wn.lines;
    for (const l of [...baseLines, ...wantLines]) l.ctx = lineContext(G, l);
    if (dropped) for (const l of dropped) l.ctx = null;

    const d = diffLines(baseLines, wantLines, opts.tol);
    const rep = { name, where, G, d, base: baseLines, want: wantLines, baseName, info, warnings, notes, dropped };
    printSheet(rep, opts);
    if (opts.png) console.log(`   overlay → ${writeOverlay(rep, opts.png)}`);
    reports.push(rep);
  }
  return reports;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.files.length === 0) usage(1);
  const jobs = collectJobs(opts);
  if (opts.dump) {
    for (const j of jobs) for (const f of [j.got, j.want]) if (f) dumpDoc(parseDxf(f), opts);
    return;
  }

  let pipeline = null;
  if (opts.state) {
    pipeline = loadPipeline(opts.state);
    console.log(`state     ${opts.state}: ${pipeline.templates.length} templates`);
    console.log(`          ${pipeline.summary}`);
  } else {
    console.log('no --state: comparing got.dxf with want.dxf as drawn (no generator kinds, no settings check)');
  }

  const reports = jobs.flatMap(job => runJob(job, opts, pipeline));

  if (reports.length > 1) {
    console.log('\n━━ summary ━━');
    console.log(`   ${'sheet'.padEnd(18)} ${'where'.padEnd(12)} base  want  unch   mod   rem   add  agree`);
    let tot = { u: 0, m: 0, r: 0, a: 0 };
    for (const r of reports) {
      const { d } = r;
      tot = { u: tot.u + d.unchanged.length, m: tot.m + d.modified.length, r: tot.r + d.removed.length, a: tot.a + d.added.length };
      const where = (r.where.match(/^template \d+/) ?? [''])[0];
      console.log(`   ${r.name.padEnd(18)} ${where.padEnd(12)} ${String(r.base.length).padStart(4)} ${String(r.want.length).padStart(5)} ` +
        `${String(d.unchanged.length).padStart(5)} ${String(d.modified.length).padStart(5)} ${String(d.removed.length).padStart(5)} ` +
        `${String(d.added.length).padStart(5)}  ${String(Math.round(100 * agreement(d))).padStart(4)}%`);
    }
    const all = { unchanged: { length: tot.u }, modified: { length: tot.m }, removed: { length: tot.r }, added: { length: tot.a } };
    console.log(`   ${'all'.padEnd(18)} ${''.padEnd(12)} ${''.padStart(4)} ${''.padStart(5)} ${String(tot.u).padStart(5)} ${String(tot.m).padStart(5)} ` +
      `${String(tot.r).padStart(5)} ${String(tot.a).padStart(5)}  ${String(Math.round(100 * agreement(all))).padStart(4)}%`);
  }
}

if (require.main === module) main();

module.exports = { parseDxf, buildFrames, frameToLayout, rectsFromChains, unitScale, loadPipeline };
