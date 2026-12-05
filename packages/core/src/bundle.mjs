// Draws the lines along the network of corridors (net.mjs) the routed edges make: each seg is one
// bundle, its lines side by side, counted from the left of the way from its `from` to its `to`,
// in the order order.mjs chooses so that lines cross as little as they can where they meet. Where
// corridors join or part (a junction) each line goes on from its lane on one seg to its lane on
// the next by a smooth curve; junctions close together are drawn as one. Every edge then gets
// `strands`, its lines drawn from end to end (through the segs and junctions of its route), for
// what joins lines inside a box (inside.mjs) and for the studio.
import { STYLE, groupRects, rectOf, textWidth, edgeLabelSize } from './model.mjs';
import { placeLabels } from './msagl.mjs';
import { f, sub, len, unit, add } from './geom.mjs';
import { orderLines } from './order.mjs';
import { network } from './net.mjs';

const JGAP = 10;     // a seg stops this far beyond the half-width of the widest seg at its junction
const MIN_RUN = 8;   // shortest straight bit of a seg between two junctions; closer, they are one

const CORNER = 32;   // corner radius of the bundle centre line (wide bundles get more, see cornerRadius)
// Direction triangles are drawn inside the line, so their size follows the line width.
const MARK_LEN = STYLE.lineWidth * 1.15;
const MARK_HALF = STYLE.lineWidth * 0.3;

const left = (u) => ({ x: u.y, y: -u.x }); // left of travel on screen (y points down)

// Offset a polyline by d (positive = left of travel), with mitred corners.
function offset(pts, d) {
  const out = [];
  for (let i = 0; i < pts.length; i++) {
    const nIn = i > 0 ? left(unit(sub(pts[i], pts[i - 1]))) : null;
    const nOut = i < pts.length - 1 ? left(unit(sub(pts[i + 1], pts[i]))) : null;
    let n;
    if (nIn && nOut) {
      // corner: the mitre, where the two offset segments meet
      const dot = nIn.x * nOut.x + nIn.y * nOut.y;
      n = dot > 0.99 ? nIn : { x: (nIn.x + nOut.x) / (1 + dot), y: (nIn.y + nOut.y) / (1 + dot) };
    } else n = nIn ?? nOut;
    out.push({ x: pts[i].x + n.x * d, y: pts[i].y + n.y * d });
  }
  return out;
}

// Corner radii of the bundle centre line, one per inner point of `pts`. A bundle of n lanes bends
// round one centre: lane k's corner is an arc of radius R +- its offset, so neighbouring lanes stay
// exactly one pitch apart through the bend. R is CORNER, or more for a wide bundle, so that even
// the inner lane bends round rather than folding over itself; a bend of less than 90 degrees gets
// a larger R, so that its arc is as long as a right angle's. A short segment caps the arcs: half
// of it for each corner at its ends (all of it at the route's first and last segment), and the
// lanes' arcs then fit too, a lane's segment being longer by as much as its arcs are larger.
const cornerRadius = (lanes) => Math.max(CORNER, (lanes * STYLE.linePitch) / 2);
// tan of half the turn at b: how far from the corner an arc of radius 1 starts
function tanHalfTurn(a, b, c) {
  const u1 = unit(sub(b, a)), u2 = unit(sub(c, b));
  const turn = Math.acos(Math.max(-1, Math.min(1, u1.x * u2.x + u1.y * u2.y)));
  return Math.abs(turn - Math.PI / 2) < 1e-6 ? 1 : Math.tan(turn / 2);
}
function cornerRadii(pts, lanes) {
  const want = cornerRadius(lanes);
  const last = pts.length - 1;
  const radii = [];
  for (let i = 1; i < last; i++) {
    const lin = len(sub(pts[i], pts[i - 1])), lout = len(sub(pts[i + 1], pts[i]));
    const k = tanHalfTurn(pts[i - 1], pts[i], pts[i + 1]);
    if (k < 1e-6) { radii[i] = 0; continue; }
    radii[i] = Math.min(want / Math.min(k, 1), (i - 1 === 0 ? lin : lin / 2) / k, (i + 1 === last ? lout : lout / 2) / k);
  }
  return radii;
}

