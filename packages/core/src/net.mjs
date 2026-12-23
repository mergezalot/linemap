// The network of corridors the lines run in, from the routed edges: where routes lie exactly on
// one another (router.mjs lets them share grid edges), their lines run in one
// corridor. The network is made of
//   segs   stretches of corridor along which the same edges run: { id, from, to, path, edges:
//          [{ e, forward }], lines }, `forward` meaning that edge e runs from `from` to `to`,
//          `lines` all the lines on it (each once, in the order of `subgraph lines`);
//   nodes  where segs meet: a box (or container) a seg ends at, by its id, or a junction, where
//          routes join or part, by "#j<n>" (no box has such an id): { id, x, y, junction }.
// Each edge gets `route`: the segs it runs along from its start to its end, [{ seg, forward }].
// A route that shares nothing is one seg from box to box.

const EPS = 0.01;
const key = (p) => `${Math.round(p.x / EPS)},${Math.round(p.y / EPS)}`;

// The line an axis-parallel or diagonal segment lies on, as a key, and its position along it.
function lineOf(a, b) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const r = (v) => Math.round(v / EPS);
  if (Math.abs(dy) < EPS) return { k: `h${r(a.y)}`, t: (p) => p.x };
  if (Math.abs(dx) < EPS) return { k: `v${r(a.x)}`, t: (p) => p.y };
  if (Math.abs(dx - dy) < EPS) return { k: `d${r(a.x - a.y)}`, t: (p) => p.x };
  if (Math.abs(dx + dy) < EPS) return { k: `a${r(a.x + a.y)}`, t: (p) => p.x };
  return null; // at another angle: shares with nothing
}

