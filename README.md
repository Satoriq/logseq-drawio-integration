# Logseq Draw.io Integration

Create, edit, and preview [Draw.io](https://www.drawio.com/) diagrams directly inside Logseq DB.

> This plugin was vibe coded, only security/privacy was checked manually.

> This plugin is not affiliated with or endorsed by JGraph/diagrams.net.

## Features

- `/Draw.io` slash command to insert a diagram
- Floating editor window — drag, resize, fullscreen
- SVG preview inline in your blocks
- Auto-save on every change
- Resizable preview via renderer argument: `{{renderer :drawio, id, 500}}`

## How it works

Type `/Draw.io` to insert a diagram block. Double-click the preview to reopen the editor. The editor loads draw.io in an iframe — no account or external service needed beyond the embed URL.

## Data storage

Diagram data is stored locally in your graph using Logseq's sandbox storage (`Assets.makeSandboxStorage()`):

- **Location:** `{graph}/assets/storages/logseq-drawio-integration/` (You can copy/delete any .drawio file from there)
- **Files per diagram:** `drawio-{id}.drawio` (XML source) and `drawio-{id}.svg` (preview)
- **Backup:** Included when you back up or sync your graph
- **Not visible** in Logseq's Assets panel — this is a Logseq API limitation

## Video presentation (click on image)

<p align="center">
  <a href="https://www.youtube.com/watch?v=D-YhrRH6png">
    <img
      src="https://raw.githubusercontent.com/satoriq/logseq-drawio-integration/main/github-assets/github-image.png"
      alt="Panes mode video showcase"
      width="100%"
    />
  </a>
</p>


## Install

Install from the Logseq Marketplace, or load manually:

1. Download `package.zip` from [Releases](https://github.com/Satoriq/logseq-drawio-integration/releases)
2. Unzip and load as a local plugin in Logseq

## Build from source

```bash
npm install
npm run build
```

## License

MIT
