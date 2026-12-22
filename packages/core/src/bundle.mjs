// Draws the lines along the network of corridors (net.mjs) the routed edges make. tracks.mjs gives
// every line a track on each straight run of corridor; here each edge's lines are drawn from end
// to end along their tracks, turning where two of them meet, those that turn together round one
// centre. What is drawn is then handed out by seg, the stretches along which the same edges run:
// a seg's `strands` are its part of its lines. Every edge also gets `strands`, whole, for what
// joins lines inside a box (inside.mjs) and for the studio.
import { STYLE, groupRects, rectOf, textWidth, edgeLabelSize, obstacles } from './model.mjs';
import { placeLabels } from './msagl.mjs';
import { f, sub, len, unit, add } from './geom.mjs';
import { orderLines } from './order.mjs';
import { network } from './net.mjs';
import { tracks, offsetOf } from './tracks.mjs';

const CORNER = 32;   // corner radius of the bundle centre line (wide bundles get more, see cornerRadius)
// Direction triangles are drawn inside the line, so their size follows the line width.
const MARK_LEN = STYLE.lineWidth * 1.15;
const MARK_HALF = STYLE.lineWidth * 0.3;

const left = (u) => ({ x: u.y, y: -u.x }); // left of travel on screen (y points down)

const cornerRadius = (lanes) => Math.max(CORNER, (lanes * STYLE.linePitch) / 2);

export function bundle(model) {
  network(model);
  const order = orderLines(model);
  tracks(model, order);
  const { segs } = model.net;
  for (const e of model.edges) e.width = e.lines.length * STYLE.linePitch;
  // The lanes of each seg, from its left as they run on its first leg: a line, and the edges it runs
  // there for, one way (a line that goes both ways has two).
  for (const sg of segs) {
    const lanes = new Map();
    for (const u of sg.edges) {
      for (const line of u.e.lines) {
        const key = `${u.forward} ${line.id}`;
        if (!lanes.has(key)) lanes.set(key, { line, forward: u.forward, edges: [] });
        lanes.get(key).edges.push(u.e);
      }
    }
    const [leg] = sg.legs;
    const at = (l) => (leg ? itemOn(l, leg).track * Math.sign(leg.tb - leg.ta) : order.get(sg).indexOf(l.line));
    sg.lanes = [...lanes.values()].sort((a, b) => at(a) - at(b));
    sg.width = sg.lanes.length * STYLE.linePitch;
    sg.whole = sg.edges.every(({ e }) => e.route.length === 1); // box to box: no line joins or leaves
  }

  // Each edge's lines, end to end: the track of the line on each run, met at the corners. And the
  // middle of them, for what lies along the edge as a whole.
  const corners = new Map(); // "run run" -> [corner of a lane]: lines that turn together
  for (const e of model.edges) {
    e.lanes = new Map();
    if (!e.visits.length) continue;
    for (const line of e.lines) e.lanes.set(line, lane(model, e, (v) => offsetOf(v.items.get(line)), e.lines.length));
    if (!e.visits.every((v) => v.legs[0].seg.whole)) e.path = lane(model, e, (v) => middle(e.lines.map((l) => offsetOf(v.items.get(l)))), 0).pts;
    for (const ln of e.lanes.values()) {
      for (const c of ln.corners) {
        if (!corners.has(c.key)) corners.set(c.key, []);
        corners.get(c.key).push(c);
      }
    }
  }
  for (const group of corners.values()) round(group);

  // Each seg's part of its lines: a line that turns at a junction does so on the narrower seg, so
  // that the bundle it joins or leaves is drawn straight through.
  for (const sg of segs) {
    sg.strands = sg.lanes.map(({ line, forward, edges }) => {
      const parts = [];
      for (const e of edges) {
        const ln = e.lanes.get(line);
        if (!ln) continue;
        const k = e.route.findIndex((r) => r.seg === sg);
        const from = k ? cutAt(e, ln, k) : null, to = k < e.route.length - 1 ? cutAt(e, ln, k + 1) : null;
        const d = drawn(ln, from, to);
        if (d && !parts.some((x) => x.d === d)) parts.push({ d, ln, from, to });
      }
      return { line, d: parts.map((x) => x.d).join(' '), parts, forward, marks: [] };
    });
  }
  for (const e of model.edges) {
    const first = e.route[0].seg;
    e.strands = first.lanes.filter((l) => l.edges.includes(e)).map(({ line }) => {
      const ln = e.lanes.get(line);
      if (!ln) return { line, d: `M${f(e.path[0].x)},${f(e.path[0].y)}`, marks: [], start: { p: e.path[0], u: { x: 0, y: 0 } }, end: { p: e.path[1], u: { x: 0, y: 0 } } };
      const { pts } = ln, m = pts.length - 1;
      return { line, d: drawn(ln, null, null), marks: [], start: { p: pts[0], u: unit(sub(pts[1], pts[0])) }, end: { p: pts[m], u: unit(sub(pts[m], pts[m - 1])) } };
    });
  }
  for (const sg of segs) marks(model, sg);
  casings(segs, model.net.nodes.size > 0);
  labels(model);
  return model;
}

