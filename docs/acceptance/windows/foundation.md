# Window ownership and persistence

[Back to windows](README.md)

## Implemented foundation

- `desktop/src/windows/hosts/connections.ts` owns one frontend connection per target and
  multiple independent window identities. Opening windows shares pending connects;
  closing the last window retires the connection. Refresh and retirement are
  serialised, including late connections during app quit.
- `desktop/src/main.ts` uses that registry for native windows, refresh, menu
  routing, prompt parents, and application teardown. Closing a host window leaves
  its sibling windows' connection alive.
- `desktop/src/reopen.ts` reads legacy target-only entries and new identified
  host/project/pane entries, preserving several windows on a host. Saved routes
  exclude queries, fragments, credentials, and external URLs. Native placement
  and SPA destinations are captured during use as well as orderly quit.
- `desktop/src/windows/persistence/state.ts` owns versioned working sets and dirty-buffer
  snapshots independently of renderer lifetime. Preparation retains the source;
  destination readiness followed by source confirmation commits both revisions
  in one atomic write.
  Startup cancels unaccepted preparations and retains committed outcomes.
- Private main-frame IPC resolves the window/host from the registered sender.
  Desktop workspace writes are serial and revisioned. Lost write replies are
  observed before another write is attempted. The profile seed for independent
  browsers combines the host workspace with its open detached workspaces.
- The existing shell/workspace now render host, project, and pane presentations.
  Detached windows use native title bars; pane windows keep their pane at narrow
  widths. Their profile is fixed by native identity. Editor buffers, untitled
  content, Monaco views, notebook/preview scroll, and PDF zoom have desktop capture
  hooks. Browser persistence retains its existing path.
- Native close and Command-Q request a bounded checkpoint from each registered
  renderer before teardown. The renderer fences interaction, drains loaded
  profiles and dirty buffers, and acknowledges only after durable writes finish.
  A failed or missing acknowledgement cancels closure and resumes editing;
  renderer reload/crash invalidates outstanding commands. Quitting retains the
  arrangement, while explicit closure removes its window from the reopen set.
- Native Reload/Force Reload, the refresh controller and the render-error reload
  action now checkpoint before replacing the renderer (application 26.10's
  optional reload bridge). Host refresh checkpoints all its windows before
  stopping the shared frontend and resumes same-origin survivors. Navigation is
  serial per host, duplicate requests join one operation, and Command-Q drains
  it before checkpointing again. Failed saves preserve the original connection.
- `web/features/windows/transfers/content/transfer-content.ts` provides the pane extraction
  projection. It preserves tab order, active and
  preview selection, view state, and relevant dirty buffers; duplicate source
  views keep their recoverable text. Other project slices and orphaned recovery
  drafts stay with the source. Mixed-project panes move intact with the current
  project as their anchor.
- The pane tab-strip context menu now offers **Open pane in window** on native
  host/project windows. `desktop/windows/transfers/coordinator.ts` stages the destination,
  waits for its shared Workspace to mount, and then requires source confirmation.
  Source/destination renderers remain fenced during handoff. Failure or timeout
  rolls back; uncertain replies are observed without repeating the move. A dirty
  edit before confirmation cancels the move; one arriving afterward remains open
  in source recovery and is persisted. Application protocol 26.8 carries the
  capability-detected private lifecycle/transfer bridge.

- File-tree rows, editor tabs (including untitled/diff/preview tabs), and the
  shared session menu now open individual items in pane windows. An existing
  source view moves; unopened items create a view. Other duplicate views retain
  their dirty state. A same-host/profile pane that already contains the item is
  raised and its tab activated. Session moves retain the original session id.
  Cross-project actions preserve the source route. The private lookup/activation
  capability is application protocol 26.9.
- View-state handoff translates project-layout keys into the detached pane's
  scope. The preparatory docking projection keeps duplicate editor views,
  remaps colliding pane ids and their view keys, retains unrelated project slices,
  and moves an existing terminal view instead of creating two in one renderer.
  Different dirty text or saved baselines for the same file reject the merge.
  The pane context menu now offers **Return pane to …** for existing host/project
  windows on the same host/profile (application 26.11). The destination must have
  that profile selected. With no destination open, the menu explains that a host
  or project window must be opened; the detached pane remains usable independently.
- Existing destinations plan against their exact revision, then release their
  mounted views before staging the merged working set. The same Workspace,
  editor and terminal components remount and acknowledge readiness. Cancellation
  restores the original presentation and route; temporary navigation is not
  written into the reopen record before commit. An existing clean editor receives
  the incoming dirty text. Native view-state reads prefer the imported selection
  over a stale cache from an earlier presentation of the same pane.
- After docking commits, the source releases its models and checkpoints again.
  Its native window retires only if the exact committed source is empty, with no
  dirty buffers. Remaining tabs or late cleanup edits keep it open, with recovery
  drafts visible. Failure to retire leaves it editable and never repeats the move.
