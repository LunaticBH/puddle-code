# Retained inputs, agent feedback and cleanup

[Back to huddle](../README.md)

## Implemented: retained execution inputs and spawned-agent feedback

Application **28.9** adds `prompt-spawned-agent` and `review-spawned-agent` to
inactive template publication. Both materialise editable `node.json`, `run.ts`
and `prompt.ts` source. Their `agent` input accepts the Spawn output handle and
requires `scope: "execution"`; `value` remains an ordinary required input.
Settings declare an explicit worktree and prompt. Source attaches the exact
execution-owned runtime, verifies the handle's session id and uses the existing
exact ask bridge. Prompt returns text; Review returns strict `{complete, feedback}`.
The original selected-session templates remain unchanged. The IDE explains retained
inputs and gives their sockets an accessible description; the palette gates the
new templates on 28.9 while keeping older options available on older hosts.

Optional runtime **`executionInputs: 1`** is now advertised and required at host
launch/Apply and independent owner admission. An older selected runtime rejects
these graphs before launch; existing owners keep their earlier contracts.
`state/inputs.ts` retains one immutable delivery/value per execution/node/input
in the private ledger's `execution-inputs` collection. It shares the existing
record and byte bounds. `state/joins.ts` composes this with normal join admission:

- A retained input never creates an activation by itself. It supplies existing
  waiting joins and future activations, including feedback rounds, only in the
  same execution and captured revision.
- The first accepted delivery remains immutable. Exact replay is idempotent;
  another delivery is a conflict even when its value is equal. No latest-value
  replacement or cross-execution handle cache is introduced.
- Input pinning, every newly ready join, invocation spending and source emission
  acknowledgement commit atomically. Budget/storage failure rolls back the entire
  routing transaction. Reopening the ledger preserves pins and waiting joins.
- Execution inputs must be required and accompany a normal required input on an
  `all` component. Optional/`any` variants, output scopes and feedback targeting
  a retained input are rejected. Ordinary activation matching stays unchanged.

Database 49, ordinary runtime 1.2, remote 5 and owner/ledger versions are unchanged;
capability admission protects the generic ledger collection extension. No new
private command or public response field is needed. Private pin rows are not
exposed through the ordinary execution-history API.

The isolated end-to-end fixture runs the published Spawn, Prompt spawned agent
and Review spawned agent source in real owner/node/agent fixture processes. It
creates exactly **two agents**, completes **two review rounds** and **six total
asks** under `maxAgents: 2` / `maxTurns: 6`, exits on approval, then confirms both
agents exit on Stop. Handles remain the same in both rounds. The fixture provider
counts structured reviews separately from startup prompts; no real provider was
used. Existing selected-session two-agent feedback also passes.

Routing checks cover both input arrival orders, feedback after ledger reopening,
separate root events, multiple waiting event cohorts, competing deliveries and
atomic rollback when a late pin would exceed invocation limits. Contract checks
cover illegal scopes and capability negotiation. Host admission and inactive
publication checks cover older selected runtime refusal and editable assets.

Verification, 2026-11-08: **347 tests across 62 files passed**, covering shared
contracts, routing/scheduling, ledger, spawn/ask dispatch, source publication,
activation and host startup/update compatibility. The new spawned-agent browser
check and existing selected-session template browser check both passed without
execution. The new check verifies saved retained-input contracts, explicit
worktrees, absence of a selected-session field, accessible socket descriptions,
inspector explanation and hiding the new templates on 28.8. The screenshot was
reviewed. Shared/daemon/CLI and web TypeScript, changed-source ESLint/formatting,
semantic colour checks and diff checks passed. Only isolated fixture owners and a
UI-only preview/headless Chromium were used; no production daemon or native
provider/desktop was launched.

Remaining: live-provider and distinct-worktree review evidence, resume/restart
nodes, explicit native completion feedback, complete authoring resources/CLI/MCP, offline recovery
and the roadmap's platform/packaged acceptance gates. Retained inputs do not add
owner-crash recovery or permit continuing arbitrary interrupted scripts.

## Implemented: Spawn agent rollout and captured retention policy

Application **28.8** adds `spawn-agent` to the existing inactive component-template
API. `shared/huddle/templates/agents/` holds the editable prompt/review/spawn
implementations, with the registry at `agents.ts`. Publication writes ordinary
`node.json`, `run.ts` and `prompt.ts` files without overwriting edits or starting
execution. The IDE gates Spawn on 28.8 while preserving older Prompt/Review hosts.
Default runtime/daemon role metadata now advertises optional **`spawns: 1`**,
requiring operation contract 2. Owners pinned to older metadata retain their
original capabilities; unsupported spawn graphs fail admission without restarting
those owners. Ordinary runtime 1.2, remote 5, database 49 and owner/ledger versions
are unchanged.

Spawn agent requires explicit project, worktree, provider and account settings;
mode/title/prompt have visible defaults. The inspector uses existing project,
worktree and account queries plus the read-only puddlang context endpoint. It
shows scripted-turn providers and logged-in matching profile accounts. Changing
provider preserves an incompatible account as unavailable until explicitly changed.
Variables remain supported; Start/Apply and dispatch remain authoritative. Provider
catalogue membership does not prove the binary is installed; ordinary creation
admission still checks availability.

