// The order of the lines in each bundle, chosen so that lines cross as little as they can where
// they pass through a box: two lines that share a bundle keep the sides they need at the box
// where they part. Two lines on one edge are compared by following them along the stretch of
// edges they share, in both directions, to the box where they part; the edge each takes there,
// round that box from where they came in, says which one belongs on the left. Where the two ends
// disagree the lines must cross once: they do so at one end of the stretch (the same end for
// every edge of it), so they never cross twice. Lines that never part keep the order of
// `subgraph lines`. Where lines merge and part again this cannot always agree from one bundle
// to the next, so improve() then moves lanes wherever that undoes a crossing (and the order of
// `subgraph lines`, improved alike, is taken instead where it ends with fewer).
//
// A line travels along its edges' direction: at a box it goes on along the edges that leave it
// (or, followed backwards, the edges that come in). One that does not go on ends there. Two that
// go on along the same edges are followed along one (the widest, if they branch alike);
// otherwise one that goes on along several branches is placed by the middle of them, so where a
// line comes in from two sides and another from one, the other goes on the side it comes from.

import { STYLE, groupRects } from './model.mjs';

const TAU = 2 * Math.PI;
const PASSES = 8;

export function orderLines(model) {
  // the centre of each node, and of each container a line ends at
  const centre = new Map([...model.items].map(([id, n]) => [id, n]));
  for (const [id, r] of groupRects(model)) centre.set(id, { x: (r.x0 + r.x1) / 2, y: (r.y0 + r.y1) / 2 });
  const at = new Map(); // node id -> { ins, outs }: its edges, by line
  const of = (id) => {
    if (!at.has(id)) at.set(id, { ins: new Map(), outs: new Map() });
    return at.get(id);
  };
  const push = (map, line, e) => { if (!map.has(line)) map.set(line, []); map.get(line).push(e); };
  for (const e of model.edges) {
    for (const l of e.lines) {
      push(of(e.from).outs, l, e);
      push(of(e.to).ins, l, e);
    }
  }
  // where edge e meets node id, as an angle round the node's centre (y down: clockwise)
  const angle = (e, id) => {
    const n = centre.get(id), p = id === e.from ? e.path[0] : e.path[e.path.length - 1];
    return Math.atan2(p.y - n.y, p.x - n.x);
  };

  // Arriving at node v along edge e: where line l goes on, as how far round v it is from e,
  // turning left of the way it travels (0 to 2 pi; less is further left). Null where it ends;
  // the edge itself where it goes on along just one.
  const onward = (l, e, v) => {
    const next = (v === e.to ? at.get(v).outs.get(l) : at.get(v).ins.get(l))?.filter((x) => x !== e) ?? [];
    if (!next.length) return null;
    const from = angle(e, v);
    // y points down, so going round from `from` with a rising angle (clockwise on screen) turns
    // left of the way it travels in
    const turns = next.map((x) => (((angle(x, v) - from) % TAU) + TAU) % TAU);
    return { edges: next, turn: turns.reduce((s, t) => s + t, 0) / turns.length };
  };

  // Lines a and b both on edge e, arriving at v: +1 if a belongs on the left of the way they
  // travel, -1 on the right, 0 if they never part on this side; and the box where they part.
  const side = (a, b, e, v) => {
    const seen = new Set();
    for (;;) {
      const key = `${e.id} ${v}`;
      if (seen.has(key)) return { s: 0 }; // round a loop together
      seen.add(key);
      const p = onward(a, e, v), q = onward(b, e, v);
      if (!p || !q) return { s: 0 };
      if (p.edges.length === q.edges.length && p.edges.every((x) => q.edges.includes(x))) {
        // on together along the same edges, to the far end of one (of several, the widest: the
        // lines' order there is the one to keep, any crossing goes on the others)
        e = p.edges.reduce((m, x) => (x.lines.length > m.lines.length || (x.lines.length === m.lines.length && x.id < m.id) ? x : m));
        v = v === e.from ? e.to : e.from;
        continue;
      }
      if (Math.abs(p.turn - q.turn) < 1e-9) return { s: 0 };
      return { s: p.turn < q.turn ? 1 : -1, at: v };
    }
  };

  const order = new Map();
  for (const e of model.edges) {
    const lines = [...e.lines].sort((a, b) => a.index - b.index);
    if (lines.length < 2) { order.set(e, lines); continue; }
    // +1: a left of b along e (from e.from to e.to)
    const cmp = new Map();
    const left = (a, b) => {
      const key = `${a.index} ${b.index}`;
      if (cmp.has(key)) return cmp.get(key);
      const head = side(a, b, e, e.to);
      const tail = side(a, b, e, e.from); // travelling backwards: its left is e's right
      tail.s = -tail.s;
      let s;
      if (!head.s || !tail.s || head.s === tail.s) s = head.s || tail.s;
      // they must cross: at the end whose box comes later by id, the same box for every edge
      // of the stretch they share, so the other end decides
      else s = String(head.at) < String(tail.at) ? head.s : tail.s;
      cmp.set(key, s);
      cmp.set(`${b.index} ${a.index}`, -s);
      return s;
    };
    // insertion sort: stable, and fine with a comparison that is not quite transitive
    const out = [];
    for (const l of lines) {
      let k = out.length;
      while (k > 0 && left(l, out[k - 1]) > 0) k--;
      out.splice(k, 0, l);
    }
    order.set(e, out);
  }
  // the subgraph's order, improved too, where that crosses less after all
  const plain = new Map(model.edges.map((e) => [e, [...e.lines].sort((a, b) => a.index - b.index)]));
  return improve(model, order, centre) <= improve(model, plain, centre) ? order : plain;
}

