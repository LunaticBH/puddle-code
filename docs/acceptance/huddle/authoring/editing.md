# Graph drafts, saves and inactive authoring

[Back to huddle](../README.md)

## Implemented: editable manifest graph and shared source drafts

Graph views now edit the same Monaco text model as their `huddle.json` source tab.
Add node offers searchable Run/Result built-ins and references to local component
contracts. Connections have labelled output/input selectors and explicit
disconnect controls, usable with keyboard or touch. Delete node removes its
incident edges while retaining component files. Each graph edit is an undo step;
Undo/Redo also traverses edits made in the ordinary JSON source editor. Invalid
JSON, future formats and mismatched directory ids disable graph edits without
rewriting the source. Graph validation displays diagnostics for incomplete drafts.

The inspector generates literal/variable binding controls from component parameters:
text, booleans and general JSON values, with declared variable choices, explicit
Apply/Clear and visible defaults. Worktree fields retain explicit roots or variable
references. Node colours use the existing swatches/custom picker and icons use the
profile catalogue in the existing popover. Resource-specific pickers, richer
prompt/enum controls, variable declaration editing and feedback-edge controls are
still pending. Adding a local node references its contract; it does not generate
its script or template files.

Save and the normal save shortcut use the **existing editor file save path**, with
its loaded mtime, stale-file rejection, opt-in comparison and reconciliation.
The separate application-28.1 full-capture digest save API remains available for
structured authoring; this UI increment does not route ordinary source buffers
through it or claim whole-component-bundle compare-and-swap. Saving never applies
a revision or runs a node. Clean manifests follow the editor's focus-aware file
refresh; dirty manifests keep their text when an agent changes disk. Newly
referenced local component contracts load after Save/Refresh. Live component-file
observation remains pending.

The existing IndexedDB draft writer and native buffer capture retain edits.
Huddle tabs count as holders of their manifest even with no source tab open:
pane/tab/project transfers, arrangement planning, orphan recovery, native close
review and model lifetimes recognise that relationship. Separate source tabs
or duplicate huddle views retain a copy during transfer. Divergent native drafts
still refuse a silent merge. Closing one of multiple views does not discard shared
edits; closing the final view uses the existing Keep editing/Discard dialogue.
Save is available in the editor before closing; a Save choice inside that close
dialogue remains pending. Archive retains a source tab so removing the session
view cannot silently discard its buffer. App/runtime protocols and desktop storage
format are unchanged. The save registry now retains all mounted holders, restoring
the surviving graph/source saver when the newest holder unmounts.

Built-in contracts now live in `shared/huddle/components/core.ts`, used by both
the runtime and UI; the daemon forwarding path was removed. New UI logic is
grouped under `huddle/documents/` and `huddle/inspector/`.

Evidence: 474 shared/workspace/window/editor unit tests passed in 63 files, plus
38 isolated daemon authoring/source/scheduler tests in 3 files. The headless
`test/huddle/editing.browser.mjs` passes node/connection edits, undo/redo,
icon/colour changes, keyboard Save, shared JSON edits, stale-save comparison,
custom string/boolean/JSON/worktree-variable settings, and duplicate-view/final
view close review. It asserts no Start/Run/Resume request. The existing huddle
creation/inspection/narrow-view browser check also passed. All 13 existing headless
window acceptance cases passed in one run, including transfers, arrangements,
workspace continuity and component regressions. Native OS transfer,
browser reload and complete graph view-state acceptance remain separate work.

## Implemented: revision-checked source saves

Application **28.1** adds `PUT /api/huddle/:profile/definitions/:id` for local/SSH
authoring. The body is `{ project_id, worktree, expected_digest, edit }`, where
`edit` is either `{ file: "huddle.json", value: <format-1 definition> }` or
`{ file: "layout.json", value: <format-1 layout> }`. The response uses the existing
document/digest/diagnostics shape. Other files and arbitrary paths are not accepted.
Unknown fields/formats are rejected rather than dropped, and the definition id
must match the directory. Structurally valid drafts may have graph diagnostics;
saving them never activates them or creates an owner/session/provider operation.
Editing an existing definition requires no capable runtime selection.

