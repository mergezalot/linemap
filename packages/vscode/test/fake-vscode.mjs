// A small stand-in for the `vscode` module: as much of the API as the extension uses, with
// documents in memory and a webview whose page a test can run (extension.test.mjs runs it in
// Chromium). Not VS Code: what it shows is that the extension uses the API as intended and that
// extension and studio talk to each other as they should.
import Module from 'node:module';
import path from 'node:path';

const listeners = () => {
  const fns = new Set();
  const event = (fn) => { fns.add(fn); return { dispose: () => fns.delete(fn) }; };
  event.fire = (x) => { for (const fn of [...fns]) fn(x); };
  return event;
};

export class Uri {
  constructor(scheme, p) { this.scheme = scheme; this.path = p; }
  static file(p) { return new Uri('file', p); }
  static parse(s) {
    const m = /^([\w+.-]+):(?:\/\/)?(.*)$/.exec(s);
    return Object.assign(new Uri(m[1], m[2]), { text: s });
  }
  static joinPath(u, ...parts) { return new Uri(u.scheme, path.posix.join(u.path, ...parts)); }
  get fsPath() { return this.path; }
  toString() { return this.text ?? (this.scheme === 'file' ? `file://${this.path}` : `${this.scheme}:${this.path}`); }
}

export class Position { constructor(line, character) { this.line = line; this.character = character; } }
export class Range {
  constructor(a, b, c, d) {
    if (a instanceof Position) { this.start = a; this.end = b; } else { this.start = new Position(a, b); this.end = new Position(c, d); }
  }
}
export class RelativePattern { constructor(base, pattern) { this.baseUri = base; this.pattern = pattern; } }
export class WorkspaceEdit {
  constructor() { this.edits = []; }
  replace(uri, range, text) { this.edits.push({ uri, range, text }); }
}
export class Diagnostic { constructor(range, message, severity) { Object.assign(this, { range, message, severity }); } }

export class FakeDocument {
  constructor(file, text, languageId = 'dot') {
    this.uri = Uri.file(file);
    this.text = text;
    this.version = 1;
    this.languageId = languageId;
    this.isClosed = false;
    this.saves = 0;
  }
  getText() { return this.text; }
  positionAt(offset) {
    const before = this.text.slice(0, offset).split('\n');
    return new Position(before.length - 1, before.at(-1).length);
  }
  offsetAt({ line, character }) {
    const lines = this.text.split('\n');
    return lines.slice(0, line).reduce((n, l) => n + l.length + 1, 0) + character;
  }
  async save() { this.saves++; return true; }
}

