# §§4–5 · nodes, execution, triggers and readouts

[Back to huddle](README.md)

## 4. Nodes, ports and execution semantics

There are three node categories:

- **Trigger:** a versioned external event source with settings and typed output
  ports. It runs while the huddle is armed and feeds puddlang invocations.
- **Script:** a puddlang programme wrapped in `HuddleNode`, with declared input
  ports, output ports, parameters and resource/operation requirements.
- **Readout:** a versioned consumer of output, such as a result inspector, file
  writer, selected-session prompt or external integration. It reports delivery
  separately from the upstream node's success and may expose a typed receipt.

Ports carry bounded JSON values, typed resource references or managed artefact
references. A wire maps one named output to one named input. It carries data and
causality, not JavaScript objects, live handles or secret credentials. Readout
here includes downstream actions as well as presentation. Script-to-script wires
need no otherwise-empty readout node.

Use declarative JSON Schema contracts for portable metadata and runtime validation;
shared Zod schemas validate the graph/envelopes. Start with a documented subset
that supports objects, primitives, arrays, enums and explicit nullable values.
Only claim static compatibility when it can be proved; validate every resolved
input and every output at runtime. Invalid structured output never means approval.
Unknown schema keywords or component versions produce actionable diagnostics.

`HuddleNode` provides the execution wrapper, cancellation signal, immutable
parameters/input, scoped puddlang operations and validated output emission. The
following illustrates a module; `puddlang/huddle` is available inside captured
script workers, with application lifecycle and authoring integration implemented:

```ts
import { HuddleNode } from 'puddlang/huddle';
import { z } from 'zod';

export default HuddleNode({
  contract: './node.json',
  async run({ inputs, parameters, bindings, puddlang, signal }) {
    const agent = await puddlang.attach(bindings.agent);
    signal.throwIfAborted();
    const reply = await agent.ask({
      prompt: parameters.prompt,
      input: inputs.request,
      schema: z.object({ complete: z.boolean(), feedback: z.string() }),
    });
    return { completed: { reply } };
  },
});
```

This example's `node.json` declares an agent parameter, an explicit worktree
parameter, a prompt parameter, a `request` input and a `completed` output. The
wrapper resolves the selected agent into `bindings.agent` only after matching
its placement to the declared worktree. It validates values and manages exact
operation identities; this sketch does not define a second agent implementation.
Metadata is inspectable without evaluating module top-level code. A build/validate
step checks module/contract agreement. Application 28.31 implements that explicit
saved-source check with static syntax/import/wrapper diagnostics; workers still
validate the evaluated declaration. It does not execute top-level source or
replace full TypeScript checking. Ordinary Zod-based puddlang scripts can use
an explicit wrapper; revise puddlang where necessary and document the resulting
`pudl run` semantics.

Parameters describe titles, help, types, defaults, requiredness and editor hints:
account, agent type, mode, project, worktree, session, prompt template, duration,
enum and ordinary JSON fields. Resource pickers reuse Puddle's account/location
rules. Show effective defaults in fields. Binding references are tagged values
such as `{ "kind": "variable", "name": "targetWorktree" }`, not strings evaluated
as code. Literal bindings use `{ "kind": "literal", "value": ... }` so objects
cannot be confused with references.
Prompt interpolation supports named data references with a preview and missing
value errors; it must not use `eval` or interpolate through a shell. The node
inspector now previews standard `{{input}}` / `{{input.field}}` substitutions
against local sample JSON, sharing source with shipped agent and Format text
formatters. It reports missing values and UTF-8 size errors, labels variable
defaults and never executes custom scripts or sends sample data.

Graph execution rules must be explicit before building the canvas:

1. Each trigger event starts one execution with a correlation id, revision and
   resolved bindings. Nodes consume immutable values from that execution.
2. Default activation requires every required input for the same correlation id.
   Literal settings do not trigger execution. An explicit merge node handles
   alternative sources; a join node handles branches. Never combine unrelated
   events just because each input has a latest value.
3. Outputs become routable only after validation and a durable completion record.
   Fan-out shares the same causal identity; fan-in uses declared matching rules.
   Turn-completed output can be emitted before a larger node finishes only through
   an explicit durable event port, with its own stable emission sequence.
