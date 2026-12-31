# Profiles, workspace motion and settings

[Back to SPEC](../../../SPEC.md)

The collapsed right rail's session island grows only to the available space between
its fixed controls and bottom archive button; overflow scrolls inside that island.
Project groups do not acquire independent outlines or backgrounds. Collapsed project
abbreviations shrink only as needed to show their full text without ellipses, capped
at the normal label size. Recalculate on rail width and UI font changes.

With “All projects in the session list” enabled, the session sidebar keeps every non-archived project visible as a navigation target, including projects with no sessions. Expanded groups use clickable project-name headers; the collapsed rail shows a **≤5-character uppercase abbreviation** within a single content-sized, scrollable session island, with horizontal dividers between projects (the project's stored `abbrev` — chosen at creation, editable with the name in the homescreen card's Edit dialogue — or derived from the name's first five characters when unset) and uses the session's agent or terminal glyph; the label's tooltip shows the full project name. A **double-click** on any project's label opens that label's own MENU — the same one a right-click gives (decision 2026-08-05, replacing the double-click-to-rename of 2026-08-03): renaming is one of several things the menu offers, so jumping straight into the rename editor chose for the user, and the abbreviation editor in particular opened over a 5-character label that gives no hint it is a text field. The double-click's own first click navigates, making that project active; a single click still just navigates; and the editor is one click further in, under "Change project name" / "Change project abbreviation" (commit on Enter/blur, Esc cancels). A project name (header or collapsed label) right-clicks into a menu that starts a **new agent or new terminal in that project** — the same create dialogue the sidebar's fixed controls open, seeded with that project — and, below a divider, **edits the label under the cursor**: "Change project name" on the expanded header, "Change project abbreviation" on the collapsed rail (each menu offers exactly the field that header shows, so neither surface has to host an editor for something it does not display; since 2026-08-05 this menu is also what the double-click opens, making it the one route to the editor). The name also **drags to reorder projects**: while a name drags, every group's session list collapses so only the names reposition, and the drop persists into the same `profileSettings.projectOrder` the homescreen cards drag (one source of truth for project order, both sidebar modes). With `showAllProjectSessions` off, only the current project’s group is rendered.

Profiles are identity, not auth. First load shows a profile picker (create-or-select), remembered in localStorage.

The new-session account picker sorts alphabetically by its displayed `agent-type/account-label`, without changing the profile's configured default account.

### Workspace and inline motion

Project-scoped layout changes, saved-layout changes, project/profile layout mode changes and
dashboard/workspace navigation and the full-screen profile picker cross-fade
outgoing and incoming content together,
using the modals’ fade and gentle growth over 180 ms. Dialogues, popovers, menus, selects and
tooltips themselves appear in 90 ms and leave in 60 ms (`components/ui/overlay-timing.ts`), and a
dialogue’s dimmed backdrop carries no backdrop filter. They grow in from 97 per cent but are
opaque from their first frame, so their rows are readable at once and nothing behind them shows
through (2026-12-29). Inside that opaque surface their content fades in from 80 per cent over
the same 90 ms, the gentle fade `HUMANS.md` asks for. At 80 per cent primary and secondary text
keep 4.5:1 on the first frame, in light and dark and with a preset accent. In a dialogue whose
islands are its children, as Settings, the content of each island fades in the same way, and the
islands themselves stay opaque. A disabled row, such as the current account under “Continue on…”,
is left out of that fade and shows at its own dimmed opacity from the first frame, so it is never
brighter than at rest. The exit and a dialogue’s
backdrop still fade. Outgoing layers are inert,
short-lived visual copies; live editor models and terminal portals retain their
existing lifetimes. Copies never mount browsing contexts, media or interactive
controls. New tabs and their viewing areas fade in; replacing the content of an
existing italic preview slot stays immediate. Activating an existing tab or focusing
another pane is immediate, including across projects in a profile-wide layout.
Closing the active tab retains the content cross-fade to the remaining tab or empty pane.
File-tree Up/Down previews the selected file without moving keyboard focus;
Enter pins it, Space previews it,
and modified/range selection does not open files. Directories retain their
expand/collapse behaviour.

Both session sidebar modes retain inactive project rows inside a height/opacity
accordion, excluding folded rows from focus, selection ranges and drag batches.
Tab fills and hover controls clip to the pane’s rounded edge. Native file/session drops and tab drags unfurl the live
destination from the source row/chip, while whole-pane moves and their neighbours
settle into their new geometry. These animations do not change drop semantics.
Opening/closing the dashboard terminal, Scratchpad creation/editing and Layouts
creation cross-fade their content
while animating actual height, so following controls slide continuously. Reversals
start from the current height. Client or OS reduced motion disables decorative
work and cancels active animations; timers and snapshots are cleaned up.

### Settings

Right-clicking the header host/profile identity opens shared Rename and Change
colour actions. Renaming uses the existing inline editor and store; colour
choices use the same preset/custom picker as Settings and project menus. The host
menu also opens Settings → Host at its Updates section. Ordinary host navigation
and profile-panel clicks retain their existing behaviour.

Host appearance is stored in the connected daemon's profile settings (`hostIcon`,
`hostColour`), so each (host, profile) pair has an independent identity. These keys
are excluded from Settings Sync exports and imports. Host settings offer 63 curated
playful icons, distinct from the 63 profile icons, plus a default server glyph
and the shared theme-aware colour palette. Profile colour, project colour and host accent also
accept a custom six-digit hex colour, selected with the system colour picker anchored to the custom swatch and
seeded from the current choice (custom host accents require protocol 26.5;
custom project colours require 26.6). All three use one shared picker: presets
remain available alongside the custom option, and the default swatch uses a
fixed neutral grey independent of host accents. Project custom colours carry
through cards, the project mark in the header, expanded/collapsed sidebars and mobile labels.
Generated host palettes retain readable text and selection contrast for arbitrary
colours. Host accents change palette values, never the relationships between UI
surfaces: pane frames share the reading surface's `--bg-base` through
the default `--bg-pane` alias, which host palettes never override. Nested trays
use `--bg-tray`. Editor/terminal reading
surfaces use the default `--bg-base` (white in light mode,
deep navy in dark mode) as their colour foundation in both panel modes. The default theme retains its original surface colours.
Preset and custom accents blend island, elevated and tray backgrounds one-third
of the way from their original theme colours to the full accent tint, with nested islands
one further step from the reading surface. A neutral foundation retains depth
even for white or black custom accents. Accented form fields and inactive switches
use the lighter file-hover fill, with a slightly deeper fill on interaction.
Host icon and accent sit in the Host subsection of Appearance. The Background picker opens by default. Abstract, Places, Life and Custom each have a horizontal strip, and groups with multiple wallpapers can expand into a grid. The built-in choices are Soft wash, Aurora, Prism, Orbit, Paper fan, Silk ribbon, Victoria Harbour, Vaughan Library, Club Room, Bay Bridge, Half Moon Bay, Southwest Face, Zhangjiajie, Trail Camp, Man O' War, Alpine Marmot and Capra Ibex. Capra Ibex centres a frontal portrait on a quiet field. Faceted cheeks, a tapered beard and two ridged horns pick up the host accent and theme. Alpine Marmot looks across a granite perch towards snow-streaked ridges, with the host accent in the alpine light and rock shadows. Man O' War follows a Portuguese man o' war across the waterline, with a translucent pleated sail riding the sloping face of a swell and violet tentacles drifting into dark, accent-tinted water below. Trail Camp frames a lone tent below Mt Whitney’s granite walls, with snow along the ledges and host-accented light across the cirque. Guy lines tie the fly to the stakes, and stars appear above the ridge in dark mode. Zhangjiajie layers pine-covered sandstone pillars and valley mist using the host accent and theme. Append future wallpapers within their group. Half Moon Bay looks along the bluffs at Tunitas Creek Beach at dusk, with accent-tinted water and shadows under a peach dusk sky in light mode or a deep blue twilight sky with a muted horizon in dark mode. Club Room depicts the Harvard Mountaineering Club interior with a reading lamp, climbing rope and shelves of expedition journals; the wall and bindings take the host accent while the lamplight stays warm across themes. The Vaughan Library vector scene looks uphill across the lawn at Harrow, with the Head Master’s House beside it on the left, stepped buttresses, accent-responsive brickwork and roof tiles, and Gothic tracery that catches the light at dusk in dark mode. The San Francisco waterfront vector scene frames the Bay Bridge above the pier sheds with a foreground railing and accent-tinted evening light on the bay. The Hong Kong vector panorama looks across Victoria Harbour, with daylight glass or illuminated night façades and reflections following the host accent. The Alpamayo vector landscape looks up the long left ridge towards a corniced summit high on the right, above a fluted wall and fractured glacier using the same theme and host accent as the six gradient presets. Users can add, select, recrop and remove individual uploads in Custom. Removing the active upload selects Soft wash. The crop dialog centres the initial selection at the workspace aspect ratio and preserves that ratio during pointer or keyboard resizing. Moving the crop keeps it within the image. The browser stores the collection, each crop and the active choice per host and
profile in IndexedDB. Restore to defaults sits above Host and resets only general appearance preferences. Every font menu previews each family, with a shared letter and numeral sample for comparison. EB Garamond, Lato, Lora, Source Sans 3, Inconsolata and JetBrains Mono ship locally alongside the Ubuntu families. Host appearance stays outside Settings Sync. Host colour tints the
workspace wash, selected surfaces, accent links and focus rings. Active tabs and
default project folders follow the blue accent token, and selected tool buttons
follow the gold navigation token. Both tokens follow the chosen host accent.
Regular text, border colours, primary actions, reading backgrounds,
syntax and ANSI hues, semantic status colours, explicit project/profile colours,
brand/file artwork and document colours remain independent. Palette changes notify
the existing editor/terminal theme subscribers using resolved hex colours.
The desktop shell caches the last viewed profile's host name, colour and a bounded
outline-glyph snapshot per connection target in `desktop-host-identities.json`.
New Puddle Window uses this presentation even while a host is offline, retaining
the original SSH target for connection and a tooltip; unknown hosts fall back to
the target and server glyph. Only the registered frontend's main frame can update
its own target's entry. The cache contains no credentials or connection authority.
Hold ⌘⌥/ on macOS or Ctrl+Alt+/ on Windows/Linux to blur the existing workspace
and overlay the chosen host glyph above its name in large centred type, enclosed
in a rounded outline with no fill. The overlay has no opaque/tinted replacement background, preserves editor focus, and disappears
immediately when any chord key is released or the window loses focus/visibility.
Key repeat does not toggle it. The binding is customisable in Hotkeys; entrance
motion respects reduced motion and dismissal has no exit animation.
Without a chosen accent the original theme returns, including gold navigation
selection. The palette is cleared when leaving the host/profile.
The existing extensible profile-settings API stores these optional fields without a
migration; older clients preserve them without displaying them.
