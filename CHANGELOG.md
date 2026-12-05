<!--
Rolling changelog for the NEXT release. Governance lives in CLAUDE.md §"Changelog discipline".
On publish: retitle [Unreleased] to [X.Y.Z] — date, archive a copy to
docs/changelogs/CHANGELOG-vX.Y.Z.md, then reset this file to this template.
Past releases: see docs/changelogs/.
-->

# Changelog

## [Unreleased]

### Daemon

#### Fixed

- Refuse a duplicate account label before touching the filesystem, so the 409 no longer deletes (or, on import, overwrites) the existing account's config directory, and give an account created under a renamed account's old label its own directory instead of sharing that account's login and settings.
- Write each Claude account's `settings.json` atomically, rerun the change when another writer got there first, and never follow a symlinked `settings.json` out of the account folder.
- Import a Claude config directory whose `settings.json` is a symlink (for example into a dotfiles repository) by writing a regular copy into the account folder, and repair accounts imported earlier the same way at startup.
- Keep refreshing an account's login state at startup when preparing its config directory fails, and log the failure.

### Runtime

#### Fixed

- Keep the user's settings when installing Claude turn hooks at launch: a missing `hooks` key or `settings.json` no longer fails the launch, and the file is replaced atomically.
- Keep the original Codex terminal and its shells in place when `/fork` opens a writable copy in another tab, and keep side chats inside Codex.
- Open Codex `/new` and `/clear` in a fresh tab while keeping the original conversation writable in its terminal with its shells.
