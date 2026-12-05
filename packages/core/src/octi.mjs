// The octilinear router: every route runs horizontally, vertically or at 45 degrees, like the
// lines of a transit map. It answers the request route.mjs makes of msagl.mjs (see there), with
// each connection's `width` (of its bundle, px) added and containers marked `container: true` at
// their drawn size. Its paths start and end exactly where their connection does (a port, a
// diamond corner, a free point; for a box end, inside the box, level with where it leaves it),
// so route.mjs only clips them to the shapes; `pins` is not needed and not given.
//
// Routes are found one at a time on a square grid whose vertices link to their eight neighbours,
// shortest first, by A* over (vertex, direction of travel), so that a bend is paid for by its
// angle: 45 degrees a little, 90 more, 135 a lot, and turning back not at all.
//   Shapes   a distance field says how far each vertex is from the nearest box, note or diamond;
//            a route keeps half its width and PAD clear of them.
//   Containers  crossing the border of a container costs FOREIGN, unless the route has to cross
//            it (exactly one of its ends is inside).
//   Bundles  each routed bundle stamps a band around itself, per axis (horizontal, vertical and
//            the two diagonals). A later bundle may not run along the same axis inside a band
//            (it would lie on top of it), may cross one at a small cost, and may not bend in one.
//            Bundles that end at the same box may share their runs into it: afterwards spread()
//            packs the bundles at each side of a box side by side.
// The rules are costs, not walls, so a route is always found; a route that breaks one is searched
// for again in a larger window before it is taken. Each search looks only near its ends at first.
// `directions: 4` routes at right angles only. `pull` (0 to 0.5) keeps siblings (bundles that
// share an end box) together: a step on its own costs 1 + pull times a step right beside one, and
// squeeze() then packs them tight, so they run as one trunk and branch off late.
//
// A box end leaves its box straight out of one of its sides, away from the corners, or, for a
// shape marked `corners: true`, also at 45 degrees out of a corner; a port or a
// diamond corner straight out of its side. The grid is aligned to none of them: the route is
// found from the nearest grid line, and its first run is then moved onto the exact point
// (at most half a grid step), its bend sliding along the next run, so it stays octilinear.
import { CORNERS, diamondCorners } from './corners.mjs';

