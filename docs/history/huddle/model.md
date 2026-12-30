# §§1–3 · workflows, scope and identity

[Back to huddle](README.md)

## 1. Product shape and first useful workflows

The right session sidebar gains a **New huddle** action in its existing creation
tray, beside New agent and New terminal. Use the existing Puddle glyph for that
action and for huddle session rows/tabs. Include the collapsed rail and project
context menus, with the same search, ordering, selection and archive behaviour.
Individual nodes may have custom colours and icons; the huddle's session-kind
identity remains the Puddle mark.

Creating a huddle selects a project and a definition worktree, then opens its IDE
with a blank graph or an explicit template. Creation saves an inactive definition;
it does not arm external triggers or send an agent prompt. Existing definitions
can be opened without creating another runtime. Start arms a saved revision;
Run supplies one manual trigger event to the active revision. For a stopped
huddle, offer an explicit Start and run action showing the revision and bindings.
This is now implemented on hosts with revision review (28.10+): the IDE validates
both inputs, starts once, confirms the active revision/variables, then sends one
manual event to that exact activation. Automatic triggers arm during Start; any
uncertain step requires inspection without retries or rollback.

Initial workflows should prove the whole model:

1. **Implement, review, revise:** manual input starts an implementer; its completed
   turn feeds a reviewer; structured feedback feeds the implementer until approval
   or a visible round limit. Agents share a selected worktree when they need to
   inspect the same uncommitted files.
2. **React to files:** a debounced change in a declared worktree feeds a script,
   then a result/readout. Outputs and huddle configuration are excluded from the
   watch by default to avoid a self-triggering loop.
3. **Review repository changes:** a new commit or tag feeds an agent with exact
   Git identities, then records a report in a declared worktree.
4. **Scheduled work:** a host schedule feeds a bounded workflow even when no
   frontend is open. Missed occurrences and timezone rules are explicit.
5. **Two agents exchanging replies:** two selected agents feed each other after
   exact turn completion, with one seed event, a shared conversation correlation
   id, a stop condition and finite budgets. No coordinator agent is required.

The user-provided node-editor images establish the interaction model: spatial
nodes, labelled sockets, visible directional connections and configurable inputs.
Mac Shortcuts supplies the approachable action-library/settings model. Translate
these ideas into Puddle's visual language; do not reproduce the references' heavy
grid, bevelled boxes, thick borders or glossy headers.

## 2. Existing foundations and concrete gaps

Implementation priority: finish working features, reusing existing checks rather
than expanding preparatory test infrastructure. Puddle's session lifecycle service
and status/turn observations already drive its UI and notifications. Huddle nodes
must call those existing controls and consume those observations; do not introduce
another agent lifecycle manager or provider-status detector. Huddle owns graph
routing, durable subscriptions/cursors and execution policy. Resume/restart nodes
should extend the existing operation bridge to the ordinary session controls.

| Area | Existing code to reuse | Required extension |
| --- | --- | --- |
| Session identity | `shared/src/api/agents/sessions.ts`, daemon `db/stores/sessions.ts`, `db/stores/huddle/placements.ts` and `sessions/` | Migration 43 and application 27.0 add huddle placement identity without an account, native conversation or PTY. Inactive creation/opening is exposed in application 27.1; application 28.2 adds manual lifecycle/history APIs. The IDE now exposes these controls. A kind-aware audit corrected CLI labels, tab tooltips and unavailable-project draft recovery. Missing-placement draft recovery and close review are now implemented too; remaining integration checks are still open. |
| Sidebar and actions | Web `features/workspace/sessions/SessionSidebar.tsx`, `sidebar/`, `SessionActions.tsx`, `lifecycle.ts`, `session-selection.ts` | Add creation, glyph, opening and lifecycle policy to expanded/collapsed presentations and bulk actions. Current callbacks and rows assume ordinary sessions. |
| Puddlang | Daemon `puddlang/service.ts`, `operations.ts`, `runner.ts`, `runtime-api.ts`, `outcomes/`; shared `api/agents/puddlang*.ts` | Reuse provider-neutral spawn/attach/ask/stop and exact turn handling. Current programmes are daemon-owned child processes and become interrupted on daemon replacement. No graph, durable scheduler or plug-in API exists. |
| Independent ownership | Daemon `runtime/ownership/`, `transport/`, `lifecycle/`, `resources/`, `controller/`, `execution/turns.ts`; shared `runtime/` | Add a huddle owner role with retained graph state and triggers. Existing terminal snapshots, native-conversation segments and agent launch seeds cannot stand in for a huddle. |
| Compatibility and maintenance | Shared `node/installation/capabilities.ts`; daemon `host/`, `updates/preflight/`, `updates/verification/` | Advertise huddle support in installed and live runtime metadata; include huddle owners in adoption, update checkpoints, resource accounting and removal. |
| Files and Git | Daemon `worktrees/`; `compilation/dependency-observer.ts` and `dependency-watcher.ts` | Reuse canonical directory resolution, Git mutexes and bounded observation techniques. Compilation's daemon-owned watcher is not a durable trigger service and should not own huddle subscriptions. |
| Tabs and windows | Shared `api/workspace/ui-state.ts`, `desktop/windows/`; web `workspace/layout/`, `panes/`, `tabs/`, `windows/`; desktop `src/windows/` | `TabRef` currently supports editor and terminal variants. Add huddle content through layout, persistence, drag, transfer, docking, restoration and recovery. |
| Visual controls | Web `components/puddle-glyph.tsx`, `colour-picker.tsx`, `ui/control-tray.tsx`, `ui/`; `features/profile/profile-icons.ts` and settings `profile-appearance.tsx` | Reuse the glyph, palette, curated icon catalogue and existing picker behaviour. Extract a shared icon chooser if needed; do not duplicate profile settings or introduce a second palette. |
| Agent authoring | Existing managed accounts, Monaco buffers/drafts/conflicts, puddlang CLI/MCP | Add huddle docs, templates, validation and explicit authoring assistance. Automatic delegated MCP and shared descendant budgets are not implemented today. |

