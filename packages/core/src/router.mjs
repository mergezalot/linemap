// The router: every route runs horizontally or vertically and, with `directions: 8`, at 45 degrees
// too, like the lines of a transit map. It answers the request route.mjs makes (see there). Its
// paths start and end exactly where their connection does (a port, a
// diamond corner, a free point; for a box end, inside the box, level with where it leaves it),
// so route.mjs only clips them to the shapes.
//
// A connection marked `apart` (a note's link) is no line of the map: it is routed after all others,
// and shares no corridor where it can help it, as it would be hidden under the lines there.
//
// Routes are found one at a time on a grid whose vertices link to their eight (at right angles four) neighbours,
// the shortest per line first, by A* over (vertex, direction of travel), so that a bend is paid for by its
// angle: 45 degrees a little, 90 more, 135 a lot, and turning back not at all.
//   Shapes   a distance field says how far each vertex is from the nearest box, note or diamond;
//            a route keeps half its width and PAD clear of them.
//   Containers  crossing the border of a container costs FOREIGN, unless the route has to cross
//            it (exactly one of its ends is inside).
//   Corridors  a route may run on the grid edges of routes found before it, whatever boxes those
//            join: there the lines of both run in one corridor, a bundle as wide as all of them.
//            A step on a corridor costs `1 - share` of a step on its own (share 0 to 0.5), so
//            routes join corridors that go their way and leave them late. Routes that share a
//            corridor, directly or through others, form one network.
//   Bands    each corridor stamps a band around itself, per axis (horizontal, vertical and the two
//            diagonals), as wide as the lines on it. A route may not run along the same axis
//            inside the band of another network's corridor (it would lie on top of it), may cross
//            one at a small cost, and may not bend in one; a corridor may not be joined where it
//            would grow into another network's band.
//            It may not grow wider than the boxes beside it leave room for, either.
//   Sides    routes that leave a box by one side at the same grid line share their way out. Where
//            more lines leave by a side than fit on it, those that lose least by it give it up,
//            and all that this changes is routed again (ROUNDS).
// The rules are costs, not walls, so a route is always found; a route that breaks one is searched
// for again in a larger window before it is taken. Each search looks only near its ends at first.
//
// A box end leaves its box straight out of one of its sides, on a grid line away from the
// corners, or, for a shape marked `corners: true`, also at 45 degrees out of a corner or a little
// beside it, where that makes a straight line of one with a kink, but not over what leaves by the
// sides there (CRAMMED); a port
// straight out of its side, at the grid line nearest to it, so that routes from one box can share
// their way out of it. At right angles the grid has lines through every such point (see marks).
// At 45 degrees it is even, and a diamond corner or a free point is not on it: the route is found
// from the nearest grid line, and its first run is then moved onto the exact point (at most half
// a grid step), its bend sliding along the next run, so it stays octilinear.
import { CORNERS, diamondCorners } from './corners.mjs';
import { STYLE } from './model.mjs';

const LINE = STYLE.linePitch;
const GRID = 16;                 // px between grid lines (more for very large maps)
const MAX_VERTICES = 250_000;
export const PAD = 8;            // clearance between a bundle's edge and a shape
const TIGHT = 5;                 // clearance between a corridor of several routes and a shape
const GAP = 8;                   // clearance between two bundles side by side
const FULL = 60;                 // ending at a side of a box that has no room left
const NEAR = 6;                  // grid steps between two stubs that count as close by
const SIDE = 4;                  // what the lines leaving one side of a box leave free at its corners
const DIRS = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]]; // E SE S SW W NW N NE, y down
const SIDE_DIR = { right: 0, bottom: 2, left: 4, top: 6 };
const CORNER_DIR = [6, 0, 2, 4]; // CORNERS: top, right, bottom, left
// Costs, in grid steps.
const BEND = [0, 8, 16, 40, Infinity]; // by 0, 45, 90, 135 and 180 degrees
const TURN = 0.75;               // any bend, at 45 degrees: of two ways as good, the one that turns less often
const MIXED = 2;                 // at 45 degrees, bends of 45 and of 90 degrees in one route
const CROSS = 4;                 // crossing a corridor, and more
const CROSS_LINES = 2;           // for each line of one that crosses a line of the other
const CRAMMED = 24;              // leaving a box over lines that leave it there at another angle, or at a corner past which some lines run
const NEW_STUB = 5;              // leaving a box beside others that leave by the same side, not with them
const ASIDE = 1;                 // leaving a side of a box off its middle, for each grid step (at right angles)
const OPPOSED = 24;              // leaving a box where a route only comes in, or the other way round (at right angles)
const LABELLED = 24;             // leaving by the side a shape has its label on (a person's, below it)
const ROOM = 16;                 // at right angles, a run that has the room keeps this much further (px) from a shape
const CLOSE = 0.25;              // and pays this much more for each step where it does not
const FOREIGN = 120;
const BLOCKED = 4000;
const OVERLAP = 1500;
const BUSY_BEND = 1500;
const ROUNDS = 3;                // times all is routed again where a side of a box is too full
const PENALTY = 1000;            // a route that costs more broke a rule

const turn = (a, b) => { const t = Math.abs(a - b); return t > 4 ? 8 - t : t; };
const unitOf = (d) => { const [x, y] = DIRS[d]; const l = Math.hypot(x, y); return { x: x / l, y: y / l }; };

// Distance from (x, y) to a convex polygon, 0 inside.
function polyDist(x, y, poly) {
  let pos = 0, neg = 0, best = Infinity;
  for (let k = 0; k < poly.length; k++) {
    const a = poly[k], b = poly[(k + 1) % poly.length];
    const cr = (b.x - a.x) * (y - a.y) - (b.y - a.y) * (x - a.x);
    if (cr > 0) pos++; else if (cr < 0) neg++;
    best = Math.min(best, segDist(x, y, a, b));
  }
  return pos === 0 || neg === 0 ? 0 : best;
}
const bounds = (pts) => {
  const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y);
  return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
};

// Where the grid for right angles has lines of its own, [across, down]: through the middle of
// every shape (and so the corners of diamonds), the ports and free points, and halfway between two
// shapes side by side with little room between them.
const TIGHT_GAP = 160;
function marks(req) {
  const mx = [], my = [];
  for (const s of req.shapes) {
    mx.push(s.x); my.push(s.y);
    for (const p of s.ports ?? []) (p.side === 'left' || p.side === 'right' ? my : mx).push(p.at);
  }
  for (const c of req.conns) for (const e of [c.from, c.to]) if (e.point) { mx.push(e.point.x); my.push(e.point.y); }
  const boxes = req.shapes.filter((s) => !s.container).map((s) => bounds(s.outline));
  for (const a of boxes) {
    for (const b of boxes) {
      if (b.x0 > a.x1 && b.x0 - a.x1 < TIGHT_GAP && a.y0 < b.y1 && b.y0 < a.y1) mx.push((a.x1 + b.x0) / 2);
      if (b.y0 > a.y1 && b.y0 - a.y1 < TIGHT_GAP && a.x0 < b.x1 && b.x0 < a.x1) my.push((a.y1 + b.y0) / 2);
    }
  }
  return [mx, my];
}

