// The command line as a user meets it: exit codes, one-line errors, help and version.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFlow, repoPath } from '../../../scripts/flows.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const cli = path.join(here, '..', 'cli.mjs');
const pipeline = repoPath('docs', 'pipeline.dot');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'linemap-cli-'));
const out = path.join(tmp, 'out.svg');

const run = (...args) => {
  const r = spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', env: { ...process.env, LINEMAP_DEBUG: '' } });
  return { code: r.status, out: r.stdout, err: r.stderr };
};
const usageError = (r, problem) => {
  assert.equal(r.code, 2);
  assert.match(r.err, problem);
  assert.equal(r.err.trim().split('\n').length, 1, 'one line, no usage');
};

const html = path.join(tmp, 'out.html');
const examples = (...names) => names.map((n) => repoPath('examples', n));
// the flows baked into a studio page
const bakedFlows = (file) => JSON.parse(fs.readFileSync(file, 'utf8').match(/<script type="application\/json" id="linemap-flows">(.*?)<\/script>/s)[1]);

test('export writes the SVG', () => {
  const r = run('export', pipeline, '-o', out);
  assert.equal(r.code, 0, r.err);
  assert.match(r.err, /wrote .*out\.svg: \d+ nodes/);
  assert.match(fs.readFileSync(out, 'utf8'), /^<svg /);
});

test('a missing file is one line with its path', () => {
  const r = run('export', path.join(tmp, 'nope.dot'), '-o', out);
  assert.equal(r.code, 1);
  assert.equal(r.err, `linemap: ${path.join(tmp, 'nope.dot')}: no such file\n`);
});

test('a syntax error is one line with line and column, no stack', () => {
  const bad = path.join(tmp, 'bad.dot');
  fs.writeFileSync(bad, 'digraph g {\n  a -> \n}\n');
  const r = run('export', bad, '-o', out);
  assert.equal(r.code, 1);
  assert.match(r.err, new RegExp(`^linemap: ${bad.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}:3:1: Expected .*\n$`));
  assert.doesNotMatch(r.err, /\n\s+at /);
});

test('an error from the model is one line', () => {
  const bad = path.join(tmp, 'colour.dot');
  fs.writeFileSync(bad, 'digraph g { subgraph lines { A [color=red] } a }');
  const r = run('export', bad, '-o', out);
  assert.equal(r.code, 1);
  assert.equal(r.err, 'linemap: line A: color: expected a colour like #1565c0, got "red"\n');
});

test('--notes hide leaves the notes out, --notes show draws them', () => {
  const r = run('export', pipeline, '-o', out, '--notes', 'hide');
  assert.equal(r.code, 0, r.err);
  assert.match(r.err, /1 notes left out,/);
  const svg = fs.readFileSync(out, 'utf8');
  assert.doesNotMatch(svg, /class="(note|lm-note)/);
  assert.match(svg, /class="node/);
  assert.match(run('export', pipeline, '-o', out, '--notes', 'show').err, /1 notes,/);
  assert.match(fs.readFileSync(out, 'utf8'), /<g class="note"/);
});

test('--labels hide leaves out the labels on the lines and moves nothing', () => {
  const flow = path.join(tmp, 'labelled.dot');
  fs.writeFileSync(flow, 'digraph g { subgraph lines { A } a -> b [lines=A, label="Yes"] }');
  const draw = (...args) => { const r = run('export', flow, '-o', out, ...args); assert.equal(r.code, 0, r.err); return fs.readFileSync(out, 'utf8'); };
  const shown = draw(), hidden = draw('--labels', 'hide');
  assert.match(shown, /<g class="lm-edge-label-group">/);
  assert.equal(draw('--labels', 'show'), shown);
  assert.equal(hidden, shown.replace(/<g class="lm-edge-label-group">.*?<\/g>\n/gs, ''));
});

test('--splines octilinear (with any routing) routes at 45 degrees too, --splines ortho at right angles only', () => {
  const flow = path.join(tmp, 'diagonal.dot');
  fs.writeFileSync(flow, 'digraph g { subgraph lines { A } a [pos="0,0"]  b [pos="600,600"]  a -> b [lines=A] }');
  // the points of the bundle's casing (M, L and the ends of arcs), in order: a straight piece (to an L) at 45 degrees?
  const diagonal = () => {
    const d = /<path d="([^"]*)" class="lm-casing"/.exec(fs.readFileSync(out, 'utf8'))[1];
    const pts = [...d.matchAll(/([ML]|A\S+ \S+ \S+ \S+ )(-?[\d.]+),(-?[\d.]+)/g)].map((m) => [Number(m[2]), Number(m[3]), m[1]]);
    return pts.some(([x, y, cmd], i) => i && cmd === 'L' && Math.abs(x - pts[i - 1][0]) > 50 && Math.abs(Math.abs(x - pts[i - 1][0]) - Math.abs(y - pts[i - 1][1])) < 1);
  };
  assert.equal(run('export', flow, '-o', out, '--splines', 'octilinear').code, 0);
  assert.ok(diagonal());
  assert.equal(run('export', flow, '-o', out, '--splines', 'octilinear', '--pull', '50', '--exits', 'octilinear').code, 0);
  assert.ok(diagonal());
  assert.equal(run('export', flow, '-o', out, '--splines', 'octilinear', '--pull', '25%', '--exits', 'ortho').code, 0);
  assert.ok(diagonal());
  assert.equal(run('export', flow, '-o', out, '--splines', 'ortho').code, 0);
  assert.ok(!diagonal());
});

