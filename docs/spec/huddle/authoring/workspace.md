# Huddle owners, placements and workspace editing

[Back to SPEC](../../../../SPEC.md)

The runtime entry point selects a separate huddle owner from a strict private launch
record. It reuses runtime/memory claims, host grants and lifetime checks; consumes
launch intent once; and provides bounded authenticated controller commands.
Controller loss leaves local scripts running; a replacement observes retained
results without replay. Managed graph, transport and worker capacity spends the
common host allowance. Shutdown retains ownership until worker exit is confirmed.
Host operation authority, complete resource
accounting and service-scope recovery remain integration work. Retained auto-start
intent alone provides no reboot promise.
Archives separately declare huddle role/format support in `RUNTIME_CAPABILITIES.json`.
Pinned selection checks require that metadata and complete helpers; private launch
and live handshake capabilities must match. Ordinary runtime selection and
`HOST_CAPABILITIES.json` remain compatible. Application protocol 27.0 adds the
third session kind and its definition id; older clients require a coordinated
frontend/daemon update. Migration 43 gives huddles an immutable project/canonical
worktree/definition identity and a role in the common runtime inventory. They have
no placement-level provider, conversation, owned branch or terminal segment.
The huddle placement addition preserves ordinary agent/terminal launch fingerprints
and control semantics; native turn observation uses additive runtime protocol 1.2. The internal placement store does not launch an owner or grant project
authority. Application 27.1 exposes local/SSH inactive authoring through
`/api/huddle/:profile`: availability, definition discovery/inspection, blank
creation and placement opening. The service resolves an explicit registered
project/worktree under the repository lock, checks profile/request authority and
storage, and rechecks installed runtime support before source and placement writes.
Creation saves `.puddle/huddle/<random-32-hex-id>/huddle.json`; repeated open returns
one placement. Read-only inspection and existing placement opens remain available
with an unsupported runtime default. A source publication followed by failed
placement admission leaves discoverable files; lost create replies must not cause
automatic creation retries. No owner launches or trigger admissions occur during
creation/opening. Remote profile leases are denied. Application 28.0 adds a
closed-union huddle tab and sidebar creation/opening, including the collapsed rail
and project menus. Session creation trays order Agent, Terminal, Huddle, then Search
in expanded and collapsed forms. Huddle content renders saved nodes/ports/wires, a list/inspector
and ordinary editor source links. The IDE uses shared icon-action island trays,
floating over the full canvas without an opaque toolbar row,
with lifecycle actions right-aligned and Interrupt always visible (disabled when
unavailable). Graph navigation floats at the bottom left; draft-recovery notices
remain right-aligned at the bottom right. The title is already carried by the tab.
One editing panel overlays the graph at a time: the grouped, coloured node catalogue
with a fixed search field, connections, execution settings, or the node inspector.
New catalogue nodes persist the group's colour and matching icon as their appearance.
The node picker has 63 glyphs plus Default, includes every default catalogue icon,
and uses glyphs outside the user/host sets for the remaining slots. Legacy saved
profile glyphs remain readable without occupying picker slots.
Inspector sections use nested islands and shared Puddle dropdowns. Existing shared
tray/overlay animations respect application and system reduced-motion settings.
Validation and dirty-source action blockers use notifications instead of permanent
canvas banners; source conflict comparison remains explicitly accessible.

The whole node body supports dragging and tap-to-inspect; sockets retain wiring.
Names edit inline (Enter/blur commits, Escape cancels); icons open the shared picker
anchored to the node. Explicit node colours tint the surface/outline and carry
through text, icons and ports, independently of host selection accents.
Application 28.34 adds optional bounded `layout.json` `labels` keyed by stable node
id, sharing layout undo/save/conflict handling; label editing requires that host
feature. Labels do not change component contracts or runtime node identity.
Canvas scrollbars stay hidden. Mouse/trackpad swipe, touch pan/pinch, keyboard pan
and Command/Ctrl-scroll use the persisted logical camera. Pinch/modified zoom hold
a fixed anchor and suppress competing pan events, including brief inertial tails;
the PDF/LaTeX preview shares the same input-intent guard. No OS page zoom is triggered
by gestures inside these surfaces. Manifest graph edits now share the source file's
Monaco model, drafts, undo, conditional saves and conflict review. Node creation,
connection selectors, deletion, parameter bindings and appearance controls are
available. Application 28.4 adds pointer/touch node movement, arrow-key movement,
position fields, background panning and fit controls. Positions edit a shared
`layout.json` model with its own undo history; one completed drag is one edit,
and cancelled or stale-layout gestures cannot overwrite source changes. A missing
layout starts as a clean virtual document only after sibling definition validation;
an explicit Save uses `expected_mtime_ms: -1` for exclusive creation. Existing files
still use ordinary conditional saves. Source and layout saves are independent;
their combined save action does not promise a multi-file transaction. Huddle dirty
markers, close review, retained models and transfer/arrangement capture hold both
documents; archive retains both source tabs. Canvas sockets support pointer/touch
dragging and click/keyboard connection creation; selectable wires expose disconnect.
These edits share manifest undo, reject duplicate/incompatible routes and cancel on
concurrent source edits. Connection settings use the shared Puddle toggle for bounded
feedback. Cycles remain editable drafts with normal bounded-feedback
validation before execution. `huddle/view/` retains logical camera coordinates,
zoom, node/edge selection and graph/list mode by transport/profile/layout/pane/tab
and immutable placement identity. Huddles receive the same tab view context as
editors. Same-window moves copy the source view to new pane keys; existing duplicate
views remain independent. Named view state joins desktop capture, detach/dock and
recovery, with no native contract changes. Browser huddle views opt into bounded
sessionStorage (500 entries/1 MiB), throttled writes and pagehide flush; storage
failure retains in-memory navigation. Restore validates the private format and
ignores invalid/obsolete state. Resize/hidden-pane clamping does not overwrite the
desired camera; callbacks are disposed before remount and cannot write into a
different host/profile. Navigation never changes graph/layout source or runtime
state. `canvas/visibility/` culls off-screen islands and wires using the actual
clamped viewport with 200 screen pixels of overscan. Scroll observation coalesces
into one animation frame and disposes its pending callback/resize observer on
unmount. Selected/focused objects and active drag/connection sources stay mounted;
wire control-point hulls retain crossing and backward curves even with both nodes
off screen. Fit graph can render the whole graph; Node list and the connection
inspector still address all objects. Huddle previews, source/revision
review, trigger health and execution history use the shared `Disclosure` chevron
control, retaining native keyboard/expanded-state semantics and lazy preview content.
