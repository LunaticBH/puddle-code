# Triggers and readout delivery

[Back to huddle](../README.md)

## Implemented: custom trigger subscriptions

Application **28.7** and optional `customTriggers: 1` admit local HuddleTrigger
components. Their captured manifests declare `trigger.resume: continue|fresh`;
source/settings reads stay data-only. `puddlang/huddle/trigger.ts` and
`execute-trigger.ts` validate inert adapters, immutable settings/bindings/cursors,
output contracts and acknowledged emit/checkpoint/health calls. The existing
captured-source runner owns subscriptions, with no new package entry or arbitrary
uncaptured dependency loading. See [authoring guide](../../../guides/huddle/triggers.md).

`runtime/huddle/triggers/custom/` owns at most eight independent source workers,
separate from graph concurrency. Each shares host admission through a 160 MiB
managed allowance, with 128 MiB heap, ten-second startup deadline, bounded framing,
64 pending calls, 64 SDK requests per second and 1 MiB logging per minute. The
receiver permits two sender bursts per second for unaligned windows. Once opened,
idle sources have no lifetime deadline and no growing request-id set. Unknown
termination retains resources/ownership; Interrupt, Stop and Apply invalidate
callbacks before cancellation and require positive exit before replacement.

Eight fixed private `custom-sources` slots retain exact subscription identity,
activation, generation, revision, cursor and health. Emissions hash stable external
ids with the retained subscription identity. Scope and applicable worktree come
from the retained activation, never adapter input. Validated root events, budgets
and cursor progress commit atomically. Duplicate acknowledgements never rewind
cursors; conflicting repeated payload/cursor is refused. Checkpoints allow
baselines/empty pages without executions. Cursors are limited to 64 KiB. Continue
resumes retained progress after Interrupt/Resume; fresh creates a new namespace
with null cursor. Apply always creates a new activation namespace. Source gaps and
closed health are terminal until explicit rearm; a failed adapter does not stop
healthy sources. Persistence/termination uncertainty blocks clean owner retirement.

Triggers cannot call agent operations. File/Git/session capabilities still require
an explicit registered worktree. Session selectors are observational bindings.
No new HTTP mutation is introduced. Runtime inspection requires
`include_custom_triggers=true` to expose cursor-free node health; ordinary/older
strict responses remain unchanged. The IDE displays custom source health beside
the execution controls and opens the details for gaps.

Verification, 2026-11-08:

- Seventeen focused custom-trigger tests passed: atomic rollback on injected
  persistence failure, deduplication after ledger reopen, cursor policies and stale
  callback refusal; real worker admission/cleanup, bad-output/crash/gap/flood/agent
  refusal and healthy-source isolation; startup timeout, idle lifetime and frozen
  settings; bounded pending calls and 5,000 acknowledged sequential calls.
- The isolated HTTP/runtime test checks capability refusal before launch, opt-in
  health and older response shape, source events after controller disconnection,
  retained cursor on Resume and cleanup on Interrupt/Stop. It uses a staged test
  runtime and temporary project, never the user's daemon.
- Headless UI preview verifies visible gaps alongside healthy sources, health
  refresh and unchanged lifecycle dispatch. A collapsed-list locator was corrected
  to await refreshed hidden content; this was a test-fixture failure.
- The final combined worker/readout, scheduler, owner/adoption, binding and
  shared-schema regression run passed **206 tests in 41 files**, including all
  custom-trigger checks. Shared/daemon/CLI and web TypeScript, repository ESLint,
  Prettier and semantic colour/contrast checks passed. Earlier multi-source
  fixture errors were corrected before this run.

This does not establish real integration/provider, SSH, native supervision,
owner-crash replacement or reboot continuity. Managed integration secrets, unified
built-in source health/backlog UI and agent-authoring skills remain unfinished.

## Implemented: explicit readout observation

Application **28.6** exposes local/SSH
`POST /api/huddle/:profile/sessions/:sid/readouts/observe` with an exact reviewed
owner target and `operation_id`. Optional runtime `readoutObservation: 1` gates the
private `readout-observe` command independently of delivery support. Connected
runtime inspection and eligible unknown operation history expose optional
`readout_observation: true`; old delivery-only owners receive no new command.
These fields require explicit `include_readout_observation` requests so older
strict clients retain their runtime/history response shapes.
The history panel offers **Check delivery** only for a matching supporting owner.
Commands share placement authority, queued target review, Stop/maintenance admission
and the existing no-retry mutation path. Owner-side generation/activation checks
also reject stale private requests.

`runtime/huddle/readouts/observation.ts` reconstructs the exact original delivery
from its retained execution, activation and source, comparing the complete envelope
and policy with recorded intent before source evaluation. Only consumed unknown
readouts in ended executions, with a declared `observe` method, are eligible.
Later source edits or Apply cannot substitute code, inputs, parameters or bindings.
Observation shares the existing worker pool and 160 MiB managed child allowance,
bounded transport/logs, cancellation and positive-exit retention. It has a 30-second
deadline. Concurrent observation of the same operation is refused, as is exhausted
worker capacity. Interrupt/Stop cancel observations even though their graph executions
have already ended. Unknown child termination retains ownership and blocks dispatch.

