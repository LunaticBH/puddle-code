# Ledger, graph workers, scheduling and ownership

[Back to huddle](../README.md)

## Implemented: definition and validation foundation

- Shared format-1 document, layout, component, port, parameter and binding schemas
  live under `packages/shared/src/api/huddle/`, exported through the existing
  shared package entry point. They are local document contracts, not new wire
  messages. Application, runtime and remote protocol versions are unchanged.
- Each definition is `.puddle/huddle/<32-lowercase-hex-id>/huddle.json` in an
  explicitly selected worktree. The manifest id must match its directory. Display
  names can duplicate or change without changing identity. Creation will generate
  16 random bytes and check collisions; production creation is not implemented.
- Nodes select either `{ kind: 'builtin', component, version }` or
  `{ kind: 'local', manifest }` in their `source`. Local manifests declare `entry`
  and an explicit `dependencies` list, relative to that manifest. Input/output
  contracts and metadata are read as JSON; discovery never imports source.
- Parameter bindings are `{ kind: 'literal', value }` or
  `{ kind: 'variable', name }`. Variables and parameters declare a JSON Schema
  `schema`, `required`, optional `default`, and an `editor` hint. File/Git/session
  components declare a `worktree` parameter, and instances must bind it explicitly.
  JSON binding resolution does not grant host authority or resolve actual resources.
- The supported JSON Schema subset is type (including type arrays), enum,
  properties/required/additionalProperties, items, min/maxItems, min/maxLength and
  minimum/maximum, plus title/description. Unknown keywords fail. No remote `$ref`,
  executable expression, implicit coercion or regex execution is supported.
- `shared/src/huddle/validation/` checks component identities, duplicate ids/routes,
  port existence/types, required inputs/settings, resource variable kinds,
  reachability and cycles. Unproved port compatibility is a warning requiring
  runtime value validation; incompatible types are errors.
- Two-agent A → B → A graphs are accepted when the feedback edge declares
  `maxRounds` and a `while` condition selecting a boolean output property. Removing
  feedback edges must leave an acyclic graph. This establishes static admission,
  not execution or budget enforcement; the runtime phase must implement both.
- Prompt templates replace named paths such as `{{input.task}}`. Missing paths,
  expressions and prototype names fail; replacement text is never evaluated or
  recursively interpolated. Explicit unavailable bindings never fall back to a
  different account/session/default.
- Daemon `huddle/definitions/` discovers sibling huddles independently and captures
  source/contract snapshots with SHA-256 digests. Capture rejects traversal,
  symlinks, non-regular files, invalid UTF-8, oversize files and detected concurrent
  edits. Builtin contracts enter the digest; future runtime code must also remain
  pinned to its release. Discovery returns metadata/diagnostics, not all siblings'
  source bundles. These helpers take a worktree supplied by their caller; the
  future authorised service must validate profile/project/worktree ownership.

## Implemented: node and extension boundary

Shared `api/huddle/events.ts` defines version-1 scoped source events, extension
emissions/cursors, readout deliveries/results and trigger health. A turn-completion
resource requires its worktree, placement, runtime, segment, native conversation
and exact turn number. Extensions can supply source event ids/data/cursors but
cannot select host scope or execution identity. Delivery carries its immutable
revision, invocation and idempotency key; `unknown` remains distinct from success.
These contracts are not yet sent over application/runtime transports.

Daemon `puddlang/huddle/` now contains the inert `HuddleNode` declaration, typed
trigger/readout adapter interfaces and the node execution boundary. It supplies
immutable input/setting snapshots, validates required/unknown ports and values,
checks cancellation before work and before completion, and admits only declared
event ports through the injected emission callback. A pending unacknowledged
emission prevents node completion; late emissions after the invocation closes fail.
The callback contract requires durable acknowledgement, but the durable owner
implementation is still pending. There is no automatic repair or retry.

The executor now runs inside the isolated worker described below, where
`puddlang/huddle` is registered. It is not wired into `pudl run`; no code executes
on discovery and no application capability is advertised by these helpers.

## Implemented: private execution ledger

`runtime/huddle/state/` now owns a separate private `huddle.sqlite` under the
runtime directory. It is not the application's SQLite database. A permanent host
claim excludes concurrent ledger writers; the ledger binds the host, profile,
project, placement, huddle and runtime identities. Its initial retained format is
SQLite `user_version = 1`; an unknown newer version is rejected before write
pragmas or migrations. No application database migration or wire change is added.

