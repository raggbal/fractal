<img src="media/icon.png" alt="Fractal Note" width="48" align="absmiddle"> Fractal Note — Markdown, Outliner, Database, Mindmap, Canvas — and all your files, in one place
=

> **Designed to feel like Notion — and to stay fully local and fast, like Obsidian.**

**A complete note-taking environment inside VS Code.** Fractal Note combines a **Notion-like WYSIWYG markdown editor**, a **Dynalist-like outliner (with Database / Mindmap modes)** and a **free-form canvas** (sticky notes, shapes, diagrams) in a single workspace. And **your notes and your documents live in one place** — keep any file (PDF, Word, Excel, PowerPoint, …) in the file tree, or **embed it directly into a markdown document or an outline node**, and **search its contents full-text** along with everything else. If your files have outgrown your folders — scattered across directories, always separated from the notes that reference them — **this is built for exactly that problem**. Organize it all into **Notes**, sync it to S3 or Google Drive — and it's built from the ground up for **working alongside AI coding assistants**.

![VS Code Marketplace](https://img.shields.io/visual-studio-marketplace/v/imaken.fractal?label=VS%20Code%20Marketplace)
![Open VSX](https://img.shields.io/open-vsx/v/imaken/fractal?label=Open%20VSX)
![License](https://img.shields.io/badge/license-MIT-green)
![GitHub Sponsors](https://img.shields.io/github/sponsors/raggbal?label=Sponsor)

🌐 **Website: [raggbal.github.io/fractal](https://raggbal.github.io/fractal/)** — also available as a **desktop app for macOS** (no VS Code needed).

📦 **Install:** [Desktop app (macOS)](#desktop-app-macos) · [VS Code extension](#vs-code-extension) · [AI agent plugin](#ai-agent-plugin) · [Web clipper (Chrome)](#web-clipper-chrome-extension)

---

## Why Fractal Note

- ✍️ **WYSIWYG Markdown** — Edit and read at the same time. No split preview, no raw markup. Tables (Excel-like editing, **cell merging included**), code blocks, Mermaid, math, draw.io — all rendered live.
- 🌲 **A real outliner** — Dynalist / Workflowy-style tree editing, with tag management, smooth filtering, and three modes: **Outliner / Database / Mindmap** — plus a **Gantt chart** next to the Database table.
- 📄 **Subpages** — Embed markdown pages as children of outline nodes or of other markdown pages. Build hierarchical documents like a Notion database.
- 🗺 **A canvas for boards and diagrams** — Sticky notes, shapes, flowcharts, UML and cloud architecture icons, lines that stay attached, frames and layers — plus link cards that jump to your pages. Keep a canvas in the tree, in a markdown page or on an outline node, and let AI agents draw on it too.
- 🤖 **AI-friendly by design** — External file changes are reflected on screen **in real time**. Let Claude Code, Cursor, or Kiro edit your notes while you keep working — your cursor position and in-progress edits are preserved.
- 🗂 **Notes** — Organize by folder ("note"). Files stay flat on disk while a virtual folder/file tree keeps everything structured on screen — including **arbitrary file attachments** (PDF, Excel, …). Cross-file full-text search — **including inside attached PDF / Word / Excel / PowerPoint files and any text-based attachment (HTML, JSON, …)**, with page / slide / sheet-cell hit locations and backlinks to the referencing nodes — tabs and history, Daily Notes.
- ☁️ **Sync with S3 or Google Drive** — Sync each note with your own AWS S3 bucket or with your Google Drive (sign in with Google), merge edits from several computers, and open the note on another computer.
- 🧩 **Beyond the editor** — A Chrome extension for clipping web pages, Amazon Translate integration, and published **AI skills** that let AI agents read and write your notes in Fractal Note (use Fractal Note instead of Obsidian).

`.md`, `.out` and `.canvas` files work standalone (in VS Code and in the desktop app), but Fractal Note shines when everything is connected in the **Notes manager**.

---

## 📦 Installation

Pick what you need — they all work on the same notes:

| | What it is | Where |
| --- | --- | --- |
| 🖥 [Desktop app (macOS)](#desktop-app-macos) | Fractal Note as a standalone app, no VS Code needed | [Apple Silicon `.dmg`](https://github.com/raggbal/fractal/releases/latest/download/Fractal-mac-arm64.dmg) · [Intel `.dmg`](https://github.com/raggbal/fractal/releases/latest/download/Fractal-mac-x64.dmg) |
| 🧩 [VS Code extension](#vs-code-extension) | Fractal Note inside VS Code and compatible editors | [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=imaken.fractal) · [Open VSX](https://open-vsx.org/extension/imaken/fractal) |
| 🤖 [AI agent plugin](#ai-agent-plugin) | Lets Claude Code, Codex and Kiro search, read and edit your notes — and draw on canvases | this repository (`agent-capability/install.sh`) |
| 🌐 [Web clipper](#web-clipper-chrome-extension) | Saves web pages into a note from Chrome or Edge | this repository (`chrome-extension/`) |

The same steps, with screenshots of the app, are on [the website](https://raggbal.github.io/fractal/).

### Desktop app (macOS)
Fractal Note as a standalone app — no VS Code needed. It runs the very same code as the VS Code extension, so your notes look and work the same in both.

- Apple Silicon (M1 or later) or Intel Mac, macOS 13 Ventura or later
- Not yet for Windows or Linux

1. **Download and open the dmg** — Download [`Fractal-mac-arm64.dmg`](https://github.com/raggbal/fractal/releases/latest/download/Fractal-mac-arm64.dmg) for Apple Silicon or [`Fractal-mac-x64.dmg`](https://github.com/raggbal/fractal/releases/latest/download/Fractal-mac-x64.dmg) for an Intel Mac, and double-click it. (Not sure? Apple menu → About This Mac: “Chip: Apple M…” is Apple Silicon, “Processor: Intel…” is Intel.)
2. **Drag it to Applications** — In the window that opens, drag `Fractal.app` onto the Applications folder.
3. **Open Fractal** — Open Fractal from Applications. The app is signed with an Apple Developer ID and notarized by Apple, so macOS only asks once whether to open an app downloaded from the internet — click **Open**.
4. **Start writing** — Fractal opens your notes list, `~/.fractal/default.fractal` — the same list the VS Code extension uses on this Mac. Add a folder as a note from the sidebar.

- **Update** — Quit Fractal, download the new dmg and replace `Fractal.app` in Applications. There are no automatic updates yet — see [Releases](https://github.com/raggbal/fractal/releases).
- **Settings** — **Fractal → Settings…** (⌘,) opens the settings screen: the same `fractal.*` settings as in VS Code, applied as you change them. They are saved in the app's own `settings.json` (**Help → Open Settings File**); VS Code's settings are not read.
- **Files outside a note** — the app also opens a `.md`, `.out` or `.canvas` that is not in a note, with the same editors and keys as in VS Code:
  - **Open** — **File → Open File…**, or in Finder **Open With → Fractal** (Fractal is offered there but is not made the default app — you can change that yourself in Finder's **Get Info**). A file opened while Fractal is running goes to the window you used last; one that is already open comes to the front. A file that belongs to a note opens in that note instead, so its links and images work
  - **New** — **File → New File → Markdown… / Outliner… / Canvas…** asks where to save the file first, then opens it
  - **Open Files** — these files are listed at the bottom of the sidebar: ● while there are unsaved changes, × closes, right-click for **Open in New Window**, **Reveal in Finder** and **Close**. The list stays when you switch to another `.fractal`
  - **Saving** — about 1 second after you stop typing, and ⌘S saves at once; changes another app or an AI agent makes are merged into the open file. If a file cannot be saved when you close it (or its window, or quit), Fractal does not close it but tells you why and asks: **Save Again**, **Save As…**, **Close Without Saving** or **Cancel**
- **Not in the desktop app yet** — translation, opening draw.io diagrams in an external editor, automatic updates. (S3 and Google Drive sync and their auto sync work as in VS Code, with the AWS and Google Drive settings of the settings screen; **File → Open Note from S3 / Google Drive…** brings a note to this Mac.)

![The desktop app with a markdown file opened from outside any note — Open Files at the bottom of the sidebar lists a .canvas, an .out and an .md](assets/images/desktop-open-files.png)

- **Uninstall** — Delete `Fractal.app`. The app's own data is in `~/Library/Application Support/Fractal`. Your notes are never touched.

### VS Code extension
The same Fractal Note inside VS Code and VS Code–compatible editors — on macOS, Windows and Linux (tested day to day on macOS).

- **VS Code Marketplace** (Visual Studio Code) — Open the Extensions view (`Cmd+Shift+X` / `Ctrl+Shift+X`), search for **“Fractal Note”** and click **Install**. Or [open it in the Marketplace](https://marketplace.visualstudio.com/items?itemName=imaken.fractal), or run:
  ```bash
  code --install-extension imaken.fractal
  ```
- **Open VSX** (VSCodium, Cursor, Kiro, Gitpod, Eclipse Theia and other editors that use the Open VSX Registry) — search for “Fractal Note” in the editor's extensions view, or [open it in Open VSX](https://open-vsx.org/extension/imaken/fractal).
- **From a VSIX** — Download `fractal-<version>.vsix` from [Releases](https://github.com/raggbal/fractal/releases/latest), then:
  ```bash
  code --install-extension fractal-<version>.vsix
  ```
- **From source**
  ```bash
  git clone https://github.com/raggbal/fractal
  cd fractal
  npm install
  npm run compile
  # press F5 to launch in debug mode
  ```

### AI agent plugin
An MCP server and a skill that let **Claude Code, Codex and Kiro** search, read and edit your notes — outlines, markdown pages, databases, canvases, attachments — with the same code as the app, so the result is the same as doing it on screen ([🤖 AI skills](#-ai-skills--make-fractal-note-your-agents-notebook)).

- Node.js 18 or later, git
- Built from this repository

1. **Get the repository**
   ```bash
   git clone https://github.com/raggbal/fractal && cd fractal && npm install
   ```
2. **Install the plugin** — Builds the plugin and installs it into every agent it finds: Claude Code and Codex as a plugin, Kiro as a Power. For Antigravity it prints the command to set by hand.
   ```bash
   agent-capability/install.sh
   ```
   Only some agents: `--only claude,codex,kiro`. See what it would do: `--dry-run`.
3. **Start a new session** — The tools (`fractal_search`, `fractal_get`, `fractal_add`, …) appear in a new session (Claude Code: or `/reload-plugins`). Ask, for example, “Summarize this week's meeting notes in Fractal”.

- **Install by hand** — After `npm install` and `npm run build:mcp` in the repository:
  - Claude Code: `/plugin marketplace add <repo>/agent-capability` → `/plugin install fractal@fractal-local`
  - Codex: `codex plugin marketplace add <repo>/agent-capability` → `codex plugin add fractal@fractal-local`
  - Kiro: `kiro-cli powers install <repo>/agent-capability/plugin` (or Powers → Add Custom Power → Import power from a folder)
- **Update** after `git pull`: `agent-capability/install.sh --update`
- **Remove**: `agent-capability/install.sh --uninstall`. Details: [agent-capability/README.md](agent-capability/README.md)

### Web clipper (Chrome extension)
Saves any web page into a note — straight from Chrome or Edge, without VS Code ([🌐 Chrome extension](#-chrome-extension-web-clipper)).

- Chrome or Edge (or another Chromium-based browser)
- Your notes list (`.fractal`) from the desktop app or the VS Code extension
- Not in the Chrome Web Store yet — you load it from this repository

1. **Get the repository** — No build needed.
   ```bash
   git clone https://github.com/raggbal/fractal
   ```
   Without git: **Code → Download ZIP** on GitHub, and unzip it.
2. **Load it into Chrome** — Open `chrome://extensions`, turn on **Developer mode** (top right), click **Load unpacked** and choose the `chrome-extension` folder of the repository. Its Settings open by themselves the first time (later: right-click the clipper's icon → **Options**). The language is at the top right.
3. **Choose your `.fractal`** — Click **📄 Choose .fractal…** and choose the notes list Fractal uses, `~/.fractal/default.fractal` by default. `~/.fractal` is a hidden folder: on a Mac, press **⌘⇧G** in the dialog and type `~/.fractal`. The clipper reads your notes from it every time, so notes you add in Fractal show up by themselves.
4. **Enable your notes** — Chrome lets an extension write only into folders you choose yourself, so a yellow box in Settings lists the folders to choose (for example `~/workspace/fractal`). Click **Choose…** next to one: it copies the path and opens the folder dialog, which opens wherever it was last. Press **⌘⇧G**, paste with **⌘V**, press Enter, click **Select**, and let Chrome edit files. Every note inside that folder shows **✓ Ready**. Notes of another computer in the `.fractal` (such as `/home/ec2-user/…` on a Mac) say so and are left out. Click ☆ on a note to show it first in the popup.
5. **Clip** — On any page, click the clipper's icon, pick the note and where in it (an outliner or a markdown page), and click **📌 Bookmark**. **`Alt+Shift+F`** saves to the place you saved to last, without opening the popup.

- **If Chrome forgets the permission** (for example after a restart) — the yellow box shows **Allow again** for that folder. One click brings all its notes back.
- **Update** — `git pull` (or a new zip), then click **↻** on Fractal Web Clipper in `chrome://extensions`. Your settings stay.
- **Uninstall** — Click **Remove** in `chrome://extensions`. Your notes are never touched.
- Details (in Japanese): [chrome-extension/README.md](chrome-extension/README.md)

### Optional: AWS credentials (S3 sync & translation)
Core features work without AWS. S3 sync and Amazon Translate use one set of AWS settings:

- **If the AWS CLI works on your computer, set nothing.** Fractal uses the same credentials as the CLI — environment variables, the `default` profile in `~/.aws` (or `AWS_PROFILE`), SSO (`aws sso login`), and so on. The AWS CLI itself is not needed: the built-in AWS SDK reads the same files.
- **Otherwise, set an access key:** `fractal.awsAccessKeyId` and `fractal.awsSecretAccessKey`.
- **Region:** `fractal.awsRegion` (e.g. `ap-northeast-1`). Empty = the region of your AWS CLI profile, else `us-east-1`. S3 sync follows the bucket's region by itself.
- **Where on S3:** each Fractal has its own **S3 location** (`my-bucket`, or `my-bucket/prefix`) in its Fractal Settings. Its notes then go to `<S3 location>/Fractal/<note folder name>`, and **Open Note from S3 / Google Drive** lists the notes there (see below). There is no common bucket setting any more — the `fractal.s3Bucket` of earlier versions is not used and not moved; enter the S3 location in each Fractal's settings.

The old separate settings (`fractal.s3AccessKeyId` …, `fractal.transAccessKeyId` …) are moved to these automatically. If your S3 key and translation key were different, the S3 key is kept for both, and a dialog tells you that the translation key is no longer used. Note: connections through an HTTP(S) proxy are not currently supported for these features.

---

## Key visuals

### In VS Code
Fractal Note lives in the activity bar: pick a notes list and a note on the left, and the note opens in an editor tab — the note tree, an outline, and a page in the side panel.
![Fractal Note in VS Code: the Fractal List and Notes views on the left, a note with its tree, an outline and a page in the side panel](assets/images/vscode-overview.png)

### Markdown editor
A markdown editor with the same pleasant writing feel as Notion. Every basic markdown element is available, plus extended features like code blocks, math blocks, Mermaid blocks, embedded draw.io diagrams, and text color — covering everyone's markdown needs.
It also supports Notion-style **subpages** (distinct from plain links), so you can manage markdown hierarchically.
![Markdown editor with a subpage open in the side panel](assets/images/1785072634683.png)

### Outliner editor
A Dynalist-class outliner. Folders, tags, and full-text search across both outline node text and markdown bodies.
The same outline can also be switched into **Database mode** (a Notion-like table) and **Mindmap mode** (an editable SVG mindmap).
![Outliner with the note tree and a page in the side panel](assets/images/1785071780563.png)

---

## ✨ Core concept

**Manage Markdown, Outliner, Database, Mindmap and Canvas in one place — like Notion.** In Fractal Note these five kinds of content aren't separate tools; they connect inside the same note — hang markdown pages and canvases off outline nodes, view the same outline as a database or a mindmap, put link cards to your pages on a canvas, and search across all of it. And your data stays plain `.md` files and JSON.

| Content | Storage | Summary |
| --- | --- | --- |
| **Markdown** | `.md` | Notion-like WYSIWYG editor. Edit and read in a single view. Hierarchy via subpages |
| **Outliner** | `.out` | Dynalist-like tree editing. Tags, tasks, search |
| **Database** | `.out` (view) | The same outline as a Notion-like table. Text / tag / date columns |
| **Mindmap** | `.out` (view) | The same outline rendered and edited as an SVG mindmap |
| **Canvas** | `.canvas` | A free-form board: sticky notes, shapes, lines, frames, layers, images and link cards. On its own, in a markdown page or on an outline node |

Tying it all together is **Notes** — a folder-scoped workspace (virtual tree, cross-file search, tabs, Daily Notes, S3 / Google Drive sync). Markdown pages open from both the markdown editor and the outliner. Subpages open in the **side panel** by default, or as standalone documents in a **new tab**.

**Every file lives in one place, and moves freely.** Not just `.md`, `.out` and `.canvas` — attach any file (PDF, Excel, images, …) to a note, and move it between the **note tree, outliner nodes, and markdown documents** with simple drag & drop or copy/cut/paste shortcuts. Ownership follows the move automatically, links keep working, and cross-note moves copy the assets for you — no manual file wrangling.

---

## 📝 Markdown editor (.md)
A Notion-style WYSIWYG editor. What you see is exactly what's in the file.
![Markdown with a draw.io diagram, a Gantt chart and a table](assets/images/1785071877602.png)
![Markdown with a Mermaid sequence diagram and a checklist](assets/images/1785072859352.png)

### Editing
- **Seamless live preview** — Markdown renders the moment you type it. Switch to **source mode** anytime (`Cmd+.`)
- **Headings, lists, task lists, quotes, horizontal rules** — all standard markdown, keyboard-first
- **Tables** — Excel-like cell selection: click selects a cell, arrows move, Shift+arrows / drag / Shift+click select ranges, and cmd+c/x/v interoperate with spreadsheets (TSV + HTML both ways). Enter/typing edits a cell; Tab moves right (last cell appends a row). Merge/unmerge cells from the toolbar (persisted as GFM-compatible markdown with a marker comment), filter rows with the toolbar search box (display-only), resize columns by dragging cell edges, and toggle the header row on/off — all markdown stays compatible with other viewers
- **Blocks inside list items** — Quote and code blocks can live inside a list item's continuation lines (Shift+Enter), created via `> ` / ` ` ``` autoformat, the palette, or shortcuts, and they survive markdown round-trips
- **Code blocks** — Syntax highlighting for 24+ languages, expandable into a VS Code editor tab
- **Inline formatting** — Bold, italic, strikethrough, inline code, smart link creation
- **Action palette** (`Cmd+/`) — Every formatting and insert action in one searchable menu

### Attachments & media
- **Images** — Paste or drag & drop. Full-screen lightbox with pinch-zoom and pan. Max display width is configurable
- **File attachments** — Drop any file (PDF, Excel, …) to insert a `[📎 filename](path)` link. Click to open — Office files (Word / Excel / PowerPoint), PDF, HTML, images and text/code files in the built-in viewer, everything else in the OS default app. Links show a file-type icon (📕 pdf / 📘 doc / 📗 xls / 📙 ppt / 🌐 html). The link text is editable like any other link; copy/cut a fully selected link text and it travels *as a link*, and dragging the 📎 icon moves the link within the document or out to the notes tree
- **Attachments panel** — Lists every image and file referenced in the document, with Open / Copy Path

### PDF export
- **One click to PDF** — Toolbar / side-panel button (or `Fractal Note: Export to PDF`) turns the current markdown into a print-ready PDF, rendered exactly like the editor (Mermaid, math, colors, checkboxes included)
- **Smart page breaks** — Breaks before `h1`/`h2` by default, but not before the first `h1` or the first `h2` right after an `h1` — chapters flow naturally
- **Your own stylesheet** — `fractal.pdfStyles` (array of CSS file paths) is applied after the built-in print style, so your rules win. Page breaks are plain CSS (`break-before`), so you can disable or extend them freely
- **Local & dependency-free** — Uses your installed Chrome/Edge headlessly; no network access during export, nothing added to the extension bundle
- **Canvases too** — A canvas saves itself as PNG, SVG or a one-page PDF from the **Export** menu of its toolbar, with the same Chrome / Edge — see [Canvas → Export](#-canvas-canvas)

### Export bundle — take a document out of the note
Notes keep files flat with note-relative links, so copying a single `.md` out by hand breaks its images and subpages. **Export bundle** packs everything into one portable folder:
- Right-click an outliner node (or use the side-panel button on a markdown page) → **Export bundle**
- The page plus its **subpages (recursive), linked pages, images, and attachments** are copied into a single folder, with all links rewritten to be self-contained — ready to share, publish, or drop into another tool

### Diagrams & math
- **Mermaid** — Rendered inline; click to edit the source
- **KaTeX math** — Display-mode formulas re-render live; both ```` ```math ```` blocks and `$$...$$` blocks (Typora/Obsidian compatible), CJK/Hangul-friendly rendering

### Embedded draw.io

Create and edit draw.io diagrams without leaving VS Code.

- **Create** — `Cmd+/` → **Insert Drawio Diagram** generates an empty diagram and inserts it as an image at the cursor. Dragging & dropping existing `.drawio.svg` / `.drawio.png` files also works
- **File format** — Diagrams are saved as `.drawio.svg` (a real SVG with draw.io's editing data embedded inside). They render as images on GitHub as-is and stay editable in any draw.io client. They're embedded in the document as ordinary `![]()` images, so compatibility with other markdown editors is preserved
- **Edit** — Hover a diagram to reveal three buttons:
  - **Open in VS Code** — Open it in a VS Code tab. With the [Draw.io Integration extension](https://marketplace.visualstudio.com/items?itemName=hediet.vscode-drawio) (hediet.vscode-drawio) installed, the draw.io editor opens right inside that tab (recommended)
  - **Open in External** — Open it in an external app. draw.io Desktop is preferred if installed; otherwise the OS default app is used
  - **Copy Path** — Copy the absolute path to the clipboard
- **Automatic re-render** — However you edited it, the diagram in your open document redraws itself the instant you save. A seamless edit loop — just bounce between editors

### Subpages
Embed markdown pages inside markdown pages, like Notion. A subpage isn't a mere link — it's **owned by its parent**, and that ownership follows the parent everywhere:
![A markdown page and its subpage, with the subpage's outline, in the side panel](assets/images/copy-1786518687773-1786518644715.png)
- `Cmd+/`** → Add Page** (or `Cmd+N`) — Create a child markdown page and insert a link at the cursor
- Click a `.md` link to open it in a **Notion-style side-peek panel** with full WYSIWYG editing, including back/forward navigation (`Opt+←` / `Opt+→`)
- `Cmd+Shift+click` (Windows / Linux: `Ctrl+Shift+click`) to open it in a **new tab** — the same modifier works on note-tree rows (anywhere on the row) and on the outliner's 📄 / 📎 icons, or use **Open in new tab** from the right-click menu
- Pages within pages — build hierarchies as deep as you like
- **Subpages travel with their parent** — copy a parent (node copy/paste, cross-note paste, "Move to Other Note") and its subpages are duplicated or moved along with it, images and attachments included, with links rewritten so nothing breaks. Delete the parent and orphaned subpages are collected by Clean Unused Files
- **Canvases in a page** — in a note, `Cmd+/` → **Add Canvas** creates a canvas that belongs to the page, like a subpage, and shows a picture of it at the cursor (redrawn whenever the canvas changes). Double-click the picture (or its **Open** button) to edit the canvas; `Cmd+Shift+click` or a middle-click opens it in a new tab ([🗺 Canvas](#-canvas-canvas))

### AI-friendly: live sync of external changes
When an AI assistant (Claude Code, Cursor, Kiro, …) — or anything else — modifies the file you have open:

- **Block-level DOM diffing** — only the changed blocks are patched; your cursor position and in-progress edits survive
- Your edits and the AI's edits **coexist safely** in the same document
- `Cmd+L` — send the selected text to the AI chat. `Cmd+Shift+.` opens the file in the VS Code text editor

### Standalone mode
- **In VS Code**, set Fractal Note as your **default editor for `.md`** (or pick it with **Open With…**) and edit any markdown on your machine — no note workspace required. `.out` and `.canvas` files open in Fractal Note by default
- **In the desktop app**, open markdown, outlines and canvases outside a note from Finder or **File → Open File…** — see [Files outside a note](#desktop-app-macos)
- For standalone files you can **choose where images and attachments are saved** (stored in a hidden `.fractal.json` file next to the markdown — the markdown body itself is never touched, so other editors never see it)

---

## 🌲 Outliner (.out)
A Dynalist-like outliner. The same data from four perspectives.

#### Outliner mode
![Outliner mode](assets/images/1785071590698.png)

#### Database mode
![Database mode with a page in the side panel](assets/images/1785071543294.png)

#### Mindmap mode
![Mindmap mode](assets/images/1785071464193.png)

### Three modes
The tag next to the search box shows the current mode (for example **Database Mode ⇄**); click it to switch to the next one (Outliner → Database → Mindmap):

1. **Outliner mode** — Classic bullet tree. Unlimited nesting, collapse/expand, subtree scoping with breadcrumbs
2. **Database mode** — Your outline as a Notion-like database (tree table). Text and tag (multi-select) columns, plus optional **Date / Date & Time columns** with a native date picker. An experimental **DB link** column links rows of two outlines (`.out`) in the same note both ways, like a Notion relation: adding the column also adds a reverse column to the other outline, and a link picked on either side shows on both. The links live in the note's `outline.relations` file (not in the cells), clicking a link in the selected cell jumps to that row (Cmd/Ctrl+click: new tab), a column can be hidden from its menu, and deleting it removes the link on both sides
3. **Mindmap mode** — The same `.out` rendered as an SVG mindmap. Four layouts (radial / left / right / balanced), keyboard-centric editing (navigation, sibling/child insert, swap, type-to-edit, copy/cut/paste with descendants), node colors and shapes, boundaries (groups), relationship lines — plus image attach/delete and drag & drop of 📄/📎 nodes to and from the note tree and markdown editors

**Gantt chart in Database mode** — the **Show Gantt chart** button next to the mode tag shows a time axis to the right of the Database table (remembered for each `.out`). The table on the left is the Database table itself — column widths, adding columns, Tab / Shift+Tab, dragging nodes and the cell keys all work as usual — and every row of the chart lines up with its row of the table (wrapped text, collapsing, scrolling). Drag the border between them to change the width. Showing the chart adds the start / end date and assignee columns (columns with the same name are used); while it is shown the start and end columns cannot be removed. Drag on a row to draw a bar, drag it to move, drag an end to stretch; bars show the node's text (it runs past the end of a short bar), day / week / month scales and a line for today. Parent bars span their children (drawn as tall as the others, with the name inside and small notches at both ends). Drag from the end of a bar to another bar to link them ("when this finishes, that starts") — the links are drawn with right angles only (down from under the bar, then right into the start of the next one); moving a task — or typing a later date in the table — pushes the tasks after it so they never overlap, and links that would go round in a circle are refused. A link that stops making sense later (the task was moved under the one it waits for, or two computers added opposite links) is drawn red and dashed and ignored; right-click it to remove it. An outline saved in the Gantt mode of 1.4.3-rc.13 / rc.14 opens in Database mode with the chart shown

**Parent bars: auto or independent** — a parent without dates of its own follows its children (its start / end cells show their first to last day in lighter text and are saved that way); a parent with its own dates is independent (📌) and keeps them when children are added, moved or removed — a thin line under its bar shows its children's span, red with a ⚠ where they run outside it (a later task waits for the parent's own end). Drag the middle of a parent bar to move it with its children; drag an end (or Option / Alt + drag) to give it its own dates; right-click it or its ⚠ to fit it to its children again (Delete does the same), and right-click a child to align its start / end with its parent's. Typing a parent's date in the table also makes it independent (the other date keeps the value shown). Outlines from 1.4.3-rc.13 – rc.17 whose parents already had both dates (hidden behind the bar drawn from the children) now show those parents as independent; a date typed in rc.13 – rc.17 on a parent this version keeps auto is computed from its children again here — to keep it, type it again or drag the bar's end in this version

![Database mode with the Gantt chart: start / end dates, assignees and status in the table, bars with dependency lines and parent bars on the right](assets/images/gantt-chart.png)

![A DB link column: each beta partner is linked to rows of the Launch Schedule outline — the list of that outline's rows is open on one cell](assets/images/db-link.png)


### Organize with tags & search
- `#tag` and `@tag` are auto-highlighted; click to filter instantly
- **Pinned tags** — Turn frequent tags into one-click filters
- **Dynalist-compatible search** — AND, OR, NOT, `"phrases"`, `#tag`, `in:title`, `has:children`, `is:page`, `is:task` — with smooth incremental filtering

### Attach anything
- **Markdown subpages** — Turn any bullet into a page (`@page`) and edit it in the side panel's full WYSIWYG editor. Manage hierarchical markdown like a **Notion database**
- **Images** — Paste with `Cmd+V`, or drop image files onto a node (Finder / Explorer). Thumbnails appear under the node; drag to reorder, double-click to zoom. Dropped between two nodes, each image becomes its own 📎 node instead (stored in `files/`)
- **Files** — Attach any file type to a node. 📎 nodes open Office / PDF / HTML / images / text in the built-in viewer, everything else in the OS default app
- **Canvases** — In a note, right-click a node → **Make Canvas** (or type `@canvas`, like `@page`) to give it a canvas. The node shows the canvas icon and title (in the mindmap too): click the icon (or press `Cmd+Enter`) to open it; `Cmd+Shift+click`, a middle-click or `Cmd+/` opens it in a new tab. Right-click it for **Open Canvas**, **Open canvas in new tab**, **Reveal in Finder**, **Copy Canvas Path** (like **Copy Md Path** of a page and **Copy File Path** of a 📎 file) and **Remove Canvas** (the file stays until Clean Unused Files collects it)
- `.md`** import** — Import Notion / Obsidian exports as page nodes. Images are copied automatically and paths rewritten
- **Import a whole folder** — Pick any folder and its contents come in as a node hierarchy: subfolders become nodes, `.md` files become page nodes, everything else becomes 📎 attachments. The files are **copied into the note** (not referenced), so the outline is self-contained. Hidden entries and symlinks are skipped
- **Export a folder** — The mirror image: write any subtree back out as **real folders and files**. Nodes with children become folders, leaf nodes become `<node text>.md` or their attachment, and a node's own attachments land directly in its folder. Existing files at the destination are never overwritten (a counter is appended instead)
- **Right-click a node** for the Import / Export folder actions as well as the ≡ header menu — the right-clicked node is the target

### Tasks
- `- [ ]` / `- [x]` checkboxes with rich keyboard support (`Cmd+Shift+X` to toggle)
- **Task mode** — New root nodes automatically get checkboxes
- **Task filter** — Hide completed subtrees with one click
- **Archive to Daily Notes** — Move finished tasks (with their pages, images, and files) under today's Daily Note, tagged `#TASK #DONE`

### Editing basics
Enter / Tab / Shift+Tab work the way you expect. Multi-select indenting, node moves (`Cmd+Shift+↑/↓`), subtext (`Shift+Cmd+Enter`), inline formatting, clickable links, navigation history (`Opt+←/→`), and full undo/redo. See "Key shortcuts" below for details.

---

## 🗺 Canvas (.canvas)
The third kind of file next to markdown (`.md`) and outlines (`.out`): a free-form board for sticky notes, text, shapes, diagrams, images and links to your pages — with pan, zoom (10–400%), box select, copy & paste, undo / redo and a minimap. It is saved as you edit.

- **Create one** — in a note: **+canvas** or **New Canvas** in the tree, `Cmd+/` → **Add Canvas** in a markdown page, or **Make Canvas** (or `@canvas`) on an outline node. Outside a note: **Fractal: New Canvas** in VS Code, **File → New File → Canvas…** in the desktop app. A canvas opens in a Notes tab, as a VS Code editor for `.canvas` files, and in the desktop app

![A canvas with an architecture diagram drawn by an AI agent (fractal_diagram), sticky notes in a frame and link cards to pages of the note](assets/images/canvas.png)

### Placing things
- **Toolbar** — **Shapes**, **Sticky note**, **Text**, **Rectangle**, **Ellipse**, **Diamond**, **Frame**, **Image**, **File** and **Line (L)**. Click a sticky note, text, shape or frame to place it in the middle of the view, or drag it onto the spot you want (Esc cancels); **Image** and **File** let you pick files, and **Shapes** opens the shape list
- **Right-click an empty spot** — a row of buttons places a sticky note, text, rectangle, ellipse, diamond, **Shapes…**, frame, line, image, file or **Place link…** right there, on the current layer; a sticky note or text is ready to type (←→, Enter and Esc work too). Double-clicking an empty spot adds a sticky note there
- **Connection handles on four sides** — a selected item shows a handle on each side: drag it onto another item (or a line) to connect them, drop it on an empty spot to pick what to create and connect there (including **Line only**), or just click it to add a connected item on that side
- **Drawing with the keyboard** — with one item selected, `Cmd+arrow` (two arrows for a diagonal) lists what to add in that direction; `↑↓` and `Enter` add it 60 px away, connected and selected, so you can keep going. `Option+arrow` selects the nearest item that way, `Tab` / `Shift+Tab` the next / previous one
- **Just start typing** — with one sticky note, text, shape or frame selected, type to add to the end of its text (Japanese, Chinese and other input methods work from the first character); `Enter` edits, `Esc` stops editing

### Sticky notes, shapes, flowcharts and UML
- **Shapes panel** (**Shapes** in the toolbar) — **Basic** (rounded rectangle, triangle, parallelogram, hexagon, cylinder, cloud, callout), **Flowchart** (process, decision, terminator, data, document, database) and **UML** (class, interface, actor, use case, component, package, note, lifeline, activation, initial / final node, fork / join bar), searchable by name. Click a shape to place it in the middle of the view or drag it where you want it — or pick **Shapes…** from a connection handle to place one already connected. The floating panel's **Shape** switches a shape to any other
- **Floating panel** — selecting something shows a small panel above it with just what you can do with that selection (color, shape, layer, stacking order, open, line style…)
- **UML** — a class has name, attributes and operations compartments you edit separately (`Tab` moves to the next). A lifeline's length changes with the handle at its bottom; messages attach at the height where you let go and stay there, and activation boxes snap onto a lifeline and move with it

### Lines
- **Draw anywhere** with **Line (L)** — each end attaches to the item under it (at that spot, kept when the item is resized; near the center it snaps to the center), to another line, or stays free. A selected line shows its ends: drag one onto an item or a line to re-attach it, onto an empty spot to detach it (hold Option/Alt to skip lines)
- **Styles** — right-click a line (or use the floating panel): arrowheads at the start and at the end (arrow, hollow triangle for generalization, hollow diamond for aggregation, filled diamond for composition, or none), **Reverse direction**, solid / dashed / dotted, thin / normal / thick, color, a label (`Enter` on a selected line edits it) and **Line shape**: straight, elbow or curved. Two lines between the same two items are drawn apart
- **Bend points** — set **Shape (automatic / manual)** to **Manual** to shape a line by hand: drag the small dot in the middle of a segment to add a bend point (on an elbow line it moves the segment in parallel), drag a point to move it, double-click it to delete it; **Reset shape** starts over
- **Straight with Shift** — hold Shift while dragging an item and it snaps to where its lines become horizontal or vertical (a guide shows; an item without lines moves only across or only down); hold Shift while drawing a line or dragging an end to snap it to 0°, 45° or 90°
- **Lines on lines** — an end attached to another line keeps its place when you lengthen or shorten that line, and moves along when the line moves — so a message between two lifelines drawn as lines stays level

### Frames, layers and several items
- **Frames** — click the empty area inside a frame to select it (the innermost one when frames are nested), or drag there to move it with everything inside (Option/Alt+drag box-selects inside it instead). The floating panel sets its **Corners** (rounded / square), **Color…** (line and fill together or separately — 20 colors, transparent or any other color) and line style (dashed / solid). Frames are always drawn under what is in them
- **Icon frames** — right-click a placed icon → **Make into a frame**: a square frame with the icon small in its top-left corner, colored with the icon's main color — like the groups of a cloud architecture diagram. **Remove icon** takes the icon off the frame
- **Layers** — the **Layers** panel adds, renames, reorders, hides, locks and deletes layers; new items go to the current layer, and **Move to layer** (right-click or the floating panel) moves the selection. Hidden layers are not drawn or selected; locked layers are drawn but cannot be selected, moved or connected to
- **Several items** — drag on an empty spot to box-select, Shift+click to add. The floating panel aligns them (left, center, right, top, middle, bottom — from 2 items) and spaces them evenly (horizontally or vertically — from 3 items)
- **Stacking order** — **Bring to front**, **Bring forward**, **Send backward**, **Send to back** (toolbar, floating panel, right-click, `Cmd+]` / `Cmd+[`); frames stack by themselves

### Images, icons, files and link cards
- **Images** — paste, drop or pick (**Image**) images, or paste an image file's path; they are copied into the note's `images/` (up to 20 MB each)
- **Icons** — **Shapes → Icons** lists your icon libraries (the AWS, Azure and Google Cloud icons, or your own SVG / PNG folders) with a search box; a placed icon keeps its name under the picture and connects like any item. Setting up the libraries: [Canvas icon libraries](#-settings) under Settings
- **Files** — drop, paste or pick (**File**) any file to place a file card (icon, name and size), copied into the note's `files/` (up to 50 MB); double-click opens it like an attachment in the tree
- **Link cards** — drag a markdown, an outline, a canvas or an attachment from the Notes tree (or from search results), right-click → **Place link…** (a searchable list of the note's files, outline pages and — with **Include subpages** — subpages), or paste an In-App link or a file's path. The card shows the document's current title (and the beginning of a markdown); double-click opens it, `Cmd+click` opens it in a new tab, and in Notes **Open in side panel** (`Cmd+/`) shows a markdown or a viewable file next to the canvas. A card whose document is gone stays and says *Not found*

### Export
- **The whole canvas** — the toolbar's **Export** menu has **Copy as image**, **Save as image…** (PNG / SVG) and **Save as PDF…** for every visible layer — nothing needs to be selected, and read-only canvases work too. The PDF is one page the size of the drawing and stays vector (text, lines and shadows are not turned into pictures), so it stays sharp when you zoom in. It uses the same installed Chrome / Edge as markdown export (`fractal.pdfBrowserPath`). The long side of the page is capped at 200 inches (a larger canvas is scaled down on the page); a canvas too large to print in time tells you to use **Save as image…** instead
- **Just the selection** — right-click a selection (or **More actions** in its floating panel) → **Copy as image** / **Save as image…** exports the selected items and the lines between them

### In notes, search and AI
- **Canvases travel like subpages** — drag a canvas, or copy / cut and paste it, between the tree, outlines, markdown pages and other notes; its images and files go with it (the documents behind its link cards do not). Clean Unused Files keeps the images and files a canvas uses
- **Search** — the Notes search finds text on canvases (sticky notes, shapes, frame names, line labels) in its own **Canvas results** section; a click opens the canvas with that item selected in the middle of the view. `ext:canvas` searches only canvases
- **Changes from outside** — when an AI agent, another window or a sync writes a canvas you have open, the change is merged with yours: your last edit and your undo history are kept. A canvas whose file is broken shows *This canvas cannot be opened.* and is never overwritten; one made by a newer version of Fractal opens read-only
- **AI agents can draw** — with the [plugin](#-ai-skills--make-fractal-note-your-agents-notebook), `fractal_canvas` writes sticky notes, shapes, lines, frames and layers through the same code as the screen, and `fractal_diagram` draws whole diagrams — architecture, flowchart, tree, mindmap, sequence, timeline, cards, class / ER — laid out and styled by Fractal, then checks them and looks at them as a picture

---

## 🗂 Notes — where everything connects

Fractal Note organizes information into **notes**. Just register any folder from the activity bar.
![Notes in VS Code: a note in Database mode](assets/images/1785087018130.png)

- **Structure without lock-in** — Files are stored **flat** on disk while you organize `.out`, `.md`, `.canvas` and **any other files** in a **virtual folder/file tree** with drag & drop. Your data stays plain files
- **Import anything** — drag a .md from Finder **or the VS Code Explorer** (hold Shift for Explorer drops) onto the file tree to copy & register it into the note; drop **any file** (PDF, Excel, zip, …) to store it in the note's shared `files/` folder — click to open (Office / PDF / HTML / images / text in the built-in viewer, anything else in the OS default app; on a remote VS Code server this becomes a browser download)
- **Files flow everywhere** — drag a tree file, an outliner 📎/page node, or a markdown 📎/subpage link onto any outliner or markdown editor (main pane, side panel, or tree item) — or back into the tree. Grab an outliner **node's bullet** and that node's own attachments (md page / 📎 files) travel with it — no need to aim at the small icons; a node's descendants' attachments stay where they are. Within a note the physical file never moves (only its owner changes); across notes the file is copied to the destination and the source copy is kept until Clean Notes collects it
- **Markdown moves carry their assets** — when a markdown file travels across notes, between the tree and a linked folder, or between folders inside a folder view (drag & drop or Duplicate), its images, 📎 attachments, and subpage markdowns (recursively) are copied along with it, and the layout converts automatically: a note's flat shared `images/` / `files/` ⇄ `images/` / `files/` folders next to the md in a linked folder. **Safety rule**: only files inside the source's own territory are followed — a note's asset folders, or anywhere inside the linked folder for moves out of a folder link. References that escape it (absolute paths or `../` beyond the boundary) are never copied; the link text is left untouched. This stops a crafted markdown from smuggling arbitrary local files (SSH keys, password files, …) into a note, where they would otherwise ride the S3 sync. Plain clipboard copy & paste of markdown text is unaffected
- **HTML carries its images and files too** — when an HTML file comes into a note (dragged from the VS Code Explorer with Shift, **Import any files…**, **Import folder** or a folder drop, from a linked folder, or MCP `fractal_attach`) or travels between notes and linked folders (copy & paste, drag & drop, Duplicate, Move to Other Note, Export folder), the local images it references are copied to `images/` and every other local file it links — CSS, scripts, fonts, PDFs, other HTML pages (followed recursively) — to `files/`, and the HTML's URLs are rewritten to point at the copies. Inside a note the HTML lives in `files/` and refers to images as `../images/…`; in a linked folder `images/` and `files/` are created next to the HTML (when you move or copy inside the same linked folder, pages it links to with `<a href>` stay where they are and the links point at them). The same safety rule as markdown applies: only files inside the HTML's own folder are followed (the note or the linked folder when it moves inside them); references outside keep their URL and you get a notice. Nothing else in the HTML changes (a Shift_JIS page stays Shift_JIS). The built-in viewer now shows those images, styles and fonts, and Clean Notes counts what an HTML uses, so its images are never offered for deletion while the HTML is in use. Finder drops work in the desktop app; in VS Code a Finder drop carries only the file's content (VS Code does not say where it came from), so the HTML comes in alone and a notice tells you to drag it from the Explorer instead
- **The outliner has two clear modes** — **node edit mode** is the default (you have a caret and typing goes into the node); selecting nodes puts you in **selection mode**, where the **caret disappears** and printable keys do nothing instead of damaging the node. Selection mode is entered with `Cmd/Ctrl+click`, `Shift+click`, `Shift+↑↓` or the second `Cmd+A`, and left with `Esc`, a bare `↑` / `↓`, or a plain click. Selected nodes are **amber** while a text range stays blue, so the two `Cmd+A` stages are told apart by hue (the file tree, folder views and mindmap keep their blue selection)
- **Copy & paste between the outliner and a linked folder** — `Cmd+C` in a folder view then `Cmd+V` on an outliner node **duplicates** those files as siblings right after the node (a multi-selection is reproduced). `Cmd+C` on outliner nodes then `Cmd+V` in a folder view duplicates them there: onto a folder row puts them **inside** it, onto a file row puts them **at the same level**, onto empty space puts them at the root. `Cmd+C` → `Cmd+V` **within** a folder view duplicates in place. Dragging still **moves**; the clipboard always **duplicates**. Pasting rich text copied from another application never triggers this — the source is verified against what you actually copied (or the file you have open) before anything is read from disk
- **Link local folders** — register any folder on disk as a 🔗 **folder link** (`+linkfd`) and browse it in a built-in **folder view**: filter by name, create / rename / duplicate / delete (delete always via the OS trash), open markdown in the side panel and viewer-supported files (Office / PDF / HTML / images / text) in the built-in viewer — a single click on a file's 📄/📎 icon opens it too. The view **live-reloads** when files change on disk (builds, AI edits, …), and a 👁 header toggle shows hidden dotfiles when you need them (persisted per folder link; note that this can reveal sensitive folders like `.git` or `.ssh`). Drag files between the folder view and the **file tree** and the drop **duplicates** — the original stays exactly where it was, including a markdown's accompanying images / attachments / subpages. Drops between the folder view and **side-panel markdown** still **move** the file, so it lives in exactly one place — when a markdown moves out that way, its accompanied images / attachments / subpages are cleaned up from the linked folder too (only when every copy succeeded, and never while another markdown in the folder still references them). Where the OS trash is unavailable (e.g. on a remote VS Code server) the verified-copied original is removed directly — right before removing it, Fractal checks that the copy is a separate file with the same content, and if it can't confirm that, it keeps the original and tells you. The linked folder itself stays a plain reference: it's never synced, cleaned, or touched outside your explicit actions
- **Select many rows at once** — in the file tree and in a folder view, `Shift+click` selects a contiguous range (a folder view also takes `Shift+↑↓`) and `Cmd/Ctrl+click` toggles single rows (`Esc` clears). Drag the whole selection anywhere a single row goes: into a folder view, an outliner, a markdown editor, or another place in the tree — mixed kinds travel together in one batch, and anything that fails is reported per item with a single summary. **Reordering nodes inside an outliner moves the whole selection too** (keeping its order; one `Cmd+Z` undoes the lot). **Inside a folder view, dragging a multi-selection now moves every selected file in one go** — if any one of them cannot be moved the whole drop is refused rather than half-applied, and you get a single summary instead of one toast per file. In the outliner, **`Cmd+A` escalates in two steps**: the first press selects the text of the node you are in, pressing it again selects every node (an empty node skips straight to selecting all). Mindmap mode still selects every node in one press
- **Walk the file tree from the keyboard** — click a row, then `↑↓` to move. **The content pane does not change while you move**; only `Enter` opens (on a virtual folder row `Enter` expands / collapses). Focus stays in the tree afterwards, so `↓ Enter ↓ Enter` walks through your files
- **Open in a new tab** — `Cmd+Shift+click` (Windows / Linux: `Ctrl+Shift+click`) works the same on file-tree rows, the outliner's 📄 / 📎 / canvas icons (the mindmap's canvas icon too), links in the markdown body and canvas pictures in a markdown page (on icons, links and canvas pictures a plain `Cmd/Ctrl+click` opens normally — on a file-tree row it toggles the selection; a middle-click also opens a canvas in a new tab), and the right-click menu offers it too (an outliner node lists the md page and the 📎 file as separate entries). Formats the viewer cannot render, and files over 50MB, open in the OS default app instead
- **Send to the other side** — right-click in a folder view → **Send to Outliner** imports the selection at the top of the outliner root; right-click an outliner node → **Send to linkedfd** writes the selected nodes out as a real folder tree into one of your registered folder links (picked from a submenu). Dropping a folder onto an outliner editor imports it the same way as *Import folder*
- **Full-text search** — Search across every outline, subpage, standalone markdown file and canvas in the note — **and inside attached PDF / Word / Excel / PowerPoint files, plus any text-based attachment (HTML, JSON, CSV, source code, …)** — with page / slide / sheet-cell hit locations and backlinks to the referencing nodes. Streaming results, click to jump
- **Filter by file type** — start the query with `ext:` to narrow the search: `ext:pdf invoice` searches only PDFs, `ext:pdf,docx report` covers both, `ext:md` / `ext:out` / `ext:canvas` limit to markdown, outlines or canvases. Case and a leading dot don't matter (`ext:PDF` = `ext:.pdf`); put `ext:` anywhere else in the query and it's treated as literal text. The same syntax works in the `fractal-search` CLI (combines with `--scope`)
- **Tabs** — Switch between outliners, markdown files and canvases inside a note with browser-like tabs. Tab names follow the title / H1, and you can right-click an md tab to open it as a VS Code tab as well
- **Recent** — Jump back to a recently opened file with one click — markdowns, outlines and canvases, plus linked folders (🔗) and viewer/attachment files (📎). The `<` `>` at the top of the Notes panel work like a browser's Back / Forward: go back, open something else, and Back returns to where you were (the forward part is dropped; the Recent list still keeps everything you opened). Each tab has its own Back / Forward: switching tabs is not a step, a new tab starts with just what it opened, and what you open in the side panel belongs to the tab it is in (Recent lists the files of every tab). Like a browser's downloads, files that open in another app (ones Fractal can't show) stay in Recent but aren't Back / Forward steps
- **Daily Notes** — One-click daily journal. Auto-creates a year/month/day hierarchy, with `<` `>` navigation and a calendar picker
- **In-app links** — Copy a link to any node or page (right-click a node / tree item → **Copy In-App Link**, or 🔗 in the side-panel header) and paste it anywhere in Fractal Note. Click to jump
- **Cross-note copy & paste with assets** — Copy markdown containing images, 📎 attachments, or subpage links and paste it into another note (md or outliner): the linked files are duplicated into the destination note and links keep working. Pasting into an outliner turns whole-line links into proper attachment / image / page nodes
- **Housekeeping** — "Clean Unused Files" finds orphaned images, pages, and attachments and moves them to the trash. "Move to Other Note" relocates pages together with their assets

### 📄 Built-in file viewer (Office, PDF, HTML, images & text)
Click an attached file anywhere — in the file tree, on an outliner 📎 node, or from a markdown 📎 link — and it opens right inside Fractal Note:
- **Word / Excel / PowerPoint** — read `.docx` / `.xlsx` / `.pptx` without leaving the editor, with **zero external dependencies**. Word renders page-width cards with tables, lists, images and ruby; Excel is a real spreadsheet grid (formats, colors, merged cells, sheet tabs, comments, hyperlinks — smooth even at 100k rows); PowerPoint shows slides with shapes, theme colors, auto-fit text, real list numbering and vertical Japanese text — vector EMF images (the format Office uses for logos) render as crisp SVG in both Word and PowerPoint
- **Plus PDF, HTML, images and text/code** — PDFs render locally with smooth selection (works on older-Chromium VS Code forks too); HTML is static by default (scripts only after explicit opt-in); images pan & zoom (incl. safe SVG display); 30+ text/code formats (.txt/.json/.js/.py/…) open read-only with line numbers
- **Zoom & pan everywhere** — trackpad pinch (Ctrl/Cmd+scroll) zooms the content at the cursor in every viewer — without zooming the whole VS Code window — with [−][+] and a ⟲ reset button on all kinds (PDF's reset also re-enables width auto-fit). HTML zooms like the browser's own Cmd± (pages re-flow to fill the pane), and zoomed PDFs pan by dragging (text selection still works; middle-button drag always pans)
- **Three surfaces** — the note's main pane (as a regular tab), the side panel next to what you're writing, or a standalone VS Code tab
- **Find inside any file** — Cmd/Ctrl+F (or 🔍): highlights, match count, next/previous. Clicking a full-text-search hit opens the file pre-filled and jumps to the hit — PDFs land on the right page, Excel jumps to the exact sheet & cell, PowerPoint to the slide
- **Same feel as the md editor** — the familiar icon toolbar (copy path / in-app link / export / open in OS app), and Esc closes the side panel with the cursor back exactly where you left off
- **Safe & fast** — instant display, everything renders locally; OOXML parsing is hardened against zip bombs and malformed files, and password-protected / oversized files degrade to a clear message

### ☁️ Sync with S3 or Google Drive
Sync a note with your own AWS S3 bucket or with your Google Drive. Each note syncs with one of them: choose **S3** or **Google Drive** in the note's **Tools** tab (switching back from Google Drive to S3 asks first and deletes nothing in Google Drive):

- **Whole-note sync (Tools tab)** — Bidirectional sync of the entire note folder, or upload-all / download-all / clean rebuild
- **Where notes go** — a `Fractal` folder with one folder per note: on S3 `<S3 location>/Fractal/<note folder name>/` (the S3 location of the note's Fractal in the Fractal Settings; a note without an S3 path gets this path suggested in the Tools tab — press **Save** to keep it, as before. When the Fractal has no S3 location, or the note is in no Fractal — opened with **File › Open Note Folder…** — nothing is suggested and you type the S3 path in the Tools tab), on Google Drive `My Drive › Fractal › <note folder name>` (created by **Google Drive Sync** the first time). A note that already has an S3 path keeps it, and the path of each note can still be changed
- **A note with the same name is already there** — when you start syncing a note and S3 / Google Drive already has a note with the same name (with files in it) that this computer never synced with, Fractal asks instead of merging the two — also when the note already has that S3 path or Google Drive folder saved (pressing **Save** on the suggested path does not make two different notes one): **Same Note** (the same note from another computer — when this note is still empty, the other note is downloaded here, so the empty note cannot overwrite it, and the empty note's files go to the OS trash; when this note has content, the two are merged as if both were made after an empty last sync — markdown line by line, outliners, `outline.note` and canvases node by node, other files changed on both sides kept as a conflict copy — so nothing is overwritten or deleted) or **Different Note** (this note uses `<name>-2`; the path is not saved for you, but the Tools tab suggests `<name>-2` from then on — press **Save** to keep it — and a saved path that pointed at the other note is changed to `<name>-2`). An empty Google Drive folder with the same name is used without asking
- **The first send to a new destination asks first** — when this computer has never synced a note with its destination (an S3 path or a Google Drive folder — whoever chose it: you, another computer or an AI assistant), the Sync button shows where the note would go (`s3://…/` or *Google Drive (My Drive › Fractal › …)*) and sends only when you press **Send**; closing the question sends nothing. **Sync All Notes** asks once for all such notes before it starts (closing the question skips them; the other notes still sync), and asks again for a note whose destination changed after you confirmed. When the same-name question appears it already shows the destination, so this one is not added. Auto sync never makes a first send — it starts only after that first sync
- **Open a note on another computer** — **Fractal Note: Open Note from S3 / Google Drive…** (also the ☁ button of the Notes view, the empty Notes view, the Fractal Settings and **File** in the desktop app — it is a Fractal tool, not in the Tools tab of a note) lists the notes in `Fractal/` of the Fractal's S3 location (or `My Drive › Fractal`), downloads the one you pick into a new note — or into an empty folder — adds it to the Fractal (the one shown in the Notes view, or the one whose Fractal Settings you are in) and keeps that note synced there. If this computer already has that note, it offers to open it. If the download stops part way (no network, Google's request limit), nothing on this computer changes and the note is not opened, so its folder stays empty — run the command again and choose the same empty folder
- **Fractal Settings** — each Fractal (a `.fractal` of the Fractal List) has its own sync settings: press ⚙ on its row in the Fractal List, or ⚙ in the header of the Notes view for the Fractal shown there (the same in the desktop app). There you turn on **Sync the notes of this Fractal**, choose where its notes that have no sync location yet go — **S3** or **Google Drive** (`My Drive › Fractal › <note folder name>`, with Sign in / Sign out) — and turn **Auto sync on this computer** on or off (after `fractal.s3AutoSyncDelay` seconds — the same for every Fractal); **Sync All Notes** and **Open Note from S3 / Google Drive…** there work on that Fractal. For S3, enter the Fractal's **S3 location** — `bucket` or `bucket/folder` (`s3://` and slashes at the ends are dropped) — and press **Save** (or Enter); the screen shows where notes go (`s3://<S3 location>/Fractal/<note folder name>/`), and while the field is empty it asks you to enter the S3 location for the notes — until then the Fractal's notes without a sync location are not synced with S3, and **Sync All Notes**, **Use the Fractal's Sync Location** and **Open Note from S3 / Google Drive…** ask you to set it, with a button to this field. So each Fractal can keep its notes in its own bucket or folder, and **Open Note from S3 / Google Drive…** from a Fractal's settings lists that Fractal's S3 location (from the Notes header and the command, the Fractal shown in the Notes view). While sync is off, the sync location, S3 location, Google sign-in and auto sync are shown dimmed and cannot be used (*Available when sync is on*); turning sync on makes them usable at once. The settings are kept in the `.fractal` file (its `sync` entry) on this computer — VS Code and the desktop app on the same computer use the same `.fractal` files (`~/.fractal/default.fractal` and the others in the Fractal List), so they follow the same Fractal Settings. A note follows the Fractal shown in the Notes view when it is in it, else the first Fractal of the Fractal List that has it. A note without a sync location syncs with the Fractal's location the first time and keeps it (it is written into the note, so other computers use it too, and changing the Fractal's settings later does not move it); **Use the Fractal's Sync Location** in the note's Tools tab moves it, with the same questions as a first sync; your other computers follow — once the sync finishes, Fractal also writes the new location into the note at the previous location, and each computer moves at its next sync with it (its first sync with the new location asks, like any first sync, and auto sync starts after that). When the previous location cannot be written, Fractal tells you once, and you press the button on the other computers too. When the Fractal's location cannot be used (no S3 location in the Fractal Settings, not signed in), the note does not sync and the Tools tab says why
- **Sync All Notes** — **Fractal Note: Sync All Notes** (also the ⟳ button of the Notes view, the Fractal Settings and **File** in the desktop app) syncs the notes of the Fractal one by one, with the same steps as the Sync button of each note (saving pending edits, asking about unsaved editors — *Discard and continue* throws their changes away — the same-name question, the first-send question — asked once for all the notes going to a new destination — and the delete check; each question starts with the note's name): open notes lock their editor like the button, notes that are not open sync without opening. A note without a sync location syncs with the Fractal's location when the Fractal syncs its notes, else it is skipped. One failure does not stop the others, and **Cancel** in its progress notification stops before the next note (in the desktop app the progress and Cancel show also while the window shows no note). The notes do not show their own messages meanwhile: at the end one message tells you which notes were synced, which are on hold (deletes held back, or a question you closed — not counted as synced), which were skipped (with the reason) and which failed, followed by each note's messages with its name
- **Auto sync (optional, off by default)** — with **Auto sync on this computer** on in the Fractal Settings (or for one note in its Tools tab, below), a note that is open in Fractal and has a saved S3 bucket path or a Google Drive folder syncs by itself: `fractal.s3AutoSyncDelay` seconds (default 30, 5–3600) after the last change in the note — every change while waiting starts the count again — and once when you open the note, to bring in what other computers changed. It starts only after this computer has synced the note to that S3 path once with the Sync button (on a new computer, use Local Delete & Download for a note that is already on S3): without that record of the last sync the newer copy of each file would win, and a freshly created note could overwrite what is on S3. The same holds for a Google Drive note and its folder; on a new computer, **Open Note from S3 / Google Drive** brings a note with that record already made. It is the same sync as the button, but it never locks the editor, never reopens the note and never asks: changes it brings in show up in the open editors and the tree like changes from outside (MCP), files that change during the sync, files written in the last two seconds and files with unsaved changes in an editor wait for the next sync, and syncing one note runs one sync at a time (pressing Sync cancels the waiting auto sync and runs after the one in progress). It tells you only when it kept both versions, could not delete something, or held back deletes (below), and once while it keeps failing (no network, wrong key, missing bucket — once for all notes with the same problem; it tries again at your next change). In the desktop app these messages wait until the note is on screen. The Tools tab shows its state under the Sync button: *Auto sync in N s*, *Syncing…*, *Synced at HH:MM*, *Sync failed* (point at it for the reason — also when the note folder cannot be watched), *Deletes held* or *Press S3 Sync once* (*Press Google Drive Sync once* for a Google Drive note). Closing a note does not wait for a pending sync — the next opening sends it. The delay is a user setting (a workspace cannot change it). **Each note can choose on this computer** (Tools tab › *Auto sync on this computer*: *As the Fractal* / *On* / *Off*, with the setting in effect and the Fractal it comes from shown below it, and *Not running yet* with the reason when it is on but cannot run — no sync location yet, or not synced on this computer yet) — the choice is kept on this computer only, never in the note, so turning it on for a note here does not make another computer sync that note by itself (a note removed from every Fractal drops its choice; a note folder moved and added again keeps it). **At startup**, the notes of every Fractal of the Fractal List that are not open and have auto sync on sync once in the background (the same sync — no lock, no questions; when several VS Code windows start together, one of them runs it — starting again later or Reload Window runs it again). What happened to them (both versions kept, could not delete, held deletes, failures) is told once at the end with the note names, and shown under the Sync button when you open the note; a note this computer never synced is skipped, and its Tools tab says to sync it once with the button. The old setting `fractal.s3AutoSync` is not used and not moved into the Fractal Settings — a Fractal starts with sync and auto sync off, also on a computer where the old setting was on; to keep syncing by itself, turn **Auto sync on this computer** on in the Fractal Settings
- **Edits from two places are merged, not lost** — each computer remembers the last synced state (the *sync baseline*, kept outside the note in `~/.fractal/sync-base/`). A file changed on one side is copied; a file changed on both sides is merged line by line (markdown), node by node (outliners, `outline.note`) or card by card (canvases). When both changed the same spot, both versions are kept. Images and other files changed on both sides keep the S3 version under the original name and yours as `name (conflict <date time>).ext`
- **Deletes are synced too** — a file deleted on one side is deleted on the other: on this computer it goes to the OS trash; on S3 it is deleted when bucket versioning is on, otherwise it is first copied to `<prefix>/.fractal-trash/<date>/` under the note's prefix (never emptied automatically — use **Fractal Note: Empty S3 Sync Trash**). Deletes are not confirmed by count any more (deleting many images with Clean Unused Files syncs without a dialog — everything deleted stays in the trash / S3 versions / `.fractal-trash/`). Fractal stops only when every synced file disappeared on one side (an empty or unplugged folder, an emptied prefix, a wrong path — `outline.note` does not count, because Fractal may write it back from the open note) or `outline.note` disappeared: the Sync button asks first (delete / restore / leave — restore also takes `outline.note` from the side that still has the files), and auto sync deletes nothing, syncs the changes to other files and tells you, so the next Sync decides. Until you decide, every sync keeps holding those deletes and neither sends nor receives `outline.note` — auto sync without asking, the Sync button by asking again each time. Folders that cannot be read (permissions, an unplugged disk) are never treated as deleted. Without a baseline (first sync, or after **Fractal Note: Clean Up S3 Sync Baselines**) the newer copy wins and nothing is deleted — auto sync waits for that first Sync
- Uploads are conditional (`If-Match` / `If-None-Match`), so a change another computer made in the meantime is fetched and merged instead of overwritten. After each sync you see how many files were merged, kept both, and deleted, which files were deleted, and which were skipped (names pointing outside the note, names that differ only in upper/lower case, …)
- **Update every computer that syncs the same note to this version** — older versions (up to 1.4.3-rc.12) do not sync deletes, so they upload the files you deleted again and download the S3 `.fractal-trash/` folder
- **Remote Delete & Upload deletes on the other computers too** — it makes S3 the same as this computer, so the next sync on another computer moves files that exist only there to the trash (older versions uploaded them again)
- **Local Delete & Download replaces the note only when everything has arrived** — it first downloads all files into a temporary folder inside the note (`.fractal-sync-….tmp`, never synced) and then replaces the note's files, so a download that stops part way leaves the note as it was (it needs room for a second copy of the note while it runs). A file another computer changes during the download is fetched again
- The sync baseline keeps copies of the contents of markdown files, outliners, `outline.note` and canvases (not encrypted; readable only by you on macOS / Linux). Even for a note on an encrypted disk, the copies are stored in `~/.fractal/sync-base/` in your home folder. **Fractal Note: Clean Up S3 Sync Baselines** shows their sizes and deletes the ones you choose (baselines of unregistered notes and of notes whose S3 path was cleared are removed automatically; baselines of notes whose folder is missing are kept, because the disk may just be unplugged; switching a note from Google Drive to S3 keeps both its baselines, so switching back merges as before)

#### Google Drive
![The Tools tab of a note: Sync with S3 or Google Drive — Google Drive chosen, Sign in with Google, the note's folder My Drive › Fractal › projects and Auto sync](assets/images/sync-google-drive.png)

- **Sign in with Google** — press **Sign in with Google** in the Tools tab (or run **Fractal Note: Sign In to Google Drive**). Your browser opens Google's sign-in page; Fractal receives the answer on this computer only (127.0.0.1) and stops waiting after 3 minutes. Fractal asks only for access to the files it creates (the `drive.file` scope) — it cannot see the rest of your Drive, and it never shares anything. The sign-in is kept in the system's secure storage (VS Code's SecretStorage; the desktop app encrypts it with the system keychain), never in settings or note files. The Tools tab shows the account you are signed in with (in every open note, also while another window waits for the browser); **Sign out** also revokes Fractal's access at Google — for that Google account and client, so the other computers signed in with the same account are signed out too (sign in again there). Signing in again with the same account only replaces the sign-in
- **The same sync as S3** — 3-way merge, deletes, conflict copies, held deletes and auto sync work the same way (auto sync uses the same Fractal Settings and the same choice of each note on this computer). Differences: deleted files go to the Google Drive trash; Google Drive has no conditional upload, so Fractal checks the file's revision right before and right after writing, and a version another computer wrote in between is put back on top and merged again (when the check after writing cannot finish — no network — Fractal remembers it and checks at the next sync, merging such a version then); Google Drive allows two files with the same name — the older one is used, and a newer duplicate is trashed when it is equal or renamed `name (duplicate …)` when it differs; when Google limits requests, Fractal waits and retries, then stops and tells you (once while it lasts). A note folder that is in the Google Drive trash or gone stops the sync before anything is deleted
- **"Not available in this build"** — a build without Fractal's Google client says so in the Tools tab. You can create your own client (below) and enter it in `fractal.googleDrive.clientId` / `fractal.googleDrive.clientSecret`
- **Your organization's rules** — some organizations do not allow work documents in personal cloud storage such as a personal Google Drive. Check your organization's rules before you sync work notes
- **Files you add yourself are not synced** — Fractal can see only the files and folders it created (`drive.file`), so files you put into `My Drive › Fractal › <note>` with the Google Drive web page or Google Drive for desktop are invisible to Fractal: it neither syncs nor deletes them (also not with Remote Delete & Upload)
- **Use the same Google client on every computer** — what one OAuth client created (Fractal's, or your own in another Google Cloud project) cannot be seen with another client, nor with another Google account. When a note's folder cannot be seen (another account or client, or deleted) or is in the Google Drive trash, the sync stops before anything changes and the Tools tab shows why and offers **Reconnect**: restore the folder from the trash first if you want to keep it; otherwise Reconnect makes `My Drive › Fractal › <note>` again (asking first when a note with that name is already there). The files in Google Drive are not deleted
- **Remote windows (SSH, WSL, Dev Containers)** — there Fractal runs on the remote machine; the sign-in still waits only on 127.0.0.1 of that machine, and VS Code forwards Google's answer from your computer to it (the port forwarding of the VS Code connection — nothing is opened to the network). Where the answer cannot be forwarded to `localhost` of your computer (for example VS Code in a browser), Fractal says so and does not sign in — sign in from a local window instead

#### Setting up the Google sign-in (for those who build and distribute Fractal)
Users only press **Sign in with Google**; for that, the build must contain a Google OAuth client. Creating one is free, and the client ID and secret are never written in the repository:

1. In the [Google Cloud console](https://console.cloud.google.com/), create a project (for example *Fractal*). **Do not add a billing account** — it is not needed: the Drive API has no charge, and files use each user's own Google storage
2. **APIs & Services → Library → Google Drive API → Enable**
3. **Google Auth Platform** (the OAuth consent screen):
   - **Branding** — app name, user support email, logo (optional), app home page, privacy policy link, terms of service link (optional), the authorized domain of those pages, and a developer contact email. These appear on the consent screen
   - **Audience** — *External*. While the publishing status is *Testing*, only the test users you add can sign in, and their sign-in expires after 7 days; **Publish app** to let everyone sign in
   - **Data access** — add only `https://www.googleapis.com/auth/drive.file`. It is a non-sensitive scope, so it needs no restricted-scope security assessment (Google may still ask you to verify the brand before your app name and logo are shown)
4. **Clients → Create client → Application type: Desktop app**, then copy the client ID and client secret. Google does not treat the secret of a desktop app as confidential, but keep both out of the repository
5. Build with them: `FRACTAL_GOOGLE_CLIENT_ID=<client id> FRACTAL_GOOGLE_CLIENT_SECRET=<client secret> npm run compile` (then package the extension or build the desktop app — it uses the same compiled code), or put `{ "clientId": "<client id>", "clientSecret": "<client secret>" }` in `.fractal-google-client.json` at the repository root (ignored by git and not packaged)
6. The Drive API quota belongs to the project; as the number of users grows, request a higher quota in the console (free)

### 🌍 Translation
Translate a selection or the whole document with **Amazon Translate**, including Custom Terminology support for better accuracy (`fractal.translateTerminology`: a CSV / TMX file — upload it with **Fractal: Update Translate Terminology** — or the name of a terminology already in Amazon Translate). The languages you pick last are remembered.

> S3 sync and translation use the AWS CLI's credentials on your computer, or an access key in settings — the AWS CLI itself is not needed. Everything else works without AWS.

---

## 🤖 AI skills — make Fractal Note your agent's notebook

Fractal Note ships everything AI agents need in [`agent-capability/`](agent-capability/README.md): an **MCP server** whose tools search, read, and edit notes, outlines, markdown pages, databases and canvases with the same code as the app, and a **skill** that teaches agents how to use them. What an agent writes goes through the same functions as the screen, and an editor you have open merges it with your own edits.

| Tool | What it does |
| --- | --- |
| `fractal_structure` | Explains Fractal's data model (notes, outlines, `outline.note`, pages, canvases, images and files) — agents read it first |
| `fractal_list_folders` | The registered note folders and Fractal lists (`.fractal`), with each Fractal's sync settings |
| `fractal_list_notes` | The notes and the items of each note's tree (outlines, markdown, canvases, attachments, folders, folder links), with their sync destination |
| `fractal_resolve` | Finds a note, tree item, node, page or heading by its title and returns its path and id (lists the candidates when there are several) |
| `fractal_get` | Reads one thing: a note's tree, an outline's nodes (with Database cells and Gantt dates), a markdown page or a canvas |
| `fractal_search` | Searches outlines, pages, markdown, canvases and attachments (PDF / Office / text contents too) |
| `fractal_summary` | Returns a whole outline or markdown page (with its subpages) as one Markdown text |
| `fractal_add` | Adds nodes, imports markdown as pages, creates outlines, markdown pages and subpages, and writes into Daily Notes |
| `fractal_modify` | Changes a node: text, checkbox, delete, move, make / remove a page, subtext, collapse, indent / outdent, duplicate, split / merge, … |
| `fractal_attach` | Brings images and files into a node or a markdown page (an HTML with its images and files), and moves pages, attachments and canvases between the tree, nodes and markdown like drag & drop |
| `fractal_tree` | Works on a note's tree: rename, delete (to the trash), move, folders, duplicate, move to another note, colors, favorites, import, folder links |
| `fractal_outliner` | An outline's settings (view mode, task mode, hiding and archiving completed tasks, pinned tags) and its mindmap (layout, node colors and shapes, groups, relationship lines) |
| `fractal_database` | Writes an outline's Database columns, cells and options, the Gantt chart and DB links |
| `fractal_canvas` | Writes canvases — sticky notes, text, shapes, frames, lines, layers, images, file and link cards, stacking order, align / distribute — and creates new ones in the tree, on a node or in a markdown page |
| `fractal_diagram` | Draws diagrams on a canvas — architecture, flowchart, tree, mindmap, sequence, timeline, cards, class / ER — laid out and styled by Fractal; tidies and checks them, shows them as a PNG, and places icons from your icon libraries (a group with a matching icon becomes an icon frame) |
| `fractal_icon_libraries` | The canvas icon libraries: list, add, rename, reorder and remove them, and import the AWS, Azure or Google Cloud icons (only from a company whose terms you have agreed to in the app) |
| `fractal_notes` | Changes the Fractal lists (`~/.fractal/<name>.fractal`) and the sync settings — of a Fractal, and each note's S3 / Google Drive destination |
| `fractal_folder` | Changes what is inside a linked folder: create folders and markdown, rename, move, duplicate, delete (to the trash), import into the note's tree |
| `fractal_cleanup` | Finds unused files and broken DB link pairs with the same check as Clean Unused Files — only lists them unless asked to move them to the trash |
| `fractal_doctor` | Checks a note's integrity (read-only) |

- **Claude Code** and **Codex** install it as a plugin; **Kiro** installs the same plugin folder as a Power
- The plugin does not sync by itself. When an agent sets a new sync destination, Fractal asks you before this computer first sends a note there (see [Sync](#️-sync-with-s3-or-google-drive))

```bash
agent-capability/install.sh   # Claude Code / Codex: plugin / Kiro: Power
```

With the MCP registered, agents like Claude Code can organize research, summarize clips, and build knowledge bases by writing straight into Fractal Note — a practical **Obsidian alternative** with an AI-native workflow.

---

## 🌐 Chrome extension (web clipper)

Save any web page into a Fractal Note — straight from Chrome, without launching VS Code.

- Install: [Web clipper (Chrome extension)](#web-clipper-chrome-extension) — load `chrome-extension/` of this repository into Chrome or Edge
- Click the icon (or `Alt+Shift+F` for a quick clip) → the page is extracted with **Mozilla Readability** and converted through **Fractal Note's own HTML→MD pipeline** (tables, GFM, Medium / dev.to code blocks, and more)
- **Your notes come from your `.fractal`** — choose the `.fractal` Fractal uses (`~/.fractal/default.fractal` by default) and enable the folder that holds your notes once; notes you add in Fractal show up by themselves
- Save to an **outliner** (added as a page node) or to **markdown** (a new md is created and a subpage link is appended to the md you picked) — both are supported
- **★ notes come first** in the popup, each note starts on the place you saved to last in it, and `Alt+Shift+F` saves to the place you saved to last
- Writes directly to disk via the File System Access API — no communication with VS Code needed

See `chrome-extension/README.md` for details.

---

## 💻 Supported OS

| OS | Status |
| --- | --- |
| **macOS** | ✅ Verified (development and testing happen on macOS) |
| **Windows** | ⚠️ Implemented, not guaranteed |
| **Linux** | ⚠️ Implemented, not guaranteed |

This is for the VS Code extension — the desktop app is for macOS only (Apple Silicon and Intel). The Windows / Linux implementations (path handling, clipboard, launching external apps, and so on) are in place, but day-to-day verification only happens on macOS, so **behavior cannot be guaranteed**. If you hit a problem, please file a request in [GitHub Issues](https://github.com/raggbal/fractal/issues) — I'll get to it when time allows. Reproduction steps plus your OS / VS Code version are much appreciated.

---

## 🚀 Getting started

### 1. Create your first note (recommended)
1. Click the **Fractal Note** icon in the activity bar (left edge of VS Code)
2. In the Notes view, click **New Note**, choose where to create it and type a name — say `work` in `~/notes`. That folder is now a **note** (for a folder you already have, use **Add Existing Note Folder**)
3. The note opens (later, click its name in the Notes view) — the three-pane UI: **file tree (left) / editor (center) / outline & side panel (right)**

### 2. Add content to the note
Everything is created from the file tree on the left — right-click it (or a folder inside it), or use the **+out** / **+md** / **+canvas** buttons above it:
- **New Outline** — creates an outliner (`.out`). Start typing; Enter adds a node, Tab indents
- **New Markdown** — creates a markdown page and opens it in the WYSIWYG editor
- **New Canvas** — creates a canvas (`.canvas`): place sticky notes and shapes from its toolbar, or right-click an empty spot
- **New Folder** — folders are virtual (the files on disk stay flat), so reorganize freely
- Or just **drag files in** — drop a `.md` from Finder / VS Code Explorer (hold Shift for Explorer) to import it; drop a PDF, Excel, or any other file to attach it

From an outliner, type `@page` at the end of a node (or press `Cmd+Enter`) to hang a markdown page off that node — this is the core Fractal Note workflow: **outline the structure, write the details in pages** (and `@canvas` hangs a canvas off it).

### 3. Find it again
- `Cmd+P`-style cross-note search lives at the top of the file tree — press `Cmd+K` from anywhere in Notes to jump into it; results open in a **Results** tab. It matches node text, markdown bodies, text on canvases, and the contents of attached PDF / Word / Excel / PowerPoint files. Drag a file name in the results into a markdown page, an outline or a canvas to insert a link to it (the file itself stays where it is), or right-click it for **Copy Link** / **Copy File**
- Click any `#tag` to filter; pin frequent tags for one-click filtering
- Tabs and navigation history (`Opt+←/→`) work like a browser

### Using single files (without Notes)
- **VS Code** — right-click any `.md` → **Open With…** → **Fractal Note**. To make it the default: right-click → **Open With…** → **Configure default editor** → **Fractal Note**. `.out` and `.canvas` files open in Fractal Note by default; **Fractal Note: New Outliner File** and **Fractal: New Canvas** create new ones
- **Desktop app** — **File → Open File…**, Finder's **Open With → Fractal**, or **File → New File → Markdown… / Outliner… / Canvas…**; the files are listed under **Open Files** at the bottom of the sidebar ([details](#desktop-app-macos))

### Learning the ropes
- **`Cmd+Shift+/` (Ctrl+Shift+/ on Windows)** — toggles a shortcut overlay (HUD) for the current view (Markdown / Outliner / Mindmap / Database / the Gantt chart). Press again, hit Esc, or click anywhere to dismiss. This is the fastest way to discover features
- `Cmd+/` in the markdown editor opens the **action palette** — every formatting and insert action, searchable
- The full shortcut list is below

---

## ⌨️ Key shortcuts

A quick reference. (Mac notation; almost every shortcut also works with `Ctrl` instead of `Cmd`, and Windows/Linux uses `Ctrl`.)

### Markdown editor

| Shortcut | Action |
| --- | --- |
| `Cmd+/` | Action palette (searchable menu of every action) |
| `Cmd+N` | Add Page (create a subpage and insert a link) |
| `Cmd+.` | Toggle source mode |
| `Cmd+Shift+.` | Open in the VS Code text editor |
| `Cmd+\` | Toggle sidebar (outline / file panel) |
| `Cmd+L` | Send selected text to the AI chat |
| `Cmd+B` / `Cmd+I` / `Cmd+Shift+S` | Bold / italic / strikethrough |
| ``` Cmd+`  ``` | Inline code |
| `Cmd+1`…`Cmd+6` / `Cmd+0` | Heading 1–6 / back to paragraph |
| `Cmd+T` / `Cmd+Shift+I` | Insert table / insert image |
| `Cmd+F` / `Cmd+H` | Find / replace |
| `Cmd+K` | Notes only: focus the note search box at the top of the file tree (`Esc` returns to where you were) |
| `Cmd+S` / `Cmd+Z` / `Cmd+Shift+Z` | Save / undo / redo |
| `Tab` / `Shift+Tab` | Tables: move between cells (Tab on the last cell adds a row); lists: indent / outdent |
| `Shift+Enter` | Lists: line break within the item (continuation line) |
| `Backspace` at the start of a quote | First line: turn the quote back into paragraphs, one per line (one `Cmd+Z` brings the quote back) / a later line: join it to the line above |
| `Opt+←` / `Opt+→` | Side-panel back / forward (side panel only) |

Tables have an Excel-like **select mode** (click a cell to enter it):

| Shortcut | Action |
| --- | --- |
| `↑↓←→` | Move between cells (up/down at the table edge leaves the table) |
| `Shift+↑↓←→` / `Shift+Click` / drag | Extend a rectangular range selection |
| `Cmd+C` / `Cmd+X` / `Cmd+V` | Copy / cut / paste the range — interoperates with Excel & Google Sheets (TSV + HTML, merged cells reproduced) |
| `Enter` / `F2` / type | Edit the cell (typing replaces the content) |
| `Enter` / `Tab` / `Esc` (while editing) | Commit and return to select / commit and move right / discard |
| `Delete` | Clear the contents of the selected range |

### Outliner mode

| Shortcut | Action |
| --- | --- |
| `Enter` / `Option+Enter` | New sibling node / new child node |
| `Shift+Enter` | Line break within the node text |
| `Shift+Cmd+Enter` | Open / close subtext (note) |
| `Tab` / `Shift+Tab` | Indent / outdent (multi-select supported) |
| `Cmd+Enter` | Open the page (creates one if missing; file attachments open in an external app) |
| `Cmd+/` | Open the page or the attached file in the side panel (never creates a page; files Fractal can't show open in their app; a canvas opens in a new tab) |
| `↑` / `↓`, `Shift+↑/↓` | Move between nodes / extend multi-selection |
| `Cmd+Shift+↑/↓` | Move node up / down |
| `←` / `→` | Collapse / expand (at start / end of line) |
| `Cmd+.` | Toggle collapse for the node |
| `Cmd+]` / `Cmd+Shift+]` | Scope in (zoom) / scope out |
| `Cmd+Shift+X` | Toggle checkbox (`Cmd+Shift+Opt+X` to remove) |
| `Cmd+B` / `Cmd+I` / `Cmd+E` / `Cmd+Shift+S` | Bold / italic / inline code / strikethrough |
| `Cmd+C` / `Cmd+X` / `Cmd+V` | Copy / cut / paste nodes (multi-select and image paste supported) |
| `Cmd+A` | 1st press: select the text of the current node / 2nd press: select every node (an empty node selects all nodes right away; Mindmap selects all in one press) |
| `Esc` | Leave selection mode (clears the node selection and puts the caret back) |
| `Cmd+F` / `Cmd+H` / `Cmd+Shift+F` | Text search / replace / filter |
| `Cmd+K` | Notes only: focus the note search box at the top of the file tree (`Esc` returns to the node) |
| `Cmd+N` | New node at the end |
| `Cmd+Z` / `Cmd+Shift+Z` | Undo / redo |
| `Opt+←` / `Opt+→` | Navigation history back / forward |
| `Backspace` (at line start) | Merge with previous node / delete empty node |

### Database mode

Like a spreadsheet, every cell is first **selected** (frame, no caret) and then **edited**. While editing, the outliner column supports all of the outliner shortcuts above.

| Shortcut | Action |
| --- | --- |
| Click / `←/→/↑/↓` | Select a cell / move one cell |
| Double-click / `Enter` / `F2` | Edit the selected cell (tag columns: type to show the tag list) |
| `Esc` | Stop editing (back to cell selection) |
| Type a character | Start editing (text and outliner columns: append / Date columns: re-enter) |
| `Delete` / `Backspace` | Clear the selected cell (outliner column: text only, the row stays) |
| `Cmd+C` / `Cmd+X` / `Cmd+V` | Copy / cut / paste the cell content |
| `←/→/↑/↓` while editing | Move to the next cell at the cell edge (first / last line, start / end); the next cell opens in edit mode |
| `Tab` / `Shift+Tab` | Next / previous cell |
| `Cmd+B` / `Cmd+I` / `Cmd+E` | Inline formatting in text columns |
| `Cmd+Enter` (outliner column, selected or editing) | Same as Outliner mode: open the page (creates one if missing) |
| `Cmd+/` (outliner column, selected or editing) | Same as Outliner mode: open the page or the attached file in the side panel (never creates a page; a canvas opens in a new tab) |

Date columns: type digits (`20261106` → `2026-11-06`) or use the calendar / clock buttons.

### Mindmap mode

| Shortcut | Action |
| --- | --- |
| `↑↓←→` | Navigate between nodes (layout-aware spatial navigation) |
| `Enter` / `Shift+Enter` | Add next sibling / add previous sibling |
| `Tab` | Add child node |
| `Space` / `F2` / type any character | Start editing (typed characters are appended as-is) |
| `Enter` / `Tab` / `Esc` (while editing) | Commit the edit |
| `Delete` / `Backspace` | Delete node (deletes the group when a group is selected) |
| `Option+↑/↓` | Swap with sibling |
| `Cmd+Shift+L` | Cycle layout (radial → right → left → balanced) |
| `Cmd+Enter` | Open / create the page |
| `Cmd+/` | Open the page / attached file in the side panel (a canvas: in a new tab) |
| `Cmd+Shift+X` / `Cmd+Shift+Option+X` | Add / toggle checkbox — remove checkbox |
| `Cmd+C` / `Cmd+X` / `Cmd+V` | Copy / cut the node with all descendants / paste as children of the focused node (same asset rules as the outliner) |
| `Cmd+V` (image in clipboard) | Attach a pasted image to the node |
| Click image + `Delete` | Select an attached image (accent outline) and remove it |
| Click 📄 / 📎 | Open the page / attached file (icons are also draggable to the note tree and markdown editors) |
| `Cmd+A` / `Cmd+Z` | Select all / undo |
| `Cmd+wheel` | Zoom (toolbar ＋/−/Fit also available) |
| Drag | Empty space: pan; node: re-parent (top ⅓ = previous sibling, bottom ⅓ = next sibling, middle = child) |
| Right-click | Colors & shapes, create a group (boundary), create a relationship line, add / remove checkbox |

Task Mode works in Mindmap too: click checkboxes to toggle completion, and use the header's Task Mode / Filter / Archive buttons while in Mindmap mode. With the completion filter on, completed nodes disappear from the map together with their subtrees and connector lines (same shared data as Outliner mode).

### Gantt chart (Database mode)

| Shortcut | Action |
| --- | --- |
| Drag on a row / drag a bar / drag an end | Draw a bar / move it / stretch it (an end stops at the other end) — one drag is one undo |
| Drag from the round handle at the end of a bar | Link it to another bar ("when this finishes, that starts") |
| `↑` / `↓` | Select the previous / next task |
| `Enter` / `F2` | Rename the selected task (edits its row in the table) |
| Click an arrow, then `Delete` / `Backspace` | Remove the dependency (right-click works too) |
| Click a bar, then `Delete` / `Backspace` | Clear its dates: the bar goes, the task stays (one undo). Its dependencies are kept and drawn again when it gets dates. An independent parent bar follows its children again; an auto parent bar is not cleared |
| `Esc` | Cancel the drag / close the menu / deselect the arrow |
| Right-click a bar | Clear its dates. A parent: fit it to its children / keep these dates (independent). A child: align its start / end with its parent's |
| Drag the border between the table and the chart | Change the width of the table |
| `Cmd+Z` / `Cmd+Shift+Z` | Undo / redo (showing / hiding the chart is undone with the columns it added; the scale and the mode are not undone) |

### Canvas

| Shortcut | Action |
| --- | --- |
| `↑↓←→` / `Shift+↑↓←→` | Move the selection 10 px / 50 px (holding a key down is one undo) |
| `Cmd+↑↓←→` (two arrows for a diagonal) | With one item selected: list what to add in that direction — `↑↓` and `Enter` add it 60 px away, connected and selected |
| `Option+↑↓←→` | Select the nearest item in that direction |
| `Tab` / `Shift+Tab` | Select the next / previous item |
| `Enter` / double-click | Edit the selected item's text (a line: its label). Double-click a link card or a file card to open it, an empty spot to add a sticky note there |
| Type a character | Start typing into the one selected sticky note, text, shape or frame (added to the end of its text) |
| `Esc` / `Cmd+Enter` (while editing) | Stop editing — the item stays selected (`Enter` too for a line's label) |
| `Tab` / `Shift+Tab` (editing a UML class) | Next / previous compartment (name, attributes, operations) |
| `Esc` | Cancel drawing a line or picking a shape / turn **Line (L)** off / deselect |
| `L` | **Line (L)** on / off — draw a line anywhere |
| `Delete` / `Backspace` | Delete the selection |
| `Space` + drag / middle-button drag / scroll | Pan (dragging on an empty spot box-selects) |
| `Cmd+wheel` / pinch | Zoom at the pointer (`Cmd+=` / `Cmd+-` / `Cmd+0`: zoom in / out / 100%) |
| `Shift` + drag | An item: snap so that its lines become horizontal / vertical (no lines: move only across or only down). A line or a line end: snap to 0° / 45° / 90° |
| `Option` + drag | Inside a frame: box-select instead of moving the frame. A line end: do not attach to lines |
| `Shift+click` | Add to / remove from the selection |
| `Cmd+A` | Select everything |
| `Cmd+C` / `Cmd+X` / `Cmd+V` | Copy / cut / paste (pasted text becomes a sticky note; In-App links and file paths become link cards or images) |
| `Cmd+Z` / `Cmd+Shift+Z` | Undo / redo (`Cmd+Y` too) |
| `Cmd+]` / `Cmd+[` | Bring forward / send backward (with `Shift`: to the front / to the back) — not for frames |
| `Cmd+/` | Notes: open the selected markdown link card or file card in the side panel |
| `Cmd+click` a link card | Open it in a new tab |

### Markdown syntax shortcuts

Type a markdown pattern and it converts in place: `# ` for headings, `- ` for lists, `- [ ] ` for tasks, `> ` for quotes, ````` ``` ````` for code blocks, `**bold**` / `__bold__`, `*italic*` / `_italic_`, `***bold italic***`, ``` `code` ```, and more.

<details>
<summary>Full markdown element reference</summary>

#### Block elements

| Element | Pattern | Shortcut |
| --- | --- | --- |
| Heading 1–6 | `#`…`######` + Space | `Cmd+1`…`Cmd+6` |
| Paragraph | (default) | `Cmd+0` |
| Bullet list | `- ` or `* ` + Space | `Cmd+Shift+U` |
| Numbered list | `1. ` + Space | `Cmd+Shift+O` |
| Task list | `- [ ] ` + Space | `Cmd+Shift+X` |
| Quote | `> ` + Space | `Cmd+Shift+Q` |
| Code block | ````` ``` ````` + Enter (````` ```mermaid ````` / ````` ```math ````` too) | `Cmd+Shift+K` |
| Table | `| col1 | col2 |` + Enter | `Cmd+T` |
| Horizontal rule | `---` + Space/Enter | `Cmd+Shift+-` |

Backspace at the very start of a quote's first line turns the quote back into paragraphs, one per line (in a list item: continuation lines of the item); one `Cmd+Z` brings the quote back.

#### Inline elements

| Element | Pattern | Shortcut |
| --- | --- | --- |
| Bold | `**text**` or `__text__` + Space/Enter | `Cmd+B` |
| Italic | `*text*` or `_text_` + Space/Enter | `Cmd+I` |
| Bold italic | `***text***` or `___text___` + Space/Enter | — |
| Strikethrough | `~~text~~` + Space/Enter | `Cmd+Shift+S` |
| Inline code | ``` `text` ``` + Space/Enter | ``` Cmd+`  ``` |
| Link | `[text](url)` | Toolbar / `Cmd+/` palette |
| Image | `![text](url)` | `Cmd+Shift+I` |

The `_` forms stay `_` when the file is saved; a `_` between letters or digits (`snake_case`) is left as it is.

</details>

---

## 🎨 Settings

In VS Code: **Settings → Extensions → Fractal Note**. In the desktop app: **Fractal → Settings…** (⌘,).

**Display**

| Setting | Description | Default |
| --- | --- | --- |
| `fractal.theme` | Theme (`auto`, `light`, `dark`) | `auto` |
| `fractal.language` | UI language (`default`, `en`, `ja`, `zh-CN`, `zh-TW`, `ko`, `es`, `fr`) | `default` |
| `fractal.fontSize` | Base font size (px) | `12` |
| `fractal.imageMaxWidth` | Max display width for images and draw.io diagrams (px) | `400` |
| `fractal.toolbarMode` | Markdown toolbar (`simple`, `full`) | `simple` |
| `fractal.showTranslateButtons` | Show translate buttons in the toolbar / side panel | `false` |
| `fractal.showOpenInTextEditor` | Show the Open in Text Editor button | `true` |

**Files**

| Setting | Description | Default |
| --- | --- | --- |
| `fractal.resourceRoots` | Folders the editor may load images/attachments from | `[]` (home directory) |
| `fractal.viewerHtmlAllowScripts` | Run scripts in HTML files in the file viewer (sandboxed) | `true` |
| `fractal.canvas.iconLibraries` | No longer used — icon libraries are kept in the icon library screen (see below); the folders listed here are moved there once | `[]` |

**Canvas icon libraries (AWS / Azure / Google Cloud)** — Fractal ships no icons; you pick them in the **icon library screen**. Open it from a canvas (**Shapes → Icons → Add Icon Library…**, or **Manage…** once you have libraries), from the Command Palette (**Fractal Note: Manage Icon Libraries…**) or, in the desktop app, from **Settings → Files → Canvas: icon libraries**. There you can **Add Folder…** (a folder of SVG / PNG icons — it is named after the folder: the AWS asset package and the Azure folder show as *AWS* and *Azure*), edit a library's name in the list (empty brings the automatic name back), reorder it (↑ ↓) and remove it (× — the folder is kept). For **AWS**, **Azure** and **Google Cloud** there are **Open Page** and **Terms of Use** (in your display language) and **Download and Import**: only when you press it, Fractal reads the company's icon page, downloads its current icon zip — from that company's own servers only, up to 100 MB — and imports just the SVG / PNG files (up to 2 MB each; names leading outside the folder and links are refused) into `~/.fractal/icons/<vendor>-<version>/`, named *AWS*, *Azure* or *Google Cloud*. The first time for each company, Fractal shows that company's terms of use (with a link to them) and asks you to **Agree to the Terms and Import** before anything is downloaded; your agreement is remembered on this computer and Fractal does not ask again (AI can import from a company only after you have agreed here — it cannot agree for you). Pressing it again says it is up to date, or imports a newer version into the same library. If the zip cannot be found or downloaded, the page opens so you can download it yourself and use **Import from Zip…** (the AWS and Azure zips keep their version). The list is kept for this computer in `~/.fractal/icon-libraries.json`: VS Code, the desktop app and AI (the plugin's `fractal_icon_libraries`, and `fractal_diagram` when it draws with icons) use the same list, and folders you had in `fractal.canvas.iconLibraries` are moved there once. OCI publishes PowerPoint / draw.io / Visio files only — save the icons you need as SVG or PNG into a folder and add it (draw.io libraries are not read). In a canvas open **Shapes → Icons**: subfolders become categories, names come from the file names (`Arch_Amazon-EC2_64.svg` → *Amazon EC2*; the 16 / 32 / 48 / 64 sizes collapse into one, using the largest SVG), and the search box filters thousands of icons as you type (by name, category and library, and also by common abbreviations and initials such as `s3`, `sqs`, `iam` or `eks`). Library headings and search use the library's name. A placed icon is copied into the note's `images/` (the library folder is only read; up to 2 MB per icon; SVGs are shown as images, so their scripts never run); placing the same icon again uses that copy instead of adding another (a different file with the same name is left as is, and the icon is copied under a free name). A placed icon keeps its name under the picture — edit it with a double-click, connect it with the blue handles (a line going down starts below the name). The icon records the library folder's name and the path inside it (never an absolute path), so renaming a library does not break icons you placed before. A library that cannot be used is listed with the reason (not found, not a folder, unreadable, not an absolute path); the other libraries keep working. The vendors' own terms apply to their icons.

**PDF export**

| Setting | Description | Default |
| --- | --- | --- |
| `fractal.pdfBrowserPath` | Path to Chrome / Edge / Chromium / Brave | `""` (auto-detect) |
| `fractal.pdfStyles` | CSS files applied after the built-in print stylesheet | `[]` |

**AWS (S3 sync and translation)**

| Setting | Description | Default |
| --- | --- | --- |
| `fractal.awsAccessKeyId` | AWS access key ID (empty = your AWS CLI credentials) | `""` |
| `fractal.awsSecretAccessKey` | AWS secret access key | `""` |
| `fractal.awsRegion` | AWS region (empty = your AWS CLI profile's region, else `us-east-1`) | `""` |
| `fractal.translateTerminology` | Custom Terminology: a CSV / TMX file, or the name of a terminology in Amazon Translate | `""` |
| `fractal.s3AutoSync` | Old setting (not used) — set sync and auto sync in the Fractal Settings (it is not moved there) | `false` |

**Google Drive sync**

| Setting | Description | Default |
| --- | --- | --- |
| `fractal.googleDrive.clientId` | Your own Google OAuth client ID (type *Desktop app*). Empty = the client that comes with this build of Fractal | `""` |
| `fractal.googleDrive.clientSecret` | The client secret of your own client | `""` |

**Sync (S3 / Google Drive)**

| Setting | Description | Default |
| --- | --- | --- |
| `fractal.s3AutoSyncDelay` | Seconds after the last change before the auto sync (5–3600, the same for every Fractal — whether a note syncs by itself is set in the Fractal Settings) | `30` |

Whether and where notes sync — on / off, S3 or Google Drive, the S3 location, auto sync on this computer — is not a setting here: it is set for each Fractal in its **Fractal Settings** (⚙ on its row in the Fractal List, or in the header of the Notes view), and each note's destination in its Tools tab ([Sync](#️-sync-with-s3-or-google-drive)).

**Advanced**

| Setting | Description | Default |
| --- | --- | --- |
| `fractal.enableDebugLogging` | Debug logging to the editor's developer tools console | `false` |

Settings from earlier versions are moved automatically on the first start: `fractal.s3*` / `fractal.trans*` → `fractal.aws*`, `fractal.translateTerminologyFile` / `translateTerminologyName` → `fractal.translateTerminology`. `fractal.translateSourceLang` / `translateTargetLang` are no longer settings (the translate popup remembers your choice), and `fractal.pdfIncludeDefaultStyles` was removed (the built-in print stylesheet is always included; override it with `fractal.pdfStyles`).

Image and attachment destinations are fixed by convention rather than by settings (shared `images/` / `files/` inside a note; standalone md outside a note uses the `.fractal.json` sidecar).

The UI is localized in **English, Japanese, Simplified/Traditional Chinese, Korean, Spanish, and French** (`fractal.language`; `default` follows VS Code).

---

## 🛠️ Development

```bash
npm install        # install dependencies
npm run compile    # compile TypeScript + build locales + copy assets
npm run watch      # watch mode
npm test           # run tests (parallel Playwright suite)
vsce package --no-dependencies   # package the extension
```

---

## 💖 Support the project

- [**Sponsor** on GitHub](https://github.com/sponsors/raggbal) — support ongoing maintenance of the project
- **Star** it on [GitHub](https://github.com/raggbal/fractal)
- **Report bugs** and suggest features in [Issues](https://github.com/raggbal/fractal/issues)
- **Contribute** via pull requests

---

## 📄 License

MIT License — free to use in your own projects.

---

## 🙏 Acknowledgements

- Made with love for the VS Code community
