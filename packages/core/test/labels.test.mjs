// Edge labels (src/labels.mjs): beside their own lines, near the start of the edge, covering no box,
// line or other label.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseFlow, layout } from '../index.mjs';
import { exampleFlows, readFlow } from '../../../scripts/flows.mjs';
import { STYLE, edgeLabelSize, rectOf, obstacles } from '../src/model.mjs';
import { overlaps, segHitsRect, dist } from '../src/geom.mjs';

const pill = (e) => { const { w, h } = edgeLabelSize(e.label); return rectOf({ ...e.labelAt, w, h }); };
const lanes = (e) => [...e.lanes.values()].flatMap(({ pts }) => pts.slice(1).map((b, i) => [pts[i], b]));
const grown = (r, by) => ({ x0: r.x0 - by, y0: r.y0 - by, x1: r.x1 + by, y1: r.y1 + by });
// from a rectangle to a horizontal, vertical or slanted piece of line, sampled
const gap = (r, [a, b]) => {
  let best = Infinity;
  for (let k = 0; k <= 200; k++) {
    const p = { x: a.x + (b.x - a.x) * k / 200, y: a.y + (b.y - a.y) * k / 200 };
    best = Math.min(best, dist(p, { x: Math.max(r.x0, Math.min(r.x1, p.x)), y: Math.max(r.y0, Math.min(r.y1, p.y)) }));
  }
  return best;
};

for (const dot of exampleFlows()) {
  const model = layout(parseFlow(readFlow(dot)));
  const labelled = model.edges.filter((e) => e.label);
  if (!labelled.length) continue;
  test(`${dot}: labels cover no box, line or other label`, () => {
    for (const e of labelled) {
      const r = pill(e);
      for (const n of obstacles(model)) assert.ok(!overlaps(r, rectOf(n)), `${e.label} is on ${n.id}`);
      for (const o of labelled) if (o !== e) assert.ok(!overlaps(r, pill(o)), `${e.label} is on ${o.label}`);
      for (const o of model.edges) {
        for (const [a, b] of lanes(o)) assert.ok(!segHitsRect(a, b, grown(r, STYLE.linePitch / 2)), `${e.label} is on ${o.id}`);
      }
    }
  });
  test(`${dot}: each label is beside its own lines`, () => {
    for (const e of labelled) {
      const own = Math.min(...lanes(e).map((l) => gap(pill(e), l)));
      assert.ok(own < STYLE.linePitch + 8, `${e.label} is ${own.toFixed(0)} px from its line`);
    }
  });
}

const draw = (body, options) => layout(parseFlow(`digraph g { subgraph lines { A B C } ${body} }`), options);

test('a label is near the start of its edge', () => {
  for (const splines of ['ortho', 'octilinear']) {
    const [e] = draw('a [pos="0,0"]  b [pos="1500,0"]  a -> b [lines=A, label="Yes"]', { splines }).edges;
    assert.ok(pill(e).x0 - e.path[0].x < 20 && pill(e).x0 > e.path[0].x, JSON.stringify(e.labelAt));
  }
});

test('a label goes on along its edge where its start is taken', () => {
  const [e] = draw(`a [pos="0,0"]  b [pos="1500,0"]  a -> b [lines=A, label="Yes"]
    n [shape=note, label="in the way", pos="190,-50"]  o [shape=note, label="and here", pos="190,50"]`).edges;
  assert.ok(e.labelAt.x > 190, JSON.stringify(e.labelAt));
});

test('a label too long for a short edge is still placed, on no other label', () => {
  const m = draw(`a [pos="0,0"]  b [pos="190,0"]  c [pos="0,120"]
    a -> b [lines=A, label="much longer than its edge"]  a -> c [lines=B, label="this one too, by far"]`);
  const [p, q] = m.edges.map(pill);
  assert.ok(!overlaps(p, q));
});

test('the labels of edges both ways are each beside their own line', () => {
  for (const splines of ['ortho', 'octilinear']) {
    const m = draw('a [pos="0,0"]  b [pos="900,0"]  a -> b [lines="A B", label="ask"]  b -> a [lines=C, label="answer"]', { splines });
    const [ask, answer] = m.edges;
    const from = (e, o) => Math.min(...lanes(o).map((l) => gap(pill(e), l)));
    assert.ok(from(ask, ask) < from(ask, answer), JSON.stringify(ask.labelAt));
    assert.ok(from(answer, answer) < from(answer, ask), JSON.stringify(answer.labelAt));
  }
});