// a seg's lane on one of its legs
const itemOn = (l, leg) => l.edges[0].visits.find((v) => v.legs.includes(leg)).items.get(l.line);
const middle = (os) => (Math.min(...os) + Math.max(...os)) / 2;
const mix = (a, b, t) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });

// A line along edge e, `offset` giving how far left of each run's line it lies: { pts, legs, corners },
// legs [{ v, a, b }] being the straight pieces between pts, each on visit v, and corners [{ p, k,
// ... }] the turns between them. At a diamond's corner, or a box left at a corner, a bundle of
// `lanes` runs on under the shape, which is drawn on top.
function lane(model, e, offset, lanes) {
  const vs = e.visits;
  const legs = vs.map((v) => {
    const o = offset(v), { run } = v;
    return { v, o, p: add(run.p, run.n, o), u: { x: run.u.x * v.dir, y: run.u.y * v.dir } };
  });
  const at = (leg, t) => add(leg.p, leg.v.run.u, t);
  let pts = [at(legs[0], vs[0].t0)];
  const kept = [legs[0]];
  const last = at(legs[legs.length - 1], vs[vs.length - 1].t1);
  // where two legs meet
  const meet = (a, b) => {
    const cross = a.u.x * b.u.y - a.u.y * b.u.x;
    if (Math.abs(cross) < 1e-6) return null;
    const d = sub(b.p, a.p);
    return add(a.p, a.u, (d.x * b.u.y - d.y * b.u.x) / cross);
  };
  for (let k = 1; k < legs.length; k++) {
    let q = meet(kept[kept.length - 1], legs[k]);
    // a leg shorter than its line has room for between the turns at its ends is left out, and the
    // legs beside it meet at once, if they do ahead
    while (kept.length > 1 && q) {
      const back = pts[pts.length - 1], cur = kept[kept.length - 1];
      if ((q.x - back.x) * cur.u.x + (q.y - back.y) * cur.u.y >= 0) break;
      const q2 = meet(kept[kept.length - 2], legs[k]);
      if (!q2) break;
      kept.pop(); pts.pop();
      q = q2;
    }
    pts.push(q ?? at(legs[k], vs[k].t0));
    kept.push(legs[k]);
  }
  pts.push(last);
  // into the shapes at the ends
  const inset = (id, end, next) => {
    const n = model.items.get(id);
    return diamondInset(n, end, next, lanes) || cornerInset(n, end, next, lanes);
  };
  const z = pts.length - 1;
  const [a, b] = lanes ? [inset(e.from, pts[0], pts[1]), inset(e.to, pts[z], pts[z - 1])] : [0, 0];
  pts = extendEnds(pts, a ? a + 2 : 0, b ? b + 2 : 0);
  const corners = [];
  for (let i = 1; i < z; i++) {
    const [u1, u2] = [unit(sub(pts[i], pts[i - 1])), unit(sub(pts[i + 1], pts[i]))];
    const cross = u1.x * u2.y - u1.y * u2.x; // > 0: right turn on screen
    const turn = Math.acos(Math.max(-1, Math.min(1, u1.x * u2.x + u1.y * u2.y)));
    const [p, q] = [kept[i - 1], kept[i]];
    const ids = [p.v.run.id, q.v.run.id].sort((x, y) => x - y);
    corners[i] = {
      key: ids.join(' '), i, last: z, p: pts[i], u1, u2, cross, turn, k: Math.tan(turn / 2),
      // how far out of the turn the line lies, from the corridors' middle; the room to either side
      out: (Math.sign(cross) * (p.o * p.v.dir + q.o * q.v.dir)) / 2,
      lin: len(sub(pts[i], pts[i - 1])), lout: len(sub(pts[i + 1], pts[i])), r: 0,
    };
  }
  return { pts, legs: kept, corners: corners.filter(Boolean), insets: [a, b] };
}

