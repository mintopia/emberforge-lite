# Local server with on-disk storage

EmberForge Lite runs as a small web server on the DM's laptop that serves the single-page app and owns persistence. Scenes are stored as JSON and images and fog masks as plain files on disk (e.g. one folder per scene) — no accounts, no cloud, no external database.

Chosen so scene data is hand-editable, easy to back up, and easy to share as folders, and so large images aren't trapped in opaque browser storage or a storage quota. The trade-off: the DM must start the server process each session and have its runtime available, rather than just opening an HTML file. A pure static SPA storing everything in IndexedDB was the rejected alternative — zero-install, but images live in opaque browser storage that's awkward to back up or edit.
