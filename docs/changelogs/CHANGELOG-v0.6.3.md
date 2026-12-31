<!--
Rolling changelog for the NEXT release. Governance lives in CLAUDE.md §"Changelog discipline".
On publish: retitle [Unreleased] to [X.Y.Z] — date, archive a copy to
docs/changelogs/CHANGELOG-vX.Y.Z.md, then reset this file to this template.
Past releases: see docs/changelogs/.
-->

# Changelog

## [0.6.3] — 2026-12-26

### Frontend

#### Added

- Add Capra Ibex to Life, as a front-facing geometric portrait with sweeping ridged horns and an accent-tinted palette.
- Add Alpine Marmot to Life, with a marmot on a granite ledge above an accent-tinted alpine valley.
- Add the Man O' War host wallpaper with a translucent sail riding a swell and tentacles trailing into accent-tinted water. The deep ocean is slightly brighter in light mode.
- Group the background picker into Abstract, Places, Life and Custom, with scrollable rows, expandable grids and a library for uploaded images and their crops.

#### Changed

- Place search and selection controls inside the Sessions island.
- Order and date sessions by their last recorded prompt.
- Show low-storage warnings as expandable notifications.
- Remind users about a staged desktop update 24 hours after its last offer, or when the app restarts.

#### Fixed

- Hide the raw terminal text beneath rendered maths on mobile web.
- Clear the recovered draft copy after saving a draft to a worktree.

### Daemon

#### Added

- Record the time of explicit launch prompts and interactive terminal submissions for session ordering.
