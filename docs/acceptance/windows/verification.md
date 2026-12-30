# Verification record

[Back to windows](README.md)

## Verification record

2026-11-07, macOS development checkout:

- Desktop tests and web workspace/editor/window tests:
  446 tests passed across 60 files. SSH askpass fixtures required loopback access outside the
  restricted sandbox; no production daemon was started.
- Desktop and web TypeScript checks passed after rebuilding shared declarations.
- Targeted ESLint and whitespace checks passed; the production web build passed
  with its large-chunk advisory.
- UI-only Chromium preview on port 5186, `web/test/dev/windows.mjs`: all three
  presentations and unsaved-editor text restoration across reload passed,
  including a 600px-wide pane window. This uses a synthetic desktop bridge and
  is not evidence of native window dragging or live transfer correctness.

These are intermediate results. Rerun appropriate checks after remaining changes
and replace this record with the final verified scope.

The subsequent close/quit checkpoint increment passed 49 focused desktop/web tests,
including withheld/failed acknowledgements, sibling admission, renderer replacement,
late buffer notifications, and quit cancellation. Native OS acceptance remains
pending. The UI-only Chromium check also passed immediate unsaved-editor
checkpointing before the debounce timer, interaction fencing, cancellation, and
reload recovery in all three presentations. Host refresh/reload checkpointing
was added in the later increment below. A renderer crash can only recover the
last durable snapshot.

The pane projection increment passed all 17 web window tests and the web
TypeScript/targeted ESLint checks. Coverage includes dirty duplicate views,
unrelated project slices, stale pane selection, and preventing inactive historical
layout trees from recapturing a moved buffer during React cleanup.

The live pane increment passed 468 tests across 65 desktop/web test files,
including destination failure, both handoff acknowledgements, source disconnection,
timeout, wrong-window/profile replies, lost commit replies, and overlapping quit.
The shared API contract suite separately passed all 18 tests. The final late-draft
recovery adjustment also passed all 21 web window tests.
Desktop/web type checks, targeted lint, and the production web build passed.
`web/test/dev/window-transfer.mjs` uses real desktop state/transfer modules with
isolated Chromium pages: context-menu detachment, dirty text, source view removal,
closing the host, and independent pane reload all passed. The screenshot is
`/tmp/puddle-live-pane-transfer.png`. This is integrated renderer coverage, not
native OS drag, title-bar, or process-restart acceptance.

To repeat the integrated check, run the UI-only preview, then
`PREVIEW_URL=http://127.0.0.1:5174/ pnpm --filter @puddle/web exec node test/dev/window-transfer.mjs`.
The script builds the desktop state/transfer modules into an isolated temporary
directory and cleans up its browser and state afterwards. It never calls host
bootstrap or starts a daemon.

The same integrated check now accepts `WINDOW_TRANSFER_KIND=file` and
`WINDOW_TRANSFER_KIND=session`. Both passed against the UI-only preview; the file
case additionally repeats its open action and verifies reuse of the existing
window, while the session case checks the unchanged terminal session reference
and removal of the source terminal. This increment also passed 113 focused
desktop/window/explorer tests across 19 files, the 18 shared API contract tests,
desktop/web TypeScript checks and targeted ESLint. Untitled, diff and preview
menu wiring is implemented; their integrated transfer acceptance remains pending.

The docking-projection and view-key increment passed 106 window/layout tests
across eight files, web TypeScript and targeted ESLint. The integrated pane and
file checks also passed restored editor selection as well as dirty text, including
an independent destination reload. These runs still exercise Chromium renderers,
not native drag/dock gestures.

The navigation-checkpoint increment passed 77 tests across 11 files, including
sibling save failure, duplicate refresh requests, native reload/force-reload,
Command-Q during refresh, bounded navigation failure, the renderer refresh
controller and the shared API contract. Desktop/web TypeScript and targeted
ESLint passed. The integrated pane script also edited immediately before its
native-style reload, ahead of the normal persistence timer, then recovered the
latest text and selection with its host window closed. Its reload bridge uses
the actual command/checkpoint modules in isolated Chromium; Electron menu and
OS acceptance remain separate and pending.

The live menu-return increment passed 231 tests across 24 window/layout/lifecycle
and shared-contract files, desktop/web TypeScript and targeted ESLint. The
production web build passed with its existing large-chunk advisory. Tests cover
destination planning/staging/rollback, cancellation during an asynchronous plan,
route retention before commit, dirty conflicts, stale revisions, late cleanup
drafts, and source retirement failure without replay.
The integrated Chromium script passed with `WINDOW_DOCK_BACK=1`: detach a dirty
editor, reopen a clean view in the host, change selection in the detached pane,
return through the context menu, retain both editor views, retire the source and
reload the host with the latest text/selection. Combining that option with
`WINDOW_TRANSFER_KIND=session` passed terminal return with an unchanged session
reference. These are UI-only checks using the real desktop coordinator and state
modules through a synthetic native bridge; they do not prove OS drag/focus,
live PTY continuity, crash recovery or project-window return acceptance.

