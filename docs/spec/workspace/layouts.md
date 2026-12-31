# Saved layouts and window arrangements

[Back to SPEC](../../../SPEC.md)

Application 26.17 adds optional version-1 `window_arrangement` storage to the
existing named-layout CRUD. Each logical window slot retains its kind, project
anchor, pane tree, active session and project slices. A profile arrangement has
at most one host and one dedicated owner per project. Project arrangements may
replace only their own host slice and their anchored detached windows; an
anchored mixed-project pane stays intact. The capture projection partitions a
profile-wide host by session ownership, reusing project detachment, while a
project-based host contributes its complete selected slice. Untitled files follow
the visible project. The browser fallback joins the captured active trees with
unique pane ids, preserves duplicate editor views and retains one terminal viewer
per session. Named records contain no dirty text, native placement or credentials.
Migration 42 adds nullable arrangement JSON and leaves legacy rows unchanged.
Renaming preserves the descriptor; an explicit tree save from an older/browser
client replaces it with a single-tree layout. An arrangement PATCH must include
its fallback tree; explicit null clears the descriptor. Unknown descriptor
versions, duplicate window slots/owners and cross-project scope are rejected.
New writers must gate the field on application 26.17.

Application 26.18 adds private coordinated capture from a registered host window.
It serialises with native refresh/reload, checkpoints the live participants in
the selected host/profile or project, waits for every reply and resumes survivors
before returning. A failed checkpoint, changed membership/route, closing window
or unavailable renderer rejects the capture. Closed returned projects supply
their retained snapshot without reopening a renderer. Replies contain window
identity, snapshot and revision; draft buffers, view caches, geometry and host
transport targets stay out of this projection.

Desktop recovery state version 3 adds atomic multi-window arrangement transactions
beside the existing pane handoffs, with version-2 working-set migration on read.
Preparation locks every affected window and retains its original ownership and
working set. Staged native creation cannot add a destination to the reopen set.
Commit rechecks scope membership and all revisions, requires every prior dirty
buffer in an open destination, and publishes all workspace revisions, openings,
retirements and returned-project consumption in one write. Other profiles and
hosts retain their records. Project-mode host slices outside the selected project
are protected. Placement changes during staging remain local and survive commit.
Only the recorded host owner may commit, cancel or inspect the outcome; committed
replies are idempotent. Restart cancels uncommitted arrangements and preserves
committed ones. Older working-set readers reject version 3.

Application 26.19 adds the renderer participant under
`web/features/windows/arrangements/`, using the existing working set and shared
Workspace/dashboard. Shell-directed seal commands fence interaction, persist a
revision and unmount old models before returning a capture. A stage command must
match the durable prepared revision and acknowledge the mounted presentation,
including workspace chunks, within eight seconds. New/replaced renderers receive
a separate `stagingArrangement` context and cannot seed or write a partial working
set. Verification unmounts the prepared views again and rejects changed profiles,
routes or buffers before voting. Commit adoption checks the exact next durable
revision; cancellation restores the original route and content, retaining late
drafts visibly. A new renderer remains sealed on cancellation for the shell to
close; an existing renderer replaced during preparation must reload its retained
original. Staged windows cannot offer or accept native drags. The renderer never
commits ownership itself.

Application 26.20 connects the private host-only apply/observe bridge to native
matching, renderer planning and atomic recovery. The coordinator shares the host
navigation lock with capture, refresh and quit. It reserves exact pane slots
before assigning compatible open panes, reuses the unique dedicated project owner
(including a closed returned project), and creates missing slots with deterministic
host/profile-scoped ids. Saved keys cannot select windows outside those candidates.
Closed exact pane slots retain their working set and placement when reopened.
The management host stays open even if the saved arrangement has only detached
slots. Other hosts/profiles and project-scoped neighbours remain untouched.

