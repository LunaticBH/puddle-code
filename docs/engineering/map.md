# Repository map

[Back to CLAUDE](../../CLAUDE.md)

```
packages/
├── shared/    # the protocol package: zod schemas for REST + WS messages (the single source of
│              # truth for API shapes) + PROTOCOL_VERSION — read its PROTOCOL.md before schema changes
├── daemon/    # puddled: Hono HTTP/WS server, PTY manager, worktree manager, SQLite
│   ├── src/storage/      # capacity monitoring, admission checks and bounded runtime persistence recovery
│   ├── src/security/     # private host control, process claims, connection leases and resource revocation
│   ├── src/updates/operations/ # durable host-update state, exact approval/dispatch and bounded history
│   ├── src/updates/worker/ # pinned one-shot updater and exact component activation
│   ├── src/updates/verification/ # shared execution/recovery adoption, service and selection evidence
│   ├── src/updates/recovery/ # explicit completion recovery under dispatch/execution claims
│   ├── src/updates/preflight/ # compatibility, interruption, capacity and supervision inspection
│   ├── src/updates/coordinator.ts # private host-authorised preparation, review and dispatch
│   ├── src/host/         # shared service definitions/commands plus supervision/ identity inspection
│   ├── src/agents/       # adapters own flags, cached native catalogue discovery, and exact lifecycle integration
│   ├── src/puddlang/     # trusted TypeScript runner, bounded operations and durable run/event records
│   ├── src/huddle/       # definitions/, components/, control/: inactive authoring and bounded source capture
│   ├── src/compilation/  # provider-neutral compile modes, scheduling, dependency observation, and artefacts
│   ├── src/code/         # manual single-file execution recipes, host tool discovery and managed output
│   ├── src/latex/        # local TeX discovery/recipes, managed outputs, and inverse SyncTeX
│   ├── src/notebooks/    # daemon-owned Jupyter kernels, bounded bridge and explicit lifecycle
│   ├── src/host/         # lifecycle admission, supervision, installation exclusion, startup and removal
│   ├── src/sessions/     # placement service, shared environment/identity and watched conversation catalogue
│   │   └── legacy/       # daemon-owned PTYs, nonce/conversation indexes, signals and exit handling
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
│   ├── src/features/guide/ # public deployed-app /guide; edit guide.md for setup/upgrade instructions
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
│   ├── src/lib/host/    # host-side file-manager and remote-registration controls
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
`huddle/` (documents and inactive authoring contracts),
`notebooks/`, `workspace/` and `worktrees/`; common and smaller host/execution
schemas remain at the root. `shared/src/index.ts` remains the public export surface.
Daemon HTTP routes group worktree handlers under `http/routes/worktrees/` and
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
