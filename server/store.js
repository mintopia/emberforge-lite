// The server-owned shared state and the rules for changing it.
//
// For the walking skeleton this holds a single trivial field (`note`) so the
// end-to-end sync pipe can be proven without any real Scene domain. Later
// tickets replace/extend this shape (Presented Scene, camera, fog, overlays)
// and add disk persistence; the seam — `getState()` plus `apply(message)`
// returning the new state — is designed to stay.
//
// No DOM, no network, no I/O: this is plain state logic so it stays trivial to
// test and reason about.

function initialState() {
  return { note: '', rev: 0 };
}

export class Store {
  #state;

  constructor(state = initialState()) {
    this.#state = { ...state };
  }

  // A defensive copy so callers can't mutate the source of truth in place.
  getState() {
    return { ...this.#state };
  }

  // Apply an inbound change message and return the new state. Unknown or
  // malformed messages are ignored (state is returned unchanged) so a stray
  // client can never crash the server. Returns null when nothing changed, so
  // the caller can decide whether a broadcast is warranted.
  apply(message) {
    if (!message || typeof message !== 'object') return null;

    if (message.type === 'set' && message.patch && typeof message.patch === 'object') {
      const next = { ...this.#state };
      if (typeof message.patch.note === 'string') {
        next.note = message.patch.note;
      }
      next.rev = this.#state.rev + 1;
      this.#state = next;
      return this.getState();
    }

    return null;
  }
}
