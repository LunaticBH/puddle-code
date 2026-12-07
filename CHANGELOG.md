<!--
Rolling changelog for the NEXT release. Governance lives in CLAUDE.md §"Changelog discipline".
On publish: retitle [Unreleased] to [X.Y.Z] — date, archive a copy to
docs/changelogs/CHANGELOG-vX.Y.Z.md, then reset this file to this template.
Past releases: see docs/changelogs/.
-->

# Changelog

## [Unreleased]

### Frontend

#### Changed

- Conserve SSH bandwidth with verified helper reuse, compressed helper and installer uploads and local tunnel health checks; allow faster JSON reads after measured high throughput.

#### Fixed

- Group identical WebSocket errors into a single notification.
- Fit terminal grids when a workspace divider drag ends so Codex and other terminal apps keep their screen stable while the divider moves.
- Open the browser on Windows through `rundll32 url.dll,FileProtocolHandler` instead of `cmd /c start`, so no console window flashes and a `&` in the URL is no longer cut off by cmd.exe; start the desktop's ssh and scp with a hidden console when it supplies its askpass helper (the terminal CLI keeps its own console for prompts); and start npm on Windows through its `npm.cmd` batch file, hidden, so `puddle upgrade cli` and `puddle remove cli` no longer fail there for want of a shell.

### Daemon

#### Added

- Run Windows session terminals, shell tabs and the home shell in PowerShell 7 (on `Path` or from the Microsoft Store), else Windows PowerShell 5.1, with Puddle's hook: directory reports, environment capture under a case-insensitive Windows denylist, and session history kept apart from the user's own through PSReadLine. Each runtime owner pins its own copy of the hook, and a pinned tree with a file missing or added is refused. A PowerShell host in ConstrainedLanguage mode (AppLocker or WDAC) is refused with a clear message before anything starts (a language check that could not run is retried once, so sessions resuming together at boot are not all refused by one slow PowerShell start), and command terminals stay unavailable on Windows hosts for now, refused without leaving a session behind.

- Give a Windows daemon its own agent search path: `config.json`'s `agentPath` is read `;`-separated there with `~` and `%VAR%` expanded (an entry that does not expand to a drive or UNC path, as with an empty `USERPROFILE`, is skipped), compared case-insensitively with the existing `Path`, and an absent value (or the POSIX default an older build wrote) means `~\.local\bin`, `%APPDATA%\npm`, `%LOCALAPPDATA%\pnpm`, `~\.bun\bin`, `~\scoop\shims` and WinGet's `Links` directory.

- Run Claude Code's hooks, turn hooks and status line, and Gemini CLI's hooks, on Windows hosts: the account-wide dispatchers have Node twins (`puddle-hooks-v1.mjs`, `puddle-claude-hooks-v2.mjs`) that select the runtime owner's pinned helper and Node exactly as the POSIX ones do, Claude hooks use Claude's exec form with no shell, and the status line and Gemini hooks are one command that cmd.exe, Windows PowerShell and Git Bash run alike (encoded for Windows PowerShell when a path holds characters a shell would interpret). Hook entries and status lines that the earlier Windows port or earlier builds wrote are recognised and replaced, and boot refreshes the Node named in existing Claude turn hooks so a collected release does not break them; POSIX account files are unchanged.

- Run Claude Code sessions in Windows runtime owners: a new or resumed conversation is found from the `C:\…` working directory Claude records however the worktree path is spelt, and resuming a conversation that a live Claude background job still owns is refused on Windows hosts with `spawn_failed` and the reason (attaching a job needs Claude's supervisor transport, not yet verified there), while a finished job's conversation resumes as an ordinary transcript, including when Windows has since given the job's last process id to an unrelated process (told apart by its creation time).

- Run Codex sessions in Windows runtime owners. The lifecycle app-server starts hidden from the resolved CLI (an npm `codex.cmd` runs as `node.exe codex.js`), and its stop ends the server's own console and what is attached to it, forced by handle after 1.5 s, before the runtime gives up the conversation (without the ConPTY helper, npm's launcher has its native server ended by pid while it runs, and a native `codex.exe` ends alone). Conversations are found from Codex's thread index and rollouts however the worktree path is spelt. Codex forks and fresh chats stay in the main terminal on Windows hosts, where the detached fork viewer is not available.

