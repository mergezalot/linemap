// The built extension (dist/extension.cjs, `pnpm --filter linemap build` first) against a fake
// `vscode` (fake-vscode.mjs): errors in the Problems panel, the preview's side of the messages,
// export. The studio's side, in a browser, is webview.mjs.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createVscode, loadExtension, FakeDocument, Uri } from './fake-vscode.mjs';

const dist = fileURLToPath(new URL('../dist/extension.cjs', import.meta.url));
const root = fileURLToPath(new URL('../', import.meta.url));
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

const DOT = 'digraph h {\n  subgraph lines { A }\n  a [pos="100,100"]\n  b [pos="400,100", URL="docs/b.md"]\n  a -> b [lines=A]\n}\n';

let fake, ext;
before(() => {
  if (!fs.existsSync(dist)) throw new Error('build the extension first: pnpm --filter linemap build');
  fake = createVscode();
  ext = loadExtension(dist, fake.vscode);
  ext.activate({ extensionUri: Uri.file(root.replace(/\/$/, '')), subscriptions: [] });
});

test('errors: a linemap file gets its error at its line, a plain Graphviz file none', async () => {
  const doc = fake.open(new FakeDocument('/w/bad.dot', 'digraph g {\n  subgraph lines { A }\n  a -> a [lines=A]\n}\n'));
  const [d] = fake.diagnostics.get(doc.uri.toString());
  assert.equal(d.message, 'edge a->a is a loop');
  assert.deepEqual([d.range.start.line, d.range.start.character, d.range.end.character], [2, 2, 18]);
  assert.equal(d.source, 'linemap');
  // fixed as typed: gone after the pause
  fake.change(doc, DOT);
  await tick(300);
  assert.equal(fake.diagnostics.has(doc.uri.toString()), false);
  // a syntax error
  fake.change(doc, 'digraph g {\n  subgraph lines { A }\n  a [\n');
  await tick(300);
  assert.equal(fake.diagnostics.get(doc.uri.toString())[0].range.start.line, 3);
  const plain = fake.open(new FakeDocument('/w/plain.dot', 'digraph g { a -> b [colour=red] }'));
  assert.equal(fake.diagnostics.has(plain.uri.toString()), false);
  // named *.lm.dot: a linemap file, lines or not
  const named = fake.open(new FakeDocument('/w/plain.lm.dot', 'digraph g { a -> b [colour=red] }'));
  assert.match(fake.diagnostics.get(named.uri.toString())[0].message, /unknown attribute "colour"/);
  const md = fake.open(new FakeDocument('/w/x.md', 'subgraph lines { ', 'markdown'));
  assert.equal(fake.diagnostics.has(md.uri.toString()), false);
});

test('preview: the text on ready and on change, edits applied at their version', async () => {
  const doc = fake.open(new FakeDocument('/w/h.dot', DOT));
  fake.focus(doc);
  await fake.command('linemap.showPreviewToSide');
  const panel = fake.panels.at(-1);
  assert.equal(panel.title, 'Map h.dot');
  assert.match(panel.webview.html, /window\.linemapHost/);
  assert.match(panel.webview.html, /theme: "dark"/, 'a dark editor: dark for files without a theme');
  const sent = [];
  panel.toPage = (m) => sent.push(m);

  panel.fromPage({ type: 'linemap:ready' });
  await tick();
  assert.deepEqual(sent.pop(), { type: 'linemap:text', name: 'h.dot', text: DOT, version: 1 });

  // the same file again: the same preview
  await fake.command('linemap.showPreviewToSide', doc.uri);
  assert.equal(fake.panels.at(-1), panel);
  assert.equal(panel.revealed, 1);

  // an edit on the map: applied as the changed part only
  const moved = DOT.replace('a [pos="100,100"]', 'a [pos="120,100"]');
  panel.fromPage({ type: 'linemap:edit', id: 1, text: moved, version: 1 });
  await tick();
  assert.equal(doc.getText(), moved);
  assert.equal(doc.version, 2);
  assert.deepEqual(sent.shift(), { type: 'linemap:reply', id: 1, ok: true, version: 2 });
  assert.equal(doc.saves, 0, 'not saved unless saveOnEdit is on');
  // the change comes back as text after the pause
  await tick(200);
  assert.deepEqual(sent.shift(), { type: 'linemap:text', name: 'h.dot', text: moved, version: 2 });

  // made on an old version: refused, and the page gets the text as it is
  panel.fromPage({ type: 'linemap:edit', id: 2, text: DOT, version: 1 });
  await tick();
  assert.deepEqual(sent.shift(), { type: 'linemap:reply', id: 2, ok: false, version: undefined });
  assert.equal(sent.shift().text, moved);
  assert.equal(doc.getText(), moved);

  fake.settings['preview.saveOnEdit'] = true;
  panel.fromPage({ type: 'linemap:edit', id: 3, text: DOT, version: 2 });
  await tick();
  assert.equal(doc.saves, 1, 'saveOnEdit saves after the edit');
  fake.settings['preview.saveOnEdit'] = false;
  await tick(200);
  sent.length = 0;

  // links: the web in the browser, a relative one as the file beside the flow
  panel.fromPage({ type: 'linemap:open', href: 'https://example.com/x' });
  panel.fromPage({ type: 'linemap:open', href: 'docs/b.md#part' });
  panel.fromPage({ type: 'linemap:open', href: 'javascript:alert(1)' });
  await tick();
  assert.deepEqual(fake.log.external, ['https://example.com/x']);
  assert.deepEqual(fake.log.opened, ['file:///w/docs/b.md'], 'not javascript:');

  // downloads: saved where the user picks, beside the flow by default
  fake.log.saveDialog = (o) => { assert.equal(o.defaultUri.path, '/w/h.svg'); return Uri.file('/out/h.svg'); };
  panel.fromPage({ type: 'linemap:download', name: 'h.svg', text: '<svg/>', mime: 'image/svg+xml' });
  await tick();
  assert.equal(fake.log.written.get('/out/h.svg'), '<svg/>');
  fake.log.saveDialog = () => Uri.file('/out/h.html');
  panel.fromPage({ type: 'linemap:page', name: 'h.html', flows: [{ name: 'h.dot', text: DOT }] });
  await tick();
  assert.match(fake.log.written.get('/out/h.html'), /id="linemap-flows">\[\{"name":"h.dot"/);

  panel.dispose();
  fake.change(doc, DOT);
  await tick(200);
  assert.equal(sent.length, 0, 'a closed preview gets nothing');
});

test('export: SVG and the studio page beside the file', async () => {
  const doc = fake.open(new FakeDocument('/w/e.dot', DOT));
  await fake.command('linemap.exportSvg', doc.uri);
  assert.match(fake.log.written.get('/w/e.svg'), /^<svg[^>]*>/);
  assert.match(fake.log.info.at(-1), /^Wrote e\.svg/);
  await fake.command('linemap.exportHtml', doc.uri);
  assert.match(fake.log.written.get('/w/e.html'), /id="linemap-flows">\[\{"name":"e.dot"/);
  const bad = fake.open(new FakeDocument('/w/bad2.dot', 'digraph g {\n  subgraph lines { A }\n  a -> a [lines=A]\n}\n'));
  await fake.command('linemap.exportSvg', bad.uri);
  assert.equal(fake.log.errors.at(-1), 'linemap: bad2.dot:3: edge a->a is a loop');
  assert.equal(fake.log.written.has('/w/bad2.svg'), false);
});
