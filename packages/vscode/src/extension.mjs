// linemap for VS Code: the studio as the live preview of a DOT file, its errors in the Problems
// panel, export to SVG and to the studio page.
//
// The preview is the studio page (@linemap/studio, copied into dist/ by build.mjs) in a webview,
// told by lib.mjs's webviewHtml that it is in a host (studio/src/host.mjs). The text is the
// editor's, saved or not, or the file's when no editor has it open: every change, typed or on disk,
// is sent to the page, which redraws the map. An edit made on
// the map comes back as the file's new text with the document version it was made on; it is
// applied as one edit of the changed part, or refused when the document changed since (the page
// then gets the text as it is now). Edits are saved to the file unless linemap.preview.saveOnEdit is off.
//
// Errors: the parser's (parseFlow), as the text changes, for DOT files named *.lm.dot or that
// declare `subgraph lines` (so plain Graphviz files get none). Layout errors are rarer and slower to find;
// the preview shows those.
import crypto from 'node:crypto';
import fs from 'node:fs';
import * as vscode from 'vscode';
import { parseFlow, layout, render, crowding, THEME_NAMES } from '@linemap/core';
import { minimalEdit, problemOf, isLinemap, webviewHtml, makeNonce, embed } from './lib.mjs';

const VIEW = 'linemap.preview';
const isDot = (doc) => doc.languageId === 'dot' || /\.(dot|gv)$/i.test(doc.uri.path);
const baseName = (uri) => decodeURIComponent(uri.path.split('/').pop() || 'flow');
const stem = (uri) => baseName(uri).replace(/\.(dot|gv)$/i, '');
const sameLines = (a, b) => a.replace(/\r\n/g, '\n') === b.replace(/\r\n/g, '\n');
const config = () => vscode.workspace.getConfiguration('linemap');

let studio = null; // the studio page, as built
let logo = null;
const previews = new Map(); // document URI (string) -> Preview

export function activate(context) {
  studio = fs.readFileSync(vscode.Uri.joinPath(context.extensionUri, 'dist', 'studio.html').fsPath, 'utf8');
  logo = vscode.Uri.joinPath(context.extensionUri, 'dist', 'logo.svg');
  const sub = (...d) => context.subscriptions.push(...d);

  sub(
    vscode.commands.registerCommand('linemap.showPreview', (uri) => showPreview(uri, false)),
    vscode.commands.registerCommand('linemap.showPreviewToSide', (uri) => showPreview(uri, true)),
    vscode.commands.registerCommand('linemap.exportSvg', (uri) => exportFile(uri, 'svg')),
    vscode.commands.registerCommand('linemap.exportHtml', (uri) => exportFile(uri, 'html')),
    vscode.window.registerWebviewPanelSerializer(VIEW, {
      // a preview open when VS Code last closed: its file is in the page's state
      async deserializeWebviewPanel(panel, state) {
        if (typeof state?.uri !== 'string') { panel.dispose(); return; }
        new Preview(panel, vscode.Uri.parse(state.uri));
      },
    }),
    vscode.workspace.onDidChangeTextDocument((e) => {
      previews.get(e.document.uri.toString())?.changed();
      if (e.contentChanges.length) checkLater(e.document);
    }),
    // VS Code lets go of a document no editor shows; opened again, its versions start over
    vscode.workspace.onDidCloseTextDocument((d) => previews.get(d.uri.toString())?.changed()),
    // the theme a file without one is drawn in follows the editor's
    vscode.window.onDidChangeActiveColorTheme(() => { for (const p of previews.values()) p.render(); }),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('linemap.preview.theme')) for (const p of previews.values()) p.render();
      if (e.affectsConfiguration('linemap.diagnostics')) for (const d of vscode.workspace.textDocuments) check(d);
    }),
  );

  // errors in the Problems panel
  diagnostics = vscode.languages.createDiagnosticCollection('linemap');
  sub(
    diagnostics,
    vscode.workspace.onDidOpenTextDocument(check),
    vscode.workspace.onDidCloseTextDocument((d) => { diagnostics.delete(d.uri); clearTimeout(timers.get(d.uri.toString())); }),
  );
  for (const d of vscode.workspace.textDocuments) check(d);
}

export function deactivate() {
  for (const p of previews.values()) p.panel.dispose();
}

// ---------- preview ----------

// the file a command is for: the one clicked in the explorer, else the active editor's
function target(uri) {
  if (uri instanceof vscode.Uri) return uri;
  const doc = vscode.window.activeTextEditor?.document;
  return doc && isDot(doc) ? doc.uri : null;
}

