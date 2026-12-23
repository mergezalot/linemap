// The order of the lines in each bundle (src/order.mjs): lines take the side of the bundle they
// leave it on, so they do not cross where they part; lines that must cross do so once.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseFlow, layout } from '../index.mjs';

// Each line through a node joins the lane it arrives on to the lane it leaves on; two such chords
// cross if their ends alternate round the node.
function crossings(model) {
  let total = 0;
  for (const n of model.nodes) {
    const ang = (p) => Math.atan2(p.y - n.y, p.x - n.x);
    const chords = [];
    for (const a of model.edges.filter((e) => e.to === n.id)) {
      for (const s of a.strands) {
        for (const b of model.edges.filter((e) => e.from === n.id)) {
          const t = b.strands.find((x) => x.line === s.line);
          if (t) chords.push([ang(s.end.p), ang(t.start.p)]);
        }
      }
    }
    for (let i = 0; i < chords.length; i++) {
      const lo = Math.min(...chords[i]), hi = Math.max(...chords[i]);
      for (const [x, y] of chords.slice(i + 1)) if ((x > lo && x < hi) !== (y > lo && y < hi)) total++;
    }
  }
  return total;
}
const lanes = (model, id) => model.edges.find((e) => e.id === id).strands.map((s) => s.line.id);

for (const splines of ['ortho', 'octilinear']) {
  test(`${splines}: lines part to the sides they leave on, whatever the subgraph's order`, () => {
    // A is first in the subgraph, but turns off to the south (the right of travel, going east)
    const model = layout(parseFlow(`digraph g {
      subgraph lines { A B }
      s [pos="0,0"]  m [pos="400,0"]  n [pos="800,-300"]  so [pos="800,300"]
      s -> m [lines="A,B"]  m -> so [lines=A]  m -> n [lines=B]
    }`), { splines });
    assert.deepEqual(lanes(model, 's->m'), ['B', 'A']);
    assert.equal(crossings(model), 0);
  });

  test(`${splines}: a line that comes in from one side of a merge keeps to that side`, () => {
    // B comes from the north only, A from both: B goes on the left (north) of A
    const model = layout(parseFlow(`digraph g {
      subgraph lines { A B }
      n [pos="0,-300"]  so [pos="0,300"]  m [pos="400,0"]  e [pos="800,0"]
      n -> m [lines="A,B"]  so -> m [lines=A]  m -> e [lines="A,B"]
    }`), { splines });
    assert.deepEqual(lanes(model, 'm->e'), ['B', 'A']);
  });

  test(`${splines}: two lines that must swap sides cross once, not at every box`, () => {
    // A comes in from the north and leaves to the south, B the other way round, along a chain of
    // three bundles: one crossing is needed, at one end
    const model = layout(parseFlow(`digraph g {
      subgraph lines { A B }
      an [pos="0,-300"]  bs [pos="0,300"]
      p [pos="300,0"]  q [pos="700,0"]  r [pos="1100,0"]
      as [pos="1400,300"]  bn [pos="1400,-300"]
      an -> p [lines=A]  bs -> p [lines=B]
      p -> q [lines="A,B"]  q -> r [lines="A,B"]
      r -> as [lines=A]  r -> bn [lines=B]
    }`), { splines });
    assert.equal(crossings(model), 1);
    assert.deepEqual(lanes(model, 'p->q'), lanes(model, 'q->r'));
  });
}
