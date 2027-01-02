# Responsiveness, idle cost and shutdown

Renumbered on 2026-12-30: the fork application minors 37 to 109 became 47 to 119 (`docs/roadmap/upstream-merge.md` 2.1). Numbers written before that date were rewritten in place, so a build named in an earlier entry reported the old number, ten lower.

Read again from 2027-01-02: since the fork protocol counter (`docs/roadmap/fork-protocol-counter.md`), application 28.n for n from 47 to 120 reads as fork n. The text below keeps its numbers.

Status: plan written 2026-12-08. L1 to L4 and Shut down are built. The acceptance record is `docs/acceptance/responsiveness.md`.

## 1. Why

The owner used the web UI on a Windows 11 laptop against the frontend and daemon in WSL2, with two signed-in Claude Code accounts and no session running. He stopped the run and wrote, on 2026-12-08:

- "the app is running incredibly slow, borderline unusable"
- "there is no tolerance for the app lag (e.g. every popup window is super slow)"
- "Make sure it uses as little resources in the background as possible since this seems to be a problem already."
- "Make sure to give that option on close, never leave daemons running unless explicitly left on for remote connection etc."

These are three requirements, and they hold on a loaded machine too. His laptop had 64 GB of memory with about 88 percent committed at the time.

1. **No lag.** A popup is usable at once. It never waits for a process to start.
2. **Low idle cost.** Puddle does as little as possible when nobody is clicking, and nothing at all that it can avoid when no client is attached and no session runs.
3. **Shutdown on close.** Closing Puddle offers to stop everything. Nothing stays running unless he chose that, for example for remote access.

Requirement 3 reverses an upstream default, where sessions outlive the frontend. It is recorded here as the owner's decision. "Sessions keep running" stays available as an explicit choice.

## 2. What was measured

All on 2026-12-08, at `9c1343c2`.

**Popups in the UI preview.** Headless Chromium in WSL against `vite --mode ui-preview`, 1440 by 900 at device pixel ratio 2, median of five runs. Painting is software there, so read the frame numbers as a slow graphics path. The build is a development build, so script times are higher than in a release. Times are milliseconds from the pointer event.

| popup | node in the page | animations ended | frames in the first 300 ms | worst frame |
| --- | --- | --- | --- | --- |
| Settings dialog, as built | 69 | 279 | 5 | 60 |
| Settings dialog, backdrop blur removed | 63 | 262 | 15 | 17 |
| Settings dialog, animations cut to 1 ms | 61 | 99 | 7 | 64 |
| New agent dialog, as built | 67 | 294 | 6 | 56 |
| New agent dialog, backdrop blur removed | 70 | 262 | 15 | 17 |
| Layouts popover, as built | 15 | 195 | 17 | 17 |
| Layouts popover, animations cut to 1 ms | 14 | 30 | 17 | 17 |

So a dialog takes about 280 ms to settle. About 65 ms is one long script task that mounts it, about 180 ms is the enter animation, and with the backdrop blur two thirds of the frames in that animation are dropped on a slow graphics path. A popover has no blur and mounts in 15 ms, and its 180 ms animation is all of its delay.

One return of focus to the window with nothing open costs about 50 ms of script in the preview, where every request is answered in the page. With a real daemon each of those requests also crosses the frontend and the WSL forwarder. Ten idle seconds cost 1 ms of script.

**Processes behind popups.** Claude Code 2.1.303 in WSL on a quiet machine, scratch config that was never signed in: `claude auth status` takes 220 to 570 ms, `claude --version` 12 ms and a bare `node` start 25 to 135 ms. A signed-in `claude -p /usage` was not timed. Its timeout in the code is 30 seconds.

**Not measured.** Nothing was timed against a real daemon, in the owner's own browser, or on a release build. The owner's graphics path is not known. The laptop's renderer in the built-in pane is an integrated Intel GPU at device pixel ratio 2.

## 3. What the code does

Four readers went through the checkout the owner ran, one angle each, and a second reader tried to refute each claim. Every mechanism below held. The sizes are the second reader's. File references are to `packages/`.