The native pane-drag increment passed the 237-test window/layout/contract suite
across 25 files; a subsequent visible-project routing test also passed. Desktop/web
TypeScript, targeted ESLint and formatting passed; the production web build passed
with its existing large-chunk advisory. `WINDOW_DOCK_BACK=drag` in the integrated
Chromium script exercises the real source drag event, main-process offer, source
command and destination drop listener, then verifies text/selection and reload.
Both editor and terminal cases passed. This forwards the DataTransfer payload between isolated
pages; it does not simulate an OS drag between native windows. The ordinary
browser `web/test/dev/pane-drag.mjs` check passed tab splits, whole-pane swaps,
edge placement, all-tab preservation and Escape cancellation. Native single-tab
edge usability, cross-window Escape, iframe drop surfaces and OS focus remain
acceptance items.

The tab-transfer increment passed 334 tests across 40 desktop/window, web
window/layout/tab/session/explorer and shared-contract files, after correcting a
test fixture that attempted to mutate a durable window identity. Type checks,
targeted ESLint and the production web build passed. The later stale-preview
selection adjustment passed all 48 focused window tests across 11 files.
`WINDOW_ADD_TAB=file`, `session` and `tab` passed in the integrated Chromium
script: start with a dirty detached file, drop another file/session into its strip,
retain both tabs and drafts, and reload. The file cases check imported selection;
the session case checks the unchanged session reference. The `tab` case also
uses real Chromium mouse dragging within the receiving renderer to split the
second tab, verifying that it moves instead of leaving an extra copy. Whole-pane
drag return and the ordinary browser drag regression both passed again. Cross-window
payload forwarding still uses the synthetic native bridge; OS and live runtime
acceptance have not been inferred from these checks.

The project-handoff foundation passed 260 tests across 27 desktop lifecycle/window,
web window/layout and shared-contract files. Desktop/web TypeScript, targeted
ESLint and whitespace checks passed. New tests cover complete and mixed-project
extraction, independent dirty duplicates, unknown sessions, returned-project lookup
and restart state, duplicate owners, source reopening during planning, destination
failure and commit persistence failure. The existing destination controller also
stages and accepts a project with its requested session route. No new project UI
or native close integration was exercised, and no native acceptance is implied.
The following increment adds those controls and their navigation/close integration.

The project-controls increment passed 269 tests across 28 window/lifecycle/layout
and shared-contract files, desktop/web TypeScript and targeted ESLint. The web
production build passed with its existing chunk-size advisory. The new main-process
fixture distinguishes explicit project closure from successful Command-Q, including
dirty checkpoint retention with no host window. Registry tests cover repeated focus,
session routes, returned-state reopening, failed/cancelled native creation and
delegation from a detached window. Projection tests cover mode changes without
resurrecting moved views or overriding the latest returned slice.

`WINDOW_TRANSFER_KIND=project` passed in `web/test/dev/window-transfer.mjs`:
dashboard context-menu open, dirty text/selection handoff, preserved sidebars,
host link and history redirection without duplicates, native-style session-target
activation, closing the host, further unsaved editing, project-menu return with
no host open, and restoring that text when the host opens again. The screenshot
is `/tmp/puddle-live-project-return.png`. A first extended run clicked a tab's
hover action instead of its activation area; correcting the test's click position
made that session-navigation check pass. Existing native pane drag/return and
ordinary browser pane-drag checks also passed. These use isolated Chromium and
the real coordinators through a synthetic bridge. Platform focus/Space behaviour,
actual title bars, restart/SSH recovery and individual palette/notification UI
gestures still require acceptance; shared routing alone is not evidence for every
native gesture.

The project drag/return increment and directory reorganisation passed 275 tests
across 28 window, lifecycle, layout and shared-contract files. Shared, desktop and
web TypeScript, targeted ESLint, formatting and whitespace checks passed. The web
production build passed with its existing chunk-size advisory. Recovery tests
reload the durable store before and after live project commit, verifying original
ownership before confirmation and destination ownership after it. Source tests
include model-cleanup edits in the final capture and restore the original project
after a refused merge. Registered project drag tests reject foreign hosts,
profiles and invalid sources and prevent a consumed offer from dispatching twice.

`WINDOW_TRANSFER_KIND=project WINDOW_DOCK_BACK=drag` passed the Chromium handoff,
including native-style project reload, drop-highlight expiry, complete return,
source dismissal and host reload with the editor still selected. The menu-return
variant (`WINDOW_DOCK_BACK=1`), independent project closure/return with no host,
existing pane drag/return and ordinary browser pane-drag regressions also passed.
The inspected returned-workspace screenshot is
`/tmp/puddle-live-project-docking.png`. These fixtures use real coordinators and
synthetic bridge/DataTransfer delivery; native OS dragging, collapsed-label
gestures, monitor placement, live PTY continuity and restart remain unverified.

