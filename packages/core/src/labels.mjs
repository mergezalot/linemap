// Edge labels: a pill beside its bundle, near the start of the edge, where it covers nothing.
// Runs once the lines are drawn (bundle.mjs): `e.path` is the middle of an edge's lines and
// `e.lanes` has each of them, so a label is kept clear of the lines where they really are.
//
// Every spot along the edge is tried, on both sides of it: a cost for what the pill would cover
// there, by how much that matters, and a little for the way from the start of the edge. The
// cheapest one wins. Labels are placed one after the other, then each again with the others in
// place (ROUNDS), so that an early one makes way if that costs it less than the others.
import { STYLE, groupRects, rectOf, textWidth, edgeLabelSize, obstacles } from './model.mjs';
import { overlaps, contains, segHitsRect, sub, unit, dist } from './geom.mjs';

const GAP = 6;       // between a pill and its own bundle
const CLEAR = 3;     // what a pill keeps free around it
const STEP = 8;      // px between two spots along the edge
const START = 8;     // from the start of the edge to the pill
const OUT = 10;      // so many lanes a pill may be moved out, past other lines beside its own
const ROUNDS = 2;
// Costs, in px of the way from the start of the edge.
const LABEL = 5000;  // covering another label
const BOX = 3000;    // a box, a note, the legend, or the title of a container
const LINE = 800;    // each line
const BORDER = 120;  // the border of a container
const PAST = 300;    // being moved out past other lines: it is then beside one it does not belong to
const LANE_OUT = 10; // and for each lane it is moved out
const FAR_SIDE = 1;  // below the line, or left of it

const grow = (r, by) => ({ x0: r.x0 - by, y0: r.y0 - by, x1: r.x1 + by, y1: r.y1 + by });
const area = (a, b) => Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0)) * Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0));

export function placeLabels(model) {
  const labelled = model.edges.filter((e) => e.label);
  if (!labelled.length) return;
  const groups = groupRects(model);
  const boxes = obstacles(model).map((n) => rectOf(n));
  for (const [id, r] of groups) {
    const { label, style } = model.groupById.get(id);
    if (label) boxes.push({ x0: r.x0, y0: r.y0, x1: r.x0 + 30 + textWidth(label, style.fontSize), y1: r.y0 + 44 });
  }
  const lanes = [];
  for (const e of model.edges) {
    for (const { pts } of e.lanes?.values() ?? []) {
      for (let i = 1; i < pts.length; i++) lanes.push({ a: pts[i - 1], b: pts[i] });
    }
  }
  const sizes = new Map(labelled.map((e) => [e, edgeLabelSize(e.label)]));
  const rectAt = (e, at) => { const { w, h } = sizes.get(e); return { x0: at.x - w / 2, y0: at.y - h / 2, x1: at.x + w / 2, y1: at.y + h / 2 }; };

  const covers = (e, at) => {
    const r = rectAt(e, at), free = grow(r, CLEAR), clear = grow(r, CLEAR + STYLE.linePitch / 2);
    let cost = 0;
    for (const o of labelled) if (o !== e && o.labelAt && overlaps(free, rectAt(o, o.labelAt))) cost += LABEL + area(free, rectAt(o, o.labelAt));
    for (const b of boxes) if (overlaps(free, b)) cost += BOX + area(free, b);
    for (const l of lanes) if (segHitsRect(l.a, l.b, clear)) cost += LINE;
    for (const g of groups.values()) if (overlaps(g, free) && !contains(g, free)) cost += BORDER;
    return cost;
  };
  for (let round = 0; round < ROUNDS; round++) {
    for (const e of labelled) {
      let best = null;
      for (const s of spots(e, sizes.get(e))) {
        if (best && s.cost >= best.cost) continue;
        const cost = s.cost + covers(e, s.at);
        if (!best || cost < best.cost) best = { cost, at: s.at };
      }
      e.labelAt = best.at;
    }
  }
}

// The spots for a pill of size w x h beside edge e: { at: its centre, cost: of being there }.
function* spots(e, { w, h }) {
  let way = 0;
  for (let i = 1; i < e.path.length; i++) {
    const [a, b] = [e.path[i - 1], e.path[i]], L = dist(a, b), u = unit(sub(b, a));
    // up from the line, or right of one that runs straight up or down
    const n = Math.abs(u.x) < 1e-3 ? { x: 1, y: 0 } : { x: u.y * Math.sign(u.x), y: -Math.abs(u.x) };
    const along = (Math.abs(u.x) * w + Math.abs(u.y) * h) / 2; // half the pill, along the line and across it
    const across = (Math.abs(n.x) * w + Math.abs(n.y) * h) / 2;
    // clear of both ends of the piece, or on its middle where it is too short for that
    const from = along + START, to = L - along - START;
    for (let t = from; ; t = Math.min(t + STEP, to)) {
      const at = to < from ? L / 2 : t;
      for (let k = 0; k <= OUT; k++) {
        const off = e.width / 2 + GAP + across + k * STYLE.linePitch;
        for (const side of [1, -1]) {
          yield {
            at: { x: a.x + u.x * at + n.x * off * side, y: a.y + u.y * at + n.y * off * side },
            cost: way + at + (k ? PAST + k * LANE_OUT : 0) + (side < 0 ? FAR_SIDE : 0),
          };
        }
      }
      if (t >= to) break;
    }
    way += L;
  }
}