The renderer replaces structure while retaining live chrome, transfers matching
drafts and view positions, and adds recovery tabs for omitted dirty files. Distinct
dirty copies remain independent when their windows survive; an ambiguous merge
rejects the plan. Project-scoped application replaces only the selected host slice
or its selected portion of a profile tree, leaving unrelated slices and the host's
mode intact. Anchored mixed-project panes remain whole. Retired/returned working
sets contribute drafts before their presentation is emptied. Restored native
working sets use their own stored layout mode through remount/reload; new seeds
still use the client preference, and an explicit preference change invokes the
existing conversion. Layout application never changes that preference globally.
The Appearance switch shows the native working set's actual mode; a deliberate
toggle applies even when the browser default already equals the requested value.

Sealed captures must match durable revisions. The native owner checks membership,
routes and renderer generations, opens missing destinations under its existing
navigation lock, waits for all mounted acknowledgements, verifies retiring sources
as well as surviving destinations, and commits ownership once. Only then may native
sources close. Failed capture/planning consumes the operation id as a durable
cancellation too. Lost replies use outcome observation; terminal renderer finish
observations are idempotent. A replaced renderer reloads its original after
cancellation. A new destination supplies its final sealed capture before dismissal;
late edits instead keep that window as an atomic, visible draft recovery record.
Failed final recovery acknowledgement leaves its renderer available, never silently
destroys it. Startup cancels unfinished preparation and retains committed/recovered
windows.

The host-only Layouts popover now uses coordinated capture/apply when the desktop
bridge supports both and the host supports arrangement storage (application 26.17).
Its save-scope selector defaults to the visible workspace scope, or profile-wide
on the dashboard, and can select a project whose workspace is detached. Native
dashboard actions use the desktop working set, never the browser sessionStorage
fallback. Saved captures fold closed returned projects into the logical host;
they do not reopen those projects as dedicated windows. Named records contain
portable structure and the single-tree fallback, never drafts or native bounds.
Saving adopts the name without reloading panes. Same-scope duplication preserves
the arrangement; cross-scope duplication copies the ordinary tree into the selected
scope. Structural comparison includes every window and stored slice, independent
of native ids, window ordering and transient focus. Scope changes or uncertain
captures require the existing inline replacement confirmation. Opening the popover,
changing host layout state and returning focus refresh its observation; saving
always captures again.

Native loading runs through the durable coordinator. Legacy single-tree rows
consolidate only their scope into one host presentation, retaining dirty work
through recovery tabs. A project load opens that project in the host unless its
saved arrangement has a dedicated project owner. The operation controller survives
React remounts; a lost reply observes the same operation id without redispatch.
An unresolved outcome blocks another load until its recorded result can be checked.
Browser loading continues to use the ordinary tree and existing scope transitions.

