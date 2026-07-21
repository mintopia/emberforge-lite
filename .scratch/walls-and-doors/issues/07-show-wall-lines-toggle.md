# 07 — "Show wall lines" toggle: declutter the DM View

Type: task
Status: ready-for-agent

A finished dungeon carries a lot of orange chrome. One local toggle hides
every wall and door line so the DM sees the map as atmosphere — while the
walls keep blocking light exactly as before.

- A view-local, **never-synced, never-persisted-in-the-Scene** DM View
  toggle (the darkness-preview ☾ statusbar toggle is the precedent): off
  hides all Wall and Door chrome — lines, markers, grips.
- Behaviour is untouched: occlusion, hit-testing via list rows, and the
  Viewer (which never showed walls anyway) are all indifferent to it.
- **The Wall and Door tools force lines back on while active** — editing
  invisible geometry is a trap; leaving the tool restores the DM's choice.
- Stage hit-testing while hidden: wall/door lines must not swallow clicks
  meant for objects under them.

Blocked by: 03 — Wall tool; 05 — Door Object and tool.

Done when:

- [ ] Toggle off: no wall/door chrome anywhere in the DM View; lighting
      unchanged; Viewer unchanged
- [ ] Activating the Wall or Door tool shows lines regardless; deactivating
      restores the toggle's state
- [ ] Hidden lines don't intercept stage clicks; toggle state survives a
      re-render but not a reload, and never crosses the WebSocket
