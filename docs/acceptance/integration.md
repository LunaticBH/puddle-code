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

## Not tested

- Nothing was run against a real `claude`, a signed-in account or the owner's own Puddle home on this branch.
- Shut down on Windows was run only against scratch homes that the tests made. The owner's own home, a start by the logon task at sign-in, a supervisor that really does not exit, a connector the supervisor runs and SSH to a real Windows host were not run. `docs/acceptance/shutdown.md` has the manual script for the owner.
- Tests that `chat-mode` added are on the Windows gate lists only where a file was already listed, plus `limit-owner.test.ts`. The rest of its daemon, CLI and web tests have not been run on Windows.
- On a Windows host these parts of chat mode are known not to work yet: the check before Continue on answers `unsupported_platform`, the permission card needs prompt hooks that are POSIX shell scripts, a model change by restart lists processes with `ps` and the connector probe is not kept per selection because it uses `readlink`.
- The desktop shell, a release build, macOS and the remote app were not run.
