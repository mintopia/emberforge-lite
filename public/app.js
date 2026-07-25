// DM View controller. The library is a pure function of server state: every
// action sends a message and the resulting broadcast re-renders the panel, so
// the client never keeps its own copy of the truth (ADR-0002). Only view-local
// concerns (which Campaign is active, which Scene is open) live here.

import { connectSync } from './sync.js';
import { startProgress, uploadWithProgress, downloadWithProgress } from './progress.js';
import { filterDropFiles, dropRoute, rejectionMessage } from './drop-image.js';
import { panCamera, resizeCamera, rotateCamera, defaultCamera, maxCameraWidth, viewerTopEdge } from './camera.js';
import { normalizeGrid, gridPath, feetToPixels, pixelsToFeet, snapPointToGrid, snapPointToCell, snapLengthToGrid, snapActive, nudgeStep, UNITS } from './grid.js';
import { moveOverlay, scaleOverlay } from './overlays.js';
import { isFogLayer, objectListRows, objectListDropTarget, flattenResolved } from './objects.js';
import { partitionForLighting, lightingIdle, normalizeLight, normalizeLighting, lightRadiusPixels, lightEmits, lightAnimates, LIGHT_ANIMATIONS, LIGHT_PRESETS } from './light.js';
import { paintIllumination, LIGHT_DM_STYLE } from './light-canvas.js';
import {
  normalizeEffect,
  effectAnimates,
  effectShows,
  effectBounds,
  translateEffectShape,
  resizeEffectRect,
  POLYGON_MIN_POINTS,
  EFFECT_KINDS,
  EFFECT_KIND_LABELS,
  effectColorForKind,
} from './effect.js';
import { paintEffect } from './effect-canvas.js';
import { groupBounds, marqueeHits, snapAngleDeg, rangeBetween } from './selection.js';
import { copyPayload, pastePayload } from './clipboard.js';
import { sceneStampToMask, stampFog, stampVisionReveal, DEFAULT_HARDNESS } from './fog.js';
import { loadFogMask, drawFogMask, fogMaskToPngBlob, FOG_DM_STYLE, FOG_DM_VISION_STYLE } from './fog-canvas.js';
import { maskDiff, applyMaskDiff, fogStrokeLabel } from './fog-undo.js';
import { needsVisionSnapshot, touchesVision, withMaskRestore } from './vision-undo.js';
import { visibilityBuffer } from './vision-canvas.js';
import { AMBIENT_LIT_THRESHOLD, darkvisionRegions } from './vision.js';
import {
  normalizeMeasurement,
  measurementFeet,
  measurementSvg,
  measurementPixels,
  measurementCellsSvg,
  measurementAnchors,
  normalizeRotation,
  rotateAboutDeg,
  squareLocalRect,
} from './measure.js';
import { normalizePing, pingSvg, PING_TTL_MS, PING_RING_FEET, DEFAULT_PING_COLOR } from './ping.js';
import { normalizeText, textRect, textSvg, resizeText, textFontFamily, TEXT_FONTS, TEXT_LINE_HEIGHT } from './text.js';
import {
  normalizeDrawing,
  drawingRect,
  drawingSvg,
  simplifyStroke,
  translateDrawing,
  resizeDrawing,
  DEFAULT_DRAWING_COLOR,
} from './drawing.js';
import {
  wallSvg,
  wallSegments,
  blockingSegments,
  nearestOpenEnd,
  nearestWallVertex,
  fuseDraw,
  normalizeWall,
  wallPathD,
  wallHitSegment,
  insertWallVertex,
  removeWallVertex,
  moveWallVertex,
  removeWallSegment,
  traceRemoveLast,
  splitTrace,
  WALL_MIN_OPEN,
  WALL_MIN_CLOSED,
} from './wall.js';
import { normalizeDoor, doorSvg, segmentToDoorPlan } from './door.js';
import { normalizeToken, tokenSvg, lightEmitters, TOKEN_VISION_PRESETS, DEFAULT_TOKEN_COLOR } from './token.js';
import { filterObjectListRows, FILTERABLE_TYPES } from './typeFilter.js';
import { toolbarItems, variantMenuKey } from './toolbarVariants.js';
import { parseHash, formatHash, routeTargetScene } from './hashRoute.js';
import {
  resolveActive,
  reconcileActive,
  presentStopForLeave,
  pendingStopApplies,
  activationForTarget,
} from './activeCampaignState.js';
import {
  selectLevelSticky,
  levelCount,
  tilesInRect,
  tileRenderRect,
  backgroundThumbnailTile,
} from './tile-geometry.js';
import { loadSceneViewState, saveSceneViewState, pruneViewState } from './sceneViewState.js';
import { loadRememberedActive, saveRememberedActive, pruneRememberedActive } from './activeCampaignStore.js';
import {
  createUndoHistory,
  createStalenessGuard,
  sceneEditSignature,
  isSceneEdit,
  undoHotkey,
  isTextEntry,
} from './undo.js';
import { inverseFor, createdEntry, mergeEntries, isCreate, coalesceKey } from './object-undo.js';
import { sceneSettingInverse, sceneCoalesceKey, isSceneSetting } from './scene-undo.js';

const libraryEl = document.getElementById('library');
const campaignBridgeEl = document.getElementById('campaign-bridge');
const stageEl = document.getElementById('stage');
const toolbarEl = document.getElementById('toolbar');
const inspectorEl = document.getElementById('inspector');
const presentStatusEl = document.getElementById('present-status');
const statusEl = document.getElementById('status');
const statusTextEl = document.getElementById('status-text');
const connBanner = document.getElementById('conn-banner');
const confirmModal = document.getElementById('confirm-modal');
const promptModal = document.getElementById('prompt-modal');
const importModal = document.getElementById('import-modal');

let state = { campaigns: [], presentedSceneId: null, rev: 0 };

// The one Campaign the DM View currently has open — the Active Campaign (ADR-0018).
// DM-View-local state, the same never-synced class as editingSceneId (ADR-0012):
// never written to a Scene document, never sent to the server, held per window.
// null is the Landing state (no Campaign open). It is NOT derived from
// editingSceneId, because a freshly created or empty Campaign must be active with
// no Scene open. The sidebar shows only this Campaign; every other Campaign is
// reached through the app menu / Landing (later slices).
let activeCampaignId = null;

// The Scene the DM is looking at / editing in the DM View. This is deliberately
// separate from state.presentedSceneId (what's On Air): switching Scenes in the
// library only opens one for editing — a distinct "Put on air" presents it.
// Constrained to belong to the Active Campaign or be null (reconcileActive).
let editingSceneId = null;

// Boot resolution (resolveActive) runs exactly ONCE, gated by this flag rather
// than "editingSceneId === null" — Landing and empty Campaigns legitimately have
// no Scene, and a later state echo must not re-run boot and undo an intentional
// Close (ADR-0018).
let bootResolved = false;

// The DM socket's link state, mirrored from onStatus (connectSync). The invariant's
// leave-stops-Present is a real send, and sync.send drops silently unless the socket
// is OPEN (sync.js) — so a Viewer-blanking leave is only finalized while 'connected'
// (ADR-0018 §3.8). 'connecting'/'disconnected' both mean the stop can't be delivered.
let linkStatus = 'connecting';

// A pending present-stop, `{ staleSceneId }` or null (ADR-0018 §3.8). When leaving a
// Campaign stops its presentation, the stop is best-effort — it can drop while the
// DM socket reconnects — so we track the stale Scene id and re-assert the stop on
// each snapshot / reconnect while the server still reports it presented, clearing it
// the moment the Presented Scene is no longer the stale one (cleared, or another
// window presented something else — pendingStopApplies), never only on null.
let pendingPresentStop = null;

// The Campaign a create/import is waiting to activate (ADR-0018 §3.9), or null.
// Creating or importing a Campaign makes it the Active Campaign, but activating an id
// the current library doesn't yet hold would be bounced to Landing by reconcileActive
// — and the state broadcast can arrive before OR after the create/import response. So
// we check-then-pend: activate now if the id is already present, else stash it here and
// activate on the first snapshot that includes it (resolvePendingActivation). Cleared
// on that activation, and on a `campaign/create-rejected` echo for the same id.
let pendingActivationCampaignId = null;

// The DM's local pan/zoom of the stage — a pure view transform on the map, wholly
// independent of the Camera (which frames the Viewer). Reset on Scene change.
const view = { zoom: 1, panX: 0, panY: 0 };
const ZOOM_MIN = 0.2;
const ZOOM_MAX = 8;
let spaceDown = false; // Space held → left-drag pans the stage (also middle-drag)
let panDrag = null; // in-flight stage pan gesture, or null when idle

// Locks (the Camera frame and individual Objects the DM has pinned so they can't
// be dragged or resized) are Scene state now — persisted on the server, so they
// survive reloads and hold across every DM window. Read them off the edited Scene.
function cameraLockedNow() {
  return editingScene()?.scene.cameraLocked === true;
}

// A Scene's content stack (ADR-0007): the ordered objects[] array, and the two
// per-type slices most of the UI works over. The server normalises every Object
// on write and migrates on load, so these read the state as-is.
function sceneObjects(scene) {
  return scene?.objects ?? [];
}
// The render / hit-test / lighting view of the stack (ADR-0011): every Group is
// dissolved into its members, each carrying its effective (group-resolved)
// axes, so paint and pick sites never see a Group and never read a member's
// flags raw. The list, selection and edit code keep reading the raw stack via
// sceneObjects; everything that draws or hit-tests reads through here. The
// per-type slices below all derive from it, so a grouped Light emits, a grouped
// Wall blocks, and a hidden Group silences both — with no per-site change.
function renderObjects(scene) {
  return flattenResolved(sceneObjects(scene));
}
function sceneOverlays(scene) {
  return renderObjects(scene).filter((o) => o.type === 'overlay');
}
function sceneMeasurements(scene) {
  return renderObjects(scene).filter((o) => o.type === 'measurement');
}
function sceneTexts(scene) {
  return renderObjects(scene).filter((o) => o.type === 'text');
}
function sceneDrawings(scene) {
  return renderObjects(scene).filter((o) => o.type === 'drawing');
}
function sceneLights(scene) {
  return renderObjects(scene).filter((o) => o.type === 'light');
}
function sceneEffects(scene) {
  return renderObjects(scene).filter((o) => o.type === 'effect');
}
// Every emitting light the illumination buffer paints (light-canvas.js): the
// placed Lights plus each Token's embedded light folded in at the Token
// (token.js lightEmitters), which is what makes a Token's torch illuminate both
// views though a Token has no Shared axis (ADR-0013). The marker layers and
// select handlers still read sceneLights / sceneTokens — this feeds the buffer.
function sceneEmitters(scene) {
  return lightEmitters(renderObjects(scene));
}
function sceneTokens(scene) {
  return renderObjects(scene).filter((o) => o.type === 'token');
}
function sceneWalls(scene) {
  return renderObjects(scene).filter((o) => o.type === 'wall');
}
function sceneDoors(scene) {
  return renderObjects(scene).filter((o) => o.type === 'door');
}
// The raw stack's own entry for an id — the Group itself, or a top-level Object.
// Edit and selection code that owns a specific Object's flags reads this. A
// grouped member is not a top-level entry, so callers that must reach into
// groups use findAnyObject.
function findObject(id) {
  return sceneObjects(editingScene()?.scene).find((o) => o.id === id);
}
// An Object anywhere in the stack, group members included — the raw entry, not
// a resolved copy. Used where a click can land on a grouped member (its own
// row, the map pick) and the edit needs the member's own flags.
function findAnyObject(id) {
  const stack = sceneObjects(editingScene()?.scene);
  for (const o of stack) {
    if (o.id === id) return o;
    if (o.type === 'group') {
      const child = (o.children ?? []).find((c) => c.id === id);
      if (child) return child;
    }
  }
  return undefined;
}
// The Group that owns a member id, or null when the id is a top-level Object.
function groupOf(id) {
  const stack = sceneObjects(editingScene()?.scene);
  return stack.find((o) => o.type === 'group' && (o.children ?? []).some((c) => c.id === id)) ?? null;
}
// The render-view entry for an id — a member with its effective (group-resolved)
// axes, or a top-level Object. The map-pick path reads this so a click on a
// grouped member picks the member directly (the OBS model, ADR-0011) while a
// locked Group still reads through as locked.
function resolvedObject(id) {
  return renderObjects(editingScene()?.scene).find((o) => !isFogLayer(o) && o.id === id);
}
function objectLocked(id) {
  return findAnyObject(id)?.locked === true;
}
// The unified selection's little vocabulary. Selection and the Camera pick are
// exclusive: touching one drops the other, so the context section and handles
// always describe exactly one thing.
function clearSelection() {
  selection.clear();
  cameraSelected = false;
  selectedGroupId = null;
  selectionAnchor = null;
}
function selectOnly(id) {
  selection.clear();
  selection.add(id);
  cameraSelected = false;
  selectedGroupId = null;
  selectionAnchor = id;
}
function toggleSelected(id) {
  if (!selection.delete(id)) selection.add(id);
  cameraSelected = false;
  selectedGroupId = null;
  selectionAnchor = id;
}
// The picked Objects in stack order — the working set every group action runs over.
function selectedObjects() {
  // The picked set reads the render view (ADR-0011): a grouped member picked on
  // the map is a real selection, carrying its effective (group-resolved) axes so
  // a member of a locked Group reads locked and its handles stay inert. The
  // Group entry itself never joins the selection — its list row picks it into
  // selectedGroupId instead.
  return renderObjects(editingScene()?.scene).filter((o) => !isFogLayer(o) && selection.has(o.id));
}
// The Objects a move or nudge slides (ticket 06). Usually the plain selection,
// but a Group picked by its row moves as one unit (the OBS model, ADR-0011):
// its members — in their resolved, group-imposed form — become the move set, so
// dragging any member on the map or nudging with the arrows slides the whole
// Group. Kept apart from selectedObjects() so a Group pick never grows resize
// handles or an inspector body for a single member: it is a move unit, not a
// single selection. Selection and selectedGroupId are exclusive, so exactly one
// branch feeds this.
function moveTargets() {
  if (selectedGroupId) {
    const members = new Set(groupMemberIds(selectedGroupId));
    return renderObjects(editingScene()?.scene).filter((o) => members.has(o.id));
  }
  return selectedObjects();
}
// The ids of a Group's members, or an empty array when the id names no Group.
function groupMemberIds(id) {
  const g = findObject(id);
  return g?.type === 'group' ? (g.children ?? []).map((c) => c.id) : [];
}
// The one picked Object when the selection is exactly one — the gate for resize
// handles, endpoint grips and the rotation grabber (single-object only).
function singleSelected() {
  const picked = selectedObjects();
  return picked.length === 1 ? picked[0] : null;
}
// True when any picked Object is a Light. A selected Light makes the DM View
// render the Scene's real lighting (fix 06/2026-07-22) so the DM can judge the
// light it's aiming — a transient, never-persisted override on top of the
// Apply Lighting toggle.
function lightSelected() {
  return selectedObjects().some((o) => o.type === 'light');
}
// Does the DM View render the Scene's real lighting right now? Two triggers:
// the persisted Apply Lighting toggle (`lightPreview`, the ADR-0012 bit, still
// named that in storage), OR a Light being selected. Off means uniform white
// light — no lighting computation — with Fog still shown semi-transparent, so
// the DM sees the whole map plus where fog lies. On means today's full-strength
// render (what the old "Darkness" preview did). The Viewer is never governed by
// this — it is always honestly dark.
function lightingApplied() {
  return lightPreview || lightSelected();
}
// Drop ids that no longer exist (an Object deleted from another window, or a
// Scene switch) so a stale selection can't outline nothing.
function pruneSelection() {
  // Grouped members are live too (they're picked directly on the map), so the
  // liveness check reads the render view, which includes them.
  const live = new Set(renderObjects(editingScene()?.scene).map((o) => o.id));
  for (const id of selection) if (!live.has(id)) selection.delete(id);
  // A Group Ungrouped or deleted from another window drops the Group pick too —
  // its id is top-level, so it's checked against the raw stack.
  const topLevel = new Set(sceneObjects(editingScene()?.scene).map((o) => o.id));
  if (selectedGroupId && !topLevel.has(selectedGroupId)) selectedGroupId = null;
  // A vanished anchor can't originate a range — drop it so the next shift-click
  // falls back to a plain pick instead of ranging from a dead id.
  if (selectionAnchor && !live.has(selectionAnchor)) selectionAnchor = null;
}
// A Measurement shape id as its display name ('ruler' → 'Ruler') — shape ids
// double as the measure tools' ids, so this serves both.
function shapeLabel(shape) {
  return shape[0].toUpperCase() + shape.slice(1);
}
// An Object's display name: the DM's own label when one is set (click the name
// on its list row to edit it), else the type's derived default — a Text is
// named by its words (the vector-tool idiom), clipped to fit. Shared by the
// list rows and the selection panels' headers, so a renamed Object reads the
// same everywhere.
function objectDisplayName(o) {
  if (o.name) return o.name;
  if (o.type === 'overlay') return 'Overlay';
  if (o.type === 'text') {
    const words = o.text.length > 18 ? `${o.text.slice(0, 18)}…` : o.text;
    return words || 'Text';
  }
  if (o.type === 'drawing') return 'Drawing';
  if (o.type === 'light') return 'Light';
  if (o.type === 'effect') return 'Effect';
  if (o.type === 'wall') return 'Wall';
  if (o.type === 'door') return 'Door';
  if (o.type === 'token') return 'Token';
  if (o.type === 'group') return 'Group';
  return shapeLabel(o.shape);
}

let libraryCollapsed = false; // the Campaign/Scene rail folded away for more stage
let camDrag = null; // in-flight Camera pan/resize gesture, or null when idle
let gridSliding = false; // a Grid range is mid-drag; hold off rebuilding the panel
// The active toolbar tool — it drives both how a pointer acts on the map and which
// context section the inspector shows. 'config' is a settings mode (no canvas
// gesture) that gates the scene-settings panels (Background, Grid, Camera);
// 'select' is the neutral pointer that picks/moves Objects and the Camera; the
// rest are the Fog / Measure / Ping map gestures. Opening a Scene lands on Select
// (see openForEditing).
let activeTool = 'select';
// The open toolbar variant-dropdown (issue #97, ADR-0020), or null when none is
// up: `{ group, focusId }` — which tool family's dropdown is open, and the id of
// the variant its keyboard focus currently rests on. View-local, like activeTool;
// reset whenever the toolbar is hidden or a variant is chosen. The swatch-popover
// idiom, applied to the toolbar.
let openToolMenu = null;
// The Camera row's eye: hide the DM-stage frame while composing (view-local — the
// Viewer's crop is untouched; this is DM chrome, not Scene state).
let cameraHidden = false;
// The Camera picked as the current selection (view-local): grabbing the frame on
// the canvas or clicking its list row. Shows the frame's resize handles and
// highlights the pinned row; mutually exclusive with any Object selection.
let cameraSelected = false;
// The Group picked as the current selection (view-local): its list row grabs the
// Group as one unit (the OBS model, ADR-0011) — the map never picks a Group.
// Shows the Group panel (rename + the three override toggles, Ungroup, Delete);
// mutually exclusive with an Object or Camera pick, so exactly one thing is
// described at a time.
let selectedGroupId = null;
// The object-list accordion's fold, restored across the inspector's re-renders.
let objectListOpen = true;
// The Groups collapsed in the object list (view-local): a Set of Group ids whose
// children rows are folded away. Collapse is view state, not Scene state
// (ADR-0011); ticket 08 persists this per scene to localStorage by reassigning
// the Set around this one variable, the activeTypeFilters idiom.
let collapsedGroups = new Set();
// The active type-filter toggles (ticket 04): a Set of type strings the DM has
// lit. Empty = show everything. Ticket 08 persists this to localStorage: edit
// here (load/save around this one variable) without touching the filter logic.
let activeTypeFilters = new Set();
// The unified selection (ticket 03): the ids of the picked Objects. One id is
// the classic single pick; several (shift-click, marquee) act as a group —
// moved, deleted and re-flagged together, with resize gated to a single pick.
// Mutually exclusive with cameraSelected (the Camera isn't in the stack and
// can't join a group).
const selection = new Set();
// The anchor for shift-range picks (ticket 03): the id of the last row picked by
// a plain or cmd/ctrl click. A shift-click selects the contiguous run of Object
// rows from this anchor to the clicked row (standard list-box range behaviour).
// A range pick leaves the anchor put, so shifting the other end re-picks from the
// same origin; null when nothing anchors a range yet.
let selectionAnchor = null;
// The internal copy/paste clipboard (ticket 03): the last copied payload, held
// in memory only — no navigator.clipboard, lost on reload, shared across every
// Scene this window edits. `lastPointer` tracks the cursor's screen point so a
// paste can anchor on the map under it (else the DM View's visible centre).
let clipboard = null;
let lastPointer = null;
let objDrag = null; // in-flight group move / single-overlay scale, or null when idle
let marquee = null; // in-flight marquee drag on empty canvas, or null when idle
let rotDrag = null; // in-flight rotation-grabber drag, or null when idle
let measureMove = null; // in-flight Measurement move/grip drag (Select tool), or null when idle
// Measurements are persisted Objects in the Scene's stack now (ADR-0007) — the
// server owns the list like everything else. Only the draw/move gestures live
// here. `measureTool` is the view-local choice — shape, and DM-only vs shared —
// the next drawn Measurement takes.
const measureTool = { shape: 'ruler', shared: false };
let measureDrag = null; // in-flight draw gesture, or null when idle
// The Text tool's view-local settings — the formatting (font, fill, outline,
// size, alignment, bold) and default box width the next created Text takes.
// normalizeText({}) seeds every field with the core's defaults; the panel and
// each committed choice keep it current ("the next Text inherits the last
// look"). Only the formatting slice is ever read — the positional fields are
// per-Text.
const textTool = normalizeText({});
let textDrag = null; // in-flight drag-to-create box (Text tool), or null when idle
let textEdit = null; // the live inline Text editor session, or null when idle
// The Drawing tool's view-local settings — the stroke colour and Scene-Space
// thickness the next stroke takes (normalizeDrawing({}) seeds the core's
// defaults, the textTool idiom) — and the current drawing pass: every stroke
// joins the pass's Drawing Object until the DM switches tool or changes
// colour/thickness, which nulls the pass so the next stroke starts a fresh
// Drawing (ticket 05). The pass carries its own client-minted id and stroke
// run, so a quick second stroke can join before the first's echo arrives.
const drawTool = normalizeDrawing({});
let drawPass = null; // { id, strokes, seen } — the open pass, or null → new pass
let drawDrag = null; // in-flight freehand stroke, or null when idle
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
// The Light tool's view-local settings — the emission (colour, intensity,
// radius, falloff, flicker, animation, speed) the next placed Light takes
// (normalizeLight({}) seeds the core's defaults, the textTool idiom). Only the
// emission slice is read — x/y come from the placing click, and Lit/Shared are
// birth defaults (ADR-0009).
const lightTool = normalizeLight({});
let lightDrag = null; // in-flight Light marker move / radius-ring drag, or null when idle
// The Effect tool's view-local settings the next placed Effect Region takes
// (kind, colour, feather, density/speed) — normalizeEffect({}) seeds the core's
// defaults, the lightTool idiom. The shape comes from the placing press-drag;
// the common axes are birth defaults (born Shared, ADR-0019).
const effectTool = normalizeEffect({});
// The Effect tool's current shape variant (issue #100 / #101): the last-picked
// shape tool id, mirrored on every tool switch like measureTool.shape, so the
// family button and the placed region's shape never disagree. 'effect' = circle,
// 'effect-rect' = rectangle, 'effect-poly' = polygon.
let effectShapeTool = 'effect';
let effectPlace = null; // in-flight circle/rect Effect placement drag, or null when idle
let effectDrag = null; // in-flight Effect body move / rim-grip resize drag, or null when idle
let effectTrace = null; // { sceneId, points } while a polygon Effect is being traced (#100), or null
let effectTraceHover = null; // { p, closing } — the resolved cursor for the trace preview
let wallEdit = null; // in-flight Wall vertex/body gesture (ticket 04), or null when idle
// The Token tool's view-local settings the next placed Token takes (label,
// chip colour, embedded light None-or-slice, darkvision) — normalizeToken({})
// seeds the core's defaults, the lightTool idiom. x/y come from the placing
// click; the common axes are birth defaults (ADR-0013).
const tokenTool = normalizeToken({});
let tokenDrag = null; // in-flight Token chip drag, or null when idle
let tokenLabelEdit = null; // the open transient label editor { id, mode }, or null
// A fixed row of good default colours for every swatch picker. The DM's own
// saved colours live in server state (state.customColors) and persist across
// reloads — one shared palette, whichever tool saves into it. `activeSwatch`
// is the saved colour currently open in the HSL popover ({ consumer, index }),
// or null when no popover is up.
const PALETTE = ['#48c4f2', '#ff5b5b', '#ffb020', '#43d17a', '#b072ff', '#ff74bd', '#ffffff', '#000000', '#93a1b5'];
let activeSwatch = null;
// The Fog brush and the DM's live copy of the presented Scene's mask. The mask is
// the DM's working truth while editing this Scene; it loads from the saved PNG on
// scene switch and is repainted in place as the DM paints (see the fog section).
const fogBrush = { mode: 'reveal', size: 90, hardness: DEFAULT_HARDNESS }; // size in Scene px radius
let dmFog = { sceneId: null, mask: null }; // the loaded mask for the presented Scene
// View-local lighting preview: true shows the Scene's honest darkness (no DM
// floor) — the "see it as the players will" toggle. Never persisted or synced
// (ADR-0009); the control lands with the Ambient Light panel (ticket 03).
let lightPreview = false;
// View-local Fog display (fix 06, 2026-07-22 — replaces the old Work Light):
// true shows the Fog layer's cool tint on this view, false hides it so the DM
// preps against the bare map. Fog display and Apply Lighting are the two
// independent DM-View knobs: Fog off + lighting off is the old "work light"
// look (flat white, no fog); either can be on or off freely. Persisted per
// scene (ADR-0012) and defaulting on — the DM usually wants to see where fog
// lies. Never synced: the Viewer always renders fog solid black. The Fog tool
// peeks the layer through while active (CSS) so the DM never paints into an
// invisible layer. (The persisted key stays `fog` — see sceneViewState.js — but
// the live field is `fogDisplay` to sit beside its `fogDisplayEl` button and the
// compound-named sibling knobs.)
let fogDisplay = true;
// View-local wall lines (ticket 07): false hides every Wall and Door line,
// marker and grip on this view — the finished dungeon as atmosphere, orange
// chrome gone. Occlusion is untouched (walls block light either way, and the
// Viewer never showed lines at all); never persisted or synced, the darkness-
// preview rule. The Wall and Door tools force lines back on while active —
// editing invisible geometry is a trap — and leaving the tool restores this
// choice (wallLinesShown() is the one place that arbitration lives).
let wallLines = true;
// View-local snap size: the lattice snapped drags land on, as a fraction of a
// grid cell (status-bar choice; ½ is the historic default, ¼ and ⅛ serve
// fiddly wall tracing). Square grids only — hex snap stays centres.
let snapFraction = 0.5;
// Snap-to-Grid mode (status-bar toggle, ticket 01): flips the *default* of
// every snappable gesture. Off (the historic feel) means a gesture snaps only
// while Shift is held; on means it snaps by default and Shift releases it.
// Default off for a fresh view; remembered per scene comes with ticket 08.
let snapMode = false;
// The one gate every snappable gesture funnels through — move, resize, rotate
// 45°, Wall/Door vertex placement, and the nudge (ticket 02, which reads
// snapMode straight). `shouldSnap(e)` and `snapActive` are the single source
// of truth so the two never disagree.
function shouldSnap(e) {
  return snapActive(snapMode, e.shiftKey);
}

// --- per-scene remembered view state (ticket 08, ADR-0012) -----------------
// All the DM-View chrome above (fogDisplay, lightPreview, wallLines, snapMode,
// snapFraction, the `view` pan/zoom, collapsedGroups, activeTypeFilters) is
// remembered per Scene in localStorage, keyed by scene id — never synced, never
// written into the scene document. The pure serialize/deserialize + versioned
// store lives in sceneViewState.js; this file owns the live fields and the
// restore/save wiring. Access localStorage through a captured handle so a
// private-mode SecurityError at boot degrades to "not remembered" rather than a
// blank app; sceneViewState guards each call too, so null is safe.
const viewStore = (() => {
  try {
    return window.localStorage ?? null;
  } catch {
    return null;
  }
})();

// Snapshot the live fields into the shape sceneViewState serializes. One place
// so restore and save can never disagree about which fields are remembered.
function liveViewState() {
  return { fog: fogDisplay, lightPreview, wallLines, snapMode, snapFraction, view, collapsedGroups, activeTypeFilters };
}

// Write the current view state through for the Scene on the stage. Cheap (one
// small JSON blob) and idempotent, so callers fire it on every toggle without
// coalescing. No-op with no Scene open.
function saveViewState() {
  if (editingSceneId) saveSceneViewState(viewStore, editingSceneId, liveViewState());
}

// Pan/zoom fires far too often to write on every frame; coalesce a burst of
// wheel/drag ticks into one write a beat after motion stops.
let viewStateSaveTimer = null;
function scheduleSaveViewState() {
  if (viewStateSaveTimer) clearTimeout(viewStateSaveTimer);
  viewStateSaveTimer = setTimeout(() => {
    viewStateSaveTimer = null;
    saveViewState();
  }, 250);
}

// Restore the remembered chrome for the Scene now on the stage into the live
// fields. Called by every entry point that changes editingSceneId, AFTER its
// resetView() (which sets a fresh pan/zoom) so the remembered pan/zoom wins.
// Defaults (a fresh view) come back when nothing is stored, so this is safe to
// call unconditionally. The caller renders next, so the restored fields paint
// on the coming stage/statusbar pass — no repaint here.
function restoreViewState() {
  const s = loadSceneViewState(viewStore, editingSceneId);
  fogDisplay = s.fog;
  lightPreview = s.lightPreview;
  wallLines = s.wallLines;
  snapMode = s.snapMode;
  snapFraction = s.snapFraction;
  view.zoom = s.view.zoom;
  view.panX = s.view.panX;
  view.panY = s.view.panY;
  collapsedGroups = s.collapsedGroups;
  activeTypeFilters = s.activeTypeFilters;
}

// Persist the Active Campaign (and its last-open Scene) through the same guarded
// handle, so relaunching resumes it (ADR-0018 §4). Written whenever the live
// active/editing fields settle on a deliberate transition — activate, Close, and
// an in-Campaign Scene switch. A null activeCampaignId (Close / Landing) clears
// the record. Cheap and idempotent, like saveViewState; the store guards a null
// handle so private mode simply doesn't remember. Boot reads this record back
// (loadRememberedActive) and prunes it against live ids on load.
function rememberActive() {
  saveRememberedActive(viewStore, { activeCampaignId, editingSceneId });
}

let fogDrag = null; // in-flight brush stroke, or null when idle

// --- the Undo History (issue #103, ADR-0021) ---------------------------------
// The DM's own edits to the Scene being edited, per Scene, in memory only — the
// same DM-View-local class as editingSceneId (ADR-0012). Undo/Redo apply by
// re-sending ordinary messages (or, for a Fog stroke, by restoring the cells it
// painted and PUTting the mask), so the server reducer stays history-free and the
// change reaches the Viewer for free. `undoStaleness` answers the one question
// the client stack can't assume: did somebody else change this Scene under us?
const undoHistory = createUndoHistory();
const undoStaleness = createStalenessGuard();

const sync = connectSync({
  onState(next) {
    state = next;
    // A replayed step's Scene has landed, so the vision pass can stamp again:
    // what it sees now is what the step meant it to see (issue #107).
    visionStampHeldUntil = 0;
    // Boot resolution (the Active Campaign, honouring a hash route) and
    // steady-state reconciliation both live in reconcileEditing now, the first
    // render phase — a single source, gated by bootResolved (ADR-0018).
    // Prune orphaned localStorage against live ids (ADR-0012/§4).
    pruneViewState(viewStore, allSceneIds());
    pruneRememberedActive(viewStore, liveCampaignIds());
    // A Scene that is gone (deleted, or replaced by a reimport) takes its Undo
    // History with it, and a Scene another window edited loses its stack —
    // the client stack is only valid while we are its sole author (ADR-0021).
    undoHistory.prune(allSceneIds());
    undoStaleness.prune(allSceneIds());
    // An add / paste / group can only be inverted once the echo says what the
    // server minted, so it is answered here, against the fresh snapshot — and
    // before the staleness check, so the entry it records is already under the
    // guard's protection.
    resolvePendingCreates();
    dropStaleUndoHistory();
    // A leave-stops-Present's stop is best-effort; re-assert (or clear) it against
    // the fresh snapshot before rendering (ADR-0018 §3.8).
    reassertPendingPresentStop();
    // A create/import waiting on its Campaign activates on the first snapshot that
    // includes it — the check-then-pend race, resolved before we render (§3.9).
    resolvePendingActivation();
    reapplyOptimistic(state);
    scheduleStateRender();
  },
  onStatus(link) {
    linkStatus = link;
    statusEl.dataset.status = link;
    statusTextEl.textContent =
      link === 'connected' ? 'Connected' : link === 'disconnected' ? 'Reconnecting…' : 'Connecting…';
    // Surface a real drop as a banner (not just a quietly-changed chip); hide it
    // once we're back. 'connecting' leaves it as-is so it persists across the
    // reconnect loop rather than flickering.
    if (link === 'connected') connBanner.hidden = true;
    else if (link === 'disconnected') connBanner.hidden = false;
    // On reconnect, re-assert any pending present-stop that dropped while we were
    // down — the socket is open again, so the stop can now be delivered.
    if (link === 'connected') reassertPendingPresentStop();
  },
  onMessage(msg) {
    if (msg.type === 'fog/stroke') onRelayedFogStroke(msg);
    // While an import runs, the server generates each Scene's Tile Pyramid and
    // reports progress (ADR-0017). Surface it in the same pill the import upload
    // already owns, if one is live — otherwise it's a harmless no-op.
    else if (msg.type === 'import/progress') onImportProgress(msg);
    // A client-minted create id the server refused (ADR-0018 §3.9): it never
    // broadcasts state, so the pending activation would strand forever. Clear it and
    // surface the failure — routed here, the non-state channel, not through onState.
    else if (msg.type === 'campaign/create-rejected') onCreateRejected(msg);
  },
});

// The progress pill for the import in flight, so a server-side generation frame
// (import/progress) can update it. Set for the span of runCampaignImport's
// commit and cleared when it settles; null the rest of the time.
let activeImportTask = null;
function onImportProgress({ done, total }) {
  if (!activeImportTask || !Number.isFinite(done) || !Number.isFinite(total) || total <= 0) return;
  activeImportTask.label(`Generating backgrounds… ${done}/${total}`).fraction(done / total);
}

// --- optimistic local echo ---------------------------------------------------
// The server stays the source of truth, but its echo takes a round trip, and
// rendering a drag's release from the last echoed snapshot painted the object
// at a stale spot until the final echo landed — the snap-back. So geometry we
// send is applied to the local copy immediately and re-applied over incoming
// snapshots for a short window: long enough to outlive in-flight echoes, short
// enough that the server (which may clamp what we sent) wins promptly. One
// entry per target, so only the newest patch for a thing is ever replayed.

const OPTIMISTIC_TTL_MS = 1200;
const optimistic = new Map(); // key → { until, apply(state) }

function sceneInState(s, sceneId) {
  for (const campaign of s?.campaigns ?? []) {
    const scene = campaign.scenes.find((x) => x.id === sceneId);
    if (scene) return scene;
  }
  return null;
}

function recordOptimistic(message) {
  let key = null;
  let apply = null;
  if (message?.type === 'object/update' && message.id && message.objectId && message.patch) {
    const patch = structuredClone(message.patch); // the drag mutates its copy in place
    key = `object:${message.objectId}`;
    apply = (s) => {
      const object = sceneInState(s, message.id)?.objects?.find((o) => o.id === message.objectId);
      if (!object) return;
      // A Token's embedded light patches field-by-field ({ light: { lit } }),
      // so it must merge like the store does — a plain assign would replace
      // the whole slice with the one patched field and every other knob would
      // read undefined (NaN in the panel) until the TTL let the echo through.
      // An Effect's `shape` is the same kind of nested slice: a move sends
      // { shape: { x, y } } and a resize { shape: { r } }, so it must merge onto
      // the current shape (the store's object/update does exactly this) — a
      // plain assign would drop the untouched coordinate and the glow would read
      // NaN geometry until the echo landed.
      const { light, shape, ...rest } = patch;
      Object.assign(object, rest);
      if ('light' in patch) {
        object.light =
          light && typeof light === 'object'
            ? { ...(object.light ?? normalizeLight({})), ...light } // over a default when None, the store's move
            : light;
      }
      if ('shape' in patch && shape && typeof shape === 'object') {
        object.shape = { ...(object.shape ?? {}), ...shape };
      }
    };
  } else if (message?.type === 'scene/set-camera' && message.id && message.camera) {
    const camera = structuredClone(message.camera);
    key = `camera:${message.id}`;
    apply = (s) => {
      const scene = sceneInState(s, message.id);
      if (scene?.background) scene.camera = { ...camera };
    };
  }
  if (!key) return false;
  optimistic.set(key, { until: performance.now() + OPTIMISTIC_TTL_MS, apply });
  if (state) apply(state);
  return true;
}

function reapplyOptimistic(s) {
  const now = performance.now();
  for (const [key, entry] of optimistic) {
    if (now > entry.until) optimistic.delete(key);
    else entry.apply(s);
  }
}

// Route every outbound change through the optimistic layer. A discrete edit (a
// nudge, a Door toggle) repaints from the optimistic state on the next frame
// instead of waiting a round trip; mid-gesture the scheduler holds anyway and
// the gesture's own release render covers it.
const relaySend = sync.send;
sync.send = (message) => {
  // Record before anything else touches the message: the inverse is derived
  // against the Scene as it stands *now*, and the optimistic layer below is
  // already the edit half-applied.
  recordEdit(message);
  if (recordOptimistic(message)) scheduleStateRender();
  if (isSceneEdit(message)) {
    // A change we sent is, by definition, our own. Note the moment so the
    // staleness guard can tell the echo of our own edit from another window's
    // (ADR-0021) — there is no author id on the wire, so recency is the answer.
    // Only Scene edits count: a Camera pan streams sends too, and holding the
    // window open on those would let a foreign edit slip past as ours.
    undoStaleness.localEdit(message.id, Date.now());
    // And a new edit abandons the branch Redo was holding — including an edit
    // that isn't on the rail yet (a Fog stroke), which would otherwise leave a
    // step ahead of it that no longer makes sense. An Undo/Redo replaying its
    // own commands is not a new edit, so it is exempt.
    if (!undoReplaying) undoHistory.clearRedo(message.id);
  }
  relaySend(message);
};

// Incoming snapshots can outrun the frame rate — echoes of our own drag
// stream, or a backlog draining after a hiccup. Render at most once per frame
// with the newest state, and hold off while a pointer gesture paints in place;
// the rAF re-arms so the deferred render always lands once the gesture ends.
// (A text-editing session is deliberately not a hold — it can last minutes,
// and renderInspector already guards the open editor.)
let stateRenderQueued = false;
function scheduleStateRender() {
  if (stateRenderQueued) return;
  stateRenderQueued = true;
  requestAnimationFrame(function flush() {
    if (pointerGestureInFlight()) {
      requestAnimationFrame(flush);
      return;
    }
    stateRenderQueued = false;
    render();
  });
}

// --- Undo / Redo -------------------------------------------------------------
// The rail every undoable edit hangs off (ADR-0021). An edit records ONE entry
// per gesture — a pair of commands plus the action name the Edit menu shows —
// and Undo/Redo apply an entry by calling its command. Nothing here knows what a
// command does: a message entry re-sends an ordinary message, a Fog entry
// restores the cells its stroke painted (issue #106), and because the stack
// treats both as opaque they sit on one interleaved timeline in the order the DM
// made them.

// True while an Undo or Redo is replaying its own commands. Their sends are the
// one kind that must NOT count as a new edit — a redo that cleared the redo
// stack on its way through would leave nothing to walk forward to.
let undoReplaying = false;

// Record a completed edit against the Scene it happened on, and refresh the
// native Edit menu. Every producer goes through here rather than touching the
// stack, so the menu can never drift from the Undo History.
//
// `vision` says the edit needs a Fog snapshot (issue #107): it changes what the
// party can see and Player Vision is on, so undoing it must also retract the
// Explored it stamped. Returns the entry, which the coalescing recorder keeps a
// reference to.
function pushUndoEntry(sceneId, entry, vision = false) {
  sealVisionStep(); // whatever was collecting Explored ends here: a new edit follows
  undoHistory.push(sceneId, entry);
  if (vision) attachVisionRestore(sceneId, entry);
  pushEditMenuState();
  return entry;
}

// --- Explored on the rail (issue #107, ADR-0021 amending ADR-0013) -----------
// While Player Vision is on, the party's sight stamps Explored into the same
// Fog mask the DM paints, continuously and outside the message path (ADR-0013).
// So an edit that moves what the party can see leaves two marks: the edit
// itself, which its entry can invert as a message, and a reveal, which it
// can't. #107 makes the second one part of the step — a vision-affecting edit
// carries a mask snapshot, and one Cmd-Z returns the Token *and* re-hides the
// corridor it swept.
//
// The awkward part is timing, and it is why this is a two-phase thing rather
// than a value on the entry. The snapshot has to be taken *before* the edit and
// sealed *after* it, and neither moment is when the entry is recorded:
//
//   Before. A gesture stamps as it runs — a Token drag reveals frame by frame —
//   so by the time the drag commits its single step on pointerup the mask has
//   long since moved. The snapshot is taken on the press instead.
//
//   After. A discrete edit stamps nothing until it has been to the server and
//   back and the vision pass has re-run. So the entry goes on the stack with an
//   empty box, and the box is sealed when something else is about to write the
//   mask — the next edit, the next press, a replay, another window's stroke.
//   Until then (and for ever, if the edit explored nothing) the entry is an
//   ordinary message replay.

// The mask as it stood before the interaction now in flight, or null when there
// is nothing to snapshot — Player Vision off, or no mask loaded for the Scene.
let visionBefore = null; // { sceneId, mask }

// The step still collecting the Explored its edit stamped, or null. Its entry is
// already on the stack; sealing fills the box the entry reads.
let openVisionStep = null; // { sceneId, before, snapshot }

// Is this Scene stamping Explored at all? Only while Player Vision is on
// (ADR-0013) — off, an edit pays no snapshot, because there is nothing to
// retract. The one edit this can't answer for is the toggle itself, which
// vision-undo.js reads from its own message instead.
function stampingExplored(sceneId) {
  return findScene(sceneId)?.scene?.playerVision === true;
}

// A copy of the live mask, tagged with the Scene it belongs to, or null when
// there is none loaded.
function captureVisionMask(sceneId) {
  const mask = sceneId ? captureFogMask(sceneId) : null;
  return mask ? { sceneId, mask } : null;
}

// The pre-edit mask for a step about to be recorded: the one taken at the press
// if it belongs to this Scene, else a fresh one — an edit with no gesture behind
// it (a keyboard nudge, a menu action) is recorded before its echo has landed,
// so the live mask is still the pre-edit one.
function claimVisionMask(sceneId) {
  const held = visionBefore;
  visionBefore = null;
  return held?.sceneId === sceneId ? held.mask : (captureVisionMask(sceneId)?.mask ?? null);
}

// Give an entry already on the stack a Fog snapshot, in place: each direction
// replays its messages and then writes that side of the mask back, the same
// write-and-PUT a Fog stroke's own step uses (fog-undo.js) — same mask, same
// free ride to the Viewer. Mutating rather than replacing is what lets a burst
// upgrade the entry it is folding into: deleting a Text and a Wall together
// records one step, and the Wall's message is the one that reveals. The
// originals are captured first, or the wrapper would call the wrapper.
function attachVisionRestore(sceneId, entry) {
  if (openVisionStep) return; // this step is already collecting
  const before = claimVisionMask(sceneId);
  if (!before) return; // no mask loaded: nothing to snapshot against
  const snapshot = {};
  const inner = { label: entry.label, undo: entry.undo, redo: entry.redo };
  const wrapped = withMaskRestore(inner, snapshot, (diff, direction) =>
    restoreFogCells(sceneId, findScene(sceneId)?.campaign, diff, direction),
  );
  entry.undo = wrapped.undo;
  entry.redo = wrapped.redo;
  openVisionStep = { sceneId, before, snapshot };
}

// Close the open step: diff the live mask against the snapshot taken before the
// edit and hand the result to the entry, which reads the box live. Everywhere
// this is called is a moment something *else* is about to write the mask, so a
// step only ever claims the Explored its own edit stamped — never the DM's next
// Fog stroke, and never another window's.
function sealVisionStep() {
  const step = openVisionStep;
  openVisionStep = null;
  if (!step || !dmFog.mask || dmFog.sceneId !== step.sceneId) return;
  step.snapshot.diff = maskDiff(step.before, dmFog.mask);
}

// Abandon the pending snapshots outright: the mask they were taken against has
// gone (reloaded, reshaped by a background swap) or the history they belong to
// has been dropped, so sealing would name cells of a mask that no longer exists.
function discardVisionStep() {
  openVisionStep = null;
  visionBefore = null;
}

// How long a replay's settling is protected from the vision pass. Undo sends the
// inverse message and restores the mask immediately, but the Scene it restored
// against only becomes true when the echo lands: repaint before that and the
// pass would re-stamp the very reveal just retracted, from a Wall that is still
// deleted or a Light that is still on. So stamping pauses until the echo (the
// usual case, a loopback round trip) or this backstop, whichever comes first —
// the backstop exists so a dropped connection can't switch Explored off for good.
const VISION_STAMP_HOLD_MS = 2000;
let visionStampHeldUntil = 0;

function holdVisionStamp() {
  visionStampHeldUntil = performance.now() + VISION_STAMP_HOLD_MS;
}

function visionStampHeld() {
  return performance.now() < visionStampHeldUntil;
}

// --- the generic recorder (issues #104, #105) --------------------------------
// Every edit to the Scene document rides the rail, and almost none of them needs
// bespoke wiring: the inverse is derivable from the message plus the Scene as it
// stood before it. So one hook on the outbound path records the lot — the
// Objects on the map (object-undo.js: add, delete, resize, rotate, update,
// reorder, group, ungroup, paste and the three state axes) and the Scene's own
// settings (scene-undo.js: the Grid, the Ambient Light, Player Vision) — instead
// of fifty edit sites each remembering to.

// How long a stream of same-shaped updates keeps folding into one entry. A drag
// or a slider sends every frame (~16ms apart), so this merges a gesture whole
// while leaving two deliberate edits a comfortable beat apart as two steps.
const UNDO_COALESCE_MS = 600;

// The entry still open to being extended by the next frame of the same gesture,
// or null. It is already on the stack — extending mutates it in place, so the
// gesture stays one step no matter how many frames it streams.
let openUndoEntry = null; // { sceneId, key, entry, messages, at }

// Creates waiting on an echo. `object/add` and `object/group` are answered by
// the server (it mints the id), so their inverse can't be built at send time —
// we snapshot the stack, send, and resolve once the echo says what appeared.
let pendingCreates = [];

// How long a create waits for its echo before we give up on recording it. A
// create the server refused never echoes at all, and holding its snapshot for
// ever would leak the whole pre-edit stack.
const UNDO_CREATE_TTL_MS = 3000;

// Turn derived message lists into the opaque commands the stack stores. The
// closure reads `messages` live, which is what lets a coalescing gesture rewrite
// its own redo side without the stack ever knowing an entry changed.
function commandEntry(messages) {
  const play = (side) => () => {
    for (const m of messages[side]) sync.send(m);
  };
  return { label: messages.label, undo: play('undo'), redo: play('redo') };
}

// Whether a gesture in flight commits its own single entry when the pointer
// comes up (#103's move drags). Those stream `object/update` at frame rate and
// record once on release, so the generic recorder must keep its hands off them
// or one drag would land on the stack twice.
function gestureRecordsItself() {
  return Boolean(objDrag?.undo || tokenDrag?.undo || lightDrag?.undo || effectDrag?.undo || wallEdit?.undo);
}

// Nothing more folds into the edit that was open: the next one starts its own
// step. Called wherever "the action the DM was in the middle of" has ended.
function closeOpenUndoEntry() {
  openUndoEntry = null;
  undoBurst = null;
}

// Every press starts a new step. Without this, "a gesture is in flight" could
// hold open an entry the *previous* gesture left behind and weld two separate
// edits into one Cmd-Z. Capture phase, so it lands before any handler decides
// what the press means.
window.addEventListener('pointerdown', closeOpenUndoEntry, true);

// And every press is where the Fog mask is snapshotted for whatever edit the
// press turns out to make (issue #107). It has to be here rather than at the
// moment the entry is recorded, because a gesture stamps Explored as it runs: a
// Token drag reveals the corridor it sweeps frame by frame, so by pointerup the
// mask has already moved. Sealing first closes the previous step against a mask
// nothing in this press has touched yet. Capture phase, ahead of the Fog brush's
// own snapshot on the stage.
window.addEventListener(
  'pointerdown',
  () => {
    sealVisionStep();
    // Nothing to snapshot when the Scene isn't stamping: Player Vision off means
    // no Explored, so no press pays for a copy of the mask.
    visionBefore = stampingExplored(editingSceneId) ? captureVisionMask(editingSceneId) : null;
  },
  true,
);

// True while a pointer is held down on a range control. The browser owns a
// slider's drag, so pointerGestureInFlight — which only knows the drags app.js
// runs itself — cannot see one, and without this a rest on the thumb longer than
// the coalesce timer would split one adjustment into two steps.
//
// It has to be the *press*. The inspector already keeps a "a range is streaming"
// flag (`gridSliding`), but that one is raised by the same `input` event whose
// send is being recorded, so it is up at every decision point and never expires:
// two discrete keyboard nudges a minute apart would weld into one Cmd-Z.
let sliderDragging = false;
window.addEventListener(
  'pointerdown',
  (e) => {
    sliderDragging = e.target?.matches?.('input[type="range"]') === true;
  },
  true,
);
for (const end of ['pointerup', 'pointercancel']) {
  window.addEventListener(
    end,
    () => {
      sliderDragging = false;
    },
    true,
  );
}

// The one hook: called for every outbound message, before it is relayed, so the
// Scene it reads is still the pre-edit one. Two families ride it — the Objects
// on the map and the Scene document's own settings — sharing every guard and
// differing only in where their inverse comes from.
function recordEdit(message) {
  // A replay is not a new edit — it is the stack walking itself.
  if (undoReplaying) return;
  const type = message?.type;
  if (typeof type !== 'string') return;
  const isObject = type.startsWith('object/');
  if (!isObject && !isSceneSetting(message)) return;
  const sceneId = message.id;
  // Only the Scene the DM has open: the stack is per-Scene, and an edit aimed
  // anywhere else has no Undo History to join.
  if (!sceneId || sceneId !== editingSceneId) return;
  const scene = findScene(sceneId)?.scene;
  if (!scene) return;
  if (isObject) recordObjectEdit(message, sceneId, scene.objects, scene.playerVision);
  else recordSceneSetting(message, sceneId, scene);
}

function recordObjectEdit(message, sceneId, objects, playerVision) {
  if (!objects) return;
  if (isCreate(message)) {
    pendingCreates.push({ sceneId, message, before: objects, at: Date.now() });
    return;
  }
  // A move drag's own frames belong to the gesture that will commit them.
  if (gestureRecordsItself() && message.type === 'object/update') return;

  const derived = inverseFor({ message, objects, displayName: objectDisplayName });
  if (!derived) return;
  recordEntry(sceneId, derived, coalesceKey(message), message.type, needsVisionSnapshot(message, objects, playerVision));
}

// The Scene's own settings (issue #105) — the Grid, the Ambient Light, the
// Player Vision toggle. Same rail and the same one-gesture-one-step folding as
// an Object edit; what it does not take is a *burst*, because a burst is "many
// Objects, one type, one tick" and there is only ever one Grid.
function recordSceneSetting(message, sceneId, scene) {
  const derived = sceneSettingInverse({ message, scene });
  if (!derived) return;
  recordEntry(sceneId, derived, sceneCoalesceKey(message), null, needsVisionSnapshot(message, scene.objects, scene.playerVision));
}

// One DM action can be many messages, in two different ways, and both have to
// come back as a single Cmd-Z:
//
//   a *stream* — one Object, one field, sent every frame while a slider or a
//   resize drag moves. Folds by keeping the original undo side (where the
//   gesture began) and taking the newest redo side.
//
//   a *burst* — many Objects, one message type, sent in a single synchronous
//   loop: deleting a multi-selection, sharing six Objects at once, nudging a
//   pick. Folds by concatenating, with undo unwinding newest-first.
//
// The burst window is the tick itself rather than a duration — a loop over a
// selection cannot be interrupted by a second DM action, so "same turn" is
// exactly the right boundary and needs no clock. `burstType` is null for an edit
// with no plural to burst over (a Scene setting: there is one Grid), which both
// keeps it out of an open burst and stops it opening one.
let undoBurst = null; // { sceneId, type, entry, messages, count } for this tick

function recordEntry(sceneId, derived, key, burstType, vision = false) {
  const now = Date.now();
  if (
    key &&
    openUndoEntry &&
    openUndoEntry.key === key &&
    openUndoEntry.sceneId === sceneId &&
    // A gesture holds its entry open however long the DM rests mid-drag —
    // whether app.js owns the drag or the browser does (a slider). The timer is
    // for streams with no gesture behind them (a held arrow key), where "stopped
    // for a beat" really is the end of it; it also carries the final commit a
    // range sends on `change`, moments after the pointer came up.
    (now - openUndoEntry.at <= UNDO_COALESCE_MS || pointerGestureInFlight() || sliderDragging)
  ) {
    openUndoEntry.messages.redo = derived.redo;
    openUndoEntry.messages.label = derived.label;
    openUndoEntry.entry.label = derived.label;
    openUndoEntry.at = now;
    // A stream whose first frame wasn't vision-affecting but whose later ones
    // are still gets its snapshot (the attach is a no-op once one is open).
    if (vision) attachVisionRestore(sceneId, openUndoEntry.entry);
    pushEditMenuState(); // the label can move with the gesture (Resize → Rotate)
    return;
  }
  if (burstType && undoBurst && undoBurst.sceneId === sceneId && undoBurst.type === burstType) {
    undoBurst.messages.undo = [...derived.undo, ...undoBurst.messages.undo];
    undoBurst.messages.redo = [...undoBurst.messages.redo, ...derived.redo];
    undoBurst.count += 1;
    undoBurst.messages.label = `${undoBurst.verb} ${undoBurst.count} Objects`;
    undoBurst.entry.label = undoBurst.messages.label;
    // Deleting a Text and a Wall together is one step, and the Wall's message is
    // the one that reveals — so a burst can be upgraded by a later member.
    if (vision) attachVisionRestore(sceneId, undoBurst.entry);
    openUndoEntry = null;
    pushEditMenuState();
    return;
  }
  const messages = { label: derived.label, undo: derived.undo, redo: derived.redo };
  const entry = pushUndoEntry(sceneId, commandEntry(messages), vision);
  // Only a coalescable message leaves an entry open; a delete or a toggle is
  // finished the moment it is made.
  openUndoEntry = key ? { sceneId, key, entry, messages, at: now } : null;
  // Anything sent later in this same turn joins it as one step. The tick closes
  // itself, so a burst can never swallow the DM's next, separate action.
  undoBurst = burstType ? { sceneId, type: burstType, entry, messages, count: 1, verb: derived.verb } : null;
  queueMicrotask(() => {
    undoBurst = null;
  });
}

// Answer the creates still waiting, now that a fresh snapshot has landed. Each
// claims the top-level Object that appeared and wasn't claimed by an earlier one
// in the same batch — a paste of three sends three messages against one echo —
// and the batch folds into the single step the DM will expect.
function resolvePendingCreates() {
  if (!pendingCreates.length) return;
  // Every Scene with something waiting, not just the one at the head. A create
  // the server refused never answers, and letting it sit at the front would
  // block recording in whatever Scene the DM has opened since.
  for (const sceneId of new Set(pendingCreates.map((p) => p.sceneId))) {
    const after = findScene(sceneId)?.scene?.objects;
    if (!after) continue;
    const claimed = new Set();
    const entries = [];
    for (const p of pendingCreates) {
      if (p.sceneId !== sceneId) continue;
      const entry = createdEntry({
        message: p.message,
        before: p.before,
        after,
        sceneId,
        displayName: objectDisplayName,
        claimed,
      });
      if (!entry) continue;
      entries.push(entry);
      claimed.add(entry.id);
      p.done = true;
    }
    if (!entries.length) continue;
    const merged = mergeEntries(entries, `${entries[0].verb} ${entries.length} Objects`);
    closeOpenUndoEntry(); // a create ends whatever was still open to folding
    // A born Light or Wall changes what the party can see, and this runs before
    // the render that would stamp it — so the mask is still the pre-create one.
    const vision = stampingExplored(sceneId) && touchesVision(after, entries.map((e) => e.id));
    pushUndoEntry(sceneId, commandEntry({ label: merged.label, undo: merged.undo, redo: merged.redo }), vision);
  }
  // A create whose echo hasn't landed yet waits for the next one; one the server
  // refused never answers at all, so it is dropped once it goes stale.
  const now = Date.now();
  pendingCreates = pendingCreates.filter((p) => !p.done && now - p.at < UNDO_CREATE_TTL_MS);
}

// Walk the edited Scene's Undo History back one step (or forward, for redo).
// Returns whether anything happened, so the key dispatcher only swallows the
// shortcut when it did. The command sends through sync.send, so the optimistic
// layer repaints immediately and the server's broadcast carries the change to
// the Viewer — live and silent, even on the Presented Scene.
function undoScene() {
  return replayStep(undoHistory.undo(editingSceneId), 'undo');
}

function redoScene() {
  return replayStep(undoHistory.redo(editingSceneId), 'redo');
}

function replayStep(entry, direction) {
  if (!entry) return false;
  // Walking the stack ends any edit still open to coalescing. The open entry is
  // a *reference* into the stack, and a step has just moved entries between its
  // two sides — extending one now would rewrite a step the DM has walked past,
  // and (worse) fold a fresh edit into an entry sitting on the redo side, where
  // the clearRedo that same edit triggers would then throw it away.
  closeOpenUndoEntry();
  // The mask is about to move, and not by an edit of the DM's: seal whatever was
  // still collecting Explored before this step writes over it (issue #107). The
  // hold then keeps the vision pass off the mask until the replayed edit has
  // been to the server and back, so a Scene that is still mid-undo can't
  // re-stamp the reveal the step just retracted.
  sealVisionStep();
  holdVisionStamp();
  undoReplaying = true;
  try {
    entry[direction]();
  } finally {
    undoReplaying = false;
  }
  pushEditMenuState();
  return true;
}

// Did the edited Scene change underneath us? Run on every state echo, but only
// when there is a stack worth protecting — and the guard's own `busy` check
// keeps the frame-rate echoes of our own drag from ever building a signature.
function dropStaleUndoHistory() {
  const sceneId = editingSceneId;
  if (!sceneId || !undoHistory.hasHistory(sceneId)) return;
  const stale = undoStaleness.observe(
    sceneId,
    () => sceneEditSignature(findScene(sceneId)?.scene),
    Date.now(),
    pointerGestureInFlight(), // our own drag is still painting — nothing to judge yet
  );
  if (!stale) return;
  dropUndoHistoryForScene(sceneId);
}

// Abandon one Scene's Undo History: the stack, the baseline it was judged
// against, and the menu that was showing its top. Every "the history no longer
// describes this Scene" path ends here — another window edited it, or its Fog
// mask was reshaped under it by a background swap.
function dropUndoHistoryForScene(sceneId) {
  if (!undoHistory.hasHistory(sceneId)) return;
  undoHistory.clear(sceneId);
  undoStaleness.forget(sceneId);
  // The step still collecting Explored belonged to an entry that has just gone
  // — and the mask it was snapshotted against may be the thing that changed.
  discardVisionStep();
  pushEditMenuState();
}

// The edited Scene changed. The Undo History itself is per Scene and
// deliberately survives the switch (edit Scene A, go to B and back — A's stack
// is intact) — but the Scene we have just opened may have been changed by
// another window while we were away, so it is checked against the baseline it
// had when we left it before its stack is trusted again.
function onEditedSceneChanged() {
  discardVisionStep(); // the mask being snapshotted belongs to the Scene we left
  dropStaleUndoHistory();
  pushEditMenuState();
}

// Push the top of each stack to the native Edit menu (desktop only; a plain
// browser has no menu to feed). Deduped on a signature, the same shape as
// app-menu.js's campaignSignature — a drag streams entries, and rebuilding the
// application menu per frame is not free.
let lastEditMenuSignature = null;
function pushEditMenuState() {
  const menuState = undoHistory.state(editingSceneId);
  const signature = JSON.stringify(menuState);
  if (signature === lastEditMenuSignature) return;
  lastEditMenuSignature = signature;
  window.emberforge?.setEditMenuState?.(menuState);
}

// The Edit menu's Undo / Redo items drive these from the main process, the same
// renderer-owned-flow bridge Close Campaign uses (app-menu.js). The in-page
// dispatcher below owns the actual keypress. The menu's enabled state is read
// from the same stack, so a click can only ever arrive when there is a step to
// take — but it goes through the same door as the hotkey so the two can never
// mean different things.
window.emberforgeUndo = () => {
  undoScene();
};
window.emberforgeRedo = () => {
  redoScene();
};

// The ONE owner of Cmd-Z / Cmd-Shift-Z / Ctrl-Y. Undo used to be Fog's alone,
// with its own keydown listener; consolidating it here means the shortcut can
// never have two competing handlers as more edit kinds join the stack — and now
// that Fog is on that stack too, there is a single history to walk rather than a
// choice of rails. A keypress inside something that types is the field's own text
// undo and is left well alone, and the shortcut is only consumed when something
// actually happened.
window.addEventListener('keydown', (e) => {
  const action = undoHotkey(e);
  if (!action || isTextEntry(e.target)) return;
  const acted = action === 'redo' ? redoScene() : undoScene();
  if (acted) e.preventDefault();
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

// The import name-collision dialog: an imported campaign shares a name with one in
// the library. Resolves to 'keep' (import a numbered copy), 'replace' (delete the
// existing campaign and its scenes, take its slot), or null (Cancel/Esc). Mirrors
// confirmDialog — the native <dialog> gives the focus trap and Esc-to-cancel.
function collisionDialog({ name }) {
  return new Promise((resolve) => {
    importModal.querySelector('#import-body').textContent =
      `A campaign named “${name}” already exists. Keep Both imports it as a numbered ` +
      `copy. Replace permanently deletes the existing “${name}” and all its scenes.`;
    importModal.querySelector('#import-replace').textContent = `Replace “${name}”`;
    importModal.returnValue = 'cancel';
    importModal.addEventListener(
      'close',
      () => {
        const v = importModal.returnValue;
        resolve(v === 'keep' ? 'keep' : v === 'replace' ? 'replace' : null);
      },
      { once: true },
    );
    importModal.showModal();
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

// Every live scene id across the library — the set remembered view state is
// pruned against (ADR-0012: deleted scenes must not keep their localStorage).
function allSceneIds() {
  return state.campaigns.flatMap((c) => c.scenes.map((s) => s.id));
}

// Every live Campaign id — the set the remembered Active Campaign is pruned
// against (ADR-0018 §4: a Campaign deleted between launches must not linger in
// storage or resume on the next boot).
function liveCampaignIds() {
  return state.campaigns.map((c) => c.id);
}

// The Scene the DM View is currently showing (edit target), or null. Everything on
// the stage and in the inspector works against this — only "Put on air" touches
// what players see.
function editingScene() {
  return editingSceneId ? findScene(editingSceneId) : null;
}

// The Active Campaign object (ADR-0018), or null on Landing. Mirrors editingScene():
// a live lookup against server state, never a cached copy.
function activeCampaign() {
  return activeCampaignId ? state.campaigns.find((c) => c.id === activeCampaignId) ?? null : null;
}

// The Active Campaign's first Scene id, or null (empty Campaign, or Landing) — the
// default open target when activating a Campaign.
function firstSceneOfCampaign(campaignId) {
  if (campaignId == null) return null;
  const camp = state.campaigns.find((c) => c.id === campaignId);
  return camp?.scenes[0]?.id ?? null;
}

// Make the hash a faithful mirror of active state (ADR-0018): #/campaign/<id>
// [/scene/<id>] for an Active Campaign, #/ for Landing. replaceState (not push) —
// this is canonicalization, not navigation — and it never fires hashchange/
// popstate, so it can't re-enter applyRoute. Guarded so an already-canonical hash
// doesn't churn history.
function canonicalizeHash() {
  const hash = activeCampaignId ? formatHash(activeCampaignId, editingSceneId) : '#/';
  if (window.location.hash !== hash) {
    history.replaceState(history.state, '', hash);
  }
}

// The first render phase. On the very first render it resolves the Active Campaign
// exactly once (resolveActive: Presented Scene's Campaign → hash route → remembered
// Active Campaign → Landing), gated by bootResolved so a later state echo can't
// re-run boot and undo a Close. Every render after that reconciles the live fields
// (reconcileActive: keep editingSceneId valid *within* the Active Campaign; drop
// to Landing when the Campaign is gone — never scanning another Campaign). A change
// of Scene resets the pan/zoom to a fresh fit; the hash is re-canonicalized each
// pass so it always mirrors active state.
function reconcileEditing() {
  const beforeScene = editingSceneId;
  const beforeCampaign = activeCampaignId;
  let next;
  if (!bootResolved) {
    bootResolved = true;
    next = resolveActive({
      campaigns: state.campaigns,
      presentedSceneId: state.presentedSceneId,
      route: parseHash(window.location.hash),
      remembered: loadRememberedActive(viewStore),
    });
  } else {
    next = reconcileActive({ campaigns: state.campaigns, activeCampaignId, editingSceneId });
  }
  activeCampaignId = next.activeCampaignId;
  if (next.editingSceneId !== beforeScene) {
    editingSceneId = next.editingSceneId;
    resetView();
    restoreViewState(); // remembered chrome for the newly-opened Scene (ticket 08)
    onEditedSceneChanged();
  }
  canonicalizeHash();
  // Keep the remembered record a faithful mirror of active state, like the hash:
  // this catches boot resolution (presented/hash) and reconcile-driven changes (a
  // deleted Scene, a Campaign gone → Landing) that don't route through activate/
  // openForEditing. No-op — and no churn — when nothing changed (ADR-0018 §4).
  if (activeCampaignId !== beforeCampaign || editingSceneId !== beforeScene) {
    rememberActive();
  }
}

// Drop any in-flight pointer gesture without applying it — the teardown a Campaign
// switch performs so a fog/measure/wall/drag stroke half-drawn on the Scene being
// left can't finish on the one being entered. Defensive: the switch entry points
// (menu Close, Landing/recent click, a foreign Scene row) don't run mid-gesture,
// but activateCampaign is the one primitive every leave routes through.
function cancelGestures() {
  camDrag = null;
  objDrag = null;
  fogDrag = null;
  measureDrag = null;
  measureMove = null;
  panDrag = null;
  marquee = null;
  rotDrag = null;
  textDrag = null;
  drawDrag = null;
  lightDrag = null;
  wallEdit = null;
  tokenDrag = null;
}

// Whether the DM socket can deliver a message right now. sync.send drops silently
// unless the socket is OPEN (sync.js), which onStatus reports as 'connected'; both
// 'connecting' and 'disconnected' mean a present-stop would be lost (ADR-0018 §3.8).
function isConnected() {
  return linkStatus === 'connected';
}

// The present-stop message: a `present` naming no Scene, which the store nulls
// presentedSceneId on (store.js), blanking the Viewer. Idempotent — the store no-ops
// a `present` that doesn't change state — so re-asserting it is always safe.
function sendPresentStop() {
  sync.send({ type: 'present', sceneId: null });
}

// Issue the present-stop that blanks the Viewer and start tracking it. presentedSceneId
// is server state, so this is a real sync message. Because the send is best-effort (it
// drops while the DM socket is down and can be lost in a hiccup), we also record a
// pendingPresentStop keyed by the stale Scene id, re-asserted on each snapshot /
// reconnect until the server stops reporting it (reassertPendingPresentStop).
function stopPresent(staleSceneId) {
  pendingPresentStop = { staleSceneId };
  sendPresentStop();
}

// Re-assert or clear the pending present-stop against the current server state
// (ADR-0018 §3.8). While the server still reports the stale Scene presented, re-send
// the stop (idempotent: the store no-ops a `present` that doesn't change state). The
// moment the Presented Scene is no longer the stale one — cleared, OR another window
// presented something else (pendingStopApplies keys on `!==`, never only on null) —
// the pending stop has done its job and is dropped. Deliberately single-window: we
// never chase a foreign window's fresh presentation.
function reassertPendingPresentStop() {
  if (!pendingPresentStop) return;
  const applies = pendingStopApplies({
    presentedSceneId: state.presentedSceneId,
    staleSceneId: pendingPresentStop.staleSceneId,
  });
  if (!applies) {
    pendingPresentStop = null;
    return;
  }
  if (isConnected()) sendPresentStop();
}

// The single primitive every Campaign-open / Close path routes through (ADR-0018):
// a switch to another Campaign, opening a foreign Scene, and Close (activateCampaign
// (null)). It performs the same view-local teardown the Scene-switch path does,
// sets the live active/editing fields, resets/restores the view, and canonicalizes
// the hash so it always mirrors active state.
//
// The invariant: the Presented Scene always belongs to the Active Campaign, so a
// leave that would strand a presentation from the Campaign being left must stop it
// and blank the Viewer (presentStopForLeave). Because that stop is a real send that
// drops silently while the DM socket is down — and the Viewer can stay connected
// meanwhile, so a local blank without a delivered stop would desync players — a
// Viewer-blanking leave is BLOCKED while disconnected (ADR-0018 §3.8): the switch/
// Close is refused with a brief transient status and no active-state change.
function activateCampaign(nextCampaignId, targetSceneId = firstSceneOfCampaign(nextCampaignId)) {
  const staleSceneId = presentStopForLeave({
    campaigns: state.campaigns,
    leavingCampaignId: activeCampaignId,
    presentedSceneId: state.presentedSceneId,
  });
  if (staleSceneId) {
    if (!isConnected()) {
      // Can't deliver the stop → don't finalize the leave (no local blank without a
      // delivered stop). The disconnect banner is already up; add a brief notice and
      // restore the hash the aborted navigation may have moved ahead of active state.
      startProgress("Can't switch campaigns while reconnecting").note();
      canonicalizeHash();
      return false;
    }
    const leaving = activeCampaign(); // captured before the fields change below
    stopPresent(staleSceneId);
    // Observability (ADR-0018): a transient status + dev diagnostic, no confirm modal.
    startProgress(`Viewer blanked — switched away from ${leaving?.name ?? 'campaign'}`).note();
    console.debug('[active-campaign] leave stopped Present', {
      leftCampaignId: activeCampaignId,
      staleSceneId,
    });
  }
  commitTextEdit(); // an open inline Text edit belongs to the Scene it was typed on
  commitTokenLabel(true); // and an open Token label edit belongs to its Scene
  clearSelection();
  activeTool = 'select'; // land on the neutral Select tool
  drawPass = null; // a drawing pass belongs to the Scene it was drawn on
  cancelGestures(); // no half-drawn gesture bleeds across the switch
  activeCampaignId = nextCampaignId;
  editingSceneId = targetSceneId;
  resetView();
  restoreViewState(); // remembered chrome for the newly-opened Scene (or defaults)
  onEditedSceneChanged();
  canonicalizeHash();
  rememberActive(); // persist the switch/Close so relaunch resumes it (ADR-0018 §4)
  render(); // render's reconcileEditing constrains a foreign target to the Campaign
  return true;
}

// Activate a freshly created/imported Campaign, race-free against the state
// broadcast (ADR-0018 §3.9). The broadcast that carries the new Campaign can arrive
// before OR after the create/import response, and activating an id the library
// doesn't yet hold would be bounced to Landing by reconcileActive. So check-then-pend:
// activate now if the id is already present; else stash it and let the snapshot that
// first includes it activate it (resolvePendingActivation). Reuses activateCampaign,
// so a fresh Campaign inherits the leave-stops-Present invariant for free — if a Scene
// was On Air, the Viewer blanks.
function activateOnceAvailable(targetCampaignId) {
  const { activateNow, pendingActivationCampaignId: pending } = activationForTarget({
    campaigns: state.campaigns,
    targetCampaignId,
  });
  // A blocked activation (Viewer-blanking leave while disconnected) re-pends so a
  // later snapshot / reconnect retries — the same rule resolvePendingActivation uses.
  if (activateNow) {
    if (activateCampaign(targetCampaignId) === false) pendingActivationCampaignId = targetCampaignId;
  } else {
    pendingActivationCampaignId = pending;
  }
}

// Resolve a pending create/import activation against the current snapshot (§3.9). Run
// on each state frame: once the pended Campaign appears in the library, activate it —
// exactly once, since the pending id is cleared before we activate (and only kept if
// the activation is blocked while disconnected, so a reconnect snapshot can retry).
function resolvePendingActivation() {
  if (!pendingActivationCampaignId) return;
  const { activateNow } = activationForTarget({
    campaigns: state.campaigns,
    targetCampaignId: pendingActivationCampaignId,
  });
  if (!activateNow) return;
  const target = pendingActivationCampaignId;
  pendingActivationCampaignId = null;
  // A blocked activation (Viewer-blanking leave while disconnected) re-pends so a
  // later snapshot / reconnect retries; a within-window activation always succeeds.
  if (activateCampaign(target) === false) pendingActivationCampaignId = target;
}

// Open a Scene for editing in the DM View (view-local; sends nothing). Presenting
// it is a separate, explicit action. A Scene in *another* Campaign switches the
// Active Campaign through activateCampaign; a Scene within the Active Campaign is a
// plain in-Campaign switch (never touches the Active Campaign, pushes history).
function openForEditing(sceneId) {
  if (editingSceneId === sceneId) return;
  const found = findScene(sceneId);
  if (found && found.campaign.id !== activeCampaignId) {
    activateCampaign(found.campaign.id, sceneId);
    return;
  }
  commitTextEdit(); // an open inline Text edit belongs to the Scene it was typed on
  commitTokenLabel(true); // and an open Token label edit belongs to its Scene
  drawPass = null; // a drawing pass belongs to the Scene it was drawn on
  editingSceneId = sceneId;
  clearSelection();
  activeTool = 'select'; // opening a Scene lands on the neutral Select tool
  resetView();
  restoreViewState(); // remembered chrome for the newly-opened Scene (ticket 08)
  onEditedSceneChanged();
  rememberActive(); // remember the last-open Scene so relaunch resumes it (ADR-0018 §4)
  // Push a history entry so back/forward walk the DM's scene-switch history.
  if (found) {
    history.pushState({ sceneId }, '', formatHash(found.campaign.id, sceneId));
  }
  render();
}

// The server serves each Scene's images from its own folder; the client only
// composes the URL from ids it already holds (it never touches disk).
function bgUrl(campaignId, sceneId, file) {
  return `/assets/${campaignId}/${sceneId}/${encodeURIComponent(file)}`;
}

// The URL of one background Tile (ADR-0017), served from its nested Pyramid path
// by the hardened multi-segment /assets resolver (issue #81).
function tileUrl(campaignId, sceneId, baseId, level, col, row) {
  return `/assets/${campaignId}/${sceneId}/tiles/${encodeURIComponent(baseId)}/${level}/${col}_${row}.webp`;
}

// The URL of a background's thumbnail Tile (ADR-0017, issue #86): the coarsest
// Pyramid Level's single Tile, so a Scene's library-row and header thumbnails
// preview the background without ever decoding the whole original. Returns null
// for a background with no Pyramid yet (a legacy Scene not yet opened to edit), so
// the caller renders an empty placeholder rather than fall back to the original.
function bgThumbUrl(campaignId, sceneId, background) {
  const tile = backgroundThumbnailTile(background);
  if (!tile) return null;
  return tileUrl(campaignId, sceneId, background.tiles.baseId, tile.level, tile.col, tile.row);
}

// The empty Tile layer for the background: a Scene-Space SVG (identical framing
// to the grid and Overlay layers, so Scene-Space coordinates stay exact for
// free) with three stacked groups, painted bottom-to-top:
//   - base:     the single coarsest Tile (whole map in one small image), ALWAYS
//               present — once decoded it never swaps, so a Level change can never
//               flash the background blank (ADR-0017 flicker fix);
//   - fallback: the `L+1` Level, a sharper-than-base cover under the detail;
//   - detail:   the display-matched Level on top.
// All three are filled and re-culled by cullBackgroundTiles(); the whole-image
// <img> path is gone (ADR-0017). A pre-tiling background (no descriptor yet)
// renders an empty layer rather than decoding the whole map.
function backgroundTileLayer(scene) {
  const bg = scene.background;
  // `width`/`height` are the native pixel size: as an in-flow replaced element the
  // SVG carries the Scene's intrinsic aspect, so the content-sized `.scene-canvas`
  // fits to it exactly the way the old whole-image <img> did (the absolute Object/
  // grid/fog layers then overlay it). The viewBox is Scene Space, so the culled
  // <image> Tiles land at their Scene-Space render rects.
  return `
    <svg class="tiles-layer" data-tiles width="${bg.w}" height="${bg.h}" viewBox="0 0 ${bg.w} ${bg.h}" preserveAspectRatio="none" aria-hidden="true">
      <g data-tiles-base></g>
      <g data-tiles-fallback></g>
      <g data-tiles-detail></g>
    </svg>`;
}

// The visible region of the Scene, in Scene Space, right now: intersect the stage
// viewport with the (pan/zoom-transformed) canvas and invert that back through the
// canvas's on-screen mapping. Returns null when the map is fully off-screen (or
// the canvas has no size yet) — nothing to decode. This is what bounds decode to
// roughly one viewport at any zoom.
function visibleSceneRect(bg) {
  const cr = canvasRect();
  if (!cr || cr.width === 0 || cr.height === 0) return null;
  const s = stageEl.getBoundingClientRect();
  const left = Math.max(s.left, cr.left);
  const right = Math.min(s.right, cr.right);
  const top = Math.max(s.top, cr.top);
  const bottom = Math.min(s.bottom, cr.bottom);
  if (right <= left || bottom <= top) return null;
  const x0 = ((left - cr.left) / cr.width) * bg.w;
  const x1 = ((right - cr.left) / cr.width) * bg.w;
  const y0 = ((top - cr.top) / cr.height) * bg.h;
  const y1 = ((bottom - cr.top) / cr.height) * bg.h;
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

// Reconcile one Tile group's DOM against the wanted set, keyed by level/col/row:
// drop the Tiles that scrolled out and append the ones that scrolled in, leaving
// the Tiles that stayed untouched — so an already-decoded Tile is never reloaded
// and a pan doesn't flicker.
const SVG_NS = 'http://www.w3.org/2000/svg';
function reconcileTiles(group, wanted, campaignId, sceneId, baseId) {
  if (!group) return;
  const wantKeys = new Set(wanted.map((t) => `${t.level}/${t.col}/${t.row}`));
  for (const node of Array.from(group.children)) {
    if (!wantKeys.has(node.dataset.tileKey)) node.remove();
  }
  const present = new Set(Array.from(group.children).map((n) => n.dataset.tileKey));
  for (const t of wanted) {
    const key = `${t.level}/${t.col}/${t.row}`;
    if (present.has(key)) continue;
    const img = document.createElementNS(SVG_NS, 'image');
    img.setAttribute('x', t.rect.x);
    img.setAttribute('y', t.rect.y);
    img.setAttribute('width', t.rect.w);
    img.setAttribute('height', t.rect.h);
    img.setAttribute('preserveAspectRatio', 'none');
    img.setAttribute('href', tileUrl(campaignId, sceneId, baseId, t.level, t.col, t.row));
    img.dataset.tileKey = key;
    group.appendChild(img);
  }
}

// Cull the background Tile layer to what the current pan/zoom actually shows:
// pick the display-matched Pyramid Level, insert only the Tiles intersecting the
// viewport at that Level, and paint the coarser `L+1` Level underneath (also
// culled) as a gap-filler. Runs on every view change (applyView / zoomAt), which
// the pan/wheel path funnels through one rAF flush — so re-culling is throttled to
// animation frames. Cheap and idempotent: a no-op when nothing scrolled in or out.
function cullBackgroundTiles() {
  const editing = editingScene();
  const scene = editing?.scene;
  const bg = scene?.background;
  const svg = stageEl.querySelector('[data-tiles]');
  if (!svg) return;
  const baseGroup = svg.querySelector('[data-tiles-base]');
  const fallbackGroup = svg.querySelector('[data-tiles-fallback]');
  const detailGroup = svg.querySelector('[data-tiles-detail]');
  if (!bg?.tiles) {
    reconcileTiles(baseGroup, [], '', '', '');
    reconcileTiles(fallbackGroup, [], '', '', '');
    reconcileTiles(detailGroup, [], '', '', '');
    return;
  }
  const campaignId = editing.campaign.id;
  const native = { w: bg.w, h: bg.h };
  const rect = visibleSceneRect(bg);
  if (!rect) {
    reconcileTiles(baseGroup, [], campaignId, scene.id, bg.tiles.baseId);
    reconcileTiles(fallbackGroup, [], campaignId, scene.id, bg.tiles.baseId);
    reconcileTiles(detailGroup, [], campaignId, scene.id, bg.tiles.baseId);
    return;
  }
  const maxLevel = levelCount(native) - 1;
  const cr = canvasRect();
  const dpr = window.devicePixelRatio || 1;
  // Device pixels per Scene-Space pixel, per axis — what selectLevel matches so it
  // decodes roughly one screen of pixels without looking soft.
  const xDensity = cr ? (cr.width / bg.w) * dpr : 1;
  const yDensity = cr ? (cr.height / bg.h) * dpr : 1;
  // Hysteresis on the detail Level, remembering the Level chosen last frame on the
  // SVG itself (so it resets naturally when the stage rebuilds for a new Scene).
  // A slow zoom parked on a Level boundary must not flip every frame — each flip
  // swaps the whole detail set and is exactly the flicker we're killing.
  const prevLevel = svg.dataset.level === undefined ? null : Number.parseInt(svg.dataset.level, 10);
  const level = selectLevelSticky(native, xDensity, yDensity, Number.isNaN(prevLevel) ? null : prevLevel);
  svg.dataset.level = String(level);
  const fallbackLevel = Math.min(level + 1, maxLevel);
  // The always-on coarse base: the single coarsest Tile covers the whole map, so
  // even mid-swap (detail + fallback both changing Level) there is never a blank
  // frame. It's keyed on maxLevel and so is never removed by a Level change —
  // decoded once, it stays put underneath everything.
  const base = [{ level: maxLevel, col: 0, row: 0, rect: tileRenderRect(native, maxLevel, 0, 0) }];
  const detail = tilesInRect(native, level, rect).map((t) => ({ ...t, level }));
  const fallback =
    fallbackLevel !== level
      ? tilesInRect(native, fallbackLevel, rect).map((t) => ({ ...t, level: fallbackLevel }))
      : [];
  reconcileTiles(baseGroup, base, campaignId, scene.id, bg.tiles.baseId);
  reconcileTiles(fallbackGroup, fallback, campaignId, scene.id, bg.tiles.baseId);
  reconcileTiles(detailGroup, detail, campaignId, scene.id, bg.tiles.baseId);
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
  if (cameraHidden) return ''; // the Camera row's eye is off — DM chrome only, the Viewer still crops to it
  const p = cameraRectPercents(cam, scene);
  const style = `left:${p.left};top:${p.top};width:${p.width};height:${p.height}`;
  // A locked Camera can't be dragged or resized: no handles, and the pointerdown
  // handler bows out. Resize handles only show once the Camera is the selection
  // (grabbed on the canvas or picked via its list row) — an unselected frame is
  // just the crop indicator. The frame is also inert outside the Select state —
  // visible for framing but ignoring the pointer, so fog/measure/ping gestures
  // reach the map beneath it.
  const locked = cameraLockedNow();
  const inert = activeTool !== 'select';
  const selected = cameraSelected && !locked && !inert;
  const handles = selected
    ? ['nw', 'ne', 'sw', 'se', 'e', 'w']
        .map((h) => `<span class="handle ${h}" data-handle="${h}"></span>`)
        .join('')
    : '';
  // The frame marks which edge is the Viewer's top, so the DM always reads the
  // orientation at a glance — the DM stage itself never turns (ticket 12). The
  // marker rides the edge that ends up at screen-top for the current rotation:
  // top at 0, right at 90, bottom at 180, left at 270 (CW steps).
  const topEdge = viewerTopEdge(cam.rotation);
  return `
    <div class="camera${locked ? ' is-locked' : ''}${inert ? ' is-inert' : ''}${selected ? ' is-selected' : ''}" data-camera style="${style}">
      <span class="cam-top cam-top--${topEdge}" aria-hidden="true"></span>
      <span class="cam-label">${locked ? '<span class="cam-lock" aria-hidden="true">🔒</span> ' : ''}Camera · <span class="mono" data-zoom>${zoomPct(cam, scene)}%</span></span>
      ${handles}
    </div>`;
}

// The Select-tool panel for the picked Camera: the two rotation chips (CW/CCW in
// 90° steps, the chip idiom — no free rotation, ticket 12) and the zoom readout.
// Pan/zoom happen on the map (drag the frame, its handles); lock lives on the
// pinned Camera row. A locked Camera can't be rotated either — the chips fall
// away, matching the frame's disabled drag.
function cameraSelectionBody(scene) {
  const cam = scene.camera ?? defaultCamera(scene.background);
  const locked = cameraLockedNow();
  const deg = cam.rotation ?? 0;
  const orient =
    deg === 0
      ? 'upright'
      : `turned ${deg}° — the highlighted frame edge is the Viewer’s top`;
  const chips = locked
    ? ''
    : `<div class="cam-rotate">
        <button type="button" class="chip chip--cam sel-chip" data-cam-rotate="ccw"
            title="Rotate the Viewer a quarter turn anticlockwise">${ICON_ROTATE_CCW} CCW</button>
        <button type="button" class="chip chip--cam sel-chip" data-cam-rotate="cw"
            title="Rotate the Viewer a quarter turn clockwise">${ICON_ROTATE_CW} CW</button>
      </div>`;
  return `
    <div class="inspector-body">
      <div class="sel-focus">
        <span class="sel-focus-name">Camera</span>
        <span class="mono sel-focus-size" data-zoom>${zoomPct(cam, scene.background)}%</span>
      </div>
      <p class="insp-sub">Drag the frame to pan, its handles to zoom. ${
        locked ? 'The Camera is locked — unlock it on its row below to move or turn it.' : `It is ${orient}.`
      }</p>
      ${chips}
    </div>`;
}

// --- rendering -------------------------------------------------------------

// Full-render phases, in order. render() calls them all; the perf harness below
// times them individually. Each is zero-arg and reads module state directly.
const RENDER_PHASES = [
  ['reconcileEditing', reconcileEditing],
  ['pruneSelection', pruneSelection],
  ['syncPingScene', syncPingScene],
  ['renderPresentStatus', renderPresentStatus],
  ['renderToolbar', renderToolbar],
  ['renderGoLiveSpark', renderGoLiveSpark],
  ['renderStage', renderStage],
  ['renderInspector', renderInspector],
  ['renderLibrary', renderLibrary],
  ['renderStatusbar', renderStatusbar],
];

// Opt-in render profiling. Turn on from the DevTools console with
//   localStorage.setItem('ef:perf', '1')   (then reload), or  window.__efPerf = true
// and every render logs a per-phase breakdown so the "almost unusable" lag can be
// traced to the phase that actually dominates. Off by default — zero overhead.
function renderPerfOn() {
  if (window.__efPerf) return true;
  try {
    return localStorage.getItem('ef:perf') === '1';
  } catch {
    return false;
  }
}

function render() {
  if (!renderPerfOn()) {
    for (const [, fn] of RENDER_PHASES) fn();
    return;
  }
  const t0 = performance.now();
  const breakdown = [];
  for (const [name, fn] of RENDER_PHASES) {
    const s = performance.now();
    fn();
    breakdown.push([name, +(performance.now() - s).toFixed(2)]);
  }
  const total = +(performance.now() - t0).toFixed(2);
  const top = breakdown
    .filter(([, ms]) => ms >= 0.5)
    .sort((a, b) => b[1] - a[1])
    .map(([name, ms]) => `${name} ${ms}ms`)
    .join(', ');
  console.log(`[render ${total}ms] ${top}`);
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
// Space, so it lines up with the background at any display size. It sits
// directly on the map, under the whole Object stack and the fog — content
// covers it, fog swallows it. Hidden means hidden — both views, no muted
// ghost (user ruling, 2026-07-21, superseding spec story 23's DM-only
// residue). The one exception: the Grid config tab peeks a muted ghost
// through while it's open, because tuning an invisible grid is a trap —
// the show-wall-lines rule.
function gridLayer(grid, scene) {
  const g = normalizeGrid(grid);
  const tuning = activeTool === 'config' && configTab === 'grid';
  if (!g.showOnViewer && !tuning) return '';
  return `
    <svg class="grid-layer" viewBox="0 0 ${scene.w} ${scene.h}" preserveAspectRatio="none"
         aria-hidden="true"${g.showOnViewer ? '' : ' data-dm-only'}>
      <path class="grid-lines" d="${gridPath(g, scene.w, scene.h)}" vector-effect="non-scaling-stroke"
            style="--grid-color:${g.color};--grid-line-width:${g.lineWidth};--grid-opacity:${g.opacity}" />
    </svg>`;
}

// One Measurement's layer contents: its grid-cell highlight (under the outline)
// plus the shape itself, tagged with the selection/hidden classes. Shared by the
// full render and the in-place repaint during a move drag, so the two can never
// describe a different shape.
function measurementLayerContent(grid, scene, m) {
  const highlight = m.highlight && m.visible !== false ? measurementCellsSvg(grid, scene, m) : '';
  const extra =
    (selection.has(m.id) ? ' is-selected' : '') +
    (m.visible === false ? ' is-hidden' : '') +
    (m.locked ? ' is-locked' : '');
  const svg = measurementSvg(grid, m);
  return highlight + (extra ? svg.replace('<g class="measure', `<g class="measure${extra}`) : svg);
}

// A Measurement rendered as its own Scene-Space SVG layer, so it can sit at its
// own z-position inside the Object stack (an overlay may paint above one
// Measurement and below another). DM-only ones read violet, shared ones azure —
// the same markup the Viewer renders for shared ones.
function measurementLayerSvg(grid, scene, m) {
  return `
    <svg class="measure-layer" data-object-svg="${m.id}" viewBox="0 0 ${scene.w} ${scene.h}"
         preserveAspectRatio="none" aria-hidden="true">${measurementLayerContent(grid, scene, m)}</svg>`;
}

// The Scene's Object stack in z-order (array order), with the Fog canvas emitted
// at the Fog marker's slot (ADR-0008) so Objects below it sit under the fog tint
// and Objects above it float over. Two-axis rendering (DESIGN.md): hidden ⇒ gone
// from the map — though it stays as a faded ghost while a tool that could
// re-show it is open, so it can be re-found; DM-only overlays go semi-opaque
// (Measurements recolour violet via their shared class instead).
//
// Lighting splits the below-fog stack (ADR-0009): map content (overlays, litBy
// Text/Drawings) paints under the multiply lighting canvas and darkens;
// signals (Measurements, exempt Text/Drawings) paint over it at full strength.
// The relative z-order inside each half is preserved — the exemption is
// exactly the "signals render above the lighting layer" trade recorded in the
// ADR. At full-white ambient the multiply is an identity, so the canvas is
// skipped and the stage renders exactly as it did before lighting existed.
function objectStackLayers(scene, campaign) {
  const grid = normalizeGrid(scene.grid);
  const editing = isSelectTool();
  const reachable = isSelectTool() || isMeasureTool();
  const layer = (o) => {
      if (o.type === 'text') {
        // Ghosts while a tool that can act on it is open — Select or its own
        // tool — mirroring the Measurement rule below.
        if (o.visible === false && !(isSelectTool() || isTextTool())) return '';
        return textLayerSvg(scene.background, o);
      }
      if (o.type === 'drawing') {
        // The same ghost rule as a Text: Select or the Drawing tool keeps it findable.
        if (o.visible === false && !(isSelectTool() || isDrawTool())) return '';
        return drawingLayerSvg(scene.background, o);
      }
      if (o.type === 'overlay') {
        if (!o.visible && !editing) return '';
        const p = rectPercents(o, scene.background);
        const spin = o.rotation ? `;transform:rotate(${o.rotation}deg)` : '';
        const fade = o.opacity < 1 ? `;--obj-opacity:${o.opacity}` : '';
        const style = `left:${p.left};top:${p.top};width:${p.width};height:${p.height}${spin}${fade}`;
        return `<img class="stage-overlay${o.visible ? '' : ' is-hidden'}${o.shared ? '' : ' is-dm-only'}" data-overlay="${o.id}"
                  src="${bgUrl(campaign.id, scene.id, o.file)}" style="${style}"
                  draggable="false" alt="" aria-hidden="true" />`;
      }
      if (o.type === 'measurement') {
        if (o.visible === false && !reachable) return '';
        return measurementLayerSvg(grid, scene.background, o);
      }
      if (o.type === 'effect') {
        // Live z-order (ADR-0019): each Effect is its own painted canvas at its
        // stack slot, so the DM can drag it above or below Fog and other
        // Objects. Hidden vanishes from the map but keeps a findable ghost while
        // Select or the Effect tool is open (the Text/Drawing ghost rule).
        if (o.visible === false && !(isSelectTool() || isEffectTool())) return '';
        return effectLayerHtml(o);
      }
      return '';
  };
  const { lit, unlit, aboveFog } = partitionForLighting(renderObjects(scene));
  const lightCanvas = lightingIdle(scene.lighting)
    ? ''
    : '<canvas class="light-layer" data-light aria-hidden="true"></canvas>';
  const fogCanvas = scene.fog ? '<canvas class="fog-layer" data-fog aria-hidden="true"></canvas>' : '';
  return [...lit.map(layer), lightCanvas, ...unlit.map(layer), fogCanvas, ...aboveFog.map(layer)].join('');
}

// One Effect Region's painted layer: a Scene-Space-stretched <canvas> at the
// Effect's own stack slot (ADR-0019), painted by paintDmEffects after the stage
// settles. A DM-only Effect goes semi-opaque on the DM View (the overlay
// is-dm-only signal) and never reaches the Viewer; a Hidden one keeps a faded
// ghost while its tool is open. The glow renders at true strength above the
// lighting multiply — the DM sees exactly what players see.
function effectLayerHtml(o) {
  const cls = [
    'effect-layer',
    o.visible === false ? 'is-hidden' : '',
    o.shared ? '' : 'is-dm-only',
    selection.has(o.id) ? 'is-selected' : '',
  ]
    .filter(Boolean)
    .join(' ');
  return `<canvas class="${cls}" data-effect="${o.id}" aria-hidden="true"></canvas>`;
}

// Every Effect Region's edit chrome, one HTML layer above the stack — the
// invisible hit surface (the region's bounds box) that picks and moves the
// region (the glow itself is DM-visible content, not a grabbable target), plus,
// for a selected single region, its shape's edit grips: a circle gets a rim
// resize grip; a rect gets the Overlay resize handles and a rotate arm on a
// CSS-rotated frame (#101); a polygon has none — it is movable, not resizable
// (its geometry is the traced chain, #100). Grips only under Select or the
// Effect tool, never on a locked one (the Light-ring rule). Armed by CSS only
// under those tools; a hidden Effect keeps a findable hit area while its tool is
// open, matching its ghost.
const RECT_HANDLES = ['nw', 'ne', 'sw', 'se', 'e', 'w', 'n', 's'];
function effectChromeLayer(scene) {
  const bg = scene.background;
  const single = singleSelected();
  const pct = (v, size) => (v / size) * 100;
  const items = sceneEffects(scene)
    .map((o) => {
      if (o.visible === false && !(isSelectTool() || isEffectTool())) return '';
      const selected = selection.has(o.id);
      const editable = selected && single?.id === o.id && !o.locked;
      // A rect's hit surface is its own (possibly spun) frame — the unrotated box
      // CSS-rotated about its centre, mirroring an Overlay's edit frame — so the
      // grabbable area tracks the visible rotated region, and its resize handles
      // and rotate arm live inside the frame and turn with it.
      if (o.shape.type === 'rect') {
        const s = o.shape;
        const cls = [
          'effect-hit',
          'is-rect',
          selected ? 'is-selected' : '',
          o.locked ? 'is-locked' : '',
          o.visible === false ? 'is-hidden' : '',
          o.shared ? '' : 'is-dm-only',
        ]
          .filter(Boolean)
          .join(' ');
        const spin = s.rotation ? `;transform:rotate(${s.rotation}deg)` : '';
        const handles = editable
          ? RECT_HANDLES.map((h) => `<span class="handle ${h}" data-effect-handle="${h}"></span>`).join('') +
            // The rotate arm reuses the Overlay/selection rotate-arm chrome verbatim
            // (its stem + round grabber), living inside the spun frame so it turns
            // with the rect; only its data hook differs (ADR-0019).
            `<div class="rotate-arm"><span class="rotate-stem"></span>
               <span class="handle--rotate" data-effect-rotate title="Drag to rotate — hold Shift to snap to 45°"></span></div>`
          : '';
        return `<div class="${cls}" data-effect-hit="${o.id}"
            style="left:${pct(s.x, bg.w)}%;top:${pct(s.y, bg.h)}%;width:${pct(s.w, bg.w)}%;height:${pct(s.h, bg.h)}%${spin}">${handles}</div>`;
      }
      const b = effectBounds(o);
      const cls = [
        'effect-hit',
        o.shape.type === 'polygon' ? 'is-poly' : '', // a rectangular bounds hit, not a circle's disc
        selected ? 'is-selected' : '',
        o.locked ? 'is-locked' : '',
        o.visible === false ? 'is-hidden' : '',
        o.shared ? '' : 'is-dm-only',
      ]
        .filter(Boolean)
        .join(' ');
      const hit = `<div class="${cls}" data-effect-hit="${o.id}"
          style="left:${pct(b.x, bg.w)}%;top:${pct(b.y, bg.h)}%;width:${pct(b.w, bg.w)}%;height:${pct(b.h, bg.h)}%"></div>`;
      // Only a circle carries a rim resize grip; a polygon reshapes by re-tracing.
      const grip =
        o.shape.type === 'circle' && editable
          ? `<span class="handle effect-radius-grip" data-effect-grip="${o.id}"
              style="left:${pct(o.shape.x + o.shape.r, bg.w)}%;top:${pct(o.shape.y, bg.h)}%"></span>`
          : '';
      return hit + grip;
    })
    .join('');
  return items ? `<div class="effect-chrome" data-effect-chrome>${items}</div>` : '';
}

// The in-progress circle Effect placement, previewed on its own canvas until the
// release commits it (object/add). Present only while the circle Effect variant
// is open, so there is always a surface to paint the centre→radius drag into —
// the measurePreviewLayer idiom, painting the real feathered glow so the DM sees
// exactly what they're drawing. The polygon variant traces instead (its preview
// is effectTracePreviewLayer).
function effectPreviewLayer(scene) {
  if (!isEffectTool() || isEffectPolygonTool()) return '';
  return `<canvas class="effect-layer effect-preview" data-effect-preview aria-hidden="true"></canvas>`;
}

// The in-progress polygon Effect trace (#100): the placed chain as a translucent
// draft fill in the tool's colour, a rubber band to the cursor, a dot per placed
// vertex (the start dot larger — it is the close-the-region target), rebuilt
// from effectTrace/effectTraceHover here so an echo's re-render mid-trace
// repaints it whole (the wallPreviewLayer idiom). Only present under the polygon
// variant.
function effectTracePreviewLayer(scene) {
  if (!isEffectPolygonTool()) return '';
  return `<div class="effect-trace-preview" data-effect-trace aria-hidden="true">${effectTraceContent(scene.background)}</div>`;
}

function effectTraceContent(bg) {
  const d = effectTrace;
  if (!d) return '';
  const h = effectTraceHover;
  const color = normalizeEffect(effectTool).color;
  // The live outline: the placed vertices plus the point under the cursor (the
  // start itself when the hover is snapped to close). The draft fill previews the
  // region the trace will enclose without the cost of the feather mask.
  const live = h ? [...d.points, h.closing ? d.points[0] : h.p] : d.points;
  const coords = live.map((p) => `${p.x},${p.y}`).join(' ');
  const fill = live.length >= 3 ? `<polygon class="effect-draft-fill" points="${coords}" style="fill:${color}" />` : '';
  const line = live.length >= 2 ? `<polyline class="effect-draft-line" points="${coords}" />` : '';
  const dots = d.points
    .map(
      (p, i) =>
        `<span class="effect-draft-vertex${i === 0 ? ' is-start' : ''}" style="left:${(p.x / bg.w) * 100}%;top:${(p.y / bg.h) * 100}%"></span>`,
    )
    .join('');
  return `<svg class="effect-draft" viewBox="0 0 ${bg.w} ${bg.h}" preserveAspectRatio="none">${fill}${line}</svg>${dots}`;
}

// Repaint just the polygon-trace preview in place, mid-trace — no stage rebuild
// (the paintWallPreview idiom).
function paintEffectTracePreview() {
  const layer = stageEl.querySelector('[data-effect-trace]');
  const bg = editingScene()?.scene.background;
  if (layer && bg) layer.innerHTML = effectTraceContent(bg);
}

// Paint every Effect Region's canvas after the stage settles — the arcane
// shimmer per region (ADR-0019), at the shared local clock `t` (null paints the
// still field: the first frame, and the reduced-motion fallback). Synchronous,
// like the lighting buffer: pure canvas, no files to load. The animation loop
// (dmEffectTick) re-drives these every frame while any region animates.
function paintDmEffects(scene, t = null) {
  const effects = sceneEffects(scene);
  for (const canvas of stageEl.querySelectorAll('[data-effect]')) {
    const o = effects.find((e) => e.id === canvas.dataset.effect);
    if (o) paintEffect(canvas, { effect: o, background: scene.background, onViewer: false, t });
  }
}

// One Text's layer contents: the shared SVG markup tagged with the selection /
// hidden-ghost / DM-only classes (a DM-only Text dims like an overlay — its fill
// is the DM's own colour choice, so it never recolours like a Measurement).
// While its inline editor is open the idle render steps aside (is-editing).
// Shared by the full render and the in-place repaint during a drag.
function textLayerContent(t) {
  const extra = [
    selection.has(t.id) ? 'is-selected' : '',
    t.visible === false ? 'is-hidden' : '',
    !t.shared ? 'is-dm-only' : '',
    t.locked ? 'is-locked' : '',
    textEdit?.id === t.id ? 'is-editing' : '',
  ]
    .filter(Boolean)
    .join(' ');
  return textSvg(t, extra);
}

// A Text rendered as its own Scene-Space SVG layer, so it sits at its Object's
// slot in the stack like a Measurement (ADR-0007).
function textLayerSvg(bg, t) {
  return `
    <svg class="text-layer" data-object-svg="${t.id}" viewBox="0 0 ${bg.w} ${bg.h}"
         preserveAspectRatio="none" aria-hidden="true">${textLayerContent(t)}</svg>`;
}

// One Drawing's layer contents: the shared SVG markup tagged with the
// selection / hidden-ghost / DM-only classes (a DM-only Drawing dims like an
// overlay — its stroke colour is the DM's own choice, so it never recolours
// like a Measurement). Shared by the full render and the in-place repaint
// during a drag.
function drawingLayerContent(d) {
  const extra = [
    selection.has(d.id) ? 'is-selected' : '',
    d.visible === false ? 'is-hidden' : '',
    !d.shared ? 'is-dm-only' : '',
    d.locked ? 'is-locked' : '',
  ]
    .filter(Boolean)
    .join(' ');
  return drawingSvg(d, extra);
}

// A Drawing rendered as its own Scene-Space SVG layer, so it sits at its
// Object's slot in the stack like a Text (ADR-0007).
function drawingLayerSvg(bg, d) {
  return `
    <svg class="drawing-layer" data-object-svg="${d.id}" viewBox="0 0 ${bg.w} ${bg.h}"
         preserveAspectRatio="none" aria-hidden="true">${drawingLayerContent(d)}</svg>`;
}

// The edit surface for Drawings, mirroring the Text frames: a transparent
// frame over each Drawing's padded stroke box, grabbed to move, with corner
// handles that scale the whole path — thickness included — uniformly (single
// pick only; no side handles, a Drawing has no independent axes). Only
// rendered under the Select tool; a locked Drawing's frame is pointer-inert (CSS).
function drawingEditLayer(scene) {
  const single = singleSelected();
  return sceneDrawings(scene)
    .map((d) => {
      const p = rectPercents(drawingRect(d), scene.background);
      const spin = d.rotation ? `;transform:rotate(${d.rotation}deg)` : '';
      const style = `left:${p.left};top:${p.top};width:${p.width};height:${p.height}${spin}`;
      const selected = selection.has(d.id);
      const handles =
        selected && single?.id === d.id && !d.locked
          ? ['nw', 'ne', 'sw', 'se'].map((h) => `<span class="handle ${h}" data-handle="${h}"></span>`).join('')
          : '';
      return `<div class="overlay-frame drawing-frame${selected ? ' is-selected' : ''}${d.visible ? '' : ' is-hidden'}${d.locked ? ' is-locked' : ''}"
                data-drawing-frame="${d.id}" style="${style}">${handles}</div>`;
    })
    .join('');
}

// The in-progress stroke, previewed on its own topmost layer until the release
// commits it to the pass's Drawing (ticket 05). Only present while the Drawing
// tool is open, so there is always a surface to paint the drag into.
function drawPreviewLayer(bg) {
  if (!isDrawTool()) return '';
  return `
    <svg class="drawing-layer" data-draw-preview viewBox="0 0 ${bg.w} ${bg.h}"
         preserveAspectRatio="none" aria-hidden="true"></svg>`;
}

// The edit surface for Texts, mirroring the overlay frames: a transparent frame
// over each Text's derived box, grabbed to move, with corner handles that scale
// the font and side handles that set the wrap width (single pick only). Only
// rendered under the Select tool; a locked Text's frame is pointer-inert (CSS).
function textEditLayer(scene) {
  const single = singleSelected();
  return sceneTexts(scene)
    .map((t) => {
      const p = rectPercents(textRect(t), scene.background);
      const spin = t.rotation ? `;transform:rotate(${t.rotation}deg)` : '';
      const style = `left:${p.left};top:${p.top};width:${p.width};height:${p.height}${spin}`;
      const selected = selection.has(t.id);
      const handles =
        selected && single?.id === t.id && !t.locked
          ? ['nw', 'ne', 'sw', 'se', 'e', 'w']
              .map((h) => `<span class="handle ${h}" data-handle="${h}"></span>`)
              .join('')
          : '';
      return `<div class="overlay-frame text-frame${selected ? ' is-selected' : ''}${t.visible ? '' : ' is-hidden'}${t.locked ? ' is-locked' : ''}"
                data-text-frame="${t.id}" style="${style}">${handles}</div>`;
    })
    .join('');
}

// The in-progress Measurement draw, previewed on its own topmost layer until the
// release commits it to the stack (object/add). Only present while the Measure
// tool is open, so there is always a surface to paint the drag into.
function measurePreviewLayer(scene) {
  if (!isMeasureTool()) return '';
  const grid = normalizeGrid(editingScene()?.scene.grid);
  const preview = measureDrag?.preview ? measurementSvg(grid, measureDrag.preview) : '';
  return `
    <svg class="measure-layer" data-measure-preview viewBox="0 0 ${scene.w} ${scene.h}"
         preserveAspectRatio="none" aria-hidden="true">${preview}</svg>`;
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

// Every Light's marker, in every tool — the DM's only fix on where the rig
// sits, since a light's glow is invisible at full ambient and a switched-off
// one paints nothing at all (ADR-0009: markers are DM chrome, never on the
// Viewer). States echo the row/handle signal language: off dims and hollows
// the flame, DM-only wears the violet signal, hidden always shows a faded
// ghost (ticket 09 — regardless of tool). The selected Light also wears its
// radius ring, with a grip on the ring's east point to resize (Select or the
// Light tool, never on a locked one — the overlay-handle rule).
function lightMarkerLayer(scene) {
  const bg = scene.background;
  const grid = normalizeGrid(scene.grid);
  const single = singleSelected();
  const markers = sceneLights(scene)
    .map((o) => {
      const selected = selection.has(o.id);
      const cls = [
        selected ? ' is-selected' : '',
        o.lit === false ? ' is-unlit' : '',
        !o.shared ? ' is-dm-only' : '',
        o.visible === false ? ' is-hidden' : '',
        o.locked ? ' is-locked' : '',
      ].join('');
      const ring =
        selected && single?.id === o.id
          ? (() => {
              const r = lightRadiusPixels(grid, o);
              const ring = `<div class="light-ring" style="left:${((o.x - r) / bg.w) * 100}%;top:${((o.y - r) / bg.h) * 100}%;width:${((r * 2) / bg.w) * 100}%;height:${((r * 2) / bg.h) * 100}%"></div>`;
              const grip = o.locked
                ? ''
                : `<span class="handle light-radius-grip" data-light-grip="${o.id}" style="left:${((o.x + r) / bg.w) * 100}%;top:${(o.y / bg.h) * 100}%"></span>`;
              return ring + grip;
            })()
          : '';
      return `${ring}<button type="button" class="light-marker${cls}" data-light-marker="${o.id}"
                style="left:${(o.x / bg.w) * 100}%;top:${(o.y / bg.h) * 100}%"
                title="${esc(objectDisplayName(o))}" aria-label="${esc(objectDisplayName(o))}">${ICON_FLAME}</button>`;
    })
    .join('');
  return markers ? `<div class="light-markers" data-light-markers>${markers}</div>` : '';
}

// The party chips, one Scene-Space SVG above the stack — DM chrome like the
// Light markers (ADR-0013: players never see a chip, so the Viewer renders none
// of this). Each chip is circular, one grid cell across, filled with the
// Token's colour with its label centred (tokenSvg, the pure core). A hidden
// Token keeps a faded ghost chip whatever tool is active (the Light/Door
// precedent), so it stays findable. The layer never eats pointer events itself;
// each chip's disc does, armed by CSS only under the Select and Token tools —
// that disc is how a chip is picked (the wall-line idiom).
function tokenChipLayer(scene) {
  const bg = scene.background;
  const cellPx = normalizeGrid(scene.grid).cell;
  const single = singleSelected();
  const chips = sceneTokens(scene)
    .map((o) => tokenSvg(o, { cellPx, selected: selection.has(o.id) && single?.id === o.id }))
    .join('');
  return chips
    ? `<svg class="token-layer" data-token-layer viewBox="0 0 ${bg.w} ${bg.h}"
         preserveAspectRatio="none" aria-hidden="true">${chips}</svg>`
    : '';
}

// Every visible Wall's segment chain, one Scene-Space SVG above the stack —
// DM chrome like the Light markers (ADR-0010: players never see wall lines,
// so the Viewer renders none of this, and the dedicated wall colour lives in
// CSS, deliberately outside the azure/DM-violet signal palette). Hidden
// removes the line outright, no ghost: a hidden Wall blocks nothing, and its
// list row is the way back to it. The layer itself never eats pointer events;
// each chain's invisible fat hit stroke does, armed by CSS only under the
// Select and Wall tools (ticket 04) — that stroke is how a wall line is picked.
function wallLineLayer(scene) {
  const bg = scene.background;
  // Doors ride the same chrome layer in their own amber (ticket 05), drawn
  // after the walls so a Door plugging a wall gap paints over the joint.
  const chains = renderObjects(scene)
    .filter((o) => (o.type === 'wall' || o.type === 'door') && o.visible !== false)
    .sort((a, b) => (a.type === 'door') - (b.type === 'door'))
    .map((o) => {
      const cls = [selection.has(o.id) ? 'is-selected' : '', o.locked ? 'is-locked' : ''].filter(Boolean).join(' ');
      return o.type === 'wall' ? wallSvg(o, cls) : doorSvg(o, cls);
    })
    .join('');
  return chains
    ? `<svg class="wall-layer" data-wall-layer viewBox="0 0 ${bg.w} ${bg.h}"
         preserveAspectRatio="none" aria-hidden="true">${chains}</svg>`
    : '';
}

// The Wall tool's tracing chrome (ticket 03): the placed chain plus a rubber
// band to the cursor in wall colour, a counter-scaled dot per placed vertex
// (the start dot larger — it is the close-the-loop target), and the
// endpoint-snap ring over whatever open end the next click would land on
// exactly. Only present while the Wall tool is open; content is rebuilt from
// wallDraw/wallHover here so an echo's re-render mid-trace repaints it whole.
function wallPreviewLayer(bg) {
  if (!isWallTool()) return '';
  return `<div class="wall-preview" data-wall-preview aria-hidden="true">${wallPreviewContent(bg)}</div>`;
}

function wallPreviewContent(bg) {
  const d = wallDraw;
  const h = wallHover;
  if (!d && !h?.snap) return '';
  let path = '';
  let dots = '';
  if (d) {
    // Each placed segment paints in its own type — walls in the wall hue, doors
    // in door amber (the `is-door` class) — so an interleaved trace reads
    // honestly as you lay it down (ticket 96). The live rubber band to the
    // cursor takes the current mode; when the hover snaps to the chain's own
    // start, that band IS the closing run.
    const segs = [];
    for (let i = 1; i < d.points.length; i++) {
      segs.push({ a: d.points[i - 1], b: d.points[i], door: d.segTypes[i - 1] === 'door' });
    }
    if (h) segs.push({ a: d.points.at(-1), b: h.p, door: d.mode === 'door' });
    path = segs
      .filter((s) => s.a && s.b)
      .map((s) => `<path class="${s.door ? 'is-door' : ''}" d="M ${s.a.x} ${s.a.y} L ${s.b.x} ${s.b.y}" />`)
      .join('');
    dots = d.points
      .map(
        (p, i) =>
          `<span class="wall-draft-vertex${i === 0 ? ' is-start' : ''}" style="left:${(p.x / bg.w) * 100}%;top:${(p.y / bg.h) * 100}%"></span>`,
      )
      .join('');
  }
  const ring = h?.snap
    ? `<span class="wall-snap-ring" style="left:${(h.snap.x / bg.w) * 100}%;top:${(h.snap.y / bg.h) * 100}%"></span>`
    : '';
  return `<svg class="wall-layer wall-draft" viewBox="0 0 ${bg.w} ${bg.h}" preserveAspectRatio="none">${path}</svg>${dots}${ring}`;
}

// The Door tool's drawing chrome (ticket 05): the press-drag segment as a
// dashed amber draft, plus the snap ring over whatever wall end or corner the
// nearest endpoint would land on exactly (the wall-preview idiom — rebuilt
// from doorDraw/doorHover inside renderStage so an echo's re-render mid-drag
// repaints it whole).
function doorPreviewLayer(bg) {
  if (!isDoorTool()) return '';
  return `<div class="wall-preview" data-door-preview aria-hidden="true">${doorPreviewContent(bg)}</div>`;
}

function doorPreviewContent(bg) {
  const d = doorDraw;
  const h = doorHover;
  const convert = doorConvertSegment();
  if (!d && !h?.snap && !convert) return '';
  const path = d?.b ? `<path d="M ${d.a.x} ${d.a.y} L ${d.b.x} ${d.b.y}" />` : '';
  // The hovered wall segment lit up in door amber — the "click converts
  // *this*" affordance (ticket 06), resolved live from the Scene so an echo's
  // re-render mid-hover repaints the truth, not a stale segment.
  const highlight = convert
    ? `<path class="door-convert" d="M ${convert.a.x} ${convert.a.y} L ${convert.b.x} ${convert.b.y}" />`
    : '';
  const ring = h?.snap
    ? `<span class="wall-snap-ring" style="left:${(h.snap.x / bg.w) * 100}%;top:${(h.snap.y / bg.h) * 100}%"></span>`
    : '';
  return `<svg class="wall-layer door-draft" viewBox="0 0 ${bg.w} ${bg.h}" preserveAspectRatio="none">${highlight}${path}</svg>${ring}`;
}

// The hovered conversion target as a live segment, or null — re-resolved from
// the Scene per paint (never cached geometry): a wall reshaped under the
// hover by an echo drops or moves the highlight honestly.
function doorConvertSegment() {
  if (!doorConvert) return null;
  const scene = editingScene()?.scene;
  const wall = scene && sceneWalls(scene).find((o) => o.id === doorConvert.id);
  if (!wall || wall.locked || wall.visible === false) return null;
  return wallSegments(wall)[doorConvert.segIndex] ?? null;
}

// Every Door wears a small door-in-a-circle chip at its midpoint — the
// light-marker idiom (Jess's ask, 2026-07-22): an Open Door's line fades to a
// near-invisible ghost, so the marker is what stays findable and pickable at
// any zoom, and its border echoes the header chip (solid Closed, dashed
// Open). A span, not a button — the Select dispatcher steps aside for
// buttons; carrying data-door-id instead routes a press on it exactly like a
// press on the line (pick, drag moves the whole Door, quick double-press
// swings it) under both the Select and Door tools. A locked Door's marker is
// pointer-inert (row-pick only, the door-hit rule); a hidden Door always
// ghosts its marker (ticket 09) — the Walls statusbar toggle suppresses the
// whole door-markers layer when off (no-wall-lines CSS rule).
function doorMarkerLayer(scene) {
  const bg = scene.background;
  const markers = sceneDoors(scene)
    .map((o) => {
      const [a, b] = o.points;
      if (!a || !b) return '';
      const cls = [
        selection.has(o.id) ? ' is-selected' : '',
        o.open ? ' is-open' : '',
        o.visible === false ? ' is-hidden' : '',
        o.locked ? ' is-locked' : '',
      ].join('');
      return `<span class="door-marker${cls}" data-door-id="${o.id}"
          style="left:${((a.x + b.x) / 2 / bg.w) * 100}%;top:${((a.y + b.y) / 2 / bg.h) * 100}%"
          title="${esc(objectDisplayName(o))}">${ICON_DOOR}</span>`;
    })
    .join('');
  return markers ? `<div class="door-markers" data-door-markers>${markers}</div>` : '';
}

// Vertex grips for the single picked Wall (ticket 04) — the Google Maps
// polygon idiom, identical under the Select and Wall tools: drag a grip to
// move its corner, tap it to delete it, tap the line between to grow one
// there, drag the line to slide the whole chain. Locked shows no grips (its
// line is unpickable too), and a hidden Wall has no line to edit. The layer
// renders topmost so a grip is never buried under an overlay's edit frame.
function wallGripLayer(scene) {
  const o = singleSelected();
  const isDoor = o?.type === 'door';
  if ((o?.type !== 'wall' && !isDoor) || o.locked || o.visible === false) return '';
  const bg = scene.background;
  // A Door's two endpoint grips are the same machinery re-inked amber; a tap
  // can't delete one (the pure core refuses below two points), so its title
  // only promises the drag.
  const title = isDoor ? 'Drag to move this end' : 'Drag to move this corner — click to remove it';
  const points = isDoor ? normalizeDoor(o).points : normalizeWall(o).points;
  const grips = points
    .map(
      (p, i) =>
        `<span class="handle wall-vertex" data-wall-vertex="${i}"
           style="left:${(p.x / bg.w) * 100}%;top:${(p.y / bg.h) * 100}%"
           title="${title}"></span>`,
    )
    .join('');
  return grips ? `<div class="wall-grips${isDoor ? ' door-grips' : ''}" data-wall-grips>${grips}</div>` : '';
}

// The edit surface for Overlays: a transparent frame over each overlay that the
// DM grabs to move (body) or scale (corner/edge handles), only rendered while the
// Select tool (the neutral pointer) is active. The selected overlay shows
// handles; the rest just show a hairline bound. Sits above the Camera frame so
// overlays stay grabbable in edit mode. In every other tool nothing here renders,
// so overlays can never be dragged mid-gesture (placement is edit-time only per
// spec story 13).
function overlayEditLayer(scene) {
  const handleNames = ['nw', 'ne', 'sw', 'se', 'e', 'w', 'n', 's'];
  const single = singleSelected();
  return sceneOverlays(scene)
    .map((o) => {
      const locked = o.locked;
      const selected = selection.has(o.id);
      const p = rectPercents(o, scene.background);
      const spin = o.rotation ? `;transform:rotate(${o.rotation}deg)` : '';
      const style = `left:${p.left};top:${p.top};width:${p.width};height:${p.height}${spin}`;
      // Resize handles only when this overlay is the whole selection (resize is
      // single-object only). A locked Overlay shows no handles and its frame is
      // pointer-inert (CSS), so clicks pass through to what's beneath (ticket 03).
      const handles = selected && single?.id === o.id && !locked
        ? handleNames.map((h) => `<span class="handle ${h}" data-handle="${h}"></span>`).join('')
        : '';
      return `<div class="overlay-frame${selected ? ' is-selected' : ''}${o.visible ? '' : ' is-hidden'}${locked ? ' is-locked' : ''}"
                data-overlay="${o.id}" style="${style}">${handles}</div>`;
    })
    .join('');
}

// Resize handles for the selected Measurement: a round grip on each endpoint —
// dragging the end re-aims/resizes the shape, dragging the origin moves its
// anchor. Only under the Select tool, and never on a locked one (its dashed
// outline still marks the selection). Positioned as percentages of Scene Space
// like the Camera/Overlay handles, counter-scaled in CSS.
function measureHandleLayer(scene) {
  // Endpoint grips only when the Measurement is the whole selection (resize is
  // single-object only), and never on a locked one (handles inert until unlocked).
  const m = singleSelected();
  if (m?.type !== 'measurement' || m.locked) return '';
  const bg = scene.background;
  // The grips sit on the shape itself (the square's far corner, not its raw end).
  const anchors = measurementAnchors(m);
  const grip = (p, which) =>
    `<span class="handle" data-measure-handle="${which}"
        style="left:${(p.x / bg.w) * 100}%;top:${(p.y / bg.h) * 100}%"></span>`;
  return `<div class="measure-handles">${grip(anchors.origin, 'origin')}${grip(anchors.end, 'end')}</div>`;
}

// The selection chrome above everything: the combined outline a multi-selection
// wears, and the rotation arm on a single unlocked pick (every Object rotates
// except the Camera — ticket 03). The layer itself is click-through; only the
// arm's grabber takes the pointer.
function selectionLayer(scene) {
  const picked = selectedObjects();
  if (!picked.length) return '';
  const bg = scene.background;
  const bounds = groupBounds(picked);
  if (!bounds) return '';
  const p = rectPercents(bounds, bg);
  const outline =
    picked.length > 1
      ? `<div class="group-outline" style="left:${p.left};top:${p.top};width:${p.width};height:${p.height}"></div>`
      : '';
  const single = picked.length === 1 ? picked[0] : null;
  // A Light never rotates (a point has no spin) — its chrome is the marker
  // layer's ring instead, so it takes no rotation arm. A Wall never rotates
  // at all (user decision, ticket 04): its orientation is its points, and
  // reshaping happens vertex by vertex — so no gizmo either. A Door is the
  // same ruling (and rotationPivot would read an origin it doesn't have).
  // A Token is a point like a Light — chip ring for chrome, no arm (and the
  // same origin trap in rotationPivot).
  // An Effect Region (a circle here — ADR-0019) never rotates either: its
  // chrome is the rim ring/grip like a Light, and rotationPivot would read the
  // origin it doesn't have. The rect shape (#101) brings its own rotate handle.
  const arm =
    single &&
    !single.locked &&
    single.type !== 'light' &&
    single.type !== 'wall' &&
    single.type !== 'door' &&
    single.type !== 'token' &&
    single.type !== 'effect'
      ? rotationArm(single, bg)
      : '';
  if (!outline && !arm) return '';
  return `<div class="selection-layer">${outline}${arm}</div>`;
}

// The pivot an Object rotates about: overlays and squares spin about their
// rect's centre, a ruler about its midpoint (both endpoints swing), a cone
// about its apex (that's how a cone aims), a circle about its centre (which
// IS its origin). Shared by the rotation gesture and the arm placement so the
// grabber always orbits the true pivot.
function rotationPivot(o) {
  if (o.type === 'overlay') return { x: o.x + o.w / 2, y: o.y + o.h / 2 };
  if (o.type === 'text') {
    const r = textRect(o); // the wrap box with its derived (auto-fit) height
    return { x: r.x + r.w / 2, y: r.y + r.h / 2 };
  }
  if (o.type === 'drawing') {
    const r = drawingRect(o); // the strokes' padded box
    return { x: r.x + r.w / 2, y: r.y + r.h / 2 };
  }
  if (o.shape === 'square') {
    const { x, y, side } = squareLocalRect(o);
    return { x: x + side / 2, y: y + side / 2 };
  }
  if (o.shape === 'ruler') return { x: (o.origin.x + o.end.x) / 2, y: (o.origin.y + o.end.y) / 2 };
  return { x: o.origin.x, y: o.origin.y }; // cone apex / circle centre
}

// Where the rotation arm sits for `o`: its container (the Object's unrotated
// local rect, or a zero-size frame pinned at the pivot for the swung shapes)
// and the angle it turns to. Shared by the render and the live drag updates so
// the chrome can never sit anywhere the next render wouldn't put it.
function rotationArmPlacement(o, bg) {
  if (o.type === 'overlay' || o.type === 'text' || o.type === 'drawing' || o.shape === 'square') {
    const rect =
      o.type === 'overlay'
        ? { x: o.x, y: o.y, w: o.w, h: o.h }
        : o.type === 'text'
          ? textRect(o)
          : o.type === 'drawing'
            ? drawingRect(o)
            : (({ x, y, side }) => ({ x, y, w: side, h: side }))(squareLocalRect(o));
    const p = rectPercents(rect, bg);
    return { style: { left: p.left, top: p.top, width: p.width, height: p.height }, deg: o.rotation ?? 0 };
  }
  const at = rotationPivot(o);
  const deg = (Math.atan2(o.end.y - o.origin.y, o.end.x - o.origin.x) * 180) / Math.PI;
  return {
    style: { left: `${(at.x / bg.w) * 100}%`, top: `${(at.y / bg.h) * 100}%`, width: '0', height: '0' },
    deg,
  };
}

// The rotation arm: a circular grabber linked by a stem to the Object's pivot,
// living in the Object's own rotated frame so it turns with the shape.
function rotationArm(o, bg) {
  const a = rotationArmPlacement(o, bg);
  const style = Object.entries(a.style)
    .map(([k, v]) => `${k}:${v}`)
    .join(';');
  return `<div class="rotate-arm" data-rotate-arm style="${style};transform:rotate(${a.deg}deg)">
      <span class="rotate-stem"></span>
      <span class="handle handle--rotate" data-rotate-grip title="Drag to rotate — ${snapMode ? 'snapping to 45°, hold Shift for free' : 'hold Shift to snap to 45°'}"></span></div>`;
}

// Move the single pick's edit chrome — the endpoint grips and the rotation arm
// — in place to match live geometry `o` mid-drag, so the handles travel with
// the shape instead of freezing until release.
function paintObjectChrome(o, bg) {
  if (o.type === 'measurement') {
    const anchors = measurementAnchors(o);
    for (const g of stageEl.querySelectorAll('[data-measure-handle]')) {
      const p = anchors[g.dataset.measureHandle];
      if (!p) continue;
      g.style.left = `${(p.x / bg.w) * 100}%`;
      g.style.top = `${(p.y / bg.h) * 100}%`;
    }
  }
  const arm = stageEl.querySelector('[data-rotate-arm]');
  if (arm) {
    const a = rotationArmPlacement(o, bg);
    Object.assign(arm.style, a.style);
    arm.style.transform = `rotate(${a.deg}deg)`;
  }
}

function renderPresentStatus() {
  const presented = state.presentedSceneId && findScene(state.presentedSceneId);
  presentStatusEl.innerHTML = presented
    ? `<span class="chip chip--live"><span class="dot dot--pulse"></span> Viewer live</span>
       <span class="muted">Presenting</span> <span class="present-name">${esc(presented.scene.name)}</span>`
    : `<span class="muted">Nothing presented</span>`;
}

// Any in-flight pointer gesture that paints its subject in place. While one is
// live, the DOM under the pointer must not be torn down and rebuilt by the
// echoes of our own stream — renderStage bows out and the state-render
// scheduler holds its fire. (textEdit is a session, not a gesture — it guards
// itself and is checked separately where it matters.)
function pointerGestureInFlight() {
  return Boolean(
    camDrag || objDrag || fogDrag || measureDrag || measureMove || panDrag || marquee ||
    rotDrag || textDrag || drawDrag || lightDrag || effectPlace || effectDrag || wallEdit || tokenDrag,
  );
}

function renderStage() {
  // While the DM is dragging the Camera or an Overlay, or painting Fog, the
  // element under the pointer must not be torn down and rebuilt by the echoes of
  // our own live messages — we update it in place instead (see the interaction
  // sections below).
  if (pointerGestureInFlight() || textEdit) return;

  const editing = editingScene();
  if (!editing) {
    // Landing (no Campaign open, ADR-0018): the whole main panel becomes the home
    // surface — welcome, the core loop for first-timers, New / Import, and Recent
    // campaigns. The sidebar is hidden in this state (renderLibrary), so home is the
    // only thing on screen.
    if (!activeCampaign()) {
      renderHome();
      return;
    }
    // A Campaign is open but no Scene is on the stage: invite the next step in the
    // Campaign's own terms — create its first Scene, or pick one that already exists.
    delete stageEl.dataset.home;
    stageEl.innerHTML = renderCampaignEmpty(activeCampaign());
    return;
  }
  delete stageEl.dataset.home;

  const { scene, campaign } = editing;
  if (scene.background) {
    // A legacy Scene opened for editing has a background but no Tile Pyramid yet;
    // kick off its server-side generation (ADR-0017). Idempotent and guarded, so
    // it fires once per open, not per render, and never while merely presenting.
    ensureSceneTiles(scene.id);
    // The whole Scene shows on the DM View at the Scene's own aspect; over it the
    // DM frames a 16:9 Camera rectangle — drag its body to pan, its handles to
    // zoom. The frame is positioned as a percentage of Scene Space so it tracks
    // the map at any display size (spec, stories 24-27). Drop a new image (or use
    // Replace, in the inspector) to swap the background.
    const { w, h } = scene.background;
    const cam = scene.camera ?? defaultCamera(scene.background);
    const editingOverlays = isSelectTool();
    const paintingFog = isFogTool();
    const drawingMeasure = isMeasureTool();
    const dropping = activeTool === 'ping';
    const placingText = isTextTool();
    const freehandDrawing = isDrawTool();
    const placingLight = isLightTool();
    const placingEffect = isEffectTool();
    const tracingWall = isWallTool();
    const placingDoor = isDoorTool();
    const placingToken = isTokenTool();
    // The layer cake (DESIGN.md): background → grid → the Object stack with the
    // Fog canvas at its marker's slot → the draw preview → pings → the Camera
    // frame. The grid sits directly on the map — content covers it, fog swallows
    // it. Fog renders in every tool; only the Fog tool paints it, and then the
    // Camera frame steps aside so the whole map is a paintable surface. The Fog
    // brush cursor ring tracks the pointer over the map (ticket criterion 7).
    stageEl.innerHTML = `
      <div class="stage-scene">
        <div class="scene-canvas${editingOverlays ? ' is-overlay-edit' : ''}${activeTool === 'select' ? ' is-select' : ''}${paintingFog ? ' is-fog-edit' : ''}${drawingMeasure ? ' is-measure-edit' : ''}${dropping ? ' is-ping-edit' : ''}${placingText ? ' is-text-edit' : ''}${freehandDrawing ? ' is-draw-edit' : ''}${placingLight ? ' is-light-edit' : ''}${placingEffect ? ' is-effect-edit' : ''}${isEffectPolygonTool() ? ' is-effect-trace' : ''}${tracingWall ? ' is-wall-edit' : ''}${placingDoor ? ' is-door-edit' : ''}${placingToken ? ' is-token-edit' : ''}${fogDisplay ? '' : ' is-fog-off'}${lightingApplied() ? '' : ' is-lighting-off'}${wallLinesShown() ? '' : ' no-wall-lines'}" data-canvas style="aspect-ratio:${w} / ${h}">
          ${backgroundTileLayer(scene)}
          ${gridLayer(scene.grid, scene.background)}
          ${objectStackLayers(scene, campaign)}
          ${measurePreviewLayer(scene.background)}
          ${effectPreviewLayer(scene)}
          ${effectTracePreviewLayer(scene)}
          ${drawPreviewLayer(scene.background)}
          ${pingLayer(scene.background)}
          ${cameraFrame(cam, scene.background)}
          ${wallLineLayer(scene)}
          ${wallPreviewLayer(scene.background)}
          ${doorPreviewLayer(scene.background)}
          ${doorMarkerLayer(scene)}
          ${tokenChipLayer(scene)}
          ${lightMarkerLayer(scene)}
          ${effectChromeLayer(scene)}
          ${editingOverlays ? overlayEditLayer(scene) : ''}
          ${editingOverlays ? textEditLayer(scene) : ''}
          ${editingOverlays ? drawingEditLayer(scene) : ''}
          ${editingOverlays ? measureHandleLayer(scene) : ''}
          ${editingOverlays ? selectionLayer(scene) : ''}
          ${editingOverlays || tracingWall || placingDoor ? wallGripLayer(scene) : ''}
        </div>
      </div>`;
    applyView();
    if (scene.fog) ensureDmFog(scene, campaign);
    paintDmLight(scene);
    ensureDmLightLoop();
    paintDmEffects(scene);
    ensureDmEffectLoop();
  } else {
    // No background yet: the stage is the drop target for adding one.
    stageEl.innerHTML = `
      <div class="stage-drop" data-action="pick-bg" role="button" tabindex="0">
        <h2 class="stage-title">Add a background</h2>
        <p class="hint">Drag an image here, or click to choose a file. Its pixel
          size sets this Scene's Scene Space.</p>
      </div>`;
  }
}

// The sidebar shows only the Active Campaign (ADR-0018); every other Campaign is
// reached through the app menu / the home Recent list, never a sidebar switcher.
// With no Active Campaign (null → Landing) the sidebar is hidden entirely and the
// home surface (renderStage → renderHome) carries New / Import / Recent instead —
// so a blank app is one focused panel, not a near-empty rail beside a muted stage.
function renderLibrary() {
  const active = activeCampaign();
  document.querySelector('.app')?.classList.toggle('is-landing', !active);
  // The open Campaign's name is the window/tab title (the sidebar no longer shows
  // it) so the DM always knows what's open; Landing falls back to the app name.
  document.title = active ? `${active.name} — EmberForge Lite` : 'EmberForge Lite — DM View';
  renderCampaignBridge(active);
  if (!active) {
    libraryEl.innerHTML = '';
    return;
  }
  libraryEl.innerHTML = renderCampaign(active);
  wireDragAndDrop();
}

// The home surface (Landing, ADR-0018): the neutral state with no Campaign open,
// rendered in the main panel with the sidebar hidden. First-timers get the core
// loop spelled out; returning DMs get their Recent campaigns to reopen. New /
// Import reuse the header actions via the menu-bridge idiom (ADR-0016); Open
// reactivates a Campaign. The rebuild is skipped when the campaign list is
// unchanged, so unrelated state echoes never replay the entrance or steal focus.
function renderHome() {
  const campaigns = [...state.campaigns].sort((a, b) => a.name.localeCompare(b.name));
  const sig = campaigns.map((c) => `${c.id}:${c.name}:${c.scenes.length}`).join('|');
  if (stageEl.querySelector('.home') && stageEl.dataset.home === sig) return;
  stageEl.dataset.home = sig;

  const firstRun = campaigns.length === 0;
  // The core loop is a real sequence — Campaign → Scene+map → on air — so numbering
  // it is earned, not decoration. Shown only first-run; returning DMs already know it.
  const steps = firstRun
    ? `<ol class="home-steps">
         <li>
           <span class="home-step-n">1</span>
           <span class="home-step-t"><b>Create a campaign</b>Your scenes and maps live together in one place.</span>
         </li>
         <li>
           <span class="home-step-n">2</span>
           <span class="home-step-t"><b>Build a scene</b>Drop in a map, then add a grid, fog, and lighting.</span>
         </li>
         <li>
           <span class="home-step-n">3</span>
           <span class="home-step-t"><b>Put it on air</b>Open the Viewer on your TV — players see just your camera frame.</span>
         </li>
       </ol>`
    : '';

  const recent = campaigns.length
    ? `<section class="home-recent">
         <h2 class="home-subhead">Recent campaigns</h2>
         <ul class="home-recent-list" role="list">
           ${campaigns
             .map((c) => {
               const n = c.scenes.length;
               return `<li>
             <button type="button" class="home-recent-item" data-action="open-campaign" data-id="${c.id}">
               <span class="home-recent-name">${esc(c.name)}</span>
               <span class="home-recent-count">${n} ${n === 1 ? 'scene' : 'scenes'}</span>
               <span class="home-recent-go" aria-hidden="true">›</span>
             </button>
           </li>`;
             })
             .join('')}
         </ul>
       </section>`
    : '';

  stageEl.innerHTML = `
    <div class="home">
      <div class="home-inner">
        <span class="home-glow" aria-hidden="true"></span>
        <h2 class="home-title">Ready when you are</h2>
        <p class="home-lede">Prep your maps in the DM View, then reveal exactly what
          your players should see on the Viewer.</p>
        ${steps}
        <div class="home-actions">
          <button type="button" class="btn btn--primary" data-action="new-campaign">+ New campaign</button>
          <button type="button" class="btn btn--ghost" data-action="import-campaign">Import…</button>
        </div>
        ${recent}
      </div>
    </div>`;
}

// The main-panel empty state while a Campaign is open but no Scene is on the stage.
// With zero Scenes it invites the first one directly; with Scenes present it points
// at the sidebar list. (The sidebar is visible here — there is a Campaign to show.)
function renderCampaignEmpty(campaign) {
  if (campaign.scenes.length === 0) {
    return `
      <div class="stage-card">
        <h2 class="stage-title">${esc(campaign.name)} is ready</h2>
        <p class="stage-sub">Add your first scene, then drop in a map to frame what
          your players see.</p>
        <button type="button" class="btn btn--primary" data-action="new-scene" data-campaign="${campaign.id}">+ New scene</button>
      </div>`;
  }
  return `
    <div class="stage-card stage-card--empty">
      <h2 class="stage-title">Pick a scene</h2>
      <p class="hint">Choose a scene from the sidebar to edit it. When it’s ready, put
        it on air to send it to the Viewer.</p>
    </div>`;
}

// The sidebar body is now just the open Campaign's Scene list — its name and
// lifecycle actions (Export / Rename / Delete) moved to the desktop File menu.
function renderCampaign(campaign) {
  const scenes = campaign.scenes.map((s) => renderScene(s, campaign)).join('');
  return `
    <div class="scene-list" data-campaign="${campaign.id}" role="listbox" aria-label="Scenes in ${esc(campaign.name)}">
      ${scenes || '<p class="empty empty--scenes">No scenes yet.</p>'}
      <button class="new-scene" data-action="new-scene" data-campaign="${campaign.id}">+ New scene</button>
    </div>`;
}

// The hidden per-Campaign controls the File menu drives (ADR-0016): Export /
// Rename / Delete, keyed by the Active Campaign's id so the menu resolves them
// from the DM's hash route and clicks the matching one. Empty in Landing.
function renderCampaignBridge(campaign) {
  campaignBridgeEl.innerHTML = campaign
    ? `<button type="button" data-action="campaign-export" data-id="${campaign.id}"></button>
       <button type="button" data-action="campaign-rename" data-id="${campaign.id}"></button>
       <button type="button" data-action="campaign-delete" data-id="${campaign.id}"></button>`
    : '';
}

function renderScene(scene, campaign) {
  const presented = scene.id === state.presentedSceneId;
  const editing = scene.id === editingSceneId; // the row open on the stage right now
  // The thumbnail previews the Scene's background from a low Pyramid-Level Tile
  // (ADR-0017, issue #86) — never the whole original. A legacy background with no
  // Pyramid yet has no thumbnail Tile, so the row shows the empty thumb until it is
  // opened for editing (which generates the Pyramid).
  const thumbUrl = scene.background ? bgThumbUrl(campaign.id, scene.id, scene.background) : null;
  const thumbStyle = thumbUrl ? ` style="background-image:url('${thumbUrl}')"` : '';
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

// The inspector. Config is the one multi-panel mode: a tabbed panel (Scene /
// Grid). Every other (non-config) mode is the two-part panel (DESIGN.md): a
// context section on top — the active creation/brush tool's settings, or the
// selected Object's config, or nothing — with the object-list accordion below.
function renderInspector() {
  if (gridSliding) return;
  // An open row-rename editor must survive repaints — echoes stream in
  // constantly when another window shares the session, and a rebuild here
  // would rip the input out mid-edit. finish() repaints once it closes.
  if (inspectorEl.querySelector('.obj-name-input')) return;
  // The Token label field is a transient editor too (ADR-0013 / the blur-commit
  // trap): while it's open, an echo repaint must not rebuild the panel and eat
  // the in-flight edit. It commits at explicit points, not on blur, so guarding
  // here is what keeps it alive; commitTokenLabel() clears the flag first.
  if (tokenLabelEdit && inspectorEl.querySelector('.token-label-input')) return;
  inspectorEl.dataset.tool = activeTool;
  const editing = editingScene();
  const html = editing ? inspectorBody(editing.scene, editing.campaign) : '';
  // No Scene open → the rail collapses so the stage takes the space. With a Scene
  // open the object list is always there, so the rail always shows.
  const empty = !html;
  document.querySelector('.workspace-body')?.classList.toggle('no-inspector', empty);
  inspectorEl.hidden = empty;
  inspectorEl.innerHTML = empty ? '' : html;
  if (!empty) wireObjectListReorder();
}

function inspectorBody(scene, campaign) {
  if (activeTool === 'config') {
    const tab =
      configTab === 'grid'
        ? gridBody(normalizeGrid(scene.grid), scene)
        : configTab === 'lighting'
          ? lightingTabBody(scene)
          : sceneTabBody(scene, campaign);
    return sceneIdentity(scene) + configTabs() + tab;
  }
  return contextSection(scene, campaign) + objectListSection(scene, campaign);
}

// The context section: exactly one thing, because tool and selection are mutually
// exclusive — a creation/brush tool's settings, or the picked Object's config, or
// nothing (the neutral pointer with no selection).
function contextSection(scene, campaign) {
  if (isFogTool()) return fogBody(scene);
  if (isMeasureTool()) return measureBody(scene);
  if (isTextTool()) return textBody(scene);
  if (isDrawTool()) return drawBody(scene);
  if (isLightTool()) {
    // The Light tool can pick its own markers (ticket 06), so a picked Light's
    // config wins over the tool defaults — the Select-tool rule, in-tool.
    return singleSelected()?.type === 'light' ? lightSelectionBody(scene) : lightBody(scene);
  }
  if (isEffectTool()) {
    // The Effect tool can pick its own regions (the Light-tool rule), so a
    // picked Effect's config wins over the tool defaults.
    return singleSelected()?.type === 'effect' ? effectSelectionBody(scene) : effectBody(scene);
  }
  if (activeTool === 'ping') return pingBody(scene);
  if (isWallTool()) {
    // The Wall tool picks its own kind (ticket 04), so a picked Wall's panel
    // wins over the tool's teaching text — the Light-tool rule, in-tool.
    return singleSelected()?.type === 'wall' ? wallSelectionBody() : wallBody(scene);
  }
  if (isDoorTool()) {
    // The Door tool picks its own kind too (ticket 05).
    return singleSelected()?.type === 'door' ? doorSelectionBody() : doorBody(scene);
  }
  if (isTokenTool()) {
    // The Token tool picks its own chips (ADR-0013), so a picked Token's panel
    // wins over the tool defaults — the Light-tool rule, in-tool.
    return singleSelected()?.type === 'token' ? tokenSelectionBody(scene) : tokenBody(scene);
  }
  if (isSelectTool()) {
    // The Camera picked (its frame grabbed, or its pinned row) → the Camera panel:
    // the rotation chips and the zoom readout. Exclusive — the Camera isn't an
    // Object, so it never coexists with a stack selection (ticket 12).
    if (cameraSelected) return cameraSelectionBody(scene);
    // A Group picked by its row → the Group panel (rename + the three override
    // toggles, Ungroup, Delete) — the OBS model, ADR-0011.
    if (selectedGroupId) {
      const g = findObject(selectedGroupId);
      if (g?.type === 'group') return groupSelectionBody(g);
    }
    // One Object → its config; several → the multi-select panel (shared controls
    // for a same-type pick, the common axes for a mixed one) — ticket 03.
    const picked = selectedObjects();
    if (picked.length > 1) return multiSelectionBody(picked);
    if (picked.length === 1) {
      return picked[0].type === 'overlay'
        ? overlaySelectionBody(scene, campaign)
        : picked[0].type === 'text'
          ? textSelectionBody()
          : picked[0].type === 'drawing'
            ? drawingSelectionBody()
            : picked[0].type === 'light'
              ? lightSelectionBody(scene)
              : picked[0].type === 'effect'
                ? effectSelectionBody(scene)
                : picked[0].type === 'wall'
                ? wallSelectionBody()
                : picked[0].type === 'door'
                  ? doorSelectionBody()
                  : picked[0].type === 'token'
                    ? tokenSelectionBody(scene)
                    : measureSelectionBody(scene);
    }
    // At rest (Select, nothing picked) say so quietly — paired with the lit
    // Select tab, the resting state reads as a state rather than a void.
    return `<div class="inspector-body"><p class="insp-sub">Nothing selected — click an Object on the map or in the list below, or pick a tool.</p></div>`;
  }
  return '';
}

// A labelled switch bound to one Object's field via data-object-<field>="<id>" —
// for per-Object settings that don't live on its list row (the row owns the
// eye/padlock/shared trio).
function objectSwitch(field, id, on, main, sub) {
  return `
    <label class="field field--row switch-field">
      <span class="field-label">${main} <span class="muted">${sub}</span></span>
      <span class="switch">
        <input type="checkbox"${on ? ' checked' : ''} data-object-${field}="${id}" />
        <span class="switch-track"><span class="switch-thumb"></span></span>
      </span>
    </label>`;
}

// The Shared/DM-only chip on a selection panel's header. Not just a badge: it
// is the same toggle as the row's share button — it even carries the same
// data attribute, so the one delegated handler serves both — matching the
// object list's pattern (click to flip who can see it).
function sharedChip(o) {
  return `<button type="button" class="chip ${o.shared ? 'chip--live' : 'chip--dm'} sel-chip sel-share" data-obj-share="${o.id}"
      aria-pressed="${o.shared}"
      title="${o.shared ? 'Shared — players see it. Click to make it DM-only.' : 'DM-only — players never see it. Click to share it.'}">${o.shared ? 'Shared' : 'DM-only'}</button>`;
}

// The panel for a picked Wall (Select or Wall tool) — the one selection header
// with no Shared chip, because a Wall has no Shared axis to flip (ADR-0010):
// its line is DM chrome, its occlusion hits both views. It edits on the map
// like a Google Maps polygon (ticket 04), so the panel teaches the grips and
// offers delete, with show/hide and lock on its list row like every Object.
function wallSelectionBody() {
  const o = singleSelected();
  if (o?.type !== 'wall') return '';
  return `
    <div class="inspector-body">
      <div class="sel-focus">
        <span class="sel-focus-name">${esc(objectDisplayName(o))}</span>
      </div>
      <p class="insp-sub">Its line is DM chrome — players never see it. Show/hide and lock live on its row in the list below.</p>
      <p class="hint grid-hint">Drag a corner to move it — it sticks to nearby wall corners; hold <b>Shift</b> for the Grid. Click a corner to remove it. Click the line to add a corner there; <b>Alt</b>-click a segment to delete it — a loop opens, a chain splits in two. Walls never move whole.</p>
      <button class="btn btn--ghost sel-delete" data-action="object-delete" data-id="${o.id}">Delete wall</button>
    </div>`;
}

// The Wall/Door placement hints name what Shift does, and Shift's meaning
// depends on the Snap-to-Grid mode (ticket 01): off, Shift snaps to the Grid;
// on, the Grid is the default and Shift lifts off it. One phrase, so the hints
// never lie. Re-rendered whenever the mode flips (the toggle re-renders the
// inspector).
function gridSnapHint() {
  return snapMode ? 'snapping to the Grid — hold <b>Shift</b> for freehand' : 'hold <b>Shift</b> for the Grid';
}

// The panel for a picked Door (Select or Door tool) — the wall panel's shape
// with the one control that matters on top: the Open/Closed chip, the same
// toggle as the stage's double-click (the sharedChip pattern — one data
// attribute, one delegated handler). No Shared chip: a Door has no Shared
// axis to flip (ADR-0010), like a Wall.
function doorSelectionBody() {
  const o = singleSelected();
  if (o?.type !== 'door') return '';
  return `
    <div class="inspector-body">
      <div class="sel-focus">
        <span class="sel-focus-name">${esc(objectDisplayName(o))}</span>
        <button type="button" class="chip chip--door${o.open ? ' is-open' : ''} sel-chip" data-door-toggle="${o.id}"
            aria-pressed="${!o.open}"
            title="${o.open ? 'Open — light passes through. Click to close it.' : 'Closed — blocks light like a wall. Click to open it.'}">${o.open ? 'Open' : 'Closed'}</button>
      </div>
      <p class="insp-sub">Players never see the Door itself — Closed blocks placed Lights on both screens, Open lets them through. Show/hide and lock live on its row in the list below.</p>
      <p class="hint grid-hint"><b>Double-click</b> it on the map (or click the chip above) to open and close it. Drag its line to move it whole; drag an end grip to re-aim it — ends stick to wall corners, or ${gridSnapHint()}.</p>
      <button class="btn btn--ghost sel-delete" data-action="object-delete" data-id="${o.id}">Delete door</button>
    </div>`;
}

// The Door tool's inspector: like the Wall tool, the panel just teaches the
// gestures — a Door is one amber segment with a hinge, nothing to configure.
function doorBody(scene) {
  return `
    <div class="inspector-body">
      <p class="insp-sub">Drag a Door across a doorway gap. New Doors are <b>Closed</b> — they block placed Lights like a wall; open one and light floods through on both screens.</p>
      <p class="hint grid-hint">${
        scene.background
          ? `Press, drag, release to place one — its ends snap to wall corners and open wall ends, so it plugs a gap exactly (${gridSnapHint()}). <b>Double-click</b> a Door to open or close it; single clicks only select. <b>Esc</b> cancels a drag.`
          : 'Add a background first — doors are placed on the map.'
      }</p>
    </div>`;
}

// The header chip's flip — the same object/update the stage's double-click
// sends, so the two stay in sync by construction. Locked is deliberately no
// bar here: it pins the Door's geometry, not its hinge (a locked Door still
// opens — like a locked Light still douses), and the stage's own dblclick is
// disarmed on locked Doors by the hit-stroke CSS anyway.
inspectorEl.addEventListener('click', (e) => {
  const chip = e.target.closest('[data-door-toggle]');
  if (!chip) return;
  const o = findObject(chip.dataset.doorToggle);
  if (o?.type === 'door') sendObject({ type: 'object/update', objectId: o.id, patch: { open: !o.open } });
});

// The Light On/Off chip’s flip — same pattern as the Door chip above. Locked
// is no bar: locking pins geometry, not the On/Off state (a locked Light still
// douses and re-lights). The double-press on the marker sends the same patch.
inspectorEl.addEventListener('click', (e) => {
  const chip = e.target.closest('[data-light-toggle]');
  if (!chip) return;
  const o = findObject(chip.dataset.lightToggle);
  if (o?.type === 'light') sendObject({ type: 'object/update', objectId: o.id, patch: { lit: o.lit === false } });
});

// The Camera rotation chips — one 90° step per press about the frame's centre
// (ticket 12). The pure core swaps the aspect and clamps back in-bounds; the
// server re-clamps as the authority and echoes, and this stage + the Viewer
// re-render from the broadcast. Blur on a pointer click so the chip can't trap
// Space+drag pan (the chrome-button ruling). No-op on a locked Camera (the chips
// aren't rendered then anyway).
inspectorEl.addEventListener('click', (e) => {
  const chip = e.target.closest('[data-cam-rotate]');
  if (!chip) return;
  if (e.detail > 0) chip.blur();
  const editing = editingScene();
  if (!editing?.scene.background || cameraLockedNow()) return;
  const cam = editing.scene.camera ?? defaultCamera(editing.scene.background);
  const turned = rotateCamera(cam, chip.dataset.camRotate, editing.scene.background);
  sync.send({ type: 'scene/set-camera', id: editing.scene.id, camera: turned });
});

// The Wall tool's inspector: nothing to configure — a Wall is bare geometry in
// the one wall colour (ADR-0010), so like Ping the panel just teaches the
// gestures.
function wallBody(scene) {
  return `
    <div class="inspector-body">
      <p class="insp-sub">Trace a light-blocking wall, click by click. Players never see its line — a visible Wall clips placed Lights on both screens.</p>
      <p class="hint grid-hint">${
        scene.background
          ? `Click to place corners. Double-click (or click the start dot) closes the loop; <b>Enter</b> finishes an open run; <b>Backspace</b> undoes the last corner; <b>Esc</b> cancels. Press <b>E</b> mid-trace to lay Doors, <b>W</b> to go back to Walls — one trace can mix both. Placing corners, ${gridSnapHint()}. Ends snap to any wall corner, so joins land exact; finishing on another wall&rsquo;s open end fuses the two into one. Click an existing wall&rsquo;s line (mid-segment) to edit it.`
          : 'Add a background first — walls are traced on the map.'
      }</p>
    </div>`;
}

// The Select-tool panel for a picked Overlay: its two axes (show, show-to-players)
// and delete. Placement happens on the map (drag the frame, scale its handles);
// lock and z-order live on its object-list row like every other Object.
function overlaySelectionBody(scene, campaign) {
  const o = singleSelected();
  if (o?.type !== 'overlay') return '';
  return `
    <div class="inspector-body">
      <div class="sel-focus">
        <span class="obj-thumb" style="background-image:url('${bgUrl(campaign.id, scene.id, o.file)}')"></span>
        <span class="sel-focus-name">${esc(objectDisplayName(o))}</span>
        ${sharedChip(o)}
      </div>
      <p class="insp-sub">Drag it on the map to move it, its handles to scale. Show/hide and sharing live on its row in the list below.</p>
      ${pxRange('overlay-opacity', 'Opacity', 'ov-opacity', Math.round(o.opacity * 100), 0, 100, { attr: 'overlay-range', unit: '%' })}
      <button class="btn btn--ghost sel-delete" data-action="object-delete" data-id="${o.id}">Delete overlay</button>
    </div>`;
}

// The Overlay opacity range: streams object/update live (rAF-coalesced) while
// the sliding guard holds the panel steady; the final value commits on change.
let ovSendScheduled = false;
let pendingOvOpacity = null;
inspectorEl.addEventListener('input', (e) => {
  const range = e.target.closest('[data-overlay-range]');
  if (!range) return;
  const o = singleSelected();
  if (o?.type !== 'overlay') return;
  gridSliding = true;
  const readout = inspectorEl.querySelector('[data-readout="ov-opacity"]');
  if (readout) readout.textContent = `${Math.round(Number(range.value))} %`;
  pendingOvOpacity = { id: o.id, opacity: Number(range.value) / 100 };
  if (!ovSendScheduled) {
    ovSendScheduled = true;
    requestAnimationFrame(() => {
      ovSendScheduled = false;
      if (pendingOvOpacity) {
        sendObject({ type: 'object/update', objectId: pendingOvOpacity.id, patch: { opacity: pendingOvOpacity.opacity } });
        pendingOvOpacity = null;
      }
    });
  }
});
inspectorEl.addEventListener('change', (e) => {
  const range = e.target.closest('[data-overlay-range]');
  if (!range) return;
  const o = singleSelected();
  if (o?.type === 'overlay') {
    sendObject({ type: 'object/update', objectId: o.id, patch: { opacity: Number(range.value) / 100 } });
  }
  gridSliding = false;
});

// --- object list (the vector-tool layer stack) -------------------------------

// Row glyphs for non-overlay Objects, matching their toolbar tools.
const MEASURE_GLYPHS = { ruler: '⟋', cone: '◁', circle: '◯', square: '▢' };
const ICON_EYE =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8Z"/><circle cx="12" cy="12" r="3"/></svg>';
const ICON_EYE_OFF =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"/><line x1="1" y1="1" x2="23" y2="23"/></svg>';
const ICON_LOCK =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>';
const ICON_UNLOCK =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 9.9-1"/></svg>';
const ICON_FRAME =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="6" width="20" height="12" rx="2"/><circle cx="12" cy="12" r="1.5" fill="currentColor" stroke="none"/></svg>';
// Staggered brickwork for a Wall row — masonry, unmistakably not a drawing.
const ICON_WALL =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="1"/><path d="M3 9.3h18M3 14.7h18M12 4v5.3M7.5 9.3v5.4M16.5 9.3v5.4M12 14.7V20"/></svg>';
// A folder for a Group row — the one entry that gathers others (ADR-0011).
const ICON_FOLDER =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 20a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2Z"/></svg>';
// A curved arrow for the Camera rotation chips — clockwise and its mirror.
const ICON_ROTATE_CW =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-3-6.7"/><polyline points="21 3 21 6.5 17.5 6.5"/></svg>';
const ICON_ROTATE_CCW =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 1 0 3-6.7"/><polyline points="3 3 3 6.5 6.5 6.5"/></svg>';

function typeFilterBarHtml() {
  const buttons = FILTERABLE_TYPES.map((t) => {
    const on = activeTypeFilters.has(t);
    return `<button class="btn btn--ghost btn--icon obj-type-filter${on ? ' is-on' : ''}"
                    data-type-filter="${t}" aria-pressed="${on}"
                    title="${TYPE_FILTER_LABELS[t]}"
                    aria-label="Filter by ${TYPE_FILTER_LABELS[t]}">${TYPE_FILTER_ICONS[t]}</button>`;
  }).join('');
  const active = activeTypeFilters.size > 0;
  return `<div class="obj-filter-bar${active ? ' has-active' : ''}" role="group" aria-label="Filter by type">${buttons}</div>`;
}

// The object-list accordion: the Scene's stack as a vector-tool layer list — one
// draggable row per Object in z-order (top of the list = front), the Fog row in
// its stack slot, and the pinned Camera row above the lot. Adding an image is the
// upload action on the header (not a tool mode).
function objectListSection(scene, campaign) {
  const allRows = objectListRows(sceneObjects(scene));
  const count = allRows.filter(({ entry }) => !isFogLayer(entry)).length;
  const visibleRows = filterObjectListRows(allRows, activeTypeFilters);
  const body = visibleRows.map((row) => objectRowHtml(row, scene, campaign)).join('');
  return `
    <details class="insp-section obj-section"${objectListOpen ? ' open' : ''}>
      <summary class="insp-summary">
        <span class="caret">▸</span>
        <span class="insp-title">Objects</span>
        <span class="insp-badge">${count}</span>
        <button class="btn btn--ghost btn--icon obj-add" data-action="object-add-image"${scene.background ? '' : ' disabled'}
                title="Add image" aria-label="Add an image to the Scene">${ICON_IMAGE}</button>
      </summary>
      ${typeFilterBarHtml()}
      <div class="obj-list" data-obj-list role="listbox" aria-multiselectable="true" aria-label="Objects, front to back">
        ${cameraRowHtml(scene)}
        ${body}
      </div>
    </details>`;
}

// The pinned Camera row: eye = hide the DM-stage frame (view-local), padlock =
// cameraLocked (persisted). No share — the Camera IS what players see — and no
// drag: it isn't in the stack.
function cameraRowHtml(scene) {
  const locked = cameraLockedNow();
  return `
    <div class="obj-row obj-row--camera${cameraHidden ? ' is-hidden' : ''}${cameraSelected ? ' is-selected' : ''}"
         data-cam-select role="option" aria-selected="${cameraSelected}" tabindex="0">
      <span class="grip" aria-hidden="true">⠿</span>
      <span class="obj-glyph" aria-hidden="true">${ICON_FRAME}</span>
      <span class="obj-name">Camera</span>
      <span class="obj-actions">
        <button class="btn btn--ghost btn--icon obj-eye" data-cam-eye aria-pressed="${!cameraHidden}"
                title="${cameraHidden ? 'Show the Camera frame' : 'Hide the Camera frame on this stage'}"
                aria-label="Camera frame visible on the DM stage">${cameraHidden ? ICON_EYE_OFF : ICON_EYE}</button>
        <button class="btn btn--ghost btn--icon obj-lock${locked ? ' is-on' : ''}" data-cam-lock aria-pressed="${locked}"
                title="${locked ? 'Unlock the Camera' : 'Lock the Camera — can’t be dragged or resized'}"
                aria-label="Camera locked">${locked ? ICON_LOCK : ICON_UNLOCK}</button>
      </span>
    </div>`;
}

// One stack row. Fog is draggable only — never hidden, locked or shared
// (ADR-0008); an Object row carries the eye, the padlock, and the shared signal
// (azure Shared / violet DM-only), and click-selects even when locked — the one
// way to reach a locked Object.
function objectRowHtml({ entry }, scene, campaign) {
  if (isFogLayer(entry)) {
    return `
      <div class="obj-row obj-row--fog" draggable="true" data-obj-id="${entry.id}">
        <span class="grip" aria-hidden="true">⠿</span>
        <span class="obj-glyph" aria-hidden="true">${ICON_CLOUD_FILLED}</span>
        <span class="obj-name">Fog</span>
      </div>`;
  }
  // A Group is its own draggable row plus, when expanded, its members indented
  // beneath in stack order (ADR-0011). The Group row picks the whole Group; a
  // child row picks that member (the OBS model — the list, not the map, is
  // where the Group is grabbed).
  if (entry.type === 'group') return groupRowHtml(entry, scene, campaign);
  return objectRowBody(entry, scene, campaign, false);
}

// The Group's own row: a folder glyph, a collapse chevron, the name, and the
// three override toggles (eye/share/lock on the Group's own id). Its children
// follow, indented, unless the Group is collapsed in this view.
function groupRowHtml(g, scene, campaign) {
  const collapsed = collapsedGroups.has(g.id);
  const selected = selectedGroupId === g.id;
  const children = filterChildRows(g.children ?? []);
  const chevron = `<button class="btn btn--ghost btn--icon obj-collapse" data-group-collapse="${g.id}"
        aria-expanded="${!collapsed}" title="${collapsed ? 'Expand group' : 'Collapse group'}"
        aria-label="${collapsed ? 'Expand group' : 'Collapse group'}">${collapsed ? '▸' : '▾'}</button>`;
  const share = `<button class="btn btn--ghost obj-share${g.shared ? ' is-shared' : ''}" data-obj-share="${g.id}" aria-pressed="${g.shared}"
                title="${g.shared ? 'Shared — members can reach players' : 'DM-only — hides every member from players'}"
                aria-label="Group shared to players">${g.shared ? 'Shared' : 'DM-only'}</button>`;
  const row = `
    <div class="obj-row obj-row--group${selected ? ' is-selected' : ''}${g.visible ? '' : ' is-hidden'}${g.locked ? ' is-locked' : ''}"
         draggable="true" data-obj-id="${g.id}" data-group-select="${g.id}"${collapsed ? ` data-group-drop="${g.id}"` : ''}
         role="option" aria-selected="${selected}" tabindex="0">
      <span class="grip" aria-hidden="true">⠿</span>
      ${chevron}
      <span class="obj-glyph" aria-hidden="true">${ICON_FOLDER}</span>
      <span class="obj-name"><span class="obj-name-text" data-obj-rename="${g.id}" title="Click to rename">${esc(objectDisplayName(g))}</span></span>
      <span class="obj-actions">
        ${share}
        <button class="btn btn--ghost btn--icon obj-eye" data-obj-eye="${g.id}" aria-pressed="${g.visible}"
                title="${g.visible ? 'Hide the whole group' : 'Show the group'}" aria-label="Group visible">${g.visible ? ICON_EYE : ICON_EYE_OFF}</button>
        <button class="btn btn--ghost btn--icon obj-lock${g.locked ? ' is-on' : ''}" data-obj-lock="${g.id}" aria-pressed="${g.locked}"
                title="${g.locked ? 'Unlock the group' : 'Lock the whole group'}" aria-label="Group locked">${g.locked ? ICON_LOCK : ICON_UNLOCK}</button>
      </span>
    </div>`;
  const kids = collapsed ? '' : children.map((c) => objectRowBody(c, scene, campaign, true)).join('');
  return row + kids;
}

// The active type filter, applied to a Group's members so the folder shows only
// the children a lit filter keeps — mirroring the top-level list (ticket 04). A
// child's own row is filtered by its type; the Group's presence is already
// decided by filterObjectListRows.
function filterChildRows(children) {
  if (activeTypeFilters.size === 0) return children;
  return children.filter((c) => activeTypeFilters.has(c.type) || activeTypeFilters.has('group'));
}

// One Object row — a top-level entry or a Group member (`child` indents it and
// parks its drag for ticket 06). Carries the eye, the padlock and the shared
// signal, and click-selects even when locked, the one way to reach a locked
// Object. A member's own flags drive its buttons; the resolved (group-imposed)
// state colours the map, not this row.
function objectRowBody(o, scene, campaign, child) {
  const selected = selection.has(o.id);
  const glyph =
    o.type === 'overlay'
      ? `<span class="obj-thumb" style="background-image:url('${bgUrl(campaign.id, scene.id, o.file)}')"></span>`
      : o.type === 'text'
        ? `<span class="obj-glyph" aria-hidden="true">${ICON_TYPE}</span>`
        : o.type === 'drawing'
          ? `<span class="obj-glyph" aria-hidden="true">${ICON_PEN}</span>`
          : o.type === 'light'
            ? `<span class="obj-glyph" aria-hidden="true">${ICON_FLAME}</span>`
          : o.type === 'effect'
            ? `<span class="obj-glyph" aria-hidden="true">${ICON_SPARKLES}</span>`
            : o.type === 'wall'
              ? `<span class="obj-glyph" aria-hidden="true">${ICON_WALL}</span>`
              : o.type === 'door'
                ? `<span class="obj-glyph" aria-hidden="true">${ICON_DOOR}</span>`
                : o.type === 'token'
                  ? `<span class="obj-glyph" aria-hidden="true">${ICON_TOKEN}</span>`
                  : `<span class="obj-glyph" aria-hidden="true">${MEASURE_GLYPHS[o.shape] ?? '⟋'}</span>`;
  // A Wall has no Shared axis (ADR-0010), so its row carries no share button —
  // there is nothing to flip, and a dead "DM-only" chip would misread as state.
  // A Door is the same kind of thing (ticket 05); a Token too (ADR-0013): its
  // chip is DM-only by nature, its light hits both views.
  const share =
    o.type === 'wall' || o.type === 'door' || o.type === 'token'
      ? ''
      : `<button class="btn btn--ghost obj-share${o.shared ? ' is-shared' : ''}" data-obj-share="${o.id}" aria-pressed="${o.shared}"
                title="${o.shared ? 'Shared — players see it' : 'DM-only — players never see it'}"
                aria-label="Shared to players">${o.shared ? 'Shared' : 'DM-only'}</button>`;
  // Every stack row drags (ticket 06): a top-level row reorders; a child row can
  // drag out to the main stack, into a sibling slot, or across into another
  // Group — the list drop resolver decides which.
  const drag = ' draggable="true"';
  return `
    <div class="obj-row${child ? ' obj-row--child' : ''}${selected ? ' is-selected' : ''}${o.visible ? '' : ' is-hidden'}${o.locked ? ' is-locked' : ''}"
        ${drag} data-obj-id="${o.id}" data-obj-select="${o.id}"
         role="option" aria-selected="${selected}" tabindex="0">
      <span class="grip" aria-hidden="true">⠿</span>
      ${glyph}
      <span class="obj-name"><span class="obj-name-text" data-obj-rename="${o.id}" title="Click to rename">${esc(objectDisplayName(o))}</span></span>
      <span class="obj-actions">
        ${share}
        <button class="btn btn--ghost btn--icon obj-eye" data-obj-eye="${o.id}" aria-pressed="${o.visible}"
                title="${o.visible ? 'Hide' : 'Show'}" aria-label="Visible">${o.visible ? ICON_EYE : ICON_EYE_OFF}</button>
        <button class="btn btn--ghost btn--icon obj-lock${o.locked ? ' is-on' : ''}" data-obj-lock="${o.id}" aria-pressed="${o.locked}"
                title="${o.locked ? 'Unlock — allow moving' : 'Lock in place'}" aria-label="Locked">${o.locked ? ICON_LOCK : ICON_UNLOCK}</button>
      </span>
    </div>`;
}

// Drag for the stack rows, rewired on each inspector render (the rows are
// rebuilt). Reuses the library's reorder mechanics; the flat drop index runs
// through objectListDropTarget (ticket 06), which turns it into a top-level
// reorder, a drop into a Group's children, or a splice back out — the one
// resolver every list drag funnels through. Dragging across the Fog row is
// exactly how an Object moves above/below fog (ADR-0008). A Group row or Fog
// dropped onto a child slot is refused there (a Group can't nest); the row snaps
// back rather than move wrong.
function wireObjectListReorder() {
  const list = inspectorEl.querySelector('[data-obj-list]');
  if (!list) return;
  enableReorder(
    list,
    '.obj-row[draggable]',
    'objId',
    (id, rowIndex, block) => {
      const objects = sceneObjects(editingScene()?.scene);
      // `block` is the grabbed row plus its companions (list order). A grab on a
      // multi-selected row drags the whole selection as one; a grab elsewhere is
      // the one row. The resolver measures with every block row lifted out.
      const dragging = block && block.length > 1 ? block : id;
      const target = objectListDropTarget(objects, collapsedGroups, dragging, rowIndex);
      if (!target) return; // an illegal drop (a Group into a Group, Fog into a Group)
      if ('reorder' in target) {
        sendObject({ type: 'object/reorder', objectId: id, toIndex: target.reorder });
      } else if (block && block.length > 1) {
        sendObject({ type: 'object/move', objectIds: block, toGroupId: target.toGroupId, toIndex: target.toIndex });
      } else {
        sendObject({ type: 'object/move', objectId: id, toGroupId: target.toGroupId, toIndex: target.toIndex });
      }
    },
    listDragCompanions,
  );
  wireCollapsedGroupDrops(list);
}

// The rows that ride along when a list drag grabs `id`: when the grabbed row is
// part of a multi-selection, the whole selection moves together and keeps its
// relative order. The block is returned in *stack* order (back→front) — the
// order object/move splices it in, which is what keeps the on-screen z-order of
// the selection intact (the list is the stack reversed, so display order alone
// would flip the block). A grab on an unselected row, or a lone selection, drags
// just that row (today's behaviour). A Group-row grab (selectedGroupId) is a
// single unit move — never a member-selection block.
function listDragCompanions(id) {
  if (!selection.has(id) || selection.size < 2) return [id];
  const objects = sceneObjects(editingScene()?.scene);
  const ids = [];
  for (const o of objects) {
    if (selection.has(o.id)) ids.push(o.id);
    if (o.type === 'group') for (const c of o.children ?? []) if (selection.has(c.id)) ids.push(c.id);
  }
  return ids;
}

// A collapsed Group's row is itself a drop target (ticket 06): with no child
// rows showing, the between-rows line can't reach inside it, so a drop landing
// on the folded row appends the dragged Object at the top of its stack (child
// index 0 = front). Bound per render like the row dragstarts. Refuses a Group or
// Fog (one level, ADR-0011). Stops the event before the container's own drop so
// the two never both fire.
function wireCollapsedGroupDrops(list) {
  for (const row of list.querySelectorAll('[data-group-drop]')) {
    const gid = row.dataset.groupDrop;
    // The block that would land here: the whole multi-selection (list drag) or the
    // one grabbed row. A block holding a Group, Fog, or the target Group itself
    // can't land inside — one bad member refuses the whole drop.
    const blockOf = () => (dragged?.block?.length ? dragged.block : dragged ? [dragged.id] : []);
    const legal = () => {
      const block = blockOf();
      if (!dragged || dragged.container !== list || block.includes(gid) || block.length === 0) return null;
      const objs = block.map((id) => findAnyObject(id));
      if (objs.some((o) => !o || o.type === 'group' || isFogLayer(o))) return null;
      return block;
    };
    row.addEventListener('dragover', (e) => {
      if (!legal()) return;
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer.dropEffect = 'move';
      row.classList.add('is-drop-into');
    });
    row.addEventListener('dragleave', () => row.classList.remove('is-drop-into'));
    row.addEventListener('drop', (e) => {
      row.classList.remove('is-drop-into');
      const block = legal();
      if (!block) return;
      e.preventDefault();
      e.stopPropagation();
      if (block.length > 1) sendObject({ type: 'object/move', objectIds: block, toGroupId: gid, toIndex: 0 });
      else sendObject({ type: 'object/move', objectId: block[0], toGroupId: gid, toIndex: 0 });
    });
  }
}

// The Measurement info panel (Select tool): the focused Measurement over its
// options — show/hide, size, show-to-players (public), and the grid effect. A public
// Measurement carries its show/hide and grid effect to the Viewer too. Measurements
// are persisted Objects, so every edit here is an object/* message; the echo
// repaints the panel like any other Scene edit.
function measureSelectionBody(scene) {
  const grid = normalizeGrid(scene.grid);
  const m = singleSelected();
  if (m?.type !== 'measurement') return '';
  const feet = Math.round(measurementFeet(grid, m));
  const hidden = m.visible === false;
  return `
    <div class="inspector-body">
      <div class="sel-focus">
        <span class="sel-focus-name">${esc(objectDisplayName(m))}</span>
        <span class="mono sel-focus-size">${feet} ${grid.unit}</span>
        ${sharedChip(m)}
      </div>
      <p class="insp-sub">Drag it on the map to move it, or set its size below.</p>
      <div class="field field--row">
        <label class="field-label" for="measure-size">Size</label>
        <div class="field-inline">
          <input class="num" id="measure-size" type="number" min="0" step="1" value="${feet}"
                 data-measure-size="${m.id}" aria-label="Measurement size" />
          <span class="muted">${grid.unit}</span>
        </div>
      </div>
      ${objectSwitch('highlight', m.id, m.highlight, 'Grid effect', '— fill the cells it covers')}
      ${
        m.highlight && m.shared && !hidden
          ? '<p class="hint grid-hint">Players see the grid effect too, since this measurement is shared.</p>'
          : ''
      }
      <button class="btn btn--ghost sel-delete" data-action="object-delete" data-id="${m.id}">Delete measurement</button>
    </div>`;
}

// The Group panel (a Group picked by its list row, ADR-0011): its name, the
// three override toggles, and the two Group-only actions — Ungroup (dissolve in
// place, members splice back into the stack) and Delete (the Group and every
// member, after a modal confirm). The override axes are the same eye/share/lock
// idiom the row carries (one delegated handler serves both); each button reads
// the Group's own flag and says what the restrictive side does to members.
function groupSelectionBody(g) {
  const n = (g.children ?? []).length;
  const count = `${n} ${n === 1 ? 'member' : 'members'}`;
  return `
    <div class="inspector-body">
      <div class="sel-focus">
        <span class="obj-glyph" aria-hidden="true">${ICON_FOLDER}</span>
        <span class="sel-focus-name">${esc(objectDisplayName(g))}</span>
        <span class="chip sel-chip">${count}</span>
      </div>
      <p class="insp-sub">Its Show/Share/Lock override every member the restrictive way — hide, DM-only or lock the Group and each member follows; leave it permissive and each member keeps its own. Rename it on its row above. On the map you pick members directly; this panel picks the Group.</p>
      <div class="multi-actions" role="group" aria-label="Group overrides">
        <button class="btn btn--ghost btn--sm" data-obj-eye="${g.id}">${g.visible ? 'Hide group' : 'Show group'}</button>
        <button class="btn btn--ghost btn--sm" data-obj-share="${g.id}">${g.shared ? 'Make DM-only' : 'Share group'}</button>
        <button class="btn btn--ghost btn--sm" data-obj-lock="${g.id}">${g.locked ? 'Unlock group' : 'Lock group'}</button>
      </div>
      <div class="multi-actions" role="group" aria-label="Group actions">
        <button class="btn btn--ghost btn--sm" data-group-action="ungroup" data-id="${g.id}">Ungroup</button>
      </div>
      <button class="btn btn--ghost sel-delete" data-group-action="delete" data-id="${g.id}">Delete group &amp; ${count}</button>
    </div>`;
}

// The group panel for a multi-selection: the common axes every Object shares
// (show/hide, share/unshare, lock/unlock, reorder, delete) applied to the whole
// pick, plus the shared per-type controls when every member is the same type
// (the Measurements' grid effect). Each button reads the group's current state
// ("Hide all" when all are shown, "Show all" otherwise) so one press converges
// the group rather than toggling members apart.
function multiSelectionBody(picked) {
  const types = new Set(picked.map((o) => o.type));
  const sameType = types.size === 1 ? [...types][0] : null;
  const label = sameType
    ? `${picked.length} ${
        sameType === 'overlay'
          ? 'overlays'
          : sameType === 'text'
            ? 'texts'
            : sameType === 'drawing'
              ? 'drawings'
              : sameType === 'wall'
                ? 'walls'
                : sameType === 'door'
                  ? 'doors'
                  : 'measurements'
      }`
    : `${picked.length} objects`;
  const allVisible = picked.every((o) => o.visible !== false);
  // Walls and Doors carry no Shared axis (ADR-0010): the share flip reads and
  // drives only the members that have one, and a pick of only walls/doors
  // shows no button.
  const shareable = picked.filter((o) => o.type !== 'wall' && o.type !== 'door');
  const allShared = shareable.length > 0 && shareable.every((o) => o.shared);
  const allLocked = picked.every((o) => o.locked);
  const measures = sameType === 'measurement';
  const allHighlight = measures && picked.every((o) => o.highlight);
  return `
    <div class="inspector-body">
      <div class="sel-focus">
        <span class="sel-focus-name">${label}</span>
        <span class="chip sel-chip">Group</span>
      </div>
      <p class="insp-sub">Drag any of them on the map to move the group. Shift-click adds or removes one; resize needs a single pick.</p>
      <div class="multi-actions" role="group" aria-label="Group actions">
        <button class="btn btn--ghost btn--sm" data-multi="visible" data-value="${!allVisible}">${allVisible ? 'Hide all' : 'Show all'}</button>
        ${shareable.length ? `<button class="btn btn--ghost btn--sm" data-multi="shared" data-value="${!allShared}">${allShared ? 'Make DM-only' : 'Share all'}</button>` : ''}
        <button class="btn btn--ghost btn--sm" data-multi="locked" data-value="${!allLocked}">${allLocked ? 'Unlock all' : 'Lock all'}</button>
        <button class="btn btn--ghost btn--sm" data-multi="front">Bring to front</button>
        <button class="btn btn--ghost btn--sm" data-multi="back">Send to back</button>
        <button class="btn btn--ghost btn--sm" data-multi="group">Group</button>
      </div>
      ${
        measures
          ? `<label class="field field--row switch-field">
               <span class="field-label">Grid effect <span class="muted">— fill the cells they cover</span></span>
               <span class="switch">
                 <input type="checkbox"${allHighlight ? ' checked' : ''} data-multi-highlight />
                 <span class="switch-track"><span class="switch-thumb"></span></span>
               </span>
             </label>`
          : ''
      }
      <button class="btn btn--ghost sel-delete" data-multi="delete">Delete ${picked.length} objects</button>
    </div>`;
}

// Move the whole selection to the front or back of the stack, keeping its
// members' relative order. To the front: walk members bottom-up, each to the top
// slot, so earlier sends settle beneath later ones; to the back, the mirror.
// "Front" is the top of the whole stack — above the Fog marker, so the group
// floats over fog on the Viewer (ADR-0008 makes that the DM's call to undo).
function reorderSelection(where) {
  const objects = sceneObjects(editingScene()?.scene);
  const members = objects.filter((o) => !isFogLayer(o) && selection.has(o.id));
  const ordered = where === 'front' ? members : members.slice().reverse();
  for (const o of ordered) {
    sendObject({ type: 'object/reorder', objectId: o.id, toIndex: where === 'front' ? objects.length - 1 : 0 });
  }
}

// The group panel's actions: one message per member, skipping members already in
// the target state so the flips converge without needless broadcasts.
inspectorEl.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-multi]');
  if (!btn) return;
  const action = btn.dataset.multi;
  const picked = selectedObjects();
  if (!picked.length) return;
  if (action === 'delete') {
    for (const o of picked) {
      selection.delete(o.id);
      sendObject({ type: 'object/remove', objectId: o.id });
    }
  } else if (action === 'group') {
    // Gather the pick into one Group (ADR-0011). The server mints the Group's
    // id, so clear the member selection — the members now live inside the Group,
    // and the new Group row appears at the pick's frontmost slot to click.
    if (picked.length < 2) return;
    sendObject({ type: 'object/group', objectIds: picked.map((o) => o.id) });
    clearSelection();
    render();
  } else if (action === 'front' || action === 'back') {
    reorderSelection(action);
  } else {
    const value = btn.dataset.value === 'true';
    const msg = { visible: 'object/set-visible', shared: 'object/set-shared', locked: 'object/set-lock' }[action];
    for (const o of picked) {
      if (action === 'shared' && (o.type === 'wall' || o.type === 'door')) continue; // no Shared axis to flip (ADR-0010)
      const current = action === 'visible' ? o.visible !== false : action === 'shared' ? o.shared === true : o.locked === true;
      if (current !== value) sendObject({ type: msg, objectId: o.id, [action]: value });
    }
  }
});

// The Group panel's two Group-only actions (ADR-0011): Ungroup dissolves the
// Group in place (members splice back into the stack), Delete drops the Group
// and every member — immediately, with no confirm, because both are undoable
// now (issue #104). Both clear the Group pick so the panel steps aside. The
// three override toggles reuse the row's eye/share/lock handlers.
inspectorEl.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-group-action]');
  if (!btn) return;
  const id = btn.dataset.id;
  const g = findObject(id);
  if (g?.type !== 'group') return;
  if (btn.dataset.groupAction === 'ungroup') {
    selectedGroupId = null;
    sendObject({ type: 'object/ungroup', objectId: id });
    return;
  }
  // Delete: immediate, no confirm. Deleting a Group is undoable now (issue #104,
  // ADR-0021) — Cmd-Z brings the Group and every member back in one step, ids
  // intact — so it behaves exactly like deleting a single Object, which never
  // asked either. A confirm on a reversible action is the ceremony the product
  // exists to avoid; the Scene and Campaign deletes, which really are permanent,
  // keep theirs.
  selectedGroupId = null;
  sendObject({ type: 'object/remove', objectId: id });
});

// The group panel's grid-effect switch: every Measurement in the pick follows it.
inspectorEl.addEventListener('change', (e) => {
  const el = e.target.closest('[data-multi-highlight]');
  if (!el) return;
  for (const o of selectedObjects()) {
    if (o.type === 'measurement' && o.highlight !== el.checked) {
      sendObject({ type: 'object/update', objectId: o.id, patch: { highlight: el.checked } });
    }
  }
});

// The end point that resizes a Measurement to a target size in the Grid's scale
// units, keeping its origin and direction — the inspector's editable Size sends
// this as an object/update patch.
function measurementEndForSize(m, units, grid) {
  const px = feetToPixels(grid, Math.max(0, units));
  const dx = m.end.x - m.origin.x;
  const dy = m.end.y - m.origin.y;
  const len = Math.hypot(dx, dy);
  if (m.shape === 'square') {
    const sx = dx < 0 ? -1 : 1;
    const sy = dy < 0 ? -1 : 1;
    return { x: m.origin.x + sx * px, y: m.origin.y + sy * px };
  }
  const ux = len > 1e-6 ? dx / len : 1;
  const uy = len > 1e-6 ? dy / len : 0;
  return { x: m.origin.x + ux * px, y: m.origin.y + uy * px };
}

// Config's tabs. `configTab` is view-local; the click handler swaps it.
let configTab = 'scene'; // 'scene' | 'grid' | 'lighting'
function configTabs() {
  const tab = (id, label) =>
    `<button type="button" role="tab" class="insp-tab${configTab === id ? ' is-on' : ''}"
       data-config-tab="${id}" aria-selected="${configTab === id}">${label}</button>`;
  return `<div class="insp-tabs" role="tablist" aria-label="Scene settings">${tab('scene', 'Scene')}${tab('grid', 'Grid')}${tab('lighting', 'Lighting')}</div>`;
}
inspectorEl.addEventListener('click', (e) => {
  const t = e.target.closest('[data-config-tab]');
  if (!t) return;
  if (configTab !== t.dataset.configTab) {
    configTab = t.dataset.configTab;
    renderInspector();
    renderStage(); // the Grid tab peeks a hidden Grid through as a muted ghost
  }
});

// The Config "Scene" tab: the background picker and the Camera lock together.
function sceneTabBody(scene, campaign) {
  const bg = scene.background;
  // Preview from the coarsest Pyramid Tile, not the whole original (ADR-0017,
  // issue #86); a background still being tiled shows the empty placeholder.
  const thumbUrl = bg ? bgThumbUrl(campaign.id, scene.id, bg) : null;
  const thumb = thumbUrl
    ? `<span class="scene-head-thumb" style="background-image:url('${thumbUrl}')"></span>`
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
      <p class="hint grid-hint">${
        bg
          ? 'Drop an image on the stage to replace the background — its pixel size sets Scene Space. Grab the Camera with the Select tool to frame the Viewer.'
          : 'Drop an image on the stage or use the button; its pixel size sets this Scene’s Space.'
      }</p>
    </div>`;
}

// The Config "Lighting" tab: the Scene's Ambient Light (ADR-0009) — Light
// Level (brightness) and Colour (steel-blue = moonlight), persisted per Scene
// through scene/set-lighting. The full-darkness preview is a status-bar
// toggle, not a setting: it's a view mode, like zoom.
function lightingTabBody(scene) {
  const lighting = normalizeLighting(scene.lighting);
  const playerVision = scene.playerVision === true;
  // Which side of the fixed 50% ambient threshold this Scene sits on (ADR-0013:
  // at or above it, the whole Scene counts as lit for Vision). The hint tells
  // the DM whether Tokens will see everywhere or only their lit/darkvision area.
  const aboveThreshold = lighting.level >= AMBIENT_LIT_THRESHOLD;
  return `
    <div class="inspector-body">
      <span class="field-label">Ambient Light</span>
      <div class="field-group">
        ${pxRange('ambient-level', 'Light Level', 'ambient-level', Math.round(lighting.level * 100), 0, 100, { attr: 'ambient-range', unit: '%' })}
        ${swatchPicker('Colour', 'ambient', lighting.color)}
      </div>
      <p class="hint grid-hint">At 100% white the Scene is fully lit and placed Lights have nothing to punch through. Drop the level (or tint the colour) for night — this view stays flat white so you can prep the whole map (turn on ☾ Apply Lighting in the status bar, or select a Light, to render the lighting here); the Viewer is always honestly dark.</p>
      <span class="field-label">Player Vision</span>
      <label class="field field--row switch-field">
        <span class="field-label">Show only what the party sees</span>
        <span class="switch">
          <input type="checkbox"${playerVision ? ' checked' : ''} data-player-vision />
          <span class="switch-track"><span class="switch-thumb"></span></span>
        </span>
      </label>
      <p class="hint grid-hint">On, the Viewer shows only what your Tokens currently see — live sight clear, the unknown solid black, and Explored areas players can't currently see under semi-opaque fog — and their sight stamps Explored permanently into the Fog you paint. Off, the Viewer behaves classically (Tokens still shine, nothing gates or stamps). Ambient counts as lit at ≥ 50%: this Scene is at ${Math.round(lighting.level * 100)}%, ${aboveThreshold ? 'so Tokens see everywhere they have line of sight' : 'so Tokens see only lit ground and their darkvision'}.</p>
    </div>`;
}

// Persist an Ambient Light patch for the edited Scene.
function sendLighting(patch) {
  if (editingSceneId) sync.send({ type: 'scene/set-lighting', id: editingSceneId, lighting: patch });
}

// The Light Level range streams live (readout in place, rAF-coalesced sends)
// while the sliding guard holds the panel steady; the final value commits on
// change. The stage repaints on each echo, so the darkness follows the slider.
let ambientSendScheduled = false;
let pendingAmbientLevel = null;
inspectorEl.addEventListener('input', (e) => {
  const range = e.target.closest('[data-ambient-range]');
  if (!range) return;
  gridSliding = true;
  const readout = inspectorEl.querySelector('[data-readout="ambient-level"]');
  if (readout) readout.textContent = `${Math.round(Number(range.value))} %`;
  pendingAmbientLevel = Number(range.value) / 100;
  if (!ambientSendScheduled) {
    ambientSendScheduled = true;
    requestAnimationFrame(() => {
      ambientSendScheduled = false;
      if (pendingAmbientLevel != null) {
        sendLighting({ level: pendingAmbientLevel });
        pendingAmbientLevel = null;
      }
    });
  }
});
inspectorEl.addEventListener('change', (e) => {
  const range = e.target.closest('[data-ambient-range]');
  if (!range) return;
  sendLighting({ level: Number(range.value) / 100 });
  gridSliding = false;
});

// The Player Vision toggle (ADR-0013): flip the Scene's flag. The echo rebuilds
// the stage, which repaints the fog three-state (or byte-for-byte classic when
// off) — so the DM sees the switch take effect on the next render, and the
// hint's "at N%" line re-reads the threshold.
inspectorEl.addEventListener('change', (e) => {
  const toggle = e.target.closest('[data-player-vision]');
  if (!toggle || !editingSceneId) return;
  sync.send({ type: 'scene/set-player-vision', id: editingSceneId, playerVision: toggle.checked });
});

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

// (The Camera lock lives on the Camera's pinned object-list row — its padlock
// sends scene/set-camera-lock; the Scene config tab no longer duplicates it.)

// The canvas tools, in rail/keyboard order. Each is a way a pointer acts on the
// map, with a mnemonic hotkey and a glyph. `group` clusters related tools (a hair
// of separation in the rail) and lets the gesture handlers ask "is a fog/measure
// tool active?" without listing every id. Switching a tool is view-local — it sends
// nothing. There is no Overlays tool: Select picks/moves them and adding an image
// is an upload action on the object list.
// Icon glyphs: every tool is a 24×24 stroke-2 SVG from one family, so the rail
// reads as a single icon fabric and renders identically across OSes (unicode
// glyphs varied in weight and alignment per platform). A hollow cloud reads as
// revealing/clearing, a filled cloud as hiding/covering. All inherit
// currentColor, so they tint with the tool state.
const ICON_GEAR =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>';
const ICON_IMAGE =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2" ry="2"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="m21 15-5-5L5 21"/></svg>';
const ICON_CLOUD_OUTLINE =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z"/></svg>';
const ICON_CLOUD_FILLED =
  '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z"/></svg>';
const ICON_TYPE =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="4 7 4 4 20 4 20 7"/><line x1="9" y1="20" x2="15" y2="20"/><line x1="12" y1="4" x2="12" y2="20"/></svg>';
const ICON_PEN =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/></svg>';
const ICON_CURSOR =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4.037 4.688a.495.495 0 0 1 .651-.651l16 6.5a.5.5 0 0 1-.063.947l-6.124 1.58a2 2 0 0 0-1.438 1.435l-1.579 6.126a.5.5 0 0 1-.947.063z"/></svg>';
const ICON_RULER =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21.3 15.3a2.4 2.4 0 0 1 0 3.4l-2.6 2.6a2.4 2.4 0 0 1-3.4 0L2.7 8.7a2.4 2.4 0 0 1 0-3.4l2.6-2.6a2.4 2.4 0 0 1 3.4 0Z"/><path d="m14.5 12.5 2-2"/><path d="m11.5 9.5 2-2"/><path d="m8.5 6.5 2-2"/><path d="m17.5 15.5 2-2"/></svg>';
const ICON_CONE =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 5v14L5 12z"/></svg>';
const ICON_CIRCLE =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/></svg>';
const ICON_SQUARE =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="4" width="16" height="16" rx="2"/></svg>';
const ICON_PING =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="3"/></svg>';
// A flame for the Light tool — firelight is the product's own metaphor (the
// brand is EmberForge), so a torch flame reads faster than a bulb here.
const ICON_FLAME =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.153.433-2.294 1-3a2.5 2.5 0 0 0 2.5 2.5z"/></svg>';
// The Wall tool wears the same brickwork as a Wall's list row (ICON_WALL,
// declared with the row icons above).
// A closed door in its frame for the Door tool and a Door's list row — the
// lintel line and handle dot keep it unmistakably a door next to the wall's
// brickwork.
const ICON_DOOR =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 20V6a2 2 0 0 0-2-2H8a2 2 0 0 0-2 2v14"/><path d="M2 20h20"/><path d="M14 12v.01"/></svg>';
// A person on a disc for the Token tool and a Token's list row — a party
// member standing on a chip, distinct from the flame and door glyphs.
const ICON_TOKEN =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="8" r="3.25"/><path d="M5.5 19a6.5 6.5 0 0 1 13 0"/></svg>';
// A four-point sparkle for the Effect tool, an Effect's list row and its type
// filter — arcane shimmer reads as a burst of light, distinct from the flame
// (a Light) and the map-shape glyphs. Filled, not stroked, so it reads as a
// glint at glyph size.
const ICON_SPARKLES =
  '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 2l1.8 5.2L19 9l-5.2 1.8L12 16l-1.8-5.2L5 9l5.2-1.8z"/><path d="M18.5 13.5l.85 2.15 2.15.85-2.15.85-.85 2.15-.85-2.15-2.15-.85 2.15-.85z"/></svg>';
// The polygon Effect variant's glyph (issue #100): a traced, feathered pentagon
// — a freeform region, distinct from the circle variant's sparkle.
const ICON_EFFECT_POLYGON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l8 6-3 9.5H7L4 9z"/></svg>';
// The rect Effect variant's glyph (issue #101): a tilted, rounded rectangle — a
// resizable, rotatable box region, distinct from the circle's sparkle and the
// polygon's freeform pentagon.
const ICON_EFFECT_RECT =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="7" width="16" height="10" rx="1.5" transform="rotate(-8 12 12)"/></svg>';

// The type-filter icon bar: one toggle button per filterable type, using the
// same glyphs as their list rows. None lit = show all (the default); lit =
// active (ember highlight so the filter state is unmissable — ticket 08 will
// persist this per scene and a silent filter would make rows "vanish").
// Measurement gets the ruler icon as its representative glyph.
// This map stays in sync with FILTERABLE_TYPES from typeFilter.js.
// Defined after the ICON_* consts it references so its object literal does not
// read them in their temporal dead zone at module evaluation.
const TYPE_FILTER_ICONS = {
  overlay: ICON_IMAGE,
  text: ICON_TYPE,
  drawing: ICON_PEN,
  measurement: ICON_RULER,
  light: ICON_FLAME,
  effect: ICON_SPARKLES,
  wall: ICON_WALL,
  door: ICON_DOOR,
  token: ICON_TOKEN,
  group: ICON_FOLDER,
};
const TYPE_FILTER_LABELS = {
  overlay: 'Overlay images',
  text: 'Text',
  drawing: 'Drawings',
  measurement: 'Measurements',
  light: 'Lights',
  effect: 'Effect Regions',
  wall: 'Walls',
  door: 'Doors',
  token: 'Tokens',
  group: 'Groups',
};
// Select is a real tab, first in the rail: the neutral pointer the bar returns to
// when the active tool is clicked again (or V is pressed). At rest its lit tab is
// the "you are here" — the bar always shows exactly one active tool.
const TOOLS = [
  { id: 'select', label: 'Select', key: 'V', icon: ICON_CURSOR, group: 'select' },
  { id: 'fog-reveal', label: 'Reveal', key: 'R', icon: ICON_CLOUD_OUTLINE, group: 'fog' },
  { id: 'fog-hide', label: 'Hide', key: 'H', icon: ICON_CLOUD_FILLED, group: 'fog' },
  { id: 'ruler', label: 'Ruler', key: 'M', icon: ICON_RULER, group: 'measure' },
  { id: 'cone', label: 'Cone', key: 'C', icon: ICON_CONE, group: 'measure' },
  { id: 'circle', label: 'Circle', key: 'O', icon: ICON_CIRCLE, group: 'measure' },
  { id: 'square', label: 'Square', key: 'Q', icon: ICON_SQUARE, group: 'measure' },
  { id: 'text', label: 'Text', key: 'T', icon: ICON_TYPE, group: 'text' },
  // Draw shares Text's toolbar group — the two annotation tools sit together
  // with no separator between them.
  { id: 'draw', label: 'Draw', key: 'D', icon: ICON_PEN, group: 'text' },
  // Light sits in its own group between the annotation tools and Ping: click
  // the map to place a Light with the panel's current settings (ADR-0009).
  { id: 'light', label: 'Light', key: 'L', icon: ICON_FLAME, group: 'light' },
  // Wall keeps its own group beside Light — the two halves of the lighting
  // story: trace a light-blocking chain click by click (ADR-0010, ticket 03).
  { id: 'wall', label: 'Wall', key: 'W', icon: ICON_WALL, group: 'wall' },
  // Door shares the Wall group — the wall that opens (ticket 05): drag one
  // across a doorway gap, double-click to swing it.
  { id: 'door', label: 'Door', key: 'E', icon: ICON_DOOR, group: 'wall' },
  // Token in its own group: click the map to drop a party chip with the panel's
  // current label, colour and light (ADR-0013, ticket 01).
  { id: 'token', label: 'Token', key: 'K', icon: ICON_TOKEN, group: 'token' },
  // Effect in its own group — a variant family (ADR-0020): each variant paints a
  // feathered atmosphere region (ADR-0019), differing only in shape. Circle is
  // press-drag (centre → radius); Rectangle is a bounding-box drag with Overlay
  // resize/rotate handles (#101); Polygon is a click-by-click freeform trace
  // (#100).
  { id: 'effect', label: 'Circle', key: 'F', icon: ICON_SPARKLES, group: 'effect' },
  { id: 'effect-rect', label: 'Rectangle', key: 'B', icon: ICON_EFFECT_RECT, group: 'effect' },
  { id: 'effect-poly', label: 'Polygon', key: 'Y', icon: ICON_EFFECT_POLYGON, group: 'effect' },
  { id: 'ping', label: 'Ping', key: 'P', icon: ICON_PING, group: 'ping' },
  // Config last so Arrow/Home/End order matches the visual order (it's pinned to
  // the far right of the bar).
  { id: 'config', label: 'Config', key: 'G', icon: ICON_GEAR, group: 'config' },
];

// Scene-action button glyphs (rename / duplicate / delete), as SVGs so they render
// reliably in the app's non-emoji font stack and match the toolbar's icon style.
const ICON_EDIT =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>';
const ICON_COPY =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>';
const ICON_TRASH =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><line x1="10" y1="11" x2="10" y2="17"/><line x1="14" y1="11" x2="14" y2="17"/></svg>';
// The disclosure caret on a variant-dropdown tool-button (issue #97): a small
// chevron beside the family's current-variant icon that opens the dropdown.
const ICON_CHEVRON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9"/></svg>';
// Tool groups that render as a single variant-dropdown button rather than a run
// of sibling buttons (ADR-0020). Keyed by group id; `label` names the family for
// the button and dropdown's accessible names. Measurement is the first adopter
// (its shapes — ruler/cone/circle/square); Effect Regions add their groups here
// to reuse the same control. Adding an entry is all it takes to collapse a group.
const TOOL_FAMILIES = {
  measure: { label: 'Measurement' },
  effect: { label: 'Effect' },
};
// A family's current (last-picked) variant id, read when the bar is built. For
// Measurement it's the shape the next Measurement takes; for Effect it's the
// shape variant the next region takes (#100) — both mirrored on every tool
// switch (see setActiveTool), so the button and the drawn shape never disagree.
const familyCurrent = () => ({ measure: measureTool.shape, effect: effectShapeTool });
// The variants of a family group, in bar order — the dropdown's item list.
const familyVariants = (group) => TOOLS.filter((t) => t.group === group);
const TOOL_ORDER = TOOLS.map((t) => t.id);
const TOOL_KEYS = new Map(TOOLS.map((t) => [t.key.toLowerCase(), t.id]));
const toolGroup = (id) => TOOLS.find((t) => t.id === id)?.group;
const isFogTool = () => toolGroup(activeTool) === 'fog';
const isMeasureTool = () => toolGroup(activeTool) === 'measure';
// The Text tool: drag a box on the map to place a Text and type straight into
// it; press an existing Text to re-open its words (ticket 04).
const isTextTool = () => activeTool === 'text';
// The Drawing tool: freehand strokes on the map, each joining the current
// drawing pass's Object (ticket 05).
const isDrawTool = () => activeTool === 'draw';
// The Light tool: click the map to place a Light with the panel's current
// settings; the placed Light is retuned via Select (ADR-0009).
const isLightTool = () => activeTool === 'light';
// The Effect tool: a variant family (ADR-0020) whose shapes place a feathered
// Effect Region — the circle variant press-drags (centre → radius), the polygon
// variant traces a freeform chain click by click (#100); the placed Effect is
// retuned via Select (ADR-0019, the Light-tool rule). isEffectTool is
// group-based so both variants count as "the Effect tool" for picking, chrome
// and the inspector; only the placement gesture branches on the variant.
const isEffectTool = () => toolGroup(activeTool) === 'effect';
const isEffectPolygonTool = () => activeTool === 'effect-poly';
const isEffectRectTool = () => activeTool === 'effect-rect';
// The Wall tool: trace a light-blocking chain on the map, click by click
// (ADR-0010, ticket 03).
const isWallTool = () => activeTool === 'wall';
// The Door tool: press-drag-release a free-standing Door across a gap
// (ticket 05); it picks its own kind, the Light-tool rule.
const isDoorTool = () => activeTool === 'door';
// The Token tool: click the map to drop a party chip with the panel's current
// look; the placed Token is retuned via Select (ADR-0013, the Light-tool rule).
const isTokenTool = () => activeTool === 'token';
// Whether Wall/Door chrome paints right now (ticket 07): the DM's view-local
// choice, except the Wall and Door tools force lines on while active —
// editing invisible geometry is a trap. The one arbiter for the stage class
// and the status-bar button, so they can never disagree.
const wallLinesShown = () => wallLines || isWallTool() || isDoorTool();
// The Select tool is the neutral pointer: it picks/moves Overlays and Measurements
// on the map (the old Overlays tool collapsed into it — adding an image is an
// upload action on the object list now, not a persistent mode).
const isSelectTool = () => activeTool === 'select';

// The tool palette (DESIGN.md §Layout): mode toggles docked across the top of the
// stage — NOT a WAI-ARIA tablist. Arrow/Home/End were repurposed to nudge the
// selected Object (ticket 02), so a roving-tabindex tablist would promise arrow
// navigation the bar deliberately doesn't provide. Plain toggle buttons keep every
// tool Tab-reachable; aria-pressed carries the active state; letter keys switch.
function toolButton(t) {
  return `<button type="button" class="tool${activeTool === t.id ? ' is-on' : ''}" data-group="${t.group}"
       data-tool-tab="${t.id}" aria-pressed="${activeTool === t.id}"
       title="${t.label} (${t.key})" aria-label="${t.label} (${t.key})"><span class="tool-icon" aria-hidden="true">${t.icon}</span></button>`;
}

// A variant-dropdown tool-button (issue #97, ADR-0020): the family's current
// variant as the main tool button (it flows through the normal activation path —
// `data-tool-tab` is the current variant's id, so click and hotkeys work
// unchanged) plus a caret that opens a dropdown of every variant. The main button
// lights when any variant of the family is active; the caret carries the
// aria-haspopup/aria-expanded. The dropdown is a role="menu" of menuitemradio
// items, the current one aria-checked. Only rendered when the family's menu is
// open, so a closed family is one plain-looking split button.
function familyButton(item) {
  const { group, variants, current } = item;
  const family = TOOL_FAMILIES[group];
  const active = variants.some((v) => v.id === activeTool);
  const open = openToolMenu?.group === group;
  const main = `<button type="button" class="tool tool-family-main${active ? ' is-on' : ''}" data-group="${group}"
       data-tool-tab="${current.id}" aria-pressed="${active}"
       title="${current.label} (${current.key})" aria-label="${family.label}: ${current.label} (${current.key})"><span class="tool-icon" aria-hidden="true">${current.icon}</span></button>`;
  const caret = `<button type="button" class="tool tool-caret${open ? ' is-open' : ''}" data-tool-menu="${group}"
       aria-haspopup="menu" aria-expanded="${open}"
       title="${family.label} variants" aria-label="${family.label} variants"><span class="tool-icon" aria-hidden="true">${ICON_CHEVRON}</span></button>`;
  const menu = open
    ? `<div class="tool-menu" role="menu" aria-label="${family.label}">${variants
        .map(
          (v) =>
            `<button type="button" class="tool-menu-item${v.id === current.id ? ' is-on' : ''}" role="menuitemradio"
             aria-checked="${v.id === current.id}" data-tool-tab="${v.id}" tabindex="${v.id === openToolMenu.focusId ? '0' : '-1'}"
             title="${v.label} (${v.key})"><span class="tool-icon" aria-hidden="true">${v.icon}</span><span class="tool-menu-label">${v.label}</span></button>`,
        )
        .join('')}</div>`
    : '';
  return `<div class="tool-family" data-tool-family="${group}">${main}${caret}${menu}</div>`;
}

// The centre tool cluster: every tool except Config (which is pinned to the far
// right of the bar). Variant families (Measurement) collapse to one dropdown
// button via toolbarItems; the rest stay plain toggle buttons. A hairline
// separates the groups (select | fog | measure | text | ping).
function toolbar() {
  const tools = TOOLS.filter((t) => t.id !== 'config');
  const items = toolbarItems(tools, Object.keys(TOOL_FAMILIES), familyCurrent());
  const html = items
    .map((item, i) => {
      const sep = i > 0 && items[i - 1].group !== item.group ? '<span class="tool-sep" aria-hidden="true"></span>' : '';
      return sep + (item.kind === 'family' ? familyButton(item) : toolButton(item.tool));
    })
    .join('');
  return `<div class="tool-bar" role="group" aria-label="Tools">${html}</div>`;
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
  // A hidden toolbar can hold no open dropdown — drop it so a re-shown bar starts
  // closed (the swatch-popover reset rule).
  if (!editing) openToolMenu = null;
  // Go Live and the tool cluster sit together at the far left; Config is pinned to
  // the far right.
  const config = TOOLS.find((t) => t.id === 'config');
  toolbarEl.innerHTML = editing
    ? `${stageBadge(editing.scene)}<span class="tool-sep" aria-hidden="true"></span>${toolbar()}<span class="toolbar-spacer"></span>${toolButton(config)}`
    : '';
  // The bar rebuilds its innerHTML every frame, so an open dropdown loses DOM
  // focus on each render. Restore it deterministically onto the tracked variant —
  // the focusTab idiom setActiveTool uses — so keyboard focus survives re-renders.
  if (openToolMenu) {
    toolbarEl.querySelector(`.tool-menu [data-tool-tab="${openToolMenu.focusId}"]`)?.focus();
  }
}

// The forge catches: a one-shot ember→azure spark when a Scene goes on air. Going
// live is the product's defining state change (this map is now in front of the
// room), so it earns the one flourish the motion language otherwise reserves for
// state. Fired only on the Off-air→Live transition of the Scene on the DM's own
// stage — where the "Live" badge exists to ignite from — and never on a reload
// that merely resumes an already-presented Scene. The spark is an ephemeral,
// fixed-position overlay (the ping / fog-cursor idiom) so renderToolbar's per-frame
// innerHTML rebuild can't replay or cut it short; reduced motion skips it and lets
// the instant badge swap speak. Runs as a render phase right after renderToolbar,
// so the freshly-built badge is in the DOM to measure.
let sparkPrevPresented; // undefined until the first render seeds it (so boot never sparks)
function renderGoLiveSpark() {
  const now = state.presentedSceneId ?? null;
  const prev = sparkPrevPresented;
  sparkPrevPresented = now;
  if (prev === undefined) return; // first render after boot: seed only
  if (!now || now === prev) return; // only the moment a Scene enters Present
  if (now !== editingSceneId) return; // only when the on-air Scene is the one on the stage
  if (reducedMotion?.matches) return;
  const badge = toolbarEl.querySelector('.stage-badge--live');
  if (!badge) return;
  const r = badge.getBoundingClientRect();
  const spark = document.createElement('div');
  spark.className = 'ignition';
  spark.setAttribute('aria-hidden', 'true');
  spark.style.left = `${r.left}px`;
  spark.style.top = `${r.top}px`;
  spark.style.width = `${r.width}px`;
  spark.style.height = `${r.height}px`;
  document.body.appendChild(spark);
  spark.addEventListener('animationend', () => spark.remove(), { once: true });
}

// Switch the active tool. `focusTab` refocuses the newly-active toolbar button
// after the re-render, so keyboard activation keeps focus on the pressed tool.
function setActiveTool(tool, { focusTab = false } = {}) {
  if (activeTool !== tool) {
    commitTextEdit(); // switching tools commits an open inline Text edit
    commitTokenLabel(true); // and an open Token label edit (the transient-editor rule)
    drawPass = null; // switching tools ends the drawing pass (ticket 05)
    wallDraw = null; // an in-progress wall trace cancels, uncommitted (ticket 03)
    wallHover = null;
    effectTrace = null; // an in-progress polygon Effect trace cancels too (#100)
    effectTraceHover = null;
    doorDraw = null; // an in-progress door drag cancels too (ticket 05)
    doorHover = null;
    doorConvert = null; // the conversion highlight dies with the tool (ticket 06)
    openToolMenu = null; // any tool switch closes an open variant dropdown (issue #97)
    activeTool = tool;
    // Fog and Measure tools are the reveal/hide and shape choices themselves now
    // (they moved off the inspector), so mirror them onto the brush/draw settings.
    if (tool === 'fog-reveal') fogBrush.mode = 'reveal';
    else if (tool === 'fog-hide') fogBrush.mode = 'hide';
    if (isMeasureTool()) measureTool.shape = tool;
    if (isEffectTool()) effectShapeTool = tool; // remember the Effect shape variant (#100)
    if (tool === 'text') {
      // Seed the default letter size from the Scene's grid — about one 5-ft
      // cell, the scale the measurement labels read at — so new Text is
      // legible on any map size. A drawn box's height overrides it per-create.
      const grid = normalizeGrid(editingScene()?.scene.grid);
      textTool.size = Math.max(6, Math.round(feetToPixels(grid, 5)));
      textTool.w = textTool.size * 8;
    }
    if (tool === 'draw') {
      // Seed the marker width from the Scene's grid — about an eighth of a
      // 5-ft cell reads as a felt-tip on any map size (the Text seeding idiom).
      const grid = normalizeGrid(editingScene()?.scene.grid);
      drawTool.thickness = Math.max(2, Math.round(feetToPixels(grid, 5) / 8));
    }
    // Tool and selection are mutually exclusive (DESIGN.md): opening a
    // creation/brush tool drops any picked Object (and the Camera), so the
    // context section shows exactly one thing.
    if (!isSelectTool()) clearSelection();
    render();
  }
  if (focusTab) toolbarEl.querySelector(`[data-tool-tab="${tool}"]`)?.focus();
}

// Open a variant family's dropdown (issue #97): focus lands on the current
// variant so keyboard arrows step from where the button is. renderToolbar does
// the focusing once the menu is in the DOM.
function openToolMenuFor(group) {
  const cur = familyCurrent()[group];
  const variants = familyVariants(group);
  const focusId = variants.some((v) => v.id === cur) ? cur : variants[0]?.id;
  openToolMenu = { group, focusId };
  renderToolbar();
}

// Close an open variant dropdown and rebuild the bar. `refocusGroup` returns
// focus to that family's caret trigger (the WAI-ARIA "focus goes back to the
// button" rule) — passed by the caret-toggle and Escape paths; omitted where the
// closing click/pick already moves focus elsewhere.
function closeToolMenu({ refocusGroup = null } = {}) {
  openToolMenu = null;
  renderToolbar();
  if (refocusGroup) toolbarEl.querySelector(`[data-tool-menu="${refocusGroup}"]`)?.focus();
}

// Toolbar interaction: click a tool to switch it (or Put-on-air to present); a
// family caret toggles its variant dropdown, and a dropdown item activates its
// variant. Registered once on the docked toolbar, whose contents re-render each
// frame.
toolbarEl.addEventListener('click', (e) => {
  // A variant-dropdown caret toggles its family's menu; every other click closes
  // an open menu first, so the dropdown never lingers behind a tool switch.
  const caret = e.target.closest('[data-tool-menu]');
  if (caret) {
    const group = caret.dataset.toolMenu;
    if (openToolMenu?.group === group) {
      closeToolMenu({ refocusGroup: group }); // keep focus on the caret
    } else {
      openToolMenuFor(group);
    }
    return;
  }
  const tab = e.target.closest('[data-tool-tab]');
  if (tab) {
    const id = tab.dataset.toolTab;
    // A dropdown item always activates its variant; the main/plain tool button
    // keeps the click-the-active-tool-to-put-it-away toggle.
    const inMenu = !!e.target.closest('.tool-menu');
    const family = tab.closest('[data-tool-family]')?.dataset.toolFamily; // read before rebuild
    if (openToolMenu) closeToolMenu(); // ensure the dropdown is gone even if the tool doesn't change
    setActiveTool(inMenu ? id : id === activeTool ? 'select' : id); // arrow keys handle keyboard focus
    // A no-op click (the lit Select tab again) skips the re-render, so focus
    // would stay parked on the tab — where it swallows the Space pan modifier
    // (Space clicks a focused button instead of arming the pan). Pointer
    // clicks drop focus; keyboard activation (detail 0) keeps the tablist's.
    if (e.detail) tab.blur();
    else if (inMenu && family) {
      // Keyboard pick from the dropdown: return focus to the family's main button
      // (the freshly-activated variant), not the now-gone menu item.
      toolbarEl.querySelector(`[data-tool-family="${family}"] .tool-family-main`)?.focus();
    }
    return;
  }
  const live = e.target.closest('[data-action="go-live"]');
  if (live) sync.send({ type: 'present', sceneId: live.dataset.id });
});

// Variant-dropdown keyboard navigation (issue #97, ADR-0020): a vertical menu.
// Down/Up (or Home/End) move focus and wrap; Enter/Space fall through to the
// native button click (which the click handler turns into activation + close, so
// buttons activate themselves); Escape/Tab dismiss. Down/Up on a closed family's
// caret opens its menu. All confined to the docked toolbar's own focus.
toolbarEl.addEventListener('keydown', (e) => {
  if (!openToolMenu) {
    const caret = e.target.closest('[data-tool-menu]');
    if (caret && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      e.preventDefault();
      openToolMenuFor(caret.dataset.toolMenu);
    }
    return;
  }
  const variants = familyVariants(openToolMenu.group);
  const idx = variants.findIndex((v) => v.id === openToolMenu.focusId);
  const { index, action } = variantMenuKey(e.key, idx < 0 ? 0 : idx, variants.length);
  if (action === 'move') {
    e.preventDefault();
    openToolMenu = { group: openToolMenu.group, focusId: variants[index]?.id };
    renderToolbar();
  } else if (action === 'close') {
    const group = openToolMenu.group;
    if (e.key === 'Escape') {
      // Captured-style, like the swatch popover: the Esc that closes the dropdown
      // must not also drop the map selection. Focus returns to the caret trigger.
      e.preventDefault();
      e.stopPropagation();
      closeToolMenu({ refocusGroup: group });
    } else {
      closeToolMenu(); // Tab: close and let focus move on
    }
  }
});

// The dropdown dismisses on a click anywhere outside its family (a caret toggle
// or an item pick above already handled themselves) — the swatch-popover rule.
document.addEventListener('click', (e) => {
  if (!openToolMenu) return;
  if (e.target.closest('.tool-family')) return;
  closeToolMenu();
});

// A press on the map also dismisses an open dropdown — but its click never
// reaches the handler above, because a draw/paint gesture preventDefaults it. So
// close on the pointerdown, at the capture phase (before the stage's own gesture
// handlers), and swallow that first press: a click-away onto the map only closes
// the menu, it doesn't also start drawing with the variant underneath.
stageEl.addEventListener(
  'pointerdown',
  (e) => {
    if (!openToolMenu) return;
    closeToolMenu();
    e.preventDefault();
    e.stopPropagation();
  },
  true,
);

// No toolbar arrow-key navigation: ticket 02 gave Arrow/Home/End to nudging the
// selected Object instead. Tools are Tab-reachable toggle buttons (see toolButton)
// activated by click, Enter/Space, or their letter keys.

// Letter hotkeys switch tools (Figma/Excalidraw idiom), each tool's `key` in
// TOOLS. Ignored while typing, while a modifier is held (so Ctrl-Z etc. are
// untouched), and when nothing is presented.
window.addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const t = e.target;
  if (t && (t.matches?.('input, textarea, select') || t.isContentEditable)) return;
  const tool = TOOL_KEYS.get(e.key.toLowerCase());
  if (!tool || !editingSceneId) return;
  e.preventDefault();
  // Mid-trace, the Wall and Door hotkeys switch the type of the next segment
  // rather than the tool — one continuous trace interleaves walls and doors
  // (ticket 96), and a type switch never ends the trace.
  if (wallDraw && isWallTool() && (tool === 'wall' || tool === 'door')) {
    wallDraw.mode = tool; // the guard already narrowed it to 'wall' | 'door'
    paintWallPreview();
    return;
  }
  setActiveTool(tool);
});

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
  } else if (sl.dataset.hsl === 'text-fill' || sl.dataset.hsl === 'text-outline') {
    // Streams live to a selected Text; the sliding guard holds the panel steady
    // under the pointer while the echoes repaint the stage.
    gridSliding = true;
    scheduleTextSetting(sl.dataset.hsl === 'text-fill' ? { fill: hex } : { outlineColor: hex });
  } else if (sl.dataset.hsl === 'draw') {
    // Streams live to a selected Drawing, like a Text's fill.
    gridSliding = true;
    scheduleDrawSetting({ color: hex });
  }
});
inspectorEl.addEventListener('change', (e) => {
  const sl = e.target.closest('[data-hsl]');
  if (!sl) return;
  const hex = sl.closest('.hsl').dataset.value;
  if (sl.dataset.hsl === 'grid') {
    sendGrid({ color: hex });
    gridSliding = false;
  } else if (SWATCH_CONSUMERS[sl.dataset.hsl]) {
    SWATCH_CONSUMERS[sl.dataset.hsl].set(hex);
    gridSliding = false;
    // The popover edits a saved colour: persist the recolour to the palette
    // (server state) on release, whichever consumer opened it.
    if (activeSwatch?.consumer === sl.dataset.hsl) {
      sync.send({ type: 'palette/update', index: activeSwatch.index, color: hex });
    }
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
      <div class="field-group">
        ${pxRange('fog-size', 'Brush size', 'size', fogBrush.size, 20, 400, { attr: 'fog-range', unit: 'px' })}
        ${pxRange('fog-soft', 'Edge softness', 'softness', softness, 0, 100, { attr: 'fog-range', unit: '%' })}
      </div>
      <p class="hint grid-hint">${
        scene.background
          ? 'Drag on the map to paint. Reveals on the presented Scene reach the Viewer live.'
          : 'Add a background first — the Fog covers the whole map until you paint it away.'
      }</p>
    </div>`;
}

// The Measure inspector. No settings: a new Measurement is born DM-only like
// every other Object (compose privately, then reveal — ADR-0007), and sharing
// happens after the draw — its list row or its selection panel's header chip,
// the same place every type does it. The panel just explains the gesture.
function measureBody(scene) {
  const shape = shapeLabel(activeTool); // the measure tools' ids are the shape ids
  return `
    <div class="inspector-body">
      <p class="insp-sub">The <b>${shape}</b> tool is active — drag on the map to draw it. Each is sized via the Grid scale.</p>
      <p class="hint grid-hint">${
        scene.background
          ? 'New Measurements start DM-only — share one from its row in the list below (or its panel’s chip) to show it on the Viewer.'
          : 'Add a background first — Measurements are drawn on the map.'
      }</p>
    </div>`;
}

// The Text formatting fields (ticket 04), shared by the tool panel (the next
// Text's look) and the selection panel (the picked Text's look): font, size
// (Scene-Space px — follows a corner drag live), alignment, bold (the heavier
// bundled weight; single-weight display faces synthesise), fill and outline.
// Colour uses the HSL composer, the app's colour picker.
function textFormatFields(t) {
  const fontOpts = TEXT_FONTS.map(
    (f) => `<option value="${f.id}"${f.id === t.font ? ' selected' : ''}>${f.label}</option>`,
  ).join('');
  return `
    <div class="field-group">
      <div class="field field--row">
        <label class="field-label" for="text-font">Font</label>
        <select class="num text-font" id="text-font" data-text-font aria-label="Text font">${fontOpts}</select>
      </div>
      <div class="field field--row">
        <label class="field-label" for="text-size">Size</label>
        <div class="field-inline">
          <input class="num" id="text-size" type="number" min="6" step="1" value="${Math.round(t.size)}"
                 data-text-num="size" aria-label="Font size in Scene-Space pixels" />
          <span class="muted">px</span>
        </div>
      </div>
      ${segmented('Alignment', 'align', 'ember', [['left', 'Left'], ['center', 'Centre'], ['right', 'Right']], t.align, 'text-set')}
      <label class="field field--row switch-field">
        <span class="field-label">Bold</span>
        <span class="switch">
          <input type="checkbox"${t.bold ? ' checked' : ''} data-text-bold />
          <span class="switch-track"><span class="switch-thumb"></span></span>
        </span>
      </label>
    </div>
    <div class="field-group">
      ${swatchPicker('Fill', 'text-fill', t.fill)}
      ${swatchPicker('Outline', 'text-outline', t.outlineColor)}
      <div class="field field--row">
        <label class="field-label" for="text-outline-width">Outline width</label>
        <div class="field-inline">
          <input class="num" id="text-outline-width" type="number" min="0" step="1" value="${Math.round(t.outlineWidth)}"
                 data-text-num="outlineWidth" aria-label="Outline width in Scene-Space pixels" />
          <span class="muted">px</span>
        </div>
      </div>
      ${pxRange('text-opacity', 'Opacity', 'opacity', Math.round(t.opacity * 100), 0, 100, { attr: 'text-range', unit: '%' })}
    </div>`;
}

// The Text tool panel: the formatting the next Text takes (view-local until a
// Text is committed), over the map gesture explainer.
function textBody(scene) {
  return `
    <div class="inspector-body">
      <p class="insp-sub">The <b>Text</b> tool is active — drag a box on the map and type; click away (or Esc) to place it. Click an existing Text to edit its words.</p>
      ${textFormatFields(normalizeText(textTool))}
      <p class="hint grid-hint">${
        scene.background
          ? 'New Text starts DM-only — share it from its row in the list below when it’s ready.'
          : 'Add a background first — Text is placed on the map.'
      }</p>
    </div>`;
}

// The Select-tool panel for a picked Text: the same formatting fields, applied
// to it live, plus delete. Show/hide, sharing, lock and z-order live on its
// object-list row like every other Object.
function textSelectionBody() {
  const t = singleSelected();
  if (t?.type !== 'text') return '';
  return `
    <div class="inspector-body">
      <div class="sel-focus">
        <span class="sel-focus-name">${esc(objectDisplayName(t))}</span>
        ${sharedChip(t)}
      </div>
      <p class="insp-sub">Double-click it on the map to edit the words. Corners scale the letters; side handles set where they wrap.</p>
      ${textFormatFields(t)}
      ${objectSwitch('litBy', t.id, t.litBy === true, 'Affected by lighting', '— darken with the Scene')}
      <button class="btn btn--ghost sel-delete" data-action="object-delete" data-id="${t.id}">Delete text</button>
    </div>`;
}

// Route a formatting change: the tool's defaults always follow (the next Text
// inherits the last look), a selected Text is patched live (object/update; the
// echo repaints both windows), and an open inline editor restyles in place.
function applyTextSetting(patch) {
  Object.assign(textTool, patch);
  const o = singleSelected();
  if (o?.type === 'text') sendObject({ type: 'object/update', objectId: o.id, patch });
  if (textEdit) {
    textEdit.t = { ...textEdit.t, ...patch };
    styleTextEditor();
  }
}

// rAF-coalesce the colour sliders' stream, like the Grid's ranges.
let textSendScheduled = false;
let pendingTextPatch = null;
function scheduleTextSetting(patch) {
  pendingTextPatch = { ...pendingTextPatch, ...patch };
  if (textSendScheduled) return;
  textSendScheduled = true;
  requestAnimationFrame(() => {
    textSendScheduled = false;
    const p = pendingTextPatch;
    pendingTextPatch = null;
    if (p) applyTextSetting(p);
  });
}

// The discrete Text formatting controls: alignment segments (click), the font
// select, the size / outline-width numbers, and the bold switch (change).
inspectorEl.addEventListener('click', (e) => {
  const seg = e.target.closest('[data-text-set]');
  if (!seg || !inspectorEl.contains(seg)) return;
  applyTextSetting({ [seg.dataset.textSet]: seg.dataset.value });
  renderInspector(); // reflect the new segment (tool defaults have no echo)
});

inspectorEl.addEventListener('change', (e) => {
  const font = e.target.closest('[data-text-font]');
  if (font) {
    applyTextSetting({ font: font.value });
    return;
  }
  const num = e.target.closest('[data-text-num]');
  if (num) {
    const value = Number(num.value);
    if (Number.isFinite(value)) applyTextSetting({ [num.dataset.textNum]: value });
    return;
  }
  const bold = e.target.closest('[data-text-bold]');
  if (bold) {
    applyTextSetting({ bold: bold.checked });
    return;
  }
  const range = e.target.closest('[data-text-range]');
  if (range) {
    // Drag finished: commit the final value and let the panel rebuild again.
    applyTextSetting({ opacity: Number(range.value) / 100 });
    gridSliding = false;
  }
});

// The Text opacity range streams live (readout in place, rAF-coalesced sends)
// while the sliding guard holds the panel steady under the pointer.
inspectorEl.addEventListener('input', (e) => {
  const range = e.target.closest('[data-text-range]');
  if (!range) return;
  gridSliding = true;
  const readout = inspectorEl.querySelector('[data-readout="opacity"]');
  if (readout) readout.textContent = `${Math.round(Number(range.value))} %`;
  scheduleTextSetting({ opacity: Number(range.value) / 100 });
});

// The Drawing settings, shared by the tool panel (the next stroke's look) and
// the selection panel (the picked Drawing's look): stroke colour (the swatch
// picker, the app's colour paradigm) and Scene-Space thickness.
function drawFormatFields(d) {
  return `
    <div class="field-group">
      ${swatchPicker('Stroke colour', 'draw', d.color)}
      ${pxRange('draw-thickness', 'Thickness', 'thickness', Math.round(d.thickness), 1, 100, { attr: 'draw-range', unit: 'px' })}
    </div>`;
}

// The Drawing tool panel: the look the next stroke takes (view-local until a
// stroke is committed), over the map gesture explainer.
function drawBody(scene) {
  return `
    <div class="inspector-body">
      <p class="insp-sub">The <b>Draw</b> tool is active — drag on the map to draw freehand strokes. Strokes join one Drawing until you switch tool or change colour or thickness.</p>
      ${drawFormatFields(normalizeDrawing(drawTool))}
      <p class="hint grid-hint">${
        scene.background
          ? 'New Drawings start DM-only — share one from its row in the list below when it’s ready.'
          : 'Add a background first — Drawings are drawn on the map.'
      }</p>
    </div>`;
}

// The Select-tool panel for a picked Drawing: the same stroke fields, applied
// to it live, plus delete. Show/hide, sharing, lock and z-order live on its
// object-list row like every other Object.
function drawingSelectionBody() {
  const d = singleSelected();
  if (d?.type !== 'drawing') return '';
  return `
    <div class="inspector-body">
      <div class="sel-focus">
        <span class="sel-focus-name">${esc(objectDisplayName(d))}</span>
        ${sharedChip(d)}
      </div>
      <p class="insp-sub">Drag it on the map to move it; its corner handles scale the whole path, thickness and all.</p>
      ${drawFormatFields(d)}
      ${objectSwitch('litBy', d.id, d.litBy === true, 'Affected by lighting', '— darken with the Scene')}
      <button class="btn btn--ghost sel-delete" data-action="object-delete" data-id="${d.id}">Delete drawing</button>
    </div>`;
}

// Route a stroke-setting change: the tool's defaults always follow (the next stroke
// inherits the last look) and the change ends the current pass — a new colour
// or thickness starts a new Drawing (ticket 05). A selected Drawing is patched
// live instead (object/update; the echo repaints both windows).
function applyDrawSetting(patch) {
  Object.assign(drawTool, patch);
  drawPass = null;
  const o = singleSelected();
  if (o?.type === 'drawing') sendObject({ type: 'object/update', objectId: o.id, patch });
}

// rAF-coalesce the thickness range's stream, like the Text ranges.
let drawSendScheduled = false;
let pendingDrawPatch = null;
function scheduleDrawSetting(patch) {
  pendingDrawPatch = { ...pendingDrawPatch, ...patch };
  if (drawSendScheduled) return;
  drawSendScheduled = true;
  requestAnimationFrame(() => {
    drawSendScheduled = false;
    const p = pendingDrawPatch;
    pendingDrawPatch = null;
    if (p) applyDrawSetting(p);
  });
}

// The thickness range streams live (readout in place, rAF-coalesced) while the
// sliding guard holds the panel steady under the pointer; the final value
// commits on change.
inspectorEl.addEventListener('input', (e) => {
  const range = e.target.closest('[data-draw-range]');
  if (!range) return;
  gridSliding = true;
  const readout = inspectorEl.querySelector('[data-readout="thickness"]');
  if (readout) readout.textContent = `${Math.round(Number(range.value))} px`;
  scheduleDrawSetting({ thickness: Number(range.value) });
});
inspectorEl.addEventListener('change', (e) => {
  const range = e.target.closest('[data-draw-range]');
  if (!range) return;
  applyDrawSetting({ thickness: Number(range.value) });
  gridSliding = false;
});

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
      <div class="field-group">
        ${pxRange('ping-radius', 'Ring radius', 'radius', pingTool.radius, 2, 60, { attr: 'ping-range', unit })}
        ${swatchPicker('Ring colour', 'ping', pingTool.color)}
      </div>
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

// The Light settings, shared by the tool panel (the next Light placed) and the
// selection panel (the picked Light, patched live): colour, the emission knobs
// (intensity / radius-in-feet / falloff softness) and the movement (flicker +
// one animation + the shared speed) — the ADR-0009 set, nothing more.
function lightFormatFields(l, unit) {
  const animations = [
    ['none', 'None'],
    ['pulse', 'Pulse'],
    ['ripple', 'Ripple'],
    ['wave', 'Wave'],
    ['colour-wave', 'Colour wave'],
  ];
  const opts = animations
    .map(([v, label]) => `<option value="${v}"${l.animation === v ? ' selected' : ''}>${label}</option>`)
    .join('');
  const still = l.animation === 'none' && !l.flicker;
  // The preset rigs: one press dials in a complete emission. A chip lights up
  // when the current values match it exactly, so the panel reads "this is a
  // Torch" until a knob is touched.
  const matches = (p) =>
    ['color', 'intensity', 'radius', 'falloff', 'flicker', 'animation', 'speed'].every((k) => l[k] === p[k]);
  const presets = LIGHT_PRESETS.map(
    (p) =>
      `<button type="button" class="light-preset${matches(p) ? ' is-on' : ''}" data-light-preset="${p.id}">${p.label}</button>`,
  ).join('');
  return `
    <div class="light-presets" role="group" aria-label="Light presets">${presets}</div>
    ${lightEmissionFields(l, unit)}`;
}

// The emission controls a Light gets — colour, intensity, radius, falloff,
// flicker, animation, speed — without the preset chips, so a Token can wrap the
// same controls behind its own None+presets row (ADR-0013). Shared by both so
// the knobs never diverge. The events are the same data-light-* the Light
// selection wires; applyLightSetting routes them onto a Token when one is picked.
function lightEmissionFields(l, unit) {
  const animations = [
    ['none', 'None'],
    ['pulse', 'Pulse'],
    ['ripple', 'Ripple'],
    ['wave', 'Wave'],
    ['colour-wave', 'Colour wave'],
  ];
  const opts = animations
    .map(([v, label]) => `<option value="${v}"${l.animation === v ? ' selected' : ''}>${label}</option>`)
    .join('');
  const still = l.animation === 'none' && !l.flicker;
  return `
    <div class="field-group">
      ${swatchPicker('Colour', 'light', l.color)}
      ${pxRange('light-intensity', 'Intensity', 'intensity', Math.round(l.intensity * 100), 0, 100, { attr: 'light-range', unit: '%' })}
      ${pxRange('light-radius', 'Radius', 'lradius', Math.round(l.radius), 1, 120, { attr: 'light-range', unit })}
      ${pxRange('light-falloff', 'Falloff', 'falloff', Math.round(l.falloff * 100), 0, 100, { attr: 'light-range', unit: '%' })}
    </div>
    <div class="field-group">
      <label class="field field--row switch-field">
        <span class="field-label">Flicker <span class="muted">— torchlight jitter</span></span>
        <span class="switch">
          <input type="checkbox"${l.flicker ? ' checked' : ''} data-light-flicker />
          <span class="switch-track"><span class="switch-thumb"></span></span>
        </span>
      </label>
      <div class="field field--row">
        <label class="field-label" for="light-animation">Animation</label>
        <select class="num" id="light-animation" data-light-animation aria-label="Light animation">${opts}</select>
      </div>
      ${still ? '' : pxRange('light-speed', 'Speed', 'lspeed', Math.round(l.speed * 100), 0, 100, { attr: 'light-range', unit: '%' })}
    </div>`;
}

// The Light tool panel: the emission the next placed Light takes (view-local
// until a click places one), over the map gesture explainer.
function lightBody(scene) {
  const unit = normalizeGrid(scene.grid).unit;
  return `
    <div class="inspector-body">
      <p class="insp-sub">The <b>Light</b> tool is active — click the map to place a Light there, or click a Light's marker to pick it instead. New Lights are on and shared.</p>
      ${lightFormatFields(normalizeLight(lightTool), unit)}
      <p class="hint grid-hint">${
        scene.background
          ? lightingIdle(scene.lighting)
            ? 'This Scene’s Ambient Light is at full white, so lights have nothing to punch through — drop the Light Level (or tint the Colour) in Config → Scene to see them.'
            : 'Lights show only in the dark: their glow punches through the Scene’s Ambient Light.'
          : 'Add a background first — Lights are placed on the map.'
      }</p>
    </div>`;
}

// The Select-tool panel for a picked Light: the On/Off chip top-right of the
// header (the Door Open/Closed idiom — ticket 11), then the emission fields
// applied live, plus delete. Show/hide, sharing, lock and z-order live on its
// object-list row like every other Object.
function lightSelectionBody(scene) {
  const o = singleSelected();
  if (o?.type !== 'light') return '';
  const unit = normalizeGrid(scene.grid).unit;
  const isOn = o.lit !== false;
  return `
    <div class="inspector-body">
      <div class="sel-focus">
        <span class="sel-focus-name">${esc(objectDisplayName(o))}</span>
        <button type="button" class="chip chip--light${isOn ? ' is-on' : ''} sel-chip" data-light-toggle="${o.id}"
            aria-pressed="${isOn}"
            title="${isOn ? 'On — emitting light. Click to turn off.' : 'Off — keeps its marker in place. Click to turn on.'}">${isOn ? 'On' : 'Off'}</button>
        ${sharedChip(o)}
      </div>
      <p class="insp-sub">Drag its marker on the map to move it; drag the ring to set its radius.</p>
      ${lightFormatFields(o, unit)}
      <button class="btn btn--ghost sel-delete" data-action="object-delete" data-id="${o.id}">Delete light</button>
    </div>`;
}

// --- Effect inspector (ADR-0019) -------------------------------------------

// The Effect Region settings: colour, edge feather, and — for an animated kind
// (arcane) — the Density and Speed of its shimmer (ADR-0019 / #99). Shared by
// the tool panel (the next Effect placed) and the selection panel (the picked
// Effect, patched live) so the two never diverge — the lightEmissionFields idiom.
// Density and Speed stream through the same generic [data-effect-range] handlers
// as feather (each patches its own 0..1 field), so a knob move both re-paints
// the region live and persists on release.
function effectFormatFields(e) {
  const kindOpts = EFFECT_KINDS.map(
    (k) => `<option value="${k}"${e.kind === k ? ' selected' : ''}>${EFFECT_KIND_LABELS[k] ?? k}</option>`,
  ).join('');
  // Density/Speed exist only for an animated kind (arcane/embers/mist); the
  // static `glow` kind hides them — the panel re-renders on a kind change so they
  // appear/disappear with it (the Light Speed-row idiom).
  const shimmer = effectAnimates(e)
    ? `${pxRange('effect-density', 'Density', 'density', Math.round(e.density * 100), 0, 100, { attr: 'effect-range', unit: '%' })}
       ${pxRange('effect-speed', 'Speed', 'speed', Math.round(e.speed * 100), 0, 100, { attr: 'effect-range', unit: '%' })}`
    : '';
  return `
    <div class="field-group">
      <label class="field field--row">
        <span class="field-label">Kind</span>
        <select class="num" data-effect-kind aria-label="Effect kind">${kindOpts}</select>
      </label>
      ${swatchPicker('Colour', 'effect', e.color)}
      ${pxRange('effect-feather', 'Edge feather', 'feather', Math.round(e.feather * 100), 0, 100, { attr: 'effect-range', unit: '%' })}
      ${shimmer}
    </div>`;
}

// The Effect tool panel: the look the next placed Effect takes (view-local
// until a press-drag places one), over the map gesture explainer.
function effectBody(scene) {
  const intro = isEffectPolygonTool()
    ? 'The <b>Effect</b> tool is active (Polygon) — click on the map to trace a freeform region, click the start dot or press <b>Enter</b> to finish, <b>Backspace</b> to undo the last corner, <b>Esc</b> to cancel. Click an existing region to pick it. New Effects are shared.'
    : isEffectRectTool()
      ? 'The <b>Effect</b> tool is active (Rectangle) — press and drag on the map to place a rectangular Effect Region (drag a bounding box corner to corner), or click an existing region to pick it. New Effects are shared.'
      : 'The <b>Effect</b> tool is active (Circle) — press and drag on the map to place a circular Effect Region (press the centre, drag out to the radius), or click an existing region to pick it. New Effects are shared.';
  return `
    <div class="inspector-body">
      <p class="insp-sub">${intro}</p>
      ${effectFormatFields(normalizeEffect(effectTool))}
      <p class="hint grid-hint">${
        scene.background
          ? 'An Effect Region paints a soft, feathered glow clipped to its shape — on the DM View and, when Shared, on the Viewer. Drag it above or below Fog in the list to decide what it sits over.'
          : 'Add a background first — Effect Regions are placed on the map.'
      }</p>
    </div>`;
}

// The Select-tool panel for a picked Effect: the Shared chip in the header
// (an Effect carries the Shared axis, unlike a Wall/Door/Token), the colour and
// feather fields applied live, plus delete. Show/hide, sharing, lock and z-order
// live on its object-list row like every other Object.
function effectSelectionBody(scene) {
  const o = singleSelected();
  if (o?.type !== 'effect') return '';
  return `
    <div class="inspector-body">
      <div class="sel-focus">
        <span class="sel-focus-name">${esc(objectDisplayName(o))}</span>
        ${sharedChip(o)}
      </div>
      <p class="insp-sub">${
        o.shape.type === 'polygon'
          ? 'Drag its body on the map to move it.'
          : o.shape.type === 'rect'
            ? 'Drag its body on the map to move it; drag a handle to resize (hold Shift to keep its proportions), the top grip to rotate.'
            : 'Drag its body on the map to move it; drag the rim grip to set its radius.'
      }</p>
      ${effectFormatFields(o)}
      <button class="btn btn--ghost sel-delete" data-action="object-delete" data-id="${o.id}">Delete effect</button>
    </div>`;
}

// A preset chip: apply the whole rig — to the tool defaults, and live to a
// selected Light — then rebuild the panel so every knob shows the new values.
inspectorEl.addEventListener('click', (e) => {
  const chip = e.target.closest('[data-light-preset]');
  if (!chip) return;
  const p = LIGHT_PRESETS.find((x) => x.id === chip.dataset.lightPreset);
  if (!p) return;
  const { color, intensity, radius, falloff, flicker, animation, speed } = p;
  applyLightSetting({ color, intensity, radius, falloff, flicker, animation, speed });
  renderInspector();
});

// --- Token inspector (ADR-0013, ticket 01) ---------------------------------

// The Token's light controls: a None chip beside the existing Light presets
// (Candle…Moonbeam) — None is the default and clears the light — plus, once a
// light is on, the same emission controls a Light gets (reused via
// lightFormatFields' inner fields) with an On/Off switch. `light` is the
// Token's current embedded slice, or null for None.
function tokenLightFields(light, unit) {
  const isNone = !light;
  const noneChip = `<button type="button" class="light-preset${isNone ? ' is-on' : ''}" data-token-light-none>None</button>`;
  const matches = (p) =>
    !isNone && ['color', 'intensity', 'radius', 'falloff', 'flicker', 'animation', 'speed'].every((k) => light[k] === p[k]);
  const presets = LIGHT_PRESETS.map(
    (p) => `<button type="button" class="light-preset${matches(p) ? ' is-on' : ''}" data-light-preset="${p.id}">${p.label}</button>`,
  ).join('');
  const controls = isNone
    ? '<p class="hint">This Token emits no light. Pick a preset to give it a torch — it lights both views.</p>'
    : `<label class="field field--row switch-field">
         <span class="field-label">On <span class="muted">— emitting light</span></span>
         <span class="switch">
           <input type="checkbox"${light.lit !== false ? ' checked' : ''} data-token-light-lit />
           <span class="switch-track"><span class="switch-thumb"></span></span>
         </span>
       </label>
       ${lightEmissionFields(light, unit)}`;
  return `
    <div class="light-presets" role="group" aria-label="Token light presets">${noneChip}${presets}</div>
    ${controls}`;
}

// The Token tool panel: the look the next placed Token takes (view-local until
// a click places one), over the map gesture explainer.
function tokenBody(scene) {
  const unit = normalizeGrid(scene.grid).unit;
  const t = normalizeToken(tokenTool);
  return `
    <div class="inspector-body">
      <p class="insp-sub">The <b>Token</b> tool is active — click the map to drop a party chip there. It shows only in the DM View; its light lights both views.</p>
      ${tokenChromeFields(t)}
      <div class="field-group token-light-group">
        <span class="field-label field-label--section">Light</span>
        ${tokenLightFields(t.light, unit)}
      </div>
      ${tokenVisionPicker(t.vision)}
      <p class="hint grid-hint">${scene.background ? 'Drag a chip to move it; drag its light on the map like a Light.' : 'Add a background first — Tokens are placed on the map.'}</p>
    </div>`;
}

// The Select-tool panel for a picked Token: the label editor and chip colour,
// the embedded light (None + presets + controls), the Vision preset, then
// delete. Show/hide, lock and z-order live on its object-list row like every
// other Object; a Token has no Shared axis, so no shared chip.
function tokenSelectionBody(scene) {
  const o = singleSelected();
  if (o?.type !== 'token') return '';
  const unit = normalizeGrid(scene.grid).unit;
  return `
    <div class="inspector-body">
      <div class="sel-focus">
        <span class="sel-focus-name">${esc(objectDisplayName(o))}</span>
      </div>
      <p class="insp-sub">Drag its chip on the map to move it.</p>
      ${tokenChromeFields(o)}
      <div class="field-group token-light-group">
        <span class="field-label field-label--section">Light</span>
        ${tokenLightFields(o.light, unit)}
      </div>
      ${tokenVisionPicker(o.vision)}
      <button class="btn btn--ghost sel-delete" data-action="object-delete" data-id="${o.id}">Delete token</button>
    </div>`;
}

// The chip's own fields: the 1–2 char label (a transient editor — opens on
// mousedown, commits at explicit points, never on blur; see the label-editor
// wiring) and the chip colour swatch.
function tokenChromeFields(t) {
  return `
    <div class="field-group">
      <div class="field field--row">
        <label class="field-label" for="token-label">Label</label>
        <input class="num token-label-input" id="token-label" data-token-label maxlength="2"
          value="${esc(t.label)}" aria-label="Token label" />
      </div>
      ${swatchPicker('Chip colour', 'token-color', t.color)}
    </div>`;
}

// The Vision preset picker (schema-only in ticket 01; 02 reads it). Shows the
// rulebook options; the current darkvision lights the matching chip (each
// preset owns a distinct distance, so at most one chip ever lights).
function tokenVisionPicker(vision) {
  const chips = TOKEN_VISION_PRESETS.map(
    (p) => `<button type="button" class="light-preset${p.darkvision === vision.darkvision ? ' is-on' : ''}" data-token-vision="${p.id}">${p.label}</button>`,
  ).join('');
  return `
    <div class="field-group token-vision-group">
      <span class="field-label field-label--section">Vision</span>
      <div class="light-presets" role="group" aria-label="Vision presets">${chips}</div>
    </div>`;
}

// Route a Light setting change. A picked Token reuses the Light controls for
// its embedded light (ADR-0013): the same emission event routes into the
// Token's `light` slice instead of a standalone Light, so there is one set of
// controls, not a divergent copy. Otherwise the Light tool's defaults always
// follow (the next Light inherits the last look), and a selected Light is
// patched live (object/update; the echo repaints both windows) — the
// applyDrawSetting idiom.
function applyLightSetting(patch) {
  const o = singleSelected();
  if (o?.type === 'token' || (isTokenTool() && o?.type !== 'light')) {
    applyTokenLightSetting(patch);
    return;
  }
  Object.assign(lightTool, patch);
  if (o?.type === 'light') sendObject({ type: 'object/update', objectId: o.id, patch });
}

// Route an Effect look change (colour, feather): the Effect tool's defaults
// follow (the next Effect inherits the last look), and a selected Effect is
// patched live (object/update; the echo repaints both windows). The
// applyLightSetting idiom.
function applyEffectSetting(patch) {
  Object.assign(effectTool, patch);
  const o = singleSelected();
  if (o?.type === 'effect') sendObject({ type: 'object/update', objectId: o.id, patch });
}

// The Effect feather range streams live, rAF-coalesced, while the sliding guard
// holds the panel steady — the scheduleLightSetting idiom.
let effectSettingScheduled = false;
let pendingEffectPatch = null;
function scheduleEffectSetting(patch) {
  pendingEffectPatch = { ...(pendingEffectPatch ?? {}), ...patch };
  if (effectSettingScheduled) return;
  effectSettingScheduled = true;
  requestAnimationFrame(() => {
    effectSettingScheduled = false;
    const p = pendingEffectPatch;
    pendingEffectPatch = null;
    if (p) applyEffectSetting(p);
  });
}

// Route an emission change onto a Token's embedded light: the Token tool's
// default light follows (merged onto its current slice, or a fresh Light when
// it was None), and a selected Token is patched live as `{ light: {…} }` — the
// store merges the field onto the current light. Setting a knob while the Token
// is None turns the light on from None (the store fills a default first).
function applyTokenLightSetting(patch) {
  tokenTool.light = { ...(tokenTool.light ?? normalizeLight({})), ...patch };
  const o = singleSelected();
  if (o?.type === 'token') sendObject({ type: 'object/update', objectId: o.id, patch: { light: patch } });
}

// Route a Token chrome change (label, chip colour, darkvision — not the
// embedded light, which rides applyTokenLightSetting): the Token tool's
// defaults follow, and a selected Token is patched live (object/update; the
// echo repaints the chip on both the map and the list). The applyLightSetting
// idiom, for the chip's own fields.
function applyTokenSetting(patch) {
  Object.assign(tokenTool, patch);
  const o = singleSelected();
  if (o?.type === 'token') sendObject({ type: 'object/update', objectId: o.id, patch });
}

// The None chip clears a Token's embedded light; the On/Off switch and the
// Vision presets ride the same click/change. (The Light presets and the
// emission controls reuse the Light handlers — applyLightSetting routes them
// onto the picked Token.)
inspectorEl.addEventListener('click', (e) => {
  const none = e.target.closest('[data-token-light-none]');
  if (none) {
    // None on the tool defaults, and live to a picked Token (light → null).
    tokenTool.light = null;
    const o = singleSelected();
    if (o?.type === 'token') sendObject({ type: 'object/update', objectId: o.id, patch: { light: null } });
    renderInspector();
    return;
  }
  const vision = e.target.closest('[data-token-vision]');
  if (vision) {
    const p = TOKEN_VISION_PRESETS.find((x) => x.id === vision.dataset.tokenVision);
    if (p) applyTokenSetting({ vision: { darkvision: p.darkvision } });
    renderInspector();
  }
});
inspectorEl.addEventListener('change', (e) => {
  const lit = e.target.closest('[data-token-light-lit]');
  if (lit) applyTokenLightSetting({ lit: lit.checked });
});

// The Token label is a transient editor (ADR-0013, the blur-commit trap): it
// opens on mousedown (which suppresses the focus-steal an echo repaint would
// otherwise cause) and commits only at explicit points — a pointerdown
// captured outside the input, Esc, Enter, or a tool/scene switch — NEVER on
// blur, since an echo can fire a spurious blur mid-edit. While open,
// renderInspector's guard holds the panel steady.
inspectorEl.addEventListener('mousedown', (e) => {
  const input = e.target.closest('.token-label-input');
  if (!input) return;
  const o = singleSelected();
  // Only a picked Token has something to commit to; the tool-defaults field
  // (no selection) still edits in place, tokenLabelEdit just tracks the panel.
  tokenLabelEdit = { id: o?.type === 'token' ? o.id : null };
});

// Commit the open label edit (or discard it): the value clamps through the
// Token core (2 chars, default "P") on the store, so the raw input rides as-is.
function commitTokenLabel(commit = true) {
  if (!tokenLabelEdit) return;
  const input = inspectorEl.querySelector('.token-label-input');
  const edit = tokenLabelEdit;
  tokenLabelEdit = null; // release the guard before any repaint
  if (input && commit) {
    const label = input.value;
    tokenTool.label = label; // the tool default follows either way
    if (edit.id) sendObject({ type: 'object/update', objectId: edit.id, patch: { label } });
  }
  renderInspector();
}

// A pointerdown anywhere outside the open editor commits it — captured so it
// fires before the target's own handler (a Select pick, a tool button), the
// transient-editor rule. A press back inside the input is the edit itself.
document.addEventListener(
  'pointerdown',
  (e) => {
    if (!tokenLabelEdit) return;
    if (e.target.closest('.token-label-input')) return;
    commitTokenLabel(true);
  },
  true,
);

// Esc discards, Enter commits — both close the editor without a blur.
inspectorEl.addEventListener('keydown', (e) => {
  if (!e.target.closest('.token-label-input')) return;
  if (e.key === 'Enter') {
    e.preventDefault();
    commitTokenLabel(true);
  } else if (e.key === 'Escape') {
    e.stopPropagation();
    commitTokenLabel(false);
  }
});

// rAF-coalesce the emission ranges' stream, like the Text/Drawing ranges.
let lightSettingScheduled = false;
let pendingLightPatch = null;
function scheduleLightSetting(patch) {
  pendingLightPatch = { ...pendingLightPatch, ...patch };
  if (lightSettingScheduled) return;
  lightSettingScheduled = true;
  requestAnimationFrame(() => {
    lightSettingScheduled = false;
    const p = pendingLightPatch;
    pendingLightPatch = null;
    if (p) applyLightSetting(p);
  });
}

// Map a Light range's name to its patch (the ranges speak percentages and
// whole feet; the core speaks 0..1 and feet).
function lightRangePatch(name, value) {
  if (name === 'intensity') return { intensity: value / 100 };
  if (name === 'lradius') return { radius: value };
  if (name === 'falloff') return { falloff: value / 100 };
  return { speed: value / 100 };
}

// The emission ranges stream live (readout in place, rAF-coalesced) while the
// sliding guard holds the panel steady; the final value commits on change.
inspectorEl.addEventListener('input', (e) => {
  const erange = e.target.closest('[data-effect-range]');
  if (erange) {
    gridSliding = true;
    const name = erange.dataset.effectRange;
    const readout = inspectorEl.querySelector(`[data-readout="${name}"]`);
    if (readout) readout.textContent = `${Math.round(Number(erange.value))} ${erange.dataset.unit || '%'}`;
    scheduleEffectSetting({ [name]: Number(erange.value) / 100 }); // feather is 0..1 in the core
    return;
  }
  const range = e.target.closest('[data-light-range]');
  if (!range) return;
  gridSliding = true;
  const name = range.dataset.lightRange;
  const readout = inspectorEl.querySelector(`[data-readout="${name}"]`);
  if (readout) readout.textContent = `${Math.round(Number(range.value))} ${range.dataset.unit || '%'}`;
  scheduleLightSetting(lightRangePatch(name, Number(range.value)));
});
inspectorEl.addEventListener('change', (e) => {
  const erange = e.target.closest('[data-effect-range]');
  if (erange) {
    applyEffectSetting({ [erange.dataset.effectRange]: Number(erange.value) / 100 });
    gridSliding = false;
    return;
  }
  const ekind = e.target.closest('[data-effect-kind]');
  if (ekind) {
    // Switching kind updates the render and persists (the tool default, and a
    // picked region live). It also adopts the new kind's signature colour when
    // the region hasn't been hand-recoloured (effectColorForKind), so embers
    // arrive warm without ever clobbering a chosen hue. The panel re-renders so
    // the Density/Speed rows and the swatch follow the new kind.
    const kind = ekind.value;
    const cur = normalizeEffect(singleSelected()?.type === 'effect' ? singleSelected() : effectTool);
    applyEffectSetting({ kind, color: effectColorForKind(cur.color, cur.kind, kind) });
    renderInspector();
    return;
  }
  const range = e.target.closest('[data-light-range]');
  if (range) {
    applyLightSetting(lightRangePatch(range.dataset.lightRange, Number(range.value)));
    gridSliding = false;
    renderInspector(); // the Speed row appears/disappears with the movement fields
    return;
  }
  const anim = e.target.closest('[data-light-animation]');
  if (anim) {
    applyLightSetting({ animation: anim.value });
    renderInspector();
    return;
  }
  const flicker = e.target.closest('[data-light-flicker]');
  if (flicker) {
    applyLightSetting({ flicker: flicker.checked });
    renderInspector();
    return;
  }
  // The On/Off switch on a picked Light, and the "Affected by lighting"
  // opt-in on a picked Text/Drawing (ADR-0009's litBy).
  const lit = e.target.closest('[data-object-lit]');
  if (lit) {
    sendObject({ type: 'object/update', objectId: lit.dataset.objectLit, patch: { lit: lit.checked } });
    return;
  }
  const litBy = e.target.closest('[data-object-litby]');
  if (litBy) {
    sendObject({ type: 'object/update', objectId: litBy.dataset.objectLitby, patch: { litBy: litBy.checked } });
  }
});

// Which tool a swatch picker reads and writes, keyed by consumer — the swatch
// rows, the + save action and the HSL popover all route through this one map.
// `get` is the colour the + would save; `set` applies a pick (the text setters
// patch a selected Text live and keep the tool defaults current).
const SWATCH_CONSUMERS = {
  ping: { get: () => pingTool.color, set: (hex) => (pingTool.color = hex) },
  // The Grid's line colour is Scene state: picks persist through scene/set-grid
  // (slider streams already route via the data-hsl="grid" handlers).
  grid: {
    get: () => normalizeGrid(editingScene()?.scene.grid).color,
    set: (hex) => sendGrid({ color: hex }),
  },
  'text-fill': {
    get: () => (singleSelected()?.type === 'text' ? singleSelected().fill : textTool.fill),
    set: (hex) => applyTextSetting({ fill: hex }),
  },
  'text-outline': {
    get: () => (singleSelected()?.type === 'text' ? singleSelected().outlineColor : textTool.outlineColor),
    set: (hex) => applyTextSetting({ outlineColor: hex }),
  },
  draw: {
    get: () => (singleSelected()?.type === 'drawing' ? singleSelected().color : drawTool.color),
    set: (hex) => applyDrawSetting({ color: hex }),
  },
  light: {
    get: () => {
      const o = singleSelected();
      if (o?.type === 'token') return o.light?.color ?? tokenTool.light?.color ?? normalizeLight({}).color;
      if (o?.type === 'light') return o.color;
      if (isTokenTool()) return tokenTool.light?.color ?? normalizeLight({}).color;
      return lightTool.color;
    },
    set: (hex) => applyLightSetting({ color: hex }),
  },
  // An Effect Region's glow colour (ADR-0019). Follows the tool defaults, and
  // patches a selected Effect live.
  effect: {
    get: () => (singleSelected()?.type === 'effect' ? singleSelected().color : effectTool.color),
    set: (hex) => applyEffectSetting({ color: hex }),
  },
  // The Token chip's own colour (distinct from its embedded light's colour).
  'token-color': {
    get: () => (singleSelected()?.type === 'token' ? singleSelected().color : tokenTool.color),
    set: (hex) => applyTokenSetting({ color: hex }),
  },
  // The Scene's Ambient Light Colour is Scene state: picks persist through
  // scene/set-lighting, the Grid-colour idiom.
  ambient: {
    get: () => normalizeLighting(editingScene()?.scene.lighting).color,
    set: (hex) => sendLighting({ color: hex }),
  },
};

// A colour field: the label and one swatch showing the current colour — a
// .field--row, so colour aligns on the same axis as the panel's other row
// controls. Pressing the swatch opens an anchored popover holding the whole
// picking surface: the predefined palette, the DM's saved colours with a +
// that saves the current colour, and — once a saved swatch (or +) is picked —
// the HSL composer to recolour it (persisted on release) or delete it. One
// paradigm for every colour in the app, the Grid's included; nothing sits
// inline eating panel room. Saved colours are server state (one palette
// shared by every consumer).
function swatchPicker(label, consumer, current) {
  const custom = state.customColors ?? [];
  const cur = String(current || '').toLowerCase();
  const open = activeSwatch?.consumer === consumer;
  const sw = (color, attr, extra = '') =>
    `<button type="button" class="swatch${color.toLowerCase() === cur ? ' is-on' : ''}${extra}"
       style="--sw:${color}" ${attr} title="${color}" aria-label="${color}"></button>`;
  const predefined = PALETTE.map((c) => sw(c, `data-swatch data-color="${c}"`)).join('');
  const customSw = custom.map((c, i) => sw(c, `data-custom data-index="${i}"`)).join('');
  const add = `<button type="button" class="swatch swatch--add" data-swatch-add title="Save the current colour" aria-label="Save the current colour">+</button>`;
  const composer =
    open && activeSwatch.index != null
      ? `${hslControl(consumer, 'Edit colour', custom[activeSwatch.index] ?? cur)}
         <button class="btn btn--ghost btn--sm swatch-delete" data-swatch-delete>Delete colour</button>`
      : '';
  const popover = open
    ? `<div class="swatch-popover">
         <div class="swatch-row">${predefined}</div>
         <div class="swatch-row">${customSw}${add}</div>
         ${composer}
       </div>`
    : '';
  return `
    <div class="field field--row swatch-field" data-swatch-picker="${consumer}">
      <span class="field-label">${label}</span>
      <button type="button" class="swatch swatch--current${open ? ' is-open' : ''}" data-swatch-open
        style="--sw:${cur}" title="${cur}" aria-haspopup="true" aria-expanded="${open}"
        aria-label="${label}: ${cur} — open the colour picker"></button>
      ${popover}
    </div>`;
}

// Swatch picker interaction: the current-colour swatch toggles the popover;
// inside it, pick a predefined colour (sets it and closes — pick is done),
// open a saved one in the composer, save the current colour to the palette
// (opening it for tweaks), or delete a saved one (drops back to browsing).
// Saved colours are server state, so add/remove go over the socket and
// re-render on the echo; which consumer acts comes from the enclosing picker.
// activeSwatch = { consumer, index }: index null while browsing the popover,
// a palette index while the composer is editing that saved colour.
inspectorEl.addEventListener('click', (e) => {
  const picker = e.target.closest('[data-swatch-picker]');
  if (!picker) return;
  const consumer = picker.dataset.swatchPicker;
  const tool = SWATCH_CONSUMERS[consumer];
  if (!tool) return;
  const trigger = e.target.closest('[data-swatch-open]');
  if (trigger) {
    activeSwatch = activeSwatch?.consumer === consumer ? null : { consumer, index: null };
    renderInspector();
    return;
  }
  const pre = e.target.closest('[data-swatch][data-color]');
  if (pre) {
    tool.set(pre.dataset.color);
    activeSwatch = null;
    renderInspector();
    return;
  }
  const cust = e.target.closest('[data-custom]');
  if (cust) {
    const index = Number(cust.dataset.index);
    activeSwatch = { consumer, index };
    tool.set((state.customColors ?? [])[index] ?? tool.get());
    renderInspector();
    return;
  }
  const add = e.target.closest('[data-swatch-add]');
  if (add) {
    const color = tool.get().toLowerCase();
    const list = state.customColors ?? [];
    const idx = list.indexOf(color);
    if (idx >= 0) activeSwatch = { consumer, index: idx }; // already saved — just open it
    else {
      activeSwatch = { consumer, index: list.length }; // where it lands once the echo arrives
      sync.send({ type: 'palette/add', color });
    }
    renderInspector();
    return;
  }
  const del = e.target.closest('[data-swatch-delete]');
  if (del && activeSwatch) {
    sync.send({ type: 'palette/remove', index: activeSwatch.index });
    activeSwatch = { consumer: activeSwatch.consumer, index: null }; // back to browsing
    renderInspector();
  }
});

// The popover dismisses on a click anywhere outside it (a predefined pick
// inside already closed it above; the trigger toggles itself) and on Escape —
// captured so the Esc that closes a popover doesn't also drop the map
// selection.
document.addEventListener('click', (e) => {
  if (!activeSwatch) return;
  if (e.target.closest('.swatch-popover, [data-swatch-open]')) return;
  activeSwatch = null;
  renderInspector();
});
window.addEventListener(
  'keydown',
  (e) => {
    if (e.key !== 'Escape' || !activeSwatch) return;
    e.stopPropagation();
    activeSwatch = null;
    renderInspector();
  },
  true,
);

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
      <div class="field-group">
        ${pxRange('grid-cell', 'Cell size', 'cell', cell, 8, 256)}
        ${pxRange('grid-ox', 'Offset X', 'offsetX', g.offsetX, 0, cell)}
        ${pxRange('grid-oy', 'Offset Y', 'offsetY', g.offsetY, 0, cell)}
      </div>
      <div class="field-group">
        ${swatchPicker('Line colour', 'grid', g.color)}
        ${pxRange('grid-line', 'Line thickness', 'lineWidth', g.lineWidth, 1, 8)}
        ${pxRange('grid-opacity', 'Line opacity', 'opacity', Math.round(g.opacity * 100), 0, 100, { unit: '%' })}
      </div>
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
          ? 'Drag the offsets to line the Grid up with the map’s printed cells. Toggle the Grid’s visibility in the status bar — hidden hides it on both screens (it ghosts through here while this tab is open).'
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

function sendObject(message) {
  const id = editingSceneId;
  if (id) sync.send({ ...message, id });
}

// Type-filter bar toggles (ticket 04): clicking an icon flips its type in/out of
// the active Set, then re-renders the list. The button blurs on pointer clicks to
// avoid the Chrome button-focus trap (event.detail > 0 = real pointer, not key).
inspectorEl.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-type-filter]');
  if (!btn) return;
  if (e.detail > 0) btn.blur();
  const t = btn.dataset.typeFilter;
  if (activeTypeFilters.has(t)) {
    activeTypeFilters.delete(t);
  } else {
    activeTypeFilters.add(t);
  }
  renderInspector();
  saveViewState();
});

// The object-list actions: the add-image upload, the per-row eye / padlock /
// shared toggles, the pinned Camera row's pair, delete from a selection panel,
// and row click → select. Kept separate from the grid handlers above so each
// surface's wiring stays self-contained.
inspectorEl.addEventListener('click', (e) => {
  const add = e.target.closest('[data-action="object-add-image"]');
  if (add) {
    e.preventDefault(); // the button sits in the accordion summary — don't fold it
    overlayPicker.click();
    return;
  }
  const del = e.target.closest('[data-action="object-delete"]');
  if (del) {
    const id = del.dataset.id;
    if (textEdit?.id === id) {
      // Deleting the Text being edited: its words die with it — discard the
      // editor rather than commit an update to an Object that's going away.
      textEdit.el.remove();
      textEdit = null;
    }
    selection.delete(id);
    sendObject({ type: 'object/remove', objectId: id });
    return;
  }
  const eye = e.target.closest('[data-obj-eye]');
  if (eye) {
    const o = findAnyObject(eye.dataset.objEye);
    if (o) sendObject({ type: 'object/set-visible', objectId: o.id, visible: !o.visible });
    return;
  }
  const lock = e.target.closest('[data-obj-lock]');
  if (lock) {
    // Locking keeps the selection — a locked Object stays selectable (via its
    // row) with its handles inert until unlocked (ticket 03).
    const id = lock.dataset.objLock;
    sendObject({ type: 'object/set-lock', objectId: id, locked: !objectLocked(id) });
    return;
  }
  const share = e.target.closest('[data-obj-share]');
  if (share) {
    const o = findAnyObject(share.dataset.objShare);
    if (o) sendObject({ type: 'object/set-shared', objectId: o.id, shared: !o.shared });
    return;
  }
  if (e.target.closest('[data-cam-eye]')) {
    cameraHidden = !cameraHidden;
    render();
    return;
  }
  if (e.target.closest('[data-cam-lock]')) {
    if (editingSceneId) {
      sync.send({ type: 'scene/set-camera-lock', id: editingSceneId, locked: !cameraLockedNow() });
    }
    return;
  }
  if (e.target.closest('[data-cam-select]')) {
    selectCamera();
    return;
  }
  // The Group's collapse chevron folds its children away (view-local, ticket 08
  // persists it). Blur on a pointer click so the button can't trap Space+drag.
  const collapse = e.target.closest('[data-group-collapse]');
  if (collapse) {
    if (e.detail > 0) collapse.blur();
    const id = collapse.dataset.groupCollapse;
    if (collapsedGroups.has(id)) collapsedGroups.delete(id);
    else collapsedGroups.add(id);
    renderInspector();
    saveViewState();
    return;
  }
  if (e.target.closest('.obj-name-input')) return; // the click that opened the editor — not a row pick
  const rename = e.target.closest('[data-obj-rename]');
  if (rename && !e.shiftKey) {
    beginObjectRename(rename); // reached by synthetic clicks only — a real press opened it on mousedown
    return;
  }
  // The Group's own row grabs the Group as one unit (the OBS model, ADR-0011) —
  // the map never picks a Group, its row does.
  const groupRow = e.target.closest('[data-group-select]');
  if (groupRow) {
    commitTextEdit(); // picking something else ends an open inline Text edit
    selectGroupRow(groupRow.dataset.groupSelect);
    return;
  }
  // Shift ranges from the anchor, cmd/ctrl toggles the one row — standard list
  // multi-select, working even when the click lands on the name.
  const row = e.target.closest('[data-obj-select]');
  if (row) {
    commitTextEdit(); // picking something else ends an open inline Text edit
    selectObjectRow(row.dataset.objSelect, { range: e.shiftKey, toggle: e.metaKey || e.ctrlKey });
  }
});

// The rename opens on press, not on click. A click can be swallowed: any
// repaint between mousedown and mouseup (an echo from the other window, or a
// blurred field's change→send→echo) detaches the name and the browser drops
// the click. On press the span is still live by definition. preventDefault
// keeps the press from blurring a focused field first (beginObjectRename moves
// focus itself); a Shift- or cmd/ctrl-press falls through to extend or toggle
// the selection on click instead of renaming.
inspectorEl.addEventListener('mousedown', (e) => {
  const span = e.target.closest('[data-obj-rename]');
  if (!span) return;
  e.preventDefault();
  if (e.button !== 0 || e.shiftKey || e.metaKey || e.ctrlKey) return;
  beginObjectRename(span);
});

// Click a row's name to rename it in place: the name span becomes an edit box
// right there in the row. Enter or clicking away commits (object/rename — the
// echo repaints every window), Esc cancels, and clearing the box restores the
// type's derived default name. The row's drag is parked while editing so
// selecting text can't start a reorder.
function beginObjectRename(span) {
  const id = span.dataset.objRename;
  const open = inspectorEl.querySelector('.obj-name-input');
  if (open) {
    open.blur(); // commits the other row's edit and repaints the list…
    span = inspectorEl.querySelector(`[data-obj-rename="${CSS.escape(id)}"]`); // …so re-find this row's span
    if (!span) return;
  }
  const o = findAnyObject(id);
  if (!o) return;
  const row = span.closest('.obj-row');
  if (row) row.draggable = false;
  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'obj-name-input';
  input.maxLength = 80;
  input.value = o.name || '';
  input.placeholder = objectDisplayName({ ...o, name: '' });
  input.setAttribute('aria-label', 'Object name');
  let done = false; // finish() runs once — removing the input fires its blur
  const finish = (commit) => {
    if (done) return;
    done = true;
    const name = input.value.trim();
    if (commit && name !== (o.name || '')) sendObject({ type: 'object/rename', objectId: id, name });
    input.remove(); // release renderInspector's editor guard before repainting
    renderInspector(); // restore the row now; a real change re-renders on the echo too
  };
  input.addEventListener('blur', () => finish(true));
  input.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter') {
      ev.preventDefault();
      finish(true);
    } else if (ev.key === 'Escape') {
      ev.stopPropagation(); // this Esc closes the edit box, not the selection
      finish(false);
    }
  });
  span.replaceWith(input);
  input.focus();
  input.select();
}

// Selecting from the list lands on the neutral pointer with that Object picked
// (tool and selection are mutually exclusive) — and it's the one way a locked
// Object can still be selected (its canvas frame ignores the pointer).
// Modifiers mirror a standard list box: shift extends a contiguous range from
// the anchor, cmd/ctrl toggles the one row in/out of the multi-selection, and a
// plain click replaces the selection and re-anchors here. Shift wins when both
// are held, matching Finder/Explorer.
function selectObjectRow(id, { range = false, toggle = false } = {}) {
  const o = findAnyObject(id);
  if (!o) return;
  activeTool = 'select';
  // Shift ranges from the anchor; with no live anchor to range from, it falls
  // through to a plain pick. Otherwise cmd/ctrl toggles the one row and a bare
  // click replaces the selection.
  if (!(range && selectRangeTo(id))) {
    if (toggle) toggleSelected(id);
    else selectOnly(id);
  }
  render();
}

// Replace the selection with the contiguous run of Object rows from the anchor
// to `id`, in the list's displayed order. Reads the rendered rows straight from
// the DOM so the range tracks exactly what the DM sees — filtered, collapsed and
// group-nested rows included — without re-deriving the row model. Returns false
// (so the caller falls back to a plain pick) when there's no live anchor, the
// anchor is the clicked row, or either row isn't currently on screen.
function selectRangeTo(id) {
  if (!selectionAnchor || selectionAnchor === id) return false;
  const order = [...inspectorEl.querySelectorAll('[data-obj-list] [data-obj-select]')].map(
    (el) => el.dataset.objSelect,
  );
  const run = rangeBetween(order, selectionAnchor, id);
  if (!run.length) return false;
  selection.clear();
  cameraSelected = false;
  selectedGroupId = null;
  for (const rid of run) selection.add(rid);
  // The anchor stays put so dragging the other end re-picks from the same origin.
  return true;
}

// Selecting a Group from its list row grabs the Group as one unit (the OBS
// model, ADR-0011): the map never picks a Group, its row does. Lands on the
// neutral pointer with the Group panel showing (rename + the three override
// toggles, Ungroup, Delete). Never additive — a Group is a single pick.
function selectGroupRow(id) {
  if (findObject(id)?.type !== 'group') return;
  activeTool = 'select';
  clearSelection();
  selectedGroupId = id;
  render();
}

// Selecting the Camera — from its pinned row here, or by grabbing the frame on
// the canvas: highlights both, and the frame grows its resize handles. The
// Camera never joins a group (it isn't an Object), so this is always exclusive.
function selectCamera() {
  activeTool = 'select';
  clearSelection();
  cameraSelected = true;
  render();
}

// Select a row from the keyboard (Enter/Space), mirroring the click. Only when
// the row itself is focused — a button inside it keeps its own Enter/Space.
inspectorEl.addEventListener('keydown', (e) => {
  const t = e.target;
  // F2 renames the focused Object/Group row (the OS rename key), so inline rename
  // isn't mouse-only. The row carries the rename span; the Camera has none.
  if (e.key === 'F2') {
    const span = t.querySelector?.('[data-obj-rename]');
    if (span) {
      e.preventDefault();
      beginObjectRename(span);
    }
    return;
  }
  if (e.key !== 'Enter' && e.key !== ' ') return;
  if (t.matches?.('[data-cam-select]')) {
    e.preventDefault();
    selectCamera();
  } else if (t.matches?.('[data-group-select]')) {
    e.preventDefault();
    selectGroupRow(t.dataset.groupSelect);
  } else if (t.matches?.('[data-obj-select]')) {
    e.preventDefault();
    selectObjectRow(t.dataset.objSelect, { range: e.shiftKey, toggle: e.metaKey || e.ctrlKey });
  }
});

// Remember the accordion's fold across re-renders (view-local, like the library's).
inspectorEl.addEventListener(
  'toggle',
  (e) => {
    if (e.target.matches?.('.obj-section')) objectListOpen = e.target.open;
  },
  true,
);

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

// Pull the server-suggested filename out of a Content-Disposition header
// (`attachment; filename="…"`); fall back to `<name>.emberforge.zip` when the
// header is absent or unparseable, so the download always has a sensible name.
function downloadName(disposition, name) {
  const match = /filename="([^"]+)"/.exec(disposition ?? '');
  if (match) return match[1];
  return `${name ?? 'campaign'}.emberforge.zip`;
}

// The archive filename to suggest in the desktop Save As dialog (#74). Mirrors
// the server's safeDownloadName (server/transfer.js) so a native export and a
// browser download name the file identically: any char outside [A-Za-z0-9-_ .]
// becomes a dash, dash runs collapse, edges are trimmed, and an empty/all-unsafe
// name falls back to `campaign`. The `.emberforge.zip` extension is appended here.
function suggestedExportName(name) {
  const base = String(name ?? '')
    .replace(/[^A-Za-z0-9\-_ .]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[-\s]+|[-\s]+$/g, '');
  return `${base || 'campaign'}.emberforge.zip`;
}

// One delegated click handler for the whole library. Buttons carry a
// data-action; a click on a scene row (but not its buttons) presents it.
// Create a Scene in a Campaign after naming it. Shared by the sidebar's New scene
// row and the home / campaign-empty CTA so the one flow is never duplicated.
async function promptNewScene(campaignId) {
  if (!campaignId) return;
  const name = await promptDialog({
    title: 'New scene',
    label: 'Scene name',
    value: 'Untitled scene',
    placeholder: 'Untitled scene',
    confirmLabel: 'Create',
  });
  if (name) sync.send({ type: 'scene/create', campaignId, name });
}

// The sidebar's only actions now are the Scene list ones: open a Scene for
// editing, and add a new Scene. Campaign lifecycle moved to the File menu (below).
libraryEl.addEventListener('click', async (e) => {
  const actionEl = e.target.closest('[data-action]');
  if (!actionEl || !libraryEl.contains(actionEl)) return;
  const { action, id, campaign } = actionEl.dataset;

  switch (action) {
    case 'edit':
      openForEditing(id);
      break;
    case 'new-scene':
      promptNewScene(campaign);
      break;
  }
});

// A Scene row is a <div role="option"> (it select-drags), so Enter/Space needs an
// explicit bridge to open it — without this the sidebar's primary action is
// mouse-only (WCAG 2.1.1). New Scene is a real <button> and keeps its own keys.
libraryEl.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' && e.key !== ' ') return;
  const row = e.target.closest('[data-action="edit"]');
  if (!row || !libraryEl.contains(row)) return;
  e.preventDefault();
  openForEditing(row.dataset.id);
});

// Export the Campaign to a versioned .zip (ADR-0015). Native Save As in the
// desktop shell (#74); a throwaway <a download> in a plain browser.
async function exportCampaign(id) {
  const c = state.campaigns.find((x) => x.id === id);

  // Desktop shell (#74): a native Save As dialog instead of a browser download.
  // The main process shows the dialog, fetches the same server zip, and writes it
  // to the chosen path — so no blob/<a download> here. The suggested filename
  // matches the server's naming; folder memory is main's.
  if (window.emberforge?.isDesktop) {
    const task = startProgress('Preparing export…', { icon: 'download' });
    try {
      task.indeterminate('Saving export…');
      const result = await window.emberforge.saveCampaignExport({
        campaignId: id,
        suggestedName: suggestedExportName(c?.name),
      });
      // A cancelled Save As is not a failure — just dismiss the pill.
      if (result?.canceled) task.dismiss();
      else task.done();
    } catch (err) {
      console.error('Campaign export failed:', err);
      task.fail('Export failed');
    }
    return;
  }

  // A plain browser download: fetch the zip the server built, then hand it to the
  // browser via a throwaway <a download>. Read-only — nothing modal, no options
  // (ticket 01). The server names the file; we fall back to the campaign name if
  // the header is missing. "Preparing…" spins while the server bundles the zip
  // (the wait before the response headers arrive); once bytes flow it switches to
  // a real download read-out against Content-Length.
  const task = startProgress('Preparing export…', { icon: 'download' });
  try {
    const res = await fetch(`/api/campaigns/${encodeURIComponent(id)}/export`);
    if (!res.ok) {
      console.error('Campaign export failed:', res.status);
      task.fail('Export failed');
      return;
    }
    // Stay on the spinner until the first byte-count arrives; a progress event
    // promotes the pill to a real bar (and if the server sends no Content-Length,
    // it just keeps spinning rather than sticking at 0%).
    task.indeterminate('Downloading export…');
    const blob = await downloadWithProgress(res, (f) => task.fraction(f));
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = downloadName(res.headers.get('Content-Disposition'), c?.name);
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    task.done();
  } catch (err) {
    console.error('Campaign export failed:', err);
    task.fail('Export failed');
  }
}

// Rename the Campaign after prompting for a new name.
async function renameCampaign(id) {
  const c = state.campaigns.find((x) => x.id === id);
  const name = await promptDialog({
    title: 'Rename campaign',
    label: 'Campaign name',
    value: c?.name ?? '',
  });
  if (name) sync.send({ type: 'campaign/rename', id, name });
}

// Delete the Campaign after a themed confirm — permanent, so it names the cost.
async function deleteCampaign(id) {
  const c = state.campaigns.find((x) => x.id === id);
  if (
    c &&
    (await confirmDialog({
      title: 'Delete campaign?',
      body: `“${c.name}” and its ${c.scenes.length} scene(s) will be permanently deleted. This can’t be undone.`,
    }))
  )
    sync.send({ type: 'campaign/delete', id });
}

// The Campaign-lifecycle bridge (ADR-0016): the File menu triggers Export / Rename
// / Delete by clicking the hidden #campaign-bridge button that carries the Active
// Campaign's id (renderCampaignBridge). This delegated handler dispatches them.
campaignBridgeEl.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-action]');
  if (!btn) return;
  const { action, id } = btn.dataset;
  if (action === 'campaign-export') exportCampaign(id);
  else if (action === 'campaign-rename') renameCampaign(id);
  else if (action === 'campaign-delete') deleteCampaign(id);
});

// The library-level per-Campaign collapse state is retired (ADR-0018): the sidebar
// shows one Campaign now, so there is nothing to fold between — it always renders
// expanded (<details open>).

document.querySelector('[data-action="new-campaign"]').addEventListener('click', async () => {
  const name = await promptDialog({
    title: 'New campaign',
    label: 'Campaign name',
    value: 'Untitled campaign',
    placeholder: 'Untitled campaign',
    confirmLabel: 'Create',
  });
  if (!name) return;
  // The client mints the Campaign id and sends it (ADR-0018 §3.9), so the activation
  // can key on a real id the moment the create lands. The server honours a well-formed,
  // non-colliding id and otherwise echoes campaign/create-rejected (onCreateRejected).
  const id = crypto.randomUUID();
  sync.send({ type: 'campaign/create', id, name });
  // Creating a Campaign makes it the Active Campaign — check-then-pend against the
  // broadcast that will carry it (which stops any current presentation via the
  // invariant, blanking the Viewer if a Scene was On Air).
  activateOnceAvailable(id);
});

// Decode the base64 archive the desktop picker (#74) hands back into an
// ArrayBuffer, the same shape the browser's file.arrayBuffer() yields — so the
// import flow below is identical whichever way the bytes arrived.
function base64ToArrayBuffer(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

// Run the all-or-nothing import for an archive's bytes (an ArrayBuffer): peek to
// validate + detect a name collision, resolve Keep Both / Replace when one is
// found, then commit. Shared verbatim by the browser file-input path and the
// desktop native-Open path (#74) — the ONLY thing that differs between them is
// how the bytes are acquired; this collision handling is never duplicated.
async function runCampaignImport(bytes) {
  // One pill spans the whole import: % while the archive uploads, then a spin
  // through the server-side validate. Failures hand off to the modal below (it
  // carries the server's specific reason), so the pill only shows progress and
  // success — it dismisses without a failure flash when the modal takes over.
  const task = startProgress('Uploading campaign…');
  try {
    // Peek first: the server validates the archive and reports whether the name
    // collides with an existing campaign. Writes nothing.
    const peek = await uploadWithProgress(
      '/api/import/peek',
      { headers: { 'Content-Type': 'application/zip' }, body: bytes },
      (f) => task.fraction(f),
    );
    task.indeterminate('Validating campaign…');
    const peekData = peek.json();
    if (!peek.ok) {
      task.dismiss();
      await importFailed(peekData.error);
      return;
    }
    const { name, collisionId } = peekData;
    let query = 'mode=new';
    if (collisionId != null) {
      const choice = await collisionDialog({ name });
      if (choice === null) {
        task.dismiss(); // Cancel — nothing written.
        return;
      }
      if (choice === 'replace') {
        query = `mode=replace&target=${encodeURIComponent(collisionId)}`;
      }
    }
    // Commit: send the same bytes. On success the WS broadcast re-renders the
    // library (appended, or in the replaced campaign's slot) — nothing to do here.
    // The upload fraction drives the pill first; once the bytes land the server
    // generates each Scene's Pyramid and streams import/progress, which
    // onImportProgress folds into this same pill via activeImportTask.
    task.label('Importing campaign…').fraction(0);
    activeImportTask = task;
    const commit = await uploadWithProgress(
      `/api/import?${query}`,
      { headers: { 'Content-Type': 'application/zip' }, body: bytes },
      (f) => task.fraction(f),
    );
    if (commit.ok) {
      task.done();
      // An import rewrites Scenes wholesale — in replace mode, over Scenes that
      // may be sitting under a live Undo History. Every stack is stale against
      // what just landed, so drop the lot (ADR-0021).
      undoHistory.clearAll();
      discardVisionStep();
      pushEditMenuState();
      // Importing a Campaign makes the resulting Campaign the Active Campaign (new and
      // replace modes). Read the id from the response (index.js returns it after the
      // commit's broadcast, so the broadcast may already have landed) and check-then-pend
      // against it — race-free either ordering (ADR-0018 §3.9).
      const { campaignId } = commit.json();
      if (campaignId) activateOnceAvailable(campaignId);
    } else {
      task.dismiss();
      await importFailed(commit.json().error);
    }
  } catch (err) {
    console.error('Campaign import failed:', err);
    task.dismiss();
    await importFailed();
  } finally {
    activeImportTask = null;
  }
}

// Import a campaign from an .emberforge.zip (ticket 03). Library-level: an import
// always produces a NEW campaign, so it lives in the header beside New Campaign,
// not on a row. The server does the work; we pick the file, peek for a name
// collision, then commit (new / replace) — the state broadcast re-renders us.
document.querySelector('[data-action="import-campaign"]').addEventListener('click', async (e) => {
  // Blur on a pointer click so this header button can't trap a later Space+drag pan
  // (project button-focus ruling). A key-triggered click (detail 0) keeps focus.
  if (e.detail > 0) e.currentTarget.blur();

  // Desktop shell (#74): a native Open dialog instead of a file <input>. The main
  // process shows the dialog (remembered folder, campaign-archive filter) and
  // returns the chosen file's bytes; feed them into the SAME import flow below.
  if (window.emberforge?.isDesktop) {
    const picked = await window.emberforge.pickCampaignImportFile();
    if (picked?.canceled) return; // DM backed out of the Open dialog
    await runCampaignImport(base64ToArrayBuffer(picked.data));
    return;
  }

  // A throwaway file input: opening the OS picker straight from the click keeps the
  // user gesture, so the browser doesn't block it.
  const picker = document.createElement('input');
  picker.type = 'file';
  picker.accept = '.zip';
  picker.addEventListener('change', async () => {
    const file = picker.files?.[0];
    if (!file) return;
    await runCampaignImport(await file.arrayBuffer());
  });
  picker.click();
});

// Surface an import failure to the DM in-band. There's no toast/notice system, so we
// reuse the existing confirm modal as an OK-only acknowledgement (the server sends a
// single clear message; we show it verbatim, or a fallback when we have none).
function importFailed(message) {
  return confirmDialog({
    title: 'Import failed',
    body: message || 'This campaign could not be imported.',
    confirmLabel: 'OK',
  });
}

// The server refused a client-minted create id (ADR-0018 §3.9) — a malformed or
// colliding id, never a silent re-mint. The create never broadcasts, so clear the
// pending activation it can no longer resolve (else it would strand), and surface the
// failure through the same OK-only modal an import failure uses.
function onCreateRejected({ id, reason }) {
  if (pendingActivationCampaignId === id) pendingActivationCampaignId = null;
  createFailed(reason);
}

// Surface a create failure in-band, reusing importFailed's OK-only-modal pattern (no
// toast/notice system exists). The server sends one clear reason; show it, or a
// fallback when we have none.
function createFailed(message) {
  return confirmDialog({
    title: 'Couldn’t create campaign',
    body: message || 'This campaign could not be created.',
    confirmLabel: 'OK',
  });
}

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

// A pre-tiling ("legacy") Scene has a background but no Tile Pyramid. When the DM
// opens one FOR EDITING — a prep action, never presenting — ask the server to
// generate the Pyramid from the on-disk original (ADR-0017, legacy migration);
// its broadcast then re-renders the stage from Tiles, so heavy legacy maps get
// the same tiled treatment without a big-bang upgrade. Two guards keep this to a
// single request: `preparingTiles` drops a re-render that fires mid-flight, and
// `attemptedTiles` (keyed by the exact background) stops a retry storm once a
// request has completed or failed — a reload (or a genuine background swap, which
// mints a new filename → a new key) is what re-arms it. A pill reports the
// "Preparing background…" wait and a clear "Couldn't prepare background" on error.
const preparingTiles = new Set(); // sceneId with an ensure-tiles request in flight
const attemptedTiles = new Set(); // `${sceneId}|${file}` already asked this session
function ensureSceneTiles(sceneId) {
  const found = findScene(sceneId);
  const bg = found?.scene.background;
  if (!bg || bg.tiles) return; // no background, or already tiled — nothing to prepare
  const key = `${sceneId}|${bg.file}`;
  if (preparingTiles.has(sceneId) || attemptedTiles.has(key)) return;
  preparingTiles.add(sceneId);
  attemptedTiles.add(key);
  const task = startProgress('Preparing background…'); // starts as a sliding (indeterminate) bar
  // Only ever `expectedFile`: this trigger fires solely for a legacy, tileless
  // background (we returned above if it already had a Pyramid), so there is no
  // baseId to send. The endpoint's race guard still refuses the apply if the
  // background was replaced underneath while the server was generating.
  fetch(`/api/scenes/${encodeURIComponent(sceneId)}/ensure-tiles`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ expectedFile: bg.file }),
  })
    .then((res) => {
      if (res.ok) task.done();
      else task.fail("Couldn't prepare background");
    })
    .catch(() => task.fail("Couldn't prepare background"))
    .finally(() => preparingTiles.delete(sceneId));
}

async function uploadBackground(sceneId, file) {
  if (!sceneId || !file || !file.type.startsWith('image/')) return;
  // The server is the sole source of Scene Space now (ADR-0017): it reads the
  // native dimensions itself and builds the Tile Pyramid, so the client no longer
  // probes the image — it just POSTs the original bytes. Map images run to many
  // MB, so show a real upload read-out; the server's broadcast re-renders the
  // stage/thumb once the Pyramid is published.
  const task = startProgress('Uploading background…');
  try {
    const res = await uploadWithProgress(
      `/api/scenes/${encodeURIComponent(sceneId)}/background`,
      { headers: { 'Content-Type': file.type }, body: file },
      (f) => task.fraction(f),
    );
    if (res.ok) task.done();
    else task.fail('Upload failed');
  } catch {
    task.fail('Upload failed');
  }
}

// Rotate the Scene's background 90°. The turn is entirely server-side now
// (ADR-0017, issue #86): the browser POSTs a direction and the server rotates the
// retained original and regenerates the Tile Pyramid — so no browser path decodes
// the whole original. Reusing the set-background path server-side, the Scene Space
// transposes and the Camera and Fog are re-clamped exactly as on any Replace;
// Overlays keep their Scene-Space placement. `expectedFile` guards the rotate
// against a background that was replaced underneath.
async function rotateBackground(sceneId, dir) {
  const found = findScene(sceneId);
  const bg = found?.scene.background;
  if (!bg) return;
  const task = startProgress('Rotating background…');
  try {
    const res = await fetch(`/api/scenes/${encodeURIComponent(sceneId)}/rotate-background`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ dir, expectedFile: bg.file }),
    });
    if (res.ok) task.done();
    else task.fail('Rotate failed');
  } catch {
    task.fail('Rotate failed');
  }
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
  const task = startProgress('Uploading overlay…');
  try {
    const res = await uploadWithProgress(
      `/api/scenes/${encodeURIComponent(sceneId)}/overlays?w=${size.w}&h=${size.h}`,
      { headers: { 'Content-Type': file.type }, body: file },
      (f) => task.fraction(f),
    );
    if (res.ok) task.done();
    else task.fail('Upload failed');
  } catch {
    task.fail('Upload failed');
  }
}

// Clicking the empty-stage drop zone or the Replace button opens the picker; the
// floating "Put on air" badge presents the edited Scene.
stageEl.addEventListener('click', (e) => {
  if (e.target.closest('[data-action="pick-bg"], [data-action="replace-bg"]')) filePicker.click();
  const live = e.target.closest('[data-action="go-live"]');
  if (live) sync.send({ type: 'present', sceneId: live.dataset.id });
  // Home / campaign-empty affordances live on the stage (the sidebar is hidden in
  // Landing). New / Import click the hidden #menu-bridge controls — the same DOM
  // controls the File menu drives (ADR-0016) — so their flows are never
  // duplicated; Open reactivates a Campaign; New scene reuses the shared prompt.
  const home = e.target.closest('[data-action]');
  if (!home || !stageEl.contains(home)) return;
  switch (home.dataset.action) {
    case 'new-campaign':
      document.querySelector('#menu-bridge [data-action="new-campaign"]')?.click();
      break;
    case 'import-campaign':
      document.querySelector('#menu-bridge [data-action="import-campaign"]')?.click();
      break;
    case 'open-campaign':
      activateCampaign(home.dataset.id);
      break;
    case 'new-scene':
      promptNewScene(home.dataset.campaign);
      break;
  }
});
stageEl.addEventListener('keydown', (e) => {
  if ((e.key === 'Enter' || e.key === ' ') && e.target.closest('[data-action="pick-bg"]')) {
    e.preventDefault();
    filePicker.click();
  }
});

// OS drag-and-drop image import (ticket #75). Only intercepts drops that carry
// actual files from the OS — not the app's internal library / group reorders
// (those set dataTransfer.types to ['text/plain'] or similar, never 'Files').
//
// Routing rule: if the Scene has no background yet, the first dropped image
// becomes the background (so a DM can drop a map directly from the file manager).
// Once a background exists every dropped image is added as an overlay instead,
// so subsequent drops augment without clobbering the map the DM chose. Multiple
// files dropped at once follow the same rule — at most one background per drop
// (the first), then overlays.
//
// Unsupported types and files over 64 MB are rejected via a progress-pill
// task.fail(), matching how the existing upload functions surface errors.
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

  const raw = [...e.dataTransfer.files];
  if (raw.length === 0) return;

  const { accepted, rejected } = filterDropFiles(raw);

  // Surface rejected files via the progress-pill error channel so feedback is
  // consistent with the rest of the upload validation UI.
  const msg = rejectionMessage(rejected);
  if (msg) {
    const task = startProgress('Drop rejected');
    task.fail(msg);
  }

  if (accepted.length === 0) return;

  const found = findScene(editingSceneId);
  const hasBackground = Boolean(found?.scene.background);
  const routed = dropRoute(accepted, hasBackground);

  for (const { file, route } of routed) {
    if (route === 'background') {
      uploadBackground(editingSceneId, file);
    } else {
      uploadOverlay(editingSceneId, file);
    }
  }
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
  // A Measurement or Text under the pointer wins over panning the frame body (it
  // sits below the Camera, so its own handler can't see the click) — yield so it
  // can select it.
  if (!handle && objectAtPoint(e.clientX, e.clientY)) return;
  const presented = editingScene();
  if (!presented?.scene.background) return;

  // Grabbing the frame makes the Camera the selection: its resize handles appear
  // and the pinned list row highlights. Re-find the live frame after the rebuild
  // so the same gesture keeps panning it.
  if (!cameraSelected || selection.size) {
    clearSelection();
    cameraSelected = true;
    renderStage();
    renderInspector();
  }
  const frameEl = stageEl.querySelector('.camera') ?? cameraEl;

  const canvas = stageEl.querySelector('.scene-canvas').getBoundingClientRect();
  camDrag = {
    sceneId: presented.scene.id,
    scene: presented.scene.background, // Scene Space (w, h) bounding the Camera
    handle, // null → pan the whole frame; otherwise resize from that handle
    startX: e.clientX,
    startY: e.clientY,
    startCam: presented.scene.camera ?? defaultCamera(presented.scene.background),
    canvas,
    el: frameEl,
    cam: presented.scene.camera ?? defaultCamera(presented.scene.background),
  };
  e.preventDefault();
  frameEl.setPointerCapture?.(e.pointerId);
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
  clampCamLabel();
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
const lightPreviewEl = document.getElementById('light-preview');
const fogDisplayEl = document.getElementById('fog-display');
const wallLinesEl = document.getElementById('wall-lines');
const snapModeEl = document.getElementById('snap-mode');
const snapSizeEl = document.getElementById('snap-size');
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

// Write the current pan/zoom onto the live canvas and refresh the zoom readout.
// `--zoom` is published so the chrome layered over the map (the Camera frame, its
// grab handles, and Measurement rulers) can counter-scale by 1/zoom in CSS and
// hold a constant on-screen size at any zoom. Split out from applyView() so the
// hot gesture path can write the transform without the label's forced reflow
// (clampCamLabel reads getBoundingClientRect); the frame flush does the label
// once. This function reads nothing — pure writes, no layout thrash.
function writeViewTransform() {
  const c = stageEl.querySelector('[data-canvas]');
  if (c) {
    c.style.transform = `translate(${view.panX}px, ${view.panY}px) scale(${view.zoom})`;
    c.style.setProperty('--zoom', String(view.zoom));
  }
  if (sbZoomEl) sbZoomEl.textContent = `${Math.round(view.zoom * 100)}%`;
  invalidateCanvasRect(); // the canvas just moved/scaled; the cached rect is stale
}

// The transform plus the label clamp. Used by the one-shot callers (a fresh
// stage rebuild, resetView, the +/- zoom buttons) where a single forced reflow
// is fine. The continuous pan/wheel path goes through scheduleView() instead.
function applyView() {
  writeViewTransform();
  cullBackgroundTiles();
  clampCamLabel();
}

// Pan and wheel fire far above the frame rate on high-Hz mice and trackpads;
// writing the transform (and forcing the label's reflow) on every raw event
// pegs the CPU. Coalesce to one visual update per frame: the handlers record
// intent into `view` (a pan) or `pendingZoom` (a wheel burst), and this flush
// applies it once. A wheel burst accumulates its factor onto the pending target
// and pins the last cursor point, so N notches in a frame cost one zoom solve.
let viewFlushQueued = false;
let pendingZoom = null; // { x, y, zoom } target for a coalesced wheel/zoom burst
function flushView() {
  viewFlushQueued = false;
  if (pendingZoom) {
    const { x, y, zoom } = pendingZoom;
    pendingZoom = null;
    zoomAt(x, y, zoom); // synchronous pin math + its own single label clamp
  } else {
    applyView();
  }
}
function scheduleView() {
  if (viewFlushQueued) return;
  viewFlushQueued = true;
  requestAnimationFrame(flushView);
}

// Cached on-screen rect of the Scene canvas. The hover/move path reads it on
// every pointermove — to map screen → Scene Space for the coordinate readout,
// the fog-brush cursor, and wall/door snapping. Calling getBoundingClientRect
// there forced a synchronous layout of the whole map DOM on every move, and
// because Blink couples SVG layout with paint, that re-rasterised every full-
// scene SVG layer (grid, walls, measures — all non-scaling-stroke). On a busy
// Scene that is the "whole map flashes green on hover" jank; an empty Scene
// barely notices. The rect only changes when the canvas moves or resizes, so
// cache it and recompute lazily. (Firefox stayed smooth because it doesn't
// couple the two the same way.)
let canvasRectCache = null;
function canvasRect() {
  const c = stageEl.querySelector('[data-canvas]');
  if (!c) return null;
  if (!canvasRectCache) canvasRectCache = c.getBoundingClientRect();
  return canvasRectCache;
}
function invalidateCanvasRect() {
  canvasRectCache = null;
}
// The stage container is stable across scene rebuilds; observing it catches every
// size change (window, library collapse, inspector) without enumerating them. A
// scroll anywhere can shift the canvas's viewport position without resizing it,
// so drop the cache on scroll too. Pan/zoom invalidate directly (writeViewTransform).
// A resize changes which background Tiles are on screen (the viewport grew or
// shrank), so re-cull too — through scheduleView so it's coalesced to one rAF and
// never re-enters layout inside the observer callback.
new ResizeObserver(() => {
  invalidateCanvasRect();
  scheduleView();
}).observe(stageEl);
window.addEventListener('scroll', invalidateCanvasRect, { capture: true, passive: true });

// Keep the Camera label readable when the frame's top-left corner is panned or
// zoomed out of view: nudge it along the inside of the frame so it hugs the
// visible stage edge instead of clipping (the Figma frame-label behaviour).
// Screen-space deltas divide by the view zoom because the label rides inside the
// scaled canvas. Runs on every applyView() (pan/zoom/rebuild all funnel through
// it) and on paintCameraFrame() (mid-drag, when renderStage bows out).
function clampCamLabel() {
  const cam = stageEl.querySelector('[data-camera]');
  const label = cam?.querySelector('.cam-label');
  if (!label) return;
  const s = stageEl.getBoundingClientRect();
  const c = cam.getBoundingClientRect();
  const l = label.getBoundingClientRect();
  const maxX = c.width - l.width - 12; // stay inside the frame (6px inset each side)
  const maxY = c.height - l.height - 12;
  const dx = Math.min(Math.max(0, s.left - c.left), Math.max(0, maxX));
  const dy = Math.min(Math.max(0, s.top - c.top), Math.max(0, maxY));
  label.style.translate = dx || dy ? `${dx / view.zoom}px ${dy / view.zoom}px` : '';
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
  writeViewTransform();
  const after = c.getBoundingClientRect();
  view.panX += clientX - (after.left + fx * after.width);
  view.panY += clientY - (after.top + fy * after.height);
  writeViewTransform();
  cullBackgroundTiles(); // re-cull the Tile layer to the new zoom/pan (rAF-throttled path)
  clampCamLabel(); // one label reflow for the whole zoom step, not one per write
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
// plain left-drag on empty map pans when the Config tool is active (it has no map
// gesture of its own) and the press didn't land on the Camera frame or a control.
// Under Select, a plain empty-canvas drag is the marquee now (ticket 03) — pan
// stays on Space/middle-drag there.
function wantsPan(e) {
  if (isPanGesture(e)) return true;
  return (
    e.button === 0 &&
    activeTool === 'config' &&
    !e.target.closest('.camera, .overlay-frame, .measure-handles, [data-measure-id], .tool-bar, .stage-badge, [data-action], button, input, a, label')
  );
}

// Wheel over the map zooms toward the cursor.
stageEl.addEventListener(
  'wheel',
  (e) => {
    if (!stageEl.querySelector('[data-canvas]')) return;
    e.preventDefault();
    // Accumulate the notch onto any zoom already pending this frame, pinning the
    // latest cursor point; the frame flush solves it once (see scheduleView).
    const base = pendingZoom ? pendingZoom.zoom : view.zoom;
    pendingZoom = { x: e.clientX, y: e.clientY, zoom: base * Math.exp(-e.deltaY * 0.0015) };
    scheduleView();
    scheduleSaveViewState(); // coalesce a wheel burst into one write (ticket 08)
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
  scheduleView(); // coalesce high-Hz pointermove into one transform write per frame
}
function onPanUp() {
  window.removeEventListener('pointermove', onPanMove);
  panDrag = null;
  stageEl.classList.remove('is-panning');
  saveViewState(); // remember the pan per scene (ticket 08)
}

// The status bar is static shell markup — no re-render ever rebuilds it, so a
// pointer click parks focus on the pressed button for good, where it swallows
// the Space pan modifier (Space clicks a focused button instead of arming the
// pan) and Space even re-fires the zoom. Drop pointer focus after any
// status-bar press; keyboard activation (detail 0) keeps focus where it is.
statusbarEl?.addEventListener('click', (e) => {
  if (e.detail) e.target.closest('button')?.blur();
});

// The zoom controls persist the resulting pan/zoom per scene (ticket 08). Fit
// resets to a fresh view and remembers that too, so a Scene the DM deliberately
// re-fitted reopens fitted, not at its last stray pan.
document.getElementById('zoom-in')?.addEventListener('click', () => {
  zoomBy(1.25);
  saveViewState();
});
document.getElementById('zoom-out')?.addEventListener('click', () => {
  zoomBy(1 / 1.25);
  saveViewState();
});
function fitAndRemember() {
  resetView();
  saveViewState();
}
document.getElementById('zoom-fit')?.addEventListener('click', fitAndRemember);
sbZoomEl?.addEventListener('click', fitAndRemember);

// --- status bar & fog cursor ------------------------------------------------

// The stage's bottom strip shows the cursor's Scene-Space pixel position and the
// zoom controls; it's only relevant once a Scene with a background is on the stage.
function renderStatusbar() {
  if (statusbarEl) statusbarEl.hidden = !editingScene()?.scene.background;
  if (sbZoomEl) sbZoomEl.textContent = `${Math.round(view.zoom * 100)}%`;
  // The Grid visibility toggle lives here now (display controls belong in the
  // status bar); reflect the edited Scene's grid.showOnViewer on it. Off means
  // off everywhere — both screens — since the 2026-07-21 user ruling.
  if (gridToggleEl) {
    const on = normalizeGrid(editingScene()?.scene.grid).showOnViewer;
    gridToggleEl.setAttribute('aria-pressed', String(on));
    gridToggleEl.classList.toggle('is-on', on);
  }
  // The Apply Lighting toggle is a view mode, so it lives here with the other
  // display controls. Only meaningful when the Scene has lighting to render — it
  // hides on a fully-lit (idle) Scene rather than sitting inert. The button
  // reflects the persisted toggle (`lightPreview`), not the effective state: a
  // selected Light applies lighting transiently without pressing the button, and
  // deselecting must return the DM to the toggle's own state.
  if (lightPreviewEl) {
    lightPreviewEl.hidden = lightingIdle(editingScene()?.scene.lighting);
    lightPreviewEl.setAttribute('aria-pressed', String(lightPreview));
    lightPreviewEl.classList.toggle('is-on', lightPreview);
  }
  // The Fog display toggle (fix 06): view-local, persisted per scene, always
  // available. On by default — the DM usually wants to see where fog lies.
  if (fogDisplayEl) {
    fogDisplayEl.setAttribute('aria-pressed', String(fogDisplay));
    fogDisplayEl.classList.toggle('is-on', fogDisplay);
  }
  // The wall-lines toggle (ticket 07): only meaningful when the Scene has
  // Wall or Door chrome to hide (the darkness-preview rule). While the Wall
  // or Door tool forces lines on, the button rests — pressing it would
  // appear to do nothing; the stored choice waits for the tool to close.
  if (wallLinesEl) {
    const scene = editingScene()?.scene;
    wallLinesEl.hidden = !renderObjects(scene).some((o) => o.type === 'wall' || o.type === 'door');
    wallLinesEl.setAttribute('aria-pressed', String(wallLines));
    wallLinesEl.classList.toggle('is-on', wallLines);
    wallLinesEl.disabled = isWallTool() || isDoorTool();
  }
  // The Snap-to-Grid mode toggle (ticket 01): view-local like the other
  // display controls, always available whenever the status bar shows.
  if (snapModeEl) {
    snapModeEl.setAttribute('aria-pressed', String(snapMode));
    snapModeEl.classList.toggle('is-on', snapMode);
  }
  for (const b of snapSizeEl?.querySelectorAll('.sb-snap-opt') ?? []) {
    const on = Number(b.dataset.snap) === snapFraction;
    b.setAttribute('aria-pressed', String(on));
    b.classList.toggle('is-on', on);
  }
  if (!isFogTool() && fogCursorEl) fogCursorEl.hidden = true;
}

// Toggle the Grid's visibility from the status bar — both screens; the field
// keeps its historic showOnViewer name in the stored schema. The server echo
// repaints the grid layer like every other Grid edit.
gridToggleEl?.addEventListener('click', () => {
  if (!editingSceneId) return;
  const on = normalizeGrid(editingScene()?.scene.grid).showOnViewer;
  sendGrid({ showOnViewer: !on });
});

// The Apply Lighting toggle: view-local, persisted per scene (ADR-0012, the
// `lightPreview` field). Off is the DM View's default — uniform white light, fog
// still shown; on renders the Scene's real lighting at full strength. Flipping
// it changes the scene-canvas class (is-lighting-off) as well as the buffer
// strength, so renderStage rebuilds rather than just repainting the buffer.
lightPreviewEl?.addEventListener('click', () => {
  const scene = editingScene()?.scene;
  if (!scene?.background) return;
  lightPreview = !lightPreview;
  renderStage();
  renderStatusbar();
  saveViewState();
});

// The wall-lines toggle: view-local, never persisted or synced (the darkness-
// preview rule) — the stage class flips and the chrome hides or returns.
// Occlusion never repaints here: hiding lines changes nothing about light.
wallLinesEl?.addEventListener('click', () => {
  wallLines = !wallLines;
  renderStage();
  renderStatusbar();
  saveViewState();
});

// The Snap-to-Grid mode toggle: view-local (persisted per scene comes with
// ticket 08), read live by shouldSnap on every snappable gesture. Flipping it
// re-renders the inspector so the Wall/Door tool hints, which name what Shift
// now does, stay honest.
snapModeEl?.addEventListener('click', () => {
  snapMode = !snapMode;
  renderStatusbar();
  renderStage(); // the rotate grip's tooltip names what Shift now does
  renderInspector();
  saveViewState();
});

// The snap-size choice: view-local, read live by every snapped gesture (even
// mid-drag — switching sizes during a gesture takes effect on the next move).
snapSizeEl?.addEventListener('click', (e) => {
  const b = e.target.closest('.sb-snap-opt');
  if (!b) return;
  snapFraction = Number(b.dataset.snap);
  renderStatusbar();
  saveViewState();
});

// The Fog display toggle (fix 06): view-local, persisted per scene (ADR-0012).
// Flip the class in place — showing or hiding the Fog layer is pure CSS and
// touches nothing about lighting, so no buffer repaint. The Viewer is never
// governed by this; it always renders fog solid black.
fogDisplayEl?.addEventListener('click', () => {
  const scene = editingScene()?.scene;
  if (!scene?.background) return;
  fogDisplay = !fogDisplay;
  stageEl.querySelector('.scene-canvas')?.classList.toggle('is-fog-off', !fogDisplay);
  renderStatusbar();
  saveViewState();
});

// Track the cursor over the map: read out its Scene-Space position (criterion 3)
// and drive the Fog brush ring (criterion 7).
stageEl.addEventListener('pointermove', (e) => {
  const scene = editingScene()?.scene.background;
  const rect = canvasRect();
  if (!scene || !rect) {
    if (sbPosEl) sbPosEl.textContent = '—';
    updateFogCursor(null);
    return;
  }
  const inside =
    e.clientX >= rect.left && e.clientX <= rect.right && e.clientY >= rect.top && e.clientY <= rect.bottom;
  if (sbPosEl) {
    const p = inside ? scenePoint(rect, scene, e.clientX, e.clientY) : null;
    sbPosEl.textContent = p ? `${Math.round(p.x)}, ${Math.round(p.y)}` : '—';
  }
  updateFogCursor(inside ? { rect, x: e.clientX, y: e.clientY, scene } : null);
});
// Track the cursor's screen point so a paste can drop the payload under it (the
// paste anchor). A window-level listener so the last point is known wherever the
// pointer rests — over the canvas, the inspector, anywhere.
window.addEventListener('pointermove', (e) => {
  lastPointer = { clientX: e.clientX, clientY: e.clientY };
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

// --- the Select tool: pick, group move, scale, marquee, rotate ---------------

// One pointerdown routes every Select-tool press that isn't the Camera or a
// dedicated grip (ticket 03). A press on an Object picks it (shift-click toggles
// it in a multi-selection) and drags the whole selection together; a resize
// handle (single pick only) scales that overlay; a press on empty canvas clears
// the pick and opens the marquee. Locked Objects never get here — a locked
// overlay frame is pointer-inert (CSS) and objectAtPoint skips locked shapes,
// so the press falls through to the topmost unlocked thing beneath — except a
// locked Door or Light, which objectAtPoint still returns so the locked branch
// below can select it and answer the double-press toggle (ticket 10).
// Every gesture streams `object/update` to the server (the source of truth);
// elements move in place during the drag (renderStage bows out while objDrag /
// marquee / rotDrag is set) so the node under the pointer is never rebuilt.

let objSendScheduled = false; // rAF-coalesced send, at most one per frame

stageEl.addEventListener('pointerdown', (e) => {
  if (!isSelectTool() || isPanGesture(e) || e.button !== 0) return;
  if (e.target.closest('.measure-handles, [data-rotate-grip], [data-light-grip], [data-effect-hit], [data-effect-grip], [data-wall-vertex], .token-chip, .tool-bar, .stage-badge, [data-action], button, input, a, label')) {
    return; // those surfaces run their own gestures
  }
  // A Token chip is SVG, not a <button> like a Light marker, so it isn't caught
  // by the guard above on its markup alone — `.token-chip` is listed there so a
  // press on a chip yields to the dedicated Token handler (pick/drag, or reach
  // On/Off when locked) and never arms the marquee (the Light-marker idiom).
  // A press on the Camera frame belongs to its own handler — except on its body
  // over a Measurement, which the Camera yields to (it paints over the shape).
  if (e.target.closest('.camera') && (e.target.closest('.handle') || !objectAtPoint(e.clientX, e.clientY))) {
    return;
  }
  const canvas = stageEl.querySelector('.scene-canvas');
  if (!canvas || !stageEl.contains(canvas)) return;
  const editing = editingScene();
  const scene = editing?.scene;
  if (!scene?.background) return;
  const rect = canvas.getBoundingClientRect();
  if (e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom) {
    return; // only the map surface picks
  }

  // What did the press land on? An overlay's or Text's edit frame wins (it's the
  // topmost chrome); otherwise the topmost unlocked Measurement or Text under
  // the point.
  const frameEl = e.target.closest('.overlay-frame');
  const handle = e.target.closest('.handle')?.dataset.handle ?? null;
  const hit = frameEl
    ? resolvedObject(frameEl.dataset.overlay ?? frameEl.dataset.textFrame ?? frameEl.dataset.drawingFrame)
    : objectAtPoint(e.clientX, e.clientY);

  if (!hit) {
    beginMarquee(e, scene);
    return;
  }
  // Locked Lights and Doors are canvas-selectable so the DM can reach On/Off
  // or Open/Closed in the inspector without hunting the list row — drag/resize
  // stays refused. Double-press on a locked Door still toggles it (locking pins
  // geometry, not the hinge). Every other locked type stays click-transparent.
  if (hit.locked && (hit.type === 'door' || hit.type === 'light')) {
    e.preventDefault();
    if (hit.type === 'door' && isDoorDoublePress(e, hit)) {
      sendObject({ type: 'object/update', objectId: hit.id, patch: { open: !hit.open } });
      return;
    }
    if (!selection.has(hit.id) || cameraSelected) {
      selectOnly(hit.id);
      renderStage();
      renderInspector();
    }
    return;
  }
  if (hit.locked) return; // belt-and-braces: locked never picks, never marquees
  e.preventDefault();
  if (e.shiftKey) {
    // Shift-click adds/removes from the group; no drag starts, so a slip of the
    // hand can't scatter the pick. A Group picked by its row steps aside — a
    // shift-press starts a fresh member selection (the OBS model).
    if (selectedGroupId) selectOnly(hit.id);
    else toggleSelected(hit.id);
    render();
    return;
  }
  // A Group is picked by its row and the press landed on one of its members
  // (ticket 06): the Group moves as one unit — drag any member and the whole
  // Group slides (Walls and Doors sit out of the translation per the standing
  // ruling, handled inside beginGroupMove). A press on anything outside the
  // Group falls through to a plain member pick, dropping the Group.
  if (selectedGroupId && groupMemberIds(selectedGroupId).includes(hit.id)) {
    beginGroupMove(e, scene);
    return;
  }
  if (handle && hit.type === 'overlay' && singleSelected()?.id === hit.id) {
    beginOverlayScale(e, rect, scene, hit, handle);
    return;
  }
  if (handle && hit.type === 'text' && singleSelected()?.id === hit.id) {
    beginTextScale(e, rect, scene, hit, handle);
    return;
  }
  if (handle && hit.type === 'drawing' && singleSelected()?.id === hit.id) {
    beginDrawingScale(e, rect, scene, hit, handle);
    return;
  }
  if (hit.type === 'text' && isTextDoublePress(e, hit)) {
    // The second quick press on a Text opens its words for editing.
    selectOnly(hit.id);
    render();
    openTextEditor({ id: hit.id, t: { ...hit } });
    return;
  }
  // A Wall alone edits like a Google Maps polygon (tickets 04+08): the press
  // picks it, and a tap on the line of an already-picked wall grows a vertex
  // there (Alt-tap deletes the segment instead). A wall never moves as a unit
  // — dragging its body does nothing, and it sits out the group move below.
  if (hit.type === 'wall' && (!selection.has(hit.id) || selection.size === 1)) {
    const wasPicked = !cameraSelected && singleSelected()?.id === hit.id;
    if (!wasPicked) {
      selectOnly(hit.id);
      renderStage();
      renderInspector();
    }
    beginWallLinePress(e, hit, { canEdit: wasPicked });
    return;
  }
  // A quick second press on a Door flips it Open/Closed — whatever the
  // selection looks like (the spec's double-click carries no single-pick
  // qualifier), so it's checked before the routing below: a Door riding a
  // multi-pick toggles instead of silently arming a group move.
  if (hit.type === 'door' && isDoorDoublePress(e, hit)) {
    sendObject({ type: 'object/update', objectId: hit.id, patch: { open: !hit.open } });
    return;
  }
  // A Door alone: the press picks it and, unlike a Wall, dragging its line
  // moves the whole Door (both points together, ticket 05). A still release
  // is just the pick — toggling takes the second press of a quick double, so
  // a single click can never swing it.
  if (hit.type === 'door' && (!selection.has(hit.id) || selection.size === 1)) {
    if (!(!cameraSelected && singleSelected()?.id === hit.id)) {
      selectOnly(hit.id);
      renderStage();
      renderInspector();
    }
    beginDoorLinePress(e, hit);
    return;
  }
  if (!selection.has(hit.id) || cameraSelected) {
    selectOnly(hit.id);
    renderStage();
    renderInspector(); // reflect the new pick in the panel and list
  }
  beginGroupMove(e, scene);
});

// Scale the single selected overlay from a handle, through the shared overlays
// core so images keep their aspect. A rotated overlay measures the drag in its
// own (unrotated) frame, so the handles pull the way they point on screen.
function beginOverlayScale(e, rect, scene, ov, handle) {
  const sel = (cls) => stageEl.querySelector(`${cls}[data-overlay="${cssId(ov.id)}"]`);
  objDrag = {
    sceneId: scene.id,
    scene: scene.background,
    grid: normalizeGrid(scene.grid), // for the Shift snap-to-grid
    canvas: rect,
    handle,
    rotation: ov.rotation ?? 0,
    startX: e.clientX,
    startY: e.clientY,
    items: [
      {
        id: ov.id,
        type: 'overlay',
        startRect: { x: ov.x, y: ov.y, w: ov.w, h: ov.h },
        rect: { x: ov.x, y: ov.y, w: ov.w, h: ov.h },
        frame: sel('.overlay-frame'),
        img: sel('.stage-overlay'),
      },
    ],
  };
  objDrag.items[0].frame?.setPointerCapture?.(e.pointerId);
  window.addEventListener('pointermove', onObjMove);
  window.addEventListener('pointerup', onObjUp, { once: true });
}

// Resize the single selected Text from a handle, through the shared text core:
// a corner scales the font with the box (the inspector Size updates live), a
// side handle sets the wrap width; the height auto-fits either way. A rotated
// Text measures the drag in its own (unrotated) frame, like an overlay.
function beginTextScale(e, rect, scene, t, handle) {
  objDrag = {
    sceneId: scene.id,
    scene: scene.background,
    grid: normalizeGrid(scene.grid),
    canvas: rect,
    handle,
    rotation: t.rotation ?? 0,
    startX: e.clientX,
    startY: e.clientY,
    items: [
      {
        id: t.id,
        type: 'text',
        startT: { ...t },
        t: { ...t },
        frame: stageEl.querySelector(`.text-frame[data-text-frame="${cssId(t.id)}"]`),
      },
    ],
  };
  objDrag.items[0].frame?.setPointerCapture?.(e.pointerId);
  window.addEventListener('pointermove', onObjMove);
  window.addEventListener('pointerup', onObjUp, { once: true });
}

// Resize the single selected Drawing from a corner handle, through the shared
// drawing core: one uniform scale for path and thickness alike (the inspector
// Thickness follows live). A rotated Drawing measures the drag in its own
// (unrotated) frame, like an overlay.
function beginDrawingScale(e, rect, scene, dObj, handle) {
  objDrag = {
    sceneId: scene.id,
    scene: scene.background,
    grid: normalizeGrid(scene.grid),
    canvas: rect,
    handle,
    rotation: dObj.rotation ?? 0,
    startX: e.clientX,
    startY: e.clientY,
    items: [
      {
        id: dObj.id,
        type: 'drawing',
        startD: { ...dObj },
        d: { ...dObj },
        frame: stageEl.querySelector(`.drawing-frame[data-drawing-frame="${cssId(dObj.id)}"]`),
      },
    ],
  };
  objDrag.items[0].frame?.setPointerCapture?.(e.pointerId);
  window.addEventListener('pointermove', onObjMove);
  window.addEventListener('pointerup', onObjUp, { once: true });
}

// Drag the whole selection together: every unlocked member translates by the
// same Scene-Space delta (group move — resize stays single-object).
function beginGroupMove(e, scene) {
  // A Wall never moves as a unit (user ruling, ticket 08) — not by body drag,
  // not riding a group. It stays in the selection for bulk delete/hide/lock;
  // a group drag just leaves its points where they stand. A Door sits out the
  // group ride the same way (ticket 05): it moves whole, but only by its own
  // line drag — welded ends must not silently tear off a wall in a bulk move.
  const movable = moveTargets().filter((o) => !o.locked && o.type !== 'wall' && o.type !== 'door');
  if (!movable.length) return;
  const canvas = stageEl.querySelector('.scene-canvas');
  const sel = (cls, id) => stageEl.querySelector(`${cls}[data-overlay="${cssId(id)}"]`);
  objDrag = {
    sceneId: scene.id,
    scene: scene.background,
    grid: normalizeGrid(scene.grid), // for the Shift snap-to-grid
    canvas: canvas.getBoundingClientRect(),
    handle: null,
    startX: e.clientX,
    startY: e.clientY,
    items: movable.map((o) =>
      o.type === 'overlay'
        ? {
            id: o.id,
            type: 'overlay',
            rotation: o.rotation ?? 0,
            startRect: { x: o.x, y: o.y, w: o.w, h: o.h },
            rect: { x: o.x, y: o.y, w: o.w, h: o.h },
            frame: sel('.overlay-frame', o.id),
            img: sel('.stage-overlay', o.id),
          }
        : o.type === 'text'
          ? {
              id: o.id,
              type: 'text',
              startT: { ...o },
              t: { ...o },
              frame: stageEl.querySelector(`.text-frame[data-text-frame="${cssId(o.id)}"]`),
            }
          : o.type === 'drawing'
            ? {
                id: o.id,
                type: 'drawing',
                startD: { ...o },
                d: { ...o },
                frame: stageEl.querySelector(`.drawing-frame[data-drawing-frame="${cssId(o.id)}"]`),
              }
            : o.type === 'light' || o.type === 'token'
              ? {
                  // A Token rides the Light item shape: both are a point at
                  // x/y, so the move loop, snap ref, and patch stay shared.
                  id: o.id,
                  type: o.type,
                  startL: { ...o },
                  l: { ...o },
                }
              : {
                  id: o.id,
                  type: 'measurement',
                  m: { ...o },
                  startOrigin: { ...o.origin },
                  startEnd: { ...o.end },
                },
    ),
  };
  // Coalescing (ADR-0021): the whole drag is ONE Undo entry, so the pre-drag
  // geometry is captured here at pointerdown and the entry is committed at
  // pointerup — not per streamed frame, which would make Cmd-Z nudge the Object
  // back a frame at a time. Only a move drag arms this; a resize or rotate drag
  // builds its objDrag elsewhere and joins the rail in a later slice.
  objDrag.undo = {
    label: moveUndoLabel(movable),
    before: objDrag.items.map((item) => ({ objectId: item.id, patch: dragPatch(item, 'start') })),
  };
  canvas.setPointerCapture?.(e.pointerId);
  window.addEventListener('pointermove', onObjMove);
  window.addEventListener('pointerup', onObjUp, { once: true });
}

function onObjMove(e) {
  const d = objDrag;
  if (!d) return;
  let dx = ((e.clientX - d.startX) / d.canvas.width) * d.scene.w;
  let dy = ((e.clientY - d.startY) / d.canvas.height) * d.scene.h;
  if (d.handle) {
    const item = d.items[0];
    // A rotated shape's handles sit rotated on screen; measuring the drag in
    // its own frame keeps each handle pulling the way it points.
    const local = d.rotation ? rotateAboutDeg({ x: dx, y: dy }, { x: 0, y: 0 }, -d.rotation) : { x: dx, y: dy };
    if (item.type === 'text') {
      // Corner = font scale, side = wrap width (the shared text core owns the
      // math); the inspector's Size readout follows the corner drag live.
      item.t = { ...item.startT, ...resizeText(item.startT, d.handle, local.x, local.y) };
      paintObjItem(item);
      paintObjectChrome(item.t, d.scene);
      paintTextSizeReadout(item.t);
    } else if (item.type === 'drawing') {
      // One uniform scale for the whole path, thickness riding along (the
      // shared drawing core owns the math); the Thickness readout follows live.
      item.d = { ...item.startD, ...resizeDrawing(item.startD, d.handle, local.x, local.y) };
      paintObjItem(item);
      paintObjectChrome(item.d, d.scene);
      paintDrawThicknessReadout(item.d);
    } else {
      item.rect = scaleOverlay(item.startRect, d.handle, local.x, local.y);
      if (shouldSnap(e)) item.rect = snapOverlayScale(d, item); // snap locks the size to the Grid
      paintObjItem(item);
      paintObjectChrome({ type: 'overlay', ...item.rect, rotation: d.rotation }, d.scene);
    }
  } else {
    // A snapped move locks to the Grid: snap the lead item's reference point
    // (an overlay's corner, a measurement's origin) and give every member the
    // same adjusted delta, so the group keeps its internal offsets.
    if (shouldSnap(e)) {
      const ref = d.items[0];
      const base =
        ref.type === 'overlay'
          ? { x: ref.startRect.x, y: ref.startRect.y }
          : ref.type === 'text'
            ? { x: ref.startT.x, y: ref.startT.y }
            : ref.type === 'drawing'
              ? (({ x, y }) => ({ x, y }))(drawingRect(ref.startD))
              : ref.type === 'light' || ref.type === 'token'
                ? { x: ref.startL.x, y: ref.startL.y }
                : ref.startOrigin;
      const snapped = snapPointToGrid(d.grid, { x: base.x + dx, y: base.y + dy }, snapFraction);
      dx = snapped.x - base.x;
      dy = snapped.y - base.y;
    }
    for (const item of d.items) {
      if (item.type === 'overlay') {
        item.rect = moveOverlay(item.startRect, dx, dy);
      } else if (item.type === 'text') {
        item.t = { ...item.startT, x: item.startT.x + dx, y: item.startT.y + dy };
      } else if (item.type === 'drawing') {
        item.d = { ...item.startD, ...translateDrawing(item.startD, dx, dy) };
      } else if (item.type === 'light' || item.type === 'token') {
        item.l = { ...item.startL, x: item.startL.x + dx, y: item.startL.y + dy };
      } else {
        item.m = {
          ...item.m,
          origin: { x: item.startOrigin.x + dx, y: item.startOrigin.y + dy },
          end: { x: item.startEnd.x + dx, y: item.startEnd.y + dy },
        };
      }
      paintObjItem(item);
    }
    // A single pick's grips and rotation arm travel with the shape. (A Light
    // or Token has neither — its marker chrome repaints in paintObjItem.)
    if (d.items.length === 1 && d.items[0].type !== 'light' && d.items[0].type !== 'token') {
      const it = d.items[0];
      paintObjectChrome(
        it.type === 'overlay'
          ? { type: 'overlay', ...it.rect, rotation: it.rotation }
          : it.type === 'text'
            ? it.t
            : it.type === 'drawing'
              ? it.d
              : it.m,
        d.scene,
      );
    }
  }
  scheduleObjSend();
}

// Re-run the scale so the overlay's width lands on a half-cell multiple while
// the handle's anchor stays put — the Shift-resize lock. Width rules and height
// follows, since the aspect lock ties the two axes together.
function snapOverlayScale(d, item) {
  const dW = snapLengthToGrid(d.grid, item.rect.w, snapFraction) - item.startRect.w;
  const h = d.handle;
  const aspect = item.startRect.w / item.startRect.h;
  const horizontal = h.includes('e') || h.includes('w');
  const lx = h.includes('e') ? dW : h.includes('w') ? -dW : 0;
  const ly = horizontal ? 0 : h.includes('s') ? dW / aspect : -dW / aspect;
  return scaleOverlay(item.startRect, h, lx, ly);
}

function onObjUp() {
  window.removeEventListener('pointermove', onObjMove);
  if (objDrag) {
    sendObjDrag(); // flush the final geometry before releasing
    // The whole gesture lands on the stack as one step, against where it ended.
    commitMoveUndo(objDrag, objDrag.items.map((item) => ({ objectId: item.id, patch: dragPatch(item, 'end') })));
  }
  objDrag = null;
  render(); // rebuild from the (soon-to-be-echoed) authoritative state
}

// The action name a move drag shows in the Edit menu ("Undo Move Goblin"). One
// Object reads by its display name — the DM's own label when it has one — so the
// menu names the thing that actually moved.
function moveUndoLabel(movable) {
  if (selectedGroupId) return 'Move Group';
  if (movable.length === 1) return `Move ${objectDisplayName(movable[0])}`;
  return `Move ${movable.length} Objects`;
}

// Commit a finished move gesture to the Undo History as a single entry. `before`
// (snapshotted at pointerdown, on the gesture's own `undo` descriptor) and
// `after` are both lists of { objectId, patch }: both directions replay ordinary
// object/update messages — the same ones the gesture itself streamed — so
// undoing syncs to the Viewer with no new server contract (ADR-0021). A press
// that selected without moving anything records nothing.
function commitMoveUndo(d, after) {
  if (!d?.undo || !after) return; // not a move gesture, or it never moved
  const before = d.undo.before;
  if (JSON.stringify(before) === JSON.stringify(after)) return;
  const sceneId = d.sceneId;
  const send = (patches) => () => {
    for (const p of patches) sync.send({ type: 'object/update', id: sceneId, objectId: p.objectId, patch: p.patch });
  };
  // Dragging a Token, a Light, a Wall vertex or a Door moves what the party can
  // see, and with Player Vision on the drag stamped Explored the whole way. The
  // snapshot it is judged against was taken at the press, before the first frame
  // (issue #107); a Group move counts if any member is one of those.
  const vision =
    stampingExplored(sceneId) && touchesVision(sceneObjects(findScene(sceneId)?.scene), before.map((p) => p.objectId));
  pushUndoEntry(sceneId, { label: d.undo.label, undo: send(before), redo: send(after) }, vision);
}

// Where a single-Object gesture landed, in the same list form. A Token chip, a
// Light marker, an Effect body and a Door line each run their own gesture loop
// (each paints its own chrome in place) and stream one patch, held in `d.patch`
// — the very message the gesture last sent. Null when it never moved.
function pointMoveAfter(d) {
  return d?.patch ? [{ objectId: d.id, patch: d.patch }] : null;
}

// The geometry patch for one dragged item, at the `'start'` snapshot taken at
// pointerdown or where it stands at the `'end'`. One shape for both, so the Undo
// entry replays exactly the message the drag streamed, just pointed the other way.
function dragPatch(item, phase) {
  const start = phase === 'start';
  if (item.type === 'overlay') return { ...(start ? item.startRect : item.rect) };
  if (item.type === 'text') {
    const t = start ? item.startT : item.t;
    return { x: t.x, y: t.y, w: t.w, size: t.size };
  }
  if (item.type === 'drawing') {
    const dr = start ? item.startD : item.d;
    return { strokes: dr.strokes, thickness: dr.thickness };
  }
  if (item.type === 'light' || item.type === 'token') {
    const l = start ? item.startL : item.l;
    return { x: l.x, y: l.y };
  }
  return start
    ? { origin: { ...item.startOrigin }, end: { ...item.startEnd } }
    : { origin: item.m.origin, end: item.m.end };
}

// Move each dragged element in place — no re-render, so the node under the
// pointer stays alive. Assigning left/top/width/height leaves an overlay's
// rotation transform untouched.
function paintObjItem(item) {
  if (item.type === 'overlay') {
    const p = rectPercents(item.rect, objDrag.scene);
    if (item.frame) Object.assign(item.frame.style, p);
    if (item.img) Object.assign(item.img.style, p);
  } else if (item.type === 'text') {
    paintTextObject(item.id, item.t);
    if (item.frame) Object.assign(item.frame.style, rectPercents(textRect(item.t), objDrag.scene));
  } else if (item.type === 'drawing') {
    paintDrawingObject(item.id, item.d);
    if (item.frame) Object.assign(item.frame.style, rectPercents(drawingRect(item.d), objDrag.scene));
  } else if (item.type === 'light') {
    // The marker tracks in place; the glow repaints with the moved light so
    // the pool travels with its torch.
    const marker = stageEl.querySelector(`[data-light-marker="${cssId(item.id)}"]`);
    if (marker) {
      marker.style.left = `${(item.l.x / objDrag.scene.w) * 100}%`;
      marker.style.top = `${(item.l.y / objDrag.scene.h) * 100}%`;
    }
    const scene = editingScene()?.scene;
    const canvas = stageEl.querySelector('[data-light]');
    if (scene && canvas) {
      paintIllumination(
        canvas,
        dmIlluminationArgs(scene, sceneEmitters(scene).map((o) => (o.id === item.id ? { ...o, ...item.l } : o))),
      );
    }
  } else if (item.type === 'token') {
    // The chip, its glow, and (with Player Vision on) the party's sight all
    // travel with the group move — the same paint the dedicated chip drag uses.
    paintTokenChrome({ id: item.id, token: item.l });
  } else {
    paintMeasureObject(item.id, item.m);
  }
}

function scheduleObjSend() {
  if (objSendScheduled) return;
  objSendScheduled = true;
  requestAnimationFrame(() => {
    objSendScheduled = false;
    if (objDrag) sendObjDrag();
  });
}

function sendObjDrag() {
  for (const item of objDrag.items) {
    const patch =
      item.type === 'overlay'
        ? item.rect
        : item.type === 'text'
          ? { x: item.t.x, y: item.t.y, w: item.t.w, size: item.t.size }
          : item.type === 'drawing'
            ? { strokes: item.d.strokes, thickness: item.d.thickness }
            : item.type === 'light' || item.type === 'token'
              ? { x: item.l.x, y: item.l.y }
              : { origin: item.m.origin, end: item.m.end };
    sync.send({ type: 'object/update', id: objDrag.sceneId, objectId: item.id, patch });
  }
}

// --- marquee -----------------------------------------------------------------

// A plain drag on empty canvas rubber-bands a marquee; release selects every
// visible, unlocked Object whose real shape it touches (the selection core runs
// the same geometry the map paints). The press itself clears the current pick,
// so a no-drag click is exactly the old click-to-deselect.
function beginMarquee(e, scene) {
  e.preventDefault();
  if (selection.size || cameraSelected) {
    clearSelection();
    renderStage();
    renderInspector();
  }
  const canvas = stageEl.querySelector('.scene-canvas'); // re-find after the rebuild
  if (!canvas) return;
  marquee = {
    canvas,
    rect: canvas.getBoundingClientRect(),
    scene: scene.background,
    startX: e.clientX,
    startY: e.clientY,
    box: null,
    el: null,
  };
  canvas.setPointerCapture?.(e.pointerId);
  window.addEventListener('pointermove', onMarqueeMove);
  window.addEventListener('pointerup', onMarqueeUp, { once: true });
}

function onMarqueeMove(e) {
  const d = marquee;
  if (!d) return;
  const a = scenePoint(d.rect, d.scene, d.startX, d.startY);
  const b = scenePoint(d.rect, d.scene, e.clientX, e.clientY);
  d.box = {
    x: Math.min(a.x, b.x),
    y: Math.min(a.y, b.y),
    w: Math.abs(b.x - a.x),
    h: Math.abs(b.y - a.y),
  };
  if (!d.el) {
    d.el = document.createElement('div');
    d.el.className = 'marquee';
    d.canvas.appendChild(d.el);
  }
  Object.assign(d.el.style, rectPercents(d.box, d.scene));
}

function onMarqueeUp(e) {
  window.removeEventListener('pointermove', onMarqueeMove);
  const d = marquee;
  marquee = null;
  if (!d) return;
  d.el?.remove();
  // A real drag (a few screen px) selects; anything less was the deselect click.
  if (d.box && Math.hypot(e.clientX - d.startX, e.clientY - d.startY) > 3) {
    clearSelection();
    for (const id of marqueeHits(renderObjects(editingScene()?.scene), d.box)) selection.add(id);
  }
  render();
}

// --- rotation ----------------------------------------------------------------

// The grabber on a single selection spins the Object about its pivot (every
// type but the Camera — ticket 03). Overlays and squares write their persisted
// `rotation`; the swung shapes (ruler/cone/circle) rotate their origin/end
// points about the pivot instead — a ruler spins about its midpoint, a cone
// about its apex, a circle about its centre. Shift snaps to 45° increments.
let rotSendScheduled = false;

stageEl.addEventListener('pointerdown', (e) => {
  if (!isSelectTool() || isPanGesture(e)) return;
  const grip = e.target.closest('[data-rotate-grip]');
  if (!grip) return;
  const canvas = stageEl.querySelector('.scene-canvas');
  const scene = editingScene()?.scene;
  const o = singleSelected();
  if (!canvas || !scene?.background || !o || o.locked) return;
  const rect = canvas.getBoundingClientRect();
  const pivot = rotationPivot(o);
  const at = scenePoint(rect, scene.background, e.clientX, e.clientY);
  rotDrag = {
    sceneId: scene.id,
    scene: scene.background,
    rect,
    id: o.id,
    type: o.type,
    swing: o.type === 'measurement' && o.shape !== 'square',
    pivot,
    startAngle: (Math.atan2(at.y - pivot.y, at.x - pivot.x) * 180) / Math.PI,
    startRotation: o.rotation ?? 0,
    startOrigin: o.origin ? { ...o.origin } : null,
    startEnd: o.end ? { ...o.end } : null,
    ovRect: o.type === 'overlay' ? { x: o.x, y: o.y, w: o.w, h: o.h } : null,
    m: o.type === 'measurement' ? { ...o } : null,
    t: o.type === 'text' ? { ...o } : null,
    dr: o.type === 'drawing' ? { ...o } : null,
    patch: null,
  };
  e.preventDefault();
  grip.setPointerCapture?.(e.pointerId);
  window.addEventListener('pointermove', onRotMove);
  window.addEventListener('pointerup', onRotUp, { once: true });
});

function onRotMove(e) {
  const d = rotDrag;
  if (!d) return;
  const at = scenePoint(d.rect, d.scene, e.clientX, e.clientY);
  const delta = (Math.atan2(at.y - d.pivot.y, at.x - d.pivot.x) * 180) / Math.PI - d.startAngle;
  let live;
  if (d.swing) {
    // Swing both points about the pivot (a pivot at the origin leaves the
    // origin in place — the cone/circle case; a midpoint pivot swings both —
    // the ruler). A snapped rotate lands the shape's direction on 45° steps.
    const base = (Math.atan2(d.startEnd.y - d.startOrigin.y, d.startEnd.x - d.startOrigin.x) * 180) / Math.PI;
    const target = shouldSnap(e) ? snapAngleDeg(base + delta) : base + delta;
    const spin = target - base;
    const origin = rotateAboutDeg(d.startOrigin, d.pivot, spin);
    const end = rotateAboutDeg(d.startEnd, d.pivot, spin);
    d.m = { ...d.m, origin, end };
    d.patch = { origin, end };
    live = d.m;
    paintMeasureObject(d.id, d.m);
  } else {
    const rotation = shouldSnap(e) ? snapAngleDeg(d.startRotation + delta) : normalizeRotation(d.startRotation + delta);
    d.patch = { rotation };
    if (d.type === 'overlay') {
      const spin = rotation ? `rotate(${rotation}deg)` : '';
      const frame = stageEl.querySelector(`.overlay-frame[data-overlay="${cssId(d.id)}"]`);
      const img = stageEl.querySelector(`.stage-overlay[data-overlay="${cssId(d.id)}"]`);
      if (frame) frame.style.transform = spin;
      if (img) img.style.transform = spin;
      live = { type: 'overlay', ...d.ovRect, rotation };
    } else if (d.type === 'text') {
      d.t = { ...d.t, rotation };
      const frame = stageEl.querySelector(`.text-frame[data-text-frame="${cssId(d.id)}"]`);
      if (frame) frame.style.transform = rotation ? `rotate(${rotation}deg)` : '';
      live = d.t;
      paintTextObject(d.id, d.t);
    } else if (d.type === 'drawing') {
      d.dr = { ...d.dr, rotation };
      const frame = stageEl.querySelector(`.drawing-frame[data-drawing-frame="${cssId(d.id)}"]`);
      if (frame) frame.style.transform = rotation ? `rotate(${rotation}deg)` : '';
      live = d.dr;
      paintDrawingObject(d.id, d.dr);
    } else {
      d.m = { ...d.m, rotation };
      live = d.m;
      paintMeasureObject(d.id, d.m);
    }
  }
  paintObjectChrome(live, d.scene); // grips and arm travel with the shape
  scheduleRotSend();
}

function scheduleRotSend() {
  if (rotSendScheduled) return;
  rotSendScheduled = true;
  requestAnimationFrame(() => {
    rotSendScheduled = false;
    if (rotDrag?.patch) {
      sync.send({ type: 'object/update', id: rotDrag.sceneId, objectId: rotDrag.id, patch: rotDrag.patch });
    }
  });
}

function onRotUp() {
  window.removeEventListener('pointermove', onRotMove);
  if (rotDrag?.patch) {
    sync.send({ type: 'object/update', id: rotDrag.sceneId, objectId: rotDrag.id, patch: rotDrag.patch });
  }
  rotDrag = null;
  render();
}

// Delete/Backspace removes the whole selection (the bulk delete that replaced
// "Clear all measurements"); Escape just drops the pick. Ignored while typing.
window.addEventListener('keydown', (e) => {
  const t = e.target;
  if (t && (t.matches?.('input, textarea, select') || t.isContentEditable)) return;
  if ((e.key === 'Delete' || e.key === 'Backspace') && (isSelectTool() || isLightTool() || isEffectTool() || isWallTool() || isDoorTool() || isTokenTool()) && selection.size) {
    e.preventDefault();
    for (const o of selectedObjects()) {
      selection.delete(o.id);
      sendObject({ type: 'object/remove', objectId: o.id });
    }
  } else if (e.key === 'Escape') {
    // Escape does the nearest thing: drop a live pick first; otherwise put the
    // active tool away, back to the neutral Select pointer (the Figma/Excalidraw
    // idiom). An in-progress gesture, wall/door trace, placement, or open variant
    // dropdown consumes Escape through its own handler, so the tool only clears
    // when the editor is otherwise idle — one press, one effect.
    if (selection.size || cameraSelected) {
      clearSelection();
      render();
    } else if (!isSelectTool() && !pointerGestureInFlight() && !wallDraw && !doorDraw && !effectTrace && !openToolMenu) {
      setActiveTool('select');
    }
  }
});

// Arrow keys nudge the selection (ticket 02). Works only under the Select tool
// when Objects are selected (not a Camera pick — the Camera has its own pan).
// Walls and Doors sit out of translation per the standing ruling; in a mixed
// selection only unlocked non-Wall/Door members move.
// Step: snap on (snapMode XOR shiftKey) → one snap lattice unit (cell ×
// fraction); snap off → 1 Scene-Space pixel. The same Shift-inverts rule as
// dragging, reading `snapMode` and `snapFraction` directly.
window.addEventListener('keydown', (e) => {
  // A Group picked by its row nudges as one unit (ticket 06), so the gate reads
  // the move set, not just the plain selection.
  if (!isSelectTool() || (!selection.size && !selectedGroupId)) return;
  const key = e.key;
  if (key !== 'ArrowUp' && key !== 'ArrowDown' && key !== 'ArrowLeft' && key !== 'ArrowRight') return;
  const t = e.target;
  if (t && (t.matches?.('input, textarea, select') || t.isContentEditable)) return;
  e.preventDefault();

  const scene = editingScene();
  if (!scene?.scene.background) return;
  const grid = normalizeGrid(scene.scene.grid);
  const step = nudgeStep(grid, snapMode, e.shiftKey, snapFraction);
  const dx = key === 'ArrowLeft' ? -step : key === 'ArrowRight' ? step : 0;
  const dy = key === 'ArrowUp'   ? -step : key === 'ArrowDown'  ? step : 0;

  // Same eligibility rule as beginGroupMove: skip locked, Wall, Door members.
  const movable = moveTargets().filter((o) => !o.locked && o.type !== 'wall' && o.type !== 'door');
  if (!movable.length) return;

  for (const o of movable) {
    let patch;
    if (o.type === 'overlay') {
      patch = { x: o.x + dx, y: o.y + dy, w: o.w, h: o.h };
    } else if (o.type === 'text') {
      patch = { x: o.x + dx, y: o.y + dy };
    } else if (o.type === 'drawing') {
      patch = { strokes: translateDrawing(o, dx, dy).strokes, thickness: o.thickness };
    } else if (o.type === 'light' || o.type === 'token') {
      patch = { x: o.x + dx, y: o.y + dy };
    } else if (o.type === 'effect') {
      patch = { shape: { x: o.shape.x + dx, y: o.shape.y + dy } };
    } else {
      // measurement
      patch = {
        origin: { x: o.origin.x + dx, y: o.origin.y + dy },
        end:    { x: o.end.x    + dx, y: o.end.y    + dy },
      };
    }
    sendObject({ type: 'object/update', objectId: o.id, patch });
  }
});

// Where a paste drops the payload's bounding-box centre (ticket 03): the cursor's
// Scene-Space point when it rests over the canvas, else the centre of the DM
// View's visible area. The canvas rect already folds in the pan/zoom transform,
// so mapping a client point through it lands in Scene Space either way. Returns
// null when there's no map to paste onto.
function pasteAnchor() {
  const scene = editingScene()?.scene.background;
  const canvas = stageEl.querySelector('[data-canvas]');
  if (!scene || !canvas) return null;
  const rect = canvas.getBoundingClientRect();
  const p = lastPointer;
  const overCanvas =
    p &&
    p.clientX >= rect.left &&
    p.clientX <= rect.right &&
    p.clientY >= rect.top &&
    p.clientY <= rect.bottom;
  if (overCanvas) return scenePoint(rect, scene, p.clientX, p.clientY);
  // The DM View centre: the stage's visible middle, mapped through the (panned,
  // zoomed) canvas rect — clamps naturally to Scene Space as scenePoint divides
  // by the rect's on-screen size.
  const stage = stageEl.getBoundingClientRect();
  return scenePoint(rect, scene, stage.left + stage.width / 2, stage.top + stage.height / 2);
}

// Ctrl/Cmd-C copies the current selection into the internal clipboard; Ctrl/Cmd-V
// pastes it at the paste anchor (ticket 03). Ignored while typing in a field, so
// the browser's own text copy/paste still works there. The clipboard is a plain
// in-memory snapshot: cross-Scene, lost on reload, no navigator.clipboard. A
// paste mints fresh ids client-side (the store accepts a fresh UUID, like a
// Drawing pass), pre-selects them, and sends one object/paste each — the echo
// renders them on top and the selection already points at them.
window.addEventListener('keydown', (e) => {
  if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey) return;
  const key = e.key.toLowerCase();
  if (key !== 'c' && key !== 'v') return;
  const t = e.target;
  if (t && (t.matches?.('input, textarea, select') || t.isContentEditable)) return;

  if (key === 'c') {
    // A Group picked by its row copies whole (ticket 06): snapshot the raw Group
    // entry — children and all — so the paste re-mints it as one unit. Otherwise
    // copy the plain selection.
    const picked = selectedGroupId ? [findObject(selectedGroupId)].filter(Boolean) : selectedObjects();
    if (!picked.length) return;
    const payload = copyPayload(picked);
    if (payload) {
      clipboard = payload;
      e.preventDefault();
    }
    return;
  }

  // Paste.
  if (!clipboard) return;
  const anchor = pasteAnchor();
  if (!anchor) return;
  e.preventDefault();
  const pasted = pastePayload(clipboard, anchor, () => crypto.randomUUID());
  if (!pasted.length) return;
  // The paste becomes the new selection: drop what was picked, then add each
  // fresh id. No optimistic render — render() prunes selection ids absent from
  // state, and the pasted objects only exist once their object/paste echoes
  // back. The Set holds the ids meanwhile; the echo's render outlines them (the
  // ids are in state by then) and repaints both windows.
  clearSelection();
  for (const object of pasted) {
    // A pasted Group becomes the Group pick (its row is how a Group is grabbed,
    // ADR-0011); its members get fresh server ids we can't pre-name, so only the
    // Group id is selected. A plain Object pre-selects as a member. The copy path
    // snapshots either one Group or a loose selection, never both, so the two
    // never fight over the exclusive pick.
    if (object.type === 'group') selectedGroupId = object.id;
    else selection.add(object.id);
    sendObject({ type: 'object/paste', object });
  }
});

// Ctrl/Cmd-G gathers the current multi-selection into a Group; Ctrl/Cmd-Shift-G
// ungroups the picked Group (ADR-0011). Ignored while typing so the browser's
// own shortcuts still work in a field. Grouping needs at least two picked
// Objects; the server mints the Group id, so the pick is cleared after (the new
// Group row appears at the pick's slot). Ungroup dissolves the Group in place.
window.addEventListener('keydown', (e) => {
  if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
  if (e.key.toLowerCase() !== 'g') return;
  const t = e.target;
  if (t && (t.matches?.('input, textarea, select') || t.isContentEditable)) return;

  if (e.shiftKey) {
    // Ungroup the picked Group.
    if (!selectedGroupId || findObject(selectedGroupId)?.type !== 'group') return;
    e.preventDefault();
    const id = selectedGroupId;
    selectedGroupId = null;
    sendObject({ type: 'object/ungroup', objectId: id });
    return;
  }

  // Group the multi-selection.
  const picked = selectedObjects();
  if (picked.length < 2) return;
  e.preventDefault();
  sendObject({ type: 'object/group', objectIds: picked.map((o) => o.id) });
  clearSelection();
  render();
});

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
// Repaint the stage's lighting canvas from the Scene's Ambient Light and
// placed Lights. Synchronous — the buffer is pure numbers, no files to load —
// so unlike fog there is no ensure/token dance. The canvas only exists when
// lighting is non-idle (objectStackLayers skips it otherwise). `t` is the
// animation clock in seconds; null paints the static frame.
function paintDmLight(scene, t = null) {
  const canvas = stageEl.querySelector('[data-light]');
  if (!canvas) return;
  paintIllumination(canvas, { ...dmIlluminationArgs(scene, sceneEmitters(scene)), t });
}

// The DM View's illumination arguments, shared by the full repaint above and
// the two in-place drag painters (which substitute the dragged light's patched
// geometry) so the style, preview toggle and blocking-Wall set can never
// diverge between them.
function dmIlluminationArgs(scene, lights) {
  return {
    lighting: scene.lighting,
    lights,
    grid: scene.grid,
    background: scene.background,
    style: LIGHT_DM_STYLE,
    // When lighting is applied it renders at full strength (the old darkness
    // preview); when it isn't, the buffer is hidden by CSS (is-lighting-off) and
    // the map reads as uniform white, so this value is moot in that case.
    fullStrength: lightingApplied(),
    blockers: blockingSegments(renderObjects(scene)),
    // Darkvision joins the DM's buffer too (Player Vision on), so the grey
    // sight players get is visible in prep — the desaturation drain stays a
    // Viewer-only perception layer, keeping the DM's map in colour.
    darkvision: dmDarkvisionRegions(scene),
  };
}

// The DM's darkvision discs, memoised on the Scene snapshot's identity: the
// animation clock repaints the buffer every frame and the drag painters
// repaint per pointer move, but the discs only change when a new snapshot
// lands (every store message replaces the scene object), so between snapshots
// this is a pointer compare. A gesture's own echo stream refreshes it at echo
// rate, where the per-token sight solve rides the same `sight:` cache the fog
// repaint warms.
let dmDvCache = { scene: null, regions: [] };
function dmDarkvisionRegions(scene) {
  if (scene.playerVision !== true || !scene.background) return [];
  if (dmDvCache.scene !== scene) {
    dmDvCache = {
      scene,
      regions: darkvisionRegions(renderObjects(scene), scene.lighting, scene.grid, scene.background),
    };
  }
  return dmDvCache.regions;
}

// The DM View's animation clock: one rAF loop, alive only while the edited
// Scene has a lit, visible Light that moves (flicker or an animation) — a
// static scene costs zero per-frame work (ADR-0009). The loop re-checks its
// reasons to exist every frame and simply stops when they're gone;
// renderStage restarts it after every rebuild. Reduced motion never starts
// the clock, so lights hold their base values — the required fallback. It
// also yields during drags: the drag handlers paint the buffer with their
// own patched state, and this loop only knows the store's.
const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)');
let lightClock = null;
function ensureDmLightLoop() {
  if (lightClock == null) lightClock = requestAnimationFrame(dmLightTick);
}
function dmLightTick() {
  lightClock = null;
  const scene = editingScene()?.scene;
  if (!scene?.background || reducedMotion?.matches) return;
  if (lightDrag || objDrag || wallEdit) return;
  // When lighting is off (the default uniform-white view) the buffer is hidden
  // unless the Light tool peeks it through — don't animate into a canvas nobody
  // can see. Turning Apply Lighting on, or selecting a Light, re-renders the
  // stage, which rearms this loop. (Fog display never hides the light buffer.)
  if (!lightingApplied() && !isLightTool()) return;
  if (!stageEl.querySelector('[data-light]')) return;
  if (!sceneEmitters(scene).some((o) => lightEmits(o) && lightAnimates(o))) return;
  paintDmLight(scene, performance.now() / 1000);
  lightClock = requestAnimationFrame(dmLightTick);
}

// The Effect shimmer's own clock: a second self-terminating rAF loop, alive only
// while the edited Scene has a shown, animated Effect Region — a Scene without
// one costs zero per-frame work (ADR-0019). Independent of the light loop
// because an Effect paints its own canvas at its z-slot, not the illumination
// buffer, and shows regardless of whether lighting is applied. Reduced motion
// never starts it, so a region holds its still field — the required fallback;
// and it yields during any drag (the light-loop rule), where the drag painter
// repaints the region from its own patched state.
let effectClock = null;
function ensureDmEffectLoop() {
  if (effectClock == null) effectClock = requestAnimationFrame(dmEffectTick);
}
function dmEffectTick() {
  effectClock = null;
  const scene = editingScene()?.scene;
  if (!scene?.background || reducedMotion?.matches) return;
  if (pointerGestureInFlight()) return;
  // No canvas in the DOM means no shown region to animate (the layer() guard
  // already dropped Hidden regions that aren't being placed).
  if (!stageEl.querySelector('[data-effect]')) return;
  if (!sceneEffects(scene).some((o) => effectShows(o) && effectAnimates(o))) return;
  paintDmEffects(scene, performance.now() / 1000);
  effectClock = requestAnimationFrame(dmEffectTick);
}

function ensureDmFog(scene, campaign) {
  // A Scene change clears nothing any more: a stroke's undo step lives in the
  // shared per-Scene Undo History (issue #106), which deliberately survives
  // switching Scenes and back, and it restores cells by index — so the mask this
  // reloads from the PNG is a perfectly good target for it.
  //
  // A *reshaped* mask is the one exception. The Fog resolution follows the Scene
  // Space, so this Scene's background has been swapped under us — an edit
  // deliberately outside Undo (ADR-0021), and one that voids every Fog step in
  // this Scene's history: they name cells in a mask that no longer exists. Rather
  // than leave the DM pressing Cmd-Z through steps that quietly do nothing, the
  // Scene's history goes, the same as when another window edits it.
  if (dmFog.sceneId === scene.id && dmFog.mask && (dmFog.mask.w !== scene.fog.w || dmFog.mask.h !== scene.fog.h)) {
    dropUndoHistoryForScene(scene.id);
  }
  const fresh =
    dmFog.sceneId !== scene.id ||
    !dmFog.mask ||
    dmFog.mask.w !== scene.fog.w ||
    dmFog.mask.h !== scene.fog.h;
  if (!fresh) {
    paintDmFogCanvas();
    return;
  }
  // A mask is about to be replaced wholesale, so any pending Explored snapshot
  // names cells of a mask that is going (issue #107).
  discardVisionStep();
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
// DM can prep through (spec, story 37). When the Scene's Player Vision is on
// (ADR-0013) the same mask renders three-state: the DM sees the full tint for
// unexplored, a reduced tint for Explored-but-unseen, and clear where the party
// currently sees — and the party's live Vision stamps Explored permanently into
// the mask (this client is the sole author, ADR-0006). Off, it is byte-for-byte
// today's single-tint render with no stamping. `override` lets a token drag pass
// its in-flight object stack (the dragged chip's new position) so the fog tracks
// the drag without waiting for the store echo.
function paintDmFogCanvas(override = null) {
  const canvas = stageEl.querySelector('[data-fog]');
  if (!canvas || !dmFog.mask) return;
  const scene = editingScene()?.scene;
  if (!scene || scene.playerVision !== true) {
    drawFogMask(canvas, dmFog.mask, FOG_DM_STYLE);
    return;
  }
  const objects = override ?? renderObjects(scene);
  const visMask = visibilityBuffer({
    objects,
    lighting: scene.lighting,
    grid: normalizeGrid(scene.grid),
    scene: scene.background,
    mask: dmFog.mask,
  });
  // Stamp the party's current Vision into the live mask as Explored — permanent
  // reveal, streamed and persisted (throttled) so the Viewer's Explored region
  // and a reload both keep it. The hide brush still wins: it runs on the same
  // mask and a later vision pass only re-reveals what is currently visible.
  //
  // Permanent with one exception (issue #107): Undo of the edit that caused a
  // reveal takes it back, and while such a step is settling the stamp is held
  // off — the Scene here is the one the step just reverted *to*, but only once
  // its echo has landed, and until then this pass would put the reveal straight
  // back from the Wall it hasn't yet restored.
  if (!visionStampHeld() && stampVisionReveal(dmFog.mask, visMask)) scheduleVisionPersist();
  drawFogMask(canvas, dmFog.mask, FOG_DM_VISION_STYLE, visMask);
}

// Persisting Explored reveals is throttled: a token wandering a lit room reveals
// new cells every frame, but the authoritative PNG only needs to catch up a few
// times a second (the Viewer computes currently-visible itself, so the party's
// live sight is never waiting on this — only the Explored region is). The PUT
// bumps fog.rev and every client re-fetches, converging the Explored mask.
let visionPersistTimer = null;
function scheduleVisionPersist() {
  if (visionPersistTimer != null) return;
  visionPersistTimer = setTimeout(() => {
    visionPersistTimer = null;
    const editing = editingScene();
    if (editing?.scene?.playerVision === true) persistFog(editing.scene.id, editing.campaign);
  }, 400);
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
  fogDrag = {
    sceneId: scene.id,
    scene: scene.background,
    campaign: presented.campaign,
    rect,
    last: null,
    // The stroke's undo step (issue #106): the mask as it stands before the first
    // stamp, and the brush the Edit menu will name. The entry itself is recorded
    // on release, when the whole stroke is one step's worth of change.
    before: captureFogMask(scene.id),
    mode: fogBrush.mode,
  };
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
    commitFogStroke(drag); // the whole stroke, as one step on the Undo History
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

// --- Fog on the Undo History (issue #106, ADR-0021) --------------------------
// A stroke is the one edit with no message to invert, so its entry is a *snapshot
// command*: the cells the stroke moved, restored on Undo and re-applied on Redo,
// each PUT so the Viewer re-syncs (fog-undo.js explains why the record is the
// changed cells and not two whole masks). The stack stores it exactly as it
// stores a message replay, so a stroke, an Object move and a Grid tweak walk back
// in the order the DM made them — and Fog gains a Redo it never had.

// A copy of the live mask to compare a change against, or null when there is no
// mask for this Scene to snapshot.
function captureFogMask(sceneId) {
  if (!dmFog.mask || dmFog.sceneId !== sceneId) return null;
  return { w: dmFog.mask.w, h: dmFog.mask.h, data: dmFog.mask.data.slice() };
}

// Write one direction of a recorded change back into the live mask, show it, and
// PUT it. The PUT bumps fog.rev and the server broadcasts, so every other window —
// the Viewer above all — re-fetches the restored mask; we keep our own live one.
// Does nothing when there is no mask of that shape to write to: the only way to
// get here is a Cmd-Z landing in the moment between opening a Scene and its mask
// finishing its load, since a reshaped mask takes the whole history with it
// (ensureDmFog).
function restoreFogCells(sceneId, campaign, diff, direction) {
  if (!dmFog.mask || dmFog.sceneId !== sceneId) return;
  if (!applyMaskDiff(dmFog.mask, diff, direction)) return;
  paintDmFogCanvas();
  persistFog(sceneId, campaign);
}

// The pair of commands that undo and redo a change already made to the live mask,
// `before` being the snapshot taken ahead of it — or null when the mask didn't
// actually move, which is a press that painted nothing and deserves no step.
function fogSnapshotCommands(sceneId, campaign, before) {
  if (!before || !dmFog.mask || dmFog.sceneId !== sceneId) return null;
  const diff = maskDiff(before, dmFog.mask);
  if (!diff) return null;
  const restore = (direction) => () => restoreFogCells(sceneId, campaign, diff, direction);
  return { undo: restore('undo'), redo: restore('redo') };
}

// Record a finished stroke as one step. Called on pointerup, not per frame: the
// whole stroke is one gesture and one Cmd-Z, the same bargain a drag makes.
//
// The step covers whatever moved in the mask while the brush was down, which with
// Player Vision on can include Explored a Token's Vision stamped mid-stroke
// (paintDmFogCanvas stamps as it repaints). Undoing the stroke retracts that
// sliver too — the direction ADR-0021 already takes for a vision-affecting edit,
// and what issue #107 makes uniform; the repaint on the way back re-stamps
// anything the party can still see.
function commitFogStroke(drag) {
  const commands = fogSnapshotCommands(drag.sceneId, drag.campaign, drag.before);
  if (!commands) return;
  pushUndoEntry(drag.sceneId, { label: fogStrokeLabel(drag.mode), ...commands });
}

// A Fog stroke relayed from another DM window (the server never echoes our own):
// replay it into our live mask so both windows stay in step.
function onRelayedFogStroke(msg) {
  const presented = editingScene();
  if (!presented?.scene.background || msg.id !== presented.scene.id) return;
  if (!dmFog.mask || dmFog.sceneId !== presented.scene.id) return;
  // Somebody else is about to write this mask: close our open Explored step
  // first, so their stroke can't be folded into our step (issue #107).
  sealVisionStep();
  for (const stamp of msg.stamps ?? []) {
    stampFog(dmFog.mask, sceneStampToMask(stamp, presented.scene.background, dmFog.mask));
  }
  if (!fogDrag) paintDmFogCanvas();
}

// --- measurements -----------------------------------------------------------

// (The Measure tool has no panel settings any more: a new Measurement is born
// DM-only — `measureTool.shared` stays false — and is shared afterwards from
// its row or its selection panel's header chip.)

// The selection panels' edits (all change events): a Measurement's size and its
// grid effect (highlight) — show/hide and sharing moved to the list rows. Each is
// one object/* message; resizing keeps the shape's origin/direction. The server
// echo re-renders every window, so the Viewer stays in step for shared ones.
inspectorEl.addEventListener('change', (e) => {
  const el = e.target.closest('[data-measure-size], [data-object-highlight]');
  if (!el) return;
  const id = el.dataset.measureSize || el.dataset.objectHighlight;
  const o = findObject(id);
  if (!o) return;
  if (el.hasAttribute('data-measure-size')) {
    const value = Number(el.value);
    if (Number.isFinite(value)) {
      const end = measurementEndForSize(o, value, normalizeGrid(editingScene()?.scene.grid));
      sendObject({ type: 'object/update', objectId: id, patch: { end } });
    }
  } else if (el.hasAttribute('data-object-highlight')) {
    sendObject({ type: 'object/update', objectId: id, patch: { highlight: el.checked } });
  }
});

// Repaint one Measurement's own stack layer in place during a move drag —
// renderStage bows out while measureMove is set, like the other live gestures.
function paintMeasureObject(id, m) {
  const layer = stageEl.querySelector(`[data-object-svg="${cssId(id)}"]`);
  const editing = editingScene();
  if (!layer || !editing?.scene.background) return;
  layer.innerHTML = measurementLayerContent(
    normalizeGrid(editing.scene.grid),
    editing.scene.background,
    m,
  );
}

// The topmost unlocked Measurement, Text, Drawing or Wall directly under the
// pointer. Uses elementsFromPoint so a shape beneath the Camera frame is still
// found (the frame paints over it); locked ones pass the click through to the
// next shape beneath — they're pickable only via their list row (ticket 03) —
// except a locked Door or Light, which stays a hit so the Select handler can
// reach select-only + the double-press toggle (locking pins geometry, not the
// hinge; ticket 10).
// A Wall is its fat invisible hit stroke (ticket 04), armed by CSS only under
// the tools that pick walls, so everywhere else the line stays inert chrome.
function objectAtPoint(clientX, clientY) {
  const scene = editingScene()?.scene;
  for (const el of document.elementsFromPoint(clientX, clientY)) {
    const tagged = el.closest?.('[data-measure-id], [data-text-id], [data-drawing-id], [data-wall-id], [data-door-id], [data-token-id]');
    const id =
      tagged?.dataset.measureId ||
      tagged?.dataset.textId ||
      tagged?.dataset.drawingId ||
      tagged?.dataset.wallId ||
      tagged?.dataset.doorId ||
      tagged?.dataset.tokenId;
    if (!id) continue;
    const o = renderObjects(scene).find((x) => !isFogLayer(x) && x.id === id);
    if (!o) continue;
    // A locked Door (or Light) is still a hit: locking pins geometry, not the
    // hinge, and the Select handler routes it to select-only + the double-press
    // toggle (ticket 10). Every other locked type stays click-transparent —
    // the press passes through to the next shape beneath.
    if (!o.locked || o.type === 'door' || o.type === 'light') return o;
  }
  return null;
}

let measureSendScheduled = false; // rAF-coalesced send, at most one per frame

// Drag a Measurement's endpoint grip (only present on a single unlocked pick):
// the dragged point follows the pointer absolutely (the other stays anchored),
// streaming object/update through the same rAF-coalesced channel as a move.
stageEl.addEventListener('pointerdown', (e) => {
  if (!isSelectTool() || isPanGesture(e)) return;
  const grip = e.target.closest('[data-measure-handle]');
  if (!grip) return;
  const canvas = stageEl.querySelector('.scene-canvas');
  const scene = editingScene()?.scene;
  if (!canvas || !scene?.background) return;
  const m = singleSelected();
  if (m?.type !== 'measurement' || m.locked) return;
  // A rotated square paints its grips spun about its centre; unrotating the
  // pointer by the same spin keeps the dragged corner under the cursor. The
  // centre is the midpoint of the two (diagonal) anchors.
  const anchors = measurementAnchors(m);
  measureMove = {
    id: m.id,
    sceneId: scene.id,
    m: { ...m },
    scene: scene.background,
    grid: normalizeGrid(scene.grid), // for the Shift snap-to-grid
    rect: canvas.getBoundingClientRect(),
    origin: { ...m.origin },
    end: { ...m.end },
    point: grip.dataset.measureHandle, // 'origin' | 'end'
    centre: { x: (anchors.origin.x + anchors.end.x) / 2, y: (anchors.origin.y + anchors.end.y) / 2 },
  };
  e.preventDefault();
  canvas.setPointerCapture?.(e.pointerId);
  window.addEventListener('pointermove', onMeasureMoveDrag);
  window.addEventListener('pointerup', onMeasureMoveUp, { once: true });
});

function onMeasureMoveDrag(e) {
  const d = measureMove;
  if (!d) return;
  // An endpoint grip: that point tracks the pointer, the other stays put.
  // A snapped drag locks the dragged point to the Grid.
  let p = scenePoint(d.rect, d.scene, e.clientX, e.clientY);
  if (shouldSnap(e)) p = snapPointToGrid(d.grid, p, snapFraction);
  if (d.m.shape === 'square' && d.m.rotation) {
    p = rotateAboutDeg(p, d.centre, -d.m.rotation);
  }
  d.m = { ...d.m, [d.point]: p };
  paintMeasureObject(d.id, d.m);
  paintObjectChrome(d.m, d.scene); // both grips and the arm follow the shape
  scheduleMeasureSend();
}

function scheduleMeasureSend() {
  if (measureSendScheduled) return;
  measureSendScheduled = true;
  requestAnimationFrame(() => {
    measureSendScheduled = false;
    if (measureMove) sendMeasurePoints(measureMove);
  });
}

function sendMeasurePoints(d) {
  sync.send({
    type: 'object/update',
    id: d.sceneId,
    objectId: d.id,
    patch: { origin: d.m.origin, end: d.m.end },
  });
}

function onMeasureMoveUp() {
  window.removeEventListener('pointermove', onMeasureMoveDrag);
  if (measureMove) sendMeasurePoints(measureMove); // flush the final position
  measureMove = null;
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
  const layer = stageEl.querySelector('[data-measure-preview]');
  if (layer) {
    layer.innerHTML = measurementSvg(normalizeGrid(editingScene()?.scene.grid), measureDrag.preview);
  }
}

function onMeasureUp() {
  window.removeEventListener('pointermove', onMeasureMove);
  const drag = measureDrag;
  measureDrag = null;
  if (drag?.preview && measurementPixels(drag.preview) > 0) {
    // Commit the draw as a persisted Object — the server mints the id and the
    // echo renders it into the stack on every window (ADR-0007).
    sendObject({
      type: 'object/add',
      object: {
        type: 'measurement',
        shape: drag.preview.shape,
        origin: drag.preview.origin,
        end: drag.preview.end,
        shared: measureTool.shared,
      },
    });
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

// --- text --------------------------------------------------------------------

// The Text tool (ticket 04): drag a box on the map to place a Text and type
// straight into it; press an existing Text (or double-click it under Select) to
// re-open its words. The inline editor is a positioned <textarea> inside the
// scene canvas — it inherits the stage transform, so it scales and pans with
// the map — styled from the same fields the SVG render reads. Commit is
// click-away or Esc (typing is never lost); an empty commit creates nothing,
// and deleting every word deletes the Text. Idle Text is SVG (textLayerSvg),
// so it scales on the DM View and crops on the Viewer like every layer.

// Repaint one Text's own stack layer in place during a drag — renderStage bows
// out while objDrag/rotDrag is set, like the other live gestures.
function paintTextObject(id, t) {
  const layer = stageEl.querySelector(`[data-object-svg="${cssId(id)}"]`);
  if (layer) layer.innerHTML = textLayerContent(t);
}

// The inspector's Size field follows a corner drag live (ticket 04).
function paintTextSizeReadout(t) {
  const input = inspectorEl.querySelector('[data-text-num="size"]');
  if (input) input.value = String(Math.round(t.size));
}

// Open the inline editor for an existing Text (id set) or a fresh one (id
// null; `t` carries the box and the tool's formatting). One editor at a time.
function openTextEditor({ id, t }) {
  commitTextEdit();
  const editing = editingScene();
  const canvas = stageEl.querySelector('.scene-canvas');
  if (!editing?.scene.background || !canvas) return;
  const el = document.createElement('textarea');
  el.className = 'text-editor';
  el.spellcheck = false;
  el.value = t.text ?? '';
  textEdit = {
    id,
    sceneId: editing.scene.id,
    bg: editing.scene.background,
    t: normalizeText(t),
    el,
    startText: t.text ?? '',
  };
  canvas.appendChild(el);
  styleTextEditor();
  // The idle SVG steps aside while its words are being edited.
  if (id) stageEl.querySelector(`[data-object-svg="${cssId(id)}"] .text-object`)?.classList.add('is-editing');
  el.focus();
  el.setSelectionRange(el.value.length, el.value.length);
  el.addEventListener('input', () => {
    if (!textEdit) return;
    textEdit.t = { ...textEdit.t, text: el.value };
    autoSizeTextEditor();
  });
  // No blur-commit: the commit points are explicit (a press outside the editor
  // and inspector, Esc, tool/scene switches, the window losing focus). A blur
  // fired mid-press on an inspector control — picking a fill colour — and the
  // commit's re-render tore that control down before its click landed, so the
  // pick was silently eaten.
  el.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape') {
      ev.preventDefault();
      commitTextEdit(); // Esc commits too — typing is never lost (ticket 04)
    }
  });
}

// Style the editor from the same fields the SVG render reads — face, size,
// weight, colour and alignment all match the map. (Line *breaks* can shift on
// commit: the textarea wraps by real glyph metrics while the render wraps by
// the core's estimate, the price of a wrap that is identical in every window.)
// Font size converts Scene px → canvas CSS px via the untransformed canvas
// width (offsetWidth) — the stage zoom rides the canvas transform, which the
// editor inherits.
function styleTextEditor() {
  const d = textEdit;
  const canvas = stageEl.querySelector('.scene-canvas');
  if (!d || !canvas) return;
  const t = d.t;
  const p = rectPercents(textRect(t), d.bg);
  const scale = canvas.offsetWidth / d.bg.w;
  Object.assign(d.el.style, {
    left: p.left,
    top: p.top,
    width: p.width,
    fontSize: `${t.size * scale}px`,
    lineHeight: String(TEXT_LINE_HEIGHT),
    fontFamily: textFontFamily(t.font),
    fontWeight: t.bold ? '700' : '400',
    color: t.fill,
    textAlign: t.align,
    transform: t.rotation ? `rotate(${t.rotation}deg)` : '',
  });
  autoSizeTextEditor();
}

// The editor grows with its lines (the box height auto-fits, like the render).
function autoSizeTextEditor() {
  const el = textEdit?.el;
  if (!el) return;
  el.style.height = 'auto';
  el.style.height = `${el.scrollHeight}px`;
}

// Close the editor and commit what was typed: a new Text becomes an object/add
// (the server mints the id), an edited one an object/update; an empty commit
// creates nothing, and erasing every word removes the Text (the server refuses
// an empty one). Safe to call when no editor is open.
function commitTextEdit() {
  const d = textEdit;
  if (!d) return;
  textEdit = null;
  const text = d.el.value;
  d.el.remove();
  if (d.id) {
    if (text.trim() === '') {
      selection.delete(d.id);
      sync.send({ type: 'object/remove', id: d.sceneId, objectId: d.id });
    } else if (text !== d.startText) {
      sync.send({ type: 'object/update', id: d.sceneId, objectId: d.id, patch: { text } });
    }
  } else if (text.trim() !== '') {
    const t = d.t;
    sync.send({
      type: 'object/add',
      id: d.sceneId,
      object: {
        type: 'text',
        text,
        x: t.x,
        y: t.y,
        w: t.w,
        size: t.size,
        font: t.font,
        fill: t.fill,
        outlineColor: t.outlineColor,
        outlineWidth: t.outlineWidth,
        align: t.align,
        bold: t.bold,
      },
    });
  }
  render();
}

// The click-away commit. The stage gesture handlers preventDefault their
// pointerdown, which suppresses the focus change — so the editor never blurred
// and stayed open with a stale canvas (renderStage bows out while textEdit is
// set) and focus trapped in the textarea. Capture phase: the commit's render
// rebuilds the stage before the gesture handlers hit-test, so the same press
// then marquees / picks against fresh DOM. Inspector presses are exempt — its
// controls format the very Text being edited (the session survives; picking a
// different Object from the list commits via its own click handler). Under the
// Text tool a stage press is left to that tool's handler, which commits and
// stops (the press must not also start a fresh box).
document.addEventListener(
  'pointerdown',
  (e) => {
    if (!textEdit) return;
    if (e.target.closest('.text-editor')) return;
    if (e.target.closest('#inspector')) return;
    if (isTextTool() && e.target.closest('#stage')) return;
    commitTextEdit();
  },
  true,
);

// Switching away from the app entirely also commits — typing is never lost.
window.addEventListener('blur', () => commitTextEdit());

// The Text tool's map gesture: drag a wrap box and type. A press on an
// existing unlocked Text re-opens its words instead (the single-click sibling
// of Select's double-click); a press anywhere else while the editor is open
// just commits it.
stageEl.addEventListener('pointerdown', (e) => {
  if (!isTextTool() || isPanGesture(e) || e.button !== 0) return;
  if (e.target.closest('.tool-bar')) return;
  if (textEdit) {
    if (!e.target.closest('.text-editor')) commitTextEdit();
    return;
  }
  const canvas = stageEl.querySelector('.scene-canvas');
  if (!canvas || !stageEl.contains(canvas)) return;
  const scene = editingScene()?.scene;
  if (!scene?.background) return;
  const rect = canvas.getBoundingClientRect();
  if (e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom) {
    return; // only the map surface places Text
  }
  const hit = objectAtPoint(e.clientX, e.clientY);
  if (hit?.type === 'text') {
    e.preventDefault();
    openTextEditor({ id: hit.id, t: { ...hit } });
    return;
  }
  e.preventDefault();
  textDrag = {
    scene: scene.background,
    rect,
    canvas,
    startX: e.clientX,
    startY: e.clientY,
    origin: scenePoint(rect, scene.background, e.clientX, e.clientY),
    box: null,
    el: null,
  };
  canvas.setPointerCapture?.(e.pointerId);
  window.addEventListener('pointermove', onTextDragMove);
  window.addEventListener('pointerup', onTextDragUp, { once: true });
});

function onTextDragMove(e) {
  const d = textDrag;
  if (!d) return;
  const a = d.origin;
  const b = scenePoint(d.rect, d.scene, e.clientX, e.clientY);
  d.box = {
    x: Math.min(a.x, b.x),
    y: Math.min(a.y, b.y),
    w: Math.abs(b.x - a.x),
    h: Math.abs(b.y - a.y),
  };
  if (!d.el) {
    d.el = document.createElement('div');
    d.el.className = 'marquee'; // the same rubber-band chrome as the marquee
    d.canvas.appendChild(d.el);
  }
  Object.assign(d.el.style, rectPercents(d.box, d.scene));
}

function onTextDragUp(e) {
  window.removeEventListener('pointermove', onTextDragMove);
  const d = textDrag;
  textDrag = null;
  if (!d) return;
  d.el?.remove();
  // A real drag sets the wrap box, and its height sets the letter size (the
  // box you draw is the size you get); a plain click places the tool's default
  // box at the press point. Formatting comes from the tool's current settings.
  const dragged = d.box && Math.hypot(e.clientX - d.startX, e.clientY - d.startY) > 6;
  let size = textTool.size;
  let box;
  if (dragged) {
    box = { x: d.box.x, y: d.box.y, w: d.box.w };
    if (d.box.h > 12) size = d.box.h / TEXT_LINE_HEIGHT;
  } else {
    box = { x: d.origin.x, y: d.origin.y, w: textTool.w };
  }
  openTextEditor({ id: null, t: normalizeText({ ...textTool, ...box, size, text: '' }) });
}

// Escape cancels an in-progress box drag without opening the editor.
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && textDrag) {
    window.removeEventListener('pointermove', onTextDragMove);
    textDrag.el?.remove();
    textDrag = null;
    render();
  }
});

// Double-click a Text under the Select tool to re-edit its words (ticket 04).
// Detected by hand in the Select pointerdown (isTextDoublePress): the native
// dblclick event never fires here, because the gesture handlers preventDefault
// the pointerdowns and re-render the stage between the two clicks.
let lastTextPress = { id: null, time: 0, x: 0, y: 0 };
function isTextDoublePress(e, hit) {
  const again =
    lastTextPress.id === hit.id &&
    e.timeStamp - lastTextPress.time < 450 &&
    Math.hypot(e.clientX - lastTextPress.x, e.clientY - lastTextPress.y) < 6;
  lastTextPress = again
    ? { id: null, time: 0, x: 0, y: 0 }
    : { id: hit.id, time: e.timeStamp, x: e.clientX, y: e.clientY };
  return again;
}

// --- drawings ----------------------------------------------------------------

// The Drawing tool (ticket 05): press on the map and drag to draw a freehand
// stroke. The raw pointer trail paints live into the preview layer; the
// release simplifies it (RDP, through the shared core) and commits it to the
// pass's Drawing — the first stroke of a pass is an object/add carrying a
// client-minted id, every later stroke an object/update appending to the run.
// The pass ends (the next stroke starts a fresh Drawing) on tool switch,
// colour/thickness change, or Scene change.

// Repaint one Drawing's own stack layer in place during a drag — renderStage
// bows out while objDrag/rotDrag is set, like the other live gestures.
function paintDrawingObject(id, d) {
  const layer = stageEl.querySelector(`[data-object-svg="${cssId(id)}"]`);
  if (layer) layer.innerHTML = drawingLayerContent(d);
}

// The inspector's Thickness readout follows a corner drag live, like the
// Text's Size field.
function paintDrawThicknessReadout(d) {
  const range = inspectorEl.querySelector('[data-draw-range]');
  if (range) range.value = String(Math.round(d.thickness));
  const readout = inspectorEl.querySelector('[data-readout="thickness"]');
  if (readout) readout.textContent = `${Math.round(d.thickness)} px`;
}

stageEl.addEventListener('pointerdown', (e) => {
  if (!isDrawTool() || isPanGesture(e) || e.button !== 0) return;
  if (e.target.closest('.tool-bar')) return; // a click on the floating toolbar isn't a stroke
  const canvas = stageEl.querySelector('.scene-canvas');
  if (!canvas || !stageEl.contains(canvas)) return;
  const scene = editingScene()?.scene;
  if (!scene?.background) return;
  const rect = canvas.getBoundingClientRect();
  if (e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom) {
    return; // only the map surface draws
  }
  e.preventDefault();
  drawDrag = {
    sceneId: scene.id,
    scene: scene.background,
    rect,
    points: [scenePoint(rect, scene.background, e.clientX, e.clientY)],
  };
  canvas.setPointerCapture?.(e.pointerId);
  window.addEventListener('pointermove', onDrawMove);
  window.addEventListener('pointerup', onDrawUp, { once: true });
});

function onDrawMove(e) {
  const d = drawDrag;
  if (!d) return;
  d.points.push(scenePoint(d.rect, d.scene, e.clientX, e.clientY));
  // The raw trail previews live — smoothing and simplify land on commit.
  const layer = stageEl.querySelector('[data-draw-preview]');
  if (layer) {
    layer.innerHTML = drawingSvg({ strokes: [d.points], color: drawTool.color, thickness: drawTool.thickness });
  }
}

function onDrawUp() {
  window.removeEventListener('pointermove', onDrawMove);
  const d = drawDrag;
  drawDrag = null;
  if (!d) return;
  // Simplify before persisting (ticket 05): tolerance rides the thickness, so
  // a fat marker sheds more points than a fine pen. A stroke that never really
  // moved commits nothing, like a zero-size Measurement.
  const stroke = simplifyStroke(d.points, Math.max(0.75, drawTool.thickness / 6));
  if (stroke.length >= 2) commitDrawStroke(d.sceneId, stroke);
  render(); // rebuild the stage cleanly now the stroke is done
}

// Commit one simplified stroke. The pass keeps its own stroke run, so joining
// never depends on the previous stroke's echo having arrived (the messages
// are ordered on the socket — the add always applies before the updates). A
// pass whose Drawing has been seen in state and then vanished was deleted (by
// this window's panel or another DM window), so the next stroke starts fresh.
function commitDrawStroke(sceneId, stroke) {
  if (drawPass) {
    if (findObject(drawPass.id)) drawPass.seen = true;
    else if (drawPass.seen) drawPass = null;
  }
  if (drawPass) {
    drawPass.strokes = [...drawPass.strokes, stroke];
    sync.send({
      type: 'object/update',
      id: sceneId,
      objectId: drawPass.id,
      patch: { strokes: drawPass.strokes },
    });
    return;
  }
  drawPass = { id: crypto.randomUUID(), strokes: [stroke], seen: false };
  sync.send({
    type: 'object/add',
    id: sceneId,
    object: {
      type: 'drawing',
      id: drawPass.id,
      strokes: drawPass.strokes,
      color: drawTool.color,
      thickness: drawTool.thickness,
    },
  });
}

// Escape cancels an in-progress stroke, dropping the preview without committing.
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && drawDrag) {
    window.removeEventListener('pointermove', onDrawMove);
    drawDrag = null;
    render();
  }
});

// --- lights ----------------------------------------------------------------

// Place a Light: a single click on the map with the Light tool, no drag — the
// Ping-drop gesture. The new Light takes the tool panel's emission settings
// and is born Lit, Visible and Shared (the store's birth default, ADR-0009);
// the tool stays active so a rig of torches is click-click-click.
stageEl.addEventListener('pointerdown', (e) => {
  if (!isLightTool() || isPanGesture(e)) return;
  if (e.target.closest('.tool-bar')) return; // a click on the floating toolbar isn't a placement
  // A press on an existing Light's marker or ring grip picks/drags it instead
  // of stacking a new Light on top (ticket 06) — the handler below takes it.
  if (e.target.closest('[data-light-marker], [data-light-grip]')) return;
  const canvas = stageEl.querySelector('.scene-canvas');
  if (!canvas || !stageEl.contains(canvas)) return;
  const scene = editingScene()?.scene;
  if (!scene?.background) return;
  const rect = canvas.getBoundingClientRect();
  if (e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom) {
    return; // only the map surface places a Light
  }
  e.preventDefault();
  if (selection.size) clearSelection(); // placing on empty map drops a stale pick (the echo repaints)
  const at = scenePoint(rect, scene.background, e.clientX, e.clientY);
  const { color, intensity, radius, falloff, flicker, animation, speed } = lightTool;
  sendObject({
    type: 'object/add',
    object: { type: 'light', x: at.x, y: at.y, color, intensity, radius, falloff, flicker, animation, speed },
  });
});

// Grab a Light under Select or the Light tool (ticket 06): its marker moves
// it, the radius grip on its ring resizes it — both live (marker/ring/glow
// repaint in place, rAF-coalesced object/update stream), the measureMove
// idiom. Shift-click toggles the marker in a multi-selection instead of
// dragging. A locked Light's marker is clickable under Select to reach On/Off
// in the inspector (ticket 10) — the handler selects it and returns before drag.
stageEl.addEventListener('pointerdown', (e) => {
  if (!(isSelectTool() || isLightTool()) || isPanGesture(e)) return;
  const grip = e.target.closest('[data-light-grip]');
  const marker = grip ? null : e.target.closest('[data-light-marker]');
  if (!grip && !marker) return;
  const canvas = stageEl.querySelector('.scene-canvas');
  const scene = editingScene()?.scene;
  if (!canvas || !scene?.background) return;
  const id = grip ? grip.dataset.lightGrip : marker.dataset.lightMarker;
  const o = sceneLights(scene).find((l) => l.id === id);
  if (!o) return;
  e.preventDefault();
  if (marker && e.shiftKey) {
    // Shift-click: toggle membership, no drag — the row/canvas idiom.
    cameraSelected = false;
    if (selection.has(id)) selection.delete(id);
    else selection.add(id);
    render();
    return;
  }
  if (marker) {
    cameraSelected = false;
    selection.clear();
    selection.add(id);
    render();
  }
  // A quick second press on a Light’s marker toggles On/Off — the same patch
  // the header chip sends (ticket 11). Checked after pick so the first press
  // always selects the Light; the toggle fires on the second press only.
  if (marker && isLightDoublePress(e, o)) {
    sendObject({ type: 'object/update', objectId: o.id, patch: { lit: o.lit === false } });
    return;
  }
  if (o.locked) return; // selected, but pinned — no drag
  // Re-find the canvas: the select render above rebuilt the stage, and a
  // detached node measures as a zero rect (NaN Scene points) — the
  // beginMarquee re-find rule.
  const live = stageEl.querySelector('.scene-canvas');
  if (!live) return;
  lightDrag = {
    sceneId: scene.id,
    scene: scene.background,
    grid: normalizeGrid(scene.grid),
    rect: live.getBoundingClientRect(),
    id,
    light: { ...o },
    mode: grip ? 'radius' : 'move',
    patch: null,
    // A marker move is the Light gesture on the Undo rail this slice; a radius
    // drag is a resize and joins later.
    undo: grip ? null : { label: `Move ${objectDisplayName(o)}`, before: [{ objectId: id, patch: { x: o.x, y: o.y } }] },
  };
  // No pointer capture: the select render above already rebuilt the canvas
  // node (capturing on the detached one throws), and the window listeners
  // track the drag wherever the pointer goes — the capture added nothing.
  window.addEventListener('pointermove', onLightDrag);
  window.addEventListener('pointerup', onLightUp, { once: true });
});

function onLightDrag(e) {
  const d = lightDrag;
  if (!d) return;
  let p = scenePoint(d.rect, d.scene, e.clientX, e.clientY);
  if (d.mode === 'move') {
    if (shouldSnap(e)) p = snapPointToGrid(d.grid, p, snapFraction);
    d.light = { ...d.light, x: p.x, y: p.y };
    d.patch = { x: p.x, y: p.y };
  } else {
    // The grip tracks the pointer's distance from the centre, read back into
    // feet through the Grid scale — whole feet, the unit the panel speaks.
    const feet = Math.max(1, Math.round(pixelsToFeet(d.grid, Math.hypot(p.x - d.light.x, p.y - d.light.y))));
    if (feet === d.light.radius) return;
    d.light = { ...d.light, radius: feet };
    d.patch = { radius: feet };
  }
  paintLightChrome(d);
  scheduleLightSend();
}

// Reposition the dragged Light's marker, ring and grip in place, and repaint
// the glow with the patched light — no innerHTML rebuild mid-drag (the
// renderStage guard holds; this is the paintMeasureObject idiom for a point).
function paintLightChrome(d) {
  const bg = d.scene;
  const l = d.light;
  const r = lightRadiusPixels(d.grid, l);
  const marker = stageEl.querySelector(`[data-light-marker="${cssId(d.id)}"]`);
  if (marker) {
    marker.style.left = `${(l.x / bg.w) * 100}%`;
    marker.style.top = `${(l.y / bg.h) * 100}%`;
  }
  const ring = stageEl.querySelector('.light-ring');
  if (ring) {
    ring.style.left = `${((l.x - r) / bg.w) * 100}%`;
    ring.style.top = `${((l.y - r) / bg.h) * 100}%`;
    ring.style.width = `${((r * 2) / bg.w) * 100}%`;
    ring.style.height = `${((r * 2) / bg.h) * 100}%`;
  }
  const grip = stageEl.querySelector(`[data-light-grip="${cssId(d.id)}"]`);
  if (grip) {
    grip.style.left = `${((l.x + r) / bg.w) * 100}%`;
    grip.style.top = `${(l.y / bg.h) * 100}%`;
  }
  const scene = editingScene()?.scene;
  if (scene) {
    const canvas = stageEl.querySelector('[data-light]');
    if (canvas) {
      paintIllumination(
        canvas,
        dmIlluminationArgs(scene, sceneEmitters(scene).map((o) => (o.id === d.id ? { ...o, ...d.light } : o))),
      );
    }
  }
}

let lightSendScheduled = false;
function scheduleLightSend() {
  if (lightSendScheduled) return;
  lightSendScheduled = true;
  requestAnimationFrame(() => {
    lightSendScheduled = false;
    if (lightDrag?.patch) {
      sync.send({ type: 'object/update', id: lightDrag.sceneId, objectId: lightDrag.id, patch: lightDrag.patch });
    }
  });
}

function onLightUp() {
  window.removeEventListener('pointermove', onLightDrag);
  if (lightDrag?.patch) {
    sync.send({ type: 'object/update', id: lightDrag.sceneId, objectId: lightDrag.id, patch: lightDrag.patch });
  }
  commitMoveUndo(lightDrag, pointMoveAfter(lightDrag)); // one drag, one step
  lightDrag = null;
  render();
}

// --- effects (ADR-0019) ----------------------------------------------------

// The object/add payload for a new Effect Region: the tool's current look knobs
// (kind, colour, feather, density/speed) around the placed `shape` — a circle
// from the press-drag or a polygon from the trace, the one thing the two
// placement gestures differ on. Born Shared at the server (ADR-0019).
function effectAddObject(shape) {
  return {
    type: 'effect',
    kind: effectTool.kind,
    shape,
    color: effectTool.color,
    feather: effectTool.feather,
    density: effectTool.density,
    speed: effectTool.speed,
  };
}

// Place an Effect Region: press-drag on the map with the Effect tool. The circle
// variant presses the centre and drags out to the radius (the Measurement-circle
// idiom); the rectangle variant drags a bounding box corner to corner, born
// un-rotated (#101). The preview canvas paints the real feathered glow as it
// grows; the release commits it (object/add, born Shared). A press on an existing
// region's body, rim grip or a rect handle picks/drags it instead (the handler
// below takes it).
stageEl.addEventListener('pointerdown', (e) => {
  if (!isEffectTool() || isEffectPolygonTool() || isPanGesture(e)) return; // the polygon variant traces instead
  if (e.target.closest('.tool-bar')) return; // a click on the floating toolbar isn't a placement
  if (e.target.closest('[data-effect-hit], [data-effect-grip], [data-effect-handle], [data-effect-rotate]')) return;
  const canvas = stageEl.querySelector('.scene-canvas');
  if (!canvas || !stageEl.contains(canvas)) return;
  const scene = editingScene()?.scene;
  if (!scene?.background) return;
  const rect = canvas.getBoundingClientRect();
  if (e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom) {
    return; // only the map surface places an Effect
  }
  e.preventDefault();
  if (selection.size) clearSelection(); // placing on the empty map drops a stale pick (the echo repaints)
  const start = scenePoint(rect, scene.background, e.clientX, e.clientY);
  effectPlace = {
    mode: isEffectRectTool() ? 'rect' : 'circle',
    scene: scene.background,
    rect,
    centre: start, // the circle's centre / the rect's first corner
    r: 0,
    shape: null, // the live rect shape (rect mode)
  };
  canvas.setPointerCapture?.(e.pointerId);
  window.addEventListener('pointermove', onEffectPlaceMove);
  window.addEventListener('pointerup', onEffectPlaceUp, { once: true });
});

function onEffectPlaceMove(e) {
  const d = effectPlace;
  if (!d) return;
  const p = scenePoint(d.rect, d.scene, e.clientX, e.clientY);
  let shape;
  if (d.mode === 'rect') {
    // Bounding box from the pressed corner to the cursor, born un-rotated.
    shape = { type: 'rect', x: Math.min(d.centre.x, p.x), y: Math.min(d.centre.y, p.y), w: Math.abs(p.x - d.centre.x), h: Math.abs(p.y - d.centre.y), rotation: 0 };
    d.shape = shape;
  } else {
    d.r = Math.hypot(p.x - d.centre.x, p.y - d.centre.y);
    shape = { type: 'circle', x: d.centre.x, y: d.centre.y, r: d.r };
  }
  const canvas = stageEl.querySelector('[data-effect-preview]');
  if (canvas) {
    paintEffect(canvas, {
      effect: { ...effectTool, shape, visible: true, shared: true },
      background: d.scene,
      onViewer: false,
    });
  }
}

function onEffectPlaceUp() {
  window.removeEventListener('pointermove', onEffectPlaceMove);
  const d = effectPlace;
  effectPlace = null;
  // Commit the region as a persisted Object — the server mints the id and the
  // echo renders it into the stack on every window (ADR-0007). An empty region
  // (a zero radius, or a rect with no extent on either axis) is a stray click,
  // not a placement.
  if (d && d.mode === 'rect' && d.shape && d.shape.w > 0 && d.shape.h > 0) {
    sendObject({ type: 'object/add', object: effectAddObject(d.shape) });
  } else if (d && d.mode !== 'rect' && d.r > 0) {
    sendObject({ type: 'object/add', object: effectAddObject({ type: 'circle', x: d.centre.x, y: d.centre.y, r: d.r }) });
  }
  render(); // rebuild the stage cleanly now the placement is done
}

// Escape cancels an in-progress placement, dropping the preview without committing.
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && effectPlace) {
    window.removeEventListener('pointermove', onEffectPlaceMove);
    effectPlace = null;
    render();
  }
});

// Grab an Effect under Select or the Effect tool: its body moves it; a circle's
// rim grip resizes it; a rect's Overlay handles resize it and its rotate arm
// spins it (#101) — all live (chrome and glow repaint in place, rAF-coalesced
// object/update stream), the light-drag idiom. Shift-click toggles membership in
// a multi-selection instead of dragging; a locked Effect selects but never drags.
stageEl.addEventListener('pointerdown', (e) => {
  if (!(isSelectTool() || isEffectTool()) || isPanGesture(e)) return;
  const handleEl = e.target.closest('[data-effect-handle]'); // a rect resize handle
  const rotateEl = e.target.closest('[data-effect-rotate]'); // a rect rotate grip
  const grip = e.target.closest('[data-effect-grip]'); // a circle rim grip
  const hitEl = e.target.closest('[data-effect-hit]'); // the region body / rect frame
  if (!grip && !hitEl) return;
  const canvas = stageEl.querySelector('.scene-canvas');
  const scene = editingScene()?.scene;
  if (!canvas || !scene?.background) return;
  const id = grip ? grip.dataset.effectGrip : hitEl.dataset.effectHit;
  const o = sceneEffects(scene).find((x) => x.id === id);
  if (!o) return;
  e.preventDefault();
  // A press on a handle/rotate grip is a reshape of the already-selected region,
  // not a pick — leave the selection be. Only a plain body press picks or toggles.
  const bodyPress = hitEl && !handleEl && !rotateEl && !grip;
  if (bodyPress && e.shiftKey) {
    // Shift-click: toggle membership, no drag — the row/canvas idiom.
    cameraSelected = false;
    if (selection.has(id)) selection.delete(id);
    else selection.add(id);
    render();
    return;
  }
  if (bodyPress) {
    cameraSelected = false;
    selection.clear();
    selection.add(id);
    render();
  }
  if (o.locked) return; // selected, but pinned — no drag
  // Re-find the canvas: the select render above rebuilt the stage, and a
  // detached node measures as a zero rect — the light-drag re-find rule.
  const live = stageEl.querySelector('.scene-canvas');
  if (!live) return;
  const rect = live.getBoundingClientRect();
  const start = scenePoint(rect, scene.background, e.clientX, e.clientY);
  const pivot = o.shape.type === 'rect' ? { x: o.shape.x + o.shape.w / 2, y: o.shape.y + o.shape.h / 2 } : null;
  effectDrag = {
    sceneId: scene.id,
    scene: scene.background,
    grid: normalizeGrid(scene.grid),
    rect,
    id,
    effect: { ...o },
    origShape: o.shape, // the pristine geometry a polygon/rect move translates from
    start, // the grab anchor (polygon/rect move, rect resize)
    mode: handleEl ? 'scale' : rotateEl ? 'rotate' : grip ? 'radius' : 'move',
    handle: handleEl?.dataset.effectHandle ?? null, // which rect resize handle
    startRect: pivot ? { ...o.shape } : null, // the pristine rect a resize scales from
    pivot, // the rect's centre, the rotate axis
    startAngle: pivot ? (Math.atan2(start.y - pivot.y, start.x - pivot.x) * 180) / Math.PI : 0,
    startRotation: pivot ? o.shape.rotation : 0,
    patch: null,
  };
  // A body move is the Effect gesture on the Undo rail this slice (a resize,
  // rotate or radius drag joins later): the pre-drag geometry is the pristine
  // shape, in the same partial-`shape` form the move streams.
  if (effectDrag.mode === 'move') {
    effectDrag.undo = {
      label: `Move ${objectDisplayName(o)}`,
      before: [
        {
          objectId: id,
          patch:
            o.shape.type === 'polygon'
              ? { shape: { points: o.shape.points } }
              : { shape: { x: o.shape.x, y: o.shape.y } },
        },
      ],
    };
  }
  window.addEventListener('pointermove', onEffectDrag);
  window.addEventListener('pointerup', onEffectUp, { once: true });
});

function onEffectDrag(e) {
  const d = effectDrag;
  if (!d) return;
  let p = scenePoint(d.rect, d.scene, e.clientX, e.clientY);
  if (d.mode === 'scale') {
    // Resize the rect by its handle: a rotated rect's handles sit rotated on
    // screen, so un-rotate the drag into the rect's own frame first (the onObjMove
    // idiom). A region free-stretches by default (w and h move independently —
    // resizeEffectRect); holding the constrain modifier (Shift, the move/rotate
    // snap key) falls back to the Overlay aspect-locked path verbatim (ADR-0019).
    const dx = p.x - d.start.x;
    const dy = p.y - d.start.y;
    const local = d.startRect.rotation ? rotateAboutDeg({ x: dx, y: dy }, { x: 0, y: 0 }, -d.startRect.rotation) : { x: dx, y: dy };
    const r = shouldSnap(e)
      ? scaleOverlay(d.startRect, d.handle, local.x, local.y)
      : resizeEffectRect(d.startRect, d.handle, local.x, local.y);
    d.effect = { ...d.effect, shape: { ...d.effect.shape, x: r.x, y: r.y, w: r.w, h: r.h } };
    d.patch = { shape: { x: r.x, y: r.y, w: r.w, h: r.h } };
  } else if (d.mode === 'rotate') {
    // Spin the rect about its centre, the Overlay rotate path: the angle the
    // pointer has swept about the pivot since the grab, added to the start spin.
    // Shift snaps to 45° (or free when snapMode is on) — the onRotMove idiom.
    const delta = (Math.atan2(p.y - d.pivot.y, p.x - d.pivot.x) * 180) / Math.PI - d.startAngle;
    const rotation = shouldSnap(e) ? snapAngleDeg(d.startRotation + delta) : normalizeRotation(d.startRotation + delta);
    if (rotation === d.effect.shape.rotation) return;
    d.effect = { ...d.effect, shape: { ...d.effect.shape, rotation } };
    d.patch = { shape: { rotation } };
  } else if (d.mode === 'move' && d.origShape.type !== 'circle') {
    // A polygon or rect moves as a block: translate the whole region by the drag
    // delta. Shift snaps the grab anchor to the Grid, so it steps in grid
    // increments (the circle centre's snap, applied to the moved anchor).
    if (shouldSnap(e)) p = snapPointToGrid(d.grid, p, snapFraction);
    const moved = translateEffectShape(d.origShape, p.x - d.start.x, p.y - d.start.y);
    d.effect = { ...d.effect, shape: moved };
    d.patch = { shape: moved.type === 'polygon' ? { points: moved.points } : { x: moved.x, y: moved.y } };
  } else if (d.mode === 'move') {
    if (shouldSnap(e)) p = snapPointToGrid(d.grid, p, snapFraction);
    d.effect = { ...d.effect, shape: { ...d.effect.shape, x: p.x, y: p.y } };
    d.patch = { shape: { x: p.x, y: p.y } };
  } else {
    // The grip tracks the pointer's distance from the centre, in Scene-Space
    // pixels — the region is drawn on the map, not sized in feet like a Light.
    const r = Math.max(1, Math.round(Math.hypot(p.x - d.effect.shape.x, p.y - d.effect.shape.y)));
    if (r === d.effect.shape.r) return;
    d.effect = { ...d.effect, shape: { ...d.effect.shape, r } };
    d.patch = { shape: { r } };
  }
  paintEffectChrome(d);
  scheduleEffectSend();
}

// Reposition the dragged Effect's hit surface and grips in place, and repaint its
// glow with the patched shape — no innerHTML rebuild mid-drag (the renderStage
// guard holds; the paintLightChrome idiom for a region).
function paintEffectChrome(d) {
  const bg = d.scene;
  const pct = (v, size) => (v / size) * 100;
  // A rect's frame IS its hit surface: reposition the (possibly spun) box from
  // its own dims; the handles and rotate arm are children and travel with it.
  if (d.effect.shape.type === 'rect') {
    const s = d.effect.shape;
    const frame = stageEl.querySelector(`[data-effect-hit="${cssId(d.id)}"]`);
    if (frame) {
      frame.style.left = `${pct(s.x, bg.w)}%`;
      frame.style.top = `${pct(s.y, bg.h)}%`;
      frame.style.width = `${pct(s.w, bg.w)}%`;
      frame.style.height = `${pct(s.h, bg.h)}%`;
      frame.style.transform = s.rotation ? `rotate(${s.rotation}deg)` : '';
    }
    const canvas = stageEl.querySelector(`[data-effect="${cssId(d.id)}"]`);
    if (canvas) paintEffect(canvas, { effect: d.effect, background: bg, onViewer: false });
    return;
  }
  const b = effectBounds(d.effect);
  const hit = stageEl.querySelector(`[data-effect-hit="${cssId(d.id)}"]`);
  if (hit) {
    hit.style.left = `${pct(b.x, bg.w)}%`;
    hit.style.top = `${pct(b.y, bg.h)}%`;
    hit.style.width = `${pct(b.w, bg.w)}%`;
    hit.style.height = `${pct(b.h, bg.h)}%`;
  }
  // Only a circle carries a rim grip (a polygon has none — it's move-only).
  const grip = stageEl.querySelector(`[data-effect-grip="${cssId(d.id)}"]`);
  if (grip && d.effect.shape.type === 'circle') {
    grip.style.left = `${pct(d.effect.shape.x + d.effect.shape.r, bg.w)}%`;
    grip.style.top = `${pct(d.effect.shape.y, bg.h)}%`;
  }
  const canvas = stageEl.querySelector(`[data-effect="${cssId(d.id)}"]`);
  if (canvas) paintEffect(canvas, { effect: d.effect, background: bg, onViewer: false });
}

let effectSendScheduled = false;
function scheduleEffectSend() {
  if (effectSendScheduled) return;
  effectSendScheduled = true;
  requestAnimationFrame(() => {
    effectSendScheduled = false;
    if (effectDrag?.patch) {
      sync.send({ type: 'object/update', id: effectDrag.sceneId, objectId: effectDrag.id, patch: effectDrag.patch });
    }
  });
}

function onEffectUp() {
  window.removeEventListener('pointermove', onEffectDrag);
  if (effectDrag?.patch) {
    sync.send({ type: 'object/update', id: effectDrag.sceneId, objectId: effectDrag.id, patch: effectDrag.patch });
  }
  commitMoveUndo(effectDrag, pointMoveAfter(effectDrag)); // one drag, one step
  effectDrag = null;
  render();
}

// --- polygon Effect trace (#100) --------------------------------------------
//
// Trace a freeform polygon Effect Region click by click, the Wall-tool idiom
// (ADR-0010 / #95) narrowed to one closed region: click to add a vertex, click
// the start dot or press Enter to finish, Backspace to undo the last vertex,
// Escape to cancel. No fusing, welding or Doors — a polygon is a single closed
// chain, committed as one Effect (born Shared, ADR-0019). The commit round-trips
// through the same normalize gate as a circle, so persistence and export come
// free (the pure core owns the shape).

const EFFECT_SNAP_PX = 10; // close-the-region reach over the start dot, in screen px

// Resolve a pointer event to the point the next vertex would take: the raw Scene
// point, Grid-snapped under Shift, unless it lands within reach of the trace's
// own start dot once the region can close (≥ 3 points) — then it snaps to the
// start and marks the hover as closing.
function resolveEffectTracePoint(e, rect, scene) {
  const raw = scenePoint(rect, scene.background, e.clientX, e.clientY);
  const tol = (EFFECT_SNAP_PX * scene.background.w) / rect.width;
  if (effectTrace && effectTrace.points.length >= POLYGON_MIN_POINTS) {
    const start = effectTrace.points[0];
    if (Math.hypot(raw.x - start.x, raw.y - start.y) <= tol) return { p: start, closing: true };
  }
  const p = shouldSnap(e) ? snapPointToGrid(normalizeGrid(scene.grid), raw, snapFraction) : raw;
  return { p, closing: false };
}

// The rubber band and start-dot highlight follow the bare pointer — no button
// held (the wall-preview idiom).
stageEl.addEventListener('pointermove', (e) => {
  if (!isEffectPolygonTool()) return;
  const scene = editingScene()?.scene;
  const rect = canvasRect();
  if (!rect || !scene?.background) return;
  const inside =
    e.clientX >= rect.left && e.clientX <= rect.right && e.clientY >= rect.top && e.clientY <= rect.bottom;
  effectTraceHover = inside ? resolveEffectTracePoint(e, rect, scene) : null;
  paintEffectTracePreview();
});

stageEl.addEventListener('pointerdown', (e) => {
  if (!isEffectPolygonTool() || isPanGesture(e) || e.button !== 0) return;
  if (e.target.closest('.tool-bar')) return; // a click on the floating toolbar isn't a vertex
  if (e.target.closest('[data-effect-hit], [data-effect-grip]')) return; // a press on a region picks/moves it
  const canvas = stageEl.querySelector('.scene-canvas');
  if (!canvas || !stageEl.contains(canvas)) return;
  const scene = editingScene()?.scene;
  if (!scene?.background) return;
  const rect = canvas.getBoundingClientRect();
  if (e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom) {
    return; // only the map surface traces
  }
  e.preventDefault();
  const hit = resolveEffectTracePoint(e, rect, scene);
  if (!effectTrace) {
    if (selection.size) {
      // Tracing on the open map drops a stale pick — the chrome goes with it.
      clearSelection();
      renderStage();
      renderInspector();
    }
    effectTrace = { sceneId: scene.id, points: [hit.p] };
  } else if (hit.closing) {
    finishEffectTrace();
    return;
  } else {
    const last = effectTrace.points.at(-1);
    // A re-click on or next to the last vertex places nothing — measured in
    // screen pixels, because a double-click's two presses land a hair apart and
    // the second must not inject a near-duplicate before the dblclick finishes.
    const dupTol = (4 * scene.background.w) / rect.width;
    if (Math.hypot(hit.p.x - last.x, hit.p.y - last.y) > dupTol) effectTrace.points.push({ ...hit.p });
  }
  effectTraceHover = hit;
  paintEffectTracePreview();
});

// Double-click finishes the region — its two presses ran through the handler
// above (the first placed a vertex, the second was swallowed by the duplicate
// guard), so this just closes what's traced (the wall dblclick idiom).
stageEl.addEventListener('dblclick', (e) => {
  if (!isEffectPolygonTool() || !effectTrace) return;
  const canvas = stageEl.querySelector('.scene-canvas');
  const rect = canvas?.getBoundingClientRect();
  if (!rect || e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom) {
    return; // only the map surface closes
  }
  e.preventDefault();
  finishEffectTrace();
});

// Enter finishes the region; Escape drops it uncommitted; Backspace walks it
// back one vertex at a time (traceRemoveLast, the Wall-tool helper — #95). Only
// while a polygon trace is live, and ignored while typing, like the tool
// hotkeys.
window.addEventListener('keydown', (e) => {
  if (!effectTrace || !isEffectPolygonTool()) return;
  const t = e.target;
  if (t && (t.matches?.('input, textarea, select') || t.isContentEditable)) return;
  if (e.key === 'Enter') {
    e.preventDefault();
    finishEffectTrace();
  } else if (e.key === 'Escape') {
    e.preventDefault();
    effectTrace = null;
    effectTraceHover = null;
    render();
  } else if (e.key === 'Backspace') {
    e.preventDefault();
    const next = traceRemoveLast(effectTrace.points, []);
    if (!next.points.length) {
      // The last vertex removed drops the whole trace (a further Backspace then
      // no-ops, since this handler bails with no effectTrace).
      effectTrace = null;
      effectTraceHover = null;
      render();
    } else {
      effectTrace.points = next.points;
      paintEffectTracePreview();
    }
  }
});

// Commit the traced polygon as a persisted Effect — the server mints the id and
// the echo renders it into the stack on every window (ADR-0007). A trace below
// the 3-point floor, or one whose Scene was switched out from under it, cancels
// cleanly. The region is born Shared like a circle Effect and every look knob
// rides the tool defaults.
function finishEffectTrace() {
  const d = effectTrace;
  effectTrace = null;
  effectTraceHover = null;
  const scene = editingScene()?.scene;
  if (!d || d.points.length < POLYGON_MIN_POINTS || !scene || scene.id !== d.sceneId) {
    render();
    return;
  }
  sendObject({ type: 'object/add', object: effectAddObject({ type: 'polygon', points: d.points }) });
  render();
}

// --- tokens (ADR-0013, ticket 01) ------------------------------------------

// Drop a Token: a single click on the map with the Token tool, no drag — the
// Light-tool placement idiom. A press on an existing chip's disc picks/drags it
// instead (the handler below takes it, checked first). The panel's current
// look (label, colour, embedded light, darkvision) rides the add.
stageEl.addEventListener('pointerdown', (e) => {
  if (!isTokenTool() || isPanGesture(e)) return;
  if (e.target.closest('.tool-bar')) return; // a click on the floating toolbar isn't a placement
  if (e.target.closest('.token-chip')) return; // a press on a chip picks it, below
  const canvas = stageEl.querySelector('.scene-canvas');
  if (!canvas || !stageEl.contains(canvas)) return;
  const scene = editingScene()?.scene;
  if (!scene?.background) return;
  const rect = canvas.getBoundingClientRect();
  if (e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom) {
    return; // only the map surface places a Token
  }
  e.preventDefault();
  if (selection.size) clearSelection(); // placing on empty map drops a stale pick (the echo repaints)
  let at = scenePoint(rect, scene.background, e.clientX, e.clientY);
  // Snap mode honoured: a placed chip lands on the cell CENTRE (ticket 01/map) —
  // a one-cell chip sits in a cell, not straddling four — so it snaps to centres,
  // not the corner/half-cell lattice a Measurement or Overlay uses.
  if (shouldSnap(e)) at = snapPointToCell(normalizeGrid(scene.grid), at);
  const { label, color, light, vision } = tokenTool;
  sendObject({ type: 'object/add', object: { type: 'token', x: at.x, y: at.y, label, color, light, vision } });
});

// Grab a Token under Select or the Token tool: its chip disc moves it (live —
// chip and glow repaint in place, rAF-coalesced object/update stream, the
// lightDrag idiom). Shift-click toggles it in a multi-selection instead of
// dragging. A locked Token's chip is still clickable to reach its light On/Off
// in the inspector — the handler selects it and returns before the drag.
stageEl.addEventListener('pointerdown', (e) => {
  if (!(isSelectTool() || isTokenTool()) || isPanGesture(e)) return;
  const chip = e.target.closest('.token-chip');
  if (!chip) return;
  const canvas = stageEl.querySelector('.scene-canvas');
  const scene = editingScene()?.scene;
  if (!canvas || !scene?.background) return;
  const id = chip.dataset.tokenId;
  const o = sceneTokens(scene).find((t) => t.id === id);
  if (!o) return;
  e.preventDefault();
  if (e.shiftKey) {
    cameraSelected = false;
    if (selection.has(id)) selection.delete(id);
    else selection.add(id);
    render();
    return;
  }
  cameraSelected = false;
  selection.clear();
  selection.add(id);
  render();
  if (o.locked) return; // selected, but pinned — no drag (light On/Off still reachable in the inspector)
  const live = stageEl.querySelector('.scene-canvas');
  if (!live) return;
  tokenDrag = {
    sceneId: scene.id,
    scene: scene.background,
    grid: normalizeGrid(scene.grid),
    rect: live.getBoundingClientRect(),
    id,
    token: { ...o },
    patch: null,
    // The pre-drag position, for the one Undo entry this whole gesture becomes.
    undo: { label: `Move ${objectDisplayName(o)}`, before: [{ objectId: id, patch: { x: o.x, y: o.y } }] },
  };
  window.addEventListener('pointermove', onTokenDrag);
  window.addEventListener('pointerup', onTokenUp, { once: true });
});

function onTokenDrag(e) {
  const d = tokenDrag;
  if (!d) return;
  let p = scenePoint(d.rect, d.scene, e.clientX, e.clientY);
  // A dragged chip snaps to the cell CENTRE too (ticket 01/map), matching where
  // placement drops it — never the corner/half-cell lattice.
  if (shouldSnap(e)) p = snapPointToCell(d.grid, p);
  if (p.x === d.token.x && p.y === d.token.y) return;
  d.token = { ...d.token, x: p.x, y: p.y };
  d.patch = { x: p.x, y: p.y };
  paintTokenChrome(d);
  scheduleTokenSend();
}

// Reposition the dragged chip's group in place and repaint the glow with the
// moved token — no innerHTML rebuild mid-drag (the paintLightChrome idiom).
function paintTokenChrome(d) {
  const t = d.token;
  const g = stageEl.querySelector(`[data-token-layer] [data-token-id="${cssId(d.id)}"]`);
  if (g) g.setAttribute('transform', `translate(${Math.round(t.x * 100) / 100} ${Math.round(t.y * 100) / 100})`);
  const scene = editingScene()?.scene;
  if (!scene) return;
  const canvas = stageEl.querySelector('[data-light]');
  if (canvas) {
    // The Token's light travels with its chip: substitute the moved token into
    // the emitter list (only matters when it emits; otherwise this is a no-op).
    paintIllumination(
      canvas,
      dmIlluminationArgs(scene, sceneEmitters(scene).map((o) => (o.id === d.id ? { ...o, x: t.x, y: t.y } : o))),
    );
  }
  // With Player Vision on, the party's sight (and its Explored trail) travels
  // with the chip too — but the vision solve + raster is heavy, so it rides a
  // coalesced rAF like the drag send, never a synchronous per-mousemove pass
  // (the drag-lag rule). Off, this is a no-op and the fog canvas isn't touched.
  if (scene.playerVision === true) scheduleTokenVisionRepaint();
}

let tokenVisionRepaintScheduled = false;
function scheduleTokenVisionRepaint() {
  if (tokenVisionRepaintScheduled) return;
  tokenVisionRepaintScheduled = true;
  requestAnimationFrame(() => {
    tokenVisionRepaintScheduled = false;
    const d = tokenDrag;
    const scene = editingScene()?.scene;
    if (!d || scene?.playerVision !== true) return;
    // The in-flight object stack: the dragged token at its live position, so the
    // fog tracks the drag without waiting for the store echo (the optimistic
    // idiom the light repaint already uses above).
    const objects = renderObjects(scene).map((o) => (o.id === d.id ? { ...o, x: d.token.x, y: d.token.y } : o));
    paintDmFogCanvas(objects);
  });
}

let tokenSendScheduled = false;
function scheduleTokenSend() {
  if (tokenSendScheduled) return;
  tokenSendScheduled = true;
  requestAnimationFrame(() => {
    tokenSendScheduled = false;
    if (tokenDrag?.patch) {
      sync.send({ type: 'object/update', id: tokenDrag.sceneId, objectId: tokenDrag.id, patch: tokenDrag.patch });
    }
  });
}

function onTokenUp() {
  window.removeEventListener('pointermove', onTokenDrag);
  if (tokenDrag?.patch) {
    sync.send({ type: 'object/update', id: tokenDrag.sceneId, objectId: tokenDrag.id, patch: tokenDrag.patch });
  }
  commitMoveUndo(tokenDrag, pointMoveAfter(tokenDrag)); // one drag, one step
  tokenDrag = null;
  render();
}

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
// `companions(id)` (optional) returns the other row ids that move together with
// the grabbed one — a multi-select list drag. They're marked `dragging` too so
// the insertion index is measured with the whole block lifted out, and the ids
// ride along to onDrop as its third argument.
function enableReorder(container, itemSelector, idAttr, onDrop, companions = null) {
  const rows = () => [...container.children].filter((el) => el.matches?.(itemSelector));

  // Where a drop at `clientY` would land among the non-dragged rows: the index
  // onDrop speaks, and the on-screen edge the insertion line marks. Shared by
  // dragover (the line) and drop (the reorder) so the line can never mark a
  // slot the drop wouldn't use.
  const insertionAt = (clientY) => {
    const siblings = rows().filter((el) => !el.classList.contains('dragging'));
    for (let i = 0; i < siblings.length; i++) {
      const r = siblings[i].getBoundingClientRect();
      if (clientY < r.top + r.height / 2) return { toIndex: i, edge: r.top, any: siblings.length > 0 };
    }
    return { toIndex: siblings.length, edge: siblings.at(-1)?.getBoundingClientRect().bottom, any: siblings.length > 0 };
  };

  // The insertion line, positioned at the marked edge (absolute within the
  // container, so it scrolls with the rows). Stateless DOM queries, so any
  // invocation's closure can drive any render's rows.
  const showLine = (edge) => {
    let line = container.querySelector(':scope > .drop-line');
    if (!line) {
      line = document.createElement('div');
      line.className = 'drop-line';
      container.appendChild(line);
    }
    const r = container.getBoundingClientRect();
    line.style.top = `${edge - r.top + container.scrollTop}px`;
  };
  const hideLine = () => container.querySelector(':scope > .drop-line')?.remove();

  for (const el of rows()) {
    el.addEventListener('dragstart', (e) => {
      e.stopPropagation(); // don't also start a drag in the outer campaign scope
      const id = el.dataset[idAttr];
      // A multi-select drag carries the whole block `companions(id)` returns —
      // already in the order the drop should splice it (the grabbed row sits in
      // its own place in that order, not forced to the front). Mark every block
      // row `dragging` so the insertion index is measured with the block lifted.
      const block = companions ? companions(id) : [id];
      dragged = { id, container, block };
      for (const el2 of rows()) if (block.includes(el2.dataset[idAttr])) el2.classList.add('dragging');
      e.dataTransfer.effectAllowed = 'move';
    });
    el.addEventListener('dragend', () => {
      for (const el2 of rows()) el2.classList.remove('dragging');
      hideLine();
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
    const at = insertionAt(e.clientY);
    if (at.any && at.edge != null) showLine(at.edge);
    else hideLine(); // only the dragged row itself — nothing to mark
  });

  container.addEventListener('dragleave', (e) => {
    if (e.relatedTarget && container.contains(e.relatedTarget)) return;
    hideLine();
  });

  container.addEventListener('drop', (e) => {
    if (!dragged || dragged.container !== container) return;
    e.preventDefault();
    e.stopPropagation();
    hideLine();
    onDrop(dragged.id, insertionAt(e.clientY).toIndex, dragged.block);
  });
}

// --- walls -------------------------------------------------------------------

// The Wall tool (ticket 03): trace a light-blocking chain click by click — a
// dungeon is click-click-click, like a rig of torches. Unlike the drag tools
// the trace spans many pointerdowns, so the in-progress chain lives here (not
// in a capture-scoped drag) and the preview layer rebuilds it after any echo's
// re-render. Double-click, or a click on the start dot, closes the loop;
// Enter finishes an open run; Escape cancels; a finish below the shape's floor
// (2 open / 3 closed) cancels too. Every click resolves through the same
// snap: an open wall end within reach wins (that is how a fuse is aimed),
// then any wall vertex (a weld — exact shared coordinates, separate Objects,
// ticket 09), then the grid lattice when the gesture snaps (snap mode xor
// Shift, ticket 01), then the raw point.
let wallDraw = null; // { sceneId, points, mode, segTypes } while a chain is being traced
// `mode` is the type ('wall'|'door') the next segment takes; the Wall/Door
// hotkeys toggle it mid-trace so one path can interleave the two (ticket 96).
// `segTypes[i]` is the type of the segment from points[i] to points[i+1].
let wallHover = null; // { p, snap, closing } — the resolved cursor, for the preview

const WALL_SNAP_PX = 10; // endpoint-snap reach in *screen* pixels, any zoom

// Resolve a pointer event to the point the next vertex would take. The
// tolerance converts per event through the live canvas rect, so it tracks
// zoom, and the rect is never cached across renders (the stage rebuilds under
// long gestures — the measure-rects-after-render rule).
function resolveWallPoint(e, rect, scene) {
  const raw = scenePoint(rect, scene.background, e.clientX, e.clientY);
  const tol = (WALL_SNAP_PX * scene.background.w) / rect.width;
  // Once a loop is legal, the chain's own start dot is the closing target.
  if (wallDraw && wallDraw.points.length >= WALL_MIN_CLOSED) {
    const start = wallDraw.points[0];
    if (Math.hypot(raw.x - start.x, raw.y - start.y) <= tol) {
      return { p: start, snap: start, closing: true };
    }
  }
  const end = nearestOpenEnd(raw, sceneObjects(scene), tol);
  if (end) return { p: { x: end.x, y: end.y }, snap: end, closing: false };
  // No open end in reach: any wall vertex welds (ticket 09) — the click lands
  // on the exact stored coordinates, so the chains connect with no light
  // leak. Open ends outrank vertices because a fuse is the stronger connect.
  const vertex = nearestWallVertex(raw, sceneObjects(scene), tol);
  if (vertex) return { p: { x: vertex.x, y: vertex.y }, snap: vertex, closing: false };
  return { p: shouldSnap(e) ? snapPointToGrid(normalizeGrid(scene.grid), raw, snapFraction) : raw, snap: null, closing: false };
}

function paintWallPreview() {
  const layer = stageEl.querySelector('[data-wall-preview]');
  const bg = editingScene()?.scene.background;
  if (layer && bg) layer.innerHTML = wallPreviewContent(bg);
}

// The rubber band and snap ring follow the bare pointer — no button held.
stageEl.addEventListener('pointermove', (e) => {
  if (!isWallTool()) return;
  const scene = editingScene()?.scene;
  const rect = canvasRect();
  if (!rect || !scene?.background) return;
  const inside =
    e.clientX >= rect.left && e.clientX <= rect.right && e.clientY >= rect.top && e.clientY <= rect.bottom;
  wallHover = inside ? resolveWallPoint(e, rect, scene) : null;
  paintWallPreview();
});

stageEl.addEventListener('pointerdown', (e) => {
  if (!isWallTool() || isPanGesture(e) || e.button !== 0) return;
  if (e.target.closest('.tool-bar')) return; // a click on the floating toolbar isn't a vertex
  if (e.target.closest('[data-wall-vertex]')) return; // a grip press is the vertex gesture's (ticket 04)
  const canvas = stageEl.querySelector('.scene-canvas');
  if (!canvas || !stageEl.contains(canvas)) return;
  const scene = editingScene()?.scene;
  if (!scene?.background) return;
  const rect = canvas.getBoundingClientRect();
  if (e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom) {
    return; // only the map surface traces
  }
  e.preventDefault();
  const hit = resolveWallPoint(e, rect, scene);
  // Not mid-trace and not aiming at an open end (the fuse aim always outranks
  // a pick — it's how a fuse is begun): a press on an existing wall's line
  // picks it for editing instead of opening a trace on top of it — the Wall
  // tool picks its own kind, the Light-tool rule (ticket 04). A plain vertex
  // weld deliberately does NOT outrank the pick: on a hand-traced wall dense
  // with corners, nearly every point of the line is within snap reach of one,
  // and the wall would become unpickable (ticket 09 hard lesson). To start a
  // welded trace at a corner, press just OFF the line — the weld snap reaches
  // 10px while the line's hit stroke is only 7 wide. Mid-trace, every click
  // stays a vertex, weld snap included.
  const fuseAim = hit.snap && 'which' in hit.snap; // open-end targets carry `which`; vertex welds don't
  if (!wallDraw && !fuseAim) {
    const lineEl = e.target.closest('[data-wall-id]');
    const wall = lineEl && sceneWalls(scene).find((o) => o.id === lineEl.dataset.wallId);
    if (wall && !wall.locked) {
      wallHover = null;
      const wasPicked = singleSelected()?.id === wall.id;
      if (!wasPicked) {
        selectOnly(wall.id);
        renderStage();
        renderInspector();
      }
      beginWallLinePress(e, wall, { canEdit: wasPicked });
      return;
    }
  }
  wallHover = hit;
  if (!wallDraw) {
    if (selection.size) {
      // Tracing on the open map drops a stale pick — the grips go with it.
      clearSelection();
      renderStage();
      renderInspector();
    }
    wallDraw = { sceneId: scene.id, points: [hit.p], mode: 'wall', segTypes: [] };
  } else if (hit.closing) {
    finishWallDraw(true);
    return;
  } else {
    const last = wallDraw.points.at(-1);
    // A re-click on or next to the last vertex places nothing — measured in
    // screen pixels, because a double-click's two presses land a hair apart
    // and the second must not inject a near-duplicate vertex before the
    // dblclick below closes the loop.
    const dupTol = (4 * scene.background.w) / rect.width;
    if (Math.hypot(hit.p.x - last.x, hit.p.y - last.y) > dupTol) {
      wallDraw.points.push({ ...hit.p });
      wallDraw.segTypes.push(wallDraw.mode); // the new segment takes the live type (ticket 96)
    }
  }
  paintWallPreview();
});

// Double-click places the final vertex and closes the loop back to the start.
// The double's two presses ran through the handler above — the first placed
// the vertex, the second was swallowed by the duplicate guard — so by the
// time the browser's dblclick lands, the chain is complete and this just
// closes it. (A pointerdown's `detail` doesn't carry the click count, so the
// close must ride the real dblclick event.)
stageEl.addEventListener('dblclick', (e) => {
  if (!isWallTool() || !wallDraw) return;
  const canvas = stageEl.querySelector('.scene-canvas');
  const rect = canvas?.getBoundingClientRect();
  if (!rect || e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom) {
    return; // only the map surface closes — the letterbox around it is not a gesture
  }
  e.preventDefault();
  if (wallDraw.points.length < 2) {
    // A one-point chain here is the double's own debris — its first press
    // finished a trace (a double-click on the start dot) or opened this one,
    // and its second press can't mean anything alone. Drop it rather than
    // leave a phantom trace armed under the next click.
    wallDraw = null;
    wallHover = null;
    render();
    return;
  }
  finishWallDraw(true);
});

// Enter finishes the traced chain as an open run; Escape drops it without
// committing; Backspace walks it back one vertex at a time (ticket 95).
// Ignored while typing, like the tool hotkeys.
window.addEventListener('keydown', (e) => {
  if (!wallDraw || !isWallTool()) return;
  const t = e.target;
  if (t && (t.matches?.('input, textarea, select') || t.isContentEditable)) return;
  if (e.key === 'Enter') {
    e.preventDefault();
    finishWallDraw(false);
  } else if (e.key === 'Escape') {
    e.preventDefault();
    wallDraw = null;
    wallHover = null;
    render();
  } else if (e.key === 'Backspace') {
    // Remove the most recently placed vertex, leaving the rest of the trace
    // intact; the last vertex removed drops the whole trace back to null (a
    // further Backspace then no-ops, since this handler bails with no wallDraw).
    e.preventDefault();
    const next = traceRemoveLast(wallDraw.points, wallDraw.segTypes);
    if (!next.points.length) {
      wallDraw = null;
      wallHover = null;
      render();
    } else {
      wallDraw.points = next.points;
      wallDraw.segTypes = next.segTypes;
      paintWallPreview();
    }
  }
});

// Commit the trace. Fusing happens here and only here (draw-finish, ADR-0010):
// the pure core decides whether the chain lands as its own Wall, is absorbed
// into the wall whose open end it finished on (the older wall keeps its id,
// name and axes), closes a gapped wall whose two open ends it bridged, or —
// bridging two walls — merges all three chains into the oldest. The messages
// are ordered on the socket, so the update always applies before the remove.
function finishWallDraw(closed) {
  const d = wallDraw;
  wallDraw = null;
  wallHover = null;
  const scene = editingScene()?.scene;
  const enough = d && d.points.length >= (closed ? WALL_MIN_CLOSED : WALL_MIN_OPEN);
  // A finish below the shape's floor cancels cleanly — as does a Scene
  // switched under the trace.
  if (!enough || !scene || scene.id !== d.sceneId) {
    render();
    return;
  }
  // A trace that interleaved Doors commits each run as its own Object (ticket
  // 96): consecutive wall segments as Wall chains, each door segment as a Door.
  // The closing segment (last point → first) takes the live mode. A pure-wall
  // trace never enters here — it keeps the closed-loop and fuse paths below, so
  // single-type drawing is unaffected.
  if (d.segTypes.some((type) => type === 'door') || (closed && d.mode === 'door')) {
    const segTypes = closed ? [...d.segTypes, d.mode] : d.segTypes;
    // splitTrace already tags each part { type:'wall'|'door', points, closed },
    // the object/add shape — a Door's stray closed:false is dropped at its
    // normalize gate, so the part rides straight onto the socket.
    for (const part of splitTrace(d.points, segTypes, closed)) {
      sendObject({ type: 'object/add', object: part });
    }
  } else if (closed) {
    sendObject({ type: 'object/add', object: { type: 'wall', points: d.points, closed: true } });
  } else {
    const plan = fuseDraw(d.points, sceneObjects(scene));
    if (plan.op === 'add') {
      sendObject({ type: 'object/add', object: { type: 'wall', points: plan.points, closed: false } });
    } else {
      sendObject({ type: 'object/update', objectId: plan.id, patch: { points: plan.points, closed: plan.closed } });
      if (plan.removeId) sendObject({ type: 'object/remove', objectId: plan.removeId });
    }
  }
  render();
}

// --- wall vertex editing (tickets 04 + 08) -----------------------------------

// The Google Maps grips, identical under the Select and Wall tools. One
// gesture state serves both halves: a press on a vertex grip or on the picked
// wall's line arms it, and what it means is decided by movement. On a grip,
// past the tap threshold it's a drag (move the vertex, Shift snapping to the
// Grid), released still it's a tap (delete the vertex). On the line, only the
// tap means anything — grow a vertex there, or with Alt held knock the whole
// segment out (a loop opens, a chain trims or splits) — because a Wall never
// moves as a unit (user ruling, ticket 08): movement just cancels the tap.
// Refusals happen in the pure core — no undo exists, so an illegal edit
// leaves the wall intact and its list row's delete stays the only way a Wall
// dies. Vertex edits never fuse walls (ADR-0010).
// (`wallEdit`, the gesture state, lives with the other drag states up top.)

const WALL_TAP_PX = 4; // screen px a press may wander and still mean a tap
// Segment-pick reach in screen px. Must cover the hit stroke's half-width
// (14px wide in CSS, so 7) with margin — a press that landed ON the stroke
// must always resolve to a segment, or a tap would silently no-op.
const WALL_PICK_PX = 10;

// Arm the line press on `wall`. A tap edits the pressed segment — insert a
// vertex, or Alt-delete the segment — but only when the wall was already the
// pick (`canEdit`), so the selecting click itself never edits. Called after a
// possible renderStage, so the canvas is re-found live and, per the
// Light-drag rule, never pointer-captured (the window listeners track).
function beginWallLinePress(e, wall, { canEdit }) {
  const canvas = stageEl.querySelector('.scene-canvas');
  const scene = editingScene()?.scene;
  if (!canvas || !scene?.background) return;
  const rect = canvas.getBoundingClientRect();
  const at = scenePoint(rect, scene.background, e.clientX, e.clientY);
  wallEdit = {
    kind: 'line',
    sceneId: scene.id,
    scene: scene.background,
    grid: normalizeGrid(scene.grid),
    rect,
    id: wall.id,
    w: { ...wall },
    at,
    alt: e.altKey, // read at press: Alt-tap deletes the segment, plain tap inserts
    segIndex: canEdit ? wallHitSegment(wall, at, (WALL_PICK_PX * scene.background.w) / rect.width) : -1,
    startX: e.clientX,
    startY: e.clientY,
    moved: false,
    live: null,
    patch: null,
  };
  window.addEventListener('pointermove', onWallEditMove);
  window.addEventListener('pointerup', onWallEditUp, { once: true });
}

// A press on a vertex grip arms the other half: drag moves the corner, a tap
// deletes it. Grips only exist on the single unlocked pick, so the guards are
// belt-and-braces against a stale layer. A Door's endpoint grips ride the
// same gesture (ticket 05): the drag re-aims an end (weld and Shift-grid
// included), and a tap deletes nothing — the pure core refuses below two
// points, exactly the floor a Door lives at.
stageEl.addEventListener('pointerdown', (e) => {
  if (!(isSelectTool() || isWallTool() || isDoorTool()) || isPanGesture(e) || e.button !== 0) return;
  const grip = e.target.closest('[data-wall-vertex]');
  if (!grip) return;
  const canvas = stageEl.querySelector('.scene-canvas');
  const scene = editingScene()?.scene;
  const o = singleSelected();
  if (!canvas || !scene?.background || (o?.type !== 'wall' && o?.type !== 'door') || o.locked) return;
  e.preventDefault();
  wallEdit = {
    kind: 'vertex',
    sceneId: scene.id,
    scene: scene.background,
    grid: normalizeGrid(scene.grid),
    rect: canvas.getBoundingClientRect(),
    id: o.id,
    w: { ...o },
    index: Number(grip.dataset.wallVertex),
    startX: e.clientX,
    startY: e.clientY,
    moved: false,
    live: null,
    patch: null,
  };
  window.addEventListener('pointermove', onWallEditMove);
  window.addEventListener('pointerup', onWallEditUp, { once: true });
});

function onWallEditMove(e) {
  const d = wallEdit;
  if (!d) return;
  // Inside the tap threshold nothing happens yet — the press may still mean
  // a tap. Once past it, the gesture is a drag for good.
  if (!d.moved && Math.hypot(e.clientX - d.startX, e.clientY - d.startY) <= WALL_TAP_PX) return;
  d.moved = true;
  // A Door's line drag moves the whole Door (ticket 05) — the one chain that
  // does move as a unit, because a Door is a placed prop, not traced
  // structure. Both points ride the same Scene-Space delta from the pristine
  // start geometry; a snapped drag lands the first end on the Grid and the
  // other keeps its offset, so the Door's length and angle never drift mid-drag.
  if (d.kind === 'door-body') {
    let dx = (e.clientX - d.startX) * (d.scene.w / d.rect.width);
    let dy = (e.clientY - d.startY) * (d.scene.h / d.rect.height);
    if (shouldSnap(e)) {
      const lead = d.w.points[0];
      const snapped = snapPointToGrid(d.grid, { x: lead.x + dx, y: lead.y + dy }, snapFraction);
      dx = snapped.x - lead.x;
      dy = snapped.y - lead.y;
    }
    const points = d.w.points.map((p) => ({ x: p.x + dx, y: p.y + dy }));
    d.live = { ...d.w, points };
    d.patch = { points };
    paintWallObject(d.id, d.live);
    scheduleWallEditSend();
    return;
  }
  // Dragging the line goes nowhere — a Wall never moves as a unit (ticket
  // 08); the movement only cancels the tap on release.
  if (d.kind !== 'vertex') return;
  // The dragged corner follows the pointer absolutely, resolved from the
  // pristine start geometry. It sticks to other walls' vertices within the
  // draw-snap reach (ticket 09 follow-up: a weld — exact shared coordinates,
  // never a fuse; merging stays a draw-finish move, ADR-0010); past that,
  // a snapped drag lands it on the Grid.
  let p = scenePoint(d.rect, d.scene, e.clientX, e.clientY);
  const others = sceneObjects(editingScene()?.scene).filter((o) => o.id !== d.id);
  const weld = nearestWallVertex(p, others, (WALL_SNAP_PX * d.scene.w) / d.rect.width);
  if (weld) p = { x: weld.x, y: weld.y };
  else if (shouldSnap(e)) p = snapPointToGrid(d.grid, p, snapFraction);
  const next = moveWallVertex(d.w, d.index, p);
  if (!next) return;
  d.live = { ...d.w, ...next };
  d.patch = { points: next.points };
  paintWallObject(d.id, d.live);
  scheduleWallEditSend();
}

function onWallEditUp() {
  window.removeEventListener('pointermove', onWallEditMove);
  const d = wallEdit;
  wallEdit = null;
  if (!d) return;
  if (d.moved) {
    if (d.patch) sync.send({ type: 'object/update', id: d.sceneId, objectId: d.id, patch: d.patch });
    commitMoveUndo(d, pointMoveAfter(d)); // one drag, one step (a Door body move)
    render();
    return;
  }
  // A tap. On a grip: delete the corner (the pure core refuses at the shape's
  // floor — the tap then simply does nothing). On the picked wall's line:
  // Alt-tap knocks the segment out — a loop opens where the cut is, an end
  // segment trims, an interior one splits the wall in two (ordered
  // update-then-add on the socket, the fuse rule) — and a plain tap grows a
  // corner there, projected onto the segment so the shape holds until dragged.
  if (d.kind === 'vertex') {
    const next = removeWallVertex(d.w, d.index);
    if (next) sync.send({ type: 'object/update', id: d.sceneId, objectId: d.id, patch: { points: next.points } });
  } else if (d.segIndex >= 0 && d.alt) {
    const plan = removeWallSegment(d.w, d.segIndex);
    if (plan) sendWallPlan(d.sceneId, d.id, plan);
  } else if (d.segIndex >= 0) {
    const next = insertWallVertex(d.w, d.segIndex, d.at);
    if (next) sync.send({ type: 'object/update', id: d.sceneId, objectId: d.id, patch: { points: next.points } });
  }
  render();
}

// Put a wall's update-or-split plan (removeWallSegment / segmentToDoorPlan's
// wall half) on the socket — ordered update-then-add, the fuse rule, so the
// original id keeps the head chain and the tail lands as a new Object. The
// one applier both the Alt-delete tap and the Door conversion use, so the
// ordering can never drift between them. (A plan's `remove` op is the
// conversion's alone and is sent by its caller.)
function sendWallPlan(sceneId, objectId, plan) {
  sync.send({
    type: 'object/update',
    id: sceneId,
    objectId,
    patch: { points: plan.op === 'split' ? plan.keep : plan.points, closed: false },
  });
  if (plan.op === 'split') {
    sync.send({ type: 'object/add', id: sceneId, object: { type: 'wall', points: plan.add, closed: false } });
  }
}

// --- doors (ticket 05) -------------------------------------------------------

// The Door tool: press-drag-release one free-standing amber segment across a
// doorway gap (the Measurement idiom for two-point shapes). Both ends resolve
// through the wall trace's snap cascade — open wall end → any wall or door
// vertex → grid (when the gesture snaps, ticket 01) → raw (resolveWallPoint,
// whose mid-trace branches are dormant here since wallDraw is null) — so a
// Door plugs a gap exactly.
// Toggling Open/Closed is the double-click's job alone (plus the header
// chip): a single click only selects, so a misclick can never swing a door.
let doorDraw = null; // { sceneId, a, b } while a Door is being press-dragged
let doorHover = null; // { p, snap } — the resolved cursor, for the snap ring
// The wall segment the Door tool is hovering ({ id, segIndex }, ticket 06) —
// the one a click would convert to a Door in place. The highlight is the
// "click converts *this*" affordance, so it must be legible before commit;
// while it's live the placement snap ring rests (the hover means convert,
// not place). Locked walls never set it: their hit strokes are unarmed under
// this tool's CSS, and conversion is an edit locking refuses.
let doorConvert = null;

function paintDoorPreview() {
  const layer = stageEl.querySelector('[data-door-preview]');
  const bg = editingScene()?.scene.background;
  if (layer && bg) layer.innerHTML = doorPreviewContent(bg);
}

// The snap ring follows the bare pointer — no button held (the wall-hover
// idiom). Mid-drag the window move handler paints instead. Over a wall's line
// the hover means convert (ticket 06): the pressed segment lights up and the
// placement ring rests — one pointer, one promise at a time.
stageEl.addEventListener('pointermove', (e) => {
  if (!isDoorTool() || doorDraw) return;
  const scene = editingScene()?.scene;
  const rect = canvasRect();
  if (!rect || !scene?.background) return;
  const inside =
    e.clientX >= rect.left && e.clientX <= rect.right && e.clientY >= rect.top && e.clientY <= rect.bottom;
  doorConvert = inside ? doorConvertTarget(e, rect, scene) : null;
  doorHover = inside && !doorConvert ? resolveWallPoint(e, rect, scene) : null;
  paintDoorPreview();
});

// The wall segment this pointer event is on, as a conversion target
// ({ id, segIndex }), or null. Rides the armed hit stroke (CSS arms it under
// this tool for unlocked walls only, so a locked wall never even hovers),
// then resolves which segment was touched exactly like the line-press pick.
// No visibility check here — a hidden Wall renders no line to point at
// (hidden is removed outright, no ghost); doorConvertSegment re-checks both
// flags because it paints from stored state an echo may have outdated.
function doorConvertTarget(e, rect, scene) {
  const lineEl = e.target.closest?.('[data-wall-id]');
  const wall = lineEl && sceneWalls(scene).find((o) => o.id === lineEl.dataset.wallId);
  if (!wall || wall.locked) return null;
  const at = scenePoint(rect, scene.background, e.clientX, e.clientY);
  const segIndex = wallHitSegment(wall, at, (WALL_PICK_PX * scene.background.w) / rect.width);
  return segIndex >= 0 ? { id: wall.id, segIndex } : null;
}

stageEl.addEventListener('pointerdown', (e) => {
  if (!isDoorTool() || isPanGesture(e) || e.button !== 0) return;
  if (e.target.closest('.tool-bar')) return; // a click on the floating toolbar isn't a draw
  if (e.target.closest('[data-wall-vertex]')) return; // a grip press is the endpoint gesture's
  const canvas = stageEl.querySelector('.scene-canvas');
  if (!canvas || !stageEl.contains(canvas)) return;
  const scene = editingScene()?.scene;
  if (!scene?.background) return;
  const rect = canvas.getBoundingClientRect();
  if (e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom) {
    return; // only the map surface places
  }
  e.preventDefault();
  // A press on an existing Door's line picks it for moving — the Door tool
  // picks its own kind, the Light-tool rule. Walls stay inert chrome here
  // (their hit strokes are unarmed under this tool's CSS).
  const lineEl = e.target.closest('[data-door-id]');
  const door = lineEl && sceneDoors(scene).find((o) => o.id === lineEl.dataset.doorId);
  if (door) {
    doorHover = null;
    paintDoorPreview();
    if (isDoorDoublePress(e, door)) {
      sendObject({ type: 'object/update', objectId: door.id, patch: { open: !door.open } });
      return;
    }
    if (singleSelected()?.id !== door.id) {
      selectOnly(door.id);
      renderStage();
      renderInspector();
    }
    // Locked pins geometry, not the hinge: the press above still selects and
    // the double-press still toggles — only the line drag is refused.
    if (!door.locked) beginDoorLinePress(e, door);
    return;
  }
  // A press on a wall's line converts the touched segment to a Door in place
  // (ticket 06) — on the press itself, like the double-press toggle: there is
  // no drag to wait out, a wall line under this tool means exactly this. The
  // wall half rides sendWallPlan (update-then-add, the fuse rule) — or plain
  // removal when the Door replaces a 2-point wall outright — and the Door is
  // added last so its echo lands on the already-split wall; born Closed, so
  // lighting is unchanged at the moment of conversion. Locked walls never
  // reach here — their hit strokes are unarmed under this tool's CSS.
  const target = doorConvertTarget(e, rect, scene);
  if (target) {
    const wall = sceneWalls(scene).find((o) => o.id === target.id);
    const plan = segmentToDoorPlan(wall, target.segIndex);
    doorConvert = null;
    doorHover = null;
    paintDoorPreview();
    if (plan) {
      if (plan.wall.op === 'remove') sendObject({ type: 'object/remove', objectId: wall.id });
      else sendWallPlan(scene.id, wall.id, plan.wall);
      sendObject({ type: 'object/add', object: { type: 'door', points: plan.door.points } });
    }
    return;
  }
  if (selection.size) {
    // Drawing on the open map drops a stale pick — the grips go with it.
    clearSelection();
    renderStage();
    renderInspector();
  }
  const hit = resolveWallPoint(e, rect, scene);
  doorDraw = { sceneId: scene.id, a: hit.p, b: null };
  doorHover = hit;
  paintDoorPreview();
  window.addEventListener('pointermove', onDoorDrawMove);
  window.addEventListener('pointerup', onDoorDrawUp, { once: true });
});

// The dragged end resolves through the same snap cascade per event, against
// the live canvas rect (the measure-rects-after-render rule) — never
// pointer-captured, so an echo's re-render mid-drag can't strand the gesture.
function onDoorDrawMove(e) {
  const d = doorDraw;
  if (!d) return;
  const canvas = stageEl.querySelector('.scene-canvas');
  const scene = editingScene()?.scene;
  if (!canvas || !scene?.background || scene.id !== d.sceneId) return;
  const hit = resolveWallPoint(e, canvas.getBoundingClientRect(), scene);
  d.b = hit.p;
  doorHover = hit;
  paintDoorPreview();
}

// Commit on release. Born Closed — the store's gate defaults `open` false, so
// the placed Door seals its gap the moment the echo lands. A zero-length draw
// (a click that never moved, or both ends snapped to the same corner) commits
// nothing, the Measurement rule.
function onDoorDrawUp() {
  window.removeEventListener('pointermove', onDoorDrawMove);
  const d = doorDraw;
  doorDraw = null;
  doorHover = null;
  const scene = editingScene()?.scene;
  if (d?.b && Math.hypot(d.b.x - d.a.x, d.b.y - d.a.y) > 0 && scene && scene.id === d.sceneId) {
    sendObject({ type: 'object/add', object: { type: 'door', points: [d.a, d.b] } });
  }
  render();
}

// Escape cancels an in-progress placement, dropping the preview uncommitted.
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && doorDraw) {
    window.removeEventListener('pointermove', onDoorDrawMove);
    doorDraw = null;
    doorHover = null;
    render();
  }
});

// Arm the line press on `door` (Select or Door tool): movement past the tap
// threshold drags the whole Door — the wallEdit gesture's door-body kind — and
// a still release is just the pick. Never pointer-captured (the Light-drag
// rule); the window listeners track.
function beginDoorLinePress(e, door) {
  const canvas = stageEl.querySelector('.scene-canvas');
  const scene = editingScene()?.scene;
  if (!canvas || !scene?.background) return;
  wallEdit = {
    kind: 'door-body',
    sceneId: scene.id,
    scene: scene.background,
    grid: normalizeGrid(scene.grid),
    rect: canvas.getBoundingClientRect(),
    id: door.id,
    w: { ...door },
    startX: e.clientX,
    startY: e.clientY,
    moved: false,
    live: null,
    patch: null,
    // A Door is the one chain that moves as a unit, so its line drag is a move
    // like any other and joins the Undo rail (a Wall's vertex edit reshapes
    // rather than moves, and waits for a later slice).
    undo: {
      label: `Move ${objectDisplayName(door)}`,
      before: [{ objectId: door.id, patch: { points: door.points } }],
    },
  };
  window.addEventListener('pointermove', onWallEditMove);
  window.addEventListener('pointerup', onWallEditUp, { once: true });
}

// Double-click swings the Door — the one stage gesture that flips Open/Closed
// (single clicks only select, so a slip can never unseal a room). The flip is
// the same object/update the header chip sends, so the two can never drift.
// Detected by hand in the press handlers (the isTextDoublePress idiom), NOT
// via the native dblclick event: the first press's tap ends in a render(),
// which rebuilds the door's path element mid-double — the browser then sees
// two clicks on two different elements and never fires dblclick at all.
let lastDoorPress = { id: null, time: 0, x: 0, y: 0 };
function isDoorDoublePress(e, door) {
  const again =
    lastDoorPress.id === door.id &&
    e.timeStamp - lastDoorPress.time < 450 &&
    Math.hypot(e.clientX - lastDoorPress.x, e.clientY - lastDoorPress.y) < 6;
  lastDoorPress = again
    ? { id: null, time: 0, x: 0, y: 0 }
    : { id: door.id, time: e.timeStamp, x: e.clientX, y: e.clientY };
  return again;
}

// Same hand-rolled double-press idiom for Light markers (ticket 11): native
// dblclick dies if the first press triggers a render that replaces the marker
// element before the second press lands. A quick second press on a Light marker
// toggles On/Off — the same patch the header chip sends.
let lastLightPress = { id: null, time: 0, x: 0, y: 0 };
function isLightDoublePress(e, light) {
  const again =
    lastLightPress.id === light.id &&
    e.timeStamp - lastLightPress.time < 450 &&
    Math.hypot(e.clientX - lastLightPress.x, e.clientY - lastLightPress.y) < 6;
  lastLightPress = again
    ? { id: null, time: 0, x: 0, y: 0 }
    : { id: light.id, time: e.timeStamp, x: e.clientX, y: e.clientY };
  return again;
}

let wallEditSendScheduled = false; // rAF-coalesced send, at most one per frame
function scheduleWallEditSend() {
  if (wallEditSendScheduled) return;
  wallEditSendScheduled = true;
  requestAnimationFrame(() => {
    wallEditSendScheduled = false;
    if (wallEdit?.patch) {
      sync.send({ type: 'object/update', id: wallEdit.sceneId, objectId: wallEdit.id, patch: wallEdit.patch });
    }
  });
}

// Repaint one Wall (or Door — same layer, same gesture, ticket 05) in place
// mid-drag — its two SVG paths (line and hit stroke), its vertex grips, and
// the light its chain blocks, with the patched geometry substituted into the
// blocker set (the paintLightChrome idiom). renderStage bows out while
// wallEdit / objDrag is set, so nothing here is rebuilt under the pointer.
function paintWallObject(id, w) {
  const g = stageEl.querySelector(
    `[data-wall-layer] [data-wall-id="${cssId(id)}"], [data-wall-layer] [data-door-id="${cssId(id)}"]`,
  );
  const s = normalizeWall(w);
  const d = wallPathD(s);
  if (g && d) {
    for (const path of g.querySelectorAll('path')) path.setAttribute('d', d);
  }
  const scene = editingScene()?.scene;
  if (!scene?.background) return;
  const bg = scene.background;
  for (const grip of stageEl.querySelectorAll('[data-wall-grips] [data-wall-vertex]')) {
    const p = s.points[Number(grip.dataset.wallVertex)];
    if (!p) continue;
    grip.style.left = `${(p.x / bg.w) * 100}%`;
    grip.style.top = `${(p.y / bg.h) * 100}%`;
  }
  const canvas = stageEl.querySelector('[data-light]');
  if (canvas) {
    paintIllumination(canvas, {
      ...dmIlluminationArgs(scene, sceneLights(scene)),
      blockers: blockingSegments(flattenResolved(sceneObjects(scene)).map((o) => (o.id === id ? { ...o, ...w } : o))),
    });
  }
}

// The single hash-route application path (ADR-0018, issue #89/#90). The browser
// has already updated location.hash, so we read the target from it and sync active
// state through activateCampaign — the one primitive every switch routes through —
// without pushing another history entry (canonicalizeHash replaceStates the
// canonical form). A Scene-less Campaign route resolves to that Campaign's first
// Scene (routeTargetScene); the Landing hash Closes to Landing; an unknown Campaign
// id falls through to reconcileEditing on the next render.
function applyRoute(route) {
  if (!route) {
    // Back/forward (or a menu nav) to the Landing hash → Close to Landing.
    if (activeCampaignId !== null) activateCampaign(null);
    return;
  }
  const campaign = state.campaigns.find((c) => c.id === route.campaignId);
  if (!campaign) return; // unknown Campaign — reconcileEditing owns the fallback
  const sceneId = routeTargetScene(route, state.campaigns);
  if (campaign.id === activeCampaignId && sceneId === editingSceneId) return;
  activateCampaign(campaign.id, sceneId);
}

// Wire applyRoute to BOTH events the route can change under: back/forward fires
// popstate, but the native menu navigates by assigning location.hash — which
// fires hashchange, not popstate. Listening only for popstate (the pre-#89 bug)
// left menu-driven navigation a silent no-op.
window.addEventListener('hashchange', () => applyRoute(parseHash(window.location.hash)));
window.addEventListener('popstate', () => applyRoute(parseHash(window.location.hash)));

// The native File → Close Campaign menu item (issue #92, ADR-0018 §6) drives this
// directly rather than by assigning location.hash. The hash is canonicalized to #/
// on every active-state change, so it can already be #/ while a Campaign is active —
// assigning #/ would then fire no hashchange and the Close would silently no-op.
// applyRoute(null) is the same Landing close handler back/forward uses; it reads the
// live activeCampaignId, not the hash, so it always lands on Landing.
window.emberforgeCloseCampaign = () => applyRoute(null);
