<!--
Rolling changelog for the NEXT release. Governance lives in CLAUDE.md §"Changelog discipline".
On publish: retitle [Unreleased] to [X.Y.Z] — date, archive a copy to
docs/changelogs/CHANGELOG-vX.Y.Z.md, then reset this file to this template.
Past releases: see docs/changelogs/.
-->

# Changelog

## [Unreleased]

### Frontend

#### Added

- Set a window-local font size for individual files from the Editor settings menu.
- Detect indentation from file contents and use the global tab size when a width cannot be inferred.

#### Fixed

- Recognise more Unicode and stacked maths in terminal output, and make inline formulas easier to read.
- Preserve terminal background colours beneath rendered maths.
- Keep wrapped list items together in Ripple and preserve line breaks in code and spatial equations.