### 3.1 Every dialog

- `web/src/components/ui/dialog.tsx:25` draws a full-window overlay with `backdrop-blur-[2px]` under a 70 percent ground, and `overlay-motion.css:42-47` fades its opacity. The measurement above shows the cost.
- `overlay-motion.css:29-38` gives every dialog, popover, menu, select and tooltip 180 ms in and 120 ms out. Tooltips also wait 300 ms (`App.tsx:81`).
- Opening the New agent dialog re-renders the whole workspace, because its open state lives in `features/workspace/Workspace.tsx:327-343` and nothing below is memoised.
- `features/chat/ChatPane.tsx:621` and `:643` blur the transcript behind the chat header and footer on every scroll frame.

### 3.2 Popups that wait for a process

- **Account rows in the profile popover.** `daemon/src/http/routes/accounts.ts:214-248` awaits `claude -p /usage` (30 s timeout, `agents/claude-code/usage-cli.ts:74-91`), then the history scan, and only then returns the session counts it read first. A failed probe is cached for one minute, so it starts again every minute.
- **Compare accounts.** `daemon/src/agents/accounts/parity.ts:72-124` and `:226-248` run `claude auth status` for every account on every read, with no cache, then the usage probe, then the config comparison, in series per account. Apply and each item action read the whole report again.
- **Continue on.** `web/src/features/workspace/sessions/migration/MigrateDialog.tsx:55-78` starts with no data on every open (`staleTime: 0, gcTime: 0`), keeps the button disabled until the preflight returns, and also starts a parity read.
- **New agent, resume and move.** `daemon/src/sessions/service.ts:583`, `:1046`, `:1294` and `:1497` run an uncached `claude auth status` before anything launches.
- **New agent dialog.** It reads the worktree list with `staleTime: 0`, and `daemon/src/http/routes/repos.ts:62-101` answers with a chain of serial git processes, mostly for prune data the dialog never shows.
- **Check connectors.** It runs `auth status` again and then `claude mcp list`, which starts every MCP server, with a 60 s timeout per account. It runs only on a click.
- **Sign in.** The login dialog opens only after `POST /login` has started the terminal, and a new account chains create, login and dialog one after another.
- **Remote and sync settings.** While open, `web/src/features/settings/remote-access/RemoteAccessSection.tsx:42-51` polls every 5 seconds, and each poll starts two shells and two cold Node processes through `cli/src/lib/host/remote-access.ts:24-61`. Nothing shows until both have exited.

### 3.3 Work that makes everything slower

- **Window focus.** `web/src/lib/queries/poll-focus.ts:34-41` feeds the window `focus` event to the query client, and `lib/queries/client.ts:5-6` leaves a 5 second stale time with focus refetch on. Each return to the window sends about a dozen reads at once. `features/shell/use-local-sync-engine.ts:78-135` reads `isFetching`, so each of those fetches re-renders the shell twice even when nothing changed, and its effect has no dependency list.
- **A pause of every request.** `daemon/src/host/installation/collection/maintenance.ts` runs 30 seconds after the daemon starts and every 30 minutes. It takes the maintenance pause before it knows whether there is anything to collect, so every `/api` request gets a 503 meanwhile, and on release it runs `claude auth status` for every account again (`updates/maintenance/daemon.ts:59-72`). The web client retries a failed read once, so a popup opened in that window stalls.
- **Agent detection.** `daemon/src/agents/binary.ts:65-83` walks the whole `PATH` with synchronous `statSync` on the event loop, at most once per 30 seconds per agent. On WSL the path can hold Windows folders, where each stat is slow. `agents/lifecycle-version.ts:42` walks it again on every create and resume, before its cache is consulted.
- **Navigation.** `web/src/components/ui/content-motion.tsx:35-80` deep-clones the outgoing view into the live document to fade it, which runs style and layout over a second full tree for 180 ms.
- **Assets.** `cli/src/lib/serve/static.ts:60-68` sends no cache headers and no compression, so every reload fetches the whole bundle again through the forwarder.

### 3.4 Idle work