Paths in this table are relative to `packages/` unless a package is named.
Live puddlang acceptance remains pending for all four providers in both modes.
Huddle release evidence must include real selected providers; fake-agent tests do
not establish exact native turn completion, permissions or SSH continuity.

## 3. Identity, scope and session lifecycle

Keep these identities separate:

| Identity | Meaning |
| --- | --- |
| Definition id | Random hex huddle id, stable across renames, identifying `.puddle/huddle/<huddle_id>/` within the selected worktree. |
| Revision digest | Immutable snapshot of the graph, contracts, scripts and component versions admitted for execution. |
| Session/placement id | A huddle installed in one host/profile/project and canonical definition worktree. It participates in normal session navigation and archiving. |
| Runtime id and incarnation | The independent live owner of that placement's graph, triggers and journal. |
| Execution id | One root trigger event and its bounded causal chain through the graph. |
| Invocation/operation id | One node activation or exact external operation within that execution. |

A definition can be copied between worktrees/hosts without copying live ownership.
The installation key includes host, profile, project, canonical definition
worktree and definition id; a copied huddle id alone never adopts another runtime.
Opening the same installed huddle twice creates two views of one placement.
Creating an independent duplicate is explicit and produces a new definition id.

Use the existing sessions table for the third placement kind, with related huddle
tables for definition binding, selected revision and lifecycle intent. Huddles
have no placement-level agent account or native conversation; individual nodes
select their own accounts and managed agents. Keep branch ownership explicit:
installing a huddle into an existing worktree does not acquire permission to
delete that worktree or branch.

Every file, Git or session operation declares a worktree, either a literal
selector or a typed variable. The definition worktree is a visible binding that
nodes can reference, not an invisible cwd fallback. Resolve bindings against the
chosen host/profile's registered project/worktrees; store canonical paths and
resolved identities with each invocation. Reject ambiguous or missing targets.
Selecting an existing agent also checks that its actual project/worktree agrees
with the declared binding. Recheck its runtime, placement and native conversation
before dispatch. A huddle may address several explicitly declared worktrees in
its profile; cross-profile/host orchestration is deferred.

| Action | Proposed behaviour |
| --- | --- |
| Create/open | Save or inspect a stopped definition; no execution side effects. |
| Start | Validate and activate one saved revision and binding set; start/adopt its owner and arm enabled triggers once. |
| Run | Admit one manual event with explicit input and an idempotency key; show execution acceptance separately from completion. |
| Interrupt | Suspend new dispatch and trigger admission, cancel exact active node work, and retain an interrupted huddle for inspection. Attached agents remain available; uncertain cancellation stays visible. |
| Resume/start after interruption | Explicitly re-arm future events and reconcile existing outcomes. Never replay interrupted script bodies or uncertain prompts. |
| Stop | Disarm triggers, fence queued work, settle/cancel active invocations, and shut down the huddle owner. Apply the declared owned-agent cleanup policy; retain files/history. |
| Archive | Complete the stop policy, then hide the placement through normal archive controls. Preserve the definition, graph history and worktree. Unarchive returns stopped. |
| Close tab/window | Detach a viewer only. The huddle and its triggers keep running. |

Project archive/removal and worktree pruning must include huddle owners, watchers,
pending launches and unresolved operations. A missing definition/worktree blocks
new work but must not hide Stop or prevent inspection of retained history.
An archive cannot claim completion while owner shutdown remains uncertain.

Default cleanup follows puddlang: completed executions retain their agents for
inspection; explicit interruption, cancellation, deadline expiry or huddle Stop
stops exact huddle-owned agents and interrupts only the huddle's pending asks on
attached agents. A separate explicit retention policy may leave owned agents
running. Never stop a replacement runtime later resumed in the same placement.
Stop/Interrupt mark queued executions cancelled rather than leaving them ready
to run on the next Start. Keep their events/history for inspection; re-running
cancelled input is a new explicit execution with a new identity.

Reuse coarse session statuses for navigation where their meaning fits; publish a
separate huddle projection for armed/idle, executing, blocked, stopping and trigger
health. An armed idle huddle is live, not exited. An unavailable observation is
not proof of stopped work. Lifecycle eligibility belongs in a shared kind-aware
policy used by menus, tabs, bulk actions and future mobile controls.