// How far convex polygon `poly` is to the side of a route that runs from (x, y) in direction `d` for
// `length`: Infinity if it is not beside it there, but ahead or behind.
function flank(x, y, poly, d, length) {
  const u = unitOf(d);
  let lo = Infinity, hi = -Infinity;
  const pts = poly.map((p) => ({ t: (p.x - x) * u.x + (p.y - y) * u.y, o: (p.y - y) * u.x - (p.x - x) * u.y }));
  const take = (o) => { lo = Math.min(lo, o); hi = Math.max(hi, o); };
  pts.forEach((p, k) => {
    const q = pts[(k + 1) % pts.length];
    if (p.t >= 0 && p.t <= length) take(p.o);
    for (const t of [0, length]) if ((p.t < t) !== (q.t < t)) take(p.o + (q.o - p.o) * (t - p.t) / (q.t - p.t));
  });
  return lo > 0 ? lo : hi < 0 ? -hi : Infinity;
}
// Distance from (x, y) to segment a-b, where it is beside the segment (Infinity beyond its ends),
// but Infinity on the segment's own line within `inset` of an end: a route may run on from there.
function besideDist(x, y, a, b, inset) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const L = Math.hypot(dx, dy);
  const t = ((x - a.x) * dx + (y - a.y) * dy) / L;
  if (t < -0.5 || t > L + 0.5) return Infinity;
  const lat = Math.abs((x - a.x) * dy - (y - a.y) * dx) / L;
  return lat < 0.5 && (t < inset || t > L - inset) ? Infinity : lat;
}
function segDist(x, y, a, b) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  const t = l2 ? Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / l2)) : 0;
  return Math.hypot(x - a.x - t * dx, y - a.y - t * dy);
}

// A binary min-heap of state ids keyed by cost.
class Heap {
  constructor() { this.k = []; this.v = []; }
  get size() { return this.k.length; }
  push(key, val) {
    const { k, v } = this;
    let i = k.length;
    k.push(key); v.push(val);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (k[p] <= key) break;
      k[i] = k[p]; v[i] = v[p]; i = p;
    }
    k[i] = key; v[i] = val;
  }
  pop() {
    const { k, v } = this;
    const top = v[0];
    const key = k.pop(), val = v.pop();
    if (k.length) {
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= k.length) break;
        if (c + 1 < k.length && k[c + 1] < k[c]) c++;
        if (k[c] >= key) break;
        k[i] = k[c]; v[i] = v[c]; i = c;
      }
      k[i] = key; v[i] = val;
    }
    return top;
  }
}