// SVG path with circular corners, `radii` being those of the centre line (cornerRadii) and d the
// lane's offset (positive = left of travel): the outer lanes of a bend get the larger arcs. Where
// the centre line's corners are too tight for the inner lanes (a wide bundle in a narrow gap),
// those fold to a sharp corner and the outer lanes' arcs shrink to fit their segments.
function roundedPath(pts, radii, d) {
  if (pts.length < 2) return '';
  const last = pts.length - 1;
  const corners = [];
  for (let i = 1; i < last; i++) {
    const a = pts[i - 1], b = pts[i], c = pts[i + 1];
    const u1 = unit(sub(b, a)), u2 = unit(sub(c, b));
    const cross = u1.x * u2.y - u1.y * u2.x; // > 0: right turn on screen
    const turn = Math.acos(Math.max(-1, Math.min(1, u1.x * u2.x + u1.y * u2.y)));
    const r = turn < 0.01 || turn > Math.PI - 0.01 ? 0 : Math.max(0, radii[i] + Math.sign(cross) * d);
    corners[i] = { b, u1, u2, cross, k: Math.tan(turn / 2), r };
  }
  // the arcs at either end of a segment must fit on it
  for (let i = 1; i <= last; i++) {
    const p = corners[i - 1], q = corners[i];
    const need = (p ? p.r * p.k : 0) + (q ? q.r * q.k : 0);
    const have = len(sub(pts[i], pts[i - 1]));
    if (need > have) for (const c of [p, q]) if (c) c.r *= have / need;
  }
  let s = `M${f(pts[0].x)},${f(pts[0].y)}`;
  for (let i = 1; i < last; i++) {
    const { b, u1, u2, cross, k, r } = corners[i];
    if (r < 0.5) {
      s += ` L${f(b.x)},${f(b.y)}`;
      continue;
    }
    const t = r * k;
    const p = { x: b.x - u1.x * t, y: b.y - u1.y * t };
    const q = { x: b.x + u2.x * t, y: b.y + u2.y * t };
    s += ` L${f(p.x)},${f(p.y)} A${f(r)},${f(r)} 0 0 ${cross > 0 ? 1 : 0} ${f(q.x)},${f(q.y)}`;
  }
  const z = pts[last];
  return s + ` L${f(z.x)},${f(z.y)}`;
}

