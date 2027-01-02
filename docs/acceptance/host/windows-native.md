# Native Windows hosts and clients

Renumbered on 2026-12-30: the fork application minors 37 to 109 became 47 to 119 (`docs/roadmap/upstream-merge.md` 2.1). Numbers written before that date were rewritten in place, so a build named in an earlier entry reported the old number, ten lower. The numbers this document gives for the two branches before they were joined on 2026-12-08 did not change.

Read again from 2027-01-02: since the fork protocol counter (`docs/roadmap/fork-protocol-counter.md`), application 28.n for n from 47 to 120 reads as fork n. The text below keeps its numbers.

Status, 2026-12-05: stage 1 (shared platform layer) is built on `windows-native` and verified on
Windows 11 x64. Its Linux run shows no regression against upstream. No later stage has been started. Upstream base: v0.5.10
(`5b4f5dd9`). Design intent is in [the roadmap](../../roadmap/windows-native.md). This document
records delivered code and its verification.

**Nothing in this document is a support claim until its row says verified.** The support matrix
and the unverified items below are carried over from the original port on ref `fork/windows-port`
(`docs/windows.md` and `docs/reports/2026-11-06-windows-port-status.md` on that ref) as a ledger
of what has to be re-established. What the fork implemented or tested does not count as verified
on `windows-native`.

Application protocol numbers in this document use the joined numbering. The Windows minors
28.68 to 28.72 were 28.37 to 28.41 on `windows-native` before it was joined with chat mode, so
the commits named here carry the earlier numbers. No release was published with them.

## What `windows-native` holds

Beyond upstream `main` the branch holds the three repository hygiene commits below, the rebuild's
design documents (`e408eb77`, `509a9c7a`) and stage 1, whose commits are listed under its
acceptance procedure.

| Commit     | Change                                                                                                                                                         | Origin                  | Verification                                                                             |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- | ---------------------------------------------------------------------------------------- |
| `d7b141a5` | `.gitattributes` keeps LF in every checkout (CRLF only for `.cmd` and `.bat`) and marks binary assets                                                          | fork `fa074e9f`         | Not recorded here                                                                        |
| `8ba6c522` | `AGENTS.md` added to `.prettierignore`, since a Windows checkout without symlink support writes the link as a one-line text file                               | fork `0b27422c`         | Not recorded here                                                                        |
| `f93a2dae` | `packages/web/scripts/check-chrome-colours.mjs` compares paths with `/` separators so `check-tokens` passes on a Windows development machine, with a unit test | new on `windows-native` | The commit message reports `check-tokens` before and after. Not re-run for this document |

No stage below depends on these commits being verified, but stage 6 should confirm them in its CI
run.

## Stages

| Stage                                                          | State                              | Tests run                                                                                          | Platform                                |
| -------------------------------------------------------------- | ---------------------------------- | -------------------------------------------------------------------------------------------------- | --------------------------------------- |
| 1. Shared platform layer                                       | Built, no regression on Linux      | `@puddle/shared` tests, typecheck, lint on Windows. Full suite, typecheck, lint and build on Linux | Windows 11 x64, Ubuntu 24.04 under WSL2 |
| 2. Terminals and process control through the runtime owners    | Not started                        | None                                                                                               | None                                    |
| 3. Agent adapters, execution providers and file and git routes | Not started                        | None                                                                                               | None                                    |
| 4. CLI and SSH                                                 | Not started                        | None                                                                                               | None                                    |
| 5. Web UI                                                      | Not started                        | None                                                                                               | None                                    |
| 6. Desktop app, packaging and CI                               | Not started (hygiene commits only) | None                                                                                               | None                                    |

## Support matrix carried over

The fork's support matrix, as `docs/windows.md` on `fork/windows-port` stated it. The "Fork status"
column is the fork's own claim, kept for reference. It is not a claim for `windows-native`.

| Area                                    | Fork status                                                                                    | Stage   | Re-verified on `windows-native` |
| --------------------------------------- | ---------------------------------------------------------------------------------------------- | ------- | ------------------------------- |
| Local host (`puddle launch` on Windows) | Supported                                                                                      | 2 to 4  | No                              |
| SSH to a Windows host                   | Supported through the host's OpenSSH server, whatever its default shell (key auth recommended) | 4       | No                              |
| CLI as an SSH client                    | Supported (Windows OpenSSH has no ControlMaster: use key auth)                                 | 4       | No                              |
| Session shells                          | PowerShell 7, else Windows PowerShell 5.1                                                      | 2       | No                              |
| Daemon autostart and crash restart      | Supported: a per-user logon task starts a resident supervisor                                  | 2 and 4 | No                              |
| Remote access connector                 | Supported locally and over SSH, run by the supervisor                                          | 4       | No                              |
| Desktop app                             | Supported (NSIS per-user installers, x64 and arm64)                                            | 6       | No                              |
| Standalone CLI installer                | `install.ps1`                                                                                  | 6       | No                              |
| Architectures                           | Native x64 and arm64 assets, chosen by the operating system's architecture                     | 6       | No                              |
| Code signing                            | Authenticode when the release repository configures it, otherwise unsigned                     | 6       | No                              |

The fork's "Known limitations" list in the same document also carries over unchanged. Each
limitation is restated here only once the stage that owns it is rebuilt and the limitation is
confirmed or removed.

## Never verified on real hardware or software

Every item the fork's status report lists as built but never run for real, or not verified against
real software, or not yet run against a real SSH server, plus its release steps. The "How it will
be verified" column is the plan, not a result.

| #   | Item (from the fork's status report)                                                                                                           | Stage   | How it will be verified                                                                                                         | State        |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| 1   | Windows CI jobs (x64 and `windows-11-arm`) have never run on GitHub Actions                                                                    | 6       | A full CI run on both runners from a pushed branch, linked from this row                                                        | Not verified |
| 2   | The Windows release matrix has never run                                                                                                       | 6       | A release workflow run to a test release repository, artefacts and checksums inspected                                          | Not verified |
| 3   | Native `win32-arm64` builds and operating-system architecture detection are covered by unit tests only                                         | 6       | Install and run the arm64 daemon, CLI and desktop on Windows on Arm hardware, and an x64 process on arm64 choosing arm64 assets | Not verified |
| 4   | Code signing with a certificate is untested                                                                                                    | 6       | A signed release with a test certificate, checked with `Get-AuthenticodeSignature`                                              | Not verified |
| 5   | Azure Trusted Signing is untested                                                                                                              | 6       | A signed release through Azure Trusted Signing, checked the same way                                                            | Not verified |
| 6   | Installing the NSIS desktop installer                                                                                                          | 6       | Manual install on a clean Windows machine, x64 and arm64                                                                        | Not verified |
| 7   | Updating the desktop app from inside the app                                                                                                   | 6       | Install release N, publish N+1 to a test repository, update in place, relaunch                                                  | Not verified |
| 8   | `puddle install desktop`, `puddle upgrade desktop` and `puddle remove desktop` against a real installation                                     | 6       | Run each against a real per-user installation, then check the uninstall entry and files                                         | Not verified |
| 9   | Toast notifications from the desktop app                                                                                                       | 6       | Trigger an attention notification, click it, and check it returns to the exact session                                          | Not verified |
| 10  | Logon autostart: the per-home scheduled task was registered, run, crash-restarted and removed for real, but never started by an actual sign-in | 4       | Sign out and in, then check the supervisor, daemon and owners started from the task                                             | Not verified |
| 11  | Codex on Windows (stores, hooks, quoting, process matching) comes from its source code                                                         | 3       | Real-host acceptance: create, typed input, cancel, resume, hooks                                                                | Not verified |
| 12  | Gemini CLI on Windows comes from its source code                                                                                               | 3       | Same as row 11                                                                                                                  | Not verified |
| 13  | OpenCode on Windows comes from its source code                                                                                                 | 3       | Same as row 11                                                                                                                  | Not verified |
| 14  | Typing a prompt into a running agent session through ConPTY has not been accepted per agent                                                    | 2 and 3 | For each supported agent, type a prompt into a live session from the web UI and from `puddle attach`                            | Not verified |
| 15  | MiKTeX was not installed. Tested with stand-ins                                                                                                | 3       | Compile a LaTeX project with a real MiKTeX installation                                                                         | Not verified |
| 16  | TeX Live was not installed. Tested with stand-ins                                                                                              | 3       | Compile a LaTeX project with a real TeX Live installation                                                                       | Not verified |
| 17  | Real C, C++ and Rust compilers were not installed. Tested with stand-ins                                                                       | 3       | Code runs with MSVC or MinGW, and with rustup's toolchain                                                                       | Not verified |
| 18  | SSH to a real Windows OpenSSH server from a Linux or macOS client                                                                              | 4       | `cli/ssh-test/windows-host.test.ts` run from Linux and from macOS                                                               | Not verified |
| 19  | PowerShell as the Windows server's default shell (fake server only)                                                                            | 4       | The same real-host test with `DefaultShell` set to PowerShell                                                                   | Not verified |
| 20  | Git Bash as the Windows server's default shell (fake server only)                                                                              | 4       | The same real-host test with `DefaultShell` set to Git Bash                                                                     | Not verified |
| 21  | The path used when nobody is logged on (supervisor started through WMI) and its elevation warning                                              | 4       | The real-host test with the user signed out, once with a standard and once with an administrator account                        | Not verified |
| 22  | A non-English Windows (the hidden "'true' is not recognized" answer is matched in English only)                                                | 4       | The real-host test against a Windows installation in another display language                                                   | Not verified |
| 23  | `CHANGELOG.md` was still `[Unreleased]`, no version had been cut                                                                               | 6       | A release containing the port, with its changelog entry                                                                         | Not verified |
| 24  | Protocol 25.7 was unreleased and `RELEASE_PROTOCOLS` had no entry for it. Superseded: the rebuild uses new 28.x minors (roadmap section 3)     | 3 and 6 | Each minor's PROTOCOL.md entry, version assertion and `RELEASE_PROTOCOLS` entry in the released version                         | Not verified |
| 25  | No pull request had been opened against the upstream repository                                                                                | After 4 | Depends on the alignment decision in the roadmap                                                                                | Not started  |

### What the fork did run for real

The fork's status report records these real runs. They were on fork code, so each must be
repeated on `windows-native` before it counts.

| Real run on the fork                                                                                                                                   | Stage | Re-run on `windows-native` |
| ------------------------------------------------------------------------------------------------------------------------------------------------------ | ----- | -------------------------- |
| The full test suite on Windows (from PowerShell) and on Linux                                                                                          | All   | No                         |
| Claude Code on a Windows host                                                                                                                          | 3     | No                         |
| The per-home scheduled task registered, run, crash-restarted and removed                                                                               | 4     | No                         |
| The real-server SSH test against Windows OpenSSH 9.5 with a Windows client, cmd.exe as the default shell, an administrator account, the user signed in | 4     | No                         |
| Unsigned builds working                                                                                                                                | 6     | No                         |

### Added by the rebuild

Items the fork never had, because they come from upstream's runtime owners or from the roadmap.

| #   | Item                                                                                                          | Stage   | How it will be verified                                                                                                         | State        |
| --- | ------------------------------------------------------------------------------------------------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| R1  | A Windows `puddler` owner survives a daemon kill and restart and is adopted over a proven `runtime:<id>` pipe | 2       | Automated test on a Windows runner, and manually on a real host with a live agent                                               | Not verified |
| R2  | A Windows owner survives the SSH session that launched it ending, and a supervisor restart                    | 2 and 4 | Real-host test over Windows OpenSSH                                                                                             | Not verified |
| R3  | A killed owner's consoles are reaped from its own record and nothing else is                                  | 2       | Automated test, plus a manual check that a GUI programme started from the session survives                                      | Not verified |
| R4  | A squatted `runtime:<id>` pipe never receives the launch secret                                               | 2       | Automated test with a second local account creating the pipe first                                                              | Not verified |
| R5  | Terminal start-up time and memory per owner with the ConPTY helper                                            | 2       | Measured medians and tails for 1, 10 and 30 live owners, recorded here                                                          | Not measured |
| R6  | Claude in Chrome works with a Puddle session hosted natively on the Windows machine                           | 3       | Manual: a Claude Code session on the Windows host drives Chrome on that machine. A WSL-hosted session is checked as the control | Not verified |
| R7  | Claude Code's Chrome integration does not work from WSL, as the roadmap's comparison relies on                | None    | Checked against Claude Code's current documentation and with a WSL-hosted session, recorded here with the Claude Code version   | Not verified |

## Acceptance procedures

Each stage's procedure is filled in when the stage is built. Until then its block is a marked
placeholder that lists the checks the roadmap names. It contains no results.

All Windows commands run from PowerShell, never Git Bash, as the fork's testing rules require.
Record for every run: the commit, the Windows edition, version and build, the architecture, the
PowerShell version, Node's version and the result.

### Stage 1: shared platform layer

Built. Every module is in `packages/shared` and nothing in the daemon, CLI or desktop calls the new
Windows code yet, so the stage has no user-visible behaviour.

| Commit     | Change                                                                                                        |
| ---------- | ------------------------------------------------------------------------------------------------------------- |
| `a4a58e0c` | `syncPrivateDirectory` checks the directory but does not flush it on Windows                                  |
| `f8e9ed21` | The two installation tests that assert POSIX mode bits skip only those assertions on Windows                  |
| `6b50f674` | Platform foundation: `host-path.ts`, `environment.ts`, `executables.ts`, `rename.ts`, `windows-spawn.ts`      |
| `c1d19274` | Task Scheduler and WMI (`windows-tasks.ts`) and Windows architectures (`windows-arch.ts`)                     |
| `cb6d68aa` | The process table (`windows-process-table.ts`), PE subsystems and stopping process trees (`processes.ts`)     |
| `1afb7c63` | Home ACLs (`windows-acl.ts`), HMAC pipe names, server proofs and the home check in `security.ts`              |
| `c56eb473` | Review: a deleted account's entry is removed by SID, and the home refusal names what could not be removed     |
| `6e069226` | Review: a home that was shared while it held anything is restricted and refused, never repaired and adopted   |
| `9c35b653` | Review: a verified home is checked again when another folder stands at its path                               |
| `84a88312` | Review: a runtime pipe counts as served only while a process of this user runs that runtime                   |
| `b81a112e` | Review: the IPC key and nonce are published whole by hard link, and a failed write removes its temporary file |
| `0f6bb0ec` | Review: the fork's design record, `docs/windows.md`, which the code comments cite                             |

#### Run

| Check                                           | Where                                                                      | Result                                                   |
| ----------------------------------------------- | -------------------------------------------------------------------------- | -------------------------------------------------------- |
| `pnpm exec vitest run --project @puddle/shared` | Windows 11 Pro 10.0.26300, x64, Windows PowerShell 5.1.26100, Node 24.14.1 | 53 files passed, 1 skipped. 415 tests passed, 14 skipped |
| `pnpm typecheck`                                | Same machine                                                               | Passed                                                   |
| `pnpm lint`                                     | Same machine                                                               | Passed                                                   |

Run on 2026-12-05 at commit `0f6bb0ec`, from Windows PowerShell. Before the review fixes the same
suite had 51 files and 398 tests passing.

The Windows-only cases change real folder permissions with `icacls` and .NET inside temporary
folders, serve real named pipes and read this process's owner. Every other Windows tool (Task
Scheduler, WMI process creation, the process table in the tree tests) is a recorded stand-in. No
scheduled task was registered and no daemon, owner or desktop app was started.

#### Not yet run

- Linux, 2026-12-05, Ubuntu 24.04 under WSL2, Node 22.23.5, at `d9b42481`: typecheck, lint and build pass. The
  full suite passes 727 of 746 test files (5,262 tests), with 17 files skipped and 2 failing:
  `daemon/test/huddle/authoring/executable.test.ts` and
  `daemon/test/updates/continuity/legacy-transition.test.ts`. Both fail the same way on unmodified upstream
  v0.5.10 in this environment, so they are not caused by this branch. Upstream at v0.5.10 passes 712 of 733
  files here, and its other failures are timing-dependent tests that pass when run alone.
- The full suite has not been run on Windows for this stage. On unmodified upstream it fails 330 of 733 files
  on Windows, since upstream has no Windows host support, and stage 1 changes no daemon or CLI code.
- The full `pnpm test` on either platform. Only the `@puddle/shared` project was run.
- A run with a second local Windows account (a real squatter on a pipe name, or a handle held
  from while a home was shared). These cases are covered with stand-ins only.
- Exercising every existing `ipcPath` user against proven pipes on Windows, which needs the
  challenge and proof wiring deferred below.

#### POSIX invariance

The review found no POSIX regression at `1afb7c63`. The review fixes change only Windows branches
and Windows-only modules (`windows-acl.ts`, `windows-process-table.ts`). The bodies of
`privatePath`, `checkIpcEndpoint`, `privateDirectory`, `initialisePrivateHome`, `atomicPrivateJson`,
`syncPrivateDirectory`, `readPrivateJson`, `ipcPath`, `listenPrivate` and `jsonLines` were compared
mechanically between `1afb7c63` and `0f6bb0ec` and are identical. Two functions that POSIX can
reach changed, and neither exists on `origin/main`: `rotateIpcNonce` is now async, and `homeSecret`
(reached through `ipcProof`) publishes by hard link. The posix-invariance snapshot of SSH commands
is not on this branch yet (see below).

#### Fork pieces deferred out of stage 1

- `windows-pipes.ts`, the challenge and proof exchange on the client side.
- `windows-supervision.ts`, the resident supervisor's shared helpers.
- `supervisor-control.ts`, the supervisor's private pipe contract.
- The host control challenge on `open` and `shutdown` and its proof check in `host-control.ts`.
- Every wire schema change, including the optional `challenge` and `proof` fields of host control.

#### Roadmap stage 1 items not in this build

The roadmap also lists these under stage 1. None is on the branch yet: the Windows boot identity
(`installation/boot.ts`), the Windows installation lock (`host/installation/lock.ts`), the reparse
point refusal in `security/claims.ts` and `runtime/resources/host/storage.ts`, the daemon's home
handling in `config.ts` and `paths.ts`, the start-up switch for `NoDefaultCurrentDirectoryInExePath`
in the CLI, daemon and runtime entry points, the posix-invariance snapshot and the process guard's
Windows sweep.

#### Differences from the fork

- **Shared homes.** The fork gave a home outside the profile that other accounts could open the
  protected DACL, then adopted it once every entry was the user's, and replaced its IPC key and
  nonce. Stage 1 always sets the protected DACL, even while one of the home's pipes is served,
  but adopts the home only if Puddle created it or it is empty once restricted. Refused now and
  accepted by the fork: an existing home outside the profile whose DACL admits other principals
  and that holds any entry, and a home whose `unverified` marker reads `shared` from an earlier
  repair, even once its planted entries are removed. The refusal asks the user to stop any Puddle
  running from it, move it aside and let Puddle create it again. Homes inside the profile, homes
  already owner-only and fork homes repaired on an earlier run are unaffected.
- **No rekey, and no served-pipe check in the home check.** With no repair of a non-empty home
  there is nothing to rekey. The fork's served-pipe check guarded that rekey over `host`,
  `install`, `supervisor` and `remote`, and the port first extended it over `runtime:<id>`,
  `remote-<profile>` and `remote-write-<profile>`. After the review it guards only
  `rotateIpcNonce`, over the runtime endpoints.
- **`rotateIpcNonce`.** The fork replaced the nonce unconditionally. Stage 1 keeps it while a
  runtime owner serves its pipe, because owners outlive the daemon and keep the name they started
  with. A served `runtime:<id>` name counts only while a process running as the current user has
  that runtime's `--runtime <id>` on its command line, read from the process table and
  `Win32_Process.GetOwnerSid`. It is async and keeps the nonce when it cannot tell.
- **icacls removal.** The fork removed every foreign principal in one icacls command, which fails
  whole on a SID that maps to no account (status 1332). Stage 1 removes each principal with its
  own call after cutting inheritance, purges the SIDs icacls refuses through .NET by SID, and
  names in the refusal any principal that still could not be removed.
- **Verified homes.** The fork remembered a verified home by its path. Stage 1 remembers the
  folder's identity (`dev:ino`) and checks again when another folder stands at the path.
- **IPC secrets.** The fork created the key and nonce with an exclusive open and wrote them
  afterwards, so an interrupted creator left an empty file that blocked every pipe name. Stage 1
  publishes them whole by hard link and removes its temporary file when a write fails.
- **`syncPrivateDirectory`** gained a Windows branch that checks the directory and skips the
  flush. Upstream added the function after the fork point.
- **Tests.** The owner-only fixture test makes its home owner-only first, the wire-schema case of
  the proof test waits for the protocol change, and tests sit under `test/platform`,
  `test/processes` and `test/security`.

#### Known limitations

| Limitation                                                                                                                                                                                      | Closed by                                      |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| A served runtime pipe is judged by its owner process, not by a proof from the pipe server. A `TODO(stage 2)` in `security.ts` marks the check to replace                                        | Stage 2 (runtime protocol 1.3)                 |
| No Windows runtime owner exists yet, so the check that recognises one is tested with stand-ins only                                                                                             | Stage 2                                        |
| Windows clients do not yet check a pipe server's proof before trusting it, and callers still check endpoints with `privatePath`                                                                 | The stage that lands the deferred wire changes |
| Nothing outside `packages/shared` uses the stage 1 helpers                                                                                                                                      | Stages 2 to 4                                  |
| A refused shared home must be moved aside by hand                                                                                                                                               | By design                                      |
| IPC secrets need hard links. A volume without them (FAT, exFAT) cannot hold a home outside the profile anyway, because it has no ACLs and the home check refuses it (not tried on this machine) | By design                                      |

### Stage 2: terminals and process control through the runtime owners

> **Placeholder: stage not built.** Planned checks: the moved ConPTY, compile and notebook stop
> suites on Windows, the upstream runtime suites on Windows, rows R1 to R5, and a manual session
> on a real host in which a PowerShell terminal is started, a GUI programme and a
> `Start-Process` child are launched from it, the daemon is killed and restarted, and the session
> is stopped. Results: none.

### Stage 3: agent adapters, execution providers and file and git routes

> **Placeholder: stage not built.** Planned checks: the Windows agent, file route, git and prompt
> budget suites with the Node fake agent, rows 11 to 17 and R6, and `GET /api/host` reporting
> `platform` and `osBuild` to a client that feature-detects them. Results: none.

### Stage 4: CLI and SSH

> **Placeholder: stage not built.** Planned checks: the transport, installation, connection and
> connector suites, `cli/e2e/windows-ssh.test.ts` with each fake default shell, the real-host
> `cli/ssh-test/windows-host.test.ts`, rows 10 and 18 to 22, and R2. Results: none.

### Stage 5: web UI

> **Placeholder: stage not built.** Planned checks: the web unit suites on a POSIX and a Windows
> client, and a manual pass with a browser on Windows and a browser on macOS against a Windows
> host covering paths, links, ConPTY rendering, keyboard shortcuts and refusal messages. Results:
> none.

### Stage 6: desktop app, packaging and CI

> **Placeholder: stage not built.** Planned checks: CI on both Windows runners, the release
> workflow, the release script and architecture tests, and rows 1 to 9, 23 and 24. Results: none.

## Stage 2 progress

Stage 2 is built in nine packages, in order. Each entry records what the package built, what was
run and where, and what is not verified. Nothing here is a support claim.

### Windows baseline of the daemon test project

Measured on 2026-12-05 on Windows 11 x64 with Node 24.14.1, at `507b3e7e` (stage 1 plus the
process guard), before any terminal or process work:

| Daemon test project | Files | Tests |
| ------------------- | ----- | ----- |
| Pass                | 158   | 1,504 |
| Fail                | 254   | 1,301 |
| Skipped             | 17    | 180   |

The run took 1,006 seconds. No test process was left running afterwards and the run's temporary
directory was removed. Passing files by area: agents 21 of 38, compilation 3 of 7, db 6 of 7, host 14
of 46, http 10 of 15, huddle 39 of 105, integration 0 of 1, network 2 of 4, notebooks 7 of 7, pty 19
of 22, puddlang 0 of 2, runtime 20 of 81, security 4 of 6, sessions 7 of 24, storage 4 of 10,
updates 15 of 46, worktrees 2 of 6.

The baseline was taken from the repository root with

```sh
node node_modules/vitest/vitest.mjs run --project daemon \
  --reporter=default --reporter=json --outputFile=daemon-win-baseline.json
```

calling Vitest through `node` rather than `pnpm`, whose `.cmd` shim runs into the 8,191-character
command line limit of `cmd.exe` once test files are listed. A file counts as passing when its JSON
result has status `passed` and at least one passing test, so a file whose tests are all skipped on
Windows is not in the gate.

The 158 passing files are the daemon gate for stage 2. They are listed, one path per line from the
repository root, in [`packages/daemon/test/windows-gate.txt`](../../../packages/daemon/test/windows-gate.txt).
Run alone they all pass (1,055 tests, 165 seconds). The S2-1 review added the guard's
`process-guard-load.test.ts`, making 159. To run the gate alone on Windows, in three
shards of a few minutes each (Git Bash, from the repository root):

```sh
for shard in 1/3 2/3 3/3; do
  node node_modules/vitest/vitest.mjs run --project daemon --shard=$shard \
    $(tr '\n' ' ' < packages/daemon/test/windows-gate.txt)
done
```

Every later package must keep the gate fully green and add the files it makes pass to that list
(kept sorted), so the gate only grows and a file that drops out shows in the list's diff. The
figures above are the measure each package is compared with.

The daemon gate assumes Developer Mode (2026-12-09). This machine has it on, and some gated files
still make file symlinks with no Windows guard, for example `huddle/definitions.test.ts`,
`huddle/state/revisions.test.ts`, `runtime/ownership/claims.test.ts` and
`updates/remote/staging.test.ts`. Without Developer Mode they fail with `EPERM`. A new gated file
uses `test/helpers/links.ts` instead: a junction for a folder link, and a file link case that skips
when `fileLinksAvailable()` finds no right to make one.

### S2-1 Daemon test harness on Windows

- Built (`507b3e7e`): the daemon test project resolves `@puddle/shared/node/platform` to the shared
  source, and gains a process guard. Each file's registered teardowns run after it. On Windows every
  run gets its own temporary directory, and a process that still names that directory when the run
  ends is stopped and fails the run. Off Windows the guard does nothing.
- Run on Windows: the guard's own 14 tests, the shared tests (53 files, 415 tests), typecheck and
  lint pass. A deliberately leaked child process that ignored termination was named, stopped, and
  failed its run. The full daemon project ran to completion with the guard in place (the baseline
  above).
- Differences from the fork: the guard's helpers take an injected process table so they can be
  tested, and a process matches a run only when its command line holds the whole run directory path,
  where the fork matched any substring. The fork's helpers for stopping terminals in fixtures arrive
  with the terminal seam in S2-4.
- Review fixes: the run sweep reads forward-slash, doubled-backslash and `file:///` spellings of
  the run directory alike; a process table that cannot be read at the end of a run fails the run
  and still removes its directory; the setup file loads only a dependency-free teardown registry up
  front, so a test file's `vi.mock` of `node:fs` or `node:child_process` reaches the shared platform
  modules on every OS (the Windows sweep is loaded after the file); and the gate list is checked in.
- Not verified: the Linux run of this package (the full daemon suite before and after, expected
  unchanged) is recorded with the package that follows it.

### S2-2 Runtime protocol 1.3: proof before secret, authenticated shutdown, endpoint checks

- Built: runtime protocol 1.3 with the `challenge` and `shutdown` requests and the `proven`
  response. On Windows the daemon's runtime client sends a challenge as the first frame and sends
  `hello` with the launch secret only after the owner proves it can read the home (otherwise it
  closes and throws `RuntimeServerUnproven`). POSIX clients still send `hello` first, and a POSIX
  owner answers `challenge` with `invalid_request` without creating `ipc-key`. Any holder of the
  launch secret can stop an owner with `shutdown` (`RuntimeClient.requestShutdown`), which runs the
  same stop path as SIGTERM in `puddler`. The owner-side checks live in
  `runtime/transport/launch-authority.ts`, which `RuntimeHost` delegates to. Huddle launch and
  recovery are refused on Windows with `huddle_runtime_unavailable` before anything is dispatched or
  connected to. Every `privatePath(ipcPath(...))` client now calls `checkIpcEndpoint`, which is the
  same check on POSIX. `rotateIpcNonce` probes each served runtime pipe with the new
  `proveRuntimePipe` instead of reading the process table, which closes stage 1's `TODO(stage 2)`.
  The runtime fixture gains `fixtureCommand` and `stopFixtureProcess`, and on Windows the test
  daemon also stops on a `stop` line on its stdin.
- Run on Windows: the new daemon files `runtime/transport/client-proof.test.ts` (real named pipes,
  including the POSIX invariance case, where an injected POSIX client sends `hello` first byte for
  byte, and the one-account squatter R4: a server on the runtime pipe name answering without a valid
  proof receives the challenge and nothing else), `runtime/transport/launch-authority.test.ts` and
  `runtime/lifecycle/windows-huddles.test.ts` pass and joined the gate (162 files). The shared tests
  (53 files, 425 tests, including `proveRuntimePipe` and `rotateIpcNonce` against proving,
  squatting, silent and closing servers), typecheck, lint and the whole daemon gate in three shards
  (162 files, 1,075 tests passed and 6 skipped) pass.
- Not verified: the cases added to `runtime/host.test.ts` (a real POSIX owner refusing
  `challenge`, stopping on `shutdown` with its controller attached, refusing a wrong secret, and an
  in-process owner with the Windows handshake injected) run only on Linux and macOS, so they wait for
  the Linux re-check. No `RuntimeHost` starts on Windows yet: the runtime protocol's host paths
  accept only `/`-rooted paths, so a Windows `launch.json` does not parse (recorded in the plan's
  deviations). The second-account squatter test stays manual.

### S2-3 Prebuilt ConPTY helper and console stop primitives

