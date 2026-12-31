# Huddle validation, admission and recovery

[Back to SPEC](../../../../SPEC.md)

Application 28.31 adds explicit saved-source validation through the IDE's
**Validate** dialog, CLI/MCP and local/SSH `POST /definitions/:id/validate` in the
huddle namespace. Requests declare project/worktree and optional fixture paths.
Reuse inactive source capture and authority; no runtime placement, provider,
project module execution or graph activation is needed. Normal inspect/discovery
remains lightweight metadata capture. Older clients/hosts retain graph-only checks.

Daemon `huddle/validation/` strips erasable TypeScript with the worker's Node
mechanism, then uses the bundled Acorn parser to inspect syntax, literal captured
imports, default wrapper kind, literal manifest path and declared entry functions.
Named aliases, namespace imports and top-level const declarations are supported;
computed/spread wrapper metadata and nonliteral dynamic imports cannot pass this
static check. Relative imports require exact captured extensions. Readout observation
declarations must match. This checks declarations, not all TypeScript types or
arbitrary top-level mutations; workers still enforce actual contracts and values.
Source code, configuration and dependencies are never imported during validation.

Optional contract fixtures are bounded JSON files below the selected huddle root.
Each format-1 document contains named cases with node id and input, resolved
parameter, completion-output or event-emission samples. Reuse runtime validators;
samples do not run scripts or assert that code produces the sample output. The
response identifies the captured source digest and each checked fixture's byte
digest/case count, with bounded node/file/path diagnostics. Saving or validation
does not grant activation. Executable component fixture testing remains a separate
trusted-code workflow; real-provider acceptance is still required.

Application 28.30 exposes readable built-in adapter source and **Make local copy**.
The existing component installer accepts `template: "builtin"` with a pinned
`builtin: {component, version}`, publishes editable `node.json`/`run.ts` files,
and returns their local manifest reference. The IDE changes only the selected
node's source in the ordinary graph draft, retaining id, settings, appearance and
connections. Save/Apply remain explicit. Undo restores the reference but keeps
published files; failed replies require inspection before another copy.

Local trigger copies declare `hostTrigger: {component, version}` and require
runtime `hostTriggerScripts: 1` plus the source's existing capabilities. Existing
timers, filesystem/Git observation and session/native-completion feeds retain
source lifecycle, durable cursors, admission and authority. They emit the same
raw root event identity; routing queues one ordinary HuddleNode invocation per
admitted event with `inputs.event`. Its emitted values follow the local output
contract and normal graph limits. Worker budgets, cancellation, retained history
and recovery use the existing invocation machinery. No second subscription runs.

Host parameter schemas, editors, required flags and capabilities must be retained;
defaults/descriptions and adapter output contracts/code can change. Additional
parameters reach the adapter only. Trigger adapters cannot dispatch agent actions;
connect an ordinary agent/script node for those. Entirely custom sources still use
HuddleTrigger subscriptions. A Result copy is a normal HuddleReadout recording its
inputs and a delivered receipt without an external action. The same editable
adapters ship in the authoring kit under `builtins/<component-id>/`.

Application 28.29 and private runtime `admission: 1` enable queue/coalesce/drop
event admission. `execution.queue` supplies the default; optional
`execution.triggerAdmission` maps trigger node ids to `{policy, maxQueuedEvents}`.
Graph and per-source pending limits both apply. Queue retains each event. Coalesce
replaces only the latest waiting execution for the same pinned source, port,
revision and activation; the original input remains immutable in retained history.
Drop records a skipped event if that source already has pending/running work or
a queue bound is reached. Running executions and ordinary agent lifecycle are
untouched. Default behavior remains queueing.

Every root event retains an execution identity, including policy cancellations.
Cancelled records keep a private dropped/superseded disposition, a replacement
execution id for coalescence, and a public error explaining why no nodes ran.
Event, cancellation/replacement, cursor and budgets commit in one transaction;
storage/budget refusal preserves the original waiting work and cursor. Duplicate
source ids return the retained outcome without another decision. Superseded
admissions retain their daily budget consumption; dropped events consume history
capacity but no daily execution budget. These policies are separate from a timer's
missed-occurrence policy. Existing history shapes remain unchanged, and capability
checks reject new policies on older runtimes before owner launch or activation.

Application 28.23 adds integration-secret references through parameter editor
`secret` and runtime `integrationSecrets: 1`. Private `huddle-integrations.json`
in the installation home grants exact profile/project/huddle/canonical-worktree
access to logical references. Require a bounded, same-user private regular file;
ambiguous grants and unavailable references fail with redacted diagnostics.
Start/Apply checks availability; independent worker startup rereads current values.
Only references enter source/revisions/bindings. Values travel in private startup
frames and appear in a frozen context map, never environment or command arguments.
Scripts, custom triggers, live and retained readout observation share the resolver.
Existing workers retain their values until interrupted/stopped; rotation does not
recall process memory. Secret-bearing workers redact logs and error/health/refusal
messages before persistence. Trusted adapters must keep credentials out of outputs,
cursors, receipts and prompts. Host configuration is edited directly; no browser
secret-value endpoint is exposed. See `docs/guides/huddle/integrations.md`.

Application **28.16** adds local/SSH `POST
/api/huddle/:profile/sessions/:sid/auto-start` with `{target, expected, enabled}`.
`expected` is the inspected setting. Opt-in `include_auto_start=true` adds
`owner.auto_start` only for owners advertising **`autoStart: 1`**, which requires
`recovery: 1`. Private `auto-start` checks the exact generation, activation and
previous value, then changes only the retained preference. It does not arm a
stopped graph, advance generation or reset schedules/cursors. Old clients and
owners keep their previous shapes and controls.

The daemon's paginated startup pass recovers only opted-in, armed owners from a
verified earlier boot. It excludes archived placements/projects and retained Stop
requests, rechecks source/placement/storage and verifies the opt-in again under
recovery claims. Existing replacement intent prevents another launch after a lost
reply. Same-boot daemon replacement adopts surviving owners normally. The setting
belongs to the current run: Apply and Interrupt/Resume preserve it; Stop suppresses
auto-start, and a fresh Start defaults off. Agent `autoResume` configuration remains
independent. No database or ledger migration is needed. CLI/MCP gate on 28.16.

Application **28.15** adds explicit local/SSH huddle reboot recovery, `POST
/api/huddle/:profile/sessions/:sid/recover` with `{owner: {runtimeId, incarnation}}`.
Runtime inspection includes optional `recovery: {owner}` only when requested with
`include_recovery=true`; older clients keep the previous response shape. The target
is recorded evidence, not proof recovery is available. CLI/MCP gate on 28.15.

Optional owner `recovery: 1` accepts private launch `recovery` provenance: source
identity, source/current boot UUIDs, bounded ancestor identities and a SHA256 seed
digest. A verified later boot and existing retirement/state/revision claims fence
the source; its permanent retired record is preserved. Migration **51** records one
successor and ends predecessor resources atomically with replacement preparation.
The new owner verifies the pristine copied ledger before opening it and interrupts
in-flight scripts before scheduler construction. Pending roots, captured revisions,
trigger cursors, budgets and receipts survive. Historical operations retain their
original callers and are observation-only through descendants. No agent runtime
protocol or ledger format bump is needed. Application 28.16 adds explicit auto-start
as described above. Same-boot recovery and native reboot acceptance remain unfinished.
