# Native Windows hosts and clients

Renumbered on 2026-12-30: the fork application minors 37 to 109 became 47 to 119 (`docs/roadmap/upstream-merge.md` 2.1). Numbers written before that date were rewritten in place, so a build named in an earlier entry reported the old number, ten lower. The numbers this document gives for the two branches before they were joined on 2026-12-08 did not change.

Read again from 2027-01-02: since the fork protocol counter (`docs/roadmap/fork-protocol-counter.md`), application 28.n for n from 47 to 120 reads as fork n. The text below keeps its numbers.

Status: design, 2026-12-05. This is the plan for rebuilding the native Windows port on the branch
`windows-native`, on top of upstream `main` at v0.5.10 (`5b4f5dd9`). It is not a claim that any of
the behaviour below exists. What has actually been delivered and verified is recorded in
[`docs/acceptance/windows-native.md`](../acceptance/host/windows-native.md), and nothing here is a
support claim until a row there says verified.

This concerns the Windows operating system. [windows.md](../history/windows.md) is about multiple desktop app
windows and is unrelated. Upstream's own Windows plan, a Windows app connecting to a Linux host
inside WSL2, is [windows-frontend.md](windows-frontend.md). Section 4 compares the two.

**Instruction to the implementing agent:** record each stage in
[`docs/acceptance/windows-native.md`](../acceptance/host/windows-native.md) as it lands, with the tests
that were run, the platform they ran on and anything not run. Do not copy this proposal there and
describe it as delivered. Update SPEC.md, CHANGELOG.md and `packages/shared/PROTOCOL.md` when
behaviour ships. This roadmap stays the design intent.

## Sources

- The original port: ref `fork/windows-port` (268 commits, 2026-11-03 to 2026-11-06, branched
  from upstream at `bd695ae9`, v0.3.14). Its design record is `docs/windows.md` on that ref, and
  its list of what was never run for real is `docs/reports/2026-11-06-windows-port-status.md`.
  Both are cited below as "the fork's design" and "the fork's status report".
- The reconciliation of every fork commit against v0.5.10: 121 Windows commits carry over, 109
  must be rebuilt on the new structure, 2 are general fixes for `fork-reconcile`, 1 is
  covered upstream and 7 are obsolete. The stage plan below follows those verdicts, with one
  deliberate change noted under stage 2.
- Upstream at v0.5.10, chiefly the runtime-owner architecture in `packages/daemon/src/runtime/**`
  and SPEC.md §10.

All paths below are relative to `packages/` unless they start with `scripts/`, `.github/`,
`deploy/` or `docs/`.

## 1. Outcome and scope

A Windows 10 1809+ or Windows 11 machine, x64 or arm64, becomes a full Puddle host and a full
Puddle client.

As a host it runs the daemon (`puddled`), one independent runtime owner (`puddler`) per live agent
or terminal runtime, ConPTY terminals with PowerShell as the session shell, the supported agent
CLIs, git worktrees, compilation, code runs and notebooks, and the remote access connector. It is
reached locally through `puddle launch` and the desktop app, and from another machine through
`puddle launch user@host` over the Windows OpenSSH server. Agents, repositories, conversation
stores and toolchains are the Windows user's own, on the Windows file system.

As a client the CLI and the desktop app run natively and connect to any host: this Windows
machine, a Linux or macOS host over SSH, or another Windows host over SSH.

The fork's design decisions carry over unless a stage below says otherwise. In particular
PowerShell stays the only Windows automation and shell layer (no Git Bash, MSYS or WSL on a
Windows host), every Windows path stays behind a `win32` check with an injectable platform, and
every command sent to a POSIX host stays byte-for-byte identical.

Explicitly not promised:

- Windows earlier than 10 1809, 32-bit Windows, Windows Server editions and Windows on Arm until
  arm64 has run on real hardware.
- A daemon or owners running as a Windows service, as SYSTEM, or for more than one user. Puddle
  runs as the signed-in user, started at logon, not at boot.
- Live processes surviving logoff, reboot or a Fast Startup shutdown. Saved native conversations
  resume according to host settings, as on Linux and macOS.
- Managed host updates through the update coordinator (`updates/**`) on a Windows host in the
  first release. Windows hosts upgrade through `puddle upgrade daemon`, as managerless POSIX hosts
  do today, until a Windows worker lifetime exists (open question 6).
- Git Bash, cmd.exe or WSL shells as session shells. They may be started inside a PowerShell
  session and run unhooked.
- Hosts where PowerShell runs in ConstrainedLanguage mode. They are refused with a clear message.
- Code signing until signing credentials exist. Unsigned builds are the default.
- Anything in the fork's "Known limitations" list, which carries over unchanged until a stage
  removes an item.

## 2. The rebuild in stages

Each stage must build, pass the full test suite on Windows (from PowerShell) and on Linux, and pass
lint before the next stage starts. "Reused as is" means the fork module is brought over with only
import paths and names adjusted. "Rebuilt" means the behaviour is re-implemented on the named
upstream seam, using the fork module as the reference, not replayed.

Two rules apply to every stage:

- **POSIX invariance.** `cli/test/transport/posix-invariance.test.ts` and its snapshot of every
  command a POSIX host receives come over in stage 1, before any transport change, and are
  extended rather than updated whenever a stage touches SSH.
- **Test hygiene.** The fork's process guard (every process a suite starts is stopped, and the run
  fails if one outlives it) is partly a general fix landing on `fork-reconcile` (`3b5911dc`).
  Its Windows sweep comes over in stage 1, so later stages cannot leak ConPTY or PowerShell
  processes on CI.

### Stage 1: shared platform layer

Delivers the Windows primitives every later stage depends on, with no user-visible behaviour yet.

Reused as is from the fork:

- `shared/src/host-path.ts` (path style, canonical keys, names Windows cannot store),
  `shared/src/node/platform.ts`, `environment.ts` (case-insensitive environment keys),
  `executables.ts` (`PATHEXT`, absolute `PATH` entries only), `windows-spawn.ts` (npm shim
  unwrapping, strict `cmd.exe` quoting), `rename.ts` (`renameWithRetrySync`), `windows-acl.ts`,
  `windows-arch.ts`, `windows-subsystem.ts` and `windows-process-table.ts`.
- The start-up switch for `NoDefaultCurrentDirectoryInExePath` in `cli/src/index.ts`,
  `cli/src/pudl.ts` and `daemon/src/index.ts`, plus `runtime/index.ts`, which the fork did not
  have.
- Home handling in `daemon/src/config.ts` and `daemon/src/paths.ts` (`%USERPROFILE%\.puddle`).

Rebuilt on upstream seams:

