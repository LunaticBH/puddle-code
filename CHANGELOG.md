<!--
Rolling changelog for the NEXT release. Governance lives in CLAUDE.md §"Changelog discipline".
On publish: retitle [Unreleased] to [X.Y.Z] — date, archive a copy to
docs/changelogs/CHANGELOG-vX.Y.Z.md, then reset this file to this template.
Past releases: see docs/changelogs/.
-->

# Changelog

## [Unreleased]

### Frontend

#### Fixed

- Use Ctrl in place of ⌘ for default shortcuts in browsers and desktop windows on Windows, where the Windows key's combinations never reach the page, while a focused terminal keeps plain Ctrl+letter keys.
- Show shortcut labels in Windows notation (`Ctrl+Alt+W`, `Win` for the Windows key) on Windows, including the file menu's Cut, Copy, Copy Path and Delete hints, and never fire a shortcut for an AltGr character there; Linux and macOS are unchanged.
