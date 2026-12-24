// Routes every edge (one connector per bundle, which a -> b and b -> a share: see linksOf) and
// every note link. This file decides where ends go and hands the router (router.mjs) one request
// of shapes, ports and connections, answered with one polyline per connection; afterwards it joins
// the pieces of each edge and clips them to the shapes.
// Nodes, notes and containers are obstacles; a container holds its members, and routes stay out
// of containers that are not theirs where they can. Each connector ends inside a shape (or at a
// port of its own) and is clipped to the shape outline afterwards, so an edge to a container ends
// on its border. `via` points split an edge into a chain of connectors, which is how a route is
// changed by hand.
//
// The request:
//   shapes   [{ id, x, y, w, h, outline, ports: [{ id, side, at }], diamond, exclusive, corners,
//            labelled, container, children, sides }]
//            A diamond connects at one of its four corners, chosen by the router; with
//            `exclusive` each corner takes one end at most. Any other shape connects at its
//            sides, and with `corners` (at 45 degrees only) at its corners too. `labelled` is the
//            side (a direction, as in `sides`) with its label, used only if it saves a long way.
//            A port is a fixed point on a side (left/right/top/bottom), `at` being its y (left,
//            right) or x (top, bottom).
//            `container: true`: `children` are the ids of the shapes it holds, and `sides` the
//            stretch [from, to] of each side where routes may end (0 right, 2 bottom, 4 left, 6 top).
//   conns    [{ from: end, to: end, width, both, apart, round }], an end being { shape, toward }
//            (`toward` is where the connection heads), { shape, port } or { point: {x, y} } (a free
//            point), and `width` that of the bundle. `both`: its lines run both ways.
//            `apart`: keep it off the lines of others (a note's link).
//            `round`: something stands between its ends, so it can choose the side it goes round.
// The answer: [{ path: [{x, y}] }], ending where the connections do.
//
// `splines` picks right angles or 45 degrees too. At 45 degrees `model.routing` (routing.mjs)
// says how: with octilinear `exits` plain boxes may be left at their corners, and `pull` is how strongly
// bundles from one box keep together.
import { router, PAD } from './router.mjs';
import { DEFAULT_ROUTING } from './routing.mjs';
import { STYLE, groupRects, rectOf, textWidth, obstacles } from './model.mjs';
import { overlaps } from './geom.mjs';

const CORNER_KEEP = 40; // container ends keep this far from its corners
const NOTE_LINK = 2;    // width of the line from a note to its node

export function outline(n) {
  const { x, y, w, h } = n;
  if (n.shape === 'diamond') {
    return [{ x, y: y - h / 2 }, { x: x + w / 2, y }, { x, y: y + h / 2 }, { x: x - w / 2, y }];
  }
  return [
    { x: x - w / 2, y: y - h / 2 }, { x: x + w / 2, y: y - h / 2 },
    { x: x + w / 2, y: y + h / 2 }, { x: x - w / 2, y: y + h / 2 },
  ];
}

// Intersections of segment a-b with a closed polygon, as parameters t along a-b.
function hits(a, b, poly) {
  const ts = [];
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i];
    const q = poly[(i + 1) % poly.length];
    const d = (b.x - a.x) * (q.y - p.y) - (b.y - a.y) * (q.x - p.x);
    if (Math.abs(d) < 1e-9) continue;
    const t = ((p.x - a.x) * (q.y - p.y) - (p.y - a.y) * (q.x - p.x)) / d;
    const u = ((p.x - a.x) * (b.y - a.y) - (p.y - a.y) * (b.x - a.x)) / d;
    if (t >= 0 && t <= 1 && u >= 0 && u <= 1) ts.push(t);
  }
  return ts;
}

const lerp = (a, b, t) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });

