// Redraws every committed picture: examples/*.dot and docs/pipeline.dot to SVG, and the README's
// screenshot of the studio (docs/studio.png, the postal example with the Parcel line pinned).
//   pnpm example               all of them
//   pnpm example --svg-only    the SVGs only: no browser needed (CI checks these against git)
// The screenshot needs `pnpm --filter @linemap/studio exec playwright install chromium` once.
import { execFileSync } from 'node:child_process';
import { exampleFlows, ROOT } from './flows.mjs';

const run = (...args) => execFileSync(process.execPath, args, { cwd: ROOT, stdio: 'inherit' });

for (const dot of exampleFlows()) run('packages/cli/cli.mjs', 'export', dot);

if (!process.argv.includes('--svg-only')) {
  run('packages/studio/screenshot.mjs', 'examples/postal.dot', 'docs/studio.png', '--line', 'C');
}
