// Builds the extension into dist/: extension.cjs (the extension with @linemap/core bundled in, so
// the package needs no node_modules), studio.html (the studio page, built first if it is not)
// and logo.svg (the preview tab's icon).
//   node build.mjs            (pnpm --filter linemap build)
//   node build.mjs --dev      (what F5 runs: readable, with a source map, and the studio rebuilt)
// `pnpm --filter linemap package` builds and then packs linemap-<version>.vsix with vsce.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const here = path.dirname(fileURLToPath(import.meta.url));
const dist = path.join(here, 'dist');
const repo = path.join(here, '..', '..');
const studioPage = path.join(repo, 'packages', 'studio', 'dist', 'linemap.html');

export async function build({ dev = false } = {}) {
  fs.rmSync(dist, { recursive: true, force: true });
  fs.mkdirSync(dist, { recursive: true });
  await esbuild.build({
    entryPoints: [path.join(here, 'src', 'extension.mjs')],
    outfile: path.join(dist, 'extension.cjs'),
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node20', // VS Code 1.90's
    external: ['vscode'],
    minify: !dev,
    sourcemap: dev,
    // MSAGL's license texts travel with its code as a /*! */ comment
    legalComments: 'inline',
    logLevel: 'warning',
  });
  if (dev || !fs.existsSync(studioPage)) {
    const { build: buildStudio } = await import('../studio/build.mjs');
    await buildStudio();
  }
  fs.copyFileSync(studioPage, path.join(dist, 'studio.html'));
  fs.copyFileSync(path.join(repo, 'docs', 'logo.svg'), path.join(dist, 'logo.svg'));
  fs.copyFileSync(path.join(repo, 'LICENSE'), path.join(here, 'LICENSE'));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await build({ dev: process.argv.includes('--dev') });
  const kib = (f) => Math.round(fs.statSync(path.join(dist, f)).size / 1024);
  console.log(`wrote dist/extension.cjs (${kib('extension.cjs')} KiB), dist/studio.html (${kib('studio.html')} KiB)`);
}