The observer can acknowledge only a readout result; agent operations and event
emissions are rejected. It never dispatches the delivery or resumes graph routing.
Receipts/refusals update only the operation, leaving its execution and invocations
ended. A receipt committed before acknowledgement loss or worker failure remains
known. Observation may prove delivery with a receipt alone; optional supplied outputs
are validated but never routed. Inconclusive/failed observation retains uncertainty
without automatic retries.
Acceptance is asynchronous; losing the control reply causes inspection, not another
worker launch. History refresh is read-only. A later explicit check may query again
after an inconclusive outcome. Custom source remains trusted host code, so read-only
destination behaviour is part of its adapter contract rather than an OS sandbox.

Verification: **53 tests passed across 7 files** covering readout workers, ledger
settlement, owner/HTTP controls, application protocol and role capabilities.
Real isolated owner/worker processes and a loopback HTTP destination verify lookup
after a lost delivery reply, single dispatch after a lost observation acknowledgement,
stale target refusal, captured-source use after edits, old-owner gating, cancellation,
known refusal, inconclusive outcomes and retained receipts. Headless Chromium checks
the actual history action, supporting-owner visibility, pending-button exclusion,
lost-reply inspection and unchanged ended graph state against UI-only fixtures.
Shared/daemon/CLI and web TypeScript checks and repository ESLint passed.
The broader regression run passed **412 of 413 tests across 83 files**; the one
completion integration refusal was host memory admission. A single-worker rerun,
including final opt-in response compatibility and owner/API controls, passed
**22 tests across 4 files**, including that completion case. After receipt-only
observation and shared-capacity/forbidden-operation coverage, the final readout run
passed **26 tests across 4 files**. The final headless history check, formatting,
semantic-colour/contrast and diff checks passed.
Destination-specific, installed-provider, native supervisor/SSH/reboot acceptance,
offline-owner reconciliation remain pending. Subsequent application 28.19 adds
bounded automatic Linux owner-crash recovery; its native acceptance remains open.

## Implemented: project-local readout delivery

Local `readout` components now execute captured source through the existing bounded
worker pool. They export the inert `HuddleReadout` wrapper from `puddlang/huddle`.
Application **28.5** adds the optional manifest `readout` declaration with explicit
idempotency, reconciliation and cancellation support. Local readout entries require
it; script and built-in contracts retain their existing shapes. Runtime capability
`readouts: 1` gates host launch/Apply and adoption, preserving older owners.

`puddlang/huddle/execute-readout.ts` validates immutable named inputs, settings,
bindings and the exact delivery envelope before invoking custom code. The formerly
unused delivery SDK now carries all joined input ports in `inputs`; its root event
retains the source port, scope and revision. It also binds node/invocation identity
and a stable SHA-256 idempotency key. The declared dependency closure, pinned SDK,
source digest, transport/log bounds, 128 MiB heap setting, worker deadline and
managed child allowance are shared with scripts. Graph inspection does not load
project modules, and this trusted-code path is not an OS sandbox.

`runtime/huddle/readouts/delivery.ts` consumes one `readout` operation before
evaluating project source. It retains the exact envelope and declared delivery
policy. `delivered` stores a bounded receipt and validated completion outputs;
`failed` records a known refusal; `unknown`, exceptions, missing/invalid replies,
or cancellation preserve consumed intent without retry. The public operation
history exposes the existing result/error projection. The owner compares worker
outputs with the acknowledged receipt and waits for successful child exit before
publishing them. A worker crash after receipt does not erase known delivery, and a
zero exit without a receipt cannot claim success.

Readouts may use declared attach/ask resources through the existing operation
bridge and budgets. File/Git/session resources still require explicit worktree
bindings. Network/file operations made directly by trusted source are represented
by the enclosing delivery operation. `signal` cancellation gives bounded best-effort
cleanup before forced exit; it is never proof that a destination received nothing.

The worker supports a separate `observe` mode and verifies its exported method
against the captured declaration. Tests prove that this mode does not invoke
`deliver`. Owner/API controls now expose this mode as described above. Custom
trigger subscriptions, managed integration-secret references and destination-specific
conformance/acceptance remain unfinished. No automatic retry is enabled merely
because a component declares idempotency support.

Verification: the broader huddle/shared run passed **251 tests**, with one older
readout-source fixture missing the newly required delivery declaration. After
correcting that fixture and adding lost-receipt-acknowledgement coverage, the final
focused run passed **18 tests across 4 files**. These cover real isolated workers,
immutable envelopes, durable consumption before source evaluation, receipt routing,
failed/unknown outcomes, cancellation, reopening without replay, separate observation,
and HTTP Start/Run/history with a loopback destination that can drop its reply after
receiving a delivery. Shared/daemon/CLI TypeScript, web typechecking, repository
ESLint/Prettier and diff checks passed. Destination-specific, installed-provider,
native supervisor, SSH and reboot acceptance remain pending.
