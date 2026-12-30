<!--
Rolling changelog for the NEXT release. Governance lives in CLAUDE.md §"Changelog discipline".
On publish: retitle [Unreleased] to [X.Y.Z] — date, archive a copy to
docs/changelogs/CHANGELOG-vX.Y.Z.md, then reset this file to this template.
Past releases: see docs/changelogs/.
-->

# Changelog

## [0.6.4] — 2026-12-29

### Frontend

#### Added

- Set a window-local font size for individual files from the Editor settings menu.
- Detect indentation from file contents and use the global tab size when a width cannot be inferred.

#### Changed

- Show the current terminal and sessions first on slow SSH connections, fetch older scrollback on demand, and let sidebar and media transfers adapt as the link speeds up or slows down.
- Prefetch older terminal lines during fast scrolling and preview recently visited fullscreen rows while waiting for SSH.
- Pace terminal redraws using SSH delivery feedback and transfer only changed regions of repeated screens.
- Resume recently visited SSH terminals from their last parsed screen after tab switches and brief disconnects.
- Combine project startup reads and compact SSH session lists, leaving native conversation details on demand.
- Refresh active SSH worktrees on filesystem changes and reuse recent sidebar data when switching workspaces.
- Show optional thumbnails of large images, videos and PDFs while SSH transfers finish.
- Isolate bulk SSH transfers and forwarded apps from terminal traffic when a second noninteractive connection is available.

#### Fixed

- Respect terminal history clears during SSH reconnection and restore shared terminals at the current viewer’s size.
- Recognise more Unicode and stacked maths in terminal output, and make inline formulas easier to read.
- Preserve terminal background colours beneath rendered maths.
- Keep wrapped list items together in Ripple and preserve line breaks in code and spatial equations.
- Show and sort by the session’s creation date when prompt history is unavailable.

### Host

#### Fixed

- Recover eligible agent and terminal sessions after a verified host reboot, including runtimes that exited cleanly during shutdown.
- Recover missing prompt times from supported native conversation transcripts.
