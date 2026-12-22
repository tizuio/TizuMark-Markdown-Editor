# The Under-10MB Free Markdown Editor: Math, Diagrams & Search Built In — Zero Plugins Needed

My way of writing documents is simple: open the editor, type, close it.

But before that little routine, there's a whole setup ritual to get through.

**With VS Code**, you install plugins one by one: a Markdown preview enhancer, math rendering, diagram rendering... Then RAM usage climbs to hundreds of MB and startup takes a few seconds. It's powerful, sure — but sometimes I just want to write two thousand words.

**With Typora**, the experience really is light. But it's paid (about ¥88). It's just a writing tool; I've always felt that writing Markdown shouldn't cost money.

So I built my own: **TizuMark**.

**Under 10MB. Free.**

Double-click and it's open — no waiting through a startup animation. Math, flowcharts, code highlighting, three kinds of search — it's all in there. **Not a single plugin to install.**

---

## What Makes It Stand Out

Here's what it does. A 30-second scan will tell you if it fits:

- **Zero plugins** — KaTeX math (type `\` for command completion), Mermaid diagrams (with ELK auto-layout), 100+ language syntax highlighting, three kinds of search — all built in. No plugins fighting each other, nothing breaking after an update, and nothing to reconfigure when you switch machines.
- **Opens in a double-click, under 10MB** — Rust + Tauri v2, using your system's own WebView instead of bundling an entire Chromium.
- **Three kinds of search** — `Ctrl+F` find & replace in the current document, `Ctrl+H` cross-file search, `Ctrl+P` file quick-open.
- **Everything a writer needs** — Typora-style live WYSIWYG preview + horizontal/vertical split, outline navigation, breadcrumbs, folder workspace, multi-tabs (drag to reorder, right-click to rename, tear off into standalone windows), slash commands.
- **The right view for each file type** — Markdown auto-splits into preview + edit; images open as read-only preview; code / plain text go straight into pure edit mode, no useless preview pane forced on you.
- **Long documents stay smooth** — chunked rendering + focus-windowed preview + virtual scrolling in pure-preview mode, so tens of thousands of lines still scroll fluidly.
- **Customize it your way** — 6 color schemes; separate fonts for editor / preview / code blocks with a full searchable list of installed system fonts plus the ability to import your own font files; **every single shortcut is remappable**, with four presets included.
- **Images, worry-free** — auto MD5 dedup on paste, optional storage to `assets/` or Base64 inline, relative-path support, Obsidian-style `![[image]]` syntax, click to zoom.
- **Export chores handled too** — Word / HTML / long PNG / PDF, no extra tools like Pandoc required.
- **Fully offline** — no account, no internet, open it and write.

![Main interface overview](screenshots/01-main.png)

---

## The Numbers First

Below are typical measured values; results vary by machine, for reference only.

| | VS Code | Typora | TizuMark |
|---|---|---|---|
| Installer | 80–150 MB | 30–50 MB | **Under 10 MB** |
| Cold start | 3–8 s | 1–2 s | **< 1 s** |
| Price | Free | **Paid (~¥88)** | **Free** |
| Math | **Plugin needed** | Built-in | Built-in (KaTeX) |
| Diagrams | **Plugin needed** | ✗ | Built-in (Mermaid + ELK) |
| Folder-wide search | **Needs setup** | ✗ | Built-in (cross-file) |
| File quick-open | Built-in | ✗ | Built-in (Ctrl+P) |
| Auto-update | Manual | Yes | **Built-in (check + one-click upgrade)** |
| UI languages | Needs localization | Built-in | **Native Chinese / English / Spanish** |

Under 10 MB is roughly the size of a phone photo.

Small isn't squeezed out by late-stage optimization; it's decided by the architecture: **Rust + Tauri v2**, which uses the system's own WebView instead of packing a full Chromium into the installer like Electron does.

---

## Three Kinds of Search

What really eats time in document work isn't always the writing — it's the finding. So search comes in three flavors, each handling its own case.

### Ctrl+F — Find & Replace in Document

Search as you type, with a live match count on the right. **Both the editor and preview highlight simultaneously**, so in split view you can spot your target at a glance without flipping between source and rendered output.

Supports case-sensitive matching, regular expressions, and wrap-around. Replace and replace-all support regex back-references like `$1`, `$&` — handy for batch reformatting or unifying terminology.

Select some text and press Ctrl+F and the selection is auto-filled into the search box. In pure-preview mode a standalone preview search panel appears, carrying over whatever you've selected on the page.

![Find and replace](screenshots/02-find.png)

### Ctrl+H — Cross-File Search

This is the one I reach for most when writing project docs or organizing a note library. Many lightweight editors only manage "search within the current file"; going cross-file means reaching for an external tool.

Two scopes to choose from: **all currently open tabs**, or **a specified directory** searched recursively. Results are grouped by file, each file headed by its path and match count, with each match listing line number, column, and context snippet, and a grand total up top.

Click any result to jump: the file opens, the matching text is selected, the view scrolls to it, **both editor and preview highlight the location**, and your current view mode is left untouched.

Directory traversal is implemented natively in Rust (one recursive scan, not per-directory back-and-forth calls), automatically skipping `node_modules`, `target`, `.git` and dot-directories, and by default searching only md / markdown / txt. The search has upper-bound protection (max 2000 files in scope, 5000 total matches), so huge directories won't freeze the UI.

![Cross-file search](screenshots/03-findcrossfile.png)

> A small note about a shortcut change along the way. Cross-file search was originally planned for `Ctrl+Shift+F`, but in practice that combo gets intercepted at the OS level by Sogou and Microsoft Pinyin's "simplified/traditional toggle" — the keypress never reaches the app. So it became `Ctrl+H`. Choosing keybindings that dodge IME hotkeys for Chinese users is a trade-off most non-Chinese editors never think to make.

### Ctrl+P — Quick File Open

Like VS Code's Quick Open: type to filter file names and paths, `↑` `↓` to select, Enter to open, Esc or click-outside to dismiss.

The file list comes from a single native traversal of the workspace on the Rust side (falling back to the current file's directory when no workspace is open), with a 50,000-file cap. The list re-scans when the window regains focus, so a file you just created is searchable immediately. With empty input it lists the first 50 files in the workspace (sorted by name) — handy as a quick switcher.

![Quick file open](screenshots/04-findfile.png)

> All three search shortcuts can be remapped in the Shortcuts settings.

---

## An Interface Arranged Around How You Write

**Live WYSIWYG preview** — the same writing style as Typora: text stays fully formatted, click anywhere to edit it, and only the block under your cursor shows source. Edit table cells in place, **drag to add or remove rows and columns**, tick task checkboxes, and see code highlighting — editing state matches the rendered state pixel for pixel, no bouncing between source and output.

**Horizontal / vertical split** — if you prefer the classic way, double-click the divider in source mode to flip the split from side-by-side to top-bottom; both the direction and the ratio are remembered. Either pane can collapse into an edge-docked semicircle handle — as clean or as focused as you like.

**Smart view switching by file type** — Markdown auto-splits into preview + edit; images open as read-only preview; plain text and code go straight into pure edit mode (no preview pane). Every file type gets the most fitting way to open. Whatever view you close the app in is restored on the next launch; the top-bar switch button always shows the current mode (Read / Source / Live Preview). And when a file has unsaved changes, a prominent red "Unsaved" badge appears next to the file name.

**Multiple tabs** — a dozen files open without feeling cramped; tabs scroll horizontally when there are too many and can be reordered by dragging or renamed via right-click (renaming a saved file also renames it on disk).

**Outline navigation** — headings are parsed into a tree automatically; one click in the sidebar jumps anywhere. Supports subtree collapsing, draggable width, and full hide.

**Breadcrumbs** — the top of the editor shows your current heading path, so you always know which level of the document you're in; click to jump back.

**Slash commands** — type `/` to bring up a command list for inserting tables, math, diagrams, and callouts without touching the mouse. Commands can be sorted and hidden, keeping only the ones you use.

![Tabs and tab-bar scrolling](screenshots/05-tabs.png)

---

## Math, Diagrams, Code

These are the things you can't avoid when writing technical documents. In VS Code you'd stitch them together with plugins; in TizuMark they're built in — nothing to install:

**KaTeX math** — `$E=mc^2$` inline, `$$\sum_{i=1}^n i^2$$` as a standalone block; matrices and equation systems supported, plus the LaTeX-style `\(...\)` / `\[…\]` delimiters. Type `\` for command completion with common commands first and Tab through placeholders. No LaTeX installation required.

![KaTeX math rendering](screenshots/06-math.png)

**Mermaid** — flowcharts, sequence diagrams, Gantt charts, state diagrams, class diagrams, pie charts — write the code and it renders automatically, with colors that follow the light/dark theme. Declare `layout: elk` in the frontmatter to enable the ELK auto-layout engine, so complex diagrams don't need manual coordinates.

![Mermaid diagram rendering](screenshots/07-mermaid.png)

**Code highlighting** — 100+ languages auto-detected and colored, with a copy button on hover. Line numbers and word wrap are off by default and can be enabled in settings.

![Syntax highlighting](screenshots/08-code.png)

**GFM syntax, plus a few extras:**

| Feature | Description |
|---|---|
| Task lists | `- [ ]` `- [x]`, clickable in preview with source sync |
| Callouts | Note / Tip / Warning / Caution / Important |
| Highlight | `==text==` |
| Superscript / subscript | `<sup>x²</sup>` `<sub>x₂</sub>` |
| Footnotes | With back-links ↩ |
| Definition lists | term -> definition |
| Emoji shortcodes | `:rocket:` → 🚀 |
| Table of contents | `[TOC]` auto-generated |
| Abbreviations | `*[HTML]: HyperText...` |
| Smart punctuation | Auto-tunes Chinese & English punctuation |
| Obsidian image embed | `![[image path]]`, optional `\|600` or `\|600x400` sizing |
| Tables, quotes, links, images | All supported |

![Five callout styles (Note / Tip / Important / Warning / Caution)](screenshots/09-callout.png)

---

## Themes and Fonts, Configured Your Way

Light, dark, or follow-system. When you switch, editor and preview change together — not a simple color inversion.

![Dark theme](screenshots/10-theme.png)

Six color schemes: Default, Classic, Sunset, Forest, Nord, Dusk.

Fonts for editor, preview, and code blocks are set independently. Installed system fonts are listed in full with search (DengXian, Microsoft YaHei, PingFang, Source Han Sans... if it's installed, it's selectable), and you can import your own font files (ttf / otf / woff / woff2) with a live preview.

Hold `Ctrl` and scroll to scale editor and preview font sizes continuously — the value is remembered a few seconds after you release, so you never have to dive into settings for an off font size.

![Font settings](screenshots/11-font.png)

---

## Export Chores, Handled Too

- **DOCX** — the easy path for homework and submissions. Math and Mermaid diagrams are rasterized to images, task lists become ☑/☐, and code blocks and callouts are converted to inline styles Word understands. Images auto-scale proportionally: anything wider than 500px is capped at 500px, anything taller than a page shrinks to fit, and small images keep their original size rather than being upscaled — no blown-out pages, no smeared pixels. The whole conversion runs on a background thread, so large documents never freeze the UI.
- **HTML** — a single self-contained file with images inlined as base64 and KaTeX/highlight.js styles embedded. No external dependencies — send it to anyone and it opens.
- **Long PNG** — 800px wide, auto-height, at 2x sharpness. Ready to drop straight into blog posts or social feeds.
- **PDF** — one-click direct export with WYSIWYG layout; headers/footers and background graphics are configurable. Only a very old WebView2 runtime falls back to the system print dialog.

None of the four require extra conversion tools like Pandoc.

![Export menu](screenshots/12-export.png)

---

## Toolbar and Shortcuts

Bold, italic, strikethrough, links, images, horizontal rules, highlight, superscript, subscript — the everyday ones are on the toolbar. The "Insert Structure" dropdown holds templates for tables, code blocks, blockquotes, math, Mermaid, and tables of contents. Lists, all six heading levels, and the five callout types are one click away too.

The toolbar folds away with one click. Whether Enter inserts a `<br>` or keeps paragraph spacing is configurable. The status bar shows live word counts.

Shortcuts like Ctrl+B for bold, Ctrl+S to save, and Ctrl+\ to toggle views can all be changed in the panel when they don't match your habits: click "Modify", press the new combination, done instantly. Tired of remapping one by one? Four presets are built in — **Default / VSCode / Typora / Sublime Text** — switch wholesale with one click. Coming from another editor, your muscle memory carries straight over.

![Custom shortcut settings](screenshots/13-shortcuts.png)

---

## Images

- Auto-dedup on paste (by MD5) — the same image pasted twice never gets stored twice
- Both local and network images supported
- Obsidian-style embed `![[image path]]` (with optional `|600`, `|600x400` sizing)
- Storage as "copy to assets/" or "embed as Base64": the former suits version control, the latter lets a single file be shared
- Relative (survives moving the folder) and absolute path modes
- Click an image in the preview to open a viewer with drag-pan, **cursor-anchored** scroll zoom, and double-click to reset

![Image insertion and settings](screenshots/14-image.png)

---

## Folder Workspace

Beyond single files, you can open a whole folder via `File → Open Folder` and browse it in the sidebar file tree, opening files on click. Changes made by external programs refresh automatically; if the file watcher ever drops, reconnect with one click.

The file tree's right-click menu covers full file operations: new, cut, copy, paste, rename, delete — and reveal-in-file-manager in one click. Files and folders can be drag-dropped to move them; the title bar has a one-click "Up One Level"; clicking the "Files" title switches workspace. Creating a file with an existing name auto-renames it instead of overwriting, and each folder remembers its own tabs and sidebar state. Tab context menus offer rename, close-others/all, copy path, and reveal in folder. Even better: drag an image or md file from the tree straight **into the editor** — images insert a reference `![name](relative-path)` at the drop point, md files insert a cross-document link — no more typing relative paths by hand.

![Folder workspace + sidebar file tree](screenshots/15-workspace.png)

---

## Long Documents Stay Smooth

Novels, notes, research archives — documents only get longer. Rendering is chunked with focus-windowed preview around the caret, and pure-preview mode uses virtual scrolling — only content near the current reading area is rendered, so the UI never chokes on a full-document render.

![Smooth large-document preview](screenshots/16-large.png)

---

## One Window Not Enough? Open Another

Writing across monitors or comparing two documents — when tabs alone get cramped, drag a tab out of the window and it becomes a standalone editor window; or right-click a tab and choose "Open in New Window / Move to New Window" (hold Ctrl while dragging to move). Every window has its own full file tree and outline, independent of the rest. Closing, exiting, and update installs are coordinated across windows automatically, and everything restores as usual next launch.

---

## And the Details

File handling: `.md` / `.markdown` file association opens on double-click; drag a file or folder into the window to open (batches welcome); you can also open a specific file from the command line with `TizuMark <file path>`; recently opened files are tracked; if a file is changed by another program you're prompted to reload rather than silently overwritten; and after a restart your previous tabs and workspace are all still there.

Layout preferences live in settings: global text alignment supports justify / center / right, applied consistently in reading mode, live preview, and Word export.

System-level: a system tray is supported — closing the window can quit, minimize to tray, or ask each time; a global hotkey can be set to bring TizuMark back from any other window; updates are checked silently on launch with a prompt and download progress when a new version exists, the installer is cached locally (already-downloaded setups aren't re-downloaded) and you can "skip this version"; single-instance running — a second launch just focuses the existing window, and files handed to the new instance are opened by the running one.

Others: editor, preview, and tabs each have their own context menus (copy as HTML, copy path, close other tabs, and more); the UI switches between Chinese, English, and Spanish; a built-in rehype-sanitize pipeline filters HTML/CSS on rendered content to guard against XSS.

No account, no internet, fully usable offline.

---

## Download

- Gitee (fast in China): https://gitee.com/tizu/TizuMark-Markdown-Editor/releases
- GitHub: https://github.com/tizuio/TizuMark-Markdown-Editor/releases

**Windows** is available now; macOS and Linux are in progress.

Three package types: the classic **NSIS installer** (recommended — sets up file associations and a desktop shortcut), **MSI** (enterprise bulk deploy / group policy), and a **portable** single file (no install, no registry writes, run it straight from a USB drive).

Download the installer → double-click → open → start writing.

> On first install or after an upgrade, the app auto-opens a getting-started guide and a full syntax demo (`demo.md`) so you can get up to speed quickly without digging through docs. You can also reach it anytime under `Help → Guide`.

Completely free, every feature included after install. If you, too, think writing Markdown shouldn't start with half an hour of setup — give it a try.
