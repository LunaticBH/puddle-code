# Responsiveness, idle cost and shutdown

Status: plan written 2026-12-08. Nothing in it is built yet. The acceptance record is `docs/acceptance/responsiveness.md`.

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
| Any popup, node in the page to the end of its appear animation | 125 ms | 210 for a dialog, 180 for a popover |
| Any popup, frames in the 250 ms after its node is in the page | at least 12 of 15, none over 34 ms | 5 in 300 ms, worst 60 |
| Dialog, pointer event to animations ended, release build | 130 ms | not measured |
| A read that a popup makes on open | never awaits a process. Answers in under 200 ms with a fake `claude` that sleeps 5 s | waits |
| Return of focus to the window, nothing open | no request unless its query asked for it by name | about a dozen |
| Daemon with accounts, no session, no client, one hour | no process started, no request paused | several starts, one pause |
| Each idle session, no viewer | no process on a fixed clock faster than once a minute | `ps` every 3 s |
| Shutting down | section 7, being rewritten: closing changes nothing, and one Shut down action stops everything it lists | none |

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

**S1 to S4. Shutdown on close.** See section 7. These start after the owner has answered its questions.

## 7. Shutdown on close

### What has to be true

- Every way of closing Puddle either stops the daemon, its runtime owners and the connector, or asks. The default answer stops them.
- "Keep running" is a choice the owner made, and Puddle says so where he can see it.
- A stop is the existing reviewed stop. It never kills blindly, it never loses a transcript, and a session it stops can be resumed later.
- Nothing prompts when nothing is running.

### Proposed design

- **S1. A stop command and the terminal.** `puddle stop [user@host]` stops the host's sessions through the reviewed runtime stop, then the daemon and the connector, and reports what it stopped and anything it could not. In a foreground launch the first Ctrl+C asks "Stop Puddle and its N running sessions?" with stop as the default, and a second Ctrl+C keeps the old behaviour of leaving at once. `puddle kill` gains the same question for a backgrounded frontend.
- **S2. The browser.** A tab cannot ask on close. So the app gets a Quit action that runs the same stop, and the frontend watches for clients. When the last browser has been gone for two minutes and "keep running" is off, the frontend runs the stop and exits. Two minutes covers a reload and a brief disconnect.
- **S3. The desktop app.** Closing the last window asks the same question in a native dialog. Quit from the menu does too.
- **S4. Keep running.** One host setting, off by default: "Keep Puddle running in the background". Turning remote access on asks whether to turn it on too, since remote access is useless without it. While it is on, the top bar says that Puddle stays running after close.

### Questions for the owner

Work on S1 to S4 waits for these. The defaults are what gets built if he does not answer.

1. When he closes Puddle while an agent is in the middle of a turn, should the default still be to stop it? Default: yes, after one question that names the working sessions. The conversation resumes later from its transcript, and the unfinished turn is lost.
2. Is two minutes the right wait after the last browser tab closes? Default: two minutes.
3. Should "keep running" be one setting for the host, or a choice at each close? Default: both. The setting decides what happens when nobody can be asked, and the question at close can override it once.
4. On a host with a system service (systemd or launchd), stopping the daemon means stopping the service, which will start again at next login unless it is disabled. Should a stop also disable start at login? Default: no. Stop leaves the service installed and stopped until the next launch.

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
- The settle bound is 125 ms for every kind and not 115 and 110 as first written. The end of a 90 ms animation is read on a frame, so it lands between 95 and 117 ms. A tighter bound fails on a busy machine with nothing wrong, and 125 still fails for any animation of 110 ms or more.
- The frame count is taken over the 250 ms after the node is in the page, at least 12 of the 15 a 60 Hz display shows. Counting from the pointer event put the Settings dialog exactly on the limit because of its mount.
- D2 said the host peek overlay would lose its 8 px blur. It keeps it. SPEC states that this overlay has no tinted ground of its own, and the blur is what keeps the host name legible over a workspace. It shows only while a chord is held, or briefly on returning to the window when that option is on, so it is not on the path of any popup. Its fade follows the shared times.
- The "Latest" pill in the chat and the custom cursor keep their small blurs. Each covers a few hundred pixels.
- `packages/web/test/dev/host-peek.mjs` fails in the WSL clone before it reaches anything L1 changed: it waits for a Close button the preview no longer shows at start, and it expects a settings list without the Ripple switch. It is not in `test:preview`. Its two blur and ground assertions passed in a temporary copy with those steps relaxed. Its new fade bound (450 to 790 ms) was not reached.
- Tooltips keep their 300 ms delay. That delay is a choice about when a hint appears and no package names it.
