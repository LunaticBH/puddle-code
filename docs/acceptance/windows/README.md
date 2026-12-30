# Detached desktop windows

Implementation and macOS headless verification complete, 2026-11-08. Design intent is in
[the original design](../../history/windows.md). This document records delivered code and
verification; pending items are not support claims.

The user set completion to implemented behaviour plus headless testing on macOS
on 2026-11-08. Interactive OS/platform checks remain a separate manual acceptance
list. Do not launch visible native tests while the user is working on the laptop.

## Completion audit and headless verification

The requested implementation is complete under that scope. Existing workspace,
pane, editor, terminal, sidebar and layout components are reused; window lifetime,
ownership and recovery are coordinated by the desktop shell. The audit found no
remaining feature implementation stub or missing requested action.

| Requirement | Implemented and verified evidence |
| --- | --- |
| File/session/pane windows and stripped chrome | Shared Workspace/Shell presentation, existing context menus and transfer projections; headless file-menu, pane-return and session-effects cases. |
| Add files/sessions and dock panes | Native drag references and the shared transfer coordinator; headless file/tab/session drops, pane drag and menu return preserve drafts, selections and reload state. |
| Dedicated projects and return/navigation | Unique project ownership and shared route interception; project-layouts/catalogue checks exercise extraction, drag return, atomic source closure and host reload; desktop project/navigation tests cover retained returns and profile isolation. |
| Host-independent lifetime and recovery | One connection per host, window-specific working sets and startup recovery; desktop lifecycle/host/persistence tests cover host closure, refresh, changed origins, interrupted commits and independent detached windows. |
| Safe ownership/draft handoff | Revisioned prepare/accept/commit, observed lost replies and final retirement checks; transfer/state tests cover cancellation, renderer loss, conflicts, late edits, scope rejection and durable failures. |
| Save/load window configurations from host only | Shared versioned arrangement storage, host-only capture/apply and Layouts UI; headless handshake, catalogue and project-layout tests plus migration/HTTP tests cover repeated loads, legacy layouts, dirty preservation, scope and rollback. |
| Names, shared effects and ordinary browser behaviour | Project/file/session-only workspace titles, coordinated notifications/update ownership; title/effect tests, session-effects and ordinary browser layout/drag/workspace/component checks. |
| Hierarchical code and implementation record | Desktop `windows/`, web `features/windows/`, shared `desktop/windows/` and matching test groups; this document, SPEC and changelog describe delivered behaviour and limits. |

Final checks on macOS arm64:

- **1,271 tests in 173 files**: complete desktop and web Vitest projects.
- **150 tests in 19 files**: shared contracts plus isolated named-layout HTTP and
  SQLite migration tests. No daemon service was launched.
- **13 headless Chromium cases**, completed in batches: pane return, pane drag
  with layout handshake/rollback, file menu, file/tab/session drops, session
  effects and detached ownership handover, project layout application/repeated
  loading, Layouts catalogue, ordinary browser layouts, pane dragging, workspace
  transitions and responsive editor/notebook/PDF components.
- Desktop/web TypeScript and production builds passed. Web build reports the
  existing large-chunk advisory. Repository ESLint, formatting and colour-token
  checks passed.

Reproduce the browser coverage against a separately running UI-only preview:

```sh
PREVIEW_URL=http://127.0.0.1:5188/ pnpm --filter @puddle/web test:windows:headless
```

The runner is `web/test/windows/headless/acceptance.mjs`; optional case-name
arguments run a subset. It uses strictly headless Chromium, real renderer
components and desktop coordinators, and synthetic native bridges. It opens no
Electron windows, moves no OS pointer, and launches no daemon. The preview port
is configurable. The first batch passed pane cases; a fixture-option mismatch
for file drops was corrected in the runner, then every remaining case passed.

Interactive/platform evidence remains separate below. Undo history and live DOM
identity do not cross renderers; dirty text and supported view state do. These
existing documented limits do not imply missing requested window functionality.

## Evidence by topic

- [Window ownership and persistence](foundation.md)
- [Verification record](verification.md)
- [Layouts, host effects and native lifecycle](effects.md)
- [Tab closure, duplicate views and draft recovery](closure.md)
- [Transfers, interruptions and recovery](transfers.md)