export function router(req, { directions = 8, share = 0 } = {}) {
  // a step on a corridor (and a little less than one on its own, whatever the share, so that of
  // two ways as short the shared one wins)
  const ON = 1 - Math.max(share, 0.02);
  const shapes = new Map(req.shapes.map((s) => [s.id, s]));
  const hmax = Math.max(1, ...req.conns.map((c) => c.width ?? 0)) / 2;

  // The grid. At 45 degrees it is even, and anchored at 0 so that it does not shift when the map
  // grows. At right angles its lines may be anywhere: those of the even grid give way to lines
  // through the places routes start, end and pass (see marks), so that they run exactly there.
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  const grow = (x, y) => { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); };
  for (const s of req.shapes) for (const p of s.outline) grow(p.x, p.y);
  for (const c of req.conns) for (const e of [c.from, c.to]) if (e.point) grow(e.point.x, e.point.y);
  const square = directions === 4;
  const step = square ? 2 : 1;
  const bends = square ? BEND : BEND.map((c) => c && c + TURN);
  let G = GRID;
  const margin = () => 6 * G + hmax + PAD;
  while (((x1 - x0 + 2 * margin()) / G) * ((y1 - y0 + 2 * margin()) / G) > MAX_VERTICES) G = Math.ceil(G * 1.25);
  const lines = (lo, hi, at) => {
    const even = [];
    for (let k = Math.floor((lo - margin()) / G); k <= Math.ceil((hi + margin()) / G); k++) even.push(k * G);
    if (!at.length) return even;
    const own = [...at].sort((a, b) => a - b).filter((x, k, all) => !k || x - all[k - 1] > 0.5);
    let k = 0;
    const free = even.filter((x) => {
      while (k < own.length && own[k] < x - G / 2) k++;
      return !(k < own.length && own[k] <= x + G / 2);
    });
    return [...own, ...free].sort((a, b) => a - b);
  };
  const [mx, my] = square ? marks(req) : [[], []];
  const xs = lines(x0, x1, mx), ys = lines(y0, y1, my);
  const W = xs.length, H = ys.length, N = W * H;
  const X = (i) => xs[i], Y = (j) => ys[j];
  // the first line at or after a place, the last at or before it, and the nearest one
  const after = (list, x) => { let a = 0, b = list.length - 1; while (a < b) { const m = (a + b) >> 1; if (list[m] < x) a = m + 1; else b = m; } return a; };
  const before = (list, x) => { let a = 0, b = list.length - 1; while (a < b) { const m = (a + b + 1) >> 1; if (list[m] > x) b = m - 1; else a = m; } return a; };
  const near = (list, x) => { const b = after(list, x); return b > 0 && x - list[b - 1] < list[b] - x ? b - 1 : b; };
  const nearI = (x) => near(xs, x), nearJ = (y) => near(ys, y);

  // Distance from each vertex to the nearest shape (as far as it matters).
  const dist = new Float32Array(N).fill(Infinity);
  const reach = hmax + PAD + G;
  for (const s of req.shapes) {
    if (s.container) continue;
    const b = bounds(s.outline);
    const [ia, ib] = [after(xs, b.x0 - reach), before(xs, b.x1 + reach)];
    const [ja, jb] = [after(ys, b.y0 - reach), before(ys, b.y1 + reach)];
    for (let j = ja; j <= jb; j++) {
      for (let i = ia; i <= ib; i++) {
        const v = j * W + i;
        const d = polyDist(X(i), Y(j), s.outline);
        if (d < dist[v]) dist[v] = d;
      }
    }
  }

  // And how far to either side of each grid edge (from a vertex along E, SE, S, SW) the nearest
  // shape beside it is: the room a corridor has there.
  const flanks = [0, 1, 2, 3].map(() => new Float32Array(N).fill(Infinity));
  const wide = Math.max(reach, 8 * LINE);
  for (const s of req.shapes) {
    if (s.container) continue;
    const b = bounds(s.outline);
    const [ib, jb] = [before(xs, b.x1 + wide), before(ys, b.y1 + wide)];
    for (let j = after(ys, b.y0 - wide); j <= jb; j++) {
      for (let i = after(xs, b.x0 - wide); i <= ib; i++) {
        const v = j * W + i;
        for (let a = 0; a < 4; a += step) {
          const d = flank(X(i), Y(j), s.outline, a, a & 1 ? Math.SQRT2 * G : a ? (ys[j + 1] ?? ys[j]) - ys[j] : (xs[i + 1] ?? xs[i]) - xs[i]);
          if (d < flanks[a][v]) flanks[a][v] = d;
        }
      }
    }
  }

  // Containers: the innermost one at each vertex, and each one's chain of ancestors.
  const containers = req.shapes.filter((s) => s.container);
  const cindex = new Map(containers.map((c, k) => [c.id, k]));
  const parent = containers.map(() => -1);
  const memberOf = new Map(); // non-container shape id -> container index
  containers.forEach((c, k) => {
    for (const id of c.children ?? []) {
      if (cindex.has(id)) parent[cindex.get(id)] = k; else memberOf.set(id, k);
    }
  });
  const anc = containers.map((_, k) => { const out = []; for (let p = k; p >= 0; p = parent[p]) out.push(p); return out; });
  const inner = new Int16Array(N).fill(-1);
  for (const k of [...containers.keys()].sort((a, b) => containers[b].w * containers[b].h - containers[a].w * containers[a].h)) {
    const c = containers[k];
    const [ib, jb] = [before(xs, c.x + c.w / 2), before(ys, c.y + c.h / 2)];
    for (let j = after(ys, c.y - c.h / 2); j <= jb; j++) {
      for (let i = after(xs, c.x - c.w / 2); i <= ib; i++) inner[j * W + i] = k;
    }
  }
  const ancOf = (k) => (k < 0 ? [] : anc[k]);
  const endContainers = (end) => {
    if (end.point) return ancOf(inner[nearJ(end.point.y) * W + nearI(end.point.x)]);
    if (cindex.has(end.shape)) return ancOf(parent[cindex.get(end.shape)]);
    return memberOf.has(end.shape) ? anc[memberOf.get(end.shape)] : [];
  };

  // Corridors: per grid edge (from v along axis a: E, SE, S, SW), the route that first ran on it
  // (-1: none) and the half-width of all lines on it now. And the stubs out of boxes, from an
  // access vertex out of its side (stubKey) -> the route that first took it and the half-width there.
  const occ = [0, 1, 2, 3].map(() => new Int32Array(N).fill(-1));
  const occH = [0, 1, 2, 3].map(() => new Float32Array(N));
  const stubs = new Map();
  const taken = new Map(); // side of a box -> the stubs that take some of it: [{ key, on }], see stretch
  const sides = new Map(); // side of a box -> { h: half the width of all that leaves by it, at: its stubs' access vertices }
  // the grid edge from v in direction d (to w): [axis, the vertex it is stored at]
  const edgeAt = (v, d, w) => (d < 4 ? [d, v] : [d - 4, w]);

  // Bands, per axis and vertex: how much half-width a route running along that axis may have
  // there, as far as the nearest corridor goes (f1; o1: the route that first ran on it) and the
  // nearest other one (f2). A step is clear of a band where its f is at least its half-width. A
  // band runs beside its corridor, not beyond its ends; and on the corridor's own line it stops
  // half a grid step short of them, so that a route may run on straight where a corridor turns off.
  const f1 = [0, 1, 2, 3].map(() => new Float32Array(N).fill(Infinity));
  const f2 = [0, 1, 2, 3].map(() => new Float32Array(N).fill(Infinity));
  const o1 = [0, 1, 2, 3].map(() => new Int32Array(N).fill(-1));
  const h1 = [0, 1, 2, 3].map(() => new Float32Array(N)); // half the width of that nearest corridor
  // how far v is from the bands of every network but `own` (-1: of every network), along axis a
  const clear = (a, v, own) => (own >= 0 && o1[a][v] === own ? f2[a][v] : f1[a][v]);
  const stampSegment = (a, b, h, owner) => {
    if (a.x === b.x && a.y === b.y) return;
    const R = h + GAP + hmax + G;
    const ang = Math.atan2(b.y - a.y, b.x - a.x);
    const axis = ((Math.round(ang / (Math.PI / 4)) % 8) + 8) % 4;
    const F1 = f1[axis], F2 = f2[axis], O1 = o1[axis], H1 = h1[axis];
    const [ib, jb] = [before(xs, Math.max(a.x, b.x) + R), before(ys, Math.max(a.y, b.y) + R)];
    for (let j = after(ys, Math.min(a.y, b.y) - R); j <= jb; j++) {
      for (let i = after(xs, Math.min(a.x, b.x) - R); i <= ib; i++) {
        const v = j * W + i;
        const f = besideDist(X(i), Y(j), a, b, G / 2) - h - GAP;
        if (f >= h + hmax) continue;
        if (O1[v] === owner) { if (f < F1[v]) { F1[v] = f; H1[v] = h; } }
        else if (f < F1[v]) { if (O1[v] >= 0) F2[v] = Math.min(F2[v], F1[v]); F1[v] = f; O1[v] = owner; H1[v] = h; }
        else if (f < F2[v]) F2[v] = f;
      }
    }
  };
  // Is v inside the band of a corridor of any axis but `skip` (for a bend: of any axis)?
  const inBand = (v, h, skip) => {
    for (let a = 0; a < 4; a++) if (a !== skip && f1[a][v] < h) return true;
    return false;
  };
  // What crossing the corridors whose bands v is in costs: by the lines that cross.
  const crossing = (v, h, skip) => {
    let w = 0;
    for (let a = 0; a < 4; a++) if (a !== skip && f1[a][v] < h) w = Math.max(w, h1[a][v]);
    return CROSS + CROSS_LINES * ((2 * w) / LINE) * ((2 * h) / LINE);
  };
  // What starting (or ending) a route of half-width h at access `a` costs. A stub another route takes
  // too is shared, as long as all its lines fit beside the other corridors there; where `strict`, all that
  // leaves by a side has to fit on it (`room` wide). A new one must keep clear of every band, and costs a little
  // where others leave close by.
  // (Of one side, by the grid line it leaves on: a wide route's first vertex is further out.)
  const stubKey = ({ v, d, side }) => (side === undefined ? `${v} ${d}` : `${side} ${d === 2 || d === 6 ? v % W : (v / W) | 0}`);
  // The sides of its box an access takes some of, `on`: [{ side, c, slant, start, end }], c being
  // where on the side its middle is, and start and end those of the side. A route straight out of
  // a side takes its own width there; one at 45 degrees (`slant`) more, and at a corner it may
  // take some of both sides. So: the stretch of a side that a route of half-width h takes.
  const stretch = ({ c, slant, start, end }, h) => {
    const half = slant ? h * Math.SQRT2 : h;
    return [Math.max(start, c - half), Math.min(end, c + half)];
  };
  // Does a route at access `a` leave its box over others that leave it there at another angle?
  // (Those that all leave straight out of a side keep apart by their bands.)
  const crammed = (a, h) => (a.on ?? []).some((p) => taken.get(p.side)?.some(({ key, on: q }) => {
    if (key === stubKey(a) || !(p.slant || q.slant)) return false;
    const [p0, p1] = stretch(p, h), [q0, q1] = stretch(q, stubs.get(key).h);
    return Math.min(p1, q1) - Math.max(p0, q0) > 1;
  }));
  // Does one of two stubs only leave the box, and the other only come in? (`out`: true, false, or
  // null for one whose lines run both ways.)
  const opposed = (p, q) => p.out !== null && q.out !== null && p.out !== q.out;
  let strict = false;
  const stubCost = (a, h, apart) => {
    const { v, d, room = Infinity, side, extra = 0, fits = Infinity } = a;
    const stub = stubs.get(stubKey(a)), beside = sides.get(side);
    const full = (strict && beside && 2 * (beside.h + h) > room ? FULL : 0) + (crammed(a, h) || (stub?.h ?? 0) + h > fits ? CRAMMED : 0) + extra;
    if (stub) return full + (apart ? OVERLAP : 0) + (square && opposed(stub, a) ? OPPOSED : 0) + (side === undefined && clear(d & 3, v, stub.id) < stub.h + h ? OVERLAP : 0);
    if (f1[d & 3][v] < h) return full + OVERLAP;
    const close = beside?.at.some((w) => Math.abs(d === 2 || d === 6 ? X(w % W) - X(v % W) : Y((w / W) | 0) - Y((v / W) | 0)) <= NEAR * G + 0.01);
    return full + (close ? NEW_STUB : 0);
  };

  // Diamond corners, chosen before routing.
  const cornerOf = new Map();
  const ends = req.conns.flatMap((c) => [c.from, c.to]);
  for (const [id, list] of Map.groupBy(ends.filter((e) => e.shape !== undefined), (e) => e.shape)) {
    const s = shapes.get(id);
    if (s.diamond) for (const [end, k] of diamondCorners(s, list.filter((e) => e.port === undefined && e.toward))) cornerOf.set(end, k);
  }

  // Where a route may leave an end: grid vertices `v` it leaves in direction `d` (-1: any), and
  // the exact point P its route starts at (`fit`: off the grid line, a diamond corner or a free
  // point such as a `via`).
  const beyond = (d, at, h) => { // first grid line past `at` in direction d, keeping clear by h + PAD
    const c = DIRS[d];
    if (c[0] > 0) return after(xs, at + h + PAD);
    if (c[0] < 0) return before(xs, at - h - PAD);
    if (c[1] > 0) return after(ys, at + h + PAD);
    return before(ys, at - h - PAD);
  };
  // Two shapes face each other across a gap too small for both ends to keep clear by h + PAD and
  // for a bend between them: the grid line nearest to the middle of the gap, which both leave to
  // instead, so that the route runs straight across (`at`: where along the side; undefined where the shapes do not face each other).
  const across = (s, t, d, at, h) => {
    if (!t || s === t) return undefined;
    const sideways = d === 0 || d === 4, [a, b] = d === 0 || d === 2 ? [s, t] : [t, s]; // a before b
    const [lo, hi] = sideways ? [a.x + a.w / 2, b.x - b.w / 2] : [a.y + a.h / 2, b.y - b.h / 2];
    const [c, half] = sideways ? [t.y, t.h / 2] : [t.x, t.w / 2];
    if (hi < lo || Math.abs(at - c) > half || beyond(sideways ? 0 : 2, lo, h) < beyond(sideways ? 4 : 6, hi, h)) return undefined;
    // (unless something else is in the way)
    const blocked = req.shapes.some((o) => {
      if (o === s || o === t || o.container) return false;
      const [x, w, y, l] = sideways ? [o.x, o.w / 2, o.y, o.h / 2] : [o.y, o.h / 2, o.x, o.w / 2];
      return x + w > lo && x - w < hi && Math.abs(y - at) < l + h;
    });
    return blocked ? undefined : near(sideways ? xs : ys, (lo + hi) / 2);
  };
  const access = (end, h, other) => { // `other`: the end it is joined to
    if (end.point) {
      const [i, j] = [nearI(end.point.x), nearJ(end.point.y)];
      return [{ v: j * W + i, d: -1, P: square ? { x: X(i), y: Y(j) } : end.point, fit: !square }];
    }
    const s = shapes.get(end.shape), t = shapes.get(other.shape);
    const [left, right, top, bottom] = [s.x - s.w / 2, s.x + s.w / 2, s.y - s.h / 2, s.y + s.h / 2];
    const edgeOf = (d) => (d === 0 ? right : d === 4 ? left : d === 2 ? bottom : top); // where a side is
    const fixed = (P, d, fit = false) => {
      const vertical = d === 2 || d === 6;
      const line = across(s, t, d, vertical ? P.x : P.y, h) ?? beyond(d, vertical ? P.y : P.x, h);
      const v = vertical ? line * W + nearI(P.x) : nearJ(P.y) * W + line;
      return [{ v, d, P, fit }];
    };
    const port = end.port !== undefined && s.ports?.find((p) => p.id === end.port);
    if (port && !square && across(s, t, SIDE_DIR[port.side], port.at, h) === undefined) {
      // on the nearest grid line, so that routes out of one box can share their way out of it
      // (and free to slide along its side, to follow a diamond corner at the other end)
      // (across a small gap both ends have to be on one line: any of the side's, see below)
      const sideways = port.side === 'left' || port.side === 'right';
      const P = sideways
        ? { x: s.x + (port.side === 'left' ? -1 : 1) * s.w / 2, y: Y(nearJ(port.at)) }
        : { x: X(nearI(port.at)), y: s.y + (port.side === 'top' ? -1 : 1) * s.h / 2 };
      const keep = h + 6;
      const [end] = fixed(P, SIDE_DIR[port.side]);
      const d = SIDE_DIR[port.side];
      const on = [{ side: `${s.id} ${d}`, c: sideways ? P.y : P.x, start: sideways ? top : left, end: sideways ? bottom : right }];
      return [{ ...end, on, side: `${s.id} ${d}`, room: (sideways ? s.h : s.w) - 2 * SIDE, edge: edgeOf(d), container: s.container, port: true, slide: sideways ? { lo: top + keep, hi: bottom - keep } : { lo: left + keep, hi: right - keep } }];
    }
    if (cornerOf.has(end)) {
      const k = cornerOf.get(end);
      const P = { x: s.x + CORNERS[k][0] * s.w, y: s.y + CORNERS[k][1] * s.h }, d = CORNER_DIR[k];
      if (square) { if (d === 2 || d === 6) P.x = X(nearI(P.x)); else P.y = Y(nearJ(P.y)); } // (half a pixel at most)
      return fixed(P, d, !square);
    }
    // a box: straight out of any side, away from its corners; a plain box also diagonally out of
    // any corner (the lanes run on under the box, which is drawn on top of them)
    const out = [];
    if (s.corners) {
      for (const [sx, sy, d] of [[1, -1, 7], [1, 1, 1], [-1, 1, 3], [-1, -1, 5]]) {
        const C = { x: s.x + sx * s.w / 2, y: s.y + sy * s.h / 2 };
        const t = (h + PAD) * Math.SQRT2 + G / 2; // along each axis: clear of both sides
        const [ci, cj] = [nearI(C.x + sx * t), nearJ(C.y + sy * t)];
        // The grid's diagonal nearest to the corner, and those beside it that still leave the box
        // close to it: `off` px up or down its side (> 0) or along its top or bottom (< 0). So two
        // boxes whose corners are not on one diagonal may still be joined by a straight line.
        const off0 = sx * (X(ci) - C.x) - sy * (Y(cj) - C.y);
        const room = (side) => Math.min(side / 2, side - SIDE - h * Math.SQRT2);
        for (let m = -Math.ceil((s.w / 2 + G) / G); m <= Math.ceil((s.h / 2 + G) / G); m++) {
          const off = off0 + m * G;
          if (m && Math.abs(off) > room(off > 0 ? s.h : s.w)) continue;
          // (from the last vertex on it, on the way to the box, that is clear of the box)
          let [i, j] = m > 0 ? [ci, cj - sy * m] : [ci + sx * m, cj];
          while (m && polyDist(X(i - sx), Y(j - sy), s.outline) >= h + PAD) { i -= sx; j -= sy; }
          // (from inside the box, just off its outline)
          const P = { x: C.x - sx * (Math.max(0, -off) + 1), y: C.y - sy * (Math.max(0, off) + 1) };
          const on = [
            { side: `${s.id} ${sx > 0 ? 0 : 4}`, c: C.y - sy * off, slant: true, start: top, end: bottom },
            { side: `${s.id} ${sy > 0 ? 2 : 6}`, c: C.x + sx * off, slant: true, start: left, end: right },
          ];
          // (`fits`: the half-width of the lines that all still meet the box)
          out.push({ v: j * W + i, d, P, on, fits: Math.min(s.h - off, s.w + off) / Math.SQRT2, extra: (ASIDE * Math.abs(off)) / G });
        }
      }
    }
    // (`s.sides`: the stretch of each side of a container where routes may end)
    const keep = h + 6;
    const along = (list, lo, hi, centre) => {
      let a = after(list, lo), b = before(list, hi);
      if (lo > hi || list[a] > hi || list[b] < lo) a = b = near(list, lo > hi ? centre : (lo + hi) / 2);
      return Array.from({ length: b - a + 1 }, (_, k) => a + k);
    };
    // at right angles a route leaves from the middle of a side, or from its port, unless it can
    // save a bend by moving along the side (as a port at 45 degrees may across a small gap)
    const aside = (d) => (square || port ? (ASIDE * Math.abs(d)) / G : 0);
    const label = (d) => (s.labelled === d ? LABELLED : 0);
    for (const d of port ? [SIDE_DIR[port.side]] : [0, 2, 4, 6]) {
      const vertical = d === 2 || d === 6;
      const mid = port?.at ?? (vertical ? s.x : s.y);
      const line = (at) => across(s, t, d, at, h) ?? beyond(d, edgeOf(d), h);
      const [lo, hi] = s.sides?.[d] ? [s.sides[d][0] + h, s.sides[d][1] - h] : vertical ? [left + keep, right - keep] : [top + keep, bottom - keep];
      const at = { d, slide: { lo, hi }, room: (vertical ? s.w : s.h) - 2 * SIDE, side: `${s.id} ${d}`, edge: edgeOf(d), container: s.container, port: !!port };
      const on = (c) => [{ side: at.side, c, start: vertical ? left : top, end: vertical ? right : bottom }];
      if (vertical) for (const i of along(xs, lo, hi, mid)) out.push({ ...at, v: line(X(i)) * W + i, P: { x: X(i), y: s.y }, on: on(X(i)), extra: aside(X(i) - mid) + label(d) });
      else for (const j of along(ys, lo, hi, mid)) out.push({ ...at, v: j * W + line(Y(j)), P: { x: s.x, y: Y(j) }, on: on(Y(j)), extra: aside(Y(j) - mid) + label(d) });
    }
    return out;
  };

  // Search state, reused by every search (generation stamps instead of clearing).
  const S = N * 8;
  const g = new Float32Array(S), gen = new Uint32Array(S), done = new Uint32Array(S), prev = new Int32Array(S);
  let generation = 0;

  // (`only`: 1 or 2, if it may only turn by 45 or by 90 degrees)
  function search({ A: sources, B: targets, h, crossable, apart }, win, startTurn, only) {
    generation++;
    const bend = (t) => (only && t && t !== only ? Infinity : bends[t]);
    const heap = new Heap();
    const tv = new Map();
    let [ti0, ti1, tj0, tj1] = [Infinity, -Infinity, Infinity, -Infinity];
    for (const t of targets) {
      if (!tv.has(t.v)) tv.set(t.v, []);
      tv.get(t.v).push(t);
      const [i, j] = [t.v % W, (t.v / W) | 0];
      ti0 = Math.min(ti0, i); ti1 = Math.max(ti1, i); tj0 = Math.min(tj0, j); tj1 = Math.max(tj1, j);
    }
    // (steps on corridors cost less: estimating with somewhat less than a plain step finds a
    // route quickly, and a shared one nearly as surely as the cheapest)
    const hw = (1 + ON) / 2;
    const heur = (v) => {
      const i = v % W, j = (v / W) | 0;
      const di = Math.max(xs[ti0] - xs[i], 0, xs[i] - xs[ti1]) / G, dj = Math.max(ys[tj0] - ys[j], 0, ys[j] - ys[tj1]) / G;
      return hw * (step === 2 ? di + dj : Math.max(di, dj) + (Math.SQRT2 - 1) * Math.min(di, dj));
    };
    const startOf = new Map();
    const open = (s, cost, from) => {
      if (gen[s] === generation && g[s] <= cost) return;
      gen[s] = generation; g[s] = cost; prev[s] = from;
      heap.push(cost + heur((s / 8) | 0), s);
    };
    for (const a of sources) {
      for (let d = 0; d < 8; d += step) {
        // (on from a `via` point as the route came to it: it may bend there, but not turn back)
        if (a.d >= 0 ? d !== a.d : startTurn !== undefined && d !== startTurn) continue;
        const c = a.d >= 0 ? stubCost(a, h, apart) : 0;
        const s = a.v * 8 + d;
        if (gen[s] === generation && g[s] <= c) continue;
        startOf.set(s, a);
        open(s, c, -1);
      }
    }
    const foreignCache = new Map();
    const foreign = (a, b) => {
      const key = a * 65536 + b;
      if (foreignCache.has(key)) return foreignCache.get(key);
      const [A, B] = [ancOf(a), ancOf(b)];
      let n = 0;
      for (const k of A) if (!B.includes(k) && !crossable.has(k)) n++;
      for (const k of B) if (!A.includes(k) && !crossable.has(k)) n++;
      foreignCache.set(key, n * FOREIGN);
      return n * FOREIGN;
    };
    let goal = null, goalCost = Infinity;
    const GOAL = -1;
    while (heap.size) {
      const f = heap.k[0];
      const s = heap.pop();
      if (s === GOAL) {
        if (f >= goalCost) break;
        continue;
      }
      if (done[s] === generation) continue;
      done[s] = generation;
      if (f >= goalCost) break;
      const v = (s / 8) | 0, d = s % 8, cost = g[s];
      const hits = tv.get(v);
      if (hits) {
        for (const t of hits) {
          const extra = t.d < 0 ? 0 : bend(turn(d, (t.d + 4) % 8)) + stubCost(t, h, apart);
          if (cost + extra < goalCost) { goalCost = cost + extra; goal = { s, t }; heap.push(goalCost, GOAL); }
        }
      }
      const i = v % W, j = (v / W) | 0;
      // the corridor it came along (none at its start)
      let came = -1;
      if (prev[s] >= 0) {
        const [a, at] = edgeAt(v - DIRS[d][1] * W - DIRS[d][0], d, v);
        came = occ[a][at];
      }
      for (let nd = 0; nd < 8; nd += step) {
        const t = turn(d, nd);
        if (bend(t) === Infinity) continue;
        const ni = i + DIRS[nd][0], nj = j + DIRS[nd][1];
        if (ni < win.i0 || ni > win.i1 || nj < win.j0 || nj > win.j1) continue;
        const w = nj * W + ni;
        const [axis, at] = edgeAt(v, nd, w);
        const on = occ[axis][at];
        const L = nd & 1 ? Math.SQRT2 : (Math.abs(xs[ni] - xs[i]) + Math.abs(ys[nj] - ys[j])) / G;
        let c;
        if (on >= 0) {
          // on a corridor: cheaper, unless it would grow into another corridor's band
          // or not fit between the boxes beside it
          const all = occH[axis][at] + h;
          c = L * ON + (apart || clear(axis, w, on) < all || flanks[axis][at] < all + TIGHT ? OVERLAP : 0);
        } else {
          c = L;
          if (f1[axis][w] < h) c += OVERLAP; // along a corridor, but not on it
          else if (inBand(w, h, axis) && !inBand(v, h, axis)) c += crossing(w, h, axis);
        }
        if (t) {
          // a bend not inside a band, but where it joins or leaves a corridor
          c += bend(t);
          if (came < 0 && on < 0 && inBand(v, h, -1)) c += BUSY_BEND;
        }
        if (dist[w] < h + PAD) c += BLOCKED;
        else if (square && dist[w] < h + PAD + ROOM) c += CLOSE * L;
        if (inner[v] !== inner[w]) c += foreign(inner[v], inner[w]);
        open(nd + w * 8, cost + c, s);
      }
    }
    if (!goal) return null;
    const states = [];
    for (let s = goal.s; s >= 0; s = prev[s]) states.push(s);
    states.reverse();
    return { cost: goalCost, states, from: startOf.get(states[0]), to: goal.t };
  }

  // The polyline of a search result, its ends moved onto their exact points.
  function polyline(found, fitFrom = from0(found), fitTo = to0(found)) {
    const { states, from, to } = found;
    let pts = states.map((s) => { const v = (s / 8) | 0; return { x: X(v % W), y: Y((v / W) | 0) }; });
    // An end off the grid (`fit`: a diamond corner, a free point such as a `via`): the first run
    // is moved sideways onto it, its bend sliding along the next run, so the route keeps its
    // direction there. Where another route shares that run, it stays on the grid line and the
    // first step to the end gets a 45-degree jog instead.
    const u0 = DIRS[from.d] ?? [0, 0], u1 = DIRS[to.d] ?? [0, 0], z = pts[pts.length - 1];
    pts.unshift(fitFrom ? { x: pts[0].x - u0[0] * G, y: pts[0].y - u0[1] * G } : from.P);
    pts.push(fitTo ? { x: z.x - u1[0] * G, y: z.y - u1[1] * G } : to.P);
    pts = compress(pts);
    if (fitFrom) pts = fitStart(pts, from.P);
    if (fitTo) pts = fitStart(pts.reverse(), to.P).reverse();
    // a box end whose run was moved by the other end's fit slides along its side to follow it
    if (fitTo) pts = slideStart(pts, from);
    if (fitFrom) pts = slideStart(pts.reverse(), to).reverse();
    return square ? pts : compress(octilinear(pts));
  }
  const from0 = (found) => !!found.from.fit;
  const to0 = (found) => !!found.to.fit;
  // Does another route share the first run of `found` (from its start, or its end)? Then it is
  // not moved onto the diamond corner it starts at, which would move it off what it shares.
  const sharesRun = (found, h, atEnd) => {
    const st = atEnd ? found.states.slice().reverse() : found.states;
    for (let k = 1; k < st.length; k++) {
      const v = (st[k - 1] / 8) | 0, w = (st[k] / 8) | 0;
      const d = atEnd ? (st[k - 1] % 8 + 4) % 8 : st[k] % 8;
      if (k > 1 && d !== (atEnd ? (st[k - 2] % 8 + 4) % 8 : st[k - 1] % 8)) break;
      const [a, at] = edgeAt(v, d, w);
      if (occH[a][at] > h + 1e-6) return true;
    }
    return false;
  };

  // Routing order: chains of connections (an edge through `via` points) stay together and in
  // order; the shortest first (they have the fewest ways round), by their length per line, so that
  // a wide bundle goes before thin ones that would have to cross all of it. Those that have to go
  // round something go after the others: they can choose the side where less is in their way.
  const chains = [];
  req.conns.forEach((c, k) => {
    const last = chains[chains.length - 1];
    const prevTo = k > 0 && req.conns[k - 1].to.point;
    if (last && c.from.point && prevTo && prevTo.x === c.from.point.x && prevTo.y === c.from.point.y) last.push(k);
    else chains.push([k]);
  });
  const centre = (e) => e.point ?? shapes.get(e.shape);
  const span = (chain) => {
    const a = centre(req.conns[chain[0]].from), b = centre(req.conns[chain[chain.length - 1]].to);
    return Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
  };
  const key = (chain) => span(chain) / Math.max(1, (req.conns[chain[0]].width ?? 0) / LINE);
  const late = (chain) => (req.conns[chain[0]].apart ? 2 : req.conns[chain[0]].round ? 1 : 0);
  chains.sort((p, q) => late(p) - late(q) || key(p) - key(q) || (req.conns[q[0]].width ?? 0) - (req.conns[p[0]].width ?? 0));

  let order = 0;
  const find = (r, arrived, only) => {
    let found = null;
    for (const grow of [1, 3, Infinity]) {
      const { box } = r;
      const m = grow === Infinity ? Infinity : grow * Math.max(10, Math.ceil(0.5 * Math.max(box[1] - box[0], box[3] - box[2])));
      const win = { i0: Math.max(0, box[0] - m), i1: Math.min(W - 1, box[1] + m), j0: Math.max(0, box[2] - m), j1: Math.min(H - 1, box[3] + m) };
      const f = search(r, win, arrived, only);
      if (f && (!found || f.cost < found.cost)) found = f;
      // a dear route rarely gets cheaper in the whole grid, and searching all of it takes long
      if (found && (found.cost < PENALTY || grow === 3)) break;
      if (win.i0 === 0 && win.j0 === 0 && win.i1 === W - 1 && win.j1 === H - 1) break;
    }
    return found;
  };
  // The same, but a line that turns by 45 degrees here and by 90 there looks restless: a route that
  // does is given up for the best one that keeps to either, if that costs hardly more.
  const findEven = (r, arrived) => {
    const found = find(r, arrived);
    if (square || !found) return found;
    const way = found.states.map((s) => s % 8);
    if (found.to.d >= 0) way.push((found.to.d + 4) % 8);
    if (new Set(way.slice(1).map((d, k) => turn(way[k], d)).filter(Boolean)).size < 2) return found;
    let best = { cost: found.cost + MIXED };
    for (const only of [1, 2]) {
      const f = find(r, arrived, only);
      if (f && f.cost <= best.cost) best = f;
    }
    return best.states ? best : found;
  };
  // A route found: its grid edges become corridors (or wider ones, where it runs on one), whose
  // bands are stamped again, in runs along one axis.
  const lay = (found, h) => {
    const id = order++;
    const pt = (v) => ({ x: X(v % W), y: Y((v / W) | 0) });
    const steps = [];
    for (let k = 1; k < found.states.length; k++) {
      const v = (found.states[k - 1] / 8) | 0, w = (found.states[k] / 8) | 0, d = found.states[k] % 8;
      if (v === w) continue;
      const [a, at] = edgeAt(v, d, w);
      if (occ[a][at] < 0) occ[a][at] = id;
      occH[a][at] += h;
      steps.push({ v, w, a, at });
    }
    for (const e of [found.from, found.to]) {
      if (e.d < 0) continue;
      const key = stubKey(e);
      if (!stubs.has(key)) {
        stubs.set(key, { id, h: 0, out: e.out });
        for (const on of e.on ?? []) { if (!taken.has(on.side)) taken.set(on.side, []); taken.get(on.side).push({ key, on }); }
        if (e.side !== undefined) { if (!sides.has(e.side)) sides.set(e.side, { h: 0, at: [] }); sides.get(e.side).at.push(e.v); }
      }
      if (e.side !== undefined) sides.get(e.side).h += h;
      stubs.get(key).h += h;
      if (e.out === null) stubs.get(key).out = null;
      // the way from the box to where a wide route starts is a corridor too, for thinner ones,
      // which may start (and turn off) closer to the box; up to its side, as a container is no
      // obstacle, and what is in it and beyond is no part of this route
      const back = DIRS[e.d][1] * W + DIRS[e.d][0];
      const outside = (v) => (e.d === 0 ? X(v % W) > e.edge : e.d === 4 ? X(v % W) < e.edge : e.d === 2 ? Y((v / W) | 0) > e.edge : Y((v / W) | 0) < e.edge);
      for (let w = e.v, v = w - back; e.side !== undefined && outside(v) && dist[v] > 0; w = v, v -= back) {
        const [a, at] = edgeAt(v, e.d, w);
        if (occ[a][at] < 0) occ[a][at] = stubs.get(key).id;
        occH[a][at] += h;
      }
      const from = !e.container ? e.P : e.d === 0 || e.d === 4 ? { x: e.edge, y: e.P.y } : { x: e.P.x, y: e.edge };
      stampSegment(from, pt(e.v), stubs.get(key).h, stubs.get(key).id);
    }
    const same = (p, q) => p.a === q.a && p.v === q.w && occ[p.a][p.at] === occ[q.a][q.at] && occH[p.a][p.at] === occH[q.a][q.at];
    for (let k = 0; k < steps.length;) {
      let m = k;
      while (m + 1 < steps.length && same(steps[m + 1], steps[m])) m++;
      stampSegment(pt(steps[k].v), pt(steps[m].w), occH[steps[k].a][steps[k].at], occ[steps[k].a][steps[k].at]);
      k = m + 1;
    }
  };
  // What to search for connection k: from and to where, but for the sides it has given up (`gone`).
  const gone = new Map(); // "k from" or "k to" -> sides
  const job = (k) => {
    const c = req.conns[k], h = (c.width ?? 0) / 2;
    const ends = (end, key) => {
      const all = access(end, h, key === 'from' ? c.to : c.from), without = gone.get(`${k} ${key}`);
      for (const a of all) a.out = c.both ? null : key === 'from';
      const left = without ? all.filter((a) => !without.has(a.side)) : all;
      return left.length ? left : all;
    };
    const A = ends(c.from, 'from'), B = ends(c.to, 'to');
    const ca = endContainers(c.from), cb = endContainers(c.to);
    const crossable = new Set([...ca.filter((x) => !cb.includes(x)), ...cb.filter((x) => !ca.includes(x))]);
    const vs = [...A, ...B].map((a) => a.v);
    const is = vs.map((v) => v % W), js = vs.map((v) => (v / W) | 0);
    return { h, A, B, crossable, apart: c.apart, box: [Math.min(...is), Math.max(...is), Math.min(...js), Math.max(...js)] };
  };
  // Lays every route, in order. With `old`, the routes of the round before, only those are searched
  // for again that `again` names or that run near one that has changed.
  const layAll = (old, again) => {
    const B = 4, BW = Math.ceil(W / B) + 2, changed = old && new Uint8Array(BW * (Math.ceil(H / B) + 2));
    const block = (s) => { const v = (s / 8) | 0; return ((((v / W) | 0) / B | 0) + 1) * BW + (((v % W) / B) | 0) + 1; };
    const touch = (r) => {
      for (const s of r?.found?.states ?? []) for (const j of [-BW, 0, BW]) for (const i of [-1, 0, 1]) changed[block(s) + j + i] = 1;
    };
    const keep = (k) => old && !again.has(k) && old[k].found?.states.every((s) => !changed[block(s)]);
    for (const list of [f1, f2]) for (const a of list) a.fill(Infinity);
    for (const list of [o1, occ]) for (const a of list) a.fill(-1);
    for (const a of occH) a.fill(0);
    stubs.clear(); sides.clear(); taken.clear();
    order = 0;
    const out = new Array(req.conns.length);
    for (const chain of chains) {
      let arrived; // direction the previous piece of the chain arrived in
      if (chain.every(keep)) {
        for (const k of chain) { lay(old[k].found, old[k].h); out[k] = old[k]; }
        continue;
      }
      for (const k of chain) {
        const c = req.conns[k];
        if (c.from.point && c.to.point && Math.round(c.from.point.x) === Math.round(c.to.point.x) && Math.round(c.from.point.y) === Math.round(c.to.point.y)) {
          out[k] = { path: [{ ...c.from.point }, { ...c.to.point }] };
          continue;
        }
        const r = job(k);
        const found = findEven(r, arrived);
        if (!found) {
          out[k] = { path: [r.A[0].P, r.B[0].P] };
          arrived = undefined;
          continue;
        }
        lay(found, r.h);
        out[k] = { found, h: r.h };
        const was = old?.[k].found?.states;
        if (old && !(was?.length === found.states.length && was.every((s, i) => s === found.states[i]))) { touch(old[k]); touch(out[k]); }
        arrived = found.to.d < 0 ? found.states[found.states.length - 1] % 8 : undefined;
      }
    }
    return out;
  };

  // More lines may want to leave a box by one side than fit on it. Then those that lose least by
  // it give the side up, and all is routed again; if that fills other sides, again. In the last
  // round no side takes more than it has room for.
  let out = layAll();
  for (let round = 1; round <= ROUNDS; round++) {
    const users = new Map(); // side -> { room, ends: [{ k, key, h }] }
    out.forEach((r, k) => {
      if (!r.found) return;
      for (const [key, e] of [['from', r.found.from], ['to', r.found.to]]) {
        if (e.side === undefined) continue;
        if (!users.has(e.side)) users.set(e.side, { room: e.room, ends: [] });
        users.get(e.side).ends.push({ k, key, h: r.h, port: e.port });
      }
    });
    const again = new Set(); // what leaves by a side that is too full
    for (const [side, { room, ends }] of users) {
      let over = ends.reduce((s, e) => s + 2 * e.h, 0) - room;
      if (over <= 0 || ends.length < 2 || ends.every((e) => e.port)) continue;
      for (const e of ends) {
        again.add(e.k);
        e.loss = Infinity; // (a port stays where it is)
        if (e.port) continue;
        // (both searched for now, as its own corridor makes either cheaper)
        const id = `${e.k} ${e.key}`, before = gone.get(id), here = find(job(e.k));
        gone.set(id, new Set([...before ?? [], side]));
        const other = find(job(e.k));
        if (before) gone.set(id, before); else gone.delete(id);
        e.loss = (other?.cost ?? Infinity) - (here?.cost ?? 0);
      }
      // the one whose loss is least, for as much of what is over as it is wide
      const worth = (e) => Math.max(0, e.loss) / Math.min(over, 2 * e.h);
      while (over > 0 && ends.length > 1) {
        const e = ends.reduce((m, x) => (worth(x) < worth(m) ? x : m));
        if (e.loss > FULL) break;
        ends.splice(ends.indexOf(e), 1);
        const id = `${e.k} ${e.key}`;
        gone.set(id, new Set([...gone.get(id) ?? [], side]));
        over -= 2 * e.h;
      }
    }
    if (!again.size) break;
    strict = round === ROUNDS;
    out = layAll(out, again);
  }
  const routes = out.map((r) => (r.path ? r : { path: polyline(r.found, r.found.from.fit && !sharesRun(r.found, r.h, false), r.found.to.fit && !sharesRun(r.found, r.h, true)) }));
  // At 45 degrees a free point is off the grid, and routes that stay on it get there by a jog. Where
  // a chain comes to its point and goes on from it by the same jog, out and back, it turns where the
  // jog starts instead: a line cannot double back on itself.
  for (let k = 1; k < routes.length && !square; k++) {
    const P = req.conns[k].from.point, Q = req.conns[k - 1].to.point;
    if (!P || !Q || P.x !== Q.x || P.y !== Q.y) continue;
    const pts = [...routes[k - 1].path, ...routes[k].path.slice(1)];
    let i = routes[k - 1].path.length - 1;
    while (i > 0 && i < pts.length - 1 && doublesBack(pts[i - 1], pts[i], pts[i + 1])) {
      const [a, b] = [Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y), Math.hypot(pts[i].x - pts[i + 1].x, pts[i].y - pts[i + 1].y)];
      const near = a <= b ? pts[i - 1] : pts[i + 1];
      if (Math.hypot(near.x - P.x, near.y - P.y) > 1.5 * G) break;
      if (Math.abs(a - b) < 0.01) { pts.splice(i, 2); i--; } else { pts.splice(i, 1); if (a <= b) i--; }
    }
    routes[k - 1] = { path: pts.slice(0, i + 1) };
    routes[k] = { path: pts.slice(i) };
  }
  return routes;
}