4. Default graph concurrency is one execution; default node concurrency is one.
   Queue/coalesce/drop policies are visible per trigger, with finite queue limits.
   An agent still rejects concurrent asks. Do not silently interrupt a busy agent.
   Application 28.29/runtime admission-1 implement graph defaults and per-trigger
   overrides. Coalesce supersedes only waiting input from the same source, port,
   revision and activation; Drop records skipped events for busy sources/full
   queues. History and source cursor progress remain durable and running work
   continues unchanged. Timer missed-occurrence policies remain separate.
5. Errors stop dependent nodes and appear in the execution inspector. Recovery
   paths require an explicit error port/policy; ordinary success wires receive no
   fabricated result. Retry defaults to off for operations with side effects.
6. Cycles require an explicit feedback boundary with a next-iteration token,
   finite round/turn/lifetime limits and an exit condition. Reject unbounded
   immediate cycles. Shared root budgets cover both directions and all fan-out.

Implemented routing semantics: a completion carries its input activation through
fan-out; an explicit event emission creates a new activation shared by its fan-out.
Ordinary joins match execution and activation, never latest values. An explicitly
`scope: "execution"` input retains one immutable delivery for that execution/node/port.
It supplies waiting and later activations, including feedback rounds, but never
starts an activation by itself. A competing delivery fails instead of replacing
that value. Such ports must be required, use `all` activation and accompany a
normal required input; feedback cannot target them. Optional runtime
`executionInputs: 1` gates this contract. Required inputs gate
admission; optional values arriving later cannot revise the admitted invocation.
Explicit `any` alternatives each create a separate activation and validate only
their supplied inputs. A feedback edge creates a new activation; distinct feedback
edges remain separate. The initial pass counts as round one, and feedback
boundaries increment the causal path's round count without resetting it at another
edge. A still-true continuation condition at the limit is a limit outcome, not
successful completion. The owner scheduler must persist and expose that outcome.

Start from puddlang's existing per-execution defaults (50 asks, eight cumulative
agent spawns and one hour), with a five-round default for the review template.
An armed schedule can live longer than an execution; it needs separate daily
admission/spawn limits, queue/storage limits and visible exhaustion behaviour.
Define concrete caps in shared schemas before enablement. Nested CLI invocations
currently create independent runs; do not claim their spending is covered by a
huddle budget until delegated execution is implemented. Built-in nodes must use
the scoped wrapper rather than escape through a nested CLI.

### Two agents talking to each other

The simplest template wires **Run → Prompt A → Prompt B → bounded feedback to
Prompt A**. Prompt nodes attach to selected agents or use handles produced by
explicit Spawn nodes. Their `completed` output comes from the exact `ask` result.
The reviewer emits `{ complete, feedback }`; approval exits to a readout and
feedback advances the iteration. Five rounds without approval is a distinct
limit outcome, not success. Same-worktree agents take turns; different worktrees
need an explicit patch/commit transfer before review can inspect changes.

Also support a **Puddle turn completed** trigger for selected existing agents,
including turns started outside the huddle. It must use retained native turn
identity, not a status change to `waiting_input` or terminal silence. Carry
originating huddle/execution/operation ids where available; suppress feedback
echoes by default. A workflow explicitly opts into a bounded feedback route.
Do not feed both an ask result and the matching completion trigger into the same
next invocation. Human steering/native conversation switches retain puddlang's
takeover rules; they are never attributed to the previous automated ask.

## 5. Extensible trigger and readout contracts

Build this as a provider-neutral puddlang extension surface used by huddles, not
a collection of hard-coded React nodes. Built-ins and project-local extensions
use the same versioned contracts and conformance tests.

| Contract | Required responsibilities |
| --- | --- |
| Component manifest | Stable namespaced id, version, category, contract version, input/output/parameter schemas, icon/colour defaults, entry point and declared capabilities. |
| Trigger adapter | Open a subscription from captured settings and a persisted cursor; emit stable event ids and typed payloads; report ready/degraded/gap states; checkpoint and dispose all resources. |
| Trigger acknowledgement | Advance a cursor only after durable inbox admission. Reconnection deduplicates stable ids. An explicit gap cannot be reported as successful catch-up. |
| Readout adapter | Accept an immutable delivery envelope and idempotency key; return delivered/failed/unknown with a bounded receipt; declare cancellation and reconciliation support. |
| Readout observation | Query an uncertain delivery where the destination supports it. Retry only under a declared safe policy; no universal exactly-once external-delivery promise. |
| Host context | Provide scoped resource resolution, abort signals, bounded logging, checkpoint access and approved integration-secret references. No application token or host master credential enters graph files. |

