// The client half of the sync seam (ADR-0002). Both the DM View and the Viewer
// load this: it holds one WebSocket to the local server, hands every state
// snapshot to a callback, and reconnects on drop so a reloaded or hiccuping
// window restores itself. The server is the source of truth; this never keeps
// its own copy of the state.

export function connectSync({ onState, onStatus, onMessage } = {}) {
  let ws;
  let stopped = false;

  function url() {
    // Behind a TLS-terminating proxy the page is https, so the socket must be
    // wss — a ws:// URL is blocked as mixed content and fails silently.
    const scheme = location.protocol === 'https:' ? 'wss' : 'ws';
    return `${scheme}://${location.host}/ws`;
  }

  function open() {
    onStatus?.('connecting');
    ws = new WebSocket(url());

    ws.addEventListener('open', () => onStatus?.('connected'));

    ws.addEventListener('message', (event) => {
      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch {
        return;
      }
      // A full state snapshot re-renders the library; other message types (live
      // Fog strokes) are the server relaying an ephemeral change that never enters
      // the persisted state — hand them straight to the caller.
      if (msg.type === 'state') onState?.(msg.state);
      else onMessage?.(msg);
    });

    ws.addEventListener('close', () => {
      onStatus?.('disconnected');
      if (!stopped) setTimeout(open, 1000); // auto-reconnect
    });

    // Let 'close' drive reconnection; swallow the error event itself.
    ws.addEventListener('error', () => ws.close());
  }

  open();

  return {
    // Send a change message to the server (the source of truth). Dropped
    // silently while disconnected — the next full snapshot on reconnect re-syncs
    // the window regardless, so the client never has to buffer or retry.
    send(message) {
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify(message));
      }
    },
    close() {
      stopped = true;
      ws?.close();
    },
  };
}
