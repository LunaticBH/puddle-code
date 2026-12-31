# Puddle

[![npm](https://img.shields.io/npm/v/@puddle-code/cli?logo=npm)](https://www.npmjs.com/package/@puddle-code/cli)
[![Licence: MIT](https://img.shields.io/badge/licence-MIT-blue)](LICENSE)

Puddle is an open-source, multi-account coding agent orchestrator with first-class SSH support and a lightweight GUI. With a single command,

```bash
puddle launch <user>@<host>
```

Puddle manages parallel agents on local and SSH hosts, isolates work in dedicated worktrees, and retains conversations and workspace state across reconnects.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/frontend-dark.png">
    <img src="docs/assets/frontend-light.png" alt="Puddle on Mac and mobile against the Man O’ War wallpaper. The Mac shows a buoy sensor drift report beside an agent terminal, while Codex reviews a gap in the alert logic on the phone." width="920">
  </picture>
</p>

## Getting started

Install the CLI on the machine where you want to open the UI. With Node.js 22 or later, run this command in a regular terminal outside any coding agent.

```sh
npm install -g @puddle-code/cli
```

On Linux (x64 or arm64) and Apple silicon Macs, you can also install the standalone CLI with Node.js bundled.

```sh
curl -fsSL https://github.com/PerceptronV/puddle-code/releases/latest/download/install.sh | sh
```

If prompted, add `~/.local/bin` to your `PATH`.

### Desktop app

On Apple silicon Macs and Linux (x64 or arm64), install the desktop app with the CLI.

```sh
puddle install desktop
```

Open Puddle and choose **File → Connect to SSH Host…** (⌘⇧O on macOS or Ctrl+Shift+O on Linux). Enter a destination such as `user@devbox` or a host alias from `~/.ssh/config`, then select **Connect**.

### Browser

Run one of these commands on your machine. Both open a local browser window at [localhost:7433](http://localhost:7433) by default.

```sh
puddle launch               # Work locally
puddle launch user@devbox   # Connect over SSH
```

### Start your first agent

Puddle installs the daemon on the work host if needed. Make sure Git, curl and the agent CLIs you want to use are on that host’s `PATH`.

1. Choose a profile and add an agent account under **Settings → Accounts**.
2. Open a project on the host and select **New agent**.
3. Keep the shared checkout for an agent that should see your edits. Choose a separate branch and worktree for independent changes. You can change the defaults in **Settings → Sessions**.

For example, let Codex implement a change, then ask Claude Code in the same checkout to review the uncommitted diff. Open the changed files beside either terminal, inspect history and run the tests in a shell. Use a separate worktree if both agents will edit files concurrently.

## How it works

```mermaid
flowchart TB
  subgraph client["Your machine"]
    browser["Browser"] <--> gateway["Local gateway in CLI or desktop"]
    desktop["Electron window"] <--> gateway
  end
  subgraph host["Work host"]
    daemon["puddled"] --> git["Git worktrees"]
    daemon --> db[(SQLite)]
    daemon <-->|Private IPC| owner["puddler per runtime"]
    owner --> agent["Agent CLI or shell"]
    owner --> helpers["Provider sidecars"]
    daemon <--> connector["puddle-connector"]
  end
  subgraph remote["Puddle remote service"]
    relay["Encrypted relay"]
    push["Push API"]
  end
  subgraph device["Paired device"]
    app["Web app"]
    worker["Service worker"]
  end
  gateway <-->|Loopback or SSH tunnel| daemon
  connector <--->|WSS| relay <-->|WSS| app
  connector -..->|HTTPS| push -.-> vendor["Web Push provider"] -.-> worker
```

### Local and SSH access

For local projects both sides run on the same machine. For SSH projects the gateway tunnels to the daemon’s loopback listener (default port 7434). You don’t need to expose a daemon port.

Independently supervised runtimes can keep working across a browser disconnect or daemon upgrade. If launch reports an attached SSH session, host logout policy can end processes when you disconnect. A reboot ends live processes. Resuming a saved conversation starts a new process.

### Remote access and notifications

**Remote sessions** use the solid path through the relay. The connector opens an outbound connection to the relay. The paired web app and connector exchange end-to-end encrypted traffic through it. The connector checks device and profile permissions before forwarding requests to `puddled`.

**Push-only delivery** follows the dotted path. When you opt in, the connector can send alerts through the remote service and your browser’s Web Push provider even while the app is closed. Notifications don’t open a session or extend access to the host.

## Explore the workspace

- Split terminals and editor panes, save layouts, forward ports, and work with notebooks, Markdown, LaTeX and PDFs.
- [Pair a mobile browser](docs/guides/mobile-access.md#register-and-pair-a-host) in **Settings → Remote & Sync**. The [web app](https://puddle.waddlelabs.ai) and [relay](https://charles.waddlelabs.ai) are configured by default, or you can [host your own](docs/guides/mobile-access.md#deploy-the-service-and-application).
- [Build a Huddle](docs/guides/huddle/README.md) visually or [script an agent workflow](docs/guides/puddlang.md) in trusted TypeScript with `pudl`.

## Manage Puddle

| Command                      | Purpose                                                      |
| ---------------------------- | ------------------------------------------------------------ |
| `puddle list`                | Find running browser frontends.                              |
| `puddle kill --all`          | Stop those frontends. Supervised host services keep running. |
| `puddle upgrade`             | Review and apply available local component upgrades.         |
| `puddle updates user@devbox` | Inspect update status on an SSH host.                        |
| `puddle refresh`             | Relaunch browser frontends after a CLI update.               |

See the [component guide](packages/web/src/features/guide/guide.md#installing-and-managing-puddle-components) for installation and upgrades, or [development and teardown](docs/guides/development.md) for the UI preview, source builds and removal.

[Documentation](docs/README.md) · [Specification](SPEC.md) · [Contributor instructions](CLAUDE.md) · [Unreleased changes](CHANGELOG.md) · [Release history](docs/changelogs) · [MIT licence](LICENSE)
