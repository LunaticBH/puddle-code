# Activation history, source drafts and view state

[Back to huddle](../README.md)

## Implemented: recorded activation and historical source inspection

Application **28.13** adds local/SSH read-only `POST
/api/huddle/:profile/sessions/:sid/revision/retained`, CLI `retained-revision` and
MCP `huddle_retained_revision`. Requests carry an exact recorded owner, optional
revision digest, optional saved comparison digest and optional file/contract entry.
An omitted revision reads the last recorded activation/settings through the bounded
ledger snapshot reader. An explicit revision reads immutable source and returns
no activation settings: the same source may have been applied more than once.
Responses label recorded provenance/time and never mint a live command target.

`huddle/execution/retained/identity.ts` shares exact placement/private-launch checks
with retained history. `review/retained.ts` fixes the recorded snapshot before any
optional saved-source capture; digest validation, repository locking and final
authority/placement checks prevent substitution. Source reads no longer call the
creating runtime-directory helper. Missing source still permits retained reads;
missing/corrupt private state fails without recreation, migration or repair. Reads
share the existing one-workspace/eight-request queue and source/ledger limits.
No source module executes, owner is contacted, lifecycle is changed or readout is
reconciled. Supporting daemon availability is required.

The IDE offers **Recorded activation** and **Execution source** from History on
supporting hosts, using the existing revision-entry and read-only Monaco viewer.
Follow-up file/contract reads pin the returned digest, even if another activation
later becomes current. Historical source does not display guessed settings. Recorded
views show provenance/read time, do not poll or retry automatically, and offer no
Apply control. Saved comparison is available through CLI/MCP; live Apply comparison
continues to use the exact active-owner target and its existing dialogue.

Verification uses real isolated owner Start/Apply/Stop and retained old/new source
reads, exact saved comparisons, stale digest rejection, project source deletion,
wrong owner, corrupt private source and revoked/changed placement during saved
capture. Closed-ledger reads preserve original bytes and sidecar absence; missing
runtime directories stay absent. Shared/CLI tests reject response substitution and
gate older hosts. Headless browser checks inspect historical source and last
recorded settings, return to history, and retain existing result/unknown-outcome
behaviour. Dark/light recorded-source views were visually inspected. Existing
active-owner revision and Apply paths retain separate coverage. No real provider,
SSH, native supervision or complete owner crash/reboot acceptance is claimed.

The final regression run passes **123/123 tests in 15 files** across retained/live
review, history, immutable source readers, shared contracts and CLI/MCP. Shared,
daemon, CLI and web TypeScript, scoped lint/formatting, web/CLI builds and packaged
CLI help checks pass. Both the extended retained-history browser flow and existing
live execution/revision flow pass against a UI-only preview.

Manual follow-up: run a huddle, edit/apply its script, Stop it, then compare History's
Execution source with Recorded activation; the older execution must retain its
original source. Remove the project definition and repeat retained-only reads.
Verify no owner starts and no source is recreated. Native/SSH/provider evidence
remains part of the full roadmap acceptance matrix.

## Implemented: retained history after Stop

Application **28.12** adds local/SSH read-only `POST
/api/huddle/:profile/sessions/:sid/history/owners` and `/history/retained`.
The catalogue pages through 64 recorded bindings at a time using a stable
creation-time/runtime-id cursor. Retained pages require an exact runtime and
incarnation and reuse the existing public execution, invocation/result and
operation projections. Private launch paths, credentials and reconciliation
controls are omitted. The supporting daemon must be available; this is not a
client-side offline cache. Existing connected-owner history is unchanged.

The controller verifies profile, project, placement, worktree, huddle, private
launch and ledger identities. Reads do not inspect, connect, start, adopt or
recover owners, evaluate source or deliver/reconcile readouts. Missing project
source does not prevent history inspection. Recorded running and unknown states
stay recorded; they establish neither current activity nor completion.

`runtime/huddle/state/readers/database.ts` shares bounded snapshot inspection
between retained history and activation review. It never opens the original
ledger with SQLite: even a read-only open could create sidecars after the last
writer closes. A checkpointed main file is copied into memory, with journal-mode
header conversion confined to that copy; main plus WAL are copied into a private
scratch directory with SQLite regenerating only the copied shared-memory index.
File identity, size and modification/change timestamps are rechecked around the
read. Missing private directories are not created or chmodded. Changed evidence,
unsupported versions, hot rollback journals, orphan shared-memory files and
invalid identities fail without repair. Main/WAL reads are capped at 128/256 MiB;
history pages use actual SQL text lengths before materialising at most 256 rows
and 1 MiB of body text. History and source review share one workspace with at most
eight pending/active requests. Normal success/error removes scratch; daemon-crash
scratch cleanup and large-inventory resource acceptance remain open.

