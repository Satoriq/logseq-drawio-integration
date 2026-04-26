import "@logseq/libs";

const LOG_PREFIX = "[drawio]";

function log(...args: unknown[]) {
  console.info(LOG_PREFIX, ...args);
}

// ─────────────────────────────────────────────────────────────
// Constants
// ─────────────────────────────────────────────────────────────
const DRAWIO_EMBED_URL = "https://embed.diagrams.net/?embed=1&proto=json&spin=1";
const DRAWIO_EMBED_ORIGIN = new URL(DRAWIO_EMBED_URL).origin;
const DRAWIO_PREFIX = "drawio-";
const DRAWIO_RENDERER_KEY = ":drawio";
const DRAWIO_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const MAX_PREVIEW_WIDTH = 4000;

const DRAWIO_EMPTY_XML = `<mxfile><diagram name="Page-1"><mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/></root></mxGraphModel></diagram></mxfile>`;

// Use native graph assets storage
const drawioStorage = logseq.Assets.makeSandboxStorage();

function isValidDiagramId(diagramId: string): boolean {
  return DRAWIO_ID_PATTERN.test(diagramId);
}

function normalizeDiagramId(diagramId?: string): string | null {
  const normalized = diagramId?.trim();
  return normalized && isValidDiagramId(normalized) ? normalized : null;
}

