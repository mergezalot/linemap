// Lines, as drawn, run from box to box: they start and end at their boxes, pass by their `via`
// points, and go straight across where two boxes are close together.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseFlow, layout, SPLINES } from '../index.mjs';
import { rectOf } from '../src/model.mjs';

const draw = (body, options) => layout(parseFlow(`digraph g { subgraph lines { A B C D E F } ${body} }`), options);
const toRect = (p, r) => Math.hypot(Math.max(r.x0 - p.x, 0, p.x - r.x1), Math.max(r.y0 - p.y, 0, p.y - r.y1));
const toPath = (p, pts) => Math.min(...pts.slice(1).map((b, i) => {
  const a = pts[i], dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy;
  const t = l2 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2)) : 0;
  return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
}));
// every line of every edge between two boxes meets both, and passes within `near` px of its `via` points
function checkEnds(m, name, near = 20) {
  for (const e of m.edges) {
    for (const [line, { pts }] of e.lanes) {
      assert.ok(toRect(pts[0], rectOf(m.items.get(e.from))) < 6, `${name}: ${line.id} on ${e.id} starts away from ${e.from}`);
      assert.ok(toRect(pts.at(-1), rectOf(m.items.get(e.to))) < 6, `${name}: ${line.id} on ${e.id} ends away from ${e.to}`);
      for (const v of e.via) assert.ok(toPath(v, pts) < near, `${name}: ${line.id} on ${e.id} misses its via ${v.x},${v.y} by ${toPath(v, pts).toFixed(0)} px`);
    }
  }
}

test('a line with a via point off its way reaches its box, also where another shares its corridor', () => {
  for (const splines of SPLINES) {
    for (const via of ['200,-200', '300,-200', '850,0', '300,500', '-250,200']) {
      checkEnds(draw(`a [pos="0,0"]  b [pos="600,300"]  c [pos="600,0"]
        a -> b [lines=A, via="${via}"]  a -> c [lines=B]`, { splines }), `${splines} via ${via}`);
    }
  }
});

test('lines that leave a box at a corner start under it, also beside others and at a low box', () => {
  const options = { splines: 'octilinear', pull: 50, exits: 'octilinear' };
  for (const height of [0.3, 0.5, 0.75]) {
    for (const [x, y] of [[300, 220], [-340, 240], [600, 520]]) {
      // two bundles that go the same way, and so may share their way out of a
      for (const [b, c] of [['A,B,C,D', 'E'], ['A,B,C', 'D,E,F']]) {
        checkEnds(draw(`a [pos="0,0", width=1.8, height=${height}]  b [pos="${x},${y}"]  c [pos="${2 * x},${2 * y + 150}"]
          a -> b [lines="${b}"]  a -> c [lines="${c}"]`, options), `height ${height}, to ${x},${y}`);
      }
    }
  }
});

test('an edge to a container leaves routes on the far side of it alone', () => {
  const far = (edge) => draw(`subgraph cluster_c { label="C"; a [pos="400,300"]; b [pos="400,900"] }
    x [pos="1200,600"]  p [pos="-300,420"]  q [pos="-300,850"]  r [pos="-900,600"]
    ${edge}  p -> r [lines=D]`, { splines: 'ortho' }).edges.find((e) => e.to === 'r').path;
  assert.deepEqual(far('x -> cluster_c [lines="A,B,C"]'), far(''));
});

test('boxes close together are joined straight across the gap, however wide the bundle', () => {
  const straight = (dot, splines, name) => {
    for (const e of draw(dot, { splines }).edges) assert.equal(e.path.length, 2, `${name}, ${splines}: ${e.id} runs ${e.path.map((p) => `${p.x},${p.y}`).join(' ')}`);
  };
  for (const splines of SPLINES) {
    for (const gap of [0, 5, 12, 20, 40, 60]) {
      for (const lines of ['A', 'A,B,C', 'A,B,C,D,E,F']) {
        const off = gap < 60 ? 20 : 0; // (with more room, boxes that are not level may be joined at a slant)
        const boxes = `a [pos="0,0", width=2.5, height=2]  b [pos="${180 + gap},${off}", width=2.5, height=2]  c [pos="${off},${144 + gap}", width=2.5, height=2]`;
        straight(`${boxes} a -> b [lines="${lines}"]  a -> c [lines="${lines}"]`, splines, `gap ${gap}, ${lines}`);
      }
    }
    straight('a [pos="0,0", width=2.5, height=2]  b [pos="230,0", width=2.5, height=2]  a -> b [lines="A,B"]  b -> a [lines=C]', splines, 'there and back');
    straight('a [pos="0,0", width=2.5, height=2]  d [shape=diamond, pos="230,0", width=2.5, height=2]  a -> d [lines="A,B"]', splines, 'to a diamond');
  }
});

test("a note's link keeps off the lines that go its way", () => {
  for (const [splines, edge] of SPLINES.flatMap((x) => [[x, 'b -> a [lines=C]'], [x, 'c -> a [lines="A,B,C"]']])) {
    const m = draw(`a [pos="0,0"]  b [pos="460,360"]  c [pos="460,720"]  d [pos="0,360"]
      n [shape=note, label="a note", pos="250,180"]  ${edge}  a -> n`, { splines });
    const [{ path }] = m.noteLinks;
    for (const e of m.edges) {
      for (const [line, { pts }] of e.lanes) {
        let under = 0; // px of the link that lie under this line
        path.slice(1).forEach((b, i) => {
          const a = path[i], L = Math.hypot(b.x - a.x, b.y - a.y);
          for (let t = 0.5; t < L; t++) if (toPath({ x: a.x + (b.x - a.x) * t / L, y: a.y + (b.y - a.y) * t / L }, pts) < 4) under++;
        });
        assert.ok(under < 20, `${splines}: ${under} px of the link lie under ${line.id} on ${e.id}`);
      }
    }
  }
});

test('a line that comes back to its own way keeps to its via points, and never doubles back', () => {
  const maps = {
    ortho: `a [pos="0,0"]  b [pos="480,0"]  c [pos="960,0"]  d [pos="0,420"]  e [pos="480,420"]
      d -> c [lines=D, via="1188,-74 199,632"]  c -> a [lines="B,C,D", via="1187,173"]`,
    octilinear: `b [pos="480,0"]  e [pos="480,420"]  f [pos="960,420"]
      e -> b [lines=A, via="860,219"]  f -> b [lines="A,B"]`,
  };
  for (const [name, dot] of Object.entries(maps)) {
    for (const splines of SPLINES) {
      const m = draw(dot, { splines });
      checkEnds(m, `${name} map, ${splines}`, 30); // (four lines wide)
      for (const e of m.edges) {
        e.path.slice(2).forEach((c, i) => {
          const [a, b] = [e.path[i], e.path[i + 1]], u = [b.x - a.x, b.y - a.y], w = [c.x - b.x, c.y - b.y];
          const cos = (u[0] * w[0] + u[1] * w[1]) / (Math.hypot(...u) * Math.hypot(...w));
          assert.ok(cos > -0.99, `${name} map, ${splines}: ${e.id} doubles back at ${b.x},${b.y}`);
        });
      }
    }
  }
});
