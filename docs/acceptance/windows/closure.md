# Tab closure, duplicate views and draft recovery

[Back to windows](README.md)

### Shared tab-close review — 2026-11-07

Keyboard editor-tab closure now invokes the mounted tab's existing close control
through a workspace-local registry under `workspace/tabs/close/`. Entries include
both pane and tab identity, so duplicate file views do not share a close callback.
Unmounted/loading controls cannot authorise closure; the lazy button is disabled
until its dirty-file policy is available. Untitled tabs go directly to their
workspace-owned draft-deletion dialogue, without first discarding through the
ordinary-file dialogue. Terminal tab closure remains view-only.

The browser regression also exposed a pending-write race in the existing file
discard path: tab cleanup could flush the latest debounced draft after deletion.
Approved discard now cancels local pending writers for that exact session/path/root
before deleting the cached draft. The editor's normal unmount still flushes pending
edits when no discard was approved. This does not discard independent peer-window
models or change file-save/conflict policy.

The new `web/test/workspace/tabs/close/close.browser.mjs` check runs against the
daemon-free preview and is included in `test:preview`. It delays the close chunk,
checks that keyboard closure cannot bypass the disabled fallback, verifies both
keyboard/button cancellation preserve dirty text, discards during the writer's
debounce, reopens the clean disk content, and closes a clean tab without a dialogue.
It passed with `PREVIEW_URL=http://127.0.0.1:5186/`. The targeted editor, workspace,
draft-persistence and title unit suite passed 359 tests across 44 files.

The native recovery fixture additionally sends Command-W while the unavailable
file's recovered text has focus. It observes the existing discard dialogue,
cancels it and verifies both tabs and the exact retained text remain. The focused
native command above passed on macOS arm64, explicitly omitting native focus and
fullscreen. Native **window** closure was still separate at this stage; the next
increment adds pane-wide review. Untitled deletion,
duplicate-view discard and rapid dialogue reopening during exit animation have
not been established by these checks.

### Native pane close review — 2026-11-07

Application 26.22 adds a private `review-close` dispatch and optional
`closeReviewedPane` completion. The renderer acknowledges dispatch immediately,
then reviews dirty file and untitled tabs through their existing dialogues. The
shared asynchronous review controller coalesces repeated requests and rejects
stale approval callbacks after cancellation or unmount. App quit/checkpoint and
working-set locks cancel native review; they do not interpret it as discard
consent. Main validates completion against the registered pane/main-frame/origin,
checkpoints again and refuses to close while the authoritative working set still
contains dirty buffers or untitled tabs. No terminal stop, file save or execution
is performed by close review.

Approved untitled deletion cancels pending draft PUTs and awaits writes already
in flight, including writers from inactive/unmounted tabs, before DELETE. Failure
keeps the dialogue and draft available. Cancellation while an approved host request
is in flight retains local recovery text. Native close reviews one current tab at
a time; if a later tab is kept, earlier explicitly approved discards stay applied.
Dialogue clicks no longer bubble into an inactive file chip and resurrect its old
layout. Closing the last native window now excludes destroyed windows from the
quit snapshot, even if `window-all-closed` precedes the final `closed` handler.

The focused native fixture passed on macOS arm64 with synthetic host/draft storage:

- A clean file opened in its own pane closes without a dialogue, including immediate
  completion before review dispatch acknowledgement, while siblings retain the connection.
- Duplicate close requests show one file dialogue. App quit during that review
  restores the same pane and its dirty text on relaunch.
- A renderer completion request that skips review is rejected by the final dirty
  checkpoint and returns to the existing dialogue. Keep editing preserves the pane.
- Closing an inactive dirty file proceeds to the untitled draft's own dialogue.
  Cancelling that dialogue retains the draft. Discard waits for a held PUT;
  a synthetic DELETE denial keeps review open, and a subsequent approved retry
  closes the pane.
- The final window stays out of the reopen set, retained buffers are empty after
  approved discard, and the shared preview connection is stopped exactly once.

The fixture uses the actual main process and preloads with CLI implementation
excluded. Its fake frontend now implements the real `stop()` contract; last-window
teardown is checked explicitly. The command remains
`PUDDLE_NATIVE_RECOVERY_ONLY=1 PREVIEW_URL=http://127.0.0.1:5186/ pnpm --filter @puddle-code/desktop test:native-windows`.
Native OS focus/fullscreen remain explicitly omitted by this mode. The ordinary
browser close regression passed, as did 606 tests across 83 shared, desktop-window,
web-window, workspace, editor, draft-persistence and title files. Targeted lint and
web/desktop TypeScript checks passed.

At this stage, orphaned buffers and unavailable project/tab controls kept the pane
open without an explicit recovery discard route. The increment below adds that
route and verifies missing-profile draft deletion. An unavailable renderer still
needs reload before review. Duplicate-view discard, notebook/preview-specific
close state, and native crash/transfer interruption during every review phase
remain unverified.

### Closing from draft recovery — 2026-11-08

Native panes now reuse the existing file and untitled discard dialogues from the
missing-project recovery surface. The fixed native profile remains selected when
the profile disappears, keeping its retained drafts accessible. Confirmed
`404/not_found` from an approved untitled DELETE allows the local draft to retire;
permission failures, other errors and lost replies still retain it.

