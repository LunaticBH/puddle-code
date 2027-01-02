# Working on Puddle

**Read [HUMANS.md](HUMANS.md) at the start of every session.** Its UI brief overrides SPEC §12 and framework defaults. Before architectural changes, read the [specification overview](SPEC.md) and the linked sections for the affected behaviour. Use the task map below to load only the engineering notes you need. `AGENTS.md` points to this file. This repository is a fork of the official Puddle. Merges from the official repository follow the [upstream merge plan](docs/roadmap/upstream-merge.md).

Puddle runs CLI agents and shells on a local or SSH host. The browser and desktop share a local gateway. On the work host, `puddled` manages projects, Git and SQLite. One independent `puddler` owns each live runtime’s PTYs and sidecars.

## Safe development

**Never launch `puddled` from a coding-agent shell.** This includes `puddle launch`, starting the desktop app and commands that bootstrap the real daemon. It can inherit the parent agent’s environment and break transcript capture and resume. Use isolated test fixtures or the UI preview. A repo-built client and an installed client can reach the same live daemon.

- Install with `pnpm install`. Run `pnpm build` for all packages, `pnpm test` for Vitest and `pnpm lint` for ESLint, Prettier and design tokens. Target a package with `pnpm --filter <package> test`.
- For sample data without a daemon, run `pnpm --filter @puddle/web dev:preview` (localhost:5174). With the preview running, use the same filter for `test:preview` or `test:windows:headless`. Set `PREVIEW_URL` to the preview origin for window tests.
- Use `pnpm test:remote` for transport and authority checks. After building, use `pnpm test:e2e`, `pnpm test:ssh` or `pnpm test:mobile` for the affected integration.
- Desktop `test:native-*` checks open real windows and can take focus. Only run them while the user is working on the desktop if explicitly requested. See [test prerequisites and boundaries](docs/engineering/development.md) and [manual acceptance](docs/acceptance).

## Find the relevant code

Paths below are relative to `packages/`. See the [full repository map](docs/engineering/map.md) for smaller directories, scripts and fixtures.