The named-arrangement storage/projection increment passed the 230-test window,
layout, database, saved-layout HTTP and shared-contract suite across 25 files.
After adding dashboard-untitled and project-only capture cases plus native-record
reopen validation, all seven focused capture/migration tests passed. Shared,
daemon and web TypeScript and targeted ESLint passed. Tests cover old-row migration,
native descriptor round trips, rename/duplicate, legacy tree overwrite, explicit
clear, unknown versions and transient-data rejection, project scope, mixed panes,
duplicate editor views, terminal deduplication and no mutation of source state.
No coordinated native capture/apply or save/load UI acceptance is claimed.

The coordinated capture/transaction increment passed 182 window, lifecycle and
shared-contract tests across 26 files, shared/desktop/web TypeScript and targeted
ESLint. After adding staged-placement coverage, all 11 arrangement-persistence
tests passed. The capture coordinator tests cover scoped checkpointed reads,
closed returned projects, all-reply waiting after failure, changed routes and
resumption failure. The main-process fixture exercises host-only capture IPC and
actual correlated checkpoint/resume commands for both renderers. Persistence tests
cover atomic commit/restart, interrupted preparation, dirty retention, stale
revisions, cross-scope rejection, foreign acknowledgements, competing handoffs,
membership exclusion, duplicate/project replacement ownership, local placement,
write failure and format-2 migration. The existing isolated Chromium project
drag/return fixture also passed with recovery format 3, including source closure
and host reload. No native apply handshake or named-layout UI acceptance is
established by these tests.

The renderer-participation increment passed 196 window/lifecycle/shared-contract
tests across 28 files, shared/desktop/web TypeScript and targeted ESLint. New
tests exercise the actual renderer command queue with the atomic native store:
all participants vote before ownership changes, a failed mount cancels the set,
and restart retains the chosen outcome and drafts. Focused cases cover a wrong
profile/route/nonce, stale prepared versions, unconfirmed outcomes, bounded
mounting, late source/destination cleanup edits, new-window cancellation, repeated
finish observations and retiring-source verification. A source which becomes a
destination must vote again after staging.

The isolated Chromium check
`WINDOW_TRANSFER_KIND=project WINDOW_DOCK_BACK=drag WINDOW_LAYOUT_HANDSHAKE=1 PREVIEW_URL=http://127.0.0.1:5186/ node test/dev/window-transfer.mjs`
(from `packages/web`) exercises the real Workspace/dashboard hooks. It stages a
new pane, verifies its dirty text and interaction fence, cancels back to both
original windows, then stages/verifies/commits the existing pair and checks text,
selection and resumed interaction. Project drag-back, atomic source closure and
host reload also pass. The inspected screenshot is
`/tmp/puddle-live-layout-handshake.png`. The fixture's arrangement sequence lives
under `test/dev/windows/arrangements/`; it supplies the plan directly, so this is
renderer handshake acceptance, not named-layout matching/apply UI or native OS
window acceptance.

The native apply increment passed 220 window/lifecycle/shared-contract tests across
32 files, shared/desktop/web TypeScript, targeted ESLint and formatting. Coverage
includes actual renderer planning and correlated commands, scoped matching,
repeated loads, retained closed slots, placement, cancellation before preparation,
failed mounts, replaced renderers, lost finish acknowledgements, failed atomic
commit, other project/profile/host isolation, mixed panes, divergent dirty copies,
orphan-draft recovery, duplicate editor views and view-key translation. Exceptional
new-window recovery also retains omitted drafts from a reopened closed slot.
The additional workspace-layout and client-settings regression suite passed all
136 tests across eight files.

The isolated Chromium command
`WINDOW_TRANSFER_KIND=project WINDOW_DOCK_BACK=drag WINDOW_LAYOUT_APPLY=1 PREVIEW_URL=http://127.0.0.1:5186/ node test/dev/window-transfer.mjs`
(from `packages/web`) passed with the real native coordinator and renderer planner.
It creates a missing pane slot, reapplies without duplicates, retires the superseded
pane after acceptance and preserves dirty text/selection. It then verifies project
drag-back and host reload, applies a different native layout mode, checks it survives
remount/reload without changing the client preference, and exercises the actual
Appearance switch when the default already equals the requested value. The inspected
screenshot is `/tmp/puddle-live-layout-apply.png`. The preview harness now disconnects
its old command registration on document navigation, matching Electron's lifecycle.
The ordinary native-pane drag/return and browser pane-drag regressions also passed.
These tests supply arrangements directly through the private capability; named-layout
popover save/load and native OS acceptance remain pending.

Native acceptance had not run at that increment; the later native record follows.
Use an isolated UI preview for desktop interaction;
start any real daemon from a plain shell, never from a coding-agent session.
