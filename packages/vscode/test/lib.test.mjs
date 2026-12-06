// What the extension does without VS Code: the smallest edit, where errors are, the webview page.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { parseFlow } from '@linemap/core';
import { minimalEdit, problemOf, isLinemap, webviewHtml, makeNonce, embed } from '../src/lib.mjs';

const apply = (s, { start, end, text }) => s.slice(0, start) + text + s.slice(end);

test('minimalEdit replaces only the changed part', () => {
  const before = 'digraph g {\n  a [pos="1,2"]\n  b\n}\n';
  const after = 'digraph g {\n  a [pos="10,2"]\n  b\n}\n';
  const e = minimalEdit(before, after);
  assert.equal(apply(before, e), after);
  assert.equal(e.text, '0');
  for (const [a, b] of [['', 'x'], ['x', ''], ['abc', 'abc'], ['aaa', 'aa'], ['ab', 'ba'], ['a\nb', 'a\nc\nb']]) {
    assert.equal(apply(a, minimalEdit(a, b)), b, `${JSON.stringify(a)} -> ${JSON.stringify(b)}`);
  }
  assert.deepEqual(minimalEdit('same', 'same'), { start: 4, end: 4, text: '' });
});

test('minimalEdit does not split a surrogate pair', () => {
  // 🚇 and 🚉 share their first half
  const e = minimalEdit('a 🚇 b', 'a 🚉 b');
  assert.equal(e.text, '🚉');
  assert.equal(apply('a 🚇 b', e), 'a 🚉 b');
});

const errorOf = (text) => { try { parseFlow(text); } catch (e) { return e; } assert.fail('no error'); };

test('problemOf: a syntax error at its line and column', () => {
  const text = 'digraph g {\n  subgraph lines { A }\n  a [\n';
  const p = problemOf(errorOf(text), text);
  assert.equal(p.line, 3);
  assert.equal(p.column, 0);
  assert.ok(p.endColumn > p.column, 'never an empty range');
  assert.match(p.message, /Expected/);
});

test('problemOf: "DOT line N" marks that line, without the prefix', () => {
  const text = 'digraph g {\n  subgraph lines { A }\n  a -> a [lines=A]\n}\n';
  const p = problemOf(errorOf(text), text);
  assert.deepEqual(p, { line: 2, column: 2, endLine: 2, endColumn: 18, message: 'edge a->a is a loop' });
  assert.equal(problemOf(new Error('the graph has no nodes'), ''), null);
});

test('isLinemap: only files that declare their lines', () => {
  assert.ok(isLinemap('digraph g { subgraph lines { A } }'));
  assert.ok(isLinemap('digraph g {\n  subgraph "lines" {\n A }'));
  assert.ok(!isLinemap('digraph g { a -> b }'));
  assert.ok(!isLinemap('digraph g { subgraph linesx { a } }'));
  // named so: whatever is in it
  assert.ok(isLinemap('digraph g { a }', '/w/flow.lm.dot'));
  assert.ok(isLinemap('', '/w/FLOW.LM.GV'));
  assert.ok(!isLinemap('digraph g { a }', '/w/flow.dot'));
});

const studio = new URL('../../studio/dist/linemap.html', import.meta.url);
const page = fs.existsSync(studio) ? fs.readFileSync(studio, 'utf8') : null;

test('webviewHtml: a policy, the host before the studio, the flows slot as built', { skip: !page && 'the studio is not built (pnpm build)' }, () => {
  const nonce = makeNonce(crypto.randomBytes);
  assert.match(nonce, /^[\w-]{24}$/);
  const html = webviewHtml(page, { nonce, cspSource: 'vscode-resource:', theme: 'dark', state: { uri: 'file:///a/</script>.dot' } });
  const head = html.indexOf('<head');
  const csp = html.indexOf('http-equiv="Content-Security-Policy"');
  assert.ok(csp > head && csp < html.indexOf('<style'), 'the policy comes first in the head, before any style or script');
  assert.match(html, new RegExp(`script-src 'nonce-${nonce}'`));
  // every script that runs carries the nonce; the flows slot is untouched
  // (up to the studio's script: its code has the slot's tag in it, as a string)
  const studioAt = html.lastIndexOf(`<script nonce="${nonce}">`) + 1;
  const scripts = [...html.slice(0, studioAt + 40).matchAll(/<script\b[^>]*>/g)].map((m) => m[0]);
  assert.deepEqual(scripts, [
    '<script type="application/json" id="linemap-flows">',
    `<script nonce="${nonce}">`,
    `<script nonce="${nonce}">`,
  ]);
  assert.ok(html.includes('<script type="application/json" id="linemap-flows">[]</script>'));
  const boot = html.indexOf('window.linemapHost');
  assert.ok(boot > html.indexOf('id="linemap-flows"') && boot < html.lastIndexOf(`<script nonce="${nonce}">`), 'the host is set before the studio runs');
  assert.ok(html.includes('"theme": "dark"') || html.includes('theme: "dark"'));
  assert.ok(!html.includes('</script>.dot'), 'state cannot end the script');
  assert.throws(() => webviewHtml('<html><body>no</body></html>', { nonce, cspSource: '', theme: null, state: null }), /not a linemap studio page/);
});

test('embed: the page with the flow in it, as @linemap/studio makes it', { skip: !page && 'the studio is not built (pnpm build)' }, async () => {
  const { embed: studioEmbed } = await import('@linemap/studio');
  const flows = [{ name: 'a.dot', text: 'digraph a { x [label="</script>"] }' }];
  assert.equal(embed(page, flows), studioEmbed(page, flows));
});
