// Scenarios: read from `subgraph scenarios`, drawn nowhere, kept valid by edits.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { editDot, layout, parseFlow, render, statementsOf } from '../index.mjs';

const SCENARIOS = `
  subgraph scenarios {
    // what can go wrong
    subgraph lost {
      label = "A letter gets lost"
      description = "It happens.\\nMostly on Mondays."
      lines = "A B"
      nodes = "desk hint cluster_x"
    }
    subgraph quiet { nodes = "desk" }
  }`;
const flow = (scenarios) => `digraph g {
  desk [label="Desk"]
  subgraph cluster_x { label = "X"; box }
  hint [shape=note, label="Mind the gap"]
  desk -> hint
  subgraph lines {
    subgraph A { desk -> box }
    subgraph B { desk -> out }
  }${scenarios}
}
`;
const FLOW = flow(SCENARIOS);

test('a scenario has a label, a description, lines, and nodes, notes and containers', () => {
  assert.deepEqual(parseFlow(FLOW).scenarios, [
    { id: 'lost', label: 'A letter gets lost', description: 'It happens.\nMostly on Mondays.', lines: ['A', 'B'], nodes: ['desk', 'hint', 'cluster_x'] },
    { id: 'quiet', label: 'quiet', description: '', lines: [], nodes: ['desk'] },
  ]);
  assert.deepEqual(parseFlow(flow('')).scenarios, []);
});

test('they are no mention of a node, wherever they are written, and draw nothing', () => {
  const svg = (text) => render(layout(parseFlow(text)));
  assert.equal(svg(FLOW), svg(flow('')));
  const first = flow('').replace('digraph g {', `digraph g {${SCENARIOS}`);
  assert.equal(svg(first), svg(flow('')));
});

test('notes left out of the layout stay in their scenario', () => {
  assert.deepEqual(layout(parseFlow(FLOW), { notes: 'hide' }).scenarios[0].nodes, ['desk', 'hint', 'cluster_x']);
});

test('statementsOf names each scenario with its lines', () => {
  const st = statementsOf(FLOW).filter((s) => s.kind === 'scenario');
  assert.deepEqual(st.map((s) => [s.id, s.line, s.endLine]), [['lost', 12, 17], ['quiet', 18, 18]]);
  assert.equal(FLOW.slice(st[1].start, st[1].end), 'subgraph quiet { nodes = "desk" }');
});

const edit = (op, text = FLOW) => {
  const out = editDot(text, op);
  return { out, nodes: parseFlow(out).scenarios.map((s) => s.nodes) };
};

test('a node removed goes from the scenarios that name it; a list left empty goes', () => {
  const { out, nodes } = edit({ op: 'removeNode', id: 'desk' });
  assert.deepEqual(nodes, [['hint', 'cluster_x'], []]);
  assert.match(out, /^ {6}nodes = "hint cluster_x"$/m);
  assert.match(out, /subgraph quiet \{\s*\}/);
  assert.match(out, /\/\/ what can go wrong/);
});

test('a list on several lines is read as one', () => {
  const long = FLOW.replace('"desk hint cluster_x"', '"desk \\\n        hint \\\n        cluster_x"');
  assert.deepEqual(parseFlow(long).scenarios[0].nodes, ['desk', 'hint', 'cluster_x']);
  assert.deepEqual(edit({ op: 'removeNode', id: 'hint' }, long).nodes[0], ['desk', 'cluster_x']);
});

test('so does a container ungrouped, and all that goes with a container', () => {
  assert.deepEqual(edit({ op: 'removeGroup', id: 'cluster_x' }).nodes, [['desk', 'hint'], ['desk']]);
  const both = FLOW.replace('nodes = "desk hint cluster_x"', 'nodes = "box, cluster_x, desk"');
  assert.deepEqual(edit({ op: 'removeGroup', id: 'cluster_x', deep: true }, both).nodes, [['desk'], ['desk']]);
});

test('other edits leave them as written, and never write into them', () => {
  for (const op of [
    { op: 'pos', id: 'desk', x: 10, y: 20 }, { op: 'label', id: 'desk', text: 'Counter' },
    { op: 'addNode', id: 'n', label: 'N', x: 0, y: 0 }, { op: 'addEdge', from: 'box', to: 'out', lines: ['A'] },
    { op: 'group', id: 'y', label: 'Y', ids: ['desk'] }, { op: 'moveTo', ids: ['desk'], group: 'cluster_x' },
  ]) {
    const { out } = edit(op);
    assert.ok(out.includes(SCENARIOS), op.op);
    assert.notEqual(out, FLOW, op.op);
  }
});
