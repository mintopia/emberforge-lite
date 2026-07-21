// DM View controller. The library is a pure function of server state: every
// action sends a message and the resulting broadcast re-renders the panel, so
// the client never keeps its own copy of the truth (ADR-0002). Only view-local
// concerns (which campaigns are collapsed) live here.

import { connectSync } from './sync.js';
import { panCamera, resizeCamera, defaultCamera, maxCameraWidth } from './camera.js';
import { normalizeGrid, gridPath, feetToPixels, UNITS } from './grid.js';
import { moveOverlay, scaleOverlay, normalizeOverlay } from './overlays.js';
import { sceneStampToMask, stampFog, DEFAULT_HARDNESS } from './fog.js';
import { loadFogMask, drawFogMask, fogMaskToPngBlob, FOG_DM_STYLE } from './fog-canvas.js';
import {
  normalizeMeasurement,
  measurementFeet,
  measurementSvg,
  measurementPixels,
  measurementRegion,
} from './measure.js';
import { normalizePing, pingSvg, PING_TTL_MS, PING_RING_FEET, DEFAULT_PING_COLOR } from './ping.js';

const libraryEl = document.getElementById('library');
const stageEl = document.getElementById('stage');
const toolbarEl = document.getElementById('toolbar');
const inspectorEl = document.getElementById('inspector');
const presentStatusEl = document.getElementById('present-status');
const statusEl = document.getElementById('status');
const statusTextEl = document.getElementById('status-text');
const connBanner = document.getElementById('conn-banner');
const confirmModal = document.getElementById('confirm-modal');
const promptModal = document.getElementById('prompt-modal');

let state = { campaigns: [], presentedSceneId: null, rev: 0 };
const collapsed = new Set(); // campaign ids the DM has folded shut (view-only)

// The Scene the DM is looking at / editing in the DM View. This is deliberately
// separate from state.presentedSceneId (what's On Air): switching Scenes in the
// library only opens one for editing — a distinct "Put on air" presents it.
let editingSceneId = null;

// The DM's local pan/zoom of the stage — a pure view transform on the map, wholly
// independent of the Camera (which frames the Viewer). Reset on Scene change.
const view = { zoom: 1, panX: 0, panY: 0 };
const ZOOM_MIN = 0.2;
const ZOOM_MAX = 8;
let spaceDown = false; // Space held → left-drag pans the stage (also middle-drag)
let panDrag = null; // in-flight stage pan gesture, or null when idle

// Locks (the Camera frame and individual Overlays the DM has pinned so they can't
// be dragged or resized) are Scene state now — persisted on the server, so they
// survive reloads and hold across every DM window. Read them off the edited Scene.
function cameraLockedNow() {
  return editingScene()?.scene.cameraLocked === true;
}
function overlayLocked(id) {
  const scene = editingScene()?.scene;
  const ov = (scene?.overlays ?? []).find((o) => o.id === id);
  return ov ? normalizeOverlay(ov).locked : false;
}

let libraryCollapsed = false; // the Campaign/Scene rail folded away for more stage
let camDrag = null; // in-flight Camera pan/resize gesture, or null when idle
let gridSliding = false; // a Grid range is mid-drag; hold off rebuilding the panel
// The active toolbar tool — it drives both how a pointer acts on the map and which
// inspector panels show. 'config' is a settings mode (no canvas gesture) that gates
// the scene-settings panels (Background, Grid, Camera); 'select' manipulates the
// Camera/Overlays; the rest are the Fog / Measure / Ping map gestures. Opening a
// Scene lands on Select (see openForEditing).
let activeTool = 'select';
let selectedOverlayId = null; // the overlay being placed on the stage, or null
let selectedMeasureId = null; // the Measurement picked with the Select tool, or null
let ovDrag = null; // in-flight Overlay move/scale gesture, or null when idle
let measureMove = null; // in-flight Measurement move (Select tool), or null when idle
// Measurements are ephemeral (never persisted, never in server state): the DM's
// working list for the presented Scene, cleared when the presented Scene changes.
// `measureTool` is the view-local choice — shape, and DM-only vs shared — the next
// drawn Measurement takes. Shared ones broadcast to the Viewer; DM-only never do.
const measureTool = { shape: 'ruler', shared: false };
let measurements = []; // { id, shape, origin, end, shared } for measureSceneId
let measureSceneId = null; // the Scene the current measurements belong to
let measureDrag = null; // in-flight draw gesture, or null when idle
// Pings are ephemeral too (never persisted, never in server state), but unlike
// Measurements they're fire-and-forget: the DM drops one, it rings for a couple of
// seconds on both screens (always shared), then it auto-expires. `pings` holds the
// live ones for the presented Scene; `pingTimers` holds each one's expiry timeout.
let pings = []; // { id, at, radius, color } currently ringing on pingSceneId
let pingSceneId = null; // the Scene the current pings belong to
const pingTimers = new Map(); // ping id → expiry timeout, so we can clear on scene change
// The view-local Ping tool settings the next dropped Ping takes: ring radius (feet,
// read through the Grid scale) and colour. Sends nothing until a Ping is dropped.
const pingTool = { radius: PING_RING_FEET, color: DEFAULT_PING_COLOR };
// A fixed row of good default ring colours. The DM's own saved colours live in
// server state (state.customColors) and persist across reloads; `activeCustom` is
// the index of the saved colour currently open for editing, or null.
const PALETTE = ['#48c4f2', '#ff5b5b', '#ffb020', '#43d17a', '#b072ff', '#ff74bd', '#ffffff', '#93a1b5'];
let activeCustom = null;
// The Fog brush and the DM's live copy of the presented Scene's mask. The mask is
// the DM's working truth while editing this Scene; it loads from the saved PNG on
// scene switch and is repainted in place as the DM paints (see the fog section).
const fogBrush = { mode: 'reveal', size: 90, hardness: DEFAULT_HARDNESS }; // size in Scene px radius
let dmFog = { sceneId: null, mask: null }; // the loaded mask for the presented Scene
let fogDrag = null; // in-flight brush stroke, or null when idle
// Per-stroke undo history for the Fog mask: a snapshot of the mask taken just
// before each stroke, so Ctrl-Z can walk a mis-drag back. Cleared on scene
// change; capped so a long prep session can't grow it without bound.
let fogUndo = []; // [{ sceneId, data: Uint8Array }] newest last
const FOG_UNDO_MAX = 40;

const sync = connectSync({
  onState(next) {
    state = next;
    render();
  },
  onStatus(link) {
    statusEl.dataset.status = link;
    statusTextEl.textContent =
      link === 'connected' ? 'Connected' : link === 'disconnected' ? 'Reconnecting…' : 'Connecting…';
    // Surface a real drop as a banner (not just a quietly-changed chip); hide it
    // once we're back. 'connecting' leaves it as-is so it persists across the
    // reconnect loop rather than flickering.
    if (link === 'connected') connBanner.hidden = true;
    else if (link === 'disconnected') connBanner.hidden = false;
  },
  onMessage(msg) {
    if (msg.type === 'fog/stroke') onRelayedFogStroke(msg);
  },
});

// A themed confirm dialog: resolves true if the DM confirms, false on Cancel or
// Esc. Replaces the OS confirm(), which dropped a light system dialog into the
// dark room. The native <dialog> handles the focus trap and Esc for us.
function confirmDialog({ title, body = '', confirmLabel = 'Delete' }) {
  return new Promise((resolve) => {
    confirmModal.querySelector('#confirm-title').textContent = title;
    const bodyEl = confirmModal.querySelector('#confirm-body');
    bodyEl.textContent = body;
    bodyEl.hidden = !body;
    confirmModal.querySelector('#confirm-ok').textContent = confirmLabel;
    confirmModal.returnValue = 'cancel';
    confirmModal.addEventListener(
      'close',
      () => resolve(confirmModal.returnValue === 'confirm'),
      { once: true },
    );
    confirmModal.showModal();
  });
}

// A themed text-entry dialog: resolves to the trimmed string on confirm, or null on
// Cancel/Esc/empty. Replaces the OS prompt() (naming Scenes and Campaigns) with an
// in-theme modal. The native <dialog> gives the focus trap and Esc; Enter submits
// via the form's default button (OK is first in the DOM — see index.html).
function promptDialog({ title, label = '', value = '', placeholder = '', confirmLabel = 'Save' }) {
  return new Promise((resolve) => {
    promptModal.querySelector('#prompt-title').textContent = title;
    const labelEl = promptModal.querySelector('#prompt-label');
    labelEl.textContent = label;
    labelEl.hidden = !label;
    const input = promptModal.querySelector('#prompt-input');
    input.value = value;
    input.placeholder = placeholder;
    promptModal.querySelector('#prompt-ok').textContent = confirmLabel;
    promptModal.returnValue = 'cancel';
    promptModal.addEventListener(
      'close',
      () => resolve(promptModal.returnValue === 'confirm' ? input.value.trim() || null : null),
      { once: true },
    );
    promptModal.showModal();
    input.focus();
    input.select();
  });
}

// --- helpers ---------------------------------------------------------------