With two accounts, no project, no session and no browser, the daemon is nearly quiet: a storage check every 30 seconds, a lease sweep, a service clean-up timer that re-arms every 30 seconds with nothing queued, a release check every 30 minutes, and the collection pass of 3.3. The costs grow with use:

- Each terminal session's owner starts `ps` every 3 seconds for as long as it lives (`daemon/src/sessions/terminal-agent-monitor.ts:39-42`), watched or not.
- Each live session with a pane open is polled every 5 seconds for ports and environment, and each open editor every 10 seconds for git state.
- The conversation catalogue sweeps every 5 minutes per account and runs git again for every conversation folder.
- The frontend writes and fsyncs its browser authority file up to once a second while the browser is active (`cli/src/lib/serve/browser-authority.ts:42-46`).
- An owner that has gone away is retried every 30 seconds for ever (`daemon/src/runtime/transport/connections.ts:86-103`).
- The storage banner polls every 10 seconds, and the daemon refreshes that answer only every 30.
- In the chat, each keystroke in the composer re-renders the whole transcript (`web/src/features/chat/ChatPane.tsx:438`, `MessageList.tsx:22-90`).

### 3.5 Closing

`cli/src/cli/run.ts:91-100` and `:480-488` stop only the frontend on Ctrl+C and print that sessions keep running. Owners are started detached (`daemon/src/runtime/lifecycle/process.ts:12-25`). `puddle kill` stops frontends only. There is no command that stops a host's daemon and sessions, and no close path asks.

## 4. Budgets

A package is done when its budget holds and a kept check proves it.

| what | budget | today |
| --- | --- | --- |
| Dialog, pointer event to its node in the page, preview check | 100 ms | 69 |
| Popover or menu, pointer event to its node in the page | 40 ms | 15 |
| Dialog, node in the page to the end of its appear animation, preview check | 115 ms | 210 |
| Popover or menu, node in the page to the end of its appear animation | 110 ms | 180 |
| Any popup, frames in the 300 ms after its node is in the page | at least 15, none over 34 ms | 5 in the 300 ms from the event, worst 60 |
| Dialog, pointer event to animations ended, release build | 130 ms | not measured |
| A read that a popup makes on open | never awaits a process. Answers in under 200 ms with a fake `claude` that sleeps 5 s | waits |
| Return of focus to the window, nothing open | no request unless its query asked for it by name | about a dozen |
| Daemon with accounts, no session, no client, one hour | no process started, no request paused | several starts, one pause |
| Each idle session, no viewer | no process on a fixed clock faster than once a minute | `ps` every 3 s |
| Shutting down | closing changes nothing, and one Shut down action stops everything it lists (`docs/roadmap/shutdown.md`) | none |

The preview numbers come from `packages/web/test/dev/perf-popups.mjs`, which L1 adds. It runs in headless Chromium, so it measures a slow graphics path on a development build. It guards against regressions. It does not prove what the owner sees, which needs his own machine.

## 5. Decisions

- **D1. Motion stays, shorter.** `HUMANS.md` asks that dialogs and popovers appear with a gentle fade and slight growth. They keep both, at 90 ms in and 60 ms out. Reduced motion is unchanged.
- **D2. The dialog backdrop loses its blur and keeps its translucent ground.** A 2 px blur under a 70 percent fill is barely visible and costs most of the frames on a slow path. The host peek overlay loses its 8 px blur the same way. The chat header and footer get a near-opaque ground band in place of their blur. This is a visual change, so its screenshots are read in light and dark before it lands.
- **D3. A read never starts a process and waits for it.** A route answers from what it has, says how old that is, and refreshes in the background with one run per account at a time. The UI shows the old value at once and the new one when it arrives.
- **D4. One login answer per account, kept for 60 seconds.** A positive answer is reused for that long. A negative answer is never reused. A login terminal exit, an account change and a failed launch clear it. A revoked login can therefore go unnoticed for up to a minute, and Claude then shows its own login screen in the session, which is the case the check exists to prevent. Sixty seconds is the trade.
- **D5. Focus does not refetch by default.** A query refetches on focus only when it opts in, and it opts in only when no WebSocket event keeps it current. Each opt-in is listed in the acceptance doc with its reason.
- **D6. Timers earn their place.** A recurring timer in the daemon or an owner runs only while there is something for it to do, and is listed in the acceptance doc with its interval and its cost per tick.
- **D7. Nothing here changes what a session does.** No package may change launch, resume, migration or transcript behaviour beyond the login check of D4.