- Detached pane strips now support native drag to an existing host/project pane
  (application 26.12). Drag the blank strip area, or the thin top edge when there
  is one tab. Edge drops preserve placement; a centre drop places the whole pane
  to the right. The host's currently visible project receives the drop. The main
  process accepts only a registered, single-use source offer from the same
  host/profile; offers expire after a minute and are invalidated on renderer
  replacement. The payload contains identities and a nonce, never dirty text.
  Source commands start the same acknowledged handoff as menu return. A lost
  command acknowledgement cannot dispatch the offer again. Destination highlights
  expire when drag events cease, including cancellation in another window.
- Native file-tree and session-sidebar drags, and individual native tab-strip
  drags, now transfer into existing host/project/pane windows (application 26.13).
  Strip and centre drops merge into the chosen pane, pin and activate the item;
  edge drops split it. Existing destination tabs, drafts and their view positions
  survive staging. Different dirty copies reject the transfer. A matching source
  view moves; an unopened row creates a view, and other duplicate source views
  keep their dirty text. A following preview whose target changed after drag
  registration rejects the stale tab move. Fixed destination windows retain their
  project anchor; host destinations use the visible project. The source retains
  its project route, removing a moved session's URL suffix so it cannot reopen it.
- Native tab moves within one window use the existing layout operations and
  preserve move versus sidebar-copy behaviour. Strip drops include an insertion
  position; keyboard dragging retains dnd-kit. A detached single-tab window's thin
  top edge still offers its whole pane. Ordinary browser dragging is unchanged.
  File-move, multi-session archive and sidebar-reorder companion payloads now carry
  native window/host/profile scope; another window cannot treat those references
  as local operations. Cross-window tab offers alone enter the transfer coordinator.

- The project handoff foundation now has a pure extraction/return projection and
  a private `plan-project` destination command (application 26.14). Project-based
  layouts move the selected tree intact, including mixed-project tabs. Profile-wide
  layouts partition by session ownership; untitled files follow the current
  project, and unknown sessions remain with the source. Return preserves other
  workspace trees, duplicate editor views, remapped view positions and sidebar
  state. Conflicting dirty text rejects the merge; orphaned incoming drafts become
  visible recovery tabs.
- The durable store now distinguishes a returned project from an open project.
  Returned records remain outside native reopen state but inside the combined
  profile seed. The coordinator can restore one into a host renderer using the
  existing staged handoff, without a live source renderer. Commit consumes the
  return record atomically; cancellation or interrupted preparation retains it.
  Reopening preserves its exact workspace.
- Project menus on dashboard cards and sidebar headers now use that handoff
  (application 26.15). The native registry enforces one dedicated project owner;
  repeated opens focus it. Shared routing mediates links, imperative navigation
  and initial/history visits, including session destinations. A detached window
  can request another project through its host, opening that host if needed.
  Explicit project close checkpoints and retains its return state without needing
  a host window; Command-Q preserves its open arrangement. With no host open,
  **Return project to host** uses the same close policy. The next host visit restores the workspace;
  a new-window request can instead reopen it. Failed native creation leaves the
  return record intact. Moved views are removed from inactive historical slices,
  and mode changes after return derive the project's latest workspace.

- Dedicated project labels now register native project drag offers in expanded
  and collapsed sidebars (application 26.16). A same-host host window accepts the
  drop across its workspace or dashboard; select the matching profile first.
  The menu return action uses the same live handoff when a host is open. Source
  models unmount before final capture, including cleanup edits; the host accepts
  the complete project merge before the source confirms. Commit atomically closes
  project ownership and preserves destination content, then dismisses the source.
  Interrupted preparations retain the source; committed moves cannot reopen an
  empty dedicated owner. Cancellation remounts the original project; an uncertain
  outcome remains fenced for recovery. Drag payloads carry no document content.
- Native reload preserves saved active editor tabs when the URL still carries
  the last session binding. Explicit session/notification activation still opens
  its terminal and is consumed so a subsequent reload does not repeat it.
- Window implementation and tests are grouped by responsibility. Web modules
  use `state/`, `transfers/content/`, `drag/`, `navigation/`, `lifecycle/` and
  `menus/`; context and renderer composition stay at the root. Desktop modules
  use `hosts/`, `persistence/`, `lifecycle/` and `transfers/`, with registry/IPC
  composition at the root. Private shared contracts live in
  `shared/src/desktop/windows/` and retain the public package exports. Browser
  fixtures and current documentation reference the new paths directly.

- Named layout storage now accepts an optional version-1 window arrangement
  alongside its ordinary tree (application 26.17, migration 42). Logical slots
  contain only pane structure, project anchors and session bindings. Legacy rows
  stay single-tree layouts; rename preserves an arrangement, while an explicit
  tree overwrite without the field replaces it. Null also clears it. Scope and
  unique window/project ownership are validated on write and read. A new pure
  capture projection under `web/features/windows/arrangements/` reuses project
  extraction: anchored mixed-project panes move into project saves intact, a
  profile-wide host contributes its matching tabs, and a project-based host
  contributes its whole selected slice. The browser fallback preserves editor
  duplicates, deduplicates terminal viewers and repairs colliding pane ids.
  Dirty text, view caches and native geometry are not named-layout data.
  Native coordination and popover save/apply use these records as described below.

