# Logseq Draw.io Plugin — Development Context

## Overview
A standalone Logseq plugin for inline Draw.io diagram editing. Create, edit, and preview diagrams directly in your graph.

Built for **LogseqDB** (the new database version), NOT the legacy file-based Logseq.

## Tech Stack
- TypeScript, Webpack, `@logseq/libs@0.3.2` (DB version SDK, tagged `next`)
- Single source file: `src/index.ts`
- Build: `npm run build` (production), `npm run dev` (watch mode)
- Plugin ID: `logseq-drawio-integration` (defined in `package.json` under `logseq.id`)

## LogseqDB API Gotchas (Critical)

### Property Access
- LogseqDB stores task status as `:logseq.property/status` (namespaced property)
- `getBlock()` returns properties as **entity refs** like `{id: 80}`, NOT resolved strings
- **Must use `getBlockProperties(uuid)`** to resolve refs to actual strings
- `block.title` is the primary text field (not `content` with marker prefixes)

### File Storage
- `DB.setFileContent` only works for built-in config files (`logseq/custom.css` etc), NOT arbitrary `assets/` paths — gives "Invalid path"
- `Assets.makeSandboxStorage()` — stores in `{graph}/assets/storages/{plugin-id}/`, backed up with graph but NOT visible in Assets panel
- `FileStorage` — stores in `~/.logseq/storages/{plugin-id}/`, separate from graph
- There is NO plugin API to write to the main `assets/` folder or create first-class assets

## Architecture

### Slash Command & Renderer
- `/Draw.io` slash command creates `{{renderer :drawio, diagramId}}` macro
- `onMacroRendererSlotted` renders SVG preview via `provideUI` with base64 `<img>` tag
- Double-click preview opens editor

### Editor Window
- Floating window injected into `top.document` (Logseq's main Electron window)
- Custom drag handle, fullscreen toggle, close button
- Custom resize handle with cover div to prevent iframe mouse-stealing
- No backdrop — Logseq is interactive behind the window

### PostMessage Bridge (the hard part)
- iframe loads `https://embed.diagrams.net/?embed=1&proto=json&spin=1`
- **DO NOT add `&configure=1`** — draw.io sends `configure` event but the reply never reaches it in Electron, blocking the `init` event forever
- **Critical**: draw.io checks `evt.source == window.parent` before accepting `load` action
- Since the iframe is in `top.document` but our plugin runs in a sandboxed iframe, `postMessage` from plugin code has wrong `evt.source`
- **Solution**: `drawioPost()` injects a `<script>` tag into `top.document` that calls `iframe.contentWindow.postMessage()` — this executes in `top`'s context so `evt.source == window.parent` is satisfied
- Message flow: `init` → reply with `{action: "load", xml, autosave: 1}` → editor loads
- On save/close: request `{action: "export", format: "svg"}` → receive SVG data → save → close

### Storage
- Uses `logseq.Assets.makeSandboxStorage()` (graph-local, survives sync/backup)
- Files: `drawio-{uuid}.drawio` (XML) and `drawio-{uuid}.svg` (preview)
- SVG preview rendered as base64 data URL in `<img>` tag (inline SVG gets sanitized by Logseq)
- Preview width can be stored as 3rd renderer argument: `{{renderer :drawio, id, 500}}`

## Common Issues & Solutions

| Problem | Solution |
|---|---|
| draw.io shows infinite spinner | Check that `configure=1` is NOT in URL; ensure `drawioPost` uses injected script |
| SVG preview empty | Use base64 `<img>` tag, not inline SVG |
| Resize drops handle | Use cover div over iframe during resize/drag |
| "Invalid path" on setFileContent | Use `makeSandboxStorage()` instead |
| iframe disappears after 0.5s | Filter message handler to only known draw.io events (`init`, `autosave`, `save`, `export`, `exit`) — Logseq internal messages with `event` field trigger false matches |
