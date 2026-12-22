# Developing linemap

Needs Node 22 or later and pnpm.

```sh
git clone https://github.com/mergezalot/linemap.git && cd linemap
pnpm install       # also bundles MSAGL into packages/core/vendor/
pnpm example       # redraws examples/*.svg, docs/pipeline.svg and the studio screenshot docs/studio.png
pnpm export [flow.dot ...] [-o out.svg|out.html] [options]   # linemap export, from the sources
pnpm studio [dir] [--port n] [--open]   # linemap studio, the page rebuilt when its sources change
pnpm review [branch] [--open]   # the studio on a branch (fzf picks one), in its worktree beside this one; --clean removes merged ones
pnpm build         # the studio page, packages/studio/dist/linemap.html, which export fills
pnpm test          # builds the studio, then core, CLI and VS Code extension (node:test): errors, rendering, the committed SVGs, the CLI
pnpm test:studio   # the studio and the extension's preview in headless Chromium (see below)
pnpm vsix          # the VS Code extension, packages/vscode/linemap-<version>.vsix
pnpm pack-check    # packs the npm packages, installs them in an empty folder, runs npx @linemap/cli
```

If a test says an example no longer matches its SVG, run `pnpm example` and
look at the result.

## Releasing

To release, run `pnpm release patch|minor|major|<x.y.z>`: it sets the same `version` in
`packages/core`, `packages/studio` and `packages/cli`, commits, and pushes a tag `v<version>`
(`scripts/release.sh`, plain bash with git, sed and grep; it releases only a clean `master` that
matches `origin/master`). The Release workflow tests, packs and publishes the packages to npm (a version already on npm is
skipped). The tag's message lists the commit subjects since the previous release, and the workflow
posts them as the GitHub release notes.

## Studio

The studio is `@linemap/studio`: `pnpm build` writes `packages/studio/dist/linemap.html`, which
`linemap export` fills with flows. A build with the examples baked in is published to
https://mergezalot.github.io/linemap/ from `master` by `.github/workflows/pages.yml`, which pushes it
to the `gh-pages` branch (Settings → Pages → Source: Deploy from a branch, `gh-pages`). Each pull
request from a branch of this repository gets its own build at
`https://mergezalot.github.io/linemap/pr-preview/pr-<number>/`, linked in a comment on the pull
request and removed when it closes (`.github/workflows/preview.yml`).

```sh
pnpm studio                     # serves http://localhost:8000/studio.html#src=examples/postal.dot
pnpm export a.dot b.dot -o flows.html   # bakes flows into the page
```

Smoke test (headless Chromium): `pnpm --filter @linemap/studio exec playwright install chromium`
once, then `pnpm test:studio`.

## VS Code extension

`packages/vscode` (`linemap` on the Marketplace, not on npm) shows the studio as the live preview of
a DOT file. Its webview page is the built studio with a policy and a boot script added
(`src/lib.mjs`). The boot script sets `window.linemapHost`, which puts the studio in host mode
(`packages/studio/src/host.mjs`). Text comes from the editor, edits go back with the document
version they were made on, and downloads and links go through the extension. The extension bundles
`@linemap/core` for errors in the Problems panel (the parser only, as you type) and for export.

```sh
pnpm --filter linemap build     # dist/: extension.cjs, studio.html
pnpm vsix                       # linemap-<version>.vsix; install with code --install-extension
```

To try it, open the repository (or `packages/vscode`) in VS Code and press F5 (Run Extension), or
install the `.vsix`. F5 builds with `--dev`, so breakpoints in `src/` work; after a change, restart
the debug session to rebuild. The tests run the built extension against a fake `vscode` module (`test/fake-vscode.mjs`)
and, in `test:webview`, against the real page in Chromium. Publishing is by hand:
`pnpm dlx @vscode/vsce publish --no-dependencies` in `packages/vscode`, with the publisher's token.

## Design notes

![The linemap pipeline](docs/pipeline.svg)

- **Stages.** Load, place, route, bundle, inside, render. Each adds to one model and none moves
  what an earlier one placed, so hiding lines or switching themes reruns cheaply.
- **One connector per bundle.** The router sees one connection per node pair; `bundle.mjs`
  splits it into lanes. Lane order is the order of `subgraph lines`, the same for every edge.
- **Routing is MSAGL's.** `route.mjs` decides where each edge ends and hands one request to
  `msagl.mjs`, which runs Microsoft's rectilinear router and its nudger.
- **Placement is MSAGL's layered layout**, top to bottom, containers included. With nothing
  pinned it is used as it is. With pins, it is scaled and shifted to fit them, and each unpinned
  item takes the nearest free spot to where it would go, scored by distance, edge crossings and
  container borders. Notes sit beside their node. The CLI warns when a pinned node touches a container.
- **Containers grow around their members.** The router treats them as obstacles holding their
  members, so routes stay out of containers they have no business in. An edge to a container
  ends on its border, level with the other end where the side allows.
- **`via` points** split an edge into a chain of routes joined end to end.
- **Edge labels** are placed by MSAGL beside their bundle, near the start of the edge, where they
  cover no other label, box or line if there is such a spot.