const GRID = 16;                 // px between grid lines (more for very large maps)
const MAX_VERTICES = 250_000;
const PAD = 8;                   // clearance between a bundle's edge and a shape
const GAP = 8;                   // clearance between two bundles side by side
const DIRS = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]]; // E SE S SW W NW N NE, y down
const SIDE_DIR = { right: 0, bottom: 2, left: 4, top: 6 };
const CORNER_DIR = [6, 0, 2, 4]; // CORNERS: top, right, bottom, left
// Costs, in grid steps.
const BEND = [0, 3, 7, 30, Infinity]; // by 0, 45, 90, 135 and 180 degrees
const CROSS = 6;
const FOREIGN = 120;
const BLOCKED = 4000;
const OVERLAP = 1500;
const SHARE = 1;                 // per step in the end run of a bundle that ends at the same box
const BUSY_BEND = 1500;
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
// Distance from segment a-b to a convex polygon, 0 where they meet.
function segPolyDist(a, b, poly) {
  let best = Math.min(polyDist(a.x, a.y, poly), polyDist(b.x, b.y, poly));
  for (let k = 0; k < poly.length && best > 0; k++) {
    const p = poly[k], q = poly[(k + 1) % poly.length];
    const side = (o, u, v) => (u.x - o.x) * (v.y - o.y) - (u.y - o.y) * (v.x - o.x);
    if (side(a, b, p) * side(a, b, q) < 0 && side(p, q, a) * side(p, q, b) < 0) return 0;
    best = Math.min(best, segDist(p.x, p.y, a, b));
  }
  return best;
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

export function octi(req, { directions = 8, pull = 0 } = {}) {
  const trunks = pull > 0;
  const LONE = 1 + pull; // a step away from a sibling's side costs this much more
  const shapes = new Map(req.shapes.map((s) => [s.id, s]));
  const hmax = Math.max(1, ...req.conns.map((c) => c.width ?? 0)) / 2;

  // The grid, anchored at 0 so that it does not shift when the map grows.
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  const grow = (x, y) => { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); };
  for (const s of req.shapes) for (const p of s.outline) grow(p.x, p.y);
  for (const c of req.conns) for (const e of [c.from, c.to]) if (e.point) grow(e.point.x, e.point.y);
  let G = GRID;
  const margin = () => 6 * G + hmax + PAD;
  while (((x1 - x0 + 2 * margin()) / G) * ((y1 - y0 + 2 * margin()) / G) > MAX_VERTICES) G = Math.ceil(G * 1.25);
  const i0 = Math.floor((x0 - margin()) / G), j0 = Math.floor((y0 - margin()) / G);
  const W = Math.ceil((x1 + margin()) / G) - i0 + 1, H = Math.ceil((y1 + margin()) / G) - j0 + 1;
  const N = W * H;
  const X = (i) => (i0 + i) * G, Y = (j) => (j0 + j) * G;
  const clampI = (i) => Math.max(0, Math.min(W - 1, i)), clampJ = (j) => Math.max(0, Math.min(H - 1, j));
  const nearI = (x) => clampI(Math.round(x / G) - i0), nearJ = (y) => clampJ(Math.round(y / G) - j0);

  // Distance from each vertex to the nearest shape (as far as it matters).
  const dist = new Float32Array(N).fill(Infinity);
  const reach = hmax + PAD + G;
  for (const s of req.shapes) {
    if (s.container) continue;
    const xs = s.outline.map((p) => p.x), ys = s.outline.map((p) => p.y);
    const [ia, ib] = [clampI(Math.ceil((Math.min(...xs) - reach) / G) - i0), clampI(Math.floor((Math.max(...xs) + reach) / G) - i0)];
    const [ja, jb] = [clampJ(Math.ceil((Math.min(...ys) - reach) / G) - j0), clampJ(Math.floor((Math.max(...ys) + reach) / G) - j0)];
    for (let j = ja; j <= jb; j++) {
      for (let i = ia; i <= ib; i++) {
        const v = j * W + i;
        const d = polyDist(X(i), Y(j), s.outline);
        if (d < dist[v]) dist[v] = d;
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
    for (let j = clampJ(Math.ceil((c.y - c.h / 2) / G) - j0); j <= clampJ(Math.floor((c.y + c.h / 2) / G) - j0); j++) {
      for (let i = clampI(Math.ceil((c.x - c.w / 2) / G) - i0); i <= clampI(Math.floor((c.x + c.w / 2) / G) - i0); i++) inner[j * W + i] = k;
    }
  }
  const ancOf = (k) => (k < 0 ? [] : anc[k]);
  const endContainers = (end) => {
    if (end.point) return ancOf(inner[nearJ(end.point.y) * W + nearI(end.point.x)]);
    if (cindex.has(end.shape)) return ancOf(parent[cindex.get(end.shape)]);
    return memberOf.has(end.shape) ? anc[memberOf.get(end.shape)] : [];
  };

  // Bands of the bundles routed so far: per axis, how much half-width a bundle running along that
  // axis may have at each vertex. The first and last run of a route that ends at a box go in bands
  // of their own, owned by that box (-2: by more than one): a bundle that ends at the same box may
  // run in them at a small cost, as spread() packs such runs side by side afterwards.
  const free = [0, 1, 2, 3].map(() => new Float32Array(N).fill(Infinity));
  const endFree = [0, 1, 2, 3].map(() => new Float32Array(N).fill(Infinity));
  const endOwner = [0, 1, 2, 3].map(() => new Int32Array(N).fill(-1));
  const shapeNo = new Map(req.shapes.map((s, k) => [s.id, k]));
  // With a pull: the strip just beside each routed bundle, per axis, where a sibling (a bundle
  // that shares an end box with it) runs at the plain step cost; elsewhere a step costs LONE
  // times as much, so siblings run together as long as they can and branch off late.
  // Per axis and vertex, the nearest such bundle: its end boxes, and how far v is outside its band.
  const RIM = G * 1.01;
  const rimA = trunks ? [0, 1, 2, 3].map(() => new Int32Array(N).fill(-1)) : null;
  const rimB = trunks ? [0, 1, 2, 3].map(() => new Int32Array(N).fill(-1)) : null;
  const rimF = trunks ? [0, 1, 2, 3].map(() => new Float32Array(N).fill(Infinity)) : null;
  const stampSegment = (a, b, h, owner, sib) => {
    if (a.x === b.x && a.y === b.y) return;
    const R = h + GAP + hmax + G + (sib ? RIM : 0);
    const ang = Math.atan2(b.y - a.y, b.x - a.x);
    const axis = ((Math.round(ang / (Math.PI / 4)) % 8) + 8) % 4;
    const band = owner >= 0 ? endFree[axis] : free[axis], own = endOwner[axis];
    for (let j = clampJ(Math.ceil((Math.min(a.y, b.y) - R) / G) - j0); j <= clampJ(Math.floor((Math.max(a.y, b.y) + R) / G) - j0); j++) {
      for (let i = clampI(Math.ceil((Math.min(a.x, b.x) - R) / G) - i0); i <= clampI(Math.floor((Math.max(a.x, b.x) + R) / G) - i0); i++) {
        const v = j * W + i;
        const f = segDist(X(i), Y(j), a, b) - h - GAP;
        if (sib && f >= 0 && f < hmax + RIM && f < rimF[axis][v]) {
          rimF[axis][v] = f; rimA[axis][v] = sib[0]; rimB[axis][v] = sib[1];
        }
        if (f >= h + hmax) continue;
        if (f < band[v]) band[v] = f;
        if (owner >= 0) own[v] = own[v] === -1 || own[v] === owner ? owner : -2;
      }
    }
  };
  const stamp = (pts, h, first = -1, last = -1, sib = null) => {
    const n = pts.length - 1;
    if (n === 1 && first >= 0 && last >= 0) {
      // one run from box to box: each half is its box's
      const m = { x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 };
      stampSegment(pts[0], m, h, first, sib);
      stampSegment(m, pts[1], h, last, sib);
      return;
    }
    for (let k = 1; k <= n; k++) stampSegment(pts[k - 1], pts[k], h, k === 1 ? first : k === n ? last : -1, sib);
  };
  // Is w, along `axis`, right beside a sibling of a bundle of half-width h ending at boxes sa, sb?
  const besideSibling = (axis, w, h, sa, sb) => {
    const f = rimF[axis][w];
    if (!(f >= h && f < h + RIM)) return false;
    const a = rimA[axis][w], b = rimB[axis][w];
    return (a >= 0 && (a === sa || a === sb)) || (b >= 0 && (b === sa || b === sb));
  };
  // What running along `axis` into v costs a bundle of half-width h that ends at boxes ownA, ownB.
  const along = (axis, v, h, ownA, ownB) => {
    if (free[axis][v] < h) return OVERLAP;
    if (endFree[axis][v] < h) {
      const o = endOwner[axis][v];
      return o >= 0 && (o === ownA || o === ownB) ? SHARE : OVERLAP;
    }
    return 0;
  };
  // Is v inside a band of any axis but `skip` (for a bend: of any axis)?
  const inBand = (v, h, skip, ownA, ownB) => {
    for (let a = 0; a < 4; a++) {
      if (a === skip) continue;
      if (free[a][v] < h) return true;
      if (endFree[a][v] < h) {
        const o = endOwner[a][v];
        if (!(o >= 0 && (o === ownA || o === ownB))) return true;
      }
    }
    return false;
  };

  // Diamond corners, chosen before routing (as for MSAGL).
  const cornerOf = new Map();
  const ends = req.conns.flatMap((c) => [c.from, c.to]);
  for (const [id, list] of Map.groupBy(ends.filter((e) => e.shape !== undefined), (e) => e.shape)) {
    const s = shapes.get(id);
    if (s.diamond) for (const [end, k] of diamondCorners(s, list.filter((e) => e.port === undefined && e.toward))) cornerOf.set(end, k);
  }

  // Where a route may leave an end: grid vertices `v` it leaves in direction `d` (-1: any), and
  // the exact point P its first run is to pass through (`fit`: P is off the grid line).
  const beyond = (d, at, h) => { // first grid line past `at` in direction d, keeping clear by h + PAD
    const c = DIRS[d];
    if (c[0] > 0) return clampI(Math.ceil((at + h + PAD) / G) - i0);
    if (c[0] < 0) return clampI(Math.floor((at - h - PAD) / G) - i0);
    if (c[1] > 0) return clampJ(Math.ceil((at + h + PAD) / G) - j0);
    return clampJ(Math.floor((at - h - PAD) / G) - j0);
  };
  const access = (end, h) => {
    if (end.point) {
      return [{ v: nearJ(end.point.y) * W + nearI(end.point.x), d: -1, P: end.point, fit: true }];
    }
    const s = shapes.get(end.shape);
    const [left, right, top, bottom] = [s.x - s.w / 2, s.x + s.w / 2, s.y - s.h / 2, s.y + s.h / 2];
    // the side of the box an end leaves from, for spread(): its stretch, and where it is across
    const sideOf = (d) => ({
      shape: s.id, d,
      stretch: d === 2 || d === 6 ? [left, right] : [top, bottom],
      edge: [right, bottom, left, top][d / 2],
    });
    const fixed = (P, d, box) => {
      const vertical = d === 2 || d === 6;
      const v = vertical ? beyond(d, P.y, h) * W + nearI(P.x) : nearJ(P.y) * W + beyond(d, P.x, h);
      return [{ v, d, P, fit: true, box }];
    };
    const port = end.port !== undefined && s.ports?.find((p) => p.id === end.port);
    if (port) {
      const P = port.side === 'left' || port.side === 'right'
        ? { x: s.x + (port.side === 'left' ? -1 : 1) * s.w / 2, y: port.at }
        : { x: port.at, y: s.y + (port.side === 'top' ? -1 : 1) * s.h / 2 };
      return fixed(P, SIDE_DIR[port.side], s.diamond ? undefined : sideOf(SIDE_DIR[port.side]));
    }
    if (cornerOf.has(end)) {
      const k = cornerOf.get(end);
      return fixed({ x: s.x + CORNERS[k][0] * s.w, y: s.y + CORNERS[k][1] * s.h }, CORNER_DIR[k]);
    }
    // a box: straight out of any side, away from its corners; a plain box also diagonally out of
    // any corner (the lanes run on under the box, which is drawn on top of them)
    const out = [];
    if (s.corners) {
      for (const [sx, sy, d] of [[1, -1, 7], [1, 1, 1], [-1, 1, 3], [-1, -1, 5]]) {
        const P = { x: s.x + sx * s.w / 2, y: s.y + sy * s.h / 2 };
        const t = (h + PAD) * Math.SQRT2 + G / 2; // along each axis: clear of both sides
        out.push({ v: nearJ(P.y + sy * t) * W + nearI(P.x + sx * t), d, P, fit: true });
      }
    }
    const keep = h + 6;
    const along = (lo, hi, centre, near, toCoord) => {
      let a = Math.ceil((lo + keep) / G), b = Math.floor((hi - keep) / G);
      if (a > b) a = b = Math.round(centre / G);
      const out = [];
      for (let k = a; k <= b; k++) out.push(near(k));
      return out.map(toCoord);
    };
    for (const d of [0, 2, 4, 6]) {
      const vertical = d === 2 || d === 6;
      const line = beyond(d, d === 0 ? right : d === 4 ? left : d === 2 ? bottom : top, h);
      if (vertical) {
        const slide = { lo: left + keep, hi: right - keep }, box = sideOf(d);
        for (const i of along(left, right, s.x, (k) => clampI(k - i0), (i) => i)) out.push({ v: line * W + i, d, P: { x: X(i), y: s.y }, fit: false, slide, box });
      } else {
        const slide = { lo: top + keep, hi: bottom - keep }, box = sideOf(d);
        for (const j of along(top, bottom, s.y, (k) => clampJ(k - j0), (j) => j)) out.push({ v: j * W + line, d, P: { x: s.x, y: Y(j) }, fit: false, slide, box });
      }
    }
    return out;
  };

  // Search state, reused by every search (generation stamps instead of clearing).
  const S = N * 8;
  const g = new Float32Array(S), gen = new Uint32Array(S), done = new Uint32Array(S), prev = new Int32Array(S);
  let generation = 0;
  const step = directions === 4 ? 2 : 1;

  function search(sources, targets, h, crossable, win, startTurn, ownA = -1, ownB = -1, sib = null) {
    generation++;
    const heap = new Heap();
    const tv = new Map();
    let [ti0, ti1, tj0, tj1] = [Infinity, -Infinity, Infinity, -Infinity];
    for (const t of targets) {
      if (!tv.has(t.v)) tv.set(t.v, []);
      tv.get(t.v).push(t);
      const [i, j] = [t.v % W, (t.v / W) | 0];
      ti0 = Math.min(ti0, i); ti1 = Math.max(ti1, i); tj0 = Math.min(tj0, j); tj1 = Math.max(tj1, j);
    }
    // (with a pull most steps cost LONE: estimating so finds a route as quickly, a little less
    // surely the cheapest one)
    const hw = sib ? LONE : 1;
    const heur = (v) => {
      const i = v % W, j = (v / W) | 0;
      const di = Math.max(ti0 - i, 0, i - ti1), dj = Math.max(tj0 - j, 0, j - tj1);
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
        if (a.d >= 0 && d !== a.d) continue;
        let c = startTurn === undefined || startTurn < 0 ? 0 : BEND[turn(startTurn, d)];
        if (c === Infinity) continue;
        // the stub from a box to its first vertex must not lie on another bundle's
        if (a.d >= 0) c += along(d & 3, a.v, h, ownA, ownB);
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
          const extra = t.d < 0 ? 0 : BEND[turn(d, (t.d + 4) % 8)] + along(t.d & 3, v, h, ownA, ownB);
          if (cost + extra < goalCost) { goalCost = cost + extra; goal = { s, t }; heap.push(goalCost, GOAL); }
        }
      }
      const i = v % W, j = (v / W) | 0;
      const busyHere = inBand(v, h, -1, ownA, ownB);
      for (let nd = 0; nd < 8; nd += step) {
        const t = turn(d, nd);
        if (BEND[t] === Infinity) continue;
        const ni = i + DIRS[nd][0], nj = j + DIRS[nd][1];
        if (ni < win.i0 || ni > win.i1 || nj < win.j0 || nj > win.j1) continue;
        const w = nj * W + ni;
        const axis = nd & 3;
        const run = along(axis, w, h, ownA, ownB);
        let c = (nd & 1 ? Math.SQRT2 : 1) * (sib && !(run === 0 && besideSibling(axis, w, h, sib[0], sib[1])) ? LONE : 1) + BEND[t] * (sib ? LONE : 1);
        if (t && busyHere) c += BUSY_BEND;
        if (dist[w] < h + PAD) c += BLOCKED;
        if (run) c += run;
        else if (inBand(w, h, axis, -1, -1) && !inBand(v, h, axis, -1, -1)) c += CROSS;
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
  function polyline(found) {
    const { states, from, to } = found;
    let pts = states.map((s) => { const v = (s / 8) | 0; return { x: X(v % W), y: Y((v / W) | 0) }; });
    if (from.d >= 0) {
      const u = DIRS[from.d];
      pts.unshift(from.fit ? { x: pts[0].x - u[0] * G, y: pts[0].y - u[1] * G } : from.P);
    }
    if (to.d >= 0) {
      const u = DIRS[to.d], z = pts[pts.length - 1];
      pts.push(to.fit ? { x: z.x - u[0] * G, y: z.y - u[1] * G } : to.P);
    }
    pts = compress(pts);
    if (from.fit) pts = fitStart(pts, from.P);
    if (to.fit) pts = fitStart(pts.reverse(), to.P).reverse();
    // a box end whose run was moved by the other end's fit slides along its side to follow it
    if (to.fit) pts = slideStart(pts, from);
    if (from.fit) pts = slideStart(pts.reverse(), to).reverse();
    return compress(octilinear(pts));
  }

  // Routing order: chains of connections (an edge through `via` points) stay together and in
  // order; the shortest first (they have the fewest ways round), then the widest.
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
  chains.sort((p, q) => span(p) - span(q) || (req.conns[q[0]].width ?? 0) - (req.conns[p[0]].width ?? 0));

  const out = new Array(req.conns.length);
  let order = 0;
  const find = (r, arrived) => {
    let found = null;
    for (const grow of [1, 3, Infinity]) {
      const { box } = r;
      const m = grow === Infinity ? Infinity : grow * Math.max(10, Math.ceil(0.5 * Math.max(box[1] - box[0], box[3] - box[2])));
      const win = { i0: Math.max(0, box[0] - m), i1: Math.min(W - 1, box[1] + m), j0: Math.max(0, box[2] - m), j1: Math.min(H - 1, box[3] + m) };
      const f = search(r.A, r.B, r.h, r.crossable, win, arrived, r.ownA, r.ownB, r.sib);
      if (f && (!found || f.cost < found.cost)) found = f;
      // a dear route rarely gets cheaper in the whole grid, and searching all of it takes long
      if (found && (found.cost < PENALTY || grow === 3)) break;
      if (win.i0 === 0 && win.j0 === 0 && win.i1 === W - 1 && win.j1 === H - 1) break;
    }
    return found;
  };
  for (const chain of chains) {
    let arrived; // direction the previous piece of the chain arrived in
    for (const k of chain) {
      const c = req.conns[k];
      const h = (c.width ?? 0) / 2;
      if (c.from.point && c.to.point && Math.round(c.from.point.x) === Math.round(c.to.point.x) && Math.round(c.from.point.y) === Math.round(c.to.point.y)) {
        out[k] = { path: [{ ...c.from.point }, { ...c.to.point }] };
        arrived = undefined;
        continue;
      }
      const A = access(c.from, h), B = access(c.to, h);
      const ca = endContainers(c.from), cb = endContainers(c.to);
      const crossable = new Set([...ca.filter((x) => !cb.includes(x)), ...cb.filter((x) => !ca.includes(x))]);
      const vs = [...A, ...B].map((a) => a.v);
      const is = vs.map((v) => v % W), js = vs.map((v) => (v / W) | 0);
      const box = [Math.min(...is), Math.max(...is), Math.min(...js), Math.max(...js)];
      const own = (e) => (e.shape !== undefined && !shapes.get(e.shape).diamond ? shapeNo.get(e.shape) : -1);
      const sibOf = (e) => (e.shape !== undefined ? shapeNo.get(e.shape) : -1);
      const sib = trunks ? [sibOf(c.from), sibOf(c.to)] : null;
      const r = { k, h, A, B, crossable, box, ownA: own(c.from), ownB: own(c.to), sib };
      const found = find(r, arrived);
      if (!found) {
        out[k] = { path: [A[0].P, B[0].P] };
        arrived = undefined;
        continue;
      }
      const path = polyline(found);
      stamp(path, h, found.from.box ? r.ownA : -1, found.to.box ? r.ownB : -1, r.sib);
      out[k] = { path, from: found.from, to: found.to, w: c.width ?? 0, sib: r.sib, order: order++ };
      arrived = found.to.d < 0 ? found.states[found.states.length - 1] % 8 : undefined;
    }
  }

  if (trunks) squeeze(out.filter((r) => r?.from));
  spread(out.filter((r) => r?.from));
  return out.map((r) => ({ path: r.path }));

  // With a pull: where two siblings run side by side, the later one is moved in beside the
  // earlier, TIGHT apart, so that together they read as one trunk. Only runs between two bends
  // move (spread() packs the runs at the boxes); the bends slide along the runs before and after.
  // A move is made only if it passes no other bundle and keeps clear of the boxes.
  function squeeze(routes) {
    const kin = (p, q) => p.r.sib.some((a) => a >= 0 && q.r.sib.includes(a));
    const piecesOf = (r) => r.path.slice(1).map((b, k) => {
      const a = r.path[k];
      const L = Math.hypot(b.x - a.x, b.y - a.y);
      const u = { x: (b.x - a.x) / L, y: (b.y - a.y) / L };
      // a normal that is the same for both directions along an axis
      let n = { x: -u.y, y: u.x };
      if (n.x < -1e-9 || (Math.abs(n.x) < 1e-9 && n.y < 0)) n = { x: -n.x, y: -n.y };
      const t = { x: n.y, y: -n.x }; // along, the same way for every piece on this axis
      const ta = a.x * t.x + a.y * t.y, tb = b.x * t.x + b.y * t.y;
      return { r, k, a, b, L, u, n, axis: `${n.x.toFixed(3)},${n.y.toFixed(3)}`, o: a.x * n.x + a.y * n.y, t0: Math.min(ta, tb), t1: Math.max(ta, tb) };
    }).filter((p) => p.L > 0);
    const shared = (p, q) => Math.min(p.t1, q.t1) - Math.max(p.t0, q.t0);
    const clearOfBoxes = (r, pts) => {
      const ends = new Set(r.sib);
      for (const s of req.shapes) {
        if (s.container || ends.has(shapeNo.get(s.id))) continue;
        for (let k = 1; k < pts.length; k++) {
          const a = pts[k - 1], b = pts[k];
          if (Math.max(a.x, b.x) < s.x - s.w / 2 - r.w || Math.min(a.x, b.x) > s.x + s.w / 2 + r.w) continue;
          if (Math.max(a.y, b.y) < s.y - s.h / 2 - r.w || Math.min(a.y, b.y) > s.y + s.h / 2 + r.w) continue;
          if (segPolyDist(a, b, s.outline) < r.w / 2 + 2) return false;
        }
      }
      return true;
    };
    const own = new Map(routes.map((r) => [r, piecesOf(r)]));
    const byAxis = Map.groupBy([...own.values()].flat(), (p) => p.axis);
    const replace = (r) => {
      for (const p of own.get(r)) { const list = byAxis.get(p.axis); list.splice(list.indexOf(p), 1); }
      own.set(r, piecesOf(r));
      for (const p of own.get(r)) { if (!byAxis.has(p.axis)) byAxis.set(p.axis, []); byAxis.get(p.axis).push(p); }
    };
    const later = routes.slice().sort((x, y) => x.order - y.order);
    for (let pass = 0; pass < 4; pass++) {
      let moved = false;
      for (const r of later) for (let again = true, budget = 2 * r.path.length; again && budget-- > 0;) {
        again = false;
      for (const p of own.get(r)) {
        const { k } = p;
        if (k === 0 || k === r.path.length - 2) continue; // a run at a box
        const same = byAxis.get(p.axis).filter((q) => q.r !== r && shared(p, q) > 1);
        // the nearest sibling beside it, routed earlier, with nothing between
        let best = null;
        for (const q of same) {
          if (q.r.order > r.order || !kin(p, q) || shared(p, q) < 2 * G) continue;
          const want = (p.r.w + q.r.w) / 2 + TIGHT, d = Math.abs(p.o - q.o);
          if (d <= want + 0.5 || d > want + GAP + 2 * G) continue;
          const to = q.o + Math.sign(p.o - q.o) * want;
          const lo = Math.min(p.o, to), hi = Math.max(p.o, to);
          if (same.some((c) => c !== q && c.o > lo - (p.r.w + c.r.w) / 2 - TIGHT + 0.5 && c.o < hi + (p.r.w + c.r.w) / 2 + TIGHT - 0.5)) continue;
          if (!best || Math.abs(to - p.o) < Math.abs(best - p.o)) best = to;
        }
        if (best === null) continue;
        const delta = best - p.o;
        const pts = r.path;
        const slide = (at, along) => { // move point `at` along the run `along` (a unit) to the new line
          const dot = along.x * p.n.x + along.y * p.n.y;
          return Math.abs(dot) < 1e-6 ? null : { x: at.x + along.x * delta / dot, y: at.y + along.y * delta / dot };
        };
        const unit = (a, b) => { const L = Math.hypot(b.x - a.x, b.y - a.y); return { x: (b.x - a.x) / L, y: (b.y - a.y) / L }; };
        const qa = slide(pts[k], unit(pts[k - 1], pts[k])), qb = slide(pts[k + 1], unit(pts[k + 2], pts[k + 1]));
        if (!qa || !qb) continue;
        // every run keeps its direction and some length
        // (a run at a box keeps room for spread() to move it)
        const keeps = (a0, b0, a1, b1, min = 4) => (b1.x - a1.x) * (b0.x - a0.x) + (b1.y - a1.y) * (b0.y - a0.y) > 0 && Math.hypot(b1.x - a1.x, b1.y - a1.y) > min;
        const atBox = (m) => (m === 0 || m === pts.length - 2 ? 2 * G : 4);
        if (!keeps(pts[k - 1], pts[k], pts[k - 1], qa, atBox(k - 1)) || !keeps(pts[k], pts[k + 1], qa, qb) || !keeps(pts[k + 1], pts[k + 2], qb, pts[k + 2], atBox(k + 1))) continue;
        if (!clearOfBoxes(r, [pts[k - 1], qa, qb, pts[k + 2]])) continue;
        r.path = [...pts.slice(0, k), qa, qb, ...pts.slice(k + 2)];
        replace(r);
        moved = again = true;
        break; // its pieces have changed: look at them again
      }
      }
      if (!moved) break;
    }
  }
}

// Bundles that leave one side of a box from the same grid line lie on top of one another until
// they part (a busy box has more bundles than its sides have grid lines). Where any do, the
// bundles on that side are packed side by side along it, ordered by where they are and then by
// where they head, so that they do not cross by the box, each moved as little as it can be. Ports
// stay where they are, and so does a straight route to another box (it would have to move at both
// ends); a moved bundle's first run shifts sideways, its bend sliding along the next run, and keeps
// a straight stub out of the box.
const TIGHT = 3; // px between packed bundles
function spread(routes) {
  const sides = new Map();
  for (const r of routes) {
    for (const end of ['from', 'to']) {
      const acc = r[end];
      if (!acc.box) continue;
      const pts = end === 'from' ? r.path : r.path.slice().reverse();
      if (pts.length < 2) continue;
      const horizontal = acc.d === 0 || acc.d === 4; // leaves along x, so its place on the side is a y
      const key = `${acc.box.shape} ${acc.d}`;
      if (!sides.has(key)) sides.set(key, []);
      const ahead = pointAlong(pts, 150);
      sides.get(key).push({
        r, end, pts, horizontal, box: acc.box,
        fixed: !acc.slide || pts.length === 2,
        at: horizontal ? pts[0].y : pts[0].x, heads: horizontal ? ahead.y : ahead.x,
      });
    }
  }
  for (const list of sides.values()) {
    if (list.length < 2) continue;
    list.sort((p, q) => p.at - q.at || p.heads - q.heads);
    const gap = (i) => (list[i].r.w + list[i + 1].r.w) / 2 + TIGHT;
    if (list.every((p, i) => !i || p.at - list[i - 1].at >= gap(i - 1) - 0.5)) continue;
    // as little displacement as it takes: push right past each neighbour, then back left of the
    // next where that went too far (or ran into something fixed)
    const at = list.map((p) => p.at);
    for (let i = 1; i < list.length; i++) if (!list[i].fixed) at[i] = Math.max(at[i], at[i - 1] + gap(i - 1));
    const [lo, hi] = list[0].box.stretch;
    const last = list.length - 1;
    if (!list[last].fixed) at[last] = Math.min(at[last], hi - list[last].r.w / 2 - 4);
    for (let i = last - 1; i >= 0; i--) if (!list[i].fixed) at[i] = Math.min(at[i], at[i + 1] - gap(i));
    if (!list[0].fixed) at[0] = Math.max(at[0], lo + list[0].r.w / 2 + 4);
    for (let i = 1; i < list.length; i++) if (!list[i].fixed) at[i] = Math.max(at[i], at[i - 1] + gap(i - 1));
    list.forEach((p, i) => {
      if (p.fixed || Math.abs(at[i] - p.at) < 0.01) return;
      // (the other end may have moved since: start from the path as it is now)
      const pts = p.end === 'from' ? p.r.path : p.r.path.slice().reverse();
      const moved = moveFirstRun(pts, p.horizontal, at[i], p.box.edge, p.r.w / 2 + 6);
      if (moved) p.r.path = p.end === 'from' ? moved : moved.reverse();
    });
  }
}

// The point `d` px along a polyline (its end if it is shorter).
function pointAlong(pts, d) {
  for (let k = 1; k < pts.length; k++) {
    const a = pts[k - 1], b = pts[k];
    const l = Math.hypot(b.x - a.x, b.y - a.y);
    if (l >= d) return { x: a.x + (b.x - a.x) * d / l, y: a.y + (b.y - a.y) * d / l };
    d -= l;
  }
  return pts[pts.length - 1];
}

// Move the first run of `pts` (along x if `horizontal`, else along y) to `at` across it, its far
// end sliding along the next run. That end must stay at least `stub` px out of the box, whose side
// is at `edge`: where it would not, the run keeps a stub that long and joins its old line with a
// 45-degree jog. Null where there is no room for either.
function moveFirstRun(pts, horizontal, at, edge, stub) {
  const [a, b, c] = pts;
  const out = (p) => Math.abs((horizontal ? p.x : p.y) - edge); // how far out of the box
  const along = (p, v) => (horizontal ? { x: p.x, y: v } : { x: v, y: p.y });
  const w = { x: c.x - b.x, y: c.y - b.y };
  const t = horizontal ? (w.y ? (at - b.y) / w.y : NaN) : (w.x ? (at - b.x) / w.x : NaN);
  // onto the line of the run after the bend: the two runs become one
  if (Math.abs(t - 1) < 1e-6 && pts.length > 3 && (horizontal ? Math.abs(pts[3].y - c.y) < 0.01 : Math.abs(pts[3].x - c.x) < 0.01)
    && (horizontal ? (pts[3].x - c.x) * (b.x - a.x) > 0 : (pts[3].y - c.y) * (b.y - a.y) > 0)) return [along(a, at), ...pts.slice(3)];
  if (t < 1 - 1e-6) {
    const q = { x: b.x + t * w.x, y: b.y + t * w.y };
    const forward = horizontal ? (q.x - a.x) * (b.x - a.x) > 0 : (q.y - a.y) * (b.y - a.y) > 0;
    if (forward && out(q) >= stub) return [along(a, at), q, ...pts.slice(2)];
  }
  // a stub, then a jog back onto the old run before its bend
  const shift = Math.abs(at - (horizontal ? a.y : a.x));
  const dir = Math.sign(horizontal ? b.x - a.x : b.y - a.y);
  const s0 = edge + dir * stub, s1 = s0 + dir * shift;
  if (Math.abs(s1 - edge) > out(b) - 0.5) return null;
  const p0 = horizontal ? { x: s0, y: at } : { x: at, y: s0 };
  const p1 = horizontal ? { x: s1, y: a.y } : { x: a.x, y: s1 };
  return [along(a, at), p0, p1, ...pts.slice(1)];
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