## 6. Work packages

In order. Each is built test first, reviewed by a second reader and checked against its budget. "Browser: yes" means a script under `packages/web/test/dev` runs against the UI preview and its screenshots are read.

**L1. Overlay paint and motion.** Web only. Browser: yes. No wire change.
Remove the blur from the dialog backdrop and the host peek overlay. Set enter to 90 ms and exit to 60 ms for dialogs, popovers, menus, selects and tooltips in `overlay-motion.css` and `recipes.ts`. Replace the chat header and footer blur with a ground band. Add `test/dev/perf-popups.mjs`, which times the Settings dialog, the New agent dialog, the Layouts popover and one menu as section 2 did and fails over the budgets of section 4, and add it to `test:preview`. Screenshots of one dialog and of the chat header over a long transcript, in light and dark.

**L2. Account usage answers at once.** Daemon and web. Browser: yes. Wire: additive if a field is needed, with its version bump.
`GET` account usage returns the session counts, the cached windows with their capture time and the live rate limits at once. The `/usage` probe runs in the background, one per account at a time, and its result reaches the browser through the existing account change event. A failed probe is kept for five minutes. The profile popover keeps a fixed row height so it does not resize when values arrive. Test: with a fake `claude` that sleeps, the route answers within the budget and the later read holds the new windows.

**L3. One login check per account.** Daemon. Browser: no. No wire change.
Add the cache of D4 beside the usage cache, with one run in flight per account. Parity, the connectors check and `assertLoggedIn` on create, resume and move use it. Parity runs the login check and the usage read at the same time, and skips the usage read when fresh live windows exist. After Apply or an item action the web merges the reply into the cached report and does not read the whole report again. Tests: two parity reads within a minute start one `auth status` per account, a negative answer is asked again, a login terminal exit clears the answer, and a launch after a cleared answer checks again before anything starts.

**L4. Focus and the shell.** Web. Browser: yes. No wire change.
Stop feeding the window `focus` event to the query client and set `refetchOnWindowFocus` off by default, with the opt-ins of D5. Move the local sync engine and the status cache sync into a component that renders nothing, give the engine's effect its dependency list and read `isFetching` through a ref. The storage banner polls every 30 seconds and only while the window has focus. The agents list does not refetch on focus. Tests: the pure decisions as unit tests, and a preview script that counts the requests one focus event causes.

**L5. Dialogs that open at once.** Web, with one small daemon route change. Browser: yes. Wire: additive if the light worktree read needs a parameter.
The login dialog opens at once in a pending state and attaches its terminal when the request returns. The New agent dialog's open state moves out of `Workspace` into a small owner component, its worktree read gets a ten second stale time and asks only for the list it shows. The Continue on dialog shows the last review while it checks again, never starts a parity read, and shows capacity only when the parity cache is warm. `Terminal` selects its one boolean from the session list. Remote and sync shows its last status at once, caches the connector capabilities in the frontend process and polls every 30 seconds.

**L6. No pause and no blocked loop.** Daemon. Browser: no. No wire change.
The release collection pass reads what there is to collect before it takes the pause, takes no pause when there is nothing, and never re-checks account logins. Agent detection becomes asynchronous for the listing route and keeps the fresh synchronous check as the guard before a spawn. The lifecycle version check consults its cache before it walks the path. Tests: a collection pass with nothing to collect pauses no request and starts no process, and the listing route yields to the event loop.

**L7. The frontend server.** CLI. Browser: no. No wire change.
Hashed files under `/assets` are served with a long immutable cache. `index.html` is served with `no-cache` and a validator, because old release trees keep serving live frontends. The build writes compressed copies and the server sends them when the browser accepts them. The browser authority file is written at most once a minute for a last-used update and without fsync. Creation and revocation still write at once with fsync.