function esc(text) {
  return String(text).replace(
    /[&<>"']/g,
    (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch],
  );
}

function findScene(sceneId) {
  for (const c of state.campaigns) {
    const scene = c.scenes.find((s) => s.id === sceneId);
    if (scene) return { scene, campaign: c };
  }
  return null;
}

// The Scene the DM View is currently showing (edit target), or null. Everything on
// the stage and in the inspector works against this — only "Put on air" touches
// what players see.
function editingScene() {
  return editingSceneId ? findScene(editingSceneId) : null;
}

// Keep editingSceneId pointing at a Scene that still exists. On first load, or when
// the edited Scene is deleted, fall back to the Presented Scene, else the first
// Scene in the library. A change of target resets the pan/zoom to a fresh fit.
function reconcileEditing() {
  if (editingSceneId && findScene(editingSceneId)) return;
  const fallback =
    (state.presentedSceneId && findScene(state.presentedSceneId) && state.presentedSceneId) ||
    state.campaigns.find((c) => c.scenes.length)?.scenes[0]?.id ||
    null;
  editingSceneId = fallback;
  resetView();
}

// Open a Scene for editing in the DM View (view-local; sends nothing). Presenting
// it is a separate, explicit action.
function openForEditing(sceneId) {
  if (editingSceneId === sceneId) return;
  editingSceneId = sceneId;
  selectedOverlayId = null;
  activeTool = 'select'; // opening a Scene lands on the neutral Select tool
  resetView();
  render();
}

// The server serves each Scene's images from its own folder; the client only
// composes the URL from ids it already holds (it never touches disk).
function bgUrl(campaignId, sceneId, file) {
  return `/assets/${campaignId}/${sceneId}/${encodeURIComponent(file)}`;
}

// Camera zoom as a percentage: 100% is the widest 16:9 the Scene allows (fully
// zoomed out), higher is tighter. A DM-facing readout, not used for any math.
function zoomPct(cam, scene) {
  return Math.round((maxCameraWidth(scene.w, scene.h) / cam.w) * 100);
}

// Where a rect sits over the Scene, as CSS percentages of Scene Space — the one
// place that maps { x, y, w, h } to on-screen position, shared by the initial
// render and the in-place update during a drag so the two can never drift. Used
// for the Camera frame and every Overlay alike.
function rectPercents(rect, scene) {
  return {
    left: `${(rect.x / scene.w) * 100}%`,
    top: `${(rect.y / scene.h) * 100}%`,
    width: `${(rect.w / scene.w) * 100}%`,
    height: `${(rect.h / scene.h) * 100}%`,
  };
}
const cameraRectPercents = rectPercents;

// The Camera frame overlaid on the Scene: a draggable 16:9 rectangle placed as a
// percentage of Scene Space, with resize handles at its corners and side edges
// (the DESIGN.md camera idiom). Its body pans; its handles zoom.
function cameraFrame(cam, scene) {
  const p = cameraRectPercents(cam, scene);
  const style = `left:${p.left};top:${p.top};width:${p.width};height:${p.height}`;
  // A locked Camera can't be dragged or resized: drop the handles and flag it so
  // the pointerdown handler bows out (view-local lock, ticket criterion 6). The
  // frame is also inert outside the Select tool — it stays visible for framing but
  // ignores the pointer, so fog/measure/ping gestures reach the map beneath it.
  const locked = cameraLockedNow();
  const inert = activeTool !== 'select';
  const handles =
    locked || inert
      ? ''
      : ['nw', 'ne', 'sw', 'se', 'e', 'w']
          .map((h) => `<span class="handle ${h}" data-handle="${h}"></span>`)
          .join('');
  return `
    <div class="camera${locked ? ' is-locked' : ''}${inert ? ' is-inert' : ''}" data-camera style="${style}">
      <span class="cam-label">${locked ? '<span class="cam-lock" aria-hidden="true">🔒</span> ' : ''}Camera · <span class="mono" data-zoom>${zoomPct(cam, scene)}%</span></span>
      ${handles}
    </div>`;
}

// --- rendering -------------------------------------------------------------

function render() {
  reconcileEditing();
  syncMeasureScene();
  syncPingScene();
  renderPresentStatus();
  renderToolbar();
  renderStage();
  renderInspector();
  renderLibrary();
  renderStatusbar();
}

// Measurements belong to the Scene on air and are cleared when it changes (spec,
// story 44). When the presented Scene switches, drop the working list; if any
// were shared, tell the Viewer to drop them too so re-presenting the old Scene
// never brings its stale Measurements back.
function syncMeasureScene() {
  if (editingSceneId === measureSceneId) return;
  if (measureSceneId && measurements.some((m) => m.shared)) {
    sync.send({ type: 'measure/set', id: measureSceneId, measurements: [] });
  }
  measurements = [];
  measureSceneId = editingSceneId;
}

// Pings belong to the Scene they were dropped on. When the presented Scene
// switches, drop any that are still ringing and cancel their expiry timers — a
// Ping points at a spot on the old map, so it's meaningless once that map is off
// air. The Viewer clears its own on the same state change (like Measurements), and
// there's no shared "set" to retract: a Ping is fire-and-forget.
function syncPingScene() {
  if (editingSceneId === pingSceneId) return;
  for (const t of pingTimers.values()) clearTimeout(t);
  pingTimers.clear();
  pings = [];
  pingSceneId = editingSceneId;
}

// The Grid drawn over the whole Scene as one SVG layer whose viewBox is Scene
// Space, so it lines up with the background at any display size and sits under
// the Camera frame. When the Grid is hidden from the Viewer it still shows here
// (spec, story 23) but reads as DM-only via a muted style.
function gridLayer(grid, scene) {
  const g = normalizeGrid(grid);
  return `
    <svg class="grid-layer" viewBox="0 0 ${scene.w} ${scene.h}" preserveAspectRatio="none"
         aria-hidden="true"${g.showOnViewer ? '' : ' data-dm-only'}>
      <path class="grid-lines" d="${gridPath(g, scene.w, scene.h)}" vector-effect="non-scaling-stroke"
            style="--grid-color:${g.color};--grid-line-width:${g.lineWidth};--grid-opacity:${g.opacity}" />
    </svg>`;
}

// The Measurements drawn over the whole Scene as one SVG layer whose viewBox is
// Scene Space, so each shape lines up with the map at any display size. It sits
// above the Fog and below the Camera frame (DESIGN layer order: ephemeral over
// fog), and renders whenever there are Measurements or the Measure tool is open
// (so an in-progress draw has a layer to paint into). DM-only ones glow ember,
// shared ones azure — the same markup the Viewer renders for the shared set.
function measureLayer(scene) {
  if (measurements.length === 0 && !isMeasureTool()) return '';
  return `
    <svg class="measure-layer" data-measure-layer viewBox="0 0 ${scene.w} ${scene.h}"
         preserveAspectRatio="none" aria-hidden="true">${measureItemsSvg()}</svg>`;
}

// The committed Measurements plus, mid-draw, the shape being dragged — the layer's
// full contents, rebuilt in place during a gesture and on every render.
function measureItemsSvg() {
  const editing = editingScene();
  const grid = normalizeGrid(editing?.scene.grid);
  const scene = editing?.scene.background;
  // Grid-cell highlights render first so they sit under the outlines.
  const highlights = scene
    ? measurements
        .filter((m) => m.highlight)
        .map((m) => measurementCellsSvg(grid, scene, m))
        .join('')
    : '';
  const items = measurements.map((m) => {
    const svg = measurementSvg(grid, m);
    // Mark the Select-tool pick so CSS can highlight it.
    return m.id === selectedMeasureId ? svg.replace('<g class="measure', '<g class="measure is-selected') : svg;
  });
  if (measureDrag?.preview) items.push(measurementSvg(grid, measureDrag.preview));
  return highlights + items.join('');
}

// --- measurement grid-cell highlighting -------------------------------------

// The Grid cells a Measurement covers, as an SVG fill group. Square grids test exact
// cell/shape overlap; hex grids test each hex's inscribed circle against the shape
// (a close approximation that's cheap and reads right). Bounded by a cell cap so a
// tiny cell under a huge shape can't stall the frame.
const HL_CELL_CAP = 6000;
function measurementCellsSvg(grid, scene, m) {
  const region = measurementRegion(m);
  const cells = grid.type === 'hex' ? hexCellsTouched(grid, scene, region) : squareCellsTouched(grid, scene, region);
  if (!cells.length) return '';
  const cls = m.shared ? 'measure-hl measure-hl--shared' : 'measure-hl';
  return `<g class="${cls}" aria-hidden="true">${cells.join('')}</g>`;
}

function hlRound(x) {
  return Math.round(x * 100) / 100;
}

function squareCellsTouched(g, scene, region) {
  const c = g.cell;
  const [minx, miny, maxx, maxy] = region.bbox;
  const x0 = Math.max(0, minx);
  const y0 = Math.max(0, miny);
  const x1 = Math.min(scene.w, maxx);
  const y1 = Math.min(scene.h, maxy);
  if (x1 < x0 || y1 < y0) return [];
  const i0 = Math.floor((x0 - g.offsetX) / c);
  const i1 = Math.floor((x1 - g.offsetX) / c);
  const j0 = Math.floor((y0 - g.offsetY) / c);
  const j1 = Math.floor((y1 - g.offsetY) / c);
  if ((i1 - i0 + 1) * (j1 - j0 + 1) > HL_CELL_CAP) return [];
  const out = [];
  for (let i = i0; i <= i1; i++) {
    for (let j = j0; j <= j1; j++) {
      const x = g.offsetX + i * c;
      const y = g.offsetY + j * c;
      if (x >= scene.w || y >= scene.h || x + c <= 0 || y + c <= 0) continue;
      if (regionHitsRect(region, x, y, c, c)) {
        out.push(`<rect x="${hlRound(x)}" y="${hlRound(y)}" width="${hlRound(c)}" height="${hlRound(c)}" />`);
      }
    }
  }
  return out;
}

// Hex layout mirrors grid.js's hexPath: `cell` is the flat-to-flat step, the
// inscribed-circle radius is cell/2, and hexes stagger by 1.5·R along one axis.
function hexCellsTouched(g, scene, region) {
  const R = g.cell / Math.sqrt(3);
  const pointy = g.orientation !== 'flat';
  const inradius = g.cell / 2;
  const step = 1.5 * R;
  const corners = [];
  for (let k = 0; k < 6; k++) {
    const deg = 60 * k + (pointy ? -30 : 0);
    const rad = (deg * Math.PI) / 180;
    corners.push([R * Math.cos(rad), R * Math.sin(rad)]);
  }
  const centre = pointy
    ? (i, j) => [g.offsetX + i * g.cell + (j & 1 ? g.cell / 2 : 0), g.offsetY + j * step]
    : (i, j) => [g.offsetX + i * step, g.offsetY + j * g.cell + (i & 1 ? g.cell / 2 : 0)];
  const iStep = pointy ? g.cell : step;
  const jStep = pointy ? step : g.cell;
  const [minx, miny, maxx, maxy] = region.bbox;
  const iMin = Math.floor((minx - R - g.offsetX) / iStep) - 1;
  const iMax = Math.ceil((maxx + R - g.offsetX) / iStep) + 1;
  const jMin = Math.floor((miny - R - g.offsetY) / jStep) - 1;
  const jMax = Math.ceil((maxy + R - g.offsetY) / jStep) + 1;
  if ((iMax - iMin + 1) * (jMax - jMin + 1) > HL_CELL_CAP) return [];
  const out = [];
  for (let j = jMin; j <= jMax; j++) {
    for (let i = iMin; i <= iMax; i++) {
      const [cx, cy] = centre(i, j);
      if (cx < 0 || cx > scene.w || cy < 0 || cy > scene.h) continue;
      if (!regionHitsCircle(region, cx, cy, inradius)) continue;
      const pts = corners.map(([dx, dy]) => `${hlRound(cx + dx)},${hlRound(cy + dy)}`).join(' ');
      out.push(`<polygon points="${pts}" />`);
    }
  }
  return out;
}

// --- geometry predicates (Scene Space) --------------------------------------

function clampTo(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}
function pointInRect(px, py, rx, ry, rw, rh) {
  return px >= rx && px <= rx + rw && py >= ry && py <= ry + rh;
}
function circleRectHit(cx, cy, rad, rx, ry, rw, rh) {
  const nx = clampTo(cx, rx, rx + rw);
  const ny = clampTo(cy, ry, ry + rh);
  return (cx - nx) ** 2 + (cy - ny) ** 2 <= rad * rad;
}
function segCross(ax, ay, bx, by) {
  return ax * by - ay * bx;
}
function segSeg(ax, ay, bx, by, cx, cy, dx, dy) {
  const d1 = segCross(dx - cx, dy - cy, ax - cx, ay - cy);
  const d2 = segCross(dx - cx, dy - cy, bx - cx, by - cy);
  const d3 = segCross(bx - ax, by - ay, cx - ax, cy - ay);
  const d4 = segCross(bx - ax, by - ay, dx - ax, dy - ay);
  return ((d1 > 0) !== (d2 > 0)) && ((d3 > 0) !== (d4 > 0));
}
function segRectHit(ax, ay, bx, by, rx, ry, rw, rh) {
  if (pointInRect(ax, ay, rx, ry, rw, rh) || pointInRect(bx, by, rx, ry, rw, rh)) return true;
  const e = [
    [rx, ry, rx + rw, ry],
    [rx + rw, ry, rx + rw, ry + rh],
    [rx + rw, ry + rh, rx, ry + rh],
    [rx, ry + rh, rx, ry],
  ];
  return e.some(([x1, y1, x2, y2]) => segSeg(ax, ay, bx, by, x1, y1, x2, y2));
}
function triSign(px, py, a, b) {
  return (px - b[0]) * (a[1] - b[1]) - (a[0] - b[0]) * (py - b[1]);
}
function pointInTri(px, py, t) {
  const d1 = triSign(px, py, t[0], t[1]);
  const d2 = triSign(px, py, t[1], t[2]);
  const d3 = triSign(px, py, t[2], t[0]);
  const neg = d1 < 0 || d2 < 0 || d3 < 0;
  const pos = d1 > 0 || d2 > 0 || d3 > 0;
  return !(neg && pos);
}
function triRectHit(t, rx, ry, rw, rh) {
  if (t.some(([x, y]) => pointInRect(x, y, rx, ry, rw, rh))) return true;
  const corners = [[rx, ry], [rx + rw, ry], [rx + rw, ry + rh], [rx, ry + rh]];
  if (corners.some(([x, y]) => pointInTri(x, y, t))) return true;
  const te = [[t[0], t[1]], [t[1], t[2]], [t[2], t[0]]];
  const re = [
    [[rx, ry], [rx + rw, ry]],
    [[rx + rw, ry], [rx + rw, ry + rh]],
    [[rx + rw, ry + rh], [rx, ry + rh]],
    [[rx, ry + rh], [rx, ry]],
  ];
  return te.some(([a, b]) => re.some(([c, d]) => segSeg(a[0], a[1], b[0], b[1], c[0], c[1], d[0], d[1])));
}
function distToSeg(px, py, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const t = len2 ? clampTo(((px - ax) * dx + (py - ay) * dy) / len2, 0, 1) : 0;
  const cx = ax + t * dx;
  const cy = ay + t * dy;
  return Math.hypot(px - cx, py - cy);
}
function regionHitsRect(region, rx, ry, rw, rh) {
  switch (region.kind) {
    case 'circle':
      return circleRectHit(region.cx, region.cy, region.r, rx, ry, rw, rh);
    case 'rect':
      return region.x < rx + rw && region.x + region.w > rx && region.y < ry + rh && region.y + region.h > ry;
    case 'tri':
      return triRectHit(region.pts, rx, ry, rw, rh);
    default:
      return segRectHit(region.ax, region.ay, region.bx, region.by, rx, ry, rw, rh);
  }
}
// Does the shape come within `rad` of (cx, cy)? — the hex inscribed-circle test.
function regionHitsCircle(region, cx, cy, rad) {
  switch (region.kind) {
    case 'circle':
      return Math.hypot(region.cx - cx, region.cy - cy) <= region.r + rad;
    case 'rect':
      return circleRectHit(cx, cy, rad, region.x, region.y, region.w, region.h);
    case 'tri': {
      if (pointInTri(cx, cy, region.pts)) return true;
      const t = region.pts;
      const edges = [[t[0], t[1]], [t[1], t[2]], [t[2], t[0]]];
      return edges.some(([a, b]) => distToSeg(cx, cy, a[0], a[1], b[0], b[1]) <= rad);
    }
    default:
      return distToSeg(cx, cy, region.ax, region.ay, region.bx, region.by) <= rad;
  }
}

// The Pings ringing over the whole Scene as one SVG layer whose viewBox is Scene
// Space, so each ring sits at the map spot it was dropped on. It's the topmost
// ephemeral layer (above Measurements, below the Camera frame — DESIGN layer
// order) and is always present when there's a background, so a drop can append its
// ring in place without a full re-render restarting the others' animations.
function pingLayer(scene) {
  return `
    <svg class="ping-layer" data-ping-layer viewBox="0 0 ${scene.w} ${scene.h}"
         preserveAspectRatio="none" aria-hidden="true">${pingItemsSvg()}</svg>`;
}

function pingItemsSvg() {
  const grid = normalizeGrid(editingScene()?.scene.grid);
  return pings.map((p) => pingSvg(grid, p)).join('');
}

// The Overlay images layered over the background, in z-order (array order). A
// visible overlay always shows; a hidden one shows only while the Overlays tool
// is open (faded, so the DM can still see and place it) and is otherwise absent,
// exactly as the Viewer treats it. Positioned in % of Scene Space like the Camera.
function overlayLayer(scene, campaign) {
  const editing = isPickTool();
  return (scene.overlays ?? [])
    .map((raw) => {
      const o = normalizeOverlay(raw);
      if (!o.visible && !editing) return '';
      const p = rectPercents(o, scene.background);
      const style = `left:${p.left};top:${p.top};width:${p.width};height:${p.height}`;
      return `<img class="stage-overlay${o.visible ? '' : ' is-hidden'}" data-overlay="${o.id}"
                src="${bgUrl(campaign.id, scene.id, o.file)}" style="${style}"
                draggable="false" alt="" aria-hidden="true" />`;
    })
    .join('');
}

// The edit surface for Overlays: a transparent frame over each overlay that the
// DM grabs to move (body) or scale (corner/edge handles), only rendered while the
// Overlays tool is open. The selected overlay shows handles; the rest just show a
// hairline bound. Sits above the Camera frame so overlays stay grabbable in edit
// mode. During play the tool is closed, so nothing here renders and overlays can
// never be dragged or repositioned (ticket criterion 4; placement is edit-time
// only per spec story 13).
function overlayEditLayer(scene) {
  const handleNames = ['nw', 'ne', 'sw', 'se', 'e', 'w', 'n', 's'];
  return (scene.overlays ?? [])
    .map((raw) => {
      const o = normalizeOverlay(raw);
      const locked = o.locked;
      const selected = o.id === selectedOverlayId && !locked;
      const p = rectPercents(o, scene.background);
      const style = `left:${p.left};top:${p.top};width:${p.width};height:${p.height}`;
      // A locked Overlay shows no handles and its frame ignores drags (guarded in
      // the pointerdown handler) — pinned in place (ticket criterion 6).
      const handles = selected
        ? handleNames.map((h) => `<span class="handle ${h}" data-handle="${h}"></span>`).join('')
        : '';
      return `<div class="overlay-frame${selected ? ' is-selected' : ''}${o.visible ? '' : ' is-hidden'}${locked ? ' is-locked' : ''}"
                data-overlay="${o.id}" style="${style}">${handles}</div>`;
    })
    .join('');
}

function renderPresentStatus() {
  const presented = state.presentedSceneId && findScene(state.presentedSceneId);
  presentStatusEl.innerHTML = presented
    ? `<span class="chip chip--live"><span class="dot dot--pulse"></span> Viewer live</span>
       <span class="muted">Presenting</span> <span class="present-name">${esc(presented.scene.name)}</span>`
    : `<span class="muted">Nothing presented</span>`;
}

function renderStage() {
  // While the DM is dragging the Camera or an Overlay, or painting Fog, the
  // element under the pointer must not be torn down and rebuilt by the echoes of
  // our own live messages — we update it in place instead (see the interaction
  // sections below).
  if (camDrag || ovDrag || fogDrag || measureDrag || measureMove || panDrag) return;

  const editing = editingScene();
  if (!editing) {
    stageEl.innerHTML = `
      <div class="stage-card stage-card--empty">
        <h1 class="stage-title">No Scene selected</h1>
        <p class="hint">Create a Campaign and a Scene in the library, then pick one
          to edit it. When it's ready, put it on air to send it to the Viewer.</p>
      </div>`;
    return;
  }

  const { scene, campaign } = editing;
  if (scene.background) {
    // The whole Scene shows on the DM View at the Scene's own aspect; over it the
    // DM frames a 16:9 Camera rectangle — drag its body to pan, its handles to
    // zoom. The frame is positioned as a percentage of Scene Space so it tracks
    // the map at any display size (spec, stories 24-27). Drop a new image (or use
    // Replace, in the inspector) to swap the background.
    const { file, w, h } = scene.background;
    const cam = scene.camera ?? defaultCamera(scene.background);
    const editingOverlays = isPickTool();
    const paintingFog = isFogTool();
    const drawingMeasure = isMeasureTool();
    const dropping = activeTool === 'ping';
    // Fog is a persistent layer above the grid and below the Camera frame (DESIGN
    // layer order); it renders in every tool. Only the Fog tool paints it, and then
    // the Camera frame steps aside so the whole map is a paintable surface. The Fog
    // brush cursor ring tracks the pointer over the map (ticket criterion 7).
    const fogCanvas = scene.fog ? '<canvas class="fog-layer" data-fog aria-hidden="true"></canvas>' : '';
    stageEl.innerHTML = `
      <div class="stage-scene">
        <div class="scene-canvas${editingOverlays ? ' is-overlay-edit' : ''}${activeTool === 'select' ? ' is-select' : ''}${paintingFog ? ' is-fog-edit' : ''}${drawingMeasure ? ' is-measure-edit' : ''}${dropping ? ' is-ping-edit' : ''}" data-canvas style="aspect-ratio:${w} / ${h}">
          <img class="stage-bg" src="${bgUrl(campaign.id, scene.id, file)}" alt="Background for ${esc(scene.name)}" draggable="false" />
          ${overlayLayer(scene, campaign)}
          ${gridLayer(scene.grid, scene.background)}
          ${fogCanvas}
          ${measureLayer(scene.background)}
          ${pingLayer(scene.background)}
          ${cameraFrame(cam, scene.background)}
          ${editingOverlays ? overlayEditLayer(scene) : ''}
        </div>
      </div>`;
    applyView();
    if (scene.fog) ensureDmFog(scene, campaign);
  } else {
    // No background yet: the stage is the drop target for adding one.
    stageEl.innerHTML = `
      <div class="stage-drop" data-action="pick-bg" role="button" tabindex="0">
        <h1 class="stage-title">Add a background</h1>
        <p class="hint">Drag an image here, or click to choose a file. Its pixel
          size sets this Scene's Scene Space.</p>
      </div>`;
  }
}

function renderLibrary() {
  if (state.campaigns.length === 0) {
    libraryEl.innerHTML = `<p class="empty">No campaigns yet. Use <b>+</b> above to create one.</p>`;
    return;
  }

  libraryEl.innerHTML = state.campaigns.map(renderCampaign).join('');
  wireDragAndDrop();
}

function renderCampaign(campaign) {
  const open = collapsed.has(campaign.id) ? '' : ' open';
  const scenes = campaign.scenes.map((s) => renderScene(s, campaign)).join('');
  return `
    <details class="campaign"${open} draggable="true" data-campaign="${campaign.id}">
      <summary>
        <span class="caret">▸</span>
        <span class="campaign-name">${esc(campaign.name)}</span>
        <span class="count">${campaign.scenes.length}</span>
        <span class="row-actions">
          <button class="btn btn--ghost btn--icon" data-action="campaign-rename" data-id="${campaign.id}" title="Rename campaign" aria-label="Rename campaign">${ICON_EDIT}</button>
          <button class="btn btn--ghost btn--icon" data-action="campaign-delete" data-id="${campaign.id}" title="Delete campaign" aria-label="Delete campaign">${ICON_TRASH}</button>
        </span>
      </summary>
      <div class="scene-list" data-campaign="${campaign.id}" role="listbox" aria-label="Scenes in ${esc(campaign.name)}">
        ${scenes || '<p class="empty empty--scenes">No scenes yet.</p>'}
        <button class="new-scene" data-action="new-scene" data-campaign="${campaign.id}">+ New scene</button>
      </div>
    </details>`;
}

function renderScene(scene, campaign) {
  const presented = scene.id === state.presentedSceneId;
  const editing = scene.id === editingSceneId; // the row open on the stage right now
  // The thumbnail previews the Scene's background once it has one.
  const thumbStyle = scene.background
    ? ` style="background-image:url('${bgUrl(campaign.id, scene.id, scene.background.file)}')"`
    : '';
  // Clicking the row opens the Scene for editing (view-local); its actions (rename,
  // duplicate, delete, put-on-air) live in the inspector Scene header now, so the row
  // itself is just the selection target plus an On-air indicator. aria-selected
  // tracks the edit selection.
  return `
    <div class="scene${editing ? ' is-editing' : ''}${presented ? ' is-presented' : ''}" role="option" aria-selected="${editing}"
         draggable="true" data-id="${scene.id}" data-action="edit" tabindex="0">
      <span class="grip" aria-hidden="true">⠿</span>
      <span class="thumb"${thumbStyle}></span>
      <span class="meta"><span class="t">${esc(scene.name)}</span></span>
      ${presented ? '<span class="chip chip--presented">On air</span>' : ''}
    </div>`;
}

// --- grid inspector ---------------------------------------------------------

// The inspector is gated by the active tool — a single context-sensitive panel, no
// accordion. Config is the one multi-panel mode: it's tabbed (Scene / Grid). Every
// other tool shows just its own controls (or, for Select, whatever's picked).
function renderInspector() {
  if (gridSliding) return;
  inspectorEl.dataset.tool = activeTool;
  const editing = editingScene();
  const html = editing ? inspectorBody(editing.scene, editing.campaign) : '';
  // An empty panel (e.g. the Select tool with nothing to configure) collapses the
  // inspector rail so the stage takes the space; it reappears the moment a tool
  // has something to show.
  const empty = !html;
  document.querySelector('.workspace-body')?.classList.toggle('no-inspector', empty);
  inspectorEl.hidden = empty;
  inspectorEl.innerHTML = empty ? '' : html;
}

// The inspector's contents for the active tool — an empty string means "no panel"
// (the rail collapses). Config is always populated; Select shows nothing (it's the
// Camera tool, configured on the map, not here).
function inspectorBody(scene, campaign) {
  if (activeTool === 'config') {
    const tab = configTab === 'grid' ? gridBody(normalizeGrid(scene.grid), scene) : sceneTabBody(scene, campaign);
    return sceneIdentity(scene) + configTabs() + tab;
  }
  if (activeTool === 'overlays') return overlaysBody(scene, campaign);
  if (isFogTool()) return fogBody(scene);
  if (isMeasureTool()) return measureBody(scene);
  if (activeTool === 'ping') return pingBody(scene);
  if (activeTool === 'select') {
    // Select shows a panel only for what's picked on the map; nothing picked → the
    // rail collapses.
    if ((scene.overlays ?? []).some((o) => o.id === selectedOverlayId)) {
      return overlaySelectionBody(scene, campaign);
    }
    if (measurements.some((m) => m.id === selectedMeasureId)) return measureSelectionBody(scene);
    return '';
  }
  return '';
}

// The Select-tool panel for a picked Overlay: the same row controls as the Overlays
// list (visibility, lock, z-order, delete), reusing the existing delegated handlers.
function overlaySelectionBody(scene, campaign) {
  const overlays = (scene.overlays ?? []).map(normalizeOverlay);
  const i = overlays.findIndex((o) => o.id === selectedOverlayId);
  if (i < 0) return '';
  return `
    <div class="inspector-body">
      <p class="insp-sub">Drag the frame to move it, its handles to scale. Manage every Overlay in the Overlays tool.</p>
      <div class="ov-list">${overlayRow(overlays[i], i, overlays.length, campaign, scene)}</div>
    </div>`;
}

// The Select-tool panel for a picked Measurement: its size, a shared/DM-only toggle
// (this one, not the next draw), and a delete. Measurements are ephemeral, so this
// edits the working list directly.
function measureSelectionBody(scene) {
  const grid = normalizeGrid(scene.grid);
  const m = measurements.find((x) => x.id === selectedMeasureId);
  if (!m) return '';
  const feet = Math.round(measurementFeet(grid, m));
  const label = m.shape[0].toUpperCase() + m.shape.slice(1);
  return `
    <div class="inspector-body">
      <p class="insp-sub">Selected <b>${label}</b>. Drag it on the map to move it.</p>
      <div class="field field--row">
        <label class="field-label" for="measure-size">Size</label>
        <div class="field-inline">
          <input class="num" id="measure-size" type="number" min="0" step="1" value="${feet}"
                 data-measure-size="${m.id}" aria-label="Measurement size" />
          <span class="muted">${grid.unit}</span>
        </div>
      </div>
      ${segmented('Visibility', 'shared', m.shared ? 'live' : 'neutral', [['dm', 'DM-only'], ['shared', 'Shared']], m.shared ? 'shared' : 'dm', 'measure-sel')}
      <label class="field field--row switch-field">
        <span class="field-label">Highlight grid <span class="muted">— cells it touches</span></span>
        <span class="switch">
          <input type="checkbox"${m.highlight ? ' checked' : ''} data-measure-highlight="${m.id}" />
          <span class="switch-track"><span class="switch-thumb"></span></span>
        </span>
      </label>
      <button class="btn btn--ghost measure-clear" data-measure-del="${m.id}">Delete measurement</button>
    </div>`;
}

// Resize a Measurement to a target size in the Grid's scale units, keeping its
// origin and direction — the inspector's editable Size does this.
function setMeasurementSize(m, units, grid) {
  const px = feetToPixels(grid, Math.max(0, units));
  const dx = m.end.x - m.origin.x;
  const dy = m.end.y - m.origin.y;
  const len = Math.hypot(dx, dy);
  if (m.shape === 'square') {
    const sx = dx < 0 ? -1 : 1;
    const sy = dy < 0 ? -1 : 1;
    m.end = { x: m.origin.x + sx * px, y: m.origin.y + sy * px };
  } else {
    const ux = len > 1e-6 ? dx / len : 1;
    const uy = len > 1e-6 ? dy / len : 0;
    m.end = { x: m.origin.x + ux * px, y: m.origin.y + uy * px };
  }
}

// Config's two tabs. `configTab` is view-local; the click handler swaps it.
let configTab = 'scene'; // 'scene' | 'grid'
function configTabs() {
  const tab = (id, label) =>
    `<button type="button" role="tab" class="insp-tab${configTab === id ? ' is-on' : ''}"
       data-config-tab="${id}" aria-selected="${configTab === id}">${label}</button>`;
  return `<div class="insp-tabs" role="tablist" aria-label="Scene settings">${tab('scene', 'Scene')}${tab('grid', 'Grid')}</div>`;
}
inspectorEl.addEventListener('click', (e) => {
  const t = e.target.closest('[data-config-tab]');
  if (!t) return;
  if (configTab !== t.dataset.configTab) {
    configTab = t.dataset.configTab;
    renderInspector();
  }
});

// The Config "Scene" tab: the background picker and the Camera lock together.
function sceneTabBody(scene, campaign) {
  const bg = scene.background;
  const thumb = bg
    ? `<span class="scene-head-thumb" style="background-image:url('${bgUrl(campaign.id, scene.id, bg.file)}')"></span>`
    : `<span class="scene-head-thumb is-empty" aria-hidden="true"></span>`;
  return `
    <div class="inspector-body">
      <span class="field-label">Background</span>
      <div class="scene-head-bg">
        ${thumb}
        <button class="btn btn--ghost btn--sm scene-head-bgbtn" data-action="${bg ? 'replace-bg' : 'pick-bg'}">
          ${bg ? 'Replace background' : 'Set background'}
        </button>
      </div>
      ${
        bg
          ? `<div class="bg-rotate" role="group" aria-label="Rotate background">
               <span class="muted">Rotate</span>
               <button class="btn btn--ghost btn--icon" data-action="rotate-bg-ccw" title="Rotate 90° left" aria-label="Rotate background 90° left">⟲</button>
               <button class="btn btn--ghost btn--icon" data-action="rotate-bg-cw" title="Rotate 90° right" aria-label="Rotate background 90° right">⟳</button>
             </div>`
          : ''
      }
      <label class="scene-head-lock">
        <span class="switch">
          <input type="checkbox"${cameraLockedNow() ? ' checked' : ''} data-camera-lock />
          <span class="switch-track"><span class="switch-thumb"></span></span>
        </span>
        <span class="scene-head-lock-label">Lock Camera <span class="muted">— can't be dragged or resized</span></span>
      </label>
      <p class="hint grid-hint">${
        bg
          ? 'Drop an image on the stage to replace the background — its pixel size sets Scene Space. Grab the Camera with the Select tool to frame the Viewer.'
          : 'Drop an image on the stage or use the button; its pixel size sets this Scene’s Space.'
      }</p>
    </div>`;
}

// The pinned Scene identity at the top of the Config inspector: name, Scene-Space
// dimensions, and the rename / duplicate / delete actions (put-on-air lives on the
// toolbar). The Background / Grid settings sit in the tabs below.
function sceneIdentity(scene) {
  const bg = scene.background;
  const dims = bg ? `${bg.w} × ${bg.h} px` : 'No background';
  return `
    <div class="scene-head">
      <div class="scene-head-top">
        <div class="scene-head-id">
          <span class="scene-head-name">${esc(scene.name)}</span>
          <span class="scene-head-dim mono" title="Scene Space">${dims}</span>
        </div>
        <div class="scene-head-actions" role="group" aria-label="Scene actions">
          <button class="btn btn--ghost btn--icon" data-action="scene-rename" data-id="${scene.id}" title="Rename scene" aria-label="Rename scene">${ICON_EDIT}</button>
          <button class="btn btn--ghost btn--icon" data-action="scene-duplicate" data-id="${scene.id}" title="Duplicate scene" aria-label="Duplicate scene">${ICON_COPY}</button>
          <button class="btn btn--ghost btn--icon" data-action="scene-delete" data-id="${scene.id}" title="Delete scene" aria-label="Delete scene">${ICON_TRASH}</button>
        </div>
      </div>
    </div>`;
}

// Scene-settings actions in the Config inspector: rename/duplicate/delete the Scene,
// or open the background picker. Matched by their specific action names (not by
// ancestor) since the background button sits inside a tab body.
inspectorEl.addEventListener('click', async (e) => {
  const actionEl = e.target.closest(
    '[data-action="scene-rename"], [data-action="scene-duplicate"], [data-action="scene-delete"], [data-action="pick-bg"], [data-action="replace-bg"], [data-action="rotate-bg-cw"], [data-action="rotate-bg-ccw"]',
  );
  if (!actionEl) return;
  const { action, id } = actionEl.dataset;
  switch (action) {
    case 'pick-bg':
    case 'replace-bg':
      filePicker.click();
      break;
    case 'rotate-bg-cw':
      rotateBackground(editingSceneId, 'cw');
      break;
    case 'rotate-bg-ccw':
      rotateBackground(editingSceneId, 'ccw');
      break;
    case 'scene-rename': {
      const name = await promptDialog({
        title: 'Rename scene',
        label: 'Scene name',
        value: findScene(id)?.scene.name ?? '',
      });
      if (name) sync.send({ type: 'scene/rename', id, name });
      break;
    }
    case 'scene-duplicate':
      sync.send({ type: 'scene/duplicate', id });
      break;
    case 'scene-delete': {
      const scene = findScene(id)?.scene;
      if (
        scene &&
        (await confirmDialog({
          title: 'Delete scene?',
          body: `“${scene.name}” and its fog will be permanently deleted. This can’t be undone.`,
        }))
      )
        sync.send({ type: 'scene/delete', id });
      break;
    }
  }
});

inspectorEl.addEventListener('change', (e) => {
  const lock = e.target.closest('[data-camera-lock]');
  if (!lock || !editingSceneId) return;
  // Persist the Camera lock; the server's echo repaints the frame with/without
  // handles, like every other Scene edit.
  sync.send({ type: 'scene/set-camera-lock', id: editingSceneId, locked: lock.checked });
});

// The canvas tools, in rail/keyboard order. Each is a way a pointer acts on the
// map, with a mnemonic hotkey and a glyph. `group` clusters related tools (a hair
// of separation in the rail) and lets the gesture handlers ask "is a fog/measure
// tool active?" without listing every id. Switching a tool is view-local — it sends
// nothing. Grid and Overlays are NOT here: they're always-open inspector sections.
// Icon glyphs: an SVG cursor for Select and SVG clouds for the Fog pair (a hollow
// cloud reads as revealing/clearing, a filled cloud as hiding/covering); the rest
// are monochrome unicode. All inherit currentColor, so they tint with the tool
// state like the text glyphs do.
const ICON_GEAR =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>';
const ICON_POINTER =
  '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M4.037 4.688a.495.495 0 0 1 .651-.651l16 6.5a.5.5 0 0 1-.063.947l-6.124 1.58a2 2 0 0 0-1.438 1.435l-1.579 6.126a.5.5 0 0 1-.947.063z"/></svg>';
const ICON_IMAGE =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2" ry="2"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="m21 15-5-5L5 21"/></svg>';
const ICON_CLOUD_OUTLINE =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z"/></svg>';
const ICON_CLOUD_FILLED =
  '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z"/></svg>';
const TOOLS = [
  { id: 'config', label: 'Config', key: 'G', icon: ICON_GEAR, group: 'config' },
  { id: 'select', label: 'Select', key: 'V', icon: ICON_POINTER, group: 'arrange' },
  { id: 'overlays', label: 'Overlays', key: 'L', icon: ICON_IMAGE, group: 'arrange' },
  { id: 'fog-reveal', label: 'Reveal', key: 'R', icon: ICON_CLOUD_OUTLINE, group: 'fog' },
  { id: 'fog-hide', label: 'Hide', key: 'H', icon: ICON_CLOUD_FILLED, group: 'fog' },
  { id: 'ruler', label: 'Ruler', key: 'M', icon: '⟋', group: 'measure' },
  { id: 'cone', label: 'Cone', key: 'C', icon: '◁', group: 'measure' },
  { id: 'circle', label: 'Circle', key: 'O', icon: '◯', group: 'measure' },
  { id: 'square', label: 'Square', key: 'Q', icon: '▢', group: 'measure' },
  { id: 'ping', label: 'Ping', key: 'P', icon: '◎', group: 'ping' },
];

// Scene-action button glyphs (rename / duplicate / delete), as SVGs so they render
// reliably in the app's non-emoji font stack and match the toolbar's icon style.
const ICON_EDIT =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>';
const ICON_COPY =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>';
const ICON_TRASH =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><line x1="10" y1="11" x2="10" y2="17"/><line x1="14" y1="11" x2="14" y2="17"/></svg>';
const TOOL_ORDER = TOOLS.map((t) => t.id);
const TOOL_KEYS = new Map(TOOLS.map((t) => [t.key.toLowerCase(), t.id]));
const toolGroup = (id) => TOOLS.find((t) => t.id === id)?.group;
const isFogTool = () => toolGroup(activeTool) === 'fog';
const isMeasureTool = () => toolGroup(activeTool) === 'measure';
// Both the Overlays tool and the Select tool can pick/move Overlays on the map; the
// Select tool additionally picks Measurements. This gates the shared overlay editing.
const isPickTool = () => activeTool === 'overlays' || activeTool === 'select';

// The tool palette (DESIGN.md §Layout): a WAI-ARIA tablist docked across the top of
// the stage. The active tool carries aria-selected and is the only one in the tab
// order; Arrow/Home/End move between them (see the toolbar keydown handler).
function toolButton(t) {
  return `<button type="button" role="tab" class="tool${activeTool === t.id ? ' is-on' : ''}" data-group="${t.group}"
       data-tool-tab="${t.id}" aria-selected="${activeTool === t.id}" tabindex="${activeTool === t.id ? '0' : '-1'}"
       title="${t.label} (${t.key})" aria-label="${t.label}"><span class="tool-icon" aria-hidden="true">${t.icon}</span></button>`;
}

// The centre tool cluster: every tool except Config (which is pinned to the far
// right of the bar). A hairline separates the groups (select | fog | measure | ping).
function toolbar() {
  const tools = TOOLS.filter((t) => t.id !== 'config');
  const items = tools
    .map((t, i) => {
      const sep = i > 0 && tools[i - 1].group !== t.group ? '<span class="tool-sep" aria-hidden="true"></span>' : '';
      return sep + toolButton(t);
    })
    .join('');
  return `<div class="tool-bar" role="tablist" aria-label="Tools">${items}</div>`;
}

// The On-air state shown at the right of the docked toolbar: a live chip when the
// edited Scene is what players see, or the explicit Put-on-air hand-off otherwise
// (switching Scenes no longer presents them — ticket criterion 1).
// The Go-Live control at the far left of the toolbar. Both states share one fixed
// footprint so the bar doesn't reflow when a Scene goes on air: a live indicator
// when it's presented, the Go-Live button otherwise.
function stageBadge(scene) {
  return scene.id === state.presentedSceneId
    ? `<span class="stage-badge stage-badge--live"><span class="dot dot--pulse"></span>Live</span>`
    : `<button class="stage-badge stage-badge--go" data-action="go-live" data-id="${scene.id}">Go Live</button>`;
}

// Render the docked toolbar: the tool tabs and the On-air badge. Hidden when no
// Scene is open for editing.
function renderToolbar() {
  const editing = editingScene();
  toolbarEl.hidden = !editing;
  // Go Live and the tool cluster sit together at the far left; Config is pinned to
  // the far right.
  const config = TOOLS.find((t) => t.id === 'config');
  toolbarEl.innerHTML = editing
    ? `${stageBadge(editing.scene)}<span class="tool-sep" aria-hidden="true"></span>${toolbar()}<span class="toolbar-spacer"></span>${toolButton(config)}`
    : '';
}

// Switch the active tool. `focusTab` refocuses the newly-active toolbar button
// after the re-render, so keyboard arrow-navigation keeps focus on the toolbar.
function setActiveTool(tool, { focusTab = false } = {}) {
  if (activeTool !== tool) {
    activeTool = tool;
    // Fog and Measure tools are the reveal/hide and shape choices themselves now
    // (they moved off the inspector), so mirror them onto the brush/draw settings.
    if (tool === 'fog-reveal') fogBrush.mode = 'reveal';
    else if (tool === 'fog-hide') fogBrush.mode = 'hide';
    if (isMeasureTool()) measureTool.shape = tool;
    // The Overlays and Select tools own overlay placement; leaving both drops it.
    if (!isPickTool()) selectedOverlayId = null;
    render();
  }
  if (focusTab) toolbarEl.querySelector(`[data-tool-tab="${tool}"]`)?.focus();
}

// Toolbar interaction: click a tool to switch it (or Put-on-air to present);
// Arrow/Home/End navigate the tablist with focus following. Registered once on the
// docked toolbar, whose contents re-render each frame.
toolbarEl.addEventListener('click', (e) => {
  const tab = e.target.closest('[data-tool-tab]');
  if (tab) {
    setActiveTool(tab.dataset.toolTab); // arrow keys handle keyboard focus
    return;
  }
  const live = e.target.closest('[data-action="go-live"]');
  if (live) sync.send({ type: 'present', sceneId: live.dataset.id });
});

toolbarEl.addEventListener('keydown', (e) => {
  if (!e.target.closest('[data-tool-tab]')) return;
  let idx = TOOL_ORDER.indexOf(activeTool);
  if (e.key === 'ArrowDown' || e.key === 'ArrowRight') idx = (idx + 1) % TOOL_ORDER.length;
  else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') idx = (idx - 1 + TOOL_ORDER.length) % TOOL_ORDER.length;
  else if (e.key === 'Home') idx = 0;
  else if (e.key === 'End') idx = TOOL_ORDER.length - 1;
  else return;
  e.preventDefault();
  setActiveTool(TOOL_ORDER[idx], { focusTab: true });
});

// Letter hotkeys switch tools (Figma/Excalidraw idiom): G Grid, O Overlays,
// F Fog, M Measure, P Ping. Ignored while typing, while a modifier is held (so
// Ctrl-Z etc. are untouched), and when nothing is presented.
window.addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const t = e.target;
  if (t && (t.matches?.('input, textarea, select') || t.isContentEditable)) return;
  const tool = TOOL_KEYS.get(e.key.toLowerCase());
  if (!tool || !editingSceneId) return;
  e.preventDefault();
  setActiveTool(tool);
});

