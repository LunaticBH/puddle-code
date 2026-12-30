# Huddle revisions, lifecycle and agent control

[Back to SPEC](../../../../SPEC.md)

Application 28.10 adds exact active revision/source/binding inspection and
saved-source comparison through `POST .../revision` and `POST .../diff` under the
existing local/SSH huddle session scope. Input contains the reviewed owner target;
diff also binds the saved digest. Optional entry selection returns one exact file
or canonical resolved contract; the overview returns change categories, hashes
and byte counts. `huddle/execution/review/` compares data without loading modules.
`runtime/huddle/state/readers/` checks ledger-1 identity/control/activation through
a bounded read-only SQLite transaction; retained-source reads create no directories
or records. One controller review workspace and eight queued/in-progress requests
bound capture concurrency. The existing repository lock surrounds saved capture,
and final owner/authority checks reject lifecycle changes while reading. A missing
project definition still permits retained source inspection on a connected owner.
No runtime/ledger capability or version change is needed.
The IDE's Active revision dialogue shows retained source and resolved bindings.
Apply review includes saved-versus-active files/contracts on supporting hosts and
seeds variables from the actual activation. It retains the reviewed target/digest
through submission. Shared read-only Monaco diff composition under
`web/features/diff/ReadOnlyDiff.tsx` serves history and huddle review, with private
models per mounted viewer and explicit detach/disposal. Old hosts keep their
existing Apply flow. CLI/MCP expose the same revision/diff observations; no read
can save source, arm triggers, replace a failed target or publish a revision.
Huddle views can move through panes, project layouts and native
transfers without creating PTYs or owners. Closing a view is independent of Stop.
Desktop recovery format 4 migrates versions 2/3; `windows.huddles` gates native
opening and working-set admission, preserving hidden project slices on old shells.
Older application readers require a coordinated update for the new tab union.
Application 28.1 adds revision-checked single-file manifest/layout saves under the
repository mutation lock, with bounded staged publication and final source/authority
checks. A stale captured digest returns a conflict; a lost reply requires source
inspection. Save returns diagnostics without activating code. This does not provide
a multi-file transaction or a lock against external editors. The graph UI currently
shares the ordinary editor's mtime-checked file-save path. Huddle tabs hold their
manifest and layout buffers through transfer/arrangement planning and close review; duplicate
source/graph views retain the shared text. Existing agent/terminal creation and
restart controls cannot launch huddles. The shared launcher now has a huddle path
under the existing admission, supervisor and host memory controls. It requires an
installed capable release, validates the retained activation before intent, pins
the complete runtime and rechecks selection/authority before dispatch. Lost
supervisor replies are observed without retry. A newly launched owner is stopped
until an explicit Arm. Exact-owner queues provide Apply/Arm/Run/Interrupt/Stop and
participate in common maintenance pause/drain. Apply/Arm/Run/Interrupt require the
inspected runtime/incarnation and activation/generation, checked inside the queue
before dispatch; stale commands cannot follow a replacement activation. Internal
history reads bind one live owner and validate bounded execution/node/operation
pages. Their ordinal cursors enumerate retained rows, so mutable outcomes require
refreshing earlier pages. Application 28.2 exposes local/SSH placement-scoped
runtime inspection, Start/Apply/Rearm/Run/Interrupt/Stop and bounded history under
`/api/huddle/:profile/sessions/:sid`. Start/Apply capture an inspected saved digest
and explicit variables under the registered repository lock; Start launches one
capable owner and arms it without sending input. Rearm retains the active revision.
All owner commands use reviewed targets, with no automatic retry after lost replies.
Migration 45 adds private host-side huddle-to-agent turn mappings. The internal
`huddle/operations/turns/` adapter shares exact-turn dispatch and busy admission
with puddlang, binding source owner/invocation/activation/request to the exact
agent placement, canonical worktree and native turn. Both caller types allocate
from the same ordered identity space and existing host result allowance. Huddle
reads retain results until an exact private owner receipt confirms durable ledger
storage; acknowledgement permits reclamation without reusing the operation id.
The private owner mailbox under `runtime/huddle/operations/` now accepts script
attach/ask calls against retained session/worktree bindings. Optional huddle
capabilities `operations: 1`/`2` enable bounded operation pages, single-consumption
claims and exact-result settlement. Intent and turn-budget consumption precede
external dispatch; a lost claim reply cannot grant another send. Worker requests
wait through controller loss within their existing cancellation/deadline limits.
Settlement retains the agent outcome/receipt before worker/controller replies;
late results cannot complete interrupted graphs. Pending requests share owner
memory admission; result envelopes must fit the huddle JSON value limit.
Legacy and capability-1 owners remain adoptable. Production dispatch under
`huddle/operations/dispatch/` requires capability 2, which adds explicit unsent
failure reports and unknown-send errors to waiting nodes. It shares the ordinary
puddlang busy gate and observes consumed operations after controller replacement.
Migration 46 retains exact single-consumption cancellation intent. Maintenance and
daemon shutdown drain dispatch while preserving admitted agent turns; interruption
cancels only the original placement/turn. Start/Apply resolve declared session UUIDs
to exact live agents in the same project and node worktree, and recheck bindings
after asynchronous admission. Capability-2 owners can execute these attach/ask
scripts; spawning uses the separate contract described above. Resume/restart
remains unfinished. No ordinary agent IPC changes.
Node worktrees resolve to registered roots in the placement's project and are
rechecked after asynchronous admission. Account/project/provider selectors and
local trigger adapters require their declared capabilities before launch. Custom readouts require a
supporting runtime and captured delivery policy. Missing source blocks new work but
not inspection or Stop. The event host id persists in private `huddle-host.json`
and grants no authority. Public history omits private ledger keys and operation
inputs/targets. Applications 28.12–28.13 add stopped-owner history and recorded
revision inspection above. Active-revision inspection
and comparison are described above.
Remote profile leases and the connector deny these APIs. The local/SSH IDE gates
execution on application 28.2 and the shell's huddle capability. Its action tray
separates saved-source Start/Apply with explicit JSON variables from manual Run
against the active activation. Local definition drafts block source activation;
Run does not save or apply them. Interrupt, retained-activation Resume and Stop
use the inspected target. Per-placement pending/error state is shared across views
in one renderer; commands are never retried or queued for reconnect. After a failed
reply, another mutation requires explicit runtime/history observation. History
shows paged execution outcomes, node inputs/results and operation states from a
connected owner; visible-page polling stops on errors. Source and runtime status
remain separate, including unavailable observation and host-session lifetime.