## Deferred interactive and platform acceptance

These preserve the original roadmap's broader acceptance checklist. Under the
user's updated completion scope, they are follow-up manual/platform checks rather
than blockers for implementation and headless verification. Many have partial
automated or historical native evidence above; do not infer untested OS behaviour
from a synthetic bridge or headless browser.

1. Open files, sessions, full panes, and projects using their context menus.
   Confirm exact chrome, tab order, active selection, and ordinary editor,
   terminal, notebook, preview, compilation, and sidebar actions.
2. Drag files/sessions into pane windows; dock panes into host/project windows;
   dock projects into their host. Cancel transfers and reject other hosts and
   incompatible profiles. Exercise the equivalent keyboard/menu return action.
3. Navigate to a detached project through cards, sidebars, palette, deep links,
   and notifications. Focus the existing window without duplicates. Close it,
   then navigate normally with its latest workspace state.
4. Close the host window, retaining only project/pane windows. Keep editing and
   terminal input working; refresh the connection and exercise authentication
   prompts. Reopen the host without another frontend connection.
5. Transfer dirty and untitled files, duplicate views, notebook editors,
   source/preview pairs, and terminals. Verify text, view state, no accidental
   save, no repeated execution, and unchanged runtime identity. Record tested
   undo-history and terminal viewport continuity explicitly.
6. Interrupt each handoff phase: cancel, crash either renderer, lose an
   acknowledgement, and quit the app. Recover one ownership outcome without
   losing drafts or removing an unaccepted source.
7. Command-Q and relaunch, force interruption, machine restart, SSH disconnect,
   and daemon replacement with only detached windows open. Respect existing
   auto-resume and distinguish process survival from conversation recovery.
8. Save/load project and profile arrangements from a host window, including old
   layouts, repeated loads, mixed-project panes, dirty-work cancellation, offline
   hosts, missing resources, changed frontend ports, and unrelated hosts/profiles.
9. Exercise notifications, update offers, menus, traffic lights, window drag,
   focus, fullscreen, monitor removal, keyboard navigation, themes, accents,
   density, and reduced motion on each supported desktop platform.
10. Confirm browser/mobile regressions are absent. Measure idle and active
    resource use as windows are added, including duplicate notifications/pollers.

Record platform/build, exact procedure, observed result, and anything untested for
each native run. Mocks and unit tests do not establish native drag or OS recovery.


## Huddle content increment

Application 28.0 adds huddle tab identities and desktop recovery format 4, migrating
format-2/3 working sets. The preload advertises `windows.huddles`; older shells
refuse huddle-containing seeds before restoring or writing them. Huddle tabs carry
placement identity through project partition, pane/tab transfers and active-session
restoration, without terminal keep-alive or PTY attachment. Initial evidence and
remaining huddle view-state/IDE work are in [huddle acceptance](../huddle/README.md). Historical
format-3 evidence above describes those earlier increments; native OS acceptance
has not been rerun for huddles.

Huddle manifest drafts now participate in the shared buffer ownership policy.
`tabHoldsFile` identifies the implicit `huddle.json` view for transfer partition,
arrangement distribution, orphan recovery and pane-close review; explicit source
tabs or duplicate graph views retain their shared copy. Unit tests cover these
projections and capture. All 13 existing headless cases passed after this change;
the huddle editing browser fixture covers duplicate-view/final-view close review.
The `huddle-transfer` headless case now passes through the real renderer and
transfer coordinator with a synthetic native bridge. It preserves dirty manifest
text, captured baseline, zoom and node selection, and rejects stale peer/external
source saves until fresh conflict review. See [huddle acceptance](../huddle/README.md) for
the exact scope. Lost source commit and destination accept replies now recover
through observation without repeating the huddle move; destination reload keeps
its dirty source and graph view. The same flow now crashes the destination Chromium
renderer after ordinary background persistence, then restores a newer unsaved draft,
camera and selected node in a fresh renderer under the same window identity.
It verifies unchanged retained content across the crash and subsequent peer/external
conflict handling, without a graceful-close checkpoint or execution request.
The synthetic shell invokes the real command/effect/drag/transfer disconnection
boundaries. Native Electron crash handling and OS interaction remain separate
acceptance requirements.
