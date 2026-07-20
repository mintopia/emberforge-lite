// DM View controller. The library is a pure function of server state: every
// action sends a message and the resulting broadcast re-renders the panel, so
// the client never keeps its own copy of the truth (ADR-0002). Only view-local
// concerns (which campaigns are collapsed) live here.

import { connectSync } from './sync.js';
import { panCamera, resizeCamera, defaultCamera, maxCameraWidth } from './camera.js';
import { normalizeGrid, gridPath } from './grid.js';
import { moveOverlay, scaleOverlay, normalizeOverlay } from './overlays.js';

const libraryEl = document.getElementById('library');
const stageEl = document.getElementById('stage');
const inspectorEl = document.getElementById('inspector');
const presentStatusEl = document.getElementById('present-status');
const statusEl = document.getElementById('status');
const statusTextEl = document.getElementById('status-text');

let state = { campaigns: [], presentedSceneId: null, rev: 0 };
const collapsed = new Set(); // campaign ids the DM has folded shut (view-only)
let camDrag = null; // in-flight Camera pan/resize gesture, or null when idle
let gridSliding = false; // a Grid range is mid-drag; hold off rebuilding the panel
let activeTool = 'grid'; // which inspector tool is open: 'grid' | 'overlays'
let selectedOverlayId = null; // the overlay being placed on the stage, or null
let ovDrag = null; // in-flight Overlay move/scale gesture, or null when idle

const sync = connectSync({
  onState(next) {
    state = next;
    render();
  },
  onStatus(link) {
    statusEl.dataset.status = link;
    statusTextEl.textContent =
      link === 'connected' ? 'Connected' : link === 'disconnected' ? 'Reconnecting…' : 'Connecting…';
  },
});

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
  const handles = ['nw', 'ne', 'sw', 'se', 'e', 'w']
    .map((h) => `<span class="handle ${h}" data-handle="${h}"></span>`)
    .join('');
  return `
    <div class="camera" data-camera style="${style}">
      <span class="cam-label">Camera · <span class="mono" data-zoom>${zoomPct(cam, scene)}%</span></span>
      ${handles}
    </div>`;
}

// --- rendering -------------------------------------------------------------

