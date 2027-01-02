# Repository map

[Back to CLAUDE](../../CLAUDE.md)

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
│   │                     # import/coordinator.ts owns uploads, public states, events and drains (fork 87),
│   │                     # archive/reader.ts and text-reader.ts read pages, blocks and artifacts (fork 88),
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
│   ├── src/project-memory/ # project memory places, listing, reading and conditional replacement (fork 97)
│   ├── src/host/shutdown/ # Shut down: in-memory review and attempt over private host control,
│   │                      # the helper's journalled service stops and the connector restore
│   │                      # windows/: a native Windows home's verbs through its supervisor (fork 74)
│   ├── src/sessions/     # placement service, shared environment/identity and watched conversation catalogue
│   │   ├── legacy/       # daemon-owned PTYs, nonce/conversation indexes, signals and exit handling
│   │   ├── restart/      # the boot pass: switches a restart cut off, boot decisions, then resumes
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
│   │                       # (local/SSH, fork 87/88), preview fixtures in src/dev/preview/past-chats.ts
│   ├── src/features/past-chats/search/ # past-chat search (fork 89): framework-free controller,
│   │                       # copy, results and hit destinations. Preview replies in src/dev/preview/history-search.ts
│   ├── src/features/past-chats/conversation/ # read-only /conversation/:agent/:ref view.
│   │                       # Renderer-only routes stay in their window (windows/navigation/renderer-routes.ts)
│   ├── src/features/past-chats/links/ # puddle:// links in chat prose (fork 90): the one finder, the
│   │                       # framework-free opener and its lines, Copy link. Chat rule in markdown/history-links.ts
│   ├── src/features/past-chats/continue/ # Continue dialog (fork 96) and the empty continued chat line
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
docs/README.md        # documentation index
docs/guides/          # usage, setup and development
docs/history/         # original designs, reviews and milestone records
docs/assets/          # README images of the Mac and mobile apps in dark and light mode
docs/changelogs/      # archived per-version changelogs (see Changelog discipline)
docs/acceptance/      # manual per-phase acceptance scripts (real-agent verification CI can't do)
docs/roadmap/         # deferred feature designs with resolved decisions and implementation seams
docs/spec/            # detailed behavioural contracts, indexed in SPEC.md
docs/engineering/     # task-specific contributor guidance, indexed in CLAUDE.md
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
