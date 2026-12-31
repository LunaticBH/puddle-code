# Transfers, interruptions and recovery

[Back to windows](README.md)

### Source/preview transfers and native presentation prerequisite — 2026-11-08

The native source/locked-preview regression exposed a workspace crash while
detaching the source pane. Disposing its hidden dirty-diff editor left Monaco's
global hover factory pointing at that editor's disposed child service container.
Later suggest/hover construction failed with `InstantiationService has been
disposed`, including during sibling diff cleanup. The existing pinned Monaco
0.55.1 patch now resolves the renderer-wide standalone service inside this global
factory. Its existing cancellation/disposed-model fixes remain intact. pnpm's
patch hash and the lockfile changed together; no exception filter was added.

The extended native recovery-only suite passed on macOS arm64 using the isolated
UI preview at `127.0.0.1:5188`, including:

- Create a dirty Markdown source and locked preview in separate panes using the
  existing components. Prepare the split with an in-document drop; this is not
  evidence of an OS drag between windows.
- Detach the source with its pane context menu, retain the rendered dirty text
  in the project, then return the source through the pane context-menu action.
- Detach the preview itself, retain the source's dirty model in the project,
  and return the preview. After checkpoint/reload, both panes, the locked view
  mode and the exact unsaved text remain.
- Close one view without discarding the shared draft; the final view still asks
  for discard. Existing quit/relaunch, renderer crash, missing-resource recovery,
  duplicate-window edits, notebook close and last-window teardown checks also pass.

The production web build and 223 focused editor/window-transfer tests passed.
Dirty-diff and workspace-transition browser regressions passed with the patched
dependency. The latter's tab clicks now target the leading edge, inside collapsed
strips and clear of floating view controls; its previous centre click changed the
view instead of selecting the file. Targeted lint and formatting checks passed. An additional
native run while extending the scenario timed out awaiting docking closure with
both windows/text retained; the final run passed both handoffs. The fixture now
reports a visible docking rejection immediately rather than waiting only for
window closure. Stress/interruption acceptance remains required.

The current macOS console reports `CGSSessionScreenIsLocked: true` for the console
session. Full native presentation acceptance now checks this before launching and
fails with an explicit unlock prerequisite. The blocked full-mode command was
verified to exit unsuccessfully; it never silently substitutes recovery-only
coverage. Only console lock booleans are used, and no unlock action is performed.
Focus/fullscreen therefore remain unverified in this increment. Earlier successful
observations remain historical; rerun full mode on an unlocked desktop. Live OS
drag, active notebook/widget execution, real host/runtime recovery, monitor changes
and the remaining requirements below are still open.

### Native transfer interruptions — 2026-11-08

`PREVIEW_URL=http://127.0.0.1:5188/ pnpm --filter @puddle-code/desktop
test:native-window-transfers` passed on macOS arm64 with the UI preview. The
dedicated runner lives under `desktop/test/windows/native/transfers/`. It bundles
the real main process and preloads using the existing compile-time preview host
replacement, rejects CLI implementation inputs, and uses temporary app data.
No daemon is started. An explicitly enabled test-only IPC wrapper holds or
rejects a reply at a chosen boundary; the actual handlers, renderer components,
transfer coordinator and durable state store still run.

Observed cases:

- Crash the destination renderer after its dirty editor mounts but before its
  acceptance reaches the real handler. The durable outcome is cancelled, the
  destination is excluded from reopening, and the source retains the exact dirty
  text both in its model and its persisted working set.
- Crash the source renderer after the destination accepts, before the source's
  commit reaches the real handler. The transfer is cancelled and the source draft
  remains durable. Force-kill only the fixture app and relaunch: one source window
  reopens with its original identity and exact dirty text.
- Reject the source's reply after the real commit succeeds. The renderer observes
  the committed outcome once, retains the draft in the destination and removes
  the transferred source tab. Exactly one prepare and one commit occurred; no
  pending transfer remains.

The runner reported no renderer page errors. Targeted lint and formatting checks
passed. These cases add native renderer-crash and lost-reply evidence for opening
a pane window; they do not cover every handoff boundary, existing-destination
docking, project returns, arrangement transactions, real Command-Q delivery or OS
drag. Those remain part of the acceptance requirements below.

### Existing-destination crash recovery — 2026-11-08

The native transfer runner now also exercises docking into an existing host
window. Before the fix, a destination renderer crash durably cancelled the move
and preserved the source draft, but left the destination marked as restoring.
Reloading that renderer could not make it eligible for another dock. The focused
coordinator regression failed on the stale busy flag, and the native retry left
the source pane open instead of completing the dock.

`WindowTransfers.disconnected` now clears the disconnected renderer's restoration
flag after cancelling its transfers. The replacement reads the durable rollback.
When only the source crashes, the still-running destination remains busy until
its rollback command finishes; a separate regression verifies that fence.

`PREVIEW_URL=http://127.0.0.1:5188/ pnpm --filter @puddle-code/desktop
test:native-window-transfers` passed on macOS arm64 after the fix, including all
three previously recorded cases and these additional observations:

- After destination acceptance, crash the docking source before commit. The
  host removes the staged README tab and restores its prior layout. The source's
  persisted dirty text remains intact, and reloading its renderer recovers it.