- Built: the ConPTY helper is now a prebuilt executable, `puddle-conpty.exe`, compiled from one
  source file (`packages/daemon/src/pty/conpty-helper.cs`, the fork's C# moved verbatim) by the
  .NET Framework 4 `csc` that ships with Windows. `pnpm --filter @puddle/daemon build` runs
  `scripts/build-conpty-helper.mjs` after `tsc -b`, which writes `dist\bin\puddle-conpty.exe` on
  Windows and does nothing elsewhere. The daemon finds the helper only beside its own modules
  (`conpty-helper-path.ts`), never through PATH or an environment variable. The helper greets with
  `ready 2`, and a helper that greets otherwise is refused as one that cannot start. It gains a `job
<caller pid>` verb (in a job, kill on close, breakaway allowed, or `unknown`), and `inheritedJob()`
  starts it detached to read the job its caller was started in. The answer fails closed: a caller
  whose job lets children leave silently (libuv's own job, that of any non-detached libuv child)
  gets `unknown` or kill on close, never "safe", and only the helper's immediate job is read, so a
  kill-on-close job further up the chain is not seen. The build moves a running helper aside
  rather than failing to replace it, and fails when it leaves no `dist\bin\puddle-conpty.exe`.
  The PowerShell `Add-Type` launch is gone, with no fallback.
  The fork's console identification and stop modules (`conpty-teardown`, `conpty-console-list`,
  `own-console`, `pty-spawn`, `windows-console`, `xterm-windows-pty`) and their tests are carried
  over with imports adjusted. No production code calls any of it yet. `node-pty` is pinned to
  exactly 1.1.0. The daemon tests compile the helper once per source into
  `packages/daemon/node_modules/.cache/puddle-conpty/<sha256>/` from a global setup, and the process
  guard uses the helper's own `isConptyHelper`.
- Run on Windows: the new files `conpty-attribution`, `conpty-console-list`, `conpty-helper`,
  `conpty-helper-exe`, `conpty-teardown`, `own-console` and `windows-pty` under `test/pty` pass (105
  tests with the guard's own files) and joined the gate (169 files). They include the fork's helper
  suites against the real executable with real ConPTYs and `cmd.exe` and `node` children, the build
  producing an AnyCPU console image (stage 1 PE reader), the `ready 2` greeting, `alive` and `job`
  answers, `job` inside a kill-on-close job and a breakaway job (`test/helpers/job-host.cs`, compiled
  into the test's temporary directory), the helper ending with its kill-on-close job, and the node-pty
  1.1.0 internals the teardown relies on. The shared tests (53 files, 426 tests), typecheck, lint and
  the whole daemon gate in three shards (162 files before this package, 1,077 tests passed and 6
  skipped) pass. No test process was left running.
- Not verified: `job` outside any job. This machine's shell runs inside a job that forbids breaking
  away, so no process started here runs outside every job. The test instead checks that a helper
  started with `CREATE_BREAKAWAY_FROM_JOB` reads the same job as one started detached, and asserts
  `ok 0 0 0` only on a host whose test run is in no job. The arm64 run of the AnyCPU executable, CI
  runners' `csc`, and the Linux run of the new files (the real cases skip off Windows) are not
  verified here. Builds differ byte for byte because this `csc` has no `/deterministic` switch.

### Linux re-checks of S2-1 to S2-3

Each package was re-checked on Ubuntu 24.04 under WSL2 with Node 22.23.5 after its review fixes:
install, typecheck, lint, build, then the whole test suite in five shards. Typecheck, lint and build
passed every time.

| Package | Tip        | Test files                       | Failing files not in the upstream baseline                                          |
| ------- | ---------- | -------------------------------- | ----------------------------------------------------------------------------------- |
| S2-1    | `a99dbbbb` | 727 passed, 4 failed, 17 skipped | `huddle/controller/removal` (passes alone)                                          |
| S2-2    | `0980e4ff` | 731 passed, 5 failed, 17 skipped | `huddle/controller/adoption` (passes alone)                                         |
| S2-3    | `2b66bb1b` | 738 passed, 5 failed, 17 skipped | `huddle/controller/adoption`, `huddle/operations/spawns/feedback` (both pass alone) |

- The other failing files are the ones that fail on unmodified upstream (`transcript-io`,
  `huddle/authoring/executable`, `updates/continuity/legacy-transition`) or are flaky there
  (`host/removal/coordinator-process`, `runtime/lifecycle/agent-launch`,
  `huddle/operations/spawns/retention`).
- The huddle controller failures are one error, `SqliteError: database is locked`, raised when the
  runtime memory ledger is opened (`runtime/resources/host/ledger.ts`, opened without a busy
  timeout). The same error is what fails `host/removal/coordinator-process` in the run of unmodified
  upstream, so it is an upstream race that lands on a different file from run to run, not something
  these packages introduced. It never reproduced alone.
- S2-2's first Linux run found one real fault, which was fixed before the tip above: two tests in
  `runtime/host.test.ts` each started an owner inside the test process, and only one runtime memory
  lifetime is allowed per process. The second test moved to its own file (`0980e4ff`).
- Not verified on Linux: macOS, and the `feedback` timeout was not compared against upstream under
  the same load.

### S2-3b Windows host paths in the runtime protocol

- Built: one host path predicate, `isQualifiedHostPath(path, platform)` in
  `packages/shared/src/host-path.ts`, built on stage 1's `hostPathStyle` and `isAbsoluteHostPath`.
  Off Windows it is the old rule (`/`-rooted, no NUL). On Windows a drive path (`C:\x`, either
  separator) or a UNC path with a server and a share qualifies, and `/x`, `\x`, `C:`, `C:x`, device
  paths (`\\?\`, `\\.\`), a share-less `\\server` and relative paths do not. UNC is accepted because
  the fork already accepts it for worktree roots. The runtime protocol's `path` becomes the exported
  `runtimeHostPathSchema`, which reads the platform when a record is parsed, never at module load.
  `overrideRuntimeHostPlatform` and `withRuntimeHostPlatform` let tests parse as another host. The
  helper inventory's `node_path` uses the same schema. This joins runtime protocol 1.3 (its
  `PROTOCOL.md` entry and CHANGELOG line are extended, no second bump). Two Windows faults found on
  the way to a real owner start were fixed in a commit of their own: atomic writers no longer flush
  the directory on Windows (EPERM, as `syncPrivateDirectory` already treats it), and the memory
  ledger's seal accepts NTFS file ids above `Number.MAX_SAFE_INTEGER` on Windows only.
- Run on Windows: the shared tests (53 files) with the new predicate and launch schema cases under
  injected `linux`, `darwin` and `win32` platforms, including spaces, non-ASCII, trailing separators
  and the POSIX invariance case (every existing POSIX path and 500 generated ones behave as before,
  and every Windows path is refused). The new `test/runtime/host-paths.test.ts` parses a launch at
  this machine's real temporary paths, then starts a `RuntimeHost` in the test process with only
  the agent spawn stubbed: launch parse, memory admission, the private pipe with its proof, consumed
  intent, the journal, `hello`, `shutdown` and the stop all run for real. It and
  `test/storage/atomic/directory-flush.test.ts`, `runtime/resources/host/policy`,
  `runtime/state/checkpoint-capacity` and `runtime/state/native-turns/journal` joined the gate (174
  files). Typecheck, lint and the whole gate in three shards passed, and no test process was left
  running.
- Not verified: anything that needs a PTY (S2-4), the Linux and macOS runs of the changed files
  (the POSIX cases run here under injected platforms only), and a UNC worktree in practice. Huddle
  test fixtures keep POSIX paths and are parsed under the POSIX rule, because huddles are refused on
  Windows hosts. The application API's own host path rules are unchanged (see the plan's
  deviations for stage 3).

### S2-4 PtyManager Windows seam, in puddled and in each puddler

- Built: `packages/daemon/src/pty/conpty-lifecycle.ts`, the fork's Windows ConPTY state machine
  rebuilt as a seam (`ConptyPtys`) that `PtyManager` calls only on win32 (an injectable `platform`,
  defaulting to the host's). On win32 `spawn`, `kill`, `killAll`, `resize` and `redraw` go through
  it: `planPtySpawn` (`.cmd` unwrapping, one `Path` spelling, the 32,767-character limit), the
  helper's hold on the root and console host, a stop that closes the console and ends what is left
  after its grace, SIGKILL that ends the root at once, the 4.5 s and 250 ms exit bounds, a held
  output flush before the exit, and no size re-applied that the pseudoconsole already has. No signal
  reaches node-pty on Windows. `settleTeardowns(ms)` waits for teardowns that outlast their exit
  (at once on POSIX), and `RuntimeHost.close` and the daemon's shutdown await it before the journal
  seal and claim release. Each runtime owner writes `<runtimeDir>\pty-roots.json`
  (`src/pty/pty-roots.ts`, format 1) with its own pid and creation time first, then each live root,
  written with `atomicPrivateJson` on every change and empty after a close. The owner's creation
  time comes from a new helper verb, `created <parent pid>`, which answers only for the helper's
  parent (greeting now `ready 3`). An owner refuses terminals when its helper cannot start, naming
  the cause. The daemon writes no record and keeps the fork's degraded console close. The headless
  screen mirror sets xterm's `windowsPty` on win32, and a runtime owner drops the executable-path
  title ConPTY gives every new console. Every esbuild bundle of daemon code (the release tarball and
  the test fixtures) gained the `@puddle/shared/node/platform` alias, which the daemon's import
  graph now reaches on every platform. The runtime test fixture gives its bundled owners the test
  run's helper on Windows and tolerates Windows' shared pipe namespace.
- Run on Windows, on this machine: `test/pty/pty-manager-seam.test.ts` (new, every OS: a fake
  lifecycle under injected `win32` and the POSIX path under injected `linux` with node-pty
  replaced, including spawn arguments and environment, signals by PTY and by stream, resize,
  redraw, held output across a rebind and a refused prepared spawn), `pty-roots.test.ts`,
  `windows-pty.test.ts` (real ConPTYs: arguments, `.cmd` shims, `Path`, the length limit, SIGKILL
  sparing a detached child, an unchanged size not re-applied, and new cases for a stop reported
  within 4.5 s and a SIGKILL within 250 ms, also during a stop, of a root that ignores its console's
  close), `windows-pty-teardown.test.ts` (24 real cases with `cmd.exe`, `powershell.exe` and `node`
  roots: console children and orphans end, `Start-Process`, detached and GUI programmes survive,
  slow, silent and refused helpers, the roots record written, updated and empty at the end, and the
  owner's recorded creation matching the process table), the helper suites with the `created` verb,
  and `test/runtime/host.test.ts` with real out-of-process owners on ConPTYs (S2-2's deferred
  Windows cases, and a close that leaves an owner record naming the owner with no roots). The gate
  grew from 176 to 196 files: the seam, roots and `pty.test.ts` (Git Bash in a ConPTY), `host.test.ts`,
  `host-startup`, ten `runtime/controller` and `programmes` files, `execution/agent-capacity`,
  `lifecycle/default-launch`, `lifecycle/terminal-migration`, `ownership/claims` and
  `updates/worker/daemon/stop`. Some of those may have passed before this package. Typecheck, lint,
  the shared tests and the gate in three shards passed, and no test process was left running.
- Not in the shared gate: `windows-pty-teardown.test.ts` passes alone (about two minutes) but its
  timing cases flake when the gate's other files load the machine, so it is S2-4's own gate and is
  run on its own. `host.test.ts` skips two cases on Windows, each with its reason: the POSIX-only
  challenge refusal, and retirement, whose proof fsyncs a read-only handle (S2-7/S2-9).
- Not verified: the Linux and macOS runs of the changed files (the POSIX path runs here under an
  injected platform only), a real `notepad.exe` (the fork's compiled GUI stand-in is used), an
  owner on a host where the helper is blocked by policy, and the arm64 helper.

### Re-checks of S2-3b and S2-4 (2026-12-05)

Linux, Ubuntu 24.04 under WSL2 with Node 22.23.5, after each package's review fixes: install,
typecheck, lint, build, then the whole test suite in five shards. Typecheck, lint and build passed
every time.

| Package | Tip        | Test files                       | Failing files not in the upstream baseline                           |
| ------- | ---------- | -------------------------------- | -------------------------------------------------------------------- |
| S2-3b   | `dc29ad87` | 743 passed, 4 failed, 17 skipped | none                                                                 |
| S2-4    | `ef7aea5d` | 743 passed, 8 failed, 18 skipped | `huddle/controller/removal`, `huddle/triggers/completions/execution` |

- S2-4's first Linux run (`f4e8f836`) found one real fault. Four CLI test files failed at import
  because only the daemon's vitest config had the `@puddle/shared/node/platform` alias. `ef7aea5d`
  adds it to the other eight configs, and the four files pass again (31 tests).
- `huddle/controller/removal` failed with `SqliteError: database is locked`, the upstream race
  described under the earlier re-checks.
- `huddle/triggers/completions/execution` ("Huddle adoption observation timed out") is a timing
  flake that S2-4 did not cause. Run alone it passed 7 of 8 times on `dc29ad87`, the tip before
  S2-4, and 8 of 8 then 1 of 2 on `ef7aea5d`. It is now in the flaky list of the baseline. From here
  on a new failing file is measured with six runs on each tip before it is called a regression.

Windows, on this machine at `ef7aea5d`, run again after the package: typecheck, lint and build
pass. The shared tests pass (53 files, 437 tests). The daemon gate passes in three parts (197
files, 1364 tests passed, 8 skipped). `conpty-lifecycle-records.test.ts` was in the scratch gate
list but missing from `packages/daemon/test/windows-gate.txt`, and is added.

One open Windows case. `windows-pty-teardown.test.ts`, run alone twice at `ef7aea5d`, passes 23 of
its 24 cases both times. The case "a stop's scan taken up late never attaches the helper to the
console it then closes" fails both times at its first assertion: the first scan the helper was
asked for carries `attach: false`. The file is outside the shared gate, so the gate above does not
show it. Whether the lifecycle asks for the stop's scan wrongly or the test reads the wrong scan is
not known yet. Package S2-4b settles it before S2-5 starts. Until then the rule that case protects
(a late scan never attaches the helper to a console the stop then closes) is not proven on this
branch.

### S2-4b The late stop scan case in the teardown test

- Cause: timing in the test, not the lifecycle. One instrumented run printed the whole `asked`
  array. The stop asked for its scan with `attach: true` and an attach deadline 1000 ms ahead, as
  the rule requires. The test helper held that scan 1200 ms and the real helper then took a further
  573 ms to answer on this loaded machine, past the stop's 1.5 s bound. The stop gave up, closed
  the console, and the teardown's scan (`attach: false`, since the console was closed) finished
  first. The helper recorded scans as they finished, so that scan came first in `asked`. The stop's
  late answer found no members, because the close had already ended them. The fork's test and
  helper are identical, so the fork had the same margin of 300 ms.
- Fix, test side only: `lateListingHelper` now injects the lateness instead of waiting it out. It
  hands the scan to the real helper at once with its deadline moved 1200 ms earlier, so the helper's
  own clock is already past it when it takes the request up (`conpty-helper.cs` checks
  `NowMs() > attachBy` before attaching). Scans are recorded in the order they are asked. The case
  picks the stop's scan as the one with an attach deadline, asserts it was asked first and that
  every later scan does not attach, and keeps its earlier assertions. With the deadline left
  unmoved the case fails at the `listed` assertion, so it still detects a scan that attaches.
- Run here, Windows 11 at `5728df6c` plus this change: `windows-pty-teardown.test.ts` alone three
  times, 24 of 24 each time. The shared tests (53 files, 437 tests), typecheck, lint and the daemon
  gate in three parts (197 files, 1364 tests passed, 8 skipped) pass. No test process was left
  running. The gate lists are unchanged and still identical.
- Not verified: the case under a real (waited) lateness on this machine, which the product bound
  does not allow when the helper is this slow, and Linux, where the file is skipped.

### S2-5 PowerShell session shell and pinned PowerShell hooks

- Built: on Windows, session terminals, shell tabs and the home shell run PowerShell 7 (on `Path`
  or the Microsoft Store's App Execution Alias), else Windows PowerShell 5.1 (`pty/shell.ts`, from
  the fork). `installShellHooks` on win32 writes only `shell-hooks/powershell/hook.ps1` (the fork's
  `pty/windows-shell-hooks.ts`), and `ShellHooks.spawnConfig` starts PowerShell with
  `-NoLogo -NoExit -Command` and the dot-sourcing command. The hook reports the prompt directory
  over OSC 7733, captures environment changes under the separate case-insensitive Windows denylist
  (`WINDOWS_ENV_CAPTURE_DENYLIST`, `WT_` and `PUDDLE_` prefixes), and isolates history through
  PSReadLine's `HistorySavePath`. `isDeniedEnvName` takes the platform, so the daemon and the
  runtime controller re-check Windows names case-insensitively. Each runtime owner pins its hook
  under `<runtime>\shell-hooks\powershell`, and `readRuntimeShellHooks` refuses a Windows tree with
  a file missing or added. A PowerShell host in ConstrainedLanguage mode is refused through
  `spawn_failed` before any launch intent (`pty/powershell-language.ts`, one `-NoProfile` probe per
  shell path; a probe that could not read the mode is retried once, so concurrent launches such as
  boot auto-resume are not refused together by one slow cold start, and a failure is not cached).
  The probe runs before `spawnShell`'s state checks, and a terminal launch re-reads the session
  after it, so a kill or archive during the probe is never overtaken. A command terminal is refused
  until stage 3 before any worktree or session row exists, so no exited `Run <file>` row is left. Stored
  terminal `cwd` values are `/`-separated on every host. The daemon and runtime owner entry points
  call `disableCurrentDirectorySearch()` at start-up. zsh and bash are unchanged.
- Run on Windows, on this machine: `test/pty/shell.test.ts` (every OS, shell choice with injected
  platform and probes, the Store alias rule, `shellKind`), `shell-hooks-posix-invariance.test.ts`
  (new, every OS: the zsh and bash hook files by SHA-256 against the hooks before this change,
  checked first against the old module side by side, the pinned copies, the spawn arguments and
  environment, the POSIX denylist), `shell-env-hooks.test.ts` with real Windows PowerShell 5.1 in
  ConPTYs through `PtyManager` (directory reports, environment capture on and off, denied names,
  `$?` and `$LASTEXITCODE` kept, history isolated across a restart and kept out of the user's own
  PSReadLine file, a Puddle home whose path holds spaces and typographic quotes),
  `powershell-language.test.ts` (the gate with stand-ins, and this host's 5.1 read as
  FullLanguage), `runtime/execution/shell-hooks.test.ts` (the pinned hook written once and read
  back, a missing or extra file or a POSIX tree refused) and `sessions/windows-terminal-refusal.test.ts`
  (a command terminal and a constrained host each end in `spawn_failed` with no PTY). These six
  files join the gate, which grew from 197 to 203 files. Typecheck, lint, the shared tests (53
  files, 437 tests) and the gate in three parts (203 files, 1399 tests passed, 27 skipped) pass. No
  test process was left running.
- Skipped on Windows, each with its reason in the test: the zsh and bash hook suites (PowerShell is
  the only session shell Puddle hooks there), and the private-mode check of the zsh and bash files
  (Windows protects the home with an owner-only ACL). The PowerShell 7 cases skip here because
  `pwsh.exe` is not installed.
- Not in the gate: `test/pty/terminal-cwd.test.ts` carries the fork's Windows changes, and its
  terminal-only cases pass here, but four cases fail because the fixture's fake agent needs `bash`
  (`agent_not_installed`), which a later package owns.
- Not verified: PowerShell 7 (not installed on this machine), a host actually in
  ConstrainedLanguage mode (only stand-ins), slow profiles or profiles that replace the prompt
  after the hook, the hook command-line length budget, the Linux and macOS runs of the changed
  files, and a PowerShell session inside a runtime owner end to end (owners are not dispatched on
  Windows before S2-9). The tests load the real user's PowerShell profile, which cannot be
  redirected. Code runs, notebook kernels and headless agents started outside a PTY do not yet
  restore the current-directory search.

### S2-6 Process stops without process groups, and process inspection

- Built: compile commands (`compilation/process.ts`) start on Windows hidden, attached and with no
  inherited stdio, so each has a console of its own, with `.cmd` and PATHEXT resolution and the
  current-directory search restored for the command's children. Their stop ends that console
  through the ConPTY helper (`terminateWindows`, on `pty/own-console.ts`), one stop at a time per
  command, and falls back on the creation-time-checked tree only without the helper or for a GUI
  image. `detached: false` commands keep the stop by handle, and inherited descriptors are refused
  on Windows. `disposeCompilationCommands` and `CompilationService.dispose` resolve once the stops
  are done (at most 5 s). Notebook bridges (`notebooks/kernel-bridge.ts`) get the same console
  stop, run one after another, with the kernel identified by its creation time below a venv
  redirector. On Windows the daemon's stop begins compile and kernel stops and waits for them
  alongside its PTY teardown within 8 s of their start (`execution-stops.ts`), and notebook bridges
  close all at once. Foreground-agent recognition (`pty/foreground-process.ts`,
  `sessions/terminal-agent-monitor.ts`) reads the Windows process table: a terminal's processes
  are its root and every creation-consistent descendant, the root's creation time is kept per PTY
  generation and an agent whose pid is reused counts as exited. Port attribution
  (`ports/process-tree.ts`, `ports/scanner.ts`) reads the table and System32's `netstat -ano`,
  matching listeners on the foreign address, never the localised state column, and the proxy dials
  `::1` for a port that listens on IPv6 loopback alone. POSIX keeps its spawn, signals, `ps`,
  `lsof`, `ss` and shutdown order.
- Run on Windows, on this machine: `compilation-stops.test.ts` (every OS, stand-in stops: one stop
  at a time, dispose waits, inherited descriptors refused), `compilation-windows-tree.test.ts`
  (real `cmd` and `node` trees: the console ends with its `cmd /c start /b` orphan, a `start` child,
  a detached process and a GUI programme survive, the tree fallback without the helper, holders of
  a closed console spared through later stops, and the built service in a host process that exits
  as soon as dispose resolves; this case needs `tsc -b` first), `kernel-bridge-stops.test.ts` and
  `kernel-windows-tree.test.ts` (a stand-in bridge and kernel compiled with csc, no Python, with and
  without a redirector and the helper), `notebook-dispose.test.ts`, `host/execution-stops.test.ts`
  (the shutdown order and bound on every OS), `pty/windows-foreground.test.ts` (injected tables on
  every OS, and a node child of a real ConPTY root recognised), and in `network/ports.test.ts` the
  netstat parser, the creation-checked walk and a real IPv6-only loopback listener attributed and
  dialled at `::1`. The POSIX fixtures of `foreground-process.test.ts` and
  `terminal-agent-monitor.test.ts` now name their platform. Seven files join the gate, which grew
  from 203 to 210 files.
- Not in the gate: `network/ports.test.ts` (its HTTP route block needs the fake agent's `bash`),
  `compilation/code-provider.test.ts` (tool discovery, stage 3; its clean-up now waits for a
  stopped command's directory) and `compilation/process.test.ts` (it reads process groups with
  `/bin/ps`).
- Not verified: the Linux and macOS runs of the changed files, real Jupyter kernels on Windows,
  listeners owned by `http.sys` (pid 4, left unattributed), and a daemon shutdown on Windows with
  compile commands and kernels running end to end.

### Re-checks of S2-4b, S2-5 and S2-6 (2026-12-05)

Linux, Ubuntu 24.04 under WSL2 with Node 22.23.5, after each package's review fixes: install,
typecheck, lint, build, then the whole test suite in five shards. Typecheck, lint and build passed
every time.

| Package | Tip        | Test files                       | Failing files not in the upstream baseline                   |
| ------- | ---------- | -------------------------------- | ------------------------------------------------------------ |
| S2-4b   | `7ef4edad` | 746 passed, 4 failed, 18 skipped | none                                                         |
| S2-5    | `04dc5465` | 750 passed, 5 failed, 15 skipped | none                                                         |
| S2-6    | `b7583e22` | 5 failed (file totals not kept)  | `huddle/controller/adoption`, `huddle/operations/two-agents` |

- Both S2-6 files failed with `SqliteError: database is locked`, the upstream race described under
  the earlier re-checks. Each was measured with six runs alone on each tip. `adoption` passed 6 of 6
  on `04dc5465` and 5 of 6 on `b7583e22`. `two-agents` passed 5 of 6 on `04dc5465` and 6 of 6 on
  `b7583e22`. Neither is a regression.

Windows, on this machine at `b7583e22`, run again after the three packages: typecheck, lint and
build pass. The shared tests pass (53 files, 437 tests). The daemon gate passes in three parts (210
files, 1449 tests passed, 27 skipped). The two gate lists are identical.

The open case from the last re-check is closed. `windows-pty-teardown.test.ts`, run alone at
`b7583e22`, passes all 24 cases. The file is still outside the shared gate because it takes about
two and a half minutes, so it is run alone at each batch boundary.

Still not run for real on this machine: PowerShell 7 (`pwsh.exe` is not installed, so its five
real-shell cases skip), a host in ConstrainedLanguage mode, and a PowerShell session inside a
running Windows owner, which needs S2-9.

### S2-7 Owner-side lifetime: boot identity, `windows` kind, job check, console reap

- Built: a Windows boot identity (`shared/src/node/installation/boot.ts`): a version 8 UUID derived
  from SHA-256 of the installation's `MachineGuid` and the memory manager's `BootId`, read with
  System32's `reg.exe` in the 64-bit view, null when either value is missing, malformed, of the
  wrong type or past its bound, or the GUID is zero. The runtime storage kind `windows` (runtime
  1.3, amended in PROTOCOL.md): recordable, but dispatch refuses it before any record, it defines
  no service, and its removal is never taken as proven until the supervisor can answer (S2-9). A
  Windows `host_session` owner runs `requireNoKillOnCloseJob` in place of the process-group check:
  the helper's `job` verb, started detached, and an unknown answer or a job that kills on close
  refuses. `resolveInstalledRuntimeRelease` takes `bin\node.exe` on Windows when the tree has one,
  else `bin\node`, with no execute-bit check there. `pty/console-reap.ts` ends what a dead owner
  left on its consoles from its `pty-roots.json`, only once the recorded owner's pid and creation
  time no longer run, and keeps the record when no helper can tell consoles apart. The reconciler
  reaps before `retire` retires a Windows runtime and before maintenance retires its result
  reservations. Host claims and the memory ledger refuse a junction, or a file replaced between
  the lstat and the open, by comparing the opened file's volume and exact file id with the one
  observed.
- Run on Windows, on this machine, all passing: `host/installation/boot.test.ts` (injected
  registry answers on every OS, and the real registry read twice giving one UUID),
  `shared/test/runtime.test.ts` (the `windows` kind and its name rule),
  `runtime/lifecycle/windows-lifetime.test.ts` (the job check and the lifetime seam with injected
  readers and platforms, the POSIX process-group call kept off Windows, the release names, and
  the real job check: refused in the vitest worker's libuv job and under the job host's
  kill-on-close job, passed under its breakaway-ok job, through the built daemon),
  `runtime/lifecycle/windows-kind.test.ts`, `pty/console-reap.test.ts` (stand-in table and helper
  on every OS: recorded and untold consoles, a reused owner, host or root pid, the root last after
  the console-close grace, no helper, idempotence), `pty/console-reap-windows.test.ts` (a stand-in
  owner process with the built `PtyManager` and a roots record runs `cmd.exe` that started a GUI
  programme, a `Start-Process` child and a node child ignoring the console close; the reap refuses
  while it runs, and after `taskkill /F` ends the ignoring child and the recorded host and spares
  the GUI programme, the `Start-Process` child and an unrelated process; a record naming the live
  owner's pids with other creation times ends nothing), `runtime/controller/console-reap.test.ts`
  (the reconciler's reap order, on every OS with injected platforms) and
  `security/claims-reparse.test.ts` (a junction at a claim file and at the memory ledger, and a
  replaced claim file, are refused). The job host fixture now passes arguments to its programme.
  Six files join the gate, which grew from 210 to 216 files. The gate passes in three parts (216
  files, 1489 tests passed, 27 skipped), the shared tests pass (53 files, 438 tests) and
  `windows-pty-teardown.test.ts`, run alone, passes 24 of 24.
- Not verified: the Linux and macOS runs of the changed files, whether `BootId` changes across a
  Fast Startup boot (HiberbootEnabled is 0 here), a job above the innermost one that kills on close
  (the helper reads one job), a real owner dispatched through WMI reading `ok 0 0 0`, and the reap
  of a real runtime owner by a running daemon, which needs S2-9.

### S2-8 Resident Windows supervisor core

- Built (`ecaf22bf`, `ecb4242c`): the private `supervisor` pipe contract, version 1
  (`shared/src/api/connection/supervisor-control.ts`, PROTOCOL.md "Private Windows supervisor
  pipe"), and its proven client `supervisorRequest` with the supervised process helpers
  (`shared/src/node/windows-supervision.ts`). The supervisor core (`daemon/src/supervision/windows/`,
  entry `daemon/src/windows-supervisor.ts`): single instance on its proven pipe, `contained` from
  the helper's `job` verb (start refused while true), `shutdown` closing the pipe and leaving owners
  running. Owners (`owners.ts`): start validation (identity, kind `windows`, dispatching or
  dispatched, no `retired.json`, `consumed.json` or earlier `owner-process.json`, executables inside
  a release under `<home>\bin\versions\<version>` or the fixture entry's injected roots), a detached
  hidden spawn with `daemonEnvironment`, `owner-process.json` written before the spawn and again with
  the pid and creation time, no restart, `stop-runtime` through the runtime `shutdown` request with
  a 20 s grace then an end by handle, the console reap on every exit, and re-adoption by pid,
  creation time, pty-roots owner and `--runtime <id>` on the command line. Nothing starts the
  supervisor or dispatches through it yet. After review: the spawn runs the resolved executable
  paths that were checked; a failed first `owner-process.json` write forgets the start; re-adoption
  takes `dispatching` records too; `stop-runtime` refuses a recorded owner it does not track and
  answers `accepted`/`already` only once the consoles were reaped (an unfinished reap is retried on
  the next stop and refused meanwhile); and a re-adopted owner the helper did not hold is ended by
  asking the helper again by pid and creation time.
- Run on Windows, on this machine, all passing: `shared/test/windows-supervision.test.ts`,
  `supervision/windows/supervisor.test.ts` and `owners.test.ts` (every OS, stand-in owners, spawn,
  table, helper and clock: single instance beside a proven or foreign holder, version skew,
  validation refusals, no restart, a refused spawn recorded, start during shutdown, stop of a
  queued start, the end by handle, re-adoption and its refusals) and
  `supervision/windows/supervisor-windows.test.ts` (real processes in temporary homes, no daemon,
  task or WMI: a detached supervisor reports `contained` and a second instance exits 0, a squatted
  pipe is foreign and the supervisor exits 1, `contained` under the job host's kill-on-close job.
  Under its breakaway-ok job a real bundled `puddler` is started and proves its pipe, survives
  `taskkill /F` of the supervisor with its PTY, is re-adopted by a restarted supervisor, and when
  killed has only its consoles reaped. `stop-runtime` ends the owner and what was on its consoles
  and spares the GUI stand-in, the detached process and the `Start-Process` child. `shutdown` exits
  0 and leaves an owner running). Three files join the gate, which grew from 216 to 219 files. The
  gate passes in three parts (219 files, 1525 tests passed, 27 skipped) and the shared tests pass
  (54 files, 445 tests). No process started by the runs was left behind.
- Not verified: the Linux and macOS runs of the every-OS files, a PowerShell main terminal in the
  real supervisor runs (the main terminal is the node process-tree agent, which starts PowerShell's
  `Start-Process` child, because the agent tells attached processes from those that left the
  console), an elevated supervisor seen from an unelevated client, a supervisor started outside
  every job (none can be started here, S2-3), log rotation past 10 MiB in a long run, and the
  daemon's selection and dispatch through the supervisor, which are S2-9's.

### S2-9 The daemon launches, adopts and stops Windows owners

- Built (`e37f8ba6`, `898ab5dd`, `37c4cb8d` and the commit recording this entry): on win32
  `selectRuntimeSupervisor` asks the home's supervisor pipe before any service manager
  (`runtime/lifecycle/windows.ts`). A proven supervisor that is neither contained nor stopping gives
  `windows`, no pipe gives `detached` (a `host_session` owner), and a foreign, silent, contained or
  unsupported answer throws, which the launcher reports as `runtime_supervisor_unavailable`. Kind
  `windows` is recorded `dispatching`, gets one `start-runtime` with no definition file, then
  `dispatched`. Its removal (still under the retirement claims) sends `stop-runtime` and is confirmed
  by `runtimes`, and `serviceIsRemoved` answers a `windows` target from the same list. A detached
  Windows owner is created through WMI with the programme quoted and its arguments quoted as libuv
  does, and a WMI refusal refuses the launch. The uid requirement applies off win32 only. The first
  real daemon runs found that a Windows retirement fence was flushed through a read-only handle,
  which Windows refuses with EPERM, so a stopped owner's binding never left `running`. It is now
  flushed through a writable handle on win32. The fixture daemon takes the real selection on
  Windows, with a local spawn standing in for WMI.
- Run on Windows, on this machine, all passing: `runtime/lifecycle/windows-launch.test.ts` (every
  OS: the selection table, dispatch once, removal confirmed or refused, no uid, the WMI command
  line), the updated `windows-kind.test.ts` and `default-launch.test.ts`, and
  `runtime/windows-daemon.test.ts` (real test daemons in temporary homes under the job host's
  breakaway-ok job). R1: a PowerShell terminal's marker survives `taskkill /F` of the daemon and is
  in the next daemon's snapshot over the proven pipe, and a placement stop ends a
  `Start-Process -NoNewWindow` child and spares a hidden `Start-Process` child. A supervisor killed
  mid-run leaves the owner running and a restarted one re-adopts it. R3: an owner killed by force
  has only its consoles reaped, the child ignoring the close included, while its detached and GUI
  members and an unrelated process run on. A detached `host_session` owner (with a boot identity)
  starts without a supervisor, survives the daemon's crash and stops. R4: a squatted runtime pipe
  receives the challenge but never `hello` or the secret, and the binding is neither retired nor
  ended. The opt-in WMI case (`PUDDLE_TEST_WINDOWS_WMI=1`) passed: `dispatchDetachedRuntime` through
  real WMI from inside a kill-on-close job leaves a stand-in owner running after that job closed,
  with exactly the expected command line. `runtime/resources/host/retirement.test.ts` now passes (14
  of 14, from 3). Three files join the gate, which grew from 219 to 222 files. The gate passes in
  three parts (222 files, 1573 tests passed, 28 skipped, after one rerun of the third part, where
  `huddle/triggers/custom/worker.test.ts` timed out once under load and passed alone and on the
  rerun), and the shared tests pass (54 files, 445 tests). No process started by the runs was left
  behind.
- R5, measured on this machine (`PUDDLE_TEST_WINDOWS_R5=1`, owners through the fixture supervisor,
  Windows PowerShell 5.1 terminals, start-up timed from the session request to the adopted main
  terminal, working set of the owner plus its ConPTY helper read 5 s after the last start):

  | Owners | Start-up median | Start-up p95 | Working set per owner, median | Max, MiB |
  | ------ | --------------- | ------------ | ----------------------------- | -------- |
  | 1      | 1878 ms         | 1878 ms      | 184 MiB                       | 184      |
  | 10     | 1125 ms         | 1964 ms      | 112 MiB                       | 185      |
  | 30     | 1273 ms         | 1529 ms      | 118 MiB                       | 188      |

- Found and not fixed (reported for a later package): ten placement stops in a row on one daemon,
  with no launch between them, took 2.8, 2.6, 4.6 and 8.5 s, and then most ended
  `runtime_stop_unconfirmed` after 15 s. A stopped owner's binding ends only when the daemon retires
  it after the disconnect, on `RuntimeConnections`' discovery retry, whose delay doubles from 1 s
  and is reset only by a successful attach (upstream logic, unchanged on every OS). Each stop here
  waits one more doubling. A single stop, as in R1, passes.
- Not verified: the Linux and macOS runs of the every-OS files and the unchanged POSIX behaviour of
  the selection, dispatch and removal (re-check on Linux), PowerShell 7 terminals (pwsh is not
  installed here), a WMI-started owner end to end through a real daemon (the fixture's detached
  owners use a local spawn, and the real WMI dispatch is covered only by the opt-in stand-in case),
  logoff, reboot and Fast Startup, and a second-account squatter.
- Runtime test triage (after review): the 46 other files under `daemon/test/runtime` now pass on
  Windows. The 17 with cases that run there joined the Windows gate list; the other 29 skip every
  case on Windows and stay out of it, since they guard nothing there and their imports alone slowed
  a gate third enough to time out an unrelated 5 s `git init`. Of the 122 failing cases (plus the
  attached suite's three, which failed in setup), 10 now pass and the rest carry a per-case
  `skipIf(process.platform === 'win32')` (or a per-row skip) whose comment names its cause, so the
  passing cases in the same files are guarded: the runtime-test fake agent, fake provider CLIs,
  puddlang's Unix runner socket and the `/bin/sh` hook dispatcher (stage 3); the attached SSH
  lifetime and the release fixture's symlinked selector (stage 4); fixtures that type POSIX `sh`
  into the main terminal, or stop a test daemon or memory owner with SIGTERM/SIGUSR1 (stage 2
  follow-ups); and POSIX-only cases by design (systemd/launchd registration without a host uid,
  POSIX lifetime markers, the local detached spawn, directory flush failures, and mocked-lstat
  journal and ledger races the Windows file-id check refuses first). Mode-bit assertions are skipped
  per assertion on Windows (a pinned helper is checked read-only there instead), and two fixtures
  now use drive-rooted host paths on Windows. The `host.test.ts` retirement case, skipped until the
  retirement-fence fix, now runs on Windows and passes. One case is an open question, not a known
  limitation: `state/theme.test.ts` never sees the owner's OSC 10/11 colour reply through ConPTY
  (not yet diagnosed).

### Re-checks of S2-7, S2-8 and S2-9, and the merge of upstream v0.5.11 (2026-12-06)

Linux, Ubuntu 24.04 under WSL2 with Node 22.23.5, after each package's review fixes: install,
typecheck, lint, build, then the whole test suite in five shards. Typecheck, lint and build passed
every time.

| Package | Tip        | Test files                        | Failing files not in the upstream baseline                       |
| ------- | ---------- | --------------------------------- | ---------------------------------------------------------------- |
| S2-7    | `69d5c7c6` | 763 passed, 2 failed, 21 skipped  | none                                                             |
| S2-8    | `3b26826d` | 6 failed (22 failing cases added) | `supervision/windows/owners`, `huddle/operations/owner-mailbox`  |
| S2-9    | `fefed3c4` | 764 passed, 5 failed, 23 skipped  | `supervision/windows/owners`, `runtime/lifecycle/windows-launch` |

- `owner-mailbox` timed out once under load and passed 6 of 6 runs alone on both tips. It is a
  timing flake.
- `owners` and `windows-launch` were real failures on Linux, in tests this branch added, and failed
  every run alone. The batch's own check missed them because it compared each package with the
  package before it. Both were test set-up faults, not product faults. `owners.test.ts` created a
  runtime record directory without a private mode, which the private storage check refuses on
  POSIX. `windows-launch.test.ts` removed `process.getuid` from the whole process while a POSIX
  helper still needed it. It now passes an invalid uid to the one call under test. Fixed in
  `18c9e2ce`, `1a683575` and `f6723202`: the two files pass on Linux (44 of 44 tests) and their
  neighbours pass (20 files, 145 tests, 4 files skipped). No production code changed.

Windows, on this machine at `fefed3c4`, run again after the three packages: typecheck, lint and
build pass. The shared tests pass (54 files, 445 tests). `windows-pty-teardown.test.ts` alone
passes 24 of 24. The daemon gate (239 files, both lists identical) passed its first two parts. The
third had one failure in `huddle/triggers/git/controller.test.ts`, where `git init` was killed
while the machine was under load from another run. The branch does not touch that file, and it
passed in the run below.

Upstream released v0.5.11 during the batch (`4c18c7df`: detached Codex forks and fresh chats). It
is merged in `3fa6a2f1`. The one conflict was `packages/shared/PROTOCOL.md`, where both sides added
a paragraph at the top, and both are kept. The application protocol stays 28.36 and the runtime
protocol 1.3.

At the merged tip `3fa6a2f1`:

- Windows: install, typecheck, lint and build pass. The shared tests pass (54 files, 445 tests).
  The daemon gate passes in three parts (239 files, 1684 tests passed, 83 skipped, none failed).
  `windows-pty-teardown.test.ts` alone passes 24 of 24.
- Linux: typecheck, lint and build pass. The whole suite in five shards: 766 test files passed, 3
  failed and 24 skipped. 5600 tests passed, 4 failed and 196 skipped. `huddle/authoring/executable`
  and `updates/continuity/legacy-transition` are in the upstream baseline.
  `huddle/operations/two-agents` failed with `SqliteError: database is locked`, the upstream race
  described under the earlier re-checks, and passed 3 of 3 runs alone.

Still not run for real on this machine: PowerShell 7 (`pwsh.exe` is not installed), a host in
ConstrainedLanguage mode, logoff, reboot and Fast Startup, an elevated supervisor, a
second-account squatter, and a WMI-started owner end to end through a real daemon.

## Stage 3 progress

### S3-1 Runtime-test fixture adapter on Windows, and the session process listing

Built in `beaa02ec`, `02b1ac07` and `761695a2` on top of `23d1a686`:

- The runtime-test provider adapters start `node.exe -i` on Windows (the REPL that
  `fixtureCommand` already gives plain terminals) instead of `/bin/sh`, and their sidecar gets
  `SystemRoot` and `PATHEXT`. POSIX keeps `/bin/sh` and the old sidecar environment. Tests type
  `fixtureLine(posix, windows)`, now exported by `test/helpers/runtime-fixture.ts`.
- The 28 stage-3-labelled cases in nine runtime files run on Windows. Two need a Windows-only
  difference, each with its reason in the test: the interrupted-turn case in
  `turn-control.test.ts` keeps its turn slow because a console stop outlasts the fixture's 300 ms
  turn, and `segment-continuity.test.ts` does not assert mouse modes, because the console host
  consumes a programme's DECSET 1002 and 1006 instead of passing them to the PTY's output
  (checked with node-pty 1.1 on this machine). Three test daemons now stop through
  `stopFixtureProcess` (SIGTERM on POSIX as before, a `stop` line on Windows).
  `codex-native-turns.test.ts` keeps its skip, relabelled S3-6.
- A stage 2 gap found on the way and fixed: node-pty's ConPTY output worker is disposed of only by
  its `kill()`, which the ConPTY lifecycle never calls for a root that exited by itself. A runtime
  owner whose terminal exited naturally wrote its final state and released its claims, then never
  exited. The teardown now disposes of the worker once the output has drained
  (`releaseConoutWorker` in `src/pty/conpty-console-list.ts`). `host.test.ts` has a new every-OS
  case for it, which times out on Windows without the fix.
- Chat-mode seam 3: `processesBelow(roots, options)` and `runtimeProcessRoots(state)` in
  `src/ports/process-tree.ts`, with no caller yet. Windows reads one fresh process table, keeps
  the raw command line and creation time and refuses a child older than its parent. POSIX reads
  one `ps` snapshot.

Run on Windows at `761695a2`: typecheck and lint pass, the shared tests pass (54 files, 445
tests), `windows-pty-teardown.test.ts` alone passes 24 of 24, and each of the nine files and the
new `network/process-listing.test.ts` passed alone three times. They joined the gate, which is
now 249 files and passes in three parts (1728 tests passed, 83 skipped, none failed). The first
run of the second part had two timeouts in `pty/conpty-helper.test.ts` (a process table query
over 8 s while the machine was loaded). That file passed alone twice and the part passed when
run again.

Not verified: the every-OS cases on Linux (the new process listing test, the new host case and
the nine files with their POSIX inputs) are to be run there. No real agent CLI was started.

Review follow-ups (on top of `cbfd3182`):

- `processesBelow` accepts a root as a `ProcessRoot` with its recorded `createdAtMs` or a
  `notAfterMs` bound. On Windows a root whose table entry fails either check, or withholds its
  creation time, is not walked. Bare pids keep the unchecked walk, and POSIX ignores the fields
  because `ps` gives no creation time. The sidecar pids in `runtimeProcessRoots` are never cleared
  after a sidecar exits, so they can name a reused pid for any length of time: a caller that passes
  the listing on must check those roots live or give their identity.
- Open limitation, owned by no stage 3 package: Windows owners cannot give agents mouse tracking,
  because the console host consumes DECSET 1002 and 1006 (node-pty 1.1, Windows 11). On Windows
  `segment-continuity.test.ts` asserts the modes are absent, so a console host that passes them
  through fails that case and the ordinary assertions are then restored there.
- The real-owner case in `network/process-listing.test.ts` has its marker child write its own pid
  to a temporary file, and stops it from there whether or not the listing found it.

### S3-2 Agent CLI resolution, probes, path identity and the daemon fixture's Node fake agent

Built in `ae40b953`, `83135a1b` and `7bb5a96f` on top of `5518ba00`:

- A Windows daemon reads `agentPath` `;`-separated with `~` and `%VAR%` expanded, folds entries
  already on `Path` case-insensitively and writes the result back under `Path`. An absent value or
  the POSIX default means `WINDOWS_AGENT_PATH` (`~\.local\bin`, npm, pnpm, Bun, Scoop and WinGet's
  `Links`). That covers this machine's `claude.exe`, which the user `Path` names as a file rather
  than a directory.
- Agent executables resolve through `findExecutable` (PATHEXT, absolute `Path` entries only). Sign-in
  checks, version probes, `claude -p /usage`, `opencode export` and Claude's job inspection run
  through `agents/agent-process.ts`: hidden, npm shims unwrapped into `node <script>`, environments
  merged case-insensitively. Version probes allow ten seconds on Windows and identify the launcher
  the lookup finds. A runtime owner merges an agent's environment with `setEnv` on Windows.
- `agents/native-cwd.ts` and `src/host-path.ts` land with tests only, for later packages.
- The daemon fixture's `fakeAdapter` runs the fake agent as one Node script on Windows. POSIX keeps
  the bash fake.

Run on Windows at `7bb5a96f`: typecheck and lint pass, the shared tests pass (54 files, 445 tests),
`provider-status.test.ts` runs its three rows through real version probes of npm-shim fakes, and
the 27 files that newly pass (listed in the gate commit) passed together three times in a row.
The gate is now 276 files and passes in three parts (1976 tests passed, 88 skipped). The third
part's first run had one `git init` timeout in the untouched `huddle/triggers/git/state.test.ts`
and passed when run again. Owner shutdown, PtyManager and the ConPTY lifecycle were not touched,
so `windows-pty-teardown.test.ts` was not rerun.

Still failing on Windows and left out of the gate, by owner: the generated hook cases of
`interactive-agents.test.ts` (S3-3), the headless files (`headless-agents`, `headless/native-turns`,
S3-5, their private socket), `compilation/code-terminal` (S3-9), the worktree file and git route
files (S3-10, S3-11), `integration/e2e`, `sessions/migration/owner` and
`updates/preflight/impact` (POSIX `/bin/cat` and owner fixtures).

Not verified: the every-OS cases on Linux (the POSIX byte snapshots of `applyAgentPath` and
`config.json`, the `lifecycle-version` cases with their POSIX scripts, the Windows-rule identity
case run under an injected platform) are to be run there. No real agent CLI was started, and npm
is the only shim shape exercised (pnpm and Bun shims are unverified). The ConPTY window title,
which the console host sets to the programme path and the daemon stores as `osc_title`, is an
open stage 2 question.

### S3-3 Hook, turn-hook and status line commands for Windows

Built in `fee608b1` on top of `b1dc6fc1`:

- On Windows the account-wide V1 dispatchers have Node twins, `puddle-hooks-v1.mjs` and
  `puddle-claude-hooks-v2.mjs`, generated from the same allowlist as the `/bin/sh` ones
  (`MANAGED_HOOK_HELPERS`). With `PUDDLE_AGENT_HELPER_DIR` set they spawn the pinned helper on
  `PUDDLE_AGENT_HELPER_NODE` and fail rather than fall back. Without it the account helper runs
  on the writer's Node. The Claude twin exits 0 for a background copy, since job attachment is
  refused on Windows.
- Claude hooks and turn hooks use Claude's exec form through `claudeHookEntry` (chat-mode seam 1,
  with `MANAGED_HOOK_HELPERS` and `managedHookEntry`). The Claude status line
  (`claudeStatusLineCommand`, chat-mode seam 2) and Gemini hooks use `windowsShellCommand`: bare
  `/` tokens when every token is plain, else System32 Windows PowerShell with `-EncodedCommand`.
- POSIX dispatchers and settings entries are unchanged, pinned by SHA-256 under injected `linux`
  and `darwin` in `managed-helpers-posix-invariance.test.ts`.

Run on Windows at `fee608b1`: typecheck and lint pass, the shared tests pass (54 files, 445
tests), `windows-hook-commands.test.ts` passes 30 of 30 with real runs through the exec form, cmd.exe,
Windows PowerShell 5.1 and Git Bash against a real `RuntimeSignals` server and pinned helpers, with
an account path holding `'`, a backtick, `$(...)`, spaces and non-ASCII characters and a writer
Node copied to a different path from the pinned one. Each of the six files joining the gate passed
alone three times. The gate is now 282 files and passes in three parts (2057 tests passed, 95
skipped). Owner shutdown, PtyManager and the ConPTY lifecycle were not touched, so
`windows-pty-teardown.test.ts` was not rerun.

One sample each on this machine, each including a Node start and the signal POST: exec form about
480 ms (the first run of the copied `node.exe`), plain through cmd.exe 320 ms, Windows PowerShell
550 ms and Git Bash 290 ms, encoded through cmd.exe 560 ms, Windows PowerShell 925 ms and Git Bash
540 ms. An outer PowerShell `-Command` reported the helper's exit 3 as 1, as section 4 of the plan
recorded.

Skips added on Windows, each with its reason in the test: the two Claude job router cases in
`claude-code/job-hooks.test.ts` (job attachment is refused on Windows, and a Windows case checks the
twin's refusal instead), and six OpenCode cases in `opencode-gemini.test.ts` that spell XDG roots
and worktrees as POSIX paths (S3-7).

Not verified: the every-OS cases on Linux and macOS (the invariance digests, the
`windowsShellCommand` and recognition cases, and the converted dispatch, status line and hook
cases) are to be run there. No real Claude Code or Gemini CLI ran a hook: which shell Claude Code
2.1.303 picks for the status line, exec-form hooks during real turns, and Gemini's real hook shell
remain manual checks with signed-in accounts. PowerShell 7 is not installed here, so `pwsh` as the
outer shell was not run.

### Re-checks of S3-1, S3-2 and S3-3 (2026-12-06)

Linux, Ubuntu 24.04 under WSL2 with Node 22.23.5, after each package's review fixes: install,
typecheck, lint, build, then the whole test suite in five shards. Typecheck, lint and build passed
every time. This covers the every-OS cases each package listed as not run on Linux.

| Package | Tip        | Test files                       | Failing files not in the upstream baseline                |
| ------- | ---------- | -------------------------------- | --------------------------------------------------------- |
| S3-1    | `5518ba00` | 764 passed, 6 failed, 24 skipped | none                                                      |
| S3-2    | `b1dc6fc1` | 769 passed, 5 failed, 24 skipped | none                                                      |
| S3-3    | `626a9350` | 773 passed, 4 failed, 24 skipped | `runtime/attached/lifetime`, `huddle/controller/adoption` |

- `lifetime` timed out once waiting for a viewer replay under full-suite load. It passed 6 of 6
  runs alone on `b1dc6fc1` and 6 of 6 on `626a9350`. It is a timing flake.
- `adoption` failed with `SqliteError: database is locked`, the upstream race described under the
  earlier re-checks. Alone it passed 5 of 6 runs on `626a9350` and 6 of 6 on `b1dc6fc1`.
- The error lines of the four failing files at `626a9350` were read in the shard logs.

Windows, on this machine at `626a9350`, run again after the three packages while another build was
loading the machine:

- Typecheck, lint and build pass. The shared tests pass (54 files, 445 tests).
- `windows-pty-teardown.test.ts` alone passes 24 of 24.
- The two gate lists are identical and sorted (282 files).
- Gate part 3 passed (94 files, 642 tests passed, 41 skipped).
- Gate part 1: all 94 files passed, but the run guard found one Windows PowerShell session shell
  still running after the run and stopped it, which fails the run. The second run of part 1 was
  clean (94 files, 645 tests passed, 38 skipped).
- Gate part 2: one case in `pty/conpty-helper.test.ts` failed ("ends what stays attached once the
  root has gone, never a GUI programme, then the host"). It found one of the two processes that had
  left the console instead of both. The file then passed alone three times (24 of 24 each) and the
  second run of part 2 passed (94 files, 771 tests passed, 16 skipped). No package in this batch
  touched that file.

Open after this re-check:

- The leftover session shell is not explained. The guard's report cut the command line before the
  temporary directory that names the test, so the test that started it is unknown. The per-file
  guard did not catch it, which points at a shell started by a runtime owner, not by the test
  worker. The guard now prints 600 characters and the parent pid, so the next occurrence names its
  test. Until then, treat a shell that outlives its owner under load as possible.
- The `conpty-helper` case can lose one of its two stand-in processes under load. It has not been
  measured over many runs.

### Merge of upstream `0a8fd1f0` (2026-12-06)

Upstream added three commits after v0.5.11: lower SSH bandwidth use, terminal fitting when a
divider drag ends, and terminals that stay responsive during release cleanup. They are merged in
`653fcb15`. Two files conflicted. `CHANGELOG.md` keeps both sides. In
`packages/cli/src/lib/auth/control-channel.ts` upstream moved the staged helper into
`host-control-helper.ts`, and this branch keeps its `checkIpcEndpoint` call on the local host pipe.
The application protocol stays 28.36 and the runtime protocol 1.3.

At `653fcb15`:

- Windows: typecheck, lint and build pass. The shared tests pass (54 files, 445 tests). The daemon
  gate passes in three parts on the first run (282 files, 2061 tests passed, 95 skipped, none
  failed, no leftover process). `windows-pty-teardown.test.ts` alone passes 24 of 24.
- Linux: typecheck, lint and build pass. The whole suite in five shards: 772 test files passed, 6
  failed and 24 skipped. 5667 tests passed, 7 failed and 212 skipped.
  - `huddle/authoring/executable` and `updates/continuity/legacy-transition` are in the upstream
    baseline.
  - `web test/ports/forward-link.test.ts` is a new upstream failure. Upstream added an `accept`
    header in `packages/web/src/lib/transport/api.ts` and its test still expects the old headers.
    This branch does not differ from upstream in either file, and the file fails alone.
  - `huddle/controller/removal` and `huddle/controller/adoption` failed with
    `SqliteError: database is locked`, and `runtime/lifecycle/agent-launch` with a wait timeout.
    These are the timing classes recorded under the earlier re-checks.
  - The error line of each failing file was read in the shard logs.

### S3-4 Claude Code in a Windows owner, recognition and background jobs refused

Built on top of `6c953ff0`:

- Claude conversation recovery (`discoverClaudeRef` in `claude-code/transcript-files.ts`) compares
  the `cwd` a transcript records through `sameNativeCwd`, so `C:\Users\…` matches the worktree
  however it is spelt (case, separators, a `\?\` prefix). Refs are taken with
  `basename(path, '.jsonl')` there and in the catalogue reader, since Windows paths use `\`. POSIX
  keeps exact identity.
- Claude background jobs on Windows hosts. The daemon's `resumeRuntimeProtocol`
  (`claudeJobRuntimeProtocol` in `claude-code/jobs/launch.ts`) refuses a live job with the
  existing `spawn_failed` error and the reason "Claude background jobs are not supported on Windows
  hosts yet", before any launch intent, and the owner's `prepareClaudeJob` raises the same reason
  as an `AgentLaunchError` before Claude's supervisor or any Unix socket is touched. A finished job
  whose recorded process has ended resumes as an ordinary transcript. POSIX is unchanged. The job
  store reads `state.json` through an `lstat` link check on Windows, where Node has no
  `O_NOFOLLOW`, and requires the opened file to be the one observed.
- Recognition needed no change in `process-match.ts`: `windowsProcessCommand` already gives the
  adapters `ps args`-shaped text. `test/agents/windows-recognition.test.ts` pins it for all four
  adapters on every OS with injected Windows process tables (native and upper-case `claude.exe`,
  npm `claude.cmd` to `cli.js`, `codex.cmd` to `codex.js` to the vendored `codex.exe`,
  `gemini.cmd` to `dist/index.js`, the OpenCode chains, and five cases that must not be taken for
  an agent).
- `test/runtime/execution/windows-claude-owner.test.ts` (Windows only) runs a real runtime owner
  with a fake `claude` (an npm cmd shim around Node, the only `claude` on a `PATH` of the test bin,
  Node's directory and System32). It answers `--version` as 2.1.318, runs SessionStart,
  UserPromptSubmit and Stop hooks from `CLAUDE_CONFIG_DIR/settings.json` in their exec form with
  JSON on stdin, and runs the status line through cmd.exe, Windows PowerShell and Git Bash. The
  owner reports `native_sync: full`, the lifecycle ref, running and waiting-for-input turn status,
  each status line reaches the pinned helper, and a second owner resumes with
  `--resume <ref>`. A second case recognises `node …/@anthropic-ai/claude-code/cli.js` below a
  terminal owner's shell as Claude Code.
- `claude-code.test.ts`, `claude-code/jobs.test.ts`, `claude-code/transcript-io.test.ts` and the
  three new files joined the gate (288 files). Two supervisor socket cases in `jobs.test.ts` skip
  on Windows, labelled "Claude Windows supervisor transport unverified".
- Not in the plan: the runtime-test provider fixture's sidecar
  (`test/helpers/runtime-test-adapter.ts`) was spawned without `windowsHide`, and every runtime
  owner test that used it opened a Windows Terminal window on this desktop (39 in one gate run, by
  the window watcher). It now passes `windowsHide: true`.

Run on Windows: typecheck and lint pass, the shared tests pass (54 files, 445 tests) and the
package's files pass. Before the sidecar fix, the first run of gate part 2 failed one case each in
`pty/conpty-helper.test.ts` and `runtime/controller/terminal-gateway.test.ts`, and the second one
case in `huddle/triggers/git/watches.test.ts` (a `git init` timeout). This package touches none of
them, each passed alone and the third run was clean. After the sidecar fix the gate passed in
three parts on the first run (288 files, 2107 tests passed, 97 skipped, none failed), no leftover
process was reported, and the window watcher logged no window.

Not verified: the every-OS cases on Linux and macOS (recognition tables, the injected-platform job
cases and the cwd recovery case) are to be run there. No real Claude Code ran: exec-form hooks
during real turns, the shell the real status line uses, typed input through ConPTY, Esc and
cancel, stop and resume, and whether Claude background jobs exist on Windows and over what
transport, remain manual checks with a signed-in account. Codex, Gemini CLI and OpenCode are not
installed here, so their recognition chains are the documented install shapes, not observed ones.

### S3-5 Headless turns on Windows: token-gated private pipe and the owner's console stop

Built on top of `b4bfbaed`:

- `prepareHeadless` (`agents/headless/control.ts`) on Windows listens through `listenPrivate` on
  a random `\\.\pipe\puddle-headless-<uuid>`. The driver gets a 32-byte token in its environment
  (`PUDDLE_HEADLESS_TOKEN`, through a new optional `env` on the launch resource that the runtime
  owner and the legacy owner merge over every other layer), never in its argv, and removes it
  before starting the CLI. `admitWithToken` hands a connection to the control only once its first
  line is a `ready` carrying the token, compared in constant time, and destroys it on any other
  first line, after 4 KiB without a line or after 10 s. Nothing is written to a connection before.
- The pipe's DACL is Node's default: Everyone and Anonymous may open it for reading, and only the
  owner, SYSTEM and Administrators may write (checked on this machine with a .NET pipe client).
  The plan's owner-only DACL is not available from Node, so the protection is the random name,
  the write restriction and the token.
- On Windows the control resolves the CLI before anything is sent (`headlessRun`, through
  `agentSpawnSpec` on the owner's environment under the captured one, the driver's variables over
  both): only absolute `Path` entries, npm `.cmd` shims unwrapped to `node.exe <script>`. A CLI
  that is not on `Path` fails the turn with nothing written.
- The Windows driver is a separate inline source (`WINDOWS_HEADLESS_TERMINAL_SOURCE`). It starts
  the CLI hidden, not detached, with piped streams, so the CLI has a console of its own, and
  answers each `run` with `spawned` (the CLI's pid and the clock around its start). Cancelling (an
  abort, Ctrl+C in the terminal, invalid structured output, a binding failure) has the control run
  stage 2's `stopOwnConsole` once per turn with the owner's own ConPTY helper, the root bounded by
  that start window and the stop time. The helper's `endRoot` asks the driver to end the CLI by its
  handle (`end-root`). The control then sends `stopped`, and the driver holds a cancelled turn's
  exit back until then, so no turn is admitted while what the CLI left on its console still runs.
  A stop that answers `unavailable` never falls back on the process tree: the session admits no
  further turn and says so in the terminal. A `stopped` that cannot be sent is never sent again:
  the control closes the driver.
- An owner stop (`close`, awaited by the resource's `dispose`) cancels a running turn and ends its
  console while the driver can still be asked. A driver that ends (its CLI goes with libuv's job)
  leaves the console stop to the control, run once when its connection closes.
- POSIX is unchanged: `HEADLESS_TERMINAL_SOURCE` keeps its bytes (a SHA-256 test), the POSIX
  resource has no `env`, the `run` message carries the same fields and the control never asks for
  a console stop.

Tests:

- Every OS, `test/agents/headless/console-stop.test.ts`: the POSIX source digest, POSIX `run`
  fields and resource, token admission with stand-in sockets (token in one chunk, in pieces and
  late, five refused first lines, 4 KiB without a line, an injected deadline), the Windows CLI
  resolution (absolute CLI, case-insensitive variables, a CLI not on `Path` failing before any
  write), and the cancel paths with an injected console stop (stop waits for `spawned`, runs once,
  holds the turn until `stopped`, `unavailable` blocks the session, an output failure, a CLI
  without a pid, an owner stop, a driver that has gone, a finished turn).
- Windows, `test/agents/headless/windows-headless.test.ts`, with the spared tree of the compile
  and notebook stops as the CLI: the pipe's DACL and token (an intruder with a wrong token and a
  late holder of the right one both receive nothing, the driver's command line never names the
  token). Cancel ends the CLI, its attached child and the orphan left through `cmd /c start /b`,
  spares the detached child, the GUI programmes and the `Start-Process -WindowStyle Hidden` child,
  and the turn ends only after they have gone. An owner stop and a driver that ends do the same.
- `test/agents/headless/writes.test.ts` names `process.execPath` as its stand-in CLI, since a
  bare `fake` now fails on Windows before the send capacity it tests is reached.
- `runtime/execution/headless-native-turns.test.ts` lost its stage 3 skip and passes both rows in
  real runtime owners.

Run on Windows: typecheck and lint pass, the shared tests pass (54 files, 445 tests), and the gate
passed in three parts on the first run (294 files, 2184 tests passed, 98 skipped, none failed) with
no leftover process reported and no window logged by the window watcher.
`pty/windows-pty-teardown.test.ts` passed 24 of 24. Six files joined the gate:
`agents/headless-agents`, `agents/headless/console-stop`, `agents/headless/native-turns`,
`agents/headless/windows-headless`, `puddlang/outcomes` and
`runtime/execution/headless-native-turns`.

Not verified: the every-OS cases on Linux and macOS are to be run there. No real agent CLI ran
headless here (Claude Code `-p` with a signed-in account, and Codex, Gemini CLI and OpenCode,
which are not installed). `runtime/lifecycle/programme-launch` and `programme-spawn` keep their
stage 2 follow-up skip (their fixtures stop owners with SIGTERM).

### S3-6 Codex in Windows owners

Built on top of `2c3540ee`:

- The lifecycle app-server (`agents/codex/lifecycle.ts`) starts through `spawnAgent` on an
  `agentEnv` environment: on Windows the CLI is resolved from absolute `Path` entries only (an
  npm `codex.cmd` runs as `node.exe codex.js`), started hidden with no inherited standard streams,
  so it has a console of its own, and Puddle's working-directory search setting is taken out of
  its environment, since it runs the agent's commands. POSIX keeps `{...process.env, ...env,
CODEX_HOME}` and the bare name.
- The stop moved to `agents/codex/lifecycle/stop.ts` (`stopCodexAppServer`). POSIX is unchanged:
  SIGTERM to the launcher, SIGKILL after 1.5 s, then the wait for its exit. On Windows it runs
  stage 2's `stopOwnConsole` on the launcher's pid and the creation window recorded around its
  spawn (`childProcessTree`): the launcher ends by its handle and what the ConPTY helper finds
  attached to its console ends with it. Without the helper, or when the helper finds no console of
  the launcher's, npm's node launcher has its direct native child ended by pid, only while the
  launcher runs and has not been ended, then the launcher. A native `codex.exe` ends alone. The
  launcher is ended by its handle once 1.5 s have passed whatever the console stop is doing, and
  the stop resolves only once the launcher has exited and the console stop has settled. The rules
  and cases are the fork's `windows-stop.ts`, rebuilt on `pty/own-console.ts`.
- `codexThreadIndex` (`codex/threads.ts`), `rolloutsFor` (`codex/rollout.ts`) and
  `foregroundStart` (`codex/lifecycle/thread-kind.ts`) compare working directories through
  `sameNativeCwd` on Windows (the state index is read without the SQL `cwd` filter there and
  filtered after). POSIX keeps exact identity and the SQL filter.
- The Codex adapter sets `detachedForks: process.platform !== 'win32'`, so a Windows daemon never
  asks for detached forks and fresh chats (the viewer is a `/bin/sh` programme), and the lifecycle
  also ignores such a request on Windows. The `SSH_TTY` rule stays, recorded as unverified there.

Tests:

- Every OS, `test/agents/codex-windows-stop.test.ts`: the fork's stand-in cases (console members
  ended and nothing else, children started meanwhile, a pid the table cannot vouch for, no table,
  the npm and native launchers without the helper, the helper losing the console's host, a
  launcher on another console), the POSIX SIGTERM and SIGKILL deadline, and the Windows deadline
  ending the launcher by its handle while the console stop is still reading the table, after which
  nothing is ended by pid. `test/agents/codex/windows-identity.test.ts`: the thread index,
  rollouts and thread start for one directory spelt differently, POSIX exact identity, and the
  POSIX spawn options as a plain spread with no Windows options.
- Windows, real: the same file's three spared-tree cases (an npm-style launcher whose native child
  runs the tree, with and without the helper, and a compiled native launcher without the helper).
  `runtime/execution/codex.test.ts` and `runtime/execution/codex-native-turns.test.ts` lost their
  stage 3 skips and pass in real runtime owners with the fake CLI as an npm cmd shim (made by
  `writeFakeExecutable`) on a `PATH` of the test bin, Node's directory and System32.
  `agents/codex/launch.test.ts` and `agents/codex/lifecycle/native-observation.test.ts` pass with
  the same kind of fake (`writeCodexFixture` writes an ES module twin on Windows).

Run on Windows: typecheck and lint pass, the shared tests pass (54 files, 445 tests), the gate
passed in three parts on the first run (300 files, 2220 tests passed, 98 skipped, none failed)
with no leftover process reported and no window logged by the window watcher, and
`pty/windows-pty-teardown.test.ts` passed 24 of 24. Six files joined the gate:
`agents/codex-windows-stop`, `agents/codex/launch`, `agents/codex/lifecycle/native-observation`,
`agents/codex/windows-identity`, `runtime/execution/codex` and
`runtime/execution/codex-native-turns`.

Not verified: the every-OS cases on Linux and macOS are to be run there. Codex is not installed
here, so its install shape on Windows, the real app-server and `--remote` TUI under ConPTY,
`codex login status`, clipboard behaviour without `SSH_TTY` and the shared daemon's retention
remain manual checks with a signed-in account. `agents/codex/native-switch` and
`agents/codex/native-tui` need a real Codex (`PUDDLE_NATIVE_CODEX_TEST=1`) and stay out of the
gate.

### Re-checks of S3-4, S3-5 and S3-6 (2026-12-06)

Windows, on this machine at `35252f66`, run again after the three packages and their review fixes:

- Typecheck, lint and build pass. The shared tests pass (54 files, 445 tests).
- The two gate lists are identical and sorted (300 files).
- The daemon gate passes in three parts, each on its first run: 300 files, 2221 tests passed, 98
  skipped, none failed, and no leftover process reported.
- `windows-pty-teardown.test.ts` alone passes 24 of 24.
- The window watcher (it logs every console window that becomes visible, with its process chain)
  logged nothing during these runs. Its last entry is from 12:03, before `b6e114ab` hid the
  runtime-test sidecar. Before that fix it had logged 39 Windows Terminal windows, all from that
  sidecar.

Linux, Ubuntu 24.04 under WSL2 with Node 22.23.5. After each package's review fixes: install,
typecheck, lint, build, then the whole test suite in five shards. Typecheck, lint and build passed
every time.

| Package | Tip        | Test files                       | Failing files not in the upstream baseline                |
| ------- | ---------- | -------------------------------- | --------------------------------------------------------- |
| S3-4    | `b4bfbaed` | 775 passed, 5 failed, 25 skipped | none                                                      |
| S3-5    | `2c3540ee` | 775 passed, 6 failed, 25 skipped | `huddle/controller/removal`, `huddle/controller/adoption` |
| S3-6    | `35252f66` | 776 passed, 8 failed, 26 skipped | `huddle/operations/two-agents`                            |

- All three extra files failed with `SqliteError: database is locked`, the upstream race recorded
  under the earlier re-checks. Alone, `removal` passed 5 of 6 runs on `2c3540ee` and 6 of 6 on the
  tip before it. `adoption` and `two-agents` passed 6 of 6 on both tips.
- A second run at `35252f66`: typecheck, lint and build pass, and the batch's own test files pass
  (the Claude job and recognition tests, the headless folder, the Codex folder and stop tests, and
  the three runtime owner files: 24 files passed, 212 tests, with the 3 Windows-only files skipped).

Seen during the batch and not explained:

- `runtime/execution/codex.test.ts` failed twice in a row on Windows with
  `SqliteError: database is locked`, once in a combined run and once alone straight after. It then
  passed alone four times, once with the package's changes stashed.
- `runtime/windows-daemon.test.ts` failed once in gate part 3 and passed alone and in the rerun.
  No package in this batch touched it.
- Before the sidecar fix, gate part 2 failed twice on files no package touched
  (`pty/conpty-helper`, `runtime/controller/terminal-gateway`, then a `git init` timeout in
  `huddle/triggers/git/watches`). Each passed alone. The visible windows were loading the desktop
  at the time.

Known gap from S3-5: if an owner crashes during a headless turn, the driver ends the CLI by its
handle only. Processes the CLI left on its own console keep running, where a POSIX driver ends the
whole process group. The owner's crash reap knows terminal consoles only. A clean cancel, an owner
stop and a driver exit all run the console stop.

Still open: product code can show a console window when it is started from a process with no
console (the desktop app, a scheduled task, a detached frontend). The gates do not reproduce that,
because their owners get a hidden console. Package S3-W hides every such site and adds a lint
check.

### S3-W No console windows on the user's desktop

Built on top of `40407987`:

- Every product `child_process` spawn sets `windowsHide`, or carries a `windows-hide-exempt:`
  comment with its reason. Hidden now: every git call (`git/exec.ts`), the agent CLI probes and
  spawns in `agents/agent-process.ts`, Windows compile commands, the puddlang runner, huddle workers
  and huddle fixture runs, the CLI's detached frontend and refresh, the update continuation's
  updater, the standalone CLI installer, `LocalTransport`, the desktop packaging script and the
  build and smoke scripts. Exempt with a reason: POSIX-only tools (`ps`, `lsof`, `ss`, `flock`,
  `systemctl`, `launchctl`, `sysctl`, `xprop`, `xcrun`, `readelf`, the macOS desktop update and
  the Linux AppImage install), and two GUI programmes that must stay visible.
- The browser opener on Windows is now System32 `rundll32.exe url.dll,FileProtocolHandler <url>`
  rather than `cmd /c start "" <url>`. rundll32 is a GUI programme, so no console exists to flash,
  and it is not hidden, since `windowsHide` would hand SW_HIDE on to the browser. The URL no longer
  passes through cmd.exe, whose parser cut a URL at `&`. Explorer (`file-manager.ts`) is not hidden
  for the same reason.
- ssh and scp (`transport/ssh.ts`, `transport/tunnel.ts`) are hidden only when a graphical
  embedder supplies askpass (`SshTransport.hideConsole`). The terminal CLI keeps sharing its own
  console, where Windows OpenSSH reads passwords, so prompts are unchanged.
- `puddle upgrade cli` and `puddle remove cli` start npm through `spawnNpm`
  (`cli/manage-cli.ts`), which uses the shared `resolveSpawn`: POSIX runs `npm` as before, and
  Windows runs the `npm.cmd` batch file through cmd.exe with checked quoting, hidden.
- `detached` stays on the CLI's detached frontend and on the detached test owners. A Windows child
  that is not detached joins libuv's kill-on-close job and would end when its launcher exits, so
  dropping `detached` to get a hidden console would break the frontend's survival. A detached
  child has no console at all, which is why everything it starts must hide its own console, and
  the guard below enforces that.
- `scripts/check-windows-hide.mjs`, run by `pnpm lint`, parses `packages/*/src`,
  `packages/*/scripts` and `scripts/` with the TypeScript compiler and refuses a call of `spawn`,
  `spawnSync`, `exec`, `execSync`, `execFile`, `execFileSync` or `fork` (named, namespace, default,
  dynamic and promisified forms, and `(injected ?? spawn)(…)`) whose options do not visibly set
  `windowsHide`. It follows options through variables, spreads, `x.windowsHide = …` assignments and
  local helper functions, accepts a Windows-only conditional spread, and reports a spawn function
  passed on as a value. Test files are held to `scripts/lib/windows-hide/test-baseline.json`, a
  count per file that may only go down: 103 unhidden test calls in 53 files remain, most of them
  POSIX-only tests (install scripts, fake ssh, `ps`). The detached fixture owners and the helpers the
  audit named (runtime fixture, runtime daemon, huddle launch and spawn service, live-runtime,
  release, huddle owner process, git fixtures, huddle execution, hook commands) now hide their
  children. Spawn calls inside embedded script text (template strings, such as the Claude job hook
  dispatcher and the POSIX headless driver) are not seen by the guard.

Tests: `scripts/lib/windows-hide/check.test.mjs` (10 cases, `node --test`, also in CI);
`packages/cli/test/serve/browser.test.ts`, `packages/cli/test/cli/manage-cli-npm.test.ts` (the
Windows npm.cmd case runs on Windows only, since the PATH lookup follows the host) and
`packages/cli/test/transport/ssh-console.test.ts`, each asserting the options passed to an
injected or mocked spawn; `packages/daemon/test/worktrees/git-exec-console.test.ts` for git and
the POSIX agent spawn options (only `windowsHide` added).

Run on Windows: typecheck and lint pass, the shared tests pass (54 files, 445 tests), the new CLI
and daemon tests pass. Gate parts 2 and 3 passed (100 files each). Part 1 failed twice on
`runtime/execution/codex.test.ts` with `SqliteError: database is locked` at its ledger
`compareGrant` (line 102), the flake recorded in the earlier re-checks, and passed alone three
times. `pty/windows-pty-teardown.test.ts` failed one case on its first run and passed 24 of 24 on
the second. The window watcher logged nothing between 17:20 and the end of the runs, no leftover
process was reported, and none was found afterwards. `git-exec-console` joined the gate (301
files).

Not verified: the every-OS cases on Linux and macOS are to be run there. Most CLI test files
around the changed modules do not run on Windows today (fake ssh scripts with shebangs fail with
`EFTYPE`, POSIX mode bits, Linux paths). The real browser, Explorer, npm and ssh openings were not
run, by design. Each hidden git call now gets a hidden console host of its own on Windows, whose
cost was not measured.

#### S3-W review fixes

- The guard counts only the literal `windowsHide: true` (or `x.windowsHide = true`). `false`, a
  platform test, a shorthand or a variable needs a reasoned marker. One marker exempts exactly one
  call: the call containing it, else the call it trails on the same line, else the next call
  after it. A marker inside `Promise.all([…])` no longer covers the second call. The nine
  `hideConsole` ssh/scp sites now carry markers, and no test file's count changed.
  `check.test.mjs` now has 12 cases, and both new ones fail on the previous checker.
- Measured inside a process that owns a windowless console (60 runs per way, twice each):
  `git status --porcelain` had a median of 86-87 ms sharing that console and 113-114 ms with
  `windowsHide`, which gives each call a windowless conhost.exe of its own. `git()` and
  `gitBuffer()` now hide only when the daemon has no console, which they check on every call by
  opening `\\.\CONOUT$`. A child that inherits its parent's console never gets a window. A hidden
  child (CREATE_NO_WINDOW) answers `console` and a detached child answers `EBADF`, as
  `worktrees/git-console-probe.test.ts` checks for real on Windows. POSIX keeps `true`.
- The desktop's tunnels and `copyTo` inherit stderr, so libuv withholds CREATE_NO_WINDOW and
  only SW_HIDE hides their new console. Public Windows Terminal reports (microsoft/terminal#12464)
  say a default terminal does not honour a hide request made at start. These sites are therefore
  not claimed hidden in docs/windows.md decision 20. Piping their stderr needs the owner's decision
  and belongs to stage 4 (the desktop's SSH from Windows clients). They were not tried by hand,
  because that could open a visible window.

### Re-checks of S3-W (2026-12-06)

The Linux check of the package found that the CLI and desktop bundles no longer built: their
esbuild alias for `@puddle/shared/node` swallowed the new `@puddle/shared/node/platform` imports.
`068515a1` adds the exact alias to both build scripts.

Windows, on this machine at `068515a1`, run again after the package, its review fixes and the
build fix:

- Typecheck, lint and build pass. The guard prints "product sources clean" with 103 test calls in
  53 files left. Its own tests pass 12 of 12.
- The shared tests pass (54 files, 445 tests). The new CLI tests pass (3 files, 8 tests).
- The two gate lists are identical and sorted (302 files).
- Gate parts 2 and 3 pass on their first run (101 and 100 files). `windows-pty-teardown.test.ts`
  alone passes 24 of 24.
- Gate part 1 failed once more on `runtime/execution/codex.test.ts` with `SqliteError: database is
locked` at its own `ledger.compareGrant` call (line 102 then). This is now explained. The host
  memory ledger is opened with no lock wait, and the test returns its pressure grant at the moment
  the owner is writing its own. The test's first ledger write was already inside a retry and this
  one was not. It now retries too, which is safe because a refused attempt commits nothing. With
  that change the file passed 6 of 6 alone and gate part 1 passed twice in a row (101 files, 675
  tests passed, 38 skipped). The file had failed in four of the six part 1 runs before it.
- The window watcher logged nothing from 17:20 to the end of these runs.

Linux, Ubuntu 24.04 under WSL2, at `068515a1`: install, typecheck, lint and build pass. The whole
suite in five shards gave 9 failing files of 809 (5749 tests passed, 8 failed, 224 skipped), all in
the recorded baseline or its timing classes: `web test/ports/forward-link`,
`runtime/lifecycle/terminal-launch` and `agent-launch`, `huddle/authoring/executable`,
`updates/continuity/legacy-transition`, `agents/claude-code/transcript-io` and
`huddle/controller/removal` ("database is locked"). A second run of the package's own tests there
passed: the guard's 12 tests, the guard itself, the four CLI files (12 tests, the Windows npm case
skipped) and the two git files (`git-console-probe` is Windows only and skipped).

Linux at `b60432c6`, after the Codex test change: typecheck, lint and build pass. The
`runtime/execution` tests gave 13 files passed and 1 skipped, 44 tests passed and 2 skipped.

A correction to the review fixes above. They say public reports show that a default Windows
Terminal does not honour a hide request made at start. The cited report, microsoft/terminal#12464,
is about a programme that starts visible and hides itself afterwards. Windows Terminal's source
(`_shouldAttemptHandoff` in `src/server/IoDispatchers.cpp`, read on 2026-12-06) refuses the
hand-off for a process created with SW_HIDE, so such a console should stay in the hidden inbox
host. That covers the desktop's tunnels and `copyTo`, and `createWindowsProcess` (WMI, ShowWindow
0), which starts runtime owners. It is read from source and not seen on this machine: the gate
does not start an owner through real WMI unless `PUDDLE_TEST_WINDOWS_WMI=1` is set, and trying it
could open a window on the desktop. It needs one run by hand with the watcher on.

Not verified: a real browser, Explorer, npm or ssh start. Whether `rundll32 FileProtocolHandler`
brings the browser to the front. Anything on macOS.

### S3-7 Gemini CLI and OpenCode in Windows owners

Built on top of `b60432c6`:

- Gemini CLI (`agents/gemini-cli/index.ts`): the chats directory for a worktree comes from the
  CLI's own `projects.json` map through the new `geminiChatsDir`, which on Windows also accepts a
  key naming the same directory through `sameNativeCwd`, since Gemini lower-cases those keys there
  (source reading, as on the fork). An exact key still wins, and POSIX stays exact.
- OpenCode (`agents/opencode/index.ts`): the JSON session store took each file's name by splitting
  its path on `/`, so on Windows no `ses_*.json` was ever recognised. It now uses `basename`.
  Session directories are compared through `sameNativeCwd` in the new exported
  `openCodeSessionsFor` (exact on POSIX). The headless driver (`opencode/headless.ts`) joins its
  four XDG roots natively on Windows, as the interactive `env` already did, rather than writing
  `C:\…/data`. POSIX keeps its text. `opencode/store.ts` and `opencode/plugin.ts` needed nothing:
  the store's directory filter has no caller, and the plugin loaders already import by file URL.
- No wire change.

Tests:

- Every OS, `agents/opencode-gemini.test.ts`: its six OpenCode cases lost their S3-7 skip and pass
  on Windows (they failed there only through the `/` split, and the env case now expects a native
  join on Windows). New cases with Windows-spelt directories and injected platforms: OpenCode
  sessions recorded as `c:/…` and `\\?\C:\…` match on win32 and not on linux or darwin, Gemini
  finds chats through a lower-cased key on win32 only with an exact key winning, and the OpenCode
  headless roots are joined natively on win32 with the POSIX text pinned for linux and darwin.
  `agents/headless-agents.test.ts` compares the driver roots with `/` separators on Windows.
- `agents/opencode/launch.test.ts` writes its fake `opencode` as an npm cmd-shim around Node on
  Windows (the POSIX script unchanged), so the `--standalone` arguments for 1.18.10, 2.0.0, 2.2.5
  and 3.0.0 and the headless private-server modes are checked on Windows. Its headless child now
  gets the resource's environment (the Windows headless token) and starts hidden.
- Windows, real, a new `runtime/execution/windows-gemini-opencode-owner.test.ts` (shared pieces
  moved from `windows-claude-owner.test.ts` into `test/helpers/windows-agent-owner.ts`). A real
  owner runs each fake as the only one on its `PATH`. The fake `gemini` (0.53.1) runs each Puddle
  hook string through `powershell.exe -NoProfile -Command` with JSON on stdin. The fake
  `opencode` imports the account's V1 server entry (as 1.18.10) or V2 TUI entry (as 2.2.5, with
  `--standalone`, and a stand-in `solid-js` in the account's config `node_modules`) by file URL
  from `XDG_CONFIG_HOME` and drives them with stand-ins for OpenCode's plugin context. Each case
  asserts full native sync, the lifecycle ref, a typed turn moving the owner to running and back
  to waiting for input through the turn hooks or plugin, `{}` on every Gemini hook's stdout, the
  account directory as `GEMINI_CLI_HOME` or as the root of every XDG variable, and a resume in a
  fresh owner with `--resume <ref>` or `--session <ref>`. A check with the turn start removed made
  the Gemini and OpenCode 2.2.5 cases fail at waiting for input, as they should.

Run on Windows: typecheck, lint and build pass, the shared tests pass (54 files, 445 tests), and
the gate passed in three parts on the first run (304 files, 2247 tests passed, 92 skipped, none
failed). No leftover process was found and the window watcher logged nothing. Two files joined
the gate: `agents/opencode/launch` and `runtime/execution/windows-gemini-opencode-owner`.

Not verified: the every-OS cases on Linux and macOS are to be run there. Neither Gemini CLI nor
OpenCode is installed here, so these remain manual checks with a signed-in account: each CLI's
install shape on Windows, the shell Gemini CLI really runs hooks through and its `projects.json`
key casing, `GEMINI_CLI_HOME` isolation, whether OpenCode honours the XDG roots on Windows
(`auth.json` under the account's `XDG_DATA_HOME`, the credential boundary, so no support claim
until then), plugin loading by file URL and where real OpenCode 2 resolves `solid-js` from,
`--standalone`, `auth list` and `export`. `agents/opencode/native-switch` needs a real OpenCode
and stays out of the gate.

#### S3-7 review fixes

The session that ran the review fixes ended before they were committed. The edits were left in
the working tree, complete for both findings. They were checked and committed by hand.

- The changelog entry no longer says OpenCode runs on Windows. It describes the discovery fixes
  and says OpenCode is not supported there until a signed-in run shows `auth.json` under the
  account's own `XDG_DATA_HOME`, as decision 13 in docs/windows.md does.
- Gemini's Windows fallback no longer takes whichever matching key comes first in
  `projects.json`. Keys that name the same directory and agree on the project are not ambiguous.
  When they differ, only the lower-cased key Gemini writes on Windows is taken. With no such key
  the lookup returns nothing, so discovery refuses and never reads a stale project. An exact key
  still wins first, and POSIX stays exact.
- A new every-OS case in `agents/opencode-gemini.test.ts` covers the three situations. With the
  fix stashed it failed (1 failed, 22 passed), and with the fix it passes.

Run on Windows after the fixes: `agents/opencode-gemini.test.ts` and
`agents/opencode/launch.test.ts` pass (2 files, 31 tests). Typecheck and lint pass. The whole gate
was run again with the batch, see the re-check below.

### S3-8 Shared conversation store through junctions, hand-off budget, `prompt_too_long`

Built on top of `1da270cf`, carrying fork commits `469de242`, `a4471f4c`, `7c37f2df` and
`3b44cbfc`:

- Conversation sharing (`sessions/conversation-share.ts`, copied from the fork tip, unchanged
  upstream since): Windows links store dirs with directory junctions, which need no Developer
  Mode or elevation. A store dir is replaced only after its junction exists under a staging name
  beside it, so an entry that cannot hold one keeps its own dir with sharing off and the reason
  logged. A dir a live agent holds a file open in is put back as it was and adopted on a later
  pass, as is a junction refused with EBUSY, EPERM or EACCES. Boot reconcile removes a staged
  junction a crash left behind, and link targets compare case-insensitively there. Nothing is
  ever copied. The manager takes an injectable `platform`.
- First prompt budget: the new `sessions/windows-prompt.ts` (`assertWindowsPromptFits`, on stage
  2's `quoteWindowsArgument`) and `sessions/launch-prompt.ts` (`launchPrompt`,
  `worktreeFreshness`). `SessionService.create` refuses an interactive first prompt whose quoted
  launch text passes 24,000 characters with `400 prompt_too_long`, after the account and
  permission checks and before any worktree, session row or launch intent. It measures every
  launch text the worktree may give it (onboarding preamble with the notes, or the concurrency
  note). Headless prompts go on stdin and are not measured. POSIX composes nothing there.
- Hand-off (`sessions/handoff.ts`): on Windows the briefing is composed to fit the same budget
  with the concurrency note before it (`launchPromptFor`), the git sections keep their first
  4,000 characters each, and the transcript tail shrinks by the measured overflow. POSIX text is
  unchanged.
- Catalogue (`sessions/conversation-catalogue.ts`): on Windows the native cwd's worktree and the
  listed worktrees are compared through `canonicalHostPath`/`sameHostPath`, while the placement
  lookup key stays the `canonical_worktree_path` SessionStore writes for the inserted path.
- Wire: application 28.68 (`prompt_too_long`, Windows daemons only), with `PROTOCOL.md`, the
  shared test, SPEC (§5 hand-off and shared store, §6 `POST /api/sessions` and hand-off) and the
  changelog.

Tests:

- Every OS: `sessions/handoff-budget.test.ts` (the budget under injected win32, with and without
  launch text, and the POSIX prompt for linux and darwin pinned by the SHA-256 taken from the
  module before the change), `sessions/launch-prompt.test.ts` and `sessions/windows-prompt.test.ts`
  (refusal under injected win32, a no-op that composes nothing on linux and darwin, quoting
  measured). `sessions/conversation-share.test.ts` runs its manager cases twice off Windows, the
  second time forced onto the win32 paths, and has a staged-junction case and injected junction
  refusals: EINVAL, ENOTSUP and EXDEV leave sharing off, EBUSY, EPERM and EACCES are retried
  (logged once) and linked once the refusal ends.
- Windows, real: in `conversation-share.test.ts` the live Node fake agent's store is adopted
  through a junction (checked by its reparse tag through `fsutil reparsepoint query`, which no
  display language changes) and grows through it, deleting an account and
  removing a junction recursively leave the canonical store whole, and a store dir held open is
  left in place with no staged junction behind, then adopted once released. In
  `windows-prompt.test.ts` a prompt past the budget, and one that long onboarding notes push past
  it, are refused with no row, worktree or directory left, and a joined worktree measures only the
  concurrency note. The two `handoff.test.ts` cases skipped for S3-8 run on Windows, reading the
  ConPTY output without escape sequences. A Windows catalogue case maps a cwd spelt in lower case
  with `/` to its worktree, and two keep one placement over repeated scans: a repository
  registered in lower case, and a native realpath standing in for a mapped drive's share.

Run on Windows: typecheck, lint and build pass, the shared tests pass (54 files, 446 tests), and
the gate passes in three parts (307 files, 2267 tests passed, 91 skipped). Three files joined the
gate: `sessions/handoff-budget`, `sessions/launch-prompt` and `sessions/windows-prompt`. Parts
two and three each failed once under load in files this package does not touch and passed on a
rerun of the part: a 5 second `git init` in `huddle/triggers/git/watches`, then
`claude-code/transcript-io`, `host/lifecycle/shutdown`, `huddle/triggers/custom/worker` and
`runtime/windows-daemon` (`runtime_stop_unconfirmed`), then `notebooks/kernel-windows-tree`
("timed out waiting for the whole tree"), each passing alone. `claude-code/transcript-io` also
failed once alone at `1da270cf` without this package, so it is an existing flake. The window
watcher logged nothing and no test process was left running. The run guard stopped a fake agent
and its conhost left by `agents/agent-notifications.test.ts`: its second case never kills the
session it creates, which explains the leftover of stage 2 lesson (k).

Not verified: the every-OS cases on Linux and macOS are to be run there (the POSIX hand-off digest
was taken on Windows from the unchanged module, whose POSIX output involves no platform text).
Developer Mode is on here, so this machine also allows directory symlinks: the junction path is
shown by its reparse tag, not by a refusal of symlinks. A volume that cannot hold a junction (a
network share) was not available, so its refusal is injected (EINVAL, ENOTSUP, EXDEV) and the
real error code such a volume returns is still to be seen. The catalogue case also
passed before the change, because Git prints the real case for `--show-toplevel`. Real Claude
Code reading a conversation through a junction, and a real hand-off between two signed-in CLIs,
remain manual checks.

Review fixes on top of `235d1870`: the catalogue looks up and inserts placements under one key
(SessionStore's `canonical_worktree_path`), so a native realpath that names another spelling
(a mapped drive's share) no longer makes every later scan fail on
`idx_sessions_conversation_placement`; the Windows hand-off budget never exceeds the transcript,
so a short transcript that overflows takes a few compositions instead of about 11,500; a busy
junction refusal is retried instead of turning sharing off until restart; the junction check in
the tests reads the reparse tag; `handoff-budget.test.ts` builds its repository once and removes
it and its log directory. Each behaviour fix has a test that failed before it. Typecheck, lint,
build and the shared tests pass, and the gate passes in three parts (307 files, 2276 tests passed,
91 skipped). `pty/conpty-helper.test.ts`, untouched, failed in part two twice ("never ends a GUI
programme": no console host recorded for the stand-in) and once in three runs alone (the case of
stage 2 lesson (l)); part two then passed on a third run.

### S3-9 Command terminals, code files, LaTeX and notebooks on Windows hosts

Built on top of `2b311561` in two commits. The first (`9b7f337e`) carries fork commits
`33bd86c8`, `09cf0aba`, `cbb6c0bc`, `3d41a427`, `37581d45`, `6ac681dc`, `a2bf04d1`, `371f8799`
and `17f93b16`. The second carries `a2bf04d1`, `371f8799`, `a514af02`, `187eb804`, `daea7875`
and `02dc7182`.

- Command terminals (`sessions/terminal-command.ts`): POSIX keeps its `/bin/sh -c` wrapper byte
  for byte (a snapshot test holds it). Windows runs the daemon's own `node.exe` on an inline
  wrapper (docs/windows.md decision 14). It prints the same banner, runs each step with inherited
  stdio while ignoring Ctrl+C itself, reports 130 for an interrupted step, prints
  `[Process exited with status N]` and hands over to the session shell. Commands are resolved
  against the daemon's environment through `resolveSpawn`, so npm shims are unwrapped and other
  batch files run through cmd.exe with strict quoting. `SessionService` no longer refuses
  Windows command terminals. It checks the shell and the command before any session row exists,
  so an argument cmd.exe cannot carry is refused with `500 spawn_failed` and leaves nothing
  behind.
- Code files (`code/discovery.ts`, `code/recipes.ts`, `code/provider.ts`): tools are found
  through PATHEXT in `Path`, the active venv's `Scripts` and the per-user and `%ProgramFiles%`
  install folders, never the drive root or `%ProgramData%`. Recipes declare their hosts. A
  PowerShell recipe is Windows only, Shell and Zsh are POSIX only, and the managed binary is
  `programme.exe`. Command templates keep backslashes literal and quote with `"`. Watch events
  compare file names case-insensitively on Windows.
- LaTeX (`latex/discovery.ts`, `latex/compiler.ts`, `latex/provider.ts`): MiKTeX, TeX Live and
  TinyTeX default folders are searched, latexmk is offered only when a Perl can run it, and
  builds use the overridden environment under every spelling of `Path`. Run directories are
  renamed and pruned with retries.
- Notebooks (`notebooks/environments.ts`, the new `notebooks/python-env.ts`, `kernels.ts`,
  `kernel-bridge.ts`, `bridge.ts`): Python discovery covers `py -0p`, venvs with
  `Scripts\python.exe`, Conda environments and App Execution Aliases (not the redirector stub).
  A console-script launcher leads to the interpreter behind it. The bridge runs with
  `PYTHONIOENCODING=utf-8` and a Conda prefix on `Path`, and a temporary kernelspec that Windows
  still holds open is left for later removal instead of failing the run.
- No wire change. SPEC (Windows command terminals, recipes, LaTeX and notebook discovery) and the
  changelog are updated.

New real tests on this machine, each Windows only: `runtime/windows-command-terminal` runs a
command terminal in a real runtime owner, interrupts it with Ctrl+C, sees status 130 and types
into the Windows PowerShell that follows. `sessions/windows-terminal-refusal` runs a command
terminal through the legacy owner to its shell and refuses a batch argument with `%` before any
session row exists. `compilation/code-terminal` runs a PowerShell script and a file reached
through a junction. `compilation/latex-windows` builds a document with the host's TinyTeX and
reads a TeX error back as a line 3 diagnostic. `notebook-environments` finds the `py` launcher's
interpreters (python.org 3.13, the Store's 3.12 and a uv build) and a venv made with
`-m venv --without-pip`.

Run on Windows: typecheck, lint and build pass, the shared tests pass (54 files, 446 tests), and
the gate passes in three parts (315 files: 708, 900 and 741 tests passed, 98 skipped). Eight
files joined the gate: `compilation/code-provider`, `compilation/code-terminal`,
`compilation/latex`, `compilation/latex-windows`, `notebooks/notebook-kernels`,
`notebooks/python-fixture`, `runtime/windows-command-terminal` and `sessions/terminal-command`.
Under load `pty/conpty-helper` (untouched) failed part two twice and passed alone, and
`claude-code/transcript-io` (untouched, the existing flake) failed part three once and once in
three runs alone. Each part passed on a rerun. The window watcher logged nothing and no test
process was left running.

Windows skips, each with its reason in the test: `code-provider` and `latex` cases that rely on
Unix execute bits, and the `notebook-environments` case for POSIX venv symlinks (a Windows venv
copies its interpreter).

Not verified: the changes on Linux and macOS, whose code paths are unchanged and are to be run
there. MiKTeX is not installed, so its on-the-fly package installer prompt was not seen and is not
turned off. ipykernel and Jupyter are not installed, so the real kernel cases still skip and open
question 7 stays open. `pwsh` is not installed, so PowerShell scripts were run with Windows
PowerShell only.

#### S3-9 review fixes

Four findings from the review of `2b311561..19384935`, each fixed in its own commit with a test that
failed before the fix:

- `e551724b`: a host whose only Python is the Microsoft Store's (aliases `python.exe` and
  `python3.exe`, no `py.exe`) could run notebooks but not `.py` files, which reported
  `compiler_not_installed`. Code discovery now takes a Python App Execution Alias for `python` or
  `python3` once no name in the recipe has an installed program, by the same rule notebooks use
  (`isWindowsPython`, moved to `pty/shell.ts`; the redirector stub is still refused). The same
  commit orders versioned install folders numerically: `Python312` before `Python39`, `R-4.10.1`
  before `R-4.9.3`. A Windows-only case reads this machine's real Store Python 3.12 alias and gets
  the answer notebook discovery gives.
- `248ed7b7`: MiKTeX engines run with `--disable-installer`, directly or through latexmk's
  `-pdflatex`/`-xelatex`/`-lualatex` option for the engine it runs, so a missing package fails the
  build instead of opening MiKTeX's dialogue. Discovery marks an engine as MiKTeX's by a
  `miktex\bin` path, on Windows only. Other TeX installs and POSIX keep their command lines.
- `3e3a0f99`: the notebook bridge retries removing its private runtime directory for about a
  second on Windows when an exiting kernel holds `kernel.json`. Before, the error was ignored and
  the directory, with the pinned kernelspec and the connection key, stayed behind for good. (This
  replaces "left for later removal" in the S3-9 notes above: nothing removed it later.) A
  Windows-only case runs the cleanup snippet with real Python 3.13 against a held file. It printed
  `True` (directory left) with the old code and `False` with the fix.

Run on Windows after the fixes: typecheck, lint and build pass, the shared tests pass (54 files,
446 tests), and the gate passes in three parts (315 files: 708, 903 and 743 tests passed, 98
skipped). No file joined the gate. The window watcher logged nothing and no test process was left
running.

Not verified: MiKTeX is still not installed, so `--disable-installer` has not been seen to stop
the dialogue in a real build, and latexmk's engine option has not been run with MiKTeX's Perl.
MiKTeX's `bibtex` and `makeindex` still run without the flag.

### Re-checks of S3-7, S3-8 and S3-9 (2026-12-07)

Run after the three packages and all their review fixes, on the finished tip `fcc043c3`. This is
also the whole-gate run that the S3-7 review fixes pointed to.

Windows, on this machine at `fcc043c3`:

- Typecheck, lint and build pass. The guard prints "product sources clean" with 102 test calls in
  52 files left.
- The shared tests pass (54 files, 446 tests passed, 14 skipped).
- The two gate lists are identical and sorted (315 files).
- Gate parts 2 and 3 pass on their first run (105 files each, 903 and 743 tests passed).
  `windows-pty-teardown.test.ts` alone passes 24 of 24.
- Gate part 1 failed once, on one case of `runtime/execution/agent.test.ts` ("stops a colliding
  incoming runtime while the existing conversation keeps running"), which timed out after 60
  seconds. No package in this batch touches that file or `runtime/execution`. The file then passed
  6 of 6 alone, and part 1 passed on its second run (105 files, 708 tests passed, 40 skipped).
  - This timeout is not explained. The run did not show which wait hung. The case has two waits
    with no bound of their own: the exit of the losing owner, and the reopened client. The hook
    call that should make the losing owner exit has a 5 second limit and its failure is swallowed,
    so a call that was slow under load would leave the owner running and the case waiting. That
    is a reading of the test, not something seen.
  - Other test runs were using the machine at the time (a Linux suite under WSL).
- The window watcher logged nothing from 22:46 on 2026-12-06 to the end of these runs.

Linux, Ubuntu 24.04 under WSL2, at `fcc043c3`: install, typecheck, lint and build pass. The whole
suite in five shards gave 6 failing files of 821 (786 passed, 29 skipped) and 7 failing tests
(5813 passed, 249 skipped). All six are in the recorded baseline or its timing classes:
`web test/ports/forward-link`, `huddle/authoring/executable`,
`updates/continuity/legacy-transition`, `runtime/lifecycle/terminal-launch` (503
`runtime_memory_unavailable`), `runtime/lifecycle/agent-launch` (a wait timeout) and
`huddle/controller/removal` (`database is locked` at the host memory ledger). The fifth shard
passed whole.

Not covered: everything listed as not verified under S3-7, S3-8 and S3-9 above still stands. No
real agent CLI other than Claude Code is installed here, MiKTeX, Conda, Jupyter and PowerShell 7
are absent, and no junction was tried on a network volume.

### S3-10 Git through git.exe, safe fetches and worktree removal

Built on top of `66cd2de1`, carrying the fork's `git/exec.ts`, `worktrees/windows-removal.ts`, the
`repos.ts`, `manager.ts`, `repositories.ts`, `search.ts` and `worktree-git.ts` hunks and the tests
`git/exec`, `fetch-environment`, `repositories`, `worktree-prune` and `worktree-git-routes` (at
the fork tip `fork/windows-port`), merged with upstream's abort, timeout and close handling:

- `git/exec.ts`: on Windows every git call runs the `git.exe` or `git.com` found on `PATH`
  (`gitExecutable`, never the working directory, cached per `PATH`) with `-c core.longpaths=true`
  in front of the caller's argv (`gitArgv`), and `GitError.args` keeps the caller's argv. A new
  `input` option writes git's stdin and ignores a stream error when git exits before reading it.
  `backgroundGitEnv` switches credential prompts off on Windows. `gitExecFileCall` is the exact
  call `git()` makes, and on POSIX it is upstream's call unchanged. `gitWindowsHide` (S3-W) is
  kept.
- `worktrees/repositories.ts`: pathspec lists go to git on stdin on Windows (`withPathspecs`), a
  commit message too (`commit -F -`), and `unsafeRepository` maps git's `safe.directory`
  refusal to `400 unsafe_repository`, matched on the config key, on Windows only. `POST
/api/repos` and the source-control mutation routes use it.
- `worktrees/manager.ts`: an injectable `platform`. Paths compare through a new `identity`
  (lower-cased canonical native paths on Windows, `realOf` on POSIX), and `realOf` still keys
  `hasUnreleasedWorktree`. Other worktrees are listed in native canonical form. A Windows
  removal first proves nothing holds the tree open by renaming it aside and back
  (`assertNotHeldOpen`), else `409 worktree_busy` with `details.cause: 'open_handle'`, and a
  leftover tree after git dropped the registration is removed with retries or reported busy.
  Unattended fetches use `backgroundGitEnv`, and `fetchRepo(repo, { interactive: true })` (the
  Fetch now route) keeps the inherited environment. `info/exclude` is read through CRLF lines.
- `http/routes/repos.ts`: native absolute check, canonical registration matched without case,
  prune matching through canonical paths, and the onboarding watch released before a Windows
  prune (a new optional `onboarding` in the app's dependencies).
- `worktree-git.ts`: `gitRelativePath` works in `path.posix` and reads either separator on
  Windows, so `file-at`, `index-file` and `git-original` no longer refuse every path there.
  `worktrees/search.ts` drops the carriage return of CRLF matches on Windows.
- Wire: application 28.69 (`unsafe_repository`, and the `worktree_busy` open-handle cause, both
  Windows daemons only), with `PROTOCOL.md`, the shared test, SPEC (§6 repos and source-control
  routes, §8 prune), `docs/windows.md` decisions 11 and 12 and the changelog.

Tests:

- Every OS: `gitExecFileCall` for linux and darwin deep-equals upstream's call (bare `git`, the
  caller's argv, the same option object), and `git-exec-console.test.ts` spies on `execFile` and
  checks the argv each platform receives. `gitArgv`, `gitExecutable` and `backgroundGitEnv` under
  injected platforms, stdin input, a 4,000-path stdin that git never reads because of a held
  `index.lock`, `withPathspecs` under the Windows rules on any host, 400 paths staged and
  unstaged, a commit message longer than 32,767 characters, `unsafeRepository` with a real git
  refusal (git's `GIT_TEST_ASSUME_DIFFERENT_OWNER=1` on that one call) giving null on linux and
  darwin, `gitRelativePath` for both platforms, and the fetch environments for an injected win32
  and linux manager. A running-session prune refusal carries no details.
- Windows, real (`C:\Program Files\Git\cmd\git.exe`, Git 2.51.0): a `git.exe` planted in the
  working directory is never run, by `git()` or `gitBuffer()`. A session worktree with a file
  path over 260 characters is created, clean, and removed. A node child whose working directory
  is in the worktree gets `worktree_busy` with the open-handle cause and leaves the worktree
  registered and complete, then the prune succeeds once it exits. `POST /api/repos` answers
  `unsafe_repository` for git's refusal and registers once without it, and a lower-cased `/`
  spelling of a registered path returns the same repository. A CRLF search match loses its
  carriage return, and an aborted real git rejects only after it closes.
- The upstream abort case uses a POSIX shebang stand-in for git and skips on Windows with that
  reason. Fixture repositories set `core.autocrlf=false` on Windows, since this machine's global
  `core.autocrlf=true` checked them out with CRLF. The literal-pathspec cases use `[x]literal.txt`
  and `[k]eep.txt` on Windows, names NTFS can store whose wildcard would match a decoy.

Run on Windows: typecheck, lint and build pass, the shared tests pass (447 passed, 14 skipped), and
the gate passes in three parts (321 files, 2443 tests passed, 99 skipped), each part first time.
Six files joined the gate: `worktrees/fetch-environment`, `worktrees/git-exec`,
`worktrees/repositories`, `worktrees/restore`, `worktrees/windows-git` and
`http/worktree-git-routes`. The window watcher logged nothing during the runs and no test process
was left running. `sessions/migration/service`, `sessions/onboarding-pause`,
`sessions/runtime/service` and `sessions/session-refs` already pass on Windows at `66cd2de1` and
were not added here.

Not verified: the every-OS cases on Linux and macOS are to be run there (the `safe.directory` case
needs a git that honours `GIT_TEST_ASSUME_DIFFERENT_OWNER`, 2.35.2 or newer). A repository really
owned by another account, and Git Credential Manager signing a user in on Fetch now, are manual
checks that need another account or a signed-in remote. The other worktree route files
(`worktree-files-routes`, `worktree-fs-ops-routes`, `worktree-routes`, `file-transfer`) still fail
on Windows and belong to S3-11.

#### S3-10 review fixes

Three findings from the review of `66cd2de1..16b9ea8e`, each fixed with a test that failed before
the fix:

- `9d9c5868`: when `git worktree remove` fails after dropping the registration, the rest of the
  tree is deleted with `fs.promises.rm` instead of `rmSync`, so a large tree no longer blocks the
  daemon's event loop. The open-handle probe now renames to a random sibling name, so a probe left
  by an earlier crash is never reported as a held tree, and it renames back asynchronously for
  about ten seconds. If that still fails, a `WorktreeStrandedError` names and logs the probe path
  (the reply stays a plain `500 internal`, no wire change). Whether a runtime owns the tree is read
  again after the probe. `worktrees/windows-removal` covers this with injected filesystem
  operations and injected waits on any host, and joined the gate.
- `c60f24fa`: Windows passes pathspecs NUL-delimited on stdin, so a path holding NUL became two
  pathspecs. `withPathspecs` now refuses it with `400 path_outside_repository` on Windows. POSIX
  is unchanged: argv already refuses it there.

Run on Windows after the fixes: typecheck and lint pass, the shared tests pass (447 passed, 14
skipped), and the gate passes in three parts (322 files, 2453 tests passed, 99 skipped). Part 1
failed once in `runtime/execution/agent.test.ts` (the colliding incoming runtime case, a 60 s
timeout) and passed on rerun. Part 2 failed once in `huddle/triggers/git/watches` (a git init) and
then once in `pty/conpty-helper` (GUI cases) and in `worktrees/worktree-prune`'s held-open case,
which answered 200 instead of 409. That case passed alone three times and four times in parallel,
and part 2 then passed. The case now records whether its holder was still running should the
prune succeed. The window watcher logged nothing and no test process was left running.

### S3-11 File routes with native Windows paths, and `platform`/`osBuild` on `GET /api/host`

Built on top of `2d12b043`, carrying the fork's `http/routes/worktrees/windows-paths.ts`,
`worktree-fs-ops.ts`, `worktrees.ts`, `http/fs-cleanup.ts`, `http/tilde.ts`, `http/routes/fs.ts`,
`http/routes/host.ts` and the shared host schema whole (upstream had not changed them), and the
`worktree-shared.ts`, `worktree-files.ts` and `accounts.ts` hunks rebuilt on upstream's split of
the file routes into `files/tree.ts`, `files/download.ts` and `files/upload.ts`:

- `GET /api/host` reports `platform` on every host and `osBuild` on Windows, and a Windows `home`
  is canonical.
- On Windows the file routes accept either separator and `~\`, read a bare `C:` root as its
  drive root and refuse `/x`, `\x` and `C:x` roots. They confine relative paths without case or
  separator differences and answer absolute paths canonically and relative ones with `/`, in
  the case Windows stores (`GET /resolve`, `PUT /file`). A browse root takes the stored case only
  when following links leaves it in place, so a root reached through a junction keeps naming it.
- A drive root lists the files the system holds open (`pagefile.sys`) without a size, and a
  directory download leaves them out.
- Creating, saving, renaming, copying, transferring and uploading refuse a name Windows cannot
  store with `400 invalid_name` before anything is written, and an account label that cannot
  name a folder is refused the same way. A label that differs from another only in case answers
  `409 account_exists`. A label whose folder a renamed account still holds answers 201 and gets
  a folder of its own beside it (`eec9049b`), so the renamed account keeps its login.
- A rename, delete or move refused because something holds the entry open, or access is denied,
  answers `409 path_busy` with `details.cause`. A move across volumes first proves its source can
  go and answers `409 source_not_removed` when the copy succeeded but the source stayed. A
  case-only rename of one entry is allowed, copying into a drive root keeps the whole name, and
  `GET /resolve` never opens a UNC or device path outside the session's tree.
- Wire: application 28.70, with `PROTOCOL.md`, the shared test, SPEC (§6 host, accounts and file
  routes), `docs/windows.md` decision 11 and the changelog.

Tests:

- Every OS: `windows-paths`, `windows-worktree-paths`, `windows-fs-ops` and the new
  `windows-file-listing` drive the Windows rules through an injected platform (tilde expansion,
  autocomplete prefixes, confinement, storable names, roots, `unlessInUse`, `sameEntry`,
  `uniqueDestination`, `moveAcrossRoots` with an injected `EXDEV`, `onDiskRelative`,
  `refusesForeignNetworkPath`, the held-open listing and zip with a wrapped `lstat`), and check
  that the POSIX branches answer and fail as before. `accounts-routes` covers the label rules
  under an injected platform and on POSIX. `app.test` checks `platform` on every host, `osBuild`
  only on Windows, and that a reply without the new fields still parses.
- Windows, real: drive-root browsing including `pagefile.sys`, reserved names and `:` giving
  `invalid_name`, a node child holding a directory open giving `path_busy` on rename, delete and a
  cross-volume move, a case-only rename, `\\server\share`, `\\?\` and `\\.\` refused by
  `/resolve`, stored-case answers, a junction browse root, and the account label rules over HTTP.
- `file-transfer` joined the gate with its mode assertion reading the mode back on Windows,
  where chmod keeps only the read-only bit. POSIX still asserts 0o755.

Run on Windows: typecheck, lint and build pass, the shared tests pass (449 passed, 14 skipped),
and the gate passes in three parts (331 files, 2615 tests passed, 102 skipped). Nine files joined the gate: `http/accounts-routes`,
`http/file-transfer`, `http/windows-file-listing`, `http/windows-fs-ops`, `http/windows-paths`,
`http/windows-worktree-paths`, `http/worktree-files-routes`, `http/worktree-fs-ops-routes` and
`http/worktree-routes`. Part 3 first failed in `compilation/latex` (a symlinked browse root's
dependencies were reported under the link's target), fixed in this package as described above,
and then all three parts passed. After the fix part 1 failed once in
`compilation/compilation-windows-tree` (the grandchild case, still listed when dispose resolved)
and once in `runtime/execution/agent` (the colliding incoming runtime case, a 60 s timeout), both
known load flakes that passed alone, and then passed. The window watcher logged nothing during the runs and no test
process was left running.

Not verified: the every-OS cases on Linux and macOS are to be run there. A real copy into a drive
root and a real move to a second volume were not run, since both write outside temporary
directories. They are covered with an injected existence probe and an injected `EXDEV`. A share
reached over SMB was not used (the UNC cases never open the path). `integration/e2e` still fails
on Windows for its POSIX path assertions and stays out of the gate. The web does not use the new
fields yet (stage 5).

#### S3-11 review fixes

Six findings from the review of `2d12b043..4ab442a2`, each behavioural one fixed with a test that
failed before the fix:

- `d19e523b` (application 28.71): creating an account on Windows removes a folder no account row
  names any longer (such as a deleted account's, still held by its just-killed login terminal), and
  answers `409 path_busy` with its cause while it still cannot, instead of `account_exists`. A
  folder a row still names keeps `account_exists`. Concurrent creates of one label, and a create
  racing that label's delete, never remove each other's folder. A cross-volume move's probe never
  replaces an entry created meanwhile under the original name, retries renaming back for about ten
  seconds without blocking, and otherwise answers `409 source_stranded` with `details.probe`,
  having copied nothing. Delete, move cleanup and account/profile folder removal retry through
  `fs.promises.rm` on Windows (a held-directory case counts timer ticks during the retries). The
  shared `worktree-fs.ts` and `worktrees.ts` comments describe the Windows wire meaning (fork
  `6b4d0fbb`, `1a9fd959`; the commit message named the wrong fork shas, corrected in `e5524b92`).
  `accounts-routes` removes the temporary directories and daemon home it creates.
- `e5524b92`: `GET /api/fs/dirs` keeps a typed junction in the parent, as `?root=` does
  (`canonicalUnlessLinked`, shared by both).

Run on Windows after the fixes: typecheck, lint and build pass, the shared tests pass (449 passed,
14 skipped), and the gate passes in three parts (331 files, 2626 tests passed, 102 skipped). Part 2
was first cut short by an outer `timeout` wrapped around the gate script, not by a failure, and passed when
rerun. Part 3 failed once in `agents/claude-code/transcript-io` (a known load flake, `input_tokens`
9 instead of 5) and passed on rerun. In both part 2 runs the process guard stopped a fake agent and
its conhost from `agents/agent-notifications.test.ts`: its second case creates a session and never
kills it, and the legacy fixture has no teardown, so the agent outlives the case. That is a test
teardown gap, not a product leak. The window watcher was not running (its log ends with `stopped`
at 07:12), so these runs have no window record. No test process was left running.

### Re-checks of S3-10 and S3-11 (2026-12-07)

Run after both packages and all their review fixes, on the finished tip `ee3d0d5c`. This is the
last check of stage 3.

Windows, on this machine at `ee3d0d5c`:

- Typecheck, lint and build pass.
- The shared tests pass (54 files, 449 tests passed, 14 skipped).
- Gate parts 1 and 2 pass on their first run (111 and 110 files, 841 and 978 tests passed).
  `windows-pty-teardown.test.ts` alone passes 24 of 24.
- Gate part 3 failed four times in a row, each time only in files that depend on timing. It passed
  on the fifth run, after one file had left the gate (see the deviation below). The runs:
  1. One failure, `huddle/triggers/git/controller` (806 tests passed). The file then passed 3 of 3
     alone.
  2. One failure, `agents/claude-code/transcript-io`. Alone it passed 1 of 3.
  3. One failure, `huddle/triggers/git/state`. Alone it passed 3 of 3.
  4. Three failures: `transcript-io`, `huddle/triggers/git/reconcile` and `git/state`. This run
     took 594 seconds, with 246 seconds spent importing modules. `git/reconcile` then passed 3 of
     3 alone.
  5. Without `transcript-io`: 110 files and 801 tests passed, 48 skipped, in 256 seconds.
- Both causes are in upstream tests of upstream code that the port does not touch:
  - The huddle git tests create their repository with `git init` through the product's bounded
    git reader (`test/helpers/huddle/git.ts`, `runtime/huddle/triggers/git/read.ts`). That reader
    stops a command after 5 seconds. In the failing cases `git init` was stopped at about 5.1
    seconds and the case reported `git init failed (null)`. Each file passes when run alone.
  - `transcript-io` has one case that rewrites a transcript at the same size and puts its
    modification time back, then expects the usage reader to notice. The reader's fingerprint
    (`agents/claude-code/usage.ts`) is device, inode, size, modification time and change time, so
    only the change time can differ. A script that repeats the test's steps on this NTFS volume
    got an identical fingerprint in 27 of 300 tries and in 68 of 300 tries. The failure is a real
    gap in the fingerprint on Windows, where two writes can share one change time. It is not
    caused by load, although load makes it more likely.
- The machine was slow during these runs. An antivirus service was scanning in real time and held
  about 14 GB, a browser was in use, and the processor was at 20 to 27% with no test running. The
  import phase of one gate part rose from about 60 seconds to 246. Nothing was changed on the
  machine and no security setting was touched. The gate already runs with two workers.
- **Deviation, 2026-12-07.** `packages/daemon/test/agents/claude-code/transcript-io.test.ts` left
  the Windows gate, which now lists 330 files. It is an upstream test, its failure is measured and
  explained above, and no port change can make it pass. It still runs in the whole suite. It
  returns to the gate when the fingerprint or the case changes.
- A correction to the S3-11 review entry above, which says the window watcher was not running.
  It was. The watcher started at 22:46 on 2026-12-06 was alive through all of these runs, checked
  by its start time and its processor time. The `watching` line at 06:01 and the `stopped` line at
  07:12 in its log came from a second watcher that a build agent started and stopped. The watcher
  writes only when a window appears, and it wrote nothing from 22:46 to the end of these runs.
- Two failures were seen once by the build agents and not again. `worktree-prune` answered 200
  once in its held-open case, which now records how the holder exited. `pty/console-reap-windows`
  failed once in "never takes a reused pid" during a run that an outer `timeout` cut short. Both
  files passed in every gate run here. Neither failure is explained.

Linux, Ubuntu 24.04 under WSL2, at `ee3d0d5c`: install, typecheck, lint and build pass. The whole
suite in five shards gave 6 failing files of 829 (793 passed, 30 skipped) and 7 failing tests
(5894 passed, 275 skipped). All six are in the recorded baseline or its timing classes:
`web test/ports/forward-link`, `huddle/authoring/executable`,
`updates/continuity/legacy-transition`, `agents/claude-code/transcript-io` (the same case and the
same wrong value as on Windows, 9 input tokens where 5 are expected),
`huddle/triggers/completions/execution` ("Huddle adoption observation timed out") and
`huddle/operations/spawns/retention` (a 15 second poll that ended with one execution failed). The
fifth shard passed whole. The build's own Linux check of the same tip had failed in five files,
all in the same baseline.

Not covered: everything listed as not verified under S3-10 and S3-11 above still stands. No
repository owned by another account was tried, no sign-in through Git Credential Manager, no real
copy into a drive root and no real move across volumes. Stage 3 as a whole has not been run with a
real agent CLI other than Claude Code, and MiKTeX, Conda, Jupyter and PowerShell 7 are absent
from this machine.

## Stage 4 progress

### S4-1 CLI and connector test harness, gate baselines, POSIX invariance, local shell refusal

Built on top of `19ac09ce`. The case list follows the fork's `posix-invariance.test.ts`
(`07f49490`) and its ControlMaster stripping (`e1d0ed9e`). The refusal follows `e2b587e1`. The
harness is rebuilt on upstream's call sites.

- The daemon's process guard now lives in `packages/shared/test/helpers/process-guard/`. The
  daemon keeps its ConPTY parts and imports the rest. The CLI and connector projects use the same
  guard through `profile-run.global.ts` and `setup.ts`.
- On Windows each CLI or connector run gets its own `%TEMP%\puddle-run-*` directory as `TEMP` and
  `TMP`. `USERPROFILE`, `HOME`, `APPDATA`, `LOCALAPPDATA` and `PUDDLE_HOME` point into a profile
  inside it. `CLAUDECODE` and `CLAUDE_CODE_*` are removed. At the end the run stops any process
  whose command line names the directory, then removes it. A leaked process fails the run. Off
  Windows nothing changes.
- New gate lists: `packages/cli/test/windows-gate.txt` (42 files),
  `packages/connector/test/windows-gate.txt` (9 files) and `packages/cli/e2e/windows-gate.txt`
  (empty). `scripts/check-windows-gates.mjs` checks them and the daemon list in `pnpm lint`. Each
  list must be sorted, unique, LF only and name existing test files.
- POSIX invariance snapshots pin what a POSIX host or service manager receives:
  - `packages/cli/test/transport/posix-invariance.test.ts` drives the real call sites through
    `test/helpers/recording-transport.ts` under `linux` and `darwin`. It covers bootstrap, presence,
    start, the helper, removal, purge, restore, the control channel, remote access, `puddle remote`,
    logs, the sweep, the attached daemon and the nohup check. It pins the `ssh`, `scp`, tunnel and
    callback argv through a mocked `node:child_process`. It also pins the SHA-256 of
    `scripts/install.sh` and `scripts/install-cli.sh`.
  - `packages/connector/test/posix-invariance.test.ts` pins the systemd unit, the launchd plist
    and their `systemctl` and `launchctl` argv.
  - `packages/daemon/test/host/posix-invariance.test.ts` pins the `host/services.ts` definitions
    and the `flock` and `perl` argv of the install lock.
  - `packages/daemon/test/host/startup/posix-invariance.test.ts` pins the `systemctl` and
    `launchctl` argv of `startSelectedDaemon`.
  - The snapshots live in `__snapshots__/` folders. Prettier skips them, since they are compared
    byte for byte.
- `LocalTransport.exec` on Windows now refuses with `CliError('unsupported_platform')` before any
  spawn. The message names the command. Off Windows it runs `sh -c` as before. This is the only
  behaviour change. `detachedNohupWasReaped` is exported so the snapshot can drive it.
- No wire change.

Baseline, measured before the refusal from PowerShell with no `sh` on PATH, the profile and
guard active and the watcher running:

- CLI: 58 test files. A static audit excluded 6 that spawn `sh`, `tar` or `gzip` without
  `windowsHide` through `helpers/host-installation.ts`. They are `installation/install-script`,
  `installation/standalone-installer`, `installation/host/locking`,
  `installation/host/bootstrap-receipt`, `installation/host/removal` and
  `installation/host/staging`. Of the 52 measured, 39 passed (367 tests passed, 32 failed, 7
  skipped). By area, passed and failed: `auth` 1 and 2, `cli` 7 and 0, `connection` 5 and 3,
  `host` 5 and 0, `huddle` 8 and 0, `installation` 6 and 3, `serve` 6 and 2, `transport` 1 and 3.
- CLI failures and their causes:
  - `auth/host-inspection`, `connection/connect`, `connection/frontend` and
    `serve/file-manager-gateway` make a Puddle home under `%TEMP%`. The stage 1 rule refuses it,
    because this machine's `%TEMP%` gives modify rights to `CodexSandboxUsers` and an unknown SID
    through inherited entries.
  - `connection/attached-daemon` and `transport/tunnel` start fake `ssh` scripts with a shebang,
    which fail with `EFTYPE`. S4-2 adds the `.cmd` shim.
  - `auth/connection-migration`, `installation/upgrade`, `transport/exec-output` and
    `transport/host-control-helper` run host commands through `sh`. They now meet the refusal.
  - `installation/component-versions` finds no installed daemon in its fixture home, so the
    metadata it expects is missing. The cause was not traced further.
    `installation/desktop-update` checks the POSIX execute bit on a staged AppImage.
    `serve/file-manager` expects the Linux D-Bus argv.
- Connector: 17 test files, all measured. 8 passed (67 tests passed, 29 failed). By area: root 5
  and 4, `host` 0 and 3, `maintenance` 2 and 2, `releases` 1 and 0. Seven files fail on the same
  `%TEMP%` home refusal. `host/inspection` fails with `EPERM` on a named pipe. `host/removal`
  refuses a home that holds a link.
- The e2e project (9 files) was not measured. Its helpers start `node` and `git` without
  `windowsHide`, so a run could open windows on this desktop. Its list stays empty until S4-10.

Every file that passed joined its list. The new files `helpers/process-guard`, `transport/local`
and `transport/posix-invariance` joined the CLI list. `posix-invariance` joined the connector
list. The two daemon invariance files joined the daemon list, which now has 332 files. After the
changes the CLI project measured 42 of 55 files passing (379 tests passed, 32 failed), which
matches the list.

Run on Windows: typecheck, lint and build pass. The shared tests pass (449 passed, 14 skipped).
The CLI list passed twice (42 files, 336 tests). The connector list passed twice (9 files, 51
tests). The daemon gate passed in three parts (332 files, 2617 tests passed, 102 skipped). Parts
2 and 3 first ran at the same time and each failed once, in `pty/conpty-helper` (the GUI
programme case) and `runtime/execution/turn-control` (the runtime did not start). Both are load
flakes. Both files passed alone, and both parts then passed when run one after the other. The
window watcher logged nothing and no test process was left running.

Not verified:

- The invariance snapshots were taken on Windows with injected platforms. They have not been run
  on Linux or macOS, which are the reference.
- On Windows the connector's launchd case lends `process.getuid` for one synchronous call. A
  macOS run uses the real uid.
- The e2e project was not measured.
- The 6 audited CLI files and the failing files were not run in the gate.

Manual steps left: run `posix-invariance` in the CLI, connector and daemon projects on Linux and
on macOS, and check that the snapshots stay unchanged. Measure the e2e project once its helpers
hide every child.

Review fixes, `d1456a2d` (2026-12-07). An independent review of `19ac09ce..edc01fc7` reported six
findings. Five were fixed; the Linux half of the sixth is left to the stage's Linux re-check.

- A bare `puddle upgrade` on a Windows client aborted on the local refusal before its CLI step.
  The daemon and runtime probes that meet `unsupported_platform` are now skipped with a message,
  and the CLI step runs as before the refusal. `cli/manage-upgrade-windows.test.ts` drives it with
  an injected win32 `LocalTransport` and failed before the fix.
- The refusal named shell syntax (`if`, `printf`, `script=`). `ExecOptions` gained `purpose`,
  used only in the refusal and never sent to a host. The version, presence, capability, restore,
  remote access, installer, attached pid and legacy removal calls pass one. Without a purpose,
  shell syntax or an assignment gives a generic message. `transport/local.test.ts` covers both,
  and the POSIX snapshots are unchanged, since the recording transport does not record options.
- CI now runs `scripts/lib/windows-gates/check.test.mjs` with the other `node --test` files.
- The CLI and connector profile was set on the main process, so a workspace run's daemon workers
  inherited it. `profile-run.global.ts` now hands it to its own project with Vitest's `provide`,
  and `setup.ts` applies it in that project's workers (`profile.ts`). The main process keeps its
  profile variables. `helpers/process-guard.test.ts` checks this and that a CLI worker's
  `os.homedir()` is the run's profile.
- The per-file sweep ran only after a file that registered a teardown, and no CLI or connector
  file does. It now also runs after a file that started a child process. `children.ts` notes this
  through `ChildProcess.prototype.spawn`, reached with `process.getBuiltinModule` so tests that
  mock `node:child_process` keep their mock. Synchronous children have ended when their call
  returns and are not noted. Off Windows nothing is noted or swept.
- `daemon/test/host/startup/posix-supervision-invariance.test.ts` pins every command
  `startSelectedDaemon` sends a POSIX manager through the real supervision helpers: a stopped
  systemd unit, one with its start limit hit (`reset-failed`) and an idle launchd job (`print`,
  `list`, `bootout`). It writes a new snapshot, `posix-start-supervision.json`. The existing
  `posix-start.json` is unchanged.
- Rejected here: running the invariance tests on Linux. This machine cannot run Linux, so it stays
  with the stage's Linux re-check before S4-2 (plan Deviations, 2026-12-07 S4-1 review).

Gate lists: the CLI list gained `cli/manage-upgrade-windows` (43 files), the daemon list (both
copies) gained `host/startup/posix-supervision-invariance` (333 files).

Run on Windows after the fixes: typecheck, lint and build pass, and the `node --test` script
self-tests pass (16). The shared tests pass (449 passed, 14 skipped). The CLI list passed twice
(43 files, 351 tests) and the connector list once (9 files, 51 tests), with no guard report. The
daemon gate passed in three parts (333 files). Part 2 first failed once in `pty/conpty-helper`
(the GUI programme case, a known load flake) and part 3 once in `runtime/windows-daemon` (the
detached `host_session` case answered 409 `runtime_stop_unconfirmed` to its stop). That file
passed alone (7 passed, 1 skipped), and both parts passed on rerun. The guard reported only the
known fake agent and conhost from `agents/agent-notifications`.

Not verified: the window watcher's log ends with `07:12:53.255 stopped`, before these runs, so no
window observation exists for them. The new snapshots were written on Windows with injected
platforms and have not been run on Linux or macOS.

### S4-2 The CLI as an SSH client from Windows to POSIX hosts

Built on top of `e70c111a`. It carries the fork's `e2b587e1` (`.cmd` unwrapping and batch mode),
the fork's `requirePromptlessSsh` from `64b3a015` and `1c62247a` (the callback forward found
without connecting), adapted to upstream's `hideConsole`.

- New `packages/cli/src/lib/transport/spawn.ts`. `spawnClient` starts every ssh and scp child.
  POSIX spawns exactly what it is given. Windows resolves the programme through PATHEXT from
  absolute `Path` entries only, never the working directory. An npm-style `ssh.cmd` runs as
  `node <script>`. Any other batch file runs through cmd.exe with strict quoting, and an argument
  cmd.exe cannot carry is refused with `ssh_unreachable` before anything starts. `shell` is never
  set. `consoleAttached` opens `\\.\CONOUT$` as the daemon's git runner does.
- `SshTransport` gains `batchMode` and a `hasConsole` test seam. On a Windows client with no
  console and no askpass helper, batch mode turns on by itself. Batch mode adds
  `-o BatchMode=yes` to every child there, the master's `true` and scp included, and hides them
  all. The terminal CLI keeps its console and its prompts. Linux and macOS clients keep upstream's
  argv: batch mode there only reaches `open()`, and only when asked for.
- `requirePromptlessSsh(host)` opens a batch-mode transport and refuses a host that would prompt
  with a message that names `--foreground`. Its call site lands in S4-10.
- `openCallbackForward` on a Windows client finds its forward in System32 netstat's listener
  table, by foreign address, so ssh never opens a channel to the host's empty port 1455. A
  forwarding ssh that has exited ends the wait at once. Linux and macOS clients still connect.
- Test helpers: `test/helpers/fake-ssh.ts` gives a runnable fake ssh, the `.mjs` itself on POSIX
  and an npm `ssh.cmd` shim on Windows. `fake-ssh.mjs` now logs its argv (`FAKE_SSH_ARGV`),
  plays a host that wants a password (`FAKE_SSH_PROMPT`), echoes an exec instead of running `sh`
  (`FAKE_SSH_ECHO`), reports its forward (`FAKE_SSH_LISTENING`, `FAKE_SSH_ACCEPTED`) and hides
  its own `sh` child. Its `windowsHide` baseline entry is gone.
- No wire change.

Tests:

- `transport/ssh-spawn.test.ts`, every OS with a mocked spawn: which children hide and which run
  in batch mode for the terminal CLI, a console-less client, an explicit batch mode and an askpass
  embedder, on `win32`, `darwin` and `linux`. A POSIX client's argv is the same with or without a
  console. No transport source sets `shell: true`. `requirePromptlessSsh` accepts, refuses with
  status 255 and reports an ssh that cannot start as it is. `spawnClient` keeps POSIX argv,
  unwraps an npm shim, runs another batch file through cmd.exe and refuses `%`.
- `transport/ssh-windows-client.test.ts`, Windows only: the fake behind its `.cmd` shim answers
  `true` and an exec, a bare `ssh` on `Path` resolves to the shim (checked inside the test's
  directory before anything runs), a tunnel carries bytes, a console-less client sends
  `BatchMode=yes` in every child and a prompting target is refused.
- `transport/tunnel.test.ts` now runs the fake through `fakeSshBinary` and gained the fork's five
  callback forward cases. Its upstream server ignores a reset socket, since a killed forwarder
  aborts its connections on Windows.
- `transport/ssh-console.test.ts`: the terminal case now says it has a console (`hasConsole`),
  since whether a test worker has one varies, and programme names are compared without the
  resolved `.exe` path.
- `transport/posix-invariance.test.ts`: on a Windows test machine a resolved `ssh.exe` or
  `scp.exe` path is pinned by its name (`clientProgram`). The snapshot is unchanged.

Gate lists: the CLI list gained `transport/ssh-spawn`, `transport/ssh-windows-client` and
`transport/tunnel` (46 files). The connector and daemon lists are unchanged.

Run on Windows: typecheck, lint and build pass. The shared tests pass (449 passed, 14 skipped).
The CLI list passed in two parts (46 files, 388 tests). Part 2 first failed once with an
unhandled `ECONNRESET` from `tunnel.test.ts`, which the upstream server's error handler fixed,
and then passed. The connector list passed (9 files, 51 tests). The daemon gate passed in three
parts (333 files, 2618 tests passed, 102 skipped). Part 2 first failed once in `pty/conpty-helper`
(the GUI programme case, a known load flake) and passed on rerun. The guard reported only the
known fake agent and conhost from `agents/agent-notifications`. No test process was left running.

Not verified:

- The window watcher's log still ends with `07:12:53.255 stopped`, so no window observation
  exists for these runs.
- Nothing was run on Linux or macOS. `ssh-spawn` and the changed tests are written to pass there.
- `connection/attached-daemon.test.ts` still fails on Windows. Its fake host runs POSIX `sh`, so
  a `.cmd` shim alone would not help.
- `connection/connect.test.ts` constructs `win32` transports without `hasConsole`. It is not in
  the gate. On a Windows worker without a console its argv case would now see `BatchMode=yes`.
- A real Windows OpenSSH client was never started by these tests.

Manual steps left: from a Windows client, `puddle launch` a Linux host with a key in the
background (once S4-10 lands its call site) and with a password in the foreground, with the window
watcher on.

Review fixes (2026-12-07). An independent review of `e70c111a..2988bbad` reported six findings.
All six were real and are fixed in one commit on top.

- A bare `ssh` or `scp` took the first PATHEXT match per `Path` entry, so a `ssh.cmd` or
  `ssh.bat` earlier on `Path` won over `C:\Windows\System32\OpenSSH\ssh.exe` and ran through
  cmd.exe, refusing every exec with `%`, `!` or `"`. `spawnClient` now searches the whole `Path`
  for `.com` or `.exe` first. Only when none exists does a batch file count: a shim is unwrapped,
  any other batch file still runs through cmd.exe with strict quoting, as the plan's default
  keeps. `ssh-spawn` "prefers an .exe anywhere on PATH" failed before the fix.
- A child started through cmd.exe left its ssh running when killed: Windows ends no descendants.
  `spawnClient` now makes such a child's `kill` stop its tree with `childProcessTree` from the
  shared platform layer (cmd.exe through its own handle, then what it started), so every caller,
  an exec timeout and an abort signal included, reaches it. `clientStopped` resolves when the stop
  has finished, and the tunnel and callback forward closers wait for it. Two new Windows cases in
  `ssh-windows-client` run the fake through a plain `wrapper.cmd` (a tunnel, and the callback
  forward) and find no process naming its directory after close. Both failed before the fix.
- A bare name no absolute `Path` entry has reached libuv's search of the working directory. It is
  now refused with `ssh_unreachable` (`could not run ssh: it was not found on PATH`) before
  anything starts. `ssh-spawn` covers it with only relative entries. On Windows `ssh-spawn` now
  gives the transport cases their own `Path` with empty `ssh.exe` and `scp.exe` (spawn is
  mocked), so they no longer depend on the machine's OpenSSH.
- `requirePromptlessSsh` reported every failure as a missing key. It now opens through
  `openReporting`, which pipes only stderr into a 4 KiB buffer (stdin and stdout keep the
  terminal; an ordinary `open()` is unchanged), and the refusal adds the last three lines ssh
  said. The hint names the host key in `known_hosts` as well as the key and the agent.
- `ssh-windows-client` forced `hasConsole: true` on real children, which a console-less worker
  would have shown as windows. The prompting case runs only when the worker has a console (`needs
a console` in its title); the others pass what `consoleAttached()` finds. The console-less case
  now also checks the shim's exec output, so the shim exec stays covered either way.
- The callback forward accepted any listener on the port. `forwardListening` reads netstat's PID
  column and accepts only the forwarding ssh itself, or, for a child started through cmd.exe, a
  direct child created after the spawn (from the process table). `tunnel.test` covers a stranger's
  listener with injected netstat output.

Gate lists unchanged (CLI 46, connector 9, daemon 333).

Run on Windows after the fixes: typecheck, lint and build pass. The shared tests pass (449
passed, 14 skipped). The CLI list passed in two parts (46 files, 396 tests), the connector list
(9 files, 51 tests). The daemon gate passed in three parts (333 files). Part 2 first failed once
in `pty/conpty-helper` (a known load flake) and `pty/windows-pty` and passed on rerun;
`pty/windows-pty` then passed alone three times (19 of 19 each). Its first failure's error line
was not kept. The guard reported nothing, and no test process was left running. The two
non-gate files `transport/exec-output` and `transport/host-control-helper` fail the same nine
cases before and after the fixes (the local shell refusal and `EFTYPE`).

Not verified: the window watcher's log still ends with `07:12:53.255 stopped`, so no window
observation exists for these runs. Nothing was run on Linux or macOS.

### S4-3 Piped SSH stderr in askpass mode on Windows clients

Built on top of `5c56a5ab`. One revertible code commit. It carries no fork commit: the fork
inherited stderr at these call sites.

- New `packages/cli/src/lib/transport/ssh-stderr.ts`. `sshStderrMode` answers `pipe` only for a
  `win32` client with an askpass helper, and `inherit` for every other case, POSIX included.
  `StderrRing` keeps the last 64 KiB. `collectSshStderr` drains a piped stderr into it, so a chatty
  ssh never blocks on a full pipe. Nothing is logged unless the child fails.
- `SshTransport.childStderr` gives the mode. The three call sites that inherited stderr use it:
  the tunnel forward and the OAuth callback forward in `transport/tunnel.ts`, and `copyTo`'s scp
  in `transport/ssh.ts`. libuv adds CREATE_NO_WINDOW to a hidden child only when none of its stdio
  is inherited, so these children now get no console of their own on the desktop.
- On failure the last three lines ssh said are added: to `scp to <host> failed (exit N)`, to the
  callback forward's skip warning, and to the tunnel's first-open error, with a warning for each
  forward that does not come up. ssh's interactive warnings, such as an unknown host key, now
  become this error text. `StrictHostKeyChecking` is unchanged.
- `openReporting` now shares the line reader (`sshSaidLines`). Its behaviour is unchanged.
- No wire change.

Tests:

- `transport/ssh-stderr-stdio.test.ts`, every OS with a mocked spawn and mocked sockets: the stdio
  passed to the two forwards and scp is `['ignore', 'ignore', 'pipe']` for `win32` with askpass,
  and upstream's literal `['ignore', 'ignore', 'inherit']` for `win32` without askpass and for
  `linux` and `darwin` with and without askpass.
- `transport/ssh-stderr.test.ts`, every OS: the ring's bounds and the line reader, and a real fake
  scp (Node, behind its `.cmd` shim on Windows) that writes 1 MiB to stderr and exits 1. The copy
  fails with its last line in the error and does not block. With the drain removed the same case
  timed out after 30 s, so the case does detect a blocked child.

Gate lists: the CLI list gained `transport/ssh-stderr` and `transport/ssh-stderr-stdio` (48
files). The connector and daemon lists are unchanged.

Run on Windows at `19590d87`: typecheck, lint and build pass. The shared tests pass (449 passed,
14 skipped). The CLI list passed in two parts (48 files, 408 tests). The connector list passed
(9 files, 51 tests). The daemon gate passed in three parts, each at the first run (333 files,
2618 tests passed, 102 skipped). The guard reported only the known fake agent and conhost from
`agents/agent-notifications`. No test process was left running. `windows-pty-teardown` was not
run, since nothing here touches PTYs, owners or the supervisor.

Not verified: the window watcher's log still ends with `07:12:53.255 stopped`, so no window
observation exists for these runs. Nothing was run on Linux or macOS: the two new files are
written to pass there. A real Windows OpenSSH child in askpass mode was never started.

Manual step left: the desktop's askpass tunnels, callback forward and copies with piped stderr,
with the window watcher on, once the stage 6 shell can run the askpass programme on Windows
(plan manual step 15). Check that an unknown host key now reports as an error.

#### S4-3 review fixes

One finding, fixed in `3acfe57a`: the tunnel forward and the OAuth callback forward read their
piped stderr ring in the tick they gave the forward up. A directly spawned ssh's `clientStopped`
resolves at once, and its exit can come before the pipe's last `data`, so ssh's final line could
be missing from the first-open error and the skip warning. `sshStderrSettled` in
`transport/ssh-stderr.ts` now waits for the stderr to end, bounded by 250 ms because a pipe shared
with a surviving grandchild may never end, and both failure paths read the report after it. An
inherited stderr (every POSIX client and the terminal CLI) has no stream, so it returns at once.

Tests: `transport/ssh-stderr-stdio.test.ts` gained four cases. A forward that has already exited
when spawned writes `Host key verification failed.` to its stderr 20 ms later: the tunnel's
first-open error and warning and the callback forward's warning now carry it. Without the fix both
cases failed with the report missing. Two more pin the 5 ms bound on a stderr that never ends and
the immediate return for an inherited one. No wire change, no gate list change.

Run on Windows at `3acfe57a`: typecheck, lint and build pass. The shared tests pass (449 passed,
14 skipped). The CLI list passed in two parts (48 files, 412 tests). The connector list passed
(9 files, 51 tests). The daemon gate passed in three parts, each at the first run (333 files,
2618 tests passed, 102 skipped). The guard reported nothing. No test process was left running.
`windows-pty-teardown` was not run: nothing here touches PTYs, owners or the supervisor.

Not verified: the window watcher's log still ends with `07:12:53.255 stopped`, so no window
observation exists for these runs. Nothing was run on Linux or macOS. A real Windows OpenSSH child
writing late to a piped stderr was never started.

### Re-checks of S4-1, S4-2 and S4-3 (2026-12-07)

Run after the three packages and all their review fixes, on the finished tip `1ce27a69`.

Windows, on this machine at `1ce27a69`:

- The daemon gate list and its mirror are identical and sorted (333 files).
- Typecheck, lint and build pass.
- The shared tests pass (54 files, 449 tests passed, 14 skipped).
- The daemon gate passed in three parts, each at its first run: 111 files and 841 tests, 111 files
  and 979 tests, 111 files and 798 tests (2618 passed, 102 skipped).
  `windows-pty-teardown.test.ts` alone passes 24 of 24.
- The three script self-tests pass (`file-hash`, `windows-hide/check`, `windows-gates/check`).
- The CLI list passed in two parts (48 files, 201 and 211 tests). The connector list passed
  (9 files, 51 tests). The CLI e2e list is empty, so nothing ran for it.
- A correction to the S4-2 and S4-3 entries above, which say no window observation exists because
  the watcher's log ends with `07:12:53.255 stopped`. That line came from the second watcher
  described in the stage 3 re-checks. The watcher started at 22:46 on 2026-12-06 was alive through
  every stage 4 run, checked by its start time and its processor time. It writes only when a
  window appears. It wrote no window line and no terminal host line from 22:46 to the end of these
  runs.

Linux, Ubuntu 24.04 under WSL2, at `1ce27a69`: install, typecheck, lint and build pass. The whole
suite in five shards gave 6 failing files of 841 (804 passed, 31 skipped) and 7 failing tests
(5970 passed, 288 skipped). All six are in the recorded baseline or its timing classes:
`web test/ports/forward-link`, `updates/continuity/legacy-transition` (two cases),
`huddle/authoring/executable`, `runtime/lifecycle/terminal-launch` (503
`runtime_memory_unavailable`), `huddle/controller/removal` (`database is locked` in the host
ledger) and `runtime/lifecycle/agent-launch` (a wait that timed out). The fifth shard passed whole.

This run also closes the open point of the S4-1 review. Every POSIX invariance test passes on
Linux: connector `posix-invariance` (2), CLI `transport/posix-invariance` (2), and in the daemon
`pty/shell-hooks-posix-invariance` (4), `host/startup/posix-invariance` (1),
`host/startup/posix-supervision-invariance` (1), `host/posix-invariance` (2) and
`agents/managed-helpers-posix-invariance` (6). The new CLI tests ran there too: `ssh-stderr` (5),
`ssh-stderr-stdio` (11), `ssh-spawn` (27, 1 skipped), `ssh-console` (2), `tunnel` (11, 1
skipped), `local` (12), `manage-upgrade-windows` (2) and the process guard (11, 4 skipped).
`ssh-windows-client` is `win32` only and skipped its 7 cases.

One failure was seen once by a build agent and not again. `pty/windows-pty.test.ts` failed in one
gate run under load and its error line was not kept. It passed alone three times and in every gate
run here. It is not explained.

Not covered: every ssh and scp child in these tests is a Node fake. No real Windows OpenSSH client
was started, with or without askpass. The CLI e2e project has not run on Windows. The manual steps
listed under S4-2 and S4-3 are still open. Nothing was run on macOS.

### S4-4 Proven host control and launcher pipes, shutdown, exit 75 and entry hygiene

Built on top of `133745b8`. One revertible code commit, `ad89c795`, at application 28.72. It
carries the fork's clean Windows CLI exit from `8ff93b35`.

- Shared: host control `open` gains an optional `challenge`, and a new request `shutdown` asks the
  daemon to stop. The replies `authority`, `inspection` and `error` gain an optional `proof`, and a
  new reply `shutting_down` accepts a shutdown. `HostControlClient` takes a seventh argument, a
  server proof. `homeHostProof(home)` gives one on Windows and nothing elsewhere. With it the
  client sends the challenge and refuses any reply without the home's proof for scope `host`. It
  then destroys the channel and sends nothing more. `requestHostShutdown` sends one challenged
  `shutdown` and reports `stopping`, `unavailable`, `refused`, `foreign`, `silent`, `absent` or
  `unsupported`. It connects only to a Windows daemon at 28.72 or later.
- Daemon: a challenged request is answered with the proof. `shutdown` is accepted only on Windows
  once the daemon is ready. It ends the connection with `shutting_down`, revokes the control
  generation, runs `daemon.stop()` and exits 0. Runtime owners keep running. On Windows the control
  pipe now closes after SQLite, because it is the home's single-instance lock. A daemon that finds
  the pipe already served exits 75 (`DAEMON_ALREADY_ACTIVE_EXIT`). POSIX answers `shutdown` with
  `invalid_control` and keeps its stop order.
- CLI: `HostConnection`, `acquireHostUpdateAuthority`, local host inspection and the
  `host-control` relay check the proof on Windows. The relay forwards nothing until the proof
  arrives. The launcher answers a Windows `challenge` with `proven` for scope
  `launcher-pipe:<path>`, and the client releases its stored secret only after that. A Windows
  frontend accepts a launcher `shutdown` and answers `stopping` (`requestFrontendShutdown`).
  `index.ts` and `pudl.ts` call `disableCurrentDirectorySearch()`. `cli/exit.ts` sets the exit
  code on Windows and forces the exit after one second, and exits at once on POSIX.
- Connector: `upstream.ts` and `updates/maintenance.ts` pass the proof, and the entry calls
  `disableCurrentDirectorySearch()`.
- The daemon's update adoption check passes the proof too.
- PROTOCOL.md, SPEC and the CHANGELOG describe 28.72. The runtime protocol stays 1.3.

Tests:

- `shared/test/control/host-control-proof.test.ts`, every OS: the schemas, the POSIX `open` frame
  byte for byte (`{"t":"open"}`), a proven Windows server, and refusals of no proof, a wrong
  proof, another scope's proof, an error without a proof and an older protocol. Each refusal
  writes one frame only. A silent server gets nothing more. `requestHostShutdown` never connects
  off Windows or below 28.72, and reads proven, foreign and silent answers.
- `daemon/test/security/host-control-proof.test.ts`, every OS (5 cases): a challenged `open` is
  answered with the proof and an unchallenged one without it, the proof comes back before the
  daemon is ready, a Windows daemon acknowledges `shutdown` before it stops, `shutdown` is
  answered `invalid_control` off Windows or without a handler, and a served pipe exits 75 only on
  Windows.
- `daemon/test/runtime/windows-daemon.test.ts`, Windows, on the S2-9 harness: the daemon proves
  itself to `HostControlClient`, a second daemon for the home exits 75, `shutdown` answers
  `stopping` and the daemon exits 0 while its terminal owner keeps running, a repeat answers
  `absent`, and the next daemon adopts the owner.
- `cli/test/auth/proven-host.test.ts` (20 cases): inspection, the relay, the launcher (a squatter
  never gets the secret), `hostControlProof`, `exitCli`, and on Windows `acquireAuthority` refusing
  a squatter on the host pipe.
- `connector/test/host-control-proof.test.ts`, Windows only because the pipe is real:
  `RemoteMaintenance` sends only the challenged `open` to a squatter and refuses it.

Gate lists: the daemon list and its mirror gained `security/host-control-proof` (334 files). The
CLI list gained `auth/proven-host` (49 files). The connector list gained `host-control-proof` (10
files).

Run on Windows at `ad89c795`: typecheck, lint and build pass. The shared tests pass (55 files,
461 passed, 14 skipped). The daemon gate passed in three parts: 112 files and 846 tests, 111 files
and 976 tests, 111 files and 799 tests. The second part had 3 failures at its first run. Two are
in `pty/conpty-helper` (the GUI programme cases: one found 1 process where it expected 2, one
found none). One is `huddle/triggers/git/watches`, where `git init` failed. Both files passed
when run again alone (25 of 25). `windows-daemon` and the security test pass alone (13 passed, 1
skipped). `windows-pty-teardown.test.ts` alone passes 24 of 24. The CLI list passed in two parts
(25 files and 221 tests, 24 files and 211 tests). The connector list passed (10 files, 52 tests).
The guard reported only the known fake agent and conhost from `agents/agent-notifications`. No
test process was left running. The window watcher's log still holds only its first line, so no
window appeared during these runs.

Not verified: nothing was run on Linux or macOS. The POSIX `shutdown` refusal and the unchanged
`open` frame are covered by tests that run on every OS, but have not run there yet. The
`conpty-helper` and `git/watches` failures under load are not explained. The CLI e2e project has
not run on Windows. `puddle kill` and `refresh` do not send `shutdown` yet. That is S4-10.

Manual steps left: stop a real installed Windows daemon through its supervisor and scheduled task
with `shutdown`, and check that runtime owners survive and the next start adopts them. Hold the
host or launcher pipe from another account and check that the CLI refuses it.

#### Review of S4-4

An independent review of `133745b8..16989643` reported three findings.

- Fixed: the Windows launcher wrote its pipe secret before binding the pipe and deleted the file
  unconditionally after closing it. Frontends with the same identity share the pipe and the file,
  so a second frontend that failed to bind overwrote the live one's secret (the live frontend
  became unreachable), and a frontend that closed after a successor had bound deleted the
  successor's secret. `startLauncher` now writes the secret only once it holds the pipe, and
  `close()` removes the file before releasing the pipe and only when it still holds its own
  secret. `cli/test/auth/proven-host.test.ts` gained four cases (24 now): a failed second launcher
  leaves the first reachable, a launcher started after another closed is reachable, a file
  holding another launcher's secret is never removed, and a launcher removes its own file. The
  first and third failed before the fix.
- Moved to S4-14: `host-control --inspect` reports a not-proven Windows host pipe as `rejected`,
  which the client shows as `port_in_use`. The branch is not reached on win32 in S4-4 (local
  inspection calls `inspectHostLocally` directly, and no POSIX helper command goes to a Windows
  host). S4-14 owns the Windows host helper's message set and must give it a distinct reply.
- Moved to S4-9 and S4-10: rotating the host pipe nonce on a definite wrong proof. It happens
  under the install lock, which the installer (S4-9) and `puddle launch`/`kill`/`refresh` (S4-10)
  hold. Both notes are in the plan's Deviations.

Run on Windows after the fix: typecheck, lint and build pass. The shared tests pass (55 files,
461 passed, 14 skipped). The daemon gate passed in three parts: 112 files and 846 tests, 111 files
and 979 tests, 111 files and 799 tests, with no failure. The CLI list passed in two parts (25
files and 225 tests, 24 files and 211 tests). The connector list passed (10 files, 52 tests). The
guard reported only the known fake agent and conhost from `agents/agent-notifications`. No test
process was left running, and the window watcher's log still holds only its first line.

### S4-5 Windows installation primitives (lock, junction selectors, receipt, marker, layout)

Built on top of `0a88c607` as one code commit, `7e784fd3`. No product flow calls these yet. No
wire change. The fork's `current-link.ts` and `windows-install.ts` were read as references only.

- Shared, under `src/node/installation/windows/` and exported from `@puddle/shared/node/platform`:
  `layout.ts` gives the native paths of a home (`bin`, `versions`, both selectors, the lock,
  `cache\install`, logs, the marker, the supervisor and fork-era pid records and the removal
  fence). `selector.ts` has `readSelector`, `publishSelector` and `repairSelectors`. A selector
  is a junction to a generation directly under `bin\versions`. A change makes
  `<selector>.new-<random>`, removes the old junction with `rmdir` and renames the new one into
  place. `readSelector` retries a missing or changing selector three times 50 ms apart and
  refuses anything else. A fork-era fixed-version target reads as `legacy`. `lock.ts` holds
  `bin\.install-lock` with libuv's exclusive-share flag, retries `EBUSY` for about two seconds,
  never unlinks the file and repairs both selectors on every acquisition. `receipt.ts` ports
  install.sh's stage receipt with its bounds. Its POSIX digest and bytes match the heredoc. Its
  Windows digest has no mode bits and flags reparse points.
- Daemon: `readSupervisorMarker` has a Windows branch that accepts only `task` and `detached`,
  with no uid or mode check, and refuses a reparse point and a file replaced between lstat and
  open. `acquireInstallationLockFor(home, platform)` returns the flock lock on POSIX and the
  shared file lock on Windows. `runtime/lifecycle/release.ts` and `host/installation/entry.ts`
  read selectors through `readSelector` on Windows. The release fixture makes a junction there,
  so the skipped case of `runtime/lifecycle/installed-release` runs again.
- PROTOCOL.md ("Private Windows installation records") and SPEC §10 describe the records.

Tests:

- `shared/test/installation/windows-selector.test.ts`, every OS (25 cases): an in-memory NTFS
  with a crash at each step of a change, repair of each outcome, the refusals, the long-path
  prefix, retries and a selector that changes while it is read.
- `shared/test/installation/stage-receipt-port.test.ts`: install.sh's heredoc, read from the
  script's own text, and the port give the same receipt bytes for a daemon and a runtime
  receipt. It runs on every OS, on Windows with a preload in the heredoc's child that skips the
  directory fsync Windows refuses. The Windows digest, the bounds, a junction in the tree and a
  Windows receipt round trip are covered too.
- `shared/test/installation/windows-lock.test.ts`, Windows: a pinned check that the flag still
  gives `EBUSY` (a plain read included), a hidden Node holder refusing the lock and a second
  hidden contender until `taskkill /F` ends it, a junction, a directory and a non-empty file at
  the lock refused, a selector change interrupted at each step on NTFS and repaired by the next
  lock, and `readSelector` reading only whole selections while another process changes it.
- `daemon/test/host/supervision/windows-marker.test.ts`, every OS with an injected platform, and
  a junction at the marker on Windows. `daemon/test/host/installation/windows-lock.test.ts`,
  Windows.

Gate lists: the daemon list and its mirror gained `host/installation/windows-lock`,
`host/supervision/windows-marker` and `sessions/runtime/inspection` (337 files). The last failed
at `0a88c607` and passes now that the release fixture makes a junction. `huddle/owner/release`
and `host/releases/notes` each pass one more case but still fail on symbolic link files, so they
stay out.

Run on Windows at `7e784fd3`: typecheck, lint and build pass. The shared tests pass (58 files,
501 passed, 16 skipped) in three runs. The first run had one failing test that was not recorded.
The daemon gate passed in three parts: 113 files and 846 tests, 112 files and 982 tests, 112
files and 812 tests. The second part failed at its first run in `huddle/triggers/git/cancellation`
and `huddle/triggers/git/watches`. Both passed alone three times each and the part passed when run
again. The CLI list passed in two parts (25 files and 225 tests, 24 files and 211 tests). The
connector list passed (10 files, 52 tests). The guard reported only the known fake agent and
conhost from `agents/agent-notifications`. No test process was left running. The window watcher's
log still holds only its first line, so no window appeared during these runs.

Not verified: nothing was run on Linux or macOS. The heredoc comparison and the marker cases are
meant to run there. The unrecorded shared failure and the two git trigger failures under load are
not explained. No real installer uses the primitives yet.

Manual steps left: none of its own. S4-9 must hold the lock and publish selectors for real.

#### Review of S4-5

An independent review of `0a88c607..7a65f384` reported four findings. All four were real and are
fixed in shared `installation/windows/selector.ts`, the daemon's `installation/lock.ts`,
`runtime/lifecycle/release.ts` and `host/installation/entry.ts`.

- Fixed: case-dependent selector comparison. Node's JS `realpathSync` keeps a junction's stored
  target text and the caller's spelling of plain directories (measured here: a junction stored
  as `c:\users\…` resolves to `c:\users\…` while the versions directory resolves to
  `C:\Users\…`), so a selector published with one spelling of home was refused as "its target
  is a link" when read with another. The selector code now resolves through
  `realpathSync.native` (GetFinalPathNameByHandle: on-disk case, long names), returns that
  canonical path and writes junction targets from the canonical `bin\versions`. `release.ts`
  canonicalises `versions` the same way on Windows, and `entry.ts` compares the selector with
  the canonical `release_path`. New cases: an NTFS case that publishes under a lower-cased home
  and reads both selectors under three spellings, an in-memory case for the published spelling,
  and a daemon `installed-release` case resolving a junction that spells home in lower case.
- Fixed: `readSelector` retried only ENOENT. EPERM, EACCES and EBUSY (a delete-pending junction,
  or one a scanner holds) are now retried within the same three 50 ms retries and, when they
  persist, refused as a `WindowsSelectorError` with the new code `unavailable` carrying the
  errno as its cause, never the raw error. One in-memory case per code.
- Fixed: synchronous waits on the daemon loop. `acquireInstallationLockFor` now makes one
  attempt by default, refusing a held lock at once as flock's non-blocking lock does on POSIX;
  an installer that may wait passes its own attempts. `readSelector` reads a selector that is
  missing, with no `.new-` leftover between two checks of it, as `absent` at once and waits only
  while a change is under way. New cases: the daemon lock refuses without a wait (and waits only
  when asked), an in-memory and an NTFS case read a settled missing selector with no wait, and
  the in-memory change-in-progress case now models a real leftover.
- Fixed: a failed rename after the old junction was removed left no selector until a later lock.
  `publishSelector` now runs `repairSelectors` while it still holds the lock and then rethrows
  the rename's error; a repair that fails too is left to the next acquisition, which reports it.
  New in-memory cases restore the selection before the throw. The existing crash-after-removal
  cases now fail the repair's rename too, so they still model a process that died between the
  steps.

Every new case failed before the fix (twelve shared cases across both files, two daemon cases).
PROTOCOL.md's "Private Windows installation records" describes the new behaviour. No wire change.

Left to later packages (plan Deviations, 2026-12-07, S4-5 review): shared
`installation/workers.ts` (`updateWorkerExecutables`) still compares JS real paths, so S4-8,
which brings `--start-daemon` to Windows, must canonicalise it the same way.

Run on Windows after the fix: typecheck and lint pass (build not needed: no CLI, connector or
build script change). The shared tests pass (58 files, 511 passed, 16 skipped). The daemon gate
passed in three parts: 113 files and 847 tests, 112 files and 983 tests, 112 files and 812
tests, with no failure. The connector list passed (10 files, 52 tests). The CLI list's first part
passed (25 files, 225 tests). Its second part failed at its first run in `host/updates/frontend`
and `installation/host/upgrade` (one test each; the error lines were not kept), passed when run
again (24 files, 211 tests), and both files passed alone three times (43 tests). Neither file
imports the changed code. No test process was left running, and the window watcher's log still
holds only its first line, so no window appeared during these runs.

### S4-6 Windowless launcher and a development Windows host archive

Built on top of `28b0270c` as one code commit, `f117089b`. No wire change. The fork's
`puddle-hidden.cs` (`91f28321`) was copied with git and only its comments changed. Parts of the
fork's `build-tarball.mjs`, `node-runtime.mjs` and `check-windows-arch.mjs` were adapted.

- Daemon: `src/supervision/windows/puddle-hidden.cs` and `scripts/build-puddle-hidden.mjs`. The
  daemon build now compiles it into `dist\bin\puddle-hidden.exe` with the ConPTY helper's `csc`
  discovery, as a GUI-subsystem AnyCPU image. Off Windows the step does nothing.
- `scripts/build-tarball.mjs` has a win32 branch. It writes `puddled-v<V>-win32-<arch>.zip` with
  System32's `tar.exe`, run in the stage's parent with ASCII relative paths, and a `.sha256`. The
  tree has no sh launchers and no `install.sh`. It has `bin\node.exe`, `bin\puddle-conpty.exe`,
  `bin\puddle-hidden.exe`, `daemon\windows-supervisor.mjs` and node-pty's win32 prebuilds without
  `.pdb` files. The capability files and smoke tests start `bin\node.exe` on each bundle directly
  and hidden. The Windows smoke also checks the supervisor's `--version`, that `puddle-hidden.exe`
  relays status 7 and that better-sqlite3 and node-pty's three binaries load. No terminal is
  started.
- `scripts/lib/host-archive/layout.mjs` plans each platform's layout. Every build checks its
  stage against it. A Windows build also checks every PE file through the shared `peImage`
  (loaded from source through esbuild), the zip's listing against the stage, and the checksum.
- `scripts/lib/node-runtime.mjs` takes, on win32, an explicit `--development-node <node.exe>`,
  else a cached pinned download, else the build machine's `node.exe` when it is the pinned
  version, else the pinned download. The staged runtime's ABI must equal the one pnpm built
  better-sqlite3 for. A development runtime is stated in the output as never to be published.

Tests:

- `scripts/lib/host-archive/layout.test.mjs`, `node --test`, every OS, added to CI's `node --test`
  line (11 cases): the Linux and macOS file lists pinned, the Windows layout, refusals, stage and
  listing comparisons, the tree architecture check with an injected reader, and the runtime
  source order.
- `daemon/test/supervision/windows/puddle-hidden.test.ts` (7 cases): the build script on every
  OS, and on Windows a GUI-subsystem AnyCPU image that relays a hidden Node child's status 7,
  passes `%PATH%`, quotes, spaces and a trailing backslash on verbatim, hands on no handle (the
  child's writes to stdout and stderr never reach the starter's pipes) and refuses a relative
  programme (87) or reports a missing one (2). It joined the daemon gate and its mirror (338
  files).
- `daemon/test/pty/conpty-helper-exe.test.ts` pins the daemon's build script string. Its
  expectation was extended with the new step.

Archive build run on Windows at the code commit, into a temporary directory, with
`--development-node` naming this machine's Node 24.14.1 (no Node 22.21.1 exists here and nothing
was downloaded): the layout and 11 PE files checked, all smoke tests passed and a 39 MB zip was
written with a matching checksum. The temporary directory was removed afterwards.

Gates run on Windows at `f117089b`: typecheck, lint and build pass. The shared tests pass (58
files, 511 passed, 16 skipped). The daemon gate passed in three parts: 113 files and 847 tests,
113 files and 986 tests, 112 files and 815 tests. The second part failed at its first run in
`pty/conpty-helper-exe` (the build script pin, fixed) and `pty/conpty-helper`'s GUI programme
case (a known flake), and at its second run in `huddle/triggers/git/watches` (the known 5 second
`git init` timeout). Each file passed alone three times. `pty/windows-pty-teardown` passed alone
(24 tests). The CLI list passed in two parts (25 files and 225 tests, 24 files and 211 tests). The
connector list passed (10 files, 52 tests). The guard reported only the known fake agent and
conhost from `agents/agent-notifications`. No test process was left running. The window watcher's
log still holds only its first line, so no window appeared during these runs.

Not verified: nothing was run on Linux or macOS. The layout test and an unchanged POSIX archive
build are meant to run there. No archive with the pinned Node 22.21.1 was built, since that
needs a download and a better-sqlite3 prebuild for its ABI. The huddle worker smoke is skipped on
Windows: measured here, the worker replies correctly but its final `socket.end` callback on the
fd 3 pipe never runs, so it does not exit by itself. Huddles stay refused on Windows hosts.

Manual steps left: a release build with the pinned runtime, signing and arm64 stay with stage 6.
S4-8 and S4-9 use `bin\puddle-hidden.exe` and the zip for real starts and installs.

#### Review fixes for S4-6

An independent review of `28b0270c..da093172` raised two findings, both real and both fixed:

- The build machine's own `node.exe` (taken when it is the pinned version and no cached download
  exists) was logged as an ordinary staged runtime, although its bytes are never checked against
  `SHASUMS256.txt` and the plan allows it for development only. `windowsRuntimeNotice` in
  `scripts/lib/node-runtime.mjs` now gives it the same `DEVELOPMENT ARCHIVE: ... never publish it`
  line as `--development-node`, naming its path and that it was not checked. Only a cached or
  fresh checksum-verified download keeps the plain `staged node` line. No marker file was added
  to the tree: the layout is unchanged.
- `--development-node` as the last argument, or followed by another flag or an empty value, was
  read as absent, so the build fell through to the network download the flag exists to avoid.
  `developmentNodeArgument` now refuses it with `--development-node needs a path to node.exe`
  before any staging. Run by hand: both `build-tarball.mjs --development-node` and
  `--development-node --stage-only` exit 1 with that message and write nothing.

Tests: `scripts/lib/host-archive/layout.test.mjs` gained two cases (13 in all), which fail before
the fix (the helpers did not exist and the build-machine line was not marked).

Gates run on Windows with the fix: `node --test` on CI's four script test files (29 passed),
typecheck, lint and build pass. The shared tests pass (58 files, 511 passed, 16 skipped). The
daemon gate passed in three parts at the first run: 113 files and 847 tests, 113 files and 987
tests, 112 files and 815 tests. The CLI list passed in two parts (25 files and 225 tests, 24 files
and 211 tests) and the connector list passed (10 files, 52 tests). No gate list changed. No test
process was left running, and the window watcher's log still holds only its first line, so no
window appeared during these runs. Not verified: nothing was run on Linux or macOS, and no
archive was built with the build machine's own pinned Node (this machine has no Node 22.21.1).

### Re-checks of S4-4, S4-5 and S4-6 (2026-12-07)

Run after the three packages and all their review fixes, on the finished tip `0c53f9f2`.

Windows, on this machine at `0c53f9f2`:

- The daemon gate list and its mirror are identical and sorted (338 files).
- Typecheck, lint and build pass.
- The shared tests pass (58 files, 511 tests passed, 16 skipped).
- Daemon gate parts one and two passed at their first run: 113 files and 847 tests, 113 files and
  987 tests.
- Daemon gate part three had one failing file of 112 (814 tests passed, 47 skipped).
  `huddle/triggers/custom/worker.test.ts` timed out at 60 seconds in "keeps an opened idle
  subscription alive past startup deadline and freezes its settings/cursor". The run was under
  heavy load: its import phase took 238 seconds where the other parts took 57. The case gives its
  worker one second to start, so a slow start is the likely cause, but that was not measured. The
  three packages changed no huddle code. The file passed alone three times (2 of 2 each).
- `windows-pty-teardown.test.ts` failed 2 of 24 in that same loaded run. Both failures were in the
  set-up of the test, before any assertion about the product.
  - "a shell's exit ends its console's server" stopped with "a server's parent still runs". The
    helper `orphanServers` looked once at whether the three launchers had exited, and one had not
    yet. The helper now waits up to 15 seconds for the three exits.
  - "a kill answers by its deadline when the helper answers 2.5 s late" stopped with "timed out
    waiting for READY" after the 20 seconds the fixture allows its tree to start. Nothing was
    changed for it.
  - The file passed alone twice before the helper change (24 of 24) and twice after it.
- The four script self-tests pass (29 cases).
- The CLI list passed in two parts (49 files, 225 and 211 tests). The connector list passed
  (10 files, 52 tests). The CLI e2e list is empty, so nothing ran for it.
- The window watcher started at 16:05 wrote no window line and no terminal host line through all of
  these runs.

Linux, Ubuntu 24.04 under WSL2, at `0c53f9f2`: install, typecheck, lint and build pass. The whole
suite in five shards gave 6 failing files of 851 (812 passed, 33 skipped) and 7 failing tests
(6064 passed, 312 skipped). All six are in the recorded baseline or its timing classes:
`web test/ports/forward-link`, `updates/continuity/legacy-transition` (two cases),
`huddle/authoring/executable`, `agents/claude-code/transcript-io`,
`huddle/triggers/completions/execution` ("Huddle adoption observation timed out") and
`host/removal/coordinator-process` (`database is locked` in the host ledger). The third and fifth
shards passed whole. The run at `0a88c607` failed only in the four baseline files. The run at
`28b0270c` also failed in `huddle/operations/spawns/retention` and `runtime/lifecycle/agent-launch`,
both recorded timing files, and in `huddle/controller/adoption` on the ledger lock, which then
passed alone six times of six.

This run closes what the three packages could not check on Windows.

- Every test written for all platforms ran on Linux and passed: shared `control/host-control-proof`
  (12), `installation/windows-selector` (33), `installation/stage-receipt-port` (6, 1 skipped) and
  `installation/windows-lock` (13, of which 12 are `win32` only). Daemon
  `security/host-control-proof` (5), `host/supervision/windows-marker` (13, 1 skipped),
  `runtime/lifecycle/installed-release` (8, 1 skipped), `supervision/windows/puddle-hidden` (7, 4
  skipped) and `pty/conpty-helper-exe` (20, 10 skipped). CLI `auth/proven-host` (24, 1 skipped).
- Every POSIX invariance test passes there, as in the earlier re-check.
- The script tests pass under `node --test` on Linux (29 of 29), including the host archive layout.
- The POSIX host archive was built on Linux at `133745b8` and at `0c53f9f2` and the two were
  compared. Both hold 94 entries with the same modes. The only listing change is three bundle
  chunks whose names carry a content hash. The files whose bytes differ are the bundles and the
  three files that state the protocol, which moved from 28.71 to 28.72. The build's new check of its
  stage against the pinned layout passed, and so did its smoke tests. The WSL Node 22.23.5 stood in
  for the pinned 22.21.1 in the build's cache so that nothing was downloaded, and the stand-in was
  removed afterwards. So the archive's own `bin/node` was not the pinned runtime.

Failures seen once by the build agents with their error lines lost, none seen again here: one
unnamed case of the shared project in its first run for S4-5, and one case each of the CLI's
`host/updates/frontend.test.ts` and `installation/host/upgrade.test.ts` in one run of CLI part two
for the S4-5 review. The shared project passed in its next three runs and here. The two CLI files
passed alone three times and here. They are not explained.
`huddle/triggers/git/cancellation` joined the files that fail on the five second `git init` bound
under load.

Not covered: no real installed Windows daemon was stopped over its pipe, and no pipe held by
another account was tried. No installer uses the new primitives yet. `puddle-hidden.exe` has not
been started by a real scheduled task or by WMI. No Windows archive with the pinned Node 22.21.1
was built, because that needs a download and a matching native prebuild. On a Windows host the
huddle worker answers but does not exit, which stays with the huddle follow-up. The CLI e2e project
has not run on Windows. Nothing was run on macOS.

### S4-7 The resident supervisor parents the daemon and the connector (private contract v2)

Built on `0d92bfa0` as one code commit, `37541c4a`. The private supervisor pipe gained contract
version 2. There is no application or runtime protocol change, and version 1 requests are still
answered in the version 1 shape. The restart, give-up, exit 75 and log rules and the shape of a
supervised child were carried from the fork's `supervision/windows-supervisor.ts` (`838bb872`) and
rebuilt into the stage 2 supervisor.

- Shared: `api/connection/supervisor-control.ts` adds the v2 request and response schemas, with
  `daemon`, `start-daemon`, `stop-daemon`, `start-connector` and `stop-connector` and a strict
  service view (state, pid, creation time, restarts, given up). `node/windows-supervision.ts` adds
  `supervisorServiceRequest`, the connector-supervised marker path and `windowsHomeProblem`.
  `PROTOCOL.md` describes version 2.
- Daemon: `supervision/windows/service.ts` is the restart state machine with an injected clock. A
  crash restarts after 1 s, doubling to 60 s. Ten failures in ten minutes give up until an
  explicit start. Exit 0 and exit 75 are never restarted. A stop asks first, waits 20 s and then
  ends the process by its handle. A failed stop request never counts as an exit.
- `supervision/windows/daemon.ts` starts the release `bin\current` selects. Both executables must
  lie inside `bin\versions`. The daemon starts hidden, not detached, with an absolute
  `PUDDLE_HOME`, and its output goes to the rotated `logs\puddled.out.log`. Its pid and creation
  time go to `daemon-process.json`, which is removed when it exits. A stop sends host control
  `shutdown` and repeats it every 500 ms while the daemon's pipe is not yet answering.
- `supervision/windows/connector.ts` runs the connector only while `remote\supervised` exists. It
  waits and looks again every 30 s while another connector manager answers the `remote` pipe.
- The supervisor starts both once it is ready. It stays resident when its daemon exits. Its own
  `shutdown` stops the connector and the daemon, and the runtime owners run on.
- On Windows, `ensureHome` refuses a `PUDDLE_HOME` that is not an absolute drive path before it
  creates anything. POSIX behaviour is unchanged.

Tests:

- `shared/test/windows-supervision-v2.test.ts`, every OS: the schemas, the version split between
  the two clients, the marker and the home rule.
- `daemon/test/supervision/windows/service.test.ts`, every OS (13 cases): the backoff from 1000 to
  60000 ms, the give-up and its window, exits 0 and 75, the grace and the handle, a failed stop
  request, a cancelled restart, transient and permanent refusals, the marker and another manager.
- `supervisor-v2.test.ts`, every OS (6 cases), with stand-in services over the real pipe.
- `daemon.test.ts`: the home refusal and an unchanged POSIX layout and an absent connector
  manager on every OS. Release resolution, the spawn environment and record, and repeated
  shutdown asks run on Windows only, because they need junctions.
- `supervised-daemon-windows.test.ts`, Windows only (2 cases): a real daemon from a release tree
  in a temporary home, started by the supervisor under the breakaway job. The first case proves
  its pipe and stops it gracefully. The second ends it with `taskkill`, sees it restarted and its
  runtime owner adopted, restarts the supervisor and shows that the supervisor's shutdown leaves
  the owner running.
- The four daemon files joined the daemon gate and its mirror (342 files).

Gates run on Windows: typecheck and lint pass. The shared tests pass (59 files, 521 passed, 16
skipped). The daemon gate passed in three parts: 114 files and 852 passed, 114 files and 999
passed, 114 files and 825 passed. The third part first failed twice in `storage/paths-config`,
because the home check then sat in `resolvePaths`. It moved to `ensureHome` and the part passed.
The first two parts ran before that move, with the stricter check. The related supervision and
lifecycle files passed together (12 files, 107 passed, 1 skipped). `pty/windows-pty-teardown`
passed alone (24 tests). The CLI list passed in two parts (25 files and 225 tests, 24 files and
211 tests). The connector list passed (10 files, 52 tests). No build was needed, since no CLI,
connector or build script changed. No test process was left running. The window watcher's log
still holds only its first line, so no window appeared.

Not verified: nothing was run on Linux or macOS. No supervisor was started by a real logon task or
by WMI, and the integration test's release tree copies `node.exe` beside a wrapper rather than
coming from a built archive. `stop-connector` ends the connector by its handle after the grace,
since the connector does not yet stop when its IPC channel closes. That belongs to S4-13.

Manual steps left: S4-8 and S4-9 install and start this supervisor for real.

#### S4-7 review fixes

An independent review of `0d92bfa0..f77d428a` reported six findings. All six were checked against
the code and fixed in `1033b93f`, with tests that fail before the fix.

- The orphaned daemon finding rested partly on a wrong premise: the daemon is not detached, so
  libuv puts it in its own kill-on-close job and it ends with its supervisor however the supervisor
  ends (docs/windows.md, decision 20). The new integration case ends a supervisor with `taskkill /F`
  and sees its daemon exit. A daemon can still outlive its tracking, so the defence was built: before
  every start, and after an exit 75, the supervisor looks for a daemon of the home that already runs
  (the one `daemon-process.json` names while its pid and creation time match the process table, or
  else the one `node.exe` running `daemon\puddled.mjs` directly under the home's `bin\versions`) and
  parents it instead of starting a second one. An adopted daemon is followed in the process table
  every second, stopped over host control and then by its pid while the table still shows its
  creation time. Its exit status cannot be read, so its exit counts as a crash. Several candidates,
  or a table that cannot be read, refuse the start. The record is removed only while it still names
  the process that exited. A stop whose process still runs 5 s after being ended by its handle now
  answers `refused` and the service stays `running`, where it used to report `stopped`. The comment
  in `daemon.ts` now says this.
- Record removal is wrapped and logged. Every fire-and-forget chain in `service.ts` and the
  supervisor's start chain catches and logs, and `connectorManagerPresent` takes a pipe name that
  cannot be made as another manager.
- After `spawn`, only `exit` ends a daemon or connector child. A permanent `error` listener logs
  later errors.
- `supervisorServiceRequest` waits 60 s by default for `start-*`, `stop-*` and `shutdown`
  (`supervisorServiceTimeoutMs`), and 5 s for the other verbs.
- A selector found `absent` or `invalid` on an automatic restart is retried with the backoff
  (`ServiceRefusal.restartable`). An explicit start still refuses it.
- An explicit `start-connector` that must wait for another manager is answered `accepted` with a
  `waiting: …` message, and that wait is not counted as a restart.

Tests: `service.test.ts` went from 13 to 21 cases, adding adoption, adoption after exit 75, no
adoption after a stop, a process that survives its kill, the restartable selector, the accepted
wait, a failing probe and the default timeouts. `daemon.test.ts` went from 6 to 14 cases, adding
the unnamed pipe and the selector mapping on every OS, plus command-line recognition, errors after
spawn, record ownership and a failed removal, adoption by record and by command line, and an
unreadable table on Windows. `supervised-daemon-windows.test.ts` gained a third Windows case, in
which a killed supervisor ends its daemon, and a daemon started by no supervisor is adopted by the
next one (same pid, no exit 75) and stopped gracefully through it. No gate list changed.

Gates on Windows: typecheck, lint and build pass. The shared tests pass (59 files, 521 passed, 16
skipped). The daemon gate passed in three parts: 114 files and 861 passed, 114 files and 1007
passed, 114 files and 825 passed. Its process guard reported only the known fake agent and conhost
from `agents/agent-notifications.test.ts`. The supervision files pass together (8 files, 85 tests),
and `pty/windows-pty-teardown` passes alone (24 tests). The CLI list passed in two parts (25 files
and 225 tests, 24 files and 211 tests), and the connector list passed (10 files, 52 tests). No test
process was left running. The window watcher's log still holds only its first line, so no window
appeared.

Not verified: nothing was run on Linux or macOS. The new every-OS cases were written for POSIX (a
file used as a home makes `mkdir` fail there as well), but they have not been run there.

### S4-8 Starting the supervisor and the daemon, and refusing host updates, on Windows

Built on `a22bef63` as two code commits. `80866b4a` adds the shared supervisor helpers and
`48cafb7a` the daemon side. There is no wire change. The application protocol stays 28.72 and the
runtime protocol 1.3. The task naming, definition, registration and start order come from the
fork's `windows-supervision.ts`, and the stop and identity rules from its `windows-daemon.ts`
(`7909f69a`, `05fae860`, `3a4438f5`, `bcfe1083`, `fc7edbd1`, `7900d146`). They were rebuilt on the
stage 4 supervisor contract and on `startSelectedDaemon`.

- Shared: `node/windows-supervisor-task.ts` names the per-home logon task from the home's proof,
  builds its definition (logon trigger, this user's SID, interactive token, least privilege,
  IgnoreNew, no time limit, battery, priority 4) and registers it. A task of that name is trusted
  only with this user's SID and this home's exact action. A fork-era action that ran
  `daemon\supervisor.mjs` or `daemon\puddled.mjs` is refused, and so is a home holding `%`, `"` or a
  control character. `windows-tasks.ts` is unchanged.
- `node/windows-supervisor-start.ts` starts the supervisor in a fixed order. A proven running one is
  kept. Then comes the task (only for marker `task`), then `puddle-hidden.exe` through WMI, then a
  detached child, which is never started inside an SSH session. A task refused for lack of a
  desktop session counts as not run. A task run or a WMI answer with no supervisor after it is
  uncertain, and the order stops there without another attempt. A stop sends `shutdown` and then
  ends only `node.exe` processes whose command line is this home's `windows-supervisor.mjs`.
- The seam `PUDDLE_TEST_WINDOWS_SUPERVISION=session|wmi` counts only for a home inside the temporary
  directory, compared in on-disk spelling. `session` refuses the task and WMI without asking them.
  `wmi` refuses only the task.
- `installation/workers.ts` adds `windowsHostExecutables`. It checks the helper's `bin\node.exe` and
  `daemon\host-update.mjs` in one generation under `bin\versions`, in canonical spelling.
- Daemon: `host/startup/windows.ts` is the win32 branch of `startSelectedDaemon`. It takes the same
  claims and then the Windows install lock. It checks the removal fence, the selector, the ledger
  and ended workers, and the marker must be `task` or `detached`. A supervisor that proves it is
  running and reports its daemon `stopped` gets one `start-daemon`. When no supervisor answers and
  nothing serves the home's host pipe, one supervisor start is made. Anything else refuses, and
  nothing is retried.
- `inspectHostSupervision` reports kind `windows` on win32 and never runs `systemctl`. The
  installation entry allows only `--start-daemon` there and refuses every removal and purge action
  with one fixed message. The update worker and offline continuation refuse with fixed messages.
  The coordinator answers `unsupported` to every mutation before any claim or ledger write, and
  status still reads.
- `requireOwnedDatabase` checks only for a regular file on Windows. Windows reports uid 0 and a
  writable mode for every file, and the home's ACL holds its privacy. POSIX is unchanged.

Tests:

- `shared/test/platform/windows-supervisor-start.test.ts`, every OS with an injected
  `PowerShellRunner` and never a real task (21 cases): the name, the definition, foreign, fork-era
  and other actions, unschedulable homes, the start order, uncertain outcomes, the SSH refusal, the
  seam and the stop. A PowerShell parse of the inspect script runs on Windows only.
- `shared/test/installation/windows-host-executables.test.ts`, Windows only (2 cases), because the
  canonical spelling is NTFS's.
- `daemon/test/host/startup/windows.test.ts`, every OS with fakes (6 cases): one `start-daemon`, one
  supervisor start, the refusals, an uncertain start that is not repeated, the fences and checks
  before asking, and the selector read again afterwards.
- `daemon/test/updates/coordinator-windows.test.ts`, every OS (5 cases): no operations file written,
  the entry and worker refusals, inspection without a command, and the database check.
- `daemon/test/host/startup/start-daemon-windows.test.ts`, Windows only (2 cases and 1 opt-in). A
  fixture release in a temporary home holds this run's `node.exe` as `bin\node.exe` and the real
  `host-update.mjs` built for Windows. With the `session` seam, `--start-daemon` starts a detached
  supervisor, which starts the daemon. A second start while it runs is refused. After `stop-daemon`,
  one start restarts it under the same supervisor. The opt-in case (`PUDDLE_TEST_WINDOWS_WMI=1`)
  compiles `puddle-hidden.exe` into the release and starts the supervisor through real WMI.
- The POSIX invariance snapshots are unchanged. Their test and the coordinator fixtures in the
  daemon and CLI tests now name their platform, since the coordinator refuses on win32.
- The three daemon files joined the daemon gate and its mirror (345 files).

Gates run on Windows: typecheck and lint pass. The shared tests pass (61 files, 544 passed, 16
skipped). The daemon gate passed in three parts: 115 files and 866 passed, then 115 files and 1007
passed, then 115 files and 831 passed. The second part first failed twice in `pty/conpty-helper`,
where the process table query timed out after 8000 ms under load. That file then passed alone (24
tests). `pty/windows-pty-teardown` passed alone (24 tests). The CLI list's first part passed (25
files, 225 tests). The second part first failed in `host/updates/frontend`,
`installation/host/upgrade` and `serve/host-updates`, because their coordinators met the new
win32 refusal. With their platform named, the part passed (24 files, 211 tests). The connector list
passed (10 files, 52 tests). No build was needed, since no CLI, connector or build script changed.
No test process was left running.

The window watcher logged two windows during this work. At 01:11 a Windows Terminal window opened
for another session's `wsl.exe` command, as its process chain shows. At 00:59:43 one opened with no
process chain, just after the daemon gate's second part ended. Nothing in it names this package's
temporary directories, and the same tests ran in the gate with no window logged.

Not verified: nothing was run on Linux or macOS. No supervisor was started by a real logon task or
by WMI. The opt-in WMI case was written but not run. No task was registered. The fixture release
copies `node.exe` and wraps the runtime fixture's supervisor and daemon, rather than coming from a
built archive.

Manual steps left: on a real Windows install, register the logon task, log off and on, and see the
supervisor start the daemon. Run the opt-in WMI case with the window watcher on. Run
`--start-daemon` from an installed archive's helper with the task marker. S4-9 installs and
registers this for real, and S4-11 brings the removal actions.

#### S4-8 review fixes

An independent review of `a22bef63..3c207816` reported four findings. All four held and are fixed
with tests that fail on the code before them. There is no wire change.

- A task start whose outcome was unknown was read as not run, so WMI and then a detached child could
  start a second supervisor beside the task's. The task scripts in `windows-tasks.ts` now report
  `invoked` (set just before `Start-ScheduledTask`) and `runRefused` (a new `LastRunTime` whose
  result is 0x800710E0 or 0x800704DD). `startWindowsSupervisor` moves on to WMI only when the task
  was never started (absent, disabled, another account's or another programme's, or a read before
  the start failed) or its run was refused. A started task still Ready, Queued or Running at the
  deadline, or a read after the start that threw, raises `uncertain` with no other start. The mark
  is `runRefused` rather than `refused`, which `SupervisorTaskRegistration` already uses for its
  own refusal reasons.
- An exception from the WMI call was read as a refusal. `createWindowsProcess` now throws
  `WindowsProcessCreateError`, whose `refused` is true only for a positive `Win32_Process.Create`
  return value with no exception reported. Only that moves on to a detached child. An exception
  (code -1 with its message), a bare error, or PowerShell reporting nothing raises `uncertain`. The
  test seam's WMI refusal now answers like Win32_Process.Create's own refusal.
- The host pipe probe had no bound, so `--start-daemon` could wait forever on a pipe whose
  instances are all busy while it held every claim and the install lock. `hostPipeServed` now
  gives up after 3 s and counts that as served, so startup refuses. A timeout is never read as
  absence, and only ENOENT is.
- A supervisor that came up between the observation and the start (its logon task or a user) was
  reported as a completed start without its daemon being checked. `startSelectedWindowsDaemon` now
  refuses with "A supervisor appeared during startup; inspect and retry" and sends it no
  `start-daemon`.

Tests: `shared/test/platform/windows-supervisor-start.test.ts` adds the definite and uncertain task
outcomes and the thrown and unmarked WMI failures (22 cases). `shared/test/platform/windows-tasks.test.ts`
adds the `WindowsProcessCreateError` marking, the start marks and their order in both scripts, and
checks `invoked` and `runRefused` in the real PowerShell runs of the scripts against fake cmdlets.
`daemon/test/host/startup/windows.test.ts` adds the appearing supervisor and the probe's ENOENT
reading and timeout with an injected socket and fake timers (9 cases). `SPEC.md` and
`docs/windows.md` now state the definite non-run rule, the bounded probe and the appearing-supervisor
refusal.

Gates run on Windows: typecheck and lint pass. The shared tests pass (61 files, 547 passed, 16
skipped). The daemon gate passed in three parts at the first run: 115 files and 866 passed, 115
files and 1012 passed, 115 files and 831 passed. `pty/windows-pty-teardown` and
`host/startup/start-daemon-windows` passed together (26 passed, the opt-in WMI case skipped). The
CLI list passed in two parts (25 files and 225 tests, 24 files and 211 tests) and the connector list
passed (10 files, 52 tests). No build was needed. No test process was left running, and the window
watcher logged no window during this work.

Not verified: nothing was run on Linux or macOS. No real task, WMI start or busy host pipe was
exercised: the task start marks were checked only through the scripts' runs against fake cmdlets.

### S4-9 Local Windows installer and the stable interpreter

Built on `e3d8f91e` as two code commits. `17cf855a` adds the stable interpreter on the daemon side
and `73adef91` the installer in the CLI. There is no wire change. The application protocol stays
28.72 and the runtime protocol 1.3. The download, verify, extract, smoke and PE logic comes from the
fork's `windows-install.ts` (`1dea67c4`, `8903cfe4`, `d7ea5057`), and the rule that leaves a daemon
another launcher started from `cf6b8db3`, `84a20af1` and `9d9c520a`. They were rebuilt on the stage
4 lock, generations, receipt and junction selectors.

- CLI: `installation/windows/install.ts` runs `puddle install daemon[@version]` in process on a
  Windows machine. It checks the removal fence, a fork-era home and the marker before the install
  lock and again under it. It refuses a fork-era logon task outside the test seam. It stages the
  release zip and `SHA256SUMS`, or a `--tarball` zip with its optional `.sha256`, under
  `cache\install`. It extracts with System32 `tar.exe` using ASCII paths relative to the home. It
  checks `bin\node.exe`'s PE machine and moves the tree to a fresh `bin\versions\<V>~<generation>`.
  It smoke-tests `puddled` (and `puddler` when the home has no runtime yet) hidden with that tree's
  own `node.exe`. It writes the receipt, publishes `runtime-current` only when absent, then
  `current`, registers the logon task and writes the marker last.
- A generation that no selector names is removed when the install fails. A selected generation of
  the same release whose smoke passes is reused, unless forced. A running daemon of the requested
  release is left running. One of another release refuses the install before any write.
- `installation/windows/pipes.ts` probes the home's host pipe with a challenge. A wrong or
  unparsable proof rotates the nonce under the lock. A pipe that stays silent refuses the install.
- After the lock is released the daemon is started once through the selected release's
  `host-update.mjs --start-daemon`. Its proof is awaited and the start is never repeated.
- `host/windows/ops.ts` adds `windowsOps(transport)`. It is null for every POSIX transport. A local
  Windows transport gets the in-process operations, and a Windows SSH host is refused until S4-14.
  `Transport` gains an optional `hostPlatform`. Guards come before the POSIX lines in
  `bootstrap.ts`, `host/presence.ts`, `host/start.ts`, `host/helper.ts` and `cli/manage.ts`.
  `releases.ts` names Windows zips. `component-versions.ts` reads Windows selectors through
  `readSelector`.
- Refused on a Windows machine with fixed messages: `puddle upgrade daemon` and `runtime` (S4-12), a
  runtime-only install, a URL `--tarball`, staged updates and `runHostInstaller`. A bare
  `puddle upgrade` still skips the host components there.
- Daemon: `agents/stable-node.ts` returns `<home>\bin\current\bin\node.exe` on win32 when the
  writer's canonical `node.exe` is `<home>\bin\versions\<generation>\bin\node.exe` and the home's
  `bin\current` selects a release with a `node.exe`. Otherwise it returns `execPath`. The managed
  and Claude hook writers, the status line, `refreshClaudeTurnHooks` and the code run wrapper use
  it as their default.

Tests:

- `cli/test/installation/windows-installer-units.test.ts`, every OS (16 cases): `windowsOps` null
  for POSIX transports, archive names, ASCII tar arguments, the PE check, the smoke line, local
  `.sha256` checks and downloads with an injected fetch.
- `cli/test/installation/windows-installer.test.ts`, Windows only because the lock and junctions
  exist only there (21 cases and 1 opt-in). Fixture zips are built with System32 `tar.exe` in
  temporary homes, with the `session` seam and a PowerShell runner that throws. It covers a fresh
  install, `.sha256` checks, a local HTTP server with a wrong checksum, reuse and a forced
  reinstall, a held lock, an interruption at each publication step repaired by the next install, a
  selector change left half done, a fork-era home, the removal fence, a squatter pipe rotated away,
  a silent holder, a running daemon of the same and of another release, one start and its timeout,
  another machine's build and a wrong runtime in the manifest. One case runs the real `node.exe`
  smoke. The opt-in case installs the S4-6 zip named by `PUDDLE_TEST_WINDOWS_ZIP`.
- `daemon/test/agents/stable-node.test.ts` (6 cases): the path match on every OS, and on Windows a
  temporary home with a junction, an absent selector and a release with no `node.exe`.
- `daemon/test/agents/windows-hook-commands.test.ts` now runs its real block twice: once with a
  copied Node as in stage 3 and once with the installed junction path. Both pass through cmd.exe,
  Windows PowerShell and Git Bash.
- `cli/test/cli/manage-upgrade-windows.test.ts` adds the `upgrade daemon` and `runtime` refusals.
  `cli/test/transport/local.test.ts` replaced its S4-1 case that expected the installed-version read
  to refuse on Windows. It now reads a temporary home natively and checks that nothing is spawned.
- The two CLI files joined the CLI list (51 files). The daemon file joined the daemon gate and its
  mirror (346 files).

Gates run on Windows: typecheck, lint and build pass. The shared tests pass (61 files, 547 passed,
16 skipped). The daemon gate passed in three parts: 116 files and 883 passed, then 115 files and
1015 passed. The third part failed twice under load from another session's WSL work. The first run
failed in `huddle/triggers/custom/worker` (a 60 s timeout). The second failed there and in
`huddle/triggers/git/reconcile` and `runtime/windows-daemon` (a 409 `runtime_stop_unconfirmed`).
The three passed alone (11 passed, 1 skipped), and the third part then passed (115 files, 831
passed). The CLI list's first part first failed in `cli/manage-upgrade-windows`, because a bare
upgrade read the home through the new seam. After the fix both parts passed (26 files and 262
passed, then 25 files and 213 passed, the second after `transport/local` was updated). The
connector list passed (10 files, 52 tests). `component-versions.test.ts` is not in the CLI list and
fails two cases on Windows before and after this package, because its fixture makes a POSIX
symlink. No test process was left running, and the window watcher logged no window during this
work.

Not verified: nothing was run on Linux or macOS. No logon task was registered and no daemon was
started by the installer for real: the start went through an injected seam. Nothing was downloaded
from a real release. The opt-in S4-6 zip case was not run, since no zip was built for it.

Manual steps left: build the S4-6 zip and run the opt-in case with `PUDDLE_TEST_WINDOWS_ZIP`. On a
real Windows account, with the window watcher on, run `puddle install daemon --tarball <zip>`,
then check the logon task, the junctions and that the daemon starts with no window. Log off and on
and see the task start it again. Check that a Claude session's hooks name `bin\current\bin\node.exe`.

#### S4-9 review fixes

An independent review of `e3d8f91e..2aea7e7a` reported six findings. All six held and are fixed
with tests that fail on the code before them (11 cases, all failing with the source of `2aea7e7a`).
There is no wire change; the application protocol stays 28.72 and the runtime protocol 1.3.

- A daemon release whose manifest keeps an older runtime (a format 2 release that skipped its
  runtime) could not be installed on Windows: the installer refused with "Install runtime ... before
  bootstrapping this daemon", and installing the runtime alone is refused there. When
  `runtime-current` is absent and the daemon archive's own manifest names another runtime, the
  installer now reuses a selected generation of that release whose `puddler` smoke passes, or
  downloads that release's own zip and `SHA256SUMS` under the same lock into a fresh generation. That
  generation's manifest must publish the runtime, its `puddler` is smoke-tested and its receipt names
  the `runtime` component. It becomes `runtime-current` before `current`. A local `--tarball` holds
  only its own release, so it is refused with "puddled V runs new sessions on runtime R, which a local
  archive of V does not contain" and the hint to install without `--tarball`. The new generations are
  removed when the install fails. The manifest comes from the archive rather than through
  `componentReleaseAt`, since host archives embed it.
- `puddle install daemon` reported "already installed" after an install cut short after `current`,
  so the task, the marker and the start were never repaired. `runWindowsInstall` now takes that
  shortcut only when the supervision marker is a regular file holding `task` or `detached`
  (`WindowsHostOps.installationComplete`). Otherwise it calls the installer with the installed
  release, which reuses the selected generation, registers the task, writes the marker and starts the
  daemon. The installer now checks reuse before downloading anything, so this repair needs no release
  source. Checking the task itself is left to the marker, which is written only after registration.
- `probeHostPipe` took the proof only from a reply that passed the strict `controlResponseSchema`, so
  a daemon of the home from another build was classed `foreign` and the nonce rotated away from it.
  The proof is now read from the raw reply object. A reply with the home's proof is `proven` whatever
  its other fields.
- The installer probed again after releasing the install lock and could rotate the nonce there.
  `inspectRunning` now takes `rotate`, and only the call under the lock may rotate. A foreign holder
  found after the lock is released refuses the start ("a programme that is not this home's daemon or
  supervisor holds one of its pipes") and the installation stands.
- A `--tarball` with a non-ASCII file name was refused by the tar.exe path check. The staged copy is
  now always `archive.zip`. The user's file name still finds its `.sha256` entry.
- A release download had no bound while it held the install lock. It now has a 30 minute overall
  bound and a 60 s idle bound that restarts on each chunk, both passed as an `AbortSignal` to the
  two fetches and the body pipeline. Expiry reports `download abandoned: ...` through
  `downloadFailure`.

Tests: `cli/test/installation/windows-installer-units.test.ts` adds the ASCII staging name and the
idle and overall download bounds with a short injected bound (19 cases). `windows-installer.test.ts`
replaces the old manifest refusal with the local-zip refusal and a download of both releases from a
loopback server, and adds the non-ASCII zip name, the repair after `current` with no source, a
reply carrying the proof and an unknown field, and the post-lock foreign holder (26 cases and 1
opt-in). Its fixtures moved to `cli/test/helpers/windows-archive.ts`. The new
`cli/test/cli/manage-install-windows.test.ts` (Windows only, 2 cases) runs `runInstall` through
`windowsOps` and the real installer in a temporary home with only the installer's seams added. It
covers the older runtime installed first and the repair of an install cut short after `current`. It
joined the CLI list (52 files). `SPEC.md`, `docs/windows.md` and the changelog line describe the new
behaviour.

Gates run on Windows: typecheck, lint and build pass. The shared tests pass (61 files, 547 passed,
16 skipped). The daemon gate passed in three parts at the first run: 116 files and 883 passed, 115
files and 1015 passed, 115 files and 831 passed. The CLI list passed in two parts (26 files and
270 passed with 1 skipped, 26 files and 215 passed) and the connector list passed (10 files, 52
tests). No test process was left running. The window watcher, running since 16:05 on 2026-12-07,
logged no window during this work: its only entries after the first line are at 00:59 and 01:11,
from another session's WSL runs, before this work began.

Not verified: nothing was run on Linux or macOS. No real release was downloaded: the two-release
install used a loopback server. No logon task was registered and no daemon was started for real.

### Re-checks of S4-7, S4-8 and S4-9 (2026-12-08)

Run after the three packages and all their review fixes, on the finished tip `b4eda040`.

Windows, on this machine at `b4eda040`:

- The daemon gate list and its mirror are identical and sorted (346 files).
- Typecheck, lint and build pass.
- The shared tests pass (61 files, 547 tests passed, 16 skipped).
- Daemon gate part one had one failing file of 116 (882 tests passed, 40 skipped).
  `runtime/execution/agent.test.ts` timed out at 60 seconds in "stops a colliding incoming runtime
  while the existing conversation keeps running". This is the same case that timed out once in an
  earlier batch and is still not explained. The three packages changed nothing under
  `runtime/execution`. The file then passed alone three times (6 of 6 each).
- Daemon gate parts two and three passed at their first run: 115 files and 1015 tests, 115 files
  and 831 tests.
- `windows-pty-teardown.test.ts` passed alone (24 of 24).
- The four script self-tests pass (29 cases).
- The CLI list passed in two parts (52 files, 270 tests with 1 skipped and 215 tests). The connector
  list passed (10 files, 52 tests). The CLI e2e list is empty, so nothing ran for it.
- No scheduled task whose name or action names Puddle exists on this machine after the runs, and
  no Puddle process was left running.
- The window watcher started at 16:05 on 2026-12-07 wrote no line during these runs. Its log holds
  two earlier entries, at 00:59:43 and 01:11:22 on 2026-12-08, each a Windows Terminal window titled
  "Windows PowerShell" started with `-Embedding` and with no process chain of its own. The entries
  of the packages above call them another session's WSL runs. That is not established. The list of
  recent processes beside the second entry names a WSL test command, but the same kind of command
  ran many times before and since with no window logged, and the title is the one a PowerShell
  window opened from the Start menu carries. They are most likely the owner's own windows. No test
  is named in either entry.

Linux, Ubuntu 24.04 under WSL2, at `b4eda040`, run by the build's Linux check: install, typecheck,
lint and build pass. The whole suite in five shards gave 7 failing files of 865 (821 passed, 38
skipped) and 7 failing tests (6168 passed, 372 skipped). All are in the recorded baseline or its
timing classes: `web test/ports/forward-link`, `huddle/authoring/executable`,
`updates/continuity/legacy-transition`, `runtime/lifecycle/agent-launch`, and
`huddle/controller/removal` and `huddle/controller/adoption` on `database is locked` in the host
ledger. The fifth shard passed whole. The run at `a22bef63` failed only in baseline files and
timing classes. The run at `e3d8f91e` also failed once in `huddle/operations/two-agents.test.ts`
under load (outcome `failed` where `completed` was expected), which then passed alone six times of
six on that tip and six of six on the tip before it.

The script tests pass under `node --test` on Linux at `b4eda040` (29 of 29).

Seen once by the build agents under load and not seen here: `pty/conpty-helper.test.ts` ("The
process table query timed out after 8000 ms", two cases), `huddle/triggers/custom/worker.test.ts`
(60 second timeout), `huddle/triggers/git/reconcile.test.ts` (one event expected, none seen) and
`runtime/windows-daemon.test.ts` (409 `runtime_stop_unconfirmed`). Each passed alone. Another
session was running tests in WSL on the same machine at the time.

Not covered: no real logon task was registered and nothing was started by Task Scheduler or through
real WMI. No daemon was installed or started for real on this account: the installer's start went
through an injected seam and the fixture release wraps the test supervisor and daemon. No release
was downloaded from the network and no Windows archive was built, so the opt-in zip case did not
run. The manual steps of S4-9 remain: a real `puddle install daemon --tarball <zip>` on a Windows
account with the watcher on, the logon task, the junctions, a log off and log on, and a Claude
session whose hooks name `bin\current\bin\node.exe`. Nothing was run on macOS.

### S4-10 `puddle launch` on this machine end to end

Built at `9570780e` and `4dcfc47b`. `puddle kill` and `refresh` on a Windows client ask the
frontend to stop over its proven launcher pipe. After 10 seconds they force only a process that the
process table proves is the recorded one, by pid and a creation time no later than the record's
start. When the table cannot be read, an origin that echoes the recorded nonce is the proof. A live
pid that cannot be proven is refused and its record kept. POSIX keeps SIGTERM, then SIGKILL. A
Windows client makes its home private before the first record or log, and a detached launch to an
SSH target first checks that ssh needs no prompt. `puddle logs` reads `logs\supervisor.log` and
`logs\puddled.out.log` in process, continuing from their `.1` copies, and follows by polling. A
launch that finds an older Windows daemon refuses it before the upgrade prompt, and the library's
`upgradeDaemon` refuses Windows hosts. A host pipe that answers with a wrong proof has the home's
pipes renamed away under the install lock. A silent holder never does. Remote access reports not
configured on Windows hosts and refuses changes. Frontend host update requests answer `unsupported`
there. `kill` and `refresh` never stop the daemon, on any OS.

Run on this Windows 11 machine (x64, Node 24.14.1):

- `pnpm typecheck`, `pnpm lint` and `pnpm build` pass. The shared project passed (547 tests, 16
  skipped).
- The daemon list passed in three parts: 883 tests with 40 skipped, 1015 with 14 skipped, and 831
  with 48 skipped.
- The CLI list, now 56 files, passed in two parts: 256 tests with 2 skipped, and 256. The first run
  of the second part failed 10 cases of `installation/daemon-upgrade.test.ts`. Those cases model a
  POSIX host's upgrade through this machine's transport, which the new refusal now stops on
  Windows. The test now gives that transport a POSIX platform on Windows only. The connector list
  passed (52 tests).
- The new e2e, `e2e/windows-local.test.ts`, passed three times. It installs a development zip built
  with `--development-node` into a temporary home through the session supervision seam. It then
  runs a foreground launch, list, a graceful kill, a second launch that reuses the daemon, a
  background launch, refresh, logs and status, and a terminal owner that survives a daemon stop and
  start. No process of the scratch home was left after any run. The window watcher log still holds
  only its first line.

Not verified: nothing ran on Linux or macOS for this entry. No real logon task, WMI start, browser
or SSH target was used. The e2e uses the session supervision seam and a development archive, not a
published zip.

Manual steps left: run `puddle launch` from a plain console on a real installed home with the
watcher on, then `puddle list`, `kill`, `refresh` and `logs --follow`. Close the console of a
foreground launch and confirm the frontend stops cleanly. Start an older Windows daemon and confirm
the launch refuses it without a prompt.

#### S4-10 review fixes

An independent review of `641f77f7..5f993312` reported four findings. All four held and are fixed:

- `2e02974a`: `puddle logs` on a Windows host decoded each 64 KiB chunk of its backwards tail
  separately, so a multibyte character across a chunk boundary printed as U+FFFD. The chunks are
  now joined as bytes and decoded once. `--follow` lost the bytes a log gained between its last
  poll and the supervisor's rename to `<file>.1`, and missed a rotation whose new file was already
  as long as the old offset. It now tells a rotation by the file's identity (`dev:ino`) as well as
  by shrinking, prints the rest of the matching `<file>.1` first, and starts the new file with a
  fresh decoder. Both new cases in `test/logs/windows-logs.test.ts` fail before the fix.
- `957fcb19`: `puddle kill --all` stopped at the first Windows frontend it could not prove and left
  the rest running. `killFrontends` in `cli/detach.ts` now warns each refusal with its hint, stops
  the others and fails at the end naming the refused targets. A single refusal keeps its own
  message. `manage.ts` and `manage-host-removal.ts` stop one record each and were unchanged. Two
  cases in `test/cli/terminate.test.ts` cover it.
- `405bc73e`: the e2e now also kills the daemon with `process.kill` (TerminateProcess) after the
  graceful stop and start. It waits for the supervisor to log `restarting puddled in 1 s` and
  report a new running daemon pid, then checks that the terminal owner's pid is still alive, the supervisor
  still lists that runtime running with the same pid and the session returns to `running` through
  the restarted daemon. Teardown now asks Task Scheduler, read only through `Get-ScheduledTask`
  under a hidden `powershell.exe`, for the home's `supervisorTaskName` and requires none.

Run on this Windows 11 machine after the fixes: `pnpm typecheck`, `pnpm lint` and `pnpm build`
pass. The shared project passed (547 tests, 16 skipped). The daemon list passed in three parts (883
tests with 40 skipped, 1015 with 14 skipped, 831 with 48 skipped). The CLI list passed in two parts
(258 tests with 2 skipped, and 258), the connector list passed (52 tests), and the e2e passed three
times of three, about 53 seconds each. No process naming a scratch directory was left after any
run, and the window watcher log still holds only its first line. Nothing ran on Linux or macOS.

### S4-11 Removal on Windows hosts (coordinated, without purge), release collection held

Built at `925e3ffa` and `003c13bb`. `puddle remove daemon` on a local Windows home now runs
upstream's coordinated removal through the pinned helper. The record holds one service: the
resident supervisor, with its supervision (`task` or `detached`). The review exports the logon task
through PowerShell and checks that it is this user's and runs exactly the home's one action. It
also records the supervisor's pid and creation time. Stopping sends `stop-connector` then
`stop-daemon`. The supervisor stays resident, so `--stop-runtimes` stops reviewed owners through
`stop-runtime`. Unregistration sends the supervisor's `shutdown` once, so retained owners run on.
It then deletes the task only while its owner, action and exported XML are unchanged, and requires
Task Scheduler to report it absent. A `detached` home's task step is a verified no-op. Restoration
re-registers the recorded XML without replacing a task of the name. `puddle install daemon` then
starts the daemon once. Removal records must be owned by the user with no other principal granted
access. `--purge` and the legacy deletion are refused on Windows. The supervisor refuses a daemon
start under a removal fence. Release collection is not scheduled on Windows, and the daemon logs
how many release trees it keeps. The worktree sweep reads a Windows home natively with git.exe from
`Path` only, carried from fork `0c3b6a80`.

Run on this Windows 11 machine (x64, Node 24.14.1):

- `pnpm typecheck`, `pnpm lint` and `pnpm build` pass. The shared project passed (547 tests, 16
  skipped).
- The daemon list, now 348 files, passed in three parts: 883 tests with 40 skipped, 1017 with 14
  skipped, and 842 with 48 skipped. In the first full run, `runtime/execution/agent.test.ts` timed
  out once after 60 s in "stops a colliding incoming runtime". It passed three times of three alone,
  and the whole list passed again later. `pty/windows-pty-teardown.test.ts` passed alone (24 of
  24).
- New `host/removal/windows/service.test.ts` runs on every OS with a fake PowerShell runner and a
  fake supervisor. It covers the recorded XML bytes, refusal of another principal or action,
  positive absence, a lost deletion that is only observed, exact XML restoration, refusal over an
  existing task, cancellation of an unattempted plan and recovery for an attempted one.
  `guard-windows.test.ts` calibrates the record check on real ACLs in a temporary home.
- The CLI list, now 57 files, passed in two parts: 290 tests with 2 skipped, and 231. The first run
  of the second part failed one case of `cli/manage-install-windows.test.ts`: a home cut short
  mid-install had no usable helper for the restoration check. The install now asks for restoration
  only when a removal record exists. The connector list passed (52 tests).
- The e2e list, now `windows-local.test.ts` and `windows-removal.test.ts`, passed. The new e2e
  installs a development zip in a temporary home through the session supervision seam and starts a
  terminal owner. `remove daemon --yes` keeps the owner running and ends the supervisor.
  `install daemon` restores the home and the new daemon adopts the owner. `remove daemon --yes
--stop-runtimes` stops it, and `--purge` is refused. No process of the scratch homes was left and
  no task of the home's name existed after either run. The window watcher log still holds only its
  first line.

Not verified: nothing ran on Linux or macOS for this entry. No real scheduled task was exported,
unregistered or registered. Every Task Scheduler call in tests went through the fake runner, and
the e2e home is `detached`. The test that a profile's default ACL passes the record check found
that a bare folder under this profile's temporary folder grants another local account access, so
only a home with the protected DACL that installation gives it passes.

Manual steps left: on a real installed home with a logon task and the watcher on, run `puddle remove
daemon`, check that the task is gone in Task Scheduler and the owners keep running, then run `puddle
install daemon` and check that the task is back with its recorded settings and the daemon adopts
the owners. Repeat with `--stop-runtimes`. Interrupt a removal between its shutdown and its
deletion and confirm a second `puddle remove daemon` only observes.

#### S4-11 review fixes

An independent review of `cc6da4b1..63ef3e86` reported four findings. All four held and are fixed:

- `98a6e028`: the removal guard checked the record directory only when `installation` existed. A
  Windows install never creates it, so a first removal wrote its records and stopped the daemon
  without the check, and every later step then refused. With no `installation`, the guard now
  checks the home's own owner and DACL (not its contents), which the records will inherit. A home
  whose protection failed refuses before anything is recorded or stopped. The new case in
  `guard-windows.test.ts` fails before the fix.
- `98a6e028`: the exported task bound is now 16 KiB, so its base64 form (21,848 characters) always
  fits the one environment variable, at most 32,767 characters, that carries it to the unregister
  and register scripts. A larger task is refused at review, before any record is written. The new
  case in `service.test.ts` fails before the fix.
- `6213adb3`: `puddle install daemon` on Windows asked the helper only while `services.json`
  existed, and restoration renames that file on hand-off, so a daemon start lost after restoration
  was never retried. It now also asks while `restore.json` exists, which reaches the authority
  probe and single start, as on POSIX. A home cut short mid-install has neither record.
- `6213adb3`: on a Windows home without persistent markers, `puddle remove daemon` probed
  authority, asked for consent, could sweep worktrees and stopped the frontend before it refused.
  It now refuses at the top of `removeDaemonCmd`, before any of those steps. `removeDaemon` still
  refuses as a backstop. New `test/installation/host/remove-daemon-windows.test.ts` (added to the
  CLI list) covers both CLI fixes, and its refusal cases fail before the fix. The Windows worktree
  sweep now runs on no Windows path, because coordinated removal refuses `--purge` there. It is
  kept and tested for Windows purge, which is a later decision with no package. A dated note
  under the plan's Deviations records this.

Run on this Windows 11 machine after the fixes: `pnpm typecheck`, `pnpm lint` and `pnpm build`
pass. The shared project passed (547 tests, 16 skipped). The daemon list passed in three parts
(883 tests with 40 skipped, 1018 with 14 skipped, 843 with 48 skipped). The CLI list, now 58
files, passed in two parts (263 tests with 2 skipped, and 263). The connector list passed (52
tests). Both e2e files, `windows-local.test.ts` and `windows-removal.test.ts`, passed. No process
naming a scratch directory was left after any run, and the window watcher log still holds only
its first line. Nothing ran on Linux or macOS. No real task was exported, deleted or registered.

### S4-12 Updates on Windows hosts: refusals and a quiescent stopped-host upgrade

Built at `89dfe3d9` and `be53296a`. `puddle upgrade daemon[@version]` on a local Windows home now
takes `windowsOps.quiescentUpgrade`. The host platform chooses it before any coordinator call, never
as a fallback. An installed daemon that is not running is started once and must prove its pipe. The
upgrade then requires a proven host pipe, authenticated inspection with no live session, a
supervisor whose `runtimes` lists no owner starting, running or stopping, a supervised daemon and
no removal fence, `updates\operations.json` or `installation\removal\restore.json`. Under the
install lock it stages the new generation with its receipt and smoke test. It checks the release's
`database_schema_version` against the home's schema, read from the SQLite header and WAL without
opening the database. It sends `stop-daemon` once and waits for the pipe to close. It rechecks the
generation, the owners and the exact schema, then selects the runtime and the daemon. It releases
the lock and starts the daemon once through the pinned `--start-daemon`, which must answer the new
release. An uncertain stop or start is not repeated. A refusal after the stop starts the unchanged
daemon once. The old generation is kept, and `docs/windows.md` describes the manual return to it.
`puddle upgrade runtime`, `puddle install runtime`, managed host component updates and `puddle
updates --continue`, `--recover` and `--cancel` refuse a Windows host before any contact. `puddle
updates` says managed updates are unavailable. An approved launch upgrade now takes the same path,
and a bare `puddle upgrade` reads the local Windows home. No wire change.

Run on this Windows 11 machine (x64, Node 24.14.1):

- `pnpm typecheck`, `pnpm lint` and `pnpm build` pass. The shared project passed (547 tests, 16
  skipped).
- The daemon list passed in three parts: 883 tests with 40 skipped, 1018 with 14 skipped, and 843
  with 48 skipped.
- The CLI list, now 62 files, passed in two parts: 284 tests with 2 skipped, and 300. Its new files
  are `windows-upgrade.test.ts` (the decision table on every OS: live sessions and owners, records,
  refused and uncertain stops, an uncertain start not retried, the schema ceiling before and after
  the stop), `windows-upgrade-routing.test.ts` (every OS: the Windows choice comes before any
  inspection, a POSIX coordinator failure never reaches bootstrap, and every managed entry point
  refuses), `sqlite-schema.test.ts` (every OS, on databases built by the daemon's `openDatabase`)
  and `windows-upgrade-home.test.ts` (Windows only: the real lock and junctions in temporary homes
  with a fake supervisor and pipe). S4-1's upgrade snapshot is unchanged.
- The connector list passed (52 tests).
- The e2e list, now with `windows-upgrade.test.ts`, passed. The new e2e installs development zip
  0.5.11 in a temporary home and starts a terminal owner. The upgrade to development zip 0.5.12 is
  refused and nothing changes. After the owner ends, the upgrade selects 0.5.12 and keeps 0.5.11,
  `/api/version` answers 0.5.12 and a new owner runs from the new runtime generation. It passed three
  times, in about 75 s each. No process naming a scratch directory was left, and the window watcher
  log still holds only its first line.

Not verified: nothing ran on Linux or macOS for this entry. No real scheduled task was involved,
since the e2e home is `detached`. No release was downloaded: both zips are local development builds,
and an `http` archive is refused. `packages/cli/test/installation/upgrade.test.ts` still fails five
cases on Windows with a real `LocalTransport`. They failed before S4-12 and the file is not in the
Windows list. The manual return to a retained generation was not exercised.

Manual steps left: on a real installed home with a logon task and the watcher on, run `puddle
upgrade daemon@<newer>` with a session open and check the refusal, then with no sessions and check
that the task still starts the new daemon at the next logon. Approve an upgrade from `puddle launch`
against an older daemon. Follow `docs/windows.md` to return to the kept generation and check that
the old daemon starts.

#### S4-12 review fixes

An independent review of `3cea4542..60b9a023` reported four findings. All four held and are fixed
in `bd5ff4cd`:

- A selection that failed part way (the runtime junction moved and the daemon's did not, or a
  rename failed after its `rmdir`) was treated as a refusal before selection: the new generations
  were discarded and the "unchanged" daemon was started again through whatever `bin\current` then
  named. The upgrade now marks the selection as in progress. If it does not finish, nothing is
  discarded or started, and it refuses as `upgrade_failed` naming the generations and asking for
  `bin\current` and `bin\runtime-current` to be inspected. `selectedBy` now keeps a tree whenever a
  selector reads as anything but a settled `absent` or `invalid` (for example `unavailable` or
  `legacy`), which also makes the S4-9 installer's cleanup keep it. New cases in
  `windows-upgrade.test.ts` (every OS) and `windows-upgrade-home.test.ts` (Windows, a legacy
  selector) fail before the fix.
- `steps.lock()` kept the permanent install lock when its fence recheck refused, and the
  orchestrator took it outside its `try`. Both are fixed: the step releases what it took, and the
  orchestrator's catch covers the lock. New cases in both files fail before the fix (the home case
  reacquires the lock with one attempt).
- `start()` read the daemon selector synchronously, so an unreadable selector threw past the
  single start's handling and replaced the refusal. It is now async and rejects instead. The new
  home case fails before the fix.
- `docs/windows.md` described a manual return through a `stop-daemon` no command sends and a
  junction change outside the install lock. It now names `puddle upgrade daemon@<earlier version>`,
  which stages that release afresh under the same quiescent stop, select and start, refused once
  the schema is beyond its ceiling, and says not to move the junctions by hand. A dated note under
  the plan's Deviations records this.

Run on this Windows 11 machine after the fixes: `pnpm typecheck`, `pnpm lint` and `pnpm build`
pass. The shared project passed (547 tests, 16 skipped). The daemon list passed in three parts
(883 tests with 40 skipped, 1018 with 14 skipped, 843 with 48 skipped). The CLI list (62 files)
passed in two parts (287 tests with 2 skipped, and 302). The connector list passed (52 tests). The
three e2e files passed. No process naming a scratch directory was left, and the window watcher log
still holds only its first line. Nothing ran on Linux or macOS; a partial selection on a real
home was exercised only through the injected steps.

### Re-checks of S4-10, S4-11 and S4-12 (2026-12-08)

Run after the three packages and all their review fixes, on the finished tip `b6bcb71d`.

Windows, on this machine at `b6bcb71d`:

- The daemon gate list and its mirror are identical and sorted (348 files).
- Typecheck, lint and build pass.
- The shared tests pass (61 files, 547 tests passed, 16 skipped).
- The daemon gate passed in three parts at its first run: 116 files and 883 tests (40 skipped), 116
  files and 1018 tests (14 skipped), 116 files and 843 tests (48 skipped).
- `windows-pty-teardown.test.ts` passed alone (24 of 24).
- The four script self-tests pass (29 cases).
- The CLI list passed in two parts (62 files, 287 tests with 2 skipped and 302 tests). The connector
  list passed (10 files, 52 tests).
- The CLI e2e list has three files now. Each was run alone with its own config
  (`vitest.e2e.config.ts`, from `packages/cli`) and passed: `windows-local` in 52 s,
  `windows-removal` in 73 s and `windows-upgrade` in 42 s. Each uses a temporary home and profile
  with an environment built from nothing, and the session supervision seam, so no logon task is
  registered.
- No scheduled task whose name or action names Puddle exists on this machine after the runs, and
  no Puddle or test process was left running.
- The window watcher started at 07:08 on 2026-12-08 wrote no line during the build or these runs.

Linux, Ubuntu 24.04 under WSL2, run by the build's Linux check after each package: install,
typecheck, lint and build pass each time. The whole suite in five shards failed only in files of
the recorded baseline or its timing classes. After S4-10: 5 failing files of 869 and 6 failing
tests (6195 passed). After S4-11: 4 failing files of 873 and 5 failing tests (6217 passed). After
S4-12, at `b6bcb71d`: 9 failing files of 877 and 10 failing tests (6727 passed). The files there
were `web test/ports/forward-link`, `huddle/authoring/executable`,
`updates/continuity/legacy-transition`, `runtime/lifecycle/terminal-launch`,
`runtime/lifecycle/agent-launch`, `huddle/operations/spawns/feedback`, and
`huddle/controller/updates`, `removal` and `adoption`, the last three on `database is locked` in
the host ledger (`runtime/resources/host/ledger.ts`), which no package of this batch touches.
`huddle/controller/updates` passed alone 4 times of 6 on this tip and 4 of 6 on the tip before the
package. `removal` and `adoption` were then run alone together three times at `b6bcb71d`: they
passed twice and failed once, both on the same locked ledger.

The script tests pass under `node --test` on Linux at `b6bcb71d` (29 of 29).

Read by hand before the push: how a Windows frontend is stopped and proven to be the recorded one
(`cli/src/cli/detach.ts`, `registry.ts`), the three fixed Task Scheduler scripts
(`daemon/src/host/removal/windows/task.ts`), the upgrade orchestration
(`cli/src/lib/installation/windows/upgrade.ts`) and what the three e2e files start and stop.

Not covered: no real logon task was exported, deleted or registered, and nothing was started by
Task Scheduler. Every e2e home is supervised through the session seam. No published release was
downloaded: the archives were development zips built on this machine. The manual steps listed
under S4-10, S4-11 and S4-12 remain.

### K7 The supervisor and a host-session owner read their job at entry (2026-12-10)

- What was wrong: the first real launch on this machine outside the test harness (a development
  archive whose `bin\node.exe` is Node 24.14.1 with libuv 1.51.0, Windows 11 build 26300) logged,
  150 ms after the supervisor started, that it runs in a job that would end its owners. Its status
  answered `contained: true`, so `selectWindowsSupervisor` refused every session launch. The
  supervisor asked its `job` question together with `created()`, which starts the shared ConPTY
  helper as an ordinary child. The coordinator's probes (not run by this package) showed a node
  process outside every job reading `1 ok 0 0 0` before its first ordinary child and `1 unknown`
  after it: the process itself in a job, the detached helper in none. The cause is not
  established, nor whether Node 22.21.1 does the same. The supervisor read `unknown` as contained.
- The other readers. `runtime/lifecycle/process.ts` (`requireNoKillOnCloseJob`, a `host_session`
  owner's lifetime check) read the job inside `prepareRuntimeLifetime`, after the boot read, which
  runs `reg.exe` as an ordinary child: on a host where the above holds, every `host_session` owner
  (a Windows home with no supervisor) would refuse to start. Fixed the same way. The daemon's
  detached dispatch (`dispatchDetachedRuntime`) reads no job: it creates the owner through WMI.
  The daemon itself reads no job. `runtime/lifecycle/windows.ts` and
  `host/shutdown/windows/review.ts` only read the supervisor's reported `contained`, so they were
  wrong only while the supervisor was. The CLI reads neither.
- Built: `daemon/src/pty/entry-job.ts` holds one reading per process, taken at its entry and
  reused. A check that finds none taken gets unknown and fails closed, and never reads late.
  `supervision/windows/main.ts` takes it before it composes anything, and `WindowsSupervisor.run`
  settles `contained()` before it listens, asks `created()` or re-adopts, so the order holds in the
  class too. `runtime/index.ts` and the test fixture's owner entry (`runtime-provider-owner.ts`)
  take it before anything else for a Windows `host_session` launch (`takeOwnerEntryJob`), and
  `requireNoKillOnCloseJob` uses that reading by default. The meaning of `contained` is unchanged:
  a kill-on-close job, a job that will not say, a supervisor started as an ordinary libuv child of
  another node process (whose detached helper falls out of that job and answers unknown), and a
  helper that cannot start or answer all read contained. The comment above `inheritedJob` and
  docs/windows.md (decision 8) now say what was observed. No protocol change.
- Failing first, on Windows: the new supervisor ordering test failed with the order
  `listen, contained, created` where only `contained` was expected. `entry-job.test.ts` failed to
  import, then with the module present but `requireNoKillOnCloseJob` unchanged, its default read a
  job of its own (the stand-in reader answered no job, so the check passed with nothing taken).
- Ran on Windows (Node 24.14.1): `pty/entry-job` (4), `runtime/lifecycle/windows-lifetime` (11,
  including the real job host: an entry reading taken before an ordinary child still passes in a
  breakaway-ok job and still refuses in a kill-on-close one), `supervision/windows/supervisor` (8),
  `supervisor-v2` (6), `supervisor-windows` (4), `supervised-daemon-windows` and `owners` (26),
  `runtime/windows-daemon` (8 passed, 1 skipped, including the `host_session` owner through the real
  daemon, which failed with `runtime_launch_unconfirmed` until the fixture's owner entry took its
  reading too), `runtime/lifecycle/lifetime`, `windows-kind`, `windows-launch`, `launcher` and
  `runtime/daemon-adoption` (32 passed, 12 skipped), `pty/conpty-helper` and `conpty-helper-exe`
  (50), `pty/windows-pty-teardown` (24). After `pnpm build` and a rebuilt development archive, the
  e2e files `windows-local` (1) and `windows-shutdown` (1). `pnpm typecheck` and `pnpm lint` pass.
  `pty/entry-job.test.ts` joins the daemon gate (394 files).
- Ran on Linux (Ubuntu 24.04 under WSL2): the six changed or new unit files (58 passed, 3
  skipped), `runtime/lifecycle/launcher`, `runtime/daemon-adoption` and
  `runtime/lifecycle/terminal-launch` (13), typecheck and lint.
- Not tested: the healthy case. Every test here runs from a shell that is itself in a job, so none
  can show a supervisor started outside every job reading `ok 0 0 0`. Under the job host's
  breakaway-ok job a late read after an ordinary child also passed in a one-off run, so the job host
  does not reproduce the fault either. The coordinator checks the healthy case with a built archive
  on a scratch home: not done by this package. Not run: macOS, the Windows removal and upgrade e2e
  files, the whole suite, and Node 22.21.1.

#### K7 review fixes

- Finding: nothing tested that `main.ts` takes the entry reading before its own composition can
  start a child. The class-level test covers `WindowsSupervisor.run` only. Real. Moving the early
  take below the composition, or adding a spawning step above it, would bring the field failure
  back with no test failing.
- Built: `supervision/windows/main.test.ts` runs `runWindowsSupervisor` with stand-ins for every
  collaborator (the job reader, the shared helper, the pipe, the log, the owners, the services and
  the supervisor class) that record when they are used. It holds the reading pending and requires
  that nothing else is used until it settles, then that `contained` answers that one reading (not
  contained, outside every job) and never reads again. It runs on every OS and starts no process.
  `contained` in `main.ts` now calls `takeEntryJob()`, which returns the reading already taken,
  so a moved take still reads first in `run()` rather than answering null and refusing every
  session. No behaviour change on the current order.
- Checked against a mutation, on Windows: with the take moved below `sharedConptyJobs()` the test
  failed with the order `mkdir logs, open log, shared helper, read job`. Restored before the commit.
- Ran on Windows (Node 24.14.1): `supervision/windows/main` (1), `supervisor` (8), `supervisor-v2`
  (6), `supervisor-windows` (4), `supervised-daemon-windows` (3) and `pty/entry-job` (4), all
  passed. `pnpm typecheck` and `pnpm lint` pass. `main.test.ts` joins the daemon gate (395 files).
- Ran on Linux (Ubuntu 24.04 under WSL2): `main`, `supervisor`, `supervisor-v2` and `entry-job`
  (19 passed), typecheck and lint.
- Not tested: the healthy case is still the coordinator's check with a built archive on a scratch
  home, not done by this package. No archive was rebuilt and no e2e file was run, since the change
  is one call in the composition that the unit test exercises.

#### K7 healthy case on a built archive (2026-12-10)

- What was checked: the supervisor programme of a built development archive, started outside every
  job, on an empty scratch home that holds no release, so it has no daemon to start. The chain is
  the launch's own: a node process created through WMI with a hidden window (in no job), its
  ordinary child, then the supervisor as that child's detached child, as `startDetached` starts
  it. The check asks `status` once, reads from outside whether the processes are in a job
  (`IsProcessInJob` on a query handle), sends `shutdown` and confirms the process has gone.
- Before the fix (the archive of `a53ebd97`): `contained true`, and the log line that the
  supervisor runs in a job that would end its owners, 270 ms after it started.
- After the fix (the archive of `75f134bc`): `contained false`, and no such log line. The
  supervisor then logged that the scratch home selects no release, as expected, and stopped on
  the request. No process was left.
- Also seen in both runs: read from outside a few seconds after its start, the supervisor itself
  is in a job, and so are its ordinary children and its node ancestors. A WMI-created process
  that has started no ordinary child is in none. This is the observation the entry reading
  rests on. Its cause is still not established.
- Not checked: a real session started under the fixed supervisor (the real-account run is the
  first), a supervisor started by its logon task or through WMI by the launcher, Node 22.21.1,
  and a home under the user profile (the scratch home is under the temporary directory).

### K8 Start-up bounds that survive a stalled process start (2026-12-11)

- What was wrong: `daemon/test/notebooks/kernel-windows-tree.test.ts` failed about one run in
  three with `The process table query timed out after 8000 ms`, and the same error once ended the
  `windows-upgrade` e2e file. A temporary diagnostic (not committed) showed a new worker on its
  first query that had written nothing at all in 8 s. Timing each phase on this machine
  (Windows 11 build 26300, 32 logical cores, a resident antivirus, Node 24.14.1) showed that the
  START of a programme sometimes stalls, whichever programme it is, while a query to a worker that
  has started never slowed:

  | | `cmd.exe /c exit` | the shipped .NET helper, `job` verb | PowerShell first output | then the first query | then a second query |
  |---|---|---|---|---|---|
  | quiet, 12 rounds | 83 to 117 ms | 114 to 146 ms | 467 to 542 ms | +620 to 720 ms | +290 to 310 ms |
  | beside the test, 28 rounds | up to 5070 ms | up to 9016 ms | up to 16194 ms | +590 to 710 ms | +280 to 330 ms |

  Beside the test, 17 of 28 rounds had at least one start slower than 2.4 s. A watcher that kept
  one worker running for 14 minutes never saw an answer slower than 1.5 s. One that started a new
  worker for every query saw 4 to 18.7 s again and again. The stalls came while tests wrote and
  ran executables that did not exist a moment before, which an install or an upgrade also does.
  The cause is not established (an antivirus scan of a new executable is a candidate only).

#### Part A: the process table worker

- Built: the worker writes a ready line once its setup has run. The line carries the worker's
  random token, assembled in PowerShell from parts so its text never appears in what the worker
  is sent. A query is written only to a ready worker and its bound (8 s,
  `WINDOWS_PROCESS_TABLE_QUERY_MS`) counts from then. The start has its own bound (30 s,
  `WINDOWS_PROCESS_TABLE_START_MS`, option `startTimeoutMs`). A call made while the worker starts
  waits for it, then sends. The errors say `did not start within N ms` (with the stderr tail) or
  `query timed out after N ms`, and a worker that did not start is stopped and replaced on the next
  call. One query at a time, `fresh`, the 250 ms reuse, the 30 s idle exit and `maxOutputBytes`
  are unchanged. The worker's handles, and now its start bound, hold the event loop only while a
  query is outstanding, one waiting for the start included. No worker is started ahead of a query.
  Both bounds are exported from `@puddle/shared/node/platform`. The switch's process check
  (`sessions/migration/windows-processes.ts`) now bounds its read at the start bound plus twice the
  query bound plus a second (47 s, was 17 s), from those constants instead of a private copy.
- Failing first, on Windows: against the old worker the four new protocol tests failed, three with
  `The process table query timed out after 150 ms` or the slow start counted against the query
  bound (376 ms measured against the 480 ms a correct bound needs), and the start-bound one with
  no start error at all (it waited out the query bound). The read-bound test failed with
  `did not answer within 17000 ms`, and the slow-start read was refused at 17000 ms.
- `windowsProcessOwnerSid` (one PowerShell per call, 30 s) is left as it is.

#### Callers of the table with a deadline of their own

Grepped `listWindowsProcesses`, `windowsProcessTree` and `TerminalProcessReader` across
`packages/daemon/src`, `packages/cli/src`, `packages/connector/src` and `packages/shared/src`.

- `sessions/migration/windows-processes.ts`: 17 s, now 47 s (above). Its callers are the account
  switch's review dialog (opened at once in its pending state, so a slow table shows as a longer
  pending review, not a slower dialog) and the one check per ended limited turn.
- `agents/claude-code/jobs/launch.ts`: its 3 s and 5 s deadlines bound Claude's own job daemon,
  not the table. No change.
- `notebooks/kernel-bridge.ts`, `agents/codex/lifecycle/stop.ts`, `pty/console-reap.ts`,
  `pty/own-console.ts`, `shared/src/node/processes.ts`, the supervisor's owner start and
  re-adoption (`supervision/windows/owners.ts`), its daemon and connector services
  (`daemon.ts`, `connector.ts`), the Windows shutdown and removal seams, `stopWindowsSupervisor`,
  the CLI's `registry.ts` (`puddle list` and `kill`) and `transport/tunnel.ts`: no deadline of
  their own around the table. They used to fail after 8 s when a new worker stalled and now wait
  for it, up to the start bound plus the query bound. A daemon shutdown's stops still share their
  one overall bound.
- The two polls, `sessions/terminal-agent-monitor.ts` (through `TerminalProcessReader` and
  `readProcessSnapshot`, every 3 s) and `ports/scanner.ts` (`listListenersWin32`): no deadline of
  their own, and each skips a round while its previous one is pending. A slow table now delays
  that round's answer instead of failing it after 8 s. The agent icon updates when its round ends.
  The port scanner is not only a poll (corrected in the review fixes below):
  `GET /api/sessions/:id/ports` awaits `scanner.scan`, which hands a pending scan to every caller,
  so that request waits on a slow table for up to the start bound plus the query bound (38 s)
  where it failed after 8 s before. The proxy's port check (`hasPort`) waits the same way.
- The connector does not read the table.
- Ran for part A on Windows (Node 24.14.1): `shared` `processes/windows-process-table` (16 passed,
  the real PowerShell worker included) and `daemon` `sessions/migration/windows-processes` (8).
  `pnpm typecheck` and `pnpm lint` pass. On Linux (Ubuntu 24.04 under WSL2): the process table
  file with `platform/windows-supervisor-start` (35 passed, 3 skipped) and `windows-processes` (8).

#### Part B: the entry job reading and the other start-up waits

- Built: the bounds live in `shared/src/node/windows-start-bounds.ts` (exported from
  `@puddle/shared/node/platform`). `WINDOWS_START_STALL_MS` is 30 s, the longest start any of these
  waits allows for (the worst seen was 16194 ms).
- Entry job reading (`daemon/src/pty/entry-job.ts`, `pty/conpty-jobs.ts`): the helper has 30 s to
  start (its greeting) and then 5 s to answer the `job` verb (35 s in all, `WINDOWS_ENTRY_JOB_MS`,
  was 5 s in all). The reading records why it is unknown: `not-started` (spawn failure, exit or
  error before the greeting, a wrong greeting, or no greeting in time), `not-answered` (no answer
  in time after the greeting, or an exit) or `not-shown` (an answer that does not show the job).
  It still fails closed: every unknown counts as contained. The supervisor's log names the reason,
  and a `host_session` owner's refusal reads `Runtime job is unknown (the job helper did not start
  within 30000 ms), so it may end with its launcher`. There is no second reading and no retry: a
  retry would double the longest entry that every waiter below must allow for, and a supervisor
  that counts itself contained is put right by a restart.
- What prevents a double start: a supervisor serves only while it holds the home's private
  `supervisor` pipe (`supervision/windows/supervisor.ts`). One that finds the pipe held asks the
  holder, exits 0 when the holder proves it reads this home (or cannot be reached), and exits 1 for
  a foreign holder. Before it listens it takes only the entry reading. So a CLI wait that runs out
  while a slow supervisor is still starting can lead to a second process start (the start order
  ends an attempt with an uncertain outcome and starts nothing else in that attempt, but a later
  launch may try again), never to two serving supervisors.

| Wait | Where | Before | After | Why |
|---|---|---|---|---|
| Entry job reading | `pty/entry-job.ts` | 5 s in all | 30 s start, then 5 s answer | the helper's start was seen at 9.0 s |
| CLI waits for a supervisor | `shared/src/node/windows-supervisor-start.ts` `WINDOWS_SUPERVISOR_WAIT_MS` | 30 s | 95 s | the entry reading (35 s) and two stalled starts (its own node and the helper's) |
| Daemon waits for an owner it started | `runtime/lifecycle/launcher.ts`, `runtimeReadyWaitMs` | 15 s | 80 s on Windows, 15 s elsewhere | 15 s and the entry reading and one stalled start |
| Daemon waits for the supervisor's `start-runtime` answer | `runtime/lifecycle/windows.ts` `WINDOWS_RUNTIME_START_ANSWER_MS` | 60 s | 90 s | below the supervisor's own 120 s bound for answering a request (`supervision/windows/supervisor.ts` `SUPERVISOR_ANSWER_MS`) |
| CLI waits for a daemon it installed | `cli/.../windows/install.ts` | 60 s | 150 s (`WINDOWS_DAEMON_READY_MS`) | the supervisor's ready step and the daemon's own start, each with stalls |
| CLI waits for a daemon it upgraded | `cli/.../windows/upgrade.ts` | 60 s | 150 s | as above |
| CLI waits for a daemon it started (launch, upgrade inspection, restore) | `cli/.../host/start.ts` `defaultStartWaitMs`, `connection/frontend.ts` | 20 s | 150 s on Windows when no wait is named, 20 s elsewhere | as above. A wait the caller names (a test seam) is kept |
| The CLI's start helper process | `cli/.../windows/install.ts` `START_DAEMON_HELPER_MS` | 120 s | 200 s | its own start, one PowerShell call (60 s) and the supervisor wait |
| `icacls` and `whoami` | `shared/src/node/windows-acl.ts` `WINDOWS_ACL_COMMAND_MS` | 10 s | 30 s | a timeout fails the install or the home check |
| Boot read through `reg.exe` | `shared/src/node/installation/boot.ts` `WINDOWS_BOOT_QUERY_MS` | 3 s | 30 s | a timeout fails the owner's boot read. The macOS 3 s read is unchanged |

- Swept and left (every Windows-only bound under 20 s around a process start):
  - `windows-arch.ts` `reg.exe` (10 s): a timeout falls back on PowerShell (30 s) and then the
    environment, so it never fails an operation.
  - `windows-tasks` `PUDDLE_TASK_WAIT_MS` (5 s): a started task that has not run by then ends the
    attempt as uncertain, which starts nothing else, and the supervisor it started still comes up
    and is found by the next look. Raising it would also need its 60 s PowerShell bound raised.
  - The ConPTY helper's start bound for PTYs and the supervisor's `created()` (15 s): it covers the
    measured 9.0 s and sits on the path of every PTY. A start slower than 15 s gives a null
    `created()`, which can make a Shut down inspection refuse rather than guess (risk kept).
  - Pipe probes (2 to 5 s) and poll intervals: not process starts.
  - The daemon's own `host/startup/windows.ts` uses `startWindowsSupervisor`'s default, now 95 s.
- Failing first, on Windows, each against the code before its change:
  `shared` `platform/windows-start-bounds` (all 5 failed: the constants were undefined, and the
  supervisor that came up at stall plus entry was `did not answer in time` at 30 s).
  `daemon` `pty/conpty-helper` (the slow-start helper read `null` instead of its job, and the
  reasons were `[]`). `pty/entry-job` (4 failed: no `unknown()`, the old refusal message, the old
  call arguments). `supervision/windows/main` (the log held no reason).
  `daemon` `runtime/lifecycle/windows-waits` (the constants were undefined).
  `cli` `installation/windows-start-waits` (the daemon was awaited for 20000 instead of 150000 ms,
  and `START_DAEMON_HELPER_MS` was undefined). Its test that a named wait is kept guards a first
  version of this change, which raised every Windows wait to 150 s and so turned
  `connection/windows-launch`'s 500 ms seam into 150 s (that file then timed out at 20 s).
- Ran for part B on Windows: `conpty-helper` 32 passed, `entry-job` with `main` and
  `windows-lifetime` 19, `windows-waits` 3, `windows-start-waits` 4, the 17 daemon `pty` and
  `supervision` files that import a changed module 200, the 9 `runtime` files 57 passed and 13
  skipped with `runtime/lifecycle/launch-fence` failing 3 (it fails the same 3 without these changes
  and is not in the Windows gate: its fixture drives a POSIX service manager), the 28 `sessions`
  and `http` files 398, the 17 cli gate files that import a changed module 220 passed and 1
  skipped, and `connection/connect` with `host/shutdown/windows-start` 9 passed and 5 skipped.
  `connection/frontend` fails without these changes too (a POSIX home check, not in the gate).

#### K8 gates (2026-12-11, at the part B commit)

- Windows (Node 24.14.1): `pnpm typecheck` and `pnpm lint` pass (gate lists: daemon 396, cli 73,
  connector 10, cli e2e 4). The whole `@puddle/shared` project: 74 files passed and 1 skipped,
  656 tests passed and 17 skipped. `security/windows-acl.test.ts` and `windows-security.test.ts`,
  which had timed out on this machine since a Windows update, both passed (40 tests in 98 s run
  alone). Whether the ACL bound raised to 30 s is why is not established.
  `pty/windows-pty-teardown` alone: 24 passed. `notebooks/kernel-windows-tree` three times: 16
  passed each time (196 s, 166 s and 155 s). `pnpm build` and both development archives rebuilt
  (`puddled-v0.5.11-win32-x64.zip` and `upgrade/puddled-v0.5.12-win32-x64.zip`). The e2e files,
  one at a time: `windows-local` passed (90 s), `windows-shutdown` passed (106 s),
  `windows-upgrade` passed (77 s) and `windows-removal` passed (125 s).
- Linux (Ubuntu 24.04 under WSL2): typecheck and lint pass. The changed and new test files with
  the out-of-gate CLI importers (`connection/frontend`, `connection/connect`,
  `auth/connection-migration`, `installation/install-script`, `standalone-installer`, `upgrade`,
  `transport/posix-invariance`, `connection/selected-start`) and `launch-fence`: 19 passed, 1
  skipped, 193 tests passed and 19 skipped. The other 48 daemon files that import a changed module:
  43 passed and 5 skipped (556 tests passed, 63 skipped). The other 14 cli importers: 10 passed and
  4 skipped (144 passed, 53 skipped).
- Afterwards the WSL leak clean found no leaked fixture and no node process, and the Windows
  process table held no `node.exe`, `powershell.exe`, `puddle-conpty.exe`, `puddle-hidden.exe` or
  `conhost.exe` naming a temporary directory or this worktree.

#### Not tested

- The stall cannot be produced on demand, so no test here starts a real programme slowly enough to
  pass an old bound. The new bounds were checked with injected clocks, fake helpers that greet late
  or never answer, and tiny bounds. Its cause is not established.
- No real agent session ran, and no real install, upgrade or start through Task Scheduler or WMI.
  The e2e files use the session seam (`PUDDLE_TEST_WINDOWS_SUPERVISION=session`) with temporary
  homes.
- A supervisor whose entry reading is slow on a real logon, and a second launch made while the
  first supervisor is still starting, were not exercised. The single-instance pipe that prevents a
  second serving supervisor is covered by its existing tests only.
- Node 22.21.1, other Windows builds and machines without a resident antivirus were not tried.

#### K8 review fixes (2026-12-11)

An independent review of K8 (`e08ba703..282fc000`) reported two findings. Both held and both were
documentation errors. No code changed.

- The 90 s and 120 s `start-runtime` bounds were given to the wrong side. SPEC, decision 8 of
  docs/windows.md and the table above said the supervisor answers `start-runtime` within 90 s. In
  the code, 90 s (`WINDOWS_RUNTIME_START_ANSWER_MS`) is how long the daemon waits as the client, and
  120 s (`SUPERVISOR_ANSWER_MS`) is the supervisor's own socket bound for answering. A supervisor
  that answers after 100 s is inside its own bound while the daemon has already read the start as
  `unavailable`. All three places now say the daemon waits 90 s, below the supervisor's 120 s.
- The caller review said no UI waits on the port scanner. `GET /api/sessions/:id/ports` awaits
  `scanner.scan`, and so does the proxy's `hasPort`, so both wait on a slow table for up to 38 s
  (start plus query) where they failed after 8 s before. The note above is corrected. The route was
  given no deadline of its own: the port chips are a background query that keeps its last result
  while a request is pending, no dialog waits on it, and a short route deadline would answer "no
  ports" for a port that is listening.
- Gates after these fixes: `pnpm typecheck` and `pnpm lint` pass on Windows (Node 24.14.1) and on
  Linux (Ubuntu 24.04 under WSL2). No test was added or run, since no code changed. The K8 gates
  above still describe the code.

### Huddle owner discovery (A17, 2026-12-20)

Package A17 of [the artifacts and schedules roadmap](../../roadmap/artifacts-and-schedules.md)
(section 10). It ran the huddle owner, lifecycle, recovery, operations and workers suites on this
machine to size the Windows owner work. No product code and no test changed. The sizing that
follows from it is in the roadmap's "2026-12-20, A17 result" note after A22.

- Machine: Windows 11 Pro, `ver` reads `10.0.26300.10253`. Node 24.14.1. Run at `33db7ef4` on
  branch `integration`.
- Form: from the repository root, `node node_modules/vitest/vitest.mjs run --project daemon
  packages/daemon/test/huddle/<folder>`, one folder at a time, with a 25 minute limit per folder.
  The form was confirmed on `workers/imports.test.ts` first. No folder hung or reached the limit.
  The tests ran with their own fixtures. The real platform was used except where a test injects
  one itself.
- None of the 31 files is in `packages/daemon/test/windows-gate.txt`.

#### Results per folder

| Folder       | Files | Files failed | Files passed | Files skipped | Tests passed | Tests failed | Tests skipped | Duration |
| ------------ | ----- | ------------ | ------------ | ------------- | ------------ | ------------ | ------------- | -------- |
| `owner`      | 2     | 2            | 0            | 0             | 17           | 11           | 0             | 126 s    |
| `lifecycle`  | 1     | 1            | 0            | 0             | 0            | 4            | 0             | 17 s     |
| `recovery`   | 4     | 2            | 1            | 1             | 1            | 2            | 1             | 15 s     |
| `operations` | 21    | 17           | 4            | 0             | 53           | 52           | 0             | 666 s    |
| `workers`    | 3     | 3            | 0            | 0             | 11           | 7            | 0             | 34 s     |
| Total        | 31    | 25           | 5            | 1             | 82           | 76           | 1             | 859 s    |

Durations are Vitest's own, rounded per folder. The total is their unrounded sum, 859.32 s.
The files that passed: `recovery/automatic`, `operations/agent-turns`,
`operations/mailbox`, `operations/spawns/cleanup` and `operations/spawns/store`. Each passed in
its folder run. They were not rerun.

#### Skips

Only one test never runs on Windows. `recovery/darwin.test.ts` is guarded by
`it.runIf(process.platform === 'darwin' && process.env.PUDDLE_TEST_RUNTIME_SUPERVISOR === '1')`.
It needs macOS resource coalitions, so it has no Windows form. A grep of the 31 files for
`skipIf`, `runIf`, `skip(` and platform checks found no other guard. `recovery/containment.test.ts`
injects `platform: 'linux'` through a proxy on `process` instead of skipping.

#### Failure classes

Paths below are from the package roots. Line numbers are as read at `33db7ef4`.

1. **Owner connection refused.** 13 files, 49 tests: `owner/process` (10 tests) and 12 operations
   files, `dispatcher` (6), `spawns/dispatcher` (7), `spawns/owner` (5), `spawns/cleanup-dispatch`
   (6), `owner-mailbox` (5), `spawns/feedback`, `two-agents`, `spawns/retention` (2),
   `spawns/cleanup-handoff`, `spawns/template` (3), `lifecycle/graph` and
   `spawns/cleanup-admission`. Representative error: `Error: Huddle adoption observation timed
   out`, at `test/helpers/huddle/agent-owner.ts:97`. In `owner/process` it reads `Huddle fixture
   observation timed out`, at `process.test.ts:145`. In both helpers the owner process had
   already started and written `huddle-owner.json` (the earlier wait passed), and the wait that
   failed is the one that connects. The product points at `HuddleOwnerClient.open` in
   `daemon/src/runtime/huddle/transport/client.ts:82-88`, which refuses every connection on
   `win32` because the owner answers no pipe challenge. The daemon's only caller is
   `connectHuddleOwner` in `runtime/huddle/controller/discovery.ts:23`. That this refusal is what
   the helpers retry until their deadline is read from the code, not from a log line. Kind (a),
   the deliberate refusal, which A18 replaces with pipe proof.
2. **Launcher refusal.** 2 files, 5 tests: `lifecycle/launch` (4) and `recovery/reboot` (1).
   Representative error: `ApiError: Huddles are not available on Windows hosts yet`, from
   `refuseWindowsHuddle` in `daemon/src/runtime/lifecycle/launcher.ts:246-252`, called by
   `launchHuddle` (`:399`) and `recoverHuddle` (`:303`). The tests that expected another refusal
   (`/huddle capability/`, `/earlier host boot/`, `runtime_memory_unavailable`) received this one
   first. Kind (a).
3. **A worker does not exit after its last frame.** 3 files, 7 tests in the folder run:
   `workers/capture` (1), `workers/process` (4) and `workers/imports` (2). Representative errors:
   `Error: Huddle worker deadline exceeded` (`runtime/huddle/workers/process.ts:309-312`), and
   from the archive smoke check `Huddle archive worker smoke failed:
   {"type":"finished","outputs":{"completed":42}}` after 10,044 ms. The smoke check shows the
   worker sent its `finished` frame and was then killed at its 10 s limit, so the frame arrived
   and the child's `close` did not. The worker's tests that expect a `failed` frame (`unawaited
   emissions`, `unawaited operations`) also end at the deadline. There the parent did not receive
   the `failed` frame either, as the review below explains. The worker ends through `finish` in
   `runtime/huddle/workers/runner.ts:155-167`, which writes the frame and exits only in the
   callback of `socket.end()` on its fd 3 pipe (`:164`). The parent settles only after it sees
   the exit (`process.ts:130`, `:266-278`). Why the exit does not come on Windows is not
   established. That the `socket.end()` callback never fires on this pipe is a guess the runs
   neither prove nor exclude. Kind (b), missing Windows work in the workers.
4. **Symlinked release metadata accepted.** 1 file, 1 test: `owner/release`, the `symlink` case
   of `refuses %s metadata/assets without executing the selected runtime`. Error: `AssertionError:
   expected [Function] to throw an error` at `release.test.ts:108`. `resolveHuddleRuntimeRelease`
   reads `RUNTIME_CAPABILITIES.json` through `readReleaseText` in
   `daemon/src/host/releases/files.ts:5`, which opens with `O_NOFOLLOW | O_NONBLOCK`. On this
   Node both `fs.constants.O_NOFOLLOW` and `O_NONBLOCK` print `undefined`, so the open follows
   the link. `readReleaseText` has 6 call sites in 5 files besides its definition, so ordinary
   runtime release reads share the gap. Kind (b), but in host release reading, outside A18 to A21.
5. **Tests that build POSIX paths.** 3 files, 3 tests. `recovery/containment` injects `linux`
   and then parses a Windows home path: `ZodError ... "Absolute host path required"` at
   `containment.test.ts:48`, path `identity.canonical_worktree_path`. `operations/spawns/mailbox`
   (`does not resolve or expose a handle after failed persistence or mismatched host results`)
   and `operations/turn-store` (`rejects changed owner/profile/worktree/placement and rolls back
   capacity if durable mapping fails`) use literal `/other` and `/wrong-worktree`. Both fail with
   the same "Absolute host path required" error before the refusal they assert. Kind (c).
6. **Spawn service fixture times out.** 3 files, 11 tests: `operations/spawns/service` (7 of 8),
   `operations/lifecycle/service` (3) and `operations/spawns/worker-roundtrip` (1). Error:
   `Error: Test timed out in 60000ms.` with no other line. All three use
   `huddleSpawnServiceFixture` (`test/helpers/huddle/spawn-service.ts`), which builds a
   `RuntimeLauncher` with `kind: 'launchd'` (`:72-81`). On Windows `startRuntimeService`
   refuses a launchd record without a numeric user (`runtime/lifecycle/supervisor.ts:112-116`,
   "Runtime supervision requires a host user"), and `test/runtime/lifecycle/launcher.test.ts`
   already skips its own launchd cases on Windows for that reason. That this refusal is what the
   tests wait out (the host spawn service waits up to 120 s for readiness) is inferred, not seen in
   a log. Kind (c), with the exact cause not established. `test/helpers/huddle/launch.ts:114`,
   which `lifecycle/launch` and `recovery/reboot` use, also selects `kind: 'launchd'`, so those
   files may hit this class once class 2 is gone.

No failure was of kind (d) on the evidence of these runs, apart from the one intermittent test in
class 3 below.

#### Reruns

Every file whose failure was a timeout was run alone twice more, with a 6 minute limit each:
`owner/process`, the three `workers` files and the 15 operations files of classes 1 and 6. Logs
are kept outside the repository.

- Class 1: all 13 files failed 3 of 3, with the same test count and error each time.
- Class 3: `workers/capture` and `workers/imports` failed 3 of 3. In `workers/process` the
  same three tests failed 3 of 3. `reuses the agent client with correlated owner calls and
  structured replies` failed 2 of 3 and passed alone in the second run. So the exit is sometimes
  observed in time.
- Class 6: `operations/lifecycle/service` and `operations/spawns/worker-roundtrip` failed 3 of 3.
  `operations/spawns/service` failed in the folder run (7 of 8 tests, 424 s for the file). Alone
  it reached the 6 minute limit in both reruns, each time with 5 tests failed and a Vitest
  `Worker forks emitted error`. So its reruns did not complete.
- Classes 2, 4 and 5 failed on a fixed refusal or assertion, not on time, and were not rerun.

#### Not run

- `recovery/darwin` (skipped as above). No test reached a live huddle owner connection, a
  worker tree stop or a Windows reboot, logoff or Fast Startup, so nothing here measures A20's
  termination or A21's recovery.
- The Linux runs of these suites were not repeated for this package.
- No real agent, no puddled or puddler outside the tests' own fixtures, and no Windows supervisor
  launch.

#### Leftovers

After the last run: 0 processes named `puddled` or `puddler`, 0 `node.exe` processes whose command
line names this worktree or a `Temp\puddle-` folder, and 0 listeners on ports 7434 and 7453.

#### Review of A17 (2026-12-20)

An independent review checked every count above against the run logs, and each class against
the code it names. What it found:

- Counts. Every folder's file and test counts match the Vitest summary lines, and the 31 files
  are all placed in a class, among the passes or as the skip. The total duration read 858 s,
  which was the sum of the rounded folder durations. The unrounded sum is 859.32 s. Fixed above.
- Class 4. `readReleaseText` was said to have 11 callers. A grep finds 11 lines, but 5 of them
  are imports. It has 6 call sites in 5 files. Fixed above and in the roadmap note.
- Class 3, earlier evidence. "S4-6 Windowless launcher and a development Windows host archive"
  in this document already records, as measured there, that the worker's final `socket.end`
  callback on the fd 3 pipe never runs. A17 did not measure it again.
- Class 3, scope. The class is wider than a missing exit. When the parent receives a `failed`
  frame it stops the worker and rejects with that frame's message (`process.ts:138-166`,
  `:185`). A `deadline exceeded` error therefore means the parent saw neither a `failed` frame
  nor an exit. So in the two `unawaited` tests the `failed` frame itself did not arrive. Both of
  those workers had first sent an owner request. A review run of `workers/imports.test.ts` alone
  had 2 failed and 6 passed, the same 2 tests as before. Five of the 6 passing tests end with an
  error the worker raises itself (`outside the captured component`, `different contract`)
  before any owner traffic, and each passed in 955 to 1043 ms. So a `failed` frame sent with no
  earlier owner request reached the parent in time. The runs do not show whether the success
  path and the request path share one cause in the fd 3 pipe. A20a's probe has to cover both.
- Class 6, sizing. By the code, `huddleSpawnServiceFixture` starts no huddle owner.
  `huddleTurnScope` (`test/helpers/huddle/agent-turns.ts`) records a running huddle binding with
  no process, and the fixture launches only ordinary agent runtimes. Neither the client refusal
  of class 1 nor `refuseWindowsHuddle` of class 2 is on that path. So the three class 6 files
  wait on A24, not on A19. `operations/spawns/worker-roundtrip` also runs a real node worker, so
  it may need A20a too. None of this was run.
- The acceptance record's "Not tested" section still said nothing had been tested. It now names
  A17's runs.

Checked and found as stated: the machine version and Node version, the skips (a grep of the five
folders for `skipIf`, `runIf`, `skip(` and platform checks finds only `recovery/darwin`), the
errors and line numbers of classes 1, 2, 4 and 5, the per-file failure counts and the rerun
results in the rerun status file. The one review run is the only test run of this review.

### The memory ledger's rollback journal and a delete pending name (2026-12-29)

**The fault.** One whole Windows daemon gate run at `8193b67e` (649 files) failed once, in
`runtime/controller/programmes/programme-turns.test.ts`: `EPERM: operation not permitted, open
'...\runtime-claims\managed-memory.sqlite-journal'` from the S2-7 check's `openSync` in
`requireObservedWindowsFile` (`runtime/resources/host/storage.ts:179`), reached from
`requireMemorySidecars`, `HostMemoryLedger.initialise`, `acquireRuntimeController` and
`waitOutHostMemoryContention`. The wait repeats only SQLITE_BUSY, so the controller start was
refused at once.

**The Windows state.** SQLite deletes the ledger's DELETE journal at the end of every commit.
Windows keeps the name "delete pending" until the deleting handle closes. In that state lstat
still sees the file (with one link), but every open of the name is refused with
ERROR_ACCESS_DENIED, NTSTATUS `0xC0000056` (STATUS_DELETE_PENDING), which libuv reports as EPERM.
The check had just observed the journal with lstat, so it opened a name that another writer was
removing.

**How it was proven.**

- A probe, `scripts/acceptance/ledger-journal-race.mjs`, bundles the real ledger source, makes a
  temporary home and starts writer processes that change their own grants in a loop. Its
  `ntstatus` mode opens the journal by name from a PowerShell helper and counts each failure by
  Win32 error and NTSTATUS. With 3 writers: in 60 s, 231,141 opens found no file (`0xC0000034`),
  81,035 opened and 7 were refused with Win32 error 5 and `0xC0000056`. In 180 s, 672,362 found no
  file, 241,468 opened and 15 were delete pending. No open was refused with `0xC0000022` (a real
  access check) or with a sharing violation.
- How long it lasts: of those 15, the next open found the name gone 12 times and still delete
  pending 3 times. Those 3 stayed pending for more than 10 opens. The longest lasted 37.6 ms.
  Every one ended with the name gone.
- By hand: a delete-on-close handle (libuv's `UV_FS_O_TEMPORARY`, `0x40`) closed while a second
  handle stays open leaves the name delete pending. lstat then succeeds and the open fails with
  EPERM, as in the gate. `runtime/resources/host/journal-delete-pending.test.ts` makes this state
  and fails every time against the old code: with the new names defined but not used, 4 of its 7
  tests failed. The controller case threw the gate's EPERM with the gate's stack, from
  `storage.ts:179` up to `contention.ts:43`. The 3 that passed are the classification table and
  the two cases below for the database and the seal, which must refuse before and after.

**The decision.** The refused open of the journal, and only that, now throws
`HostMemoryJournalPending`, which `hostMemoryBusy` counts as contention beside SQLITE_BUSY. One
re-observation, as macOS has for an unlinked journal, was rejected on the evidence: a delete
pending name was still pending at the next open 3 times in 15, for up to 37.6 ms, longer than one
25 ms step. SQLite's own Windows layer treats ERROR_ACCESS_DENIED the same way and retries it.

- Callers that wait for contention now wait it out: every controller start, launch admission and
  an owner's start (`RuntimeOwnerMemory.openWithLaunch` now uses `hostMemoryBusy`). Every attempt
  checks everything again from the start. Callers that do not wait treat it as they treat a busy
  ledger: the allowance keeps its change unresolved, and retirement keeps its fence for a later
  pass.
- The classification needs all of: Windows, code EPERM, syscall `open`, and the exact journal
  path just observed. EACCES, EBUSY and any other path refuse as before. (The review below also
  admits a refused lstat of that path, and changes how the wait ends.)
- What is unchanged: an existing journal that opens is compared by volume and file id exactly as
  before. A junction, or a journal replaced by a file that opens, is refused at once. A journal
  replaced by a file whose open is refused is refused only when the 5 s bound ends (see the
  review below). A delete pending database or seal still throws EPERM and is not contention
  (tested). Linux and macOS are unchanged.
- What someone who can already write into the private `runtime-claims` folder could gain: nothing
  new. While a name is delete pending nobody can open or create it, SQLite included, so no file
  that failed the check can be read through it. Holding a name pending, or denying the journal by
  ACL (which Node also reports as EPERM), only delays a waiting caller by up to 5 s before it
  refuses. That writer could already refuse every caller by replacing the database or the seal.

**Runs, Windows 11 Pro, Node 24.14.1, 3 writer processes in every probe run.**

| Probe mode | Before | After |
| --- | --- | --- |
| `sidecars`, 200,000 checks | 1 EPERM at `storage.ts:179` | 0 EPERM, 4 classified as contention |
| `open`, 240 s | 7,620 opens, 21 EPERM, 470 SQLITE_BUSY | 7,850 opens, 0 EPERM, 4 classified as contention, 366 SQLITE_BUSY |
| `controller`, 240 s | 3,836 starts, 5 refused with EPERM | 3,789 starts, 0 refused |

The `sidecars` mode calls the bare check, which does not wait, so after the fix the state shows
as contention there. The `controller` mode is the daemon start's path with its wait. The
`before` controller run used the four product files from `8193b67e`, restored afterwards. No
probe run saw an SQLite I/O error: SQLite's own open retries this state.

- `journal-delete-pending.test.ts`: 7 of 7 after the fix. It is on the Windows gate list. Its 5
  Windows cases skip on Linux, where delete pending does not exist.
- `programme-turns.test.ts` alone: 20 of 20 passed.
- Every file under `packages/daemon/test/runtime/resources`, `.../ownership` and
  `.../controller` (49 files), once: 46 passed, 3 skipped (`resources/idle-baseline` is opt-in
  everywhere, `controller/session-controls` and `controller/terminal-agent` skip on Windows).
  The other importers of the changed modules (`host/removal/controller-contention`,
  `runtime/lifecycle/launcher`, `security/claims-reparse`) passed.
- Typecheck and lint exit 0 (gate lists daemon 650, cli 75, connector 15, cli e2e 5, windowsHide
  101 test calls left).

**Runs, Linux (WSL2 Ubuntu 24.04, Node 22.23.5).** The same 49 files: 48 passed, 1 skipped
(`idle-baseline`). The three other importers: 2 passed, `claims-reparse` skipped (Windows only).

**Found on Linux, not fixed.** The probe's `sidecars` mode, 200,000 checks with 3 writers, was
refused 9 times before and 5 times after (no Linux change) with `Unsafe host memory ledger file
link count: managed-memory.sqlite-journal (0)` at `storage.ts:195`. lstat on Linux can return a
journal in the middle of its unlink, with no links, like macOS. The existing single
re-observation then met the same state again. In a 120 s `controller` run, the 75 starts saw
none of it (72 passed, 3 refused SQLITE_BUSY after the 5 s bound), but the writers met it 89
times. It is the same class (another writer removing its journal, refused as an unsafe file).
It is upstream behaviour on Linux and macOS, and was left for a separate change. That change
is recorded below under "The journal seen with no links twice in a row".

**Sweep of other open-after-lstat checks since `b4e9bfa7`.** None was stressed, so none is
verified. None was changed.

- Host claims (`security/claims.ts`): the claim files are never unlinked, and their SQLite
  journals are not checked. Not the same cause by reading.
- The Windows install lock (`shared/node/installation/windows/lock.ts`): a permanent file. Not the
  same cause by reading.
- The retirement proof's `launch.json` and `retired.json` (`retirement-proof.ts`): read under
  retirement claims, not removed by another process meanwhile, by reading.
- The seal's scratch file in `writeMemorySeal`: only under the initialisation claims.
- The supervisor marker (`host/supervision/marker.ts`) and the stage receipt
  (`shared/node/installation/windows/receipt.ts`): files an installer may replace. Whether a
  replacement can leave a delete pending name for these readers was not checked.

**Not tried.** macOS. (A journal denied by ACL was tested in the review below.) A real daemon
start beside real owners, and a real owner's
allowance meeting the state. The probe with Defender's real-time scanning off. Whether SQLite's
own retry of this state (synchronous, up to about 1.4 s by its source) ever blocks an event loop
for long. Why some delete pending runs lasted tens of milliseconds: a scanner holding the file
open is a guess the runs neither prove nor exclude.

#### Review of the journal fix (2026-12-29)

An independent check of `c4aa5c1b` confirmed the cause and the defence and made two low
findings. Both were real and both were fixed.

**Finding 1: any refused journal open read as "another writer is removing it".** Node reports a
journal denied by its ACL, or one swapped to a file whose open is refused, as the same EPERM from
`open`. Node cannot tell those apart from a delete pending name, so the tolerance stays. Three
things changed.

- The pending error now says what is known: the journal could not be opened, delete pending or
  access denied.
- When a wait's 5 s bound ends, `hostMemoryContentionEnded` turns that error into a plain
  refusal, "Unsafe host memory ledger rollback journal", which is no longer contention and keeps
  the refused call as its cause. The controller start, launch admission and an owner's start
  share it. A real removal lasts milliseconds, so lasting the whole bound is treated as unsafe.
- The link count is now checked from the lstat, before the Windows open. A journal with a second
  link is refused at once, even when its open would be refused. The database and the seal take
  the same order. POSIX does no open there, so Linux and macOS are unchanged.

**Finding 2: the fix relied on this build's lstat.** On this machine (build 26300) Node's lstat
answers by name and sees a delete pending name. Where Windows has no by-name stat, libuv's lstat
opens the name itself, and by the review's reading of libuv it would then fail with EPERM from
`lstat`. That refused lstat of the exact journal path is now classified the same way. Nothing is
read and the check still throws. Older builds were not available, so this path is verified only
by injecting that refusal.

**Tests.** `journal-delete-pending.test.ts` now has 12 cases. Against the product code of
`c4aa5c1b` 8 failed and 4 passed. The 4 that passed are the cases that hold before and after: the
delete pending journal in the bare check, the controller start that waits one step for it, and
the delete pending database and seal. With the fix 12 of 12 passed.

- A journal denied by an emptied ACL (made with `icacls /inheritance:r`, reset before removal):
  the controller start and launch admission each wait exactly 200 steps of 25 ms on an injected
  clock, then refuse with the plain error. No controller record is written.
- The same journal with a second link: refused at once with `link count (2)`, no wait.
- A refused lstat of the journal, injected: classified as pending on Windows. On Linux the same
  injected error is thrown unchanged.

**Runs.** Windows 11 Pro build 26300, Node 24.14.1. Linux is WSL2 Ubuntu 24.04, Node 22.23.5.

- Windows, `journal-delete-pending.test.ts` with `storage.test.ts`: 20 runs, 20 passed (15
  passed, 14 skipped each). The second 10 ran after the last test change.
- Windows, the 49 files under `runtime/resources`, `runtime/ownership` and `runtime/controller`,
  once: 46 passed, 3 skipped, 416 tests passed. This ran before a last test-only change that
  writes the journal fixtures with mode `0o600`, which Windows ignores.
- Linux, the same 49 files, once after that change: 48 passed, 1 skipped (`idle-baseline`), 430
  tests passed. The run before it failed only the injected lstat case, whose fixture lacked mode
  `0o600`.
- The three other importers (`host/removal/controller-contention`, `runtime/lifecycle/launcher`,
  `security/claims-reparse`): Windows 3 passed. Linux 2 passed, 1 skipped (Windows only).
- The stress probe, `controller` mode, 240 s, 3 writers, once with the fix: 3,848 starts, 0
  refused. The writers' own checks met the pending journal 13 times, each waited out.

**Sweep, by the review's reading.** The supervisor marker is replaced by an atomic rename, so a
reader racing it meets a different file id and refuses as an invalid marker. That is a transient
refusal of the same family but not this cause. The stage receipt is created once and never
replaced, and goes only when collection removes its whole generation tree. Neither was stressed.

**Still not tested.** A Windows build without a by-name stat. macOS. A real daemon or owner
meeting an ACL-denied journal (it now waits 5 s, then refuses with the plain error).

#### The journal seen with no links twice in a row (2026-12-29)

**The fault.** This is the Linux finding above. `requireMemorySidecars` observes the journal with
lstat (`storage.ts`, `memoryStat`). lstat can return the journal in the middle of SQLite's unlink
at the end of a commit, with a link count of 0. The check then looked once more, through
`optionalMemoryFile`. That second look could meet the journal of a later commit in the same
state, and `requireSingleLink` refused it with `Unsafe host memory ledger file link count:
managed-memory.sqlite-journal (0)`. The refusal was not contention, so a controller start, a
launch admission or an owner's start refused at once.

**The fix.** A second look with no links throws `HostMemoryJournalUnlinked`
(`HOST_MEMORY_JOURNAL_UNLINKED`). `hostMemoryBusy` counts it as contention on every platform, so
the existing waits (25 ms steps, 5 s bound) and an owner's start wait it out. Every attempt checks
everything again from the start. When the bound ends, `hostMemoryContentionEnded` refuses with
`Unsafe host memory ledger rollback journal: its link count stayed 0 for the whole contention
wait`. The first look with no links is still followed by one look at once, so the bare check
still passes when the journal is gone or replaced by a sound one. Both looks check type, owner,
permissions and size before the link count, and a link count other than 0 or 1 is refused at
once. The database and the seal get no tolerance. No new sleep, no wire change, no protocol bump.

**Probe, Linux (WSL2 Ubuntu 24.04, Node 22.23.5), 3 writer processes in every run.** The probe
gained a `waited` mode: the same bare check inside `waitOutHostMemoryContention`, the wait every
controller start and launch admission uses. One run of each row.

| Mode and checks | Before | After |
| --- | --- | --- |
| `sidecars`, 200,000 | 2 refused `link count (0)` | 0 refused as unsafe, 5 reported as contention |
| `sidecars`, 1,000,000 | 31 refused `link count (0)` | 0 refused as unsafe, 16 reported as contention |
| `waited`, 200,000 | 7 refused `link count (0)`, 0 waits | 200,000 passed, 6 waits |
| `waited`, 1,000,000 | not run | 1,000,000 passed, 33 waits |

The bare check does not wait, so after the fix the state shows there as contention. Before the
fix the writers' own checks met the refusal too: 10 times in the 1,000,000 `sidecars` run and
once in the 200,000 `waited` run. After it they met the state only as contention.

**Tests.** The new `runtime/resources/host/journal-unlinked.test.ts` drives both looks through an
injected lstat of the journal's exact path, with no sleep. It runs on Linux and Windows (on
Windows the injected look keeps the bigint file id, so the file id check passes). Against the old
code 5 cases failed on both systems: the bare check (it threw the plain `link count (0)` error),
a controller start and a launch admission that wait it out (both refused), and the same two that
stay at 0 links for the whole bound (refused at once with 0 waits, not after 200). The 4 cases
that hold before and after passed: a second look with a second link, and on POSIX a second look
open to others, each refused at once by both starts with no wait. In `storage.test.ts` the case
that pinned the old refusal now expects the contention error after exactly two lstats. It failed
against the old code on Linux. It is POSIX only, as before.

**Runs after the fix.** The 10 files under `runtime/resources/host` and the 4 other importers of
the changed modules (`host/removal/controller-contention`, `runtime/lifecycle/launcher`,
`runtime/ownership/controller-contention`, `security/claims-reparse`):

- Windows 11 Pro, Node 24.14.1: 5 runs, 5 passed (14 files, 99 passed, 27 skipped each).
- Linux: 10 runs, 10 passed (13 files and 1 skipped, 113 passed, 13 skipped each).
- Windows: typecheck and lint exit 0. The new file joined the daemon gate list.

**Not tested.** macOS, where the first look with no links was first seen. A real daemon or owner
meeting the state. The Linux `controller` probe mode after this change. Linux typecheck and lint.