// The radii of the lines that turn together from one run to another: arcs round one centre, so
// that they stay side by side through the bend. The middle one's is CORNER, or more for a wide
// bundle, so that even the inner line bends round rather than folding over itself; a bend of less
// than 90 degrees gets a larger one, so that its arc is as long as a right angle's. A short leg
// caps it: half of it for each corner at its ends, all of it at the route's first and last leg.
function round(group, lanes) {
  const mid = middle(group.map((c) => c.out));
  const mean = (g) => group.reduce((s, c) => s + g(c), 0) / group.length;
  const wide = lanes ?? Math.round((Math.max(...group.map((c) => c.out)) - mid) * 2 / STYLE.linePitch) + 1;
  const k = Math.abs(group[0].turn - Math.PI / 2) < 1e-6 ? 1 : group[0].k;
  if (k < 1e-6) return;
  const R = Math.min(cornerRadius(wide) / Math.min(k, 1),
    mean((c) => (c.i === 1 ? c.lin : c.lin / 2)) / k, mean((c) => (c.i + 1 === c.last ? c.lout : c.lout / 2)) / k);
  for (const c of group) c.r = c.turn < 0.01 || c.turn > Math.PI - 0.01 ? 0 : Math.max(0, R + c.out - mid);
}

// The pieces of a lane, once its radii are set: the arcs at either end of a leg shrink to fit on it
// (where the corners are too tight for the inner lines, those fold to a sharp corner). Straight
// pieces and arcs in turn: [{ a, b }, { a, b, c }, { a, b }, ...], c the corner an arc is round.
function pieces(ln) {
  if (ln.pieces) return ln.pieces;
  const { pts, corners } = ln;
  const last = pts.length - 1;
  const byLeg = (i) => corners[i - 1]; // the corner at pts[i]
  for (let i = 1; i <= last; i++) {
    const p = i > 1 ? byLeg(i - 1) : null, q = i < last ? byLeg(i) : null;
    const need = (p ? p.r * p.k : 0) + (q ? q.r * q.k : 0);
    const have = len(sub(pts[i], pts[i - 1]));
    if (need > have) for (const c of [p, q]) if (c) c.r *= have / need;
  }
  const out = [];
  let from = pts[0];
  for (const c of corners) {
    const t = c.r < 0.5 ? 0 : c.r * c.k;
    const a = add(c.p, c.u1, -t), b = add(c.p, c.u2, t);
    out.push({ a: from, b: a }, { a, b, c: t ? c : null });
    from = b;
  }
  out.push({ a: from, b: pts[last] });
  return ln.pieces = out;
}

// Where the line `ln` of edge e goes from the k-1st seg of its route to the kth: a place on it,
// { i, s }, s (0 to 1) along its ith piece.
function cutAt(e, ln, k) {
  ln.cuts ??= new Map();
  if (ln.cuts.has(k)) return ln.cuts.get(k);
  const ps = pieces(ln);
  const [s0, s1] = [e.route[k - 1], e.route[k]];
  const J = s1.forward ? s1.seg.path[0] : s1.seg.path[s1.seg.path.length - 1];
  const before = (s0.forward ? s0.seg.legs[s0.seg.legs.length - 1] : s0.seg.legs[0]).run;
  const after = (s1.forward ? s1.seg.legs[0] : s1.seg.legs[s1.seg.legs.length - 1]).run;
  const li = ln.legs.findIndex((l) => l.v.run === before), lo = ln.legs.findIndex((l) => l.v.run === after);
  let cut;
  if (before !== after) {
    // it turns here: with the narrower seg (a leg left out: at the corner in its place)
    const c = 2 * Math.max(0, (li >= 0 ? li : lo - 1)) + 1;
    const i = Math.min(c, ps.length - 2);
    cut = s1.seg.lines.length <= s0.seg.lines.length ? { i, s: 0 } : { i, s: 1 };
  } else {
    // it runs straight on: level with the junction
    const i = 2 * Math.max(0, li);
    const { a, b } = ps[i], u = ln.legs[Math.max(0, li)].u;
    const t = (J.x - a.x) * u.x + (J.y - a.y) * u.y, L = len(sub(b, a));
    const half = (p, t2) => Math.min(0.5, t2 / (2 * (p.c.r * p.c.k)));
    if (t < 0) cut = ps[i - 1]?.c ? { i: i - 1, s: 1 - half(ps[i - 1], -t) } : { i, s: 0 };
    else if (t > L) cut = ps[i + 1]?.c ? { i: i + 1, s: half(ps[i + 1], t - L) } : { i, s: 1 };
    else cut = { i, s: L ? t / L : 0 };
  }
  // (cuts go forward along the line)
  const prev = ln.cuts.get(k - 1);
  if (prev && (cut.i < prev.i || (cut.i === prev.i && cut.s < prev.s))) cut = prev;
  ln.cuts.set(k, cut);
  return cut;
}