**L8. Idle daemon and owners.** Daemon and runtime. Browser: no. Wire: none planned.
The service clean-up timer does not re-arm when nothing is queued. The storage check runs only while a client is attached or a session is live. The lease sweep runs only while leases exist. A terminal owner scans its foreground process after terminal activity and otherwise once a minute, and still infers a child's exit only from a successful scan. A gone owner is retried a bounded number of times and then marked interrupted through the existing path. The catalogue sweep reuses its folder mapping across scans. The acceptance doc gains the list of D6. A runtime protocol change, if the owner's scan timing needs one, gets its own version bump and keeps older owners working.

**L9. Navigation and typing.** Web. Browser: yes. No wire change.
Navigation fades in the incoming view and no longer clones the outgoing one when it holds more than a few hundred nodes. In the chat, the draft subscription moves into the composer and the message list, turn list and items are memoised on stable identities, so a keystroke re-renders only the composer. Test: a preview script counts renders of a message item while typing.

**Shut down.** A separate plan, `docs/roadmap/shutdown.md`, with its own packages P1 to P5.

## 7. Shutting down

This section first held a design that asked a question on every close path, waited two minutes after the last browser tab and added a keep-running setting. The owner replaced it on 2026-12-08:

> on close, everything should continue running in the background like normal but there should be a button where we can shut everything down with the options and info you gave

Closing therefore changes nothing. One Shut down action stops the sessions, the daemon and remote access after showing what is running and what stopping costs. Its design, packages and open questions are in `docs/roadmap/shutdown.md`.

Since everything keeps running after a close, L8 carries more weight than when this plan was written.

## 8. Risks

- Shorter motion and a backdrop with no blur change the look. `HUMANS.md` is the upstream author's brief, and the owner's requirement is the reason for the change. Both are named in the changelog entry.
- D4 trades up to a minute of staleness on a revoked login for popups that do not wait.
- D5 can leave a list stale where no event invalidates it. Each opt-in in L4 is checked against the events the shell handles.
- The preview check is timing sensitive. Its budgets leave room above the measured medians, and a failure is read before it is called a flake.
- Section 7 goes against upstream's design that sessions survive the frontend. It stays behind the owner's answers and keeps the old behaviour as a choice.

## Deviations

**2026-12-08, L1.**

- The budget table in section 4 first gave one number for a dialog, 130 ms from the pointer event to the end of its animation. In the development preview a dialog takes 50 to 70 ms to mount before its node exists, so 90 ms of motion ends near 160 ms there. The kept check therefore bounds the two parts apart: the mount, and the time from the node to the end of the appear animation. The 130 ms total stays the target for a release build, which has not been measured. L5 and L9 take on the mount.
- The check bounds the popup's own appear animation (keyframes named `overlay-*` on the popup and its backdrop). It prints, and does not bound, motion of controls inside the popup. A hover surface that slides to the focused row for 150 ms and a row that fades its colour are feedback inside a popup that has already arrived. Counting them made the Settings dialog and the Layouts popover read 150 to 170 ms with nothing wrong.
- The kept check holds the bounds decided for L1: 115 ms from the node to the end of a dialog's appear, 110 ms for a popover or menu, and at least 15 frames in the 300 ms after the node is in the page with none over 34 ms. Frame gaps are read from the frames' own timestamps, so one dropped frame reads 33 ms and passes, and two in a row read 50 ms and fail.
- Proposal for the owner, not applied: 125 ms for every kind and at least 12 of 15 frames in the 250 ms after mount. The first L1 build wrote these into the table and the script without a decision. The case for them: the end of a 90 ms animation is read on a frame, and one open of the Settings dialog in seven read 121 ms (2026-12-08, quiet machine). The medians were 98, 99, 97 and 101 ms against 115 and 110, so nothing is loosened until the owner decides.
- The Settings dialog drops one frame about 125 ms after mount in three opens of seven, just after its appear ends. No open dropped two. The cause was not found. It is not the backdrop, which has no filter.
- D2's host peek change is built as decided: the overlay lost its 8 px blur and has a translucent ground (`bg-ground/80`) that keeps the host name legible over the workspace. The first L1 build kept the blur, and the second reader rejected that.
- The "Latest" pill in the chat and the custom cursor keep their small blurs. Each covers a few hundred pixels.
- About fifteen scripts in `test:preview`, `browser.mjs` first among them, wait for a Close button the preview no longer shows at start. The chain therefore stopped at its first script before L1 and still does. Repairing them is not L1's work. `perf-popups.mjs` now runs first in the chain, so the L1 budget is checked whatever fails after it. `host-peek.mjs` is in the chain and was repaired for L1: it waits for the workspace in place of that Close button, expects the Ripple switch in Appearance and bounds the macOS reminder's fade to the shared 60 ms exit.
- The first L1 build also rewrote the section 4 row on closing before section 7 changed. Section 7 was rewritten with the owner's words in its own commit (`9e9a79d8`), so the row now agrees with it and stays.
- Tooltips keep their 300 ms delay. That delay is a choice about when a hint appears and no package names it.