The common event envelope includes contract version, source/component id, stable
event id, observed/occurred timestamps, host/profile/project scope, applicable
worktree/session/runtime/turn identity, correlation/causation ids and typed data.
The delivery envelope also binds graph revision, node, all named input ports and invocation.
Define payload/count/time bounds and cursor expiry behaviour in the contracts.

Custom trigger/readout source lives in the project and executes on its host in
supervised workers, never inside the renderer or daemon event loop. Inspecting a
graph or opening its settings does not execute extensions. Activation pins exact
source and manifests, and requires an explicit decision to run trusted project
code. Puddlang and these extensions have the OS user's authority: capability
declarations help validation and operator review, but are not a security sandbox.
Keep one component's failure, runaway logging or blocked I/O from freezing the
owner or other subscriptions; bound worker resources and startup/shutdown waits.

First support project-local components plus bundled built-ins. Resolve an explicit
local dependency list into an immutable bundle; reject paths outside the allowed
definition/component roots and unexpected symlink escapes. Captured huddle workers
now load these declared closures and the pinned HuddleNode/puddlang/zod helpers;
the ordinary `pudl run` entry point still supports only one source file. No
automatic npm installation, package marketplace or inbound public
webhook listener is required for the first release. Those can extend the same
contracts later. Missing components remain visible as unresolved nodes.

### Initial catalogue

| Family | Initial nodes and settings | Required semantics |
| --- | --- | --- |
| Host triggers | Interval, one-off date/time, recurring calendar schedule; timezone and missed-event policy | Persist scheduled occurrence identity. Define DST/repeated-hour behaviour. Default to coalescing missed occurrences into one labelled event, with explicit skip or bounded catch-up options. No tight idle polling. |
| Filetree triggers | Create/change/remove under a selected worktree, glob filters and debounce | Watch atomic saves/renames and external changes; exclude `.git`, huddle definitions and declared output paths by default. Reconcile a bounded snapshot after gaps; report net changes, not fictional intermediate events. |
| Git triggers | Commit/ref change and tag creation/deletion in a declared repository/worktree | Observe Git written by any tool. Retain old/new OIDs and ref names, handle force updates and worktree HEAD changes, and deduplicate common-directory events across linked worktrees. |
| Puddle triggers | Manual Run, selected agent/session start/stop/archive, status transition, exact turn completion | Filter by stable scope and resource selectors. Distinguish observed state from exact completion; surface event-retention gaps. |
| Agent lifecycle scripts | Spawn agent with account/provider/mode/project/worktree/prompt; attach and prompt selected agent; resume stopped agent; inspect and restart selected runtime | Reuse account gates, exact handles and runtime controls. Resume, prompt and restart are separate operations with explicit impact; never restart on a generic prompt failure. |
| Flow scripts | Map/format data, structured condition, merge/join, bounded feedback | Implement through normal wrapped scripts and declared contracts, keeping routing inspectable. |
| Readouts | Result/history, write a report to a declared worktree/path, feed a selected agent, invoke a custom downstream adapter | Preserve completion/delivery distinction; file writes use conflict-aware policy and external actions use durable delivery records. |

Restart nodes require a separate design check against `sessions/runtime/`:
snapshot the exact owner, selected release, affected terminals and restart impact,
then use an explicit policy/approval appropriate to that invocation. Changed
targets or uncertain replies block further action. A generic trigger is not
permission to stop an unrelated or replacement runtime. Initial lifecycle nodes
can ship spawn/attach/prompt/resume before this restart gate is complete.
Implemented policy: an activated component with `lifecycle: "restart"` authorises
replacement of its captured runtime, including its terminals, using the installed
runtime selection. The ordinary inspection/restart service captures and rechecks
its impact fingerprint; the host operation retains that review before dispatch.
It never follows a replacement runtime or retries an uncertain action.
