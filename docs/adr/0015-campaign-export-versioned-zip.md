# Campaign Export is a versioned zip; import matches by name, never by id

A Campaign Export is a standard zip named `<CampaignName>.emberforge.zip`:
`campaign.json` at the root — the campaign's `library.json` subtree wrapped
in a small envelope (format version, app name, export date) — and
`scenes/<sceneId>/` folders holding the scene's images exactly as stored
under `data/campaigns/`. Import always mints fresh UUIDs for the campaign,
its scenes, and every object; an incoming campaign is recognised as "the
same" as an existing one only by case-insensitive name match, at which point
the DM chooses Keep Both or Replace. Import is all-or-nothing: version
check, structural validation, every referenced asset present, sanitised
paths — any failure changes nothing.

Why: the format is the one decision that hardens the moment exports exist
outside this machine, so it carries a version field from day one and reuses
the on-disk layout rather than inventing one — export is close to a folder
copy, import close to the existing `copyScene` path. Zip over the rejected
alternative (a single JSON with base64-embedded images) because campaigns
are image-heavy: base64 bloats by a third, forces whole-campaign buffers on
both ends, and the result can't be opened or inspected by the DM; a zip
double-clicks open anywhere, at the cost of the project's second dependency
(after `ws`). Name-match over id-match because UUIDs cannot survive the
round trip — fresh ids on every import are what make "import twice = two
campaigns" and Replace-after-full-landing safe — so the exported ids are
provenance, not identity.

Consequences: the envelope version must be bumped whenever the scene schema
changes shape, and import must refuse (with a clear error) versions it
doesn't know; renaming a campaign on either side silently breaks the
"same campaign" link, which is accepted — name is the DM-visible identity;
and because Explored history lives in each scene's `fog.png`, it travels in
every export — a DM sharing a campaign shares their table's exploration
unless they repaint first.
