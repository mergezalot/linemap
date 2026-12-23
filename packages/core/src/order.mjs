// The order of the lines in each seg of the network (net.mjs), chosen so that lines cross as
// little as they can where they meet: at a box they pass through, and at a junction where
// corridors join or part. Two lines on one seg are compared by following them along the stretch
// of segs they share, in both directions, to the node where they part; the seg each takes there,
// round that node from where they came in, says which one belongs on the left. Where the two ends
// disagree the lines must cross once: they do so at one end of the stretch (the same end for
// every seg of it), so they never cross twice. Lines that never part keep the order of
// `subgraph lines`. Where lines merge and part again this cannot always agree from one seg
// to the next, so improve() then moves lanes wherever that undoes a crossing (and the order of
// `subgraph lines`, improved alike, is taken instead where it ends with fewer).
//
// A line goes on from a seg along the edge it is on: to the next seg of that edge's route, or, at
// the edge's end box, along the line's edges that leave the box (followed backwards: that come
// in). One that does not go on ends there. Two that go on along the same segs are followed along
// one (the widest, if they branch alike); otherwise one that goes on along several branches is
// placed by the middle of them, so where a line comes in from two sides and another from one,
// the other goes on the side it comes from.

import { STYLE, groupRects } from './model.mjs';

const TAU = 2 * Math.PI;
const PASSES = 8;
const AWAY = 20; // px along a seg from a junction, where its direction round the junction is taken

// Where seg e leaves node id: its end there, or at a junction (where it starts at the centre)
// a point a little way along it.
function awayFrom(e, id, junction) {
  const pts = id === e.from ? e.path : e.path.slice().reverse();
  const [P, Q] = pts;
  const L = Math.hypot(Q.x - P.x, Q.y - P.y);
  if (!junction || !L) return P;
  const t = Math.min(1, AWAY / L);
  return { x: P.x + (Q.x - P.x) * t, y: P.y + (Q.y - P.y) * t };
}

export function orderLines(model) {
  const { segs, nodes } = model.net;
  // the centre of each node: a box, a container a line ends at, a junction
  const centre = new Map([...model.items].map(([id, n]) => [id, n]));
  for (const [id, r] of groupRects(model)) centre.set(id, { x: (r.x0 + r.x1) / 2, y: (r.y0 + r.y1) / 2 });
  for (const [id, n] of nodes) centre.set(id, n);
  const onward = goesOn(model);
  // where seg e meets node id, as an angle round the node's centre (y down: clockwise)
  const angle = (e, id) => {
    const n = centre.get(id), p = awayFrom(e, id, nodes.has(id));
    return Math.atan2(p.y - n.y, p.x - n.x);
  };

  // Arriving at node v along edge e: where line l goes on, as how far round v it is from e,
  // turning left of the way it travels (0 to 2 pi; less is further left). Null where it ends;
  // the edge itself where it goes on along just one.
  const turnOf = (l, e, v) => {
    const next = onward(l, e, v);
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
      const p = turnOf(a, e, v), q = turnOf(b, e, v);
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
  for (const e of segs) {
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
  const plain = new Map(segs.map((e) => [e, [...e.lines].sort((a, b) => a.index - b.index)]));
  return improve(segs, onward, order, centre) <= improve(segs, onward, plain, centre) ? order : plain;
}

// Where line l, along seg e and arriving at node v, goes on: the segs it takes next (none where it
// ends). Along the route of the edge it is on, and at that edge's end box onto the line's edges
// on the other side (edges out of the box, or followed backwards, edges into it).
export function goesOn(model) {
  const out = new Map(); // node id -> edges out of it, by line; and into it
  const at = (id) => { if (!out.has(id)) out.set(id, { outs: new Map(), ins: new Map() }); return out.get(id); };
  const push = (map, l, e) => { if (!map.has(l)) map.set(l, []); map.get(l).push(e); };
  for (const e of model.edges) for (const l of e.lines) { push(at(e.from).outs, l, e); push(at(e.to).ins, l, e); }
  const index = new Map(model.edges.map((e) => [e, new Map(e.route.map((r, k) => [r.seg, k]))]));
  return (l, s, v) => {
    const next = new Set();
    for (const { e, forward } of s.edges) {
      if (!e.lines.includes(l)) continue;
      const k = index.get(e).get(s);
      // travelling along e, or backwards along it?
      const ahead = s.from === s.to ? true : v === (forward ? s.to : s.from);
      const k2 = ahead ? k + 1 : k - 1;
      if (k2 >= 0 && k2 < e.route.length) { next.add(e.route[k2].seg); continue; }
      for (const e2 of (ahead ? at(e.to).outs : at(e.from).ins).get(l) ?? []) {
        if (e2 !== e) next.add(ahead ? e2.route[0].seg : e2.route[e2.route.length - 1].seg);
      }
    }
    next.delete(s);
    return [...next];
  };
}

// Then the lanes themselves: where two lines still cross at a node, moving a lane of one of its
// segs elsewhere in the seg may undo it. Each lane in turn goes where the seg's two nodes have the
// fewest crossings, until no move lowers them. Returns how many crossings are left. A crossing is
// counted as the lines would be drawn through the node: each line joins the lane it comes in on to
// the lane it leaves on, and two such chords cross if their ends alternate round the node.
function improve(segs, onward, order, centre) {
  const ends = new Map(); // node id -> segs that meet it
  for (const e of segs) {
    if (e.from === e.to || !centre.has(e.from) || !centre.has(e.to)) continue;
    for (const v of [e.from, e.to]) { if (!ends.has(v)) ends.set(v, []); ends.get(v).push(e); }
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
      // (at a junction the seg starts at the centre: from a little way along it)
      const c = centre.get(v), away = v === e.from ? u : { x: -u.x, y: -u.y };
      const P1 = Math.hypot(P.x - c.x, P.y - c.y) < 1 ? { x: P.x + away.x * AWAY, y: P.y + away.y * AWAY } : P;
      port.set(key, { P: P1, n: { x: u.y * STYLE.linePitch, y: -u.x * STYLE.linePitch } });
    }
    const { P, n } = port.get(key), c = centre.get(v);
    const d = (order.get(e).length - 1) / 2 - i;
    return Math.atan2(P.y + n.y * d - c.y, P.x + n.x * d - c.x);
  };
  // which segs each line goes on to from each seg at each node (fixed: only lanes move)
  const nexts = new Map();
  const nextOf = (l, e, v) => {
    const key = `${l.id} ${e.id} ${v}`;
    if (!nexts.has(key)) nexts.set(key, onward(l, e, v).filter((b) => ends.get(v)?.includes(b)));
    return nexts.get(key);
  };
  const crossings = (v) => {
    const chords = [];
    for (const a of ends.get(v) ?? []) {
      order.get(a).forEach((l, i) => {
        for (const b of nextOf(l, a, v)) {
          if (b.id < a.id) continue; // each chord once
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
    for (const e of segs) {
      const lines = order.get(e);
      if (lines.length < 2 || !cost.has(e.from) || !cost.has(e.to) || e.from === e.to) continue;
      // each lane in turn, moved to wherever in the seg crosses least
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
