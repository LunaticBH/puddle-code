# Acceptance: chat mode and the Windows port on one branch

The `integration` branch joins two lines of work that were built apart: `chat-mode` (account switching, chat mode, the responsiveness work and Shut down) and `windows-native` (the native Windows host). This file records how they were joined, what was run on the joined branch and what was not tested. Each line's own record stays where it was: `chat-mode.md`, `account-switching.md`, `responsiveness.md`, `shutdown.md` and `windows-native.md`.

## How the two were joined

- Merge `28bfa006` joins `chat-mode` at `907fd5a8` and `windows-native` at `15b3cee8`. Thirty-six files conflicted. Five fix commits follow it, from an independent review of the merge.
- Merge `226943e9` brings in the focus and dialog work (`bf63fc84`). Four files conflicted.
- Merge `c6c4fca7` brings in one acceptance record (`673ca079`). Nothing conflicted.

Both lines had taken the same application protocol numbers. No release was published with either, so the Windows entries moved up and chat mode kept its numbers:

| change | number before | number on this branch |
| --- | --- | --- |
| chat mode and Shut down, 28.37 to 28.57 | the same | the same |
| `prompt_too_long` | 28.37 on `windows-native` | 28.58 |
| `unsafe_repository` and `worktree_busy` with `open_handle` | 28.38 | 28.59 |
| host `platform` and `osBuild`, Windows file route refusals | 28.39 | 28.60 |
| `source_stranded` and accounts `path_busy` | 28.40 | 28.61 |
| proven host control (`challenge`, `shutdown`, `proof`) | 28.41 | 28.62 |
| the lean worktree list (`view=list`) | 28.58 on `chat-mode` | 28.63 |

`PROTOCOL.md` says the same in two notes. The runtime protocol stays 1.3.

## What the merge changed beyond choosing sides

- Calls that start a process in code that came from `chat-mode` now pass `windowsHide`, so nothing opens a window on a Windows desktop.
- A continue prompt is checked against the Windows command line limit before anything is stopped.
- Replacing an agent's JSON file retries a busy Windows rename three times, 50 ms apart.
- Shut down answers `unsupported` on a Windows host, and its helper refuses to run there. The entry was therefore hidden on Windows until its Windows part was built. Since P5 (2026-12-08) a local Windows host with application 28.64 or later offers it, see `shutdown.md`.
- The host archive build starts the agent capability probe through the launcher helper, so the Windows archive builds.
- A new account whose label names a renamed account's kept folder gets a folder of its own on every host.

## Checked by reading (2026-12-08)

- `28bfa006` has both parents. Files that only `chat-mode` had changed differ from `chat-mode` in nine files, each one named by the merge: the hidden process calls above and one call moved onto the shared agent launcher. Files that only `windows-native` had changed differ only by the new numbers and in two test files the merge adjusted. No file that neither side changed differs.
- No Windows number from before the join is left in source, tests or documents. The one remaining `minor: 40` is an arbitrary value in a POSIX fixture.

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

- The archive build exits 0 and its smoke tests pass: the daemon reports protocol 28.63, the supervisor and the hidden launcher start, and SQLite and the pseudo console load.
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

The rule chosen is the union. The check lists what the tree walk below each root finds, as before, because the table cannot tell which hidden or GUI children end with their launcher's job, and adds each console member the stop would end (what `consoleTargets` in `conpty-teardown.ts` selects: not a GUI programme, not started by one, not the root) with its own descendants. A member is matched to its table row by pid and creation time within 1 ms, so a member that exited or whose pid was reused is left out. An orphan elsewhere on the machine is no longer considered. A root that has exited by the time its console is read answers `inspection_failed`, as a missing root did before. W2's orphan rule now runs only when the helper cannot start or answer for a root. No wire shape changed: application protocol 28.65 and runtime protocol 1.3 stay. `WINDOWS_AUTO_SWITCH` stayed off here (W4 removed it). Linux and macOS read nothing new.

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

On a Windows host a switch now plans the other account's resume launch before it stops anything (`assertWindowsResumeLaunch` in `sessions/migration/windows-continue.ts`). It uses the owner's own `planPtySpawn` with the session's captured environment and the account's variables, so it resolves the same binary and builds the same command line, but it spawns nothing. A line break in the continue message is always refused, and `%`, `!` and `"` only when the agent resolves to a batch file that runs through cmd.exe, each with 400 `invalid_continue_prompt` naming the character. Another argument cmd.exe cannot carry answers 409 `migration_unsupported`, and a command line past 32,766 characters answers 400 `prompt_too_long` when a message is sent. The profile settings route refuses such a message on a Windows host when it is saved, and Settings shows the reason beside the Save button. Automatic continue checks a saved message against the session's own agent before any preflight and raises one notice naming the reason. `WINDOWS_AUTO_SWITCH` and its platform seams are removed, so automatic continue switches by itself on Windows. Existing codes only: no wire change, and the protocol stays 28.65.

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

`POST /api/sessions/:id/migrate` now sends the profile's continue message when the session's owner recorded a usage limit (`limit_reached_at`, read before the stop) or when the newest transcript page's last entry on the active chain is a user message, a tool result or an API error row. A reply, a tool call, a command or marker, an unknown state, or a read that fails or takes more than two seconds sends nothing. (Corrected 2026-12-10, K4: the K1 review changed this rule. A finished turn sends nothing even at a limit. A page that cannot say, a failed read or one past two seconds included, sends the message at a hook or status-row limit, and since K4 over a continue message a failed switch kept, and nothing otherwise.) The read holds the lifecycle lock for at most those two seconds. Application 28.66 marks the behaviour, with no schema change.