// Then the lanes themselves: where two lines still cross in a box, moving a lane of one of its
// bundles elsewhere in the bundle may undo it. Each lane in turn goes where the bundle's two boxes
// have the fewest crossings, until no move lowers them. Returns how many crossings are left. A crossing is counted as the lines would be drawn through the
// box: each line joins the lane it comes in on to the lane it leaves on, and two such chords cross
// if their ends alternate round the box.
function improve(model, order, centre) {
  const ends = new Map(); // node id -> { ins, outs }
  const of = (id) => { if (!ends.has(id)) ends.set(id, { ins: [], outs: [] }); return ends.get(id); };
  for (const e of model.edges) {
    if (e.from === e.to || !centre.has(e.from) || !centre.has(e.to)) continue;
    of(e.from).outs.push(e);
    of(e.to).ins.push(e);
  }
  // where each lane of e meets node v, as an angle round v's centre (lane 0 on the left of travel)
  const port = new Map(); // `${e.id} ${v}` -> { P, n } (n: the left of travel, one lane pitch long)
  const angle = (e, v, i) => {
    const key = `${e.id} ${v}`;
    if (!port.has(key)) {
      const pts = e.path, k = pts.length - 1;
      const [P, Q] = v === e.from ? [pts[0], pts[1]] : [pts[k], pts[k - 1]];
      const L = Math.hypot(P.x - Q.x, P.y - Q.y) || 1;
      const u = v === e.from ? { x: (Q.x - P.x) / L, y: (Q.y - P.y) / L } : { x: (P.x - Q.x) / L, y: (P.y - Q.y) / L };
      port.set(key, { P, n: { x: u.y * STYLE.linePitch, y: -u.x * STYLE.linePitch } });
    }
    const { P, n } = port.get(key), c = centre.get(v);
    const d = (order.get(e).length - 1) / 2 - i;
    return Math.atan2(P.y + n.y * d - c.y, P.x + n.x * d - c.x);
  };
  const crossings = (v) => {
    const { ins, outs } = ends.get(v) ?? { ins: [], outs: [] };
    const chords = [];
    for (const a of ins) {
      order.get(a).forEach((l, i) => {
        for (const b of outs) {
          const j = order.get(b).indexOf(l);
          if (j >= 0) chords.push([angle(a, v, i), angle(b, v, j)]);
        }
      });
    }
    let c = 0;
    for (let i = 0; i < chords.length; i++) {
      const lo = Math.min(...chords[i]), hi = Math.max(...chords[i]);
      for (let k = i + 1; k < chords.length; k++) {
        const [x, y] = chords[k];
        if (x === lo || x === hi || y === lo || y === hi) continue; // they share a lane
        if ((x > lo && x < hi) !== (y > lo && y < hi)) c++;
      }
    }
    return c;
  };
  const cost = new Map([...ends.keys()].map((v) => [v, crossings(v)]));
  for (let pass = 0; pass < PASSES; pass++) {
    let better = false;
    for (const e of model.edges) {
      const lines = order.get(e);
      if (lines.length < 2 || !ends.get(e.from)?.outs.includes(e)) continue;
      // each lane in turn, moved to wherever in the bundle crosses least
      for (const l of [...lines]) {
        const i = lines.indexOf(l);
        let best = { c: cost.get(e.from) + cost.get(e.to), j: i };
        for (let j = 0; j < lines.length; j++) {
          if (j === i) continue;
          lines.splice(i, 1); lines.splice(j, 0, l);
          const c = crossings(e.from) + crossings(e.to);
          if (c < best.c) best = { c, j };
          lines.splice(j, 1); lines.splice(i, 0, l);
        }
        if (best.j !== i) {
          lines.splice(i, 1); lines.splice(best.j, 0, l);
          cost.set(e.from, crossings(e.from)); cost.set(e.to, crossings(e.to));
          better = true;
        }
      }
    }
    if (!better) break;
  }
  return [...cost.values()].reduce((a, b) => a + b, 0);
}