- Native host-only layout capture now serialises with refresh/reload and uses
  the existing checkpoint command for every live participant (application 26.18).
  It waits for all acknowledgements, rejects changed membership/routes or an
  unavailable/closing participant, and resumes survivors before returning. Closed
  returned projects contribute their saved snapshot without a renderer. The reply
  excludes buffer text, view caches, native placement and host transport targets.
- Desktop recovery format 3 migrates format-2 working sets and adds prepared
  multi-window arrangements with bounded outcomes. One atomic commit updates all
  participant revisions, opens destinations, retires sources and consumes returned
  projects. Original ownership remains visible before commit; staged native
  registration cannot overwrite it. Every original dirty buffer must survive in
  an open destination. Scope, revision and duplicate-owner checks reject stale or
  invalid plans. Other hosts/profiles and unrelated project-mode slices remain
  intact. Interrupted preparations cancel on restart; committed outcomes survive
  and repeated commit does not write again. The native apply planner/coordinator
  uses these storage primitives.
- Renderer arrangement participation now uses `windows/arrangements/participant.ts`
  with separate seal, stage, verify and finish commands (application 26.19).
  Sealing checkpoints and releases models before returning the original revision.
  Staging requires an exact durable prepared version and the shared
  Workspace/dashboard's mounted acknowledgement; it times out after eight seconds.
  Verification releases the prepared models and checks the profile, route and
  captured buffers again. Every participant remains fenced until its exact durable
  outcome is observed. Cancellation restores original content/routes and retains
  late drafts visibly. A new/replaced renderer has no in-memory original and
  stays sealed for the coordinator to close or reload. Prepared windows use
  `stagingArrangement`, not the earlier transfer acknowledgement, and cannot
  participate in native drags. The matching/apply coordinator and named-layout
  controls below use this handshake.
- Native apply/observe now drives that handshake through `desktop/windows/arrangements/`
  (application 26.20). Main reserves exact native matches, reuses compatible panes
  and project owners, creates stable missing slots, and coordinates all participants
  under the host navigation lock. The renderer planner lives alongside the shared
  arrangement operations, retains chrome, moves matching drafts/view positions and
  adds recovery tabs for omitted dirty files. Ambiguous dirty merges reject before
  preparation. Project loads preserve unrelated slices and native layout modes;
  anchored mixed-project panes stay whole. Fresh and retired sources must confirm
  their versions before one commit changes ownership. Lost replies observe recorded
  outcomes; failed planning records cancellation as well. Late new-window edits
  during cancellation keep a durable recovery window instead of being discarded.
  Restored native layout mode survives remount/reload without changing client
  preferences; new seeds and explicit preference changes still use the existing
  layout conversion.
- The host Layouts popover now uses coordinated capture/apply, gated on native
  bridge support and host application 26.17 storage support. A native-only scope
  selector can save the whole profile or a selected project from the dashboard,
  including detached projects. Its native dashboard path uses the desktop owner;
  it does not read or overwrite browser sessionStorage. Returned closed projects
  are folded into logical host content. Saving updates the saved-name reference
  without reloading panes; it does not reset editor models or selection.
- Dirty comparison includes the full scoped arrangement, including inactive
  slices and duplicate window presentations. Native ids, window ordering and
  transient focus do not count as drift. Same-scope duplication retains the
  arrangement; cross-scope duplication copies the ordinary fallback tree. Native
  legacy loads consolidate their scope into one host presentation through the
  same draft-preserving coordinator. Other project slices remain unaffected.
- Apply state survives React remounts. Lost replies observe the same operation
  id; an unresolved result never automatically dispatches another application.
  Controls wait for capture/save/apply, and the existing inline confirmation
  covers replacing a different or unobserved arrangement. Browser workspace
  saves adopt the name without reapplying their tree; browser loading retains
  its existing single-tree behaviour.

- Native host effects now have main-process ownership (`windows/effects/`,
  application 26.21). One ready renderer runs each host's automatic update offers
  and polling; one renderer presents the app-wide desktop-update offer. A detached
  successor takes over when the host renderer closes, reloads or crashes. Explicit
  Settings views still observe status independently. Offer dismissal survives
  ordinary React remounts; losing ownership removes the former owner's toast.
- Notification delivery and sound share one bounded host claim, selected in the
  focused native renderer when available so recent terminal interaction still
  controls focused-delivery suppression. Modern event ids are consumed until
  bounded eviction; legacy status-only events have a two-second duplicate window.
  Lost replies suppress delivery rather than producing an uncoordinated duplicate.
  Native notifications belong to the host window set and survive closing their
  original window. Click routing resolves the target project's profile, prefers
  an existing detached session pane, then uses shared project-window routing.

Native macOS UI-only lifecycle acceptance has run, as recorded below. Packaged
and Linux acceptance, OS drag gestures and live host/process continuity remain
deferred platform exercises under the updated scope. Undo-stack transfer is not
implemented; restored editors use new Monaco models with recovered text.