function render() {
  renderPresentStatus();
  renderStage();
  renderInspector();
  renderLibrary();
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
      <path class="grid-lines" d="${gridPath(g, scene.w, scene.h)}" vector-effect="non-scaling-stroke" />
    </svg>`;
}

// The Overlay images layered over the background, in z-order (array order). A
// visible overlay always shows; a hidden one shows only while the Overlays tool
// is open (faded, so the DM can still see and place it) and is otherwise absent,
// exactly as the Viewer treats it. Positioned in % of Scene Space like the Camera.
function overlayLayer(scene, campaign) {
  const editing = activeTool === 'overlays';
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
      const selected = o.id === selectedOverlayId;
      const p = rectPercents(o, scene.background);
      const style = `left:${p.left};top:${p.top};width:${p.width};height:${p.height}`;
      const handles = selected
        ? handleNames.map((h) => `<span class="handle ${h}" data-handle="${h}"></span>`).join('')
        : '';
      return `<div class="overlay-frame${selected ? ' is-selected' : ''}${o.visible ? '' : ' is-hidden'}"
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
  // While the DM is dragging the Camera or an Overlay, the element under the
  // pointer must not be torn down and rebuilt by the echoes of our own live
  // messages — we update it in place instead (see the interaction sections below).
  if (camDrag || ovDrag) return;

  const presented = state.presentedSceneId && findScene(state.presentedSceneId);
  if (!presented) {
    stageEl.innerHTML = `
      <div class="stage-card stage-card--empty">
        <h1 class="stage-title">Nothing presented</h1>
        <p class="hint">Pick a Scene in the library to put it on air. Open the
          Viewer and drag it onto the projector.</p>
      </div>`;
    return;
  }

  const { scene, campaign } = presented;
  if (scene.background) {
    // The whole Scene shows on the DM View at the Scene's own aspect; over it the
    // DM frames a 16:9 Camera rectangle — drag its body to pan, its handles to
    // zoom. The frame is positioned as a percentage of Scene Space so it tracks
    // the map at any display size (spec, stories 24-27). Drop a new image (or use
    // Replace) to swap the background.
    const { file, w, h } = scene.background;
    const cam = scene.camera ?? defaultCamera(scene.background);
    const editingOverlays = activeTool === 'overlays';
    stageEl.innerHTML = `
      <div class="stage-scene">
        <div class="scene-canvas${editingOverlays ? ' is-overlay-edit' : ''}" style="aspect-ratio:${w} / ${h}">
          <img class="stage-bg" src="${bgUrl(campaign.id, scene.id, file)}" alt="Background for ${esc(scene.name)}" draggable="false" />
          ${overlayLayer(scene, campaign)}
          ${gridLayer(scene.grid, scene.background)}
          ${cameraFrame(cam, scene.background)}
          ${editingOverlays ? overlayEditLayer(scene) : ''}
        </div>
        <div class="stage-scene-bar">
          <span class="chip chip--presented">On air</span>
          <span class="stage-scene-name">${esc(scene.name)}</span>
          <span class="stage-dim" title="Scene Space">${w} × ${h} px</span>
          <button class="btn btn--ghost" data-action="replace-bg">Replace background</button>
        </div>
      </div>`;
  } else {
    // No background yet: the stage is the drop target for adding one.
    stageEl.innerHTML = `
      <div class="stage-drop" data-action="pick-bg" role="button" tabindex="0">
        <span class="chip chip--presented">On air</span>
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
          <button class="btn btn--ghost btn--icon" data-action="campaign-rename" data-id="${campaign.id}" title="Rename campaign" aria-label="Rename campaign">✎</button>
          <button class="btn btn--ghost btn--icon" data-action="campaign-delete" data-id="${campaign.id}" title="Delete campaign" aria-label="Delete campaign">🗑</button>
        </span>
      </summary>
      <div class="scene-list" data-campaign="${campaign.id}">
        ${scenes || '<p class="empty empty--scenes">No scenes yet.</p>'}
        <button class="new-scene" data-action="new-scene" data-campaign="${campaign.id}">+ New scene</button>
      </div>
    </details>`;
}

function renderScene(scene, campaign) {
  const presented = scene.id === state.presentedSceneId;
  // The thumbnail previews the Scene's background once it has one.
  const thumbStyle = scene.background
    ? ` style="background-image:url('${bgUrl(campaign.id, scene.id, scene.background.file)}')"`
    : '';
  return `
    <div class="scene${presented ? ' is-presented' : ''}" role="option" aria-selected="${presented}"
         draggable="true" data-id="${scene.id}" data-action="present" tabindex="0">
      <span class="grip" aria-hidden="true">⠿</span>
      <span class="thumb"${thumbStyle}></span>
      <span class="meta"><span class="t">${esc(scene.name)}</span></span>
      ${presented ? '<span class="chip chip--presented">On air</span>' : ''}
      <span class="row-actions">
        <button class="btn btn--ghost btn--icon" data-action="scene-rename" data-id="${scene.id}" title="Rename scene" aria-label="Rename scene">✎</button>
        <button class="btn btn--ghost btn--icon" data-action="scene-duplicate" data-id="${scene.id}" title="Duplicate scene" aria-label="Duplicate scene">⧉</button>
        <button class="btn btn--ghost btn--icon" data-action="scene-delete" data-id="${scene.id}" title="Delete scene" aria-label="Delete scene">🗑</button>
      </span>
    </div>`;
}

// --- grid inspector ---------------------------------------------------------

// The contextual inspector: for this ticket it configures the Presented Scene's
// Grid (spec, stories 17-23). While the DM drags a range we hold off rebuilding
// the panel (gridSliding) so the control under the pointer isn't torn out; every
// other edit rebuilds on the server's echo like the rest of the UI.
function renderInspector() {
  if (gridSliding) return;
  inspectorEl.dataset.tool = activeTool;
  const presented = state.presentedSceneId && findScene(state.presentedSceneId);
  if (!presented) {
    inspectorEl.innerHTML = `${toolTabs()}
      <div class="panel-head"><h2>${activeTool === 'overlays' ? 'Overlays' : 'Grid'}</h2></div>
      <p class="empty">Present a Scene to ${
        activeTool === 'overlays' ? 'layer Overlays on it' : 'configure its Grid'
      }.</p>`;
    return;
  }
  const panel =
    activeTool === 'overlays'
      ? overlaysPanel(presented.scene, presented.campaign)
      : gridControls(normalizeGrid(presented.scene.grid), presented.scene);
  inspectorEl.innerHTML = `${toolTabs()}${panel}`;
}

// The inspector is contextual (DESIGN.md): a two-tab switch chooses which tool it
// configures. This ticket adds Overlays alongside the Grid; later tickets extend
// the row. Purely a view-local choice — it selects a panel, sends nothing.
function toolTabs() {
  const tab = (id, label) =>
    `<button type="button" class="tool-tab${activeTool === id ? ' is-on' : ''}"
       data-tool-tab="${id}" aria-pressed="${activeTool === id}">${label}</button>`;
  return `<div class="tool-tabs" role="group" aria-label="Inspector tool">${tab('grid', 'Grid')}${tab('overlays', 'Overlays')}</div>`;
}

// The Overlays panel: add an image, then manage the layered list — each row toggles
// visibility (live during play), re-orders z, or deletes. The list shows topmost
// first (last in array), matching how they stack on the map.
function overlaysPanel(scene, campaign) {
  const overlays = scene.overlays ?? [];
  const rows = overlays
    .map((raw, i) => overlayRow(normalizeOverlay(raw), i, overlays.length, campaign, scene))
    .reverse()
    .join('');
  return `
    <div class="panel-head"><h2>Overlays</h2></div>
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
  const thumb = `background-image:url('${bgUrl(campaign.id, scene.id, o.file)}')`;
  return `
    <div class="ov-item${selected ? ' is-selected' : ''}${o.visible ? '' : ' is-off'}"
         data-action="overlay-select" data-id="${o.id}" role="button" tabindex="0" aria-pressed="${selected}">
      <span class="th" style="${thumb}"></span>
      <span class="nm">Overlay <span class="z">z ${i + 1}</span></span>
      <span class="ov-actions">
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
// selected one glowing in `tone`. `set` is the grid field each option writes.
function segmented(label, set, tone, options, value) {
  const segs = options
    .map(
      ([val, text]) =>
        `<button type="button" class="seg${val === value ? ' is-on' : ''}"
           data-grid-set="${set}" data-value="${val}" aria-pressed="${val === value}">${text}</button>`,
    )
    .join('');
  return `
    <div class="field">
      <span class="field-label">${label}</span>
      <div class="segmented" data-tone="${tone}" role="group" aria-label="${label}">${segs}</div>
    </div>`;
}

// A labelled range with a live mono readout, in Scene-Space pixels.
function pxRange(id, label, name, value, min, max) {
  return `
    <div class="field">
      <label class="field-label" for="${id}">${label}
        <span class="mono" data-readout="${name}">${Math.round(value)} px</span></label>
      <input id="${id}" type="range" min="${min}" max="${max}" step="1"
             value="${Math.round(value)}" data-grid-range="${name}" />
    </div>`;
}

function gridControls(g, scene) {
  const cell = Math.round(g.cell);
  return `
    <div class="panel-head"><h2>Grid</h2></div>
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
      <div class="field">
        <span class="field-label">Scale</span>
        <div class="field-inline">
          <span class="muted">1 cell =</span>
          <input class="num" type="number" min="1" max="1000" step="1"
                 value="${g.feetPerCell}" data-grid-num="feetPerCell" aria-label="Feet per cell" />
          <span class="muted">ft</span>
        </div>
      </div>
      <label class="field field--row switch-field">
        <span class="field-label">Show Grid on Viewer</span>
        <span class="switch">
          <input type="checkbox"${g.showOnViewer ? ' checked' : ''} data-grid-toggle="showOnViewer" />
          <span class="switch-track"><span class="switch-thumb"></span></span>
        </span>
      </label>
      <p class="hint grid-hint">${
        scene.background
          ? 'Drag the offsets to line the Grid up with the map’s printed cells.'
          : 'Add a background to see the Grid on the map.'
      }</p>
    </div>`;
}

// Send a partial Grid patch for the Presented Scene; the server normalizes,
// persists and (since it is the Presented Scene) mirrors it to the Viewer.
function sendGrid(patch) {
  const id = state.presentedSceneId;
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
  const toggle = e.target.closest('[data-grid-toggle]');
  if (toggle) {
    sendGrid({ [toggle.dataset.gridToggle]: toggle.checked });
    return;
  }
  const range = e.target.closest('[data-grid-range]');
  if (range) {
    // Drag finished: flush the final value and let the panel rebuild again.
    sendGrid({ [range.dataset.gridRange]: Number(range.value) });
    gridSliding = false;
  }
});

// Ranges stream live: update the readout in place, mark the panel as sliding (so
// echoes don't rebuild it under the pointer), and coalesce the send. The stage's
// Grid layer updates from those echoes, so the DM sees the alignment move live.
inspectorEl.addEventListener('input', (e) => {
  const range = e.target.closest('[data-grid-range]');
  if (!range) return;
  gridSliding = true;
  const name = range.dataset.gridRange;
  const readout = inspectorEl.querySelector(`[data-readout="${name}"]`);
  if (readout) readout.textContent = `${Math.round(Number(range.value))} px`;
  scheduleGrid({ [name]: Number(range.value) });
});

// --- overlays inspector -----------------------------------------------------

function sendOverlay(message) {
  const id = state.presentedSceneId;
  if (id) sync.send({ ...message, id });
}

// The tool tabs and the overlay list actions. Kept separate from the grid
// handlers above so each tool's wiring stays self-contained.
inspectorEl.addEventListener('click', (e) => {
  const tab = e.target.closest('[data-tool-tab]');
  if (tab) {
    if (activeTool !== tab.dataset.toolTab) {
      activeTool = tab.dataset.toolTab;
      if (activeTool !== 'overlays') selectedOverlayId = null;
      render();
    }
    return;
  }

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

// --- interaction -----------------------------------------------------------

// One delegated click handler for the whole library. Buttons carry a
// data-action; a click on a scene row (but not its buttons) presents it.
libraryEl.addEventListener('click', (e) => {
  const actionEl = e.target.closest('[data-action]');
  if (!actionEl || !libraryEl.contains(actionEl)) return;
  const { action, id, campaign } = actionEl.dataset;

  switch (action) {
    case 'present':
      sync.send({ type: 'present', sceneId: id });
      break;
    case 'new-scene': {
      const name = prompt('New scene name:', 'Untitled scene');
      if (name) sync.send({ type: 'scene/create', campaignId: campaign, name });
      break;
    }
    case 'scene-rename': {
      e.stopPropagation();
      const current = findScene(id)?.scene.name ?? '';
      const name = prompt('Rename scene:', current);
      if (name) sync.send({ type: 'scene/rename', id, name });
      break;
    }
    case 'scene-duplicate':
      e.stopPropagation();
      sync.send({ type: 'scene/duplicate', id });
      break;
    case 'scene-delete': {
      e.stopPropagation();
      const scene = findScene(id)?.scene;
      if (scene && confirm(`Delete scene “${scene.name}”?`)) sync.send({ type: 'scene/delete', id });
      break;
    }
    case 'campaign-rename': {
      const c = state.campaigns.find((x) => x.id === id);
      const name = prompt('Rename campaign:', c?.name ?? '');
      if (name) sync.send({ type: 'campaign/rename', id, name });
      break;
    }
    case 'campaign-delete': {
      const c = state.campaigns.find((x) => x.id === id);
      if (c && confirm(`Delete campaign “${c.name}” and its ${c.scenes.length} scene(s)?`))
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

document.querySelector('[data-action="new-campaign"]').addEventListener('click', () => {
  const name = prompt('New campaign name:', 'Untitled campaign');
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
  if (file) uploadBackground(state.presentedSceneId, file);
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
  if (file) uploadOverlay(state.presentedSceneId, file);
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

// Clicking the empty-stage drop zone or the Replace button opens the picker.
stageEl.addEventListener('click', (e) => {
  if (e.target.closest('[data-action="pick-bg"], [data-action="replace-bg"]')) filePicker.click();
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
  if (!state.presentedSceneId || !draggingFiles(e)) return;
  e.preventDefault();
  stageEl.classList.add('is-drop');
});
stageEl.addEventListener('dragleave', (e) => {
  if (e.target === stageEl || !stageEl.contains(e.relatedTarget)) stageEl.classList.remove('is-drop');
});
stageEl.addEventListener('drop', (e) => {
  if (!state.presentedSceneId || !draggingFiles(e)) return;
  e.preventDefault();
  stageEl.classList.remove('is-drop');
  const file = e.dataTransfer.files[0];
  if (!file) return;
  // With the Overlays tool open on a Scene that already has a background, a drop
  // adds an Overlay; otherwise it sets/replaces the background.
  const scene = findScene(state.presentedSceneId)?.scene;
  if (activeTool === 'overlays' && scene?.background) uploadOverlay(state.presentedSceneId, file);
  else uploadBackground(state.presentedSceneId, file);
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
  const cameraEl = e.target.closest('.camera');
  if (!cameraEl || !stageEl.contains(cameraEl)) return;
  const presented = state.presentedSceneId && findScene(state.presentedSceneId);
  if (!presented?.scene.background) return;

  const handle = e.target.closest('.handle')?.dataset.handle ?? null;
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
  if (activeTool !== 'overlays') return;
  const frameEl = e.target.closest('.overlay-frame');
  if (!frameEl || !stageEl.contains(frameEl)) return;
  const presented = state.presentedSceneId && findScene(state.presentedSceneId);
  const scene = presented?.scene;
  if (!scene?.background) return;
  const overlayId = frameEl.dataset.overlay;
  const ov = (scene.overlays ?? []).map(normalizeOverlay).find((o) => o.id === overlayId);
  if (!ov) return;

  // A handle is only present on the already-selected overlay; clicking any other
  // overlay first selects it (which rebuilds the frame with handles), then this
  // same gesture moves it. Re-find the live frame/image after any rebuild.
  const handle = e.target.closest('.handle')?.dataset.handle ?? null;
  if (selectedOverlayId !== overlayId) {
    selectedOverlayId = overlayId;
    renderStage();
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