function showPreview(uri, toSide) {
  uri = target(uri);
  if (!uri) { vscode.window.showInformationMessage('Open a DOT file (.dot or .gv) to see its map.'); return; }
  const open = previews.get(uri.toString());
  const column = toSide ? vscode.ViewColumn.Beside : vscode.window.activeTextEditor?.viewColumn ?? vscode.ViewColumn.Active;
  if (open) { open.panel.reveal(toSide ? undefined : column); return; }
  const panel = vscode.window.createWebviewPanel(VIEW, '', { viewColumn: column, preserveFocus: toSide }, {
    enableScripts: true,
    // the map keeps its view, edit mode and selection while the tab is in the background
    retainContextWhenHidden: true,
    localResourceRoots: [],
  });
  new Preview(panel, uri);
}

// The theme of a file that names none, for the page: the setting, or by the editor's colours.
function fallbackTheme() {
  const t = config().get('preview.theme', 'auto');
  if (THEME_NAMES.includes(t)) return t;
  const kind = vscode.window.activeColorTheme.kind;
  return kind === vscode.ColorThemeKind.Dark || kind === vscode.ColorThemeKind.HighContrast ? 'dark' : null;
}

class Preview {
  constructor(panel, uri) {
    this.panel = panel;
    this.uri = uri;
    this.timer = 0;
    previews.set(uri.toString(), this);
    panel.title = `Map ${baseName(uri)}`;
    panel.iconPath = logo;
    panel.webview.options = { enableScripts: true, localResourceRoots: [] };
    this.listener = panel.webview.onDidReceiveMessage((m) => this.receive(m).catch((err) => {
      vscode.window.showErrorMessage(`linemap: ${err.message}`);
    }));
    this.watcher = this.watch();
    panel.onDidDispose(() => {
      previews.delete(uri.toString());
      clearTimeout(this.timer);
      this.listener.dispose();
      this.watcher?.dispose();
    });
    this.render();
  }

  render() {
    this.panel.webview.html = webviewHtml(studio, {
      nonce: makeNonce(crypto.randomBytes),
      cspSource: this.panel.webview.cspSource,
      theme: fallbackTheme(),
      state: { uri: this.uri.toString() },
    });
  }

  document() { return vscode.workspace.openTextDocument(this.uri); }

  send(doc) {
    this.panel.webview.postMessage({ type: 'linemap:text', name: baseName(this.uri), text: doc.getText(), version: doc.version });
  }

  // The file on disk: a change to it reaches no text document event when no editor has it open.
  // (The folder is watched, as the file's name may have glob characters in it.)
  watch() {
    if (this.uri.scheme === 'untitled') return null;
    const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.joinPath(this.uri, '..'), '*'));
    const on = (uri) => { if (uri.toString() === this.uri.toString()) this.changed(); };
    watcher.onDidChange(on);
    watcher.onDidCreate(on);
    return watcher;
  }

  // typed in the editor or changed on disk: sent after a short pause, so a burst of keys is one redraw
  changed() {
    clearTimeout(this.timer);
    this.timer = setTimeout(async () => {
      let doc;
      try { doc = await this.document(); } catch { return; } // deleted: the map stays as it was
      if (previews.get(this.uri.toString()) === this) this.send(doc);
    }, 120);
  }

  async receive(m) {
    switch (m?.type) {
      case 'linemap:ready': return this.send(await this.document());
      case 'linemap:edit': return this.edit(m);
      case 'linemap:download': return saveAs(this.uri, m.name, m.text);
      case 'linemap:page': return saveAs(this.uri, m.name, embed(studio, Array.isArray(m.flows) ? m.flows : []));
      case 'linemap:open': return openLink(this.uri, m.href);
    }
  }

  // An edit made on the map: applied if the document is still at the version it was made on.
  async edit({ id, text, version }) {
    const reply = (ok, v) => this.panel.webview.postMessage({ type: 'linemap:reply', id, ok, version: v });
    const doc = await this.document();
    if (typeof text !== 'string' || doc.version !== version) { reply(false); this.send(doc); return; }
    const { start, end, text: middle } = minimalEdit(doc.getText(), text);
    const edit = new vscode.WorkspaceEdit();
    edit.replace(doc.uri, new vscode.Range(doc.positionAt(start), doc.positionAt(end)), middle);
    const ok = await vscode.workspace.applyEdit(edit);
    reply(ok, doc.version);
    // refused, or typed into meanwhile: the page gets the text as it is
    if (!ok || doc.getText() !== text) this.send(doc);
    // (a file with CRLF line ends keeps them, so its text may differ from the page's in those)
    if (ok && sameLines(doc.getText(), text) && config().get('preview.saveOnEdit', true)) await doc.save();
  }
}