Transactions commit trigger admission, execution identity and cursor together.
Stable event ids return the original execution after a lost reply; changed data
conflicts, and observing an older duplicate never rewinds the current cursor.
Admission enforces queue length and daily execution limits. Executions retain
deadlines and turn/spawn/invocation budgets, with spending committed alongside
dispatch intent. Daily limits use retained UTC date buckets. Node starts enforce
their supplied concurrency limit, defaulting to one, across the same revision/node.

Node activation identities deduplicate routing. Completion and its outgoing
ports commit in one transaction. Routing acknowledges an emission only in the
same transaction as downstream queue admission. A persistent emission watermark
rejects gaps/conflicting sequences; late duplicate observations do not route again.
The graph router described below supplies validated edges, causal iterations and
contracts; the low-level store does not itself interpret graph wiring.

External operations retain exact target/input, invocation and execution identity.
Dispatch consumption commits before the caller can send the operation. Repeating
dispatch is refused, including after close/reopen or an unknown reply. Readout or
agent observation can settle that exact outcome later without reopening dispatch.
Prepared, unconsumed operations can be cancelled; consumed operations cannot be
reset to prepared. Unresolved operations prevent node/execution completion.

The ledger reserves outcome bytes before operations and both result bytes and
completion-row capacity before node execution. Capacity failure rolls back the
entire admission, including cursor/budget changes. Logical state is capped at
64 MiB and 16,384 records including reservations; reads are capped at 256 rows
and 1 MiB per page. These are retained-payload limits, not a claim of physical
SQLite/WAL disk accounting or integration with host memory grants. Those remain
owner integration work. Retained rows are not automatically expired or pruned.

Recovery, after the caller has fenced the outgoing workers, interrupts running
executions without replaying script bodies. It cancels queued descendants and
unrouted emissions, cancels unsent operations and retains consumed operations as
unknown. Unstarted root events remain pending. Explicit cancellation also removes
an unstarted execution from pending inbox state. Late exact external outcomes
remain readable, but do not restart the interrupted graph. These methods record
intent/state; they do not themselves terminate workers or agents.

## Implemented: durable graph routing

`runtime/huddle/execution/graph.ts` interprets validated captured graph contracts
against the ledger. Starting a root execution and admitting its trigger fan-out
commit together. Output routing commits downstream join/input records, invocation
admission, budget spending and acknowledgement together; a failed destination or
capacity/budget check rolls back the entire fan-out. Repeated starts and routed
emissions are observation-only, including after close/reopen. Both source and
destination values are validated; the router rejects a completion record for an
event port and pending output from an unsuccessful invocation.

Join identity includes execution, destination node and causal activation. Ordinary
completion fan-out retains that activation. Each explicit event emission creates
a separate activation shared by its descendants; two emissions cannot contribute
one input each to a join. Required inputs must all be present. Optional inputs
received before admission are included; later optional inputs cannot modify an
already admitted invocation. A node with `activation: "any"` admits each incoming
alternative independently, validates supplied ports and does not require absent
alternatives. Downstream joins must follow those distinct causal activations.

Feedback checks the declared boolean path against each actual output, advances
to a new activation and increments the path's iteration. The initial pass is
round one; `maxRounds: 5` permits at most five passes, including the initial pass.
The count covers feedback boundaries along that causal path, so multiple different
boundaries do not reset it. Distinct feedback edges create distinct activations.
A false continuation condition exits that edge. A still-true condition at the
limit raises `HuddleFeedbackLimitError`, leaves the emission unacknowledged and
admits no next invocation; the scheduler records failure and cancels dependent
work. An incomplete join or failed invocation cannot be reported as
successful execution completion. Interrupt/recovery also cancels waiting joins.

Routing composes with the scheduler and launch path below. Public lifecycle admission,
non-manual trigger subscriptions and live-agent dispatch remain unimplemented;
these internal helpers alone do not expose huddles in the application.

## Implemented: captured-source node workers

`runtime/huddle/workers/` runs one local script component per Node child process.
The owner supplies a pinned Node/worker path and explicit cwd/environment; the
worker does not inherit the parent's environment by default. Transport reuses
the existing bounded runtime framing over a private inherited descriptor, not
Node's unbounded structured IPC. These helper messages belong to one pinned
runtime build; no independently negotiated huddle-owner protocol is enabled yet.

Worker jobs select one component's exact manifest, entry and declared dependency
closure from the captured revision. Preparation rechecks the revision digest and
the parsed graph against captured `huddle.json`; changes to either source or
settings reject preparation. It resolves variables/settings without reading live
source. Both sides validate the manifest against the resolved contract. The worker
loads TypeScript/JavaScript/JSON modules from its captured in-memory closure and
rejects undeclared local, absolute, file-URL and bare package imports.
`puddlang/huddle`, `puddlang`, `zod` and explicit `node:` imports are available.
`HuddleNode.contract` is relative to the component root and must match the exact
manifest before the node body runs. This is deterministic import handling for
trusted host code, not a security sandbox; Node built-ins retain the OS user's
authority.

