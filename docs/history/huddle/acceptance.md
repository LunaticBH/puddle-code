# §§11–12 · phases, release gates and verification

[Back to huddle](README.md)

## 11. Phased implementation and release gates

Phases 0–4 are **in progress**; phase 5 has window integration, IDE authoring assistance and a standalone authoring kit, with provider-backed authoring acceptance unfinished. Recorded revision/source
inspection is implemented in 28.13. Phase 6
has preparatory host maintenance integration, with packaged acceptance pending.
Phase 1 currently has the private inbox/outbox, node-attempt and exact-operation
ledger plus durable
graph routing, isolated script workers, retained revisions/activation and a manual
scheduler and independent owner process/private control. Production launch/adoption
and maintenance integration are implemented; attach/ask dispatch is wired, while native provider/lifecycle continuity acceptance remains unfinished. Phase 2 has
inactive creation/opening, sidebar integration and manifest graph editing with
shared editor drafts, movable nodes and local/SSH manual lifecycle/history APIs;
active-revision details and saved-source comparison are implemented. Supporting
local/SSH hosts now use captured manifest/layout saves with shared source-tab
baselines, IndexedDB/native draft metadata, dependency conflict review and guarded
Keep mine; missing old metadata requires review. Explicit invalid-source repair
retains its narrower file guard. Application 28.12 adds recorded owner discovery and stopped-owner execution/result
history through the IDE and CLI/MCP, without restarting owners. Execution limits,
owned-agent cleanup and node concurrency now have IDE controls sharing draft,
undo and explicit Save/Apply. Application 28.17 adds unified trigger health and
accepted-backlog inspection; native/provider/platform acceptance remains pending. Application 28.13 adds recorded
activation/historical source inspection and exact saved comparisons through CLI/MCP.
The IDE now has reviewed lifecycle controls, manual input and live result inspection,
plus initial editable prompt/review templates and connection feedback settings;
phase 3 now includes resume/restart; provider-native acceptance remains. Each phase
must update
`docs/acceptance/huddle/README.md` with implemented details and evidence, rather than
leaving the only accurate description in code or marking future phases complete.

| Phase | Deliverable | Exit evidence |
| --- | --- | --- |
| 0 — Contracts and fixtures | Finalise identities, worktree binding, document/schema versions, lifecycle policy, event/port semantics, limits and compatibility plan. Add minimal manual-run and two-agent graph fixtures. | Deterministic validation accepts intended graphs and rejects ambiguous scopes, invalid ports, unsafe cycles and unsupported formats without executing modules. Document API/storage decisions. |
| 1 — Independent owner | Huddle runtime role, private operation bridge, durable inbox/outbox and revision capture, ownership/claims, daemon adoption and capability-gated admission. Start with manual trigger and fake nodes. | Owner survives daemon replacement; lost dispatch replies do not duplicate work; old agent/terminal owners still run; incompatible runtime refuses creation before side effects. Fault injection covers owner crash and storage exhaustion. |
| 2 — Session and IDE vertical slice | Third session kind, sidebar tray/rail actions, Puddle glyph, create/open/archive, graph canvas, node settings/source inspection and manual Run/result history. | Blank/template huddle saves to the declared worktree; settings and source round-trip; two views observe one owner; UI follows HUMANS in both themes, host accents and reduced motion. |
| 3 — Agent orchestration | Wrapped puddlang nodes, spawn/attach/prompt/resume, typed completion ports, structured review and bounded feedback. Restart node follows its separate impact/recovery gate. | Real coder/reviewer loop, exact native histories, two agents exchanging replies, busy-agent rejection, permission/takeover handling and cancellation. Test same and distinct worktrees. |
| 4 — Triggers and extensions | Host/Filetree/Git/Puddle trigger families, durable source cursors, project-local trigger/readout SDK and initial output adapters. | No open frontend required; duplicate/gap/missed-event policies verified; custom trigger and custom readout load through the same contracts; uncertain external delivery stays inspectable. |
| 5 — Full windows and authoring | Huddle tab transfers/docking/layouts/recovery, shared drafts/conflicts, account-selectable authoring, shipped skill/docs/templates and CLI/MCP parity. Basic in-pane tab support begins in phase 2. | Headless window flows preserve graph/draft/view identity without starting owners. Two-window/agent edit conflicts and source-loss recovery pass. Agent can create a validated custom component from shipped docs. |
| 6 — Packaged acceptance | Installation/update/removal, mixed runtime versions, native supervision, SSH, owner restart and reboot, resource/battery measurements. | Recorded platform/provider matrix, no unsupported continuity claims, and a complete acceptance document with remaining limits clearly marked. |

