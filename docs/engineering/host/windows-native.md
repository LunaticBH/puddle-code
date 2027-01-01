# Native Windows support

> **Carried over from the fork.** This is the original port's design record, taken from
> `docs/windows.md` on `fork/windows-port` with only its whitespace reformatted, because the code
> comments on this branch cite its numbered decisions. In places it describes the fork's model, in
> which the daemon owns the terminals. On `windows-native` only the decisions implemented by stages
> that have landed are in force, and where a stage changed one, the acceptance record says so. The
> rebuild plan is [docs/roadmap/windows-native.md](../../roadmap/windows-native.md), and what is built and
> verified is recorded in [docs/acceptance/windows-native.md](../../acceptance/host/windows-native.md). The
> status report linked below exists only on the fork's ref.

Puddle runs natively on Windows 10 1809+ and Windows 11, x64 and arm64: the daemon (`puddled`)
hosts agents on a Windows machine, reached through `puddle launch` locally or `puddle launch
user@host` over the machine's OpenSSH server; the CLI works on Windows locally and as an SSH client;
and the desktop app ships as a per-user installer. This document records the design decisions of the
port; SPEC.md §10 "Windows hosts" describes the resulting behaviour. Linux and macOS behaviour is
unchanged: every Windows path is selected by `platform === 'win32'`.

**PowerShell is the only Windows automation and shell layer.** Puddle never uses Git Bash, MSYS or
WSL on a Windows host. It drives Windows through PowerShell (Windows PowerShell 5.1 is part of every
supported release) and through native system tools (`tar.exe`, `curl.exe`, `taskkill.exe`,
`icacls.exe`, `reg.exe`); `cmd.exe` appears only where Windows itself needs it for batch files.

What has not been verified or released yet is listed in
[the Windows acceptance record](../../acceptance/host/windows-native.md).

## Support matrix

| Area                                    | Windows status                                                                                 |
| --------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Local host (`puddle launch` on Windows) | Supported                                                                                      |
| SSH to a Windows host                   | Supported through the host's OpenSSH server, whatever its default shell (key auth recommended) |
| CLI as an SSH client                    | Supported (Windows OpenSSH has no ControlMaster: use key auth)                                 |
| Session shells                          | PowerShell 7, else Windows PowerShell 5.1                                                      |
| Daemon autostart and crash restart      | Supported: a per-user logon task starts a resident supervisor                                  |
| Remote access connector                 | Supported locally and over SSH; the supervisor runs it                                         |
| Shut down Puddle                        | Local host only (application 28.74+), refused over SSH                                         |
| Desktop app                             | Supported (NSIS per-user installers, x64 and arm64)                                            |
| Standalone CLI installer                | `install.ps1`                                                                                  |
| Architectures                           | Native x64 and arm64 assets, chosen by the operating system's architecture                     |
| Code signing                            | Authenticode when the release repository configures it; otherwise unsigned                     |

## Requirements on a Windows host

- Git for Windows 2.26 or newer (`git.exe` on `PATH`); its Bash is never used. Enable long paths
  for deep worktrees: `git config --global core.longpaths true` and the `LongPathsEnabled` policy.
- PowerShell 5.1 (built in) or PowerShell 7: session terminals, process inspection, Task Scheduler,
  `Get-Acl` and SSH host operations all run through it. Sessions in ConstrainedLanguage mode
  (AppLocker/WDAC) are refused with a clear message.
- For SSH: the OpenSSH server (`Add-WindowsCapability -Online -Name OpenSSH.Server~~~~0.0.1.0`).
- Tools installed outside the user profile and `%ProgramFiles%` (MSYS2 compilers, Strawberry Perl,
  Chocolatey, `C:\texlive`, all-user Conda) must be on `PATH`.