// The Overlays panel: add an image, then manage the layered list — each row toggles
// visibility (live during play), re-orders z, or deletes. The list shows topmost
// first (last in array), matching how they stack on the map.
function overlaysBody(scene, campaign) {
  const overlays = scene.overlays ?? [];
  const rows = overlays
    .map((raw, i) => overlayRow(normalizeOverlay(raw), i, overlays.length, campaign, scene))
    .reverse()
    .join('');
  return `
    <div class="inspector-body">
      <p class="insp-sub">Images layered on the background. Placed &amp; z-ordered at prep time; during play you only toggle visibility.</p>
      <button class="btn btn--ghost ov-add" data-action="overlay-add"${scene.background ? '' : ' disabled'}>+ Add overlay</button>
      <div class="ov-list">${
        overlays.length
          ? rows
          : `<p class="empty">${scene.background ? 'No overlays yet.' : 'Add a background first.'}</p>`
      }</div>
      <p class="hint">Toggling visibility broadcasts to the Viewer immediately, so the reveal lands as you trigger it.</p>
    </div>`;
}

// One overlay row: thumbnail, z-index, visibility switch, z-order and delete. The
// row selects the overlay for placement on the stage; `data-value` on the z-order
// buttons is the target array index the reorder moves it to.
function overlayRow(o, i, count, campaign, scene) {
  const selected = o.id === selectedOverlayId;
  const locked = o.locked;
  const thumb = `background-image:url('${bgUrl(campaign.id, scene.id, o.file)}')`;
  return `
    <div class="ov-item${selected ? ' is-selected' : ''}${o.visible ? '' : ' is-off'}${locked ? ' is-locked' : ''}"
         data-action="overlay-select" data-id="${o.id}" role="button" tabindex="0" aria-pressed="${selected}">
      <span class="th" style="${thumb}"></span>
      <span class="nm">Overlay <span class="z">z ${i + 1}</span></span>
      <span class="ov-actions">
        <button class="btn btn--ghost btn--icon${locked ? ' is-on' : ''}" data-action="overlay-lock" data-id="${o.id}"
                title="${locked ? 'Unlock — allow moving' : 'Lock in place'}" aria-label="Lock overlay in place" aria-pressed="${locked}">${locked ? '🔒' : '🔓'}</button>
        <button class="btn btn--ghost btn--icon" data-action="overlay-up" data-id="${o.id}" data-value="${i + 1}"
                title="Bring forward" aria-label="Bring forward"${i === count - 1 ? ' disabled' : ''}>▲</button>
        <button class="btn btn--ghost btn--icon" data-action="overlay-down" data-id="${o.id}" data-value="${i - 1}"
                title="Send backward" aria-label="Send backward"${i === 0 ? ' disabled' : ''}>▼</button>
        <button class="btn btn--ghost btn--icon" data-action="overlay-delete" data-id="${o.id}"
                title="Delete overlay" aria-label="Delete overlay">🗑</button>
      </span>
      <label class="switch" title="Visible on the Viewer">
        <input type="checkbox"${o.visible ? ' checked' : ''} data-overlay-visible="${o.id}" aria-label="Overlay visible" />
        <span class="switch-track"><span class="switch-thumb"></span></span>
      </label>
    </div>`;
}