- `shared/src/node/security.ts`. Upstream's `ipcPath` already returns
  `\\.\pipe\puddle-<digest>` on Windows, but with no ACL, and `privatePath` and `listenPrivate`
  skip their checks there. The fork's HMAC pipe names under `<home>\ipc-key` and `ipc-nonce`,
  `checkIpcEndpoint`, the owner-and-DACL home check in `initialisePrivateHome` and the reparse
  point refusal go here. The challenge and proof exchange (`windows-pipes.ts`) is generalised so
  that every `ipcPath` scope can use it, not only `host`, the supervisor and the connector: the
  `runtime:<id>` and `launcher:<id>` scopes need it too (section 3).
- `shared/src/node/processes.ts` (stopping a process tree by the process table, sparing GUI
  programmes, never `taskkill /T` on a pid the table cannot vouch for).
- `shared/src/node/installation/boot.ts`. Upstream reads a boot identity on Linux and macOS only,
  and detached runtimes require one. A Windows boot identity is needed (open question 4).
- `daemon/src/host/installation/lock.ts`, which uses `flock` or Perl. A Windows installation lock
  (an exclusively opened lock file, which Windows releases when the holder dies) replaces it.
- `daemon/src/security/claims.ts` and `runtime/resources/host/storage.ts` open files with
  `O_NOFOLLOW`, which Node does not define on Windows. They need a Windows branch that refuses
  reparse points explicitly.

