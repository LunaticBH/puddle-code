# CLAUDE.md — puddle

Puddle is a self-hosted orchestrator for CLI coding agents with first-class SSH support: a persistent daemon (`puddled`) runs on whatever machine hosts the work — your own laptop (`puddle launch`) or a remote box (`puddle launch user@host`) — and owns git worktrees and session state; one independent `puddler` per runtime owns agent PTYs and sidecars; a web UI provides project workspaces with terminals, editing, diffs, git history, and port forwarding. The full design is in `SPEC.md` — read it before making architectural changes.

**Read `HUMANS.md` at the start of every session.** It is the human-authored design brief for the UI's feel (minimalism, transparency, no boxes/borders, hover responsiveness) and it overrides SPEC §12 and any framework default wherever they conflict. Any UI work that ignores it is wrong by definition.

## Repo map

```
packages/
├── shared/    # the protocol package: zod schemas for REST + WS messages (the single source of
│              # truth for API shapes) + PROTOCOL_VERSION — read its PROTOCOL.md before schema changes
├── daemon/    # puddled: Hono HTTP/WS server, PTY manager, worktree manager, SQLite
│   ├── scripts/transcript-shapes.mjs # structure-only Claude transcript tail for chat-mode facts
│   ├── scripts/claude-export-shapes.mjs # structure-only Claude app export reader for history facts
│   ├── scripts/continue-check.mjs # owner-run, counts-only check of a continued project and its transcript reads
│   ├── src/db/migrations/ # upstream's migration list, counted in user_version, kept as the official repository's
│   ├── src/db/fork/      # the fork's own migration track (application_id), legacy bridge, kept copy and pair comparison
│   ├── src/storage/      # capacity monitoring, admission checks and bounded runtime persistence recovery
│   ├── src/supervision/windows/ # resident Windows supervisor core: owner start/stop/reap/re-adoption on its proven pipe
│   ├── src/security/     # private host control, process claims, connection leases and resource revocation
│   ├── src/updates/operations/ # durable host-update state, exact approval/dispatch and bounded history
│   ├── src/updates/worker/ # pinned one-shot updater and exact component activation
│   ├── src/updates/verification/ # shared execution/recovery adoption, service and selection evidence
│   ├── src/updates/recovery/ # explicit completion recovery under dispatch/execution claims
│   ├── src/updates/preflight/ # compatibility, interruption, capacity and supervision inspection
│   ├── src/updates/coordinator.ts # private host-authorised preparation, review and dispatch
│   ├── src/host/         # shared service definitions/commands, supervision/ identity inspection, lifecycle admission, installation exclusion, startup and removal
│   ├── src/agents/       # adapters own flags, cached native catalogue discovery, and exact lifecycle integration
│   ├── src/puddlang/     # trusted TypeScript runner, bounded operations and durable run/event records
│   ├── src/peers/        # peer agents (docs/roadmap/peer-agents.md): start, asks, relay, move, control
│   │                     # and takeover over the peer_links tree and peer_turns, the owner's optional
│   │                     # limits, listing and the live guide. helper/ holds the pinned puddle-peer.mjs.
│   │                     # The agent routes are http/routes/agent-peer/, grants security/peer-grants.ts
│   ├── src/history/      # past chats (phase 3): archive/ renders a streamed Claude app chat as
│   │                     # Markdown with fence-aware markers and a canonical source digest,
│   │                     # worker/ is the per-profile worker process every history task runs in,
│   │                     # import/ streams export ZIP parts into spooled conversations, runs the
│   │                     # import (run.ts, in the worker) and owns staging (service.ts, daemon thread),
│   │                     # archive/store.ts writes claude-app/ (manifest.jsonl, INDEX.md, offsets),
│   │                     # import/coordinator.ts owns uploads, public states, events and drains (28.87),
│   │                     # archive/reader.ts and text-reader.ts read pages, blocks and artifacts (28.88),
│   │                     # counts.ts + deletion.ts the profile deletion guard's counts and drain order,
│   │                     # index/ the search cache: db.ts (FTS5 file), sources.ts, catch-up.ts by slice (M8a),
│   │                     # index/search/ the worker side of search, search-service.ts + read-slots.ts its admission (M9a)
│   │                     # continue/ the agent-neutral continue builder: planner, writer, estimate (M15a),
│   │                     # and the continue operation service.ts (M16c)
│   ├── src/huddle/       # definitions/ and control/ (inactive authoring, bounded source capture), execution/, operations/, triggers/, templates/, validation/, integrations/, testing/
│   ├── src/compilation/  # provider-neutral compile modes, scheduling, dependency observation, and artefacts
│   ├── src/code/         # manual single-file execution recipes, host tool discovery and managed output
│   ├── src/latex/        # local TeX discovery/recipes, managed outputs, and inverse SyncTeX
│   ├── src/notebooks/    # daemon-owned Jupyter kernels, bounded bridge and explicit lifecycle
│   ├── src/project-memory/ # project memory places, listing, reading and conditional replacement (28.97)
│   ├── src/host/shutdown/ # Shut down: in-memory review and attempt over private host control,
│   │                      # the helper's journalled service stops and the connector restore
│   │                      # windows/: a native Windows home's verbs through its supervisor (28.74)
│   ├── src/sessions/     # placement service, shared environment/identity and watched conversation catalogue
│   │   ├── legacy/       # daemon-owned PTYs, nonce/conversation indexes, signals and exit handling
│   │   └── transcript/   # agent-neutral bounded transcript line reader, bounded JSON, pages, cursors,
│   │                     # active chain, tail, the guarded page service, live followers and switch continuity
│   │                     # (chat mode), with Claude's projection and
│   │                     # `chatTranscript` hook in agents/claude-code/transcript/
│   ├── src/runtime/      # puddler entry point and owner composition (standard backend for 0.4.0)
│   │   ├── ownership/   # claims, private records and owner discovery/retirement
│   │   ├── transport/   # bounded IPC framing, client and controller connections
│   │   ├── execution/   # provider resources, turns, signals and pinned helpers
│   │   ├── state/       # retained journal/segments, shell observations, titles and attention
│   │   ├── controller/  # daemon reconciliation, placement controls, viewers and notifications
│   │   ├── lifecycle/   # launch, supervision and ended-service cleanup
│   │   └── huddle/      # owner composition; transport/, control/, state/, execution/, workers/
│   └── src/worktrees/    # worktree lifecycle plus repository-aware Git inspection/mutations
├── web/       # React UI: Tailwind v4 + owned shadcn-style components (src/components/ui/)
│   ├── src/styles/tokens.css   # THE colour source; scripts/check-tokens.mjs guards it in lint/CI
│   ├── src/lib/       # transport/, queries/, settings/, persistence/, appearance/, navigation/, notifications/, hooks/
│   ├── src/features/  # dashboard, workspace (sidebar/tabs/xterm), editor/explorer/changes/search/worktrees
│                      # (Monaco tabs + drafts + dirty-diff gutter, file tree + transfer, repository-aware
│                      #  source control + commit-graph SVG, filename+content search), scratchpad + layouts (top-bar
│                      #  popovers), settings, ⌘K palette
│   ├── src/features/editor/ # buffers/, conflicts/, compilation/, monaco/, notebooks/ (including widgets/),
│   │                       # previews/ (html/, markdown/, pdf/), tabs/; pane composition stays at the root
│   ├── src/features/workspace/ # layout/, panes/, sessions/, sidebar/, tabs/; Workspace and shared context at the root
│   ├── src/features/windows/ # state/, transfers/content/, arrangements/, drag/, navigation/, lifecycle/, effects/, recovery/, menus/;
│   │                        # native window context and renderer composition stay at the root
│   ├── src/features/terminal/ # clipboard/, input/, links/, rich-output/, scroll/; terminal composition at the root
│   ├── src/features/chat/ # chat mode: which tabs offer the chat (availability.ts, use-terminal-views.ts), the pane,
│   │                      # state/ (transcript window store, turn folding), queries.ts (page fetch, shared stores),
│   │                      # MessageList/AssistantText (turn rendering), Markers/marker-view.ts (switch, account,
│   │                      # resume and compaction markers), presentation.ts (the chat's fixed wording) and
│   │                      # composer/ (shared draft, fail-closed send gate, pending messages, ChatComposer),
│   │                      # prompts/ (permission prompt card: answers sent once, never retried),
│   │                      # attachments/ (files into uploads/, paths into the draft, never sent)
│   ├── src/features/peers/ # the owner's peer agents view (X22): peer-view.ts (every string and rule, gates),
│   │                       # peer-api.ts (owner routes, read only when opened); the surfaces sit beside the
│   │                       # features they serve (settings/sections/peer-*, chat/Peer*, chat/TakeoverLine,
│   │                       # workspace/sessions/PeerMenuItems), preview fixtures in src/dev/preview/peers.ts
│   ├── src/features/guide/ # public deployed-app /guide; edit guide.md for setup/upgrade instructions
│   ├── src/features/project-memory/ # the memory view shared by the chat home and a code project's menu
│   ├── src/features/past-chats/archive/ # /archive list, import dialog and read-only chat viewer
│   │                       # (local/SSH, 28.87/28.88), preview fixtures in src/dev/preview/past-chats.ts
│   ├── src/features/past-chats/search/ # past-chat search (28.89): framework-free controller,
│   │                       # copy, results and hit destinations. Preview replies in src/dev/preview/history-search.ts
│   ├── src/features/past-chats/conversation/ # read-only /conversation/:agent/:ref view.
│   │                       # Renderer-only routes stay in their window (windows/navigation/renderer-routes.ts)
│   ├── src/features/past-chats/links/ # puddle:// links in chat prose (28.90): the one finder, the
│   │                       # framework-free opener and its lines, Copy link. Chat rule in markdown/history-links.ts
│   ├── src/features/past-chats/continue/ # Continue dialog (28.96) and the empty continued chat line
│   │                       # (empty-chat.ts). Preview fixtures in src/dev/preview/{history-continue,continued-chat}.ts
│   ├── src/features/host-shutdown/ # Shut down dialog, entries and stopped strip, with pure models
│   │                     # (inventory, copy, progress, offer, stopped-store) beside their React wiring
│   └── src/features/remote/ + mobile/ # remote account/pairing/settings + host-grouped project cards,
│                                     # Files/Terminals workspace, session rail and touch terminal keys
├── remote-transport/ # standalone Noise XX + bounded encrypted framing (remote protocol 5)
├── connector/ # outbound host connector: exact device approval, route allowlist, manual host leases
├── remote/    # self-hosted Better Auth service + opaque bounded WSS relay; no host content storage
├── cli/       # @puddle-code/cli (the command is `puddle`): serves the UI at localhost:7433 and
│   │          # proxies /api + /ws + /proxy to the daemon on 127.0.0.1:7434 (through the ssh
│   │          # tunnel remotely); bootstrap/handshake/attach live in src/lib/ (no process/TTY
│   │          # access there — the desktop shell reuses it; src/lib/index.ts is the deliberate
│   │          # embedder surface), the bin in src/cli/
│   ├── src/lib/auth/    # connection authority, host-only inspection and protected launcher IPC
│   ├── src/lib/connection/ # attach, frontend lifecycle, daemon connection and compatibility handshake
│   ├── src/lib/installation/ # bootstrap, releases, component versions, upgrades and removal
│   ├── src/lib/host/    # host-side file-manager, remote-registration and update controls, and
│   │                    # shutdown/: the Shut down engine behind /frontend/shutdown (serve/shutdown.ts)
│   ├── src/lib/transport/ + serve/ # local/SSH transport and browser gateway integrations
│   └── scripts/build.mjs   # esbuild bundle + embeds both installers + copies web assets into dist/
└── desktop/   # @puddle-code/desktop (private): the Electron shell — a thin main process calling
               # startLocal() from @puddle-code/cli/lib and opening a BrowserWindow on the
               # embedded frontend. Shell concerns only (windows, OS links, notification raise);
               # anything both shells need goes in cli/src/lib, NEVER here. Build mirrors the
               # CLI's (scripts/build.mjs); `pnpm --filter @puddle-code/desktop dist` packages it.
               # src/windows/ groups hosts/, persistence/, lifecycle/, transfers/ and arrangements/;
               # project routing and private state IPC compose these at its root.
deploy/remote/       # self-hosted service/static app images, Caddy TLS ingress and private env example
scripts/build-tarball.mjs   # self-contained host archive: puddled, puddler and connector, CURRENT platform
scripts/build-cli-tarball.mjs # self-contained CLI archive; shares scripts/lib/node-runtime.mjs
scripts/install.sh          # internal daemon bootstrap, embedded in CLI/desktop; never published alone
scripts/install-cli.sh      # public CLI installer, published as install.sh
scripts/stage-installers.mjs # stage only the public CLI installer as install.sh
scripts/acceptance/account-switching.mjs # environment check and hook recorder for the manual two-account run
docs/assets/          # README imagery: frontend hero screenshots (dark chromeless, light in Mac chrome)
docs/changelogs/      # archived per-version changelogs (see Changelog discipline)
docs/acceptance/      # manual per-phase acceptance scripts (real-agent verification CI can't do)
docs/roadmap/         # deferred feature designs with resolved decisions and implementation seams
docs/reports/         # dated investigation write-ups (root cause + measurements), e.g. perf/battery
```

Explorer composition stays in `web/features/explorer/explorer-context.tsx`;
`use-explorer-navigation.ts` owns tree/selection state, `use-explorer-actions.ts`
owns file-operation intent and clipboard policy, and `use-explorer-interaction.ts`
arbitrates gestures and shortcuts. Header controls use their separate stable
context. Session sidebar presentations live under `workspace/sessions/sidebar/`,
sharing the workspace-owned selection controller and session action policy.

Within `shared/src/api/`, schemas are grouped into `agents/`, `connection/`,
`history/` (history imports, reports, archive reads, search and link grammar), `huddle/` (documents and inactive authoring contracts),
`notebooks/`, `workspace/` and `worktrees/`; common and smaller host/execution
schemas remain at the root. `shared/src/index.ts` remains the public export surface.
Daemon HTTP routes group worktree handlers under `http/routes/worktrees/`, history
imports, archive reads and search under `http/routes/history/`, and
compilation, LaTeX, notebooks and puddlang under `http/routes/execution/`.
Web, daemon and CLI tests live under `test/<feature>/`, mirroring the source
responsibility; reusable fixtures stay in `test/helpers/`. Existing recursive test
discovery includes these directories. Numbered database migrations remain together
in their ordered directory.

Live notification delivery is profile-scoped. `windows/effects/` registers the
selected profile per ready renderer generation and elects delivery only among
windows in that profile; retain capability detection for older desktop shells.

Private desktop window contracts live under `shared/src/desktop/windows/`, grouped
into identities, content, persistence, transfers, drag, project navigation, commands
and the composed bridge. Export them through the existing package entry point.
Window tests mirror the source responsibility directories.

Keep components and their supporting logic beside the feature they serve. Split a
crowded directory by responsibility, retain composition modules at its root, and
import implementation files directly; avoid forwarding modules just to preserve
old internal paths. Keep package entry points stable and update asset paths,
fixtures, build tooling and current documentation whenever files move.

## Commands

```
pnpm install            # workspace install
pnpm dev                # daemon TypeScript watch + web (Vite); start daemon separately
pnpm --filter @puddle/web dev:preview # UI with sample data, no daemon; localhost:5174
pnpm --filter @puddle/web test:preview # browser checks against the running preview
pnpm --filter @puddle/web test:windows:headless # window flows in headless Chromium; requires UI preview
pnpm build              # all packages; web assets land inside the CLI (packages/cli/dist/public)
pnpm test               # vitest across workspaces
pnpm lint               # eslint + prettier check
pnpm test:e2e           # after build: isolated daemon/frontend process tests, no browser download
pnpm test:remote        # transport, host authority and live relay authentication tests
pnpm test:mobile        # after build: isolated HTTPS browser/connector/daemon flow (Playwright Chromium)
pnpm test:ssh           # after build: loopback OpenSSH integration (sshd + ssh-keygen required)
pnpm build:tarball      # self-contained puddled tarball for this platform (dist-release/)
                        # on Windows: an unsigned development .zip (SPEC §10); `--development-node
                        # <node.exe>` ships a non-pinned runtime of the native modules' ABI
pnpm build:cli-tarball  # standalone CLI archive (after build; same output directory)
pnpm --filter @puddle-code/desktop start   # run the Electron shell (after pnpm build; NOT from
                                      # inside an agent session — see the puddled warning below)
pnpm --filter @puddle-code/desktop dist    # package it (dmg/zip/AppImage via electron-builder)
pnpm --filter @puddle-code/desktop test:native-key-release # macOS; requires running UI preview
pnpm --filter @puddle-code/desktop test:native-windows # isolated Electron; requires UI preview
pnpm --filter @puddle-code/desktop test:native-window-transfers # isolated native transfer faults; UI preview
```

Mac desktop builds compile `desktop/native/command-key-up.m` with Xcode command-line
tools and the build-only `node-api-headers` dependency. The universal Node-API
module is unpacked with the app; its AppKit monitor forwards app-local Command
key releases that NSApplication otherwise swallows. The native regression check
uses an isolated UI-only Electron window and real AppKit key events, never a daemon.

The native window check bundles the real main process/preloads with a compile-time
preview host replacement, rejecting CLI library inputs. It uses temporary app data,
never starts a daemon, and intentionally crashes only its own test processes.
Set `PREVIEW_URL` (default `http://127.0.0.1:5186/`); optionally set
`PUDDLE_NATIVE_REPORT` to write idle/editor-work process measurements. See
`docs/acceptance/windows.md` for scope and remaining native checks.
`PUDDLE_NATIVE_RECOVERY_ONLY=1` explicitly omits OS focus/fullscreen assertions
while exercising lifecycle and missing-resource recovery; it does not replace
the full native acceptance run.
The full run checks macOS console lock state before launching and requires an
unlocked desktop for focus/fullscreen evidence. It never unlocks the session or
silently substitutes recovery-only acceptance.

The native transfer check uses the same isolated build and `PREVIEW_URL`. Its
test-only IPC interceptor pauses or rejects selected replies around the real
handlers, verifying renderer-crash rollback and observation after a lost commit
reply. It does not require native focus and does not establish OS drag coverage.

For non-disruptive window verification, use `test:windows:headless` with
`PREVIEW_URL` set to a UI-only preview. It runs headless Chromium against the real
window coordinators and renderer components, with synthetic native bridges; it
never launches Electron or moves the OS pointer. Optional case-name arguments
select individual checks. The separate `test:native-*` commands open real windows,
change focus and may enter fullscreen; do not run them while the user is working
on that desktop unless the user explicitly requests those interactive checks.

