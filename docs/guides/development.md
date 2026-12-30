# Developing and removing Puddle

[Back to Puddle](../../README.md) · [Build and test commands](../engineering/development.md)

Run launch and installation commands from a plain terminal outside any coding agent.

## UI preview without a daemon

Run `pnpm --filter @puddle/web dev:preview` and open <http://localhost:5174>. The real frontend opens a sample project with coloured file icons, expandable folders and editable sample files. Appearance settings work normally. Sample saves last until reload; terminals, agents and host operations are unavailable. This mode uses browser-only fixtures, has no host gateway and is excluded from production builds. The sample `examples/` folder includes a notebook and PDF; Search, Changes, Worktrees and ended sample sessions exercise the navigator layouts. With the preview running, `pnpm --filter @puddle/web test:preview` checks the sample screens, repeated editor resizing, whole-pane dragging and inline diff close controls in Chromium. Use `pnpm --filter @puddle/web dev` to work against a compatible local daemon instead.

## One daemon, many clients

There is a single local daemon per machine, living under `~/.puddle` and run by one supervised service (launchd's `dev.puddle.puddled` on macOS, systemd's `puddled` on Linux). The global `puddle` and a repo-run `node packages/cli/dist/index.js` are **both just clients** that talk to — and, when needed, install — that same daemon. Multiple clients can share that daemon; there is no automatically separate "dev daemon" alongside a "production daemon".

## Build display versions

Build commands automatically label a clean `vX.Y.Z` checkout as `X.Y.Z`. Other Git builds display `<nearest reachable release>+<7-character commit hash>`, with `.dirty` for staged, unstaged or untracked changes (ignored build outputs do not count). With no reachable release tag, the package version supplies the base; without Git, it supplies the entire label. Fetch tags and history for accurate labels in shallow checkouts. The label is captured at build time, appears in CLI/component version output and the desktop About panel, and never changes release selection, archive names, update ordering or protocol compatibility. Rebuild to refresh it; development watch mode captures it when the watcher starts.

## Install from source

Run `puddle build` to build all four components from the current Puddle checkout, or `puddle install` to build and install them all. Dependencies and shared packages are built once; daemon and runtime share one archive. All packaging must succeed before installation starts. Installation runs daemon, runtime, desktop, then CLI; it stops at the first failure and keeps completed replacements. Quit the desktop before installing. Outside a checkout, use `--source <path|git-url>`. To limit work, use the same component names as release installation:

```sh
puddle install cli ./puddle
puddle install daemon ./puddle
puddle install runtime ./puddle
puddle install desktop ./puddle
puddle install daemon https://github.com/PerceptronV/puddle-code.git --ref main
puddle build runtime ./puddle --out-dir ./builds
```

`install <component> <source>` builds and replaces the standard installation, even when its package version is unchanged. `build` only produces retained archives; its source defaults to `.`. A local checkout includes uncommitted edits. `--ref` builds a branch, tag or commit in a temporary clone without changing your checkout. Use `--source checkout` for a relative name that could also be an SSH host. Builds run the selected source's scripts and need pnpm, Git and native build tools (Xcode command-line tools on macOS). Dependencies are installed from the frozen lockfile; no release publishing occurs.

You can also install a packaged file or direct archive URL:

```sh
puddle install cli ./puddle-code-cli-0.6.4.tgz
puddle install daemon ./puddled-v0.6.4-linux-x64.tar.gz user@host
puddle install desktop ./Puddle-0.6.4-arm64-mac.zip
puddle install desktop@0.6.4 ./Puddle.AppImage
```

Direct-file installs skip building and warn that the package is caller-supplied. CLI files must match the installed channel: npm `.tgz` for npm, standalone CLI `.tar.gz` for standalone. Versions come from archive metadata; a renamed AppImage needs `desktop@version` because installation never launches it to inspect metadata. A sibling `.sha256` is verified when present. Otherwise a warning explains that the locally recorded checksum protects staging/delivery, not publisher authenticity. Direct HTTP(S) archive URLs are supported with the same warning. Existing compatibility and installation checks still apply.

