// What the extension does that needs no VS Code: the smallest edit between two texts, where a
// linemap error is in the file, and the studio page made into a webview's page. Tested with
// node:test (test/lib.test.mjs); extension.mjs does the VS Code side.

// The changed part of a text: { start, end, text } replaces old[start, end) with `text`, so an edit
// in the map touches only the lines it changed (the editor keeps its cursor, folds and undo steps
// small).
export function minimalEdit(before, after) {
  let start = 0;
  const max = Math.min(before.length, after.length);
  while (start < max && before.charCodeAt(start) === after.charCodeAt(start)) start++;
  let tail = 0;
  while (tail < max - start && before.charCodeAt(before.length - 1 - tail) === after.charCodeAt(after.length - 1 - tail)) tail++;
  // not between the halves of a surrogate pair
  const low = (s, i) => i > 0 && i < s.length && /[\udc00-\udfff]/.test(s[i]);
  if (low(before, start)) start--;
  if (low(before, before.length - tail)) tail--;
  return { start, end: before.length - tail, text: after.slice(start, after.length - tail) };
}

// Where an error from @linemap/core is: { line, column, endLine, endColumn, message }, 0-based,
// or null for an error that names no place. The DOT parser's syntax errors carry a location;
// linemap's own errors start with "DOT line N: " (the whole line is meant).
export function problemOf(err, text = '') {
  const message = String(err?.message ?? err);
  const loc = err?.name === 'DotSyntaxError' ? (err.cause?.location ?? err.location) : null;
  if (loc?.start) {
    const line = loc.start.line - 1, column = loc.start.column - 1;
    let endLine = (loc.end?.line ?? loc.start.line) - 1, endColumn = (loc.end?.column ?? loc.start.column) - 1;
    // an empty range (e.g. the end of the file) still shows: one character, or the line's end
    if (endLine === line && endColumn <= column) endColumn = column + 1;
    return { line, column, endLine, endColumn, message };
  }
  const m = /^DOT line (\d+)(?:, column (\d+))?: ?/.exec(message);
  if (!m) return null;
  const line = Number(m[1]) - 1;
  const lineText = text.split('\n')[line] ?? '';
  const indent = /^\s*/.exec(lineText)[0].length;
  return { line, column: indent, endLine: line, endColumn: Math.max(indent + 1, lineText.replace(/\s+$/, '').length), message: message.slice(m[0].length) };
}

// A DOT file meant for linemap, not plain Graphviz: named *.lm.dot (or *.lm.gv), or it declares
// its lines.
export const isLinemap = (text, file = '') => /\.lm\.(dot|gv)$/i.test(file) || /\bsubgraph\s+("?)lines\1\s*\{/.test(text);

// The studio page (@linemap/studio's dist/linemap.html) as a webview's page:
// - a Content-Security-Policy: the page's own script only (by nonce), inline styles, images
//   from data: and blob: URLs; nothing fetched
// - before the studio's script, one that tells the studio it is in a host (studio/src/host.mjs):
//   window.linemapHost posts to the extension; `state` is kept by VS Code for restoring the
//   preview after a reload. That script and the policy's tag remove themselves, so the page's
//   HTML is the studio's again (the policy stays in force).
// The flows slot is left as it is: it is data, not a script, and the studio looks for it as built.
const SLOT = '<script type="application/json" id="linemap-flows">';
export function webviewHtml(html, { nonce, cspSource, theme, state }) {
  const slot = html.indexOf(SLOT);
  const at = html.indexOf('<script>', slot < 0 ? 0 : slot);
  const head = /<head(\s[^>]*)?>/i.exec(html);
  if (at < 0 || !head || head.index > at) throw new Error('not a linemap studio page');
  const csp = [
    "default-src 'none'",
    `img-src ${cspSource} data: blob:`,
    `font-src ${cspSource} data:`,
    "style-src 'unsafe-inline'",
    `script-src 'nonce-${nonce}'`,
  ].join('; ');
  // JSON in a script: `<` escaped, so no value can end the element
  const json = (v) => JSON.stringify(v ?? null).replace(/</g, '\\u003c');
  const boot = `<script nonce="${nonce}">(() => {
  const vscode = acquireVsCodeApi();
  vscode.setState(${json(state)});
  window.linemapHost = { post: (m) => vscode.postMessage(m), theme: ${json(theme)} };
  document.currentScript.remove();
  document.getElementById('linemap-csp')?.remove();
})();</script>\n`;
  const top = head.index + head[0].length;
  return html.slice(0, top) + `\n<meta http-equiv="Content-Security-Policy" id="linemap-csp" content="${csp}">` +
    html.slice(top, at) + boot + `<script nonce="${nonce}">` + html.slice(at + '<script>'.length);
}

// A nonce for the page's scripts: fresh for every page.
export const makeNonce = (randomBytes) => Buffer.from(randomBytes(18)).toString('base64url');

// The studio page with these flows ({ name, text }[]) baked in, as @linemap/studio's `embed` does
// (that package reads its page from beside itself, which a bundled extension cannot).
const EMPTY_SLOT = `${SLOT}[]</script>`;
export function embed(html, flows) {
  const at = html.indexOf(EMPTY_SLOT);
  if (at < 0) throw new Error('not a linemap studio page: no empty flows slot');
  const json = JSON.stringify(flows.map(({ name, text }) => ({ name, text }))).replace(/</g, '\\u003c');
  return html.slice(0, at) + EMPTY_SLOT.replace('[]', json) + html.slice(at + EMPTY_SLOT.length);
}
