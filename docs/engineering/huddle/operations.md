# Huddle · Agent operations and templates

[Back to CLAUDE](../../../CLAUDE.md)

Ask/spawn caller provenance lives in `runtime/huddle/state/operation-origins.ts`.
Commit it with operation intent, charge the ordinary ledger limits and never
rewrite it from the current owner during observation or settlement. The existing
`operations` row/wire shapes stay unchanged. Missing legacy provenance uses the
original immutable launch identity, never an inferred replacement identity; recovery
must preserve that evidence before rebinding. This does not enable owner recovery:
retain positive descendant fencing, one-shot replacement admission and exact host
receipt authority as unfinished gates.
Owner spawn queues live under `runtime/huddle/operations/spawns/`; share bounded waits with asks through
`operations/pending.ts`. Require declared resolved account/provider/project/worktree
resources; save verified readiness before returning execution-scoped handles.
A completed spawn can feed later attach/ask nodes only in the same execution and
explicit worktree. Preserve captured choices across Apply. The independent owner
now serves separate `spawn-*` IPC through its existing authenticated queue. Both
client and owner gate it on optional `spawns: 1` (requires `operations: 2`), which
is now advertised in default build metadata. Keep older ask messages unchanged.
The production daemon now supplies the host spawn service to the shared dispatcher.
Keep ask/spawn execution in `dispatch/turns.ts` and `dispatch/spawns.ts`; share scan,
task and maintenance limits in `dispatch/service.ts`. Reobserve accepted creation
after controller replacement, and read the owner ledger after a lost settlement.
Only an ended call with no admitted or pending creation proves a definite refusal.
Start/Apply resource resolution lives in `huddle/execution/resources.ts`. Require
explicit account ids, current-profile login, matching declared scripted-turn
providers and the source project; retain canonical registered worktrees. Recheck
after asynchronous admission and before dispatch. Graphs declaring account/provider/
project editors require `spawns: 1` at host and owner admission. Owner cleanup state
lives in `runtime/huddle/state/spawn-cleanup.ts`, reserved alongside spawn intent.
`dispatch/cleanup.ts` observes exact host stops and acknowledges retained outcomes;
never infer cleanup authority from controller loss or maintenance. Interrupt/Stop
request all owned agents; failed executions request their own. Stop keeps the owner
inspectable until cleanup is confirmed, without blocking its command queue. Keep
unknown cleanup visible and rearming blocked; do not stop a replacement runtime.
Honor each execution's captured cleanup policy: `stop-owned` requests exact stops;
`retain-owned` releases the reservation and leaves consumed agents running. Never
read the current activation's policy for an earlier execution. Released cleanup
cannot grant new dispatch or replay. Application 28.101 and `completedCleanup: 1` add
`stop-completed`: only completion requests cleanup, in the completion transaction.
The host (`spawns/completed.ts`) waits at most 30 s for the attention claim, then
releases a taken-over or auto-continue-held chat with no await before the stop.
Its stop sets `completed_stop` (fork migration F08). Share `db/stores/limit-stops.ts` so
that stop never hides a limit or withdraws a second decision. Application 28.8 adds editable Spawn agent
source with explicit resources, mode/title and prompt, returning reply and handle.
Keep template implementations under `shared/huddle/templates/agents/` and registry
composition at `agents.ts`. The inspector reuses account queries and read-only
puddlang context for providers, preserving unavailable selections. Do not silently
choose an account. Template publication stays inactive; gate Spawn on 28.8 and
activation on runtime `spawns: 1`. Application 28.9 adds Prompt spawned agent and
Review spawned agent templates with `scope: "execution"` handle inputs. Require
`executionInputs: 1` at host launch/Apply and independent owner admission. Keep
retained input storage under `runtime/huddle/state/inputs.ts` and join composition
in `state/joins.ts`; commit pinning, ready-join admission and output acknowledgement
atomically. A pin never starts an activation or supplies another execution. Never
replace it with a later value, even an equal value from a different delivery.
Reject optional/any-only pins and feedback destinations. Preserve existing ordinary
join semantics. Templates verify the handle session after execution-owned attach;
worktree declarations remain mandatory. Native-provider
acceptance remains unfinished.
Migration 45 adds `huddle_runtime_turns`. Host-side exact asks live under
`huddle/operations/turns/`, reusing `RuntimeProgrammeTurns.askFor` and the common
busy gate. Shared ordered allocation/result reservation lives in
`db/stores/runtime-results/admission.ts`; never allocate huddle and programme turn
numbers independently. Private bridge authority must bind the exact owner,
invocation, declared worktree/agent and request before using this adapter. Read
huddle outcomes without marking them consumed; acknowledge only after the owner
has durably stored the exact result. Preserve operation identity after rejection,
revocation, acknowledgement and reclamation. Observation/cancellation of admitted
work must not imply new-dispatch authority. `runtime/huddle/operations/` owns the
durable script ask queue and declared session/worktree resolution. Optional
`operations: 1` enables private page/claim/settle commands; preserve legacy owner
metadata and never claim twice after a lost reply. Store exact outcome/receipt
before replying, and retain late results without routing interrupted graph output.
`huddle/operations/dispatch/` now composes the automatic loop with the same
`RuntimeProgrammeTurns` instance as ordinary puddlang. Capability `operations: 2`
adds explicit unsent/unknown failures; only supporting owners admit agent graphs.
`huddle/execution/agents.ts` resolves explicit session UUIDs to exact live agents in
the declared project/worktree. Recheck bindings before activation. Migration 46
persists one cancellation attempt before its exact send. Pause/drain this dispatcher
before connections/projection; shutdown preserves admitted agent turns. Never
redispatch consumed operations during adoption.