The service holds the existing repository mutation lock, checks profile/worktree
scope and request authority, captures current source, compares `expected_digest`,
and performs storage admission. Before publication, the writer rechecks authority,
ordinary directories, every captured file's bytes and absent-layout state. Changed
source returns `409 huddle_source_changed`, including edits to captured scripts.
The byte/file bounds remain enforced. One exclusively created sibling file is
flushed, checked again, renamed over the target and followed by a directory flush.
Existing file permission bits survive the process umask. Failure before rename
leaves the target intact and removes the staging file. Identical source is a no-op.

Manifest and layout writes are **separate publications**, not a multi-file
transaction. The final comparison/rename is synchronous inside this daemon, but
does not lock external editors: an external process can still race the filesystem
operations. A failure after rename, including failed response capture or directory
flush, may mean the source was saved. Inspect before reconciling or attempting a
new edit; do not substitute a fresh digest and blindly replay. Source saves have
no rollback of an already published file and no automatic retries.

Verification covers competing service saves; source/layout edits, revocation,
archive and storage failure during admission; script-dependency changes; symlink
rejection; staging/rename failures; permission preservation; id/schema/size bounds;
and publication followed by failed response observation. Runtime binding tables
remain empty during these authoring tests. The graph UI's shared editor-buffer
integration is described above; the full-capture digest API is a separate save path.

Validation: **219 tests in 30 files passed** across shared contracts, huddle
authoring/placement boundaries, source capture and controller integration. The
expanded source-writer suite then passed **12 tests**, adding directory-flush
failure and file-count/bundle-size boundary checks. The controller tests initially
hit sandbox `EPERM` when opening their temporary sockets; the same suite passed
with socket access. Shared/daemon/web/desktop TypeScript builds, scoped ESLint and
formatting checks passed. These are isolated fixtures, not production daemon or
native desktop runs.

## Implemented: sidebar creation and huddle views

Application **28.0** extends the closed `TabRef` union with
`{ type: 'huddle', session: <placement UUID> }`. This requires a coordinated
frontend/daemon update; ordinary runtime 1.1 and the huddle owner contract are
unchanged. Huddles use `huddle:<session>` keys in pane trees and their own native
lookup identity. They never enter xterm keep-alive, terminal attachment, prompt
paste, captured-environment controls, ordinary Resume or runtime restart.

The right sidebar creation tray, collapsed rail and project context menus offer
**New huddle**, using the existing Puddle glyph. The local/SSH dialog names the
project worktree explicitly, creates a blank inactive graph, and lists discovered
huddles for opening. Runtime support is checked before enabling Create. An
unsupported runtime still permits inspecting/opening an already installed huddle.
Create mutations have no automatic retry; a failed/uncertain create refreshes
saved definitions for inspection. The worktree picker ignores empty internal
Select events so loading its primary-root default does not clear that selection.

Huddle tabs use ordinary preview/pin, close/reopen, split, drag, project layout,
archive and window-transfer paths. Multiple panes may view one placement; closing
a view does not stop its owner. Opening source leaves its huddle tab available.
The graph pane displays saved node positions (or a simple initial arrangement),
labelled input/output ports and connections, node selection, zoom and scrolling.
A node-list view exposes connections without precise pointer positioning. The
inspector shows parameter bindings and opens local contracts/scripts through the
existing editor. Open definition opens `huddle.json`; Refresh captures its latest
saved contents. Missing definitions report errors without discarding the tab.
The local narrow layout displays huddle content without a terminal composer or
PTY attachment. Remote authoring remains disabled.

Desktop recovery **format 4** migrates versions 2 and 3 without changing their
existing content. The preload advertises `windows.huddles`; older shells cannot
create/open huddle content or accept a huddle-containing working-set seed, including
parked project slices. They receive an update-required error before restore/write.
Named layouts continue using their existing envelope with the application-28 tab
union. Native persistence, project partition, tab/pane transfer and active-session
restoration preserve the huddle identity independently from agent/terminal tabs.

Code is grouped under web `features/huddle/{documents,canvas}/`, with pane
composition at its root and navigation integrations beside existing workspace and
window code. Graph code loads lazily. UI primitives, glyphs, icon catalogue and
appearance colours reuse the existing Puddle components and semantic tokens.

