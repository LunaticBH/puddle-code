# Spawn admission, transport and dispatch

[Back to huddle](../README.md)

## Implemented: Start/Apply spawn resource admission

`huddle/execution/resources.ts` resolves declared account, provider and project
editors after literal/variable resolution. Account choices are positive safe integer
ids or canonical decimal strings, retained as strings; labels, empty choices and
implicit defaults do not select an account. Accounts must be logged in in the
current profile and have a matching declared provider with scripted-turn support.
Project choices must name the huddle's own active project. Existing worktree
resolution still requires canonical registered absolute roots; source and target
worktrees may differ within that project. This does not add cross-project authority.

Start and Apply recompute resource bindings after storage admission and inside
their later authority checks. A changed/unavailable choice rejects admission.
Accepted activations retain their original bindings across Apply. Host launch and
Apply, plus independent owner admission/arming, require `spawns: 1` for graphs
declaring account/provider/project editors. An older owner remains inspectable and
can execute ordinary scripts; rejected Apply leaves its current activation intact.

The spawn capability remains **unadvertised** pending user-facing rollout; owned-agent
cleanup is implemented above. This change adds no public protocol or database version and
does not enable spawn templates. Runtime-operation admission continues to recheck
account/provider/placement authority before creating an agent.

Automated checks use temporary repositories and isolated runtime processes. They
cover malformed/ambiguous ids, account profile/login, unavailable and mismatched
providers, logout during asynchronous admission, unsupported Start/Apply, numeric
account variables, and changed account bindings across successful Apply. Fixture
agents and owners are explicitly cleaned up; this is not real-provider or native
supervisor acceptance.

Verification: the regression run passed 166 of 167 checks across 26 files. The
remaining new numeric-account fixture omitted its account editor declaration;
after correction, both resource-admission tests passed on rerun. Shared/daemon/CLI
TypeScript, scoped ESLint, formatting and diff checks passed. No production daemon,
native desktop or real-provider session was used.

## Implemented: automatic daemon spawn dispatch

The production daemon now composes `HuddleAgentSpawns` with the existing huddle
operation dispatcher. On an owner declaring `spawns: 1`, the dispatcher scans
separate ask/spawn pages through one admission gate, sharing the existing four-scan,
four-page-pass and 64-task bounds. It validates the authenticated owner and captured
node declarations before accepting work. Prompt and spawn execution live separately
under `huddle/operations/dispatch/turns.ts` and `spawns.ts`; scheduling, maintenance
and connection ownership remain in `service.ts`.

Only a fresh matching owner claim calls SessionService creation. Reconnection,
dispatcher replacement and later scans observe the retained host mapping/readiness;
missing host state after a consumed claim never grants another creation. The owner
stores readiness before the script receives its handle, and its next attach/ask
uses the same retained execution-owned target. Host prompt admission continues to
check the live profile/project/worktree, runtime incarnation and placement. A lost
settlement reply causes a ledger read before any further settlement attempt.

A host call that has ended without an admitted or still-pending creation can report
a definite refusal. An accepted or unresolved creation stays unknown until readiness
can be observed. Maintenance/controller loss aborts dispatcher waiting without
stopping an accepted agent; after release/replacement, the recorded operation is
observed. Successful graph completion retains its agents. Ended invocations remain
eligible for late result observation, without starting another script or agent.

This is still gated by the **unadvertised** spawn contract. Owned-agent cleanup
on Interrupt/Stop/deadline is now integrated above; node templates and rollout remain
pending. These earlier dispatch tests explicitly stop their fixture-owned agents;
the separate lifecycle tests exercise automatic cleanup. Native
providers, supervisor replacement, SSH/reboot and packaged continuity still need
acceptance.

Verification, 2026-11-08: **204 tests in 29 files** passed across huddle operations,
execution/routing/feedback, owner controllers and update preflight. The seven new
automatic-spawn cases cover graph completion, dispatcher replacement, full controller
connection/reconciler replacement, lost claim and settlement replies, maintenance
pause and account refusal. Pending creation cannot be misreported as a definite
refusal. The replacement fixture includes production exit/retirement callbacks,
so explicit teardown checks positive shutdown rather than assuming disconnected
means stopped. Shared/daemon/CLI TypeScript, scoped ESLint, formatting and diff
checks passed. All owners/providers were isolated test processes; no production
daemon or native UI was used.

## Implemented: private spawn transport in the independent owner

The independent huddle process now composes the spawn outbox and shares pending
worker admission with attach/ask. Authenticated owner IPC adds separate
`spawn-page`, `spawn-claim`, `spawn-settle` and `spawn-unavailable` commands, leaving
the existing ask contracts unchanged. Replies carry bounded pages, exact claimed
intent or the durably saved readiness receipt. The normal private controller
identity/epoch, command sequence, frame and queue bounds apply. Claiming is blocked
during lifecycle changes or owner failure; late settlement remains available while
the owner is connected, without resuming cancelled script bodies.

