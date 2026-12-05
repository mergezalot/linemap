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
pnpm test          # builds the studio, then core and CLI (node:test): errors, rendering, the committed SVGs, the CLI
pnpm test:studio   # the studio in headless Chromium (see below)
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

## Design notes

![The linemap pipeline](docs/pipeline.svg)

- **Stages.** Load, place, route, bundle, inside, render. Each adds to one model and none moves
  what an earlier one placed, so hiding lines or switching themes reruns cheaply.
- **One connector per bundle.** The router sees one connection per node pair; `bundle.mjs`
  splits it into lanes, in the order `order.mjs` chooses: two lines on a bundle are followed along
  the edges they share, both ways, to the boxes where they part, and take the sides they leave
  on there (where the two ends disagree they cross once, at one end of the stretch). A local
  search then moves lanes wherever that lowers the crossings counted in the boxes, from that
  order and from the order of `subgraph lines`, and keeps the better. `test/order.test.mjs`.
- **Octilinear routing is our own** (`splines=octilinear`). `route.mjs` hands the same request
  to `octi.mjs`: A* on a square grid over (vertex, direction), so a bend costs by its angle;
  boxes kept clear by a distance field, container borders and other bundles as costs, so a
  route is always found. Shortest connections go first, and each one leaves a band that later
  ones may cross but not run along. Ends are moved off the grid onto their exact points
  afterwards, and bundles at one side of a box are packed side by side (`spread`). The
  presets of `routing.mjs` (`routing`, `pull`, `corners` in the file or the options) set two
  things. With `corners` a plain box may also be left at 45 degrees from a corner (`corners:
  true` on its shape); `bundle.mjs` insets such an end (`cornerInset`). With a `pull` siblings
  (bundles that share an end box) attract: a step right beside one costs 1, any other 1 + pull
  (balanced 10%, transit 50%), so a later sibling follows an earlier one and branches off late;
  `squeeze` then moves the later one in tight beside it, its bends sliding along the runs before
  and after.
  `test/octi.test.mjs` checks every example, with every preset, for 45-degree runs, boxes kept clear and no
  overlaps.
- **Routing at right angles is MSAGL's.** `route.mjs` decides where each edge ends and hands one request to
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
