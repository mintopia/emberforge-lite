# build/ — packaging resources

`electron-builder` treats this directory as `buildResources` (see
`../electron-builder.yml`). It auto-detects icons here by fixed name, so real
artwork drops in later with **zero config change** — just overwrite the files.

## Icons (placeholders)

The three icon files are **placeholders**: valid, decodable, solid ember-orange
images synthesized programmatically, at the minimum dimensions electron-builder
accepts. Replace each with real artwork of the same name and format:

| File        | Platform | Format / min size            |
| ----------- | -------- | ---------------------------- |
| `icon.png`  | Linux    | PNG, 512×512 (current)       |
| `icon.ico`  | Windows  | ICO containing a 256×256 PNG |
| `icon.icns` | macOS    | ICNS containing a 256×256 PNG|

To regenerate the placeholders from scratch, re-run the icon-synthesis snippet
recorded in the #76 implementation (a small Node script that hand-writes a valid
PNG, wraps it in a single-entry ICO, and wraps it in a single-entry ICNS).
