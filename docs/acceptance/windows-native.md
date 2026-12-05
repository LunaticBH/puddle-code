# Native Windows hosts and clients

Status, 2026-12-05: no stage of the native rebuild has been built on `windows-native`. The branch
holds repository hygiene only. Upstream base: v0.5.10 (`5b4f5dd9`). Design intent is in
[the roadmap](../roadmap/windows-native.md). This document records delivered code and its
verification.

**Nothing in this document is a support claim until its row says verified.** The support matrix
and the unverified items below are carried over from the original port on ref `fork/windows-port`
(`docs/windows.md` and `docs/reports/2026-11-06-windows-port-status.md` on that ref) as a ledger
of what has to be re-established. What the fork implemented or tested does not count as verified
on `windows-native`.

## What `windows-native` holds

At the time of writing the branch is three commits ahead of upstream `main`, tip `f93a2dae`:

| Commit     | Change                                                                                                                                                         | Origin                  | Verification                                                                             |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- | ---------------------------------------------------------------------------------------- |
| `d7b141a5` | `.gitattributes` keeps LF in every checkout (CRLF only for `.cmd` and `.bat`) and marks binary assets                                                          | fork `fa074e9f`         | Not recorded here                                                                        |
| `8ba6c522` | `AGENTS.md` added to `.prettierignore`, since a Windows checkout without symlink support writes the link as a one-line text file                               | fork `0b27422c`         | Not recorded here                                                                        |
| `f93a2dae` | `packages/web/scripts/check-chrome-colours.mjs` compares paths with `/` separators so `check-tokens` passes on a Windows development machine, with a unit test | new on `windows-native` | The commit message reports `check-tokens` before and after. Not re-run for this document |

No stage below depends on these commits being verified, but stage 6 should confirm them in its CI
run.

## Stages

| Stage                                                          | State                              | Tests run | Platform |
| -------------------------------------------------------------- | ---------------------------------- | --------- | -------- |
| 1. Shared platform layer                                       | Not started                        | None      | None     |
| 2. Terminals and process control through the runtime owners    | Not started                        | None      | None     |
| 3. Agent adapters, execution providers and file and git routes | Not started                        | None      | None     |
| 4. CLI and SSH                                                 | Not started                        | None      | None     |
| 5. Web UI                                                      | Not started                        | None      | None     |
| 6. Desktop app, packaging and CI                               | Not started (hygiene commits only) | None      | None     |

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

> **Placeholder: stage not built.** Planned checks: `pnpm test` and `pnpm lint` on Windows and on
> Linux, the posix-invariance snapshot unchanged, every `ipcPath` user exercised against proven
> pipes on Windows, and a home outside the profile accepted, repaired or refused as the fork
> specified. Results: none.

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
