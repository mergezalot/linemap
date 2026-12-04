// The repo's example flows, for its scripts, its tests and the studio's build (all run in the
// repo; nothing a package publishes imports this file):
//   exampleFlows()   examples/*.dot by name, then docs/pipeline.dot (the README's), as paths
//                    relative to the repo root; only those that are there
//   readFlow(rel)    the text of a flow (or any file) by its path from the repo root
//   repoPath(rel)    a path from the repo root, absolute
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const repoPath = (...rel) => path.join(ROOT, ...rel);

export function exampleFlows() {
  let files = [];
  try {
    files = fs.readdirSync(repoPath('examples')).filter((f) => f.endsWith('.dot')).sort().map((f) => `examples/${f}`);
  } catch { /* no examples/ */ }
  if (fs.existsSync(repoPath('docs', 'pipeline.dot'))) files.push('docs/pipeline.dot');
  return files;
}

export const readFlow = (rel) => fs.readFileSync(repoPath(rel), 'utf8');
