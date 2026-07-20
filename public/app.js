// DM View controller. The library is a pure function of server state: every
// action sends a message and the resulting broadcast re-renders the panel, so
// the client never keeps its own copy of the truth (ADR-0002). Only view-local
// concerns (which campaigns are collapsed) live here.

import { connectSync } from './sync.js';

const libraryEl = document.getElementById('library');
const stageEl = document.getElementById('stage');
const presentStatusEl = document.getElementById('present-status');
const statusEl = document.getElementById('status');
const statusTextEl = document.getElementById('status-text');

let state = { campaigns: [], presentedSceneId: null, rev: 0 };
const collapsed = new Set(); // campaign ids the DM has folded shut (view-only)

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

// --- rendering -------------------------------------------------------------

function render() {
  renderPresentStatus();
  renderStage();
  renderLibrary();
}

function renderPresentStatus() {
  const presented = state.presentedSceneId && findScene(state.presentedSceneId);
  presentStatusEl.innerHTML = presented
    ? `<span class="chip chip--live"><span class="dot dot--pulse"></span> Viewer live</span>
       <span class="muted">Presenting</span> <span class="present-name">${esc(presented.scene.name)}</span>`
    : `<span class="muted">Nothing presented</span>`;
}

function renderStage() {
  const presented = state.presentedSceneId && findScene(state.presentedSceneId);
  if (presented) {
    stageEl.innerHTML = `
      <div class="stage-card">
        <span class="chip chip--presented">On air</span>
        <h1 class="stage-title">${esc(presented.scene.name)}</h1>
        <p class="stage-sub">from ${esc(presented.campaign.name)}</p>
        <p class="hint">This Scene is mirrored to the Viewer. Backgrounds, camera,
          grid and fog arrive in later tickets — for now the Viewer shows the
          Presented Scene's name.</p>
      </div>`;
  } else {
    stageEl.innerHTML = `
      <div class="stage-card stage-card--empty">
        <h1 class="stage-title">Nothing presented</h1>
        <p class="hint">Pick a Scene in the library to put it on air. Open the
          Viewer and drag it onto the projector.</p>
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
  const scenes = campaign.scenes.map((s) => renderScene(s)).join('');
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

function renderScene(scene) {
  const presented = scene.id === state.presentedSceneId;
  return `
    <div class="scene${presented ? ' is-presented' : ''}" role="option" aria-selected="${presented}"
         draggable="true" data-id="${scene.id}" data-action="present" tabindex="0">
      <span class="grip" aria-hidden="true">⠿</span>
      <span class="thumb"></span>
      <span class="meta"><span class="t">${esc(scene.name)}</span></span>
      ${presented ? '<span class="chip chip--presented">On air</span>' : ''}
      <span class="row-actions">
        <button class="btn btn--ghost btn--icon" data-action="scene-rename" data-id="${scene.id}" title="Rename scene" aria-label="Rename scene">✎</button>
        <button class="btn btn--ghost btn--icon" data-action="scene-duplicate" data-id="${scene.id}" title="Duplicate scene" aria-label="Duplicate scene">⧉</button>
        <button class="btn btn--ghost btn--icon" data-action="scene-delete" data-id="${scene.id}" title="Delete scene" aria-label="Delete scene">🗑</button>
      </span>
    </div>`;
}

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