Run on this Windows 11 machine and in the WSL clone:

- `@puddle/shared`: 638 passed and 17 skipped on Windows, 590 passed and 65 skipped on Linux (the skips are the existing platform cases). The new `last-turn.test.ts` (4 tests) failed first on the missing `lastTurnState`.
- Daemon `manual-continue.test.ts` (12 tests, new, added to the Windows gate list): passed on both. Six failed first, with no prompt sent: the limit, the unanswered turn, the owner's own and blank messages, the stored old default, the dash refusal (which then stopped nothing, kill and launch never called) and the failed switch (the source resume carries no prompt). The clean turn, the unreadable transcript, the call without the route's option and the three bounded-read cases use an injected timer, never a real wait.
- Daemon `auto-continue-owner.test.ts`, real daemon, real owners and the fake `claude`, with two new cases through the route with auto-continue off: at a limit the target owner launched with `--resume <ref> Continue.`, after a finished turn with exactly `--resume <ref>`. On Windows the fake itself recorded those arguments (npm shim form). 7 passed on Windows in 70 s, 5 passed and 2 skipped (Windows only) on Linux. With the route's option turned off the limit case failed on Linux with `expected undefined to be 'Continue.'`.
- The other importers: `continue-prompt`, `service`, `switch-permissions`, `task-carry`, `owner`, `launch-options-fallback` and `auto-continue-coordinator` passed on Windows (148 tests with `manual-continue`). On Linux those plus `launch-options`, `pre-launch`, `integration/e2e`, `catalogue-work` and `conversation-catalogue`: 221 passed and 3 skipped.
- Typecheck and lint exit 0 on both.

Assumed about Claude Code: that 2.1.303 submits a positional prompt given after `--resume <ref>` (fact 11). If it does not, a switch by hand at a limit behaves as before: the chat waits for the owner. That the last record Claude writes at a usage limit is an API error row or the user's own message is also assumed. The limit field covers the case either way when the owner's turn hook reported it.

### K1c: the dialog says whether the switch continues

On a host with application 28.66 or later, the "Continue on <account>?" dialog shows one quiet line above the check: "Continues the interrupted turn by sending “Continue.”", "The last turn finished, so nothing is sent." or, for a blank message, that nothing is sent. It decides with the session's `limit_reached_at` or `lastTurnState` over the newest transcript page, read once per opening. Its room is kept empty while the read is held.

- Web `continue-line.test.ts` (5 tests, new): failed first on the missing module, then passed with `review-state`, `targets` and `migration-preflight` (26 tests) on Windows and Linux.
- Browser, `migration-preflight.mjs` and `perf-dialogs.mjs` in headless Chromium in WSL, both themes. With the preflight and transcript held, the line's marker was `unknown`, then `waits` for the quiet session and `continues` for the busy one. The quiet session kept 307.95 px throughout, the busy session's second opening kept 446.5 px, and the session at its limit showed `continues` at once, read no transcript and kept 307.95 px. A host at 28.41 read no transcript. The dark busy and light limit screenshots were looked at: the line sits in muted text under the description, above "Checked at".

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

Every switch's launch on the target is now watched (`sessions/migration/switch-watch.ts`). An exit before the first `waiting_input`, within two minutes of the launch, records `switch_failed`, raises one warning naming the session and both accounts, records the automatic attempt as `failed` and retries nothing. The switch's continue message is kept once on the session (migration 057) and the next explicit Resume sends it, consumed at the launch guard before durable intent. Every other launch and archiving drop it. A native switch to another conversation in the first minute, before readiness, is reported the same way and keeps no message (F18). The target already launched only on the source binding `exited`, which is now pinned by a test. No wire change and no protocol minor.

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

What changed (protocol 28.67, one minor for the package): a switch in progress is held in daemon memory from its decision until the new owner is bound, cleared on every way out, and sent as `account_switching` on session rows and status messages, ending with `sessions-changed`. The limit notification is held while automatic continue decides, at most until the wrap-up bound and in practice the five-minute freshness rule. It is dropped when the switch worked and sent once with the reason when it did not, also after the stop cleared it (held alerts are kept in memory, at most 256). Automatic continue off, or no other account, sends it at once as before. `migrated` is recorded before the target's launch with the digest of the continue message and withdrawn when the session goes back, and a page leaves withdrawn markers out before its fifty-event limit. The refusal notice carries the reason alone as `auto_continue_reason`, and the chat's limit banner shows it beside Continue on. The chat folds the matching first user message into a "Continued on <account>" marker, keeps its line and the draft during the move, and offers an overtaken message back at once.

Run on this Windows 11 machine and in the WSL clone (the daemon half was committed before a machine restart and reviewed and tested again here):