The proposed optional `spawns: 1` contract requires `operations: 2`. Schemas and
owner/client gates understand it, but **default runtime and daemon metadata still
omit it** pending user-facing rollout; owned-agent cleanup is integrated above. Older
owners retain their original capabilities and ask messages. The client refuses
spawn commands locally when unsupported, preserving the connection; the server
independently enforces its launch capability. Adoption metadata that lacks spawn
support cannot claim compatibility with a spawn-requiring owner. Application 28.7,
ordinary runtime 1.2, remote 5, database 49 and owner/ledger versions are unchanged.

The new integration launches an actual independent huddle owner, node workers and
agent runtimes with the test adapter/fake supervisor. Its explicit test controller
drives the private spawn protocol and host service. It covers a lost creation reply,
reconnection, saved readiness, one subsequent agent prompt and graph completion;
lost claims without dispatch; claimed versus unclaimed work on Interrupt; late
settlement without script continuation; exact scope/receipt refusal; unknown versus
definite failure; and older-owner capability rejection. Agent cleanup in these
checks is explicit test-controller work, not evidence of implemented automatic
lifecycle cleanup. Real-provider/native-supervisor/SSH/reboot acceptance remains open.

Verification, 2026-11-08: all **201 tests in 37 files** passed across shared huddle
contracts, host/owner operations, update compatibility, owner processes/releases,
launch, adoption, controls, history and removal. This includes the five new real
owner spawn cases and three shared contract checks. Shared/daemon/CLI TypeScript,
scoped ESLint, formatting and diff checks passed. No production daemon, native UI
or real-provider sessions were used.

## Implemented: owner spawn outbox and execution-scoped handles

`runtime/huddle/operations/spawns/` now validates script spawn requests against the
captured node's declared account/provider/project/worktree bindings and records
intent in the owner ledger. Account ids must already be resolved; there is no
implicit account, project or worktree selection. The ordinary puddlang default
mode remains interactive; an omitted title uses the component title. Path-based
creation is unavailable through this bridge.

A bounded outbox exposes exact scope/request records, single-consumption claims
and retained outcomes. Claiming spends both the execution and daily spawn budgets
in the existing ledger transaction. A lost claim is never reoffered. A known
readiness result must match the project/worktree and host receipt for the original
request; the owner saves it before returning the worker handle. Definite refusals
and unknown outcomes remain distinct. A late readiness result can settle unknown
creation after cancellation without resuming the interrupted script.

Completed spawns can supply handles to attach/ask in the same execution, including
later invocations, with an explicitly declared matching worktree and session
capability. They do not become implicit bindings in another execution. The existing
host turn path still checks current agent incarnation, placement and availability.
Spawn and ask queues share bounded worker waits, cancellation and memory admission
through `operations/pending.ts`. Result settlement and handle lookup survive ledger
reopen; Apply keeps existing executions on their captured activation.

An isolated integration drives a real node worker through spawn, simulated lost
creation reply, host-service replacement/observation, handle return and one real
agent ask, then exact cleanup. The source owner is composed in the test process;
the agent and node workers run as separate child processes. This proves the queue
and host-service composition, **not** production owner IPC or native-provider
acceptance. The private owner transport is now implemented as described above;
Start/Apply resource resolution and lifecycle cleanup are also implemented above;
spawn templates and rollout remain pending.
This earlier owner-local increment introduced no wire change.

Verification, 2026-11-08: **112 tests in 18 files** passed across huddle operations,
owner scheduler/ledger and session creation, including the real worker spawn-to-ask
round trip and existing two-agent exchange. All **11 owner spawn mailbox cases**
passed again after bounding failure messages before persistence. Cases include lost
claims, one-time budget consumption, resource-scope refusal, ledger reopen, late
settlement after cancellation, changed Apply bindings, persistence failure,
cross-execution handle refusal and memory admission/cancellation. Shared/daemon/CLI
TypeScript, scoped ESLint and formatting checks passed.

## Implemented: host spawn readiness and cleanup

`huddle/operations/spawns/service.ts` now composes the existing SessionService,
RuntimeLauncher, exact native-turn inspector and RuntimeControls. Fresh dispatch
creates one independent agent using the retained account/provider/mode/project/
worktree choices. Duplicate or already admitted operations are refused. A copied
scope and frozen request survive asynchronous creation. At most 64 host spawn
calls may wait; readiness waiting is bounded to two minutes after creation returns.
The normal launcher retains its own startup deadline.

Readiness requires the original runtime identity, current bound placement/segment,
reconciled provider control and no pending stop. Migration **49** adds a bounded
retained readiness outcome and a consumed cleanup-attempt flag. The result and
receipt are stored before returning a handle. Later inspection returns the same
historical result, even after the runtime ends; it does not grant a new prompt or
claim current liveness. An accepted launch survives controller disconnection and
can acquire its readiness result under a later authorised observer, without another
creation. Storage failure leaves readiness unknown until a later valid observation
can persist it.