The puddlang `Agent` client is shared with the existing single-file runner. Huddle
calls carry unique request ids, bounded operation values and scoped owner
callbacks. The parent requires a declared sessions capability and a resolved
explicit worktree before accepting agent requests; the future host bridge must
still authorise exact accounts, placements, worktrees and operations at dispatch.
No production agent bridge is connected here. Emission promises resolve only
after the owner callback acknowledges; unawaited calls/emissions prevent success.
Disconnects are not retried.

Workers have a 128 MiB V8 old-space cap, 64 pending/4,096 cumulative requests,
1 MiB combined stdout/stderr limit and an explicit deadline. These do not establish
a total RSS/child-process limit. Parent transport allocations can share the host
allowance; the owner now charges worker and retained-source capacity as described below.
Cancellation aborts callback signals, sends termination and escalates to SIGKILL
for a CPU-bound child. Success requires both a validated result and observed
exit. Failure to confirm termination within five seconds remains a distinct
unknown outcome, with a separate exit-observation promise; it never authorises a
replacement attempt. Service-scope descendant fencing and owner-crash recovery
remain unfinished.

Archive builds include `daemon/huddle/runner.js` and `sdk.js` with their shared
chunks, using `scripts/lib/puddlang-build.mjs`. The archive smoke check loads a
captured helper, HuddleNode and zod under the archive's pinned Node without
starting a daemon or agent. Fixture builds use the same entry layout. The
independent owner service and live provider dispatch are still needed to expose
this functionality in the application.

## Implemented: retained revisions and activation

`state/revisions.ts` publishes immutable, content-addressed source documents under
each runtime's private `huddle-revisions/`. Publication validates the full graph
closure, component contracts and digest without loading code, serialises publishers
with a permanent claim and syncs the atomic file publication. Repeated publication
observes the existing document; corruption is rejected, never repaired in place.
Restoration derives graph/layout metadata from retained files and verifies scope,
dependencies and types again. Source quotas are 32 documents, 32 MiB per encoded
document and 128 MiB retained bytes, independently of the execution ledger.
Interrupted staging files count towards limits; collection is not implemented.

`state/activation.ts` and `control/revisions.ts` separate publication from Apply.
Activation records pin source revision, canonical source worktree, variable values
and per-node resource bindings. Apply validates settings and requires explicit
resolved resource bindings; the application host resolver must still authorise
those resources. A compare-and-swap generation prevents stale Apply/control writes.
Repeated activation ids return the original record and current pointer without
rewinding it; changed payloads conflict. A failed ledger transaction leaves the
published bundle inactive. Saving or publishing never arms a huddle.

Managed trigger admission commits its activation id alongside the event/cursor
and execution. It refuses a stale or unarmed activation. Queued/running work keeps
its original source and binding values through later Apply operations. Retained
armed/stopped/interrupted intent and auto-start preference do not themselves
create subscriptions or implement machine-reboot recovery. Subscription fencing
and cursor hand-off remain the future owner's responsibility.

## Implemented: scheduler core and manual execution

The internal `HuddleScheduler` drives durable executions, routing and isolated
workers without renderer participation. `control/manual.ts` admits idempotent
manual events; `shared/huddle/components/core.ts` provides the initial Run trigger and
result readout contracts. The scheduler runs local script components and stores
result-readout input in the retained invocation. It refuses unsupported built-in
contracts; custom trigger workers and readouts are covered above. Coalescing/drop admission is refused
until those policies are implemented. The independent owner entry point below
now composes these helpers; public creation/Run and interval triggers are documented above.

Scheduling honours root/node concurrency and shared execution limits, with four
worker slots by default (configurable from one to sixteen). Event outputs wake
downstream scheduling before their source worker finishes; result readouts need
no worker slot. Ready work, output acknowledgements and the nearest deadline
drive the loop; idle graphs have no scheduler polling timer. Active executions
share a captured graph per revision, with caches released after completion.
Script failures, missing required join values, deadline expiry and feedback
exhaustion fail the root and cancel remaining work. Stop/interruption fences new
admission first, cancels queued roots and waits for actual child termination;
re-arming never replays those cancelled roots. Unknown child termination blocks
further scheduling and remains distinct from confirmed shutdown.

Failure recording also reserves 32 KiB for root and queued-node outcomes and small
state-transition reservations for armed control, joins and emissions, so saturated queues can still
record bounded, JSON-escaped cancellation reasons. These are logical capacity
reservations; physical ENOSPC still requires storage recovery.

