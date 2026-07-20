# EmberForge Lite — UI look-and-feel prototype

> **⚠️ Throwaway.** This is a static, clickable look-and-feel reference for
> ticket [`01-ui-prototype-impeccable`](../issues/01-ui-prototype-impeccable.md).
> It is **not** wired to a server, has **no persistence**, and is **not shipped
> code**. Its job is to give every client-facing ticket a look and feel to adopt.
> The durable output is the token/layout spec in [`/DESIGN.md`](../../../DESIGN.md).

## What's here

| File | What it shows |
|---|---|
| `index.html` | **DM View** — Campaign/Scene library, the scene stage with all layers (map → overlay → grid → fog → measurement/ping → camera), the floating tool palette (camera, fog brush, measure, ping, overlays, grid), and a contextual inspector with per-tool controls. |
| `viewer.html` | **Viewer** — the control-free 16:9 output surface, cropped to exactly the Camera region. Grid / fog (solid black) / overlay layers, a shared measurement, a ping. Add `?state=reconnecting` to preview the reconnect state. |
| `styleguide.html` | The design system: palette, type scale, spacing, components, motion. |
| `styles.css` | Design tokens + reusable component styles (the part to lift into real code). |
| `app.css` | DM View layout (library / stage / inspector, tool rail, stage controls). |
| `prototype.js` | Just-enough clickable behaviour: tool switching, brush preview, live coords, pings, grid square↔hex. No data, no network. |
| `map.svg` | A self-contained example battlemap in Scene Space (1600×1000). |

## View it

Any static server from this folder, e.g.:

```bash
python3 -m http.server 8099
# then open http://localhost:8099/index.html  (Open Viewer button pops the Viewer)
```

## What it deliberately fakes

Everything. Scenes are hard-coded, the camera/fog/overlays don't read or write
disk, and the "Viewer live" indicator is decorative. The point is the *look*,
the *layout*, and the *interaction language* — not behaviour. Real behaviour
arrives in tickets 02+ against the domain core and sync seams.
