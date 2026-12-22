// A host around the studio: an editor that shows the studio as the preview of a file it has open
// (the VS Code extension, packages/vscode). The host sets, before the studio's script runs,
//   window.linemapHost = { post(message), theme? }
// post sends a message to the host; the host answers with window `message` events. theme: the
// theme for a file that names none (the user's pick in the studio still wins).
// Without it (a page in a browser) `host` is null and nothing here does anything.
//
// Messages, all { type: 'linemap:…', … }:
//   studio -> host
//     ready                          send me the text (again)
//     edit { id, text, version }     an edit made in the studio: the file's new text, made on the
//                                    text of `version`
//     download { name, text, mime }  save this file (a blob download does not work in a webview)
//     page { name, flows }           save the studio page with these flows in it ({ name, text }[];
//                                    the host fills its own copy of the page, as `embed` does)
//     open { href }                  a node's link, as written in the DOT file (may be relative)
//   host -> studio
//     text { name, text, version }   the file's text, now; sent on `ready` and on every change
//     reply { id, ok, version }      to `edit`: ok = applied, the file is now at `version`; not ok:
//                                    the file changed since `version` (a `text` follows)

const PREFIX = 'linemap:';

export const host = typeof window !== 'undefined' && typeof window.linemapHost?.post === 'function' ? window.linemapHost : null;

const pending = new Map(); // id -> resolve, of the edits sent and not answered
let lastId = 0;
const handlers = new Map();

export const post = (type, body = {}) => host?.post({ ...body, type: PREFIX + type });

// Sends an edit; resolves with the reply ({ ok, version }).
export function request(type, body) {
  const id = ++lastId;
  return new Promise((resolve) => {
    pending.set(id, resolve);
    post(type, { ...body, id });
  });
}

// on('text', fn): fn(message) for every message of that type from the host.
export const on = (type, fn) => handlers.set(PREFIX + type, fn);

if (host) {
  window.addEventListener('message', (e) => {
    const m = e.data;
    if (!m || typeof m.type !== 'string' || !m.type.startsWith(PREFIX)) return;
    if (m.type === `${PREFIX}reply`) {
      const resolve = pending.get(m.id);
      pending.delete(m.id);
      resolve?.(m);
      return;
    }
    handlers.get(m.type)?.(m);
  });
}
