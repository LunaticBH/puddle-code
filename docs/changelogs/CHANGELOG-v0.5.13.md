<!--
Rolling changelog for the NEXT release. Governance lives in CLAUDE.md §"Changelog discipline".
On publish: retitle [Unreleased] to [X.Y.Z] — date, archive a copy to
docs/changelogs/CHANGELOG-vX.Y.Z.md, then reset this file to this template.
Past releases: see docs/changelogs/.
-->

# Changelog

## [0.5.13] — 2026-12-18

### Frontend

#### Added

- Open embedded terminal file links with ⌘/Ctrl-click on their labels in the session terminal and Ripple, including files on SSH hosts.
- Configure per-agent defaults and additional per-account command flags in Settings → Accounts.

### Daemon

#### Added

- Store command flags per profile and account and apply them at agent launch and resume. Codex defaults to `--disable tui_workspace` so its terminal displays clickable file paths.

### Runtime

#### Added

- Forward configured arguments to interactive agent launches and headless provider turns.
