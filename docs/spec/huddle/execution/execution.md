# Huddle definitions, graph execution and workers

[Back to SPEC](../../../../SPEC.md)

Daemon `huddle/definitions/` performs data-only discovery and bounded source
capture with revision hashes, rejecting symlink/traversal escapes and detected
concurrent edits. It does not execute scripts or create runtime/session records.
Shared event/delivery contracts retain exact turn identity and separate unknown
delivery from success. The internal `puddlang/huddle/` node boundary validates
inputs, settings, outputs and acknowledged event emissions, with immutable values
and cancellation checks. Local readout execution and custom trigger subscriptions
are described below. `pudl run` does not expose the huddle import yet.
`runtime/huddle/state/` supplies the private owner-local SQLite ledger: atomic
trigger/cursor admission, bounded node attempts and outbox routing, retained
execution budgets and single-consumption operation intent. Capacity reservations
protect accepted outcomes. Recovery after outgoing-worker fencing interrupts
script attempts and preserves unknown consumed operations without replay. The
ledger is composed by the independent huddle process; provider dispatch is described below. Its format
and isolated crash evidence are tracked in acceptance. Internal graph routing in
`runtime/huddle/execution/` commits trigger/output fan-out and join admission
atomically. Joins correlate execution and activation; each explicit event emission
and feedback iteration creates a separate activation. Application 28.9 and optional
`executionInputs: 1` add explicit input `scope: "execution"`: one immutable delivery
per execution/node/port, retained under private `execution-inputs` records. It
supplies waiting and future activations but never creates a cohort by itself.
Competing deliveries fail even if values match; exact replay stays idempotent.
Pinning and admission of every newly ready join commit with the originating
emission, including budget/capacity rollback. These ports must be required on an
`all` component with a normal required input; outputs and feedback destinations
cannot use this scope. Ordinary joins keep their activation semantics. Feedback checks actual
boolean exit conditions and finite round limits. Waiting joins and failed nodes
prevent successful completion. The internal scheduler drives local scripts,
manual events and result readouts, including cancellation and explicit feedback
limit failure; the independent production launcher/adopter now integrates this
scheduler, while provider bridges and native continuity acceptance remain open.
`runtime/huddle/workers/` supplies isolated captured-source script execution with
bounded framed transport, acknowledged owner calls, cancellation and exit
observation. Source preparation rechecks the revision digest; imports use the
declared component closure and the pinned HuddleNode/puddlang/zod helpers.
The existing single-file runner shares its provider-neutral agent client with
these workers. Archive builds bundle and smoke-test the new helper entries.
Application 28.25 adds editable Transform, Format text, Condition, Merge and Join
scripts through the same template installer and generated inspector. Transform
starts as an identity mapping for source editing. Format text shares agent prompt
substitution and its 128 KiB bound. Condition follows an explicit own-property path,
compares JSON values without coercion and emits one optional completion branch;
missing fields fail. Merge uses `any` activation and forwards each arrival, while
Join uses `all` activation to combine only matching execution/activation inputs.
There is no latest-value joining or deduplication by a Merge. These scripts inherit
ordinary invocation/concurrency/value bounds and require no new owner capability.
The authoring kit ships identical source and a full branching/merge/fan-out/join
example; bounded feedback continues to use declared graph edges and root budgets.
Application 28.22 adds the editable Write report template to the existing node
catalogue. It requires an explicit worktree and relative path, writes at most
256 KiB of text/JSON, and publishes a synced temporary file through an exclusive
hard link. Existing destinations are preserved; no overwrite/append is implied.
The existing durable readout operation retains intent before evaluation. An
uncertain result can be observed by comparing exact intended contents; this proves
desired state, not writer identity. Observation never creates directories or files.
Metadata paths, traversal and symlink parents are rejected. Custom code remains
trusted host code, not a filesystem sandbox. Filetree output exclusions must cover
the report directory explicitly. The authoring kit ships the same editable source.
Application 28.5 adds local readout delivery declarations; optional `readouts: 1`
gates supporting owners. `HuddleReadout` accepts immutable joined inputs and the
exact scoped source event, revision, invocation and idempotency key. Delivery policy
declares idempotency, observation and cancellation support. The owner consumes a
durable `readout` operation before project-source evaluation, retaining known
receipts/refusals or unknown outcomes without replay. Completion outputs require a
delivered receipt, matching owner acknowledgement and successful worker exit.
Readouts reuse captured closures, the worker pool, memory/transport/log bounds and
declared agent-resource bridge. Signal cancellation gives bounded cleanup without
proving absence of delivery. Application 28.6 and optional `readoutObservation: 1`
expose explicit local/SSH observation through the history panel. A reviewed exact
owner/activation and operation id select the original retained adapter and envelope,
even after source edits or Apply. Only consumed unknown readouts in ended executions
are eligible. Observation shares worker/memory limits and cancellation with a
30-second deadline, rejects agent operations/events, and retains known receipts
without resending or continuing the graph. Acceptance is separate from completion;
lost replies and history refresh never trigger another worker. Application 28.21 adds explicit retained readout observation after confirmed clean
owner shutdown. The daemon reuses the captured observation worker and original
ledger under runtime retirement/revision/writer claims, with one bounded worker
and maintenance/shutdown draining. No graph or owner is restarted. Retained-history
reads may opt into delivery-check offers; the separate observe-retained endpoint
requires exact owner/operation identity. Missing editable source is supported.
Interrupted owners require existing recovery before observation. Automatic Linux
owner-crash recovery and macOS coalition recovery are described below; detached
host lifetimes retain reboot-only recovery.
Application 28.7 and optional runtime `customTriggers: 1` add project-local
HuddleTrigger subscriptions under `runtime/huddle/triggers/custom/`. Captured
manifest policy declares `continue|fresh` resume. Up to eight independent bounded
workers retain source cursors in the private ledger; accepted root events and
cursor advancement commit together. Scoped stable ids deduplicate lost acknowledgements
without rewinding progress. Checkpoints record baselines/empty pages without graph
work. Apply creates a fresh source namespace; Resume follows the declared policy.
Workers survive controller/frontend disconnection and share managed host memory
admission, bounded calls/logs and positive-exit lifecycle fencing. Startup has a
ten-second deadline; opened subscriptions have no lifetime request/deadline cap.
Source gaps stop only that adapter. Unknown termination or persistence failure
blocks clean owner retirement. Trigger workers cannot dispatch agent operations.
Opt-in `include_custom_triggers=true` runtime inspection exposes cursor-free health
to the IDE while preserving older strict response shapes. See
[custom trigger usage](../../../guides/huddle/triggers.md) and the acceptance document for limits.
Application 28.14 adds Resume agent and Restart agent node templates. Their
`lifecycle` contract declaration pins session/conversation/worktree resources and
requires owner `lifecycle: 1`. The shared operation dispatcher calls normal
SessionService resume and inspected runtime restart; no second lifecycle manager
or provider status detector is introduced. Migration 50 records one host attempt,
restart impact review, atomically attributed replacement runtime and readiness
receipt. Reconnect observes recorded outcomes without dispatching again. Returned
handles support exact asks in the same execution; these existing sessions never
become huddle-owned spawns. Source edits stay inactive until Start/Apply.