For manual testing before a release exists: `pnpm build && pnpm build:tarball`, then
`node packages/cli/dist/index.js launch --tarball dist-release/puddled-v*.tar.gz` (or
`launch user@host --tarball …`). The daemon default port is 7434; the CLI serves the
UI at 7433. `launch` backgrounds itself once ready — pass `--foreground` when
developing so the frontend stays attached to your terminal (`puddle list` / `puddle
kill` manage backgrounded ones; `puddle refresh` is kill-then-launch in one step, also
reachable from the UI's connection banner).

`puddle install <daemon|runtime|desktop>[@version] [user@host]`,
`puddle upgrade [cli|daemon|runtime|desktop][@version] [user@host]`, and
`puddle remove <cli|daemon|desktop> [user@host]`
manage installed components (SPEC §10): install ensures presence, upgrade
moves to newest (or the named version; bare `upgrade` covers the installed local
daemon, runtime default and macOS desktop, then the CLI), remove uninstalls behind y/N confirmations — daemon
removal keeps ~/.puddle's data unless purged, and sweeps worktrees for
uncommitted/unpushed work first. cli/desktop are client-machine only;
`upgrade desktop` still installs the macOS app when none exists (writable
`/Applications`, else `~/Applications`); Linux desktop stays in-app-update
only (an AppImage has no fixed install path).

Standalone CLI installs live under `~/.local/share/puddle/cli` (XDG/`--prefix`
overrides supported), with a `~/.local/bin/puddle` wrapper. CLI upgrade/removal
uses the actual installation channel; daemon removal cannot delete the CLI.
Keep old standalone release trees during upgrades: live frontends serve their assets.
Host bootstrap stages immutable `bin/versions/<release>~<generation>` trees and
atomically selects `bin/current` (daemon) or `bin/runtime-current` (runtime); never
overwrite a published tree, including a
same-version repair. Keep old trees until reference-aware collection proves them unused.
Read release identity from `VERSION`, with fixed-version symlink fallback only
for legacy installations. The bootstrap lock serialises installers alongside the
durable runtime-aware update coordinator. Runtime bootstrap
uses the same implementation with explicit component selection and never starts or
restarts a service. The default launcher uses `installed: true` to resolve and pin
one complete runtime release at each launch; reject unsupported metadata before
recording intent. Runtime install/upgrade uses the coordinator through a running
25.7+ host and an available user service manager; it never restarts existing owners.
Local runtime archives require an explicit `@version` and verified checksums.
`puddle updates [user@host] [--operation <id>]` observes durable state;
`--cancel` requires the exact id and only cancels before dispatch. Runtime removal
uses coordinated daemon removal with reviewed retain/stop choices and reference-aware
collection; there is no standalone `remove runtime` command or backend-disable option.
Retain live owners' records and pinned software. Host staging and exact activation
reuse the embedded installer: a private receipt fingerprints the complete candidate;
activation rechecks it and never re-downloads a substitute. Keep stage receipts
separate from update approval and single-use operation state. Retain failed/unselected
stages until reference-aware collection can prove they are unused.
Host-update operation state lives under daemon `updates/operations/`; do not equate
its private ledger with host authority, preflight or completed adoption. Keep unknown
execution nonterminal until positively verified recovery. Claim release after a crash
never resets dispatch consumption. Shared host claims live in `security/claims.ts`;
retain the historical `runtime-claims` directory and hashed lock filenames so older
live owners keep excluding newer controllers.
The coordinator uses the existing private host-control channel (application 25.7),
with bounded correlated calls and participating authority. Local/SSH leases are
host-wide; ordinary profile-scoped connector leases and HTTP tokens cannot enter
maintenance. Application 26.0 adds the separately granted exact-device private
maintenance bridge described below, without widening ordinary profile access.
Maintenance traffic never renews a lease. Recheck authority after async work and before durable dispatch;
after consumption, lost replies are observation-only. CLI preparation reuses the
existing transport and installer, and only the caller that created the operation
stages its files. Runtime-default apply reinspects exact approval evidence. Application
25.10 adds separate interruption consent bound to the exact release/impact fingerprint;
missing consent never permits daemon-owned work to be stopped. Older clients retain
the blocked review shape. Production daemon activation uses
`updates/maintenance/daemon.ts` to drain writers before pausing discovery/reconciliation.
Retain the hold after accepted or uncertain
dispatch; release only after an unaccepted attempt or positively fenced recovery.
Application 25.11 adds explicit completion recovery through `puddle updates --operation <id> --recover`.
Hold dispatch/execution claims, fence the old worker and verify its recorded process
group has ended before completing from fresh adoption/selection evidence. Record the
worker's own group durably before any activation; its commands must not detach.
Maintenance release after worker execution requires ended-group evidence too. Missing
records, permission errors or reused groups retain the hold; never signal a stored
group to recover it. Completion verification never continues an incomplete installation.
Ordinary daemon upgrades share runtime updates' `cli/src/lib/installation/host/upgrade.ts`
and `apply.ts`, including exact interruption approval through a shell-owned callback.
Recheck participating authority after prompts; missing consent leaves staged work intact.
Observe lost activation replies without retry, and never fall back to bootstrap after
a coordinator/inspection failure. Passive modern metadata also blocks blind installation
when the daemon cannot connect. `installation/host/start.ts` and `auth/readiness.ts`
share selected-service startup and authenticated observation between launch and explicit
stopped-host upgrades. The selected pinned updater's `--start-daemon` mode uses
`daemon/src/host/startup/` with existing claims and installer exclusion, requiring
unchanged supervision and the selected executable. Release only the controller before
one start; never rewrite configuration, selectors or controller records. A dispatched
unfinished update requires recovery, while undispatched preparation may survive startup.
Retain ended-worker checks for completed operations. Lost startup replies never cause
another start, legacy installation or attached fallback. Share supervisor marker and
definition readers under `host/supervision/`. Explicit startup/recovery may reset only
the exact positively stopped systemd unit's `start-limit-hit` result. Keep controller
exclusion through reset and repeat current configuration/database/runtime checks before
start; lost reset replies must not dispatch a start. Share stopped-service parsing in
`host/supervision/stopped.ts`. Loaded-idle launchd recovery shares
`host/supervision/launchd.ts` with running inspection: verify GUI context and exact list
columns, retain controller/update exclusion,
recheck the idle job, unload it once and prove removal before bootstrapping the validated
plist. Never trust the previously loaded definition or treat idle as shutdown proof;
lost unload replies stop the attempt. Database/runtime checks still precede controller
release. `host/installation/lock.ts` and `scripts/install.sh` share a permanent private
regular `bin/.install-lock` inode and non-blocking flock (Linux's flock command/macOS's
system Perl). Never unlink it during operation. Pass its descriptor to bounded commands
so surviving children retain exclusion after parent SIGKILL; close it for long-lived
nohup daemon launches. Stage scratch files under `cache/install/`. Legacy directory
locks have no owner proof and must not be automatically removed. Coordinated
removal/purge is implemented; native removal and reboot acceptance remain required.
Application 25.13 exposes local/SSH `GET/POST /frontend/updates` through the existing
gateway, including Vite. Keep browser schemas in `shared/api/connection/frontend-updates.ts`
and control/projection beside the existing `cli/lib/host/updates/` helpers. Preparation
reuses `installation/host/updates.ts`; activation remains a separate exact approved
request. Never accept browser-selected transports, receipts, paths, tarballs or commands.
Require exact Origin/browser authority. Give each mutation a cancellable existing
host-control channel tied to the parent frontend lease and browser request lifetime,
so pre-dispatch revocation reaches the coordinator without revoking other windows.
Do not retry an uncertain mutation or fall back to offline dispatch. Public replies
omit private stage/worker evidence and blocker paths. Supporting local/SSH frontends
now expose recorded status and explicit offline continuation. Remote maintenance
uses the separate application 26.0 grant; offline continuation stays local/SSH.
Application 25.14 adds optional host-update catalogue reads. `daemon/updates/catalogue/`
owns bounded runtime-build presentation and one lazy 30-minute release poller, retaining
timestamped last-known results and cadence across daemon replacements. Share latest-stable
lookup/source parsing in `shared/node/releases/` with CLI/desktop; do not add per-window
GitHub polling or native-store scans. Publish the repository in host archive builds too.
Frontend staging takes its source from private host catalogue metadata, never browser data
or an unrelated client override. Availability is not checksum verification or admission;
discovery must never activate, restart or silently advance a pinned version. Keep
`host-updates-changed` host-wide and excluded from profile leases, and send catalogue
fields only to callers requesting them. Browser controls and window offers live together
in `web/features/host-updates/`. Share one status query between Settings and shell offers;
refresh on host invalidations/reconnect, never retry or queue a mutation for reconnect.
Keep preparation, impact review and apply separate; match the current operation revision
and exact interruption fingerprint before exposing approval. Preserve dismissal across
React remounts in the same window. Compatible release skew must not become an update
condition. Keep recorded/offline recovery distinct from fresh service proof;
native desktop-dialog and remaining platform recovery acceptance remain open.
Live recovery diagnostics reuse the existing blocked review in requested status replies.
Share adoption checks with proof creation; diagnostic reads never write proof or complete
operations. Keep private runtime targets in CLI output only, redact browser targets,
and block daemon preflight on pending runtime persistence. Recovery never implicitly
stops or resumes a degraded session.
Application 25.15 adds local/SSH session runtime inspection/restart. Keep orchestration
in `sessions/runtime/`, reusing RuntimeControls' queue/clean-exit observation and normal
SessionService resume. Fingerprints bind the exact owner, placement, native ref, shell
generations and selected release. Recheck authority and selection before replacement
intent; stale/lost replies never authorise another restart. The inspector lives beside
workspace session actions under `sessions/runtime/`; it lists affected terminals and
lost process state. Remote profile leases/connector operations remain excluded pending
their explicit integration. Never restart existing runtimes as part of installation.
Application 25.16 adds optional live/recorded observation provenance to frontend update
status. Disconnected reads reuse the trusted local/SSH helper, retain browser authority
checks and discard replies after cancellation or connection changes. Never present a
recorded operation as fresh service/adoption proof.
Application 25.17 adds explicit `continue-offline` through the selected OS/SSH helper
under the existing frontend browser authority/Origin boundary. Keep it separate from
live recovery; never fall back after a lost mutation. Require supporting staged metadata
and the pinned participating dispatcher. Input/channel closure and signals revoke pending
acceptance, while accepted independent jobs continue. Reuse the existing private envelope
and correlated requests; do not issue or renew a daemon lease or expose this to the relay.
Read-only `puddle updates` falls back to the existing local/SSH bootstrap helper
when authority cannot connect. Share bounded ledger validation through
`shared/src/node/installation/updates.ts`; label recorded evidence and never use
it for fresh adoption, cancellation or dispatch. Inspection must not open SQLite
or start a service.
Application 25.12 adds explicit `--continue`, using private authority online and the
separate `--continue-update` OS/SSH helper offline. `cli/src/lib/host/updates/continuation.ts`
validates the staged daemon's capabilities and pinned worker before invoking its
exact revision once. Share passive metadata, executable and attempt readers under
`shared/src/node/installation/`; never copy daemon mutation logic into the CLI.
Inspect recorded acceptance after a lost reply without redispatch. Status includes
public recovery ids/revisions/consumption only when `include_recovery` is requested;
consumption is not proof of liveness or completion. Never fall back to offline
dispatch after an uncertain live mutation. This offline helper remains local/SSH;
granted remote maintenance uses online private control only.
Worker step intent lives in `updates/worker/actions.ts` with private shared schemas
under `installation/actions.ts`. Persist intent before any stop/select/start step;
never overwrite an existing journal or infer replay permission from started steps. Finished entries do
not substitute for fresh service/adoption checks, and missing old journals cannot
prove a command was never attempted. Use the existing installer and supervisor
helpers inside these boundaries.
Shutdown observation is shared through `updates/verification/shutdown.ts`; normal
updates and internal recovery must verify the exact service definition, checkpoint
and released original controller before retaining its claim. Recovery's common
dispatch/execution exclusion lives in `updates/recovery/claim.ts`. Recheck authority
and ended-worker evidence after asynchronous probes; never mint a new controller
epoch or issue another stop to recover a lost reply. Candidate compatibility uses
the same checkpoint gate as ordinary execution. Public continuation reuses this gate.
Recovery worker dispatch/execution lives under `updates/recovery/worker/`, sharing
the original updater's pinned executable checks, service definitions, journal writer
and completion verifier. Persist each accepted attempt before dispatch and its process
group before component commands. Fence pending attempts and check every consumed
group before completion recovery or maintenance release. `recovery/actions.ts`
merges every consumed journal and validates historical acceptance fingerprints;
never let a later early failure reset earlier attempted work. `recovery/continuation.ts`
retains either the original stopped hand-off or fresh replacement adoption, sharing
`verification/daemon.ts` with completion. Running continuation never stops/restarts
the replacement or changes its controller. Recheck current adoption before commands;
connector startup needs an unattempted stopped service or separately accepted restart evidence.
`recovery/restart/` handles a fresh explicit daemon start after confirmed service
loss. Hold the existing controller claim, read current SQLite/WAL data without
migrations, and bind current schema, runtime inventory/default and selectors into
the accepted attempt. Reinspect before releasing the controller for startup; never
infer absence from an active flag, failed HTTP probe or stale PID. Share bounded
inventory inspection with preflight. `checkpoints/requirements.ts` retains original
and restart-observed owners for fresh adoption, including later launches. Packaged
crash/start-limit acceptance remains unfinished. A fresh explicit recovery can accept
`connector_restart` evidence for an attempted connector start only after unchanged
service, ended outgoing PID and absent manager checks. Bind the approved service and
selected generation, recheck before startup/after any rate-limit reset, and never turn
an observation-only attempt into permission to start. Healthy replacements need no
restart. Native connector recovery acceptance remains open. These private records add
no network protocol.
Runtime owners and update workers share `host/services.ts`; neither service may
inherit puddled's restart or termination boundary. Systemd `WorkingDirectory`
uses a literal specifier-escaped path, not `ExecStart` argument quoting; validate
generated definitions with the native unit parser. The packaged one-shot updater
composes runtime-default and daemon/combined selection using its pinned copy of the
canonical installer, exact connector/service replacement, shutdown checkpoints and
fresh adoption verification. Exact `--select-only` activation preserves supervisor metadata;
`--no-supervisor` remains the bootstrap choice that records `none`. Release continuity
promises still require packaged upgrades and recovery paths to pass acceptance.
Service identity inspection lives under `host/supervision/`, sharing the bounded
command runner. An installer marker is not live supervision evidence. Do not parse
launchctl diagnostic output as an API; preserve exact PID/service checks and verify
the updater's own independent service scope before enabling daemon replacement.
The remote app and new GitHub releases publish only the CLI installer at
`/install.sh`. Install daemon/desktop components through the CLI; the embedded
daemon bootstrap still fetches GitHub archives automatically on first local/SSH
connection. Rebuild the app when installer logic changes. See SPEC §10 and
`docs/mobile-access.md`.

On an SSH host where the installer selected `nohup` but the host reaps that
child as soon as its exec channel closes, `puddle launch` falls back to an
SSH-attached daemon for the frontend's lifetime. Closing that frontend stops the
daemon and detaches independent owners. Host-session runtimes may survive, or the
host's SSH/login teardown policy may stop them; do not promise either outcome.
SQLite state, worktrees, logs, agent configuration and native session refs remain
under `~/.puddle`. Reconnection adopts surviving owners; ended owners reconcile
to interrupted placements and auto-resume by default, or remain resumable when
host auto-resume is disabled. The fallback is allowed only after the
recorded nohup PID is dead — never start a competing daemon beside a live or
supervised one.

> **Never launch `puddled` from inside a coding-agent session** (e.g. a Claude Code terminal, including these dev sessions). The daemon inherits that agent's orchestration env vars — `CLAUDECODE=1`, `CLAUDE_CODE_*` — and passes them to the agents it spawns (PtyManager uses `{...process.env}` by design). A `claude` that sees `CLAUDECODE`/`CLAUDE_CODE_CHILD_SESSION` treats itself as a nested child and **does not write a resumable conversation transcript**, so `--resume` silently fails with "no conversation found" (verified against Claude Code 2.1.209: the identical session persists a transcript with these unset and writes nothing with them set). Start the daemon from a plain shell (systemd/launchd does this in production, so real deployments are unaffected). If a session won't resume during development, check the daemon's env first (`ps eww <pid> | tr ' ' '\n' | grep CLAUDE`).

## Conventions

- The memory view (M18b) lives in `web/features/project-memory/`. It reads the list once per opening and a file once per opening, never polls or retries, names files in the path with `encodeURIComponent`, saves only an editable file with its read's SHA-256, says busy as 'may be using … or Puddle could not tell', never says where Claude writes, and keeps unsaved text per window in `sessionStorage`.

- Project dashboard summaries use application 28.35 `/api/projects/catalogue`.
  Count from streamed id/project/status columns with pending persistence overlays;
  do not materialise sessions, parse environments or inspect worktrees for counts.
  Remote scope comes from the lease; require connector and daemon capability before
  requesting the aggregate. Browser project caches are bounded, identity/profile
  scoped and always revalidated; retained project names never imply live authority
  or session activity. Keep old-host progressive reads and UI-preview fixtures aligned.

- Project memory (application 28.97) uses the adapter-owned `memoryPlaces` hook. List
  every existing place (`shared`, `store`, `account`), create nothing, guard each with
  `agents/memory-places.ts`. Names match folder entries byte for byte. A write replaces
  one existing editable file by SHA-256 under `ConversationShare.runUnderStoreLock`, is
  refused while a live or interrupted session, owner, probe or login terminal of the
  place's accounts runs in a folder whose key is the project's or cannot be told (the
  hook answers the keys, 4 at a time, 32 folders, 2 seconds, never under the lock), and
  never retries a Windows rename refusal.

- UI iteration: apply the requested visual change to the live development preview first, then review related surfaces and suggest consistency improvements before broadening the change. Related header/sidebar action groups share `web/src/components/ui/control-tray.tsx` and its theme-token CSS, including vertical collapsed-rail layouts. Use unfilled action groups in headers/notebooks and filled trays for sidebar controls; navigator selections follow the host accent (gold when unset), and PDF overlays retain a legible backing. Sidebar panels and editor/session panes share the tab strip divider line around their edge. Other islands are borderless; radii and tray fills come from shared tokens; overlays keep their shadows. Host accents change palette values, never component-to-surface relationships: pane frames alias sidebar surfaces, and reading areas/active tabs keep the default theme background. Preserve the original default palette; only preset/custom accents add softened island and nested-tray depth. Shared `--ui-*` geometry tokens govern row/control/tab sizes and rounded insets. `recipes.ts` owns common fields/actions/overlays, and the workspace divider styles in `styles/app.css` provide resize feedback. Persistent tray identities are scoped with `TrayMotionProvider`; accessible labels are not cache keys. Desktop prompt builds embed the same palette. The token checker also guards application chrome against literal colours. Overlay enter and exit times live in `components/ui/overlay-timing.ts` and `overlay-motion.css`, kept equal by a unit test. Dialog backdrops and the chat bands carry no backdrop filter. `test/dev/perf-popups.mjs` bounds popup opening in `test:preview`; see `docs/roadmap/responsiveness.md` before adding motion, a blur or a read that a popup waits for.

- **0.4.0 release requirement:** persistent runtimes and frontend-managed host
  updates are standard functionality for all users, with no enable/disable setting
  or user-selectable legacy backend. Production composition defaults to independent
  ownership; `DaemonOptions.runtime: false` is an internal legacy fixture override.
  Hosts without a usable service manager permit limited `host_session` owners only
  for explicit `nohup`/`none` installations; other unavailable lifetimes refuse launches.
  Legacy ownership remains for migration/recovery. Runtime-protocol compatibility
  covers both IPC and retained state; use supported runtime majors, not per-file
  compatibility declarations or matching release versions.

- Independent runtime status broadcasts follow committed observations and confirmed
  placement/acknowledgement. Browser resume reattaches the main terminal to its new
  generation and waits for replay before input; never buffer keystrokes across a
  replacement or reattach auxiliary shells that restart does not recreate. A
  restored, confirmed-exited viewer retains its transcript through owner shutdown
  without closing the shared socket. Only geometry failures after confirmed exit
  are harmless; uncertain input and incomplete snapshots still require recovery.

- Independent runtime PTYs use `PtyManager.spawnPrepared`: admit the canonical
  viewport and initial parser action, then await restore/geometry before native
  dispatch. Only unresolved durable admission may retry, under existing bounded
  waits and queues; definitive exhaustion refuses the new PTY. Fence pending
  launches per terminal, recheck controller/socket/placement after awaits, cancel
  preparations on release/forget/shutdown, and release unused screen allocations
  after failed dispatch. Never turn admission contention into an apparently
  healthy launch with a permanently missing canonical screen.

- The `pudl` command ships with the CLI and executes puddlang programmes as trusted single-file TypeScript on an existing local/SSH daemon (protocol 24.0, host Node 22.21.1+). Agent control belongs in provider folders under `agents/`: all four puddlang agents (Claude Code, Codex, OpenCode, Gemini CLI) offer persisted interactive/headless modes. Antigravity is a supported agent but not a puddlang agent: it has neither control nor headless mode yet (K24). Codex interactive control uses its existing proxy; other interactive controls correlate prompt hashes through native hooks/plugins. Headless control resumes exact native refs and requires a successful structured result plus exit zero. Keep flags and parsers provider-owned; never infer replies from terminal quietness or catalogue discovery. Human input takes over hook-driven asks; custom stop hooks may continue past interactive completion (see the usage guide). Keep runs distinct from placement/conversation/runtime identities, recheck profile ownership per operation, retain account selection without fallback and never replay interrupted runs. Remote leases and the connector allowlist exclude puddlang. Automatic agent MCP binding, delegated credentials and descendant budgets remain deferred; see `docs/puddlang.md`.

- Shut down (28.67, `docs/roadmap/shutdown.md`) is one deliberate action, never a close path: closing a tab or window, Ctrl+C, `puddle kill` and `puddle refresh` gain no prompt, timer, setting or stop. Its daemon half runs only over private host control on a host-wide local/SSH channel, never an `/api` route, the connector or remote maintenance. Owners stop only through the reviewed `RuntimeControls.stop`/`HuddleControls.stop` with exact consent to working sessions. The launch fence has no timer and every exit path lifts it. Stopped sessions are never resumed automatically. Its services step is the selected helper's `--inspect-shutdown`/`--stop-services` under update and installer exclusion, with startup's update criterion. Journal each stop before its one supervisor command, prove it with `serviceIsStopped` plus the released controller claim, never resend, never disable. The connector restore runs once after `--start-daemon`'s start command and never fails it. On a native Windows home (28.74, `host/shutdown/windows/`) the helper reads the selector through `readSelector`, takes `bin\.install-lock` and stops the connector, the daemon and the resident supervisor through its proven pipe with a format 2 journal. The proven-stop checks live in `host/supervision/windows/stop.ts`, shared with removal. Never kill, never use `stopWindowsSupervisor` or `stop-runtime`, and keep every outside reach an injected seam. The CLI (P5b) answers `windows` only for a local transport, a selected release at 28.74 and a `task`/`detached` marker read from this machine's home (`host/windows/marker.ts`), runs the verbs through `WindowsHostOps.runSelectedHelper` and never calls `transport.exec` there. Over SSH a daemon reporting `win32` is refused before any POSIX read. The CLI review shows a connector the supervisor keeps as `unknown`. The web (P5c) offers `windows` from 28.74, words what starts Puddle again from `windows_start`, and reads a supervisor left running from `incomplete` with the daemon stopped, offering Start Puddle. `cli/e2e/windows-shutdown.test.ts` covers it end to end on native Windows.
- **British English everywhere**: comments, documentation, commit messages, UI copy, and identifiers you choose (`colour`, `initialise`, `behaviour`, `licence` as the noun). Exception: never rename third-party API surface — CSS `color`, `Array.prototype.normalize`-style library methods, and external config keys keep their canonical spelling.
- TypeScript strict; no `any` without a comment justifying it.
- Every REST/WS shape is a zod schema in `packages/shared`; daemon validates input, web imports the inferred types. Never define an API shape locally. The schemas are a versioned protocol: any wire-shape change bumps `PROTOCOL_VERSION` per `packages/shared/PROTOCOL.md` in the same commit (additive → minor, breaking → major).
- Launcher compatibility and daemon-update approval share `cli/src/lib/connection/handshake.ts`, reached through host control/inspection before API access. Desktop and CLI supply confirmation callbacks; background CLI launches relay the prompt over private parent/child IPC. Cancellation, missing approval and `--no-upgrade` never update an older live daemon. Later HTTP/reconnect checks only verify; never add a second upgrader or bypass the host authority boundary.
- Shut down (28.67, `docs/roadmap/shutdown.md`) is one deliberate action through local/SSH `/frontend/shutdown` and private host-wide control only, never `/api`, the connector or a profile lease. It is not a close path: never add a prompt, timer, setting or stop to closing a tab or window, Ctrl+C, `puddle kill` or `refresh`, or attached-daemon teardown. Sessions stop only through the reviewed stop with exact consent, stay stopped and never auto-resume. A stopped window suspends its socket and queries, and only Start or the visible 30 s probe reads again.
- Host maintenance and runtime inspection gates use shared `supportsApplicationFeature` with a fixed introduction version. Keep current-major compatibility separate from that floor: a later major resets its minor but retains existing features. This check never grants authority or replaces the handshake.
- Application minors 28.37 to 28.46 are upstream's. The fork's run from 28.47 (they were 28.37 to 28.109 before 2026-12-30), and the next fork minor follows `PROTOCOL_VERSION`. `shared/src/fork/application-gap.ts` keeps a pre-merge fork peer (28.47 to 28.118) from counting as holding upstream's floors. `shared/test/fork-protocol-floors.test.ts` holds a copy of the mapping in `docs/roadmap/upstream-merge.md` 2.1.
- Ordinary daemon bootstrap initialises the mandatory runtime default only when no runtime selector exists and the archive includes runtime support. Validate both executables, publish the initial runtime before the daemon and retain generations referenced by either selector after interruption. Preserve existing runtime pins; staged activation selects only explicitly reviewed components.
- Bootstrap and staging verify/extract/hash the same private archive snapshot and share the bounded receipt writer. Stamp only newly extracted supported generations; never rewrite or retrospectively verify reused trees. Unchecked local archives retain `checksum_verified: false`. Preserve a durably receipted generation after later failure for retention/collection.
- Remote maintenance requires a separate host-approved exact-device/registration/grant identity. Pairing grants none; only `connectorLocalRequestSchema` can mutate it, never remote administration. The daemon independently checks private registration/device/grant state on every maintenance authority check and invalidation is permanent for that control lease. Connector `/api/host/updates` bridges to bounded private control, never ordinary daemon HTTP. Reuse host-owned staging and the existing coordinator; redact private evidence, paths, free-form messages and repository configuration. Dedicated child channels renew only with browser participation and close on cancellation/revocation. Keep ordinary profile HTTP/WS permissions unchanged, offline recovery local/SSH and reconnect observation-only.
- The migration preflight keeps its pinned POSIX `ps` call and reads the shared hidden `Win32_Process` worker on Windows (`sessions/migration/windows-processes.ts`), never a PowerShell of its own. Follow children only when born after their parent, bound terminal roots by the time just before the owner was asked for its state, leave console hosts and Puddle helpers (encoded form included) out, and list each live root's console members through a ConPTY helper kept for these reads alone (`windows-consoles.ts`, its read-only `console`/`members` requests, before the table, exiting a minute after its last read), never the helper that holds the daemon's PTYs. A member whose table row cannot confirm it is listed without its command, never left out. Fail closed on a non-GUI orphan created since the earliest live root only when the helper cannot tell a console, never run that read against made-up test pids, and answer `inspection_failed` on failure, timeout or a root that has gone. It runs on the dialog's read and once per ended limited turn, never on auto-continue's poll. On win32 a switch plans the target's resume launch through `planPtySpawn` before the stop (`sessions/migration/windows-continue.ts`), resolving the binary and never spawning. A newline is always refused, and `%`, `!` and `"` only when the agent starts through cmd.exe. The profile settings route and automatic continue share that check, and any refusal leaves the session running, so automatic continue switches by itself on Windows too. A refused target launch before intent restores the session's own permission mode when it resumes on the source.
- Independent terminal monitors own a `TerminalProcessReader` for their exact main PTY generation. Cache only a verified TTY, recheck the root in every scoped snapshot, and discard the cache on replacement, inspection failure or monitor disposal. Failed scans must not become successful empty snapshots that imply child exit.
- Agent history routes live in `http/routes/agent-history.ts`: they call only the history services, refuse every Origin, read grant tokens from `Authorization` only and never take owner slots.
- Connection authority lives in daemon `security/` and CLI `lib/auth/`; browser credentials, connection tokens, host authority and agent signal nonces have separate audiences. Never read a remote master token into the client, persist a connection token, or put invitations in registry records/background logs. Renew streams only through explicit resource ids on the client-participating control channel. Revocation detaches viewers without stopping agents; reconnect never replays uncertain writes. The shared production browser gateway also fronts Vite. Settings → Remote & Sync uses frontend-local `lib/host/remote-access.ts` over the current local/SSH transport; registration secrets travel through stdin and host inspection returns public metadata only.
- Mobile access uses self-hosted Better Auth Google/GitHub OAuth only (at least one provider, public signup with provider-verified email, no email/password delivery or recovery), separately trusted application delivery, maintained Noise XX and exact host-approved browser keys. The remote protocol (`REMOTE_PROTOCOL_VERSION`) is versioned separately from the application protocol (`PROTOCOL_VERSION`) and the runtime protocol (`RUNTIME_PROTOCOL_VERSION`). Each host/profile has an independent registration, account binding, identity and browser grants under `remote/profiles/<profile_id>/`; the single supervised connector reloads only changed profiles. Remote leases carry a host-selected profile; daemon `security/profile-access.ts` checks HTTP access and filters WS events. Local/SSH leases stay host-wide. Profiles still share OS-level terminal/filesystem authority. Startup deletes legacy host-wide registrations and revokes their grants; no profile inherits them. Desktop-led account registration uses a five-minute browser-approved hash; its one-use verifier remains in frontend memory and goes only to the machine status/redemption endpoints. Host identity generation and browser approval remain on the host. `puddle remote … --profile <profile-id>` and Settings → Remote & Sync manage host registration, pairing, approval/revocation, disable and local/SSH-only identity reset; desktop settings also delete saved registrations, revoking browsers while retaining the host identity and revoked audit records. Deletion/replacement retires the old relay record through machine-only `/remote/unregister`; private `retired/` files under each registration retain at most 32 routing contexts for bounded, idempotent retry, including supervisor starts without an active config. Disable/offline hosts remain registered; never deduplicate by label. Deletion is capability-detected and never exposed through the encrypted remote admin protocol; configuration lives in `~/.puddle/remote`. The complete remote operation allowlist is `connector/src/policy.ts`. New remote operations require review there and in daemon `security/profile-access.ts`; never bypass the shared host lease boundary. See `docs/mobile-access.md` and `docs/acceptance/mobile-access.md`.
- Authentication verification uses isolated temporary homes, sanitised subprocess environments and deterministic fake agents. `test:e2e` exercises actual built frontend replacement; `test:ssh` provisions an ephemeral loopback SSH server. Browser/desktop rendering and interactive SSH acceptance remain manual in `docs/acceptance/connection-authority.md`.
- Puddle home initialisation migrates owned legacy `0755` directories to `0700` before authority access; never rely on `mkdir`'s mode to change an existing directory. Keep `scripts/install.sh` aligned with shared `initialisePrivateHome`; symlinked, foreign-owned and group/other-writable homes remain rejected, and authority subdirectories retain strict validation. Migration tests must include legacy permissions, not only private `mkdtemp` homes.
- Account config writers live under daemon `agents/accounts/`. New writers call `assertPuddleOwnedConfigDir` before touching `account.config_dir` and change JSON files only through `updateJsonFile` (atomic rename, rerun on a concurrent change, no symlink following, abort on corrupt files with a message that never quotes content). Never `writeFileSync` an agent's `settings.json` or `.claude.json` directly.
- Agent-specific behaviour (flags, env vars, session-file locations, status regexes, foreground process recognition, permission dialog layout via `promptAnswer`) lives ONLY in that agent's folder under `packages/daemon/src/agents/<id>/`; `index.ts` exports its adapter. Shared contracts and provider-neutral helpers stay at the `agents/` root. Core session logic must stay agent-agnostic. When you verify a CLI flag against an installed agent version, record the version you checked in a comment in the adapter. An adapter that declares `launchOptions` (its model and effort catalogue) must honour `LaunchOpts.model` and `effort` in launch, resume and headless arguments. The daemon stores a choice only when the selected runtime release's `RUNTIME_AGENT_CAPABILITIES.json` (open schema, separate from the closed `RUNTIME_CAPABILITIES.json`) names that agent in `launchOptionAgents`, written from the adapters with a catalogue. A release from before that list counts as Claude Code and Antigravity when it declares `launchOptions: 1`, so a new catalogue never reaches an older owner. An optional `chatProjectSeed()` returns the files a new chat project starts with (Claude Code: its assistant output style and the project settings selecting it). The core checks every path before the folder exists and writes each file exclusively inside the new folder only. An optional `continueSeed()` returns fixed text for a continued chat project (instructions, seed files, edit paths, digest). It takes no argument and reads nothing, so no chat text reaches it. Claude's texts are pinned by digest. Its permission seed holds `Edit` rules only, never an Artifact or shell rule and never a permission mode, and whether Claude honours it is fact H11.
- Terminal-session agent icons are transient hints from `sessions/terminal-agent-monitor.ts`, using the main PTY’s foreground process ancestry and adapter-owned `matchesProcess` hooks. Never convert the placement to an agent, adopt its conversation, change its activity status, or inspect extra shell tabs to choose the session icon; clear hints on exit/suspension and retain terminal-blue styling. A separate notification observation uses the recognised main-PTY agent’s adapter patterns: explicit busy evidence arms one idle notification; a successful process scan can establish child exit, whereas suspension, backgrounding and inspection failure cannot.
- Desktop SSH authentication keeps only the latest askpass request per original SSH target; replace visible and queued stale requests, cancel on helper disconnect/SSH parent exit, and keep distinct hosts serial. Attach prompts to the target's frontend window (the connect dialogue/picker during initial connection), display the target, and cancel queued/visible requests and reject late helpers when that host closes. Never infer host identity from password/2FA prompt text or the focused window.
- Native file-manager reveal belongs in `cli/src/lib/host/file-manager.ts`, shared by local browser and desktop frontends. `GET/POST /frontend/file-manager` requires frontend browser authority and exact mutation Origin; advertise and dispatch only for the actual local target, never from a localhost URL heuristic. Keep paths bounded and absolute, pass literal OS arguments without a shell, recheck authority after filesystem inspection, and never open a file through its associated application. File rows, folders, empty tree space and path-backed tabs share the menu action; remote transports and older frontends omit it.
- Desktop forwarding links obtain an application-scoped proxy invitation in the authorised renderer before opening the system browser, which does not share Electron's login. Terminal links and port chips share `ports/forward-link.ts`; browser frontends keep the reusable landing page and synchronous tab opening.
- Desktop notification focus requires trusted typing, pasting or clicks inside the notifying session’s main terminal or its chat view within five seconds; passive window/tab focus, scrolling and PTY output never suppress alerts. Desktop clicks explicitly activate or open the exact session tab even when its URL is already selected. Desktop notifications use bounded main-frame IPC and native Electron delivery; never treat the preload bridge as an OS permission grant. All desktops show host/project, session and preview in that order: native subtitle on macOS, escaped ToastGeneric text blocks on Windows (retain silent audio), and session-first body on Linux. Capability-detect `notificationSubtitles` before sending the optional subtitle to older shells. Settings exposes a test and the last delivery result, with permission/signing guidance for macOS `UNErrorDomain` code 1. macOS releases without a Developer ID certificate use an ad-hoc app signature, verified during release; unset empty `CSC_LINK`/`CSC_KEY_PASSWORD` before packaging and pass `--publish never` so only the release job publishes artefacts; never disable signing with `identity=null`, which leaves an unbound Electron linker signature. Notification delivery still requires system approval; removing quarantine is not notification authorisation, local ad-hoc delivery and click handling were verified manually; release signature checks never emit test notifications.
- Terminal URL, file-path and `puddle://` links share `terminal/links/link-buffer.ts` for bounded wrap reconstruction and cell coordinates. Keep URL joins conservative (there is no host existence check); file paths retain resolve-validated alternatives. Puddle links (`terminal/links/puddle-links.ts`, M10c's finder) never join a hard break and drop a link that may go on past the margin, so a link is never offered short. Standalone copied links are normalised in `terminal/clipboard/copy-text.ts`, preserving surrounding prose and other Markdown.
- Terminal Mermaid/LaTeX rendering reads bounded xterm buffer regions through `terminal/rich-output/rich-output-buffer.ts` and fits overlays to the original cells. Reuse the Markdown renderers and theme/security settings; never rewrite PTY bytes or resize its grid for rich output. Keep source toggles, selection, redraw invalidation, scrollback and alternate buffers covered.
- The optional adapter hook `chatTranscript` (chat mode) locates an agent's transcript without blocking, projects its lines into the shared entry union and gives each record's chain fields. The core pages it through `sessions/transcript/` and never parses agent records. Pages hold whole lines, stay within their entry, byte and read budgets, and take content-checked cursors with no daemon state. Never read a whole transcript into memory. Only `sessions/transcript/service.ts` locates a session's transcript: its real path must lie under `profilesDir` and keep the name the hook's `transcriptName` gives it, and every read is bound to the checked file's identity. A subagent's file (`agent`, 28.59) comes from the hook's `subagentPath`, must resolve inside that checked transcript's own folder without being a link, and keeps the name `subagentName` gives it. The live follower (`follower.ts`) reads only what `TranscriptService.locate` returns, polls with `stat` as the truth (a watch is a hint, win32 polls only) and answers near-tail `after` pages from its bounded ring or not at all. The hook's `conflictCopyLabel` reads the labels of the merge's conflict copies, so the core never hard-codes an agent's file names. `GET /api/sessions/:id/transcript` (28.55) serves pages through that service to local and SSH clients only: keep it out of the connector table and profile access until the reviewed remote package (chat-mode C33).
- Whether an agent tab shows its chat or its terminal is one decision, `useTerminalViews` in `web/features/chat/`: the tab strip toggle, the pane body, the warm terminal set in `KeepAliveHost`, the `tab.toggleView` hotkey and the palette all read it. The chat needs an interactive or headless Claude Code session on a 28.56 host, else the tab shows its terminal and keeps any stored `view`. A pane showing the chat never adopts the terminal's container, so the terminal stays warm and unchanged behind it. Keep one toggle, in the tab's tray, never a second one inside the chat or over the terminal.
- The chat renders Claude's prose only through `chatMarkdownToHtml` (the shared Markdown factory's chat policy: no raw HTML, no images, http(s) links only, maths and Mermaid on) and `sanitizeMarkdownHtml`. The owner's own messages stay plain text. Every turn item shows, at least as one secondary line, so nothing in the transcript disappears without a trace. It is a transcript projection, separate from Ripple's screen projection.
- Experimental Ripple lives under `terminal/ripple/`: a bounded reading projection above the unchanged native input path. Share Markdown parsing and rich-content rendering with existing previews/overlays; keep session overrides local, the Appearance default off, and shell terminals native. It is not a conversation parser or a second terminal log.
- Terminal clipboard handling lives in `terminal/clipboard/clipboard.ts`: unsolicited OSC 52 writes are stashed; explicit copy gestures may accept one delayed reply. Plain Ctrl+C copies only a visible, non-blank selection, never the stash, and clears both after copying. Keep replay/focus cancellation, clipboard-read denial and Command+C versus interrupt semantics covered. Agent-owned mouse selection remains intact.
- Outside tmux, Codex 0.157.1 skips OSC 52 after a successful native clipboard write unless an SSH marker exists. Its adapter supplies an empty `SSH_TTY` when absent (preserving real values); the separate lifecycle app-server retains its own environment. Clipboard acceptance must use separate host/client clipboards: same-machine native copying can mask missing terminal output.
- An observe attach (28.56, no size) never resizes the PTY on either backend. A web terminal whose container has no size observes until its first real fit and yields the size when hidden again. A pane's active chat tab keeps its terminal warm (unpaused) in the parking area.
- Terminal attach and disk snapshots must preserve mouse encoding as well as tracking. The pinned xterm serialiser omits encoding; `pty/xterm-mouse-encoding.ts` restores it from emulator state. Keep normal/alternate buffers, disabled tracking and encoding resets covered when changing this boundary.
- Owner input in the runtime owner is a key or a paste: `pty/terminal-reports.ts` (`terminalReportsOnly`) leaves out device, focus, colour, mode and pointer reports. The daemon sends such a message as `script`, and the owner, the legacy `PtyManager` `input` event and every ask path treat it as no input, while its bytes still reach the PTY. Keep it separate from `ownerTyped` (owner activity) and `ownerKeyed` (peer takeover), which count pointer presses and cursor keys differently on purpose.
- Compilable file support uses providers under `packages/daemon/src/`: generic mode/watch/run orchestration stays in `compilation/`, while tool discovery, command arguments, dependency parsing, artefact promotion, and source navigation stay in the provider (LaTeX in `latex/`). The web consumes advertised extensions, actions, eager support and artefacts; never hard-code a generic compile path to TeX. Code providers in `code/` run only on demand. Their only execution path is a terminal (25.0): clients open a fresh terminal placement in the source project/worktree, run from the source directory, and retain a shell after exit/interrupt. Compiled recipes build in that same terminal and execute a fresh managed binary only after a successful build. Never replay the command on resume; retain active run directories until their terminal exits. There is no captured-output fallback for programming languages. Notebook cells use Puddle Monaco editors over the shared JSON buffer, drafts, undo and conflict handling. Protocol 25.2 adds explicit cell/range execution and live output; header/open-tab Run All shares that path, while Run to Executed Copy retains compilation artefacts. Apply results by stable cell id and source snapshot without replacing newer edits, and preserve outputs during typing. `notebooks/` owns persistent Jupyter kernels keyed by canonical notebook path until explicit restart/shutdown or daemon exit; Interrupt preserves variables, dead kernels never replay a run, and live execution reuses the same bounded Jupyter bridge. Notebook Python selection (25.1) discovers incomplete environments too; only explicit installation invokes fixed packages through that interpreter's pip. Private temporary kernelspecs pin the exact Python, preserving venv symlinks; never overwrite host kernelspecs. New blank `.ipynb` files receive a version 4 notebook template, while saves of existing files remain literal. Shared bounded process execution lives in `compilation/process.ts`. Settings → Editor uses a language picker and the same command form as per-file tab settings. Resolve commands as file override → profile language default → source-aware provider default; preserve existing file overrides and keep host-specific commands out of portable settings sync.
- Per-model usage (K19): the optional adapter hook `usageScopes` (Claude's in `claude-code/usage-scopes.ts`) places a model name, a `/usage` window key and a limit text in a model family. Core capacity (`accounts/account-checks.ts`) counts only the windows of the session's stored `agent_model` family, the one a switch carries, and counts every window when the adapter cannot place the model or key, or the limit names another family. Never change a session's model to avoid a switch.
- History grants live in daemon `security/history-grants.ts`: in memory, the token as a digest and its reply key, minted after attach for eligible interactive agent runtimes and written to `runtimes/<id>/history-route.json` asynchronously. Never add a launch variable, never mint in the offline removal phase, never retry or poll.
- The history skill installer is agent-neutral `agents/accounts/history-skill-installer.ts` over the adapter hook `reconcileHistorySkill`, with Claude's copy, ledger `puddle-skills.json` and recorded swaps in `agents/claude-code/history-skill.ts`. Staging lives in `puddle-skills-staging/`, never inside `skills/`. It runs at account creation, boot reconcile, pre-launch and a changed `historySkill` PATCH only, under one lock per account. Never remove a copy in place, never change an edited copy or the owner's own skill, and keep `puddle-history` reserved in shared config.
- The history skill report (application 28.94) is computed on each read from M14a's inspection and kept nowhere. The Sessions line reads it on each opening, after a change of `historySkill` or `sharedAgentConfig` in any window (`history-skill` is a shared root) and after a failed toggle in that window only, never on a timer or focus, with its own reconnect read off. It shows account lines only from a settled report whose `enabled` matches the switch. Local/SSH only.
- The continue preflight (`history/continue-preflight.ts`) refuses only before its reads and answers every later field as read or `unknown` with a reason. It reads the manifest on the daemon's thread through `archive/manifest-entry.ts`, one record, never while `HistoryImports.busy`, starting no read after 500 ms (one stalled read can still make an unguarded reconcile's Windows rename answer busy, a known limit), and caches only in bounded maps keyed by file identity or source digest. It writes nothing, and `history/continue/` stays agent-neutral. Its estimate holds the profile's history worker for about 2 s, so a search made then can answer `history_busy`.
- Agent storage lookup hooks, including `usageStats`, may be asynchronous. Any account-wide discovery must yield to the daemon event loop, bound file reads to the metadata actually needed, and reuse unchanged results across polls; putting synchronous filesystem work inside a background promise still freezes every API and PTY.
- A running login is watched by `agents/accounts/login-watch.ts` (application 28.83). Adapters declare `loginEvidence` (paths compared by stat only, never read), an optional `loginCheck: 'presence'` and a `loginScreen` verdict, all in their own folder. The watch exists only while a login PTY lives: no timer, listener or check runs without one. A presence-only check never sets the flag outside a watched login whose screen shows the agent ready, and screen text stays in memory. Every login ending, including any exit code and the dialog's close request, checks again.
- The optional adapter hook `liveRateLimits(account)` returns the agent's last recorded rate-limit windows. It reads only from the account's Puddle-owned config directory, starts no process and never touches credentials. It is the `live_report` usage source for continue target selection (`sessions/migration/target.ts`) and the parity check (`agents/accounts/parity.ts`), which share the login check and capacity rule in `agents/accounts/account-checks.ts`. The optional hooks `checkSubscriptionLogin` (a login check that ignores API credentials in the daemon's environment, never used to refuse a launch), `transcriptRetentionDays`, `connectors` (listed only on request) and `sharedConfig.categories` serve the parity check. Any of them that starts the agent runs after the account's retention floor.
- The optional adapter hook `carryAccountState(ref, source, target)` copies a conversation's per-account state that the shared store does not hold (Claude's `tasks/<session id>/` list) during a migration, after the source exited and before the account changes. The core (`sessions/migration/carry.ts`) checks both folders with `assertPuddleOwnedConfigDir` first, never lets a failure stop the migration, and removes only the created files when the session goes back to its source. Copies go through `agents/accounts/carry-files.ts`: copy, never move, never through a link (nor a linked parent folder), never over a newer target file. `agents/accounts/carry-ledger.ts` records each account's list after a hand-off. A target leftover is removed only when both accounts hold a record and the file still matches it. A list not carried drops both records. The rollback writes removed files back.
- Native conversation discovery returns normalised metadata only and never transcript bodies. The core owns eligibility, canonical-worktree mapping, watch debounce, adaptive fallback polling, missing confirmation, and placement materialisation; adapters own store roots and parsing. Exact live rebinding comes only from an adapter lifecycle channel — catalogue recency must never be used to guess the active conversation.
- Puddle's account skills (`puddle-history`, `puddle-peers`) share `AccountSkillInstaller` descriptors, one `skills:<account id>` lock, one ledger and one staging folder. Keep skill bytes in generated asset modules (`scripts/build-*-skill.mjs --check`), write only behind `assertPuddleOwnedConfigDir`, and never change an edited copy or an owner's skill of that name. The peer skill pre-approves read verbs only, and its launcher runs the pinned helper from `PUDDLE_AGENT_HELPER_DIR`, never a skill-folder script. Codex gets the same switch through an `instructions` target, `<CODEX_HOME>/AGENTS.md` with its own ledger (`agents/codex/peer-guidance.ts`): create it only when absent, never change an owner's file, and add no `-c developer_instructions` until XF7 holds for launch and resume.
- Hook/plugin lifecycle channels declare an adapter-owned installed-version check; a failed or unsupported check must launch normally with `native_sync: fallback`, never claim full synchronisation optimistically.
- A live agent is an internal stable runtime whose `activeSessionId` may change after a native clear/resume/fork. Keep PTYs, shells, sidecars, environment, signal nonce, ports, logs/screens, and the one-runtime-per-conversation index together when changing this path; placement switching is serialised by the lifecycle mutex. The Codex adapter can hand off an exact saved fork or fresh chat to an independent runtime while keeping the source terminal and shells in place.
- External owners reuse `agents/defaults.ts` and adapter lifecycle resources. Runtime hook authority is separate from controller authority; only exact lifecycle observations can acquire profile/provider/native-ref claims. Codex disposal awaits app-server exit before ownership is released. Production composition uses them by default (see the 0.4.0 release requirement above).
- External runtime mutations carry the caller's explicit segment/placement address. Native switches clear the owner binding; commit segment history, placement effects and cursor in SQLite before `bind-placement`, then acknowledge events. Never fill a stale request from the client's latest state. Snapshot inspection preserves the owner's grid; resize is a separate fenced mutation.
- Daemon boot holds the runtime controller claim and reconciles authenticated external owners before legacy reconciliation. Commit retained events, immutable placement/segment changes, private environment/turn state and cursor together, then bind the owner and acknowledge history. Never expose private replies through public audit events or replay execution on failure. Durable prepared/running bindings stay protected even when an owner is unreachable; inspection alone never acknowledges events or proves owner death. Keep external ownership out of legacy PTY controls and auto-resume until their specific controls have external routing. Retry disconnected control streams without replaying commands; retire only under the exclusive owner claim, with delayed starts fenced and all final observations committed atomically. Missing/incomplete history cannot authorise resume. Confirmed terminal losses follow existing auto-resume. A verified changed kernel boot can recover a retained active session or a clean exit with runtime-owned SIGTERM evidence for its exact active segment. Retire under existing claims and consume the durable reboot observation once before resume. Natural exits and explicit stops stay ended. Same-boot agent loss remains explicitly resumable until supervisor cleanup proves provider descendants have ended. Release the controller only after application writers stop; daemon shutdown detaches external owners. Accepted update shutdowns also flush SQLite and persist their bounded exact-owner checkpoint before controller release. Invalidated dispatch, failed drainage or checkpoint publication must retain the controller and application storage; a checkpoint is not replacement-adoption proof. Application 25.8 exact-operation status nonces request fresh private adoption receipts. Require a newer controller, exact staged executables and all retained owner identities/cursors; interrupted owners never prove continuity. The worker also corroborates fresh host control and authenticated HTTP authority before accepting evidence; older receipts cannot satisfy a new nonce.
- Runtime helper sources stay provider-owned through `runtimeAssets`. External owners copy them once into private `helpers/`, record their digests and exact Node path, and keep mutable turn records in `hook-state/`. Shared account hook dispatchers and the OpenCode plugin loader must retain V1 selection/argument semantics for older live owners. Never fall back to mutable account code when a pinned helper is missing, and keep its executable/native release dependencies until the owner exits.
- The peer helper `daemon/src/peers/helper/puddle-peer.mjs` is the one core runtime asset, merged with the adapter's own by `runtimeAgentAssets` before the single pin. Regenerate `assets.ts` with `node scripts/build-peer-helper.mjs` (`--check` finds drift). Every change to the helper bumps its number in the same commit (`const HELPER`, shared `PEER_HELPER_VERSION`, `peerHelper` in `RUNTIME_AGENT_CAPABILITIES.json`) and adds a new digest pin in `daemon/test/peers/helper-assets.test.ts`, never editing one a release has shipped. It imports only `node:` modules, reads no environment variable and only its own `peer-route.json`, and never sends a mutation twice.
- Peer grants live in `security/peer-grants.ts` (token shapes in `peer-token.ts`, route file in `peers/route-file.ts`). Keep only digests in memory. Every attach and every narrowing change revokes synchronously, then checks again: never keep the old token until the new file is written, as history grants do. Exclude exactly the `programme`, `huddle_spawn` and `huddle_lifecycle` launch kinds, never `peer`, and never copy the history grant's `=== null` test. Read a chat's switch and provenance on the placement the runtime now serves. The remote-lease origin of a launch lives in `runtime_launch_origins`, never in `launch.json`. Stores call `onPeerChanged`, `onPeerControlChanged` and `onPeerSettingsChanged` after their writes, and `chatChanged` is the hook for takeover (X17). The grant has no holder count, timer or log line holding a secret.
- Peer control lives in `peers/`, reached through `/agent-peer` (`http/routes/agent-peer/`, outside `/api` and never forwarded by the connector). A chat reaches only chats it started, in its own profile, and every check that can refuse runs before any write. Puddle sets no default limit (D25): each `peerLimits` field starts unset, a start or ask checks it only when set, and counts come from stored rows with no timer. The flood guard (`peers/limits.ts`) counts cheap reads only and never refuses a start, an ask or an open wait. An ask writes its `peer_turns` row, then sends once through `askFor`. A lost or uncertain reply means observation, never a second send. The owner's tree stop is not gated on the peer switch. The guard checks a token, never the process that sent it, and host control issues authority to any process of the owner's OS user. So never present the tree, depth, takeover or per-chat switch as a defence against a hostile chat (SPEC §2, "The same-user ceiling" and "The runaway bound"). Binding a request to its runtime's processes is X33, built only when the owner asks for it.
- The puddle-history skill's `SKILL.md`, `search.mjs` and the sh launcher `bin/puddle-history` live under `agents/claude-code/skills/puddle-history/`, ASCII and LF. `scripts/build-history-skill.mjs` generates `skills/puddle-history-assets.ts` (`--check` finds drift) and a test pins every digest. The skill reaches its launcher through `${CLAUDE_SKILL_DIR}`, and Puddle adds no PATH entry for it. Never add a `.cmd`, `.bat` or `.ps1` launcher. The script imports only `node:`, reads only the route file beside its helper folder, sends no words or link before a probe shows the reply key, exits 0 and prints only the lines SPEC §5 lists.
- Independent provider attention is one replaceable condition per owner, not an alert history. Clear it on resumed work, native switching and deliberate stop. Migration 038 commits exact condition/placement metadata and delivery claims; wait for settled reconciliation and recheck status, placement and stop intent after preview reads. Deliver only conditions at most five minutes old through existing profile-filtered notification paths. Claim before emitting to avoid restart duplicates; a lost delivery is not retried. Keep preview bodies out of runtime metadata/public audit, use adapter-owned native previews or an exact-condition bounded owner read, and suppress outstanding preview callbacks after daemon shutdown.
- Independent owners keep one open permission prompt in `runtime/state/prompt.ts`, only when the launch resource sets `promptEvents` (its prompt hooks were installed), advertised as agent-state `prompt_events: 1`. Owner memory only: never journal, logs or `state.json`. Only exact prompt signals of the bound conversation, turn signals, native switches, exit and stop change it; status signals never end it. Absent `prompt_events` means unknown, not none open.
- Prompt answers (28.61) reach only owners advertising `prompt_answers: 1`. An older owner drops the connection on an unknown request. The owner rechecks the prompt id, agent and screen in its serial queue, then types one digit as human input. Dialog parsing is adapter-owned through the `promptAnswer` hook (Claude: `agents/claude-code/prompt-dialog.ts`, layout unconfirmed until fact R9). It fails closed on any doubt, never picks "don't ask again" and never answers twice. Refusals use the fixed wording in `runtime/controller/prompt-refusals.ts`. A lost reply is `prompt_uncertain` and is never resent. Remote denial lives in both the connector policy and daemon profile access.
- Independent terminal owners reuse `TerminalAgentMonitor` with bounded process inspection of their main PTY only. Publish transient hints through authenticated owner state; disconnect clears the public hint. Busy evidence arms one idle condition; confirmed child exit may alert while the shell stays running. Clear prior attention on a changed foreground identity, lost hint or resumed work. Never infer child exit from suspension, backgrounding or inspection failure, inspect extra shells for the hint, convert terminal placement kind/status, or adopt a native conversation.
- Independent owners retain main-terminal OSC titles with exact segment/generation in the observation journal. Bound partial parsing, reset partial state and deduplication at native switches, and coalesce only within observation runs. Commit titles and cursors together; preserve historical placement titles, user overrides and native names. Extra shells must never rename the placement.
- Runtime service cleanup consumes migration 039's indexed queue of atomically ended bindings, at most 32 rows/four workers per pass. Acquire launch, dispatch and owner claims; validate the exact service target/user and retain retirement fences. Require positive registration absence through a reachable manager after unregistering, even after successful commands; errors remain pending. Reinspect historical removed records on repeated invocation. Completed database receipts suppress background repeats, but cannot prove current service absence for release collection. Drain cleanup before closing application writers. Keep registration removal distinct from orphan-descendant proof and reference-aware release/history collection; never delete pinned resources here or use cleanup receipts to auto-resume agents.
- The internal removal runtime phase under `host/removal/` acquires update/controller/installer exclusion before opening SQLite, requires an existing current schema without migration, and reuses runtime reconciliation and serial controls. Review binds exact owners, placements, native refs, terminal generations and pinned releases; output cursors and sizes do not change interruption impact. Keep retention distinct from stopping, refuse pending stop replay, and drain admitted work before releasing claims. Retain the outer removal guard across service shutdown and offline runtime handling; child commands inherit installation exclusion and the controller must drain before guard release. Internal service teardown reuses exact definition/process/shutdown checks, preserves definitions until confirmed shutdown, and requires controller ownership plus fresh supervisor absence before completing unregistration. The bounded private `installation/removal/services.json` record pins exact service reviews, original definition bytes and selected release; definitions may contain environment values and never leave host storage. Updates and removal share `host/installation/action-writer.ts` for durable serial intent. Reopening cannot repeat a consumed action; explicit inspection needs fresh process/service/source evidence. An active record fences daemon/selected-service startup, update ledger mutations and the embedded installer; status reads remain available, and missing selectors never authorise legacy bootstrap. Cancel only an entirely unattempted service plan under exclusion, atomically retaining one private cancelled review. Attempted removals require recovery. Internal `host/removal/restoration/` publishes and syncs original service definitions without replacement, records reload/enable intent and verifies consumed commands without replay. Retain controller/update/installer exclusion and the removal fence until fresh source/shutdown/enablement checks permit ordinary startup. Bound historical restoration records; never restore application data or change runtime selectors. Application 25.18 gates trusted local/SSH removal inspection and explicit restoration before `puddle install daemon` takes its already-installed shortcut. Export only bounded state/id; never private service sources. Pin the selected helper and exact removal id, require an existing journal for continuation, and observe an exact hand-off before ordinary authenticated startup. Application 25.19 connects public removal to durable remote disablement, service stops and a fresh offline runtime review. Retain by default; interactive approval or `--stop-runtimes` stops exactly reviewed owners. Record completion after controller drainage and bind it to a fresh attempt id so older receipts cannot complete failed attempts. Fence connector startup/re-enablement during removal. Keep persistent hosts out of legacy deletion. Application 25.20 adds coordinated `--purge` with separate runtime-stop consent, verified retirement and a kernel reboot barrier before fresh worktree review/deletion. Retain permanent locks/claims, pinned binaries and private recovery records; active purge fences installation/restoration even after data detachment. Continue bounded deletion only after positively acknowledged calls; lost replies are observation-only. Ordinary removal and upgrades need no reboot. Release collection runs through mandatory bounded maintenance outside the upkeep it pauses, retaining the current controller and update/installer claims. Reuse fresh reference review and exact inode quarantine. Runtime executable retirement requires an unchanged fence across verified kernel boots; update retirement requires ended groups and exact service removal. Preserve binding/native/replay data and archived terminal operations. Protect successful rollback history per component using ledger chronology; ambiguous archived ordering remains pinned. Full native platform/provider/reboot acceptance remains required. Runtime persistence health callbacks receive successful saves too; only actual degraded reports latch a failure, and one writer's success cannot clear another's failure.
- External runtime shell observations are private: never broadcast `env-delta` values to public subscribers or terminal output. The owner seeds capture separately from command overrides, enforces its gate/denylist/caps, and injects current values into new PTYs. Coalesce journal observations only between retained lifecycle/control barriers; commit their application effects and cursor before acknowledgement. Profile capture policy converges by inspecting owner state; extra shells take captured values from the owner. Purge returns the owner count only after its retained observation commits.
- Terminal and interactive/headless agent launches use `RuntimeLauncher` by default. Resolve the installed selector and inspect the host service manager before launch intent; missing support must not fall back to in-process PTYs. Only legacy migration fixtures supply `DaemonOptions.runtime: false`. Persist launch context and SQLite intent before one supervisor dispatch, hold the launch claim through adoption, and never fall back/replay after an uncertain reply. Retirement and service collection must acquire that claim too. Drain pending launches before closing writers. Pin per-runtime shell hooks once; missing pinned copies are errors. Seed terminal colours from the last frontend report before spawn; the owner answers OSC 10/11 for all its PTYs during controller loss. Reconcile newer colours through placement-fenced private updates, preserve them when a new daemon has no report, and capability-detect older owners by theme-state omission. Preserve baseline environment below captured values and explicit command overrides. Interactive launches seed exact preset refs or persist bounded pre-launch native-ref snapshots; ambiguous recovery fails and live rebinding requires exact lifecycle events. Owner version checks determine native synchronisation, never the presence of one hook event. Headless launches bind their initial native ref through the first structured turn; programme asks use durable operation-to-runtime/turn routing. Code-execution terminals use the same owners: commit canonical managed-run references with launch intent (migration 034), preserve them through failed/interrupted/unavailable owners, and prune only after confirmed clean owner exit. Explicit terminal resume never repeats the programme.
- External runtime controls retain the caller's placement through bounded serial queues and recheck request authority at dispatch, including project archive. Persist stop intent before sending once; lost acknowledgements require observation, never retransmission. Explicit stops suppress auto-resume. Archive waits for complete clean owner exit even after its main PTY has ended, and worktree pruning refuses unconfirmed external ownership/descendant cleanup even with force. Production creation/resume/migration and orphan cleanup remain enablement gates.
- External terminal viewers use the committed placement/segment/generation address. Preserve the snapshot cursor boundary, bound queued output/input, recheck lease/profile authority after awaits, and abandon queued commands after an uncertain response. Native switches or owner disconnection require a fresh attachment. Historical views read only their own immutable checkpoint. Keep `terminal_placements` ownership explicit when launching either backend; never choose an old external screen merely because a placement has runtime history.
- External runtime port discovery uses authenticated live inspection, exact committed placement/segment and current sidecar roots/hidden ports. Invalidate cached process scans on disconnect, native switches and terminal/provider changes; recheck validity after process listing. Historical or unavailable owners never fall through to saved PIDs or legacy roots. Bound cached owner references; forwarding uses the same scanner.
- External runtime live emulators keep runtime identity while raw logs use native-lifecycle segment ids and terminal generations. Boundary/exit checkpoints freeze the existing emulator queue; never reset terminal modes or move later output into an old segment. Missing checkpoints are explicit gaps, not permission to load another segment. Durable placement bindings, mutation fencing and production history-budget reclamation remain enablement gates.
- Runtime turn IPC uses monotonic runtime-local identities, exact native-ref admission and reserved result-journal capacity. Controller loss leaves accepted work running; recovery reads outcomes without resubmitting input. Migration 035 reserves private run/operation/runtime/turn/placement/segment/ref bindings before programme dispatch. Recheck profile and running-programme authority before sending or consuming results. Duplicate runner operations fail. Maintenance drains programme prompt dispatch separately from result observation; later runner RPCs wait within bounded admission and are discarded on shutdown. Daemon shutdown interrupts programmes while accepted external turns continue; explicit cancellation addresses only the original turn/placement and never retargets after native switching. Migration 036 records spawn ownership with its placement, then binds the exact runtime with launch intent. Durable programme stop requests fence pending spawns, and boot never automatically resumes an undispatched spawn. Cleanup targets recorded runtime ids, never a replacement in the old placement; report unconfirmed stops in programme events and retry only on explicit cancellation. Migration 037 marks only exact authorised programme reads consumed; this does not assert runner delivery. Reclaim oldest consumed terminal results under the 128-record/16 MiB owner limit, reserving worst-case reply bytes before dispatch. Keep unread/running outcomes protected and retain a durable monotonic turn watermark after pruning. Reclamation must roll back with failed intent/observation writes. Explicit unread-result disposition and host-wide storage accounting remain rollout gates.
- Codex 0.164+ interactive fallback uses `--no-daemon` when its lifecycle bridge cannot start. Keep it marked as degraded synchronisation and preserve older CLI arguments. A bare modern TUI may attach to a shared daemon that retains conversation ownership for 60 seconds after terminal exit; that lifetime must not escape a Puddle restart.
- Codex 0.154+ `--remote` refuses permission overrides on resume/fork and restores saved thread permissions. Lifecycle-bridged launches strip every counted override (`agents/codex/permissions.ts`, read from source). The proxy sets skip permissions on top-level `thread/start`/`resume`/`fork` and refuses replies that differ from what Puddle shows. No request restores an account default, so `adapter.promptsRestoreRefusal` makes SessionService refuse a skip-off resume of a saved conversation (409 `skip_downgrade_unsupported`) before writing. Never show "continuing with prompts on" unless it is true.
- Gemini CLI 0.73.0 (K22, read in its bundle, no signed-in run yet): `env()` adds `GEMINI_FORCE_FILE_STORAGE=true` and `unsetEnv` removes inherited keys, Google credential variables and `CI` from the agent PTY. The login runs in the account's own `loginFolder` (`puddle-login`), the only place `GEMINI_CLI_TRUST_WORKSPACE` is set; never trust a user's project for them. Its check is presence-only and never opens a credential file. A never-prompted chat can neither resume nor restart under its id, so `unstartedConversation` lets Resume start a new conversation in the same placement, recorded as `session_ref_restarted`, only with a runtime declaring `freshRefs: 1`.
- Profile-local agent defaults and per-account command flags live in Settings → Accounts. Resolve both at launch, pass literal argv through runtime 1.4+ (upstream 1.3 joined with the fork's Windows 1.3), and keep provider flags off login/discovery and internal helper binaries. A session's own model or effort removes those options from that launch's flags, a move to another account takes the target account's flags, and the built-in Codex default only reaches a 1.4 runtime. Adapter hooks `withoutLaunchOptionArgs` and `commandFlagIssue` own the provider rules: Codex refuses stored permission options a remote resume refuses, and Antigravity refuses its managed options.
- OpenCode 2 interactive/headless launches use `--standalone`, including interactive integration fallback. OpenCode 1 keeps its existing private-server arguments. Never attach runtime work to an account-wide background server whose lifetime Puddle does not own.
- Every Claude Code process Puddle starts gets `CLAUDE_CODE_DISABLE_AGENT_VIEW=1` from `agents/claude-code/agent-view.ts` (peer agents X53), so its agent view cannot start a supervisor Puddle does not own. Use the variable only, never `disableAgentView` in a settings file or anything in `.claude.json`. The job inspections that read an existing supervisor are the one exception.
- Antigravity (`agents/antigravity/`, K23) gives each account a Puddle-made `<config_dir>/home` by moving `USERPROFILE` (Windows, keeping `HOME` for Git) or `HOME` (POSIX, naming the owner's global git config through `GIT_CONFIG_GLOBAL`). Its sign-in is the computer user's, so `singleAccountPerHost` holds one account per host across profiles. Keep that rule adapter metadata, never an id check in core. Never read the credential store or run `agy logout`. Refs are adopted only from the launch snapshot plus Antigravity's workspace cache, never as the newest conversation in a folder. It needs a runtime release listing it in `providers`.
- `AgentLaunchError` is a refusal, not an unavailable hook: runtime and legacy composition must propagate it without bare-CLI fallback. Use it when foreground-mode selection cannot verify the native CLI version.
- Adapters whose CLIs mint conversation ids (currently Codex and OpenCode) snapshot their existing account/cwd refs before spawn and resolve only a newly appeared ref; recovery validates cwd + native conversation creation time when catalogued, falling back to the placement creation time for legacy rows. Never recover them as merely "the newest conversation in this directory" — concurrent/shared-worktree sessions then collapse onto one agent session ref.
- **Resolved status finding (2026-08-03):** Codex 0.146.0's live idle composer is `› … <model> · <directory>` after ANSI stripping; the older `? for shortcuts` guess never appears. The adapter and Phase 7 acceptance table pin the observed regex. OpenCode's status patterns and Gemini CLI's, read in the 0.73.0 bundle (K22), remain awaiting live verification.
- History work (export reading, archive rendering, the index and, later, every search) runs in `daemon/src/history/worker/`, never on the daemon's thread: `better-sqlite3` cannot be interrupted. One hidden child process per profile (`worker/process.ts`, `windowsHide`, never detached) starts on its first request and ends after an idle period, leaving no process or timer. It is killed only after its close deadline. puddled starts no `worker_threads` worker: terminating a thread inside native code or garbage collection can crash or hang the daemon. The worker treats a lost channel, `SIGTERM` and `SIGINT` as a close (`worker/port.ts`), and its port disconnects only after its last reply has been written. Tasks register by name in `worker/tasks/index.ts`, loaded when a request first names them, with a contract in `tasks/contracts.ts` (the index's in `tasks/index-contracts.ts`), and the host never changes for a new task. Never import a task, a contract or their dependencies into that registry: each cold start pays for what it evaluates (`registry.test.ts`). Workers keep Node's compile cache in `cache/history-worker/<key>` (`worker/compile-cache.ts`), and the daemon removes other builds' folders at start. Only the list and the index tasks keep the list cache (`beforeHistoryTask`). Messages are versioned, validated on both sides and bounded. A reply too large is an error. The entry resolves beside the daemon bundle (`history-worker.mjs`, a `build-tarball.mjs` entry with a smoke test) or beside `entry-path.js` in `dist`. Vitest bundles it with esbuild (`test/helpers/history-worker.ts`). Callers put `drain()` in the maintenance and shutdown drain lists and `drainProfile()` before a profile folder is removed. Tasks poll cancellation at safe boundaries. Loop-delay gates use `test/helpers/loop-delay.ts`.
- History imports (28.87) are local/SSH routes in `http/routes/history/`, with every history error mapped to HTTP in its `errors.ts` alone. `HistoryImports` (`history/import/coordinator.ts`) is built once in `daemon.ts` with the history workers and starts nothing at boot. It joins the first update pause phase beside request admission, stays out of release collection's pause (no release reference, and collection runs every 30 minutes) and closes before application writers in shutdown. An upload streams through `import/upload.ts` with no buffering, and the import runs outside the request, never holding `HostAdmission`. Deleting a profile runs the existing refusals first, then 409 `profile_has_history` without `history=delete`. With it, `history/deletion.ts` cancels and awaits the import, then drains the profile's worker. `http/profile-folder.ts` then moves the folder aside inside `profiles/` (refusing the whole deletion when it cannot), the rows go, and `http/tree-removal.ts` removes it without blocking the daemon thread, stopping when shutdown or a host update pause (`stoppingLongWork`) drains requests. Deletions take those steps one at a time. Never call a synchronous or whole-tree `rm` there: leftovers are reported as `files_left` and removed by the next deletion or a purge, never at boot or listed as profiles. Keep counts cheap and bounded (`history/counts.ts`): never walk a whole store or open SQLite for purge counts. Both history WS messages stay out of remote leases and the connector.
- The Claude app archive under `profiles/<p>/history/claude-app/` is written only by the history worker's import (`history/import/run.ts` through `archive/store.ts`). Never overwrite a manifest it cannot read: a newer one refuses the import (`history_archive_newer`), a corrupt one is kept beside as `manifest.corrupt-<day>-<n>.jsonl` and rebuilt from chat front matter. Never delete an archived chat: a changed chat keeps the old file as `<uuid>.superseded-<day>-<n>.md` (hard link before the rename), and a chat missing from a later export stays. `HistoryImportService` (daemon thread) owns `history/imports/<id>/` staging and removes it after every ending, a killed worker included. Remove stale staging only through its `removeStale`, and pass `run` only parts inside that staging. Paths come from `history/paths.ts`, which refuses links at every level. The worker loads the writer lazily so other tasks stay small.
- The history index (`history/index/`, M8a) is a cache of chat and archive text in `profiles/<p>/history/index/index.sqlite`, opened only in the history worker (never on the daemon's thread, tests included). Rebuild it only when the file positively fails its version or schema check or SQLite reports it corrupt; a passing open fault is the `unavailable` coverage state. Keep `journal_mode = DELETE`: no sidecar may outlive a slice, so a drained profile folder can be renamed. The runner's close hook closes it before a thread ends. One transaction per slice (at most 4,096 lines or 8 MiB), written after the reading, so a cancel leaves no row. The daemon's thread reads the catalogue for it in pages of selected columns (`index/catalogue.ts`); the worker never opens `puddle.db`, and loads transcript hooks through `agents/chat-transcripts.ts`. Archive sources come from the list's reconciled view (`archive/view.ts`), and an archive hit is addressed by message number, never by byte offset. `index/text.ts` names no agent or tool. Replies carry counts, ids and fixed words only. A passing fault (reader, account folder, adapter `locate`, history folder) defers a source and never makes it missing or gone; after `INDEX_DEFER_TRIES` in a row it is `parked` until the next source page names it, so `waiting` reaches 0. The index's view of the archive keeps a rebuild notice in `manifest.rebuilt` for the owner's next list.
- Index work (M8b) runs only inside a demand window: `HistoryIndexService.demand(profile)` (`history/index/service.ts`) opens or extends one for 120 s, and nothing else may start index work. `index/builder.ts` sends one slice at a time, newest first, and only after the last settled; when the window closes it closes the index through `history-index-close` and gives the thread up, leaving no thread, handle or timer. Constructing the service starts nothing and makes no folder. It joins the update pause after the imports in their group and shutdown beside them, but stays out of release collection's pause. Its pause drain ends, through `HistoryWorkers.releaseWhenIdle`, every thread that may hold an index once that thread's other work has finished, so no index file stays open through a pause. Profile deletion ends its window inside `profileDeletionHistory.end`, between the archive reads and the import. Keep stats and catalogue checks in the worker, and coverage to counts and fixed words.
- Archive reads (28.88) go through `history/archive/service.ts`. Every file read uses the guarded text reader (`archive/text-reader.ts`: lstat at every level, real path, same device and inode, 64 KiB chunks, 8 MiB a call), never a bare `fs` call. Split messages only with `fences.ts` (`ArchiveLines`) and check each marker against its offsets record. Decide the prose escape per line from the file (`archive/prose.ts`), never from a cut piece, and check a block range with `partHolding`, which reads only as far as the range's end. The list and offsets rebuilds run in the worker through a two-second bounded wait (`history_busy`), never on the daemon's thread. Profile deletion calls `HistoryArchive.end` before the import and the worker. Raw text replies use `untrustedTextHeaders`. No error or log carries a title, text or path.
- Past-chat search (28.89) runs in the worker (`history/index/search.ts` and `index/search/`); the daemon's thread only admits (`history/search-service.ts` with `read-slots.ts`), reads project conversation ids and chooses placements (`SessionStore.linkedPlacements`). A search never opens the index outside a window: no `demand` window, no worker call. The index's own tokenizer builds the expression and a TEMP table checks every hit read back. Never read a `fts5vocab` of the main index (it reads every document of each term) or use a prefix the prefix index does not serve. Never run FTS5's AND or a multi-token phrase unless one term is rare (`search/scan.ts`), and bind a rowid bound as a BigInt: FTS5 ignores one bound as a REAL. Call `bm25` only on a match set the probe saw end within `SEARCH_CANDIDATES`. Time every new statement with `scripts/history-search-scale.mjs`: none may pass 250 ms at 5 million rows. Searches pause before the index in the update pause, stay out of release collection, close beside the index at shutdown and end before the index's window in profile deletion.
- Past-chat links (28.90) go through `history/resolve.ts` (`HistoryResolver`), admitted by `HistorySearch.resolve` on resolve slots of their own, never a search's. A resolve never sends its own index slices: only `HistoryIndexService.prioritise` catches one source up, through the window's builder. Answer `moved` only on positive knowledge (no conversation, a refused one, or `absent` after a caught-up source), never for a passing fault. The conversation page (`TranscriptService.pageForConversation`) serves only a conversation that may be an index source and locates its file with the index's strict `locateTranscript`, with asynchronous calls only. Neither logs a ref, uuid, title or path.
- The continue builder (`history/continue/`, M15a) is agent-neutral: `grep.test.ts` refuses any agent, agent tool or agent file name there, and adapters hand it seed files as plain text. It runs only as the history worker's `continue-build` and `continue-estimate` tasks, streams the chat file once through `ArchiveLines` and the archive's own header and fence rules, and keeps at most one part of output. Every file is an exclusive create in a folder the caller made, with no temporary file or rename. `history/source.json` is written last, after every folder is synced, and is the only completion mark. The builder removes nothing, even after a failure: the caller owns the folder.
- A continue (`history/continue/service.ts`) checks everything before `start` answers, then prepares and builds in the history worker, and registers as its only commit point. Before it, a failure, cancel or pause removes only the folder it made, in the step `removing`. After it, the manifest `continued` record is written as a cache that may be missing, nothing is removed or retried, and the operation ends `done`. A leftover is a folder with no repository row whose Git exclude file holds Puddle's `/history/` line. Continues and imports of one profile exclude each other. `history/continue/` stays agent-neutral: the seed comes in through `history/continue-seed-source.ts`.
- Storage exhaustion must not interrupt live PTYs. `storage/` owns asynchronous capacity checks and bounded, coalesced runtime observation retries; log/snapshot writers own bounded history and retry backoff. User writes and native switches are never replayed. `logs/retention.ts` defaults inactive bulk logs to three days, preserving the exact replay tail, snapshots, shell history and terminal ids; never expire native conversations or worktrees. Keep GET `/api/storage` local/SSH-only (host-wide paths), and preserve 507 errors plus explicit unsaved-state warnings.
- Runtime lifetime lives in `runtime/lifecycle/`: prefer independent systemd/launchd jobs; an unavailable manager permits a detached owner only for an owned `nohup`/`none` installation marker. Label it `host_session`, verify its own process group and kernel boot before starting work, and block daemon replacement while limited/unknown owners run. Process-group separation and SIGHUP handling do not prove logout/cgroup survival. Never retry a recorded dispatch through another backend or signal arbitrary recorded PIDs during cleanup.
- SQLite is the source of truth for sessions; PTYs are ephemeral attachments. Schema changes require a migration. `packages/daemon/src/db/migrations/` stays the official repository's list, counted in `user_version`: it gains only upstream's own entries, byte for byte, and its index keeps upstream's text. Fork schema changes go in `db/fork/migrations/` as the next fork entry, counted in `application_id` (`PF` high half, SPEC §3 "Two migration tracks"). Prefer fork side tables to new columns on upstream tables. A merge that brings an upstream migration rebuilding a table the fork track altered needs a written review in docs/roadmap/upstream-merge.md 1.8 first. Legacy single-counter files (53 to 67) are copied to `puddle.db.before-fork-track-<n>` and bridged once; never change `db/fork/bridge.ts`, `copy.ts` or the SQL of F01 to F15 (pinned by `test/db/fork/legacy-sql.test.ts`).
- Independent runtimes share managed memory grants through `runtime/resources/host/`; initialise the sealed ledger before controller ownership, admit essential state before dispatch and retain the exact process-memory claim until OS exit. Screen, log, checkpoint, transport and adapter-owned bridge buffers spend that same allowance. Graceful runtime shutdown cannot refund a still-live process; only fenced exact retirement reclaims its grant. Idle returns and startup contention use bounded asynchronous retries. Adapter lifecycle contexts carry the allowance and an explicit unavailable-synchronisation report; memory pressure must not kill the native CLI or silently claim full synchronisation.
- Daemon release metadata derives its database ceiling from both migration lists: `FORK_CAPABILITIES.json` states the pair, while `HOST_CAPABILITIES.json` keeps its strict single field at `max(upstream ceiling, 67)` for pre-merge readers. Compare pairs through `db/fork/compare.ts` (shared rules in `shared/installation/fork-schema.ts`). A candidate without fork metadata never takes a database on the fork track. Refuse opening a newer schema on either counter before writes. Update preflight and the drained shutdown checkpoint must fit the candidate ceiling. This is existing SQLite migration evidence, not a fourth protocol or rollback permission. Never restore old application data over continuing runtime events.
- Chat project creation goes through `worktrees/chat-project-service.ts`: `planChatProject` checks with no write, `prepareChatProject` makes the folder and no row, `registerChatProject` writes the rows and is the only commit point, and a prepared folder is removed only through `removeFolderBounded` before it is registered. Launch refusals that need no write live in `SessionService.preflightLaunch`, which `create` calls, so a new one goes there.
- Every Git mutation shares the `WorktreeManager` mutex keyed by the canonical Git common directory (`gitMutexKey`), so linked worktrees, source-control actions, fetches, and worktree lifecycle commands cannot race Git's lock files.
- New repositories default to an empty `default_base_branch`; migration 023 clears all existing defaults once, preserving later explicit choices. An empty repository default follows the branch currently checked out at its registered clone path for each new agent/terminal (detached HEAD falls back to `main`). Resolve it under the Git mutex; keep the setting empty and existing placement branches fixed. Explicit session branches/directories take precedence. The new-session dialogue must not submit an automatic branch/directory preview as a fixed choice. Sharing the registered clone also accepts its current unborn branch before the first commit; resolve that directory before requiring a branch ref, without synthesising a commit.
- This is a public MIT repo: no company-, team-, or person-specific names anywhere (code, tests, docs, examples). Do not copy code from AGPL-licensed projects.
- **Terminology**: a "session" is always an immutable _Puddle placement_ (`sessions.id`: project + canonical worktree + conversation overlay). An agent's own thread is a "native conversation", stored in `agent_conversations`; its public identifier is the "agent session ref" joined onto `Session.agent_session_ref`. A live "runtime" owns the PTYs and may move between placements. Never conflate these three identities in code, comments, or UI copy.
- Design tokens in `packages/web/src/styles/tokens.css` are the single source for colour, type, radius, and spacing; the Tailwind config, xterm theme, and Monaco theme derive from them. Never hard-code a hex value or font stack in a component. UI conventions live in `SPEC.md` §12.
- Remote Web Push is an explicit device opt-in. Connector-local `/api/notifications/push` and `/test` bind to the admitted Noise device under its participating lease; browsers never supply a device id. The daemon sends a bounded conversation preview and exact placement ids over the owning profile’s private connector IPC after checking notification preferences and project mute. Adapter-owned `notificationOutput` reads exact bounded assistant text; other agents use the terminal emulator tail. Dispatch rechecks host enablement and exact device grants without creating or renewing a browser lease. The service stores private vendor subscriptions and VAPID keys, routes only opaque AES-GCM previews (legacy subscriptions retain generic alerts), restricts vendor destinations, and expires dead subscriptions. Capability-detect `remote_notifications`/`push_public_key`, then `remote_notification_previews` (daemon 22.5 plus connector) and `push_encrypted_previews` before exchanging a device preview key inside Noise. Keys never reach the service. Worker/native clicks carry validated project/session destinations and remote host ids across reloads. Every received push must show a notification (Safari’s visible-only requirement); opted-in mobile push also alerts while focused. Live delivery is suppressed for confirmed push bindings, and identical event tags replace racing alerts. Live web/mobile alerts and encrypted push use `[ABBRV] Session title`, sharing the project rail’s saved abbreviation or derived fallback through `shared/project-abbrev.ts` and the bounded title formatter. Prefix only the private push copy, preserving plain live event titles for native desktop subtitles. Never cache host content in the notification worker. Notification tests expose progress and results beside their controls, bound browser reads, and reconfirm the host subscription; late browser replies must not resume a timed-out test.
- Remote/mobile UI distils the frontend: reuse dashboard card content, session glyphs, shared dialogues and the new-session dialogue. Read each profile's desktop project/session order and use the shared ordering helper. The terminal title opens the shared dropdown for active-project sessions; the host/project breadcrumb returns home. Keep host catalogue connections separate from the singleton workspace transport, scope caches/drafts to service/account/host, and detach hidden terminals. The mobile session rail sits on the left and expands over the content from that edge; it fits five-character project labels, uses desktop gold controls with status-coloured session glyphs, and aligns its collapse control with the workspace toolbar. It shows only the active project's non-archived sessions; Files uses bounded tree/file reads and an eye toggle for the shared Markdown/HTML/media previews, including validated custom host roots. Long-pressing a file opens Download, using the same 8 MiB JSON `preview-asset` route as remote previews (21.1); pending saves cannot cross hosts or connection generations. PDF.js consumes fetched bytes directly because the remote CSP forbids blob requests; HTML scripts run only inside the sandboxed `/preview.html` shell with its separate response CSP, never by relaxing the app’s script policy. The terminal image picker shares desktop image paste, preserves images up to 4 MiB, recompresses larger originals up to 20 MiB with a notice, shows progress/cancellation, and inserts into the last-used input (composer draft or terminal) without submitting or crossing connection generations. Connector-local `paste-upload` stages at most one 4 MiB image per browser connection in acknowledged 64 KiB chunks, then dispatches the existing paste route under the host lease; feature-detect `remote_image_uploads` before calling it (21.2). Ordinary requests retain their 256 KiB cap. Remote allowlist additions belong in `connector/src/policy.ts` with denial tests for neighbouring operations.
- Collapsible disclosures use `components/ui/disclosure.tsx`: native keyboard semantics with a Lucide chevron, never browser triangle markers. Connected browsers share compact account-style cards; desktop wraps them in the shared disclosure, and pending identities remain visible before approval. Registration opens the browser directly from the UI click on the client machine, never through a daemon opener. Remote status polls must not disable or relabel controls; only explicit operations show pending state. Remote access and profile sync share Settings → Remote & Sync; both browser lists hide revoked records while the host retains the audit history.
- Shared terminal touch gestures distinguish quick scrolling from held local selection. Selection must never send agent mouse input or copy automatically; Copy requires an explicit tap. The same terminal menu offers Paste even on empty cells; read the clipboard only on tap, preserve xterm paste encoding without adding Enter, and cancel insertion after a terminal/host/connection change. Mobile file text uses native DOM selection with held-drag extension and the same Copy action, and its path dialogue resolves files/directories against the current browse root through the existing nil-session directory target.
- iOS terminal input lives in `terminal/input/ios-input.ts`: it keeps xterm's hidden textarea filled with blank padding (never typed text) so the spacebar trackpad requires two native caret steps per arrow key and ignores smaller movements, and forwards only keyless insertions/IME commits that would otherwise edit that padding. Never mirror or reconstruct the application's input; taps stay with xterm so mouse-aware applications receive them. Other platforms keep xterm's input unchanged. Key strips use `mobile/TerminalKey.tsx`: one-shot Ctrl/Opt/Shift modifiers live in `terminal/input/input.ts` and `touch-modifiers.ts`, accept CSI/SS3 arrows without consuming device replies, and unmodified arrows follow the live cursor mode. Keys activate on touch release, and `keepTerminalFocus` makes any strip tap keep or raise the keyboard.
- Programmatic terminal input (`sendTerminalInput`, composers, touch Paste) refuses a terminal that is not ready (`wsManager.isReady`: socket open and replay arrived) with a reason instead of dropping it, so callers keep their draft. The chat's fail-closed draft guard reads Claude's composer from the settled xterm through `readTerminalDraft` and `terminal/ripple/tui-draft.ts`. It sends nothing itself, and anything but `idle` blocks.
- Editor view state lives in bounded browser-local stores under `features/editor/`, scoped to transport and tab/layout identity. Save Monaco state before model disposal; consume explicit source reveals once. Restore preview positions before publishing scroll, and terminal positions only after replay. PDF tabs use the owned PDF.js viewer; only generated LaTeX PDFs enable inverse SyncTeX. Restore after page geometry is ready, anchor pinch zoom after layout, and never capture loading or hidden zero-sized surfaces.
- A return to the window reads only what asks for it by name (roadmap responsiveness D5). The query client defaults to `refetchOnWindowFocus: false`. Lists that only Puddle's own actions change are invalidated through `lib/queries/window-invalidation.ts`, which tells the other windows on the origin, never with a plain `invalidateQueries`. Opt a query in only when no WebSocket event keeps it current, and add it to "Focus opt-ins" in `docs/acceptance/responsiveness.md`: `focus-opt-ins.test.ts` keeps the two in step. Polled queries catch up through `lib/queries/poll-focus.ts`. `test/dev/perf-focus.mjs` fails on any other read after a focus, or a shell render.
- A `test:preview` script or headless window case that loads the shell calls `closeReleaseNotes(page)` from `web/test/dev/release-notes.mjs` after its context's first load. It decides from the build's own sources whether a frontend note opens: a release whose changelog has no `### Frontend` section opens none. Fixture pages never mount the notes. The native window checks under `desktop/test/windows/native/` still click the notes' Close directly and hang on a release with no frontend note. Kept screenshots are named through `screenshotPath(name)` in `web/test/dev/screenshot-path.mjs`.
- Every hook in a React component runs **above** that component's loading gate. `pnpm lint` enforces `react-hooks/rules-of-hooks`: a hook after an early return changes the hook count when the gate flips and React blanks the whole page (this shipped once, in v0.0.22).
- Layout-tree node ids are **unique within a tree** (`layout-tree.ts` "Node identity"). Anything that COPIES a tree re-ids the copy (`reidNodes`) and anything that combines trees deduplicates (`dedupeIds`): ids are the tiling area's React keys and resizable-panel ids, so a repeat aliases panes and throws "Panel ids must be unique" mid-render (this shipped in v0.0.22–v0.0.23, when it blanked every window).
- A render throw is now caught (`components/error-boundary.tsx`, mounted around the routed view and at the root — SPEC §12), so a crash is a legible message rather than a white page. That is a net, NOT a licence: it neither fixes nor hides anything, the console still gets the error and component stack, and the two invariants above are still what keep the app rendering.
- Prefer small modules with one responsibility over utils grab-bags. If a file passes ~300 lines, look for a seam.
- Every `node:child_process` spawn passes `windowsHide: true`: a console-less parent (desktop, service, scheduled task, detached frontend or owner) otherwise opens a visible console window on Windows. `pnpm lint` runs `scripts/check-windows-hide.mjs`, which refuses an unhidden call in `packages/*/src`, `packages/*/scripts` and `scripts/` unless a `// windows-hide-exempt: <reason>` comment sits on the line before the statement (POSIX-only tools, or GUI programmes that must stay visible, such as the browser opener and Explorer). Only the literal `true` counts, and one marker exempts one call. Git (`git/exec.ts`) is the computed exception: hidden exactly when the daemon has no console (`\\.\CONOUT$` opens), otherwise sharing it. Tests may only lower their counts in `scripts/lib/windows-hide/test-baseline.json` (`--write-baseline` after removing calls). Keep `detached` for children that must outlive their launcher: a non-detached Windows child joins libuv's kill-on-close job. Never change stdio to make the flag apply, and never hide the terminal CLI's ssh, whose prompts use its console.
- Web production builds use `vite.build.config.ts` with only web dependencies; the default `vite.config.ts` adds the authenticated development frontend gateway. Keep CLI imports out of the production configuration so filtered Docker installs remain buildable.
- Remote runtime images explicitly make package metadata, configuration and public assets readable by their unprivileged users. The service's `/data` must start at mode `0700`, owned by UID 10001: Docker copies this metadata into fresh volumes. CI builds from a private checkout and runs `node deploy/remote/test-images.mjs` with a real service volume, read-only filesystems and dropped capabilities; never rely on the operator's umask or relax permissions on deployment secrets. The app's Caddy binary must have no privileged-port file capability: it serves port 8080.

- Remote Settings pairs this device through `PairDeviceDialog` (camera or pasted link); host registration starts on desktop. Keep scans inside the current app context so a Home Screen app uses its own IndexedDB identity. Validate invitations through the shared schema and retain exact host approval. Camera frames are decoded locally, and tracks stop on dismissal/backgrounding, including late permission grants. The application permits its own camera; sandboxed previews deny it.

## Housekeeping — read this, future agents

Huddle implementation follows `docs/roadmap/huddle.md`; record shipped contracts,
tests and open gates in `docs/acceptance/huddle.md`. Definitions live separately
under `.puddle/huddle/<random-hex-id>/` in the explicitly declared worktree. Shared
graph/value/binding validation lives in `shared/src/huddle/validation/`; keep it
data-only and do not infer runtime support from the existence of document schemas.
Reuse SessionService/runtime controls and existing status/turn observations for
huddle agent lifecycle nodes and triggers. Do not build another lifecycle manager
or status detector. Prioritise finishing features with focused existing checks.
Agent resume/restart nodes declare `lifecycle` and require lifecycle-1 owners;
`huddle/operations/lifecycle/` uses SessionService and migration 50 launch attribution.
Retain original intent and impact review; never repeat an uncertain lifecycle call
or adopt its replacement into spawn cleanup. Worker APIs return same-execution handles.
`runtime/huddle/state/` retains a separate private ledger with atomic cursor,
activation and operation records. Never reset dispatch consumption after a lost
reply, and reserve outcome storage before external work. Ledger recovery assumes
the lifecycle caller has fenced outgoing workers; it is not process-death proof.
`runtime/huddle/execution/` routes captured graphs with durable correlated joins;
never join different root events, event emissions or feedback activations, or
acknowledge fan-out before every downstream admission commits. The scheduler
records routing failures and cancels dependent work. `runtime/huddle/owner.ts`
composes an independent process with private control under `transport/`, sharing
runtime claims, host memory grants and lifetime checks. Public lifecycle
admission is exposed through the routes below; attach/ask dispatch now shares
the ordinary runtime turn service.
Do not infer support for an operation from entry-point existence.
Runtime protocol 1.2 adds a separate native-turn source under
`runtime/state/native-turns/`; keep it independent of ordinary event acknowledgement.
Retain exact hook identities, segment/placement scope and immutable ask context.
Do not infer completed turns from idle status or borrow attribution from a later ask.
Retain bounded attribution for asks ended before hook acknowledgement; delayed
starts must not become external input, even after attribution capacity is exhausted.
Bound records/pages, charge retained/write memory and expose gaps/pending persistence
without killing unrelated PTYs. Hook-based interactive and headless controls report
observations. Headless command keys are invocation correlations, not provider-issued
ids; bind native identity before publication and require result plus exit 0 for success.
Failed binding must keep later asks unavailable. Codex source observation lives in
`agents/codex/turns/`; preserve exact RPC attribution through early events/cancellation.
Its owner uses trusted in-process lifecycle delivery and per-frame observation progress
to keep segment scope ordered through batched native messages and capacity retries.
Legacy loopback delivery cannot advertise this source. Huddle completion-node delivery
inspects provider availability as well as protocol support.
Application 27.0 adds the closed `huddle` session kind. Migration 43 and
`db/stores/huddle/placements.ts` retain one immutable placement per
project/canonical worktree/definition. The common runtime inventory records its
role/capabilities without a terminal segment; preserve ordinary launch fingerprints
and compatible runtime control. Application 27.1 exposes local/SSH inactive authoring
through `huddle/control/service.ts` and `http/routes/execution/huddle/`. Require
explicit registered project/worktree roots, recheck request authority and selected
runtime support after async work, and never arm or launch during create/open.
Source publication may outlive a failed placement insertion; retain it for
discovery/open and never retry creation after a lost reply. Existing placement
opens and read-only inspection do not require a capable current default. Deny
remote profile leases. Callers must check scope and runtime support before new
placement intent; keep huddles out of ordinary session
creation, PTY controls and runtime restart. `runtime/huddle/controller/` supplies
role-aware discovery, observation and retirement. Keep huddle clients separate
from PTY clients under the existing controller claim. Persist observation versions
before notifying; project session status/cursor atomically and never replay work
on reconnect. Include this projector in maintenance pause/drain. Only exact clean
exit plus launch/owner/memory claims releases ownership; a crash retains unresolved
resources and never enters ordinary auto-resume or onboarding. Selected-daemon
startup uses `host/startup/huddles.ts` to check retained requirements read-only
before service mutations and after asynchronous supervisor probes. Bound the
inventory and per-row contract bytes, use passive metadata, and never migrate or
replay work during inspection. Compatible startup remains available for interrupted
owners' inspection/recovery; it is not proof that they recovered.
CLI removal review/help names huddle triggers and scripts alongside agent/shell work.
Keep retention distinct from Stop: zero live terminals does not mean an idle huddle.
`RuntimeLauncher.launchHuddle` shares ordinary launch admission and supervision,
requires an installed capable release, validates captured activation before intent
and observes uncertain dispatch without fallback. `runtime/huddle/lifecycle/` owns
the role-specific preparation; `controller/controls.ts` serialises exact-owner
Apply/Arm/Run/Interrupt/Stop. Apply/Arm/Run/Interrupt require an inspected owner and
activation through `controller/observations.ts`; compare inside the queue and
recheck authority/Stop synchronously at dispatch. Copy queued inputs. The internal
`records` method binds one live owner and validates bounded history pages through
`controller/history.ts`; ordinal cursors enumerate rows, not outcome updates.
Refresh earlier pages for changed outcomes. Application 28.2 exposes local/SSH
lifecycle and history through `huddle/execution/` and `http/routes/execution/huddle/`.
Start/Apply use `HuddleService.withSnapshot` under the repository lock and require
an inspected saved digest. Rearm retains the current activation. Public schemas
explicitly project owner/ledger data; never return private launch evidence or
operation inputs/targets. Recheck declared worktree bindings after async admission.
The installation event id in `huddle-host.json` is not authority.
Unsupported execution is rejected before launch.
Migration 48 adds `huddle_runtime_spawns`; host admission lives under
`huddle/operations/spawns/`. The private `sessions/creation/caller.ts` hooks record
placement and exact runtime consumption inside existing store transactions. Never
use synthetic puddlang runs or follow a later runtime in the original placement.
Keep ordinary programme fingerprints unchanged, reject combined caller authority,
and recheck account/owner scope before preparation. Retain consumed mappings under
bounded admission; do not evict them to permit another spawn. Boot must exclude
unbound huddle spawn placements from automatic resume. The durable stop flag is
intent, not exit evidence. Migration 49 retains readiness receipts and one consumed
stop attempt. `spawns/service.ts` shares normal session creation, exact native-control
inspection and queued runtime stopping. Persist readiness before returning it;
historical results never imply a currently usable agent. Check exact runtime identity
and placement before readiness/cleanup. Consume cleanup in the queued stop review,
never resend an uncertain stop or follow a replacement placement.
Ask/spawn caller provenance lives in `runtime/huddle/state/operation-origins.ts`.
Commit it with operation intent, charge the ordinary ledger limits and never
rewrite it from the current owner during observation or settlement. The existing
`operations` row/wire shapes stay unchanged. Missing legacy provenance uses the
original immutable launch identity, never an inferred replacement identity; recovery
must preserve that evidence before rebinding. This does not enable owner recovery:
retain positive descendant fencing, one-shot replacement admission and exact host
receipt authority as unfinished gates.
Owner spawn queues live under `runtime/huddle/operations/spawns/`; share bounded waits with asks through
`operations/pending.ts`. Require declared resolved account/provider/project/worktree
resources; save verified readiness before returning execution-scoped handles.
A completed spawn can feed later attach/ask nodes only in the same execution and
explicit worktree. Preserve captured choices across Apply. The independent owner
now serves separate `spawn-*` IPC through its existing authenticated queue. Both
client and owner gate it on optional `spawns: 1` (requires `operations: 2`), which
is now advertised in default build metadata. Keep older ask messages unchanged.
The production daemon now supplies the host spawn service to the shared dispatcher.
Keep ask/spawn execution in `dispatch/turns.ts` and `dispatch/spawns.ts`; share scan,
task and maintenance limits in `dispatch/service.ts`. Reobserve accepted creation
after controller replacement, and read the owner ledger after a lost settlement.
Only an ended call with no admitted or pending creation proves a definite refusal.
Application 28.102 and owner `quietPaging: 1` let the dispatcher page only unsettled
operations (`runtime/huddle/operations/unsettled.ts`, ledger state index). Sweeps still
start at cursor 0 because rows keep their ordinal when rewritten. Read the full ask lane
on the first sweep after attach, maintenance release, a lost settlement and a failed
acknowledgement, since completed asks may still need it. A failed acknowledgement
counts as open work, retried on the next change and never at once. Wake an owner on a project change only
for open work, running tasks or a moved observation version. Never send the flag to an
owner without the capability.
Start/Apply resource resolution lives in `huddle/execution/resources.ts`. Require
explicit account ids, current-profile login, matching declared scripted-turn
providers and the source project; retain canonical registered worktrees. Recheck
after asynchronous admission and before dispatch. Graphs declaring account/provider/
project editors require `spawns: 1` at host and owner admission. Owner cleanup state
lives in `runtime/huddle/state/spawn-cleanup.ts`, reserved alongside spawn intent.
`dispatch/cleanup.ts` observes exact host stops and acknowledges retained outcomes;
never infer cleanup authority from controller loss or maintenance. Interrupt/Stop
request all owned agents; failed executions request their own. Stop keeps the owner
inspectable until cleanup is confirmed, without blocking its command queue. Keep
unknown cleanup visible and rearming blocked; do not stop a replacement runtime.
Honor each execution's captured cleanup policy: `stop-owned` requests exact stops;
`retain-owned` releases the reservation and leaves consumed agents running. Never
read the current activation's policy for an earlier execution. Released cleanup
cannot grant new dispatch or replay. Application 28.101 and `completedCleanup: 1` add
`stop-completed`: only completion requests cleanup, in the completion transaction.
The host (`spawns/completed.ts`) waits at most 30 s for the attention claim, then
releases a taken-over or auto-continue-held chat with no await before the stop.
Its stop sets `completed_stop` (fork migration F08). Share `db/stores/limit-stops.ts` so
that stop never hides a limit or withdraws a second decision. Application 28.8 adds editable Spawn agent
source with explicit resources, mode/title and prompt, returning reply and handle.
Keep template implementations under `shared/huddle/templates/agents/` and registry
composition at `agents.ts`. The inspector reuses account queries and read-only
puddlang context for providers, preserving unavailable selections. Do not silently
choose an account. Template publication stays inactive; gate Spawn on 28.8 and
activation on runtime `spawns: 1`. Application 28.9 adds Prompt spawned agent and
Review spawned agent templates with `scope: "execution"` handle inputs. Require
`executionInputs: 1` at host launch/Apply and independent owner admission. Keep
retained input storage under `runtime/huddle/state/inputs.ts` and join composition
in `state/joins.ts`; commit pinning, ready-join admission and output acknowledgement
atomically. A pin never starts an activation or supplies another execution. Never
replace it with a later value, even an equal value from a different delivery.
Reject optional/any-only pins and feedback destinations. Preserve existing ordinary
join semantics. Templates verify the handle session after execution-owned attach;
worktree declarations remain mandatory. Native-provider
acceptance remains unfinished.
Migration 45 adds `huddle_runtime_turns`. Host-side exact asks live under
`huddle/operations/turns/`, reusing `RuntimeProgrammeTurns.askFor` and the common
busy gate. Shared ordered allocation/result reservation lives in
`db/stores/runtime-results/admission.ts`; never allocate huddle and programme turn
numbers independently. Private bridge authority must bind the exact owner,
invocation, declared worktree/agent and request before using this adapter. Read
huddle outcomes without marking them consumed; acknowledge only after the owner
has durably stored the exact result. Preserve operation identity after rejection,
revocation, acknowledgement and reclamation. Observation/cancellation of admitted
work must not imply new-dispatch authority. `runtime/huddle/operations/` owns the
durable script ask queue and declared session/worktree resolution. Optional
`operations: 1` enables private page/claim/settle commands; preserve legacy owner
metadata and never claim twice after a lost reply. Store exact outcome/receipt
before replying, and retain late results without routing interrupted graph output.
`huddle/operations/dispatch/` now composes the automatic loop with the same
`RuntimeProgrammeTurns` instance as ordinary puddlang. Capability `operations: 2`
adds explicit unsent/unknown failures; only supporting owners admit agent graphs.
`huddle/execution/agents.ts` resolves explicit session UUIDs to exact live agents in
the declared project/worktree. Recheck bindings before activation. Migration 46
persists one cancellation attempt before its exact send. Pause/drain this dispatcher
before connections/projection; shutdown preserves admitted agent turns. Never
redispatch consumed operations during adoption.
Application 28.3 adds local/SSH component template publication. Keep editable agent
template assets in `shared/huddle/templates/`, publication in `daemon/huddle/templates/`
and graph insertion in the web document/inspector layer. Template publication never
changes the graph or starts an owner, and never overwrites differing user source.
Lost replies require source inspection. Prompt/review nodes declare worktree and
agent settings and use existing attach/ask; they require operation capability 2 at
activation. The inspector shares ordinary worktree-file queries for saved local
contracts; unresolved/invalid contracts must not silently fall back to stale captured
settings once the read settles. Resource choices come from existing project/worktree
queries; server activation still resolves exact bindings. See `docs/huddle.md`.
Agent-assisted editing lives under `web/features/huddle/authoring/`: reuse ordinary
session creation, explicit current-profile account choice and exact joined worktree.
Embed its canonical `skill/puddle-huddle/SKILL.md` in the initial prompt; do not
overwrite personal skills or require graph scripted-turn capability for authoring.
Share source-dirty observation with execution controls. One creation attempt per
dialog, no automatic retry after a lost reply, and no activation on save/completion.
`cli/src/huddle/` owns list/inspect/validate, inactive create/open and matching MCP tools.
Reuse the selected puddlang connection authority; require project/id/absolute host
worktree instead of inferring the client cwd. Source validation never executes
modules or opens placements, and is not execution admission. Shared tool schemas
live in `shared/api/huddle/tools/`, split into source, execution and placement contracts.
`cli/huddle/execution/` owns runtime/lifecycle/history/readout-observation tools.
Preserve exact reviewed digests/targets/event ids in JSON requests; never refresh,
retry or fall back after failed mutations. Resume maps to rearm. Keep source scope
explicit and runtime scope bound to the immutable placement. See
`docs/huddle/authoring.md`. Client-bundled schemas/types/templates/fixtures live in
`shared/huddle/authoring/`; `pudl huddle authoring [asset-path]` reads them before
opening any host connection. `huddle_authoring` serves the same client-labelled kit
over MCP without host capability claims. Never interpret asset names as filesystem
paths or write source during a kit read. Generate SDK declarations using
`scripts/build-huddle-types.mjs`; keep its drift/type-check and fake-adapter tests.
Standalone executable fixture code lives under `daemon/src/huddle/testing/`;
`scripts/build-huddle-testing.mjs` bundles the actual SDK wrappers, import loader
and mock client into the kit's `testing/` assets. Keep generation deterministic
and use `--check` after changes to its source dependencies. Execute trusted project
code only through the explicit copied runner command, never during asset reads or
Validate. It has fake fetch/agent replies and per-case process deadlines, not OS
sandboxing or graph/runtime admission. See `docs/huddle/testing.md`.
Structural schemas do not replace source/graph/runtime validation. Placement tools live in
`cli/src/huddle/placement/`: verify kind/profile through the scoped huddle runtime
route before calling the ordinary session GET/archive/unarchive routes. UUID,
project/profile and definition worktree are immutable placement identity. Archive
acts on the current placement owner; unarchive never starts it. Failed mutations
require observation through `pudl huddle session`/`runtime`, never an automatic retry.
Migration 44 persists Stop consumption before sending
shutdown; repeat observation cannot send another Stop. The existing kill/archive
paths delegate to these controls and refuse unresolved owner cleanup. Keep huddle
controls in the common maintenance pause/drain. Automatic service cleanup excludes
interrupted huddles until descendant recovery is proven. A never-consumed attempt
can retire under all owner/launch claims and a durable fence; missing consumed-owner
state cannot. Application 28.0 adds huddle tabs and the initial sidebar/create/inspect UI under
`web/features/huddle/{documents,canvas}/`. Huddle refs use placement ids but never
enter terminal keep-alive, stdin, ordinary Resume or provider controls. Keep kind
selection in `sessionTabRef`, and preserve duplicate huddle views when closing one.
Desktop persistence is format 4 (migrate 2/3); require `windows.huddles` before
opening or saving huddle-containing working sets, including parked project slices.
Keep source links on the existing editor path. `web/features/huddle/execution/`
owns application-28.2 lifecycle/input reviews and paged live history. Start/Apply
use freshly inspected saved source; Run uses the reviewed active target without
saving. Local dirty definition buffers block source activation. Share pending and
uncertain-command state per placement within the renderer, and never retry or
queue mutations on reconnect. Explicit runtime/history inspection clears the
review barrier after a failure; failed observation leaves it intact. Poll only
focused runtime/visible history pages and stop polling after errors. Do not infer
that saved source is the active revision, or that acceptance means completion.
Application 28.13 adds recorded revision/source inspection without a connected
owner. Keep retained placement/launch validation in `huddle/execution/retained/`
and captured recorded review in `huddle/execution/review/retained.ts`; share the
existing bounded review queue and immutable bundle reader. Last-activation reads
use `state/readers/activation.ts` with recorded ledger identity. Explicit historical
digests return no activation settings. Never manufacture a live command target
from recorded data, follow a later activation for entry text, or create runtime
directories during reads. Optional saved comparison binds its digest and rechecks
authority/placement after capture. History's Recorded activation/Execution source
reuse `RevisionDetails`; keep recorded provenance and source distinct from Apply.
CLI/MCP `retained-revision` gates on 28.13. No runtime/database/ledger bump.

Application 28.12 adds recorded owner catalogue and retained ledger pages under
`huddle/execution/history/`, with bounded shared snapshots under
`runtime/huddle/state/readers/`. Verify immutable binding/launch/ledger scope and
profile authority; reads never require a live owner, installed runtime or project
source. Never open original ledgers with SQLite: even readonly opens can create
sidecars. Copy checked stable main/WAL files into bounded private scratch, or use
a bounded in-memory checkpointed snapshot. Keep the existing read-only activation
reader on this helper too; do not create missing runtime directories. Catalogue
and page provenance are recorded, not liveness/completion evidence. Preserve live
history separately. Recorded UI pages do not poll, offer readout actions or clear
uncertain-command review. CLI/MCP tools share exact identities and feature gating;
no automatic live fallback. Native crash/SSH/resource acceptance remains open.
Application 28.10 adds active revision and saved-source diff under
`huddle/execution/review/` and web `huddle/execution/review/`. Keep exact target,
saved digest and selected entry across read/Apply; reject substitutions. The
private `state/readers/activation.ts` opens only an existing ledger-1 database
read-only, bounds SQL text before materialisation and verifies identity/control.
It must never obtain the writer claim, create/migrate a ledger or publish a source
revision. Recheck owner/authority after saved capture and serialise review workspaces
with bounded waiting requests. Existing capable owners need no new IPC or capability.
History and huddle review share `diff/ReadOnlyDiff.tsx`; keep models private to each
mounted viewer and detach before disposal. Retained-only review must work without
project source, and source comparison must not import project modules.
Application 28.31 adds explicit static module and fixture checking under daemon
`huddle/validation/`, shared `api/huddle/validation.ts` and web `huddle/validation/`.
Use captured source and the existing registered worktree authority. Never import
project modules/configuration during inspection or Validate. Strip types as workers
do, parse with Acorn, check declared imports/wrappers and reuse runtime value checks
for JSON samples. Keep fixture digests separate from source revisions. CLI/MCP
falls back to graph-only checks on older hosts, refusing fixture requests there.
Validation does not activate source, prove full TypeScript correctness or replace
the worker's actual contract checks. Use exact captured import extensions in kits.
Application 28.32 projects opt-in recorded agent identities in live/retained huddle
history. Keep extraction under `huddle/execution/history/agent.ts`; use validated
operation targets/receipts, never scan arbitrary outputs for session-shaped data.
Strip `include_agent` before private owner/ledger reads and omit new fields for
older callers. Web history links use normal session routing and do not start or
reconcile agents; display recorded worktree/runtime separately from current state.
Application 28.33 adds explicit `history/input` inspection and `trigger-input`
CLI/MCP. Reuse `runtime/huddle/state/readers/` snapshots and the existing bounded
review queue; join execution/inbox identity and retain launch-verified recovery
ancestry. Project only public event fields. Do not add an owner observer or poll
the ledger to show trigger inputs. The IDE reads on expansion, with explicit
refresh after an error; source files and trigger availability are not required.
Application 28.30 adds built-in local copies through the existing template installer.
Keep generation in shared `huddle/templates/builtins.ts`, host source resolution in
`huddle/components/host.ts` and the inspector in `huddle/inspector/BuiltinSource.tsx`.
Local `hostTrigger` contracts require `hostTriggerScripts: 1` and the host source's
capabilities. Reuse existing subscriptions/cursors/authority, then queue an ordinary
HuddleNode invocation to adapt each accepted event. Preserve host parameter contracts
and filter adapter-only settings before provider parsing. Trigger adapters cannot
dispatch agent operations. Do not classify them as custom subscription workers or
derive their health from custom-subscription records. Copies change graph drafts;
Save/Apply remain explicit, and Undo leaves published source files intact.
Manifest graph editing uses the shared `huddle.json` editor model, existing conditional file
saves/drafts/conflicts and undo history. `tabHoldsFile` recognises manifest ownership
for window transfers, close review, arrangements and model retention. Huddle inspectors,
previews, validation notes and execution/source review use the shared `Disclosure`
primitive, preserving native toggle semantics and Puddle's chevron styling. Keep source
holders when a graph closes, and retain both source tabs when its session is archived.
The save registry retains every mounted holder. Application 28.4 makes `layout.json`
a second shared editor buffer: huddle tab dirty/close/transfer/arrangement ownership
must cover both files. Missing layouts use a clean virtual document with baseline
-1 only after validating the sibling definition. Worktree-file PUT with expected
mtime -1 uses exclusive creation; never silently overwrite a concurrent creator.
Feature-gate absent-file creation on 28.4. Keep pointer previews local until commit,
cancel stale-layout gestures and retain separate graph/layout undo histories.
Save the documents separately without claiming multi-file atomicity.
Application 28.11 adds captured-text GET/PUT under huddle definition `/source`;
shared contracts/verification live in `api/huddle/source.ts` and `huddle/source.ts`,
with CLI transport/MCP under `cli/huddle/source/`. Structured and text saves share
the same digest/admission/publication path. Preserve validated text exactly, reject
unknown JSON fields and lossy Unicode, and never turn a failed post-write observation
into a retry with a newer digest. JSON must have no BOM; retain BOMs in script bytes.
The shared editor transport now uses captured saves for manifest/layout on 28.11+
local/SSH hosts. Keep baseline verification/acknowledged-write sequencing under
`huddle/documents/source/`, shared private metadata in `api/huddle/drafts.ts`, and
normal buffer/draft/conflict ownership in the editor. Carry the baseline through
IndexedDB and optional native snapshots; absent/invalid metadata retains text but
requires review. Transfers/arrangements cannot merge differing baselines. Only
acknowledged sibling writes may advance a baseline; never refetch-and-retry or
advance over a same-file edit. Keep mine retains the compared digest. Invalid
source repair requires explicit file comparison and its mtime, not a silent
fallback. Preserve edits typed during a save and cancel pre-save reads before
publishing its observed cache. Older hosts retain ordinary file guards, but may
not save a recovered captured draft through those guards.
Canvas connection gestures live under `canvas/connections/`; node islands own
separate header and port buttons, never nested interactive controls. Socket and
selector edits share `documents/graph-connections.ts`, manifest undo and normal
source conflict handling. Reject stale gestures, duplicate routes and definitely
incompatible ports; retain validation for cycles so users can configure bounded
feedback. UI wiring must never execute a node. Canvas culling lives under
`canvas/visibility/`; observe actual viewport geometry, preserve selected/focused
objects and active gestures, and retain crossing wires by their control-point
hulls. Keep the full list/inspector accessible and dispose queued frame work.
Full resource settings beyond worktree/session selection and external component
observation remain unfinished. Huddle private view state lives under `huddle/view/`, with the
ordinary TabViewStateContext and named ViewStateStore. Keep camera coordinates in
graph space; resize/clamping/hidden views must not erase the desired position.
Scope selection/mode/camera by host/profile/layout/pane/tab and immutable placement,
not source revision. Same-window moves copy only matching view keys; existing
duplicates keep independent navigation. Desktop snapshots remain authoritative
over stale renderer caches. Browser persistence is opt-in, bounded to 500 entries/
1 MiB, throttled and flushed on pagehide; it never joins host source/runtime state.
Ignore malformed/obsolete payloads, and prevent delayed callbacks crossing hosts
or profiles. Do not persist transient drag/wire gestures or pending commands.
Optional huddle `timers: 1` supports fixed-duration interval triggers. Keep owner
scheduling under `runtime/huddle/triggers/`, durable progress in `state/intervals.ts`
and shared contracts under `runtime/huddle/triggers/`. Event admission and schedule
progress commit in one ledger transaction. One deadline timer serves at most 32
interval nodes; cap each wake-up at 64 admissions, charge retained timer memory and
share graph budgets. Stop timers before lifecycle waits and on persistence failure.
Validate selected/live timer support before launch/Apply, preserving old owners.
New arming generations reset anchors; never catch up stopped time or replay an
admitted occurrence. Reuse the source-location check before autonomous admission.
Optional `filetree: 1` supports bounded regular-file observation. Keep watches,
scans and lifecycle under `runtime/huddle/triggers/filetree/`; retain two bounded
snapshots and batch progress per source in `state/filetrees.ts`. Reuse explicit
resolved worktree bindings; never observe renderer-selected paths directly. Do not
follow symlinks or include Git metadata/huddle definitions/declared output paths.
Notifications invalidate snapshots; they are not exact edit events. Advance batch
progress only with durable admission, preserve pending observations on queue/storage
refusal and never replace a pending scan before draining its batches. Start/Resume
and armed Apply create fresh baselines. Stop/failure cancels watches/timers and
fences in-flight scans before admission. Keep scan capacity charged until settlement;
a stalled scan must prevent clean owner shutdown, never release live claims.
Migration 47 adds bounded host session observations under `huddle/triggers/sessions/`.
SQL triggers commit them with session/audit writes; retain epoch/head/loss floor even
when history is removed. Never backfill old statuses as new events, silently rebase
an expired cursor, copy arbitrary audit payloads or equate waiting_input with an
exact turn completion. Bound rows/pages and keep resource scoping in the private
reader. Optional `sessionEvents: 1` enables Session lifecycle nodes. Keep delivery
under `huddle/triggers/sessions/`, source cursors in owner `state/sessions.ts`, and
source lifecycle in `triggers/sessions/`. Capture a fresh host baseline immediately
before reviewed Arm/Apply; reconnect resumes retained cursors. Commit each page and
its admitted roots together, re-observe after lost replies, and fail visibly on gaps.
Stale generation/cursor requests must not fail a newer activation. Participate in
maintenance drain and recheck exact owner/project/worktree scope before delivery.
The separate native-turn source feeds Turn completed nodes.
No new public route.
The completion admission core lives in owner `state/completions.ts`, with contracts
in shared `runtime/huddle/triggers/completions.ts` and binding resolution in owner
`triggers/completions/`. Pin runtime incarnation, selected placement, native segment
and conversation; commit contiguous durable pages and roots atomically. Never
rebase a same-generation cursor or admit automated/unknown completions as fresh
roots. Bounded native feedback needs same-execution causality and ask-result
deduplication. Optional `completionEvents: 1` now gates private source/page/unavailable
requests and Arm/Apply baselines. Validate baselines before changing intent; reject
stale sources before failing a current subscription. Charge subscription and page
workspace separately, release on Stop/Interrupt/failure, and fence asynchronous
refresh continuations by lifecycle epoch. The scheduler, feature gate, source capture
and editor share `coreHuddleComponents`. Optional `completionPlans: 1` gates read-only retained
or proposed activation plans. Keep host target validation and baseline capture under
`huddle/triggers/completions/`; inspect native owners before/after durable reads,
recheck authority and exact targets after awaits and before one lifecycle send.
Busy observation does not require ask readiness. Never issue new plan requests to
older event-only owners, follow a replacement native conversation or rebase a gap.
Automatic delivery lives in `huddle/triggers/completions/dispatcher.ts`. Observe
fresh durable source cursors before delivery and after lost acknowledgements.
Use one active-subscription host timer, at most four concurrent owner scans and
four page passes; inactive huddles add no polling. Retry disconnected, refused or
undurable observations with bounded backoff; confirmed identity changes/gaps fail
the exact subscription without rebasing. Maintenance fences and drains before
runtime observation closes. Completion nodes are in the public catalogue; host
launch/Apply requires both event and plan capabilities. Resolve targets as observed
live agents with explicit worktrees, without requiring an automated ask bridge.
Oversized JSON envelopes fail without truncating replies.
Application 28.23 and owner `integrationSecrets: 1` resolve secret-editor references
through `huddle/integrations/secrets.ts`. Require exact private host grants for
profile/project/huddle/canonical worktree, bounded private same-user files and
redacted errors. Recheck before activation and each worker startup. Pass values
only in private startup envelopes, never captured jobs, bindings, journals,
environments or command arguments. Share the resolver across script, trigger and
readout workers, including retained observation. Redact secret-worker logs/errors
before owner callbacks; typed outputs remain trusted adapter data. Existing workers
retain values until interrupted/stopped. Document host-side configuration and
rotation in `docs/huddle/integrations.md`; never read provider account credentials.

When a huddle placement is absent but its project still exists, render retained
graph/layout drafts through `windows/recovery/MissingHuddle.tsx`. The graph tab
uses `huddle/documents/HuddleTabClose.tsx` to select known source paths or retained
paths through `tabHoldsFile`, register the ordinary close action and preserve
multi-file discard review without a session row. Tabs without retained text still
register an ordinary close handler. Do not fetch files or start owners to recover.

Unavailable-project recovery must render huddle targets returned by
`desktopPaneCloseReview`, not just editor tabs: those targets already own their
retained graph/layout buffers, so they are absent from the orphan list. Keep the
view in `windows/recovery/HuddleRecovery.tsx`, using shared `tabHoldsFile` matching
and the existing multi-file close policy. Recover without a project/session lookup
or runtime/file mutations. Preserve independent views when closing a graph.

The IDE's Start and run action composes existing Start, revision review and Run
requests under one pending mutation in `web/features/huddle/execution/start-and-run.ts`.
Require revision-review support (28.10), validate both inputs before Start, then
verify the returned exact target, saved digest and variables before sending once.
Connection changes or uncertain replies stop the sequence and require observation;
never restart, retry, select another owner or roll back the started graph. Start
still arms automatic triggers. The standalone controls retain their existing gates.

Huddle prompt previews live in `web/features/huddle/inspector/PromptPreview.tsx`.
Use the self-contained formatter in `shared/huddle/templates/prompts/format.ts`;
`scripts/build-huddle-types.mjs` also publishes its exact editable source into
node templates. Keep sample data local and separate from saved bindings or Run
input. Preview standard substitutions only; never evaluate custom project scripts.
No wire or runtime version change is needed for this editor feature.

Node binding previews live beside them in `BindingPreview.tsx` and use shared
`resolveHuddleParameters` against the graph draft after Apply setting. Sample
variables stay local; defaults and validation match Start/Apply. Resource selectors
are not host resolution evidence: actual captured bindings remain in Active
revision. Never execute project modules or retrieve private host values for preview.

Application 28.29 and runtime `admission: 1` enable graph-default queue/coalesce/drop
plus `execution.triggerAdmission[node]` overrides and per-source queue limits.
Keep policy decisions in `runtime/huddle/state/executions.ts`, with SQL source-work
inspection in `state/admission.ts`; every trigger uses this same transaction.
Coalesce supersedes only pending work matching pinned source, port, revision and
activation, never running work or agent turns. Drop records a cancelled root when
that source is busy or a queue bound is reached. Preserve each event and its
dedup identity, persist disposition/cancellation reason, and advance the source
cursor atomically. Capacity/budget refusal rolls back replacement too. Superseded
admissions still consume daily budget; dropped events do not, but retain bounded
history. Public history keeps its existing cancelled/error projection. Gate new
source settings before launch/Apply and independent owner activation. Editor
overrides live under `inspector/settings/` and are removed with their trigger node.

Application 28.27 adds manual/review-loop creation starters in
`shared/huddle/templates/graphs/`, composed from existing node template source.
Publish them through normal inactive creation gates, with layout/docs/input fixtures
and manifest last. Share the same files with the authoring kit. Review-loop leaves
agent choices unset, explicitly declares the selected worktree, bounds feedback to
five rounds/ten turns and sends only approval to Result. Never create or choose
agents implicitly. Keep NewHuddleSource beside the creation dialogue.
The huddle IDE uses `huddle/controls/` for shared tray actions, overlaid panels,
dropdowns and icon choices; `inspector/catalogue/` owns grouped node presentation, and `appearance/` owns the
63-icon node palette. Catalogue additions persist their group colour/icon; preserve
legacy saved icons without adding them to the picker.
Keep only one editing panel open, preserve source conflict recovery, and retain
standard reduced-motion-aware surface/tray styling. Canvas gestures live beside
node drag/wiring; shared pan/zoom arbitration for huddle and PDF lives in
`web/lib/input/zoom-intent.ts`. Suppress pan while modified zoom/pinch is active.
Application 28.34 adds display-only node `labels` in layout.json, gated on the host
feature and saved through the existing layout model. Never rename runtime node ids
or component contracts to change a display name.
Application 28.26 adds inactive duplication in `huddle/definitions/duplicate.ts`,
through the existing profile/worktree service and repository mutex. Copy reviewed
saved source only, including bounded text docs/fixtures and unreferenced components;
reject links/unstable captures. Allocate an exclusive fresh random-id directory,
rewrite only manifest id/name, then create a stopped placement. Preserve original
owners and literal resource bindings. Do not copy private runtime state or secret
grants. Gate UI/CLI/MCP on 28.26; never retry an uncertain copy. Partial files remain
for discovery/inspection if placement or publication fails.
Application 28.25 adds editable flow nodes in `shared/huddle/templates/flow/`.
Use the existing installer/catalogue, generated settings and captured script worker.
Keep authoring-kit source identical. Condition sends one optional completion output
and fails on missing fields; Merge (`any`) forwards each arrival; Join (`all`) never
combines separate activations. Format text shares agent prompt interpolation and
limits. No new scheduler, owner capability or provider operations are needed.
Application 28.22 adds Write report through the shared node-template catalogue;
keep editable file readouts under `shared/huddle/templates/readouts/` and reuse
existing template installation, worktree binding and durable readout observation.
Publish bounded complete files without replacing an existing path. Preserve unknown
outcomes after publication uncertainty; matching-content observation proves desired
state, not writer identity. Document explicit Filetree output exclusions. Keep kit
assets identical to the installed template; Node-based examples need Node typings.
Application 28.21 adds explicit retained readout observation under
`huddle/execution/readouts/`. Require exact launch/placement, clean stopped-owner
state, consumed launch and runtime retirement/revision/ledger claims. Reuse the
captured observation contract and worker; never start an owner or scheduler, admit
agent operations, or redeliver. Keep one bounded worker and hold claims/memory until
positive exit. Participate in maintenance/shutdown draining. Retain receipts in the
original ledger; lost replies are inspection-only. Interrupted owners need recovery
first; connection failure is never shutdown evidence.
Application 28.20 and optional `nativeFeedback: 1` add native-confirmed asks,
requiring operations-2 and both completion capabilities. A script's `nativeCompletion`
metadata names a string parameter selecting its completion source. Reuse the ordinary
ask mailbox/host dispatcher and native source; never add a second status detector.
`operations/native-feedback.ts` reserves private evidence with operation intent and
commits terminal native identity/reply digest with cursor progress. Both receipt/event
orders require exact origin, source, turn and reply before one worker continuation.
Keep the same execution/feedback budgets; automated events never become fresh roots.
Source replacement, gaps and interruption reject native waits without resending.
Standalone puddlang rejects askNative; older graphs and runtimes keep ordinary asks.
Optional `git: 1` adds owner-local ref/HEAD observation under `triggers/git/`.
Group refs and metadata watches by canonical common directory; retain distinct
worktree HEAD targets and OIDs. `state/git.ts` uses bounded `git-sources` slots
and atomic event/cursor/batch progress. Baselines change only after final admission;
Start/Resume/armed Apply establish fresh observations. Watch notifications invalidate
snapshots, never prove commits. Strip inherited Git placement overrides, bound
commands/output/scans, and retain child ownership through close after cancellation.
No timeout or abort callback alone proves termination. Keep old owner support and
require the capability before launch/Apply. Native/reboot acceptance remains open.
Optional `calendar: 1` adds one-off dates and daily/weekday timezone schedules.
Keep civil-time conversion under `triggers/calendar/` with daemon-only Temporal;
never use the renderer's timezone or hand-roll DST offsets. Skip missing local
times and select the earlier overlap. `state/schedules.ts` commits admitted instants
and one-off dispositions atomically with events. Preserve consumed dates across
Resume; only a new activation resets them. Calendar Resume skips paused time and
cannot move its cursor backwards. Bound lookback to 366 days, plans to 64 events
per source and 32 calendar/date sources; share the single timer and 64-admission
wake limit with intervals. Reserve calendar plan memory, release after the last
one-off, and cache deadlines between progress changes. Validate named zones and
exact date offsets before activation. Keep old owner capabilities supported and
require the new capability before launch/Apply. Native reboot acceptance remains open.
Application 28.28 and `calendar: 2` add `puddle.trigger.calendar-date` for
monthly/yearly recurrence. Keep calendar-1 components unchanged and adopt old
calendar-1 owners. Reject calendar-2 owners on older candidates. Selected months
and a day-of-month skip missing dates; reject selections that can never occur.
The monthly search visits at most 109 month slots, with a nine-year observation
bound to cover leap days across non-leap centuries. Reuse the same civil-time,
ledger, missed-occurrence and timer machinery; never scan each day of a multiyear
gap or create another timer. Daily/weekday schedules retain their 366-day bound.
Application 28.1 adds revision-checked `PUT /api/huddle/:profile/definitions/:id`:
one manifest/layout publication per request, under the repository mutation lock.
`huddle/definitions/save.ts` stages, rechecks captured source/authority and renames
without an intervening await. Never equate saving with activation, or retry a lost
save with a substituted digest; inspect the source first. External editors do not
participate in this lock. Use existing editor draft/conflict ownership for the IDE.
`runtime/huddle/ownership/` owns shared exact-binding and clean-retirement evidence;
import it directly from adoption, maintenance and collection. Offline removal adopts
both roles; `host/removal/runtimes/` separates their interruption reviews. Recheck
huddle activation/impact and authority inside its Stop queue before consuming intent.
Purge fencing and release collection require clean final or never-consumed evidence;
retain unresolved workers and bindings. The existing later-boot barrier still gates
reference retirement/deletion. Keep huddle source, revisions, ledger and history.
Host-update checkpoints retain each huddle's id and required contracts. Preflight,
activation and recovery require explicit candidate support from separate
`DAEMON_RUNTIME_CAPABILITIES.json`; keep historical `HOST_CAPABILITIES.json` closed.
Bind this metadata and owner role/contracts into approval. Fresh adoption inspects
huddle state and settled projection, never terminal history. Restart recovery uses
huddle launch/state readers and includes owners created after the original checkpoint.
Reject unresolved interrupted inventory; inspection never replays or rearms work.
Runtime-role metadata lives separately in `RUNTIME_CAPABILITIES.json`; huddle
selection must validate exact build/protocol/contracts/helpers and recheck the
selected generation before intent. Keep historical host capability and ordinary
runtime readers compatible. Live huddle adoption verifies pinned capabilities. A consumed
launch cannot restart without separately fenced recovery. Source publication is separate from Apply/arming;
keep accepted executions bound to their original activation through later edits.
Application 28.5 adds optional local readout declarations. Require explicit
idempotency/reconciliation/cancellation policy and runtime `readouts: 1` before
launch/Apply. Keep the inert HuddleReadout wrapper and value validation under
`puddlang/huddle/`, and durable delivery under `runtime/huddle/readouts/`.
Consume the exact invocation's delivery before evaluating project code; retain
failed/unknown outcomes without replay. Named joined inputs, source scope/revision
and idempotency key are immutable. Only acknowledged delivered receipts followed
by successful worker exit release matching completion outputs. Use the existing
worker pool and declared resource bindings. Cancellation is best effort and never
proves a destination received nothing. Application 28.6 and `readoutObservation: 1`
gate exact-owner observation through local/SSH controls and history. Reconstruct and
compare the original retained envelope/policy and captured source before invoking
only `observe`; never substitute current files or dispatch agents/events from it.
Only unknown consumed readouts in ended executions are eligible. Share worker/memory
capacity, the 30-second observation deadline and Interrupt/Stop cancellation; retain
claims until positive child exit. Acknowledged acceptance is not delivery proof;
lost replies never retry, and receipt settlement never resumes an ended graph.
Explicit reboot recovery lives under `runtime/huddle/recovery/` (application 28.15,
owner recovery-1, migration 51). Require verified boot change and retirement/state/
revision claims; preserve the old fence and ledger. Copy retained state into a new
runtime, bind one successor atomically, and interrupt running scripts before
scheduler construction. Preserve original callers for historical host operations;
never dispatch them again. IDE/CLI/MCP share the exact recorded-owner target. Do not
turn a failed or lost reply into retry permission. Same-boot fencing is described
below; native reboot acceptance remains unfinished. Application 28.16 adds owner autoStart-1
and an explicit per-run setting. Keep setting changes separate from Arm: exact
previous-value checks must preserve generation, schedules and cursors. Startup pages
unresolved owners in `runtime/huddle/recovery/startup.ts`, skips same-boot/stopped/
interrupted/archived/Stop-requested runs, and rechecks the opted-in armed intent under
recovery claims. It reuses the recovery launcher and never retries accepted dispatch.
Apply and Interrupt/Resume preserve the setting; fresh Start defaults off.
Application 28.18 adds explicit `after: "owner-crash"` recovery for Linux
systemd/cgroup-v2 owners with crashRecovery-1. Keep kernel containment capture and
proof under `runtime/huddle/recovery/containment.ts`; record before project code,
verify the same namespace/device/inode and an empty or removed cgroup under source
claims, then recheck in seed copying and replacement startup. Missing PID/service
state never proves child exit. Do not signal stored PIDs or substitute reboot-only
recovery automatically. Metadata offers are opt-in and never dispatch authority.
Application 28.19 adds automaticRecovery-1 for armed same-boot Linux owners. The
coordinator under `recovery/automatic.ts` consumes authoritative reconciler loss
notifications; do not add an agent status detector. Share automatic placement checks
with reboot startup, recheck Stop/archive/armed intent under recovery admission,
retain a three-attempt automatic budget in private recovery provenance and never
retry accepted predecessor replacement intent. Include this coordinator before the
launcher in daemon maintenance/shutdown draining. Application 28.24 adds macOS
launchd support through coalitionRecovery-1 and `recovery/containment/darwin.ts`.
Compile the read-only probe from `daemon/native/huddle/` via
`scripts/lib/huddle/native.mjs` into the pinned archive. Capture the owner's resource
coalition before project code. Refuse populated scopes; retire an empty exact service
through normal `removeRuntimeService` with its under-claim precondition, then require
kernel reaping before seed/launch. Never substitute PID absence or kill arbitrary
recorded descendants. Unavailable native evidence and detached hosts retain
reboot-only recovery. Normalize only the private serialized recovery snapshot's
WAL header before deserialize; never alter the original ledger or omit committed
WAL data. Native macOS 26.5.2 arm64 crash/queue acceptance passes; broader platform,
provider and packaged acceptance remain open.
Application 28.17 and optional triggerInspection-1 expose installed source health
and retained accepted backlog through owner `inspection/`, the existing exact
control queue and web `execution/triggers/`. Reuse existing lifecycle/status feeds;
do not add detectors or refresh subscriptions during inspection. Project no private
cursors/payloads. Per-source totals are activation-scoped; global backlog includes
older activations. Opt-in `include_trigger_inspection=true` preserves old replies.
Application 28.7 and `customTriggers: 1` gate local HuddleTrigger subscriptions.
Keep adapters under `puddlang/huddle/`, source orchestration under
`runtime/huddle/triggers/custom/`, and durable cursor/event admission in
`state/custom-triggers.ts`. Require explicit continue/fresh resume policy; use
captured closures and eight fixed source slots. Preserve scope, stable dedup ids,
atomic cursor/root/budget writes and explicit gaps. Never advance past an
unacknowledged event or infer replay from reconnect. Separate long-lived source
workers from graph concurrency while sharing host memory admission. Retain startup,
rate, pending-call, log and cursor bounds; unknown exit blocks resource release.
Interrupt/Stop/Apply fence callbacks before cancellation and await positive exit.
One adapter's gap does not fail healthy sources. Public health is opt-in through
`include_custom_triggers=true` and omits private cursors; older strict clients must
retain previous runtime response shapes. Trigger workers cannot dispatch agent
operations; file/session declarations still require resolved explicit worktrees.
`runtime/huddle/workers/` executes captured component closures in isolated children;
pin its runtime assets and preserve bounded owner acknowledgements. Unknown child
termination never permits replay. Shared agent client semantics live in
`puddlang/client.ts`; archive helper entries live in `scripts/lib/puddlang-build.mjs`.
The user permits breaking puddlang redesign during huddle work, while existing
agent/terminal runtime compatibility remains required. Organise each layer by
responsibility and keep UI, runtime, source definitions and private state separate.

Notebook widgets use a persistent, separately addressed Jupyter IOPub subscriber
alongside cell execution. Protocol 25.4 exposes bounded widget snapshots/events
and explicit comm writes tied to the current kernel generation; reconnect only
observes and must never replay a widget action. Keep Output capture owned by this
subscriber between runs, binary buffer paths intact, and remote notebook access
denied by both the connector and profile authority. The official HTML widget manager
runs only in an opaque-origin iframe with a validated comm-only MessagePort. Bundle
core controls locally; load compatible AMD extensions by their declared npm
module/version, requiring explicit consent for saved notebook extensions. Never
expose frontend credentials or execution APIs to widget code, relax the main CSP,
or execute widgets in remote/mobile previews. Persist state through the shared
notebook draft, including executed-copy metadata.
CI provisions an isolated,
pinned Python environment for real-kernel and Chromium widget tests; keep saved
state, binary uploads, reconnect and echo-disabled persistence covered.

This file is living documentation and part of the definition of done for every change:

- If your change alters the repo map, commands, conventions, adapter interface, or resolves an open question from `SPEC.md` §15 — update this file (and `SPEC.md` where relevant) **in the same commit**.
- **`SPEC.md` must never drift from the code.** Any change to API surface, data model, behaviour, or design decisions updates the corresponding SPEC section in the same commit — an endpoint, flag, or colour that exists only in code (or only in SPEC) is a bug.
- Prune as you go: stale instructions are worse than missing ones. If you find a section here that no longer matches the code, fix it even if your task didn't touch it.
- Keep this file skimmable. Details belong in `SPEC.md` or code comments; this file is the map, not the territory.
- Record resolved design decisions (e.g. "codex resume verified as `codex resume <id>` on v0.x.y") in the place a future agent will look first: the adapter comment, and a line in the changelog.

## Changelog discipline

CI runs only on pushed release tags (`v*`) or explicit check tags (`ci` or
`ci/**`), not ordinary branch pushes or pull requests. To check a commit without
releasing, use a unique tag such as `git tag ci/check-name <commit>` followed by
`git push origin ci/check-name`. CI tags never invoke release publishing.
Keep CI and release publication independent: a CI failure must not block publication
when the release packaging jobs pass.

Desktop release packaging uses `packages/desktop/scripts/package.mjs`: at most three
attempts for transient download failures, with 10/20-second backoff. It forces
`--publish never`, preserves signing/checksum validation and never retries permanent
packaging errors. Keep measured resource regression fixtures under daemon tests,
with their original report commit recorded, independent of removable reports.
The wrapper loads `packages/desktop/electron-builder.cjs`, extending the YAML
configuration with the locked Electron package's version and official checksums.
Keep `force: false` to select electron-builder's modern download options branch;
the legacy branch discards the supplied checksums. Never disable verification.

CI and release jobs install dependencies through `scripts/install-ci.mjs`, which
uses the running Node installation's bundled headers for native source builds.
Keep that header override scoped to installation so Electron packaging can use
its own headers; preserve the Linux release compiler and ABI settings.
Linux archive release jobs use a Rocky container with `--init` and
`procps-ng`. Run `scripts/check-runtime-test-host.mjs` before packaging and the
packaged runtime continuity test afterwards in the release workflow. Ordinary CI
retains archive smoke tests on its hosted Ubuntu runner. Detached fixture
services need actual orphan reaping; never accept a zombie PID/group as absent
or relax production lifetime checks to accommodate a container without an init.
Packaged continuity follows the archive's component manifest, installing the
published runtime before the daemon. Retained components use checksummed release
downloads from `GITHUB_REPOSITORY` (or `PUDDLE_REPO` for local acceptance); never
select an unpublished bundled component just to make the fixture pass.

The npm release job uses GitHub OIDC trusted publishing, with npm 11.21.0 and
job-scoped `id-token: write`; it never reads `NPM_TOKEN`. Configure the package's
trusted publisher for this repository and `release.yml`, with direct publishing
allowed and no environment name. Keep the source checkout on the triggering
release tag so npm provenance names the built commit. See SPEC §10 for recovery.

`CHANGELOG.md` in the repo root is the **rolling changelog for the next release**. Rules:

1. Every user-visible or behaviour-affecting change updates `CHANGELOG.md` **in the same commit/PR** as the change. Internal-only refactors with zero behaviour change may be skipped.
2. Keep one `## [Unreleased]` section grouped under `### Frontend`, `### Daemon`, `### Runtime` and `### Remote`, in that order. These component headings and their anchors are shared with the release-notes UI; preserve them. Within each component, nest the established change categories as `#### Added`, `#### Changed` and `#### Fixed`, in that order, omitting empty categories. Do not flatten the categories or replace the component headings. Put each user-visible item in its most relevant component once. Use one line per change, imperative mood, and reference the PR/issue when it exists.
3. **On publishing version X.Y.Z**:
   - Generate and review the canonical format 2 `release-manifest.json` with `node scripts/plan-release.mjs --version X.Y.Z --base v<previous-release> --components auto` (or `all` / an explicit component list). Release assets include canonical `release-manifest-v2.json` and a generated format 1 `release-manifest.json` for deployed clients; host archives embed both manifests for old installers. The first manifest-aware release must publish all components. CI validates the exact tag; frontend always publishes, skipped host components retain their previous versions. Compare changes against each component's last published tag, not merely the previous frontend release. Never omit shared protocol/build/helper changes without reviewing compatibility. See SPEC §10.
   - Append `X.Y.Z` and that release's exact protocol to `RELEASE_PROTOCOLS` in `packages/cli/src/lib/installation/component-versions.ts`; this immutable offline ledger identifies older installed components without executing them. Daemon archives also carry `CONNECTOR_PROTOCOL`; keep the historical connector lookup in that module accurate. The displayed `cN` suffix is informational and never enters CLI/desktop compatibility checks.
   - Retitle `## [Unreleased]` to `## [X.Y.Z] — YYYY-MM-DD`.
   - Copy the file to `docs/changelogs/CHANGELOG-vX.Y.Z.md` (this is the permanent archive).
   - Reset the root `CHANGELOG.md` to the empty template (see the file's header comment), pointing at `docs/changelogs/` for history.
4. Never edit archived changelogs in `docs/changelogs/` except to fix factual errors.
