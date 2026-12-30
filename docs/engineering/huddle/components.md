# Huddle · Components, CLI and workspace views

[Back to CLAUDE](../../../CLAUDE.md)

Application 28.3 adds local/SSH component template publication. Keep editable agent
template assets in `shared/huddle/templates/`, publication in `daemon/huddle/templates/`
and graph insertion in the web document/inspector layer. Template publication never
changes the graph or starts an owner, and never overwrites differing user source.
Lost replies require source inspection. Prompt/review nodes declare worktree and
agent settings and use existing attach/ask; they require operation capability 2 at
activation. The inspector shares ordinary worktree-file queries for saved local
contracts; unresolved/invalid contracts must not silently fall back to stale captured
settings once the read settles. Resource choices come from existing project/worktree
queries; server activation still resolves exact bindings. See `docs/guides/huddle/README.md`.
Agent-assisted editing lives under `web/features/huddle/authoring/`: reuse ordinary
session creation, explicit current-profile account choice and exact joined worktree.
Embed its canonical `skill/puddle-huddle/SKILL.md` in the initial prompt; do not
overwrite personal skills or require graph scripted-turn capability for authoring.
Share source-dirty observation with execution controls. One creation attempt per
dialog, no automatic retry after a lost reply, and no activation on save/completion.
`cli/src/huddle/` owns list/inspect/validate, inactive create/open and matching MCP tools.
Reuse the selected puddlang connection authority; require project/id/absolute host
worktree instead of inferring the client cwd. Source validation never executes
modules or opens placements, and is not execution admission. Shared tool schemas
live in `shared/api/huddle/tools/`, split into source, execution and placement contracts.
`cli/huddle/execution/` owns runtime/lifecycle/history/readout-observation tools.
Preserve exact reviewed digests/targets/event ids in JSON requests; never refresh,
retry or fall back after failed mutations. Resume maps to rearm. Keep source scope
explicit and runtime scope bound to the immutable placement. See
`docs/guides/huddle/authoring.md`. Client-bundled schemas/types/templates/fixtures live in
`shared/huddle/authoring/`; `pudl huddle authoring [asset-path]` reads them before
opening any host connection. `huddle_authoring` serves the same client-labelled kit
over MCP without host capability claims. Never interpret asset names as filesystem
paths or write source during a kit read. Generate SDK declarations using
`scripts/build-huddle-types.mjs`; keep its drift/type-check and fake-adapter tests.
Standalone executable fixture code lives under `daemon/src/huddle/testing/`;
`scripts/build-huddle-testing.mjs` bundles the actual SDK wrappers, import loader
and mock client into the kit's `testing/` assets. Keep generation deterministic
and use `--check` after changes to its source dependencies. Execute trusted project
code only through the explicit copied runner command, never during asset reads or
Validate. It has fake fetch/agent replies and per-case process deadlines, not OS
sandboxing or graph/runtime admission. See `docs/guides/huddle/testing.md`.
Structural schemas do not replace source/graph/runtime validation. Placement tools live in
`cli/src/huddle/placement/`: verify kind/profile through the scoped huddle runtime
route before calling the ordinary session GET/archive/unarchive routes. UUID,
project/profile and definition worktree are immutable placement identity. Archive
acts on the current placement owner; unarchive never starts it. Failed mutations
require observation through `pudl huddle session`/`runtime`, never an automatic retry.
Migration 44 persists Stop consumption before sending
shutdown; repeat observation cannot send another Stop. The existing kill/archive
paths delegate to these controls and refuse unresolved owner cleanup. Keep huddle
controls in the common maintenance pause/drain. Automatic service cleanup excludes
interrupted huddles until descendant recovery is proven. A never-consumed attempt
can retire under all owner/launch claims and a durable fence; missing consumed-owner
state cannot. Application 28.0 adds huddle tabs and the initial sidebar/create/inspect UI under
`web/features/huddle/{documents,canvas}/`. Huddle refs use placement ids but never
enter terminal keep-alive, stdin, ordinary Resume or provider controls. Keep kind
selection in `sessionTabRef`, and preserve duplicate huddle views when closing one.
Desktop persistence is format 4 (migrate 2/3); require `windows.huddles` before
opening or saving huddle-containing working sets, including parked project slices.