**2026-12-08, L2.**

- "The live rate limits" were not added to the usage reply. The reply already carries `live_usage`, the context fill and cost from the agent's own status line. The rate limits the status line reports reach the browser through the parity report (28.54). Copying them into the usage reply would have been a second field for the same value.
- Continue target selection (`auto-continue`) still awaits the probe through `subscriptionUsage`. It shares the same cache, so it starts no second probe for an account, but it can start one with no client attached, and it waits up to the 30 s timeout when it does. Changing it changes which account a session continues on, which D7 rules out here.
- The first read of an account waits up to 100 ms for its history scan before answering without it. A scan that ends in that time is shown at once. One that does not answers with `agent_usage_at: null` and arrives through the account change event.
- A row reserves its lines before the reply as if the agent reports everything. An agent with no history, live signal or windows, or a host before 28.66, gives those lines back when its first reply lands, so that row shrinks once. Claude rows, the case the owner saw, keep one height.
- The plan said the Settings accounts rows keep a fixed height too. Those rows show the parity report, not the usage query, and only the profile popover reads account usage. Their height belongs to L3.
- `h-4` is 18 px in the preview's token scale, not 16. The browser check asserts the usage lines share one height rather than a fixed pixel count.

**2026-12-08, L2 review fixes.**

- `subscription_state: 'unavailable'` also covers windows past their time to live that no read could replace (the retention floor unconfirmed). The first build called those `current`. No new enum value was added: the windows still come with `captured_at`, which says how old they are.
- Clearing a usage cache key does not stop a probe in flight. The key's next probe waits for it to exit instead, so one probe per account holds across a login change. Aborting the child was not chosen, as a killed `claude -p` mid-run is a new behaviour for the agent.
- A login PTY that exits zero with the account still logged in is handled as a changed login. History totals are not cleared on a login: they come from the config directory's transcripts, which a login does not change.

**2026-12-08, L3.**

- D4 says one answer per account. Two are kept, `launch` and `subscription`, because the two checks ask different questions: the guard before a launch runs `checkLoggedIn` in the daemon's environment, where an API key counts, and parity runs the scrubbed `checkSubscriptionLogin`. Using the subscription check before a launch would refuse an owner who launches on a key, which D7 rules out. The guard accepts a fresh positive answer of either kind, since a subscription login also lets the agent launch.
- A stored flag that changes to logged in does not clear the answer. Parity and the guard set the flag from a positive answer, so clearing then would throw away the answer just kept. A change to logged out clears it. A login terminal exit has already cleared it before its own check sets the flag.
- A clear does not stop a check in flight. Its caller still gets that answer, which was live when it was asked, but it is not kept, and the account's next check starts once it has ended, as the usage probe does since the L2 review.
- Continue target selection (`sessions/migration/target.ts`) still runs its login check live. L3 does not name it, and its answer picks which account a session continues on (D7).
- With fresh live windows, parity starts no `claude -p /usage`. It still adds windows the adapter read in the last five minutes, so `usage.windows` is null and `source` is `live_report` only when none were read. Before, the probe ran and `source` was `both`.
- The usage read starts with the login check only when the stored flag says logged in, so a logged-out account starts no probe. Otherwise it waits for a positive answer, as before. The config comparison now runs beside them too.
- Section 4 has no row for L3. Its kept check is the second parity read within a minute: under 200 ms with a 2 s `auth status`, against about 2 s before.
- The L2 notes passed the height of the Settings accounts rows to L3. L3 did not change them. Those rows show the parity report, which arrives whole in one reply, so no value lands on its own after the row is drawn. Whether a row still changes height between the loading state and the report was not checked.