// A file the page made (an SVG, a DOT file, a page): saved where the user picks, beside the flow.
async function saveAs(flow, name, text) {
  if (typeof name !== 'string' || typeof text !== 'string') return;
  const dir = flow.scheme === 'untitled' ? vscode.workspace.workspaceFolders?.[0]?.uri : vscode.Uri.joinPath(flow, '..');
  const ext = /\.([a-z0-9]+)$/i.exec(name)?.[1] ?? '';
  const to = await vscode.window.showSaveDialog({
    defaultUri: dir ? vscode.Uri.joinPath(dir, name) : undefined,
    filters: ext ? { [ext.toUpperCase()]: [ext] } : undefined,
  });
  if (!to) return;
  await vscode.workspace.fs.writeFile(to, Buffer.from(text, 'utf8'));
  done(`Saved ${baseName(to)}`, to);
}

// A node's link: a web or mail address in the browser, a relative one as a file beside the flow,
// any other scheme not at all.
async function openLink(flow, href) {
  if (typeof href !== 'string' || !href) return;
  if (/^(https?|mailto):/i.test(href)) { await vscode.env.openExternal(vscode.Uri.parse(href)); return; }
  if (/^[a-z][\w+.-]*:/i.test(href)) return;
  const file = decodeURIComponent(href.split(/[?#]/)[0]);
  if (!file || flow.scheme === 'untitled') return;
  await vscode.commands.executeCommand('vscode.open', vscode.Uri.joinPath(flow, '..', file));
}

const done = (message, uri) => vscode.window.showInformationMessage(message, 'Open').then((pick) => {
  if (pick) vscode.commands.executeCommand('vscode.open', uri);
});

// ---------- export ----------

// Beside the DOT file: flow.svg (the map, as `linemap export` draws it) or flow.html (the studio
// with the flow in it). The editor's text, saved or not.
async function exportFile(uri, kind) {
  uri = target(uri);
  if (!uri) { vscode.window.showInformationMessage('Open a DOT file (.dot or .gv) to export it.'); return; }
  const doc = await vscode.workspace.openTextDocument(uri);
  const name = `${stem(uri)}.${kind}`;
  const to = uri.scheme === 'file' ? vscode.Uri.joinPath(uri, '..', name)
    : await vscode.window.showSaveDialog({ defaultUri: vscode.Uri.joinPath(uri, '..', name) });
  if (!to) return;
  try {
    const text = doc.getText();
    let out;
    const warnings = [];
    await vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title: `linemap: drawing ${baseName(uri)}` }, async () => {
      const model = layout(parseFlow(text));
      if (kind === 'svg') {
        warnings.push(...crowding(model));
        out = render(model, { legend: true });
      } else {
        out = embed(studio, [{ name: baseName(uri), text }]);
      }
    });
    await vscode.workspace.fs.writeFile(to, Buffer.from(out, 'utf8'));
    done(`Wrote ${baseName(to)}${warnings.length ? ` (${warnings.join('; ')})` : ''}`, to);
  } catch (err) {
    const p = problemOf(err, doc.getText());
    vscode.window.showErrorMessage(`linemap: ${baseName(uri)}${p ? `:${p.line + 1}` : ''}: ${p?.message ?? err.message}`);
  }
}

// ---------- errors ----------

let diagnostics = null;
const timers = new Map();

function checkLater(doc) {
  const key = doc.uri.toString();
  clearTimeout(timers.get(key));
  timers.set(key, setTimeout(() => { timers.delete(key); check(doc); }, 250));
}

function check(doc) {
  if (!isDot(doc) || doc.isClosed) return;
  const text = doc.getText();
  if (!config().get('diagnostics.enable', true) || !isLinemap(text, doc.uri.path)) { diagnostics.delete(doc.uri); return; }
  try {
    parseFlow(text);
    diagnostics.delete(doc.uri);
  } catch (err) {
    const p = problemOf(err, text);
    const range = p ? new vscode.Range(p.line, p.column, p.endLine, p.endColumn) : new vscode.Range(0, 0, 0, 0);
    const d = new vscode.Diagnostic(range, p?.message ?? String(err?.message ?? err), vscode.DiagnosticSeverity.Error);
    d.source = 'linemap';
    diagnostics.set(doc.uri, [d]);
  }
}