export function createVscode() {
  const docs = new Map(); // uri string -> FakeDocument
  const commands = new Map();
  const settings = { 'preview.theme': 'auto', 'diagnostics.enable': true };
  const log = { info: [], errors: [], written: new Map(), opened: [], external: [], saveDialog: null };
  const onDidChangeTextDocument = listeners();
  const onDidOpenTextDocument = listeners();
  const onDidCloseTextDocument = listeners();
  const disk = new Map(); // uri string -> text, of files a test wrote with no editor open
  const watchers = new Set();
  const diagnostics = new Map();
  const panels = [];

  // a document changes as an edit in the editor would change it
  function change(doc, text) {
    doc.text = text;
    doc.version++;
    onDidChangeTextDocument.fire({ document: doc, contentChanges: [{ text }] });
  }

  const vscode = {
    Uri, Position, Range, RelativePattern, WorkspaceEdit, Diagnostic,
    DiagnosticSeverity: { Error: 0, Warning: 1 },
    ViewColumn: { Active: -1, Beside: -2, One: 1 },
    ColorThemeKind: { Light: 1, Dark: 2, HighContrast: 3, HighContrastLight: 4 },
    ProgressLocation: { Window: 10 },
    commands: {
      registerCommand: (id, fn) => { commands.set(id, fn); return { dispose() {} }; },
      executeCommand: async (id, ...args) => {
        if (id === 'vscode.open') { log.opened.push(args[0].toString()); return; }
        return commands.get(id)(...args);
      },
    },
    env: { openExternal: async (u) => { log.external.push(u.toString()); return true; } },
    window: {
      activeTextEditor: null,
      activeColorTheme: { kind: 2 },
      onDidChangeActiveColorTheme: listeners(),
      showInformationMessage: async (m) => { log.info.push(m); },
      showErrorMessage: async (m) => { log.errors.push(m); },
      showSaveDialog: async (o) => log.saveDialog?.(o),
      withProgress: (_o, fn) => fn(),
      registerWebviewPanelSerializer: () => ({ dispose() {} }),
      createWebviewPanel(viewType, title, showOptions, options) {
        const receive = listeners(), dispose = listeners();
        const panel = {
          viewType, title, options, iconPath: null, visible: true,
          webview: {
            html: '', options, cspSource: 'https://fake.vscode-cdn.net',
            onDidReceiveMessage: receive,
            // to the page: set by the test, which runs the page
            postMessage: async (m) => { panel.toPage?.(m); return true; },
          },
          reveal() { panel.revealed = (panel.revealed ?? 0) + 1; },
          onDidDispose: dispose,
          dispose: () => dispose.fire(),
          // from the page
          fromPage: (m) => receive.fire(m),
        };
        panels.push(panel);
        return panel;
      },
    },
    workspace: {
      get textDocuments() { return [...docs.values()]; },
      workspaceFolders: [],
      openTextDocument: async (uri) => {
        let d = docs.get(uri.toString());
        if (!d && disk.has(uri.toString())) {
          d = new FakeDocument(uri.path, disk.get(uri.toString()));
          docs.set(uri.toString(), d);
        }
        if (!d) throw new Error(`no document ${uri}`);
        return d;
      },
      onDidChangeTextDocument, onDidOpenTextDocument, onDidCloseTextDocument,
      createFileSystemWatcher() {
        const w = { onDidChange: listeners(), onDidCreate: listeners(), dispose: () => watchers.delete(w) };
        watchers.add(w);
        return w;
      },
      onDidChangeConfiguration: listeners(),
      getConfiguration: () => ({ get: (k, dflt) => settings[k] ?? dflt }),
      applyEdit: async (edit) => {
        for (const { uri, range, text } of edit.edits) {
          const d = docs.get(uri.toString());
          const s = d.offsetAt(range.start), e = d.offsetAt(range.end);
          change(d, d.text.slice(0, s) + text + d.text.slice(e));
        }
        return true;
      },
      fs: { writeFile: async (uri, bytes) => { log.written.set(uri.path, Buffer.from(bytes).toString('utf8')); } },
    },
    languages: {
      createDiagnosticCollection: () => ({
        set: (uri, list) => diagnostics.set(uri.toString(), list),
        delete: (uri) => diagnostics.delete(uri.toString()),
        dispose() {},
      }),
    },
  };

  return {
    vscode, log, settings, diagnostics, panels, change, watchers,
    // the document is let go of, as VS Code does when no editor shows it
    close(doc) { docs.delete(doc.uri.toString()); doc.isClosed = true; onDidCloseTextDocument.fire(doc); },
    // another program writes the file
    write(uri, text) { disk.set(uri.toString(), text); for (const w of [...watchers]) w.onDidChange.fire(uri); },
    open(doc) { docs.set(doc.uri.toString(), doc); onDidOpenTextDocument.fire(doc); return doc; },
    focus(doc) { vscode.window.activeTextEditor = doc ? { document: doc, viewColumn: 1 } : null; },
    command: (id, ...args) => commands.get(id)(...args),
  };
}

// The built extension (dist/extension.cjs), loaded with `vscode` resolved to this fake.
export function loadExtension(file, vscode) {
  const resolve = Module._resolveFilename;
  Module._resolveFilename = function (request, ...rest) {
    return request === 'vscode' ? 'vscode' : resolve.call(this, request, ...rest);
  };
  Module._cache.vscode = { id: 'vscode', filename: 'vscode', loaded: true, exports: vscode };
  try {
    return Module.createRequire(file)(file);
  } finally {
    Module._resolveFilename = resolve;
  }
}
