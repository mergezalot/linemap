// The committed drawings are what the code draws today: each example renders to exactly its SVG.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseFlow, layout, render } from '../index.mjs';
import { exampleFlows, readFlow } from '../../../scripts/flows.mjs';

for (const dot of exampleFlows()) {
  test(dot, () => {
    const svg = render(layout(parseFlow(readFlow(dot))));
    const committed = readFlow(dot.replace(/\.dot$/, '.svg'));
    assert.ok(svg === committed,
      `${dot} no longer renders to its committed SVG. Run \`pnpm example\` and look at the result; commit it if it looks right.`);
  });
}