export function bundle(model) {
  network(model);
  const order = orderLines(model);
  const { segs, nodes } = model.net;
  for (const sg of segs) { sg.lanes = order.get(sg); sg.width = sg.lanes.length * STYLE.linePitch; }
  for (const e of model.edges) e.width = e.lines.length * STYLE.linePitch;
  align(model);

  // Junctions: those joined by a seg too short to draw between them are one (a cluster); each
  // seg stops short of a cluster by the half-width of its widest seg and a gap.
  const up = new Map([...nodes.keys()].map((id) => [id, id]));
  const root = (id) => { while (up.get(id) !== id) id = up.get(id); return id; };
  const reach = new Map(); // junction -> how far segs stop short of it
  for (const sg of segs) for (const id of [sg.from, sg.to]) if (nodes.has(id)) reach.set(id, Math.max(reach.get(id) ?? 0, sg.width / 2 + JGAP));
  for (const sg of segs) {
    if (nodes.has(sg.from) && nodes.has(sg.to) && pathLength(sg.path) < reach.get(sg.from) + reach.get(sg.to) + MIN_RUN) {
      const [a, b] = [root(sg.from), root(sg.to)];
      if (a !== b) up.set(b, a);
    }
  }
  const clusterOf = (id) => (nodes.has(id) ? root(id) : null);
  const stop = new Map(); // cluster -> how far segs stop short of it
  for (const id of nodes.keys()) stop.set(root(id), Math.max(stop.get(root(id)) ?? 0, reach.get(id)));
  const inner = (sg) => clusterOf(sg.from) !== null && clusterOf(sg.from) === clusterOf(sg.to);

  for (const sg of segs) {
    sg.inner = inner(sg);
    if (sg.inner) { sg.strands = []; continue; }
    const pts = sg.centre, n = sg.lanes.length;
    // ends at a box: into a diamond's corner, or under a box left at a corner; at a junction: short of it
    const box = (id) => model.items.get(id);
    let a = clusterOf(sg.from) !== null ? stop.get(clusterOf(sg.from)) : 0;
    let b = clusterOf(sg.to) !== null ? stop.get(clusterOf(sg.to)) : 0;
    const L = pathLength(pts);
    if (a + b > L - 2) { const k = Math.max(0, L - 2) / (a + b); a *= k; b *= k; }
    let drawn = cutEnds(pts, a, b);
    const startIn = a ? 0 : diamondInset(box(sg.from), drawn[0], drawn[1], n) || cornerInset(box(sg.from), drawn[0], drawn[1], n);
    const k = drawn.length - 1;
    const endIn = b ? 0 : diamondInset(box(sg.to), drawn[k], drawn[k - 1], n) || cornerInset(box(sg.to), drawn[k], drawn[k - 1], n);
    // At a diamond corner the lanes run on under the diamond, which is drawn on top and
    // cuts them along its slanted edges.
    drawn = extendEnds(drawn, startIn ? startIn + 2 : 0, endIn ? endIn + 2 : 0);
    const radii = cornerRadii(drawn, n);
    sg.drawn = drawn;
    sg.casing = roundedPath(drawn, radii, 0);
    // Triangle spots are chosen once on the centre line, so every lane gets them side by side;
    // one just before a box the line ends at, more along the way. A line may travel either way.
    const spots = { true: markerSpots(drawn, n, startIn, endIn, !b), false: markerSpots(drawn.slice().reverse(), n, endIn, startIn, !a) };
    sg.strands = sg.lanes.map((line, i) => {
      const d = (i - (n - 1) / 2) * STYLE.linePitch;
      const o = offset(drawn, -d); // first line on the left of travel
      const forward = sg.edges.find((u) => u.e.lines.includes(line)).forward;
      const marks = spots[forward].map(({ p, u }) => {
        const nl = left(u), dd = forward ? d : -d;
        return triangle({ x: p.x - nl.x * dd, y: p.y - nl.y * dd }, u);
      });
      const m = o.length - 1;
      // where this lane starts and ends, along the seg (from `from` to `to`)
      const start = { p: o[0], u: unit(sub(o[1], o[0])) };
      const end = { p: o[m], u: unit(sub(o[m], o[m - 1])) };
      const there = roundedPath(o, radii, -d), back = roundedPath(o.slice().reverse(), o.map((_, q) => radii[m - q]), d);
      // drawn the way the line travels (for the theme's moving arrows)
      return { line, d: forward ? there : back, there, back, forward, marks, start, end, length: pathLength(o) };
    });
  }

  // Each cluster: every line that goes through it, from its lane on one seg to its lane on the next.
  const clusters = new Map(); // cluster id -> { id, x, y, joins: [{ line, from, to, d, curve }] }
  const joinOf = new Map(); // `${line} ${seg} ${seg}` -> curve (from the first seg to the second)
  // a lane's end at the seg's `to` end (else its `from` end): where it is, and the way out of
  // the seg there
  const laneEnd = (sg, line, atTo) => {
    const st = sg.strands.find((x) => x.line === line);
    return atTo ? { p: st.end.p, u: st.end.u } : { p: st.start.p, u: { x: -st.start.u.x, y: -st.start.u.y } };
  };
  for (const e of model.edges) {
    const r = e.route;
    for (let k = 0; k < r.length; k++) {
      if (r[k].seg.inner) continue;
      // the next drawn seg along the route, past the segs inside a cluster
      let m = k + 1;
      while (m < r.length && r[m].seg.inner) m++;
      if (m >= r.length) break;
      const a = r[k], b = r[m];
      const c = clusterOf(a.forward ? a.seg.to : a.seg.from);
      if (c === null) continue;
      if (!clusters.has(c)) {
        const members = [...nodes.keys()].filter((id) => root(id) === c).map((id) => nodes.get(id));
        clusters.set(c, { id: c, x: members.reduce((s, q) => s + q.x, 0) / members.length, y: members.reduce((s, q) => s + q.y, 0) / members.length, joins: [] });
      }
      const cl = clusters.get(c);
      for (const line of e.lines) {
        const id = `${line.id} ${a.seg.id} ${b.seg.id}`;
        if (joinOf.has(id) || joinOf.has(`${line.id} ${b.seg.id} ${a.seg.id}`)) continue;
        const p = laneEnd(a.seg, line, a.forward), q = laneEnd(b.seg, line, !b.forward);
        const curve = joint(p.p, p.u, q.p, { x: -q.u.x, y: -q.u.y });
        joinOf.set(id, curve);
        cl.joins.push({ line, d: pathOf(curve), curve });
      }
    }
  }
  model.net.clusters = [...clusters.values()];

  // Each edge's lines, end to end: along each drawn seg of its route, and through each cluster.
  for (const e of model.edges) {
    const first = e.route.find((r) => !r.seg.inner);
    const lanes = first ? first.seg.lanes.filter((l) => e.lines.includes(l)) : e.lines;
    const drawnRoute = e.route.filter((r) => !r.seg.inner);
    e.strands = lanes.map((line) => {
      const parts = [];
      let start = null, end = null;
      drawnRoute.forEach((r, k) => {
        const st = r.seg.strands.find((x) => x.line === line);
        if (!st) return;
        if (k > 0) {
          const prev = drawnRoute[k - 1].seg;
          const c = joinOf.get(`${line.id} ${prev.id} ${r.seg.id}`) ?? joinOf.get(`${line.id} ${r.seg.id} ${prev.id}`)?.slice().reverse();
          if (c) parts.push(pathOf(c));
        }
        parts.push(r.forward ? st.there : st.back);
        const s0 = r.forward ? st.start : { p: st.end.p, u: { x: -st.end.u.x, y: -st.end.u.y } };
        const s1 = r.forward ? st.end : { p: st.start.p, u: { x: -st.start.u.x, y: -st.start.u.y } };
        start ??= s0;
        end = s1;
      });
      return { line, d: parts.join(' '), marks: [], start, end };
    });
  }
  labels(model);
  return model;
}

