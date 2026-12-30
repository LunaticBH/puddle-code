# §6 · project storage and authoring

[Back to huddle](README.md)

## 6. Project storage and agent-friendly authoring

Each project worktree can contain **multiple independent huddles**. Store each
one under **`.puddle/huddle/<huddle_id>/` at the selected project worktree root**.
The parent directory is a collection, not a huddle definition. Generate each
`huddle_id` from 16 cryptographically random bytes encoded as 32 lowercase hex
characters, checking for collisions before creation. The id is independent of
the editable display name and remains unchanged when the huddle is renamed.

Keep each huddle's manifest, layout, scripts, custom components, fixtures and
documentation inside its own directory. Everything needed to understand and edit
that graph is ordinary text:

```text
.puddle/huddle/
  50dbbe542e6d45da98cda2baaa212a65/   # huddle id; display name: Review loop
    huddle.json                      # identity, nodes, edges, variables, policies
    layout.json                      # shared node positions/optional groups only
    components/                      # this huddle's custom extensions
      git-report/
        component.json              # manifest and declared dependency list
        trigger.ts                  # or readout.ts, depending on category
        schemas/
          event.json
        tests/
          examples.json             # deterministic contract examples
    nodes/
      review/
        node.json                   # ports, parameter schemas and editor hints
        run.ts                      # HuddleNode-wrapped puddlang source
    fixtures/
      manual-input.json
      expected-review.json
    README.md                       # purpose, bindings and how to exercise it
  c8e6a10437bd592f80a12d9e46bc7350/   # another independent huddle
    huddle.json
    layout.json
    nodes/
    README.md
```

Discovery enumerates huddle-id directories and validates each independently.
The manifest id must match its directory name; duplicate display names are
allowed. One malformed huddle must not prevent opening others. Duplication
creates a fresh random id, directory and matching manifest id, without copying
private runtime ownership or activating the copy. Do not use human-readable names
as directory identities or introduce a project-wide singleton `huddle.json`.

`huddle.json` references bundled component versions or relative project modules;
it contains node instances and their parameters, not embedded source strings.
Use format versions, stable human-readable node/port ids, stable edge ids,
relative paths and deterministic formatting. Component versions resolve to
recorded digests on activation. Export JSON Schemas and TypeScript definitions
for editor completion and agent validation. Unknown future formats open read-only
with diagnostics; never discard unknown fields in a downgrade save.

This manifest follows the implemented format-1 document schema; its local
component and runtime still need to be supplied before it can execute:

```json
{
  "format": 1,
  "id": "50dbbe542e6d45da98cda2baaa212a65",
  "name": "Review loop",
  "variables": {
    "targetWorktree": { "schema": { "type": "string" }, "editor": "worktree", "required": true },
    "reviewAgent": { "schema": { "type": "string" }, "editor": "session", "required": true }
  },
  "nodes": [
    { "id": "run", "source": { "kind": "builtin", "component": "puddle.trigger.manual", "version": 1 }, "parameters": {} },
    {
      "id": "review",
      "source": { "kind": "local", "manifest": "./nodes/review/node.json" },
      "parameters": {
        "worktree": { "kind": "variable", "name": "targetWorktree" },
        "agent": { "kind": "variable", "name": "reviewAgent" },
        "prompt": { "kind": "literal", "value": "Inspect the requested changes and return structured feedback." }
      },
      "appearance": { "icon": "search", "colour": null }
    }
  ],
  "edges": [
    { "id": "run-review", "from": { "node": "run", "port": "event" }, "to": { "node": "review", "port": "request" } }
  ],
  "execution": { "concurrency": 1, "maxTurns": 50, "maxAgents": 8 }
}
```

Final appearance encoding must reuse existing icon/colour schemas, with null
selecting the default styling; the fragment's remaining spelling is illustrative.
Portable files may name logical accounts and worktree variables; resolved host
ids and optional machine-specific binding values stay in private installation
state. A literal worktree declaration is supported but visibly non-portable.
Account login secrets are never exported. Integration secrets use references to
private host configuration, with redacted diagnostics and explicit availability.

Keep these three storage layers distinct:

1. **Editable source:** the files above, with normal Git review, Monaco buffers,
   drafts and conflict resolution. Pan/zoom, selection and inspector state are
   per-view workspace state; they do not churn tracked graph files.
2. **Activated revision:** a privately captured, hashed bundle of manifest,
   scripts, schemas, resolved component versions and execution settings. Capture
   bounded files and verify they did not change during validation; atomically
   publish only a complete snapshot. Existing invocations retain their revision.
3. **Runtime state:** private records under Puddle home for placements/bindings,
   owner claims, trigger cursors, inbox/outbox, invocations, outcomes and artefacts.
   Never put PID files, delivery queues, credentials or live logs in the repository.

Saving edits never activates them. Show Draft versus Active revision and offer
Validate and Apply. Applying a new revision fences old subscriptions, establishes
a defined cursor hand-off and changes future admissions atomically. In-flight
executions finish against their old revision unless explicitly interrupted;
retain their components and checkpoints until safe to collect. An invalid edit,
branch checkout or removed source must not silently replace a valid active bundle.
External agent edits refresh the draft and surface conflicts, without running it.

The owner is the sole writer of its private execution ledger. The daemon remains
the sole writer of application SQLite and projects committed owner observations
into it, using cursor/acknowledgement reconciliation like existing runtimes. The
initial implementation uses a versioned owner-local SQLite ledger; do not let two
processes independently update the same execution authority.