- Agent CLIs on `PATH` (Claude Code's native installer, or npm global installs).
- Run Puddle as your normal user. An administrator's SSH session is elevated; Puddle warns when a
  daemon it starts would run elevated.

## Decisions

1. **POSIX invariance.** Install scripts, shell hook templates, environment denylists and every
   command sent to a POSIX host stay byte-for-byte identical; `test/transport/posix-invariance`
   pins the SSH commands. Windows code lives behind `win32` checks, with an injectable `platform`
   parameter so both branches are tested on any OS. The one change a POSIX host can observe: when
   `ssh host true` fails with a status other than 255, the client sends one PowerShell probe before
   failing as before (decision 19).
2. **Home.** `%USERPROFILE%\.puddle` (`PUDDLE_HOME` still overrides). The profile's inherited ACL is
   owner-only, so a home inside it is used as found. A home Puddle creates receives a protected DACL
   for the owner, SYSTEM and Administrators via `icacls`; inside the profile this is best effort and
   warned on failure. Anywhere else (a `PUDDLE_HOME` such as `D:\puddle`), Puddle reads the home's
   owner and DACL as SDDL through `Get-Acl` once per process, and the check fails closed: a home
   another account owns is refused, one that grants any other principal access receives the
   protected DACL, and one holding entries another account could have placed there is refused.
   Clients initialise the home before their first write to it. Reparse points (symlinks and
   junctions) are refused as the home.
3. **IPC.** Unix sockets become named pipes through `ipcPath`. Any local user can list
   `\\.\pipe\`, so a pipe's name protects nothing by itself: each name is `puddle-` followed by an
   HMAC-SHA256, under the home's private `<home>\ipc-key`, of the canonical home path
   (`realpath.native`, upper-case drive letter), the scope and `<home>\ipc-nonce`. Windows clients
   send a random `challenge` and believe a reply only when its `proof` is an HMAC under `ipc-key`:
   the daemon's control channel (`open`, `shutdown`), the supervisor's pipe, and the connector's
   pipes (an optional first `{t:'challenge'}` answered `{t:'proven'}`) all prove themselves, and
   the daemon's notifications and the CLI's administrative requests wait for that proof. A server
   without it counts as absent; when the daemon's, the supervisor's or a connector pipe is held by
   such a server, the installer rotates the nonce under its lock, renaming every pipe of the home. Endpoint checks never open a pipe as a client. Headless agent turns use a
   per-launch pipe whose driver must present a per-launch token as its first line, the token
   reaching the driver in its environment and never its argv (Node gives every pipe a DACL that
   lets anyone open it for reading, so nothing is written to a connection before that). The
   desktop's SSH askpass bridge uses a token in a private file.
4. **No shell for local host operations.** `LocalTransport.exec` refuses on Windows. Host
   operations go through `windowsOps(transport)` (`lib/host/windows/ops.ts`): in process for this
   machine, through the host helper for an SSH host (decision 19). A background cockpit for an SSH
   host requires prompt-free authentication (`ssh -o BatchMode=yes`); otherwise use `--foreground`.
5. **Daemon installation.** `puddle install daemon[@V]` on a Windows machine runs
   `installation/windows/install.ts` in process. It refuses a fork-era home, a recorded removal and
   an unsafe marker before taking the install lock, and checks them again under it. It downloads
   `puddled-v<V>-win32-<arch>.zip` for the machine's architecture and `SHA256SUMS` (honouring
   `HTTPS_PROXY`) into a private staging directory under `cache\install`, or copies a `--tarball`
   zip there, checked against `<zip>.sha256` when present and recorded as unchecked otherwise. It
   extracts with `%SystemRoot%\System32\tar.exe` (stripping the top-level folder, and run in the
   home with ASCII paths relative to it, because tar.exe reads its arguments in the ANSI code
   page), requires `bin\node.exe`'s PE machine to match, and moves the tree to a fresh
   `bin\versions\<V>~<generation>`. It smoke-tests `puddled --version` (and `puddler` when the home
   has no runtime yet) with that tree's own `node.exe`, writes the stage receipt, selects
   `bin\runtime-current` (only when absent) and then `bin\current` through junctions, registers
   the logon task and writes the marker last. When the release's manifest keeps an older runtime
   (a format 2 release that skipped it), that runtime release's own zip and `SHA256SUMS` are
   downloaded under the same lock into their own generation, which becomes `bin\runtime-current`,
   as `bootstrap.ts` installs that runtime first on POSIX hosts. A local `--tarball` of such a
   release is refused, since it holds only its own release. A generation no selector names is
   removed when the install fails. A selected generation of the same release whose smoke passes is
   reused before anything is downloaded, and `puddle install daemon` finishes an installation
   whose marker is missing (cut short after `bin\current`) instead of calling it installed.
   Downloads are bounded (30 minutes in all, 60 s without data). A `--tarball` is copied to a fixed
   ASCII name for tar.exe, so its own name may be any. A
   running daemon of the requested release is left running, and one of another release refuses the
   install: `puddle upgrade daemon` moves it (see Upgrades below). A server on the home's host pipe
   whose reply carries no proof or a wrong one gets the nonce rotated away from it, only while the
   install lock is held (a reply with the right proof is the home's daemon whatever its other
   fields), and a pipe that stays silent refuses the install. A foreign holder found after the
   lock is released refuses the start rather than rotating. After the lock is released the daemon is started once through the selected
   release's `--start-daemon`, and its proof is awaited without a retry. Installing a runtime alone,
   a URL archive and staged updates are refused on Windows hosts. Release names come from
   `installation/releases.ts`.
6. **Supervision.** One root-folder scheduled task per home, `Puddle <first 16 hex of an
HMAC-SHA256, under the home's private ipc-key, of the lower-cased canonical home>` (keyed as the
   pipe names are, so another account cannot predict the name and register it first), registered
   idempotently by install, upgrade and launch through the ScheduledTasks cmdlets (values travel in
   environment variables, never interpolated). Registration and start trust a task of that name only
   when its principal is this user's SID and its action is this home's supervisor command line;
   another account's task is never replaced or started. It starts at
   the user's logon with an interactive token and least privilege, ignores new instances while
   running, has no time limit, runs on battery at priority 4, and is not hidden. Its action runs
   `bin\puddle-hidden.exe`, a windowless GUI-subsystem launcher compiled from
   `packages/daemon/src/supervision/windows/puddle-hidden.cs`, on `bin\current\bin\node.exe
daemon\windows-supervisor.mjs --home <home>`; it relays the supervisor's status, unlike `conhost
--headless`, which ignores its program's status and expands `%VAR%`. Task Scheduler expands
   `%VAR%` too, so a home containing `%`, `"` or a control character gets no task and runs
   `detached`. The resident supervisor is single-instance on its proven `supervisor` pipe. It runs
   the versioned `node.exe` on `puddled.mjs` as its child, writes `puddled.pid`, and restarts a
   crashed daemon with backoff from 1 s to 60 s, giving up after 10 failures in 10 minutes. It exits
   0 when its daemon exits 0 (a requested shutdown) or 75 (the home's control pipe is already
   served), stopping the connector first, and never lingers beside a daemon it does not run; one
   whose pipe is held by a server it cannot reach (typically an elevated supervisor) leaves the home
   to it. It restarts the connector with the same backoff, and after giving up waits until remote
   access is enabled again. Starts go task → WMI `Win32_Process.Create` (which escapes the caller's
   job object) → a detached child (local only). Only a definite non-run moves on: a task that was
   never started (absent, disabled or another account's, or a read before `Start-ScheduledTask`
   failed), or a run Task Scheduler refused (no desktop session, a new `LastRunTime` with result
   0x800710E0 or 0x800704DD); for WMI only a non-zero `Win32_Process.Create` return value with no
   exception. A start whose outcome is uncertain (the task ran, was started but still Ready or
   Queued at the deadline, or a read after the start threw; an exception from the WMI call; or no
   supervisor came up) stops there and is never retried.
   `host-update.mjs --start-daemon` needs one of the two markers below and takes the POSIX helper's
   claims, the install lock and its fences. It sends one `start-daemon` to a supervisor that reports
   its daemon stopped, or makes one start in this order when no supervisor runs. Managed host
   updates, their offline continuation and the removal actions are refused on Windows hosts. The
   marker is `task`; `detached` records a home whose task could not be
   registered. Stops send the `shutdown` control request, wait for the supervisor and daemon pids,
   and force only processes whose command line is that home's `windows-supervisor.mjs` or versioned
   `puddled.mjs`. Removal disables the connector, unregisters the task, stops and deletes. After a
   reboot the logon task, or the next launch, starts the installed `bin\current`; the launcher's
   own release is installed only when that tree cannot run. Background cockpits stop over their
   launcher pipe (`shutdown`). `puddle kill` and `refresh` force a frontend only once the process table proves its
   pid is the recorded one, and never stop the daemon. `puddle logs` reads `logs\supervisor.log` and
   `logs\puddled.out.log` in process, continuing from their `.1` copies, and `--follow` polls them.
   A launch that finds an older daemon asks the usual approval, then takes the quiescent upgrade
   below, which refuses a host with live work.
   **Upgrades.** Windows hosts have no managed host updates: the coordinator answers
   `unsupported` to every mutation, and `puddle upgrade runtime`, runtime-only installs and
   `puddle updates --continue`, `--recover` and `--cancel` refuse before contacting the host.
   `puddle updates` says managed updates are unavailable. `puddle upgrade daemon[@version]` (and a
   bare `puddle upgrade`, and a launch's approved upgrade) takes a quiescent upgrade instead, chosen
   by host platform before any coordinator call. It requires a finished installation, no removal,
   restoration or update record, the home's proven host pipe (a stopped daemon is started once to
   be inspected), no live session, no owner the supervisor lists as starting, running or stopping,
   and a contract version 2 supervisor running the daemon. Under the install lock it stages the
   release into a fresh generation with its receipt (and the runtime its manifest names, as install
   does), and checks the candidate's `database_schema_version` against the database's
   `user_version`, read from the file header and committed write-ahead log frames without SQLite.
   It sends one `stop-daemon`. An answer of `refused` or no proven answer ends the upgrade with
   nothing selected and the stop never repeated. With the daemon positively stopped it reads the
   owners, records, selection and schema again, then selects the release's runtime default and the
   daemon. A refusal after the stop starts the unchanged daemon once. A selection that fails part
   way starts nothing and removes no generation: which release `bin\current` and
   `bin\runtime-current` name is then uncertain, so the error lists the generations and asks for
   them to be inspected before a launch or another upgrade. After the lock is released the new
   release's `--start-daemon` runs once, and authenticated inspection must answer the new release.
   There is no automatic rollback: the previous generation stays under `bin\versions`. To return
   to the earlier release, run `puddle upgrade daemon@<earlier version>` (with `--tarball` for a
   local archive) on the quiescent host: it takes the same stop, select and start under the install
   lock, staging that release into a fresh generation rather than reselecting the retained one. A
   database that the newer release migrated is never rolled back, so it refuses once the schema
   is beyond that release's `database_schema_version`. Do not move the junctions by hand: no
   command stops the supervised daemon for that, and a selector changed outside the install lock
   can be read half written by a starting supervisor or logon task.