// Lines that run straight on through a junction keep their place: a seg that runs on in line with
// a wider one is moved sideways (as a whole: `centre` is its path, moved), so that the lanes of
// the lines both carry line up and only the corridor's other side narrows or widens. Widest
// first; a seg is moved once, and only where it keeps clear of the other segs and its boxes.
function align(model) {
  const { segs, nodes } = model.net;
  const P = STYLE.linePitch;
  for (const sg of segs) { sg.shift = 0; sg.centre = sg.path; }
  // the way a seg leaves node id, and the left of that way
  const dirAt = (sg, id) => {
    const pts = id === sg.from ? sg.path : sg.path.slice().reverse();
    return unit(sub(pts[1], pts[0]));
  };
  // lane offsets, left of the seg's way from `from` to `to`
  const laneAt = (sg, l) => ((sg.lanes.length - 1) / 2 - sg.lanes.indexOf(l)) * P;
  const pairs = [];
  for (const [id] of nodes) {
    const here = segs.filter((sg) => (sg.from === id || sg.to === id) && sg.from !== sg.to && sg.path.length > 1);
    for (let i = 0; i < here.length; i++) {
      for (let k = i + 1; k < here.length; k++) {
        const a = here[i], b = here[k];
        const ua = dirAt(a, id), ub = dirAt(b, id);
        if (ua.x * ub.x + ua.y * ub.y > -0.999) continue; // not in line
        const common = a.lanes.filter((l) => b.lanes.includes(l));
        if (!common.length) continue;
        pairs.push({ id, a, b, common });
      }
    }
  }
  pairs.sort((p, q) => q.common.length - p.common.length || Math.max(q.a.width, q.b.width) - Math.max(p.a.width, p.b.width));
  const set = new Set();
  const others = (sg) => segs.filter((o) => o !== sg);
  for (const { id, a, b, common } of pairs) {
    // A line's offset left of the way it travels, from a through the junction into b, is
    // sa (lane in a + a's shift) on a and sb (lane in b + b's shift) on b; they should agree.
    const sa = id === a.to ? 1 : -1, sb = id === b.from ? 1 : -1;
    const shiftFor = (move, fixed, sm, sf) => common.reduce((t, l) => t + sm * sf * (laneAt(fixed, l) + fixed.shift) - laneAt(move, l), 0) / common.length;
    // move the one not moved yet (both free: the narrower)
    const moveB = !set.has(b) && (set.has(a) || b.width <= a.width);
    const [move, fixed] = moveB ? [b, a] : !set.has(a) ? [a, b] : [null, null];
    if (!move) continue;
    const shift = moveB ? shiftFor(b, a, sb, sa) : shiftFor(a, b, sa, sb);
    set.add(fixed);
    if (Math.abs(shift) < 0.5) { set.add(move); continue; }
    const moved = offset(move.path, shift);
    if (fits(moved, move, others(move), model)) { move.shift = shift; move.centre = moved; }
    set.add(move);
  }
}

