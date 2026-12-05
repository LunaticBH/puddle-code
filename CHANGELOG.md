<!--
Rolling changelog for the NEXT release. Governance lives in CLAUDE.md §"Changelog discipline".
On publish: retitle [Unreleased] to [X.Y.Z] — date, archive a copy to
docs/changelogs/CHANGELOG-vX.Y.Z.md, then reset this file to this template.
Past releases: see docs/changelogs/.
-->

# Changelog

## [Unreleased]

### Daemon

#### Changed

- Check Puddle's private pipe and socket endpoints through one shared check, so Windows clients no longer inspect a named pipe as if it were a file. A Windows CLI whose host pipe is absent still falls back to inspecting an older host.
- Refuse huddle launch and recovery on Windows hosts with `huddle_runtime_unavailable` before anything is dispatched or connected to.

### Runtime

#### Added

- Runtime protocol 1.3: Windows clients make a runtime owner prove it can read the Puddle home before sending it the launch secret, and any holder of the launch secret can stop an owner gracefully with the new `shutdown` request, which waits for an owner that is still starting to finish starting. On Windows hosts its launch records and host paths take drive and UNC paths (`C:\repo`, `\\server\share\repo`), as do the shell's directory reports there, and other hosts keep the `/`-rooted rule.

#### Changed

- Rename a Windows home's pipes away from a squatter only after asking each served runtime pipe for its proof, instead of reading the process table.

#### Fixed

- Initialise runtime memory accounting and write runtime records on Windows hosts: atomic writers skip the directory flush Windows refuses, and the memory ledger's seal records the exact 64-bit NTFS file id (as a decimal string, since such ids exceed JavaScript's safe-integer range), so a replaced ledger at a nearby file id is still refused.
