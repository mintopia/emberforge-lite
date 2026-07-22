# 07 — "Show wall lines" toggle: declutter the DM View

Type: task
Status: resolved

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

- [x] Toggle off: no wall/door chrome anywhere in the DM View; lighting
      unchanged; Viewer unchanged
- [x] Activating the Wall or Door tool shows lines regardless; deactivating
      restores the toggle's state
- [x] Hidden lines don't intercept stage clicks; toggle state survives a
      re-render but not a reload, and never crosses the WebSocket

## Answer

A `▤ Walls` status-bar toggle beside Work light (the darkness-preview ☾
precedent): view-local `wallLines` flag, never persisted or synced —
flipping it only re-renders the stage. `wallLinesShown()` is the one
arbiter (`wallLines || isWallTool() || isDoorTool()`): the Wall and Door
tools force lines on while active, and leaving the tool restores the
choice. Off puts `no-wall-lines` on the scene canvas and one CSS rule hides
`.wall-layer` + `.wall-grips` — `display:none`, so the fat hit strokes drop
out of hit-testing and hidden lines can't swallow clicks meant for Objects
beneath. Occlusion is untouched (no lighting code in the path at all); the
Viewer never rendered wall chrome to begin with. The button hides on Scenes
with no Wall/Door (the ☾ rule) and rests disabled while a tool forces lines
— pressing it then would appear to do nothing.

Verified against the :4599 sandbox with playwright-cli: toggle off →
layer `display:none`, `elementFromPoint` over a wall line lands on the
chrome beneath; `W`/`E` force lines back (button disabled), `V` restores
the off state; console clean throughout.
