// The network of corridors (src/net.mjs): routes that lie on one another are one seg there, each
// edge's route runs along its segs from its start to its end, and the drawing has one bundle per seg.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseFlow, layout, render } from '../index.mjs';
import { network } from '../src/net.mjs';

const P = (x, y) => ({ x, y });
// a model of just the edges given, with their paths
const net = (edges) => {
  const lines = new Map();
  const model = {
    edges: edges.map(([from, to, ls, path], k) => ({
      id: `${from}->${to}`, from, to, path,
      lines: ls.map((id) => (lines.has(id) ? lines.get(id) : lines.set(id, { id, index: lines.size }).get(id))),
      k,
    })),
  };
  return network(model).net && model;
};
// the points an edge passes along its route, seg by seg
const walk = (e) => e.route.flatMap(({ seg, forward }, i) => {
  const pts = forward ? seg.path : [...seg.path].reverse();
  return i ? pts.slice(1) : pts;
});
const same = (a, b) => a.length === b.length && a.every((p, i) => Math.abs(p.x - b[i].x) < 0.01 && Math.abs(p.y - b[i].y) < 0.01);

test('two routes that share a stretch are one seg there, and part at junctions', () => {
  // a -> c and b -> d run together from (100,0) to (300,0)
  const m = net([
    ['a', 'c', ['A'], [P(0, 0), P(400, 0)]],
    ['b', 'd', ['B'], [P(100, -100), P(100, 0), P(300, 0), P(300, 100)]],
  ]);
  const { segs, nodes } = m.net;
  assert.equal(segs.length, 5);
  const shared = segs.filter((s) => s.edges.length === 2);
  assert.equal(shared.length, 1);
  assert.deepEqual(shared[0].lines.map((l) => l.id), ['A', 'B']);
  assert.ok(same(shared[0].path, [P(100, 0), P(300, 0)]));
  assert.equal(nodes.size, 2);
  for (const n of nodes.values()) assert.ok(n.junction && n.id.startsWith('#j'));
  for (const e of m.edges) {
    assert.equal(e.route.length, 3);
    assert.equal(e.route[0].seg[e.route[0].forward ? 'from' : 'to'], e.from);
    assert.equal(e.route.at(-1).seg[e.route.at(-1).forward ? 'to' : 'from'], e.to);
    assert.ok(same(walk(e), e.path.length === 2 ? [P(0, 0), P(100, 0), P(300, 0), P(400, 0)] : e.path));
  }
});

test('routes that run the other way along a corridor share it too', () => {
  const m = net([
    ['a', 'b', ['A'], [P(0, 0), P(300, 0)]],
    ['b', 'a', ['B'], [P(300, 0), P(0, 0)]],
  ]);
  assert.equal(m.net.segs.length, 1);
  const [sg] = m.net.segs;
  assert.deepEqual(sg.edges.map((u) => u.forward), [true, false]);
  assert.equal(sg.from, 'a');
  assert.deepEqual(m.edges.map((e) => e.route.map((r) => r.forward)), [[true], [false]]);
});

test('routes that share nothing are a seg each, from box to box', () => {
  const m = net([
    ['a', 'b', ['A'], [P(0, 0), P(0, 100), P(200, 100)]],
    ['c', 'd', ['B'], [P(50, 50), P(300, 50)]],
  ]);
  assert.equal(m.net.segs.length, 2);
  assert.equal(m.net.nodes.size, 0);
  for (const e of m.edges) {
    assert.equal(e.route.length, 1);
    assert.deepEqual([e.route[0].seg.from, e.route[0].seg.to], [e.from, e.to]);
  }
});

test('an edge that ends on another route splits it there, at a box', () => {
  // a -> c passes b, where a -> b ends
  const m = net([
    ['a', 'c', ['A'], [P(0, 0), P(400, 0)]],
    ['a', 'b', ['B'], [P(0, 0), P(200, 0)]],
  ]);
  assert.equal(m.net.segs.length, 2);
  assert.equal(m.net.nodes.size, 0);
  assert.deepEqual(m.edges[0].route.map((r) => [r.seg.from, r.seg.to]), [['a', 'b'], ['b', 'c']]);
});

test('octilinear: lines that share a corridor are drawn as one bundle, with junctions', () => {
  const text = `digraph g { splines=octilinear  subgraph lines { A B C }
    a [pos="0,0"]  b [pos="1600,0"]  c [pos="1600,300"]  d [pos="1600,-300"]
    a -> b [lines=A]  a -> c [lines=B]  a -> d [lines=C] }`;
  const model = layout(parseFlow(text));
  const wide = model.net.segs.filter((s) => s.lines.length > 1);
  assert.ok(wide.length, 'some corridor carries more than one line');
  const svg = render(model);
  const groups = [...svg.matchAll(/<g class="edge" data-seg="([^"]+)"([^>]*)>/g)];
  assert.equal(groups.length, model.net.segs.filter((s) => !s.inner).length);
  // a seg of several edges names none; one of a single edge names its ends
  for (const [, id, rest] of groups) {
    const sg = model.net.segs.find((s) => s.id === id);
    assert.equal(/data-from=/.test(rest), sg.edges.length === 1, id);
  }
  assert.ok(/<g class="lm-junction"/.test(svg));
});