// Along an arc: where it is at s (0 to 1), and which way it goes there.
function onArc({ a, c }, s) {
  const side = Math.sign(c.cross), n = { x: -c.u1.y * side, y: c.u1.x * side }; // towards its centre
  const o = add(a, n, c.r), w = c.turn * s;
  return {
    p: { x: o.x - n.x * c.r * Math.cos(w) + c.u1.x * c.r * Math.sin(w), y: o.y - n.y * c.r * Math.cos(w) + c.u1.y * c.r * Math.sin(w) },
    u: { x: c.u1.x * Math.cos(w) + n.x * Math.sin(w), y: c.u1.y * Math.cos(w) + n.y * Math.sin(w) },
  };
}

// The part of a lane between two cuts (null: from its start, to its end) as an SVG path. A cut end
// runs on a little, so that no seam shows between two segs.
const SEAM = 0.6;
function drawn(ln, from, to) {
  const ps = pieces(ln);
  const [i0, s0] = from ? [from.i, from.s] : [0, 0], [i1, s1] = to ? [to.i, to.s] : [ps.length - 1, 1];
  if (i0 > i1 || (i0 === i1 && s1 - s0 < 1e-6 && (from || to))) return '';
  let d = '', at = null;
  const go = (p) => { d += at ? ` L${f(p.x)},${f(p.y)}` : `M${f(p.x)},${f(p.y)}`; at = p; };
  for (let i = i0; i <= i1; i++) {
    const p = ps[i], [t0, t1] = [i === i0 ? s0 : 0, i === i1 ? s1 : 1];
    if (!p.c) {
      if (i % 2) { if (!at || i === i1) go(p.b); continue; } // a sharp corner
      const u = unit(sub(p.b, p.a));
      if (!at) go(add(mix(p.a, p.b, t0), u, from ? -SEAM : 0));
      go(add(mix(p.a, p.b, t1), u, i === i1 && to ? SEAM : 0));
      continue;
    }
    const a = onArc(p, t0), b = onArc(p, t1);
    if (i === i0) { go(add(a.p, a.u, -SEAM)); if (t1 > t0) go(a.p); }
    if (t1 - t0 < 1e-6) continue;
    d += ` A${f(p.c.r)},${f(p.c.r)} 0 0 ${p.c.cross > 0 ? 1 : 0} ${f(b.p.x)},${f(b.p.y)}`;
    at = b.p;
    if (i === i1 && to) go(add(b.p, b.u, SEAM));
  }
  return d;
}

// The part of a lane between two cuts as short straight pieces: [{ a, b, l }], l the length up to a.
const STEP = 60;
function flat(ln, from, to) {
  const ps = pieces(ln);
  const [i0, s0] = from ? [from.i, from.s] : [0, 0], [i1, s1] = to ? [to.i, to.s] : [ps.length - 1, 1];
  const pts = [];
  for (let i = i0; i <= i1; i++) {
    const p = ps[i], [t0, t1] = [i === i0 ? s0 : 0, i === i1 ? s1 : 1];
    if (t1 - t0 < 1e-6) continue;
    const n = p.c ? 6 : Math.max(1, Math.ceil((len(sub(p.b, p.a)) * (t1 - t0)) / STEP));
    for (let k = pts.length ? 1 : 0; k <= n; k++) {
      const t = t0 + ((t1 - t0) * k) / n;
      pts.push(p.c ? onArc(p, t).p : mix(p.a, p.b, t));
    }
  }
  const out = [];
  let l = 0;
  for (let k = 1; k < pts.length; k++) {
    const d = len(sub(pts[k], pts[k - 1]));
    if (d < 1e-6) continue;
    out.push({ a: pts[k - 1], b: pts[k], l, d });
    l += d;
  }
  return out;
}