// A segmented control (the canonical enum picker): one button per option, the
// selected one glowing in `tone`. `set` is the field each option writes; `attr`
// is the data-attribute the delegated handler reads ('grid-set' for the Grid,
// 'fog-set' for the Fog brush), so one control serves several tools.
function segmented(label, set, tone, options, value, attr = 'grid-set') {
  const segs = options
    .map(
      ([val, text]) =>
        `<button type="button" class="seg${val === value ? ' is-on' : ''}"
           data-${attr}="${set}" data-value="${val}" aria-pressed="${val === value}">${text}</button>`,
    )
    .join('');
  return `
    <div class="field">
      <span class="field-label">${label}</span>
      <div class="segmented" data-tone="${tone}" role="group" aria-label="${label}">${segs}</div>
    </div>`;
}

// A labelled range with a live mono readout. `attr`/`unit` let it drive either a
// Grid field (server-persisted) or a view-local Fog brush setting.
function pxRange(id, label, name, value, min, max, { attr = 'grid-range', unit = 'px' } = {}) {
  return `
    <div class="field">
      <label class="field-label" for="${id}">${label}
        <span class="mono" data-readout="${name}">${Math.round(value)} ${unit}</span></label>
      <input id="${id}" type="range" min="${min}" max="${max}" step="1"
             value="${Math.round(value)}" data-${attr}="${name}" data-unit="${unit}" />
    </div>`;
}

// --- HSL colour control -----------------------------------------------------

// Hex ⇄ HSL, so the colour picker is three plain sliders (Hue/Sat/Light) rather
// than a native <input type=color> — the DM sees exactly which axis they're moving.
function hexToHsl(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
  const int = m ? parseInt(m[1], 16) : 0;
  const r = ((int >> 16) & 255) / 255;
  const g = ((int >> 8) & 255) / 255;
  const b = (int & 255) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  let h = 0;
  if (d) {
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h = h * 60;
    if (h < 0) h += 360;
  }
  const l = (max + min) / 2;
  const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
  return { h: Math.round(h), s: Math.round(s * 100), l: Math.round(l * 100) };
}

function hslToHex(h, s, l) {
  s /= 100;
  l /= 100;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  let r = 0;
  let g = 0;
  let b = 0;
  if (h < 60) [r, g, b] = [c, x, 0];
  else if (h < 120) [r, g, b] = [x, c, 0];
  else if (h < 180) [r, g, b] = [0, c, x];
  else if (h < 240) [r, g, b] = [0, x, c];
  else if (h < 300) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  const to = (v) =>
    Math.round((v + m) * 255)
      .toString(16)
      .padStart(2, '0');
  return `#${to(r)}${to(g)}${to(b)}`;
}

// The gradient each HSL slider's track shows, computed from the current colour so
// they read as real HSL axes: Hue sweeps the spectrum at the current S/L, Sat runs
// grey→full at the current H/L, Light runs black→colour→white at the current H/S.
function hslGradients(h, s, l) {
  const hue = Array.from({ length: 13 }, (_, i) => `hsl(${i * 30}, ${s}%, ${l}%)`).join(',');
  return {
    h: `linear-gradient(to right, ${hue})`,
    s: `linear-gradient(to right, hsl(${h}, 0%, ${l}%), hsl(${h}, 100%, ${l}%))`,
    l: `linear-gradient(to right, hsl(${h}, ${s}%, 0%), hsl(${h}, ${s}%, 50%), hsl(${h}, ${s}%, 100%))`,
  };
}

// A colour control built from three HSL sliders (each with its live gradient track)
// + a swatch. `consumer` tags which tool reads it ('grid' persists to the Scene,
// 'ping' is view-local); the delegated handlers rebuild the hex on the fly.
function hslControl(consumer, label, hex) {
  const { h, s, l } = hexToHsl(hex);
  const grad = hslGradients(h, s, l);
  const row = (ch, val, max) => `
    <span class="hsl-row hsl-row--${ch}">
      <span class="hsl-ch">${ch.toUpperCase()}</span>
      <input type="range" min="0" max="${max}" step="1" value="${val}" style="background:${grad[ch]}"
             data-hsl="${consumer}" data-ch="${ch}" aria-label="${label} ${ch.toUpperCase()}" />
      <span class="mono hsl-val" data-hsl-val="${ch}">${val}</span>
    </span>`;
  return `
    <div class="field hsl" data-hsl-group="${consumer}" data-value="${hex}">
      <span class="field-label">${label}<span class="hsl-swatch" data-hsl-swatch style="background:${hex}"></span></span>
      ${row('h', h, 360)}${row('s', s, 100)}${row('l', l, 100)}
    </div>`;
}

// Rebuild a group's hex from its three sliders, updating the swatch, readouts, the
// live gradient tracks and the stored value in place. Returns the hex to commit.
function hslGroupHex(sliderEl) {
  const group = sliderEl.closest('.hsl');
  const ch = (c) => Number(group.querySelector(`[data-ch="${c}"]`).value);
  const h = ch('h');
  const s = ch('s');
  const l = ch('l');
  const hex = hslToHex(h, s, l);
  group.dataset.value = hex;
  group.querySelector('[data-hsl-swatch]').style.background = hex;
  const readout = group.querySelector(`[data-hsl-val="${sliderEl.dataset.ch}"]`);
  if (readout) readout.textContent = String(Number(sliderEl.value));
  // Sat/Light tracks depend on the other channels, so refresh all three gradients.
  const grad = hslGradients(h, s, l);
  for (const c of ['h', 's', 'l']) {
    const el = group.querySelector(`[data-ch="${c}"]`);
    if (el) el.style.background = grad[c];
  }
  return hex;
}

// HSL sliders stream live: rebuild the hex and route it to its consumer — the Grid
// colour persists (held mid-drag like the other Grid ranges), the Ping colour is
// view-local. A dedicated pair of listeners keeps this off the Grid/Fog handlers.
inspectorEl.addEventListener('input', (e) => {
  const sl = e.target.closest('[data-hsl]');
  if (!sl) return;
  const hex = hslGroupHex(sl);
  if (sl.dataset.hsl === 'grid') {
    gridSliding = true;
    scheduleGrid({ color: hex });
  } else if (sl.dataset.hsl === 'ping') {
    pingTool.color = hex;
  }
});
inspectorEl.addEventListener('change', (e) => {
  const sl = e.target.closest('[data-hsl]');
  if (!sl) return;
  const hex = sl.closest('.hsl').dataset.value;
  if (sl.dataset.hsl === 'grid') {
    sendGrid({ color: hex });
    gridSliding = false;
  } else if (sl.dataset.hsl === 'ping') {
    pingTool.color = hex;
    // Editing a saved colour: persist the recolour to the palette (server state).
    if (activeCustom != null) sync.send({ type: 'palette/update', index: activeCustom, color: hex });
  }
});