- Shared `account-switch.test.ts` (6): the notice field failed first. The shared project on Linux: 71 files, 596 passed. On Windows 71 files passed, and `security/windows-acl.test.ts` and `security/windows-security.test.ts` timed out (5 s and 60 s) twice, on code this package does not touch.
- Daemon `limit-alert.test.ts` (14): the two cases of a failure after the stop cleared the alert failed first (nothing was sent), and pass now. Transcript `service.test.ts`: fifty markers beside a withdrawn switch failed first with 48, and a malformed withdrawal never hides other rows. `ws/account-switch.test.ts` (3) and three notices of `auto-continue-coordinator.test.ts` failed first on the missing reason field.
- Daemon on Linux: the transcript, notifier, migration, ws and importer files, 23 files with 287 tests and 29 files with 406 tests (5 skipped), all passed. On Windows the 26 gate-listed migration, ws, notice and profile files: 362 passed. Transcript `service.test.ts` is not on the Windows gate list and fails there before and after (its account links).
- Web `account-switch.test.ts` (12) and `ws-manager.test.ts` (26): the reason store and banner text failed first on the missing module. The chat tests and every importer of the changed web modules: 47 files, 488 passed on Linux, and the same files on Windows. `ws-manager.test.ts` timed out once on Windows on its first test right after `ws.ts` changed (a cold transform) and passed on the next run.
- Browser, headless in WSL, both themes, screenshots looked at: `chat-switch.mjs` (new) shows the moving banner with no button, no Resume and no "Not running" with the draft kept, one "Continued on Home" marker and no bubble after the switch, the overtaken message offered back, and after a refusal the banner with the reason and Continue on. `chat-states`, `chat-markers`, `chat-composer`, `chat-phone`, `chat-activity`, `chat-live`, `chat-window`, `perf-dialogs`, `perf-focus` and `shutdown` passed, and `perf-popups` last (medians in the report).
- Typecheck and lint exit 0 on both. The daemon gate list has 392 files.

Cost: nothing new polls on the page. A held limit alert keeps the notifier's existing one-second retry running while its row is pending, at most five minutes, and a decision wakes it.

Assumed about Claude Code 2.1.303, never seen on a real account: the first user record it writes after `--resume <ref> <prompt>` carries the prompt text unchanged. If it does not, the message shows as a bubble, as before.

Not tested: a real switch on a real account, the phone's push notification on a real device, a daemon restart during a switch through a real daemon (the state is in memory and covered through the session service only), a connector before 28.67 (it strips the new fields on the way to a phone), a window opened after a refusal (it shows the ordinary banner by design), and the Windows e2e archives, which were not rebuilt since no e2e file covers switching.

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

**A switch by hand after a failed switch.** After a failed switch kept "Continue.", the notice offers Resume or Continue on. A switch by hand whose transcript read could not say (a timeout, a failed read or an unfinished line) sent nothing and its launch cleared the kept message, because the session already named the target and the switch's own stop hid the first owner's limit. `manualContinuePrompt` now counts a kept message as an unanswered turn when the transcript cannot say. The switch sends the profile's message once, its launch clears the kept one at its guard as before, and a Resume after it sends nothing. A transcript that reads as a finished turn still sends nothing (the review's second variant does not hold: that is F2's rule, and the dialog says so). `failed-switch.test.ts` "sends the kept message once on a later switch by hand when the transcript cannot say" failed first with `expected undefined to be 'Continue.'`. `manual-continue.test.ts` gained three cases over a read that never answers (fake timers advance the two seconds): a hook or status-row limit sends, a screen match or no limit sends nothing, and a kept message sends. Only the last failed first. The first two pin what PROTOCOL.md's 28.66 paragraph and K1b above now say, which before said that a read past two seconds always sends nothing.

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

A review of K1, K2 and K3 together found faults on the page that none of the single reviews saw. Each was checked against the code at `62c486c1` before it was fixed, and each held. The rule for every doubt: a message the owner typed is never hidden, so when the page cannot be sure a record is Puddle's own continue message it shows a bubble. One protocol minor, 28.68.

**The Resume that sends a kept message.** After a failed switch kept "Continue.", the Resume that sends it records `resumed` once the launch returns, and Claude writes the message after that. The `resumed` marker ended the fold, so the message showed as the owner's bubble. That Resume now records the message's SHA-256 (never its text) on its `resumed` event, the transcript page projects it as `continue_sha256` on the `resumed` marker, and the chat folds the first matching user record into it. The marker still reads "Resumed", with "Puddle sent “Continue.”" in its tooltip. An ordinary Resume carries no digest, so the owner's own "Continue." after it still shows. The field is optional on a plain `z.object`: an older page strips it and shows a bubble as before, a newer page reads its absence from an older daemon the same way. The transcript route is not on the connector's allowlist, so no remote lease or phone receives it, and the profile filter needs no change.

**A message the owner typed that equals the continue message.** Two safeguards. A user record that this window's own pending message matched never folds: the window remembers the newest 32 such entry ids per session in session storage, and also counts the records its pending messages match in the same render, so no frame folds one. A record written more than two minutes after its marker never folds either. Two minutes is the switch watch's window (`SWITCH_WATCH_WINDOW_MS`), the time the daemon gives a target to be ready before it calls the switch failed, and the continue message is the launch's own prompt, written as Claude starts. Both times are the host's. A record without a time never folds. What remains: a second window, or the terminal, whose owner types exactly the continue text within two minutes of a switch whose target never wrote it. That message can still fold. It is delivered once and its text stays in the marker's tooltip, so it is misattributed, not lost.

**"Not delivered before the move".** An overtaken message is now offered back only when no user message or command that the window could not match sits strictly after its send and no later than the switch's marker. Such a record may be the message in another form (a paste placeholder, R16), so it then follows the overdue path, "Not seen in the conversation yet. Check the terminal.", which never claims it was not delivered. A record this window matched to another of its messages does not count. A record in the same millisecond as the newest record at the send is not told apart.

**Every status display.** The window title's waiting count, a tab title template's `${status}` and the dashboard's counts from session rows (and the older host fallback that counts `/api/sessions`) read `shownStatus`. A status message that does not change the shown status asks for no catalogue refresh, so the old owner's stop and the new one's start no longer refetch the dashboard's counts. That is one refetch fewer per switch, with no new request or timer.

Known limits, checked and kept:

