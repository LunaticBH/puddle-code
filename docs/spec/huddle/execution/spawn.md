# Huddle agent spawning and cleanup

[Back to SPEC](../../../../SPEC.md)

Migration 48 adds host-side `huddle_runtime_spawns`. Private creation callers
record a huddle operation's placement in the session transaction and bind its exact
runtime in launch preparation before supervisor dispatch. The intent binds owner,
execution, invocation, activation, revision and resolved account/provider/mode/
project/worktree settings. Existing login/permission/worktree admission stays in
SessionService; managed creation permits independent agents in existing worktrees,
with task prompts reserved for separate exact asks. A huddle spawn still launches
with the profile's concurrency note. Only a peer start passes the private
`launchNote: 'omit'`, refused without a creation caller and a joined folder, which
launches with no prompt, measures only the empty text in the Windows preflight and
defers saved history (peer agents X37). It passes it for a headless child and for an
interactive child whose adapter declares `promptlessAsk`, the CLI version and run on
which a chat launched with no prompt answered its first exact ask (Codex 0.177.4).
Any other interactive peer child keeps the note as its launch prompt (peer agents X40). Stop intent fences unbound
launches, and boot excludes undispatched huddle placements from automatic resume.
Retained ownership never follows a replacement runtime in the same placement.
Per-execution/owner/host retention caps refuse new work without dropping consumed
identities. This is a host integration foundation; no spawn role capability or
network operation is advertised until mailbox, result settlement and cleanup are
connected. Migration 49 adds bounded spawn readiness outcomes and consumed cleanup
attempts. `huddle/operations/spawns/service.ts` now dispatches through SessionService
and observes exact live identity, placement/segment and native-control readiness
before retaining a receipt. Retained results remain historical after the agent ends.
Explicit cleanup uses the existing queued RuntimeControls stop path, with current
private authority and one exact-owner attempt; uncertain replies remain observation
only. Cleanup never follows a replacement in the original placement. Source/daemon
loss alone does not stop an accepted agent. The internal owner spawn outbox under
`runtime/huddle/operations/spawns/` now validates declared resolved account/provider/
project/worktree resources, records single-consumption claims and spends retained
execution/daily spawn budgets. Settlement verifies the original request receipt and
saves readiness before replying to the worker. Unknown outcomes remain reconcilable
after interruption without restarting script work. Execution-scoped dynamic handles
can feed later attach/ask invocations with matching worktree/session declarations;
other executions need explicit session bindings. Ask and spawn waits share bounded
memory/cancellation through `operations/pending.ts`. Existing executions retain their
original activation across Apply. These components are verified together with real
isolated node/agent workers. The independent owner now serves separate private
`spawn-page`, `spawn-claim`, `spawn-settle` and `spawn-unavailable` messages through
the same authenticated controller connection and bounded sequenced request queue.
Client and server require the optional `spawns: 1` contract, which also
requires `operations: 2`; default runtime/daemon metadata now advertises it. Existing
ask messages and older-owner capabilities are unchanged. Lifecycle changes fence
new claims while retained late results remain settleable without continuing scripts.
Real owner/node/agent process tests cover disconnect/reconnect and lost replies.
The daemon now composes automatic spawn dispatch with the existing ask queue.
Both lanes share the four-scan/four-page-pass/64-task limits and maintenance gate;
`dispatch/turns.ts` and `dispatch/spawns.ts` own their separate operation semantics.
Only a fresh exact owner claim permits creation. Later observation reconciles retained
readiness, including after controller connection/reconciler replacement. Lost
settlement replies require owner-ledger observation before another settlement.
A definite refusal requires an ended host call with no admitted or pending creation;
consumed claims with missing host evidence never authorise replay. Controller loss
or maintenance does not stop accepted agents. Start/Apply now resolve declared
account/provider/project resources alongside canonical registered worktrees.
Accounts use explicit positive safe integer ids (numeric or canonical decimal
strings), must be logged in in the current profile, and need a matching declared
provider with scripted-turn support. Project bindings remain scoped to the huddle's
project; account labels and implicit current/default selections are unavailable.
Admission rechecks these choices after asynchronous preparation and before dispatch;
Apply retains earlier activations' bindings. Launch, Apply and independent owner
admission reject graphs declaring these resource editors without `spawns: 1`.
Owned-agent cleanup is now retained separately from readiness under owner ledger
`spawn-cleanup` records, reserved atomically with each spawn. Successful executions
retain agents; failed/cancelled executions request their own cleanup, while explicit
Interrupt/Stop requests all retained owned agents, including completed executions.
Unconsumed spawns are fenced locally. The shared dispatcher observes each pending
cleanup through the existing exact-runtime host stop service, then acknowledges
`spawn-cleanup-settle`; lost replies never grant another stop. Bounded failure
reports use `spawn-cleanup-unavailable`. Pending cleanup survives controller loss,
appears in owner failure inspection and blocks rearming. Stop waits for confirmed
cleanup without occupying the private command queue, then releases owner claims only
after the ordinary worker/process exit checks. Deadline failure notifies the host
even while another execution continues. Attached agents keep their existing exact
ask-cancellation policy. Cleanup uses each execution's captured policy:
`stop-owned` is the default; explicit `retain-owned` releases the cleanup reservation
and leaves consumed agents running, without authorising new creation or replay.
Apply cannot retroactively change earlier executions' policies. Resume/restart
nodes and native-provider acceptance remain unfinished.
Private immutable revision documents and compare-and-swap activation records
separate source publication from Apply/arming. Managed executions retain their
accepted revision, variable values and resource bindings across later Apply.