test('an unknown flag is wrong usage', () => usageError(run('export', pipeline, '-o', out, '--bogus'), /Unknown option '--bogus'/));
test('an unknown notes mode is wrong usage', () => usageError(run('export', pipeline, '-o', out, '--notes', 'icon'), /unknown notes mode "icon" \(known: show, hide\)/));
test('--labels other than show or hide is wrong usage', () => usageError(run('export', pipeline, '-o', out, '--labels', 'off'), /--labels must be show or hide, got "off"/));
test('an unknown splines kind is wrong usage', () => usageError(run('export', pipeline, '-o', out, '--splines', 'curved'), /unknown splines "curved" \(known: ortho, octilinear\)/));
test('a pull out of range is wrong usage', () => usageError(run('export', pipeline, '-o', out, '--pull', '80'), /--pull must be a number from 0 to 50, got "80"/));
test('an unknown exits kind is wrong usage', () => usageError(run('export', pipeline, '-o', out, '--exits', 'yes'), /unknown exits "yes" \(known: ortho, octilinear\)/));
test('an unknown theme is wrong usage', () => usageError(run('export', pipeline, '-o', out, '--theme', 'sepia'), /unknown theme "sepia"/));
test('no command is wrong usage', () => usageError(run(), /no command/));
test('the old form without a command is wrong usage', () => usageError(run(pipeline, out), /unknown command ".*pipeline\.dot" \(known: export, studio\)/));
test('an SVG from two flows is wrong usage', () => usageError(run('export', pipeline, pipeline, '-o', out), /exactly one flow, got 2; leave out -o to write one SVG beside each flow/));

test('without -o, each flow gets its own SVG beside it, and --positions heads each with its file', () => {
  const dir = fs.mkdtempSync(path.join(tmp, 'many-'));
  const dots = ['a.dot', 'b.dot'].map((n) => path.join(dir, n));
  for (const d of dots) fs.copyFileSync(pipeline, d);
  const r = run('export', ...dots, '--positions');
  assert.equal(r.code, 0, r.err);
  for (const d of dots) {
    assert.match(fs.readFileSync(d.replace(/\.dot$/, '.svg'), 'utf8'), /^<svg /);
    assert.match(r.out, new RegExp(`^// ${d.replace(/[.\\/]/g, '\\$&')}$`, 'm'));
  }
  assert.equal(r.err.match(/^wrote /gm).length, 2);
});
test('an SVG from no flow is wrong usage', () => usageError(run('export', '-o', out), /exactly one flow, got 0/));
test('an unknown output type is wrong usage', () => usageError(run('export', pipeline, '-o', 'x.png'), /must end in \.svg or \.html, got "x\.png"/));
test('SVG options on an HTML export are wrong usage', () => {
  usageError(run('export', pipeline, '-o', html, '--theme', 'dark'), /--theme only applies to an SVG export/);
  usageError(run('export', pipeline, '-o', html, '--css', 'a.css', '--positions'), /--css, --positions only apply to an SVG export/);
  usageError(run('export', pipeline, '-o', html, '--notes', 'hide'), /--notes only applies to an SVG export/);
  usageError(run('export', pipeline, '-o', html, '--labels', 'hide'), /--labels only applies to an SVG export/);
  usageError(run('export', pipeline, '-o', html, '--legend', 'hide'), /--legend only applies to an SVG export/);
});