The scheduler can call an injected host operation bridge, but a production bridge
with account/session/worktree authorisation and exact dispatch is not installed.
Existing-agent cleanup, external adapter shutdown, native supervision and
public launch admission remain integration work. Application-side daemon adoption is
implemented above. The stored auto-start setting is not proof of restart/reboot continuity.

## Implemented: independent owner process and private controller

`runtime/huddle/owner.ts` composes the ledger, immutable revisions, scheduler and
workers in a separate `puddler` process. The ordinary runtime entry point selects
the huddle role only from a strict private huddle launch record. It requires the
exact build, runtime/incarnation/launch identity, profile/project/session scope,
definition worktree and an already published initial revision. Initial activation
stays stopped until an explicit private Arm command. It creates no agent PTY and
never opens application SQLite.

The owner reuses the existing permanent runtime claim, separate process-memory
claim, pre-dispatch host grant and lifetime checks. The common service dispatcher
can address the same entry point without new service arguments. The launch is
exclusively consumed and synced before activation/listening: a duplicate process
cannot take live ownership, and a consumed incarnation cannot restart or replay
work after exit. This is launch fencing, not automatic owner-crash recovery.

`runtime/huddle/transport/` uses existing bounded framing and request/transport
allowances. Its unshipped role contract 1 authenticates the exact runtime identity,
private per-owner secret and current host controller id/epoch. Scope and selected
build are checked on adoption. At most 16 sockets and 64 queued requests share
the owner's allowance. Controller replacement fences the old connection; a
monotonic command cursor survives controller disconnects. Lost replies and
timeouts never retry a command. Inspection, bounded execution/invocation/operation
pages, Apply, Arm, Run, Interrupt and Shutdown are private internal commands.
Record pages are observation only. The daemon now projects versioned owner
snapshots as described above; execution/outcome journal replication and
acknowledgement are still pending.

Local scripts continue when the controller disconnects or releases its epoch.
Shutdown acknowledgement means acceptance, not confirmed termination. The owner
disarms admission, cancels work, waits for worker exit and pending controls, syncs
its final `huddle-owner.json`, then releases execution ownership. Interruption
keeps the owner available. Unknown termination retains ownership and failure
evidence instead of claiming successful shutdown. Retained state alone is never
proof that a process is alive or dead.

Transport, bounded source-read workspaces, cached graphs/activation values and
160 MiB per live script worker charge the common host allowance. A worker's charge
is held until positive exit, including unknown completion. Host refusal prevents
that worker from starting. These managed charges include the configured 128 MiB
worker heap plus overhead; they do not enforce total RSS or fence arbitrary OS
descendants. Complete resource accounting/measurement and supervised descendant
recovery remain acceptance gates.

This owner increment left application and agent/terminal runtime versions unchanged;
the later placement increment introduced application 27.0. Runtime-role
capabilities are described below. The launcher increment above now supplies private
launch records; public creation/Start APIs remain unfinished. Application admission,
complete public lifecycle/provider admission,
provider-operation dispatch and fenced owner replacement/reboot recovery must be
connected before enabling creation. Do not infer production support from this
entry point or its private schemas.

## Implemented: explicit runtime-role capability admission

Host archives include `RUNTIME_CAPABILITIES.json`, generated by the newly built
`puddler --runtime-capabilities` inspection mode without opening a home or starting
an owner. Format 1 binds the exact release version and ordinary runtime protocol
to bounded role capabilities. The huddle role declares owner-control, definition,
component and retained-ledger contract versions (currently all 1). Missing role
metadata means unsupported. These are separate from the existing closed
`HOST_CAPABILITIES.json` contract, so historical host/update metadata readers are
unchanged; agent/terminal protocol 1.1 remains unchanged too.

`runtime/huddle/control/release.ts` reads at most 32 KiB of passive metadata from
one resolved immutable runtime selection. It requires matching build/protocol,
supported complete huddle contracts and readable runner/SDK files inside that
exact release. Symlinks escaping the helper directory, missing files and unknown
contracts refuse admission without executing the candidate. The selection
recheck compares exact release/helper paths as well as capabilities, detecting a
same-version generation change before future launch intent. Ordinary agent and
terminal selection does not require this new file.

Private huddle launches now retain the required capabilities. The owner refuses
unsupported requirements before consumption, and its authenticated state reports
actual capabilities. The client compares them with the pinned launch before
adoption. Changing the default to an unsupported release does not invalidate a
capable live owner. This guards the runtime boundary; the production creation and
Start paths must call the selection guard when they are implemented. It is not
yet frontend gating or a declaration of daemon maintenance/adoption support.
