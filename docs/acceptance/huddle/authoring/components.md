# Trigger inputs, session links, components and schedules

[Back to huddle](../README.md)

## Implemented: original trigger-input inspection

Application 28.33 adds `history/input`, CLI `trigger-input` and MCP
`huddle_trigger_input` for an exact owner/execution. The existing retained snapshot
reader reads the execution and its inbox event together, checking execution id,
revision, placement scope and current/launch-verified ancestor runtime. Recovery
keeps original event identities; it does not rewrite them to the replacement.
The projection excludes private scope, cursors, causation and native references.
The existing review queue bounds reads and rechecks authority. No owner IPC,
source capture, migration, recovery action or trigger evaluation is introduced.

History's **Trigger input** action reads on expansion and shows original event id,
source/port, timestamps and bounded data. It does not poll; an error has explicit
Refresh input. Both connected and stopped-owner history use the same recorded
read. Old hosts omit the action and CLI/MCP gate requests before dispatch.

Thirty-four focused existing history/CLI checks pass after extending them with
input inspection: the same original value is available with a live owner and after
Stop/source removal, wrong execution/incarnation and remote access are rejected,
and reads leave retained files unchanged without owner inspection/relaunch. CLI
checks cover feature gating and reply identity. The headless retained-history flow
displays original data/event identity while preserving its no-mutation assertions.
Shared/daemon/CLI builds, web type checking, scoped lint/formatting, generated-kit
drift and semantic token checks pass. Recovery-ancestry handling is implemented;
full recovered-owner input inspection remains part of native recovery acceptance.

## Implemented: recorded agent-session links

Application 28.32 adds `include_agent: true` to live and retained history requests.
The shared public projection returns only session/project/worktree and optional
runtime identity from validated ask targets, completed spawn/lifecycle receipts
or declared resume/restart targets. Unknown spawn outcomes and arbitrary
readout/node data never produce links. Private native/account fields and prompts
remain excluded. Omitting the flag retains the previous response shape; clients
gate it on supporting hosts, and the daemon strips it before owner/ledger reads.

The IDE's Operations view uses ordinary session routes, closes the history dialog
when opening a session and displays recorded worktree/runtime details. Live and
stopped-owner history share the component. It does not reconnect a runtime,
reconcile an operation, resume a session or assert that the current conversation
matches the recorded one. This closes the explicit agent/session-link gap found
in the phase-2/5 integration audit. Other audit and native-provider gates remain.

The focused history checks verify opt-in projection, ask/lifecycle/spawn identities,
omission of private targets and forged result shapes, live/retained route handling
and older-host CLI refusal. The existing headless retained-history flow verifies
the exact session URL, recorded worktree/runtime details and continued absence of
execution/observation mutations. Light/dark views retain the shared dialog and
semantic styling. Shared/daemon/CLI builds, web types and token checks pass.

## Implemented: standalone executable component fixtures

The client-bundled kit supplies `testing/{run,worker,sdk}.mjs`, generated shared
chunks, a pinned zod development dependency and `fixtures/executable.json`.
`daemon/src/huddle/testing/` owns the command, case format and mocks;
`scripts/build-huddle-testing.mjs` bundles the actual wrapper implementations,
captured-import loader, source capture and puddlang client. `--check` rejects
stale assets. No application, database or runtime protocol change is introduced.
Asset reads remain inert. The explicit copied runner needs Node 22.15+, a local
worktree/definition and fixture path, but no daemon, account or placement.

Cases receive contract defaults plus explicit parameters/bindings/fake secrets,
with explicit absolute worktrees for file/Git/session capabilities. A fresh child
executes each selected component against ordered fake fetch/agent replies and
acknowledged trigger callbacks. Expectations compare outputs, emissions, readout
results, health/checkpoints and/or expected failures. Unexpected or unconsumed
mock calls fail even if caught. Trigger subscriptions close after observation;
cancellation is explicit. Each child has bounded heap/output and a deadline.
This is trusted code, not an OS sandbox: built-ins retain OS access and arbitrary
spawned descendants are not contained. Graph/resource admission and native agent
completion remain the existing runtime's responsibility, not a second fixture
implementation. See [the usage guide](../../../guides/huddle/testing.md).

Eleven focused checks pass across the portable runner, existing authoring templates
and CLI/MCP kit access. The runner check extracts the actual shipped bundle and
executes its four examples, rejects a caught unexpected fetch, verifies environment
separation, exercises attach/ask through the actual client and terminates a live
overdue child. Generation drift, shared/daemon/CLI builds, web type checking, scoped
lint and formatting checks pass. Real-provider authoring and runtime/platform
acceptance remain pending.

## Implemented: static module and contract-fixture validation

Application 28.31 adds explicit source checking through the existing authoring
service and registered worktree scope. `huddle/validation/modules.ts` uses Node's
type stripper and Acorn without evaluating source. It checks supported module
syntax, literal imports within each declared closure, wrapper kind/contract path
and required methods, including readout observation parity. Default exports may
use imported aliases/namespaces and statically resolvable const declarations.
Dynamic wrapper metadata and nonliteral imports are reported as unverified errors;
this is not full TypeScript checking or proof about arbitrary top-level mutations.

Optional format-1 fixture JSON files contain node input/parameter/output/emission
samples. They reuse actual runtime value validators, never run scripts or contact
providers, and report their own byte digests beside the captured source revision.
Paths use the existing bounded regular-file reader; authority is rechecked after
asynchronous reads. CLI/MCP and IDE share the new endpoint; old hosts retain the
previous graph-only behavior and refuse fixture requests. The authoring kit adds
the fixture schema and an example for the manual transform graph.

