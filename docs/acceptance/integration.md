# Acceptance: chat mode and the Windows port on one branch

Renumbered on 2026-12-30: the fork application minors 37 to 109 became 47 to 119 (`docs/roadmap/upstream-merge.md` 2.1). Numbers written before that date were rewritten in place, so a build named in an earlier entry reported the old number, ten lower. The numbers this document gives for the two branches before they were joined on 2026-12-08 did not change.

Read again from 2027-01-02: since the fork protocol counter (`docs/roadmap/fork-protocol-counter.md`), application 28.n for n from 47 to 120 reads as fork n. The text below keeps its numbers.

The `integration` branch joins two lines of work that were built apart: `chat-mode` (account switching, chat mode, the responsiveness work and Shut down) and `windows-native` (the native Windows host). This file records how they were joined, what was run on the joined branch and what was not tested. Each line's own record stays where it was: `chat-mode.md`, `account-switching.md`, `responsiveness.md`, `shutdown.md` and `windows-native.md`.

## How the two were joined

- Merge `28bfa006` joins `chat-mode` at `907fd5a8` and `windows-native` at `15b3cee8`. Thirty-six files conflicted. Five fix commits follow it, from an independent review of the merge.
- Merge `226943e9` brings in the focus and dialog work (`bf63fc84`). Four files conflicted.
- Merge `c6c4fca7` brings in one acceptance record (`673ca079`). Nothing conflicted.

Both lines had taken the same application protocol numbers. No release was published with either, so the Windows entries moved up and chat mode kept its numbers:

| change | number before | number on this branch |
| --- | --- | --- |
| chat mode and Shut down, 28.47 to 28.67 | the same | the same |
| `prompt_too_long` | 28.37 on `windows-native` | 28.68 |
| `unsafe_repository` and `worktree_busy` with `open_handle` | 28.38 | 28.69 |
| host `platform` and `osBuild`, Windows file route refusals | 28.39 | 28.70 |
| `source_stranded` and accounts `path_busy` | 28.40 | 28.71 |
| proven host control (`challenge`, `shutdown`, `proof`) | 28.41 | 28.72 |
| the lean worktree list (`view=list`) | 28.58 on `chat-mode` | 28.73 |

`PROTOCOL.md` says the same in two notes. The runtime protocol stays 1.3.

## What the merge changed beyond choosing sides

- Calls that start a process in code that came from `chat-mode` now pass `windowsHide`, so nothing opens a window on a Windows desktop.
- A continue prompt is checked against the Windows command line limit before anything is stopped.
- Replacing an agent's JSON file retries a busy Windows rename three times, 50 ms apart.
- Shut down answers `unsupported` on a Windows host, and its helper refuses to run there. The entry was therefore hidden on Windows until its Windows part was built. Since P5 (2026-12-08) a local Windows host with application 28.74 or later offers it, see `shutdown.md`.
- The host archive build starts the agent capability probe through the launcher helper, so the Windows archive builds.
- A new account whose label names a renamed account's kept folder gets a folder of its own on every host.

## Checked by reading (2026-12-08)

- `28bfa006` has both parents. Files that only `chat-mode` had changed differ from `chat-mode` in nine files, each one named by the merge: the hidden process calls above and one call moved onto the shared agent launcher. Files that only `windows-native` had changed differ only by the new numbers and in two test files the merge adjusted. No file that neither side changed differs.
- No Windows number from before the join is left in source, tests or documents. The one remaining `minor: 50` is an arbitrary value in a POSIX fixture.

## Run on the joined branch (2026-12-08)

At `226943e9`, on this Windows 11 machine:

- Typecheck, lint and build exit 0. The lint step includes the hidden window check and the gate list check.
- `@puddle/shared`: 625 tests passed in 70 files.
- The daemon gate list (348 files) in three parts: 2,839 tests passed and 4 failed, all four in `test/runtime/controller/reconcile.test.ts`.
- `windows-pty-teardown.test.ts` passed (24 tests) and the four script self-tests passed (29 tests).
- The CLI gate list (62 files): 595 passed and 1 failed, in `test/transport/posix-invariance.test.ts`. The connector gate list (10 files): 56 passed.

At `226943e9`, in the WSL clone:

- Typecheck, lint and build exit 0.
- The whole suite in four parts: 8,281 tests passed and 9 failed, in 8 files. `pnpm test:e2e`: 26 passed and 1 failed.
- `web test/ports/forward-link.test.ts`, `daemon test/huddle/authoring/executable.test.ts`, `daemon test/updates/continuity/legacy-transition.test.ts`, `daemon test/agents/claude-code/transcript-io.test.ts` and the e2e file `e2e/updates/frontend-inspection.test.ts` fail on unmodified upstream as well.
- `daemon test/host/removal/coordinator-process.test.ts` and `daemon test/huddle/operations/spawns/cleanup-handoff.test.ts` failed with `SqliteError: database is locked` from the runtime memory ledger, and `daemon test/huddle/operations/spawns/feedback.test.ts` failed on its timing. All three pass and fail across runs of the same code. They were not run again alone.
- `cli test/transport/posix-invariance.test.ts` failed here too.

The two failures that were new, and their fixes:

- `reconcile.test.ts` gained four limit cases on `chat-mode` that type a POSIX `printf` into the owner's main terminal. On Windows that terminal is Node's REPL. The cases now type through `fixtureLine`, as the other owner tests do (`1f30d245`). `limit-owner.test.ts` had the same line. It was changed the same way, passes on Windows and joined the daemon gate list (349 files). Both files pass on Windows (19 tests) and on Linux. So a limit read from the screen is observed on a Windows owner in tests.
- The POSIX command snapshot pins every command a POSIX host receives. The dialog work changed one on purpose: the remote access probe also prints the selected release so the CLI can keep the answer. The snapshot was written again and differs in those two commands only (`8533821f`). The test passes on Windows and on Linux.

At `c6c4fca7`, on Windows, with two development archives built from the branch (0.5.11 and 0.5.12, an unpinned Node, never to be published):

- The archive build exits 0 and its smoke tests pass: the daemon reports protocol 28.73, the supervisor and the hidden launcher start, and SQLite and the pseudo console load.
- `e2e/windows-local.test.ts`, `e2e/windows-removal.test.ts` and `e2e/windows-upgrade.test.ts` each pass, run alone.
- Afterwards no Puddle process and no scheduled task was left, and the window watcher logged no new window during any Windows run.

At `c6c4fca7`, in the WSL clone, browser checks one after another against one headless UI preview, all passing:

- `perf-popups.mjs`: medians event to node and node to end of appear of 61 and 97 ms for the Settings dialog, 29 and 98 for the New agent dialog, 14 and 95 for the Layouts popover and 21 and 91 for the host menu, 17 frames in 300 ms and a longest frame of 17 ms for each.
- `perf-focus.mjs`: 5 6 5 6 5 requests and 0 shell renders per focus in both themes.
- `perf-dialogs.mjs`: New agent 36 and 42 ms with 0 workspace renders, Continue on 35 to 49 ms, Sign in 8 to 21 ms, and Remote & Sync's last status 15 and 16 ms after the click.
- `shutdown.mjs`, `chat-settings.mjs` and `migration-preflight.mjs`.
- Afterwards no preview server, browser or test helper was left running in WSL.

## Run with Shut down on native Windows (2026-12-09)

Shut down for a native Windows host was built on this branch after the join. Its own record, with what each part proves, is `docs/acceptance/shutdown.md`. The runs below are whole runs of the branch, not of the changed files alone.

At `ee88792f`, on Windows, the whole run passed except two files. `test/host/startup/posix-invariance.test.ts` and `test/host/startup/posix-supervision-invariance.test.ts` replaced the whole supervisor marker module with a stand-in, and the new journal reads one more value from that module when it loads. Both now keep the module's other exports (`cc12a605`). Nothing else in them changed.

At `3b939cce`, on this Windows 11 machine:

- Typecheck, lint and build exit 0. Both development archives were built again from this commit (0.5.11 and 0.5.12).
- `@puddle/shared`: 631 tests passed in 70 files.
- The daemon gate list (357 files) in three parts: 2,969 tests passed and none failed.
- `windows-pty-teardown.test.ts` passed (24 tests) and the script self-tests passed (29 tests).
- The CLI gate list (71 files): 688 passed. The connector gate list (10 files): 56 passed.
- `e2e/windows-local.test.ts`, `e2e/windows-removal.test.ts`, `e2e/windows-shutdown.test.ts` and `e2e/windows-upgrade.test.ts` each pass, run alone. `windows-shutdown` shuts a scratch home down, starts it again and shuts it down a second time, and checks that the daemon ended by its own close each time.
- Afterwards no Puddle process and no scratch home was left, and the window watcher logged no new window during the run.

At `3b939cce`, in the WSL clone:

- Typecheck, lint and build exit 0.
- The whole suite in four parts: 8,439 tests passed and 6 failed, in 5 files. `pnpm test:e2e`: 26 passed and 1 failed.
- `web test/ports/forward-link.test.ts`, `daemon test/huddle/authoring/executable.test.ts`, `daemon test/updates/continuity/legacy-transition.test.ts` and the e2e file `e2e/updates/frontend-inspection.test.ts` fail on unmodified upstream as well.
- `daemon test/huddle/controller/removal.test.ts` failed with `SqliteError: database is locked` from the runtime memory ledger, and `daemon test/runtime/lifecycle/agent-launch.test.ts` failed on a wait that timed out. Both kinds pass and fail across runs of the same code. They were not run again alone.
- `cli test/transport/posix-invariance.test.ts` passed without a new snapshot.

At `3b939cce`, in the WSL clone, browser checks one after another against one headless UI preview, all passing:

- `shutdown.mjs`: the dialog opens from Settings, the command palette and the host menu with medians event to node and node to end of appear of 12 and 97, 38 and 95, and 18 and 96 ms for the ordinary review, and 11 and 99, 37 and 104, and 18 and 92 ms for the Windows review. Its height holds at 658 px and at 700 px on Windows. A second Start after a refused one fails in 137 to 175 ms.
- `chat-settings.mjs` and `migration-preflight.mjs`.
- `perf-focus.mjs`: 5 6 5 6 5 requests and 0 shell renders per focus in both themes.
- `perf-dialogs.mjs`: New agent 39 and 38 ms with 0 workspace renders, Continue on 36 to 49 ms, Sign in 13 to 24 ms, and Remote & Sync's last status 20 and 15 ms after the click.
- `perf-popups.mjs`, run last: 61 and 107 ms for the Settings dialog, 30 and 94 for the New agent dialog, 14 and 95 for the Layouts popover and 22 and 101 for the host menu, 17 frames in 300 ms and a longest frame of 17 ms for each.
- Afterwards no preview server, browser or test helper was left running in WSL.

## Review leftovers (2026-12-09)

Small items the reviews of the join and of Windows Shut down left open, each in its own commit after `9d5630ee`.

- A Windows upload whose name Windows cannot store (`CON.txt`, `f.txt:stream`, `trailing.`, `sub\NUL`) is refused with `400 invalid_name` before an earlier part of the same upload touches an existing file. Its bytes and modification time stay the same and nothing else is created (`f774d8d7`). The code already did this. With the name check taken out, the four new cases failed.
- The Windows record now says that a label whose folder a renamed account holds gets a folder of its own and answers 201, as `eec9049b` made it. `CHANGELOG.md` already had that line.
- The hidden window check now sees an inline `promisify(execFile)(…)` call and walks `packages/*/e2e` with the test files (`52407336`). Both new self-tests failed first. It then reported 36 calls in 25 test and end-to-end files, among them `host/shutdown/entry.test.ts` and `e2e/shutdown-detached.test.ts`. Each now passes `windowsHide: true` and the baseline did not grow. The commit message says 24 files, which is one short.
- The host archive layout lists `RUNTIME_AGENT_CAPABILITIES.json` (`bcb70558`). The build writes it on every platform and the Windows stage held it. The layout check only reports listed files that are missing and forbidden files that are present, so the unlisted file passed unseen. Its pinned test failed first. No Linux archive was built.
- `pnpm typecheck` now also checks `packages/cli/e2e` (`61260556`, `typecheck:e2e`). That found six errors, five of them from before this work: four imports of the ConPTY helper script without types and a read of `reply.pid` on a union in `windows-removal`. The sixth was fork's options type, which lacks `windowsHide`, after the item above. The commit message says seven. `packages/cli/test` is not checked. It has six errors in five files: an import without its `.js` extension, two spawn mocks whose type does not fit, an `afterEach` that returns a value, a `Buffer` used as a fetch body and an untyped script import.
- Tests that this fork added now remove their temporary folders (`56cb0163`): the shared and daemon supervisor tests, the migration carry, chat project, Windows PTY and compilation tree tests and the host Shut down daemon test. A new helper, `shared/test/helpers/temporary-dirs.ts`, removes only what it made, plus on POSIX the socket folders `ipcPath` gave those homes under `/tmp`. Its own tests failed first. The migration carry and chat project route tests pass on Windows and joined the daemon gate list (359 files).
- `connect.test.ts` on Windows (`7b6a636e`): the product was right to refuse that home. The test made the host home itself and wrote into it before the daemon started, in a temporary folder whose inherited permissions on this machine let other accounts modify it, and outside the profile the process guard gives each worker. Once Puddle creates the home first, the suite fails with `spawn EFTYPE`, because the fake ssh is a script started by its shebang. That suite is skipped on Windows with its reason, `ssh-windows-client.test.ts` covers a Windows client, and the file joined the CLI gate list (72 files).
- The frontend Shut down fixture spent 7.5 s of its 7.6 s in the first `ipcPath` of its home: a home outside the user's profile has its permissions checked through PowerShell once per process. A home inside the profile, as the default one is, is not checked. A home set outside it with `PUDDLE_HOME` pays this once in each process that opens it, and was not changed here. The fixture now makes its home inside the worker's profile on Windows (`d2b85d4b`). `engine.test.ts` took 210 s of test time, and it and `detached.test.ts` now take 6 s together.

Temporary folders, counted before and after:

- On Windows the daemon, CLI and connector projects already run inside a per-run temporary folder that the process guard removes at the end, so they leave nothing behind unless a run is cut short. Only `@puddle/shared` has no guard. A whole run of it left 13 folders before (7 `puddle-supervision-` and 6 `puddle-supervision-v2-`), and none after. The 13 from that run were removed.
- In WSL, the files this fork added that make temporary folders left 26 `puddle-home-`, 26 `puddle-repo-`, 9 socket folders and one `puddle-probe-unused` before the fix. `puddle-home-` and `puddle-repo-` come from upstream's `fixture()` and `makeRepo()` helpers, which have no way to close their database or remove their folders. The shared project and the supervisor, carry and Shut down daemon files now leave nothing.
- Proposal for upstream's tests, not built: give POSIX runs the same per-run temporary folder the Windows guard makes, set as `TMPDIR` in a global setup and removed in its teardown. It was not built because a socket that a test places inside its temporary home would get a path about 20 characters longer, and a Unix socket path has a limit of 108 bytes, so it could change what tests observe.

Run at `d2b85d4b`, on this Windows 11 machine:

- Typecheck, lint and build exit 0. Both development archives were built again (0.5.11 and 0.5.12), and the staged layout check passed with the new entry.
- `@puddle/shared`: 633 tests passed and 17 skipped in 72 files. The touched daemon gate files and the gated importers of changed helpers: 113 passed in 11 files. `windows-pty-teardown.test.ts`: 24 passed. The touched CLI gate files and the importers of the Shut down fixture: 89 passed in 8 files. Script self-tests: 31 passed.
- `e2e/windows-removal.test.ts` passed, run alone.
- `host/shutdown/entry.test.ts` and `host/shutdown/daemon.test.ts` fail on Windows with or without these changes. Both drive a POSIX supervisor (systemd and nohup) and neither is on the gate list.

Run at `d2b85d4b`, in the WSL clone:

- Typecheck, lint and build exit 0. Script self-tests: 31 passed.
- `@puddle/shared`: 585 passed and 65 skipped in 72 files, with no new entry in `/tmp`.
- 22 touched daemon files and importers of changed helpers: 105 passed. The five update continuity files: `legacy-transition.test.ts` failed as it does on upstream, the others passed or were skipped.
- 14 touched CLI files and importers: 181 passed. `pnpm test:e2e`: 26 passed and 1 failed, the known `e2e/updates/frontend-inspection.test.ts`. `e2e/shutdown-detached.test.ts` passed.

Not run: `packages/web/e2e/mobile-fixture.ts` (the mobile check needs a browser), and the update continuity tests on Windows, which are POSIX only.

### N1 review fixes

- Four test hooks removed their folders only after awaited teardown steps, so a rejected step left the folder behind: `chat-projects-routes.test.ts`, both supervisor files and `host/shutdown/daemon.test.ts`. The removal now runs in a `finally` block (`8a531dec`).
- `typecheck:e2e` now checks `packages/cli/test` as well as `packages/cli/e2e` (`daad1de3`). The six errors listed above are fixed without changing what a test observes. The untyped script import was a root directory error, and the root directory is now the repository.
- `component-versions.test.ts` fails two tests on Windows with or without the change, because it makes symbolic links. It is not on the gate list.

Run at `daad1de3`, on this Windows 11 machine:

- Typecheck, lint and build exit 0. Script self-tests: 31 passed.
- `@puddle/shared`: 633 passed and 17 skipped. The four touched daemon gate files with `file-transfer.test.ts`: 51 passed. The touched CLI gate files and the importers of the Shut down fixture: 10 files, 108 passed.
- `puddle-*` folders in the temporary directory: 1004 before and 1004 after these runs.

Run at `daad1de3`, in the WSL clone:

- Typecheck, lint and build exit 0. Script self-tests: 31 passed.
- `@puddle/shared`: 585 passed and 65 skipped. The four touched daemon files: 34 passed. The same 10 CLI files: 109 passed and 1 skipped, the Windows only npm case.

### Whole runs after the leftovers

Run at `c4036474`, on this Windows 11 machine:

- Typecheck, lint and build exit 0. Both development archives were built again.
- `@puddle/shared`: 633 tests passed. The daemon gate list: 359 files, 2,997 tests passed, none failed. `windows-pty-teardown.test.ts`: 24 passed. The CLI gate list: 72 files, 692 tests passed. The connector: 56 passed. Script self-tests: 31 passed.
- The four end-to-end files passed (`windows-local`, `windows-removal`, `windows-shutdown`, `windows-upgrade`).
- No Puddle process was left running, and the window watcher logged no new window.

Run at `c4036474`, in the WSL clone:

- Typecheck, lint and build exit 0.
- The whole test run in four parts: 8,440 tests passed and 8 failed in 7 files. Five of the files fail the same way on upstream or on this machine before this work: `web test/ports/forward-link.test.ts`, `daemon test/huddle/authoring/executable.test.ts`, `daemon test/updates/continuity/legacy-transition.test.ts` (2 tests) and `daemon test/agents/claude-code/transcript-io.test.ts`. The other three are the known timing failures: `huddle/controller/removal.test.ts` and `huddle/operations/spawns/cleanup-handoff.test.ts` with `SqliteError: database is locked`, and `runtime/lifecycle/agent-launch.test.ts` with a wait that timed out.
- `pnpm test:e2e`: 26 passed and 1 failed, the known `e2e/updates/frontend-inspection.test.ts`.
- No node process was left running.

No browser check was run, because nothing in `packages/web/src` changed.

## Chat mode and switching on Windows (2026-12-09)

Work to make chat mode and account switching hold on a native Windows host. Each package has its own entry below.

### W1: the switching tests on Windows

No product code and no test changed. Each switching test file ran alone on this Windows 11 machine at `8af0815c`, through `node node_modules/vitest/vitest.mjs run --project daemon <file>` with the `CLAUDE*` and `ANTHROPIC*` variables unset. A file that failed ran three times, with the same result each time. Classes: B is a fixture that cannot run on Windows, C is POSIX by design, D is a part the product does not have on Windows yet.

| file | Windows | cause and class |
| --- | --- | --- |
| `agents/accounts/carry-files.test.ts` | 9 passed | joined the gate |
| `agents/accounts/link-dir.test.ts` | 7 passed | joined the gate |
| `agents/accounts/shared-links.test.ts` | 13 passed, 3 failed | C: the three case cases make `Review` and `review` side by side, which NTFS folds into one name (`EEXIST`, and an `lstat` of the old name still finds the new one) |
| `agents/claude-carry.test.ts` | 16 passed | joined the gate |
| `agents/claude-limit.test.ts` | 13 passed | joined the gate |
| `runtime/controller/session-limit.test.ts` | 7 passed | joined the gate |
| `runtime/execution/limit.test.ts` | 6 failed | B: the fake `claude` is a `#!/bin/sh` script on a POSIX `PATH`, so the version check cannot run it and the owner reports `native_sync` `fallback` where the test expects `full` |
| `runtime/state/limit.test.ts` | 3 passed | joined the gate |
| `sessions/migration/auto-continue-coordinator.test.ts` | 31 passed | joined the gate |
| `sessions/migration/auto-continue-owner.test.ts` | 2 failed | B: the fake `claude` is a `#!/bin/sh` script with no Windows extension on a `:` separated `PATH`, so creating the session answers `agent_not_installed`. That `PATH` has no `git.exe` either. D behind it: the check before a switch answers `unsupported_platform` and the continue adapter runs `/bin/sh` |
| `sessions/migration/auto-continue.test.ts` | 2 passed, 13 failed | B: target selection asks a `#!/bin/sh` fake `claude` for login and usage, so no account has a known capacity |
| `sessions/migration/carry.test.ts` | 5 passed | already on the gate |
| `sessions/migration/continue-prompt.test.ts` | 9 passed | joined the gate |
| `sessions/migration/launch-options-fallback.test.ts` | 9 passed | joined the gate |
| `sessions/migration/owner.test.ts` | 2 failed | B: `liveMigration` starts the test daemon with a POSIX `PATH`, so `git.exe` is missing and creating the session answers `500 internal` (`spawn git ENOENT`, seen in the daemon's standard error with a scratch copy of the set up that was then deleted). D behind it: its second case needs the process check before a switch |
| `sessions/migration/preflight-owner.test.ts` | 1 failed | D: a live owner on win32 answers `unsupported_platform` with no process list |
| `sessions/migration/preflight.test.ts` | 25 passed | joined the gate |
| `sessions/migration/service.test.ts` | 39 passed | joined the gate |
| `sessions/migration/task-carry.test.ts` | 4 passed | joined the gate |

- The twelve passing files joined the daemon gate list (371 files). Run together with `carry.test.ts`, the thirteen passed 177 tests on Windows.
- `carry-files.test.ts` and `claude-carry.test.ts` make symbolic links. They passed here because Developer Mode is on. This set aside the critic's rule that the gate never relies on that mode. The W1 review fixes below remove that dependency from both files.
- No failure points at a product fault on Windows. Every failure is a POSIX fixture, a case sensitive file system or the missing Windows process check.
- `owner.test.ts`, `auto-continue-owner.test.ts` and `preflight-owner.test.ts` are the only tests that run the whole switch through a real daemon and real owners, and none of them can run on Windows yet. So the full stop, adopt and resume sequence has still not run on Windows. (W9 below runs `owner.test.ts` and `auto-continue-owner.test.ts` on Windows, and W2 ran `preflight-owner.test.ts`.)
- In the WSL clone the same nineteen files passed, 219 tests.
- Afterwards no test process was left running on either system.

### W1 review fixes

The review found that the two gated carry files relied on Developer Mode, which the critic's sweep rule forbids for the gate. A new test helper, `test/helpers/links.ts`, removes that dependency.

- Folder links in `carry-files.test.ts` and `claude-carry.test.ts` are now junctions on Windows (`linkDirectory`), which need no extra rights. Two tests that mixed a folder link with a file link were split, so the folder half always runs.
- The three file link cases skip on Windows only when `fileLinksAvailable()` gets `EPERM` from a probe link. Any other error fails the run. The reason is written in both files. They run on this machine, where Developer Mode is on, and always off Windows.
- Both files now remove their temporary folders after each test. Before, each run left its `puddle-carry-files-*` and `puddle-cc-carry-*` folders behind off Windows.
- `helpers/links.test.ts` joined the daemon gate list (372 files). It failed first with the helper missing, then passed.
- The record above no longer claims a count of other gated files that need Developer Mode. Some do, for example `huddle/definitions.test.ts` and `updates/remote/staging.test.ts`. `docs/acceptance/windows-native.md` now says the daemon gate as a whole still assumes that mode. Converting those files is outside W1.

Run on this Windows 11 machine: typecheck and lint exit 0. `links`, `carry-files` and `claude-carry` alone: 6, 10 and 17 passed. With `link-dir`, `migration/task-carry` and `migration/carry`: 6 files, 49 passed. In the WSL clone: typecheck and lint exit 0, the three files 33 passed. No test folder was left in either temporary directory and no test process was left running.

Not tested: a Windows machine with Developer Mode off. The skip is shown only with an injected `EPERM`, and the junction cases are shown to pass here, where symlinks are also allowed.

### W2: the check before Continue on reads the Windows process table

The check before a switch no longer answers `unsupported_platform` on Windows. It reads one fresh snapshot of the shared hidden `Win32_Process` worker that the port scanner already uses (`sessions/migration/windows-processes.ts`), bounded at 8 s, and lists what a switch would end as it does on Linux. A child created before its recorded parent is not followed, a terminal's root must have a creation time no later than the owner's state read, console hosts (`conhost.exe`, `OpenConsole.exe`, `puddle-conpty.exe`) are not listed, and Puddle's status line in its encoded PowerShell form counts as a Puddle helper. A failed or late read answers `inspection_failed`, so automatic continue does not switch and says "Puddle could not check for background processes, so it did not switch." No wire, runtime protocol or web change. `unsupported_platform` stays in the schema for older hosts.

Test first, on this Windows 11 machine:

- `preflight-ps.test.ts` pins the POSIX `ps` file, arguments and options and its choice on linux and darwin. It passed before `preflight.ts` changed and still passes. Its win32 case (one `listWindowsProcesses({ fresh: true })`, no `ps`) failed on the old code because the reader was never called.
- `preflight.test.ts` (Windows table cases), `windows-processes.test.ts` and four new `auto-continue-coordinator.test.ts` cases failed first: 13 and then 4 failures, each because the old code answered `unsupported_platform` or never read the table. The coordinator cases switch when the table shows nothing, refuse with one notice when a background command runs or the reader fails, and count reader calls: none over ten seconds of the two second poll while the turn runs (at least five polls), one when it ends, none in the next twenty seconds.
- `preflight-owner.test.ts` now types its job through `fixtureLine`: a hidden Node child spawned from the REPL on Windows, ended through the REPL's own handle. Against a real owner and the real table it passed in 16.5 s. With the old `preflight.ts` it failed with `unsupported_platform`.

Runs: on Windows typecheck, lint and build exit 0, and the ten files touched or importing the changed modules (`preflight`, `preflight-ps`, `preflight-owner`, `windows-processes`, `auto-continue-coordinator`, `migration/service`, `managed-helpers-posix-invariance`, `stable-node`, `windows-hook-commands`, `runtime/execution/assets`) passed 176 tests. In the WSL clone typecheck and lint exit 0, the whole `sessions/migration/` folder with the same neighbours and `claude-prompt-hook` passed 217 tests in 18 files (24 Windows-only cases skipped, as before), and the CLI `posix-invariance` test passed with no snapshot change. `preflight-owner` and `windows-processes` joined the daemon gate list (375 files).

Cost of one read, measured from a hidden scratch script against the built shared module on this machine (about 426 processes, five rounds of one cold and five warm reads): 1.80 to 1.88 s cold and 0.49 to 0.56 s warm. That is slower than the 0.4 s and 0.1 s in the worker's header, which were measured with fewer processes. The read runs when the dialog opens and once per limited turn that has ended, never on a timer, and the worker exits after 30 s idle.

Not tested:

- A real `claude` on Windows with real background work: Bash tool children, a subagent, MCP servers started through `cmd /c npx` or through a `.cmd` shim. A server the configured command does not match is listed as a process, which blocks automatic continue rather than allowing it.
- Which shell a real Windows `claude` starts the status line through. Recognition of the encoded form inside `cmd` and as PowerShell's own command line is shown with synthetic command lines only.
- A real usage limit on Windows. Automatic continue acting end to end with a fake `claude` is covered by W9 below.
- The 8 s bound against a real slow worker. It is shown with fake timers only.
- A recycled terminal pid on a real host. Where the ConPTY helper runs it holds each PTY root open, so the pid cannot be reused while the terminal lives. Without the helper a root that exited and was reused before the owner noticed is still taken for the terminal.
- The dialog in a browser. Its wording did not change.

### W2 review fixes

A review of W2 found four things. All four held when checked against the code, and each is fixed in its own commit, test first.

- Automatic continue no longer switches by itself on Windows. W2 let it stop a session there, but a switch that fails after the stop (a busy or unlinkable conversation store, a continue message `cmd.exe` refuses) still leaves the session stopped, which W3 and W4 are to fix. Each limit on a Windows host now raises one notice, "Puddle does not yet switch by itself on Windows, where a switch that fails could leave the session stopped.", before any preflight, so no process table is read. `WINDOWS_AUTO_SWITCH` in `auto-continue.ts` is the switch W3 and W4 turn on. The manual dialog keeps its Windows review. A new coordinator case failed first (it switched) and passes now. The Windows cases that switch, refuse or count reader calls inject the switch on.
- Windows never re-parents an orphan, and the stop ends everything on a terminal's console, so a background server whose launcher exited was below no root and was not shown. The table does not say which console a process is on, so the check now answers `inspection_failed` when any process created since the earliest live terminal root has lost its parent, or has a parent whose pid names a younger process, unless it is a GUI programme (its PE subsystem) or Puddle's own helper. More than 16 such processes refuse without reading their images. On this machine 16 of 433 processes were orphans, 15 of them older than six hours and the one recent one a GUI programme, so the rule refuses rarely here. Three preflight cases failed first and pass now. A real owner on Windows whose terminal leaves a detached orphan now answers `inspection_failed`. With the check taken out it answered an empty list. That case skips off Windows, where orphans are re-parented and `ps` rows carry no creation time.
- A terminal root is now bounded by the time just before the owner is asked for its state, in the dialog and inside the stop queue (the review gets that time from `RuntimeControls.stop`), not when the reply arrived. A controls case, a migration service case and a preflight case with the clock moving during the request failed first and pass now.
- The read's bound is now 17 s: a fresh snapshot may first wait for a query another caller started, and the worker bounds each query at 8 s. A read that waited 8.9 s in all was refused before and passes now.

Runs on this Windows 11 machine: typecheck, lint and build exit 0. The ten gated files touched by or importing the changed modules (`preflight`, `preflight-ps`, `preflight-owner`, `windows-processes`, `auto-continue-coordinator`, `migration/service`, `runtime/controller/controls`, `host/removal/runtimes`, `host/shutdown/real-controls`, `managed-helpers-posix-invariance`) passed 152 tests. In the WSL clone typecheck and lint exit 0, the `sessions/migration/` folder with every importer of the changed modules passed 236 tests in 23 files (1 skipped, the Windows orphan case), and the CLI `posix-invariance` test passed with no snapshot change. No gate list changed. No test folder was left in either temporary directory and no test process was left running.

Not tested:

- A real orphan on a terminal's own console. Node ends a non-detached child when its parent exits, so the real-owner case uses a detached one, which is off the console: it shows the rule failing closed on the real table, not that the stop would have ended that process.
- How often the orphan rule refuses on a machine running real Claude sessions for hours. The figure above is this machine's table at one moment.
- Automatic continue on Windows end to end. It was held off until W3 and W4, and W4 below turns it on. W9 runs it end to end with a fake `claude`.
- The exact console members of a terminal. Reading them through the owner's ConPTY helper would replace the orphan rule, but needs a runtime protocol change. (W8 below reads them through the daemon's own helper instead, with no protocol change, and keeps the orphan rule only as the fallback.)

### W3: a switch never leaves the session stopped

A switch that fails after it stopped the session and before the other account's launch now resumes the session on its own account, without the continue message, and answers 409 "… The switch was not done and the session continues on the original account." If that resume fails too, the session stays stopped on its own account, resumable by hand, and the message says so. This holds on every host. On Windows the switch also checks before stopping anything that both accounts can hold a junction to the shared store (a junction made under a staged name and removed at once, about 3.6 ms for both accounts on this machine), and refuses with nothing stopped where a volume cannot. After the stop a busy store is tried again after waits of 200, 400, 800, 1600 and 1500 ms, never by copying. Linux and macOS probe nothing and retry nothing. No wire change and no protocol bump: the existing `migration_unsupported` code carries the new message, and an error that is not an ApiError is never repeated. `WINDOWS_AUTO_SWITCH` stayed off until W4, which removed it.

Test first, on this Windows 11 machine:

- `conversation-share.test.ts`: eight new cases (the probe, its refusals, adoption into the target, a target link missing after an earlier adoption, nothing on disk) failed with `probeLinks` and `adoptInto` missing, then passed with real junctions.
- `migration/service.test.ts`: twelve new cases. Eight failed first: a busy store that frees on the third attempt was refused (the old code made one pass), an account that cannot hold a junction did not refuse before the stop, and the cases that expect a resume on the source got the old 409 with the session left stopped. Two passed before and after: a busy probe that goes on, and the POSIX case that pins the unchanged calls of a successful switch. Two came later: a session already exited is not started by a failed switch (failed with that guard taken out, passes with it), and the legacy stop also resumes on the source (not run against the old code).
- `auto-continue-coordinator.test.ts`: one case shows a switch that stayed on its account is recorded `failed` with one notice and not tried again over five polls. It needs no coordinator change, so it did not fail before beyond the missing `stay.ts` import.

Runs: on Windows typecheck, lint and build exit 0, and the nine gated files touched by or importing the changed modules (`conversation-share`, `migration/service`, `auto-continue-coordinator`, `continue-prompt`, `task-carry`, `carry`, `launch-options-fallback`, `preflight`, `http/accounts-routes`) passed 206 tests (5 skipped, the existing POSIX-only share cases). In the WSL clone typecheck and lint exit 0, the `sessions/migration/` folder with `conversation-share`, `accounts-routes`, `chat-archive`, `claude-launch-settings`, `transcript/continuity`, `launch-options`, `pre-launch` and the daemon `integration/e2e` test passed 348 tests in 21 files (8 skipped), and the CLI `posix-invariance` test passed with no snapshot change. No gate list changed: every touched file was already listed. No test folder was left in either temporary directory and no test process was left running.

Not tested:

- A real junction still busy after a real `claude` stops (an antivirus scanner or indexer), so whether 4.5 s is enough on the owner's machine. Busy and unlinkable are injected.
- A resume with a real `claude` on the second account from the shared junction store, and on the first account after a refused switch. W9 runs both through a real daemon and real owners on Windows, with a fake `claude`.
- A failed or uncertain launch on the other account is still left there, stopped, for an explicit Resume, as before. W4 is to refuse a continue message `cmd.exe` would refuse before the stop, which is that path's likeliest cause on Windows.
- `owner.test.ts` and `auto-continue-owner.test.ts`, the only switch tests through a real daemon and real owners, could not run on Windows here (class B in the W1 table). W9 makes them run there.
- No Windows end-to-end file covered a switch here. W9's `owner.test.ts` and `auto-continue-owner.test.ts` now do, with real owners and a fake `claude`.

### W3 review fixes

A review of W3 found four points. Each fix below came test first.

- A target launch refused before it could start left the session stopped on the target, because the switch counted any failure inside the launch call as a launch. It now counts one only once the independent launcher has recorded its launch intent (the selected owner changed) or the legacy backend reached its spawn (the switch's guard now also runs there, just before it). Anything earlier (the guard refusing because the target was logged out, a stored launch option, admission, the provider's protocol check) moves the account back and resumes on the source. In `migration/service.test.ts` five new cases failed first (the session stayed stopped, or the old error came back) and one existing case, the carry rolled back before admission, failed on its new expectation. Three existing cases that mean a launch that may have started now record launch intent before they fail, and the `admitted=false` case expects the resume on the source. A launch that may have started still stays on the target (two new cases).
- On Windows an adoption that moved the source's store into the shared store and was then refused both the staged link and the way back threw, leaving the source without its link, and the switch then claimed to resume on a source that could not see the conversation. The adoption now links the old name to the shared store directly, or leaves it for a later pass when that is refused too, and never throws for it. Before resuming on the source the switch checks that the source sees the conversation, relinks the source account when it does not, and launches nothing when it still does not, answering that the session could not be resumed. Two new `conversation-share.test.ts` cases (rename and link refusals injected) failed first with the EBUSY thrown out of the adoption. Two new `migration/service.test.ts` cases failed first: no relink was asked for, and the old message came back with nothing checked.
- The probe before the stop wrote its staged junction into an account's config dir when the store parent did not exist yet, without the check that Puddle created that dir, and a crash left it where reconcile never looks. The probe now runs only in each account's store parent (created empty if missing, as a first adoption would), refuses with `unlinkable` and nothing written for a config dir outside the profiles directory or a store parent that is a link, and reconcile's staged-link sweep covers a leftover. In `conversation-share.test.ts` two new cases failed first (both probes answered `linked` and wrote), the existing probe case failed on its changed expectation (the target's store parent now exists, empty), and a new case shows reconcile removes a probe link left in a store parent.
- The busy retry holds the daemon's single lifecycle lock for up to 4.5 s of waits plus six adoption attempts, so every other session's create, Resume, auto-resume and stop waits behind it. Checked in `sessions/service.ts`: all of them take the one `native-conversation-switch` key. Kept as an accepted cost and now stated in SPEC §5 and the plan's Deviations: the store is busy only while a scanner or indexer holds it, and giving up when unrelated work queues would leave the owner's switch undone. No code change.

Runs after the fixes: on Windows typecheck, lint and build exit 0, and the nine gated files touched by or importing the changed modules (`conversation-share`, `migration/service`, `auto-continue-coordinator`, `continue-prompt`, `task-carry`, `carry`, `launch-options-fallback`, `preflight`, `http/accounts-routes`) passed 219 tests (5 skipped, the existing POSIX-only share cases). In the WSL clone typecheck and lint exit 0, the `sessions/migration/` folder with `conversation-share`, `accounts-routes`, `chat-archive`, `claude-launch-settings`, `transcript/continuity`, `launch-options`, `pre-launch` and the daemon `integration/e2e` test passed 361 tests in 21 files (8 skipped), and the CLI `posix-invariance` test passed with no snapshot change. No wire change, no protocol bump, no gate list change. No test folder was left in either temporary directory and no test process was left running on either system.

Not tested:

- A real launch refused before its intent on a real host (a logged-out target, no usable service manager). The refusals are injected through the fake launch.
- A real rename back refused after a real store move. The refusals are injected through a mocked `fs`, on real junctions on Windows.
- When the relink of the source is refused too, the session stays stopped and a Resume by hand finds the conversation only once a later pass relinks the account (another switch's resume or the next daemon start's reconcile).
- How long the lifecycle lock is really held on the owner's machine while a store is busy.

### Whole runs after W1 to W3

Run at `84a59fcc`, on this Windows 11 machine:

- Typecheck, lint and build exit 0. Both development archives were built again.
- `@puddle/shared`: 633 tests passed. `windows-pty-teardown.test.ts`: 24 passed. The CLI gate list: 72 files, 692 tests passed. The connector: 56 passed. Script self-tests: 31 passed.
- The four end-to-end files passed (`windows-local`, `windows-removal`, `windows-shutdown`, `windows-upgrade`).
- The daemon gate list is now 375 files and runs in three parts. The first two parts passed at once (1,064 and 1,215 tests). The third part was run four times and passed once, with 961 tests passed and none failed in 441 seconds. That makes 3,240 tests passed over the three parts.
- The three red runs of the third part were slow runs, and every failure in them was a timeout. The first took 928 seconds and four files failed (`http/projects-routes`, `huddle/triggers/custom/worker`, `huddle/triggers/git/reconcile`, `huddle/triggers/git/state`: a 60 second hook and test timeout and a `git init` that was cut off). The second took 587 seconds and one test failed (`runtime/windows-daemon`, a process table query past its 8 second bound). The third took 1,374 seconds and eight files failed the same ways. Each of those files then passed alone three times, and none of them is touched by W1 to W3. The 18 test files this batch gated or changed passed alone in 104 seconds (275 tests). A load sample taken every 20 seconds through the clean run shows nothing unusual. No sample was taken during a slow run, so what slowed the machine then is not known.
- No Puddle process was left running after any run, and the window watcher logged no new window.

Run at `84a59fcc`, in the WSL clone:

- Typecheck, lint and build exit 0.
- The whole test run in four parts: 8,510 tests passed and 7 failed in 6 files. Three of the files fail the same way on upstream or on this machine before this work: `web test/ports/forward-link.test.ts`, `daemon test/huddle/authoring/executable.test.ts` and `daemon test/updates/continuity/legacy-transition.test.ts` (2 tests). The other three are the known timing failures: `huddle/controller/removal.test.ts` and `huddle/controller/adoption.test.ts` with `SqliteError: database is locked`, and `runtime/lifecycle/agent-launch.test.ts` with a wait that timed out. `huddle/controller/adoption.test.ts` then passed alone (7 tests).
- `pnpm test:e2e`: 26 passed and 1 failed, the known `e2e/updates/frontend-inspection.test.ts`.
- No node process was left running.

No browser check was run, because nothing in `packages/web/src` changed.

### W8: the check before a switch reads each terminal's console

On Windows the check before a switch now asks the daemon's own ConPTY helper, `puddle-conpty.exe`, which processes are on each live terminal root's console. Two verbs were added to its line protocol. `console` finds the root's headless conhost, holds both processes by handle and answers `other` for a root created after the bound (the state read plus 100 ms) or one whose console is not a headless host, `gone` for a root that has exited and `none` when no host can be proven. `members` attaches to that console for a moment through the root, reads `GetConsoleProcessList` and detaches. It reads no input, writes no output, sets no title and sends no control event, and the helper ignores Ctrl+C and Ctrl+Break while attached. The greeting stays `ready 3`: an older helper answers `error usage` to both verbs, which counts as no answer.

The rule chosen is the union. The check lists what the tree walk below each root finds, as before, because the table cannot tell which hidden or GUI children end with their launcher's job, and adds each console member the stop would end (what `consoleTargets` in `conpty-teardown.ts` selects: not a GUI programme, not started by one, not the root) with its own descendants. A member is matched to its table row by pid and creation time within 1 ms, so a member that exited or whose pid was reused is left out. An orphan elsewhere on the machine is no longer considered. A root that has exited by the time its console is read answers `inspection_failed`, as a missing root did before. W2's orphan rule now runs only when the helper cannot start or answer for a root. No wire shape changed: application protocol 28.75 and runtime protocol 1.3 stay. `WINDOWS_AUTO_SWITCH` stayed off here (W4 removed it). Linux and macOS read nothing new.

Test first, on this Windows 11 machine:

- `pty/conpty-helper.test.ts`: the fake-helper cases for `consoleOf` failed with `consoleOf is not a function`. A real case has a second helper read a console the first helper's PTY owns, by its root alone: the same host and members as the whole scan, `other` for a bound before the root, `none` for a process on its own console, `gone` once the root ended, and the terminal still echoes after the read.
- `sessions/migration/windows-consoles.test.ts` (new, added to the daemon gate list, now 376 files): failed on the missing module.
- `sessions/migration/preflight.test.ts`: seven new cases (a console orphan and its child listed, an orphan elsewhere not refusing, the fallback, an exited root, the read's bound, a member that exited or was reused, a stable fingerprint). Against the old code the cases that rely on the reading failed, with `inspection_failed` where an empty list or the orphan was expected.
- `sessions/migration/preflight-owner.test.ts`: a real owner's terminal runs `cmd /c start /b node orphan.js`, and `cmd` exits. The check lists the orphan by name and no `cmd`, the fingerprint is stable over two reads, the fallback refuses, and the terminal still answers. The detached-orphan case now expects an empty list, because a detached process is not on the console and a stop leaves it running. Both failed against the old code with `inspection_failed`. The file passed three times, about 30 seconds each.
- `sessions/migration/preflight-ps.test.ts`: the reader is mocked. It is not called on Linux or macOS, where the `ps` bytes stay pinned, nor when a table reader is injected, and it is called once with the root on Windows.

Measured on this machine with a hidden scratch script (three terminals of Node's REPL, three runs): reading one terminal took a median of 76 to 83 ms (69 to 131 ms), about half finding the console and half reading it. Three terminals took 217 to 236 ms. The first read after the helper starts took about 223 ms. The helper's cold start (246 to 534 ms) is paid at daemon boot, not by the check. Its working set was about 25 MB, the same helper the daemon already runs for its PTYs, with no new process per call and no timer. A first version read the console by enumerating every process on the host and took 325 to 350 ms per terminal, which is why `members` reads through the root.

How often the fallback would refuse here, against a table of about 434 processes: a chat open 1 to 7 hours gives no refusal, 12 hours one (a browser process 10.2 hours old whose image could not be read), 24 hours or more two, and with no age bound eight. One earlier sample also tripped on a short-lived MSYS `tail.exe` from a shell pipeline, so a transient console tool can make the fallback refuse at any age. With the helper answering, none of these refuse.

Runs: on Windows typecheck, lint and build exit 0, and `preflight`, `windows-consoles` and `conpty-helper` passed 72 tests, `preflight-ps` 5, and the twelve gated files importing the changed modules 211. `windows-pty-teardown.test.ts` passed 24 alone. In the WSL clone typecheck and lint exit 0, the `sessions/migration/` and `pty/` folders with `supervision/windows/owners`, `runtime/controller/controls` and `host/removal/runtimes` passed 592 tests in 55 files (79 skipped, the Windows-only cases), and the CLI `posix-invariance` test passed with no snapshot change. No test folder was left in either temporary directory and no test process was left running.

Not tested:

- A runtime owner started by the logon task or the supervisor, in another session or window station than the daemon. `AttachConsole` across those was not run, and if it fails the check falls back to the orphan rule.
- A real `claude` on the console. The real-owner case uses Node's REPL.
- Automatic continue on Windows. `WINDOWS_AUTO_SWITCH` stayed off here. W4 removed it, and W9 runs it through a real daemon with a fake `claude`.
- The Windows end-to-end archives were not rebuilt, because no end-to-end file covers the check.
- A helper that never answers a `console` or `members` request: the request is bounded and then counts as no answer, but its line stays pending in the helper until it does answer, as for the existing `track` request.

### W8 review fixes

A review of W8 found three points. All three held and were fixed, each test first.

- A console member whose table row did not confirm it (no creation time, or one more than 1 ms from the helper's) was left out, and with the helper answering the orphan rule did not run, so the review could say nothing would be interrupted while the stop ended that member. A CIM creation time can be an hour off across a daylight saving change, so this was not only a reused pid. Now only a pid missing from the table, which is read after the consoles, counts as exited. Any other unconfirmed member is listed by its pid and the helper's creation time as `(command could not be read)`, with nothing walked below it. It is long-lived, so it enters the fingerprint, which stays the same on the recheck. In `preflight.test.ts` the two new cases (a differing time, no time) failed first with the member missing. The W8 case that expected a reused pid to be dropped now covers only an exited member.
- A `console` request answered after its 5 s bound sent no release, so the helper could keep the owner's root and console host for its lifetime. It now sends `release` to the same helper generation on no answer. A new `conpty-helper.test.ts` case, with a fake that holds but never answers, failed first with no release sent. The helper runs each request on its own thread, so a release can still reach it before a slow `console` stores its hold. That hold then lasts until the reading helper exits, at most a minute after its last read (next point).
- The reads attached the daemon's one shared helper to owner consoles. An owner's console can close while a helper is attached, which ends that helper, and an owner's stop scan could end it too, losing the daemon's PTY and own-console holds. The reads now go through a second helper kept for them alone (`terminalConsoleHelper` in `windows-consoles.ts`). The first check starts it and it ends a minute after its last read by closing its input, never while it holds a read, through a one-shot timer that runs only while it is up and idle. Losing it costs only that read, which falls back to the table. Two `conpty-helper.test.ts` cases (an idle helper ends and the next read starts another, one without the bound stays) and one `windows-consoles.test.ts` case (a helper distinct from the PTY helper, not started before the first read) failed first. Measured here with a hidden scratch script, three runs: its start and first answer took 196 to 236 ms, a warm request 1 ms, its working set was about 16.7 MB, and it exited about 1.05 s after a 1 s idle bound.

Runs after the fixes: on Windows typecheck, lint and build exit 0, and the fourteen gated files touched by or importing the changed modules (`conpty-attribution`, `conpty-helper-exe`, `conpty-helper`, `conpty-lifecycle-records`, `conpty-teardown`, `console-reap-windows`, `console-reap`, `auto-continue-coordinator`, `preflight-owner`, `preflight-ps`, `preflight`, `windows-consoles`, `supervision/windows/owners`, `helpers/process-guard`) passed 236 tests. `windows-pty-teardown.test.ts` passed 24 alone in 141 s. In the WSL clone typecheck and lint exit 0, the same fifteen files passed 212 tests (48 skipped, the Windows-only cases), and the CLI `posix-invariance` test passed with no snapshot change. No wire shape, protocol or gate list changed. The process guard stopped one headless `conhost.exe` left by a real-console case in `conpty-helper.test.ts`, the same as the file leaves at the commit before these fixes. No test folder was left in either temporary directory and no test process was left running.

Not tested:

- A real CIM creation time an hour off across a daylight saving change. The differing and missing times are injected.
- A real `console` request slower than its bound, and its release reaching the helper before the hold. The slow answer is a fake.
- A real owner console closing, or an owner's stop scan, while the reading helper is attached to it.

### W4: the continue message is checked before the stop

On a Windows host a switch now plans the other account's resume launch before it stops anything (`assertWindowsResumeLaunch` in `sessions/migration/windows-continue.ts`). It uses the owner's own `planPtySpawn` with the session's captured environment and the account's variables, so it resolves the same binary and builds the same command line, but it spawns nothing. A line break in the continue message is always refused, and `%`, `!` and `"` only when the agent resolves to a batch file that runs through cmd.exe, each with 400 `invalid_continue_prompt` naming the character. Another argument cmd.exe cannot carry answers 409 `migration_unsupported`, and a command line past 32,766 characters answers 400 `prompt_too_long` when a message is sent. The profile settings route refuses such a message on a Windows host when it is saved, and Settings shows the reason beside the Save button. Automatic continue checks a saved message against the session's own agent before any preflight and raises one notice naming the reason. `WINDOWS_AUTO_SWITCH` and its platform seams are removed, so automatic continue switches by itself on Windows. Existing codes only: no wire change, and the protocol stays 28.75.

The walk of the launch path found one more fault: a target launch refused before intent left the session's skip-permissions flag at the other account's value while it resumed with its own. The rollback now restores it.

Test first, on this Windows 11 machine:

- `windows-continue.test.ts` (new) and the new cases in `continue-prompt.test.ts` and `profile-settings-routes.test.ts`: 22 failed against a stub module that refused nothing, each on the missing refusal. A first fixture batch file looked like an npm shim and was unwrapped to node, so it refused nothing either. The fixtures now use a plain batch file. The Linux and macOS cases passed before and after, which pins those hosts.
- `switch-permissions.test.ts` (new, 2 cases): failed first, the session read `skip_permissions: false` after resuming on its own account with `true`.
- `auto-continue-coordinator.test.ts`: the Windows case that switches failed first with the decision `blocked`, the gate's refusal. The message case and the case resumed on the source passed once the coordinator took the refusal. The case that pinned the old refusal on Windows was replaced by the case that switches, which keeps all the assertions of the earlier "switches when nothing runs" case.
- `continue-message.mjs` (new browser check, headless Chromium in WSL, both themes): the reason shows beside Save with no toast, the field and the next heading do not move when it shows or goes, and an edit clears it. Not run against the old interface.

Runs: on Windows typecheck, lint and build exit 0, and the 16 gated files touched by or importing the changed modules (`accounts-routes`, `profile-settings-routes`, `push-notifications`, `ws-gateway-output`, `exit-notices`, `auto-continue-coordinator`, `carry`, `continue-prompt`, `launch-options-fallback`, `migration/service`, `switch-permissions`, `task-carry`, `windows-continue`, `native-background`, `native-creation`, `windows-prompt`) passed 232 tests. In the WSL clone typecheck and lint exit 0, the `sessions/migration/` folder with the route, notice, transcript and creation importers passed 357 tests in 28 files (10 skipped, the Windows-only cases), and the CLI `posix-invariance` test passed with no snapshot change. Browser checks in headless Chromium: `continue-message`, `perf-dialogs`, `perf-focus` and `shutdown` passed in both themes, and `perf-popups` last, with medians (mount/settle ms) Settings 62/104, New agent 29/101, Layouts 13/97 and the host menu 18/94. Three files joined the daemon gate list, now 379. No test folder was left in either temporary directory and no test process was left running.

Refusals that can still happen after the stop on Windows:

- Before the launch intent, resumed on the source with one notice: the guard (a logged-out target), stored launch options, storage admission, the provider's background job guard and the launcher's check for a usable service manager. If the same refusal stops the source resume, the session stays stopped on its own account and the message says it can be resumed by hand.
- After the launch intent, left stopped on the target for an explicit Resume as W3 decided: memory admission after the runtime is prepared, the owner's own preparation, the ConPTY spawn itself, and a `claude` replaced on disk between the check and the spawn.
- Headless sessions send their message on stdin, so they are not planned.

Not tested:

- A real `claude` resolved through a real npm `.cmd` shim or a real `.exe` install. The binaries are temporary fixtures.
- Whether a memory or ConPTY refusal after the intent occurs in practice. W9 runs real switches on Windows through a real daemon and real owners, and saw none.
- How a memory admission refusal after `runtimes.prepare` is seen by the check for a launch that may have run. It was read, not run.

### W4 review fixes

- Settings sync sends every synced Sessions key in one patch, and the continue message is one of them. A Windows host refused that whole patch when it carried a message the host's launch cannot carry (one a Linux or macOS host saved, or one this host held from before W4), so none of the other keys applied, and the window then exported its own old values over the shared store, undoing the other host's edits. The route now checks a message on Windows only when it changes. A failed sync import that names a refused continue message is sent again without it (`patchSkippingRefused` in `web/src/lib/settings/host-refusals.ts`), and the window keeps the store's message on export until its own message changes. A paste-import names the refusal in a toast and applies the rest. Automatic continue still refuses such a message at the limit with one notice and stops nothing. In `profile-settings-routes.test.ts` a new case (an unchanged multi-line message sent with `restartTemplate`) failed first with 400 and passes now. `host-refusals.test.ts` (new, 5 cases) runs an import against a fake Windows host: the other keys apply in a second patch and the next export equals the store. It was written with the new module, so it did not fail first.
- The roadmap and SPEC said a `%` "in the session's folder" answers `migration_unsupported`. The session's folder is the launch's working directory and is not on the command line. The arguments in question are the agent binary's folder and the account's config directory in Claude's `--settings` path. The wording is corrected.

Runs: on Windows typecheck and lint exit 0, `profile-settings-routes` and `shared-config-routes` passed 46 tests and the three web sync files (`host-refusals`, `local-sync-pass`, `settings-sync-manifest`) 22. In the WSL clone typecheck and lint exit 0 and the same files passed 46 and 22. Browser checks in headless Chromium in WSL: `continue-message`, `perf-focus`, `perf-dialogs` and `shutdown` passed in both themes, and `perf-popups` last, with medians (mount/settle ms) Settings 52/107, New agent 29/96, Layouts 14/100 and the host menu 26/96. No wire shape, protocol or gate list changed.

Not tested:

- Two real windows on two real hosts sharing one local sync store. The engine's wiring of the helper into its TanStack mutation was read and typechecked, not run in a browser with a refusing host.

### W9: the whole switch on Windows through a real daemon and real owners

The four switching files that could not run on Windows (class B in the W1 table) now run there, and `shared-links.test.ts` skips its three case tests on win32 with the reason written in the file. On Linux and macOS no assertion changed.

- The fake `claude` is Node behind a `claude.cmd`. `writeFakeExecutable` writes it as an npm shim, which the daemon and the owner unwrap into `node`, or with `form: 'batch'` as a plain batch file that runs through cmd.exe. A one-line batch file looks like an npm shim and is unwrapped, so the batch form has `@echo off` and a `rem` line. A new `fake-executable.test.ts` case failed first twice (the form was ignored, then the one-line file was unwrapped) and passes now.
- `liveMigration` on Windows starts the test daemon under the job host with breakaway allowed, as `runtime/windows-daemon.test.ts` does, with a PATH of the fake's folder, Node's folder, System32 and the folder of `git.exe`. It stops each owner through its pipe and the daemon through its standard input, and ends one by pid only when the process table shows that pid running a command line that names the test's runtime or home. The accounts' folders are where Puddle makes them (`accountConfigDir`) on Windows, because a Windows switch first probes for a junction and refuses for a folder Puddle did not make. On Linux and macOS they stay under the test home, outside the profiles directory (corrected in the W9 review fixes below).
- The continue adapter starts the fake `claude` itself on Windows, with the arguments the owner built, so the continue message reaches the fake through the real launch.
- Lines typed into a terminal go through `fixtureLine`. The background job in `owner.test.ts` is a hidden Node child on Windows that ends once a stop file exists.

A product fault on Windows came out of this, and is fixed test first. When `claude` resolves to a batch file that is not an npm shim, the agent terminal's root is the `cmd.exe /d /s /c "..."` the launch makes, and the agent runs below it. The check before a switch listed the agent itself as background work. Seen through the real daemon, the review answered `{"busy":false,"processes":[{"term":"agent","command":"node \"C:/.../bin/claude.mjs\" -i","kind":"process"}],"reason":null}`, so automatic continue recorded every such switch as `blocked` and never switched, and the dialog always listed the agent. For an agent session whose agent terminal has such a root, the root's direct children are now the agent: they are not listed, on the table or on the console, and the walk lists what they started. Two new `preflight.test.ts` cases failed first, with the agent listed (from the table, and when its console names it too). Two more show that a batch file in a shell terminal, and the agent terminal of a terminal session, are still walked from their roots. The second passed against the old code, and the first was not run against it. The batch case in `auto-continue-owner.test.ts` failed first with the attempt `blocked`, and passes now.

Proofs added through the real daemon and real owners on Windows:

- `owner.test.ts`: the stop, adoption and resume on the other account, and the review refusing a stale fingerprint once a long-lived job starts, then switching. A new Windows-only case types a line whose `cmd.exe` starts a console programme on the terminal's console and is then ended by the handle the REPL holds. The review lists the programme by name, from the console reading, with no `cmd`, and the switch with that review answers 200 and moves the session.
- `auto-continue-owner.test.ts`: a turn that fails at its usage limit switches the session by itself. Both accounts' `projects/<key>` are junctions to the one store, the resume on the target finds the conversation there (the fixture throws when it cannot), and the fake received `--resume <ref> <message>` exactly as typed. Two new cases carry a message with spaces, double and single quotes and accents (`café déjà vu`), and on Windows one through a batch `claude.cmd` with single quotes, brackets, `&` and accents, since cmd.exe cannot carry `"`, `%` or `!`. A new Windows-only case holds the target's real store folder as a hidden Node process's working directory: the switch answers 409 "... continues on the original account", the daemon logs the store in use, and a new owner resumes the session on the source, which still sees the conversation.
- `limit.test.ts`: a new Windows-only case classifies a hook limit when `claude` is a batch file.

Each file alone on this Windows 11 machine, three times, then once in the WSL clone:

| file | Windows, three runs | WSL |
| --- | --- | --- |
| `agents/accounts/shared-links.test.ts` | 13 passed, 3 skipped, each run | 16 passed |
| `runtime/execution/limit.test.ts` | 7 passed, each run (6 to 7 s) | 6 passed, 1 skipped |
| `sessions/migration/auto-continue.test.ts` | 15 passed, each run (7 to 11 s) | 15 passed |
| `sessions/migration/owner.test.ts` | 3 passed, each run (47 to 49 s) | 2 passed, 1 skipped |
| `sessions/migration/auto-continue-owner.test.ts` | 5 passed, each run (54 to 57 s) | 3 passed, 2 skipped |
| `sessions/migration/preflight.test.ts` | 47 passed | 47 passed |
| `agents/fake-executable.test.ts` | 2 passed | 2 passed |

The five files joined the daemon gate list, now 384 files. The importers of the changed modules passed on Windows: 12 files with 197 tests (2 skipped) and 6 files with 30 tests. In the WSL clone the migration importers and the daemon POSIX invariance files passed 118 tests (2 skipped), and the CLI `posix-invariance` test passed with no snapshot change. Typecheck, lint and build exit 0 on Windows, and typecheck and lint exit 0 in the WSL clone. No wire shape or protocol changed.

The Windows skips: the three `shared-links` case tests (NTFS folds names that differ only in case). Off Windows: the console programme case (POSIX re-parents an orphan to init and a hang-up does not end it), the busy store case (POSIX removes a folder that is a working directory, and links never wait on a busy store), and the two batch file cases (no batch files).

Not tested:

- A real `claude`, or a real npm or `.exe` install of it. The fakes are Node scripts behind `claude.cmd`.
- A store held busy by a real antivirus scanner or indexer. The busy store here is a working directory, held through all six attempts. A store that frees part way is shown with injected refusals only (W3).
- The busy waits are the daemon's own 4.5 s of real time, which a test through a real daemon process cannot inject.
- A runtime owner started by the logon task or the supervisor. The test daemon starts owners as detached children inside its job host.

### W9 review fixes

- The batch-agent rule took every direct child of the agent terminal's `cmd.exe /d /s /c "..."` root for the agent. A `claude.cmd` that starts a helper with `start /b` before the agent has two direct children on the terminal's console, the stop ends both, and the helper was missing from the review and the fingerprint. cmd.exe runs a batch file one line at a time and waits for each command not started with `start`, so only the newest direct child is now taken for the agent. Older ones are listed with what they started. When the creation times cannot tell which child is newest (one withheld, or two equal), none is taken for the agent and all are listed, which fails closed. Three new `preflight.test.ts` cases failed first (a helper started before the agent, the same helper also on the console, and a withheld creation time) and pass now.
- The migration fixture had moved every account's folder to `accountConfigDir` on every system. On Linux and macOS it is back at `join(home, label)` as before W9, so the real stop, adopt and resume there again runs with account folders outside the profiles directory. Windows keeps `accountConfigDir`.
- The two Windows job cases in `owner.test.ts` removed their temporary folder only after the wait for the helper succeeded. The removal now always runs, and the wait's error is thrown only when the test itself has not already failed. This is test cleanup, with no test that fails first: a timed out wait cannot be caused without a real ten second wait.

Runs: on Windows `preflight.test.ts`, `preflight-ps.test.ts` and `auto-continue-coordinator.test.ts` passed 93 tests (`preflight.test.ts` 50), `preflight-owner.test.ts` 3 tests in 28 s, `owner.test.ts` 3 tests in 74 s and `auto-continue-owner.test.ts` 5 tests in 95 s, each once alone. Typecheck, lint and build exit 0. In the WSL clone the same three unit files passed 93 tests, `owner`, `auto-continue-owner` and `preflight-owner` together 6 passed and 5 skipped (the Windows-only cases), typecheck and lint exit 0 and the CLI `posix-invariance` test passed with no snapshot change. No wire shape, protocol or gate list changed.

Not tested:

- A real `claude.cmd` that starts a helper before the agent. The case is shown with a made-up process table only.
- The real-owner files were run once each after these fixes, not three times.

### Whole runs after W8, W4 and W9

Run at `d7a7e758`, on this Windows 11 machine:

- Typecheck, lint and build exit 0. Both development archives were built again.
- `@puddle/shared`: 633 tests passed. `windows-pty-teardown.test.ts`: 24 passed. The CLI gate list: 72 files, 692 tests passed. The connector: 56 passed. Script self-tests: 31 passed.
- The four end-to-end files passed (`windows-local`, `windows-removal`, `windows-shutdown`, `windows-upgrade`).
- The daemon gate list is now 384 files and runs in three parts. On the first run all three parts were red and slow: 733, 878 and 777 seconds, with four files failing. `runtime/lifecycle/default-launch` waited one second for a call that came later. `huddle/triggers/git/cancellation`, `huddle/triggers/git/watches` and `huddle/triggers/git/state` each had a `git init` cut off. None of the four is touched by this batch, and the four then passed alone three times (8 tests, 13 seconds a run).
- On the second run all three parts passed: 1,104, 1,252 and 997 tests, 3,353 in all, in 494, 376 and 396 seconds. That includes the real-owner switch files (`owner`, `auto-continue-owner`, `preflight-owner`) on both runs.
- A load sample was taken every 20 seconds through both runs. In the slow run the whole machine used 9 to 18 percent of its 32 logical processors, free memory never fell under 14.9 GB and disk time averaged 2 to 5 percent. The test processes used about 0.5, 0.2 and 0.2 of one processor over the three parts, and the antivirus scanner about 0.4, 0.8 and 0.8. In the clean run the test processes used about 0.6, 0.6 and 0.3 and the scanner about 0.6 throughout. So in a slow run the tests wait rather than compute, and the machine is not busy. The scanner is among the busiest processes in every run, slow or clean, so the sample does not show that it is the cause. The sample only names the six busiest processes at each reading, which understates anything below them. What slows the machine is still not known.
- No Puddle process was left running after any run, and the window watcher logged no new window.

Run at `d7a7e758`, in the WSL clone:

- Typecheck, lint and build exit 0.
- The whole test run in four parts: 8,570 tests passed and 10 failed in 8 files. Three of the files fail the same way on upstream or on this machine before this work: `web test/ports/forward-link.test.ts`, `daemon test/huddle/authoring/executable.test.ts` and `daemon test/updates/continuity/legacy-transition.test.ts` (2 tests). Three are the known timing failures: `huddle/controller/removal.test.ts` and `huddle/operations/two-agents.test.ts` with `SqliteError: database is locked`, and `huddle/operations/spawns/cleanup-handoff.test.ts`.
- Two files had not failed in a whole run before: `huddle/operations/spawns/cleanup-dispatch.test.ts` (2 tests) and `huddle/operations/owner-mailbox.test.ts` (1 test). `cleanup-dispatch` then passed alone three times (6 tests). `owner-mailbox` fails now and then when run alone: 5 of 10 runs at this tip, and 2 of 6 runs with `packages/daemon` of `9e607bcf` laid over the clone, each time with one or two tests failing on "Huddle adoption observation timed out" or "Host memory admission is unavailable for huddle source". This batch changes nothing under `runtime/`, `huddle/` or their test helpers, so the file is recorded as a timing failure that was already there.
- `pnpm test:e2e`: 26 passed and 1 failed, the known `e2e/updates/frontend-inspection.test.ts`.
- The huddle files that were run alone left three fixture processes behind (an owner, a provider owner and its counter server, the leak already on the list). They were stopped, and no node process was left running at the end.

Browser, headless Chromium in the WSL clone, both themes:

- `continue-message.mjs`: the refusal sits beside Save and nothing moves. Both screenshots were looked at.
- `chat-settings.mjs`, `shutdown.mjs` and `perf-dialogs.mjs` passed. `perf-focus.mjs`: 5, 6, 5, 6 and 5 requests per focus and no shell render.
- `perf-popups.mjs`, run last. Medians for mount and settle in milliseconds: Settings 81 and 105, New agent 41 and 96, Layouts 19 and 104, the host menu 33 and 99. All are within their budgets.

## A switch as if it never happened (2026-12-10)

### K1a: a neutral continue message

The default continue message is now "Continue." (`DEFAULT_AUTO_CONTINUE_TEMPLATE`). A profile that holds the old default byte for byte, as Reset to default saved it, reads as the new default through `continueTemplate` in `@puddle/shared`, in the daemon and in Settings. Nothing is rewritten. Any other stored message, even one that differs from the old default by a space, is the owner's own and is sent as it is.

Run on this Windows 11 machine and in the WSL clone:

- `@puddle/shared` `api.test.ts`: 39 passed on both. It failed first on the old default and on the missing `continueTemplate`.
- Daemon `auto-continue-coordinator`, `windows-continue` and `profile-settings-routes`: 66 passed on both. The coordinator case for a stored old default failed first with the old sentence as the prompt. `windows-continue` checks that "Continue." passes the leading-dash rule and the Windows launch check, through cmd.exe and without it.
- Daemon `auto-continue-owner.test.ts` (real daemon, real owners, fake `claude`): 5 passed on Windows in 53 s, 3 passed and 2 skipped (Windows only) on Linux. The fake received `--resume <ref> Continue.`.
- Web `host-refusals.test.ts`: 5 passed on Windows.
- Browser, `continue-message.mjs` in headless Chromium in WSL, both themes: the field shows "Continue." with Reset to default disabled, also for a profile that stored the old default. The light screenshot was looked at: the new help line reads "Sent as your message when auto-continue moves a session at its usage limit, and shown in the chat", and the refusal still sits beside Save.

Assumed about Claude Code: that 2.1.303 submits a positional prompt given after `--resume <ref>` as a user turn (fact 11, never observed on a real account). The wording change is safe either way: if the prompt is not submitted, no message at all reaches the model.

### K1b: a switch by hand continues the interrupted turn

`POST /api/sessions/:id/migrate` now sends the profile's continue message when the session's owner recorded a usage limit (`limit_reached_at`, read before the stop) or when the newest transcript page's last entry on the active chain is a user message, a tool result or an API error row. A reply, a tool call, a command or marker, an unknown state, or a read that fails or takes more than two seconds sends nothing. (Corrected 2026-12-10, K4: the K1 review changed this rule. A finished turn sends nothing even at a limit. A page that cannot say, a failed read or one past two seconds included, sends the message at a hook or status-row limit, and since K4 over a continue message a failed switch kept, and nothing otherwise.) The read holds the lifecycle lock for at most those two seconds. Application 28.76 marks the behaviour, with no schema change.

Run on this Windows 11 machine and in the WSL clone:

- `@puddle/shared`: 638 passed and 17 skipped on Windows, 590 passed and 65 skipped on Linux (the skips are the existing platform cases). The new `last-turn.test.ts` (4 tests) failed first on the missing `lastTurnState`.
- Daemon `manual-continue.test.ts` (12 tests, new, added to the Windows gate list): passed on both. Six failed first, with no prompt sent: the limit, the unanswered turn, the owner's own and blank messages, the stored old default, the dash refusal (which then stopped nothing, kill and launch never called) and the failed switch (the source resume carries no prompt). The clean turn, the unreadable transcript, the call without the route's option and the three bounded-read cases use an injected timer, never a real wait.
- Daemon `auto-continue-owner.test.ts`, real daemon, real owners and the fake `claude`, with two new cases through the route with auto-continue off: at a limit the target owner launched with `--resume <ref> Continue.`, after a finished turn with exactly `--resume <ref>`. On Windows the fake itself recorded those arguments (npm shim form). 7 passed on Windows in 70 s, 5 passed and 2 skipped (Windows only) on Linux. With the route's option turned off the limit case failed on Linux with `expected undefined to be 'Continue.'`.
- The other importers: `continue-prompt`, `service`, `switch-permissions`, `task-carry`, `owner`, `launch-options-fallback` and `auto-continue-coordinator` passed on Windows (148 tests with `manual-continue`). On Linux those plus `launch-options`, `pre-launch`, `integration/e2e`, `catalogue-work` and `conversation-catalogue`: 221 passed and 3 skipped.
- Typecheck and lint exit 0 on both.

Assumed about Claude Code: that 2.1.303 submits a positional prompt given after `--resume <ref>` (fact 11). If it does not, a switch by hand at a limit behaves as before: the chat waits for the owner. That the last record Claude writes at a usage limit is an API error row or the user's own message is also assumed. The limit field covers the case either way when the owner's turn hook reported it.

### K1c: the dialog says whether the switch continues

On a host with application 28.76 or later, the "Continue on <account>?" dialog shows one quiet line above the check: "Continues the interrupted turn by sending “Continue.”", "The last turn finished, so nothing is sent." or, for a blank message, that nothing is sent. It decides with the session's `limit_reached_at` or `lastTurnState` over the newest transcript page, read once per opening. Its room is kept empty while the read is held.

- Web `continue-line.test.ts` (5 tests, new): failed first on the missing module, then passed with `review-state`, `targets` and `migration-preflight` (26 tests) on Windows and Linux.
- Browser, `migration-preflight.mjs` and `perf-dialogs.mjs` in headless Chromium in WSL, both themes. With the preflight and transcript held, the line's marker was `unknown`, then `waits` for the quiet session and `continues` for the busy one. The quiet session kept 307.95 px throughout, the busy session's second opening kept 446.5 px, and the session at its limit showed `continues` at once, read no transcript and kept 307.95 px. A host at 28.51 read no transcript. The dark busy and light limit screenshots were looked at: the line sits in muted text under the description, above "Checked at".

### K1 review fixes

A review of K1 found four things. All four held when checked against the code, and all are fixed.

- A plain screen match decided a switch by hand. `limit_reached_at` includes rows a reply that quotes the limit banner leaves open, which automatic continue never acts on. The daemon now reads the transcript first and lets it decide when it can. Only when it cannot say does a limit decide, and only one from the owner's hook or status row (`SessionStore.limitSource`). A finished turn now sends nothing even at a hook limit.
- The "finished turn sends nothing" path was never decided on transcript evidence. A new `last-turn-transcript.test.ts` reads synthetic Claude JSONL files through the real transcript service and Claude's chat hooks. The owner tests now write a Claude-shaped transcript into the shared store, so their unanswered and finished cases are decided by it.
- A forced switch of a running turn sent "Continue." or nothing depending on the instant. A session that is running when the switch is decided now gets nothing, and the dialog says "The running turn is stopped, so nothing is sent." The review's fingerprint binds `busy`, so the two agree whenever the switch goes ahead. K1's report that a busy switch sent nothing was wrong: it sent the message whenever the newest record was the user's or a tool result.
- The dialog promised a message the host would refuse. It now runs the leading-dash check and shows, in the warning colour and the same single row, "Switching is refused until the continue message is changed in Settings." The Windows command-line check is not repeated in the browser.

The dialog no longer reads `limit_reached_at`, since the page cannot tell a screen match from the others. It decides from the review's `busy` and the transcript, and stays empty when the transcript cannot say. No wire shape changed and no protocol minor was taken.

Run on this Windows 11 machine and in the WSL clone:

- Daemon `manual-continue.test.ts`, 15 tests: three new cases (a finished turn at a hook, status-row or screen limit, a screen limit over an unreadable transcript, a running turn) failed first with "Continue." sent, and the limit case, now required to read the transcript first, failed with the transcript unread. All passed after the fix.
- Daemon `last-turn-transcript.test.ts` (9 tests, new, added to the Windows gate list): settled after a reply or a reply quoting the banner, unanswered after a user message, a tool result or an API error row, decided by the complete lines before a trailing partial line, unknown for a file with only an unfinished line, a missing file, a missing ref, an unsupported agent or a page with no turn. It passed at once, since it covers code K1 already had.
- Daemon `session-limit.test.ts`: a new case for `limitSource` with each source and a stop request.
- Daemon `auto-continue-owner.test.ts`, real daemon, real owners and the fake `claude`: three cases by hand. A hook limit over a transcript that cannot say launched `--resume <ref> Continue.`, an API error row after the owner's message without a limit launched `--resume <ref> Continue.`, and a finished reply launched exactly `--resume <ref>`. With the finished-turn rule removed from the daemon, the finished case failed with "expected 'Continue.' to be undefined", so it is decided by the transcript.
- With `limit.test`, `notification-limit`, `owner`, `continue-prompt`, `auto-continue-coordinator` and the migration `service` test: 172 passed on Windows in 105 s, 168 passed and 4 skipped (the existing Windows-only cases) on Linux.
- Web `continue-line.test.ts` (7 tests): five failed first, then passed with `migration-preflight`, `review-state` and `targets` (28 tests) on both. `@puddle/shared`: 638 passed and 17 skipped on Windows, 590 passed and 65 skipped on Linux.
- Typecheck and lint exit 0 on both.
- Browser, headless Chromium in WSL, both themes. `migration-preflight.mjs`: the busy session reads `waits`, the session at its limit reads `continues` from its transcript, and with a refused message the warning keeps the dialog's height. `perf-dialogs.mjs`: every opening holds the line at `unknown` until its reads answer. Then the quiet and busy sessions read `waits` and the session at its limit `continues`, after one transcript read. The quiet session kept 307.95 px, the busy session's second opening 446.5 px and the session at its limit 307.95 px. `perf-focus.mjs` and `shutdown.mjs` passed. The light limit, the dark busy and both refused screenshots were looked at: the refused line is one row in the warning colour above "Checked at". `perf-popups.mjs`, run last, medians for mount and settle in milliseconds: Settings 58 and 104, New agent 31 and 92, Layouts 16 and 96, the host menu 24 and 98.

Assumed about Claude Code, as in K1b: that 2.1.303 submits a positional prompt after `--resume <ref>` (fact 11), and that at a usage limit the last record it writes is an API error row or the owner's own message. If neither holds and the transcript shows a finished reply, a switch by hand at a limit sends nothing and the chat waits for the owner, as before K1.

Not tested: a real screen match from model output, a real running turn interrupted by a switch, and the Windows command-line refusal shown in the browser (it is not checked there).

### K2: a target that ends at once is a failed switch

The launcher returns for a new owner whose agent already ended (`launcher.ts`, the `exited` binding), so a target that could not start was recorded as `migrated` and automatic continue settled `switched`. This held on the real path: with the target's agent ending at once, the new case in `auto-continue-owner.test.ts` failed on Linux with `outcome: 'switched'` where `failed` was expected.

Every switch's launch on the target is now watched (`sessions/migration/switch-watch.ts`). An exit before the first `waiting_input`, within two minutes of the launch, records `switch_failed`, raises one warning naming the session and both accounts, records the automatic attempt as `failed` and retries nothing. The switch's continue message is kept once on the session (migration 057) and the next explicit Resume sends it, consumed at the launch guard before durable intent. Every other launch and archiving drop it (reversed in part by K26, section 13 of the account switching roadmap: a boot resume now sends it). A native switch to another conversation in the first minute, before readiness, is reported the same way and keeps no message (F18). The target already launched only on the source binding `exited`, which is now pinned by a test. No wire change and no protocol minor.

Run on this Windows 11 machine and in the WSL clone:

- Daemon `auto-continue-owner.test.ts`, real daemon, real owners and the fake `claude`, with the target's agent ending at once (`exit-at-once` in the account's folder: `/bin/sh -c 'exit 3'` on Linux, the fake itself on Windows, npm shim form). The attempt is `failed`, the session stays `exited` on the target, one owner more and no retry, the kept message is "Continue.", the next Resume launches `--resume <ref> Continue.` and clears it, and the Resume after that launches `--resume <ref>`. On Windows the fake recorded those arguments. Passed on Linux in 12 s, and three times alone on Windows in 23.3, 23.3 and 23.9 s.
- Daemon `switch-watch.test.ts` (12 tests, new): failed first on the missing module. Covers the exit before and after the launch returned, an owner that finishes or fails after the exit status, readiness, a slow start past the window, a stop, another account or owner, the model fallback's case, pause and release, and F18 inside and outside its minute. The clock is injected.
- Daemon `failed-switch.test.ts` (8 tests, new) through the session service with a launcher stand-in that runs the guard: the message is sent by the next explicit Resume only and once, a reply lost after the guard never sends it again, a launch refused before the guard keeps it, auto-resume, archiving and a later switch drop it, and a later failed switch replaces it. It also caught the kept message on the session's wire shape through `SELECT s.*`, now left out.
- Daemon `auto-continue-coordinator.test.ts`: the new case (a failure reported before and after the migration returned) failed first with no `failed` callback passed. 40 passed.
- Daemon migration `service.test.ts`: two new cases, a stop that came back while the source binding still runs and a source owner that ended `failed`, launch nothing on either account. They passed at once. With the source-binding check removed the `failed` case failed.
- The importers: the twenty migration test files, `agent-notifications`, `headless-agents`, `code-terminal`, the huddle session boundary, lifecycle and spawn services, `terminal-cwd`, `exit-notices`, `launch-options`, `login-guard`, `pre-launch`, `session-service`, `terminal-sessions`, `db`, two migration tests, `chat-archive`, `integration/e2e`, `agent-launch` and `profile-access`: 40 files, 507 passed and 6 skipped on Linux. The 28 of them on the Windows gate list plus the two new files: 30 files, 424 passed and 3 skipped on Windows in 266 s. CLI `sqlite-schema`, the three shutdown tests and `posix-invariance`: 62 passed on Linux, no POSIX command changed.
- Typecheck and lint exit 0 on both. The daemon gate list has 388 files with `switch-watch` and `failed-switch`.

Assumed about Claude Code 2.1.303, never seen on a real account: that a target which cannot start (signed out, a trust dialog it leaves, a refused flag) ends within seconds and does not wait at its own screen, that a healthy resume reaches its idle composer or a turn hook before any exit (a long conversation may load for longer than two minutes and is still never called failed, since only an exit counts), and that a readiness lasting less than one reconcile pass before an exit never happens to a healthy target, since status events are coalesced. A turn that the kept message started and that crashed within the window would see the message again on the next Resume.

Not tested: a real signed-out or untrusted target, a real `--resume` that changes the conversation id (R21), a daemon restart inside the two-minute window (the watch is in memory, so the switch then stays as it was), the legacy backend's path through the real daemon, and the Windows e2e archives, which were not rebuilt since no e2e file covers switching.

### K2 review fixes

An independent review of K2 raised four findings. Each was checked against the code.

- A message the target may already have received was kept. Real. The review's fix (end the watch at the first `running`) does not hold: before the first hook `running` comes from any output, and a target that cannot start writes its error, so the main failure would read as a success. The watch now asks the transcript once per failed switch that had a message (`sessions/migration/activity.ts`, newest 16 entries, the last turn's bounded wait): a record dated at or after the switch's launch, a transcript that cannot say, or a session launched again before the answer keeps nothing, and the warning then says so. The wording says "ended right after it started", which holds either way.
- With a stored model or effort an early exit was left to the model fallback, whose second launch was not watched. Real. The watch now follows that launch in the same switch, the fallback's notice waits for its verdict, and a second early exit or a refused second launch gives one failed-switch warning naming the cleared choice.
- The kept message was consumed inside the launch guard, before the provider's runtime check and the launcher's own refusals. Real. It is now consumed by a new launcher step just before durable intent (`beforeIntent`), and an explicit Resume that chose its prompt before a message was kept is refused with `session_changed`.
- A daemon restart inside the window forgets the watch. Real, and left as a named gap: a persisted watch could keep a message the target answered while the daemon was away. SPEC §5 and the account-switching roadmap say so.

Run on this Windows 11 machine and in the WSL clone:

- Daemon `switch-watch.test.ts` (19 tests): 11 failed against the K2 code, all pass now. `failed-switch.test.ts` (14 tests): the 6 new ones failed against the K2 code, all pass now. `activity.test.ts` (3 tests, new, added to the Windows gate list, now 389 files).
- Daemon `auto-continue-owner.test.ts`, real daemon and owners with the fake `claude`: a new case where the target writes its prompt to the conversation and then ends at once records `failed`, keeps nothing, and the next Resume launches `--resume <ref>` with no prompt. The earlier case now writes a dated conversation first and still keeps "Continue.". 10 passed on Linux, and three times alone on Windows (10 passed each, the two K2 cases in 14.4 and 11.3 s on the third run). `owner.test.ts`: 3 passed on Windows. That the new owner case fails against the K2 code was not run, only inferred from its unconditional keep.
- `launch-options.test.ts` changed on purpose: the fallback's notice now waits for the second launch's first `waiting_input`. 8 passed on Linux.
- Importers on Linux: 13 migration files (206 passed, 3 skipped), 10 launcher and session files (111 passed) and 18 resume paths (148 passed, 1 skipped). On Windows the 16 of them on the gate list: 270 passed, 3 skipped. Typecheck and lint exit 0 on both.

Assumed about Claude Code 2.1.303, not yet seen on a real account: it writes a submitted prompt to the transcript as it submits it, and a target that cannot start writes nothing there. If it writes some other dated record at a resume that then fails, the message is not kept, which is the safe side.

Not tested: a real target that crashes during its first turn, the stored-model case through a real daemon (covered through the session service only), and a daemon restart inside the window.

### K3: a quiet automatic switch

The owner's list, checked in the code first. The limit notification read "Usage limit reached. Choose Continue on… in the session menu to switch accounts." and went out at the limited turn's `waiting_input`, while automatic continue was about to act, so it told the owner to do what Puddle was doing. The session went `exited` and then `starting` between the old owner's stop and the new one's start, so the glyph changed colour and the chat offered Resume and "Not running" meanwhile. The limit banner offered Continue on during the move. The continue message showed as the owner's own bubble, since Claude writes it as a user record. The account label waited for the next session refetch (F22). A message sent from the chat while the limited turn ended turned overdue only after 30 s (F16). All of these held. One more was found: a switch stops the first owner, and that stop clears its attention and limit, so a held alert could not be delivered for a switch that failed after its stop.

What changed (protocol 28.77, one minor for the package): a switch in progress is held in daemon memory from its decision until the new owner is bound, cleared on every way out, and sent as `account_switching` on session rows and status messages, ending with `sessions-changed`. The limit notification is held while automatic continue decides, at most until the wrap-up bound and in practice the five-minute freshness rule. It is dropped when the switch worked and sent once with the reason when it did not, also after the stop cleared it (held alerts are kept in memory, at most 256). Automatic continue off, or no other account, sends it at once as before. `migrated` is recorded before the target's launch with the digest of the continue message and withdrawn when the session goes back, and a page leaves withdrawn markers out before its fifty-event limit. The refusal notice carries the reason alone as `auto_continue_reason`, and the chat's limit banner shows it beside Continue on. The chat folds the matching first user message into a "Continued on <account>" marker, keeps its line and the draft during the move, and offers an overtaken message back at once.

Run on this Windows 11 machine and in the WSL clone (the daemon half was committed before a machine restart and reviewed and tested again here):

- Shared `account-switch.test.ts` (6): the notice field failed first. The shared project on Linux: 71 files, 596 passed. On Windows 71 files passed, and `security/windows-acl.test.ts` and `security/windows-security.test.ts` timed out (5 s and 60 s) twice, on code this package does not touch.
- Daemon `limit-alert.test.ts` (14): the two cases of a failure after the stop cleared the alert failed first (nothing was sent), and pass now. Transcript `service.test.ts`: fifty markers beside a withdrawn switch failed first with 48, and a malformed withdrawal never hides other rows. `ws/account-switch.test.ts` (3) and three notices of `auto-continue-coordinator.test.ts` failed first on the missing reason field.
- Daemon on Linux: the transcript, notifier, migration, ws and importer files, 23 files with 287 tests and 29 files with 406 tests (5 skipped), all passed. On Windows the 26 gate-listed migration, ws, notice and profile files: 362 passed. Transcript `service.test.ts` is not on the Windows gate list and fails there before and after (its account links).
- Web `account-switch.test.ts` (12) and `ws-manager.test.ts` (26): the reason store and banner text failed first on the missing module. The chat tests and every importer of the changed web modules: 47 files, 488 passed on Linux, and the same files on Windows. `ws-manager.test.ts` timed out once on Windows on its first test right after `ws.ts` changed (a cold transform) and passed on the next run.
- Browser, headless in WSL, both themes, screenshots looked at: `chat-switch.mjs` (new) shows the moving banner with no button, no Resume and no "Not running" with the draft kept, one "Continued on Home" marker and no bubble after the switch, the overtaken message offered back, and after a refusal the banner with the reason and Continue on. `chat-states`, `chat-markers`, `chat-composer`, `chat-phone`, `chat-activity`, `chat-live`, `chat-window`, `perf-dialogs`, `perf-focus` and `shutdown` passed, and `perf-popups` last (medians in the report).
- Typecheck and lint exit 0 on both. The daemon gate list has 392 files.

Cost: nothing new polls on the page. A held limit alert keeps the notifier's existing one-second retry running while its row is pending, at most five minutes, and a decision wakes it.

Assumed about Claude Code 2.1.303, never seen on a real account: the first user record it writes after `--resume <ref> <prompt>` carries the prompt text unchanged. If it does not, the message shows as a bubble, as before.

Not tested: a real switch on a real account, the phone's push notification on a real device, a daemon restart during a switch through a real daemon (the state is in memory and covered through the session service only), a connector before 28.77 (it strips the new fields on the way to a phone), a window opened after a refusal (it shows the ordinary banner by design), and the Windows e2e archives, which were not rebuilt since no e2e file covers switching.

### K3 review fixes

Three findings, all real, each fixed with a test that failed first.

- A held limit alert was held for limits automatic continue would never decide, and for a turn still wrapping up past five minutes, then dropped as stale with no alert at all. An undecided limit now holds it only while `AutoContinueStore.isPending` lists that exact limit, and only until 30 seconds before the freshness rule, then it goes out plain as before K3. An expired decision on a held alert sends it at once while fresh. `limit-alert.test.ts` (17): the ineligible limit and the near-stale wrap-up failed first (nothing was sent), the expired case passed before and is now pinned.
- The continue-message fold could hide the owner's own "Continue." typed after a Resume, when the target had ended before Claude wrote the message. Any later marker and any reply or tool call from Claude now end the chance to fold. `account-switch.test.ts` failed first on that case. The daemon does not withdraw the digest on a failed target: a Resume records its own `resumed` marker, which is enough.
- A message sent to the new owner before the page fetched the switch marker was offered back as "Not delivered before the move", and a click would have sent it twice. A pending message is now marked overtaken only when the window sees `account_switching` while it is pending (Send waits during a switch), and only such a message is offered back. A window that never saw the switch begin lets it turn overdue after 30 s, as before. Two cases failed first.

Run: on Windows `pnpm typecheck` and `pnpm lint` exit 0 (daemon gate list 392 files), the 26 gate-listed migration, notifier and ws daemon files 353 passed, the 26 chat and composer web files plus `ws-manager.test.ts` 317 passed. On Linux typecheck and lint exit 0, 25 daemon files (limit alert, every migration file, ws account switch, transcript service) 366 passed and 5 skipped, the same 27 web files 317 passed. Browser, headless in WSL, both themes: `chat-switch.mjs` (moving banner with no button, one "Continued on Home" marker and no bubble, the overtaken message offered back, the refused banner with its reason, screenshots looked at), `chat-markers`, `chat-composer`, `chat-phone`, `chat-window`, `perf-dialogs`, `perf-focus`, `shutdown` passed, and `perf-popups` last: medians mount/settle Settings 61/108, New agent 31/95, Layouts 18/100, host menu 23/104 ms.

Not tested: a real switch on a real account, a page that never saw the switch begin (covered only by the unit case), and the near-stale delivery through a real daemon clock (the test injects the lateness).

### K4: faults between the switch fixes, daemon side

A review of K1, K2 and K3 together found faults between them. Each was checked against the code at `236b7dba` before it was fixed. No wire shape changed and no protocol minor was taken.

**One limit, one alert.** A held limit alert that went out plain (undecided half a minute before the freshness rule, automatic continue turned off, or the other account gone) stayed in the hold's memory, so a refusal or failure decided inside the five minutes told the same limit a second time, with the reason. `LimitAlerts.alert` now forgets the hold on every plain answer. Separately, a pass that maintenance paused took the held alerts out of memory and then returned without telling them. The notifier now checks the pause and the close before it takes them. `limit-alert.test.ts` gained five cases. Three failed first: the near-stale plain then refused case and the other-account-gone case sent two alerts, and the paused pass sent none. One case pins every way a hold ends (refused, failed after the stop, switched, stale while switching) at one alert or none, and one pins that a closed notifier tells nothing.

**A switch by hand after a failed switch.** After a failed switch kept "Continue.", the notice offers Resume or Continue on. A switch by hand whose transcript read could not say (a timeout, a failed read or an unfinished line) sent nothing and its launch cleared the kept message, because the session already named the target and the switch's own stop hid the first owner's limit. `manualContinuePrompt` now counts a kept message as an unanswered turn when the transcript cannot say. The switch sends the profile's message once, its launch clears the kept one at its guard as before, and a Resume after it sends nothing. A transcript that reads as a finished turn still sends nothing (the review's second variant does not hold: that is F2's rule, and the dialog says so). `failed-switch.test.ts` "sends the kept message once on a later switch by hand when the transcript cannot say" failed first with `expected undefined to be 'Continue.'`. `manual-continue.test.ts` gained three cases over a read that never answers (fake timers advance the two seconds): a hook or status-row limit sends, a screen match or no limit sends nothing, and a kept message sends. Only the last failed first. The first two pin what PROTOCOL.md's 28.76 paragraph and K1b above now say, which before said that a read past two seconds always sends nothing.

**A refused second launch is not proof.** With a stored model, the model fallback's launch on the target that failed kept the continue message whenever the session still named the target, even when that launch recorded its intent and its owner could still come up, or a Resume won the lock and launched first. A later Resume would then send "Continue." into a chat that had moved on. The switch watch now keeps the message after a failed fallback launch only when the session is still `exited` on the target and the selected owner is still the first launch's, which ended. Otherwise it records `switch_failed` with `kept_message: false`, calls the switch's `failed` once, and its notice says the switch may not have started, with no claim that the session is not running. `switch-watch.test.ts` gained two cases (a new selected owner, a `running` or `starting` session, and a Resume landing during the transcript read) that failed first with the message kept. `failed-switch.test.ts` "keeps no message when the model fallback's second launch is unconfirmed" selects a new owner at the second launch's intent and throws. It failed first with `expected 'Continue.' to be null`.

**A failed switch is not "Continued on".** A failed switch whose target wrote the continue message before it ended showed in the chat as "Continued on B", with the message folded into the marker and no other sign that the switch failed, while the notice asked the owner to check the chat. The switch now hands its `migrated` marker id to the switch watch, `switch_failed` names it as `migrated`, and the transcript page drops `continue_sha256` from that marker (`EventStore.namedBy`, integer ids of the page's own `migrated` rows only, at most fifty). The marker stays and reads "Moved from A to B", and the message shows as an ordinary user message with no reply after it. Recording `switch_failed` now also tells a followed chat to pull, so an open chat sees the change. The browser keeps the newest copy of an event by id, so the refetched marker replaces the old one. On Linux, with the fix removed, three cases failed first: the transcript service's "drops the digest from an account switch a failed switch names" (the digest was still there), "keeps the newest fifty events beside a failed switch" (the newest marker still had `continue_sha256`), and continuity's "tells a followed chat to pull when a switch failed" (nothing was heard). Malformed `switch_failed` rows (a string or no `migrated`) drop nothing, and the existing withdrawn-marker and fifty-event cases still pass. `switch-watch.test.ts` and `failed-switch.test.ts` pin the payload. Two migration `service.test.ts` assertions now expect the marker id as the resume callback's eighth argument.

**The switch stays shown through the model fallback.** `account_switching` ended at the first launch's bind, but with a stored model the model fallback's second launch belongs to the same switch. The target's exit, and the time until the second launch started, showed a stopped chat with Resume and the limit banner. The new `SwitchHold` (`sessions/migration/switch-hold.ts`) remembers the shown status when a switch ends while the fallback still watches its launch, sets it on the exit status before the gateway sends it, and keeps it through the fallback's launch until the switch watch's verdict or that launch's failure. It ends at once when the fallback leaves the exit alone. It is memory only, with no timer and no new wire field: a hold read after four minutes is ignored, shutdown clears it and a restart starts with none. The status listener that sets it is registered in the session service's constructor, before the gateway's. `failed-switch.test.ts` gained seven service cases. Four failed first with the switch not shown: kept from the first exit until the second launch is ready (every status between them carried `account_switching`), kept when the target ended during the switch itself, ended (and announced with `exited`) when the second launch also ends at once, and ended on archive and at shutdown. Three pass before and after and guard the other ends: a refused or unconfirmed second launch, an exit the fallback leaves alone (a changed choice), and an exit past the window (the clock is set with fake `Date`, no real wait). `switch-hold.test.ts` (7 unit cases, new, added to the Windows gate list) covers the bound, close and sweep. A session deleted during the hold is covered only by the four-minute bound and the second launch's failure, not by a test.

Run on this Windows 11 machine and in the WSL clone, at `b41e3f55`:

- Windows: `pnpm typecheck` and `pnpm lint` exit 0 (gate lists daemon 393, cli 72, connector 10, cli e2e 4, windowsHide 101 test calls left, unchanged). The 25 gate-listed migration, notifier, ws account switch files: 368 passed. `auto-continue-owner.test.ts` alone, real daemon and owners with the fake `claude`: 10 passed in 193 s. `owner.test.ts` alone: 3 passed in 75 s. The transcript service and continuity files are not on the Windows gate list and fail there before this package, so they ran on Linux only.
- Linux: typecheck and lint exit 0. Every `sessions/migration` file (owner tests included), the notifier and limit alert files, ws account switch, every `sessions/transcript` file, the transcript, chat archive and agent settings routes and the launch options files: 40 files, 545 passed and 5 skipped. `@puddle/shared`: 596 passed and 65 skipped.
- `db/agent-mode-migration.test.ts` fails on Linux at `0b792e5e`, before the last two commits, and after them: its raw session row has the `continue_pending` column K2 added (migration 057), which its expected rows lack. It is outside this package and not changed here.

Assumed about Claude Code, as K2 and K3 assumed: a target that cannot start writes nothing to the transcript, a submitted prompt is written as it is submitted, and a fallback launch with no prompt reaches its idle composer (the switch watch's readiness) within seconds. If it does not, the hold ends with the switch watch's window or the four-minute bound, read lazily.

Not tested: a real switch on a real account, a real model refusal and fallback launch, a real unconfirmed launch (the tests select a new owner by hand), maintenance pausing a real notifier during a drain, a restart during the hold (memory only by construction), and the web fold over a marker that lost its digest (the web case for a marker with no digest already passes, and no web code changed). No browser check was run: no UI code changed.

### K4 review fixes

Three findings, all real when checked against the code at `c5e69c89`, each fixed with a test that failed first. No wire shape changed and no protocol minor was taken.

- A hold through the model fallback's second launch ended only with the switch watch's verdict, and the watch looked again only on events. A second launch that reached `running` and never waited for input or ended sent none, so connected chats kept `account_switching`, with Send blocked, until some later event. The four-minute bound dropped it only when read, unannounced. The switch watch now sets one timer per fallback launch, at that launch's two-minute window plus one millisecond, which ends its watch, gives the verdict `none`, ends the hold and announces it. It is cancelled at every other end (ready, ended, archived, disarmed, armed again, close). No timer runs for any other switch or while a chat is idle. `switch-watch.test.ts` "ends the second launch's watch at its window with one timer, and only then" (no timer was asked for) and "cancels the second launch's timer on every other end" failed first. `failed-switch.test.ts` "ends and is announced at the window when the second launch runs and stays quiet" uses fake `setTimeout` and `Date`, no real wait, and failed first with no new `account-switch` event.
- A held limit alert was forgotten on a plain delivery only under the limit open at that pass. When the limit it was held under closed, or a newer limit (a screen match) replaced it, the attention went out plain and the release path then told it a second time with the reason. `LimitAlerts.alert` now forgets every held entry of that attention on any answer, keeping only the current hold. `limit-alert.test.ts` "never tells a held alert again once it went out plain after its limit closed" and "... under a newer limit" failed first with two alerts.
- The "may not have started" notice also covered a launch the owner started himself. The fallback's launch now marks whether it reached the launcher's guard (a no-op guard, so nothing else changes), and the switch watch reads the selected owner when that launch fails. The notice is given only when the guard was reached and no other launch selected an owner since. Otherwise the failure is recorded silently, with `kept_message: false`, as before K4. `switch-watch.test.ts` gained "says nothing over the owner's own launch when the fallback's was refused before its guard" (failed first with the notice) and "still proves an unchanged session when the fallback was refused before its guard" (passes before and after: the message is still kept over an unchanged session). Its case "keeps no message when the session launched while the transcript was read" now also expects no notice, and failed first. `failed-switch.test.ts` "says nothing over the owner's Resume that started before the fallback's launch" failed first with the notice. The two service cases were checked failing by putting back the previous `switch-watch.ts` and `service.ts` and running them.

Run:

- Windows: `pnpm typecheck` and `pnpm lint` exit 0 (gate lists daemon 393, cli 72, connector 10, cli e2e 4, windowsHide 101 test calls left, unchanged). `limit-alert`, `switch-hold`, `switch-watch`, `failed-switch`, `manual-continue` and migration `service.test.ts`: 163 passed. `launch-options-fallback`, ws `account-switch`, `auto-continue`, `auto-continue-coordinator`, `switching-state` and controller `reconcile.test.ts`: 91 passed. `owner.test.ts` alone, real daemon and owners with the fake `claude`: 3 passed in 80 s.
- Linux: typecheck and lint exit 0. The same twelve unit and service files plus the transcript service and continuity files: 13 files, 280 passed. `owner.test.ts` and `auto-continue-owner.test.ts`: 10 passed and 3 skipped.

Not tested: a real switch on a real account, a real second launch that stays at a prompt the status detector does not classify (the tests emit `running` by hand), the timer through a real daemon clock, a real Resume racing the fallback's launch (the test sets the status by hand), and `auto-continue-owner.test.ts` on Windows (no code on its path changed beyond the fallback's launch, which it does not reach). No browser check was run: no UI code changed.

### K5: faults between the switch fixes, page side

A review of K1, K2 and K3 together found faults on the page that none of the single reviews saw. Each was checked against the code at `62c486c1` before it was fixed, and each held. The rule for every doubt: a message the owner typed is never hidden, so when the page cannot be sure a record is Puddle's own continue message it shows a bubble. One protocol minor, 28.78.

**The Resume that sends a kept message.** After a failed switch kept "Continue.", the Resume that sends it records `resumed` once the launch returns, and Claude writes the message after that. The `resumed` marker ended the fold, so the message showed as the owner's bubble. That Resume now records the message's SHA-256 (never its text) on its `resumed` event, the transcript page projects it as `continue_sha256` on the `resumed` marker, and the chat folds the first matching user record into it. The marker still reads "Resumed", with "Puddle sent “Continue.”" in its tooltip. An ordinary Resume carries no digest, so the owner's own "Continue." after it still shows. The field is optional on a plain `z.object`: an older page strips it and shows a bubble as before, a newer page reads its absence from an older daemon the same way. The transcript route is not on the connector's allowlist, so no remote lease or phone receives it, and the profile filter needs no change.

**A message the owner typed that equals the continue message.** Two safeguards. A user record that this window's own pending message matched never folds: the window remembers the newest 32 such entry ids per session in session storage, and also counts the records its pending messages match in the same render, so no frame folds one. A record written more than two minutes after its marker never folds either. Two minutes is the switch watch's window (`SWITCH_WATCH_WINDOW_MS`), the time the daemon gives a target to be ready before it calls the switch failed, and the continue message is the launch's own prompt, written as Claude starts. Both times are the host's. A record without a time never folds. What remains: a second window, or the terminal, whose owner types exactly the continue text within two minutes of a switch whose target never wrote it. That message can still fold. It is delivered once and its text stays in the marker's tooltip, so it is misattributed, not lost.

**"Not delivered before the move".** An overtaken message is now offered back only when no user message or command that the window could not match sits strictly after its send and no later than the switch's marker. Such a record may be the message in another form (a paste placeholder, R16), so it then follows the overdue path, "Not seen in the conversation yet. Check the terminal.", which never claims it was not delivered. A record this window matched to another of its messages does not count. A record in the same millisecond as the newest record at the send is not told apart.

**Every status display.** The window title's waiting count, a tab title template's `${status}` and the dashboard's counts from session rows (and the older host fallback that counts `/api/sessions`) read `shownStatus`. A status message that does not change the shown status asks for no catalogue refresh, so the old owner's stop and the new one's start no longer refetch the dashboard's counts. That is one refetch fewer per switch, with no new request or timer.

Known limits, checked and kept:

- The dashboard's counts on a 28.35+ host come from the daemon's catalogue aggregate, which counts the stored status. `account_switching` lives in daemon memory, so a refresh during a switch for another reason (another session's status change) still counts the old owner's stop until the switch's own `sessions-changed`. Changing the aggregate would mean a daemon read of that memory inside the streamed count.
- At the oldest edge of a loaded page, a continue message whose marker falls just before the page's first entry shows as a bubble until the older page loads, because the page carries events from its first entry on. The bubble is the safe side. Fixing it needs the page to carry one event before its first entry, a daemon query change, so it is not done here.

Run on this Windows 11 machine and in the WSL clone:

- Shared `account-switch.test.ts` and `api.test.ts`: the three 28.78 cases failed first with the source change put back (the minor, the field stripped). The shared project on Linux: 71 files, 599 passed and 65 skipped. On Windows 71 files and 645 tests passed, and the two known PowerShell timeouts (`windows-acl`, `windows-security`) failed as at the previous tip.
- Daemon `failed-switch.test.ts` "records the kept message's digest on the Resume that sends it, and none on the next" failed first (`expected { was_interrupted: false, …(1) } to match object { Object (prompt_sha256) }`). Transcript `service.test.ts` "gives a Resume that sent a kept continue message its digest, and no other Resume (K5)" failed first on Linux with the projection put back (no `continue_sha256`). On Windows the gate-listed migration files that go through the session service plus controller `recovery.test.ts`: 12 files, 245 passed and 1 skipped. On Linux those, the transcript service and continuity files and the huddle session feed files (whose SQL trigger reads no payload): 16 files, 293 passed.
- Web `switch-faults.test.ts` (13, new): with the decisive lines of each fix put back (the `resumed` arming, the own-entry and window checks, the tooltip, the unexplained-record check, the matched entry ids and the five shown-status reads), 10 cases failed, and the three guards (an ordinary Resume, a message with nothing before the marker, a record matched to another message) passed. `account-switch.test.ts` passes the entries to `observeSwitches` and is unchanged otherwise. Every chat test file and every importer of a changed web module: 39 files, 389 passed on Windows and on Linux.
- Browser, headless in WSL, both themes, screenshots looked at: `chat-switch.mjs` gained a failed switch whose Resume sent the kept message ("Moved from Work to Home", then "Resumed" with "Puddle sent “Continue.”" in its title, and no "Continue." bubble) and the owner's own "Continue." three minutes after a switch (one bubble, a marker with no "Puddle sent"). The K3 views are unchanged: "Continued on Home" with no bubble and the overtaken message offered back. `chat-markers`, `chat-composer`, `perf-dialogs`, `perf-focus` (requests per focus 5 6 5 6 5, shell renders 0) and `shutdown` passed, and `perf-popups` last: medians mount/settle Settings 61/109, New agent 26/101, Layouts 16/95, host menu 17/94 ms.
- Typecheck and lint exit 0 on both. The daemon gate list stays at 393 files: every file run here was already listed, and the web package has no Windows list.

Cost: no timer and no request. The fold checks a set and a time per user record. Pending messages are matched once more per transcript change for the switch check (at most eight messages). The window keeps at most 32 entry ids per session in session storage.

Assumed about Claude Code, never seen on a real account: the positional prompt of `--resume <ref> <prompt>` is written as the first user record, as Claude starts and within two minutes of the switch marker. If it comes later the message shows as a bubble.

Not tested: a real switch or Resume on a real account, a second window typing the continue text right after a switch (the remaining case above, by reading only), the owner tests through a real daemon (`owner.test.ts`, `auto-continue-owner.test.ts`: the only daemon change is a field on the `resumed` event), the Windows e2e archives (not rebuilt, no e2e file covers switching), and a page older than 28.78 against a newer daemon (the schema strips the field, read and covered by a shared case).

### K5 review fixes

A review of K5 reported four findings. Each was checked against the code at `1a8d81e0` and each held.

- **Dashboard counts after a held model fallback.** The switch's own `sessions-changed` can come while the stored status is `exited` (the K4 hold starts there), and the hold then ends with one status event on the status it held. K5 refreshed the catalogue only when the shown status changed, so nothing refetched and the card kept the wrong count. `statusShownChanged` now remembers whether the last event was held, and the first event without `account_switching` refreshes once, even on the same status. Entering a switch still refreshes nothing. No new request beyond that one refetch per switch, no timer.
- **The phone.** The session dialogue's line under the title and the session picker's option read the stored status beside a glyph that read the shown one. Both now come from `mobile/session-labels.ts`, which reads `shownStatus`.
- **CHANGELOG wording.** It said a typed "Continue." is never hidden. Only a message sent from this window's chat, or written more than two minutes after the switch, is sure to show. A "Continue." typed into the same session's terminal tab, or in a second window, within two minutes of a marker that carries a digest can still fold. It is delivered once and the marker's tooltip quotes it. The line now says only what holds.
- **The fold window's comment.** It said a working launch writes the message well inside two minutes of its marker. The marker comes before the target's launch is prepared, and the switch watch's two minutes run from the target's own start, so a slow target that still counts as ready can write it later. It then shows as the owner's bubble, the safe side. The window is not widened. The comment, SPEC and a dated deviation in `docs/roadmap/account-switching.md` say so. Whether a real start comes that late is open for the real-account run.

Run on this Windows 11 machine and in the WSL clone:

- Web `switch-faults.test.ts` "refreshes the catalogue once when a switch ends on the status it held" failed first (`expected false to be true` on the plain `waiting_input` after the held ones). New `mobile/session-labels.test.ts` failed first with the helpers reading `session.status` (`Expected "Fix the parser · waiting_input"`, `Received "Fix the parser · exited"`). With the fixes, those two, `chat/account-switch.test.ts` and `mobile/phone-chat.test.ts` (every test importer of a changed module): 4 files, 39 passed on Windows and on Linux.
- Typecheck and lint exit 0 on both (gate lists daemon 393, cli 72, connector 10, cli e2e 4, windowsHide 101 test calls left, unchanged).
- Browser, headless in WSL, both themes: `chat-switch.mjs` passed ("Resume folds its kept message, typed Continue shows"). Screenshots looked at: `switch-resumed` shows "Moved from Work to Home", then "Resumed" and Claude's reply, with no "Continue." bubble. `switch-typed` shows the owner's "Continue." as a bubble after the marker. `chat-markers`, `chat-composer`, `perf-dialogs`, `perf-focus` (requests per focus 5 6 5 6 5, shell renders 0) and `shutdown` passed, and `perf-popups` last: medians mount/settle Settings 58/101, New agent 28/99, Layouts 15/93, host menu 22/102 ms.

Not tested: the held fallback's end through a real daemon and page together (the test drives `statusShownChanged` with the event sequence the daemon sends), the phone views in a browser (no phone check covers a switch), and a real switch on a real account.

### K6: review of the K4 and K5 fix commits

A review of the commits that fixed the K4 and K5 findings reported three faults. Each was checked against the code at `0b413f29` and each held. None loses or sends a message twice. No protocol change, no new request, no new polling timer.

- **The fallback's window timer.** The one timer set for the model fallback's second launch called `evaluate`, which ended the watch only when the wall clock read more than two minutes since the launch returned. The timer runs on the monotonic clock with 1 ms of margin, so a timer that fired a little early by the wall clock, or a wall clock stepped back during the window, left the watch alive with no second timer, and the switch stayed shown with Send blocked. The timer's firing now marks the watch expired, and `evaluate` ends an expired watch whatever the wall clock reads. A pause still holds that end until its release, and the stale-closure guard (the watch must still be the one set) stays.
- **The owner's own message after its id leaves the list.** The window kept the newest 32 ids of its own matched records in session storage. A message the owner typed that equals the continue text, sent within two minutes of a marker with its digest whose target wrote nothing, folded under the marker once 32 later sends dropped its id, or once session storage was gone (an app restart, a tab moved to another window). Such a record is now pinned once per marker in local storage under the transport's scope (`composer/own-pins.ts`): session id, the marker's audit row number and the entry id. A pin is written when the chat first sees the record as the window's own in that position, from the list as stored then, so another window's pins are kept. A later send never displaces it. The bound is at most 256 pins per frontend origin, the oldest dropped past that, and each pin needs the owner to have typed the exact continue text within two minutes of a switch or Resume that sent it. Local storage belongs to the frontend's origin, so a frontend on another port starts without them.
- **The first status event of a switch.** When the first status event the page saw for a session was the one entering a switch, `statusShownChanged` returned true and the dashboard refetched the catalogue, which could then count the old owner's `exited` for the whole switch. A missing entry with `account_switching` set now counts as unchanged, since the catalogue the page loaded holds the status from before the switch. The end of the switch still refreshes exactly once, and the remembered-status bound now applies on every path that adds an entry.

Failing first:

- Daemon `switch-watch.test.ts` "ends the second launch's watch when its timer fires, whatever the wall clock reads (K6)", with the wall clock stepped back a minute, once unpaused and once paused: on Linux `unpaused: expected undefined to be 'none'`. Its first draft awaited the verdict and hit the 60 s test timeout, so it was rewritten to read the answer after the event loop settles, with no real wait.
- Web `switch-faults.test.ts` "never folds a record this window sent, after 32 later sends or in a new window (K6)": first the missing module, then, with the pin helpers in place and `ownEntries` not yet reading pins, `expected { id: 'u2', … } to be undefined` at the pinned assertion. "keeps one pin per marker and at most OWN_PIN_LIMIT, oldest dropped (K6)" tests the helper and passed when written.
- Web `switch-faults.test.ts` "does not refresh when the first event a page sees enters a switch (K6)": `expected true to be false` on the entering event. It also checks that the end refreshes once and that 2100 held sessions leave at most 2048 remembered.

Run on this Windows 11 machine and in the WSL clone:

- Daemon `switch-watch`, `failed-switch`, `switch-hold` and `launch-options-fallback` (every test importer of `switch-watch.ts`): 4 files, 70 passed on Windows and on Linux.
- Web, every file under `test/chat/` (the importers of `pending.ts`, `use-pending.ts`, `turns.ts`, `use-status-cache-sync.ts` and `ChatPane.tsx` among them), `components/overlay-motion.test.ts` and `mobile/session-labels.test.ts`: 34 files, 372 passed on Windows and on Linux.
- Typecheck and lint exit 0 on both (gate lists daemon 393, cli 72, connector 10, cli e2e 4, windowsHide 101 test calls left, unchanged).
- Browser, headless in WSL, both themes: `chat-switch.mjs` passed. Screenshots looked at: `switch-typed` shows the owner's "Continue." as a bubble under "Moved from Work to Home", and `switch-resumed` shows "Resumed" with no "Continue." bubble. `chat-composer` passed, `perf-focus` read 5 6 5 6 5 requests per focus with 0 shell renders, and `perf-popups` last: medians mount/settle Settings 56/105, New agent 28/94, Layouts 14/100, host menu 19/103 ms.

Cost: no timer and no request. The chat reads the pin list once when it opens and writes it only when a new pin is due. Each transcript change checks the window's own records against the markers that carry a digest, usually none.

Not tested: the timer through a real daemon clock or a real wall-clock step (the test injects the clock), a real app restart or tab move with a pinned message (the test passes a fresh storage), a second window with the chat open while the first sends (it reads the pin only when its chat opens again, by reading the code), the terminal tab (never pinned, unchanged), and a real switch on a real account.

#### K6 review fixes

A review of the K6 commits reported two findings. Both held at `fe400c56`.

- **A message the switch overtook claimed Puddle's continue message, and K6 pinned it.** A "Continue." pending since before a switch began stays pending when the old owner stops. `matchPending` then claimed the target's own "Continue." after the marker, and K6 pinned that claim, so Puddle's message showed as the owner's for good. The old owner stops before the marker is recorded and an overtaken message is never sent again, so a record after the newest account switch marker cannot be it. The new `ownClaims` (`composer/pending.ts`) drops such claims, and the chat neither remembers nor pins them, so Puddle's message folds. The bubble still leaves on that match, as before, so a click cannot send it twice. A claim before the marker, or of a record without a time, stays the window's own.
- **"Per host" and "an app restart".** Local storage belongs to the frontend's origin. A local or SSH transport installs no scope, and the desktop app takes each host's port afresh when it starts, so a host served on another port after a restart starts without its pins, and every host an origin serves over time shares the 256. The CHANGELOG, SPEC, the roadmap deviations and the comments now say "per frontend origin" and "an app restart that serves the host on the same port". Keeping the pins in the client's local-sync file would cover the restart case and is not done here.

Failing first: web `switch-faults.test.ts` "never takes Puddle's continue record for a message the switch overtook (K6 review)": `expected true to be false` on `own.has('u2')`, the overtaken message's claim of the record after the marker.

Run on this Windows 11 machine and in the WSL clone:

- Web, every file under `test/chat/` (the importers of `pending.ts`, `use-pending.ts` and `own-pins.ts` among them), `components/overlay-motion.test.ts` and `mobile/session-labels.test.ts`: 34 files, 373 passed on Windows and on Linux.
- Typecheck and lint exit 0 on both (gate lists daemon 393, cli 72, connector 10, cli e2e 4, windowsHide 101 test calls left, unchanged).
- Browser, headless in WSL, both themes: `chat-switch.mjs` passed. Screenshots looked at: `switch-typed` shows the owner's "Continue." as a bubble under "Moved from Work to Home", and `switch-resumed` shows "Resumed" with no "Continue." bubble. `chat-composer` passed, `perf-focus` read 5 6 5 6 5 requests per focus with 0 shell renders, and `perf-popups` last: medians mount/settle Settings 58/106, New agent 28/94, Layouts 15/99, host menu 26/97 ms.

Not tested: an overtaken message whose marker the chat's window has dropped (`eventsInWindow`) when its claim arrives, which then counts as the window's own as before and can be pinned, a real app restart on another port, and a real switch on a real account.

## The original chat after an offline native switch (2026-12-11)

### K9: a resume refused by another owner's memory ledger write

This record sits here rather than in `persistent-runtimes.md` because the fault was found by this branch's gates and K1 to K8 are recorded here. `persistent-runtimes.md` stays the upstream foundation record.

**The fault.** In `runtime/lifecycle/agent-launch.test.ts` the original placement of an agent whose conversation was replaced by an offline `clear` stayed `exited` with no owner, or was resumed but never replayed to its viewer. At `64345d12`, the file run alone on Linux failed 18 of 31 runs (3 of 4 before any diagnostic, the rest with temporary logging, which shifts the timing): 8 at line 125 (never resumed) and 10 at the replay of the original session.

**What the product promises.** SPEC §4 (Native conversation lifecycle) says that after a native creation the service records one source-resume intent and resumes the saved original in an independent runtime. So the test asserts promised behaviour, and the fix is in the product. No owner-visible decision changed.

**The mechanism, from traces.** Every process opens the host memory ledger with `busy_timeout=0`, and a live owner writes its own grant whenever its buffers grow or trim (about 50 MiB for each snapshot, returned a second later).

- The resume that wins: the boot flush hands the captured `clear` switch to `preserveNativeSource`, the placement check passes, the intent `native_source_resume_requested` is recorded once, and `RuntimeLauncher.start` reserves the launch's memory while no owner is writing. The new owner starts and the viewer's replay arrives.
- Ordering A (line 125): the reservation's ledger open ran in the same millisecond as the first owner's grant write (in one trace the first owner's CAS started at ...220 and the daemon's open threw `database is locked` at ...221). `reserveRuntimeLaunchMemory` threw, the launch was refused as `runtime_memory_unavailable`, and since the intent was already recorded once, nothing tried again. The line that made the difference was the single, unretried open in `resources/host/bootstrap.ts`. 6 of 6 traced runs of this kind showed it.
- Ordering B (replay): the resume succeeded, but the new owner's first snapshot needed its grant to grow while the first owner trimmed its own. The CAS threw SQLITE_BUSY, the owner answered `busy` ("Runtime snapshot memory capacity is exhausted"), and the daemon invalidated the view and closed the whole socket with 1012. A browser reconnects. The test does not, so it waited out. 4 of 4 traced runs of this kind showed the owner's busy refusal, 3 with the owner's CAS busy in the ledger trace.

**Which commit widened it.** Established: both zero-wait paths come from upstream `24dc38e9` (2026-11-04), before `a53ebd97`, which the evidence file shows already failing 3 of 11. Not established: which K commit raised the rate. No bisect was run. Inferred only: the race is a window of a few milliseconds between two processes, so any change to the timing of the boot path between the switch flush and the reservation changes the odds. The K commits touch the session service's status and switch handling, not the ledger.

**The fix.** Two commits, no protocol or wire change.

- `63841979` (daemon): launch admission waits out SQLITE_BUSY for up to 5 s, in 25 ms steps, as an owner's own startup admission already did. A busy open, read or commit leaves the ledger unchanged, so this repeats no write. After a contended attempt an exact grant for the same single-use launch is observed, not written again. Exhaustion and every other error still refuse at once, and a launcher closed during the wait dispatches nothing. The huddle launcher shares it and already rechecks its authority after it. `c77c96f6` made the two existing policy tests await the now asynchronous admission (missed in the first commit's gate run, so `63841979` alone fails `policy.test.ts`).
- `09e51c6f` (runtime): an owner's snapshot, segment-snapshot and native-turn reads use the allowance's existing `waitForAdmission`, which waits only while a grant change is unresolved and refuses definitive exhaustion at once, bounded at 5 s inside the 15 s request timeout.

Failing first:

- `resources/host/launch-admission.test.ts`, which holds the ledger with a second SQLite connection and ends the hold from the injected wait: "waits for another writer…", "refuses once its bounded wait ends…" and "observes, never repeats…" failed with `SqliteError: database is locked` against the old code. The other two (exhaustion and an earlier grant) failed only because the old function threw synchronously.
- `lifecycle/launcher.test.ts` "waits out another owner holding the memory ledger instead of refusing the launch": against the old admission, `expected code 'runtime_launch_unconfirmed'`, received `runtime_memory_unavailable`. It releases the ledger once the placement shows a prepared owner, which happens in the same synchronous step as the first refused attempt. Skipped on Windows, as its neighbours are: dispatch goes through the launchd kind, which needs a numeric user. `launch-admission.test.ts` covers the wait on Windows.
- `resources/admission-wait.test.ts` "yields while a grant change meets another writer, then admits the read": `expected null to be type of 'function'` with the old single reservation. Fake timers and an injected clock, no real wait.

Run after the fix:

- Linux: the original file alone 16 times (4, then 6 and 6), 16 passed, each about 13 s. The new tests with `launcher`, `host`, `spawn-admission` and `launch-fence`: 6 files, 39 passed. The whole daemon project in four shards: shard 1 152 files passed, shard 3 151, shard 4 151. Shard 2 failed first on `policy.test.ts` (fixed in `c77c96f6`), the known `huddle/authoring/executable.test.ts` and `updates/continuity/legacy-transition.test.ts`, and once on `huddle/triggers/completions/execution.test.ts` ("Huddle adoption observation timed out" at line 112, waiting 10 s for the second completed execution). Rerun, shard 2 failed only on the two known files. `completions/execution.test.ts` then passed 9 of 9 alone. Its one failure is not explained: it reads native turns from an owner, one of the reads that now may wait, but a wait is bounded at 5 s and ends in the same refusal as before.
- Windows: every Windows gate file that imports a changed module directly or through the runtime fixture bundle (45 files) plus the two new ones: 47 files passed in 8 batches. `agent-launch.test.ts` is skipped on Windows (its fixture stops the daemon with SIGTERM) and is not on the gate list. The Windows boot and resume path uses the same launcher, ledger and owner code, so it had the same hazard and has the same fix.
- Typecheck and lint exit 0 on both (gate lists daemon 398, cli 73, connector 10, cli e2e 4, windowsHide 101 test calls left).

Not tested: a real `claude`, a real offline `/clear` on a real account, the Windows `agent-launch` flow end to end, a ledger held for longer than 5 s by a stuck process (the tests inject that), and the browser's reconnect after a refused snapshot.

### K9 review fixes

A review of `64345d12..f5240915` made four findings. All four held. Four fix commits and one lint commit, no protocol, wire or migration change.

- `700e5c41` (runtime), reads in an owner's request queue. Each controller connection runs its requests one after another, and each read could wait 5 s. Three queued reads could hold input, resize and stop for 15 s and push later requests past the 15 s request timeout, which closes the whole controller stream. The bound now belongs to the connection (`ReadAdmissionWindow` in `resources/admission-wait.ts`, fed by the queue's new `depth`). The first read that must wait opens it, later reads in the same backlog spend what is left, and a read that finds it spent refuses at once. A read that begins with nothing else queued starts a fresh bound. A snapshot now rechecks its controller after the wait, before it takes its cursor. Failing first: `admission-wait.test.ts` "bounds the wait of all queued reads together…" (three reads and an input in a real `RuntimeRequestQueue`, injected clock and fake timers) with the bound reset for every read, as before the fix, timed out at 60 s: the input was not reached within the 5.1 s the test advances. The controller recheck has no test of its own.
- `14187b2d` (docs), SPEC and the admission comment said a busy open, read or commit leaves the ledger unchanged. `RuntimeHostAllowance` treats a thrown compare-and-set as possibly committed, and the launch path relies on that when it accepts an exact revision 1 grant after a contended attempt. Both texts now say a busy attempt is treated as possibly committed, and that the launch retries only while no grant exists. The K9 entry above repeats the old sentence for `63841979`. That sentence is wrong and this one replaces it.
- `0bfecacf` (daemon), a second way the original chat missed its resume. `runtimeSwitchSettled` asked for one reconciler refresh and answered no at once when the moved runtime stayed pending or its connection was absent. A no is final: no intent, no retry, a notice, and the original chat stays exited. The check now lives in `runtime/controller/switch-settled.ts`. It waits up to 10 s, polling with backoff from 50 to 500 ms, for the reconciler's own scheduled retries to settle the runtime. It refreshes no more than once, writes nothing, stops at once when the service closes, and all of it comes before the source-resume intent. After it, `preserveNativeSource` reads the new conversation's owner again and records no intent if it changed. The CHANGELOG line for the memory race no longer says "reliably", and this cause has its own line. Failing first: `switch-settled.test.ts` with the bound set to 0 (the old behaviour) failed "waits for a runtime its first refresh left pending…", "waits for a connection that is momentarily absent" and "stops waiting at once when the service closes" (3 of 5). `native-creation.test.ts` adds "records no intent when the new conversation changed owner during the settled wait".
- `c9da60cd` and `1d24a2cb` (daemon), the launch memory wait now refuses at once when its launcher closes, instead of holding shutdown for the rest of the 5 s. The huddle launcher passes its own closed predicate. `1d24a2cb` attaches the busy error as the cause, which the lint rule requires, so `c9da60cd` alone fails `pnpm lint`. Failing first: on Linux, `launcher.test.ts` "stops a contended memory wait at once when the launcher closes…" without the launcher change: close took 5037 ms, expected under 2000. `launch-admission.test.ts` adds two cancelled-wait cases (they failed against the old function). A maintenance pause does not cut the wait short, which the finding also suggested. The pause drains admitted launches, and refusing an admitted launch would turn a brief contention into a refusal, for the resume of an original chat a final one. The pause waits at most the same 5 s inside its 30 s drain.

Run after the fixes (tip `1d24a2cb`):

- Linux: the original `agent-launch.test.ts` alone 12 times, 12 passed, 12.8 s to 13.6 s each. Typecheck and lint exit 0. The changed tests and their neighbours (`launcher`, `launch-admission`, `admission-wait`, `requests`, `decoding`, `host`, `switch-settled`, `native-creation`, `daemon-adoption`) passed. The whole daemon project in three parts (`--shard=1/3` to `3/3`): part 1 failed only the known `updates/continuity/legacy-transition.test.ts`, part 2 only the known `huddle/authoring/executable.test.ts`. Part 3 failed the known `agents/claude-code/transcript-io.test.ts`, `huddle/operations/spawns/cleanup-handoff.test.ts` and `huddle/controller/adoption.test.ts`. `cleanup-handoff` failed with `SqliteError: database is locked` in `runtime/resources/host/ledger.ts` (`initialise`, from `acquireRuntimeController`), the known class. The `adoption` failure text was lost: the step's log was overwritten by the next run before it was read. Both files then passed alone twice. Part 3 rerun failed only `host/removal/coordinator-process.test.ts`, again `database is locked` in `ledger.ts` `initialise`, the known class.
- Windows: typecheck and lint exit 0 (gate lists daemon 399, cli 73, connector 10, cli e2e 4, windowsHide 101 test calls left). Every Windows gate file that imports a changed module directly or through the runtime fixtures, 61 files including the new `switch-settled.test.ts` (added to the gate list), passed in 6 batches.

Not tested: the K9 review fixes against a real `claude` or a real offline `/clear`. A real controller stream held behind queued reads (the queue test uses the real queue with a fake ledger). The snapshot's controller recheck after a wait. The settled wait against a real reconciler whose first refresh fails (the test injects the pending state). The `adoption.test.ts` failure in part 3, whose cause is not known.

### K10: a controller start refused by another owner's memory ledger write

**The fault.** `huddle/controller/adoption.test.ts` failed alone on Linux with `SqliteError: database is locked` from `HostMemoryLedger.initialise` (the first pragma after the zero-wait open), reached from `acquireRuntimeController` when a new controller started while owners were alive. Counts before the fix, file alone, clean builds: 5 of 8 at `a53ebd97`, 3 of 8 at `64345d12` and 3 of 8 at `7bc0c532` (from the evidence file). My own runs at `7bc0c532`: 1 of 4, with the same trace, ending at `test/helpers/huddle/controller.ts:155` (`replace`). The same error from `initialise` was seen once each in `cleanup-handoff.test.ts` and `coordinator-process.test.ts` during K9's whole runs.

**What the trace shows.** The daemon's own start did not take this path. `daemon.ts` has passed the controller from `acquireRuntimeControllerWhenAvailable` since upstream `24dc38e9`, and that function already waited out SQLITE_BUSY for up to 5 s. The evidence file's statement that a daemon restarted beside live chats does not come up at that attempt is wrong for the daemon itself. The failing tests built `RuntimeConnections` without a controller, and its default parameter called `acquireRuntimeController` synchronously, with no wait. No product caller used that default. One product path did have the fault: removal.

**Caller map.** Every opener of the host memory ledger other than an owner's own allowance, read from the code at `7bc0c532`. "Read" means established by reading, "test" by a test, "inferred" by neither.

- Daemon start, `daemon.ts` through `acquireRuntimeControllerWhenAvailable` (read). Waited 5 s in 25 ms steps before this change and still does. The wait is an `await` during boot, so nothing on the event loop is blocked. After 5 s the start fails. What the supervisor or `puddle launch` does after that was not traced.
- `RuntimeConnections`' default controller (read). No product caller. The daemon and offline removal pass their own. It was the path of the `adoption` and `cleanup-handoff` failures (test: the trace above and the constructions in those files). The parameter is now required.
- `HostRemovalGuard.acquireController`, used by `prepareHostRemoval` and `finishHostRemoval` (through `withRemovalRuntimes`), `prepareHostPurge` and `applyHostPurge` (through `withPurge`), and `restoreRemovedHostServices` (read). It was synchronous with no wait. A busy ledger threw `database is locked` to the CLI caller. In `prepareHostRemoval` that happens after the services were stopped and the operation recorded, so the user saw the removal fail half done and had to run it again, which continues the recorded removal. Nothing retried it. Removal keeps owners running by default, so an owner writing its grant at that moment is the ordinary case. This is the `coordinator-process` failure class. It runs in the offline removal process, where an `await` blocks nothing else. Fixed.
- The update worker's `--start-daemon` start, recovery restart, startup inspection and the shutdown checks take the `daemon-controller` claim directly and never open the ledger (read, by searching for every ledger open and every use of that claim).
- `retireRuntimeMemoryGrant` (read). Synchronous, no wait, called while retirement claims are held. A busy open or delete throws. The `retired.json` fence is already written and the grant stays, so a later attempt finds the fence, rereads the grant and deletes it only at the same revision, or finds it gone and does nothing. Who retries: owner discovery's backoff, 1 s doubling to 30 s, for `retireMissingRuntime` and `retireMissingHuddle` (attach failures are kept as "a later retry"). The service cleanup queue for `removeRuntimeService` ("remain retryable"). The next collection pass for `retireRuntimeRelease` and `retireResultReservations`. The automatic huddle recovery coordinator, after 30 s, for `acquireHuddleRecoverySource`. Not retried: a huddle recovery asked for by hand (the error reaches the caller, before any intent, and it can be asked again) or at startup (logged, tried again at the next daemon start). The purge's `removeRuntimeService` runs only after every owner is shown exited and launches are fenced, so nothing can be writing (inferred). Huddles are refused on Windows hosts. Left unchanged, because every caller is synchronous inside held claims and a refusal there delays retirement without losing it. See "Left" below.
- `requireNoRuntimeMemoryGrants`, purge (read). A read only. It runs when every owner has exited and launches are fenced, so the only process that could write the ledger is none (inferred). A grant that still exists refuses the purge definitively anyway.
- First initialisation, `HostMemoryLedger.initialise` with no seal (read). It takes the creation and controller claims and requires that no launch exists. Before the seal, `openExisting` returns null or refuses without opening SQLite, and a second initialiser meets the creation claim. So nothing else can hold the database and it cannot contend. No wait was added for it, and the shared wait is harmless there because its schema write is one transaction.
- Owner startup, `RuntimeOwnerMemory.openWithLaunch` (read). K9's statement holds: it waits up to 5 s in 25 ms steps on a real timer around the ledger open, the grant read and the essential reservation, which needs no write because the admitted grant already covers it. It runs before the owner serves its control socket.
- Launch admission (`reserveRuntimeLaunchMemory`) and an owner's reads: K9.

**The fix.** Two commits, no protocol, wire or migration change.

- `0acd7b3a` (daemon). The wait loop moves to `runtime/resources/host/contention.ts` (`waitOutHostMemoryContention`), shared by launch admission and `acquireRuntimeControllerWhenAvailable`, with an injected clock, lateness and cancellation. It repeats the attempt only on SQLITE_BUSY, for at most 5 s, and tells the attempt whether an earlier one was contended. For the controller the attempt is safe to repeat: SQLITE_BUSY can come only from the ledger check, which runs before the claim and writes nothing on a sealed ledger. `HostRemovalGuard.acquireController` is now asynchronous and uses that wait. The guard counts as controlling from its first attempt, so a second controller and release of the guard are refused during the wait. After the wait it checks its exclusion again and releases the controller it took if that check fails. A live controller, a replaced ledger and every other definitive error still refuse at once. No seal, inode, sidecar or claim check moved. SPEC and the CHANGELOG say so.
- `0fb9a7be` (daemon). `RuntimeConnections` requires its controller. Tests that start one beside live owners take it with `acquireRuntimeControllerWhenAvailable`, as the daemon does, and the rest pass `acquireRuntimeController` explicitly where no owner exists yet.

Failing first, on Windows, against the old code:

- `runtime/ownership/controller-contention.test.ts`: 3 of 5 failed. "waits for an owner to leave the ledger…" threw `database is locked` after the old wrapper's real 5 s, since it ignored the injected wait. "refuses once its bounded wait ends…" failed `expected "vi.fn()" to be called at least once`. "stops waiting at once when its caller closes…" received `database is locked` instead of the cancellation. The two definitive-error cases (a live controller, a replaced ledger) passed before and after, as they should.
- `host/removal/controller-contention.test.ts`: 5 of 5 failed. The old synchronous guard threw `database is locked` (four cases) or `HostClaimBusy` (the live controller case) before any promise existed. The cases: the wait ends and the controller is taken, the bound ends with nothing taken and the guard reusable, a second controller and the guard's release are refused during the wait, the exclusion check after the wait releases the controller, and a live controller refuses without waiting.

Each test holds the ledger with a second real SQLite connection (`BEGIN EXCLUSIVE`) and releases it from the injected wait. No real wait.

Run after the fix (tip `0fb9a7be`, the same tree before it was split into the two commits):

- Linux: `adoption.test.ts` alone 12 times, 12 passed (7 tests each, 35 s to 75 s a run). `cleanup-handoff.test.ts` alone 6 times, 6 passed. `coordinator-process.test.ts` alone 6 times, 6 passed. Typecheck and lint exit 0. The whole daemon project in four shards: shard 1 153 files passed, shard 2 153 passed and 2 failed, the known `huddle/authoring/executable.test.ts` and `updates/continuity/legacy-transition.test.ts`, shard 3 152 passed, shard 4 152 passed. Every changed test file ran and passed in them, except `host/removal/services-live.test.ts`, which is skipped on Linux as before.
- Windows: typecheck and lint exit 0 (gate lists daemon 401, cli 73, connector 10, cli e2e 4, windowsHide 101 test calls left). The two new files are on the daemon gate list. Every daemon gate file whose imports reach a changed module, 193 files, passed in 7 batches. `adoption`, `cleanup-handoff` and `coordinator-process` are not on the Windows gate list and were not run on Windows: huddles are refused on Windows hosts, and the removal test types `stty` into a POSIX shell.

Left: grant retirement still does not wait. A busy retirement keeps its fence and grant and is retried by the callers listed above, except a huddle recovery asked for by hand or at daemon startup, which is refused before any intent. Making those callers wait means making `retireMissingRuntime`, `retireMissingHuddle` and `acquireHuddleRecoverySource` asynchronous inside their held claims, with a recheck of the binding after the wait. That was not done here.

Not tested: a daemon start, removal or restoration beside a real owner whose ledger hold lasts longer than 5 s (the tests inject that). What the supervisor or `puddle launch` does after a daemon start refused at the end of its wait. A real `puddle remove daemon`, purge or restoration on a real host. Contention on a retirement, on the purge's empty-ledger check and on a first initialisation (argued above, not run). The exclusion check after the guard's wait is tested with a spy on `requireHeld`, not with a real host update recorded during the wait. `0acd7b3a` alone was not run separately. It changes no file of `0fb9a7be`, and its tests passed in the tree that holds both.

#### K10 review fixes

One finding, real and fixed. The removal guard set its `controlling` flag before the wait, and `requireController` checked only that flag and `requireHeld`. During the wait it therefore passed with no `daemon-controller` claim held and no `runtime-controller.json` written. That check is the precondition for the destructive removal steps (service unregistration, the Windows service steps, purge and restoration). No product path runs a step beside the acquisition, since each awaits `acquireController` first, so no user could meet it. It was a latent hole, so the CHANGELOG is unchanged.

The fix keeps the reservation and the ownership apart. `controlling` still refuses a second acquisition and release of the guard from the first attempt. A new `owned` flag is set only once the controller is held and returned, and cleared on its release. `requireController` needs both. SPEC's host memory admission paragraph says so.

Failing first, on Windows: the contention case "refuses a second controller and release of the guard while the first one waits" now also asserts, inside the injected wait, that `requireController` throws `does not own`. Against the old guard it failed with `expected [Function] to throw an error`. After the fix all 5 cases pass.

Gates after the fix:

- Windows: typecheck and lint exit 0 (gate lists unchanged, daemon 401, cli 73, connector 10, cli e2e 4). The five daemon gate files that reach the guard (`host/removal/controller-contention`, `runtimes`, `startup`, `windows/guard-windows`, `windows/service`) passed, 35 tests.
- Linux: typecheck and lint exit 0. Every daemon test file that imports the guard or a removal module, 28 files: 26 passed and 2 skipped (the Windows-only files), 236 tests passed. `adoption.test.ts` and `cleanup-handoff.test.ts` once more, both passed. The whole daemon project was not run again: the change is confined to the guard, and every importer of it ran.

Not tested by the review fix: a guarded step started concurrently with the acquisition in product code, since none exists. The whole daemon project in shards after this fix.

### K11: the usage cache test and a coarse change clock

**The fault.** `agents/claude-code/transcript-io.test.ts`, "invalidates replacement, same-size rewrite, truncation, append and deleted-file observations", failed on Linux at its same-size rewrite step: usage stayed 9 instead of 5. Test and code are upstream's (`d68d577c`).

**Cause, by evidence.** The usage cache keys each file on `dev:ino:size:mtimeMs:ctimeMs`. Temporary logging (removed) recorded every one of those fields, in nanoseconds, after the cached read and after the rewrite with its mtime restored. Ten runs alone on Linux at `e8895bda`: 6 failed. In each failing run all five fields were identical before and after. In each passing run only ctime differed, by about 4 ms. A probe rewriting a file in a tight loop showed WSL2's ext4 (kernel 6.6.87.2, `CONFIG_HZ=250`) stamping ctime in steps of 4.159 ms, with 158 rewrites sharing a stamp. The evidence file's guess is confirmed: when the rename that the cache observed and the later rewrite fall in one tick of the kernel's coarse clock, no stat field can tell them apart.

**Decision: the test.** ctime is the strongest identity stat offers, and only the kernel sets it. Seeing a same-size, mtime-restored rewrite inside one tick would need a content hash of every transcript on every poll, which CLAUDE.md's bounded, reuse-unchanged discovery forbids. Claude transcripts are append-only, and any later append changes the size, so a wrong figure cannot outlive the next write. The product is unchanged and so is the CHANGELOG.

**The fix.** Before the rewrite the test waits until a probe file outside the transcript tree is stamped later than the cached ctime (at most 1000 one-millisecond steps, failing loudly past that, no fixed sleep). It then asserts that the rewrite kept inode, size and mtime and moved only ctime, before asserting the new usage. The assertion is stronger than before and no longer depends on timing.

**Runs.** Linux, file alone after the fix: 21 of 21 passed (one sync run and 20 in a row). Windows: NTFS ChangeTime reaches Node as `ctime` in 100 ns units, and the same probe saw no two rewrites share a stamp (steps of 1 to 3 ms). The file passed alone 11 of 11 on Windows, was not on the Windows gate list before and is now. Only this test file changed, so no other test imports it. Typecheck and lint pass on both.

Not tested: other Linux file systems or kernels with fine-grained (multigrain) timestamps, and macOS.

#### K11 review fixes

A review of `07cc7e6a` found two faults in the new wait. Both held against the code.

- The wait and the assertion used `ctimeNs`, but the cache's fingerprint uses `ctimeMs`, a double that cannot hold steps under about 0.24 us near today's epoch. On NTFS, whose change time has 100 ns steps, a probe and a rewrite a few hundred nanoseconds after the cached stamp could move `ctimeNs` and leave `ctimeMs` equal, so the usage assertion could still fail. The wait now compares the probe's `ctimeMs` with the cached `ctimeMs`, and the test asserts that `dev`, `ino`, `size` and `mtimeMs` are unchanged and that `ctimeMs` moved: exactly the fields the cache compares. This cannot be made to fail on demand, because it needs the rewrite to land within one double step of the cached stamp, so there is no failing run to show.
- The wait was bounded by 1000 tries of `setTimeout(1)`, which on Windows timers can take about 16 s and would hit the test's 5 s timeout before its own message. It is now bounded by 2 s of elapsed time and fails with "the file system change time did not advance within 2 s".

Runs after the fixes: Linux, the file alone 20 of 20 passed. Windows, the file alone (it is on the daemon gate list) 5 of 5 passed. Only this test file changed, and no other test imports it. Typecheck and lint pass on both.

### Whole runs after K1 to K11

In the WSL clone, three whole runs (typecheck, lint, build, the whole test run in four parts, then `pnpm test:e2e`):

- At `4e692c64`: the four known failures (`web test/ports/forward-link.test.ts`, `daemon test/huddle/authoring/executable.test.ts`, `daemon test/updates/continuity/legacy-transition.test.ts` with 2 tests, `e2e/updates/frontend-inspection.test.ts`) and two new ones. `db/huddle-migration.test.ts` listed its expected rows without the `continue_pending` column of migration 057. The test was corrected in `64345d12`. `runtime/lifecycle/agent-launch.test.ts` was the lost resume that K9 fixes.
- At `7bc0c532`: 8,825 tests passed and 6 failed in 5 files. The known four, `huddle/controller/adoption.test.ts` and `agents/claude-code/transcript-io.test.ts`. These two became K10 and K11. `agent-launch` passed.
- At `ca29c2af`: typecheck, lint and build exit 0. 8,837 tests passed and 4 failed in 3 files, all known. `pnpm test:e2e`: 26 passed and 1 failed, the known one. `adoption`, `transcript-io` and `agent-launch` passed. No node process was left running.

Browser, headless Chromium in the WSL clone at `7bc0c532`, both themes. K10 and K11 change no web file, so these were not run again:

- Fifteen scripts passed: `chat-switch`, `chat-markers`, `chat-composer`, `chat-states`, `chat-phone`, `chat-window`, `continue-message`, `chat-settings`, `migration-preflight`, `session-limit`, `profile-usage`, `shutdown`, `perf-focus`, `perf-dialogs` and `perf-popups`. Two screenshots were looked at.
- `perf-focus.mjs`: 5, 6, 5, 6 and 5 requests per focus and no shell render.
- `perf-popups.mjs`, run last. Medians for mount and settle in milliseconds: Settings 66 and 105, New agent 28 and 96, Layouts 14 and 99, the host menu 21 and 102. All are within their budgets.

On this Windows 11 machine at `ca29c2af`, on 2026-12-11:

- Typecheck, lint and build exit 0. Both development archives were built again.
- `@puddle/shared`: 656 tests passed. The CLI gate list (73 files): 696 passed. The connector: 56 passed. Script self-tests: 31 passed. The four end-to-end files passed (`windows-local`, `windows-removal`, `windows-shutdown`, `windows-upgrade`).
- The daemon gate list (402 files, three parts) was not green in any whole run. It ran twice, and its second part a third time. Every part was slow: 1,612, 1,547 and 1,864 seconds in the first run, 1,521, 1,444 and 1,821 in the second, 1,359 for the third run of part two. The last clean run, on 2026-12-09, took 396 to 587 seconds a part.
- First run: 3,529 tests passed and 20 failed in 15 files. `huddle/triggers/git/read`, `runtime/execution/codex`, `runtime/execution/windows-gemini-opencode-owner`, `runtime/lifecycle/default-launch`, `runtime/resources/host/ledger`, `sessions/migration/last-turn-transcript`, `agents/codex/lifecycle/native-observation`, `huddle/triggers/git/cancellation`, `huddle/triggers/git/watches`, `pty/conpty-helper`, `host/lifecycle/shutdown`, `huddle/triggers/custom/worker`, `huddle/triggers/git/state`, `notebooks/kernel-windows-tree` and `sessions/migration/owner`. One test of `pty/windows-pty-teardown.test.ts` failed as well.
- Second run: 3,540 passed and 9 failed in 7 files. `compilation/compilation-windows-tree`, `runtime/resources/host/ledger`, `runtime/execution/codex-native-turns`, `huddle/triggers/custom/worker`, `huddle/triggers/git/reconcile`, `runtime/execution/turn-control` and `sessions/migration/owner`. The teardown file passed (24 tests).
- Third run of part two: 1,318 passed and 6 failed in 4 files. `huddle/triggers/git/cancellation`, `huddle/triggers/git/watches`, `pty/conpty-helper` and `runtime/execution/headless-native-turns`.
- The failures are test time limits and cut-off waits: a `git init` that was ended, a 60 second test limit, a child process that did not start within 5 seconds, a wait that gave up. Three files failed in both whole runs (`ledger`, `custom/worker`, `sessions/migration/owner`). Neither they nor the sources they test changed since `a53ebd97`.
- Each of the 20 files that failed in any of the three runs was then run alone, twice. 19 passed both times. `runtime/execution/codex.test.ts` failed once of the two, at the line that expects a large reply to be held back while the host memory is taken.
- That file was then run alone on `a53ebd97` and on `ca29c2af`, alternating: 2 of 32 runs failed on `a53ebd97` and 3 of 32 on `ca29c2af`, all at the same line. So the failure is older than K1 to K11. Its cause is not established.
- The slowness is the machine's and is there on `a53ebd97` too. Part two was run on `a53ebd97` in another worktree, right before the third run at this tip. The import step took 756 seconds summed over 128 files there and 1,000 seconds over 134 files here. In the clean runs of 2026-12-09 it took 114 to 176 seconds. Only the timing of that run is used. Its pass and fail counts are not, because that worktree's `better-sqlite3` module was built for another Node and did not load.
- A load sample was taken every 20 seconds through all of it. The machine used 8 to 16 percent of its 32 logical processors on average, free memory never fell under 31 GB and disk time averaged 1 to 3 percent. In each part the test processes used about one processor for the first minutes and then about a quarter of one, while the antivirus service rose to between 0.8 and 1.0 of one processor and stayed there. Two minutes after a run ended the antivirus service used nothing. A test file started right after a part waited about three minutes in its import step (192 and 169 seconds) with the antivirus service at one full processor. The same file started twenty minutes after a run imported in 6 seconds and passed in 115.
- What the antivirus service works on is not known. Windows installed two updates on 2026-12-10, and no whole Windows run has been clean since. That is a coincidence in time, not a shown cause. Windows' drive optimiser also started whenever the machine went idle and was cancelled each time. The test file ran fast with it running, so it is not shown to matter.
- No Puddle process was left running after any run, and the window watcher logged no new window.

The build for the real-account run was made again at `ca29c2af`. Its supervisor was probed on a scratch home: it reports that it can start sessions (`contained` false), its shutdown is proven and nothing is left running.

### K12: a session without prompts stays without prompts

**The seam, checked against the code at `f47c61b7`.** The audit's reading holds. A session's `skip_permissions` is a per-session stored choice, but it does not win over the target: every launch evaluates `requested ∧ profile gate ∧ account opt-in ∧ adapter capability` (`evaluateSkip`), and `resumeSpawn` writes `false` back when that fails. So a switch carries the skip only to an account that opted in under an open gate. To any other account it moves the session with prompts on, writes the session's flag to `false` for good and raises "Permission prompts enabled". `selectContinueTarget` chose by capacity alone, so automatic continue could pick such an account, and the continued turn then waits at its first prompt with nobody there. The seam exists exactly when the session's flag is true and the target did not opt in or the profile gate is now closed. A session with prompts, or a target that opted in under an open gate, has none.

**How "this session runs with skip" is known.** From the session's stored `skip_permissions`, never from the source account's opt-in. Creation stores the evaluated value and every resume writes back `false` when the launch could not skip, and nothing turns it back on, so a true flag means the current launch ran with the skip. A gate closed after that launch leaves the running process skipping, and the flag says so.

**What changed.** `selectContinueTarget` takes `skipPermissions`. For such a session a candidate that would not skip is `prompts`, decided before the retention floor, the login check or `/usage`, so Claude is never started for it. With no target left while any candidate is `prompts`, the answer is `no_unattended`, and the coordinator refuses on its existing path with one notice and the held limit notification: "This session runs without permission prompts, and no other account that does is signed in with capacity left." The migration takes `keepPermissions` from automatic continue and checks again before anything stops (before the login check) and at every later check, the target's launch guard included, refusing with 409 `migration_prompts`. A switch by hand is unchanged. The rule is shared through `sessions/skip-permissions.ts`, which the launch's own `evaluateSkip` now uses too. No wire shape and no protocol minor.

Runs, on this Windows 11 machine and in the WSL clone:

- Failing first, on Linux: 8 of 68 tests in `auto-continue`, `auto-continue-coordinator` and `switch-permissions` failed for the right reasons. `selectTarget` was called with the account alone, the reason was "No other account is signed in with capacity left.", the target with prompts was selected (`expected 43 to be 44`) or `no_eligible` came back, and the migration went ahead into the launch, which the fixture refuses, instead of answering `migration_prompts`. Two cases passed already and stay as guards: a target that opted in receives the skip, and a session with prompts moves anywhere. So did "an opted-in account that is signed out keeps the ordinary reason".
- After the change: the three files, 68 tests, passed on both. The whole `test/sessions/migration` directory, 23 files, 358 passed and 5 skipped on Linux. On Linux also `session-service`, `integration/e2e`, `limit-alert`, `default-launch`, `notification-limit`, `pre-launch`, `exit-notices`, `claude-code`, `native-creation`, `native-background`, `transcript/continuity`, the three session HTTP route files, `push-notifications` and `db` (227 passed), and the importers of `daemon.ts` (`host/lifecycle/shutdown`, `host/removal/startup`, `host/shutdown/daemon`, four update files, `pty`, `ws-gateway-output`, `gateway-transcript`, 78 passed).
- Windows, the 34 other gate files that import a changed module, in five batches: 207, 136 (2 skipped), 10 (`auto-continue-owner` alone, real daemon and owners with the fake `claude`, 188 s), 6 (`owner` and `preflight-owner`), 81 and 42 passed. None failed.
- Typecheck and lint exit 0 on both.

The daemon part was checked again while the dialog was finished. With the five changed daemon sources put back to `f47c61b7` (the new `skip-permissions.ts` left in place, unused), 9 of the 68 tests failed on Linux. The ninth is the Windows-host case of `auto-continue-coordinator`, which now expects `keepPermissions` among the migration's options. With the sources restored the 68 passed on Linux and on Windows.

**The dialog.** For a session that runs without permission prompts, the Continue on dialog now has one more line in the existing review lines, under the continue line. It reads "Permission prompts return on <account>, which does not skip them." in the warning colour when the target did not opt in, "Permission prompts return on <account>, since this profile no longer allows skipping them." in the warning colour when the target opted in but the profile gate is closed, "Continues without permission prompts." in muted text when both allow it, and an empty line of the same height while the gate is unread for an opted-in target. A session with prompts gets no line and reads nothing for it. The account's opt-in is on the account the page already holds, so the warning shows from the first frame. No new box, border or banner, no wire change, and the confirm is never gated. The lines speak only of skipping prompts. The real-account run of 2026-12-11 saw a session's permission mode (manual, auto) carried across a switch by hand, and never exercised skipping them.

- Web `permission-line.test.ts` (5 tests, new): failed first on the missing module. The closed-gate wording was added test first: the case failed on the old sentence ("which does not skip them"), then passed. The five web files that import the migration modules, 33 tests, passed on Windows and Linux.
- Browser, `migration-preflight.mjs` in headless Chromium in WSL, extended with a sixth fixture session that runs without prompts. With its preflight and transcript held, the warning line was there before any answer, and the dialog kept 345.34 px held and after the answers. Its ink is the warning token in both themes. A session with prompts showed no line. With the target opted in and the gate closed the line named the gate, and with the gate open it read "Continues without permission prompts.". Both screenshots were looked at: the warning is one row in the warning colour between "The last turn finished, so nothing is sent." and "Checked at", with no box around it, legible in both themes. `perf-dialogs.mjs`: the quiet session kept 307.95 px and the busy session 307.95 then 446.5 px on its first opening and 446.5 px on its second, as in K1. `perf-focus.mjs` (5, 6, 5, 6 and 5 requests per focus, no shell render) and `shutdown.mjs` passed. `perf-popups.mjs`, run last, medians for mount and settle in milliseconds: Settings 62 and 107, New agent 30 and 95, Layouts 12 and 98, the host menu 22 and 103, all within their budgets.
- Typecheck and lint exit 0 on Windows and Linux.

#### K12 review fixes

Two findings, both real, both fixed.

- **A gate closed after the source stopped undid the switch.** `keepsPermissions` ran in every check, the checks after the stop included. A profile gate closed while the stop ran made the check after it refuse with `migration_prompts`, and the session went back to its own account. The finding said the session would be left stopped. It was not: the source's resume turns the skip off before its guard, so the test saw the session resume on the account at its limit, with prompts on there too. Either way the refusal gained nothing, since a closed gate puts prompts back on every account. The check now runs only before the source stops, the stop queue's own check included. After the stop the move finishes with prompts on, as before K12. A target opt-in cleared after the stop is still refused by the account comparison every check makes, and the session resumes on its own account with the skip. New test in `switch-permissions.test.ts`: the gate closes inside the stop. It failed first ("so it was not moved. The switch was not done and the session continues on the original account"), then passed.
- **A failed settings read left the dialog line empty for good.** The line now has an `unchecked` state, muted, at the same height: "Could not check whether permission prompts return on <account>." A target that did not opt in still warns, since that needs no gate. New case in `permission-line.test.ts`: it failed first (`unknown` with no text), then passed. The browser fixture gained `failSettings()`, which answers the settings read with 500, and `migration-preflight.mjs` checks the line's text and that its ink is the muted token in both themes. Both screenshots were looked at: one muted row between "The last turn finished, so nothing is sent." and "Checked at", no box, legible in light and dark.

Runs after the fixes:

- Windows: typecheck and lint exit 0. Web, the five migration files: 34 passed. Daemon, the 23 gate files under `test/sessions/migration` plus `transcript/continuity` in four batches: 202 passed, 137 passed and 7 skipped (`continuity` is not on the gate list and skips itself on Windows), 15 passed, and `auto-continue-owner` alone 10 passed in 118 s. None failed.
- Linux: typecheck and lint exit 0. The 23 migration files and `transcript/continuity`: 366 passed and 5 skipped. The five web files: 34 passed.
- Browser: `migration-preflight.mjs` passed, and the dialog kept 345.34 px held and after the answers. `perf-popups.mjs`, run last, medians for mount and settle in milliseconds: Settings 54 and 106, New agent 28 and 96, Layouts 15 and 103, the host menu 21 and 94, all within their budgets.
- Not tested: the unchecked line was seen only with the fixture's 500 answer, not with an older host or a proxy that refuses the read.

### K15: a switch while a turn runs continues the turn

**What was seen on the real accounts** (results of 2026-12-11, Phase 4, Puddle 0.5.12 at `ca29c2af`, Claude Code 2.1.303, Windows). On account b a turn ran a 40 second `node` timer, approved at a permission prompt a few seconds before. The owner moved the session to account a while it ran.

1. The session status went to `waiting_input` at the permission prompt and stayed there for the whole run of the command.
2. The dialog said "The last turn finished, so nothing is sent." and listed three identical, cut rows of Claude Code's shell wrapper (`bash -c "source .../shell-snapshots/snapshot-bash-..."`) and one row for the real command.
3. Nothing was sent after the move. Claude Code on a showed "Interrupted. What should Claude do instead?" and waited. The work went on only after "continue" was typed by hand, and the command then ran again from its start.
4. The chat kept "Ran node ... Running" with a live "Running Bash, 1 min" line and a stop control, and the status was `running`, while Claude Code sat idle at its prompt.

**Causes, in the code at `7d541dae`.**

- Wrong turn state. `lastTurnState` in `packages/shared/src/api/agents/migration.ts` returned `settled` for a newest record that is an assistant tool call (`case 'tool_call'`, about lines 75 to 78). The new `last-turn-records.test.ts` showed it: "Expected in_flight, Received settled".
- Nothing sent for a running turn. `manualContinuePrompt` in `packages/daemon/src/sessions/migration/last-turn.ts` returned nothing while the status was `running` (line 104) and nothing for `settled` (line 107). In the observed case the status was `waiting_input` and the turn read `settled`, so nothing was sent.
- `waiting_input` while the command ran. `packages/daemon/src/agents/claude-code/hooks.ts` lines 94 to 102 list the status hooks. `Notification(permission_prompt)` sets `waiting_input`. `PreToolUse` fires before the permission dialog, and nothing in the list fires after the approval until the next `PreToolUse` or `Stop`. `PostToolUse` is only in `prompt-hooks.ts` line 56, and those hooks are off (`CLAUDE_PROMPT_HOOKS_FROM = null` at line 44, never on win32 at line 334). No hook event Puddle installs marks the answer, so this was not fixed. It is a gap, and the switch decision no longer depends on it.
- Status `running` after a resume. `packages/daemon/src/runtime/execution/agent.ts` lines 83 to 96 let the screen detector decide until the first status signal. `pty/status-detector.ts` line 77 reports `running` on any output, and Claude's idle pattern `/│\s?>/` (`claude-code/index.ts` lines 500 to 508) never matches the 2.1.x composer. A resumed idle agent fires no status hook, so the redraw kept it `running`. `resume-status.test.ts` showed it: `running` and `starting` where `waiting_input` was expected.
- The chat's dead command. `toolState` in `packages/web/src/features/chat/tool-summary.ts` (lines 124 to 128) read every call without a result as running, and so did `secondaryLine` (`presentation.ts` line 133). The live line came from the daemon's `tail.open_tools` (`activity.ts` lines 237 to 246), which reads only the newest records and knows no placement events, and `waiting_input` with an open call raised the permission banner (lines 252 to 254). The composer's stop control follows the status alone (`composer/send-gate.ts` line 97).
- Three wrapper rows. The preflight walk (`sessions/migration/preflight.ts`) lists every descendant. Claude Code runs each Bash call in a wrapper shell, which the walk lists beside the command it runs. That bash forks itself for some scripts is the likely reason for three alike rows, read from the code shape and not seen.

**What was built.** Five commits.

- `99fb56f7` (protocol 28.79, behaviour only, no shape change). `lastTurnState` now has `in_flight`: a newest record that is a tool call with no result. Results, markers and commands stay as they were. `manualContinuePrompt` sends the profile's continue message for `unanswered`, `in_flight` and, when the page cannot settle it, for a `running` status. `settled` sends nothing, so a turn that truly finished still sends nothing. The guards stay: the decision is taken inside the lifecycle lock before the stop, a refused message answers 400 before anything stops, a blank message sends nothing, the message is sent at most once and never after owner input, and the preflight fingerprint still binds `busy`. On a 28.79 host the dialog says "The running turn is stopped, then continued on <account> by sending “<message>”", or "The running turn is stopped. The continue message is blank, so nothing is sent.", and "The last reply finished, so nothing is sent." for a running status over a finished reply. An older host keeps its own truthful line.
- `263ac2d2`. Once an interactive launch with no prompt reports `session_start`, before any status signal and with its control ready, the owner reports `waiting_input`. A launch with a prompt, a status hook first, or input already sent leave the status alone.
- `0d65c4a2`. In the chat a call with no result is stopped once a placement event, a later prompt or named command, an error, an interruption or a record of another response follows it. Its own response's later blocks, other results, notices, unknown records and a compaction leave it running. Its line reads "Ran node build.mjs. Stopped" and its details "It stopped before it wrote a result." A stopped subagent call says it will not return. The live line and the permission banner drop calls the chat knows ended, or calls older than the newest placement event (`chat/stopped-tools.ts`). Existing quiet lines only, no new box.
- `86b94b2a`. An optional adapter hook, `shellWrapper(command)`, names the agent's wrapper rows. Claude's predicate is in `agents/claude-code/shell-wrapper.ts`. The preflight records each row's listed parent during the walk it already makes, then leaves out a wrapper whose command is listed below it and a wrapper right below another wrapper. A chain of wrappers alone shows once, at its top. The fingerprint still binds every row and nothing more is read.
- `66c50631`. The dialog's continue line holds two lines from the moment it opens and wraps within them, so the longer 28.79 sentence reads whole at phone width and the dialog keeps its height while the line is read.

**Decisions the owner can overrule.**

- New rule: a switch by hand while a turn runs, or with a turn in flight, stops it and continues it on the new account with the profile's continue message, as an interrupted turn already was. Before this a running turn sent nothing by design.
- A running status over a page that ends on a finished reply sends nothing. The status can be stale after a resume that predates `263ac2d2`, and the transcript is the stronger evidence.
- The status after a permission answer is left as Claude Code reports it. No hook marks the answer in 2.1.303 as Puddle installs them, so the status can read `waiting_input` while an approved command runs. The switch no longer depends on it, and nothing was invented to cover it.
- A call cut short by a placement event is "Stopped", not "Interrupted", since no result says how it ended. A compaction does not stop a call.
- The continue line reserves a second, sometimes empty, line so the dialog never changes height while it is read. A very long continue message is clamped at two lines, whole in the tooltip.

**Runs.** Each failing test failed first for the stated reason, then passed.

- Shared: `last-turn.test.ts` failed on 28.78 and the missing `in_flight`. The whole `@puddle/shared` project then passed on Windows (74 files, 658 passed, 17 skipped). On Linux the shared project and the web continue line, 73 files, 626 passed and 65 skipped.
- Daemon: `last-turn-records.test.ts` (2 failures), `manual-continue.test.ts` (4 failures), `resume-status.test.ts` (3 failures), `preflight-wrappers.test.ts` (2 failures) and `claude-code/shell-wrapper.test.ts` (missing module) failed first. On Linux every daemon file that imports a changed module passed: the migration files (35 tests), the runtime execution, controller and session importers of `agent.ts` in three batches (71 passed and 1 skipped, 36, 66 passed and 7 skipped), and the importers of `preflight.ts` and the Claude adapter in three batches (169 passed and 2 skipped, 329 passed and 1 skipped, 160 passed and 8 skipped). On Windows the gate files among them, one batch at a time: 35, 43, 19 passed and 1 skipped, 75 passed and 3 skipped, 141, 104 passed and 2 skipped, and 85 passed. None failed and none needed a second run. Four files were added to the daemon gate list, now 406.
- Web: `stopped-tools.test.ts` failed first on 8 of its first 13 tests. The chat and migration test directories, 37 files and 414 tests, passed on Windows and Linux. `turns.test.ts` "a compaction splits nothing above it" failed on the first draft, which stopped calls at a compaction, and the rule was changed rather than the test.
- Typecheck and lint exit 0 on Windows and Linux after every commit.
- Browser, headless Chromium in WSL. `migration-preflight.mjs` checks the 28.79 line, the older host's line and that the whole line shows at phone width. The phone check failed first with the old one-line style. `chat-markers.mjs` now has a call the account move cut short: it reads "Ran sleep 40. Stopped" and no permission banner or running line shows although the host's tail still lists it. This browser check was not run against the code before the change, the unit tests were. The screenshots were looked at in light and dark: the stopped call is one quiet row in the existing style, and the dialog line wraps in two muted rows. `perf-dialogs.mjs` failed once on the first wrapping draft (446.5 then 466.3 px on reopening) and passed with the reserved second line: the quiet session kept 327.75 px, the busy one 327.75 then 466.30 px on first opening and 466.30 px held on reopening. `perf-focus.mjs` (5, 6, 5, 6 and 5 requests per focus, no shell render) and `shutdown.mjs` passed. `perf-popups.mjs`, run last, medians for mount and settle in milliseconds: Settings 59 and 101, New agent 26 and 100, Layouts 16 and 96, the host menu 22 and 97, all within their budgets.

**Not tested.**

- Nothing here has been seen on a real account. The new continue, the status after a resume, the stopped calls and the collapsed wrapper rows ran only with fixtures, the fake `claude` and synthetic records.
- The run showed only the start of each wrapper row, cut by the dialog. The rest of the command line, the Linux `ps` form and Git Bash's quoted path on Windows are assumed from how each host records a command line, not read from a real run. Whether the three rows were the wrapper and its forks, as the fixture has them, was not seen.
- A switch whose review said "continues" but whose turn finished before the confirm sends nothing, which is right, but the dialog's sentence was not true by then. The fingerprint binds `busy`, not the transcript.
- Owners started before `263ac2d2` keep a stale `running` status until they are relaunched. The legacy in-process owner path was not changed.
- The status gap after a permission answer is open, as said above.
- Seen in the same run and not built here, since they are outside this package: the thinking notice on the other account, the usage route counting every message on one account, new files missing from the file tree and the "Show terminal" control moving when the line above the composer changes.

#### K15 review fixes

An independent review raised three findings. All three held and were fixed, each with a test that failed first. None was rejected.

- A reply whose response stopped to call a tool settled the turn (`b689a436`). Claude Code writes each block of a response as its own record, and every record carries the response's stop reason (the recorded format of 2026-12-06: 20,704 of 20,707 assistant records have one, even when more records of the same response follow). Before the call's own record is on the page, or when it is too large to read, the newest entry is the response's thinking or text, which `lastTurnState` called `settled`, so the switch stopped the turn and sent nothing. A reply with `stop_reason` `tool_use` is now `in_flight`, in the shared rule the daemon and the dialog both use. The new shared case failed with "Expected in_flight, Received settled", and so did the new daemon case built from split records (user, thinking with `tool_use`, text with `tool_use`, no call yet), which now expects "Continue." for a running status. No shape change and no new minor: the rule belongs to the unreleased 28.79 entry, whose text says so now.
- The start-time wait raised "Waiting for your input" (`6fb2ead8`). Since `263ac2d2` every interactive launch with no prompt reports `waiting_input` at its start, and the owner armed attention on every change to it, so a Resume, a new session with no first message, a switch that sent nothing and each auto-resume at boot alerted. `RuntimeAgent` now marks that wait quiet and the host arms no attention for it. A status hook that then reports `waiting_input` arms it although the status does not change, so a turn's end alerts as before. The new owner test (`start-idle-attention.test.ts`, through the real provider owner fixture) failed on both cases with attention set at the start, then passed.
- A stale `running` could send into a finished turn when the transcript could not say (`e82ec0b2`). The switch now also asks the serving owner's last inspected state (`runtime/controller/turn-idle.ts`): native turns fully observed and the turn control ready means no turn is open, and a running status then sends nothing. Anything less is no evidence and keeps the rule. Nothing new is read or asked. The new `manual-continue.test.ts` case failed (a message was sent over an idle owner), then passed. `turn-idle.test.ts` covers the reader.

Runs after the fixes. Windows: `@puddle/shared` whole (74 files, 659 passed, 17 skipped). The daemon migration importers, 64 passed. The gate files among the importers of `agent.ts`, `host.ts` and the provider owner fixture, four batches of 8: 78 passed and 1 skipped, 19, 33, 125 passed and 1 skipped. The gate files among the migration directory and the importers of `daemon.ts`, three batches: 150, 191 and 79 passed. The web continue line, 16 passed. None failed and none needed a second run. `start-idle-attention.test.ts` and `turn-idle.test.ts` were added to the daemon gate list, now 408. Linux: shared and the web continue line (73 files, 627 passed, 65 skipped), every daemon file importing `agent.ts`, `host.ts` or the provider owner fixture in four batches (76 passed and 2 skipped, 56, 79 passed and 1 skipped, 128 passed and 3 skipped), the whole migration directory with `turn-idle.test.ts` (26 files, 378 passed, 5 skipped) and the 13 importers of `daemon.ts` (87 passed, 5 skipped). Typecheck and lint exit 0 on both after each commit. Browser, headless in WSL: `migration-preflight.mjs` and `perf-dialogs.mjs` passed in both themes (busy session 327.75 then 466.30 px, held on reopening). No web file changed, so no screenshot was taken. `perf-popups.mjs`, run last, medians for mount and settle in milliseconds: Settings 55 and 102, New agent 26 and 101, Layouts 12 and 98, the host menu 18 and 93.

Decisions the owner can overrule, in addition to those above.

- Only `stop_reason` `tool_use` makes a reply in flight. A missing stop reason still settles, as before, so a finished reply an older writer left without one never sends. A response still streaming with no stop reason on disk would therefore settle. The recorded format had 3 such records in 20,707.
- The decision above that a running status over a finished reply sends nothing stands, and is narrower to reach now: a reply that stopped to call a tool is no longer finished.
- When the transcript cannot say, an owner whose turn hooks show it idle outweighs a `running` status. The dialog does not see the owner's state, so in that one case it still reads that the running turn is continued while the daemon sends nothing into a turn that had finished.
- The start-time wait raises no alert. A session the owner resumes and leaves shows "waiting for input" without notifying him.

Not tested, in addition to the list above.

- None of the three fixes has been seen on a real account. That a 2.1.303 record of a response that goes on to a tool call is on disk before the call's record, and with `tool_use` already set, is read from the recorded format and the code shape, not watched while it happened.
- That no alert follows a real Resume was shown only through the fixture owner and its fake control, not on a desktop or through push.
- The owner-idle evidence was tested with stub state and its decision with a stub reader. A real stale owner started before `263ac2d2` was not run.

### K16: the other account does not ask again whether the folder is trusted

**What was seen on the real accounts** (results of 2026-12-11, Puddle 0.5.12 at `ca29c2af`, Claude Code 2.1.303, Windows).

1. The first open in a new folder on account a stopped at Claude Code's question whether to trust the folder (default answer "No, exit").
2. After the move by hand to account b, which had never worked in that folder, Claude Code on b stopped at "Is this a project you created or one you trust?". The chat said "Claude is waiting in the terminal", the status stayed `running` and nothing went on until the question was answered in the terminal.
3. On the way back to a the question was not asked, since a had answered it before. In the automatic switch run, on a folder both accounts had trusted, b did not ask either.
4. The record lists a folder the target never trusted as not run for the automatic switch. With this build it would have stopped at the question with nobody there.

**What was built.** One commit, `8d70d045` (protocol 28.80, additive).

- An optional adapter hook, `folderTrust`, with `read` and `carry`. Claude's is `agents/claude-code/folder-trust.ts`. It reads one value, `projects[<key>].hasTrustDialogAccepted`, from an account's `.claude.json` through the existing bounded reader (`CLAUDE_JSON_MAX_BYTES`, 16 MiB, no symlink). A key matches the session's folder, or its real path, exactly on Linux and macOS, and with backslashes as slashes, case folded and no trailing slash on Windows. `__proto__` never matches.
- The carry copies every source key that accepted the folder into the target as Claude Code wrote it, and sets only `hasTrustDialogAccepted: true` on that entry. It goes through `updateJsonFile`, the writer the account carries already use: it parses, changes the one value, writes a temporary file and renames it only if the file did not change meanwhile, and never creates a missing file. A missing projects map or entry in an existing target file is created. Every other key keeps its value. A missing, oversized or unparsable file, a projects value or entry that is not an object, a trust value that is not a boolean, or no accepted source key changes nothing and returns its reason.
- The switch (`sessions/migration/service.ts`) carries after the login, launch and store checks and before the stop, inside the lifecycle lock, on every move in both directions. It checks that both folders are Puddle's own first. A warning names the two account ids and a fixed reason, never a path or anything from the file. A failed carry never stops a switch by hand.
- "May be busy" (`sessions/migration/folder-trust.ts`): a runtime owner bound to the target account, a session row on it in `starting`, `running` or `waiting_input` (`accountHasLiveSession`, the rule shared config already uses), or a login check or usage probe Puddle runs in its folder (`accountProbeRunning`). It is decided in the same tick as the write. A busy target is never written, and its outlook is "asks" unless it already trusts the folder.
- "Would stop at the question": the target's one value is not `true` and the carry cannot run. A value that cannot be read counts as would stop.
- The preflight takes an optional `?account_id=` and then answers `folder_trust`: `trusted`, `carried` or `asks`. A bad id answers 400 `invalid_query`. It reads two bounded values and writes nothing. It is not part of the fingerprint.
- The Continue on dialog names its target in the preflight read it already makes, so no read is added and the dialog waits for nothing new. The line holds two rows from the first frame. "asks" is a warning: "Claude Code will ask on <target> whether to trust this folder, and the chat waits in the terminal until it is answered." "carried" and "trusted" are muted. A host before 28.80 shows no line.
- An automatic switch passes the folder to target selection, which leaves out a target whose outlook is "asks" (outcome `folder_trust`). When none is left the switch refuses with "Every other account would ask whether to trust this folder, and nobody is there to answer." through the existing single notice, and the session is left alone. If the carry then fails at the switch itself, it refuses with 409 `migration_folder_trust` before anything stops.

**Unsafe reasons the brief did not name.**

- The question in Claude Code covers more than the folder. It is the consent for the folder's own settings, hooks and MCP servers to run. The carry gives the target the same consent the source gave, for the same folder, and nothing wider. The source account itself does not ask again when those settings change after its answer, so the target behaves as the source already does. The question is not shown again on the target, so the owner does not see the list of what the folder would run on that account. This was kept, since he confirmed the carry, and it is listed under Decisions.
- Approvals for the folder's `.mcp.json` servers and other answers kept per folder are not carried, so those questions can still come up on the target.
- An agent started outside Puddle with the account's folder is not seen as busy. Claude Code writes `.claude.json` whole, so such an agent could later write over the carried value. The worst outcome is that the question is asked again.
- If the target becomes busy between the review and the confirm, the dialog's line said "carried" and the switch then reads "asks" and goes on. Only the manual dialog can be stale this way. The automatic switch decides at the switch.

**Decisions.**

- Confirmed by the owner on 2026-12-11 ("Carry your trust this folder answer from one account to the other on a switch?", answered "Yes, carry it"): his trust answer for a folder on one account of a profile goes with the chat to another account of the same profile, for the same folder. Nothing is trusted that he did not trust himself on some account of that profile. The risk is the first unsafe reason above.
- The owner can overrule the rest. A carried answer stays on the target when the chat moves back, and is not undone when a switch fails at the target's launch after the carry (since the review fixes the carry runs only after the stop and the review, so a refused switch writes nothing).
- The folder, its real path and any folder above either count, as Claude Code's own walk up does, and the source's nearest accepted key is carried (since the review fixes, before them only the exact folder). If Claude Code keys a linked worktree by its repository root, that key is not counted and the outlook is "asks", which the dialog says and the automatic switch avoids.
- A value that cannot be read, any unexpected shape and any failure count as "asks".
- The outlook is not bound into the preflight fingerprint. It is advice, and the switch decides again at the switch.
- The automatic switch refuses before the stop when the outlook read at the switch says "asks", rather than move into the question. If the carry after the stop still cannot reach the target, it goes back to the source (since the review fixes).

**Runs.** Each new test was seen failing first for the stated reason, except `sessions/migration/folder-trust.test.ts`, written before its module but first run after it, when it passed.

- Failing first: `agents/claude-code/folder-trust.test.ts` (missing module, then 32 passed), shared `migration-preflight.test.ts` (2 failures on the missing schema, then 6 passed), `http/migration-folder-trust-route.test.ts` (7 failures, no field, then 7 passed), `service.test.ts` "folder trust" (3 of 8 failed, then the file passed, 70 tests), `auto-continue.test.ts` and `auto-continue-coordinator.test.ts` (7 failures, then 68 passed), web `folder-trust-line.test.ts` (missing module, then 7 passed).
- Windows: typecheck and lint exit 0. `@puddle/shared` whole: 74 files passed and 1 skipped, 661 tests passed and 17 skipped. The 79 daemon gate files that import a changed module, with the three new ones, in seven batches, `auto-continue-owner.test.ts` alone: 151 passed and 2 skipped, 268, 126 passed and 1 skipped, 224 passed and 5 skipped, 248 passed and 2 skipped, 112 passed and 1 skipped, and 10. None failed and none needed a second run. The web migration directory, 5 files and 40 tests. The three new daemon files were added to the gate list, now 411.
- Linux: typecheck and lint exit 0. All 126 daemon test files that import a changed module, in three batches: 445 passed and 3 skipped (3 Windows-only files skipped), 586 passed and 18 skipped, 575 passed and 16 skipped. `@puddle/shared` whole: 72 files, 613 passed and 65 skipped. The web migration directory, 40 passed.
- Browser, headless Chromium in WSL. The new `migration-folder-trust.mjs` opens the dialog with the review held, sees the line reserved and hidden, then the asks text. The dialog height was 385 then 385 px. The read named the target. The ink is the warning colour in light (rgb 169, 116, 61) and dark (rgb 240, 179, 110). It also checks the carried and trusted texts, and that a 28.79 host shows no line. The first draft measured the height during the opening zoom (383.79 then 384.94 px) and was changed to the layout height, not the bound. This check was not run against the code before the change. The screenshots were looked at in both themes: one muted warning line in the existing style. `migration-preflight.mjs` passed and its dark screenshot shows the carried line. `perf-dialogs.mjs` (quiet session 384.94 px held, busy 384.94 then 523.48 px on first opening and held on reopening), `perf-focus.mjs` (5, 6, 5, 6 and 5 requests per focus, no shell render) and `shutdown.mjs` passed. `perf-popups.mjs`, run last, medians for mount and settle in milliseconds: Settings 58 and 100, New agent 28 and 99, Layouts 13 and 98, the host menu 21 and 97.

**Not tested.**

- Nothing here has been seen on a real account. Every run used fixtures, fake accounts and fake `.claude.json` files.
- The shape `projects[<folder>].hasTrustDialogAccepted` is unverified until the next real run. No real `.claude.json` was read, by rule. If the shape differs, every read is "asks": the dialog says the question will be asked, and the automatic switch refuses.
- How Claude Code 2.1.303 writes the key on Windows (separators, drive letter case) is not known. The match is loose on Windows for that reason. The key is copied as the source wrote it.
- That Claude Code on the target really skips the question once the value is set was seen on 2026-12-12 (see "Real accounts after K16"). Whether it keeps the value when it next writes the file was not seen.
- The `.mcp.json` server approvals and other answers kept per folder are not carried and were not tested.
- A target made busy by an agent started outside Puddle is not detected.

### K16 review fixes (2026-12-11)

An independent review of `f09e19a8..8ca9c892` reported four findings. All four were real. Three were fixed whole, and one in its safe part.

1. Only an exact key for the folder counted as trust. Claude Code walks up from the folder and counts any trusted folder above it, so an account that had trusted a parent read as "asks", and an automatic continue left it out. Fixed: the read counts the folder, its real path or any folder above either, and the carry copies the source's nearest accepted key exactly, never a wider one when a nearer one exists. A key below or beside the folder (a sibling, a name that only shares a prefix) never matches. Fixtures cover a parent, the root, a Windows drive root, a parent beside a declined entry for the folder, a parent of another shape, a sibling and a child. The walk-up rule is assumed from public knowledge, like the shape, and is unverified on a real file. Not built: counting the repository's own key for a linked worktree. Puddle keeps those under `~/.puddle/worktrees`, outside the repository, and whether Claude Code counts the repository key there is not known. Counting it wrongly would let an automatic switch pick an account that still asks, so such a session still reads "asks". A fixture pins that. Noted under Deviations in `docs/roadmap/account-switching.md`.
2. The dialog reserved two empty lines for every session and then dropped them when the reply had no `folder_trust`, so a Codex, OpenCode or Gemini session's dialog shrank. Fixed: the line is decided from the session's agent before any read. Another agent gets no line and no room. A Claude session whose reply has no answer keeps its room empty.
3. `no_trusted` was named when any account would ask, so its notice wrongly said every account would ask when another was out of capacity. Fixed: `no_trusted` needs every candidate to be `folder_trust`. A mix gives `no_trusted_capacity`, with the notice "No other account is signed in with capacity left and already trusts this folder, and nobody is there to answer its question."
4. The carry wrote the target before checks that could still refuse the switch. Fixed: it now runs after the stop, the review inside the stop queue and the task list carry, before the account changes. An automatic switch reads the outlook again without writing before anything stops and refuses there when it says "asks". If the carry after the stop still answers "asks" (the target became busy meanwhile), the automatic switch refuses with `migration_folder_trust` and the session resumes on the source, as for any failure before the launch. A failure at the target's launch after the carry still leaves the carried answer, as SPEC §5 says.

No wire shape changed: `no_trusted_capacity` is daemon-internal and only its notice text reaches the page.

**Runs.**

- Failing first, each for the stated reason: `agents/claude-code/folder-trust.test.ts` (5 of 40 failed, parent keys read as not accepted and not carried, then 40 passed), `sessions/migration/service.test.ts` "folder trust" against the old service (7 of 12 failed: the carry ran before the stop, ran on a changed review and a changed session, no outlook was read, no return to the source, then all 74 passed), `auto-continue.test.ts` and `auto-continue-coordinator.test.ts` (2 failed: `no_trusted` instead of `no_trusted_capacity`, and the capacity notice, then 70 passed), web `folder-trust-line.test.ts` (5 of 11 failed, then 11 passed). The first draft of the service test asserted inside the mocked carry, which the switch catches, so it passed on the old code. It now records what it saw and asserts afterwards.
- Windows: `pnpm typecheck` and `pnpm lint` exit 0. The 50 daemon gate files that import a changed module, in five batches of ten: 126 passed and 4 skipped, 111, 110, 181, 207. Six owner switch files (`owner`, `switch-hold`, `windows-continue`, `preflight-owner`, `ws/account-switch`, `switch-settled`): 32 passed. `auto-continue-owner.test.ts` alone: 10 passed. The web migration directory: 6 files, 54 tests. None failed and none needed a second run.
- Linux: typecheck and lint exit 0. The 81 daemon test files that import a changed module, plus `owner`, `switch-hold`, `preflight-owner`, `ws/account-switch`, `switch-settled` and `auto-continue-owner`, 87 files in three batches: 326 passed and 14 skipped (4 files skipped whole: three native-agent files and one Windows-only), 303 passed and 11 skipped, 498 passed and 5 skipped. The web migration directory: 54 passed. `@puddle/shared` was not changed and not run.
- Browser, headless Chromium in WSL. `migration-folder-trust.mjs` now also holds the review of a Claude session whose reply has no answer (385 then 385 px, the empty line stays) and of the new Codex row (328 then 328 px, no line before or after). The new parts were not run against the code before the fix. The Codex screenshot in light and the asks screenshot in dark were looked at: the Codex dialog has no trust line and no gap of its own, and the dark warning line reads as before. `migration-preflight.mjs`, `perf-dialogs.mjs` (quiet session 384.94 px held, busy 384.94 then 523.48 px on the first opening and held on reopening), `perf-focus.mjs` (5, 6, 5, 6 and 5 requests per focus, no shell render) and `shutdown.mjs` passed. `perf-popups.mjs`, run last, medians for mount and settle in milliseconds: Settings 56 and 106, New agent 29 and 94, Layouts 15 and 101, the host menu 23 and 102.

**Not tested.**

- The shape and the exact-folder carry were seen on a real account on 2026-12-12 (see "Real accounts after K16"). The walk-up rule is still assumed and unverified.
- Which key Claude Code writes when the owner answers in a linked worktree under `~/.puddle/worktrees` is not known. If it is the repository's key, the carry finds nothing for such a session and says "asks" until a real run shows the key.
- The return to the source after a carry that answered "asks" after the stop was tested with a fake owner only.

### Whole runs after K12, K15 and K16

In the WSL clone at `3d96cb21` (typecheck, lint, build, the whole test run in four parts, then `pnpm test:e2e`): typecheck, lint and build exit 0. 9,011 tests passed and 4 failed in 3 files, all known (`web test/ports/forward-link.test.ts`, `daemon test/huddle/authoring/executable.test.ts`, `daemon test/updates/continuity/legacy-transition.test.ts` with 2). `pnpm test:e2e`: 26 passed and 1 failed, the known `e2e/updates/frontend-inspection.test.ts`. No node process was left running. The whole Windows daemon gate list was not run at this tip.

### Real accounts after K16 (2026-12-12)

A throwaway test home on this Windows machine with two signed-in Claude subscriptions (`a` and `b`, in different organisations), Claude Code 2.1.303, this build at `3d96cb21` as 0.5.13. Conversation text was test canaries only. Automatic continue stayed off.

- K16, PASS. A fresh git repository was registered as a project. A session on `b` sharing its folder stopped at Claude Code's trust question, and the preflight for `a` answered `asks`. After `b` answered yes, it answered `carried`, and the dialog said so. A switch to `a` with nothing sent opened the folder on `a` with no question and reached `waiting_input` 4.7 s after the click. Back on `b`, the planted word was recalled. This shows on a real file that the `.claude.json` shape and the Windows key format K16 reads are the ones Claude Code writes, and that Claude Code skips the question once the value is set.
- For a session in a linked worktree under the test home's `.puddle\worktrees`, both accounts already trusted the folder: Claude Code asked neither, and the preflight answered `trusted`. Why is not known. Neither account had answered there.
- K15 (e) seen: after a resume that sent nothing, the status settled at `waiting_input` within about a second.
- A real Claude Code limit was seen, unplanned. Puddle's first message on a new session ran on `b`'s default model and hit its full weekly Fable window: "You've reached your Fable limit. /model to switch models." Puddle set `limit_reached_at` 3.7 s after creation and offered "Continue on a". That limit applies to one model. Target selection takes the smallest remaining value over every window, so it reads `b` as exhausted even for a Haiku session that `b` can still run, and the banner offers another account where `/model` on the same account would do. Not fixed then. Recorded as a finding, which K19 below addresses.
- Not run on real accounts: a switch during a running turn (K15 a to d) and the automatic path with a new folder. Both need a turn answered on an account that was at 99% of its week.

### Real accounts, third run (2026-12-12)

The same test home, build `3d96cb21` (0.5.13) and Claude Code 2.1.303 as the second run. The owner approved one more fake limit, in a folder new to the other account, and a few short turns on `a`. Conversation text was test canaries only.

- Automatic switch into a folder new to the target, PASS. A fresh git repository was registered as a project. A Haiku session on `b` shared its folder. After `b` answered the trust question, the preflight for `a` answered `carried`. A fake limit on `b` (the test's own hook script and a synthetic turn) moved the session to `a` with no keystroke. Limit to running on `a`: 10.0 s. Limit to `a`'s reply: 13.8 s. `a` showed no trust question. The model and the permission mode were carried, and the session id and agent ref did not change. The chat showed "Continued on a" and the reply.
- Switch by hand while a turn runs (K15), PASS. On `a` in manual mode, an approved 40 s Bash command was running. The dialog said a turn was in progress, named the background process and said "Continue." would be sent. Click to running on `b`: 7.5 s. `b` received "Continue." with no keystroke, ran the command again from its start, wrote the file once and replied. The word planted before two moves was recalled on `b`.
- Seams found. K20 addresses 15 to 17.
  - 15. At 1024 by 768 with both side panels open, the Chat and Terminal toggle sat under the terminal screen and under the Effort button. A click landed on those instead.
  - 16. After the switch by hand, Puddle's "Continue." showed as the owner's message bubble. After the automatic switch it was folded into the marker.
  - 17. After the stopped tool call the chat showed Claude Code's own records "A tool. Failed" and "No response requested."
  - 18. After a permission prompt is answered, the status stays `waiting_input` until the next tool call or the end of the turn. K15 already recorded this gap: no hook Puddle installs fires after an approval. The switch decision does not depend on it.
- Still seen: Claude Code's notice that it cannot use thinking from another organisation (a property of the two accounts, not Puddle's to fix), and the bookkeeping rows that K17 removes (K17 was not in this build).
- Grades from observation: the automatic switch A minus (D in the first run), the switch by hand while a turn runs B plus (D in the first run) and the idle switch by hand A minus. The stopped command starts again from zero because its process was ended.
- Usage after the run: `a` unchanged at 99% of its week, `b`'s session window from 12% to 18%. Teardown left no process and no scheduled task. Sign-ins were kept.

### Gemini CLI 0.73.0 (2026-12-12)

Gemini CLI 0.73.0 was installed for the test only, in a folder outside the test home, and put on the test daemon's PATH. A Gemini account was added in the same test home and the owner signed in with Google.

- Google accepted the sign-in and Gemini printed "Authentication succeeded". Google then refused the client: personal Google sign-in for Gemini CLI ("Gemini Code Assist for individuals") has ended, and Google points users to Antigravity. The routes left for Gemini CLI are an API key, a Code Assist licence and Vertex AI. None was tried.
- Findings. K21 and K22 address them.
  - G1. The login terminal runs in Puddle's own home, so Gemini asked whether to trust the `.puddle` folder.
  - G2. The add dialog's folder placeholder says `~/.claude` for every agent.
  - G3. The signed-in check looks only for files. Gemini writes `google_accounts.json` before sign-in and `oauth_creds.json` even when Google then refuses the client. Had the check run, it would have called an unusable account signed in.
  - G4. Gemini stores an API key in the Windows credential store, one entry for every account on the machine, unless `GEMINI_FORCE_FILE_STORAGE=true`. The test scripts set it. The adapter does not.
  - G5. The login hint does not say that personal Google sign-in has ended.
  - G6. Ctrl+C in the login terminal copied to the clipboard instead of interrupting, twice: once from a stale selection nobody could see, once from a stashed terminal clipboard write.
  - G7. Closing the login window with X left the account "not logged in" although the sign-in had gone through. Puddle re-checks only when the login process exits with code 0, and X only detaches the viewer.
- Read from the 0.73.0 bundle, not run: chats are now `.jsonl` files, which Puddle's discovery and resume do not find because they look for `.json`. K22 covers this.

### K19: a limit on one model is not a limit on the account

**What was seen on the real accounts** (results of 2026-12-11, second run on 2026-12-12, Puddle 0.5.13 at `3d96cb21`, Claude Code 2.1.303, Windows).

1. Account `b`'s windows were "session 26%" and "week (Fable) 100%". Account `a`'s were "week (all models) 99%" and "week (Fable) 83%". The usage route keyed them `session`, `week-fable` and `week-all-models`.
2. A new session on `b` ran `b`'s default model, Fable 5.2. Claude Code refused the turn with "You've reached your Fable limit. /model to switch models." and a line about usage credits. Puddle set `limit_reached_at` 3.7 s after the session was created, and the banner said "Usage limit reached." with "Continue on a".
3. After `/model haiku` in the terminal the same session on `b` ran normally. The full window held Fable alone.
4. Target selection took the smallest remaining value over every window, so it read `b` as exhausted for any model, a Haiku session included. Automatic continue was off in that run.

**What was built.** Protocol 28.81, additive.

- `3b5ccd00`, per-model capacity. An optional adapter hook `usageScopes` (`agents/adapter.ts`), Claude's in `agents/claude-code/usage-scopes.ts`, places a model name, a `/usage` window key and a limit text in a family (Fable, Opus, Sonnet, Haiku). A window named for one family (`week-fable`, `week-sonnet-only`) applies only to a session of that family. A session window, an all-models window, the status line's `five_hour` and `seven_day` windows and any key it cannot place apply to every session. A model name with no family word or with two (`opusplan`) places nothing. `capacityOf` in `accounts/account-checks.ts` filters by that rule and names only the sources that counted. Target selection (`sessions/migration/target.ts`) uses the session's stored `agent_model`, which the switch passes as `--model`, and the recent-limit rule (`RECENT_LIMIT_MAX_USED`) takes its highest use over the same windows. A null model is the account's default, which Puddle cannot read, so every window counts. The parity report has no session and still counts every window. The refusal notice names the model ("capacity left for Fable") when one counted.
- `571ac014`, the model of a limit. The adapter recognises "You've reached your Fable limit" (seen) and the binary's own "You've hit your Opus limit" and its Sonnet and Haiku forms (assumed) as limits. The transcript projection adds an optional `limit_model` ("Fable") to a `rate_limit` error whose text names a family, and the tail copies it to `last_error.limit_model`. Automatic continue reads it once per limit through the bounded transcript reader (2 s, an error dated within five minutes of the limit) and passes it to target selection. When the limit names a family other than the stored model's, or the stored model is null, every window counts. The held limit notice starts "Fable limit reached." when the model is known. A new local/SSH route, `GET /api/sessions/:id/continue-capacity?limit_model=`, answers each other account's capacity for the session's model by the same rule, from what the host holds: the status line's fresh windows and the usage reader's kept `/usage` windows while current. It starts no login check and never waits for a probe. Remote leases are refused it.
- `be202a63`, review fix below.
- `026e1523`, the banner. It says "Fable limit reached on b." when the tail names the model, with the same reset and refusal wording after it, and the transcript's error line says "Fable limit reached". On a local or SSH host at 28.81 it asks the route once per limit and model and offers "Continue on <account>" only for the first signed-in account in the menu's order with capacity left. When every other signed-in account is known to have none, the same line ends "No other account has capacity left for Fable.". An unknown capacity or a failed read offers nothing and says nothing, and the session menu still lists every account. A remote or older host keeps the earlier offer. The account change event marks the answer stale, and there is no polling. No action types `/model`, and nothing changes the session's model.
- `008be828`, review fix below.

**Review fixes.** A self-review against the brief's angles (a) to (j) found two faults, both fixed.

1. The continue capacity reply listed every other account, but its schema allows 64. A profile with more would get a reply the browser refuses, and each extra account cost a usage read. `be202a63` keeps the first 64 in the list's order and reads no more. A later account is unknown to the browser.
2. The banner was about 4 px taller with its action than without. With the per-model offer the action can go after the banner appears, when the host answers that no account has capacity left, so the line moved. `008be828` gives the text the action's vertical padding on desktop and touch screens. The browser check failed on this first (37.39 against 41.77 px) and now holds one height on desktop and on a phone.

The angles that found nothing: (a) a family window at 100% always counts for a session of that family, and anything not placed counts for every session. (b) An unknown key and an unknown model are tested to count every window. (c) The model is the stored `agent_model` the switch passes as `--model`, and a limit naming another family counts every window. (d) Window keys, families and limit texts are only in `agents/claude-code/`. Core and web code read the hook's answers and the `limit_model` label. (e) The recent-limit rule uses the same windows, and parity counts every window as before. (g) `limit_model` and the route are additive under 28.81, older clients strip the new tail field (tested), and the browser asks the route only on 28.81 or later. (h) The banner adds one read per limit and model and no timer.

**Decisions** the owner can overrule.

- The banner's read uses the existing usage reader, which starts its one background `/usage` read for an account whose kept reading is older than five minutes, as the profile popover and the account usage route already do. Without that refresh the banner would seldom know a capacity and would offer nothing. A failed read waits out the reader's failure time before another, so an account event cannot start a loop. Reading only what is kept, with no refresh, is a one-line change.
- A session on the account's default model (`agent_model` null) counts every window, even when its limit names Fable. In the case seen, `a` then has 1% left (its all-models week) and is still offered, and `b` reads exhausted. Taking the limit's model as the session's when none is stored would also accept an account whose only full window is another model's, such as Opus. It is not done, because the switch then launches the target's default model, which Puddle cannot read and which may differ.
- The banner offers an account with any capacity left. Automatic continue also leaves out an account that reached a limit within the hour while 90% or more used. A move by hand is the owner's choice.
- A capacity that is unknown for any other signed-in account, or a failed read, offers nothing and says nothing. The session menu still lists every account.
- A remote transport and a host before 28.81 keep the earlier offer, the first signed-in account in the menu, because neither can answer the route. Remote access to the route needs its own review.
- The plain limit notification (with automatic continue off) is unchanged, and so is what a screen reader hears ("Usage limit reached"). Only the held notice and the banner name the model.
- Without a model, the banner keeps "Usage limit reached." and names no account.
- The limit's model comes only from the transcript tail. The owner hook's limit (`RuntimeLimit`) and the runtime protocol are unchanged.

**Runs.**

- Failing first, each for the stated reason. At `3b5ccd00`: the three new or extended capacity files, 18 of 47 failed (missing functions, wrong targets), then 47 passed. The coordinator's two K19 tests failed (model not passed, notice wording), then 46 passed. At `571ac014`: 10 failures in existing files (limit text not recognised, no `limit_model` on the projection or the tail, the notice body, the model never read, `explain` called with two arguments, the disagreement case not counting every window). The new daemon files failed on the missing modules and the shared tests 7 times on the missing schemas. `security/profile-access.test.ts` "denies continue-capacity" passed before the code, since access is denied by default, and is kept as a guard. At `be202a63`: 1 failed (70 accounts answered), then 8 passed. At `026e1523`: the new `limit-offer.test.ts` failed on its missing module, and three web files failed 4 tests (no model on the limit, the wording, the error line, the capacity read not marked stale), then the four files and `account-switch.test.ts` passed, 71 tests. The browser check's first draft expected the invisible action during a refetch, where the earlier answer correctly stays. It now holds the first read of a new model.
- Windows: `pnpm typecheck` and `pnpm lint` exit 0 at `3b5ccd00`, `571ac014`, `026e1523` and the final tip (windowsHide 101 test calls in 51 files, gate lists daemon 416, cli 73, connector 10, cli e2e 4). Daemon gate files that import a changed module, one batch at a time. `3b5ccd00`: 47, 46, 81, 95 and 14 passed. `571ac014`: shared 68, the new daemon files 70, 163, then 120 passed and 2 skipped, 65, 53 and 96. The CLI gate files that import `PROTOCOL_VERSION`: 71, 109 and 90. `be202a63`: 12. None failed and none needed a second run. Web tests are not on a Windows gate list and were run on Linux.
- Linux: typecheck and lint exit 0 at `3b5ccd00`, `571ac014`, `026e1523` and the final tip. `3b5ccd00`: 14 files, 221 passed and 7 skipped. `571ac014`: 71 daemon files that import a changed module in three batches, 346 passed and 6 skipped, 242 passed and 3 skipped, 351 passed and 2 skipped. `@puddle/shared` whole, 620 passed and 65 skipped. CLI files that import `PROTOCOL_VERSION`, 23 files, 282 passed and 5 skipped. Web files that import it, 6 files, 82. `be202a63`: 12. `026e1523`: the 11 web files that import a changed module, 71 and 61. The skips are existing platform and native-agent skips.
- Browser, headless Chromium in WSL. `chat-states.mjs` now sets a Fable limit: "Fable limit reached on Work. It resets at …" with "Continue on Home", the read naming `limit_model=Fable`, the invisible action during the first read with the text width unchanged, then with Home spent "No other account has capacity left for Fable." and no action, one height throughout on desktop, and on a phone for the plain wording only (the review fixes below measure the model wording on a phone), nothing for an unknown capacity or a failed read, and the plain wording back without a model. The screenshots were looked at in both themes: the same outlined line, one row, the model and account in its words. `chat-switch.mjs` (its moving banner and refusal unchanged) passed with the `026e1523` code and at `008be828`, and `chat-phone.mjs` at `008be828`. `perf-focus.mjs` (5, 6, 5, 6 and 5 requests per focus, no shell render), `perf-dialogs.mjs` and `shutdown.mjs` passed at `026e1523` and again at `008be828`. `perf-popups.mjs`, run last each time, medians for mount and settle in milliseconds at `026e1523`: Settings 55 and 106, New agent 26 and 102, Layouts 14 and 98, the host menu 19 and 94. At `008be828`: Settings 60 and 110, New agent 28 and 100, Layouts 13 and 97, the host menu 18 and 95. The Settings dialog's worst frame median was 33 ms in the second run (17 in the first). None of these popups draws the limit banner.

**Not tested.**

- Nothing here ran on a real account. Every run used fixtures and synthetic windows. The window lines and the Fable limit text are the ones seen on 2026-12-12.
- That a window named for another family ("Current week (Opus)", "Current week (Sonnet only)") holds that model alone, and that "You've hit your Opus limit" and its Sonnet and Haiku forms mean a limit of that model, are assumed from the binary's strings and not seen.
- Whether the hook's own `error_details` for a model limit names the model was not seen. Only the transcript is read for it.
- The automatic path with a model limit (a Fable limit on `b` moving to an account with Fable capacity) has run only with fake owners.
- A model change typed in the terminal (`/model`) is not the stored model. The switch then launches the stored one, which the capacity counts. That case was not run.
- The remote app and the desktop shell were not run.

### K19 review fixes (2026-12-12)

An independent review of `3904661b..3bf9a359` reported five findings. Four were fixed. The fourth holds but is the owner's to decide, and it was not changed. No wire shape changed and the protocol stays 28.81: `expectedModel` and `migration_model_changed` are daemon-internal, and the limit's `ownAccount` is web-internal.

1. The status line counted alone. The continue capacity route counted an account's fresh status line alone when its `/usage` reading was not current, and automatic continue did the same when the `/usage` probe answered nothing. The status line holds only whole-account windows (`five_hour`, `seven_day`), never a model window such as `week-fable`. An account whose Fable week was full could then read as able to run a Fable session: the banner could offer it, and automatic continue could move the chat there to meet the same limit at once. `cc0a1ce3` adds `sessionCapacity` (`accounts/account-checks.ts`), used by both. Where the adapter places windows in model families, an account without the usage reader's answer is unknown, whatever the session's model. An adapter without `usageScopes` still counts a fresh status line alone, so the pre-K19 test of that path now runs Claude's reader without its scopes, and Claude's own case has new tests. Counting a stale `/usage` reading instead was not done, because a stale low use can overstate capacity.
2. The wrong account named. The banner named the session's current account. A switch stores the target account before it resumes, so a refetch during a switch read "Fable limit reached on a. The chat is moving to another account." with `a` the target. A chat opened after a switch from `b` to `a`, before `a` wrote anything, showed `b`'s Fable error from the transcript tail as "on a". `b1ff77d6` names the account only for a limit known to be the current account's: the session's own `limit_reached_at`, whose query already requires the current account, or a tail error dated after a launch whose baseline the pane saw. Otherwise the line reads "Fable limit reached." with no account.
3. The model counted was not the model launched. Automatic continue counted the model stored when its decision began, and the switch launched the model stored when it launched. Choosing a target can take tens of seconds (a login check and a `/usage` probe per account), and the chat's model picker stores a choice without the switch's lock. A target chosen for Haiku could then run Fable on an account whose Fable week was full, meet the limit at once and stay there behind the 30-minute guard. `b61026e5` passes the counted model to the migration as `expectedModel`, and the migration refuses with 409 `migration_model_changed` at every check before the source stops, the first before any await. The check ends with the stop: a choice stored after it is launched on the target. A switch by hand passes no model and checks none.
4. Probes started by the banner. Reading the route starts the usage reader's background `/usage` probe, a print-mode run of the agent's CLI on that account's config directory, for an account whose kept reading is older than five minutes. The brief said "no new background work". Not changed and left to the owner, see Decisions below and Deviations in `docs/roadmap/account-switching.md`.
5. Gaps in the checks. (a) The route was tested only on a bare app. `49664d5f` serves it through `buildApp` with a local lease. (b) The phone height check used only the plain wording. `7ca6808f` also measures the Fable wording on a phone, while the host answers, with the offer and with none left. (c) The browser check waited a fixed 300 ms to show that a failed read offers nothing. It now waits for an offer an earlier answer made to go after a failed read.

**Decisions** the owner can overrule.

- The banner's probes (finding 4) stay. Reading only what is kept is a small change: the route would read with `refresh: false`. With finding 1's rule an account is then unknown once its reading is five minutes old, so the banner would seldom offer anything while automatic continue is off, since only the profile popover reads usage otherwise. The bounds as built: at most one probe per other signed-in account in five minutes, five minutes after a failed probe before another, a read only when a banner mounts with an answer older than 15 s or after an account event, none on window focus and no timer.
- A failed or missing `/usage` reading now leaves a Claude account unknown, for automatic continue as for the banner, where a fresh status line alone answered before. Automatic continue then refuses with `usage_unknown` rather than risk the same limit.
- A model change while the target is chosen is a failed attempt like any other. It counts against the 30-minute guard, and its notice says "The session's model changed while Puddle chose the other account, so nothing was stopped."
- While a switch runs, and for a tail error it cannot place, the banner names no account, even when the limit was in fact the current account's.
- The banner keeps one height while the host answers, with the fixture's labels "Work" and "Home", on desktop and on a phone. A much longer or shorter account label can wrap the line differently when the answer lands. That is accepted as the content changing.

**Runs.**

- Failing first, each for the stated reason. At `cc0a1ce3`: 3 failed (`sessionCapacity` missing, target selection counted 60% left from the status line alone, the route answered 60 where it should not know), then the four files passed, 58 tests. At `b61026e5`: 7 failed (the coordinator's options lacked `expectedModel` in 4, and the three refusals in the new `switch-model.test.ts` resolved), then the two files passed, 55 tests. At `b1ff77d6`: 3 failed (no `ownAccount` on the limit, "on a" and "on b" while moving), then passed. `49664d5f` passed at once, and failed with 404 while the route's mount in `http/app.ts` was taken out for a moment. That file was restored unchanged. `7ca6808f` changes only the browser check.
- Windows: `pnpm typecheck` and `pnpm lint` exit 0 at `7ca6808f` (windowsHide 101 test calls in 51 files, gate lists daemon 417 with `switch-model.test.ts` added, cli 73, connector 10, cli e2e 4). Gate files that import a changed module, one batch at a time: `account-checks`, `continue-capacity`, `auto-continue` and `continue-capacity-route` 58 passed. `switch-model`, `auto-continue-coordinator` and `switch-permissions` 62. `migration/service`, `continue-prompt`, `failed-switch` and `manual-continue` 143. `switching-state`, `task-carry` and `auto-continue-owner` 24. `continue-capacity-route` again after `49664d5f`, 5. `accounts-routes` and `app` passed. `switch-hold`, `switch-watch`, `carry` and `launch-options-fallback` 48. `owner` and `preflight-owner` 6. None failed and none needed a second run. `claude-parity`, `parity-routes` and `account-usage-route` also import a changed module but are not on the gate list. They failed 24 tests with `not_installed` and "claude auth status did not complete", because their fake `claude` is a shell script. They pass on Linux. They were not run on Windows before the fixes.
- Linux: typecheck exit 0 at `b1ff77d6`, the last commit with typed code, and lint exit 0 at `7ca6808f`. Daemon files that import a changed module: the parity and route files with `auto-continue-coordinator`, `auto-continue-owner` and `app`, 7 files, 127 passed and 7 skipped. The migration files that call the switch, 11 files, 209 passed and 2 skipped. `continue-capacity-route` and `security/profile-access`, 25. The final set of 12 files (the switch, owner, capacity and coordinator files), 165 passed and 3 skipped. Web: `activity`, `account-switch`, `stopped-tools`, `limit-offer` and `presentation`, 82 passed, and `overlay-motion`, 4. The skips are existing platform and native-agent skips.
- Browser, headless Chromium in WSL. `chat-states.mjs` passed. The phone banner with "Fable limit reached on Work. It resets on 14 Dec at 00:28." measured 94.58 px while the host answered, with "Continue on Home" and with none left, at 390 px wide. An earlier run whose reset fell on the same day measured 74.78 px in all three. The screenshots were looked at: on a phone the offer and the none-left line in light and dark take three lines in the same outlined line with no new row, and on desktop the none-left line stays one line. `chat-switch.mjs` (light and dark, the moving banner and its refusal as before) and `chat-phone.mjs` passed. `perf-focus.mjs` (5, 6, 5, 6 and 5 requests per focus, no shell render), `perf-dialogs.mjs` (New agent mounts 38 and 40 ms, Continue on 37 to 50 ms, heights held) and `shutdown.mjs` passed. `perf-popups.mjs`, run last, medians for mount and settle in milliseconds: Settings 53 and 102, New agent 27 and 101, Layouts 12 and 100, the host menu 16 and 96.

**Not tested.**

- No fix ran on a real account.
- The race in finding 3 ran with a spy that stores a model during the login check and with a mocked target choice, not with a real model picker during a real `/usage` probe.
- The phone banner was measured only at 390 px with the labels "Work" and "Home".
- The three ungated parity and usage files on Windows, as above.

### K17: no bookkeeping rows, plain task notices, a marker that reads the same from the start

**What was seen on the real accounts** (results of 2026-12-11, Puddle 0.5.12 at `ca29c2af`, Claude Code 2.1.303, Windows, and again on the fixed builds of 2026-12-12).

1. After every turn the chat showed "1 permission-mode record not shown. The terminal holds it." and "1 system:turn_duration record not shown. The terminal holds it.", three rows per turn where one was the reply.
2. A background subagent's notice showed as a raw `<task-id>...</task-id>` row.
3. After the automatic switch the marker read "Moved from a to b" for about 5 s, then "Continued on b".

**What was built.** No wire shape changed and the protocol stays 28.81.

- Bookkeeping rows. `records.ts` in the Claude adapter now names `permission-mode` among its housekeeping types and gives the hidden `system` subtypes their own allow list, `CLAUDE_HIDDEN_SYSTEM_SUBTYPES` (`stop_hook_summary`, `informational` and now `turn_duration`). Both are counted in the page's hidden labels, which the chat shows once in its "records are not shown" note. Any other type or subtype still projects as `unknown` and keeps its row, a name close to a listed one included.
- Task notices. The projection gave a `<task-notification>` notice its inner text, so the chat's line was its first line, the raw `<task-id>` tag. `task-notice.ts` in the Claude adapter now gives the notice one plain line: the task's `<summary>` when it has one, else the text itself when it holds no tag, else a fixed line for its `<status>` ("Background task finished" for `completed` or no status, "Background task failed", "Background task stopped" for `killed`, "Background task" and another plain status word). The task's `<result>` follows on the next lines, so the chat's closed line is the summary and opening it shows the result. The id, output file and usage are never shown. An element the reader cut before its end tag keeps only the text before the next `<`. A notice Claude Code queued while busy (a `queued_command` attachment) reads the same. Only the `<task-id>` tag was seen in a real record. The other tags and the statuses `completed`, `failed`, `killed` and `blocked` come from the 2.1.303 binary's own description of the notice, read as strings without running it.
- The marker. The switch records its `migrated` event, with the continue message's digest, before the target starts, and the chat showed it as "Moved from a to b". Only when Claude wrote the message did the chat fold it into the marker, and only a folded marker read "Continued on b". `marker-view.ts` now words an `account_switch` event from the event alone: with `continue_sha256` it reads "Continued on b" from its first paint, and the folded message only adds "Puddle sent “Continue.”" to the tooltip. Without the digest it reads "Moved from a to b" and stays so. The pane's ordinary line for the event (`secondaryLine`) says the same.
- The opened task notice. Its closed line is the summary, and opening it repeated the summary above the result. `noticeDetails` (`chat/item-details.ts`) now opens a task's notice to the lines below its first, the result alone. A queued message still opens to its whole text.

Commits: `717b522b` (bookkeeping rows), `fed34e79` (task notices), `d0718a50` (the marker), `9748cbe7` (the opened notice and the headless activity check), and this record with `transcript-hooks.test.ts` added to the Windows daemon gate list (it passed there twice).

**Review fixes.** No independent review had run on this package when this was written (see "K17 review fixes" below). A self-review of the diff before this record found the repeated summary in the opened notice, fixed in `9748cbe7`.

**Decisions** the owner can overrule.

- The `permission-mode` record is dropped from the view, not used. The chat shows no permission mode anywhere, the terminal shows the current one, and only the record's type was seen, so nothing reads its keys. Showing the mode in the chat would first need its shape seen on a real account.
- `turn_duration` is hidden whatever it holds. The chat's "Thought for" line comes from the assistant record, not from it.
- A task notice shows its summary and its result. Its id, output file path and usage, and the line Claude Code writes after the tag for Claude ("Read the output file to retrieve the result"), are left out of the chat. The terminal keeps them.
- Angle brackets inside a summary or a result are the task's own words and still show. Only the notice's tags never do.
- A daemon older than this package still sends the raw notice text to a newer frontend. The frontend does not strip Claude Code's tags itself, since that knowledge stays in the adapter.
- The marker reads "Continued on b" as soon as the switch recorded a continue message, before Claude wrote it. A target that never writes it but does not end (one stopped at a folder trust question, say) keeps "Continued on b". The line changes only when a failed switch drops the digest (K4), which also raises that switch's notice, and the marker goes when a withdrawn switch takes it back (K3). The other way, "Moved from a to b" always with the message only in the tooltip, would never change at all but would lose "Continued on". As before, "Continued on b" does not name the account the chat left. Reversed by the review: see "K17 review fixes" below.
- A switch whose next message is not the one it sent (the owner typed first, or wrote "Continue." three minutes later) now reads "Continued on b" with no quote in its tooltip, where it read "Moved from a to b". The K5 browser check's expectation changed with it. Reversed by the review as well.
- A task's opened notice no longer repeats its summary. A queued message still opens whole.

**Runs.**

- Failing first, each for the stated reason. Bookkeeping, run again for this record against the pre-K17 `records.ts` and `project.ts` with the tests of the tip: 3 failed (`permission-mode` not on the list, `CLAUDE_HIDDEN_SYSTEM_SUBTYPES` missing, a page of 12 entries where 6 were expected), and the near-name test passed before as a guard, then all passed. Task notices: the new projection tests failed 7 times on raw tags (`<task-id>a1b2c3</task-id>…` as the text), then 49 passed. The marker: `marker-view.test.ts` failed 2 ("Moved from Work to Home" where "Continued on Home" was expected) and the "Moved" case passed before as a guard, then 8 passed. `chat-switch.mjs` run against the old `marker-view.ts` failed at the first paint with "Moved from Work to Home". The opened notice: `item-details.test.ts` failed 1 (the summary above the result), then 13 passed.
- Windows: `pnpm typecheck` and `pnpm lint` exit 0 before each of the three commits after `717b522b` and at the final tip (windowsHide 101 test calls in 51 files, gate lists daemon 420 with `transcript-hooks.test.ts`, cli 73, connector 10, cli e2e 4). `transcript-projection`, `transcript-hooks`, `pages` and `follower` passed, and at the tip `transcript-hooks`, `transcript-projection` and `pages` 91 passed. `last-turn-records`, `last-turn-transcript` and `gateway-transcript` passed. `claude-code`, `chat-projects-routes` and `auto-continue-owner`: in the first run `auto-continue-owner` failed one test ("records a target that ends at once as a failed switch and keeps the message for one Resume", 22.2 s), whose failure text was not kept. It then passed alone twice (10 passed, the second in 144 s) and the same three files passed again together, 44 tests in 181 s. Three files that import the changed projection are off the gate list and fail here before any projection runs: `sessions/transcript/service.test.ts` (24 failed, `transcript_unavailable`), `http/session-transcript-route.test.ts` (2 failed, 404) and `http/session-transcript-subagent.test.ts` (3 failed). Each fixture links the account's `projects` folder to the store with a directory symlink, which this machine does not create, so locating the transcript fails. They pass on Linux. Web, not on a gate list: the six files that import `marker-view` 72 passed, `item-details` 13.
- Linux: typecheck and lint exit 0 before each commit after `717b522b` and at the final tip. Daemon: `transcript-projection`, `transcript-hooks`, `pages`, `follower` and `service`, 147 passed. `last-turn-records`, `last-turn-transcript`, `gateway-transcript`, `session-transcript-route`, `session-transcript-subagent` and `chat-archive`, 48 passed. `continuity`, `auto-continue-owner`, `claude-code`, `chat-project` and `chat-projects-routes`, 56 passed and 2 skipped (existing platform skips). Web: `marker-view`, `account-switch`, `presentation`, `stopped-tools`, `switch-faults` and `overlay-motion`, 72 passed. `item-details`, `presentation`, `conversation-notes` and `marker-view`, 42 passed.
- Browser, headless Chromium in WSL. `chat-switch.mjs` records every text the account marker shows from its first paint: only "Continued on Home", before Claude wrote the continue message and after, at the same width and height, in light and dark. `chat-activity.mjs` reads the activity conversation as the daemon now projects it: "Agent "Check the colour" completed" opening to "The colour is green." alone, a plain "Background task finished" line, no notice with a tag, no row naming `permission-mode` or `turn_duration`, one "2 mystery-record records not shown" row, and "9 records are not shown in the chat" opening to `permission-mode 2` and `system:turn_duration 2`. `chat-markers.mjs` passed. The screenshots were looked at in both themes: the marker sits in the same place before and after the reply arrives, the notice line is muted like the other secondary lines with its result under it, and the hidden note lists the two labels. `perf-focus.mjs` (dark: 5, 6, 5, 6 and 5 requests per focus, no shell render), `perf-dialogs.mjs` (heights held, New agent mounts 53 and 49 ms) and `shutdown.mjs` passed. `perf-popups.mjs`, run last, medians for mount and settle in milliseconds: Settings 82 and 105, New agent 45 and 105, Layouts 22 and 100, the host menu 33 and 104. Settings mounted slower than in the K19 runs (53 to 60), its five runs from 68 to 93, within its budget. This package changes none of these popups.

**Not tested.**

- None of this has been seen on a real account. Every run used synthetic records and fixtures.
- Only the `<task-id>` tag of a task notice was seen in a real record. The `<summary>`, `<status>`, `<result>`, `<usage>` and `<output-file>` tags and the four statuses come from the 2.1.303 binary's strings. A notice Claude Code queued while busy was not seen at all.
- The keys of the `permission-mode` and `turn_duration` records are not read, and their shapes are not checked.
- The marker going from "Continued on b" to "Moved from a to b" after a failed switch was not run in the browser at this package. The web tests cover the failed switch's marker without its digest.
- On Windows the transcript service and route files, as above, so the service path with the new projection ran on Linux only.
- The remote app and the desktop shell were not run.

### K17 review fixes (2026-12-12)

An independent review of `b8b92590..8a6cf959` reported five findings. All five held and were fixed. No wire shape changed and the protocol stays 28.81.

1. The marker still changed after its first paint. K17 worded an account switch marker "Continued on b" when its event carried the continue message's digest. The daemon records that digest before the target starts, and a failed switch drops it from the same event afterwards (K4). A switch whose target ended before it was ready (an expired login, a crash, "No, exit" at the folder trust question) read "Continued on b" for a few seconds, then "Moved from a to b". Where no `switch_failed` was ever recorded (a daemon restart inside the two-minute watch, a target held at a prompt past it, the owner typing "Continue." himself under the marker) it kept claiming a continuation that did not happen. `e4977eb6` words the marker by the move alone: "Moved from a to b", or "Moved to another account" with both labels gone, whatever the event carries. The folded message only adds "Puddle sent “Continue.”" to the tooltip, and a failed switch only takes that away. "Continued on" no longer appears in the chat. A withdrawn switch (K3) still takes the whole marker away, as before.
2. A status named like an object key broke the chat. The task notice's status table was an ordinary object, so `<status>constructor</status>` or `<status>__proto__</status>` read the prototype's value, and the projection threw `ERR_INVALID_ARG_TYPE` in `headBytes`. Every page holding that record then failed with `transcript_unavailable`. Claude Code does not write such a status, so it takes text the owner typed or pasted. `15cd3c51` keeps the statuses in a Map. `constructor` reads "Background task constructor" like any other plain word, and `__proto__`, not a plain word, reads "Background task finished".
3. A long notice line was cut. A notice's line was one line with an ellipsis, its whole text only in the tooltip, which touch cannot reach. A task's summary often ends with how the task ended ("failed with exit code 1"), so at phone width or in a narrow pane the outcome was hidden, and a task with a result opened to the result alone. `80db8836` wraps a notice's line, as a plain line and as the line of a notice with something to open (`ChatDisclosure`'s new `wrap`, which keeps the chevron beside the first line). Other secondary lines keep one line and their tooltip.
4. A cut result read as whole. The notice kept the summary and the start of a subagent's result within its 1 KiB bound and cut it mid-word with no sign, and a result the reader cut before its end tag kept its text as if it were whole. `d52e61c4` ends every part shown only in part in "…": a result cut by the bound or by the reader, a summary longer than the bound or cut by the reader, and plain text without tags cut either way. A whole notice is unchanged. The cut is marked in the text, with no wire change, rather than with a new `text_cut` flag and the chat's "Shown in part" line.
5. Two gate files were missing. `follower.test.ts` and `gateway-transcript.test.ts` reach the changed projection and pass on Windows, but were off the daemon gate list. `2d9e080d` adds them after each passed alone again (22 and 13 tests). The list holds 422 files.

**Decisions** the owner can overrule.

- The account switch marker always reads "Moved from a to b". This reverses the K17 decision above that kept "Continued on b". The marker cannot know at its first paint whether the message will arrive, and no line worded from the digest stays true when a later event drops it. Whether the message reached Claude shows in the tooltip and by the absence of a "Continue." bubble.
- A notice's line wraps however long it is, up to the daemon's 1 KiB bound, so a very long summary takes several lines on a phone. Cutting it after a few lines was not done, since that would hide the outcome again.
- A notice the reader cut before an end tag gets "…" even when the cut fell just after the text, such as inside the result's end tag. Nothing says whether any of the result was lost, so it is marked as cut.
- A queued message's opened text, also cut at 1 KiB, still has no cut mark. That was outside the finding.

**Runs.**

- Failing first, each for the stated reason. The status: the new projection test failed with `TypeError: The "string" argument must be of type string ... Received function Object` from `headBytes`, then 50 passed. The cut mark: 4 failed (a reader-cut result read "rrr" where "rrr…" was expected, the long result did not end in "é…", the new bound test, a reader-cut summary read `Agent "Lo` where `Agent "Lo…` was expected), then 52 passed. The marker: `marker-view` and `account-switch` failed 5, the new case seeing both "Continued on Home" and "Moved from Work to Home" for one event, then 23 passed. `chat-switch.mjs` against the K17 `marker-view.ts` failed at the first paint with "Continued on Home", and a scratch probe of the new failed-switch step alone (not committed) recorded "Continued on Home" then "Moved from Work to Home". With the fix the probe recorded only "Moved from Work to Home". The wrap: the new `secondary-item.test.ts` failed 2 on the `truncate` class while its guard for other lines passed, then 3 passed. `chat-activity.mjs` against the old components failed at desktop width with "... wraps" (`true !== false`).
- Windows: `pnpm typecheck` and `pnpm lint` exit 0 before each of the four code commits and at the tip `2d9e080d` (windowsHide 101 test calls in 51 files, gate lists daemon 422, cli 73, connector 10, cli e2e 4). Gate files that import a changed module, one batch at a time at the tip: `transcript-projection`, `transcript-hooks` and `pages` 94 passed. `follower`, `gateway-transcript`, `last-turn-records` and `last-turn-transcript` 50. `claude-code` and `chat-projects-routes` 34. `auto-continue-owner` alone 10, in 130 s. None failed and none needed a second run. Web, not on a gate list: `marker-view`, `account-switch`, `presentation`, `stopped-tools`, `switch-faults`, `overlay-motion`, `secondary-item`, `item-details` and `open-state`, 93 passed.
- Linux: typecheck and lint exit 0 at the tip. They were not run on Linux before each commit. Each code commit's own test files passed on Linux before it was made. At the tip, daemon: `transcript-projection`, `transcript-hooks`, `pages`, `follower`, `service`, `gateway-transcript`, `last-turn-records`, `last-turn-transcript`, `session-transcript-route` and `session-transcript-subagent`, 196 passed. `chat-archive`, `continuity`, `auto-continue-owner`, `claude-code`, `chat-project` and `chat-projects-routes`, 58 passed and 2 skipped (existing platform skips). Web: the same nine files, 93 passed.
- Browser, headless Chromium in WSL, light and dark, screenshots looked at. `chat-switch.mjs`: the marker reads "Moved from Work to Home" from its first paint, after the message folds in (tooltip "Puddle sent “Continue.”", same size) and, in the new step, after the switch fails: marker, message, `switch_failed`, pull, then a "Continue." bubble under the marker, which keeps its text and size and loses "Puddle sent". Its observer saw one text. The K5 typed-later step reads "Moved from Work to Home" too. `chat-activity.mjs`: two long task notices, one with a result to open, wrap and end inside their lines at 1280 and 390 px. The phone screenshots show the plain one on three lines ending "failed with exit code 1" and the other on two with its chevron beside the first. `chat-markers.mjs` and `chat-phone.mjs` passed. The output of the first batch was cut before these four checks' lines, so they ran once more on their own and passed. `perf-focus.mjs` (5, 6, 5, 6 and 5 requests per focus in both themes, no shell render), `perf-dialogs.mjs` (heights held, New agent mounts 37 and 42 ms) and `shutdown.mjs` passed. `perf-popups.mjs`, run last, medians for mount and settle in milliseconds: Settings 58 and 104, New agent 24 and 103, Layouts 12 and 100, the host menu 20 and 103.
- After the last check `wsl-leak-clean2.sh 300` stopped nothing and found no node process in WSL. On Windows no node, PowerShell, ConPTY, hidden-launcher or conhost process names a temporary directory of these runs or this worktree. Nothing of these runs is left.

**Not tested.**

- None of this has been seen on a real account. Every run used synthetic records and fixtures.
- A daemon restart inside the switch watch, and a target held at a prompt, ran only as the web reading an event with or without its digest, which now gives the same line either way.
- The statuses `constructor` and `__proto__` ran only as synthetic text.
- The cut mark ran only on synthetic notices. A real subagent result longer than 1 KiB was not seen.
- Wrapping was measured at 1280 and 390 px in the headless browser only. The desktop shell and a real phone were not run.

### K18: usage is counted for the account that answered

**What was seen on the real accounts** (results of 2026-12-11, seams 7 and 13, and the second run on 2026-12-12, Windows).

1. After a chat moved from `a` to `b` and back, the usage route gave `a` 33 messages and all the tokens and `b` none, though `b` answered four turns.
2. Later in the same run it gave 47 messages to `a` and 47 to `b`.
3. In the second run both accounts again showed the same count, 62 and then 71.

Every account of a profile reads the shared conversation store through its links, so each account's scan counted every adopted conversation as its own. Why `b` read none at seam 7 was not established. Its scan may have run before the store was linked into its folder, or the route answered from an earlier reading.

**What was built.** Protocol 28.82, additive, in `29ad6ba6`.

- The evidence. Puddle's own record of runtime owners: each owner's account, which never changes, and when the owner started and ended (`runtime_bindings`), with every conversation it held, from its launch placement and the placements its native switches moved it to (`runtime_segments`, through a placement alias's canonical row, and the conversation the binding names). A switch stops the source's owner before the target's starts. `db/stores/conversation-runs.ts` reads one page of owners of a profile's agent at a time over `idx_runtime_profile`. `agents/accounts/usage-runs.ts` reads them in pages of 500 and yields to the event loop between pages. No credential file is read.
- The rule, provider-neutral, in `agents/accounts/usage-attribution.ts`. A conversation that only one account's owners held is wholly that account's, so a conversation that never moved counts as before, and other accounts skip its file without opening it. A conversation no owner held is the account's own in its own folder and shared when read through a link. Otherwise each record goes by its time to the owners holding the conversation then, or outside every owner to the owners beside it, and before the first or after the last to that owner. One account owns the record. Several share it. A record without a readable time is shared by every account that held the conversation.
- Claude's side, in `agents/claude-code/`. The transcript listing says whether a file was reached through a link (a symlinked or junctioned project folder, or a symlinked file). The record reader keeps the top-level `timestamp` on both its fast path and its bounded large-record path. The scan credits each file whole or record by record, keys its file cache by fingerprint and credit, and answers own and shared totals apart. A scan asked a different question while one runs waits for it and answers its own question. `usageStats(account, attribution)` passes the attribution through. The background refresh reads the owners inside each refresh.
- The reply. `agent_usage` holds only the account's own turns. The new optional `agent_usage_shared` holds the turns it shares, counted for each account that may have written them and in no account's own totals. The profile popover appends "· 5 shared" to the same token line, and its hover gives both totals and says Puddle cannot tell which account answered them.

**Review fixes.** A self-review against the brief's angles (a) to (j), before the commit, found three faults. All were fixed in `29ad6ba6` before it was made.

1. The scan's coalescing answered any caller with the running scan's result. With attribution, a question asked during a scan with different runs, or without attribution, would have been answered with the other question's totals. A scan asked a different question now waits for the running one and then runs its own. The new test failed on the old rule (1 input token where 3 were expected), then passed. A first draft of the new guard would also have returned nothing when no scan ran and no attribution was given. It was caught before any run.
2. A comment said Claude Code stamps every record with a time. The evidence is the structure survey of desktop-app files, and whether the CLI writes the same is fact R1, unconfirmed. The comment now says so, and a record without a time is shared.
3. The owner loader's comment said an unreadable owner time could only make records shared. A widened run can still be the only holder at a time and own the record. The comment now says what it does.

The angles that found nothing. (a) Each record is either one account's own, shared by named accounts, or another account's, and the tests sum every record exactly once over both accounts. (b) A conversation one account ran is credited whole and tested unchanged against the scan without attribution. (c) The rule for records without a time and for conversations no owner held is in SPEC, tested and shown in the popover. (d) The subscription windows and their probe are untouched. (e) Only Puddle's database and transcripts are read. (f) Cost is measured below. (g) Time parsing and the link flag are in `agents/claude-code/`, and the rule reads only refs, times and accounts. (h) The wire change is 28.82 in `PROTOCOL.md`, `SPEC.md` and the shared tests. (i) The gates are below. (j) The Not tested list says it was not seen on a real account.

**Decisions** the owner can overrule.

- The credit comes from runtime owners, not from switch events. Switch events miss a native resume that moves a placement to another account, catalogue placements of one conversation in several projects, and failed switches whose target never ran.
- An owner's whole life holds every conversation it held, since segments carry event cursors and no times. A record can then be shared where an owner held another conversation part of the time. It is never credited to an account whose owner did not hold the conversation at its time. Corrected by the review: that last sentence was false as built, see "K18 review fixes" below.
- A conversation no owner held is shared when read through a link. That covers conversations from before runtime owners and those Claude wrote outside Puddle in a project folder that was later adopted. Before K18 they counted in full for every account. The catalogue's preferred account is not used, since after adoption any account's scan may have found the conversation first. Corrected by the review for a profile with one account, see below.
- A record outside every owner goes to the owners beside it, and both share it when they are different accounts. Before the first owner it is the first owner's, and after the last the last owner's. Reversed by the review, see below.
- Overlapping owners share what falls in the overlap. An end the daemon recorded late, after a restart, can only make records shared.
- A shared record counts in full in each candidate's `agent_usage_shared`, not divided between them, since a split would invent precision.
- The popover shows only the shared message count on the line, so the line keeps its height, with the token totals in the hover.
- Each account's refresh reads the profile's owners afresh, not shared between accounts, for simplicity. The cost is measured below.
- Other agents are unchanged. They answer without `agent_usage_shared` and share no conversation store.
- A turn copied into a fork's file with its old time counts again under the fork, as it did before K18. Reversed by the review across accounts, see below.

**Runs.**

- Failing first. `accounts/usage-attribution.test.ts` and `accounts/usage-runs.test.ts` failed on their missing modules, then 9 and 3 passed. `claude-code/usage-attribution.test.ts`: its five scan tests failed on the old scan (for one, `b` counted 802 messages from a store of conversations `a` ran, where 1 was expected), then passed. The coalescing test failed on the old rule as above, and the route test failed with the route and the refresh as committed before (no `agent_usage_shared`, own totals counting everything), then both passed, 7 in all. Shared: 3 of the 4 new tests failed on the old schema (the 28.82 floor, the pinned version and refusing a value that is not totals), then 46 passed. "Carries the turns Puddle cannot place" passed before too, since the reply is a loose object that keeps unknown keys. Web `usage-row.test.ts`: 2 new tests failed (no shared count on the line, no hover), then 9 passed. The browser check's new assertions were written after the code and not run before it.
- Windows: `pnpm typecheck` and `pnpm lint` exit 0 (windowsHide 101 test calls in 51 files, gate lists daemon 425, cli 73, connector 10, cli e2e 4). The 71 daemon gate files that import a changed module, in six batches: 144 passed and 4 skipped, 116 and 1, 118 and 5, 81 and 5, 195, 133. `@puddle/shared` whole: 671 passed and 17 skipped. The 7 web files that import a changed module or `PROTOCOL_VERSION`: 91 passed. The 26 CLI gate files that import `PROTOCOL_VERSION`: 150 and 183 passed. The 2 connector gate files: 2 passed. After `pnpm build`, the three e2e gate files that import it, one at a time: `windows-local` (87 s), `windows-removal` (115 s) and `windows-shutdown` (99 s), 1 passed each. None failed and none needed a second run.
- Linux: typecheck and lint exit 0. The 109 daemon files that import a changed module, or a changed module's helper and the usage route, in four batches: 343 passed and 3 skipped, 282 and 21, 214 and 17, then 340 passed, 6 skipped and 2 failed. The two are the known `updates/continuity/legacy-transition.test.ts` ("reconcile: 2 session(s) marked interrupted"), which fails the same way on upstream. `@puddle/shared` whole: 623 passed and 65 skipped. The same 7 web files: 91 passed. The skips are existing platform and native-agent skips.
- Browser, headless Chromium in WSL. `profile-usage.mjs` now gives the signed-in account shared turns: the token line reads "12.3k in · 6.1k out · 4.2M cached · 87 msgs · 5 shared", is not cut off, and carries the hover. The popover measured 378, 378 and 378 px before the reply, at the reply and after the windows, in both themes. The screenshots were looked at in both themes: one line, the same muted colour, nothing moved. `perf-focus.mjs` (5, 6, 5, 6 and 5 requests per focus, no shell render), `perf-dialogs.mjs` and `shutdown.mjs` passed. `perf-popups.mjs`, run last, medians for mount and settle in milliseconds: Settings 55 and 102, New agent 25 and 101, Layouts 12 and 99, the host menu 21 and 102.
- Cost, measured on Windows against the built daemon with a scratch script outside the repository. 20,000 owners of 5,000 conversations: three loads took 344, 687 and 294 ms in 41 pages, the longest page 17, 46 and 9 ms. A linked store of 2,000 transcripts of 40 counted records, a fifth of them moved between the accounts: the scan without attribution (as before K18) took 2,971 ms first and 1,092 ms from its cache. With attribution `a` took 2,261 and 918 ms and `b` 1,162 and 456 ms. The longest event loop delay during each scan was 11 to 14 ms, against 11 ms before. Every record counted once: 52,800 and 22,400 own and 4,800 shared make the 80,000 written. The large store test also holds `b` to opening only the one conversation it ran, in reads of at most 64 KiB.
- After the last check `wsl-leak-clean2.sh 300` asked nothing to stop and found no node process in WSL. Its "left: 1" is its own `grep`. On Windows no node, PowerShell, ConPTY, hidden-launcher or conhost process names a temporary directory of these runs or this worktree. Nothing of these runs is left.

**Not tested.**

- None of this has been seen on a real account. Every run used fixtures, synthetic transcripts and a scratch database.
- Whether Claude Code 2.1.303 writes `timestamp` on its CLI transcript records (fact R1). If it does not, every turn of a moved conversation is shared and none is any account's own.
- A conversation forked or branched into a new file, and a `claude` run outside Puddle in a linked folder, ran in no test.
- A clock changed on the host between turns was not run.
- The tests link their store with `symlink(…, 'junction')` on Windows and `'dir'` elsewhere, as the shared store does (`link-dir.ts`). The store's own adoption was not run with this scan.
- The hover was checked as the line's title attribute. The desktop shell and the remote app were not run.

### K18 review fixes (2026-12-13)

An independent review of `b873030a..e0143e4e` reported three findings. All three held and were fixed in `9a9e0a75`. No wire shape changed and the protocol stays 28.82. Its `PROTOCOL.md` entry, SPEC, the CHANGELOG line and a dated note under Deviations in `docs/roadmap/account-switching.md` now say what is counted.

1. A profile with one Claude account showed turns as shared with an account that does not exist. Puddle adopts a session's project folder into the shared store whatever the number of accounts, so a single account reads its imported and pre-runtime conversations through a link, and K18 counted those as shared, out of the account's own totals. The scan now gets the profile's accounts of its agent, read after the owners' pages. An account that is the only one shares nothing: every turn it reads that no other account answered is its own. An account of another agent does not count, and an empty list never makes an account the only one.
2. A turn outside every owner's time went to the owner beside it, before the first owner to the first owner's account. A switch stops the source's owner before the target's starts, so no recorded owner writes outside those times. History imported on `a` and first run in Puddle on `b` was `b`'s own. Such a turn is now not placed and is shared, counted for the accounts that held the conversation and in nobody's own. That includes a conversation only one account ever ran: the reviewer proposed keeping that one whole, but finding 3 needs it shared too. A turn without a time keeps its K18 rule.
3. A fork's copied turns could be the own of two accounts. A conversation only `b`'s owners held was `b`'s whole, so the copies of `a`'s turns at the start of a fork `b` made counted as `b`'s own there and as `a`'s own in the parent. With the fix for finding 2 the copies, if they keep their old times, fall before the fork's first owner and are shared for `b`, never its own. Whether Claude Code 2.1.303 keeps those times was not verified.

Cost of the change: when another account exists, the account that held a one-account conversation now reads its records' times instead of counting the file whole, and reads that file once more when its owner ends. The file is opened and read as before. An account that never held a conversation still skips its file unread.

**Decisions** the owner can overrule.

- A turn written when no owner held its conversation is shared even in a conversation only one account ever ran. Imported history that one account resumed in Puddle is shared, no longer that account's own. A conversation Puddle started that never moved and copied nothing counts as before.
- A turn without a time stays the own of the one account that held its conversation. So if Claude Code writes no `timestamp` on its records (fact R1), a conversation that never moved still counts as before. The price: fork copies without a time would count as the forking account's own as well as the parent account's.
- A shared turn in a conversation with owners counts only for the accounts that held it. An account that never held the conversation skips its file, so it does not show those turns even as shared. For a conversation no owner held, every account that reads it through a link counts it.
- "The only account" means the only account of the same agent in the profile. Turns that the owners of an account since deleted held stay that account's and count for nobody. Turns outside every owner then count as the remaining account's own.
- A fork made inside the owner that wrote the parent's turns copies turns whose times fall inside that owner, so the same account counts them twice, as every account did before K18. Two accounts never both own them.

**Runs.**

- Failing first. The provider-neutral rule's tests, five new or changed, failed on the K18 rule: a linked conversation for a profile's only account answered `shared` where `own` was expected, a time outside every owner gave the neighbour's account `Set{ 2 }` where no writer was expected, the imported turn went `other` and the fork's copy `own` where `shared` was expected, and the file key did not change with the profile's accounts. The scan tests failed four: the conversation that never moved counted a turn written after its owner ended as own (21 where 12 own and 9 shared were expected), a profile's only account counted 4 own where 28 were expected, the imported and fork case gave `a` the wrong shared total, and the route gave a profile's only Claude account shared turns. 13 others passed before. With the fix all 22 passed. `transcript-io.test.ts` then failed one test with `agent_usage` null: its fake account store had no `list`, which the refresh now reads. Its fake now has one, and it passed, 12 tests.
- Windows: `pnpm typecheck` and `pnpm lint` exit 0 (windowsHide 101 test calls in 51 files, gate lists daemon 425, cli 73, connector 10, cli e2e 4). Gate files that import a changed module or the daemon app, one batch at a time: both `usage-attribution` files, `usage-runs`, `transcript-io`, `accounts-routes` and `continue-capacity-route`, 63 passed. `app`, `compression`, `revalidation` and `storage`, 36. `@puddle/shared` `releases/build-notes.test.ts`, which reads the CHANGELOG, 3. None needed a second run. `account-usage-route.test.ts` is not on the gate list and was not run on Windows.
- Linux: typecheck and lint exit 0. Daemon: both `usage-attribution` files, `usage-runs`, `transcript-io`, `account-usage-route`, `accounts-routes` and `continue-capacity-route`, 70 passed and 5 skipped (the existing win32-only tests of `accounts-routes`). `releases/notes`, `agent-signal`, `app`, `compression`, `revalidation` and `storage`, 44 passed. No shared or web module changed.
- Cost, measured on Windows with a scratch script outside the repository against the daemon's source, one process per rule so each scan began with a cold cache. A linked store of 2,000 transcripts of 40 counted records: 1,200 conversations `a` alone ran, 400 `b` alone ran and 400 moved `a`, `b`, `a` with a turn in each gap. Without attribution `a` took 1,088 ms first and 360 ms from its cache. Two rounds of each rule, first and cached: with the K18 rule `a` took 906 and 950 ms, then 301 and 315 ms, and `b` 470 and 440 ms, then 171 and 165 ms. With the fix `a` took 978 and 934 ms, then 310 and 318 ms, and `b` 433 and 419 ms, then 167 and 158 ms. The longest event loop delay in any scan was 10.0 to 14.4 ms, against 10.9 ms without attribution. Both rules counted 57,600 and 21,600 own and 800 shared, the 80,000 written, since this fixture has no turn outside the owners but the gaps. The fixture was removed afterwards.
- Browser checks were not run: no view or web module changed.
- After the last check `wsl-leak-clean2.sh 300` asked nothing to stop and found no node process in WSL. Its "left: 1" is its own `grep`. On Windows no node, PowerShell, ConPTY, hidden-launcher or conhost process names a temporary directory of these runs, the scratch script or this worktree. Nothing of these runs is left.

**Not tested.**

- None of this has been seen on a real account. Every run used fixtures and synthetic transcripts.
- Whether Claude Code 2.1.303 keeps a fork's copied turns with their old times. If it stamps them anew, or writes them without a time, the copies count as the forking account's own as well as the parent account's.
- Whether the CLI writes `timestamp` at all (fact R1), as in the K18 list.
- The extra read of a one-account conversation's file when its owner ends was not measured.
- An account added or deleted while a scan runs was not run. The list is read after the owners' pages and before the scan, and a later change is seen by the next refresh.
- An account deleted with owners on record ran only in the rule's unit test.

### K13: a limit with no account free is decided again at the reset

**What was asked** (continuity fix F17). When automatic continue refused a limit only because no account had capacity, the session stayed stopped until the owner came back, even after an account reset. Puddle now decides that limit once more at the first known reset: on the source with the continue message when the source reset first, otherwise by the normal automatic switch.

**What was built.** In `77850ad2`. No wire shape changed, so the protocol stays 28.82.

- Migration 058 adds `auto_continue_redecisions`, one row per limit (runtime and limit ids), bound to the placement, the account, the native segment and conversation, the stored model, the model the limit named, the newest session event and the reset. It also adds `auto_continue_attempts.ran`. `db/stores/auto-continue-redecisions.ts` stores, cancels and consumes the rows.
- In `sessions/migration/`: `reset-time.ts` reads an account's reset from the agent's live report and words the notice. `redecision.ts` plans the entry at the refusal and fires it at the reset. `continue-source.ts` and `SessionService.continueOnSource` continue on the same account. `owner-activity.ts` holds the owner's typing and prompt answers. `auto-continue-text.ts` holds the notice texts both decisions share.
- The coordinator stores the entry with its refusal claim in one transaction and keeps one host timer for the earliest due entry. Each pass decides due entries first.
- The gateway reports stdin to the owner activity after device replies are stripped. A prompt answer, a session event that is not the agent's own and turning the setting off cancel pending entries.
- The 30 minute guard counts only switches that ran: `ran` is set when the migration reaches its point of no return (`committed`), inside the stop queue after its review or, without an owner, before the stop or the launch.

**Review fixes.** A self-review of the diff before the commit found five faults. All were fixed in `77850ad2` before it was made.

1. Consuming an entry marked it consumed and then ran the final check, which reads the entry as pending, so that check could never pass. The check now runs first in the same transaction, and any failure rolls the consumption back.
2. The act's own `killed`, `resumed` and `migrated` events counted as the owner's use and withdrew its authority half way through. The act now runs inside `OwnerActivity.during`, and the event hook skips the session's events while it acts. The owner's typing still withdraws it. The new test failed with the skip removed (`expected [false,false,false] to equal [true,true,false]`).
3. A target selection that threw stored an entry as if no account had capacity. It now refuses with the normal notice and stores nothing, since capacity is unknown.
4. A limit cleared while the checks ran, by a new turn, could still be stored. Storing now needs the limit still pending.
5. The prune of old claims could delete the refusal claim a pending entry checks at its reset, so the entry could never fire. The prune now keeps a claim with a pending entry. The new test failed with that clause removed (`expected undefined to be 'no_target'`).

**Decisions** the owner can overrule.

- Reset times come only from the live report, the status line for Claude Code (`liveRateLimits`). The `/usage` reader gives its resets as free text, which is not parsed. An account known only from `/usage` gives no time.
- The rule for one account follows K19: only the windows that apply to the session's model count. A window at 90 percent used or more holds the account, the same line the recent limit rule uses. The account resets at the latest of its holding windows' resets still ahead. A holding window without a time, or a report dated more than a minute ahead, leaves the reset unknown, and nothing is stored. An older report is still read, since usage only grows within a window.
- Only the refusals `no_eligible`, `no_unattended` and `no_trusted_capacity` are stored. The resets read are the source's and those of the candidates refused as `exhausted` or `recently_limited`. A reset frees no account refused for another reason, such as no login or a folder question.
- The earliest of those resets is used, and the entry is due one minute after it.
- Bounds: a reset at most seven days ahead, at most 64 pending entries on the host, at most 16 due entries decided in one pass, at most five minutes past the due time waiting for the owner's observations to settle, after which the entry is refused, and settled rows pruned after two days.
- A due entry that waits for settled observations rides the coordinator's existing wait poll, every two seconds, as a first decision does. Nothing else polls.
- At the reset the source is checked first, by the candidate rule (`sourceContinueCapacity`). With capacity the session continues there, whatever the other accounts show. Otherwise target selection runs as at the first decision.
- The source continue sends the continue message as a switch does, by stopping the agent and resuming it with the message, never by typing into its terminal. A waiting agent is stopped inside the stop queue after the reviewed preflight. The chat shows the Resume marker with the message folded, never an account switch marker. A continue that works raises no notice.
- A source continue whose launch is refused before it starts resumes once more without the message and says so. It does not try the model fallback, since the same account already ran that model.
- The preflight at the reset refuses anything it would interrupt, a running turn included, rather than waiting for it.
- Notice titles at the reset: "Auto-continue did not continue the session" for a refusal and "Auto-continue could not continue the session" for a failed continue. A failed switch at the reset keeps the switch's own title.
- Owner use is typing in any of the session's terminals other than focus reports and device replies, a prompt answer, and any session event other than the agent's own (`exited`, `interrupted`, `native_session_end`, `runtime_failed`, `limit_reached`, `session_ref_captured` and `onboarding_notes_updated`). Typing is held in daemon memory for an hour, for at most 4,096 sessions. Events are durable, so one recorded while no daemon listened still cancels at the reset.
- Turning automatic continue off cancels the profile's pending entries, and turning it on again revives none.
- Once consumed, the act loses its authority to the owner's typing, a prompt answer or shutdown, and a failure then raises no notice.
- A switch that ran and then failed still counts toward the 30 minute guard. The daily cap of three still counts every attempt, refusals included. Claims written before migration 058 count as before.
- No wire change. The new texts reach the browser through the existing notice and explanation fields.

**Runs.**

- Failing first, on Windows. Before the code `auto-continue-redecision.test.ts` and `continue-source.test.ts` failed on their missing modules, `owner-input.test.ts` because the gateway did not report input, and `auto-continue-coordinator.test.ts` on the option expectations without `committed` and on `switchesSince is not a function`: 4 tests failed and 49 passed. With the code all 87 passed. The two review fix tests failed as above with their fix removed, then passed with it restored.
- The K13 test in `service.test.ts` and the four in `auto-continue.test.ts` were written after the code. Each was then run against a deliberate fault and restored: marking the switch as run before its review failed the service test (the preflight had not run), taking the earliest reset of every window failed two reset tests, and ignoring the recent limit for the source failed the capacity test. "Knows no reset without a holding window" was not run against a fault.
- Windows: `pnpm typecheck` and `pnpm lint` exit 0 (gate lists daemon 428, cli 73, connector 10, cli e2e 4). The 60 daemon gate files that import a changed module, the three new ones included, in six batches of ten: 43, 113, 179, 109, 194 and 82 passed, none skipped or failed. The migration tests on the list, `db.test.ts` and five migration files, ran in the first batch. None needed a second run.
- Linux: typecheck and lint exit 0, lint after Prettier reformatted one test file. The 98 daemon files that import a changed module, with all of `test/sessions/migration`, `profile-settings-routes`, `launch-options` and `maintenance/pause`, in five batches: 229 passed, 180 and 1 skipped, 276 and 2, 275 and 3, then 118 passed, 2 skipped and 2 failed. The two are the known `updates/continuity/legacy-transition.test.ts`. The skips are existing platform skips. The migration tests, `db.test.ts`, nine migration files and the update and recovery database tests, ran in these batches.
- No browser check was run: no view or web module changed.
- After the last check `wsl-leak-clean2.sh 300` asked nothing to stop and found no node process in WSL. Its "left: 1" is its own `grep`. On Windows no node, PowerShell, ConPTY, hidden-launcher or conhost process names a temporary directory of these runs or this worktree. Nothing of these runs is left.

**Not tested.**

- No real owner ran a second decision end to end. A fire needs the reset plus one minute in a running daemon, and every run used fake clocks, fake timers and fake agents.
- No real `claude` and no real account. Whether Claude Code's status line gives `resets_at` for every window that holds an account was not seen.
- A model window known only from `/usage` can make the stored reset too early, since the status line may not carry it. The check at the reset then refuses once and stores nothing more.
- Typing before a daemon restart that came before the first decision is not seen, since typing is held in memory. A session event recorded then is seen.
- A host time zone change between the notice and the reset, and a wall clock stepped, were not run.
- The whole daemon suite was not run.

### K13 review fixes (2026-12-13)

An independent review of `26ef0369..f6b4c2de` reported ten findings. All ten held. Nine were fixed in code, one commit each, and the tenth is left to the owner below. No wire shape changed and the protocol stays 28.82. SPEC, the CHANGELOG line and a dated note under Deviations in `docs/roadmap/account-switching.md` say what changed.

1. An entry that fell due during the pass the timer started was never armed again. The next due time was read after the pass, past the entry's due time, so a timer that fired a little early by the wall clock left the entry pending until some other change started a pass. The pass now remembers when it read due entries, and the timer is armed for every entry due after that, at once when it has passed. Fixed in `40bbaaf3`.
2. The capacity check at the reset read `/usage` through the reader's five-minute cache, so a reading from just before the reset, or a failed read, spent the one re-decision on a refusal. The source and every candidate now drop a kept reading taken before the stored reset and read again once (`freshAfter`, through `sourceContinueCapacity` and `selectContinueTarget`). Fixed in `083d3388`.
3. A limit whose text named a model stored the reset of an account-wide window, since the status line carries no model window, so the promised retry was bound to fail. Such a limit now has no known reset and nothing is stored. Fixed in `39d212e4`.
4. The continue on the same account stops the agent and resumes it without a hold, so for the seconds between the stop and the relaunch the chat and the phone show the session as not running, with Resume. K3 removed that gap for automatic switches. Not fixed in code: see the first decision below.
5. A withdrawn entry left "Puddle will try again after the reset" in the chat's limit banner. While the session still shows that limit, a warning notice now says Puddle will not continue it, and its `auto_continue_reason` replaces the promise. It is sent for the owner's typing, a prompt answer or an event, the setting turned off, a session found changed at the reset and one that could not be read by its late bound. Fixed in `6e115b1e`.
6. Nothing tested that a prompt answer withdraws an entry. A service test now checks that the withdrawal comes before the answer is typed and that a refused answer withdraws nothing. Added in `5e30f730`, with the file on the Windows gate list.
7. Colour replies, mode reports, the terminal's version reply, a focus report sent with another sequence and pointer motion counted as the owner's typing. `passive-input.ts` now leaves those out after the gateway's device replies. Keystrokes, pastes, clicks, releases and the wheel still count, and the gateway still forwards every message unchanged. Fixed in `885eae3f`.
8. The five-minute wait for settled observations counted from the due time, so a daemon back long after a reset refused a valid entry at its first pass. It now counts from the later of the due time and the pass that first read the entry. Fixed in `afe1d0e0`.
9. The retry time was in the host's time zone without a label, while the banner's reset time is in the browser's. The clock now names its zone ("at 13:00 UTC"). Fixed in `adf588b7`.
10. A turn the owner added to the native conversation outside Puddle was not checked at the reset. The newest transcript page is now read once before the continue, and a dated record at or after the time the entry was stored withdraws it. Fixed in `e7c73ba3`.

**Decisions** the owner can overrule.

- Finding 4 is left to the owner. A hold needs a new session field, one additive protocol minor with `PROTOCOL.md`, SPEC §5 and §12, and new web wording for a continue that is not a move, which the brief says to report rather than choose. Reusing `account_switching` would show "Moving to another account", which is false here. The options: (a) an in-memory hold like `whileSwitching`, sent as a new additive session field, with the web keeping the shown status and hiding Resume and "Not running" under its own words, or (b) keep the gap of a few seconds, as now.
- The withdrawal notice is a warning, the quietest level a notice has, so typing that withdraws an entry raises one toast. The review asked for a quieter level for typing, which needs a wire change. Nothing is said once the limit no longer shows, for example after a new turn.
- At a reset an account whose kept `/usage` reading predates it is read once more, a print-mode run of the agent's CLI, the same background read K19 already starts. That is at most one read per account per second decision.
- A limit that names a model is never decided again, since its reset is unknown. Parsing the `/usage` reader's reset text was not taken up.
- Pointer motion is left out whether or not a button is held: the press that starts a drag is a click and counts.
- A gap of more than five minutes between two passes, as when the host slept or maintenance paused them, starts the wait for settled observations again. A waiting entry is otherwise read every two seconds.
- The zone is the short British name, or an offset where there is none ("GMT-5" for New York).
- The conversation is read before the template, the guards and the preflight, within the last turn's two-second wait. A page that cannot say lets the decision go on. The moment compared is when the entry was stored, after the limit's own record.

**Runs.**

- Failing first, on Windows. Finding 1: the new test failed (`expected undefined to be +0`). Finding 2: three tests failed on the cached readings (exhausted, `usage_unknown` and no target). Finding 3: `expected 1797156306000 to be null`. Finding 5: six tests failed, five with `expected [] to have a length of 1` and one with `coordinator.turnedOff is not a function`. Finding 6: the test passed with the code, then failed with the service's `answered` call removed (`expected [ 'answer' ] to deeply equal [ 'cancel input', 'answer' ]`) and passed with it restored. Finding 7: 14 of the 28 new cases failed. Finding 8: two of the three new tests failed (`expected 'refused' to be 'pending'`), and the third, the refusal at the bound counted from the boot, passed before as a guard. The two existing bound tests now poll in steps, as the wait poll does, and still cross the bound. Finding 9: three tests failed, the two existing notice texts and the new zone test. Finding 10: both new tests failed (`expected 'consumed' to be 'cancelled'`, and the reader called 0 times).
- Windows: `pnpm typecheck` and `pnpm lint` exit 0 (windowsHide 101 test calls in 51 files, gate lists daemon 430, cli 73, connector 10, cli e2e 4). The 67 daemon gate files that import a changed module, the daemon app or the changed fixture helper, in six batches: 143 passed, 212, 152 and 6 skipped, 251, 193 and 3 skipped, then 47. `@puddle/shared` `releases/build-notes.test.ts`, which reads the CHANGELOG: 3 passed. None needed a second run.
- Linux: typecheck and lint exit 0. The 97 daemon files that import a changed module, the daemon app or the changed fixture helper, in five batches: 269 passed and 7 skipped, 343 and 11, 158 and 7, 380 and 3, then 143 and 5 with `build-notes`. Two files were skipped whole by their own conditions, `default-launch-live` (macOS with an opt-in only) and `conversation-share`. The other skips are existing platform skips. None failed.
- No browser check was run: no view or web module changed.
- After the last check `wsl-leak-clean2.sh 300` asked nothing to stop and found no node process in WSL. Its "left: 1" is its own `grep`. On Windows no node, PowerShell, ConPTY, hidden-launcher or conhost process names a temporary directory of these runs or this worktree. Nothing of these runs is left.

**Not tested.**

- As in K13, no real owner, no real `claude` and no real account. Every run used fake clocks, fake timers, fake agents and fake readers.
- Whether Claude Code dates any record after the limit's own, for example when it exits at its limit. Such a record would withdraw the entry as if the owner had gone on.
- Replies that xterm 6.0.0 does not send by default, such as the kitty keyboard protocol's flags or window size reports, still count as typing. A real terminal under `puddle attach` was not run.
- A host that really slept through the wait was not run, only a clock jump between passes.
- The zone label was checked with Node's ICU on both systems, not in the chat banner beside a browser in another zone.
- A limit on the model's own window whose text named no model can still store a reset that is too early, as in the K13 list.
- The whole daemon suite was not run.

### K14: stale notes

**What was asked** (continuity fix F25). Correct the stale notes about where a Claude conversation's files live, and check that `sessionFiles` names a session's task list. F21 is withdrawn (see below).

**The task list in `sessionFiles`.** In `d910fdc6`.

- `claudeConversationShare.sessionFiles` named only the legacy `todos/<id>*.json` files as a session's per-account files. Claude Code 2.1.303 keeps a session's list in `tasks/<id>/` (`claude-code/carry.ts`), and the migration carry copies that folder's task files into the target account, never moving them. `sessionFiles` now also names the files of the list a carry copies: regular files, locks left out, nothing through a link or past the 4096 entry bound. `claudeTaskFiles` in `carry.ts` keeps that rule beside the carry's own.
- The list's only reader is `ConversationShare.removeSessionData`, which has had no caller since archiving became reversible (`153be928`). So nothing the owner uses changes. The CHANGELOG line the brief asks for came with the review fixes below.

**Runs.**

- Failing first, on Windows. The new test in `claude-carry.test.ts` failed with only the todo listed (`expected [ Array(1) ] to deeply equal [ …(4) ]`). The link test passed before as a guard, then failed with the list read through links (`expected [ Array(1) ] to deeply equal []`) and passed with the code restored.
- Windows: `pnpm typecheck` and `pnpm lint` exit 0 (windowsHide 101 test calls in 51 files, gate lists daemon 430, cli 73, connector 10, cli e2e 4). The 24 daemon gate files that load a changed module, directly or through the Claude adapter, in four batches of six: 96 passed and 2 skipped, 110, 105 and 5 skipped, then 95. None needed a second run.
- Linux: typecheck and lint exit 0. The 46 daemon files that load a changed module, in four batches: 223 passed and 1 skipped, 142 and 5, 120 and 3, then 263 and 2. Two files were skipped whole by their own conditions, `claude-code/native-jobs` and `runtime/execution/windows-claude-owner`. The other skips are existing platform skips. None failed.

**The stale notes.** Comments and documents only, in the commit after `d910fdc6`. Each note was checked against the code and against check 7 in `account-switching.md`: Claude Code 2.1.303, Linux build, a run with no login, put a linked worktree's transcript under the worktree's own name, a subfolder's under the subfolder's, and only an empty `memory/` under the main repository root's name. The old notes came from a 2.1.208 run (commit `6ffcbcd7`).

- `share.ts` header (the fix list's `share.ts:13-16`). Wrong. It said every worktree of a repository maps to one store key taken from the main root, so one canonical dir spans the worktrees, and it pointed at `claude-code.ts`, which no longer exists. It now says the name follows the folder the session ran in, that a dir adopted under 2.1.208 may still hold several worktrees' conversations, and that Puddle computes the name only for the memory folder. "(main-repo-root)" was dropped from the read-through note too.
- The adapter note in `index.ts` (the fix list's `index.ts:110-114`, now lines 113 to 120). Wrong in the same way, and corrected. Lookup still scans every project dir, which is why it holds under either rule.
- The key note in `launch-settings.ts` (the fix list's lines 45 to 49). The definition of `<key>`, the main root's real path escaped, is right for the memory folder it names. Only its support was wrong, that a worktree's conversations sit under the main root's name. It now says the key names the memory folder and not always a conversation's, and records the 200 character cut check 7 saw.
- The P8b first-use memory copy key, in `writeClaudeLaunchSettings` and `ensureMemoryFolder`. The key is right and the code is unchanged: the copy reads the store's `<key>/memory/` and then the account's own real `projects/<key>/memory/`, both under the main root's key, where check 7 saw `memory/`. Its note said the second source was "for a repository the store has not adopted", which misleads once the store adopts a worktree's own dir. It now says "while the store has not adopted the main root's folder". Left unchanged because they are right: the inline note that an adopted folder is a link to the store, the `claudeStoreKey` note that a linked worktree and a subfolder map to the main root, and the note in `sessions/service.ts` that every worktree of a repository shares one memory. The notice text "memory stays in the conversation store" was left as it is: it is user-facing text, not a comment.
- Two test comments, in `claude-launch-settings.test.ts` and `claude-code.test.ts`, repeated the old claim and were corrected. No assertion and no test name changed.
- SPEC §5 said the same in the shared store paragraph and the first-use copy sentence. Both are corrected. The check 7 note in `account-switching.md` no longer says the comments need correcting. Step 2 of the manual script `tier1-migration.md` expected one store dir across worktrees and now asks to record the dir, naming both versions. A dated note under Deviations in `docs/roadmap/account-switching.md` says what section 3.3 got wrong.

**F21 withdrawn.** F21 would have added a quiet line to the switch marker saying that permissions allowed for the session must be given again. It was not built. On the owner's real accounts on 2026-12-11, with Claude Code 2.1.303, the "don't ask again" answer was written to the project's `.claude/settings.local.json`, so it carried across the switch and was not session-only. What F21 assumed was not what was seen.

**Runs of the notes commit.**

- Comments only in code: every changed line in a `.ts` file is a comment line, checked on the diff. No test was written, since no behaviour changed.
- Windows: `pnpm typecheck` and `pnpm lint` exit 0 (windowsHide 101 test calls in 51 files, gate lists unchanged). The gate files whose comments changed or that read the share hooks, `claude-code`, `claude-carry`, `task-carry` and `conversation-share`: 78 passed and 5 skipped.
- Linux: typecheck and lint exit 0. `claude-code`, `claude-launch-settings`, `accounts/shared-config`, `claude-carry`, `task-carry`, `conversation-share` and `pre-launch`: 203 passed and 2 skipped. The wider importer runs above were made once, at `d910fdc6`, and not repeated for a change of comments.
- No browser check was run: no view or web module changed.
- After the last check `wsl-leak-clean2.sh 300` asked nothing to stop and found no node process in WSL. Its "left: 1" is its own `grep`. On Windows no node, PowerShell, ConPTY, hidden-launcher or conhost process names a temporary directory of these runs or this worktree. Nothing of these runs is left.

**Not tested.**

- No signed-in session confirmed the rule of check 7. The corrections rest on one run with no login on the Linux build of `claude`. The Windows build, where a drive letter and backslashes are escaped too, was not checked.
- K14 used no real `claude` and no real account.
- `removeSessionData`, the only reader of the new list entries, has no caller, so the core deleting them was not run, only the list was tested. If it were called, the `.lock` entries and the empty list folder would stay.
- That 2.1.303 keeps a session's list in `tasks/<session id>/` was read from the binary's strings (fact 10), not seen on a signed-in account.
- The whole daemon suite was not run.

### K14 review fixes (2026-12-13)

An independent review of `af46ba89..d07068c4` reported four findings. All four held and were fixed. No product behaviour changed, no wire shape changed and the protocol stays 28.82.

1. Steps 6 and 7 of the manual script `tier1-migration.md` were stale. Step 6 said a session's todo list does not travel to the other account and cited `claude-share.ts`, which no longer exists, while `claude-code/carry.ts` copies the session's `tasks/<id>/` files and any legacy todos into the target. Step 7 archived one of two sessions sharing one store dir, the premise step 2 no longer has, and expected the transcript, then the dir and its links, to be deleted. Archiving has removed nothing since `153be928` (`chat-archive.test.ts` checks that `removeSessionData` is never called). Step 6 now checks that the list was copied and step 7 that an archived conversation stays and resumes after unarchive. The opening paragraph no longer counts archive among the store mechanics and names the tests' current paths. Fixed in `f9c60158`.
2. The brief asked for a CHANGELOG line if `sessionFiles` changed, and K14 gave none. One line under Daemon, Fixed now names the task files. Its only reader still has no caller, as the K14 section says. Fixed in the commit that adds this entry.
3. No test reached the regular-files-only filter in `claudeTaskFiles`: the one folder in the K14 test ends in `.lock` and goes by name first. Two tests in `claude-carry.test.ts` now put a plain subfolder and a linked `3.json` in the list and check that neither is listed and that the carry copies neither. Added in `23226743`.
4. The store key test's name still said a worktree's conversation is adopted under the main root's name. It now says it models a conversation at the main root whose memory a worktree launch uses. The assertions are unchanged. Fixed in `e3ec5870`. The file had never been on the Windows gate list. It passed there twice, 24 tests each time, and joined the list in `8d0c8722`.

Also found while checking finding 1: the note on `ConversationShare.removeSessionData` still called it the archive-time cleanup. It now says nothing calls it since archiving keeps the conversation. Comments only, in `753b5790`.

**Runs.**

- Failing first, on Windows. With `.filter(isRegularFile)` removed from `claudeTaskFiles`, both new tests failed (`expected [ …(2) ] to deeply equal [ Array(1) ]`) and the other two session file tests passed. With the filter restored all 21 tests of the file passed. The linked file test ran, since file links work on this machine.
- Windows: `pnpm typecheck` and `pnpm lint` exit 0 after the last change (windowsHide 101 test calls in 51 files, gate lists daemon 431, cli 73, connector 10, cli e2e 4). `claude-carry`: 21 passed. `claude-launch-settings`: 24 passed, twice. `@puddle/shared` `releases/build-notes.test.ts`, which reads the CHANGELOG: 3 passed. The four gate files that import `conversation-share.ts` directly, `claude-launch-settings`, `accounts-routes`, `conversation-share` and `migration/service`: 160 passed and 5 skipped.
- Linux: typecheck and lint exit 0 after the last change. `claude-carry`, `claude-launch-settings`, `build-notes` and the files that import `conversation-share.ts` directly, `accounts-routes`, `chat-archive`, `conversation-share` and `migration/service`: 200 passed and 7 skipped, the skips existing platform skips. The many files that reach it only through the daemon fixture helper were not run for a change of comments.
- No browser check was run: no view or web module changed.
- After the last check `wsl-leak-clean2.sh 300` asked nothing to stop and found no node process in WSL. Its "left: 1" is its own `grep`. On Windows no node, PowerShell, ConPTY, hidden-launcher or conhost process names a temporary directory of these runs or this worktree. Nothing of these runs is left.

**Not tested.**

- The corrected manual script was not run. It needs two signed-in accounts and a real `claude`.
- No real `claude` and no real account were used.
- The whole daemon suite was not run.

### Whole runs after K13 to K19

In the WSL clone at `23f43918` (typecheck, lint, build, the whole test run in four parts, then `pnpm test:e2e`): typecheck, lint and build exit 0. 9,234 tests passed and 4 failed in 3 files, all known upstream failures (`web test/ports/forward-link.test.ts`, `daemon test/huddle/authoring/executable.test.ts`, `daemon test/updates/continuity/legacy-transition.test.ts` with 2). `pnpm test:e2e`: 26 passed and 1 failed, the known `e2e/updates/frontend-inspection.test.ts`. No node process was left running. The whole Windows daemon gate list was not run at this tip.

### K20: after a switch that stopped a running turn, the chat reads as one conversation, and the view switch can be clicked

**What was seen on the real accounts** (the third run of 2026-12-12, Puddle 0.5.13 at `3d96cb21`, Claude Code 2.1.303, Windows, recorded above under "Real accounts, third run").

1. Seam 16. After the switch by hand, Puddle's "Continue." showed as the owner's own message under the marker. After the automatic switch the same message was folded into the marker.
2. Seam 17. Between the stopped call and that message the chat showed "A tool. Failed" and "No response requested.".
3. Seam 15. At 1024 by 768 with both side panels open, a click on Chat or Terminal landed on the terminal's screen or on the chat's Effort control.
4. Seam 18. After a permission prompt was answered, the status stayed `waiting_input` while the approved command ran.

**Why.**

- Seams 16 and 17 have one cause. The switch by hand already recorded the continue message's digest on its marker, as the automatic switch does. The brief assumed it did not, and a new guard test in `manual-continue.test.ts` confirms it does. The fold failed because of two records Claude Code writes itself when the next process starts after a stopped call: a result for the call left open, carrying `toolDenialKind: "interrupted"` and the text "[Request interrupted by user for tool use]", and a placeholder assistant reply with the model `<synthetic>` whose only text is "No response requested.". Both came between the marker and "Continue.". The chat's fold ends at any record between a marker and its message, so the message showed as a bubble. The result had no open call left in its own turn, so it showed as a lone tool row, and the placeholder showed as a reply. Claude Code's own terminal draws nothing for the placeholder. These shapes and texts come from the 2.1.303 binary's strings, read without running it.
- Seam 15. An agent tab alone in its pane had no chip. The pane showed it as the thin top edge, and its Chat and Terminal switch waited in that edge's hover tray, at opacity 0 and with no pointer events until the pointer crossed the edge. The tray sat at the pane's top right, over the chat's Model and Effort controls and the terminal's screen, so a pointer coming from the content clicked whatever lay under it. A headless probe confirmed it: the click reached a table, the chat's prose or the xterm screen. The cause was the hover, not the width.

**What was built.** No wire shape changed and the protocol stays 28.82.

- The adapter (`d8e16a65`). `transcript/synthetic.ts` in the Claude Code adapter recognises both records by their shape. A result with `toolDenialKind: "interrupted"` projects with `interrupted: true`, still linked to its call by `tool_use_id`. An assistant record with the model `<synthetic>`, not an API error, whose only content is exactly "No response requested." makes no entry and is counted under the label `assistant:synthetic` in the page's hidden note. The same words from a real model, a synthetic record with anything else in it, and a usage limit row that is an API error still show. With the placeholder hidden, `lastTurnState` reads a page that ends in Claude Code's result as `unanswered`, so a later switch by hand continues the stopped turn as K1b intends, where it read the placeholder as Claude's answer.
- The chat (`2d5f1b48`). `buildTurns` keeps the calls a stop left open. A result for one of them joins that call wherever it comes, across the turn's end and the marker, by its `tool_id` alone, never by its text. A result marked interrupted is Claude Code's own record of the stop, so it does not end the marker's fold. Any other record between the marker and the message still ends it, so the K1 to K6 rules hold: a message the owner typed is never hidden, only the first matching user record after the marker folds, a "Continue." typed later still shows, a message this window sent never folds, and a reply from the model before the message, even one with the same words, leaves the bubble. `toolState` keeps a stopped call "Stopped" when its late result is interrupted or failed, and reads it done only when the result says the call succeeded. A stopped subagent call reads the same way. An unrelated call's result, failed or alone, keeps its own row.
- The switch (`45825bb6`). `lone-edge.ts` decides which pane shows its tab as the thin edge. An agent tab that offers the chat keeps its chip when it is alone, with the switch visible in it as in a pane with more tabs, and the terminal and the chat's header start below the strip. Every other lone tab keeps the edge. Below the chip's floor of 10.25rem the chip takes the strip's width with its content at its end, so the title truncates first, then the glyph and the hover tray leave the strip's clipped start, and the switch stays in view down to the 64 px pane minimum. The headless check also found that in every chip with the switch a short title left the switch where the hover tray opens, so a click aimed at Terminal reached Stop session. The title now takes the chip's spare width, so the switch always ends the chip.
- The browser checks (`6510cd41`, and `chat-toggle.mjs` in `45825bb6`). `chat-switch.mjs` loads the conversation the third run left after a switch by hand that stopped a running command, as the daemon now projects it, and checks that the call reads as one "Stopped" line above the marker, that no line names a failed tool or the placeholder, and that the message folds into the marker. `chat-toggle.mjs` points at and clicks both positions of the switch on a lone agent tab with both side panels open and the Model and Effort controls shown, and checks that those controls stay clickable.
- SPEC: the Claude projection, the continue prompt, chat activity, "A switch as if it never happened" and "Chat or terminal". CHANGELOG: four lines under Frontend and one under Daemon.

**Seam 18, checked again. Nothing changed.**

- The hook events of Claude Code 2.1.303, read as strings from its binary without running it, are PreToolUse, PostToolUse, PostToolUseFailure, PostToolBatch, Notification, UserPromptSubmit, PermissionRequest, PermissionDenied and others for sessions, subagents, compaction, model switches, tasks, configuration and files. PermissionRequest fires as the prompt shows and PermissionDenied when it is refused. No event fires when a prompt is approved, and PostToolUse and PostToolUseFailure fire only once the tool has ended.
- The transcript gave nothing either. On the third run the chat, which reads it, kept "Claude is waiting in the terminal, probably for a permission." while the approved command ran, so no record arrived between the approval and the command's end.
- The process table shows the command's process, and the switch preflight already reads it once, on demand. Following it for the status would need a poll, which this package must not add. Terminal quietness is not evidence.
- So the status and the chat line are unchanged. The switch decision does not depend on them, as K15 recorded.

**Review fixes.** No independent review had run on this package when this was written. A self-check in the headless browser found the short-title tray covering the switch in every chip, not only a lone one. It was fixed in `45825bb6` before that commit was made.

**Decisions** the owner can overrule.

- The marker keeps the K17 review's wording: "Moved from a to b" from its first paint, with or without a message, and a folded message only adds "Puddle sent “Continue.”" to its tooltip. The brief suggested "Continued on b". The K17 review reversed that, because no line worded from the digest stays true when a failed switch drops it later.
- The placeholder "No response requested." is hidden wherever it appears with Claude Code's synthetic shape, not only after a stopped call. Claude Code's own terminal never draws it. It is counted in the chat's "records are not shown" note.
- A page that ends in Claude Code's result and placeholder after a stopped call now reads as unanswered where it read as answered. A later switch by hand sends "Continue." for it and the dialog says so. That is what K1b asked for a turn the stop cut short.
- A stopped call's row says "Stopped" whatever its late result says, except a result that says the call succeeded, which reads done.
- A result Claude Code marks interrupted reads as interrupted on any call, where it read failed.
- An older host still sends the placeholder and an unmarked result. The stopped call still takes that result, but the bubble and the placeholder row show, as the K1 to K6 rule "when unsure, show the bubble" asks.
- A lone agent tab that offers the chat now has a chip, which costs one strip row of height above its terminal or chat, where the thin edge cost almost none. This reverses the C7 review's choice to keep the switch in the edge's hover tray. Putting the switch in the chat's header or over the terminal instead would add a second place for one control and an action floating over the terminal, which SPEC §8 and HUMANS.md rule out.
- At narrow widths the title gives way first, then the glyph and the hover tray with its stop, archive and close actions leave the chip's start, and the switch stays. At the 64 px minimum only the switch is in view.
- In every chip with the switch the title takes the spare width, so the switch sits at the chip's end however short the title is.
- Lone editor, Markdown and other tabs keep the thin edge, and their own view controls stay in its hover tray. This package did not change them.

**Runs.**

- Failing first, each for the stated reason. The adapter: 3 failed (the result's `interrupted` was false, the placeholder projected as a reply, `lastTurnState` was not `unanswered`), and the `manual-continue` digest test passed before as a guard, then 89 passed. The chat: the new `stopped-switch.test.ts` failed 6 (no fold, a separate tool row for the result, the stopped row losing "Stopped") while its 6 guards passed, then it passed with `stopped-tools.test.ts`, 26 tests. One `stopped-tools` expectation changed on purpose: a late result after a switch now joins its call instead of standing alone. `chat-switch.mjs` against the old `turns.ts`, `tool-summary.ts` and `subagent.ts` failed with "The input did not match /Puddle sent “Continue\.”/". The switch: `chat-toggle.mjs` against the old layout failed with "A click on Terminal reaches it at 1024px, dark (reached TABLE.)", and with the Model and Effort controls shown it reached the header's dropdown button instead. Its short-title check failed before the title fix with "Chip beside another tab, dark: the tray leaves Terminal clickable", reaching Stop session. `lone-edge.test.ts` was written with its module, so it was not seen red on its own.
- Windows: `pnpm typecheck` and `pnpm lint` exit 0 at several points during the package and at the final tip (windowsHide 101 test calls in 51 files, gate lists daemon 431, cli 73, connector 10, cli e2e 4). Daemon gate files that import a changed module, one batch at a time: `transcript-projection`, `transcript-hooks`, `transcript-io`, `last-turn-records`, `last-turn-transcript`, `manual-continue` and `switching-state`, 129 passed. `follower`, `pages`, `gateway-transcript`, `chat-projects-routes`, `claude-code` and `claude-carry`, 123. The Claude adapter's `folder-trust`, `jobs`, `usage-attribution`, `usage-scopes`, `claude-limit` and `windows-agent-paths`, 81 passed and 2 skipped. `accounts-routes`, `profile-settings-routes`, `auto-continue`, `carry`, the migration `folder-trust` and `terminal-agent-monitor`, 143. `pty`, `limit`, `provider-status`, `resume-status` and `windows-claude-owner`, 50. `auto-continue-owner` alone, 10 in 114 s. None failed and none needed a second run. `@puddle/shared` `releases/build-notes.test.ts`, which reads the CHANGELOG, 3 passed on both systems. Web, not on a gate list: the 16 files that import a changed chat module, 200 passed. The other 21 files under `test/chat`, 216. `lone-edge`, `pane-path` and `pane-interaction`, 9.
- Linux: typecheck and lint exit 0 at several points during the package and at the final tip. Daemon: the transcript, migration and chat project files, 12 files, 232 passed. The routes and Claude adapter files, 151 passed and 1 skipped, one file skipped whole by its own condition. The account and settings route files, 15 files, 258 passed and 5 skipped. The runtime and migration owner files, 192 passed and 5 skipped, one file skipped whole by its own condition. The skips are existing platform skips. Web: the same three batches as on Windows, 200, 216 and 9 passed.
- Browser, headless Chromium in WSL, light and dark, screenshots looked at. `chat-toggle.mjs`: on a lone agent tab with both side panels open, at 1024 by 768, 1440 by 900 and 800 by 768, in both views and both themes, the pointer over Terminal and then Chat finds that button at full opacity, a click on each switches the view, and the Model and Effort controls stay clickable. The pane was 460 px wide at 1024, 876 px at 1440 and 236 px at 800, and at 1024 the narrowest pane, 64 px, still shows the switch. The short-title check passes for a lone chip and a chip beside another tab. `chat-switch.mjs`: the stopped call reads as one "Stopped" line above the marker "Moved from Work to Home", no line names a failed tool or the placeholder, and the message folds into the marker with the tooltip "Puddle sent “Continue.”". `chat-markers.mjs`, `chat-activity.mjs`, `chat-phone.mjs`, `lifecycle.browser.mjs`, `perf-focus.mjs` (5, 6, 5, 6 and 5 requests per focus, no shell render, both themes), `perf-dialogs.mjs` (heights held, New agent mounts in 38 ms in dark) and `shutdown.mjs` passed. `perf-popups.mjs`, run last, medians for mount and settle in milliseconds: Settings 56 and 105, New agent 27 and 100, Layouts 12 and 97, the host menu 18 and 96. `single-pane.mjs`, `pane-drag.mjs`, `rail-focus.mjs` and `file-editor-settings.mjs` time out in their shared opening step, waiting for a button named Close, so they reach none of their checks. `single-pane.mjs` fails the same way on the tree before this package.
- After the last check `wsl-leak-clean2.sh 300` asked nothing to stop and found no node process in WSL. Its "left: 1" is its own `grep`. The processes still running in WSL belong to another project. On Windows the one node process running started on 2026-12-10 from another application, and no PowerShell, ConPTY or hidden-launcher process was running. Nothing of these runs is left.

**Not tested.**

- None of this has been seen on a real account. Every run used synthetic records, fixtures and the headless preview.
- The interrupted result and the placeholder reply were built from the 2.1.303 binary's strings and from what the chat showed on the third run, not from the records themselves. Their exact keys on a real account are not confirmed.
- A switch by hand that stopped a running call was not run through a real daemon and owners at this package, on either system. The daemon side ran as unit tests with fixtures.
- At the 64 px pane the chat's header, with its Model and Effort controls, overflows the pane. The switch stays clickable there, but the header was not changed. A pane with several tabs at that width scrolls its strip, so a tab out of view needs a scroll first.
- `pane-drag.mjs`, `rail-focus.mjs` and `file-editor-settings.mjs` were not run against the tree before this package, so their opening step failing there too is assumed from `single-pane.mjs`, not seen. None of the four reached its own checks.
- The light run's mount time in `perf-dialogs.mjs` was cut from the output, though the check passed.
- On Windows the command lines of the remaining processes were not read, only their names and start times.
- The desktop shell and the remote app were not run. The whole test run and the whole Windows daemon gate list were not run.

### K20 review fixes (2026-12-13)

An independent review of `a9812076..cae3bf49` reported two findings. Both held and were fixed. No wire shape changed and the protocol stays 28.82.

1. The fold that fixes seam 16 rested on the `interrupted` mark of Claude Code's late result for the stopped call. The daemon sets that mark only from the record's `toolDenialKind`, a key read in the 2.1.303 binary and never seen in a real record. Without the key the late result ended the fold, and Puddle's "Continue." showed as the owner's bubble, as in seam 16, while the CHANGELOG line says it folds. `buildTurns` now remembers which placement event stopped each call. A late result for a call that the fold's own marker stopped keeps the fold, whatever it is marked: the switch's own process replacement ended that call, so the result says nothing about who wrote the next user record. The mark still keeps the fold and still names the row. A result for a call an earlier marker stopped, or for an unrelated call, still ends it, and the digest, first-record, own-message and two-minute rules are unchanged. SPEC, and a dated note under Deviations in `docs/roadmap/chat-mode.md`. Fixed in `90de03a2`.
2. SPEC said a narrowed lone chip's stop, archive and close stay in the tab's context menu, but that menu had Kill and Archive and no close. A probe in the headless preview at 1024 by 768 with both side panels open, run once and not kept, found the tray's Close button out of the pointer's reach at pane widths of 64 to 70 px and reachable from 72 px. The review estimated about 82 px, and the fix's commit message repeats that estimate. A session tab's context menu now offers Close tab beside Kill and Archive, calling the tray button's own close. A huddle's close reviews its drafts first, so it stays in its tray. Sidebar rows, the collapsed rail and the chat's project home pass no close, so their menus are unchanged. SPEC, and one CHANGELOG line under Frontend, Added. Fixed in `7125f1fb`.

**Runs.**

- Failing first, each for the stated reason. The new `stopped-switch.test.ts` case, a late result without the mark and a late result that succeeded, failed with `expected undefined to be 'u2'` (1 failed, 13 passed), then 14 passed, with `stopped-tools.test.ts` 28 in all. The guard for a call an earlier marker stopped passed before and after the fix. `chat-toggle.mjs` failed before the menu item with "The narrow chip's context menu offers Close tab at 1024px, dark" (`0 !== 1`), after Kill and Archive were found, then passed.
- Windows: `pnpm typecheck` and `pnpm lint` exit 0 before each commit (windowsHide 101 test calls in 51 files, gate lists daemon 431, cli 73, connector 10, cli e2e 4). Web, not on a gate list: the 12 files that import `state/turns.ts` or a module that does, 150 passed. The other 24 files under `test/chat`, 264. `@puddle/shared` `releases/build-notes.test.ts`, which reads the CHANGELOG, 3 passed. No daemon, CLI or connector module changed, so no Windows gate file imports a changed module and none was run.
- Linux: typecheck and lint exit 0 before each commit. Web: the same two batches, 150 and 264 passed. `build-notes`, 3 passed.
- Browser, headless Chromium in WSL. `chat-toggle.mjs` passed in both themes at 1024 by 768, 1440 by 900 and 800 by 768, now also right-clicking the lone chip at the 64 px pane and closing the tab through Close tab. Its screenshots of that menu were looked at in both themes: the 64 px pane shows Rename, Kill, Archive and Close tab, then Clear captured env and the worktree items, the new item in the menu's own style with its × icon, no new box or border, legible in light and dark. The tab's own tooltip shows faintly behind the menu, which this package did not change. `chat-switch.mjs`, `chat-markers.mjs`, `chat-activity.mjs` and `lifecycle.browser.mjs` passed. `perf-focus.mjs` (5, 6, 5, 6 and 5 requests per focus, no shell render, both themes), `perf-dialogs.mjs` (heights held, New agent mounts in 37 ms light and 35 ms dark) and `shutdown.mjs` passed. `perf-popups.mjs`, run last, medians for mount and settle in milliseconds: Settings 57 and 105, New agent 27 and 99, Layouts 14 and 101, the host menu 23 and 104.
- After the last check `wsl-leak-clean2.sh 300` asked nothing to stop and found no node process in WSL. Its "left: 1" is its own `grep`. On Windows the one node process running is another application's, started on 2026-12-10. No PowerShell, ConPTY, hidden-launcher or conhost process names a temporary directory of these runs or this worktree. The Git Bash and WSL processes still running belong to another session's scratch directory. Nothing of these runs is left.

**Not tested.**

- None of this has been seen on a real account. The late result without the mark is a synthetic entry, like the rest of the K20 records.
- Close tab was checked only on the preview's lone agent chip. A terminal tab, an archived session, a lone shell's thin edge and closing by keyboard were not checked.
- The reach probe ran only at 1024 by 768, in the preview's default theme, with a live session whose tray holds two buttons.
- The desktop shell and the remote app were not run. The whole test run and the whole Windows daemon gate list were not run.

### K21: Puddle notices a finished sign-in by itself, whatever closes the login window, and Ctrl+C stops the login agent

**What was seen** (2026-12-12, Windows, Puddle 0.5.13 at `3d96cb21`). After a Gemini CLI sign-in had written its files, the owner closed the login dialog with its X and Settings → Accounts still said "not logged in". The owner asked for Puddle to notice a sign-in by itself, whether the window is closed with X, a click outside or `/exit`. Pressing Ctrl+C twice in the login terminal, as the hint says, did not stop the agent.

**Why** (from the research, checked again at `3b86ee39`).

- The daemon checked a sign-in only after the login PTY exited with code 0. Claude Code, Codex and Gemini CLI stay in their TUI after signing in, so nothing exited. Closing the dialog only detached its viewer: the agent ran on unseen and nothing checked again. An exit with any other code skipped the check too, including the -1 that ConPTY reports when it never learnt the code.
- A plain Ctrl+C copied instead of interrupting whenever there was something to copy that nobody could see: a selection left by an earlier Ctrl+C copy (Puddle took the key before xterm could clear it), a selection of blank rows only (xterm joins Windows rows with `\r\n`), or an application's own OSC 52 write kept in the stash, such as a sign-in link. The most likely cause of the owner's report, not reproduced.
- OpenCode's check read and parsed its credential store, which SPEC forbids.
- Gemini CLI 0.73.0 writes its account and credential files before Google accepts the client, so a check of file presence alone can say signed in for a refused sign-in.

**What was built.** Application protocol 28.83, additive.

- Ctrl+C (`ce70dd4b`). A plain Ctrl+C copies only a visible, non-blank local selection, then clears that selection and the stash, so the next press interrupts. The stash is copied only by the explicit chords, Ctrl+Shift+C and Command+C. The one delayed reply for a TUI with mouse reporting is unchanged.
- OpenCode (`53ffc9c5`). Its check decides from `auth.json`'s file metadata alone: a regular file larger than an empty store means a stored provider. It never opens the file and starts no process.
- The login watch (`fb47095d`). `agents/accounts/login-watch.ts` keeps one watch per account while its login PTY lives, keyed by the account's id and creation time, so a reused id or a deleted account drops it. It wakes one second after the login terminal's output, once per burst, and on a fallback that starts at 2 s and grows by 1.5 to 15 s. Each wake compares the size, modification time and inode of the files the adapter declares (`loginEvidence`) and the adapter's verdict on the visible screen (`loginScreen`), and asks the agent's own check only after one of them changed, at most once every 5 seconds, only while the stored flag is false. Wakes run as host background tasks, so paused or saturated upkeep delays them. No watch, timer or output listener exists while no login runs.
- On a verified sign-in the daemon stores the flag, sends the `account` event with `login_state: 'signed_in'`, and 2 s later hangs up the agent (SIGHUP on POSIX, closing its console on Windows), with a kill 5 s after that if it is still there. Both act only while the watch is still that account's, so a later login of the same account is never touched.
- Every ending checks: any exit code, including -1 and signals, a close of the dialog through the new `POST /api/accounts/:id/login/close`, and Login opened again, which checks at once within the 5 s limit and starts the backoff over. A login closed before its sign-in is verified keeps running, watched, until nobody has watched it for 5 minutes, then is ended the same way. A login renews the account (its kept usage is dropped) after an exit zero, or after any exit once its files changed.
- Settings → Accounts sends `POST /api/accounts/verify` when it opens, at most once a minute per profile in the browser and per account in the daemon, without waiting. The daemon answers 202 with how many checks it started and runs them four at a time, skipping accounts whose login runs and agents without a check.
- A presence-only check. An adapter can declare `loginCheck: 'presence'`. Its flag is set only by a watched login whose screen verdict is `signed_in`. The boot check, Settings' re-check, import, the check before a launch and parity may clear it but never set it (`login-outcome.ts`). A refusal on the screen stores logged out without asking the check. A fake adapter covers this. No real adapter declares it yet (K22 does Gemini CLI).
- Both routes are local and SSH only, denied to remote profile leases in daemon `security/profile-access.ts` and in `connector/src/policy.ts`, and an `account` event carrying `login_state` is dropped for remote browsers in both. The screen text is read into memory for the verdict and dropped, never logged, stored or sent.
- The dialog says "Signed in." and closes itself 1.5 s later. A refusal says so and stays. X, Escape and a click outside send the close request without waiting, and when the login keeps running one notice says it runs 5 minutes more and that Login returns to it. A host older than 28.83 gets no close request and no re-check.
- The Claude Code and Codex hints say a first sign-in closes the window by itself. Claude Code declares `.credentials.json` and `.claude.json` in the account's config directory as evidence, Codex `auth.json` under its home and OpenCode its credential store.
- SPEC (the adapter interface, "A running login is watched", "Settings re-checks the shown accounts", the login dialog and the routes), PROTOCOL.md, CLAUDE.md, CHANGELOG (with the two earlier commits, two lines under Frontend and five under Daemon) and a dated note under Deviations in `docs/roadmap/responsiveness.md`.

**Where this differs from the research's proposal.** The research would leave the agent running after a verified sign-in, with a Finish button, and end it when the dialog closed. The brief asked for the agent to be ended and the dialog to close by itself, which was built. The research proposed a 30 minute bound, a 750 ms output delay and resetting the backoff on output. The bound is 5 minutes without a viewer, the delay one second, and output wakes the watch directly without resetting the backoff, so a drawing agent does not also raise the fallback's rate. The research's `loginCheckIsPresenceOnly: true` is `loginCheck: 'presence'`, and Settings' re-check runs from Settings → Accounts only, not from the profile popover too.

**Review fixes.** Before the independent review, the headless check found repeated closes stacking one notice per close. The notice now has one id and the check asserts a single notice. Fixed before `fb47095d`. The independent review's seven findings are under "K21 review fixes" below, and the Decisions and Not tested lists here are brought up to date with them.

**Decisions** the owner can overrule.

- A re-login of an account already signed in makes no check while it runs, because no check can tell the new sign-in from the old one. It ends when the user ends it, by its own exit, or 5 minutes after its dialog closed, and its ending decides whether the login renewed.
- The agent is ended by the hang-up and then a kill, not by typing `/exit` into it. It is hung up once the login has been quiet for 5 s, with no output and no change to its declared files, and at most 30 s after the sign-in, so the dialog says "Signed in." first and the agent can finish writing (K21 review).
- A login closed before its sign-in is verified runs on for 5 minutes without a viewer, counted from the first wake that saw none, so it ends within 15 s after that. While any window shows its terminal it runs on.
- A refusal the agent shows stores logged out and leaves the agent running, so the user can try again in it.
- `login_state` never reaches a remote browser. A remote browser still gets the plain flag change.
- The explicit copy chords keep the selection, while a plain Ctrl+C copy clears it.
- OpenCode counts a provider from its credential store's size, then from the provider counts `opencode auth list` prints, environment providers included (K21 review). An account with neither, such as one whose providers live only in `opencode.json`, reads signed out and its launch is refused.
- Gemini CLI declares no evidence, no screen verdict and no presence-only check until K22. Its check still answers from file presence, so closing its dialog after its files were written marks it signed in, as its boot check already did, also after a sign-in Google refused. The agent is no longer ended on that answer (K21 review): it keeps running, watched, under the 5 minute bound, so a sign-in still in progress can finish.
- Launch, import and parity never set a presence-only flag.
- The Claude Code and Codex evidence paths come from their documentation and the research, not from a watched sign-in. When none of them changes, the watch asks the check only when the dialog closes, Login is opened again or the agent exits.

**Runs.**

- Failing first, each for the stated reason. Ctrl+C: `terminal-copy.test.ts` 14 failed and 25 passed, then 39 passed. OpenCode: `opencode-login.test.ts` 5 failed, then passed. The ending: two new `observations.test.ts` cases failed (the check after exit 1 was not called, a stale flag stayed true), 20 passed. `login-watch.test.ts` against a stub module, 24 failed. The new route cases with the old `routes/accounts.ts`, 4 failed (no watch call, 404 for both routes, no forget on delete). `login-access.test.ts` and the connector's `login-policy.test.ts` with the old filters, 1 failed and 1 passed each: the routes were already refused for remote leases, because unlisted routes fail closed, and only the event leaked. Web: 8 failed and 9 passed in `login-flow`, `login-watch` and `account-events`, with the new module missing. `login.mjs` with the old web source failed at its first assertion, the missing re-check request. `login-outcome.test.ts` and the shared `login-watch.test.ts` were written with their modules, so they were not seen red on their own.
- Windows: `pnpm typecheck` and `pnpm lint` exit 0 at `fb47095d` (windowsHide 101 test calls in 51 files, gate lists daemon 435, cli 73, connector 11, cli e2e 4). The daemon gate files that import a changed module, 67 files in batches of 9, then the last 4 with `login-outcome`: 148 passed and 2 skipped, 130, 95, 78, 45, 211, 200 and 25, so 932 passed, none failed and none needed a second run. `agent-not-installed`, `db`, `puddlang` and `login-answers`, 52 passed. `sessions/login-guard.test.ts`, not on the gate list, failed 4 because its fake `claude` is a `#!/bin/sh` script that Windows cannot start, so the check answers logged out. It passed on Linux. Connector, the 11 files that import `policy.ts`, 58 passed. CLI, the 21 gate files that import the protocol version, 71, 109 and 90 passed. `@puddle/shared`, the 25 files that import a changed module, 271 passed and 1 skipped. Web, not on a gate list, the 13 files that import a changed module, 150 passed. `@puddle/shared` `releases/build-notes.test.ts`, which reads the CHANGELOG, 3 passed on both systems.
- Linux: typecheck and lint exit 0 at `fb47095d`. Daemon, the 116 test files that import a changed module or test the login, `integration/e2e.test.ts` and `login-guard` among them, in five batches: 1393 passed and 18 skipped, 5 files skipped whole by their own platform conditions. Shared and connector, 36 files, 328 passed and 2 skipped. Web, 13 files, 150 passed. CLI, 21 files, 265 passed and 5 skipped.
- Browser, headless Chromium in WSL, light and dark, screenshots looked at. `login.mjs` (new, with `login-fixture.html` and `.tsx`): opening Settings sends one re-check, a `signed_in` event closes the dialog by itself with no close request, X, Escape and a click outside send three closes and show one notice, a refusal stays in the dialog, and a 28.82 host gets only the login request. The screenshots show "Signed in." over the terminal, the refusal line, and the notice over the account list after a close, legible in both themes with no new box or border. `shutdown.mjs` and `perf-focus.mjs` (5, 6, 5, 6 and 5 requests per focus, no shell render, both themes) passed. `perf-dialogs.mjs` passed: the Sign in dialog held 680 px, mounting in 25 ms light and 19 ms dark, and New agent mounted in 35 and 43 ms. `perf-popups.mjs`, run last, medians for mount and settle in milliseconds: Settings 54 and 102, New agent 24 and 103, Layouts 13 and 99, the host menu 26 and 95.
- After the last check `wsl-leak-clean2.sh 300` asked nothing to stop and found no node process in WSL. Its "left: 1" is its own `grep`. On Windows the one node process running is another application's, started on 2026-12-10, no ConPTY or hidden-launcher process was running, and the PowerShell processes were the tool's own. No command line names a temporary directory of these runs or this worktree. Nothing of these runs is left.

**Not tested.**

- No real sign-in has been watched by this code yet. Every run used fake adapters, a fake PTY manager, fixtures and the headless preview.
- The evidence paths for Claude Code and Codex were not seen to change during a live sign-in. On macOS Claude Code keeps its token in the keychain, so only `.claude.json` may change there.
- Which exit code a real agent returns after a double Ctrl+C or a console close on Windows was not observed. Every code now checks, so it changes only the dialog's line.
- Whether the hang-up ends Claude Code, Codex and Gemini CLI within the 5 s grace was not observed. The kill follows if not.
- A login screen's snapshot saved by an older daemon is deleted when the account's next login starts or the account is deleted. Until then a viewer that attaches to the login stream after a daemon restart without starting the login again, such as a dialog left open across the restart, could still be shown it. Not tried.
- Ctrl+C was not tried in the desktop shell, whose Edit menu also binds Ctrl+C to Copy on Windows.
- The desktop shell, the remote app and the e2e harnesses were not run. The whole test run and the whole Windows daemon gate list were not run.

**K21 review fixes** (2026-12-13). An independent review of `3b86ee39..db17b7b1` reported seven findings. All seven held when checked against the code, so none was rejected. Each fix is a new commit on top, each with a test that failed first for the stated reason.

1. Gemini CLI's sign-in was ended on a file-presence answer (medium). Its check answers from file presence and it declares no evidence, so closing the dialog, a click outside or Login opened again after its files were written ended the agent mid sign-in. The agent is now ended only on an answer with evidence behind it: a declared file changed since the login began, or the screen verdict is `signed_in` (`b6297314`). The flag is still stored as before (see Decisions). Two new `login-watch.test.ts` cases failed first: the agent was hung up and the close reply said it no longer ran.
2. OpenCode accounts without a stored credential could not launch (medium). The metadata-only check read every account without a credential store as signed out. It now also runs `opencode auth list` with the account's own directories when the store is absent or empty, and counts the providers it lists, environment providers included (`561debcc`, `agents/opencode/auth-list.ts`). A list that does not answer rejects. It reads no credential. `opencode-login.test.ts` failed 7 first: no process ran and environment providers counted nothing.
3. The dialog missed a sign-in reported before the login request answered (low). It subscribed to the account event only once attached, and Login opened again checks at once, so the report could come first. The agent the host then ended exited with -1 on Windows, which read as a failed login. The dialog now listens from the click through one subscription, and a report taken while pending is carried into the attached dialog (`e30de400`). The reading of the cached account list after a non-zero exit, the review's other suggestion, was not needed. Two reducer cases in `login-flow.test.ts` failed first, and a new `login.mjs` case that holds the login request timed out waiting for "Signed in.".
4. The agent was hung up 2 s after the first positive check (low), possibly while still writing its files. It is now hung up once the login has been quiet for 5 s, with no output and no change to its declared files, and at most 30 s after the sign-in, then killed 5 s later if it is still there (`c50eaf29`, `LOGIN_TIMING.quietMs` and `finishCapMs`). Three new cases failed first: the agent was killed before the login went quiet.
5. A check that could not run counted as signed out (low), and the ending of a login skipped the binary guard. Claude Code's and Codex's checks now resolve only with an answer the agent gave and otherwise reject with a fixed message that holds no command output. Every caller leaves the stored flag alone: the boot and login checks write nothing, import keeps the account as created, and the check before a launch refuses with `409 account_logged_out` saying the check did not answer. Every login check skips an agent whose binary is gone (`b3be892a`, with `8ff3172c` reading the rejections without a catch block for ESLint). New cases in `login-checks.test.ts` (2 failed on Windows, 3 with the new `login-guard.test.ts` case on Linux), `login-watch.test.ts` and `accounts-routes.test.ts` (an import answered 500) failed first. The existing `observations.test.ts` case for a missing binary now expects no check at all, deliberately, and a second fixture keeps its coverage of a check that rejects.
6. Login screens were written to disk (low, from before K21). The screen store saved every PTY's canonical screen, login streams included. A screen registered with `keepInMemory` is now never loaded or saved, and a snapshot saved earlier is deleted. `PtyManager` gains a `persistScreen` spawn option, applied before the first resize or preparation, and the login route sets it beside `record: false` (`b0610dac`). Runtime owners also spawn with `record: false` and need their screens saved, so `record` alone could not decide this. Three new cases failed first: `keepInMemory` was missing, the fake PTY manager wrote a login snapshot, and the route passed no `persistScreen`.
7. An abandoned login's exit renewed the account (low). node-pty reports the daemon's own kill as exit 0 on Linux and macOS, which renewed the account and signed in an agent without a check. The ended watch now records that the daemon abandoned it, and such an exit renews only when the declared files changed (`4e6dbdb0`). A new `login-watch.test.ts` case failed first: the account was renewed once.

SPEC (the watch, the binary guard and failed checks, OpenCode's check, login screens and the dialog), CHANGELOG (two new Daemon Fixed lines, with the watch, OpenCode and Frontend K21 lines updated) and a dated note under Deviations in `docs/roadmap/responsiveness.md` are in the same commits or this one. No wire shape changed, so the protocol stays 28.83. The Windows daemon gate list grew by `agents/login-checks.test.ts` to 436.

**Review fix runs** at `e30de400`.

- Windows: `pnpm typecheck` and `pnpm lint` exit 0 (windowsHide 101 test calls in 51 files, gate lists daemon 436, cli 73, connector 11, cli e2e 4). The 70 daemon gate files that import a changed module, in batches of 9: 163 passed and 2 skipped, 105, 148, 58 and 19 skipped, 75, 113, 157 and 91, so 910 passed and none failed. Web `login-flow` and `login-watch`, 16 passed. `@puddle/shared` `releases/build-notes.test.ts`, which reads the CHANGELOG, 3 passed. `sessions/login-guard.test.ts` is not on the gate list and still cannot run on Windows, for the reason above.
- Linux: typecheck and lint exit 0. Daemon, the 97 test files that import a changed module plus `login-guard`, `login-outcome`, `agent-not-installed` and `integration/e2e.test.ts`, 101 files in six batches: 1268 passed and 72 skipped, 6 files skipped whole by their own platform conditions. Web, the same 2 files, 16 passed. `build-notes.test.ts`, 3 passed.
- Browser, headless Chromium in WSL, light and dark, screenshots looked at. `login.mjs` with the held-request case passed, and its screenshots are unchanged. `shutdown.mjs` passed. `perf-focus.mjs`: 5, 6, 5, 6 and 5 requests per focus, no shell render, both themes. `perf-dialogs.mjs`: the Sign in dialog held 680 px and mounted in 18 ms light and 20 ms dark, New agent in 37 and 35 ms. `perf-popups.mjs`, run last, medians for mount and settle in milliseconds: Settings 56 and 102, New agent 28 and 98, Layouts 16 and 96, the host menu 22 and 100.
- No agent binary was on the PATH of either test run, so no real agent ran.

**Not tested after the review fixes.**

- The format of `opencode auth list` was not checked against an installed OpenCode, since no agent runs here. The parser counts the "N credentials" and "N environment variables" lines it expects, and for any other shape counts any line that is not a heading or drawing.
- Whether a real agent goes quiet within 30 s of signing in, and how long Claude Code, Codex and Gemini CLI keep writing after it, was not observed.
- Whether a real Claude Code or Codex check times out or exits oddly often enough for the new refusal to show was not observed.

### K22: the Gemini CLI adapter works with Gemini CLI 0.73.0 and keeps accounts apart

**What was seen** (2026-12-12, Windows, recorded above under "Gemini CLI 0.73.0"). The login terminal asked Gemini to trust Puddle's own home (G1). The add dialog suggested `~/.claude` for a Gemini account (G2). Gemini wrote `google_accounts.json` before the sign-in and `oauth_creds.json` although Google then refused the client, and the check counted either file as signed in (G3). An API key would have gone to one Windows credential store entry shared by every account (G4). The hint did not say that personal Google sign-in has ended (G5).

**Why** (read in the 0.73.0 bundle with grep and sed, `bundle/chunk-ZNXJHYID.js`, `chunk-OK5CYNMV.js`, `gemini-RCN4S65C.js` and `interactiveCli-4RVOVUZV.js`, nothing run).

- Chats are `chats/session-<ISO minute>-<first 8 of the id>.jsonl`, with a counter before the short id when the name is taken, one JSON record per line, the metadata record first and written at start-up before any prompt. Puddle looked for `.json` files named by the whole id. Gemini's `logs.json` sits in the project folder Puddle also scanned, so it was listed as a conversation named "logs".
- Gemini lists, resumes and refuses a chat by its own rule: a user message counts unless it is blank or starts with `/`, `?`, `<session_context>` or `<hook_context>`, a reply counts when it has text, tool calls or thoughts, `$set` rows are metadata, `$rewindTo` removes its target and what follows (everything when the target is unknown), and `$patch` removes messages, changes their text or reorders them (`orderIds`, which decides what a later `$rewindTo` removes). Puddle counted any row without a type as content, so a never-prompted chat full of `$set` rows looked resumable.

**What was built.**

- Chats (`agents/gemini-cli/history.ts`). Only `session-*.json[l]` files are chats. The full id comes from the first record only, never from the file name or a later record. Emptiness follows Gemini's rule above, read in its metadata mode, which `--resume` lists sessions with. A record Gemini does not write, a line that cannot be read and a chat larger than the 64 KiB window count as content, so a chat is called empty only when that is certain. Subagent chats are skipped. `discoverSessionRef` returns the newest chat Gemini could resume, skipping refs another session owns.
- Status (`agents/gemini-cli/index.ts`). Busy is the LoadingIndicator's `(esc to cancel, 4s)`, which reads `1m 5s` past a minute and is drawn only while the model responds. Waiting is the confirmation tip "Waiting for user confirmation..." or a composer placeholder, the message, shell and two vim-mode ones. The composer stays drawn while Gemini responds and while it waits for a confirmation, so the patterns include rendered-screen ones, which decide busy first, as Codex's do. The old patterns listed `esc to cancel` as a waiting match.
- Isolation (`agents/gemini-cli/account-env.ts`). `env()` adds `GEMINI_FORCE_FILE_STORAGE=true`, so an API key is kept in the account's encrypted `.gemini/gemini-credentials.json` instead of the one keychain entry the machine shares, and never sets `GEMINI_FORCE_ENCRYPTED_FILE_STORAGE`. A new adapter field, `unsetEnv`, lists variables taken out of the agent's PTY after every layer (the daemon's and owner's environment, captured shell values and command overrides), every Windows spelling: `PtyManager`, `planPtySpawn` and the ConPTY lifecycle apply it, the runtime owner passes its provider's list for the agent terminal only, and the legacy owner and the login route pass it too. Gemini lists `GEMINI_API_KEY`, `GOOGLE_API_KEY`, `GOOGLE_APPLICATION_CREDENTIALS`, `GOOGLE_CLOUD_ACCESS_TOKEN`, `GOOGLE_GENAI_USE_GCA`, `GOOGLE_GENAI_USE_VERTEXAI`, `GEMINI_FORCE_ENCRYPTED_FILE_STORAGE`, `CI`, `GITHUB_ACTIONS`, `GEMINI_CLI_IN_SHELL` and `GEMINI_CLI_NESTED_SESSION`. Gemini's `.env` loading sets a variable only when it is absent, even as an empty string, so they are removed, not emptied. Headless turns inherit the agent PTY's environment and take the same account variables.
- Login folder (`agents/accounts/login-folder.ts`, `http/routes/accounts.ts`). A new adapter field, `loginFolder`, names a folder inside the account's config dir. The login route checks the dir is Puddle's, creates the folder empty with mode 0700 on POSIX (tightened when it already exists), refuses a symlink, a file or a name with a separator with 409 `foreign_config_dir`, starts nothing then, and never falls back to Puddle's home. The field's `env` goes to the login terminal alone. Gemini's is `puddle-login` with `GEMINI_CLI_TRUST_WORKSPACE=true`: the login never asks to trust a folder, and sessions never get the variable, so Gemini still asks before trusting a user's project. An adapter without the field logs in from Puddle's home, as before.
- Sign-in (`agents/gemini-cli/login.ts`). `loginCheck: 'presence'`. `checkLoggedIn` counts `.gemini/oauth_creds.json`, `.gemini/gemini-credentials.json`, `.gemini/.env` or `<config_dir>/.env`, by `lstat` alone, or Vertex AI chosen in `settings.json` with a project and a location in the daemon's environment, as Gemini's `validateAuthMethod` requires. `google_accounts.json` and a chosen method alone no longer count, and no credential file is opened. `loginEvidence` lists those files and `settings.json`. `loginScreen` says `refused` on "This client is no longer supported", "Failed to sign in.", "Failed to authenticate" (not an MCP server's), "Google OAuth error:", the missing project, API key and Vertex errors, a cancelled or timed-out sign-in and an invalid method, checked before the composer, and `signed_in` on a composer placeholder. A banner naming Antigravity is neither, since 0.73.0 shows such banners on every start. The new hint names an API key, a Code Assist licence and Vertex AI, says personal Google sign-in moved to Antigravity, and drops the Ctrl+C advice, since the K21 watch ends the agent.
- Resume (`agents/gemini-cli/index.ts`, `sessions/service.ts`, `runtime/lifecycle/launcher.ts`, `runtime/execution/agent.ts`). In 0.73.0 `--resume` takes a full UUID, but lists only chats with resumable content, and `--session-id` refuses an id any chat file already holds, so a never-prompted chat can neither resume nor start again. A new adapter hook, `unstartedConversation`, says so only when every `session-*-<first 8>` file of the ref was read whole, names the full id in its first record and holds no content. The interactive Resume (auto-resume included) then keeps the placement: it checks the selected runtime declares the new `freshRefs: 1` before any write (409 `conversation_restart_unsupported` otherwise), mints a UUID, launches with `LaunchOpts.nativeSessionId` and that `initial_ref`, and gives the launcher the old ref as `replacesRef`. The launcher accepts the old stored ref only for a new initial ref and checks `freshRefs` again on the release it pins. Just before intent, after every check that can refuse, the service checks the stored ref again, points the placement at the new conversation and records `session_ref_restarted` `{ref, previous_ref, reason: "unstarted"}`. No interruption note or earlier prompt becomes the new chat's first prompt. The catalogue lists no empty chat, so such a chat reads as missing after two scans: this case resumes despite `conversation_missing`. The owner passes its `initial_ref` to the provider as the native id (`providerLaunchOpts`), and Gemini's `launchArgs` and `resolveSessionRef` use it. Headless sessions and an exact ref are not restarted.
- Copy (`agents/adapter.ts`, `http/routes/agents.ts`, `web/features/accounts/account-import.ts`, Settings, Accounts). The add-account dialog suggested `~/.claude` to every agent, and every agent but Claude Code then refused the import. Application 28.84 adds `account_import` `{example?}` to `GET /api/agents`, sent only for an adapter with `importConfigDir`, with the adapter's new `importExample` (`~/.claude` for Claude Code). The dialog offers the folder field and its sentence only for such an agent, with that example. On an older host it keeps the field without an example. Gemini's login hint (see Sign-in) names the API key, a Code Assist licence and Vertex AI, and says personal Google sign-in moved to Antigravity.
- Recognition (`agents/gemini-cli/index.ts`). 0.73.0's package `bin` is its one bundle, `bundle/gemini.js`, where 0.53.1 started `dist/index.js`, so a Gemini CLI started by hand in a terminal session lost its icon hint and idle notification wherever it is started through Node, as npm's `gemini.cmd` does on Windows. `matchesProcess` now accepts both entry points.

**Decisions** the owner can overrule.

1. Removed beyond the brief's list: `GITHUB_ACTIONS`, which Gemini reads as a CI run like `CI`, the nested-session flags `GEMINI_CLI_IN_SHELL` and `GEMINI_CLI_NESTED_SESSION` that a daemon started from a Gemini shell would pass on, and an inherited `GEMINI_FORCE_ENCRYPTED_FILE_STORAGE`. `GOOGLE_CLOUD_PROJECT`, `GOOGLE_CLOUD_PROJECT_ID` and `GOOGLE_CLOUD_LOCATION` are kept: they name a project, not a credential, and Vertex AI needs them.
2. The variables are removed, not set empty. Gemini's `.env` lookup walks up from the working folder and stops at the first `.env`, or trusted `.gemini/.env`, it finds, the real home included, and it fills only variables that are absent. So a key in such a file in the project or a folder above it still reaches every account working there. Empty values would block that, since 0.73.0 reads an empty `GEMINI_API_KEY` as none and falls back to the account's stored key, but they were not chosen: how the ConPTY helper and 0.53.1 treat an empty value was not checked, and a project's `.env` is the user's own documented setting. Puddle neither reads nor writes those files.
3. A confirmation prompt reads as waiting for input, never idle and never busy.
4. Only `session-*.json[l]` files are chats. `logs.json` and anything else in the folder are ignored.
5. A chat is judged by Gemini's own rule, read in its metadata mode, and anything Puddle cannot read counts as content, so a conversation is replaced only when it is certainly empty.
6. The login folder is `puddle-login`. Trust comes from `GEMINI_CLI_TRUST_WORKSPACE=true`, not `--skip-trust`, which 0.53.1 does not have.
7. Presence evidence includes `.gemini/.env` and `<config_dir>/.env` beside the two credential files. Vertex AI counts when `settings.json` chose it and the daemon's environment names a project and a location, as Gemini requires. A Vertex AI setup that uses the machine's gcloud credentials is shared by every account and cannot be separated. Compute ADC (Cloud Shell, a metadata server) is not counted.
8. The refusal patterns are specific. The word Antigravity alone is not a refusal, because 0.73.0 shows remote banners naming it on every start, and an MCP server's auth failure is not the account's.
9. The login hint dropped the Ctrl+C advice: the K21 watch ends the agent once Gemini shows its prompt.
10. A never-prompted Resume starts with a new UUID. The placement's ref changes only just before intent, after every check that can refuse. No interruption note is sent. A kept continue message, the user's own text that was never delivered, is still sent. Only interactive sessions of an agent with preset ids are restarted, never headless ones or a Resume naming an exact ref. `conversation_missing` is passed over only in this certain case. It needs a runtime with `freshRefs: 1`: an older one gets 409 and the placement is kept. Each Resume of a session that is still never prompted mints another id and leaves Gemini's own empty chat file behind.
11. The minimum Gemini version stays 0.53.1. Every change works there (`--session-id` and the trust variable exist in 0.53.1), so nothing is refused by version.
12. `account_import` is sent only for an agent with `importConfigDir`. On a host before 28.84 the dialog keeps the field without an example rather than guessing from the agent id.
13. 0.73.0's IDE protocol (`loadSession`) can open an empty chat by UUID, but Puddle drives the CLI's `--resume`, which cannot.

**Review fixes.** No independent review has run on K22 yet. Walking the review angles over the finished work found two things. The 0.73.0 package starts `bundle/gemini.js`, which `matchesProcess` did not know: fixed in `6abec8e1` with failing-first cases on both recognition tests. Gemini's `.env` lookup can still carry a key from outside the account: recorded as decision 2, not changed. Earlier, `headless-agents.test.ts` failed at `0ef4b22f` because the new storage switch is not an account path. `7611df54` allows exactly `GEMINI_FORCE_FILE_STORAGE=true` there and nothing else.

**Runs.**

- Failing first, each for the stated reason, with fixtures shaped like 0.73.0. Chats: `gemini-history.test.ts` and `opencode-gemini.test.ts`, 5 failed and 27 passed, then 32 passed. Status: `gemini-status.test.ts`, 4 of 4 failed. Isolation: 4 failed in `pty-manager-seam`, `gemini-isolation` and `accounts-routes` (the merged environment kept the variables, no storage switch, an empty list, the login agent got them), and 2 in `windows-pty` and the owner case of `runtime/execution/agent.test.ts`. Login folder: 2 new `accounts-routes` cases failed (no folder, 200 instead of 409), and `gemini-login.test.ts` failed 23 of 25 against the old rule. The 2 that passed were "counts a Google sign-in" and "never reads a credential file", whose `chmod 0o000` cannot stop a read on Windows. Resume: 17 failed and 5 passed across the five new or changed files, then the restart, missing and unsupported cases of `unstarted-resume.test.ts` for the right reasons, with "resumes as before" and "keeps the old ref when refused" passing as pins. Copy: the shared schema and protocol tests, the `agents-routes` case and the new web module test failed, and `account-import.mjs` with the old dialog failed on Gemini offering `~/.claude`. Recognition: one new case in each of `terminal-agent-monitor` and `windows-recognition` failed. `login-folder.test.ts` was written with its module, so it was not seen red on its own.
- Windows at `87a17df7`: `pnpm typecheck` and `pnpm lint` exit 0 (windowsHide 101 test calls in 51 files, gate lists daemon 445, cli 73, connector 11, cli e2e 4). The 92 daemon gate files that import a changed module, with `windows-recognition`, in batches of 9: 99 passed and 4 skipped, 67, 137, 153, 73 and 19 skipped, 77, 37 and 8 skipped, 172, 128, 129 and 32, so 1,104 passed and none failed or needed a second run. `windows-pty-teardown.test.ts` alone: 24 passed in 107 s. `@puddle/shared`: 675 passed and 17 skipped. Web, the three account test files: 19 passed. CLI, the 21 gate files that import the protocol version: 76, 121 and 73 passed. Connector, its 2: 2 passed. `test/http/account-usage-route.test.ts` and `sessions/login-guard.test.ts` are not on the gate list and cannot run on Windows, as recorded under K21.
- Linux at `87a17df7`: typecheck and lint exit 0. Daemon, the 125 test files that import a changed module (`login-guard` and `account-usage-route` among them) plus `integration/e2e.test.ts` and `windows-recognition`, 127 files in six batches: 1,482 passed and 83 skipped, 8 files skipped whole by their own platform conditions. `@puddle/shared`: 627 passed and 65 skipped. Web, the account and protocol test files, 9 files: 101 passed. CLI, the 23 files that use the protocol version: 282 passed and 5 skipped. Connector, 4 files: 11 passed and 1 skipped.
- Browser, headless Chromium in WSL, light and dark, screenshots looked at. `account-import.mjs` (new, on the login fixture, which gained a Gemini CLI agent): Claude Code offers `~/.claude` with the sentence about copying, Gemini CLI offers no folder, a 28.83 host keeps the field for both without an example, and each dialog keeps its layout height after opening. `login.mjs` passed. `perf-dialogs.mjs`: the Sign in dialog held 680 px and mounted in 19 ms light and 21 ms dark, New agent in 40 and 34 ms. `perf-focus.mjs`: 5, 6, 5, 6 and 5 requests per focus, no shell render, both themes. `shutdown.mjs` passed. `perf-popups.mjs`, run last, medians for mount and settle in milliseconds: Settings 54 and 104, New agent 25 and 101, Layouts 14 and 93, the host menu 21 and 102.
- After the last check `wsl-leak-clean2.sh 300` asked nothing to stop and found no node process in WSL. On Windows no process names this worktree, vitest or a temporary folder of these runs. The Puddle running from `puddle-accept-runs` with its ConPTY helpers was started at 13:16 by another acceptance run and was left alone. No Gemini or other agent binary was on the PATH of any run, so no real agent ran.

**Not tested.**

- No signed-in Gemini CLI 0.73.0 session has run in Puddle. No API key, Code Assist licence or Vertex AI sign-in was tried. Everything above about 0.73.0 was read in its bundle with grep and sed and pinned by fixtures shaped like it. `gemini --help` and `--version` were not run.
- The status strings on a real screen, the login screen verdicts after a real sign-in or refusal, and the K21 watch ending a Gemini login on its composer were not seen.
- `--resume <uuid>` restoring a prompted chat, and the never-prompted restart, were not run against a real Gemini. The restart ran only with a fake adapter and a fake runtime launcher.
- That 0.73.0 writes an API key to the account's `gemini-credentials.json` and nothing to the Windows credential store was read, not observed.
- Gemini's `.env` lookup reaching the real home (decision 2) was not tried.
- `unsetEnv` was tested through `PtyManager`, `planPtySpawn` and the ConPTY lifecycle with test variables, not with Gemini.
- A runtime release from before this one applies no `unsetEnv` and declares no `freshRefs`. The 409 was tested with a fake launcher and a capability file, not with an installed older release.
- 0.53.1 was not run again. The desktop shell and the remote and mobile apps were not run. The add dialog was seen only in the headless preview.

### K22 review fixes

An independent review of K22 (`397c331c` to `6d6ddca9`) reported nine findings. On 2026-12-13 each was checked against the code and against the 0.73.0 bundle, read with grep and sed as before. All nine hold and none was rejected. Each fix is a new commit on `6d6ddca9`, with a test that failed before it wherever the behaviour can be tested. Nothing was rewritten.

**Findings.**

1. A new-id launch that failed after its intent left the placement on an id no chat holds, so every later Resume asked Gemini to resume a chat it could not find. Real. Fixed in `936f6efa`. `unstartedConversation` now answers `empty`, `absent` or nothing. It says `absent` when the worktree's project is in `projects.json`, every chats folder of it could be listed or does not exist, and no chat file of the ref names the full id in a first record Puddle can read. Gemini's `sessionExists` compares the full id, so `--session-id` takes the same id again. Resume then starts Gemini under the stored ref, records `session_ref_restarted` with reason `absent` and raises a warning notice, "Started a new conversation". The same path covers a launch quit before Gemini saved its chat, a deleted chat and a placement made before K22 whose agent never saved one. Failing first: 8 failed (6 adapter cases, 2 service cases), then 47 passed in 4 files.
2. Under a runtime release from before K22, Gemini ran without `GEMINI_FORCE_FILE_STORAGE` and with every inherited key, since the owner, not the daemon, applies `env()` and `unsetEnv`. Real. Fixed in `1c5bdd37`. Releases declare `accountEnv: 1` in `RUNTIME_AGENT_CAPABILITIES.json`, an open-schema file, so there is no runtime protocol bump, as with `freshRefs`. An agent with a non-empty `unsetEnv` is refused with 409 `account_env_unsupported` on create, resume, restart and migrate before anything is written, again just before the spawn, and again by the launcher for the release it pins. Failing first: 5 failed across `agent-capabilities`, the new `account-env-runtime` (3 of its 4, the fourth pins that an agent without `unsetEnv` is not asked) and `launcher` (which timed out at 60 s, because the launch went on to dispatch), then 18 passed and 7 skipped on Windows.
3. In a folder Gemini does not trust, 0.73.0 loads no hooks from settings (`HookRegistry.processHooksFromConfig`), Puddle's included, and exits on every headless run (`folderTrustCheck`), while the adapter claimed full synchronisation. Real. Fixed in `db054c83`. The new `agents/gemini-cli/trust.ts` reads the trust Gemini would apply, by `checkPathTrust`: its trust variables, `security.folderTrust.enabled` over the system defaults, account and system settings, then the account's `trustedFolders.json`, the longest real-path rule winning and `TRUST_PARENT` covering its rule's parent. An interactive launch in a folder not trusted yet runs with `native_sync: fallback`, and a headless one is refused with an `AgentLaunchError` before its first turn. Failing first: the three launch cases failed (the interactive and headless ones stopped at the version error, which the fake probe passes, and `geminiHooksTrusted` did not exist). The nine rule cases were written with their module.
4. A session showing Gemini's trust question, auth picker or API key entry read as working, since these replace the composer and match no waiting pattern. Real. Fixed in `055b4d02` with their titles (`interactiveCli-4RVOVUZV.js:5938`, `:15481` and `:15666`) on the screen and in the stream. The login verdict still uses the composer alone. Failing first: 1 failed, then 5 passed.
5. The emptiness check ignored `$patch.orderIds`, which decides what a later `$rewindTo` removes. Real. Fixed in `63b49db0`, applied after `removeIds` as the bundle's metadata mode does. Failing first: 1 failed, then 39 passed in 3 files.
6. A kept continue message was taken before the restart checked the stored ref, so a refusal there lost the message. Real. Fixed in `f1d72bb5`: the ref is checked before the caller's own step. Failing first: 1 failed ("expected null to be 'Carry on'"), then 8 passed.
7. A `.env` still supplies one key to every account, and the reason given for removing inherited keys was backwards. Real for the reason, which `c22a17ef` corrects in the adapter, its isolation test, SPEC and the changelog. Gemini fills only absent variables, so removal is what lets a `.env` supply them again. The behaviour stays as decision 4 below records, because the finding makes changing it the owner's call. Documentation only, so no failing test.
8. The login hint offered Vertex AI with only the project and location, though `GOOGLE_APPLICATION_CREDENTIALS` is now taken out, and said Puddle closes the agent once Gemini shows its prompt, which the login watch does for a first sign-in only. Real. Fixed in `cec02134`. The hint says Vertex AI needs the host's gcloud application-default credentials (read from `HOME` or `APPDATA`, not the account), that a first sign-in closes the window by itself, and that a re-login ends with `/auth` then `/quit` (`quitCommand` and `authCommand` in the bundle). Failing first: 1 failed, then 26 passed.
9. `agent-capabilities.test.ts` was not on the Windows gate list. Real. Added in `0e1740c7` after it passed on Windows, every case included. `account-env-runtime.test.ts` and `gemini-trust.test.ts` joined with their fixes, so the daemon list has 448 entries.

**Decisions** the owner can overrule.

1. `absent` needs the worktree's project in `projects.json`. An unregistered worktree answers nothing and resumes as before, rather than guessing across symlinked or differently cased paths.
2. An `absent` start needs `freshRefs: 1` too, although the id does not change, because it shares the `replacesRef` launch path with `empty`.
3. The `absent` notice is a warning: a deleted chat cannot be told from one never saved.
4. Inherited keys are still removed, not emptied (K22 decision 2). Removal lets the account's own `.gemini/.env` or `.env`, a sign-in the presence check counts, supply a key. It also lets a `.env` in the project or a folder above it, the real home included, reach every account working there. An empty value would block both.
5. The `accountEnv` gate applies to an agent with a non-empty `unsetEnv` on the independent backend only. The legacy backend sets the environment in the daemon.
6. A folder not trusted at launch makes that run an ordinary terminal, with programme asks refused, and the next launch reads the trust again. If the user trusts the folder during the run, Gemini restarts with hooks, but the run stays `fallback` until the next Resume. Headless launches there are refused. Puddle never trusts a folder for the user.
7. The trust check applies to 0.73.0 and later. Earlier versions keep their behaviour, since their trust default was not read.
8. The trust check errs towards untrusted: only `false` turns folder trust off, an unreadable file or one over 1 MiB never reads as trust, and an IDE companion's trust is not seen (a Puddle terminal has none).

**Runs.**

- Windows at `db054c83`: `pnpm typecheck` exit 0 and `pnpm lint` exit 0 (windowsHide 101 test calls in 51 files, gate lists daemon 448, cli 73, connector 11, cli e2e 4). The 104 daemon gate files that import a changed module, directly or through a test helper, in 12 batches of up to 9: 93 passed and 2 skipped, 67 and 2 skipped, 131, 93 and 1 failed, 191, 78, 35 and 8 skipped, 153 and 5 skipped, 158, 149, 118 and 3 skipped, 45. So 1,311 passed, 20 skipped and 1 failed. The failure was `host/lifecycle/shutdown.test.ts` ("waits for an admitted login account check to save its result before closing SQLite"), a 1 s `vi.waitFor` in a batch that took 105 s. Alone it passed twice, 4 of 4 each time. CLI `connection/attach.test.ts`: 2 passed. `@puddle/shared`: 675 passed and 17 skipped.
- Linux at `db054c83`: typecheck and lint exit 0. The 165 files that import a changed module, directly or through a test helper (164 daemon files and CLI `attach`), in six batches: 1,730 passed and 49 skipped, with 7 files skipped whole by their own platform conditions. `@puddle/shared`: 627 passed and 65 skipped. Both `posix-invariance` tests: 4 passed, no snapshot changed.
- No browser check ran: no web file changed. The longer login hint is daemon text that the UI preview's sample data does not carry, so the real dialog was not seen with it.
- After the last check `wsl-leak-clean2.sh 300` asked nothing to stop and found no node process in WSL. On Windows no node process started after 13:16. The Puddle from `puddle-accept-runs` and its node processes, started at 13:16 by another acceptance run, were left alone. No Gemini or other agent binary ran: the tests that reach the version probe fake it.

**Not tested.**

- Still no signed-in Gemini CLI 0.73.0 session has run in Puddle, and none of these fixes ran against a real Gemini.
- The trust rule was read in the bundle and pinned by fixtures, not compared with a real Gemini's decision. Trust variables set only in captured session variables, an IDE companion and Windows short (8.3) names were not tried.
- After a trust choice Gemini restarts its process with the same arguments. Whether its chat file already exists by then, which would make `--session-id` refuse the id on that restart and end the first session in a new folder, was not determined from the bundle.
- The trust, auth and API key dialogs were not seen as waiting on a real screen.
- The `absent` restart ran only with fake adapters and a fake launcher, not after quitting a real Gemini before it saved.
- The `accountEnv` refusal was tested with a fake launcher, capability files and the launcher's installed-release fixture without the file, not with a real older release.
- A Vertex AI sign-in through gcloud application-default credentials and the `/auth` then `/quit` re-login were not tried.

### Whole runs after K20 to K22

In the WSL clone at `fcbc06fa` (typecheck, lint, build, the whole test run in four parts, then `pnpm test:e2e`): typecheck, lint and build exit 0. 9,456 tests passed and 4 failed in 3 files, all known upstream failures (`web test/ports/forward-link.test.ts`, `daemon test/huddle/authoring/executable.test.ts`, `daemon test/updates/continuity/legacy-transition.test.ts` with 2). `pnpm test:e2e`: 26 passed and 1 failed, the known `e2e/updates/frontend-inspection.test.ts`. No node process was left running. The whole Windows daemon gate list was not run at this tip.

### K23: the Antigravity CLI is a Puddle agent, with the computer's one Antigravity sign-in

**What was seen** (2026-12-13, Windows 11, Antigravity CLI 1.5.30 at `cli_windows_x64.exe`). The binary ran only with `USERPROFILE`, `HOME`, `APPDATA`, `LOCALAPPDATA`, `TEMP` and `TMP` all set to one fresh empty folder, `AGY_CLI_DISABLE_AUTO_UPDATE=true`, stdin closed and a hidden window, and the folder was deleted afterwards.

- `--version` printed `1.5.30` alone and exited 0. `--help`, `login --help`, `conversations --help` and `models --help` exited 0 and printed their usage on stderr. `--effort` takes none, low, medium, high, xhigh or max, `--mode` takes accept-edits, auto or plan, `--conversation` (aliases `-r`, `--resume`) resumes by id, `-i` runs a first prompt interactively, and `login` has `--no-browser` and `--status` ("0 if signed in, 1 otherwise").
- `login --status` printed `Error: not signed in; run 'cli_windows_x64.exe login' to sign in` and exited 1. None of these runs wrote anything to the scratch home.
- Afterwards no `cli_windows_x64.exe` or language server process was running.
- The earlier hands-on run of the same day (research notes, outside the repository) had found that state follows `USERPROFILE` only, `HOME` set elsewhere being ignored, that nothing went to `APPDATA` or `LOCALAPPDATA`, and that the log names `<home>\.gemini\antigravity\conversations`. The bundled docs name `~/.gemini/antigravity-cli/conversations/<id>.db`, `brain/<id>/` and `cache/last_conversations.json`.
- Git for Windows 2.51.0 looks for its global config in `HOME`, then `HOMEDRIVE`+`HOMEPATH` when that is a folder, then `USERPROFILE`. Windows OpenSSH and Linux OpenSSH 9.6p1 find the home from the system (the profile, the password database), not from `HOME`. Corrected by the K23 review: no run had been recorded for Windows (the research said inferred). The run is now recorded under "K23 review fixes" (below), which also found that Git for Windows' own ssh follows `HOME`.

**What was built.** Eight commits from `bccfbaeb` to `0965a502` and one documentation commit, `7de860ab`, each with a test that failed first wherever the behaviour can be tested.

1. `bccfbaeb`: a login watch with no files to compare and no screen verdict asks `checkLoggedIn` again after login output, rate-limited, and never ends the agent on the answer. Failing first: "expected vi.fn() to be called once, but got 0 times", then 32 passed.
2. `78c31321`: late native-ref discovery receives the launch's own pre-spawn snapshot as `priorRefs`. Failing first: "expected [ undefined ] to deeply equal [ [ 'old' ] ]". Corrected by the K23 review: on the independent backend nothing ran late discovery while a session lived, only resume recovery did. The review fixes add that capture ("K23 review fixes", below).
3. `5bd619a6`: `unsetEnv` names ending in `*` take out a whole family of variables (`deleteEnvNames` in shared `node/environment.ts`, used by both PTY spawn paths). Failing first: `deleteEnvNames` was not a function and `CLAUDECODE` survived.
4. `9006d573`: adapter metadata `singleAccountPerHost`, sent as `single_account: {note}` in `GET /api/agents` (application 28.85). `POST /api/accounts` refuses a second account of such an agent in any profile with 409 `single_account`, before any filesystem change and again in the insert's own tick. Failing first: the schema had no field, and two requests answered 201 instead of 409.
5. `d7e198f4`: a runtime release lists the adapter ids its owner registers (`providers` in `RUNTIME_AGENT_CAPABILITIES.json`). An adapter declaring `runtimeProviderListed` launches only on a release naming it, else 409 `agent_runtime_unsupported` before anything is written. Failing first: the module was missing, the refusal resolved instead of rejecting, and the launcher waited until its time limit.
6. `be911b8b`: the adapter in `agents/antigravity/` (`account-env.ts`, `login.ts`, `conversations.ts`, `launch.ts`, `index.ts`) with five test files and five Windows recognition cases. Failing first: the four adapter test files could not import their module, and with the adapter left out of the defaults the recognition cases failed 5 times with "expected null to be 'antigravity'". `unsupported.test.ts` pins refusals the core already makes, so before the adapter it failed only on its import.
7. `73320813` and `0965a502`: the web offers Antigravity with a Lucide `Orbit` icon, the add dialog says the one-sign-in note before the name field, its row shows the note, and its Add account button rests once this profile holds the account. The dialog title chooses "an" before a vowel. Failing first: `single-account.ts` could not be imported, and the icon test failed with "expected '<svg ...' to contain 'lucide-orbit'".

**Own review** against the brief's angles (a) to (l), before handing over. Nothing here has had an independent review yet.

- (a), (b) Nothing reads the real `~/.gemini`, `~/.agents` or the credential store. The sign-in check runs only `agy --version` and `agy login --status` with the account's environment and reads exit codes. `agy logout` appears only in comments saying Puddle never runs it and in a test asserting the fake `agy` never received it.
- (c), (h) Accounts are made only by `POST /api/accounts`, which checks the adapter's metadata. Import is refused for Antigravity (no `account_import`) and migration never makes an account. The core names no agent: `antigravity` appears outside its folder only in the defaults list, comments, the web icon and documentation.
- (d) Only exit 0 reads as signed in. Exit 1 without a signal reads as signed out, and anything else is unknown.
- (e) A ref is adopted only when exactly one id appeared since the snapshot and the workspace cache names it for this worktree.
- (f) Git keeps the owner's identity on both platforms (a real `git config` run in `isolation.test.ts`). `PATH` is untouched.
- (g) Chat view, puddlang control, headless mode, usage, shared config and switching are refused by the core because the hooks are absent (`unsupported.test.ts`).
- (i) Older browsers keep working (below). (j) Login uses `--no-browser`, every process is hidden, and no test runs the real binary.
- Fixed during this review. The dialog title read "Add a Antigravity account" (now "an"). The browser check's toast and dark-theme pictures were taken mid-animation (waits added in `0965a502`). A conversation test's name said the opposite of what it checked. A ten-second real-time adapter test became injected-clock tests. The moved home's effect on the agent's own tools was undocumented (`7de860ab`).

**Decisions** the owner can overrule.

1. `AGY_CLI_DISABLE_AUTO_UPDATE=true` for every Antigravity process Puddle starts, so the CLI never replaces itself under a running session. Updating stays the owner's `agy update`.
2. Windows keeps `HOME`. When `HOME` is unset it is pinned to where Git for Windows would have looked before the move, so Git still finds the owner's config.
3. On POSIX `GIT_CONFIG_GLOBAL` names one file, `~/.gitconfig` when it exists, else the XDG file. When both exist Git without Puddle reads both, inside an Antigravity session only the first. It is never set over an inherited value or when neither file exists.
4. `ANTIGRAVITY_CONVERSATION_ID`, `ANTIGRAVITY_PROJECT_ID`, `ANTIGRAVITY_LS_ADDRESS` and `ANTIGRAVITY_CSRF_TOKEN` are taken out, so an agy started from inside another Antigravity session cannot attach to it. `AGY_ACCOUNT` stays.
5. Discovery adopts nothing when two ids appeared or the cache does not name the id for this worktree. Such a session keeps no agent session ref rather than a guessed one.
6. The version gate runs in the sign-in check as well as the launch, so an agy older than 1.5.28 reads as unknown rather than signed out. Refined by the K23 review: the check's error now names the old version, or says the version could not be read, and the guard before a launch shows it (decision 7 of the review fixes).
7. `APPDATA` and `LOCALAPPDATA` stay the user's (Antigravity wrote nothing there), and on POSIX inherited `XDG_*` variables pass through (Antigravity was not seen to read one).
8. The Add account button rests when this profile holds the account. An account held by another profile shows only as the host's refusal.
9. The sign-in check waits 5 seconds on POSIX and 10 on Windows. Capture after a launch waits up to 10 seconds, as Codex's does. Corrected by the K23 review: that wait ran only on the legacy backend. The independent backend gained its own 10-second window in the review fixes (below).
10. Compare accounts still shows under Antigravity, as it does for any agent with an account.

**Runs.**

- Windows, daemon and shared source as at `be911b8b` (later commits changed only the web, documentation and one comment): 55 daemon files that import a changed module, in 12 batches of up to 8: 561 passed, 28 skipped (existing platform skips), none failed. The new tests are on `packages/daemon/test/windows-gate.txt` (454 entries). `@puddle/shared`: 677 passed, 17 skipped. Web at `0965a502`: `single-account`, `account-import` and `agent-icon`, 8 passed. At `7de860ab`: `pnpm typecheck` exit 0 and `pnpm lint` exit 0 (windowsHide 101 test calls in 51 files, gate lists daemon 454, cli 73, connector 11, cli e2e 4, tokens pass).
- Linux at `7de860ab`: typecheck exit 0, and lint exit 0 with this record in place. 49 daemon files in four batches: 540 passed, 34 skipped. The posix invariance tests (host, startup, supervision, managed helpers, shell hooks, CLI transport, connector) passed, no snapshot changed. Web: 8 passed. `@puddle/shared`: 629 passed, 65 skipped.
- Browser, headless in WSL, at `7de860ab`: `account-import.mjs` in both themes (Claude offers `~/.claude`, Gemini no folder, Antigravity shows the note and the refusal, a held account rests the button, a 28.83 host keeps the field and lists no Antigravity). Pictures reviewed. `perf-focus.mjs` (requests per focus 5 6 5 6 5, no shell renders), `perf-dialogs.mjs` (New agent mount 37 and 35 ms), `shutdown.mjs` (medians mount 11 to 39 ms, settle 91 to 104 ms), then `perf-popups.mjs` last: medians Settings mount 56 settle 103, New agent 29 and 95, Layouts 13 and 100, host menu 24 and 99 ms.
- No test ran the real binary. The tests use a fake `agy`.

**Older clients.** A browser from before 28.85 parses `antigravity` like any agent id, shows the fallback person icon, ignores `single_account` (the agent object is not strict) and gets the host's 409 for a second account. A 28.83 browser was checked in the preview.

**Not tested.**

- No signed-in Antigravity session has run in Puddle. `agy login --no-browser` was never run, so the printed address, the code prompt and the screen after a sign-in were not seen, and the blind login recheck ran only with fakes. `login --status` was seen signed out only. Exit 0 when signed in comes from its help text.
- No Antigravity screen text was seen, so there are no status patterns. First-run questions, if any, were not seen.
- The one-sign-in rule comes from research (the credential store is shared with the app and IDE). It was not seen live. The keyring's file fallback, on a host with no Secret Service, might keep a sign-in per home, which is unverified, and Puddle keeps one account per host there too.
- Whether a session on a lapsed sign-in opens a browser on the host was not tried. A launch first asks `agy login --status` (or reuses a yes from the last 60 seconds) and refuses when the answer is no or unknown, so only a sign-in lapsing within that minute or during the session could reach it.
- The conversation folders and `last_conversations.json` were read in the docs and one log line, never seen holding a real conversation. If the cache's shape differs, nothing is adopted.
- agy was not run on macOS or Linux. The POSIX home move, `GIT_CONFIG_GLOBAL` with agy and the binary name `antigravity` come from the install scripts and docs. Windows ARM64 was not tried.
- The `agy.cmd` shim was not run. Recognition was tested with synthetic process trees.
- The new-agent dialog was not seen with an Antigravity account. Its icon is pinned by a unit test.
- No runtime release listing `providers` was built (the development archives were not rebuilt). The listing and the refusal were tested with fixtures.

### K23 review fixes

An independent review of K23 (`5589cb5e` to `af59e8ae`) reported six findings. On 2026-12-13 each was checked against the code. All six hold and none was rejected, so no deviation was recorded. Each fix is a new commit on `af59e8ae`, with a test that failed before it wherever the behaviour can be tested. Nothing was rewritten.

**Findings.**

1. (high) On the independent backend an Antigravity placement never got its conversation ref while it ran: the owner binds refs only through a lifecycle channel, which Antigravity lacks, and nothing else ran late discovery. A Resume could then adopt a sibling's conversation (an unprompted placement resumed first took the one its prompted sibling opened) or refuse a conversation that was its own. Real. Fixed in `3574d3c3`. The adapter declares `refsBySnapshot`, and the daemon captures the ref itself: a 10-second window after each fresh launch, run under the existing per-account-and-folder launch mutex so the next launch's snapshot holds this one's conversation, then a burst of attempts over 30 seconds after each line typed into the agent's terminal, and one look on every status change, an exit being the last. A ref is never claimed, live or at a Resume, while another placement of the account in that folder has no ref, is not archived and was launched by an owner whose snapshot is unreadable or lacks the ref. Resume then answers 409 `conversation_ambiguous`. Failing first: 12 failed and 15 passed in 3 files (the resume resolved "'new'" instead of rejecting, a sibling's conversation was captured, the launch window left the ref null, and `runtimeRivalSnapshot`, `launchBySnapshot`, `observeInput` and the `SnapshotCapture` module did not exist), then 33 passed. Decision 9, item 2 of "What was built", the SPEC sentence on late discovery and the phase-7 script were corrected in the same commit.
2. (low) The boot sweep and Settings' background re-check ran `agy login --status`, which reads the OS credential store and may raise a keyring prompt on a Linux or macOS desktop. Plausible, not reproduced. Fixed in `14792d75`. The new adapter field `loginCheckKeyring` makes those two unattended checks skip Antigravity on Linux and macOS and keep the stored flag. A launch, a watched login and an import still ask. Windows runs every check as before. Failing first: 2 failed (an unattended check still started on `linux` and on `darwin`, "expected 1 to be +0"), 23 passed, then 25 passed.
3. (low) An old agy and one whose version could not be read looked alike: the sign-in check said Antigravity "did not answer", and the launch refusal told the owner to run `agy update` after a merely slow probe. Real. Fixed in `b4df221c`. The shared probe also returns the version it read (`cliVersion`, with `lifecycleVersionAtLeast` unchanged on top), and Antigravity tells supported, older (named) and unreadable apart. The sign-in check and the launch refusal say which through an `AgentLaunchError`, and the guard before a launch shows it as 409 `agent_launch_failed`. Failing first: 7 failed and 29 passed in 3 files, then 36 passed.
4. (low) The account environment called Windows OpenSSH's home lookup "observed", but no run was recorded. Real. Fixed in `60ed3ec9` with a run, described below. Documentation only, so no failing test.
5. (low) The launch snapshot left out ids the workspace cache named only for another folder, so a conversation older than the launch could be adopted once the cache named it for this worktree. Real. Fixed in `57701457`. The snapshot keeps every id, and Resume counts its candidates through a new optional hook, `resumeCandidates`, which Antigravity narrows with the cache. Failing first: 4 failed and 20 passed in 2 files, then 24 passed.
6. (low) The Windows real-git test set `HOMEDRIVE` and `HOMEPATH` to the owner's folder, where Git finds the identity with or without Puddle's pinned `HOME`. Real. Fixed in `e99e90f6`. The new case leaves `HOME` unset with no `HOMEDRIVE` plus `HOMEPATH` folder (absent, then a missing one) and `USERPROFILE` naming the owner before the move: "Fixture Owner" is found with the adapter's environment and not without the pinned `HOME`. It passed at once. With the pin removed for one run (restored before the commit) it failed with "expected undefined to be '...puddle-agy-owner-...'". It runs on Windows only, because it needs Git for Windows' `HOME` fallbacks.

Existing tests whose expectations changed with the behaviour, none weakened: `ws/owner-input.test.ts` expects the terminal name as a third argument, and in `antigravity/login.test.ts` an older agy, an unreadable version and a missing agy now expect the named launch errors, still asserting that `login --status` never ran and that no output is repeated.

**What the ssh run saw** (finding 4, 2026-12-13). A scratch home held `.ssh/config` setting port 2222 for a made-up host alias, and `ssh -G` for that alias printed only its `port` line. Each client also read the file through `-F` as a control and printed 2222. Windows OpenSSH 9.5p2, run from Node with a hidden window, printed 22 with `HOME` and `USERPROFILE` both set to the scratch home, and 22 with `USERPROFILE` alone. Git for Windows' own ssh (OpenSSH 10.0p2) printed 2222 with `HOME` set to the scratch home and 22 with `USERPROFILE` alone. Linux OpenSSH 9.6p1 in WSL printed 22 with `HOME` set to the scratch home. So Windows OpenSSH and Linux OpenSSH take the home from the system, and Git's ssh follows `HOME`, which Puddle keeps on Windows or pins to the owner's. Both scratch homes were deleted afterwards. macOS was not run.

**Decisions** the owner can overrule.

1. The sibling rule applies inside the launch window too, unlike Codex's legacy capture, which trusts its serialised window. Otherwise an unprompted sibling typed into during that window would lose its conversation to the new launch. So two unresolved Antigravity placements of one account in one folder both stay without a ref until one is archived or K24's hooks name conversations. Archiving says that placement was not the one.
2. A placement no owner ever launched is not a sibling, since it opened nothing. One whose launch record is unreadable or holds no snapshot blocks every ref.
3. The window runs after the create response, so the first launch's caller waits only for its spawn. A second launch of the account in that folder waits up to 10 seconds for the first window, and its create response with it.
4. A typed line is stdin to the agent terminal holding a carriage return or line feed. Keystrokes without one and extra shell tabs start nothing. A burst attempts at once, then about 1, 3, 7, 15 and 30 seconds after the line (each wait starts when the attempt before it ends). A new line cancels the running burst and starts a fresh one. No timer runs outside a burst or the launch window.
5. A capture sends `sessions-changed`, so attached clients read the new ref.
6. The keyring rule covers the two unattended checks only, on Linux and macOS only. A flag there can stay stale until a launch, a login or an import asks.
7. An agy too old, or whose version cannot be read, answers the guard before a launch with 409 `agent_launch_failed` and the adapter's message, not `account_logged_out`. The stored flag stays as it was.
8. "Unreadable" covers a missing, failed, too slow or unparsable probe alike, and is never called old.

**Runs.**

- Windows at `60ed3ec9`: `pnpm typecheck` exit 0 and `pnpm lint` exit 0 (windowsHide 101 test calls in 51 files, gate lists daemon 457, cli 73, connector 11, cli e2e 4, tokens pass). 26 daemon files that import a changed module, 25 of them on the gate list plus `sessions/session-refs.test.ts`, in three batches: 103 passed and 1 skipped, 144 and 2 skipped, 150. So 397 passed and 3 skipped (the POSIX-only git identity case and two existing skips in `session-service`). The three new test files are on `packages/daemon/test/windows-gate.txt`.
- Linux at `60ed3ec9`: typecheck and lint exit 0. 29 daemon files in three batches, the same ones plus `sessions/login-guard.test.ts`, `host/shutdown/daemon.test.ts` and `managed-helpers-posix-invariance.test.ts`: 108 passed and 2 skipped, 143 and 5 skipped, 156. So 407 passed and 7 skipped.
- No browser check ran: no web file changed. `@puddle/shared` did not change and was not rerun, and `pnpm build` was not run, since typecheck compiles the daemon and nothing else changed.
- After the last check `wsl-leak-clean2.sh 300` asked nothing to stop and found no node process in WSL. On Windows no node, PowerShell, Puddle helper or ssh process from these runs was left. The only real binaries run were the two ssh clients and Git, as above. No agy ran: the tests use fakes.

**Not tested.**

- The capture ran only with fake adapters and a fake launcher. When a real agy creates its conversation (at launch, at `-i`, or at the first typed prompt) and when it writes `last_conversations.json` are unknown, so the window and burst lengths are a guess. The look at exit covers a cache written only then.
- No keyring prompt was reproduced on Linux or macOS, so finding 2 rests on research.
- An old or slow real agy was not run. The three answers were tested with a fake.
- macOS ssh, and Windows ssh through `core.sshCommand` or `GIT_SSH`, were not tried.

### K24: Antigravity sessions follow the exact conversation through its hooks, and have headless turns

**What was seen** (2026-12-13, Windows 11, Antigravity CLI 1.5.30). `--help` ran once more, as K23 ran it: a fresh empty scratch home for `USERPROFILE`, `HOME`, `APPDATA`, `LOCALAPPDATA`, `TEMP` and `TMP`, auto-update off, stdin closed, a hidden window. It exited 0, wrote nothing to the scratch home, and the home was deleted. It lists `-p` (alias of `--print` and `--prompt`), `--output-format text|json|stream-json`, `--input-format`, `--json-schema`, `--disable-slash-commands` and `--print-timeout` ("0 waits until the turn completes (default 0s)"). The `hooks.md` bundled in the binary was read whole, and Google's public headless docs (`docs/cli/headless.md`) were read on the same day. **No hook payload has been seen live, no headless turn has run, and no signed-in session has run.**

**What was built.** Three commits, `c5de08bb`, `dc68b6d0` and `9b24d011`, then this record. Each behaviour has a test that failed first.

1. `c5de08bb`, hooks. `agents/antigravity/hooks.ts` merges one hook, `puddle-lifecycle`, into `<config_dir>/home/.gemini/config/hooks.json`, the global customisation root in the account's own home, at account creation, at boot and before each launch. `SessionStart` sends `session_start` with the payload's exact `conversationId` and `cwd`, `PreInvocation` sends working and `Stop` sends waiting for input. The helper, `puddle-signal.mjs`, is a provider runtime asset, so each owner runs its own pinned copy through the V1 dispatcher, with its digest and exact Node recorded. A launch reports full native sync only for agy 1.5.30 or newer with the three handlers in place and on (`launch.ts`), and fallback otherwise. Under full sync the daemon's live snapshot capture stands aside (`sessions/service.ts`, `sessions/session-refs.ts`). Programme asks now also need the adapter's `scriptedTurns` (`runtime/controller/programme-turns.ts`, the legacy `scriptRuntime`), so full native sync alone never opens puddlang or huddle asks. The deterministic fake agy (`test/helpers/agents/fake-agy.ts`) reads the installed hooks.json and runs each handler as agy does, through `cmd.exe /c` on Windows and `/bin/sh -c` elsewhere, with stdin shaped like the docs' example. Failing first: `hooks.test.ts` could not import its module. With the adapter's wiring (`index.ts`, `launch.ts`, `login.ts`) stashed, the lifecycle and launch tests failed 13 times and passed 7. `snapshot-launch.test.ts` failed once ("expected vi.fn() to not be called at all, but actually been called 1 times") and passed 7. `scripted-providers.test.ts` failed twice ("expected a refusal" and a `TypeError` where an `ApiError` was expected) and passed 2. Then all passed.
2. `dc68b6d0`, headless. `agents/antigravity/headless.ts` runs `agy --output-format stream-json --disable-slash-commands [--conversation <ref>] [--model, --effort, --dangerously-skip-permissions as a launch passes them] [--json-schema <schema>] -p <prompt>` per ask, from 1.5.30. The conversation is bound from the `init` event. Only `agent_response` steps of that conversation are shown, so a subagent's are not. Only a `result` with status `SUCCESS` completes a turn, and the shared control also needs exit 0. A prompt the command line cannot carry is refused before anything runs. Only a programme asks a headless session, so `create` now refuses headless mode for any agent without `scriptedTurns`, and the puddlang context lists no headless mode for it. Every other agent with headless turns has that flag, so nothing changes for them. Failing first: `headless.test.ts` could not import its module, and `unsupported.test.ts` failed with "expected undefined to be defined". With the core gate and the context change stashed, the adapter wired, it failed twice ("expected 'headless_mode_unavailable' to be 'agent_mode'", and the context listed a headless mode). Then 36 passed.
3. `9b24d011`, two tests that pin the brief's first bind: a natively synchronised placement whose hook never fired takes its one new conversation from the launch snapshot at Resume, and an ambiguous one is refused. Both passed on the existing code, so they guard rather than add behaviour.

**Own review** against the brief's angles (a) to (l), before handing over. Nothing here has had an independent review yet.

- (a) Puddle writes only `<config_dir>/home/.gemini/config/hooks.json`, the helper and the dispatcher in `<config_dir>`, and each owner's private helper copy. Each folder on the way is created private or accepted only as a real folder, never a link, and a linked or non-plain hooks.json is refused. A test checks that the project folder and its `.agents/` stay untouched, and that only the expected files appear in the account.
- (b) Every key, hook, group and handler the owner wrote is kept, Puddle's own hook included with his handlers and his `enabled` switch. A handler is Puddle's only when it runs Puddle's managed helper. A file Puddle cannot read as a JSON object of at most 1 MiB is never written. Installing twice changes nothing.
- (c) The account's dispatcher runs the owner's pinned helper on the pinned Node whenever the owner names them, and fails rather than fall back. The lifecycle test replaces the account helper with a marker writer whose marker never appears. A legacy owner (migration fixtures only) names no pinned copy and runs the account helper, as every adapter's V1 hooks do there. No released owner runs Antigravity without K24, since K23 and K24 ship together.
- (d) Catalogue recency is never used: the snapshot adopts only one new id named for this worktree, and only for a session without a ref. Only `SessionStart` names a conversation. `PreInvocation` and `Stop` carry no ref. An event whose `rootConversationId` names another conversation is ignored (tested), but that field comes from the public docs and is absent from the 1.5.30 example (Decision 8).
- (e) Below 1.5.30, with the hook missing, off or unreadable, the launch reports lifecycle unavailable. A version check that fails refuses the launch, as in K23.
- (f) The helper always prints `{}` and exits 0, within 4 seconds, its report waits at most 1.5 seconds, and each handler has a 5-second timeout. Agy fails these events open. Tested: an owner's failing handler beside Puddle's, an unreachable signal address (exit 0 in under 5 seconds), and a missing pinned helper (a non-zero exit, not a timeout). It still costs a process per model call (Decision 5).
- (g) Tested: exit 0 without a result, a `SUCCESS` result followed by exit 3, and a non-success result with exit 0 all fail. A result naming another conversation fails.
- (h) The helper reads at most 1 MiB of stdin and accepts an id of 8 to 128 letters, digits, `_` or `-`, and a `cwd` of at most 4,096 characters. hooks.json is read up to 1 MiB. Headless lines, events and replies are bounded by the shared control, and an error shows at most 1,000 characters.
- (i) On Windows the command is the managed form every shell-only agent uses: Node runs the dispatcher, plain or through the encoded System32 PowerShell form, with no `/bin/sh`. The Windows runs of the lifecycle test go through `cmd.exe /c`.
- (j) `scriptedTurns` stays absent. Puddlang and huddle spawns refuse the agent, programme asks refuse it by name with 409 `scripted_turns_unavailable` even under full sync (tested), the context lists no mode, and a headless session cannot be opened.
- (k), (l) The runs below are as they ran, and the record says no live payload has been seen.

**Found during this review.**

- The first headless plan read the stream as flat records keyed by `type`. The docs nest each event under `event` with `step_update` and `result` objects. The driver was written to the docs' shape, and the tests use it.
- The brief keeps K23's snapshot discovery "for the first bind when the hook has not fired yet". The live capture stands aside under full sync (Decision 10). Resume recovery still uses the snapshot whatever the native sync says, and `9b24d011` pins that.
- `--disable-slash-commands` was added after reading the help, so a programme prompt that starts with `/` stays a prompt.
- The phase-7 script's hook checks had split K23's keyring note from its paragraph. Moved back in `dc68b6d0`.

**Decisions** the owner can overrule. Decisions 5, 8, 9 and 10 changed with the review fixes below.

1. Puddle's hook is `puddle-lifecycle` in the account's hooks.json. The helper and dispatcher sit in the config dir, outside anything agy reads, beside the moved home.
2. The owner's `enabled: false` on Puddle's hook is kept, and the session then runs with fallback sync.
3. Puddle rewrites hooks.json, as two-space JSON, only when its content changes, which drops the owner's own layout. An owner's edit saved in the same moment as Puddle's write can be lost: the write replaces the file atomically, with no lock.
4. A handler timeout of 5 seconds, a helper deadline of 4 seconds and a report timeout of 1.5 seconds.
5. `PreInvocation`, before every model call, gives working. It is the only event that says work resumed, and the screen detector stops once a status signal arrives. It costs a hook process on the agent's critical path per model call. On this machine the Windows plain command form (`cmd`, the Node dispatcher, the Node helper) cost about half a second: the same process chain timed 490 to 533 ms in six runs. With a Node path holding a space the encoded form took 1,177 ms for one `Stop` hook in the test. POSIX runs `sh`, the shell dispatcher and one Node.
6. `PreToolUse` and `PostToolUse` are not used: the docs give them no meaning of waiting for approval.
7. `SessionStart` always sends source `startup`. The independent owner follows any new id. The legacy owner binds only a first id, so a clear there does not rebind.
8. A subagent is told apart only by `rootConversationId`. If agy sends a subagent's `SessionStart` without it, the session moves to the subagent's conversation.
9. Native sync is decided at each launch. A hook removed during a session leaves it reported full until its next launch.
10. Under full sync the live capture stands aside, so the owner's lifecycle journal is the one live writer of a placement's conversation. A capture and a hook naming different ids in one segment would stop reconciliation ("Native conversation changed without a segment boundary"). A session whose hook never fires has no ref until Resume recovers it from the snapshot.
11. Programme asks need `scriptedTurns` as well as full native sync, for every agent.
12. Puddlang stays refused. An interactive ask needs an exact ask-to-reply correlation through native hooks, and Antigravity's `Stop` names no reply, only a transcript path. Headless turns meet the headless rules on paper, but none has run.
13. Headless turns pass the prompt as the last argument, refuse one over 100,000 bytes in an argument on POSIX or over 30,000 characters of the quoted Windows command line, and leave `--print-timeout` at its default. A tool approval agy soft-denies still completes the turn, since its notice goes only to stderr.
14. Opening a headless session needs `scriptedTurns`, and the puddlang context lists headless only with it.
15. Headless turns need agy 1.5.30 or newer, refused with an `AgentLaunchError` naming the installed version.

**Runs.** "A test that imports a changed module" means a test file importing it directly, as in K23. Test helpers are not run on their own.

- Windows, `c5de08bb`: `pnpm lint` exit 0 (2m37s, windowsHide 101 test calls in 51 files, gate lists daemon 460, cli 73, connector 11, cli e2e 4, tokens pass). `pnpm typecheck` exit 0 (1m42s) on the same code before its last comment edits. 30 gate files that import a changed module, in six batches of five: 71 passed and 1 skipped, then 24, 54, 128, 59 and 33. So 369 passed and 1 skipped (the POSIX-only git identity case).
- Windows, `dc68b6d0`: `pnpm typecheck` exit 0 (1m45s) and `pnpm lint` exit 0 (2m42s, gate lists daemon 461). 25 gate files in five batches: 94 passed and 1 skipped, then 41, 113, 77 and 41. So 366 passed and 1 skipped.
- Windows, `9b24d011`: `runtime/controller/session-refs.test.ts`, 23 passed.
- Linux, `c5de08bb`: typecheck exit 0 and lint exit 0. 47 daemon files, the 30 above plus 17 off the Windows gate list, in five batches: 92 passed and 2 skipped, then 57, 177, 107 and 33. So 466 passed and 2 skipped (two Windows-only isolation cases).
- Linux, `dc68b6d0`: typecheck and lint exit 0. 30 daemon files in three batches: 129 passed and 2 skipped, then 179 and 108. So 416 passed and 2 skipped.
- Linux, `9b24d011`: `runtime/controller/session-refs.test.ts`, 23 passed.
- With this record in place: `pnpm lint` exit 0 on Windows (2m47s, gate lists daemon 461) and lint exit 0 on Linux.
- No test file failed on a time limit. The Windows lifecycle test took about 31 seconds, its slowest case 7.2 seconds.
- No shared, web or CLI file changed, so those packages were not rerun, and the posix-invariance snapshot is untouched.
- The real binary ran only for `--help`, as above. The tests use the fake agy and fake headless records.

**Not tested.**

- No live hook payload has been seen. That agy 1.5.30 reads hooks.json in the moved home, that hooks inherit agy's environment (the helper needs Puddle's signal address and pinned helper variables), and the payload fields come from `hooks.md` alone.
- No signed-in Antigravity session has run, so `SessionStart` after `/clear` or an in-agent resume, whether `SessionStart` fires when Puddle resumes with `--conversation`, and `rootConversationId` on a subagent's events were not seen.
- Hook latency was measured only with test processes on this machine, not with a real agy.
- No headless turn has run. The `init`, `step_update` and `result` shapes, `-p` taking a prompt that starts with `-`, `--json-schema` with a JSON string, `--conversation` with an unknown id, and the soft-denied approval come from the docs or were not tried. Headless turns cannot be reached in Puddle until Antigravity has puddlang control.
- A headless turn also fires the account's hooks. Their `session_start` and status signals beside the structured binding were not tried.
- Antigravity's own app, IDE and plugins writing to the same hooks.json were not tried.
- agy was not run on macOS or Linux, so the POSIX hook command (`sh -c`, the shell dispatcher) ran only against the fake.

### K24 review fixes

An independent review of K24 (`c5de08bb` to `f11bc2f4`) reported six findings. On 2026-12-13 each was checked against the code. All six hold and none was rejected, so no deviation was recorded. Finding 3 is fixed in part, as it says below. Each fix is a new commit on `f11bc2f4`, with a test that failed before it wherever the behaviour can be tested. Nothing was rewritten.

**Findings.**

1. (medium) One agy process can run more than one top-level conversation (the bundled conversations skill starts one, and a subagent may name no root), and each fires Puddle's hook with this launch's signal address. Another conversation's `SessionStart` rebound the session, and its `PreInvocation` and `Stop` drove the status. Real. Fixed in `c99875e0`. The pinned helper keeps the runtime's record in `antigravity-conversation.json` in the owner's private `hook-state/` folder (`PUDDLE_AGENT_TURN_STATE_DIR`): the bound conversation, and the one whose turn runs. `PreInvocation` and `Stop` of any other conversation are dropped. Another conversation's `SessionStart` rebinds only while no turn runs, which is how a clear or an in-agent resume looks, and is dropped mid-turn. A resumed launch seeds the record with its conversation, and a launch whose seed cannot be written runs without its hooks. The record is replaced whole by a rename, retried briefly where Windows refuses to replace a file another hook is reading. Failing first on Linux: 2 failed and 8 passed in the lifecycle test ("expected [ …(2) ] to deeply equal [ Array(1) ]" and "expected 'running' to be 'starting'"). Then 51 passed on Linux (lifecycle, launch, hooks) and 83 on Windows (with headless). The two launch tests for the seed were written after the fix and passed at once.
2. (medium) Full native sync was decided from the hook file alone, and the live snapshot capture then stood aside for good, so a hook that never fired left the placement without a ref for the whole session. Real. Fixed in `a84bcda0`. The capture is now a delayed fallback. While a natively synchronised session's launch window is open nothing captures (`SessionRefs.inLaunchWindow`), and the window looks only at its last step, once 10 seconds have passed with no ref. After that, typed lines and status changes capture as they do for a fallback session while the ref is empty. Failing first on Linux: 3 failed and 32 passed in 2 files (the ref stayed null after the window and after a typed line, and `inLaunchWindow` did not exist). With the window guard switched off for one run (restored before the commit), the test of a typed line inside the window failed. Then 35 passed.
3. (medium) Each hook ran `cmd`, the Node dispatcher and a second Node for the helper and its report, on the agent's critical path before every model call. Real. Fixed in part in `cbe56877`. On Windows Antigravity's handlers now name their own dispatcher, `puddle-agy-hooks-v1.mjs`. It selects exactly as V1 does, failing rather than falling back, and allows only Antigravity's helper. When the Node running it is the pinned Node (the same file once links are resolved, compared without case on Windows), it imports the helper with the argv a direct start gives, so one Node starts instead of two. Any other Node is spawned as V1 does. POSIX keeps V1's `/bin/sh` line, which already starts one Node, and a test checks that line is unchanged. The encoded PowerShell form stays for a Node or account path that is not plain (Decision 4 below). Failing first on Linux: 6 failed and 13 passed in the hooks test (the dispatcher did not exist). With the in-process branch switched off for one run (restored), the two process checks failed. Then 89 passed on Windows and Linux (hooks, lifecycle, launch, headless). Timings are under "Runs".
4. (low) The hook stayed installed for every agy version, so on 1.5.28 and 1.5.29 it bound conversations and drove status while the session reported fallback and the snapshot capture also ran. Real. Fixed in `e2531f42`. Only a launch that verified the hooks sets `PUDDLE_ANTIGRAVITY_HOOKS` to its own signal nonce, and the helper sends nothing without that match. An older agy, a headless turn and an agy that inherited another launch's value report nothing. Failing first on Linux: 5 failed and 31 passed (launch and lifecycle). Then 79 passed on Linux and Windows (lifecycle, launch, hooks, headless).
5. (low) The CHANGELOG said a removed hook keeps fallback, but Puddle puts a deleted hook back before the next launch. Real. Fixed in `e2531f42`. The line now names `"enabled": false`, an older agy and an unreadable `hooks.json`, and says a deleted hook is put back. Documentation only, so no failing test.
6. (low) Two assertions could not fail: the hooks test checked a project folder nothing was given, and the lifecycle test's marker helper used `require` in an `.mjs` file, so it could never have written its marker. Real. Fixed in `9a6e9632`. The hooks test drops its unused folder, the lifecycle test checks that its own workspace stays empty after the hooks ran, and the marker helper is an ES module. With the dispatcher made to fall back to the account helper for one run (restored), the marker check failed with "expected true to be false". Then 20 passed on Windows and Linux (lifecycle, hooks).

Existing tests whose expectations changed with the behaviour, none weakened: in `sessions/snapshot-launch.test.ts` the K24 case that expected no capture at all under full sync became four cases (nothing during the window, a capture at its end, a capture after a typed line once it has passed, nothing once a hook named the conversation). `hooks.test.ts` expects Antigravity's dispatcher instead of V1's two files on Windows. The old-version lifecycle case now expects its hooks to report nothing.

**Corrections to the K24 record.** These no longer hold as written above.

- Decision 5: on Windows a hook now starts `cmd` and one Node. The measured times are under "Runs" below.
- Decision 8: a subagent's events without `rootConversationId` drive nothing while the parent's turn runs, and its `SessionStart` is dropped then. One that starts while no turn runs still takes the session.
- Decision 9: only the hook of a launch that verified it reports. A hook removed during a session still leaves it reported full until its next launch.
- Decision 10: the live capture no longer stands aside for the whole session (Decision 5 below).
- Own review (a) and (c) cited the two checks of finding 6, which could not fail then. (f) and (i) describe V1's Windows chain, now replaced by Antigravity's dispatcher.

**Decisions** the owner can overrule.

1. The helper's record lives in the owner's private `hook-state/` folder, never in the account. A conversation's turn runs from its `PreInvocation` to its `Stop`. Before any `SessionStart`, the conversation at work counts as bound for status.
2. A conversation agy starts while no turn runs cannot be told apart from `/clear`, so it takes the session. If agy did not fire `SessionStart` on `/clear`, the new conversation's status would be dropped until the next launch. The docs say it fires once per new conversation.
3. A resumed launch whose record cannot be seeded runs with fallback sync, as a hook that cannot be checked does.
4. The encoded PowerShell form stays on Windows for a Node or account path that is not plain, for example one holding a space. How agy hands `cmd /c` its command has not been seen: if it quotes the way Go's argument escaping does, a quoted form would break, and the encoded form needs no quotes. An installed Puddle names `<home>\bin\current\bin\node.exe`, which is plain unless the user folder's name is not, so the owner's machine uses the plain form.
5. The delayed capture: a natively synchronised session's launch window looks only at its end, 10 seconds after the launch. Typed lines and status changes during the window wait for it, and capture afterwards while the ref is empty. A known risk remains: if the owner loses the first `SessionStart` (a report waits at most 1.5 seconds), the capture binds that conversation, and a later hook names another one in the same segment, the reconciler refuses that event ("Native conversation changed without a segment boundary"), and the runtime's later events are not committed.
6. Windows accounts set up by K24 before these fixes keep V1's two dispatcher files in their config dir. Nothing names them now, and they are not removed.

**Runs.**

- Windows at `a84bcda0`: `pnpm typecheck` exit 0 and `pnpm lint` exit 0 (windowsHide 101 test calls in 51 files, gate lists daemon 461, cli 73, connector 11, cli e2e 4, tokens pass).
- Windows tests, one command at a time. At `9a6e9632` lifecycle and hooks: 20 passed. At `e2531f42` lifecycle, launch, hooks and headless: 79 passed. At `c99875e0` the same four: 83 passed. At `cbe56877` the same four: 89 passed. At `a84bcda0`: nine session files (both session-refs tests, snapshot-launch, snapshot-capture, native-creation, native-background, pre-launch, unstarted-resume, session-service), 136 passed and 2 skipped (the existing POSIX-only cases in `session-service`). Seven more importers of `sessions/service.ts` (owner-input, exit-notices, notification-limit, runtime-provider, launch-options, launch-options-fallback, switch-watch): 58 passed. The other Antigravity and agent files (conversations, isolation, login, unsupported, windows-recognition, agent-capabilities, launcher, scripted-providers): 81 passed and 8 skipped (existing platform skips). The eight other gate files that import `sessions/service.ts`: 162 passed.
- Linux: typecheck and lint exit 0 at `a84bcda0`. The same files, plus the three importers of `sessions/service.ts` off the Windows gate list (`http/session-prompt-answer-route`, `http/session-transcript-route`, `http/session-transcript-subagent`): the four Antigravity files 89 passed at `cbe56877`, then at `a84bcda0` 138, 58, 87 with 2 skipped, and 187.
- Hook timing (finding 3), Windows, with a temporary test that was not committed: `cmd.exe /c` started the command as the fake agy does, in the account folder, with a `PreInvocation` payload, a local signal server answering 204 and the pinned helper. Three warm-up runs, then the median of ten. Plain form (Node hard-linked into a temporary folder whose path is plain): V1 581 ms (542 to 628), Antigravity's dispatcher 417 ms (370 to 460). Encoded form (Node in `C:\Program Files`): V1 1,110 ms (1,062 to 1,168), Antigravity's dispatcher 955 ms (874 to 988). On the same machine a bare Node start took a median of 204 ms and one with a `fetch` to a local server 299 ms, so most of what remains is one Node start and its report.
- No shared, web or CLI file changed, so those were not rerun, and no wire shape changed. No test file was added, so the Windows gate list is unchanged. The posix-invariance snapshot is untouched.
- The real agy did not run. The tests use the fake agy.
- After the last check `wsl-leak-clean2.sh 300` asked nothing to stop and found no node process in WSL. On Windows no node, PowerShell, cmd, conhost or Puddle helper process naming these runs' temporary folders was left, and no temporary folder of theirs remained.

**Not tested.**

- No live hook payload has been seen still: that agy fires `SessionStart` on `/clear`, that a conversation the conversations skill starts fires the hooks with this launch's environment, and whether `SessionStart` comes at the launch or at the first prompt.
- Hook timing was measured with test processes only. Whether agy's `cmd /c` runs the encoded form as the fake runs it was not seen.
- Antigravity's dispatcher ran only in tests on Windows and Linux, never under a real agy.
- The known risk of Decision 5 was not reproduced: it needs a lost report.
- A Windows account set up before these fixes was not upgraded by hand.

### K25: Codex sessions resume, and resume with the permissions Puddle shows

**What was seen** (2026-12-13, Windows, Puddle 0.5.13 at `3d96cb21`, Codex CLI 0.177.4, the owner's ChatGPT subscription, recorded first in PROGRESS.md).

1. Sign-in worked in Puddle's login terminal. Codex keeps it in `auth.json` in the account folder (`CODEX_HOME`), and `codex doctor` reported file storage. The login TUI ran with Puddle's home (`~\.puddle`) as its working folder.
2. Right after sign-in Codex showed a sandbox setup prompt: "1. Set up default sandbox (requires Administrator permissions)", "2. Use non-admin sandbox (higher risk if prompt injected)", "3. Quit". Quit ended the login, and the account showed signed in. In the source the prompt shows at startup only when a trust decision was made in that startup (`should_prompt_windows_sandbox_nux_at_startup = trust_decision_was_made`, `tui/src/lib.rs`, Windows only).
3. A session with skip-permissions on started fine: Codex's folder-trust prompt, then the header "permissions: YOLO mode", Puddle's launch text delivered and answered, status running then waiting_input, `native_sync` full, `agent_session_ref` equal to the rollout id and `agent_title` from Codex's thread name. The session's `osc_title` first held `codex.exe`'s full path until Codex named the thread.
4. Bug A. Kill then Resume failed at once: "Error: Permission overrides are not supported when resuming a remote task." Puddle passed `--dangerously-bypass-approvals-and-sandbox` to `resume`, and the lifecycle bridge adds `--remote ws://…`. Not Windows-specific.
5. Bug B, a safety bug. With the profile gate and the account opt-in off, Resume omitted the flag and Puddle showed "Permission prompts enabled: skip-permissions no longer permitted; continuing with prompts on". Codex's `/status` then showed "Permissions: Full Access" and the header said YOLO mode.
6. Continuity held: the resumed Codex showed the whole earlier conversation and answered a question about its previous reply correctly.

**Why** (Codex source read through `gh api` on 2026-12-13 at `rust-v0.147.0`, `0.153.4`, `0.154.0` and `0.177.4`, cited by file in `agents/codex/permissions.ts`).

- From 0.154.0 a `--remote` TUI refuses any explicit permission override on a resume or fork (`tui/src/app/startup.rs`, the Resume and Fork arms, and `lib.rs` for `--approve-for-me`). It also strips approval, reviewer, sandbox and named permissions from its own `thread/resume` (`app_server_session.rs`), so the app-server restores the permissions the thread saved. At 0.147.0 and 0.153.4 the refusal is absent and `thread/resume` always carried the TUI's resolved approval and sandbox. That is bug A, and with the flag simply left out it is bug B.
- What counts as an override is `has_explicit_resume_permission_override` (`app/config_persistence.rs`) over `ResumePermissions::from_overrides`: approval policy, approvals reviewer, sandbox mode, permission profile, default permissions, extra writable roots, and the `-c` keys `approval_policy`, `approvals_reviewer`, `default_permissions`, `sandbox_mode`, `sandbox_workspace_write`, `permissions` and `network`. Their flags are the bypass flag (alias `--yolo`), `--approve-for-me` (alias `--not-so-yolo`), `-s/--sandbox`, `-a/--ask-for-approval` and `--add-dir`. The in-TUI resume picker is refused the same way while the TUI holds such an override (`reject_remote_resume_permission_override`).
- The exact mechanism is in the app-server protocol (`app-server-protocol/src/protocol/v2/thread.rs`, the same fields at 0.154.0): `ThreadStartParams`, `ThreadResumeParams` and `ThreadForkParams` carry `approvalPolicy` (`never`) and `sandbox` (`danger-full-access`). The server applies explicit values over the saved ones on a resume or fork (`thread_processor.rs`), and each reply carries the thread's `approvalPolicy` and `sandbox`, which the TUI adopts for its later turns. A resume of a thread already loaded keeps its settings and a prediction fork refuses overrides, so a reply can differ from the request.
- No request returns or restores the account's own default for an existing thread: `config/read` returns configured layers only, and the default is resolved from trust, platform and requirements. So a downgrade cannot be put right on 0.154+.
- Headless `codex exec resume` has no remote refusal. The bypass flag is a global exec argument, sent as approvals never with full access. Without it, exec resume at 0.177.4 sends approval and sandbox only when set explicitly, so the thread keeps its saved settings. At 0.147.0, 0.153.4 and 0.154.0 it still sent the account's resolved approval and sandbox. The `--no-daemon` fallback (0.164+) is the embedded app-server and accepts the flag.
- I ran the real `codex.exe` 0.177.4 only as `--version` and `--help`, with `USERPROFILE`, `HOME`, `CODEX_HOME`, `APPDATA`, `LOCALAPPDATA`, `TEMP` and `TMP` all set to one fresh empty scratch folder, stdin closed and a hidden window. Both exited 0 and wrote nothing to the folder, which was then deleted. The help lists `-s/--sandbox`, `-a/--ask-for-approval`, `--add-dir`, `--approve-for-me`, the bypass flag, `-C/--cd`, `-p/--profile`, `--remote` and `--no-daemon`. Hidden aliases such as `--yolo` are not printed.

**What was built.** Three commits, then this record. Each behaviour has a test that failed first. No wire shape changed, so the protocol stays as it was.

1. `fd838aa1`, the title rule (item 6 of the brief). The main PTY remembers the file its ConPTY lifecycle resolved and started (`PtyManager.programFor`), and on Windows a runtime owner drops a title equal to that path, compared without case, slash direction, surrounding quotes or a `\\?\` prefix (`pty/windows-console.ts` `isLaunchedProgramTitle`, `runtime/state/titles.ts`). It is agent-agnostic and lives with the terminal title code. Every other title, and every title on Linux and macOS, is kept.
2. `5f715e67`, the login (items 4 and 5). The Codex login terminal runs in K22's `loginFolder`, `<config_dir>/puddle-login`, with no extra variable (`agents/codex/login.ts`). K21's login watch reads `auth.json` in `CODEX_HOME`, which the folder does not change. On Windows only, the login hint adds that Codex may ask to set up its sandbox after sign-in, that the default option needs Administrator and shows a Windows permission prompt on the host, and that Quit finishes the sign-in. Puddle never answers the prompt and never runs `codex sandbox setup`.
3. `1340cb73`, the permissions (items 1 to 3). On Codex 0.154+ the lifecycle bridge strips every counted override from each remote launch (`withoutRemotePermissionArgs`, keeping `-C`, `-p`, option values and anything after `--`). With skip on, the proxy sets `approvalPolicy: "never"` and `sandbox: "danger-full-access"` on each top-level `thread/start`, `thread/resume` and `thread/fork`, dropping the experimental `permissions` field that cannot be combined with `sandbox`, and keeps a batched frame batched. It checks each resume and fork reply, and a skip-on start reply. Skip on needs approvals never with a `dangerFullAccess` or `externalSandbox` sandbox. Skip off needs neither. A reply that differs reaches the TUI as a JSON-RPC error (-32600) saying why, the proxy sends `thread/unsubscribe` for that thread, and no `session_start` is recorded. The fork viewer no longer passes the flag: its replayed `resume` goes through the proxy like any other. A new optional adapter hook, `promptsRestoreRefusal`, lets SessionService refuse a resume of a saved conversation that would turn skip-permissions off, with 409 `skip_downgrade_unsupported` and the adapter's reason, inside `prepareLaunch`, before anything is stopped, written or launched. Codex refuses from 0.154 and when `codex --version` cannot be read. A gate that closes after that check while the resume runs is refused in `resumeSpawn` too. Below 0.154 nothing changes, so the notice "continuing with prompts on" stays true there.

Failing first, all on Windows before the code existed: the bridge test failed 9 of 15 cases, on assertions such as the bypass flag still in the remote arguments and a TypeError from the fork viewer's old signature, the permissions unit test and the login test failed to import their modules, the downgrade test failed 2 of 3 (the resume resolved instead of rejecting, and the hook was never asked), and the title and seam tests failed 3 cases (`programFor` missing, the path title still reported).

**Own review** against the brief's angles, before handing over. Nothing here has had an independent review yet.

- (a) On 0.154+ no remote launch keeps a counted flag or `-c` key, in any of the separate, `=` or attached forms. Fresh launches lose them too, so `/resume` and `/fork` inside Codex are not refused. The fork viewer passes none. The `--no-daemon` fallback and headless keep the flag, which their paths accept.
- (b) Skip on: every thread request carries the permissions and every resume, fork and start reply is checked. Skip off: the server keeps the thread's saved settings, and a reply with approvals never or full access is refused. A downgrade on 0.154+ is refused before anything is written. An upgrade back to skip resumes with the permissions set on the request. A native resume or fork inside Codex goes through the same proxy. A daemon restart does not relaunch a runtime owner, and the next launch is checked again.
- (c) The mechanism and every refusal are cited by file in `permissions.ts`, at the tags read.
- (d) Below 0.154, or with an unreadable version, the bridge passes the flag and forwards requests unchanged (tested at 0.153.4).
- (e) The login watch reads `CODEX_HOME`, which the folder does not change. K22's folder checks are shared with Gemini CLI and Antigravity.
- (f) Nothing in Puddle answers the sandbox prompt or runs `codex sandbox setup`. The hint only describes it.
- (g) The title rule is in `pty/` and `runtime/state/`, used only when the platform is win32.
- (h) No credential, `auth.json`, owner `.codex` or test account folder was opened. The real binary ran only as above.
- (i), (j) The runs are below as they ran, and no signed-in Codex has run the fix.

**Review fixes.** The independent review's three findings are under "K25 review fixes" below. Decision 4 here is brought up to date with them.

**Deviations** (2026-12-13, against the brief).

- The brief's item 1 names resume and fork. On 0.154+ the overrides are stripped from every remote launch, fresh ones included, because the TUI refuses its own resume picker while it holds an override. The thread's permissions are then set on the app-server request instead.
- Item 2 asks for the account's ordinary default after a downgrade. 0.177.4 has no request that restores it on an existing thread, so the brief's fallback applies: the resume is refused with a plain message, on 0.154+.
- The context says the refusal is absent at 0.147.0. It first appears at 0.154.0 (absent at 0.153.4), and that is the version the bridge checks.
- At `3d96cb21` the runtime owner already dropped a backslashed absolute `.exe` title (`isConsoleHostTitle`), so the observed `codex.exe` title must have had another spelling, such as forward slashes, quotes or a `\\?\` prefix. Which one is not known. The new rule covers those spellings.

**Decisions** the owner can overrule.

1. On 0.154+ the overrides are stripped from every remote launch, fresh ones included (see Deviations).
2. Permissions are written on the app-server request only when skip is on. With skip off nothing is sent, so a resume keeps the thread's saved settings and a fresh start takes the account's default.
3. The skip-on check refuses any start, resume or fork reply without approvals never and a full-access or external sandbox. An `externalSandbox` reply counts as full access.
4. The skip-off check refuses a resume or fork reply with approvals never or a full-access sandbox. Known false positive: an account whose own Codex configuration makes approvals never or full access its default has its skip-off resumes refused. The check is not symmetric: a fresh skip-off `thread/start` is not checked, since it takes the account's own default, so such an account can start skip-off sessions that later cannot be resumed through Puddle. The same refusal meets every placement whose stored skip-permissions is off over a conversation that ran without prompts, such as a placement the catalogue made for a conversation a skip-on session ran, or one the owner ran with `--yolo` in Codex. A session's skip-permissions is fixed when it is created, so the message (since the K25 review) never suggests the gate or the opt-in. It says to open the conversation with `/resume` in a session that has skip-permissions on, whose request carries Full Access and whose native switch carries skip on to the placement, or directly in Codex. Not built: an explicit, reviewed way to resume a skip-off placement with skip on when the gate and the opt-in permit. Say if such chats should stay usable from their own placement.
5. A downgrade is refused on Codex 0.154+, and when the version cannot be read, for every mode: interactive with the bridge, the `--no-daemon` fallback (whose embedded server would apply the account's settings) and headless (whose exec resume sent the account's sandbox through 0.154.0). The daemon decides before it knows whether the bridge will start. A resume that starts a new conversation (a restart, or a headless session without a ref) is not refused. The alternative, resuming with an explicit Read Only or workspace-write sandbox, would not be the account's own default, so it was not built.
6. A gate that closes between the check and the launch refuses the resume, including a migration after its source stopped. The session then stays stopped until it is resumed again.
7. With an unreadable version and skip on, the bridge passes the flag as before, so a Codex 0.154+ would refuse the resume itself with its own message in the terminal.
8. A refused reply becomes a JSON-RPC error with code -32600 and Puddle unsubscribes the thread. How Codex 0.177.4's TUI shows that error was not seen.
9. Prediction forks (`experimentalPredictionMode`) are neither rewritten nor checked: Codex refuses overrides on them, and they are ephemeral side threads.
10. Option values are skipped only for `-m`, `-p`, `-C`, `--local-provider`, `--remote` and `--remote-auth-token-env` (with their long forms). The 0.177.4 help also lists `--enable`, `--disable`, `--env` and `-i/--image`, which Puddle never passes, so they are not skipped. `-p/--profile` is left alone, since it layers a file Puddle never names.
11. Puddle never answers the Windows sandbox prompt, and the hint names it on Windows only.
12. The title rule applies in the runtime owner only. The legacy owner, used only by migration fixtures, keeps every title as before.

**Runs.** "A test that imports a changed module" means a test file importing it directly, or importing the agent registry, which imports the Codex adapter. The Codex tests and `sessions/session-service.test.ts`, which reach the changed code through helpers, were added.

- Windows, on the whole change before it was split into commits (the code of `1340cb73` but one comment): `pnpm lint` exit 0 (windowsHide 101 test calls in 51 files, gate lists daemon 465, cli 73, connector 11, cli e2e 4, tokens pass) and `pnpm typecheck` exit 0. 99 gate files that import a changed module, in 13 batches one at a time: 146 passed and 7 skipped (16 files, plus the two real-Codex opt-in files `native-switch` and `native-tui`, which are off the gate list and skip without their variable), then 172, 96 with 4 skipped, 112, 74 with 19 skipped, 59, 30, 21 with 1 skipped, 84 with 2 skipped, 202, 149, 63 and 92. A comparison with the Linux list then found one more gate file, `runtime/execution/codex.test.ts`, run alone at `1340cb73`: 1 passed. So 100 gate files, 1,301 tests passed and 33 skipped, every skip an existing platform or opt-in skip.
- Windows, per commit: at `fd838aa1` prettier and eslint on the changed files, `pnpm typecheck` exit 0, and the title, seam, runtime host, ConPTY records and Windows PTY tests, 57 passed and 1 skipped. At `5f715e67` the same checks, the gate list check (daemon 462), and the login, adapter, login folder, login watch, login outcome and accounts route tests, 118 passed. At `1340cb73` `pnpm lint` and `pnpm typecheck` exit 0 and the five Codex and downgrade files, 72 passed.
- Linux, on the same whole change: typecheck and lint exit 0. 107 daemon files, 91 on the Windows gate list and 16 off it (the two opt-in files among them), in six batches: 261 passed and 5 skipped, then 181 with 16 skipped, 188 with 54 skipped, 163 with 3 skipped, 299 and 115. The nine registry importers the Windows list had and this one lacked ran at `1340cb73`: 210 passed. So 112 files and 1,417 tests passed, 4 files and 78 tests skipped (Windows-only cases and the opt-in files).
- Linux, per commit: typecheck exit 0 at each. At `fd838aa1` six title and PTY files, 79 passed and 10 skipped. At `5f715e67` the six login files, 113 passed and 5 skipped. At `1340cb73` lint exit 0 and the five files, 72 passed.
- With this record in place: `pnpm lint` exit 0 on Windows and lint exit 0 on Linux.
- No test file failed on a time limit. The slowest Windows batch, seven session files, took 151 seconds.
- No shared, web or CLI file changed, so those packages were not rerun, and the posix-invariance snapshot is untouched. Four test files joined the Windows daemon gate list, which now holds 465.
- The real Codex ran only as `--version` and `--help`, as above. The tests use the fake `codex` and a fake app-server.

**Not tested.**

- No signed-in Codex has run the fix. That a 0.177.4 resume with skip on opens without the refusal and with Full Access, that `/status` agrees, that `/resume` and `/fork` inside Codex are not refused, and how the TUI shows a refused reply were not seen.
- The 409 refusal of a downgrade was seen only in tests, not in the UI with a real account.
- A Codex between 0.154 and 0.177.4 other than the tags read, and any Codex older than 0.154, did not run. Where exec resume stopped sending the account's sandbox, between 0.154.0 and 0.177.4, was not read.
- An account whose own configuration makes approvals never or full access its default (Decision 4) was not tried.
- The login in `puddle-login` was not run with a real Codex, so Codex's trust question there, the sandbox prompt after it and the login watch noticing the sign-in from the new folder were not seen.
- The spelling of the observed `codex.exe` title is unknown, so the new rule was checked only against the spellings in the test.
- Codex on Linux and macOS did not run.

### K25 review fixes

An independent review of K25 (`fd838aa1` to `5566dbdc`) reported three findings. On 2026-12-14 each was checked against the code. All three hold and none was rejected, so no deviation was recorded. Each fix is a new commit on `5566dbdc`, with a test that failed before it. Nothing was rewritten.

**Findings.**

1. (medium) In the lifecycle bridge's upstream handler, `refused` was set for each pass of `forward`. When a pass refused a reply and then waited for capacity (the signal admission or the forward budget), the receiver flow retried it. The retry started with `refused` false and forwarded the original bytes, so the refused result reached the TUI as well as the release. Real. Fixed in `a3c483a7`: the flag now lives with the inspection, beside `observed`, so a retry rebuilds the body from the replaced list. The new bridge test sends one batched frame with the refused reply and a second thread's start, denies that start's `session_start` admission until the release has gone, then lets it through, for skip on and skip off. It checks that the refused resume reaches the TUI once, as an error with no result, that the release goes once, and that only the second thread is recorded. Failing first on Windows: both cases failed, 2 failed and 15 passed, with "expected { …(3) } to be undefined" (the original result reached the TUI). Then 17 passed on Windows, and 21 on Linux with `native-observation`.
2. (medium) The skip-off refusal told the owner to allow skip-permissions for the account and profile. A session's skip-permissions is fixed when it is created (a session `PATCH` takes only a title), so that advice can never make a skip-off session resume. Real. Fixed in `bf63842c`. The message now says Puddle cannot open the conversation with the prompts back on, and to open it with `/resume` in a session that has skip-permissions on, or directly in Codex. Decision 4 above now says that a fresh skip-off `thread/start` is not checked while a resume is, which placements meet the refusal, and what is not built. The downgrade message keeps its advice, which holds for a real downgrade. Failing first on Windows: the unit test failed 2 and passed 16 (the old text did not say "this session has skip-permissions off" and named the opt-in). Two bridge assertions that matched the old wording then failed, 2 failed and 33 passed in the two Codex files. They now match the new wording and still check the refusal. Then 35 passed on Windows and Linux.
3. (low) The migration dialog said prompts return, but a switch by hand to a Codex 0.154+ account that would turn skip-permissions off is refused with 409 `skip_downgrade_unsupported`, and Move session stayed offered. Real. Fixed in `8856cde7`, with protocol 28.86. `GET /api/agents` marks an agent whose host checks such a switch with `skip_downgrade_check: true`, set when its adapter has `promptsRestoreRefusal`. The migration preflight, asked with `permissions=1`, answers `skip_downgrade_refused` from the same hook that refuses the launch. It reads the opt-in gate again after the hook's await, and answers nothing for an account that is not a switch target. A request without `permissions=1` gets the reply it got before, so a strict older client is safe. For a checked agent the dialog waits for that answer, with an empty line and Move session disabled, then says the switch is refused and keeps Move session disabled. An agent the host does not check, such as Claude Code, keeps K12's prompts warning from the first frame. SPEC §11.4 now says the dialog names which of the two happens. Failing first on Windows: the shared tests failed 3 and passed 46 (the protocol was 28.85 and the new fields were stripped), the daemon route tests failed 6 and passed 6 (no flag on the agent list, no answer in the preflight, `permissions=true` not refused) and the line test failed 3 and passed 8. Then 49, 19 (with the folder-trust route test) and 15 passed.

**Corrections to the K25 record.**

- "What was built" says no wire shape changed. Since `8856cde7` the protocol is 28.86.
- Decision 4 was rewritten in `bf63842c`, as finding 2 says.

**Decisions** the owner can overrule.

1. The flag on the agent list comes from the adapter having the hook, not from the installed version. The answer for one account comes only from the preflight.
2. The preflight answers only a request with `permissions=1`, which the dialog sends only to a 28.86 host.
3. The dialog reads the agent list from the cache (`useAgents({ cached: true })`), so opening it adds no request when the list is held. Until the list is read, any agent on a 28.86 host waits for the preflight.
4. On a 28.86 host the permission line keeps room for two lines, so the dialog never changes height when the answer arrives. The K12 Claude Code case grew from 422 to 442 px for this.
5. Move session is disabled when the switch is refused, rather than offered and then refused by the daemon. The daemon still refuses it, so an older client is no less safe.
6. A preflight that fails leaves the line saying it could not check. Move session then follows the review's own rule, and the daemon still refuses the switch.

**Runs.**

- Windows: at `a3c483a7` prettier and eslint on the changed files and `pnpm typecheck` exit 0. At `8856cde7` `pnpm lint` exit 0 (windowsHide 101 test calls in 51 files, gate lists daemon 466, cli 73, connector 11, cli e2e 4, tokens pass) and `pnpm typecheck` exit 0.
- Windows tests, one command at a time. At `a3c483a7` the bridge permissions test, 17 passed. At `bf63842c` the two Codex permission files, 35 passed. For `8856cde7`: the 12 migration files that import `sessions/service.ts`, 235 passed in 208 s, the slowest batch. The nine `test/http` files that import it or a changed route: 90 passed and 4 skipped, and 5 failed in `session-transcript-route` and `session-transcript-subagent`. Those two are off the gate list and fail here before any changed code runs, for the directory symlink their fixture needs (see K17). Nine more gate importers of `sessions/service.ts` (`ports`, `push-notifications`, `ws-gateway-output`, `exit-notices`, `native-background`, `native-creation`, `unstarted-resume`, `gateway-transcript`, `owner-input`): 89 passed. The 19 Codex gate files (`agents/codex*`, `runtime/execution/codex*`, `runtime/lifecycle/launcher`): 159 passed and 7 skipped. `@puddle/shared`: 679 passed and 17 skipped. Web, not on a gate list: the five files under `test/workspace/sessions/migration`, 53 passed. None needed a second run.
- Linux: at `a3c483a7` the bridge permissions test and `native-observation`, 21 passed. At `bf63842c` the two Codex permission files, 35 passed. At `8856cde7` typecheck and lint exit 0. The 21 migration and `test/http` files, 328 passed and 6 skipped. The nine other gate importers named above with `notification-limit`, `pre-launch` and the two Codex permission files, 149 passed and 1 skipped. The 19 Codex gate files with the two opt-in files, 163 passed and 10 skipped. `@puddle/shared`, 631 passed and 65 skipped. The web migration files, 53 passed.
- Browser, headless in WSL at `8856cde7`: `migration-preflight.mjs` passed (K12 line 442.125 then 442.125 px, refused switch 384.9375 then 384.9375 px), and so did `migration-folder-trust.mjs`. An earlier run of `migration-preflight.mjs` failed at its K12 step, reading prompts where unknown was expected, because the WSL clone's shared `dist` was still 28.85. The Linux typecheck rebuilt it, and the check then passed. The kept checks `perf-dialogs.mjs`, `perf-focus.mjs` and `shutdown.mjs` passed. `perf-popups.mjs` ran last and passed, medians in ms (mount, settle, inner, frames, worst): Settings 77, 106, 157, 16, 33. New agent 35, 102, 0, 17, 17. Layouts 16, 96, 146, 17, 17. Host menu 22, 96, 0, 17, 17.
- The screenshots `migrate-permissions-refused-light.png` and `-dark.png` show the refused line in the warning colour over two lines, with Move session greyed out.
- One test file joined the Windows daemon gate list, which now holds 466. The posix-invariance snapshot is untouched. The real Codex did not run.
- After the browser checks `wsl-leak-clean2.sh 300` asked nothing to stop and found no node process in WSL. On Windows no node, PowerShell, cmd, conhost or Puddle helper process naming these runs' temporary folders or the worktree was left.

**Not tested.**

- No signed-in Codex has run these fixes. The retried refusal was seen only with a denied admission in the test, and how Codex 0.177.4's TUI shows the refusal and the new message was not seen.
- The migration dialog was checked only against the UI preview's fixtures, not against a daemon with two real Codex accounts.
- The four tests of `permissionDowngrade` were written after the code and passed at once.
- An older 28.85 client against a 28.86 host was checked only by the route test (no field without `permissions=1`) and the shared schema tests, not with a built older frontend.

### Whole runs after K23 to K25

In the WSL clone at `2fcaf1a8` (typecheck, lint, build, the whole test run in four parts, then `pnpm test:e2e`): typecheck, lint and build exit 0. 9,718 tests passed and 4 failed in 3 files, all known upstream failures (`web test/ports/forward-link.test.ts`, `daemon test/huddle/authoring/executable.test.ts`, `daemon test/updates/continuity/legacy-transition.test.ts` with 2). `pnpm test:e2e`: 26 passed and 1 failed, the known `e2e/updates/frontend-inspection.test.ts`. No node process was left running. The whole Windows daemon gate list was not run at this tip. Neither Antigravity nor the Codex fixes have run with a signed-in account.

### Real accounts after K25 (2026-12-14)

The same throwaway test home, upgraded in place from 0.5.13 to this build at `f52e19d2` as 0.5.14. Codex CLI 0.177.4 ran on the owner's ChatGPT subscription. Antigravity CLI 1.5.30 was Google's signed release file, with `agy.exe` a hard link beside it on the test PATH. The owner approved about two Codex turns and a few Antigravity turns. Conversation text was test prompts only. The opt-in gate and Codex's skip opt-in were turned on for the Codex checks and off again afterwards.

**Codex (K25), two model turns.**

- Resume of a skip-off placement over a Full Access thread, PASS. Placement `f6803a7d`, whose skip-permissions was already off, launched. The proxy refused the resume reply. Codex printed Puddle's reason and its advice to open the conversation with `/resume` in a skip-on session or in Codex, then `(code -32600)`, and exited. Before K25 this resume failed with Codex's own error.
- A new skip-on session, PASS. Codex showed its no-prompts header, `/status` said Full Access, native sync was full and the agent ref was captured. No folder trust question came. Kill then Resume opened it with no "Permission overrides" error, `/status` still said Full Access, and a recall question was answered right.
- The refusal's advice, PASS. `/resume` of the old conversation inside the skip-on session moved the runtime to `f6803a7d`, which became skip on, with full sync and Full Access.
- Refused before launch, PASS. With Codex's opt-in off, Resume of the skip-on placement answered 409 `skip_downgrade_unsupported` with the adapter's reason. No Codex process started.
- Findings.
  - L1. The K25 title fix does not hold live. The session's title became `codex.exe`'s path again. `extractOscTitle` (`pty/ansi.ts`) cuts a title to 80 characters before `RuntimeTitles` compares it with the launched program and with the console host pattern, and the test's path has 107 characters. Any program path longer than 80 characters gets through. The legacy owner applies the same order. Fixed: `extractFullOscTitle` returns the title before the cut, `RuntimeTitles` runs both Windows checks on it and cuts afterwards. The new case in `test/runtime/state/titles.test.ts`, a 94-character path, failed first on Windows (the cut path came back) and passes after. The legacy owner, which has no Windows title checks, is unchanged.
  - L2. The 409 toast stays about 4.2 s, short for a refusal of about 60 words.

**Antigravity (K23, K24), two model turns.**

- Sign-in, PASS. Adding the account showed the one-sign-in note and no folder field. The login window ran `agy login --no-browser`, which printed a Google address to open and asked for the code. The owner signed in through it, and the account became signed in. The account folder holds `home\.gemini\config\hooks.json` with Puddle's SessionStart, PreInvocation and Stop hooks, Antigravity's cache and an empty session marker. It holds no sign-in file, as fits the Windows credential store.
- First launch. Antigravity asked for a colour scheme (the default was taken), then showed its "Terms of Service & Data Use" screen with a data-use box ticked in advance. The owner answered it. Puddle's launch text was then delivered and answered, and the status became `waiting_input` through the Stop hook.
- Exact conversation, PASS. Native sync was full and the agent ref was set while the first-run question still waited, so SessionStart fires at launch. The ref names the conversation's `antigravity-cli\conversations\<id>.db` and `brain\<id>` in the account's home.
- Kill then Resume, PASS. Kill left no Antigravity process and kept the ref. Resume launched `agy.exe --conversation <ref>`, the screen showed the earlier turn, and a recall question was answered right. Native sync stayed full, and the status became `waiting_input` when the turn ended.
- The owner's own `~\.gemini` still does not exist, `~\.agents` kept its October time, and neither test project gained a `.agents` or `.gemini` folder.
- Findings.
  - L3. The status says `running` while Antigravity waits at its first-run screens, and again after a resume until the first turn ends. The adapter has no screen patterns, and K15's rule that a start with no prompt waits needs turn control, which Antigravity does not offer.
  - L4. Antigravity runs in its own `auto` mode ("edits & safe commands auto-approved"), which it now says is its default. With skip-permissions off it ran `git status` without asking. Puddle passes no `--mode`, so what Puddle shows as prompts on is not what Antigravity does. Which mode skip on and skip off should mean is the owner's choice. Decided 2026-12-15: leave Antigravity in its own mode. Puddle still passes no `--mode`, so skip-permissions off does not mean Antigravity asks before every command.
  - L5. Antigravity sets no terminal title and Puddle reads no title from its store, so the sidebar shows only the session id.
- Not run: headless turns (unreachable, see K24), a second Antigravity account (the one-sign-in rule refuses it), hook timing and a limit.

Teardown: plain `teardown.mjs` stopped the runtime, the daemon and the supervisor, found no process naming the run folder and no scheduled task, and kept the sign-ins. No Codex or Antigravity process and no listener on 7434 or 7453 was left.

### Whole Windows daemon gate run (2026-12-23)

On Windows 11, in the `integration` worktree, the whole daemon gate list (`packages/daemon/test/windows-gate.txt`, 640 files) ran twice, each time in three parts one after another. A part is every third line of the list. The list no longer fits one Windows command line, so it cannot be passed whole.

| Tip | Files | Tests | Time |
| --- | --- | --- | --- |
| `de7a105b` | 639 passed, 1 failed | 7,061 passed, 1 failed, 141 skipped | 29 minutes |
| `a16572c0` | 640 passed | 7,062 passed, 141 skipped | 29 minutes |

The one failure of the first run was `test/history/archive/reconcile.test.ts`, in "when its worker ran out of memory". Run alone it failed 5 of 6 times. The test limited its worker to 64 MiB and then made it hold memory after three chats. The real import no longer fits that limit reliably, so the worker often died before it wrote the chats the list was to reconcile. With 192 MiB the file passed 6 of 6 alone, and `a16572c0` makes that change. No product file changed: production workers run with 256 MiB. The same file was a known flake in the Linux runs, and it has not been run on Linux since the change.

The second run is the first green whole run of this list on this machine. No node process was left running after either run.

Not covered: the daemon test files outside the list, the CLI, web and shared lists, and typecheck, lint and build, none of which were run again at `a16572c0`. The only change since they last ran is one limit and a comment in that test file, which ESLint and Prettier pass.

### Whole Windows daemon gate runs at `cb53ae7b` (2026-12-23)

The list had grown to 644 files. It ran twice more on the same machine, which was slower that day: a part took 15 to 19 minutes against about 10.

| Run | Part 1 | Part 2 | Part 3 |
| --- | --- | --- | --- |
| First | 213 of 214 files. `test/history/continue/memory.test.ts` failed its loop-delay limit once, with a 99.4 ms maximum against 50 ms | 215 of 215 | 214 of 215. One test worker exited with no message |
| Second | 214 of 214 | 215 of 215 | 214 of 215. The same exit |

Neither run is green. `memory.test.ts` then passed 3 of 3 alone, so its failure is taken as load on the machine.

The worker that exited was running `test/history/index/db.test.ts`. A JSON report of the second run shows that seven of its tests passed and four never finished. Run alone the file passed 6 of 6 at first. In a later check it crashed in 10 of 11 runs, and in 1 of 3 after that. What a closer look found, on Windows 11 with Node 24.14.1:

- The test process dies with exit code 0xC0000005, an access violation in native code. Nothing is printed, and Windows records no crash event.
- It happens in a plain `node` process too, with the real history worker pool and no vitest. The process dies after `terminate()` is called on a history worker thread and before that thread's exit event.
- It does not need a held SQLite write or an open database. It needs a thread that has done real history work and is stopped while its heap is partway through a garbage collection marking cycle. A full collection before the thread spins gave 0 crashes in 30 tries, and so did a 300 ms wait.
- The faulting native frame is not named. No debugger was used.
- On Linux with Node 22.23.5 the file passed 10 of 10.

The daemon stops a stuck history worker thread the same way, so a development build on Node 24 on Windows can die like this, with no log line. Release archives carry Node 22.21.1, which has not been tried on Windows, because it is not on this machine. No code was changed. Making the test wait before it stops the thread would hide the fault. The sound product change, history work in a child process, is larger than this evidence calls for yet.

Note, 2026-12-23: the exit came from `db.test.ts` stopping a history worker thread. History workers are now child processes that the daemon kills, so no thread is terminated any more (see "Stopping a history worker (2026-12-23)" in `docs/acceptance/memory-and-history.md`). After that change `db.test.ts` passed 12 of 12 runs alone on Windows, and a plain `node` driver stopped 100 stuck workers with no crash. The whole gate list was not run again.

### Whole Windows daemon gate runs at `3e77e5e4`, `8193b67e` and `0b43c45e` (2026-12-23 to 2026-12-29)

Three more whole runs on the same machine, each in three parts one after another.

| Tip | Files | Tests | Result |
| --- | --- | --- | --- |
| `3e77e5e4` | 646 of 648 passed | Counts not kept | Two failures |
| `8193b67e` | 648 of 649 passed | 7,166 passed, 1 failed, 142 skipped | One failure |
| `0b43c45e` | 650 of 650 passed | 7,179 passed, 142 skipped | Green, 49 minutes |

Each failure showed in one whole run only, and each got a fix at its cause before the next run.

- `test/history/index/builder.test.ts` broke its loop-delay limit at `3e77e5e4`, with a 74.4 ms maximum against 50 ms. Its measured window began with a cold history worker start. See "Cold worker starts kept out of the loop-delay windows (2026-12-28)" in `docs/acceptance/memory-and-history.md`.
- `test/sessions/migration/auto-continue-owner.test.ts` read a switch as `switched` beside its `switch_failed` event at `3e77e5e4`. A failed switch was written in three commits. See "A failed switch recorded in one commit (2026-12-28)" in `docs/acceptance/account-switching.md`.
- `test/runtime/controller/programmes/programme-turns.test.ts` was refused its controller at `8193b67e`, with `EPERM` on the memory ledger's rollback journal. See "The memory ledger's rollback journal and a delete pending name (2026-12-29)" in `docs/acceptance/windows-native.md`.

All three files passed in the run at `0b43c45e`. Typecheck and lint also passed there, on Windows and in the WSL clone.

Not covered: the daemon test files outside the list, the CLI, web and shared lists, the build and the e2e harnesses, none of which were run again at `0b43c45e`. One green run does not show that no rare failure is left. The three above each needed a whole run to appear.

### Whole Windows daemon gate run at `ce242bef` (2026-12-29)

One more whole run on the same machine, in three parts one after another, 51 minutes. The tip holds X52 and X22.

| Tip | Files | Tests | Result |
| --- | --- | --- | --- |
| `ce242bef` | 651 of 652 passed | 7,197 passed, 1 failed, 142 skipped | One failure |

- `test/sessions/migration/auto-continue-owner.test.ts` failed in one case, "records a target that ends at once as a failed switch and keeps the message for one Resume". The case read the attempt as `switched` where it expects `failed`. The file then passed alone three times in a row at the same code, 10 of 10 tests each time. It is the file that failed at `3e77e5e4`, in another case, so the fix of 2026-12-28 did not close every window.
- Cause found (2026-12-29): the record was late, not lost. The case's wait for the target's exit passed before the target was launched, so a swallowed 5 s wait had to cover the whole launch. The case now waits for the target's own owner (`ee95e377`). A separate way to lose the record, an owner record that ends after the two minute window, is fixed in `ea66f5e3`. See "A failed switch recorded late, and one that could be lost (2026-12-29)" in `account-switching.md`. A review of that fix found that a native switch during a maintenance pause could then turn into a late false failure. That is fixed too. See "What a review of that fix found (2026-12-29)" there. An independent check of that second fix found five low points, recorded in tests and docs with no product change, among them one known gap: an exit the daemon can record only after a maintenance release that comes after the window is not reported. See "What an independent check of that fix found (2026-12-29)" there.

Typecheck and lint passed on Windows at this tip. Not covered: the same as for the runs above.

### Whole Windows daemon gate run at `b252df4a` (2026-12-29)

One more whole run on the same machine, in three parts one after another, 30 minutes. The tip also holds X53, X54 and the fixes above for the failed switch record.

| Tip | Files | Tests | Result |
| --- | --- | --- | --- |
| `b252df4a` | 654 of 654 passed | 7,224 passed, 142 skipped | Green |

- `test/sessions/migration/auto-continue-owner.test.ts`, the file that failed at `ce242bef`, passed with the rest.
- The two files added to the list since `ce242bef` passed: `test/agents/claude-code/agent-view.test.ts` and `test/agents/claude-code/agent-view-owners.test.ts`.
- No process of the run and no listener on 7434 or 7453 was left afterwards.

Typecheck and lint passed on Windows at this tip. Not covered: the same as for the runs above. One green run does not show that no rare failure is left: the failure at `ce242bef` showed in one whole run and in none of 32 runs of its case under load.

### Whole Windows daemon gate run and whole Linux run at `2353c4d0` (2026-12-29)

The tip also holds the switch polish batch: the move dialog's command text and hidden secrets, the popup surface that is opaque from its first frame, the failed switch titles and the ledger journal seen with no links.

| System | Files | Tests | Result |
| --- | --- | --- | --- |
| Windows, daemon gate list, three parts | 655 of 655 passed | 7,269 passed, 144 skipped | Green |
| Linux in WSL, whole test run, four parts | 1,413 passed, 6 failed, 42 skipped | 13,678 passed, 8 failed, 438 skipped | No new failing file |
| Linux in WSL, `pnpm test:e2e` | 9 passed, 1 failed, 6 skipped | 29 passed, 1 failed, 8 skipped | No new failing file |

- Windows: 30 minutes, no failure.
- Linux: typecheck, lint and build exit 0. The six failed files are the three known ones (`web test/ports/forward-link.test.ts`, `daemon test/huddle/authoring/executable.test.ts`, `daemon test/updates/continuity/legacy-transition.test.ts`) and three huddle files named as flakes in earlier runs (`operations/dispatcher`, `operations/owner-mailbox`, `operations/two-agents`). The e2e failure is `e2e/updates/frontend-inspection.test.ts`, also seen in earlier runs. The failed tests were not counted per file, and the three huddle files were not run again alone.
- The Linux clone takes the worktree's files by copy, so its own commit id is not the tip's. The copied tree held the tip's new ledger test file and the new overlay keyframes.
- No test process was left on either system. The run left 1,301 test homes and repositories and 581 empty IPC folders in the Linux temporary folder, which were removed afterwards.

Not covered: macOS, the daemon test files outside the Windows gate list, the CLI, web and shared lists and the e2e harnesses on Windows. The last review commit of the batch, `2353c4d0`, has its own tests and these runs behind it and no separate review.

### Real accounts on a long chat with a larger model (2026-12-29)

The same throwaway test home, upgraded in place to this build at `487cf01e` as 0.5.25, on Windows 11 with Claude Code 2.1.303. The owner approved one fake limit and a few turns on the two kept Claude accounts, called a and b here. One new session ran on Opus with default effort in a throwaway project. The earlier real account runs used Haiku and short chats.

The chat was made long on purpose. It read three files of about 67 KB each and one image, was told one word to remember, and kept a task list of four file writes of which it had done two.

**Part A, automatic continue after a fake limit, PASS.**

- Automatic continue was turned on in the test profile for the run. The session's own Claude armed `fake-limit.mjs`, which plays one synthetic turn that fails with `rate_limit` about 30 s after the arming turn ends. So the limit arrived between turns, not during one.
- From the recorded limit to a running session on the other account took about 10.2 s. The turn it then ran ended 20.6 s after the limit. Nothing was typed.
- The other account finished the two open tasks from the list on `Continue.` alone. Both files were written after the switch with the right content, one a fact from the third file and one the word it had been told. It replied with the agreed word.
- A recall question then got five of five right: one fact from each file, the image's three band colours in order, and the number of finished tasks.
- The session id, the agent ref and the transcript stayed the same. Native sync stayed full. The model stayed Opus and the effort stayed default. The chat shows the marker "Moved from b to a".
- No refusal notice, no trust question and no permission question appeared.

**Part B, a switch by hand while a command ran, PASS.**

- On a, the chat started a Bash command that appends one line to a file every 5 s, twelve times. It was then to append a last line and reply with one word.
- "Continue on…" in the session menu listed the current account as disabled and the other one. The dialog first said it was checking what the switch would interrupt, with its move button disabled. Read again 5 s later, it said that the running turn is stopped and then continued by sending "Continue.", that Claude Code on the other account already trusts the folder and that a turn is in progress. Under "Switching stops these background processes" it listed the running command with its age. Its buttons were Wait, Refresh and Switch anyway.
- The file held nine lines when Switch anyway was clicked. The command was stopped and the chat marks it "Stopped".
- From the click to a running session on b took about 8.7 s. Nothing was typed.
- b read the file, saw nine lines, and ran one command that wrote lines ten to twelve and the last line. The file ended with twelve numbered lines in order, the last line once and no repeat. b replied with the agreed word and two sentences on what it had done. The whole turn ended 44 s after the click, 15 s of which were the three remaining lines.
- A recall question then got two of two right: the word it had been told and a fact from the first file.
- The session id, the agent ref, the model and the effort were unchanged after both switches.

Findings.

- R1. The move dialog prints the running command with `/n` where the command has a backslash and an n. The file on disk has real line ends, so only the display differs.
- R2. The dialog's check of what a switch would interrupt was still running 0.7 s after the dialog opened. How long it takes was not measured. A short command could end before the choice is offered.
- R3. In two screenshots taken within a second of opening, the session context menu was see-through over the session list and its rows were hard to read. Whether that is the opening animation or the settled look was not checked.
- R4. After a switch the chat shows "1 system:away_summary record not shown. The terminal holds it." This is a Claude Code record that the chat view does not draw.
- R5. b's reply to the slow command was the agreed word plus two sentences, though the prompt asked for the word alone. The sentences explain the cut.

R4 was followed up the same day. Claude Code's recap now shows as one quiet line with its text at its place in the chat, and no switch's verdict changes. See `docs/acceptance/chat-mode.md`, "R4: the recap record (2026-12-29)".

R1 and R2 were followed up the same day. The list now shows a command as Windows reports it, and the check was timed and made about 0.1 to 0.2 s shorter after a quiet minute. See `docs/acceptance/account-switching.md`, "R1 and R2 of the long chat run (2026-12-29)".

R3 was followed up the same day, in the UI preview with headless Chromium in WSL, over the eight session rows of the migration fixture. It was the opening animation. The menu's surface had an opaque background at every reading (`rgb(0, 28, 61)` dark, `rgb(239, 239, 239)` light, `rgb(17, 40, 68)` and `rgb(233, 234, 236)` under the blue accent) and no backdrop filter. Its opacity was 0 on the first painted frame, about 0.29 on the next, about 0.53 at 50 ms after the node entered the page, 0.99 at 100 ms and 1 from 200 ms on. The same held for the menu button's menu, the right-click menu and the account submenu of "Continue on…", in light and dark, with and without the accent. The shared `overlay-appear` keyframes faded every dialog, popover, menu, select and tooltip in from 0 over 90 ms. They now only grow in from 97 per cent, so every overlay is opaque from its first frame. The exit fade, the dialog backdrop fade and reduced motion are unchanged. New tabs keep their own fade.

- `overlay-motion.test.ts`, 5 tests: the new case failed before the change, because the keyframes held an opacity of 0, and passed after it, once on Windows and once on the Linux clone.
- `overlay-first-frame.mjs`, new: reads the first three frames of the session menu, its right-click twin and the account submenu, then the host menu, the Layouts popover, the Settings dialog and one of its selects, and the command palette, in light and dark, with and without the blue accent. Every one must have an opacity of 1 down its ancestors and a background alpha of 1 while its overlay animation runs. Before the change it failed on all 32 of them. After it all 32 passed, and with reduced motion the session menu and right-click menu opened opaque with no animation. One run each.
- `ui-quality.mjs`, `appearance-motion.mjs`, `rail-focus.mjs`, `perf-focus.mjs`, `shutdown.mjs` and `perf-popups.mjs` passed once each. `perf-dialogs.mjs` failed once of four runs, on "Import mounted in 101.3 ms" against its bound of 100, and passed the other three (Import 96, 87, 84 and 80 ms). The mount is timed before any animation starts, so this change does not touch it. `perf-popups.mjs`, run last, medians for mount and settle in milliseconds: Settings 57 and 101, New agent 26 and 100, Layouts 12 and 98, the host menu 22 and 101.
- Typecheck and lint, with the token checker, passed on Windows.

Not checked: a real desktop window or a real GPU, the Electron shell, a phone, and tooltips (they share the keyframes but no check opens one). `overlay-first-frame.mjs` is not in the `test:preview` chain, since this step changed no `package.json`. It runs by name.

A check of that change found that it dropped the gentle fade `HUMANS.md` asks for, and `HUMANS.md` wins. The surface still grows in opaque from its first frame. Its content now fades in from 60 per cent over the same 90 ms (`overlay-content-appear`), so it is readable on the first frame and nothing behind shows through. The rule sits in the base layer behind `:where()`, so a child's own animation still wins, and it ends at a disabled row's own opacity. A dialogue whose islands are its children, as Settings, only grows in. Reduced motion turns it off.

- `overlay-motion.test.ts`, 6 tests: the new case failed against the previous CSS, 1 run on Windows, and passed after it, 5 of 5 on Windows and 1 of 1 on the Linux clone.
- `overlay-first-frame.mjs` now also reads the first shown child of each popup whose node is its surface, leaving out a disabled row and a select's `<style>`. That child must run `overlay-content-appear` on the first frame at an opacity of at least 0.6. Against the previous CSS, 1 run, it failed on 28 popups, every one but the four Settings dialogs. After the change, 1 run, all passed: the surface had opacity 1 and background alpha 1 on every frame, and the content read 0.6, then about 0.71 and 0.81 on the next frames of an unpaused menu. Reduced motion ran no animation. Screenshots of the first frame show the session menu and the account submenu opaque, with their rows dimmed but readable.
- `ui-quality.mjs`, `appearance-motion.mjs`, `perf-focus.mjs`, `perf-dialogs.mjs`, `shutdown.mjs` and `perf-popups.mjs` passed in 1 run. `perf-popups.mjs`, run last, medians for mount and settle in milliseconds: Settings 57 and 103, New agent 29 and 93, Layouts 16 and 106, the host menu 24 and 101, with 17 frames in 300 ms and a worst frame of 17 ms.
- Not checked: tooltips whose text is a bare text node get no content fade, since only element children animate. A real desktop window, a GPU and a phone, as above.

A second check found that at 60 per cent the first frames put primary text in the light theme under 4.5:1 (4.39 default, 3.58 with the blue accent), and that Settings still appeared with no fade. The content now fades in from 80 per cent. In a dialogue with no surface of its own, as Settings, the content of each island and of a tray in its direct children fades instead, and the islands stay opaque.

- `overlay-motion.test.ts`, 8 tests: two new cases. One computes each text token over `--bg-elevated` at the keyframe's start from `tokens.css` and requires the floors of `check-tokens.mjs` (4.5 for primary and secondary text, 3 for muted). Against the previous CSS it failed, with dark secondary text at 4.44. The other requires the island rule, and failed too. After the change both passed, 5 of 5 runs on Windows and 1 of 1 on the Linux clone.
- `overlay-first-frame.mjs` now reads the lowest contrast of primary and secondary text at the content's opacity over the surface on every frame and requires 4.5, requires a content opacity of at least 0.8, and requires the content fade in Settings too, read on its section island. Against the previous CSS, 1 run, it failed: the four Settings dialogs had no content fade, and light blue text read 3.0 on the first frame. After the change, 1 run, all passed. The lowest first-frame contrast was 4.72 (light blue), then 5.65 (light default), 6.89 (dark default) and 7.52 (dark blue). The surface was at opacity 1 and background alpha 1 on every frame. Reduced motion ran no animation. A first-frame screenshot of the Continue on submenu, light blue, shows its rows readable and nothing behind showing through.
- `perf-dialogs.mjs` and `perf-popups.mjs` passed in 1 run. `perf-popups.mjs`, run last, medians for mount and settle in milliseconds: Settings 60 and 108, New agent 27 and 97, Layouts 13 and 98, the host menu 29 and 105, with 17 frames in 300 ms and a worst frame of 17 ms.
- Not checked: a row a menu adds after it opened fades in on its own. No menu in the preview does that. Tooltips and the huddle panel in a browser, a real desktop window, a GPU and a phone.

The real app run of the switch polish batch then saw the disabled row of the current account in the "Continue on…" submenu start the content fade at 0.8 and settle at its own 0.5, so for about 90 ms it was brighter than at rest. The content fade now leaves disabled rows out (`data-disabled`, `aria-disabled="true"`, `:disabled`). Each branch of its selector ends in `> :where(:not(...))`, so the rule stays in the base layer at no specificity. A disabled row shows at its own opacity from the first frame, and the rows around it still fade in from 0.8.

- `overlay-motion.test.ts`, 9 tests: a new case requires the exclusion on both branches of the fade's selector and no branch that fades every child. It failed against the previous CSS, 1 run on Windows, and passed after the change, 3 of 3 runs on Windows and 1 of 1 on the Linux clone. Two earlier cases read the selector's last part as `> *`. They now read `> :where(:not(...))` and check the same things. The contrast case is unchanged and passed.
- `overlay-first-frame.mjs` now reads every disabled row of each popup on its first three frames, then finishes the popup's overlay animations and reads the row again. On no frame may it be brighter than that resting opacity, and the "Continue on…" submenu must hold at least one disabled row. Against the previous CSS, 1 run, it failed on the 4 submenus only: the row read 0.8 on its first frame against a rest of 0.5. After the change, 1 run, all 34 popups passed. The row read 0.5 on every frame, the other rows 0.8, and the lowest first-frame text contrast was still 4.72 (light blue). No other popup in the check has a disabled row as a direct child. A first-frame screenshot of the submenu, light blue, shows the current account dimmed and the other account readable.
- `appearance-motion.mjs`, `perf-focus.mjs`, `perf-dialogs.mjs`, `shutdown.mjs` and `perf-popups.mjs` passed in 1 run. `perf-popups.mjs`, run last, medians for mount and settle in milliseconds: Settings 57 and 109, New agent 26 and 101, Layouts 12 and 99, the host menu 19 and 93, with 17 frames in 300 ms and a worst frame of 17 ms.
- Typecheck and lint, with the token checker, passed on Windows.
- Not checked: a disabled row nested inside a row group, which takes its parent's fade times its own opacity, so it starts dimmer than at rest and never brighter. A real desktop window, a GPU and a phone, as above.

Usage. The account that took over in part A showed 4 per cent of its week before and after. The other account also carried other work during the run, so its change of 3 points in its five hour window is not this test's cost alone. What the first reply after a switch costs is still not measured.

Restore and teardown: automatic continue was set back to off and read back, the session was archived, plain `teardown.mjs` stopped the daemon and the supervisor, and no process naming the run folder and no listener on 7434 or 7453 was left. The sign-ins were kept.

Not shown by this run: a real limit, a limit that arrives while a turn runs, subagents or plan mode at the switch, a chat much longer than this one, Linux and macOS.

### The switch polish batch in the real app (2026-12-29)

The same throwaway test home, upgraded in place to the build at `aa309f86` as 0.5.28, on Windows 11 with Claude Code 2.1.303. The daemon and the runtime default both read 0.5.28 after the upgrade. Two new Haiku sessions ran on kept account a, three small turns in all, with no fake limit and no switch. The page ran in a browser pane that was not on screen, so it drew about one frame a second unless a screenshot asked for one.

**The move dialog shows a running command as typed (R1), PASS.**

- The chat ran one Bash command, `node -e` with a script that holds `'\n'` and prints one line every 5 s for 45 s. No permission question appeared.
- With the command 13 s old, the check listed it once, as a process of the agent terminal, with its backslash. The dialog "Continue on b?" showed the same text with "Agent terminal · 27 s" under it. Its buttons were Wait, Refresh and Switch anyway. The run before showed `/n` at this place.
- Wait closed the dialog. The command ran to its end, the chat replied with the agreed word and the account did not change.
- Opened again with the chat idle, the dialog said that the last turn finished so nothing is sent, and that nothing else is running in the session's terminals. Its buttons were Cancel, Refresh and Move session. Cancel closed it.

**How long the check takes (R2).** Three checks in a row with the command running took 691, 560 and 591 ms, measured from the page. That is inside the 0.47 to 0.70 s measured before. A faster process table on Windows is still open.

**Popups are opaque from the moment they appear (R3), PASS at the first reading.**

- Read at the moment each node entered the page, the session's right-click menu, the account submenu of "Continue on…", the move dialog and both Settings islands had an opacity of 1 and a solid background (`rgb(0, 28, 61)` or `rgb(0, 19, 43)`). Their content read 0.8.
- In the session menu, with screenshots asking for frames, the content read 0.86 at 38 ms, 0.95 at 75 ms and 1 from about 105 ms on. The surface read 1 at every reading.
- Screenshots of the menu, the submenu, the dialog and Settings show solid surfaces and readable rows, with nothing behind showing through.

Seen in passing.

- The disabled row of the current account in the submenu starts at 0.8 and settles at its own 0.5, so for about 90 ms it is brighter than at rest. The stylesheet did this on purpose. It was changed the same day: see the disabled row under R3 in "Real accounts on a long chat with a larger model (2026-12-29)".
- A screenshot 3 s after a new chat was opened showed it dimmed, with the Resume button of the ended chat that the pane showed before. A second look sampled the page every 100 ms with no screenshot. The new chat's content sat at opacity 0 beside the outgoing copy until about 2 s after the click, then stood alone. This is the pane's 180 ms cross-fade drawn at one frame a second by a page that is not on screen. It is not a delay of the app. In the same state the move dialog's content stayed at 0.8 for a full second with no frame drawn.

Not shown by this run: any fade frame by frame in a window on screen, the warning titles of a failed switch, the two fixes for a failed switch that went unrecorded, the ledger journal wait, the wider secret redaction (no test uses a real secret), a switch, a limit, Linux and macOS.

Teardown: both sessions were stopped and archived, plain `teardown.mjs` stopped the daemon and the supervisor after each of the two starts, and no process naming the run folder and no listener on 7434 or 7453 was left. The sign-ins were kept.

### Whole Windows daemon gate run and whole Linux run at `b91affaf` (2026-12-30)

The tip also holds the second switch polish batch: the fast process table for the move check on Windows, the wider hiding of secrets in the move dialog's command list with the first rules kept as a floor, the recap note in the chat and the disabled menu row that keeps its dimmed look. The gate list grew by four files to 659.

| System | Files | Tests | Result |
| --- | --- | --- | --- |
| Windows, daemon gate list, three parts | 659 of 659 passed | 7,490 passed, 144 skipped | Green |
| Linux in WSL, whole test run, four parts | 1,414 passed, 9 failed, 43 skipped | 13,900 passed, 13 failed, 440 skipped | Three more failing files than at `2353c4d0`, which the tree before the batch fails too |
| Linux in WSL, `pnpm test:e2e` | 9 passed, 1 failed, 6 skipped | 29 passed, 1 failed, 8 skipped | No new failing file |

- Windows: 34 minutes, no failure. Typecheck and lint passed on Windows at this tip.
- Linux: typecheck, lint and build exit 0. Six of the nine failed files were seen before: the three known ones (`web test/ports/forward-link.test.ts`, `daemon test/huddle/authoring/executable.test.ts`, `daemon test/updates/continuity/legacy-transition.test.ts`) and three huddle files named as flakes in earlier runs (`operations/dispatcher`, `operations/owner-mailbox`, `controller/controls`). The e2e failure is `e2e/updates/frontend-inspection.test.ts`, also seen in earlier runs.
- Three files failed in a whole run for the first time. In `daemon test/huddle/controller/adoption.test.ts` (4 tests) and `daemon test/huddle/controller/removal.test.ts` (1 test) the test helper's 10 s wait for a huddle script to run timed out. In `daemon test/updates/worker/daemon/stop.test.ts` (1 test) a claim attempt got SQLite's `database is locked` where the test expects `HostClaimBusy`.
- The batch changed no file under `runtime/`, `huddle/`, `updates/` or `security/`. Other work that does not belong to this repository ran on the same Linux machine from about nine minutes into the run and was still running after it. In the ten minutes after the run the kernel's pressure figures read tasks stalled on disk I/O for 14 to 31 per cent of the last five minutes.
- Run alone under those conditions, the three files had at least one failure in each of 3 runs at the tip, with different tests failing each time. Then the tree of `a49bd2f3`, the tip before the batch, and the tip were run in turn, three runs each. The earlier tree failed in 3 of 3 runs (`adoption` once, `removal` twice) and the tip in 2 of 3 (`removal` once, `adoption` once). So the batch did not bring these failures. That the busy disk alone explains them was not shown: no run was made on a quiet machine.
- The Linux clone takes the worktree's files by copy, so its own commit id is not the tip's. After the comparison the clone holds the tip's tree again, and the copy of the earlier tree was removed.
- No test process was left on either system. The runs left 1,301 test homes and repositories and 623 empty IPC folders in the Linux temporary folder, which were removed afterwards.

Not covered: macOS, the daemon test files outside the Windows gate list, the CLI, web and shared lists and the e2e harnesses on Windows, and a whole Linux run on a quiet machine at this tip. The hiding of secrets had three separate reviews, and each found faults that the next commit fixed. The last fix, `b91affaf`, has its own tests, a check kept outside the repository that compares it with the rules before the batch, and these runs behind it. It has no separate review.

### The second switch polish batch in the real app (2026-12-30)

The same throwaway test home, upgraded in place to the build at `c99cf608` as 0.5.29, on Windows 11 with Claude Code 2.1.303. The daemon read 0.5.29 after the upgrade. The runtime default was not read this time. One new Haiku session ran on kept account a with one prompt of the test, after Puddle's own join message for a shared clone. No fake limit and no switch. The page ran in a browser pane that was not on screen.

**The move check reads the fast process table, PASS.**

- With the chat idle, the first check after the daemon started took 256 ms, measured from the page. The next three took 110, 105 and 91 ms.
- With a command of 50 s running, three checks took 122, 72 and 82 ms. The same reading before the batch took 691, 560 and 591 ms.
- The check listed the command once, as a process of the agent terminal, 6 s old.

**The command list hides made-up markers, PASS for three forms.**

- The command held three made-up markers: one after `--token`, one in a header named `X-HmacKey` after `-H` and one as the password of a URL. None is a secret or in a provider's format.
- The check's answer and the dialog "Continue on b?" showed `[redacted]` at all three places and none of the markers. The rules before the batch showed the header's value.
- The dialog was in the page within 100 ms of the click, with Wait, Refresh and Switch anyway. Wait closed it. The command ran to its end, the chat replied with the agreed word and the account did not change.
- In the account submenu the disabled row of the current account read 0.5 while the other row was still at 0.8 in its fade.

**The recap note, PASS.**

- An earlier test chat in this home holds a recap record that Claude Code 2.1.303 wrote during a real run. The daemon's transcript answer gave it as one `recap` entry of 202 characters, not cut, and no `unknown` entry.
- The chat drew it after the last reply as one grey line in 12 px type that starts with "Recap:". The line ends with Claude Code's own hint to turn recaps off in its `/config`.

Seen in passing: an ended chat shows two Resume buttons, one on top of the other. One is the composer's own and one floats at the lower right corner of the pane, so only the icon of the lower one shows. This is not from the batch.

Not shown by this run: a recap record that arrives while its chat is open, an older browser that meets a `recap` entry, an elevated daemon, a daylight saving change, the fall back to WMI, any secret form beyond these three, a switch, a limit, Linux and macOS.

Teardown: the session was stopped and archived, plain `teardown.mjs` stopped the daemon and the supervisor, and no process naming the run folder, no console helper and no listener on 7434 or 7453 was left. The sign-ins were kept.

### Whole Windows daemon gate run and whole Linux run at `8b8e1f5f` (2026-12-30)

The tip also holds the batch after the second switch polish: one Resume control in an ended chat, the idle cost guard and harness for peer control (X23), the peer pointer for a Codex chat through `AGENTS.md` (X19), and the ceiling of peer control in Settings and the documents with its gate check (X24). The gate list grew by four files to 663.

| System | Files | Tests | Result |
| --- | --- | --- | --- |
| Windows, daemon gate list, three parts | 663 of 663 passed | 7,525 passed, 144 skipped | Green |
| Linux in WSL, whole test run, four parts | 1,423 passed, 4 failed, 43 skipped | 13,940 passed, 5 failed, 441 skipped | No new failing file |
| Linux in WSL, `pnpm test:e2e` | 9 passed, 1 failed, 6 skipped | 29 passed, 1 failed, 8 skipped | No new failing file |

- Windows: 29 minutes, no failure. Typecheck and lint passed on Windows at this tip before the run.
- Linux: typecheck, lint and build exit 0. The four failed files are the three known ones (`web test/ports/forward-link.test.ts`, `daemon test/huddle/authoring/executable.test.ts`, `daemon test/updates/continuity/legacy-transition.test.ts`) and `daemon test/huddle/operations/owner-mailbox.test.ts`, named as a flake in earlier runs. The e2e failure is the known `e2e/updates/frontend-inspection.test.ts`.
- This Linux run was on a quiet machine: load 0.08 and no stalled disk time when it started, and no other work during it. `huddle/controller/adoption`, `huddle/controller/removal` and `updates/worker/daemon/stop`, which failed in the whole run at `b91affaf` on a busy machine, all passed. That run's reading of them as load failures holds.
- No test process was left on either system. The Linux run left 1,301 test homes and repositories and 586 empty IPC folders in the temporary folder, which were removed afterwards.
- After the runs, `daemon test/sessions/transcript/service.test.ts` joined the daemon gate list as its 664th file. Its set-up made no folder link on Windows, so 26 of its 36 tests failed there. With a junction 35 pass and 1 is skipped, in five runs. It was not part of the whole run above.

Not covered: macOS, the daemon test files outside the Windows gate list, the CLI, web and shared lists and the e2e harnesses on Windows. No real agent ran for this batch. The steps a real Codex must show for X19 are listed in `docs/acceptance/peer-agents.md` under XM4.

## Upstream merge batch (2026-12-30)

This batch takes the official repository's changes into the fork by the plan in `docs/roadmap/upstream-merge.md`. Each step lands as its own commit on `integration`. No build of this batch is installed anywhere (rule 1.7a).

### P1: the fork's own migration track

Commit `08b5e3d5`, `feat(db): give the fork its own migration track`. It merges nothing.

What was built:

- The fork's fifteen migrations moved from `db/migrations/053` to `067` into `db/fork/migrations/` as F01 to F15. Their SQL did not change. `db/migrations/index.ts` holds the text of `0a8fd1f0` again.
- The fork counter lives in `application_id` as `0x50460000 + n`, with "PF" in the high half. The value 0 means fork 0. Any other value belongs to another application and is refused.
- `db/fork/` reads a file without writing before anything else. It keeps a copy of a legacy file, bridges it once and runs the fork track after upstream's migrations. `db.ts` gains five seam lines.
- A legacy file has `application_id` 0, `user_version` 53 to 67 and the marker tables and columns of its counter. It is copied with `VACUUM INTO` to `puddle.db.before-fork-track-<n>` and verified. Then one immediate transaction moves it to upstream 52 and fork n minus 52.
- Mixed, foreign and newer files are refused. The main file, its log and the journal mode stay as they were. Corrected on 2027-01-01 (review finding F3): what stays is the logical content and both header words. The read-only classification may create `-shm`, and `-wal` when none exists, and a refusal raised after the read-write open may checkpoint committed frames into the main file. See "Database track hardening".
- Every reader of the schema number compares both counters: the startup huddle check, update preflight and its fingerprint, shutdown checkpoints, adoption, restart recovery, the update worker, and the Windows CLI header reader and upgrade steps.
- Release archives carry `FORK_CAPABILITIES.json` with both counters and the release version. `HOST_CAPABILITIES.json` states 67, so a pre-merge build can still move forward. A candidate without fork metadata never takes a database on the fork track.
- A fresh database ends at upstream 52 and fork 15, since no upstream migration beyond 052 is in the tree yet.

Decisions the plan did not hold, each written as a dated note in the plan:

- `FORK_CAPABILITIES.json` also names its release version. A file naming another version is not support.
- The comparison rules live in `packages/shared`, so the daemon and the Windows CLI read a schema the same way.
- A schema keeps an optional single reading, for a legacy file and for an official file at 52 or below. A release without fork metadata takes only a file with a single reading.
- Such a candidate is blocked with the existing code `candidate_schema_unknown`. The plan named `database_schema_unknown`, which in the code means the daemon could not read its own database.
- A checkpoint without `fork_schema_version` holds the old single counter. The worker and hand-off recovery check it against the file, read without writing.
- The restart recovery record gains an optional `database_fork_schema_version`.
- `openDatabase` takes a test-only `steps` option, and upstream's `migrate()` calls its hooks. The plan named three seam lines in `db.ts`. There are five.
- The kept copy is written as a `.partial` file first. A leftover partial file is removed at the next open.
- No protocol number changes. The new file is passive release metadata, and the records are private files.
- The Windows CLI reads a single counter of 53 to 67 as a legacy fork file, since no official database can exist on a Windows host.

Tests written first, and how they failed before the code:

- Starting points: 32 tests failed. The 15 legacy starts were refused as "not supported (maximum 52)", the merged starts kept extra tables and a fresh file ended at `application_id` 0.
- The first seven new files: 46 tests in all seven failed.
- The read-only file against the old startup huddle check: 2 failed. The old check refused a legacy file and let a newer fork counter through.
- The CLI header reader tests against the old reader: 5 failed.

| System | Set | Runs | Result |
| --- | --- | --- | --- |
| Windows | 57 daemon files that open a database or name its schema number, outside `test/db/fork/` | 3 | 591 passed, 2 skipped, each run |
| Windows | 8 files under `test/db/fork/` | 3 | 90 passed, 1 skipped, each run |
| Windows | 12 CLI files, with the header reader and upgrade steps | 3 | 176 passed, each run |
| Windows | Daemon gate list, 672 files, six parts | 1 | 672 files passed, 7,654 tests passed, 146 skipped |
| Windows | CLI gate list, 75 files, two parts | 1 | 75 files passed, 708 tests passed, 5 skipped |
| Windows | `scripts/lib/host-archive/layout.test.mjs` | 1 | 13 passed |
| Linux in WSL | 123 daemon files | 1 before the commit, 1 at it | At the commit: 118 files passed, 1 failed, 4 skipped. 1,171 tests passed, 2 failed, 13 skipped |
| Linux in WSL | 15 CLI files | 1 before the commit, 1 at it | 226 passed both times |

- Typecheck, lint and build on Windows each exit 0. Typecheck and lint ran again at the committed tree. After the build only documents changed.
- The three-run sets hold every test that opens a database itself or names `DATABASE_SCHEMA_VERSION`, and the tests of helpers that name schema numbers. Tests that reach a database only through the common daemon fixtures ran in the whole gate.
- The whole gate ran in six parts one after another, so each part fitted one call. It took 54 minutes. The list holds 672 files: 663 at `8b8e1f5f`, the transcript service file and the eight fork files.
- The one Windows skip in the fork files is the file mode of the kept copy. Windows keeps no mode bits, and the test says so.
- The Linux failure at the commit is the known `updates/continuity/legacy-transition.test.ts`, which fails with `account_env_unsupported` as before. The run before the commit also had the known `database is locked` in `updates/worker/daemon/stop.test.ts`. It passed alone twice.
- Outside the gate, `huddle/operations/turn-store.test.ts` fails on Windows on a POSIX path, as before this step. It passes on Linux.
- The Linux load was 0.00 to 0.06 with no stalled disk time before the runs.
- No test process was left on either system. The Linux runs left 276 test homes and repositories and 325 empty IPC folders, which were removed afterwards.

Not verified:

- The packaged release test and `--fork-capabilities` through `build-tarball.mjs`. No release archive was built or run.
- macOS.
- The Windows CLI header reader against a real installed database, and a real legacy database from a home in use. Only seeded files were read.
- A real host update across the bridge, and a pre-merge build reading a merged archive's `HOST_CAPABILITIES.json`. Only fixtures were used.
- A real mixed file made by upstream migrations above 052. Those cases wait in the tests until step 1 brings the migrations, and have not run.
- Another writer between the read-only and the read-write open.
- A whole Linux run and the e2e harnesses at this commit.

### P2: fork minors above upstream's

Commit `74545460`, `refactor(protocol): move fork minors above upstream's`. It merges nothing. The runtime protocol did not change.

What was done:

- The fork's application minors 28.37 to 28.109 became 28.47 to 28.119 in their old order. `PROTOCOL_VERSION` is 28.119. Upstream's 28.37 to 28.46 are named in the comment list of `protocol.ts` with their upstream meaning.
- `supportsApplicationFeature` gains one call into `packages/shared/src/fork/application-gap.ts`. For major 28 a peer at 28.47 to 28.118 is a pre-merge fork build. It never counts as holding a floor from 28.37 to 28.46. A peer at 28.37 to 28.46, or at 28.119 and above, compares as before, and so does every fork floor.
- One scripted pass, kept outside the repository, rewrote protocol contexts in 449 files and 2,309 lines. It left out `docs/changelogs/`, the merge plan, the two new tests, the gap module, `pnpm-lock.yaml` and binary or SVG files. Its patterns and their matches: `28.n` 2,297, `major: 28, minor: n` 207, `{28, n}` 1, `major: PROTOCOL_VERSION.major, minor: n` 1, `PROTOCOL_VERSION.minor).toBeGreaterThanOrEqual(n)` 5, and 16 single places read by hand. The commit body gives the lines by top folder.
- The 16 single places: `FEATURE_MINOR` in `history-skill.mjs` (84 to 94), the `{ minor: 56 }` shut down fixtures in two CLI tests (to 66), `v(n)` in `web/test/peers/peer-view.test.ts`, `protocol.minor >= 76` and `>= 70` in the migration preflight fixture (to 86 and 80), and "`minor: 40`" in this record (to 50).
- 38 matches were rejected and left as written. 13 are numbers of the two branches before their join on 2026-12-08, for example "28.37 to 28.41 on `windows-native`" in this record and "(its 28.41)" in the shut down plan. 24 are in the merge plan, which holds the mapping and upstream's own numbers. One is an SVG path coordinate, "28.68" in `file-icons/material/svelte.svg`.
- 17 records under `docs/acceptance/` and `docs/roadmap/` gained a dated line under their title. The four that hold pre-join numbers also say those did not change. `docs/huddle.md`, `docs/puddlang.md` and `docs/windows.md` moved without a line, since they describe the current tree.
- `PROTOCOL.md`, `SPEC.md` (Protocol versioning), `CLAUDE.md`, `CHANGELOG.md` and dated notes in the plan are in the same commit.

Decisions the plan did not hold, each written as a dated note in the plan:

- The gap module sits in `packages/shared/src/fork/`, and its range is one constant.
- The plan itself stays out of the pass, since it holds both numberings.
- Pre-join numbers in four documents are protected strings, not rewritten.
- The dated line goes only in dated records.
- Five fixture forms beyond the plan's two were rewritten (the single places above).
- The POSIX invariance fixture's arbitrary `minor: 40` became 50 through the pass. No POSIX command changed.
- The floors test reads every `major: 28, minor: n` in product source and every comment entry in `protocol.ts`, against a copy of the plan's table.

Tests written first, and how they failed before the change. `shared/test/fork-protocol-gap.test.ts` failed 1 of its 5 tests: a 28.47 peer was granted a 28.37 floor. `shared/test/fork-protocol-floors.test.ts` failed all 4: the version was 109, 28.47 still read "WS transcript subscriptions", 28.37 lacked upstream's meaning, and six web floors sat at 38, 42, 43, 44 and 46. After the change all 9 passed.

Leftovers: `git grep` for 28.37 to 28.46, `minor: 37` to `46` and `{28, 37}` to `{28, 46}` outside `docs/changelogs/` finds 27 lines in 12 files. Each is a new note on the move, the gap module or its test, a protected pre-join number, or the plan.

Floors read by hand: all 51 feature floor constants in product source were read against the table and match. Among them `HOST_SHUTDOWN` 67, `WINDOWS_SHUTDOWN` 74, `CHAT_VIEW` 56, `AUTO_CONTINUE` 53, `ACCOUNT_IMPORT` 84, `PROJECT_MEMORY` 97, the history floors 87 to 96, the huddle floors 99 to 103 and 107, the peer floors 105 to 118 and `CODEX_EFFORTS` 113.

Pinned peer versions, each still meaning what its test is about: the preview peers at 104 (older than peer settings at 105) and the shut down preview at 66 (older than Shut down at 67), the CLI `{ minor: 66 }` daemons (older than 67), `v(118)`, `v(117)`, `v(104)` and `v(109)` in the peer view test, the migration fixture's 86 and 80, `FEATURE_MINOR` 94, the host shut down model test at 67, the shared `toBeGreaterThanOrEqual` checks at 77, 78, 79, 104 and 113, and the browser `?protocol=` pins (account import 83, login 82, folder trust 79, migration preflight 51 and 78, profile parity 53).

| System | Set | Runs | Result |
| --- | --- | --- | --- |
| Windows | `@puddle/shared`, whole project | 1 | 109 files passed, 1 skipped. 890 tests passed, 17 skipped |
| Windows | 116 web files: changed tests and importers of changed modules, two parts | 1 | 1,308 passed |
| Windows | Connector gate list, 15 files | 1 | 74 passed |
| Windows | CLI gate list, 75 files, two parts | 1 | 708 passed, 5 skipped |
| Windows | Daemon gate list, 672 files, eight parts | 1 | 671 files passed, 1 failed. 7,653 tests passed, 1 failed, 146 skipped |
| Windows | `runtime/execution/agent.test.ts` alone | 3 | 28 passed, each run |
| Linux in WSL | Whole test run, four parts | 1 | 1,430 files passed, 7 failed, 43 skipped. 14,059 tests passed, 8 failed, 441 skipped |
| Linux in WSL | `pnpm test:e2e` | 1 | 9 files passed, 1 failed, 6 skipped. 29 tests passed, 1 failed, 8 skipped |
| Linux in WSL | Five huddle files alone, at the commit and at `8a6e5cbe` | 3 to 5 each | Same flake rate before and after |
| Linux in WSL | Browser checks, headless Chromium | 1 | 62 of 63 passed |

- Typecheck, lint and build on Windows each exit 0. Linux typecheck, lint and build exit 0.
- The Windows daemon failure timed out at 60 seconds: "stops a colliding incoming runtime while the existing conversation keeps running". It passed alone three times. It did not run at `8a6e5cbe`. P1's whole gate had it green.
- The seven Linux failures. Three are known: `web test/ports/forward-link.test.ts`, `huddle/authoring/executable.test.ts` and `updates/continuity/legacy-transition.test.ts`. `huddle/operations/owner-mailbox.test.ts` is a named flake. `huddle/controller/updates`, `huddle/operations/dispatcher` (both "Huddle adoption observation timed out") and `huddle/controller/controls` (a timeout) failed too. The e2e failure is the known `e2e/updates/frontend-inspection.test.ts`. The run at `8b8e1f5f` had 4 failed files of 1,470.
- The huddle files run alone at the commit: `controller/updates` 5 of 5 passed, `controls` 3 of 3, `dispatcher` 2 of 3, `owner-mailbox` 1 of 3, and `updates` with `dispatcher` together 1 of 3. At `8a6e5cbe`: `dispatcher` 1 of 3, `owner-mailbox` 1 of 3, and the pair 1 of 3. They fail at the same rate before the change, so they are not caused by it.
- The Linux load was 0.03 with no stalled disk or processor time before the whole run.
- Browser checks: the 63 fork-added scripts ran in eight calls, `perf-popups.mjs` last. `continue-message.mjs` failed: the continue message field never showed. It fails the same way at `8a6e5cbe` (run once there, twice at the commit), so this change did not cause it. Its cause was not found. `perf-popups.mjs` medians for mount and settle in milliseconds: Settings 58 and 110, New agent 28 and 99, Layouts 13 and 97, the host menu 19 and 92, with 17 frames in 300 ms and a worst frame of 17 ms.
- No test process was left on either system. The Linux run left 1,301 test homes and 676 empty IPC folders, which were removed afterwards.

Not verified:

- A real pre-merge fork daemon against the merged web, and a real older peer. Only the gap rule's tests and fixtures were used.
- macOS, packaged builds and the desktop shell.
- `runtime/execution/agent.test.ts` was not run at `8a6e5cbe`.
- The cause of the `continue-message.mjs` failure.
- The web, daemon and CLI files outside the lists above on Windows.

### Step 1: v0.5.13

Merge commit `998c767c`, `merge(upstream): v0.5.13`. It joins the official repository up to `229c2813` (v0.5.12 and v0.5.13): agent command flags per profile and per account (migration 053, application 28.37, runtime `command_args`), embedded terminal file links and the package version 0.5.13.

Migration 053 arrived with no conflict in `db/migrations/index.ts`. A fresh database ends at (53, 15).

Conflict groups, 14 files:

- Launch options (`sessions/service.ts`, `runtime/execution/agent.ts`, `codex/lifecycle/fork-viewer.ts`). Upstream passed the account's flags as `commandArgs`. The fork carries model, effort, the resume plan and the switch. Both kept. `sessions/command-flags.ts` resolves the flags for the account each launch runs on, in create, resume and the switch. The viewer takes upstream's prefix shape with the fork's arguments.
- Accounts store and profiles route. Upstream added `command_flags` and `agent_command_defaults` with GET and PUT. The fork has peer access and its note. Both kept. The route also asks the adapter before it stores flags.
- Protocol (`protocol.ts`, `PROTOCOL.md`, `shared/test/api.test.ts`). Upstream moved to 28.37. Ours kept at 28.119 with upstream's entry and comment line. Runtime protocol is 1.4 with its launcher helper.
- Settings accounts. Upstream added a flags button and dialog. The fork restyled the row and added peer fields. The button joins the fork's row before Login.
- `Terminal.tsx`. Upstream added embedded file links and passed the host name to Ripple. The fork has its terminal agent hint and past-chat links. Both kept.
- `web/package.json`. Script entries joined: upstream's embedded file browser check sits in the fork's `test:preview`.
- `agent-launch.test.ts`. The fork's Windows skip kept with upstream's flag assertions.
- `CHANGELOG.md` and `CLAUDE.md`. Ours, with fork lines for the merged behaviour. Upstream's lines are in its archived v0.5.12 and v0.5.13 changelogs.

Decisions, each written as a dated note in the plan:

- Two adapter hooks hold the provider rules: `withoutLaunchOptionArgs` and `commandFlagIssue`. Their shared parser is `agents/command-options.ts`.
- A session's own model or effort removes those options from each stored scope for that launch. The stored flags do not change.
- The built-in Codex default is marked by a daemon-only count, `builtinCommandArgs`. A runtime below 1.4 goes without it, and stored flags refuse there with 409 `command_flags_unsupported`.
- Codex refuses on save any option the remote permission filter removes. The viewer replays only the kept flags.
- Antigravity takes flags first and refuses its managed list.
- A new Windows chat counts the flags in its 24,000-character budget. Resume and the switch already check the whole command line.
- The fork database fixtures: the read-only legacy file is built from a merged file at 52, starts of an earlier merged build (52, 1) to (52, 15) are added, and the two interruption loops get 180 seconds.
- Upstream's embedded file links read POSIX paths only. Windows drive paths are a named follow-up.

Where official did the same job, step 1:

- Command flags per agent and per account: official as base with fork extras (model and effort removal, the Codex permission filter, the Antigravity list).
- "Compare accounts" and differing command flags: named follow-up.
- Two launch carriers, the typed model and effort and the raw flags: both kept, with the follow-up "one launch carrier".
- The Windows length budget with flags set: checked and counted, with a test.

Tests written first, and how they failed before the code. With empty stub modules 18 of 22 tests in the four new files failed on their assertions. The 4 that passed test upstream's own order, which the stubs kept. The route test failed with 200 instead of 400 while the adapter call was taken out. After the code all 24 passed.

The fork database tests. New cases since P1: "official at 53" in the starting points and "refuses official 53 after a pre-merge fork build ran on it", the real mixed file of 1.7a. The merged starts now sit at (53, 1) to (53, 14), and fifteen starts of an earlier merged build at (52, 1) to (52, 15) were added. Every start ends at (53, 15). The first run failed 2 tests in `read-only.test.ts`, whose legacy fixture now held upstream's `accounts.command_flags` and read as mixed.

| System | Set | Runs | Result |
| --- | --- | --- | --- |
| Windows | 8 files under `test/db/fork/` | 3 | First 90 passed, 2 failed, 1 skipped. After the fixture repair 92 passed. With the added starts 107 passed, 1 skipped |
| Windows | The four new fork files and upstream's `agents/accounts/command-flags.test.ts`, with the launch, launcher, agent, Codex launch and session service files | 1 | 9 files passed, 1 skipped. 113 tests passed, 10 skipped |
| Windows | `@puddle/shared`, whole project | 1 | 110 files passed, 1 skipped. 900 tests passed, 17 skipped |
| Windows | 5 web files under `test/terminal/links/` | 1 | 114 passed |
| Windows | Daemon gate list, 677 files, fifteen parts | 1 | 677 files passed. 7,701 tests passed, 146 skipped |
| Linux in WSL | The new and changed daemon files with `test/db/fork/` | 1 | 13 files passed, 1 failed. 138 tests passed, 1 failed |
| Linux in WSL | `interruptions.test.ts` alone | 1 | 17 passed |
| Linux in WSL | 150 daemon files importing a changed module, three calls | 1 | 145 passed, 1 failed, 4 skipped |
| Linux in WSL | `huddle/operations/dispatcher.test.ts` alone | 1 | 6 passed |
| Linux in WSL | The 151st importer with three fork database files, after the timeout change | 1 | 4 files passed, 71 tests |
| Linux in WSL | `@puddle/shared` and the web link files | 1 | 113 files passed, 3 skipped. 966 tests passed, 65 skipped |
| Linux in WSL | `component-versions.test.ts` and `install-script.test.ts` | 1 | 35 passed |
| Linux in WSL | Browser checks, headless Chromium | 1 | 62 of 64 passed |

- Typecheck, lint and build exit 0 on Windows and on Linux.
- The Linux failure among the new files: `interruptions.test.ts` "from ours 53", a throw inside every transaction, timed out at 60 seconds. Alone each loop took about 35 seconds. Upstream's 053 added one transaction to each loop. The two loops now get 180 seconds, and the file passed after that beside the other fork files.
- The Linux importer failure: `huddle/operations/dispatcher.test.ts`, "Huddle adoption observation timed out", twice. It passed alone. It is a named flake from P2.
- The new daemon test files joined `packages/daemon/test/windows-gate.txt`, which now lists 677 files.
- The whole gate ran in fifteen parts, part 1 of 8 and fourteen parts of 16, which hold the same files. It took 38 minutes. P2's run at `7ae25bfd` had 671 of 672 files pass.
- Outside the Windows gate: `component-versions.test.ts` and `install-script.test.ts` fail on Windows on POSIX installer steps, as before this step. They pass on Linux. Upstream's `packages/cli/ssh-test/control.test.ts` did not run: it needs a loopback OpenSSH server.
- Browser checks: the 63 fork-added scripts and upstream's `embedded-file.browser.mjs` ran in six calls, `perf-popups.mjs` last. `continue-message.mjs` failed as before this step.
- `past-chats-conversation.mjs` failed, which passed at P2. Its "reveal lines" case loses its line before the check reads it. Version 0.5.13 has a Frontend section in its archived changelog, so the preview opens a release note on first load, and the check closes it. Version 0.5.11 opens none. The case alone: 7 of 13 runs failed at the merge, 0 of 13 at the parent `bf3fc69a`, and 0 of 8 with the merged code under the version 0.5.11. Waiting for the note to leave the page before the check acts left 1 of 8 failing. That change was not kept. The cause is not found. It is left to the verify step.
- `perf-popups.mjs` medians for mount and settle in milliseconds: Settings 58 and 107, New agent 33 and 101, Layouts 13 and 98, the host menu 23 and 103, with 17 frames and a worst frame of 17 ms.
- The Linux load before the runs was 0.91, 0.34 and 0.19, with some disk pressure at 0.07 over ten seconds. The other session's collector loop was running and was not touched.
- No test process was left on either system. The WSL leak check found no node process.

Not verified:

- Any real agent CLI. A remote Codex 0.154 resume with stored flags, `--disable tui_workspace` on every supported Codex version and on Windows, and Antigravity's flags were not run.
- A live pre-merge 1.3 runtime owner. Only the launcher helper's tests cover it.
- The command flags dialog in a browser, and its refusal on Save. No browser check opens it.
- Windows drive paths in OSC 8 file URLs.
- A whole Linux run, `pnpm test:e2e`, `pnpm test:ssh`, macOS and packaged builds.
- The cause of the `past-chats-conversation.mjs` failure and of `continue-message.mjs`. Both are found in the repair below.

### Repair after step 1: two browser checks

Two commits on `437b4696`: `e9655c0e`, `test(web)`, for `continue-message.mjs`, and `adac37d0`, `fix(web)`, for `past-chats-conversation.mjs`.

`continue-message.mjs` failed because its fixture went stale. The product is right.

- `continue-message-fixture.tsx` answered the settings read with a bare object that had no `peerLimits`.
- The peer control row in Settings → Sessions reads `peerLimits.neverSkip`. The render threw, so the page went blank before the continue message field showed.
- Before the change, a scratch probe printed the page error "Cannot read properties of undefined (reading 'neverSkip')". The check timed out waiting for `#auto-continue-template`.
- The fixture now starts from `profileSettingsSchema.parse({})`, as a daemon answers, and sets `autoContinue` and the retired text on top. The check then passed in both themes. The screenshot with the refusal was looked at: the reason sits beside Save.

`past-chats-conversation.mjs` lost its "reveal lines" line because of a product fault in the chat's reading surface.

- The sample conversation's turn `long-think` holds a Mermaid diagram. It is drawn late, after the lazy Mermaid chunk loads, and takes 73 pixels less than its source did.
- The reader sits at the end, so the browser clamps the scroll to the new end and fires a scroll event.
- `reading-place.ts` counted a scroll as the pane's own only when the pane had just placed it. When the clamp's event came before the pane's resize handler in that frame, `ChatReader` read it as the reader moving and dropped the line. A person can lose the line the same way, with no input at all.
- Traced with a scratch copy of the case that logged scrolls, scroll writes, focus calls, history calls, mounts, resizes, style sheets and the request log. In every failing run the clamp's scroll event came first and the line went in the next commit.
- Ruled out: a route change (only the check's push and the view clearing its router state), a tab or a second render (the view and the pane never remounted), a focus move (none during the reveal), and a settings write (the only requests were the two transcript reads).
- The release note only shifts the timing. Under the label 0.5.11 the diagram was drawn after the line too, but the resize handler ran first, so its own write made the scroll its own. With the note, the clamp's event came first in every traced run. Which code forces that early layout was not found.
- The 1 run in 8 that failed in step 1 with a wait for the note: that wait was on the wrong condition. The line goes when the diagram is drawn, which can still land while a line shows after the note has gone.
- The fix: `ownScroll` also calls a scroll its own when the last known place was past the new end and the scroll now sits at the end. Only a clamp does that. The reader's own scrolls still drop the line.
- The release note stays as upstream wrote it. Finding for the lead: it opens on first load over whatever view the address names, a past conversation included. That did not lose fork state here.

Tests written first. `test/chat/reading-place.test.ts` is new. Before the change 3 of its 6 tests failed, the three clamp cases. After it all 6 passed.

| System | Set | Runs | Result |
| --- | --- | --- | --- |
| Linux in WSL | `continue-message.mjs` before the fixture change | 1 | Failed, field never visible |
| Linux in WSL | `continue-message.mjs` after it | 1 | Passed, both themes |
| Linux in WSL | Scratch trace of the reveal-lines case, 1.5 seconds after each line, before the fix | 6, 2 and 2 | Line lost in 10 of 10 |
| Linux in WSL | The same under the label 0.5.11, before the fix | 3 | Line kept in 3 of 3 |
| Linux in WSL | The same at the tip after the fix | 6, then 2 | Line kept in 8 of 8. Of the 2 traced, one had the clamp after the line, scroll event first |
| Linux in WSL | `past-chats-conversation.mjs` at the tip before the fix | 20 | 12 passed, 8 failed, all in "reveal lines" |
| Linux in WSL | `past-chats-conversation.mjs` after the fix | 20 | 20 passed |
| Windows | `reading-place.test.ts` before the fix | 1 | 3 failed, 3 passed |
| Windows | `reading-place.test.ts`, `test/chat/reveal/`, `scroll-anchor.test.ts`, `view-state.test.ts` | 1 | 9 files, 64 tests passed |
| Linux in WSL | The same files | 1 | 9 files, 64 tests passed |
| Linux in WSL | Browser list, one run each | 1 | 95 of 100 passed, 5 of upstream's failed, see below |

- The 40 counted runs of `past-chats-conversation.mjs` ran one script at a time against one warm preview, in batches of 5 to 7. An earlier batch of 7 before the fix lost its output to interleaving and is not counted.
- The load before the counted runs: WSL load 0.79, 1.05 and 0.72, disk pressure 0.36, CPU pressure 0.82 over ten seconds. During the runs the load rose to about 2.6 with the browsers. The other session's collector loop was sleeping and was not touched.
- The browser list, `perf-popups.mjs` last. Step 1's 64: the 63 scripts the fork added under `test/dev` and upstream's `embedded-file.browser.mjs`. All 64 passed, `continue-message.mjs` and `past-chats-conversation.mjs` included.
- Also run: the fork's `test/terminal/past-chat-links.browser.mjs`, passed. Upstream's other 35 entries of its `test:preview` at `229c2813`, which step 1 did not run: 30 passed. `restore.browser.mjs` was first given a wrong path by my list and passed when run again.
- Five of upstream's checks failed: `ripple-fit.mjs` ("first native row is fully exposed"), `ripple-interactions.mjs` ("Working has a breathing row"), `ripple-input.mjs` (a deep equal), `workspace-actions.mjs` (no Monaco editor within 30 seconds) and `ripple-seam.mjs` (the reading view top line). `ripple-seam.mjs` passed on a second run. All five failed the same way with this step's two files put back to `437b4696`, so this step did not cause them. Their causes were not looked for.
- `perf-popups.mjs` medians for mount and settle in milliseconds: Settings 54 and 106, New agent 30 and 97, Layouts 18 and 104, the host menu 24 and 97, with 17 frames and a worst frame of 17 ms.
- Windows: typecheck, lint and build exit 0. The fixture's page also logs a React warning that an input changes from controlled to uncontrolled. The check does not depend on it and its source was not found.

Not verified:

- The fix in a real browser window or the desktop app, and with a real long chat that holds diagrams.
- Which code makes the clamp's scroll event come first when the release note has loaded.
- Upstream's five failing checks above, and the React warning in the continue message fixture.
- Linux typecheck, lint and build after these commits, and any daemon test. No daemon code changed.

### Step 2: v0.6.2

Merge commit `dba1624a`, `merge(upstream): v0.6.2`. It joins the official repository up to `9f9d74e7`, 29 commits holding v0.6.0, v0.6.1 and v0.6.2. They bring upstream's new chrome: the tool rail and tool canvas, the top bar's project switcher and workspace controls, the session status bar, session search and bulk selection, appearance presets with Puddle 6 as the default (Verdana 15 and JetBrains Mono 14), wallpapers, translucent panels and window title scopes. The package version is 0.6.2. Two repairs follow: `47aed609`, `fix(web)`, and `7f8c02bc`, `test(web)`.

No migration and no protocol change came in. Upstream left `RELEASE_PROTOCOLS` at 28.37 for 0.6.x while the fork is at 28.119, as in step 1.

Conflict groups, 24 files: the 23 the plan names and `CLAUDE.md`.

- Settings (`client-settings.ts`, `settings-sync-manifest.ts`, `appearance.tsx`). Upstream added presets, wallpapers and translucency and removed `rippleEnabled`. The fork has `agentSessionView`. Upstream's fields and rows kept, the fork's row "Claude Code sessions open in" after them. Load and update run upstream's normalisation, then the fork's check.
- Shell (`ShellLayout.tsx`, `Dashboard.tsx`). Upstream moved Home actions into `ShellControls` and added wallpaper ink. The fork has `ShutdownHost`, `ShellSync` and two Home tiles. Both kept. "New chat project" and "Claude app chats" are buttons in the Projects header after Open project.
- Workspace (`Workspace.tsx`, `ToolCanvas.tsx`). Upstream's tool rail replaced the navigator modes. The fork has the window-local Artifacts choice. Artifacts is the rail's last tool through `artifacts/canvas-tool.ts`, and choosing it goes through the fork's `navigatorPatch`, so `sidebar_mode` never holds it. The create dialogue takes the fork's kind, target and account.
- Session marks (`session-alerts.ts`, `session-presentation.ts`, `SessionList.tsx`, `SessionRow.tsx`, `CollapsedSessionsRail.tsx`, `SessionSelectionToggle.tsx`, `PhoneSessions.tsx`). Upstream gathered marks in `sessionAlerts` and grouped and filtered sessions in one module. The fork has the limit and peer marks, the peer caller text and the kept glyph during a switch. Official is the base: the fork adds two `sessionAlerts` entries from `fork-alerts.tsx`, an optional text argument to the filter and `shownStatus` in the new places.
- Project menu (`project-controls.tsx`, with upstream's new callers `ProjectSwitcher.tsx` and `SessionStatusBar.tsx`). The fork's `kind` and `accounts` reach every caller.
- Panes and phone (`PaneLeaf.tsx`, `PaneTabStrip.tsx`, `LocalPhonePane.tsx`, `PhoneTerminalBar.tsx`). Upstream's classes with the fork's attributes and `phoneShowsReconnecting`. `PhoneTerminalBar.tsx` is upstream's file.
- Window title (`use-waiting-notifications.ts`). Upstream removed the waiting count from the title. Removed here too. The fork's `followWaiting` still decides the notification. The fork's past-chat pages take titles through `useDocumentTitle`.
- Browser checks. Upstream's lines with the fork's `closeReleaseNotes`.
- `SPEC.md`, `CHANGELOG.md` and `CLAUDE.md`. Upstream's wording with the fork's paragraphs and lines for the placement.

The repair commits:

- Upstream removed the `island-outline` utility, and its dialogues are known by their `bg-surface` fill. The fork's content fade in `overlay-motion.css` matched only the outline, so Settings and the palette no longer faded in. It now matches the fill too. The unit test that pins the selector was updated: it failed 2 of 9 before and passed 9 of 9 after.
- The 15 px default made `size-9` 33.75 px, under the 36 px the chat checks ask on a touch screen. Attach, Send and Stop take `size-10` on a coarse pointer.
- Upstream wrapped a pane tab's title in `.pane-tab-label`, so the fork's rule that keeps the hover tray off the Chat and Terminal toggle no longer applied. It now names that element.
- On one project the sessions list shows no project header, and the project's menu is the top bar's switcher. Project memory returned focus to a header that is not there. It now falls back to the switcher.
- The parity island and the chat banners keep their fill and lose the outline. SPEC says so.
- Checks that looked for moved chrome now find it: the host link, now "<host>, all projects", the palette trigger "Open command palette", Files as the rail button "Show files", the project switcher's menu and the new tab label. The phone check uses 16 characters for its rule and 2.75rem of the root size for its target. `session-limit.mjs` leaves a badge or a row in steps, as a pointer does: upstream's row actions no longer cover the badge, and its title tooltip sits over the next row.

Where official did the same job, step 2:

- Session marks: official as the base with fork extras (limit and peer marks).
- The kept glyph during a switch (`shownStatus`): official as the base with fork extras.
- Sidebar search and the peer caller text: official as the base with fork extras.
- History search and session search: both kept, as different jobs.
- Bulk selection: adopted official. A browser check of a refused bulk archive is a named follow-up.
- Home placement of the chat buttons: official as the base with fork extras.
- Window titles: adopted official. The waiting count in the title: adopted official, removed.
- The phone session list: adopted official, with `shownStatus`.

Timers and observers upstream's chrome arms, and whether they run while nothing is open:

- The tool rail's ResizeObserver, only with centre alignment and at least two tools.
- The top bar's ResizeObserver, only in the mac desktop shell with inlaid window lights.
- The Home button's 400 ms timer, only after a click on its label.
- The background crop editor's ResizeObserver, only while it is open.
- The rich terminal output's ResizeObserver, only while rich output shows.
- Wallpaper ink (`useWallpaperInk`), in the shell and the connected host: always armed, wallpaper or not. It holds a MutationObserver on the shell root (child list and subtree), a ResizeObserver on the root and a theme listener. No timer fires while idle. A sample runs in one animation frame only when a group changes or the root resizes. During DOM churn, such as terminal output under the DOM renderer, each batch of mutations runs a selector scan. This is a finding for the lead. It was not changed, since no fork check fails on it.

| System | Set | Runs | Result |
| --- | --- | --- | --- |
| Windows | Typecheck, lint and build at the merge | 1 | Exit 0, after the `ProjectMenuBody` callers took `accounts` |
| Windows | `@puddle/web`, whole project, at the merge and after the repairs | 2 | Each 307 of 308 files, 2,854 of 2,855 tests. The failure is `forward-link`, known |
| Windows | `overlay-motion.test.ts` before and after its update | 2 | 7 of 9, then 9 of 9 |
| Windows | Web typecheck and lint after the repairs | 1 | Exit 0. Gate lists: daemon 677, cli 75, connector 15, cli e2e 5 |
| Windows | Daemon gate list, 677 files, eight parts | 1 | 677 files passed. 7,701 tests passed, 146 skipped |
| Windows | CLI gate list, 75 files, and connector gate list, 15 files | 1 | 708 passed, 5 skipped, and 74 passed |
| Windows | CLI e2e gate list, 5 files | 1 | 4 failed, see below |
| Linux in WSL | Typecheck, lint and build at the merge | 1 | Exit 0 |
| Linux in WSL | `@puddle/web`, whole project, at the merge | 1 | 2,854 passed, 1 failed (`forward-link`) |
| Linux in WSL | Desktop project and `component-versions.test.ts` | 1 | 33 files, 217 tests passed |
| Linux in WSL | Fork browser checks, headless Chromium | 1 to 3 each | All pass after the repairs, see below |
| Linux in WSL | Upstream's `test:preview` checks | 1 each | 21 fail, each the same way on a pure `9f9d74e7` tree |

- The CLI e2e list failed 4 of 5 files because no launch started. The development archive in `dist-release` is v0.5.11, built on 2026-12-29, and the CLI is 0.6.2. It was not rebuilt, so this list says nothing about the merge. No process or temporary folder was left.
- The daemon gate ran in eight parts of 84 or 85 files, one after another, in 35 minutes at `7f8c02bc`. Step 1 had the same counts.
- Fork browser checks that failed at the merge and pass after the repairs: `artifacts.mjs`, `chat-attach.mjs`, `chat-phone.mjs`, `chat-toggle.mjs`, `overlay-first-frame.mjs`, `palette-search.mjs`, `profile-parity.mjs`, `project-memory.mjs`, `session-limit.mjs` and `tray-open-hover.mjs`.
- `shutdown.mjs` passes, but only under a runner that allows 600 seconds. The whole script takes longer than the usual runner's 300. It is a runner limit, not a product fault.
- Upstream's checks that fail the same way on a pure `9f9d74e7` tree, so not caused by the merge: `host-appearance.mjs`, `ui-quality.mjs`, `workspace-transitions.mjs`, `ripple-mobile.mjs`, `huddle/canvas/large-graph.browser.mjs`, `ripple-fit.mjs`, `ripple-seam.mjs`, `ripple-interactions.mjs`, `ripple-input.mjs`, `workspace-actions.mjs`, `ripple-styles.mjs` (with the fork's screenshot path, at the same line), and ten that wait for a file row the preview no longer shows at load: `pane-drag.mjs`, `dirty-peek.mjs`, `close.browser.mjs`, `duplicates.browser.mjs`, `editor-save-conflict.mjs`, `appearance-motion.mjs`, `single-pane.mjs`, `file-editor-settings.mjs`, `rail-focus.mjs` and `host-peek.mjs`. Upstream's Files tool is closed at load.
- `perf-popups.mjs` medians for mount and settle in milliseconds, against step 1's repair: Settings 144 and 103 (was 54 and 106), New agent 29 and 131 (was 30 and 97), Layouts 14 and 113 (was 18 and 104), the host menu 21 and 91 (was 24 and 97). Frames in 300 ms fell to 7 to 14, with a worst frame of 50 ms. The check fails its bounds.
- Settings is 90 ms slower to mount. The cause is upstream's Appearance section, the first section: it draws every wallpaper preview as a live SVG scene, 1,231 of the dialogue's 1,467 elements. A CPU profile put the time in creating React elements. Opening other sections took 64 to 91 ms, Appearance 184 to 196. Upstream at `9f9d74e7` measures Settings at 146 and 195 under the same script.
- New agent settles 34 ms later, and frames drop everywhere, because of upstream's translucent panels, on by default. With the panels opaque the medians are Settings 150 and 107, New agent 29 and 94, Layouts 13 and 97, the host menu 19 and 93, with 17 frames and a worst frame of 17 ms. With backdrop blur off they are the same. Headless Chromium here renders in software at twice the scale, so a real GPU may not show the frame drops.
- Neither cause was changed. Both are upstream's picker and default. They are named follow-ups in the plan.
- `perf-dialogs.mjs` passed: Import 99 and 81 ms (light and dark), New agent 38 and 33, Continue on 39 to 50, Sign in 13 to 22, Remote & Sync 17 and 21, every height held and no workspace render. `perf-focus.mjs` passed: 4 requests per focus and 0 shell renders, down from 5 or 6 because the closed Files tool reads no folder or Git status.
- Screenshots, kept outside the repository under `.reconcile/shots/upstream-merge/`: `workspace-chat-1440-light.png`, `workspace-chat-1440-dark.png`, `workspace-chat-390-light.png`, `workspace-chat-390-dark.png` and `home-chat-buttons-1440.png`. They were looked at. At 390 px upstream's narrow layout keeps both icon rails, so the chat column is about 250 px wide and the composer's placeholder wraps.
- The Linux load before the browser runs was 0.51, 0.65 and 0.80 on 32 cores with no CPU pressure. Another session's jobs were running in WSL and were not touched.

Not verified:

- `pnpm test:mobile`, `pnpm test:e2e` on Linux, `pnpm test:ssh`, macOS, the desktop shell and packaged builds. Upstream's change to the desktop main process for macOS was not run.
- The popup timings on a real GPU, and the Settings mount with the wallpaper previews drawn later.
- A bulk archive that the host refuses for one session. The daemon has no such refusal during a switch: archive waits on the lifecycle mutex.
- The collapsed rail and the status bar show no limit mark, as upstream draws no marks there.
- Linux tests after the repair commits. They changed web files only, which passed on Windows.

### Step 3: v0.6.4

Merge commit `146221fe`, `merge(upstream): v0.6.4`. It joins the official repository up to `b3db9b4a`, 27 commits holding v0.6.3 and v0.6.4. They bring terminal history pages, the storage toast in place of the banner, migrations 054 to 056 (prompt times and reboot resume), reboot recovery, paced SSH traffic and a bulk forward channel, the bundled workspace start read, the compact session list over SSH, media thumbnails and application 28.38 to 28.46. The fork's later commits are listed below.

The fork's counter stays at 15, so a fresh database ends at (56, 15). `PROTOCOL_VERSION` is 28.120: the fork list beside the compact overview. Upstream left `RELEASE_PROTOCOLS` at 28.37.

Conflict groups, 37 files: the 27 the plan names and ten more (see the plan's deviations).

- Protocol and WebSocket schemas (`protocol.ts`, `ws/messages.ts`, `shared/index.ts`, `api/agents/sessions.ts`, `api.test.ts`). Upstream added paged, redraw, pace and resume to attach, and history, received, watch-worktrees, redraw and framed output. The fork has the observe attach and the replay size. Both kept. Attach takes every field, with the fork's rule that an observer names no size. Upstream's protocol entries sit below the fork's in number order.
- The session list overview. Upstream sends compact columns over SSH and leaves out `agent_session_ref`. The fork's views read it and seven fork fields. Official as the base with fork extras: upstream's columns stay exact, and `fork_columns=1` adds a separate fork list per row (28.120). The web asks for it over SSH and merges it back.
- The gap rule. A peer at 28.119 is a build of the first merge and is refused 28.38 to 28.46.
- The gateway and the terminal controller (`ws/gateway.ts`, `runtime/controller/terminals.ts`, `http/routes/sessions.ts`). Upstream added history pages, redraw, pacing, worktree watches, continuations and a prompt time on a terminal submission. The fork has observers, owner input and peer routing. Both kept. An observer neither takes nor parks a continuation.
- The web socket manager and the terminal (`ws.ts`, `Terminal.tsx`). Upstream's `attachViewer`, wheel batches and history pages, with the fork's observe attach, readiness listeners and boolean write. `onData` gains the replay size as a sixth argument.
- Reboot recovery (`daemon.ts`, `runtime/host.ts`, `runtime/index.ts`, `recovery.test.ts`, `runtime-database.ts`). Upstream's `stopForSignal` writes shutdown evidence on SIGTERM. The Windows `shutdown` request calls `stop()` and writes none. Upstream's SIGTERM test is skipped on Windows. The boot read starts beside the database open.
- Agents (`claude-code/index.ts`, `codex/rollout.ts`, `gemini-cli/history.ts`, `gemini-cli/index.ts`). Upstream's last prompt times, with the fork's imports kept.
- Sessions (`sessions/service.ts`). Upstream records a prompt time on a spawn's prompt. Kept beside the fork's launch options.
- Storage (`StorageBanner.tsx` deleted upstream). The banner is gone. The fork's poll that runs only while the window has focus moved into `StorageToast`.
- Sidebar and phone (`SessionList.tsx`, `SessionRow.tsx`, `session-presentation.ts`, `PhoneSessions.tsx`, `ShellLayout.tsx`). Upstream's text with the fork's `shownStatus`, peer tooltip and peer search put back, no larger. The archived row's unused `lastActive` went, as upstream removed it.
- Queries (`queries.ts`, `worktree-queries.ts`). Upstream's `sidebarCache` and `worktreeInterval`, with the fork's rule that only named queries read on focus. The status cache sync stays in the fork's `use-status-cache-sync.ts`, with upstream's sidebar gate and session refreshes moved into it.
- Previews (`HtmlPreview.tsx`, `MarkdownPreview.tsx`). Upstream's file editor settings with the fork's sanitiser.
- Tests (`fake-ssh.mjs`, `ws-gateway-output.test.ts`, `terminal-gateway.test.ts`, `session-events.test.ts`, `ws-manager.test.ts`, `file-editor-settings.mjs`). Both sides kept. The fake SSH helper reports a listening port only for TCP. The runtime database helper takes grants and a boot id.
- `SPEC.md`. Upstream's text with the fork's paragraphs.

The merge commit also put `windowsHide` on upstream's bulk forward and thumbnail spawns, with `SystemRoot` for the decoder on Windows.

Commits after the merge:

- `d8a0e365`, `test(daemon)`: three migration tests and the restart database fixture expect upstream's 054 to 056 columns.
- `8676d3bf`, `test`: upstream's new test files joined the gate lists: `pty/history-pages`, `pty/pacing` and `pty/worktree-watch` in the daemon list, `serve/ssh-terminal` and `transport/bulk-forward` in the CLI list.
- `e0adda84`, `test(daemon)`: reboot resume beside the switch, the owner loss on a changed boot, and a watched worktree folder that can be removed and its name reused.
- `efc2c409`, `test(daemon)`: a reboot resume at a usage limit launches once and takes no old limit decision.
- `d53337c1`, `fix(web)`: over SSH, chat transcript pages and the move review's preflight read wait with the session lists, not behind sidebar reads.
- `a26eec8d`, `feat(daemon)`: a kept continue message and a switch's prompt record a prompt time.
- `e974f6b8`, `feat(daemon)`: a dispatched peer turn records the child's prompt time.
- `7f0b2728`, `test(web)`: `profile-delete.mjs` closes the 0.6.4 release note, which covered the Settings button.
- `6b83f86a`, `docs(acceptance)`: the peer coverage names the new peer test, which the peer gate check requires.

Where official did the same job, step 3:

- Prompt times in the sidebar and the phone list: adopted official. The chat project home still orders by last activity: a named follow-up.
- Prompt times for messages Puddle sends: official as the base with fork extras. A kept continue message, a switch's prompt and a dispatched peer turn record one through `recordPrompt`. A restart note does not, as upstream records none for it.
- The composer reaching `isTerminalSubmission`: adopted official. `pty/fork-composer-submission.test.ts` shows that both the paste with Enter and the typed line count as a submission.
- `observeInput` and `isTerminalSubmission`: both kept, as different jobs. `observeInput` sets the unattended mark, the peer takeover and the capture burst on any line end. `isTerminalSubmission` sets the prompt time.
- The storage notice: official as the base with fork extras (the focus-only poll).
- Reboot recovery: official as the base with fork extras (the Windows boot identity, the stop requests of Shut down and the switch, new tests). A real Windows restart is a named follow-up.
- The compact overview: official as the base with fork extras (`fork_columns`).
- The SSH bulk channel on a Windows client: adopted official, which does not open it. None of our own added.
- Worktree change notifications on Windows: checked by a test. The artifacts index on the hints is a named follow-up.
- The thumbnail and bulk forward spawns: `windowsHide` added. The build version `git` call is not in this range.

Reboot recovery against the switch, auto continue and the Windows supervisor:

- Upstream's boot identity is `null` on Windows, so upstream runs no reboot recovery there. The fork reads one from the registry: the machine id and the memory manager's boot id, through `reg.exe`, bounded and with no window. So the feature runs on Windows in this tree. The read took 44 to 50 ms on Windows 11 in three runs.
- A Windows owner stops through the `shutdown` request and writes no signal evidence. A Windows reboot loss is therefore known by the changed boot alone. `runtime/controller/reboot-owner-loss.test.ts` kills a real owner and sets its launch record to an earlier boot. A changed boot marks the runtime for one resume. A changed boot after a stop request marks nothing. A loss on the same boot is not a reboot loss and goes through ordinary auto-resume. The mark is taken once and then is gone.
- `sessions/reboot-resume.test.ts` runs the daemon's boot pass with fake agents. A session that was switched comes back once, on the target account. A second pass does nothing. A source runtime of a switch carries a stop request and never comes back. A kept continue message is dropped, as a boot auto-resume drops it, and the resume withdraws an older held decision. An older marked runtime with a newer unmarked one resumes nothing. A runtime marked at a usage limit is not taken by the continue decision, which reads only prepared, running and exited runtimes, and is resumed once on its own account.

Reads over SSH:

- The bundled start read and the compact list. Every session field that chat, the switch state and the peer view read arrives. Upstream leaves out five: `agent_session_ref`, `conversation_id`, `parent_conversation_id`, `git_summary` and `cwd`. The fork list carries `agent_session_ref` back. No web code reads the other four from the list. No view falls back to a request per session. The only request per session in the web is upstream's huddle buffer transport.
- Priority classes for GET requests over SSH: `restore` holds the version, profiles, a project and the project's session list. `sessions` holds the catalogue, `/api/sessions` and, since `d53337c1`, chat transcript pages and the move review's preflight. Everything else is `sidebar`, and previews are `media`. Before the fix, chat pages and the move review waited behind sidebar reads on a slow link.
- Chat entries, switch events and peer events arrive on the WebSocket as session events. Upstream's daemon pacing governs terminal output only, so none of them is paced. Chat sends go through terminal input. POST requests are not queued.

The commute check with 054 to 056 in: `test/db/fork` passed on Windows and Linux. New starting points: upstream at 54, 55 and 56, merged builds at (56, 1) to (56, 14) in place of (53, 1) to (53, 14), and earlier merged builds at (53, 1) to (55, 15), 45 of them. Every one ends at (56, 15).

| System | Set | Runs | Result |
| --- | --- | --- | --- |
| Windows | Typecheck, lint and build at the merge, and after `a26eec8d` | 2 | Exit 0. `e974f6b8` was linted per file |
| Windows | `@puddle/shared`, whole project | 1 | 110 files passed |
| Windows | `@puddle/web`, whole project | 1 | 310 files, 2,873 tests passed |
| Windows | Changed and importing daemon files, then `test/db/fork` | 1 each | 270 files passed after `d8a0e365`. `db/fork` passed |
| Windows | New tests: reboot resume, owner loss, worktree watch, recovery, composer submission, both prompt time files | 1 to 3 each | All pass |
| Windows | Session files of the daemon gate, and peer asks with the move | 1 | 81 files with one failure, `switching-state`, fixed in `a26eec8d`. Then 102 tests passed |
| Windows | Daemon gate list, 685 files, 16 parts | 1 | 685 files passed, 7,785 tests passed and 147 skipped, after one fix (below) |
| Windows | CLI gate list, 77 files, and connector gate list, 15 files | 1 | 711 passed, 6 skipped, and 75 passed |
| Linux in WSL | Typecheck, lint and build at the merge | 1 | Exit 0 |
| Linux in WSL | Daemon, 356 files in chunks | 1 | Known failures and named huddle flakes only, after `d8a0e365` |
| Linux in WSL | Shared and connector, CLI, web | 1 each | 137 files passed, 18 passed, 54 files and 743 tests passed |
| Linux in WSL | Session files (90) and peer files (23) of the daemon, and the new tests | 1 | All pass |
| Linux in WSL | Fork browser checks, headless Chromium | 1 to 2 each | All pass after `7f0b2728`, see below |
| Linux in WSL | Upstream's `test:preview` checks at `b3db9b4a`, 36 | 1 each | 19 fail, every one on the list known since step 2 |

- The whole daemon gate ran in 16 parts at `7f0b2728` and `6b83f86a`, one after another. Part 4 failed in `peers/acceptance-gates.test.ts`: the peer acceptance document did not name the new `peers/fork-ask-prompt-time.test.ts`. `6b83f86a` names it, and part 4 then passed at `6b83f86a`, 43 files. That commit changed a document only, so the other parts stand.
- Fork browser checks: every one passed except two. `profile-delete.mjs` failed because the 0.6.4 release note covered the Settings button, and `7f0b2728` closes it first. `shutdown.mjs` failed its 115 ms settle bound for Settings and the host menu, at 132 and 135 ms. A scratch copy with opaque panels passed (Settings 10 and 101, palette 37 and 93, host menu 18 and 90). The cause is upstream's translucent default: a named follow-up.
- Upstream's checks: none is a new failure. `file-editor-settings.mjs` left the list and now passes. `huddle/canvas/large-graph.browser.mjs` is not in `b3db9b4a`'s list and was not run. The 19: `ripple-fit`, `ripple-seam`, `ripple-styles`, `ripple-interactions`, `ripple-input`, `ripple-mobile`, `pane-drag`, `dirty-peek`, `close.browser`, `duplicates.browser`, `editor-save-conflict`, `appearance-motion`, `ui-quality`, `single-pane`, `rail-focus`, `host-appearance`, `host-peek`, `workspace-transitions` and `workspace-actions`.
- `perf-popups.mjs`, last and twice, medians for mount and settle in milliseconds. As it is: Settings 197 and 147 (6 frames, worst 50), New agent 30 and 95, Layouts 13 and 113, the host menu 19 and 94. The first run of that pair gave Settings 196 and 149, New agent settle 135 and Layouts settle 121. With translucent panels off through a scratch copy: Settings 210 and 112, New agent 26 and 102, Layouts 12 and 100, the host menu 19 and 95, with 17 frames and a worst frame of 17 ms.
- Against step 2, only the Settings mount is more than 20 ms higher: 197 against 144. A pure `b3db9b4a` tree built in WSL from an archive, with the fork's script, measures Settings 218 and 280, New agent 57 and 231, Layouts 13 and 182 and the host menu 19 and 178, and with opaque panels Settings 209 and 200. So the growth is upstream 0.6.4's. A named follow-up.
- `perf-dialogs.mjs` passed (Import mount 75 and 78 ms). `perf-focus.mjs` passed: 4 requests per focus and 0 shell renders.
- `useWallpaperInk` is unchanged from `9f9d74e7` to `b3db9b4a` and to this tree.
- The Linux load before the browser runs was 1.73, 2.18 and 1.50 on 32 cores, with I/O pressure 2.94 and CPU pressure 0.13 over 300 seconds. Before the whole Linux run it was 0.49, 0.64 and 0.60. Another session's jobs were running in WSL and were not touched.
- Upstream test files added in the range, `pty/history-pages`, `pty/pacing`, `pty/worktree-watch`, `serve/ssh-terminal` and `transport/bulk-forward`, all pass on Windows and are in their gate lists. The changed ones were already there. None is outside the Windows gate.

Not verified:

- A real Windows restart, Fast Startup, and a real Linux or macOS reboot. The tests inject boot ids.
- A real SSH link under load. The priority classes rest on a unit test and reading the code.
- `pnpm test:mobile`, `pnpm test:e2e`, `pnpm test:ssh`, macOS, the desktop shell and packaged builds.
- The popup timings on a real GPU.

### Step 4: a2413fbd

Merge commit `758cf599`, `merge(upstream): a2413fbd (after v0.6.4)`. It joins the official repository up to `a2413fbd`, the 23 commits after v0.6.4. They bring native capabilities in place of the Claude Code and Gemini CLI version cutoffs, agent launch panes with drafts and `inputReady`, launch owner checks against a prepared runtime, launch memory admission with `checkDispatch`, build display labels, source builds and the documentation reorganisation. The fork's later commits are listed below.

`PROTOCOL_VERSION` stays 28.120 and the runtime protocol 1.4. No wire shape changed: `checkDispatch` is private and `inputReady` lives in the web.

Conflict groups, 49 files:

- Native capabilities (Claude Code control, headless, index and share, Gemini CLI control, headless and index, Codex launch and lifecycle, `agents/cli-version`). Upstream removed both cutoffs and `checkLifecycleSupport`, and deleted `lifecycle-version.ts` and `version-cache.ts`. They stay removed. The fork's version reads that still need a number moved to `agents/cli-version.ts` on upstream's `foregroundProbe`. Claude Code's prompt hook gate and Gemini CLI's 0.73.0 folder trust stay. Codex picks `--no-daemon` from its help text, with the K25 permission rules on top.
- Launch admission (bootstrap, launcher, huddle launch and their tests). Upstream's `admitRuntimeLaunchMemory` is the base. The fork's contention wait runs inside it. The peer creation caller implements `checkDispatch`.
- Launch owner checks (`sessions/migration/service.ts`, `continue-source.ts`, `sessions/service.ts`). Upstream's `matchesLaunchOwner` with the prepared runtime. The fork's preflight order and kept sign-in answers stay, with upstream's shared check as the fallback.
- Agent launch panes (`Workspace`, `PaneLeaf`, `NewSessionDialog`, `queries`, `ws`). Upstream's panes and `inputReady`. In chat view the chat composer takes the launch draft (`chat/composer/launch-draft.ts`).
- Repositories (`worktrees/manager.ts`). Upstream's open throttle and fetch coalescing. A fetch the user starts never joins an unattended one.
- Runtime and puddlang (`runtime/execution/agent.ts`, `puddlang/service.ts`, daemon `index.ts`). Upstream's text with the fork's imports.
- Build labels (package files, `build-tarball`, `build-cli-tarball`, `test-cli-tarball`, shared `security.ts`). Upstream's `BUILD_VERSION` with the fork's build steps. The Windows smoke check reads `BUILD_VERSION`.
- Tests (jobs, Codex launch and helper, provider status, database migration tests). Upstream's new cases with the fork's Windows skips and fields.
- Huddle kit (shared `huddle/authoring/testing.ts`). Regenerated on Linux. The portable file limit is 512 KiB.
- Documents (`SPEC.md`, `CLAUDE.md`, `PROTOCOL.md`, `CHANGELOG.md`, `phase-7-agents.md`, `.prettierignore`). Upstream's index files. Fork additions moved to topic files under `docs/spec` and `docs/engineering`, fork protocol entries to `packages/shared/protocol/fork.md`, fork acceptance records to `docs/acceptance/workspace` and `docs/acceptance/host`. `docs/README.md` lists every fork document. The changelog keeps upstream's lines first in each category.

The merge commit also put `windowsHide` on upstream's new spawns (source builds, the build label and the host archive test, with their tests).

Commits after the merge:

- `d2a3b5a2`, `fix(daemon)`: upstream binds a resumed conversation only at its session start hook, and that first bind cleared the draft guard. Keys the owner typed before the hook keep it now (peer agents X50). `terminal-report-idle.test.ts` failed before the fix and passes after it.
- `f92f606f`, `test(daemon)`: the limit and resume status fixtures reach full synchronisation at the session start hook, the prompt hook probe test gives its launch an owning terminal, and the ConPTY build test expects upstream's build label step.
- `9083302f`, `test(daemon)`: upstream's two OpenCode launch cases write Windows fakes.
- `8f0c8b08`, `test(cli)`: the POSIX installer snapshot holds upstream's `install.sh`.
- `e292ac3a`, `test(shared)`: the huddle kit asset limit is 512 KiB.
- `741476ed`, `test(web)`: the WebSocket tests import the transport before their cases. The first import took about 6 s on Windows, above the 5 s bound.
- `eff230c1`, `test`: `sessions/runtime/launch-guard` joined the daemon gate list, and the source build, checkout and command tests the CLI list.
- `fab844e6`, `test(daemon)`: the Windows OpenCode 2 fake offers `session.create`. Upstream's V2 bridge loads only when the TUI context has every method it may call, so the fake's bridge never started and the whole gate run failed that case.

Where official did the same job, step 4:

- Launch owner check: official as the base with fork extras. The switch, the continue source and the peer start and move compare through `matchesLaunchOwner` with the prepared runtime. The fork keeps its preflight order.
- `checkDispatch`: adopted official's interface. The peer creation caller implements it: it reruns the authority check and requires the exact runtime it bound for the chat it recorded. `peers/peer-links.test.ts` shows a changed runtime is refused.
- Sign-in checks: official as the base with fork extras. The kept answers (`LoginAnswers`) stay, and upstream's shared check is the fallback. On the switch, continue and peer start flows the kept answer makes one probe where the shared check alone made three.
- Native capabilities: adopted official. The fork's remaining version reads run on `foregroundProbe` through `execAgent`.
- Agent panes and drafts: official as the base with fork extras. In chat view the chat composer owns the draft and keeps its idle-screen check.
- The Windows smoke check: adopted official `readBuildVersion`.
- Launch hand-off copies: adopted official. The fork carries no copy of a hand-off upstream now provides.

Native capabilities against the Claude adapter:

- The agent view variable is set on every launch, resume, sign-in terminal, headless turn and probe, as before (`agents/claude-code/agent-view.test.ts`, 10 tests).
- The prompt hook gate still reads the version, with agent view off, and is off by default (`CLAUDE_PROMPT_HOOKS_FROM` is unset). Its tests pass with the same results.
- The lifecycle floor (2.1.300 for hooks, 2.1.238 for a launch without them, a refusal below) is gone, as upstream decided. The turn hooks are always installed and synchronisation is full once the session start hook binds. A launch is never refused for its version.
- The launcher's options, the recap, the chat stream and the peer helper read no CLI version. The peer helper has its own number in the runtime capabilities.
- Gemini CLI's 0.73.0 folder trust, the Codex K25 permission rules and the Antigravity floors decide the same way through `agents/cli-version.ts` (`cli-version.test.ts` and each adapter's tests).

Agent launch panes against the switch:

- A launch pane opens only from the new session dialogue and from a spawn on another account in the session menu. A switch goes through the move dialogue, not through a launch pane. So a switch cannot show a launch pane.
- A pane's draft is delivered only once the terminal is `inputReady`, the socket open and the replay of its current generation arrived, or by the chat composer through its idle-screen check. Terminal input stays refused through a reattach until the replay arrives.
- The switch, auto continue, move and launch tests of both sides passed on Windows and Linux (see the runs).

Source builds and display labels on Windows:

- `pnpm build` exits 0. Every package writes `BUILD_VERSION`. This clone has release tags only up to v0.5.11, so a build of this tree reports `0.5.11+<commit>`, with `.dirty` when the tree has changes. The release identity (`VERSION`) is 0.6.4. The label is display only and never selects or compares a release.
- `node scripts/build-tarball.mjs --development-node <node.exe>` writes `puddled-v0.6.4-win32-x64.zip`, a development archive that must never be published. Its smoke tests pass: puddled, puddler and the connector report `0.5.11+998e97c.dirty` (built before the merge commit), protocol 28.120 and runtime protocol 1.4.
- `build-cli-tarball.mjs` refuses Windows (`Unsupported CLI platform: win32-x64`), on both sides of the merge. On Linux in WSL it writes `puddle-cli-v0.6.4-linux-x64.tar.gz` from the cached pinned Node.
- A test build that installs over 0.5.29 needs a release version of 0.6.1000 or later (plan section 3), with `PUDDLE_REPO_SLUG` and `PUDDLE_REPO` unset. The host archive takes `--version 0.6.1000`. `build-cli-tarball.mjs` requires its `--version` to equal the CLI package's version, so the CLI needs that version in its package too. Its label still shows `0.5.11+<commit>` unless a local `v0.6.1000` tag is on the commit. No installer was run.

| System | Set | Runs | Result |
| --- | --- | --- | --- |
| Windows | Typecheck, lint and build at the merge, and again after the repairs | 2 | Exit 0. Gate lists daemon 686, CLI 80, connector 15, CLI e2e 5 |
| Windows | `node --test scripts/test/*.test.mjs` | 1 | 1 passed |
| Windows | Daemon gate files that changed, import a changed file, or test the Claude, Gemini, Codex, Antigravity, version, switch, auto continue, move, migration, launch and peer paths, 197 | 1 | 196 passed. `opencode/launch.test.ts` failed on its POSIX fakes, fixed in `9083302f`, then 11 passed |
| Windows | CLI changed and importing files, 39 | 1 | 26 passed. 12 are not on the Windows gate and fail as before (ACL homes, `tar`, `sh`). `posix-invariance` failed on the new `install.sh`, fixed in `8f0c8b08` |
| Windows | `@puddle/shared`, whole project | 1 | 109 passed, 1 skipped, 2 failed: the kit limit (fixed in `e292ac3a`) and the process table case below |
| Windows | Web changed and importing files, 20 | 1 | 18 passed. The two WebSocket files timed out on the first import, fixed in `741476ed`, then 36 tests passed |
| Windows | `build-tarball.mjs --development-node` | 1 | Exit 0, smoke tests passed |
| Windows | Daemon gate list, 686 files, 16 parts, at `eff230c1` | 1 | 685 files passed, 7,805 tests passed and 153 skipped. Part 2 failed in `windows-gemini-opencode-owner.test.ts`, fixed in `fab844e6`. That file then passed 3 times alone and part 2 passed at `fab844e6`, 43 files and 537 tests |
| Linux in WSL | Daemon changed and importing files, 341 | 1 | 314 passed. 6 failed: the known `legacy-transition`, and five fixed in `d2a3b5a2` and `f92f606f`. Those five and 11 neighbours then passed, 16 files and 231 tests |
| Linux in WSL | CLI, shared and web changed and importing files, 78 | 1 | 71 passed, 6 skipped. `cli test/installation/source/file.test.ts` needs `zip`, which WSL lacks |
| Linux in WSL | `build-cli-tarball.mjs` | 1 | Exit 0 |
| Linux in WSL | Whole run at `fab844e6`: setup, typecheck, lint, build, four shards, e2e | 1 | Exit 0 for every step but shard 4, whose vitest run passed (see below). 1,462 files and 14,383 tests passed, 4 tests failed in 3 files. e2e 10 files and 30 tests passed |
| Linux in WSL | Fork browser checks, 57, headless Chromium | 1 to 2 | All pass |
| Linux in WSL | Upstream's `test:preview` checks at `a2413fbd`, 37 | 1 each | 19 fail, every one on the list known since step 2 |
| Linux in WSL | `perf-popups.mjs`, last, as is and with opaque panels | 1 each | Fails its bounds as at step 3, medians within 20 ms of step 3 |

- The whole Linux run's failures: `daemon test/updates/continuity/legacy-transition.test.ts` (2 tests, known on upstream), `cli test/installation/source/file.test.ts` (no `zip` in WSL) and `daemon test/huddle/operations/owner-mailbox.test.ts` ("Huddle adoption observation timed out", a named huddle flake). `owner-mailbox` then passed alone twice. Shard 4's step reported exit 1, while its vitest run ended with 366 files passed and exit 0.
- The shared Windows case `windows-process-table.test.ts`, "stops a prepared worker that is never asked once it has been idle", failed three times of three. With a 100 ms idle bound the table closes before the new process writes its id. The code is unchanged in this step, except a comment, and the file is not on a Windows gate list.
- Fork browser checks: the first pass lost the start of its log, since standard error overwrote it through the WSL bridge. The first 34 checks were run again with the log kept in WSL, and all passed. `shutdown.mjs` passed in 308 s under a 600 s bound: Settings 13 and 98, the palette 40 and 100, the host menu 21 and 92. `perf-dialogs.mjs` passed (Import mount 70 to 74 ms) and `perf-focus.mjs` passed (4 requests per focus, 0 shell renders).
- Upstream's checks: `agent-launch.mjs` and `inline-math.mjs`, new in this range, pass. The 19: `ripple-fit`, `ripple-seam`, `ripple-styles`, `ripple-interactions`, `ripple-input`, `ripple-mobile`, `pane-drag`, `dirty-peek`, `close.browser`, `duplicates.browser`, `editor-save-conflict`, `appearance-motion`, `ui-quality`, `single-pane`, `rail-focus`, `host-appearance`, `host-peek`, `workspace-transitions` and `workspace-actions`.
- `perf-popups.mjs`, medians for mount and settle in milliseconds. As it is: Settings 196 and 148 (6 frames, worst 50), New agent 30 and 96, Layouts 16 and 115, the host menu 26 and 98. With translucent panels off in the WSL copy only: Settings 200 and 109, New agent 27 and 99, Layouts 12 and 99, the host menu 18 and 95, with 17 frames and a worst frame of 17 ms. Against step 3 no median moved more than 20 ms (the host menu mount is 7 ms higher).
- The Linux load before the browser runs was 0.03 on 32 cores, with I/O pressure 0.25 over 300 seconds. Before the whole Linux run it was 0.04, 0.03 and 0.01, with I/O pressure 0.10 and CPU pressure 0.00. Another session's collector loop was running in WSL and was not touched.
- Upstream test files added in the range: `sessions/runtime/launch-guard` is in the daemon gate list, and `cli/source`, `installation/source/build` and `installation/source/checkout` in the CLI list. `installation/source/file` is not, as it needs `zip`, and `scripts/test/build-version.test.mjs` runs under `node --test`.

Not verified:

- A real Claude Code, Gemini CLI, Codex or OpenCode launch through the new capability checks. Fakes only.
- A real Windows install of a 0.6.1000 test build over 0.5.29.
- `pnpm test:mobile`, `pnpm test:e2e`, `pnpm test:ssh`, macOS, the desktop shell and packaged builds.
- `cli test/installation/source/file.test.ts` on Linux: WSL has no `zip` command, and nothing was downloaded.
- The popup timings on a real GPU.

### Step 5: popups, wallpaper ink and the shutdown check

No merge. Four parts left open by steps 2 to 4, on `integration` after `333573ec`. The newest official commit, `ef870991`, changes terminal maths only and repairs none of them, so it was not merged.

Commits:

- `cf56edba`, `fix(web)`: Settings draws its controls on the first frame and each wallpaper scene after it, one per frame. A closed select builds only its chosen option until after the first frame or until it opens. The patterns block skips style and layout until it nears view.
- `678c9b0a`, `fix(web)`: terminal, chat and editor mutations no longer start the wallpaper ink scan.
- `aeac3405`, `fix(web)`: the chat's "Latest" button and reveal line lose their own `backdrop-blur-sm`.
- `f36b98f0`, `test(web)`: `perf-popups.mjs` holds the lead's decision on translucent panels.

Part 1, Settings. The cause was confirmed at the tip with a probe, five opens per section. Appearance mounted in a median of 215 ms, and 1,624 of the dialogue's 1,993 elements were wallpaper scenes (`BackgroundSettings.tsx`, the `LandscapeWallpaper` in each tile). Other sections mounted in 25 to 48 ms. In a React development build each element costs about a millisecond, so the mount follows the element count. With the scenes deferred alone Appearance mounted in 131 ms. Removing the font option lists took it to 105. A CPU profile after the change shows 73 ms of render, 10 ms of dialog focus and 5 ms of overlay style reads.

| Run | Settings mount and settle (ms) | New agent | Layouts | Host menu | Result |
| --- | --- | --- | --- | --- | --- |
| Before, old check, 4 runs | 186 to 199, 141 to 149 | 28 to 29, 96 to 130 | 13 to 15, 97 to 117 | 22 to 25, 101 to 105 | 4 failed |
| Before, new check, 3 runs | 198 to 203, 114 to 117 | 28 to 30, 94 to 95 | 13 to 14, 98 to 100 | 19 to 22, 100 to 102 | 3 failed on Settings |
| After without `content-visibility`, 4 runs | 95, 99, 101, 104 | 25 to 30, 93 to 103 | 13 to 19, 95 to 98 | 19 to 25, 93 to 99 | 2 failed, Settings mount 101 and 104 |
| After, 3 runs | 91 and 104, 89 and 109, 92 and 106 | 26 to 30, 94 to 101 | 13 to 18, 96 to 104 | 21 to 24, 96 to 101 | 3 passed |

All runs after the change have 17 or 18 frames in 300 ms and a worst frame of 17 ms. Two more runs while `content-visibility` was tried gave Settings 94 and 91. `settings-previews.mjs` is new. It failed before the change (11 scenes on the first frame) and passes after it: 0 scenes and the section's controls on the first frame, every tile box unchanged, all 11 scenes in by 930 to 1,032 ms after the click, no scene for `#settings/profile` and none after leaving Appearance before the first frame. The screenshots show the section and the scenes as before. The patterns block is 606.4 px high at 800, 1024, 1440 and 1920 px wide, so its 37.9rem fallback keeps the scroll height.

Part 2, `perf-popups.mjs`. Headless Chromium in WSL reports SwiftShader. The check asserts its bounds with translucent panels off and prints the default appearance. The default in the three final runs: Settings 89 to 95 ms mount and 138 to 141 settle, 5 or 6 frames, worst frame 50 ms. New agent 28 to 30 and 93 to 133, Layouts 13 to 15 and 108 to 114, the host menu 20 to 23 and 98 to 104, with 9 to 14 frames. The last line printed names the mode. The default appearance is unchanged and there is no fork switch for the blur. The overlay audit found the chat's two blurs and no other fork overlay with a backdrop filter. Every other blur in the web package matches official's.

Part 3, `useWallpaperInk`, three runs per case with a wrapped observer in the preview. Terminal output was 40 rows of `.xterm-rows` replaced each frame for 10 s, and the chat stream a word every 50 ms for 10 s, both as DOM mutations.

| Case | Before (ms per second) | After (ms per second) |
| --- | --- | --- |
| Idle, 30 s | 0, no callbacks | 0, no callbacks |
| Terminal burst, DOM renderer | 0.94, 1.06, 1.02 (about 33 callbacks per second) | 0.70, 0.56, 0.61 |
| Streaming chat reply | 1.01, 0.84, 1.38 (20 callbacks per second) | 0.41, 0.47, 0.47 |
| Terminal burst, 10,000 extra elements | 1.10, 0.98 | 0.70, 0.66 |
| Chat reply, 10,000 extra elements | 0.83, 1.18 | 0.28, 0.31 |

The resize observer and the frame sampler made no callbacks in any case.

Part 4, `shutdown.mjs`, whole check with screenshots on.

| Tree | Total | 50 screenshots | Exit |
| --- | --- | --- | --- |
| Tip, 2 runs | 302.1 s, 304.5 s | 6.0 s | 0 |
| `854100fa`, 2 runs | 292.0 s, 291.0 s | 2.8 s | 0 |
| Tip, translucent panels off | 295.7 s | 3.6 s | 0 |
| Final, 2 runs | 304 s, 303 s | not timed | 0 |

Each case is 0.2 to 0.6 s slower at the tip, for example section 1 at 31.9 and 31.4 s against 31.0 and 30.4. The dialog timings did not move: Settings 13 and 94 against 15 and 92, the palette 37 to 38 and 95 to 107 against 39 and 100, the host menu 21 and 98 against 20 and 95. The preview reaches New agent in 1,914 to 1,916 ms against 1,964 to 1,971. So nothing a person waits for got slower. The 13 s come from screenshot drawing (3.2 s), frame-paced waits under translucent panels in software rendering (about 9 s) and other upstream chrome. The product is unchanged and no bound was raised. The first run at `854100fa` failed on vite's first dependency optimisation and was run again.

Runs:

| Where | What | Runs | Result |
| --- | --- | --- | --- |
| Windows | `pnpm typecheck`, `pnpm lint`, `pnpm build` | 2 each | Exit 0, before and after the last change |
| Windows | Web vitest: settings, chat, host, components and the frame queue, 69 files | 2 | 684 passed |
| Linux in WSL | The same 69 files | 2 | 684 passed |
| Linux in WSL | Fork browser checks, 55 under the runner, headless Chromium | 1 | All pass |
| Linux in WSL | `shutdown.mjs` with a 900 s cap | 1, then 1 at the final code | Pass in 304 and 303 s |
| Linux in WSL | `perf-popups.mjs`, last | 1, then 3 at the final code | Failed once at 104 ms before the last change, then 3 passed |
| Linux in WSL | Settings checks again at the final code: `settings-previews`, `overlay-first-frame`, `peers`, `profile-delete`, `perf-dialogs`, `chat-settings` | 1 | All pass |

- The fork list ran before the `content-visibility` change. The checks that open Settings were run again after it.
- Upstream's `host-appearance.mjs` and `ui-quality.mjs` fail at this tip with and without these commits: the pane fill reads `color(srgb 1 1 1 / 0.81)` where the check expects transparent, and `.collapsed-session-list` never shows. They are not fork checks and were not changed.
- The Linux load before the browser runs was 0.4 to 2.2 on 32 cores, with I/O pressure under 0.3 over 300 seconds. Another session's collector loop was sleeping in WSL and was not touched.

Not verified:

- Popup timings and the ink cost on a real GPU, in a release build or in the desktop shell.
- Real terminal data or a real chat stream for the ink cost. Both were simulated as DOM mutations.
- The frame cost of the two removed chat blurs.

### Step 6: official's own browser checks

No merge and no product change. Official's `test:preview` list in `packages/web` has 37 checks. Since step 2, 19 to 21 of them failed here, so nothing checked official's features in the merged tree in a browser. This step found why, check by check, on a pure tree of `a2413fbd` and at the tip, `ac449174`.

How official runs them. `pnpm dev:preview` starts `vite --mode ui-preview` on port 5174. `pnpm test:preview` runs the 37 scripts one after another with `&&`, so it stops at the first failure. Each script reads only `PREVIEW_URL` and launches its own headless Chromium with `chromium.launch()`, so no check leaves state for the next one. Each sets its own viewport. None sets a device scale, so it is 1. The scripts save screenshots under `/private/tmp`, which exists on macOS only, so official runs them on a Mac. Official's CI does not run this list. It runs seven other browser checks on Linux.

Why they failed here. Four things in the WSL runner differ from official's machine. A copy of the lead's runner, `int-browser-official.sh`, sits beside `chat-browser.sh` and closes them:

- Playwright 1.63 launches Chrome for Testing build 1243 (153), which is not installed and was not downloaded. With no preload every check stops at launch. The copy's preload points `chromium.launch` at the installed build 1234 (151) in its headless shell, which is the form official's default launch picks. `chat-browser.sh` uses the full build in new headless mode.
- The `/private/tmp` screenshot paths fail with ENOENT on Linux. On the pure head `ripple.mjs`, `ripple-styles.mjs` and `ripple-agents.mjs` failed that way on the first run. The preload rewrites that prefix to the shots folder. At the tip the fork's copies of these checks already write through `screenshot-path.mjs`, apart from two screenshots late in `host-appearance.mjs`.
- The preview reads `@puddle/shared` and `@puddle/remote-transport` from their `dist` folders. Without `remote-transport`, vite cannot scan dependencies at start and reloads pages while the first checks run: `pane-drag.mjs` failed once at `229c2813` with "Failed to fetch dynamically imported module". The copy builds both packages and opens every page the checks open until vite stops reloading, then runs the checks.
- This machine has system fonts named Ubuntu Sans and Ubuntu Sans Mono, the same names as the app's bundled web fonts. A Mac has neither. With them visible the terminal grid is measured again after the check has read it (157 then 175 columns), and a check that reads the grid once goes stale. `ripple-input.mjs` at `5740593f`, the commit that added it, fails with them and passes without. The copy hides them from Chromium through `FONTCONFIG_FILE`. At the official head this changes no result.

The copy also takes script paths relative to `packages/web`, as official's list names them, because five checks live outside `test/dev`. It runs every script instead of stopping at the first failure. A tree is either the integration clone, mirrored first as `int-browser.sh` does, or a ready pure tree.

To find which commit broke each check, the pure tree was moved through official's history with `git archive` from the object store and an offline install. The lockfile is the same from `229c2813` to the head, and the older trees installed offline from the store. Each "passes at" and "fails at" below is a run with the copy, one run unless counts are given.

| Official check | Pure head | Tip | Cause |
| --- | --- | --- | --- |
| `browser.mjs` | pass | pass | |
| `ripple.mjs` | pass | pass | Needs the screenshot path rewrite. |
| `ripple-fit.mjs` | fail | fail | Stale since `dd083cec`, where Ripple defaults to full coverage: "first native row is fully exposed". 3 of 3 pass at `783feed8`, 0 of 3 at `dd083cec`. |
| `ripple-seam.mjs` | fail, 0 of 5 | fail, 0 of 4 | Intermittent from `dd083cec` (5 of 5 pass at `e4c54f87`, 4 of 5 at `dd083cec`, 3 of 5 at `229c2813`), failing every run by `86ea5f0c` (0 of 4). |
| `ripple-styles.mjs` | fail | fail | Since `889581cb` (Puddle 4 and 6 presets) its style wait times out. Passes at `86ea5f0c`. |
| `ripple-agents.mjs` | pass | pass | Needs the screenshot path rewrite. |
| `ripple-interactions.mjs` | fail | fail | Stale since `dd083cec`: "Working has a breathing row" reads a negative gap. 3 of 3 pass at `e4c54f87`, 0 of 3 at `dd083cec`. |
| `terminal/links/embedded-file.browser.mjs` | pass | pass | |
| `ripple-input.mjs` | fail | fail | Since `5b34c36d` the live input projection does not appear after the boundary drag. Passes at `6ce2285a`. Needs the system fonts hidden. |
| `ripple-boundary.mjs` | pass | pass | |
| `ripple-mobile.mjs` | fail | fail | Since `889581cb` the boundary handle is under the 44 px it asks for. Passes at `86ea5f0c`. |
| `inline-math.mjs` | pass | pass | |
| `pane-drag.mjs` | fail | fail | Files row, see below. |
| `terminal/divider-resize.browser.mjs` | pass | pass | |
| `dirty-peek.mjs` | fail | fail | Files row. |
| `workspace/tabs/close/close.browser.mjs` | fail | fail | Files row. |
| `workspace/tabs/close/duplicates.browser.mjs` | fail | fail | Files row. |
| `editor-save-conflict.mjs` | fail | fail | Files row. |
| `appearance-motion.mjs` | fail | fail | Since `18fdcd39` the Navigators group and its Worktrees button are gone. |
| `ui-quality.mjs` | fail | fail | `18fdcd39` broke it, `7cbe4a4d` repaired it, `819a6b48` broke it again, and since `53b27fc4` `.collapsed-session-list` never shows. |
| `single-pane.mjs` | fail | fail | Files row. |
| `file-editor-settings.mjs` | pass | pass | Official opened the Files tool in it in `110737cf`. |
| `tex-highlighting.mjs` | pass | pass | |
| `rail-focus.mjs` | fail | fail | Files row. Its earlier selection check under a frozen animation also fails about one run in five (1 of 5 at `229c2813`, 1 of 3 at the head). |
| `host-appearance.mjs` | fail | fail | Since `cb5a4f2c` the terminal's scroll layer reads `color(srgb 1 1 1 / 0.81)` where the check expects transparent. Passes at `262297d1` and 2 of 2 at `5273bde1`. |
| `header-menus.mjs` | pass | pass | |
| `host-picker.mjs` | pass | pass | |
| `host-peek.mjs` | fail | fail | Files row. Behind it, since `8e21b087` added Ripple, the settings it lists hold `ripple-enabled`, which it does not expect. |
| `workspace-compilation.mjs` | pass | pass | |
| `eager-compilation.mjs` | pass | pass | |
| `workspace-transitions.mjs` | fail | fail | Since `53b27fc4`, which shows the current project's sessions by default, another project's session group never shows. Passes at `0084ee52`. |
| `workspace-motion.mjs` | pass | pass | |
| `workspace-actions.mjs` | fail | fail | Since `53b27fc4` the session row is drawn twice, in the status bar and the list, so its click is ambiguous. It failed in other ways from `9b819eb2` on. Passes at `9f04a431`. |
| `agent-launch.mjs` | pass | pass | |
| `explorer-actions.mjs` | fail | pass | Official's fixture has no router since `71db07f3`, so the tree never renders. The fork's `0eb962d6` gives it one. |
| `native-conversations.mjs` | pass | pass | |
| `changes/restore.browser.mjs` | pass | pass | |

The Files row. The eight checks marked so wait for `[data-path="README.md"]` or `[data-path="package.json"]`, a file row in the Files tool's tree. `18fdcd39` ("Bring Project Dock and the left tool rail to the main workspace") opens the Sessions tool at load and leaves Files closed. All eight pass at its parent `229c2813` and fail at `18fdcd39`. Official changed `browser.mjs` in that commit to press "Show files", and `file-editor-settings.mjs` later, but no other check. They are stale on the official head, so they are official's to repair, and they were not changed here.

So every failure at the head is a stale check or a product change in official's history, and the runner now adds none. Every check that passes at the head passes at the tip. The 19 failures at the tip are the head's 20 less `explorer-actions.mjs`, each with the same failure text. The merges lost none of them.

`huddle/canvas/large-graph.browser.mjs` was on step 2's list but is not in official's `test:preview` list. It fails the same way at the head and the tip, waiting for an input port button, and its cause was not looked for.

Runs, all in WSL with headless Chromium and the copy unless said:

| Tree | What | Runs | Result |
| --- | --- | --- | --- |
| Pure `a2413fbd` | The 37, system fonts visible | 1 | 17 pass, 20 fail |
| Pure `a2413fbd` | The 37, final copy | 1 | 17 pass, 20 fail, the same checks |
| Tip `ac449174` | The 37, final copy | 1 | 18 pass, 19 fail |
| Tip `ac449174` | The 18 that pass, again | 1 | 18 pass |
| Tip and pure head | `ripple-seam.mjs` | 4 and 5 | 0 pass |
| Older official commits | Bisection and own-commit runs, 25 commits | about 80 checks | As in the table |
| Tip and pure head | `large-graph.browser.mjs` | 1 each | Fail |

The WSL load before the runs was 0.1 to 1.3 on 32 cores, with no CPU or I/O pressure. Another session's collector loop was sleeping in WSL and was not touched.

Not verified:

- The checks on official's macOS machine, with its fonts and Chrome 153. Every result here is Chrome 151 on Linux.
- The later steps of each failing check, behind its first failure. `workspace-actions.mjs`, for one, presses Meta with a digit, which the app reads as Control on Linux.

### Fix-up after the check (2026-12-31)

No merge. The check at `6f1fac2e` reported six findings. Each was checked again before any change.

- A 0.6.1000 Windows archive never completes its first launch. The symptom is real, the reading was not. The e2e wait built its message when it began, so it showed no output. A probe that listed the home and the output every 15 s found the CLI had exited 1 within 15 s: `installing puddled 0.6.4 on this machine`, then `archive version metadata mismatch`. The CLI asks every launch and install for the release it pins, its own 0.6.4, and the installer refuses an archive that holds another release. `install.sh` does the same on POSIX ("staged version mismatch"). The release ledger plays no part. `f96b0ddd` names both releases in the refusal and points to `puddle upgrade daemon --tarball`. The three Windows e2e files whose wait names a launch's output now read it when the wait ends. The new installer case failed first on the old message.
- The naming rule conflicted with the build scripts. Real. Plan section 3 now keeps the CLI and the first e2e archive at 0.6.4 and names only host archives installed with `puddle upgrade daemon --tarball` 0.6.1000 and later, the e2e upgrade archive included. No build refuses 0.6.4, because the e2e list needs it. The whole Windows e2e list passed with 0.6.4 first and 0.6.1000 as the upgrade.
- Upstream's `cli test/installation/source/file.test.ts` outside the gate. Real, with a product fault behind it. `3c824a90` runs System32's `tar.exe` for a supplied archive on Windows, through the fork's `installation/source/fork-tar.ts` and one call in upstream's `file.ts`, and reads its CRLF listing with LF line ends. `fork-file-tar.test.ts` failed first with GNU tar's "Cannot connect to C: resolve failed", then with the CRLF listing, and passes now. It joined the CLI gate list, now 81 files.
- Two lead commits lack the Co-Authored-By line. Rejected. `bf3fc69a` and `7833b8f1` both end with a Co-Authored-By line. It names the lead session's model, not the line the other commits give. Every one of the 45 first-parent fork commits from `ff0b330d` to `6f1fac2e` has the line.
- A broken link to the Windows port status report. Real, and older than this batch. The report exists only on the old port's ref. `docs/engineering/host/windows-native.md` now links the Windows acceptance record, which holds the list of what is not verified.
- The checker's own conduct. Nothing to change.

Outside the Windows gate: `cli test/installation/source/file.test.ts`. Its fixtures build archives with the `tar` and `zip` found on `PATH` (Git's GNU tar reads `C:` as a host, and Windows has no `zip`). It failed 6 of 6 at the fixture on Windows once after the fix, and passes 5 of 6 on Linux, where WSL has no `zip`. `fork-file-tar.test.ts` covers the product path on Windows.

| System | What | Runs | Result |
| --- | --- | --- | --- |
| Windows | `windows-local.test.ts` with the checker's 0.6.1000 archive, before the change | 1 | Failed at 180 s, message with no output |
| Windows | A probe copy of it, snapshots every 15 s | 1 | CLI exit 1 at under 15 s, the mismatch printed, no supervisor started |
| Windows | New installer case, before and after the message change | 1 each | Failed on the message, then passed |
| Windows | `fork-file-tar.test.ts` before the seam, with the CRLF listing, after | 1 each | GNU tar error, "not a Puddle host archive", pass |
| Windows | `windows-installer`, `fork-file-tar`, source `build`, `checkout` and `cli/source` | 5 | 49 passed, 1 skipped each run |
| Windows | Upstream's `source/file.test.ts` after the fix | 1 | 6 of 6 fail at the fixture |
| Windows | `windows-local.test.ts` with 0.6.1000 after the change | 1 | Fails at 180 s, the message now holds the CLI's output |
| Windows | `windows-local.test.ts`, A 0.6.4 | 5 | Pass, 98 to 100 s |
| Windows | `windows-shutdown.test.ts`, A 0.6.4 | 5 | Pass, 115 to 118 s |
| Windows | `windows-history-workers.test.ts`, A 0.6.4 | 5 | 3 of 3 tests each run, 171 to 173 s |
| Windows | `windows-upgrade.test.ts`, A 0.6.4, B 0.6.1000 | 1 | Pass, 87 s |
| Windows | `windows-removal.test.ts`, A 0.6.4 | 1 | Pass, 138 s |
| Windows | Typecheck, lint and build on the tree of the two fix commits | 1 | Exit 0. Gate lists daemon 686, CLI 81, connector 15, CLI e2e 5 |
| Linux in WSL | The six CLI files above | 1 | 4 passed, `windows-installer` skipped, `file.test.ts` 5 of 6 (no `zip`) |
| Linux in WSL | Build, then `pnpm test:e2e` | 1 | 10 files and 30 tests passed, 6 skipped |
| Windows | Daemon gate list, 686 files, 16 parts, at `3c824a90` | 1 | 686 files passed, 7,806 tests passed and 153 skipped, 64 minutes |
| Linux in WSL | Fork browser checks, 55, in 8 batches | 1 | All 8 batches exit 0 with no failure. The first script of three batches lost its output to the WSL bridge, so 5 are known by exit code only |
| Linux in WSL | `shutdown.mjs`, with a scratch runner copy capped at 900 s | 1 | Pass. Settings 10 and 101, the palette 36 and 95, the host menu 18 and 91 |
| Linux in WSL | `perf-popups.mjs`, last | 1 | Pass, translucent panels off under software rendering. Settings 88 and 107, New agent 24 and 103, Layouts 14 and 94, the host menu 21 and 99, 17 frames, worst 17 ms |

The WSL load before the browser runs was 2.02 on 32 cores, with I/O pressure 0.02 and CPU pressure 0.15 over 300 seconds. The other session's jobs in WSL were not touched. No web code changed in this fix-up.

Not verified:

- A launch from a CLI built at 0.6.1000. No build of this batch changes a package version.
- `puddle install` from a supplied `.tar.gz` through the real runner and a real SSH host from Windows. The new test drives `prepareInstallFile` with System32's `tar.exe` and a local archive only.
- A supplied archive whose path holds characters outside the ANSI code page, which `tar.exe` reads its arguments in.
- macOS and the POSIX installer's refusal message, which was read, not run.

## Database track hardening

No merge. An adversarial review of `08b5e3d5` ("give the fork its own migration track") reported findings F1 to F11. This section records what each became. Every new test was run against the code before its fix and seen failing.

### F7 and F8: the kept copy

- F7. An entry already at `puddle.db.before-fork-track-<n>` is checked before it is trusted. A folder, a link, an empty file, a legacy file of another version or a file that fails the checks below refuses the open before any write, naming the path and saying to move it. A valid copy with the database's row counts is reused. A valid copy of another state of the file is kept, and the copy goes to `.2`, then up to `.9`. A matching numbered copy is reused, so a restart loop adds none. Past `.9` the open refuses. Leftover `.partial` copies of every name and their `-wal`, `-shm` and `-journal` files are removed at the next open.
- F8. Before the rename the new copy must answer `ok` to `PRAGMA quick_check`, classify as the same legacy file and hold the source's row count in every table. A copy that fails is removed and the open is refused with the database unbridged.
- `VACUUM INTO` writes its copy in rollback mode (header bytes 18 and 19 read 1 and 1 with the bundled SQLite), so the check's read-only open makes no `-wal` or `-shm` beside it. The review had inferred it might.
- Tests in `test/db/fork/kept-copy.test.ts`: seven for F7 (an empty file, a folder, a legacy file of another version, a valid copy of another state, a restart loop, the bound, leftovers) and two for F8 (a copy that fails `quick_check`, a copy with an extra row). Before the fix all nine failed: six as "the open was not refused", one with "unable to open database file" (no `.2` was written), one with no `.2` after the restart loop and one with the leftovers still present.

### F3: what a refusal or an inspection leaves unchanged

- Wording only. The SPEC topic, the CHANGELOG line of the migration track, the P1 entry above, the plan's section 1.2 and the comments of `db/fork/open.ts` and `refusals.test.ts` now say what the code does. A refused or inspected file keeps its logical content and both header words. A read-only inspection may create `-shm`, and `-wal` when none exists. A refusal raised after the read-write connection opened may checkpoint committed frames into the main file when that connection closes.
- Two tests assert that claim, not a byte-identical folder. `read-only.test.ts` reads a cleanly closed WAL file with no `-wal` through `readDatabaseFileSchema`: rows and header words match what the writer read before it closed, and only `puddle.db-wal` or `puddle.db-shm` may appear. `refusals.test.ts` refuses host maintenance on a (55, 15) file whose last row sits in committed log frames: rows and header words are unchanged.
- The code was right and both tests pass against it. To see them fail, the code was changed for one run and then restored from a saved copy: `readDatabaseFileSchema` opened read-write and deleted the `repos` rows, and `openDatabase` ran upstream's migrations before the maintenance check. Both tests failed, the second on `user_version` 56 against 55.

### F1 and F5: Windows upgrade readings

- F1. A single counter of 53 up to `UPSTREAM_SCHEMA_CEILING` (56) with `application_id` 0 may be official or legacy. `requireCeiling` refuses a single-ceiling candidate for it with a message that says so, and reads it as (n, n - 52) for a pair candidate, so the candidate must fit both. The lower bound before the stop carries the ambiguity too, so the refusal comes before the stop. 57 to 67 still read as legacy. The constant lives in `shared/installation/fork-schema.ts`, and `compare.test.ts` keeps it equal to `DATABASE_SCHEMA_VERSION`. A merge that brings upstream migrations moves it. An official file from a newer official build than this release (57 or more) still reads as legacy on Windows. Its daemon refuses it at start, after the stop.
- F5. While the header is still a legacy single counter, `lowerBound` keeps that single reading beside the running release's pair, so a rollback to a pre-merge build is admitted before the stop. A pair candidate still compares the running pair. The exact reading after the stop is checked as before.
- One existing expectation changed with F5: `lowerBound` of legacy 67 under a merged running release now also carries `single: 67`.
- Tests in `windows-upgrade.test.ts`: four for F1 and two for F5, plus one that 57 and 67 still read as legacy. Before the fix five failed: the single candidate was admitted for 53 to 56, the (52, 15) candidate was admitted for 56, the whole upgrade ran to its selection with no refusal, and the F5 lower bound and rollback were refused with "does not know the fork database track". The guard for 57 and 67 passed before and after. The daemon's tie test failed first with the constant missing (`undefined` against 56).

### F9: official migrations name no fork marker

- `test/db/fork/official-names.test.ts` reads every official migration source under `db/migrations/` as text. It fails when one names a marker table anywhere, or names a marker column in a statement that creates or alters that column's table. A second case applies every official migration to a fresh file and checks that none of the fifteen markers exists. Three more cases copy the folder to a temporary directory, add a marker name to the copy's last migration and check that the reader finds it. Official files were not edited.
- The guard passes on the official migrations 001 to 056. To see its own assertion fail, a temporary test file (not committed) ran it on a temporary copy of the folder with `ALTER TABLE sessions ADD COLUMN agent_model TEXT` appended to 056: it failed with `056-runtime-reboot-resume.ts: sessions.agent_model`.
- The file joined the Windows daemon gate list, now 687 files.

### F10: the commute test with official 053 to 056

- The commute test compared schema only, and at P1 it had no upstream migration above 052 to commute with. With 053 to 056 in the tree it runs them: a new case asserts that its upstream list is exactly the official migrations above 052 and is not empty. The verbose run lists "have upstream migrations above the base to commute with", "commute", "keep every seeded row in both orders and end with the same rows", "fail the data check when an upstream backfill reads what the fork track adds", the sessions rebuild case and the insert-by-position check, six passed and none skipped.
- Extended with data: one row is seeded in every table of the 052 base file (39 tables), once, and both orders start from copies of that file. Every seeded row survives both orders on the columns it had, and both orders end with the same rows, compared with each row's columns in name order. With the real migrations it passes, so 053 to 056 and F01 to F15 commute with data as well as schema.
- The data comparison was seen failing in two ways. Its first form seeded each order's file separately, and triggers wrote different times and random epochs into the two seeds, so it failed. It now seeds once. A synthetic upstream backfill that reads the column count of `sessions` gives different rows in the two orders, and that case asserts the failure.

### F2: going back to an earlier fork build

- A known limit, recorded in the SPEC topic ("Going back to an earlier fork build") and as a CHANGELOG line under Daemon, Changed. This release's CLI, preflight and worker refuse a candidate without fork metadata once the fork counter is above 0. An earlier CLI or update check compares only `user_version` with the candidate's 67, and an earlier checkpoint parser strips `fork_schema_version` (read at `7833b8f1`: the checkpoint's `daemon` object is `.strip()`). So such a reader may accept the earlier build, whose daemon then refuses to start after the running one has stopped.
- What the earlier build's migrations do, checked with a temporary test (not committed) that ran the old single-counter list on merged fixtures: on (52, 15) and (52, 3) the old 053 stopped at "table runtime_limits already exists", and on (56, 15) the old 057 stopped at "duplicate column name: continue_pending". Each rolled back with rows and both header words unchanged. On (56, 4) and (56, 2), states only a crash part way through the fork track leaves, the old 057 to 067 all ran and the file ended at `user_version` 67 with its fork counter unchanged, which this release refuses as newer. Corrected after the check: these four fixtures missed the rest of the rule, which "Fix-up after the check" below states and a committed test now checks on every pair.
- The way back that exists: select this release again after a refused start, or, for a home that was bridged, put the kept copy in place of `puddle.db` by hand with the daemon stopped. The copy holds nothing written since the bridge. A home a merged build created, or an official one, has no way back to an earlier fork build.

### F4, F6 and F11: follow-ups

- Each has a one-line entry in the follow-ups of `docs/roadmap/upstream-merge.md`: the unchecked write-ahead log frame checksums of the Windows reader (F4), the missing repair for mixed files (F6) and host removal refusing a legacy file no open has bridged (F11). No code changed for them.

### Runs

Commits `afa4dd7c` (F7, F8), `7ae0d3e8` (F3), `04afc396` (F1, F5), `ce5a2a64` (F9), `61fabc23` (F10) and `be4ffb6b` (F2 and the follow-ups). No wire shape changed, so `PROTOCOL_VERSION` did not. `UPSTREAM_SCHEMA_CEILING` is a new exported constant of the shared package, not a wire shape. The gates ran at `be4ffb6b`. Only this record changed after them.

| System | What | Runs | Result |
| --- | --- | --- | --- |
| Windows | Typecheck, lint and build | 1 | Exit 0. Gate lists daemon 687, CLI 81, connector 15, CLI e2e 5 |
| Windows | `test/db/fork/`, 9 files | 3 | 178 passed and 1 skipped, each run, about 5.5 minutes each |
| Windows | `windows-upgrade.test.ts` | 3 | 44 passed, each run |
| Windows | CLI gate list, 81 files | 1 | 81 files passed, 745 tests passed, 6 skipped |
| Windows | Daemon gate list, 687 files, 16 parts | 1 | 687 files passed, 7,826 tests passed and 153 skipped, 63 minutes |
| Linux in WSL | Setup and typecheck | 1 | Exit 0 |
| Linux in WSL | `test/db/`, 24 files with the 9 of `test/db/fork/` | 1 | 229 passed, none skipped |
| Linux in WSL | `windows-upgrade`, `windows-upgrade-home`, `windows-upgrade-routing` and `sqlite-schema` CLI files | 1 | 3 files passed and 1 skipped, 63 tests passed and 15 skipped |
| Linux in WSL | `test/dev/inline-math.mjs` through `int-browser-official.sh`, for the `ef870991` merge | 1 | Passed in 5 s |

- The one Windows skip in `test/db/fork/` is the kept copy's file mode, which Windows does not keep. It runs on Linux.
- The WSL load before the Linux runs was 0.13 with I/O pressure 0.03 over 300 seconds. Before the browser check it was 1.69, with I/O pressure 1.01 over 10 seconds and 53 over 300 seconds after the Linux test run. The other session's jobs in WSL were not touched.

### Not verified

- A real legacy home, a real Windows upgrade and a real downgrade. Every database was a seeded temporary file.
- An earlier fork build's CLI, preflight or daemon. F2 was checked with the old single-counter migration list on fixtures, and its readers were read, not run.
- On Windows, an official database from an official build newer than this release (57 or more) still reads as a legacy fork file, and its daemon refuses it only at start, after the stop.
- `quick_check` is not `integrity_check`: it does not compare indexes with their tables. Row counts, not row contents, decide whether a copy found at the name matches. Changed after the check: a digest of every row's values decides too (see "Fix-up after the check" below).
- A kill during `VACUUM INTO` or the rename, power loss, and two openers at once (F10's kill-test gaps). Only the leftovers such a stop would leave were tested.
- macOS, the whole Linux daemon list and the e2e harnesses at this tip.

### Fix-up after the check

An adversarial check of the hardening above reported three findings. Each was reproduced before it was fixed.

- F2's rule was recorded wrongly. An exploration (a temporary test, deleted afterwards) stopped a real `openDatabase` after every step of a fresh home, an official 052 home and seeded legacy files of 53 to 67, then ran the old single-counter list one transaction per migration. Stops inside upstream's 053 to 056 of a legacy 53, 54 or 55 file leave (53, 1), (54, 2) and (55, 3), where the old list runs to 67. A legacy 53 file stopped after upstream 056 leaves (56, 1), and a fresh or official home stopped before F01 leaves (56, 0). There the old 057 commits and the old 058 fails with "no such table: auto_continue_attempts" on every start, leaving 57, which this release refuses as newer on (57, 1) and as mixed on (57, 0). A fresh home stopped after upstream 053 runs to 67 and is refused as mixed. So the earlier build gets past its first migration whenever the fork counter n is at most u - 52, for any upstream counter u from 53 to 56, not only on (56, n) with n below 5. The SPEC topic, the CHANGELOG line and this record's F2 entry now state that rule.
- `test/db/fork/earlier-build.test.ts` checks it on every pair this release can leave, upstream 52 to 56 with fork 0 to 15: when n is above u - 52 the old first migration rolls back with rows, schema and both header words unchanged and this release opens the file again, at (52, 0) the old list runs to 67 and this release bridges it, and otherwise the old build gets past its first migration and this release refuses what it left. It joins the Windows daemon gate list. Written to the rule recorded before, it failed 11 of its 81 cases: (53, 0), (53, 1), (54, 0) to (54, 2), (55, 0) to (55, 3), (56, 0) and (56, 1), the first ten with "expected 14 (or 3, 13, 2, 12) to be 0" migrations run and (56, 1) with "58: no such table: auto_continue_attempts" where all were to succeed.
- The F5 fix did not cover a header still at a single counter of 52 or below, as a merged open that failed inside upstream 053 leaves it. `lowerBound` kept the header's single reading only when its fork counter was above 0, so with a merged release at (56, 15) running, a rollback to a pre-merge build that would open the file unchanged was refused before the stop with "does not know the fork database track". It now keeps the header's single reading whenever it has one. Two tests in `windows-upgrade.test.ts`, the lower bound at 40 and 52 with a single-67 candidate admitted and a lower one refused, and a whole upgrade from a header at 52 that reaches its selection, failed before the fix, the first with `single` missing from the bound and the second with "puddled 2.0.0 does not know the fork database track, and this host's database is at schema (56, 15)".
- A copy found at the name matched on equal row counts even when its rows differed. Through the real `openDatabase`, a seeded legacy 60 file was opened with a stop inside the bridge, which wrote the kept copy, and its `repos` path was then updated on the still-legacy file, as an earlier build using it again would. The next open found the old copy matching, wrote no `.2` and bridged, so the only kept copy lacked the edit. Both the copy found at the name and a new copy are now compared by count and by a digest of every row in each table: SHA-256 over each row's values with their storage classes, summed modulo 2^256 so row order does not matter, since `VACUUM INTO` may renumber rowids. A copy found with other rows leads to a numbered copy, inside the existing `.9` bound, and a new copy with other rows is removed and refused. This goes beyond the lead's rule for F7, which named row counts and header words. It runs only while the file is legacy, once before its bridge. Two tests in `kept-copy.test.ts` failed against the code before the fix: the edited file wrote no `.2` ("unable to open database file" reading it), and a new copy with one path changed during the copy was kept ("the open was not refused").
- Commits `fd5bef59` (F2's rule and its test), `b7f6e4c1` (the lower bound at 52 or below) and `1882e260` (the row digest). No wire shape changed, so `PROTOCOL_VERSION` did not. The gates ran at `1882e260`. Only this record changed after them.

| System | What | Runs | Result |
| --- | --- | --- | --- |
| Windows | Typecheck, lint and build | 1 | Exit 0. Gate lists daemon 688, CLI 81, connector 15, CLI e2e 5 |
| Windows | `test/db/fork/`, 10 files | 3 | 261 passed and 1 skipped, each run, about 6.2 to 6.5 minutes each |
| Windows | `windows-upgrade.test.ts` | 3 | 46 passed, each run |
| Windows | CLI gate list, 81 files | 1 | 81 files passed, 747 tests passed, 6 skipped |
| Windows | Daemon gate list, 688 files, 16 parts | 1 | 688 files passed, 7,909 tests passed and 153 skipped, 62 minutes |

- Not verified: an earlier fork build itself. The rule is checked with the old single-counter migration list on fixtures, not with a pre-merge daemon, and whether a pre-merge daemon runs on a file it migrated to 67 without some fork tables was not tried. The Linux runs were not repeated for this fix-up.

## Fork protocol counter

The design is `docs/roadmap/fork-protocol-counter.md`. It is built in the commits of its section 7, and this section records each as it lands. No build from these commits is installed anywhere.

### Commits 1 and 2: the shared modules and the release metadata reader (2027-01-01)

- Commit `e0f87cd6` adds `fork/protocol.ts`, `fork/legacy.ts` and `fork/floors.ts` to the shared package, exported and used by nothing, so no behaviour changes. Its tests are `test/fork/protocol.test.ts`, `legacy.test.ts` (one row per build of the design's 5.7, the N' gate cases and the fail-safe) and `floors.test.ts`. The fail-safe is a separate function in `fork/legacy.ts`, which `supportsApplicationFeature` calls only from commit 3, and the tripwires for the 119 and 120 rules come with commit 3 too, since `PROTOCOL_VERSION` is still 28.120 here.
- Commit 2 lets `FORK_CAPABILITIES.json` carry an optional `protocol: { fork }`. The outer object and `protocol` drop unknown keys, `database` stays strict, and `version` must still match `HOST_CAPABILITIES.json`. Nothing writes the field yet. Its tests are `packages/shared/test/installation/fork-capabilities.test.ts` (the schema and `readInstalledForkCapabilities`) and `packages/cli/test/installation/windows-release-metadata.test.ts` (the Windows `releaseForkCeiling`), which joins the CLI gate list.
- Seen failing first. Before commit 1 the three `test/fork/` files failed to load, the modules being absent. Before commit 2, 6 of the 12 shared tests and 2 of the 7 CLI tests failed: the field and unknown outer keys were refused, and a mismatched file with the field failed on the field before its version.
- Tests that pass against the old code too were checked by changing the code for one run and restoring it from a saved copy. Without the 120 rule, the pre-merge rule, the 119 rule, the explicit counter, the major check of `supportsForkFeature` or with the fail-safe moved to 38, at least one commit 1 test failed each time. A non-strict `database`, no version binding, a strict `protocol`, an unchecked counter, a required `protocol` and a missing file read as a pair each failed the commit 2 tests.

| System | What | Runs | Result |
| --- | --- | --- | --- |
| Windows | `test/fork/` and the two old floor and gap files | 1 | 5 files, 65 passed |
| Windows | The whole shared project | 1 | 114 files passed, 974 tests passed and 17 skipped, 1 failed |
| Windows | `fork-capabilities.test.ts`, `windows-release-metadata.test.ts`, `windows-upgrade.test.ts` and `windows-upgrade-home.test.ts` | 1 | 12 shared and 68 CLI tests passed |
| Windows | `db/fork/compare`, `updates/preflight/compatibility`, `runtime/lifecycle/release` and `updates/recovery/shutdown` daemon files | 1 | Passed, with one file skipped |
| Windows | `tsc -b` of shared, remote-transport, connector, remote, daemon and CLI, and the gate list check | 1 | Exit 0. Gate lists daemon 693, CLI 82, connector 15, CLI e2e 5 |
| Linux in WSL | Typecheck and lint | 1 | Exit 0 |
| Linux in WSL | The same shared files with `fork-capabilities.test.ts` | 1 | 6 files, 77 passed |
| Linux in WSL | The same CLI files | 1 | 2 files passed and 1 skipped, 53 passed and 15 skipped |
| Linux in WSL | The same daemon files with `huddle/controller/updates.test.ts` | 1 | 4 files passed and 1 skipped, 48 passed and 1 skipped |

- The one shared failure is `processes/windows-process-table.test.ts`, "stops a prepared worker that is never asked once it has been idle" ("the fake worker did not start"). It failed the same way alone twice, and again with the shared sources of both commits put back to `9e5d3625` for one run, so these commits did not cause it.
- `huddle/controller/updates.test.ts` is not on the Windows gate list and timed out there in its fixture, so it ran on Linux only.
- `pnpm` does not run on this Windows machine (the pinned 11.13.0 is refused as a broken release), so the Windows typecheck ran `tsc -b` directly and the full `pnpm typecheck` and `pnpm lint` ran in WSL.
- Not run: the whole Windows daemon gate list, the whole CLI gate list and the whole Linux run. The WSL load before the Linux runs was 2.27, with no other session's job running.

### Commit 3: the switch to fork 121 (2027-01-02)

- `PROTOCOL_VERSION` is 28.46 and `FORK_PROTOCOL_VERSION` 121. `GET /api/version` and the host control replies report `protocol.fork` through `daemonVersionResponse`, and `--fork-capabilities` writes `protocol: { fork: 121 }`. `supportsApplicationFeature` refuses official floors from 28.37 on to a peer object that no reader normalised. `application-gap.ts` and its test are gone.
- Readers that feed gates normalise with `readPeerVersion`: the one web `['version']` fetcher, `DaemonClient.version()`, host control's new `peer` and the five remote and host update parses. Offline gates read release metadata through `releasePeerProtocol` and the CLI's `selectedHostProtocol`. The Windows supervisor passes `SELF_PROTOCOL`. All 53 fork floor constants are `{ fork: n }` behind `supportsForkFeature`.
- Tests: `shared/test/helpers/version.ts` builds every version response of the design's Appendix C. New files are `shared/test/fork/release.test.ts`, `fork/wire.test.ts`, `connector/test/version-relay.test.ts`, `cli/test/connection/daemon-client-version.test.ts`, `web/test/lib/queries/daemon-version.test.ts` and `daemon/test/supervision/windows/shutdown-peer.test.ts`, which joins the Windows daemon gate list. The floor check gains the 119 and 120 tripwires, the reader and producer checks, and the fork.md record check.
- Official files that differ from `ef870991` in this commit: the six readers of the design's 5.1, `api/connection/version.ts`, `routes/version.ts`, the tests `cli/test/connection/handshake.test.ts` and `shared/test/control/update-authority.test.ts`, and the web e2e fixtures `desktop-notifications.tsx` and `file-manager.tsx`.
- Seen failing first: every source file of the commit was put back to `16193bdb` for one run and then restored, with the diff compared byte for byte before and after. Against the old code the shared project failed 52 tests (every new or changed protocol test among them), the 46 changed web files 45 tests, the 19 changed CLI files 33 tests, the connector relay test, and in the daemon `app.test`, `compare.test`, `shutdown-peer` and one `windows-daemon` case. Six floor-check tripwires that passed on the old code each failed once against an injected violation, which was removed afterwards.
- The documents moved with the code: `PROTOCOL.md` has a section "This fork" with the merge rule for raw comparisons, `protocol/fork.md` a new Numbering section and the fork 121 entry, and `CLAUDE.md` the protocol line. Every fork 28.n in `docs/spec`, `docs/engineering`, `docs/guides` and the rolling `CHANGELOG.md` now reads fork n, and grep 3 of the design over those three folders finds nothing.

| System | What | Runs | Result |
| --- | --- | --- | --- |
| Windows | The whole shared project | 1 | 996 passed, 1 failed |
| Windows | The whole web project | 1 | 316 files, 2,947 passed |
| Windows | The 19 changed CLI files | 1 | 295 passed, 5 failed |
| Windows | The 13 changed connector files | 1 | 58 passed |
| Windows | The 53 changed daemon gate files, `shutdown-peer` and `supervision/windows/daemon` | 1 | 54 files, 784 passed |
| Windows | The floor check and `test/fork/` after the documents | 1 | 7 files, 88 passed |
| Windows | `tsc -b` of every package, web and CLI e2e configurations, eslint and prettier on the changed files, the gate list check | 1 | Clean. Gate lists daemon 694, CLI 82, connector 15, CLI e2e 5 |
| Linux in WSL | The 15 Linux-only changed daemon tests, huddle authoring `executable.test`, CLI `upgrade.test` and the process table test | 1 | 18 files, 171 passed |
| Linux in WSL | The whole connector and CLI projects | 1 | 134 passed, and 916 passed with 1 failed |
| Linux in WSL | The whole daemon project | 1 | 9,547 passed, 9 failed in 7 files |
| Linux in WSL | Typecheck and lint with the documents | 1 | Exit 0 |

- The Windows shared failure is `processes/windows-process-table.test.ts` again, which also fails on the old code. The 5 CLI failures are `installation/upgrade.test.ts`, which fail the same way on the old code and pass on Linux. The Linux CLI failure is `source/file.test.ts`, which needs a `zip` binary WSL lacks.
- Of the 7 Linux daemon files, 5 pass when run alone. `huddle/operations/two-agents` and `updates/continuity/legacy-transition` also fail with this commit's sources put back to `16193bdb`.
- The huddle testing kit bundles `PROTOCOL_VERSION` and was regenerated on Linux. A Windows regeneration writes backslash chunk keys.
- Not run: the whole Windows daemon gate list, the whole CLI gate list, the whole Linux run, the UI preview and browser checks converted to the helper, and the smoke line of `scripts/test-host-tarball.mjs`, which needs a built archive. The five remote and host update readers are checked by the floor check's reader test, not by a behavioural test each.

### Commit 4: the fork counter in desktop About and `puddle --version` (2027-01-02)

- The desktop About panel reads `Protocol 28.46, fork 121`, built by the new `packages/desktop/src/about.ts`. `main.ts` calls it in one line, and `desktop-install.json` keeps the application protocol alone.
- `puddle --version` adds `, fork 121` to the CLI's own row, and to the daemon's row when the `FORK_CAPABILITIES.json` beside its `VERSION` names the same release and states `protocol.fork`. A release without the file or the field, a file for another release and a file that does not parse show no counter. The desktop and runtime rows show none.
- Tests: `packages/cli/test/installation/fork-inventory.test.ts`, which joins the CLI gate list, and `packages/desktop/test/about.test.ts`.
- Seen failing first. Against the old code 2 of the 5 inventory tests failed (no counter on the CLI and daemon rows), and the About test failed to load its absent module. The 3 inventory tests that pass on the old code were checked by changing the new code for one run each and restoring it: no version check, a missing field read as 0, an absent file read as 0, no schema check and a counter on the desktop row each failed at least one of them. An About text without the counter failed its test.

| System | What | Runs | Result |
| --- | --- | --- | --- |
| Windows | `fork-inventory.test.ts` | 1 | 5 passed |
| Windows | `about.test.ts` | 1 | 1 passed |
| Windows | The floor check and `test/fork/` | 1 | 7 files, 88 passed |
| Windows | `tsc -b` of CLI and desktop, the CLI e2e configuration, eslint and prettier on the changed files, the gate list check | 1 | Clean. Gate lists daemon 694, CLI 83, connector 15, CLI e2e 5 |
| Linux in WSL | The two new files, `component-versions`, `install-script`, desktop `window-lifecycle`, the floor check and `test/fork/` | 1 | 12 files, 155 passed |
| Linux in WSL | Typecheck and lint | 1 | Exit 0 |

- On Windows, desktop `windows/lifecycle/window-lifecycle.test.ts` fails 24 of 26 tests and CLI `installation/component-versions.test.ts` 2 of 4, the same counts with this commit's sources put back to `06dd3891`. Neither is on a Windows gate list, and both pass on Linux with the change.

### Commits 5 and 6: the harness case and the records (2027-01-02)

- Commit `f93b4fa0` adds the harness case of the design's 5.7 to `packages/cli/e2e/windows-upgrade.test.ts`. After the launch of release A and after the upgrade to B it checks that `/api/version` reports `SELF_PROTOCOL` (28.46, fork 121), that `puddle --version` shows both counters on the CLI's row and the daemon's row, and that the ledger entry of a release it names (A keeps the CLI's 0.6.4, at 28.46) agrees with the tree. It typechecks and lints. It has not run: it needs two Windows development zips of this tree, and none was built in this step. Its assertions follow the inventory and version tests of commits 3 and 4, which were seen failing first.
- Commit 6 gives each record under `docs/acceptance` and `docs/roadmap` that names a fork number a dated line near its top, per D11: 9 acceptance records and 10 roadmap documents. Their text is otherwise unchanged. The design's header now says it is built, and its deviations 17 to 19 record these two commits.
- The commit 4 entry above is commit `3e1b08a4`.
- Not run for the counter as a whole: the harness case above, the whole Windows daemon gate list, the whole CLI gate lists, the whole Linux run, the UI preview and browser checks converted in commit 3, the smoke line of `scripts/test-host-tarball.mjs`, and the manual checks of the design's section 8 on the kept test home.

### Review fixes (2027-01-02)

Two reviews read the built change at `249ccf7f`. The design's review section records each finding from item 15 on.

- Early pre-merge builds at 28.37. Fork builds of daemon 0.5.10 and 0.5.11 reported 28.37 with a fork feature, and the legacy rule read them as official 28.37. A 0.5.x peer at exactly 37 whose release is 0.5.11 or older now reads as official 36 with fork 37. `shared/test/fork/legacy.test.ts` gains both builds, the official 0.5.12 tree at 37 and an official 28.37 gate refused to them. Against the old code 3 of its 40 tests failed (the two rows and the gate), and with the fix the floor check and `test/fork/` passed on Windows, 7 files and 92 tests.
- The migration preflight fixture. `web/test/dev/migration-preflight-fixture.tsx` compared the raw minor with fork 80 and 86, so after the switch it never sent folder trust or the downgrade answers. It now asks `supportsForkFeature` with the two feature constants. Both preview checks ran on Windows against a UI preview on a spare port, in headless Chromium (the machine's Chromium 1148 headless shell, passed to Playwright by a preload in the scratch folder, since the browser Playwright expects is not installed). Against the old fixture `migration-folder-trust.mjs` timed out waiting for the "asks" line and `migration-preflight.mjs` failed its K25 refused case (`prompts` where `unknown` was expected). With the fix both passed, once each.
- The floor check's raw minor test. It matched only `minor >=` and `minor >` in product source. It now matches `===`, `!==`, `==`, `!=`, `<=`, `>=`, `<` and `>` with the minor on either side, across product source, tests, browser fixtures, the web plugins and scripts, and exempts the legacy files and one named loop over agent release numbers in `daemon/test/sessions/transcript/pages.test.ts`. Seen failing first on Windows: with the fixture from before the previous fix it failed on both lines, where the old test passed. The reviewer's three plants in `web/src/features/chat/subagent.ts` passed the old test and failed the new one. Plants of every other operator, the optional and non-null chains and a literal first, in a web test file and a script, failed it too, and `minor >= 36` did not. All plants were removed. With the tree as committed the floor check and `test/fork/` passed, 7 files and 92 tests.
- The Windows Shut down line of `docs/spec/connections/fork-api.md` said a selected release's fork 74 came from its `HOST_CAPABILITIES.json`. It now names the `FORK_CAPABILITIES.json` beside it and `releasePeerProtocol`, as `cli/src/lib/host/shutdown/helper.ts` reads it. A text change only, with no test.
- Comments above fork floor constants. 24 doc comments in the shared history and peer schemas and in web chat called the floor below them an application minor, and one in `artifact-actions.ts` a host's application minor. They now say the fork number or the host's fork counter, and two notes on later wire fields say a later fork number. Comments only, with no test. After the change no comment within four lines above a `{ fork: n }` constant in product source names a minor, outside `fork/` and `protocol.ts`.

| System | What | Runs | Result |
| --- | --- | --- | --- |
| Windows | The whole shared project after the five fixes | 1 | 1,000 passed, 1 failed |
| Linux in WSL | Setup and build, typecheck, lint and build | 1 | Exit 0 each |
| Linux in WSL | The floor check and `test/fork/` | 1 | 7 files, 92 passed |

- The Windows failure is `processes/windows-process-table.test.ts` again, which fails on the old code too.
- No official file that was byte-identical to `ef870991` changed in these five commits.
- Not run: the whole Windows daemon gate list, the whole CLI gate lists and the whole Linux run.

### Whole gates after the review fixes (2027-01-02)

The whole Windows daemon gate ran at `2921c442`. The CLI and connector gate lists and the whole Linux run ran at `49cda7d1`, after the first fix below. Two failures came from the switch and were fixed, each in its own commit. Both are test fixes, so no product code, SPEC topic or CHANGELOG line changed.

- `daemon/test/supervision/windows/supervised-daemon-windows.test.ts` compared the supervised daemon's host control version with `PROTOCOL_VERSION`. The daemon reports `SELF_PROTOCOL` since the switch, so the test got `fork: 121` it did not expect. Commit `49cda7d1` expects `SELF_PROTOCOL`, as `runtime/windows-daemon.test.ts` already did. Alone at `2921c442` it failed 1 of 3 tests. At `16193bdb`, the commit before the switch, it passed 3 of 3, and after the fix it passed 3 of 3.
- `cli/e2e/shutdown-detached.test.ts` installs a fixture release with `HOST_CAPABILITIES.json` only. The Shut down helper now reads the selected release's fork counter from `FORK_CAPABILITIES.json`, so the release read as official 28.46, the helper was refused and the request got 409 where 202 was expected. Commit `b86460be` writes the file with `buildForkCapabilities`, as `puddled --fork-capabilities` does for the archive build. Alone in WSL it failed before the fix and passed after it. The whole Linux run recorded before the counter commits passed this file.

The other failures pass alone and are not caused by the switch:

- Windows `history/continue/service.test.ts` (2 tests timed out at 12 and 14 s), `history/archive/prose-reads.test.ts` (the loop delay gate, p99 26.8 ms under the gate's load) and `peers/restart.test.ts` (esbuild's service stopped after the file's tests, a suite error). Alone at `49cda7d1`, twice each, they passed 60, 3 and 19 tests. Alone at `16193bdb` they passed the same counts.
- Linux `huddle/controller/adoption.test.ts` timed out waiting for an adoption observation. Alone it passed 7 of 7, three times. It failed the same way in the whole run at `b91affaf`.
- Linux `cli/test/installation/source/file.test.ts`, `huddle/operations/dispatcher.test.ts`, `updates/continuity/legacy-transition.test.ts` and `huddle/operations/owner-mailbox.test.ts` are on the known list of `linux-whole.sh`.

| System | What | Runs | Result |
| --- | --- | --- | --- |
| Windows | Daemon gate list, 694 files, three parts, at `2921c442` | 1 | 690 files passed, 4 failed. 7,988 tests passed, 4 failed, 173 skipped |
| Windows | The supervision test alone, before and after its fix | 2 | 1 of 3 failed, then 3 passed |
| Windows | The three other failed files alone, at `49cda7d1` and at `16193bdb` | 2 and 1 | 82 passed each time |
| Windows | CLI gate list, 83 files | 1 | 780 passed, 6 skipped |
| Windows | Connector gate list, 15 files | 1 | 75 passed |
| Linux in WSL | Setup, typecheck, lint and build | 1 | Exit 0 each |
| Linux in WSL | The whole test run in four parts | 1 | 14,742 passed, 8 failed, 444 skipped. Files: 1,482 passed, 5 failed, 44 skipped |
| Linux in WSL | The e2e harness | 1 | 29 passed, 1 failed (`shutdown-detached`), 8 skipped |
| Linux in WSL | `shutdown-detached.test.ts` alone, before and after its fix | 2 | Failed, then 1 passed |
| Linux in WSL | The e2e harness after the fix | 1 | 30 passed, 8 skipped |
| Linux in WSL | `huddle/controller/adoption.test.ts` alone | 3 | 7 passed each time |
| Linux in WSL | Typecheck and lint after both fixes | 1 | Exit 0 each |

- The Windows daemon gate took 67 minutes. The Linux parts ran on the WSL clone, refreshed from the worktree's files by each step.
- The CLI e2e gate list did not run. Its files need a Windows development zip of this tree, which this step may not build, and their daemons take the default port 7434 in a fresh home, which this step may not use. The zip in `dist-release` is v0.5.11, so a run would say nothing about this tree.
- Not run: the UI preview and browser checks converted in commit 3, the smoke line of `scripts/test-host-tarball.mjs`, and the manual checks of the design's section 8.

## Not tested

- The whole Windows daemon gate list has been green eighteen times, at `a16572c0` (see "Whole Windows daemon gate run (2026-12-23)"), at `0b43c45e` (see the runs of 2026-12-23 to 2026-12-29), at `b252df4a` and at `2353c4d0` (see the runs of 2026-12-29) at `b91affaf` and at `8b8e1f5f` (see the two runs of 2026-12-30), at `08b5e3d5` (see "P1: the fork's own migration track"), in step 1 (see "Step 1: v0.5.13"), at `7f8c02bc` (see "Step 2: v0.6.2"), at `6b83f86a` (see "Step 3: v0.6.4", where part 4 was rerun after a document fix) at `fab844e6` (see "Step 4: a2413fbd", where part 2 was rerun after a test fix) at `3c824a90` (see "Fix-up after the check (2026-12-31)") at `be4ffb6b` (see "Database track hardening") at `1882e260` (see its "Fix-up after the check") and, recorded in `docs/acceptance/host/account-switching.md` under K26, at `108490704`, `5f0fee727`, `20ad7d2cf` and `4442313e2`. The run at `74545460` (see "P2: fork minors above upstream's") had one timeout in `runtime/execution/agent.test.ts`, which passed alone three times. No whole run was green before `a16572c0`: the record above has the three red runs of 2026-12-11, the files run alone and the comparison with `a53ebd97`. Two whole runs at `cb53ae7b`, one at `3e77e5e4` and one at `8193b67e` were not green. A whole run at `ce242bef` had one failure, whose cause was found and fixed before the green run at `b252df4a`. No tip after `4442313e2` is covered. The run at `2921c442` (see "Whole gates after the review fixes") had four failed files: the supervision test, fixed in `49cda7d1`, and three that pass alone.
- Whether the daemon could die when it stopped a stuck history worker thread on the release runtime, Node 22.21.1, on Windows. A test process on Node 24.14.1 did. History workers are processes since 2026-12-23, so this no longer applies to current code.
- The owner's own Puddle home was not used. Real accounts were used only in a throwaway test home (see "Real accounts after K16").
- A real limit has never been spent to test a switch. The fake limit arrives between turns, so an automatic switch while a turn runs has not been seen. A switch by hand while a command ran has (see "Real accounts on a long chat with a larger model (2026-12-29)").
- Antigravity ran live once, on one account (see "Real accounts after K25"). Its headless turns, the one-sign-in refusal of a second account and a limit were not seen.
- No Gemini CLI turn has run in Puddle. Google refused the personal sign-in for Gemini CLI 0.73.0 (see "Gemini CLI 0.73.0"), and no API key, Code Assist licence or Vertex AI project was tried.
- K12 ran only with fake accounts and the fake `claude`. That Claude Code 2.1.303 with `--dangerously-skip-permissions` really asks nothing on an account that opted in, and asks on one that did not, was not seen. A session whose flag a switch by hand already turned off before K12 stays with prompts: nothing turns it back on. The dialog's lines were seen only in the preview with synthetic accounts. The wider daemon importer runs listed above were made once, at the daemon commit, and not repeated after the dialog was finished, which changed no daemon file.
- Shut down on Windows was run only against scratch homes that the tests made. The owner's own home, a start by the logon task at sign-in, a supervisor that really does not exit, a connector the supervisor runs and SSH to a real Windows host were not run. `docs/acceptance/host/shutdown.md` has the manual script for the owner.
- Tests that `chat-mode` added are on the Windows gate lists where a file was already listed, plus `limit-owner.test.ts`, the migration carry and chat project route tests, the twelve switching files of W1, `preflight-owner.test.ts` since W2, and since W9 `shared-links` (its three case tests skipped on Windows), `runtime/execution/limit`, `auto-continue`, `auto-continue-owner` and `owner`. The rest of its daemon, CLI and web tests have not been run on Windows.
- The whole switch (stop, adopt the conversation store, resume on the other account) has run on Windows with a real `claude` and two real signed-in accounts, by hand and at a faked limit, but only in a throwaway test home (see the real account sections from 2026-12-10 on). It has not run at a spent limit, with more than two accounts, in the desktop shell or on Linux with a real `claude`. Corrected on 2026-12-30: this line still said that no real `claude` had run it.
- The permission card is off on every host until a version of `claude` is checked (`CLAUDE_PROMPT_HOOKS_FROM` is null), and on Windows its hooks would also need a shell other than `/bin/sh`.
- A model or effort change by restart lists no processes. It goes through `GET /runtime` and `POST /runtime/restart` in `sessions/runtime/`, which starts no process, so the Windows process check does not limit it. It has not been run on Windows.
- Remote access is not built for Windows hosts. On a local Windows host the CLI answers `not_installed` before it runs any command, so no connector probe runs, and Settings shows "Daemon upgrade required", which no upgrade changes.
- The desktop shell, a release build, macOS and the remote app were not run.
- 19 of official's 37 `test:preview` checks fail at the tip. Each fails the same way on the pure official head, where 20 fail, because a later official commit broke it and the check was not updated (see "Step 6: official's own browser checks"). So a browser checks only 18 of official's preview checks in the merged tree.
- No official check in that list is kept from running by the WSL runner, once it runs through `int-browser-official.sh`. That runner cannot give Chrome 153, which Playwright 1.63 wants, or official's macOS fonts. It uses the installed Chrome 151 headless shell and hides the system Ubuntu fonts. `chat-browser.sh` reads scripts from `test/dev` only, so it cannot name the five official checks that live elsewhere, and it shows the system fonts.
- Upstream's 0.6 chrome was seen only in headless Chromium in WSL. Its popup timings on a real GPU, the CLI e2e list against a current development archive and `pnpm test:mobile` were not run (see "Step 2: v0.6.2").

### K26: a pending continue survives restarts

Recorded in [`docs/acceptance/host/account-switching.md`](host/account-switching.md), section "K26: a pending continue survives restarts".
