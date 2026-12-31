# Layouts, host effects and native lifecycle

[Back to windows](README.md)

### Layouts popover integration — 2026-11-07

- 342 focused tests passed across 38 desktop/web/shared files, including native
  capture/application, catalogue projection/signatures, lost-reply observation,
  project routing and the existing workspace layout suite.
- Web TypeScript, targeted ESLint, formatting and whitespace checks passed.
- UI-only Chromium, real coordinators with synthetic native bridge:
  `WINDOW_TRANSFER_KIND=project WINDOW_DOCK_BACK=drag WINDOW_LAYOUT_CATALOGUE=1
  PREVIEW_URL=http://127.0.0.1:5186/ node test/dev/window-transfer.mjs` from
  `packages/web` passed. The actual host popover saved profile/project arrangements
  from the dashboard, preserved the detached editor instance, dirty text and
  selection, duplicated the stored arrangement, and loaded it without creating
  duplicate windows. Project drag-back and host reload then passed. Screenshot
  `/tmp/puddle-live-layout-catalogue.png` was visually reviewed.
- Ordinary browser preview: `node test/dev/layouts/catalogue.mjs` with the same
  `PREVIEW_URL` passed saving without replacing the mounted dirty editor, storing
  a single-tree payload and loading through the browser path. The existing
  `test/dev/pane-drag.mjs` passed split, swap, tab retention, edge move and Escape
  cancellation checks.
- These checks do not establish Electron titlebar/focus behaviour, native OS
  dragging, Command-Q/restart recovery, live PTY continuity or resource overhead.
  Those checks and the remaining cross-window effects audit are still required.

### Native host effects — 2026-11-07

- 292 focused tests passed across 45 files covering desktop window lifecycle,
  host-effect election/claims/IPC, notification lifetime/click routing, renderer
  notification policy, update queries and existing window arrangements/transfers.
- Shared declarations rebuilt; desktop/web TypeScript and targeted lint checks
  passed. Private bridge capability is application 26.21; persisted window and
  named-arrangement versions remain unchanged.
- UI-only Chromium with real election, notification hooks and transfer coordinator:
  `WINDOW_TRANSFER_KIND=session WINDOW_EFFECTS=1
  PREVIEW_URL=http://127.0.0.1:5186/ node test/dev/window-transfer.mjs` from
  `packages/web` passed. A synthetic host-update operation produced repeated reads
  only in the elected window; its detached successor started reading after the
  host closed. The synthetic desktop-update offer appeared only in its elected
  window and survived unmount/remount. Shared attention events produced one sound
  and notification, retained consumed ids across focus changes, respected recent
  terminal-input suppression and focused the existing detached session on click.
  Independent session-window reload also passed afterward. The existing native
  Layouts catalogue plus project drag-return/reload preview regression passed.
- This fixture stubs OS notification delivery and uses an isolated preview socket;
  it neither sends real notifications nor starts a daemon. OS Notification Centre,
  click delivery during an app restart, native focus/drag and live process
  continuity still require the native acceptance below. Cross-profile routing and
  host isolation currently have focused unit evidence, not native OS evidence.

### Native macOS lifecycle and resource observations — 2026-11-07

Passed on macOS 26.5.2 arm64, Electron 43.2.0, Node 22.21.1, against the Vite UI
preview at `127.0.0.1:5186`. Run from the repository root:

```sh
PREVIEW_URL=http://127.0.0.1:5186/ \
PUDDLE_NATIVE_REPORT=/tmp/puddle-native-window-resources.json \
pnpm --filter @puddle-code/desktop test:native-windows
```

The fixture under `desktop/test/windows/native/` bundles the actual desktop main
process, preloads and native keyboard shim. Its build replaces the CLI library
with a preview-only host and asserts no CLI implementation enters the bundle.
Real Electron windows, IPC, menus, persistence and renderer components run with
temporary application data. The preview supplies synthetic projects/files/sessions;
no daemon, SSH connection, installer, PTY or host execution is invoked.

Observed results:

- Migrated a target-only reopen record and opened one host connection. Opened a
  session-backed file through the explorer, changed its Monaco buffer without
  saving, and detached its entire pane through a real right-click/menu gesture.
  The dirty text reached the native pane through the acknowledged transfer.
- Opened the project from its dashboard context menu. Clicking that project again
  focused its existing native window, retaining exactly three windows and one
  preview host connection. Detached panes and projects had no header controls;
  their content bounds sat below the real macOS title bar.
- The title regression sends a synthetic status for an unrelated session through
  the actual WS manager, then checks both document and native window titles.
  Project/pane titles retain `puddle — UI preview`. Shared title ownership now
  prevents host notifications from replacing that identity; focused tests also
  cover host renaming and stale workspace cleanup.
- Closing the host left both detached windows alive and did not close the shared
  connection. The pane entered and left actual native fullscreen. App quit used
  Electron's `app.quit()` and the production checkpoint/quit handlers. Relaunch
  restored only the same project/pane identities, dirty text and one connection.
- Forced a renderer crash, invoked the actual native **Reload** menu, and observed
  the replacement renderer through Electron `webContents`. It recovered the same
  pane identity and unsaved text. Playwright retains its old Page's crashed flag,
  so that flag is not used as evidence of failed renderer recovery.