function normalizeBlockUuid(blockUuid?: string): string | null {
  const normalized = blockUuid?.trim();
  if (!normalized || normalized.length > 256) return null;
  return /[\s<>"']/.test(normalized) ? null : normalized;
}

function drawioStorageKey(diagramId: string, extension: "drawio" | "svg"): string {
  if (!isValidDiagramId(diagramId)) {
    throw new Error("Invalid draw.io diagram id");
  }
  return `${DRAWIO_PREFIX}${diagramId}.${extension}`;
}

function parsePreviewWidth(widthStr?: string): number | undefined {
  if (!widthStr) return undefined;
  const width = Number.parseInt(widthStr.trim(), 10);
  if (!Number.isFinite(width) || width <= 0) return undefined;
  return Math.min(width, MAX_PREVIEW_WIDTH);
}

function escapeHtmlAttribute(value: string): string {
  const escapes: Record<string, string> = {
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    "\"": "&quot;",
    "'": "&#39;",
  };
  return value.replace(/[&<>"']/g, char => escapes[char]);
}

function pathToFileUrl(filePath: string): string {
  const normalizedPath = filePath.replace(/\\/g, "/");
  const absolutePath = normalizedPath.startsWith("/") ? normalizedPath : `/${normalizedPath}`;
  const encodedPath = absolutePath
    .split("/")
    .map((segment, index) => {
      if (index === 0) return "";
      if (index === 1 && /^[A-Za-z]:$/.test(segment)) return segment;
      return encodeURIComponent(segment);
    })
    .join("/");
  return `file://${encodedPath}`;
}

function isSvgContent(content: string): boolean {
  const normalized = content.trimStart().toLowerCase();
  return normalized.startsWith("<svg") || (normalized.startsWith("<?xml") && normalized.includes("<svg"));
}

function decodeDrawioSvgData(data: string): string | null {
  try {
    const commaIndex = data.indexOf(",");
    let svgData: string;

    if (data.startsWith("data:")) {
      if (commaIndex === -1) return null;

      const metadata = data.slice(0, commaIndex).toLowerCase();
      const payload = data.slice(commaIndex + 1);
      if (!metadata.startsWith("data:image/svg+xml")) return null;

      if (metadata.endsWith(";base64")) {
        // Properly decode UTF-8 from base64 (atob alone mangles multi-byte chars like arrows).
        const raw = atob(payload);
        const bytes = new Uint8Array(raw.length);
        for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
        svgData = new TextDecoder().decode(bytes);
      } else {
        svgData = decodeURIComponent(payload);
      }
    } else {
      svgData = data;
    }

    return isSvgContent(svgData) ? svgData : null;
  } catch {
    return null;
  }
}

// ─────────────────────────────────────────────────────────────
// Storage
// ─────────────────────────────────────────────────────────────
async function drawioLoad(diagramId: string): Promise<string> {
  try {
    const content = await drawioStorage.getItem(drawioStorageKey(diagramId, "drawio"));
    if (content) return content as string;
  } catch (e) {
    log("load failed:", e);
  }
  return DRAWIO_EMPTY_XML;
}

async function drawioSave(diagramId: string, xml: string): Promise<void> {
  try {
    await drawioStorage.setItem(drawioStorageKey(diagramId, "drawio"), xml);
    log("saved XML for", diagramId);
  } catch (e) {
    log("save failed:", e);
  }
}

async function drawioSaveSvg(diagramId: string, svg: string): Promise<void> {
  try {
    await drawioStorage.setItem(drawioStorageKey(diagramId, "svg"), svg);
    log("saved SVG for", diagramId);
  } catch (e) {
    log("save SVG failed:", e);
  }
}

async function drawioLoadSvg(diagramId: string): Promise<string | null> {
  try {
    const content = await drawioStorage.getItem(drawioStorageKey(diagramId, "svg"));
    if (content) return content as string;
  } catch (e) { /* ignore */ }
  return null;
}

// ─────────────────────────────────────────────────────────────
// Editor State & PostMessage Bridge
// ─────────────────────────────────────────────────────────────
let activeDrawioEditor: {
  iframe: HTMLIFrameElement;
  overlay: HTMLDivElement;
  diagramId: string;
  slot: string;
  preloadedXml: string;
  blockUuid: string;
} | null = null;

// Post message to draw.io iframe FROM top's context so evt.source == window.parent
function drawioPost(data: any) {
  if (!activeDrawioEditor) return;
  const topDoc = top?.document;
  if (!topDoc) return;
  const iframeId = activeDrawioEditor.iframe.id;
  const json = JSON.stringify(JSON.stringify(data));
  const targetOrigin = JSON.stringify(DRAWIO_EMBED_ORIGIN);
  const script = topDoc.createElement("script");
  script.textContent = `document.getElementById(${JSON.stringify(iframeId)})?.contentWindow?.postMessage(${json}, ${targetOrigin});`;
  topDoc.body.appendChild(script);
  script.remove();
}

function handleDrawioMessage(e: MessageEvent) {
  if (!activeDrawioEditor) return;
  if (e.origin !== DRAWIO_EMBED_ORIGIN || e.source !== activeDrawioEditor.iframe.contentWindow) return;
  if (typeof e.data !== "string") return;
  let msg: any;
  try { msg = JSON.parse(e.data); } catch { return; }
  if (!msg.event) return;
  if (!["init", "autosave", "save", "export", "exit"].includes(msg.event)) return;

  const { diagramId, preloadedXml } = activeDrawioEditor;
  log("message event:", msg.event);

  switch (msg.event) {
    case "init":
      log("sending load, xml length:", preloadedXml.length);
      drawioPost({ action: "load", xml: preloadedXml, autosave: 1 });
      break;

    case "autosave":
      if (typeof msg.xml === "string") {
        void drawioSave(diagramId, msg.xml);
      }
      break;

    case "save":
      drawioPost({ action: "export", format: "svg", spinKey: "saving" });
      if (typeof msg.xml === "string") {
        void drawioSave(diagramId, msg.xml);
      }
      break;

    case "export":
      if (typeof msg.data === "string" && msg.data) {
        const svgData = decodeDrawioSvgData(msg.data);
        if (!svgData) {
          log("ignored non-SVG export");
          closeDrawioEditor();
          break;
        }
        drawioSaveSvg(diagramId, svgData).then(() => {
          closeDrawioEditor();
        });
      } else {
        closeDrawioEditor();
      }
      break;

    case "exit":
      drawioPost({ action: "export", format: "svg" });
      break;
  }
}

// ─────────────────────────────────────────────────────────────
// Editor Window
// ─────────────────────────────────────────────────────────────
function closeDrawioEditor() {
  if (!activeDrawioEditor) return;
  const { slot, diagramId, overlay, blockUuid } = activeDrawioEditor;
  overlay.remove();
  activeDrawioEditor = null;
  top?.removeEventListener("message", handleDrawioMessage);
  logseq.Editor.getBlock(blockUuid).then(block => {
    let width: number | undefined;
    if (block) {
      const match = (block.title || block.content || "").match(new RegExp(`${DRAWIO_RENDERER_KEY},\\s*[^,]+,\\s*(\\d+)`));
      if (match) width = parseInt(match[1], 10);
    }
    void renderDrawioPreview(slot, diagramId, blockUuid, width);
  });
}

async function openDrawioEditor(slot: string, diagramId: string, blockUuid?: string) {
  if (activeDrawioEditor) closeDrawioEditor();
  const safeDiagramId = normalizeDiagramId(diagramId);
  if (!safeDiagramId) {
    log("invalid diagram id");
    return;
  }

  const topDoc = top?.document;
  if (!topDoc) return;

  const preloadedXml = await drawioLoad(safeDiagramId);
  log("preloaded XML, length:", preloadedXml.length);

  // No backdrop — user can interact with Logseq behind the window
  const overlay = topDoc.createElement("div");
  overlay.id = "drawio-editor-overlay";
  overlay.style.cssText = "position:fixed;top:0;left:0;width:0;height:0;z-index:99998;";

  // Floating window
  const win = topDoc.createElement("div");
  win.id = "drawio-editor-window";
  win.style.cssText = "position:fixed;top:5vh;left:5vw;width:90vw;height:90vh;z-index:99999;display:flex;flex-direction:column;background:#fff;border-radius:8px;box-shadow:0 8px 32px rgba(0,0,0,0.3);overflow:hidden;min-width:400px;min-height:300px;";

  // Floating toolbar — overlaid on top of iframe
  const toolbar = topDoc.createElement("div");
  toolbar.style.cssText = "position:absolute;bottom:40px;right:10px;z-index:100000;display:flex;gap:4px;opacity:0.7;transition:opacity 0.15s;";
  toolbar.onmouseenter = () => { toolbar.style.opacity = "1"; };
  toolbar.onmouseleave = () => { toolbar.style.opacity = "0.7"; };

  const btnStyle = "width:30px;height:30px;border:none;border-radius:6px;background:rgba(255,255,255,0.95);cursor:pointer;font-size:15px;display:flex;align-items:center;justify-content:center;box-shadow:0 2px 8px rgba(0,0,0,0.15);";

  // Drag button
  const dragBtn = topDoc.createElement("button");
  dragBtn.innerHTML = "&#x2817;";
  dragBtn.title = "Drag to move";
  dragBtn.style.cssText = btnStyle + "cursor:move;font-size:18px;";
  toolbar.appendChild(dragBtn);

  // Fullscreen button
  const fullscreenBtn = topDoc.createElement("button");
  fullscreenBtn.innerHTML = "&#x26F6;";
  fullscreenBtn.title = "Toggle fullscreen";
  fullscreenBtn.style.cssText = btnStyle;
  let isFullscreen = false;
  let savedBounds = { top: "", left: "", width: "", height: "" };
  fullscreenBtn.onclick = () => {
    if (!isFullscreen) {
      savedBounds = { top: win.style.top, left: win.style.left, width: win.style.width, height: win.style.height };
      win.style.top = "0";
      win.style.left = "0";
      win.style.width = "100vw";
      win.style.height = "100vh";
      win.style.borderRadius = "0";
      isFullscreen = true;
    } else {
      win.style.top = savedBounds.top;
      win.style.left = savedBounds.left;
      win.style.width = savedBounds.width;
      win.style.height = savedBounds.height;
      win.style.borderRadius = "8px";
      isFullscreen = false;
    }
  };
  toolbar.appendChild(fullscreenBtn);

  // Open in app button
  const openAppBtn = topDoc.createElement("button");
  openAppBtn.innerHTML = "&#x2197;";
  openAppBtn.title = "Open in Draw.io desktop app";
  openAppBtn.style.cssText = btnStyle;
  openAppBtn.onclick = async () => {
    const graph = await logseq.App.getCurrentGraph();
    if (!graph?.path) {
      log("no graph path, cannot open file");
      return;
    }
    const filePath = `${graph.path}/assets/storages/logseq-drawio-integration/${DRAWIO_PREFIX}${safeDiagramId}.drawio`;
    const fileUrl = pathToFileUrl(filePath);

    const parentWin = parent?.window as any;

    if (parentWin?.apis?.openPath) {
      log("trying parent.window.apis.openPath");
      parentWin.apis.openPath(filePath);
      return;
    }
    if (parentWin?.apis?.openExternal) {
      log("trying parent.window.apis.openExternal");
      parentWin.apis.openExternal(fileUrl);
      return;
    }

    // Fallback: plugin SDK
    log("trying logseq.App.openExternalLink with file:// URL");
    logseq.App.openExternalLink(fileUrl);
  };
  toolbar.appendChild(openAppBtn);

  // Close button
  const closeBtn = topDoc.createElement("button");
  closeBtn.innerHTML = "&#x2715;";
  closeBtn.title = "Close";
  closeBtn.style.cssText = btnStyle + "color:#e74c3c;font-weight:bold;";
  closeBtn.onmouseenter = () => { closeBtn.style.background = "#e74c3c"; closeBtn.style.color = "#fff"; };
  closeBtn.onmouseleave = () => { closeBtn.style.background = "rgba(255,255,255,0.95)"; closeBtn.style.color = "#e74c3c"; };
  closeBtn.onclick = () => {
    if (activeDrawioEditor) {
      drawioPost({ action: "export", format: "svg" });
    } else {
      closeDrawioEditor();
    }
  };
  toolbar.appendChild(closeBtn);

  win.appendChild(toolbar);

  // Drag logic with cover div to prevent iframe from stealing mouse
  let isDragging = false;
  let dragOffsetX = 0, dragOffsetY = 0;
  let dragCover: HTMLDivElement | null = null;

  dragBtn.addEventListener("mousedown", (e) => {
    isDragging = true;
    dragOffsetX = e.clientX - win.offsetLeft;
    dragOffsetY = e.clientY - win.offsetTop;
    dragCover = topDoc.createElement("div");
    dragCover.style.cssText = "position:absolute;top:0;left:0;width:100%;height:100%;z-index:99999;cursor:move;";
    win.appendChild(dragCover);
    e.preventDefault();
  });
  topDoc.addEventListener("mousemove", (e) => {
    if (!isDragging) return;
    win.style.left = (e.clientX - dragOffsetX) + "px";
    win.style.top = (e.clientY - dragOffsetY) + "px";
  });
  topDoc.addEventListener("mouseup", () => {
    if (isDragging && dragCover) {
      dragCover.remove();
      dragCover = null;
    }
    isDragging = false;
  });

  // Iframe
  const iframe = topDoc.createElement("iframe");
  iframe.id = "drawio-editor-iframe";
  iframe.style.cssText = "flex:1;border:none;margin:0;padding:0;display:block;background:#fff;";
  iframe.setAttribute("frameborder", "0");
  win.appendChild(iframe);

  // Custom resize handle (bottom-right corner)
  const resizeHandle = topDoc.createElement("div");
  resizeHandle.style.cssText = "position:absolute;bottom:0;right:0;width:16px;height:16px;cursor:nwse-resize;z-index:100000;";
  resizeHandle.innerHTML = `<svg width="16" height="16" viewBox="0 0 16 16"><circle cx="12" cy="12" r="1.5" fill="#999"/><circle cx="8" cy="12" r="1.5" fill="#999"/><circle cx="12" cy="8" r="1.5" fill="#999"/><circle cx="4" cy="12" r="1.5" fill="#999"/><circle cx="12" cy="4" r="1.5" fill="#999"/><circle cx="8" cy="8" r="1.5" fill="#999"/></svg>`;
  win.appendChild(resizeHandle);

  // Resize logic with cover to prevent iframe from stealing mouse
  let isResizing = false;
  let resizeStartX = 0, resizeStartY = 0, resizeStartW = 0, resizeStartH = 0;
  let resizeCover: HTMLDivElement | null = null;

  resizeHandle.addEventListener("mousedown", (e) => {
    isResizing = true;
    resizeStartX = e.clientX;
    resizeStartY = e.clientY;
    resizeStartW = win.offsetWidth;
    resizeStartH = win.offsetHeight;
    resizeCover = topDoc.createElement("div");
    resizeCover.style.cssText = "position:absolute;top:0;left:0;width:100%;height:100%;z-index:99999;cursor:nwse-resize;";
    win.appendChild(resizeCover);
    e.preventDefault();
    e.stopPropagation();
  });

  topDoc.addEventListener("mousemove", (e) => {
    if (!isResizing) return;
    const newW = Math.max(400, resizeStartW + (e.clientX - resizeStartX));
    const newH = Math.max(300, resizeStartH + (e.clientY - resizeStartY));
    win.style.width = newW + "px";
    win.style.height = newH + "px";
  });

  topDoc.addEventListener("mouseup", () => {
    if (isResizing && resizeCover) {
      resizeCover.remove();
      resizeCover = null;
    }
    isResizing = false;
  });

  overlay.appendChild(win);

  activeDrawioEditor = { iframe, overlay, diagramId: safeDiagramId, slot, preloadedXml, blockUuid: blockUuid || safeDiagramId };
  top!.addEventListener("message", handleDrawioMessage);

  topDoc.body.appendChild(overlay);
  iframe.src = DRAWIO_EMBED_URL;
}

// ─────────────────────────────────────────────────────────────
// Preview
// ─────────────────────────────────────────────────────────────
async function renderDrawioPreview(slot: string, diagramId: string, blockUuid?: string, width?: number) {
  const safeDiagramId = normalizeDiagramId(diagramId);
  if (!safeDiagramId) {
    log("invalid diagram id");
    return;
  }

  const safeBlockUuid = normalizeBlockUuid(blockUuid) || "";
  const diagramIdAttr = escapeHtmlAttribute(safeDiagramId);
  const blockUuidAttr = escapeHtmlAttribute(safeBlockUuid);
  const normalizedWidth = typeof width === "number" && Number.isFinite(width) && width > 0
    ? Math.min(Math.round(width), MAX_PREVIEW_WIDTH)
    : undefined;
  const svg = await drawioLoadSvg(safeDiagramId);
  const widthStyle = normalizedWidth ? `width:${normalizedWidth}px;max-width:100%;` : "max-width:100%;";

  if (svg) {
    const svgBase64 = btoa(unescape(encodeURIComponent(svg)));
    const dataUrl = `data:image/svg+xml;base64,${svgBase64}`;
    logseq.provideUI({
      key: `drawio-${safeDiagramId}`,
      slot,
      template: `
        <div class="drawio-preview" data-diagram-id="${diagramIdAttr}" data-block-uuid="${blockUuidAttr}" style="display:inline-block;${widthStyle}overflow:hidden;resize:horizontal;">
          <img src="${dataUrl}" style="width:100%;height:auto;display:block;cursor:pointer;" />
        </div>
      `,
    });
  } else {
    logseq.provideUI({
      key: `drawio-${safeDiagramId}`,
      slot,
      template: `
        <div class="drawio-preview" data-diagram-id="${diagramIdAttr}" data-block-uuid="${blockUuidAttr}" style="cursor:pointer;padding:16px;border:1px dashed var(--ls-border-color, #ddd);border-radius:8px;text-align:center;background:var(--ls-secondary-background-color, #f8f9fa);">
          <div style="font-size:13px;opacity:0.7;">Empty diagram — double-click to edit</div>
        </div>
      `,
    });
  }
}

// ─────────────────────────────────────────────────────────────
// Setup & Main
// ─────────────────────────────────────────────────────────────
function setup() {
  // Slash command
  logseq.Editor.registerSlashCommand("Draw.io", async () => {
    const block = await logseq.Editor.getCurrentBlock();
    if (!block) return;

    const diagramId = normalizeDiagramId(block.uuid);
    if (!diagramId) return;
    await drawioSave(diagramId, DRAWIO_EMPTY_XML);

    await logseq.Editor.updateBlock(
      block.uuid,
      `{{renderer ${DRAWIO_RENDERER_KEY}, ${diagramId}}}`
    );
    log("created diagram", diagramId);
  });

  // Renderer
  logseq.App.onMacroRendererSlotted(({ slot, payload }) => {
    const [type, rawDiagramId, widthStr] = payload.arguments;
    if (type !== DRAWIO_RENDERER_KEY) return;
    const diagramId = normalizeDiagramId(rawDiagramId);
    if (!diagramId) return;

    const width = parsePreviewWidth(widthStr);
    void renderDrawioPreview(slot, diagramId, payload.uuid, width);
  });

  // Double-click to edit
  const topDoc = top?.document;
  if (topDoc) {
    topDoc.addEventListener("dblclick", (e) => {
      const preview = (e.target as HTMLElement).closest(".drawio-preview") as HTMLElement;
      if (!preview) return;
      const diagramId = normalizeDiagramId(preview.dataset.diagramId);
      if (!diagramId) return;

      const slotEl = preview.closest("[id^='logseq-']") as HTMLElement;
      if (!slotEl) return;

      const blockUuid = normalizeBlockUuid(preview.dataset.blockUuid);
      openDrawioEditor(slotEl.id, diagramId, blockUuid || undefined);
    });

    // Save width after CSS resize
    let activeResizePreview: { element: HTMLElement; startWidth: number } | null = null;

    topDoc.addEventListener("mousedown", (e) => {
      const preview = (e.target as HTMLElement).closest(".drawio-preview") as HTMLElement | null;
      if (!preview) return;
      activeResizePreview = { element: preview, startWidth: Math.round(preview.offsetWidth) };
    });

    topDoc.addEventListener("mouseup", () => {
      const preview = activeResizePreview?.element;
      const startWidth = activeResizePreview?.startWidth;
      activeResizePreview = null;
      if (!preview || !preview.isConnected) return;

      const newWidth = Math.min(Math.round(preview.offsetWidth), MAX_PREVIEW_WIDTH);
      if (!startWidth || newWidth === startWidth) return;

      const blockUuid = normalizeBlockUuid(preview.dataset.blockUuid);
      if (!blockUuid) return;
      logseq.Editor.getBlock(blockUuid).then(block => {
        if (!block) return;
        const text = block.title || block.content || "";
        const updated = text.replace(
          /(\{\{renderer\s+:drawio,\s*[^,}]+)(?:,\s*\d+)?(\s*\}\})/,
          `$1, ${newWidth}$2`
        );
        if (updated !== text) {
          logseq.Editor.updateBlock(blockUuid, updated);
        }
      });
    });
  }

  // Styles
  logseq.provideStyle(`
    .drawio-preview:hover {
      outline: 2px solid #228be6;
      outline-offset: -2px;
      border-radius: 4px;
    }
  `);

  log("setup complete");
}

async function main() {
  setup();
}

logseq.ready(main).catch(console.error);