- Find Gemini CLI and OpenCode conversations on Windows hosts (neither CLI has yet been run there, and OpenCode on Windows is not supported until a signed-in run shows its `auth.json` under the account's own `XDG_DATA_HOME`): Gemini chats are found through its `projects.json` key for the worktree however Windows spells it (Gemini lower-cases those keys there; an exact key still wins, and when several spellings name different projects only the lower-cased key is taken, else none), OpenCode's JSON session store is read on Windows at all (each file name was taken by splitting the path on `/`, so no session was ever found) and its sessions match the worktree however the directory is spelt, and OpenCode headless turns get the same natively joined XDG roots as interactive sessions instead of mixed `C:\…/data` paths.

- Share conversations between a profile's accounts on Windows hosts through directory junctions, which need no Developer Mode or elevation (directory symlinks failed there with EPERM): a store dir is replaced only once its junction exists under a staging name beside it, so a volume that cannot hold one leaves the dir in place with sharing off for it and the reason logged, a junction refused while something briefly holds the parent (EBUSY, EPERM, EACCES) is retried on a later pass, a dir a live agent holds a file open in is put back and adopted on a later pass, boot removes a staged junction a crash left behind, and nothing is ever copied.

- Refuse, on Windows hosts, an interactive agent's first prompt that cannot fit on a command line with `400 prompt_too_long` (application 28.37) before any worktree or session exists: the prompt is measured after the onboarding preamble or concurrency note it may get, as quoted, against 24,000 characters, since Windows caps a command line at 32,767. A Windows hand-off composes its briefing to fit that budget, keeping the latest turns and the first 4,000 characters of each git section, and POSIX hand-offs are unchanged.

#### Changed

- Resolve agent CLIs on Windows hosts through PATHEXT (`claude.exe`, an npm `codex.cmd`) from absolute `Path` entries only, never the working directory, and run their sign-in checks, version probes, `claude -p /usage`, `opencode export` and Claude's job inspection hidden, with npm shims started as `node <script>` and a cold start given ten seconds; a probe that exceeds its time or output bound ends the CLI's whole process tree, not just the launcher. Settings → Sessions says the agent search path is `;`-separated on Windows hosts. A runtime owner on Windows merges an agent's environment case-insensitively, so a captured `Path` and a launch `PATH` never both reach the agent.
- Check Puddle's private pipe and socket endpoints through one shared check, so Windows clients no longer inspect a named pipe as if it were a file. A Windows CLI whose host pipe is absent still falls back to inspecting an older host.
- Refuse huddle launch and recovery on Windows hosts with `huddle_runtime_unavailable` before anything is dispatched or connected to.
- Store a terminal's worktree-relative directory with `/` separators on every host, so a Windows terminal reports `nested/deep` as other hosts do.
- Keep the Windows daemon and runtime owners from running a programme found in the current directory when a name reaches spawn unresolved. Terminals and LaTeX or code compile commands restore the search for the programmes users run in them; host-management commands keep it off.
- Stop Windows compile commands and notebook kernels by ending their own hidden console, one stop at a time per command or bridge: what is attached to that console ends, including what a `cmd /c start /b` left there, and what left it (a `start` or `Start-Process` child, a detached process, a GUI programme) runs on, as a POSIX process group spares what `setsid` moved out. Without the ConPTY helper the creation-time-checked process tree ends instead, never a GUI programme. The daemon's shutdown waits for these stops, on Windows alongside its terminals' teardown within one bound.
- Recognise a Windows terminal's foreground agent and attribute its listening ports from the Windows process table and `netstat -ano` instead of `ps`, `lsof` and `ss`: every creation-consistent descendant of the terminal's root counts, a recycled pid is never taken for the root or an agent, listeners are found by address rather than the localised state column, and the proxy dials `::1` for a port that listens on IPv6 loopback alone.

#### Fixed

- Keep terminal input, resizing and attachment available during scheduled release cleanup.
- Start every agent CLI probe and spawn, compile command, puddlang runner and huddle fixture run hidden on Windows hosts, and every git call hidden whenever the daemon has no console of its own (a daemon with one lets git share it, which opens no window and saves a console host per call), so a daemon without a console (started by a service, a scheduled task or the desktop) no longer opens a console window for each one. A lint check (`scripts/check-windows-hide.mjs`) refuses a new child process that does not set `windowsHide: true` unless a marker comment gives the reason (POSIX only, a GUI programme that must stay visible, or a deliberately computed value); one marker exempts one call.

### Runtime

#### Added

- Runtime protocol 1.3: Windows clients make a runtime owner prove it can read the Puddle home before sending it the launch secret, and any holder of the launch secret can stop an owner gracefully with the new `shutdown` request, which waits for an owner that is still starting to finish starting. On Windows hosts its launch records and host paths take drive and UNC paths (`C:\repo`, `\\server\share\repo`), as do the shell's directory reports there, and other hosts keep the `/`-rooted rule.
- Give Windows hosts a kernel boot identity, derived from the installation's `MachineGuid` and the memory manager's `BootId`, so a Windows runtime owner without a service manager is fenced by boot like a Linux or macOS one, and record the owner supervision kind `windows` (runtime protocol 1.3) for owners the Windows supervisor will parent.
- Refuse to start a Windows runtime owner without a service manager inside a job that ends it with its launcher (a job that kills on close, or one the ConPTY helper cannot show is safe), in place of the POSIX process-group check, and find a Windows runtime release's `bin\node.exe`.
- End what a dead Windows runtime owner left on its consoles before the daemon retires it: a process that ignores the console close and the console host are ended from the owner's `pty-roots.json`, never a GUI programme, a `Start-Process` child or a detached process, and only once the recorded owner (its pid and creation time) no longer runs; a record from an earlier boot is dropped without ending anything, and one the reap must keep (the ConPTY helper unavailable or silent part way) holds the runtime's retirement for up to ten minutes so it is retried.
- Add the resident Windows supervisor core (`windows-supervisor.js --home <home>`), not yet started by anything: one per home on its private, proof-checked `supervisor` pipe (its own contract version 1), it starts each dispatched `windows` runtime owner once as a detached hidden child that outlives the supervisor, never restarts one, stops one with the runtime `shutdown` request and ends it by handle after 20 s, ends what an exited owner left on its consoles, re-adopts live owners after its own restart by their recorded pid, creation time and command line, and refuses to start owners while it runs in a job that would end them with it.
- Launch Windows runtime owners through upstream's launcher: a proven resident supervisor (not in a job that would end its owners, not stopping) gives the `windows` lifetime, whose launch is recorded before one `start-runtime` (answered once the supervisor's one-at-a-time launch queue reaches it, so the daemon waits up to 60 s rather than reporting an accepted, queued start as unconfirmed) and removed only once that supervisor has stopped the owner, reaped its consoles and no longer lists it; with no supervisor pipe the daemon starts a `host_session` owner through WMI (`Win32_Process.Create`), outside the daemon's own jobs, and a WMI refusal refuses the launch. A foreign, silent or contained supervisor makes the lifetime unavailable instead of being routed around.