CLI `history-owners`/`retained-history` and corresponding read-only MCP tools gate
on 28.12. Shared parsing checks exact owner, collection, record order, parent and
page cursor. Unsupported hosts do not fall back to a live owner or retry. The IDE
opens the recorded-runtime chooser from History when no owner is connected;
live history also offers Recorded runtimes navigation. Recorded pages show their
provenance and read time, support explicit refresh/pagination, do not poll copied
ledgers, expose no readout-observation actions and do not clear pending command
review. Current source and retained revision inspection remain separate.

Verification covers real temporary owner Start/Run/Stop through HTTP followed by
source deletion and retained result inspection without relaunch, private-field
projection, wrong placement/incarnation refusal, catalogue pagination, revoked
and remote authority, closed/live/crash-like WAL readers, unchanged source bytes
and sidecars, physical/text bounds, malformed parent/identity/version rejection,
and CLI/MCP gating and exact response validation. Browser checks cover recorded
runtime navigation, retained results, unknown readout outcomes, explicit refresh
failure, no polling or lifecycle/reconciliation calls, and the existing live
execution flow. Dark/light screenshots were inspected. This does not establish
real provider, SSH, supervisor or full crash/reboot acceptance.

The final regression run passes **117/117 tests in 13 files**, including the
reader, HTTP, active revision, CLI/MCP and shared contract suites. Shared/daemon/
CLI and web TypeScript, scoped ESLint/formatting, web and CLI builds, and packaged
CLI help checks pass. Only temporary fixture owners and a headless UI preview
were launched; no production daemon, provider or interactive native window was used.

## Implemented: captured text and digest-checked source authoring

Application **28.11** adds local/SSH `GET/PUT
/api/huddle/:profile/definitions/:id/source`. Reads return the existing document
projection and the exact captured source file map together. Writes take explicit
project/worktree, the reviewed `expected_digest`, and
`edit: {file: 'huddle.json' | 'layout.json', content}`. Existing structured saves
and new text saves share `HuddleService` admission and the same synchronous
publication helper. Source can be inspected/saved with no placement, owner or
supporting installed runtime; code is never evaluated or activated.

The text schema validates current strict JSON without publishing its parsed or
default-filled representation. Whitespace, CRLF, key order, Unicode and final
newline choice survive unchanged. Unknown/future fields, directory-id changes,
lossy Unicode and unsupported files fail. Source retains the existing 256 KiB/file,
128-file and 4 MiB closure limits; the HTTP body permits JSON escaping overhead
without relaxing decoded limits. Script UTF-8 byte-order marks now remain part of
captured bytes and digest checks. BOM-prefixed JSON is rejected instead of silently
normalizing it; ordinary valid JSON and existing retained revisions are unchanged.

Repository mutation exclusion, profile/worktree authority, storage admission and
the capture digest are checked before writes. Final synchronous byte/inode checks
cover captured dependencies and layout absence after staging. A stale revision
does not publish. One request writes one file; no multi-file atomicity is claimed.
Post-publication capture may fail or observe a later external edit. A failed/lost
reply therefore never authorizes automatic replay or digest substitution. External
editors do not participate in Puddle's repository lock.

CLI `source`/`save-source` and MCP `huddle_source`/`huddle_save_source` live under
`cli/huddle/source/` and gate on 28.11. They verify identity, parsed metadata and
SHA-256 using the same unchanged canonical revision encoding as capture; a save
reply must contain the exact submitted text. CLI request JSON cannot override its
explicit scope. Invalid/unsupported input fails before HTTP. Read-only and mutation
MCP annotations are distinct, with no automatic retry on errors or lost replies.
See [source authoring usage](../../../guides/huddle/source.md).

**192/192 tests in 31 files pass** across shared huddle contracts, daemon source
publication, HTTP authoring, captured worker execution/revision review and CLI/MCP.
Evidence includes real CLI-to-HTTP exact-text saves with substantial JSON escaping,
stale dependency/source rejection, competing structured writers through the shared
path, lost replies followed by explicit source observation, no-op writes, staging/
flush failure, authority/storage rechecks, symlink rejection, source byte/count
bounds, response mismatch rejection and older-host tool gating. A captured script
with a BOM executes correctly through an isolated worker. The broader review
fixtures require private Unix IPC permission; the authorised run passes all cases.
Shared/daemon/CLI and web TypeScript, scoped ESLint/formatting, web/CLI builds and
packaged CLI help checks pass. No production daemon, native UI or provider is used.

