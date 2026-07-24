# build/ — packaging resources

`electron-builder` treats this directory as `buildResources` (see
`../electron-builder.yml`). It auto-detects icons here by fixed name, so the
artwork drops in with **zero config change** — just the files below.

## Icons

The three files are the EmberForge flame (the brand mark from the sibling
`emberforge` project) composited on the app's own dark-stone theme with an ember
forge glow — the same artwork at every size and format:

| File        | Platform | Format                         |
| ----------- | -------- | ------------------------------ |
| `icon.png`  | Linux    | PNG, 1024×1024                 |
| `icon.ico`  | Windows  | ICO, 16→256 PNG entries        |
| `icon.icns` | macOS    | ICNS, 16→1024 (retina) entries |

The runtime icon Electron loads for the window/dock lives at `electron/icon.png`
(a copy of `icon.png`), because `buildResources` is not packaged into the app —
`electron/**` is. `windows.js` (`APP_ICON`) points both BrowserWindows at it and
`main.js` stamps it onto the macOS dock in dev.

To regenerate all four from the source flame, re-run the generator recorded in
the icon-refresh change: it composites `../../emberforge/logos/…-1024x1024.png`
on the dark-stone plate, then emits the PNG (via `sharp`), the ICNS (via
`iconutil`), and the ICO (a hand-written PNG-entry container).