- Run headless agent turns (Claude `-p`, Codex `exec`, Gemini CLI and OpenCode headless, and puddlang's scripted turns) in Windows runtime owners: the owner and its terminal driver talk over a random named pipe that admits only a connection whose first line carries a per-launch token from the driver's environment (never its argv), the CLI is resolved on the driver's `Path` before anything is sent and runs hidden in a console of its own, and cancelling, an owner stop or a driver that ends has the owner end that console with its ConPTY helper (the CLI and what it left there, never what left it, a GUI programme or a detached child). A cancelled turn's exit is held back, and no further turn is admitted, until that stop has run; an owner stop that arrives before the driver has reported its CLI waits up to a second for that report; and a stop that cannot be carried out admits no further turn in the session rather than ending the process tree.

#### Changed

- Rename a Windows home's pipes away from a squatter only after asking each served runtime pipe for its proof, instead of reading the process table.
- Run every Windows terminal (in a runtime owner and in the daemon) through one ConPTY lifecycle: stopping a terminal ends what is attached to its console and nothing that left it (a `Start-Process` child, a detached process or a GUI programme run on), reports the exit within 4.5 s of a stop and 250 ms of a forced kill, never passes a signal to node-pty, and never re-applies a size the pseudoconsole already has. A Windows runtime owner refuses terminals when its ConPTY helper cannot start, records its live consoles, each until its teardown has ended, with its own identity in a private `pty-roots.json`, and does not report the executable-path title ConPTY gives every new console as a terminal title.

#### Fixed

- Refuse a junction or symbolic link at a Windows host claim or memory ledger file, including one put there between the check and the open, by requiring the opened file to be the one observed.
- Initialise runtime memory accounting and write runtime records on Windows hosts: atomic writers skip the directory flush Windows refuses, and the memory ledger's seal records the exact 64-bit NTFS file id (as a decimal string, since such ids exceed JavaScript's safe-integer range), so a replaced ledger at a nearby file id is still refused.
- Retire an ended Windows runtime owner: flushing its retirement fence opened the file read-only, which Windows refuses with EPERM, so the stopped owner's binding never left `running` and every stop of it ended `runtime_stop_unconfirmed`.
- Let a Windows runtime owner exit once its agent or shell exits by itself: node-pty's output thread, which only a stop disposed of, kept the finished owner running. It now goes once the console's output has drained, which also stops the daemon keeping one such thread for every terminal that ended on its own.
- Start huddle workers hidden from a Windows runtime owner, which has no visible console, so a worker no longer opens a console window of its own.
