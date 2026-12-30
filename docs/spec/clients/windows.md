# Desktop window ownership, notifications and closure

[Back to SPEC](../../../SPEC.md)

Application 26.14 adds the preparatory project extraction/return projection and
private destination planning command. A durable returned-project record retains
the closed workspace outside the native reopen set and remains in the combined
profile seed. A host destination can accept that exact revision through the same
staged handoff, with no live source renderer. Cancellation retains the return
record; commit consumes it atomically. Project-based layouts move the selected
tree intact; profile-wide layouts partition tabs by session ownership, with
untitled drafts following the current project and unknown sessions remaining in
the source. Returning merges with other host work, preserves duplicate editors,
remaps pane/view identities and rejects conflicting dirty text.

Application 26.15 exposes project windows from dashboard and sidebar context
menus. One main-process registry resolves open/focus and navigation for the
registered host/profile/project. A shared renderer routing boundary mediates
links, imperative navigation and initial/history visits before mounting a second
project workspace. Native session destinations retain explicit activation.
Detached windows can ask their host to open another project, creating the host
window if necessary; ordinary work in a detached window does not require one.
Explicit project close checkpoints its latest workspace into the return record;
Command-Q retains its open arrangement. With no host open, the project menu's
return action uses that same close policy. The next host visit accepts the returned workspace, or
an explicit new-window action reopens the retained project. Failed native creation
keeps the return record available. Profile-layout extraction removes moved views
from historical slices; returning lets the next mode transition derive the
project's latest slice.

Application 26.16 adds project drag-back from its existing sidebar label, in both
expanded and collapsed presentations, onto a host window. The host highlights
the drop surface; a cancelled drag clears that highlight. Main validates a
single-use offer for the same host/profile and requests the source's return.
The source releases its models before its final capture so cleanup edits enter
the handoff. The host plans and mounts the complete project workspace through
the existing project merge, preserving mixed-project tabs and retained drafts.
Destination acceptance and source confirmation atomically commit content and
remove the project owner from the reopen set; native dismissal follows that
durable result. Cancellation restores the source; uncertain outcomes remain
fenced for recovery. The menu return action uses this live handoff when a host
is open. Select the same profile in the host before returning. Native reload
respects saved active editor tabs instead of replaying the last session binding;
explicit native session/notification activation is consumed once.

Application 26.21 coordinates native host-wide effects through the registered
window set (`windows/effects/`). One ready window owns automatic host-update offers
and their polling; a host window is preferred, with a detached successor after
closure, crash or renderer navigation. Explicit Settings views retain their own
status observation. One app-wide window owns the desktop self-update offer.
Losing ownership dismisses that window's offer; ordinary React remounts retain
existing offers and their dismissal state. No extra GitHub poller is introduced.

Attention events claim one delivery decision per host, including optional sound.
Live notifications and sounds are limited to the window's selected profile; events
from other profiles are dropped before claiming delivery. Application 28.36 adds
optional private desktop profile registration and profile-scoped claims. Registration
is bound to the ready renderer generation and removed on profile exit. Only live
registered windows in the event's profile participate: the focused renderer is
preferred, otherwise that profile's host or a surviving detached window decides.
Profile changes during asynchronous lookup cancel delivery. The renderer checks the
registration capability before sending the optional claim field to older shells.
Modern event ids are consumed in a bounded 2048-entry ledger; legacy status-only events use a two-second duplicate-delivery window.
Lost claim replies never fall back to uncoordinated delivery. Native notification
objects live with the host's window set, survive closing their original window,
and route clicks through a surviving window. The renderer resolves the target
project's actual profile, focuses an existing detached session pane when present,
and otherwise uses the shared project-window router. IPC uses the existing exact
origin/main-frame boundary. Browser and older-shell delivery also filters by the
selected profile; older shells retain their existing host-wide claim election.

Application 26.22 makes explicit native pane closure review dirty files and
untitled drafts through their existing tab dialogues. Review dispatch acknowledges
immediately; user decisions do not hold the bounded command queue open. Main
accepts completion only from the registered pane main frame, checkpoints its
current renderer generation and refuses closure while dirty buffers or untitled
tabs remain. Repeated requests coalesce. App quit/checkpoint cancels pending review
and preserves the normal reopen set; approved individual discards remain applied
if a later tab's review is cancelled. Untitled deletion waits for local draft PUTs
before DELETE so cleanup cannot recreate the discarded draft. No close review
stops terminal sessions or writes worktree files. Missing-project recovery reuses
the same file/untitled review controls; detached windows retain their fixed profile
identity when that profile disappears so retained text remains accessible. Drafts
without authoritative tabs appear in a recovery disclosure without unmounting the
healthy workspace. Their explicit discard removes only this window's recovery
copy, leaving independently cached drafts intact. Approved untitled deletion accepts
the daemon's canonical `404/not_found` as confirmed absence; other failures retain
the draft. An unavailable renderer still needs reload before review. The last
explicitly closed window is excluded from quit recovery even
when Electron emits `window-all-closed` before its registry cleanup.

File closure counts the complete renderer working set, including inactive tabs
and parked project slices in the active layout mode. Closing one of several
views keeps their shared dirty model, pending draft writes and native recovery
registrations; only the final view requests discard. The check runs again at
approval so a view opened during review retains the draft. Session/path/root
identify the shared file; commit and untitled models remain separate. Independent
native windows retain their own close review and recover their own dirty text
after a sibling discards its copy. This policy lives with workspace tab closure
and reuses the existing editor controls in healthy and recovery presentations.

Native source/preview transfers also retain the existing editor dependency patch:
Monaco's global hover factory resolves its renderer-wide standalone service,
never a diff editor's disposable child service. Removing a source view and its
hidden dirty-diff controller cannot leave later hover/suggest construction pointing
at that disposed service. This changes editor service lifetime, not buffer ownership
or the existing shared source/preview components.

Document titles use `<context> — <hostname>` in browsers and native windows.
The page context is Home, Choose Profile, or the project name (including detached
project and pane windows). A profile-wide editor uses the active saved layout’s
name, falling back to Editor for an unnamed layout. Opening Settings takes
precedence until the dialog closes. The browser hostname supplies the suffix
until the daemon hostname is available. Session activity leaves the title alone.
