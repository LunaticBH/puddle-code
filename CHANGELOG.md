<!--
Rolling changelog for the NEXT release. Governance lives in CLAUDE.md §"Changelog discipline".
On publish: retitle [Unreleased] to [X.Y.Z] — date, archive a copy to
docs/changelogs/CHANGELOG-vX.Y.Z.md, then reset this file to this template.
Past releases: see docs/changelogs/.
-->

# Changelog

## [Unreleased]

### Runtime

#### Fixed

- Keep the original Codex terminal and its shells in place when `/fork` opens a writable copy in another tab, and keep side chats inside Codex.
- Open Codex `/new` and `/clear` in a fresh tab while keeping the original conversation writable in its terminal with its shells.
