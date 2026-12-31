<!--
Rolling changelog for the NEXT release. Governance lives in CLAUDE.md §"Changelog discipline".
On publish: retitle [Unreleased] to [X.Y.Z] — date, archive a copy to
docs/changelogs/CHANGELOG-vX.Y.Z.md, then reset this file to this template.
Past releases: see docs/changelogs/.
-->

# Changelog

## [0.6.0] — 2026-12-20

### Frontend

#### Added

- Typeset Unicode maths in terminal output and Ripple, including expressions such as `z∈ℝ¹⁶` and `vᵢ=C_{θ}(xᵢ)`. Render squared norms and three-row fractions with aligned summation limits. Click an inline formula to see or copy its original text.
- Add “Translucent panels” in Settings → Appearance. Sidebar, text editor and session panels show a softly blurred workspace background by default. Use an 81%-opaque panel fill. The active editor line, sidebar worktree actions, and terminal equation and diagram overlays also let the background show through. Turn it off for solid panels.

#### Changed

- Remove descriptions from the sidebar, layout, translucency and host-focus controls in Appearance, and place Translucent panels directly above Reduced animation and motion.

- Show projects as folders with session activity. Open the home terminal in a centred modal that reattaches to the shell when reopened.
- Group host and project identity beside a wider, centred command palette button on a grey workspace background with a soft accent gradient behind the project name. The project switcher shows each folder in its project colour and keeps its trigger transparent. The command button is transparent at rest. The host link stays transparent and shows its hostname without a tooltip.
- Bring desktop’s Attention island, project disclosures, relative timestamps, and bulk session selection to the mobile Sessions picker. Use the same coloured project folders and blurred surfaces on the remote homepage and workspace, and expose the shared appearance controls in remote Settings.
- Dock the sidebar on any edge and align its controls to the start, centre, end, or stretch them apart. The Session status bar defaults on at the left edge. It shares the session list’s current-project scope and attention order.
- Use compact session rows with right-aligned relative timestamps and a separate, collapsible Attention island for sessions waiting for input. The Archived disclosure stays within the main session panel. Turn off Session activity groups in Appearance for the quiet list. Click a session glyph to select sessions, then right-click the selection to resume, stop or archive it. Session warnings also appear in the context menu. Each project heading can collapse its session rows.
- Give Home project cards a softly blurred background and make the hover fill deeper. Set exposed toolbar groups to light or dark ink from the wallpaper behind them and keep the project and profile accent colours.
- Let long session titles scroll across the full row, including the session icon and warning columns.
- Move New agent, New terminal, and New huddle to the foot of the workspace rail. The actions leave the active sidebar as it is. Start Sessions directly with its list, search from the Sessions icon’s context menu, and omit project labels in the single-project view and dividers in the archived list.
- Right-click a project in the project switcher to create a session, rename the project, change its colour, or open it in a new window. Project context menus in the sidebar and on Home also offer the window action.
- Draw the focused Monaco line with a half-pixel outline.
- Use a 30px editor header and 28px rail buttons in Compact, and 34px and 32px in Comfortable, at default scale. Give the desktop editor an icon-only tool rail with tooltips for Files, Search, Changes, Worktrees and Sessions. Start each tool panel directly with its content. Click the active rail icon to collapse its panel. Opening and closing the panel animate with the editor. Switching tools crossfades their content. Choose Left, Right or Bottom in Settings → Appearance or the rail icon’s context menu to move the rail and panel together. Align tool selectors to the left and session actions to the right when docked at the bottom. Use the default theme background for sidebar, editor and session islands. Each rounded pane contains its floating tabs and editor or session content. Remove the duplicate filename footer. Active tab labels are bold and use the theme accent or the selected host colour. Tabs keep their widths when selected and share the same hover fill. Use the same faint one-pixel line for the tab strip divider and the edges of sidebar panels and editor/session panes. Reduce the Compact file and session tab strip to 30px with 2px vertical padding.
- Remove outlines from the remaining islands and use a transparent workspace bar without vertical dividers. The Projects homepage shares the editor gradient, shows the hostname beside Projects, and groups Open project, Open terminal, Settings and Profile in one toolbar.

- Limit host colour to background tints and accent highlights. Keep default text, borders and primary actions in the theme palette.

- Show the page, project or shared layout name followed by an em dash and the hostname in window titles. Use Editor for unnamed shared layouts and Settings while the settings dialog is open.
- Remove the Ripple setting. Sessions start in full CLI by default and keep individual divider positions.

- Preview each typeface in the UI, terminal and editor font menus beside the size fields. Bundle EB Garamond, Lato, Lora, Source Sans 3, Inconsolata and JetBrains Mono for offline use. Move host styling into Appearance with six gradients, accent- and theme-responsive Victoria Harbour, Vaughan Library (with the Head Master’s House), Club Room (Harvard Mountaineering Club), Bay Bridge, Half Moon Bay (Tunitas Creek Beach at dusk or deep blue twilight), Southwest Face (Alpamayo), Zhangjiajie and Trail Camp (Mt Whitney, with a guyed tent and dark-mode stars) vector wallpapers, and local image cropping. Restore to defaults resets general appearance and preserves host customisation. Host appearance stays outside Settings Sync.

#### Fixed

- Keep shell path expansions such as `$HOME/bin:$PATH` in plain terminal text when detecting inline equations.

- Match the background image crop to the workspace aspect ratio when opening, resizing or resetting the selection.
- Anchor the system colour picker to its custom swatch, including in scrolled Appearance settings.
- Hide other project headings in the Sessions sidebar when “All projects in the session list” is off.
- Keep the live development workspace able to load terminals when the sample preview starts or restarts.