7. **Shells.** PowerShell is the only session shell: `SHELL` counts only when it names an existing
   absolute `pwsh.exe` or `powershell.exe`, then `pwsh.exe` on `PATH`, then the Microsoft Store
   PowerShell's App Execution Alias (`%LOCALAPPDATA%\Microsoft\WindowsApps\pwsh.exe`; no other
   Store alias is ever chosen), then Windows PowerShell 5.1.
   cmd.exe, Git Bash and WSL are never session shells; started inside one they run unhooked.
   PowerShell receives shell integration (cwd, title, environment capture, PSReadLine history
   isolation) through `-NoExit -Command ". ([ScriptBlock]::Create([IO.File]::ReadAllText('<hook>')))"`,
   which execution policy does not block and which runs after the profile. A Windows daemon writes
   only the PowerShell hook; the Windows capture denylist is separate and case-insensitive. Each
   runtime owner pins its own copy (`<runtime>\shell-hooks\powershell\hook.ps1`), and a pinned
   tree with a file missing or added is refused. A PowerShell in ConstrainedLanguage mode, read once
   per shell with `-NoProfile`, is refused before launch rather than started without its hook.
8. **Processes.** A shared process table (a persistent hidden PowerShell worker over
   `Win32_Process`, about 80 ms per warm query) replaces `ps` for foreground-agent recognition and
   port attribution. Every descendant of the PTY root whose creation time is not before its
   parent's counts as foreground; a root missing from the table contributes none. Listeners come
   from `netstat -ano`, matched by foreign address rather than the localised State column; the proxy
   dials `::1` for ports that listen only on IPv6 loopback. ConPTY is never resized to the size it
   already has. The migration preflight reads its table first through the daemon's console-reading
   ConPTY helper (`processes`, about 16 ms warm), which reports the rows the `Win32_Process` query
   reports, and reads that query instead on any doubt (2026-12-29). Both were compared from a
   daemon run as an ordinary user only. The helper asks each process for its memory, as WMI does,
   so an elevated daemon would ask that of system processes too, which endpoint protection may
   watch or refuse. That case is untested. An open or read refused with access denied reads as
   withheld, and any other failure as unread, which falls back to the WMI query.
   **PTY teardown mirrors SIGHUP.** When a session's terminal ends, what is attached to its console
   ends; what left it — GUI programs and what they start, detached processes, processes in a
   console of their own (`Start-Process`, `start`) — outlives the session, as POSIX `nohup`,
   `setsid` and GUI launches do. A hidden ConPTY helper per process that holds PTYs (the prebuilt
   `puddle-conpty.exe`, `conpty-helper.cs`; only numbers cross its stdin) identifies each PTY's
   root and headless console host within the spawn's time window, pins them with handles so a
   reused pid is never taken, and reads which processes are attached to that console (each
   process's console-host record, cross-checked with the console's own list). A second helper of
   the daemon's, started by the first check before a switch and ended a minute after its last
   read, reads, and only reads, the consoles of a runtime owner's terminals for that check (SPEC
   §5): it holds the root, created no later than the owner was asked, and the headless host the
   owner created for it, then lists the console's members through the root. It is kept apart from
   the helper that holds the daemon's PTYs because a console that closes while a helper is attached
   ends that helper, and an owner's stop may end it too: only the read is lost then.
   A stop holds that set, closes the pseudoconsole so
   everything attached receives its close event and grace, then ends whatever is still attached
   and finally the console host; SIGKILL ends the root at once. The PTY's exit is reported at most
   4.5 s after a stop request, 250 ms after a SIGKILL and 5 s after a natural exit, however slow
   PowerShell is. The daemon records each PTY's root and console host in `<home>\pty-roots.json`,
   and after a crash the supervisor ends only what is still attached to a recorded console. The
   headless agent driver's CLI (stopped by the runtime owner's helper on the driver's report of
   the CLI's pid and start window, the turn's exit held back until then; not after the owner
   itself has crashed, see Known limitations) and the Codex
   app-server stop end their console the same way, never a
   whole live tree; without the helper, only npm's node launcher has its direct console child (the
   native server) ended by pid, and a native `codex.exe` launcher ends alone. The Codex stop
   (`agents/codex/lifecycle/stop.ts`) ends the launcher by its handle once 1.5 s have passed, as
   POSIX sends SIGKILL then, and resolves only once the launcher has exited and the console stop
   has settled, so the runtime keeps conversation ownership until the server has gone. Compile commands and
   notebook bridges start hidden with no inherited standard streams, so each has a console of its
   own, standing for its POSIX process group. Their stops end that console the same way — the
   command or bridge by its handle, then whatever the helper finds attached to it, including
   orphans a descendant left there (`cmd /c start /b`) — while detached and own-console processes
   outlive them, as with `setsid`; once that console has closed, no later stop falls back on the
   process tree. Only one stop runs at a time per command or bridge. Without the helper (or for a
   GUI image, which never had a console) they fall back on a tree of creation-time-consistent
   descendants that spares GUI programs, never `taskkill /T` on a pid the process table cannot
   vouch for. On shutdown, compile and notebook stops start together with the PTY teardown, and the
   remaining waits (PTY teardowns, agents' lifecycle stops, compile and notebook stops) share one
   bound, so a Windows stop finishes within about 15 s, inside the supervisor's 20 s grace.
   **A process's job is read once, at its entry.** The resident supervisor (`contained`) and a
   `host_session` owner (its lifetime check) ask the helper's `job` verb which job they were
   started in. The helper is started detached and reads the caller's job when it is asked. It lands
   in the caller's job only when that job keeps its children, and it answers unknown when it cannot
   show the caller's job, which counts as contained. A process that has started an ordinary libuv
   child can itself be in a job afterwards although it was started in none: on 2026-12-10, with
   Node 24.14.1 (libuv 1.51.0) on Windows 11 build 26300, a node process outside every job read
   `ok 0 0 0` before its first ordinary child and `unknown` after it. The cause is not established,
   nor whether Node 22.21.1 does the same. So each of these processes takes the reading at its entry
   before it starts any ordinary child and every later check uses that reading
   (`pty/entry-job.ts`): the supervisor before its pipe, its helper and re-adoption, an owner before
   its boot read (`reg.exe`). A check that finds no reading taken treats the job as unknown.
   **Starting a programme can stall.** Measured on 2026-12-10 and 2026-12-11 on a Windows 11 build
   26300 machine (32 logical cores, a resident antivirus, Node 24.14.1): on a quiet machine
   `cmd.exe /c exit` took 83 to 117 ms, the ConPTY helper's `job` verb 114 to 146 ms and
   PowerShell's first output 467 to 542 ms. While tests wrote and ran executables that did not
   exist a moment before, the same starts took up to 5070 ms, 9016 ms and 16194 ms, in 17 of 28
   rounds at least one start took longer than 2.4 s, and a query to a PowerShell that had started
   never took longer than before (590 to 710 ms for the first). An install or an upgrade writes new
   executables, so a first start after one is where this is likeliest. The cause is not
   established. So the process table worker writes a ready line (carrying its random token) once
   its setup has run, its start has its own bound of 30 s, and a query's 8 s bound counts from the
   moment the query was written to a ready worker. A call made while the worker starts waits for
   it, and a worker that does not start in time is stopped and replaced on the next call, as a
   timed-out one is. Nothing starts the worker ahead of a query or keeps it longer than its 30 s
   idle exit. The switch's process check allows the start bound, the query bound twice and a
   second (47 s), so a slow but working table never stops an automatic switch.
   **Start-up waits allow for such a stall** (2026-12-11, `shared/src/node/windows-start-bounds.ts`).
   Each start that one of Puddle's own waits depends on may take up to 30 s. The entry job reading
   gives the helper 30 s to start and then 5 s to answer (35 s in all, 5 s in all before). A helper
   that did not start, did not answer or could not show the job still counts as contained, and the
   supervisor's log says which of the three it was. The reading is not taken again: a second
   reading would double the longest entry every waiter must allow for, and a supervisor that counts
   itself contained only has to be restarted. The waits that depend on these starts follow from
   them. The CLI waits 95 s for a supervisor to answer (the entry reading and two stalled starts,
   30 s before), the daemon waits 80 s for a runtime owner it started to come up (15 s and the entry
   reading and one stalled start, 15 s before, 15 s still off Windows), the daemon waits 90 s for
   the supervisor's answer to an owner start (60 s before, below the supervisor's own 120 s bound
   for answering a request, so the supervisor does not enforce the 90 s), the
   CLI waits 150 s for a daemon it started or installed (20 s and 60 s before), and the CLI's start
   helper runs for at most 200 s (120 s before). `icacls` and `whoami` now have 30 s (10 s before)
   and the boot read through `reg.exe` 30 s (3 s before). A longer wait cannot start a second
   supervisor that serves: a supervisor serves only while it holds its private pipe, and one that
   finds the pipe held by a proven supervisor exits. Three short bounds stay. The architecture read
   through `reg.exe` (10 s) falls back on PowerShell and then the environment. The wait for Task
   Scheduler's answer (5 s) ends the attempt as uncertain, which starts nothing else. The ConPTY
   helper's 15 s start bound covers its measured 9.0 s and sits on the path of every PTY.
