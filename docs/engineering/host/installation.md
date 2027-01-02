# Component installation and SSH lifetime

[Back to CLAUDE](../../../CLAUDE.md)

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

Bare `puddle build` / `puddle install` build all four components from the current
checkout (`--source` selects another path/URL; `all` is an explicit alias). Share
one checkout, frozen dependency install and package compilation; daemon/runtime
reuse one host archive. Complete all packaging before installation. Apply daemon,
runtime, desktop, then CLI through existing installers, stopping on failure without
rolling back completed replacements. Files/SSH targets require individual components.
Source commands use the same component names: `puddle build <cli|daemon|runtime|desktop>
[path|git-url] [--ref <ref>] [--out-dir <path>]` builds only; `puddle install
<component> <path|git-url> [user@host]` builds and replaces. `--source` resolves
ambiguous relative paths. Local edits are included unless `--ref` requests a
separate committed checkout. Shell orchestration lives in `cli/management/source*`;
reusable build/checkouts live in `lib/installation/source/`. Reuse existing host
updates, standalone installation and desktop swaps. Never run an installed daemon
or desktop to validate this workflow: use isolated fixtures/build-only commands.
Direct package files/HTTP(S) archive URLs skip building and warn about caller
provenance. Read versions passively; renamed AppImages require `desktop@version`.
Verify supplied checksum sidecars; without one, explicitly distinguish the
locally recorded delivery digest from publisher authentication. Match CLI files
to their existing npm/standalone channel and retain ordinary host update checks.
Host archives explicitly use `build-tarball.mjs --local` to select the freshly
built components instead of a retained official-release manifest. Normal release
builds retain selective publication. Source builds need pnpm, Git and native tools;
archives retain their checksums, and installation never bypasses compatibility or
interruption approval. Browser frontends refresh explicitly; running runtimes stay
pinned. Desktop is the Electron app, not a second name for the CLI/browser bundle.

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
`docs/guides/mobile-access.md`.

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

- Launcher compatibility and daemon-update approval share `cli/src/lib/connection/handshake.ts`, reached through host control/inspection before API access. Desktop and CLI supply confirmation callbacks; background CLI launches relay the prompt over private parent/child IPC. Cancellation, missing approval and `--no-upgrade` never update an older live daemon. Later HTTP/reconnect checks only verify; never add a second upgrader or bypass the host authority boundary.
- Host maintenance and runtime inspection gates use shared `supportsApplicationFeature` with a fixed introduction version. Keep current-major compatibility separate from that floor: a later major resets its minor but retains existing features. This check never grants authority or replaces the handshake.
- Ordinary daemon bootstrap initialises the mandatory runtime default only when no runtime selector exists and the archive includes runtime support. Validate both executables, publish the initial runtime before the daemon and retain generations referenced by either selector after interruption. Preserve existing runtime pins; staged activation selects only explicitly reviewed components.
- Bootstrap and staging verify/extract/hash the same private archive snapshot and share the bounded receipt writer. Stamp only newly extracted supported generations; never rewrite or retrospectively verify reused trees. Unchecked local archives retain `checksum_verified: false`. Preserve a durably receipted generation after later failure for retention/collection.

- Daemon release metadata derives its database ceiling from both migration lists: `FORK_CAPABILITIES.json` states the pair and, from fork 121, `protocol: { fork }`, the fork protocol counter that offline gates read through `shared/fork/release.ts`, while `HOST_CAPABILITIES.json` keeps its strict single field at `max(upstream ceiling, 67)` for pre-merge readers. Compare pairs through `db/fork/compare.ts` (shared rules in `shared/installation/fork-schema.ts`). Its readers drop unknown keys outside `database`, which stays strict, so later fields are additive and a breaking change needs `format: 2`. A candidate without fork metadata never takes a database on the fork track. Refuse opening a newer schema on either counter before writes. Update preflight and the drained shutdown checkpoint must fit the candidate ceiling. This is existing SQLite migration evidence, not a fourth protocol or rollback permission. Never restore old application data over continuing runtime events.
