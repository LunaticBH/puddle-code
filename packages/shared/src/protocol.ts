import { unreadPeerLacksOfficialFeature } from './fork/legacy.js';

/**
 * The communication-protocol version — NOT the app version (SPEC §6,
 * "Protocol versioning and compatibility").
 *
 * Same `major` ⇒ CLI/UI and daemon are compatible in both directions; an
 * older daemon `major` requires approval to update it. Bump rules
 * live in PROTOCOL.md at this package's root — read it before changing any
 * schema in this package.
 */
// 6.0 (2026-07-15): major bumped with no schema shape change, on purpose —
// forces every connected daemon to hit a major mismatch on the next handshake
// and auto-upgrade onto this release (see PROTOCOL.md, "The rule").
// 6.1 (2026-07-15): additive — `Session.osc_title` (the terminal-title
// "sequence" name) and the `renamed` message's `osc_title` field, plus the
// profile setting `tabTitleTemplate` (a loose key).
// 6.2 (2026-07-15): additive — POST /api/sessions/:id/unarchive (archive is now
// a reversible hide, not a teardown), and the profile setting `restartTemplate`
// (a loose key) for the resume-after-restart launch text.
// 7.0 (2026-07-17): breaking — workspace ui_state re-keyed from (project,
// profile) to profile alone (the editor area is shared across projects):
// GET/PUT /api/projects/:id/state moved to /api/profiles/:id/state, with no
// cross-profile seeding.
// 7.1 (2026-07-18): additive — the profile setting `sessionDefaults` (a loose
// key): per-kind seed defaults for the new-session modal (base branch,
// separate branch, separate directory).
// 7.2 (2026-07-20): additive — tree entries carry an optional `symlink` flag,
// and a symlink's `type` now reports its resolved target kind (`dir`/`file`)
// so symlinked directories are explorable; `symlink` stays reserved for a
// broken or worktree-escaping link. Old clients ignore the field and already
// handle the `dir`/`file` values.
// 7.3 (2026-07-20): additive — the Scratchpad endpoint group
// (GET/POST/PATCH/DELETE /api/scratchpad): a per-profile bank of prompts/notes,
// each project- or profile-scoped, plus the loose `right_panel` ui_state key
// selecting the right sidebar's sessions/scratchpad view.
// 7.4 (2026-07-20): additive — a profile carries an optional `icon` (lucide
// name) and `icon_colour` (theme-colour key); both settable via PATCH
// /api/profiles/:id. Old clients ignore the fields and render the default glyph.
// 7.5 (2026-07-20): additive — the `home` PTY stream (a project-less shell in
// the daemon host's home directory; `spawn-shell` on it reuses the live shell)
// and the `kill-shell` client message (terminate a shell term, never the agent).
// 7.6 (2026-07-21): additive — the profile setting `hotkeys` (a loose key):
// per-profile keyboard-shortcut overrides (action-id → binding string).
// 8.0 (2026-07-21): major bump with NO schema change, on purpose — forces every
// connected daemon to hit a major mismatch on the next handshake and auto-upgrade
// onto this build (see PROTOCOL.md "The rule"; mirrors the 6.0 bump). Rolls up the
// additive 7.x features whose daemon-side code an older 7.x install still lacks.
// 9.0 (2026-07-24): captured session environment (SPEC §4). Additive surface —
// GET/DELETE /api/sessions/:id/env (captured var names + byte sizes, never
// values) and the profile setting `captureSessionEnv` (a loose key, default
// true) — but bumped major by decision: the release also changes daemon-side
// PTY behaviour (shell hook injection, OSC 7733 stripping), so every connected
// daemon must auto-upgrade onto this build rather than sit on 8.x.
// 9.1 (2026-07-24): additive — editor tab refs carry an optional `view`
// ('source' | 'preview') so a markdown/HTML tab's rendered-preview mode
// persists in `ui_state.layout_tree` (SPEC §8). Old clients/daemons ignore or
// round-trip the field (the snapshot is a loose object).
// 9.2 (2026-07-27): additive — config.json gains `displayName` (a user-chosen
// host label, editable in Settings → Host) and GET /api/host reports it as an
// optional `displayName` the UI prefers over the OS hostname; the upload route
// (POST /api/worktrees/:sid/upload) now honours relative paths in multipart
// filenames, creating intermediate directories, so folder drag-and-drop works
// (old daemons flatten to basenames — the UI feature-detects via this minor).
// Also in 9.2: the retired `ui_state.right_panel` key (the Scratchpad left the
// right sidebar for a top-bar popover) went optional-without-default, so the
// daemon stops injecting `'sessions'` into every stored snapshot; peers in
// both directions tolerate its presence and absence.
// 9.3 (2026-07-28): additive behaviour — POST /api/sessions/:id/archive now
// accepts a LIVE session (the daemon kills it as part of archiving) and is
// idempotent on an archived one, instead of 409ing `session_live`. No shape
// change; a newer UI on a 9.2 daemon degrades to the old conflict toast.
// 9.4 (2026-07-28): additive — POST /agent-signal (outside /api: nonce-gated,
// no bearer), the agent-hook status side-channel. The daemon injects
// PUDDLE_AGENT_SIGNAL_URL/_NONCE into agent PTYs; hook processes report
// working/waiting_input, which overrides the regex detector once seen.
// 10.0 (2026-07-28): major bump with NO further schema change, on purpose —
// forces every connected daemon to auto-upgrade at the next handshake (see
// PROTOCOL.md "The rule"; mirrors the 6.0/8.0 bumps). This release changes
// daemon-side behaviour the UI silently depends on — hook-driven status
// detection (a 9.x daemon leaves sessions stuck green) and archive killing
// live sessions — so no daemon may sit on 9.x. Ships the unreleased 9.3/9.4
// additions above.
// 10.1 (2026-07-28): additive — optional computed `stale_running` on the
// session shape: a `running` agent whose transcript has been quiet for over
// an hour, advisory only (the UI hints, the daemon never intervenes).
// 10.2 (2026-07-31): additive — the read-only worktree routes (GET tree /
// file / media / download) accept an optional absolute `?root=` override for
// the explorer's parent-directory browsing (mutations and PUT never do), and
// `editorTabRefSchema` gains the matching optional `root` + `external` kind.
// 10.3 (2026-07-31): additive — profile-scoped untitled drafts (SPEC §8):
// POST/GET/PUT/DELETE /api/profiles/:id/untitled[/:name], plus the `untitled`
// editor-tab kind whose `session` is the nil uuid (worktree-agnostic).
// 10.4 (2026-07-31): additive — PUT /api/worktrees/:sid/file now accepts the
// `?root=` override (10.2 introduced it read-only): `external` tabs are full
// editors, saving to the absolute file their GET read. The fs mutation
// routes still never take a root.
// 10.5 (2026-07-31): additive — GET /api/agents entries gain optional
// `binary` (the executable the adapter spawns) and `available` (whether it
// resolves on the daemon's PATH). An unavailable agent is rejected up front
// with 424 `agent_not_installed` on login, session create/resume and migrate,
// instead of spawning a PTY that dies silently. Older daemons omit both
// fields and the UI then assumes available.
// 10.6 (2026-07-31): additive — POST /api/sessions/:id/handoff {account_id},
// the tier-2 cross-agent continuation (SPEC §5). Unlike /migrate it returns a
// NEW session: one created in the source's worktree and branch on a different
// agent, seeded with a briefing built from the source's transcript plus the
// branch's commits and status. The source session is left untouched and the
// pair is linked by `handed_off_to` / `handed_off_from` events.
// 10.7 (2026-07-31): additive — the `notice` WS server message: a failure the
// user must SEE (an agent or shell exiting non-zero without being asked to),
// carrying the process's own last output as `detail`. Broadcast to every
// status subscriber, not just clients attached to the stream, and surfaced as
// a toast. Older clients ignore the unknown `t` per PROTOCOL.md wire rule 1.
// 11.0 (2026-08-01): major bump with NO further schema change, on purpose —
// forces every connected daemon to auto-upgrade at the next handshake (see
// PROTOCOL.md "The rule"; mirrors the 6.0/8.0/10.0 bumps). This release
// changes daemon-side behaviour the UI silently depends on: three new agent
// adapters, the tier-2 hand-off endpoint, `agent_not_installed` refusals with
// the `binary`/`available` fields the accounts UI gates on, and the `notice`
// message that carries agent and terminal failures to the user. A 10.x daemon
// serves none of it and fails quietly rather than visibly — an unavailable
// agent would still read as "logged out" — so no daemon may sit on 10.x.
// Ships the 10.5/10.6/10.7 additions above.
// 11.1 (2026-08-02): additive — POST /api/sessions accepts an optional `cwd`
// on TERMINAL sessions (a worktree-relative directory the shell starts in,
// backing the file tree's "Open Terminal in Directory"), and the session shape
// reports it back as an optional nullable `cwd`. Confined to the worktree by
// the same guard the file routes use, and rejected outright on an agent
// session. PERSISTED (migration 017), so a resume returns to the directory.
// 11.2 (2026-08-03): additive — the ui_state snapshot gains `layout_mode`
// ('profile' | 'project', absent = profile) and `project_layouts` (project id
// → { layout_tree, active_session }), backing the client's project-based
// layout setting (SPEC §11): with it on, each project keeps its own tiling
// tree while the profile row still carries the whole snapshot. Both keys are
// optional-with-default, and the snapshot is a loose object, so old peers
// round-trip them untouched.
// 12.0 (2026-08-03): major bump with NO schema change beyond 11.2's additive
// keys, on purpose — forces every connected daemon to auto-upgrade at the
// next handshake (see PROTOCOL.md "The rule"; mirrors the 6.0/8.0/10.0/11.0
// bumps). Strictly, an 11.x daemon would keep working — project-based layout
// is client-driven, and the loose ui_state schema round-trips the new keys as
// unknown fields — but that tolerance is exactly what this bump retires as a
// long-term dependency: after it, every daemon PARSES `layout_mode` and
// `project_layouts` (validating slices instead of carrying them blind), and
// no deployment lingers on early 11.x. Ships the 11.1/11.2 additions above.
// 12.1 (2026-08-03): additive — projects gain an optional `abbrev` (≤5 chars,
// stored uppercase; nullable — null derives the collapsed-rail label from the
// name as before). Accepted on POST /api/projects and PATCH /api/projects/:id,
// reported on the project shape. Older daemons omit it and the UI derives.
// 12.2 (2026-08-03): additive — the saved-layouts endpoint group
// (GET/POST/PATCH/DELETE /api/layouts): named snapshots of the centre tiling
// tree, each profile- or project-scoped like the Scratchpad, backing the
// top-bar Layouts popover. The ui_state snapshot and each `project_layouts`
// slice gain an optional-with-default `layout_ref` (the saved layout the live
// layout was last loaded from or saved as); old peers round-trip it untouched.
// 12.3 (2026-08-03): additive — the worktree fs MUTATION routes (POST
// create/rename/copy/delete) and POST upload now accept the same optional
// absolute `?root=` override the read routes have taken since 10.2 (and PUT
// file since 10.4). Every `path`/`from`/`to`/`dir` is then relative to that
// root, guarded by the unchanged `containedPath` check against it, and the
// response's `path` is relative to it too. This makes the parent-directory
// browse tree the SAME tree as the worktree's — create/rename/delete/
// clipboard/drag-move/upload all work above the worktree (SPEC §8). An older
// daemon IGNORES the param and would resolve those paths against the
// WORKTREE, silently mutating the wrong files, so the UI gates every browse-
// tree mutation on this minor (the same stance browse entry takes on 10.2).
// 12.4 (2026-08-03): additive — a **directory target** for the worktree routes.
// The NIL uuid in place of `:sid` means "no session": the route then works
// against the absolute `?root=` it is given, which is what lets the left
// sidebar bind to a project's own repository directory instead of showing
// nothing at all in a project whose sessions are archived, or which has none
// yet, or which simply has none in focus (SPEC §8). `root` is required with
// it; a real session id is unaffected. In the same bump the GIT inspection
// routes (diff/git-status/file-at/log/show) start HONOURING `?root=`, which
// they had ignored since 10.2 — a `base` diff against a directory target
// compares with the default branch of the repo registered at that path (else
// `HEAD`, so it reads as "nothing ahead" rather than erroring). No persisted
// shape changed: the nil uuid is already a valid `sessionId` (the untitled
// convention, 10.3), so an `external` tab opened from a project directory
// round-trips on any client. An older daemon 404s the nil session id and
// ignores `root` on the git routes — it would answer with the WRONG
// repository's status — so the UI gates the whole project-directory binding on
// this minor, exactly as browse entry gates on 10.2 and browse mutations on
// 12.3.
// 13.0 (2026-08-03): major bump with NO schema change beyond 12.4's additive
// keys, on purpose — forces every connected daemon to auto-upgrade at the
// next handshake (see PROTOCOL.md "The rule"; mirrors the 6.0/8.0/10.0/11.0/
// 12.0 bumps). The 12.4 directory-target behaviour the project-directory
// sidebar binding depends on (the nil-session route and `?root=` on the git
// inspection routes) is daemon-side code an older 12.x install simply lacks:
// it 404s the nil id and answers git questions about the wrong repository.
// Rather than lean on the client's feature gate to hide the binding forever,
// this bump retires early 12.x as a dependency so every deployment serves it.
// Ships the 12.1/12.2/12.3/12.4 additions above.
// 13.1 (2026-08-05): optional `hint` on the login response — adapter guidance
// the login dialogue shows verbatim. Added for Claude Code's full-TUI login
// (the TUI sits in a REPL after sign-in, so the user must be told how to
// leave it). Additive; older daemons simply omit it.
// 14.0 (2026-08-06): major bump with NO schema change beyond 13.1's additive
// `hint`, on purpose — forces every connected daemon to auto-upgrade at the
// next handshake (PROTOCOL.md "The rule"; mirrors 6.0/8.0/10.0/11.0/12.0/
// 13.0). The login flows this release fixes are DAEMON-SIDE behaviour a
// client cannot feature-detect or work around: a 13.x daemon still spawns
// `claude auth login` (no method picker — subscription only) and `codex
// login` (a browser + localhost callback on the daemon host, i.e. an empty
// panel from any remote frontend), trusts exit-code 0 instead of verifying
// via the agent's own auth status, and sends no login `hint`. Retiring 13.x
// makes the first-run-TUI login the flow every deployment serves.
// 14.1 (2026-08-06): `theme` client WS message — the client's resolved
// terminal fg/bg, so the DAEMON answers agents' OSC 10/11 colour queries
// (which fire at spawn, before any viewer attaches — a viewer-side answer
// misses them and auto-theming agents fell back to dark). Additive: a 14.1
// client feature-detects and keeps viewer-side answering on a 14.0 daemon.
// 14.2 (2026-08-06): `terminalAppShortcuts` in profileSettings (default true)
// — whether app shortcuts win over a focused terminal. Additive; the loose
// settings object means older daemons store and echo it untouched.
// 15.0 (2026-08-09): editor tab refs' `view` gains the `linked` value — a
// rendered preview that retargets to the most recently active renderable tab
// (SPEC §8). Major, not minor: `view` is a CLOSED enum inside the validated
// ui_state snapshot, so a 14.x daemon does not ignore the new value — it
// REJECTS any PUT /api/profiles/:id/state whose layout tree carries a linked
// tab, and every workspace save from a newer client would then fail. The
// major forces those daemons to auto-upgrade at the next handshake instead.
// 15.1 (2026-08-09): additive — the `account` WS server message (an account's
// `logged_in` flag changed), broadcast to status subscribers. The daemon only
// records the flag after the adapter's own auth check answers — asynchronously,
// after the login PTY has exited and the dialog has closed — so without a push
// the accounts UI showed a stale badge until an unrelated refetch. Older
// clients drop the unknown `t` per PROTOCOL.md wire rule 1. Also in this
// release (config-file semantics, not wire): `autoResume` now defaults to
// TRUE, with config version 3 migrating a pre-3 `false` — the old
// written-back default — exactly once.
// 15.2 (2026-08-09): additive — GET /api/worktrees/:sid/resolve answers for
// the whole daemon host, not just the worktree: a file outside it returns
// external-tab coordinates (`root` + `path` relative to it), a directory
// returns `kind: 'dir'` with its absolute path (the UI binds the file tree
// there as a pinned browse), and `~` expands against the daemon host's home.
// Both response fields are optional; a 15.2 client on an older daemon simply
// never sees outside paths or directories underlined (the old 404s stand).
// The reverse skew (an old UI on a 15.2 daemon) would mis-open a directory
// link as a file tab — accepted: the CLI serves the UI and upgrades the
// daemon in lockstep, so only a stale browser tab can skew.
// 15.3 (2026-08-11): additive — repository-aware source control under every
// worktree/directory target: discovery/status for the owning repository,
// ignored nested repositories, and recursive submodules; literal confined
// stage/unstage/commit/fetch/pull/push mutations; index and HEAD-baseline file
// reads; staged/unstaged diff areas; and optional `git_area` on diff tabs.
// New clients feature-detect this minor and keep the 15.2 read-only Changes
// view when connected to an older daemon.
// 16.0 (2026-08-13): editor tab refs' closed `view` enum gains `locked` — a
// linked rendered preview that also follows the active renderable tab's
// normalised vertical scroll position (SPEC §8). Major, not minor: a 15.x
// daemon rejects a ui_state PUT containing the unknown enum value instead of
// safely carrying it, so the handshake must upgrade the daemon before any
// workspace can persist this mode. Scroll positions themselves remain
// transient browser state and add no wire shape.
// 16.1 (2026-08-13): additive — a resolved directory inside the current
// worktree/directory target carries optional `relative_path`, allowing the
// command palette's Open path action to reveal and expand it in the existing
// Files tree instead of replacing that tree with a pinned external browse.
// 16.2 (2026-08-15): additive — GET /api/sessions/:id/env entries carry the
// optional captured `value`, allowing the authenticated frontend to copy it by
// clicking the variable name. Older daemons omit it and the UI leaves those
// names non-interactive; older clients ignore the unknown response field.
// 16.3 (2026-08-16): additive — POST /api/worktrees/:sid/transfer copies or
// moves one entry from an explicitly identified source filetree into the
// URL-addressed destination filetree. New clients keep same-tree paste on the
// old copy/rename routes and hide only cross-tree paste on older daemons.
// 16.4 (2026-08-22): additive — native conversation catalogue metadata on
// Session, POST /api/projects/:id/conversations/refresh, lifecycle agent
// signals, session-switched / sessions-changed WS messages, and optional
// structured error details for already-live conversation conflicts.
// 17.0 (2026-08-23): major release bump — force every connected daemon to
// upgrade before using the 0.1.0 native conversation runtime.
// 17.1 (2026-08-28): additive — daemon-host compilation provider discovery,
// on-demand/eager compilation, generated artefact descriptors and LaTeX
// inverse SyncTeX navigation. Editor tabs may also retain their compilation
// mode and producing provider so restored tabs preserve their behaviour.
// 17.2 (2026-08-28): additive — compilation failures may include bounded
// compiler output and normalised source diagnostics for expandable notices
// and editor markers.
// 17.3 (2026-08-28): additive — project-scoped, canonical-file compilation
// command settings, with independent manual/eager overrides and provider-owned
// command templates/placeholders.
// 18.0: separate browser authorisation and host-controlled connection leases.
// 18.1: additive — authenticated frontend-local remote-access administration.
// 19.0: remove email login and move frontend pairing invitations to remote protocol 2.
// 19.1: additive — local/SSH registration deletion with connector capability discovery.
// 20.0: desktop-initiated account registration with a browser-approved, hashed handoff.
// 21.0: host-authenticated retirement of deleted/replaced remote registrations.
// 21.1: additive — bounded JSON file assets for remote previews.
// 21.2: additive — connector image-upload capability and bounded upload operations.
// 21.3: additive — accept an empty repository default to follow the clone's current branch.
// 22.0: profile-scoped remote registrations and host connection authority.
// 22.1: additive — transient foreground-agent icon hints on terminal sessions.
// 22.2: additive — notification focus preference; native desktop delivery diagnostics.
// 22.3: explicit agent-notification events include terminal agents and process exits.
// 22.4: opt-in background Web Push through the approved profile connector.
// 22.5: bounded conversation previews and exact session destinations in notifications.
// 23.0: local/SSH puddlang runs, exact agent turns and profile-bound run history.
// Intentional major release boundary: upgrade clients/hosts together for puddlang.
// 23.1: per-agent interactive/scripted modes and correlated native turn signals.
// 24.0: rename the scripted execution mode to headless; no legacy wire alias.
// 24.1: optional desktop notification subtitles for host/project and session headings.
// 24.2: authenticated local-frontend file-manager discovery and reveal requests.
// 24.3: optional compilation-provider action distinguishes code runs from builds.
// 24.4: profile language defaults and inherited per-file compilation commands.
// 24.5: optional project colours drawn from the profile icon palette.
// 24.6: daemon-owned notebook kernels and explicit kernel lifecycle controls.
// 25.0: programming-language runs always compile and execute in a terminal.
// 25.1: Python environment discovery/selection and explicit notebook package installation.
// 25.2: bounded interactive notebook cell execution, live results and input replies.
// 25.3: bounded kernel completion and inspection for notebook cell editors.
// 25.4: bounded widget state, live comms and exact kernel-generation ownership.
// 25.5: local/SSH storage diagnostics and explicit unsaved runtime metadata.
// 25.6: configurable bulk terminal-log retention, preserving restoration tails.
// 25.7: bounded local/SSH host-update requests on the existing private control channel.
// 25.8: optional fresh adoption observation on exact private host-update status requests.
// 25.9: bounded read-only connector manager inspection on existing private host IPC.
// 25.10: explicit daemon-owned interruption approval tied to exact update inspection.
// 25.11: explicit local/SSH recovery verification without replaying component commands.
// 25.12: explicit host-update continuation and recorded recovery inspection.
// 25.13: authenticated frontend-local host-update preparation, review and explicit actions.
// 25.14: optional host version/release catalogue and host-only update invalidations.
// 25.15: placement-scoped runtime inspection and exact reviewed restart.
// 25.16: labelled recorded frontend update inspection while the daemon is unavailable.
// 25.17: explicit frontend continuation through participating local/SSH recovery helpers.
// 25.18: trusted local/SSH removal inspection and explicit service restoration.
// 25.19: trusted host removal with exact offline runtime disposition and remote disablement.
// 25.20: bounded host purge and explicit runtime lifetime presentation/update checks.
// 26.0: exact host-approved remote-device maintenance authority and bounded update controls.
// 26.1: explicit profile-authorised read/discard of retained programme outcomes.
// 26.2: opt-in per-component release catalogue; legacy strict responses remain unchanged.
// 26.3: opt-in revision-aware notebook execution observation.
// 26.4: exact per-file Git restore with explicit untracked deletion consent.
// 26.5: optional six-digit hex host accents alongside the existing preset keys.
// 26.6: optional six-digit hex project colours alongside the existing preset keys.
// 26.7: private desktop window identities, revisioned working sets and transfer records.
// 26.8: private desktop lifecycle checkpoints and staged pane-window handoff.
// 26.9: private desktop tab-window lookup and exact-window tab activation.
// 26.10: optional private desktop reload with a durable window checkpoint.
// 26.11: private desktop docking plans, staged destination commands and empty-source retirement.
// 26.12: single-use native pane drag offers and source-directed docking commands.
// 26.13: private native tab drag offers, positioned tab handoff and scoped companion drags.
// 26.14: private project transfer planning and durable returned-project records.
// 26.15: optional native project-window controls and shared project navigation.
// 26.16: registered native project dragging and atomic live project return.
// 26.17: optional portable window arrangements in saved-layout records.
// 26.18: coordinated native layout capture and atomic multi-window recovery transactions.
// 26.19: renderer seal, stage, verify and outcome commands for native layout arrangements.
// 26.20: coordinated native arrangement apply, renderer planning and outcome observation.
// 26.21: native host-effect ownership and bounded notification claims.
// 26.22: private pane-window tab review followed by a guarded final checkpoint.
// 26.23: frontend terminology with legacy private host-update command normalization.
// 27.0: huddle is a third session kind with a project/worktree definition identity.
// Older closed session-kind readers require a coordinated frontend/daemon update.
// 27.1: local/SSH inactive huddle creation, discovery, inspection and placement opening.
// 28.0: huddle tabs extend the closed workspace content union; upgrade frontend/daemon together.
// 28.1: revision-checked inactive huddle source saves (local/SSH only).
// 28.2: local/SSH huddle lifecycle commands, runtime observation and bounded history.
// 28.3: materialise editable huddle agent-node templates without activating a graph.
// 28.4: expected_mtime_ms -1 exclusively creates an absent file; huddle layout drafts.
// 28.5: optional local readout delivery declarations in huddle component contracts.
// 28.6: explicit captured readout observation and supporting history/runtime projections.
// 28.7: local custom trigger subscription declarations and opt-in source health.
// 28.10: exact active huddle revision inspection and saved-source comparison.
// 28.11: captured source reads and source-preserving digest-checked huddle saves.
// 28.12: local/SSH recorded huddle owner catalogue and retained-ledger history reads.
// 28.13: recorded huddle revision/source inspection without a connected owner.
// 28.15: explicit huddle reboot recovery and opt-in recorded recovery target.
// 28.16: explicit huddle auto-start setting and armed reboot recovery at host startup.
// 28.17: optional read-only huddle trigger health and accepted backlog inspection.
// 28.18: explicit huddle crash recovery using retained Linux cgroup-v2 descendant proof.
// 28.19: bounded automatic huddle recovery following authoritative owner-loss reconciliation.
// 28.20: opt-in native confirmation of huddle asks within their original execution.
// 28.21: explicit readout observation from a cleanly stopped retained huddle.
// 28.22: editable worktree report readout with no-overwrite publication and observation.
// 28.23: private integration secret references for declared huddle parameters.
// 28.24: same-boot huddle recovery from verified macOS resource coalition retirement.
// 28.25: editable flow node templates through the existing component installer.
// 28.26: duplicate reviewed saved huddle source into a fresh inactive placement.
// 28.27: optional manual/review-loop starters on inactive huddle creation.
// 28.28: monthly/yearly calendar-date built-in (requires runtime calendar-2).
// 28.29: per-trigger queue/coalesce/drop policies (runtime admission-1).
// 28.30: editable built-in copies and host-backed trigger scripts.
// 28.31: explicit static huddle module and contract-fixture validation.
// 28.32: opt-in recorded agent identities in live and retained huddle operation history.
// 28.33: explicit retained trigger-input inspection for a selected huddle execution.
// 28.34: optional display-only node labels in huddle layout metadata.
// 28.35: compact project catalogues avoid transferring full session lists for dashboard counts.
// 28.36: optional desktop profile registration and profile-scoped notification claims.
// 28.37: profile and account command flags for agent launches.
// 28.38: session responses carry an optional last observed prompt timestamp.
// 28.39: optional terminal history pages, SSH redraw encoding and ranged media previews.
// 28.40: predictive terminal scrollback.
// 28.41: adaptive SSH output pacing.
// 28.42: incremental terminal reattachment.
// 28.43: compact workspace overviews.
// 28.44: SSH worktree invalidations.
// 28.45: optional media thumbnails.
// 28.46: independent SSH bulk forwards.
// 28.37 to 28.46 belong to upstream, and this minor follows upstream's alone. The fork's own wire
// changes follow the fork protocol counter (fork/protocol.ts, docs/roadmap/fork-protocol-counter.md),
// listed below as fork entries. Fork n is what application minor n meant for n from 47 to 120, and
// pre-merge fork builds reported those features under minors 37 to 109 before 2026-12-30.
// fork 47: profile setting transcriptRetentionDays, the agent transcript retention floor.
// fork 48: profile setting sharedAgentConfig, one shared agent config per profile.
// fork 49: shared config apply, adopt and reset routes with name-and-state reports.
// fork 50: shared config item digests and optional expected digests on adopt and reset.
// fork 51: optional limit_reached_at on sessions, the current usage limit of the owner.
// fork 52: migration preflight route and optional expected_preflight on migrate.
// fork 53: profile settings autoContinue and autoContinueTemplate.
// fork 54: profile parity route and the on-request connectors check.
// fork 55: local/SSH session transcript route and the transcript page schema.
// fork 56: optional terminal tab view, observe attaches without a size and replay sizes.
// fork 57: local/SSH WS transcript subscriptions and their change and reset hints.
// fork 58: optional cut flags on transcript entries (tool result gap, command output, marker detail).
// fork 59: optional agent query on the transcript route, a subagent's own conversation.
// fork 60: optional pending_prompt on sessions and the WS agent-prompt message.
// fork 61: local/SSH prompt answer route, typed only after the owner's screen check.
// fork 62: local/SSH attachments into uploads/ through the paste and upload routes.
// fork 63: optional session model and effort, on creation and launch, and the agent catalogue.
// fork 64: local/SSH agent settings route, to read and replace a session's model and effort.
// fork 65: project kind, local/SSH chat project creation and the chatProjectsRoot setting.
// fork 66: account usage answers from the last reading, with its age and the windows' state.
// fork 67: private host-control Shut down, its frontend route shapes and two WS notices.
// fork 68: Windows daemons refuse an interactive first prompt too long for a command line
// with 400 `prompt_too_long`.
// fork 69: Windows daemons answer 400 `unsafe_repository` for git's safe.directory refusal, and
// `worktree_busy` gains `details.cause: 'open_handle'` for a worktree held open on Windows.
// fork 70: `GET /api/host` gains optional `platform` and, on Windows, `osBuild`; Windows
// daemons answer file routes with native canonical paths and add `invalid_name`, `path_busy`
// and `source_not_removed` refusals.
// fork 71: Windows daemons answer 409 `source_stranded` when a cross-volume move's source cannot
// be renamed back from its probe name, and `POST /api/accounts` answers 409 `path_busy` for a
// leftover config directory it cannot remove.
// fork 72: proven host control on Windows: an optional `challenge` on `open` and the new
// `shutdown`, answered with an optional `proof`; Windows daemons stop on `shutdown`
// (`shutting_down`), POSIX daemons answer it `invalid_control`.
// fork 73: local/SSH view=list on the repo worktrees route, the lean list without git status.
// fork 74: Shut down on a native Windows host: the frontend's `windows` stop kind and optional
// `windows_start`, and the selected helper's Windows supervisor values and `stop-supervisor`.
// fork 75: `/frontend/status` gains optional `supervisor_left`, a Windows supervisor that did not
// exit after a Shut down that stopped the daemon, and the frontend review optional
// `connector_kept`, a Windows connector another process serves, left running.
// fork 76: `POST /api/sessions/:id/migrate` sends the profile's continue message when the session
// stopped over an unanswered turn, or at a limit the transcript cannot settle. No shape changes.
// fork 77: an account switch in progress, as optional `account_switching` on session rows and
// status messages, optional `continue_sha256` on the chat's account switch marker, and optional
// `auto_continue_reason` on the notice of a limit automatic continue did not move.
// fork 78: optional `continue_sha256` on the chat's `resumed` marker, set by a Resume that sent
// the continue message a failed switch kept.
// fork 79: `POST /api/sessions/:id/migrate` also continues a running turn, and one whose newest
// record is a tool call with no result. No shape changes.
// fork 80: optional `account_id` query on the migration preflight and optional `folder_trust` in
// its reply, sent only for a named target: whether the agent there asks to trust the folder.
// fork 81: optional `limit_model` on transcript error entries and the tail's `last_error`, and the
// local/SSH `GET /api/sessions/:id/continue-capacity`: other accounts' capacity for the model.
// fork 82: account usage's `agent_usage` counts only the turns the account answered, and optional
// `agent_usage_shared` the turns Puddle cannot place between the profile's accounts.
// fork 83: the login watch. Optional `login_state` on the `account` message, and the local/SSH
// `POST /api/accounts/:id/login/close` and `POST /api/accounts/verify`.
// fork 84: optional `account_import` {example?} on `GET /api/agents`, sent only for an agent whose
// accounts can be copied from an existing config directory.
// fork 85: optional `single_account` {note} on `GET /api/agents` for an agent that keeps one
// sign-in for the computer user. `POST /api/accounts` refuses a second account of such an agent,
// in any profile, with 409 `single_account`. The new agent id `antigravity` appears in every
// `agent_type`: ids were always open strings, so an older client lists it with a fallback icon.
// fork 86: optional `skip_downgrade_check` on `GET /api/agents`, and the migration preflight's
// optional `permissions=1` query with its reply's optional `skip_downgrade_refused`.
// fork 87: local/SSH Claude app export imports, `POST`, `GET` and `DELETE
// /api/profiles/:id/history/imports[/:import]`, the WS `history-import` and `history-changed`
// messages, and `history=delete` on profile deletion with 409 `profile_has_history`.
// fork 88: local/SSH reads of the Claude app archive, `GET /api/profiles/:id/history/archive`,
// `.../archive/:uuid`, `.../archive/:uuid/block` and `.../archive/:uuid/artifacts/:n`.
// fork 89: local/SSH past-chat search, `GET /api/profiles/:id/history/search`, the WS
// `history-index` coverage message and the data-only history link grammar.
// fork 90: local/SSH past-chat links, `GET /api/profiles/:id/history/resolve` and
// `GET /api/profiles/:id/history/conversations/:agent/:ref/transcript`.
// fork 91: an optional one-shot `reveal` {cursor} on the private desktop project route request and
// its `navigate-project` command, and the preload capability `windows.chatReveal`.
// fork 92: the profile setting `historySkill`, a boolean that defaults to `true` (2026-12-18).
// fork 93: the local agent history routes `GET /agent-history/search` and `GET
// /agent-history/context`, read with a history grant, and their `v: 1` shapes (2026-12-18).
// fork 94: the history skill report, GET /api/profiles/:id/history-skill (M14b, 2026-12-19).
// fork 95: local/SSH continue preflight, `GET /api/profiles/:id/history/archive/:uuid/continue/preflight`,
// the agents' `history_continue` mark and the archive page header's `account_id` (M16b, 2026-12-19).
// fork 96: local/SSH continue operation: start, state, cancel, the `history-continue` event and
// `GET /api/projects/:id/continued` (M16d, 2026-12-19).
// fork 97: local/SSH project memory, `GET /api/projects/:id/memory` and `GET`/`PUT
// /api/projects/:id/memory/:place/:name` (M18a, 2026-12-19).
// fork 98: local/SSH artifact chats, `POST /api/projects/:id/artifacts/chats`, and the 409
// `folder_trust_required` refusal (artifacts and schedules A3, 2026-12-20).
// fork 99: the 409 `huddle_folder_trust_required` refusal of huddle Start and Apply, with
// `details` {reason, account_id} (artifacts and schedules A5, 2026-12-20).
// fork 100: the huddle parameter editor `permissions`, optional `skip_permissions` on puddlang
// spawn options, and the 409 `huddle_skip_unavailable` refusal of huddle Start and Apply,
// with `details` {reason, account_id?} (artifacts and schedules A6, 2026-12-20).
// fork 101: the huddle execution cleanup policy `stop-completed` (artifacts and schedules A8,
// 2026-12-21).
// fork 102: the optional huddle runtime capability `quietPaging: 1`, with an optional
// `unsettled: true` on the private owner page requests (artifacts and schedules A9,
// 2026-12-21).
// fork 103: the local/SSH latest run read, `GET /api/huddle/:profile/sessions/:sid/runs`
// (artifacts and schedules A11, 2026-12-21).
// fork 104: the 400 `effort_unsupported` refusal of create and agent-settings, with `details`
// {efforts}, and optional per-model `efforts` in the launch option catalogue (peer agents X2,
// 2026-12-21).
// fork 105: the owner settings of peer agents: profile settings `peerControl` and `peerLimits`,
// account `peer_access` and `peer_note`, session `peer_control` and local/SSH
// `PUT /api/sessions/:id/peer-control` (peer agents X7, 2026-12-21).
// fork 106: the local agent peer routes outside `/api`: the probe `GET /agent-peer`,
// `GET /agent-peer/whoami`, `/peers` and `/chats`, the `guide` shape, the `Puddle-Peer-Helper`
// and `Puddle-Peer-Reply` headers and the route error codes (peer agents X11, 2026-12-21).
// fork 107: optional `model` and `effort` on puddlang spawn options and the private huddle spawn
// request, the huddle parameter editors `model` and `effort`, and the 400
// `invalid_launch_options` refusal of huddle Start and Apply (peer agents X6, 2026-12-22).
// fork 108: start, `POST /agent-peer/chats` and `GET /agent-peer/chats/:id`, the start refusal
// codes, optional `Session.peer`, local/SSH `GET /api/sessions/:id/peers` and the transcript
// markers `peer_started` and `peer_started_by` behind `peers=1` (peer agents X12, 2026-12-22).
// fork 109: asks, `POST /agent-peer/chats/:id/asks`, `GET /agent-peer/asks` and `/asks/:id` with
// `?wait=N`, `POST /agent-peer/asks/:id/cancel` and `/ack`, `GET /agent-peer/requests/:id`,
// every ask status and the ask refusal codes (peer agents X13, 2026-12-22).
// fork 110: `PUT /agent-peer/chats/:id/settings`, `POST /agent-peer/chats/:id/stop` and
// `/chats/stop`, local/SSH `POST /api/sessions/:id/peers/stop` and the `set` and `stop`
// observations (peer agents X14, 2026-12-22).
// fork 111: `POST /agent-peer/relays` and `/report`, the `report` observation, an optional
// `report` on `GET /agent-peer/chats/:id`, the refusals `reply_too_large`, `reply_unavailable`
// and `report_too_large`, and peer helper 2 served beside helper 1 (peer agents X15, 2026-12-22).
// fork 112: an optional nullable `reason` on a peer ask record, from the closed `PEER_ASK_REASONS`,
// and the code in the `peer_ask_settled` event (peer agents X38, 2026-12-22).
// fork 113: the efforts `ultra` and `persistent`, a Codex catalogue on `GET /api/agents`, and
// `effort_unsupported` and `model_refused` as the error of a failed peer ask (peer agents X4,
// 2026-12-22).
// fork 114: the peer route refusal `peer_prompt_unsent` and an optional `unsent_prompt: true` on a
// peer chat record, for a child that holds a prompt it never sent (peer agents X46, 2026-12-22).
// fork 115: the peer ask reason `permission_needed`, for a headless child whose tool needed a
// permission nobody can answer there (peer agents X47, 2026-12-22).
// fork 116: local/SSH `POST /api/sessions/:id/peer/hand-back` and its 409 `peer_no_caller`, which
// clear the owner's takeover of a chat another chat started (peer agents X17, 2026-12-23).
// fork 117: `POST /agent-peer/move`, the observe kind `move`, the refusals `same_chat`,
// `move_pending` and `stop_source_unsupported`, local/SSH `POST /api/sessions/:id/peer/move/cancel`, and
// the transcript marker `peer_move` behind `peers=2` (peer agents X16, 2026-12-23).
// fork 118: local/SSH `GET /api/sessions/:id/peer/move/:move_id/note`, a move's note for the owner,
// read when he opens it under the move's marker (peer agents X22, 2026-12-29).
// fork 119: the transcript entry kind `recap`, the agent's short recap of where things stood when
// a conversation is taken up again after a pause (chat mode, finding R4, 2026-12-29).
// fork 120: upstream 0.6.4 joins the fork (its 28.38 to 28.46), an optional `fork` list on the
// session overview behind `fork_columns=1`, and a peer at fork 119 (the first merge) no longer
// counts as holding upstream's 28.38 to 28.46 (upstream merge step 3, 2026-12-31).
// fork 121: the application minor returns to upstream's 28.46. Version responses and host
// inspection carry the fork counter as the optional `protocol.fork`, and `FORK_CAPABILITIES.json`
// states it as `protocol.fork`. Fork features are gated on it and official ones on the minor
// (fork protocol counter, 2027-01-01).
export const PROTOCOL_VERSION = { major: 28, minor: 46 } as const;

/**
 * A feature floor is distinct from compatibility with this client's application major. The
 * minor means official features only. A peer object that no reader normalised (no fork counter)
 * is refused official floors from 28.37 on, because a pre-merge fork build reported minors there
 * with other meanings (fork/legacy.ts). That hides a feature and never claims one.
 */
export function supportsApplicationFeature(
  peer: { major: number; minor: number; fork?: number } | null | undefined,
  introduced: { major: number; minor: number },
  client: { major: number; minor: number } = PROTOCOL_VERSION,
): boolean {
  return (
    peer?.major === client.major &&
    !unreadPeerLacksOfficialFeature(peer, introduced) &&
    (peer.major > introduced.major ||
      (peer.major === introduced.major && peer.minor >= introduced.minor))
  );
}
