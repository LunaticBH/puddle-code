# CLI commands, source builds and remote registration

[Back to SPEC](../../../SPEC.md)

The same npm package and standalone archives ship `pudl` for puddlang: run, context,
status, logs, cancel, outcomes, outcome, huddle and mcp commands. They reuse local/SSH
authority and require an existing daemon with the current application major
(28.x); outcome inspection/disposition requires the existing 26.1 feature floor.
Huddle source tools use the existing inactive-authoring feature floor (27.1).
One selected profile binds
each connection.
Run waits by default (`--detach` returns after submission); observer exit does
not cancel work. Stdio MCP exposes the same service. HTTP MCP, automatic agent
binding and inherited descendant budgets are deferred. Both launchers upgrade
and remove with the CLI; desktop-only installs need the CLI for these commands.
See [usage](../../guides/puddlang.md).

```
puddle launch  [local | user@host] [--port <p>] [--remote-port <p>] [--foreground] [--no-browser]
                                       # one verb, both modes: no target (or 'local') ensures puddled on
                                       # THIS machine and opens the UI; user@host is SSH mode over one tunnel
puddle refresh [local | user@host]     # stop the target's frontend and run the launch flow again (same UI port)
puddle list                            # running frontend processes on this client
puddle kill    [local | user@host | --all]   # stop a frontend (attached-daemon state stays resumable)
puddle status  [user@host]
puddle attach  [user@host] <session>   # raw-terminal attach over the WS
puddle install <daemon|runtime|desktop>[@version] [user@host] [--tarball <path>]
puddle upgrade [cli|daemon|runtime|desktop][@version] [user@host] [--tarball <path>]   # no component: everything installed, CLI last
puddle updates [user@host] [--operation <id>] [--cancel] # cancellation requires an exact id before dispatch
puddle remove  <cli|daemon|desktop> [user@host] [--yes] [--purge] [--stop-runtimes] # confirmations default to no
puddle logs    [user@host] [session]
```

On this machine's Windows host, `puddle logs` reads the files in process instead: a session's last 256 KiB, or the last 200 lines of the supervisor's `logs\supervisor.log` and the daemon's `logs\puddled.out.log` under a header each, continued from the `<file>.1` copy rotated aside at 10 MiB, and `--follow` polls their sizes every 500 ms (rereading a file that shrank). Log viewing streams stdout without retaining a duplicate copy in the local or SSH transport; diagnostics retain only the final 64K UTF-16 code units of stderr. Other command execution keeps full output capture by default, including callers that also receive progress callbacks.

`launch` with no target (local mode; decision 2026-07-28 unifying the former `start`/`connect` verbs): install/upgrade the daemon under `~/.puddle/bin`, ensure the systemd user unit (same as remote), run the protocol handshake (§6), serve the UI at `http://localhost:7433` with `/api` + `/ws` proxied to the daemon on `127.0.0.1:7434`, open the browser. No SSH, no tunnel — but the same serve/proxy path as remote mode. `status`/`attach`/`logs`/`upgrade daemon` default to the local daemon when no host is given.

