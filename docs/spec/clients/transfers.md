# Window recovery, navigation and transfers

[Back to SPEC](../../../SPEC.md)

Native startup retains unavailable file/session references instead of pruning
their tabs against the current session list. Missing sessions have an explicit
placeholder. When an original file/draft cannot be read, `windows/recovery/`
observes the existing editor query and exposes retained unsaved text through a
read-only selection surface and local download. Retry restores the normal editor
and its existing draft/conflict rules; recovery never recreates a host file or
executes saved content. Existing file-tab discard confirmation also recognises
retained native drafts before a Monaco model can load. Failed project lookups
show a retryable native placeholder with retained drafts, using the window's
profile context. These placeholders preserve arrangement state and can acknowledge
mounted layout recovery. Browser restore pruning keeps its existing policy.

The native shell now separates one host frontend connection from its native
window records (`desktop/src/windows/`). Its `hosts/`, `persistence/`, `lifecycle/`
and `transfers/` directories separate connection management, durable state,
renderer commands and ownership changes. The web window feature similarly groups
state, transfer projections, drag handling, navigation, lifecycle and menus, with
window context and composition at the root. Private shared contracts live under
`shared/src/desktop/windows/`; package exports remain stable. Connection establishment and refresh
are shared per target; only closing the final associated window retires that
connection. Reopen state retains stable host/project/pane identities and native
placement. Legacy target-only entries migrate to host windows.

Application 26.7 defines private desktop working-set and transfer schemas. Main
binds IPC to the registered window's exact-origin main frame. Desktop working
sets and dirty-buffer snapshots have durable revisions outside the renderer;
browser windows retain the sessionStorage/profile-seed semantics below. Desktop
seed writes combine the host and its detached workspaces before updating the
existing last-writer-wins profile seed. Transfer preparation retains the source;
acknowledgement commits source/destination revisions atomically. Restart cancels
unaccepted preparations, without reversing a committed transfer.

Application 26.8 adds the private lifecycle and pane-transfer bridges. Native
close and app quit checkpoint registered renderers before teardown, with
bounded exact-window acknowledgements. Failure cancels closure and releases the
interaction fence. App quit preserves the arrangement; explicit closure removes
its window from the reopen set. A renderer crash can restore its last durable
snapshot. Application 26.10 also checkpoints native Reload/Force Reload and
in-app reload requests. Host refresh saves every affected window before replacing
the shared frontend, then resumes renderers that remain on the same origin.
Refresh and reload are serial per host; a failed save prevents navigation, and
Command-Q drains pending navigation before its final checkpoint. Window opens
wait for that host's navigation; transfers cannot start during it.

The pane transfer projection preserves the selected pane intact, including
mixed-project tabs; its current project becomes the detached window's anchor.
Source duplicates retain their recoverable dirty text. Inactive historical trees
do not authorise recapturing a moved source model during React cleanup. A pane's
tab-strip context menu now opens it in a dedicated native window. The destination
mounts read-only captured content before signalling readiness; the source rechecks
its capture before committing both ownership revisions. Cancellation, timeout and
renderer failure leave the uncommitted source intact. Lost replies are observed.
Either registered participant can observe the outcome and its own working-set
revision. A destination whose acceptance reply is lost adopts a confirmed commit
through its normal completion path, including releasing the interaction fence;
it never repeats acceptance or a move. Missing or unconfirmed outcomes retain
recovery protection, and cancellation uses the coordinator's rollback command.
Unexpected dirty edits arriving after confirmation remain open in the source for
review and are checkpointed as additional recovery state. A whole-pane move does
not close the source native window or stop its sessions.
Pane-local view keys are translated from the source layout scope into the
detached window's profile scope, so saved editor selections and view positions
remain addressable without changing the user's project-layout setting.

Application 26.9 adds file/session context-menu actions using the same pane handoff.
An existing source view moves; an unopened item starts in a new pane. Other source
views keep their dirty buffers. A matching detached pane on the same host/profile
is raised and its requested tab activated instead of creating another window.
Tree rows and path-backed tabs share the existing file menu; other editor tabs
receive the native action without unrelated file-system actions. Session opens
keep the same session reference and do not launch or restart a runtime.

Application 26.11 adds menu-based pane return to existing host/project windows.
The destination must share the host and selected profile. It freezes its current
revision, plans the merge, releases mounted views and remounts the shared workspace
with the staged content before acknowledgement. Dirty conflicts reject the move;
clean duplicate editors adopt incoming text. Cancellation restores the original
state and route; staged routes do not become durable until commit.
When the destination renderer disconnects, durable cancellation clears its pending
presentation work after rollback; a replacement renderer reads that saved state
and can accept another transfer. A surviving destination remains fenced until its
rollback acknowledgement arrives when only the source disconnects. Imported view
positions take precedence over old renderer caches. After commit the source
releases its models and checkpoints once more; only an empty source with no dirty
buffers retires. Remaining tabs or late drafts stay visible. Retirement failure
does not repeat the transfer. With no destination open, the pane remains independent
and its menu directs the user to open a host/project window before returning it.

Application 26.12 connects native pane dragging to that same handoff. The detached
strip's blank area (or its thin single-tab edge) offers the whole pane. Main binds
a one-minute, single-use nonce to its registered source and validates the live
same-host/profile destination before dispatching a source move command. Drag data
contains no document content. A positioned drop selects the destination's visible
project; centre drops place the pane to its right. Invalidated or consumed offers
never redispatch after a lost acknowledgement. Ordinary browser pane dragging
continues through dnd-kit; native OS drag acceptance remains pending.

Application 26.13 extends the same registered handoff to file/session sidebar and
native tab-strip drags, including drops into an existing pane window. A strip or
centre drop inserts and activates a permanent tab; edge drops split the target.
The destination preserves its other tabs/drafts, rejects conflicting dirty copies,
and imports only the moved tab's view positions. Existing source views move;
unopened rows create views, while other duplicate source views retain their text.
Stale following-preview targets cannot substitute another file for a dragged tab.
Fixed destination identities retain their project anchor; host destinations use
the visible project. The source keeps its project route without a moved session's
URL suffix. Empty detached sources retire through the existing final checkpoint.
Within a native window, tab drops reuse layout moves and preserve sidebar-copy
semantics; keyboard dragging retains dnd-kit. A detached single-tab edge continues
to offer its whole pane. Companion filesystem/archive/reorder payloads are local
to their native window/host/profile; foreign or unscoped references cannot mutate
local resources. Ordinary browser payloads and dragging retain their existing path.

The shared workspace can render full host, headerless project, and pane-only
presentations; detached windows use native title bars. Named window arrangements
use the host Layouts popover; native OS acceptance remains in progress. See
`docs/history/windows.md` for the full contract and `docs/acceptance/windows/README.md`
for implemented behaviour and verified scope. These foundations do not yet
constitute the complete detached-window feature.