// Casings, in the background colour under a seg's lines, so that where it crosses what is drawn
// before it there is a clean gap. A bundle from box to box has one all along. A seg of a corridor
// others share has pieces just where one of its lines crosses another seg's: a casing all along
// would cut into the lines beside it where they join and part.
const CASE = 5;     // px a casing is wider than what lies on it
const FLAT = 0.3;   // sine of the angle below which two lines run alongside, not across
function casings(segs, shared) {
  const cell = 64;
  const grid = new Map(); // cell -> pieces of the segs drawn so far
  const cells = ({ a, b }, visit) => {
    for (let x = Math.floor(Math.min(a.x, b.x) / cell); x <= Math.floor(Math.max(a.x, b.x) / cell); x++) {
      for (let y = Math.floor(Math.min(a.y, b.y) / cell); y <= Math.floor(Math.max(a.y, b.y) / cell); y++) visit(`${x},${y}`);
    }
  };
  for (const sg of segs) {
    const cuts = [];
    const mine = [];
    if (!shared) { sg.casing = { d: sg.centre, width: sg.width + CASE }; continue; }
    for (const strand of sg.strands) {
      const { line, parts } = strand;
      for (const { ln, from, to } of parts) {
        const run = flat(ln, from, to);
        const spans = [];
        for (const p of run) {
          mine.push({ ...p, line, strand });
          const near = new Set();
          cells(p, (key) => { for (const q of grid.get(key) ?? []) near.add(q); });
          for (const q of near) {
            if (q.line === line) continue;
            const u = sub(p.b, p.a), v = sub(q.b, q.a), w = sub(q.a, p.a);
            const den = u.x * v.y - u.y * v.x;
            const sin = Math.abs(den) / (p.d * q.d);
            if (sin < FLAT) continue;
            const t = (w.x * v.y - w.y * v.x) / den, s = (w.x * u.y - w.y * u.x) / den;
            if (t < 0 || t > 1 || s < 0 || s > 1) continue;
            // a direction triangle that would be cut is left out
            const X = mix(p.a, p.b, t);
            q.strand.marks = q.strand.marks.filter(([a]) => len(sub(a, X)) > (STYLE.lineWidth + CASE) / sin);
            const half = (STYLE.lineWidth / 2 + ((STYLE.lineWidth + CASE) / 2) * Math.sqrt(1 - sin * sin)) / sin + 0.5;
            spans.push([p.l + t * p.d - half, p.l + t * p.d + half]);
          }
        }
        if (sg.whole) continue; // (cased all along)
        spans.sort((a, b) => a[0] - b[0]);
        for (let i = 0; i < spans.length;) {
          let [l0, l1] = spans[i++];
          while (i < spans.length && spans[i][0] <= l1) l1 = Math.max(l1, spans[i++][1]);
          const on = run.filter((p) => p.l < l1 && p.l + p.d > l0);
          if (!on.length) continue;
          const at = (p, l) => mix(p.a, p.b, Math.max(0, Math.min(1, (l - p.l) / p.d)));
          const pts = [at(on[0], l0), ...on.map((p) => at(p, l1))];
          cuts.push(pts.map((p, k) => `${k ? 'L' : 'M'}${f(p.x)},${f(p.y)}`).join(' '));
        }
      }
    }
    sg.casing = sg.whole ? { d: sg.centre, width: sg.width + CASE } : cuts.length ? { d: cuts.join(' '), width: STYLE.lineWidth + CASE } : null;
    for (const p of mine) cells(p, (key) => { if (!grid.has(key)) grid.set(key, []); grid.get(key).push(p); });
  }
}