**2026-12-08, L4.**

- L4 said to stop feeding the window `focus` event to the query client. It still reaches the focusManager. With the default off, only the queries that opted in read on it, and an open file must notice a change made in another application, which is a window focus and not a hidden tab. A return reads nothing else.
- D5 says a query opts in when no WebSocket event keeps it current. It was read as no event and no invalidation of the window's own: lists that change only through Puddle's own actions do not opt in. A change made to them in another window or client therefore shows when a view that reads them mounts again or after a reload, where before the next focus read it. Settings and the profile's scratchpad still cross windows through the local sync store, which opts in. Opting in every such list would have kept most of the dozen reads.
- The four polled Git queries no longer opt in. A return reads them only when their focused interval has run out, through the catch-up in `poll-focus.ts`, which covers every polled query, not only those using `focusAwareInterval`. Polling also stretches as the window goes, where before the old rate ran one more tick.
- The engine's `isFetching` was not moved into a ref. A pass skipped while a read runs must run when it ends, and with no state change after an unchanged read only the busy flag would run it. It stays an input of the effect, read in `ShellSync`, which draws nothing, so the shell renders no more.
- Without the focus read, an event lost while the socket was down was no longer caught on the next return. The first connection after an outage now also reads the project catalogue and accounts, beside the sessions and project details it already read.
- The explorer tree, the Git index copy, the commit history and huddle definitions on disk opt in. They read on focus before through the default and nothing else tells them of a change.

**2026-12-08, L4 review.**

- The L4 note above on D5 was wrong in effect. Lists kept only by a window's own invalidations went stale in every other window for as long as it lived, where before the next focus corrected them. Each such change now goes through `lib/queries/window-invalidation.ts`, which tells the other windows on the same origin over a BroadcastChannel, and a unit test fails on a plain invalidation of one of these lists. A change from another client does not reach a window this way, so the project, repository and account lists opt in to focus as D5 asks. That costs three small reads on a return, where the dozen before L4 cost fourteen. Profiles, layouts, config and the scratchpad changed by another client still show only on a remount or reload. A daemon event for catalogue changes would close that and was not built.
- Accounts were listed as kept by events. The account event only changes the login of an account a list already holds, so an account added, removed or renamed elsewhere was never read. Accounts now opt in.
- After an outage only four keys read again, so a query that failed during it stayed in error until remounted, and a daemon replaced by a host update kept its old agents list, capabilities and config on screen. The first connection after an outage now also reads every open query in error and those three host facts.

**2026-12-08, L5.**

- The New agent dialog moved into its own host (`CreateSessionHost.tsx`), which the workspace opens through a ref, so opening it renders no workspace. The shell's opener, used by the profile popover's new agent action, keeps the dialog's last target, as it did before.
- The lean worktree list (`view=list`, protocol 28.73) is local/SSH only. A remote lease, or a host before 28.73, reads the full list as before. A repeated or unknown `view` answers 400, and other query keys stay ignored so the change is additive.
- The Continue on dialog shows the target's capacity only when "Compare accounts" has already read it. It no longer reads the parity report, which starts the agent for every account. A kept review that differs from the fresh one can change the dialog's height by its own lines when the fresh one lands. The check holds the same review both times, so it asserts one height for a second opening. A first opening has no kept review and reserves the lines of the shortest one only, so a busy session's dialog grows when its review answers (see the review fixes below).
- The Sign in dialog cannot be closed while its request is pending: Close is hidden and Escape and outside clicks are refused. The daemon has no route to stop a login PTY short of deleting the account, so a dialog closed before the request answered would leave the login running with nobody to see it. To keep a silent host from holding the dialog open, the request is aborted after 30 seconds and the dialog says so. If the host had started the login, the next Login attaches to the same PTY, as before. A refused request shows its message in the dialog and in the global handler's toast as well.
- Remote & Sync polls every 5 seconds while a pairing invitation is shown, not 30, since a browser is expected to appear for approval in that time. It polls every 30 seconds otherwise.
- The connector capability cache is keyed on the target of `bin/current`, which names an immutable tree, rather than the release version, so a same-version repair counts as a change. The probe still runs one host command per status. It skips starting node with `--version`, not the command itself. A selection that is empty or does not match a plain path pattern is not cached.
- The terminal selects its session's agent type or null, not one boolean, because Ripple also takes the agent type. It is a primitive, so it changes only when that session's kind or agent does.