- Crash the host destination before acceptance. The move is cancelled, the pane
  keeps its exact dirty text, and the reloaded host has its original layout.
- Invoke the pane's return menu again in the same app process. The dock commits,
  the host displays one README tab with the exact dirty text, the source window
  retires, and no transfer remains pending.

The runner uses DOM context-menu actions through Electron's surviving window
handles after crashes because Playwright retains a crashed flag on its old Page.
Reload and crash use the real Electron webContents lifecycle. These are not OS
drag or keyboard-delivery tests. All five native cases passed without renderer
page errors; 57 focused desktop transfer/lifecycle tests, desktop typechecking,
targeted lint and formatting checks passed. Existing-window
project returns, arrangement interruptions and the other native gates below
remain unverified by this increment.

### Project-return cancellation and destination reply recovery — 2026-11-08

The extended native transfer runner exposed a lost-reply defect in destination
acceptance: a project return committed and closed its source window, but rejecting
the host's acceptance reply left the host's root inert. The dirty text was present
and durable, but the host could not be used until recovery. Before the fix, the
native test failed on the retained interaction fence and the coordinator test
rejected outcome observation from the destination.

The shared destination acceptance helper now observes a failed reply once. A
committed outcome with a working-set revision follows ordinary destination
adoption and releases the interaction fence. Prepared, cancelled, unknown or
unavailable outcomes do not authorise adoption or another acceptance. Cancellation
remains the coordinator's rollback responsibility. Main accepts read-only outcome
observation from either exact participant and returns its own revision; profile
checks and source-only commit/cancel rights remain intact. No wire shape, protocol
version or recovery format changed. Older shells that reject destination
observation retain the existing protected failure rather than retrying the move.

`PREVIEW_URL=http://127.0.0.1:5188/ pnpm --filter @puddle-code/desktop
test:native-window-transfers` passed all seven cases on macOS arm64. The new project
cases use dashboard/sidebar context menus and real main/preload/renderer code:

- Open the dirty project in its dedicated window. Hold its return before commit,
  after the host has mounted the incoming draft. Cancel through the transfer
  bridge and release the held reply. The project remounts its exact dirty text,
  stays open and interactive, and the host returns to its original dashboard.
- Return the project again, rejecting the destination's reply after actual commit.
  The project window closes and is excluded from reopening; the host retains the
  exact dirty text, releases its interaction fence and has no pending transfer.
  Exactly one acceptance, one commit and one observation occur. The host's normal
  dirty-file close review opens; choosing Keep editing retains the text.

All 74 focused web/desktop transfer tests, both package typechecks, targeted lint
and formatting checks passed. No renderer page errors occurred in the native run.
The runner still uses an isolated preview host, synthetic menu gestures and
test-only reply interception. This does not establish OS drag, real Command-Q,
machine/host recovery or every arrangement interruption; those gates remain below.

### App interruption at the transfer commit boundary — 2026-11-08

The native transfer runner now includes app-wide interruption before and after
the durable commit. All ten cases passed on macOS arm64 with
`PREVIEW_URL=http://127.0.0.1:5188/ pnpm --filter @puddle-code/desktop
test:native-window-transfers`. These checks use the same isolated temporary state
and real Electron/main/preload/renderer code as the earlier transfer cases.

- Hold source commit after the destination has mounted its dirty editor. Calling
  `app.quit()` reaches the real quit/checkpoint flow and refuses closure because
  a transfer remains pending. Both windows remain open and inert, and the
  prepared record remains durable. The fixture records `showErrorBox` arguments
  instead of showing a blocking OS dialogue; it does not replace the quit decision.
- SIGKILL that fixture app while the transfer is still prepared. Relaunch cancels
  the pending record, restores only the original source identity and retains its
  exact dirty text. No staged destination is reopened.
- Start a new move and hold the source reply after the actual commit. Confirm the
  source still has its old live model, then SIGKILL the fixture app. Relaunch
  restores the host and destination identities, with the dirty file only in the
  destination. The source's durable buffers are empty and its file tab is absent.
  The committed outcome remains recorded and no pending transfer remains.
- Quit that recovered app cleanly and relaunch again. The same identities and
  ownership remain, with one connection per launch and exactly one connection
  teardown on clean quit.

The runner reported no renderer page errors; targeted lint and formatting checks
passed. This verifies app-level quit/interruption handling, not physical Command-Q
key delivery, power loss, filesystem durability under power failure, or host/runtime
restart. Arrangement transactions and the remaining requirements below still need
their own acceptance evidence.

### Latest completed native run before headless-only work — 2026-11-08

Before the user's request to stop disruptive desktop testing, the existing full
native suite completed successfully on macOS arm64 against the isolated preview
at `127.0.0.1:5188`, reporting `omitted: []`. It verified project navigation/focus,
host-independent pane lifetime, real fullscreen entry/exit, name-only native
titles, dirty-editor/notebook/preview handoffs, missing-resource recovery,
renderer reload, app interruption and close-review/relaunch. The process exited
successfully and its fixture windows closed. No further native runs were launched
after that request. This supersedes the earlier locked-console prerequisite for
that run only; it does not establish OS drag, physical Command-Q or other platforms.
