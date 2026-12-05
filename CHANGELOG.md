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
- Run every Windows terminal (in a runtime owner and in the daemon) through one ConPTY lifecycle: stopping a terminal ends what is attached to its console and nothing that left it (a `Start-Process` child, a detached process or a GUI programme run on), reports the exit within 4.5 s of a stop and 250 ms of a forced kill, never passes a signal to node-pty, and never re-applies a size the pseudoconsole already has. A Windows runtime owner refuses terminals when its ConPTY helper cannot start, records its live consoles, each until its teardown has ended, with its own identity in a private `pty-roots.json`, and does not report the executable-path title ConPTY gives every new console as a terminal title.

#### Fixed

- Initialise runtime memory accounting and write runtime records on Windows hosts: atomic writers skip the directory flush Windows refuses, and the memory ledger's seal records the exact 64-bit NTFS file id (as a decimal string, since such ids exceed JavaScript's safe-integer range), so a replaced ledger at a nearby file id is still refused.