// Cut the parts of a polyline that lie inside the start and end shapes.
function clip(pts, startShape, endShape) {
  let out = pts.slice();
  if (startShape) {
    const poly = outline(startShape);
    for (let i = 0; i < out.length - 1; i++) {
      const ts = hits(out[i], out[i + 1], poly);
      if (ts.length) {
        out = [lerp(out[i], out[i + 1], Math.max(...ts)), ...out.slice(i + 1)];
        break;
      }
    }
  }
  if (endShape) {
    const poly = outline(endShape);
    for (let i = out.length - 1; i > 0; i--) {
      const ts = hits(out[i - 1], out[i], poly);
      if (ts.length) {
        out = [...out.slice(0, i), lerp(out[i - 1], out[i], Math.min(...ts))];
        break;
      }
    }
  }
  return simplify(out);
}

// What is routed as one: an edge, with the one back between the same two ends if there is one, so
// that the lines of both run in one bundle. If their `via` points differ, each goes its own way.
//   [{ id, from, to, via, edge, back, width }], in the order of their first edges; id, from, to and
//   via are those of `edge`, and `back` is the edge the other way, or null.
function linksOf(edges) {
  const out = new Map();
  for (const e of edges) {
    const there = out.get(`${e.to}->${e.from}`);
    if (there && sameWay(there.via, e.via.toReversed())) there.back = e;
    else out.set(e.id, { id: e.id, from: e.from, to: e.to, via: e.via, edge: e, back: null });
  }
  for (const l of out.values()) l.width = (l.edge.lines.length + (l.back?.lines.length ?? 0)) * STYLE.linePitch;
  return [...out.values()];
}
const sameWay = (a, b) => a.length === b.length && a.every((p, i) => p.x === b[i].x && p.y === b[i].y);