Fifty focused checks pass across validation, the existing authoring service and
kit, and CLI source/authoring suites. They cover shipped adapter declarations, syntax/import/contract failures,
fixture values, real API/CLI scope and compatibility, and top-level side-effect
nonexecution without sessions/runtime bindings. This caught extensionless imports
in the shipped feed/report templates; both now name their captured `http.ts` file.
The headless editor check exercises report presentation and older-host gating. Executable
component fixtures are covered by the separate runner above; real authoring agents
and platform acceptance remain open.

## Implemented: built-in source and local copies

Application 28.30 exposes **View built-in source** and **Make local copy** for core
triggers and Result. Shared `huddle/templates/builtins.ts` generates editable source
for both the existing installer and authoring-kit `builtins/<component-id>/` assets.
The inspector replaces only the selected node's source in the shared graph draft,
preserving settings, identity, appearance and connections. Save and Apply remain
explicit; Undo restores the reference and leaves published files intact. The
installer never overwrites paths or retries uncertain publication.

Local trigger manifests pin `hostTrigger: {component, version}` and require
runtime `hostTriggerScripts: 1` plus the source's existing capability. Host parameter
schemas/editors/required flags and capabilities are retained; added settings remain
adapter-only. Existing timer, Filetree, Git, session and native-completion machinery
owns observation, cursors, authority and admission. It does not open a second custom
subscription. Health inspection observes the original source records.

Routing validates the original source event, then queues a normal HuddleNode
invocation with `inputs.event`. Adapter output uses its own declared ports and
normal routing, worker limits, cancellation and retained history. Trigger adapters
cannot dispatch agent actions; ordinary script/agent nodes handle those downstream.
Result copies use the existing HuddleReadout worker and retain delivered receipts.

The existing worker/authoring checks exercise installed Run/Interval/Result copies,
edited event transformation, real isolated worker routing, host interval admission,
source health, capability refusal and absence of duplicate custom subscriptions.
The kit's standalone TypeScript check includes every generated built-in adapter.
The existing editing browser check covers readable source, copy/save/undo/redo,
preserved node settings/connections, source opening and older-host gating without
execution requests. Native providers, platform recovery and packaged-version
continuity remain separate acceptance requirements.

## Implemented: per-trigger admission policies

Application 28.29 and runtime `admission: 1` enable graph-default queue/coalesce/drop
and optional `execution.triggerAdmission[node]` overrides with finite source limits.
All trigger families already call `HuddleExecutions.accept`; the new policy lives
in that common transaction, with SQL inspection under `state/admission.ts`.
Coalesce cancels only the latest pending input with the same source, port, revision
and activation. Drop creates a cancelled root when that source is pending/running
or a queue is full. Running work and existing agent lifecycle are untouched.

Each original event and execution identity stays retained, including a private
disposition and a public cancellation reason. Coalescence records the replacement
id without editing the original input. Deduplication returns the retained outcome
after reopen, and cursor progress commits with the policy decision. Storage or
budget refusal rolls back the replacement and cursor. Superseded admissions keep
their daily-budget cost; dropped roots use history capacity but no daily execution
budget. Public history continues to use its existing cancelled/error shape.

The graph settings expose the default and each trigger inspector exposes an override
and source queue bound. They share ordinary drafts, Save/Undo and activation; node
deletion removes its override. Graph validation rejects overrides for non-triggers.
Old hosts gate the editor controls, and old runtimes reject new settings before
launch/Apply and independent activation. Old queue-only definitions and owners remain
supported. Timer missed-occurrence policies remain independent.

Verification uses the existing inbox, execution-binding and graph-edit suites,
covering durable coalescence/drop, duplicates/reopen, running-work preservation,
port/revision/activation separation, bounds, capacity rollback, capability gates
and override removal. The existing editing browser fixture passes in modern and
older-host modes, including settings, source save/undo and no execution requests.
This does not replace native crash/reboot, real-provider or packaged acceptance.

## Implemented: monthly/yearly recurrence

Application 28.28 adds **Monthly / yearly** to the node catalogue, with generated
month/day/timezone/time settings. `calendar: 2` enables the new version-1 built-in
`puddle.trigger.calendar-date`; calendar-1 components remain byte-for-byte unchanged.
Updated capability/adoption checks accept calendar-1 owners and reject new sources
on calendar-1 runtimes, including independent owner admission. Older host catalogues
omit the new node.

The runtime reuses `triggers/calendar/`, `state/schedules.ts` and the single owner
timer. Selected months and a day-of-month skip missing dates; impossible selections
are rejected. A bounded search over at most 109 month slots handles February 29
across non-leap centuries without a daily multiyear scan. Monthly/yearly observation
has a nine-year bound; daily/weekday calendars retain 366 days. Timezone/DST rules,
coalesce/skip/catch-up, atomic source cursor/event admission, Resume and retained
source identity use the existing machinery. Trigger inspection counts this source's
coalesced/skipped occurrences too. Ordinary runtime and database versions are unchanged.

Verification: 19 checks in the existing shared capability, calendar occurrence and
schedule-ledger suites pass. Added cases cover skipped month dates, monthly catch-up,
the 2096–2104 leap-day gap, monthly DST gaps, invalid settings, capability/adoption
gates and retained event/cursor identity after reopen/Resume. The existing calendar
browser fixture also covers monthly/yearly settings and old-host catalogue gating.
These checks do not establish native sleep/reboot or packaged mixed-version acceptance.