- Sent SIGKILL only to the isolated test app, relaunched it, and recovered both
  detached identities and dirty text from their durable snapshots. Explicitly
  closing the restored project created its returned workspace record without
  opening a host or closing the independent pane.
- The final run passed with no renderer page errors. 150 focused desktop
  lifecycle/ownership/bounds/reopen and web shell/title tests passed across 23
  files. Web TypeScript and targeted ESLint also passed.
  The existing `WINDOW_TRANSFER_KIND=session WINDOW_EFFECTS=1` Chromium check
  also passed notification suppression, consumed-event handling, host-update
  ownership handover and independent pane reload after the title change.

Resource observations use Electron's process inventory and memory/CPU counters,
following the existing preview-surfaces measurement approach. Each phase settles
for two seconds, samples three seconds of idle time, then performs twenty Monaco
insert/undo pairs at 100 ms intervals while retaining the original dirty text.
The active editor moves to the pane after detachment. Other windows are mostly
occluded; the project window starts empty. No terminal output is generated.

| Window set | Renderer processes | Idle summed working set (MiB) | Editing summed working set (MiB) | Idle CPU (%) | Editing CPU (%) |
| --- | ---: | ---: | ---: | ---: | ---: |
| Host | 1 | 821.2 | 823.0 | 0.07 | 0.35 |
| Host + pane | 2 | 1308.4 | 1321.0 | 0.76 | 2.54 |
| Host + project + pane | 3 | 1639.4 | 1643.3 | 2.61 | 3.08 |

These are single-run development-preview observations (including Vite/debugger
and development React costs), not packaged-app budgets or unique physical-memory
measurements. Working sets sum all Electron processes and can count shared pages
more than once. CPU is the sum of Electron-reported interval percentages; the
workloads and focus differ between phases. The run confirms that each additional
window has its own renderer and material memory cost despite component reuse.
The optional JSON report contains the per-process readings for reproduction.

This does **not** establish physical Command-Q key delivery, actual cross-window
OS dragging, in-flight handoff crash/quit acceptance, monitor unplugging, machine
reboot, signed packaged-app notifications, live terminal/runtime continuity,
SSH/daemon recovery, Linux behaviour, or sustained production resource costs.
The complete checks below remain required; passing native lifecycle checks alone
is not completion of this roadmap.

### Missing resources and simplified titles — 2026-11-07

Implemented native recovery under `web/features/windows/recovery/`, reusing the
existing button, text field, download helper and editor query caches. Native
workspace remount no longer prunes tabs against the current session list. An
unavailable session keeps its tab and displays a placeholder. A failed file/draft
read with retained text displays that text read-only for selection/copy and local
download. It adds no background reads or polling; Retry uses the original query.
Failed project lookups retain the arrangement and show the available drafts with
a Retry action. Successful retries return to the normal editor. Existing file-tab
close confirmation recognises retained drafts even without a loaded Monaco model.
No recovery action recreates a host file or executes saved notebook contents.

Window titles now follow the requested naming: project name only for workspaces,
active file basename or session label for detached panes. They omit app/host
affixes and waiting counts. The shared title owner still prevents unrelated host
status events from overwriting those names. The native title assertions now expect
`puddle` for the preview project and `README.md` for its detached file pane.

The new native resource-loss fixture uses the actual main process/preloads and
synthetic missing-file/session/project responses. It remounts the pane against an
empty session list, verifies both tabs remain, checks the missing-session
placeholder, cancels file discard through the existing dialogue, downloads the
retained text into the fixture's temporary directory, and compares exact bytes.
File/project retries restore normal editing with the original dirty text, and
no file/untitled mutation is issued by these recovery actions. Electron's own
`will-download`/`done` events observe the download; Playwright's browser download
event does not fire for this native path.

The focused command is:

```sh
PUDDLE_NATIVE_RECOVERY_ONLY=1 PREVIEW_URL=http://127.0.0.1:5186/ \
pnpm --filter @puddle-code/desktop test:native-windows
```

The focused run passed on macOS 26.5.2 arm64 / Electron 43.2.0, including the
simplified document/native titles. The automated web window/workspace/editor/shell
suite passed 449 tests across 64 files, and the ordinary-browser pane-drag check
passed split, swap, tab preservation, edge move and cancellation. TypeScript and
targeted ESLint passed.

The full native run currently stops at its focus assertion: all three test
windows reported `isFocused() === false`, including after requesting app focus,
while project routing returned true. Its cause has not been established. The
focused mode explicitly omits OS focus and fullscreen; the default full mode
retains both assertions. Earlier successful native focus/fullscreen observations
above remain historical evidence, not a claim that this increment revalidated them.
The recovery surface screenshot at `/tmp/puddle-native-draft-recovery.png` was
inspected; it uses shared fields/actions inside the existing pane chrome.

Gap identified at this stage: native pane-window close bypassed individual tab discard
review, although its checkpoint retains closed-window drafts. Those closed pane
records need an accessible recovery/close policy before completion. The keyboard
file-tab close gap identified here is addressed by the increment below.
Untitled missing-resource/discard and notebook/preview recovery acceptance have
not run. Keep these gaps separate from the verified ordinary-file recovery path.