// The middle of a seg's lines, `drawn` as a polyline (into the shapes at its ends), and their
// direction triangles: the spots are chosen once on the middle, so every line gets them side by
// side; one just before a box a line ends at, more along the way. A line may travel either way.
function marks(model, sg) {
  if (!sg.legs.length) { sg.drawn = sg.path; sg.centre = `M${f(sg.path[0].x)},${f(sg.path[0].y)}`; return; }
  const n = sg.lanes.length;
  const visits = sg.legs.map((leg) => ({ run: leg.run, dir: Math.sign(leg.tb - leg.ta), t0: leg.ta, t1: leg.tb, offs: sg.lanes.map((l) => offsetOf(itemOn(l, leg))) }));
  const mid = lane(model, { visits, from: sg.from, to: sg.to }, (v) => middle(v.offs), n);
  for (const c of mid.corners) round([c], n);
  sg.drawn = mid.pts;
  sg.centre = drawn(mid, null, null);
  const [a, b] = mid.insets;
  const box = (id) => !model.net.nodes.has(id);
  const last = mid.legs.length - 1;
  const there = markerSpots(mid.pts, n, box(sg.from) ? a : null, box(sg.to) ? b : null);
  const back = markerSpots(mid.pts.slice().reverse(), n, box(sg.to) ? b : null, box(sg.from) ? a : null).map((s) => ({ ...s, i: last - s.i }));
  for (const [k, s] of sg.strands.entries()) {
    if (!s.d) continue;
    s.marks = (s.forward ? there : back).map(({ p, u, i }) => {
      const leg = mid.legs[i];
      return triangle(add(p, leg.v.run.n, leg.v.offs[k] - leg.o), u);
    });
  }
}

// The length of a polyline.
function pathLength(pts) {
  let l = 0;
  for (let i = 1; i < pts.length; i++) l += len(sub(pts[i], pts[i - 1]));
  return l;
}

// Edge labels go beside their bundle where they cover nothing, by MSAGL's edge label placement:
// it walks along the bundle from its middle and takes the first spot clear of other labels,
// then of boxes, notes and container titles, then of lines. MSAGL sees lines as thin (and samples
// them sparsely), so every bundle is also given to it in pieces LINE_STEP px long, and every label
// as its pill grown by half the widest bundle (plus a gap) all round: then a pill that clears the
// lines comes no closer to any bundle than that.
const LINE_STEP = 12;
const LABEL_GAP = 6;
function labels(model) {
  const labelled = model.edges.filter((e) => e.label);
  if (!labelled.length) return;
  const pad = Math.max(...model.edges.map((e) => e.width)) / 2 + LABEL_GAP;
  const boxes = obstacles(model).map((n) => rectOf(n));
  for (const [id, r] of groupRects(model)) {
    const { label, style } = model.groupById.get(id);
    if (label) boxes.push({ x0: r.x0, y0: r.y0, x1: r.x0 + 30 + textWidth(label, style.fontSize), y1: r.y0 + 44 });
  }
  const pieces = [];
  for (const e of model.edges) {
    for (let i = 1; i < e.path.length; i++) {
      const [a, b] = [e.path[i - 1], e.path[i]];
      const n = Math.max(1, Math.round(len(sub(b, a)) / LINE_STEP));
      for (let k = 0; k < n; k++) {
        const at = (t) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
        pieces.push({ path: [at(k / n), at((k + 1) / n)] });
      }
    }
  }
  const spots = placeLabels({
    obstacles: boxes,
    edges: [...model.edges.map((e) => ({ path: e.path, label: e.label && edgeLabelSize(e.label) })), ...pieces],
    pad,
  });
  // MSAGL leaves room for the widest bundle; move each pill in to LABEL_GAP from its own one
  model.edges.forEach((e, i) => {
    if (!spots.has(i)) return;
    const c = spots.get(i);
    const { w, h } = edgeLabelSize(e.label);
    let best = null;
    for (let k = 1; k < e.path.length; k++) {
      const [a, b] = [e.path[k - 1], e.path[k]];
      const t = Math.max(0, Math.min(1, ((c.x - a.x) * (b.x - a.x) + (c.y - a.y) * (b.y - a.y)) / (len(sub(b, a)) ** 2 || 1)));
      const p = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
      const d = len(sub(c, p));
      if (!best || d < best.d) best = { d, p, horizontal: Math.abs(b.y - a.y) < Math.abs(b.x - a.x) };
    }
    const keep = e.width / 2 + LABEL_GAP;
    const { p, horizontal } = best;
    e.labelAt = horizontal
      ? { x: c.x, y: p.y + Math.sign(c.y - p.y || 1) * Math.min(Math.abs(c.y - p.y), keep + h / 2) }
      : { x: p.x + Math.sign(c.x - p.x || 1) * Math.min(Math.abs(c.x - p.x), keep + w / 2), y: c.y };
  });
}