export function route(model) {
  const octilinear = model.splines === 'octilinear';
  const corners = octilinear && model.routing.exits === 'octilinear'; // lines may leave a plain box at a corner

  // Containers are shapes too, holding their members: routes keep out of containers that are not
  // their own where they can, and an edge to a container ends at its border (at a port of its
  // own, see sidePorts), like an edge to a node.
  const containers = new Map();
  for (const [id, r] of groupRects(model)) {
    const w = r.x1 - r.x0, h = r.y1 - r.y0;
    containers.set(id, { id, x: r.x0 + w / 2, y: r.y0 + h / 2, w, h, shape: 'box' });
  }
  for (const e of model.edges) {
    for (const id of [e.from, e.to]) {
      if (model.groupById.has(id) && !containers.has(id)) throw new Error(`edge ${e.id}: container ${id} has no members to draw it around`);
    }
  }
  const shapeOf = (id) => model.items.get(id) ?? containers.get(id);
  const links = linksOf(model.edges);

  // What an edge end at a node heads for: its nearest `via` point, or the other end.
  const near = (e, key) => (key === 'from' ? e.via[0] : e.via.at(-1));
  const toward = (e, key) => {
    const n = near(e, key) ?? shapeOf(key === 'from' ? e.to : e.from);
    return n && { x: n.x, y: n.y };
  };

  // Ports level with the other end. An edge end at a through node or a container whose other end
  // (or nearest `via` point) lies beside one of its sides, level with it, gets a port of its own
  // on that side, so the bundle runs straight in rather than bending towards the centre. A node
  // is aimed at its centre, a container at the stretch both sides share. Ports on one side are
  // spread apart so their bundles do not overlap; ends with no such side use the centre.
  const ports = new Set(); // "edge-id from|to" of ends that have a port of their own
  // The stretch of a shape's sides where an end `width` wide may go: a node's sides less a little
  // at the corners; a container's less more at the corners, below its title band on the left
  // and right, and right of its title on top (`top`: where the top side's stretch starts).
  const usable = (n, width) => {
    const box = rectOf(n);
    const group = model.groupById.get(n.id);
    const m = (group ? CORNER_KEEP : 6) + width / 2;
    const r = { box, x0: box.x0 + m, x1: box.x1 - m, y0: box.y0 + m, y1: box.y1 - m, top: box.x0 + m };
    if (group?.label) {
      r.y0 = Math.max(r.y0, box.y0 + 26 + group.style.fontSize + 24 + width / 2);
      r.top = Math.max(r.top, box.x0 + 20 + textWidth(group.label, group.style.fontSize) + 16 + width / 2);
    }
    return r;
  };
  // Does another shape stand in the way of a bundle `width` wide that runs straight from `side` of
  // `box`, at `at`, to what it faces there (`to`)? Then a port in line with the other end has no
  // straight way to offer, and only makes the route turn more, out to go round and back in again.
  const blocked = (e, side, at, width, box, to) => {
    const m = width / 2 + PAD;
    const way = side === 'left' || side === 'right' ? { x0: Math.min(box.x1, to.x1), x1: Math.max(box.x0, to.x0), y0: at - m, y1: at + m }
      : { x0: at - m, x1: at + m, y0: Math.min(box.y1, to.y1), y1: Math.max(box.y0, to.y0) };
    return obstacles(model).some((o) => o.id !== e.from && o.id !== e.to && overlaps(rectOf(o), way));
  };
  const round = new Set(); // the edges that have to go round something so
  const sidePorts = (n) => {
    const ends = [];
    for (const e of links) {
      for (const key of ['from', 'to']) {
        if (e[key] !== n.id) continue;
        const { width } = e;
        const u = usable(n, width);
        const { box } = u;
        // what the end faces: its nearest `via` point, a node's centre, or a container's usable
        // stretch (the same on both sides, so container-to-container ends line up)
        const other = shapeOf(key === 'from' ? e.to : e.from);
        const v = near(e, key);
        const point = v ?? (containers.has(other.id) ? null : other);
        const o = point ? { x0: point.x, x1: point.x, y0: point.y, y1: point.y, box: { x0: point.x, x1: point.x, y0: point.y, y1: point.y } }
          : usable(other, width);
        let side = null, at, lo, hi;
        const [y0, y1] = [Math.max(u.y0, o.y0), Math.min(u.y1, o.y1)];
        if (y0 <= y1 && (o.box.x1 < box.x0 || o.box.x0 > box.x1)) {
          [side, at, lo, hi] = [o.box.x1 < box.x0 ? 'left' : 'right', (y0 + y1) / 2, u.y0, u.y1];
        } else if (o.box.y1 < box.y0 || o.box.y0 > box.y1) {
          side = o.box.y1 < box.y0 ? 'top' : 'bottom';
          // on our top side we face the other's bottom; on our bottom side, its top
          [lo, hi] = [side === 'top' ? u.top : u.x0, u.x1];
          const [x0, x1] = [Math.max(lo, side === 'bottom' && !point ? o.top : o.x0), Math.min(hi, o.x1)];
          if (x0 <= x1) at = (x0 + x1) / 2; else side = null;
        }
        if (!side || lo > hi) continue;
        if (octilinear && blocked(e, side, at, width, box, o.box)) round.add(e);
        else ends.push({ id: `${e.id} ${key}`, side, at, width, lo, hi });
      }
    }
    for (const list of Map.groupBy(ends, (p) => p.side).values()) {
      list.sort((p, q) => p.at - q.at);
      for (let i = 1; i < list.length; i++) {
        list[i].at = Math.max(list[i].at, list[i - 1].at + (list[i - 1].width + list[i].width) / 2 + 16);
      }
      // if that ran past the far corner, shift the whole row back
      const over = list[list.length - 1].at - list[list.length - 1].hi;
      if (over > 0) for (const p of list) p.at = Math.max(p.lo, p.at - over);
    }
    for (const p of ends) ports.add(p.id);
    return ends.map(({ id, side, at }) => ({ id, side, at }));
  };

  const shapes = [];
  for (const n of obstacles(model)) {
    const s = { id: n.id, x: n.x, y: n.y, w: n.w, h: n.h, outline: outline(n), ports: [] };
    if (n.shape === 'diamond') {
      // Diamonds connect at their four corners. With at most four connections each one gets
      // its own corner, so the branches of a decision never share one.
      const uses = links.filter((e) => e.from === n.id || e.to === n.id).length +
        model.notes.filter((o) => o.attach === n.id).length;
      Object.assign(s, { diamond: true, exclusive: uses <= 4 });
    } else if (n.kind === 'node' && n.shape !== 'person') {
      // bundles from a level neighbour run straight in
      s.ports = sidePorts(n);
      // a plain box may also be left at 45 degrees from a corner; a through node's
      // lines are joined inside it, so they meet its sides square
      if (corners && n.shape === 'box' && !n.through) s.corners = true;
    } else if (n.shape === 'person') s.labelled = 2; // (render.mjs puts its name below, if that is free)
    shapes.push(s);
  }
  for (const c of containers.values()) {
    const children = [...model.items.values()].filter((n) => n.group === c.id).map((n) => n.id)
      .concat(model.groups.filter((g) => g.parent === c.id && containers.has(g.id)).map((g) => g.id));
    const u = usable(c, 0);
    const sides = { 0: [u.y0, u.y1], 2: [u.x0, u.x1], 4: [u.y0, u.y1], 6: [u.top, u.x1] };
    shapes.push({ ...c, container: true, outline: outline(c), ports: sidePorts(c), children, sides });
  }

  const edgeEnd = (e, key) => {
    const id = `${e.id} ${key}`;
    if (ports.has(id)) return { shape: e[key], port: id };
    return { shape: e[key], toward: toward(e, key) };
  };
  const conns = [];
  const jobs = links.map((e) => {
    const stops = [edgeEnd(e, 'from'), ...e.via.map((point) => ({ point })), edgeEnd(e, 'to')];
    const first = conns.length;
    for (let i = 0; i < stops.length - 1; i++) conns.push({ from: stops[i], to: stops[i + 1], width: e.width, both: !!e.back, round: round.has(e) });
    return { e, first, count: stops.length - 1 };
  });
  const notes = model.notes.filter((n) => n.attach).map((n) => {
    const at = model.items.get(n.attach);
    conns.push({ from: { shape: n.id, toward: { x: at.x, y: at.y } }, to: { shape: n.attach, toward: { x: n.x, y: n.y } }, width: NOTE_LINK, apart: true });
    return { note: n, index: conns.length - 1 };
  });

  const routes = router({ shapes, conns }, octilinear ? { directions: 8, share: model.routing.pull / 100 } : { directions: 4, share: DEFAULT_ROUTING.pull / 100 });

  // Join each link's pieces (a `via` point ends one and starts the next), and clip the ends.
  for (const { e, first, count } of jobs) {
    const pts = routes.slice(first, first + count).flatMap(({ path }, i) => {
      // two `via` points in line: the author asked for a straight piece
      const ends = [path[0], path[path.length - 1]];
      const piece = i > 0 && i < count - 1 && inLine(...ends, octilinear) ? ends : path;
      return i ? piece.slice(1) : piece;
    });
    const path = clip(simplify(pts), shapeOf(e.from), shapeOf(e.to));
    // ends on one point (boxes pinned on top of each other): a path of no length, still two points
    if (path.length === 1) path.push({ ...path[0] });
    e.edge.path = path;
    if (e.back) e.back.path = path.map((p) => ({ ...p })).reverse();
  }
  model.noteLinks = notes.map(({ note, index }) => {
    const cut = clip(routes[index].path, note, model.items.get(note.attach));
    if (cut.length === 1) cut.push({ ...cut[0] });
    return { from: note.id, to: note.attach, path: cut };
  });
  return model;
}

const inLine = (a, b, octilinear) => Math.abs(a.x - b.x) < 0.5 || Math.abs(a.y - b.y) < 0.5 ||
  (octilinear && Math.abs(Math.abs(a.x - b.x) - Math.abs(a.y - b.y)) < 0.5);

// Drop repeated points and the middle one of three in line, at any angle.
function simplify(pts) {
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
    out.push(p);
  }
  return out;
}