Tests that gate it: the fork's `shared` unit tests for each module above, `daemon/test/security/
ipc-endpoint.test.ts`, `daemon/test/storage/host-path.test.ts`, the posix-invariance snapshot, and
new tests that run every existing `ipcPath` user (`security/control.ts`, `runtime/host.ts`,
`cli/src/lib/auth/launcher.ts`, the connector) against proven pipes on Windows.

Main risks: the proof exchange touches every IPC client upstream has added since the fork, so a
missed client fails only on Windows. The home ACL check must keep accepting homes the fork
accepted, or existing fork installations become unusable.

### Stage 2: terminals and process control through the runtime owners

Delivers working terminals and process control on a Windows host: a `puddler` owner starts,
holds and ends ConPTY sessions with PowerShell, the daemon adopts it across a daemon restart, and
stopping a session ends exactly what SIGHUP would end on POSIX.

This is the stage where the fork's design and upstream's architecture differ most. The fork's
ConPTY work assumed PTYs owned by the daemon, one ConPTY helper per daemon, crash reaping by the
daemon's resident supervisor and a single `<home>\pty-roots.json`. Upstream moved PTYs into
independent owners that are launched through systemd or launchd code paths
(`runtime/lifecycle/launcher.ts`, `lifetime.ts`, `supervisor.ts`), reached over `ipcPath(home,
'runtime:<id>')`, and spoken to in their own runtime protocol (`shared/src/runtime/protocol.ts`,
`RUNTIME_PROTOCOL_VERSION` 1.2). Upstream also forbids falling back to daemon-owned PTYs: the
legacy in-process backend (`sessions/legacy/owner.ts`) is for internal fixtures only. So the
Windows port cannot keep its PTYs in the daemon.

The fork's final teardown also differs from its own early commits. `65fefdf3` held each ConPTY's
processes in a kill-on-close job, but the final design (`ab3276d0` onwards, and the header of the
fork's `pty/conpty-jobs.ts`) runs no job objects: the helper names what is attached to each
console and holds it by handle. The rebuild starts from that final design.

Reused as is from the fork:

- The ConPTY helper's C# class and its protocol (`pty/conpty-jobs.ts`, `conpty-console-list.ts`,
  `conpty-teardown.ts`), the shared own-console stop (`pty/own-console.ts`), `pty/pty-spawn.ts`
  (command line building, the 32,767-character limit), `pty/windows-console.ts` and
  `pty/xterm-windows-pty.ts` (ConPTY emulation in the headless screen mirror).
- The PowerShell shell choice and hook (`pty/shell.ts`, `pty/windows-shell-hooks.ts`), including
  the Store PowerShell alias rule.
- Foreground-agent recognition and port attribution from the process table and `netstat -ano`, in
  `pty/foreground-process.ts`, `ports/process-tree.ts` and `ports/scanner.ts`.
- The compile command and notebook bridge stops (one at a time per command, own console, sparing
  what left it) in `compilation/process.ts` and `notebooks/kernel-bridge.ts`. These are daemon
  owned upstream and stay daemon owned.

Rebuilt on upstream seams:

- `pty/pty-manager.ts`. `spawnNative()` and `kill()`/`killAll()` (plain `proc.kill(signal)`
  today) gain the Windows spawn and teardown. `PtyManager` is instantiated in two processes now:
  in `puddled` (`daemon.ts`, for login terminals in `agents/accounts/observations.ts` and
  `http/routes/accounts.ts`, and for `code/terminal.ts`) and in each `puddler`
  (`runtime/host.ts`). Both need the teardown.
- The ConPTY helper's ownership. Each owner that holds PTYs needs the helper, which in the fork
  was one hidden Windows PowerShell 5.1 process per daemon (about half a second to start). One per
  owner multiplies that cost by the number of live runtimes (open question 3).
- `pty-roots.json` becomes per owner, under the owner's runtime directory
  (`runtime/ownership/storage.ts`), so that whoever reaps a crashed owner can end only what was on
  that owner's consoles.
- Shell hooks. `runtime/execution/shell-hooks.ts` pins zsh and bash hooks per owner under
  `<home>\runtimes\<id>\shell-hooks`. It must pin the PowerShell hook instead on Windows.
- Owner lifetime: `runtime/lifecycle/lifetime.ts` (`selectRuntimeSupervisor` throws on anything
  but Linux and macOS), `runtime/lifecycle/supervisor.ts` (`startRuntimeService`,
  `removeRuntimeService`, `runtimeServiceName`), `runtime/lifecycle/process.ts`
  (`dispatchDetachedRuntime`, and `requireIndependentProcessGroup`, which runs `/bin/ps`),
  `host/supervision/inspection.ts` (systemd or launchd, else "No supported independent
  supervisor"), and the supervisor kind enums in `shared/src/runtime/storage.ts` and
  `shared/src/installation/supervision.ts`. See "A Windows owner's lifetime" below.
- Owner stop. `runtime/index.ts` stops the owner on SIGTERM or SIGINT, which another process
  cannot deliver on Windows (`process.kill` terminates at once). Stopping must go through an
  authenticated request instead (open question 5).
- The daemon's graceful stop on the host-control `shutdown` request (`b85b047d`,
  `security/control.ts`) and its step-aside when another daemon serves the home (`8162cdc0`).
- The core of the fork's resident supervisor (`daemon/src/windows-supervisor.ts`,
  `daemon/src/supervision/*`, `shared/src/node/windows-supervision.ts`): its proven pipe, its
  child management and its crash reaping. The fork's reconciliation filed the supervisor under
  stage 6 and stage 4. This plan moves its core into stage 2 because owners need a parent that is
  not the daemon. Its logon task registration, installation and CLI management stay in stage 4.

Tests that gate it: the fork's `daemon/test/pty/*` suites (`conpty-attribution`,
`conpty-console-list`, `conpty-helper`, `conpty-teardown`, `own-console`, `pty-roots`, `shell`,
`windows-pty`, `windows-pty-teardown`), `daemon/test/compilation/compilation-stops.test.ts`,
`compilation-windows-tree.test.ts`, `daemon/test/notebooks/kernel-bridge-stops.test.ts`,
`kernel-windows-tree.test.ts`, `daemon/test/security/shutdown.test.ts` and
`daemon/test/supervision/*`, each moved to the owner where the code moved. New tests: an owner
launched on Windows is adopted over a proven `runtime:<id>` pipe, survives a daemon kill and
restart with its PTY output intact, and ends its consoles when stopped. A killed owner's consoles
are reaped from its own record and nothing else is. The upstream runtime suites in
`daemon/test/runtime/**` pass on Windows.

Main risks:

1. **Owner parentage and job objects.** On Windows a child dies with a kill-on-close job its
   parent was in. Windows OpenSSH runs each session in such a job, and Task Scheduler may end a
   task's processes when the task is stopped. An owner launched from the wrong process dies with
   an SSH session, a supervisor restart or the daemon, and none of the POSIX checks
   (`requireIndependentProcessGroup`) detect it.
2. **Helper cost per owner.** One PowerShell helper per owner, each with `Add-Type` compilation at
   start-up, may make terminal start-up and memory use unacceptable with many live sessions, and
   the helper cannot run at all under Constrained Language Mode.
3. **Authentication before the runtime secret.** The daemon's runtime client sends the launch
   secret in its `hello` (`runtime/transport/client.ts`). Any local user can create a pipe of a
   known name first, so on Windows the client must prove the server before sending the secret.
   That is a runtime protocol change (section 3), and getting it wrong leaks owner authority.

Further risks: release directories pinned by running owners are locked on Windows, so retention
and removal (`host/installation/**`, `host/removal/**`) must skip or defer them. Upstream's
`HuddleOwner` (`runtime/huddle/owner.ts`) starts worker processes of its own that need the same
stop discipline.

#### A Windows owner's lifetime

This is the proposed design. Every point marked with an open question is undecided.

- **Who launches it.** The daemon decides to launch, exactly as on POSIX:
  `runtime/lifecycle/launcher.ts` records intent, then `selectRuntimeSupervisor` inspects the host.
  On Windows the inspection asks the home's resident supervisor over its proven `supervisor` pipe.
  When it answers, the supervisor kind is a new value (proposed `windows`) and
  `startRuntimeService` sends the supervisor a `start-runtime` request naming the runtime id. The
  supervisor reads the recorded `RuntimeSupervisor` (node path, entry path, identity), checks that
  both paths are inside the home's `bin\versions\<V>` as `validServicePath` does, and spawns the
  pinned `node.exe` on the pinned `puddler` entry with `--home` and `--runtime`, hidden, with no
  inherited standard streams. Readiness is still authenticated adoption, never the spawn.
- **What supervises it.** The resident supervisor is its parent and holds a handle to it. Upstream
  gives owners no restart policy and no dependency on `puddled`, and Windows owners keep that rule:
  the supervisor never restarts an owner. It records an owner's exit for the daemon's
  reconciliation, and after an owner crash ends only what is still attached to the consoles in
  that owner's `pty-roots` record. The supervisor itself is started by the per-home logon task
  (stage 4), else through WMI `Win32_Process.Create`, which escapes the caller's job.
- **Without a supervisor.** A home whose task cannot be registered (a `%`, `"` or control
  character in its path) or a host reached over SSH with nobody logged on has no task. The fork
  then started the supervisor through WMI, and as a last resort ran a session-bound daemon. The
  rebuild maps these onto upstream's existing `detached` kind with `host_session` lifetime and an
  explicit limitation shown in runtime inspection, using WMI so that the owner leaves the SSH
  session's job. If WMI is refused, launching an independent owner is refused rather than
  silently creating owners that die with the SSH session (open question 2).
- **How it is stopped.** A placement stop is the existing authenticated runtime `stop` request
  from the daemon. Removing the service (`removeRuntimeService`) asks the supervisor to stop the
  runtime. The supervisor sends the owner an authenticated stop over the owner's pipe (open
  question 5), waits for its PTY teardown (at most 4.5 s per PTY, as the fork measured), and only
  then terminates the owner process by its handle, followed by the console reap from the owner's
  record.
- **What survives a daemon restart.** Owners are children of the supervisor, not of the daemon, so
  a daemon crash, restart or upgrade leaves them and their PTYs running, and the new daemon adopts
  them over `runtime:<id>`, as on POSIX. A supervisor restart also leaves them running: the new
  supervisor re-reads the runtime records and reopens handles by pid and creation time. Logoff,
  reboot and Fast Startup end everything, and boot identity alone does not detect a Fast Startup
  shutdown (open question 4).
- **Login terminals and `code/terminal.ts` terminals** stay daemon owned, as upstream keeps them,
  and end with the daemon.

Open design questions for stage 2:

1. Should owners be children of the resident supervisor (proposed), each run from its own
   scheduled task (the closest match to one systemd unit per owner, at the cost of a Task
   Scheduler entry per runtime and the registration latency), or be started through WMI and run
   parentless?
2. Should a Windows host without a supervisor get `detached` owners with `host_session`
   lifetime, or should independent owners be refused there?
3. Should the ConPTY helper be one per owner, one per home served by the supervisor (owners would
   then depend on it for teardown), or a small prebuilt executable compiled from the same C# (as
   the fork already does for `puddle-hidden.exe` and `ssh-askpass.exe`), which starts in
   milliseconds and does not need `Add-Type`?
4. What is a Windows boot identity for `prepareRuntimeLifetime`, and how is a Fast Startup
   shutdown, which ends every user process without a new boot, told apart from a running owner
   that is simply unreachable?
5. Which channel carries a graceful owner stop: a new request in the runtime protocol, a request on
   the supervisor's pipe that the supervisor relays, or a console control event?
6. What replaces `requireIndependentProcessGroup` on Windows: a check that the owner is in no job
   that kills on close (`IsProcessInJob` and the job's limit flags), or nothing?
7. Does the daemon still need the fork's crash reaping for its own PTYs (login terminals,
   `code/terminal.ts`), and does the supervisor do it as before?

### Stage 3: agent adapters, execution providers and file and git routes

Delivers agents, compilation, code runs, notebooks, file editing and git on a Windows host, plus
`platform` and `osBuild` on `GET /api/host`.

Reused as is from the fork:

- Conversation sharing through directory junctions (`sessions/conversation-share.ts`, still
  `symlinkSync` upstream).
- The hand-off prompt budget (`sessions/handoff.ts`).
- Code runner and TeX discovery (`code/discovery.ts`, `code/recipes.ts`, `latex/discovery.ts`),
  notebooks on Windows Python (`notebooks/environments.ts`, `kernel-bridge.ts`, `kernels.ts`, the
  fork's `notebooks/python-env.ts`), `.ps1` runs, and the rule that folders any account may create
  are never searched.
- The programme terminal's Node wrapper (`sessions/terminal-command.ts`, which upstream still
  builds as `/usr/bin/env -- ... /bin/sh` only).
- The file route changes, all behind `win32` checks: canonical native paths, drive-root browsing,
  `invalid_name`, `path_busy`, `source_not_removed`, `worktree_busy` with an open-handle cause,
  case-only renames, UNC and device path refusal in `GET /resolve`. Their upstream homes are
  `http/routes/worktrees/worktree-shared.ts` (`resolveFsRoot`, `browseRoot`, `containedPath`),
  `worktree-fs-ops.ts`, `files/{admission,download,tree,upload}.ts` (upstream split the fork's
  `worktree-files.ts` into these), `http/fs-cleanup.ts`, `http/tilde.ts` and
  `http/routes/worktrees/worktrees.ts`.
- Git: `git.exe` resolved on `PATH`, hidden, long paths, prompt-free background fetches
  (`git/exec.ts`, `worktrees/manager.ts`, `worktrees/repositories.ts`).

Rebuilt on upstream seams:

- Agent spawning and recognition (the fork's `agents/agent-process.ts`, `native-cwd.ts`), now in
  the owner: `runtime/execution/agent.ts` and `runtime/execution/turns.ts`, with the adapters'
  own launch code (`agents/claude-code/index.ts`, `agents/codex/launch.ts`, `agents/codex/
lifecycle.ts` and its `lifecycle/` split, `agents/gemini-cli/index.ts`, `agents/opencode/`).
- Hook and status line commands. Upstream writes `/bin/sh <dispatcher> <helper.mjs>` through
  `agents/managed-helpers.ts` (`installHookDispatcher`, `managedHookCommand`) and
  `agents/claude-code/jobs/hooks.ts`, pinned per owner by `runtime/execution/assets.ts`,
  `agents/claude-code/runtime-assets.ts` and `agents/gemini-cli/runtime-assets.ts`. Windows needs
  an exec-form command on the owner's pinned `node.exe` that Git Bash, PowerShell and cmd.exe run
  alike, which is what the fork's `hook-command.ts` files did.
- The hook signal receiver moved from the daemon to the owner (`runtime/execution/signals.ts`, a
  loopback HTTP server with nonce authentication). It needs no Windows change beyond the hook
  command itself, which the gating tests must confirm.
- Claude Code jobs: `agents/claude-code/jobs/{control,launch,terminal-source}.ts` open raw Unix
  sockets (`control.sock`, `owner.sock`) in private directories. These move to `ipcPath` scopes
  with proof.
- Headless turns: done in stage 3 (S3-5). The Windows driver
  (`WINDOWS_HEADLESS_TERMINAL_SOURCE`) uses a token-gated pipe, and the runtime owner ends the
  CLI's own console. The POSIX driver still kills with `process.kill(-pid)`.
- The Codex app-server stop: done in stage 3 (S3-6). `stopCodexAppServer()` in
  `agents/codex/lifecycle/stop.ts` ends its console, never its whole live tree, and the runtime
  waits for the launcher's exit. Detached Codex forks stay off on Windows hosts until a Node
  viewer exists.
- The interactive first prompt budget (`prompt_too_long`) on session creation, which upstream moved
  into the placement service (`sessions/service.ts`) and `sessions/native-creation.ts`.
- `GET /api/host` (`http/routes/host.ts`, `shared/src/api/connection/host.ts`): add `platform` and
  `osBuild` (section 3).

Tests that gate it: the fork's `daemon/test/agents/*` Windows suites (`agent-process`,
`codex-windows-stop`, `headless-windows`, `windows-agents`), `daemon/test/http/windows-fs-ops`,
`windows-paths` and `windows-worktree-paths`, `daemon/test/git/exec.test.ts`,
`daemon/test/sessions/handoff-budget`, `launch-prompt` and `windows-prompt`, run on Windows with
the fork's Node fake agent (`test/helpers/node-fake-agent.ts`) in place of upstream's bash fake in
`test/helpers/daemon-fixtures.ts`. Manual: Claude Code, Codex, Gemini CLI and OpenCode each create,
take typed input through ConPTY, cancel and resume on a real Windows host.

Main risks: upstream's adapters changed heavily since the fork (Claude Code from 7 to 16 files,
Codex lifecycle rewritten and split), so the fork's adapter code is a reference only. Only Claude
Code was ever checked on real Windows, so the other three adapters' Windows behaviour is unproven.

### Stage 4: CLI and SSH

Delivers `puddle launch` on Windows, daemon installation, supervision and removal, background
frontends, remote access, the CLI as an SSH client, and SSH to Windows hosts.

Reused as is from the fork:

- The SSH client changes in `cli/src/lib/transport/ssh.ts` (`.cmd` unwrapping, BatchMode, hidden
  children) and the refusal of local shell commands in `transport/local.ts`.
- Background frontend and OS integration in `cli/src/cli/detach.ts`, `cli/src/lib/registry.ts` and
  `cli/src/lib/auth/launcher.ts`, and the clean exit in `cli/src/index.ts`.
- The Windows host protocol and helper: PowerShell detection after `ssh host true`, the
  length-framed loader, payload delivery through `tar.exe`, the staged `windows-host.mjs` in a
  private `%TEMP%\puddle-host`, the remote access poll in two round trips, the elevated daemon
  warning, the OAuth callback forward check and the hidden "'true' is not recognized" answer.
- Connector pipe proofs (`connector/src/admin.ts`, `upstream.ts`, `runtime.ts`), and
  `sessions/push-notifications.ts` checking the connector endpoint with `checkIpcEndpoint`.

Rebuilt on upstream seams:

- Daemon installation. Upstream installs through `cli/src/lib/installation/host/**` (`apply`,
  `staging`, `start`, `upgrade`, `remove`, `purge`) and `cli/src/lib/installation/releases.ts`.
  The fork's `windows-install.ts` (zip, `SHA256SUMS`, `tar.exe` with ASCII relative paths, the
  `bin\current` junction, architecture checks) is rebuilt there.
- Daemon supervision. Upstream's daemon supervision is `host/supervision/*`, `host/services.ts` and
  `host/startup/daemon.ts`, with `systemd` or `launchd` in `shared/src/installation/
supervision.ts`. The per-home logon task, its HMAC-keyed name, its principal and action checks,
  `puddle-hidden.exe` and the task, then WMI, then detached start order are rebuilt as a third
  supervision kind, registering the stage 2 supervisor.
- Local start: `cli/src/lib/connection/start.ts` and `frontend.ts` (the fork's `cockpit.ts`), with
  the fork's `windows-attached-daemon.ts` folded into upstream's `connection/attached-daemon.ts`.
- Remote access supervision: `connector/src/supervisor.ts` (`systemctl`, `launchctl`) and the
  `supervisor` enum in `shared/src/api/connection/frontend-remote.ts`.
- Removal: `cli/src/lib/installation/remove-daemon.ts`, `host/removal/**` and the worktree sweep.
- Host operations over SSH (`windowsOps`), which must now cover upstream's host maintenance
  commands that did not exist at the fork point, or refuse them explicitly on a Windows host.

Tests that gate it: the fork's `cli/test/transport/*` (`posix-invariance`, `ssh-spawn`,
`ssh-windows-detection`, `windows-host`, `windows-remote`), `cli/test/installation/windows-*`,
`cli/test/connection/windows-start` and `windows-attached-daemon`, `connector/test/windows-ipc`
and `windows-supervision`, and the end-to-end `cli/e2e/windows-ssh.test.ts` against
`test/helpers/fake-windows-ssh.mjs` with `FAKE_WINDOWS_SSH_SHELL` set to `cmd`, `powershell` and
`bash`. Tests never register real scheduled tasks. The real-host
`cli/ssh-test/windows-host.test.ts` runs when its environment variables are set.

Main risks: upstream's host installation, maintenance and update code (`installation/host/**`,
`host/updates/**`, `updates/**`) is much larger than at the fork point, and each of its POSIX
assumptions (`process.getuid` in about 30 files, `systemctl`, `launchctl`, `/bin/sh`) must be
either given a Windows branch or explicitly refused on Windows. A missed branch fails late, over
SSH, on a real host.

#### Stage 4 work packages (planned 2026-12-07)

Stage 3 ended at application 28.71 (28.40 before the branches were joined). Stage 4 is built in fourteen packages, each reviewed and
checked on Windows and on Linux before the next starts:

- **S4-1** CLI and connector tests runnable on Windows, their gate lists
  (`packages/cli/test/windows-gate.txt`, `packages/connector/test/windows-gate.txt`,
  `packages/cli/e2e/windows-gate.txt`), the POSIX invariance snapshot, and the refusal of local
  shell commands on Windows.
- **S4-2** The CLI as an SSH client from Windows to POSIX hosts (`.cmd` unwrapping, BatchMode,
  hidden children when there is no console).
- **S4-3** The desktop's SSH stderr piped in askpass mode on Windows. This is its own package so
  it can be reverted alone.
- **S4-4** Proven host control and launcher pipes, the `shutdown` request and daemon exit status 75
  (application 28.72).
- **S4-5** Installation primitives: the install lock, junction selectors with repair, receipts and
  the supervision marker.
- **S4-6** The windowless launcher `puddle-hidden.exe` and an unsigned development host archive
  for the current platform.
- **S4-7** The resident supervisor also parents the daemon and the connector (private contract
  version 2).
- **S4-8** Starting the supervisor: logon task, then WMI, then detached. `--start-daemon` on
  Windows. The update worker is refused.
- **S4-9** The local Windows installer and the stable interpreter path
  `bin\current\bin\node.exe`.
- **S4-10** `puddle launch` on a Windows machine end to end: foreground, background, list, kill,
  refresh and logs.
- **S4-11** Coordinated removal without purge. Automatic release collection is held.
- **S4-12** Update refusals and an upgrade that runs only when no session is live.
- **S4-13** The connector and remote access (a new application minor taken when it lands, supervisor value `windows`).
- **S4-14** SSH from any client to a Windows host.

A Windows host at the end of stage 4 refuses, with a message that names the reason:

- Managed host updates, runtime install and upgrade, and `puddle updates --continue`, `--recover`
  and `--cancel`. There is no Windows update worker lifetime yet (question 6 below).
- `puddle upgrade daemon` while a session is live, or while an update or removal record exists.
- `puddle remove daemon --purge`, and the legacy removal script.
- Remote access on a home with no logon task (`detached`).
- Hosts whose PowerShell runs in ConstrainedLanguage mode.
- Homes created by the fork's port. They are recognised and never rewritten, and the message names
  a manual removal.

Tests never register a real scheduled task, never start a real WMI process and never open a real
SSH connection. Those steps are manual and are listed in the acceptance record.

### Stage 5: web UI

Delivers native Windows path rendering, file links, ConPTY mode in the browser terminal, Windows
keyboard conventions and the Windows refusal messages.

Reused as is from the fork, all behind a Windows host or Windows client check:

- `web/src/lib/host-path.ts` and its uses in `lib/tildify.ts`,
  `features/explorer/explorer-paths.ts`, editor tab labels, session display and the path dialogs.
- File links and UNC refusal in `features/terminal/links/file-link-buffer.ts` and
  `file-link-paths.ts`.
- `windowsPty: { backend: 'conpty', buildNumber }` in `features/terminal/Terminal.tsx`, fed by
  `osBuild`.
- The refusal messages (`lib/transport/windows-refusals.ts`) and the remote access availability in
  `features/settings/remote-access/RemoteAccessSection.tsx`.
- The Windows-only keyboard rules (Ctrl for ⌘ defaults, a focused terminal keeps plain Ctrl+letter
  chords), in `lib/navigation/hotkeys.ts`, `features/shell/HotkeysHost.tsx` and
  `features/editor/monaco/editor-keybindings*.ts`.

Rebuilt on upstream seams:

- `lib/client-platform.ts`, the spelled-out labels, the AltGr guard, the Ctrl defaults and the
  terminal rule are keyed on Windows browsers only, as the fork's follow-up `52b7da54` decided.
  Linux and macOS clients keep upstream's behaviour. This is built and tested as one commit on
  the `windows-keyboard` branch (`15ef5504`) and is picked onto this branch in stage 5.
- `features/explorer/explorer-context.tsx` was reduced upstream into
  `use-explorer-{navigation,actions,interaction,target}.ts`. The fork's explorer path changes are
  re-applied there.

Tests that gate it: the fork's web unit tests for host paths, links, refusals and hotkeys, and the
upstream web suites unchanged on a POSIX host. Manual: a browser on Windows and a browser on macOS
against a Windows host.

Main risks: low. The work is gated and mostly reused. The risk is a Windows check that leaks into
a POSIX client, which the general-fix split and the POSIX web suites guard against.

### Stage 6: desktop app, packaging and CI

Delivers the Windows release: daemon and CLI zips, `install.ps1`, per-user NSIS desktop installers
for x64 and arm64, in-app updates, optional signing, and Windows CI.

Reused as is from the fork:

- The askpass programme (`desktop/src/ssh-askpass-shim.cs`, `askpass-prompt.ts`,
  `scripts/askpass-shim.mjs`) replacing the `/bin/sh` script that `desktop/src/ssh-askpass.ts`
  writes.
- The Windows menu without plain Ctrl+letter accelerators (`windows-menu.ts`) and the installer
  selection by architecture and publisher (`update-target.ts`).
- Packaging: `scripts/build-tarball.mjs` and `scripts/build-cli-tarball.mjs` (both reject
  anything but Linux and macOS today), `scripts/lib/node-runtime.mjs`, `scripts/install-ci.mjs`,
  `scripts/stage-installers.mjs`, the fork's `scripts/install-cli.ps1`,
  `scripts/check-windows-arch.mjs`, `scripts/lib/windows-sign.mjs`, and serving `install.ps1` from
  `deploy/remote/Caddyfile.app`.
- CI: Windows x64 and `windows-11-arm` jobs in `.github/workflows/ci.yml` under PowerShell, and
  the Windows release matrix in `.github/workflows/release.yml`.

Rebuilt on upstream seams:

- `desktop/electron-builder.yml` (NSIS per-user target), `desktop/src/main.ts` (now composed from
  `src/windows/**`, which is multi-window, not the OS) and
  `cli/src/lib/installation/desktop-update.ts`, which selects macOS ZIP or Linux AppImage and
  applies updates with `/bin/sh`. The verified NSIS installer performs the replacement on Windows.
- `cli/src/lib/installation/standalone-cli.ts` (the `current` link becomes a junction) and
  `cli/src/lib/installation/component-versions.ts` (`RELEASE_PROTOCOLS` gains the release that
  first carries the Windows protocol minors).
- Keep the Windows helper out of `scripts/install-cli.sh`'s required assets, as the fork learned
  (`e60f02ce`): older releases lack it.

Already landed on `windows-native`: `.gitattributes` keeping LF in every checkout (fork `fa074e9f`)
and `AGENTS.md` in `.prettierignore` (fork `0b27422c`). The reconciliation filed both under this
stage.

Tests that gate it: `cli/test/installation/windows-release-scripts.test.ts`, the
`check-windows-arch` test as the release workflow runs it, the standalone installer tests,
`install.ps1` tests, and a full CI run on both Windows runners. Manual: install, update in place
and uninstall on a clean Windows machine, x64 and arm64.

Main risks: nothing in this stage has ever run for real (the fork's status report). CI on GitHub's
Windows runners, arm64 hardware and signing credentials are all external dependencies.

## 3. Protocol

The fork's protocol 25.7 was never released, and upstream used 25.7 independently on 2026-11-03
for host update authority. Upstream is now at application protocol 28.36 and runtime protocol
1.2. Every fork wire change is therefore re-done as new minors after 28.36, following
`packages/shared/PROTOCOL.md`: additive changes only, `PROTOCOL_VERSION` in
`shared/src/protocol.ts` bumped in the same commit as the schema, the version assertion in
`shared/test/api.test.ts` updated, a CHANGELOG.md note, an "Application 28.N" entry prepended to
PROTOCOL.md stating runtime, database and remote-framing impact, and newer clients
feature-detecting through `supportsApplicationFeature` against the introducing version.

Each change lands with the stage that needs it. The minor numbers are assigned in landing order
and depend on what upstream releases meanwhile, so the table names the change, not the number.

| Change                                                                                                                                                                                         | Where                                                                                                            | Stage | Kind                                                  |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | ----- | ----------------------------------------------------- |
| Optional `platform` (the daemon's `process.platform`) and, on Windows, `osBuild` on `GET /api/host`. Absent `platform` means a POSIX host on an older daemon.                                  | `shared/src/api/connection/host.ts`, `http/routes/host.ts`                                                       | 3     | application minor                                     |
| Native canonical absolute paths from a Windows daemon (`C:\Users\a\repo`), root-relative paths always with `/`, either separator accepted on input. A documentation change on existing fields. | PROTOCOL.md                                                                                                      | 3     | application minor (meaning stated for a new platform) |
| Error code `invalid_name` (400) for names Windows cannot store. Upstream already uses `invalid_name` for untitled drafts in `http/routes/profiles.ts`, so the entry must state the new cause.  | file routes, accounts                                                                                            | 3     | application minor                                     |
| Error code `path_busy` (409, `details.cause` is `EBUSY`, `EPERM` or `EACCES`)                                                                                                                  | file routes                                                                                                      | 3     | application minor                                     |
| Error code `source_not_removed` (409) for a cross-drive move that could not remove its source                                                                                                  | file routes                                                                                                      | 3     | application minor                                     |
| Error code `unsafe_repository` (400) for a repository refused by git `safe.directory`                                                                                                          | repos, worktrees                                                                                                 | 3     | application minor                                     |
| `worktree_busy` gains an open-handle cause                                                                                                                                                     | `http/routes/repos.ts`                                                                                           | 3     | application minor                                     |
| Error code `prompt_too_long` (400) for an interactive first prompt beyond the Windows command line                                                                                             | session creation                                                                                                 | 3     | application minor                                     |
| Host control `shutdown` request, answered `shutting_down`. Older daemons answer `invalid_control`.                                                                                             | `shared/src/node/host-control.ts`, `security/control.ts`                                                         | 2     | application minor (private control channel)           |
| Optional `challenge` on the host control `open` and `shutdown` requests, and `proof` on `authority`, `shutting_down` and `error` answers. POSIX exchanges unchanged.                           | same                                                                                                             | 1     | application minor (private control channel)           |
| Proof before secret on `runtime:<id>`: the daemon's runtime client sends a challenge and checks the owner's proof before its `hello` carries the launch secret.                                | `shared/src/runtime/protocol.ts`, `runtime/transport/client.ts`, `runtime/host.ts`, `runtime/huddle/transport/*` | 2     | runtime minor (1.3), new for the rebuild              |
| A Windows supervisor kind in runtime supervisor records (proposed `windows`)                                                                                                                   | `shared/src/runtime/storage.ts`                                                                                  | 2     | runtime storage change, stated in the runtime entry   |
| A Windows daemon supervision kind and remote access status supervisor value (the fork's `task_scheduler`)                                                                                      | `shared/src/installation/supervision.ts`, `shared/src/api/connection/frontend-remote.ts`                         | 4     | application minor (ignorable enum value)              |
| Remote access availability `unsupported`, if any Windows configuration still cannot offer it                                                                                                   | `frontend-remote.ts`                                                                                             | 4     | application minor                                     |
| Launcher pipe `shutdown` (answered `stopping`) for background frontends                                                                                                                        | `cli/src/lib/auth/launcher.ts`                                                                                   | 4     | private, documented in PROTOCOL.md                    |
| The supervisor's private pipe (`supervisor` scope): one `{v: 1, t: status, start-runtime, stop-runtime, runtimes, shutdown, challenge}` per connection, answered with `proof` (landed in S2-8) | `shared/src/api/connection/supervisor-control.ts`                                                                | 2     | private, documented, with its own version             |
| Connector pipes accept an optional first `{t: challenge}`, answered `{t: proven, proof}`                                                                                                       | connector                                                                                                        | 4     | private, documented                                   |
| Daemon exit status 75 when the home's control pipe is already served                                                                                                                           | `daemon/src/index.ts`                                                                                            | 2     | documented behaviour                                  |

Remote protocol and connector allowlists stay unchanged. The database schema is not expected to
change. If a stage finds otherwise, it states the migration in its PROTOCOL.md entry.

## 4. Comparison with the WSL2 frontend plan

### What each approach supports

| Capability                         | Native port (this plan)                                                                                             | WSL2 frontend ([windows-frontend.md](windows-frontend.md))                                            |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Windows as a client                | Yes: desktop app and native CLI                                                                                     | Yes: desktop app. A native Windows CLI is mentioned but its distribution is open                      |
| Windows as a host                  | Yes: daemon and owners run on Windows                                                                               | No: native hosting is out of scope. The host is Linux inside WSL2                                     |
| Where agents and files live        | Windows user profile and file system, Windows agent installations                                                   | Linux file system inside the chosen distribution, Linux agent installations                           |
| Terminals                          | ConPTY with PowerShell 7 or 5.1                                                                                     | Linux PTYs with the Linux user's shell                                                                |
| SSH from Windows to other hosts    | Yes, Windows OpenSSH client (no ControlMaster) with a Windows askpass                                               | Yes, same constraints and the same askpass need                                                       |
| SSH from other machines to Windows | Yes, through the Windows OpenSSH server, whatever its default shell                                                 | No. WSL is reached through `wsl.exe`, not SSH                                                         |
| Installers and updates             | Daemon and CLI zips, `install.ps1`, per-user NSIS desktop for x64 and arm64, in-app update                          | Per-user NSIS desktop for x64 first. Linux archives inside WSL. arm64 later                           |
| Remote access                      | Connector on the Windows host, supervised by the resident supervisor                                                | Connector on the Linux host, unchanged                                                                |
| GPU, CUDA and native toolchains    | Windows toolchains run natively: MSVC, the Windows SDK, CUDA for Windows, DirectX, MiKTeX, Windows Python and Conda | Linux toolchains. CUDA works through WSL's GPU support. Windows-only toolchains are unavailable       |
| Claude in Chrome                   | Works with sessions on this machine, since Claude Code runs natively next to Chrome                                 | Does not work with WSL-hosted sessions, since Claude Code's Chrome integration does not work from WSL |
| Process lifetime                   | Logon task and resident supervisor. Owners survive daemon restarts, not logoff                                      | systemd user manager inside WSL. Bounded by WSL's own lifetime, which the plan leaves open            |
| Upstream SPEC                      | Contradicts the non-goal "Native Windows hosts" (SPEC.md §1, "Non-goals (v1)")                                      | Consistent with it                                                                                    |

The Claude in Chrome row matters for the decision. A session hosted on the Windows machine runs
Claude Code as a Windows process, so it can drive the user's Chrome on that machine. A session
hosted in WSL cannot, and no change on the Windows client side fixes that. Native hosting is the
only way for Puddle sessions on a Windows machine to use Claude in Chrome. The same holds for any
other tool that must run as a Windows process: Windows-only build toolchains, Windows GUI testing,
and editors or debuggers that only attach to Windows processes.

### Where they conflict

Shared files both plans change:

| File                                                                                                          | Native port                                                            | WSL2 frontend                                                                          |
| ------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `cli/src/lib/transport/transport.ts`, `transport/open.ts`                                                     | Adds `win32` transports (local Windows host and SSH to a Windows host) | Adds a WSL transport and typed `local`, `ssh` and `wsl` targets                        |
| `desktop/src/main.ts`, `recent-hosts.ts`, `reopen.ts`                                                         | "This computer" starts the local Windows host with `startLocal()`      | "This computer" opens WSL selection and must never call `startLocal()` against Windows |
| `cli/src/lib/connection/start.ts`, `connect.ts`, `frontend.ts`                                                | Windows start path, attached daemon                                    | WSL connection composition beside them                                                 |
| `shared/src/node/security.ts`, `cli/src/lib/auth/launcher.ts`                                                 | HMAC pipe names, challenge and proof, home DACL                        | Asks for current-user ACLs on authority files and pipes, reparse point handling        |
| `desktop/src/ssh-askpass.ts`                                                                                  | Windows askpass programme                                              | Windows askpass programme                                                              |
| `cli/src/lib/installation/desktop-update.ts`, `desktop/electron-builder.yml`, `.github/workflows/release.yml` | NSIS, per-architecture installers, signing                             | NSIS, x64 first, signing                                                               |
| `cli/src/lib/installation/bootstrap.ts`, `paths.ts`, `host/file-manager.ts`                                   | Windows paths as host paths                                            | Windows paths only at explicit boundaries, never as host paths                         |
| SPEC.md, PROTOCOL.md                                                                                          | New protocol minors, Windows host section                              | No new public protocol assumed                                                         |
| CI                                                                                                            | Builds and tests the daemon natively on Windows                        | Splits CI so a Windows client build need not compile Linux-only daemon dependencies    |

Assumptions that contradict each other:

- **What "local" means on Windows.** Here it is the Windows host. There it is never Windows, and a
  Windows `PUDDLE_HOME` must not become host state.
- **Whether Windows paths are host paths.** Here they are canonical host paths on the wire. There
  they exist only at import, download, reveal and editor boundaries.
- **Process supervision.** Here a Task Scheduler logon task and a resident supervisor stand in for
  systemd. There a working systemd user manager is required for any support claim.
- **Protocol.** Here the port needs several application minors and a runtime minor. There no new
  public protocol is assumed.
- **Scope of the Windows release.** Here x64 and arm64, CLI and desktop, from the start. There x64
  desktop first, arm64 and a Windows CLI later.

They agree on more than they conflict: the per-user NSIS installer, the Windows askpass helper,
no-ControlMaster SSH, Windows ACLs for client state, keyboard handling, notifications, and the
Linux and macOS behaviour staying unchanged.

### What aligning them would take

The decision between these options is the owner's. This document does not make it.

| Option                                     | What it means                                                                                                                                                                                                                                                 | Costs                                                                                                                                                                                                                                                                             |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A. Keep them separate                      | Rebuild the native port on `windows-native` as planned. Upstream pursues WSL independently.                                                                                                                                                                   | Two Windows clients diverge in the shared files above, and every upstream change there is a merge conflict for the fork. Upstream review of a native port is unlikely while SPEC lists native hosting as a non-goal.                                                              |
| B. One Windows client with both host kinds | A typed target model in which "This computer" means the native Windows host, and WSL distributions are a further target kind beside SSH. Stages 1, 5 and 6 (security, web, askpass, NSIS, updates) are built once for both.                                   | Requires upstream to accept native hosting, or at least the target model, which means changing SPEC's non-goal. The desktop host picker, reopen migration and identity cache must handle three kinds. More review surface and more acceptance (both host kinds on real machines). |
| C. Client first, hosting later             | Offer upstream the client pieces the two plans share (stage 1 client security, stage 5, stage 6 desktop and askpass, Windows CI for the client) shaped to fit windows-frontend.md, and keep native hosting on `windows-native` as a later, separate proposal. | Native hosting, and with it Claude in Chrome for Windows sessions and Windows toolchains, waits. The client pieces must be reworked to upstream's target model before the host work can reuse them. The stage order here changes.                                                 |
| D. Native only, offered upstream as is     | Propose the native port to upstream in place of the WSL plan.                                                                                                                                                                                                 | Contradicts upstream's draft and SPEC directly. Users who want Linux toolchains on Windows lose the WSL route unless it is built later. Highest chance of rejection.                                                                                                              |

Whichever option is chosen, three pieces of work are the same and can start without the decision:
stage 1's Windows security layer (both plans need it), the Windows askpass programme, and the
general fixes on `fork-reconcile`.

## 5. Open questions for the owner

1. **Which alignment option (section 4)?** Recommendation: B as the long-term target, reached by
   keeping this plan's stage order. Build stages 1 to 6 on `windows-native`, but write stage 1
   security, the askpass programme and the desktop installer so a WSL target can use them unchanged,
   and open the conversation with upstream about SPEC's non-goal before stage 6, citing Claude in
   Chrome and Windows toolchains.
2. **Who parents a Windows owner (stage 2, question 1)?** Recommendation: the resident supervisor.
   It already exists in the fork, is started outside any SSH job, and keeps owners independent of
   the daemon without a Task Scheduler entry per runtime.
3. **What happens on a Windows host with no supervisor (stage 2, question 2)?** Recommendation:
   upstream's `detached` kind with `host_session` lifetime, started through WMI, with the
   limitation shown, and refusal if WMI is refused. This matches how upstream treats managerless
   POSIX hosts.
4. **One ConPTY helper per owner, or a prebuilt helper executable (stage 2, question 3)?**
   Recommendation: a prebuilt executable compiled from the fork's C# at build time, as
   `puddle-hidden.exe` already is. It removes the per-owner PowerShell cost and the `Add-Type`
   dependency, at the price of one more signed binary.
5. **How is an owner stopped gracefully (stage 2, question 5)?** Recommendation: a new runtime
   protocol request, authenticated like `stop`, sent by the daemon or relayed by the supervisor,
   so there is one stop path on every platform.
6. **Are managed host updates part of the first Windows release?** Recommendation: no. Ship
   `puddle upgrade daemon` as the fork did, have update preflight report the Windows lifetime as
   unsupported, and add a Windows update worker lifetime afterwards.
7. **Does arm64 stay in the first release?** Recommendation: build and test it in CI from stage 6
   as the fork did, but do not list it as supported until it has run on real Windows on Arm
   hardware.
8. **Is the fork's supervisor core moved into stage 2 (this plan) or kept in stages 4 and 6 (the
   reconciliation's labels)?** Recommendation: stage 2, and update the "where it landed" labels in
   the reconciliation record when the commits land.
9. **Which agents must pass real-host acceptance before Windows hosting is called supported?**
   Recommendation: Claude Code and Codex for the first claim, with Gemini CLI and OpenCode listed
   as unverified until each has passed.
10. **Is a pull request against upstream planned, and when?** Recommendation: not before stage 4
    passes on a real host, and only after the alignment decision, so the first proposal shows
    working native hosting rather than a design.

Stage 4 raised these, and work continues on the stated default until one is answered:

11. **Is an upgrade that runs only when no session is live acceptable for the first release?**
    Default: yes. The other choices are refusing every Windows daemon upgrade, or replacing the
    daemon under live sessions after consent, which needs proof of adoption that does not exist
    yet.
12. **Do host control `challenge`, `proof`, `shutdown` and exit status 75 land as application 28.72
    in stage 4?** Default: yes, and the launcher's `shutdown` stays private with no bump.
13. **Is piping the desktop's SSH stderr in askpass mode on Windows the right default (S4-3)?**
    Default: yes, and POSIX stays unchanged.
14. **The PowerShell probe after a failing `ssh host true` is the one change a POSIX host can
    observe.** Default: accept it. The other choices are a flag, or detection by a Windows
    signature only.
15. **Is an unsigned development host archive in stage 4 acceptable, pulled forward from stage 6?**
    Default: yes. Local installs cannot be tested without one.
16. **Supervisor contract version 2 answers version 1 callers.** Default: accept, with no entry in
    `HOST_CAPABILITIES.json`.
17. **Public supervisor value `windows`, or the fork's `task_scheduler`?** Default: `windows`,
    because the resident supervisor parents the connector, not Task Scheduler. Proven host control became
    28.72 when the branches were joined, and the connector takes its own later minor.
18. **May a home with no logon task enable remote access?** Default: no, as POSIX refuses `nohup`.
19. **Removal that retains sessions leaves their owners without a supervisor until reinstall.**
    Default: accept. The other choice keeps the supervisor until no retained owner is left.
20. **Release trees accumulate while collection is held.** Default: accept for the first release
    and log the disk use.
21. **The install lock is not inherited by child processes, and it relies on a share flag libuv
    does not export.** Default: accept, with private random staging directories as the mitigation.
22. **Should the supervisor break its owners away from the logon task's job?** Default: undecided
    until the manual step that stops the task has been run on a real machine.
23. **Is an elevated daemon a warning, as in the fork, or a refusal?** Default: a warning.
24. **Homes created by the fork's port: refuse with instructions, or migrate in place?** Default:
    refuse. A machine that ran the fork needs the manual removal before the first launch.
    Resolved by D55 in `port-home-adoption.md`: adopt the home in place after inspection and
    consent, instead of refusing.
25. **Should a home with a logon task whose supervisor is briefly absent refuse session launches?**
    Default: keep the stage 2 behaviour, which starts a `host_session` owner.

## Later steps

- **2026-12-29, the memory ledger's journal with no links.** The Windows fix for a delete
  pending journal (recorded in the acceptance record under 2026-12-29) left one Linux finding.
  lstat can see the ledger's rollback journal in the middle of its unlink, with a link count of
  0. The check looks once more, and a second look at a later journal in the same state was
  refused as an unsafe file. Plan: reproduce it with the existing probe, prove it with a test
  that drives both observations through an injected lstat, then treat a second look with no
  links as contention on every platform. It goes through the existing bounded wait, and a
  journal still at 0 links when the bound ends is refused with a message that says so. A link,
  a second link, another owner or open permissions stay refused at once. No new sleep, no wire
  change.
