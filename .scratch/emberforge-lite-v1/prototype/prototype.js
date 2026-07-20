/* ============================================================================
   EmberForge Lite — DM View prototype interactions.
   THROWAWAY. No persistence, no server, no real scene data. Just enough
   clickable behaviour to demonstrate the look-and-feel and tool flow.
   ============================================================================ */
(function () {
  "use strict";

  const $  = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];

  const inspector = $("#inspector");
  const tbTool    = $("#tbTool");
  const tbHint    = $("#tbHint");
  const brush     = $("#brushPreview");
  const frame     = $("#sceneFrame");

  // Per-tool contextual toolbar copy + inspector title.
  const TOOLS = {
    camera:  { name: "Camera",  hint: "Drag to pan · handles to zoom · locked to 16 : 9" },
    fog:     { name: "Fog brush", hint: "Paint to reveal · hold Alt to hide · [ ] resize" },
    measure: { name: "Measure",  hint: "Drag from origin · sized in feet via the grid" },
    ping:    { name: "Ping",     hint: "Click the map to drop a ping (always shared)" },
    overlay: { name: "Overlays", hint: "Toggle visibility · reorder in the inspector" },
    grid:    { name: "Grid & scale", hint: "Square or hex · sets the measurement scale" },
  };

  let active = "camera";

  function selectTool(tool) {
    active = tool;
    $$(".tool").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.tool === tool)));
    inspector.dataset.tool = tool;
    tbTool.textContent = TOOLS[tool].name;
    tbHint.textContent = TOOLS[tool].hint;
    brush.hidden = tool !== "fog";
    frame.style.cursor = tool === "ping" ? "crosshair" : tool === "fog" ? "none" : "default";
  }

  $$(".tool").forEach(b => b.addEventListener("click", () => selectTool(b.dataset.tool)));

  // Keyboard shortcuts (V/F/M/P/O/G) — a real tool convention.
  const KEYS = { v: "camera", f: "fog", m: "measure", p: "ping", o: "overlay", g: "grid" };
  addEventListener("keydown", e => {
    if (e.target.matches("input, select, textarea")) return;
    const t = KEYS[e.key.toLowerCase()];
    if (t) selectTool(t);
  });

  // Fog brush preview follows the cursor while the fog tool is active.
  let brushSize = 90;
  frame.addEventListener("pointermove", e => {
    if (active !== "fog") return;
    const r = frame.getBoundingClientRect();
    const px = brushSize / 1600 * r.width; // scene px -> screen px
    brush.style.width = brush.style.height = px + "px";
    brush.style.left = (e.clientX - r.left) + "px";
    brush.style.top  = (e.clientY - r.top) + "px";
  });

  // Live cursor coordinates in Scene Space.
  const stCoords = $("#stCoords");
  frame.addEventListener("pointermove", e => {
    const r = frame.getBoundingClientRect();
    const x = Math.round((e.clientX - r.left) / r.width * 1600);
    const y = Math.round((e.clientY - r.top) / r.height * 1000);
    stCoords.textContent = `x ${x} · y ${y}`;
  });

  // Ping on click when the ping tool is active.
  frame.addEventListener("click", e => {
    if (active !== "ping") return;
    dropPing(e.clientX, e.clientY);
  });

  function dropPing(clientX, clientY) {
    const r = frame.getBoundingClientRect();
    const ping = document.createElement("div");
    ping.className = "ping";
    ping.style.left = (clientX - r.left) + "px";
    ping.style.top  = (clientY - r.top) + "px";
    ping.innerHTML = "<i></i><i></i>";
    frame.appendChild(ping);
    setTimeout(() => ping.remove(), 2200); // auto-expire, like the real ping
  }

  // ---- Public handlers referenced from inline markup ----
  const EF = {
    pick(btn) {
      [...btn.parentElement.children].forEach(b => b.setAttribute("aria-pressed", "false"));
      btn.setAttribute("aria-pressed", "true");
    },
    shape(btn) {
      $$(".shape").forEach(b => b.setAttribute("aria-pressed", "false"));
      btn.setAttribute("aria-pressed", "true");
    },
    brush(v) { brushSize = +v; $("#brushRead").textContent = v + " px"; },
    camZoom(v) {
      $("#camZoom").textContent = v + "%";
      $("#stZoom").textContent = "Camera " + v + "%";
      // scale the camera frame a touch so the control feels wired
      const cam = $("#camera");
      const w = Math.max(30, Math.min(80, 90 - (v - 60) * 0.18));
      cam.style.width = w + "%";
      cam.style.height = (w * 0.9) + "%"; // keep ~16:9 within the 16:10 scene
    },
    overlay(on) { $("#overlayLayer").style.display = on ? "" : "none"; },
    grid(btn, kind) {
      EF.pick(btn);
      renderGrid(kind, +($("#cellSize")?.value || 80));
    },
    cell(v) { renderGrid(currentGrid, +v); },
    demoPing() {
      const r = frame.getBoundingClientRect();
      dropPing(r.left + r.width * 0.5, r.top + r.height * 0.52);
    },
  };
  window.EF = EF;

  // ---- Grid rendering (square <-> hex) ----
  let currentGrid = "square";
  function renderGrid(kind, cell) {
    currentGrid = kind;
    cell = cell || 80;
    const svg = $("#gridLayer");
    const stroke = 'oklch(0.85 0.03 60)';
    if (kind === "square") {
      svg.innerHTML =
        `<defs><pattern id="sq" width="${cell}" height="${cell}" patternUnits="userSpaceOnUse">` +
        `<path d="M${cell} 0H0V${cell}" fill="none" stroke="${stroke}" stroke-opacity="0.18" stroke-width="1"/>` +
        `</pattern></defs><rect width="1600" height="1000" fill="url(#sq)"/>`;
    } else {
      // pointy-top hex tiling
      const w = cell, h = cell * 1.1547, q = h * 0.25;
      const hex = `M${w/2} 0 L${w} ${q} L${w} ${q*3} L${w/2} ${h} L0 ${q*3} L0 ${q} Z`;
      svg.innerHTML =
        `<defs><pattern id="hx" width="${w}" height="${q*3}" patternUnits="userSpaceOnUse" patternTransform="translate(0 0)">` +
        `<path d="${hex}" fill="none" stroke="${stroke}" stroke-opacity="0.2" stroke-width="1"/>` +
        `<path d="${hex}" transform="translate(${w/2} ${q*1.5})" fill="none" stroke="${stroke}" stroke-opacity="0.2" stroke-width="1"/>` +
        `</pattern></defs><rect width="1600" height="1000" fill="url(#hx)"/>`;
    }
  }

  // Position the shared-cone feet label over its tip on load & resize.
  function placeConeLabel() {
    const r = frame.getBoundingClientRect();
    const host = frame.parentElement.getBoundingClientRect();
    const label = $("#coneLabel");
    // cone tip is roughly scene (470, 510)
    label.style.left = (r.left - host.left + 470 / 1600 * r.width + 10) + "px";
    label.style.top  = (r.top - host.top + 510 / 1000 * r.height - 10) + "px";
  }
  addEventListener("resize", placeConeLabel);
  placeConeLabel();
  selectTool("camera");
})();
