<!--
Rolling changelog for the NEXT release. Governance lives in CLAUDE.md §"Changelog discipline".
On publish: retitle [Unreleased] to [X.Y.Z] — date, archive a copy to
docs/changelogs/CHANGELOG-vX.Y.Z.md, then reset this file to this template.
Past releases: see docs/changelogs/.
-->

# Changelog

## [0.5.12] — 2026-12-08

### Frontend

#### Changed

- Conserve SSH bandwidth with verified helper reuse, compressed helper and installer uploads and local tunnel health checks; allow faster JSON reads after measured high throughput.

#### Fixed

- Group identical WebSocket errors into a single notification.
- Fit terminal grids when a workspace divider drag ends so Codex and other terminal apps keep their screen stable while the divider moves.

### Daemon

#### Fixed

- Keep terminal input, resizing and attachment available during scheduled release cleanup.
