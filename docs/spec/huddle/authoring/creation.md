# Huddle placements, creation and previews

[Back to SPEC](../../../../SPEC.md)

Format-1 huddle document contracts and graph/binding validation live in
`shared/api/huddle/` and `shared/huddle/validation/`. Each project worktree may
contain multiple `.puddle/huddle/<32-lowercase-hex-id>/` definitions. Their ids
match directory names; display names are independent. Nodes reference a pinned
builtin component or a local JSON manifest with an entry point and explicit
dependencies. Bindings distinguish literals from named variables. File/Git/session
operations require an explicit worktree binding. Typed feedback edges permit
bounded two-agent cycles; removing those edges must leave an acyclic graph.

Missing huddle placements in otherwise available projects expose retained graph
and layout text through the same local recovery/download UI. Graph tab controls
resolve source paths from the placement when available and retained buffers when
it is absent. Tab-button, keyboard and window close requests use the existing
review policy; even an empty missing-placement tab registers a close handler.
No host file or runtime mutation is required for recovery.

When a native window's project is unavailable, huddle tabs still expose retained
manifest/layout drafts through the existing local recovery/download surface.
Register their grouped close review with the ordinary window close coordinator;
keep/cancel preserves the drafts, and discard respects other logical views.
Recovery requires neither the project row nor a huddle owner and does not recreate
host files. CLI status and tab tooltips identify these placements as huddles.

For stopped huddles with a saved manual trigger, **Start and run** reviews the
saved revision, worktree, variables and one manual input together. Supporting
clients compose existing Start, revision review and Run requests (host 28.10+),
keeping one mutation pending throughout. Validate both inputs before Start and
verify its exact target, active revision and variables before sending the event.
Run remains conditional on the same owner generation/activation. Lost replies,
connection changes or competing controls require inspection, with no replay or
automatic rollback; Start may have armed automatic triggers even when manual
input was not sent. Separate Start and Run controls remain available.

Prompt settings offer an on-demand local preview using sample JSON. The IDE and
shipped agent/Format text sources share the standard `{{input}}` /
`{{input.field}}` formatter, with missing-field and 128 KiB UTF-8 output errors.
Substitutions do not evaluate code or recursively expand inserted text. Variable
templates use an explicitly labelled default or a user-entered sample; private
host bindings are never fetched for preview. Samples are not persisted or sent.
Custom script formatters remain editable and may differ from this standard preview.
No protocol change is required.

The node inspector also previews resolved settings from the current graph draft
and local sample variables, sharing Start/Apply's parameter resolver. Missing or
invalid variables and parameter values are shown before execution. Samples are
not saved or used as Start input. Worktree/account/session values in this preview
are requested selectors; host activation still resolves and admits the actual
resources. Active revision shows the captured runtime bindings.

Application 28.27 adds optional `template: "manual" | "review-loop"` to inactive
huddle creation. Omission creates the existing blank graph. Shared data-only starter
builders under `shared/huddle/templates/graphs/` compose the existing editable node
catalogue, layout, README and input fixture; the daemon publishes them before the
manifest and stopped placement. New huddle, CLI/MCP and authoring kit share those
files. Manual flow wires Run → Transform → Result. Two-agent review wires Run →
Coder → Reviewer with five-round feedback while `complete` is false; Condition
forwards only approval to Result. It has a ten-turn bound, single execution and
explicit canonical worktree parameters. Agent parameters are intentionally unset:
the user must choose sessions before validation/Start can succeed. No implicit
account/session selection, agent spawn or activation occurs during creation.
Application 28.26 adds explicit same-worktree duplication through local/SSH
`POST /api/huddle/:profile/definitions/:id/duplicate`, New huddle's source selector,
`pudl huddle duplicate` and `huddle_duplicate`. Require a name and reviewed saved
`expected_digest`, a registered canonical worktree, current profile authority,
storage admission and a capable selected runtime. Allocate a fresh random 32-hex
id with exclusive directory creation and bounded collision retries. Copy all bounded
ordinary UTF-8 source files (including unreferenced components, docs and fixtures),
empty directories and layout; reject links, non-regular files and unstable capture.
Limits are 128 files, 256 entries, 256 KiB/file and 4 MiB total. Preserve source text
except the rewritten manifest id/name. Literal resource bindings remain unchanged;
private run state, installation bindings and secret grants are never copied.
Create one stopped placement without starting or changing either owner. Publish the
new manifest last; failed publication/placement leaves discoverable files for
inspection and explicit opening. Lost replies are not retried automatically.