// The Fog inspector: choose the reveal/hide brush and its size and edge softness.
// These are view-local brush settings (they send nothing); painting on the stage
// is what edits the mask. The reveal/hide choice glows ember like the grid type —
// azure stays reserved for the shared/live signal, and Fog is not that.
function fogBody(scene) {
  const softness = Math.round((1 - fogBrush.hardness) * 100);
  const mode = activeTool === 'fog-hide' ? 'Hide' : 'Reveal';
  return `
    <div class="inspector-body">
      <p class="insp-sub">The <b>${mode}</b> brush is active. Players see hidden areas as solid black; you see a translucent tint you can prep through. Pick Reveal / Hide in the toolbar.</p>
      ${pxRange('fog-size', 'Brush size', 'size', fogBrush.size, 20, 400, { attr: 'fog-range', unit: 'px' })}
      ${pxRange('fog-soft', 'Edge softness', 'softness', softness, 0, 100, { attr: 'fog-range', unit: '%' })}
      <p class="hint grid-hint">${
        scene.background
          ? 'Drag on the map to paint. Reveals on the presented Scene reach the Viewer live.'
          : 'Add a background first — the Fog covers the whole map until you paint it away.'
      }</p>
    </div>`;
}

// The Measure inspector: pick the shape and whether the next Measurement is
// DM-only or shared, then draw it on the map. The shape/share choice is view-local
// (it sends nothing) — drawing on the stage is what creates a Measurement. Azure is
// reserved for "shared to the Viewer" (DESIGN.md), so the Visibility picker glows
// azure ONLY on Shared; the private DM-only choice stays neutral. The tone follows
// the active value, matching the Shared/DM-only chips on each drawn row.
function measureBody(scene) {
  const grid = normalizeGrid(scene.grid);
  const shape = activeTool[0].toUpperCase() + activeTool.slice(1);
  const rows = measurements
    .map((m, i) => {
      const feet = Math.round(measurementFeet(grid, m));
      const label = m.shape[0].toUpperCase() + m.shape.slice(1);
      const tag = m.shared
        ? '<span class="chip chip--live measure-chip">Shared</span>'
        : '<span class="chip chip--dm measure-chip">DM-only</span>';
      return `
        <li class="measure-row">
          <span class="measure-row-name">${label}</span>
          <span class="mono measure-row-size">${feet} ${grid.unit}</span>
          ${tag}
          <button class="btn btn--ghost btn--icon" data-measure-dismiss="${i}" title="Dismiss" aria-label="Dismiss measurement">✕</button>
        </li>`;
    })
    .reverse()
    .join('');
  return `
    <div class="inspector-body">
      <p class="insp-sub">The <b>${shape}</b> tool is active — drag on the map to draw it. Each is sized via the Grid scale; shared ones show live on the Viewer.</p>
      ${segmented('Visibility', 'shared', measureTool.shared ? 'live' : 'neutral', [['dm', 'DM-only'], ['shared', 'Shared']], measureTool.shared ? 'shared' : 'dm', 'measure-set')}
      <p class="hint grid-hint">${
        scene.background
          ? 'Drag on the map to draw. Measurements are ephemeral — dismiss them below or clear all; they vanish on scene change.'
          : 'Add a background first — Measurements are drawn on the map.'
      }</p>
      ${
        measurements.length
          ? `<ul class="measure-list">${rows}</ul>
             <button class="btn btn--ghost measure-clear" data-measure-clear>Clear all</button>`
          : '<p class="empty measure-empty">No measurements yet.</p>'
      }
    </div>`;
}

// The Ping inspector: there's nothing to configure — a Ping is always shared and
// always the same expanding ring (spec, story 58). The panel just explains the
// gesture; dropping one on the stage is the whole interaction. Like Measure it
// sends nothing from here.
// The Ping inspector: the ring's radius (feet) and colour the next drop takes.
// View-local like the other tool settings; dropping on the map is what fires it.
function pingBody(scene) {
  const unit = normalizeGrid(scene.grid).unit;
  return `
    <div class="inspector-body">
      <p class="insp-sub">Drop a marker to draw the party's eye to a spot. Every Ping is shared to the Viewer and fades on its own after a couple of seconds.</p>
      ${pxRange('ping-radius', 'Ring radius', 'radius', pingTool.radius, 2, 60, { attr: 'ping-range', unit })}
      ${swatchPicker(pingTool.color)}
      <p class="hint grid-hint">${
        scene.background
          ? 'Click the map to drop a Ping — an expanding ring lands here and on the Viewer at the same spot.'
          : 'Add a background first — Pings are dropped on the map.'
      }</p>
    </div>`;
}

// Ping radius streams live to the view-local tool setting; the readout updates in
// place (no rebuild, so the slider stays under the pointer).
inspectorEl.addEventListener('input', (e) => {
  const range = e.target.closest('[data-ping-range]');
  if (!range) return;
  pingTool.radius = Number(range.value);
  const readout = inspectorEl.querySelector('[data-readout="radius"]');
  if (readout) readout.textContent = `${Math.round(pingTool.radius)} ${range.dataset.unit || 'ft'}`;
});

// The Ping colour picker: two rows of swatches (predefined + the DM's saved custom
// colours) with an HSL composer that opens when a custom swatch is selected, so it
// can be recoloured or deleted. The predefined row is quick-pick; a saved colour is
// server state (persisted). This is the paradigm for non-Grid colour selectors.
function swatchPicker(current) {
  const custom = state.customColors ?? [];
  const cur = String(current || '').toLowerCase();
  const sw = (color, attr, extra = '') =>
    `<button type="button" class="swatch${color.toLowerCase() === cur ? ' is-on' : ''}${extra}"
       style="--sw:${color}" ${attr} title="${color}" aria-label="${color}"></button>`;
  const predefined = PALETTE.map((c) => sw(c, `data-swatch data-color="${c}"`)).join('');
  const customSw = custom.map((c, i) => sw(c, `data-custom data-index="${i}"`)).join('');
  const add = `<button type="button" class="swatch swatch--add" data-swatch-add title="Save the current colour" aria-label="Save the current colour">+</button>`;
  // Editing a saved colour: the HSL composer recolours it (persisted on release)
  // and a Delete button drops it.
  const editing = activeCustom != null;
  const editor = editing
    ? hslControl('ping', 'Edit colour', custom[activeCustom] ?? cur) +
      `<button class="btn btn--ghost btn--sm swatch-delete" data-swatch-delete>Delete colour</button>`
    : '';
  return `
    <div class="field">
      <span class="field-label">Ring colour</span>
      <div class="swatch-row">${predefined}</div>
      <div class="swatch-row swatch-row--custom">${customSw}${add}</div>
      ${editor}
    </div>`;
}

// Swatch picker interaction: pick a predefined colour, pick/edit a saved one, save
// the current colour to the palette, or delete a saved one. Saved colours are
// server state, so add/remove go over the socket and re-render on the echo.
inspectorEl.addEventListener('click', (e) => {
  const pre = e.target.closest('[data-swatch][data-color]');
  if (pre) {
    pingTool.color = pre.dataset.color;
    activeCustom = null;
    renderInspector();
    return;
  }
  const cust = e.target.closest('[data-custom]');
  if (cust) {
    activeCustom = Number(cust.dataset.index);
    pingTool.color = (state.customColors ?? [])[activeCustom] ?? pingTool.color;
    renderInspector();
    return;
  }
  const add = e.target.closest('[data-swatch-add]');
  if (add) {
    const c = pingTool.color.toLowerCase();
    const list = state.customColors ?? [];
    const idx = list.indexOf(c);
    if (idx >= 0) activeCustom = idx; // already saved — just open it
    else {
      activeCustom = list.length; // the index it will land at once the echo arrives
      sync.send({ type: 'palette/add', color: c });
    }
    renderInspector();
    return;
  }
  const del = e.target.closest('[data-swatch-delete]');
  if (del && activeCustom != null) {
    sync.send({ type: 'palette/remove', index: activeCustom });
    activeCustom = null; // the echo re-renders without it
  }
});

function gridBody(g, scene) {
  const cell = Math.round(g.cell);
  return `
    <div class="inspector-body">
      ${segmented('Type', 'type', 'ember', [['square', 'Square'], ['hex', 'Hex']], g.type)}
      ${
        g.type === 'hex'
          ? segmented(
              'Hex orientation',
              'orientation',
              'ember',
              [['pointy', 'Pointy-top'], ['flat', 'Flat-top']],
              g.orientation,
            )
          : ''
      }
      ${pxRange('grid-cell', 'Cell size', 'cell', cell, 8, 256)}
      ${pxRange('grid-ox', 'Offset X', 'offsetX', g.offsetX, 0, cell)}
      ${pxRange('grid-oy', 'Offset Y', 'offsetY', g.offsetY, 0, cell)}
      ${hslControl('grid', 'Line colour', g.color)}
      ${pxRange('grid-line', 'Line thickness', 'lineWidth', g.lineWidth, 1, 8)}
      ${pxRange('grid-opacity', 'Line opacity', 'opacity', Math.round(g.opacity * 100), 0, 100, { unit: '%' })}
      <div class="field">
        <span class="field-label">Scale</span>
        <div class="field-inline">
          <span class="muted">1 cell =</span>
          <input class="num" type="number" min="1" max="100000" step="1"
                 value="${g.feetPerCell}" data-grid-num="feetPerCell" aria-label="Units per cell" />
          <select class="num grid-unit" data-grid-unit aria-label="Scale unit">
            ${UNITS.map((u) => `<option value="${u}"${u === g.unit ? ' selected' : ''}>${u}</option>`).join('')}
          </select>
        </div>
      </div>
      <p class="hint grid-hint">${
        scene.background
          ? 'Drag the offsets to line the Grid up with the map’s printed cells. Toggle the Grid’s visibility to the Viewer in the status bar.'
          : 'Add a background to see the Grid on the map.'
      }</p>
    </div>`;
}

// Send a partial Grid patch for the Presented Scene; the server normalizes,
// persists and (since it is the Presented Scene) mirrors it to the Viewer.
function sendGrid(patch) {
  const id = editingSceneId;
  if (id) sync.send({ type: 'scene/set-grid', id, grid: patch });
}

let gridSendScheduled = false; // rAF-coalesce range streams to one send per frame
let pendingGrid = null;
function scheduleGrid(patch) {
  pendingGrid = { ...pendingGrid, ...patch };
  if (gridSendScheduled) return;
  gridSendScheduled = true;
  requestAnimationFrame(() => {
    gridSendScheduled = false;
    const p = pendingGrid;
    pendingGrid = null;
    if (p) sendGrid(p);
  });
}

// Discrete controls (type / orientation buttons, feet-per-cell, the Viewer
// toggle) commit immediately and let the echo rebuild the panel.
inspectorEl.addEventListener('click', (e) => {
  const seg = e.target.closest('[data-grid-set]');
  if (!seg || !inspectorEl.contains(seg)) return;
  sendGrid({ [seg.dataset.gridSet]: seg.dataset.value });
});

inspectorEl.addEventListener('change', (e) => {
  const num = e.target.closest('[data-grid-num]');
  if (num) {
    const value = Number(num.value);
    if (Number.isFinite(value) && value > 0) sendGrid({ [num.dataset.gridNum]: value });
    return;
  }
  const unit = e.target.closest('[data-grid-unit]');
  if (unit) {
    sendGrid({ unit: unit.value });
    return;
  }
  const range = e.target.closest('[data-grid-range]');
  if (range) {
    // Drag finished: flush the final value and let the panel rebuild again.
    sendGrid(gridRangePatch(range));
    gridSliding = false;
  }
});

// A Grid range's value as a stored patch. Opacity's slider is a 0..100 percent, but
// the grid stores a 0..1 fraction; every other range stores its px value as-is.
function gridRangePatch(range) {
  const name = range.dataset.gridRange;
  const value = Number(range.value);
  return { [name]: name === 'opacity' ? value / 100 : value };
}

// Ranges stream live: update the readout in place, mark the panel as sliding (so
// echoes don't rebuild it under the pointer), and coalesce the send. The stage's
// Grid layer updates from those echoes, so the DM sees the alignment move live.
inspectorEl.addEventListener('input', (e) => {
  const range = e.target.closest('[data-grid-range]');
  if (!range) return;
  gridSliding = true;
  const name = range.dataset.gridRange;
  const readout = inspectorEl.querySelector(`[data-readout="${name}"]`);
  if (readout) readout.textContent = `${Math.round(Number(range.value))} ${range.dataset.unit || 'px'}`;
  scheduleGrid(gridRangePatch(range));
});

// --- overlays inspector -----------------------------------------------------

function sendOverlay(message) {
  const id = editingSceneId;
  if (id) sync.send({ ...message, id });
}

// The overlay list actions. Kept separate from the grid handlers above so each
// tool's wiring stays self-contained. (Tool switching lives on the stage rail.)
inspectorEl.addEventListener('click', (e) => {
  const actionEl = e.target.closest('[data-action]');
  if (!actionEl || !inspectorEl.contains(actionEl)) return;
  const { action, id, value } = actionEl.dataset;
  switch (action) {
    case 'overlay-add':
      overlayPicker.click();
      break;
    case 'overlay-select':
      if (selectedOverlayId !== id) {
        selectedOverlayId = id;
        render();
      }
      break;
    case 'overlay-lock': {
      const nextLocked = !overlayLocked(id);
      if (nextLocked && selectedOverlayId === id) selectedOverlayId = null; // drop the handles
      sendOverlay({ type: 'overlay/set-lock', overlayId: id, locked: nextLocked });
      break;
    }
    case 'overlay-up':
    case 'overlay-down':
      sendOverlay({ type: 'overlay/reorder', overlayId: id, toIndex: Number(value) });
      break;
    case 'overlay-delete': {
      if (selectedOverlayId === id) selectedOverlayId = null;
      sendOverlay({ type: 'overlay/remove', overlayId: id });
      break;
    }
  }
});

// Select an overlay row from the keyboard (Enter/Space), mirroring the click.
inspectorEl.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' && e.key !== ' ') return;
  const row = e.target.closest('[data-action="overlay-select"]');
  if (!row) return;
  e.preventDefault();
  if (selectedOverlayId !== row.dataset.id) {
    selectedOverlayId = row.dataset.id;
    render();
  }
});

// Visibility toggles live in the change stream alongside the grid controls, but
// this is the one overlay edit allowed during play: it broadcasts immediately.
inspectorEl.addEventListener('change', (e) => {
  const vis = e.target.closest('[data-overlay-visible]');
  if (!vis) return;
  sendOverlay({ type: 'overlay/set-visible', overlayId: vis.dataset.overlayVisible, visible: vis.checked });
});

// --- fog inspector ----------------------------------------------------------

// The Fog brush is view-local: reveal vs hide is the active toolbar tool now, so
// the inspector only carries the size/softness ranges, which update the readout
// live under the pointer and send nothing.
inspectorEl.addEventListener('input', (e) => {
  const range = e.target.closest('[data-fog-range]');
  if (!range) return;
  const name = range.dataset.fogRange;
  const value = Number(range.value);
  if (name === 'size') fogBrush.size = value;
  else if (name === 'softness') fogBrush.hardness = 1 - value / 100;
  const readout = inspectorEl.querySelector(`[data-readout="${name}"]`);
  if (readout) readout.textContent = `${Math.round(value)} ${name === 'softness' ? '%' : 'px'}`;
});

// --- interaction -----------------------------------------------------------

