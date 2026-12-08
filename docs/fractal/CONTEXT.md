# Fractal — Domain Language

## Language

### Note
A folder registered in the VS Code Activity Bar via "Fractal Notes". Contains one or more `.out` files and their associated pages/assets. The unit of cloud sync (S3).

### Outliner
A `.out` file. A tree of Nodes, shown in one of three modes (Outliner Mode / Database Mode / Mindmap Mode), with optional columns and Task Mode. Has two launch modes:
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
The three display modes of an Outliner, switched with the mode tag button in the header (it shows the current mode, e.g. **Database Mode ⇄**; a click goes Outliner → Database → Mindmap → Outliner). Stored as `viewMode` in the `.out` data: `'outliner'` (or absent) / `'database'` / `'mindmap'` — the same names as on screen. Before 1.4.2-rc.4 Database Mode was saved as `'table'`: it is read as `'database'` and written back as `'database'` (`OutlinerModel.normalizeViewMode`). A new Outliner always opens in Outliner Mode.
- **Outliner Mode** — the bullet tree.
- **Database Mode** — the tree as a table with user-defined columns (`columns` array in `.out` data). Comparable to a TreeViewTable. The code that draws and edits it says "table" (renderTableMode, table cells); the mode value is `'database'`.
- **Mindmap Mode** — the same tree as an editable SVG mindmap.
_Avoid_ (in UI text and docs): "Table View", "Table Mode", "Outline View", "Database view", "Mindmap view" — say Outliner / Database / Mindmap Mode.

### Tag
A `#tag` or `@tag` token parsed from Node text. Used for filtering and organization. Inline code and URLs are excluded from parsing.

### S3 Sync
Cloud backup/restore via AWS CLI (`aws s3 cp` spawned as child process). Two independent modes with separate UI buttons:
- **Note Sync** (`notes-s3-sync.ts`): syncs the entire Note folder. Configured via `outline.note` → `s3BucketPath`.
- **Outliner Sync** (`outliner-s3-sync.ts`): syncs a single Outliner (`<id>.out` + its `<id>/` pages folder) from the Outliner toolbar.

Both use a shared per-file mtime newer-wins engine (`s3-per-file-sync.ts`). Conflict resolution: auto (mtime newer wins) or confirm (user dialog on size mismatch). No `--delete` — files only on one side are preserved (uploaded or downloaded, never removed).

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
JSON format. Schema: `{ version, rootIds, nodes, title?, columns?, taskMode?, taskFilter? }`. `version` is always `1` (no migration logic exists; legacy array-format `nodes` is converted to object-map on load). Nodes are stored as an object map keyed by Node ID.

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