test('export to .html bakes the flows into the studio', () => {
  const r = run('export', ...examples('webshop.dot', 'postal.dot'), '-o', html);
  assert.equal(r.code, 0, r.err);
  assert.match(r.err, /wrote .*out\.html: the studio with 2 flows \(\d+ KiB\)/);
  const flows = bakedFlows(html);
  assert.deepEqual(flows.map((f) => f.name), ['webshop.dot', 'postal.dot']);
  assert.equal(flows[0].text, readFlow('examples/webshop.dot'));
});

test('a flow cannot end the script element it is baked into', () => {
  const dot = path.join(tmp, 'script.dot');
  const text = 'digraph g { a [label="</script><b>"] }\n';
  fs.writeFileSync(dot, text);
  assert.equal(run('export', dot, '-o', html).code, 0);
  assert.equal(fs.readFileSync(html, 'utf8').match(/<\/script>/g).length, 2); // the flows' and the code's
  assert.equal(bakedFlows(html)[0].text, text);
});

test('export with no flows writes the empty studio, by default linemap.html', () => {
  const r = spawnSync(process.execPath, [cli, 'export'], { cwd: tmp, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /wrote linemap\.html: the studio with no flows/);
  assert.deepEqual(bakedFlows(path.join(tmp, 'linemap.html')), []);
});

test('an HTML export checks every flow first', () => {
  const bad = path.join(tmp, 'bad-html.dot');
  fs.writeFileSync(bad, 'digraph g {\n  a -> \n}\n');
  fs.rmSync(html, { force: true });
  const r = run('export', pipeline, bad, '-o', html);
  assert.equal(r.code, 1);
  assert.match(r.err, /^linemap: .*bad-html\.dot:3:1: /);
  assert.ok(!fs.existsSync(html));
});

// Starts `linemap studio`, waits for its first lines, and returns them with the process.
function studio(...args) {
  const child = spawn(process.execPath, [cli, 'studio', ...args], { encoding: 'utf8' });
  return new Promise((resolve, reject) => {
    let outText = '', errText = '';
    child.stdout.on('data', (d) => { outText += d; if (/\n  http.*\n/.test(outText)) resolve({ child, out: outText }); });
    child.stderr.on('data', (d) => { errText += d; });
    child.on('exit', (code) => reject(new Error(`exited ${code}: ${errText}`)));
  });
}

test('studio serves the page and the DOT files, and lists them', async () => {
  const dir = path.join(tmp, 'served');
  fs.mkdirSync(path.join(dir, 'sub dir'), { recursive: true });
  fs.copyFileSync(pipeline, path.join(dir, 'sub dir', 'flow.dot'));
  fs.writeFileSync(path.join(dir, 'secret.txt'), 'no');
  const { child, out: text } = await studio(dir, '--port', '0');
  try {
    const base = text.match(/http:\/\/localhost:\d+/)[0];
    assert.match(text, /studio\.html#src=sub%20dir\/flow\.dot\n/);
    const page = await fetch(`${base}/studio.html`);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /id="linemap-flows">\[\]<\/script>/);
    assert.equal(await (await fetch(`${base}/sub%20dir/flow.dot`)).text(), fs.readFileSync(pipeline, 'utf8'));
    assert.equal((await fetch(`${base}/secret.txt`)).status, 404);
    assert.equal((await fetch(`${base}/%2e%2e/%2e%2e/x.dot`)).status, 404);
  } finally {
    child.kill();
  }
});

test('studio --splines octilinear and routing settings put them in every link', async () => {
  const dir = path.join(tmp, 'served-octi');
  fs.mkdirSync(dir, { recursive: true });
  fs.copyFileSync(pipeline, path.join(dir, 'a.dot'));
  fs.copyFileSync(pipeline, path.join(dir, 'b.dot'));
  const { child, out: text } = await studio(dir, '--port', '0', '--splines', 'octilinear', '--pull', '20', '--exits', 'octilinear');
  try {
    const route = 'splines=octilinear&pull=20&exits=octilinear';
    assert.match(text, new RegExp(`studio\\.html#${route}\n`));
    assert.match(text, new RegExp(`studio\\.html#src=a\\.dot&${route}\n`));
    assert.match(text, new RegExp(`studio\\.html#src=b\\.dot&${route}\n`));
  } finally {
    child.kill();
  }
});
test('studio with an unknown splines kind is wrong usage', () => usageError(run('studio', '--splines', 'curved'), /unknown splines "curved"/));

test('studio on a missing folder is one line', () => {
  const r = run('studio', path.join(tmp, 'nope'));
  assert.equal(r.code, 1);
  assert.equal(r.err, `linemap: ${path.join(tmp, 'nope')}: no such folder\n`);
});
test('studio with a bad port is wrong usage', () => usageError(run('studio', '--port', 'x'), /--port must be a port number, got "x"/));

test('--help prints the usage with every option', () => {
  for (const flag of ['--help', '-h']) {
    const r = run(flag);
    assert.equal(r.code, 0);
    assert.equal(r.err, '');
    for (const o of ['export', 'studio', '--out', '--theme', '--css', '--legend', '--positions', '--notes', '--labels', '--splines', '--pull', '--exits', '--port', '--open', '--help', '--version']) assert.match(r.out, new RegExp(o));
  }
});

test('--version prints the package version', () => {
  const { version } = JSON.parse(fs.readFileSync(path.join(here, '..', 'package.json'), 'utf8'));
  for (const flag of ['--version', '-v']) {
    const r = run(flag);
    assert.equal(r.code, 0);
    assert.equal(r.out, `${version}\n`);
  }
});

test('--positions prints a pos line per unpinned item, then the legend\'s legendpos', () => {
  const r = run('export', pipeline, '-o', out, '--positions');
  assert.equal(r.code, 0, r.err);
  const rows = r.out.trim().split('\n');
  assert.ok(rows.length > 1);
  assert.match(rows.pop(), /^legendpos="-?\d+,-?\d+"$/);
  for (const row of rows) assert.match(row, /^\S+ \[pos="-?\d+(\.\d+)?,-?\d+(\.\d+)?"\]$/);
});

test('the printed legendpos, pasted back, draws the same map', () => {
  const r = run('export', pipeline, '-o', out, '--positions');
  const svg = fs.readFileSync(out, 'utf8');
  const dot = path.join(tmp, 'pinned-legend.dot');
  fs.writeFileSync(dot, fs.readFileSync(pipeline, 'utf8').replace(/digraph (\S+) \{/, `digraph $1 { ${r.out.trim().split('\n').pop()}`));
  const again = run('export', dot, '-o', out, '--positions');
  assert.equal(again.code, 0, again.err);
  assert.doesNotMatch(again.out, /legendpos/);
  // the same drawing; the legend (and so the frame) may move by the rounding, under a px
  const drawing = (text) => text.split('\n').filter((l) => !/^<svg |class="lm-bg"|class="legend"/.test(l)).join('\n');
  assert.equal(drawing(fs.readFileSync(out, 'utf8')), drawing(svg));
});

test('--legend hide leaves the legend out; no legendpos printed', () => {
  const r = run('export', pipeline, '-o', out, '--legend', 'hide', '--positions');
  assert.equal(r.code, 0, r.err);
  assert.doesNotMatch(fs.readFileSync(out, 'utf8'), /class="legend"/);
  assert.doesNotMatch(r.out, /legendpos/);
  assert.equal(run('export', pipeline, '-o', out, '--legend', 'show').code, 0);
  assert.match(fs.readFileSync(out, 'utf8'), /class="legend"/);
});
test('--legend takes show or hide only', () => usageError(run('export', pipeline, '-o', out, '--legend', 'off'), /--legend must be show or hide, got "off"/));