Retained buffers without authoritative editable tabs appear in a collapsible
recovery area above the existing workspace. Its child position stays stable, so
showing recovery does not remount healthy editors. Recovery reads a cached buffer
snapshot rather than querying Monaco during render. Each orphan can be copied,
downloaded or explicitly discarded through the shared close dialogue. Orphan
discard removes only this window's retained copy: it neither deletes a host file
nor cancels/deletes an independently cached draft with the same identity. Native
close reviews these copies before ordinary tabs, then uses the existing final
main-process checkpoint.

The extended isolated native fixture passed on macOS arm64 with the actual main
process/preloads and synthetic host storage; CLI implementation remains excluded.
Its new scenario verifies:

- Revealing an orphan keeps the same Monaco editor ids and exact retained text.
- Keeping the orphan or file during close leaves the pane and text available.
- Removing both project and profile exposes file, untitled and orphan text in
  recovery, with all three discard controls still reachable.
- Approved orphan discard preserves independently stored IndexedDB text for the
  same file. No file or untitled mutation occurs before explicit untitled discard.
- Approved untitled discard receives canonical missing-profile confirmation,
  closes the pane and removes its retained buffers from the native working set.

The same run also passed existing host-independent lifetime, app quit/relaunch,
renderer crash/Reload, forced app interruption, missing-resource retry/download,
and last-window close checks. Run it with
`PUDDLE_NATIVE_RECOVERY_ONLY=1 PREVIEW_URL=http://127.0.0.1:5186/ pnpm --filter @puddle-code/desktop test:native-windows`.
This mode explicitly omits native focus/fullscreen and uses no live daemon or PTY.
The fixture retains sufficient Resource Timing entries to resolve the loaded Vite
modules and verifies injected recovery state through the native persistence bridge.

All 596 selected tests across 83 shared/desktop-window/web-window/workspace/editor,
untitled-query, draft-persistence and title files passed, as did web TypeScript,
targeted formatting/ESLint checks and the ordinary Chromium keyboard/button
tab-close regression. Recovery screenshots
`/tmp/puddle-native-close-recovery.png` and `/tmp/puddle-native-orphan-recovery.png`
were inspected; shared recovery actions stay grouped and the existing editor
remains visible below the orphan disclosure. The broader acceptance requirements
below remain open. The following increment adds duplicate-view and notebook
close coverage; native focus/fullscreen, other preview surfaces, real
transport/runtime recovery and interruption at every transfer phase remain open.

### Duplicate views and notebook close — 2026-11-08

Closing one duplicate file tab previously cancelled all writers and removed the
file's native recovery readers even while another view retained its dirty model.
The shared close control now counts the full renderer working set before discard:
inactive tabs and parked project slices count, obsolete slices from the other
layout mode do not. Session, path and root distinguish buffers; commit and
untitled models are separate. Closing a duplicate preserves the model and draft;
the final view uses the existing discard dialogue. Approval rechecks ownership
in case another view appeared while the dialogue was open. The policy lives under
`workspace/tabs/close/`, with the same scope around normal and recovery workspaces.

The Chromium duplicate-view regression passed: drag a file from the explorer into
a second pane, close one view without discard, verify the remaining model and
IndexedDB draft, reload, cancel final-view close, then approve discard and reopen
the clean disk content. The ordinary keyboard/button close regression also passed.
Both are included in `test:preview`. Pure coverage includes inactive source,
preview and diff references, root/session separation and authoritative project
versus profile trees.

The native recovery-only suite passed on macOS arm64 with two added scenarios:

- Edit the same file differently in a project and pane window. Cancel pane close,
  then discard its copy. The project's own text remains in its model and durable
  native state, survives checkpoint/reload and continues persisting later edits.
- Open a notebook in a pane, switch to notebook view and change the real cell
  model through its normal change handler. Cancel native close, checkpoint/reload,
  and verify the complete edited notebook JSON, saved output and execution count.
  Explicit discard closes the pane without an observed file save or kernel action.
  This is model/lifecycle coverage, not native OS keyboard-delivery verification.

The full run also passed its existing quit/relaunch, renderer crash/reload,
interruption, missing-resource and last-window-close checks, with no renderer
console errors. An earlier run passed the scenarios but failed that final console
check because the shared Vite dependency cache referenced a missing Python
highlighting chunk. The successful run used a UI-only Vite server on port 5188
with a separate temporary `cacheDir`, followed by
`PUDDLE_NATIVE_RECOVERY_ONLY=1 PREVIEW_URL=http://127.0.0.1:5188/ pnpm --filter @puddle-code/desktop test:native-windows`.
No console-error assertion was relaxed. No daemon or real kernel was started.

All 598 selected unit tests across 84 files passed, alongside web TypeScript,
targeted ESLint and formatting checks. Native focus/fullscreen remain explicitly
omitted in this mode. Source/preview-pair transfer is covered by the next increment.
Active notebook execution and widgets, every transfer interruption phase, real
host/runtime recovery and the other requirements below still need their own evidence.
