# 01 — UI look-and-feel prototype (impeccable)

**What to build:** A throwaway, static clickable prototype that establishes EmberForge Lite's visual language and the layouts of both the DM View and the Viewer, so every client-facing ticket has a look and feel to adopt. Explore it with the `impeccable` skill: overall chrome, palette, typography, spacing, iconography, the tool palette, and the on-canvas controls (Camera frame handles, fog brush size, measurement shapes, ping), plus the deliberately control-free Viewer. Not wired to the server or real data — its output is a reference other tickets reuse, not shipped code.

**Blocked by:** None — can start immediately.

**Status:** done

- [x] DM View mockup shows the Campaign/Scene library, the scene stage, a tool palette (camera, fog brush, measurement shapes, ping), and per-tool controls (brush size, DM-only/shared toggle).
- [x] Viewer mockup shows a control-free 16:9 framed region filling the screen, with grid / fog / overlay layers represented.
- [x] A documented palette, typography scale, spacing system, and motion/interaction language the real UI can reuse.
- [x] Prototype is clearly marked throwaway — static, no server, no persistence.

## Comments

Built with the `impeccable` skill. Deliverables:
- `/.scratch/emberforge-lite-v1/prototype/` — throwaway clickable prototype: `index.html` (DM View), `viewer.html` (Viewer, cropped to the exact Camera region), `styleguide.html`, `styles.css` (tokens), `app.css`, `prototype.js`, `map.svg`, `README.md`.
- `/DESIGN.md` — durable design system (palette, type, spacing, motion, layout conventions) for the client-facing tickets to adopt.

Design register is a dark forge-lit control surface: ember (`oklch(0.72 0.165 47)`) carries the brand; azure (`oklch(0.78 0.125 225)`) is a semantic signal for "live / shared to the Viewer", matching the spec's DM-only vs shared distinction. Verified visually via headless-Chrome screenshots of both views + the styleguide. No automated tests: this is a static visual reference with no behaviour to assert (the `node --test` seams begin at ticket 02).