Explicit cancellation fences an in-process pending creation and records durable
stop intent for an admitted placement. Before-placement cancellation stays pending
until its creation call exits; an unbound admitted placement cannot subsequently
bind a runtime. Cleanup targets the exact original runtime, following its current
placement only within that same owner identity. The existing queued stop control
rechecks private authority and consumes the huddle stop attempt immediately before
its stop request. Lost/uncertain replies never grant another stop send. Positive
clean-exit evidence can subsequently confirm completion; an unrelated replacement
in the original placement remains untouched. A readiness timeout or controller
loss alone does not issue cleanup; lifecycle integration must still apply the
execution's explicit cancellation/retention policy.

The service now has owner-local queue, dynamic handle and private transport
and automatic dispatch composition verified above; lifecycle cleanup policy and
node templates remain pending before spawn
support can be advertised. There is no new network message, capability or
application protocol bump in this slice; application 28.7, ordinary runtime 1.2,
remote 5 and huddle owner/ledger contracts are unchanged.

Verification, 2026-11-08: all **24 focused spawn tests** passed, followed by
**112 tests in 19 files** across huddle operations, database migration, session
creation, programme spawns and compatibility preflight. The final eight host-service
cases passed again after adding the post-stop authority check. Coverage includes
lost creation replies, retained readiness after database/service replacement,
cancel-before-creation, bounded readiness waiting, one consumed uncertain stop,
queued/post-stop authority loss, a resumed replacement staying alive, persistence
failure rollback and schema-48 migration without invented outcomes. Shared/daemon/
CLI TypeScript, scoped ESLint and formatting checks passed.
The source huddle in the host-service fixture is a synthetic private caller;
agent runtime creation, provider control, session/launch stores and stop controls
are real isolated processes using the test adapter and fake supervisor. These
checks do not establish full huddle-owner IPC, real-provider, native-supervisor,
SSH or reboot acceptance.

## Implemented: host spawn admission foundation

Migration **48** adds `huddle_runtime_spawns`, separate from single-file puddlang
runs. `huddle/operations/spawns/store.ts` binds the exact huddle owner, execution,
invocation, operation, activation and revision to resolved project/worktree/account/
provider/mode/title settings. Request copies are frozen. Private bridge authority
is required in addition to retained owner identity. Dispatch rechecks owner/project
archive/stop state, account/provider/profile and canonical worktree identity.
Ordinary session creation retains the binary, login, permissions and registered
worktree checks. This foundation currently permits existing worktrees in the
huddle's project; cross-project binding remains unfinished.

Private `sessions/creation/caller.ts` hooks join the existing SessionStore creation
and RuntimeStore preparation transactions. A rejected/failed mapping rolls back the
new session. Runtime consumption commits with its exact launch identity, segment
and terminal ownership before supervisor dispatch. Uncertain replies cannot mint
another placement/runtime for that operation. Existing programme spawn fingerprints
are unchanged; callers cannot combine programme and huddle creation authority.
Managed SessionService creation requires an independent agent and explicit existing
worktree. Initial task prompts are separate exact asks, not part of this spawn call.

Bindings retain at most 32 spawns per execution, 1,024 per owner and 10,000 per
host; exhaustion refuses further admission without evicting replay protection.
Observation and stop intent retain the original runtime identity even if the user
later resumes the same placement. An undispatched placement becomes interrupted
on boot and is excluded from automatic resume; boot cannot turn a consumed huddle
operation into another launch. Stop intent recorded before preparation rejects the
launch. The durable flag is cleanup intent, not proof that a runtime stopped.

The new shared scope/request schemas are internal building blocks, not newly sent
network messages. Application 28.7, ordinary runtime 1.2, remote 5 and existing
huddle role capabilities remain unchanged. No spawn capability is advertised yet.
Spawn mailbox/dispatcher, result settlement, dynamic agent handles, owned-agent
cleanup and authoring templates still need integration before users can run spawn
nodes. Resume/restart nodes remain unfinished too.

Verification, 2026-11-08: **138 tests in 19 files passed** across huddle operations,
session creation, runtime launch/programme spawns and database migrations. New
checks cover placement/binding storage-failure rollback, database reopen, duplicate
and changed intent refusal, authority/account/archive/stop changes before launch,
retention pressure, replacement-runtime identity and boot resume exclusion.
SessionService tests verify caller propagation, rollback, post-worktree authority
checks and refusal of legacy/implicit-worktree/combined-prompt creation. Existing
isolated programme cancellation and runtime launch tests still pass. Shared/daemon/
CLI TypeScript, scoped ESLint and formatting checks passed. No live-provider,
native-supervisor, SSH or reboot acceptance is claimed here.
