// The preview end to end, in headless Chromium: the built extension (fake `vscode`, as in
// extension.test.mjs) makes the webview's page, the page runs in a browser, and what one posts
// reaches the other. Checks the page loads under its Content-Security-Policy, draws the editor's
// text, follows typing, and that an edit on the map lands in the document.
//   pnpm --filter linemap test:webview [--shot file.png]   (builds first)
// Needs `pnpm --filter @linemap/studio exec playwright install chromium` once.
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { createVscode, loadExtension, FakeDocument, Uri } from './fake-vscode.mjs';

const dist = fileURLToPath(new URL('../dist/extension.cjs', import.meta.url));
const root = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '');
const shotAt = process.argv.indexOf('--shot');
const shot = shotAt > 0 ? process.argv[shotAt + 1] : null;
let failures = 0;
const check = (ok, what) => { console.log(`${ok ? '  ok  ' : '  FAIL'} ${what}`); if (!ok) failures++; };

const fake = createVscode();
loadExtension(dist, fake.vscode).activate({ extensionUri: Uri.file(root), subscriptions: [] });
const postal = fs.readFileSync(fileURLToPath(new URL('../../../examples/postal.dot', import.meta.url)), 'utf8');
const doc = fake.open(new FakeDocument('/w/postal.dot', postal));
fake.focus(doc);
await fake.command('linemap.showPreviewToSide');
const panel = fake.panels.at(-1);

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1200, height: 760 }, deviceScaleFactor: shot ? 2 : 1 });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
// what VS Code gives a webview: acquireVsCodeApi, whose postMessage reaches the extension
await page.exposeFunction('toExtension', (m) => panel.fromPage(m));
await page.addInitScript(() => {
  let state = null;
  window.acquireVsCodeApi = () => ({ postMessage: (m) => window.toExtension(m), setState: (s) => { state = s; }, getState: () => state });
});
panel.toPage = (m) => page.evaluate((x) => window.postMessage(x, '*'), m).catch(() => {});
// served as a page of its own (init scripts do not run for setContent)
await page.route('https://webview.test/**', (r) => r.fulfill({ contentType: 'text/html', body: panel.webview.html }));
await page.goto('https://webview.test/index.html');
const drawn = (sel) => page.waitForSelector(sel, { state: 'attached', timeout: 20000 }).then(() => true, () => false);

check(await drawn('#map svg [data-line]'), 'the map of the editor\'s text is drawn');
check(await page.evaluate(() => document.body.dataset.mapTheme) === 'dark', 'dark, as the editor is');
check(await page.evaluate(() => !document.getElementById('linemap-csp') && !document.documentElement.outerHTML.includes('acquireVsCodeApi()')), 'the boot script and the policy tag are gone from the page');
if (shot) await page.screenshot({ path: shot });

// typed in the editor: the map follows
fake.change(doc, postal.replace(/\}\s*$/, '  extra [label="Typed in the editor"]\n}\n'));
check(await drawn('#map g.node#extra'), 'text typed in the editor is drawn');

// an edit on the map lands in the document
const v = doc.version;
await page.keyboard.press('e');
const box = await page.locator('#map g.node#extra').boundingBox();
await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
await page.keyboard.press('Delete');
await page.waitForFunction(() => !document.querySelector('#map g.node#extra'), null, { timeout: 10000 }).catch(() => {});
await new Promise((r) => setTimeout(r, 400));
check(!/extra \[/.test(doc.getText()) && doc.version === v + 1, `Delete on the map removes the box from the document (version ${v} -> ${doc.version})`);
check(doc.getText().replace(/\s+/g, ' ').trim() === postal.replace(/\s+/g, ' ').trim(), 'and only the box');

check(errors.length === 0, `no page errors or policy violations${errors.length ? `: ${errors[0]}` : ''}`);
await browser.close();
console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed');
process.exit(failures ? 1 : 0);