Do not call the feature complete at the first canvas demo. Runtime continuity,
working triggers, bounded feedback, source authoring and normal tab/window
behaviour are part of the requested feature. Marketplace distribution, public
webhooks, cross-host graphs and transparent continuation of arbitrary TypeScript
after process loss are later extensions, not prerequisites for the first release.

## 12. Code organisation and verification instructions

**Organise implementation hierarchically by responsibility.** Keep composition
files at feature roots, supporting logic beside its feature and tests in matching
subdirectories. Do not accumulate a flat directory of graph, trigger, runtime,
editor and recovery helpers, or add forwarding files just to preserve internal
paths. Reuse existing ownership, account, worktree and window services instead of
introducing parallel registries.

Proposed directory responsibilities, to refine against the code at implementation
time:

```text
packages/shared/src/
  api/huddle/                   # definitions, bindings, nodes, runs, lifecycle
  runtime/huddle/               # private owner commands, events, retained state
  desktop/windows/              # extend existing content/transfer contracts
packages/daemon/src/
  huddle/
    definitions/                # discovery, validation, snapshots, revisions
    bindings/                   # project/worktree/account/session resolution
    control/                    # authorised lifecycle and daemon projection
    components/                 # manifest registry and built-in definitions
  runtime/huddle/
    execution/                  # scheduler, ports, node workers, budgets
    triggers/                   # host/, filetree/, git/, puddle/
    readouts/                   # result/, files/, integrations/
    state/                      # inbox/outbox, checkpoints, outcomes
    recovery/                   # exact-operation reconciliation
  puddlang/                     # shared wrapper/operation seams, grouped as needed
  http/routes/execution/huddle/ # thin validated routes
packages/web/src/features/huddle/
  canvas/                       # graph composition, sockets, wires, gestures
  nodes/                        # library, settings, appearance, source actions
  documents/                    # models, revisions, drafts, conflicts
  execution/                    # inspectors, receipts, runtime health
  authoring/                    # agent-assisted editing entry points
packages/cli/src/
  huddle/                       # thin CLI/MCP command composition if needed
```

Keep session/sidebar integration under `workspace/sessions/`, tab/pane integration
under workspace and existing window groups, and provider-specific behaviour under
`daemon/src/agents/<provider>/`. Share generic watch primitives in a deliberate
common module only when both compilation and huddle need them. Keep numbered
migrations in their existing ordered directory. Update build entry points, pinned
runtime assets, archive manifests and smoke fixtures when adding executable or
worker modules; preserve existing package public entry points.

The future acceptance document must cover at least:

- Graph/source/settings round-trip, external edits, multi-file capture races,
  invalid contracts and schema migrations; no code evaluation during discovery.
- Canonical worktree variables/literals, same paths in different profiles, missing
  paths, symlink escapes, account ambiguity and unchanged permission gates.
- Start/interrupt/resume/stop/archive/unarchive, project archive, missing resources,
  exact owned-versus-attached agent cleanup and viewer-only closure.
- Duplicate trigger ids, join correlation, concurrent asks, bounded cycles,
  feedback echo suppression, malformed outputs and delivery receipts.
- Clock changes/DST, event storms, external file/Git changes, watcher recovery,
  source retention gaps, backpressure and idle CPU/wakeups with no frontend.
- Crashes before/after durable intent, after external acceptance and before outcome
  acknowledgement; no duplicate prompts/spawns/writes on reconnect or adoption.
- Daemon replacement with active scripts, huddle owner crash, machine reboot,
  service-manager and limited-host lifetimes, plus SSH disconnect/reconnect.
- Older agent/terminal runtimes beside capable huddle owners, unsupported creation,
  saved-layout compatibility, candidate daemon rejection and pinned-release retention.
- Native provider acceptance for supported modes and exact turn-completion sources;
  explicitly retain Pending cells where only fake-agent evidence exists.
- Split panes, project windows, detach/dock, dirty close review, lost transfer reply,
  renderer crash, duplicate views, named layouts and missing-source restoration.
- Keyboard/touch access, both themes, accent/custom colours, reduced motion, large
  graphs and the shared UI token checks.

Use isolated fixtures and headless window checks first. Real native window checks
change focus/fullscreen and require the user's explicit request under repository
conventions. Never launch a production daemon from an inherited coding-agent
environment. Documentation-only planning does not require starting agents,
services, triggers or interactive desktop tests.
