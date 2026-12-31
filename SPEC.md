# Puddle specification

Start with the section that covers the change. Each link opens the relevant contract. Section numbers are stable so code and design notes can cite them. Versioned decisions describe when behaviour was introduced. For the current wire format and database schema, follow the source links in sections 3 and 6.

## 1. Goals and non-goals

Run several coding agents and shells against local or SSH checkouts. Keep work on the host, allow clients to reconnect, and let users choose between a shared directory and isolated Git worktrees. Puddle coordinates installed agent CLIs. Each provider still owns its credentials, conversation format and resume capabilities. Process continuity depends on the host supervisor and ends at reboot.

Each launch targets one Linux or macOS host. Local profiles organise work within one trusted OS account. Remote registrations restrict application access to a profile, but processes and files still share the host account’s permissions.

## 2. Architecture

The [architecture diagram](README.md#how-it-works) shows the path from a window to a process. The [local gateway](docs/spec/host/architecture.md) serves the UI and connects to a host daemon. The daemon manages projects, Git and durable state. Each live agent or shell runtime has an independent owner that holds its PTYs.

- **Host boundaries** — [storage and local security](docs/spec/host/storage-security.md), [ownership and pinned releases](docs/spec/runtime/ownership.md), [supervision and launch](docs/spec/runtime/launch.md), [memory limits and admission](docs/spec/runtime/memory.md).
- **Process lifetime** — [provider state and replay](docs/spec/runtime/state.md), [terminal generations and attention](docs/spec/runtime/terminal-ownership.md).
- **Maintenance** — [service startup and shutdown](docs/spec/maintenance/startup.md), [update approval and dispatch](docs/spec/maintenance/update-control.md), [journals and recovery](docs/spec/maintenance/update-recovery.md), [removal and restoration](docs/spec/maintenance/removal.md), [purge and retention](docs/spec/maintenance/purge.md).
- **Fork**: [host additions](docs/spec/host/fork-host.md), [native Windows hosts](docs/spec/host/windows-native.md), [Shut down](docs/spec/host/shutdown.md).

## 3. Data model (SQLite)

A session identifies a placement within a project and canonical worktree. The provider’s native conversation can appear in multiple placements. A live runtime can switch placements without changing its process identity. See the [data model](docs/spec/host/data.md) and [ordered migrations](packages/daemon/src/db/migrations).

The fork's tables and its second migration track are in [data model additions](docs/spec/host/fork-data.md).

## 4. Session state machine

Follow [session transitions](docs/spec/sessions/sessions.md) for creation, waiting, exit and resume. Both agent and shell sessions start in the shared checkout by default. [Branch selection and worktree creation](docs/spec/sessions/worktrees.md) determine which files they can change together.

[puddlang](docs/guides/puddlang.md) runs trusted TypeScript programmes against the daemon. See [run and event semantics](docs/spec/sessions/puddlang.md). [Huddles](docs/guides/huddle/README.md) describe workflows as graphs. Editing a definition and applying a revision to a live workflow are separate operations.

- **Create and edit** — [placements and previews](docs/spec/huddle/authoring/creation.md), [workspace editing](docs/spec/huddle/authoring/workspace.md), [saving and component tests](docs/spec/huddle/authoring/authoring.md).
- **Run** — [admission](docs/spec/huddle/authoring/admission.md), [revision and lifecycle control](docs/spec/huddle/execution/control.md), [graph execution](docs/spec/huddle/execution/execution.md), [triggers](docs/spec/huddle/execution/triggers.md), [agent spawning](docs/spec/huddle/execution/spawn.md), [turn completion](docs/spec/huddle/execution/completions.md).
- **Inspect and recover** — [retained evidence](docs/spec/huddle/execution/history.md), [compatibility and recovery](docs/spec/huddle/execution/recovery.md).
- **Fork**: [huddle additions](docs/spec/huddle/execution/fork-huddle.md).

## 5. Agent adapters

[Provider adapters](docs/spec/sessions/adapters.md) supply launch arguments, native discovery, lifecycle signals and control. Keep provider-specific decisions behind the [adapter interface](packages/daemon/src/agents/adapter.ts).

The fork's adapter fields, accounts, continuing work and chat transcripts are in [adapter and account additions](docs/spec/sessions/fork-adapters.md).

## 6. API surface

The [shared schemas](packages/shared/src) define the wire contract. Read the [versioning rules](packages/shared/PROTOCOL.md) before changing it. Private daemon-to-owner IPC has its own [runtime protocol](packages/shared/RUNTIME_PROTOCOL.md).

- [HTTP operations](docs/spec/connections/http.md) and [WebSocket messages and terminal replay](docs/spec/connections/websocket.md)
- [Compatibility handshake](docs/spec/connections/compatibility.md), [slow connections and caching](docs/spec/connections/connections.md), [connection authority and paired devices](docs/spec/connections/remote.md)
- Fork: [API additions](docs/spec/connections/fork-api.md)

## 7. Terminal UX (links and click-through)

[Terminal interaction](docs/spec/workspace/terminal.md) covers input, selection, clipboard and links. Viewers attach to a running terminal and can disconnect without closing its PTY.

## 8. Editor, diff, and git history

[Workspace panes and tabs](docs/spec/workspace/workspace.md) compose the [explorer, buffers and compilation](docs/spec/editor/editor.md), [code execution, notebooks and PDF viewer](docs/spec/editor/execution.md), and [rendered previews](docs/spec/editor/previews.md). [Source control, search and file transfer](docs/spec/editor/changes.md) operate on the selected repository and worktree.

## 9. Ports

[Port allocation and forwarding](docs/spec/connections/ports.md) covers environment values, local listeners and SSH tunnels.

## 10. `puddle` CLI (client)

The CLI and desktop share connection and installation logic. [Commands and source builds](docs/spec/clients/cli.md), [bootstrap and SSH](docs/spec/clients/bootstrap.md), and [release packaging](docs/spec/clients/distribution.md) describe delivery. See §2 for host maintenance and [desktop window ownership](docs/spec/clients/windows.md) and [transfers and recovery](docs/spec/clients/transfers.md) for native behaviour.

The fork's client changes are in [client additions](docs/spec/clients/fork-clients.md).

## 11. Profiles and projects

[Profiles](docs/spec/workspace/profiles.md) scope account configuration and preferences. See [project visibility and persistence](docs/spec/workspace/projects.md), [settings, hotkeys and scratchpad](docs/spec/workspace/settings.md), and [saved layouts and window arrangements](docs/spec/workspace/layouts.md) for how workspace state follows the user.

The fork adds [chat projects](docs/spec/sessions/chat.md), [conversation history](docs/spec/workspace/history.md) and [workspace additions](docs/spec/workspace/fork-workspace.md).

## 12. Design system

[HUMANS.md](HUMANS.md) takes precedence over the [design system](docs/spec/workspace/design.md). Use [shared tokens](packages/web/src/styles/tokens.css) for visual values.

## 13. Repository conventions

Follow [contributor instructions](CLAUDE.md) and the [repository map](docs/engineering/map.md). Update the relevant topic alongside each behaviour change.

## 14. Phases and acceptance tests

Use the [acceptance scripts](docs/acceptance) for live providers and platform checks. The [original phases and milestones](docs/history/original-phases.md) record historical intent.

## 15. Open questions

Check the relevant acceptance script for outstanding evidence, especially [runtime survival](docs/acceptance/persistent-runtimes/README.md), [native windows](docs/acceptance/windows/README.md) and [Huddle recovery](docs/acceptance/huddle/README.md). Keep proposed work in the [roadmap](docs/roadmap). Record a resolution in the affected contract and beside the implementation.