The IDE integration is described below. Owner recovery, agent restart/
native feedback, integration secrets/settings and provider/platform/packaged
acceptance remain open.

## Implemented: captured IDE saves and recoverable draft baselines

The normal shared editor buffer selects captured source GET/PUT for manifest and
layout on application 28.11+ local/SSH hosts. The graph, layout and ordinary source
tabs use the same model/save/conflict lifecycle. Verified SHA-256 captures become
compact format-1 baseline metadata: host/profile/project/worktree/huddle identity,
capture digest and file/contract hashes. Private browser drafts, native snapshots,
rename/transfer and arrangement retention carry that baseline. Missing or malformed
metadata preserves text and requires review before a guarded save; old shells may
drop optional metadata, so no cross-version retention guarantee is claimed.

Saves queue per huddle within one renderer. Only a positively acknowledged sibling
write may advance a baseline, and only while the next edited file and existing
retained dependencies have not changed. An unrelated query or same-file save never
advances a stale draft. Comparison retains its captured inventory and displays
current changed file/contract text; Save and Keep mine both use the compared
digest. Further external edits reject that save. Taking disk reads current source
without writing. Unknown replies preserve drafts and require review; no automatic
retry occurs. A save acknowledgment retains text typed while the request was in
flight. Background reads predating an acknowledged save are cancelled.

Invalid source can be read as raw text. Only explicit comparison enables a
single-file repair using the reviewed modification time; the UI states that it
cannot guard the whole invalid capture. Ordinary older-host editing stays on file
guards, while a draft with a captured baseline cannot silently downgrade.

**138/138 tests across 17 files pass** across draft/revision verification, editor
buffers/conflicts, browser/native arrangement retention and shared source contracts.
They exercise corrupted/missing metadata, exact capture hashes, source-scope
separation, acknowledged sibling sequencing, same-file stale refusal, queue failure
and distinct-baseline merge/retention rejection. Shared/daemon/CLI/web/desktop
TypeScript, scoped lint/formatting and the production web build pass.

The isolated headless `test/huddle/source/saves.browser.mjs` checks real Monaco,
IndexedDB and the shared graph/source editor. It verifies sequential graph/layout
publication, captured-script changes without a manifest mtime change, another edit
after comparison, guarded Keep mine, a lost reply with no retry, text typed during
a held save, explicit invalid-source repair, actual page reload restoration, and
older drafts without baselines requiring review before any source PUT. Its async
storage polling waits for transaction completion before reloading. The existing
editing fixture also passes with `HUDDLE_CAPTURED_SOURCE=1`, covering graph/settings,
undo/redo, duplicate source holders and close review. The same editing check and
layout/canvas regression pass on the older-host fixture. Dark and light source
review captures were inspected. No runtime action is sent.

Run these with `PREVIEW_URL` pointing to a daemon-free UI preview. Existing huddle
fixtures default to application 28.10 to retain legacy file-guard coverage;
`?source-saves` uses current protocol and real capture hashes. Native two-window
transfers, renderer-crash restoration and SSH/provider/platform acceptance remain
separate required gates; unit retention checks do not establish those behaviours.

## Implemented: large-graph viewport culling

`web/features/huddle/canvas/visibility/` observes the actual clamped viewport,
independently of the retained desired camera. Nodes use conservative island/port
bounds; wires use their cubic control-point hulls, so backward curves and routes
crossing the pane remain present even with both endpoint nodes off screen. The
200-pixel screen-space margin also covers island outlines and non-scaling wire hit
areas at every supported zoom. Selected/focused nodes and wires, drag sources and
pending connection sources stay mounted. Focus leaves that exception when it moves
elsewhere. Hidden viewports have no visible region. Scroll events schedule at most
one frame, resize/zoom/source geometry update the region, and teardown disconnects
observers/listeners and cancels pending frame work. There is no idle animation loop.

Node list and the Connections inspector retain every graph object. Fit graph may
draw all objects when all are in view; culling does not impose a new graph limit or
discard source data. The graph's accessible description points to Node list and
Fit selected for nodes outside the current view. No graph library, protocol,
runtime or persistence format change is required.

