# Fractal — Domain Language

## Language

### Note
A folder registered in the VS Code Activity Bar via "Fractal Notes". Contains one or more `.out` files and their associated pages/assets. The unit of cloud sync (S3).

### Outliner
A `.out` file. A tree of Nodes, shown in one of three modes (Outliner Mode / Database Mode / Mindmap Mode — Database Mode can show a Gantt chart next to its table), with optional columns and Task Mode. Has two launch modes:
- **Single mode** — opened standalone via file explorer or custom editor association.
- **Note mode** — opened from within a Note folder via the Notes panel.

### Node
A single bullet (row) in an Outliner tree. Properties: text, tags (#/@ parsed), children, subtext, images, filePath, checked (Task Mode), collapsed. Identified by a short random ID (`n` + timestamp36 + random).

### Page
A `.md` file attached to a Node via the `@page` command. The Node shows a page icon; `Cmd+Enter` opens the Markdown editor. Identified by a UUID v4 (`pageId`).

### Canvas（キャンバス）
A `.canvas` file: a free-form board (like Miro) holding sticky notes, text, shapes (basic, flowchart and UML shapes — `shape` values are listed in `CanvasModel.SHAPE_GROUPS`; spec 20261207-1142-canvas-shapes-uml), arrows with labels, frames, images and link cards. The third kind of document next to the Outliner (`.out`) and markdown. It opens from the Notes tree (an `outline.note` item with `ext: 'canvas'`, a Tab of kind `'canvas'`), as a VS Code custom editor (`fractal.canvas`, `*.canvas`) and in the desktop app (spec 20261201-1713-canvas).
- **Format** — Fractal's own JSON (ADR-0016): `{ version: 1 | 2 | 3, id, title, items: [{ id, type, x, y, w, h, text?, color?, shape?, sections?, link?, src?, name?, size? }], edges: [{ id, from?, fromAnchor?, fromPoint?, to?, toAnchor?, toPoint?, label?, color?, fromEnd?, toEnd?, style?, width?, route? }] }`. The order of `items` is the stacking order. The scroll / zoom position is not saved in the file.
  - Each end of an edge is either attached to an item (`from` / `to` = the item's id, with an optional `fromAnchor` / `toAnchor` = where on the item's box it is attached, as ratios `{ x, y, item }` from 0 to 1 — `item` repeats the owner's id; no anchor = the old drawing: aimed at the centre and cut at the box edge) or a free point (`fromPoint` / `toPoint` = world `{ x, y }`, no `from` / `to`) — spec 20261207-1140-canvas-lines.
  - `route` = `'elbow'` (right-angled) / `'curve'`; none = straight. `fromEnd` / `toEnd` = `'none'` / `'arrow'` / `'triangle'` (hollow — generalization) / `'diamond'` (hollow — aggregation) / `'diamond-filled'` (composition) (default: arrowhead at the end only). `style` = `'dashed'` / `'dotted'`, `width` = `'thin'` / `'thick'` (spec 20261207-0011-canvas-round2). Values a later version added are kept and drawn with the default.
  - `version`: 1 unless a newer kind / field is used — 2 for a file card, a non-default `style` / `width`, a `route`, layers or a shape's `sections` (a UML class turned into another shape); 3 for a free-point end, an anchor or a value 1.4.3-rc.9 would reset to its default (rc.9 and older open version 3 read-only).
  - **Layer** — `layers: [{ id, name, visible, locked }]` (back to front, written after `edges`) and `layer` (a layer id) on items and edges. No `layer`, or an id that is not in `layers`, = the bottom (default) layer; with no `layers` there is one implicit layer. Unknown ids are kept as they are. Stacking is the layer order first, then the order inside the layer. A hidden layer is not drawn and its things cannot be picked; a locked layer is drawn but its things cannot be picked, moved or connected to. New things go to the layer chosen in the layers panel (the active layer — not saved in the file). Spec 20261207-1141-canvas-layers.
- **Shape** — a `shape` item; `shape` is its form. A **UML class** (`uml-class`) keeps its compartments in `sections: [name, attributes, operations]` (the name is `text`). A **lifeline** (`uml-lifeline`) is a 40px name box with a dashed line below it (the line is 40–20000px long); messages are edges attached at a height on the line, and an **activation** (`uml-activation`) whose centre is on the line belongs to it and moves with it (decided by position — there is no field).
- **Item** — one thing on the board: `sticky` / `text` / `shape` / `frame` (its `text` is the frame's name) / `image` / `link` / `file` (a file card). **Edge** — a line or an arrow (attached to items or free). Removing an item also removes the edges attached to it, except an edge whose other end is a free point: that edge stays, with the removed item's end turned into a point where it was drawn (spec 20261207-1140-canvas-lines D8).
- **Link card** — an item that points at a markdown, an Outliner, a node, a page or another canvas by its fractal:// link. Its title and excerpt are read from the target each time it is shown (never stored); when the target is gone the card stays and says "not found".
- Images live in the note's `images/` (`src` is relative to the canvas) and travel with the canvas when it is moved or copied to another note; the documents behind link cards do not.
- An unknown `version` opens read-only and is never overwritten; broken JSON shows "cannot open" and is not overwritten either.
- The canonical model is `src/shared/canvas-model.js` (the host, the webview and the MCP server all go through it). The MCP server only reads canvases (`fractal_get`), searches them and does tree operations on them (rename / delete / duplicate / move to another note).

_Avoid_: "JSON Canvas" (that is Obsidian's format — JSON without `version` is not opened), "Mindmap" for a canvas (Mindmap Mode is a view of an Outliner).

### Markdown Editor
The Typora-like WYSIWYG editor for `.md` files. Has two launch modes:
- **Single mode** — opened standalone as a VS Code custom editor for any `.md` file.
- **Side Panel mode** — opened in the right pane from an Outliner Node's page. Accessed from Note mode Outliner or Single mode Outliner.

_Avoid_: "Page Editor" (ambiguous with the Page concept itself).

### Side Panel
The right-side pane that hosts a Markdown Editor instance when launched from an Outliner. Has its own HostBridge (`SidePanelHostBridge`) that delegates to the main Outliner's host bridge.

### Host Bridge
The messaging layer between a webview (Outliner or Markdown Editor) and the VS Code extension host. Each Provider (editorProvider, outlinerProvider, notesEditorProvider) implements its own host handler.

### Provider
A VS Code custom editor provider that manages webview lifecycle and message routing:
- `AnyMarkdownEditorProvider` — standalone `.md` files.
- `OutlinerProvider` — standalone `.out` files.
- `NotesEditorProvider` — Notes panel (manages folders, multiple `.out` files, side panel).

### Task Mode
An Outliner mode where root Nodes automatically receive checkboxes. Supports filtering: `active` (incomplete only) or `all`.

### Outliner Mode / Database Mode / Mindmap Mode
The three display modes of an Outliner, switched with the mode tag button in the header (it shows the current mode, e.g. **Database Mode ⇄**; a click goes Outliner → Database → Mindmap → Outliner). Stored as `viewMode` in the `.out` data: `'outliner'` (or absent) / `'database'` / `'mindmap'` — the same names as on screen. Before 1.4.2-rc.4 Database Mode was saved as `'table'`: it is read as `'database'` and written back as `'database'` (`OutlinerModel.normalizeViewMode`, ADRL-0140). 1.4.3-rc.13 / rc.14 had a fourth mode `'gantt'`: it is read the same way, as `'database'` with the Gantt chart shown (`gantt.show: true`), and written back so (dates, dependencies and column choices stay). A new Outliner always opens in Outliner Mode. The view mode (and the Gantt scale) is not part of undo: undo / redo keep the current one, and so do changes from outside and S3 sync results applied to the open Outliner (`keepViewSettings` in outliner.js). Showing / hiding the Gantt chart is part of undo (showing it adds columns — one undo takes both back); changes from outside and S3 sync results keep the current one.
- **Outliner Mode** — the bullet tree.
- **Database Mode** — the tree as a table with user-defined columns (`columns` array in `.out` data). Comparable to a TreeViewTable. The code that draws and edits it says "table" (renderTableMode, table cells); the mode value is `'database'`.
- **Mindmap Mode** — the same tree as an editable SVG mindmap.

### Gantt chart（ガントチャート）
A time axis pane to the right of the Database Mode table, shown with the **ガントチャートを表示** (Show Gantt chart) button in the header (only in Database Mode; pressed while shown). Whether it is shown is remembered per `.out` (`gantt.show: true`; hidden = not written). The table on the left is the Database Mode table itself (column width drag, adding columns, Tab indent, node drag and the cell select / edit keys work as in Database Mode); the pane measures the table's rows (outline column cells — ResizeObserver: wrapping, collapse / expand, column widths) so each row's bar sits at that row's position and height, and its vertical scroll follows the table's (both ways). The border between them is dragged to change the table's width (kept while the page is open). While shown, `src/webview/outliner-gantt.js` wraps the table in `.outliner-gantt-split` (the outer `.outliner-scroll-content` stops scrolling; the table and the pane scroll); hiding it, drawing another mode or switching to an `.out` without it puts the table back (renderTree's entry — L-20261109-view-mode-residue-on-switch). Dragging on a row draws a bar, dragging a bar moves it, dragging an end stretches it (an end stops at the other end — never swapped); one drag = one undo. A bar shows the node's first line (markdown marks and link URLs removed, set with textContent) inside it; text longer than the bar runs past its right end. Spec 20261210-1832-gantt-in-database-view (first built as a fourth mode — 20261207-1301-outliner-gantt).
- **Dates and assignee** are ordinary Database Mode columns (Date or Date & Time / Multi-select). Which ones is `gantt: { start, end, assignee?, scale?, show? }` in the `.out` data (column ids; `assignee: null` = "none" — chosen in 使う列, or the assignee column was removed in Database Mode, which is not added back; `scale` `'week'` / `'month'`, absent = day; an unknown scale string and unknown keys are kept, an unknown scale is drawn as day). Showing the chart adds the missing ones before the table is drawn (`OutlinerGantt.prepareColumns`, in the same undo as the button): the column the chart added before, else a column of the right type whose name is exactly the column name in one of the 7 UI languages (開始日 / Start date / 开始日期 / …; not wider names such as "Start" / "End"), else a new column named in the UI language with a fixed id (`col_gantt_start` / `col_gantt_end` / `col_gantt_assignee`, so two computers that start before a sync make the same columns). Using existing columns that already have values is told once with a toast. Opening the `.out` and switching to Database Mode with the chart shown add them the same way (not part of undo — written with the next save). A change from outside or an S3 sync result that removed them (another computer, chart hidden there — ordinary columns) does not bring them back while the chart stays shown: the chart draws them as columns still to be added, and the next date written in the chart adds them (same undo). The columns can be switched later (the 使う列 button). While the chart is shown the start and end columns cannot be removed (the column menu has no Remove for them — `removeTableColumn` refuses them); the assignee can be. A bar needs both dates with start ≤ end; a node with one date or none has a row and no bar.
- **Summary bar** — a node with dated descendants gets a bar from its children's first to last day; it is computed when drawn (the parent's own dates are not changed) and is not moved by hand. A node without dated children uses its own dates.
- **Dependency**（依存関係）— "when A finishes, B starts", drawn as a line with right angles only and an arrowhead into B's start: when B starts well after A ends, right, down (or up) to B's row, right into B; when B starts the next day (or earlier), right a little from A's end, down to the boundary next to B's row, left to a little before B's start, to the middle of B's row, right into B (┗→). Made by dragging from the handle at the right end of A's bar to B's bar. Stored on the successor: `node.gantt.deps: [predecessor node id, …]` (absent when empty; ids of deleted nodes are ignored). Moving or stretching a predecessor pushes its successors (and theirs, keeping their lengths) to start the day after it ends — never pulled earlier, and only along the dependencies of what was changed; a successor cannot be dragged before its predecessor ends. A parent and its children count as one span: a dependency between a node and its own ancestor / descendant, or one that would close a circle, is refused with a message. Typing or pasting a date in the table pushes the successors the same way (same undo).
- **Unused dependency**（使っていない依存関係）— a dependency that became parent ↔ child or part of a circle after it was made (Tab / Mindmap / MCP moves, or opposite links added on two computers and both kept by the 3-way merge). It is checked every time it is read (`OutlinerGantt.analyzeLinks`: per node a "shift its subtree" and a "its bar changed" vertex; family links are left out, links inside a strongly connected component are circles), drawn red and dashed with the reason (selecting it shows the reason), and removable with right-click or Delete. Pushing and "not before its predecessor" use only the usable ones, each successor once in topological order, and never push the task being dragged or its ancestors / descendants; a parent bar pushed by its predecessor moves its dated children, not its own (hidden) dates.
- **Copy / move** — copy or cut + paste in Outliner Mode (and Mindmap, Duplicate) carry `node.gantt` and re-point `deps` to the pasted nodes; a cut + paste in the same file also re-points the dependencies of other tasks on the moved ones (`remapPastedGanttDeps`). The 3-way merge (`external-merge.js`, also used by S3 sync) merges a node's `gantt.deps` as a set, its `columnValues` per column, and the top-level `gantt` settings per key (one side shows / hides the chart, the other switches a column — both stay) when both sides changed them.
- Older versions: 1.4.3-rc.13 / rc.14 open such an `.out` in Database Mode without the chart and keep `gantt.show` (an unknown key of `gantt`); versions before them keep `gantt` and `node.gantt` when they save (unknown top-level fields pass through `rawDataExtras`; nodes are saved as they are). The MCP server reads and writes through the same `OutlinerModel` (so it also writes a `'gantt'` file back as `'database'` + `gantt.show`).
_Avoid_ (in UI text and docs): "Table View", "Table Mode", "Outline View", "Database view", "Mindmap view", "Gantt view", "Gantt Mode", "timeline" — say Outliner / Database / Mindmap Mode, and Gantt chart (ガントチャート) for the pane in Database Mode.

### Tag
A `#tag` or `@tag` token parsed from Node text. Used for filtering and organization. Inline code and URLs are excluded from parsing.

### S3 Sync
Cloud sync of a whole Note folder with an S3 prefix via the AWS SDK v3 (`notes-s3-sync.ts` → engine `s3-per-file-sync.ts` → I/O `shared/s3-sdk-client.ts`; ADR-0009, ADR-0017). Configured via `outline.note` → `s3BucketPath`, run from the Tools tab (Sync / Remote Delete & Upload / Local Delete & Download). The per-Outliner sync was removed.

Sync is a 3-way merge against the **Sync Baseline**: a file changed on one side is copied; changed on both sides → merged (md: `external-merge.js` mergeText, `.out`: mergeOutJson, `outline.note`: mergeNoteStructure, `.canvas`: by item / edge / layer id in `s3-sync-merge.ts`) with the same both-kept rule as external edits; files that cannot be merged (images, broken JSON) keep the S3 version and get a **Conflict Copy** of the local version. Deletes propagate (local → OS trash; S3 → delete when bucket versioning is Enabled, otherwise copy to `<prefix>.fractal-trash/<YYYY-MM-DD>/` first — never emptied automatically; **Fractal Note: Empty S3 Sync Trash** empties it after a confirmation). Many deletions since the last sync (≥ 10 and ≥ 30 % of the baseline, ≥ 3 and ≥ 50 %, everything gone on one side, or `outline.note` gone) are confirmed first (delete / restore / leave). Unreadable local folders are never treated as deleted; an unreadable Note folder stops the sync. Keys that are not usable as local names as-is (outside the Note, `a//b.md`, invalid on this OS) and keys that are the same local file (case-only differences on a case-insensitive disk) are skipped and reported. Uploads are conditional (`If-Match` / `If-None-Match`); a refusal re-fetches and re-merges (3 times, then the sync stops; a file that keeps changing locally is skipped instead). Without a baseline the old per-file mtime newer-wins applies and nothing is deleted. Remote Delete & Upload / Local Delete & Download empty the baseline before deleting anything.

### Sync Baseline（同期の基準）
Per-Note-and-S3-location record of the last synced state, kept outside the Note in `~/.fractal/sync-base/<sha256 of note path + bucket + prefix, 32 chars>/` (`s3-sync-base.ts`; one per location, so syncing to a mistyped path or alternating between prefixes leaves the others intact): `base.json` (bucket, prefix, per-file S3 ETag + sha256 + size + mtime, and `trashedTo` when the S3 delete was refused after the trash copy), `journal.jsonl` (advanced after every finished file), `objects/<sha256>` (plain, unencrypted content copies of md / `.out` / `outline.note` / `.canvas` only — 0700 / 0600 on macOS / Linux), `lock` (pid + token). Removed automatically only when certain: files gone on both sides, Notes that are unregistered (all list files read without error), Notes whose `s3BucketPath` was explicitly emptied, broken `base.json`. Kept: Notes whose folder is missing (maybe an unplugged disk) or that have no `s3BucketPath` key (Sync uses the typed path without saving it); the command **Fractal Note: Clean Up S3 Sync Baselines**（同期の基準を掃除）shows them (with "note folder not found") and deletes chosen ones. _Avoid_: "sync cache", "sync state" (it is the merge base, not a cache).

### Conflict Copy（競合の写し）
`<name> (<conflict label> <YYYY-MM-DD HHmm>)<ext>` — the local version of a file both sides changed that could not be merged, uploaded next to the S3 version so every computer has both.

### Translate
Markdown Editor toolbar button that translates the current page via AWS Translate (CLI: `aws translate translate-text`). Protects code blocks, inline code, block math (`$$`), and HTML comments from translation by splitting into `translate` / `preserve` segments. Supports 14 languages, Custom Terminology, and auto-chunks at 10KB per request. Same CLI-spawn pattern as S3 Sync (ADR-002).

### llms.txt Export
Right-click context menu feature on an Outliner Node. Exports the subtree as an `llms.txt`-style Markdown document (headings for parent nodes, `- [text](absolute-path)` bullets for leaf nodes with pages/files). Three modes: `md` (pages only), `file` (attached files only), `both`. Used to provide Outliner structure as context to AI tools via clipboard.

### fractal:// link
An internal URI scheme for cross-reference between Notes:
- Node link: `fractal://note/{folder}/{outFileId}/{nodeId}`
- Page link: `fractal://note/{folder}/{outFileId}/page/{pageId}`
- Outliner link: `fractal://note/{folder}/{outFileId}`
- Markdown link: `fractal://note/{folder}/md/{mdFileId}`
- File link: `fractal://note/{folder}/file/{fileId}`
- Canvas link: `fractal://note/{folder}/canvas/{canvasId}` (`canvasId` = the `.canvas` file name without the extension)

`src/shared/inapp-link-utils.js` builds and parses them. The md / file / canvas links have the same 3-segment shape as a Node link (with the literal `md` / `file` / `canvas` where the `outFileId` goes), so they are parsed before the Node link. A link is resolved against all registered Notes folders.

### Cmd+L (AI Handoff)
Selects text in the WYSIWYG editor, opens the underlying `.md` file in VS Code's native text editor with the exact lines selected. A second `Cmd+L` triggers the host IDE's AI chat (Cursor, VS Code Copilot, etc.). Fractal does not communicate with any AI service directly — it bridges to the IDE's native AI integration.

### Source Mode
A toggle in the Markdown Editor that switches between WYSIWYG (contenteditable HTML DOM) and raw Markdown textarea editing. Toggled via `Cmd+/` or command palette.

### Markdown Editor Internal Model
The source of truth is a `markdown` string variable (plain Markdown text). The editing cycle:
1. **Render**: `markdownToHtmlFragment(markdown)` → `editor.innerHTML` (contenteditable div).
2. **Edit**: User edits the HTML DOM directly via contenteditable.
3. **Serialize**: `htmlToMarkdown()` walks the DOM → produces Markdown text → syncs to host.
4. **Undo/Redo**: Snapshots of the `markdown` string are stacked; restore triggers `renderFromMarkdown()`.

Both conversion directions (`markdownToHtmlFragment` and `htmlToMarkdown`) live inside `editor.js`. `HtmlMdConverter` (the shared sub-package) is used only for **external HTML** (clipboard paste, not the editor's own DOM).

### External Change Sync
The mechanism that makes the Markdown Editor "AI-friendly". Detects file-system changes (via fs watch) and applies a block-level DOM diff to update only changed blocks in the WYSIWYG view. Preserves cursor position and in-progress edits. No AI-specific API — any external process (Claude Code, Cursor, etc.) writing to the `.md` file triggers the sync.

_Avoid_: "AI sync", "real-time collaboration" (it's not multi-cursor collaborative editing; it's one-way external-change detection).

### HtmlMdConverter
In-repo sub-package (`html-md-converter/`) that converts HTML to Markdown. Built on turndown + GFM plugin with Fractal-specific custom rules. Shared across all three products:
- **fractal** (VS Code extension): paste handler converts clipboard HTML to Markdown on `Cmd+V`.
- **fractal-chrome-extensions**: converts clipped web pages to `.md` files.
- **fractal-ai-skills**: `collect` / `web-crawler-md` skills convert fetched HTML to `.md`.

Includes SVG pre-processing (`inlineSvgComputedStyles` + `preSerializeSvgsToImages`) that bakes computed styles into SVG elements and converts `<svg>` to self-contained `<img>` before Readability strips attributes. Used by all three products.

Distributed via `scripts/update-*.sh` that copies the built artifact to each consumer.

_Avoid_: "turndown" (implementation detail), "paste converter" (only one of its uses).

### .out file
JSON format. Schema: `{ version, rootIds, nodes, title?, columns?, taskMode?, taskFilter?, viewMode?, mindmap?, gantt? }` (`gantt` and a node's `gantt.deps`: see Gantt chart). `version` is always `1` (no migration logic exists; legacy array-format `nodes` is converted to object-map on load). Nodes are stored as an object map keyed by Node ID.

### outline.note
JSON file at the root of a Note folder. Schema: `{ version, rootIds, items, panelWidth?, sidePanelWidth?, sidePanelOutlineWidth?, s3BucketPath?, favorites? }`. `items` is a map of `NoteTreeFile | NoteTreeFolder`. Manages the tree structure of `.out` files and sub-folders within a Note, plus layout preferences shared across the Note.

_Avoid_: "note.json", "manifest" (the file is literally named `outline.note`).

### Code Layers
- `src/webview/` — Browser (webview iframe). Plain JS. Editor UI, Outliner UI, HtmlMdConverter. Shared across all Providers.
- `src/shared/` — Node.js (Extension Host). TypeScript. Shared logic used by all three Providers (message handling, side panel management, paste/asset handling, path safety, S3 sync, translate).
- `src/*.ts` (root) — Provider entry points (`extension.ts`, `editorProvider.ts`, `outlinerProvider.ts`, `notesEditorProvider.ts`) and their direct helpers.

### Vendored Libraries
Pre-built bundles in `vendor/` (KaTeX for math rendering, Mermaid for diagrams). Vendored because VS Code webviews cannot load from CDN — all assets must be local.

### E2E Test (Playwright)
The primary (currently only) test layer. ~90 spec files in `test/specs/` that launch the VS Code extension in a real webview and exercise editor/outliner operations via Playwright. Unit tests are desired but not yet introduced.

## Flagged ambiguities

(none)