**Component management** (`install` / `upgrade` / `remove`, decision 2026-08-07, superseding 2026-07-28's subject-only `upgrade`): the components are `cli` (standalone or npm-distributed), `daemon` (the ~/.puddle host bootstrap), `runtime` (the default `puddler` build on that host), and `desktop` (the macOS app bundle; on Linux `install desktop` ASKS where the AppImage should live — default `~/puddle`, `ask()` taking the default without a TTY — placing it under the stable name `Puddle.AppImage` so launchers and the in-app updater keep a fixed path, then opens the directory in the file manager (best-effort `xdg-open`); upgrades stay in-app — the running app knows its own `$APPIMAGE` — and remove declines, naming the default location). Every verb takes an optional `@version` (`daemon@v0.0.32`, the `v` optional) and an optional `user@host` — `cli` and `desktop` refuse a remote target rather than half-support package-manager or app-bundle surgery over non-interactive ssh. **install** ensures presence: already installed with no `@version` → a no-op that says so; a named version installs exactly that (downgrades included — naming a version is the point). **upgrade** moves to the newest release (daemon/desktop lookup uses the GitHub API, standalone CLI uses the GitHub latest-release redirect, and npm CLI uses the npm registry; daemon/runtime discovery uses the release manifest and fails without selecting a substitute when unavailable) or the named one, installing a missing component — `upgrade desktop` ≡ `install desktop` when absent; with **no component it covers everything installed on the target** (a remote target ⇒ its daemon and installed runtime default), the **CLI strictly last** since it replaces its own installation; standalone `cli` runs its embedded `install-cli.sh` with the existing prefix and launcher directory, while npm installations use `npm install -g @puddle-code/cli@<version|latest>` under the hood. An explicit daemon `@version` that differs from the CLI's own prints the **pin warning**: across an older daemon protocol major the next `launch` offers to upgrade the daemon back after confirmation (§6), so the version must be pinned as a set (`upgrade cli@vX` too) or launched `--no-upgrade`. **remove** uninstalls after a y/N confirmation that defaults to NO (`--yes` for non-interactive use): `cli` removes its recognised standalone installation and exact owned launcher, or an npm global install (a repo checkout is removed the way it arrived); standalone removal advises closing frontends first and leaves daemon installations/data untouched; `desktop` deletes the closed app bundle plus the staged-update cache (recent-hosts kept); `daemon` uses coordinated host removal on persistent-runtime installations. It disables remote access, stops daemon-owned work and reviews whether to retain or stop independent runtimes. Retention is the default; stopping requires separate interactive approval or `--stop-runtimes`. Data, referenced builds and saved service definitions survive, and deliberate `install daemon` restores a completed removal. An unfinished removal or purge must be resolved first. `--purge` separately authorises reviewed managed-data deletion with runtime-stop consent, fresh dirty/unpushed worktree checks and the verified reboot barrier; permanent control/recovery anchors remain. Legacy installations retain their existing data-preserving removal path. Local and SSH targets share these helpers without requiring sudo.

Runtime removal is part of coordinated daemon removal, followed by reference-aware
collection of eligible software. There is no standalone `remove runtime` command
or backend-disable option. Retaining a runtime retains its launch records and
pinned executable/helper trees; stopping it does not authorise deleting other
runtime references or native conversation data.

`puddle --version` inventories the local component slots without contacting a release service: the running CLI's compiled version/protocol, the bootstrap-managed daemon's plain `VERSION`/`PROTOCOL` release metadata (with a legacy fixed-version symlink fallback), the desktop installation record, and the runtime default selected by `runtime-current` with its separate `RUNTIME_PROTOCOL`. Runtime install/upgrade requires a running 25.7+ host and an available user service manager; local archives require an explicit version and verified checksum. Bare CLI upgrades select host components sequentially; frontend preparation can select daemon and runtime software together through the combined host transaction. The desktop installer records a chosen AppImage path immediately, while every packaged desktop refreshes that record with its exact self-reported version/protocol at launch; macOS also falls back to its conventional Applications locations. Missing components say `not installed`, and legacy official releases fall back to the immutable version-to-protocol ledger rather than executing a possibly pre-Phase-6 daemon whose `--version` flag could start it.

The CLI's own row and the daemon's row add the fork protocol counter after the protocol, for example `cli     0.6.4 (protocol 28.46, fork 121)` and `daemon  0.6.1000 (protocol 28.46c5, fork 121)`. The daemon's counter is the `protocol.fork` of the `FORK_CAPABILITIES.json` beside its `VERSION`, shown only when that file names the same release. The row is display only, so a release that states no counter shows none, and the desktop and runtime rows never show one.

The UI server picks `7433` by default and auto-picks the next free port when it is taken (e.g. a second `puddle launch` to a different host); the chosen origin is printed and opened. Whether one CLI process can multiplex several hosts behind a single origin is an open question (§15) — v1 is one CLI process, one host, one origin.

### Source builds and installation

Bare `puddle build` and `puddle install` select all four components from the current
Puddle checkout. `--source <path|git-url>` selects another source; `all` is an explicit
alias. A non-checkout reports how to select source instead of discovering releases.
One checkout/revision, frozen dependency install and shared package compilation
serve the whole build; daemon and runtime share one verified host archive. Finish
all packaging before any installation. Install daemon, runtime, desktop, then CLI
through their existing installers and checks. Stop on the first error/nonzero result;
completed replacements remain installed (there is no cross-component rollback).
Packaged files and SSH targets still require an explicit individual component.

`puddle build <cli|daemon|runtime|desktop> [path|git-url] [--ref <ref>] [--out-dir <path>]`
builds without installation. `puddle install <component> <path|git-url> [user@host]`
builds and replaces that component, including same-version builds. `--source`
disambiguates a bare relative directory from an SSH host. Existing release syntax
and its ensure-present semantics remain unchanged; an explicit local archive
bypasses the same-version shortcut. Component names match release management:
`cli` includes its browser UI and `desktop` means Electron.

Local paths build in place, preserving uncommitted edits. Git URLs and explicit
refs use temporary full-history checkouts, resolved to one commit and removed
after building; they never switch or clean the user's checkout. Builds run the
chosen source's scripts using pnpm's frozen lockfile and existing package builders.
They require pnpm, Git and native build tools. Unique output directories retain
archives and checksum sidecars independently of the temporary source. Host builds
explicitly use `build-tarball.mjs --local`: both bundled components name the newly
compiled package version, rather than inheriting selective official-release
retention. Ordinary release builds retain the committed manifest. Display labels
and all protocol/database/runtime compatibility checks remain unchanged.

Installation starts only after successful packaging. Standalone CLI replacement
reuses the embedded installer and exact prefix/bin directory; npm uses a packed
snapshot, never a live checkout link. Daemon/runtime replacement uses ordinary
host installation and its coordinated update/approval flow. Matching-platform SSH
hosts receive the same checksummed archive; cross-platform native builds refuse.
Running runtimes stay pinned; browser frontends adopt the new CLI assets on
explicit refresh. Desktop source archives share checksum validation, extraction
and app replacement with release updates. macOS packages are ad-hoc signed and
require the app to be closed; Linux reuses the recorded AppImage path or asks for
one, replacing the file atomically so an old open inode remains valid. No desktop
launch or publication is automatic. Inventory records the built display version
and application protocol; ordinary desktop upgrade can return a local build to
the latest official release even when its package version is unchanged.

Direct packaged files and HTTP(S) archive URLs are also accepted by `install`.
They skip compilation and always warn that the package is caller-supplied, not
verified as an official release. Passive tar/ZIP metadata supplies the version;
known AppImage filenames supply it without executing the app, and renamed
AppImages require `desktop@X.Y.Z`. Explicit versions must match archive metadata.
CLI packages must match the existing npm/standalone channel. Local checksum
sidecars are verified when supplied; otherwise a second warning distinguishes
the newly recorded delivery-integrity digest from publisher authentication.
Downloads stream with a 2 GiB bound, metadata subprocesses have bounded output and
timeouts, and inspection rejects unsafe/multiple archive roots. The resulting
snapshot uses the same component installers, without weakening their admission,
compatibility or authority checks. `--ref` applies only to source checkouts.

### Remote connector commands

`puddle remote enable --profile <profile-id> [user@host] --service <https-origin> --app-origin <https-origin>` reads a five-minute registration code from hidden stdin, stores host-only routing state and installs the connector under systemd/launchd. Existing registration can be re-enabled without origins. `--foreground` selects an operator-managed persistent supervisor; `remote run` supervises all profile registrations without backgrounding. `remote status|pair|devices|disable --profile <profile-id> [user@host]` and `remote approve|revoke <id> --profile <profile-id> [user@host]` use private host IPC (offline status/disable/revoke remain available). Pair prints an invitation only to the explicit foreground caller. `remote reset --profile <profile-id> [user@host]` is local/SSH-only: disable, revoke the selected profile’s browsers and rotate its identity before fresh pairing. No remote key reset or silent recovery enrolment exists.

The daemon tarball includes `puddle-connector` and `daemon/connector.mjs`, sharing its pinned Node/native runtime. Upgrading restarts an existing supervised connector; removing the daemon persists remote disable and removes both supervisors. Self-hosted service and static app images, ingress configuration and operator environment examples live in `deploy/remote`; no machine execution state is mounted into those services. Runtime images explicitly make package metadata, configuration and public assets readable by their unprivileged users, independently of checkout permissions; deployment secrets remain excluded from the build context. The application serves port 8080 and removes Caddy's unused privileged-port file capability so it can start with all capabilities dropped. The service image creates `/data` at mode `0700`, owned by UID 10001; fresh Docker volumes inherit this metadata. CI validates the Compose configuration using a temporary mode-0600 copy of the example environment file, removed after validation, then verifies database startup with a fresh volume, restart with retained state, and static assets under the production container restrictions. The static application image installs only the web package and its dependencies; production builds use `vite.build.config.ts`, while the default `vite.config.ts` adds the CLI-backed authenticated development gateway. See [deployment](../../guides/mobile-access.md).
