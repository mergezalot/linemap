# <img src="docs/logo.svg" alt="" width="44" align="top"> linemap

linemap draws flowcharts as metro maps. Each dataflow through your system is a coloured line that
runs from box to box, merging, splitting and crossing like lines on a transit map. You write the
flowchart in a DOT file, pin the boxes you care about, and linemap places the rest and draws the
lines. It is all plain text, so it diffs well, reviews well and works well with AI.

**[Try the examples in the studio](https://mergezalot.github.io/linemap/)**.

linemap is young: 0.x releases may still change the DOT dialect.

## Features

### Flowcharts, shapes, nested containers, notes and through-view of nodes!

[![Web shop](examples/webshop.svg)](https://mergezalot.github.io/linemap/)

### Themeing, darkmode, micro animations (the `-fancy` themes), and all of that in SVG!

[![Platform](examples/platform.svg)](https://mergezalot.github.io/linemap/)

### Studio: single standalone html with everything embedded, including your dotfiles!

The studio is one self-contained HTML file that runs the whole pipeline in the browser: open a
DOT file, hide and solo lines, switch themes, read the notes, and edit the map in place, with each
edit saved back to the DOT file under `linemap studio`. Try it at
**https://mergezalot.github.io/linemap/**, or get it with `linemap export` or `linemap studio`
(see [Running](#running)). Press `?` in the studio for help and keys.

The address in the browser names the file and nothing else (`#src=flows/a.dot`), whatever you do on
the map. To share it, use **Share** in the toolbar (key `S`): it copies a link that also has the
scenario, lines, nodes and notes picked, and the lines hidden. The arrow beside it lists what else a
link can have, to tick: the view, once you zoomed or panned, the theme, notes, labels and routing.
The studio remembers your choice; the × goes back to the default. You can write such a link by hand
too; every part is optional:

```
#src=flows/a.dot&scenario=too_big                   a scenario to select
&lines=A,B&nodes=desk,hint                          lines to pin; nodes, notes or containers to outline
&hide=C&through=all|none&theme=dark&notes=on|off&labels=on|off
&splines=octilinear&pull=20&exits=octilinear&view=x,y,w,h
```

## Source format

```dot
digraph example {
  { node [shape=person, width=1.75, height=1.75]   // scoped default, sizes in inches
    sender; other_sender }               // no pos: placed automatically

  subgraph cluster_post {                // cluster* = container
    label = "Post office"; color = "#0d47a1"                 // color: an accent
    desk  [label="Counter", pos="1010,185", through=true]    // centre in px, y down; lines run through it
    check [label="Fits the\nletterbox?", shape=diamond, pos="1010,445"]
  }

  subgraph lines {                       // each line with its route; this order = legend order
    subgraph A { label = "Letter"; color = "#1565c0"
      sender
        -> desk
        -> check
      check -> done [label="Yes"]
      done -> cluster_post               // ends on the container's border
    }
    subgraph B { label = "Parcel"        // no color: the theme picks one
      // two edges to desk, one from each; desk -> check is shared with A
      {sender other_sender} -> desk
        -> check
      check -> other [label="No"]
      other -> done [via="1900,900"]     // routed through this point
    }
  }
  done -> archive [lines="A B"]          // or an edge names its lines itself

  hint [shape=note, label="A note", URL="https://example.com"]
  check -> hint                          // an edge to a note attaches it

  subgraph scenarios {                   // lines and nodes that belong together, to pick in the studio
    subgraph too_big { label = "Too big for the letterbox"
      description = "Parcels take another way."
      lines = "B"
      nodes = "check other hint"
    }
  }
}
```

- Graphviz scoping applies: `node [...]` and `edge [...]` set defaults for what follows in the
  same subgraph. A node belongs to the deepest cluster it is mentioned in.
- Each line is a subgraph of `subgraph lines`, named by its id, with its attributes and its route:
  the edges in it carry the line. Without a `label` the legend shows the id. Write `subgraph lines`
  below the nodes: as in Graphviz, a node gets the `node [...]` defaults of where it is first
  mentioned.
- A chain reads best with each stop on a line of its own, the arrow first: a new stop is then one
  new line in a diff. The studio writes chains like this; one that is on one line stays so. For now
  two things inside a chain are syntax errors ([#25](https://github.com/mergezalot/linemap/issues/25)):
  a line break between a `{a b}` group and an arrow, so write `{a b} -> c` on one line, and a
  comment between two stops, so put it above the chain or at its end.
- An edge elsewhere names its lines: `a -> b [lines="A B"]`, handy for a stretch that many lines
  share.
- An edge may be written several times; its lines are merged.
- Edges both ways between two boxes (`a -> b` and `b -> a`) run in one bundle. To draw them apart,
  give one of them a `via` point.
- The older `A [label="Letter", color="#1565c0"]` in `subgraph lines` still declares a line, but
  Graphviz draws a stray node for it.
- The lines in each bundle are ordered so that they cross as little as they can where they pass
  through boxes: lines that part take the sides they leave on. Lines that never part keep the
  order of `subgraph lines`.
- A scenario groups lines and nodes to tell something about them. Each is a subgraph of
  `subgraph scenarios`, named by its id, with only attributes: `label`, `description` (`\n` breaks
  the line), `lines` and `nodes`, ids with spaces between them; `nodes` may name notes and containers
  too. The studio lists them above the legend: selecting one pins its lines, outlines its nodes and
  shows its description. Nothing is drawn for them, and Graphviz ignores them.
- Shapes: `box` (default), `diamond`, `person`, `cylinder`, `queue`, `note`.
- `through=true` on a box, queue or cylinder joins the lines inside it, so they can merge,
  split and cross there. A line that only arrives or only leaves ends in a bar.
- `splines=octilinear` on the graph routes the lines like a transit map, in 8 directions:
  horizontal, vertical and at 45 degrees. Without it (or with Graphviz's `ortho`, `spline`, …) they
  run in 4, at right angles. Lines that go the same way share a corridor, whichever boxes they
  join, and are drawn there as one bundle that branches where they part. With 8 directions two more
  attributes tune this. `pull` (0 to 50, default 30) is how much cheaper, in %, a corridor others
  run in is: at 0 each bundle takes its own shortest way, at 50 lines keep together longest and
  part late. `exits=octilinear` lets lines leave boxes by their corners as well; by default
  (`ortho`) they leave by the sides. `--splines`, `--pull` and `--exits` change all this without
  editing the file, and so does the studio's routing button: its arrow shows the same settings
  below three presets that set them (Manhattan, Zurich, Tokyo; key `O` goes on to the next).
  Boxes stay where they are.
- Attributes. Graph: `label`, `theme`, `legend`/`legendpos` (where the legend goes), `splines`, `pull`, `exits`. Node:
  `label`, `shape`, `pos`, `width`, `height`, `through`, `class`, `URL`/`href`, `color`,
  `fillcolor`, `fontcolor`, `fontsize`. Cluster: `label` (`""`: no title), `class`, `color`, `fillcolor`,
  `fontcolor`, `fontsize`. Line: `label`, `color`. Scenario: `label`, `description`, `lines`, `nodes`. Edge: `label`, `lines`, `via`.
  Graphviz-only attributes are ignored; unknown ones are errors.
- Units follow Graphviz (inches, points) except `pos`, which is px with y down.
- Colours are hex, `#rgb` or `#rrggbb`; named colours like `red` are errors.
- `URL`/`href` must be `http://`, `https://`, `mailto:` or relative.
- A note's label may be HTML-like, as in Graphviz: `label=<Mind the <b>gap</b><br/>and the
  <font color="#c62828">step</font>>`. Supported: `<b>`, `<i>`, `<u>`, `<s>`, `<br/>`,
  `<font color="#…">`; any other tag (tables, images, …) is an error naming it. Elsewhere an
  HTML-like label shows as plain text.
- `dot -Tsvg flow.dot` still gives a Graphviz preview of the structure.

## Running

Needs Node 22 or later.

```sh
npx @linemap/cli export flow.dot                      # -> flow.svg
npx @linemap/cli export flow.dot -o map.svg [--positions] [--legend show|hide]
            [--theme minimal|light|dark|neon|neond[-fancy]] [--css extra.css] [--notes show|hide]
            [--labels show|hide] [--splines ortho|octilinear] [--pull 0-50] [--exits ortho|octilinear]
npx @linemap/cli export flow.dot -o flow.html         # the studio with the flow baked in
npx @linemap/cli export a.dot b.dot -o flows.html     # several, picked on the start screen
npx @linemap/cli export                               # the empty studio: linemap.html
npx @linemap/cli studio [dir] [--port 8000] [--open] [--splines …] [--pull …] [--exits …]  # serve the DOT files under dir; the map follows saves
```

`export` writes what the output's extension says: `.svg` is the static map, `.html` is the
studio as one self-contained file, which works offline, from `file://`, and as an
embed in pages that cannot fetch files (e.g. Notion). `--positions` prints the computed positions as `name [pos="x,y"]`, ready to paste into the file.
`--notes hide` draws the map as if the notes were not there, so boxes and lines may take their
room. `--labels hide` leaves out the labels on the lines. `--splines`, `--pull` and `--exits` override the file's. `--theme`, `--css`, `--legend`, `--positions`, `--notes`, `--labels` and the routing options are for SVG. `linemap --help` lists the options. Exit codes: 0 done, 1 the file could not be drawn, 2 wrong
usage. Errors are one line; `LINEMAP_DEBUG=1` prints the stack instead.

To get a PNG, convert the SVG, e.g. `resvg out.svg out.png` or `rsvg-convert`. The text uses
Inter where it is installed, otherwise the next font in the list.

The library is `@linemap/core` (DOT text in, SVG string out; runs in Node and the browser);
the studio page is `@linemap/studio`.

## Why not …

**[Mermaid](https://github.com/mermaid-js/mermaid)** is the quickest way to get a chart into a Markdown file, and GitHub renders it
inline. You cannot say where a box goes, though, and adding one node can move every other box.
Each edge is one arrow, so you cannot show a letter and a parcel taking the same road and
parting at the counter. In linemap you pin the boxes you care about, and each flow is its own
line.

**[Graphviz](https://graphviz.org).** linemap reads DOT, so `dot -Tsvg` still previews a linemap file. `dot` ignores
`pos` and places every box itself. `neato -n` keeps your positions but draws edges as splines;
with `splines=ortho` it drops ports and places labels poorly. Graphviz draws each edge on its
own and has no notion of a line that runs through several edges, so parallel flows come out as
separate arrows instead of a bundle.

**[PlantUML](https://github.com/plantuml/plantuml)** draws UML: sequence, class, state and activity diagrams. Graphviz (or its Java
port) lays out its component and deployment diagrams, so they cannot pin boxes or bundle lines
either. Pick PlantUML when you need UML notation.

**[draw.io](https://github.com/jgraph/drawio) and Miro** let you put every box and line exactly where you want. You also route every line by hand, and when you move a box you
fix its lines yourself. A Miro board lives in Miro, not in your repository. You can commit a
`.drawio` file, but it is compressed or verbose XML, which is hard to read in a diff and hard
for an AI to edit. In linemap you pin a box or add a `via` point where you care, and the router
places the rest.

**When to pick something else.** For a five-box sketch in a README, use Mermaid. For UML, use
PlantUML. Use linemap for a diagram of a system with several
flows that lives in your repository and changes in pull requests.

Working on linemap itself: see [DEVELOPMENT.md](DEVELOPMENT.md).

## License

[Mozilla Public License 2.0](LICENSE), © 2026 Michael Karlen. Use linemap in anything, open or
closed; if you ship changes to linemap's own files, publish those files under the MPL too.
Third-party code keeps its own license:

- The DOT parser of [ts-graphviz](https://github.com/ts-graphviz/ts-graphviz)
  (`@ts-graphviz/ast`, MIT) is a dependency. The studio page contains it, with its license text.
