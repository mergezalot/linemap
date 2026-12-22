# linemap for VS Code

[linemap](https://github.com/mergezalot/linemap) draws flowcharts as metro maps: each dataflow
is a coloured line that runs from box to box, merging, splitting and crossing like lines on a
transit map. You write the flowchart in a DOT file and pin the boxes you care about. linemap
places the rest and draws the lines.

This extension puts the map beside the DOT file:

- **Live preview.** `Ctrl+K V` (`Cmd+K V`), or the preview button in the editor's title bar,
  opens the map to the side. `Ctrl+Shift+V` opens it in place. It redraws as you type, saved or
  not, and when the file changes on disk, and keeps its view.
- **Edit on the map.** Press `E` (or Edit) in the preview to move, resize, add and connect
  boxes, bend lines, group boxes into containers and more. Each edit changes only the lines it
  touches and is saved to the file (see `linemap.preview.saveOnEdit`). Undo it there or in the preview. If you typed in
  the editor meanwhile, the edit is not applied and the preview shows the text as it is now.
- **Errors as you type** in the Problems panel, at their line. This is only for DOT files that
  declare `subgraph lines` or are named `*.lm.dot`, so plain Graphviz files get no errors. The
  name is optional: a plain `.dot` file works the same.
- **Export.** *linemap: Export Map as SVG* writes `flow.svg` beside `flow.dot`. *Export Map as
  a Studio Page* writes `flow.html`: the studio with the flow in it, in one file that works
  offline. The preview's Download menu saves the SVG, DOT or page wherever you pick.
- **DOT syntax highlighting** for `.dot` and `.gv`, with `subgraph lines` and `cluster…`
  containers marked.

The preview is the [linemap studio](https://mergezalot.github.io/linemap/): hide and solo
lines, switch themes, search, read notes. Press `?` in it for the keys. It loads nothing from
the network. Links on boxes open in the browser, and relative ones open as files beside the flow.

## Settings

| Setting | Default | |
| --- | --- | --- |
| `linemap.preview.theme` | `auto` | Theme for a file that sets none: `auto` is dark in a dark colour theme, minimal otherwise |
| `linemap.preview.saveOnEdit` | `true` | Save the file after each edit made on the map, with anything typed and not yet saved. Off: the edit stays unsaved in the editor |
| `linemap.diagnostics.enable` | `true` | Errors in the Problems panel |

## Source format

See the [linemap README](https://github.com/mergezalot/linemap#source-format).

## License

[Mozilla Public License 2.0](https://github.com/mergezalot/linemap/blob/master/LICENSE). The
extension contains parts of MSAGL (MIT); their license texts are in it.