Verification: **491 tests passed in 63 files** across shared contracts, workspace,
window transfers/state, huddle navigation and desktop persistence. Shared, daemon,
web and desktop TypeScript builds passed. Token checks passed both themes and all
70 contrast pairs per theme. The isolated browser check
`PREVIEW_URL=http://127.0.0.1:5194/ node packages/web/test/huddle/authoring.browser.mjs`
passed creation, saved-graph opening, inspection/list/zoom, source navigation,
collapsed-rail creation, unavailable-runtime gating and the narrow view. It asserts
one create request and no huddle terminal attachment or Start/Run/Resume request.
This uses in-memory HTTP/WS fixtures, not a real daemon or provider.
All 13 existing headless window cases also passed across the initial run and a
targeted rerun. The initial `browser-workspace` case observed three unexpected
tab-entry animations; it passed unchanged in isolation, followed by
`browser-components`. This intermittent animation result remains recorded here;
no assertion was weakened. Light and dark huddle screenshots were inspected.

Later manifest/layout editing, templates and execution controls are documented above.
Still pending: complete generated settings and component-change
observation, retained graph camera/selection across transfers and authoring assistance.
This remains partial IDE implementation,
not acceptance of the complete IDE. Native OS focus/drag and packaged continuity
remain separate pending checks.

## Implemented: inactive authoring API

Application **27.1** adds local/SSH routes under `/api/huddle/:profile`:

| Method/path | Behaviour |
| --- | --- |
| `GET /availability` | Reports installed huddle support, selected build and service/host-session lifetime; no launch. |
| `GET /definitions?project_id=…&worktree=…` | Bounded data-only discovery, including separate malformed-sibling errors. |
| `GET /definitions/:id?project_id=…&worktree=…` | Captured definition, layout, resolved component contracts, digest and diagnostics; no module evaluation or source bundle in the response. |
| `POST /definitions` | `{ project_id, worktree, name }` creates a blank definition and stopped placement, returning HTTP 201. |
| `POST /open` | `{ project_id, worktree, huddle_id }` opens a saved definition, returning its unique placement and document. |

Shared schemas live under `api/huddle/authoring.ts`; thin routes compose
`huddle/control/service.ts`. Caller authority and profile/project membership are
checked before work and after asynchronous resolution, storage admission and
capture. The worktree must be an explicit absolute root from the project's
registered repository. Aliases canonicalise to the same placement. Repository
locking serialises these actions with managed worktree mutations. Archived
projects require unarchiving; opening an archived placement does not unarchive it.

Creation checks the installed runtime's exact huddle metadata/helpers and available
lifetime before any source write, then rechecks selection before source publication
and placement insertion. Storage admission covers the project root and private
home. Missing support never falls back to a daemon-owned process. Existing
placements remain openable after the selected default loses huddle support;
read-only discovery and inspection require no runtime support. Creating a new
placement from existing source still requires capable runtime support.

Each definition gets a server-generated random 32-character lowercase hex id in
`.puddle/huddle/<id>/huddle.json`. Exclusive directory/file creation never replaces
another definition; symlinked collection directories are refused. The initial
graph is blank, with explicit finite execution defaults. Creation/opening adds no
runtime binding, PTY, account, provider conversation or branch ownership. The
existing `sessions-changed` notification invalidates other views when a placement
is created. No trigger is armed and no agent prompt is sent.

Filesystem publication and SQLite placement insertion are separate operations.
If publication succeeds but later admission/insertion fails, source remains for
explicit discovery/open. A lost create reply must be observed by discovery; do
not automatically retry creation, because each create is a distinct definition.
Repeated open is idempotent at the placement key, including concurrent requests.
Remote profile leases are denied both by the existing profile middleware and the
huddle routes; the connector allowlist and remote protocol remain unchanged.

Automated coverage uses temporary Git repositories, SQLite and passive installed
release fixtures. It exercises distinct definitions, alias/concurrent opens,
unsupported runtime and default changes, authority revocation before writes and
after capture, project archival, selection changes, storage rejection, foreign
profiles, invalid roots, symlinked collections, retained-source recovery, strict
HTTP inputs and remote-lease denial. These checks do not launch an owner or prove
native supervision, provider orchestration or UI acceptance.

Verification: **238 tests passed in 31 files** across shared contracts, huddle
control/controller, definition capture, runtime selection, HTTP and profile
security. The first sandboxed attempt passed 225 checks; 13 owner-process checks
could not bind private Unix sockets (`EPERM`). The same suite passed with the
required socket permission using isolated fixture homes. Shared/daemon/web
TypeScript builds, scoped lint, formatting and whitespace checks passed.

Still pending for the authoring API: source/graph conflict-aware editing,
templates and IDE Start/Run (the 28.2 HTTP controls above are implemented). Sidebar opening and initial tab integration are
recorded above.