// How far the outermost lane is cut back by the slanted edge where a bundle meets a
// diamond corner. Zero for every other shape.
function diamondInset(shape, end, next, lanes) {
  if (!shape || shape.shape !== 'diamond' || !next) return 0;
  const half = (lanes * STYLE.linePitch) / 2;
  const horizontal = Math.abs(next.x - end.x) > Math.abs(next.y - end.y);
  return horizontal ? half * (shape.w / shape.h) : half * (shape.h / shape.w);
}

// How far a bundle that leaves a box diagonally (from a corner, octilinear routing) runs on into
// it, so that every lane starts under the box, which is drawn on top. Zero for any other end.
function cornerInset(shape, end, next, lanes) {
  if (!shape || shape.shape === 'diamond' || !next) return 0;
  const dx = Math.abs(next.x - end.x), dy = Math.abs(next.y - end.y);
  if (dx < 0.5 || dy < 0.5 || Math.abs(dx - dy) > 0.5) return 0;
  return (lanes * STYLE.linePitch) / 2 + 3;
}

// Lengthen the first and last segment of a polyline (into the shapes at either end).
function extendEnds(pts, a, b) {
  const out = pts.map((p) => ({ ...p }));
  if (a) {
    const u = unit(sub(out[1], out[0]));
    out[0] = { x: out[0].x - u.x * a, y: out[0].y - u.y * a };
  }
  if (b) {
    const k = out.length - 1;
    const u = unit(sub(out[k], out[k - 1]));
    out[k] = { x: out[k].x + u.x * b, y: out[k].y + u.y * b };
  }
  return out;
}

function triangle(p, u) {
  const n = left(u);
  const tip = { x: p.x + u.x * MARK_LEN / 2, y: p.y + u.y * MARK_LEN / 2 };
  const base = { x: p.x - u.x * MARK_LEN / 2, y: p.y - u.y * MARK_LEN / 2 };
  return [tip, { x: base.x + n.x * MARK_HALF, y: base.y + n.y * MARK_HALF },
    { x: base.x - n.x * MARK_HALF, y: base.y - n.y * MARK_HALF }];
}

// Spots on the middle of a bundle for direction triangles, { p, u, i }, i the piece of `pts` they are
// on: one just before the end, and more every markerSpacing px on straight stretches, away from
// corners (the outer lane of an n-lane bundle curves furthest, so the clearance grows with n).
// `startIn`, `endIn`: how far the ends lie under their box; null for a junction, where lines may
// turn in, and none points at a box.
function markerSpots(pts, n, startIn, endIn) {
  const clear = cornerRadius(n) + ((n + 1) / 2) * STYLE.linePitch;
  const out = [];
  const last = pts.length - 2;
  for (let i = 0; i <= last; i++) {
    const a = pts[i], b = pts[i + 1];
    const L = len(sub(b, a));
    const u = unit(sub(b, a));
    const startClear = i === 0 && startIn !== null ? startIn + 4 : clear;
    const at = (t) => out.push({ p: add(a, u, t), u, i });
    if (i === last && endIn !== null) {
      // always one at the end, where an arrowhead would be
      const t = L - endIn - MARK_LEN / 2 - 6;
      if (t > startClear) at(t);
      for (let t2 = t - STYLE.markerSpacing; t2 > startClear + MARK_LEN; t2 -= STYLE.markerSpacing) at(t2);
    } else {
      const usable = L - startClear - clear;
      const k = Math.floor(usable / STYLE.markerSpacing);
      for (let j = 1; j <= k; j++) at(startClear + (usable * j) / (k + 1));
    }
  }
  return out;
}

// Triangles must stand out on every line colour: white on dark lines, dark on light ones.
// `hex` is #rrggbb (model.mjs checks line colours).
export function markColor(hex) {
  const v = parseInt(hex.slice(1), 16);
  const [r, g, b] = [(v >> 16) & 255, (v >> 8) & 255, v & 255].map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.35 ? 'rgba(0,0,0,0.6)' : '#ffffff';
}
