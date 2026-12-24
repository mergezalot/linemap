# Developing linemap

Needs Node 22 or later and pnpm.

```sh
git clone https://github.com/mergezalot/linemap.git && cd linemap
pnpm install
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
- **One connector per bundle, a network of corridors.** The router sees one connection per node
  pair, whichever way its edges run: `a -> b` and `b -> a` get one route, unless their `via` points
  differ. `net.mjs` then finds where routes lie exactly on one another (the router
  lets them) and makes the network: segs, stretches of corridor along which the same edges run,
  meeting at boxes and at junctions (`#j<n>`); each edge gets its `route` along them. The renderer draws one `g.edge` per seg (`data-seg`).
  `test/net.test.mjs`.
- **A line keeps one track along each straight run** of corridor, whatever joins or leaves it on
  the way (`tracks.mjs`). Two lines in one corridor are followed both ways to where they part, and
  lie on the sides they part to: so lines leave a box in the order they branch off, and cross
  only where the two ends disagree, once. Only crossings one can see count; how lines are ordered
  under a box is a tie-break (`order.mjs`). A local search then swaps pairs along the stretch they
  share, or moves one line, wherever that saves a crossing. Each run is shifted sideways as a whole
  to clear boxes and other runs and to end within the sides of its boxes. `bundle.mjs` draws each
  line from box to box along its tracks, lines that turn together round one centre, and
  hands the pieces out to the segs. Segs are drawn one after the other, so lines that go from one seg
  to the next together do so clear of what crosses them (`cutLanes`): a bundle is crossed as one.
  `test/tracks.test.mjs`, `test/order.test.mjs`, `test/crossings.test.mjs`.
- **One router for right angles and 45 degrees** (`router.mjs`). `route.mjs` decides where each
  edge may end and hands over one request of shapes, ports and connections. Each route is found by
  A* on a grid over (vertex, direction), so a bend costs by its angle; boxes are kept clear by a
  distance field, container borders and other bundles are costs, so a route is always found.
  Connections go by length per line, the least first, so that wide bundles get the straight ways.
  Crossing a corridor costs by the lines that cross. A route's grid edges become a corridor: a
  later route may run on it (a step costs 1 - pull there, unless the corridor has no room to grow
  wide enough for both), and beside it lies a band, half its width and a gap, that later ones may
  cross but not run along. A corridor grows no wider than the boxes beside it allow. Where more
  lines leave a box by one side than fit on it, those that lose least by it give the side up, and
  what that changes is routed again (up to 3 rounds).
  `test/router.test.mjs` checks every example, at right angles and with every preset, for its
  angles, boxes kept clear and no overlaps.
- **At right angles** the grid has lines of its own through the middle of every box, every diamond
  corner, port and `via` point, and halfway between boxes that are close together, so routes run
  exactly there. A route leaves a side from its middle, or from anywhere on it if that saves a
  bend; lines into a box and lines out of it take different spots, unless they join the same two
  boxes; and a run keeps a little further from boxes where there is room.
- **At 45 degrees** the grid is even, and ends are moved off it onto their exact points afterwards,
  unless another route shares their first run. The settings of `routing.mjs` (`pull`, `exits` in the
  file or the options) say two things. With octilinear `exits` a plain box may also be left at 45
  degrees from a corner (`corners: true` on its shape), or from a little beside it, so that two boxes
  whose corners are not quite on one diagonal are still joined by a straight line. Such an exit takes
  some of the sides at its corner, and the router keeps lines at another angle off that stretch where
  it can. `bundle.mjs` insets such an end (`cornerInset`). `pull` is the discount on corridor steps
  (30% by default; at 0 it shares only where that is as short), so a later route joins a corridor
  going its way and leaves it late.
  An end gets a port in line with the other end only where the way between them is free. Where
  something stands in it, the route picks its own ends and is found after the others, so that it can
  go round on the side where less is in its way. A route that turns by 45 degrees here and by 90
  there gives way to one that keeps to either, if that costs hardly more (`MIXED`).
- **Placement is a layered layout** (`layered.mjs`), top to bottom, containers included: each one
  is laid out by itself, the innermost first, and is then one box in its parent. An edge between
  containers joins the two boxes that lie side by side in the container that holds both, and tells
  the inside of each where the other end is, so all is laid out three times, each with the hints
  of the last. Loops are broken in the file's order, so what the file begins with is on top.
  Nothing in it is random. `test/layered.test.mjs`. With nothing
  pinned it is used as it is. With pins, it is scaled and shifted to fit them, and each unpinned
  item takes the nearest free spot to where it would go, scored by distance, edge crossings and
  container borders. Notes sit beside their node. The CLI warns when a pinned node touches a container.
- **Containers grow around their members.** The router treats them as obstacles holding their
  members, so routes stay out of containers they have no business in. An edge to a container
  ends on its border, level with the other end where the side allows.
- **`via` points** split an edge into a chain of routes joined end to end.
- **Edge labels** (`labels.mjs`) go beside their bundle, as near the start of the edge as they can
  without covering another label, a box, a title or a line (in that order of importance), or
  straddling the border of a container. Every spot along the edge has a cost, and the cheapest one
  wins. They are placed after the lines are drawn, so it is the drawn lines they keep clear of.
  `test/labels.test.mjs`.