// Does seg sg, drawn along `pts`, keep clear of the other segs (side by side along a stretch longer
// than its width) and meet its end boxes on their sides?
function fits(pts, sg, others, model) {
  const w = sg.width;
  for (const id of [sg.from, sg.to]) {
    const n = model.items.get(id);
    if (!n) continue;
    const p = id === sg.from ? pts[0] : pts[pts.length - 1];
    const m = w / 2 + 4;
    if (p.x < n.x - n.w / 2 - 1 || p.x > n.x + n.w / 2 + 1 || p.y < n.y - n.h / 2 - 1 || p.y > n.y + n.h / 2 + 1) return false;
    if (Math.abs(p.x - n.x) > n.w / 2 - m && Math.abs(p.y - n.y) > n.h / 2 - m) return false; // into a corner
  }
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i], L = len(sub(b, a));
    if (L < 1) continue;
    const u = unit(sub(b, a));
    for (const o of others) {
      const q = o.centre ?? o.path;
      for (let k = 1; k < q.length; k++) {
        const c = q[k - 1], d = q[k];
        const v = sub(d, c);
        if (Math.abs(u.x * v.y - u.y * v.x) > 1e-6 * len(v)) continue; // not parallel
        const t0 = (c.x - a.x) * u.x + (c.y - a.y) * u.y, t1 = (d.x - a.x) * u.x + (d.y - a.y) * u.y;
        const shared = Math.min(L, Math.max(t0, t1)) - Math.max(0, Math.min(t0, t1));
        if (shared <= Math.max(w, o.width)) continue;
        const apart = Math.abs((c.x - a.x) * u.y - (c.y - a.y) * u.x);
        if (apart < (w + o.width) / 2 - 0.5) return false;
      }
    }
  }
  return true;
}

// The length of a polyline.
function pathLength(pts) {
  let l = 0;
  for (let i = 1; i < pts.length; i++) l += len(sub(pts[i], pts[i - 1]));
  return l;
}