- The dashboard's counts on a 28.35+ host come from the daemon's catalogue aggregate, which counts the stored status. `account_switching` lives in daemon memory, so a refresh during a switch for another reason (another session's status change) still counts the old owner's stop until the switch's own `sessions-changed`. Changing the aggregate would mean a daemon read of that memory inside the streamed count.
- At the oldest edge of a loaded page, a continue message whose marker falls just before the page's first entry shows as a bubble until the older page loads, because the page carries events from its first entry on. The bubble is the safe side. Fixing it needs the page to carry one event before its first entry, a daemon query change, so it is not done here.

Run on this Windows 11 machine and in the WSL clone:

- Shared `account-switch.test.ts` and `api.test.ts`: the three 28.68 cases failed first with the source change put back (the minor, the field stripped). The shared project on Linux: 71 files, 599 passed and 65 skipped. On Windows 71 files and 645 tests passed, and the two known PowerShell timeouts (`windows-acl`, `windows-security`) failed as at the previous tip.
- Daemon `failed-switch.test.ts` "records the kept message's digest on the Resume that sends it, and none on the next" failed first (`expected { was_interrupted: false, …(1) } to match object { Object (prompt_sha256) }`). Transcript `service.test.ts` "gives a Resume that sent a kept continue message its digest, and no other Resume (K5)" failed first on Linux with the projection put back (no `continue_sha256`). On Windows the gate-listed migration files that go through the session service plus controller `recovery.test.ts`: 12 files, 245 passed and 1 skipped. On Linux those, the transcript service and continuity files and the huddle session feed files (whose SQL trigger reads no payload): 16 files, 293 passed.
- Web `switch-faults.test.ts` (13, new): with the decisive lines of each fix put back (the `resumed` arming, the own-entry and window checks, the tooltip, the unexplained-record check, the matched entry ids and the five shown-status reads), 10 cases failed, and the three guards (an ordinary Resume, a message with nothing before the marker, a record matched to another message) passed. `account-switch.test.ts` passes the entries to `observeSwitches` and is unchanged otherwise. Every chat test file and every importer of a changed web module: 39 files, 389 passed on Windows and on Linux.
- Browser, headless in WSL, both themes, screenshots looked at: `chat-switch.mjs` gained a failed switch whose Resume sent the kept message ("Moved from Work to Home", then "Resumed" with "Puddle sent “Continue.”" in its title, and no "Continue." bubble) and the owner's own "Continue." three minutes after a switch (one bubble, a marker with no "Puddle sent"). The K3 views are unchanged: "Continued on Home" with no bubble and the overtaken message offered back. `chat-markers`, `chat-composer`, `perf-dialogs`, `perf-focus` (requests per focus 5 6 5 6 5, shell renders 0) and `shutdown` passed, and `perf-popups` last: medians mount/settle Settings 61/109, New agent 26/101, Layouts 16/95, host menu 17/94 ms.
- Typecheck and lint exit 0 on both. The daemon gate list stays at 393 files: every file run here was already listed, and the web package has no Windows list.

Cost: no timer and no request. The fold checks a set and a time per user record. Pending messages are matched once more per transcript change for the switch check (at most eight messages). The window keeps at most 32 entry ids per session in session storage.

Assumed about Claude Code, never seen on a real account: the positional prompt of `--resume <ref> <prompt>` is written as the first user record, as Claude starts and within two minutes of the switch marker. If it comes later the message shows as a bubble.

Not tested: a real switch or Resume on a real account, a second window typing the continue text right after a switch (the remaining case above, by reading only), the owner tests through a real daemon (`owner.test.ts`, `auto-continue-owner.test.ts`: the only daemon change is a field on the `resumed` event), the Windows e2e archives (not rebuilt, no e2e file covers switching), and a page older than 28.68 against a newer daemon (the schema strips the field, read and covered by a shared case).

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

- `99fb56f7` (protocol 28.69, behaviour only, no shape change). `lastTurnState` now has `in_flight`: a newest record that is a tool call with no result. Results, markers and commands stay as they were. `manualContinuePrompt` sends the profile's continue message for `unanswered`, `in_flight` and, when the page cannot settle it, for a `running` status. `settled` sends nothing, so a turn that truly finished still sends nothing. The guards stay: the decision is taken inside the lifecycle lock before the stop, a refused message answers 400 before anything stops, a blank message sends nothing, the message is sent at most once and never after owner input, and the preflight fingerprint still binds `busy`. On a 28.69 host the dialog says "The running turn is stopped, then continued on <account> by sending “<message>”", or "The running turn is stopped. The continue message is blank, so nothing is sent.", and "The last reply finished, so nothing is sent." for a running status over a finished reply. An older host keeps its own truthful line.
- `263ac2d2`. Once an interactive launch with no prompt reports `session_start`, before any status signal and with its control ready, the owner reports `waiting_input`. A launch with a prompt, a status hook first, or input already sent leave the status alone.
- `0d65c4a2`. In the chat a call with no result is stopped once a placement event, a later prompt or named command, an error, an interruption or a record of another response follows it. Its own response's later blocks, other results, notices, unknown records and a compaction leave it running. Its line reads "Ran node build.mjs. Stopped" and its details "It stopped before it wrote a result." A stopped subagent call says it will not return. The live line and the permission banner drop calls the chat knows ended, or calls older than the newest placement event (`chat/stopped-tools.ts`). Existing quiet lines only, no new box.
- `86b94b2a`. An optional adapter hook, `shellWrapper(command)`, names the agent's wrapper rows. Claude's predicate is in `agents/claude-code/shell-wrapper.ts`. The preflight records each row's listed parent during the walk it already makes, then leaves out a wrapper whose command is listed below it and a wrapper right below another wrapper. A chain of wrappers alone shows once, at its top. The fingerprint still binds every row and nothing more is read.
- `66c50631`. The dialog's continue line holds two lines from the moment it opens and wraps within them, so the longer 28.69 sentence reads whole at phone width and the dialog keeps its height while the line is read.

**Decisions the owner can overrule.**

- New rule: a switch by hand while a turn runs, or with a turn in flight, stops it and continues it on the new account with the profile's continue message, as an interrupted turn already was. Before this a running turn sent nothing by design.
- A running status over a page that ends on a finished reply sends nothing. The status can be stale after a resume that predates `263ac2d2`, and the transcript is the stronger evidence.
- The status after a permission answer is left as Claude Code reports it. No hook marks the answer in 2.1.303 as Puddle installs them, so the status can read `waiting_input` while an approved command runs. The switch no longer depends on it, and nothing was invented to cover it.
- A call cut short by a placement event is "Stopped", not "Interrupted", since no result says how it ended. A compaction does not stop a call.
- The continue line reserves a second, sometimes empty, line so the dialog never changes height while it is read. A very long continue message is clamped at two lines, whole in the tooltip.

**Runs.** Each failing test failed first for the stated reason, then passed.

- Shared: `last-turn.test.ts` failed on 28.68 and the missing `in_flight`. The whole `@puddle/shared` project then passed on Windows (74 files, 658 passed, 17 skipped). On Linux the shared project and the web continue line, 73 files, 626 passed and 65 skipped.
- Daemon: `last-turn-records.test.ts` (2 failures), `manual-continue.test.ts` (4 failures), `resume-status.test.ts` (3 failures), `preflight-wrappers.test.ts` (2 failures) and `claude-code/shell-wrapper.test.ts` (missing module) failed first. On Linux every daemon file that imports a changed module passed: the migration files (35 tests), the runtime execution, controller and session importers of `agent.ts` in three batches (71 passed and 1 skipped, 36, 66 passed and 7 skipped), and the importers of `preflight.ts` and the Claude adapter in three batches (169 passed and 2 skipped, 329 passed and 1 skipped, 160 passed and 8 skipped). On Windows the gate files among them, one batch at a time: 35, 43, 19 passed and 1 skipped, 75 passed and 3 skipped, 141, 104 passed and 2 skipped, and 85 passed. None failed and none needed a second run. Four files were added to the daemon gate list, now 406.
- Web: `stopped-tools.test.ts` failed first on 8 of its first 13 tests. The chat and migration test directories, 37 files and 414 tests, passed on Windows and Linux. `turns.test.ts` "a compaction splits nothing above it" failed on the first draft, which stopped calls at a compaction, and the rule was changed rather than the test.
- Typecheck and lint exit 0 on Windows and Linux after every commit.
- Browser, headless Chromium in WSL. `migration-preflight.mjs` checks the 28.69 line, the older host's line and that the whole line shows at phone width. The phone check failed first with the old one-line style. `chat-markers.mjs` now has a call the account move cut short: it reads "Ran sleep 40. Stopped" and no permission banner or running line shows although the host's tail still lists it. This browser check was not run against the code before the change, the unit tests were. The screenshots were looked at in light and dark: the stopped call is one quiet row in the existing style, and the dialog line wraps in two muted rows. `perf-dialogs.mjs` failed once on the first wrapping draft (446.5 then 466.3 px on reopening) and passed with the reserved second line: the quiet session kept 327.75 px, the busy one 327.75 then 466.30 px on first opening and 466.30 px held on reopening. `perf-focus.mjs` (5, 6, 5, 6 and 5 requests per focus, no shell render) and `shutdown.mjs` passed. `perf-popups.mjs`, run last, medians for mount and settle in milliseconds: Settings 59 and 101, New agent 26 and 100, Layouts 16 and 96, the host menu 22 and 97, all within their budgets.

**Not tested.**

- Nothing here has been seen on a real account. The new continue, the status after a resume, the stopped calls and the collapsed wrapper rows ran only with fixtures, the fake `claude` and synthetic records.
- The run showed only the start of each wrapper row, cut by the dialog. The rest of the command line, the Linux `ps` form and Git Bash's quoted path on Windows are assumed from how each host records a command line, not read from a real run. Whether the three rows were the wrapper and its forks, as the fixture has them, was not seen.
- A switch whose review said "continues" but whose turn finished before the confirm sends nothing, which is right, but the dialog's sentence was not true by then. The fingerprint binds `busy`, not the transcript.
- Owners started before `263ac2d2` keep a stale `running` status until they are relaunched. The legacy in-process owner path was not changed.
- The status gap after a permission answer is open, as said above.
- Seen in the same run and not built here, since they are outside this package: the thinking notice on the other account, the usage route counting every message on one account, new files missing from the file tree and the "Show terminal" control moving when the line above the composer changes.

#### K15 review fixes

An independent review raised three findings. All three held and were fixed, each with a test that failed first. None was rejected.

- A reply whose response stopped to call a tool settled the turn (`b689a436`). Claude Code writes each block of a response as its own record, and every record carries the response's stop reason (the recorded format of 2026-12-06: 20,704 of 20,707 assistant records have one, even when more records of the same response follow). Before the call's own record is on the page, or when it is too large to read, the newest entry is the response's thinking or text, which `lastTurnState` called `settled`, so the switch stopped the turn and sent nothing. A reply with `stop_reason` `tool_use` is now `in_flight`, in the shared rule the daemon and the dialog both use. The new shared case failed with "Expected in_flight, Received settled", and so did the new daemon case built from split records (user, thinking with `tool_use`, text with `tool_use`, no call yet), which now expects "Continue." for a running status. No shape change and no new minor: the rule belongs to the unreleased 28.69 entry, whose text says so now.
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

**What was built.** One commit, `8d70d045` (protocol 28.70, additive).

- An optional adapter hook, `folderTrust`, with `read` and `carry`. Claude's is `agents/claude-code/folder-trust.ts`. It reads one value, `projects[<key>].hasTrustDialogAccepted`, from an account's `.claude.json` through the existing bounded reader (`CLAUDE_JSON_MAX_BYTES`, 16 MiB, no symlink). A key matches the session's folder, or its real path, exactly on Linux and macOS, and with backslashes as slashes, case folded and no trailing slash on Windows. `__proto__` never matches.
- The carry copies every source key that accepted the folder into the target as Claude Code wrote it, and sets only `hasTrustDialogAccepted: true` on that entry. It goes through `updateJsonFile`, the writer the account carries already use: it parses, changes the one value, writes a temporary file and renames it only if the file did not change meanwhile, and never creates a missing file. A missing projects map or entry in an existing target file is created. Every other key keeps its value. A missing, oversized or unparsable file, a projects value or entry that is not an object, a trust value that is not a boolean, or no accepted source key changes nothing and returns its reason.
- The switch (`sessions/migration/service.ts`) carries after the login, launch and store checks and before the stop, inside the lifecycle lock, on every move in both directions. It checks that both folders are Puddle's own first. A warning names the two account ids and a fixed reason, never a path or anything from the file. A failed carry never stops a switch by hand.
- "May be busy" (`sessions/migration/folder-trust.ts`): a runtime owner bound to the target account, a session row on it in `starting`, `running` or `waiting_input` (`accountHasLiveSession`, the rule shared config already uses), or a login check or usage probe Puddle runs in its folder (`accountProbeRunning`). It is decided in the same tick as the write. A busy target is never written, and its outlook is "asks" unless it already trusts the folder.
- "Would stop at the question": the target's one value is not `true` and the carry cannot run. A value that cannot be read counts as would stop.
- The preflight takes an optional `?account_id=` and then answers `folder_trust`: `trusted`, `carried` or `asks`. A bad id answers 400 `invalid_query`. It reads two bounded values and writes nothing. It is not part of the fingerprint.
- The Continue on dialog names its target in the preflight read it already makes, so no read is added and the dialog waits for nothing new. The line holds two rows from the first frame. "asks" is a warning: "Claude Code will ask on <target> whether to trust this folder, and the chat waits in the terminal until it is answered." "carried" and "trusted" are muted. A host before 28.70 shows no line.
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
- Browser, headless Chromium in WSL. The new `migration-folder-trust.mjs` opens the dialog with the review held, sees the line reserved and hidden, then the asks text. The dialog height was 385 then 385 px. The read named the target. The ink is the warning colour in light (rgb 169, 116, 61) and dark (rgb 240, 179, 110). It also checks the carried and trusted texts, and that a 28.69 host shows no line. The first draft measured the height during the opening zoom (383.79 then 384.94 px) and was changed to the layout height, not the bound. This check was not run against the code before the change. The screenshots were looked at in both themes: one muted warning line in the existing style. `migration-preflight.mjs` passed and its dark screenshot shows the carried line. `perf-dialogs.mjs` (quiet session 384.94 px held, busy 384.94 then 523.48 px on first opening and held on reopening), `perf-focus.mjs` (5, 6, 5, 6 and 5 requests per focus, no shell render) and `shutdown.mjs` passed. `perf-popups.mjs`, run last, medians for mount and settle in milliseconds: Settings 58 and 100, New agent 28 and 99, Layouts 13 and 98, the host menu 21 and 97.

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

### K19: a limit on one model is not a limit on the account

**What was seen on the real accounts** (results of 2026-12-11, second run on 2026-12-12, Puddle 0.5.13 at `3d96cb21`, Claude Code 2.1.303, Windows).

1. Account `b`'s windows were "session 26%" and "week (Fable) 100%". Account `a`'s were "week (all models) 99%" and "week (Fable) 83%". The usage route keyed them `session`, `week-fable` and `week-all-models`.
2. A new session on `b` ran `b`'s default model, Fable 5.2. Claude Code refused the turn with "You've reached your Fable limit. /model to switch models." and a line about usage credits. Puddle set `limit_reached_at` 3.7 s after the session was created, and the banner said "Usage limit reached." with "Continue on a".
3. After `/model haiku` in the terminal the same session on `b` ran normally. The full window held Fable alone.
4. Target selection took the smallest remaining value over every window, so it read `b` as exhausted for any model, a Haiku session included. Automatic continue was off in that run.

**What was built.** Protocol 28.71, additive.

- `3b5ccd00`, per-model capacity. An optional adapter hook `usageScopes` (`agents/adapter.ts`), Claude's in `agents/claude-code/usage-scopes.ts`, places a model name, a `/usage` window key and a limit text in a family (Fable, Opus, Sonnet, Haiku). A window named for one family (`week-fable`, `week-sonnet-only`) applies only to a session of that family. A session window, an all-models window, the status line's `five_hour` and `seven_day` windows and any key it cannot place apply to every session. A model name with no family word or with two (`opusplan`) places nothing. `capacityOf` in `accounts/account-checks.ts` filters by that rule and names only the sources that counted. Target selection (`sessions/migration/target.ts`) uses the session's stored `agent_model`, which the switch passes as `--model`, and the recent-limit rule (`RECENT_LIMIT_MAX_USED`) takes its highest use over the same windows. A null model is the account's default, which Puddle cannot read, so every window counts. The parity report has no session and still counts every window. The refusal notice names the model ("capacity left for Fable") when one counted.
- `571ac014`, the model of a limit. The adapter recognises "You've reached your Fable limit" (seen) and the binary's own "You've hit your Opus limit" and its Sonnet and Haiku forms (assumed) as limits. The transcript projection adds an optional `limit_model` ("Fable") to a `rate_limit` error whose text names a family, and the tail copies it to `last_error.limit_model`. Automatic continue reads it once per limit through the bounded transcript reader (2 s, an error dated within five minutes of the limit) and passes it to target selection. When the limit names a family other than the stored model's, or the stored model is null, every window counts. The held limit notice starts "Fable limit reached." when the model is known. A new local/SSH route, `GET /api/sessions/:id/continue-capacity?limit_model=`, answers each other account's capacity for the session's model by the same rule, from what the host holds: the status line's fresh windows and the usage reader's kept `/usage` windows while current. It starts no login check and never waits for a probe. Remote leases are refused it.
- `be202a63`, review fix below.
- `026e1523`, the banner. It says "Fable limit reached on b." when the tail names the model, with the same reset and refusal wording after it, and the transcript's error line says "Fable limit reached". On a local or SSH host at 28.71 it asks the route once per limit and model and offers "Continue on <account>" only for the first signed-in account in the menu's order with capacity left. When every other signed-in account is known to have none, the same line ends "No other account has capacity left for Fable.". An unknown capacity or a failed read offers nothing and says nothing, and the session menu still lists every account. A remote or older host keeps the earlier offer. The account change event marks the answer stale, and there is no polling. No action types `/model`, and nothing changes the session's model.
- `008be828`, review fix below.

**Review fixes.** A self-review against the brief's angles (a) to (j) found two faults, both fixed.

1. The continue capacity reply listed every other account, but its schema allows 64. A profile with more would get a reply the browser refuses, and each extra account cost a usage read. `be202a63` keeps the first 64 in the list's order and reads no more. A later account is unknown to the browser.
2. The banner was about 4 px taller with its action than without. With the per-model offer the action can go after the banner appears, when the host answers that no account has capacity left, so the line moved. `008be828` gives the text the action's vertical padding on desktop and touch screens. The browser check failed on this first (37.39 against 41.77 px) and now holds one height on desktop and on a phone.

The angles that found nothing: (a) a family window at 100% always counts for a session of that family, and anything not placed counts for every session. (b) An unknown key and an unknown model are tested to count every window. (c) The model is the stored `agent_model` the switch passes as `--model`, and a limit naming another family counts every window. (d) Window keys, families and limit texts are only in `agents/claude-code/`. Core and web code read the hook's answers and the `limit_model` label. (e) The recent-limit rule uses the same windows, and parity counts every window as before. (g) `limit_model` and the route are additive under 28.71, older clients strip the new tail field (tested), and the browser asks the route only on 28.71 or later. (h) The banner adds one read per limit and model and no timer.

**Decisions** the owner can overrule.

- The banner's read uses the existing usage reader, which starts its one background `/usage` read for an account whose kept reading is older than five minutes, as the profile popover and the account usage route already do. Without that refresh the banner would seldom know a capacity and would offer nothing. A failed read waits out the reader's failure time before another, so an account event cannot start a loop. Reading only what is kept, with no refresh, is a one-line change.
- A session on the account's default model (`agent_model` null) counts every window, even when its limit names Fable. In the case seen, `a` then has 1% left (its all-models week) and is still offered, and `b` reads exhausted. Taking the limit's model as the session's when none is stored would also accept an account whose only full window is another model's, such as Opus. It is not done, because the switch then launches the target's default model, which Puddle cannot read and which may differ.
- The banner offers an account with any capacity left. Automatic continue also leaves out an account that reached a limit within the hour while 90% or more used. A move by hand is the owner's choice.
- A capacity that is unknown for any other signed-in account, or a failed read, offers nothing and says nothing. The session menu still lists every account.
- A remote transport and a host before 28.71 keep the earlier offer, the first signed-in account in the menu, because neither can answer the route. Remote access to the route needs its own review.
- The plain limit notification (with automatic continue off) is unchanged, and so is what a screen reader hears ("Usage limit reached"). Only the held notice and the banner name the model.
- Without a model, the banner keeps "Usage limit reached." and names no account.
- The limit's model comes only from the transcript tail. The owner hook's limit (`RuntimeLimit`) and the runtime protocol are unchanged.

**Runs.**

- Failing first, each for the stated reason. At `3b5ccd00`: the three new or extended capacity files, 18 of 47 failed (missing functions, wrong targets), then 47 passed. The coordinator's two K19 tests failed (model not passed, notice wording), then 46 passed. At `571ac014`: 10 failures in existing files (limit text not recognised, no `limit_model` on the projection or the tail, the notice body, the model never read, `explain` called with two arguments, the disagreement case not counting every window). The new daemon files failed on the missing modules and the shared tests 7 times on the missing schemas. `security/profile-access.test.ts` "denies continue-capacity" passed before the code, since access is denied by default, and is kept as a guard. At `be202a63`: 1 failed (70 accounts answered), then 8 passed. At `026e1523`: the new `limit-offer.test.ts` failed on its missing module, and three web files failed 4 tests (no model on the limit, the wording, the error line, the capacity read not marked stale), then the four files and `account-switch.test.ts` passed, 71 tests. The browser check's first draft expected the invisible action during a refetch, where the earlier answer correctly stays. It now holds the first read of a new model.
- Windows: `pnpm typecheck` and `pnpm lint` exit 0 at `3b5ccd00`, `571ac014`, `026e1523` and the final tip (windowsHide 101 test calls in 51 files, gate lists daemon 416, cli 73, connector 10, cli e2e 4). Daemon gate files that import a changed module, one batch at a time. `3b5ccd00`: 47, 46, 81, 95 and 14 passed. `571ac014`: shared 68, the new daemon files 70, 163, then 120 passed and 2 skipped, 65, 53 and 96. The CLI gate files that import `PROTOCOL_VERSION`: 71, 109 and 90. `be202a63`: 12. None failed and none needed a second run. Web tests are not on a Windows gate list and were run on Linux.
- Linux: typecheck and lint exit 0 at `3b5ccd00`, `571ac014`, `026e1523` and the final tip. `3b5ccd00`: 14 files, 221 passed and 7 skipped. `571ac014`: 71 daemon files that import a changed module in three batches, 346 passed and 6 skipped, 242 passed and 3 skipped, 351 passed and 2 skipped. `@puddle/shared` whole, 620 passed and 65 skipped. CLI files that import `PROTOCOL_VERSION`, 23 files, 282 passed and 5 skipped. Web files that import it, 6 files, 82. `be202a63`: 12. `026e1523`: the 11 web files that import a changed module, 71 and 61. The skips are existing platform and native-agent skips.
- Browser, headless Chromium in WSL. `chat-states.mjs` now sets a Fable limit: "Fable limit reached on Work. It resets at …" with "Continue on Home", the read naming `limit_model=Fable`, the invisible action during the first read with the text width unchanged, then with Home spent "No other account has capacity left for Fable." and no action, one height throughout on desktop and on a phone, nothing for an unknown capacity or a failed read, and the plain wording back without a model. The screenshots were looked at in both themes: the same outlined line, one row, the model and account in its words. `chat-switch.mjs` (its moving banner and refusal unchanged) passed with the `026e1523` code and at `008be828`, and `chat-phone.mjs` at `008be828`. `perf-focus.mjs` (5, 6, 5, 6 and 5 requests per focus, no shell render), `perf-dialogs.mjs` and `shutdown.mjs` passed at `026e1523` and again at `008be828`. `perf-popups.mjs`, run last each time, medians for mount and settle in milliseconds at `026e1523`: Settings 55 and 106, New agent 26 and 102, Layouts 14 and 98, the host menu 19 and 94. At `008be828`: Settings 60 and 110, New agent 28 and 100, Layouts 13 and 97, the host menu 18 and 95. The Settings dialog's worst frame median was 33 ms in the second run (17 in the first). None of these popups draws the limit banner.

**Not tested.**

- Nothing here ran on a real account. Every run used fixtures and synthetic windows. The window lines and the Fable limit text are the ones seen on 2026-12-12.
- That a window named for another family ("Current week (Opus)", "Current week (Sonnet only)") holds that model alone, and that "You've hit your Opus limit" and its Sonnet and Haiku forms mean a limit of that model, are assumed from the binary's strings and not seen.
- Whether the hook's own `error_details` for a model limit names the model was not seen. Only the transcript is read for it.
- The automatic path with a model limit (a Fable limit on `b` moving to an account with Fable capacity) has run only with fake owners.
- A model change typed in the terminal (`/model`) is not the stored model. The switch then launches the stored one, which the capacity counts. That case was not run.
- The remote app and the desktop shell were not run.

## Not tested

- No whole run of the Windows daemon gate list was green at `ca29c2af` or later. The record above has the three red runs, the files run alone and the comparison with `a53ebd97`. A green whole run on this machine is still owed.
- The owner's own Puddle home was not used. Real accounts were used only in a throwaway test home (see "Real accounts after K16").
- K12 ran only with fake accounts and the fake `claude`. That Claude Code 2.1.303 with `--dangerously-skip-permissions` really asks nothing on an account that opted in, and asks on one that did not, was not seen. A session whose flag a switch by hand already turned off before K12 stays with prompts: nothing turns it back on. The dialog's lines were seen only in the preview with synthetic accounts. The wider daemon importer runs listed above were made once, at the daemon commit, and not repeated after the dialog was finished, which changed no daemon file.
- Shut down on Windows was run only against scratch homes that the tests made. The owner's own home, a start by the logon task at sign-in, a supervisor that really does not exit, a connector the supervisor runs and SSH to a real Windows host were not run. `docs/acceptance/shutdown.md` has the manual script for the owner.
- Tests that `chat-mode` added are on the Windows gate lists where a file was already listed, plus `limit-owner.test.ts`, the migration carry and chat project route tests, the twelve switching files of W1, `preflight-owner.test.ts` since W2, and since W9 `shared-links` (its three case tests skipped on Windows), `runtime/execution/limit`, `auto-continue`, `auto-continue-owner` and `owner`. The rest of its daemon, CLI and web tests have not been run on Windows.
- The whole switch (stop, adopt the conversation store, resume on the other account) has run on Windows through a real daemon and real owners only with a fake `claude` (W9). A real `claude` and a real signed-in account have not.
- The permission card is off on every host until a version of `claude` is checked (`CLAUDE_PROMPT_HOOKS_FROM` is null), and on Windows its hooks would also need a shell other than `/bin/sh`.
- A model or effort change by restart lists no processes. It goes through `GET /runtime` and `POST /runtime/restart` in `sessions/runtime/`, which starts no process, so the Windows process check does not limit it. It has not been run on Windows.
- Remote access is not built for Windows hosts. On a local Windows host the CLI answers `not_installed` before it runs any command, so no connector probe runs, and Settings shows "Daemon upgrade required", which no upgrade changes.
- The desktop shell, a release build, macOS and the remote app were not run.