// One delegated click handler for the whole library. Buttons carry a
// data-action; a click on a scene row (but not its buttons) presents it.
libraryEl.addEventListener('click', async (e) => {
  const actionEl = e.target.closest('[data-action]');
  if (!actionEl || !libraryEl.contains(actionEl)) return;
  const { action, id, campaign } = actionEl.dataset;

  switch (action) {
    case 'edit':
      openForEditing(id);
      break;
    case 'new-scene': {
      const name = await promptDialog({
        title: 'New scene',
        label: 'Scene name',
        value: 'Untitled scene',
        placeholder: 'Untitled scene',
        confirmLabel: 'Create',
      });
      if (name) sync.send({ type: 'scene/create', campaignId: campaign, name });
      break;
    }
    case 'campaign-rename': {
      const c = state.campaigns.find((x) => x.id === id);
      const name = await promptDialog({
        title: 'Rename campaign',
        label: 'Campaign name',
        value: c?.name ?? '',
      });
      if (name) sync.send({ type: 'campaign/rename', id, name });
      break;
    }
    case 'campaign-delete': {
      const c = state.campaigns.find((x) => x.id === id);
      if (
        c &&
        (await confirmDialog({
          title: 'Delete campaign?',
          body: `“${c.name}” and its ${c.scenes.length} scene(s) will be permanently deleted. This can’t be undone.`,
        }))
      )
        sync.send({ type: 'campaign/delete', id });
      break;
    }
  }
});

// The row-action buttons sit inside a <summary>; a click there would otherwise
// toggle the <details>. Let the delegated handler run, then suppress the toggle.
libraryEl.addEventListener('click', (e) => {
  if (e.target.closest('summary .row-actions')) e.preventDefault();
});

// Remember which campaigns the DM folds shut so a re-render doesn't reopen them.
libraryEl.addEventListener('toggle', (e) => {
  const details = e.target;
  if (!details.matches?.('.campaign')) return;
  const id = details.dataset.campaign;
  if (details.open) collapsed.delete(id);
  else collapsed.add(id);
}, true);

document.querySelector('[data-action="new-campaign"]').addEventListener('click', async () => {
  const name = await promptDialog({
    title: 'New campaign',
    label: 'Campaign name',
    value: 'Untitled campaign',
    placeholder: 'Untitled campaign',
    confirmLabel: 'Create',
  });
  if (name) sync.send({ type: 'campaign/create', name });
});

document.getElementById('open-viewer').addEventListener('click', () => {
  window.open('viewer.html', 'emberforge-viewer', 'width=1280,height=720');
});

// --- background upload ------------------------------------------------------

// The DM sets a Scene's background by dropping an image on the stage or picking a
// file. Image bytes are too big for the WebSocket, so this POSTs them to the
// server, which copies the file into the Scene's folder and broadcasts the new
// Scene state — the stage and Viewer then re-render from that, source-of-truth
// style. The background always applies to the Presented Scene (what the stage
// shows). One shared hidden input backs both the empty-stage and Replace pickers.
const filePicker = document.createElement('input');
filePicker.type = 'file';
filePicker.accept = 'image/*';
filePicker.hidden = true;
document.body.appendChild(filePicker);

filePicker.addEventListener('change', () => {
  const file = filePicker.files[0];
  filePicker.value = ''; // let the same file be picked again later
  if (file) uploadBackground(editingSceneId, file);
});

// A second hidden input for adding Overlay images (the Overlays panel's + Add).
// Same upload shape as a background, but POSTed to the overlays endpoint.
const overlayPicker = document.createElement('input');
overlayPicker.type = 'file';
overlayPicker.accept = 'image/*';
overlayPicker.hidden = true;
document.body.appendChild(overlayPicker);

overlayPicker.addEventListener('change', () => {
  const file = overlayPicker.files[0];
  overlayPicker.value = '';
  if (file) uploadOverlay(editingSceneId, file);
});

// Read the image's native pixel dimensions in the browser — this is the Scene
// Space the server records. createImageBitmap decodes every format we accept.
async function imageSize(file) {
  const bitmap = await createImageBitmap(file);
  try {
    return { w: bitmap.width, h: bitmap.height };
  } finally {
    bitmap.close?.();
  }
}

async function uploadBackground(sceneId, file) {
  if (!sceneId || !file || !file.type.startsWith('image/')) return;
  let size;
  try {
    size = await imageSize(file);
  } catch {
    return; // an undecodable file just does nothing
  }
  await fetch(`/api/scenes/${encodeURIComponent(sceneId)}/background?w=${size.w}&h=${size.h}`, {
    method: 'POST',
    headers: { 'Content-Type': file.type },
    body: file,
  });
  // No local state change: the server's broadcast re-renders the stage/thumb.
}

function loadImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = url;
  });
}

// Rotate the Scene's background 90° (the pixels themselves, so Scene Space swaps to
// match). The browser re-encodes the rotated image and re-POSTs it as the background,
// reusing the upload path — so the server resizes the Fog mask and re-clamps the
// Camera to the new dimensions for free (like any Replace). Overlays keep their
// Scene-Space placement, as they do on any background swap.
async function rotateBackground(sceneId, dir) {
  const found = findScene(sceneId);
  const bg = found?.scene.background;
  if (!bg) return;
  let img;
  try {
    img = await loadImage(bgUrl(found.campaign.id, sceneId, bg.file));
  } catch {
    return;
  }
  const canvas = document.createElement('canvas');
  canvas.width = bg.h; // dimensions swap on a 90° turn
  canvas.height = bg.w;
  const ctx = canvas.getContext('2d');
  if (dir === 'cw') {
    ctx.translate(canvas.width, 0);
    ctx.rotate(Math.PI / 2);
  } else {
    ctx.translate(0, canvas.height);
    ctx.rotate(-Math.PI / 2);
  }
  ctx.drawImage(img, 0, 0);
  const type = bg.mime && bg.mime.startsWith('image/') ? bg.mime : 'image/png';
  const blob = await new Promise((res) => canvas.toBlob(res, type));
  if (!blob) return;
  await fetch(`/api/scenes/${encodeURIComponent(sceneId)}/background?w=${canvas.width}&h=${canvas.height}`, {
    method: 'POST',
    headers: { 'Content-Type': blob.type || type },
    body: blob,
  });
}

// Add an Overlay image to the Presented Scene. Like a background, the bytes POST
// to the server (too big for the socket); the new overlay arrives over the socket
// and the stage/panel re-render from it. The image's native pixel size sets the
// overlay's initial placed size and aspect (server-side, via the shared core).
async function uploadOverlay(sceneId, file) {
  if (!sceneId || !file || !file.type.startsWith('image/')) return;
  let size;
  try {
    size = await imageSize(file);
  } catch {
    return; // an undecodable file just does nothing
  }
  await fetch(`/api/scenes/${encodeURIComponent(sceneId)}/overlays?w=${size.w}&h=${size.h}`, {
    method: 'POST',
    headers: { 'Content-Type': file.type },
    body: file,
  });
}

// Clicking the empty-stage drop zone or the Replace button opens the picker; the
// floating "Put on air" badge presents the edited Scene.
stageEl.addEventListener('click', (e) => {
  if (e.target.closest('[data-action="pick-bg"], [data-action="replace-bg"]')) filePicker.click();
  const live = e.target.closest('[data-action="go-live"]');
  if (live) sync.send({ type: 'present', sceneId: live.dataset.id });
});
stageEl.addEventListener('keydown', (e) => {
  if ((e.key === 'Enter' || e.key === ' ') && e.target.closest('[data-action="pick-bg"]')) {
    e.preventDefault();
    filePicker.click();
  }
});

// Drag-and-drop an image file anywhere on the stage to set/replace the Presented
// Scene's background. Only reacts to a file drag (not internal library reorders)
// and only when something is presented to receive it.
function draggingFiles(e) {
  return [...(e.dataTransfer?.types ?? [])].includes('Files');
}
stageEl.addEventListener('dragover', (e) => {
  if (!editingSceneId || !draggingFiles(e)) return;
  e.preventDefault();
  stageEl.classList.add('is-drop');
});
stageEl.addEventListener('dragleave', (e) => {
  if (e.target === stageEl || !stageEl.contains(e.relatedTarget)) stageEl.classList.remove('is-drop');
});
stageEl.addEventListener('drop', (e) => {
  if (!editingSceneId || !draggingFiles(e)) return;
  e.preventDefault();
  stageEl.classList.remove('is-drop');
  const file = e.dataTransfer.files[0];
  if (!file) return;
  // A drop on the stage sets/replaces the background — the map's primary image.
  // Overlays are added deliberately from the inspector's Overlays section (+ Add).
  uploadBackground(editingSceneId, file);
});

// --- camera framing ---------------------------------------------------------

// The DM pans the Camera by dragging its body and zooms by dragging a handle.
// Pointer movement is measured in the on-screen Scene canvas and converted to
// Scene-Space pixels, then run through the shared pure core (panCamera /
// resizeCamera) so the frame stays locked to 16:9 and clamped inside the Scene.
// Each gesture streams `scene/set-camera` to the server, which is the source of
// truth: the Viewer (and this stage, once the gesture ends) re-render from the
// broadcast. During the gesture we move the frame in place — renderStage() bows
// out while `camDrag` is set — so the element under the pointer is never rebuilt.

let camSendScheduled = false; // rAF-coalesced send, so we emit at most one per frame

stageEl.addEventListener('pointerdown', (e) => {
  if (activeTool !== 'select') return; // the Camera is grabbable only with the Select tool
  if (cameraLockedNow() || isPanGesture(e)) return; // locked frame / stage pan takes over
  const cameraEl = e.target.closest('.camera');
  if (!cameraEl || !stageEl.contains(cameraEl)) return;
  const handle = e.target.closest('.handle')?.dataset.handle ?? null;
  // A Measurement under the pointer wins over panning the frame body (it sits below
  // the Camera, so its own handler can't see the click) — yield so it can select it.
  if (!handle && measureAtPoint(e.clientX, e.clientY)) return;
  const presented = editingScene();
  if (!presented?.scene.background) return;

  const canvas = stageEl.querySelector('.scene-canvas').getBoundingClientRect();
  camDrag = {
    sceneId: presented.scene.id,
    scene: presented.scene.background, // Scene Space (w, h) bounding the Camera
    handle, // null → pan the whole frame; otherwise resize from that handle
    startX: e.clientX,
    startY: e.clientY,
    startCam: presented.scene.camera ?? defaultCamera(presented.scene.background),
    canvas,
    el: cameraEl,
    cam: presented.scene.camera ?? defaultCamera(presented.scene.background),
  };
  e.preventDefault();
  cameraEl.setPointerCapture?.(e.pointerId);
  window.addEventListener('pointermove', onCamMove);
  window.addEventListener('pointerup', onCamUp, { once: true });
});

function onCamMove(e) {
  if (!camDrag) return;
  // Screen pixels dragged → Scene-Space pixels: the canvas shows the whole Scene,
  // so the scale is (Scene width / canvas width) on each axis.
  const dx = ((e.clientX - camDrag.startX) / camDrag.canvas.width) * camDrag.scene.w;
  const dy = ((e.clientY - camDrag.startY) / camDrag.canvas.height) * camDrag.scene.h;

  camDrag.cam = camDrag.handle
    ? resizeCamera(camDrag.startCam, camDrag.handle, dx, dy, camDrag.scene)
    : panCamera(camDrag.startCam, dx, dy, camDrag.scene);

  paintCameraFrame(camDrag.el, camDrag.cam, camDrag.scene);
  scheduleCamSend();
}

function onCamUp() {
  window.removeEventListener('pointermove', onCamMove);
  if (camDrag) sendCamera(camDrag); // flush the final position before releasing
  camDrag = null;
  render(); // rebuild the stage from the (soon-to-be-echoed) authoritative state
}

// Move the frame and update its zoom readout in place — no re-render, so the
// dragged element stays alive under the pointer.
function paintCameraFrame(el, cam, scene) {
  Object.assign(el.style, cameraRectPercents(cam, scene));
  const zoom = el.querySelector('[data-zoom]');
  if (zoom) zoom.textContent = `${zoomPct(cam, scene)}%`;
}

function scheduleCamSend() {
  if (camSendScheduled) return;
  camSendScheduled = true;
  requestAnimationFrame(() => {
    camSendScheduled = false;
    if (camDrag) sendCamera(camDrag);
  });
}

function sendCamera(drag) {
  sync.send({ type: 'scene/set-camera', id: drag.sceneId, camera: drag.cam });
}

// --- stage view: pan & zoom -------------------------------------------------

// The DM's own pan/zoom of the map — a CSS transform on the Scene canvas, wholly
// separate from the Camera (which frames the Viewer). Every pointer tool measures
// against the live getBoundingClientRect(), which is post-transform, so zoom/pan
// needs no other changes: the coordinate math holds at any scale (criterion 2).

const statusbarEl = document.getElementById('statusbar');
const sbPosEl = document.getElementById('sb-pos');
const sbZoomEl = document.getElementById('zoom-pct');
const gridToggleEl = document.getElementById('grid-toggle');
const fogCursorEl = document.getElementById('fog-cursor');

function clampZoom(z) {
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, z));
}

// Reset to a fresh fit (zoom 1, no pan) — on Scene change and on the Fit control.
function resetView() {
  view.zoom = 1;
  view.panX = 0;
  view.panY = 0;
  applyView();
}

// Paint the current transform onto the live canvas and refresh the zoom readout.
// `--zoom` is published so the chrome layered over the map (the Camera frame, its
// grab handles, and Measurement rulers) can counter-scale by 1/zoom in CSS and
// hold a constant on-screen size at any zoom.
function applyView() {
  const c = stageEl.querySelector('[data-canvas]');
  if (c) {
    c.style.transform = `translate(${view.panX}px, ${view.panY}px) scale(${view.zoom})`;
    c.style.setProperty('--zoom', String(view.zoom));
  }
  if (sbZoomEl) sbZoomEl.textContent = `${Math.round(view.zoom * 100)}%`;
}

// Zoom while keeping the point under the cursor fixed. Measuring the canvas before
// and after the scale (getBoundingClientRect is post-transform) lets us solve for
// the pan that pins that same fractional point — origin-independent and exact.
function zoomAt(clientX, clientY, nextZoom) {
  const c = stageEl.querySelector('[data-canvas]');
  const z = clampZoom(nextZoom);
  if (!c) {
    view.zoom = z;
    return;
  }
  const before = c.getBoundingClientRect();
  const fx = (clientX - before.left) / before.width;
  const fy = (clientY - before.top) / before.height;
  view.zoom = z;
  applyView();
  const after = c.getBoundingClientRect();
  view.panX += clientX - (after.left + fx * after.width);
  view.panY += clientY - (after.top + fy * after.height);
  applyView();
}

// Zoom by a factor about the viewport centre (used by the +/- buttons).
function zoomBy(factor) {
  const c = stageEl.querySelector('[data-canvas]');
  const r = c?.getBoundingClientRect();
  if (!r) return;
  zoomAt(r.left + r.width / 2, r.top + r.height / 2, view.zoom * factor);
}

// A pan gesture the map tools must bow out of: middle-button, or Space held with
// the primary button. (The plain left-drag pan is Grid-tool-only, so those tools
// never see it — no need to include it here.)
function isPanGesture(e) {
  return e.button === 1 || (spaceDown && e.button === 0);
}

// Whether this pointerdown should start a stage pan. Beyond middle-/Space-drag, a
// plain left-drag on empty map pans when the Grid tool is active (it has no map
// gesture of its own) and the press didn't land on the Camera frame or a control —
// the most discoverable way to pan on a trackpad.
function wantsPan(e) {
  if (isPanGesture(e)) return true;
  return (
    e.button === 0 &&
    (activeTool === 'select' || activeTool === 'config' || activeTool === 'overlays') &&
    !e.target.closest('.camera, .overlay-frame, [data-measure-id], .tool-bar, .stage-badge, [data-action], button, input, a, label')
  );
}

// Wheel over the map zooms toward the cursor.
stageEl.addEventListener(
  'wheel',
  (e) => {
    if (!stageEl.querySelector('[data-canvas]')) return;
    e.preventDefault();
    zoomAt(e.clientX, e.clientY, view.zoom * Math.exp(-e.deltaY * 0.0015));
  },
  { passive: false },
);

