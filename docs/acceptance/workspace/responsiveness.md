# Acceptance: responsiveness, idle cost and shutdown

Renumbered on 2026-12-30: the fork application minors 37 to 109 became 47 to 119 (`docs/roadmap/upstream-merge.md` 2.1). Numbers written before that date were rewritten in place, so a build named in an earlier entry reported the old number, ten lower.

Read again from 2027-01-02: since the fork protocol counter (`docs/roadmap/fork-protocol-counter.md`), application 28.n for n from 47 to 120 reads as fork n. The text below keeps its numbers.

The plan is `docs/roadmap/responsiveness.md`. This file records what was built, what was run and what could not be tested.

## Status

| package | state | notes |
| --- | --- | --- |
| L1 overlay paint and motion | built, review fixes in, checked in the preview | not timed in a real browser or a release build |
| L2 account usage answers at once | built, checked in tests and the preview, review fixes applied | protocol 28.66. Continue target selection still waits on the probe (see the roadmap's Deviations) |
| L3 one login check per account | built, checked in tests and the preview | no wire change. Continue target selection still checks live (see the roadmap's Deviations) |
| L4 focus and the shell | built, review fixes in, checked in tests and the preview | no wire change. A change made by another client to a list no event covers shows on focus only for projects, repositories and accounts (see Focus opt-ins) |
| L5 dialogs that open at once | built, checked in tests and the preview | protocol 28.73 (`view=list` on the repo worktrees route, local/SSH only). Sign in cannot be closed while its request is pending, and a busy session's first Continue on grows when its review answers (see the roadmap's Deviations). Review fixes checked |
| L6 no pause and no blocked loop | not started | |
| L7 the frontend server | not started | |
| L8 idle daemon and owners | not started | |
| L9 navigation and typing | not started | |
| Shut down | planned apart, not started | `docs/roadmap/shutdown.md` |

## Baseline (2026-12-08, `9c1343c2`)

Measured before any change. The method and the full table are in section 2 of the roadmap.

- Settings dialog: 279 ms from the pointer event until its animations ended, 5 frames in the first 300 ms, worst frame 60 ms. With the backdrop blur removed by an injected style: 262 ms, 15 frames, worst 17 ms. With animations cut to 1 ms: 99 ms.
- New agent dialog: 294 ms, 6 frames, worst 56 ms.
- Layouts popover: 195 ms, 17 frames, worst 17 ms.
- One return of focus to the window: about 50 ms of script in the preview.
- `claude auth status`, logged out, quiet machine: 220 to 570 ms.

Headless Chromium in WSL, software painting, development build, the UI preview with sample data. No real daemon, no real browser on the owner's machine and no release build was measured.

## Focus opt-ins

One line per query that refetches on window focus, with the reason no event covers it. Each line names one opt-in and the one file that holds it. `packages/web/test/lib/queries/focus-opt-ins.test.ts` reads these lines and the code, and fails when the two differ. The query client's default is off (`lib/queries/client.ts`). File references are to `packages/web/src/`.

Opted in:

- The local sync store, `['local-sync']` (`lib/settings/local-sync.ts`). Other windows on the machine write it and no event says so. Its read is how settings changed in another window reach this one.
- An explorer folder, `['wt-tree', …]` (`lib/queries/worktree-queries.ts`). Files appear on disk with no event.
- An open file, `['wt-file', …]` (`lib/queries/worktree-queries.ts`). The editor notices a file changed on disk, which no event reports. A live preview also polls it every 3 s.
- The Git index copy of a file, `['git-index-file', …]` (`lib/queries/worktree-queries.ts`). Staging outside Puddle changes it with no event.
- The commit history, `['wt-log', …]` (`lib/queries/worktree-queries.ts`). An agent's commits reach it with no event.
- A huddle definition's captured source, `['huddle-source', …]` (`features/editor/buffers/use-buffer-transport.ts`). Its files change on disk with no event.
- A huddle's local component contracts, `['wt-file', …]` (`features/huddle/documents/local-components.ts`). Same reason.
- A worktree's huddle definitions, `['huddle-definitions', …]` (`features/huddle/documents/queries.ts`). Same reason.
- One huddle's document, `['huddle-document', …]` (`features/huddle/documents/queries.ts`). Same reason.
- Live huddle history while its dialog is open (`features/huddle/execution/HistoryDialog.tsx`). It polls every 3 s and stops after a failed read, so a return to the window is its retry. Retained history does not opt in.
- Remote access status while its settings section is open, unless an action is running (`features/settings/remote-access/RemoteAccessSection.tsx`). It comes from a host helper with no event. Since L5 it polls every 30 s, every 5 s while a pairing invitation is shown, and shows the last status at once on reopening.
- A profile's accounts, `['accounts', …]` (`lib/queries/queries.ts`). Another frontend or the CLI may add, remove or rename one, and no event says so. The account event changes only the login of an account the list already holds.
- The repositories, `['repos']` (`lib/queries/queries.ts`). Another frontend or the CLI may add or change one, and no event says so.
- The project list, `['projects', …]` (`lib/queries/queries.ts`). Another frontend or the CLI may add, rename or archive one, and no event says so.
- The artifact index while the Artifacts navigator mode is open, `['artifact-index', …]` (`features/artifacts/use-artifact-index.ts`). Claude or another editor changes `artifacts/INDEX.md` on disk with no event. A turn end of a project session and a save through Puddle also read it, and it has no poll.

Two views read on focus through their own listener rather than the query client, and only while open: the desktop's saved layouts catalogue captures the window's layout again (`features/windows/arrangements/use-catalogue-layouts.ts`), and Settings → Notifications reads the notification permission again (`features/settings/sections/notifications.tsx`).

No longer read on focus, and what keeps each current:

- Kept by events. Session lists and project details (status, renamed, agent-prompt, sessions-changed and session-switched patch or invalidate them, and the first connection after an outage reads them again). The project catalogue (a status change invalidates it, and it reads again after an outage). Account usage (the account event marks it stale). The parity report (the account event marks it stale, and it was already off). Host update status (host-updates-changed and each reconnection).
- Polled, and caught up on focus when the focused interval has run out (`lib/queries/poll-focus.ts`). Ports and environment (5 s), the diff, Git repositories, the Git original and Git status (10 s), compilation status (750 ms), a notebook kernel (1.5 s) and notebook observation, live huddle runtime, triggers and history, and the storage banner (30 s, focused only). The four Git queries were opted in before and now rely on this catch-up.
- Changed only through Puddle's own actions, which invalidate them. Profiles, profile settings and the profile's scratchpad (another window's change also arrives through the local sync store), layouts, daemon config, project details and the catalogue after a project is created or edited, compilation settings and defaults, and the three lists opted in above. Every other window on the same origin reads the change again at once: the change goes through `invalidateEverywhere` or `setEverywhere` in `lib/queries/window-invalidation.ts`, which tells them over a BroadcastChannel, and `test/lib/queries/window-invalidation.test.ts` fails on a plain invalidation of one of these lists. Only a mounted query reads. A change from another client (another frontend, the CLI) to one not opted in shows when a view that reads it mounts again, or after a reload. A session's agent settings are also invalidated when the session row's values change, which events keep current.
- Host facts read again when a view mounts them once they are 30 s old: the agents list (as the plan says), compilation capabilities (which opted in before, for the same reason as the agents), notebook kernels and environments, huddle availability and the puddlang context. The agents list, compilation capabilities and config also read again on the first connection after an outage, as a daemon replaced meanwhile may answer them differently.
- A query whose read failed reads again on the first connection after an outage, if a view has it open (`lib/queries/missed-events.ts`). Before L4 the next focus read it.
- Read when a dialog opens, and explicitly off: the Continue on preflight, the runtime dialog, revision and retained history reviews, and the shut down queries.
- Never stale: the daemon version and host (`staleTime: Infinity`), a file at a commit and a commit's contents, untitled files.
- Search results, read for the typed query and again when it changes (`wt-search`). Directory suggestions while typing (`fs-dirs`).

The remote app's own query client (`features/remote/ConnectedHost.tsx`) is unchanged: it keeps React Query's focus default and reads every query again when its connection becomes ready.

## Recurring timers

Empty until L8. One line per recurring timer in the daemon, an owner or the frontend: where it starts, its interval, what one tick costs and when it runs.

## Automated coverage

### L1 (2026-12-08)

`packages/web/test/dev/perf-popups.mjs`, now part of `test:preview`. Headless Chromium in WSL against the UI preview, 1440 by 900 at scale 2, light theme, median of five opens. The numbers are milliseconds.

| popup | event to node | node to end of appear | motion inside | frames in 250 ms | longest frame |
| --- | --- | --- | --- | --- | --- |
| Settings dialog | 52 | 107 | 164 | 15 | 33 |
| New agent dialog | 62 | 100 | 0 | 16 | 17 |
| Layouts popover | 12 | 99 | 150 | 15 | 17 |
| Host menu | 16 | 96 | 0 | 15 | 17 |

Before the change, measured by `.reconcile/perf/popup-timing.mjs` from the pointer event: Settings ended at 279 ms with 5 frames in the first 300 ms and a longest frame of 60 ms. The same dialog now ends its appear at about 159 ms with every frame drawn.

The script also checks that the dialog animates with `overlay-appear` for 0.09 s, that its backdrop has no backdrop filter, that every popup still opens with reduced motion and animates nothing then, and it fails when a popup does not open or opens with no overlay animation.

`packages/web/test/components/overlay-motion.test.ts` keeps the CSS times equal to `overlay-timing.ts` and fails if the dialog backdrop or a chat band gains a blur.

Neighbours run after the change and passing: `chat-scroll.mjs`, `chat-composer.mjs` and `chat-settings.mjs`.

### L1 review fixes (2026-12-08)

`perf-popups.mjs` now holds the decided bounds (115 ms from the node to the end of a dialog's appear, 110 ms for a popover or menu, at least 15 frames in the 300 ms after mount with none over 34 ms) and reads frame gaps from the frames' own timestamps. It runs first in `test:preview`. Two runs on a quiet machine, medians in milliseconds:

| popup | event to node | node to end of appear | frames in 300 ms | longest frame |
| --- | --- | --- | --- | --- |
| Settings dialog, 7 opens | 50 | 98 | 17 | 17 |
| New agent dialog, 7 opens | 59 | 99 | 17 | 17 |
| Layouts popover, 7 opens | 17 | 97 | 17 | 17 |
| Host menu, 7 opens | 23 | 101 | 17 | 17 |
| Settings dialog, 5 opens | 58 | 103 | 17 | 17 |
| New agent dialog, 5 opens | 62 | 99 | 17 | 17 |
| Layouts popover, 5 opens | 12 | 99 | 17 | 17 |
| Host menu, 5 opens | 18 | 94 | 17 | 17 |

Margin on the longest frame: the Settings dialog dropped one frame (33 ms) in four of its twelve opens, always 120 to 140 ms after mount, and never two in a row. The bound of 34 ms allows one dropped frame per open. The slowest single settle was 121 ms, against medians of 94 to 103.

`host-peek.mjs` runs to its end again. It checks that the overlay has a translucent ground and no backdrop filter, and that the macOS reminder fades in the shared 60 ms exit: closed at 402 to 413 ms and removed 50 to 68 ms later in three runs. A 120 ms fade fails that bound.

`overlay-motion.test.ts` gained a case that fails if the host peek overlay blurs or loses its ground. It failed on the first L1 build and passes now.

`chat-settings.mjs` gained a long transcript (`?long` on its fixture) scrolled under the header band. It asserts an item lies under the band, that the band's background is an `rgb()` colour with no alpha and that it has no backdrop filter, in light and dark, each with and without the blue host accent.

Neighbours rerun and passing: `chat-toggle.mjs`, `chat-states.mjs`, `chat-phone.mjs`, `chat-scroll.mjs` and `chat-settings.mjs`. `S typecheck` and `S lint` exit 0.

Screenshots read: the host peek on macOS in light and dark, where the host name is legible over a dimmed workspace. The chat header band over a long transcript in light, dark, light with the blue accent and dark with the blue accent. The line under the band is cut at its edge and no text shows through. The composer band over a long transcript in the same four.

Screenshots read: the Settings dialog in light, in light under the blue host accent and in dark. The chat with its composer band over a long transcript in light and dark, and the chat header band in dark. The dialog stays legible over the dimmed workspace with no blur. The bands are the ground colour, so no text shows through and no edge is drawn.

Blur sites in `packages/web/src`: removed from the dialog backdrop (`components/ui/dialog.tsx`) and from the chat header and footer bands (`features/chat/ChatPane.tsx`). Removed from the host peek overlay (`features/host/HostPeekOverlay.tsx`), which now has a translucent ground. Kept on the chat's "Latest" pill and the custom cursor, for the reasons in the roadmap's Deviations.

### L2 (2026-12-08)

The kept check is the budget case in `packages/daemon/test/http/account-usage-route.test.ts`. It serves `GET /api/accounts/:id/usage` ten times in a row for one logged-in Claude account, with a fake `claude` on a PATH without the real one. The fake blocks on a file the test controls, so it stands for a `claude -p /usage` that takes 5 s or more without any real wait. Times in milliseconds, one per read:

| build | the ten reads | probes started |
| --- | --- | --- |
| before (70eff740) | 30033 30012 30011 30011 30011 30011 30010 30010 30010 30010 | one per read, each waited for the 30 s timeout |
| after, first run | 33 14 13 13 13 13 13 12 12 12 | 1 |
| after, last run | 33 15 15 15 15 14 14 14 14 14 | 1 |

The case asserts every read under 200 ms and one probe for all ten. Once the test releases the fake, the next read carries the new windows with `subscription_state: 'current'` and the route's `usageRefreshed` callback has fired once for that account.

Other cases in the same file: a failed probe is answered as `unavailable` for five minutes of injected clock and starts no probe in that time, then one more. A logged-out account starts no probe. A changed login drops the old windows, so the next read reads again, and the change is still announced when the agent is no longer registered. A result that ends after its account was deleted is dropped and announces nothing. The first read answers within the budget before the history scan ends, with `agent_usage_at: null`. The totals stay fresh for 30 s, then answer at once while one scan runs, and an unchanged result announces nothing. Five reads waiting on one read of the windows lead to one announcement.

No test proves that an idle daemon starts no probe. It follows from the code: the only callers of the background reads are the route and the continue target, and neither the cache nor the route sets a timer.

`test/agents/background-refresh.test.ts` covers the provider-neutral cache: one run per key, separate success and failure lifetimes, the last good value kept beside a failure, `clear` dropping a late result, and the LRU bound. `test/agents/claude-code/usage-refresh.test.ts` covers the Claude probe with the blocking fake. `test/security/usage-access.test.ts` and the connector's `test/authority.test.ts` deny the route to a remote lease. The shared `test/account-usage.test.ts` parses the new fields and an older reply without them.

`packages/web/test/profile/usage-row.test.ts` covers the row layout: the same number of lines before the reply, at the reply and after the windows. `test/lib/queries/account-events.test.ts` covers the account event marking only that account's usage stale.

`packages/web/test/dev/profile-usage.mjs`, now in `test:preview`, opens the profile popover in the UI preview with usage replies held, releases a `refreshing` reply, then sends the account change event with windows. The popover measured 378, 378 and 378 px at those three points in light and in dark, each account row kept its height and all seven usage lines were one height. It read usage three times: once per account, then once for the account the event named, and nothing in the next second. Against the previous row the script fails at its first step, as no line is reserved and "Reading usage" never shows.

Screenshots read, light and dark: before the values arrive, the logged-in row shows its name, "logged in", reserved blank lines and "Reading usage". After, the same lines hold the token totals, the context bar and three window bars. "Add account" sits at the same height in all four pictures.

Neighbours rerun and passing: daemon `accounts-routes`, `parity-routes`, `claude-parity`, `claude-usage-cli`, `terminal-agent-monitor`, `claude-code.test`, `app.test`, `agent-not-installed`, `db.test`, `auto-continue` and `integration/e2e.test.ts`. Connector `authority`. Shared `api`. Web `parity-queries`. `S typecheck` and `S lint` exit 0.

### L2 review fixes (2026-12-08)

Four findings from an independent review, all fixed with a test that failed first where the behaviour is testable.

- Stale windows read as `current`. With the retention floor unconfirmed no refresh starts, and windows read hours before came back as `current`. The state is now `current` only within the time to live. A new route case breaks the floor, advances the injected clock 60 s and gets `unavailable` with the old windows and their `captured_at`. It read `current` before the fix. The popover's hover for kept windows now says "not read again since" in place of "the last read failed".
- A second probe beside the first. `BackgroundRefresh.clear` dropped the running entry while the `claude` process ran on, so a read right after a login change started another. A cleared run now drains: the key's next run waits for it, and a waiting run cleared in turn never starts. Two new cases in `background-refresh.test.ts` failed before the fix (the second run started at once).
- The budget case timed a real 100 ms wait. The first wait is now an option, set to 0 in the hand adapter cases, and two cases with fake timers check the 100 ms cap and a scan that ends inside it.
- A login that keeps the flag true kept the old windows. `setLoggedIn` now says whether the flag changed, and a login PTY that exits zero with an unchanged, confirmed login reports `loginRenewed`, which the daemon handles as a changed login. Three new cases in `test/agents/accounts/observations.test.ts`, the first failing before the fix. Startup checks and failed logins report nothing.

The kept budget case after the fixes: 31 12 12 12 12 12 12 12 12 11 ms for the ten reads, one probe. `profile-usage.mjs` measured the popover at 378, 378 and 378 px in light and in dark. Screenshots read: "Reading usage" in the reserved lines before, the token totals, context bar and three window bars after, "Add account" at the same height. Rerun and passing: daemon `background-refresh`, `usage-refresh`, `account-usage-route`, `accounts-routes`, `observations`, `db.test`, `agent-not-installed`, `claude-parity` and `usage-access`. Shared `account-usage`. Web `usage-row`. `S typecheck` and `S lint` exit 0.

### L3 (2026-12-08)

The kept check is the case "answers a second read within the minute at once, with a slow login check" in `packages/daemon/test/http/parity-routes.test.ts`. It reads the parity report twice for two Claude accounts, 30 s apart on the injected clock, with a fake `claude` on a PATH without the real one whose `auth status` sleeps 2 s. It asserts the second read under 200 ms, one `auth status` and one `claude -p /usage` per account, and prints the times. Milliseconds:

| build | first read | second read |
| --- | --- | --- |
| before (`parity.ts` at 743b42e6, same test) | 2054 | 2008, and the case failed |
| after, first run | 2021 | 1 |
| after, second run | 2020 | 2 |

The first read stays about 2 s: it asks each account once, both at the same time, as before.

Where the answer is cleared, each with a test that failed before the clear existed:

- A login terminal exit, with code 0 or not: `AccountObservations.exited` (`agents/accounts/observations.ts`). Test: `observations.test.ts`, "clears the kept login answer on every login terminal exit for that account".
- A change to or removal of the account: `PATCH` and `DELETE /api/accounts/:id` (`http/routes/accounts.ts`). Test: `accounts-routes.test.ts`, "clears the answer when the account is changed or removed".
- A stored login flag that turns false: the `onLoggedInChanged` handler in `daemon.ts` calls `LoginAnswers.flagChanged`. The method has a unit test. The wiring in `daemon.ts` has none.
- A launch that fails: `SessionService.spawnAgent` (`sessions/service.ts`), which every create, resume, move and hand-off launch goes through. Test: `login-guard.test.ts`, "clears the answer when a launch fails, so the next launch checks again", with the launch refused by its storage admission.

Other cases. `login-answers.test.ts` (11 cases, injected clock): a positive answer kept for 60 s and asked again at 60 s, negative and failed checks never kept, one run per account and kind, a clear dropping a result in flight and the next run waiting for it, a reused row id never answered, the bound of 128. `parity-routes.test.ts`: two reads within a minute start one `auth status` per account and a third past the minute starts one more, a negative answer is asked again, a cleared account is asked again, the connectors check shares the parity answer, the usage read starts while the login check runs for an account stored as logged in (the fake's `auth status` waits for the usage read to start), and fresh live windows start no usage read. `login-guard.test.ts` (5 cases, fake `claude` run by its absolute path, counted through a file): a create, a second create and a resume within the minute start one `auth status`, a fresh subscription answer starts none, a cleared answer is asked again and a logged-out account is refused with 409 before any session row or worktree exists, and a negative answer is asked again.

`packages/web/test/settings/parity-merge.test.ts` covers folding an Apply, adopt or reset reply into the report and the replies that fall back to a read. `profile-parity.mjs` (in `test:preview`) now asserts that "Use shared", "Make this the shared version" and "Apply shared config" read the report no more: one read on open, one after the refused adopt and one on Refresh, three in all, where the old code read six times. Against the old mutation code the script fails at its first new step, as the item stays in the list after "Use shared". It passes with the change.

Neighbours rerun and passing: daemon `claude-parity`, `agent-not-installed`, `account-usage-route`, `sessions/migration/service`, `sessions/runtime/service`, `auto-continue-owner` and `integration/e2e.test.ts`. Web `parity` and `parity-queries`. `S typecheck` and `S lint` exit 0.

### L3 review fixes (2026-12-08)

- Folding a reply reset the report's age and cleared its stale mark, so login and usage from an old read showed as current for another minute. The fold now lives in `features/settings/sections/parity/settle.ts`, keeps `dataUpdatedAt` and marks the report stale again when it was. The connectors answer uses the same fold. `packages/web/test/settings/parity-settle.test.ts` (4 cases, the age set explicitly, no clock) failed 3 of 4 before the fix and passes after.
- SPEC said parity's capacity is what target selection would read. Without a usage read it comes from the live report and kept windows only, and can be higher. SPEC now says so.
- CHANGELOG said one `auth status` per account. It is one per account and kind, as recorded in the roadmap's Deviations. The line now says so. The guard was not changed to wait for a parity check in flight.

Rerun and passing: web `parity-settle`, `parity-merge`, `parity` and `parity-queries` (32 cases). `profile-parity.mjs` against the UI preview passes in both themes. `S typecheck` and `S lint` exit 0. No daemon code changed.

### Whole run at `0a4f0f89` (2026-12-08)

One run in the WSL clone after L1 review fixes, L2 and L3, steps one after another.

- Typecheck and lint exit 0. The build exits 0.
- The whole suite in four parts: 6,806 tests passed and 7 failed, in 6 files. `pnpm test:e2e`: 25 passed and 1 failed.
- Every failing file is on the list of failures that unmodified upstream has too, or of files that pass and fail across runs of the same code:
  - `web test/ports/forward-link.test.ts`, `daemon test/huddle/authoring/executable.test.ts`, `daemon test/updates/continuity/legacy-transition.test.ts` and the e2e file `e2e/updates/frontend-inspection.test.ts` fail on upstream as well. This branch does not touch what they test.
  - `daemon test/runtime/lifecycle/agent-launch.test.ts` and `daemon test/huddle/operations/spawns/retention.test.ts` are timing dependent in WSL. The second passed when run alone. The first was run six times alone on this tip and six times with the sources of the previous pushed tip `b65bb69e`: it passed 1 of 6 and 2 of 6, so the build did not change it.
  - `daemon test/huddle/controller/removal.test.ts` failed once with `SqliteError: database is locked` from the runtime memory ledger and passed alone.
- No file failed that is not on that list.
- Browser checks, one after another against one headless preview: `perf-popups.mjs` (settle 96 to 103 ms, 17 frames in 300 ms, longest frame 17 ms, event to node 56 and 61 ms for the dialogs, 12 and 17 ms for the popover and menu), `profile-usage.mjs` (378 px at all three points in both themes), `profile-parity.mjs`, `host-peek.mjs`, `chat-settings.mjs` and `chat-scroll.mjs`. All pass.
- Afterwards no preview server, browser or test helper was left running in WSL.

### L4 (2026-12-08)

The kept check is `packages/web/test/dev/perf-focus.mjs`, now second in `test:preview` after `perf-popups.mjs`. It opens the workspace in the UI preview, waits until requests are quiet, then blurs the window, waits 6.5 s so a 5 s stale time has run out, and focuses it again, five times in light and five in dark. It names every request in the second after each focus from the preview's own log (`src/dev/preview/requests.ts` now keeps the last 500 by method and path, development only) and fails on any not in its allow list: the opted-in local sync store, explorer folders and open files, and polled queries catching up. It counts renders of `ShellBody` through a React devtools hook it installs before the page loads, so nothing ships in the app, and fails if a focus renders the shell. It fails if the focus events did not reach the window or if the local sync store was not read on every focus.

| build | requests per focus | shell renders per focus |
| --- | --- | --- |
| before (907fd5a8 with the script, light) | 14 14 14 16 14 | 2 2 2 2 2 |
| after, light | 2 3 2 3 2 | 0 0 0 0 0 |
| after, dark | 2 3 2 3 2 | 0 0 0 0 0 |

Before, each focus read the profiles, profile settings, scratchpad twice, the project, sessions twice, projects, layouts, accounts, repositories, the local sync store, an explorer folder and Git status, and every fifth also the agents and compilation capabilities. The script failed on that build. After, each focus reads the local sync store and the open explorer folder, and every second focus Git status, whose 10 s interval had run out.

Unit tests, each run first against the old code or before its module existed:

- `test/lib/queries/poll-focus.test.ts` (10 cases, fake timers, intervals turned on under Node through `environmentManager`): the client's default is off, an overdue polled query reads at once and a query that is not polled or is disabled does not, a stretched timer restarts at the focused rate (this case failed with the restart removed), polling stretches or stops as the window goes and a stopped poll reads at once on return, and a client held offline is left alone. 7 of its first 7 cases failed against the old module.
- `test/lib/queries/focus-opt-ins.test.ts`: the opt-ins in the code equal the list above.
- `test/lib/queries/missed-events.test.ts`: the catalogue and accounts read again only after an outage. It failed before the module existed.
- `test/shell/local-sync-pass.test.ts` (3 cases): the sync engine's pass, now a pure decision, waits while not ready, disabled or busy, imports before exporting and exports only on drift. It failed before the module existed.

The engine and the status cache sync now run in `features/shell/ShellSync.tsx`, which draws nothing. The engine's effect has a dependency list. Its busy flag stays an input of the effect, read in that component, since a pass skipped while busy must run when the work ends (see the roadmap's Deviations). `settings-sync-manifest.test.ts` passes unchanged.

Neighbours run after the change and passing: web `test/lib/queries` (all files), `test/shell` (all files, `storage-banner` and `waiting-notifications` among them), `test/host-shutdown`, `test/host-updates/queries.test.ts`, `test/dev/preview.test.ts`, `test/windows/navigation/notification.test.ts` and `test/lib/settings/settings-sync-manifest.test.ts`: 21 files, 119 tests. Browser: `perf-focus.mjs`, `shutdown.mjs` (a stopped window still makes no request in five seconds), `chat-settings.mjs`, then `perf-popups.mjs` last, with medians event to node and node to end of appear of 60 and 101 ms for the Settings dialog, 62 and 99 for the New agent dialog, 12 and 98 for the Layouts popover and 19 and 95 for the host menu, 17 frames in 300 ms and a longest frame of 17 ms for each. `S typecheck` and `S lint` exit 0.

Screenshots read: the workspace after the fifth focus in light and in dark. Both show the explorer with its folders and the modified `packages` folder marked, the session rail with its two terminals and no banner, as before.

### L4 review fixes (2026-12-08)

Four findings from an independent review, all accepted.

- Lists that only a window's own actions change went stale in every other window, and accounts were wrongly listed as kept by events. Their changes now go through `lib/queries/window-invalidation.ts`, which tells the other windows on the origin over a BroadcastChannel, and the project, repository and account lists opt in to focus for changes from another client. `test/lib/queries/window-invalidation.test.ts` (6 cases, a fake channel) failed before the module existed, and its scan of `src` failed with 23 plain invalidations of shared lists. It passes now.
- After an outage only four keys read again. `missedEventsOnConnection` now also reads every open query in error, the agents list, compilation capabilities and config. Both cases of `test/lib/queries/missed-events.test.ts` failed against the old handler (a failed view read once, not twice) and pass now.
- `focus-opt-ins.test.ts` compared the code with a map in the test. It now reads the "Opted in:" bullets above, one opt-in per bullet. It failed against the old list, which named `worktree-queries.ts` without its folder and folded two opt-ins into one bullet, and passes with the list rewritten.
- The render counter in `perf-focus.mjs` counted a ShellBody fiber React reused untouched. It now counts only a fiber other than the last commit's, and ignores commits of other roots.

`perf-focus.mjs` after the fixes, light and dark alike: 5 6 5 6 5 requests per focus (the local sync store, projects, accounts, repositories, the explorer folder, and every second focus Git status) and 0 shell renders per focus. It also posts on the query channel from a channel of its own: `['sessions']` and a key with an object read nothing, and `['projects']` reads `GET /api/projects` once. Before L4 the same view read 14 14 14 16 14 per focus.

Neighbours rerun and passing: every file in `test/lib/queries`, `test/shell/storage-banner`, `local-sync-pass` and `waiting-notifications`, `test/windows/navigation/notification.test.ts`, the three `test/host-shutdown` files and `test/dev/preview.test.ts` (19 files, 103 tests). Browser, one after another: `perf-focus.mjs`, `shutdown.mjs` (a stopped window still makes no request), `chat-settings.mjs`, then `perf-popups.mjs` last, with medians event to node and node to end of appear of 59 and 101 ms for the Settings dialog, 63 and 96 for the New agent dialog, 16 and 96 for the Layouts popover and 22 and 100 for the host menu, 17 or 18 frames in 300 ms and a longest frame of 17 ms for each. `S typecheck` and `S lint` exit 0.

Screenshots read: the workspace after the fifth focus in light and in dark. Both show the explorer with the modified `packages` folder marked, the session rail with its two terminals and no banner, the same as before the fixes.

### L5 (2026-12-08)

The kept check is `packages/web/test/dev/perf-dialogs.mjs`, third in `test:preview` after `perf-focus.mjs`. It holds each dialog's read unanswered, times the pointer event to the titled node with a MutationObserver against the 100 ms mount bound of `perf-popups.mjs`, and compares the height with the read held and after it is let go. It runs in light and dark and saves each state with `SCREENSHOT_DIR`.

| dialog | before | after, light | after, dark |
| --- | --- | --- | --- |
| New agent, worktree read held | mount 74 to 84 ms, 1 workspace render, height 440 then 436 px | mount 36 ms, 0 workspace renders, 436 then 436 px | mount 41 ms, 0 workspace renders, 436 then 436 px |
| Continue on, preflight held, first and second opening | the check failed: no kept review and no fresh state to wait on | mount 50 and 37 ms, 270.56 px in all four measurements, move off then on | mount 58 and 48 ms, 270.56 px in all four, move off then on |
| Sign in, POST /login held, then answered and then refused | the check failed: no dialog until the request answered | mount 21 and 13 ms, 680 then 680 px, terminal box 152+566 px throughout, no Close and Escape refused while pending | mount 22 and 13 ms, the same heights and box |
| Remote & Sync, reopened with its status read held | the check failed: "Checking remote access…" until the read answered, and a read every 5 s | last status 8 ms after the click, 362.92 px held and loaded, 5 of 5 actions enabled throughout and after a failed poll, 0 reads in 6 s | 5 ms, the same |

`perf-popups.mjs`, run last: the New agent dialog's median mount fell from 62 or 63 ms at L4 to 31 ms.

Unit tests, each run first against the old code or before its module existed:

- `shared/test/repo-worktrees.test.ts`: the `view=list` query and reply schemas and the 28.73 feature floor. `daemon/test/worktrees/worktree-prune.test.ts`: the lean view reads no Git status and no orphan branches, and a bad or repeated `view` answers 400. `daemon/test/security/profile-access.test.ts` and `connector/test/authority.test.ts`: `?view=list` is denied to remote leases.
- `web/test/workspace/sessions/worktree-list.test.ts`: the lean list's key, path and stale time.
- `web/test/workspace/sessions/migration/review-state.test.ts` (7 cases): the Continue on review never confirms on a kept review or a failed recheck.
- `web/test/accounts/login-flow.test.ts` (8 cases): the Sign in flow opens pending, refuses to close while pending, shows a failure and drops a stale reply. It failed before the module existed.
- `cli/test/host/remote-access-capabilities.test.ts` (5 cases): the connector is started with `--version` once per selected tree, again when the selection changes, never cached for an unnamed or unsafe selection, and forgotten when the connector is gone or the probe fails. Three cases failed against the old class, which started it on every status. A POSIX shell ran the probe against a fake tree: a miss runs `--version`, a hit prints `unchanged`, another selection runs `--version`.
- `web/test/settings/remote-status-policy.test.ts` (5 cases): the 30 s poll, 5 s while pairing, none during an operation, and controls that a failed poll leaves alone.
- `web/test/terminal/terminal-agent.test.ts` (4 cases): the terminal's selector names its own agent, and a QueryObserver with the selector sees no change when another session's status changes or a session is added. Against a stand-in returning the whole list, as the terminal subscribed before, all four failed and the observer saw two changes.

Neighbours run after the change and passing: web `test/host-shutdown`, `test/dev/preview.test.ts`, `test/lib/queries`, `test/workspace/sessions`, `test/settings`, `test/accounts`, `test/terminal` and `test/profile` (56 files, 483 tests), and cli `test/host`, `test/serve/remote-access.test.ts` and `test/serve/serve.test.ts` (12 files, 103 tests). Browser, one after another: `perf-dialogs.mjs`, `perf-focus.mjs` (5 6 5 6 5 requests and 0 shell renders per focus, as at L4), `shutdown.mjs` (a stopped window still makes no request), `chat-settings.mjs`, `session-limit.mjs`, `migration-preflight.mjs`, `profile-parity.mjs`, `profile-usage.mjs` (378 px at all three points), then `perf-popups.mjs` last, with medians event to node and node to end of appear of 56 and 108 ms for the Settings dialog, 31 and 96 for the New agent dialog, 13 and 97 for the Layouts popover and 21 and 104 for the host menu, 16 to 17 frames in 300 ms, and a longest frame of 33 ms for the Settings dialog and 17 for the others. `ripple.mjs` and `ripple-agents.mjs` pass after the terminal change when their screenshot path is moved from `/private/tmp` to `/tmp` in a copy. `S typecheck` and `S lint` exit 0.

Screenshots read, light and dark: the New agent dialog with "Reading the directories…" in a muted picker, then the clone. Continue on with a reserved blank line on its first opening, the kept review dimmed under "Checking again" with Move session off on the second, and "Checked at" with Move session on. Sign in with "Starting the login on the host…" over an empty canvas and no Close, the terminal in the same box, and the refusal "claude is not on the host PATH" in the description. Remote & Sync reopened with "Connected to relay" and its actions while the read is held, and after a failed poll the same status and actions under the alert that the status shown is the last one read.

### L5 review fixes (2026-12-08)

The unit test of each of the first three fixes, and the browser assertion of the first, were run first against the code before the fix:

- Capacity from a stale parity report. `migration-preflight.mjs` now marks the cached report stale after the first dialog and asserts the next opening shows no capacity line. Against the old dialog it failed with "The dialog showed capacity from a report marked stale" (1 line, expected 0). `web/test/lib/queries/parity-queries.test.ts` adds 4 cases for `currentParityReport`, with the read time injected: a report read 59.999 s before is used, one 60 s old is not, a report marked stale is not though its data is still held, and none is not.
- The lean worktree list after a prune or branch delete. `web/test/workspace/sessions/worktree-list.test.ts` adds a case that `settleWorktreeChange` writes the reply into the full list and marks the lean list of that repository stale, and leaves another repository's alone. It failed before the helper existed.
- Remote & Sync's kept status. `web/test/settings/remote-status-policy.test.ts` adds 2 cases: a status read before this opening is marked while it is read again and not once the read ends, a poll of a status read in this opening is not marked, one older than a poll interval is, and no status is never marked. Both failed before the function existed. `perf-dialogs.mjs` asserts the mark while the read is held and its absence after.
- The busy session's Continue on. `perf-dialogs.mjs` now also opens the busy session twice with its preflight held.

| `perf-dialogs.mjs` | light | dark |
| --- | --- | --- |
| Continue on, quiet session, first and second opening | mount 50 and 37 ms, 270.56 px in all four measurements | mount 48 and 38 ms, the same |
| Continue on, busy session, first opening | mount 36 ms, 270.56 then 409.11 px (accepted deviation) | mount 44 ms, the same |
| Continue on, busy session, second opening | mount 37 ms, 409.11 then 409.11 px, the kept review dimmed | mount 35 ms, the same |
| Remote & Sync, reopened with its read held | last status 15 ms after the click, "Checking again · last read 03:55 PM" then unmarked, 362.92 px held and loaded, 5 of 5 actions enabled, 0 reads in 6 s | the same |
| New agent and Sign in | unchanged: mount 41 and 19/13 ms, heights held, 0 workspace renders | mount 37 and 21/13 ms, the same |

Neighbours passing after the fixes: web `test/settings`, `test/lib/queries`, `test/workspace/sessions` and `test/dev/preview.test.ts` (27 files, 160 tests), and `test/shell/storage-banner.test.ts`, which imports the query module. Browser, one after another: `migration-preflight.mjs`, `chat-settings.mjs`, `session-limit.mjs`, then `perf-popups.mjs` last, with medians event to node and node to end of appear of 65 and 109 ms for the Settings dialog, 30 and 100 for the New agent dialog, 13 and 97 for the Layouts popover and 20 and 92 for the host menu, 16 to 17 frames in 300 ms, and a longest frame of 33 ms for the Settings dialog and 17 for the others. `S typecheck` and `S lint` exit 0.

Screenshots read: Remote & Sync reopened in light and dark, with "Connected to relay" in its usual weight and "Checking again · last read 03:55 PM" in muted small text beside it, Refresh status at the right of the same row and every action as before. Continue on for the busy session: on its first opening in light, "Checking what switching would interrupt…" with one reserved blank line and Move session off. On its second opening in dark, "Checking again. Below is the check from 03:55 PM." over the dimmed busy warning, two processes and the MCP line, with Switch anyway shown and the footer in place.

### Whole run at `bf63fc84` (2026-12-08)

One run in the WSL clone after L4, L5 and their review fixes, steps one after another.

- Typecheck and lint exit 0. The build exits 0.
- The whole suite in four parts: 7,113 tests passed and 5 failed, in 4 files. `pnpm test:e2e`: 26 passed and 1 failed.
- Every failing file is on the list of failures that unmodified upstream has too, or fails in the way that passes and fails across runs of the same code:
  - `web test/ports/forward-link.test.ts`, `daemon test/huddle/authoring/executable.test.ts`, `daemon test/updates/continuity/legacy-transition.test.ts` (two cases) and the e2e file `e2e/updates/frontend-inspection.test.ts` fail on upstream as well. This branch does not touch what they test.
  - `daemon test/host/removal/coordinator-process.test.ts` failed once with `SqliteError: database is locked` from the runtime memory ledger, the same error `huddle/controller/removal.test.ts` gave in the run at `0a4f0f89`. It was not run again alone.
- No other file failed.
- Browser checks, one after another against one headless preview, all passing: `perf-popups.mjs` (medians event to node and node to end of appear of 73 and 108 ms for the Settings dialog, 30 and 98 for the New agent dialog, 13 and 97 for the Layouts popover and 19 and 92 for the host menu, 16 to 17 frames in 300 ms, a longest frame of 33 ms for the Settings dialog and 17 for the others), `perf-focus.mjs` (5 6 5 6 5 requests and 0 shell renders per focus in both themes, and a change posted by another window reads the projects once), `perf-dialogs.mjs` (New agent 35 and 37 ms with 0 workspace renders, Continue on 35 to 47 ms, Sign in 13 to 20 ms, Remote & Sync's last status 15 and 16 ms after the click, every height held except the busy session's first Continue on, as recorded above), `shutdown.mjs`, `chat-settings.mjs` and `migration-preflight.mjs`.
- The Settings dialog's event to node time moved between 50 and 108 ms across its five runs. One run was over the 100 ms mount bound. The check passes on the median.
- Screenshots read: Sign in pending in dark ("Starting the login on the host…" over an empty terminal box, no Close), Continue on for the busy session on its second opening in light (the kept review under "Checking again. Below is the check from 04:27 PM."), Remote & Sync reopened in dark ("Connected to relay" with "Checking again · last read 04:27 PM" and every action enabled) and New agent in light with "Reading the directories…" in its picker.
- Afterwards no preview server, browser or test helper was left running in WSL.

## Not tested

- Nothing has been timed against a real daemon, in the owner's browser, in the desktop app or on a release build.
- L1: the remote app was not looked at. The whole `test:preview` chain was not run: it stops at `browser.mjs`, its first script after `perf-popups.mjs`, as it did before L1 (see the roadmap's Deviations). The cause of the Settings dialog's occasional dropped frame was not found. The host accent in the chat screenshots was applied with the app's own palette function in the fixtures, not through the host settings.
- L2: no real `claude` was run, so the probe's output and timing against a real account were not seen. The account change event was sent by the fixture, not by a daemon over a socket. The Settings accounts rows were not changed: they show the parity report (L3), not the usage query, which only the profile popover reads. The remote app does not read account usage, as the route stays denied to remote leases.
- L2 review fixes: the `loginRenewed` wiring in `daemon.ts` is not covered by a test, only the observation that reports it and the handler it reuses. A same-subscription re-login was not run with a real `claude`. The drained probe was checked with the provider-neutral cache, not with a real `claude` process.
- L3: no real `claude` was run. The time a create, resume or move saves was not measured: the guard tests count `auth status` starts, not milliseconds. The `onLoggedInChanged` wiring in `daemon.ts` is not covered by a test, only `flagChanged` and the handler it sits beside. A move between accounts was not run through the guard test, only create and resume. It reaches the same `assertLoggedIn` and `spawnAgent`. No screenshots were taken: the panel's look did not change, and `profile-parity.mjs` checks its contrast in both themes as before.
- L3 review fixes: the kept age after a fold was checked against the query cache, not in the rendered panel or move dialog. The panel does not mark a capacity read from the status line only.
- L4: real window focus was not tested. Headless Chromium keeps `document.hasFocus()` true, so the check dispatches the window's blur and focus events, and the desktop shell was not run. A hidden tab becoming visible was not tested in a browser, only the decision it shares with focus. The storage banner's 30 s poll was not seen in the preview, which serves no storage answer. The reconnect reads were tested on their handler, not over a dropped socket. Another window's change reaches this one over a BroadcastChannel. The preview check posts on that channel from a channel of its own in the same page, and two real windows were not tried. A change from another client to profiles, layouts, config or a scratchpad shows only when a view that reads it mounts again or after a reload. The outage reads of failed views and host facts were tested on the handler with a fake client, not over a dropped socket or a replaced daemon. The render counter's change was not tried against a build that renders the shell on focus. The remote app was not looked at.
- L5: no real daemon, `claude` or connector was run. The lean worktree list was timed in the preview, not against a repository with many worktrees. The Sign in flow's 30 s timeout was tested on its constant, not by waiting for it, and the timeout's message was not seen. The connector probe ran in a POSIX shell against a fake tree, not over SSH or on a Windows host, where `readlink` may be absent and nothing is cached. The pairing poll at 5 s was not seen in a browser. The terminal selector was tested with a QueryObserver, not by counting terminal renders in the workspace, which has no status patch to send in the preview. The remote app was not looked at.
- L5 review fixes: a parity report going out of date while the move dialog stays open was not seen in a browser. The dialog compares the report's age with the time it opened, so a report that turns a minute old while it is open stays shown until the next opening, and a stale mark while open removes it at once through the cache subscription, which was tested only through the unit helper. The Remote & Sync mark for a status older than a poll was tested on its function, not after a failed poll in the browser. A prune was not run in the preview, only through the helper.
- The owner's report came from a machine with about 88 percent of its memory committed. That state was not reproduced for the baseline, which ran on a quiet machine.
- Whether the lag the owner saw came mostly from the dialog paint, from the reads that wait on `claude`, or from the machine is not known. The baseline shows the first two are real. It does not rank them on his machine.
