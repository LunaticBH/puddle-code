# Huddle · Local copies, editor saves and layout

[Back to CLAUDE](../../../CLAUDE.md)

Application 28.30 adds built-in local copies through the existing template installer.
Keep generation in shared `huddle/templates/builtins.ts`, host source resolution in
`huddle/components/host.ts` and the inspector in `huddle/inspector/BuiltinSource.tsx`.
Local `hostTrigger` contracts require `hostTriggerScripts: 1` and the host source's
capabilities. Reuse existing subscriptions/cursors/authority, then queue an ordinary
HuddleNode invocation to adapt each accepted event. Preserve host parameter contracts
and filter adapter-only settings before provider parsing. Trigger adapters cannot
dispatch agent operations. Do not classify them as custom subscription workers or
derive their health from custom-subscription records. Copies change graph drafts;
Save/Apply remain explicit, and Undo leaves published source files intact.
Manifest graph editing uses the shared `huddle.json` editor model, existing conditional file
saves/drafts/conflicts and undo history. `tabHoldsFile` recognises manifest ownership
for window transfers, close review, arrangements and model retention. Huddle inspectors,
previews, validation notes and execution/source review use the shared `Disclosure`
primitive, preserving native toggle semantics and Puddle's chevron styling. Keep source
holders when a graph closes, and retain both source tabs when its session is archived.
The save registry retains every mounted holder. Application 28.4 makes `layout.json`
a second shared editor buffer: huddle tab dirty/close/transfer/arrangement ownership
must cover both files. Missing layouts use a clean virtual document with baseline
-1 only after validating the sibling definition. Worktree-file PUT with expected
mtime -1 uses exclusive creation; never silently overwrite a concurrent creator.
Feature-gate absent-file creation on 28.4. Keep pointer previews local until commit,
cancel stale-layout gestures and retain separate graph/layout undo histories.
Save the documents separately without claiming multi-file atomicity.
Application 28.11 adds captured-text GET/PUT under huddle definition `/source`;
shared contracts/verification live in `api/huddle/source.ts` and `huddle/source.ts`,
with CLI transport/MCP under `cli/huddle/source/`. Structured and text saves share
the same digest/admission/publication path. Preserve validated text exactly, reject
unknown JSON fields and lossy Unicode, and never turn a failed post-write observation
into a retry with a newer digest. JSON must have no BOM; retain BOMs in script bytes.
The shared editor transport now uses captured saves for manifest/layout on 28.11+
local/SSH hosts. Keep baseline verification/acknowledged-write sequencing under
`huddle/documents/source/`, shared private metadata in `api/huddle/drafts.ts`, and
normal buffer/draft/conflict ownership in the editor. Carry the baseline through
IndexedDB and optional native snapshots; absent/invalid metadata retains text but
requires review. Transfers/arrangements cannot merge differing baselines. Only
acknowledged sibling writes may advance a baseline; never refetch-and-retry or
advance over a same-file edit. Keep mine retains the compared digest. Invalid
source repair requires explicit file comparison and its mtime, not a silent
fallback. Preserve edits typed during a save and cancel pre-save reads before
publishing its observed cache. Older hosts retain ordinary file guards, but may
not save a recovered captured draft through those guards.
Canvas connection gestures live under `canvas/connections/`; node islands own
separate header and port buttons, never nested interactive controls. Socket and
selector edits share `documents/graph-connections.ts`, manifest undo and normal
source conflict handling. Reject stale gestures, duplicate routes and definitely
incompatible ports; retain validation for cycles so users can configure bounded
feedback. UI wiring must never execute a node. Canvas culling lives under
`canvas/visibility/`; observe actual viewport geometry, preserve selected/focused
objects and active gestures, and retain crossing wires by their control-point
hulls. Keep the full list/inspector accessible and dispose queued frame work.
Full resource settings beyond worktree/session selection and external component
observation remain unfinished. Huddle private view state lives under `huddle/view/`, with the
ordinary TabViewStateContext and named ViewStateStore. Keep camera coordinates in
graph space; resize/clamping/hidden views must not erase the desired position.
Scope selection/mode/camera by host/profile/layout/pane/tab and immutable placement,
not source revision. Same-window moves copy only matching view keys; existing
duplicates keep independent navigation. Desktop snapshots remain authoritative
over stale renderer caches. Browser persistence is opt-in, bounded to 500 entries/
1 MiB, throttled and flushed on pagehide; it never joins host source/runtime state.
Ignore malformed/obsolete payloads, and prevent delayed callbacks crossing hosts
or profiles. Do not persist transient drag/wire gestures or pending commands.