// Does a path from a over b to c go back the way it came?
function doublesBack(a, b, c) {
  const [ax, ay, bx, by] = [b.x - a.x, b.y - a.y, c.x - b.x, c.y - b.y];
  return Math.abs(ax * by - ay * bx) < 1e-3 * Math.hypot(ax, ay) * Math.hypot(bx, by) && ax * bx + ay * by < 0;
}

// Drop repeated points and the middle of three points in line (running on in the same direction).
function compress(pts) {
  const out = [];
  for (const p of pts) {
    const q = out[out.length - 1];
    if (q && Math.abs(q.x - p.x) < 0.01 && Math.abs(q.y - p.y) < 0.01) continue;
    const r = out[out.length - 2];
    if (q && r) {
      const [ax, ay, bx, by] = [q.x - r.x, q.y - r.y, p.x - q.x, p.y - q.y];
      if (Math.abs(ax * by - ay * bx) < 1e-6 * Math.hypot(ax, ay) * Math.hypot(bx, by) && ax * bx + ay * by > 0) {
        out[out.length - 1] = p;
        continue;
      }
    }
    out.push({ x: p.x, y: p.y });
  }
  return out;
}

// Move the first run of `pts` sideways onto P (keeping its direction), its far end sliding
// along the run after it; P becomes the first point.
function fitStart(pts, P) {
  if (pts.length < 3) return [P, ...pts.slice(1)];
  const [a, b, c] = pts;
  const u = { x: b.x - a.x, y: b.y - a.y }, w = { x: c.x - b.x, y: c.y - b.y };
  const den = u.x * w.y - u.y * w.x;
  if (Math.abs(den) > 1e-9) {
    // P + s u = b + t w
    const s = ((b.x - P.x) * w.y - (b.y - P.y) * w.x) / den;
    const t = ((b.x - P.x) * u.y - (b.y - P.y) * u.x) / den;
    const q = { x: P.x + s * u.x, y: P.y + s * u.y };
    if (s > 1e-6 && t < 1 - 1e-6) return [P, q, ...pts.slice(2)];
  }
  return [P, ...pts.slice(1)];
}