The isolated `test/huddle/canvas/large-graph.browser.mjs` fixture contains the
maximum 256 nodes and 1,024 edges, with eight ports per direction, spread over a
16×16 layout. At 1600×1000, the pre-change graph mounted 256 nodes/1,024 wires and
19,971 DOM elements; the culled initial view mounted 9 nodes/82 wires and 889
elements. A sampled distant viewport mounted 16 nodes/102 wires and 1,403 elements.
These are repeatable DOM measurements, not a production latency guarantee. The
initial baseline took 1,215 ms to open, with a 128 ms p95 two-frame pan sample;
initial post-change samples were 1,153–1,219 ms and 132–137 ms respectively. Vite/
headless timing is noisy and does not establish a latency improvement. The script
prints fresh timings/counts; `--measure-only` skips interaction assertions for
comparison against an unculled canvas. The completed interaction run measured
1,066 ms to open and 121 ms for the same p95 sample; DOM reductions are the stable
result across these runs.

Coverage includes partial/tall 64-port node bounds, negative/backward wire bounds,
hidden viewport and extreme zoom; headless checks cover actual crossing geometry,
off-screen focused sockets/wires, selected wires/nodes, pending connections,
pointer capture through scrolling, cancellation without source edits, full-list
selection/reveal, fit-all, resize, dark theme and reduced motion. All 20 huddle
unit tests in seven files pass, as do the new large-graph browser check and the
existing canvas, wire and view-persistence browser checks. Web TypeScript,
changed-source ESLint/formatting, semantic token/contrast checks and production
web/CLI builds pass; the dark reduced-motion screenshot was visually reviewed. The UI-only
fixture neither starts a daemon nor contacts a provider. Native/SSH/reboot and
real-provider acceptance remain separate outstanding gates.

## Implemented: private graph view persistence

Huddle panes now receive the existing tab view context. `web/features/huddle/view/`
retains format-1 logical camera coordinates/zoom, node and edge selection, and
graph/list mode in a named view store. Keys include transport, profile, layout,
pane, tab and immutable placement identity; the placement binds its worktree, so
long filesystem paths need not enter bounded IPC keys. Missing selected graph
objects are not shown; invalid/obsolete retained payloads use defaults. Transient
drag/wire gestures, commands and execution-inspector selections are not restored.

Same-window tab moves/copies remap only the selected view before layout changes;
opening into an existing duplicate preserves that pane's navigation. Whole-pane
moves retain pane identity. Desktop views use existing opaque snapshots and
transfer/docking/recovery remapping, with adopted content authoritative over stale
renderer caches. The shared view store can copy selected keys without capturing
or reading editor buffers. No application, desktop, runtime or database version
change is required.

Browser huddle views opt into per-window sessionStorage, with a 500-entry LRU and
1 MiB serialized bound, 250 ms throttling and pagehide flush. Corrupt, disabled or
full storage falls back to in-memory navigation. Other editor view stores retain
their existing persistence policy. Camera restoration uses graph-space coordinates,
so source-origin changes preserve position. Resize/hidden-view clamping never
replaces the desired camera; teardown captures a last scroll and removes observers.
Scope checks prevent late callbacks writing into a different host/profile.
Navigation creates no source edits or huddle runtime commands.

Verification: **137/137 tests in 15 files passed**, with one Vitest worker,
covering huddle view/navigation, desktop content/view stores, transfer/docking
content and layout-tree behavior. New cases check invalid state, scoped remapping,
independent duplicates, read-only view copying, bounded browser recovery, pagehide
flush, storage failure, origin changes, resize/hidden clamping and teardown capture.
Headless browser checks pass for node/edge selection and graph/list mode through
tab switching, close/reopen, reload, resize and a real tab move; two panes keep
independent zoom, including dark/reduced-motion checks. Requests confirm no source
writes or runtime commands. Existing canvas and wire browser suites pass, including
touch/keyboard movement, cancellation, stale gestures, undo/redo and conflicts.
Web TypeScript, changed-source ESLint/formatting and production web/CLI builds pass.
No production daemon or interactive native window was started.
Native interactive window/reboot acceptance remains pending; headless/unit evidence
does not substitute for it. Remaining overall: owner recovery, agent
restart/native feedback, full digest-save integration,
managed integration secrets, and provider/platform/packaged acceptance. Earlier
camera/selection remaining-work notes below are superseded by this increment.
