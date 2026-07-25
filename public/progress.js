// A small stack of progress pills for long file operations — image uploads,
// campaign export prepare/download, and campaign import. It mirrors the
// connection banner's bottom-centre toast language and shares the toast dock,
// sitting just above the banner. The pills are purely informational: the dock
// is pointer-events:none, so a pill can never swallow a stage gesture.

// Icon glyphs by direction. ⬆ = sending bytes to the server (uploads, import),
// ⬇ = pulling bytes back (export download).
const ICONS = { upload: '⬆', download: '⬇' };

// A no-op handle so callers never have to null-check the dock — the Viewer page
// loads none of this chrome, and a task started before the DOM is ready still
// answers every method.
function noopTask() {
  const self = {
    fraction: () => self,
    indeterminate: () => self,
    label: () => self,
    dismiss: () => self,
    done: () => self,
    fail: () => self,
    note: () => self,
  };
  return self;
}

// Start a progress pill. Returns a chainable handle:
//   .fraction(f)        determinate step, f in [0, 1]
//   .indeterminate(txt) back to the sliding bar (server-side work), optional new label
//   .label(txt)         change the label without touching the bar
//   .done()             fill, flash, and retire after a beat
//   .fail(message)      turn the bar to a warning, show the message, retire slower
//   .note(message)      a neutral transient notice (no bar), retire after a read
export function startProgress(text, { icon = 'upload' } = {}) {
  const host = document.getElementById('progress-stack');
  if (!host) return noopTask();

  const el = document.createElement('div');
  el.className = 'progress-toast is-indeterminate';
  el.setAttribute('role', 'status');
  el.setAttribute('aria-live', 'polite');
  el.innerHTML =
    `<span class="pt-ico" aria-hidden="true">${ICONS[icon] ?? ICONS.upload}</span>` +
    `<span class="pt-label"></span>` +
    `<span class="pt-pct"></span>` +
    `<span class="pt-track" aria-hidden="true"><span class="pt-fill"></span></span>`;
  const labelEl = el.querySelector('.pt-label');
  const pctEl = el.querySelector('.pt-pct');
  const fillEl = el.querySelector('.pt-fill');
  labelEl.textContent = text; // textContent — labels carry scene/campaign names.
  host.appendChild(el);

  let retired = false;
  function retire(delay) {
    if (retired) return;
    retired = true;
    setTimeout(() => {
      el.classList.add('is-leaving');
      el.addEventListener('transitionend', () => el.remove(), { once: true });
      // Belt-and-braces: drop it even if the leave transition never fires.
      setTimeout(() => el.remove(), 400);
    }, delay);
  }

  const handle = {
    fraction(f) {
      el.classList.remove('is-indeterminate');
      const clamped = Math.max(0, Math.min(1, f || 0));
      fillEl.style.transform = `scaleX(${clamped})`;
      pctEl.textContent = `${Math.round(clamped * 100)}%`;
      return handle;
    },
    indeterminate(newText) {
      el.classList.add('is-indeterminate');
      fillEl.style.transform = ''; // hand the transform back to the slide animation
      pctEl.textContent = '';
      if (newText != null) labelEl.textContent = newText;
      return handle;
    },
    label(newText) {
      labelEl.textContent = newText;
      return handle;
    },
    // Retire quietly, with no success or failure flash — for a cancel or when
    // another surface (e.g. a modal) is taking over the outcome.
    dismiss() {
      retire(0);
      return handle;
    },
    done() {
      el.classList.remove('is-indeterminate');
      el.classList.add('is-done');
      fillEl.style.transform = 'scaleX(1)';
      pctEl.textContent = '';
      retire(700);
      return handle;
    },
    fail(message) {
      el.classList.remove('is-indeterminate');
      el.classList.add('is-fail');
      fillEl.style.transform = 'scaleX(1)';
      pctEl.textContent = '';
      if (message) labelEl.textContent = message;
      retire(3200);
      return handle;
    },
    // A standalone transient notice, not tied to any file operation — the progress
    // pill doubling as the app's transient status surface (e.g. the Viewer-blanked
    // announcement, ADR-0018). No bar: it drops the track and lingers long enough
    // to read before retiring.
    note(message) {
      el.classList.remove('is-indeterminate');
      el.classList.add('is-note');
      fillEl.style.transform = '';
      pctEl.textContent = '';
      if (message) labelEl.textContent = message;
      retire(3200);
      return handle;
    },
  };
  return handle;
}

// Upload bytes with a real progress read-out. fetch() can't report upload
// progress, so the byte-moving POSTs go through XMLHttpRequest. Resolves to a
// fetch-ish result ({ ok, status, json(), header() }); rejects only on a
// network/abort error, matching how callers already treat a failed fetch.
export function uploadWithProgress(url, { method = 'POST', headers = {}, body } = {}, onProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open(method, url);
    for (const [name, value] of Object.entries(headers)) xhr.setRequestHeader(name, value);
    if (onProgress) {
      xhr.upload.addEventListener('progress', (e) => {
        if (e.lengthComputable) onProgress(e.loaded / e.total);
      });
    }
    xhr.addEventListener('load', () => {
      resolve({
        ok: xhr.status >= 200 && xhr.status < 300,
        status: xhr.status,
        json() {
          try {
            return JSON.parse(xhr.responseText);
          } catch {
            return {};
          }
        },
        header: (name) => xhr.getResponseHeader(name),
      });
    });
    xhr.addEventListener('error', () => reject(new Error('network error')));
    xhr.addEventListener('abort', () => reject(new Error('aborted')));
    xhr.send(body);
  });
}

// Read a fetch Response body to a Blob, reporting download progress against the
// Content-Length when the server sends one (the export endpoint does — Node sets
// it from the single Buffer). Falls back to a plain blob read when the length is
// unknown or streaming isn't available.
export async function downloadWithProgress(res, onProgress) {
  const total = Number(res.headers.get('Content-Length')) || 0;
  if (!total || !res.body || !res.body.getReader) return res.blob();
  const reader = res.body.getReader();
  const chunks = [];
  let received = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    received += value.length;
    onProgress?.(received / total);
  }
  return new Blob(chunks, { type: res.headers.get('Content-Type') || 'application/octet-stream' });
}