// A box end (`slide`: the stretch of its side it may leave from) whose first run is no longer in
// line with it moves along its side to meet the run, if it can.
function slideStart(pts, end) {
  if (!end.slide || pts.length < 2) return pts;
  const [a, b] = pts;
  const horizontal = end.d === 0 || end.d === 4;
  const along = horizontal ? b.y : b.x;
  if ((horizontal ? a.y : a.x) === along || along < end.slide.lo - 0.5 || along > end.slide.hi + 0.5) return pts;
  if (horizontal ? Math.abs(b.x - a.x) < 1 : Math.abs(b.y - a.y) < 1) return pts;
  return [horizontal ? { x: a.x, y: along } : { x: along, y: a.y }, ...pts.slice(1)];
}

// Any piece that is not octilinear (where an end could not be fitted) gets a 45-degree jog.
const UNITS = [0, 1, 2, 3, 4, 5, 6, 7].map(unitOf);
function octilinear(pts) {
  const out = [pts[0]];
  for (let k = 1; k < pts.length; k++) {
    const a = out[out.length - 1], b = pts[k];
    const dx = b.x - a.x, dy = b.y - a.y;
    const ok = Math.abs(dx) < 0.05 || Math.abs(dy) < 0.05 || Math.abs(Math.abs(dx) - Math.abs(dy)) < 0.05;
    if (!ok) {
      const u = UNITS.reduce((best, c) => (c.x * dx + c.y * dy > best.x * dx + best.y * dy ? c : best));
      const n = { x: -u.y, y: u.x };
      const along = u.x * dx + u.y * dy, lat = n.x * dx + n.y * dy;
      if (along > Math.abs(lat)) {
        const m = (along - Math.abs(lat)) / 2;
        const p1 = { x: a.x + u.x * m, y: a.y + u.y * m };
        out.push(p1, { x: p1.x + u.x * Math.abs(lat) + n.x * lat, y: p1.y + u.y * Math.abs(lat) + n.y * lat });
      }
    }
    out.push(b);
  }
  return out;
}