// Space arms the pan affordance (grab cursor); ignored while typing or on a button.
window.addEventListener('keydown', (e) => {
  if (e.code !== 'Space' || spaceDown) return;
  const t = e.target;
  if (t && (t.matches?.('input, textarea, select, button, [role="button"]') || t.isContentEditable)) return;
  spaceDown = true;
  stageEl.classList.add('is-pan-ready');
});
window.addEventListener('keyup', (e) => {
  if (e.code !== 'Space') return;
  spaceDown = false;
  stageEl.classList.remove('is-pan-ready');
});

// Middle-drag or Space+drag pans the stage.
stageEl.addEventListener('pointerdown', (e) => {
  if (!wantsPan(e) || !stageEl.querySelector('[data-canvas]')) return;
  // Pressing empty map with the Select tool clears the current pick (click-to-
  // deselect), so the inspector collapses back down.
  if (activeTool === 'select' && !isPanGesture(e) && (selectedOverlayId || selectedMeasureId)) {
    selectedOverlayId = null;
    selectedMeasureId = null;
    renderInspector();
  }
  e.preventDefault();
  panDrag = { startX: e.clientX, startY: e.clientY, panX: view.panX, panY: view.panY };
  stageEl.classList.add('is-panning');
  window.addEventListener('pointermove', onPanMove);
  window.addEventListener('pointerup', onPanUp, { once: true });
});
function onPanMove(e) {
  if (!panDrag) return;
  view.panX = panDrag.panX + (e.clientX - panDrag.startX);
  view.panY = panDrag.panY + (e.clientY - panDrag.startY);
  applyView();
}
function onPanUp() {
  window.removeEventListener('pointermove', onPanMove);
  panDrag = null;
  stageEl.classList.remove('is-panning');
}

document.getElementById('zoom-in')?.addEventListener('click', () => zoomBy(1.25));
document.getElementById('zoom-out')?.addEventListener('click', () => zoomBy(1 / 1.25));
document.getElementById('zoom-fit')?.addEventListener('click', resetView);
sbZoomEl?.addEventListener('click', resetView);

// --- status bar & fog cursor ------------------------------------------------

// The stage's bottom strip shows the cursor's Scene-Space pixel position and the
// zoom controls; it's only relevant once a Scene with a background is on the stage.
function renderStatusbar() {
  if (statusbarEl) statusbarEl.hidden = !editingScene()?.scene.background;
  if (sbZoomEl) sbZoomEl.textContent = `${Math.round(view.zoom * 100)}%`;
  // The Grid visibility toggle lives here now (display controls belong in the status
  // bar); reflect the edited Scene's grid.showOnViewer on it.
  if (gridToggleEl) {
    const on = normalizeGrid(editingScene()?.scene.grid).showOnViewer;
    gridToggleEl.setAttribute('aria-pressed', String(on));
    gridToggleEl.classList.toggle('is-on', on);
  }
  if (!isFogTool() && fogCursorEl) fogCursorEl.hidden = true;
}

// Toggle the Grid's visibility to the Viewer from the status bar; the server echo
// repaints the grid layer like every other Grid edit.
gridToggleEl?.addEventListener('click', () => {
  if (!editingSceneId) return;
  const on = normalizeGrid(editingScene()?.scene.grid).showOnViewer;
  sendGrid({ showOnViewer: !on });
});

// Track the cursor over the map: read out its Scene-Space position (criterion 3)
// and drive the Fog brush ring (criterion 7).
stageEl.addEventListener('pointermove', (e) => {
  const scene = editingScene()?.scene.background;
  const canvas = stageEl.querySelector('[data-canvas]');
  if (!scene || !canvas) {
    if (sbPosEl) sbPosEl.textContent = '—';
    updateFogCursor(null);
    return;
  }
  const rect = canvas.getBoundingClientRect();
  const inside =
    e.clientX >= rect.left && e.clientX <= rect.right && e.clientY >= rect.top && e.clientY <= rect.bottom;
  if (sbPosEl) {
    const p = inside ? scenePoint(rect, scene, e.clientX, e.clientY) : null;
    sbPosEl.textContent = p ? `${Math.round(p.x)}, ${Math.round(p.y)}` : '—';
  }
  updateFogCursor(inside ? { rect, x: e.clientX, y: e.clientY, scene } : null);
});
stageEl.addEventListener('pointerleave', () => {
  if (sbPosEl) sbPosEl.textContent = '—';
  updateFogCursor(null);
});

// A ring that tracks the pointer over the map at the true brush radius (scaled to
// the on-screen size of Scene Space), tinted for reveal vs hide — the DM sees
// exactly what the next stamp covers. Fixed-positioned, so the stage transform
// doesn't distort it.
function updateFogCursor(at) {
  if (!fogCursorEl) return;
  if (!isFogTool() || !at) {
    fogCursorEl.hidden = true;
    return;
  }
  const scale = at.rect.width / at.scene.w; // Scene px → screen px at current zoom
  const d = fogBrush.size * 2 * scale;
  fogCursorEl.hidden = false;
  fogCursorEl.classList.toggle('is-hide', fogBrush.mode === 'hide');
  fogCursorEl.style.width = `${d}px`;
  fogCursorEl.style.height = `${d}px`;
  fogCursorEl.style.left = `${at.x}px`;
  fogCursorEl.style.top = `${at.y}px`;
}

// --- library collapse -------------------------------------------------------

// Fold the Campaign/Scene rail away to give the stage more room; a slim tab brings
// it back (criterion 4). View-local, like the other DM-window preferences.
function setLibraryCollapsed(collapsedNext) {
  libraryCollapsed = collapsedNext;
  document.querySelector('.app')?.classList.toggle('library-collapsed', libraryCollapsed);
}
document.getElementById('library-collapse')?.addEventListener('click', () => setLibraryCollapsed(true));
document.getElementById('library-expand')?.addEventListener('click', () => setLibraryCollapsed(false));

// --- overlay placement ------------------------------------------------------

// With the Overlays tool open, the DM moves an overlay by dragging its frame body
// and scales it by dragging a handle — the same screen→Scene-Space idiom as the
// Camera, run through the shared overlays core so images keep their aspect. Each
// gesture streams `overlay/update` to the server (the source of truth); the frame
// and its image move in place during the drag (renderStage bows out while ovDrag
// is set) so the element under the pointer is never rebuilt. This surface only
// exists in edit mode, so overlays can never be repositioned during play.

let ovSendScheduled = false; // rAF-coalesced send, at most one per frame

stageEl.addEventListener('pointerdown', (e) => {
  if (!isPickTool() || isPanGesture(e)) return;
  const frameEl = e.target.closest('.overlay-frame');
  if (!frameEl || !stageEl.contains(frameEl)) return;
  const overlayId = frameEl.dataset.overlay;
  if (overlayLocked(overlayId)) return; // pinned in place (persisted lock)
  const presented = editingScene();
  const scene = presented?.scene;
  if (!scene?.background) return;
  const ov = (scene.overlays ?? []).map(normalizeOverlay).find((o) => o.id === overlayId);
  if (!ov) return;

  // A handle is only present on the already-selected overlay; clicking any other
  // overlay first selects it (which rebuilds the frame with handles), then this
  // same gesture moves it. Re-find the live frame/image after any rebuild.
  const handle = e.target.closest('.handle')?.dataset.handle ?? null;
  selectedMeasureId = null; // picking an overlay drops any measurement selection
  if (selectedOverlayId !== overlayId) {
    selectedOverlayId = overlayId;
    renderStage();
    renderInspector(); // reflect the new selection in the Overlays panel
  }
  const sel = (cls) => stageEl.querySelector(`${cls}[data-overlay="${cssId(overlayId)}"]`);
  const canvas = stageEl.querySelector('.scene-canvas').getBoundingClientRect();
  ovDrag = {
    sceneId: scene.id,
    scene: scene.background, // Scene Space bounding the overlay's %-placement
    overlayId,
    handle,
    startX: e.clientX,
    startY: e.clientY,
    startRect: { x: ov.x, y: ov.y, w: ov.w, h: ov.h },
    rect: { x: ov.x, y: ov.y, w: ov.w, h: ov.h },
    canvas,
    frame: sel('.overlay-frame'),
    img: sel('.stage-overlay'),
  };
  e.preventDefault();
  ovDrag.frame?.setPointerCapture?.(e.pointerId);
  window.addEventListener('pointermove', onOvMove);
  window.addEventListener('pointerup', onOvUp, { once: true });
});

function onOvMove(e) {
  if (!ovDrag) return;
  const dx = ((e.clientX - ovDrag.startX) / ovDrag.canvas.width) * ovDrag.scene.w;
  const dy = ((e.clientY - ovDrag.startY) / ovDrag.canvas.height) * ovDrag.scene.h;
  ovDrag.rect = ovDrag.handle
    ? scaleOverlay(ovDrag.startRect, ovDrag.handle, dx, dy)
    : moveOverlay(ovDrag.startRect, dx, dy);
  paintOverlay(ovDrag);
  scheduleOvSend();
}

function onOvUp() {
  window.removeEventListener('pointermove', onOvMove);
  if (ovDrag) sendOverlayRect(ovDrag); // flush the final rect before releasing
  ovDrag = null;
  render(); // rebuild from the (soon-to-be-echoed) authoritative state
}

// Move the frame and its image together in place — no re-render, so the dragged
// element stays alive under the pointer.
function paintOverlay(drag) {
  const p = rectPercents(drag.rect, drag.scene);
  if (drag.frame) Object.assign(drag.frame.style, p);
  if (drag.img) Object.assign(drag.img.style, p);
}

function scheduleOvSend() {
  if (ovSendScheduled) return;
  ovSendScheduled = true;
  requestAnimationFrame(() => {
    ovSendScheduled = false;
    if (ovDrag) sendOverlayRect(ovDrag);
  });
}

function sendOverlayRect(drag) {
  sync.send({ type: 'overlay/update', id: drag.sceneId, overlayId: drag.overlayId, patch: drag.rect });
}

// Escape an id for use inside a CSS attribute selector (server ids are UUIDs, but
// CSS.escape keeps the query robust regardless).
function cssId(id) {
  return window.CSS?.escape ? CSS.escape(id) : id;
}

// --- fog painting -----------------------------------------------------------

// The DM's live copy of the presented Scene's Fog mask is the working truth while
// editing it: loaded from the saved PNG when switching to a Scene (or reset to
// fully fogged when a new background resizes Scene Space), then repainted in place
// as the DM paints. It is drawn onto the stage's <canvas> fog layer, which CSS
// stretches over the whole map so the low-res mask upscales with a soft edge
// (ADR-0003). Reveals stream to the Viewer as strokes; the finished stroke is
// persisted as the authoritative PNG (ADR-0006).

let fogLoadToken = 0; // guards a stale async mask load from overwriting a newer one
let pendingStamps = []; // scene-space stamps awaiting the next relay send
let fogSendScheduled = false;
let fogRepaintScheduled = false;

// Ensure dmFog holds the mask for `scene` and draw it onto the stage canvas. The
// mask reloads only when the Scene changes or its Scene Space (mask dims) does —
// not on the DM's own saves, since the live mask already carries those strokes.
function ensureDmFog(scene, campaign) {
  // Fog undo history belongs to one Scene; drop it when the presented Scene changes.
  if (dmFog.sceneId !== scene.id) fogUndo = [];
  const fresh =
    dmFog.sceneId !== scene.id ||
    !dmFog.mask ||
    dmFog.mask.w !== scene.fog.w ||
    dmFog.mask.h !== scene.fog.h;
  if (!fresh) {
    paintDmFogCanvas();
    return;
  }
  const token = ++fogLoadToken;
  dmFog = { sceneId: scene.id, mask: null };
  const url = scene.fog.file
    ? `${bgUrl(campaign.id, scene.id, scene.fog.file)}?rev=${scene.fog.rev}`
    : null;
  loadFogMask(url, scene.fog.w, scene.fog.h).then((mask) => {
    if (token !== fogLoadToken) return; // superseded by a newer scene/background
    dmFog = { sceneId: scene.id, mask };
    paintDmFogCanvas();
  });
}

// Draw the current mask onto the stage's fog canvas as a translucent cool tint the
// DM can prep through (spec, story 37).
function paintDmFogCanvas() {
  const canvas = stageEl.querySelector('[data-fog]');
  if (canvas && dmFog.mask) drawFogMask(canvas, dmFog.mask, FOG_DM_STYLE);
}

// Screen point → Scene-Space point, using the on-screen canvas rect (the canvas
// shows the whole Scene, so the scale is Scene size / canvas size per axis).
function scenePoint(rect, scene, clientX, clientY) {
  return {
    x: ((clientX - rect.left) / rect.width) * scene.w,
    y: ((clientY - rect.top) / rect.height) * scene.h,
  };
}

// Points spaced ~radius/3 apart from `a` to `b` (inclusive of b), so a fast drag
// paints a continuous stroke rather than dotted stamps.
function interpolate(a, b, radius) {
  const dist = Math.hypot(b.x - a.x, b.y - a.y);
  const n = Math.max(1, Math.ceil(dist / Math.max(1, radius / 3)));
  const pts = [];
  for (let i = 1; i <= n; i++) {
    pts.push({ x: a.x + ((b.x - a.x) * i) / n, y: a.y + ((b.y - a.y) * i) / n });
  }
  return pts;
}

// Stamp the brush at a screen point (interpolating from the last), applying to the
// live mask and queuing the same Scene-Space stamps for the Viewer relay.
function paintFogAt(clientX, clientY) {
  const d = fogDrag;
  const p = scenePoint(d.rect, d.scene, clientX, clientY);
  const path = d.last ? interpolate(d.last, p, fogBrush.size) : [p];
  for (const q of path) {
    const stamp = { x: q.x, y: q.y, radius: fogBrush.size, mode: fogBrush.mode, hardness: fogBrush.hardness };
    stampFog(dmFog.mask, sceneStampToMask(stamp, d.scene, dmFog.mask));
    pendingStamps.push(stamp);
  }
  d.last = p;
  scheduleFogRepaint();
  scheduleFogSend();
}

function scheduleFogRepaint() {
  if (fogRepaintScheduled) return;
  fogRepaintScheduled = true;
  requestAnimationFrame(() => {
    fogRepaintScheduled = false;
    paintDmFogCanvas();
  });
}

function scheduleFogSend() {
  if (fogSendScheduled) return;
  fogSendScheduled = true;
  requestAnimationFrame(() => {
    fogSendScheduled = false;
    flushFogStamps();
  });
}

// Send the stamps painted since the last frame as one stroke; the server relays
// them to the Viewer (and any other DM window), which replays them live.
function flushFogStamps() {
  if (!fogDrag || pendingStamps.length === 0) return;
  const stamps = pendingStamps;
  pendingStamps = [];
  sync.send({ type: 'fog/stroke', id: fogDrag.sceneId, stamps });
}

stageEl.addEventListener('pointerdown', (e) => {
  if (!isFogTool() || isPanGesture(e)) return;
  if (e.target.closest('.tool-bar')) return; // a click on the floating toolbar isn't a paint
  const canvas = stageEl.querySelector('.scene-canvas');
  if (!canvas || !stageEl.contains(canvas)) return;
  const presented = editingScene();
  const scene = presented?.scene;
  if (!scene?.background || !scene.fog || !dmFog.mask || dmFog.sceneId !== scene.id) return;

  const rect = canvas.getBoundingClientRect();
  if (e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom) {
    return; // only the map surface paints
  }
  fogDrag = { sceneId: scene.id, scene: scene.background, campaign: presented.campaign, rect, last: null };
  pushFogUndo(scene.id); // snapshot the pre-stroke mask so Ctrl-Z can undo this stroke
  e.preventDefault();
  canvas.setPointerCapture?.(e.pointerId);
  paintFogAt(e.clientX, e.clientY);
  window.addEventListener('pointermove', onFogMove);
  window.addEventListener('pointerup', onFogUp, { once: true });
});

function onFogMove(e) {
  if (fogDrag) paintFogAt(e.clientX, e.clientY);
}

function onFogUp() {
  window.removeEventListener('pointermove', onFogMove);
  if (fogDrag) {
    flushFogStamps(); // send the tail before we tear down
    const drag = fogDrag;
    fogDrag = null;
    persistFog(drag.sceneId, drag.campaign); // save the finished stroke's authoritative mask
  }
  render(); // rebuild the stage cleanly now the stroke is done
}