CLI installation keeps its standalone prefix or npm channel and includes the browser UI. Run `puddle refresh` for running browser frontends afterward. Quit the Electron app before `install desktop`; macOS replaces its normal app bundle using an ad-hoc-signed local build, while Linux reuses its recorded AppImage path or asks for a location. Open the app afterward. Daemon/runtime installs retain the existing update review, compatibility checks and pinned running runtimes. Add `user@host` after the source for a matching OS/architecture; for other platforms, run the command on that host. Ordinary `puddle upgrade <component>` returns to published releases (Linux desktop updates remain in-app). Build labels show the source commit and dirty state without changing release identities.

## Manual archive workflow

The standalone installer or `npm i -g @puddle-code/cli` is the production path — its `puddle` fetches and upgrades the daemon from this repo's GitHub Releases. To exercise uncommitted changes, build and run from the repo:

```sh
pnpm build && pnpm build:tarball
node packages/cli/dist/index.js upgrade daemon@X.Y.Z --tarball dist-release/puddled-vX.Y.Z-PLATFORM-ARCH.tar.gz
node packages/cli/dist/index.js launch --foreground
```

Replace `X.Y.Z`, `PLATFORM` and `ARCH` with the version and target printed by `build:tarball`; keep the generated `.sha256` file beside the archive. Add `user@host` after the component for an SSH target. A modern stopped installation starts its selected service before an explicit upgrade; `launch --tarball` alone does not replace that selected build. A compatible running daemon also ignores the launch tarball. To select the same archive for future runtime launches, use `upgrade runtime@X.Y.Z --tarball …`; existing owners remain pinned until explicitly restarted. First installation and approved legacy transitions still use the embedded bootstrap. Both clients share the host's daemon and frontend registry. Never launch the daemon from inside a coding-agent shell: it inherits the agent's environment and can break conversation resume; use a plain terminal.

## Kill

`puddle kill --all` (or Ctrl-C in a `--foreground` run) normally stops the local frontend
UI only; a supervised daemon and its sessions keep running. When launch reported that it is keeping
the daemon attached over SSH, killing that frontend stops the daemon. Host-session owners may
survive or be reaped by host policy; the next launch adopts survivors and reconciles ended
owners according to the host auto-resume setting.
A supervised daemon is auto-restarting
(launchd `KeepAlive`, systemd `Restart=always`), so a plain `kill <pid>` bounces straight back — stop
it through its supervisor:

```sh
launchctl bootout gui/$(id -u)/dev.puddle.puddled   # macOS (launchd)
systemctl --user disable --now puddled              # Linux (systemd user unit)
kill "$(cat ~/.puddle/puddled.pid)"                 # nohup fallback (no supervisor)
```

## Restore published software

Use a compatible CLI to explicitly upgrade to a chosen compatible published version: `puddle upgrade daemon@X.Y.Z` (and `puddle upgrade runtime@X.Y.Z` for future runtimes). Replace `X.Y.Z` with that release; compatibility and recovery checks still apply. Removing and reinstalling a modern daemon can restore its retained service and selected generation, so it is not a way to force a download. Existing runtime processes keep their pinned build until explicitly restarted.

## Uninstall

Removing the CLI alone leaves the daemon installed and running.
Ordinary `puddle remove daemon` keeps host data and offers to retain or stop
independent runtimes. To delete managed host data on a persistent-runtime host
(feature introduced in application 25.20, requiring a daemon with the same
application major as the CLI), use:

```sh
puddle remove daemon --purge --stop-runtimes
# Reboot the target machine when instructed, then repeat:
puddle remove daemon --purge --stop-runtimes
puddle remove cli              # after purge completes; uses the CLI's installation channel
```

Purge requires separate runtime-stop and data-deletion consent. Add `--yes` for
non-interactive use only when both are intended. Puddle reviews uncommitted or
unpushed work before deleting managed worktrees, profiles, agent configuration
and session history in resumable batches. Installation locks, private recovery
records and retained releases remain. After an interrupted reply, inspect the
reported result and rerun the explicit purge command to continue. Unsupported persistent
hosts refuse purge before mutation; upgrade first or use a compatible removal
client to retain data.
Legacy removal keeps data unless purge is separately confirmed. Ordinary removal
and upgrades do not require a reboot.