9. **Executables.** Lookup honours `PATHEXT` and uses absolute `PATH` entries only: a bare name is
   never looked up in the working directory, and one missing from `PATH` is refused rather than
   spawned. A relative path with a directory part names a file in the command's working directory.
   `puddled`, `puddle` and `pudl` set `NoDefaultCurrentDirectoryInExePath` at start-up unless the
   user set it, and remove it again for terminals, agents, code runs and kernels. npm, pnpm, yarn
   and bun `.cmd` shims run as `node.exe <script>`; other batch files run through `cmd.exe /d /s
/c` with strict quoting, refusing `%`, `!`, `"` and control characters. PTY command lines are
   built by Puddle and checked against the 32,767-character limit; an interactive agent's composed
   first prompt, after the launch text before it, may be at most 24,000 quoted characters
   (`400 prompt_too_long`, application 28.68), and a hand-off briefing is composed to fit.
10. **Environment.** Windows environment keys are case-insensitive: helpers set and read
    `Path`/`PATH` without duplicates. The agent search path is `;`-separated, expands `~` and
    `%VAR%`, and defaults to `~\.local\bin;%APPDATA%\npm;%LOCALAPPDATA%\pnpm;~\.bun\bin;~\scoop\shims`.
11. **Paths on the wire.** Absolute host paths are native and canonical (`C:\Users\a\repo`).
    Root-relative paths always use `/`, and the daemon accepts either separator on input (including
    `~\`). `GET /api/host` reports `platform` and `osBuild` (application 28.70). Browsing stops at a
    drive root, which lists the files the system holds open (`pagefile.sys`) without a size.
    Writes refuse names Windows cannot store (`invalid_name`), as do account labels; a rename or
    delete refused because the entry is open or access is denied answers `path_busy` with
    `details.cause`; a cross-drive move that cannot remove its source answers `source_not_removed`
    (these three application 28.70), and `source_stranded` with `details.probe` when the source
    could not be renamed back from its probe name (application 28.71); account creation removes a
    folder a deleted account left behind, answering `path_busy` while it cannot; pruning a worktree with open handles answers `worktree_busy` with `details.cause: 'open_handle'`
    and leaves it intact; a repository refused by git `safe.directory` answers `unsafe_repository`
    (both application 28.69). `GET /resolve` never opens a UNC
    or device path outside the session's tree, and the UI never offers one as a terminal link.
12. **Git.** `git.exe` is resolved on `PATH`, never run from a repository, and runs with long
    paths enabled (hidden when the daemon has no console, decision 20). Pathspec lists and commit
    messages go to git on standard input. Background and create-time fetches never prompt (`GIT_TERMINAL_PROMPT=0`,
    `GCM_INTERACTIVE=never`); user-initiated fetches, pulls and pushes may show Git Credential
    Manager.
13. **Agents.** Account files keep naming a stable account-wide V1 dispatcher. On Windows it is a
    Node module (`puddle-hooks-v1.mjs`, and `puddle-claude-hooks-v2.mjs` for Claude, which exits 0
    for a background copy because job attachment is refused there) with the POSIX argv and rule:
    with `PUDDLE_AGENT_HELPER_DIR` set it spawns that pinned helper on `PUDDLE_AGENT_HELPER_NODE`
    and fails when either is unusable. Without it the account's own helper runs on the Node named in
    the account file, which is the writer's `node.exe` (the daemon at account preparation and boot
    reconcile, the owner at launch). Boot reconcile rewrites the status line, the signal hooks and
    any Claude turn hooks already present with the daemon's `node.exe`, so a collected release
    does not leave hand-run CLIs naming a deleted one; it adds no turn hooks. Unlike the POSIX
    `exec`, the Node dispatcher spawns the helper, and a terminated dispatcher leaves it running
    outside the agent's process tree, so every managed helper must end by itself (end of stdin,
    bounded timeouts). Claude Code hooks use exec form (`command` plus `args`, no shell). The Claude status
    line and Gemini CLI hooks have only a shell form, so they are one command that cmd.exe, Windows
    PowerShell and Git Bash run alike. It is bare `/`-separated tokens when each holds only
    `[A-Za-z0-9._~-]` (paths) or `[A-Za-z0-9._-]` (words). Otherwise System32 `powershell.exe`
    runs, with `-NoLogo`, `-NoProfile`, `-NonInteractive` and `-EncodedCommand`, the call
    `& '<node>' '<dispatcher>' '<args>'` followed by `exit $LASTEXITCODE`. An outer PowerShell
    `-Command` reports any failure as 1, so shell-form hooks decide through stdout only. Agent
    stores stay where each CLI keeps them. Working directories an agent records (Claude's
    transcripts, Codex's thread index, Gemini CLI's `projects.json` keys, which it lower-cases
    there, and OpenCode's session directories) are matched without the `\\?\` prefix, ignoring
    separators and case, and an exact Gemini key still wins. When several Gemini keys name one
    directory with different projects, only the lower-cased key is taken, else none. OpenCode's four XDG roots, headless
    turns included, are joined natively under the account directory, and that relocation is the
    account's credential boundary, so OpenCode has no Windows support claim until a signed-in run
    shows `auth.json` under the account's `XDG_DATA_HOME`. Conversation sharing uses directory junctions and never
    copies data. Entries both accounts hold are merged without loss, as on POSIX: an identical
    entry is kept once, the longer copy of an append-continued file wins, and any other collision
    is kept under a name carrying the account's label.
14. **Code execution.** Programme terminals run an inline `node -e` wrapper on the daemon's
    `node.exe`, printing the same banner and `[Process exited with status N]` line as POSIX, then
    hand over to the session shell. `.ps1` files run with `pwsh`, else Windows PowerShell (`-NoLogo
-NoProfile -ExecutionPolicy Bypass -File`); the Shell and Zsh recipes are POSIX-only. Tools
    are found through `PATHEXT` plus default install directories in the user profile and
    `%ProgramFiles%`; folders any account may create (the drive root, `%ProgramData%`) are never
    searched. Python discovery covers `py -0p`, venvs and Conda environments.
15. **Packaging.** Release assets use the `win32-<arch>` token (x64 and arm64, each built and
    smoke-tested natively) and `.zip` archives with the POSIX tarball's layout plus `bin\node.exe`,
    `bin\puddle-conpty.exe`, `bin\puddle-hidden.exe` and `daemon\windows-supervisor.mjs`, without
    sh launchers or `install.sh` (stage 4 builds only an unsigned development archive); every PE file must
    match the architecture. The architecture is the operating system's, never the process's:
    `windowsHostArch()` reads the machine-wide `PROCESSOR_ARCHITECTURE` with `reg.exe`, else
    through PowerShell's registry provider or .NET `OSArchitecture`; only when both fail does the
    process environment answer, and that guess is not remembered. The standalone CLI installs to
    `%LOCALAPPDATA%\puddle\cli` with launchers in `%LOCALAPPDATA%\puddle\bin`, which `install.ps1`
    adds to the user `PATH` unless `-NoPathUpdate`; it refuses an archive built for another
    architecture. Every CLI archive ships `cli\windows-host.mjs` (decision 19), and `install.ps1`
    requires it; `install.sh` stays byte-identical and installs every published release.
    The desktop installers are `Puddle-<V>-<arch>-setup.exe` and update in-app; `puddle
install/upgrade desktop` runs them silently and `puddle remove desktop` runs the registered
    uninstaller.
16. **Desktop SSH prompts.** The askpass helper is `ssh-askpass.exe`, a small AnyCPU C# programme
    built with the .NET Framework compiler that ships with Windows: Electron writes a CRLF at
    startup that OpenSSH would read as an empty answer, and a `.cmd` helper would let `cmd.exe`
    parse server-controlled prompt text.
17. **Keyboard.** Only a Windows client changes keyboard handling: shortcuts are spelled out, ⌘
    defaults read Ctrl, AltGr never fires a shortcut, and a focused terminal keeps every plain
    Ctrl+letter chord. Terminals and the daemon's headless mirror use xterm `windowsPty: { backend:
'conpty', buildNumber }`.
18. **Line endings.** `.gitattributes` keeps LF in every checkout.
19. **SSH to Windows hosts.** The client keeps `ssh host true`: status 0 means POSIX and 255
    unreachable. Any other status triggers one PowerShell probe over the authenticated connection;
    a valid answer makes the transport `win32` for good (handed to a background cockpit as
    `PUDDLE_REMOTE_PLATFORM`), and a later POSIX command failing with a Windows signature (cmd.exe's
    9009, `CommandNotFoundException`, an MSYS/MinGW/Cygwin `uname` from a Git Bash default shell)
    is confirmed the same way — only for the commands a Git Bash default shell gives itself away in
    (the control-helper stage and `install.sh`), never after ssh's own 255 and never from relayed
    output such as logs. Once `win32`, POSIX commands refuse; an operation whose loader never
    reported a status (a dropped connection) is `ssh_unreachable`, never `not_installed`. A Windows
    client relays the `true` probe's standard error, holding back a line that begins as a Windows
    shell's English answer to `true` and dropping it once the probe proves the host is Windows
    (ssh.exe prompts on the console, never on standard error); Linux and macOS clients keep it on
    the terminal unchanged. The Codex OAuth callback forward is checked without connecting through
    it, since nothing listens on the host's end until a login runs. Every operation is
    `powershell.exe -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand
<loader>`, which parses identically under a cmd.exe, PowerShell or Git Bash default shell. The
    loader reads a length-framed UTF-8 script (`PUDDLE1 <bytes>`, at most 64 KB) from raw stdin,
    reports errors as plain UTF-8 and ends stderr with `puddle-exit:<n>`, since PowerShell shells
    collapse exit statuses. PowerShell never reads more than its script: on a real Windows OpenSSH
    server its own stdin reads stall after some tens of kilobytes, while native programs that
    inherit the connection's stdin drain it. So the helper's stage and a `--tarball` zip follow the
    script as a one-entry tar stream that System32 `tar.exe` unpacks into a private folder, checked
    by SHA-256. A first install downloads the zip and `SHA256SUMS` with System32 `curl.exe`, checks
    them with `Get-FileHash`, and unpacks only `bin\node.exe`. Everything else runs
    in the CLI's own host helper, `windows-host.mjs`, staged per process in `%TEMP%\puddle-host`
    (created with an owner-only DACL and refused unless private; stale copies are cleared after a
    day) and run by the host's `node.exe`; the folder and the helper's SHA-256 are rechecked just
    before every run, and a missing or changed helper is restaged for every operation. The helper
    reuses the local Windows implementations, answers in JSON lines, and checks the control
    channel's proof on the host. Over SSH, an install whose `node.exe` is gone is removed with the
    `node.exe` of the launcher's release archive. Windows OpenSSH runs each session in a kill-on-close job, so the helper never starts a
    detached child: it starts the logon task, else the supervisor through WMI; if both are refused
    the daemon becomes a session-bound attached lease (`daemonLifetime: 'cockpit'`) that stops only
    its own pid. Supervised `remote enable` over SSH starts the supervisor (task, then WMI) and is
    refused `session_bound` only when both fail or the daemon is attached to an SSH session.
20. **Console windows.** A process with no console (the desktop, a service, a scheduled task, a
    detached frontend or runtime owner) that starts a console programme without `windowsHide`
    makes Windows open a visible console window for it, a whole Windows Terminal window when that
    is the default terminal. Every `child_process` spawn therefore sets `windowsHide`, and
    `scripts/check-windows-hide.mjs` (run by `pnpm lint`) refuses one that does not unless a
    `windows-hide-exempt:` comment gives the reason: POSIX-only tools, and GUI programmes that must
    stay visible (the browser opener `rundll32 url.dll,FileProtocolHandler` and Explorer), since
    `windowsHide` hands SW_HIDE to the window they open. The guard counts only the literal
    `windowsHide: true`; a computed value needs a marker, and one marker exempts one call. Git and
    the desktop's ssh are the computed sites. `git/exec.ts` hides git exactly when the daemon has no console, which it
    checks by opening `\\.\CONOUT$` on every call. A child that inherits its parent's console never
    gets a window, and sharing saves a windowless conhost.exe per call (measured on this machine at
    a median of 113 ms against 87 ms for `git status`). The terminal CLI's ssh keeps its console,
    where Windows OpenSSH reads passwords. The desktop's ssh and scp set `windowsHide` when askpass
    carries their prompts, and children with pipe or ignore stdio then get CREATE_NO_WINDOW. libuv
    sets CREATE_NO_WINDOW only when no stdio entry is inherited, though, so the tunnels
    (`openTunnel`, `openCallbackForward`) and `copyTo`, which inherit stderr, get a new console
    shown only with SW_HIDE. Windows Terminal's source (`_shouldAttemptHandoff` in
    `src/server/IoDispatchers.cpp`, read on 2026-12-06) refuses the hand-off to a default terminal
    for a process created with SW_HIDE, so that console should stay in the hidden inbox host. The
    open report microsoft/terminal#12464 is about a programme that starts visible and hides itself
    afterwards, which is a different case. This is read from source and was not seen on this
    machine, so these three are not proven hidden. The same holds for `createWindowsProcess` (WMI,
    ShowWindow 0), which starts runtime owners. Piping the tunnels' stderr changes how errors
    reach the user and is left to the stage that brings the desktop's SSH to Windows clients
    (stage 4). The detached frontend and the detached test owners
    keep `detached`: a child that is not detached joins libuv's kill-on-close job and would end with its launcher. Tests are held
    to a baseline that only goes down (`scripts/lib/windows-hide/test-baseline.json`).
    History workers are hidden child processes of the daemon, not detached, so they sit in that job
    and end with it. They have no console window and start no process of their own.

## Shut down

Settings → Host, the command palette and the host menu offer Shut down Puddle on a local Windows
host with application 28.74 or later. It stops every session through the ordinary reviewed runtime
stop, then the connector if the supervisor runs it, the daemon and the supervisor itself, each
through the supervisor's own verbs and journalled before it is sent. Nothing is killed. Afterwards
Puddle's own processes have ended, and two things keep running. A remote access connector started
outside Puddle (another process serves its pipe) is left as it is, and the dialog says so. Programs
an agent opened in their own window or in the background may keep running too, because Puddle puts
no session in a job object and the console reap ends only what is attached to the session's
console. The logon task is left installed, so on a task home Puddle starts again at the next
Windows sign-in. On a home started without the task, nothing starts it until Puddle is opened or
Start Puddle is chosen. If the daemon stops but the supervisor does not exit, every window says so
and offers Start Puddle, and signing out ends the supervisor. A Start refused meanwhile has already
ended that window's frontend, so the window then says to wait and open Puddle again. SSH to a
Windows host does not offer Shut down. The design and its decisions are in
`docs/roadmap/shutdown.md` section 2.9, and what was verified is in `docs/acceptance/host/shutdown.md`.

## Known limitations

- Inbox ConPTY swallows OSC 10/11 colour queries and consumes escape sequences typed into its
  input.
- Listeners owned by `http.sys` (pid 4) cannot be attributed to a session.
- Where the ConPTY helper cannot run (`Add-Type` blocked by Constrained Language Mode, AppLocker or
  WDAC), a PTY's teardown relies on its console's close or hang-up, which also ends a GUI programme
  that attached to the console (Electron does unless told otherwise) and what it started there.
  What left the console (a detached process, one in a console of its own, a GUI programme that did
  not attach) still outlives the session, as with the helper. Compile commands and kernels then
  stop as process trees, which end their detached and own-console descendants and miss console
  orphans whose parent has exited.
- A console programme that a GUI launcher started on a PTY's (or a compile command's or kernel's)
  console is taken for one of the console's own, and ended with it, when the launcher has exited
  before the stop:
  Windows keeps nothing of an exited process that the helper did not hold.
- Processes the helper cannot open (another user's, or elevated ones under an unelevated daemon)
  are not ended by it.
- The logon task starts the daemon at logon, not at boot, and Task Scheduler ends it at logoff. A
  daemon started over SSH through WMI with key authentication has a network-logon token: no DPAPI,
  Credential Manager or network credentials; one started by the logon task has them.
- `powershell -EncodedCommand` may trip endpoint-protection rules on managed hosts.
- An SSH session whose OpenSSH default shell is WSL's bash lands in Linux, and Puddle treats that
  host as Linux.
- Windows clients re-authenticate SSH for every operation (no ControlMaster).
- On first contact from a Linux or macOS client with a Windows host whose OpenSSH default shell is
  cmd.exe or PowerShell, the terminal shows that shell's answer to `true` once: those clients keep
  ssh's standard error on the terminal, because relaying it would move a server banner after the
  password prompt. Windows clients hide the answer; a localised (non-English) answer stays visible.
- A runtime owner that dies abruptly in the middle of a headless agent turn (ended from Task
  Manager, out of memory, a crash) leaves what the turn's CLI started on its own console
  (`cmd /c start /b`) running: the driver then ends only the CLI by its handle, and libuv's job
  lets the CLI's children break away, whereas a POSIX driver signals the CLI's whole process
  group. The owner's `pty-roots.json` records its terminals' consoles, not a headless CLI's, so
  the crash reap does not reach it.
- Codex forks and fresh chats stay in the session's main terminal on Windows hosts: the Codex
  adapter does not ask for detached forks there, since the detached fork viewer is a `/bin/sh`
  programme. A Node viewer is a follow-up. Whether Codex on Windows skips OSC 52 after a native
  clipboard write without an `SSH_TTY` marker, as it does on POSIX, is unverified, so the adapter
  keeps the POSIX rule there.
- Interrupting a notebook cell blocked in `time.sleep` takes effect when the call returns.
- File watchers held by live compilation targets can make pruning their worktree answer
  `worktree_busy` until the target stops.
- Another local account that creates one of the home's pipes while it is not served, and never
  answers, blocks whatever uses that pipe (the daemon, or remote access for the connector's pipes)
  until its process exits; one that answers without the proof is renamed away by `puddle upgrade
daemon`.
- Windows OpenSSH elevates an administrator's session, so a daemon such a session starts through
  WMI while nobody is logged on runs elevated, and until it stops that user's unelevated programs
  (the desktop app, a local CLI, the logon task's supervisor) cannot reach it. The client warns on
  every launch while it runs; the remedy is to log on and stay logged on, then run `puddle upgrade
daemon <host>`, or restart the machine.
- Plain Ctrl+V in a terminal sends `^V` to the programme, as on Linux; the terminal menu offers
  Paste.

## Release signing

Signing is optional. The release workflow sets `PUDDLE_WINDOWS_SIGNING` to `certificate` (secrets
`WIN_CSC_LINK`, `WIN_CSC_KEY_PASSWORD`), `azure` (Azure Trusted Signing over OIDC: variables
`AZURE_CLIENT_ID`, `AZURE_TENANT_ID`, `AZURE_SUBSCRIPTION_ID`, `AZURE_SIGNING_ENDPOINT`,
`AZURE_SIGNING_ACCOUNT`, `AZURE_SIGNING_PROFILE` and `AZURE_SIGNING_PUBLISHER`, the profile's exact
subject CN) or `none`, which builds unsigned. `scripts/lib/windows-sign.mjs` signs every
`.exe`/`.dll`/`.node` in the daemon and CLI zips that Windows does not already report as validly
signed, plus `cli\install-cli.ps1`, before the smoke tests and checksums; electron-builder signs the
desktop app, its DLLs, `ssh-askpass.exe` and the installer. In certificate mode the PFX password
never reaches a command line: signtool receives a copy re-encrypted under a one-time password. With
Azure, the workflow logs in immediately before each signing step and caches the codesigning token,
because the federated GitHub token lasts about five minutes. CI checks `Get-AuthenticodeSignature`.
A signed `Puddle.exe` accepts only an update installer from the same signer.

## Testing

- Run Windows tests from PowerShell, as CI does; no test or script may rely on Git Bash or a `bash`
  on `PATH`. Tests never register real scheduled tasks: every Task Scheduler and WMI call goes
  through an injectable `PowerShellRunner`.
- `test/helpers/fake-windows-ssh.mjs` is a fake Windows OpenSSH server for end-to-end tests; it
  models the real server's limit (a script over 64 KB, or PowerShell itself reading more than
  64 KB past it, fails)
  (`e2e/windows-ssh.test.ts`, `FAKE_WINDOWS_SSH_SHELL=cmd|powershell|bash`). The real-host test,
  `ssh-test/windows-host.test.ts`, runs when `PUDDLE_TEST_WINDOWS_SSH` (user@host),
  `PUDDLE_TEST_WINDOWS_SSH_KEY` and `PUDDLE_TEST_WINDOWS_SSH_TARBALL` are set; it uses an isolated
  remote home and cleans up its task and home.
- The helper honours `PUDDLE_TEST_WINDOWS_SUPERVISION=wmi|session` only for a home inside the
  host's temporary directory, compared in on-disk spelling; the Windows SSH e2e fails if any home
  ever gets a scheduled task.
- Daemon tests use a Node fake agent on Windows (`test/helpers`).
- Each Windows test run gets its own `%TEMP%\puddle-run-*` (TEMP and TMP point there), removed at
  the end; helpers register teardowns that stop every PTY, daemon and cockpit they start, and the
  run fails if any process naming that directory is still alive.