The source formats and bounds prompt substitution before creating an agent,
then awaits its exact first reply. Completion outputs are `completed` (text) and
`agent` (`{runtime_id, session_id}`); optional `turn` emits reply text. Custom
same-execution scripts can attach the returned runtime id with a matching declared
worktree. Shipped Prompt/Review nodes still select existing sessions; dynamic-handle
input templates and spawn-once feedback examples remain unfinished. Repeating a
Spawn node intentionally spends another spawn; it never implies agent reuse.

Cleanup now honors the policy captured in each execution's limits. Default
`stop-owned` requests exact stops on execution failure/deadline and Interrupt/Stop.
Explicit `retain-owned` changes consumed cleanup to `released`, frees its reservation
and leaves those agents running. Unconsumed or positively refused creation is still
fenced as unadmitted. Released cleanup is not exit evidence or permission to replay;
the dispatcher excludes it from new work. Apply cannot change earlier executions'
policies. Retained sessions remain controllable through normal session actions.

Verification, 2026-11-08: **330 distinct tests across 56 files passed** across
the regression and final focused run. The initial regression passed 273/275; two
legacy fixtures removed operation support but inherited the newly advertised
spawn dependency. Both now explicitly model older metadata. The final **69/69**
run passes those compatibility checks, host startup/update checks, published
Spawn execution and the final prompt/retention cases. It proves both missing and
empty expanded prompts fail before creation, policies remain captured across
Apply, and an agent admitted before readiness remains running under retain-owned
after Interrupt/controller replacement/Stop without another creation or stop.

Both headless browser checks passed: the new Spawn inspector and existing
Prompt/Review editing. Coverage includes explicit resource choices, login/provider
filtering, unavailable selection preservation, source save without execution and
hiding Spawn on 28.7. The inspector screenshot was reviewed. Shared/daemon/CLI and
web TypeScript, changed-source ESLint/formatting, semantic colour checks and diff
checks passed. Process inspection found no remaining matching fixture children.
No production daemon, native desktop or real-provider session was used. Live
provider, SSH, supervisor/reboot and owner-crash acceptance remain open.

Earlier sections below record the implementation sequence. Their statements that
spawn support was unadvertised or awaiting templates describe those earlier slices;
the 28.8 rollout above supersedes those limitations.

## Implemented: durable owned-agent lifecycle cleanup

Owner `state/spawn-cleanup.ts` retains cleanup independently of spawn readiness.
Each spawn reserves a separate record and 32 KiB outcome/error allowance atomically
with its original operation, so interruption does not need a new record allocation.
Successful executions retain agents. Execution failure/cancellation/deadline requests
cleanup for that execution; explicit Interrupt or Stop requests all retained owned
agents, including agents retained after earlier successful executions. Unconsumed
spawns and positively refused admission are fenced and confirmed locally.

Spawn pages now expose retained/pending/confirmed cleanup state under the existing
unadvertised `spawns: 1` contract. `dispatch/cleanup.ts` reuses exact host cancellation,
with the original runtime identity and one durable stop attempt. It acknowledges
positive unadmitted/unlaunched/stopped outcomes through `spawn-cleanup-settle`, or
retains a bounded error through `spawn-cleanup-unavailable`. Lost host replies are
observed; lost acknowledgement replies cause a fresh owner-ledger read. Neither
controller replacement nor maintenance alone requests cleanup. Replacement runtimes
in the original placement are never stopped on the earlier spawn's behalf.

Pending cleanup appears in ordinary owner failure inspection and blocks rearming.
Stop remains inspectable in `stopping`, awaiting confirmation without occupying its
private command queue. It closes transport and releases claims only after cleanup
and existing worker/process exit requirements are satisfied. Interrupt returns once
node/trigger workers settle; agent cleanup may still be pending and inspectable.
Deadline failure notifies the host immediately even while another graph runs.
Attached agents retain their existing exact-ask cancellation rules.

Isolated tests cover completed-agent retention, Interrupt, host Stop and owner
retirement, deadline cleanup, pending cleanup through dispatcher loss and fresh
controller connections, interruption before readiness, lost stop replies, lost
cleanup acknowledgements and ledger reopening. They also check that
cleanup cannot be falsely confirmed as unadmitted after known readiness. Automatic
cleanup is now integrated; default metadata still omits spawn support pending its
user-facing rollout. Native providers, native supervision, SSH/reboot, owner-crash
recovery and the optional explicit retention policy remain separate acceptance work.

Verification: **211 distinct tests across 38 files** passed across the regression
run and focused rerun. The initial regression passed 209/210; its remaining older
handoff fixture closed the dispatcher before cleanup confirmation. That fixture now
waits for confirmed host Stop, and all eight focused dispatcher/admission checks
passed. TypeScript for shared/daemon/CLI, scoped ESLint, formatting and diff checks
passed. Temporary process inspection confirmed no fixture children remained.
No production daemon, native desktop or real-provider session was used.