export function network(model) {
  const edges = model.edges;
  const index = new Map(edges.map((e, k) => [e, k]));
  // every corner of every route, by the line through it, for splitting runs that pass them
  const onLine = new Map();
  const addPoint = (k, p) => { if (!onLine.has(k)) onLine.set(k, new Map()); onLine.get(k).set(key(p), p); };
  for (const e of edges) {
    for (const p of e.path) {
      const r = (v) => Math.round(v / EPS);
      addPoint(`h${r(p.y)}`, p); addPoint(`v${r(p.x)}`, p); addPoint(`d${r(p.x - p.y)}`, p); addPoint(`a${r(p.x + p.y)}`, p);
    }
  }
  // Each route as pieces between those points: a piece two routes both run along is one piece.
  const pieces = new Map(); // "ka|kb" (ka < kb) -> { a, b, uses: [{ e, forward }] }
  const piecesOf = new Map(); // edge -> [{ piece, forward }] in order along it
  for (const e of edges) {
    const list = [];
    for (let i = 1; i < e.path.length; i++) {
      const a = e.path[i - 1], b = e.path[i];
      if (key(a) === key(b)) continue;
      const line = lineOf(a, b);
      const [ta, tb] = line ? [line.t(a), line.t(b)] : [0, 0];
      const lo = Math.min(ta, tb), hi = Math.max(ta, tb);
      const inner = line ? [...onLine.get(line.k).values()].filter((p) => line.t(p) > lo + EPS && line.t(p) < hi - EPS) : [];
      inner.sort((p, q) => (line.t(p) - line.t(q)) * Math.sign(tb - ta));
      const pts = [a, ...inner, b];
      for (let k = 1; k < pts.length; k++) {
        const [ka, kb] = [key(pts[k - 1]), key(pts[k])];
        const forward = ka < kb;
        const id = forward ? `${ka}|${kb}` : `${kb}|${ka}`;
        if (!pieces.has(id)) pieces.set(id, { id, a: forward ? pts[k - 1] : pts[k], b: forward ? pts[k] : pts[k - 1], uses: [] });
        const piece = pieces.get(id);
        const use = piece.uses.find((u) => u.e === e);
        if (use) use.times++; else piece.uses.push({ e, forward, times: 1 });
        list.push({ piece, forward });
      }
    }
    piecesOf.set(e, list);
  }

  // Points where pieces meet, and which pieces meet there. A route's ends are box ends.
  const at = new Map(); // point key -> { p, pieces: [], box }
  const point = (p) => { const k = key(p); if (!at.has(k)) at.set(k, { p, pieces: [], box: null }); return at.get(k); };
  for (const piece of pieces.values()) {
    // (what an edge runs along twice, on its way to a `via` point and from it, is a seg of its own: as
    // part of a longer one, the edge would seem to run all of that twice)
    piece.sig = piece.uses.map((u) => `${u.e.id} ${u.times}`).sort().join(' ');
    point(piece.a).pieces.push(piece);
    point(piece.b).pieces.push(piece);
  }
  for (const e of edges) {
    if (e.path.length < 1) continue;
    point(e.path[0]).box ??= e.from;
    point(e.path[e.path.length - 1]).box ??= e.to;
  }
  // A piece runs on into the next where both carry the same edges and nothing else meets them
  // with any of those edges (as where an edge comes back to its own way), and no edge ends there.
  const through = (pt, piece) => {
    if (pt.box !== null) return null;
    const on = pt.pieces.filter((q) => q !== piece && q.uses.some((u) => piece.uses.some((w) => w.e === u.e)));
    return on.length === 1 && on[0].sig === piece.sig ? on[0] : null;
  };

  // Segs: chains of pieces that run on into one another.
  const nodes = new Map();
  let junctions = 0;
  const nodeAt = (pt) => {
    if (!pt.node) {
      pt.node = pt.box !== null ? { id: pt.box, x: pt.p.x, y: pt.p.y, junction: false }
        : { id: `#j${junctions++}`, x: pt.p.x, y: pt.p.y, junction: true };
      if (pt.node.junction) nodes.set(pt.node.id, pt.node);
    }
    return pt.node;
  };
  const segs = [];
  const segOf = new Map(); // piece -> { seg, forward: piece a->b runs from seg.from to seg.to }
  for (const start of pieces.values()) {
    if (segOf.has(start)) continue;
    // walk back from `start` to the first piece of its chain, then forth to the last
    let first = start, firstEnd = start.a; // the far end of the chain, as a point
    for (let guard = 0; guard < pieces.size; guard++) {
      const pt = at.get(key(firstEnd));
      const prev = through(pt, first);
      if (!prev || prev === start) break;
      firstEnd = key(prev.a) === key(firstEnd) ? prev.b : prev.a;
      first = prev;
    }
    const chain = [];
    let piece = first, from = firstEnd;
    for (let guard = 0; guard <= pieces.size && piece && !segOf.has(piece); guard++) {
      const forward = key(piece.a) === key(from);
      const to = forward ? piece.b : piece.a;
      chain.push({ piece, forward });
      segOf.set(piece, null);
      from = to;
      piece = through(at.get(key(to)), piece);
    }
    const startPt = at.get(key(firstEnd)), endPt = at.get(key(from));
    const path = [chain[0].forward ? chain[0].piece.a : chain[0].piece.b, ...chain.map(({ piece: q, forward }) => (forward ? q.b : q.a))];
    const seg = {
      id: `s${segs.length}`, from: nodeAt(startPt).id, to: nodeAt(endPt).id, path: simplify(path),
      // each edge on it, and whether it runs from `from` to `to`
      edges: chain[0].piece.uses.map((u) => ({ e: u.e, forward: u.forward === chain[0].forward })),
    };
    seg.lines = linesOf(seg.edges.map((u) => u.e));
    // the way its first edge runs (in the file's order), so that a seg of one edge is that edge
    const lead = seg.edges.reduce((a, u) => (index.get(u.e) < index.get(a.e) ? u : a));
    if (!lead.forward) {
      [seg.from, seg.to] = [seg.to, seg.from];
      seg.path.reverse();
      for (const u of seg.edges) u.forward = !u.forward;
      for (const c of chain) c.forward = !c.forward;
    }
    segs.push(seg);
    for (const c of chain) segOf.set(c.piece, { seg, forward: c.forward });
  }
  // a route of no length (its ends on one point) is a seg of its own
  for (const e of edges) {
    if (piecesOf.get(e).length) continue;
    const seg = { id: `s${segs.length}`, from: e.from, to: e.to, path: e.path, edges: [{ e, forward: true }], lines: linesOf([e]) };
    segs.push(seg);
    e.route = [{ seg, forward: true }];
  }
  for (const e of edges) {
    if (e.route) continue;
    const route = [];
    for (const { piece, forward } of piecesOf.get(e)) {
      const s = segOf.get(piece);
      const f = forward === s.forward;
      if (!route.length || route[route.length - 1].seg !== s.seg) route.push({ seg: s.seg, forward: f });
    }
    e.route = route;
  }
  model.net = { segs, nodes };
  return model;
}

// The lines of the given edges, each once, in the order of `subgraph lines`.
function linesOf(edges) {
  const seen = new Map();
  for (const e of edges) for (const l of e.lines) seen.set(l.id, l);
  return [...seen.values()].sort((a, b) => a.index - b.index);
}

// Drop the middle one of three points in line.
function simplify(pts) {
  const out = [];
  for (const p of pts) {
    const q = out[out.length - 1], r = out[out.length - 2];
    if (q && r) {
      const [ax, ay, bx, by] = [q.x - r.x, q.y - r.y, p.x - q.x, p.y - q.y];
      if (Math.abs(ax * by - ay * bx) < 1e-6 * Math.hypot(ax, ay) * Math.hypot(bx, by) && ax * bx + ay * by > 0) {
        out[out.length - 1] = p;
        continue;
      }
    }
    out.push(p);
  }
  return out;
}