Saved layouts (12.2) are named snapshots of the centre tiling tree a profile can save and load. The **Layouts popover** is a top-bar popover between Settings and the Scratchpad, in the Scratchpad's mould (anchored panel, inline management, no modal). It is a LIST, not a dashboard (redesigned 2026-08-03): the live layout's own state is carried by its ROW, so nothing above the list repeats it. The current layout's **name reads green with `Active`** when it matches what is saved and **red with `Unsaved`** when the live tree has drifted. Drift is a structural comparison (`layoutSignature`): node ids, active/preview tab focus, and sub-0.1 resize noise are ignored — switching tabs is not a layout change — while tab identity, split structure, and pane proportions count. What sits above the list is only ever the name FIELD for the live layout: permanently while it has no row of its own — "Unnamed layout", the scope a save would capture (the current **project** under `projectBasedLayout` — the default — and **profile**-wide with it off), `Unsaved`, and the field that names it — and on demand from `+`. The captured payload is exactly the scoped slice — `{layout_tree, active_session}` — never shell chrome (sidebar modes and sizes stay live state). **Under project-based layout the catalogue narrows to the open project's layouts plus the profile-wide ones**; otherwise it is the whole profile's (the `?project=` filter on GET /api/layouts remains for other callers). Hiding other projects' rows is what leaves **exactly one current layout** in the list at any time — their slices carry their own `layout_ref` and are still restored on arrival, they simply are not shown or markable from a project they do not belong to. A project name under a row is what marks its scope: **profile-wide rows carry no label**, since that is the absence of one. The list stays **filterable by project** — chips in the Scratchpad's mould over what the catalogue actually holds, narrowing only, hidden when there is only one kind to show. **Every row carries four actions** — rename, save-as (save glyph), duplicate (copy glyph), delete — and everything they write takes the provenance the CLIENT SETTING implies right now, never the row's own: scope is fixed at creation, so a save-as invoked from another scope's row writes the current scope's namesake (created when absent) rather than moving a layout between scopes. **Save-as on the current layout is simply Save.** On any other row it asks first — "Overwrite “X” with the current layout?" for a row it can write in place, or "Save the current layout as “X” here?" when the row belongs to another scope — and then the live layout adopts the result as its name, exactly as Save As does elsewhere. **Duplicate means the same thing on every row**: a copy of what is SAVED there under a name asked for inline, leaving the live layout — and which layout is active — exactly as they were. Duplicating the current layout therefore copies its saved version WITHOUT the unsaved changes on top. Creating from the live layout is a different act with its own affordance: **`+` in the header** (the Scratchpad's composer gesture) opens the same name field an unnamed layout shows, saves the live layout under that name with the provenance the setting implies, and makes it the active layout. A save-as targets the row that was clicked, never one resolved by name — nothing stops two layouts sharing a name. **Loading a project-scoped layout makes its project the active one**: the load lands in that project's slice, flips `projectBasedLayout` on if it was off, and follows the URL to `/project/<id>` — without which the workspace would sit in a project whose slice is not the one just loaded and nothing visible would change. Rows load on click, and rename, naming a copy, and every confirm expand inline; the discard-confirm is computed against exactly the state a load replaces — the visible head for the open project's own layouts and profile-scoped loads under profile mode, the target project's slice for cross-project loads (its unnamed content or drift from its `layout_ref`), both for a project-scoped load under profile mode (the live profile layout shards away AND the target's preserved slice is replaced) — and a profile-scoped load under project mode confirms nothing, because it retains every slice. **The dashboard loads (and saves) too**: the layout state exists whether or not a workspace is mounted, so without one the popover drives the persisted snapshot directly (`useDashboardLayouts` — the working set over the profile row, written immediately rather than debounced; safe because no workspace `useUiState` handle is alive in that window to race with), and the next workspace open restores the result. Under the profile-wide mode the dashboard behaves as a workspace does (the profile layout is the current one, and its row says so); under project-based layout there is no single live layout at all — every project keeps its own — so the popover says that in place of any head, drops the row actions that would need one, and still loads, with the discard-confirm computed against the target project's slice. Loading prunes the stored tree against the daemon's full live-session list (untitled tabs always keep), and when it would discard unsaved changes an inline confirm warns first. The live layout keeps persisting exactly as before — closing and reopening the app never changes it; a saved layout is only a named restore point.

**Cross-scope loads flip the setting, with the conversion suppressed.** A saved layout remembers the mode it was captured in, and loading one whose scope disagrees with the client's `projectBasedLayout` setting switches the setting as part of the load — stamping `layout_mode` and writing the target state BEFORE flipping the setting, so the one-shot union/split conversion (Reload semantics below) finds the snapshot already converted and cannot overwrite the layout being loaded. Loading a **profile**-scoped layout under project mode installs its tree top-level and turns the setting off; the union that a plain toggle would run is suppressed, and the stored `project_layouts` slices are left in place rather than cleared — nothing is erased. Loading a **project**-scoped layout under profile mode splits the current profile tree into the OTHER projects exactly as the plain toggle would, while the current project takes the loaded layout instead of its shard. In every split — load-driven or plain toggle — a shard never overwrites a stored slice (`mergeShardedLayouts`: existing slices win, shards fill only the gaps), so per-project layout storage survives the round trip.