**2026-12-08, L5 review fixes.**

- The first opening of Continue on for a busy session does not keep its height. With no kept review it reserves one line, the shortest review, and the busy warning and its process list then grow the dialog from 270.6 to 409.1 px in the preview. This is accepted: reserving room for the longest review would leave a quiet session's dialog mostly empty, and the process list has no fixed length. `perf-dialogs.mjs` now measures that opening, prints the growth and asserts only that the review arrived. The quiet session's openings and the busy session's second opening, with its kept review, still must keep one height.
- The move dialog showed capacity from any cached parity report, including one a login had marked stale and one minutes old, so it could say a freshly logged-in target was not logged in. It now uses the report only when it was read under a minute ago and not marked stale since, and follows the cache entry while open.
- A prune or a branch delete updated only the full worktree list, so New agent's lean list could offer a pruned directory for ten seconds. Both now also mark the lean list stale.
- Remote & Sync showed a kept status with no sign that it was being read again. It now says "Checking again · last read <time>" beside the label while it is, which changes no label or control.

**2026-12-13, K21 (the login watch).**

- The L3 notes say a login PTY that exits zero with the account still logged in is handled as a changed login. Every exit now checks the sign-in, whatever its code. A login is handled as changed after an exit zero, or after any exit once the files the agent writes when it signs in changed since the login began. A failed exit with unchanged files still keeps the usage read before it.
- The L3 notes say parity and the guard set the flag from a positive answer. For an agent whose check sees only that credential files exist (`loginCheck: 'presence'`), they now never set it, and nor do the boot check, import or Settings' re-check. Only a watched login whose screen shows the agent ready sets that flag. No adapter declares it yet, so nothing changes for the four agents today.
- The L5 review notes say the daemon has no route to stop a login PTY short of deleting the account. `POST /api/accounts/:id/login/close` (application 28.83) now tells the daemon the dialog closed. It ends the login only after a verified new sign-in, and otherwise ends it once nobody has watched it for five minutes. The Sign in dialog still cannot be closed while its start request is pending, because it has no account stream to close until the host answers.

**2026-12-13, K21 review fixes.**

- K21 ended the agent 2 s after a verified sign-in. It is now ended only when that sign-in has evidence behind it, a changed declared file or a `signed_in` screen verdict, and only once the login has been quiet for 5 s, at most 30 s after the sign-in. An answer from file presence alone, Gemini CLI's until K22, still stores the flag but leaves the agent running under the 5 minute bound.
- The K21 note above says a login is handled as changed after an exit zero. An exit zero of a login the daemon itself abandoned after 5 minutes is the daemon's own kill on Linux and macOS, so it no longer counts: that login is handled as changed only when its declared files changed.
- Claude Code's and Codex's checks read a check that could not run, such as a timeout or a missing binary, as a "no", which stored logged out. They now reject when they get no answer, and every caller leaves the stored flag alone. The check before a launch still refuses, saying the check did not answer, with the same `account_logged_out` code.
- OpenCode's check, which K21 limited to the credential store's metadata, also counts the providers `opencode auth list` prints when the store is absent or empty. That starts one OpenCode process per check for such accounts.