| Working on                                       | Start here                                                                                | Read for this task                                                                                                                                                                                            |
| ------------------------------------------------ | ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| REST, WebSockets, compatibility                  | `shared/src`                                                                              | [Protocol rules](packages/shared/PROTOCOL.md) and [this fork's protocol log](packages/shared/protocol/fork.md) before schema changes, [compatibility and installation](docs/engineering/host/installation.md) |
| Launchers, bootstrap, releases                   | `cli/src/lib`, `scripts/` at repo root                                                    | [Installation](docs/engineering/host/installation.md), [CI and release procedure](docs/engineering/release.md)                                                                                                |
| Host services, updates, removal                  | `daemon/src/host`, `daemon/src/updates`                                                   | [Maintenance and recovery](docs/engineering/host/maintenance.md)                                                                                                                                              |
| Host authority, pairing, relay, notifications    | `daemon/src/security`, `connector`, `remote-transport`, `remote`                          | [Security and remote access](docs/engineering/host/security.md)                                                                                                                                               |
| Agents, accounts, native conversations, puddlang | `daemon/src/agents`, `daemon/src/sessions`, `daemon/src/puddlang`                         | [Provider integration](docs/engineering/host/agents.md), [puddlang](docs/guides/puddlang.md)                                                                                                                  |
| Runtime owners, persistence, restart             | `daemon/src/runtime`                                                                      | [Runtime ownership](docs/engineering/host/runtime.md), [private IPC](packages/shared/RUNTIME_PROTOCOL.md)                                                                                                     |
| Git, projects, session directories               | `daemon/src/worktrees`                                                                    | [Repository behaviour](docs/engineering/host/repository.md)                                                                                                                                                   |
| Terminal input, replay and signals               | `web/src/features/terminal`, `daemon/src/runtime`                                         | [Terminal invariants](docs/engineering/frontend/terminal.md)                                                                                                                                                  |
| Workspace, editor, desktop windows               | `web/src/features`, `desktop/src/windows`                                                 | [UI and workspace conventions](docs/engineering/frontend/workspace.md), [window acceptance](docs/acceptance/windows/README.md)                                                                                |
| Chat view, accounts, continue on another account | `web/src/features/chat`, `daemon/src/agents/accounts`, `daemon/src/sessions/migration`    | [Chat and accounts](docs/engineering/features/chat-and-accounts.md)                                                                                                                                           |
| Project memory and past chats                    | `daemon/src/history`, `daemon/src/project-memory`, `web/src/features/past-chats`          | [Memory and history](docs/engineering/features/memory-and-history.md)                                                                                                                                         |
| Peer agents                                      | `daemon/src/peers`, `web/src/features/peers`                                              | [Peer agents](docs/engineering/features/peers.md)                                                                                                                                                             |
| Artifacts and scheduled huddles                  | `web/src/features/artifacts`, `daemon/src/runtime/huddle`                                 | [Artifacts and schedules](docs/engineering/features/artifacts-and-schedules.md)                                                                                                                               |
| Shut down                                        | `daemon/src/host/shutdown`, `cli/src/lib/host/shutdown`, `web/src/features/host-shutdown` | [Shut down](docs/engineering/features/shutdown.md)                                                                                                                                                            |
| Native Windows hosts                             | `daemon/src/host/**/windows`, `cli/src/lib/host/windows`                                  | [Windows conventions](docs/engineering/features/windows-native.md), [design record](docs/engineering/host/windows-native.md)                                                                                  |
| Window-return reads, preview checks              | `web/src/lib/queries`, `web/test/dev`                                                     | [Responsiveness](docs/engineering/frontend/responsiveness.md)                                                                                                                                                 |

For [Huddles](docs/guides/huddle/README.md), start in `daemon/src/huddle` for definitions and `daemon/src/runtime/huddle` for execution. Choose the relevant notes.

- **Authoring** — [editing](docs/engineering/huddle/editing.md), [components](docs/engineering/huddle/components.md), [bindings](docs/engineering/huddle/bindings.md), [nodes](docs/engineering/huddle/nodes.md)
- **Execution** — [owners](docs/engineering/huddle/owners.md), [operations](docs/engineering/huddle/operations.md), [triggers](docs/engineering/huddle/triggers.md)
- **Observation** — [inspection](docs/engineering/huddle/inspection.md), [recovery](docs/engineering/huddle/recovery.md), [acceptance](docs/acceptance/huddle/README.md)

## Conventions and invariants

- Use British English in prose, comments, UI, commits and identifiers you choose. Keep third-party spellings. This is a public MIT repository. Keep company, team and personal names out of code, tests, documentation and examples. Never copy AGPL code.
- Use strict TypeScript. Justify any `any` in a comment. Keep modules focused and feature logic nearby. Look for a split around 300 lines. Import implementation files directly and preserve package entry points. Mirror features under `test/` and put reusable fixtures in `test/helpers/`.
- Define all REST and WebSocket shapes as Zod schemas in `shared`. Validate input in the daemon and infer web types. Bump the protocol with wire changes in the same commit: a fork-only change bumps `FORK_PROTOCOL_VERSION` and gates on `{ fork: n }` with `supportsForkFeature`, while `PROTOCOL_VERSION` means official features only and takes official's minor at merges (`shared/PROTOCOL.md`, "This fork"). Readers that feed a gate parse version replies through `readPeerVersion`. Keep application, fork, runtime and connector protocols distinct.
- Keep shared CLI and Electron behaviour in `cli/src/lib` without process or TTY access there. Desktop owns shell integration. Use `web/src/styles/tokens.css` for colours, typography, radii and spacing. Call React hooks before early returns.
- A **session** is an immutable Puddle placement (`sessions.id`). A **native conversation** supplies the agent session ref. A **runtime** owns live processes and can move between placements. Preserve these identities and check profile and account authority on each operation.
- Keep provider flags, environment, discovery and lifecycle behaviour in `daemon/src/agents/<id>/`. Record observed builds and behaviour in adapter comments and the changelog. Require evidence of an actual incompatibility before restricting versions.
- Serialise Git mutations by canonical Git common directory. Recheck authority and resource identity after asynchronous work before committing a mutation. Never replay an uncertain command. Preserve pinned releases and live owners during upgrades.

## Documentation

Keep `AGENTS.md` up to date by editing its target, `CLAUDE.md`. Preserve the symlink. When commands, paths, conventions or project structure change, update this guide and the [documentation index](docs/README.md) in the same commit. Keep only the index at the top of `docs/` and put new material in a topic directory.

Update the affected [spec topic](SPEC.md) in the same commit as any API, data model, behaviour or design change. Keep commands, the map and relevant engineering notes accurate. Record decisions beside the implementation. Prune stale guidance and keep detailed history out of this entry point.

## Changelog discipline

Every user-visible or behaviour-affecting change needs a [changelog](CHANGELOG.md) entry in the same commit or PR. Internal changes with no behaviour change may skip it. Under one `## [Unreleased]` preserve `### Frontend`, `### Daemon`, `### Runtime` and `### Remote` in order. Within each, use `#### Added`, `#### Changed` and `#### Fixed` in order, omitting empty categories. Write one imperative line per change in its most relevant component and reference the issue or PR when available.

Follow the [release checklist](docs/engineering/release.md) when publishing. Only edit archived changelogs to correct factual errors.
