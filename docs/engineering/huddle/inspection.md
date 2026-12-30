# Huddle · History, validation and revisions

[Back to CLAUDE](../../../CLAUDE.md)

Keep source links on the existing editor path. `web/features/huddle/execution/`
owns application-28.2 lifecycle/input reviews and paged live history. Start/Apply
use freshly inspected saved source; Run uses the reviewed active target without
saving. Local dirty definition buffers block source activation. Share pending and
uncertain-command state per placement within the renderer, and never retry or
queue mutations on reconnect. Explicit runtime/history inspection clears the
review barrier after a failure; failed observation leaves it intact. Poll only
focused runtime/visible history pages and stop polling after errors. Do not infer
that saved source is the active revision, or that acceptance means completion.
Application 28.13 adds recorded revision/source inspection without a connected
owner. Keep retained placement/launch validation in `huddle/execution/retained/`
and captured recorded review in `huddle/execution/review/retained.ts`; share the
existing bounded review queue and immutable bundle reader. Last-activation reads
use `state/readers/activation.ts` with recorded ledger identity. Explicit historical
digests return no activation settings. Never manufacture a live command target
from recorded data, follow a later activation for entry text, or create runtime
directories during reads. Optional saved comparison binds its digest and rechecks
authority/placement after capture. History's Recorded activation/Execution source
reuse `RevisionDetails`; keep recorded provenance and source distinct from Apply.
CLI/MCP `retained-revision` gates on 28.13. No runtime/database/ledger bump.

Application 28.12 adds recorded owner catalogue and retained ledger pages under
`huddle/execution/history/`, with bounded shared snapshots under
`runtime/huddle/state/readers/`. Verify immutable binding/launch/ledger scope and
profile authority; reads never require a live owner, installed runtime or project
source. Never open original ledgers with SQLite: even readonly opens can create
sidecars. Copy checked stable main/WAL files into bounded private scratch, or use
a bounded in-memory checkpointed snapshot. Keep the existing read-only activation
reader on this helper too; do not create missing runtime directories. Catalogue
and page provenance are recorded, not liveness/completion evidence. Preserve live
history separately. Recorded UI pages do not poll, offer readout actions or clear
uncertain-command review. CLI/MCP tools share exact identities and feature gating;
no automatic live fallback. Native crash/SSH/resource acceptance remains open.
Application 28.10 adds active revision and saved-source diff under
`huddle/execution/review/` and web `huddle/execution/review/`. Keep exact target,
saved digest and selected entry across read/Apply; reject substitutions. The
private `state/readers/activation.ts` opens only an existing ledger-1 database
read-only, bounds SQL text before materialisation and verifies identity/control.
It must never obtain the writer claim, create/migrate a ledger or publish a source
revision. Recheck owner/authority after saved capture and serialise review workspaces
with bounded waiting requests. Existing capable owners need no new IPC or capability.
History and huddle review share `diff/ReadOnlyDiff.tsx`; keep models private to each
mounted viewer and detach before disposal. Retained-only review must work without
project source, and source comparison must not import project modules.
Application 28.31 adds explicit static module and fixture checking under daemon
`huddle/validation/`, shared `api/huddle/validation.ts` and web `huddle/validation/`.
Use captured source and the existing registered worktree authority. Never import
project modules/configuration during inspection or Validate. Strip types as workers
do, parse with Acorn, check declared imports/wrappers and reuse runtime value checks
for JSON samples. Keep fixture digests separate from source revisions. CLI/MCP
falls back to graph-only checks on older hosts, refusing fixture requests there.
Validation does not activate source, prove full TypeScript correctness or replace
the worker's actual contract checks. Use exact captured import extensions in kits.
Application 28.32 projects opt-in recorded agent identities in live/retained huddle
history. Keep extraction under `huddle/execution/history/agent.ts`; use validated
operation targets/receipts, never scan arbitrary outputs for session-shaped data.
Strip `include_agent` before private owner/ledger reads and omit new fields for
older callers. Web history links use normal session routing and do not start or
reconcile agents; display recorded worktree/runtime separately from current state.
Application 28.33 adds explicit `history/input` inspection and `trigger-input`
CLI/MCP. Reuse `runtime/huddle/state/readers/` snapshots and the existing bounded
review queue; join execution/inbox identity and retain launch-verified recovery
ancestry. Project only public event fields. Do not add an owner observer or poll
the ledger to show trigger inputs. The IDE reads on expansion, with explicit
refresh after an error; source files and trigger availability are not required.
