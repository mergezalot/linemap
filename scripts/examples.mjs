// Redraws every committed picture: examples/*.dot and docs/pipeline.dot to SVG (pnpm example).
// CI checks them against git.
import { execFileSync } from 'node:child_process';
import { exampleFlows, ROOT } from './flows.mjs';

for (const dot of exampleFlows()) {
  execFileSync(process.execPath, ['packages/cli/cli.mjs', 'export', dot], { cwd: ROOT, stdio: 'inherit' });
}