// A polyline with `a` px cut off its start and `b` px off its end.
function cutEnds(pts, a, b) {
  const cut = (p, d) => {
    if (d <= 0) return p;
    for (let i = 1; i < p.length; i++) {
      const l = len(sub(p[i], p[i - 1]));
      if (l > d) return [add(p[i - 1], unit(sub(p[i], p[i - 1])), d), ...p.slice(i)];
      d -= l;
    }
    return p.slice(-2);
  };
  return cut(cut(pts, a).reverse(), b).reverse();
}

// A cubic from a lane's end p0 (travelling along u0) to the next lane's start p3 (along u3): a
// rounded corner where they turn, an S where the lane shifts sideways.
const K = 0.55;
function joint(p0, u0, p3, u3) {
  const cross = u0.x * u3.y - u0.y * u3.x, dot = u0.x * u3.x + u0.y * u3.y;
  const d = sub(p3, p0), D = len(d);
  let k0, k3;
  if (Math.abs(cross) > 0.2) {
    // turn: about the corner where the two lanes would meet
    const a = (d.x * u3.y - d.y * u3.x) / cross, b = (d.x * u0.y - d.y * u0.x) / cross;
    [k0, k3] = a > 0 && b > 0 ? [a * K, b * K] : [D / 2, D / 2];
  } else if (dot > 0) {
    const along = Math.max(D * 0.3, d.x * u0.x + d.y * u0.y);
    [k0, k3] = [along / 2, along / 2];
  } else [k0, k3] = [D * 0.6, D * 0.6];
  // (each end a little into its lane, so that no seam shows where they meet)
  return [add(p0, u0, -SEAM), add(p0, u0, k0), add(p3, u3, -k3), add(p3, u3, SEAM)];
}
const SEAM = 0.8;
const pathOf = (c) => `M${f(c[0].x)},${f(c[0].y)} C${f(c[1].x)},${f(c[1].y)} ${f(c[2].x)},${f(c[2].y)} ${f(c[3].x)},${f(c[3].y)}`;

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
  const obstacles = [...model.items.values()].map((n) => rectOf(n));
  for (const [id, r] of groupRects(model)) {
    const { label, style } = model.groupById.get(id);
    if (label) obstacles.push({ x0: r.x0, y0: r.y0, x1: r.x0 + 30 + textWidth(label, style.fontSize), y1: r.y0 + 44 });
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
    obstacles,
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

// Spots on the centre line for direction triangles: one just before the end, and more every
// markerSpacing px on straight stretches, away from corners (the outer lane of an n-lane bundle
// curves furthest, so the clearance grows with n).
function markerSpots(pts, n, startIn = 0, endIn = 0, endMark = true) {
  const clear = cornerRadius(n) + ((n + 1) / 2) * STYLE.linePitch;
  const tri = (p, u) => ({ p, u });
  const out = [];
  const last = pts.length - 2;
  for (let i = 0; i <= last; i++) {
    const a = pts[i], b = pts[i + 1];
    const L = len(sub(b, a));
    const u = unit(sub(b, a));
    const startClear = i === 0 ? startIn + 4 : clear;
    const endClear = i === last ? (endMark ? 0 : 12) : clear;
    const at = (t) => ({ x: a.x + u.x * t, y: a.y + u.y * t });
    if (i === last && endMark) {
      // always one at the end, where an arrowhead would be
      const t = L - endIn - MARK_LEN / 2 - 6;
      if (t > startClear) out.push(tri(at(t), u));
      for (let t2 = t - STYLE.markerSpacing; t2 > startClear + MARK_LEN; t2 -= STYLE.markerSpacing) out.push(tri(at(t2), u));
    } else {
      const usable = L - startClear - endClear;
      const k = Math.floor(usable / STYLE.markerSpacing);
      for (let j = 1; j <= k; j++) out.push(tri(at(startClear + (usable * j) / (k + 1)), u));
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