// PUT the whole mask as the authoritative PNG. The server bumps fog.rev and
// broadcasts; other clients re-fetch it, while we keep our live mask (it already
// holds these strokes, so ensureDmFog won't reload it).
async function persistFog(sceneId, campaign) {
  if (!dmFog.mask || dmFog.sceneId !== sceneId) return;
  const blob = await fogMaskToPngBlob(dmFog.mask);
  if (!blob) return;
  await fetch(`/api/scenes/${encodeURIComponent(sceneId)}/fog`, {
    method: 'PUT',
    headers: { 'Content-Type': 'image/png' },
    body: blob,
  });
}

// Snapshot the current mask before a stroke mutates it. Only meaningful once the
// mask is loaded for the presented Scene; capped so history stays bounded.
function pushFogUndo(sceneId) {
  if (!dmFog.mask || dmFog.sceneId !== sceneId) return;
  fogUndo.push({ sceneId, data: dmFog.mask.data.slice() });
  if (fogUndo.length > FOG_UNDO_MAX) fogUndo.shift();
}

// Undo the last Fog stroke on the presented Scene: restore the snapshot, repaint,
// and persist the restored mask so the Viewer re-syncs to it. Returns whether an
// undo actually happened, so the key handler only swallows Ctrl-Z when it did.
function undoFog() {
  const presented = editingScene();
  const scene = presented?.scene;
  if (!scene?.fog || !dmFog.mask || dmFog.sceneId !== scene.id) return false;
  let entry = null;
  while (fogUndo.length) {
    const candidate = fogUndo.pop();
    if (candidate.sceneId === scene.id && candidate.data.length === dmFog.mask.data.length) {
      entry = candidate;
      break;
    }
  }
  if (!entry) return false;
  dmFog.mask.data.set(entry.data);
  paintDmFogCanvas();
  persistFog(scene.id, presented.campaign); // broadcast the restored mask to the Viewer
  return true;
}

// Ctrl/Cmd-Z undoes the last Fog stroke. Ignored while typing in a field, and it
// only consumes the shortcut when an undo actually fired.
window.addEventListener('keydown', (e) => {
  if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey) return;
  if (e.key !== 'z' && e.key !== 'Z') return;
  const t = e.target;
  if (t && (t.matches?.('input, textarea, select') || t.isContentEditable)) return;
  if (undoFog()) e.preventDefault();
});

// A Fog stroke relayed from another DM window (the server never echoes our own):
// replay it into our live mask so both windows stay in step.
function onRelayedFogStroke(msg) {
  const presented = editingScene();
  if (!presented?.scene.background || msg.id !== presented.scene.id) return;
  if (!dmFog.mask || dmFog.sceneId !== presented.scene.id) return;
  for (const stamp of msg.stamps ?? []) {
    stampFog(dmFog.mask, sceneStampToMask(stamp, presented.scene.background, dmFog.mask));
  }
  if (!fogDrag) paintDmFogCanvas();
}

// --- measurements -----------------------------------------------------------

// The Measure inspector controls: pick the shape or the DM-only/shared choice the
// next draw takes, dismiss one Measurement, or clear them all. View-local, except
// that dismissing or clearing a shared one re-broadcasts the shared set so the
// Viewer drops it too.
inspectorEl.addEventListener('click', (e) => {
  const seg = e.target.closest('[data-measure-set]');
  if (seg && inspectorEl.contains(seg)) {
    // Shape is the active toolbar tool now; the inspector only sets shared vs DM-only.
    measureTool.shared = seg.dataset.value === 'shared';
    renderInspector();
    return;
  }
  // The Select-tool selection panel: toggle THIS Measurement's shared state.
  const sel = e.target.closest('[data-measure-sel]');
  if (sel && inspectorEl.contains(sel)) {
    const m = measurements.find((x) => x.id === selectedMeasureId);
    if (m) {
      m.shared = sel.dataset.value === 'shared';
      broadcastSharedMeasurements(); // the shared set changed either way
      render();
    }
    return;
  }
  // The Select-tool selection panel: delete THIS Measurement.
  const del = e.target.closest('[data-measure-del]');
  if (del) {
    const id = del.dataset.measureDel;
    const removed = measurements.find((m) => m.id === id);
    measurements = measurements.filter((m) => m.id !== id);
    if (selectedMeasureId === id) selectedMeasureId = null;
    if (removed?.shared) broadcastSharedMeasurements();
    render();
    return;
  }
  const dismiss = e.target.closest('[data-measure-dismiss]');
  if (dismiss) {
    const [removed] = measurements.splice(Number(dismiss.dataset.measureDismiss), 1);
    if (removed?.shared) broadcastSharedMeasurements();
    render();
    return;
  }
  if (e.target.closest('[data-measure-clear]')) {
    const hadShared = measurements.some((m) => m.shared);
    measurements = [];
    if (hadShared) broadcastSharedMeasurements();
    render();
  }
});

// The Select-tool selection panel's editable Size and Highlight-grid toggle (both
// change events). Resizing keeps the shape's origin/direction; either edit re-
// broadcasts the shared set if the Measurement is shared, and re-renders.
inspectorEl.addEventListener('change', (e) => {
  const size = e.target.closest('[data-measure-size]');
  if (size) {
    const m = measurements.find((x) => x.id === size.dataset.measureSize);
    const value = Number(size.value);
    if (m && Number.isFinite(value)) {
      setMeasurementSize(m, value, normalizeGrid(editingScene()?.scene.grid));
      if (m.shared) broadcastSharedMeasurements();
      render();
    }
    return;
  }
  const hl = e.target.closest('[data-measure-highlight]');
  if (hl) {
    const m = measurements.find((x) => x.id === hl.dataset.measureHighlight);
    if (m) {
      m.highlight = hl.checked;
      render();
    }
  }
});

// Broadcast the presented Scene's shared Measurements to the Viewer — sent whenever
// the shared set changes (one drawn, dismissed, or cleared). Ephemeral: it never
// touches the store, the server just relays it (like a Fog stroke). DM-only
// Measurements are never included, so they never leave the DM View (spec, story 43).
function broadcastSharedMeasurements() {
  const id = editingSceneId;
  if (!id) return;
  const shared = measurements.filter((m) => m.shared).map((m) => normalizeMeasurement(m));
  sync.send({ type: 'measure/set', id, measurements: shared });
}

// Rebuild just the measure layer in place during a draw — renderStage bows out
// while measureDrag is set, like the other live gestures.
function paintMeasureLayer() {
  const layer = stageEl.querySelector('[data-measure-layer]');
  if (layer) layer.innerHTML = measureItemsSvg();
}

// The Measurement (if any) directly under the pointer. Uses elementsFromPoint so a
// Measurement beneath the Camera frame is still found (the frame paints over it).
function measureAtPoint(clientX, clientY) {
  const g = document
    .elementsFromPoint(clientX, clientY)
    .map((el) => el.closest?.('[data-measure-id]'))
    .find(Boolean);
  const id = g?.dataset.measureId;
  return id ? measurements.find((m) => m.id === id) : null;
}

// Select tool: click a Measurement to select it, drag to move it. Overlays and the
// Camera sit above Measurements, so their own handlers take a click on them; this
// only fires for a Measurement (found via elementsFromPoint so one under the Camera
// still selects). Moving translates its origin and end together.
stageEl.addEventListener('pointerdown', (e) => {
  if (activeTool !== 'select' || isPanGesture(e)) return;
  if (e.target.closest('.overlay-frame, .handle')) return; // overlays/handles win
  const canvas = stageEl.querySelector('.scene-canvas');
  if (!canvas || !stageEl.contains(canvas)) return;
  const scene = editingScene()?.scene;
  if (!scene?.background) return;
  const m = measureAtPoint(e.clientX, e.clientY);
  if (!m) return;

  selectedMeasureId = m.id;
  selectedOverlayId = null;
  const rect = canvas.getBoundingClientRect();
  measureMove = {
    id: m.id,
    scene: scene.background,
    rect,
    startX: e.clientX,
    startY: e.clientY,
    origin: { ...m.origin },
    end: { ...m.end },
  };
  e.preventDefault();
  canvas.setPointerCapture?.(e.pointerId);
  window.addEventListener('pointermove', onMeasureMoveDrag);
  window.addEventListener('pointerup', onMeasureMoveUp, { once: true });
  renderInspector(); // show the selection panel
  paintMeasureLayer(); // highlight the pick
});

function onMeasureMoveDrag(e) {
  const d = measureMove;
  if (!d) return;
  const dx = ((e.clientX - d.startX) / d.rect.width) * d.scene.w;
  const dy = ((e.clientY - d.startY) / d.rect.height) * d.scene.h;
  const m = measurements.find((x) => x.id === d.id);
  if (!m) return;
  m.origin = { x: d.origin.x + dx, y: d.origin.y + dy };
  m.end = { x: d.end.x + dx, y: d.end.y + dy };
  paintMeasureLayer();
}

function onMeasureMoveUp() {
  window.removeEventListener('pointermove', onMeasureMoveDrag);
  const d = measureMove;
  measureMove = null;
  const m = d && measurements.find((x) => x.id === d.id);
  if (m?.shared) broadcastSharedMeasurements(); // moved shape re-broadcasts to the Viewer
  render();
}

// Draw a Measurement: press on the map to set the origin, drag to size it, release
// to commit. The in-progress shape previews live in the measure layer; a commit
// adds it to the list (and, if shared, broadcasts the set). A zero-size draw (a
// click that never moved) commits nothing.
stageEl.addEventListener('pointerdown', (e) => {
  if (!isMeasureTool() || isPanGesture(e)) return;
  if (e.target.closest('.tool-bar')) return; // a click on the floating toolbar isn't a draw
  const canvas = stageEl.querySelector('.scene-canvas');
  if (!canvas || !stageEl.contains(canvas)) return;
  const presented = editingScene();
  const scene = presented?.scene;
  if (!scene?.background) return;

  const rect = canvas.getBoundingClientRect();
  if (e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom) {
    return; // only the map surface draws
  }
  measureDrag = {
    scene: scene.background,
    rect,
    origin: scenePoint(rect, scene.background, e.clientX, e.clientY),
    preview: null,
  };
  e.preventDefault();
  canvas.setPointerCapture?.(e.pointerId);
  window.addEventListener('pointermove', onMeasureMove);
  window.addEventListener('pointerup', onMeasureUp, { once: true });
});

function onMeasureMove(e) {
  if (!measureDrag) return;
  measureDrag.preview = normalizeMeasurement({
    shape: measureTool.shape,
    origin: measureDrag.origin,
    end: scenePoint(measureDrag.rect, measureDrag.scene, e.clientX, e.clientY),
    shared: measureTool.shared,
  });
  paintMeasureLayer();
}

function onMeasureUp() {
  window.removeEventListener('pointermove', onMeasureMove);
  const drag = measureDrag;
  measureDrag = null;
  if (drag?.preview && measurementPixels(drag.preview) > 0) {
    measurements.push({ ...drag.preview, id: crypto.randomUUID() });
    if (drag.preview.shared) broadcastSharedMeasurements();
  }
  render(); // rebuild the stage cleanly now the draw is done
}

// Escape cancels an in-progress draw, dropping the preview without committing.
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && measureDrag) {
    window.removeEventListener('pointermove', onMeasureMove);
    measureDrag = null;
    render();
  }
});

// --- pings -----------------------------------------------------------------

// Drop a Ping: a single click on the map, no drag. The ring appears here and, since
// every Ping is shared (spec, story 58), on the Viewer at the same Scene-Space
// spot, then auto-expires. We append the new ring to the layer in place rather than
// re-rendering, so a second ping doesn't restart the first one's animation.
stageEl.addEventListener('pointerdown', (e) => {
  if (activeTool !== 'ping' || isPanGesture(e)) return;
  if (e.target.closest('.tool-bar')) return; // a click on the floating toolbar isn't a ping drop
  const canvas = stageEl.querySelector('.scene-canvas');
  if (!canvas || !stageEl.contains(canvas)) return;
  const presented = editingScene();
  const scene = presented?.scene;
  if (!scene?.background) return;

  const rect = canvas.getBoundingClientRect();
  if (e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom) {
    return; // only the map surface drops a Ping
  }
  e.preventDefault();
  dropPing(scenePoint(rect, scene.background, e.clientX, e.clientY));
});

// Commit a Ping at a Scene-Space point: keep it locally, broadcast it (the server
// relays it to the Viewer, never persisting it), append its ring to the layer, and
// arm its expiry so it vanishes on both screens after the same couple of seconds.
function dropPing(at) {
  const sceneId = editingSceneId;
  if (!sceneId) return;
  const grid = normalizeGrid(findScene(sceneId)?.scene.grid);
  const ping = normalizePing({ id: crypto.randomUUID(), at, radius: pingTool.radius, color: pingTool.color });
  pings.push(ping);
  pingSceneId = sceneId;
  sync.send({ type: 'ping/drop', id: sceneId, ping });

  const layer = stageEl.querySelector('[data-ping-layer]');
  if (layer) layer.insertAdjacentHTML('beforeend', pingSvg(grid, ping));
  else renderStage(); // no layer yet (e.g. first render race) — build the stage
  pingTimers.set(ping.id, setTimeout(() => expirePing(ping.id), PING_TTL_MS));
}

// A Ping's life is up: forget it and remove just its ring, leaving any others still
// ringing (and their animations) untouched.
function expirePing(id) {
  pingTimers.delete(id);
  pings = pings.filter((p) => p.id !== id);
  stageEl.querySelector(`[data-ping-layer] [data-ping="${id}"]`)?.remove();
}

// --- drag-and-drop reorder -------------------------------------------------

let dragged = null; // { id, container } for the row currently being dragged
const boundContainers = new WeakSet(); // containers that already have drop wiring

// Wire reorder for campaigns (the library scroll is the container) and for
// scenes (each campaign's list is a container). Item rows are recreated on every
// render, so their dragstart handlers are always fresh; container-level drop
// handlers are bound once per element to avoid stacking on the persistent
// library scroll.
function wireDragAndDrop() {
  enableReorder(libraryEl, '.campaign', 'campaign', (id, toIndex) =>
    sync.send({ type: 'campaign/reorder', id, toIndex }),
  );
  for (const list of libraryEl.querySelectorAll('.scene-list')) {
    enableReorder(list, '.scene', 'id', (id, toIndex) =>
      sync.send({ type: 'scene/reorder', id, toIndex }),
    );
  }
}

// `idAttr` is the dataset key holding the row's id ('id' for scenes, 'campaign'
// for campaigns). onDrop(id, toIndex) receives the dragged id and its target
// index among its siblings — exactly the store's reorder semantics.
function enableReorder(container, itemSelector, idAttr, onDrop) {
  const rows = () => [...container.children].filter((el) => el.matches?.(itemSelector));

  for (const el of rows()) {
    el.addEventListener('dragstart', (e) => {
      e.stopPropagation(); // don't also start a drag in the outer campaign scope
      dragged = { id: el.dataset[idAttr], container };
      el.classList.add('dragging');
      e.dataTransfer.effectAllowed = 'move';
    });
    el.addEventListener('dragend', () => {
      el.classList.remove('dragging');
      dragged = null;
    });
  }

  if (boundContainers.has(container)) return;
  boundContainers.add(container);

  container.addEventListener('dragover', (e) => {
    if (!dragged || dragged.container !== container) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'move';
  });

  container.addEventListener('drop', (e) => {
    if (!dragged || dragged.container !== container) return;
    e.preventDefault();
    e.stopPropagation();
    const siblings = rows().filter((el) => !el.classList.contains('dragging'));
    let toIndex = siblings.length;
    for (let i = 0; i < siblings.length; i++) {
      const r = siblings[i].getBoundingClientRect();
      if (e.clientY < r.top + r.height / 2) {
        toIndex = i;
        break;
      }
    }
    onDrop(dragged.id, toIndex);
  });
}
